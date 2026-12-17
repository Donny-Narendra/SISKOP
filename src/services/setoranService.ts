import { apiFetch } from '../lib/apiClient';
import {
  invalidateMasterCache,
  loadSyncedMasterData,
  patchCachedMasterData,
} from '../utils/masterSyncCache';
import { markDataOrigin } from '../utils/dataOrigin';
import { parseDepositSummaryJson } from '../shared/engines/depositSummaryEngine';
import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  isValidPeriodKey,
  parseVirtualLoanScheduleId,
} from '../shared/engines/loanScheduleEngine';
import { matchDepositType, parseCutoffDateInfo, resolveCutoffDateInfo } from './complianceService';
import {
  ensureMandatoryDepositsAndEnroll,
  patchMemberDepositsCacheInPlace,
} from './depositManagementService';
import { getInitialLoansCutOffDate, parseLoanCutoffDateInfo } from './loanMatrixService';
import {
  getRealtimeMemberLoans,
  getSyncedActiveLoans,
  normalizeEngine1LoanRow,
} from './loanService';
import {
  getActivePokokTariff,
  getRateTiers,
  buildSavingsRateResolver,
  getMemberLebaranRates,
  resolveMemberSavingsRate,
  SavingsRateTier,
  MemberLebaranRate
} from './savingsRateService';
import { getKoperasiProfile, KoperasiProfile } from './settingsService';
import {
  buildMemberDepositTypeSummary,
  formatMemberDepositCashFlowDescription,
  getEffectivePeriodDateIso,
} from '../utils/depositCashFlowFormat';
export { getEffectivePeriodDateIso };
import {
  generateCompactRegisterSync,
  generateNextCompactRegister,
} from '../utils/receiptGenerator';
import {
  cancelFlexibleCreditInstallment,
  getRealtimeMemberFlexibleCredits,
  isFlexibleCreditOverdue,
  payFlexibleCreditInstallment,
  type CancelFlexibleCreditInstallmentPayload,
  type CancelFlexibleCreditInstallmentResult,
  type FlexibleCreditRecord,
  type FlexibleCreditType,
} from './flexibleCreditService';

export type SetoranPaymentMethod = 'potong_gaji' | 'tunai' | 'transfer_bank';
export type SetoranPaymentMethodLabel = 'Potong Gaji' | 'Tunai' | 'Transfer Bank';

export function getSetoranPaymentMethodLabel(
  method: SetoranPaymentMethod
): SetoranPaymentMethodLabel {
  if (method === 'potong_gaji') return 'Potong Gaji';
  if (method === 'transfer_bank') return 'Transfer Bank';
  return 'Tunai';
}

export const SHORT_MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

export const FULL_MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

export interface UnpaidMonthBreakdown {
  year: number;
  month: number; // 1-12 for monthly periods, 0 for one-time obligation (e.g. Pokok)
  periodIndex: number; // year * 12 + month (0 for one-time)
  label: string; // e.g. "Okt 2026"
  fullLabel: string; // e.g. "Oktober 2026"
  expectedAmount: number;
  paidAmount: number;
  remaining: number;
  isArrears: boolean;
  statusLabel: 'Tunggakan' | 'Bulan Ini' | 'Kewajiban Pokok';
  scheduleId?: string;
  commitmentId?: string;
  periodNumber?: number;
  duePeriod?: string;
}

export interface MemberBillingItem {
  id: string;
  category: 'savings' | 'pokok' | 'loan' | 'flexible_credit';
  code: string; // 'WAJIB' | 'BELANJA' | 'LEBARAN' | 'POKOK' | 'PINJAMAN' | 'BON_TOKO' | 'DANA_TALANGAN' | 'BAYAR_SENDIRI' | 'SISA_KLIRING'
  name: string;
  depositTypeId?: string;
  memberDepositId?: string | null;
  loanId?: string;
  loanTypeCode?: string;
  loanTenor?: number;
  loanTotalRemaining?: number;
  flexibleCreditId?: string;
  creditType?: FlexibleCreditType;
  dueDate?: string;
  isOverdue?: boolean;
  installmentCount?: number;
  additionCount?: number;
  totalDue: number;
  arrearsAmount: number;
  currentMonthAmount: number;
  unpaidMonths: UnpaidMonthBreakdown[];
  canPayPartial: boolean;
}

export interface SettledBillingInfo {
  id: string;
  code: string;
  name: string;
  category: 'savings' | 'pokok' | 'loan' | 'flexible_credit';
}

export interface MemberBillingSummary {
  member: {
    id: string;
    nama: string;
    nrp: string;
    tanggal_lahir?: string | null;
    created_at?: string;
    membership_status?: string;
    status?: string;
  };
  selectedYear: number;
  selectedMonth: number;
  savingsCutoffDate: string | null;
  loansCutoffDate: string | null;
  items: MemberBillingItem[];
  settledItems: SettledBillingInfo[];
  totalTagihan: number;
  totalTunggakan: number;
  totalBulanIni: number;
}

export interface PaymentItemInput {
  item: MemberBillingItem;
  payAmount: number;
}

export interface ProcessMemberPaymentInput {
  member: {
    id: string;
    nama: string;
    nrp: string;
    tanggal_lahir?: string | null;
  };
  items: PaymentItemInput[];
  paymentMethod: SetoranPaymentMethod;
  cashierId?: string | null;
  cashierName?: string | null;
  selectedYear?: number;
  selectedMonth?: number;
}

export interface ReceiptAllocationLine {
  id: string;
  category: 'savings' | 'pokok' | 'loan' | 'flexible_credit';
  itemName: string;
  code: string;
  periodLabel: string;
  isArrears: boolean;
  allocationTag: 'Tunggakan' | 'Bulan Ini' | 'Kewajiban Pokok';
  year: number | null;
  month: number | null;
  amount: number;
  remainingAfter: number;
}

export interface ReceiptPayload {
  receiptNo: string;
  paidAt: string;
  transactionDate: string;
  memberId: string;
  memberName: string;
  memberNrp: string;
  memberTanggalLahir?: string | null;
  paymentMethod: SetoranPaymentMethod;
  paymentMethodLabel: SetoranPaymentMethodLabel;
  cashierId?: string | null;
  cashierName: string;
  totalPaid: number;
  lines: ReceiptAllocationLine[];
  koperasiProfile: KoperasiProfile;
  selectedPeriodLabel?: string;
}

export function formatPeriodLabel(year: number, month: number, full = false): string {
  if (!month || month < 1 || month > 12) return 'Sekali Bayar';
  const names = full ? FULL_MONTH_NAMES : SHORT_MONTH_NAMES;
  return `${names[month - 1]} ${year}`;
}

export function getLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getTodayJakartaIsoDate(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal bila Intl timezone tidak tersedia
  }
  return getLocalIsoDate();
}

const FLEXIBLE_CREDIT_BILLING_LABELS: Record<FlexibleCreditType, string> = {
  BON_TOKO: 'Bon Toko POS',
  DANA_TALANGAN: 'Gagal Debet (Dana Talangan)',
  BAYAR_SENDIRI: 'Pinjaman Bayar Sendiri (Piutang Bergulir)',
  SISA_KLIRING: 'Sisa Kliring Anggota',
};

