import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

const PREVIEW_TABLES = [
  { table: 'cash_flow', label: 'Arus Kas' },
  { table: 'deposit_transactions', label: 'Mutasi Simpanan' },
  { table: 'member_deposits', label: 'Rekening Simpanan' },
  { table: 'loans', label: 'Pinjaman' },
  { table: 'loan_repayments', label: 'Angsuran Pinjaman' },
  { table: 'sales', label: 'Penjualan POS' },
  { table: 'purchases', label: 'Pembelian / Restock' },
  { table: 'purchase_returns', label: 'Retur Pembelian' },
  { table: 'store_credit_payments', label: 'Bon & Kredit Toko' },
  { table: 'fiscal_year_closings', label: 'Tutup Buku' },
  { table: 'lebaran_disbursement_cycles', label: 'Pencairan Lebaran' },
] as const;

const PRESERVED_MASTER_TABLES = [
  'anggota',
  'deposit_types',
  'cooperative_settings',
  'loan_types',
  'users',
  'pos_settings',
  'product_categories',
  'products',
  'savings_rate_tiers',
] as const;

const TRANSACTIONAL_TABLES_DELETE_ORDER = [
  'shu_member_distributions',
  'fiscal_year_closings',
  'prior_year_adjustments',
  'fiscal_monthly_summaries',
  'monthly_member_summaries',
  'monthly_closings',
  'member_clearance_logs',
  'failed_debit_transactions',
  'failed_debits',
  'store_credit_payments',
  'store_credit_schedules',
  'store_credit_installment_plans',
  'parked_notes',
  'sale_items',
  'sales',
  'cashier_shifts',
  'stock_opname_adjustments',
  'stock_opname_tasks',
  'stock_opname_cycles',
  'stock_movements',
  'purchase_return_items',
  'purchase_returns',
  'purchase_items',
  'purchases',
  'loan_repayments',
  'loan_schedules',
  'loans',
  'deposit_transactions',
  'member_deposits',
  'lebaran_disbursement_items',
  'lebaran_disbursement_cycles',
  'cash_flow',
  'system_settings',
] as const;

const ALL_MEMBERS_TABLES_DELETE_ORDER = [
  'member_lebaran_rates',
  'shu_member_distributions',
  'fiscal_monthly_summaries',
  'monthly_member_summaries',
  'member_clearance_logs',
  'failed_debit_transactions',
  'failed_debits',
  'store_credit_payments',
  'store_credit_schedules',
  'store_credit_installment_plans',
  'loan_repayments',
  'loan_schedules',
  'loans',
  'deposit_transactions',
  'member_deposits',
  'lebaran_disbursement_items',
  'anggota',
] as const;

async function getExistingTableSet(db: D1Database): Promise<Set<string>> {
  const result = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>();
  return new Set((result.results ?? []).map((row) => row.name));
}

/**
 * GET /api/system/reset
 * Mengambil pratinjau jumlah baris pada 11 tabel transaksional utama (khusus admin).
 */
