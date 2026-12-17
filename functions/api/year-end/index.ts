import {
  applyDepositIn,
  createDepositEngineState,
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  rebuildDepositSummaries,
  type DepositEngineState,
  type DepositUsageMode,
} from '../../../src/shared/engines/depositSummaryEngine';
import { applyFlexibleCreditInstallment } from '../../../src/shared/engines/flexibleCreditEngine';
import { isValidIsoDate, isValidPeriodKey } from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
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
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
  hydrateDepositEngineState,
  type MemberDepositEngineRow,
} from '../../lib/depositEngineD1';
import {
  analyzeFlexibleCreditsForPeriod,
  buildMarkFiscalMonthDirtyStmt,
  collectLoanMarginRealizationsForRange,
  computeSingleLoanRemainingAsOf,
  indexEngine1Loans,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
  type FiscalLoanQueryRow,
  type FiscalRepaymentQueryRow,
  type FlexibleCreditSummaryQueryRow,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildUpdateFlexibleCreditEngineStmt,
  hydrateFlexibleCreditFromRow,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import { pruneArchivedLoanMonthlySummaryInD1 } from '../../lib/loanEngineD1';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction, AuthUser } from '../../lib/types';

export type ShuPayoutMethod = 'CASH_PAYOUT' | 'CREDIT_SAVINGS';
export type ShuDistributionBasis = 'ACCRUAL' | 'REALIZED_CASH';
export type ExMemberUnclaimedShuMode = 'CASH_PAYOUT' | 'ACCRUED_PAYABLE';
export type ExMemberShuPayoutMode = 'CASH_PAYOUT' | 'ACCRUED_PAYABLE' | 'OFFSET_TO_DEBT';
export type ShuMemberStatus = 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';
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
  memberStatus?: ShuMemberStatus;
  isExMember?: boolean;
  settlementId?: string | null;
  settlementDate?: string | null;
  totalSavingsContribution: number;
  totalTransactionContribution: number;
  jasaModalAmount: number;
  jasaUsahaAmount: number;
  totalShuReceived: number;
  payoutStatus?: string;
  remainingStoreCredit?: number;
  bonDeduction?: number;
  activeSisaKliring?: number;
  sisaKliringDeduction?: number;
  remainingSisaKliringAfterShu?: number;
  netShuPayable?: number;
  remainingBonAfterShu?: number;
  exMemberPayoutMode?: ExMemberShuPayoutMode;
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
  shu_accrued_payable: number;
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
  liquidity?: {
    fiscalYear: number;
    unpaidStoreCreditBalance: number;
    deferredStoreCreditMargin: number;
    activeStoreCreditCount: number;
    activeDebtorCount: number;
  };
  realizedCashShu: number;
  shuDistributionBasis: ShuDistributionBasis;
  distributableShuBase: number;
  shuAccruedPayable: number;
  totalSisaKliringOffset: number;
  exMemberCount: number;
  exMemberShuTotal: number;
  prunedLoansCandidateCount: number;
  prunedLoansCount?: number;
  memberSnapshotSource: {
    source: 'monthly_member_summaries' | 'live_recalculation';
    fiscalYear?: number;
    periodMonth?: number;
    cutoffDate?: string;
  };
  previewStamp?: string;
  memberProfilesSkipped?: boolean;
  activeStoreCreditByMember?: Record<string, number>;
}

export const STAMP_SYNC_TABLES = [
  'anggota',
  'member_deposits',
  'active_loans',
  'flexible_credits',
] as const;

export interface YearEndPreviewStampsD1 {
  year: number;
  previewStamp: string;
  hasDirtyFiscalMonth: boolean;
  settingsUpdatedAt: string | null;
  closingStatus: string | null;
  closingUpdatedAt: string | null;
  monthlyArchiveCount: number;
  monthlyMaxPeriodMonth: number;
  monthlyMaxUpdatedAt: string | null;
  pendingSettlementCount: number;
  pendingSettlementMaxUpdatedAt: string | null;
  settings: RatShuSettingsD1;
  closing: FiscalYearClosingRecordD1 | null;
  syncVersions: {
    versions: Record<string, number>;
    updatedAt: Record<string, string>;
  };
}

export interface BuildYearEndPreviewStampParams {
  fiscalMonthlySummaries: Array<{
    period_month: number;
    needs_recalc: number | boolean;
    updated_at?: string | null;
  }>;
  syncVersions: {
    versions: Record<string, number>;
    updatedAt: Record<string, string>;
  };
  settingsUpdatedAt: string | null;
  settings: RatShuSettingsD1;
  closingStatus: string | null;
  closingUpdatedAt: string | null;
  monthlyArchiveCount: number;
  monthlyMaxPeriodMonth: number;
  monthlyMaxUpdatedAt: string | null;
  pendingSettlementCount: number;
  pendingSettlementMaxUpdatedAt: string | null;
}

export type YearEndPreviewOptions = Partial<RatShuSettingsD1> & {
  exMemberUnclaimedShuMode?: ExMemberUnclaimedShuMode;
  skipMemberProfiles?: boolean;
};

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
  const strippedRef = header.replace(/\bKLR-\d{6,8}-[A-Z0-9]+\b/gi, '');
  const fallbackMatch = strippedRef.match(/\b(\d{6,})\b/);
  return fallbackMatch?.[1] ? fallbackMatch[1].trim() : null;
}

function parseJsonObjectRecord(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '{}') return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseFrozenShuBasisSavingsTotal(rawJson: unknown): number {
  const obj = parseJsonObjectRecord(rawJson);
  if (obj.total !== undefined && obj.total !== null) {
    return Math.max(0, toIntRupiah(obj.total, 0));
  }
  return Math.max(
    0,
    toIntRupiah(obj.pokok, 0) +
      toIntRupiah(obj.wajib, 0) +
      toIntRupiah(obj.belanja, 0) +
      toIntRupiah(obj.lebaran, 0) +
      toIntRupiah(obj.other, 0)
  );
}

function parseFrozenShuBasisUsahaTotal(rawJson: unknown): number {
  const obj = parseJsonObjectRecord(rawJson);
  return Math.max(
    0,
    toIntRupiah(obj.ytd_shopping, 0) + toIntRupiah(obj.ytd_loan_margin, 0)
  );
}

function normalizeExMemberUnclaimedShuMode(raw?: unknown): ExMemberUnclaimedShuMode {
  return String(raw ?? '').trim().toUpperCase() === 'ACCRUED_PAYABLE'
    ? 'ACCRUED_PAYABLE'
    : 'CASH_PAYOUT';
}

function normalizeShuMemberStatus(raw?: unknown): ShuMemberStatus {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'RESIGNED_DEBT') return 'RESIGNED_DEBT';
  if (upper === 'RESIGNED') return 'RESIGNED';
  return 'ACTIVE';
}

function extractLoanApprovalYear(loan: {
  disbursed_at?: string | null;
  approved_at?: string | null;
  transaction_date?: string | null;
  created_at?: string | null;
}): number | null {
  const raw = String(
    loan.disbursed_at || loan.approved_at || loan.transaction_date || loan.created_at || ''
  )
    .trim()
    .slice(0, 4);
  if (!/^\d{4}$/.test(raw)) return null;
  const yr = Number(raw);
  return Number.isInteger(yr) ? yr : null;
}

function countLoanPruningCandidates(
  loans: Array<{
    status?: string | null;
    disbursed_at?: string | null;
    approved_at?: string | null;
    transaction_date?: string | null;
    created_at?: string | null;
    monthly_summary_json?: string | null;
  }>,
  maxYear: number
): { candidateCount: number; candidateYears: number[] } {
  const activeYearsSet = new Set<number>();
  for (const loan of loans) {
    const st = String(loan.status || '').trim().toLowerCase();
    if (!['active', 'approved', 'berjalan', 'disbursed'].includes(st)) continue;
    const yr = extractLoanApprovalYear(loan);
    if (yr !== null) activeYearsSet.add(yr);
    const altRaw = String(
      loan.approved_at || loan.disbursed_at || loan.transaction_date || loan.created_at || ''
    )
      .trim()
      .slice(0, 4);
    if (/^\d{4}$/.test(altRaw)) {
      const altYr = Number(altRaw);
      if (Number.isInteger(altYr)) activeYearsSet.add(altYr);
    }
  }

  let candidateCount = 0;
  const candidateYearsSet = new Set<number>();
  for (const loan of loans) {
    const st = String(loan.status || '').trim().toLowerCase();
    if (!['paid', 'paid_off', 'completed'].includes(st)) continue;
    const yr = extractLoanApprovalYear(loan);
    if (yr === null || yr > maxYear || activeYearsSet.has(yr)) continue;
    const rawMonthly = String(loan.monthly_summary_json ?? '{}').trim();
    if (!rawMonthly || rawMonthly === '{}') continue;
    candidateCount += 1;
    candidateYearsSet.add(yr);
  }

  return {
    candidateCount,
    candidateYears: Array.from(candidateYearsSet).sort((a, b) => a - b),
  };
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
    shu_accrued_payable: toIntRupiah(row.shu_accrued_payable, 0),
  };
}

function computeAnnualShuLiquidityFromDatasets(params: {
  fiscalYear: number;
  sales: Array<{
    id: string;
    member_id: string | null;
    total_amount: number;
    paid_credit: number;
    transaction_date: string | null;
    period_year: number | null;
    period_month: number | null;
    created_at: string;
  }>;
  saleItems: Array<{
    sale_id: string;
    qty: number;
    item_buy_price: number;
    master_buy_price: number | null;
  }>;
  flexibleCredits: FlexibleCreditSummaryQueryRow[];
}) {
  const { fiscalYear, sales, saleItems, flexibleCredits } = params;
  const yearStartDate = `${fiscalYear}-01-01`;
  const yearEndDate = `${fiscalYear}-12-31`;

  const flexBon = analyzeFlexibleCreditsForPeriod(
    flexibleCredits,
    yearEndDate,
    yearStartDate
  ).byType.BON_TOKO;

  const creditSales = sales.filter((s) => {
    if (toIntRupiah(s.paid_credit, 0) <= 0) return false;
    const effDate = resolveRowEffectiveYmd(s);
    return !effDate || (effDate >= yearStartDate && effDate <= yearEndDate);
  });

  if (creditSales.length === 0) {
    return {
      fiscalYear,
      unpaidStoreCreditBalance: flexBon.totalRemainingAsOf,
      deferredStoreCreditMargin: 0,
      activeStoreCreditCount: flexBon.activeCycleCount,
      activeDebtorCount: flexBon.debtorMemberIds.size,
    };
  }

  const costBySaleId = new Map<string, number>();
  for (const si of saleItems) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const unitBuy =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    costBySaleId.set(si.sale_id, (costBySaleId.get(si.sale_id) || 0) + qty * unitBuy);
  }

  const unlinkedPaidByMember = new Map<string, number>();
  for (const [mId, bucket] of flexBon.byMember.entries()) {
    const paidForYearSales = Math.max(0, bucket.paidAsOf - bucket.beforeAdded);
    if (paidForYearSales > 0) {
      unlinkedPaidByMember.set(mId, paidForYearSales);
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
    let appliedPaid = 0;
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

async function computeAnnualShuLiquidityD1(db: D1Database, fiscalYear: number) {
  const yearStartDate = `${fiscalYear}-01-01`;
  const yearEndDate = `${fiscalYear}-12-31`;

  const [salesRes, saleItemsRes, flexBonRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, member_id, total_amount, paid_credit, sale_status,
                transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE sale_status = 'completed'
           AND transaction_date >= ? AND transaction_date <= ?
           AND paid_credit > 0`
      )
      .bind(yearStartDate, yearEndDate)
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
         FROM sales s
         JOIN sale_items si ON si.sale_id = s.id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE s.sale_status = 'completed'
           AND s.transaction_date >= ? AND s.transaction_date <= ?
           AND s.paid_credit > 0`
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
        `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                remaining_balance, status, additions_json, installments_json, opened_date, closed_at
         FROM flexible_credits
         WHERE credit_type = 'BON_TOKO'`
      )
      .all<FlexibleCreditSummaryQueryRow>(),
  ]);

  return computeAnnualShuLiquidityFromDatasets({
    fiscalYear,
    sales: salesRes.results ?? [],
    saleItems: saleItemsRes.results ?? [],
    flexibleCredits: flexBonRes.results ?? [],
  });
}

