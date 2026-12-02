import { supabase } from '../lib/supabaseClient';
import { fetchAllPaginatedSafe } from '../utils/supabasePagination';
import {
  deduplicateClearanceRowsInMemory,
  descriptionContainsClearanceMemberNrp,
  isClearanceLoanRepayment,
  isClearanceWithdrawalTx,
  isMemberClearanceCategory,
  isResignedMemberRecord,
  stripResignedNrpPrefix,
} from '../utils/clearanceCashFlowFormat';
import { isPosCashSaleCategory } from '../utils/posCashFlowFormat';
import { normalizeDepositTypeCode } from './savingsRateService';
import { calculateRepaymentPortions } from './loanService';
import {
  filterRedundantLegacySaldoAwalRepayments,
  filterRedundantLegacyTopupRepayments,
  isTopupCompensationPaymentMethod,
} from './orphanAuditService';
import {
  getEffectivePeriodDateIso,
  isOpeningBalanceLoanRecord,
} from '../utils/depositCashFlowFormat';

export type MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED';

export interface MemberActiveLoanTypeBreakdown {
  typeId?: string | null;
  typeCode?: string | null;
  typeName: string;
  remaining: number;
}

export interface MonthlyMemberSummaryRow {
  memberId: string;
  memberNrp: string;
  memberName: string;
  satker?: string | null;
  nomorReferensi?: string | null;
  memberStatus: MonthlyMemberSummaryStatus;
  openingPokok: number;
  inPokok: number;
  outPokok: number;
  closingPokok: number;
  openingWajib: number;
  inWajib: number;
  outWajib: number;
  closingWajib: number;
  openingBelanja: number;
  inBelanja: number;
  outBelanja: number;
  closingBelanja: number;
  openingLebaran: number;
  inLebaran: number;
  outLebaran: number;
  closingLebaran: number;
  closingSavingsTotal: number;
  openingLoan: number;
  newLoan: number;
  paidLoan: number;
  closingLoan: number;
  activeLoanTypes?: MemberActiveLoanTypeBreakdown[];
  openingStoreCredit: number;
  newStoreCredit: number;
  paidStoreCredit: number;
  closingStoreCredit: number;
  openingFailedDebit?: number;
  newFailedDebit?: number;
  paidFailedDebit?: number;
  closingFailedDebit?: number;
  closingTotalReceivables?: number;
  monthlyShopping: number;
  ytdShopping: number;
  monthlyLoanMargin: number;
  ytdLoanMargin: number;
}

export interface MonthlyMemberSummaryRecord {
  id: string;
  monthly_closing_id: string | null;
  fiscal_year: number;
  period_month: number;
  member_id: string;
  member_nrp: string;
  member_name: string;
  satker?: string | null;
  nomor_referensi?: string | null;
  member_status: MonthlyMemberSummaryStatus;
  opening_pokok: number;
  in_pokok: number;
  out_pokok: number;
  closing_pokok: number;
  opening_wajib: number;
  in_wajib: number;
  out_wajib: number;
  closing_wajib: number;
  opening_belanja: number;
  in_belanja: number;
  out_belanja: number;
  closing_belanja: number;
  opening_lebaran: number;
  in_lebaran: number;
  out_lebaran: number;
  closing_lebaran: number;
  closing_savings_total: number;
  opening_loan: number;
  new_loan: number;
  paid_loan: number;
  closing_loan: number;
  active_loan_types?: MemberActiveLoanTypeBreakdown[];
  opening_store_credit: number;
  new_store_credit: number;
  paid_store_credit: number;
  closing_store_credit: number;
  opening_failed_debit?: number;
  new_failed_debit?: number;
  paid_failed_debit?: number;
  closing_failed_debit?: number;
  closing_total_receivables?: number;
  monthly_shopping: number;
  ytd_shopping: number;
  monthly_loan_margin: number;
  ytd_loan_margin: number;
  created_at: string;
  updated_at: string;
}

export interface MonthlyBalanceSheetSummary {
  closingCashBalance: number;
  totalLoanReceivable: number;
  totalStoreCreditReceivable: number;
  totalFailedDebitReceivable: number;
  inventoryValuation: number;
  totalAssets: number;
  totalSavingsBalance: number;
  unpaidSupplierDebt: number;
  totalLiabilities: number;
  initialCapitalAndReserves: number;
  ytdNetShu: number;
  totalEquity: number;
  totalPassiva: number;
  isBalanced: boolean;
}

export interface MonthlyClosingSnapshot {
  fiscalYear: number;
  periodMonth: number;
  cutoffDate: string;
  openingCashBalance: number;
  monthlyCashIn: number;
  monthlyCashOut: number;
  closingCashBalance: number;
  totalSavingsBalance: number;
  savingsPokok: number;
  savingsWajib: number;
  savingsBelanja: number;
  savingsLebaran: number;
  activeLoanCount: number;
  totalLoanReceivable: number;
  totalStoreCreditReceivable: number;
  totalFailedDebitReceivable?: number;
  inventoryValuation: number;
  unpaidSupplierDebt?: number;
  totalAssets?: number;
  totalLiabilities?: number;
  initialCapitalAndReserves?: number;
  totalEquity?: number;
  totalPassiva?: number;
  monthlyRevenue: number;
  monthlyCogs: number;
  monthlyGrossProfit: number;
  monthlyFinancingMargin: number;
  monthlyOpnameImpact: number;
  monthlyOpex: number;
  monthlyNetShu: number;
  ytdRevenue: number;
  ytdCogs: number;
  ytdGrossProfit: number;
  ytdFinancingMargin: number;
  ytdOpnameImpact: number;
  ytdOpex: number;
  ytdNetShu: number;
  memberSummaries?: MonthlyMemberSummaryRow[];
  rollForwardSource?: {
    fiscalYear: number;
    periodMonth: number;
    mode: 'roll_forward' | 'bootstrap';
  } | null;
}

export interface MonthlyClosingRecord {
  id: string;
  fiscal_year: number;
  period_month: number;
  cutoff_date: string;
  opening_cash_balance: number;
  monthly_cash_in: number;
  monthly_cash_out: number;
  closing_cash_balance: number;
  total_savings_balance: number;
  savings_pokok: number;
  savings_wajib: number;
  savings_belanja: number;
  savings_lebaran: number;
  active_loan_count: number;
  total_loan_receivable: number;
  total_store_credit_receivable: number;
  total_failed_debit_receivable?: number;
  inventory_valuation: number;
  unpaid_supplier_debt?: number;
  total_assets?: number;
  total_liabilities?: number;
  initial_capital_and_reserves?: number;
  total_equity?: number;
  total_passiva?: number;
  monthly_revenue: number;
  monthly_cogs: number;
  monthly_financing_margin: number;
  monthly_opname_impact?: number;
  monthly_opex: number;
  monthly_net_shu: number;
  ytd_revenue?: number;
  ytd_cogs?: number;
  ytd_financing_margin?: number;
  ytd_opname_impact?: number;
  ytd_opex?: number;
  ytd_net_shu: number;
  minutes_number: string | null;
  meeting_date: string | null;
  attendees: string | null;
  evaluation_notes: string | null;
  approved_by: string | null;
  approved_at: string;
  updated_at: string;
}

/**
 * Menghitung ringkasan keseimbangan neraca akhir bulan dua sisi (Aktiva = Passiva),
 * termasuk Modal Awal & Cadangan Koperasi serta SHU Tahun Berjalan (YTD) pada sisi Passiva.
 */
export function computeMonthlyBalanceSheet(
  input: Pick<
    MonthlyClosingSnapshot,
    | 'closingCashBalance'
    | 'totalLoanReceivable'
    | 'totalStoreCreditReceivable'
    | 'totalFailedDebitReceivable'
    | 'inventoryValuation'
    | 'totalSavingsBalance'
    | 'unpaidSupplierDebt'
    | 'ytdNetShu'
  >
): MonthlyBalanceSheetSummary {
  const closingCashBalance = Math.round(Number(input.closingCashBalance) || 0);
  const totalLoanReceivable = Math.round(Number(input.totalLoanReceivable) || 0);
  const totalStoreCreditReceivable = Math.round(Number(input.totalStoreCreditReceivable) || 0);
  const totalFailedDebitReceivable = Math.max(
    0,
    Math.round(Number(input.totalFailedDebitReceivable) || 0)
  );
  const inventoryValuation = Math.max(0, Math.round(Number(input.inventoryValuation) || 0));
  const totalAssets =
    closingCashBalance +
    totalLoanReceivable +
    totalStoreCreditReceivable +
    totalFailedDebitReceivable +
    inventoryValuation;

  const totalSavingsBalance = Math.max(0, Math.round(Number(input.totalSavingsBalance) || 0));
  const unpaidSupplierDebt = Math.max(0, Math.round(Number(input.unpaidSupplierDebt) || 0));
  const totalLiabilities = totalSavingsBalance + unpaidSupplierDebt;

  const ytdNetShu = Math.round(Number(input.ytdNetShu) || 0);
  const initialCapitalAndReserves = totalAssets - totalLiabilities - ytdNetShu;
  const totalEquity = initialCapitalAndReserves + ytdNetShu;
  const totalPassiva = totalLiabilities + totalEquity;

  return {
    closingCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    totalAssets,
    totalSavingsBalance,
    unpaidSupplierDebt,
    totalLiabilities,
    initialCapitalAndReserves,
    ytdNetShu,
    totalEquity,
    totalPassiva,
    isBalanced: totalAssets === totalPassiva,
  };
}

export interface SaveMonthlyClosingPayload {
  snapshot: MonthlyClosingSnapshot;
  minutesNumber?: string;
  meetingDate?: string;
  attendees?: string;
  evaluationNotes?: string;
}

export const MONTH_NAMES_ID = [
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

export function getMonthNameId(month: number): string {
  return MONTH_NAMES_ID[month - 1] ?? `Bulan ${month}`;
}

function isMissingTableOrSchemaErr(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}

function isMissingColumnErr(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('schema cache')
  );
}

async function fetchInChunks<T = any>(
  tableName: string,
  selectColumns: string,
  filterColumn: string,
  ids: string[],
  chunkSize = 500
): Promise<{ data: T[]; error: any }> {
  if (ids.length === 0) return { data: [], error: null };
  const all: T[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const res = await fetchAllPaginatedSafe<T>(() => {
      const t: any = supabase?.from?.(tableName);
      if (!t || typeof t.select !== 'function') return null;
      const q = t.select(selectColumns);
      return q && typeof q.in === 'function' ? q.in(filterColumn, chunk) : q;
    });
    if (res.error) return { data: all, error: res.error };
    all.push(...res.data);
  }
  return { data: all, error: null };
}

function extractDatePart(raw?: string | null): string {
  if (!raw) return '';
  const slice = String(raw).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(slice) ? slice : '';
}

function resolveCashFlowEffectiveDate(row: any): string {
  return extractDatePart(row?.transaction_date) || extractDatePart(row?.created_at);
}

