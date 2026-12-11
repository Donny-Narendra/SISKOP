import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildMarkAllFiscalMonthsDirtyStmt } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface TargetLoanRow {
  id: string;
  loan_number: string | null;
  status: string;
}

const NON_REVERTABLE_STATUSES_SQL = "('pending', 'draft', 'rejected')";

/**
 * POST /api/loans/revert-pending
 * Mengembalikan seluruh kontrak pinjaman yang sudah disetujui/berjalan/lunas ke status 'pending',
 * membersihkan jadwal angsuran, riwayat pembayaran, serta entri arus kas terkait secara atomik.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  const rawPhrase =
    typeof body?.confirmation_phrase === 'string'
      ? body.confirmation_phrase
      : typeof body?.p_confirmation_phrase === 'string'
        ? body.p_confirmation_phrase
        : '';
  const confirmationPhrase = rawPhrase.trim();

  if (confirmationPhrase !== 'RESET PINJAMAN') {
    return jsonResponse(
      { error: 'Frasa konfirmasi tidak valid. Ketik tepat: RESET PINJAMAN' },
      400
    );
  }

  const targetLoansRes = await context.env.DB.prepare(
    `SELECT id, loan_number, status
     FROM loans
     WHERE LOWER(COALESCE(status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}`
  ).all<TargetLoanRow>();

  const targetLoans = targetLoansRes.results ?? [];
  if (targetLoans.length === 0) {
    return jsonResponse(
      {
        success: true,
        revertedCount: 0,
        reverted_count: 0,
        deletedCashFlow: 0,
        deletedSchedules: 0,
        deletedRepayments: 0,
        message: 'Tidak ada pinjaman berjalan atau disetujui yang perlu dikembalikan ke Pending.',
      },
      200
    );
  }

  const nowIso = new Date().toISOString();
  const dirtyStmt = buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso);

  const batchResults = await context.env.DB.batch([
    context.env.DB.prepare(
      `DELETE FROM cash_flow
       WHERE reference_id IN (
         SELECT id FROM loans
         WHERE LOWER(COALESCE(status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}
       )
       OR reference_id IN (
         SELECT ls.id
         FROM loan_schedules ls
         INNER JOIN loans l ON l.id = ls.loan_id
         WHERE LOWER(COALESCE(l.status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}
       )
       OR reference_id IN (
         SELECT lr.id
         FROM loan_repayments lr
         INNER JOIN loans l ON l.id = lr.loan_id
         WHERE LOWER(COALESCE(l.status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}
       )`
    ),
    context.env.DB.prepare(
      `DELETE FROM loan_repayments
       WHERE loan_id IN (
         SELECT id FROM loans
         WHERE LOWER(COALESCE(status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}
       )`
    ),
    context.env.DB.prepare(
      `DELETE FROM loan_schedules
       WHERE loan_id IN (
         SELECT id FROM loans
         WHERE LOWER(COALESCE(status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}
       )`
    ),
    context.env.DB.prepare(
      `UPDATE loans
       SET status = 'pending',
           sisa_pinjaman = COALESCE(NULLIF(principal_amount, 0), amount, 0),
           start_date = NULL,
           approved_by = NULL,
           approved_at = NULL,
           disbursed_at = NULL,
           updated_at = ?
       WHERE LOWER(COALESCE(status, '')) NOT IN ${NON_REVERTABLE_STATUSES_SQL}`
    ).bind(nowIso),
    ...(dirtyStmt ? [dirtyStmt] : []),
  ]);

  await safeRecalculateDashboardMetrics(context.env.DB);

  const deletedCashFlow = Number(batchResults[0]?.meta?.changes ?? 0);
  const deletedRepayments = Number(batchResults[1]?.meta?.changes ?? 0);
  const deletedSchedules = Number(batchResults[2]?.meta?.changes ?? 0);
  const revertedCount = Number(batchResults[3]?.meta?.changes ?? targetLoans.length);

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loans',
    recordId: 'BULK',
    action: 'REVERT_TO_PENDING',
    oldData: {
      target_count: targetLoans.length,
      statuses: Array.from(new Set(targetLoans.map((l) => l.status))),
    },
    newData: {
      reverted_count: revertedCount,
      deleted_cash_flow: deletedCashFlow,
      deleted_schedules: deletedSchedules,
      deleted_repayments: deletedRepayments,
    },
    notes: `Admin mengembalikan ${revertedCount} kontrak pinjaman ke status Menunggu Persetujuan (Pending).`,
  });

  return jsonResponse(
    {
      success: true,
      revertedCount,
      reverted_count: revertedCount,
      deletedCashFlow,
      deletedSchedules,
      deletedRepayments,
      message: `${revertedCount} pinjaman berhasil dikembalikan ke status Menunggu Persetujuan (Pending).`,
    },
    200
  );
};
