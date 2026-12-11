import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction, AuthUser } from '../../lib/types';

export type ShuPayoutMethod = 'CASH_PAYOUT' | 'CREDIT_SAVINGS';
export type ShuDistributionBasis = 'ACCRUAL' | 'REALIZED_CASH';
export type PriorYearAdjustmentTarget = 'CASH_VAULT' | 'MEMBER_SAVINGS' | 'RESERVE_EQUITY';
export type PriorYearAdjustmentDirection = 'INCREASE' | 'DECREASE';

export interface RatShuSettingsD1 {
  id?: string;
  fiscal_year: number;
  reserve_fund_pct: number;
  member_borrower_pct: number;
  member_depositor_pct: number;
  management_fund_pct: number;
  employee_fund_pct: number;
  social_fund_pct: number;
  education_fund_pct: number;
  member_shu_pct: number;
  other_fund_pct: number;
  member_business_pct: number;
  member_capital_pct: number;
  payout_method: ShuPayoutMethod;
  target_deposit_type_code: string;
  shu_distribution_basis: ShuDistributionBasis;
  updated_at?: string;
}

export interface MemberShuPreviewRowD1 {
  memberId: string;
  nrp: string;
  nama: string;
  nomor_referensi: string | null;
  satker: string | null;
  tanggal_lahir: string | null;
  totalSavingsContribution: number;
  totalTransactionContribution: number;
  jasaModalAmount: number;
  jasaUsahaAmount: number;
  totalShuReceived: number;
  payoutStatus?: string;
  remainingStoreCredit?: number;
  bonDeduction?: number;
  netShuPayable?: number;
  remainingBonAfterShu?: number;
}

export interface FiscalYearClosingRecordD1 {
  id: string;
  fiscal_year: number;
  closing_date: string;
  opening_next_year_date: string;
  closing_cash_balance: number;
  closing_loan_receivable: number;
  closing_store_receivable: number;
  closing_member_savings: number;
  net_shu_amount: number;
  reserve_fund_amount: number;
  member_shu_total: number;
  other_fund_amount: number;
  payout_method: ShuPayoutMethod;
  status: 'CLOSED';
  notes: string | null;
  executed_at: string;
  gross_sales: number;
  cogs_amount: number;
  gross_profit_amount: number;
  goods_financing_margin: number;
  opex_amount: number;
  post_shu_cash_balance: number;
  post_shu_member_savings: number;
  reserve_fund_pct: number;
  member_borrower_pct: number;
  member_depositor_pct: number;
  management_fund_pct: number;
  employee_fund_pct: number;
  social_fund_pct: number;
  education_fund_pct: number;
  member_borrower_amount: number;
  member_depositor_amount: number;
  management_fund_amount: number;
  employee_fund_amount: number;
  social_fund_amount: number;
  education_fund_amount: number;
  member_shu_pct: number;
  other_fund_pct: number;
  member_business_pct: number;
  member_capital_pct: number;
  target_deposit_type_code: string | null;
  shu_distribution_basis: ShuDistributionBasis;
}

export interface YearEndClosingPreviewD1 {
  fiscalYear: number;
  closingDate: string;
  openingNextYearDate: string;
  isClosed: boolean;
  closingRecord: FiscalYearClosingRecordD1 | null;
  closingCashBalance: number;
  postShuCashBalance: number;
  closingLoanReceivable: number;
  closingStoreReceivable: number;
  closingMemberSavings: number;
  postShuMemberSavings: number;
  grossSales: number;
  cogs: number;
  grossProfit: number;
  goodsFinancingMargin: number;
  opnameNetImpact: number;
  opex: number;
  netShuAmount: number;
  reserveFundAmount: number;
  memberBorrowerPool: number;
  memberDepositorPool: number;
  managementFundAmount: number;
  employeeFundAmount: number;
  socialFundAmount: number;
  educationFundAmount: number;
  otherFundAmount: number;
  memberShuTotal: number;
  jasaUsahaPool: number;
  jasaModalPool: number;
  totalDistributedToMembers: number;
  totalAllMembersSavings: number;
  totalAllMembersTransactions: number;
  memberRows: MemberShuPreviewRowD1[];
  unpaidStoreCreditBalance: number;
  deferredStoreCreditMargin: number;
  activeStoreCreditCount: number;
  activeDebtorCount: number;
  realizedCashShu: number;
  shuDistributionBasis: ShuDistributionBasis;
  distributableShuBase: number;
  memberSnapshotSource: {
    source: 'monthly_member_summaries' | 'live_recalculation';
    fiscalYear?: number;
    periodMonth?: number;
    cutoffDate?: string;
  };
}

