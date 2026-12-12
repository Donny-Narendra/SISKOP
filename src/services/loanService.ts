import { apiFetch } from '../lib/apiClient';
import {
  loadSyncedMasterData,
  getCachedMasterIfFresh,
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  invalidateMasterCache,
  markMasterVersionChecked,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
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
export type { LoanType, FinancingScheme };

export interface Loan {
  id: string;
  loan_number?: string;
  member_id: string;
  loan_type_id?: string;
  refinanced_loan_id?: string | null;
  topup_settlement_amount?: number;
  topup_old_loan_numbers?: string[];
  notes: string;
  amount: number;
  principal_amount?: number;
  item_description?: string | null;
  cost_price?: number;
  markup_amount?: number;
  agreed_tenor_months?: number;
  planned_installment_amount?: number;
  tenor: number;
  monthly_target: number;
  sisa_pinjaman?: number;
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
  disbursed_at: string | null;
  transaction_date?: string | null;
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
  due_date: string;
  target_amount: number;
  principal_portion?: number;
  margin_portion?: number;
  paid_amount: number;
  status: 'unpaid' | 'partial' | 'paid';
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

  return {
    insertedCount,
    skippedCount,
    skippedNrps,
    effectiveDate: resolvedEffectiveDate,
  };
}

/**
 * Menghitung sisa kewajiban riil sebuah kontrak pinjaman langsung dari:
 * total_tagihan - SUM(paid_amount) di loan_schedules / loan_installments,
 * dengan fallback ke sisa_pinjaman jika jadwal angsuran belum tersedia.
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
  const rows: any[] =
    Array.isArray(loan?.loan_schedules) && loan.loan_schedules.length > 0
      ? loan.loan_schedules
      : Array.isArray(loan?.loan_installments)
        ? loan.loan_installments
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

export const loanService = {
  getActiveLoanTypes,
  getActiveSameTypeLoanSummary,
  syncInitialLoanBalances,
  bulkSettleLoanInstallments,
  bulkImportLoanTypes,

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

  async getLoanApplications(statusTab: LoanApplicationStatusTab = 'PENDING') {
    const res = await apiFetch<{ loans?: any[] }>(
      `/api/loans?status=${encodeURIComponent(statusTab)}`,
      { method: 'GET' }
    );
    return res.loans ?? [];
  },

  async getPendingLoans() {
    return this.getLoanApplications('PENDING');
  },

  async getAllLoans() {
    return this.getLoanApplications('ALL');
  },

  async getActiveLoansWithSchedulesByMember(memberId: string): Promise<Loan[]> {
    if (!memberId) return [];
    const listRes = await apiFetch<{ loans?: Loan[] }>(
      `/api/loans?member_id=${encodeURIComponent(memberId)}&status=ACTIVE`,
      { method: 'GET' }
    );
    const activeLoans = (listRes.loans ?? []).filter(
      (loan) => !loan?.status || isRunningLoanStatus(loan.status)
    );
    if (activeLoans.length === 0) return [];

    const detailed = await Promise.all(
      activeLoans.map(async (loan) => {
        try {
          const detail = await apiFetch<{ loan?: Loan; schedules?: LoanSchedule[] }>(
            `/api/loans/${encodeURIComponent(loan.id)}`,
            { method: 'GET' }
          );
          if (detail?.loan) {
            return {
              ...detail.loan,
              loan_schedules: detail.loan.loan_schedules ?? detail.schedules ?? [],
            };
          }
        } catch {
          // Fallback ke data ringkas bila gagal memuat detail jadwal
        }
        return loan;
      })
    );
    return detailed;
  },

  async getLoanById(id: string) {
    const res = await apiFetch<{ loan: any }>(`/api/loans/${encodeURIComponent(id)}`, {
      method: 'GET',
    });
    return res.loan;
  },

  async getLoanSchedules(loanId: string) {
    const res = await apiFetch<{ schedules?: LoanSchedule[]; loan?: { loan_schedules?: LoanSchedule[] } }>(
      `/api/loans/${encodeURIComponent(loanId)}`,
      { method: 'GET' }
    );
    return res.schedules ?? res.loan?.loan_schedules ?? [];
  },

  async deleteLoan(loanId: string): Promise<void> {
    await apiFetch<{ success?: boolean }>(`/api/loans/${encodeURIComponent(loanId)}`, {
      method: 'DELETE',
    });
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
        `/api/loans?member_id=${encodeURIComponent(memberId)}&status=ACTIVE`,
        { method: 'GET' }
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
        sum + Number(loan.monthly_target ?? loan.planned_installment_amount ?? 0),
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
    },
    goodsOptions?: {
      financingScheme?: FinancingScheme;
      itemDescription?: string;
      costPrice?: number;
      markupAmount?: number;
    },
    transactionDate?: string
  ) {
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

    const monthlyTarget = isGoodsMarkup
      ? Math.round(effectiveAmount / tenor)
      : Math.round(effectiveAmount / tenor);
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

    const { remaining_thp } = await this.getMemberTHP(memberId);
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

    let targetLoanTypeId = loanTypeId;
    if (!targetLoanTypeId) {
      const activeTypes = await getActiveLoanTypes();
      if (!activeTypes || activeTypes.length === 0) {
        throw new Error('Tidak ada Tipe Pinjaman (Loan Type) yang aktif di sistem.');
      }
      targetLoanTypeId = activeTypes[0].id;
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
      loan_type_id: targetLoanTypeId,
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

    return res.loan;
  },

  async createLoanApplication(params: {
    memberId: string;
    purpose: string;
    amount: number;
    tenor: number;
    loanTypeId?: string;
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
  }) {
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
      params.transactionDate
    );
  },

  async approveLoan(loanId: string, disbursedDate?: string): Promise<Loan> {
    const res = await apiFetch<{ success?: boolean; loan: Loan }>(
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

    return {
      success: true,
      excess_amount: Number(res.excess_amount ?? 0),
      sisaPinjaman: res.sisaPinjaman !== undefined ? Number(res.sisaPinjaman) : undefined,
      isAllPaid: Boolean(res.isAllPaid),
    };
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