export async function computeYearEndPreviewD1(
  db: D1Database,
  fiscalYear: number,
  overrides?: YearEndPreviewOptions
): Promise<YearEndClosingPreviewD1> {
  const exMemberUnclaimedMode = normalizeExMemberUnclaimedShuMode(
    overrides?.exMemberUnclaimedShuMode
  );
  const skipMemberProfiles = Boolean(overrides?.skipMemberProfiles);
  const existingClosingRow = await db
    .prepare("SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1")
    .bind(fiscalYear)
    .first<Record<string, unknown>>();

  if (existingClosingRow) {
    const closing = mapClosingRecord(existingClosingRow);
    const [
      distRes,
      settlementsRes,
      loansMetaRes,
      liquidity,
      fmsRes,
      syncRes,
      settingsRow,
      monthlyAggRow,
    ] = await Promise.all([
      db
        .prepare(
          `SELECT smd.*, a.nrp, a.nama, a.satker, a.nomor_referensi, a.tanggal_lahir,
                  a.membership_status
           FROM shu_member_distributions smd
           LEFT JOIN anggota a ON a.id = smd.member_id
           WHERE smd.closing_id = ?`
        )
        .bind(closing.id)
        .all<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT id, member_id, settlement_date, settlement_type, residual_credit_id,
                  shu_eligible_year, shu_status, shu_closing_id,
                  shu_distributed_amount, shu_compensated_amount, shu_payout_mode, updated_at
           FROM member_settlements
           WHERE shu_closing_id = ? OR shu_eligible_year = ?`
        )
        .bind(closing.id, fiscalYear)
        .all<{
          id: string;
          member_id: string;
          settlement_date: string;
          settlement_type: string | null;
          residual_credit_id: string | null;
          shu_eligible_year: number | null;
          shu_status: string | null;
          shu_closing_id: string | null;
          shu_distributed_amount: number | null;
          shu_compensated_amount: number | null;
          shu_payout_mode: string | null;
          updated_at?: string | null;
        }>(),
      db
        .prepare(
          `SELECT status, disbursed_at, approved_at, transaction_date, created_at, monthly_summary_json
           FROM loans`
        )
        .all<{
          status: string | null;
          disbursed_at: string | null;
          approved_at: string | null;
          transaction_date: string | null;
          created_at: string | null;
          monthly_summary_json: string | null;
        }>(),
      computeAnnualShuLiquidityD1(db, fiscalYear),
      db
        .prepare(
          `SELECT period_month, needs_recalc, updated_at
           FROM fiscal_monthly_summaries
           WHERE fiscal_year = ?
           ORDER BY period_month ASC`
        )
        .bind(fiscalYear)
        .all<{ period_month: number; needs_recalc: number; updated_at: string | null }>(),
      db
        .prepare(
          `SELECT table_name, version, updated_at
           FROM sync_versions
           WHERE table_name IN ('anggota', 'member_deposits', 'active_loans', 'flexible_credits')`
        )
        .all<{ table_name: string; version: number; updated_at: string | null }>(),
      db
        .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
        .bind(fiscalYear)
        .first<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt,
                  COALESCE(MAX(period_month), 0) AS max_period_month,
                  MAX(updated_at) AS max_updated_at
           FROM monthly_closings
           WHERE fiscal_year = ?`
        )
        .bind(fiscalYear)
        .first<{ cnt: number; max_period_month: number; max_updated_at: string | null }>(),
    ]);

    const settlementByMemberId = new Map<
      string,
      NonNullable<typeof settlementsRes.results>[number]
    >();
    for (const s of settlementsRes.results ?? []) {
      const existing = settlementByMemberId.get(s.member_id);
      if (!existing || s.shu_closing_id === closing.id) {
        settlementByMemberId.set(s.member_id, s);
      }
    }

    const memberRows: MemberShuPreviewRowD1[] = (distRes.results ?? [])
      .map((d) => {
        const mId = String(d.member_id);
        const settlement = settlementByMemberId.get(mId);
        const totalShuReceived = toIntRupiah(d.total_shu_received, 0);
        const payoutStatus = String(d.payout_status || 'PAID');
        const sisaKliringDeduction = settlement
          ? Math.max(0, toIntRupiah(settlement.shu_compensated_amount, 0))
          : 0;
        const netShuPayable = Math.max(0, totalShuReceived - sisaKliringDeduction);
        const rawMembershipStatus = String(d.membership_status || '').trim().toUpperCase();
        const isExMember = Boolean(
          settlement ||
            rawMembershipStatus === 'RESIGNED' ||
            rawMembershipStatus === 'RESIGNED_DEBT'
        );
        const memberStatus: ShuMemberStatus =
          rawMembershipStatus === 'RESIGNED_DEBT'
            ? 'RESIGNED_DEBT'
            : isExMember
              ? 'RESIGNED'
              : 'ACTIVE';
        const exMemberPayoutMode: ExMemberShuPayoutMode | undefined = isExMember
          ? payoutStatus.toUpperCase() === 'ACCRUED_PAYABLE'
            ? 'ACCRUED_PAYABLE'
            : settlement?.shu_payout_mode === 'OFFSET_TO_DEBT' ||
                settlement?.shu_status === 'COMPENSATED_TO_DEBT' ||
                (sisaKliringDeduction > 0 && netShuPayable === 0)
              ? 'OFFSET_TO_DEBT'
              : 'CASH_PAYOUT'
          : undefined;

        return {
          memberId: mId,
          nrp: String(d.nrp || ''),
          nama: String(d.nama || 'Anggota'),
          nomor_referensi: d.nomor_referensi ? String(d.nomor_referensi) : null,
          satker: d.satker ? String(d.satker) : null,
          tanggal_lahir: d.tanggal_lahir ? String(d.tanggal_lahir) : null,
          memberStatus,
          isExMember,
          settlementId: settlement?.id ?? null,
          settlementDate: settlement?.settlement_date ?? null,
          totalSavingsContribution: toIntRupiah(d.total_savings_contribution, 0),
          totalTransactionContribution: toIntRupiah(d.total_transaction_contribution, 0),
          jasaModalAmount: toIntRupiah(d.jasa_modal_amount, 0),
          jasaUsahaAmount: toIntRupiah(d.jasa_usaha_amount, 0),
          totalShuReceived,
          payoutStatus,
          sisaKliringDeduction,
          netShuPayable,
          ...(exMemberPayoutMode ? { exMemberPayoutMode } : {}),
        };
      })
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
    const totalSisaKliringOffset = memberRows.reduce(
      (s, r) => s + toIntRupiah(r.sisaKliringDeduction, 0),
      0
    );
    const exMembers = memberRows.filter((r) => r.isExMember);
    const exMemberCount = exMembers.length;
    const exMemberShuTotal = exMembers.reduce((s, r) => s + r.totalShuReceived, 0);
    const unpaidAccruedFromDist = memberRows
      .filter((r) => String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE')
      .reduce((s, r) => s + toIntRupiah(r.netShuPayable ?? r.totalShuReceived, 0), 0);
    const shuAccruedPayable =
      unpaidAccruedFromDist > 0
        ? unpaidAccruedFromDist
        : memberRows.some((r) => r.payoutStatus)
          ? 0
          : closing.shu_accrued_payable;
    const { candidateCount: prunedLoansCandidateCount } = countLoanPruningCandidates(
      loansMetaRes.results ?? [],
      fiscalYear
    );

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

    const stampSettings = settingsRow
      ? normalizeRatSettings(settingsRow as Partial<RatShuSettingsD1>, fiscalYear)
      : createDefaultRatSettings(fiscalYear);
    const pendingForStamp = (settlementsRes.results ?? []).filter(
      (s) =>
        Number(s.shu_eligible_year) === fiscalYear &&
        String(s.shu_status || '').toUpperCase() === 'PENDING_RAT'
    );
    const closedMonthlyStamp = extractMonthlyAggStamp(monthlyAggRow);
    const closedPreviewStamp = buildYearEndPreviewStamp({
      fiscalMonthlySummaries: fmsRes.results ?? [],
      syncVersions: normalizeStampSyncVersions(syncRes.results ?? []),
      settingsUpdatedAt:
        settingsRow && settingsRow.updated_at ? String(settingsRow.updated_at) : null,
      settings: stampSettings,
      closingStatus: String(existingClosingRow.status ?? 'CLOSED'),
      closingUpdatedAt: String(
        existingClosingRow.executed_at ?? existingClosingRow.closing_date ?? ''
      ),
      monthlyArchiveCount: closedMonthlyStamp.monthlyArchiveCount,
      monthlyMaxPeriodMonth: closedMonthlyStamp.monthlyMaxPeriodMonth,
      monthlyMaxUpdatedAt: closedMonthlyStamp.monthlyMaxUpdatedAt,
      pendingSettlementCount: pendingForStamp.length,
      pendingSettlementMaxUpdatedAt: pickMaxTimestamp(
        pendingForStamp.map((s) => s.updated_at)
      ),
    });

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
      liquidity,
      realizedCashShu: Math.max(0, closing.net_shu_amount - liquidity.deferredStoreCreditMargin),
      shuDistributionBasis: closing.shu_distribution_basis,
      distributableShuBase: closing.net_shu_amount,
      shuAccruedPayable,
      totalSisaKliringOffset,
      exMemberCount,
      exMemberShuTotal,
      prunedLoansCandidateCount,
      memberSnapshotSource: { source: 'live_recalculation' },
      previewStamp: closedPreviewStamp,
      memberProfilesSkipped: skipMemberProfiles,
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
  const opnameStartIso = `${yearStartDate}T00:00:00.000Z`;
  const opnameEndIso = `${yearEndDate}T23:59:59.999Z`;

  const [
    cfRes,
    salesRes,
    saleItemsRes,
    loansRes,
    anggotaRes,
    memberDepositsRes,
    opnameRes,
    refClosingRow,
    flexibleCreditsRes,
    pendingSettlementsRes,
    fmsRes,
    syncRes,
    monthlyAggRow,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT id, direction, amount, category, reference_id, description,
                transaction_date AS eff_date,
                created_at
         FROM cash_flow
         WHERE transaction_date <= ?
         ORDER BY transaction_date ASC, created_at ASC`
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
         WHERE sale_status = 'completed'
           AND transaction_date <= ?`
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
         FROM sales s
         JOIN sale_items si ON si.sale_id = s.id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE s.sale_status = 'completed'
           AND s.transaction_date >= ? AND s.transaction_date <= ?`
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
        `SELECT id, loan_number, member_id, refinanced_loan_id, topup_settlement_amount,
                amount, principal_amount, cost_price, markup_amount, sisa_pinjaman, status,
                transaction_date, disbursed_at, start_date, approved_at, created_at, notes,
                item_description, remaining_principal, paid_principal, closed_at, closed_reason,
                payment_history_json, monthly_summary_json, yearly_summary_json
         FROM loans`
      )
      .all<
        FiscalLoanQueryRow & {
          sisa_pinjaman: number;
          start_date: string | null;
        }
      >(),
    skipMemberProfiles
      ? Promise.resolve({
          results: [] as Array<{
            id: string;
            nrp: string;
            nama: string;
            tanggal_lahir: string | null;
            nomor_referensi: string | null;
            satker: string | null;
            status: string;
            membership_status: string;
          }>,
        })
      : db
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
    db
      .prepare(
        `SELECT id, member_id, deposit_type_id, deposit_type_code, status, balance,
                monthly_summary_json, yearly_summary_json, created_at
         FROM member_deposits`
      )
      .all<{
        id: string;
        member_id: string;
        deposit_type_id: string;
        deposit_type_code?: string | null;
        status?: string | null;
        balance: number;
        monthly_summary_json?: string | null;
        yearly_summary_json?: string | null;
        created_at?: string | null;
      }>(),
    db
      .prepare(
        `SELECT qty_in, qty_out, unit_cost
         FROM stock_opname_adjustments
         WHERE created_at >= ? AND created_at <= ?`
      )
      .bind(opnameStartIso, opnameEndIso)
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
    db
      .prepare(
        `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                remaining_balance, status, additions_json, installments_json, opened_date, closed_at
         FROM flexible_credits`
      )
      .all<FlexibleCreditSummaryQueryRow>(),
    db
      .prepare(
        `SELECT ms.id, ms.member_id, ms.settlement_date, ms.settlement_type,
                ms.residual_credit_id, ms.shu_eligible_year, ms.shu_status,
                ms.shu_basis_savings_json, ms.shu_basis_usaha_json, ms.updated_at,
                a.nrp AS a_nrp, a.nama AS a_nama, a.nomor_referensi AS a_nomor_referensi,
                a.satker AS a_satker, a.tanggal_lahir AS a_tanggal_lahir,
                a.status AS a_status, a.membership_status AS a_membership_status
         FROM member_settlements ms
         LEFT JOIN anggota a ON a.id = ms.member_id
         WHERE ms.shu_eligible_year = ?
           AND UPPER(COALESCE(ms.shu_status, '')) = 'PENDING_RAT'
         ORDER BY ms.settlement_date ASC, ms.created_at ASC`
      )
      .bind(fiscalYear)
      .all<{
        id: string;
        member_id: string;
        settlement_date: string;
        settlement_type: string | null;
        residual_credit_id: string | null;
        shu_eligible_year: number;
        shu_status: string;
        shu_basis_savings_json: string | null;
        shu_basis_usaha_json: string | null;
        updated_at: string | null;
        a_nrp: string | null;
        a_nama: string | null;
        a_nomor_referensi: string | null;
        a_satker: string | null;
        a_tanggal_lahir: string | null;
        a_status: string | null;
        a_membership_status: string | null;
      }>(),
    db
      .prepare(
        `SELECT period_month, needs_recalc, updated_at
         FROM fiscal_monthly_summaries
         WHERE fiscal_year = ?
         ORDER BY period_month ASC`
      )
      .bind(fiscalYear)
      .all<{ period_month: number; needs_recalc: number; updated_at: string | null }>(),
    db
      .prepare(
        `SELECT table_name, version, updated_at
         FROM sync_versions
         WHERE table_name IN ('anggota', 'member_deposits', 'active_loans', 'flexible_credits')`
      )
      .all<{ table_name: string; version: number; updated_at: string | null }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                COALESCE(MAX(period_month), 0) AS max_period_month,
                MAX(updated_at) AS max_updated_at
         FROM monthly_closings
         WHERE fiscal_year = ?`
      )
      .bind(fiscalYear)
      .first<{ cnt: number; max_period_month: number; max_updated_at: string | null }>(),
  ]);

  // 4 tabel legacy sudah 100% cutover ke 3 Mesin aktif — 0 scan tabel legacy
  const repaymentsRes = { results: [] as Array<{ id: string; loan_id: string; schedule_id: string | null; amount_paid: number; principal_portion: number; margin_portion: number; period_year: number | null; period_month: number | null; transaction_date: string | null; payment_date: string | null; payment_method: string | null; receipt_number: string | null; notes: string | null; created_at: string }> };
  const schedulesRes = { results: [] as Array<{ id: string; target_amount: number; principal_portion: number; margin_portion: number; paid_amount?: number | null; status?: string | null }> };
  const scPayRes = { results: [] as Array<{ id: string; sale_id: string | null; member_id: string | null; amount: number; transaction_date: string | null; period_year: number | null; period_month: number | null; payment_date: string | null; created_at: string; sale_member_id: string | null }> };
  const depositTxRes = { results: [] as Array<{ id: string; member_deposit_id: string; transaction_type: string; amount: number; for_year: number | null; transaction_date: string | null; created_at: string }> };

  // Hitung likuiditas langsung dari dataset yang sudah dimuat (0 double-read sales/sale_items)
  const liquidity = computeAnnualShuLiquidityFromDatasets({
    fiscalYear,
    sales: salesRes.results ?? [],
    saleItems: saleItemsRes.results ?? [],
    flexibleCredits: flexibleCreditsRes.results ?? [],
  });

  const flexYearEndAnalysis = analyzeFlexibleCreditsForPeriod(
    flexibleCreditsRes.results ?? [],
    yearEndDate
  );
  const flexBonYearEnd = flexYearEndAnalysis.byType.BON_TOKO;
  const flexBayarSendiriYearEnd = flexYearEndAnalysis.byType.BAYAR_SENDIRI;
  const flexSisaKliringYearEnd = flexYearEndAnalysis.byType.SISA_KLIRING;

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

  // 2. Pinjaman & Margin Pembiayaan Barang (Mesin 1 JSON + fallback pra-cutover loan_repayments)
  const allLoansRaw = loansRes.results ?? [];
  const anggotaMap = new Map((anggotaRes.results ?? []).map((m) => [m.id, m]));
  const loanMap = new Map<string, (typeof allLoansRaw)[number]>();
  for (const l of allLoansRaw) loanMap.set(l.id, l);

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

  const enrichedCleanedRepayments: FiscalRepaymentQueryRow[] = [];
  const enrichedRepaysByLoan = new Map<string, FiscalRepaymentQueryRow[]>();
  for (const r of cleanedRepayments) {
    const loan = loanMap.get(r.loan_id);
    const sched = r.schedule_id ? scheduleLookup.get(r.schedule_id) : undefined;
    const mMeta = loan?.member_id ? anggotaMap.get(loan.member_id) : undefined;
    const enriched: FiscalRepaymentQueryRow = {
      id: r.id,
      loan_id: r.loan_id,
      schedule_id: r.schedule_id,
      amount_paid: r.amount_paid,
      principal_portion: r.principal_portion,
      margin_portion: r.margin_portion,
      period_year: r.period_year,
      period_month: r.period_month,
      transaction_date: r.transaction_date,
      payment_date: r.payment_date,
      payment_method: r.payment_method,
      receipt_number: r.receipt_number,
      notes: r.notes,
      created_at: r.created_at,
      sched_target_amount: sched?.target_amount ?? null,
      sched_margin_portion: sched?.margin_portion ?? null,
      sched_paid_amount: sched?.paid_amount ?? null,
      sched_status: sched?.status ?? null,
      loan_number: loan?.loan_number ?? null,
      member_id: loan?.member_id ?? null,
      loan_amount: loan?.amount ?? null,
      loan_principal_amount: loan?.principal_amount ?? null,
      loan_cost_price: loan?.cost_price ?? null,
      loan_markup_amount: loan?.markup_amount ?? null,
      loan_item_description: loan?.item_description ?? null,
      loan_status: loan?.status ?? null,
      member_nrp: mMeta?.nrp ?? null,
      member_nama: mMeta?.nama ?? null,
    };
    enrichedCleanedRepayments.push(enriched);
    const list = enrichedRepaysByLoan.get(r.loan_id) ?? [];
    list.push(enriched);
    enrichedRepaysByLoan.set(r.loan_id, list);
  }

  const { byId: engine1ById, engine1LoanIds } = indexEngine1Loans(allLoansRaw);

  let closingLoanReceivable =
    flexBayarSendiriYearEnd.totalRemainingAsOf + flexSisaKliringYearEnd.totalRemainingAsOf;
  for (const loan of allLoansRaw) {
    const info = engine1ById.get(loan.id);
    if (!info) continue;
    closingLoanReceivable += computeSingleLoanRemainingAsOf(
      info,
      enrichedRepaysByLoan.get(loan.id) ?? [],
      yearEndDate
    );
  }

  const marginSummary = collectLoanMarginRealizationsForRange({
    loans: allLoansRaw,
    engine1ById,
    engine1LoanIds,
    cleanedAllRepayments: enrichedCleanedRepayments,
    startDate: yearStartDate,
    endDate: yearEndDate,
  });

  const goodsFinancingMargin = marginSummary.totalLoanMargin;
  const memberMarginMap = new Map<string, number>();
  const memberLoanRepaymentMap = new Map<string, number>();
  for (const item of marginSummary.items) {
    const loan = loanMap.get(item.loanId);
    const memberId = loan?.member_id;
    if (!memberId) continue;
    if (item.paidAmount > 0) {
      memberLoanRepaymentMap.set(
        memberId,
        (memberLoanRepaymentMap.get(memberId) || 0) + item.paidAmount
      );
    }
    if (item.marginPortion > 0) {
      memberMarginMap.set(
        memberId,
        (memberMarginMap.get(memberId) || 0) + item.marginPortion
      );
    }
  }

  // 3. Bon toko s/d 31 Des {fiscalYear} (utamakan Mesin 3 flexible_credits BON_TOKO + fallback arsip pra-cutover)
  const creditByMember = new Map<string, number>();
  for (const s of completedSalesUpToEnd) {
    if (s.member_id && flexBonYearEnd.memberIds.has(s.member_id)) continue;
    if (flexBonYearEnd.refs.has(s.id)) continue;
    const credit = Math.max(0, toIntRupiah(s.paid_credit, 0));
    if (credit <= 0) continue;
    const key = s.member_id || `sale:${s.id}`;
    creditByMember.set(key, (creditByMember.get(key) || 0) + credit);
  }
  const paidScByMember = new Map<string, number>();
  let unlinkedScPaid = 0;
  for (const p of scPayRes.results ?? []) {
    const mKey = p.member_id || p.sale_member_id || '';
    if (mKey && flexBonYearEnd.memberIds.has(mKey)) continue;
    if (p.sale_id && flexBonYearEnd.refs.has(p.sale_id)) continue;
    const pDate = resolveRowEffectiveYmd(p, 'payment_date');
    if (pDate && pDate > yearEndDate) continue;
    const amt = Math.max(0, toIntRupiah(p.amount, 0));
    if (amt <= 0) continue;
    const key = p.member_id || p.sale_member_id || (p.sale_id ? `sale:${p.sale_id}` : '');
    if (key) paidScByMember.set(key, (paidScByMember.get(key) || 0) + amt);
    else unlinkedScPaid += amt;
  }
  let legacyStoreReceivable = 0;
  for (const [key, credit] of creditByMember.entries()) {
    legacyStoreReceivable += Math.max(0, credit - (paidScByMember.get(key) || 0));
  }
  if (creditByMember.size > 0) {
    legacyStoreReceivable = Math.max(0, legacyStoreReceivable - unlinkedScPaid);
  }
  const closingStoreReceivable = flexBonYearEnd.totalRemainingAsOf + legacyStoreReceivable;

  const pendingSettlementByMemberId = new Map<
    string,
    NonNullable<typeof pendingSettlementsRes.results>[number]
  >();
  for (const ms of pendingSettlementsRes.results ?? []) {
    if (!ms.member_id) continue;
    pendingSettlementByMemberId.set(ms.member_id, ms);
  }

  // 4. Simpanan Anggota Aktif s/d 31 Des {fiscalYear} (Mesin 2 JSON + fallback pra-cutover deposit_transactions)
  const activeMembers = (anggotaRes.results ?? []).filter(
    (m) =>
      String(m.status || 'aktif').toLowerCase() === 'aktif' &&
      String(m.membership_status || 'ACTIVE').toUpperCase() === 'ACTIVE'
  );
  const activeMemberIds = new Set(activeMembers.map((m) => m.id));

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

  const endPeriodKey = `${fiscalYear}-12`;
  const memberSavingsMap = new Map<string, number>();
  for (const md of memberDepositsRes.results ?? []) {
    if (skipMemberProfiles) {
      if (
        String(md.status || 'ACTIVE').toUpperCase() !== 'ACTIVE' ||
        pendingSettlementByMemberId.has(md.member_id)
      ) {
        continue;
      }
    } else if (!activeMemberIds.has(md.member_id)) {
      continue;
    }
    const monthlySummary = parseDepositSummaryJson(md.monthly_summary_json);
    const allPeriodKeys = Object.keys(monthlySummary)
      .filter((k) => isValidPeriodKey(k))
      .sort();

    let rawBal = 0;
    if (allPeriodKeys.length > 0) {
      const eligibleKeys = allPeriodKeys.filter((k) => k <= endPeriodKey);
      if (eligibleKeys.length > 0) {
        const latestKey = eligibleKeys[eligibleKeys.length - 1]!;
        rawBal = Math.max(0, toIntRupiah(monthlySummary[latestKey]!.end_bal, 0));
      }
    } else if (mdHasAnyTx.has(md.id)) {
      rawBal = Math.max(0, mdNetById.get(md.id) || 0);
    } else {
      const yearlySummary = parseDepositYearlySummaryJson(md.yearly_summary_json);
      const yearKeys = Object.keys(yearlySummary)
        .filter((y) => /^\d{4}$/.test(y) && Number(y) <= fiscalYear)
        .sort();
      if (yearKeys.length > 0) {
        const latestYear = yearlySummary[yearKeys[yearKeys.length - 1]!]!;
        rawBal = Math.max(0, toIntRupiah(latestYear.end_bal, 0));
      } else {
        const mdDate = extractIsoYmd(md.created_at);
        if (!mdDate || mdDate <= yearEndDate) {
          rawBal = Math.max(0, toIntRupiah(md.balance, 0));
        }
      }
    }

    if (rawBal > 0) {
      memberSavingsMap.set(md.member_id, (memberSavingsMap.get(md.member_id) || 0) + rawBal);
    }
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

  // 6. Kontribusi per anggota (ACTIVE dari snapshot/live + Eks-Anggota PENDING_RAT dari basis terbekukan)
  const activeSisaKliringByMemberId = new Map<string, number>();
  for (const fc of flexibleCreditsRes.results ?? []) {
    if (
      String(fc.credit_type || '').trim().toUpperCase() === 'SISA_KLIRING' &&
      String(fc.status || '').trim().toUpperCase() === 'ACTIVE' &&
      fc.member_id
    ) {
      const rem = Math.max(0, toIntRupiah(fc.remaining_balance, 0));
      if (rem > 0) {
        activeSisaKliringByMemberId.set(
          fc.member_id,
          (activeSisaKliringByMemberId.get(fc.member_id) || 0) + rem
        );
      }
    }
  }

  let memberSnapshotSource: YearEndClosingPreviewD1['memberSnapshotSource'] = {
    source: 'live_recalculation',
  };

  interface MemberShuContributionInput {
    memberId: string;
    nrp: string;
    nama: string;
    nomor_referensi: string | null;
    satker: string | null;
    tanggal_lahir: string | null;
    memberStatus: ShuMemberStatus;
    isExMember: boolean;
    settlementId: string | null;
    settlementDate: string | null;
    activeSisaKliring: number;
    totalSavingsContribution: number;
    totalTransactionContribution: number;
  }

  let memberInputs: MemberShuContributionInput[] = [];
  let usedMonthlyMemberSnapshot = false;

  if (refClosingRow) {
    const mmsRes = skipMemberProfiles
      ? await db
          .prepare(
            `SELECT member_id, member_status, closing_savings_total, ytd_shopping, ytd_loan_margin
             FROM monthly_member_summaries
             WHERE fiscal_year = ? AND period_month = ?`
          )
          .bind(fiscalYear, refClosingRow.period_month)
          .all<Record<string, unknown>>()
      : await db
          .prepare(
            `SELECT mms.*, a.nrp AS a_nrp, a.nama AS a_nama, a.nomor_referensi, a.satker, a.tanggal_lahir
             FROM monthly_member_summaries mms
             LEFT JOIN anggota a ON a.id = mms.member_id
             WHERE mms.fiscal_year = ? AND mms.period_month = ?`
          )
          .bind(fiscalYear, refClosingRow.period_month)
          .all<Record<string, unknown>>();

    const activeSnapshots = (mmsRes.results ?? []).filter((r) => {
      const mId = String(r.member_id || '');
      if (!mId || pendingSettlementByMemberId.has(mId)) return false;
      if (skipMemberProfiles) {
        return String(r.member_status || '').toUpperCase() === 'ACTIVE';
      }
      return (
        String(r.member_status || '').toUpperCase() === 'ACTIVE' &&
        (activeMemberIds.size === 0 || activeMemberIds.has(mId))
      );
    });

    if (activeSnapshots.length > 0) {
      usedMonthlyMemberSnapshot = true;
      memberInputs = activeSnapshots
        .map((r) => {
          const mId = String(r.member_id);
          const totalSavingsContribution = Math.max(0, toIntRupiah(r.closing_savings_total, 0));
          const totalTransactionContribution = Math.max(
            0,
            toIntRupiah(r.ytd_shopping, 0) + toIntRupiah(r.ytd_loan_margin, 0)
          );
          if (skipMemberProfiles) {
            return {
              memberId: mId,
              nrp: '',
              nama: '',
              nomor_referensi: null,
              satker: null,
              tanggal_lahir: null,
              memberStatus: 'ACTIVE' as const,
              isExMember: false,
              settlementId: null,
              settlementDate: null,
              activeSisaKliring: 0,
              totalSavingsContribution,
              totalTransactionContribution,
            };
          }
          const meta = anggotaMap.get(mId);
          return {
            memberId: mId,
            nrp: String(r.member_nrp || r.a_nrp || meta?.nrp || ''),
            nama: String(r.member_name || r.a_nama || meta?.nama || ''),
            nomor_referensi: (r.nomor_referensi ?? meta?.nomor_referensi ?? null) as string | null,
            satker: (r.satker ?? meta?.satker ?? null) as string | null,
            tanggal_lahir: (r.tanggal_lahir ?? meta?.tanggal_lahir ?? null) as string | null,
            memberStatus: 'ACTIVE' as const,
            isExMember: false,
            settlementId: null,
            settlementDate: null,
            activeSisaKliring: 0,
            totalSavingsContribution,
            totalTransactionContribution,
          };
        })
        .filter(
          (m) =>
            !skipMemberProfiles ||
            m.totalSavingsContribution > 0 ||
            m.totalTransactionContribution > 0
        );
      memberSnapshotSource = {
        source: 'monthly_member_summaries',
        fiscalYear,
        periodMonth: toIntRupiah(refClosingRow.period_month, 12),
        cutoffDate: String(refClosingRow.cutoff_date || ''),
      };
    }
  }

  if (!usedMonthlyMemberSnapshot) {
    if (skipMemberProfiles) {
      const contributorIds = new Set<string>([
        ...memberSavingsMap.keys(),
        ...memberPosSalesMap.keys(),
        ...memberMarginMap.keys(),
      ]);
      memberInputs = Array.from(contributorIds)
        .filter((mId) => Boolean(mId) && !pendingSettlementByMemberId.has(mId))
        .map((mId) => ({
          memberId: mId,
          nrp: '',
          nama: '',
          nomor_referensi: null,
          satker: null,
          tanggal_lahir: null,
          memberStatus: 'ACTIVE' as const,
          isExMember: false,
          settlementId: null,
          settlementDate: null,
          activeSisaKliring: 0,
          totalSavingsContribution: memberSavingsMap.get(mId) || 0,
          totalTransactionContribution:
            (memberPosSalesMap.get(mId) || 0) + (memberMarginMap.get(mId) || 0),
        }))
        .filter((m) => m.totalSavingsContribution > 0 || m.totalTransactionContribution > 0);
    } else {
      memberInputs = activeMembers
        .filter((m) => !pendingSettlementByMemberId.has(m.id))
        .map((m) => ({
          memberId: m.id,
          nrp: m.nrp,
          nama: m.nama,
          nomor_referensi: m.nomor_referensi ?? null,
          satker: m.satker ?? null,
          tanggal_lahir: m.tanggal_lahir ?? null,
          memberStatus: 'ACTIVE' as const,
          isExMember: false,
          settlementId: null,
          settlementDate: null,
          activeSisaKliring: 0,
          totalSavingsContribution: memberSavingsMap.get(m.id) || 0,
          totalTransactionContribution:
            (memberPosSalesMap.get(m.id) || 0) + (memberMarginMap.get(m.id) || 0),
        }));
    }
  }

  // Merge eks-anggota yang memiliki member_settlements.shu_status = 'PENDING_RAT' pada fiscalYear
  const seenInputIds = new Set(memberInputs.map((m) => m.memberId));
  for (const ms of pendingSettlementByMemberId.values()) {
    if (seenInputIds.has(ms.member_id)) continue;
    seenInputIds.add(ms.member_id);
    const meta = anggotaMap.get(ms.member_id);
    const activeSisaKliring = activeSisaKliringByMemberId.get(ms.member_id) || 0;
    const rawMemStatus = normalizeShuMemberStatus(
      ms.a_membership_status ?? meta?.membership_status
    );
    const memberStatus: ShuMemberStatus =
      activeSisaKliring > 0 || rawMemStatus === 'RESIGNED_DEBT'
        ? 'RESIGNED_DEBT'
        : 'RESIGNED';

    memberInputs.push({
      memberId: ms.member_id,
      nrp: String(ms.a_nrp || meta?.nrp || ''),
      nama: String(ms.a_nama || meta?.nama || 'Eks-Anggota'),
      nomor_referensi: ms.a_nomor_referensi ?? meta?.nomor_referensi ?? null,
      satker: ms.a_satker ?? meta?.satker ?? null,
      tanggal_lahir: ms.a_tanggal_lahir ?? meta?.tanggal_lahir ?? null,
      memberStatus,
      isExMember: true,
      settlementId: ms.id,
      settlementDate: ms.settlement_date ?? null,
      activeSisaKliring,
      totalSavingsContribution: parseFrozenShuBasisSavingsTotal(ms.shu_basis_savings_json),
      totalTransactionContribution: parseFrozenShuBasisUsahaTotal(ms.shu_basis_usaha_json),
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
      const totalShuReceived = jasaModalAmount + jasaUsahaAmount;

      if (!m.isExMember) {
        return {
          memberId: m.memberId,
          nrp: m.nrp,
          nama: m.nama,
          nomor_referensi: m.nomor_referensi,
          satker: m.satker,
          tanggal_lahir: m.tanggal_lahir,
          memberStatus: m.memberStatus,
          isExMember: false,
          settlementId: null,
          settlementDate: null,
          activeSisaKliring: 0,
          sisaKliringDeduction: 0,
          remainingSisaKliringAfterShu: 0,
          totalSavingsContribution: m.totalSavingsContribution,
          totalTransactionContribution: m.totalTransactionContribution,
          jasaModalAmount,
          jasaUsahaAmount,
          totalShuReceived,
          netShuPayable: totalShuReceived,
        };
      }

      const sisaKliringDeduction =
        m.activeSisaKliring > 0 ? Math.min(totalShuReceived, m.activeSisaKliring) : 0;
      const remainingSisaKliringAfterShu = Math.max(0, m.activeSisaKliring - sisaKliringDeduction);
      const netShuPayable = Math.max(0, totalShuReceived - sisaKliringDeduction);
      const exMemberPayoutMode: ExMemberShuPayoutMode =
        sisaKliringDeduction > 0 && netShuPayable === 0
          ? 'OFFSET_TO_DEBT'
          : exMemberUnclaimedMode === 'ACCRUED_PAYABLE'
            ? 'ACCRUED_PAYABLE'
            : 'CASH_PAYOUT';

      return {
        memberId: m.memberId,
        nrp: m.nrp,
        nama: m.nama,
        nomor_referensi: m.nomor_referensi,
        satker: m.satker,
        tanggal_lahir: m.tanggal_lahir,
        memberStatus: m.memberStatus,
        isExMember: true,
        settlementId: m.settlementId,
        settlementDate: m.settlementDate,
        activeSisaKliring: m.activeSisaKliring,
        sisaKliringDeduction,
        remainingSisaKliringAfterShu,
        totalSavingsContribution: m.totalSavingsContribution,
        totalTransactionContribution: m.totalTransactionContribution,
        jasaModalAmount,
        jasaUsahaAmount,
        totalShuReceived,
        netShuPayable,
        exMemberPayoutMode,
      };
    })
    .sort((a, b) =>
      b.totalShuReceived !== a.totalShuReceived
        ? b.totalShuReceived - a.totalShuReceived
        : a.nama.localeCompare(b.nama, 'id')
    );

  const totalDistributedToMembers = memberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const exMemberRows = memberRows.filter((r) => r.isExMember);
  const activeMemberRows = memberRows.filter((r) => !r.isExMember);
  const exMemberCount = exMemberRows.length;
  const exMemberShuTotal = exMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const totalSisaKliringOffset = exMemberRows.reduce(
    (s, r) => s + toIntRupiah(r.sisaKliringDeduction, 0),
    0
  );
  const exMemberCashOut =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE'
      ? 0
      : exMemberRows.reduce((s, r) => s + toIntRupiah(r.netShuPayable, 0), 0);
  const shuAccruedPayable =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE'
      ? exMemberRows.reduce((s, r) => s + toIntRupiah(r.netShuPayable, 0), 0)
      : 0;
  const activeMembersTotalShu = activeMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);

  const postShuCashBalance =
    settings.payout_method === 'CASH_PAYOUT'
      ? closingCashBalance -
        (exMemberCount === 0 ? allocation.memberShuTotal : activeMembersTotalShu + exMemberCashOut)
      : closingCashBalance - exMemberCashOut;
  const postShuMemberSavings =
    settings.payout_method === 'CREDIT_SAVINGS'
      ? closingMemberSavings + activeMembersTotalShu
      : closingMemberSavings;
  const { candidateCount: prunedLoansCandidateCount } = countLoanPruningCandidates(
    allLoansRaw,
    fiscalYear
  );

  const activeStoreCreditByMember: Record<string, number> = {};
  for (const [mId, bucket] of flexBonYearEnd.byMember.entries()) {
    if (bucket.remainingAsOf > 0) {
      activeStoreCreditByMember[mId] = bucket.remainingAsOf;
    }
  }

  const pendingResults = pendingSettlementsRes.results ?? [];
  const openMonthlyStamp = extractMonthlyAggStamp(monthlyAggRow);
  const previewStamp = buildYearEndPreviewStamp({
    fiscalMonthlySummaries: fmsRes.results ?? [],
    syncVersions: normalizeStampSyncVersions(syncRes.results ?? []),
    settingsUpdatedAt:
      storedSettingsRow && storedSettingsRow.updated_at
        ? String(storedSettingsRow.updated_at)
        : null,
    settings,
    closingStatus: null,
    closingUpdatedAt: null,
    monthlyArchiveCount: openMonthlyStamp.monthlyArchiveCount,
    monthlyMaxPeriodMonth: openMonthlyStamp.monthlyMaxPeriodMonth,
    monthlyMaxUpdatedAt: openMonthlyStamp.monthlyMaxUpdatedAt,
    pendingSettlementCount: pendingResults.length,
    pendingSettlementMaxUpdatedAt: pickMaxTimestamp(pendingResults.map((r) => r.updated_at)),
  });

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
    liquidity,
    realizedCashShu,
    shuDistributionBasis: basis,
    distributableShuBase: allocation.distributableShu,
    shuAccruedPayable,
    totalSisaKliringOffset,
    exMemberCount,
    exMemberShuTotal,
    prunedLoansCandidateCount,
    memberSnapshotSource,
    previewStamp,
    memberProfilesSkipped: skipMemberProfiles,
    activeStoreCreditByMember,
  };
}

