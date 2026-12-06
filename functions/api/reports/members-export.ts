import { jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

const ACTIVE_LOAN_STATUSES_SQL = "('active', 'approved', 'berjalan', 'disbursed')";

/**
 * GET /api/reports/members-export
 * Mengembalikan dataset lengkap anggota, simpanan, dan pinjaman aktif dari D1 tanpa batas 1.000 baris
 * untuk penyusunan laporan ekspor komprehensif maupun bundle 3-sheet template anggota.
 * Mendukung filter opsional `?member_ids=id1,id2,...`.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawMemberIds = url.searchParams.get('member_ids');
  const requestedMemberIds =
    rawMemberIds !== null
      ? rawMemberIds
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean)
      : null;

  if (requestedMemberIds !== null && requestedMemberIds.length === 0) {
    return jsonResponse(
      {
        members: [],
        depositTypes: [],
        memberDeposits: [],
        depositTransactions: [],
        loanTypes: [],
        loans: [],
        loanSchedules: [],
        loanRepayments: [],
      },
      200
    );
  }

  const [
    membersRes,
    depositTypesRes,
    memberDepositsRes,
    depositTransactionsRes,
    loanTypesRes,
    loansRes,
    loanSchedulesRes,
    loanRepaymentsRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT
         id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
         status, membership_status, tgl_awal_anggota, tgl_keluar_anggota,
         joined_at, suspended_at, suspension_reason,
         master_thp, take_home_pay, angsuran_lain_lain,
         bank_account_number, bank_name, user_id, created_at, updated_at
       FROM anggota
       ORDER BY nama ASC, created_at ASC`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, code, name, frequency_type, default_amount,
         can_be_withdrawn, is_active, created_at, updated_at
       FROM deposit_types
       ORDER BY name ASC`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
       FROM member_deposits`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, member_deposit_id, amount, transaction_type,
         for_month, for_year, period_month, period_year,
         transaction_date, payment_method, reference_no, reference_id,
         description, notes, created_by, created_at
       FROM deposit_transactions`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, code, name, max_duration_months, financing_scheme,
         default_markup_percent, is_active, created_at, updated_at
       FROM loan_types
       ORDER BY code ASC, name ASC`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, loan_number, member_id, loan_type_id, refinanced_loan_id,
         topup_settlement_amount, purpose, item_description,
         amount, principal_amount, cost_price, markup_amount,
         tenor, agreed_tenor_months, monthly_target, planned_installment_amount,
         sisa_pinjaman, status, start_date, transaction_date, disbursed_at,
         approved_by, approved_at, applied_at, notes, created_at, updated_at
       FROM loans
       WHERE LOWER(status) IN ${ACTIVE_LOAN_STATUSES_SQL}`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, loan_id, period_number, due_date, target_amount,
         principal_portion, margin_portion, paid_amount, status,
         created_at, updated_at
       FROM loan_schedules
       WHERE loan_id IN (
         SELECT id FROM loans WHERE LOWER(status) IN ${ACTIVE_LOAN_STATUSES_SQL}
       )`
    ).all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT
         id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
         period_year, period_month, transaction_date, payment_date,
         payment_method, receipt_number, notes, created_by, created_at
       FROM loan_repayments
       WHERE loan_id IN (
         SELECT id FROM loans WHERE LOWER(status) IN ${ACTIVE_LOAN_STATUSES_SQL}
       )`
    ).all<Record<string, unknown>>(),
  ]);

  const targetMemberSet = requestedMemberIds ? new Set(requestedMemberIds) : null;

  const members = (membersRes.results ?? [])
    .filter((row) => !targetMemberSet || targetMemberSet.has(String(row.id ?? '')))
    .map((row) => ({
      ...row,
      master_thp: Number(row.master_thp ?? 0),
      take_home_pay: Number(row.take_home_pay ?? 0),
      angsuran_lain_lain: Number(row.angsuran_lain_lain ?? 0),
    }));

  const depositTypes = (depositTypesRes.results ?? []).map((row) => ({
    ...row,
    default_amount: Number(row.default_amount ?? 0),
    can_be_withdrawn: Number(row.can_be_withdrawn) === 1,
    is_active: Number(row.is_active) === 1,
  }));

  const memberDeposits: Record<string, unknown>[] = (memberDepositsRes.results ?? [])
    .filter((row) => !targetMemberSet || targetMemberSet.has(String(row.member_id ?? '')))
    .map((row) => ({
      ...row,
      balance: Number(row.balance ?? 0),
      is_terminated: Number(row.is_terminated) === 1,
    }));

  const targetDepositIdSet = targetMemberSet
    ? new Set(memberDeposits.map((dep) => String(dep.id ?? '')).filter(Boolean))
    : null;

  const depositTransactions: Record<string, unknown>[] = (depositTransactionsRes.results ?? [])
    .filter(
      (row) => !targetDepositIdSet || targetDepositIdSet.has(String(row.member_deposit_id ?? ''))
    )
    .map((row) => ({
      ...row,
      amount: Number(row.amount ?? 0),
    }));

  const loanTypes: Record<string, unknown>[] = (loanTypesRes.results ?? []).map((row) => ({
    ...row,
    max_duration_months: Number(row.max_duration_months ?? 24),
    default_markup_percent: Number(row.default_markup_percent ?? 0),
    is_active: Number(row.is_active) === 1,
  }));

  const loans: Record<string, unknown>[] = (loansRes.results ?? [])
    .filter((row) => !targetMemberSet || targetMemberSet.has(String(row.member_id ?? '')))
    .map((row) => ({
      ...row,
      topup_settlement_amount: Number(row.topup_settlement_amount ?? 0),
      amount: Number(row.amount ?? 0),
      principal_amount: Number(row.principal_amount ?? 0),
      cost_price: Number(row.cost_price ?? 0),
      markup_amount: Number(row.markup_amount ?? 0),
      tenor: Number(row.tenor ?? 1),
      agreed_tenor_months: Number(row.agreed_tenor_months ?? 1),
      monthly_target: Number(row.monthly_target ?? 0),
      planned_installment_amount: Number(row.planned_installment_amount ?? 0),
      sisa_pinjaman: Number(row.sisa_pinjaman ?? 0),
    }));

  const targetLoanIdSet = targetMemberSet
    ? new Set(loans.map((loan) => String(loan.id ?? '')).filter(Boolean))
    : null;

  const loanSchedules = (loanSchedulesRes.results ?? [])
    .filter((row) => !targetLoanIdSet || targetLoanIdSet.has(String(row.loan_id ?? '')))
    .map((row) => ({
      ...row,
      period_number: Number(row.period_number ?? 0),
      target_amount: Number(row.target_amount ?? 0),
      principal_portion: Number(row.principal_portion ?? 0),
      margin_portion: Number(row.margin_portion ?? 0),
      paid_amount: Number(row.paid_amount ?? 0),
    }));

  const loanRepayments = (loanRepaymentsRes.results ?? [])
    .filter((row) => !targetLoanIdSet || targetLoanIdSet.has(String(row.loan_id ?? '')))
    .map((row) => ({
      ...row,
      amount_paid: Number(row.amount_paid ?? 0),
      principal_portion: Number(row.principal_portion ?? 0),
      margin_portion: Number(row.margin_portion ?? 0),
    }));

  return jsonResponse(
    {
      members,
      depositTypes,
      memberDeposits,
      depositTransactions,
      loanTypes,
      loans,
      loanSchedules,
      loanRepayments,
    },
    200
  );
};
