import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  markAllFiscalMonthsDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

type OrphanSourceTable =
  | 'cash_flow'
  | 'loans'
  | 'member_deposits'
  | 'loan_schedules'
  | 'loan_repayments'
  | 'deposit_transactions';

const DELETE_SQL_BY_TABLE: Record<OrphanSourceTable, string> = {
  cash_flow: 'DELETE FROM cash_flow WHERE id = ?',
  loans: 'DELETE FROM loans WHERE id = ?',
  member_deposits: 'DELETE FROM member_deposits WHERE id = ?',
  loan_schedules: 'DELETE FROM loan_schedules WHERE id = ?',
  loan_repayments: 'DELETE FROM loan_repayments WHERE id = ?',
  deposit_transactions: 'DELETE FROM deposit_transactions WHERE id = ?',
};

interface RepaymentLookupRow {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  payment_method: string;
  receipt_number: string | null;
  notes: string | null;
}

interface ScheduleLookupRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: string;
}

interface LoanLookupRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  disbursed_at: string | null;
  created_at: string;
}

interface MemberLookupRow {
  id: string;
  nrp: string;
  nama: string;
}

function normalizeDateYmd(value?: string | null): string {
  if (!value) return '';
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function isTopupCompensationPaymentMethod(method?: string | null): boolean {
  const normalized = String(method ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return (
    normalized === 'TOPUP_COMPENSATION' ||
    normalized === 'KOMPENSASI TOP-UP' ||
    normalized === 'KOMPENSASI_TOP_UP' ||
    normalized === 'KOMPENSASI_TOPUP'
  );
}

function isPerPeriodTopupRepayment(rep: Pick<RepaymentLookupRow, 'schedule_id' | 'payment_method'>): boolean {
  return Boolean(rep.schedule_id) && isTopupCompensationPaymentMethod(rep.payment_method);
}

function isLegacyLumpSumTopupRepayment(rep: Pick<RepaymentLookupRow, 'schedule_id' | 'payment_method'>): boolean {
  return !rep.schedule_id && isTopupCompensationPaymentMethod(rep.payment_method);
}

function isPerPeriodMigrationRepayment(
  rep: Pick<RepaymentLookupRow, 'payment_method' | 'receipt_number'>
): boolean {
  const methodUpper = String(rep.payment_method ?? '').trim().toUpperCase();
  const receiptUpper = String(rep.receipt_number ?? '').trim().toUpperCase();
  return methodUpper === 'SALDO_AWAL_MIGRASI' || receiptUpper.startsWith('KW-MIGRASI/');
}

function isLegacyLumpSumSaldoAwalRepayment(
  rep: Pick<RepaymentLookupRow, 'schedule_id' | 'payment_method' | 'receipt_number' | 'notes'>
): boolean {
  if (isPerPeriodMigrationRepayment(rep)) return false;
  const methodUpper = String(rep.payment_method ?? '').trim().toUpperCase();
  const notesLower = String(rep.notes ?? '').trim().toLowerCase();
  if (notesLower.includes('total terangsur saldo awal')) {
    return true;
  }
  return !rep.schedule_id && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL');
}

async function runCleanupRedundantSaldoAwal(
  db: D1Database,
  loanIds: string[]
): Promise<{ deletedCount: number; errors: string[] }> {
  const uniqueLoanIds = Array.from(
    new Set(loanIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueLoanIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const placeholders = uniqueLoanIds.map(() => '?').join(', ');
  const repsRes = await db
    .prepare(
      `SELECT id, loan_id, schedule_id, amount_paid, payment_method, receipt_number, notes
       FROM loan_repayments
       WHERE loan_id IN (${placeholders})`
    )
    .bind(...uniqueLoanIds)
    .all<RepaymentLookupRow>();

  const repsByLoan = new Map<string, RepaymentLookupRow[]>();
  for (const rep of repsRes.results ?? []) {
    const list = repsByLoan.get(rep.loan_id) ?? [];
    list.push(rep);
    repsByLoan.set(rep.loan_id, list);
  }

  const idsToDelete: string[] = [];
  for (const [, list] of repsByLoan.entries()) {
    if (!list.some((r) => isPerPeriodMigrationRepayment(r))) continue;
    for (const rep of list) {
      if (isLegacyLumpSumSaldoAwalRepayment(rep)) {
        idsToDelete.push(rep.id);
      }
    }
  }

  const uniqueIds = Array.from(new Set(idsToDelete));
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const stmts = uniqueIds.map((id) =>
    db.prepare('DELETE FROM loan_repayments WHERE id = ?').bind(id)
  );
  const results = await executeChunkedBatch(db, stmts, 40);
  const deletedCount = results.reduce(
    (sum, r) => sum + Number(r.meta?.changes ?? 0),
    0
  );
  return { deletedCount, errors: [] };
}

async function runCleanupRedundantTopup(
  db: D1Database,
  loanIds: string[]
): Promise<{ deletedCount: number; errors: string[] }> {
  const uniqueLoanIds = Array.from(
    new Set(loanIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueLoanIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const placeholders = uniqueLoanIds.map(() => '?').join(', ');
  const [repsRes, schedsRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, loan_id, schedule_id, amount_paid, payment_method, receipt_number, notes
         FROM loan_repayments
         WHERE loan_id IN (${placeholders})`
      )
      .bind(...uniqueLoanIds)
      .all<RepaymentLookupRow>(),
    db
      .prepare(
        `SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status
         FROM loan_schedules
         WHERE loan_id IN (${placeholders})`
      )
      .bind(...uniqueLoanIds)
      .all<ScheduleLookupRow>(),
  ]);

  const repsByLoan = new Map<string, RepaymentLookupRow[]>();
  for (const rep of repsRes.results ?? []) {
    const list = repsByLoan.get(rep.loan_id) ?? [];
    list.push(rep);
    repsByLoan.set(rep.loan_id, list);
  }

  const schedsByLoan = new Map<string, ScheduleLookupRow[]>();
  for (const sch of schedsRes.results ?? []) {
    const list = schedsByLoan.get(sch.loan_id) ?? [];
    list.push(sch);
    schedsByLoan.set(sch.loan_id, list);
  }

  const idsToDelete: string[] = [];
  for (const [loanId, list] of repsByLoan.entries()) {
    if (!list.some((r) => isPerPeriodTopupRepayment(r))) continue;
    const redundant = list.filter((r) => isLegacyLumpSumTopupRepayment(r));
    if (redundant.length === 0) continue;

    let canDelete = true;
    const schedRows = schedsByLoan.get(loanId) ?? [];
    if (schedRows.length > 0) {
      const repScheduleIds = new Set(
        list.map((r) => (r.schedule_id ? String(r.schedule_id) : '')).filter(Boolean)
      );
      const paidSchedules = schedRows.filter(
        (s) =>
          toIntRupiah(s.paid_amount, 0) > 0 ||
          String(s.status || '').trim().toLowerCase() === 'paid'
      );
      const allPaidCovered = paidSchedules.every((s) => repScheduleIds.has(s.id));
      const perPeriodTopupSum = list
        .filter((r) => isPerPeriodTopupRepayment(r))
        .reduce((sum, r) => sum + toIntRupiah(r.amount_paid, 0), 0);
      const lumpSumTopupSum = redundant.reduce(
        (sum, r) => sum + toIntRupiah(r.amount_paid, 0),
        0
      );
      if (!allPaidCovered && perPeriodTopupSum + 5 < lumpSumTopupSum) {
        canDelete = false;
      }
    }

    if (canDelete) {
      for (const rep of redundant) {
        idsToDelete.push(rep.id);
      }
    }
  }

  const uniqueIds = Array.from(new Set(idsToDelete));
  if (uniqueIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const stmts = uniqueIds.map((id) =>
    db.prepare('DELETE FROM loan_repayments WHERE id = ?').bind(id)
  );
  const results = await executeChunkedBatch(db, stmts, 40);
  const deletedCount = results.reduce(
    (sum, r) => sum + Number(r.meta?.changes ?? 0),
    0
  );
  return { deletedCount, errors: [] };
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { request, env, data } = context;
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = String(body.action ?? '').trim().toLowerCase();
  if (!action) {
    return jsonResponse({ error: 'Parameter action wajib diisi.' }, 400);
  }

  // ---------------------------------------------------------------------------
  // ACTION 1: DELETE WHITELISTED ORPHANS
  // ---------------------------------------------------------------------------
  if (action === 'delete_orphans') {
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      return jsonResponse({ deletedCount: 0, errors: [] });
    }

    const grouped = new Map<OrphanSourceTable, string[]>();
    for (const rawItem of rawItems) {
      const item = rawItem as Record<string, unknown>;
      const id = String(item?.id ?? '').trim();
      const sourceTable = String(item?.sourceTable ?? item?.source_table ?? '').trim();
      const anomalyType = String(item?.anomalyType ?? item?.anomaly_type ?? '').trim();

      if (!sourceTable || !(sourceTable in DELETE_SQL_BY_TABLE)) {
        return jsonResponse(
          {
            error: `Tabel '${sourceTable || '-'}' tidak diizinkan untuk penghapusan data orphan.`,
          },
          400
        );
      }

      if (!id || anomalyType === 'missing_receipt_and_cashflow') {
        continue;
      }

      const validTable = sourceTable as OrphanSourceTable;
      const list = grouped.get(validTable) ?? [];
      if (!list.includes(id)) {
        list.push(id);
      }
      grouped.set(validTable, list);
    }

    const statements: D1PreparedStatement[] = [];
    const tableSummary: Record<string, number> = {};

    for (const [table, ids] of grouped.entries()) {
      const sql = DELETE_SQL_BY_TABLE[table];
      tableSummary[table] = ids.length;
      for (const id of ids) {
        statements.push(env.DB.prepare(sql).bind(id));
      }
    }

    if (statements.length === 0) {
      return jsonResponse({ deletedCount: 0, errors: [] });
    }

    const results = await executeChunkedBatch(env.DB, statements, 40);
    const deletedCount = results.reduce(
      (sum, r) => sum + Number(r.meta?.changes ?? 0),
      0
    );

    if (deletedCount > 0) {
      await markAllFiscalMonthsDirtySafe(env.DB);
      await safeRecalculateDashboardMetrics(env.DB);
      await writeAuditLog(env.DB, {
        userId: data.user!.id,
        userEmail: data.user!.email,
        performerName: data.user!.full_name,
        tableName: 'audit_orphan',
        recordId: 'delete_orphans',
        action: 'DELETE_ORPHAN_RECORDS',
        newData: { deletedCount, tables: tableSummary },
        notes: `Menghapus ${deletedCount} record data orphan terverifikasi.`,
      });
    }

    return jsonResponse({ deletedCount, errors: [] });
  }

  // ---------------------------------------------------------------------------
  // ACTION 2: CLEANUP REDUNDANT LEGACY SALDO AWAL REPAYMENTS
  // ---------------------------------------------------------------------------
  if (action === 'cleanup_saldo_awal') {
    const loanIds = Array.isArray(body.loanIds)
      ? body.loanIds.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const res = await runCleanupRedundantSaldoAwal(env.DB, loanIds);

    if (res.deletedCount > 0) {
      await markAllFiscalMonthsDirtySafe(env.DB);
      await writeAuditLog(env.DB, {
        userId: data.user!.id,
        userEmail: data.user!.email,
        performerName: data.user!.full_name,
        tableName: 'loan_repayments',
        recordId: 'cleanup_saldo_awal',
        action: 'CLEANUP_LEGACY_SALDO_AWAL_REPAYMENTS',
        newData: { loanIds, deletedCount: res.deletedCount },
        notes: `Membersihkan ${res.deletedCount} baris duplikasi SALDO_AWAL lama.`,
      });
    }

    return jsonResponse(res);
  }

  // ---------------------------------------------------------------------------
  // ACTION 3: CLEANUP REDUNDANT LEGACY TOPUP REPAYMENTS
  // ---------------------------------------------------------------------------
  if (action === 'cleanup_topup') {
    const loanIds = Array.isArray(body.loanIds)
      ? body.loanIds.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const res = await runCleanupRedundantTopup(env.DB, loanIds);

    if (res.deletedCount > 0) {
      await markAllFiscalMonthsDirtySafe(env.DB);
      await writeAuditLog(env.DB, {
        userId: data.user!.id,
        userEmail: data.user!.email,
        performerName: data.user!.full_name,
        tableName: 'loan_repayments',
        recordId: 'cleanup_topup',
        action: 'CLEANUP_LEGACY_TOPUP_REPAYMENTS',
        newData: { loanIds, deletedCount: res.deletedCount },
        notes: `Membersihkan ${res.deletedCount} baris duplikasi TOPUP_COMPENSATION lama.`,
      });
    }

    return jsonResponse(res);
  }

  // ---------------------------------------------------------------------------
  // ACTION 4: IDEMPOTENT SYNC UNRECEIPTED INSTALLMENTS
  // ---------------------------------------------------------------------------
  if (action === 'sync_installments') {
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const targetItems = rawItems.filter((raw) => {
      const item = raw as Record<string, unknown>;
      return (
        !item?.anomalyType ||
        item.anomalyType === 'missing_receipt_and_cashflow'
      );
    }) as Array<Record<string, unknown>>;

    if (targetItems.length === 0) {
      return jsonResponse({
        syncedCount: 0,
        createdReceiptsCount: 0,
        createdCashFlowsCount: 0,
        skippedCount: 0,
        cleanedLegacyCount: 0,
        errors: [],
      });
    }

    // Load current loan_schedules, loans, anggota, loan_repayments, cash_flow for involved items
    const [allRepRes, allCfRes, allSchedRes, allLoanRes, allMemberRes] =
      await Promise.all([
        env.DB.prepare(
          'SELECT id, loan_id, schedule_id, amount_paid, payment_method, receipt_number, notes FROM loan_repayments'
        ).all<RepaymentLookupRow>(),
        env.DB.prepare(
          "SELECT id, direction, reference_id, description FROM cash_flow WHERE direction = 'in'"
        ).all<{ id: string; direction: string; reference_id: string | null; description: string | null }>(),
        env.DB.prepare(
          'SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status FROM loan_schedules'
        ).all<ScheduleLookupRow>(),
        env.DB.prepare(
          'SELECT id, loan_number, member_id, disbursed_at, created_at FROM loans'
        ).all<LoanLookupRow>(),
        env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberLookupRow>(),
      ]);

    const schedById = new Map<string, ScheduleLookupRow>();
    for (const s of allSchedRes.results ?? []) schedById.set(s.id, s);

    const loanById = new Map<string, LoanLookupRow>();
    for (const l of allLoanRes.results ?? []) loanById.set(l.id, l);

    const memberById = new Map<string, MemberLookupRow>();
    for (const m of allMemberRes.results ?? []) memberById.set(m.id, m);

    const repsByLoanId = new Map<string, RepaymentLookupRow[]>();
    for (const r of allRepRes.results ?? []) {
      const list = repsByLoanId.get(r.loan_id) ?? [];
      list.push(r);
      repsByLoanId.set(r.loan_id, list);
    }

    const existingCfRefIds = new Set<string>();
    for (const cf of allCfRes.results ?? []) {
      if (cf.reference_id) existingCfRefIds.add(String(cf.reference_id).trim());
    }

    let syncedCount = 0;
    let createdReceiptsCount = 0;
    let createdCashFlowsCount = 0;
    let skippedCount = 0;
    const errors: string[] = [];
    const syncedLoanIds = new Set<string>();
    const syncedTopupLoanIds = new Set<string>();
    const statements: D1PreparedStatement[] = [];
    const createdReceiptKeys = new Set<string>();
    let minDueDate: string | null = null;

    for (const item of targetItems) {
      const rawRecord = (item.rawRecord ?? {}) as Record<string, unknown>;
      const rawSch = (rawRecord.schedule as Record<string, unknown> | undefined) ?? undefined;
      const rawLoan = (rawRecord.loan as Record<string, unknown> | undefined) ?? undefined;
      const rawMember = (rawRecord.member as Record<string, unknown> | undefined) ?? undefined;

      const schId = String(rawSch?.id ?? item.scheduleId ?? item.id ?? '').trim();
      const dbSch = schId ? schedById.get(schId) : undefined;
      const loanId = String(rawLoan?.id ?? dbSch?.loan_id ?? item.loanId ?? '').trim();
      const dbLoan = loanId ? loanById.get(loanId) : undefined;

      if (!schId || !loanId) {
        errors.push(
          `${String(item.referenceCode || schId || '-')}: Data jadwal atau kontrak pinjaman tidak lengkap.`
        );
        continue;
      }

      const paidAmt = toIntRupiah(rawSch?.paid_amount ?? dbSch?.paid_amount, 0);
      const amount =
        paidAmt > 0 ? paidAmt : toIntRupiah(item.amount ?? rawSch?.target_amount ?? dbSch?.target_amount, 0);
      if (amount <= 0) {
        skippedCount += 1;
        continue;
      }

      const loanNumber = String(
        rawLoan?.loan_number ?? dbLoan?.loan_number ?? `LOAN-${loanId.slice(0, 8).toUpperCase()}`
      ).trim();
      const periodNumber = toIntRupiah(rawSch?.period_number ?? dbSch?.period_number, 0);
      const isTopupRollover = rawRecord.isTopupRollover === true;
      const topupNewLoanNumber = String(rawRecord.topupNewLoanNumber ?? '').trim();
      const receiptNo =
        String(rawRecord.previewReceiptNumber ?? '').trim() ||
        (isTopupRollover
          ? `KW-TOPUP/${loanNumber}/B${periodNumber}`
          : `KW-MIGRASI/${loanNumber}/B${periodNumber}`);

      const dueDateYmd =
        String(rawRecord.previewCashFlowDate ?? '').trim() ||
        normalizeDateYmd((rawSch?.due_date as string) ?? dbSch?.due_date) ||
        normalizeDateYmd((rawLoan?.disbursed_at as string) ?? dbLoan?.disbursed_at) ||
        normalizeDateYmd((rawLoan?.created_at as string) ?? dbLoan?.created_at) ||
        '2026-01-01';
      const isoTimestamp = `${dueDateYmd}T08:00:00.000Z`;
      const [ymYearStr, ymMonthStr] = dueDateYmd.split('-');
      const periodYear = Number(ymYearStr) || null;
      const periodMonth = Number(ymMonthStr) || null;

      const memberId = String(rawLoan?.member_id ?? dbLoan?.member_id ?? '').trim();
      const dbMember = memberId ? memberById.get(memberId) : undefined;
      const memberSeg = [
        rawMember?.nrp ?? dbMember?.nrp,
        rawMember?.nama ?? dbMember?.nama,
      ]
        .filter(Boolean)
        .join(' - ');

      let itemInserted = false;
      let insertedRepaymentId: string | null = null;

      // 1. Idempotent check on loan_repayments
      let needReceipt = rawRecord.hasReceipt !== true;
      const existingLoanReps = repsByLoanId.get(loanId) ?? [];
      const matchedRep = existingLoanReps.find(
        (r) =>
          String(r.schedule_id || '') === schId ||
          String(r.receipt_number || '').trim().toUpperCase() === receiptNo.toUpperCase()
      );
      const dedupKey = `${schId}::${receiptNo.toUpperCase()}`;

      if (matchedRep) {
        needReceipt = false;
        insertedRepaymentId = matchedRep.id;
      } else if (createdReceiptKeys.has(dedupKey)) {
        needReceipt = false;
      }

      if (needReceipt) {
        insertedRepaymentId = crypto.randomUUID();
        createdReceiptKeys.add(dedupKey);

        const paymentMethod = isTopupRollover ? 'Kompensasi Top-Up' : 'SALDO_AWAL_MIGRASI';
        const notes = isTopupRollover
          ? `Pelunasan Pinjaman (${loanNumber})${
              topupNewLoanNumber ? ` Potong Hutang Terbaru ${topupNewLoanNumber}` : ''
            } (Bln ke-${periodNumber}) — Kompensasi Top-Up`
          : `Angsuran Saldo Awal Migrasi (${loanNumber}) Bln ke-${periodNumber}`;

        statements.push(
          env.DB.prepare(
            `INSERT INTO loan_repayments (
               id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
               period_year, period_month, transaction_date, payment_date,
               payment_method, receipt_number, notes, created_by, created_at
             ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            insertedRepaymentId,
            loanId,
            schId,
            amount,
            amount,
            periodYear,
            periodMonth,
            dueDateYmd,
            isoTimestamp,
            paymentMethod,
            receiptNo,
            notes,
            data.user!.id,
            isoTimestamp
          )
        );
        createdReceiptsCount += 1;
        itemInserted = true;
      }

      // 2. Idempotent check on cash_flow
      let needCashFlow = rawRecord.hasCashFlow !== true;
      if (
        needCashFlow &&
        (existingCfRefIds.has(schId) ||
          (insertedRepaymentId && existingCfRefIds.has(insertedRepaymentId)))
      ) {
        needCashFlow = false;
      }

      if (needCashFlow) {
        const cfReferenceId = isTopupRollover
          ? insertedRepaymentId || schId
          : schId;
        existingCfRefIds.add(schId);
        existingCfRefIds.add(cfReferenceId);

        const cfDescription = isTopupRollover
          ? `Pelunasan Pinjaman (${loanNumber})${
              topupNewLoanNumber ? ` Potong Hutang Terbaru ${topupNewLoanNumber}` : ''
            } (Bln ke-${periodNumber})${memberSeg ? ` — ${memberSeg}` : ''} [${receiptNo}]`
          : `Angsuran Pinjaman (${loanNumber}) Bln ke-${periodNumber}${
              memberSeg ? ` — ${memberSeg}` : ''
            } [${receiptNo}]`;

        statements.push(
          env.DB.prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, 'in', ?, 'angsuran_pinjaman', ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            amount,
            cfReferenceId,
            cfDescription,
            dueDateYmd,
            data.user!.id,
            isoTimestamp
          )
        );
        createdCashFlowsCount += 1;
        itemInserted = true;
      }

      if (isTopupRollover) {
        syncedTopupLoanIds.add(loanId);
      } else {
        syncedLoanIds.add(loanId);
      }

      if (itemInserted) {
        syncedCount += 1;
        minDueDate = pickEarliestDate(minDueDate, dueDateYmd, dbSch?.due_date);
      } else {
        skippedCount += 1;
      }
    }

    if (statements.length > 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minDueDate);
      if (dirtyStmt) {
        statements.push(dirtyStmt);
      }
      await executeChunkedBatch(env.DB, statements, 40);
    }

    let cleanedLegacyCount = 0;
    if (syncedLoanIds.size > 0) {
      const saldoCleanup = await runCleanupRedundantSaldoAwal(
        env.DB,
        Array.from(syncedLoanIds)
      );
      cleanedLegacyCount += saldoCleanup.deletedCount;
      errors.push(...saldoCleanup.errors);
    }

    if (syncedTopupLoanIds.size > 0) {
      const topupCleanup = await runCleanupRedundantTopup(
        env.DB,
        Array.from(syncedTopupLoanIds)
      );
      cleanedLegacyCount += topupCleanup.deletedCount;
      errors.push(...topupCleanup.errors);
    }

    if (
      createdReceiptsCount > 0 ||
      createdCashFlowsCount > 0 ||
      cleanedLegacyCount > 0
    ) {
      if (statements.length === 0 && cleanedLegacyCount > 0) {
        await markAllFiscalMonthsDirtySafe(env.DB);
      }
      await safeRecalculateDashboardMetrics(env.DB);
      await writeAuditLog(env.DB, {
        userId: data.user!.id,
        userEmail: data.user!.email,
        performerName: data.user!.full_name,
        tableName: 'loan_repayments',
        recordId: 'sync_installments',
        action: 'SYNC_UNRECEIPTED_INSTALLMENTS',
        newData: {
          syncedCount,
          createdReceiptsCount,
          createdCashFlowsCount,
          skippedCount,
          cleanedLegacyCount,
        },
        notes: `Sinkronisasi angsuran tanpa kwitansi/kas: ${createdReceiptsCount} kwitansi, ${createdCashFlowsCount} arus kas, ${cleanedLegacyCount} duplikasi lama dibersihkan.`,
      });
    }

    return jsonResponse({
      syncedCount,
      createdReceiptsCount,
      createdCashFlowsCount,
      skippedCount,
      cleanedLegacyCount,
      errors,
    });
  }

  return jsonResponse({ error: `Aksi audit-orphan '${action}' tidak dikenali.` }, 400);
};