function getFlexibleCreditBillingLabel(creditType: FlexibleCreditType): string {
  return FLEXIBLE_CREDIT_BILLING_LABELS[creditType] ?? 'Piutang Bergulir Anggota';
}

export function generateSetoranReceiptNumber(now: Date = new Date()): string {
  return generateCompactRegisterSync('KS', now);
}

function isRoutineMonthlyDepositTx(tx: any): boolean {
  if (!tx || tx.transaction_type !== 'deposit') return false;
  const month = Number(tx.for_month ?? tx.period_month ?? 0);
  const year = Number(tx.for_year ?? tx.period_year ?? 0);
  if (month < 1 || month > 12 || year <= 0) return false;
  const desc = String(tx.description || '').toLowerCase();
  if (
    desc.includes('saldo awal') ||
    desc.includes('migrasi') ||
    desc.includes('bulk')
  ) {
    return false;
  }
  return true;
}

function getCanonicalDepositCode(depositType: any): string {
  const code = String(depositType?.code || '').trim().toUpperCase();
  const name = String(depositType?.name || '').trim().toLowerCase();
  if (code === 'POKOK' || code === 'SP' || name.includes('pokok')) return 'POKOK';
  if (code === 'WAJIB' || code === 'SW' || name.includes('wajib')) return 'WAJIB';
  if (code === 'BELANJA' || code === 'SB' || name.includes('belanja') || name.includes('toko')) return 'BELANJA';
  if (
    code === 'LEBARAN' ||
    code === 'SL' ||
    code === 'SHR' ||
    code === 'HARI_RAYA' ||
    code === 'THR' ||
    name.includes('lebaran') ||
    name.includes('hari raya')
  ) {
    return 'LEBARAN';
  }
  return code || 'OTHER';
}