export class YearEndHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const DEFAULT_DEPOSIT_CODE = 'BELANJA';
const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function extractIsoYmd(raw?: string | null): string {
  if (!raw) return '';
  const m = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function resolveRowEffectiveYmd(
  row: {
    transaction_date?: string | null;
    period_year?: number | null;
    period_month?: number | null;
    payment_date?: string | null;
    created_at?: string | null;
  },
  dateField?: 'payment_date'
): string {
  const tx = extractIsoYmd(row.transaction_date);
  if (tx) return tx;
  const py = Number(row.period_year);
  const pm = Number(row.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  if (dateField === 'payment_date') {
    const df = extractIsoYmd(row.payment_date);
    if (df) return df;
  }
  return extractIsoYmd(row.created_at);
}

function normalizeDepositTypeCode(codeOrName?: string | null): string {
  const raw = String(codeOrName || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'SP' || raw === 'POKOK') return 'POKOK';
  if (raw === 'SW' || raw === 'WAJIB') return 'WAJIB';
  if (raw === 'SB' || raw === 'BELANJA') return 'BELANJA';
  if (raw === 'SL' || raw === 'SHR' || raw === 'HARI_RAYA' || raw === 'THR' || raw === 'LEBARAN') {
    return 'LEBARAN';
  }
  if (raw.includes('POKOK')) return 'POKOK';
  if (raw.includes('WAJIB')) return 'WAJIB';
  if (raw.includes('BELANJA')) return 'BELANJA';
  if (raw.includes('LEBARAN') || raw.includes('HARI RAYA')) return 'LEBARAN';
  return raw;
}

function isTopupCompensationPaymentMethod(method?: string | null): boolean {
  const norm = String(method ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return (
    norm === 'TOPUP_COMPENSATION' ||
    norm === 'KOMPENSASI TOP-UP' ||
    norm === 'KOMPENSASI_TOP_UP' ||
    norm === 'KOMPENSASI_TOPUP'
  );
}

function isPosCashSaleCategory(category?: string | null): boolean {
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return (
    norm === 'PENJUALAN_TUNAI' ||
    norm === 'PENJUALAN_KASIR_TUNAI' ||
    norm === 'POS_TUNAI' ||
    norm === 'PENJUALAN_POS'
  );
}

function isMemberClearanceCategory(category?: string | null): boolean {
  return String(category || '').trim().toUpperCase().replace(/\s+/g, '_') === 'KLIRING_ANGGOTA_KELUAR';
}

function extractNrpFromClearanceDescription(description?: string | null): string | null {
  const raw = String(description || '').trim();
  if (!raw || raw === '-') return null;
  const header = raw.split('|')[0] || raw;
  const structuredMatch = header.match(
    /(?:—|–|-)\s*(?:\(lama\s*\d+\)\s*)?([A-Za-z0-9./-]*\d{3,}[A-Za-z0-9./-]*)\s*-\s+/i
  );
  if (structuredMatch?.[1]) return structuredMatch[1].trim();
  const fallbackMatch = header.match(/\b(\d{6,})\b/);
  return fallbackMatch?.[1] ? fallbackMatch[1].trim() : null;
}

function deduplicateClearanceRows<
  T extends {
    id?: string | null;
    category?: string | null;
    reference_id?: string | null;
    description?: string | null;
    created_at?: string | null;
  },
>(rows: T[]): T[] {
  if (rows.length <= 1) return rows;
  const clearanceRows = rows.filter((r) => isMemberClearanceCategory(r.category));
  if (clearanceRows.length <= 1) return rows;

  const sorted = [...clearanceRows].sort((a, b) => {
    const rawA = String(a.created_at || '').trim();
    const rawB = String(b.created_at || '').trim();
    const ta = rawA ? Date.parse(rawA) : NaN;
    const tb = rawB ? Date.parse(rawB) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    if (rawA !== rawB) return rawA < rawB ? -1 : 1;
    return String(a.id || '').toLowerCase().localeCompare(String(b.id || '').toLowerCase());
  });

  const duplicates = new Set<T>();
  const seenRefIds = new Set<string>();
  const seenNrps = new Set<string>();
  const seenDescs = new Set<string>();

  for (const row of sorted) {
    const refKey = String(row.reference_id || '').trim().toLowerCase();
    const rawDesc = String(row.description || '').trim();
    const nrpKey = (extractNrpFromClearanceDescription(rawDesc) || '').toLowerCase();
    const normDesc = rawDesc && rawDesc !== '-' ? rawDesc.toLowerCase() : '';
    const isDup =
      (refKey !== '' && seenRefIds.has(refKey)) ||
      (nrpKey !== '' && seenNrps.has(nrpKey)) ||
      (refKey === '' && nrpKey === '' && normDesc !== '' && seenDescs.has(normDesc));
    if (isDup) {
      duplicates.add(row);
      continue;
    }
    if (refKey) seenRefIds.add(refKey);
    if (nrpKey) seenNrps.add(nrpKey);
    if (normDesc) seenDescs.add(normDesc);
  }
  return duplicates.size === 0 ? rows : rows.filter((r) => !duplicates.has(r));
}

function filterRedundantLegacyRepayments<
  T extends {
    schedule_id?: unknown;
    payment_method?: unknown;
    receipt_number?: unknown;
    notes?: unknown;
  },
>(repayments: T[]): T[] {
  const hasPerPeriodMigrasi = repayments.some((r) => {
    const m = String(r.payment_method || '').trim().toUpperCase();
    const rec = String(r.receipt_number || '').trim().toUpperCase();
    return m === 'SALDO_AWAL_MIGRASI' || rec.startsWith('KW-MIGRASI/');
  });
  const hasPerPeriodTopup = repayments.some(
    (r) => Boolean(r.schedule_id) && isTopupCompensationPaymentMethod(String(r.payment_method || ''))
  );
  return repayments.filter((r) => {
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    const receiptUpper = String(r.receipt_number || '').trim().toUpperCase();
    const notesLower = String(r.notes || '').trim().toLowerCase();
    const hasScheduleId = Boolean(r.schedule_id);
    if (
      hasPerPeriodMigrasi &&
      methodUpper !== 'SALDO_AWAL_MIGRASI' &&
      !receiptUpper.startsWith('KW-MIGRASI/') &&
      (notesLower.includes('total terangsur saldo awal') ||
        (!hasScheduleId && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL')))
    ) {
      return false;
    }
    if (hasPerPeriodTopup && !hasScheduleId && isTopupCompensationPaymentMethod(methodUpper)) {
      return false;
    }
    return true;
  });
}

function calculateRepaymentPortions(params: {
  amountPaid: number;
  targetAmount: number;
  scheduleMarginPortion?: number | null;
  loanCostPrice?: number | null;
  loanMarkupAmount?: number | null;
  loanTotalAmount?: number | null;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(params.amountPaid || 0));
  if (paid <= 0) return { principalPortion: 0, marginPortion: 0 };
  const target = Math.max(0, Math.round(params.targetAmount || 0));
  const schedMargin = Math.max(0, Math.round(params.scheduleMarginPortion || 0));
  const loanMarkup = Math.max(0, Math.round(params.loanMarkupAmount || 0));
  const loanTotal = Math.max(
    0,
    Math.round(params.loanTotalAmount || 0) ||
      Math.round(params.loanCostPrice || 0) + loanMarkup
  );

  if (target > 0 && paid > target + 5) {
    if (loanMarkup > 0 && loanTotal > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
    if (schedMargin > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * schedMargin) / target));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
  }
  if (schedMargin > 0 && target > 0) {
    const isExactOrFull = paid >= target || Math.abs(target - paid) <= 5;
    const marginPortion = isExactOrFull
      ? Math.min(paid, schedMargin)
      : Math.min(paid, Math.round((paid * schedMargin) / target));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }
  if (loanMarkup > 0 && loanTotal > 0) {
    const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }
  return { principalPortion: paid, marginPortion: 0 };
}

function createDefaultRatSettings(fiscalYear: number): RatShuSettingsD1 {
  return {
    fiscal_year: fiscalYear,
    reserve_fund_pct: 20,
    member_borrower_pct: 30,
    member_depositor_pct: 25,
    management_fund_pct: 10,
    employee_fund_pct: 5,
    social_fund_pct: 5,
    education_fund_pct: 5,
    member_shu_pct: 55,
    other_fund_pct: 25,
    member_business_pct: 54.55,
    member_capital_pct: 45.45,
    payout_method: 'CASH_PAYOUT',
    target_deposit_type_code: DEFAULT_DEPOSIT_CODE,
    shu_distribution_basis: 'ACCRUAL',
  };
}

function normalizeRatSettings(raw: Partial<RatShuSettingsD1>, fiscalYear: number): RatShuSettingsD1 {
  const defaults = createDefaultRatSettings(fiscalYear);
  const reserve_fund_pct =
    raw.reserve_fund_pct !== undefined && raw.reserve_fund_pct !== null
      ? Number(raw.reserve_fund_pct)
      : defaults.reserve_fund_pct;
  const member_borrower_pct =
    raw.member_borrower_pct !== undefined && raw.member_borrower_pct !== null
      ? Number(raw.member_borrower_pct)
      : defaults.member_borrower_pct;
  const member_depositor_pct =
    raw.member_depositor_pct !== undefined && raw.member_depositor_pct !== null
      ? Number(raw.member_depositor_pct)
      : defaults.member_depositor_pct;
  const management_fund_pct =
    raw.management_fund_pct !== undefined && raw.management_fund_pct !== null
      ? Number(raw.management_fund_pct)
      : defaults.management_fund_pct;
  const employee_fund_pct =
    raw.employee_fund_pct !== undefined && raw.employee_fund_pct !== null
      ? Number(raw.employee_fund_pct)
      : defaults.employee_fund_pct;
  const social_fund_pct =
    raw.social_fund_pct !== undefined && raw.social_fund_pct !== null
      ? Number(raw.social_fund_pct)
      : defaults.social_fund_pct;
  const education_fund_pct =
    raw.education_fund_pct !== undefined && raw.education_fund_pct !== null
      ? Number(raw.education_fund_pct)
      : defaults.education_fund_pct;

  const member_shu_pct = round2(member_borrower_pct + member_depositor_pct);
  const other_fund_pct = round2(
    management_fund_pct + employee_fund_pct + social_fund_pct + education_fund_pct
  );
  const member_business_pct =
    member_shu_pct > 0 ? round2((member_borrower_pct / member_shu_pct) * 100) : 0;
  const member_capital_pct = member_shu_pct > 0 ? round2(100 - member_business_pct) : 0;

  return {
    id: raw.id,
    fiscal_year: Number(raw.fiscal_year || fiscalYear),
    reserve_fund_pct,
    member_borrower_pct,
    member_depositor_pct,
    management_fund_pct,
    employee_fund_pct,
    social_fund_pct,
    education_fund_pct,
    member_shu_pct,
    other_fund_pct,
    member_business_pct,
    member_capital_pct,
    payout_method:
      String(raw.payout_method || '').toUpperCase() === 'CREDIT_SAVINGS'
        ? 'CREDIT_SAVINGS'
        : 'CASH_PAYOUT',
    target_deposit_type_code:
      String(raw.target_deposit_type_code || DEFAULT_DEPOSIT_CODE).trim() || DEFAULT_DEPOSIT_CODE,
    shu_distribution_basis:
      String(raw.shu_distribution_basis || '').toUpperCase() === 'REALIZED_CASH'
        ? 'REALIZED_CASH'
        : 'ACCRUAL',
    updated_at: raw.updated_at,
  };
}

function validateRatSettings(settings: RatShuSettingsD1): string | null {
  const fields: Array<{ label: string; value: number }> = [
    { label: 'Cadangan Modal', value: Number(settings.reserve_fund_pct) },
    { label: 'Anggota Peminjam', value: Number(settings.member_borrower_pct) },
    { label: 'Anggota Penyimpan', value: Number(settings.member_depositor_pct) },
    { label: 'Dana Pengurus', value: Number(settings.management_fund_pct) },
    { label: 'Dana Karyawan', value: Number(settings.employee_fund_pct) },
    { label: 'Dana Sosial', value: Number(settings.social_fund_pct) },
    { label: 'Dana Pendidikan', value: Number(settings.education_fund_pct) },
  ];

  for (const field of fields) {
    if (!Number.isFinite(field.value) || field.value < 0 || field.value > 100) {
      return `${field.label} harus bernilai antara 0% sampai 100%.`;
    }
  }

  const mainTotal = round2(fields.reduce((sum, f) => sum + f.value, 0));
  if (Math.abs(mainTotal - 100) > 0.01) {
    return `Total alokasi SHU sesuai AD/ART harus tepat 100% (saat ini ${mainTotal}%).`;
  }
  if (settings.payout_method !== 'CASH_PAYOUT' && settings.payout_method !== 'CREDIT_SAVINGS') {
    return 'Metode penyaluran SHU anggota tidak valid.';
  }
  return null;
}

function calculateShuAllocation(netShuAmount: number, settings: RatShuSettingsD1) {
  const distributableShu = Math.max(0, toIntRupiah(netShuAmount, 0));
  const reserveFundAmount = toIntRupiah(distributableShu * (settings.reserve_fund_pct / 100), 0);
  const memberBorrowerPool = toIntRupiah(distributableShu * (settings.member_borrower_pct / 100), 0);
  const memberDepositorPool = toIntRupiah(distributableShu * (settings.member_depositor_pct / 100), 0);
  const managementFundAmount = toIntRupiah(distributableShu * (settings.management_fund_pct / 100), 0);
  const employeeFundAmount = toIntRupiah(distributableShu * (settings.employee_fund_pct / 100), 0);
  const socialFundAmount = toIntRupiah(distributableShu * (settings.social_fund_pct / 100), 0);
  const educationFundAmount = Math.max(
    0,
    distributableShu -
      reserveFundAmount -
      memberBorrowerPool -
      memberDepositorPool -
      managementFundAmount -
      employeeFundAmount -
      socialFundAmount
  );

  const memberShuTotal = memberBorrowerPool + memberDepositorPool;
  const otherFundAmount =
    managementFundAmount + employeeFundAmount + socialFundAmount + educationFundAmount;

  return {
    distributableShu,
    reserveFundAmount,
    memberBorrowerPool,
    memberDepositorPool,
    managementFundAmount,
    employeeFundAmount,
    socialFundAmount,
    educationFundAmount,
    otherFundAmount,
    memberShuTotal,
    jasaUsahaPool: memberBorrowerPool,
    jasaModalPool: memberDepositorPool,
  };
}

function mapClosingRecord(row: Record<string, unknown>): FiscalYearClosingRecordD1 {
  const fiscalYear = toIntRupiah(row.fiscal_year, 0);
  return {
    id: String(row.id),
    fiscal_year: fiscalYear,
    closing_date: String(row.closing_date || `${fiscalYear}-12-31`),
    opening_next_year_date: String(row.opening_next_year_date || `${fiscalYear + 1}-01-01`),
    closing_cash_balance: toIntRupiah(row.closing_cash_balance, 0),
    closing_loan_receivable: toIntRupiah(row.closing_loan_receivable, 0),
    closing_store_receivable: toIntRupiah(row.closing_store_receivable, 0),
    closing_member_savings: toIntRupiah(row.closing_member_savings, 0),
    net_shu_amount: toIntRupiah(row.net_shu_amount, 0),
    reserve_fund_amount: toIntRupiah(row.reserve_fund_amount, 0),
    member_shu_total: toIntRupiah(row.member_shu_total, 0),
    other_fund_amount: toIntRupiah(row.other_fund_amount, 0),
    payout_method:
      String(row.payout_method || '').toUpperCase() === 'CREDIT_SAVINGS'
        ? 'CREDIT_SAVINGS'
        : 'CASH_PAYOUT',
    status: 'CLOSED',
    notes: row.notes ? String(row.notes) : null,
    executed_at: String(row.executed_at || ''),
    gross_sales: toIntRupiah(row.gross_sales, 0),
    cogs_amount: toIntRupiah(row.cogs_amount, 0),
    gross_profit_amount: toIntRupiah(row.gross_profit_amount, 0),
    goods_financing_margin: toIntRupiah(row.goods_financing_margin, 0),
    opex_amount: toIntRupiah(row.opex_amount, 0),
    post_shu_cash_balance: toIntRupiah(row.post_shu_cash_balance, 0),
    post_shu_member_savings: toIntRupiah(row.post_shu_member_savings, 0),
    reserve_fund_pct: Number(row.reserve_fund_pct ?? 0),
    member_borrower_pct: Number(row.member_borrower_pct ?? 0),
    member_depositor_pct: Number(row.member_depositor_pct ?? 0),
    management_fund_pct: Number(row.management_fund_pct ?? 0),
    employee_fund_pct: Number(row.employee_fund_pct ?? 0),
    social_fund_pct: Number(row.social_fund_pct ?? 0),
    education_fund_pct: Number(row.education_fund_pct ?? 0),
    member_borrower_amount: toIntRupiah(row.member_borrower_amount, 0),
    member_depositor_amount: toIntRupiah(row.member_depositor_amount, 0),
    management_fund_amount: toIntRupiah(row.management_fund_amount, 0),
    employee_fund_amount: toIntRupiah(row.employee_fund_amount, 0),
    social_fund_amount: toIntRupiah(row.social_fund_amount, 0),
    education_fund_amount: toIntRupiah(row.education_fund_amount, 0),
    member_shu_pct: Number(row.member_shu_pct ?? 0),
    other_fund_pct: Number(row.other_fund_pct ?? 0),
    member_business_pct: Number(row.member_business_pct ?? 0),
    member_capital_pct: Number(row.member_capital_pct ?? 0),
    target_deposit_type_code: row.target_deposit_type_code ? String(row.target_deposit_type_code) : null,
    shu_distribution_basis:
      String(row.shu_distribution_basis || '').toUpperCase() === 'REALIZED_CASH'
        ? 'REALIZED_CASH'
        : 'ACCRUAL',
  };
}

async function computeAnnualShuLiquidityD1(db: D1Database, fiscalYear: number) {
  const yearStartDate = `${fiscalYear}-01-01`;
  const yearEndDate = `${fiscalYear}-12-31`;

  const [salesRes, saleItemsRes, scPayRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, member_id, total_amount, paid_credit, sale_status,
                transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0`
      )
      .all<{
        id: string;
        member_id: string | null;
        total_amount: number;
        paid_credit: number;
        sale_status: string;
        transaction_date: string | null;
        period_year: number | null;
        period_month: number | null;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT si.sale_id, si.qty, si.buy_price AS item_buy_price, p.buy_price AS master_buy_price
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND s.paid_credit > 0`
      )
      .all<{
        sale_id: string;
        qty: number;
        item_buy_price: number;
        master_buy_price: number | null;
      }>(),
    db
      .prepare(
        `SELECT sale_id, member_id, amount, transaction_date, period_year, period_month, payment_date, created_at
         FROM store_credit_payments`
      )
      .all<{
        sale_id: string | null;
        member_id: string | null;
        amount: number;
        transaction_date: string | null;
        period_year: number | null;
        period_month: number | null;
        payment_date: string | null;
        created_at: string;
      }>(),
  ]);

  const creditSales = (salesRes.results ?? []).filter((s) => {
    const effDate = resolveRowEffectiveYmd(s);
    return !effDate || (effDate >= yearStartDate && effDate <= yearEndDate);
  });

  if (creditSales.length === 0) {
    return {
      fiscalYear,
      unpaidStoreCreditBalance: 0,
      deferredStoreCreditMargin: 0,
      activeStoreCreditCount: 0,
      activeDebtorCount: 0,
    };
  }

  const costBySaleId = new Map<string, number>();
  for (const si of saleItemsRes.results ?? []) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const unitBuy =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    costBySaleId.set(si.sale_id, (costBySaleId.get(si.sale_id) || 0) + qty * unitBuy);
  }

  const creditSaleIds = new Set(creditSales.map((s) => s.id));
  const paidBySaleId = new Map<string, number>();
  const unlinkedPaidByMember = new Map<string, number>();

  for (const p of scPayRes.results ?? []) {
    const pDate = resolveRowEffectiveYmd(p, 'payment_date');
    if (pDate && pDate > yearEndDate) continue;
    const amt = Math.max(0, toIntRupiah(p.amount, 0));
    if (amt <= 0) continue;
    if (p.sale_id && creditSaleIds.has(p.sale_id)) {
      paidBySaleId.set(p.sale_id, (paidBySaleId.get(p.sale_id) || 0) + amt);
    } else if (!p.sale_id && p.member_id) {
      unlinkedPaidByMember.set(p.member_id, (unlinkedPaidByMember.get(p.member_id) || 0) + amt);
    }
  }

  const sortedSales = [...creditSales].sort((a, b) => {
    const da = resolveRowEffectiveYmd(a) || a.created_at;
    const dbStr = resolveRowEffectiveYmd(b) || b.created_at;
    return da.localeCompare(dbStr);
  });

  let unpaidStoreCreditBalance = 0;
  let deferredStoreCreditMargin = 0;
  let activeStoreCreditCount = 0;
  const activeDebtorIds = new Set<string>();

  for (const s of sortedSales) {
    const paidCredit = Math.max(0, toIntRupiah(s.paid_credit, 0));
    const totalAmount = Math.max(paidCredit, toIntRupiah(s.total_amount, 0));
    let appliedPaid = paidBySaleId.get(s.id) || 0;
    const remAfterDirect = Math.max(0, paidCredit - appliedPaid);
    if (remAfterDirect > 0 && s.member_id) {
      const pool = unlinkedPaidByMember.get(s.member_id) || 0;
      if (pool > 0) {
        const take = Math.min(remAfterDirect, pool);
        appliedPaid += take;
        unlinkedPaidByMember.set(s.member_id, pool - take);
      }
    }
    const unpaidBalance = Math.max(0, Math.min(paidCredit, paidCredit - appliedPaid));
    if (unpaidBalance <= 0) continue;

    unpaidStoreCreditBalance += unpaidBalance;
    activeStoreCreditCount += 1;
    if (s.member_id) activeDebtorIds.add(s.member_id);

    const totalCost = costBySaleId.get(s.id) || 0;
    const grossMargin = Math.max(0, totalAmount - totalCost);
    const unpaidRatio = totalAmount > 0 ? Math.min(1, unpaidBalance / totalAmount) : 0;
    deferredStoreCreditMargin += Math.round(grossMargin * unpaidRatio);
  }

  return {
    fiscalYear,
    unpaidStoreCreditBalance,
    deferredStoreCreditMargin,
    activeStoreCreditCount,
    activeDebtorCount: activeDebtorIds.size,
  };
}

export async function computeYearEndPreviewD1(
  db: D1Database,
  fiscalYear: number,
  overrides?: Partial<RatShuSettingsD1>
): Promise<YearEndClosingPreviewD1> {
  const existingClosingRow = await db
    .prepare("SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1")
    .bind(fiscalYear)
    .first<Record<string, unknown>>();

  if (existingClosingRow) {
    const closing = mapClosingRecord(existingClosingRow);
    const distRes = await db
      .prepare(
        `SELECT smd.*, a.nrp, a.nama, a.satker, a.nomor_referensi, a.tanggal_lahir
         FROM shu_member_distributions smd
         LEFT JOIN anggota a ON a.id = smd.member_id
         WHERE smd.closing_id = ?`
      )
      .bind(closing.id)
      .all<Record<string, unknown>>();

    const memberRows: MemberShuPreviewRowD1[] = (distRes.results ?? [])
      .map((d) => ({
        memberId: String(d.member_id),
        nrp: String(d.nrp || ''),
        nama: String(d.nama || 'Anggota'),
        nomor_referensi: d.nomor_referensi ? String(d.nomor_referensi) : null,
        satker: d.satker ? String(d.satker) : null,
        tanggal_lahir: d.tanggal_lahir ? String(d.tanggal_lahir) : null,
        totalSavingsContribution: toIntRupiah(d.total_savings_contribution, 0),
        totalTransactionContribution: toIntRupiah(d.total_transaction_contribution, 0),
        jasaModalAmount: toIntRupiah(d.jasa_modal_amount, 0),
        jasaUsahaAmount: toIntRupiah(d.jasa_usaha_amount, 0),
        totalShuReceived: toIntRupiah(d.total_shu_received, 0),
        payoutStatus: String(d.payout_status || 'PAID'),
      }))
      .sort((a, b) =>
        b.totalShuReceived !== a.totalShuReceived
          ? b.totalShuReceived - a.totalShuReceived
          : a.nama.localeCompare(b.nama, 'id')
      );

    const totalAllMembersSavings = memberRows.reduce((s, r) => s + r.totalSavingsContribution, 0);
    const totalAllMembersTransactions = memberRows.reduce(
      (s, r) => s + r.totalTransactionContribution,
      0
    );
    const totalDistributedToMembers = memberRows.reduce((s, r) => s + r.totalShuReceived, 0);
    const jasaModalPool = memberRows.reduce((s, r) => s + r.jasaModalAmount, 0);
    const jasaUsahaPool = memberRows.reduce((s, r) => s + r.jasaUsahaAmount, 0);

    const liquidity = await computeAnnualShuLiquidityD1(db, fiscalYear);
    const closedAlloc = calculateShuAllocation(
      closing.net_shu_amount,
      normalizeRatSettings(
        {
          reserve_fund_pct: closing.reserve_fund_pct || 20,
          member_borrower_pct: closing.member_borrower_pct || 30,
          member_depositor_pct: closing.member_depositor_pct || 25,
          management_fund_pct: closing.management_fund_pct || 10,
          employee_fund_pct: closing.employee_fund_pct || 5,
          social_fund_pct: closing.social_fund_pct || 5,
          education_fund_pct: closing.education_fund_pct || 5,
        },
        fiscalYear
      )
    );

    const opnameNetImpact =
      closing.net_shu_amount -
      (closing.gross_profit_amount + closing.goods_financing_margin - closing.opex_amount);

    return {
      fiscalYear: closing.fiscal_year,
      closingDate: closing.closing_date,
      openingNextYearDate: closing.opening_next_year_date,
      isClosed: true,
      closingRecord: closing,
      closingCashBalance: closing.closing_cash_balance,
      postShuCashBalance: closing.post_shu_cash_balance,
      closingLoanReceivable: closing.closing_loan_receivable,
      closingStoreReceivable: closing.closing_store_receivable,
      closingMemberSavings: closing.closing_member_savings,
      postShuMemberSavings: closing.post_shu_member_savings,
      grossSales: closing.gross_sales,
      cogs: closing.cogs_amount,
      grossProfit: closing.gross_profit_amount,
      goodsFinancingMargin: closing.goods_financing_margin,
      opnameNetImpact,
      opex: closing.opex_amount,
      netShuAmount: closing.net_shu_amount,
      reserveFundAmount: closing.reserve_fund_amount,
      memberBorrowerPool: closing.member_borrower_amount || jasaUsahaPool || closedAlloc.memberBorrowerPool,
      memberDepositorPool: closing.member_depositor_amount || jasaModalPool || closedAlloc.memberDepositorPool,
      managementFundAmount: closing.management_fund_amount || closedAlloc.managementFundAmount,
      employeeFundAmount: closing.employee_fund_amount || closedAlloc.employeeFundAmount,
      socialFundAmount: closing.social_fund_amount || closedAlloc.socialFundAmount,
      educationFundAmount: closing.education_fund_amount || closedAlloc.educationFundAmount,
      otherFundAmount: closing.other_fund_amount,
      memberShuTotal: closing.member_shu_total,
      jasaUsahaPool,
      jasaModalPool,
      totalDistributedToMembers,
      totalAllMembersSavings,
      totalAllMembersTransactions,
      memberRows,
      unpaidStoreCreditBalance: liquidity.unpaidStoreCreditBalance,
      deferredStoreCreditMargin: liquidity.deferredStoreCreditMargin,
      activeStoreCreditCount: liquidity.activeStoreCreditCount,
      activeDebtorCount: liquidity.activeDebtorCount,
      realizedCashShu: Math.max(0, closing.net_shu_amount - liquidity.deferredStoreCreditMargin),
      shuDistributionBasis: closing.shu_distribution_basis,
      distributableShuBase: closing.net_shu_amount,
      memberSnapshotSource: { source: 'live_recalculation' },
    };
  }

  const storedSettingsRow = await db
    .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
    .bind(fiscalYear)
    .first<Record<string, unknown>>();

  const baseSettings = storedSettingsRow
    ? normalizeRatSettings(storedSettingsRow as Partial<RatShuSettingsD1>, fiscalYear)
    : createDefaultRatSettings(fiscalYear);
  const settings = overrides
    ? normalizeRatSettings({ ...baseSettings, ...overrides }, fiscalYear)
    : baseSettings;

  const yearStartDate = `${fiscalYear}-01-01`;
  const yearEndDate = `${fiscalYear}-12-31`;

  const [
    cfRes,
    salesRes,
    saleItemsRes,
    loansRes,
    repaymentsRes,
    schedulesRes,
    scPayRes,
    anggotaRes,
    memberDepositsRes,
    depositTxRes,
    opnameRes,
    refClosingRow,
    liquidity,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT id, direction, amount, category, reference_id, description,
                COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
                created_at
         FROM cash_flow
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?
         ORDER BY eff_date ASC, created_at ASC`
      )
      .bind(yearEndDate)
      .all<{
        id: string;
        direction: string;
        amount: number;
        category: string;
        reference_id: string | null;
        description: string | null;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, total_amount, paid_cash, paid_credit, sale_status,
                transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(yearEndDate)
      .all<{
        id: string;
        member_id: string | null;
        total_amount: number;
        paid_cash: number;
        paid_credit: number;
        sale_status: string;
        transaction_date: string | null;
        period_year: number | null;
        period_month: number | null;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT si.sale_id, si.qty, si.buy_price AS item_buy_price, p.buy_price AS master_buy_price
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?`
      )
      .bind(yearStartDate, yearEndDate)
      .all<{
        sale_id: string;
        qty: number;
        item_buy_price: number;
        master_buy_price: number | null;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, amount, principal_amount, sisa_pinjaman, status,
                transaction_date, disbursed_at, start_date, created_at, cost_price, markup_amount
         FROM loans`
      )
      .all<{
        id: string;
        member_id: string;
        amount: number;
        principal_amount: number;
        sisa_pinjaman: number;
        status: string;
        transaction_date: string | null;
        disbursed_at: string | null;
        start_date: string | null;
        created_at: string;
        cost_price: number;
        markup_amount: number;
      }>(),
    db
      .prepare(
        `SELECT id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
                period_year, period_month, transaction_date, payment_date,
                payment_method, receipt_number, notes, created_at
         FROM loan_repayments`
      )
      .all<{
        id: string;
        loan_id: string;
        schedule_id: string | null;
        amount_paid: number;
        principal_portion: number;
        margin_portion: number;
        period_year: number | null;
        period_month: number | null;
        transaction_date: string | null;
        payment_date: string | null;
        payment_method: string | null;
        receipt_number: string | null;
        notes: string | null;
        created_at: string;
      }>(),
    db
      .prepare('SELECT id, target_amount, principal_portion, margin_portion FROM loan_schedules')
      .all<{
        id: string;
        target_amount: number;
        principal_portion: number;
        margin_portion: number;
      }>(),
    db
      .prepare(
        `SELECT scp.id, scp.sale_id, scp.member_id, scp.amount, scp.transaction_date,
                scp.period_year, scp.period_month, scp.payment_date, scp.created_at,
                s.member_id AS sale_member_id
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id`
      )
      .all<{
        id: string;
        sale_id: string | null;
        member_id: string | null;
        amount: number;
        transaction_date: string | null;
        period_year: number | null;
        period_month: number | null;
        payment_date: string | null;
        created_at: string;
        sale_member_id: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, nrp, nama, tanggal_lahir, nomor_referensi, satker, status, membership_status
         FROM anggota`
      )
      .all<{
        id: string;
        nrp: string;
        nama: string;
        tanggal_lahir: string | null;
        nomor_referensi: string | null;
        satker: string | null;
        status: string;
        membership_status: string;
      }>(),
    db.prepare('SELECT id, member_id, deposit_type_id, balance FROM member_deposits').all<{
      id: string;
      member_id: string;
      deposit_type_id: string;
      balance: number;
    }>(),
    db
      .prepare(
        `SELECT id, member_deposit_id, transaction_type, amount, for_year, transaction_date, created_at
         FROM deposit_transactions`
      )
      .all<{
        id: string;
        member_deposit_id: string;
        transaction_type: string;
        amount: number;
        for_year: number | null;
        transaction_date: string | null;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT qty_in, qty_out, unit_cost
         FROM stock_opname_adjustments
         WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`
      )
      .bind(yearStartDate, yearEndDate)
      .all<{ qty_in: number; qty_out: number; unit_cost: number }>(),
    db
      .prepare(
        `SELECT period_month, cutoff_date
         FROM monthly_closings
         WHERE fiscal_year = ?
         ORDER BY CASE WHEN period_month = 12 THEN 0 ELSE 1 END ASC, period_month DESC
         LIMIT 1`
      )
      .bind(fiscalYear)
      .first<{ period_month: number; cutoff_date: string }>(),
    computeAnnualShuLiquidityD1(db, fiscalYear),
  ]);

  // 1. Kas brankas s/d 31 Des {fiscalYear}
  const dedupedCf = deduplicateClearanceRows(cfRes.results ?? []);
  let closingCashBalance = 0;
  let opex = 0;
  const posCfRefs = new Set<string>();
  let hasPosCfWithoutRef = false;

  for (const r of dedupedCf) {
    const amt = Math.max(0, toIntRupiah(r.amount, 0));
    const isOut = String(r.direction || '').toLowerCase() === 'out';
    closingCashBalance += isOut ? -amt : amt;

    if (isPosCashSaleCategory(r.category)) {
      if (r.reference_id) posCfRefs.add(r.reference_id);
      else hasPosCfWithoutRef = true;
    }

    if (isOut && String(r.category || '').trim().toLowerCase() === 'beban_operasional') {
      const d = extractIsoYmd(r.eff_date) || extractIsoYmd(r.created_at);
      if (!d || (d >= yearStartDate && d <= yearEndDate)) {
        opex += amt;
      }
    }
  }

  const completedSalesUpToEnd = salesRes.results ?? [];
  if (!hasPosCfWithoutRef) {
    for (const s of completedSalesUpToEnd) {
      const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
      if (cash > 0 && !posCfRefs.has(s.id)) closingCashBalance += cash;
    }
  }

  // 2. Pinjaman & Margin Pembiayaan Barang
  const loanMap = new Map<string, (NonNullable<typeof loansRes.results>)[number]>();
  for (const l of loansRes.results ?? []) loanMap.set(l.id, l);

  const scheduleLookup = new Map<string, (NonNullable<typeof schedulesRes.results>)[number]>();
  for (const s of schedulesRes.results ?? []) scheduleLookup.set(s.id, s);

  const repaysByLoan = new Map<string, NonNullable<typeof repaymentsRes.results>>();
  for (const r of repaymentsRes.results ?? []) {
    const bucket = repaysByLoan.get(r.loan_id) ?? [];
    bucket.push(r);
    repaysByLoan.set(r.loan_id, bucket);
  }
  const cleanedRepayments: NonNullable<typeof repaymentsRes.results> = [];
  for (const bucket of repaysByLoan.values()) {
    cleanedRepayments.push(...filterRedundantLegacyRepayments(bucket));
  }

  const repaidUpToEndByLoan = new Map<string, number>();
  const repaidAfterEndByLoan = new Map<string, number>();
  const repaymentsInYear: NonNullable<typeof repaymentsRes.results> = [];

  for (const r of cleanedRepayments) {
    const method = String(r.payment_method || '').toUpperCase();
    if (method === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(method)) continue;
    const amt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (amt <= 0) continue;

    const pDate = resolveRowEffectiveYmd(r, 'payment_date');
    if (pDate && pDate > yearEndDate) {
      repaidAfterEndByLoan.set(r.loan_id, (repaidAfterEndByLoan.get(r.loan_id) || 0) + amt);
    } else {
      repaidUpToEndByLoan.set(r.loan_id, (repaidUpToEndByLoan.get(r.loan_id) || 0) + amt);
      if (!pDate || (pDate >= yearStartDate && pDate <= yearEndDate)) {
        repaymentsInYear.push(r);
      }
    }
  }

  let closingLoanReceivable = 0;
  for (const loan of loansRes.results ?? []) {
    const st = String(loan.status || '').toLowerCase();
    if (!['active', 'approved', 'berjalan', 'disbursed'].includes(st)) continue;
    const eff =
      extractIsoYmd(loan.transaction_date) ||
      extractIsoYmd(loan.disbursed_at) ||
      extractIsoYmd(loan.start_date) ||
      extractIsoYmd(loan.created_at);
    if (eff && eff > yearEndDate) continue;

    const principal = Math.max(
      0,
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0)
    );
    const currentRem = Math.max(0, toIntRupiah(loan.sisa_pinjaman, 0));
    const paidAfter = repaidAfterEndByLoan.get(loan.id) || 0;
    closingLoanReceivable += Math.min(principal || currentRem + paidAfter, currentRem + paidAfter);
  }

  let goodsFinancingMargin = 0;
  const memberMarginMap = new Map<string, number>();
  const memberLoanRepaymentMap = new Map<string, number>();
  let totalLoanRepaymentsInYear = 0;

  for (const r of repaymentsInYear) {
    const loan = loanMap.get(r.loan_id);
    const sched = r.schedule_id ? scheduleLookup.get(r.schedule_id) : undefined;
    const paidAmt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    const explicitMargin = Math.max(0, toIntRupiah(r.margin_portion, 0));

    if (paidAmt > 0 && loan?.member_id) {
      memberLoanRepaymentMap.set(loan.member_id, (memberLoanRepaymentMap.get(loan.member_id) || 0) + paidAmt);
      totalLoanRepaymentsInYear += paidAmt;
    }

    let marginPortion = 0;
    if (explicitMargin > 0) {
      marginPortion = explicitMargin;
    } else {
      marginPortion = calculateRepaymentPortions({
        amountPaid: paidAmt,
        targetAmount: toIntRupiah(sched?.target_amount, paidAmt),
        scheduleMarginPortion: sched?.margin_portion,
        loanCostPrice: loan?.cost_price,
        loanMarkupAmount: loan?.markup_amount,
        loanTotalAmount:
          toIntRupiah(loan?.principal_amount, 0) > 0
            ? toIntRupiah(loan?.principal_amount, 0)
            : toIntRupiah(loan?.amount, 0),
      }).marginPortion;
    }

    if (marginPortion > 0) {
      goodsFinancingMargin += marginPortion;
      if (loan?.member_id) {
        memberMarginMap.set(loan.member_id, (memberMarginMap.get(loan.member_id) || 0) + marginPortion);
      }
    }
  }

  // 3. Bon toko s/d 31 Des {fiscalYear}
  const creditByMember = new Map<string, number>();
  for (const s of completedSalesUpToEnd) {
    const credit = Math.max(0, toIntRupiah(s.paid_credit, 0));
    if (credit <= 0) continue;
    const key = s.member_id || `sale:${s.id}`;
    creditByMember.set(key, (creditByMember.get(key) || 0) + credit);
  }
  const paidScByMember = new Map<string, number>();
  let unlinkedScPaid = 0;
  for (const p of scPayRes.results ?? []) {
    const pDate = resolveRowEffectiveYmd(p, 'payment_date');
    if (pDate && pDate > yearEndDate) continue;
    const amt = Math.max(0, toIntRupiah(p.amount, 0));
    if (amt <= 0) continue;
    const key = p.member_id || p.sale_member_id || (p.sale_id ? `sale:${p.sale_id}` : '');
    if (key) paidScByMember.set(key, (paidScByMember.get(key) || 0) + amt);
    else unlinkedScPaid += amt;
  }
  let closingStoreReceivable = 0;
  for (const [key, credit] of creditByMember.entries()) {
    closingStoreReceivable += Math.max(0, credit - (paidScByMember.get(key) || 0));
  }
  closingStoreReceivable = Math.max(0, closingStoreReceivable - unlinkedScPaid);

  // 4. Simpanan Anggota Aktif s/d 31 Des {fiscalYear}
  const activeMembers = (anggotaRes.results ?? []).filter(
    (m) =>
      String(m.status || 'aktif').toLowerCase() === 'aktif' &&
      String(m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'
  );
  const activeMemberIds = new Set(activeMembers.map((m) => m.id));
  const anggotaMap = new Map((anggotaRes.results ?? []).map((m) => [m.id, m]));

  const mdHasAnyTx = new Set<string>();
  const mdNetById = new Map<string, number>();
  for (const tx of depositTxRes.results ?? []) {
    if (!tx.member_deposit_id) continue;
    mdHasAnyTx.add(tx.member_deposit_id);
    const txDate = extractIsoYmd(tx.transaction_date) || extractIsoYmd(tx.created_at);
    if (txDate && txDate > yearEndDate) continue;
    if (!txDate && tx.for_year !== null && Number(tx.for_year) > fiscalYear) continue;
    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    const txType = String(tx.transaction_type || 'deposit').toLowerCase();
    const signed = txType === 'withdrawal' || txType === 'termination' ? -amt : amt;
    mdNetById.set(tx.member_deposit_id, (mdNetById.get(tx.member_deposit_id) || 0) + signed);
  }

  const memberSavingsMap = new Map<string, number>();
  for (const md of memberDepositsRes.results ?? []) {
    if (!activeMemberIds.has(md.member_id)) continue;
    const rawBal = mdHasAnyTx.has(md.id) ? mdNetById.get(md.id) || 0 : Math.max(0, toIntRupiah(md.balance, 0));
    memberSavingsMap.set(md.member_id, (memberSavingsMap.get(md.member_id) || 0) + Math.max(0, rawBal));
  }
  let closingMemberSavings = 0;
  for (const v of memberSavingsMap.values()) closingMemberSavings += v;

  // 5. Omzet POS, HPP, Opname, Net SHU Tahun Buku
  const salesInYear = completedSalesUpToEnd.filter((s) => {
    const d = resolveRowEffectiveYmd(s);
    return !d || (d >= yearStartDate && d <= yearEndDate);
  });
  const grossSales = salesInYear.reduce((s, r) => s + toIntRupiah(r.total_amount, 0), 0);
  const memberPosSalesMap = new Map<string, number>();
  for (const s of salesInYear) {
    if (s.member_id) {
      memberPosSalesMap.set(
        s.member_id,
        (memberPosSalesMap.get(s.member_id) || 0) + Math.max(0, toIntRupiah(s.total_amount, 0))
      );
    }
  }

  let cogs = 0;
  for (const si of saleItemsRes.results ?? []) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const unitBuy =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    cogs += qty * unitBuy;
  }

  let opnameNetImpact = 0;
  for (const adj of opnameRes.results ?? []) {
    opnameNetImpact +=
      (toIntRupiah(adj.qty_in, 0) - toIntRupiah(adj.qty_out, 0)) * toIntRupiah(adj.unit_cost, 0);
  }

  const grossProfit = grossSales - cogs;
  const netShuAmount = grossProfit + goodsFinancingMargin + opnameNetImpact - opex;
  const realizedCashShu = Math.max(0, netShuAmount - liquidity.deferredStoreCreditMargin);
  const basis: ShuDistributionBasis = settings.shu_distribution_basis;
  const distributableShuBase = basis === 'REALIZED_CASH' ? realizedCashShu : netShuAmount;

  // 6. Kontribusi per anggota (prioritas snapshot monthly_member_summaries)
  let memberSnapshotSource: YearEndClosingPreviewD1['memberSnapshotSource'] = {
    source: 'live_recalculation',
  };
  let memberInputs: Array<{
    memberId: string;
    nrp: string;
    nama: string;
    nomor_referensi: string | null;
    satker: string | null;
    tanggal_lahir: string | null;
    totalSavingsContribution: number;
    totalTransactionContribution: number;
  }> = [];

  if (refClosingRow) {
    const mmsRes = await db
      .prepare(
        `SELECT mms.*, a.nrp AS a_nrp, a.nama AS a_nama, a.nomor_referensi, a.satker, a.tanggal_lahir
         FROM monthly_member_summaries mms
         LEFT JOIN anggota a ON a.id = mms.member_id
         WHERE mms.fiscal_year = ? AND mms.period_month = ?`
      )
      .bind(fiscalYear, refClosingRow.period_month)
      .all<Record<string, unknown>>();

    const activeSnapshots = (mmsRes.results ?? []).filter(
      (r) =>
        String(r.member_status || '').toUpperCase() === 'ACTIVE' &&
        (activeMemberIds.size === 0 || activeMemberIds.has(String(r.member_id)))
    );

    if (activeSnapshots.length > 0) {
      memberInputs = activeSnapshots.map((r) => {
        const mId = String(r.member_id);
        const meta = anggotaMap.get(mId);
        return {
          memberId: mId,
          nrp: String(r.member_nrp || r.a_nrp || meta?.nrp || ''),
          nama: String(r.member_name || r.a_nama || meta?.nama || ''),
          nomor_referensi: (r.nomor_referensi ?? meta?.nomor_referensi ?? null) as string | null,
          satker: (r.satker ?? meta?.satker ?? null) as string | null,
          tanggal_lahir: (r.tanggal_lahir ?? meta?.tanggal_lahir ?? null) as string | null,
          totalSavingsContribution: Math.max(0, toIntRupiah(r.closing_savings_total, 0)),
          totalTransactionContribution: Math.max(
            0,
            toIntRupiah(r.ytd_shopping, 0) + toIntRupiah(r.ytd_loan_margin, 0)
          ),
        };
      });
      memberSnapshotSource = {
        source: 'monthly_member_summaries',
        fiscalYear,
        periodMonth: toIntRupiah(refClosingRow.period_month, 12),
        cutoffDate: String(refClosingRow.cutoff_date || ''),
      };
    }
  }

  if (memberInputs.length === 0) {
    memberInputs = activeMembers.map((m) => {
      const borrowerContribution =
        totalLoanRepaymentsInYear > 0
          ? memberLoanRepaymentMap.get(m.id) || 0
          : (memberPosSalesMap.get(m.id) || 0) + (memberMarginMap.get(m.id) || 0);
      return {
        memberId: m.id,
        nrp: m.nrp,
        nama: m.nama,
        nomor_referensi: m.nomor_referensi ?? null,
        satker: m.satker ?? null,
        tanggal_lahir: m.tanggal_lahir ?? null,
        totalSavingsContribution: memberSavingsMap.get(m.id) || 0,
        totalTransactionContribution: borrowerContribution,
      };
    });
  }

  const allocation = calculateShuAllocation(distributableShuBase, settings);
  const totalAllMembersSavings = memberInputs.reduce((s, m) => s + m.totalSavingsContribution, 0);
  const totalAllMembersTransactions = memberInputs.reduce(
    (s, m) => s + m.totalTransactionContribution,
    0
  );

  const memberRows: MemberShuPreviewRowD1[] = memberInputs
    .map((m) => {
      const jasaModalAmount =
        totalAllMembersSavings > 0
          ? Math.round((m.totalSavingsContribution / totalAllMembersSavings) * allocation.jasaModalPool)
          : 0;
      const jasaUsahaAmount =
        totalAllMembersTransactions > 0
          ? Math.round(
              (m.totalTransactionContribution / totalAllMembersTransactions) * allocation.jasaUsahaPool
            )
          : 0;
      return {
        ...m,
        jasaModalAmount,
        jasaUsahaAmount,
        totalShuReceived: jasaModalAmount + jasaUsahaAmount,
      };
    })
    .sort((a, b) =>
      b.totalShuReceived !== a.totalShuReceived
        ? b.totalShuReceived - a.totalShuReceived
        : a.nama.localeCompare(b.nama, 'id')
    );

  const totalDistributedToMembers = memberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const postShuCashBalance =
    settings.payout_method === 'CASH_PAYOUT'
      ? closingCashBalance - allocation.memberShuTotal
      : closingCashBalance;
  const postShuMemberSavings =
    settings.payout_method === 'CREDIT_SAVINGS'
      ? closingMemberSavings + totalDistributedToMembers
      : closingMemberSavings;

  return {
    fiscalYear,
    closingDate: yearEndDate,
    openingNextYearDate: `${fiscalYear + 1}-01-01`,
    isClosed: false,
    closingRecord: null,
    closingCashBalance,
    postShuCashBalance,
    closingLoanReceivable,
    closingStoreReceivable,
    closingMemberSavings,
    postShuMemberSavings,
    grossSales,
    cogs,
    grossProfit,
    goodsFinancingMargin,
    opnameNetImpact,
    opex,
    netShuAmount,
    reserveFundAmount: allocation.reserveFundAmount,
    memberBorrowerPool: allocation.memberBorrowerPool,
    memberDepositorPool: allocation.memberDepositorPool,
    managementFundAmount: allocation.managementFundAmount,
    employeeFundAmount: allocation.employeeFundAmount,
    socialFundAmount: allocation.socialFundAmount,
    educationFundAmount: allocation.educationFundAmount,
    otherFundAmount: allocation.otherFundAmount,
    memberShuTotal: allocation.memberShuTotal,
    jasaUsahaPool: allocation.jasaUsahaPool,
    jasaModalPool: allocation.jasaModalPool,
    totalDistributedToMembers,
    totalAllMembersSavings,
    totalAllMembersTransactions,
    memberRows,
    unpaidStoreCreditBalance: liquidity.unpaidStoreCreditBalance,
    deferredStoreCreditMargin: liquidity.deferredStoreCreditMargin,
    activeStoreCreditCount: liquidity.activeStoreCreditCount,
    activeDebtorCount: liquidity.activeDebtorCount,
    realizedCashShu,
    shuDistributionBasis: basis,
    distributableShuBase: allocation.distributableShu,
    memberSnapshotSource,
  };
}

async function upsertRatSettingsD1(db: D1Database, settings: RatShuSettingsD1): Promise<RatShuSettingsD1> {
  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO rat_shu_settings (
         id, fiscal_year, reserve_fund_pct, member_shu_pct, other_fund_pct,
         member_business_pct, member_capital_pct, payout_method, target_deposit_type_code,
         member_borrower_pct, member_depositor_pct, management_fund_pct,
         employee_fund_pct, social_fund_pct, education_fund_pct,
         shu_distribution_basis, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (fiscal_year) DO UPDATE SET
         reserve_fund_pct = excluded.reserve_fund_pct,
         member_shu_pct = excluded.member_shu_pct,
         other_fund_pct = excluded.other_fund_pct,
         member_business_pct = excluded.member_business_pct,
         member_capital_pct = excluded.member_capital_pct,
         payout_method = excluded.payout_method,
         target_deposit_type_code = excluded.target_deposit_type_code,
         member_borrower_pct = excluded.member_borrower_pct,
         member_depositor_pct = excluded.member_depositor_pct,
         management_fund_pct = excluded.management_fund_pct,
         employee_fund_pct = excluded.employee_fund_pct,
         social_fund_pct = excluded.social_fund_pct,
         education_fund_pct = excluded.education_fund_pct,
         shu_distribution_basis = excluded.shu_distribution_basis,
         updated_at = excluded.updated_at`
    )
    .bind(
      id,
      settings.fiscal_year,
      settings.reserve_fund_pct,
      settings.member_shu_pct,
      settings.other_fund_pct,
      settings.member_business_pct,
      settings.member_capital_pct,
      settings.payout_method,
      settings.target_deposit_type_code,
      settings.member_borrower_pct,
      settings.member_depositor_pct,
      settings.management_fund_pct,
      settings.employee_fund_pct,
      settings.social_fund_pct,
      settings.education_fund_pct,
      settings.shu_distribution_basis,
      nowIso
    )
    .run();

  const row = await db
    .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
    .bind(settings.fiscal_year)
    .first<Record<string, unknown>>();
  return row ? normalizeRatSettings(row as Partial<RatShuSettingsD1>, settings.fiscal_year) : settings;
}

async function resolveTargetDepositTypeD1(
  db: D1Database,
  targetCode: string
): Promise<{ id: string; code: string; name: string }> {
  const res = await db
    .prepare('SELECT id, code, name, can_be_withdrawn, is_active FROM deposit_types')
    .all<{
      id: string;
      code: string;
      name: string;
      can_be_withdrawn: number;
      is_active: number;
    }>();

  const normalizedTarget = normalizeDepositTypeCode(targetCode || DEFAULT_DEPOSIT_CODE);
  const activeTypes = (res.results ?? []).filter((dt) => Number(dt.is_active) !== 0);

  const exactMatch = activeTypes.find(
    (dt) =>
      normalizeDepositTypeCode(dt.code || dt.name) === normalizedTarget ||
      String(dt.code || '').toUpperCase() === String(targetCode || '').toUpperCase()
  );
  if (exactMatch) {
    return { id: exactMatch.id, code: exactMatch.code || normalizedTarget, name: exactMatch.name || normalizedTarget };
  }

  const withdrawable = activeTypes.find((dt) => Number(dt.can_be_withdrawn) === 1);
  if (withdrawable) {
    return { id: withdrawable.id, code: withdrawable.code || DEFAULT_DEPOSIT_CODE, name: withdrawable.name };
  }

  throw new YearEndHttpError(
    400,
    `Jenis simpanan tujuan "${targetCode || DEFAULT_DEPOSIT_CODE}" tidak ditemukan pada master deposit_types.`
  );
}

async function getActiveStoreCreditByMemberD1(
  db: D1Database,
  asOfDate: string
): Promise<Record<string, number>> {
  const [salesRes, payRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, member_id, paid_credit
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(asOfDate)
      .all<{ id: string; member_id: string | null; paid_credit: number }>(),
    db
      .prepare(
        `SELECT scp.sale_id, scp.member_id, scp.amount, s.member_id AS sale_member_id
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE COALESCE(NULLIF(scp.transaction_date, ''), NULLIF(scp.payment_date, ''), substr(scp.created_at, 1, 10)) <= ?`
      )
      .bind(asOfDate)
      .all<{ sale_id: string | null; member_id: string | null; amount: number; sale_member_id: string | null }>(),
  ]);

  const byMember = new Map<string, number>();
  for (const s of salesRes.results ?? []) {
    if (!s.member_id) continue;
    byMember.set(s.member_id, (byMember.get(s.member_id) || 0) + Math.max(0, toIntRupiah(s.paid_credit, 0)));
  }
  for (const p of payRes.results ?? []) {
    const mId = p.member_id || p.sale_member_id;
    if (!mId) continue;
    byMember.set(mId, (byMember.get(mId) || 0) - Math.max(0, toIntRupiah(p.amount, 0)));
  }

  const out: Record<string, number> = {};
  for (const [mId, rem] of byMember.entries()) {
    if (rem > 0) out[mId] = rem;
  }
  return out;
}