function resolveSaleEffectiveDate(sale: any): string {
  const txDate = extractDatePart(sale?.transaction_date);
  if (txDate) return txDate;
  const py = Number(sale?.period_year);
  const pm = Number(sale?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractDatePart(sale?.created_at);
}

function resolveStoreCreditPaymentEffectiveDate(p: any): string {
  const txDate = extractDatePart(p?.transaction_date);
  if (txDate) return txDate;
  const py = Number(p?.period_year);
  const pm = Number(p?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractDatePart(p?.payment_date) || extractDatePart(p?.created_at);
}

function resolveFailedDebitTxEffectiveDate(tx: any): string {
  const py = Number(tx?.period_year);
  const pm = Number(tx?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return (
    extractDatePart(tx?.transaction_date) ||
    extractDatePart(tx?.tx_date) ||
    extractDatePart(tx?.created_at)
  );
}

function classifyFailedDebitTxPeriod(
  tx: any,
  year: number,
  month: number,
  monthStartDate: string,
  monthEndDate: string
): 'before' | 'in_month' | 'after' {
  const py = Number(tx?.period_year);
  const pm = Number(tx?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    if (py < year || (py === year && pm < month)) return 'before';
    if (py === year && pm === month) return 'in_month';
    return 'after';
  }
  const effDate = resolveFailedDebitTxEffectiveDate(tx);
  if (effDate) {
    if (effDate < monthStartDate) return 'before';
    if (effDate <= monthEndDate) return 'in_month';
    return 'after';
  }
  return 'in_month';
}

function resolveLoanEffectiveDate(loan: any): string {
  return (
    extractDatePart(loan?.transaction_date) ||
    extractDatePart(loan?.disbursed_at) ||
    extractDatePart(loan?.start_date) ||
    extractDatePart(loan?.created_at)
  );
}

function resolveLoanRepaymentEffectiveDate(r: any): string {
  const method = String(r?.payment_method || '').toUpperCase().trim();
  if (method !== 'POTONG_SIMPANAN_KLIRING' && !isTopupCompensationPaymentMethod(method)) {
    const py = Number(r?.period_year);
    const pm = Number(r?.period_month);
    if (
      Number.isInteger(py) &&
      py >= 1900 &&
      py <= 2100 &&
      Number.isInteger(pm) &&
      pm >= 1 &&
      pm <= 12
    ) {
      return getEffectivePeriodDateIso(py, pm);
    }
  }
  return (
    extractDatePart(r?.transaction_date) ||
    extractDatePart(r?.payment_date) ||
    extractDatePart(r?.created_at)
  );
}

function classifyLoanRepaymentPeriod(
  r: any,
  year: number,
  month: number,
  monthStartDate: string,
  monthEndDate: string
): 'before' | 'in_month' | 'after' {
  const method = String(r?.payment_method || '').toUpperCase().trim();
  if (method !== 'POTONG_SIMPANAN_KLIRING' && !isTopupCompensationPaymentMethod(method)) {
    const py = Number(r?.period_year);
    const pm = Number(r?.period_month);
    if (
      Number.isInteger(py) &&
      py >= 1900 &&
      py <= 2100 &&
      Number.isInteger(pm) &&
      pm >= 1 &&
      pm <= 12
    ) {
      if (py < year || (py === year && pm < month)) return 'before';
      if (py === year && pm === month) return 'in_month';
      return 'after';
    }
  }

  const effDate = resolveLoanRepaymentEffectiveDate(r);
  if (effDate) {
    if (effDate < monthStartDate) return 'before';
    if (effDate <= monthEndDate) return 'in_month';
    return 'after';
  }
  return 'in_month';
}

export function isOpeningCashFlowCategory(category?: string | null): boolean {
  const norm = String(category || '').toUpperCase().trim();
  return norm === 'SALDO_AWAL_SIMPANAN' || norm.startsWith('SALDO_AWAL');
}

function mapMonthlyClosingRow(row: any): MonthlyClosingRecord {
  const closingCashBalance = Number(row.closing_cash_balance ?? 0);
  const totalSavingsBalance = Number(row.total_savings_balance ?? 0);
  const totalLoanReceivable = Number(row.total_loan_receivable ?? 0);
  const totalStoreCreditReceivable = Number(row.total_store_credit_receivable ?? 0);
  const totalFailedDebitReceivable = Number(row.total_failed_debit_receivable ?? 0);
  const inventoryValuation = Number(row.inventory_valuation ?? 0);
  const unpaidSupplierDebt = Number(row.unpaid_supplier_debt ?? 0);
  const ytdNetShu = Number(row.ytd_net_shu ?? 0);

  const fallbackBalance = computeMonthlyBalanceSheet({
    closingCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    totalSavingsBalance,
    unpaidSupplierDebt,
    ytdNetShu,
  });

  const hasStoredBalance =
    row.total_assets !== undefined &&
    row.total_assets !== null &&
    row.total_passiva !== undefined &&
    row.total_passiva !== null &&
    !(
      Number(row.total_assets) === 0 &&
      Number(row.total_passiva) === 0 &&
      fallbackBalance.totalAssets !== 0
    );

  return {
    id: String(row.id),
    fiscal_year: Number(row.fiscal_year),
    period_month: Number(row.period_month),
    cutoff_date: String(row.cutoff_date || ''),
    opening_cash_balance: Number(row.opening_cash_balance ?? 0),
    monthly_cash_in: Number(row.monthly_cash_in ?? 0),
    monthly_cash_out: Number(row.monthly_cash_out ?? 0),
    closing_cash_balance: closingCashBalance,
    total_savings_balance: totalSavingsBalance,
    savings_pokok: Number(row.savings_pokok ?? 0),
    savings_wajib: Number(row.savings_wajib ?? 0),
    savings_belanja: Number(row.savings_belanja ?? 0),
    savings_lebaran: Number(row.savings_lebaran ?? 0),
    active_loan_count: Number(row.active_loan_count ?? 0),
    total_loan_receivable: totalLoanReceivable,
    total_store_credit_receivable: totalStoreCreditReceivable,
    total_failed_debit_receivable: totalFailedDebitReceivable,
    inventory_valuation: inventoryValuation,
    unpaid_supplier_debt: fallbackBalance.unpaidSupplierDebt,
    total_assets: hasStoredBalance ? Number(row.total_assets) : fallbackBalance.totalAssets,
    total_liabilities:
      hasStoredBalance && row.total_liabilities !== undefined && row.total_liabilities !== null
        ? Number(row.total_liabilities)
        : fallbackBalance.totalLiabilities,
    initial_capital_and_reserves:
      hasStoredBalance &&
      row.initial_capital_and_reserves !== undefined &&
      row.initial_capital_and_reserves !== null
        ? Number(row.initial_capital_and_reserves)
        : fallbackBalance.initialCapitalAndReserves,
    total_equity:
      hasStoredBalance && row.total_equity !== undefined && row.total_equity !== null
        ? Number(row.total_equity)
        : fallbackBalance.totalEquity,
    total_passiva: hasStoredBalance ? Number(row.total_passiva) : fallbackBalance.totalPassiva,
    monthly_revenue: Number(row.monthly_revenue ?? 0),
    monthly_cogs: Number(row.monthly_cogs ?? 0),
    monthly_financing_margin: Number(row.monthly_financing_margin ?? 0),
    monthly_opname_impact: Number(row.monthly_opname_impact ?? 0),
    monthly_opex: Number(row.monthly_opex ?? 0),
    monthly_net_shu: Number(row.monthly_net_shu ?? 0),
    ytd_revenue: Number(row.ytd_revenue ?? 0),
    ytd_cogs: Number(row.ytd_cogs ?? 0),
    ytd_financing_margin: Number(row.ytd_financing_margin ?? 0),
    ytd_opname_impact: Number(row.ytd_opname_impact ?? 0),
    ytd_opex: Number(row.ytd_opex ?? 0),
    ytd_net_shu: ytdNetShu,
    minutes_number: row.minutes_number ?? null,
    meeting_date: row.meeting_date ?? null,
    attendees: row.attendees ?? null,
    evaluation_notes: row.evaluation_notes ?? null,
    approved_by: row.approved_by ?? null,
    approved_at: String(row.approved_at || new Date().toISOString()),
    updated_at: String(row.updated_at || new Date().toISOString()),
  };
}

function normalizeMemberSummaryStatus(raw: unknown): MonthlyMemberSummaryStatus {
  return String(raw || '').toUpperCase() === 'RESIGNED' ? 'RESIGNED' : 'ACTIVE';
}

/**
 * Memetakan baris mentah tabel public.monthly_member_summaries ke MonthlyMemberSummaryRecord.
 */
export function mapMonthlyMemberSummaryRow(row: any): MonthlyMemberSummaryRecord {
  const closingPokok = Number(row.closing_pokok ?? 0);
  const closingWajib = Number(row.closing_wajib ?? 0);
  const closingBelanja = Number(row.closing_belanja ?? 0);
  const closingLebaran = Number(row.closing_lebaran ?? 0);
  const fallbackTotal = closingPokok + closingWajib + closingBelanja + closingLebaran;
  const closingLoan = Number(row.closing_loan ?? 0);
  const closingStoreCredit = Number(row.closing_store_credit ?? 0);
  const closingFailedDebit = Number(row.closing_failed_debit ?? 0);
  const fallbackReceivablesTotal = closingLoan + closingStoreCredit + closingFailedDebit;

  return {
    id: String(row.id || ''),
    monthly_closing_id: row.monthly_closing_id ? String(row.monthly_closing_id) : null,
    fiscal_year: Number(row.fiscal_year ?? 0),
    period_month: Number(row.period_month ?? 0),
    member_id: String(row.member_id || ''),
    member_nrp: String(row.member_nrp || ''),
    member_name: String(row.member_name || ''),
    satker: row.satker ? String(row.satker).trim() : null,
    nomor_referensi: row.nomor_referensi ? String(row.nomor_referensi).trim() : null,
    member_status: normalizeMemberSummaryStatus(row.member_status),
    opening_pokok: Number(row.opening_pokok ?? 0),
    in_pokok: Number(row.in_pokok ?? 0),
    out_pokok: Number(row.out_pokok ?? 0),
    closing_pokok: closingPokok,
    opening_wajib: Number(row.opening_wajib ?? 0),
    in_wajib: Number(row.in_wajib ?? 0),
    out_wajib: Number(row.out_wajib ?? 0),
    closing_wajib: closingWajib,
    opening_belanja: Number(row.opening_belanja ?? 0),
    in_belanja: Number(row.in_belanja ?? 0),
    out_belanja: Number(row.out_belanja ?? 0),
    closing_belanja: closingBelanja,
    opening_lebaran: Number(row.opening_lebaran ?? 0),
    in_lebaran: Number(row.in_lebaran ?? 0),
    out_lebaran: Number(row.out_lebaran ?? 0),
    closing_lebaran: closingLebaran,
    closing_savings_total:
      row.closing_savings_total !== undefined && row.closing_savings_total !== null
        ? Number(row.closing_savings_total)
        : fallbackTotal,
    opening_loan: Number(row.opening_loan ?? 0),
    new_loan: Number(row.new_loan ?? 0),
    paid_loan: Number(row.paid_loan ?? 0),
    closing_loan: closingLoan,
    ...(Array.isArray(row.active_loan_types) ? { active_loan_types: row.active_loan_types } : {}),
    opening_store_credit: Number(row.opening_store_credit ?? 0),
    new_store_credit: Number(row.new_store_credit ?? 0),
    paid_store_credit: Number(row.paid_store_credit ?? 0),
    closing_store_credit: closingStoreCredit,
    opening_failed_debit: Number(row.opening_failed_debit ?? 0),
    new_failed_debit: Number(row.new_failed_debit ?? 0),
    paid_failed_debit: Number(row.paid_failed_debit ?? 0),
    closing_failed_debit: closingFailedDebit,
    closing_total_receivables:
      row.closing_total_receivables !== undefined && row.closing_total_receivables !== null
        ? Number(row.closing_total_receivables)
        : fallbackReceivablesTotal,
    monthly_shopping: Number(row.monthly_shopping ?? 0),
    ytd_shopping: Number(row.ytd_shopping ?? 0),
    monthly_loan_margin: Number(row.monthly_loan_margin ?? 0),
    ytd_loan_margin: Number(row.ytd_loan_margin ?? 0),
    created_at: String(row.created_at || new Date().toISOString()),
    updated_at: String(row.updated_at || new Date().toISOString()),
  };
}

/**
 * Mengonversi record database MonthlyMemberSummaryRecord ke format domain camelCase MonthlyMemberSummaryRow.
 */
export function toMonthlyMemberSummaryRow(
  rec: MonthlyMemberSummaryRecord
): MonthlyMemberSummaryRow {
  const closingLoan = Number(rec.closing_loan ?? 0);
  const closingStoreCredit = Number(rec.closing_store_credit ?? 0);
  const closingFailedDebit = Number(rec.closing_failed_debit ?? 0);
  return {
    memberId: rec.member_id,
    memberNrp: rec.member_nrp,
    memberName: rec.member_name,
    satker: rec.satker ?? null,
    nomorReferensi: rec.nomor_referensi ?? null,
    memberStatus: normalizeMemberSummaryStatus(rec.member_status),
    openingPokok: Number(rec.opening_pokok ?? 0),
    inPokok: Number(rec.in_pokok ?? 0),
    outPokok: Number(rec.out_pokok ?? 0),
    closingPokok: Number(rec.closing_pokok ?? 0),
    openingWajib: Number(rec.opening_wajib ?? 0),
    inWajib: Number(rec.in_wajib ?? 0),
    outWajib: Number(rec.out_wajib ?? 0),
    closingWajib: Number(rec.closing_wajib ?? 0),
    openingBelanja: Number(rec.opening_belanja ?? 0),
    inBelanja: Number(rec.in_belanja ?? 0),
    outBelanja: Number(rec.out_belanja ?? 0),
    closingBelanja: Number(rec.closing_belanja ?? 0),
    openingLebaran: Number(rec.opening_lebaran ?? 0),
    inLebaran: Number(rec.in_lebaran ?? 0),
    outLebaran: Number(rec.out_lebaran ?? 0),
    closingLebaran: Number(rec.closing_lebaran ?? 0),
    closingSavingsTotal: Number(rec.closing_savings_total ?? 0),
    openingLoan: Number(rec.opening_loan ?? 0),
    newLoan: Number(rec.new_loan ?? 0),
    paidLoan: Number(rec.paid_loan ?? 0),
    closingLoan,
    ...(rec.active_loan_types !== undefined ? { activeLoanTypes: rec.active_loan_types } : {}),
    openingStoreCredit: Number(rec.opening_store_credit ?? 0),
    newStoreCredit: Number(rec.new_store_credit ?? 0),
    paidStoreCredit: Number(rec.paid_store_credit ?? 0),
    closingStoreCredit,
    openingFailedDebit: Number(rec.opening_failed_debit ?? 0),
    newFailedDebit: Number(rec.new_failed_debit ?? 0),
    paidFailedDebit: Number(rec.paid_failed_debit ?? 0),
    closingFailedDebit,
    closingTotalReceivables: Number(
      rec.closing_total_receivables ?? closingLoan + closingStoreCredit + closingFailedDebit
    ),
    monthlyShopping: Number(rec.monthly_shopping ?? 0),
    ytdShopping: Number(rec.ytd_shopping ?? 0),
    monthlyLoanMargin: Number(rec.monthly_loan_margin ?? 0),
    ytdLoanMargin: Number(rec.ytd_loan_margin ?? 0),
  };
}

/**
 * Membentuk MonthlyClosingSnapshot dari arsip MonthlyClosingRecord tersimpan agar UI/PDF/Excel
 * tidak menduplikasi perhitungan laba kotor bulanan maupun YTD.
 */
export function buildSnapshotFromClosingRecord(
  rec: MonthlyClosingRecord,
  memberSummaries?: MonthlyMemberSummaryRow[]
): MonthlyClosingSnapshot {
  const monthlyRevenue = Number(rec.monthly_revenue ?? 0);
  const monthlyCogs = Number(rec.monthly_cogs ?? 0);
  const ytdRevenue = Number(rec.ytd_revenue ?? 0);
  const ytdCogs = Number(rec.ytd_cogs ?? 0);
  const closingCashBalance = Number(rec.closing_cash_balance ?? 0);
  const totalSavingsBalance = Number(rec.total_savings_balance ?? 0);
  const totalLoanReceivable = Number(rec.total_loan_receivable ?? 0);
  const totalStoreCreditReceivable = Number(rec.total_store_credit_receivable ?? 0);
  const totalFailedDebitReceivable = Number(rec.total_failed_debit_receivable ?? 0);
  const inventoryValuation = Number(rec.inventory_valuation ?? 0);
  const unpaidSupplierDebt = Number(rec.unpaid_supplier_debt ?? 0);
  const ytdNetShu = Number(rec.ytd_net_shu ?? 0);

  const balance = computeMonthlyBalanceSheet({
    closingCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    totalSavingsBalance,
    unpaidSupplierDebt,
    ytdNetShu,
  });

  return {
    fiscalYear: rec.fiscal_year,
    periodMonth: rec.period_month,
    cutoffDate: rec.cutoff_date,
    openingCashBalance: Number(rec.opening_cash_balance ?? 0),
    monthlyCashIn: Number(rec.monthly_cash_in ?? 0),
    monthlyCashOut: Number(rec.monthly_cash_out ?? 0),
    closingCashBalance,
    totalSavingsBalance,
    savingsPokok: Number(rec.savings_pokok ?? 0),
    savingsWajib: Number(rec.savings_wajib ?? 0),
    savingsBelanja: Number(rec.savings_belanja ?? 0),
    savingsLebaran: Number(rec.savings_lebaran ?? 0),
    activeLoanCount: Number(rec.active_loan_count ?? 0),
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    unpaidSupplierDebt: balance.unpaidSupplierDebt,
    totalAssets: balance.totalAssets,
    totalLiabilities: balance.totalLiabilities,
    initialCapitalAndReserves: balance.initialCapitalAndReserves,
    totalEquity: balance.totalEquity,
    totalPassiva: balance.totalPassiva,
    monthlyRevenue,
    monthlyCogs,
    monthlyGrossProfit: monthlyRevenue - monthlyCogs,
    monthlyFinancingMargin: Number(rec.monthly_financing_margin ?? 0),
    monthlyOpnameImpact: Number(rec.monthly_opname_impact ?? 0),
    monthlyOpex: Number(rec.monthly_opex ?? 0),
    monthlyNetShu: Number(rec.monthly_net_shu ?? 0),
    ytdRevenue,
    ytdCogs,
    ytdGrossProfit: ytdRevenue - ytdCogs,
    ytdFinancingMargin: Number(rec.ytd_financing_margin ?? 0),
    ytdOpnameImpact: Number(rec.ytd_opname_impact ?? 0),
    ytdOpex: Number(rec.ytd_opex ?? 0),
    ytdNetShu,
    ...(memberSummaries !== undefined ? { memberSummaries } : {}),
  };
}

async function fetchApprovedMonthlyClosing(
  year: number,
  month: number
): Promise<MonthlyClosingRecord | null> {
  try {
    const res = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('monthly_closings');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select('*');
      if (q && typeof q.eq === 'function') q = q.eq('fiscal_year', year);
      if (q && typeof q.eq === 'function') q = q.eq('period_month', month);
      return q;
    });
    if (res.error) {
      if (!isMissingTableOrSchemaErr(res.error) && !isMissingColumnErr(res.error)) {
        console.warn('Gagal memuat arsip monthly_closings sebelumnya:', res.error.message);
      }
      return null;
    }
    const match = (res.data || []).find(
      (r: any) => Number(r?.fiscal_year) === year && Number(r?.period_month) === month
    );
    return match ? mapMonthlyClosingRow(match) : null;
  } catch {
    return null;
  }
}

/**
 * Mengambil seluruh snapshot posisi keuangan & SHU per anggota untuk periode (year, month)
 * dari public.monthly_member_summaries (mengembalikan [] bila tabel belum dimigrasi).
 */
export async function getMonthlyMemberSummaries(
  year: number,
  month: number
): Promise<MonthlyMemberSummaryRecord[]> {
  try {
    const res = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('monthly_member_summaries');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select('*');
      if (q && typeof q.eq === 'function') q = q.eq('fiscal_year', year);
      if (q && typeof q.eq === 'function') q = q.eq('period_month', month);
      if (q && typeof q.order === 'function') q = q.order('member_nrp', { ascending: true });
      return q;
    });
    if (res.error) {
      if (!isMissingTableOrSchemaErr(res.error)) {
        console.warn('Gagal memuat monthly_member_summaries:', res.error.message);
      }
      return [];
    }
    const records: MonthlyMemberSummaryRecord[] = (res.data || [])
      .filter(
        (r: any) =>
          (r?.fiscal_year === undefined || r?.fiscal_year === null || Number(r.fiscal_year) === year) &&
          (r?.period_month === undefined || r?.period_month === null || Number(r.period_month) === month)
      )
      .map(mapMonthlyMemberSummaryRow)
      .sort((a, b) =>
        a.member_nrp.localeCompare(b.member_nrp, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );

    if (records.length > 0 && records.some((r) => !r.satker || !r.nomor_referensi)) {
      const memberIds = Array.from(
        new Set(records.map((r) => r.member_id).filter((id) => Boolean(id)))
      );
      if (memberIds.length > 0) {
        try {
          let anggotaLookupRes = await fetchInChunks<any>(
            'anggota',
            'id, satker, nomor_referensi',
            'id',
            memberIds
          );
          if (anggotaLookupRes.error && isMissingColumnErr(anggotaLookupRes.error)) {
            anggotaLookupRes = await fetchInChunks<any>(
              'anggota',
              'id, satker',
              'id',
              memberIds
            );
          }
          if (!anggotaLookupRes.error && anggotaLookupRes.data.length > 0) {
            const anggotaById = new Map<string, { satker: string | null; nomorReferensi: string | null }>();
            for (const a of anggotaLookupRes.data) {
              if (!a?.id) continue;
              anggotaById.set(String(a.id), {
                satker: a.satker ? String(a.satker).trim() : null,
                nomorReferensi: a.nomor_referensi ? String(a.nomor_referensi).trim() : null,
              });
            }
            for (const rec of records) {
              const info = anggotaById.get(rec.member_id);
              if (!info) continue;
              if (!rec.satker && info.satker) rec.satker = info.satker;
              if (!rec.nomor_referensi && info.nomorReferensi) {
                rec.nomor_referensi = info.nomorReferensi;
              }
            }
          }
        } catch {
          // Abaikan kegagalan lookup pengayaan satker/nomor_referensi agar arsip tetap terbaca
        }
      }
    }

    return records;
  } catch {
    return [];
  }
}

