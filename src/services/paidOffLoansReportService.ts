import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache, registerMasterSyncCacheClearer } from '../utils/masterSyncCache';
import { markDataOrigin, type DataOrigin } from '../utils/dataOrigin';
import { isValidPeriodKey, parseLoanPaymentHistoryJson } from '../shared/engines/loanScheduleEngine';
import {
  buildVirtualSchedulesForLoanRow,
  calculateRepaymentPortions,
  loanService,
} from './loanService';
import type { KoperasiProfile } from './settingsService';
import { formatTanggalLahirWithAge } from '../utils/dateUtils';

export interface LoanTypeOption {
  id: string;
  code: string;
  name: string;
}

export interface PaidOffLoanScheduleItem {
  id: string;
  periodNumber: number;
  dueDate: string;
  targetAmount: number;
  paidAmount: number;
  principalPortion?: number;
  marginPortion?: number;
  status: string;
  paymentDate?: string | null;
  paymentMethod?: string | null;
  receiptNumber?: string | null;
  notes?: string | null;
}

export interface PaidOffLoanRepaymentItem {
  id: string;
  scheduleId: string | null;
  periodNumber?: number | null;
  amountPaid: number;
  principalPortion?: number;
  marginPortion?: number;
  paymentDate: string | null;
  paymentMethod?: string | null;
  receiptNumber?: string | null;
  notes?: string | null;
}

export interface PaidOffLoanReportRow {
  id: string;
  loanId: string;
  loanNumber: string;
  memberId: string;
  memberName: string;
  nrp: string;
  tanggal_lahir: string | null;
  loanTypeId: string;
  loanTypeCode?: string | null;
  loanTypeName: string;
  closedReason?: string | null;
  closedAt?: string | null;
  financingScheme?: 'CASH_ZERO_INTEREST' | 'GOODS_MARKUP' | string | null;
  itemDescription?: string | null;
  costPrice?: number;
  markupAmount?: number;
  notes?: string | null;
  principalAmount: number;
  tenor: number;
  monthlyInstallment: number;
  totalPaid: number;
  disbursedAt: string | null;
  paidOffDate: string | null;
  paidOffYear: number | null;
  status: 'completed' | 'paid_off';
  paidPeriodsCount: number;
  schedules: PaidOffLoanScheduleItem[];
  repayments?: PaidOffLoanRepaymentItem[];
}

export interface PaidOffLoansSummary {
  totalPaidOffLoans: number;
  uniqueMembersCount: number;
  totalPrincipalAmount: number;
  totalPaidAmount: number;
  rows: PaidOffLoanReportRow[];
}

const INDO_MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des',
];

const INDO_MONTHS_FULL = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function formatRp(amount: number = 0): string {
  return 'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');
}

function isPerPeriodMigrationRepayment(rep: any): boolean {
  if (!rep) return false;
  const methodUpper = String(rep.payment_method ?? rep.paymentMethod ?? '')
    .trim()
    .toUpperCase();
  const receiptUpper = String(rep.receipt_number ?? rep.receiptNumber ?? '')
    .trim()
    .toUpperCase();
  return methodUpper === 'SALDO_AWAL_MIGRASI' || receiptUpper.startsWith('KW-MIGRASI/');
}

function isLegacyLumpSumSaldoAwalRepayment(rep: any): boolean {
  if (!rep || isPerPeriodMigrationRepayment(rep)) return false;
  const methodUpper = String(rep.payment_method ?? rep.paymentMethod ?? '')
    .trim()
    .toUpperCase();
  const notesLower = String(rep.notes ?? '').trim().toLowerCase();
  const hasScheduleId = Boolean(rep.schedule_id ?? rep.scheduleId);

  if (notesLower.includes('total terangsur saldo awal')) {
    return true;
  }
  return !hasScheduleId && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL');
}

export function filterRedundantLegacySaldoAwalRepayments<T>(
  repayments: T[]
): { cleaned: T[]; redundant: T[] } {
  const list = Array.isArray(repayments) ? repayments : [];
  if (!list.some((r) => isPerPeriodMigrationRepayment(r))) {
    return { cleaned: list, redundant: [] };
  }
  const cleaned: T[] = [];
  const redundant: T[] = [];
  for (const rep of list) {
    if (isLegacyLumpSumSaldoAwalRepayment(rep)) {
      redundant.push(rep);
    } else {
      cleaned.push(rep);
    }
  }
  return { cleaned, redundant };
}

export function formatReportDate(dateStr?: string | null, fullMonth = false): string {
  if (!dateStr) return '-';
  const trimmed = String(dateStr).trim();
  if (!trimmed) return '-';

  const ymdMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10);
    const day = parseInt(ymdMatch[3], 10);
    const monthArr = fullMonth ? INDO_MONTHS_FULL : INDO_MONTHS_SHORT;
    const monthLabel = monthArr[month - 1] || String(month);
    return `${day} ${monthLabel} ${year}`;
  }

  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return trimmed;
  const monthArr = fullMonth ? INDO_MONTHS_FULL : INDO_MONTHS_SHORT;
  return `${parsed.getDate()} ${monthArr[parsed.getMonth()]} ${parsed.getFullYear()}`;
}

function extractYearFromDate(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const trimmed = String(dateStr).trim();
  const match = trimmed.match(/^(\d{4})/);
  if (match) {
    const y = parseInt(match[1], 10);
    if (!isNaN(y) && y > 1900) return y;
  }
  const d = new Date(trimmed);
  if (!isNaN(d.getTime())) {
    return d.getFullYear();
  }
  return null;
}

