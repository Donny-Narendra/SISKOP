import { apiFetch } from '../lib/apiClient';
import { clearPaidOffLoansReportCache } from './paidOffLoansReportService';
import {
  ACTIVE_LOANS_SYNC_ENDPOINT,
  extractActiveLoansPayload,
  loadSyncedMasterData,
  getCachedMasterIfFresh,
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  invalidateMasterCache,
  markMasterVersionChecked,
  patchCachedMasterData,
  registerMasterSyncCacheClearer,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import { markDataOrigin, type DataOrigin } from '../utils/dataOrigin';
import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  parseLoanMonthlySummaryJson,
  parseLoanPaymentHistoryJson,
  parseLoanYearlySummaryJson,
  type LoanEngineState,
  type LoanMonthlySummaryBucket,
  type LoanPaymentHistoryEntry,
  type LoanPaymentKind,
  type LoanYearlySummaryBucket,
  type VirtualLoanScheduleRow,
} from '../shared/engines/loanScheduleEngine';
import {
  getActiveSavingsRateTiers,
  loadSavingsRateConfig,
  resolveMemberSavingsRate,
  normalizeDepositTypeCode,
} from './savingsRateService';
import { LoanType, FinancingScheme } from './koperasiService';
import { type InitialLoanRow } from '../utils/initialLoansParser';
import {
  PayScheduleResult,
  MakePaymentResult,
} from '../types/loan';
import {
  getLoanSettings,
  updateLoanSettings,
  DEFAULT_MIN_REMAINING_THP,
  DEFAULT_RAT_NOTES,
  type LoanSettings,
} from './settingsService';
import { extractYearMonthFromDate } from '../utils/depositCashFlowFormat';

export {
  getLoanSettings,
  updateLoanSettings,
  DEFAULT_MIN_REMAINING_THP,
  DEFAULT_RAT_NOTES,
  type LoanSettings,
};
export {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  parseLoanMonthlySummaryJson,
  parseLoanPaymentHistoryJson,
  parseLoanYearlySummaryJson,
  type LoanEngineState,
  type LoanMonthlySummaryBucket,
  type LoanPaymentHistoryEntry,
  type LoanPaymentKind,
  type LoanYearlySummaryBucket,
  type VirtualLoanScheduleRow,
};
export type { LoanType, FinancingScheme };

export interface Loan {
  id: string;
  loan_number?: string;
  member_id: string;
  member_name?: string;
  member_nama?: string;
  member_nrp?: string;
  member_satker?: string | null;
  loan_type_id?: string;
  loan_type_code?: string | null;
  loan_type_name?: string | null;
  refinanced_loan_id?: string | null;
  topup_settlement_amount?: number;
  topup_old_loan_numbers?: string[];
  topup_summary?: ActiveSameTypeLoanSummary | null;
  refinanced_loan?: any;
  purpose?: string | null;
  notes: string;
  amount: number;
  principal_amount?: number;
  item_description?: string | null;
  cost_price?: number;
  markup_amount?: number;
  financing_scheme?: FinancingScheme;
  agreed_tenor_months?: number;
  planned_installment_amount?: number;
  tenor: number;
  monthly_target: number;
  sisa_pinjaman?: number;
  // Kolom & Ringkasan Mesin 1 (Pinjaman Berjadwal 1 Baris + JSON)
  first_due_period?: string | null;
  monthly_installment?: number;
  last_installment_amount?: number;
  paid_terms_count?: number;
  paid_principal?: number;
  remaining_principal?: number;
  next_unpaid_period?: string | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  payment_history_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  payment_history?: LoanPaymentHistoryEntry[];
  monthly_summary?: Record<string, LoanMonthlySummaryBucket>;
  yearly_summary?: Record<string, LoanYearlySummaryBucket>;
  status:
    | 'draft'
    | 'pending'
    | 'approved'
    | 'active'
    | 'berjalan'
    | 'disbursed'
    | 'paid'
    | 'paid_off'
    | 'defaulted'
    | 'completed'
    | 'rejected';
  start_date?: string | null;
  disbursed_at: string | null;
  transaction_date?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  applied_at?: string | null;
  created_at: string;
  updated_at?: string;
  loan_types?: Partial<LoanType> | null;
  anggota?: any;
  loan_schedules?: LoanSchedule[];
  loan_repayments?: LoanRepayment[];
}

export interface LoanSchedule {
  id: string;
  loan_id: string;
  period_number: number;
  term_number?: number;
  due_date: string;
  due_period?: string;
  target_amount: number;
  principal_portion?: number;
  margin_portion?: number;
  paid_amount: number;
  status: 'unpaid' | 'partial' | 'paid';
  paid_at?: string | null;
  payment_ref?: string | null;
  payment_kind?: LoanPaymentKind | null;
}

export interface LoanRepayment {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  principal_portion?: number;
  margin_portion?: number;
  period_year?: number | null;
  period_month?: number | null;
  transaction_date?: string | null;
  payment_date: string;
  payment_method: string;
  receipt_number?: string | null;
  notes: string | null;
  kind?: LoanPaymentKind;
  from_term?: number;
  to_term?: number;
}

export interface GoodsMarkupScheduleItem {
  period_number: number;
  principal_portion: number;
  margin_portion: number;
  target_amount: number;
}

export interface BulkSettleLoanInstallmentsParams {
  loanId: string;
  installmentIds: string[];
  paymentMethod: string;
  recordCashFlow: boolean;
  notes?: string;
}

export interface BulkSettledInstallmentDetail {
  scheduleId: string;
  periodNumber: number;
  dueDate: string;
  periodYear: number | null;
  periodMonth: number | null;
  effectiveDate: string;
  settledAmount: number;
  repaymentId: string | null;
}

export interface BulkSettleLoanInstallmentsResult {
  settledCount: number;
  totalAmount: number;
  isLoanFullyPaid: boolean;
  sisaPinjaman: number;
  details: BulkSettledInstallmentDetail[];
}

export const ACTIVE_RUNNING_LOAN_STATUSES = ['berjalan', 'active', 'approved', 'disbursed'];
export const ACTIVE_RUNNING_LOAN_STATUSES_ENUM_SAFE = ['active', 'approved'];

export function isRunningLoanStatus(status?: string | null): boolean {
  return ACTIVE_RUNNING_LOAN_STATUSES.includes(String(status || '').trim().toLowerCase());
}

/**
 * Memformat nama tampilan jenis pinjaman Mesin 1.
 * Produk `BSSIPA` tetap berjalan di Mesin 1 dan dilabeli eksplisit sebagai
 * `"Bayar Sendiri (Berjadwal/Markup)"` agar terbedakan dari Mesin 3 `BAYAR_SENDIRI`.
 */
export function formatLoanTypeDisplayName(
  loanType?: { code?: string | null; name?: string | null } | null
): string {
  if (!loanType) return '';
  if (String(loanType.code || '').trim().toUpperCase() === 'BSSIPA') {
    return 'Bayar Sendiri (Berjadwal/Markup)';
  }
  return String(loanType.name || loanType.code || '').trim();
}

export function isGoodsMarkupLoanType(loanType?: Partial<LoanType> | null): boolean {
  if (!loanType) return false;
  if (loanType.financing_scheme === 'GOODS_MARKUP') return true;
  const code = String(loanType.code || '').trim().toUpperCase();
  return code === 'PEMBIAYAAN_BARANG' || code === 'GOODS_MARKUP';
}

export function isGoodsMarkupLoan(loan: any): boolean {
  if (!loan) return false;
  const lt = Array.isArray(loan.loan_types) ? loan.loan_types[0] : loan.loan_types;
  if (isGoodsMarkupLoanType(lt)) return true;
  if (Number(loan.markup_amount || 0) > 0) return true;
  if (typeof loan.item_description === 'string' && loan.item_description.trim().length > 0) {
    return true;
  }
  return false;
}

/**
 * Membagi Harga Beli/Modal Supplier (costPrice) dan Margin Keuntungan (markupAmount)
 * secara proporsional per bulan untuk jadwal angsuran pembiayaan barang, dengan periode
 * terakhir menyerap selisih pembulatan agar total pokok & total margin tetap presisi.
 */
export function calculateGoodsMarkupScheduleSplit(
  costPrice: number,
  markupAmount: number,
  tenor: number
): GoodsMarkupScheduleItem[] {
  const safeTenor = Math.max(1, Math.floor(Number(tenor) || 1));
  const totalCost = Math.max(0, Math.round(Number(costPrice) || 0));
  const totalMargin = Math.max(0, Math.round(Number(markupAmount) || 0));

  const items: GoodsMarkupScheduleItem[] = [];
  let accPrincipal = 0;
  let accMargin = 0;

  for (let period = 1; period <= safeTenor; period++) {
    let principalPortion: number;
    let marginPortion: number;

    if (period < safeTenor) {
      principalPortion = Math.round(totalCost / safeTenor);
      marginPortion = Math.round(totalMargin / safeTenor);
      accPrincipal += principalPortion;
      accMargin += marginPortion;
    } else {
      principalPortion = Math.max(0, totalCost - accPrincipal);
      marginPortion = Math.max(0, totalMargin - accMargin);
    }

    items.push({
      period_number: period,
      principal_portion: principalPortion,
      margin_portion: marginPortion,
      target_amount: principalPortion + marginPortion,
    });
  }

  return items;
}

/**
 * Menyelaraskan ulang porsi pokok dan margin seluruh jadwal angsuran pembiayaan barang
 * secara proporsional terhadap total harga jual akad dan total margin kontrak,
 * dengan periode aktif terakhir menyerap selisih pembulatan agar jumlah margin tepat 100%.
 */
export function rebalanceGoodsMarkupSchedulePortions<
  T extends {
    period_number?: number;
    target_amount?: number;
    paid_amount?: number;
    principal_portion?: number;
    margin_portion?: number;
  },
>(
  schedules: T[],
  totalAkad: number,
  totalMargin: number
): Array<T & { principal_portion: number; margin_portion: number }> {
  const safeAkad = Math.max(0, Math.round(Number(totalAkad) || 0));
  const safeMargin = Math.max(0, Math.round(Number(totalMargin) || 0));
  const sorted = [...schedules].sort(
    (a, b) => Number(a.period_number || 0) - Number(b.period_number || 0)
  );

  if (safeAkad <= 0 || safeMargin <= 0) {
    return sorted.map((s) => ({
      ...s,
      principal_portion: Math.round(Number(s.principal_portion ?? s.target_amount ?? 0)),
      margin_portion: Math.round(Number(s.margin_portion ?? 0)),
    }));
  }

  const effectiveAmounts = sorted.map((s) =>
    Math.max(0, Math.round(Number(s.target_amount || 0)), Math.round(Number(s.paid_amount || 0)))
  );

  let lastActiveIdx = -1;
  for (let i = effectiveAmounts.length - 1; i >= 0; i--) {
    if (effectiveAmounts[i] > 0) {
      lastActiveIdx = i;
      break;
    }
  }

  let accMargin = 0;
  return sorted.map((s, idx) => {
    const effectiveAmt = effectiveAmounts[idx];
    if (effectiveAmt <= 0 || lastActiveIdx < 0) {
      return {
        ...s,
        principal_portion: 0,
        margin_portion: 0,
      };
    }

    let marginPortion: number;
    if (idx < lastActiveIdx) {
      marginPortion = Math.min(
        effectiveAmt,
        Math.round((effectiveAmt / safeAkad) * safeMargin)
      );
      accMargin += marginPortion;
    } else {
      marginPortion = Math.min(effectiveAmt, Math.max(0, safeMargin - accMargin));
    }

    return {
      ...s,
      principal_portion: Math.max(0, effectiveAmt - marginPortion),
      margin_portion: marginPortion,
    };
  });
}