export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const tables = await Promise.all(
    PREVIEW_TABLES.map(async ({ table, label }) => {
      try {
        const row = await context.env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM ${table}`
        ).first<{ cnt: number }>();
        return {
          table,
          label,
          count: Number(row?.cnt ?? 0),
        };
      } catch {
        return {
          table,
          label,
          count: 0,
        };
      }
    })
  );

  const totalRows = tables.reduce((sum, item) => sum + item.count, 0);
  return jsonResponse({ totalRows, tables }, 200);
};

/**
 * POST /api/system/reset
 * Mengeksekusi reset data transaksional (`reset_transactional`) atau reset total anggota
 * (`reset_all_members`) secara atomik di Cloudflare D1 (khusus admin).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  const rawAction = typeof body?.action === 'string' ? body.action.trim() : '';
  const action = rawAction || 'reset_transactional';

  const rawPhrase =
    typeof body?.confirmation_phrase === 'string'
      ? body.confirmation_phrase
      : typeof body?.p_confirmation_phrase === 'string'
        ? body.p_confirmation_phrase
        : '';
  const confirmationPhrase = rawPhrase.trim();

  const existingTables = await getExistingTableSet(context.env.DB);
  const nowIso = new Date().toISOString();

  if (action === 'reset_transactional') {
    if (confirmationPhrase !== 'RESET DATA TRANSAKSI') {
      return jsonResponse(
        { error: 'Frasa konfirmasi tidak valid. Ketik tepat: RESET DATA TRANSAKSI' },
        400
      );
    }

    const statements: D1PreparedStatement[] = [];
    const truncatedTables: string[] = [];

    for (const table of TRANSACTIONAL_TABLES_DELETE_ORDER) {
      if (!existingTables.has(table)) continue;
      if (table === 'loans') {
        statements.push(
          context.env.DB.prepare(
            'UPDATE loans SET refinanced_loan_id = NULL WHERE refinanced_loan_id IS NOT NULL'
          )
        );
      }
      statements.push(context.env.DB.prepare(`DELETE FROM ${table}`));
      truncatedTables.push(table);
    }

    let restoreStatementIndex = -1;
    if (existingTables.has('anggota')) {
      restoreStatementIndex = statements.length;
      statements.push(
        context.env.DB.prepare(
          `UPDATE anggota
           SET status = 'aktif',
               membership_status = 'ACTIVE',
               tgl_keluar_anggota = NULL,
               suspended_at = NULL,
               suspension_reason = NULL,
               updated_at = ?
           WHERE membership_status IN ('RESIGNED', 'PENDING_RESIGNED', 'READY_TO_RESIGN', 'SUSPENDED', 'BLOCKED')
              OR status != 'aktif'
              OR suspended_at IS NOT NULL
              OR suspension_reason IS NOT NULL
              OR tgl_keluar_anggota IS NOT NULL`
        ).bind(nowIso)
      );
    }

    const batchResults =
      statements.length > 0 ? await context.env.DB.batch(statements) : [];

    await safeRecalculateDashboardMetrics(context.env.DB);

    const restoredMembersCount =
      restoreStatementIndex >= 0
        ? Number(batchResults[restoreStatementIndex]?.meta?.changes ?? 0)
        : 0;

    if (restoredMembersCount > 0) {
      await bumpSyncVersion(context.env.DB, 'anggota');
    }

    await writeAuditLog(context.env.DB, {
      userId: context.data.user!.id,
      userEmail: context.data.user!.email,
      performerName: context.data.user!.full_name,
      tableName: 'system',
      recordId: 'TRANSACTIONAL_RESET',
      action: 'RESET_TRANSACTIONAL',
      newData: {
        truncated_count: truncatedTables.length,
        truncated_tables: truncatedTables,
        preserved_tables: [...PRESERVED_MASTER_TABLES],
        restored_members_count: restoredMembersCount,
      },
      notes: `Admin mengeksekusi reset data transaksional (${truncatedTables.length} tabel dikosongkan, ${restoredMembersCount} anggota dipulihkan ke ACTIVE).`,
    });

    return jsonResponse(
      {
        success: true,
        truncated_count: truncatedTables.length,
        truncated_tables: truncatedTables,
        preserved_tables: [...PRESERVED_MASTER_TABLES],
        restored_members_count: restoredMembersCount,
      },
      200
    );
  }

  if (action === 'reset_all_members') {
    if (confirmationPhrase !== 'RESET ANGGOTA') {
      return jsonResponse(
        { error: 'Konfirmasi tidak valid. Ketik tepat: RESET ANGGOTA' },
        400
      );
    }

    let membersDeleted = 0;
    if (existingTables.has('anggota')) {
      const countRow = await context.env.DB.prepare(
        'SELECT COUNT(*) AS cnt FROM anggota'
      ).first<{ cnt: number }>();
      membersDeleted = Number(countRow?.cnt ?? 0);
    }

    const statements: D1PreparedStatement[] = [];
    let cashFlowDeleteIndex = -1;

    if (existingTables.has('cash_flow')) {
      const referenceClauses: string[] = [];
      const refTables = [
        'deposit_transactions',
        'loans',
        'loan_schedules',
        'loan_repayments',
        'failed_debits',
        'store_credit_payments',
        'member_clearance_logs',
        'anggota',
      ];
      for (const refTable of refTables) {
        if (existingTables.has(refTable)) {
          referenceClauses.push(`reference_id IN (SELECT id FROM ${refTable})`);
        }
      }

      const categoryClauses = [
        "UPPER(category) LIKE '%SIMPANAN%'",
        "UPPER(category) LIKE '%PENARIKAN%'",
        "UPPER(category) LIKE '%PINJAMAN%'",
        "UPPER(category) LIKE '%LOAN%'",
        "UPPER(category) LIKE '%ANGSURAN%'",
        "UPPER(category) LIKE '%MARGIN%'",
        "UPPER(category) LIKE '%SHU%'",
        "UPPER(category) LIKE '%LEBARAN%'",
        "UPPER(category) LIKE '%BON%'",
        "UPPER(category) LIKE '%KLIRING%'",
        "UPPER(category) LIKE '%GAGAL_DEBET%'",
        "UPPER(category) LIKE '%RESIGN%'",
      ];

      const whereClause = [...referenceClauses, ...categoryClauses].join(' OR ');
      cashFlowDeleteIndex = statements.length;
      statements.push(
        context.env.DB.prepare(`DELETE FROM cash_flow WHERE ${whereClause}`)
      );
    }

    let anggotaDeleteIndex = -1;
    for (const table of ALL_MEMBERS_TABLES_DELETE_ORDER) {
      if (!existingTables.has(table)) continue;
      if (table === 'loans') {
        statements.push(
          context.env.DB.prepare(
            'UPDATE loans SET refinanced_loan_id = NULL WHERE refinanced_loan_id IS NOT NULL'
          )
        );
      }
      if (table === 'anggota') {
        anggotaDeleteIndex = statements.length;
      }
      statements.push(context.env.DB.prepare(`DELETE FROM ${table}`));
    }

    const batchResults =
      statements.length > 0 ? await context.env.DB.batch(statements) : [];

    const anggotaDeletedChanges =
      anggotaDeleteIndex >= 0
        ? batchResults[anggotaDeleteIndex]?.meta?.changes !== undefined
          ? Number(batchResults[anggotaDeleteIndex].meta.changes)
          : membersDeleted
        : 0;

    if (anggotaDeletedChanges > 0) {
      await bumpSyncVersion(context.env.DB, 'anggota');
    }

    await safeRecalculateDashboardMetrics(context.env.DB);

    const cashFlowDeleted =
      cashFlowDeleteIndex >= 0
        ? Number(batchResults[cashFlowDeleteIndex]?.meta?.changes ?? 0)
        : 0;

    await writeAuditLog(context.env.DB, {
      userId: context.data.user!.id,
      userEmail: context.data.user!.email,
      performerName: context.data.user!.full_name,
      tableName: 'anggota',
      recordId: 'SYSTEM',
      action: 'RESET_ALL',
      newData: {
        members_deleted: membersDeleted,
        cash_flow_deleted: cashFlowDeleted,
      },
      notes: `Admin melakukan reset massal seluruh data anggota (${membersDeleted} anggota, ${cashFlowDeleted} mutasi arus kas terkait).`,
    });

    return jsonResponse(
      {
        success: true,
        members_deleted: membersDeleted,
        cash_flow_deleted: cashFlowDeleted,
        message: 'Seluruh data anggota dan mutasi terkait berhasil dikosongkan.',
      },
      200
    );
  }

  return jsonResponse({ error: `Aksi reset tidak valid: ${action}` }, 400);
};