function extractMonthlyAggStamp(
  row: { cnt?: number; max_period_month?: number; max_updated_at?: string | null } | null
) {
  return {
    monthlyArchiveCount: Math.max(0, toIntRupiah(row?.cnt, 0)),
    monthlyMaxPeriodMonth: Math.max(0, toIntRupiah(row?.max_period_month, 0)),
    monthlyMaxUpdatedAt:
      row?.max_updated_at !== null && row?.max_updated_at !== undefined
        ? String(row.max_updated_at) || null
        : null,
  };
}

function pickMaxTimestamp(values: Array<string | null | undefined>): string | null {
  let maxVal: string | null = null;
  for (const raw of values) {
    if (raw === null || raw === undefined) continue;
    const val = String(raw);
    if (!val) continue;
    if (maxVal === null || val > maxVal) {
      maxVal = val;
    }
  }
  return maxVal;
}

function normalizeStampSyncVersions(
  rows: Array<{ table_name: string; version: number; updated_at: string | null }>
): { versions: Record<string, number>; updatedAt: Record<string, string> } {
  const versions: Record<string, number> = {};
  const updatedAt: Record<string, string> = {};
  for (const table of STAMP_SYNC_TABLES) {
    versions[table] = 0;
    updatedAt[table] = '';
  }
  for (const row of rows) {
    const tableName = String(row?.table_name || '');
    if (!Object.prototype.hasOwnProperty.call(versions, tableName)) continue;
    const parsedVersion = Number(row.version ?? 0);
    versions[tableName] = Number.isFinite(parsedVersion) ? parsedVersion : 0;
    updatedAt[tableName] = String(row.updated_at ?? '');
  }
  return { versions, updatedAt };
}