/**
 * Menghitung pemisahan porsi pokok vs porsi margin keuntungan pada pembayaran angsuran.
 * Untuk pinjaman tunai 0% bunga, porsi margin selalu 0.
 */
export function calculateRepaymentPortions(params: {
  amountPaid: number;
  targetAmount: number;
  schedulePrincipalPortion?: number | null;
  scheduleMarginPortion?: number | null;
  loanCostPrice?: number | null;
  loanMarkupAmount?: number | null;
  loanTotalAmount?: number | null;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(Number(params.amountPaid) || 0));
  if (paid <= 0) {
    return { principalPortion: 0, marginPortion: 0 };
  }

  const target = Math.max(0, Math.round(Number(params.targetAmount) || 0));
  const schedMargin = Math.max(0, Math.round(Number(params.scheduleMarginPortion || 0)));
  const loanMarkup = Math.max(0, Math.round(Number(params.loanMarkupAmount || 0)));
  const loanTotal = Math.max(
    0,
    Math.round(Number(params.loanTotalAmount || 0)) ||
      Math.round(Number(params.loanCostPrice || 0)) + loanMarkup
  );

  // Pada pembayaran lebih (overpayment), hitung margin secara proporsional agar tidak terpotong batas jadwal awal
  if (target > 0 && paid > target + 5) {
    if (loanMarkup > 0 && loanTotal > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
      return {
        principalPortion: Math.max(0, paid - marginPortion),
        marginPortion,
      };
    }
    if (schedMargin > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * schedMargin) / target));
      return {
        principalPortion: Math.max(0, paid - marginPortion),
        marginPortion,
      };
    }
  }

  if (schedMargin > 0 && target > 0) {
    const isExactOrFull = paid >= target || Math.abs(target - paid) <= 5;
    const marginPortion = isExactOrFull
      ? Math.min(paid, schedMargin)
      : Math.min(paid, Math.round((paid * schedMargin) / target));
    return {
      principalPortion: Math.max(0, paid - marginPortion),
      marginPortion,
    };
  }

  if (loanMarkup > 0 && loanTotal > 0) {
    const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
    return {
      principalPortion: Math.max(0, paid - marginPortion),
      marginPortion,
    };
  }

  return { principalPortion: paid, marginPortion: 0 };
}

export const MIN_REMAINING_THP = 1500000;

export interface THPEligibilityResult {
  finalRemainingThp: number;
  isEligible: boolean;
  shortfall: number;
}

export const calculateTHPEligibility = (
  remainingThp: number,
  newInstallment: number,
  minThreshold: number = MIN_REMAINING_THP
): THPEligibilityResult => {
  const finalRemainingThp = Number(remainingThp || 0) - Number(newInstallment || 0);
  const isEligible = finalRemainingThp >= minThreshold;
  const shortfall = Math.max(0, minThreshold - finalRemainingThp);
  return {
    finalRemainingThp,
    isEligible,
    shortfall,
  };
};

export const calculateRemainingInstallmentDeficit = (
  targetAmount: number,
  paidAmount: number
): number => {
  const target = Number(targetAmount || 0);
  const paid = Number(paidAmount || 0);
  return Math.max(0, Math.round(target - paid));
};

export async function getActiveLoanTypes(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}): Promise<LoanType[]> {
  let serverVersion: number | undefined;
  const prefetchedVersion = options?.prefetchedVersions?.versions?.loan_types;
  if (
    typeof prefetchedVersion === 'number' &&
    Number.isFinite(prefetchedVersion) &&
    prefetchedVersion >= 0
  ) {
    serverVersion = prefetchedVersion;
  }

  if (!options?.forceRefresh) {
    if (serverVersion === undefined) {
      const cooldownHit = await getCachedMasterWithinCooldown<LoanType[]>('loan_types');
      if (cooldownHit) {
        options?.onSyncMeta?.({
          version: cooldownHit.version,
          source: cooldownHit.source,
          syncedAt: cooldownHit.syncedAt,
        });
        return cooldownHit.data.filter((lt) => Boolean(lt.is_active));
      }

      const versionsRes = await getServerSyncVersions(['loan_types']);
      const fetchedVersion = versionsRes?.versions?.loan_types;
      if (
        typeof fetchedVersion === 'number' &&
        Number.isFinite(fetchedVersion) &&
        fetchedVersion >= 0
      ) {
        serverVersion = fetchedVersion;
      }
    }

    if (
      typeof serverVersion === 'number' &&
      Number.isFinite(serverVersion) &&
      serverVersion >= 0
    ) {
      const hit = await getCachedMasterIfFresh<LoanType[]>('loan_types', serverVersion);
      if (hit) {
        markMasterVersionChecked('loan_types');
        options?.onSyncMeta?.({
          version: hit.version,
          source: hit.source,
          syncedAt: hit.syncedAt,
        });
        return hit.data.filter((lt) => Boolean(lt.is_active));
      }
    }
  }

  const res = await apiFetch<{ products?: LoanType[]; loan_types?: LoanType[] }>(
    '/api/loans/products?active_only=true',
    { method: 'GET' }
  );
  options?.onSyncMeta?.({
    version:
      typeof serverVersion === 'number' &&
      Number.isFinite(serverVersion) &&
      serverVersion >= 0
        ? serverVersion
        : 0,
    source: 'network',
    syncedAt: new Date().toISOString(),
  });
  return res.products || res.loan_types || [];
}

export type LoanApplicationStatusTab = 'PENDING' | 'APPROVED' | 'ALL';

export interface InitialLoansSyncResult {
  insertedCount: number;
  skippedCount: number;
  skippedNrps: string[];
  effectiveDate: string;
}

function formatDateYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidYmdString(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map((p) => Number(p));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Menyimpan saldo awal pinjaman anggota berdasarkan NRP dan jenis pinjaman Master Produk
 * melalui `POST /api/loans/import` (Clean Overwrite + pembuatan jadwal + histori pra-cutoff).
 */
export async function syncInitialLoanBalances(
  rows: InitialLoanRow[],
  effectiveDate?: string,
  onProgress?: (current: number, total: number) => void
): Promise<InitialLoansSyncResult> {
  const rawEffective = typeof effectiveDate === 'string' ? effectiveDate.trim() : '';
  if (rawEffective && !isValidYmdString(rawEffective)) {
    throw new Error(
      'Tanggal aktif saldo awal pinjaman wajib diisi dengan format YYYY-MM-DD yang valid.'
    );
  }

  const trimmedEffectiveDate = rawEffective || formatDateYmd(new Date());

  if (!rows || rows.length === 0) {
    return {
      insertedCount: 0,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: trimmedEffectiveDate,
    };
  }

  // Deduplicate by (nrp, jenis_pinjaman/loan_type_id) keeping last valid row
  const deduped = new Map<string, InitialLoanRow>();
  const keyless: InitialLoanRow[] = [];
  for (const row of rows) {
    const nrpKey = String(row.nrp || '').trim();
    const typeKey = String(row.jenis_pinjaman || row.loan_type_id || '')
      .trim()
      .toUpperCase();
    if (nrpKey && typeKey) {
      deduped.set(`${nrpKey}::${typeKey}`, row);
    } else {
      keyless.push(row);
    }
  }
  const uniqueRows = [...deduped.values(), ...keyless];

  // 50 loans per sequential request keeps D1 subrequests & Worker CPU safely under limits
  // (each loan expands into tenor schedules + repayments + cash_flow rows)
  const CHUNK_SIZE = 50;
  let insertedCount = 0;
  let skippedCount = 0;
  const skippedNrps: string[] = [];
  let resolvedEffectiveDate = trimmedEffectiveDate;
  let processed = 0;

  onProgress?.(0, uniqueRows.length);

  for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
    const chunk = uniqueRows.slice(i, i + CHUNK_SIZE);
    const res = await apiFetch<{
      success?: boolean;
      insertedCount: number;
      skippedCount: number;
      skippedNrps: string[];
      effectiveDate: string;
    }>('/api/loans/import', {
      method: 'POST',
      body: JSON.stringify({
        rows: chunk,
        effective_date: trimmedEffectiveDate,
        record_cash_flow: true,
      }),
    });

    insertedCount += Number(res.insertedCount ?? 0);
    skippedCount += Number(res.skippedCount ?? 0);
    if (Array.isArray(res.skippedNrps) && res.skippedNrps.length > 0) {
      skippedNrps.push(...res.skippedNrps);
    }
    if (res.effectiveDate) {
      resolvedEffectiveDate = res.effectiveDate;
    }

    processed = Math.min(processed + chunk.length, uniqueRows.length);
    onProgress?.(processed, uniqueRows.length);
  }

  await invalidateMasterCache('active_loans');

  return {
    insertedCount,
    skippedCount,
    skippedNrps,
    effectiveDate: resolvedEffectiveDate,
  };
}