function parseDateToYearMonth(rawDate?: string | null): { year: number; month: number } | null {
  if (!rawDate) return null;
  const str = String(rawDate).trim();
  const match = str.match(/^(\d{4})-(\d{1,2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    if (year > 1900 && month >= 1 && month <= 12) {
      return { year, month };
    }
  }
  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }
  return null;
}

function resolveSchedulePeriod(
  sched: any,
  loan: any
): { year: number; month: number; periodIndex: number } {
  const explicitYear = Number(sched.due_year || sched.for_year || 0);
  const explicitMonth = Number(sched.due_month || sched.for_month || 0);
  if (explicitYear > 1900 && explicitMonth >= 1 && explicitMonth <= 12) {
    return {
      year: explicitYear,
      month: explicitMonth,
      periodIndex: explicitYear * 12 + explicitMonth,
    };
  }

  const parsedDue = parseDateToYearMonth(sched.due_period ?? sched.due_date);
  if (parsedDue) {
    return {
      year: parsedDue.year,
      month: parsedDue.month,
      periodIndex: parsedDue.year * 12 + parsedDue.month,
    };
  }

  const baseParsed =
    parseDateToYearMonth(loan?.disbursed_at) ||
    parseDateToYearMonth(loan?.created_at);
  const periodNumber = Math.max(1, Number(sched.period_number || 1));
  if (baseParsed) {
    const baseIdx = baseParsed.year * 12 + baseParsed.month + (periodNumber - 1);
    const year = Math.floor((baseIdx - 1) / 12);
    const month = ((baseIdx - 1) % 12) + 1;
    return { year, month, periodIndex: baseIdx };
  }

  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  return { year, month, periodIndex: year * 12 + month };
}

function getLastDayOfMonthIsoFromPeriod(periodKey: string): string {
  const year = Number(periodKey.slice(0, 4));
  const month = Number(periodKey.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return `${periodKey}-01`;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function hasGenuineEngine1Shape(rawLoan: any): boolean {
  if (!rawLoan || typeof rawLoan !== 'object') return false;
  if (
    typeof rawLoan.first_due_period === 'string' &&
    isValidPeriodKey(rawLoan.first_due_period.trim())
  ) {
    return true;
  }
  if (
    rawLoan.monthly_installment !== undefined &&
    rawLoan.monthly_installment !== null &&
    Number(rawLoan.monthly_installment) > 0
  ) {
    return true;
  }
  if (
    typeof rawLoan.payment_history_json === 'string' &&
    rawLoan.payment_history_json.trim().length > 0 &&
    rawLoan.payment_history_json.trim() !== '[]'
  ) {
    return true;
  }
  return false;
}

function buildVirtualSchedulesForSetoranLoan(loan: any): any[] {
  if (!loan?.id) return [];
  const normalized = normalizeEngine1LoanRow(loan);
  const state = hydrateLoanEngineStateFromRow({
    ...normalized,
    id: String(loan.id),
    member_id: String(normalized.member_id ?? loan.member_id ?? ''),
    principal_amount: Math.max(
      0,
      Math.round(Number(normalized.principal_amount ?? normalized.amount ?? 0) || 0)
    ),
  });
  const virtualRows = generateVirtualLoanSchedule(state);
  return virtualRows.map((v) => ({
    id: formatVirtualLoanScheduleId(String(loan.id), v.term_number),
    loan_id: String(loan.id),
    period_number: v.term_number,
    term_number: v.term_number,
    due_date: getLastDayOfMonthIsoFromPeriod(v.due_period),
    due_period: v.due_period,
    due_year: Number(v.due_period.slice(0, 4)),
    due_month: Number(v.due_period.slice(5, 7)),
    target_amount: v.target_amount,
    paid_amount: v.paid_amount,
    status: v.status === 'PAID' ? 'paid' : 'unpaid',
  }));
}

export async function fetchMemberActiveLoansForSetoran(memberId: string): Promise<any[]> {
  const cleanId = String(memberId ?? '').trim();
  if (!cleanId) return [];
  try {
    const res = await apiFetch<{ loans?: any[] }>(
      `/api/loans?member_id=${encodeURIComponent(cleanId)}&status=ACTIVE&realtime=1`,
      { method: 'GET' }
    );
    if (Array.isArray(res?.loans)) {
      return res.loans;
    }
  } catch {
    // Fallback ke getRealtimeMemberLoans / cache active_loans
  }
  const rt = await getRealtimeMemberLoans(cleanId).catch(() => []);
  if (rt.length > 0) return rt;
  const cached = await getSyncedActiveLoans().catch(() => []);
  return cached.filter((l) => l.member_id === cleanId);
}

/**
 * Resolves the effective savings cut-off date for /admin/setoran in full parity
 * with /admin/compliance-matrix (without clamping to 2026-03-01).
 * Priority:
 * 1. `system_settings` (`key = 'initial_savings_effective_date'`)
 * 2. Opening-balance transaction (`Saldo Awal Simpanan` / `Saldo Awal Cut-Off`) date/created_at
 * 3. Fallback to start of active fiscal year (`${selectedYear}-01-01`)
 */
export async function resolveSetoranSavingsCutoffDate(
  memberTxs: any[],
  selectedYear: number
): Promise<string> {
  const cutoffInfo = await resolveCutoffDateInfo(memberTxs, { useCache: true }).catch(() => null);
  if (cutoffInfo?.dateStr) {
    return cutoffInfo.dateStr;
  }
  const fallbackYear =
    Number.isInteger(selectedYear) && selectedYear > 1900
      ? selectedYear
      : new Date().getFullYear();
  return `${fallbackYear}-01-01`;
}

function mapFlexibleCreditsToBillingItems(
  flexibleCredits: FlexibleCreditRecord[],
  todayJakartaIso: string,
  allowedCreditTypes?: Set<string>
): MemberBillingItem[] {
  const items: MemberBillingItem[] = [];
  for (const fc of flexibleCredits) {
    if (!fc || fc.status !== 'ACTIVE' || Number(fc.remaining_balance || 0) <= 0) {
      continue;
    }
    const normalizedType = String(fc.credit_type || '').trim().toUpperCase();
    if (allowedCreditTypes && !allowedCreditTypes.has(normalizedType)) {
      continue;
    }
    const isOverdue = isFlexibleCreditOverdue(fc, todayJakartaIso);
    items.push({
      id: `fc:${fc.id}`,
      category: 'flexible_credit',
      code: fc.credit_type,
      name: getFlexibleCreditBillingLabel(fc.credit_type),
      flexibleCreditId: fc.id,
      creditType: fc.credit_type,
      dueDate: fc.due_date,
      isOverdue,
      installmentCount: fc.installment_count,
      additionCount: fc.addition_count,
      totalDue: fc.remaining_balance,
      arrearsAmount: isOverdue ? fc.remaining_balance : 0,
      currentMonthAmount: isOverdue ? 0 : fc.remaining_balance,
      unpaidMonths: [],
      canPayPartial: true,
    });
  }
  return items;
}

/**
 * Calculates cumulative unpaid & partial obligations (savings + Pokok + active loans)
 * from the post-cut-off effective period up to `(selectedYear, selectedMonth)`.
 */
export async function calculateMemberCumulativeBills(
  memberOrId:
    | string
    | {
        id: string;
        nama: string;
        nrp: string;
        tanggal_lahir?: string | null;
        created_at?: string;
        tgl_awal_anggota?: string;
        status?: string;
        membership_status?: string;
      },
  selectedYear: number,
  selectedMonth: number
): Promise<MemberBillingSummary> {
  const selectedPeriodIndex = selectedYear * 12 + selectedMonth;

  // 1. Resolve member identity via Cloudflare D1
  let memberRecord: {
    id: string;
    nama: string;
    nrp: string;
    tanggal_lahir?: string | null;
    created_at?: string;
    tgl_awal_anggota?: string;
    status?: string;
    membership_status?: string;
  };

  if (typeof memberOrId === 'string') {
    const memberRes = await apiFetch<{ member?: any }>(
      `/api/members/${encodeURIComponent(memberOrId)}`,
      { method: 'GET' }
    );
    if (!memberRes?.member) {
      throw new Error(`Data anggota tidak ditemukan: ${memberOrId}`);
    }
    memberRecord = memberRes.member;
  } else {
    memberRecord = { ...memberOrId };
  }

  const normalizedMembershipStatus = String(memberRecord.membership_status || '')
    .trim()
    .toUpperCase();
  const isResignedDebt = normalizedMembershipStatus === 'RESIGNED_DEBT';

  if (
    !isResignedDebt &&
    (normalizedMembershipStatus === 'SUSPENDED' ||
      normalizedMembershipStatus === 'RESIGNED' ||
      normalizedMembershipStatus === 'BLOCKED' ||
      (memberRecord.status && memberRecord.status.toLowerCase() === 'nonaktif'))
  ) {
    return {
      member: {
        id: memberRecord.id,
        nama: memberRecord.nama,
        nrp: memberRecord.nrp,
        tanggal_lahir: memberRecord.tanggal_lahir ?? null,
        created_at: memberRecord.created_at,
        membership_status: memberRecord.membership_status,
        status: memberRecord.status,
      },
      selectedYear,
      selectedMonth,
      savingsCutoffDate: null,
      loansCutoffDate: null,
      items: [],
      settledItems: [],
      totalTagihan: 0,
      totalTunggakan: 0,
      totalBulanIni: 0,
    };
  }

  // Eks-anggota berstatus RESIGNED_DEBT: lewati Simpanan & Pinjaman Berjadwal, muat SISA_KLIRING saja
  if (isResignedDebt) {
    const flexibleCredits = await getRealtimeMemberFlexibleCredits(memberRecord.id).catch((err) => {
      if (
        err instanceof TypeError ||
        (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number')
      ) {
        throw err;
      }
      console.warn('getRealtimeMemberFlexibleCredits fallback:', err);
      return [] as FlexibleCreditRecord[];
    });

    const todayJakartaIso = getTodayJakartaIsoDate();
    const items = mapFlexibleCreditsToBillingItems(
      flexibleCredits,
      todayJakartaIso,
      new Set(['SISA_KLIRING'])
    );
    const totalTagihan = items.reduce((s, item) => s + item.totalDue, 0);
    const totalTunggakan = items.reduce((s, item) => s + item.arrearsAmount, 0);
    const totalBulanIni = items.reduce((s, item) => s + item.currentMonthAmount, 0);

    return {
      member: {
        id: memberRecord.id,
        nama: memberRecord.nama,
        nrp: memberRecord.nrp,
        tanggal_lahir: memberRecord.tanggal_lahir ?? null,
        created_at: memberRecord.created_at,
        membership_status: memberRecord.membership_status,
        status: memberRecord.status,
      },
      selectedYear,
      selectedMonth,
      savingsCutoffDate: null,
      loansCutoffDate: null,
      items,
      settledItems: [],
      totalTagihan,
      totalTunggakan,
      totalBulanIni,
    };
  }

  // Ensure mandatory deposit accounts exist for this member (no-op in D1, handled atomically on deposit)
  try {
    await ensureMandatoryDepositsAndEnroll(memberRecord.id);
  } catch (err) {
    console.warn('ensureMandatoryDepositsAndEnroll warning:', err);
  }

  // 2. Fetch realtime member deposits (?view=accounts&realtime=1), synced deposit types, rate tiers, active loans, and realtime flexible credits in parallel
  const [depositsRes, syncedDepositTypes, rateTiers, activePokokRate, memberLebaranRates, loansRes, flexibleCredits] = await Promise.all([
    apiFetch<{ accounts?: any[]; transactions?: any[]; types?: any[] }>(
      `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberRecord.id)}&realtime=1`,
      { method: 'GET' }
    ),
    loadSyncedMasterData<any[]>({
      tableName: 'deposit_types',
      fetcher: async () => {
        const res = await apiFetch<{ types?: any[] }>('/api/deposits/types', {
          method: 'GET',
        });
        return Array.isArray(res?.types) ? res.types : [];
      },
    })
      .then((res) => (Array.isArray(res?.data) ? res.data : []))
      .catch(() => [] as any[]),
    getRateTiers(undefined, false),
    getActivePokokTariff().catch(() => 0),
    getMemberLebaranRates(memberRecord.id, false).catch(() => [] as MemberLebaranRate[]),
    apiFetch<{ loans?: any[] }>(
      `/api/loans?member_id=${encodeURIComponent(memberRecord.id)}&status=ACTIVE`,
      { method: 'GET' }
    ),
    getRealtimeMemberFlexibleCredits(memberRecord.id).catch((err) => {
      if (
        err instanceof TypeError ||
        (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number')
      ) {
        throw err;
      }
      console.warn('getRealtimeMemberFlexibleCredits fallback:', err);
      return [] as FlexibleCreditRecord[];
    }),
  ]);

  const rawDepositTypes =
    syncedDepositTypes.length > 0 ? syncedDepositTypes : depositsRes?.types || [];
  const depositTypes = rawDepositTypes.filter(
    (dt: any) => dt.is_active !== false && Number(dt.is_active ?? 1) !== 0
  );
  const memberDeposits = depositsRes?.accounts || [];
  const allMemberTxs: any[] = depositsRes?.transactions || [];

  const normalizedDepositTypesForResolver = depositTypes.map((dt: any) => ({
    ...dt,
    default_amount: dt.default_amount ?? dt.monthly_amount ?? 0,
  }));
  const { getRateForPeriod } = buildSavingsRateResolver(
    rateTiers,
    normalizedDepositTypesForResolver
  );

  // 4. Resolve savings cut-off date & scan start period
  const savingsCutoffDate = await resolveSetoranSavingsCutoffDate(allMemberTxs, selectedYear);
  const savingsCutoffInfo = parseCutoffDateInfo(savingsCutoffDate);

  let savingsStartPeriodIndex: number;
  if (savingsCutoffInfo) {
    // Anchor strictly to initial_savings_effective_date (bulk-imported members have recent created_at)
    savingsStartPeriodIndex = savingsCutoffInfo.periodIndex;
    const explicitJoin = parseDateToYearMonth((memberRecord as any).tgl_awal_anggota);
    if (explicitJoin) {
      const explicitIdx = explicitJoin.year * 12 + explicitJoin.month;
      if (explicitIdx > savingsStartPeriodIndex) {
        savingsStartPeriodIndex = explicitIdx;
      }
    }
  } else {
    const joinFallback =
      parseDateToYearMonth((memberRecord as any).tgl_awal_anggota) ||
      parseDateToYearMonth(memberRecord.created_at);
    savingsStartPeriodIndex = joinFallback
      ? joinFallback.year * 12 + joinFallback.month
      : selectedPeriodIndex;
  }

  // Group member deposits and transactions by deposit_type_id
  const accountByTypeId = new Map<string, any>();
  for (const md of memberDeposits) {
    if (md.deposit_type_id) {
      accountByTypeId.set(md.deposit_type_id, md);
    }
  }

  const txsByAccountId = new Map<string, any[]>();
  for (const tx of allMemberTxs) {
    const accId = tx.member_deposit_id;
    if (!accId) continue;
    if (!txsByAccountId.has(accId)) txsByAccountId.set(accId, []);
    txsByAccountId.get(accId)!.push(tx);
  }

  const items: MemberBillingItem[] = [];
  const settledItems: SettledBillingInfo[] = [];

  // 5A. Savings Obligations: POKOK + Routine Monthly (WAJIB, BELANJA, LEBARAN, etc.)
  const pokokType = matchDepositType(depositTypes, ['POKOK'], ['pokok']);
  if (pokokType) {
    const account = accountByTypeId.get(pokokType.id);
    const pokokMonthlySummary = parseDepositSummaryJson(
      account?.monthly_summary ?? account?.monthly_summary_json
    );
    const hasPokokMonthly = Object.keys(pokokMonthlySummary).length > 0;
    const txs = account ? txsByAccountId.get(account.id) || [] : [];
    const hasEngine2Pokok =
      hasPokokMonthly ||
      Number(account?.total_in_all_time || 0) > 0 ||
      (txs.length === 0 && Number(account?.balance || 0) > 0);
    const netPokokPaid = hasEngine2Pokok
      ? Math.max(
          0,
          Number(
            account?.balance ??
              (Number(account?.total_in_all_time || 0) -
                Number(account?.total_out_all_time || 0))
          ),
          Object.values(pokokMonthlySummary).reduce(
            (sum, b) => sum + Number(b.in || 0) - Number(b.out || 0),
            0
          )
        )
      : txs.reduce((sum: number, tx: any) => {
          const amt = Number(tx.amount || 0);
          return tx.transaction_type === 'withdrawal' ? sum - amt : sum + amt;
        }, 0);

    const resolvedPokok = getRateForPeriod('POKOK', selectedYear, selectedMonth);
    const targetPokok =
      activePokokRate > 0
        ? activePokokRate
        : resolvedPokok > 0
        ? resolvedPokok
        : Number(pokokType.default_amount ?? (pokokType as any).monthly_amount ?? 0);
    const deficit = Math.max(0, targetPokok - netPokokPaid);

    if (deficit > 0) {
      items.push({
        id: `pokok:${pokokType.id}`,
        category: 'pokok',
        code: 'POKOK',
        name: pokokType.name || 'Simpanan Pokok',
        depositTypeId: pokokType.id,
        memberDepositId: account?.id || null,
        totalDue: deficit,
        arrearsAmount: deficit,
        currentMonthAmount: 0,
        unpaidMonths: [
          {
            year: selectedYear,
            month: 0,
            periodIndex: 0,
            label: 'Kekurangan Pokok',
            fullLabel: 'Kekurangan Simpanan Pokok',
            expectedAmount: targetPokok,
            paidAmount: Math.max(0, netPokokPaid),
            remaining: deficit,
            isArrears: true,
            statusLabel: 'Kewajiban Pokok',
          },
        ],
        canPayPartial: true,
      });
    } else if (targetPokok > 0) {
      settledItems.push({
        id: `pokok:${pokokType.id}`,
        code: 'POKOK',
        name: pokokType.name || 'Simpanan Pokok',
        category: 'pokok',
      });
    }
  }

  // Sort routine types nicely: WAJIB, BELANJA, LEBARAN, then others
  const routineOrder = ['WAJIB', 'BELANJA', 'LEBARAN'];
  const nonPokokTypes = depositTypes
    .filter((dt: any) => !pokokType || dt.id !== pokokType.id)
    .sort((a: any, b: any) => {
      const ca = getCanonicalDepositCode(a);
      const cb = getCanonicalDepositCode(b);
      const ia = routineOrder.indexOf(ca);
      const ib = routineOrder.indexOf(cb);
      const oa = ia === -1 ? 99 : ia;
      const ob = ib === -1 ? 99 : ib;
      return oa - ob;
    });

  for (const dt of nonPokokTypes) {
    const freq = String(dt.frequency_type || '').toLowerCase();
    if (freq === 'voluntary' || freq === 'one_time' || freq === 'once') {
      continue;
    }
    const canonicalCode = getCanonicalDepositCode(dt);
    // Skip purely voluntary savings with no tariff configured
    const account = accountByTypeId.get(dt.id);
    const monthlySummary = parseDepositSummaryJson(
      account?.monthly_summary ?? account?.monthly_summary_json
    );
    const hasMonthlySummary = Object.keys(monthlySummary).length > 0;
    const txs = account ? txsByAccountId.get(account.id) || [] : [];

    const paidByPeriod = new Map<string, number>();
    const matrixSettledPeriods = new Set<string>();
    if (hasMonthlySummary) {
      for (const [pKey, bucket] of Object.entries(monthlySummary)) {
        const mMatch = pKey.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
        if (!mMatch) continue;
        const key = `${Number(mMatch[1])}-${Number(mMatch[2])}`;
        paidByPeriod.set(key, (paidByPeriod.get(key) || 0) + Math.max(0, Number(bucket.in || 0)));
        if (bucket.paid) {
          matrixSettledPeriods.add(key);
        }
      }
    } else {
      for (const tx of txs) {
        if (!isRoutineMonthlyDepositTx(tx)) continue;
        const txYear = Number(tx.for_year ?? tx.period_year);
        const txMonth = Number(tx.for_month ?? tx.period_month);
        const key = `${txYear}-${txMonth}`;
        paidByPeriod.set(key, (paidByPeriod.get(key) || 0) + Number(tx.amount || 0));
        const desc = String(tx.description || '').toLowerCase();
        if (
          desc.includes('buku besar') ||
          desc.includes('setoran rutin') ||
          desc.includes('matriks')
        ) {
          matrixSettledPeriods.add(key);
        }
      }
    }

    const unpaidMonths: UnpaidMonthBreakdown[] = [];
    let hasPositiveTariff = false;

    for (let p = savingsStartPeriodIndex; p <= selectedPeriodIndex; p++) {
      const year = Math.floor((p - 1) / 12);
      const month = ((p - 1) % 12) + 1;

      const rate = resolveMemberSavingsRate(
        memberRecord.id,
        canonicalCode || dt.code || dt.name || '',
        year,
        month,
        {
          globalTiers: rateTiers,
          depositTypes: normalizedDepositTypesForResolver,
          memberLebaranRates,
        }
      );

      if (rate <= 0) continue;
      hasPositiveTariff = true;

      const periodKey = `${year}-${month}`;
      const paid = paidByPeriod.get(periodKey) || 0;
      const isMatrixSettled =
        (paid > 0 || hasMonthlySummary) && matrixSettledPeriods.has(periodKey);
      const remaining = isMatrixSettled ? 0 : Math.max(0, rate - paid);
      if (remaining > 0) {
        const isArrears = p < selectedPeriodIndex;
        unpaidMonths.push({
          year,
          month,
          periodIndex: p,
          label: formatPeriodLabel(year, month, false),
          fullLabel: formatPeriodLabel(year, month, true),
          expectedAmount: rate,
          paidAmount: paid,
          remaining,
          isArrears,
          statusLabel: isArrears ? 'Tunggakan' : 'Bulan Ini',
        });
      }
    }

    if (unpaidMonths.length > 0) {
      const totalDue = unpaidMonths.reduce((s, m) => s + m.remaining, 0);
      const arrearsAmount = unpaidMonths
        .filter((m) => m.isArrears)
        .reduce((s, m) => s + m.remaining, 0);
      const currentMonthAmount = totalDue - arrearsAmount;

      items.push({
        id: `savings:${dt.id}`,
        category: 'savings',
        code: canonicalCode,
        name: dt.name || canonicalCode,
        depositTypeId: dt.id,
        memberDepositId: account?.id || null,
        totalDue,
        arrearsAmount,
        currentMonthAmount,
        unpaidMonths,
        canPayPartial: true,
      });
    } else if (hasPositiveTariff) {
      settledItems.push({
        id: `savings:${dt.id}`,
        code: canonicalCode,
        name: dt.name || canonicalCode,
        category: 'savings',
      });
    }
  }

  // 5B. Active Loans & Schedules up to (selectedYear, selectedMonth)
  const activeLoans = (loansRes?.loans || []).filter((l: any) => {
    const st = String(l?.status || 'active').trim().toLowerCase();
    return ['active', 'approved', 'berjalan', 'disbursed'].includes(st);
  });
  const loansCutoffDate = await getInitialLoansCutOffDate(activeLoans);
  const loansCutoffInfo = parseLoanCutoffDateInfo(loansCutoffDate);
  const loanCutoffPeriodIndex = loansCutoffInfo ? loansCutoffInfo.periodIndex : 0;

  const loanDetailsList = await Promise.all(
    activeLoans.map(async (loan: any) => {
      if (Array.isArray(loan.loan_schedules) && loan.loan_schedules.length > 0) {
        return { loan, schedules: loan.loan_schedules };
      }
      if (hasGenuineEngine1Shape(loan)) {
        return {
          loan: normalizeEngine1LoanRow(loan),
          schedules: buildVirtualSchedulesForSetoranLoan(loan),
        };
      }
      const detailRes = await apiFetch<{ loan?: any; schedules?: any[] }>(
        `/api/loans/${encodeURIComponent(loan.id)}`,
        { method: 'GET' }
      );
      const detailLoan = detailRes?.loan ?? loan;
      const rawScheds = Array.isArray(detailRes?.schedules)
        ? detailRes.schedules
        : Array.isArray(detailLoan?.loan_schedules)
          ? detailLoan.loan_schedules
          : [];
      const schedules =
        rawScheds.length > 0
          ? rawScheds
          : hasGenuineEngine1Shape(detailLoan)
            ? buildVirtualSchedulesForSetoranLoan(detailLoan)
            : [];
      return { loan: detailLoan, schedules };
    })
  );

  for (const { loan, schedules: allSchedules } of loanDetailsList) {
    const unpaidMonths: UnpaidMonthBreakdown[] = [];

    for (const sched of allSchedules) {
      if (sched.status !== 'unpaid' && sched.status !== 'partial') continue;

      const period = resolveSchedulePeriod(sched, loan);
      if (loanCutoffPeriodIndex > 0 && period.periodIndex < loanCutoffPeriodIndex) {
        continue;
      }
      if (period.periodIndex > selectedPeriodIndex) {
        continue;
      }

      const expectedAmount = Number(
        sched.target_amount ??
          sched.total_amount ??
          sched.amount ??
          sched.installment_amount ??
          Number(sched.principal_amount || 0) + Number(sched.interest_amount || 0)
      );
      const paidAmount = Number(sched.paid_amount ?? 0);
      const remaining = Math.max(0, expectedAmount - paidAmount);
      if (remaining <= 0) continue;

      const isArrears = period.periodIndex < selectedPeriodIndex;
      const periodNum = Number(sched.period_number || 0);
      const label = `${formatPeriodLabel(period.year, period.month, false)}${
        periodNum > 0 ? ` (Ke-${periodNum})` : ''
      }`;

      unpaidMonths.push({
        year: period.year,
        month: period.month,
        periodIndex: period.periodIndex,
        label,
        fullLabel: `${formatPeriodLabel(period.year, period.month, true)}${
          periodNum > 0 ? ` (Angsuran Ke-${periodNum})` : ''
        }`,
        expectedAmount,
        paidAmount,
        remaining,
        isArrears,
        statusLabel: isArrears ? 'Tunggakan' : 'Bulan Ini',
        scheduleId: sched.id,
        periodNumber: periodNum || undefined,
        ...(sched.due_period ? { duePeriod: String(sched.due_period) } : {}),
      });
    }

    unpaidMonths.sort((a, b) => {
      if (a.periodIndex !== b.periodIndex) return a.periodIndex - b.periodIndex;
      return (a.periodNumber || 0) - (b.periodNumber || 0);
    });

    const loanLabel =
      loan.loan_types?.name ||
      loan.loan_type_name ||
      loan.jenis_pinjaman ||
      loan.loan_number ||
      'Pinjaman Anggota';

    if (unpaidMonths.length > 0) {
      const totalDue = unpaidMonths.reduce((s, m) => s + m.remaining, 0);
      const arrearsAmount = unpaidMonths
        .filter((m) => m.isArrears)
        .reduce((s, m) => s + m.remaining, 0);
      const currentMonthAmount = totalDue - arrearsAmount;

      const resolvedTypeCode = String(
        loan.loan_type_code || loan.loan_types?.code || ''
      )
        .trim()
        .toUpperCase();

      items.push({
        id: `loan:${loan.id}`,
        category: 'loan',
        code: 'PINJAMAN',
        name: `Angsuran ${loanLabel}`,
        loanId: loan.id,
        ...(resolvedTypeCode ? { loanTypeCode: resolvedTypeCode } : {}),
        loanTenor: Number(loan.tenor || loan.agreed_tenor_months || 0) || undefined,
        loanTotalRemaining: Number(loan.remaining_principal ?? loan.sisa_pinjaman ?? totalDue),
        totalDue,
        arrearsAmount,
        currentMonthAmount,
        unpaidMonths,
        canPayPartial: true,
      });
    } else {
      settledItems.push({
        id: `loan:${loan.id}`,
        code: 'PINJAMAN',
        name: `Angsuran ${loanLabel}`,
        category: 'loan',
      });
    }
  }

  // 5C. Active Flexible Credits (Mesin 3: BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI, SISA_KLIRING)
  const todayJakartaIso = getTodayJakartaIsoDate();
  items.push(...mapFlexibleCreditsToBillingItems(flexibleCredits, todayJakartaIso));

  const totalTagihan = items.reduce((s, item) => s + item.totalDue, 0);
  const totalTunggakan = items.reduce((s, item) => s + item.arrearsAmount, 0);
  const totalBulanIni = items.reduce((s, item) => s + item.currentMonthAmount, 0);

  return {
    member: {
      id: memberRecord.id,
      nama: memberRecord.nama,
      nrp: memberRecord.nrp,
      tanggal_lahir: memberRecord.tanggal_lahir ?? null,
      created_at: memberRecord.created_at,
    },
    selectedYear,
    selectedMonth,
    savingsCutoffDate,
    loansCutoffDate,
    items,
    settledItems,
    totalTagihan,
    totalTunggakan,
    totalBulanIni,
  };
}

/**
 * Executes a member's combined payment using strict FIFO chronological allocation,
 * attaches explicit payment method (`potong_gaji` | `tunai` | `transfer_bank`),
 * writes atomically via D1 `/api/deposits/transactions` and `/api/loans/repayments` (which also record `cash_flow`),
 * and returns complete receipt payload ready for print or PDF download.
 */
export async function processMemberPayment(
  input: ProcessMemberPaymentInput
): Promise<ReceiptPayload> {
  const {
    member,
    items,
    paymentMethod,
    cashierId,
    cashierName,
    selectedYear,
    selectedMonth,
  } = input;

  const payableItems = items
    .map((entry) => ({
      item: entry.item,
      payAmount: Math.round(Number(entry.payAmount || 0)),
    }))
    .filter((entry) => entry.payAmount > 0);

  if (payableItems.length === 0) {
    throw new Error('Tidak ada item dengan nominal pembayaran lebih dari Rp 0.');
  }

  const now = new Date();
  const todayIsoDate = getLocalIsoDate(now);
  const defaultPeriodDate =
    selectedYear && selectedMonth
      ? getEffectivePeriodDateIso(selectedYear, selectedMonth, todayIsoDate)
      : todayIsoDate;
  const receiptNo = await generateNextCompactRegister({
    table: 'cash_flow',
    column: 'reference_id',
    prefix: 'KS',
    date: now,
  });
  const paymentMethodLabel = getSetoranPaymentMethodLabel(paymentMethod);

  const receiptLines: ReceiptAllocationLine[] = [];
  let totalPaid = 0;

  // Pre-count expected loan schedule allocations so multi-row loan_repayments get unique receipt suffixes
  let plannedLoanScheduleCount = 0;
  for (const { item, payAmount } of payableItems) {
    if (item.category !== 'loan') continue;
    const sorted = [...item.unpaidMonths].sort((a, b) => a.periodIndex - b.periodIndex);
    let rem = payAmount;
    for (const m of sorted) {
      if (rem <= 0) break;
      if (m.scheduleId) {
        const alloc = Math.min(rem, m.remaining);
        if (alloc > 0) {
          plannedLoanScheduleCount += 1;
          rem -= alloc;
        }
      }
    }
  }

  const depositBatchItems: Array<Record<string, unknown>> = [];
  const loanPaymentPayloads: Array<Record<string, unknown>> = [];
  const flexibleCreditPaymentQueue: Array<{
    item: MemberBillingItem;
    flexibleCreditId: string;
    payAmount: number;
    ref: string;
  }> = [];
  let loanScheduleRowIndex = 0;
  let flexibleCreditRowIndex = 0;
  const plannedFlexibleCreditCount = payableItems.filter(
    (entry) => entry.item.category === 'flexible_credit'
  ).length;

  const buildDepositItemCashFlowDesc = (item: MemberBillingItem): string => {
    const typeSummary = buildMemberDepositTypeSummary([
      { code: item.code, name: item.name, category: item.category },
    ]);
    return formatMemberDepositCashFlowDescription({
      typeSummary,
      memberName: member.nama,
      memberNrp: member.nrp,
      paymentMethodLabel,
      receiptNo,
    });
  };

  // 1. Allocate each checked item into atomic D1 endpoint payloads
  for (const { item, payAmount } of payableItems) {
    if (item.category === 'pokok') {
      depositBatchItems.push({
        ...(item.memberDepositId ? { member_deposit_id: item.memberDepositId } : {}),
        member_id: member.id,
        ...(item.depositTypeId ? { deposit_type_id: item.depositTypeId } : {}),
        deposit_type_code: item.code || 'POKOK',
        transaction_type: 'deposit',
        amount: payAmount,
        for_month: null,
        for_year: null,
        period_month: null,
        period_year: null,
        reference_no: receiptNo,
        payment_method: paymentMethod,
        transaction_date: defaultPeriodDate,
        description: `Setoran ${item.name}`,
        notes: `Metode: ${paymentMethodLabel} | Kwitansi: ${receiptNo}`,
        category: 'SETORAN_ANGGOTA',
        cash_flow_description: buildDepositItemCashFlowDesc(item),
      });

      totalPaid += payAmount;
      const expectedRem = item.unpaidMonths[0]?.remaining ?? payAmount;
      receiptLines.push({
        id: `${item.id}-pokok`,
        category: 'pokok',
        itemName: item.name,
        code: item.code,
        periodLabel: 'Kewajiban Pokok',
        isArrears: true,
        allocationTag: 'Kewajiban Pokok',
        year: null,
        month: null,
        amount: payAmount,
        remainingAfter: Math.max(0, expectedRem - payAmount),
      });
      continue;
    }

    if (item.category === 'savings') {
      const sortedMonths = [...item.unpaidMonths].sort((a, b) => a.periodIndex - b.periodIndex);
      let remainingPay = payAmount;

      for (const m of sortedMonths) {
        if (remainingPay <= 0) break;
        const alloc = Math.min(remainingPay, m.remaining);
        if (alloc <= 0) continue;

        const periodEffectiveDate = getEffectivePeriodDateIso(m.year, m.month, todayIsoDate);
        depositBatchItems.push({
          ...(item.memberDepositId ? { member_deposit_id: item.memberDepositId } : {}),
          member_id: member.id,
          ...(item.depositTypeId ? { deposit_type_id: item.depositTypeId } : {}),
          deposit_type_code: item.code,
          transaction_type: 'deposit',
          amount: alloc,
          for_month: m.month,
          for_year: m.year,
          period_month: m.month,
          period_year: m.year,
          reference_no: receiptNo,
          payment_method: paymentMethod,
          transaction_date: periodEffectiveDate,
          description: `Setoran ${item.name} (${m.label})`,
          notes: `Metode: ${paymentMethodLabel} | Kwitansi: ${receiptNo}`,
          category: 'SETORAN_ANGGOTA',
          cash_flow_description: buildDepositItemCashFlowDesc(item),
        });

        remainingPay -= alloc;
        totalPaid += alloc;
        receiptLines.push({
          id: `${item.id}-${m.year}-${m.month}`,
          category: 'savings',
          itemName: item.name,
          code: item.code,
          periodLabel: m.label,
          isArrears: m.isArrears,
          allocationTag: m.isArrears ? 'Tunggakan' : 'Bulan Ini',
          year: m.year,
          month: m.month,
          amount: alloc,
          remainingAfter: Math.max(0, m.remaining - alloc),
        });
      }

      // Guard if cashier somehow entered an amount slightly above combined unpaid months
      if (remainingPay > 0) {
        const targetYear = selectedYear || now.getFullYear();
        const targetMonth = selectedMonth || now.getMonth() + 1;
        const label = formatPeriodLabel(targetYear, targetMonth, false);
        const extraEffectiveDate = getEffectivePeriodDateIso(targetYear, targetMonth, todayIsoDate);

        depositBatchItems.push({
          ...(item.memberDepositId ? { member_deposit_id: item.memberDepositId } : {}),
          member_id: member.id,
          ...(item.depositTypeId ? { deposit_type_id: item.depositTypeId } : {}),
          deposit_type_code: item.code,
          transaction_type: 'deposit',
          amount: remainingPay,
          for_month: targetMonth,
          for_year: targetYear,
          period_month: targetMonth,
          period_year: targetYear,
          reference_no: receiptNo,
          payment_method: paymentMethod,
          transaction_date: extraEffectiveDate,
          description: `Setoran ${item.name} (${label})`,
          notes: `Metode: ${paymentMethodLabel} | Kwitansi: ${receiptNo}`,
          category: 'SETORAN_ANGGOTA',
          cash_flow_description: buildDepositItemCashFlowDesc(item),
        });

        totalPaid += remainingPay;
        receiptLines.push({
          id: `${item.id}-extra-${targetYear}-${targetMonth}`,
          category: 'savings',
          itemName: item.name,
          code: item.code,
          periodLabel: label,
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: targetYear,
          month: targetMonth,
          amount: remainingPay,
          remainingAfter: 0,
        });
      }
      continue;
    }

    if (item.category === 'loan' && item.loanId) {
      const sortedSchedules = [...item.unpaidMonths].sort((a, b) => {
        if (a.periodIndex !== b.periodIndex) return a.periodIndex - b.periodIndex;
        return (a.periodNumber || 0) - (b.periodNumber || 0);
      });

      let remainingPay = payAmount;

      for (const m of sortedSchedules) {
        if (remainingPay <= 0) break;
        const alloc = Math.min(remainingPay, m.remaining);
        if (alloc <= 0) continue;

        const loanPeriodEffectiveDate = getEffectivePeriodDateIso(
          m.year,
          m.month,
          defaultPeriodDate
        );

        if (m.scheduleId) {
          loanScheduleRowIndex += 1;
          const rowReceiptNo =
            plannedLoanScheduleCount > 1
              ? `${receiptNo}-L${loanScheduleRowIndex}`
              : receiptNo;
          const parsedVirt = parseVirtualLoanScheduleId(m.scheduleId);
          const periodKey =
            m.duePeriod || `${m.year}-${String(m.month).padStart(2, '0')}`;

          loanPaymentPayloads.push({
            action: 'pay',
            loan_id: item.loanId,
            schedule_id: m.scheduleId,
            ...(parsedVirt ? { term_number: parsedVirt.termNumber, period: periodKey } : {}),
            amount_paid: alloc,
            payment_method: paymentMethod,
            receipt_number: rowReceiptNo,
            transaction_date: loanPeriodEffectiveDate,
            notes: `Metode: ${paymentMethodLabel} | ${m.fullLabel} | Kwitansi: ${receiptNo}`,
          });
        } else {
          loanPaymentPayloads.push({
            action: 'pay',
            loan_id: item.loanId,
            amount_paid: alloc,
            payment_method: paymentMethod,
            receipt_number: receiptNo,
            transaction_date: loanPeriodEffectiveDate,
            notes: `Metode: ${paymentMethodLabel} | ${m.fullLabel} | Kwitansi: ${receiptNo}`,
          });
        }

        remainingPay -= alloc;
        totalPaid += alloc;

        receiptLines.push({
          id: `${item.id}-${m.scheduleId || m.commitmentId || `${m.year}-${m.month}`}`,
          category: 'loan',
          itemName: item.name,
          code: item.code,
          periodLabel: m.label,
          isArrears: m.isArrears,
          allocationTag: m.isArrears ? 'Tunggakan' : 'Bulan Ini',
          year: m.year || null,
          month: m.month || null,
          amount: alloc,
          remainingAfter: Math.max(0, m.remaining - alloc),
        });
      }
      continue;
    }

    if (item.category === 'flexible_credit') {
      const flexibleCreditId =
        item.flexibleCreditId || (item.id.startsWith('fc:') ? item.id.slice(3) : '');
      if (!flexibleCreditId) {
        throw new Error(`ID piutang bergulir tidak valid untuk item ${item.name}.`);
      }
      flexibleCreditRowIndex += 1;
      const fcRef =
        plannedFlexibleCreditCount > 1 ? `${receiptNo}-FC${flexibleCreditRowIndex}` : receiptNo;
      flexibleCreditPaymentQueue.push({
        item,
        flexibleCreditId,
        payAmount,
        ref: fcRef,
      });
      totalPaid += payAmount;
    }
  }

  // 2. Persist savings atomically via POST /api/deposits/transactions (also updates Engine 2 JSON & cash_flow)
  if (depositBatchItems.length > 0) {
    const depRes = await apiFetch<{
      updated_deposits?: any[];
      sync_version?: number;
    }>('/api/deposits/transactions', {
      method: 'POST',
      body: JSON.stringify({ items: depositBatchItems }),
    });
    await patchMemberDepositsCacheInPlace(depRes?.updated_deposits, depRes?.sync_version);
  }

  // 3. Persist loan repayments atomically via POST /api/loans/repayments (Engine 1 JSON + cash_flow)
  const updatedLoansById = new Map<string, any>();
  let latestLoanSyncVersion: number | undefined;
  for (const repaymentPayload of loanPaymentPayloads) {
    const repayRes = await apiFetch<{
      updated_loan?: Record<string, unknown>;
      sync_version?: number;
    }>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify(repaymentPayload),
    });
    if (repayRes?.updated_loan && typeof repayRes.updated_loan.id === 'string') {
      updatedLoansById.set(
        repayRes.updated_loan.id,
        normalizeEngine1LoanRow(repayRes.updated_loan)
      );
    }
    if (typeof repayRes?.sync_version === 'number' && Number.isFinite(repayRes.sync_version)) {
      latestLoanSyncVersion = repayRes.sync_version;
    }
  }
  if (loanPaymentPayloads.length > 0) {
    if (updatedLoansById.size > 0) {
      const patchedLoans = await patchCachedMasterData<any[]>(
        'active_loans',
        (currentData) => {
          const list = Array.isArray(currentData) ? currentData : [];
          const seen = new Set<string>();
          const next: any[] = [];
          for (const item of list) {
            const replacement = item?.id ? updatedLoansById.get(item.id) : undefined;
            if (replacement) {
              seen.add(item.id);
              const statusLower = String(replacement.status || '').trim().toLowerCase();
              if (statusLower !== 'paid' && statusLower !== 'paid_off' && statusLower !== 'completed') {
                next.push(markDataOrigin({ ...replacement }, 'D1_LIVE'));
              }
            } else {
              next.push(item);
            }
          }
          for (const [id, replacement] of updatedLoansById.entries()) {
            if (!seen.has(id)) {
              const statusLower = String(replacement.status || '').trim().toLowerCase();
              if (statusLower !== 'paid' && statusLower !== 'paid_off' && statusLower !== 'completed') {
                next.push(markDataOrigin({ ...replacement }, 'D1_LIVE'));
              }
            }
          }
          return next;
        },
        latestLoanSyncVersion
      );
      if (patchedLoans) {
        for (const item of patchedLoans.data) {
          if (item?.id && updatedLoansById.has(item.id)) {
            markDataOrigin(item, 'D1_LIVE');
          }
        }
      } else {
        await invalidateMasterCache('active_loans');
      }
    } else {
      await invalidateMasterCache('active_loans');
    }
  }

  // 3b. Persist flexible credit installments via Mesin 3 (Angsuran ke-n + cash_flow + sync_versions)
  let hasSisaKliringPayoff = false;
  let updatedMemberFromPayoff: Record<string, unknown> | null = null;
  let anggotaSyncVersionFromPayoff: number | undefined;
  for (const fcPayment of flexibleCreditPaymentQueue) {
    const payRes = await payFlexibleCreditInstallment(fcPayment.flexibleCreditId, {
      amount: fcPayment.payAmount,
      transactionDate: defaultPeriodDate,
      method: paymentMethod,
      ref: fcPayment.ref,
      notes: `Metode: ${paymentMethodLabel} | ${fcPayment.item.name} | Kwitansi: ${receiptNo}`,
    });
    const nextInstallmentNo =
      payRes.installmentNumber > 0
        ? payRes.installmentNumber
        : (fcPayment.item.installmentCount ?? 0) + 1;
    const isOverdueItem = Boolean(
      fcPayment.item.isOverdue || fcPayment.item.arrearsAmount > 0
    );
    const remainingAfter =
      typeof payRes.credit?.remaining_balance === 'number'
        ? payRes.credit.remaining_balance
        : Math.max(0, fcPayment.item.totalDue - fcPayment.payAmount);

    const creditTypeCode = String(
      fcPayment.item.creditType || fcPayment.item.code || ''
    )
      .trim()
      .toUpperCase();
    if (
      creditTypeCode === 'SISA_KLIRING' &&
      (payRes.credit?.status === 'PAID' || remainingAfter <= 0)
    ) {
      hasSisaKliringPayoff = true;
      if (payRes.updatedMember && typeof payRes.updatedMember.id === 'string') {
        updatedMemberFromPayoff = payRes.updatedMember;
      }
      if (typeof payRes.anggotaSyncVersion === 'number') {
        anggotaSyncVersionFromPayoff = payRes.anggotaSyncVersion;
      }
    }

    receiptLines.push({
      id: `${fcPayment.item.id}-angsuran-${nextInstallmentNo}`,
      category: 'flexible_credit',
      itemName: fcPayment.item.name,
      code: fcPayment.item.code,
      periodLabel: `Angsuran ke-${nextInstallmentNo}`,
      isArrears: isOverdueItem,
      allocationTag: isOverdueItem ? 'Tunggakan' : 'Bulan Ini',
      year: null,
      month: null,
      amount: fcPayment.payAmount,
      remainingAfter,
    });
  }

  if (hasSisaKliringPayoff) {
    if (updatedMemberFromPayoff && typeof updatedMemberFromPayoff.id === 'string') {
      const targetMemberId = updatedMemberFromPayoff.id;
      const liveMember = markDataOrigin({ ...updatedMemberFromPayoff }, 'D1_LIVE');
      const patchedMember = await patchCachedMasterData<any[]>(
        'anggota',
        (currentData) => {
          const list = Array.isArray(currentData) ? currentData : [];
          return list.map((m) => (m?.id === targetMemberId ? liveMember : m));
        },
        anggotaSyncVersionFromPayoff
      );
      if (patchedMember) {
        for (const m of patchedMember.data) {
          if (m?.id === targetMemberId) {
            markDataOrigin(m, 'D1_LIVE');
          }
        }
      } else {
        await invalidateMasterCache('anggota');
      }
    } else {
      await invalidateMasterCache('anggota');
    }
  }

  // 4. Load official koperasi profile for receipt header
  const koperasiProfile = await getKoperasiProfile();

  return {
    receiptNo,
    paidAt: now.toISOString(),
    transactionDate: todayIsoDate,
    memberId: member.id,
    memberName: member.nama,
    memberNrp: member.nrp,
    memberTanggalLahir: member.tanggal_lahir ?? null,
    paymentMethod,
    paymentMethodLabel,
    cashierId: cashierId ?? null,
    cashierName: cashierName || 'Petugas Kasir',
    totalPaid,
    lines: receiptLines,
    koperasiProfile,
    selectedPeriodLabel:
      selectedYear && selectedMonth
        ? formatPeriodLabel(selectedYear, selectedMonth, true)
        : undefined,
  };
}

/**
 * Membatalkan angsuran ke-n piutang bergulir Mesin 3 dari modul setoran
 * dengan mendelegasikan penuh ke `cancelFlexibleCreditInstallment`.
 */
export async function cancelSetoranFlexibleCreditInstallment(
  flexibleCreditId: string,
  payload: CancelFlexibleCreditInstallmentPayload
): Promise<CancelFlexibleCreditInstallmentResult> {
  return cancelFlexibleCreditInstallment(flexibleCreditId, payload);
}
