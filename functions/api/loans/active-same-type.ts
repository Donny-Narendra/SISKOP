import {
  isValidPeriodKey,
  periodToEffectiveDueDateIso,
} from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import { getEffectivePeriodDateIso, toIntRupiah } from '../../lib/d1Helpers';
import {
  checkActiveSameTypeLoan,
  hydrateLoanEngineState,
  listMemberActiveLoans,
  type LoanD1Row,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

const ID_MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

function formatParallelActiveLoanSummary(row: LoanD1Row) {
  const state = hydrateLoanEngineState(row);
  return {
    id: row.id,
    loan_number: row.loan_number ?? null,
    loan_type_id: row.loan_type_id ?? null,
    loan_type_code: state.loan_type_code,
    loan_type_name: row.loan_type_name ?? null,
    principal_amount: state.principal_amount,
    tenor_months: state.tenor_months,
    first_due_period: state.first_due_period,
    monthly_installment: state.monthly_installment,
    last_installment_amount: state.last_installment_amount,
    paid_terms_count: state.paid_terms_count,
    paid_principal: state.paid_principal,
    remaining_principal: state.remaining_principal,
    next_unpaid_period: state.next_unpaid_period,
    status: row.status ?? 'active',
  };
}

/**
 * GET /api/loans/active-same-type?member_id=...&loan_type_id=...(&loan_type_code=...)
 * Mengembalikan ringkasan pinjaman sejenis aktif langsung dari kolom Engine 1 `loans`
 * serta daftar `parallel_active_loans` anggota tanpa query ke tabel jadwal fisik.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const loanTypeId = (url.searchParams.get('loan_type_id') || '').trim();
  const rawLoanTypeCode = (url.searchParams.get('loan_type_code') || '').trim().toUpperCase();

  if (!memberId || (!loanTypeId && !rawLoanTypeCode)) {
    return jsonResponse(
      { error: 'Parameter member_id dan loan_type_id atau loan_type_code wajib diisi.' },
      400
    );
  }

  let resolvedLoanTypeCode = rawLoanTypeCode;
  if (!resolvedLoanTypeCode && loanTypeId) {
    const ltRow = await env.DB.prepare('SELECT code FROM loan_types WHERE id = ? LIMIT 1')
      .bind(loanTypeId)
      .first<{ code: string | null }>();
    if (ltRow?.code) {
      resolvedLoanTypeCode = ltRow.code.trim().toUpperCase();
    }
  }

  const [activeSameTypeRow, allMemberActiveRows] = await Promise.all([
    resolvedLoanTypeCode
      ? checkActiveSameTypeLoan(env.DB, memberId, resolvedLoanTypeCode)
      : Promise.resolve(null),
    listMemberActiveLoans(env.DB, memberId),
  ]);

  const parallelActiveLoans = allMemberActiveRows.map(formatParallelActiveLoanSummary);

  const sameTypeCandidatesMap = new Map<string, LoanD1Row>();
  if (activeSameTypeRow) {
    sameTypeCandidatesMap.set(activeSameTypeRow.id, activeSameTypeRow);
  }
  for (const row of allMemberActiveRows) {
    const rowCode = String(row.loan_type_code ?? row.lt_code ?? '')
      .trim()
      .toUpperCase();
    const matchesCode = Boolean(resolvedLoanTypeCode && rowCode === resolvedLoanTypeCode);
    const matchesId = Boolean(loanTypeId && row.loan_type_id === loanTypeId);
    if (matchesCode || matchesId) {
      sameTypeCandidatesMap.set(row.id, row);
    }
  }

  const activeLoansWithBalance: Array<{
    row: LoanD1Row;
    state: ReturnType<typeof hydrateLoanEngineState>;
  }> = [];
  let remainingBalance = 0;
  let paidCount = 0;
  let remainingCount = 0;
  let paidPrincipal = 0;
  let oldMonthlyInstallment = 0;
  const unpaidPeriods: string[] = [];

  for (const row of sameTypeCandidatesMap.values()) {
    const state = hydrateLoanEngineState(row);
    if (state.remaining_principal <= 0) {
      continue;
    }

    activeLoansWithBalance.push({ row, state });
    remainingBalance += state.remaining_principal;
    paidCount += state.paid_terms_count;
    paidPrincipal += state.paid_principal;
    remainingCount += Math.max(0, state.tenor_months - state.paid_terms_count);

    const monthlyVal =
      state.monthly_installment > 0
        ? state.monthly_installment
        : toIntRupiah(row.monthly_target ?? row.planned_installment_amount, 0);
    oldMonthlyInstallment += monthlyVal;

    if (state.next_unpaid_period && isValidPeriodKey(state.next_unpaid_period)) {
      unpaidPeriods.push(state.next_unpaid_period);
    }
  }

  if (activeLoansWithBalance.length === 0 || remainingBalance <= 0) {
    return jsonResponse(
      {
        summary: null,
        active_loan: null,
        settlement_amount: 0,
        paid_count: 0,
        remaining_count: 0,
        paid_principal: 0,
        min_allowed_date: null,
        min_allowed_disbursement_date: null,
        parallel_active_loans: parallelActiveLoans,
      },
      200,
      { 'Cache-Control': 'no-store' }
    );
  }

  unpaidPeriods.sort((a, b) => a.localeCompare(b));
  const earliestPeriod = unpaidPeriods[0] ?? null;

  let earliestUnpaidDueDate: string | null = null;
  let earliestUnpaidPeriodLabel: string | null = null;
  let minAllowedDateIso: string | null = null;
  let minAllowedDateLabel: string | null = null;

  if (earliestPeriod) {
    const year = Number(earliestPeriod.slice(0, 4));
    const month = Number(earliestPeriod.slice(5, 7));
    earliestUnpaidDueDate = getEffectivePeriodDateIso(year, month);
    earliestUnpaidPeriodLabel = `${ID_MONTH_NAMES[month - 1]} ${year}`;
    minAllowedDateIso = periodToEffectiveDueDateIso(earliestPeriod);
    minAllowedDateLabel = `01 ${ID_MONTH_NAMES[month - 1]} ${year}`;
  }

  const loanIds = activeLoansWithBalance.map((item) => item.row.id);
  const loanCodes = activeLoansWithBalance.map((item) =>
    String(item.row.loan_number || item.row.id)
  );
  const primaryActiveLoan = formatParallelActiveLoanSummary(activeLoansWithBalance[0]!.row);

  return jsonResponse(
    {
      summary: {
        hasActiveLoan: true,
        loanId: loanIds[0],
        loanCode: loanCodes[0],
        loanIds,
        loanCodes,
        remainingBalance,
        unpaidCount: remainingCount,
        oldMonthlyInstallment,
        earliestUnpaidDueDate,
        earliestUnpaidPeriodLabel,
        minAllowedDateIso,
        minAllowedDateLabel,
        paidCount,
        paidPrincipal,
        remainingCount,
        nextUnpaidPeriod: earliestPeriod,
        minAllowedDisbursementDate: minAllowedDateIso,
      },
      active_loan: primaryActiveLoan,
      settlement_amount: remainingBalance,
      paid_count: paidCount,
      remaining_count: remainingCount,
      paid_principal: paidPrincipal,
      min_allowed_date: minAllowedDateIso,
      min_allowed_disbursement_date: minAllowedDateIso,
      parallel_active_loans: parallelActiveLoans,
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
};
