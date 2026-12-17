import { apiFetch } from '../lib/apiClient';
import {
  invalidateMonthlyArchiveCacheFrom,
  invalidateRatPreviewCache,
} from '../utils/closingArchiveCache';

export type MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';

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
  closingSisaKliring?: number;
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
  closing_sisa_kliring?: number;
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
  shuAccruedPayable: number;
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
  totalSisaKliringReceivable?: number;
  totalStoreCreditReceivable: number;
  totalFailedDebitReceivable?: number;
  inventoryValuation: number;
  unpaidSupplierDebt?: number;
  shuAccruedPayable?: number;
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
  shu_accrued_payable?: number;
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
    | 'shuAccruedPayable'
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
  const shuAccruedPayable = Math.max(0, Math.round(Number(input.shuAccruedPayable) || 0));
  const totalLiabilities = totalSavingsBalance + unpaidSupplierDebt + shuAccruedPayable;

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
    shuAccruedPayable,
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
  const shuAccruedPayable = Number(row.shu_accrued_payable ?? 0);
  const ytdNetShu = Number(row.ytd_net_shu ?? 0);

  const fallbackBalance = computeMonthlyBalanceSheet({
    closingCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    totalSavingsBalance,
    unpaidSupplierDebt,
    shuAccruedPayable,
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
    shu_accrued_payable: fallbackBalance.shuAccruedPayable,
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

export function normalizeMemberSummaryStatus(raw: unknown): MonthlyMemberSummaryStatus {
  const upper = String(raw || '').trim().toUpperCase();
  if (upper === 'RESIGNED_DEBT') return 'RESIGNED_DEBT';
  if (upper === 'RESIGNED') return 'RESIGNED';
  return 'ACTIVE';
}

export function formatMonthlyMemberStatusLabel(
  rawStatus: MonthlyMemberSummaryStatus | string,
  variant: 'ui' | 'pdf' = 'ui'
): string {
  const normalized = normalizeMemberSummaryStatus(rawStatus);
  if (normalized === 'RESIGNED_DEBT') return 'Keluar — Sisa Kliring';
  if (normalized === 'RESIGNED') return variant === 'pdf' ? 'Keluar' : 'Keluar (Kliring)';
  return 'Aktif';
}

export function resolveEffectiveClosingLoan(
  row: Pick<MonthlyMemberSummaryRow, 'closingLoan' | 'closingSisaKliring'>
): number {
  const closingLoan = Math.max(0, Math.round(Number(row.closingLoan) || 0));
  if (closingLoan > 0) return closingLoan;
  return Math.max(0, Math.round(Number(row.closingSisaKliring) || 0));
}

export function resolveDisplayLoanTypes(
  row: Pick<MonthlyMemberSummaryRow, 'closingLoan' | 'closingSisaKliring' | 'activeLoanTypes'>
): MemberActiveLoanTypeBreakdown[] {
  const effectiveLoan = resolveEffectiveClosingLoan(row);
  if (effectiveLoan <= 0) return [];
  const sisaKliring = Math.max(0, Math.round(Number(row.closingSisaKliring) || 0));
  const rawTypes = Array.isArray(row.activeLoanTypes) ? row.activeLoanTypes : [];
  const normalized = rawTypes.map((lt) =>
    lt.typeCode === 'SISA_KLIRING'
      ? { ...lt, typeName: 'Sisa Kliring' }
      : lt
  );
  const hasKliring = normalized.some(
    (lt) =>
      lt.typeCode === 'SISA_KLIRING' ||
      String(lt.typeName || '').toLowerCase().includes('sisa kliring')
  );
  if (sisaKliring > 0 && !hasKliring) {
    normalized.push({
      typeId: null,
      typeCode: 'SISA_KLIRING',
      typeName: 'Sisa Kliring',
      remaining: sisaKliring,
    });
  }
  return normalized;
}

/**
 * Memetakan baris mentah tabel monthly_member_summaries ke MonthlyMemberSummaryRecord.
 */
export function mapMonthlyMemberSummaryRow(row: any): MonthlyMemberSummaryRecord {
  const closingPokok = Number(row.closing_pokok ?? 0);
  const closingWajib = Number(row.closing_wajib ?? 0);
  const closingBelanja = Number(row.closing_belanja ?? 0);
  const closingLebaran = Number(row.closing_lebaran ?? 0);
  const fallbackTotal = closingPokok + closingWajib + closingBelanja + closingLebaran;
  const closingLoan = Number(row.closing_loan ?? 0);
  const closingSisaKliring = Math.max(0, Number(row.closing_sisa_kliring ?? 0));
  const closingStoreCredit = Number(row.closing_store_credit ?? 0);
  const closingFailedDebit = Number(row.closing_failed_debit ?? 0);
  const effectiveLoan = closingLoan > 0 ? closingLoan : closingSisaKliring;
  const fallbackReceivablesTotal = effectiveLoan + closingStoreCredit + closingFailedDebit;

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
    closing_sisa_kliring: closingSisaKliring,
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
  const closingSisaKliring = Math.max(0, Number(rec.closing_sisa_kliring ?? 0));
  const closingStoreCredit = Number(rec.closing_store_credit ?? 0);
  const closingFailedDebit = Number(rec.closing_failed_debit ?? 0);
  const effectiveLoan = closingLoan > 0 ? closingLoan : closingSisaKliring;
  const derivedActiveLoanTypes =
    rec.active_loan_types !== undefined
      ? rec.active_loan_types
      : closingSisaKliring > 0
        ? [
            {
              typeId: null,
              typeCode: 'SISA_KLIRING',
              typeName: 'Sisa Kliring Anggota Keluar',
              remaining: closingSisaKliring,
            },
          ]
        : undefined;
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
    closingSisaKliring,
    ...(derivedActiveLoanTypes !== undefined ? { activeLoanTypes: derivedActiveLoanTypes } : {}),
    openingStoreCredit: Number(rec.opening_store_credit ?? 0),
    newStoreCredit: Number(rec.new_store_credit ?? 0),
    paidStoreCredit: Number(rec.paid_store_credit ?? 0),
    closingStoreCredit,
    openingFailedDebit: Number(rec.opening_failed_debit ?? 0),
    newFailedDebit: Number(rec.new_failed_debit ?? 0),
    paidFailedDebit: Number(rec.paid_failed_debit ?? 0),
    closingFailedDebit,
    closingTotalReceivables: Number(
      rec.closing_total_receivables ?? effectiveLoan + closingStoreCredit + closingFailedDebit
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
  const shuAccruedPayable = Number(rec.shu_accrued_payable ?? 0);
  const ytdNetShu = Number(rec.ytd_net_shu ?? 0);
  const totalSisaKliringReceivable = Array.isArray(memberSummaries)
    ? memberSummaries.reduce(
        (acc, m) => acc + Math.max(0, Math.round(Number(m.closingSisaKliring) || 0)),
        0
      )
    : 0;

  const balance = computeMonthlyBalanceSheet({
    closingCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    totalSavingsBalance,
    unpaidSupplierDebt,
    shuAccruedPayable,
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
    totalSisaKliringReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    unpaidSupplierDebt: balance.unpaidSupplierDebt,
    shuAccruedPayable: balance.shuAccruedPayable,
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

/**
 * Mengambil seluruh snapshot posisi keuangan & SHU per anggota untuk periode (year, month)
 * dari Cloudflare D1 (/api/monthly-closing).
 */
export async function getMonthlyMemberSummaries(
  year: number,
  month: number
): Promise<MonthlyMemberSummaryRecord[]> {
  try {
    const res = await apiFetch<{ memberSummaries?: MonthlyMemberSummaryRecord[] }>(
      '/api/monthly-closing?year=' +
        encodeURIComponent(String(year)) +
        '&month=' +
        encodeURIComponent(String(month))
    );
    return (res?.memberSummaries ?? [])
      .map(mapMonthlyMemberSummaryRow)
      .sort((a, b) =>
        a.member_nrp.localeCompare(b.member_nrp, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );
  } catch (err) {
    console.warn('Gagal memuat monthly_member_summaries:', err);
    return [];
  }
}

/**
 * Menghitung pratinjau snapshot tutup bulan berjenjang (M-1 -> M) melalui Cloudflare D1
 * (/api/monthly-closing/preview).
 */
export async function calculateMonthlySnapshot(
  year: number,
  month: number,
  options?: { skipInventory?: boolean }
): Promise<MonthlyClosingSnapshot> {
  const skipParam = options?.skipInventory ? '&skip_inventory=1' : '';
  const res = await apiFetch<{ snapshot: MonthlyClosingSnapshot }>(
    '/api/monthly-closing/preview?year=' +
      encodeURIComponent(String(year)) +
      '&month=' +
      encodeURIComponent(String(month)) +
      skipParam
  );
  return res.snapshot;
}

/**
 * Menyimpan atau memperbarui arsip rekap bulanan, snapshot rincian per anggota,
 * serta notulensi rapat pengurus (Soft Archive) melalui /api/monthly-closing/save
 * dengan validasi urutan bulan M-1 -> M dan cascade refresh ke M+1..12 di server D1.
 */
export async function saveMonthlyClosing(
  payload: SaveMonthlyClosingPayload,
  options?: { skipCascade?: boolean }
): Promise<MonthlyClosingRecord> {
  try {
    const res = await apiFetch<{ closing: MonthlyClosingRecord }>('/api/monthly-closing/save', {
      method: 'POST',
      body: JSON.stringify({
        year: payload.snapshot.fiscalYear,
        month: payload.snapshot.periodMonth,
        fiscalYear: payload.snapshot.fiscalYear,
        periodMonth: payload.snapshot.periodMonth,
        ...payload,
        skipCascade: options?.skipCascade,
      }),
    });
    await Promise.all([
      invalidateMonthlyArchiveCacheFrom(
        payload.snapshot.fiscalYear,
        payload.snapshot.periodMonth
      ).catch(() => {}),
      invalidateRatPreviewCache(payload.snapshot.fiscalYear).catch(() => {}),
    ]);
    return mapMonthlyClosingRow(res.closing);
  } catch (err: unknown) {
    const msg =
      err instanceof Error && err.message
        ? err.message
        : 'Gagal menyimpan rekap akhir bulan.';
    throw new Error(msg);
  }
}

/**
 * Mengambil seluruh arsip rekap bulanan pada tahun buku terpilih (diurutkan Januari–Desember).
 */
export async function getMonthlyClosingsByYear(
  year: number
): Promise<MonthlyClosingRecord[]> {
  try {
    const res = await apiFetch<{ closings?: MonthlyClosingRecord[] }>(
      '/api/monthly-closing?year=' + encodeURIComponent(String(year))
    );
    return (res?.closings ?? [])
      .map(mapMonthlyClosingRow)
      .sort((a, b) => a.period_month - b.period_month);
  } catch (err) {
    console.warn('Gagal memuat arsip monthly_closings:', err);
    return [];
  }
}