async function fetchAnggotaForSnapshot(): Promise<any[]> {
  const selectCandidates = [
    'id, nrp, nama, satker, nomor_referensi, status, membership_status, updated_at',
    'id, nrp, nama, satker, status, membership_status, updated_at',
    'id, nrp, nama, status, membership_status, updated_at',
    'id, nrp, nama, status, membership_status',
    'id, status, membership_status',
    'id, status',
  ];
  for (const cols of selectCandidates) {
    const res = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('anggota');
      if (!t || typeof t.select !== 'function') return null;
      return t.select(cols);
    });
    if (!res.error) return res.data || [];
    if (!isMissingColumnErr(res.error)) return res.data || [];
  }
  return [];
}

async function fetchDepositTransactionsForSnapshot(): Promise<any[]> {
  const res = await fetchAllPaginatedSafe<any>(() => {
    const t: any = supabase?.from?.('deposit_transactions');
    if (!t || typeof t.select !== 'function') return null;
    return t.select(
      'id, member_deposit_id, transaction_type, amount, for_year, for_month, transaction_date, description, reference_no, notes, created_at'
    );
  });
  if (!res.error) return res.data || [];
  if (isMissingColumnErr(res.error)) {
    const fbWithDesc = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('deposit_transactions');
      if (!t || typeof t.select !== 'function') return null;
      return t.select(
        'id, member_deposit_id, transaction_type, amount, for_year, for_month, description, reference_no, notes, created_at'
      );
    });
    if (!fbWithDesc.error) return fbWithDesc.data || [];
    const fb = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('deposit_transactions');
      if (!t || typeof t.select !== 'function') return null;
      return t.select('id, member_deposit_id, transaction_type, amount, for_year, for_month, created_at');
    });
    return fb.data || [];
  }
  return res.data || [];
}

async function fetchClearanceLogsForSnapshot(): Promise<any[]> {
  try {
    const res = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('member_clearance_logs');
      if (!t || typeof t.select !== 'function') return null;
      return t.select('anggota_id, created_at');
    });
    if (res.error) {
      if (!isMissingTableOrSchemaErr(res.error) && !isMissingColumnErr(res.error)) {
        console.warn('Gagal memuat member_clearance_logs:', res.error.message);
      }
      return [];
    }
    return res.data || [];
  } catch {
    return [];
  }
}

function classifyDepositTxPeriod(
  tx: any,
  year: number,
  month: number,
  monthStartDate: string,
  monthEndDate: string,
  hasValidMemberRollForward: boolean
): 'before' | 'in_month' | 'after' | 'ignore' {
  const txType = String(tx?.transaction_type || 'deposit').toLowerCase();
  if (
    txType === 'deposit' &&
    tx?.for_year !== null &&
    tx?.for_year !== undefined &&
    tx?.for_month !== null &&
    tx?.for_month !== undefined
  ) {
    const fy = Number(tx.for_year);
    const fm = Number(tx.for_month);
    if (
      Number.isInteger(fy) &&
      fy >= 1900 &&
      fy <= 2100 &&
      Number.isInteger(fm) &&
      fm >= 1 &&
      fm <= 12
    ) {
      if (fy < year || (fy === year && fm < month)) return 'before';
      if (fy === year && fm === month) return 'in_month';
      return 'after';
    }
  }

  const effTxDate =
    extractDatePart(tx?.transaction_date) || extractDatePart(tx?.created_at);
  if (effTxDate) {
    if (effTxDate < monthStartDate) return 'before';
    if (effTxDate <= monthEndDate) return 'in_month';
    return 'after';
  }

  if (tx?.for_year !== null && tx?.for_year !== undefined) {
    const fy = Number(tx.for_year);
    const fm = Number(tx.for_month ?? 12);
    if (fy < year || (fy === year && fm < month)) return 'before';
    if (fy === year && fm === month) return 'in_month';
    return 'after';
  }
  return hasValidMemberRollForward ? 'ignore' : 'before';
}

function resolveLatestDate(prev: string | undefined, candidate: string): string {
  if (!candidate) return prev || '';
  if (!prev) return candidate;
  return candidate > prev ? candidate : prev;
}

/**
 * Menghitung snapshot neraca akhir bulan, arus kas bulanan, kewajiban simpanan,
 * piutang pinjaman & bon toko, valuasi persediaan, SHU bulan terpilih vs YTD,
 * serta rincian posisi keuangan per anggota (roll-forward atau bootstrap).
 */
