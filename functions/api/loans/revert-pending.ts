import { parseLoanPaymentHistoryJson } from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildMarkAllFiscalMonthsDirtyStmt } from '../../lib/fiscalMonthlySummary';
import { buildBumpActiveLoansSyncStmt } from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface TargetLoanRow {
  id: string;
  loan_number: string | null;
  status: string;
  principal_amount: number | null;
  amount: number | null;
  paid_terms_count: number | null;
  paid_principal: number | null;
  payment_history_json: string | null;
}

const REVERTABLE_STATUSES_SQL =
  "('active', 'ACTIVE', 'approved', 'APPROVED', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED', 'paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED')";
const NON_REVERTABLE_STATUS_SET = new Set(['pending', 'draft', 'rejected']);

function hasRecordedLoanPayments(loan: TargetLoanRow): boolean {
  const paidTermsCount = Math.max(0, Math.trunc(Number(loan.paid_terms_count ?? 0) || 0));
  const paidPrincipal = Math.max(0, toIntRupiah(loan.paid_principal, 0));
  const paymentHistory = parseLoanPaymentHistoryJson(loan.payment_history_json);
  return paidTermsCount > 0 || paidPrincipal > 0 || paymentHistory.length > 0;
}

/**
 * POST /api/loans/revert-pending
 * Mengembalikan kontrak pinjaman yang belum memiliki pembayaran ke status 'pending' pada Mesin 1:
 * - Menolak 409 jika sudah ada pembayaran (`paid_terms_count > 0`, `paid_principal > 0`, atau `payment_history_json` tidak kosong).
 * - Mereset kolom Mesin 1 + menghapus cash_flow pencairan terkait + 1x bump sync_versions('active_loans').
 * - Tidak menulis/membaca tabel jadwal fisik, riwayat angsuran lama, maupun tabel log audit.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  const targetLoanId =
    typeof body?.loan_id === 'string' && body.loan_id.trim()
      ? body.loan_id.trim()
      : typeof body?.id === 'string' && body.id.trim()
        ? body.id.trim()
        : '';

  const rawPhrase =
    typeof body?.confirmation_phrase === 'string'
      ? body.confirmation_phrase
      : typeof body?.p_confirmation_phrase === 'string'
        ? body.p_confirmation_phrase
        : '';
  const confirmationPhrase = rawPhrase.trim();

  if (!targetLoanId && confirmationPhrase !== 'RESET PINJAMAN') {
    return jsonResponse(
      { error: 'Frasa konfirmasi tidak valid. Ketik tepat: RESET PINJAMAN' },
      400
    );
  }
  if (targetLoanId && rawPhrase !== '' && confirmationPhrase !== 'RESET PINJAMAN') {
    return jsonResponse(
      { error: 'Frasa konfirmasi tidak valid. Ketik tepat: RESET PINJAMAN' },
      400
    );
  }

  let targetLoans: TargetLoanRow[] = [];

  if (targetLoanId) {
    const singleLoan = await context.env.DB.prepare(
      `SELECT id, loan_number, status, principal_amount, amount,
              paid_terms_count, paid_principal, payment_history_json
       FROM loans
       WHERE id = ?
       LIMIT 1`
    )
      .bind(targetLoanId)
      .first<TargetLoanRow>();

    if (!singleLoan) {
      return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
    }
    if (NON_REVERTABLE_STATUS_SET.has(String(singleLoan.status || '').trim().toLowerCase())) {
      return jsonResponse(
        {
          error: `Pinjaman berstatus '${singleLoan.status}' tidak dapat dikembalikan ke Pending.`,
        },
        409
      );
    }
    targetLoans = [singleLoan];
  } else {
    const targetLoansRes = await context.env.DB.prepare(
      `SELECT id, loan_number, status, principal_amount, amount,
              paid_terms_count, paid_principal, payment_history_json
       FROM loans
       WHERE status IN ${REVERTABLE_STATUSES_SQL}`
    ).all<TargetLoanRow>();

    targetLoans = targetLoansRes.results ?? [];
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
  }

  const paidLoans = targetLoans.filter(hasRecordedLoanPayments);
  if (paidLoans.length > 0) {
    const sampleCodes = paidLoans
      .slice(0, 5)
      .map((l) => String(l.loan_number || l.id))
      .join(', ');
    return jsonResponse(
      {
        error: `Tidak dapat mengembalikan ke Pending karena sudah terdapat pembayaran angsuran tercatat pada ${paidLoans.length} pinjaman (${sampleCodes}). Gunakan Cancel Pembayaran terlebih dahulu.`,
      },
      409
    );
  }

  const nowIso = new Date().toISOString();
  const dirtyStmt = buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso);
  const syncStmt = buildBumpActiveLoansSyncStmt(context.env.DB);

  const deleteCashFlowStmt = targetLoanId
    ? context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(targetLoanId)
    : context.env.DB.prepare(
        `DELETE FROM cash_flow
         WHERE reference_id IN (
           SELECT id FROM loans
           WHERE status IN ${REVERTABLE_STATUSES_SQL}
         )`
      );

  const resetLoansStmt = targetLoanId
    ? context.env.DB.prepare(
        `UPDATE loans
         SET status = 'pending',
             sisa_pinjaman = COALESCE(NULLIF(principal_amount, 0), amount, 0),
             remaining_principal = COALESCE(NULLIF(principal_amount, 0), amount, 0),
             paid_terms_count = 0,
             paid_principal = 0,
             payment_history_json = '[]',
             monthly_summary_json = '{}',
             yearly_summary_json = '{}',
             closed_at = NULL,
             closed_reason = NULL,
             next_unpaid_period = NULL,
             start_date = NULL,
             approved_by = NULL,
             approved_at = NULL,
             disbursed_at = NULL,
             updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, targetLoanId)
    : context.env.DB.prepare(
        `UPDATE loans
         SET status = 'pending',
             sisa_pinjaman = COALESCE(NULLIF(principal_amount, 0), amount, 0),
             remaining_principal = COALESCE(NULLIF(principal_amount, 0), amount, 0),
             paid_terms_count = 0,
             paid_principal = 0,
             payment_history_json = '[]',
             monthly_summary_json = '{}',
             yearly_summary_json = '{}',
             closed_at = NULL,
             closed_reason = NULL,
             next_unpaid_period = NULL,
             start_date = NULL,
             approved_by = NULL,
             approved_at = NULL,
             disbursed_at = NULL,
             updated_at = ?
         WHERE status IN ${REVERTABLE_STATUSES_SQL}`
      ).bind(nowIso);

  const batchStmts: D1PreparedStatement[] = [
    deleteCashFlowStmt,
    resetLoansStmt,
    ...(dirtyStmt ? [dirtyStmt] : []),
    syncStmt,
  ];

  const batchResults = await context.env.DB.batch(batchStmts);

  await safeRecalculateDashboardMetrics(context.env.DB);

  const deletedCashFlow = Number(batchResults[0]?.meta?.changes ?? 0);
  const revertedCount = Number(batchResults[1]?.meta?.changes ?? targetLoans.length);

  return jsonResponse(
    {
      success: true,
      revertedCount,
      reverted_count: revertedCount,
      deletedCashFlow,
      deletedSchedules: 0,
      deletedRepayments: 0,
      message: `${revertedCount} pinjaman berhasil dikembalikan ke status Menunggu Persetujuan (Pending).`,
    },
    200
  );
};
