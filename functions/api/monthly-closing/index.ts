import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import type { MonthlyMemberSummaryStatus } from './preview';

function mapMonthlyClosingRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    fiscal_year: toIntRupiah(row.fiscal_year, 0),
    period_month: toIntRupiah(row.period_month, 0),
    cutoff_date: String(row.cutoff_date || ''),
    opening_cash_balance: toIntRupiah(row.opening_cash_balance, 0),
    monthly_cash_in: toIntRupiah(row.monthly_cash_in, 0),
    monthly_cash_out: toIntRupiah(row.monthly_cash_out, 0),
    closing_cash_balance: toIntRupiah(row.closing_cash_balance, 0),
    total_savings_balance: toIntRupiah(row.total_savings_balance, 0),
    savings_pokok: toIntRupiah(row.savings_pokok, 0),
    savings_wajib: toIntRupiah(row.savings_wajib, 0),
    savings_belanja: toIntRupiah(row.savings_belanja, 0),
    savings_lebaran: toIntRupiah(row.savings_lebaran, 0),
    active_loan_count: toIntRupiah(row.active_loan_count, 0),
    total_loan_receivable: toIntRupiah(row.total_loan_receivable, 0),
    total_store_credit_receivable: toIntRupiah(row.total_store_credit_receivable, 0),
    total_failed_debit_receivable: toIntRupiah(row.total_failed_debit_receivable, 0),
    inventory_valuation: toIntRupiah(row.inventory_valuation, 0),
    unpaid_supplier_debt: toIntRupiah(row.unpaid_supplier_debt, 0),
    shu_accrued_payable: toIntRupiah(row.shu_accrued_payable, 0),
    total_assets: toIntRupiah(row.total_assets, 0),
    total_liabilities: toIntRupiah(row.total_liabilities, 0),
    initial_capital_and_reserves: toIntRupiah(row.initial_capital_and_reserves, 0),
    total_equity: toIntRupiah(row.total_equity, 0),
    total_passiva: toIntRupiah(row.total_passiva, 0),
    monthly_revenue: toIntRupiah(row.monthly_revenue, 0),
    monthly_cogs: toIntRupiah(row.monthly_cogs, 0),
    monthly_financing_margin: toIntRupiah(row.monthly_financing_margin, 0),
    monthly_opname_impact: toIntRupiah(row.monthly_opname_impact, 0),
    monthly_opex: toIntRupiah(row.monthly_opex, 0),
    monthly_net_shu: toIntRupiah(row.monthly_net_shu, 0),
    ytd_revenue: toIntRupiah(row.ytd_revenue, 0),
    ytd_cogs: toIntRupiah(row.ytd_cogs, 0),
    ytd_financing_margin: toIntRupiah(row.ytd_financing_margin, 0),
    ytd_opname_impact: toIntRupiah(row.ytd_opname_impact, 0),
    ytd_opex: toIntRupiah(row.ytd_opex, 0),
    ytd_net_shu: toIntRupiah(row.ytd_net_shu, 0),
    minutes_number: row.minutes_number ? String(row.minutes_number) : null,
    meeting_date: row.meeting_date ? String(row.meeting_date) : null,
    attendees: row.attendees ? String(row.attendees) : null,
    evaluation_notes: row.evaluation_notes ? String(row.evaluation_notes) : null,
    approved_by: row.approved_by ? String(row.approved_by) : null,
    approved_at: String(row.approved_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function mapMonthlyMemberSummaryRow(row: Record<string, unknown>) {
  const closingLoan = toIntRupiah(row.closing_loan, 0);
  const closingStoreCredit = toIntRupiah(row.closing_store_credit, 0);
  const closingFailedDebit = toIntRupiah(row.closing_failed_debit, 0);
  const closingSisaKliring = toIntRupiah(row.closing_sisa_kliring, 0);
  const upperStatus = String(row.member_status || '').trim().toUpperCase();
  const memberStatus: MonthlyMemberSummaryStatus =
    upperStatus === 'RESIGNED_DEBT'
      ? 'RESIGNED_DEBT'
      : upperStatus === 'RESIGNED'
        ? 'RESIGNED'
        : 'ACTIVE';
  return {
    id: String(row.id),
    monthly_closing_id: row.monthly_closing_id ? String(row.monthly_closing_id) : null,
    fiscal_year: toIntRupiah(row.fiscal_year, 0),
    period_month: toIntRupiah(row.period_month, 0),
    member_id: String(row.member_id),
    member_nrp: String(row.member_nrp || ''),
    member_name: String(row.member_name || ''),
    satker: row.satker ? String(row.satker).trim() : null,
    nomor_referensi: row.nomor_referensi ? String(row.nomor_referensi).trim() : null,
    member_status: memberStatus,
    opening_pokok: toIntRupiah(row.opening_pokok, 0),
    in_pokok: toIntRupiah(row.in_pokok, 0),
    out_pokok: toIntRupiah(row.out_pokok, 0),
    closing_pokok: toIntRupiah(row.closing_pokok, 0),
    opening_wajib: toIntRupiah(row.opening_wajib, 0),
    in_wajib: toIntRupiah(row.in_wajib, 0),
    out_wajib: toIntRupiah(row.out_wajib, 0),
    closing_wajib: toIntRupiah(row.closing_wajib, 0),
    opening_belanja: toIntRupiah(row.opening_belanja, 0),
    in_belanja: toIntRupiah(row.in_belanja, 0),
    out_belanja: toIntRupiah(row.out_belanja, 0),
    closing_belanja: toIntRupiah(row.closing_belanja, 0),
    opening_lebaran: toIntRupiah(row.opening_lebaran, 0),
    in_lebaran: toIntRupiah(row.in_lebaran, 0),
    out_lebaran: toIntRupiah(row.out_lebaran, 0),
    closing_lebaran: toIntRupiah(row.closing_lebaran, 0),
    closing_savings_total: toIntRupiah(row.closing_savings_total, 0),
    opening_loan: toIntRupiah(row.opening_loan, 0),
    new_loan: toIntRupiah(row.new_loan, 0),
    paid_loan: toIntRupiah(row.paid_loan, 0),
    closing_loan: closingLoan,
    opening_store_credit: toIntRupiah(row.opening_store_credit, 0),
    new_store_credit: toIntRupiah(row.new_store_credit, 0),
    paid_store_credit: toIntRupiah(row.paid_store_credit, 0),
    closing_store_credit: closingStoreCredit,
    opening_failed_debit: toIntRupiah(row.opening_failed_debit, 0),
    new_failed_debit: toIntRupiah(row.new_failed_debit, 0),
    paid_failed_debit: toIntRupiah(row.paid_failed_debit, 0),
    closing_failed_debit: closingFailedDebit,
    closing_sisa_kliring: closingSisaKliring,
    closing_total_receivables: closingLoan + closingStoreCredit + closingFailedDebit,
    monthly_shopping: toIntRupiah(row.monthly_shopping, 0),
    ytd_shopping: toIntRupiah(row.ytd_shopping, 0),
    monthly_loan_margin: toIntRupiah(row.monthly_loan_margin, 0),
    ytd_loan_margin: toIntRupiah(row.ytd_loan_margin, 0),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const today = getTodayJakartaIso();
  const defaultYear = Number(today.slice(0, 4));
  const rawYear = url.searchParams.get('year');
  const rawMonth = url.searchParams.get('month');

  const fiscalYear =
    rawYear !== null && rawYear.trim() !== '' ? Math.trunc(Number(rawYear)) : defaultYear;
  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }

  let periodMonth: number | null = null;
  if (rawMonth !== null && rawMonth.trim() !== '') {
    periodMonth = Math.trunc(Number(rawMonth));
    if (!Number.isInteger(periodMonth) || periodMonth < 1 || periodMonth > 12) {
      return jsonResponse({ error: 'Parameter month tidak valid (wajib 1-12).' }, 400);
    }
  }

  const closingsRes = await env.DB.prepare(
    `SELECT *
     FROM monthly_closings
     WHERE fiscal_year = ?
     ORDER BY period_month ASC`
  )
    .bind(fiscalYear)
    .all<Record<string, unknown>>();

  const closings = (closingsRes.results ?? []).map(mapMonthlyClosingRow);

  let memberSummaries: ReturnType<typeof mapMonthlyMemberSummaryRow>[] = [];
  if (periodMonth !== null) {
    const mmsRes = await env.DB.prepare(
      `SELECT mms.*, a.satker AS satker, a.nomor_referensi AS nomor_referensi
       FROM monthly_member_summaries mms
       LEFT JOIN anggota a ON a.id = mms.member_id
       WHERE mms.fiscal_year = ? AND mms.period_month = ?
       ORDER BY mms.member_nrp ASC`
    )
      .bind(fiscalYear, periodMonth)
      .all<Record<string, unknown>>();

    memberSummaries = (mmsRes.results ?? [])
      .map(mapMonthlyMemberSummaryRow)
      .sort((a, b) =>
        a.member_nrp.localeCompare(b.member_nrp, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );
  }

  return jsonResponse(
    {
      fiscalYear,
      periodMonth,
      closings,
      memberSummaries,
    },
    200
  );
};