export async function calculateMonthlySnapshot(
  year: number,
  month: number
): Promise<MonthlyClosingSnapshot> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error('Tahun buku tidak valid.');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Bulan periode harus antara 1 sampai 12.');
  }

  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(year, month, 0).getDate();
  const monthStartDate = `${year}-${mm}-01`;
  const monthEndDate = `${year}-${mm}-${String(lastDay).padStart(2, '0')}`;
  const yearStartDate = `${year}-01-01`;

  const monthStartIso = `${monthStartDate}T00:00:00.000Z`;
  const monthEndIso = `${monthEndDate}T23:59:59.999Z`;
  const yearStartIso = `${yearStartDate}T00:00:00.000Z`;

  // 0. Resolusi Periode Sebelumnya & Legacy Fallback Guard
  const prevPeriod = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  const prevClosing = await fetchApprovedMonthlyClosing(prevPeriod.year, prevPeriod.month);
  const prevMemberSummaries = prevClosing
    ? await getMonthlyMemberSummaries(prevPeriod.year, prevPeriod.month)
    : [];

  const hasPrevClosing = Boolean(prevClosing);
  const hasValidMemberRollForward = Boolean(prevClosing && prevMemberSummaries.length > 0);
  const prevMemberById = new Map<string, MonthlyMemberSummaryRecord>();
  for (const pm of prevMemberSummaries) {
    if (pm.member_id) prevMemberById.set(pm.member_id, pm);
  }

  const prevYtdComponentsNonZero = Boolean(
    prevClosing &&
      (Number(prevClosing.ytd_revenue ?? 0) !== 0 ||
        Number(prevClosing.ytd_cogs ?? 0) !== 0 ||
        Number(prevClosing.ytd_financing_margin ?? 0) !== 0 ||
        Number(prevClosing.ytd_opname_impact ?? 0) !== 0 ||
        Number(prevClosing.ytd_opex ?? 0) !== 0)
  );
  const isLegacyZeroedYtdArchive = Boolean(
    prevClosing && Number(prevClosing.ytd_net_shu ?? 0) !== 0 && !prevYtdComponentsNonZero
  );
  const hasValidSameYearYtdRollForward = Boolean(
    month > 1 && prevClosing && !isLegacyZeroedYtdArchive
  );
  const needFullYtdScan = month > 1 && !hasValidSameYearYtdRollForward;

  const rollForwardSource = hasValidMemberRollForward
    ? {
        fiscalYear: prevPeriod.year,
        periodMonth: prevPeriod.month,
        mode: 'roll_forward' as const,
      }
    : {
        fiscalYear: year,
        periodMonth: month,
        mode: 'bootstrap' as const,
      };

  // 1. Arus Kas & POS Sales (Roll-Forward: hanya bulan M bila tidak butuh scan YTD/bootstrap)
  const useMonthlyCfWindowOnly = hasPrevClosing && !needFullYtdScan;
  const runCfQuery = (cols: string, filterCol: 'transaction_date' | 'created_at') =>
    fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('cash_flow');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select(cols);
      const startVal =
        filterCol === 'transaction_date'
          ? useMonthlyCfWindowOnly
            ? monthStartDate
            : yearStartDate
          : useMonthlyCfWindowOnly
          ? monthStartIso
          : yearStartIso;
      const endVal = filterCol === 'transaction_date' ? monthEndDate : monthEndIso;
      if (useMonthlyCfWindowOnly || (hasPrevClosing && needFullYtdScan)) {
        if (q && typeof q.gte === 'function') q = q.gte(filterCol, startVal);
      }
      if (q && typeof q.lte === 'function') q = q.lte(filterCol, endVal);
      if (q && typeof q.order === 'function') q = q.order(filterCol, { ascending: true });
      return q;
    });

  let { data: cfRows, error: cfErr } = await runCfQuery(
    'id, transaction_date, created_at, description, category, direction, amount, reference_id',
    'transaction_date'
  );

  if (cfErr && isMissingColumnErr(cfErr)) {
    const fbDesc = await runCfQuery(
      'id, created_at, description, category, direction, amount, reference_id',
      'created_at'
    );
    if (!fbDesc.error) {
      cfRows = fbDesc.data;
      cfErr = null;
    } else if (isMissingColumnErr(fbDesc.error)) {
      const fbCf = await runCfQuery(
        'id, created_at, category, direction, amount, reference_id',
        'created_at'
      );
      cfRows = fbCf.data;
    } else {
      cfRows = fbDesc.data;
    }
  }

  const cfUpToMonthEnd = deduplicateClearanceRowsInMemory<any>(
    (cfRows || []).filter((r: any) => {
      const d = resolveCashFlowEffectiveDate(r);
      return !d || d <= monthEndDate;
    })
  );
  const cfInMonth = cfUpToMonthEnd.filter((r: any) => {
    const d = resolveCashFlowEffectiveDate(r);
    return !d || (d >= monthStartDate && d <= monthEndDate);
  });

  const useMonthlySalesWindowOnly =
    hasPrevClosing && hasValidMemberRollForward && !needFullYtdScan;
  const runSalesQuery = (cols: string, filterCol: 'transaction_date' | 'created_at') =>
    fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('sales');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select(cols);
      const startVal =
        filterCol === 'transaction_date'
          ? useMonthlySalesWindowOnly
            ? monthStartDate
            : yearStartDate
          : useMonthlySalesWindowOnly
          ? monthStartIso
          : yearStartIso;
      const endVal = filterCol === 'transaction_date' ? monthEndDate : monthEndIso;
      if (useMonthlySalesWindowOnly || (hasPrevClosing && hasValidMemberRollForward && needFullYtdScan)) {
        if (q && typeof q.gte === 'function') q = q.gte(filterCol, startVal);
      }
      if (q && typeof q.lte === 'function') q = q.lte(filterCol, endVal);
      return q;
    });

  let { data: rawSalesRows, error: salesErr } = await runSalesQuery(
    'id, sale_number, member_id, total_amount, paid_cash, paid_deposit, paid_credit, sale_status, transaction_date, period_year, period_month, created_at',
    'transaction_date'
  );

  if (salesErr && isMissingColumnErr(salesErr)) {
    const fbSalesCreated = await runSalesQuery(
      'id, sale_number, member_id, total_amount, paid_cash, paid_deposit, paid_credit, sale_status, created_at',
      'created_at'
    );
    if (!fbSalesCreated.error) {
      rawSalesRows = fbSalesCreated.data;
    } else if (isMissingColumnErr(fbSalesCreated.error)) {
      const fbSalesMinimal = await runSalesQuery(
        'id, member_id, total_amount, paid_cash, paid_credit, sale_status, created_at',
        'created_at'
      );
      rawSalesRows = fbSalesMinimal.data;
    } else {
      rawSalesRows = fbSalesCreated.data;
    }
  }

  const completedSalesUpToMonthEnd = (rawSalesRows || []).filter((s: any) => {
    if (s?.sale_status && String(s.sale_status).toLowerCase() !== 'completed') {
      return false;
    }
    const d = resolveSaleEffectiveDate(s);
    return !d || d <= monthEndDate;
  });
  const completedSalesInMonth = completedSalesUpToMonthEnd.filter((s: any) => {
    const d = resolveSaleEffectiveDate(s);
    return !d || (d >= monthStartDate && d <= monthEndDate);
  });
  const completedSalesBeforeMonthStart = completedSalesUpToMonthEnd.filter((s: any) => {
    const d = resolveSaleEffectiveDate(s);
    return d !== '' && d < monthStartDate;
  });

  let openingCashBalance = 0;
  let monthlyCashIn = 0;
  let monthlyCashOut = 0;

  if (hasPrevClosing && prevClosing) {
    openingCashBalance = Math.round(Number(prevClosing.closing_cash_balance ?? 0));
    for (const row of cfInMonth) {
      const dir = String(row?.direction ?? row?.type ?? '').toLowerCase();
      const amt = Number(row?.amount || 0);
      if (!Number.isFinite(amt) || amt === 0) continue;
      if (isOpeningCashFlowCategory(row?.category)) {
        if (dir === 'in') openingCashBalance += amt;
        else if (dir === 'out') openingCashBalance -= amt;
      } else {
        if (dir === 'in') monthlyCashIn += amt;
        else if (dir === 'out') monthlyCashOut += amt;
      }
    }

    const posCfInMonth = cfInMonth.filter((r: any) => isPosCashSaleCategory(r?.category));
    const hasPosCfWithoutRef = posCfInMonth.some((r: any) => !r?.reference_id);
    const existingPosRefIds = new Set(
      posCfInMonth.map((r: any) => r?.reference_id).filter(Boolean).map(String)
    );
    if (!hasPosCfWithoutRef) {
      for (const s of completedSalesInMonth) {
        const paidCash = Number(s?.paid_cash ?? 0);
        if (!Number.isFinite(paidCash) || paidCash <= 0 || existingPosRefIds.has(String(s?.id))) {
          continue;
        }
        monthlyCashIn += paidCash;
      }
    }
  } else {
    for (const row of cfUpToMonthEnd) {
      const dir = String(row?.direction ?? row?.type ?? '').toLowerCase();
      const amt = Number(row?.amount || 0);
      if (!Number.isFinite(amt) || amt === 0) continue;
      const d = resolveCashFlowEffectiveDate(row);
      const isPrior = d !== '' && d < monthStartDate;

      if (isPrior || isOpeningCashFlowCategory(row?.category)) {
        if (dir === 'in') openingCashBalance += amt;
        else if (dir === 'out') openingCashBalance -= amt;
      } else {
        if (dir === 'in') monthlyCashIn += amt;
        else if (dir === 'out') monthlyCashOut += amt;
      }
    }

    const posCfRows = cfUpToMonthEnd.filter((r: any) => isPosCashSaleCategory(r?.category));
    const hasPosCfWithoutRef = posCfRows.some((r: any) => !r?.reference_id);
    const existingPosRefIds = new Set(
      posCfRows.map((r: any) => r?.reference_id).filter(Boolean).map(String)
    );
    if (!hasPosCfWithoutRef) {
      for (const s of completedSalesUpToMonthEnd) {
        const paidCash = Number(s?.paid_cash ?? 0);
        if (!Number.isFinite(paidCash) || paidCash <= 0 || existingPosRefIds.has(String(s?.id))) {
          continue;
        }
        const d = resolveSaleEffectiveDate(s);
        if (d !== '' && d < monthStartDate) {
          openingCashBalance += paidCash;
        } else {
          monthlyCashIn += paidCash;
        }
      }
    }
  }

  const closingCashBalance = openingCashBalance + monthlyCashIn - monthlyCashOut;

  // 2. Muat Anggota, Simpanan, Pinjaman, Angsuran, & Bon Toko untuk Snapshot Per Anggota
  const [anggotaRows, clearanceLogs, depositTypesRes, mdRes, depositTxs, loansRes, loanTypesRes, repaymentsRes, scPayRes, failedDebitTxsRes, failedDebitsRes] =
    await Promise.all([
      fetchAnggotaForSnapshot(),
      fetchClearanceLogsForSnapshot(),
      fetchAllPaginatedSafe<any>(() => {
        const t: any = supabase?.from?.('deposit_types');
        if (!t || typeof t.select !== 'function') return null;
        return t.select('id, code, name');
      }),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('member_deposits');
          if (!t || typeof t.select !== 'function') return null;
          return t.select('id, member_id, deposit_type_id, balance');
        });
        if (primary.error && isMissingColumnErr(primary.error)) {
          return fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('member_deposits');
            if (!t || typeof t.select !== 'function') return null;
            return t.select('id, member_id, deposit_type_id');
          });
        }
        return primary;
      })(),
      fetchDepositTransactionsForSnapshot(),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('loans');
          if (!t || typeof t.select !== 'function') return null;
          return t.select(
            'id, loan_number, member_id, loan_type_id, amount, principal_amount, sisa_pinjaman, status, disbursed_at, start_date, transaction_date, created_at, cost_price, markup_amount, notes'
          );
        });
        if (primary.error && isMissingColumnErr(primary.error)) {
          const fbNoTxDate = await fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('loans');
            if (!t || typeof t.select !== 'function') return null;
            return t.select(
              'id, member_id, amount, principal_amount, sisa_pinjaman, status, disbursed_at, start_date, created_at, cost_price, markup_amount'
            );
          });
          if (fbNoTxDate.error && isMissingColumnErr(fbNoTxDate.error)) {
            return fetchAllPaginatedSafe<any>(() => {
              const t: any = supabase?.from?.('loans');
              if (!t || typeof t.select !== 'function') return null;
              return t.select('id, member_id, amount, principal_amount, sisa_pinjaman, status, created_at');
            });
          }
          return fbNoTxDate;
        }
        return primary;
      })(),
      (async () => {
        try {
          const res = await fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('loan_types');
            if (!t || typeof t.select !== 'function') return null;
            return t.select('id, code, name');
          });
          if (res.error) return { data: [], error: null };
          return res;
        } catch {
          return { data: [], error: null };
        }
      })(),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('loan_repayments');
          if (!t || typeof t.select !== 'function') return null;
          return t.select(
            'id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion, period_year, period_month, transaction_date, payment_date, payment_method, receipt_number, notes, created_at'
          );
        });
        if (primary.error && isMissingColumnErr(primary.error)) {
          const fbNoPeriod = await fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('loan_repayments');
            if (!t || typeof t.select !== 'function') return null;
            return t.select(
              'id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion, payment_date, payment_method, receipt_number, notes, created_at'
            );
          });
          if (fbNoPeriod.error && isMissingColumnErr(fbNoPeriod.error)) {
            return fetchAllPaginatedSafe<any>(() => {
              const t: any = supabase?.from?.('loan_repayments');
              if (!t || typeof t.select !== 'function') return null;
              return t.select('id, loan_id, schedule_id, amount_paid, payment_date, payment_method');
            });
          }
          return fbNoPeriod;
        }
        return primary;
      })(),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('store_credit_payments');
          if (!t || typeof t.select !== 'function') return null;
          return t.select(
            'id, sale_id, amount, transaction_date, period_year, period_month, payment_date, created_at'
          );
        });
        if (primary.error && isMissingColumnErr(primary.error)) {
          return fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('store_credit_payments');
            if (!t || typeof t.select !== 'function') return null;
            return t.select('id, sale_id, amount, payment_date, created_at');
          });
        }
        return primary;
      })(),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('failed_debit_transactions');
          if (!t || typeof t.select !== 'function') return null;
          return t.select(
            'id, failed_debit_id, member_id, tx_type, amount, tx_date, transaction_date, period_year, period_month, created_at'
          );
        });
        if (primary.error && isMissingTableOrSchemaErr(primary.error)) {
          return { data: [], error: null };
        }
        if (primary.error && isMissingColumnErr(primary.error)) {
          const fb = await fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('failed_debit_transactions');
            if (!t || typeof t.select !== 'function') return null;
            return t.select(
              'id, failed_debit_id, member_id, tx_type, amount, tx_date, created_at'
            );
          });
          return fb.error && isMissingTableOrSchemaErr(fb.error)
            ? { data: [], error: null }
            : fb;
        }
        return primary;
      })(),
      (async () => {
        const primary = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('failed_debits');
          if (!t || typeof t.select !== 'function') return null;
          return t.select(
            'id, member_id, total_principal, total_paid, remaining_balance, status, transaction_date, period_year, period_month, created_at, updated_at'
          );
        });
        if (primary.error && isMissingTableOrSchemaErr(primary.error)) {
          return { data: [], error: null };
        }
        if (primary.error && isMissingColumnErr(primary.error)) {
          const fb = await fetchAllPaginatedSafe<any>(() => {
            const t: any = supabase?.from?.('failed_debits');
            if (!t || typeof t.select !== 'function') return null;
            return t.select(
              'id, member_id, total_principal, total_paid, remaining_balance, status, created_at, updated_at'
            );
          });
          return fb.error && isMissingTableOrSchemaErr(fb.error)
            ? { data: [], error: null }
            : fb;
        }
        return primary;
      })(),
    ]);

  const depositTypes = depositTypesRes.data || [];
  const memberDeposits = mdRes.data || [];
  const allLoans = loansRes.data || [];
  const loanTypes = loanTypesRes.data || [];
  const rawRepayments = repaymentsRes.data || [];
  const scPayments = scPayRes.data || [];
  const failedDebitTxs = failedDebitTxsRes.data || [];
  const failedDebits = failedDebitsRes.data || [];

  const loanTypeMap = new Map<string, { code: string | null; name: string }>();
  for (const lt of loanTypes) {
    if (!lt?.id) continue;
    const name = String(lt.name || lt.code || 'Reguler').trim();
    loanTypeMap.set(String(lt.id), {
      code: lt.code ? String(lt.code).trim() : null,
      name: name || 'Reguler',
    });
  }

  // 2a. Indeks Simpanan & Transaksi Simpanan
  const depositTypeCodeById = new Map<string, string>();
  for (const dt of depositTypes) {
    if (dt?.id) {
      depositTypeCodeById.set(String(dt.id), normalizeDepositTypeCode(dt.code || dt.name));
    }
  }

  const mdById = new Map<string, any>();
  const mdsByMemberId = new Map<string, any[]>();
  for (const md of memberDeposits) {
    if (!md?.id) continue;
    const mdId = String(md.id);
    const mId = String(md.member_id || '');
    mdById.set(mdId, md);
    if (mId) {
      const list = mdsByMemberId.get(mId) || [];
      list.push(md);
      mdsByMemberId.set(mId, list);
    }
  }

  const mdHasAnyTx = new Set<string>();
  const beforeNetByMdId = new Map<string, number>();
  const inMonthInByMdId = new Map<string, number>();
  const inMonthOutByMdId = new Map<string, number>();
  const memberHasDepositMutationInMonth = new Set<string>();
  const clearanceTxDateByMember = new Map<string, string>();

  for (const tx of depositTxs) {
    const mdId = String(tx?.member_deposit_id || '');
    if (!mdId) continue;
    mdHasAnyTx.add(mdId);
    const md = mdById.get(mdId);
    const mId = md?.member_id ? String(md.member_id) : '';
    const txType = String(tx?.transaction_type || 'deposit').toLowerCase();

    if (mId && (isClearanceWithdrawalTx(tx) || txType === 'termination')) {
      const cDate = extractDatePart(tx?.transaction_date || tx?.created_at);
      if (cDate) {
        clearanceTxDateByMember.set(mId, resolveLatestDate(clearanceTxDateByMember.get(mId), cDate));
      }
    }

    const bucket = classifyDepositTxPeriod(
      tx,
      year,
      month,
      monthStartDate,
      monthEndDate,
      hasValidMemberRollForward
    );
    const amt = Math.max(0, Number(tx?.amount || 0));
    const isOut = txType === 'withdrawal' || txType === 'termination';

    if (bucket === 'before') {
      const signed = isOut ? -amt : amt;
      beforeNetByMdId.set(mdId, (beforeNetByMdId.get(mdId) || 0) + signed);
    } else if (bucket === 'in_month') {
      if (mId && amt > 0) memberHasDepositMutationInMonth.add(mId);
      if (isOut) {
        inMonthOutByMdId.set(mdId, (inMonthOutByMdId.get(mdId) || 0) + amt);
      } else {
        inMonthInByMdId.set(mdId, (inMonthInByMdId.get(mdId) || 0) + amt);
      }
    }
  }

  // 2b. Indeks Pinjaman & Deduplikasi Angsuran Migrasi
  const loanMap = new Map<string, any>();
  const loansByMemberId = new Map<string, any[]>();
  const rawRepaymentsByLoanId = new Map<string, any[]>();

  for (const l of allLoans) {
    if (!l?.id) continue;
    const lid = String(l.id);
    loanMap.set(lid, l);
    if (l.member_id) {
      const mId = String(l.member_id);
      const list = loansByMemberId.get(mId) || [];
      list.push(l);
      loansByMemberId.set(mId, list);
    }
  }

  for (const r of rawRepayments) {
    const lid = String(r?.loan_id || '');
    if (!lid) continue;
    const list = rawRepaymentsByLoanId.get(lid) || [];
    list.push(r);
    rawRepaymentsByLoanId.set(lid, list);
  }

  const cleanedRepaymentsByLoanId = new Map<string, any[]>();
  const cleanedRepayments: any[] = [];
  for (const [lid, list] of rawRepaymentsByLoanId.entries()) {
    const { cleaned: afterSaldoAwal } = filterRedundantLegacySaldoAwalRepayments(list);
    const { cleaned } = filterRedundantLegacyTopupRepayments(afterSaldoAwal);
    cleanedRepaymentsByLoanId.set(lid, cleaned);
    cleanedRepayments.push(...cleaned);
  }

  const clearanceRepayDateByMember = new Map<string, string>();
  const memberHasLoanActivityInMonth = new Set<string>();
  for (const r of cleanedRepayments) {
    const lid = String(r?.loan_id || '');
    const loan = loanMap.get(lid);
    const mId = loan?.member_id ? String(loan.member_id) : '';
    if (!mId) continue;
    const pDate = resolveLoanRepaymentEffectiveDate(r);
    if (isClearanceLoanRepayment(r) && pDate) {
      clearanceRepayDateByMember.set(
        mId,
        resolveLatestDate(clearanceRepayDateByMember.get(mId), pDate)
      );
    }
    if (Number(r?.amount_paid || 0) > 0 && (!pDate || (pDate >= monthStartDate && pDate <= monthEndDate))) {
      memberHasLoanActivityInMonth.add(mId);
    }
  }

  for (const l of allLoans) {
    const st = String(l?.status || '').toLowerCase();
    if (['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(st)) continue;
    const eff = resolveLoanEffectiveDate(l);
    if (eff && eff >= monthStartDate && eff <= monthEndDate && l?.member_id) {
      memberHasLoanActivityInMonth.add(String(l.member_id));
    }
  }

  // 2c. Resolusi Cross-Month Store Credit Payments -> sale_id -> member_id
  const saleToMember = new Map<string, string>();
  const salesForLookup = useMonthlySalesWindowOnly
    ? completedSalesInMonth
    : completedSalesUpToMonthEnd;
  for (const s of salesForLookup) {
    if (s?.id && s?.member_id) {
      saleToMember.set(String(s.id), String(s.member_id));
    }
  }

  const relevantScPaymentsForLookup = (scPayments || []).filter((p: any) => {
    const pDate = resolveStoreCreditPaymentEffectiveDate(p);
    if (hasValidMemberRollForward) {
      return !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
    }
    return !pDate || pDate <= monthEndDate;
  });

  const missingSaleIds = Array.from(
    new Set(
      relevantScPaymentsForLookup
        .map((p: any) => (p?.sale_id ? String(p.sale_id) : ''))
        .filter((sid: string) => sid !== '' && !saleToMember.has(sid))
    )
  );
  if (missingSaleIds.length > 0) {
    const missingSaleIdSet = new Set(missingSaleIds);
    const { data: resolvedSales } = await fetchInChunks<any>(
      'sales',
      'id, member_id',
      'id',
      missingSaleIds,
      250
    );
    for (const rs of resolvedSales || []) {
      if (rs?.id && missingSaleIdSet.has(String(rs.id)) && rs?.member_id) {
        saleToMember.set(String(rs.id), String(rs.member_id));
      }
    }
  }

  // Hitung Bon Toko & Belanja Anggota
  const memberPriorCreditSales = new Map<string, number>();
  const memberNewStoreCreditMap = new Map<string, number>();
  const memberMonthlyShoppingMap = new Map<string, number>();
  const memberYtdShoppingScanMap = new Map<string, number>();
  const memberHasStoreActivityInMonth = new Set<string>();

  const unlinkedPriorCreditSalesBySale = new Map<string, number>();
  let unlinkedNewStoreCredit = 0;

  for (const s of completedSalesUpToMonthEnd) {
    const d = resolveSaleEffectiveDate(s);
    const mId = s?.member_id ? String(s.member_id) : '';
    const totalAmt = Math.max(0, Number(s?.total_amount ?? 0));
    const creditAmt = Math.max(0, Number(s?.paid_credit ?? 0));
    const inMonth = !d || (d >= monthStartDate && d <= monthEndDate);
    const isPrior = d !== '' && d < monthStartDate;
    const inYtd = !d || (d >= yearStartDate && d <= monthEndDate);

    if (mId) {
      if (inMonth) {
        if (totalAmt > 0 || creditAmt > 0) memberHasStoreActivityInMonth.add(mId);
        memberMonthlyShoppingMap.set(mId, (memberMonthlyShoppingMap.get(mId) || 0) + totalAmt);
        memberNewStoreCreditMap.set(mId, (memberNewStoreCreditMap.get(mId) || 0) + creditAmt);
      } else if (isPrior) {
        memberPriorCreditSales.set(mId, (memberPriorCreditSales.get(mId) || 0) + creditAmt);
      }
      if (inYtd) {
        memberYtdShoppingScanMap.set(mId, (memberYtdShoppingScanMap.get(mId) || 0) + totalAmt);
      }
    } else if (creditAmt > 0) {
      if (inMonth) {
        unlinkedNewStoreCredit += creditAmt;
      } else if (isPrior) {
        const sKey = String(s?.id || '');
        unlinkedPriorCreditSalesBySale.set(
          sKey,
          (unlinkedPriorCreditSalesBySale.get(sKey) || 0) + creditAmt
        );
      }
    }
  }

  const memberPriorPaidSc = new Map<string, number>();
  const memberPaidScInMonth = new Map<string, number>();
  let unlinkedPriorPaidSc = 0;
  let unlinkedPaidScInMonth = 0;

  for (const p of scPayments || []) {
    const pDate = resolveStoreCreditPaymentEffectiveDate(p);
    if (pDate && pDate > monthEndDate) continue;
    const amt = Math.max(0, Number(p?.amount || 0));
    if (amt <= 0) continue;

    const isPrior = pDate !== '' && pDate < monthStartDate;
    const isInMonth = !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
    const mId = p?.sale_id ? saleToMember.get(String(p.sale_id)) : undefined;

    if (mId) {
      if (isInMonth) {
        memberHasStoreActivityInMonth.add(mId);
        memberPaidScInMonth.set(mId, (memberPaidScInMonth.get(mId) || 0) + amt);
      } else if (isPrior) {
        memberPriorPaidSc.set(mId, (memberPriorPaidSc.get(mId) || 0) + amt);
      }
    } else {
      if (isInMonth) unlinkedPaidScInMonth += amt;
      else if (isPrior) unlinkedPriorPaidSc += amt;
    }
  }

  // 2d. Resolusi Tanggal Kliring Anggota RESIGNED
  const clearanceLogDateByMember = new Map<string, string>();
  for (const log of clearanceLogs) {
    const aId = log?.anggota_id ? String(log.anggota_id) : '';
    const d = extractDatePart(log?.created_at);
    if (aId && d) {
      clearanceLogDateByMember.set(aId, resolveLatestDate(clearanceLogDateByMember.get(aId), d));
    }
  }

  const resignedMembers = anggotaRows.filter((m: any) => m?.id && isResignedMemberRecord(m));
  let allClearanceCfRows = cfUpToMonthEnd.filter((r: any) => isMemberClearanceCategory(r?.category));
  if (hasPrevClosing && resignedMembers.length > 0) {
    const hasMembersNeedingCfLookup = resignedMembers.some((m: any) => {
      const mId = String(m.id);
      if (clearanceLogDateByMember.has(mId)) return false;
      const upd = extractDatePart(m?.updated_at);
      return !upd || upd >= monthStartDate;
    });
    if (hasMembersNeedingCfLookup) {
      let cfClearanceRes = await fetchAllPaginatedSafe<any>(() => {
        const t: any = supabase?.from?.('cash_flow');
        if (!t || typeof t.select !== 'function') return null;
        let q = t.select('id, transaction_date, created_at, description, category, reference_id');
        if (q && typeof q.eq === 'function') q = q.eq('category', 'KLIRING_ANGGOTA_KELUAR');
        return q;
      });
      if (cfClearanceRes.error && isMissingColumnErr(cfClearanceRes.error)) {
        cfClearanceRes = await fetchAllPaginatedSafe<any>(() => {
          const t: any = supabase?.from?.('cash_flow');
          if (!t || typeof t.select !== 'function') return null;
          let q = t.select('id, created_at, description, category, reference_id');
          if (q && typeof q.eq === 'function') q = q.eq('category', 'KLIRING_ANGGOTA_KELUAR');
          return q;
        });
      }
      const fetchedClearanceCf = deduplicateClearanceRowsInMemory(
        (cfClearanceRes.data || []).filter((r: any) => isMemberClearanceCategory(r?.category))
      );
      if (fetchedClearanceCf.length > 0) {
        const mergedMap = new Map<string, any>();
        for (const r of [...allClearanceCfRows, ...fetchedClearanceCf]) {
          const key = String(r?.id || `${r?.reference_id || ''}:${r?.created_at || ''}`);
          if (!mergedMap.has(key)) mergedMap.set(key, r);
        }
        allClearanceCfRows = deduplicateClearanceRowsInMemory(Array.from(mergedMap.values()));
      }
    }
  }

  const clearanceDateByMemberId = new Map<string, string>();
  for (const m of resignedMembers) {
    const mId = String(m.id);
    const fromLog = clearanceLogDateByMember.get(mId) || '';
    if (fromLog) {
      clearanceDateByMemberId.set(mId, fromLog);
      continue;
    }

    let fromCf = '';
    for (const cf of allClearanceCfRows) {
      const refMatches = cf?.reference_id && String(cf.reference_id) === mId;
      const nrpMatches = descriptionContainsClearanceMemberNrp(
        cf?.description ?? cf?.deskripsi,
        m?.nrp
      );
      if (refMatches || nrpMatches) {
        fromCf = resolveLatestDate(fromCf, resolveCashFlowEffectiveDate(cf));
      }
    }
    if (fromCf) {
      clearanceDateByMemberId.set(mId, fromCf);
      continue;
    }

    const fromTx = clearanceTxDateByMember.get(mId) || '';
    if (fromTx) {
      clearanceDateByMemberId.set(mId, fromTx);
      continue;
    }

    const fromRepay = clearanceRepayDateByMember.get(mId) || '';
    if (fromRepay) {
      clearanceDateByMemberId.set(mId, fromRepay);
      continue;
    }

    const fromUpdated = extractDatePart(m?.updated_at);
    clearanceDateByMemberId.set(mId, fromUpdated || '');
  }

  // 2e. Indeks Mutasi Gagal Debet (Dana Talangan) berbasis transaction_date / periode
  const memberPriorFailedDebitDisb = new Map<string, number>();
  const memberNewFailedDebitInMonth = new Map<string, number>();
  const memberPriorFailedDebitPaid = new Map<string, number>();
  const memberPaidFailedDebitInMonth = new Map<string, number>();
  const memberHasFailedDebitActivityInMonth = new Set<string>();
  const fdIdsWithTx = new Set<string>();

  for (const tx of failedDebitTxs) {
    const fdId = String(tx?.failed_debit_id || '');
    if (fdId) fdIdsWithTx.add(fdId);
    const mId = String(tx?.member_id || '');
    if (!mId) continue;
    const txType = String(tx?.tx_type || '').toLowerCase().trim();
    const amt = Math.max(0, Math.round(Number(tx?.amount || 0)));
    if (amt <= 0) continue;

    const bucket = classifyFailedDebitTxPeriod(tx, year, month, monthStartDate, monthEndDate);
    if (bucket === 'after') continue;

    if (txType === 'disbursement' || txType === 'topup') {
      if (bucket === 'before') {
        memberPriorFailedDebitDisb.set(mId, (memberPriorFailedDebitDisb.get(mId) || 0) + amt);
      } else {
        memberHasFailedDebitActivityInMonth.add(mId);
        memberNewFailedDebitInMonth.set(mId, (memberNewFailedDebitInMonth.get(mId) || 0) + amt);
      }
    } else if (txType === 'payment') {
      if (bucket === 'before') {
        memberPriorFailedDebitPaid.set(mId, (memberPriorFailedDebitPaid.get(mId) || 0) + amt);
      } else {
        memberHasFailedDebitActivityInMonth.add(mId);
        memberPaidFailedDebitInMonth.set(mId, (memberPaidFailedDebitInMonth.get(mId) || 0) + amt);
      }
    }
  }

  // Fallback jika header failed_debits belum memiliki baris detail di failed_debit_transactions
  for (const fd of failedDebits) {
    const fdId = String(fd?.id || '');
    if (fdId && fdIdsWithTx.has(fdId)) continue;
    const mId = String(fd?.member_id || '');
    if (!mId) continue;
    const principal = Math.max(0, Math.round(Number(fd?.total_principal || 0)));
    const paid = Math.max(0, Math.round(Number(fd?.total_paid || 0)));
    if (principal <= 0 && paid <= 0) continue;

    const bucket = classifyFailedDebitTxPeriod(fd, year, month, monthStartDate, monthEndDate);
    if (bucket === 'after') continue;

    if (bucket === 'before') {
      if (principal > 0) {
        memberPriorFailedDebitDisb.set(
          mId,
          (memberPriorFailedDebitDisb.get(mId) || 0) + principal
        );
      }
      if (paid > 0) {
        memberPriorFailedDebitPaid.set(
          mId,
          (memberPriorFailedDebitPaid.get(mId) || 0) + paid
        );
      }
    } else {
      memberHasFailedDebitActivityInMonth.add(mId);
      if (principal > 0) {
        memberNewFailedDebitInMonth.set(
          mId,
          (memberNewFailedDebitInMonth.get(mId) || 0) + principal
        );
      }
      if (paid > 0) {
        memberPaidFailedDebitInMonth.set(
          mId,
          (memberPaidFailedDebitInMonth.get(mId) || 0) + paid
        );
      }
    }
  }

  // 3. Realisasi Margin Pembiayaan Barang (bulan M & scan YTD jika diperlukan)
  const repaymentsForMargin = cleanedRepayments.filter((r: any) => {
    const method = String(r?.payment_method || '').toUpperCase();
    if (method === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(method)) return false;
    if (Number(r?.amount_paid || 0) <= 0) return false;
    const pDate = resolveLoanRepaymentEffectiveDate(r);
    if (needFullYtdScan) {
      return !pDate || (pDate >= yearStartDate && pDate <= monthEndDate);
    }
    return !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
  });

  const missingMarginSchedIds = Array.from(
    new Set(
      repaymentsForMargin
        .filter((r: any) => Number(r?.margin_portion || 0) <= 0 && r?.schedule_id)
        .map((r: any) => String(r.schedule_id))
    )
  );
  const scheduleLookup = new Map<string, any>();
  if (missingMarginSchedIds.length > 0) {
    const { data: schedRows } = await fetchInChunks<any>(
      'loan_schedules',
      'id, target_amount, principal_portion, margin_portion',
      'id',
      missingMarginSchedIds,
      250
    );
    for (const s of schedRows) {
      if (s?.id) scheduleLookup.set(String(s.id), s);
    }
  }

  let monthlyFinancingMargin = 0;
  let ytdFinancingMarginScan = 0;
  const memberMonthlyLoanMarginMap = new Map<string, number>();
  const memberYtdLoanMarginScanMap = new Map<string, number>();

  for (const r of repaymentsForMargin) {
    const loan = r?.loan_id ? loanMap.get(String(r.loan_id)) : null;
    const sched = r?.schedule_id ? scheduleLookup.get(String(r.schedule_id)) : null;
    const explicitMargin = Math.round(Number(r?.margin_portion || 0));

    let marginPortion = 0;
    if (explicitMargin > 0) {
      marginPortion = explicitMargin;
    } else {
      const portions = calculateRepaymentPortions({
        amountPaid: Number(r?.amount_paid || 0),
        targetAmount: Number(sched?.target_amount || r?.amount_paid || 0),
        schedulePrincipalPortion: sched?.principal_portion,
        scheduleMarginPortion: sched?.margin_portion,
        loanCostPrice: loan?.cost_price,
        loanMarkupAmount: loan?.markup_amount,
        loanTotalAmount: loan?.principal_amount ?? loan?.amount,
      });
      marginPortion = portions.marginPortion;
    }

    if (marginPortion > 0) {
      const pDate = resolveLoanRepaymentEffectiveDate(r);
      const isInMonth = !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
      const mId = loan?.member_id ? String(loan.member_id) : '';
      ytdFinancingMarginScan += marginPortion;
      if (mId) {
        memberYtdLoanMarginScanMap.set(mId, (memberYtdLoanMarginScanMap.get(mId) || 0) + marginPortion);
      }
      if (isInMonth) {
        monthlyFinancingMargin += marginPortion;
        if (mId) {
          memberMonthlyLoanMarginMap.set(
            mId,
            (memberMonthlyLoanMarginMap.get(mId) || 0) + marginPortion
          );
        }
      }
    }
  }

  // 4. Susun Member Summaries & Rekonsiliasi Neraca Simpanan / Pinjaman / Bon Toko
  interface MemberEntrySpec {
    memberId: string;
    memberNrp: string;
    memberName: string;
    satker?: string | null;
    nomorReferensi?: string | null;
    memberStatus: MonthlyMemberSummaryStatus;
    needsResignationClearance: boolean;
  }

  const memberSpecs: MemberEntrySpec[] = [];
  const seenMemberIds = new Set<string>();

  for (const m of anggotaRows) {
    if (!m?.id) continue;
    const mId = String(m.id);
    seenMemberIds.add(mId);
    const satker = m?.satker ? String(m.satker).trim() : null;
    const nomorReferensi = m?.nomor_referensi ? String(m.nomor_referensi).trim() : null;

    const prevMember = prevMemberById.get(mId);
    const prevTotalBalance = prevMember
      ? prevMember.closing_savings_total +
        prevMember.closing_loan +
        prevMember.closing_store_credit +
        (prevMember.closing_failed_debit ?? 0)
      : 0;

    if (!isResignedMemberRecord(m)) {
      memberSpecs.push({
        memberId: mId,
        memberNrp: stripResignedNrpPrefix(m?.nrp),
        memberName: String(m?.nama || m?.name || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'ACTIVE',
        needsResignationClearance: false,
      });
      continue;
    }

    const cDate = clearanceDateByMemberId.get(mId) || '';
    if (cDate !== '' && cDate > monthEndDate) {
      memberSpecs.push({
        memberId: mId,
        memberNrp: stripResignedNrpPrefix(m?.nrp),
        memberName: String(m?.nama || m?.name || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'ACTIVE',
        needsResignationClearance: false,
      });
      continue;
    }

    const clearedInMonth = cDate !== '' && cDate >= monthStartDate && cDate <= monthEndDate;
    const hasMonthActivity =
      memberHasDepositMutationInMonth.has(mId) ||
      memberHasLoanActivityInMonth.has(mId) ||
      memberHasStoreActivityInMonth.has(mId) ||
      memberHasFailedDebitActivityInMonth.has(mId);

    if (clearedInMonth || prevTotalBalance > 0 || hasMonthActivity) {
      memberSpecs.push({
        memberId: mId,
        memberNrp: stripResignedNrpPrefix(m?.nrp),
        memberName: String(m?.nama || m?.name || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'RESIGNED',
        needsResignationClearance: true,
      });
    }
  }

  // Fallback jika arsip M-1 memuat anggota aktif bersaldo yang tidak ada pada query anggota minimal mock
  if (hasValidMemberRollForward) {
    for (const pm of prevMemberSummaries) {
      if (seenMemberIds.has(pm.member_id)) continue;
      const prevTotal =
        pm.closing_savings_total +
        pm.closing_loan +
        pm.closing_store_credit +
        (pm.closing_failed_debit ?? 0);
      if (pm.member_status === 'ACTIVE' && prevTotal > 0) {
        memberSpecs.push({
          memberId: pm.member_id,
          memberNrp: stripResignedNrpPrefix(pm.member_nrp),
          memberName: pm.member_name,
          satker: pm.satker ?? null,
          nomorReferensi: pm.nomor_referensi ?? null,
          memberStatus: 'ACTIVE',
          needsResignationClearance: false,
        });
      }
    }
  }

  let activeLoanCount = 0;
  const memberSummaries: MonthlyMemberSummaryRow[] = [];

  for (const spec of memberSpecs) {
    const mId = spec.memberId;
    const prevMember = prevMemberById.get(mId);
    const memberMds = mdsByMemberId.get(mId) || [];

    // Simpanan 4 bucket (Pokok, Wajib, Belanja, Lebaran)
    const buckets: Record<
      'POKOK' | 'WAJIB' | 'BELANJA' | 'LEBARAN',
      { opening: number; inAmt: number; outAmt: number; closing: number }
    > = {
      POKOK: { opening: 0, inAmt: 0, outAmt: 0, closing: 0 },
      WAJIB: { opening: 0, inAmt: 0, outAmt: 0, closing: 0 },
      BELANJA: { opening: 0, inAmt: 0, outAmt: 0, closing: 0 },
      LEBARAN: { opening: 0, inAmt: 0, outAmt: 0, closing: 0 },
    };

    if (hasValidMemberRollForward) {
      buckets.POKOK.opening = Math.max(0, Math.round(prevMember?.closing_pokok ?? 0));
      buckets.WAJIB.opening = Math.max(0, Math.round(prevMember?.closing_wajib ?? 0));
      buckets.BELANJA.opening = Math.max(0, Math.round(prevMember?.closing_belanja ?? 0));
      buckets.LEBARAN.opening = Math.max(0, Math.round(prevMember?.closing_lebaran ?? 0));
    }

    for (const md of memberMds) {
      const mdId = String(md.id);
      const code = depositTypeCodeById.get(String(md?.deposit_type_id || '')) || '';
      if (
        code !== 'POKOK' &&
        code !== 'WAJIB' &&
        code !== 'BELANJA' &&
        code !== 'LEBARAN'
      ) {
        continue;
      }
      const b = buckets[code];
      if (!hasValidMemberRollForward) {
        if (mdHasAnyTx.has(mdId)) {
          b.opening += beforeNetByMdId.get(mdId) || 0;
          b.inAmt += inMonthInByMdId.get(mdId) || 0;
          b.outAmt += inMonthOutByMdId.get(mdId) || 0;
        } else {
          b.opening += Math.max(0, Number(md?.balance || 0));
        }
      } else {
        b.inAmt += inMonthInByMdId.get(mdId) || 0;
        b.outAmt += inMonthOutByMdId.get(mdId) || 0;
      }
    }

    for (const key of ['POKOK', 'WAJIB', 'BELANJA', 'LEBARAN'] as const) {
      const b = buckets[key];
      b.opening = Math.max(0, Math.round(b.opening));
      b.inAmt = Math.max(0, Math.round(b.inAmt));
      b.outAmt = Math.max(0, Math.round(b.outAmt));
      if (spec.needsResignationClearance) {
        const netBeforeClearance = Math.max(0, b.opening + b.inAmt - b.outAmt);
        if (netBeforeClearance > 0) {
          b.outAmt += netBeforeClearance;
        }
        b.closing = 0;
      } else {
        b.closing = Math.max(0, b.opening + b.inAmt - b.outAmt);
      }
    }

    const closingSavingsTotal =
      buckets.POKOK.closing +
      buckets.WAJIB.closing +
      buckets.BELANJA.closing +
      buckets.LEBARAN.closing;

    // Piutang Pinjaman per anggota (sertakan TOPUP_COMPENSATION, SALDO_AWAL_MIGRASI, & kliring)
    const memberLoans = (loansByMemberId.get(mId) || []).filter((l: any) => {
      const st = String(l?.status || '').toLowerCase();
      return !['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(st);
    });

    let openingLoan = hasValidMemberRollForward
      ? Math.max(0, Math.round(prevMember?.closing_loan ?? 0))
      : 0;
    let newLoan = 0;
    let paidLoan = 0;
    let bootstrapClosingLoan = 0;
    let memberActiveLoans = 0;
    let memberEligibleLoanCount = 0;
    const activeLoanTypeMap = new Map<string, MemberActiveLoanTypeBreakdown>();

    for (const loan of memberLoans) {
      const effectiveDate = resolveLoanEffectiveDate(loan);
      if (effectiveDate && effectiveDate > monthEndDate) continue;

      memberEligibleLoanCount += 1;
      const lid = String(loan.id);
      const st = String(loan?.status || '').toLowerCase();
      const isClosedStatus = ['paid_off', 'completed', 'lunas', 'paid'].includes(st);
      const principal = Math.max(0, Math.round(Number(loan?.principal_amount ?? loan?.amount ?? 0)));
      const loanRepays = cleanedRepaymentsByLoanId.get(lid) || [];
      const isOpeningLoan = isOpeningBalanceLoanRecord(loan);

      let paidBeforeStart = 0;
      let paidInMonth = 0;
      let paidAfterEnd = 0;
      for (const r of loanRepays) {
        const amt = Math.max(0, Math.round(Number(r?.amount_paid || 0)));
        if (amt <= 0) continue;
        const bucket = classifyLoanRepaymentPeriod(r, year, month, monthStartDate, monthEndDate);
        if (bucket === 'after') {
          paidAfterEnd += amt;
        } else if (bucket === 'before') {
          paidBeforeStart += amt;
        } else {
          paidInMonth += amt;
        }
      }

      let remainingAtMonthEnd = 0;
      if (loan?.sisa_pinjaman !== null && loan?.sisa_pinjaman !== undefined) {
        const currentRem = isClosedStatus ? 0 : Math.max(0, Math.round(Number(loan.sisa_pinjaman)));
        remainingAtMonthEnd = Math.min(
          principal || currentRem + paidAfterEnd,
          currentRem + paidAfterEnd
        );
      } else {
        remainingAtMonthEnd = Math.max(0, principal - (paidBeforeStart + paidInMonth));
      }

      const isDisbursedInMonth =
        !isOpeningLoan &&
        Boolean(effectiveDate && effectiveDate >= monthStartDate && effectiveDate <= monthEndDate);
      if (isDisbursedInMonth) {
        newLoan += principal;
      } else if (
        isOpeningLoan &&
        hasValidMemberRollForward &&
        effectiveDate &&
        effectiveDate >= monthStartDate &&
        effectiveDate <= monthEndDate
      ) {
        openingLoan += Math.max(0, principal - paidBeforeStart);
      }
      paidLoan += paidInMonth;

      if (!hasValidMemberRollForward) {
        if (!isDisbursedInMonth) {
          if (loan?.sisa_pinjaman !== null && loan?.sisa_pinjaman !== undefined) {
            openingLoan += Math.min(
              principal || remainingAtMonthEnd + paidInMonth,
              remainingAtMonthEnd + paidInMonth
            );
          } else {
            openingLoan += Math.max(0, principal - paidBeforeStart);
          }
        }
        bootstrapClosingLoan += remainingAtMonthEnd;
      }

      if (remainingAtMonthEnd > 0) {
        memberActiveLoans += 1;
        const embeddedLt = Array.isArray(loan?.loan_types) ? loan.loan_types[0] : loan?.loan_types;
        const typeId = loan?.loan_type_id ? String(loan.loan_type_id) : embeddedLt?.id ? String(embeddedLt.id) : null;
        const mappedLt = typeId ? loanTypeMap.get(typeId) : undefined;
        const resolvedTypeName = String(
          embeddedLt?.name ||
            mappedLt?.name ||
            (Number(loan?.cost_price || 0) > 0 || Number(loan?.markup_amount || 0) > 0
              ? 'Pembiayaan Barang'
              : 'Reguler')
        ).trim();
        const resolvedTypeCode = embeddedLt?.code
          ? String(embeddedLt.code).trim()
          : mappedLt?.code ?? null;
        const existingType = activeLoanTypeMap.get(resolvedTypeName);
        if (existingType) {
          existingType.remaining += remainingAtMonthEnd;
        } else {
          activeLoanTypeMap.set(resolvedTypeName, {
            typeId,
            typeCode: resolvedTypeCode,
            typeName: resolvedTypeName,
            remaining: remainingAtMonthEnd,
          });
        }
      }
    }

    let closingLoan = hasValidMemberRollForward
      ? Math.max(0, Math.round(openingLoan + newLoan - paidLoan))
      : Math.max(0, Math.round(bootstrapClosingLoan));

    if (spec.needsResignationClearance) {
      const residualLoan = Math.max(0, Math.round(openingLoan + newLoan - paidLoan));
      if (residualLoan > 0) {
        paidLoan += residualLoan;
      }
      closingLoan = 0;
    } else if (memberActiveLoans > 0) {
      activeLoanCount += memberActiveLoans;
    } else if (closingLoan > 0 && memberEligibleLoanCount === 0) {
      activeLoanCount += 1;
    }

    const activeLoanTypes: MemberActiveLoanTypeBreakdown[] =
      spec.needsResignationClearance || closingLoan <= 0
        ? []
        : Array.from(activeLoanTypeMap.values()).sort((a, b) => b.remaining - a.remaining);

    // Piutang Bon Toko per anggota
    const openingStoreCredit = hasValidMemberRollForward
      ? Math.max(0, Math.round(prevMember?.closing_store_credit ?? 0))
      : Math.max(
          0,
          Math.round((memberPriorCreditSales.get(mId) || 0) - (memberPriorPaidSc.get(mId) || 0))
        );
    const newStoreCredit = Math.round(memberNewStoreCreditMap.get(mId) || 0);
    let paidStoreCredit = Math.round(memberPaidScInMonth.get(mId) || 0);
    let closingStoreCredit = Math.max(
      0,
      Math.round(openingStoreCredit + newStoreCredit - paidStoreCredit)
    );

    if (spec.needsResignationClearance) {
      const residualSc = Math.max(
        0,
        Math.round(openingStoreCredit + newStoreCredit - paidStoreCredit)
      );
      if (residualSc > 0) {
        paidStoreCredit += residualSc;
      }
      closingStoreCredit = 0;
    }

    // Piutang Gagal Debet (Dana Talangan) per anggota berbasis transaction_date / periode
    const openingFailedDebit = hasValidMemberRollForward
      ? Math.max(0, Math.round(prevMember?.closing_failed_debit ?? 0))
      : Math.max(
          0,
          Math.round(
            (memberPriorFailedDebitDisb.get(mId) || 0) -
              (memberPriorFailedDebitPaid.get(mId) || 0)
          )
        );
    const newFailedDebit = Math.round(memberNewFailedDebitInMonth.get(mId) || 0);
    let paidFailedDebit = Math.round(memberPaidFailedDebitInMonth.get(mId) || 0);
    let closingFailedDebit = Math.max(
      0,
      Math.round(openingFailedDebit + newFailedDebit - paidFailedDebit)
    );

    if (spec.needsResignationClearance) {
      const residualFd = Math.max(
        0,
        Math.round(openingFailedDebit + newFailedDebit - paidFailedDebit)
      );
      if (residualFd > 0) {
        paidFailedDebit += residualFd;
      }
      closingFailedDebit = 0;
    }

    const monthlyShopping = Math.round(memberMonthlyShoppingMap.get(mId) || 0);
    const monthlyLoanMargin = Math.round(memberMonthlyLoanMarginMap.get(mId) || 0);

    const ytdShopping =
      month === 1
        ? monthlyShopping
        : hasValidMemberRollForward && hasValidSameYearYtdRollForward
          ? Math.round(prevMember?.ytd_shopping ?? 0) + monthlyShopping
          : Math.round(memberYtdShoppingScanMap.get(mId) || 0);

    const ytdLoanMargin =
      month === 1
        ? monthlyLoanMargin
        : hasValidMemberRollForward && hasValidSameYearYtdRollForward
          ? Math.round(prevMember?.ytd_loan_margin ?? 0) + monthlyLoanMargin
          : Math.round(memberYtdLoanMarginScanMap.get(mId) || 0);

    const closingTotalReceivables = closingLoan + closingStoreCredit + closingFailedDebit;

    memberSummaries.push({
      memberId: mId,
      memberNrp: spec.memberNrp,
      memberName: spec.memberName,
      satker: spec.satker ?? null,
      nomorReferensi: spec.nomorReferensi ?? null,
      memberStatus: spec.memberStatus,
      openingPokok: buckets.POKOK.opening,
      inPokok: buckets.POKOK.inAmt,
      outPokok: buckets.POKOK.outAmt,
      closingPokok: buckets.POKOK.closing,
      openingWajib: buckets.WAJIB.opening,
      inWajib: buckets.WAJIB.inAmt,
      outWajib: buckets.WAJIB.outAmt,
      closingWajib: buckets.WAJIB.closing,
      openingBelanja: buckets.BELANJA.opening,
      inBelanja: buckets.BELANJA.inAmt,
      outBelanja: buckets.BELANJA.outAmt,
      closingBelanja: buckets.BELANJA.closing,
      openingLebaran: buckets.LEBARAN.opening,
      inLebaran: buckets.LEBARAN.inAmt,
      outLebaran: buckets.LEBARAN.outAmt,
      closingLebaran: buckets.LEBARAN.closing,
      closingSavingsTotal,
      openingLoan,
      newLoan,
      paidLoan,
      closingLoan,
      activeLoanTypes,
      openingStoreCredit,
      newStoreCredit,
      paidStoreCredit,
      closingStoreCredit,
      openingFailedDebit,
      newFailedDebit,
      paidFailedDebit,
      closingFailedDebit,
      closingTotalReceivables,
      monthlyShopping,
      ytdShopping,
      monthlyLoanMargin,
      ytdLoanMargin,
    });
  }

  memberSummaries.sort((a, b) => {
    const nrpCmp = a.memberNrp.localeCompare(b.memberNrp, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    if (nrpCmp !== 0) return nrpCmp;
    const nameCmp = a.memberName.localeCompare(b.memberName, undefined, {
      sensitivity: 'base',
    });
    if (nameCmp !== 0) return nameCmp;
    return a.memberId.localeCompare(b.memberId);
  });

  const savingsPokok = memberSummaries.reduce((acc, m) => acc + m.closingPokok, 0);
  const savingsWajib = memberSummaries.reduce((acc, m) => acc + m.closingWajib, 0);
  const savingsBelanja = memberSummaries.reduce((acc, m) => acc + m.closingBelanja, 0);
  const savingsLebaran = memberSummaries.reduce((acc, m) => acc + m.closingLebaran, 0);
  const totalSavingsBalance = memberSummaries.reduce((acc, m) => acc + m.closingSavingsTotal, 0);
  const totalLoanReceivable = memberSummaries.reduce((acc, m) => acc + m.closingLoan, 0);
  const memberStoreCreditTotal = memberSummaries.reduce((acc, m) => acc + m.closingStoreCredit, 0);
  const totalFailedDebitReceivable = memberSummaries.reduce(
    (acc, m) => acc + (m.closingFailedDebit ?? 0),
    0
  );

  let unlinkedStoreCreditReceivable = 0;
  if (hasValidMemberRollForward && prevClosing) {
    const prevMemberScSum = prevMemberSummaries.reduce(
      (acc, pm) => acc + Math.round(pm.closing_store_credit || 0),
      0
    );
    const prevUnlinkedSc = Math.max(
      0,
      Math.round(Number(prevClosing.total_store_credit_receivable ?? 0)) - prevMemberScSum
    );
    unlinkedStoreCreditReceivable = Math.max(
      0,
      prevUnlinkedSc + unlinkedNewStoreCredit - unlinkedPaidScInMonth
    );
  } else {
    const unlinkedPriorSum = Array.from(unlinkedPriorCreditSalesBySale.values()).reduce(
      (acc, v) => acc + v,
      0
    );
    unlinkedStoreCreditReceivable = Math.max(
      0,
      unlinkedPriorSum + unlinkedNewStoreCredit - unlinkedPriorPaidSc - unlinkedPaidScInMonth
    );
  }
  const totalStoreCreditReceivable = memberStoreCreditTotal + unlinkedStoreCreditReceivable;

  // 5. Valuasi Persediaan Barang Gudang (SUM(Math.max(0, stock) * buy_price) produk aktif)
  let { data: allProducts, error: prodErr } = await fetchAllPaginatedSafe<any>(() => {
    const t: any = supabase?.from?.('products');
    if (!t || typeof t.select !== 'function') return null;
    return t.select('id, buy_price, stock, is_active');
  });

  if (prodErr && isMissingColumnErr(prodErr)) {
    const fbProd = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('products');
      if (!t || typeof t.select !== 'function') return null;
      return t.select('id, buy_price, stock');
    });
    allProducts = fbProd.data;
  }

  const buyPriceMap = new Map<string, number>();
  let inventoryValuation = 0;
  for (const p of allProducts || []) {
    if (p?.id) {
      buyPriceMap.set(String(p.id), Math.max(0, Number(p.buy_price ?? 0)));
    }
    if (p?.is_active === false) continue;
    const stock = Math.max(0, Number(p?.stock ?? 0));
    const buyPrice = Math.max(0, Number(p?.buy_price ?? 0));
    inventoryValuation += stock * buyPrice;
  }

  // 6. Kinerja Usaha & SHU Bulan Terpilih vs Year-to-Date (Estafet dari M-1 atau Reset Jan)
  const salesYtd = completedSalesUpToMonthEnd.filter((s: any) => {
    const d = resolveSaleEffectiveDate(s);
    return !d || (d >= yearStartDate && d <= monthEndDate);
  });

  const monthlySaleIds = new Set(
    completedSalesInMonth.map((s: any) => s?.id).filter(Boolean).map(String)
  );
  const ytdSaleIds = salesYtd.map((s: any) => s?.id).filter(Boolean).map(String);

  let monthlyRevenue = 0;
  for (const s of completedSalesInMonth) {
    monthlyRevenue += Number(s?.total_amount ?? 0);
  }

  let ytdRevenueScan = 0;
  if (needFullYtdScan) {
    for (const s of salesYtd) {
      ytdRevenueScan += Number(s?.total_amount ?? 0);
    }
  }

  const targetSaleIdsForCogs = needFullYtdScan ? ytdSaleIds : Array.from(monthlySaleIds);
  let monthlyCogs = 0;
  let ytdCogsScan = 0;
  if (targetSaleIdsForCogs.length > 0) {
    const targetSaleIdSet = new Set(targetSaleIdsForCogs);
    let { data: saleItems, error: siErr } = await fetchInChunks<any>(
      'sale_items',
      'sale_id, product_id, quantity, qty',
      'sale_id',
      targetSaleIdsForCogs
    );
    if (siErr && isMissingColumnErr(siErr)) {
      const fbSi = await fetchInChunks<any>(
        'sale_items',
        'sale_id, product_id, quantity',
        'sale_id',
        targetSaleIdsForCogs
      );
      saleItems = fbSi.data;
    }

    const filteredItems = (saleItems || []).filter(
      (si: any) => !si?.sale_id || targetSaleIdSet.has(String(si.sale_id))
    );

    const missingProdIds = Array.from(
      new Set(
        filteredItems
          .map((si: any) => (si?.product_id ? String(si.product_id) : ''))
          .filter((pid: string) => pid && !buyPriceMap.has(pid))
      )
    );
    if (missingProdIds.length > 0) {
      const { data: extraProds } = await fetchInChunks<any>(
        'products',
        'id, buy_price',
        'id',
        missingProdIds
      );
      for (const p of extraProds) {
        if (p?.id) buyPriceMap.set(String(p.id), Math.max(0, Number(p.buy_price ?? 0)));
      }
    }

    for (const si of filteredItems) {
      const qty = Number(si?.quantity ?? si?.qty ?? 0);
      const buyPrice = si?.product_id
        ? buyPriceMap.get(String(si.product_id)) ?? Number(si?.buy_price ?? 0)
        : Number(si?.buy_price ?? 0);
      const itemCost = qty * buyPrice;
      ytdCogsScan += itemCost;
      if (si?.sale_id && monthlySaleIds.has(String(si.sale_id))) {
        monthlyCogs += itemCost;
      }
    }
  }

  // Koreksi Stock Opname Bulan Terpilih (dan YTD bila perlu scan)
  let monthlyOpnameImpact = 0;
  let ytdOpnameImpactScan = 0;
  try {
    const opnameRes = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('stock_opname_adjustments');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select('id, qty_in, qty_out, unit_cost, created_at');
      if (q && typeof q.gte === 'function') {
        q = q.gte('created_at', needFullYtdScan ? yearStartIso : monthStartIso);
      }
      if (q && typeof q.lte === 'function') q = q.lte('created_at', monthEndIso);
      return q;
    });

    if (!opnameRes.error) {
      for (const adj of opnameRes.data || []) {
        const d = extractDatePart(adj?.created_at);
        if (d && (d < yearStartDate || d > monthEndDate)) continue;
        const qtyIn = Number(adj?.qty_in || 0);
        const qtyOut = Number(adj?.qty_out || 0);
        const unitCost = Number(adj?.unit_cost || 0);
        const netVal = (qtyIn - qtyOut) * unitCost;
        const inMonth = !d || (d >= monthStartDate && d <= monthEndDate);
        if (needFullYtdScan) {
          ytdOpnameImpactScan += netVal;
        }
        if (inMonth) {
          monthlyOpnameImpact += netVal;
        }
      }
    }
  } catch {
    // Abaikan jika tabel stock_opname_adjustments belum tersedia
  }

  // Beban Operasional Bulan Terpilih (dan YTD bila perlu scan)
  let monthlyOpex = 0;
  let ytdOpexScan = 0;
  for (const r of cfUpToMonthEnd) {
    const dir = String(r?.direction ?? r?.type ?? '').toLowerCase();
    const cat = String(r?.category || '');
    if (dir !== 'out' || cat !== 'beban_operasional') continue;
    const d = resolveCashFlowEffectiveDate(r);
    if (d && (d < yearStartDate || d > monthEndDate)) continue;
    const amt = Math.max(0, Number(r?.amount || 0));
    if (needFullYtdScan) {
      ytdOpexScan += amt;
    }
    if (!d || (d >= monthStartDate && d <= monthEndDate)) {
      monthlyOpex += amt;
    }
  }

  const ytdRevenue =
    month === 1
      ? monthlyRevenue
      : hasValidSameYearYtdRollForward && prevClosing
        ? Number(prevClosing.ytd_revenue ?? 0) + monthlyRevenue
        : ytdRevenueScan;

  const ytdCogs =
    month === 1
      ? monthlyCogs
      : hasValidSameYearYtdRollForward && prevClosing
        ? Number(prevClosing.ytd_cogs ?? 0) + monthlyCogs
        : ytdCogsScan;

  const ytdFinancingMargin =
    month === 1
      ? monthlyFinancingMargin
      : hasValidSameYearYtdRollForward && prevClosing
        ? Number(prevClosing.ytd_financing_margin ?? 0) + monthlyFinancingMargin
        : ytdFinancingMarginScan;

  const ytdOpnameImpact =
    month === 1
      ? monthlyOpnameImpact
      : hasValidSameYearYtdRollForward && prevClosing
        ? Number(prevClosing.ytd_opname_impact ?? 0) + monthlyOpnameImpact
        : ytdOpnameImpactScan;

  const ytdOpex =
    month === 1
      ? monthlyOpex
      : hasValidSameYearYtdRollForward && prevClosing
        ? Number(prevClosing.ytd_opex ?? 0) + monthlyOpex
        : ytdOpexScan;

  const monthlyGrossProfit = monthlyRevenue - monthlyCogs;
  const ytdGrossProfit = ytdRevenue - ytdCogs;
  const monthlyNetShu =
    monthlyGrossProfit + monthlyFinancingMargin + monthlyOpnameImpact - monthlyOpex;
  const ytdNetShu =
    ytdGrossProfit + ytdFinancingMargin + ytdOpnameImpact - ytdOpex;

  const balance = computeMonthlyBalanceSheet({
    closingCashBalance: Math.round(closingCashBalance),
    totalLoanReceivable: Math.round(totalLoanReceivable),
    totalStoreCreditReceivable: Math.round(totalStoreCreditReceivable),
    totalFailedDebitReceivable: Math.round(totalFailedDebitReceivable),
    inventoryValuation: Math.round(inventoryValuation),
    totalSavingsBalance: Math.round(totalSavingsBalance),
    unpaidSupplierDebt: 0,
    ytdNetShu: Math.round(ytdNetShu),
  });

  return {
    fiscalYear: year,
    periodMonth: month,
    cutoffDate: monthEndDate,
    openingCashBalance: Math.round(openingCashBalance),
    monthlyCashIn: Math.round(monthlyCashIn),
    monthlyCashOut: Math.round(monthlyCashOut),
    closingCashBalance: Math.round(closingCashBalance),
    totalSavingsBalance: Math.round(totalSavingsBalance),
    savingsPokok: Math.round(savingsPokok),
    savingsWajib: Math.round(savingsWajib),
    savingsBelanja: Math.round(savingsBelanja),
    savingsLebaran: Math.round(savingsLebaran),
    activeLoanCount,
    totalLoanReceivable: Math.round(totalLoanReceivable),
    totalStoreCreditReceivable: Math.round(totalStoreCreditReceivable),
    totalFailedDebitReceivable: Math.round(totalFailedDebitReceivable),
    inventoryValuation: Math.round(inventoryValuation),
    unpaidSupplierDebt: balance.unpaidSupplierDebt,
    totalAssets: balance.totalAssets,
    totalLiabilities: balance.totalLiabilities,
    initialCapitalAndReserves: balance.initialCapitalAndReserves,
    totalEquity: balance.totalEquity,
    totalPassiva: balance.totalPassiva,
    monthlyRevenue: Math.round(monthlyRevenue),
    monthlyCogs: Math.round(monthlyCogs),
    monthlyGrossProfit: Math.round(monthlyGrossProfit),
    monthlyFinancingMargin: Math.round(monthlyFinancingMargin),
    monthlyOpnameImpact: Math.round(monthlyOpnameImpact),
    monthlyOpex: Math.round(monthlyOpex),
    monthlyNetShu: Math.round(monthlyNetShu),
    ytdRevenue: Math.round(ytdRevenue),
    ytdCogs: Math.round(ytdCogs),
    ytdGrossProfit: Math.round(ytdGrossProfit),
    ytdFinancingMargin: Math.round(ytdFinancingMargin),
    ytdOpnameImpact: Math.round(ytdOpnameImpact),
    ytdOpex: Math.round(ytdOpex),
    ytdNetShu: Math.round(ytdNetShu),
    memberSummaries,
    rollForwardSource,
  };
}

/**
 * Menyimpan atau memperbarui arsip rekap bulanan, snapshot rincian per anggota (chunk-250),
 * serta notulensi rapat pengurus (Soft Archive) pada tabel public.monthly_closings &
 * public.monthly_member_summaries dengan validasi urutan bulan dan cascade refresh ke M+1..12.
 * Tidak menulis apa pun ke public.audit_logs.
 */
export async function saveMonthlyClosing(
  payload: SaveMonthlyClosingPayload,
  options?: { skipCascade?: boolean }
): Promise<MonthlyClosingRecord> {
  const { snapshot } = payload;

  if (snapshot.periodMonth > 1 && !options?.skipCascade) {
    const existingClosings = await getMonthlyClosingsByYear(snapshot.fiscalYear);
    const hasEarlierApproved = existingClosings.some(
      (r) => r.period_month < snapshot.periodMonth
    );
    const hasPrevMonthApproved = existingClosings.some(
      (r) => r.period_month === snapshot.periodMonth - 1
    );
    if (hasEarlierApproved && !hasPrevMonthApproved) {
      throw new Error(
        `Harap sahkan Rekap Akhir Bulan ${getMonthNameId(snapshot.periodMonth - 1)} terlebih dahulu agar estafet saldo awal berurutan.`
      );
    }
  }

  let userId: string | null = null;
  try {
    const authRes = await supabase?.auth?.getUser?.();
    userId = authRes?.data?.user?.id ?? null;
  } catch {
    userId = null;
  }

  const nowIso = new Date().toISOString();
  const baseUpsertRow = {
    fiscal_year: snapshot.fiscalYear,
    period_month: snapshot.periodMonth,
    cutoff_date: snapshot.cutoffDate,
    opening_cash_balance: snapshot.openingCashBalance,
    monthly_cash_in: snapshot.monthlyCashIn,
    monthly_cash_out: snapshot.monthlyCashOut,
    closing_cash_balance: snapshot.closingCashBalance,
    total_savings_balance: snapshot.totalSavingsBalance,
    savings_pokok: snapshot.savingsPokok,
    savings_wajib: snapshot.savingsWajib,
    savings_belanja: snapshot.savingsBelanja,
    savings_lebaran: snapshot.savingsLebaran,
    active_loan_count: snapshot.activeLoanCount,
    total_loan_receivable: snapshot.totalLoanReceivable,
    total_store_credit_receivable: snapshot.totalStoreCreditReceivable,
    inventory_valuation: snapshot.inventoryValuation,
    monthly_revenue: snapshot.monthlyRevenue,
    monthly_cogs: snapshot.monthlyCogs,
    monthly_financing_margin: snapshot.monthlyFinancingMargin,
    monthly_opex: snapshot.monthlyOpex,
    monthly_net_shu: snapshot.monthlyNetShu,
    ytd_net_shu: snapshot.ytdNetShu,
    minutes_number: payload.minutesNumber?.trim() || null,
    meeting_date: payload.meetingDate?.trim() || null,
    attendees: payload.attendees?.trim() || null,
    evaluation_notes: payload.evaluationNotes?.trim() || null,
    approved_by: userId,
    approved_at: nowIso,
    updated_at: nowIso,
  };

  const balance = computeMonthlyBalanceSheet(snapshot);

  const extendedUpsertRow = {
    ...baseUpsertRow,
    total_failed_debit_receivable: snapshot.totalFailedDebitReceivable ?? 0,
    monthly_opname_impact: snapshot.monthlyOpnameImpact,
    ytd_revenue: snapshot.ytdRevenue,
    ytd_cogs: snapshot.ytdCogs,
    ytd_financing_margin: snapshot.ytdFinancingMargin,
    ytd_opname_impact: snapshot.ytdOpnameImpact,
    ytd_opex: snapshot.ytdOpex,
  };

  const balanceExtendedUpsertRow = {
    ...extendedUpsertRow,
    unpaid_supplier_debt: balance.unpaidSupplierDebt,
    total_assets: balance.totalAssets,
    total_liabilities: balance.totalLiabilities,
    initial_capital_and_reserves: balance.initialCapitalAndReserves,
    total_equity: balance.totalEquity,
    total_passiva: balance.totalPassiva,
  };

  const tableRef: any = supabase?.from?.('monthly_closings');
  if (!tableRef || typeof tableRef.upsert !== 'function') {
    throw new Error('Klien database tidak mendukung penyimpanan arsip rekap bulanan.');
  }

  const executeClosingUpsert = async (rowPayload: Record<string, any>) => {
    const upQ: any = tableRef.upsert(rowPayload, {
      onConflict: 'fiscal_year,period_month',
    });
    return upQ && typeof upQ.select === 'function' ? await upQ.select('*').single() : await upQ;
  };

  let effectiveUpsertRow: Record<string, any> = balanceExtendedUpsertRow;
  let res = await executeClosingUpsert(balanceExtendedUpsertRow);

  if (res?.error && isMissingColumnErr(res.error)) {
    effectiveUpsertRow = extendedUpsertRow;
    res = await executeClosingUpsert(extendedUpsertRow);
  }

  if (res?.error && isMissingColumnErr(res.error)) {
    effectiveUpsertRow = baseUpsertRow;
    res = await executeClosingUpsert(baseUpsertRow);
  }

  if (res?.error) {
    if (isMissingTableOrSchemaErr(res.error)) {
      throw new Error(
        'Tabel monthly_closings belum tersedia di Supabase. Jalankan migrasi 037_create_monthly_closings.sql terlebih dahulu.'
      );
    }
    throw new Error(`Gagal menyimpan rekap akhir bulan: ${res.error.message}`);
  }

  const saved = res?.data
    ? mapMonthlyClosingRow(res.data)
    : mapMonthlyClosingRow({
        id: `${snapshot.fiscalYear}-${snapshot.periodMonth}`,
        ...effectiveUpsertRow,
      });

  // Simpan snapshot rincian per anggota dalam batch chunk 250 + bersihkan baris basi
  const memberSummariesToSave =
    snapshot.memberSummaries ??
    (await calculateMonthlySnapshot(snapshot.fiscalYear, snapshot.periodMonth)).memberSummaries ??
    [];

  try {
    const mmsTable: any = supabase?.from?.('monthly_member_summaries');
    if (mmsTable && typeof mmsTable.upsert === 'function') {
      const mmsRows = memberSummariesToSave.map((m) => ({
        monthly_closing_id: saved.id,
        fiscal_year: snapshot.fiscalYear,
        period_month: snapshot.periodMonth,
        member_id: m.memberId,
        member_nrp: m.memberNrp,
        member_name: m.memberName,
        member_status: m.memberStatus,
        opening_pokok: m.openingPokok,
        in_pokok: m.inPokok,
        out_pokok: m.outPokok,
        closing_pokok: m.closingPokok,
        opening_wajib: m.openingWajib,
        in_wajib: m.inWajib,
        out_wajib: m.outWajib,
        closing_wajib: m.closingWajib,
        opening_belanja: m.openingBelanja,
        in_belanja: m.inBelanja,
        out_belanja: m.outBelanja,
        closing_belanja: m.closingBelanja,
        opening_lebaran: m.openingLebaran,
        in_lebaran: m.inLebaran,
        out_lebaran: m.outLebaran,
        closing_lebaran: m.closingLebaran,
        closing_savings_total: m.closingSavingsTotal,
        opening_loan: m.openingLoan,
        new_loan: m.newLoan,
        paid_loan: m.paidLoan,
        closing_loan: m.closingLoan,
        opening_store_credit: m.openingStoreCredit,
        new_store_credit: m.newStoreCredit,
        paid_store_credit: m.paidStoreCredit,
        closing_store_credit: m.closingStoreCredit,
        opening_failed_debit: m.openingFailedDebit ?? 0,
        new_failed_debit: m.newFailedDebit ?? 0,
        paid_failed_debit: m.paidFailedDebit ?? 0,
        closing_failed_debit: m.closingFailedDebit ?? 0,
        monthly_shopping: m.monthlyShopping,
        ytd_shopping: m.ytdShopping,
        monthly_loan_margin: m.monthlyLoanMargin,
        ytd_loan_margin: m.ytdLoanMargin,
        updated_at: nowIso,
      }));

      let mmsTableMissing = false;
      const CHUNK_SIZE = 250;

      if (mmsRows.length === 0) {
        if (typeof mmsTable.delete === 'function') {
          let delQ: any = mmsTable.delete();
          if (delQ && typeof delQ.eq === 'function') {
            delQ = delQ.eq('fiscal_year', snapshot.fiscalYear);
          }
          if (delQ && typeof delQ.eq === 'function') {
            delQ = delQ.eq('period_month', snapshot.periodMonth);
          }
          const delRes = await delQ;
          if (delRes?.error) {
            if (isMissingTableOrSchemaErr(delRes.error)) {
              mmsTableMissing = true;
              console.warn(
                'Tabel monthly_member_summaries belum dimigrasi; melewati penghapusan rincian anggota.'
              );
            } else {
              throw new Error(
                `Gagal membersihkan rincian anggota rekap bulanan: ${delRes.error.message}`
              );
            }
          }
        }
      } else {
        for (let i = 0; i < mmsRows.length; i += CHUNK_SIZE) {
          const chunk = mmsRows.slice(i, i + CHUNK_SIZE);
          let upRes = await mmsTable.upsert(chunk, {
            onConflict: 'fiscal_year,period_month,member_id',
          });
          if (upRes?.error && isMissingColumnErr(upRes.error)) {
            const legacyChunk = chunk.map(
              ({
                opening_failed_debit: _ofd,
                new_failed_debit: _nfd,
                paid_failed_debit: _pfd,
                closing_failed_debit: _cfd,
                ...rest
              }) => rest
            );
            upRes = await mmsTable.upsert(legacyChunk, {
              onConflict: 'fiscal_year,period_month,member_id',
            });
          }
          if (upRes?.error) {
            if (isMissingTableOrSchemaErr(upRes.error)) {
              mmsTableMissing = true;
              console.warn(
                'Tabel monthly_member_summaries belum dimigrasi; arsip agregat tetap disimpan.'
              );
              break;
            }
            throw new Error(
              `Gagal menyimpan rincian anggota rekap bulanan: ${upRes.error.message}`
            );
          }
        }

        if (!mmsTableMissing && typeof mmsTable.delete === 'function') {
          const validMemberIdSet = new Set(memberSummariesToSave.map((m) => m.memberId));
          const existingMms = await getMonthlyMemberSummaries(
            snapshot.fiscalYear,
            snapshot.periodMonth
          );
          const staleMemberIds = existingMms
            .map((r) => r.member_id)
            .filter((mid) => mid !== '' && !validMemberIdSet.has(mid));

          for (let i = 0; i < staleMemberIds.length; i += CHUNK_SIZE) {
            const staleChunk = staleMemberIds.slice(i, i + CHUNK_SIZE);
            let delQ: any = mmsTable.delete();
            if (delQ && typeof delQ.eq === 'function') {
              delQ = delQ.eq('fiscal_year', snapshot.fiscalYear);
            }
            if (delQ && typeof delQ.eq === 'function') {
              delQ = delQ.eq('period_month', snapshot.periodMonth);
            }
            if (delQ && typeof delQ.in === 'function') {
              delQ = delQ.in('member_id', staleChunk);
            }
            const delRes = await delQ;
            if (delRes?.error && !isMissingTableOrSchemaErr(delRes.error)) {
              throw new Error(
                `Gagal menghapus baris anggota basi pada rekap bulanan: ${delRes.error.message}`
              );
            }
          }
        }
      }
    }
  } catch (mmsErr: any) {
    if (isMissingTableOrSchemaErr(mmsErr)) {
      console.warn(
        'Tabel monthly_member_summaries belum tersedia; arsip monthly_closings tetap tersimpan.'
      );
    } else {
      throw mmsErr;
    }
  }

  // Soft Archive Cascade Refresh berantai ke bulan M+1..12 yang sudah disahkan
  if (!options?.skipCascade) {
    const allYearClosings = await getMonthlyClosingsByYear(snapshot.fiscalYear);
    const subsequentClosings = allYearClosings
      .filter((r) => r.period_month > snapshot.periodMonth)
      .sort((a, b) => a.period_month - b.period_month);

    for (const targetArchive of subsequentClosings) {
      const nextSnap = await calculateMonthlySnapshot(
        snapshot.fiscalYear,
        targetArchive.period_month
      );
      await saveMonthlyClosing(
        {
          snapshot: nextSnap,
          minutesNumber: targetArchive.minutes_number ?? undefined,
          meetingDate: targetArchive.meeting_date ?? undefined,
          attendees: targetArchive.attendees ?? undefined,
          evaluationNotes: targetArchive.evaluation_notes ?? undefined,
        },
        { skipCascade: true }
      );
    }
  }

  return saved;
}

/**
 * Mengambil seluruh arsip rekap bulanan pada tahun buku terpilih (diurutkan Januari–Desember).
 */
export async function getMonthlyClosingsByYear(
  year: number
): Promise<MonthlyClosingRecord[]> {
  try {
    const res = await fetchAllPaginatedSafe<any>(() => {
      const t: any = supabase?.from?.('monthly_closings');
      if (!t || typeof t.select !== 'function') return null;
      let q = t.select('*');
      if (q && typeof q.eq === 'function') q = q.eq('fiscal_year', year);
      if (q && typeof q.order === 'function') q = q.order('period_month', { ascending: true });
      return q;
    });

    if (res.error) {
      if (!isMissingTableOrSchemaErr(res.error)) {
        console.warn('Gagal memuat arsip monthly_closings:', res.error.message);
      }
      return [];
    }

    return (res.data || [])
      .filter((r: any) => Number(r?.fiscal_year) === year)
      .map(mapMonthlyClosingRow)
      .sort((a, b) => a.period_month - b.period_month);
  } catch {
    return [];
  }
}
