import {
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  type DepositMonthlySummaryBucket,
  type DepositYearlySummaryBucket,
} from '../../../src/shared/engines/depositSummaryEngine';
import { isValidPeriodKey } from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import { getEffectivePeriodDateIso, toIntRupiah } from '../../lib/d1Helpers';
import {
  analyzeFlexibleCreditsForPeriod,
  computeShuAccruedPayableAsOf,
  computeSingleLoanRemainingAsOf,
  indexEngine1Loans,
  resolveEngine1EntryEffectiveYmd,
  type FiscalLoanQueryRow,
  type FiscalRepaymentQueryRow,
  type FiscalYearClosingShuQueryRow,
  type FlexibleCreditSummaryQueryRow,
  type TitipanShuCashFlowQueryRow,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

export type MonthlyMemberSummaryStatus = 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';

export interface MemberActiveLoanTypeBreakdown {
  typeId?: string | null;
  typeCode?: string | null;
  typeName: string;
  remaining: number;
}

export interface MonthlyMemberSummaryRowD1 {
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
  closingSisaKliring: number;
  activeLoanTypes: MemberActiveLoanTypeBreakdown[];
  openingStoreCredit: number;
  newStoreCredit: number;
  paidStoreCredit: number;
  closingStoreCredit: number;
  openingFailedDebit: number;
  newFailedDebit: number;
  paidFailedDebit: number;
  closingFailedDebit: number;
  closingTotalReceivables: number;
  monthlyShopping: number;
  ytdShopping: number;
  monthlyLoanMargin: number;
  ytdLoanMargin: number;
}

export interface MonthlyClosingSnapshotD1 {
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
  totalSisaKliringReceivable: number;
  totalStoreCreditReceivable: number;
  totalFailedDebitReceivable: number;
  inventoryValuation: number;
  unpaidSupplierDebt: number;
  shuAccruedPayable: number;
  totalAssets: number;
  totalLiabilities: number;
  initialCapitalAndReserves: number;
  totalEquity: number;
  totalPassiva: number;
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
  memberSummaries: MonthlyMemberSummaryRowD1[];
  rollForwardSource: {
    fiscalYear: number;
    periodMonth: number;
    mode: 'roll_forward' | 'bootstrap';
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function extractDatePart(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function resolveLatestDate(prev: string | undefined, candidate: string): string {
  if (!candidate) return prev || '';
  if (!prev) return candidate;
  return candidate > prev ? candidate : prev;
}

function stripResignedNrpPrefix(nrp?: string | null): string {
  return String(nrp || '')
    .trim()
    .replace(/^\(lama\s*\d+\)\s*/i, '')
    .trim();
}

function isResignedMemberRecord(member: {
  status?: string | null;
  membership_status?: string | null;
}): boolean {
  const mst = String(member.membership_status || '').trim().toUpperCase();
  const st = String(member.status || '').trim().toLowerCase();
  return (
    mst === 'RESIGNED' ||
    mst === 'RESIGNED_DEBT' ||
    st === 'keluar' ||
    (!mst && st === 'nonaktif')
  );
}

function normalizeDepositTypeCode(codeOrName?: string | null): string {
  const raw = String(codeOrName || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'SP' || raw === 'POKOK') return 'POKOK';
  if (raw === 'SW' || raw === 'WAJIB') return 'WAJIB';
  if (raw === 'SB' || raw === 'BELANJA') return 'BELANJA';
  if (
    raw === 'SL' ||
    raw === 'SHR' ||
    raw === 'HARI_RAYA' ||
    raw === 'THR' ||
    raw === 'LEBARAN'
  ) {
    return 'LEBARAN';
  }
  if (raw.includes('POKOK')) return 'POKOK';
  if (raw.includes('WAJIB')) return 'WAJIB';
  if (raw.includes('BELANJA')) return 'BELANJA';
  if (raw.includes('LEBARAN') || raw.includes('HARI RAYA')) return 'LEBARAN';
  return raw;
}

function isOpeningCashFlowCategory(category?: string | null): boolean {
  const norm = String(category || '').toUpperCase().trim();
  return norm === 'SALDO_AWAL_SIMPANAN' || norm.startsWith('SALDO_AWAL');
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
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return norm === 'KLIRING_ANGGOTA_KELUAR';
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

function descriptionContainsClearanceMemberNrp(
  description?: string | null,
  memberNrp?: string | null
): boolean {
  const cleanNrp = stripResignedNrpPrefix(memberNrp);
  if (!cleanNrp || cleanNrp === '-') return false;
  const extracted = extractNrpFromClearanceDescription(description);
  if (extracted && extracted.toLowerCase() === cleanNrp.toLowerCase()) return true;
  const raw = String(description || '').trim();
  if (!raw || raw === '-') return false;
  const header = raw.split('|')[0] || raw;
  const escaped = cleanNrp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^0-9A-Za-z])${escaped}(?:$|[^0-9A-Za-z])`, 'i').test(header);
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
    const idA = String(a.id || '').toLowerCase();
    const idB = String(b.id || '').toLowerCase();
    return idA < idB ? -1 : idA > idB ? 1 : 0;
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

function isClearanceWithdrawalTx(tx: {
  transaction_type?: string | null;
  description?: string | null;
  notes?: string | null;
  reference_no?: string | null;
}): boolean {
  if (String(tx.transaction_type || '').toLowerCase() !== 'withdrawal') return false;
  const desc = String(tx.description || '');
  const notes = String(tx.notes || '');
  const refUpper = String(tx.reference_no || '').trim().toUpperCase();
  const pattern = /kliring|pengunduran\s*diri|clearance|resign|penutupan\s*(rekening|simpanan)/i;
  return (
    pattern.test(desc) ||
    pattern.test(notes) ||
    refUpper.startsWith('CLR-') ||
    refUpper.startsWith('KLR-')
  );
}

function isClearanceLoanRepayment(repay: {
  payment_method?: string | null;
  notes?: string | null;
}): boolean {
  const methodUpper = String(repay.payment_method || '').toUpperCase();
  const notes = String(repay.notes || '');
  return (
    methodUpper.includes('KLIRING') ||
    /kliring|pengunduran\s*diri|net\s*settlement|clearance/i.test(notes)
  );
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

function isOpeningBalanceLoanRecord(loan: {
  loan_number?: string | null;
  notes?: string | null;
}): boolean {
  const loanNumberUpper = String(loan.loan_number || '').trim().toUpperCase();
  if (
    loanNumberUpper.startsWith('SALDO-AWAL-') ||
    loanNumberUpper.startsWith('PINJ-MIGRASI-') ||
    loanNumberUpper.startsWith('LOAN-MIG-')
  ) {
    return true;
  }
  const notesLower = String(loan.notes || '').toLowerCase();
  return (
    notesLower.includes('saldo awal') ||
    notesLower.includes('cut-off') ||
    notesLower.includes('migrasi pinjaman')
  );
}

function filterRedundantLegacyRepayments<
  T extends {
    schedule_id?: unknown;
    payment_method?: unknown;
    receipt_number?: unknown;
    notes?: unknown;
  },
>(repayments: T[]): T[] {
  if (repayments.length === 0) return [];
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

function classifyDepositTxPeriod(
  tx: {
    transaction_type?: string | null;
    for_year?: number | null;
    for_month?: number | null;
    transaction_date?: string | null;
    created_at?: string | null;
  },
  year: number,
  month: number,
  monthStartDate: string,
  monthEndDate: string,
  hasValidMemberRollForward: boolean
): 'before' | 'in_month' | 'after' | 'ignore' {
  const txType = String(tx.transaction_type || 'deposit').toLowerCase();
  if (
    txType === 'deposit' &&
    tx.for_year !== null &&
    tx.for_year !== undefined &&
    tx.for_month !== null &&
    tx.for_month !== undefined
  ) {
    const fy = Number(tx.for_year);
    const fm = Number(tx.for_month);
    if (Number.isInteger(fy) && fy >= 1900 && fy <= 2100 && Number.isInteger(fm) && fm >= 1 && fm <= 12) {
      if (fy < year || (fy === year && fm < month)) return 'before';
      if (fy === year && fm === month) return 'in_month';
      return 'after';
    }
  }

  const effTxDate = extractDatePart(tx.transaction_date) || extractDatePart(tx.created_at);
  if (effTxDate) {
    if (effTxDate < monthStartDate) return 'before';
    if (effTxDate <= monthEndDate) return 'in_month';
    return 'after';
  }

  if (tx.for_year !== null && tx.for_year !== undefined) {
    const fy = Number(tx.for_year);
    const fm = Number(tx.for_month ?? 12);
    if (fy < year || (fy === year && fm < month)) return 'before';
    if (fy === year && fm === month) return 'in_month';
    return 'after';
  }
  return hasValidMemberRollForward ? 'ignore' : 'before';
}

function classifyPeriodRow(
  row: {
    transaction_date?: string | null;
    tx_date?: string | null;
    payment_date?: string | null;
    period_year?: number | null;
    period_month?: number | null;
    created_at?: string | null;
  },
  year: number,
  month: number,
  monthStartDate: string,
  monthEndDate: string,
  preferPeriodOverTxDate: boolean
): 'before' | 'in_month' | 'after' {
  if (preferPeriodOverTxDate && row.period_year !== null && row.period_month !== null) {
    const py = Number(row.period_year);
    const pm = Number(row.period_month);
    if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
      if (py < year || (py === year && pm < month)) return 'before';
      if (py === year && pm === month) return 'in_month';
      return 'after';
    }
  }

  const d =
    extractDatePart(row.transaction_date) ||
    extractDatePart(row.tx_date) ||
    extractDatePart(row.payment_date) ||
    extractDatePart(row.created_at);
  if (d) {
    if (d < monthStartDate) return 'before';
    if (d <= monthEndDate) return 'in_month';
    return 'after';
  }

  if (row.period_year !== null && row.period_month !== null) {
    const py = Number(row.period_year);
    const pm = Number(row.period_month);
    if (Number.isInteger(py) && Number.isInteger(pm)) {
      if (py < year || (py === year && pm < month)) return 'before';
      if (py === year && pm === month) return 'in_month';
      return 'after';
    }
  }
  return 'before';
}

function resolveLoanEffectiveDate(loan: {
  transaction_date?: string | null;
  disbursed_at?: string | null;
  start_date?: string | null;
  created_at?: string | null;
}): string {
  return (
    extractDatePart(loan.transaction_date) ||
    extractDatePart(loan.disbursed_at) ||
    extractDatePart(loan.start_date) ||
    extractDatePart(loan.created_at)
  );
}

function resolveLoanRepaymentEffectiveDate(repay: {
  payment_method?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  transaction_date?: string | null;
  payment_date?: string | null;
  created_at?: string | null;
}): string {
  const method = String(repay.payment_method || '').trim().toUpperCase();
  if (method !== 'POTONG_SIMPANAN_KLIRING' && !isTopupCompensationPaymentMethod(method)) {
    const py = Number(repay.period_year);
    const pm = Number(repay.period_month);
    if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
      return getEffectivePeriodDateIso(py, pm);
    }
  }
  return (
    extractDatePart(repay.transaction_date) ||
    extractDatePart(repay.payment_date) ||
    extractDatePart(repay.created_at)
  );
}

function resolveStoreCreditPaymentEffectiveDate(p: {
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  payment_date?: string | null;
  created_at?: string | null;
}): string {
  const explicitTx = extractDatePart(p.transaction_date);
  if (explicitTx) return explicitTx;
  const py = Number(p.period_year);
  const pm = Number(p.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractDatePart(p.payment_date) || extractDatePart(p.created_at);
}

// ─── Core Roll-Forward Calculator ────────────────────────────────────────────

export interface MonthlyClosingPreloadedDatasets {
  anggota?: Array<{
    id: string;
    nrp: string;
    nama: string;
    satker: string | null;
    nomor_referensi: string | null;
    status: string;
    membership_status: string;
    tgl_keluar_anggota?: string | null;
    updated_at: string | null;
  }>;
  memberSettlements?: Array<{
    member_id: string;
    settlement_date: string | null;
    settlement_type: string | null;
    residual_credit_id: string | null;
  }>;
  clearanceLogs?: Array<{ anggota_id: string; created_at: string }>;
  depositTypes?: Array<{ id: string; code: string; name: string }>;
  memberDeposits?: Array<{
    id: string;
    member_id: string;
    deposit_type_id: string;
    deposit_type_code?: string | null;
    balance: number;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
    status?: string | null;
    is_terminated?: number | null;
    created_at?: string | null;
  }>;
  loans?: Array<{
    id: string;
    loan_number: string | null;
    member_id: string;
    loan_type_id: string | null;
    loan_type_code?: string | null;
    amount: number;
    principal_amount: number;
    sisa_pinjaman: number | null;
    status: string;
    disbursed_at: string | null;
    start_date: string | null;
    approved_at?: string | null;
    transaction_date: string | null;
    created_at: string;
    cost_price: number;
    markup_amount: number;
    notes: string | null;
    remaining_principal?: number | null;
    paid_principal?: number | null;
    closed_at?: string | null;
    closed_reason?: string | null;
    payment_history_json?: string | null;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
  }>;
  loanTypes?: Array<{ id: string; code: string; name: string }>;
  products?: Array<{ id: string; buy_price: number; stock: number; is_active: number }>;
  flexibleCredits?: FlexibleCreditSummaryQueryRow[];
  closedYearClosings?: FiscalYearClosingShuQueryRow[];
  clearanceCfAll?: Array<{
    id: string;
    transaction_date: string | null;
    created_at: string;
    description: string | null;
    category: string;
    reference_id: string | null;
  }>;
}

export interface CalculateMonthlySnapshotOptions {
  skipInventory?: boolean;
  preloaded?: MonthlyClosingPreloadedDatasets;
}

export async function calculateMonthlySnapshotD1(
  db: D1Database,
  year: number,
  month: number,
  options?: CalculateMonthlySnapshotOptions
): Promise<MonthlyClosingSnapshotD1> {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error('Tahun buku tidak valid (wajib 2000-2100).');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Bulan periode harus antara 1 sampai 12.');
  }

  const mm = String(month).padStart(2, '0');
  const monthStartDate = `${year}-${mm}-01`;
  const monthEndDate = getEffectivePeriodDateIso(year, month);
  const yearStartDate = `${year}-01-01`;

  const prevPeriod = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  const [prevClosing, prevMemberRes] = await Promise.all([
    db
      .prepare('SELECT * FROM monthly_closings WHERE fiscal_year = ? AND period_month = ? LIMIT 1')
      .bind(prevPeriod.year, prevPeriod.month)
      .first<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT mms.*, a.satker AS satker, a.nomor_referensi AS nomor_referensi
         FROM monthly_member_summaries mms
         LEFT JOIN anggota a ON a.id = mms.member_id
         WHERE mms.fiscal_year = ? AND mms.period_month = ?`
      )
      .bind(prevPeriod.year, prevPeriod.month)
      .all<Record<string, unknown>>(),
  ]);

  const prevMemberSummaries = prevClosing ? (prevMemberRes.results ?? []) : [];
  const hasPrevClosing = Boolean(prevClosing);
  const hasValidMemberRollForward = Boolean(prevClosing && prevMemberSummaries.length > 0);

  const prevMemberById = new Map<string, Record<string, unknown>>();
  for (const pm of prevMemberSummaries) {
    if (pm.member_id) prevMemberById.set(String(pm.member_id), pm);
  }

  const prevYtdComponentsNonZero = Boolean(
    prevClosing &&
      (toIntRupiah(prevClosing.ytd_revenue, 0) !== 0 ||
        toIntRupiah(prevClosing.ytd_cogs, 0) !== 0 ||
        toIntRupiah(prevClosing.ytd_financing_margin, 0) !== 0 ||
        toIntRupiah(prevClosing.ytd_opname_impact, 0) !== 0 ||
        toIntRupiah(prevClosing.ytd_opex, 0) !== 0)
  );
  const isLegacyZeroedYtdArchive = Boolean(
    prevClosing && toIntRupiah(prevClosing.ytd_net_shu, 0) !== 0 && !prevYtdComponentsNonZero
  );
  const hasValidSameYearYtdRollForward = Boolean(
    month > 1 && prevClosing && !isLegacyZeroedYtdArchive
  );
  const needFullYtdScan = month > 1 && !hasValidSameYearYtdRollForward;

  const rollForwardSource = hasValidMemberRollForward
    ? { fiscalYear: prevPeriod.year, periodMonth: prevPeriod.month, mode: 'roll_forward' as const }
    : { fiscalYear: year, periodMonth: month, mode: 'bootstrap' as const };

  const useMonthlyCfWindowOnly = hasPrevClosing && !needFullYtdScan;
  const useMonthlySalesWindowOnly =
    hasPrevClosing && hasValidMemberRollForward && !needFullYtdScan;

  const cfSql = useMonthlyCfWindowOnly
    ? `SELECT id, transaction_date, created_at, description, category, direction, amount, reference_id
       FROM cash_flow
       WHERE transaction_date >= ? AND transaction_date <= ?
       ORDER BY transaction_date ASC, created_at ASC`
    : hasPrevClosing && needFullYtdScan
      ? `SELECT id, transaction_date, created_at, description, category, direction, amount, reference_id
         FROM cash_flow
         WHERE transaction_date >= ? AND transaction_date <= ?
         ORDER BY transaction_date ASC, created_at ASC`
      : `SELECT id, transaction_date, created_at, description, category, direction, amount, reference_id
         FROM cash_flow
         WHERE transaction_date <= ?
         ORDER BY transaction_date ASC, created_at ASC`;

  const cfBindings = useMonthlyCfWindowOnly
    ? [monthStartDate, monthEndDate]
    : hasPrevClosing && needFullYtdScan
      ? [yearStartDate, monthEndDate]
      : [monthEndDate];

  const salesSql = useMonthlySalesWindowOnly
    ? `SELECT id, sale_number, member_id, total_amount, paid_cash, paid_deposit, paid_credit,
              sale_status, transaction_date, period_year, period_month, created_at
       FROM sales
       WHERE sale_status = 'completed'
         AND transaction_date >= ? AND transaction_date <= ?`
    : hasPrevClosing && hasValidMemberRollForward && needFullYtdScan
      ? `SELECT id, sale_number, member_id, total_amount, paid_cash, paid_deposit, paid_credit,
                sale_status, transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE sale_status = 'completed'
           AND transaction_date >= ? AND transaction_date <= ?`
      : `SELECT id, sale_number, member_id, total_amount, paid_cash, paid_deposit, paid_credit,
                sale_status, transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE sale_status = 'completed'
           AND transaction_date <= ?`;

  const salesBindings = useMonthlySalesWindowOnly
    ? [monthStartDate, monthEndDate]
    : hasPrevClosing && hasValidMemberRollForward && needFullYtdScan
      ? [yearStartDate, monthEndDate]
      : [monthEndDate];

  const skipInventory = Boolean(options?.skipInventory);
  const preloaded = options?.preloaded;
  const opnameRangeStartIso = `${needFullYtdScan ? yearStartDate : monthStartDate}T00:00:00.000Z`;
  const opnameRangeEndIso = `${monthEndDate}T23:59:59.999Z`;

  const [
    cfRes,
    clearanceCfAllRes,
    salesRes,
    anggotaRes,
    memberSettlementsRes,
    clearanceLogsRes,
    depositTypesRes,
    memberDepositsRes,
    loansRes,
    loanTypesRes,
    productsRes,
    unpaidSupplierRow,
    opnameRes,
    flexibleCreditsRes,
    closedYearClosingsRes,
    titipanShuPayoutsRes,
  ] = await Promise.all([
    db.prepare(cfSql).bind(...cfBindings).all<{
      id: string;
      transaction_date: string | null;
      created_at: string;
      description: string | null;
      category: string;
      direction: string;
      amount: number;
      reference_id: string | null;
    }>(),
    preloaded?.clearanceCfAll
      ? Promise.resolve({ results: preloaded.clearanceCfAll })
      : db
          .prepare(
            `SELECT id, transaction_date, created_at, description, category, reference_id
             FROM cash_flow
             WHERE category = 'KLIRING_ANGGOTA_KELUAR'`
          )
          .all<{
            id: string;
            transaction_date: string | null;
            created_at: string;
            description: string | null;
            category: string;
            reference_id: string | null;
          }>(),
    db.prepare(salesSql).bind(...salesBindings).all<{
      id: string;
      sale_number: string | null;
      member_id: string | null;
      total_amount: number;
      paid_cash: number;
      paid_deposit: number;
      paid_credit: number;
      sale_status: string;
      transaction_date: string | null;
      period_year: number | null;
      period_month: number | null;
      created_at: string;
    }>(),
    preloaded?.anggota
      ? Promise.resolve({ results: preloaded.anggota })
      : db
          .prepare(
            `SELECT id, nrp, nama, satker, nomor_referensi, status, membership_status, tgl_keluar_anggota, updated_at
             FROM anggota`
          )
          .all<{
            id: string;
            nrp: string;
            nama: string;
            satker: string | null;
            nomor_referensi: string | null;
            status: string;
            membership_status: string;
            tgl_keluar_anggota?: string | null;
            updated_at: string | null;
          }>(),
    preloaded?.memberSettlements
      ? Promise.resolve({ results: preloaded.memberSettlements })
      : db
          .prepare(
            `SELECT member_id, settlement_date, settlement_type, residual_credit_id
             FROM member_settlements`
          )
          .all<{
            member_id: string;
            settlement_date: string | null;
            settlement_type: string | null;
            residual_credit_id: string | null;
          }>(),
    preloaded?.clearanceLogs
      ? Promise.resolve({ results: preloaded.clearanceLogs })
      : db.prepare('SELECT anggota_id, created_at FROM member_clearance_logs').all<{
          anggota_id: string;
          created_at: string;
        }>(),
    preloaded?.depositTypes
      ? Promise.resolve({ results: preloaded.depositTypes })
      : db.prepare('SELECT id, code, name FROM deposit_types').all<{
          id: string;
          code: string;
          name: string;
        }>(),
    preloaded?.memberDeposits
      ? Promise.resolve({ results: preloaded.memberDeposits })
      : db
          .prepare(
            `SELECT id, member_id, deposit_type_id, deposit_type_code, balance,
                    monthly_summary_json, yearly_summary_json, status, is_terminated, created_at
             FROM member_deposits`
          )
          .all<{
            id: string;
            member_id: string;
            deposit_type_id: string;
            deposit_type_code?: string | null;
            balance: number;
            monthly_summary_json?: string | null;
            yearly_summary_json?: string | null;
            status?: string | null;
            is_terminated?: number | null;
            created_at?: string | null;
          }>(),
    preloaded?.loans
      ? Promise.resolve({ results: preloaded.loans })
      : db
          .prepare(
            `SELECT id, loan_number, member_id, loan_type_id, loan_type_code, amount, principal_amount,
                    sisa_pinjaman, status, disbursed_at, start_date, approved_at, transaction_date,
                    created_at, cost_price, markup_amount, notes,
                    remaining_principal, paid_principal, closed_at, closed_reason,
                    payment_history_json, monthly_summary_json, yearly_summary_json
             FROM loans`
          )
          .all<{
            id: string;
            loan_number: string | null;
            member_id: string;
            loan_type_id: string | null;
            loan_type_code?: string | null;
            amount: number;
            principal_amount: number;
            sisa_pinjaman: number | null;
            status: string;
            disbursed_at: string | null;
            start_date: string | null;
            approved_at?: string | null;
            transaction_date: string | null;
            created_at: string;
            cost_price: number;
            markup_amount: number;
            notes: string | null;
            remaining_principal?: number | null;
            paid_principal?: number | null;
            closed_at?: string | null;
            closed_reason?: string | null;
            payment_history_json?: string | null;
            monthly_summary_json?: string | null;
            yearly_summary_json?: string | null;
          }>(),
    preloaded?.loanTypes
      ? Promise.resolve({ results: preloaded.loanTypes })
      : db.prepare('SELECT id, code, name FROM loan_types').all<{
          id: string;
          code: string;
          name: string;
        }>(),
    skipInventory
      ? Promise.resolve({
          results: [] as Array<{ id: string; buy_price: number; stock: number; is_active: number }>,
        })
      : preloaded?.products
        ? Promise.resolve({ results: preloaded.products })
        : db.prepare('SELECT id, buy_price, stock, is_active FROM products').all<{
            id: string;
            buy_price: number;
            stock: number;
            is_active: number;
          }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) AS unpaid_debt
         FROM purchases
         WHERE LOWER(COALESCE(payment_status, 'paid')) != 'paid'
           AND COALESCE(NULLIF(purchase_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(monthEndDate)
      .first<{ unpaid_debt: number }>(),
    db
      .prepare(
        `SELECT id, qty_in, qty_out, unit_cost, created_at
         FROM stock_opname_adjustments
         WHERE created_at >= ? AND created_at <= ?`
      )
      .bind(opnameRangeStartIso, opnameRangeEndIso)
      .all<{
        id: string;
        qty_in: number;
        qty_out: number;
        unit_cost: number;
        created_at: string;
      }>(),
    preloaded?.flexibleCredits
      ? Promise.resolve({ results: preloaded.flexibleCredits })
      : db
          .prepare(
            `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                    remaining_balance, status, additions_json, installments_json, opened_date, closed_at
             FROM flexible_credits`
          )
          .all<FlexibleCreditSummaryQueryRow>(),
    preloaded?.closedYearClosings
      ? Promise.resolve({ results: preloaded.closedYearClosings })
      : db
          .prepare(
            `SELECT id, fiscal_year, closing_date, shu_accrued_payable, status
             FROM fiscal_year_closings
             WHERE UPPER(COALESCE(status, 'CLOSED')) = 'CLOSED'`
          )
          .all<FiscalYearClosingShuQueryRow>(),
    db
      .prepare(
        `SELECT id, direction, amount, category,
                transaction_date AS eff_date,
                created_at
         FROM cash_flow
         WHERE direction = 'out'
           AND category = 'PEMBAYARAN_TITIPAN_SHU'
           AND transaction_date <= ?`
      )
      .bind(monthEndDate)
      .all<TitipanShuCashFlowQueryRow>(),
  ]);

  // 6 tabel legacy sudah 100% cutover ke 3 Mesin aktif — 0 scan tabel legacy
  const depositTxRes = { results: [] as Array<{ id: string; member_deposit_id: string; transaction_type: string; amount: number; for_year: number | null; for_month: number | null; transaction_date: string | null; description: string | null; reference_no: string | null; notes: string | null; created_at: string }> };
  const repaymentsRes = { results: [] as Array<{ id: string; loan_id: string; schedule_id: string | null; amount_paid: number; principal_portion: number; margin_portion: number; period_year: number | null; period_month: number | null; transaction_date: string | null; payment_date: string | null; payment_method: string | null; receipt_number: string | null; notes: string | null; created_at: string }> };
  const schedulesRes = { results: [] as Array<{ id: string; target_amount: number; principal_portion: number; margin_portion: number }> };
  const scPaymentsRes = { results: [] as Array<{ id: string; sale_id: string | null; member_id: string | null; amount: number; transaction_date: string | null; period_year: number | null; period_month: number | null; payment_date: string | null; created_at: string; sale_member_id: string | null }> };
  const failedDebitTxRes = { results: [] as Array<{ id: string; failed_debit_id: string; member_id: string; tx_type: string; amount: number; tx_date: string | null; transaction_date: string | null; period_year: number | null; period_month: number | null; created_at: string }> };
  const failedDebitsRes = { results: [] as Array<{ id: string; member_id: string; total_principal: number; total_paid: number; remaining_balance: number; status: string; transaction_date: string | null; period_year: number | null; period_month: number | null; created_at: string; updated_at: string }> };

  // ── 1. Arus Kas ──
  const resolveCfEffDate = (r: { transaction_date?: string | null; created_at?: string | null }) =>
    extractDatePart(r.transaction_date) || extractDatePart(r.created_at);

  const cfUpToMonthEnd = deduplicateClearanceRows(
    (cfRes.results ?? []).filter((r) => {
      const d = resolveCfEffDate(r);
      return !d || d <= monthEndDate;
    })
  );
  const cfInMonth = cfUpToMonthEnd.filter((r) => {
    const d = resolveCfEffDate(r);
    return !d || (d >= monthStartDate && d <= monthEndDate);
  });

  const resolveSaleEffDate = (s: {
    transaction_date?: string | null;
    period_year?: number | null;
    period_month?: number | null;
    created_at?: string | null;
  }) => {
    const tx = extractDatePart(s.transaction_date);
    if (tx) return tx;
    const py = Number(s.period_year);
    const pm = Number(s.period_month);
    if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
      return getEffectivePeriodDateIso(py, pm);
    }
    return extractDatePart(s.created_at);
  };

  const completedSalesUpToMonthEnd = (salesRes.results ?? []).filter((s) => {
    if (s.sale_status && String(s.sale_status).toLowerCase() !== 'completed') return false;
    const d = resolveSaleEffDate(s);
    return !d || d <= monthEndDate;
  });
  const completedSalesInMonth = completedSalesUpToMonthEnd.filter((s) => {
    const d = resolveSaleEffDate(s);
    return !d || (d >= monthStartDate && d <= monthEndDate);
  });

  let openingCashBalance = 0;
  let monthlyCashIn = 0;
  let monthlyCashOut = 0;

  if (hasPrevClosing && prevClosing) {
    openingCashBalance = toIntRupiah(prevClosing.closing_cash_balance, 0);
    for (const row of cfInMonth) {
      const amt = toIntRupiah(row.amount, 0);
      if (amt === 0) continue;
      const isOut = String(row.direction || '').toLowerCase() === 'out';
      if (isOpeningCashFlowCategory(row.category)) {
        openingCashBalance += isOut ? -amt : amt;
      } else {
        if (isOut) monthlyCashOut += amt;
        else monthlyCashIn += amt;
      }
    }

    const posCfInMonth = cfInMonth.filter((r) => isPosCashSaleCategory(r.category));
    const hasPosCfWithoutRef = posCfInMonth.some((r) => !r.reference_id);
    const existingPosRefs = new Set(posCfInMonth.map((r) => r.reference_id).filter(Boolean).map(String));
    if (!hasPosCfWithoutRef) {
      for (const s of completedSalesInMonth) {
        const paidCash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (paidCash > 0 && !existingPosRefs.has(s.id)) monthlyCashIn += paidCash;
      }
    }
  } else {
    for (const row of cfUpToMonthEnd) {
      const amt = toIntRupiah(row.amount, 0);
      if (amt === 0) continue;
      const isOut = String(row.direction || '').toLowerCase() === 'out';
      const d = resolveCfEffDate(row);
      const isPrior = d !== '' && d < monthStartDate;
      if (isPrior || isOpeningCashFlowCategory(row.category)) {
        openingCashBalance += isOut ? -amt : amt;
      } else {
        if (isOut) monthlyCashOut += amt;
        else monthlyCashIn += amt;
      }
    }

    const posCfRows = cfUpToMonthEnd.filter((r) => isPosCashSaleCategory(r.category));
    const hasPosCfWithoutRef = posCfRows.some((r) => !r.reference_id);
    const existingPosRefs = new Set(posCfRows.map((r) => r.reference_id).filter(Boolean).map(String));
    if (!hasPosCfWithoutRef) {
      for (const s of completedSalesUpToMonthEnd) {
        const paidCash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (paidCash <= 0 || existingPosRefs.has(s.id)) continue;
        const d = resolveSaleEffDate(s);
        if (d !== '' && d < monthStartDate) openingCashBalance += paidCash;
        else monthlyCashIn += paidCash;
      }
    }
  }

  const closingCashBalance = openingCashBalance + monthlyCashIn - monthlyCashOut;

  // ── 2a. Indeks Simpanan (Mesin 2 monthly_summary_json + fallback pra-cutover deposit_transactions) ──
  const targetPeriod = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;

  const depositTypeCodeById = new Map<string, string>();
  for (const dt of depositTypesRes.results ?? []) {
    depositTypeCodeById.set(dt.id, normalizeDepositTypeCode(dt.code || dt.name));
  }

  const mdById = new Map<string, (NonNullable<typeof memberDepositsRes.results>)[number]>();
  const mdsByMemberId = new Map<string, NonNullable<typeof memberDepositsRes.results>>();
  const engine2DepositById = new Map<
    string,
    {
      monthlySummary: Record<string, DepositMonthlySummaryBucket>;
      yearlySummary: Record<string, DepositYearlySummaryBucket>;
      allPeriodKeys: string[];
      earliestPeriod: string;
    }
  >();
  const engine2DepositIds = new Set<string>();
  const memberHasDepositMutationInMonth = new Set<string>();

  for (const md of memberDepositsRes.results ?? []) {
    mdById.set(md.id, md);
    const list = mdsByMemberId.get(md.member_id) ?? [];
    list.push(md);
    mdsByMemberId.set(md.member_id, list);

    const monthlySummary = parseDepositSummaryJson(md.monthly_summary_json);
    const yearlySummary = parseDepositYearlySummaryJson(md.yearly_summary_json);
    const allPeriodKeys = Object.keys(monthlySummary)
      .filter((k) => isValidPeriodKey(k))
      .sort();

    if (allPeriodKeys.length > 0) {
      const earliestPeriod = allPeriodKeys[0]!;
      engine2DepositIds.add(md.id);
      engine2DepositById.set(md.id, {
        monthlySummary,
        yearlySummary,
        allPeriodKeys,
        earliestPeriod,
      });

      if (targetPeriod >= earliestPeriod) {
        const bucket = monthlySummary[targetPeriod];
        if (
          bucket &&
          md.member_id &&
          (toIntRupiah(bucket.in, 0) > 0 || toIntRupiah(bucket.out, 0) > 0)
        ) {
          memberHasDepositMutationInMonth.add(md.member_id);
        }
      }
    }
  }

  const mdHasAnyTx = new Set<string>();
  const beforeNetByMdId = new Map<string, number>();
  const inMonthInByMdId = new Map<string, number>();
  const inMonthOutByMdId = new Map<string, number>();
  const clearanceTxDateByMember = new Map<string, string>();

  for (const tx of depositTxRes.results ?? []) {
    const mdId = tx.member_deposit_id;
    if (!mdId) continue;
    mdHasAnyTx.add(mdId);
    const md = mdById.get(mdId);
    const mId = md?.member_id || '';
    const txType = String(tx.transaction_type || 'deposit').toLowerCase();

    if (mId && (isClearanceWithdrawalTx(tx) || txType === 'termination')) {
      const cDate = extractDatePart(tx.transaction_date || tx.created_at);
      if (cDate) {
        clearanceTxDateByMember.set(mId, resolveLatestDate(clearanceTxDateByMember.get(mId), cDate));
      }
    }

    const e2 = engine2DepositById.get(mdId);
    if (e2 && targetPeriod >= e2.earliestPeriod) {
      continue;
    }

    const bucket = classifyDepositTxPeriod(
      tx,
      year,
      month,
      monthStartDate,
      monthEndDate,
      hasValidMemberRollForward
    );
    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    const isOut = txType === 'withdrawal' || txType === 'termination';

    if (bucket === 'before') {
      beforeNetByMdId.set(mdId, (beforeNetByMdId.get(mdId) || 0) + (isOut ? -amt : amt));
    } else if (bucket === 'in_month') {
      if (mId && amt > 0) memberHasDepositMutationInMonth.add(mId);
      if (isOut) inMonthOutByMdId.set(mdId, (inMonthOutByMdId.get(mdId) || 0) + amt);
      else inMonthInByMdId.set(mdId, (inMonthInByMdId.get(mdId) || 0) + amt);
    }
  }

  // ── 2b. Pinjaman (Mesin 1 JSON + Deduplikasi Angsuran Pra-Cutover) ──
  const loanTypeMap = new Map<string, { code: string | null; name: string }>();
  for (const lt of loanTypesRes.results ?? []) {
    loanTypeMap.set(lt.id, {
      code: lt.code || null,
      name: (lt.name || lt.code || 'Reguler').trim() || 'Reguler',
    });
  }

  const allLoansRaw = loansRes.results ?? [];
  const { byId: engine1ById, engine1LoanIds } = indexEngine1Loans(
    allLoansRaw as unknown as FiscalLoanQueryRow[]
  );

  const loanMap = new Map<string, (NonNullable<typeof loansRes.results>)[number]>();
  const loansByMemberId = new Map<string, NonNullable<typeof loansRes.results>>();
  for (const l of allLoansRaw) {
    loanMap.set(l.id, l);
    const list = loansByMemberId.get(l.member_id) ?? [];
    list.push(l);
    loansByMemberId.set(l.member_id, list);
  }

  const rawRepaymentsByLoanId = new Map<string, NonNullable<typeof repaymentsRes.results>>();
  for (const r of repaymentsRes.results ?? []) {
    const list = rawRepaymentsByLoanId.get(r.loan_id) ?? [];
    list.push(r);
    rawRepaymentsByLoanId.set(r.loan_id, list);
  }

  const cleanedRepaymentsByLoanId = new Map<string, NonNullable<typeof repaymentsRes.results>>();
  const cleanedRepayments: NonNullable<typeof repaymentsRes.results> = [];
  for (const [lid, list] of rawRepaymentsByLoanId.entries()) {
    const cleaned = filterRedundantLegacyRepayments(list);
    cleanedRepaymentsByLoanId.set(lid, cleaned);
    cleanedRepayments.push(...cleaned);
  }

  const clearanceRepayDateByMember = new Map<string, string>();
  const memberHasLoanActivityInMonth = new Set<string>();
  for (const r of cleanedRepayments) {
    const loan = loanMap.get(r.loan_id);
    const mId = loan?.member_id || '';
    if (!mId) continue;
    const pDate = resolveLoanRepaymentEffectiveDate(r);
    if (isClearanceLoanRepayment(r) && pDate) {
      clearanceRepayDateByMember.set(mId, resolveLatestDate(clearanceRepayDateByMember.get(mId), pDate));
    }
    if (engine1LoanIds.has(r.loan_id)) continue;
    if (toIntRupiah(r.amount_paid, 0) > 0 && (!pDate || (pDate >= monthStartDate && pDate <= monthEndDate))) {
      memberHasLoanActivityInMonth.add(mId);
    }
  }

  for (const l of allLoansRaw) {
    const st = String(l.status || '').toLowerCase();
    if (['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(st)) continue;
    const eff = resolveLoanEffectiveDate(l);
    if (eff && eff >= monthStartDate && eff <= monthEndDate && l.member_id) {
      memberHasLoanActivityInMonth.add(l.member_id);
    }
    const info = engine1ById.get(l.id);
    if (info && info.hasEngine1Json && l.member_id) {
      if (info.paymentHistory.length > 0) {
        for (const entry of info.paymentHistory) {
          if (toIntRupiah(entry.amount, 0) <= 0) continue;
          const pDate = resolveEngine1EntryEffectiveYmd(entry);
          if (!pDate || (pDate >= monthStartDate && pDate <= monthEndDate)) {
            memberHasLoanActivityInMonth.add(l.member_id);
            break;
          }
        }
      } else if (Object.keys(info.monthlySummary).length > 0) {
        const bucket = info.monthlySummary[targetPeriod];
        if (bucket && toIntRupiah(bucket.paid, 0) > 0) {
          memberHasLoanActivityInMonth.add(l.member_id);
        }
      }
    }
  }

  // ── 2c. Bon Toko & Belanja Anggota (utamakan Mesin 3 flexible_credits BON_TOKO) ──
  const flexCreditsRows = flexibleCreditsRes.results ?? [];
  const flexPeriodAnalysis = analyzeFlexibleCreditsForPeriod(
    flexCreditsRows,
    monthEndDate,
    monthStartDate
  );
  const flexBon = flexPeriodAnalysis.byType.BON_TOKO;
  const flexTalangan = flexPeriodAnalysis.byType.DANA_TALANGAN;
  const flexBayarSendiri = flexPeriodAnalysis.byType.BAYAR_SENDIRI;
  const flexSisaKliring = flexPeriodAnalysis.byType.SISA_KLIRING;

  const sisaKliringOpenedDateByMember = new Map<string, string>();
  const sisaKliringClosedInMonthByMember = new Set<string>();
  for (const fc of flexCreditsRows) {
    if (String(fc.credit_type || '').trim().toUpperCase() !== 'SISA_KLIRING') continue;
    const mId = String(fc.member_id || '').trim();
    if (!mId) continue;
    const openedYmd = extractDatePart(fc.opened_date);
    if (openedYmd) {
      sisaKliringOpenedDateByMember.set(
        mId,
        resolveLatestDate(sisaKliringOpenedDateByMember.get(mId), openedYmd)
      );
    }
    const closedYmd = extractDatePart(fc.closed_at);
    if (
      closedYmd &&
      closedYmd >= monthStartDate &&
      closedYmd <= monthEndDate &&
      toIntRupiah(fc.remaining_balance, 0) <= 0
    ) {
      sisaKliringClosedInMonthByMember.add(mId);
    }
  }

  const memberPriorCreditSales = new Map<string, number>();
  const memberNewStoreCreditMap = new Map<string, number>();
  const memberMonthlyShoppingMap = new Map<string, number>();
  const memberYtdShoppingScanMap = new Map<string, number>();
  const memberHasStoreActivityInMonth = new Set<string>();

  for (const [mId, bucket] of flexBon.byMember.entries()) {
    if (bucket.hasInMonthActivity) {
      memberHasStoreActivityInMonth.add(mId);
    }
  }
  for (const [mId, bucket] of flexBayarSendiri.byMember.entries()) {
    if (bucket.hasInMonthActivity) {
      memberHasLoanActivityInMonth.add(mId);
    }
  }
  for (const [mId, bucket] of flexSisaKliring.byMember.entries()) {
    if (bucket.hasInMonthActivity) {
      memberHasLoanActivityInMonth.add(mId);
    }
  }

  const unlinkedPriorCreditSalesBySale = new Map<string, number>();
  let unlinkedNewStoreCredit = 0;

  for (const s of completedSalesUpToMonthEnd) {
    const d = resolveSaleEffDate(s);
    const mId = s.member_id || '';
    const totalAmt = Math.max(0, toIntRupiah(s.total_amount, 0));
    const creditAmt = Math.max(0, toIntRupiah(s.paid_credit, 0));
    const inMonth = !d || (d >= monthStartDate && d <= monthEndDate);
    const isPrior = d !== '' && d < monthStartDate;
    const inYtd = !d || (d >= yearStartDate && d <= monthEndDate);
    const isCoveredByFlexBon = Boolean(
      (mId && flexBon.memberIds.has(mId)) || flexBon.refs.has(s.id)
    );

    if (mId) {
      if (inMonth) {
        if (totalAmt > 0 || (!isCoveredByFlexBon && creditAmt > 0)) {
          memberHasStoreActivityInMonth.add(mId);
        }
        memberMonthlyShoppingMap.set(mId, (memberMonthlyShoppingMap.get(mId) || 0) + totalAmt);
        if (!isCoveredByFlexBon) {
          memberNewStoreCreditMap.set(mId, (memberNewStoreCreditMap.get(mId) || 0) + creditAmt);
        }
      } else if (isPrior && !isCoveredByFlexBon) {
        memberPriorCreditSales.set(mId, (memberPriorCreditSales.get(mId) || 0) + creditAmt);
      }
      if (inYtd) {
        memberYtdShoppingScanMap.set(mId, (memberYtdShoppingScanMap.get(mId) || 0) + totalAmt);
      }
    } else if (creditAmt > 0 && !isCoveredByFlexBon) {
      if (inMonth) unlinkedNewStoreCredit += creditAmt;
      else if (isPrior) {
        unlinkedPriorCreditSalesBySale.set(
          s.id,
          (unlinkedPriorCreditSalesBySale.get(s.id) || 0) + creditAmt
        );
      }
    }
  }

  const memberPriorPaidSc = new Map<string, number>();
  const memberPaidScInMonth = new Map<string, number>();
  let unlinkedPriorPaidSc = 0;
  let unlinkedPaidScInMonth = 0;

  for (const p of scPaymentsRes.results ?? []) {
    const pDate = resolveStoreCreditPaymentEffectiveDate(p);
    if (pDate && pDate > monthEndDate) continue;
    const amt = Math.max(0, toIntRupiah(p.amount, 0));
    if (amt <= 0) continue;

    const isPrior = pDate !== '' && pDate < monthStartDate;
    const isInMonth = !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
    const mId = p.member_id || p.sale_member_id || '';
    if ((mId && flexBon.memberIds.has(mId)) || (p.sale_id && flexBon.refs.has(p.sale_id))) {
      continue;
    }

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

  // ── 2d. Tanggal Kliring Anggota RESIGNED / RESIGNED_DEBT ──
  const settlementByMemberId = new Map<
    string,
    { settlementDate: string; settlementType: string; residualCreditId: string | null }
  >();
  for (const row of memberSettlementsRes.results ?? []) {
    if (!row.member_id) continue;
    const sDate = extractDatePart(row.settlement_date);
    const existing = settlementByMemberId.get(row.member_id);
    if (!existing || (sDate && (!existing.settlementDate || sDate > existing.settlementDate))) {
      settlementByMemberId.set(row.member_id, {
        settlementDate: sDate,
        settlementType: String(row.settlement_type || '').trim().toUpperCase(),
        residualCreditId: row.residual_credit_id ?? null,
      });
    }
  }

  const clearanceLogDateByMember = new Map<string, string>();
  for (const log of clearanceLogsRes.results ?? []) {
    const d = extractDatePart(log.created_at);
    if (log.anggota_id && d) {
      clearanceLogDateByMember.set(
        log.anggota_id,
        resolveLatestDate(clearanceLogDateByMember.get(log.anggota_id), d)
      );
    }
  }

  const allClearanceCfRows = deduplicateClearanceRows(clearanceCfAllRes.results ?? []);
  const anggotaRows = anggotaRes.results ?? [];
  const clearanceDateByMemberId = new Map<string, string>();

  for (const m of anggotaRows) {
    const settlementInfo = settlementByMemberId.get(m.id);
    if (!isResignedMemberRecord(m) && !settlementInfo) continue;

    if (settlementInfo?.settlementDate) {
      clearanceDateByMemberId.set(m.id, settlementInfo.settlementDate);
      continue;
    }

    const fromLog = clearanceLogDateByMember.get(m.id) || '';
    if (fromLog) {
      clearanceDateByMemberId.set(m.id, fromLog);
      continue;
    }

    let fromCf = '';
    for (const cf of allClearanceCfRows) {
      const refMatch = cf.reference_id && cf.reference_id === m.id;
      const nrpMatch = descriptionContainsClearanceMemberNrp(cf.description, m.nrp);
      if (refMatch || nrpMatch) {
        fromCf = resolveLatestDate(fromCf, resolveCfEffDate(cf));
      }
    }
    if (fromCf) {
      clearanceDateByMemberId.set(m.id, fromCf);
      continue;
    }

    const fromTx = clearanceTxDateByMember.get(m.id) || '';
    if (fromTx) {
      clearanceDateByMemberId.set(m.id, fromTx);
      continue;
    }

    const fromRepay = clearanceRepayDateByMember.get(m.id) || '';
    if (fromRepay) {
      clearanceDateByMemberId.set(m.id, fromRepay);
      continue;
    }

    const fromTglKeluar = extractDatePart(m.tgl_keluar_anggota);
    if (fromTglKeluar) {
      clearanceDateByMemberId.set(m.id, fromTglKeluar);
      continue;
    }

    const fromSisaOpened = sisaKliringOpenedDateByMember.get(m.id) || '';
    if (fromSisaOpened) {
      clearanceDateByMemberId.set(m.id, fromSisaOpened);
      continue;
    }

    clearanceDateByMemberId.set(m.id, extractDatePart(m.updated_at) || '');
  }

  // ── 2e. Gagal Debet (Dana Talangan — utamakan Mesin 3 flexible_credits DANA_TALANGAN) ──
  const memberPriorFailedDebitDisb = new Map<string, number>();
  const memberNewFailedDebitInMonth = new Map<string, number>();
  const memberPriorFailedDebitPaid = new Map<string, number>();
  const memberPaidFailedDebitInMonth = new Map<string, number>();
  const memberHasFailedDebitActivityInMonth = new Set<string>();
  const fdIdsWithTx = new Set<string>();

  for (const [mId, bucket] of flexTalangan.byMember.entries()) {
    if (bucket.hasInMonthActivity) {
      memberHasFailedDebitActivityInMonth.add(mId);
    }
  }

  for (const tx of failedDebitTxRes.results ?? []) {
    if (tx.failed_debit_id) fdIdsWithTx.add(tx.failed_debit_id);
    const mId = tx.member_id;
    if (!mId) continue;
    if (
      flexTalangan.memberIds.has(mId) ||
      (tx.failed_debit_id && flexTalangan.legacyIds.has(tx.failed_debit_id))
    ) {
      continue;
    }
    const txType = String(tx.tx_type || '').toLowerCase().trim();
    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    if (amt <= 0) continue;

    const bucket = classifyPeriodRow(tx, year, month, monthStartDate, monthEndDate, true);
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

  for (const fd of failedDebitsRes.results ?? []) {
    if (fdIdsWithTx.has(fd.id)) continue;
    const mId = fd.member_id;
    if (!mId) continue;
    if (flexTalangan.memberIds.has(mId) || flexTalangan.legacyIds.has(fd.id)) {
      continue;
    }
    const principal = Math.max(0, toIntRupiah(fd.total_principal, 0));
    const paid = Math.max(0, toIntRupiah(fd.total_paid, 0));
    if (principal <= 0 && paid <= 0) continue;
    const bucket = classifyPeriodRow(fd, year, month, monthStartDate, monthEndDate, true);
    if (bucket === 'after') continue;
    if (bucket === 'before') {
      if (principal > 0) memberPriorFailedDebitDisb.set(mId, (memberPriorFailedDebitDisb.get(mId) || 0) + principal);
      if (paid > 0) memberPriorFailedDebitPaid.set(mId, (memberPriorFailedDebitPaid.get(mId) || 0) + paid);
    } else {
      memberHasFailedDebitActivityInMonth.add(mId);
      if (principal > 0) memberNewFailedDebitInMonth.set(mId, (memberNewFailedDebitInMonth.get(mId) || 0) + principal);
      if (paid > 0) memberPaidFailedDebitInMonth.set(mId, (memberPaidFailedDebitInMonth.get(mId) || 0) + paid);
    }
  }

  // ── 3. Margin Pembiayaan Barang (Mesin 1 JSON + fallback pra-cutover loan_repayments) ──
  const scheduleLookup = new Map<string, (NonNullable<typeof schedulesRes.results>)[number]>();
  for (const s of schedulesRes.results ?? []) {
    scheduleLookup.set(s.id, s);
  }

  let monthlyFinancingMargin = 0;
  let ytdFinancingMarginScan = 0;
  const memberMonthlyLoanMarginMap = new Map<string, number>();
  const memberYtdLoanMarginScanMap = new Map<string, number>();

  const recordLoanMargin = (memberId: string, marginPortion: number, effDate: string | null) => {
    if (marginPortion <= 0) return;
    const isInMonth = !effDate || (effDate >= monthStartDate && effDate <= monthEndDate);
    ytdFinancingMarginScan += marginPortion;
    if (memberId) {
      memberYtdLoanMarginScanMap.set(
        memberId,
        (memberYtdLoanMarginScanMap.get(memberId) || 0) + marginPortion
      );
    }
    if (isInMonth) {
      monthlyFinancingMargin += marginPortion;
      if (memberId) {
        memberMonthlyLoanMarginMap.set(
          memberId,
          (memberMonthlyLoanMarginMap.get(memberId) || 0) + marginPortion
        );
      }
    }
  };

  for (const loan of allLoansRaw) {
    const info = engine1ById.get(loan.id);
    if (!info || !info.hasEngine1Json) continue;
    const st = String(loan.status || '').trim().toLowerCase();
    if (['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(st)) continue;

    const totalAkad = Math.max(
      0,
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(loan.markup_amount, 0));

    if (info.paymentHistory.length > 0) {
      for (const entry of info.paymentHistory) {
        if (entry.kind === 'KOMPENSASI_TOPUP') continue;
        const methodUpper = String(entry.method || '').trim().toUpperCase();
        const refUpper = String(entry.ref || '').trim().toUpperCase();
        if (
          methodUpper === 'SALDO_AWAL' ||
          methodUpper === 'SALDO_AWAL_MIGRASI' ||
          methodUpper === 'MIGRASI_AWAL' ||
          refUpper.startsWith('KW-MIGRASI/') ||
          isTopupCompensationPaymentMethod(entry.method)
        ) {
          continue;
        }
        const paidAmt = Math.max(0, toIntRupiah(entry.amount, 0));
        if (paidAmt <= 0) continue;

        const pDate = resolveEngine1EntryEffectiveYmd(entry);
        const inTargetRange = needFullYtdScan
          ? !pDate || (pDate >= yearStartDate && pDate <= monthEndDate)
          : !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
        if (!inTargetRange) continue;

        const marginPortion =
          totalAkad > 0 && totalMargin > 0
            ? Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin))
            : 0;
        recordLoanMargin(loan.member_id || '', marginPortion, pDate);
      }
      continue;
    }

    if (totalMargin > 0 && totalAkad > 0 && Object.keys(info.monthlySummary).length > 0) {
      const scanStart = needFullYtdScan ? yearStartDate : monthStartDate;
      const startPeriod = scanStart.slice(0, 7);
      const endPeriod = monthEndDate.slice(0, 7);
      for (const [periodKey, bucket] of Object.entries(info.monthlySummary)) {
        if (!isValidPeriodKey(periodKey) || periodKey < startPeriod || periodKey > endPeriod) {
          continue;
        }
        const paidAmt = Math.max(0, toIntRupiah(bucket.paid, 0));
        if (paidAmt <= 0) continue;
        const pDate = getEffectivePeriodDateIso(
          Number(periodKey.slice(0, 4)),
          Number(periodKey.slice(5, 7))
        );
        if (pDate < scanStart || pDate > monthEndDate) continue;
        const marginPortion = Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin));
        recordLoanMargin(loan.member_id || '', marginPortion, pDate);
      }
    }
  }

  for (const r of cleanedRepayments) {
    if (r.loan_id && engine1LoanIds.has(r.loan_id)) continue;
    const method = String(r.payment_method || '').toUpperCase();
    if (method === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(method)) continue;
    const paidAmt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (paidAmt <= 0) continue;

    const pDate = resolveLoanRepaymentEffectiveDate(r);
    const inTargetRange = needFullYtdScan
      ? !pDate || (pDate >= yearStartDate && pDate <= monthEndDate)
      : !pDate || (pDate >= monthStartDate && pDate <= monthEndDate);
    if (!inTargetRange) continue;

    const loan = loanMap.get(r.loan_id);
    const sched = r.schedule_id ? scheduleLookup.get(r.schedule_id) : undefined;
    const explicitMargin = Math.max(0, toIntRupiah(r.margin_portion, 0));

    let marginPortion = 0;
    if (explicitMargin > 0) {
      marginPortion = explicitMargin;
    } else {
      const portions = calculateRepaymentPortions({
        amountPaid: paidAmt,
        targetAmount: toIntRupiah(sched?.target_amount, paidAmt),
        scheduleMarginPortion: sched?.margin_portion,
        loanCostPrice: loan?.cost_price,
        loanMarkupAmount: loan?.markup_amount,
        loanTotalAmount:
          toIntRupiah(loan?.principal_amount, 0) > 0
            ? toIntRupiah(loan?.principal_amount, 0)
            : toIntRupiah(loan?.amount, 0),
      });
      marginPortion = portions.marginPortion;
    }

    recordLoanMargin(loan?.member_id || '', marginPortion, pDate);
  }

  // ── 4. Susun Member Summaries (3 Status: ACTIVE, RESIGNED_DEBT, RESIGNED) ──
  interface MemberEntrySpec {
    memberId: string;
    memberNrp: string;
    memberName: string;
    satker: string | null;
    nomorReferensi: string | null;
    memberStatus: MonthlyMemberSummaryStatus;
    needsResignationClearance: boolean;
    sisaKliringAtMonthEnd: number;
  }

  const memberSpecs: MemberEntrySpec[] = [];
  const seenMemberIds = new Set<string>();

  for (const m of anggotaRows) {
    seenMemberIds.add(m.id);
    const satker = m.satker ? String(m.satker).trim() : null;
    const nomorReferensi = m.nomor_referensi ? String(m.nomor_referensi).trim() : null;
    const prevMember = prevMemberById.get(m.id);
    const prevLoanOrKliring = prevMember
      ? Math.max(
          toIntRupiah(prevMember.closing_loan, 0),
          toIntRupiah(prevMember.closing_sisa_kliring, 0)
        )
      : 0;
    const prevTotalBalance = prevMember
      ? toIntRupiah(prevMember.closing_savings_total, 0) +
        prevLoanOrKliring +
        toIntRupiah(prevMember.closing_store_credit, 0) +
        toIntRupiah(prevMember.closing_failed_debit, 0)
      : 0;

    const settlementInfo = settlementByMemberId.get(m.id);
    if (!isResignedMemberRecord(m) && !settlementInfo) {
      memberSpecs.push({
        memberId: m.id,
        memberNrp: stripResignedNrpPrefix(m.nrp),
        memberName: String(m.nama || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'ACTIVE',
        needsResignationClearance: false,
        sisaKliringAtMonthEnd: 0,
      });
      continue;
    }

    const cDate = clearanceDateByMemberId.get(m.id) || '';
    if (cDate !== '' && cDate > monthEndDate) {
      memberSpecs.push({
        memberId: m.id,
        memberNrp: stripResignedNrpPrefix(m.nrp),
        memberName: String(m.nama || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'ACTIVE',
        needsResignationClearance: false,
        sisaKliringAtMonthEnd: 0,
      });
      continue;
    }

    const sisaBucket = flexSisaKliring.byMember.get(m.id);
    const sisaKliringAtMonthEnd = Math.max(0, sisaBucket?.remainingAsOf ?? 0);
    const clearedInMonth = cDate !== '' && cDate >= monthStartDate && cDate <= monthEndDate;
    const paidOffSisaKliringInMonth = Boolean(
      (sisaBucket &&
        sisaBucket.remainingAsOf === 0 &&
        (sisaBucket.inMonthPaid > 0 || sisaBucket.beforeRemaining > 0)) ||
        sisaKliringClosedInMonthByMember.has(m.id)
    );
    const hasMonthActivity =
      memberHasDepositMutationInMonth.has(m.id) ||
      memberHasLoanActivityInMonth.has(m.id) ||
      memberHasStoreActivityInMonth.has(m.id) ||
      memberHasFailedDebitActivityInMonth.has(m.id);

    if (sisaKliringAtMonthEnd > 0) {
      memberSpecs.push({
        memberId: m.id,
        memberNrp: stripResignedNrpPrefix(m.nrp),
        memberName: String(m.nama || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'RESIGNED_DEBT',
        needsResignationClearance: true,
        sisaKliringAtMonthEnd,
      });
    } else if (
      clearedInMonth ||
      paidOffSisaKliringInMonth ||
      prevTotalBalance > 0 ||
      hasMonthActivity
    ) {
      memberSpecs.push({
        memberId: m.id,
        memberNrp: stripResignedNrpPrefix(m.nrp),
        memberName: String(m.nama || '').trim(),
        satker,
        nomorReferensi,
        memberStatus: 'RESIGNED',
        needsResignationClearance: true,
        sisaKliringAtMonthEnd: 0,
      });
    }
  }

  if (hasValidMemberRollForward) {
    for (const pm of prevMemberSummaries) {
      const mId = String(pm.member_id || '');
      if (!mId || seenMemberIds.has(mId)) continue;
      const prevLoanOrKliring = Math.max(
        toIntRupiah(pm.closing_loan, 0),
        toIntRupiah(pm.closing_sisa_kliring, 0)
      );
      const prevTotal =
        toIntRupiah(pm.closing_savings_total, 0) +
        prevLoanOrKliring +
        toIntRupiah(pm.closing_store_credit, 0) +
        toIntRupiah(pm.closing_failed_debit, 0);
      if (String(pm.member_status || '').toUpperCase() === 'ACTIVE' && prevTotal > 0) {
        memberSpecs.push({
          memberId: mId,
          memberNrp: stripResignedNrpPrefix(String(pm.member_nrp || '')),
          memberName: String(pm.member_name || ''),
          satker: pm.satker ? String(pm.satker).trim() : null,
          nomorReferensi: pm.nomor_referensi ? String(pm.nomor_referensi).trim() : null,
          memberStatus: 'ACTIVE',
          needsResignationClearance: false,
          sisaKliringAtMonthEnd: 0,
        });
      }
    }
  }

  let activeLoanCount = 0;
  const memberSummaries: MonthlyMemberSummaryRowD1[] = [];

  for (const spec of memberSpecs) {
    const mId = spec.memberId;
    const prevMember = prevMemberById.get(mId);
    const memberMds = mdsByMemberId.get(mId) ?? [];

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
      buckets.POKOK.opening = Math.max(0, toIntRupiah(prevMember?.closing_pokok, 0));
      buckets.WAJIB.opening = Math.max(0, toIntRupiah(prevMember?.closing_wajib, 0));
      buckets.BELANJA.opening = Math.max(0, toIntRupiah(prevMember?.closing_belanja, 0));
      buckets.LEBARAN.opening = Math.max(0, toIntRupiah(prevMember?.closing_lebaran, 0));
    }

    for (const md of memberMds) {
      const code =
        normalizeDepositTypeCode(md.deposit_type_code) ||
        depositTypeCodeById.get(md.deposit_type_id) ||
        '';
      if (code !== 'POKOK' && code !== 'WAJIB' && code !== 'BELANJA' && code !== 'LEBARAN') continue;
      const b = buckets[code];
      const e2 = engine2DepositById.get(md.id);

      if (e2 && targetPeriod >= e2.earliestPeriod) {
        const monthBucket = e2.monthlySummary[targetPeriod];
        b.inAmt += monthBucket ? Math.max(0, toIntRupiah(monthBucket.in, 0)) : 0;
        b.outAmt += monthBucket ? Math.max(0, toIntRupiah(monthBucket.out, 0)) : 0;

        if (!hasValidMemberRollForward) {
          const priorKeys = e2.allPeriodKeys.filter((k) => k < targetPeriod);
          if (priorKeys.length > 0) {
            b.opening += Math.max(
              0,
              toIntRupiah(e2.monthlySummary[priorKeys[priorKeys.length - 1]!]!.end_bal, 0)
            );
          } else if (mdHasAnyTx.has(md.id)) {
            b.opening += Math.max(0, beforeNetByMdId.get(md.id) || 0);
          }
        }
        continue;
      }

      if (!hasValidMemberRollForward) {
        if (mdHasAnyTx.has(md.id)) {
          b.opening += beforeNetByMdId.get(md.id) || 0;
          b.inAmt += inMonthInByMdId.get(md.id) || 0;
          b.outAmt += inMonthOutByMdId.get(md.id) || 0;
        } else {
          const yearlySummary = parseDepositYearlySummaryJson(md.yearly_summary_json);
          const yearKeys = Object.keys(yearlySummary)
            .filter((y) => /^\d{4}$/.test(y) && Number(y) < year)
            .sort();
          if (yearKeys.length > 0) {
            b.opening += Math.max(
              0,
              toIntRupiah(yearlySummary[yearKeys[yearKeys.length - 1]!]!.end_bal, 0)
            );
          } else if (!e2) {
            const mdDate = extractDatePart(md.created_at);
            if (!mdDate || mdDate <= monthEndDate) {
              b.opening += Math.max(0, toIntRupiah(md.balance, 0));
            }
          }
        }
      } else {
        b.inAmt += inMonthInByMdId.get(md.id) || 0;
        b.outAmt += inMonthOutByMdId.get(md.id) || 0;
      }
    }

    for (const key of ['POKOK', 'WAJIB', 'BELANJA', 'LEBARAN'] as const) {
      const b = buckets[key];
      b.opening = Math.max(0, Math.round(b.opening));
      b.inAmt = Math.max(0, Math.round(b.inAmt));
      b.outAmt = Math.max(0, Math.round(b.outAmt));
      if (spec.needsResignationClearance) {
        const netBefore = Math.max(0, b.opening + b.inAmt - b.outAmt);
        if (netBefore > 0) b.outAmt += netBefore;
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

    // Loans
    const memberLoans = (loansByMemberId.get(mId) ?? []).filter((l) => {
      const st = String(l.status || '').toLowerCase();
      return !['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(st);
    });

    let openingLoan = hasValidMemberRollForward
      ? Math.max(0, toIntRupiah(prevMember?.closing_loan, 0))
      : 0;
    let newLoan = 0;
    let paidLoan = 0;
    let bootstrapClosingLoan = 0;
    let memberActiveLoans = 0;
    let memberEligibleLoanCount = 0;
    const activeLoanTypeMap = new Map<string, MemberActiveLoanTypeBreakdown>();

    for (const loan of memberLoans) {
      const effectiveDate =
        resolveLoanEffectiveDate(loan) || extractDatePart(loan.approved_at);
      if (effectiveDate && effectiveDate > monthEndDate) continue;

      memberEligibleLoanCount += 1;
      const st = String(loan.status || '').toLowerCase();
      const isClosedStatus = ['paid_off', 'completed', 'lunas', 'paid', 'settled'].includes(st);
      const principal = Math.max(
        0,
        toIntRupiah(loan.principal_amount, 0) > 0
          ? toIntRupiah(loan.principal_amount, 0)
          : toIntRupiah(loan.amount, 0)
      );
      const loanRepays = cleanedRepaymentsByLoanId.get(loan.id) ?? [];
      const isOpeningLoan = isOpeningBalanceLoanRecord(loan);
      const engine1Info = engine1ById.get(loan.id);

      let paidBeforeStart = 0;
      let paidInMonth = 0;
      let paidAfterEnd = 0;
      let remainingAtMonthEnd = 0;

      if (engine1Info && engine1Info.hasEngine1Json) {
        if (engine1Info.paymentHistory.length > 0) {
          for (const entry of engine1Info.paymentHistory) {
            const amt = Math.max(0, toIntRupiah(entry.amount, 0));
            if (amt <= 0) continue;
            const pDate = resolveEngine1EntryEffectiveYmd(entry);
            if (pDate) {
              if (pDate < monthStartDate) paidBeforeStart += amt;
              else if (pDate <= monthEndDate) paidInMonth += amt;
              else paidAfterEnd += amt;
            } else {
              paidInMonth += amt;
            }
          }
        } else if (Object.keys(engine1Info.monthlySummary).length > 0) {
          for (const [periodKey, bucket] of Object.entries(engine1Info.monthlySummary)) {
            if (!isValidPeriodKey(periodKey)) continue;
            const amt = Math.max(0, toIntRupiah(bucket.paid, 0));
            if (amt <= 0) continue;
            if (periodKey < targetPeriod) paidBeforeStart += amt;
            else if (periodKey === targetPeriod) paidInMonth += amt;
            else paidAfterEnd += amt;
          }
        }
        remainingAtMonthEnd = computeSingleLoanRemainingAsOf(
          engine1Info,
          loanRepays as unknown as FiscalRepaymentQueryRow[],
          monthEndDate
        );
      } else {
        for (const r of loanRepays) {
          const amt = Math.max(0, toIntRupiah(r.amount_paid, 0));
          if (amt <= 0) continue;
          const pDate = resolveLoanRepaymentEffectiveDate(r);
          if (pDate) {
            if (pDate < monthStartDate) paidBeforeStart += amt;
            else if (pDate <= monthEndDate) paidInMonth += amt;
            else paidAfterEnd += amt;
          } else {
            const bucket = classifyPeriodRow(r, year, month, monthStartDate, monthEndDate, true);
            if (bucket === 'before') paidBeforeStart += amt;
            else if (bucket === 'in_month') paidInMonth += amt;
            else paidAfterEnd += amt;
          }
        }

        const currentRem = isClosedStatus ? 0 : Math.max(0, toIntRupiah(loan.sisa_pinjaman, 0));
        remainingAtMonthEnd = Math.min(
          principal || currentRem + paidAfterEnd,
          currentRem + paidAfterEnd
        );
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
          openingLoan += Math.min(
            principal || remainingAtMonthEnd + paidInMonth,
            remainingAtMonthEnd + paidInMonth
          );
        }
        bootstrapClosingLoan += remainingAtMonthEnd;
      }

      if (remainingAtMonthEnd > 0) {
        memberActiveLoans += 1;
        const typeId = loan.loan_type_id || null;
        const mappedLt = typeId ? loanTypeMap.get(typeId) : undefined;
        const resolvedTypeName =
          mappedLt?.name ||
          (toIntRupiah(loan.cost_price, 0) > 0 || toIntRupiah(loan.markup_amount, 0) > 0
            ? 'Pembiayaan Barang'
            : 'Reguler');
        const resolvedTypeCode = mappedLt?.code ?? loan.loan_type_code ?? null;
        const existingType = activeLoanTypeMap.get(resolvedTypeName);
        if (existingType) existingType.remaining += remainingAtMonthEnd;
        else {
          activeLoanTypeMap.set(resolvedTypeName, {
            typeId,
            typeCode: resolvedTypeCode,
            typeName: resolvedTypeName,
            remaining: remainingAtMonthEnd,
          });
        }
      }
    }

    // Mesin 3 Pinjaman Bergulir: BAYAR_SENDIRI & SISA_KLIRING masuk ke komponen piutang pinjaman
    const flexLoanBuckets: Array<{
      bucket: ReturnType<typeof flexBayarSendiri.byMember.get>;
      typeCode: 'BAYAR_SENDIRI' | 'SISA_KLIRING';
      typeName: string;
    }> = [
      {
        bucket: flexBayarSendiri.byMember.get(mId),
        typeCode: 'BAYAR_SENDIRI',
        typeName: 'Pinjaman Bayar Sendiri (Piutang Bergulir)',
      },
      {
        bucket: flexSisaKliring.byMember.get(mId),
        typeCode: 'SISA_KLIRING',
        typeName: 'Sisa Kliring Anggota Keluar',
      },
    ];
    for (const entry of flexLoanBuckets) {
      const b = entry.bucket;
      if (!b) continue;
      memberEligibleLoanCount += 1;
      newLoan += b.inMonthAdded;
      paidLoan += b.inMonthPaid;
      if (!hasValidMemberRollForward) {
        openingLoan += b.beforeRemaining;
        bootstrapClosingLoan += b.remainingAsOf;
      }
      if (b.remainingAsOf > 0) {
        memberActiveLoans += 1;
        const existingType = activeLoanTypeMap.get(entry.typeName);
        if (existingType) existingType.remaining += b.remainingAsOf;
        else {
          activeLoanTypeMap.set(entry.typeName, {
            typeId: null,
            typeCode: entry.typeCode,
            typeName: entry.typeName,
            remaining: b.remainingAsOf,
          });
        }
      }
    }

    let closingLoan = hasValidMemberRollForward
      ? Math.max(0, Math.round(openingLoan + newLoan - paidLoan))
      : Math.max(0, Math.round(bootstrapClosingLoan));
    let closingSisaKliring = 0;
    let activeLoanTypes: MemberActiveLoanTypeBreakdown[] = [];

    if (spec.memberStatus === 'RESIGNED_DEBT') {
      const sisaKliring = spec.sisaKliringAtMonthEnd;
      const nonKliringResidual = Math.max(0, Math.round(openingLoan + newLoan - paidLoan - sisaKliring));
      if (nonKliringResidual > 0) {
        paidLoan += nonKliringResidual;
      }
      closingSisaKliring = sisaKliring;
      closingLoan = sisaKliring;
      activeLoanCount += 1;
      activeLoanTypes = [
        {
          typeId: null,
          typeCode: 'SISA_KLIRING',
          typeName: 'Sisa Kliring Anggota Keluar',
          remaining: sisaKliring,
        },
      ];
    } else if (spec.needsResignationClearance) {
      const residual = Math.max(0, Math.round(openingLoan + newLoan - paidLoan));
      if (residual > 0) paidLoan += residual;
      closingLoan = 0;
      closingSisaKliring = 0;
      activeLoanTypes = [];
    } else {
      if (memberActiveLoans > 0) {
        activeLoanCount += memberActiveLoans;
      } else if (closingLoan > 0 && memberEligibleLoanCount === 0) {
        activeLoanCount += 1;
      }
      activeLoanTypes =
        closingLoan <= 0
          ? []
          : Array.from(activeLoanTypeMap.values()).sort((a, b) => b.remaining - a.remaining);
    }

    // Store credit (utamakan Mesin 3 BON_TOKO bila anggota sudah memakai flexible_credits)
    const flexBonMember = flexBon.byMember.get(mId);
    const hasFlexBonMember = flexBon.memberIds.has(mId);
    const openingStoreCredit = hasValidMemberRollForward
      ? Math.max(0, toIntRupiah(prevMember?.closing_store_credit, 0))
      : hasFlexBonMember
        ? Math.max(0, flexBonMember?.beforeRemaining ?? 0)
        : Math.max(
            0,
            Math.round((memberPriorCreditSales.get(mId) || 0) - (memberPriorPaidSc.get(mId) || 0))
          );
    const newStoreCredit = hasFlexBonMember
      ? Math.max(0, flexBonMember?.inMonthAdded ?? 0)
      : Math.round(memberNewStoreCreditMap.get(mId) || 0);
    let paidStoreCredit = hasFlexBonMember
      ? Math.max(0, flexBonMember?.inMonthPaid ?? 0)
      : Math.round(memberPaidScInMonth.get(mId) || 0);
    let closingStoreCredit = hasValidMemberRollForward || !hasFlexBonMember
      ? Math.max(0, Math.round(openingStoreCredit + newStoreCredit - paidStoreCredit))
      : Math.max(0, flexBonMember?.remainingAsOf ?? 0);
    if (spec.needsResignationClearance) {
      const residual = Math.max(0, Math.round(openingStoreCredit + newStoreCredit - paidStoreCredit));
      if (residual > 0) paidStoreCredit += residual;
      closingStoreCredit = 0;
    }

    // Failed debit (utamakan Mesin 3 DANA_TALANGAN bila anggota sudah memakai flexible_credits)
    const flexFdMember = flexTalangan.byMember.get(mId);
    const hasFlexFdMember = flexTalangan.memberIds.has(mId);
    const openingFailedDebit = hasValidMemberRollForward
      ? Math.max(0, toIntRupiah(prevMember?.closing_failed_debit, 0))
      : hasFlexFdMember
        ? Math.max(0, flexFdMember?.beforeRemaining ?? 0)
        : Math.max(
            0,
            Math.round(
              (memberPriorFailedDebitDisb.get(mId) || 0) -
                (memberPriorFailedDebitPaid.get(mId) || 0)
            )
          );
    const newFailedDebit = hasFlexFdMember
      ? Math.max(0, flexFdMember?.inMonthAdded ?? 0)
      : Math.round(memberNewFailedDebitInMonth.get(mId) || 0);
    let paidFailedDebit = hasFlexFdMember
      ? Math.max(0, flexFdMember?.inMonthPaid ?? 0)
      : Math.round(memberPaidFailedDebitInMonth.get(mId) || 0);
    let closingFailedDebit = hasValidMemberRollForward || !hasFlexFdMember
      ? Math.max(0, Math.round(openingFailedDebit + newFailedDebit - paidFailedDebit))
      : Math.max(0, flexFdMember?.remainingAsOf ?? 0);
    if (spec.needsResignationClearance) {
      const residual = Math.max(0, Math.round(openingFailedDebit + newFailedDebit - paidFailedDebit));
      if (residual > 0) paidFailedDebit += residual;
      closingFailedDebit = 0;
    }

    const monthlyShopping = Math.round(memberMonthlyShoppingMap.get(mId) || 0);
    const monthlyLoanMargin = Math.round(memberMonthlyLoanMarginMap.get(mId) || 0);

    const ytdShopping =
      month === 1
        ? monthlyShopping
        : hasValidMemberRollForward && hasValidSameYearYtdRollForward
          ? toIntRupiah(prevMember?.ytd_shopping, 0) + monthlyShopping
          : Math.round(memberYtdShoppingScanMap.get(mId) || 0);

    const ytdLoanMargin =
      month === 1
        ? monthlyLoanMargin
        : hasValidMemberRollForward && hasValidSameYearYtdRollForward
          ? toIntRupiah(prevMember?.ytd_loan_margin, 0) + monthlyLoanMargin
          : Math.round(memberYtdLoanMarginScanMap.get(mId) || 0);

    memberSummaries.push({
      memberId: mId,
      memberNrp: spec.memberNrp,
      memberName: spec.memberName,
      satker: spec.satker,
      nomorReferensi: spec.nomorReferensi,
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
      closingSisaKliring,
      activeLoanTypes,
      openingStoreCredit,
      newStoreCredit,
      paidStoreCredit,
      closingStoreCredit,
      openingFailedDebit,
      newFailedDebit,
      paidFailedDebit,
      closingFailedDebit,
      closingTotalReceivables: closingLoan + closingStoreCredit + closingFailedDebit,
      monthlyShopping,
      ytdShopping,
      monthlyLoanMargin,
      ytdLoanMargin,
    });
  }

  memberSummaries.sort((a, b) => {
    const nrpCmp = a.memberNrp.localeCompare(b.memberNrp, undefined, { numeric: true, sensitivity: 'base' });
    if (nrpCmp !== 0) return nrpCmp;
    const nameCmp = a.memberName.localeCompare(b.memberName, undefined, { sensitivity: 'base' });
    if (nameCmp !== 0) return nameCmp;
    return a.memberId.localeCompare(b.memberId);
  });

  const savingsPokok = memberSummaries.reduce((acc, m) => acc + m.closingPokok, 0);
  const savingsWajib = memberSummaries.reduce((acc, m) => acc + m.closingWajib, 0);
  const savingsBelanja = memberSummaries.reduce((acc, m) => acc + m.closingBelanja, 0);
  const savingsLebaran = memberSummaries.reduce((acc, m) => acc + m.closingLebaran, 0);
  const totalSavingsBalance = memberSummaries.reduce((acc, m) => acc + m.closingSavingsTotal, 0);
  const totalLoanReceivable = memberSummaries.reduce((acc, m) => acc + m.closingLoan, 0);
  const totalSisaKliringReceivable = memberSummaries.reduce((acc, m) => acc + m.closingSisaKliring, 0);
  const memberStoreCreditTotal = memberSummaries.reduce((acc, m) => acc + m.closingStoreCredit, 0);
  const totalFailedDebitReceivable = memberSummaries.reduce((acc, m) => acc + m.closingFailedDebit, 0);

  let unlinkedStoreCreditReceivable = 0;
  if (hasValidMemberRollForward && prevClosing) {
    const prevMemberScSum = prevMemberSummaries.reduce(
      (acc, pm) => acc + toIntRupiah(pm.closing_store_credit, 0),
      0
    );
    const prevUnlinkedSc = Math.max(
      0,
      toIntRupiah(prevClosing.total_store_credit_receivable, 0) - prevMemberScSum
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

  // ── 5. Valuasi Inventori & Hutang Supplier ──
  const buyPriceMap = new Map<string, number>();
  let inventoryValuation = 0;
  for (const p of productsRes.results ?? []) {
    buyPriceMap.set(p.id, Math.max(0, toIntRupiah(p.buy_price, 0)));
    if (Number(p.is_active) === 0) continue;
    inventoryValuation += Math.max(0, toIntRupiah(p.stock, 0)) * Math.max(0, toIntRupiah(p.buy_price, 0));
  }
  const unpaidSupplierDebt = Math.max(0, toIntRupiah(unpaidSupplierRow?.unpaid_debt, 0));

  // ── 6. Kinerja Usaha & SHU Bulan M vs YTD ──
  const salesYtd = completedSalesUpToMonthEnd.filter((s) => {
    const d = resolveSaleEffDate(s);
    return !d || (d >= yearStartDate && d <= monthEndDate);
  });

  const monthlySaleIds = new Set(completedSalesInMonth.map((s) => s.id));
  const ytdSaleIds = salesYtd.map((s) => s.id);
  const monthlyRevenue = completedSalesInMonth.reduce((sum, s) => sum + toIntRupiah(s.total_amount, 0), 0);
  const ytdRevenueScan = needFullYtdScan
    ? salesYtd.reduce((sum, s) => sum + toIntRupiah(s.total_amount, 0), 0)
    : 0;

  const targetSaleIdsForCogs = needFullYtdScan ? ytdSaleIds : Array.from(monthlySaleIds);
  let monthlyCogs = 0;
  let ytdCogsScan = 0;

  if (targetSaleIdsForCogs.length > 0) {
    const CHUNK = 80;
    for (let i = 0; i < targetSaleIdsForCogs.length; i += CHUNK) {
      const slice = targetSaleIdsForCogs.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const siRes = await db
        .prepare(
          `SELECT sale_id, product_id, qty, buy_price
           FROM sale_items
           WHERE sale_id IN (${placeholders})`
        )
        .bind(...slice)
        .all<{ sale_id: string; product_id: string | null; qty: number; buy_price: number }>();

      for (const si of siRes.results ?? []) {
        const qty = Math.max(0, toIntRupiah(si.qty, 0));
        const directBuy = toIntRupiah(si.buy_price, 0);
        const unitBuy =
          directBuy > 0
            ? directBuy
            : si.product_id
              ? buyPriceMap.get(si.product_id) ?? 0
              : 0;
        const itemCost = qty * unitBuy;
        ytdCogsScan += itemCost;
        if (monthlySaleIds.has(si.sale_id)) {
          monthlyCogs += itemCost;
        }
      }
    }
  }

  let monthlyOpnameImpact = 0;
  let ytdOpnameImpactScan = 0;
  for (const adj of opnameRes.results ?? []) {
    const d = extractDatePart(adj.created_at);
    if (d && (d < yearStartDate || d > monthEndDate)) continue;
    const netVal = (toIntRupiah(adj.qty_in, 0) - toIntRupiah(adj.qty_out, 0)) * toIntRupiah(adj.unit_cost, 0);
    if (needFullYtdScan) ytdOpnameImpactScan += netVal;
    if (!d || (d >= monthStartDate && d <= monthEndDate)) monthlyOpnameImpact += netVal;
  }

  let monthlyOpex = 0;
  let ytdOpexScan = 0;
  for (const r of cfUpToMonthEnd) {
    if (String(r.direction || '').toLowerCase() !== 'out') continue;
    if (String(r.category || '').trim().toLowerCase() !== 'beban_operasional') continue;
    const d = resolveCfEffDate(r);
    if (d && (d < yearStartDate || d > monthEndDate)) continue;
    const amt = Math.max(0, toIntRupiah(r.amount, 0));
    if (needFullYtdScan) ytdOpexScan += amt;
    if (!d || (d >= monthStartDate && d <= monthEndDate)) monthlyOpex += amt;
  }

  const ytdRevenue =
    month === 1
      ? monthlyRevenue
      : hasValidSameYearYtdRollForward && prevClosing
        ? toIntRupiah(prevClosing.ytd_revenue, 0) + monthlyRevenue
        : ytdRevenueScan;
  const ytdCogs =
    month === 1
      ? monthlyCogs
      : hasValidSameYearYtdRollForward && prevClosing
        ? toIntRupiah(prevClosing.ytd_cogs, 0) + monthlyCogs
        : ytdCogsScan;
  const ytdFinancingMargin =
    month === 1
      ? monthlyFinancingMargin
      : hasValidSameYearYtdRollForward && prevClosing
        ? toIntRupiah(prevClosing.ytd_financing_margin, 0) + monthlyFinancingMargin
        : ytdFinancingMarginScan;
  const ytdOpnameImpact =
    month === 1
      ? monthlyOpnameImpact
      : hasValidSameYearYtdRollForward && prevClosing
        ? toIntRupiah(prevClosing.ytd_opname_impact, 0) + monthlyOpnameImpact
        : ytdOpnameImpactScan;
  const ytdOpex =
    month === 1
      ? monthlyOpex
      : hasValidSameYearYtdRollForward && prevClosing
        ? toIntRupiah(prevClosing.ytd_opex, 0) + monthlyOpex
        : ytdOpexScan;

  const monthlyGrossProfit = monthlyRevenue - monthlyCogs;
  const ytdGrossProfit = ytdRevenue - ytdCogs;
  const monthlyNetShu = monthlyGrossProfit + monthlyFinancingMargin + monthlyOpnameImpact - monthlyOpex;
  const ytdNetShu = ytdGrossProfit + ytdFinancingMargin + ytdOpnameImpact - ytdOpex;

  const shuAccruedPayable = computeShuAccruedPayableAsOf({
    closedYearClosings: closedYearClosingsRes.results ?? [],
    titipanShuCashFlows: titipanShuPayoutsRes.results ?? [],
    endDate: monthEndDate,
  });

  // Neraca 2 sisi (Aktiva = Passiva)
  const totalAssets =
    closingCashBalance +
    totalLoanReceivable +
    totalStoreCreditReceivable +
    totalFailedDebitReceivable +
    inventoryValuation;
  const totalLiabilities = totalSavingsBalance + unpaidSupplierDebt + shuAccruedPayable;
  const initialCapitalAndReserves = totalAssets - totalLiabilities - ytdNetShu;
  const totalEquity = initialCapitalAndReserves + ytdNetShu;
  const totalPassiva = totalLiabilities + totalEquity;

  return {
    fiscalYear: year,
    periodMonth: month,
    cutoffDate: monthEndDate,
    openingCashBalance,
    monthlyCashIn,
    monthlyCashOut,
    closingCashBalance,
    totalSavingsBalance,
    savingsPokok,
    savingsWajib,
    savingsBelanja,
    savingsLebaran,
    activeLoanCount,
    totalLoanReceivable,
    totalSisaKliringReceivable,
    totalStoreCreditReceivable,
    totalFailedDebitReceivable,
    inventoryValuation,
    unpaidSupplierDebt,
    shuAccruedPayable,
    totalAssets,
    totalLiabilities,
    initialCapitalAndReserves,
    totalEquity,
    totalPassiva,
    monthlyRevenue,
    monthlyCogs,
    monthlyGrossProfit,
    monthlyFinancingMargin,
    monthlyOpnameImpact,
    monthlyOpex,
    monthlyNetShu,
    ytdRevenue,
    ytdCogs,
    ytdGrossProfit,
    ytdFinancingMargin,
    ytdOpnameImpact,
    ytdOpex,
    ytdNetShu,
    memberSummaries,
    rollForwardSource,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawYear = url.searchParams.get('year');
  const rawMonth = url.searchParams.get('month');

  const year = Math.trunc(Number(rawYear));
  const month = Math.trunc(Number(rawMonth));

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return jsonResponse({ error: 'Parameter month tidak valid (wajib 1-12).' }, 400);
  }

  const skipInventory =
    url.searchParams.get('skip_inventory') === '1' ||
    url.searchParams.get('skip_inventory') === 'true';

  const snapshot = await calculateMonthlySnapshotD1(env.DB, year, month, {
    skipInventory,
  });
  return jsonResponse({ snapshot, inventorySkipped: skipInventory }, 200);
};