function getLastDayOfMonthIso(periodKey: string): string {
  const year = Number(periodKey.slice(0, 4));
  const month = Number(periodKey.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return `${periodKey}-01`;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function resolveRawJsonString(rawJson: unknown, fallbackValue: unknown): string | undefined {
  if (typeof rawJson === 'string' && rawJson.trim()) {
    return rawJson;
  }
  if (fallbackValue !== undefined && fallbackValue !== null) {
    return JSON.stringify(fallbackValue);
  }
  return undefined;
}

/**
 * Menormalkan 1 baris pinjaman (baik dari D1 maupun cache IndexedDB `active_loans`)
 * agar seluruh kolom & JSON summary Mesin 1 terhidrasi lengkap dan aman dibaca UI.
 */
export function normalizeEngine1LoanRow<T extends Record<string, any>>(raw: T): Loan {
  if (!raw || typeof raw !== 'object') {
    return raw as unknown as Loan;
  }

  const ltObj = Array.isArray(raw.loan_types) ? raw.loan_types[0] : raw.loan_types;
  const resolvedTypeCode =
    String(raw.loan_type_code ?? ltObj?.code ?? raw.lt_code ?? 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  const paymentHistoryJson = resolveRawJsonString(
    raw.payment_history_json,
    Array.isArray(raw.payment_history) ? raw.payment_history : undefined
  );
  const monthlySummaryJson = resolveRawJsonString(
    raw.monthly_summary_json,
    raw.monthly_summary && typeof raw.monthly_summary === 'object'
      ? raw.monthly_summary
      : undefined
  );
  const yearlySummaryJson = resolveRawJsonString(
    raw.yearly_summary_json,
    raw.yearly_summary && typeof raw.yearly_summary === 'object'
      ? raw.yearly_summary
      : undefined
  );

  const hydrated = hydrateLoanEngineStateFromRow({
    ...raw,
    id: String(raw.id ?? ''),
    member_id: String(raw.member_id ?? ''),
    loan_type_code: resolvedTypeCode,
    principal_amount: Math.max(0, Math.round(Number(raw.principal_amount ?? raw.amount ?? 0) || 0)),
    payment_history_json: paymentHistoryJson,
    monthly_summary_json: monthlySummaryJson,
    yearly_summary_json: yearlySummaryJson,
  });

  const statusLower = String(raw.status ?? '').trim().toLowerCase();
  const isUnapproved =
    statusLower === 'pending' ||
    statusLower === 'draft' ||
    statusLower === 'rejected' ||
    statusLower === 'ditolak' ||
    statusLower === 'cancelled';

  const rawFirstDue =
    typeof raw.first_due_period === 'string' && raw.first_due_period.trim()
      ? raw.first_due_period.trim()
      : isUnapproved
        ? null
        : hydrated.first_due_period;

  const monthlyInstallment =
    Number(raw.monthly_installment ?? 0) > 0
      ? Math.round(Number(raw.monthly_installment))
      : hydrated.monthly_installment;
  const lastInstallmentAmount =
    Number(raw.last_installment_amount ?? 0) > 0
      ? Math.round(Number(raw.last_installment_amount))
      : hydrated.last_installment_amount;

  const paidTermsCount = isUnapproved
    ? 0
    : raw.paid_terms_count !== undefined && raw.paid_terms_count !== null
      ? Math.max(0, Math.trunc(Number(raw.paid_terms_count) || 0))
      : hydrated.paid_terms_count;

  const paidPrincipal = isUnapproved
    ? 0
    : raw.paid_principal !== undefined && raw.paid_principal !== null
      ? Math.max(0, Math.round(Number(raw.paid_principal) || 0))
      : hydrated.paid_principal;

  const remainingPrincipal = isUnapproved
    ? Math.max(
        0,
        Math.round(
          Number(
            raw.remaining_principal ??
              raw.sisa_pinjaman ??
              raw.principal_amount ??
              raw.amount ??
              0
          ) || 0
        )
      )
    : hydrated.remaining_principal;

  const nextUnpaidPeriod =
    raw.next_unpaid_period !== undefined
      ? raw.next_unpaid_period
      : isUnapproved
        ? null
        : hydrated.next_unpaid_period;

  const closedAt = isUnapproved
    ? null
    : raw.closed_at !== undefined
      ? raw.closed_at
      : hydrated.closed_at;

  const closedReason = isUnapproved
    ? null
    : raw.closed_reason !== undefined
      ? raw.closed_reason
      : hydrated.closed_reason;

  return {
    ...(raw as unknown as Loan),
    loan_type_code: resolvedTypeCode,
    first_due_period: rawFirstDue,
    monthly_installment: monthlyInstallment,
    last_installment_amount: lastInstallmentAmount,
    paid_terms_count: paidTermsCount,
    paid_principal: paidPrincipal,
    remaining_principal: remainingPrincipal,
    sisa_pinjaman:
      raw.sisa_pinjaman !== undefined && raw.sisa_pinjaman !== null
        ? Math.max(0, Math.round(Number(raw.sisa_pinjaman) || 0))
        : remainingPrincipal,
    next_unpaid_period: nextUnpaidPeriod,
    closed_at: closedAt,
    closed_reason: closedReason,
    payment_history_json: paymentHistoryJson ?? JSON.stringify(hydrated.payment_history),
    monthly_summary_json: monthlySummaryJson ?? JSON.stringify(hydrated.monthly_summary),
    yearly_summary_json: yearlySummaryJson ?? JSON.stringify(hydrated.yearly_summary),
    payment_history: Array.isArray(raw.payment_history)
      ? raw.payment_history
      : hydrated.payment_history,
    monthly_summary:
      raw.monthly_summary && typeof raw.monthly_summary === 'object'
        ? raw.monthly_summary
        : hydrated.monthly_summary,
    yearly_summary:
      raw.yearly_summary && typeof raw.yearly_summary === 'object'
        ? raw.yearly_summary
        : hydrated.yearly_summary,
  };
}

/**
 * Membentuk daftar jadwal virtual Mesin 1 (1..tenor, termasuk tenor 200+ bulan) secara in-memory
 * dari kolom Engine 1 / JSON tanpa memerlukan tabel fisik `loan_schedules`.
 */
export function buildVirtualSchedulesForLoanRow(loan: any): LoanSchedule[] {
  if (!loan || typeof loan !== 'object') {
    return [];
  }

  if (Array.isArray(loan.loan_schedules) && loan.loan_schedules.length > 0) {
    return loan.loan_schedules as LoanSchedule[];
  }

  const loanId = String(loan.id ?? '').trim();
  const principal = Math.round(Number(loan.principal_amount ?? loan.amount ?? 0) || 0);
  if (!loanId || principal <= 0) {
    return [];
  }

  const normalized = normalizeEngine1LoanRow(loan);
  const state = hydrateLoanEngineStateFromRow({
    ...normalized,
    id: loanId,
    member_id: String(normalized.member_id ?? ''),
    principal_amount: principal,
  });

  const virtualRows = generateVirtualLoanSchedule(state);
  const baseSchedules: LoanSchedule[] = virtualRows.map((v) => ({
    id: formatVirtualLoanScheduleId(loanId, v.term_number),
    loan_id: loanId,
    period_number: v.term_number,
    term_number: v.term_number,
    due_date: getLastDayOfMonthIso(v.due_period),
    due_period: v.due_period,
    target_amount: v.target_amount,
    principal_portion: v.target_amount,
    margin_portion: 0,
    paid_amount: v.paid_amount,
    status: v.status === 'PAID' ? 'paid' : 'unpaid',
    paid_at: v.payment_date,
    payment_ref: v.payment_ref,
    payment_kind: v.payment_kind,
  }));

  const totalMargin = Math.round(Number(loan.markup_amount ?? 0) || 0);
  if (isGoodsMarkupLoan(loan) && totalMargin > 0 && baseSchedules.length > 0) {
    return rebalanceGoodsMarkupSchedulePortions(baseSchedules, principal, totalMargin);
  }

  return baseSchedules;
}

/**
 * Mengambil daftar seluruh pinjaman ACTIVE Mesin 1 melalui cache IndexedDB `'active_loans'`
 * (`GET /api/loans?scope=active`) yang tersinkron otomatis dengan `sync_versions('active_loans')`.
 */
export async function getSyncedActiveLoans(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}): Promise<Loan[]> {
  const syncRes = await loadSyncedMasterData<Loan[]>({
    tableName: 'active_loans',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<unknown>(ACTIVE_LOANS_SYNC_ENDPOINT, { method: 'GET' });
      return extractActiveLoansPayload<Record<string, any>>(res).map((item) =>
        normalizeEngine1LoanRow(item)
      );
    },
  });

  options?.onSyncMeta?.({
    version: syncRes.version,
    source: syncRes.source,
    syncedAt: syncRes.syncedAt,
  });

  return Array.isArray(syncRes.data)
    ? syncRes.data.map((item) => normalizeEngine1LoanRow(item as Record<string, any>))
    : [];
}

/**
 * Membaca kondisi pinjaman milik 1 anggota secara real-time langsung dari D1
 * (`GET /api/loans?member_id=...&realtime=1`, bypass cache IndexedDB `'active_loans'`)
 * untuk validasi pengajuan, approval, dan Top-Up.
 */
export async function getRealtimeMemberLoans(memberId: string): Promise<Loan[]> {
  const cleanMemberId = String(memberId ?? '').trim();
  if (!cleanMemberId) {
    return [];
  }

  const res = await apiFetch<unknown>(
    `/api/loans?member_id=${encodeURIComponent(cleanMemberId)}&realtime=1`,
    { method: 'GET', cache: 'no-store' }
  );

  return extractActiveLoansPayload<Record<string, any>>(res).map((item) =>
    normalizeEngine1LoanRow(item)
  );
}

/**
 * Menghitung sisa kewajiban riil sebuah kontrak pinjaman langsung dari:
 * total_tagihan - SUM(paid_amount) di loan_schedules / loan_installments,
 * kolom Mesin 1 (`remaining_principal` / `payment_history_json`), atau fallback `sisa_pinjaman`.
 */
export function computeRealRemainingPrincipal(loan: any): number {
  const principal = Number(loan?.principal_amount ?? loan?.amount ?? 0);
  const schedules = Array.isArray(loan?.loan_schedules) ? loan.loan_schedules : [];

  if (schedules.length > 0) {
    const totalTarget = schedules.reduce(
      (sum: number, s: any) => sum + Number(s?.target_amount || 0),
      0
    );
    const totalObligation = Math.max(principal, totalTarget);
    const totalPaidFromSchedules = schedules.reduce(
      (sum: number, s: any) => sum + Number(s?.paid_amount || 0),
      0
    );
    return Math.max(0, Math.round(totalObligation - totalPaidFromSchedules));
  }

  const installments = Array.isArray(loan?.loan_installments) ? loan.loan_installments : [];
  if (installments.length > 0) {
    const totalInstTarget = installments.reduce(
      (sum: number, i: any) => sum + Number(i?.target_amount ?? i?.amount ?? 0),
      0
    );
    const totalObligation = Math.max(principal, totalInstTarget);
    const totalPaidFromInstallments = installments.reduce(
      (sum: number, i: any) =>
        sum +
        Number(
          i?.paid_amount ??
            i?.amount_paid ??
            (String(i?.status || '').toLowerCase() === 'paid'
              ? (i?.target_amount ?? i?.amount ?? 0)
              : 0)
        ),
      0
    );
    return Math.max(0, Math.round(totalObligation - totalPaidFromInstallments));
  }

  if (
    loan?.remaining_principal !== undefined &&
    loan?.remaining_principal !== null
  ) {
    return Math.max(0, Math.round(Number(loan.remaining_principal) || 0));
  }

  if (typeof loan?.payment_history_json === 'string' && principal > 0) {
    const history = parseLoanPaymentHistoryJson(loan.payment_history_json);
    const paidFromHistory = history.reduce((sum, entry) => sum + entry.amount, 0);
    return Math.max(0, Math.round(principal - paidFromHistory));
  }

  return Math.max(0, Math.round(Number(loan?.sisa_pinjaman ?? principal)));
}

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

export interface EarliestUnpaidScheduleInfo {
  unpaidCount: number;
  minAllowedDateIso: string | null;
  earliestUnpaidPeriodLabel: string | null;
  minAllowedDateLabel: string | null;
}

export interface ActiveSameTypeLoanSummary {
  hasActiveLoan: boolean;
  loanId: string | null;
  loanCode: string | null;
  loanIds: string[];
  loanCodes: string[];
  remainingBalance: number;
  unpaidCount: number;
  oldMonthlyInstallment: number;
  earliestUnpaidPeriodLabel: string | null;
  minAllowedDateIso: string | null;
  minAllowedDateLabel: string | null;
}

/**
 * Menghitung informasi periode tunggakan paling awal dan jumlah termin belum lunas
 * dari jadwal angsuran kontrak pinjaman (`loan_schedules` atau `loan_installments`).
 */
export function computeEarliestUnpaidScheduleInfo(loan: any): EarliestUnpaidScheduleInfo {
  const rawRows: any[] =
    Array.isArray(loan?.loan_schedules) && loan.loan_schedules.length > 0
      ? loan.loan_schedules
      : Array.isArray(loan?.loan_installments) && loan.loan_installments.length > 0
        ? loan.loan_installments
        : [];
  const rows: any[] =
    rawRows.length > 0
      ? rawRows
      : loan?.id && (loan?.first_due_period || loan?.payment_history_json || Number(loan?.monthly_installment ?? 0) > 0)
        ? buildVirtualSchedulesForLoanRow(loan)
        : [];

  const unfinished = rows.filter((row: any) => {
    const statusLower = String(row?.status || '').trim().toLowerCase();
    const targetAmt = Number(row?.target_amount ?? row?.amount ?? 0);
    const paidAmt = Number(row?.paid_amount ?? row?.amount_paid ?? 0);
    return statusLower !== 'paid' || (targetAmt > 0 && paidAmt < targetAmt);
  });

  if (unfinished.length === 0) {
    return {
      unpaidCount: 0,
      minAllowedDateIso: null,
      earliestUnpaidPeriodLabel: null,
      minAllowedDateLabel: null,
    };
  }

  const datedRows = unfinished
    .map((row: any) => {
      const explicitYear = Number(row?.period_year);
      const explicitMonth = Number(row?.period_month);
      let ym: { year: number; month: number } | null = null;
      if (
        Number.isInteger(explicitYear) &&
        explicitYear >= 1900 &&
        Number.isInteger(explicitMonth) &&
        explicitMonth >= 1 &&
        explicitMonth <= 12
      ) {
        ym = { year: explicitYear, month: explicitMonth };
      } else {
        ym = extractYearMonthFromDate(row?.due_date);
      }
      if (!ym) return null;
      return {
        year: ym.year,
        month: ym.month,
        sortKey: ym.year * 12 + ym.month,
        periodNumber: Number(row?.period_number || 0),
      };
    })
    .filter(
      (
        item
      ): item is { year: number; month: number; sortKey: number; periodNumber: number } =>
        item !== null
    )
    .sort((a, b) => a.sortKey - b.sortKey || a.periodNumber - b.periodNumber);

  if (datedRows.length === 0) {
    return {
      unpaidCount: unfinished.length,
      minAllowedDateIso: null,
      earliestUnpaidPeriodLabel: null,
      minAllowedDateLabel: null,
    };
  }

  const earliest = datedRows[0];
  const monthName = ID_MONTH_NAMES[earliest.month - 1];
  const monthPadded = String(earliest.month).padStart(2, '0');

  return {
    unpaidCount: unfinished.length,
    minAllowedDateIso: `${earliest.year}-${monthPadded}-01`,
    earliestUnpaidPeriodLabel: `${monthName} ${earliest.year}`,
    minAllowedDateLabel: `01 ${monthName} ${earliest.year}`,
  };
}

/**
 * Mengambil ringkasan pinjaman sejenis yang masih aktif untuk anggota & jenis pinjaman tertentu
 * dari `GET /api/loans/active-same-type`.
 */
export async function getActiveSameTypeLoanSummary(
  memberId: string,
  loanTypeId: string
): Promise<ActiveSameTypeLoanSummary> {
  const emptySummary: ActiveSameTypeLoanSummary = {
    hasActiveLoan: false,
    loanId: null,
    loanCode: null,
    loanIds: [],
    loanCodes: [],
    remainingBalance: 0,
    unpaidCount: 0,
    oldMonthlyInstallment: 0,
    earliestUnpaidPeriodLabel: null,
    minAllowedDateIso: null,
    minAllowedDateLabel: null,
  };

  if (!memberId || !loanTypeId) {
    return emptySummary;
  }

  const res = await apiFetch<{ summary: ActiveSameTypeLoanSummary | null }>(
    `/api/loans/active-same-type?member_id=${encodeURIComponent(memberId)}&loan_type_id=${encodeURIComponent(loanTypeId)}`,
    { method: 'GET' }
  );

  return res.summary ?? emptySummary;
}

export async function bulkSettleLoanInstallments(
  params: BulkSettleLoanInstallmentsParams
): Promise<BulkSettleLoanInstallmentsResult> {
  const cleanLoanId = String(params?.loanId || '').trim();
  if (!cleanLoanId) {
    throw new Error('ID pinjaman tidak valid.');
  }

  const uniqueInstallmentIds = Array.from(
    new Set(
      (params?.installmentIds || [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (uniqueInstallmentIds.length === 0) {
    throw new Error('Pilih minimal satu termin angsuran yang akan dilunasi.');
  }

  const paymentMethod = String(params?.paymentMethod || '').trim() || 'Potong Gaji';
  const recordCashFlow = Boolean(params?.recordCashFlow);
  const resolvedNotes =
    String(params?.notes || '').trim() ||
    (recordCashFlow ? 'Pelunasan Audit Termin Lampau' : 'Pelunasan Histori / Audit');

  const res = await apiFetch<{
    success?: boolean;
    settledCount: number;
    totalAmount: number;
    isLoanFullyPaid: boolean;
    sisaPinjaman: number;
    details: BulkSettledInstallmentDetail[];
  }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'bulk_settle',
      loan_id: cleanLoanId,
      schedule_ids: uniqueInstallmentIds,
      payment_method: paymentMethod,
      record_cash_flow: recordCashFlow,
      notes: resolvedNotes,
    }),
  });

  await invalidateMasterCache('active_loans');

  return {
    settledCount: Number(res.settledCount ?? 0),
    totalAmount: Number(res.totalAmount ?? 0),
    isLoanFullyPaid: Boolean(res.isLoanFullyPaid),
    sisaPinjaman: Number(res.sisaPinjaman ?? 0),
    details: Array.isArray(res.details) ? res.details : [],
  };
}

export interface BulkImportLoanTypeItem {
  code: string;
  name: string;
  financing_scheme: FinancingScheme;
  max_duration_months: number;
  default_markup_percent: number;
  is_active: boolean;
}

export interface BulkImportLoanTypesResult {
  success: boolean;
  imported: number;
  updated: number;
  skipped: number;
  total: number;
}

export async function bulkImportLoanTypes(
  items: BulkImportLoanTypeItem[]
): Promise<BulkImportLoanTypesResult> {
  if (!Array.isArray(items) || items.length === 0) {
    return { success: true, imported: 0, updated: 0, skipped: 0, total: 0 };
  }

  const res = await apiFetch<BulkImportLoanTypesResult>('/api/loan-types/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
  await invalidateMasterCache('loan_types');
  return {
    success: Boolean(res?.success ?? true),
    imported: Number(res?.imported ?? 0),
    updated: Number(res?.updated ?? 0),
    skipped: Number(res?.skipped ?? 0),
    total: Number(res?.total ?? items.length),
  };
}

export interface CancelLoanPaymentItem {
  loanId?: string;
  scheduleId?: string;
  termNumber?: number;
  ref?: string;
  period?: string;
}

export interface CancelLoanPaymentParams {
  loanId?: string;
  scheduleId?: string;
  termNumber?: number;
  ref?: string;
  batchRef?: string;
  period?: string;
  periodYear?: number;
  periodMonth?: number;
  items?: CancelLoanPaymentItem[];
  scheduleIds?: string[];
  loanIds?: string[];
  recordCashFlow?: boolean;
  auditMode?: boolean;
}

export async function patchActiveLoanCacheRow(
  updatedLoanRaw: Record<string, any> | null | undefined,
  syncVersion?: number
): Promise<boolean> {
  if (!updatedLoanRaw || typeof updatedLoanRaw !== 'object' || !updatedLoanRaw.id) {
    return false;
  }
  const normalized = markDataOrigin(normalizeEngine1LoanRow(updatedLoanRaw), 'D1_LIVE');
  const statusLower = String(normalized.status || '').trim().toLowerCase();
  const isClosed =
    statusLower === 'paid' ||
    statusLower === 'paid_off' ||
    statusLower === 'completed' ||
    statusLower === 'lunas' ||
    statusLower === 'rejected';

  const patched = await patchCachedMasterData<Loan[]>(
    'active_loans',
    (current) => {
      const list = Array.isArray(current) ? current : [];
      if (isClosed) {
        return list.filter((item) => item.id !== normalized.id);
      }
      const existingIdx = list.findIndex((item) => item.id === normalized.id);
      if (existingIdx >= 0) {
        const next = [...list];
        next[existingIdx] = normalized;
        return next;
      }
      return [normalized, ...list];
    },
    syncVersion
  );

  return patched !== null;
}

export interface CancelLoanPaymentResult {
  success: boolean;
  action: 'cancel_pembayaran';
  cancelledCount: number;
  reversedAmount: number;
  totalCancelledAmount: number;
  auditMode: boolean;
  scheduleId?: string | null;
  loanId?: string;
  sisaPinjaman?: number;
  remainingPrincipal?: number;
  loanStatus?: string;
  updated_loan?: Loan;
  sync_version?: number;
  items?: Array<Record<string, unknown>>;
}

/**
 * Membatalkan pembayaran angsuran pinjaman menggunakan action `'cancel_pembayaran'`
 * (meng rekonstruksi ringkasan bulanan/tahunan serta mengembalikan kas konsolidasi),
 * lalu menginvalidasi cache `'active_loans'`.
 */
export async function cancelLoanPayment(
  params: CancelLoanPaymentParams
): Promise<CancelLoanPaymentResult> {
  const payload: Record<string, unknown> = {
    action: 'cancel_pembayaran',
  };

  if (params.loanId) payload.loan_id = String(params.loanId).trim();
  if (params.scheduleId) payload.schedule_id = String(params.scheduleId).trim();
  if (params.termNumber !== undefined) payload.term_number = params.termNumber;
  if (params.ref) payload.ref = String(params.ref).trim();
  if (params.batchRef) payload.batch_ref = String(params.batchRef).trim();
  if (params.period) payload.period = String(params.period).trim();
  if (params.periodYear !== undefined) payload.period_year = params.periodYear;
  if (params.periodMonth !== undefined) payload.period_month = params.periodMonth;
  if (Array.isArray(params.scheduleIds) && params.scheduleIds.length > 0) {
    payload.schedule_ids = params.scheduleIds;
  }
  if (Array.isArray(params.loanIds) && params.loanIds.length > 0) {
    payload.loan_ids = params.loanIds;
  }
  if (Array.isArray(params.items) && params.items.length > 0) {
    payload.items = params.items.map((item) => ({
      ...(item.loanId ? { loan_id: String(item.loanId).trim() } : {}),
      ...(item.scheduleId ? { schedule_id: String(item.scheduleId).trim() } : {}),
      ...(item.termNumber !== undefined ? { term_number: item.termNumber } : {}),
      ...(item.ref ? { ref: String(item.ref).trim() } : {}),
      ...(item.period ? { period: String(item.period).trim() } : {}),
    }));
  }
  if (params.recordCashFlow !== undefined) {
    payload.record_cash_flow = params.recordCashFlow;
  }
  if (params.auditMode !== undefined) {
    payload.audit_mode = params.auditMode;
  }

  const res = await apiFetch<CancelLoanPaymentResult>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  if (res?.updated_loan) {
    await patchActiveLoanCacheRow(res.updated_loan, res.sync_version);
  } else {
    await invalidateMasterCache('active_loans');
  }
  return res;
}

export interface BatchFifoLoanRepaymentItem {
  loanId?: string;
  memberId?: string;
  loanTypeCode?: string;
  scheduleId?: string;
  termNumber?: number;
  period?: string;
  amount?: number;
  count?: number;
  paymentDate?: string;
  satker?: string;
  ref?: string;
  notes?: string;
}

export interface BatchFifoLoanRepaymentParams {
  action?: 'batch_fifo' | 'matrix_bulk_settle';
  items?: BatchFifoLoanRepaymentItem[];
  loanIds?: string[];
  year?: number;
  month?: number;
  cutoffDate?: string;
  paymentMethod?: string;
  batchRef?: string;
  satker?: string;
  recordCashFlow?: boolean;
  auditMode?: boolean;
  notes?: string;
}

export interface BatchFifoLoanRepaymentResult {
  success: boolean;
  action: string;
  totalLoans: number;
  totalSuccess: number;
  totalFailed: number;
  totalInstallmentsPaid: number;
  totalAmountCollected: number;
  cutoffDate: string;
  auditMode: boolean;
  cashFlowRefs: string[];
  errors: unknown[];
}

export async function batchFifoLoanRepayments(
  params: BatchFifoLoanRepaymentParams
): Promise<BatchFifoLoanRepaymentResult> {
  const payload: Record<string, unknown> = {
    action: params.action ?? 'batch_fifo',
  };

  if (Array.isArray(params.items)) {
    payload.items = params.items.map((item) => ({
      ...(item.loanId ? { loan_id: item.loanId } : {}),
      ...(item.memberId ? { member_id: item.memberId } : {}),
      ...(item.loanTypeCode ? { loan_type_code: item.loanTypeCode } : {}),
      ...(item.scheduleId ? { schedule_id: item.scheduleId } : {}),
      ...(item.termNumber !== undefined ? { term_number: item.termNumber } : {}),
      ...(item.period ? { period: item.period } : {}),
      ...(item.amount !== undefined ? { amount: item.amount } : {}),
      ...(item.count !== undefined ? { count: item.count } : {}),
      ...(item.paymentDate ? { payment_date: item.paymentDate } : {}),
      ...(item.satker ? { satker: item.satker } : {}),
      ...(item.ref ? { ref: item.ref } : {}),
      ...(item.notes ? { notes: item.notes } : {}),
    }));
  }
  if (Array.isArray(params.loanIds)) payload.loan_ids = params.loanIds;
  if (params.year !== undefined) payload.year = params.year;
  if (params.month !== undefined) payload.month = params.month;
  if (params.cutoffDate) payload.cutoff_date = params.cutoffDate;
  if (params.paymentMethod) payload.payment_method = params.paymentMethod;
  if (params.batchRef) payload.batch_ref = params.batchRef;
  if (params.satker) payload.satker = params.satker;
  if (params.recordCashFlow !== undefined) payload.record_cash_flow = params.recordCashFlow;
  if (params.auditMode !== undefined) payload.audit_mode = params.auditMode;
  if (params.notes) payload.notes = params.notes;

  const res = await apiFetch<BatchFifoLoanRepaymentResult>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  await invalidateMasterCache('active_loans');
  clearApprovalLoansCache();
  return res;
}

export interface ApprovalLoanCounts {
  pending: number;
  approved: number;
  rejected: number;
  paid: number;
  total: number;
}

const APPROVAL_CACHE_TTL_MS = 15_000;
const approvalLoansTabCache = new Map<
  LoanApplicationStatusTab,
  { data: any[]; fetchedAt: number }
>();
const approvalLoansInFlight = new Map<LoanApplicationStatusTab, Promise<any[]>>();
let approvalCountsCache: { data: ApprovalLoanCounts; fetchedAt: number } | null = null;
let approvalCountsInFlight: Promise<ApprovalLoanCounts> | null = null;

function tagRowsWithOrigin<T extends Record<string, any>>(rows: T[], origin: DataOrigin): T[] {
  const tagged = rows.map((row) =>
    row && typeof row === 'object' ? markDataOrigin({ ...row }, origin, { deep: true }) : row
  );
  return markDataOrigin(tagged, origin, { deep: false });
}

export function clearApprovalLoansCache(): void {
  approvalLoansTabCache.clear();
  approvalLoansInFlight.clear();
  approvalCountsCache = null;
  approvalCountsInFlight = null;
}

registerMasterSyncCacheClearer(clearApprovalLoansCache);

export interface RevertPendingLoanParams {
  loanId?: string;
  confirmationPhrase?: string;
}

export interface RevertPendingLoanResult {
  success: boolean;
  revertedCount: number;
  deletedCashFlow: number;
  message?: string;
}

export async function revertPendingLoan(
  params: RevertPendingLoanParams = {}
): Promise<RevertPendingLoanResult> {
  const payload: Record<string, unknown> = {};
  if (params.loanId) {
    payload.loan_id = String(params.loanId).trim();
  }
  if (params.confirmationPhrase !== undefined) {
    payload.confirmation_phrase = params.confirmationPhrase;
  }

  const res = await apiFetch<RevertPendingLoanResult>('/api/loans/revert-pending', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  await invalidateMasterCache('active_loans');
  clearApprovalLoansCache();
  return res;
}

export interface PrunableLoanSummaryYear {
  year: number;
  active_count: number;
  paid_count: number;
  prunable_count: number;
  eligible: boolean;
}

export interface PruneArchivedLoanSummariesResult {
  success: boolean;
  year: number;
  prunedLoansCount: number;
}

export async function getPrunableLoanSummaryYears(): Promise<PrunableLoanSummaryYear[]> {
  const res = await apiFetch<{ success?: boolean; years?: PrunableLoanSummaryYear[] }>(
    '/api/loans/prune-summaries',
    { method: 'GET' }
  );
  return Array.isArray(res?.years) ? res.years : [];
}

export async function pruneArchivedLoanSummaries(
  year: number
): Promise<PruneArchivedLoanSummariesResult> {
  const res = await apiFetch<PruneArchivedLoanSummariesResult>('/api/loans/prune-summaries', {
    method: 'POST',
    body: JSON.stringify({ year }),
  });
  clearPaidOffLoansReportCache();
  clearApprovalLoansCache();
  return res;
}

export interface CreateLoanApplicationParams {
  memberId: string;
  purpose: string;
  amount: number;
  tenor: number;
  loanTypeId?: string;
  loanTypeCode?: string;
  minThreshold?: number;
  topUpOptions?: {
    refinancedLoanId?: string | null;
    topupSettlementAmount?: number;
    replacedMonthlyInstallment?: number;
    minAllowedDateIso?: string | null;
  };
  financingScheme?: FinancingScheme;
  itemDescription?: string;
  costPrice?: number;
  markupAmount?: number;
  transactionDate?: string;
}

export const loanService = {
  getActiveLoanTypes,
  getSyncedActiveLoans,
  getRealtimeMemberLoans,
  normalizeEngine1LoanRow,
  buildVirtualSchedulesForLoanRow,
  getActiveSameTypeLoanSummary,
  formatLoanTypeDisplayName,
  syncInitialLoanBalances,
  bulkSettleLoanInstallments,
  bulkImportLoanTypes,
  cancelLoanPayment,
  batchFifoLoanRepayments,
  revertPendingLoan,
  getPrunableLoanSummaryYears,
  pruneArchivedLoanSummaries,

  async getAllLoanTypes(options?: {
    forceRefresh?: boolean;
    prefetchedVersions?: SyncVersionsResponse | null;
    onSyncMeta?: (meta: SyncMetadata) => void;
  }): Promise<LoanType[]> {
    const syncRes = await loadSyncedMasterData<LoanType[]>({
      tableName: 'loan_types',
      forceRefresh: options?.forceRefresh,
      prefetchedVersions: options?.prefetchedVersions,
      fetcher: async () => {
        const res = await apiFetch<{ products?: LoanType[]; loan_types?: LoanType[] }>(
          '/api/loans/products',
          { method: 'GET' }
        );
        return res.products || res.loan_types || [];
      },
    });
    options?.onSyncMeta?.({
      version: syncRes.version,
      source: syncRes.source,
      syncedAt: syncRes.syncedAt,
    });
    return syncRes.data;
  },

  async createLoanProduct(payload: Omit<LoanType, 'id'>): Promise<LoanType> {
    const res = await apiFetch<{ product?: LoanType; loan_type?: LoanType }>(
      '/api/loans/products',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    await invalidateMasterCache('loan_types');
    return (res.product || res.loan_type) as LoanType;
  },

  async updateLoanProduct(
    id: string,
    updates: Partial<Omit<LoanType, 'id'>>
  ): Promise<LoanType> {
    const res = await apiFetch<{ product?: LoanType; loan_type?: LoanType }>(
      '/api/loans/products',
      {
        method: 'PUT',
        body: JSON.stringify({ id, ...updates }),
      }
    );
    await invalidateMasterCache('loan_types');
    return (res.product || res.loan_type) as LoanType;
  },

  async deleteLoanProduct(id: string, soft: boolean = false): Promise<void> {
    const qs = new URLSearchParams({ id });
    if (soft) qs.set('soft', 'true');
    await apiFetch<{ success?: boolean }>(`/api/loans/products?${qs.toString()}`, {
      method: 'DELETE',
    });
    await invalidateMasterCache('loan_types');
  },

  async getLoanApplications(
    statusTab: LoanApplicationStatusTab = 'PENDING',
    options?: { forceRefresh?: boolean }
  ) {
    const forceRefresh = Boolean(options?.forceRefresh);
    if (!forceRefresh) {
      const cached = approvalLoansTabCache.get(statusTab);
      if (cached && Date.now() - cached.fetchedAt < APPROVAL_CACHE_TTL_MS) {
        return tagRowsWithOrigin(cached.data, 'INDEXEDDB_CACHE');
      }
      const inFlight = approvalLoansInFlight.get(statusTab);
      if (inFlight) {
        return inFlight;
      }
    }

    const reqPromise = apiFetch<{ loans?: any[] }>(
      `/api/loans?status=${encodeURIComponent(statusTab)}`,
      { method: 'GET' }
    )
      .then((res) => {
        const rows = Array.isArray(res.loans) ? res.loans : [];
        approvalLoansTabCache.set(statusTab, { data: rows, fetchedAt: Date.now() });
        return tagRowsWithOrigin(rows, 'D1_LIVE');
      })
      .finally(() => {
        if (approvalLoansInFlight.get(statusTab) === reqPromise) {
          approvalLoansInFlight.delete(statusTab);
        }
      });

    approvalLoansInFlight.set(statusTab, reqPromise);
    return reqPromise;
  },

  async getApprovalCounts(options?: { forceRefresh?: boolean }): Promise<ApprovalLoanCounts> {
    const forceRefresh = Boolean(options?.forceRefresh);
    if (!forceRefresh) {
      if (approvalCountsCache && Date.now() - approvalCountsCache.fetchedAt < APPROVAL_CACHE_TTL_MS) {
        return { ...approvalCountsCache.data };
      }
      if (approvalCountsInFlight) {
        return approvalCountsInFlight;
      }
    }

    const reqPromise = apiFetch<Partial<ApprovalLoanCounts>>(
      '/api/loans?mode=approval_counts',
      { method: 'GET' }
    )
      .then((res) => {
        const counts: ApprovalLoanCounts = {
          pending: Math.max(0, Math.trunc(Number(res?.pending) || 0)),
          approved: Math.max(0, Math.trunc(Number(res?.approved) || 0)),
          rejected: Math.max(0, Math.trunc(Number(res?.rejected) || 0)),
          paid: Math.max(0, Math.trunc(Number(res?.paid) || 0)),
          total: Math.max(0, Math.trunc(Number(res?.total) || 0)),
        };
        approvalCountsCache = { data: counts, fetchedAt: Date.now() };
        return { ...counts };
      })
      .finally(() => {
        if (approvalCountsInFlight === reqPromise) {
          approvalCountsInFlight = null;
        }
      });

    approvalCountsInFlight = reqPromise;
    return reqPromise;
  },

  clearApprovalLoansCache,

  async getPendingLoans() {
    return this.getLoanApplications('PENDING');
  },

  async getAllLoans() {
    return this.getLoanApplications('ALL');
  },

  async getLoans(statusTab: LoanApplicationStatusTab = 'ALL') {
    return this.getLoanApplications(statusTab);
  },

  async getActiveLoansWithSchedulesByMember(memberId: string): Promise<Loan[]> {
    if (!memberId) return [];
    const memberLoans = await getRealtimeMemberLoans(memberId);
    const activeLoans = memberLoans.filter(
      (loan) => !loan?.status || isRunningLoanStatus(loan.status)
    );
    if (activeLoans.length === 0) return [];

    const detailed = await Promise.all(
      activeLoans.map(async (loan) => {
        if (Array.isArray(loan.loan_schedules) && loan.loan_schedules.length > 0) {
          return loan;
        }
        const hasEngine1Shape =
          Boolean(loan.first_due_period) ||
          Number(loan.monthly_installment ?? 0) > 0 ||
          typeof loan.payment_history_json === 'string';
        if (hasEngine1Shape) {
          const virtualSchedules = buildVirtualSchedulesForLoanRow(loan);
          if (virtualSchedules.length > 0) {
            return {
              ...loan,
              loan_schedules: virtualSchedules,
            };
          }
        }
        try {
          const detail = await apiFetch<{ loan?: Loan; schedules?: LoanSchedule[] }>(
            `/api/loans/${encodeURIComponent(loan.id)}`,
            { method: 'GET' }
          );
          if (detail?.loan) {
            const normalizedDetail = normalizeEngine1LoanRow(detail.loan);
            const resolvedSchedules =
              Array.isArray(normalizedDetail.loan_schedules) &&
              normalizedDetail.loan_schedules.length > 0
                ? normalizedDetail.loan_schedules
                : Array.isArray(detail.schedules) && detail.schedules.length > 0
                  ? detail.schedules
                  : buildVirtualSchedulesForLoanRow(normalizedDetail);
            return {
              ...normalizedDetail,
              loan_schedules: resolvedSchedules,
            };
          }
        } catch {
          // Fallback ke data ringkas bila gagal memuat detail jadwal
        }
        return {
          ...loan,
          loan_schedules: buildVirtualSchedulesForLoanRow(loan),
        };
      })
    );
    return detailed;
  },

  async getLoanDetail(id: string) {
    const res = await apiFetch<{
      loan: any;
      schedules?: LoanSchedule[];
      repayments?: LoanRepayment[];
      refinanced_loan?: any;
      payment_history?: LoanPaymentHistoryEntry[];
      monthly_summary?: Record<string, LoanMonthlySummaryBucket>;
      yearly_summary?: Record<string, LoanYearlySummaryBucket>;
      closed_reason?: string | null;
    }>(`/api/loans/${encodeURIComponent(id)}`, {
      method: 'GET',
    });

    const normalizedLoan = res?.loan ? normalizeEngine1LoanRow(res.loan) : null;
    const schedules =
      Array.isArray(res?.schedules) && res.schedules.length > 0
        ? res.schedules
        : Array.isArray(normalizedLoan?.loan_schedules) && normalizedLoan.loan_schedules.length > 0
          ? normalizedLoan.loan_schedules
          : normalizedLoan
            ? buildVirtualSchedulesForLoanRow(normalizedLoan)
            : [];
    const repayments =
      Array.isArray(res?.repayments) && res.repayments.length > 0
        ? res.repayments
        : Array.isArray(normalizedLoan?.loan_repayments)
          ? normalizedLoan.loan_repayments
          : [];

    return {
      ...res,
      loan: normalizedLoan
        ? {
            ...normalizedLoan,
            loan_schedules: schedules,
            loan_repayments: repayments,
          }
        : null,
      schedules,
      repayments,
    };
  },

  async getLoanById(id: string) {
    const res = await apiFetch<{
      loan: any;
      schedules?: LoanSchedule[];
      repayments?: LoanRepayment[];
    }>(`/api/loans/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
    if (!res?.loan) {
      return res?.loan;
    }
    const normalized = normalizeEngine1LoanRow(res.loan);
    const schedules =
      Array.isArray(normalized.loan_schedules) && normalized.loan_schedules.length > 0
        ? normalized.loan_schedules
        : Array.isArray(res.schedules) && res.schedules.length > 0
          ? res.schedules
          : buildVirtualSchedulesForLoanRow(normalized);
    const repayments =
      Array.isArray(normalized.loan_repayments) && normalized.loan_repayments.length > 0
        ? normalized.loan_repayments
        : Array.isArray(res.repayments)
          ? res.repayments
          : [];

    return {
      ...normalized,
      loan_schedules: schedules,
      loan_repayments: repayments,
    };
  },

  async getLoanSchedules(loanId: string) {
    const res = await apiFetch<{
      schedules?: LoanSchedule[];
      loan?: { loan_schedules?: LoanSchedule[] } & Record<string, any>;
    }>(`/api/loans/${encodeURIComponent(loanId)}`, { method: 'GET' });
    if (Array.isArray(res?.schedules) && res.schedules.length > 0) {
      return res.schedules;
    }
    if (Array.isArray(res?.loan?.loan_schedules) && res.loan.loan_schedules.length > 0) {
      return res.loan.loan_schedules;
    }
    if (res?.loan) {
      return buildVirtualSchedulesForLoanRow(res.loan);
    }
    return [];
  },

  async deleteLoan(loanId: string): Promise<void> {
    await apiFetch<{ success?: boolean }>(`/api/loans/${encodeURIComponent(loanId)}`, {
      method: 'DELETE',
    });
    await invalidateMasterCache('active_loans');
  },

  async updateLoan(loanId: string, updates: Record<string, unknown>): Promise<Loan> {
    const res = await apiFetch<{ success?: boolean; loan: Loan }>(
      `/api/loans/${encodeURIComponent(loanId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(updates),
      }
    );
    await invalidateMasterCache('active_loans');
    return normalizeEngine1LoanRow(res.loan);
  },

  async getMemberTHP(memberId: string): Promise<{
    master_thp: number;
    active_installments: number;
    angsuran_lain_lain: number;
    savings_deduction: number;
    remaining_thp: number;
  }> {
    const [memberRes, loansRes, activeRates, rateConfig] = await Promise.all([
      apiFetch<{ member: any; deposits?: any[] }>(
        `/api/members/${encodeURIComponent(memberId)}`,
        { method: 'GET' }
      ),
      apiFetch<{ loans?: any[] }>(
        `/api/loans?member_id=${encodeURIComponent(memberId)}&status=ACTIVE&realtime=1`,
        { method: 'GET', cache: 'no-store' }
      ),
      getActiveSavingsRateTiers(new Date().getFullYear(), new Date().getMonth() + 1).catch(
        () => ({} as Record<string, number>)
      ),
      loadSavingsRateConfig(false).catch(() => null),
    ]);

    const memberData = memberRes?.member;
    if (!memberData) {
      throw new Error('Anggota tidak ditemukan.');
    }

    const cleanNumber = (val: any): number => {
      if (typeof val === 'number') return isNaN(val) ? 0 : val;
      if (!val) return 0;
      const str = String(val).trim().replace(/[,.]00$/, '');
      return Number(str.replace(/[^0-9]/g, '')) || 0;
    };

    const candidates = [
      memberData?.master_thp,
      memberData?.take_home_pay,
      memberData?.gaji_pokok,
      memberData?.base_salary,
      memberData?.salary,
    ];
    let resolvedThp = 0;
    for (const c of candidates) {
      if (c !== undefined && c !== null && c !== '') {
        const num = cleanNumber(c);
        if (num > 0) {
          resolvedThp = num;
          break;
        }
      }
    }

    const rawThp =
      resolvedThp > 0
        ? resolvedThp
        : (memberData?.take_home_pay ?? memberData?.master_thp ?? memberData?.salary ?? 0);
    const masterThp = cleanNumber(rawThp);

    const activeLoans = (loansRes?.loans ?? []).filter(
      (l) => !l?.status || isRunningLoanStatus(l.status)
    );
    const activeInstallments = activeLoans.reduce(
      (sum: number, loan: any) =>
        sum +
        Number(
          loan.monthly_target ??
            loan.planned_installment_amount ??
            loan.monthly_installment ??
            0
        ),
      0
    );

    let savingsDeduction = 0;
    try {
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = now.getMonth() + 1;
      const defaultWajibRate = activeRates['WAJIB'] || 200000;

      const memberDeposits = (memberRes?.deposits ?? []).filter(
        (dep: any) => !dep.is_terminated || Number(dep.is_terminated) === 0
      );

      if (memberDeposits.length > 0) {
        let total = 0;
        let hasWajib = false;
        let hasLebaran = false;
        for (const dep of memberDeposits) {
          const dtObj = Array.isArray(dep.deposit_types)
            ? dep.deposit_types[0]
            : dep.deposit_types;
          const rawCode = dtObj?.code ?? dep.deposit_type_code;
          const rawName = dtObj?.name ?? dep.deposit_type_name;
          const rawDefaultAmount = dtObj?.default_amount ?? dep.default_amount ?? 0;

          const code = String(rawCode || '').toUpperCase();
          const canonicalCode = normalizeDepositTypeCode(rawCode || rawName);
          if (code === 'POKOK' || code === 'SP' || canonicalCode === 'POKOK') {
            continue;
          }
          if (code === 'WAJIB' || code === 'SW' || canonicalCode === 'WAJIB') {
            hasWajib = true;
          }
          if (canonicalCode === 'LEBARAN') {
            hasLebaran = true;
            const resolvedLebaran = resolveMemberSavingsRate(
              memberId,
              'LEBARAN',
              currentYear,
              currentMonth,
              {
                globalTiers: rateConfig?.tiers,
                depositTypes: rateConfig?.depositTypes?.length
                  ? rateConfig.depositTypes
                  : [{ code: 'LEBARAN', default_amount: rawDefaultAmount }],
                memberLebaranRates: rateConfig?.memberLebaranRates,
              }
            );
            const rate =
              resolvedLebaran > 0
                ? resolvedLebaran
                : activeRates[code] || activeRates['LEBARAN'] || Number(rawDefaultAmount || 0);
            total += rate;
            continue;
          }
          const rate =
            activeRates[code] ||
            Number(rawDefaultAmount || 0) ||
            (code === 'WAJIB' || code === 'SW' ? defaultWajibRate : 0);
          total += rate;
        }
        if (!hasWajib && defaultWajibRate > 0) {
          total += defaultWajibRate;
        }
        if (!hasLebaran) {
          const fallbackLebaran = resolveMemberSavingsRate(
            memberId,
            'LEBARAN',
            currentYear,
            currentMonth,
            {
              globalTiers: rateConfig?.tiers,
              depositTypes: rateConfig?.depositTypes,
              memberLebaranRates: rateConfig?.memberLebaranRates,
            }
          );
          if (fallbackLebaran > 0) {
            total += fallbackLebaran;
          }
        }
        savingsDeduction = total;
      } else {
        const fallbackLebaran = resolveMemberSavingsRate(
          memberId,
          'LEBARAN',
          currentYear,
          currentMonth,
          {
            globalTiers: rateConfig?.tiers,
            depositTypes: rateConfig?.depositTypes,
            memberLebaranRates: rateConfig?.memberLebaranRates,
          }
        );
        savingsDeduction = defaultWajibRate + (activeRates['BELANJA'] || 0) + fallbackLebaran;
      }
    } catch (err) {
      console.warn('Gagal memuat potongan simpanan aktif, fallback default:', err);
      savingsDeduction = 200000;
    }

    const angsuranLainLain = cleanNumber(memberData?.angsuran_lain_lain);
    const remainingThp = masterThp - activeInstallments - angsuranLainLain - savingsDeduction;

    return {
      master_thp: masterThp,
      active_installments: activeInstallments,
      angsuran_lain_lain: angsuranLainLain,
      savings_deduction: savingsDeduction,
      remaining_thp: remainingThp,
    };
  },

  async applyLoan(
    memberId: string,
    purpose: string,
    amount: number,
    tenor: number,
    loanTypeId?: string,
    minThreshold: number = MIN_REMAINING_THP,
    topUpOptions?: {
      refinancedLoanId?: string | null;
      topupSettlementAmount?: number;
      replacedMonthlyInstallment?: number;
      minAllowedDateIso?: string | null;
      prevalidatedRemainingThp?: number;
    },
    goodsOptions?: {
      financingScheme?: FinancingScheme;
      itemDescription?: string;
      costPrice?: number;
      markupAmount?: number;
    },
    transactionDate?: string,
    loanTypeCode?: string
  ) {
    const normalizedExplicitTypeCode =
      typeof loanTypeCode === 'string' && loanTypeCode.trim()
        ? loanTypeCode.trim().toUpperCase()
        : undefined;
    const trimmedLoanTypeId =
      typeof loanTypeId === 'string' && loanTypeId.trim() ? loanTypeId.trim() : undefined;

    if (
      normalizedExplicitTypeCode === 'BAYAR_SENDIRI' ||
      (trimmedLoanTypeId && trimmedLoanTypeId.toUpperCase() === 'BAYAR_SENDIRI')
    ) {
      throw new Error(
        'Pinjaman BAYAR_SENDIRI diproses melalui Mesin 3 (Piutang Bergulir) via flexibleCreditService, bukan melalui pinjaman berjadwal Mesin 1.'
      );
    }

    const isGoodsMarkup = goodsOptions?.financingScheme === 'GOODS_MARKUP';
    let effectiveAmount = Number(amount || 0);
    let costPrice = effectiveAmount;
    let markupAmount = 0;
    let itemDescription: string | undefined;

    if (isGoodsMarkup) {
      itemDescription = String(goodsOptions?.itemDescription || '').trim();
      if (!itemDescription) {
        throw new Error(
          'Nama / spesifikasi barang wajib diisi untuk skema pembiayaan barang.'
        );
      }
      costPrice = Math.round(Number(goodsOptions?.costPrice || 0));
      if (costPrice <= 0) {
        throw new Error('Harga beli / modal supplier harus lebih besar dari Rp 0.');
      }
      markupAmount = Math.round(Number(goodsOptions?.markupAmount ?? 0));
      if (markupAmount < 0) {
        throw new Error('Margin keuntungan koperasi tidak boleh bernilai negatif.');
      }
      effectiveAmount = costPrice + markupAmount;
    } else {
      markupAmount = 0;
      costPrice = effectiveAmount;
    }

    const monthlyTarget = Math.round(effectiveAmount / tenor);
    const settlementAmount = Math.max(0, Number(topUpOptions?.topupSettlementAmount || 0));
    const replacedInstallment = Math.max(
      0,
      Number(topUpOptions?.replacedMonthlyInstallment || 0)
    );
    const grossDisbursementBase = isGoodsMarkup ? costPrice : effectiveAmount;

    if (settlementAmount > 0 && grossDisbursementBase <= settlementAmount) {
      const baseLabel = isGoodsMarkup
        ? 'Harga modal / nilai pencairan baru'
        : 'Plafon pinjaman baru';
      throw new Error(
        `${baseLabel} (Rp ${grossDisbursementBase.toLocaleString('id-ID')}) harus lebih besar dari sisa pinjaman lama yang dilunasi (Rp ${settlementAmount.toLocaleString('id-ID')}).`
      );
    }

    const hasPrevalidatedThp =
      typeof topUpOptions?.prevalidatedRemainingThp === 'number' &&
      Number.isFinite(topUpOptions.prevalidatedRemainingThp);
    const remaining_thp = hasPrevalidatedThp
      ? topUpOptions!.prevalidatedRemainingThp!
      : (await this.getMemberTHP(memberId)).remaining_thp;
    const effectiveRemainingThp = remaining_thp + replacedInstallment;
    const eligibility = calculateTHPEligibility(
      effectiveRemainingThp,
      monthlyTarget,
      minThreshold
    );
    if (!eligibility.isEligible) {
      throw new Error(
        `Pengajuan ditolak: Sisa THP setelah pemotongan (Rp ${eligibility.finalRemainingThp.toLocaleString('id-ID')}) kurang Rp ${eligibility.shortfall.toLocaleString('id-ID')} dari batas minimal Rp ${minThreshold.toLocaleString('id-ID')}.`
      );
    }

    let targetLoanTypeId = trimmedLoanTypeId;
    let resolvedLoanTypeCode = normalizedExplicitTypeCode;

    if (!targetLoanTypeId) {
      const activeTypes = await getActiveLoanTypes();
      if (!activeTypes || activeTypes.length === 0) {
        throw new Error('Tidak ada Tipe Pinjaman (Loan Type) yang aktif di sistem.');
      }
      const matchedType = resolvedLoanTypeCode
        ? activeTypes.find(
            (lt) =>
              String(lt.code || '').trim().toUpperCase() === resolvedLoanTypeCode
          ) ?? activeTypes[0]
        : activeTypes[0];
      targetLoanTypeId = matchedType.id;
      if (!resolvedLoanTypeCode && matchedType.code) {
        resolvedLoanTypeCode = String(matchedType.code).trim().toUpperCase();
      }
      if (resolvedLoanTypeCode === 'BAYAR_SENDIRI') {
        throw new Error(
          'Pinjaman BAYAR_SENDIRI diproses melalui Mesin 3 (Piutang Bergulir) via flexibleCreditService, bukan melalui pinjaman berjadwal Mesin 1.'
        );
      }
    }

    const effectiveNotes = isGoodsMarkup
      ? purpose && purpose.trim()
        ? purpose.trim()
        : `Pembiayaan Barang: ${itemDescription}`
      : purpose;

    const trimmedTxDate = typeof transactionDate === 'string' ? transactionDate.trim() : '';
    const effectiveTransactionDate = isValidYmdString(trimmedTxDate)
      ? trimmedTxDate
      : formatDateYmd(new Date());

    if (
      topUpOptions?.minAllowedDateIso &&
      isValidYmdString(topUpOptions.minAllowedDateIso) &&
      effectiveTransactionDate < topUpOptions.minAllowedDateIso
    ) {
      throw new Error(
        `Tanggal pengajuan/pencairan (${effectiveTransactionDate}) tidak boleh lebih awal dari batas periode tunggakan pertama pinjaman sejenis (${topUpOptions.minAllowedDateIso}).`
      );
    }

    const payload: Record<string, unknown> = {
      member_id: memberId,
      ...(targetLoanTypeId ? { loan_type_id: targetLoanTypeId } : {}),
      ...(resolvedLoanTypeCode ? { loan_type_code: resolvedLoanTypeCode } : {}),
      principal_amount: effectiveAmount,
      agreed_tenor_months: tenor,
      planned_installment_amount: monthlyTarget,
      amount: effectiveAmount,
      tenor,
      monthly_target: monthlyTarget,
      purpose: effectiveNotes,
      notes: effectiveNotes,
      transaction_date: effectiveTransactionDate,
      financing_scheme: isGoodsMarkup ? 'GOODS_MARKUP' : 'CASH_ZERO_INTEREST',
      cost_price: costPrice,
      markup_amount: isGoodsMarkup ? markupAmount : 0,
      ...(isGoodsMarkup ? { item_description: itemDescription } : {}),
      ...(topUpOptions?.refinancedLoanId
        ? { refinanced_loan_id: topUpOptions.refinancedLoanId }
        : {}),
      ...(settlementAmount > 0 ? { topup_settlement_amount: settlementAmount } : {}),
    };

    const res = await apiFetch<{ success?: boolean; loan: Loan }>('/api/loans', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    const createdStatus = String(res.loan?.status || 'pending').trim().toLowerCase();
    if (createdStatus === 'pending' || createdStatus === 'draft') {
      clearApprovalLoansCache();
    } else {
      await invalidateMasterCache('active_loans');
      clearApprovalLoansCache();
    }
    return res.loan;
  },

  async createLoanApplication(params: CreateLoanApplicationParams) {
    return this.applyLoan(
      params.memberId,
      params.purpose,
      params.amount,
      params.tenor,
      params.loanTypeId,
      params.minThreshold ?? MIN_REMAINING_THP,
      params.topUpOptions,
      params.financingScheme
        ? {
            financingScheme: params.financingScheme,
            itemDescription: params.itemDescription,
            costPrice: params.costPrice,
            markupAmount: params.markupAmount,
          }
        : undefined,
      params.transactionDate,
      params.loanTypeCode
    );
  },

  async createLoan(
    params: CreateLoanApplicationParams | Record<string, unknown>
  ): Promise<Loan> {
    if (
      params &&
      typeof params === 'object' &&
      'memberId' in params &&
      typeof (params as CreateLoanApplicationParams).memberId === 'string'
    ) {
      return this.createLoanApplication(params as CreateLoanApplicationParams);
    }
    const rawParams = (params ?? {}) as Record<string, unknown>;
    const rawTypeCandidates = [
      rawParams.loan_type_code,
      rawParams.loanTypeCode,
      rawParams.loan_type,
      rawParams.loan_type_id,
      rawParams.loanTypeId,
    ];
    if (
      rawTypeCandidates.some(
        (candidate) =>
          typeof candidate === 'string' &&
          candidate.trim().toUpperCase() === 'BAYAR_SENDIRI'
      )
    ) {
      throw new Error(
        'Pinjaman BAYAR_SENDIRI diproses melalui Mesin 3 (Piutang Bergulir) via flexibleCreditService, bukan melalui pinjaman berjadwal Mesin 1.'
      );
    }
    const res = await apiFetch<{ success?: boolean; loan: Loan }>('/api/loans', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    await invalidateMasterCache('active_loans');
    clearApprovalLoansCache();
    return res.loan;
  },

  async submitLoan(
    params: CreateLoanApplicationParams | Record<string, unknown>
  ): Promise<Loan> {
    return this.createLoan(params);
  },

  async approveLoan(loanId: string, disbursedDate?: string): Promise<Loan> {
    const res = await apiFetch<{
      success?: boolean;
      loan: Loan;
      updated_loan?: Record<string, any> | null;
      settled_loan_id?: string | null;
      settled_loan_ids?: string[];
      sync_version?: number;
    }>(
      `/api/loans/${encodeURIComponent(loanId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(
          disbursedDate
            ? { disbursed_date: disbursedDate, transaction_date: disbursedDate }
            : {}
        ),
      }
    );

    clearApprovalLoansCache();

    const patchRow = res.updated_loan ?? res.loan;
    if (patchRow && typeof patchRow === 'object' && patchRow.id) {
      const settledIds = new Set<string>(
        [
          ...(Array.isArray(res.settled_loan_ids) ? res.settled_loan_ids : []),
          ...(res.settled_loan_id ? [res.settled_loan_id] : []),
        ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      );
      const normalized = markDataOrigin(normalizeEngine1LoanRow(patchRow), 'D1_LIVE');
      await patchCachedMasterData<Loan[]>(
        'active_loans',
        (current) => {
          const list = Array.isArray(current) ? current : [];
          const filtered = list.filter(
            (item) => item.id !== normalized.id && !settledIds.has(item.id)
          );
          return [normalized, ...filtered];
        },
        res.sync_version
      );
    } else {
      await invalidateMasterCache('active_loans');
    }

    return res.loan;
  },

  async approveLoanApplication(loanId: string, disbursedDate?: string): Promise<Loan> {
    return this.approveLoan(loanId, disbursedDate);
  },

  async rejectLoan(loanId: string, reason?: string) {
    await apiFetch<{ success?: boolean; loan?: Loan }>(
      `/api/loans/${encodeURIComponent(loanId)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }
    );
    clearApprovalLoansCache();
    return true;
  },

  /**
   * Pembayaran angsuran terisolasi khusus pada satu baris jadwal tertentu (scheduleId)
   */
  async paySchedule(
    loanId: string,
    scheduleId: string,
    paymentAmount: number,
    paymentMethod: string = 'CASH',
    notes?: string,
    receiptNumber?: string
  ): Promise<PayScheduleResult> {
    const res = await apiFetch<PayScheduleResult>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        loan_id: loanId,
        schedule_id: scheduleId,
        amount_paid: paymentAmount,
        payment_method: paymentMethod || 'CASH',
        notes: notes || 'Pelunasan parsial jadwal periode terkait',
        receipt_number: receiptNumber?.trim() || undefined,
      }),
    });

    await invalidateMasterCache('active_loans');

    return {
      success: true,
      newStatus: res.newStatus,
      newPaidTotal: res.newPaidTotal !== undefined ? Number(res.newPaidTotal) : undefined,
      sisaPinjaman: res.sisaPinjaman !== undefined ? Number(res.sisaPinjaman) : undefined,
      isAllPaid: Boolean(res.isAllPaid),
      repaymentId: res.repaymentId,
      receiptNumber: res.receiptNumber,
    };
  },

  async makePayment(
    loanId: string,
    paymentAmount: number,
    paymentMethod: string = 'CASH',
    notes?: string,
    scheduleId?: string,
    receiptNumber?: string
  ): Promise<MakePaymentResult> {
    if (scheduleId) {
      return receiptNumber !== undefined
        ? this.paySchedule(loanId, scheduleId, paymentAmount, paymentMethod, notes, receiptNumber)
        : this.paySchedule(loanId, scheduleId, paymentAmount, paymentMethod, notes);
    }

    const res = await apiFetch<MakePaymentResult>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        loan_id: loanId,
        amount_paid: paymentAmount,
        payment_method: paymentMethod || 'CASH',
        notes: notes || 'Pembayaran angsuran pinjaman (FIFO)',
        receipt_number: receiptNumber?.trim() || undefined,
      }),
    });

    await invalidateMasterCache('active_loans');

    return {
      success: true,
      excess_amount: Number(res.excess_amount ?? 0),
      sisaPinjaman: res.sisaPinjaman !== undefined ? Number(res.sisaPinjaman) : undefined,
      isAllPaid: Boolean(res.isAllPaid),
    };
  },

  async payLoanInstallment(params: {
    loanId: string;
    scheduleId?: string;
    termNumber?: number;
    amountPaid?: number;
    paymentMethod?: string;
    notes?: string;
    receiptNumber?: string;
    effectiveDate?: string;
    accountingPeriod?: string;
    auditMode?: boolean;
  }) {
    const payload: Record<string, unknown> = {
      action: 'pay',
      loan_id: params.loanId,
      payment_method: params.paymentMethod || 'CASH',
    };
    if (params.scheduleId) payload.schedule_id = params.scheduleId;
    if (params.termNumber !== undefined) payload.term_number = params.termNumber;
    if (params.amountPaid !== undefined) payload.amount_paid = params.amountPaid;
    if (params.notes) payload.notes = params.notes;
    if (params.receiptNumber?.trim()) payload.receipt_number = params.receiptNumber.trim();
    if (params.effectiveDate) payload.effective_date = params.effectiveDate;
    if (params.accountingPeriod) payload.accounting_period = params.accountingPeriod;
    if (params.auditMode !== undefined) payload.audit_mode = params.auditMode;

    const res = await apiFetch<PayScheduleResult & MakePaymentResult>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    await invalidateMasterCache('active_loans');
    return res;
  },

  async recordLoanRepayment(params: {
    loanId: string;
    amountPaid: number;
    paymentMethod?: string;
    scheduleId?: string;
    notes?: string;
    receiptNumber?: string;
  }) {
    const method = params.paymentMethod || 'CASH';
    if (params.scheduleId) {
      return this.paySchedule(
        params.loanId,
        params.scheduleId,
        params.amountPaid,
        method,
        params.notes,
        params.receiptNumber
      );
    }
    return this.makePayment(
      params.loanId,
      params.amountPaid,
      method,
      params.notes,
      undefined,
      params.receiptNumber
    );
  },

  async fullPayoff(loanId: string, paymentMethod: string, notes?: string) {
    const schedules = await this.getLoanSchedules(loanId);
    let totalRequired = 0;
    for (const schedule of schedules || []) {
      const statusLower = String(schedule.status || '').trim().toLowerCase();
      if (statusLower === 'paid') continue;
      totalRequired += Math.max(0, Number(schedule.target_amount) - Number(schedule.paid_amount));
    }

    if (totalRequired > 0) {
      await this.makePayment(loanId, totalRequired, paymentMethod, notes || 'Pelunasan Penuh');
    }

    return { success: true };
  },

  /**
   * Penyelarasan in-memory porsi pokok & margin pada jadwal pembiayaan barang
   * secara deterministik berbasis data D1 tanpa kueri tambahan.
   */
  async reconcileOverpaidSchedules(
    _loanId: string,
    loanData: any,
    schedules: any[]
  ): Promise<{ schedules: any[]; sisaPinjaman?: number; repaired: boolean }> {
    if (!Array.isArray(schedules) || schedules.length === 0) {
      return { schedules: schedules || [], repaired: false };
    }

    const totalAkad = Math.round(Number(loanData?.principal_amount || loanData?.amount || 0));
    const totalMargin = Math.round(Number(loanData?.markup_amount || 0));

    if (!isGoodsMarkupLoan(loanData) || totalAkad <= 0 || totalMargin <= 0) {
      return { schedules, repaired: false };
    }

    const rebalanced = rebalanceGoodsMarkupSchedulePortions(schedules, totalAkad, totalMargin);
    let changed = false;
    for (let i = 0; i < schedules.length; i++) {
      const orig = schedules[i];
      const next = rebalanced[i];
      if (
        orig &&
        next &&
        (Math.round(Number(orig.margin_portion ?? -1)) !== next.margin_portion ||
          Math.round(Number(orig.principal_portion ?? -1)) !== next.principal_portion)
      ) {
        changed = true;
        break;
      }
    }

    if (!changed) {
      return { schedules, repaired: false };
    }

    const totalPaidAll = rebalanced.reduce(
      (sum, s) => sum + Math.round(Number(s.paid_amount || 0)),
      0
    );
    const sisaPinjaman = Math.max(0, totalAkad - totalPaidAll);

    return { schedules: rebalanced, sisaPinjaman, repaired: true };
  },

  getLoanSettings,
  updateLoanSettings,
};