function toTimestamp(dateStr?: string | null): number {
  if (!dateStr) return 0;
  const d = new Date(dateStr);
  const t = d.getTime();
  return isNaN(t) ? 0 : t;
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

function normalizeDateYmd(value?: string | null): string {
  if (!value) return '';
  const match = String(value).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (!match) return '';
  const ymd = `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  return isValidYmdString(ymd) ? ymd : '';
}

export function getLocalTodayYmd(referenceDate: Date = new Date()): string {
  const y = referenceDate.getFullYear();
  const m = String(referenceDate.getMonth() + 1).padStart(2, '0');
  const d = String(referenceDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function clampIsoOrYmdToToday(
  rawDate: string | null | undefined,
  todayYmd: string = getLocalTodayYmd()
): string | null {
  if (!rawDate) return null;
  const trimmed = String(rawDate).trim();
  if (!trimmed) return null;

  const safeToday = isValidYmdString(todayYmd) ? todayYmd.trim() : getLocalTodayYmd();

  const ymdMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/);
  if (ymdMatch) {
    const datePart = `${ymdMatch[1]}-${ymdMatch[2].padStart(2, '0')}-${ymdMatch[3].padStart(2, '0')}`;
    const rest = ymdMatch[4] || '';
    const isIsoTimestamp = rest.startsWith('T') || /^\s+\d{2}:\d{2}/.test(rest);
    if (isValidYmdString(datePart) && datePart > safeToday) {
      return isIsoTimestamp ? `${safeToday}T08:00:00.000Z` : safeToday;
    }
    return trimmed;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const parsedYmd = getLocalTodayYmd(parsed);
    if (parsedYmd > safeToday) {
      return trimmed.includes(':') ? `${safeToday}T08:00:00.000Z` : safeToday;
    }
  }

  return trimmed;
}

function isScheduleSettled(sched: any): boolean {
  if (!sched) return false;
  if (String(sched.status || '').toLowerCase() === 'paid') return true;
  const target = Math.round(Number(sched.target_amount || 0));
  const paid = Math.round(Number(sched.paid_amount || 0));
  if (target <= 0) return false;
  return paid >= target || Math.abs(target - paid) <= 5;
}

function unwrapRelation<T = any>(rel: T | T[] | null | undefined): T | null {
  if (!rel) return null;
  return Array.isArray(rel) ? (rel[0] ?? null) : rel;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function hasEngine1PaidOffShape(loan: any): boolean {
  if (!loan || typeof loan !== 'object') return false;
  if (typeof loan.first_due_period === 'string' && isValidPeriodKey(loan.first_due_period.trim())) {
    return true;
  }
  if (
    loan.monthly_installment !== undefined &&
    loan.monthly_installment !== null &&
    Number(loan.monthly_installment) > 0
  ) {
    return true;
  }
  if (
    typeof loan.payment_history_json === 'string' &&
    loan.payment_history_json.trim().length > 0 &&
    loan.payment_history_json.trim() !== '[]'
  ) {
    return true;
  }
  if (typeof loan.closed_reason === 'string' && loan.closed_reason.trim().length > 0) {
    return true;
  }
  return false;
}

const PAID_OFF_REPORT_CACHE_TTL_MS = 15_000;

interface PaidOffReportCacheEntry {
  summary: PaidOffLoansSummary;
  fetchedAt: number;
}

let paidOffReportCache: PaidOffReportCacheEntry | null = null;
let paidOffReportInFlight: Promise<PaidOffLoansSummary> | null = null;

function tagRowsWithOrigin<T extends object>(rows: T[], origin: DataOrigin): T[] {
  return rows.map((row) => markDataOrigin({ ...row }, origin, { deep: false }));
}

export function clearPaidOffLoansReportCache(): void {
  paidOffReportCache = null;
  paidOffReportInFlight = null;
}

registerMasterSyncCacheClearer(clearPaidOffLoansReportCache);

export interface GetPaidOffLoansReportOptions {
  fiscalYear?: number;
  forceRefresh?: boolean;
}

function buildPaidOffLoansSummaryView(
  allRows: PaidOffLoanReportRow[],
  origin: DataOrigin,
  fiscalYear?: number
): PaidOffLoansSummary {
  const hasFiscalYear = typeof fiscalYear === 'number' && Number.isFinite(fiscalYear);
  const filtered = hasFiscalYear
    ? allRows.filter((r) => r.paidOffYear === fiscalYear)
    : allRows;
  const taggedRows = tagRowsWithOrigin(filtered, origin);
  const uniqueMembersCount = new Set(
    taggedRows.map((r) => r.memberId || r.nrp).filter(Boolean)
  ).size;
  const totalPrincipalAmount = taggedRows.reduce((sum, r) => sum + r.principalAmount, 0);
  const totalPaidAmount = taggedRows.reduce((sum, r) => sum + r.totalPaid, 0);

  return markDataOrigin(
    {
      totalPaidOffLoans: taggedRows.length,
      uniqueMembersCount,
      totalPrincipalAmount,
      totalPaidAmount,
      rows: taggedRows,
    },
    origin,
    { deep: false }
  );
}

export async function getLoanTypesForFilter(): Promise<LoanTypeOption[]> {
  try {
    const list = await loanService.getAllLoanTypes();
    return (Array.isArray(list) ? list : [])
      .map((lt) => ({
        id: lt.id,
        code: lt.code,
        name: lt.name,
      }))
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'id'));
  } catch (err) {
    console.warn('Exception saat memuat loan_types:', err);
    return [];
  }
}

/**
 * Dipertahankan demi kompatibilitas signature API; sinkronisasi kwitansi migrasi
 * kini dijalankan secara server-side di endpoint D1 saat impor dan audit orphan.
 */
export async function syncMissingMigrationRepaymentsForSettledSchedules(): Promise<void> {
  return;
}

async function fetchFullPaidOffLoansReportFromD1(): Promise<PaidOffLoansSummary> {
  let apiRes: { loans?: any[]; loanTypes?: LoanTypeOption[] };
  try {
    apiRes = await apiFetch<{ loans?: any[]; loanTypes?: LoanTypeOption[] }>(
      '/api/reports/paid-off-loans?skip_loan_types=1'
    );
  } catch (err) {
    console.error('Error fetching loans for paid-off report:', err);
    throw err;
  }

  const rawLoans = Array.isArray(apiRes?.loans) ? apiRes.loans : [];
  if (rawLoans.length === 0) {
    return {
      totalPaidOffLoans: 0,
      uniqueMembersCount: 0,
      totalPrincipalAmount: 0,
      totalPaidAmount: 0,
      rows: [],
    };
  }

  // Filter awal agar tidak memproses pinjaman yang jelas ditolak / masih draft
  const candidateLoans = rawLoans.filter((loan) => {
    const st = String(loan?.status || '').toLowerCase();
    return st !== 'rejected' && st !== 'draft' && st !== 'cancelled';
  });

  if (candidateLoans.length === 0) {
    return {
      totalPaidOffLoans: 0,
      uniqueMembersCount: 0,
      totalPrincipalAmount: 0,
      totalPaidAmount: 0,
      rows: [],
    };
  }

  const loanTypeMap = new Map<string, LoanTypeOption>();
  if (Array.isArray(apiRes?.loanTypes) && apiRes.loanTypes.length > 0) {
    apiRes.loanTypes.forEach((lt) => {
      if (lt?.id) loanTypeMap.set(lt.id, lt);
    });
  } else if (
    candidateLoans.some(
      (l) => !unwrapRelation(l.loan_types) && !unwrapRelation(l.loanType) && !unwrapRelation(l.loan_type)
    )
  ) {
    const types = await getLoanTypesForFilter();
    types.forEach((lt) => {
      if (lt?.id) loanTypeMap.set(lt.id, lt);
    });
  }

  const schedulesByLoan = new Map<string, any[]>();
  const repaymentsByLoan = new Map<string, any[]>();
  const seenScheduleIds = new Set<string>();
  const seenRepaymentIds = new Set<string>();

  for (const loan of candidateLoans) {
    if (!loan?.id) continue;
    const isEngine1 = hasEngine1PaidOffShape(loan);
    const rawScheds = Array.isArray(loan.loan_schedules) ? loan.loan_schedules : [];
    const effectiveScheds =
      rawScheds.length > 0
        ? rawScheds
        : isEngine1
          ? buildVirtualSchedulesForLoanRow(loan)
          : [];
    for (const s of effectiveScheds) {
      if (s?.id) {
        if (seenScheduleIds.has(s.id)) continue;
        seenScheduleIds.add(s.id);
      }
      const list = schedulesByLoan.get(loan.id) || [];
      list.push(s);
      schedulesByLoan.set(loan.id, list);
    }

    const rawRepays = Array.isArray(loan.loan_repayments) ? loan.loan_repayments : [];
    const effectiveRepays =
      rawRepays.length > 0
        ? rawRepays
        : typeof loan.payment_history_json === 'string' && loan.payment_history_json.trim()
          ? parseLoanPaymentHistoryJson(loan.payment_history_json).map((h, idx) => ({
              id: `virt-rep-${loan.id}-${idx + 1}`,
              loan_id: loan.id,
              schedule_id: `virt:${loan.id}:${h.from_term}`,
              amount_paid: h.amount,
              payment_date: h.date,
              payment_method: h.method || null,
              receipt_number: h.ref || null,
              notes: h.notes || null,
            }))
          : [];
    for (const r of effectiveRepays) {
      if (r?.id) {
        if (seenRepaymentIds.has(r.id)) continue;
        seenRepaymentIds.add(r.id);
      }
      const list = repaymentsByLoan.get(loan.id) || [];
      list.push(r);
      repaymentsByLoan.set(loan.id, list);
    }
  }

  const rows: PaidOffLoanReportRow[] = [];
  const mismarkedLoansToRepair: Array<{ id: string; actualRemaining: number }> = [];
  let didPatchLoanStatus = false;

  for (const loan of candidateLoans) {
    const loanSchedules = (schedulesByLoan.get(loan.id) || []).slice().sort(
      (a, b) => Number(a.period_number || 0) - Number(b.period_number || 0)
    );
    const rawLoanRepayments = (repaymentsByLoan.get(loan.id) || []).slice().sort(
      (a, b) => toTimestamp(a.payment_date) - toTimestamp(b.payment_date)
    );
    const { cleaned: loanRepayments } =
      filterRedundantLegacySaldoAwalRepayments(rawLoanRepayments);

    const statusLower = String(loan.status || '').toLowerCase();
    const totalAkad = Number(loan.principal_amount || loan.amount || 0);
    const principalAmount = totalAkad;

    const totalPaidFromRepayments = loanRepayments.reduce(
      (sum, r) => sum + Number(r.amount_paid || 0),
      0
    );
    const totalPaidFromSchedules = loanSchedules.reduce(
      (sum, s) => sum + Number(s.paid_amount || 0),
      0
    );
    const engine1PaidPrincipal = hasEngine1PaidOffShape(loan)
      ? Math.max(0, Number(loan.paid_principal || 0))
      : 0;
    const totalPaidComputed = Math.max(
      totalPaidFromRepayments,
      totalPaidFromSchedules,
      engine1PaidPrincipal
    );
    const unpaidCount = loanSchedules.filter((s) => !isScheduleSettled(s)).length;

    const isExplicitCompleted =
      statusLower === 'completed' || statusLower === 'paid_off' || statusLower === 'paid';
    const hasZeroOrNegativeSisa =
      loan.sisa_pinjaman !== undefined &&
      loan.sisa_pinjaman !== null &&
      Number(loan.sisa_pinjaman) <= 0;

    // Validasi ketat pelunasan 100%: nominal terbayar >= total akad (-5 toleransi pembulatan) DAN tidak ada jadwal yang belum lunas
    const isTrulyPaidOff =
      totalAkad > 0 &&
      totalPaidComputed >= totalAkad - 5 &&
      unpaidCount === 0;

    if (!isTrulyPaidOff) {
      // Deteksi kontrak yang keliru ditandai lunas atau sisa_pinjaman <= 0 padahal belum lunas 100%
      if (
        totalAkad > 0 &&
        (totalPaidComputed < totalAkad - 5 || unpaidCount > 0) &&
        (isExplicitCompleted || hasZeroOrNegativeSisa)
      ) {
        const actualRemaining = Math.max(0, Math.round(totalAkad - totalPaidComputed));
        mismarkedLoansToRepair.push({ id: loan.id, actualRemaining });
      }
      continue;
    }

    // Sinkronkan status pinjaman yang masih 'active'/'approved' namun sudah 100% lunas
    if (
      (statusLower === 'active' ||
        statusLower === 'approved' ||
        statusLower === 'berjalan' ||
        statusLower === 'disbursed') &&
      isTrulyPaidOff
    ) {
      try {
        await apiFetch(`/api/loans/${encodeURIComponent(loan.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'completed', sisa_pinjaman: 0 }),
        });
        didPatchLoanStatus = true;
      } catch {
        // Non-blocking synchronization
      }
    }

    const relMember =
      unwrapRelation(loan.member) ||
      unwrapRelation(loan.anggota) ||
      null;

    const relLoanType =
      unwrapRelation(loan.loan_types) ||
      unwrapRelation(loan.loanType) ||
      unwrapRelation(loan.loan_type) ||
      loanTypeMap.get(loan.loan_type_id) ||
      null;

    const costPrice = Math.max(0, Math.round(Number(loan.cost_price || 0)));
    const markupAmount = Math.max(0, Math.round(Number(loan.markup_amount || 0)));
    const itemDescription =
      typeof loan.item_description === 'string' && loan.item_description.trim()
        ? loan.item_description.trim()
        : null;
    const loanTypeCodeUpper = String(
      relLoanType?.code || loan.loan_type_code || loan.loanTypeCode || ''
    )
      .trim()
      .toUpperCase();
    const financingScheme =
      relLoanType?.financing_scheme ||
      (costPrice > 0 ||
      markupAmount > 0 ||
      Boolean(itemDescription) ||
      loanTypeCodeUpper === 'PEMBIAYAAN_BARANG' ||
      loanTypeCodeUpper === 'GOODS_MARKUP'
        ? 'GOODS_MARKUP'
        : 'CASH_ZERO_INTEREST');

    const scheduleById = new Map<string, any>();
    loanSchedules.forEach((s) => {
      if (s?.id) scheduleById.set(s.id, s);
    });

    const repaymentsBySchedule = new Map<string, any[]>();
    loanRepayments.forEach((r) => {
      if (!r?.schedule_id) return;
      const arr = repaymentsBySchedule.get(r.schedule_id) || [];
      arr.push(r);
      repaymentsBySchedule.set(r.schedule_id, arr);
    });

    const mappedSchedules: PaidOffLoanScheduleItem[] = loanSchedules.map((s) => {
      const schedRepays = repaymentsBySchedule.get(s.id) || [];
      const latestRepay = schedRepays.length > 0 ? schedRepays[schedRepays.length - 1] : null;
      const receiptNumbers = schedRepays
        .map((r) => r.receipt_number)
        .filter(Boolean)
        .join(', ');

      const schedPaid = Number(s.paid_amount || 0);
      const schedTarget = Number(s.target_amount || 0);
      const rawPrincipalPortion =
        s.principal_portion != null ? Math.round(Number(s.principal_portion || 0)) : null;
      const rawMarginPortion =
        s.margin_portion != null ? Math.round(Number(s.margin_portion || 0)) : null;
      const hasExplicitPortions =
        (rawPrincipalPortion !== null || rawMarginPortion !== null) &&
        ((rawPrincipalPortion || 0) + (rawMarginPortion || 0) > 0 || schedPaid <= 0);

      const computedSchedPortions = hasExplicitPortions
        ? {
            principalPortion: rawPrincipalPortion ?? 0,
            marginPortion: rawMarginPortion ?? 0,
          }
        : calculateRepaymentPortions({
            amountPaid: schedPaid > 0 ? schedPaid : schedTarget,
            targetAmount: schedTarget,
            loanCostPrice: costPrice,
            loanMarkupAmount: markupAmount,
            loanTotalAmount: principalAmount,
          });

      return {
        id: s.id,
        periodNumber: Number(s.period_number || 0),
        dueDate: s.due_date || '',
        targetAmount: schedTarget,
        paidAmount: schedPaid,
        principalPortion: computedSchedPortions.principalPortion,
        marginPortion: computedSchedPortions.marginPortion,
        status: isScheduleSettled(s) ? 'paid' : String(s.status || 'unpaid'),
        paymentDate: latestRepay?.payment_date || null,
        paymentMethod: latestRepay?.payment_method || null,
        receiptNumber: receiptNumbers || latestRepay?.receipt_number || null,
        notes: latestRepay?.notes || null,
      };
    });

    const mappedRepayments: PaidOffLoanRepaymentItem[] = loanRepayments.map((r) => {
      const linkedSched = r.schedule_id ? scheduleById.get(r.schedule_id) : undefined;
      const amountPaid = Number(r.amount_paid || 0);
      const rawRepayPrincipal =
        r.principal_portion != null ? Math.round(Number(r.principal_portion || 0)) : null;
      const rawRepayMargin =
        r.margin_portion != null ? Math.round(Number(r.margin_portion || 0)) : null;
      const hasExplicitRepayPortions =
        (rawRepayPrincipal !== null || rawRepayMargin !== null) &&
        (rawRepayPrincipal || 0) + (rawRepayMargin || 0) > 0;

      const computedRepayPortions = hasExplicitRepayPortions
        ? {
            principalPortion: rawRepayPrincipal ?? 0,
            marginPortion: rawRepayMargin ?? 0,
          }
        : calculateRepaymentPortions({
            amountPaid,
            targetAmount: Number(linkedSched?.target_amount || amountPaid),
            schedulePrincipalPortion: linkedSched?.principal_portion,
            scheduleMarginPortion: linkedSched?.margin_portion,
            loanCostPrice: costPrice,
            loanMarkupAmount: markupAmount,
            loanTotalAmount: principalAmount,
          });

      return {
        id: r.id,
        scheduleId: r.schedule_id || null,
        periodNumber: linkedSched ? Number(linkedSched.period_number || 0) : null,
        amountPaid,
        principalPortion: computedRepayPortions.principalPortion,
        marginPortion: computedRepayPortions.marginPortion,
        paymentDate: r.payment_date || null,
        paymentMethod: r.payment_method || null,
        receiptNumber: r.receipt_number || null,
        notes: r.notes || null,
      };
    });

    // Tentukan tanggal pelunasan terakhir (dibatasi maksimal hari ini agar tidak tampil tanggal masa depan)
    const todayYmd = getLocalTodayYmd();
    let paidOffDate: string | null = null;
    const rawExplicitClosedAt = loan.closed_at || loan.closedAt || loan.paid_off_at || null;
    if (rawExplicitClosedAt) {
      paidOffDate = clampIsoOrYmdToToday(rawExplicitClosedAt, todayYmd);
    }
    if (!paidOffDate && loanRepayments.length > 0) {
      const sortedRepayDates = loanRepayments
        .map((r) => clampIsoOrYmdToToday(r.payment_date, todayYmd))
        .filter((d): d is string => Boolean(d))
        .sort((a, b) => toTimestamp(b) - toTimestamp(a));
      paidOffDate = sortedRepayDates[0] || null;
    }
    if (!paidOffDate && loanSchedules.length > 0) {
      const settledScheds = loanSchedules.filter((s) => isScheduleSettled(s));
      const targetList = settledScheds.length > 0 ? settledScheds : loanSchedules;
      const lastSched = targetList[targetList.length - 1];
      paidOffDate = clampIsoOrYmdToToday(lastSched?.due_date || null, todayYmd);
    }
    if (!paidOffDate) {
      paidOffDate = clampIsoOrYmdToToday(
        loan.updated_at || loan.disbursed_at || loan.created_at || null,
        todayYmd
      );
    }
    paidOffDate = clampIsoOrYmdToToday(paidOffDate, todayYmd);

    const tenor = Number(loan.agreed_tenor_months || loan.tenor || loanSchedules.length || 0);
    const monthlyInstallment = Number(
      loan.monthly_target ||
        loan.planned_installment_amount ||
        (tenor > 0 ? Math.round(principalAmount / tenor) : 0)
    );
    const totalPaid = totalPaidComputed;

    const resolvedStatus: 'completed' | 'paid_off' =
      statusLower === 'paid_off' ? 'paid_off' : 'completed';

    const paidOffYear = extractYearFromDate(paidOffDate);

    const resolvedClosedReason =
      typeof (loan.closed_reason ?? loan.closedReason) === 'string' &&
      String(loan.closed_reason ?? loan.closedReason).trim()
        ? String(loan.closed_reason ?? loan.closedReason).trim()
        : null;
    const resolvedClosedAt =
      typeof (loan.closed_at ?? loan.closedAt) === 'string' &&
      String(loan.closed_at ?? loan.closedAt).trim()
        ? String(loan.closed_at ?? loan.closedAt).trim()
        : paidOffDate;

    rows.push({
      id: loan.id,
      loanId: loan.id,
      loanNumber: loan.loan_number || '-',
      memberId: relMember?.id || loan.member_id || '',
      memberName: relMember?.nama || relMember?.name || '-',
      nrp: relMember?.nrp || '-',
      tanggal_lahir: relMember?.tanggal_lahir ?? null,
      loanTypeId: relLoanType?.id || loan.loan_type_id || '',
      loanTypeCode: relLoanType?.code || loan.loan_type_code || loan.loanTypeCode || '',
      loanTypeName: relLoanType?.name || loan.loanTypeName || loan.loan_type_name || 'Pinjaman Reguler',
      closedReason: resolvedClosedReason,
      closedAt: resolvedClosedAt,
      financingScheme,
      itemDescription,
      costPrice,
      markupAmount,
      notes: loan.notes || null,
      principalAmount,
      tenor,
      monthlyInstallment,
      totalPaid,
      disbursedAt: loan.disbursed_at || loan.created_at || null,
      paidOffDate,
      paidOffYear,
      status: resolvedStatus,
      paidPeriodsCount: mappedSchedules.filter((s) => s.status === 'paid').length || tenor,
      schedules: mappedSchedules,
      repayments: mappedRepayments,
    });
  }

  // Kembalikan kontrak yang keliru ditandai lunas menjadi 'active' dengan sisa_pinjaman aktual
  if (mismarkedLoansToRepair.length > 0) {
    try {
      for (const repairBatch of chunkArray(mismarkedLoansToRepair, 10)) {
        await Promise.all(
          repairBatch.map(async (item) => {
            try {
              await apiFetch(`/api/loans/${encodeURIComponent(item.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({
                  status: 'active',
                  sisa_pinjaman: item.actualRemaining,
                }),
              });
              didPatchLoanStatus = true;
            } catch {
              // Non-blocking per-loan repair
            }
          })
        );
      }
    } catch {
      // Non-blocking auto-repair fallback
    }
  }

  if (didPatchLoanStatus) {
    await invalidateMasterCache('active_loans');
  }

  // Urutkan berdasarkan tanggal pelunasan terbaru (DESC), lalu nama anggota (ASC)
  rows.sort((a, b) => {
    const diff = toTimestamp(b.paidOffDate) - toTimestamp(a.paidOffDate);
    if (diff !== 0) return diff;
    return a.memberName.localeCompare(b.memberName, 'id');
  });

  const uniqueMembersCount = new Set(
    rows.map((r) => r.memberId || r.nrp).filter(Boolean)
  ).size;
  const totalPrincipalAmount = rows.reduce((sum, r) => sum + r.principalAmount, 0);
  const totalPaidAmount = rows.reduce((sum, r) => sum + r.totalPaid, 0);

  return {
    totalPaidOffLoans: rows.length,
    uniqueMembersCount,
    totalPrincipalAmount,
    totalPaidAmount,
    rows,
  };
}

export async function getPaidOffLoansReport(
  fiscalYearOrOptions?: number | GetPaidOffLoansReportOptions,
  options?: { forceRefresh?: boolean }
): Promise<PaidOffLoansSummary> {
  const fiscalYear =
    typeof fiscalYearOrOptions === 'number'
      ? fiscalYearOrOptions
      : fiscalYearOrOptions?.fiscalYear;
  const forceRefresh =
    typeof fiscalYearOrOptions === 'object' && fiscalYearOrOptions !== null
      ? Boolean(fiscalYearOrOptions.forceRefresh)
      : Boolean(options?.forceRefresh);

  if (
    !forceRefresh &&
    paidOffReportCache &&
    Date.now() - paidOffReportCache.fetchedAt < PAID_OFF_REPORT_CACHE_TTL_MS
  ) {
    return buildPaidOffLoansSummaryView(
      paidOffReportCache.summary.rows,
      'INDEXEDDB_CACHE',
      fiscalYear
    );
  }

  if (!forceRefresh && paidOffReportInFlight) {
    const inflightSummary = await paidOffReportInFlight;
    return buildPaidOffLoansSummaryView(inflightSummary.rows, 'D1_LIVE', fiscalYear);
  }

  const fetchPromise = fetchFullPaidOffLoansReportFromD1()
    .then((fullSummary) => {
      paidOffReportCache = {
        summary: fullSummary,
        fetchedAt: Date.now(),
      };
      return fullSummary;
    })
    .finally(() => {
      if (paidOffReportInFlight === fetchPromise) {
        paidOffReportInFlight = null;
      }
    });

  paidOffReportInFlight = fetchPromise;
  const fullSummary = await fetchPromise;
  return buildPaidOffLoansSummaryView(fullSummary.rows, 'D1_LIVE', fiscalYear);
}

export async function exportPaidOffLoansExcel(
  rows: PaidOffLoanReportRow[],
  profile?: KoperasiProfile | null,
  autoSave = true,
  fiscalYear?: number
): Promise<ExcelJS.Workbook> {
  const hasFiscalYear = typeof fiscalYear === 'number' && Number.isFinite(fiscalYear);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SIMKOP Enterprise';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('Laporan Pinjaman Lunas', {
    views: [{ showGridLines: true }],
  });

  const namaKoperasi = (profile?.nama_koperasi || 'KOPERASI PRIMKOPPOL').toUpperCase();
  const titleKop = worksheet.addRow([namaKoperasi]);
  titleKop.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F766E' } };

  const contactInfo = [profile?.alamat, profile?.telepon ? `Telp: ${profile.telepon}` : '']
    .filter(Boolean)
    .join(' | ');
  if (contactInfo) {
    const contactRow = worksheet.addRow([contactInfo]);
    contactRow.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF475569' } };
  }

  const reportTitleText = hasFiscalYear
    ? `LAPORAN DAFTAR ANGGOTA PINJAMAN LUNAS — TAHUN FISKAL ${fiscalYear}`
    : 'LAPORAN DAFTAR ANGGOTA PINJAMAN LUNAS';
  const reportTitleRow = worksheet.addRow([reportTitleText]);
  reportTitleRow.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF0F172A' } };

  const totalPrincipal = rows.reduce((sum, r) => sum + r.principalAmount, 0);
  const uniqueMembers = new Set(rows.map((r) => r.memberId || r.nrp).filter(Boolean)).size;

  const fiscalMetaPrefix = hasFiscalYear ? `Tahun Fiskal: ${fiscalYear} | ` : '';
  const metaRow = worksheet.addRow([
    `${fiscalMetaPrefix}Total Berkas Lunas: ${rows.length} | Anggota Unik: ${uniqueMembers} | Total Plafon: ${formatRp(totalPrincipal)} | Dicetak: ${new Date().toLocaleString('id-ID')}`,
  ]);
  metaRow.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF334155' } };

  worksheet.addRow([]);

  const headers = [
    'No',
    'NRP',
    'Nama Anggota',
    'Tanggal Lahir',
    'No. Pinjaman',
    'Nama Jenis Pinjaman',
    'Plafon Pokok (Rp)',
    'Total Terbayar (Rp)',
    'Tenor (Bulan)',
    'Tgl Mulai',
    'Tgl Lunas',
    'Status',
  ];

  const headerRow = worksheet.addRow(headers);
  headerRow.height = 26;
  headerRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };

  headerRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F766E' },
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F766E' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  if (rows.length === 0) {
    const emptyRow = worksheet.addRow(['Tidak ada data anggota dengan pinjaman lunas.']);
    emptyRow.font = { name: 'Calibri', size: 9.5, italic: true };
  } else {
    rows.forEach((item, index) => {
      const row = worksheet.addRow([
        index + 1,
        item.nrp || '-',
        item.memberName || '-',
        formatTanggalLahirWithAge(item.tanggal_lahir),
        item.loanNumber || '-',
        item.loanTypeName || 'Pinjaman Reguler',
        item.principalAmount,
        item.totalPaid,
        item.tenor,
        formatReportDate(item.disbursedAt),
        formatReportDate(item.paidOffDate),
        'Lunas Penuh',
      ]);

      row.height = 20;
      row.font = { name: 'Calibri', size: 9.5 };
      row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(3).alignment = { horizontal: 'left', vertical: 'middle' };
      row.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
      row.getCell(5).alignment = { horizontal: 'left', vertical: 'middle' };
      row.getCell(6).alignment = { horizontal: 'left', vertical: 'middle' };

      row.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(7).numFmt = '"Rp "#,##0';

      row.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
      row.getCell(8).numFmt = '"Rp "#,##0';

      row.getCell(9).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(9).numFmt = '#,##0';

      row.getCell(10).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(11).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(12).alignment = { horizontal: 'center', vertical: 'middle' };
      row.getCell(12).font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: 'FF047857' } };

      row.eachCell((cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };
      });
    });

    const totalPaidSum = rows.reduce((sum, r) => sum + r.totalPaid, 0);
    const totalRow = worksheet.addRow([
      'TOTAL',
      '',
      '',
      '',
      '',
      `${rows.length} Berkas Lunas`,
      totalPrincipal,
      totalPaidSum,
      '',
      '',
      '',
      '',
    ]);
    totalRow.height = 22;
    totalRow.font = { name: 'Calibri', size: 9.5, bold: true };
    totalRow.getCell(7).numFmt = '"Rp "#,##0';
    totalRow.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
    totalRow.getCell(8).numFmt = '"Rp "#,##0';
    totalRow.getCell(8).alignment = { horizontal: 'right', vertical: 'middle' };
    totalRow.eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF1F5F9' },
      };
      cell.border = {
        top: { style: 'medium', color: { argb: 'FF0F766E' } },
        bottom: { style: 'double', color: { argb: 'FF0F766E' } },
      };
    });
  }

  worksheet.columns = [
    { width: 6 },
    { width: 14 },
    { width: 26 },
    { width: 16 },
    { width: 22 },
    { width: 24 },
    { width: 20 },
    { width: 20 },
    { width: 14 },
    { width: 16 },
    { width: 16 },
    { width: 15 },
  ];

  if (autoSave && typeof document !== 'undefined') {
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStr = new Date().toISOString().slice(0, 10);
    a.download = hasFiscalYear
      ? `Laporan_Pinjaman_Lunas_FY${fiscalYear}_${dateStr}.xlsx`
      : `Laporan_Pinjaman_Lunas_${dateStr}.xlsx`;
    document.body?.appendChild?.(a);
    a.click();
    document.body?.removeChild?.(a);
    URL.revokeObjectURL(url);
  }

  return workbook;
}

export function exportPaidOffLoansPdf(
  rows: PaidOffLoanReportRow[],
  profile?: KoperasiProfile | null,
  autoSave = true,
  fiscalYear?: number
): jsPDF {
  const hasFiscalYear = typeof fiscalYear === 'number' && Number.isFinite(fiscalYear);
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;

  const namaKoperasi = (profile?.nama_koperasi || 'KOPERASI PRIMKOPPOL').toUpperCase();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(namaKoperasi, marginX, 15);

  let currentY = 20;
  const contactDetails = [profile?.alamat, profile?.telepon ? `Telp: ${profile.telepon}` : '']
    .filter(Boolean)
    .join(' | ');
  if (contactDetails) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(contactDetails, marginX, currentY);
    currentY += 5;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 118, 110);
  doc.text(
    hasFiscalYear
      ? `LAPORAN DAFTAR ANGGOTA PINJAMAN LUNAS (TAHUN FISKAL ${fiscalYear})`
      : 'LAPORAN DAFTAR ANGGOTA PINJAMAN LUNAS',
    marginX,
    currentY + 2
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    hasFiscalYear
      ? `Daftar anggota yang telah melunasi seluruh kewajiban angsuran pinjaman beserta nama jenis pinjamannya — Tahun Fiskal ${fiscalYear}`
      : 'Daftar anggota yang telah melunasi seluruh kewajiban angsuran pinjaman beserta nama jenis pinjamannya',
    marginX,
    currentY + 7
  );
  currentY += 10;

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.4);
  doc.line(marginX, currentY, pageWidth - marginX, currentY);
  currentY += 4;

  const totalPrincipal = rows.reduce((sum, r) => sum + r.principalAmount, 0);
  const totalPaid = rows.reduce((sum, r) => sum + r.totalPaid, 0);
  const uniqueMembers = new Set(rows.map((r) => r.memberId || r.nrp).filter(Boolean)).size;

  const kpiCards = [
    { label: 'TOTAL BERKAS LUNAS', value: `${rows.length} Pinjaman` },
    { label: 'JUMLAH ANGGOTA LUNAS', value: `${uniqueMembers} Anggota` },
    { label: 'TOTAL PLAFON POKOK', value: formatRp(totalPrincipal) },
    { label: 'TOTAL REALISASI TERBAYAR', value: formatRp(totalPaid) },
  ];

  const cardGap = 4;
  const cardWidth = (pageWidth - marginX * 2 - cardGap * (kpiCards.length - 1)) / kpiCards.length;
  const cardHeight = 13;

  kpiCards.forEach((card, idx) => {
    const cardX = marginX + idx * (cardWidth + cardGap);
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.roundedRect(cardX, currentY, cardWidth, cardHeight, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, cardX + 3, currentY + 4.3);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(card.value, cardX + 3, currentY + 9.8);
  });

  currentY += cardHeight + 5;

  const bodyRows: any[] =
    rows.length > 0
      ? rows.map((row, idx) => [
          idx + 1,
          row.nrp || '-',
          `${row.memberName}${row.tanggal_lahir ? `\n${formatTanggalLahirWithAge(row.tanggal_lahir)}` : ''}`.trim(),
          row.loanNumber || '-',
          row.loanTypeName || 'Pinjaman Reguler',
          formatRp(row.principalAmount),
          `${row.tenor} Bln`,
          formatReportDate(row.disbursedAt),
          formatReportDate(row.paidOffDate),
          'Lunas Penuh',
        ])
      : [
          [
            {
              content: 'Tidak ada data anggota dengan pinjaman lunas',
              colSpan: 10,
              styles: { halign: 'center' as const, fontStyle: 'italic' as const },
            },
          ],
        ];

  autoTable(doc, {
    startY: currentY,
    head: [
      [
        'NO',
        'NRP',
        'NAMA ANGGOTA',
        'NO. PINJAMAN',
        'NAMA PINJAMAN',
        'PLAFON POKOK',
        'TENOR',
        'TGL MULAI',
        'TGL LUNAS',
        'STATUS',
      ],
    ],
    body: bodyRows,
    theme: 'striped',
    margin: { left: marginX, right: marginX, bottom: 16 },
    styles: {
      fontSize: 7.5,
      cellPadding: 2.2,
      textColor: [51, 65, 85],
      valign: 'middle',
    },
    headStyles: {
      fillColor: [15, 118, 110],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.8,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center' },
      1: { cellWidth: 22, halign: 'center' },
      2: { cellWidth: 44, halign: 'left' },
      3: { cellWidth: 34, halign: 'left' },
      4: { cellWidth: 34, halign: 'left' },
      5: { cellWidth: 30, halign: 'right' },
      6: { cellWidth: 16, halign: 'center' },
      7: { cellWidth: 26, halign: 'center' },
      8: { cellWidth: 26, halign: 'center' },
      9: { cellWidth: 24, halign: 'center' },
    },
  });

  const totalPages = doc.getNumberOfPages();
  const printTimestamp = new Date().toLocaleString('id-ID');
  const footerLeft = hasFiscalYear
    ? `Dicetak pada: ${printTimestamp} | Tahun Fiskal ${fiscalYear} | SIMKOP Simpan Pinjam`
    : `Dicetak pada: ${printTimestamp} | SIMKOP Simpan Pinjam`;
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(footerLeft, marginX, pageHeight - 8);
    doc.text(`Halaman ${i} dari ${totalPages}`, pageWidth - marginX, pageHeight - 8, {
      align: 'right',
    });
  }

  if (autoSave) {
    const dateStr = new Date().toISOString().slice(0, 10);
    doc.save(
      hasFiscalYear
        ? `Laporan_Pinjaman_Lunas_FY${fiscalYear}_${dateStr}.pdf`
        : `Laporan_Pinjaman_Lunas_${dateStr}.pdf`
    );
  }

  return doc;
}

export function exportPaidOffLoanCertificatePdf(
  row: PaidOffLoanReportRow,
  profile?: KoperasiProfile | null,
  autoSave = true
): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 16;

  // Kop Surat Koperasi
  const namaKoperasi = (profile?.nama_koperasi || 'KOPERASI PRIMKOPPOL').toUpperCase();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(namaKoperasi, pageWidth / 2, 18, { align: 'center' });

  const contactDetails = [profile?.alamat, profile?.telepon ? `Telp: ${profile.telepon}` : '']
    .filter(Boolean)
    .join(' | ');
  if (contactDetails) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(contactDetails, pageWidth / 2, 23, { align: 'center' });
  }

  doc.setDrawColor(15, 118, 110);
  doc.setLineWidth(0.8);
  doc.line(marginX, 27, pageWidth - marginX, 27);

  // Judul Surat Keterangan Lunas
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(15, 118, 110);
  doc.text('SURAT KETERANGAN LUNAS PINJAMAN', pageWidth / 2, 36, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(`No. Kontrak: ${row.loanNumber}`, pageWidth / 2, 41.5, { align: 'center' });

  // Box Identitas Anggota & Kontrak
  let y = 48;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(marginX, y, pageWidth - marginX * 2, 46, 2, 2, 'FD');

  const leftColX = marginX + 5;
  const valLeftX = marginX + 42;
  const rightColX = pageWidth / 2 + 4;
  const valRightX = pageWidth / 2 + 38;

  const infoPairsLeft = [
    ['Nama Anggota', row.memberName],
    ['NRP', row.nrp],
    ['Tanggal Lahir', formatTanggalLahirWithAge(row.tanggal_lahir)],
    ['Jenis Pinjaman', row.loanTypeName],
    ['Status Pinjaman', 'LUNAS PENUH'],
  ];

  const infoPairsRight = [
    ['No. Pinjaman', row.loanNumber],
    ['Plafon Pokok', formatRp(row.principalAmount)],
    ['Tenor', `${row.tenor} Bulan`],
    ['Total Terbayar', formatRp(row.totalPaid)],
    ['Tgl Pelunasan', formatReportDate(row.paidOffDate, true)],
  ];

  infoPairsLeft.forEach(([label, val], i) => {
    const rowY = y + 8 + i * 7.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(label, leftColX, rowY);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(label === 'Status Pinjaman' ? 4 : 15, label === 'Status Pinjaman' ? 120 : 23, label === 'Status Pinjaman' ? 87 : 42);
    doc.text(`: ${val}`, valLeftX, rowY);
  });

  infoPairsRight.forEach(([label, val], i) => {
    const rowY = y + 8 + i * 7.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(label, rightColX, rowY);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(`: ${val}`, valRightX, rowY);
  });

  y += 52;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  const statement = `Dengan ini menerangkan bahwa anggota tersebut di atas telah menyelesaikan seluruh kewajiban angsuran pinjaman (${row.loanTypeName}) mulai pencairan tanggal ${formatReportDate(row.disbursedAt, true)} hingga pelunasan akhir tanggal ${formatReportDate(row.paidOffDate, true)}.`;
  const splitText = doc.splitTextToSize(statement, pageWidth - marginX * 2);
  doc.text(splitText, marginX, y);
  y += splitText.length * 4.5 + 4;

  // Tabel Rincian Angsuran
  const schedRows =
    row.schedules.length > 0
      ? row.schedules.map((s) => [
          `Bulan ${s.periodNumber}`,
          formatReportDate(s.dueDate),
          formatRp(s.targetAmount),
          formatRp(s.paidAmount),
          s.paymentDate ? formatReportDate(s.paymentDate) : '-',
          s.receiptNumber || s.paymentMethod || '-',
          s.status === 'paid' ? 'Lunas' : s.status,
        ])
      : [
          [
            {
              content: 'Pinjaman diselesaikan secara lunas penuh.',
              colSpan: 7,
              styles: { halign: 'center' as const, fontStyle: 'italic' as const },
            },
          ],
        ];

  autoTable(doc, {
    startY: y,
    head: [['PERIODE', 'JATUH TEMPO', 'TARGET', 'TERBAYAR', 'TGL BAYAR', 'KWITANSI / METODE', 'STATUS']],
    body: schedRows,
    theme: 'grid',
    margin: { left: marginX, right: marginX, bottom: 20 },
    styles: {
      fontSize: 7.5,
      cellPadding: 2,
      textColor: [51, 65, 85],
    },
    headStyles: {
      fillColor: [15, 118, 110],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: 18, halign: 'center' },
      1: { cellWidth: 23, halign: 'center' },
      2: { cellWidth: 25, halign: 'right' },
      3: { cellWidth: 25, halign: 'right' },
      4: { cellWidth: 23, halign: 'center' },
      5: { cellWidth: 44, halign: 'left' },
      6: { cellWidth: 16, halign: 'center' },
    },
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Dicetak pada: ${new Date().toLocaleString('id-ID')} | SIMKOP`,
      marginX,
      pageHeight - 8
    );
    doc.text(`Halaman ${i} dari ${totalPages}`, pageWidth - marginX, pageHeight - 8, {
      align: 'right',
    });
  }

  if (autoSave) {
    const safeNrp = (row.nrp || 'ANGGOTA').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeLoan = (row.loanNumber || 'PINJ').replace(/[^a-zA-Z0-9_-]/g, '');
    doc.save(`Surat_Keterangan_Lunas_${safeNrp}_${safeLoan}.pdf`);
  }

  return doc;
}