export function buildYearEndPreviewStamp(params: BuildYearEndPreviewStampParams): string {
  const fmsPart = [...params.fiscalMonthlySummaries]
    .sort((a, b) => Number(a.period_month) - Number(b.period_month))
    .map(
      (r) =>
        `${Number(r.period_month)}:${Number(r.needs_recalc) !== 0 ? 1 : 0}:${String(r.updated_at || '')}`
    )
    .join(',');

  const syncPart = STAMP_SYNC_TABLES.map((table) => {
    const version = Number(params.syncVersions.versions[table] ?? 0);
    const updatedAt = String(params.syncVersions.updatedAt[table] ?? '');
    return `${table}=${Number.isFinite(version) ? version : 0}@${updatedAt}`;
  }).join(',');

  const s = params.settings;
  const settingsPart = [
    params.settingsUpdatedAt || 'none',
    s.payout_method,
    s.shu_distribution_basis,
    [
      s.reserve_fund_pct,
      s.member_borrower_pct,
      s.member_depositor_pct,
      s.management_fund_pct,
      s.employee_fund_pct,
      s.social_fund_pct,
      s.education_fund_pct,
      s.target_deposit_type_code,
    ].join(','),
  ].join(':');

  const closingPart = `${params.closingStatus || 'OPEN'}:${params.closingUpdatedAt || ''}`;
  const monthlyPart = `${params.monthlyArchiveCount}:${params.monthlyMaxPeriodMonth}:${params.monthlyMaxUpdatedAt || ''}`;
  const pendingPart = `${params.pendingSettlementCount}:${params.pendingSettlementMaxUpdatedAt || ''}`;

  return [
    `fms=[${fmsPart}]`,
    `sync=[${syncPart}]`,
    `rat=[${settingsPart}]`,
    `cls=[${closingPart}]`,
    `mcl=[${monthlyPart}]`,
    `mst=[${pendingPart}]`,
  ].join('|');
}