export async function executeYearEndClosingD1(
  db: D1Database,
  user: AuthUser,
  body: Record<string, unknown>
) {
  const fiscalYear = Math.trunc(Number(body.fiscalYear ?? body.year));
  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    throw new YearEndHttpError(400, 'fiscalYear tidak valid (wajib 2000-2100).');
  }

  const settingsInput =
    body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
      ? (body.settings as Partial<RatShuSettingsD1>)
      : (body as Partial<RatShuSettingsD1>);
  const settings = normalizeRatSettings(settingsInput, fiscalYear);
  const validationErr = validateRatSettings(settings);
  if (validationErr) {
    throw new YearEndHttpError(400, validationErr);
  }

  const existingClosed = await db
    .prepare("SELECT id FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1")
    .bind(fiscalYear)
    .first<{ id: string }>();
  if (existingClosed) {
    throw new YearEndHttpError(
      409,
      `Tahun buku ${fiscalYear} sudah berstatus CLOSED (terkunci) dan tidak dapat dieksekusi ulang.`
    );
  }

  const savedSettings = await upsertRatSettingsD1(db, settings);
  const preview = await computeYearEndPreviewD1(db, fiscalYear, savedSettings);
  if (preview.isClosed) {
    throw new YearEndHttpError(
      409,
      `Tahun buku ${fiscalYear} sudah berstatus CLOSED (terkunci) dan tidak dapat dieksekusi ulang.`
    );
  }

  const optionsObj =
    body.options && typeof body.options === 'object' && !Array.isArray(body.options)
      ? (body.options as Record<string, unknown>)
      : {};
  const isOffsetEnabled = Boolean(
    optionsObj.offsetUnpaidStoreCredit ?? body.offsetUnpaidStoreCredit
  );

  let effectiveMemberRows = preview.memberRows;
  let totalBonOffset = 0;
  let netCashShuOut = preview.memberShuTotal;
  let totalNetMemberPayable = preview.totalDistributedToMembers;
  let effectivePostShuCashBalance = preview.postShuCashBalance;
  let effectivePostShuMemberSavings = preview.postShuMemberSavings;
  let effectivePostStoreReceivable = preview.closingStoreReceivable;

  if (isOffsetEnabled) {
    const providedMap =
      optionsObj.activeStoreCreditByMember && typeof optionsObj.activeStoreCreditByMember === 'object'
        ? (optionsObj.activeStoreCreditByMember as Record<string, number>)
        : null;
    const bonMap = providedMap ?? (await getActiveStoreCreditByMemberD1(db, preview.closingDate));

    effectiveMemberRows = preview.memberRows.map((row) => {
      const remainingStoreCredit = Math.max(0, toIntRupiah(bonMap[row.memberId], 0));
      const grossShu = Math.max(0, toIntRupiah(row.totalShuReceived, 0));
      const bonDeduction = Math.min(grossShu, remainingStoreCredit);
      const netShuPayable = Math.max(0, grossShu - bonDeduction);
      return {
        ...row,
        remainingStoreCredit,
        bonDeduction,
        netShuPayable,
        remainingBonAfterShu: Math.max(0, remainingStoreCredit - bonDeduction),
      };
    });

    totalBonOffset = effectiveMemberRows.reduce((s, r) => s + toIntRupiah(r.bonDeduction, 0), 0);
    totalNetMemberPayable = effectiveMemberRows.reduce(
      (s, r) => s + toIntRupiah(r.netShuPayable ?? r.totalShuReceived, 0),
      0
    );
    netCashShuOut = Math.max(0, preview.memberShuTotal - totalBonOffset);
    effectivePostShuCashBalance =
      savedSettings.payout_method === 'CASH_PAYOUT'
        ? preview.closingCashBalance - netCashShuOut
        : preview.closingCashBalance;
    effectivePostShuMemberSavings =
      savedSettings.payout_method === 'CREDIT_SAVINGS'
        ? preview.closingMemberSavings + totalNetMemberPayable
        : preview.closingMemberSavings;
    effectivePostStoreReceivable = Math.max(0, preview.closingStoreReceivable - totalBonOffset);
  }

  const closingId = crypto.randomUUID();
  const cleanNotes = typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
  const nowIso = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO fiscal_year_closings (
         id, fiscal_year, closing_date, opening_next_year_date,
         closing_cash_balance, closing_loan_receivable, closing_store_receivable, closing_member_savings,
         net_shu_amount, reserve_fund_amount, member_shu_total, other_fund_amount,
         gross_sales, cogs_amount, gross_profit_amount, goods_financing_margin, opex_amount,
         post_shu_cash_balance, post_shu_member_savings,
         reserve_fund_pct, member_borrower_pct, member_depositor_pct,
         management_fund_pct, employee_fund_pct, social_fund_pct, education_fund_pct,
         member_borrower_amount, member_depositor_amount,
         management_fund_amount, employee_fund_amount, social_fund_amount, education_fund_amount,
         member_shu_pct, other_fund_pct, member_business_pct, member_capital_pct,
         target_deposit_type_code, payout_method, shu_distribution_basis,
         status, notes, executed_at
       ) VALUES (
         ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?,
         'CLOSED', ?, ?
       )`
    )
    .bind(
      closingId,
      fiscalYear,
      preview.closingDate,
      preview.openingNextYearDate,
      preview.closingCashBalance,
      preview.closingLoanReceivable,
      preview.closingStoreReceivable,
      preview.closingMemberSavings,
      preview.netShuAmount,
      preview.reserveFundAmount,
      preview.memberShuTotal,
      preview.otherFundAmount,
      preview.grossSales,
      preview.cogs,
      preview.grossProfit,
      preview.goodsFinancingMargin,
      preview.opex,
      effectivePostShuCashBalance,
      effectivePostShuMemberSavings,
      savedSettings.reserve_fund_pct,
      savedSettings.member_borrower_pct,
      savedSettings.member_depositor_pct,
      savedSettings.management_fund_pct,
      savedSettings.employee_fund_pct,
      savedSettings.social_fund_pct,
      savedSettings.education_fund_pct,
      preview.memberBorrowerPool,
      preview.memberDepositorPool,
      preview.managementFundAmount,
      preview.employeeFundAmount,
      preview.socialFundAmount,
      preview.educationFundAmount,
      savedSettings.member_shu_pct,
      savedSettings.other_fund_pct,
      savedSettings.member_business_pct,
      savedSettings.member_capital_pct,
      savedSettings.target_deposit_type_code,
      savedSettings.payout_method,
      savedSettings.shu_distribution_basis,
      cleanNotes,
      nowIso
    )
    .run();

  const distStmts: D1PreparedStatement[] = effectiveMemberRows.map((row) =>
    db
      .prepare(
        `INSERT INTO shu_member_distributions (
           id, closing_id, fiscal_year, member_id,
           total_savings_contribution, total_transaction_contribution,
           jasa_modal_amount, jasa_usaha_amount, total_shu_received, payout_status
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PAID')`
      )
      .bind(
        crypto.randomUUID(),
        closingId,
        fiscalYear,
        row.memberId,
        row.totalSavingsContribution,
        row.totalTransactionContribution,
        row.jasaModalAmount,
        row.jasaUsahaAmount,
        row.totalShuReceived
      )
  );
  await executeChunkedBatch(db, distStmts, 40);

  // Pelunasan kompensasi Bon Toko bila aktif & totalBonOffset > 0
  let settledBonMembersCount = 0;
  if (isOffsetEnabled && totalBonOffset > 0) {
    const bonRows = effectiveMemberRows.filter((r) => toIntRupiah(r.bonDeduction, 0) > 0);
    const bonStmts: D1PreparedStatement[] = [];
    const touchedPlanIds = new Set<string>();
    let seq = 1;

    for (const r of bonRows) {
      const deduction = toIntRupiah(r.bonDeduction, 0);
      if (deduction <= 0) continue;
      settledBonMembersCount += 1;

      const receiptNo = `SHU-BON-${fiscalYear}-${String(seq).padStart(4, '0')}`;
      seq += 1;

      // Alokasikan ke open credit sales anggota FIFO (atau fallback 1 record tanpa sale_id)
      const [memberSalesRes, memberPaysRes, openSchedsRes] = await Promise.all([
        db
          .prepare(
            `SELECT id, paid_credit
             FROM sales
             WHERE member_id = ? AND paid_credit > 0
               AND LOWER(COALESCE(sale_status, 'completed')) = 'completed'
             ORDER BY transaction_date ASC, created_at ASC`
          )
          .bind(r.memberId)
          .all<{ id: string; paid_credit: number }>(),
        db
          .prepare(
            `SELECT sale_id, COALESCE(SUM(amount), 0) AS paid_sum
             FROM store_credit_payments
             WHERE member_id = ? AND sale_id IS NOT NULL
             GROUP BY sale_id`
          )
          .bind(r.memberId)
          .all<{ sale_id: string; paid_sum: number }>(),
        db
          .prepare(
            `SELECT id, plan_id, target_amount, paid_amount
             FROM store_credit_schedules
             WHERE member_id = ? AND status != 'paid'
             ORDER BY due_year ASC, due_month ASC, period_number ASC`
          )
          .bind(r.memberId)
          .all<{ id: string; plan_id: string; target_amount: number; paid_amount: number }>(),
      ]);

      const paidBySale = new Map(
        (memberPaysRes.results ?? []).map((p) => [p.sale_id, toIntRupiah(p.paid_sum, 0)])
      );
      let remainingDeduction = deduction;

      for (const sale of memberSalesRes.results ?? []) {
        if (remainingDeduction <= 0) break;
        const remSale = Math.max(0, toIntRupiah(sale.paid_credit, 0) - (paidBySale.get(sale.id) || 0));
        if (remSale <= 0) continue;
        const payAmt = Math.min(remainingDeduction, remSale);
        remainingDeduction -= payAmt;
        bonStmts.push(
          db
            .prepare(
              `INSERT INTO store_credit_payments (
                 id, sale_id, member_id, amount, payment_date, transaction_date,
                 period_year, period_month, payment_method, receipt_number, notes, created_by
               ) VALUES (?, ?, ?, ?, ?, ?, ?, 12, 'kompensasi_shu_rat', ?, ?, ?)`
            )
            .bind(
              crypto.randomUUID(),
              sale.id,
              r.memberId,
              payAmt,
              preview.closingDate,
              preview.closingDate,
              fiscalYear,
              receiptNo,
              `Kompensasi Potong SHU RAT Tahun Buku ${fiscalYear}`,
              user.id
            )
        );
      }

      if (remainingDeduction > 0) {
        bonStmts.push(
          db
            .prepare(
              `INSERT INTO store_credit_payments (
                 id, sale_id, member_id, amount, payment_date, transaction_date,
                 period_year, period_month, payment_method, receipt_number, notes, created_by
               ) VALUES (?, NULL, ?, ?, ?, ?, ?, 12, 'kompensasi_shu_rat', ?, ?, ?)`
            )
            .bind(
              crypto.randomUUID(),
              r.memberId,
              remainingDeduction,
              preview.closingDate,
              preview.closingDate,
              fiscalYear,
              receiptNo,
              `Kompensasi Potong SHU RAT Tahun Buku ${fiscalYear}`,
              user.id
            )
        );
      }

      let schedRemBudget = deduction;
      for (const sc of openSchedsRes.results ?? []) {
        if (schedRemBudget <= 0) break;
        const target = toIntRupiah(sc.target_amount, 0);
        const alreadyPaid = toIntRupiah(sc.paid_amount, 0);
        const need = Math.max(0, target - alreadyPaid);
        if (need <= 0) continue;
        const applyAmt = Math.min(schedRemBudget, need);
        schedRemBudget -= applyAmt;
        const newPaid = alreadyPaid + applyAmt;
        const newStatus = newPaid >= target ? 'paid' : 'partial';
        if (sc.plan_id) touchedPlanIds.add(sc.plan_id);
        bonStmts.push(
          db
            .prepare(
              `UPDATE store_credit_schedules
               SET paid_amount = ?, status = ?, paid_at = ?, receipt_number = ?,
                   transaction_date = ?, period_year = ?, period_month = 12
               WHERE id = ?`
            )
            .bind(
              newPaid,
              newStatus,
              `${preview.closingDate}T23:59:00.000Z`,
              receiptNo,
              preview.closingDate,
              fiscalYear,
              sc.id
            )
        );
      }
    }

    await executeChunkedBatch(db, bonStmts, 40);

    if (touchedPlanIds.size > 0) {
      const planUpdateStmts: D1PreparedStatement[] = Array.from(touchedPlanIds).map((planId) =>
        db
          .prepare(
            `UPDATE store_credit_installment_plans
             SET status = 'paid_off', updated_at = ?
             WHERE id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM store_credit_schedules sc
                 WHERE sc.plan_id = store_credit_installment_plans.id
                   AND sc.status != 'paid'
               )`
          )
          .bind(nowIso, planId)
      );
      await executeChunkedBatch(db, planUpdateStmts, 40);
    }
  }

  let cashFlowInserted = false;
  let creditedSavingsCount = 0;

  if (preview.memberShuTotal > 0) {
    if (savedSettings.payout_method === 'CASH_PAYOUT') {
      const cashOutAmount = isOffsetEnabled ? netCashShuOut : preview.memberShuTotal;
      if (cashOutAmount > 0) {
        const fmtRp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');
        const cfDesc =
          isOffsetEnabled && totalBonOffset > 0
            ? `Pembagian SHU Anggota RAT Tahun Buku ${fiscalYear} (Alokasi ${fmtRp(preview.memberShuTotal)} − Kompensasi Bon Toko ${fmtRp(totalBonOffset)})`
            : `Pembagian SHU Anggota RAT Tahun Buku ${fiscalYear}`;
        await db
          .prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, 'out', ?, 'PEMBAGIAN_SHU_RAT', ?, ?, ?, ?, ?)`
          )
          .bind(
            crypto.randomUUID(),
            cashOutAmount,
            closingId,
            cfDesc,
            preview.closingDate,
            user.id,
            `${fiscalYear}-12-31T23:59:00.000Z`
          )
          .run();
        cashFlowInserted = true;
      }
    } else {
      const targetType = await resolveTargetDepositTypeD1(db, savedSettings.target_deposit_type_code);
      const rowsToCredit = effectiveMemberRows
        .map((r) => ({
          ...r,
          creditAmount: isOffsetEnabled
            ? Math.max(0, toIntRupiah(r.netShuPayable ?? r.totalShuReceived, 0))
            : Math.max(0, toIntRupiah(r.totalShuReceived, 0)),
        }))
        .filter((r) => r.creditAmount > 0);

      if (rowsToCredit.length > 0) {
        const existingMdsRes = await db
          .prepare('SELECT id, member_id, balance FROM member_deposits WHERE deposit_type_id = ?')
          .bind(targetType.id)
          .all<{ id: string; member_id: string; balance: number }>();

        const mdByMemberId = new Map<string, { id: string; balance: number }>();
        for (const md of existingMdsRes.results ?? []) {
          mdByMemberId.set(md.member_id, { id: md.id, balance: toIntRupiah(md.balance, 0) });
        }

        const createMdStmts: D1PreparedStatement[] = [];
        for (const r of rowsToCredit) {
          if (!mdByMemberId.has(r.memberId)) {
            const newMdId = crypto.randomUUID();
            mdByMemberId.set(r.memberId, { id: newMdId, balance: 0 });
            createMdStmts.push(
              db
                .prepare(
                  'INSERT INTO member_deposits (id, member_id, deposit_type_id, balance) VALUES (?, ?, ?, 0)'
                )
                .bind(newMdId, r.memberId, targetType.id)
            );
          }
        }
        await executeChunkedBatch(db, createMdStmts, 40);

        const creditStmts: D1PreparedStatement[] = [];
        for (const r of rowsToCredit) {
          const md = mdByMemberId.get(r.memberId);
          if (!md) continue;
          const refNo = `SHU-RAT-${fiscalYear}-${r.nrp || r.memberId.slice(0, 6)}`;
          creditStmts.push(
            db
              .prepare(
                `INSERT INTO deposit_transactions (
                   id, member_deposit_id, amount, transaction_type,
                   for_month, for_year, period_month, period_year,
                   transaction_date, payment_method, reference_no, description,
                   created_by, created_at
                 ) VALUES (?, ?, ?, 'deposit', 12, ?, 12, ?, ?, 'kredit_shu_rat', ?, ?, ?, ?)`
              )
              .bind(
                crypto.randomUUID(),
                md.id,
                r.creditAmount,
                fiscalYear,
                fiscalYear,
                preview.closingDate,
                refNo,
                `Pembagian SHU RAT Tahun Buku ${fiscalYear} — ${targetType.name} (Jasa Modal + Jasa Usaha)`,
                user.id,
                `${fiscalYear}-12-31T23:59:00.000Z`
              ),
            db
              .prepare(
                `UPDATE member_deposits
                 SET balance = COALESCE(balance, 0) + ?, updated_at = ?
                 WHERE id = ?`
              )
              .bind(r.creditAmount, nowIso, md.id)
          );
          creditedSavingsCount += 1;
        }
        await executeChunkedBatch(db, creditStmts, 40);
        if (creditedSavingsCount > 0) {
          await safeRecalculateDashboardMetrics(db);
        }
      }
    }
  }

  await markFiscalMonthDirtySafe(
    db,
    pickEarliestDate(preview.closingDate, `${fiscalYear}-12-31`),
    nowIso
  );

  let openingMarkerLogged = false;
  try {
    const auditRes = await writeAuditLog(db, {
      userId: user.id,
      userEmail: user.email,
      performerName: user.full_name,
      tableName: 'fiscal_year_closings',
      recordId: closingId,
      entityName: 'fiscal_year_closings',
      entityId: closingId,
      action: 'OPENING_BALANCE_NEW_YEAR',
      newData: {
        opening_date: preview.openingNextYearDate,
        from_fiscal_year: fiscalYear,
        to_fiscal_year: fiscalYear + 1,
        opening_cash_balance: effectivePostShuCashBalance,
        opening_loan_receivable: preview.closingLoanReceivable,
        opening_store_receivable: effectivePostStoreReceivable,
        opening_member_savings: effectivePostShuMemberSavings,
        opening_shu_amount: 0,
        payout_method: savedSettings.payout_method,
        ...(isOffsetEnabled ? { shu_store_credit_offset: totalBonOffset } : {}),
      },
      notes: `Pembukaan Saldo Awal Tahun Buku ${fiscalYear + 1} per 1 Januari ${fiscalYear + 1} hasil Tutup Buku ${fiscalYear}`,
    });
    openingMarkerLogged = auditRes.written;
  } catch {
    openingMarkerLogged = false;
  }

  const savedRow = await db
    .prepare('SELECT * FROM fiscal_year_closings WHERE id = ? LIMIT 1')
    .bind(closingId)
    .first<Record<string, unknown>>();
  const closingRecord = savedRow ? mapClosingRecord(savedRow) : null;

  return {
    closingRecord,
    distributionsCount: distStmts.length,
    cashFlowInserted,
    creditedSavingsCount,
    openingMarkerLogged,
    totalBonOffset,
    netCashShuOut,
    settledBonMembersCount,
    preview: {
      ...preview,
      postShuCashBalance: effectivePostShuCashBalance,
      postShuMemberSavings: effectivePostShuMemberSavings,
      isClosed: true,
      closingRecord,
      memberRows: effectiveMemberRows.map((r) => ({ ...r, payoutStatus: 'PAID' })),
    },
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const action = (url.searchParams.get('action') || 'overview').trim().toLowerCase();
  const today = getTodayJakartaIso();
  const defaultYear = Number(today.slice(0, 4));
  const rawYear = url.searchParams.get('year');
  const fiscalYear = rawYear !== null && rawYear.trim() !== '' ? Math.trunc(Number(rawYear)) : defaultYear;

  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }

  const db = env.DB;

  if (action === 'history') {
    const res = await db
      .prepare("SELECT * FROM fiscal_year_closings WHERE status = 'CLOSED' ORDER BY fiscal_year DESC")
      .all<Record<string, unknown>>();
    return jsonResponse({ closings: (res.results ?? []).map(mapClosingRecord) }, 200);
  }

  if (action === 'settings') {
    const row = await db
      .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
      .bind(fiscalYear)
      .first<Record<string, unknown>>();
    const settings = row
      ? normalizeRatSettings(row as Partial<RatShuSettingsD1>, fiscalYear)
      : createDefaultRatSettings(fiscalYear);
    return jsonResponse({ settings }, 200);
  }

  if (action === 'closing') {
    const row = await db
      .prepare("SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1")
      .bind(fiscalYear)
      .first<Record<string, unknown>>();
    return jsonResponse({ closing: row ? mapClosingRecord(row) : null }, 200);
  }

  if (action === 'liquidity') {
    const liquidity = await computeAnnualShuLiquidityD1(db, fiscalYear);
    return jsonResponse({ liquidity }, 200);
  }

  if (action === 'adjustments') {
    const res = await db
      .prepare(
        `SELECT pya.*, a.nrp AS member_nrp, a.nama AS member_nama
         FROM prior_year_adjustments pya
         LEFT JOIN anggota a ON a.id = pya.member_id
         WHERE pya.closed_fiscal_year = ?
         ORDER BY pya.created_at DESC`
      )
      .bind(fiscalYear)
      .all<Record<string, unknown>>();
    const adjustments = (res.results ?? []).map((r) => ({
      ...r,
      amount: toIntRupiah(r.amount, 0),
    }));
    return jsonResponse({ adjustments }, 200);
  }

  // Default: overview
  const [settingsRow, closingRow, closingsRes, liquidity, adjRes] = await Promise.all([
    db
      .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
      .bind(fiscalYear)
      .first<Record<string, unknown>>(),
    db
      .prepare("SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1")
      .bind(fiscalYear)
      .first<Record<string, unknown>>(),
    db
      .prepare("SELECT * FROM fiscal_year_closings WHERE status = 'CLOSED' ORDER BY fiscal_year DESC")
      .all<Record<string, unknown>>(),
    computeAnnualShuLiquidityD1(db, fiscalYear),
    db
      .prepare(
        `SELECT pya.*, a.nrp AS member_nrp, a.nama AS member_nama
         FROM prior_year_adjustments pya
         LEFT JOIN anggota a ON a.id = pya.member_id
         WHERE pya.closed_fiscal_year = ?
         ORDER BY pya.created_at DESC`
      )
      .bind(fiscalYear)
      .all<Record<string, unknown>>(),
  ]);

  return jsonResponse(
    {
      settings: settingsRow
        ? normalizeRatSettings(settingsRow as Partial<RatShuSettingsD1>, fiscalYear)
        : createDefaultRatSettings(fiscalYear),
      closing: closingRow ? mapClosingRecord(closingRow) : null,
      closings: (closingsRes.results ?? []).map(mapClosingRecord),
      liquidity,
      adjustments: (adjRes.results ?? []).map((r) => ({ ...r, amount: toIntRupiah(r.amount, 0) })),
    },
    200
  );
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = String(body.action || '').trim().toLowerCase();

  try {
    if (action === 'save_settings') {
      const settingsObj =
        body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
          ? (body.settings as Partial<RatShuSettingsD1>)
          : (body as Partial<RatShuSettingsD1>);
      const fiscalYear = Math.trunc(Number(settingsObj.fiscal_year ?? body.fiscalYear ?? body.year));
      if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
        return jsonResponse({ error: 'fiscal_year tidak valid (wajib 2000-2100).' }, 400);
      }

      const normalized = normalizeRatSettings(settingsObj, fiscalYear);
      const errMsg = validateRatSettings(normalized);
      if (errMsg) return jsonResponse({ error: errMsg }, 400);

      const saved = await upsertRatSettingsD1(env.DB, normalized);
      return jsonResponse({ settings: saved }, 200);
    }

    if (action === 'close') {
      const result = await executeYearEndClosingD1(env.DB, data.user, body);
      return jsonResponse({ result }, 200);
    }

    if (action === 'prior_adjustment') {
      const closedFiscalYear = Math.trunc(Number(body.closedFiscalYear ?? body.closed_fiscal_year));
      if (!Number.isInteger(closedFiscalYear) || closedFiscalYear < 2000 || closedFiscalYear > 2100) {
        return jsonResponse({ error: 'Tahun buku tertutup tidak valid.' }, 400);
      }

      const cleanAmount = toIntRupiah(body.amount, 0);
      if (cleanAmount <= 0) {
        return jsonResponse({ error: 'Nominal koreksi harus lebih besar dari Rp 0.' }, 400);
      }

      const cleanRef = String(body.referenceNo ?? body.reference_no ?? '').trim();
      if (!cleanRef) {
        return jsonResponse({ error: 'Nomor Dokumen / Berita Acara Koreksi wajib diisi.' }, 400);
      }

      const cleanReason = String(body.reason ?? '').trim();
      if (!cleanReason) {
        return jsonResponse({ error: 'Uraian alasan penyesuaian wajib diisi.' }, 400);
      }

      const adjustmentTarget = String(
        body.adjustmentTarget ?? body.adjustment_target ?? ''
      ).trim() as PriorYearAdjustmentTarget;
      const direction = String(body.direction ?? '').trim() as PriorYearAdjustmentDirection;

      if (
        adjustmentTarget !== 'CASH_VAULT' &&
        adjustmentTarget !== 'MEMBER_SAVINGS' &&
        adjustmentTarget !== 'RESERVE_EQUITY'
      ) {
        return jsonResponse({ error: 'Objek penyesuaian tidak valid.' }, 400);
      }
      if (direction !== 'INCREASE' && direction !== 'DECREASE') {
        return jsonResponse({ error: 'Arah koreksi harus INCREASE atau DECREASE.' }, 400);
      }

      const memberId = String(body.memberId ?? body.member_id ?? '').trim() || null;
      const rawDepositCode = String(body.depositTypeCode ?? body.deposit_type_code ?? '').trim();
      if (adjustmentTarget === 'MEMBER_SAVINGS') {
        if (!memberId) {
          return jsonResponse({ error: 'Anggota wajib dipilih untuk koreksi saldo simpanan.' }, 400);
        }
        if (!rawDepositCode) {
          return jsonResponse({ error: 'Jenis simpanan wajib dipilih untuk koreksi saldo simpanan.' }, 400);
        }
      }

      const closedRow = await env.DB.prepare(
        "SELECT id, fiscal_year, status FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1"
      )
        .bind(closedFiscalYear)
        .first<{ id: string; fiscal_year: number; status: string }>();

      if (!closedRow) {
        return jsonResponse(
          {
            error: `Tahun buku ${closedFiscalYear} belum berstatus CLOSED. Gunakan fitur transaksi biasa sebelum tutup buku.`,
          },
          409
        );
      }

      const effectiveYear = closedFiscalYear + 1;
      const effectiveDate = `${effectiveYear}-01-01`;
      const effectiveTimestamp = `${effectiveYear}-01-01T00:05:00.000Z`;
      const cashDirection = direction === 'INCREASE' ? 'in' : 'out';
      const nowIso = new Date().toISOString();
      const adjId = crypto.randomUUID();
      const stmts: D1PreparedStatement[] = [];

      let cashFlowId: string | null = null;
      let depositTransactionId: string | null = null;
      let resolvedDepositCode: string | null = null;

      if (adjustmentTarget === 'CASH_VAULT') {
        cashFlowId = crypto.randomUUID();
        stmts.push(
          env.DB.prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, ?, ?, 'KOREKSI_TAHUN_LALU', ?, ?, ?, ?, ?)`
          ).bind(
            cashFlowId,
            cashDirection,
            cleanAmount,
            adjId,
            `Jurnal Penyesuaian Awal Tahun ${effectiveYear} (Koreksi RAT ${closedFiscalYear}) [${cleanRef}] — ${cleanReason}`,
            effectiveDate,
            data.user.id,
            effectiveTimestamp
          )
        );
      } else if (adjustmentTarget === 'MEMBER_SAVINGS' && memberId) {
        const targetType = await resolveTargetDepositTypeD1(env.DB, rawDepositCode);
        resolvedDepositCode = targetType.code;

        const memberRow = await env.DB.prepare('SELECT id, nrp, nama FROM anggota WHERE id = ? LIMIT 1')
          .bind(memberId)
          .first<{ id: string; nrp: string; nama: string }>();
        if (!memberRow) {
          return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
        }

        const existingMd = await env.DB.prepare(
          'SELECT id, balance FROM member_deposits WHERE member_id = ? AND deposit_type_id = ? LIMIT 1'
        )
          .bind(memberId, targetType.id)
          .first<{ id: string; balance: number }>();

        let memberDepositId = existingMd?.id || '';
        if (!memberDepositId) {
          memberDepositId = crypto.randomUUID();
          stmts.push(
            env.DB.prepare(
              'INSERT INTO member_deposits (id, member_id, deposit_type_id, balance) VALUES (?, ?, ?, 0)'
            ).bind(memberDepositId, memberId, targetType.id)
          );
        }

        depositTransactionId = crypto.randomUUID();
        const txType = direction === 'INCREASE' ? 'deposit' : 'withdrawal';
        const signedDelta = direction === 'INCREASE' ? cleanAmount : -cleanAmount;

        stmts.push(
          env.DB.prepare(
            `INSERT INTO deposit_transactions (
               id, member_deposit_id, amount, transaction_type,
               for_month, for_year, period_month, period_year,
               transaction_date, payment_method, reference_no, description,
               created_by, created_at
             ) VALUES (?, ?, ?, ?, 1, ?, 1, ?, ?, 'koreksi_pasca_rat', ?, ?, ?, ?)`
          ).bind(
            depositTransactionId,
            memberDepositId,
            cleanAmount,
            txType,
            effectiveYear,
            effectiveYear,
            effectiveDate,
            cleanRef,
            `Koreksi Saldo Awal Pasca-RAT ${closedFiscalYear} [${cleanRef}] — ${cleanReason}`,
            data.user.id,
            effectiveTimestamp
          ),
          env.DB.prepare(
            `UPDATE member_deposits
             SET balance = MAX(0, COALESCE(balance, 0) + ?), updated_at = ?
             WHERE id = ?`
          ).bind(signedDelta, nowIso, memberDepositId)
        );

        cashFlowId = crypto.randomUUID();
        stmts.push(
          env.DB.prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, ?, ?, 'KOREKSI_TAHUN_LALU', ?, ?, ?, ?, ?)`
          ).bind(
            cashFlowId,
            cashDirection,
            cleanAmount,
            depositTransactionId,
            `Penyesuaian Simpanan ${targetType.name} Awal Tahun ${effectiveYear} (Pasca-RAT ${closedFiscalYear}) [${cleanRef}] — ${cleanReason}`,
            effectiveDate,
            data.user.id,
            effectiveTimestamp
          )
        );
      }

      stmts.push(
        env.DB.prepare(
          `INSERT INTO prior_year_adjustments (
             id, closed_fiscal_year, effective_year, effective_date,
             adjustment_target, direction, amount, member_id, deposit_type_code,
             reference_no, reason, cash_flow_id, deposit_transaction_id, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          adjId,
          closedFiscalYear,
          effectiveYear,
          effectiveDate,
          adjustmentTarget,
          direction,
          cleanAmount,
          adjustmentTarget === 'MEMBER_SAVINGS' ? memberId : null,
          adjustmentTarget === 'MEMBER_SAVINGS' ? resolvedDepositCode : null,
          cleanRef,
          cleanReason,
          cashFlowId,
          depositTransactionId,
          data.user.id
        )
      );

      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveDate, nowIso);
      if (dirtyStmt) {
        stmts.push(dirtyStmt);
      }

      await env.DB.batch(stmts);

      if (adjustmentTarget === 'MEMBER_SAVINGS') {
        await safeRecalculateDashboardMetrics(env.DB);
      }

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'prior_year_adjustments',
        recordId: adjId,
        entityName: 'prior_year_adjustments',
        entityId: adjId,
        action: 'PRIOR_YEAR_ADJUSTMENT',
        newData: {
          closed_fiscal_year: closedFiscalYear,
          effective_year: effectiveYear,
          effective_date: effectiveDate,
          adjustment_target: adjustmentTarget,
          direction,
          amount: cleanAmount,
          member_id: adjustmentTarget === 'MEMBER_SAVINGS' ? memberId : null,
          deposit_type_code: resolvedDepositCode,
          reference_no: cleanRef,
          reason: cleanReason,
          cash_flow_id: cashFlowId,
          deposit_transaction_id: depositTransactionId,
        },
        notes: `Jurnal Penyesuaian Awal Tahun ${effectiveYear} (Pasca-RAT ${closedFiscalYear}) [${cleanRef}]: ${cleanReason}`,
      }).catch(() => undefined);

      const inserted = await env.DB.prepare(
        `SELECT pya.*, a.nrp AS member_nrp, a.nama AS member_nama
         FROM prior_year_adjustments pya
         LEFT JOIN anggota a ON a.id = pya.member_id
         WHERE pya.id = ?
         LIMIT 1`
      )
        .bind(adjId)
        .first<Record<string, unknown>>();

      return jsonResponse(
        {
          adjustment: inserted ? { ...inserted, amount: toIntRupiah(inserted.amount, cleanAmount) } : { id: adjId },
        },
        201
      );
    }

    return jsonResponse(
      { error: 'Action tidak valid. Gunakan "save_settings", "close", atau "prior_adjustment".' },
      400
    );
  } catch (err) {
    if (err instanceof YearEndHttpError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    throw err;
  }
};