export async function fetchYearEndPreviewStampsD1(
  db: D1Database,
  fiscalYear: number
): Promise<YearEndPreviewStampsD1> {
  const [fmsRes, syncRes, settingsRow, closingRow, monthlyAggRow, pendingSettlementAggRow] =
    await Promise.all([
      db
        .prepare(
          `SELECT period_month, needs_recalc, updated_at
           FROM fiscal_monthly_summaries
           WHERE fiscal_year = ?
           ORDER BY period_month ASC`
        )
        .bind(fiscalYear)
        .all<{ period_month: number; needs_recalc: number; updated_at: string | null }>(),
      db
        .prepare(
          `SELECT table_name, version, updated_at
           FROM sync_versions
           WHERE table_name IN ('anggota', 'member_deposits', 'active_loans', 'flexible_credits')`
        )
        .all<{ table_name: string; version: number; updated_at: string | null }>(),
      db
        .prepare('SELECT * FROM rat_shu_settings WHERE fiscal_year = ? LIMIT 1')
        .bind(fiscalYear)
        .first<Record<string, unknown>>(),
      db
        .prepare('SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? LIMIT 1')
        .bind(fiscalYear)
        .first<Record<string, unknown>>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt,
                  COALESCE(MAX(period_month), 0) AS max_period_month,
                  MAX(updated_at) AS max_updated_at
           FROM monthly_closings
           WHERE fiscal_year = ?`
        )
        .bind(fiscalYear)
        .first<{ cnt: number; max_period_month: number; max_updated_at: string | null }>(),
      db
        .prepare(
          `SELECT COUNT(*) AS cnt,
                  MAX(updated_at) AS max_updated_at
           FROM member_settlements
           WHERE shu_eligible_year = ?
             AND UPPER(COALESCE(shu_status, '')) = 'PENDING_RAT'`
        )
        .bind(fiscalYear)
        .first<{ cnt: number; max_updated_at: string | null }>(),
    ]);

  const fmsRows = fmsRes.results ?? [];
  const hasDirtyFiscalMonth = fmsRows.some((r) => Number(r.needs_recalc) !== 0);
  const syncVersions = normalizeStampSyncVersions(syncRes.results ?? []);

  const settings = settingsRow
    ? normalizeRatSettings(settingsRow as Partial<RatShuSettingsD1>, fiscalYear)
    : createDefaultRatSettings(fiscalYear);
  const settingsUpdatedAt =
    settingsRow && settingsRow.updated_at ? String(settingsRow.updated_at) : null;

  const closingStatus = closingRow ? String(closingRow.status ?? 'CLOSED') : null;
  const closingUpdatedAt = closingRow
    ? String(closingRow.executed_at ?? closingRow.closing_date ?? '')
    : null;
  const closing =
    closingRow && String(closingRow.status || 'CLOSED').toUpperCase() === 'CLOSED'
      ? mapClosingRecord(closingRow)
      : null;

  const monthlyStamp = extractMonthlyAggStamp(monthlyAggRow);
  const pendingSettlementCount = Math.max(0, toIntRupiah(pendingSettlementAggRow?.cnt, 0));
  const pendingSettlementMaxUpdatedAt =
    pendingSettlementAggRow?.max_updated_at !== null &&
    pendingSettlementAggRow?.max_updated_at !== undefined
      ? String(pendingSettlementAggRow.max_updated_at) || null
      : null;

  const previewStamp = buildYearEndPreviewStamp({
    fiscalMonthlySummaries: fmsRows,
    syncVersions,
    settingsUpdatedAt,
    settings,
    closingStatus,
    closingUpdatedAt,
    monthlyArchiveCount: monthlyStamp.monthlyArchiveCount,
    monthlyMaxPeriodMonth: monthlyStamp.monthlyMaxPeriodMonth,
    monthlyMaxUpdatedAt: monthlyStamp.monthlyMaxUpdatedAt,
    pendingSettlementCount,
    pendingSettlementMaxUpdatedAt,
  });

  return {
    year: fiscalYear,
    previewStamp,
    hasDirtyFiscalMonth,
    settingsUpdatedAt,
    closingStatus,
    closingUpdatedAt,
    monthlyArchiveCount: monthlyStamp.monthlyArchiveCount,
    monthlyMaxPeriodMonth: monthlyStamp.monthlyMaxPeriodMonth,
    monthlyMaxUpdatedAt: monthlyStamp.monthlyMaxUpdatedAt,
    pendingSettlementCount,
    pendingSettlementMaxUpdatedAt,
    settings,
    closing,
    syncVersions,
  };
}

function parseOptionalPreviewNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

export function parseYearEndPreviewOptionsFromUrl(
  url: URL
): { options?: YearEndPreviewOptions; error?: string } {
  const options: YearEndPreviewOptions = {};
  const rawBasis = url.searchParams.get('basis') || url.searchParams.get('shu_distribution_basis');
  if (rawBasis && rawBasis.trim()) {
    const norm = rawBasis.trim().toUpperCase();
    if (norm === 'ACCRUAL' || norm === 'REALIZED_CASH') {
      options.shu_distribution_basis = norm as ShuDistributionBasis;
    } else {
      return { error: 'Parameter basis harus ACCRUAL atau REALIZED_CASH.' };
    }
  }

  const rawPayout = url.searchParams.get('payout_method');
  if (rawPayout && rawPayout.trim()) {
    const norm = rawPayout.trim().toUpperCase();
    if (norm === 'CASH_PAYOUT' || norm === 'CREDIT_SAVINGS') {
      options.payout_method = norm as ShuPayoutMethod;
    }
  }

  const rawTargetDeposit = url.searchParams.get('target_deposit_type_code');
  if (rawTargetDeposit && rawTargetDeposit.trim()) {
    options.target_deposit_type_code = rawTargetDeposit.trim();
  }

  const pctKeys = [
    'reserve_fund_pct',
    'member_borrower_pct',
    'member_depositor_pct',
    'management_fund_pct',
    'employee_fund_pct',
    'social_fund_pct',
    'education_fund_pct',
  ] as const;

  for (const key of pctKeys) {
    const val = parseOptionalPreviewNumber(url.searchParams.get(key));
    if (val !== undefined) {
      options[key] = val;
    }
  }

  const rawSkipProfiles = (url.searchParams.get('skip_member_profiles') || '').trim().toLowerCase();
  if (rawSkipProfiles === '1' || rawSkipProfiles === 'true') {
    options.skipMemberProfiles = true;
  }

  return {
    options: Object.keys(options).length > 0 ? options : undefined,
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
): Promise<{ id: string; code: string; name: string; usage_mode: DepositUsageMode }> {
  const res = await db
    .prepare('SELECT id, code, name, usage_mode, can_be_withdrawn, is_active FROM deposit_types')
    .all<{
      id: string;
      code: string;
      name: string;
      usage_mode?: string | null;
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
    const resolvedCode = exactMatch.code || normalizedTarget;
    return {
      id: exactMatch.id,
      code: resolvedCode,
      name: exactMatch.name || normalizedTarget,
      usage_mode: inferDepositUsageMode(resolvedCode, exactMatch.usage_mode),
    };
  }

  const withdrawable = activeTypes.find((dt) => Number(dt.can_be_withdrawn) === 1);
  if (withdrawable) {
    const resolvedCode = withdrawable.code || DEFAULT_DEPOSIT_CODE;
    return {
      id: withdrawable.id,
      code: resolvedCode,
      name: withdrawable.name,
      usage_mode: inferDepositUsageMode(resolvedCode, withdrawable.usage_mode),
    };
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
  const [flexBonRes, salesRes, payRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                remaining_balance, status, additions_json, installments_json, opened_date, closed_at
         FROM flexible_credits
         WHERE credit_type = 'BON_TOKO'`
      )
      .all<FlexibleCreditSummaryQueryRow>(),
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

  const flexBon = analyzeFlexibleCreditsForPeriod(
    flexBonRes.results ?? [],
    asOfDate
  ).byType.BON_TOKO;

  const out: Record<string, number> = {};
  for (const [mId, bucket] of flexBon.byMember.entries()) {
    if (bucket.remainingAsOf > 0) {
      out[mId] = bucket.remainingAsOf;
    }
  }

  const byMember = new Map<string, number>();
  for (const s of salesRes.results ?? []) {
    if (!s.member_id) continue;
    if (flexBon.memberIds.has(s.member_id) || flexBon.refs.has(s.id)) continue;
    byMember.set(s.member_id, (byMember.get(s.member_id) || 0) + Math.max(0, toIntRupiah(s.paid_credit, 0)));
  }
  for (const p of payRes.results ?? []) {
    const mId = p.member_id || p.sale_member_id;
    if (!mId) continue;
    if (flexBon.memberIds.has(mId) || (p.sale_id && flexBon.refs.has(p.sale_id))) continue;
    byMember.set(mId, (byMember.get(mId) || 0) - Math.max(0, toIntRupiah(p.amount, 0)));
  }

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

  const optionsObj =
    body.options && typeof body.options === 'object' && !Array.isArray(body.options)
      ? (body.options as Record<string, unknown>)
      : {};
  const isOffsetEnabled = Boolean(
    optionsObj.offsetUnpaidStoreCredit ?? body.offsetUnpaidStoreCredit
  );
  const exMemberUnclaimedShuMode = normalizeExMemberUnclaimedShuMode(
    optionsObj.exMemberUnclaimedShuMode ?? body.exMemberUnclaimedShuMode
  );

  const savedSettings = await upsertRatSettingsD1(db, settings);
  const preview = await computeYearEndPreviewD1(db, fiscalYear, {
    ...savedSettings,
    exMemberUnclaimedShuMode,
  });
  if (preview.isClosed) {
    throw new YearEndHttpError(
      409,
      `Tahun buku ${fiscalYear} sudah berstatus CLOSED (terkunci) dan tidak dapat dieksekusi ulang.`
    );
  }

  const bonMap = isOffsetEnabled
    ? optionsObj.activeStoreCreditByMember && typeof optionsObj.activeStoreCreditByMember === 'object'
      ? (optionsObj.activeStoreCreditByMember as Record<string, number>)
      : await getActiveStoreCreditByMemberD1(db, preview.closingDate)
    : {};

  const activeSisaKliringRes = await db
    .prepare(
      `SELECT *
       FROM flexible_credits
       WHERE credit_type = 'SISA_KLIRING'
         AND status = 'ACTIVE'
         AND remaining_balance > 0`
    )
    .all<FlexibleCreditD1Row>();

  const activeSisaKliringByMemberId = new Map<string, FlexibleCreditD1Row>();
  const liveSisaKliringBalanceByMemberId = new Map<string, number>();
  for (const fcRow of activeSisaKliringRes.results ?? []) {
    if (!fcRow.member_id) continue;
    if (!activeSisaKliringByMemberId.has(fcRow.member_id)) {
      activeSisaKliringByMemberId.set(fcRow.member_id, fcRow);
    }
    const rem = Math.max(0, toIntRupiah(fcRow.remaining_balance, 0));
    liveSisaKliringBalanceByMemberId.set(
      fcRow.member_id,
      (liveSisaKliringBalanceByMemberId.get(fcRow.member_id) || 0) + rem
    );
  }

  const effectiveMemberRows: MemberShuPreviewRowD1[] = preview.memberRows.map((row) => {
    const grossShu = Math.max(0, toIntRupiah(row.totalShuReceived, 0));

    if (!row.isExMember) {
      const remainingStoreCredit = isOffsetEnabled
        ? Math.max(0, toIntRupiah(bonMap[row.memberId], 0))
        : 0;
      const bonDeduction = Math.min(grossShu, remainingStoreCredit);
      const netShuPayable = Math.max(0, grossShu - bonDeduction);
      return {
        ...row,
        memberStatus: 'ACTIVE',
        isExMember: false,
        remainingStoreCredit,
        bonDeduction,
        remainingBonAfterShu: Math.max(0, remainingStoreCredit - bonDeduction),
        activeSisaKliring: 0,
        sisaKliringDeduction: 0,
        remainingSisaKliringAfterShu: 0,
        netShuPayable,
        payoutStatus: 'PAID',
      };
    }

    const activeSisaKliring = Math.max(
      0,
      liveSisaKliringBalanceByMemberId.get(row.memberId) ?? toIntRupiah(row.activeSisaKliring, 0)
    );
    const sisaKliringDeduction =
      activeSisaKliring > 0 ? Math.min(grossShu, activeSisaKliring) : 0;
    const remainingSisaKliringAfterShu = Math.max(0, activeSisaKliring - sisaKliringDeduction);
    const netShuPayable = Math.max(0, grossShu - sisaKliringDeduction);
    const exMemberPayoutMode: ExMemberShuPayoutMode =
      sisaKliringDeduction > 0 && netShuPayable === 0
        ? 'OFFSET_TO_DEBT'
        : exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
          ? 'ACCRUED_PAYABLE'
          : 'CASH_PAYOUT';
    const payoutStatus =
      exMemberPayoutMode === 'ACCRUED_PAYABLE' && netShuPayable > 0 ? 'ACCRUED_PAYABLE' : 'PAID';

    return {
      ...row,
      isExMember: true,
      remainingStoreCredit: 0,
      bonDeduction: 0,
      remainingBonAfterShu: 0,
      activeSisaKliring,
      sisaKliringDeduction,
      remainingSisaKliringAfterShu,
      netShuPayable,
      exMemberPayoutMode,
      payoutStatus,
    };
  });

  const activeRows = effectiveMemberRows.filter((r) => !r.isExMember);
  const exMemberRows = effectiveMemberRows.filter((r) => r.isExMember);

  const totalBonOffset = activeRows.reduce((s, r) => s + toIntRupiah(r.bonDeduction, 0), 0);
  const totalSisaKliringOffset = exMemberRows.reduce(
    (s, r) => s + toIntRupiah(r.sisaKliringDeduction, 0),
    0
  );
  const shuAccruedPayable = exMemberRows
    .filter((r) => r.payoutStatus === 'ACCRUED_PAYABLE')
    .reduce((s, r) => s + toIntRupiah(r.netShuPayable, 0), 0);
  const exMemberCashOut = exMemberRows
    .filter((r) => r.payoutStatus === 'PAID')
    .reduce((s, r) => s + toIntRupiah(r.netShuPayable, 0), 0);
  const activeNetTotal = activeRows.reduce(
    (s, r) => s + toIntRupiah(r.netShuPayable ?? r.totalShuReceived, 0),
    0
  );

  const netCashShuOut =
    savedSettings.payout_method === 'CASH_PAYOUT'
      ? exMemberRows.length === 0 && !isOffsetEnabled
        ? preview.memberShuTotal
        : activeNetTotal + exMemberCashOut
      : exMemberCashOut;

  const effectivePostShuCashBalance = preview.closingCashBalance - netCashShuOut;
  const effectivePostShuMemberSavings =
    savedSettings.payout_method === 'CREDIT_SAVINGS'
      ? preview.closingMemberSavings + activeNetTotal
      : preview.closingMemberSavings;
  const effectivePostStoreReceivable = Math.max(0, preview.closingStoreReceivable - totalBonOffset);

  const activeCreditTargets =
    savedSettings.payout_method === 'CREDIT_SAVINGS'
      ? activeRows
          .map((r) => ({
            ...r,
            creditAmount: Math.max(0, toIntRupiah(r.netShuPayable ?? r.totalShuReceived, 0)),
          }))
          .filter((r) => r.creditAmount > 0)
      : [];

  const targetType =
    savedSettings.payout_method === 'CREDIT_SAVINGS' && activeCreditTargets.length > 0
      ? await resolveTargetDepositTypeD1(db, savedSettings.target_deposit_type_code)
      : null;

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
         target_deposit_type_code, payout_method, shu_distribution_basis, shu_accrued_payable,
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
         ?, ?, ?, ?,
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
      shuAccruedPayable,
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
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        row.totalShuReceived,
        row.payoutStatus ?? 'PAID'
      )
  );
  await executeChunkedBatch(db, distStmts, 25);

  // Pelunasan kompensasi Bon Toko ke Mesin 3 (`flexible_credits` BON_TOKO) bila aktif & totalBonOffset > 0
  let settledBonMembersCount = 0;
  if (isOffsetEnabled && totalBonOffset > 0) {
    const bonRows = activeRows.filter((r) => toIntRupiah(r.bonDeduction, 0) > 0);
    const activeBonRes = await db
      .prepare(
        `SELECT *
         FROM flexible_credits
         WHERE credit_type = 'BON_TOKO'
           AND status = 'ACTIVE'
           AND remaining_balance > 0`
      )
      .all<FlexibleCreditD1Row>();

    const activeBonByMemberId = new Map<string, FlexibleCreditD1Row>();
    for (const fcRow of activeBonRes.results ?? []) {
      if (fcRow.member_id && !activeBonByMemberId.has(fcRow.member_id)) {
        activeBonByMemberId.set(fcRow.member_id, fcRow);
      }
    }

    const bonStmts: D1PreparedStatement[] = [];
    let seq = 1;

    for (const r of bonRows) {
      const deduction = toIntRupiah(r.bonDeduction, 0);
      if (deduction <= 0) continue;

      const fcRow = activeBonByMemberId.get(r.memberId);
      if (!fcRow) continue;

      const engineState = hydrateFlexibleCreditFromRow(fcRow);
      const payAmt = Math.min(deduction, engineState.remaining_balance);
      if (payAmt <= 0) continue;

      const receiptNo = `SHU-BON-${fiscalYear}-${String(seq).padStart(4, '0')}`;
      seq += 1;

      const { nextState } = applyFlexibleCreditInstallment(engineState, {
        transactionDate: preview.closingDate,
        amount: payAmt,
        method: 'kompensasi_shu_rat',
        ref: receiptNo,
        notes: `Kompensasi Potong SHU RAT Tahun Buku ${fiscalYear}`,
      });

      bonStmts.push(
        buildUpdateFlexibleCreditEngineStmt(db, fcRow.updated_at, nextState, nowIso)
      );
      settledBonMembersCount += 1;
    }

    if (bonStmts.length > 0) {
      bonStmts.push(buildBumpFlexibleCreditsSyncStmt(db));
      await executeChunkedBatch(db, bonStmts, 25);
    }
  }

  // Auto-offset SHU Eks-Anggota RESIGNED_DEBT ke SISA_KLIRING (0 cash_flow untuk bagian offset)
  let settledSisaKliringCount = 0;
  let upgradedToResignedCount = 0;
  if (totalSisaKliringOffset > 0) {
    const skStmts: D1PreparedStatement[] = [];
    let skSeq = 1;

    for (const r of exMemberRows) {
      const deduction = toIntRupiah(r.sisaKliringDeduction, 0);
      if (deduction <= 0) continue;

      const fcRow = activeSisaKliringByMemberId.get(r.memberId);
      if (!fcRow) continue;

      const engineState = hydrateFlexibleCreditFromRow(fcRow);
      const payAmt = Math.min(deduction, engineState.remaining_balance);
      if (payAmt <= 0) continue;

      const receiptNo = `SHU-SK-${fiscalYear}-${String(skSeq).padStart(4, '0')}`;
      skSeq += 1;

      const { nextState } = applyFlexibleCreditInstallment(engineState, {
        transactionDate: preview.closingDate,
        amount: payAmt,
        method: 'KOMPENSASI_SHU',
        ref: receiptNo,
        notes: `Kompensasi Potong SHU RAT Tahun Buku ${fiscalYear} atas Sisa Kliring`,
      });

      skStmts.push(
        buildUpdateFlexibleCreditEngineStmt(db, fcRow.updated_at, nextState, nowIso)
      );
      settledSisaKliringCount += 1;

      if (nextState.remaining_balance === 0 && nextState.status === 'PAID') {
        skStmts.push(
          db
            .prepare(
              `UPDATE anggota
               SET membership_status = 'RESIGNED',
                   status = 'nonaktif',
                   updated_at = ?
               WHERE id = ?
                 AND membership_status = 'RESIGNED_DEBT'`
            )
            .bind(nowIso, r.memberId)
        );
        r.memberStatus = 'RESIGNED';
        upgradedToResignedCount += 1;
      }
    }

    if (skStmts.length > 0) {
      skStmts.push(buildBumpFlexibleCreditsSyncStmt(db));
      if (upgradedToResignedCount > 0) {
        skStmts.push(bumpSyncVersionStmt(db, 'anggota'));
      }
      await executeChunkedBatch(db, skStmts, 25);
    }
  }

  // Perbarui member_settlements agar eks-anggota tidak pernah muncul ulang pada RAT tahun Y+1
  const settlementUpdateStmts: D1PreparedStatement[] = [];
  for (const r of exMemberRows) {
    if (!r.settlementId) continue;
    const compensated = toIntRupiah(r.sisaKliringDeduction, 0);
    const distributed = toIntRupiah(r.netShuPayable, 0);
    const shuStatus =
      r.exMemberPayoutMode === 'OFFSET_TO_DEBT'
        ? 'COMPENSATED_TO_DEBT'
        : r.payoutStatus === 'ACCRUED_PAYABLE'
          ? 'ACCRUED_PAYABLE'
          : 'DISTRIBUTED';
    const shuPayoutMode = r.exMemberPayoutMode ?? 'CASH_PAYOUT';

    settlementUpdateStmts.push(
      db
        .prepare(
          `UPDATE member_settlements
           SET shu_status = ?,
               shu_closing_id = ?,
               shu_distributed_amount = ?,
               shu_compensated_amount = ?,
               shu_payout_mode = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(shuStatus, closingId, distributed, compensated, shuPayoutMode, nowIso, r.settlementId)
    );
  }
  if (settlementUpdateStmts.length > 0) {
    await executeChunkedBatch(db, settlementUpdateStmts, 25);
  }

  let cashFlowInserted = false;
  let creditedSavingsCount = 0;

  if (preview.memberShuTotal > 0 || netCashShuOut > 0 || activeCreditTargets.length > 0) {
    const fmtRp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');

    if (savedSettings.payout_method === 'CASH_PAYOUT') {
      if (netCashShuOut > 0) {
        const deductionNotes: string[] = [];
        if (isOffsetEnabled && totalBonOffset > 0) {
          deductionNotes.push(`Kompensasi Bon Toko ${fmtRp(totalBonOffset)}`);
        }
        if (totalSisaKliringOffset > 0) {
          deductionNotes.push(`Kompensasi Sisa Kliring ${fmtRp(totalSisaKliringOffset)}`);
        }
        if (shuAccruedPayable > 0) {
          deductionNotes.push(`Titipan SHU Belum Diambil ${fmtRp(shuAccruedPayable)}`);
        }
        const cfDesc =
          deductionNotes.length > 0
            ? `Pembagian SHU Anggota RAT Tahun Buku ${fiscalYear} (Alokasi ${fmtRp(preview.memberShuTotal)} − ${deductionNotes.join(', ')})`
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
            netCashShuOut,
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
      // CREDIT_SAVINGS: hanya mengkreditkan rekening Engine 2 `member_deposits` milik anggota ACTIVE (0 deposit_transactions)
      if (targetType && activeCreditTargets.length > 0) {
        const existingMdsRes = await db
          .prepare(
            `SELECT md.id, md.member_id, md.deposit_type_id,
                    COALESCE(md.deposit_type_code, dt.code) AS deposit_type_code,
                    dt.usage_mode AS dt_usage_mode,
                    md.balance, md.total_in_all_time, md.total_out_all_time,
                    md.last_paid_period, md.custom_monthly_rate,
                    md.status, md.is_terminated,
                    md.monthly_summary_json, md.yearly_summary_json
             FROM member_deposits md
             LEFT JOIN deposit_types dt ON dt.id = md.deposit_type_id
             WHERE md.deposit_type_id = ?`
          )
          .bind(targetType.id)
          .all<MemberDepositEngineRow>();

        const stateByMemberId = new Map<string, DepositEngineState>();
        for (const md of existingMdsRes.results ?? []) {
          stateByMemberId.set(md.member_id, hydrateDepositEngineState(md));
        }

        const createMdStmts: D1PreparedStatement[] = [];
        for (const r of activeCreditTargets) {
          if (!stateByMemberId.has(r.memberId)) {
            const newMdId = crypto.randomUUID();
            stateByMemberId.set(
              r.memberId,
              createDepositEngineState({
                id: newMdId,
                member_id: r.memberId,
                deposit_type_code: targetType.code,
                usage_mode: targetType.usage_mode,
              })
            );
            createMdStmts.push(
              db
                .prepare(
                  `INSERT INTO member_deposits (
                     id, member_id, deposit_type_id, deposit_type_code, balance,
                     total_in_all_time, total_out_all_time, last_paid_period, custom_monthly_rate,
                     status, monthly_summary_json, yearly_summary_json, is_terminated,
                     created_at, updated_at
                   ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, NULL, 'ACTIVE', '{}', '{}', 0, ?, ?)`
                )
                .bind(newMdId, r.memberId, targetType.id, targetType.code, nowIso, nowIso)
            );
          }
        }
        if (createMdStmts.length > 0) {
          await executeChunkedBatch(db, createMdStmts, 25);
        }

        const creditStmts: D1PreparedStatement[] = [];
        const periodKey = `${fiscalYear}-12`;
        for (const r of activeCreditTargets) {
          const currentState = stateByMemberId.get(r.memberId);
          if (!currentState || currentState.status !== 'ACTIVE') continue;
          const refNo = `SHU-RAT-${fiscalYear}-${r.nrp || r.memberId.slice(0, 6)}`;
          const nextState = applyDepositIn(currentState, {
            amount: r.creditAmount,
            periodKey,
            ref: refNo,
            marksCompliancePaid: false,
          });
          creditStmts.push(buildUpdateMemberDepositEngineStmt(db, nextState, nowIso));
          creditedSavingsCount += 1;
        }
        if (creditStmts.length > 0) {
          creditStmts.push(buildBumpMemberDepositsSyncStmt(db));
          await executeChunkedBatch(db, creditStmts, 25);
        }
      }

      // Eks-anggota tidak memiliki rekening simpanan aktif: sisa SHU bersih dibayarkan tunai bila CASH_PAYOUT
      if (exMemberCashOut > 0) {
        await db
          .prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, 'out', ?, 'PEMBAGIAN_SHU_RAT', ?, ?, ?, ?, ?)`
          )
          .bind(
            crypto.randomUUID(),
            exMemberCashOut,
            closingId,
            `Pembagian SHU Tunai Eks-Anggota RAT Tahun Buku ${fiscalYear}`,
            preview.closingDate,
            user.id,
            `${fiscalYear}-12-31T23:59:00.000Z`
          )
          .run();
        cashFlowInserted = true;
      }

      if (creditedSavingsCount > 0) {
        await safeRecalculateDashboardMetrics(db);
      }
    }
  }

  // Pruning arsip monthly_summary_json pada akad pinjaman lunas (tahunan + tahun sebelumnya yang 0 akad aktif)
  const loansForPruningRes = await db
    .prepare(
      `SELECT status, disbursed_at, approved_at, transaction_date, created_at, monthly_summary_json
       FROM loans`
    )
    .all<{
      status: string | null;
      disbursed_at: string | null;
      approved_at: string | null;
      transaction_date: string | null;
      created_at: string | null;
      monthly_summary_json: string | null;
    }>();
  const { candidateYears } = countLoanPruningCandidates(
    loansForPruningRes.results ?? [],
    fiscalYear
  );
  const pruneTargetYears = Array.from(new Set([...candidateYears, fiscalYear])).sort((a, b) => a - b);
  let prunedLoansCount = 0;
  for (const yr of pruneTargetYears) {
    const pruneRes = await pruneArchivedLoanMonthlySummaryInD1(db, yr);
    prunedLoansCount += pruneRes.prunedLoansCount;
  }

  await markFiscalMonthDirtySafe(
    db,
    pickEarliestDate(preview.closingDate, `${fiscalYear}-12-31`),
    nowIso
  );

  const openingMarkerLogged = false;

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
    totalSisaKliringOffset,
    settledSisaKliringCount,
    upgradedToResignedCount,
    shuAccruedPayable,
    prunedLoansCount,
    effectivePostStoreReceivable,
    preview: {
      ...preview,
      postShuCashBalance: effectivePostShuCashBalance,
      postShuMemberSavings: effectivePostShuMemberSavings,
      shuAccruedPayable,
      totalSisaKliringOffset,
      prunedLoansCount,
      isClosed: true,
      closingRecord,
      memberRows: effectiveMemberRows,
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

  if (action === 'preview-stamps') {
    const stamps = await fetchYearEndPreviewStampsD1(db, fiscalYear);
    return jsonResponse(stamps, 200, { 'Cache-Control': 'no-store' });
  }

  if (action === 'preview') {
    const parsed = parseYearEndPreviewOptionsFromUrl(url);
    if (parsed.error) {
      return jsonResponse({ error: parsed.error }, 400);
    }
    const preview = await computeYearEndPreviewD1(db, fiscalYear, parsed.options);
    return jsonResponse({ preview }, 200);
  }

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

    if (action === 'claim_accrued_shu') {
      const memberId = String(body.member_id ?? body.memberId ?? '').trim();
      if (!memberId) {
        return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
      }

      const fiscalYear = Math.trunc(Number(body.fiscal_year ?? body.fiscalYear));
      if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
        return jsonResponse({ error: 'fiscal_year tidak valid (wajib 2000-2100).' }, 400);
      }

      const rawClaimDate = body.claim_date ?? body.claimDate;
      const claimDate =
        typeof rawClaimDate === 'string' && rawClaimDate.trim()
          ? rawClaimDate.trim()
          : getTodayJakartaIso();
      if (!isValidIsoDate(claimDate)) {
        return jsonResponse({ error: 'claim_date harus berformat YYYY-MM-DD yang valid.' }, 400);
      }

      const closingRow = await env.DB.prepare(
        `SELECT id, fiscal_year, closing_date, shu_accrued_payable, status
         FROM fiscal_year_closings
         WHERE fiscal_year = ? AND status = 'CLOSED'
         LIMIT 1`
      )
        .bind(fiscalYear)
        .first<{
          id: string;
          fiscal_year: number;
          closing_date: string;
          shu_accrued_payable: number;
          status: string;
        }>();
      if (!closingRow) {
        return jsonResponse(
          { error: `Tahun buku ${fiscalYear} belum berstatus CLOSED.` },
          404
        );
      }

      const distRow = await env.DB.prepare(
        `SELECT smd.id, smd.closing_id, smd.fiscal_year, smd.member_id,
                smd.total_shu_received, smd.payout_status,
                a.nrp AS member_nrp, a.nama AS member_nama
         FROM shu_member_distributions smd
         LEFT JOIN anggota a ON a.id = smd.member_id
         WHERE smd.closing_id = ? AND smd.member_id = ?
         LIMIT 1`
      )
        .bind(closingRow.id, memberId)
        .first<{
          id: string;
          closing_id: string;
          fiscal_year: number;
          member_id: string;
          total_shu_received: number;
          payout_status: string;
          member_nrp: string | null;
          member_nama: string | null;
        }>();
      if (!distRow) {
        return jsonResponse(
          { error: `Data distribusi SHU anggota untuk tahun buku ${fiscalYear} tidak ditemukan.` },
          404
        );
      }
      if (String(distRow.payout_status || '').trim().toUpperCase() !== 'ACCRUED_PAYABLE') {
        return jsonResponse(
          {
            error: `SHU anggota berstatus "${distRow.payout_status}" dan tidak berstatus ACCRUED_PAYABLE.`,
          },
          409
        );
      }

      const settlementRow = await env.DB.prepare(
        `SELECT id, shu_status, shu_distributed_amount, shu_compensated_amount
         FROM member_settlements
         WHERE member_id = ?
           AND (shu_closing_id = ? OR shu_eligible_year = ?)
         ORDER BY CASE WHEN shu_closing_id = ? THEN 0 ELSE 1 END ASC, created_at DESC
         LIMIT 1`
      )
        .bind(memberId, closingRow.id, fiscalYear, closingRow.id)
        .first<{
          id: string;
          shu_status: string | null;
          shu_distributed_amount: number | null;
          shu_compensated_amount: number | null;
        }>();

      const netPayable =
        settlementRow && toIntRupiah(settlementRow.shu_distributed_amount, 0) > 0
          ? toIntRupiah(settlementRow.shu_distributed_amount, 0)
          : Math.max(
              0,
              toIntRupiah(distRow.total_shu_received, 0) -
                toIntRupiah(settlementRow?.shu_compensated_amount, 0)
            );
      if (netPayable <= 0) {
        return jsonResponse(
          { error: 'Nominal Titipan SHU bersih yang dapat diserahkan adalah Rp 0.' },
          400
        );
      }

      const nowIso = new Date().toISOString();
      const cashFlowId = crypto.randomUUID();
      const cfRefId = settlementRow?.id ?? memberId;
      const memberLabel = [distRow.member_nrp, distRow.member_nama]
        .filter((v) => typeof v === 'string' && v.trim())
        .join(' - ');
      const cfDesc = memberLabel
        ? `Pembayaran Titipan SHU Eks-Anggota Tahun Buku ${fiscalYear} — ${memberLabel}`
        : `Pembayaran Titipan SHU Eks-Anggota Tahun Buku ${fiscalYear}`;

      const claimStmts: D1PreparedStatement[] = [
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'out', ?, 'PEMBAYARAN_TITIPAN_SHU', ?, ?, ?, ?, ?)`
        ).bind(cashFlowId, netPayable, cfRefId, cfDesc, claimDate, data.user.id, nowIso),
        env.DB.prepare(
          `UPDATE shu_member_distributions
           SET payout_status = 'PAID'
           WHERE id = ?
             AND UPPER(COALESCE(payout_status, '')) = 'ACCRUED_PAYABLE'`
        ).bind(distRow.id),
      ];

      if (settlementRow) {
        claimStmts.push(
          env.DB.prepare(
            `UPDATE member_settlements
             SET shu_status = 'DISTRIBUTED',
                 shu_payout_mode = 'CASH_PAYOUT',
                 updated_at = ?
             WHERE id = ?`
          ).bind(nowIso, settlementRow.id)
        );
      }

      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, claimDate, nowIso);
      if (dirtyStmt) {
        claimStmts.push(dirtyStmt);
      }

      await env.DB.batch(claimStmts);

      return jsonResponse(
        {
          success: true,
          claim: {
            fiscal_year: fiscalYear,
            closing_id: closingRow.id,
            member_id: memberId,
            member_nrp: distRow.member_nrp ?? '',
            member_nama: distRow.member_nama ?? 'Eks-Anggota',
            settlement_id: settlementRow?.id ?? null,
            amount_paid: netPayable,
            claim_date: claimDate,
            cash_flow_id: cashFlowId,
            payout_status: 'PAID',
            shu_status: 'DISTRIBUTED',
          },
        },
        200
      );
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
          `SELECT md.id, md.member_id, md.deposit_type_id,
                  COALESCE(md.deposit_type_code, dt.code) AS deposit_type_code,
                  dt.usage_mode AS dt_usage_mode,
                  md.balance, md.total_in_all_time, md.total_out_all_time,
                  md.last_paid_period, md.custom_monthly_rate,
                  md.status, md.is_terminated,
                  md.monthly_summary_json, md.yearly_summary_json
           FROM member_deposits md
           LEFT JOIN deposit_types dt ON dt.id = md.deposit_type_id
           WHERE md.member_id = ? AND md.deposit_type_id = ?
           LIMIT 1`
        )
          .bind(memberId, targetType.id)
          .first<MemberDepositEngineRow>();

        let memberDepositId = existingMd?.id || '';
        let depositState: DepositEngineState;
        if (!existingMd) {
          if (direction === 'DECREASE') {
            return jsonResponse(
              {
                error: `Rekening simpanan ${targetType.name} anggota belum ada atau bersaldo Rp 0 sehingga tidak dapat dikurangi.`,
              },
              400
            );
          }
          memberDepositId = crypto.randomUUID();
          depositState = createDepositEngineState({
            id: memberDepositId,
            member_id: memberId,
            deposit_type_code: targetType.code,
            usage_mode: targetType.usage_mode,
          });
          stmts.push(
            env.DB.prepare(
              `INSERT INTO member_deposits (
                 id, member_id, deposit_type_id, deposit_type_code, balance,
                 total_in_all_time, total_out_all_time, last_paid_period, custom_monthly_rate,
                 status, monthly_summary_json, yearly_summary_json, is_terminated,
                 created_at, updated_at
               ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, NULL, 'ACTIVE', '{}', '{}', 0, ?, ?)`
            ).bind(memberDepositId, memberId, targetType.id, targetType.code, nowIso, nowIso)
          );
        } else {
          depositState = hydrateDepositEngineState(existingMd);
          if (depositState.status !== 'ACTIVE') {
            return jsonResponse(
              { error: `Rekening simpanan ${targetType.name} berstatus CLOSED dan tidak dapat dikoreksi.` },
              400
            );
          }
        }

        const effectivePeriodKey = `${effectiveYear}-01`;
        let nextDepositState: DepositEngineState;
        if (direction === 'INCREASE') {
          nextDepositState = applyDepositIn(depositState, {
            amount: cleanAmount,
            periodKey: effectivePeriodKey,
            ref: cleanRef,
            marksCompliancePaid: false,
          });
        } else {
          if (cleanAmount > depositState.balance) {
            return jsonResponse(
              {
                error: `Nominal pengurangan koreksi (Rp ${cleanAmount.toLocaleString('id-ID')}) melebihi saldo simpanan saat ini (Rp ${depositState.balance.toLocaleString('id-ID')}).`,
              },
              400
            );
          }
          const existingBucket = depositState.monthly_summary[effectivePeriodKey] ?? {
            in: 0,
            out: 0,
            end_bal: depositState.balance,
            paid: false,
            refs: [],
          };
          const refs = existingBucket.refs ? [...existingBucket.refs, cleanRef] : [cleanRef];
          nextDepositState = rebuildDepositSummaries({
            ...depositState,
            monthly_summary: {
              ...depositState.monthly_summary,
              [effectivePeriodKey]: {
                in: existingBucket.in,
                out: existingBucket.out + cleanAmount,
                end_bal: existingBucket.end_bal,
                paid: existingBucket.paid,
                refs,
              },
            },
          });
        }

        stmts.push(
          buildUpdateMemberDepositEngineStmt(env.DB, nextDepositState, nowIso),
          buildBumpMemberDepositsSyncStmt(env.DB)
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
            adjId,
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
      {
        error:
          'Action tidak valid. Gunakan "save_settings", "close", "claim_accrued_shu", atau "prior_adjustment".',
      },
      400
    );
  } catch (err) {
    if (err instanceof YearEndHttpError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    throw err;
  }
};
