import { ApiError, apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import {
  getDepositTypes,
  getSyncedMemberDeposits,
  patchMemberDepositsCacheInPlace,
  parseMonthlySummary,
  parseYearlySummary,
  type MemberDeposit,
} from './depositManagementService';
import {
  getRateTiers,
  getApplicableRate,
  buildSavingsRateResolver,
  getMemberLebaranRates,
  resolveMemberSavingsRate,
  SavingsRateTier,
  DepositTypeRateRef,
  MemberLebaranRate
} from './savingsRateService';
import { getLastCompletedLebaranCycle } from './bulkWithdrawalService';
import {
  syncMatrixDepositsToCashFlow,
  type SyncMatrixDepositsToCashFlowResult,
} from './cashFlowAuditService';
import {
  CANCELLATION_REVERSAL_CATEGORY,
  formatMatrixCancellationCashFlowDescription,
  formatMatrixDepositCashFlowDescription,
  getEffectivePeriodDateIso,
  isOpeningOrMigrationDepositDescription
} from '../utils/depositCashFlowFormat';

export { syncMatrixDepositsToCashFlow, type SyncMatrixDepositsToCashFlowResult };

export const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'
];

export const FULL_MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

export interface CheckMonthPayload {
  memberDepositId: string;
  month: number;
  year: number;
  amount: number;
  referenceNo?: string;
  paymentMethod?: string;
  notes?: string;
  description?: string;
  memberNrp?: string;
  memberName?: string;
  depositTypeName?: string;
}

export interface MonthAuditHistoryItem {
  id: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE';
  amount?: number;
  forMonth: number;
  forYear: number;
  referenceNo?: string;
  paymentMethod?: string;
  notes?: string;
  performerName?: string;
  performerId?: string;
  createdAt: string;
}

export interface BulkCheckProgress {
  current: number;
  total: number;
  currentMemberName: string;
}

export interface ReconcileSingleMemberOptions {
  rateTiers?: SavingsRateTier[];
  depTypes?: any[];
  joinDate?: string | null;
  startYear?: number;
  endYear?: number;
  memberDeposits?: any[];
  targetBalance?: number;
  lastLebaranCutOffDate?: string | null;
  initialSavingsCutOffDate?: string | Date | null;
  isPostCutOffTarget?: boolean;
  memberLebaranRates?: MemberLebaranRate[];
}

export interface ReconcileSingleMemberResult {
  success: boolean;
  memberDepositId?: string;
  matchedKeys: string[];
  insertedCount: number;
  allocatedTransactions?: FifoAllocatedTransaction[];
  totalAllocated?: number;
}

export interface FifoAllocatedTransaction {
  member_deposit_id?: string;
  transaction_type: 'deposit';
  amount: number;
  for_month: number;
  for_year: number;
  description: string;
  key: string;
  applicableRate: number;
  isPartial: boolean;
}

export interface FifoAllocationResult {
  matchedKeys: string[];
  allocatedTransactions: FifoAllocatedTransaction[];
  totalAllocated: number;
  remainingBalance: number;
  partialTransaction?: FifoAllocatedTransaction;
}

/**
 * Memeriksa apakah suatu periode (tahun, bulan) berada sebelum tanggal masuk anggota
 */
export function isMonthBeforeJoin(
  year: number,
  month: number,
  joinDate?: string | Date | null
): boolean {
  if (!joinDate) return false;
  const d = typeof joinDate === 'string' ? new Date(joinDate) : joinDate;
  if (isNaN(d.getTime())) return false;

  const joinYear = d.getFullYear();
  const joinMonth = d.getMonth() + 1;

  const targetIndex = year * 12 + month;
  const joinIndex = joinYear * 12 + joinMonth;

  return targetIndex < joinIndex;
}

/**
 * Memeriksa apakah suatu periode (tahun, bulan) berada sebelum atau tepat pada tanggal cut-off siklus pencairan
 */
export function isMonthSettledByCutOff(
  year: number,
  month: number,
  cutOffDate?: string | Date | null
): boolean {
  if (!cutOffDate) return false;
  let cutOffYear: number;
  let cutOffMonth: number;

  if (typeof cutOffDate === 'string') {
    const parts = cutOffDate.slice(0, 10).split('-');
    if (parts.length >= 2) {
      cutOffYear = parseInt(parts[0], 10);
      cutOffMonth = parseInt(parts[1], 10);
      if (isNaN(cutOffYear) || isNaN(cutOffMonth)) return false;
    } else {
      const d = new Date(cutOffDate);
      if (isNaN(d.getTime())) return false;
      cutOffYear = d.getFullYear();
      cutOffMonth = d.getMonth() + 1;
    }
  } else {
    if (isNaN(cutOffDate.getTime())) return false;
    cutOffYear = cutOffDate.getFullYear();
    cutOffMonth = cutOffDate.getMonth() + 1;
  }

  const targetIndex = year * 12 + month;
  const cutOffIndex = cutOffYear * 12 + cutOffMonth;

  return targetIndex <= cutOffIndex;
}

/**
 * Helper untuk memeriksa apakah suatu bulan berada SEBELUM bulan pengesahan Saldo Awal Simpanan (cut-off).
 * Bulan sebelum cut-off dianggap sudah tercakup penuh di Saldo Awal dan tidak dicicil ulang.
 */
export function isMonthBeforeCutOff(
  year: number,
  month: number,
  cutOffDate?: string | Date | null
): boolean {
  if (!cutOffDate) return false;
  let cutOffYear = 0;
  let cutOffMonth = 0;

  if (typeof cutOffDate === 'string') {
    const match = cutOffDate.trim().match(/(\d{4})-(\d{1,2})/);
    if (match) {
      cutOffYear = parseInt(match[1], 10);
      cutOffMonth = parseInt(match[2], 10);
    } else {
      const d = new Date(cutOffDate);
      if (isNaN(d.getTime())) return false;
      cutOffYear = d.getFullYear();
      cutOffMonth = d.getMonth() + 1;
    }
  } else {
    if (isNaN(cutOffDate.getTime())) return false;
    cutOffYear = cutOffDate.getFullYear();
    cutOffMonth = cutOffDate.getMonth() + 1;
  }

  if (isNaN(cutOffYear) || isNaN(cutOffMonth) || cutOffMonth < 1 || cutOffMonth > 12) return false;

  const targetIndex = year * 12 + month;
  const cutOffIndex = cutOffYear * 12 + cutOffMonth;

  return targetIndex < cutOffIndex;
}

/**
 * Mengembalikan true jika mutasi merupakan transaksi yang dilindungi dan TIDAK BOLEH
 * dihapus/ditimpa oleh operasi centang/batal centang matriks bulanan
 * (Saldo Awal Cut-Off, migrasi lampau, penampung for_month NULL, periode pra-cut-off, maupun penarikan/pencairan).
 */
export function isProtectedSavingsTransaction(
  tx:
    | {
        transaction_type?: string | null;
        description?: string | null;
        for_year?: number | string | null;
        for_month?: number | string | null;
      }
    | null
    | undefined,
  cutoffDate?: string | Date | null
): boolean {
  if (!tx) return true;
  if (tx.transaction_type && tx.transaction_type !== 'deposit') return true;
  if (isOpeningOrMigrationDepositDescription(tx.description)) return true;

  const fy =
    tx.for_year !== null && tx.for_year !== undefined && tx.for_year !== ''
      ? Number(tx.for_year)
      : NaN;
  const fm =
    tx.for_month !== null && tx.for_month !== undefined && tx.for_month !== ''
      ? Number(tx.for_month)
      : NaN;

  if (!Number.isInteger(fy) || !Number.isInteger(fm) || fm < 1 || fm > 12) return true;
  if (cutoffDate && isMonthBeforeCutOff(fy, fm, cutoffDate)) return true;
  return false;
}

export const OFFICIAL_CUTOFF_DATE = '2026-03-01';

/**
 * Mengambil tanggal pengesahan saldo awal (initial_savings_effective_date) dari system_settings,
 * atau fallback dari deskripsi transaksi 'Saldo Awal Simpanan', atau default resmi 2026-03-01 (Maret 2026).
 */
export async function getInitialSavingsCutOffDate(transactions?: any[]): Promise<string | null> {
  try {
    const res = await apiFetch<{
      key?: string;
      value?: string | null;
      setting?: { value?: string | null } | null;
    }>('/api/system-settings?key=initial_savings_effective_date', { method: 'GET' });
    const settingVal = res?.value ?? res?.setting?.value ?? null;
    if (settingVal) {
      const valStr = String(settingVal).slice(0, 10);
      return valStr >= OFFICIAL_CUTOFF_DATE ? valStr : OFFICIAL_CUTOFF_DATE;
    }
  } catch {
    // Abaikan dan lanjut ke fallback transaksi
  }

  if (Array.isArray(transactions) && transactions.length > 0) {
    let latestDate = '';
    for (const tx of transactions) {
      const desc = String(tx?.description || '');
      if (desc.toLowerCase().includes('saldo awal simpanan')) {
        const match = desc.match(/(\d{4}-\d{2}-\d{2})/);
        if (match && (!latestDate || match[1] > latestDate)) {
          latestDate = match[1];
        }
      }
    }
    if (latestDate) {
      return latestDate >= OFFICIAL_CUTOFF_DATE ? latestDate : OFFICIAL_CUTOFF_DATE;
    }
  }

  return OFFICIAL_CUTOFF_DATE;
}

/**
 * Helper untuk mengambil cut-off date siklus pencairan lebaran terakhir yang COMPLETED
 */
export async function getLastCompletedLebaranCutOff(): Promise<string | null> {
  try {
    const cycle = await getLastCompletedLebaranCycle();
    return cycle?.cut_off_date || null;
  } catch (err) {
    console.warn('Gagal mengambil cut-off date lebaran terakhir:', err);
    return null;
  }
}

export { getLastCompletedLebaranCycle };

export interface TimelineMonthItem {
  year: number;
  month: number;
  label: string;
  key: string;
}

function parseYearMonthFromDate(dateVal?: string | Date | null): { year: number; month: number } | null {
  if (!dateVal) return null;
  if (typeof dateVal === 'string') {
    const match = dateVal.trim().match(/(\d{4})-(\d{1,2})/);
    if (match) {
      const y = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      if (!isNaN(y) && !isNaN(m) && m >= 1 && m <= 12) {
        return { year: y, month: m };
      }
    }
    const d = new Date(dateVal);
    if (!isNaN(d.getTime())) {
      return { year: d.getFullYear(), month: d.getMonth() + 1 };
    }
    return null;
  }
  if (dateVal instanceof Date && !isNaN(dateVal.getTime())) {
    return { year: dateVal.getFullYear(), month: dateVal.getMonth() + 1 };
  }
  return null;
}

/**
 * Menghasilkan timeline bulan matriks anggota mulai dari periode pengesahan saldo awal (cut-off)
 * hingga akhir tahun target, atau fallback ke tanggal bergabung anggota jika cut-off belum ditetapkan.
 * Tidak menghasilkan kolom bulan pra-cut-off.
 */
export function generateMemberTimeline(
  effectiveDateOrOptions?:
    | string
    | Date
    | null
    | {
        effectiveDate?: string | Date | null;
        cutOffDate?: string | Date | null;
        joinDate?: string | Date | null;
        startYear?: number;
        endYear?: number;
        order?: 'asc' | 'desc';
      },
  joinDateArg?: string | Date | null,
  endYearArg?: number,
  orderArg: 'asc' | 'desc' = 'asc'
): TimelineMonthItem[] {
  const opts =
    typeof effectiveDateOrOptions === 'object' &&
    effectiveDateOrOptions !== null &&
    !(effectiveDateOrOptions instanceof Date)
      ? effectiveDateOrOptions
      : null;

  const effectiveDate: string | Date | null | undefined = opts
    ? (opts.effectiveDate ?? opts.cutOffDate)
    : (effectiveDateOrOptions as string | Date | null | undefined);
  const joinDate = opts ? (joinDateArg ?? opts.joinDate) : joinDateArg;
  const order = opts ? (opts.order ?? orderArg) : orderArg;
  const fallbackStartYear = opts ? opts.startYear : undefined;
  const resolvedEndYearOpt = opts ? (endYearArg ?? opts.endYear) : endYearArg;

  const effectivePeriod = parseYearMonthFromDate(effectiveDate);
  const joinPeriod = parseYearMonthFromDate(joinDate);

  let startYear: number;
  let startMonth: number;

  if (effectivePeriod) {
    startYear = effectivePeriod.year;
    startMonth = effectivePeriod.month;
  } else if (joinPeriod) {
    startYear = joinPeriod.year;
    startMonth = joinPeriod.month;
  } else {
    startYear = fallbackStartYear ?? 2024;
    startMonth = 1;
  }

  const eYear = resolvedEndYearOpt ?? Math.max(2026, new Date().getFullYear(), startYear);

  const list: TimelineMonthItem[] = [];
  for (let y = startYear; y <= eYear; y++) {
    const firstMonth = y === startYear ? startMonth : 1;
    for (let m = firstMonth; m <= 12; m++) {
      list.push({
        year: y,
        month: m,
        label: `${MONTH_NAMES[m - 1]}-${String(y).slice(-2)}`,
        key: `${y}-${String(m).padStart(2, '0')}`
      });
    }
  }

  if (order === 'desc') {
    return list.sort((a, b) => {
      if (b.year !== a.year) return b.year - a.year;
      return b.month - a.month;
    });
  }
  return list;
}

/**
 * Menghasilkan daftar bulan dalam format grid (default terurut kronologis asc, atau desc).
 * Mendukung parameter opsional bulan mulai atau tanggal cut-off pengesahan saldo awal.
 */
export function generateMonthGrid(
  startYear: number,
  endYear: number,
  order: 'asc' | 'desc' = 'asc',
  effectiveDateOrStartMonth?: number | string | Date | null
): Array<{ year: number; month: number; label: string; key: string }> {
  if (typeof effectiveDateOrStartMonth === 'string' || effectiveDateOrStartMonth instanceof Date) {
    return generateMemberTimeline(effectiveDateOrStartMonth, null, endYear, order);
  }

  const startMonth =
    typeof effectiveDateOrStartMonth === 'number' &&
    effectiveDateOrStartMonth >= 1 &&
    effectiveDateOrStartMonth <= 12
      ? effectiveDateOrStartMonth
      : 1;

  const list: Array<{ year: number; month: number; label: string; key: string }> = [];
  for (let y = startYear; y <= endYear; y++) {
    const firstMonth = y === startYear ? startMonth : 1;
    for (let m = firstMonth; m <= 12; m++) {
      list.push({
        year: y,
        month: m,
        label: `${MONTH_NAMES[m - 1]}-${String(y).slice(-2)}`,
        key: `${y}-${String(m).padStart(2, '0')}`
      });
    }
  }
  if (order === 'desc') {
    return list.sort((a, b) => {
      if (b.year !== a.year) return b.year - a.year;
      return b.month - a.month;
    });
  }
  return list;
}

/**
 * Menghitung total nominal dari bulan-bulan yang tercentang.
 * Mendukung override nominal parsial riil melalui parameter opsional customAmounts.
 */
export function calculateTotalChecked(
  checkedKeys: Iterable<string>,
  depositTypeCode: string,
  rateTiers: SavingsRateTier[],
  customAmounts?: Map<string, number> | Record<string, number>,
  depositTypes?: DepositTypeRateRef[],
  memberId?: string,
  memberLebaranRates?: MemberLebaranRate[]
): number {
  let total = 0;
  for (const key of checkedKeys) {
    if (customAmounts) {
      const customAmt = customAmounts instanceof Map
        ? customAmounts.get(key)
        : customAmounts[key];
      if (typeof customAmt === 'number') {
        total += customAmt;
        continue;
      }
    }
    const [yStr, mStr] = key.split('-');
    const y = parseInt(yStr, 10);
    const m = parseInt(mStr, 10);
    if (!isNaN(y) && !isNaN(m)) {
      total += memberId
        ? resolveMemberSavingsRate(memberId, depositTypeCode, y, m, {
            globalTiers: rateTiers,
            depositTypes,
            memberLebaranRates
          })
        : getApplicableRate(depositTypeCode, y, m, rateTiers, depositTypes);
    }
  }
  return total;
}

/**
 * Algoritma FIFO komprehensif: Mengalokasikan target saldo ke bulan-bulan kronologis
 * berurutan sesuai tarif aktif bertingkat.
 * Jika terdapat sisa saldo pecahan (remainingBalance < applicableRate && remainingBalance > 0),
 * sisa saldo tersebut dimasukkan ke slot kalender bulan berikutnya dengan status parsial
 * sehingga total alokasi persis seimbang dengan saldo database (selisih = 0).
 */
export function calculateFifoAllocation(
  targetBalance: number,
  months: Array<{ year: number; month: number; key: string }>,
  depositTypeCode: string,
  rateTiers: SavingsRateTier[],
  joinDate?: string | Date | null,
  memberDepositId?: string,
  cutOffDate?: string | Date | null,
  initialSavingsCutOffDate?: string | Date | null,
  depositTypes?: DepositTypeRateRef[],
  memberId?: string,
  memberLebaranRates?: MemberLebaranRate[]
): FifoAllocationResult {
  if (targetBalance <= 0) {
    return {
      matchedKeys: [],
      allocatedTransactions: [],
      totalAllocated: 0,
      remainingBalance: 0
    };
  }

  const resolvePeriodRate = (yr: number, mo: number): number =>
    memberId
      ? resolveMemberSavingsRate(memberId, depositTypeCode, yr, mo, {
          globalTiers: rateTiers,
          depositTypes,
          memberLebaranRates
        })
      : getApplicableRate(depositTypeCode, yr, mo, rateTiers, depositTypes);

  let remaining = targetBalance;
  const matchedKeys: string[] = [];
  const allocatedTransactions: FifoAllocatedTransaction[] = [];

  // Urutkan bulan secara kronologis
  const sortedMonths = [...months].sort((a, b) => (a.year * 12 + a.month) - (b.year * 12 + b.month));

  let nextCandidateMonth: { year: number; month: number; key: string } | null = null;
  let lastProcessedMonth: { year: number; month: number } | null = null;

  for (let i = 0; i < sortedMonths.length; i++) {
    const m = sortedMonths[i];
    if (isMonthBeforeJoin(m.year, m.month, joinDate)) {
      continue;
    }
    // Abaikan bulan sebelum tanggal pengesahan Saldo Awal Simpanan (cut-off)
    if (isMonthBeforeCutOff(m.year, m.month, initialSavingsCutOffDate)) {
      continue;
    }
    // Abaikan bulan yang berada pada atau sebelum cut-off date jika tipe simpanan LEBARAN
    if (depositTypeCode === 'LEBARAN' && isMonthSettledByCutOff(m.year, m.month, cutOffDate)) {
      continue;
    }

    const rate = resolvePeriodRate(m.year, m.month);
    if (rate <= 0) continue;

    lastProcessedMonth = { year: m.year, month: m.month };

    if (remaining >= rate) {
      matchedKeys.push(m.key);
      allocatedTransactions.push({
        member_deposit_id: memberDepositId,
        transaction_type: 'deposit',
        amount: rate,
        for_month: m.month,
        for_year: m.year,
        description: `Setoran Matriks ${depositTypeCode} ${MONTH_NAMES[m.month - 1]} ${m.year}`,
        key: m.key,
        applicableRate: rate,
        isPartial: false
      });
      remaining -= rate;
    } else {
      // Saldo tidak mencukupi untuk bulan penuh ini, simpan slot bulan ini untuk alokasi sisa parsial
      nextCandidateMonth = m;
      break;
    }
  }

  let partialTransaction: FifoAllocatedTransaction | undefined;

  // Jika masih ada sisa saldo (remaining > 0), alokasikan ke bulan urutan berikutnya sebagai setoran parsial
  if (remaining > 0) {
    let nextYear: number;
    let nextMonth: number;
    let nextKey: string;

    if (nextCandidateMonth) {
      nextYear = nextCandidateMonth.year;
      nextMonth = nextCandidateMonth.month;
      nextKey = nextCandidateMonth.key;
    } else if (lastProcessedMonth) {
      nextYear = lastProcessedMonth.month === 12 ? lastProcessedMonth.year + 1 : lastProcessedMonth.year;
      nextMonth = lastProcessedMonth.month === 12 ? 1 : lastProcessedMonth.month + 1;
      nextKey = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
    } else {
      const firstValid = sortedMonths.find(m => {
        if (isMonthBeforeJoin(m.year, m.month, joinDate)) return false;
        if (isMonthBeforeCutOff(m.year, m.month, initialSavingsCutOffDate)) return false;
        if (depositTypeCode === 'LEBARAN' && isMonthSettledByCutOff(m.year, m.month, cutOffDate)) return false;
        return true;
      });
      if (firstValid) {
        nextYear = firstValid.year;
        nextMonth = firstValid.month;
        nextKey = firstValid.key;
      } else if (initialSavingsCutOffDate) {
        let icYear = new Date().getFullYear();
        let icMonth = new Date().getMonth() + 1;
        if (typeof initialSavingsCutOffDate === 'string') {
          const match = initialSavingsCutOffDate.trim().match(/(\d{4})-(\d{1,2})/);
          if (match) {
            icYear = parseInt(match[1], 10);
            icMonth = parseInt(match[2], 10);
          }
        } else if (!isNaN(initialSavingsCutOffDate.getTime())) {
          icYear = initialSavingsCutOffDate.getFullYear();
          icMonth = initialSavingsCutOffDate.getMonth() + 1;
        }
        nextYear = icYear;
        nextMonth = icMonth;
        nextKey = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
      } else if (depositTypeCode === 'LEBARAN' && cutOffDate) {
        let cYear = new Date().getFullYear();
        let cMonth = new Date().getMonth() + 1;
        if (typeof cutOffDate === 'string') {
          const parts = cutOffDate.slice(0, 10).split('-');
          if (parts.length >= 2) {
            cYear = parseInt(parts[0], 10);
            cMonth = parseInt(parts[1], 10);
          }
        } else {
          cYear = cutOffDate.getFullYear();
          cMonth = cutOffDate.getMonth() + 1;
        }
        nextYear = cMonth === 12 ? cYear + 1 : cYear;
        nextMonth = cMonth === 12 ? 1 : cMonth + 1;
        nextKey = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
      } else {
        const now = new Date();
        nextYear = now.getFullYear();
        nextMonth = now.getMonth() + 1;
        nextKey = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
      }
    }

    const applicableRate = resolvePeriodRate(nextYear, nextMonth);

    partialTransaction = {
      member_deposit_id: memberDepositId,
      transaction_type: 'deposit',
      amount: remaining,
      for_month: nextMonth,
      for_year: nextYear,
      description: 'Rekonsiliasi Otomatis (Setoran Parsial)',
      key: nextKey,
      applicableRate,
      isPartial: true
    };

    allocatedTransactions.push(partialTransaction);
    matchedKeys.push(nextKey);
    remaining = 0;
  }

  const totalAllocated = allocatedTransactions.reduce((acc, tx) => acc + tx.amount, 0);

  return {
    matchedKeys,
    allocatedTransactions,
    totalAllocated,
    remainingBalance: remaining,
    partialTransaction
  };
}

/**
 * Algoritma FIFO: Mulai dari bulan awal yang valid (setelah tanggal bergabung),
 * centang berurutan ke bulan-bulan berikutnya dengan nominal tarif aktif periode tersebut.
 * Secara default (includePartial=true), menyertakan bulan berikutnya jika terdapat sisa saldo parsial.
 */
export function matchAutomaticFifo(
  targetBalance: number,
  months: Array<{ year: number; month: number; key: string }>,
  depositTypeCode: string,
  rateTiers: SavingsRateTier[],
  joinDate?: string | Date | null,
  options?: {
    includePartial?: boolean;
    cutOffDate?: string | Date | null;
    initialSavingsCutOffDate?: string | Date | null;
    depositTypes?: DepositTypeRateRef[];
    memberId?: string;
    memberLebaranRates?: MemberLebaranRate[];
  }
): string[] {
  const includePartial = options?.includePartial ?? true;
  const res = calculateFifoAllocation(
    targetBalance,
    months,
    depositTypeCode,
    rateTiers,
    joinDate,
    undefined,
    options?.cutOffDate,
    options?.initialSavingsCutOffDate,
    options?.depositTypes,
    options?.memberId,
    options?.memberLebaranRates
  );
  if (!includePartial && res.partialTransaction) {
    return res.matchedKeys.filter(k => k !== res.partialTransaction?.key);
  }
  return res.matchedKeys;
}

/**
 * Mengidentifikasi tipe simpanan standar ('WAJIB', 'BELANJA', 'LEBARAN') dari objek deposit_types
 */
export function resolveDepositTypeCode(typeObj: any): 'WAJIB' | 'BELANJA' | 'LEBARAN' | null {
  if (!typeObj) return null;
  const actualObj = Array.isArray(typeObj) ? typeObj[0] : typeObj;
  const name = (actualObj?.name || '').toLowerCase();
  const code = (actualObj?.code || '').toUpperCase();

  if (code === 'WAJIB' || code === 'SW' || name.includes('wajib')) return 'WAJIB';
  if (code === 'BELANJA' || code === 'SB' || name.includes('belanja')) return 'BELANJA';
  if (code === 'LEBARAN' || code === 'SL' || name.includes('lebaran') || name.includes('hari raya')) return 'LEBARAN';
  return null;
}

/**
 * Melakukan rekonsiliasi FIFO otomatis saldo buku besar simpanan untuk satu anggota individual.
 * Digunakan untuk rekonsiliasi saldo simpanan anggota secara otomatis berbasis FIFO.
 */
export async function reconcileSingleMemberDeposit(
  memberId: string,
  depositTypeCode: string,
  options?: ReconcileSingleMemberOptions
): Promise<ReconcileSingleMemberResult> {
  const rawType = (depositTypeCode || 'ALL').trim();
  const isAll = !rawType || rawType === 'ALL' || rawType.toLowerCase().includes('semua');

  // Jika ALL / SEMUA, proses WAJIB, BELANJA, dan LEBARAN secara berurutan
  if (isAll) {
    const subTypes: Array<'WAJIB' | 'BELANJA' | 'LEBARAN'> = ['WAJIB', 'BELANJA', 'LEBARAN'];
    let totalInserted = 0;
    const allKeys: string[] = [];
    let lastMdId: string | undefined;

    for (const st of subTypes) {
      const res = await reconcileSingleMemberDeposit(memberId, st, options);
      totalInserted += res.insertedCount;
      allKeys.push(...res.matchedKeys);
      if (res.memberDepositId) lastMdId = res.memberDepositId;
    }

    return {
      success: true,
      memberDepositId: lastMdId,
      matchedKeys: allKeys,
      insertedCount: totalInserted
    };
  }

  const resolved = resolveDepositTypeCode(rawType);
  const targetType = (resolved || rawType.toUpperCase()) as 'WAJIB' | 'BELANJA' | 'LEBARAN';

  // Dapatkan cut-off date simpanan lebaran jika memproses LEBARAN
  let effectiveLebaranCutOff = options?.lastLebaranCutOffDate;
  if (targetType === 'LEBARAN' && effectiveLebaranCutOff === undefined) {
    try {
      const cycle = await getLastCompletedLebaranCycle();
      if (cycle && cycle.cut_off_date) {
        effectiveLebaranCutOff = cycle.cut_off_date;
      } else {
        effectiveLebaranCutOff = null;
      }
    } catch (err) {
      console.warn('Gagal memuat getLastCompletedLebaranCycle di reconcileSingleMemberDeposit:', err);
      effectiveLebaranCutOff = null;
    }
  }

  // 1. Ambil master rate tiers jika tidak disediakan
  let rateTiers = options?.rateTiers;
  if (!rateTiers || rateTiers.length === 0) {
    try {
      rateTiers = await getRateTiers(undefined, false);
    } catch (err) {
      console.warn('Gagal memuat rate tiers via getRateTiers:', err);
    }

    if (!rateTiers || rateTiers.length === 0) {
      try {
        const ratesResp = await apiFetch<{ tiers?: SavingsRateTier[] }>(
          '/api/deposits/rates?scope=tiers',
          { method: 'GET' }
        );
        if (Array.isArray(ratesResp?.tiers) && ratesResp.tiers.length > 0) {
          rateTiers = ratesResp.tiers;
        }
      } catch (err) {
        console.warn('Gagal query /api/deposits/rates:', err);
      }
    }

    if (!rateTiers) {
      rateTiers = [];
    }
  }

  let memberLebaranRates = options?.memberLebaranRates;
  if (!memberLebaranRates && targetType === 'LEBARAN' && memberId) {
    try {
      memberLebaranRates = await getMemberLebaranRates(memberId, false);
    } catch {
      memberLebaranRates = [];
    }
  }

  // 2 & 4. Ambil master deposit_types & member_deposits + deposit_transactions dari D1 bila belum disediakan
  let dtList = options?.depTypes;
  let mDeposits: any[] = options?.memberDeposits || [];
  if (!dtList || dtList.length === 0 || !mDeposits || mDeposits.length === 0) {
    try {
      const depResp = await apiFetch<{
        types?: any[];
        accounts?: any[];
        transactions?: any[];
      }>(`/api/deposits?view=all&member_id=${encodeURIComponent(memberId)}`, { method: 'GET' });

      if (!dtList || dtList.length === 0) {
        dtList = Array.isArray(depResp?.types) ? depResp.types : [];
      }
      if (!mDeposits || mDeposits.length === 0) {
        const accounts = Array.isArray(depResp?.accounts) ? depResp.accounts : [];
        const transactions = Array.isArray(depResp?.transactions) ? depResp.transactions : [];
        mDeposits = accounts.map((acc: any) => ({
          ...acc,
          deposit_transactions: Array.isArray(acc.deposit_transactions)
            ? acc.deposit_transactions
            : transactions.filter((t: any) => t.member_deposit_id === acc.id),
        }));
      }
    } catch (err) {
      console.warn(`Gagal memuat /api/deposits untuk memberId ${memberId}:`, err);
      dtList = dtList || [];
      mDeposits = mDeposits || [];
    }
  }

  const findDtId = (keywords: string[], fallbackId: string) => {
    const match = (dtList || []).find((dt: any) => {
      const c = (dt.code || '').toUpperCase();
      const n = (dt.name || '').toLowerCase();
      return keywords.some(k => c === k.toUpperCase() || n.includes(k.toLowerCase()));
    });
    return match?.id || fallbackId;
  };

  let targetDepTypeId: string | undefined;
  if (targetType === 'WAJIB') {
    targetDepTypeId = findDtId(['WAJIB', 'SW'], 'dt-wajib');
  } else if (targetType === 'BELANJA') {
    targetDepTypeId = findDtId(['BELANJA', 'SB'], 'dt-belanja');
  } else if (targetType === 'LEBARAN') {
    targetDepTypeId = findDtId(['LEBARAN', 'SL', 'HARI RAYA'], 'dt-lebaran');
  }

  // 3. Ambil join date jika belum disediakan
  let effectiveJoin = options?.joinDate;
  if (!effectiveJoin && memberId) {
    try {
      const memResp = await apiFetch<{ members?: any[] }>('/api/members', { method: 'GET' });
      const memberRecord = (memResp?.members || []).find((m: any) => m?.id === memberId);
      if (memberRecord) {
        effectiveJoin = memberRecord.tgl_awal_anggota || memberRecord.created_at;
      }
    } catch (err) {
      console.warn('Gagal query join date anggota:', err);
    }
  }

  let md = mDeposits.find((d: any) => {
    if (d.member_id && d.member_id !== memberId) return false;
    if (targetDepTypeId && d.deposit_type_id === targetDepTypeId) return true;
    const resolvedCode = resolveDepositTypeCode(d.deposit_types);
    return resolvedCode === targetType;
  });

  // Jika rekening belum ada namun ada targetBalance eksplisit, siapkan placeholder agar /api/deposits/import auto-provision
  if (!md && targetDepTypeId && (options?.targetBalance ?? 0) > 0) {
    md = {
      id: '',
      member_id: memberId,
      deposit_type_id: targetDepTypeId,
      deposit_types: { id: targetDepTypeId, code: targetType },
      deposit_transactions: [],
    };
  }

  if (!md) {
    return { success: true, matchedKeys: [], insertedCount: 0 };
  }

  const txs: any[] = Array.isArray(md.deposit_transactions) ? md.deposit_transactions : [];
  const mdMonthlySummary = parseMonthlySummary(md.monthly_summary ?? md.monthly_summary_json);
  const mdYearlySummary = parseYearlySummary(md.yearly_summary ?? md.yearly_summary_json);
  const hasEngine2Summary =
    Object.keys(mdMonthlySummary).length > 0 ||
    Object.keys(mdYearlySummary).length > 0 ||
    Number(md.total_in_all_time || 0) > 0 ||
    Number(md.total_out_all_time || 0) > 0;

  // Resolve Tanggal Pengesahan Saldo Awal (Cut-Off) jika ada
  let effectiveInitialCutOff: string | Date | null = options?.initialSavingsCutOffDate ?? null;
  if (!effectiveInitialCutOff) {
    effectiveInitialCutOff = await getInitialSavingsCutOffDate(txs);
  }

  // Jika effectiveLebaranCutOff belum terisi, coba deteksi dari transaksi penarikan massal yang ada di txs
  if (targetType === 'LEBARAN' && !effectiveLebaranCutOff) {
    const massWithdrawalTx = txs.find((t: any) => {
      const desc = (t.description || '').toLowerCase();
      const notes = (t.notes || '').toLowerCase();
      return (
        t.transaction_type === 'withdrawal' &&
        (desc.includes('pencairan') ||
          desc.includes('lebaran') ||
          desc.includes('thr') ||
          notes.includes('pencairan') ||
          notes.includes('lebaran'))
      );
    });
    if (massWithdrawalTx) {
      effectiveLebaranCutOff = massWithdrawalTx.transaction_date || massWithdrawalTx.created_at || null;
    }
  }

  // 5. Tentukan saldo yang akan direkonsiliasi:
  // Jika mode Cut-Off Saldo Awal aktif, HANYA hitung mutasi setoran baru pasca cut-off (Saldo Awal tetap utuh).
  let targetBalance = options?.targetBalance ?? 0;
  if (effectiveInitialCutOff && (!options?.targetBalance || options?.isPostCutOffTarget === false)) {
    let postCutOffNet = 0;
    if (txs.length === 0 && hasEngine2Summary) {
      for (const [pKey, bucket] of Object.entries(mdMonthlySummary)) {
        const pMatch = pKey.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
        if (!pMatch) continue;
        const py = Number(pMatch[1]);
        const pm = Number(pMatch[2]);
        if (isMonthBeforeCutOff(py, pm, effectiveInitialCutOff)) continue;
        if (bucket.refs?.some((r) => r.toUpperCase().startsWith('SALDO-AWAL'))) continue;
        postCutOffNet += Math.max(0, Number(bucket.in || 0)) - Math.max(0, Number(bucket.out || 0));
      }
    } else {
      for (const t of txs) {
        const desc = (t.description || '').toLowerCase();
        const isOpeningOrBulk =
          desc.includes('saldo awal') ||
          desc.includes('migra') ||
          desc.includes('historical') ||
          desc.includes('one-time') ||
          desc.includes('belum teralokasi');
        const hasExplicitMonth = t.for_month !== null && t.for_month !== undefined && !isNaN(Number(t.for_month));

        if (t.transaction_type === 'deposit') {
          if (isOpeningOrBulk || !hasExplicitMonth) continue;
          if (t.for_year && t.for_month && isMonthBeforeCutOff(Number(t.for_year), Number(t.for_month), effectiveInitialCutOff)) {
            continue;
          }
          postCutOffNet += Number(t.amount || 0);
        } else if (t.transaction_type === 'withdrawal') {
          if (t.for_year && t.for_month && isMonthBeforeCutOff(Number(t.for_year), Number(t.for_month), effectiveInitialCutOff)) {
            continue;
          }
          if (!t.for_month && t.transaction_date && String(t.transaction_date).slice(0, 10) < String(effectiveInitialCutOff).slice(0, 10)) {
            continue;
          }
          postCutOffNet -= Number(t.amount || 0);
        }
      }
    }
    targetBalance = Math.max(0, postCutOffNet);
  } else if (!targetBalance || targetBalance <= 0) {
    if (txs.length === 0 && hasEngine2Summary) {
      targetBalance = Math.max(0, Number(md.balance ?? 0));
    } else if (targetType === 'LEBARAN') {
      let runningBalance = 0;
      for (const t of txs) {
        const amt = Number(t.amount || 0);
        if (t.transaction_type === 'withdrawal') {
          runningBalance -= amt;
        } else {
          runningBalance += amt;
        }
      }
      targetBalance = Math.max(0, runningBalance);
    } else {
      const migrationTx = txs.find((t: any) => {
        const d = (t.description || '').toLowerCase();
        return (
          d.includes('migra') ||
          d.includes('saldo awal') ||
          d.includes('historical') ||
          d.includes('one-time') ||
          d.includes('belum teralokasi')
        );
      });

      if (migrationTx) {
        let totalWithdrawals = 0;
        for (const t of txs) {
          if (t.transaction_type === 'withdrawal') {
            totalWithdrawals += Number(t.amount || 0);
          }
        }
        targetBalance = Math.max(0, Number(migrationTx.amount || 0) - totalWithdrawals);
      } else {
        let net = 0;
        for (const t of txs) {
          const amt = Number(t.amount || 0);
          if (t.transaction_type === 'withdrawal') net -= amt;
          else net += amt;
        }
        targetBalance = Math.max(0, net);
      }
    }
  }

  if (targetBalance <= 0) {
    if (targetType === 'LEBARAN') {
      const unsettledRoutineTxIds = txs
        .filter((t: any) => {
          if (t.transaction_type !== 'deposit') return false;
          if (effectiveLebaranCutOff) {
            if (t.for_year && t.for_month && isMonthSettledByCutOff(t.for_year, t.for_month, effectiveLebaranCutOff)) {
              return false;
            }
            if (t.transaction_date && new Date(t.transaction_date) <= new Date(effectiveLebaranCutOff)) {
              return false;
            }
            if (t.created_at && new Date(t.created_at) <= new Date(effectiveLebaranCutOff)) {
              return false;
            }
          }
          const desc = (t.description || '').toLowerCase();
          return desc.includes('setoran matriks') || desc.includes('rekonsiliasi otomatis');
        })
        .map((t: any) => t.id)
        .filter(Boolean);

      if (unsettledRoutineTxIds.length > 0) {
        try {
          await apiFetch('/api/deposits/transactions', {
            method: 'DELETE',
            body: JSON.stringify({
              ids: unsettledRoutineTxIds,
              notes: 'Cancel pembayaran mutasi LEBARAN belum settled',
            }),
          });
          await invalidateMasterCache('member_deposits');
        } catch (e) {
          console.warn('Gagal membersihkan mutasi LEBARAN unsettled:', e);
        }
      }
    }
    return {
      success: true,
      ...(md.id ? { memberDepositId: md.id } : {}),
      matchedKeys: [],
      insertedCount: 0,
    };
  }

  // 6. Grid rentang tahun / timeline bulan mulai dari periode pengesahan saldo awal (cut-off) ke depan
  let sYear = options?.startYear ?? 2024;
  if (!options?.startYear && effectiveJoin) {
    const d = new Date(effectiveJoin);
    if (!isNaN(d.getTime())) {
      sYear = Math.min(2024, d.getFullYear());
    }
  }
  const currentYear = new Date().getFullYear();
  const eYear = options?.endYear ?? Math.max(2026, currentYear);
  const monthGrid = effectiveInitialCutOff
    ? generateMemberTimeline(effectiveInitialCutOff, effectiveJoin, eYear)
    : generateMonthGrid(sYear, eYear);
  if (effectiveInitialCutOff && monthGrid.length > 0) {
    sYear = monthGrid[0].year;
  }

  // 7. Hitung bulan yang tercentang menggunakan algoritma FIFO (termasuk alokasi sisa saldo parsial)
  const fifoResult = calculateFifoAllocation(
    targetBalance,
    monthGrid,
    targetType,
    rateTiers,
    effectiveJoin,
    md.id || undefined,
    targetType === 'LEBARAN' ? effectiveLebaranCutOff : undefined,
    effectiveInitialCutOff,
    dtList,
    memberId,
    memberLebaranRates
  );
  const matchedKeys = fifoResult.matchedKeys;

  // 8. Kumpulkan ID transaksi rutin bulanan lama yang boleh dihapus (lindungi mutasi migrasi riil & Saldo Awal & Lebaran settled)
  const idsToDelete = new Set<string>();
  for (const t of txs) {
    if (!t?.id) continue;
    if (t.transaction_type !== 'deposit') continue;
    const desc = (t.description || '').toLowerCase();

    if (effectiveInitialCutOff && t.for_year && t.for_month && isMonthBeforeCutOff(t.for_year, t.for_month, effectiveInitialCutOff)) {
      continue;
    }

    if (targetType === 'LEBARAN' && effectiveLebaranCutOff) {
      if (t.for_year && t.for_month && isMonthSettledByCutOff(t.for_year, t.for_month, effectiveLebaranCutOff)) {
        continue;
      }
      if (t.transaction_date && new Date(t.transaction_date) <= new Date(effectiveLebaranCutOff)) {
        continue;
      }
      if (t.created_at && new Date(t.created_at) <= new Date(effectiveLebaranCutOff)) {
        continue;
      }
    }

    const isOpeningOrBulk =
      desc.includes('migra') ||
      desc.includes('saldo awal') ||
      desc.includes('historical') ||
      desc.includes('one-time') ||
      desc.includes('belum teralokasi');

    if (!isOpeningOrBulk) {
      const y = Number(t.for_year);
      if ((y >= sYear && y <= eYear) || desc.includes('setoran matriks') || desc.includes('rekonsiliasi otomatis')) {
        idsToDelete.add(String(t.id));
      }
    } else if (!effectiveInitialCutOff && matchedKeys.length > 0 && (targetType !== 'LEBARAN' || !effectiveLebaranCutOff)) {
      const isUnallocatedOrMatrixPurge =
        t.for_month === null ||
        t.for_month === undefined ||
        desc.includes('saldo awal migrasi sistem') ||
        desc.includes('belum teralokasi') ||
        desc.includes('matriks') ||
        desc.includes('rekonsiliasi') ||
        (desc.includes('migrasi') && t.description !== 'Migrasi Saldo Awal (As-Is)');
      if (isUnallocatedOrMatrixPurge) {
        idsToDelete.add(String(t.id));
      }
    }
  }

  // 10. Simpan transaksi baru & hapus mutasi lama secara atomik via /api/deposits/import (matrix_overwrite)
  const pendingAllocations = hasEngine2Summary
    ? fifoResult.allocatedTransactions.filter((item) => {
        const periodKey = `${item.for_year}-${String(item.for_month).padStart(2, '0')}`;
        const existingBucket = mdMonthlySummary[periodKey];
        return !(existingBucket?.paid === true && Number(existingBucket.in || 0) >= item.amount);
      })
    : fifoResult.allocatedTransactions;

  const txsToInsert = pendingAllocations.map(item => ({
    member_id: memberId,
    ...(md.id ? { member_deposit_id: md.id } : {}),
    deposit_type_id: targetDepTypeId || md.deposit_type_id,
    deposit_type_code: targetType,
    amount: item.amount,
    for_month: item.for_month,
    for_year: item.for_year,
    period_month: item.for_month,
    period_year: item.for_year,
    transaction_date: getEffectivePeriodDateIso(item.for_year, item.for_month),
    description: item.description,
  }));

  if (idsToDelete.size > 0 || txsToInsert.length > 0) {
    await apiFetch('/api/deposits/import', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'matrix_overwrite',
        member_id: memberId,
        deposit_type_id: targetDepTypeId || md.deposit_type_id,
        deposit_type_code: targetType,
        delete_tx_ids: Array.from(idsToDelete),
        record_cash_flow: false,
        rows: txsToInsert,
      }),
    });
    await invalidateMasterCache('member_deposits');
  }

  let resolvedDepositId = md.id;
  if (!resolvedDepositId && txsToInsert.length > 0) {
    try {
      const accResp = await apiFetch<{ accounts?: any[] }>(
        `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}`,
        { method: 'GET' }
      );
      const created = (accResp?.accounts || []).find(
        (acc: any) => acc?.deposit_type_id === (targetDepTypeId || md.deposit_type_id)
      );
      if (created?.id) {
        resolvedDepositId = created.id;
      }
    } catch {
      // ignore optional account ID lookup
    }
  }

  return {
    success: true,
    ...(resolvedDepositId ? { memberDepositId: resolvedDepositId } : {}),
    matchedKeys,
    insertedCount: txsToInsert.length,
    allocatedTransactions: fifoResult.allocatedTransactions,
    totalAllocated: fifoResult.totalAllocated
  };
}

export const reconcileMemberSavingsDeposit = reconcileSingleMemberDeposit;
export const autoReconcileMember = reconcileSingleMemberDeposit;
export const autoReconcileSavingsLedger = reconcileSingleMemberDeposit;

/**
 * Menjalankan centang lunas massal seluruh anggota aktif dari tanggal awal bergabung
 * masing-masing hingga bulan berjalan saat ini secara aman, bertahap, dan terlindungi dari rate limit.
 */
export async function bulkCheckAllUpToCurrentMonth(
  selectedType: string = 'ALL',
  onProgress?: (progress: BulkCheckProgress) => void
): Promise<{ totalSuccess: number; totalFailed: number }> {
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth() + 1; // 1 - 12

  // 1. Ambil seluruh anggota aktif dari /api/members
  let membersData: any[] = [];
  try {
    const membersResp = await apiFetch<{ members?: any[] }>('/api/members?status=ACTIVE', {
      method: 'GET',
    });
    membersData = Array.isArray(membersResp?.members) ? membersResp.members : [];
  } catch (membersError: any) {
    throw new Error(`Gagal memuat data anggota: ${membersError?.message || membersError}`);
  }

  const activeMembers = (membersData || []).filter((m: any) => {
    const st = (m.status || 'aktif').toLowerCase();
    const mst = (m.membership_status || 'ACTIVE').toUpperCase();
    return st === 'aktif' && mst === 'ACTIVE';
  });

  if (activeMembers.length === 0) {
    return { totalSuccess: 0, totalFailed: 0 };
  }

  // 2. Tentukan tipe simpanan yang dipilih
  const rawType = (selectedType || 'ALL').trim();
  const isAll = !rawType || rawType === 'ALL' || rawType.toLowerCase().includes('semua');
  let typesToProcess: Array<'WAJIB' | 'BELANJA' | 'LEBARAN'> = [];
  if (isAll) {
    typesToProcess = ['WAJIB', 'BELANJA', 'LEBARAN'];
  } else {
    const resolved = resolveDepositTypeCode(rawType);
    if (resolved) {
      typesToProcess = [resolved];
    } else {
      const codeUpper = rawType.toUpperCase();
      if (codeUpper === 'SW' || codeUpper === 'WAJIB') typesToProcess = ['WAJIB'];
      else if (codeUpper === 'SB' || codeUpper === 'BELANJA') typesToProcess = ['BELANJA'];
      else if (codeUpper === 'SL' || codeUpper === 'LEBARAN') typesToProcess = ['LEBARAN'];
      else typesToProcess = [codeUpper as any];
    }
  }

  // 3. Ambil data rekening simpanan Engine 2 & jenis simpanan (fallback ke /api/deposits?view=all jika perlu)
  let depTypes: any[] = [];
  let allAccounts: any[] = [];
  let allTransactions: any[] = [];
  try {
    const [syncedTypes, syncedAccounts] = await Promise.all([
      getDepositTypes().catch(() => [] as any[]),
      getSyncedMemberDeposits().catch(() => [] as any[]),
    ]);
    depTypes = Array.isArray(syncedTypes) ? syncedTypes : [];
    allAccounts = Array.isArray(syncedAccounts) ? syncedAccounts : [];

    const hasE2 = allAccounts.some(
      (a: any) =>
        Object.keys(parseMonthlySummary(a?.monthly_summary ?? a?.monthly_summary_json)).length > 0 ||
        Number(a?.total_in_all_time || 0) > 0
    );

    if (depTypes.length === 0 || allAccounts.length === 0 || !hasE2) {
      const depositsResp = await apiFetch<{
        types?: any[];
        accounts?: any[];
        transactions?: any[];
      }>('/api/deposits?view=all', { method: 'GET' });
      if (depTypes.length === 0 && Array.isArray(depositsResp?.types)) {
        depTypes = depositsResp.types;
      }
      const respAccounts = Array.isArray(depositsResp?.accounts) ? depositsResp.accounts : [];
      if (allAccounts.length === 0) {
        allAccounts = respAccounts;
      } else if (!hasE2 && respAccounts.length > 0) {
        allAccounts = respAccounts;
      }
      allTransactions = Array.isArray(depositsResp?.transactions) ? depositsResp.transactions : [];
    }
  } catch (err) {
    console.warn('Gagal memuat data simpanan di bulkCheckAllUpToCurrentMonth:', err);
  }

  const accountByMemberType = new Map<string, any>();
  for (const acc of allAccounts) {
    if (acc?.member_id && acc?.deposit_type_id) {
      accountByMemberType.set(`${acc.member_id}::${acc.deposit_type_id}`, acc);
    }
  }

  const txsByAccountId = new Map<string, any[]>();
  for (const tx of allTransactions) {
    if (!tx?.member_deposit_id) continue;
    const list = txsByAccountId.get(tx.member_deposit_id) || [];
    list.push(tx);
    txsByAccountId.set(tx.member_deposit_id, list);
  }

  let rateTiers: SavingsRateTier[] = [];
  try {
    rateTiers = await getRateTiers(undefined, false);
  } catch (err) {
    console.warn('Gagal memuat rate tiers via getRateTiers:', err);
  }

  if (!rateTiers || rateTiers.length === 0) {
    try {
      const ratesResp = await apiFetch<{ tiers?: SavingsRateTier[] }>(
        '/api/deposits/rates?scope=tiers',
        { method: 'GET' }
      );
      if (Array.isArray(ratesResp?.tiers) && ratesResp.tiers.length > 0) {
        rateTiers = ratesResp.tiers;
      }
    } catch (err) {
      console.warn('Gagal query /api/deposits/rates:', err);
    }
  }

  if (!rateTiers) {
    rateTiers = [];
  }

  // Ambil tanggal pengesahan Saldo Awal Simpanan (Cut-Off) sekali saja di awal
  const initialSavingsCutOffDate = await getInitialSavingsCutOffDate(allTransactions);

  // Ambil siklus pencairan lebaran terakhir yang selesai sekali saja di awal untuk cache efisien
  let lastLebaranCutOffDate: string | null = null;
  let memberLebaranRates: MemberLebaranRate[] = [];
  if (typesToProcess.includes('LEBARAN')) {
    try {
      const [lastCycle, personalRates] = await Promise.all([
        getLastCompletedLebaranCycle(),
        getMemberLebaranRates(undefined, false).catch(() => [] as MemberLebaranRate[]),
      ]);
      if (lastCycle && lastCycle.cut_off_date) {
        lastLebaranCutOffDate = lastCycle.cut_off_date;
      }
      memberLebaranRates = personalRates;
    } catch (err) {
      console.warn('Gagal memuat siklus lebaran terakhir di bulkCheckAllUpToCurrentMonth:', err);
    }
  }

  let totalSuccess = 0;
  let totalFailed = 0;
  const BATCH_MEMBER_SIZE = 25;

  // 4. Iterasi bertahap per anggota
  for (let m = 0; m < activeMembers.length; m++) {
    const member = activeMembers[m];
    if (onProgress) {
      onProgress({
        current: m + 1,
        total: activeMembers.length,
        currentMemberName: member.nama || member.nrp || 'Anggota',
      });
    }

    try {
      const parsedJoin = new Date(member.tgl_awal_anggota || member.created_at || '2022-01-01');
      const joinDate = isNaN(parsedJoin.getTime()) ? new Date('2022-01-01') : parsedJoin;
      const joinYear = joinDate.getFullYear();
      const joinMonth = joinDate.getMonth() + 1;

      let memberSuccessCount = 0;

      for (const typeCode of typesToProcess) {
        try {
          const dType = depTypes.find((t: any) => {
            const resolved = resolveDepositTypeCode(t);
            return resolved === typeCode || (t.code && t.code.toUpperCase() === typeCode);
          });
          if (!dType) continue;

          const existingAccount = accountByMemberType.get(`${member.id}::${dType.id}`);
          const memberDepositId = existingAccount?.id || '';
          const existingTxs = memberDepositId ? (txsByAccountId.get(memberDepositId) || []) : [];
          const existingMonthlySummary = parseMonthlySummary(
            existingAccount?.monthly_summary ?? existingAccount?.monthly_summary_json
          );
          const isPeriodPaidInEngine2 = (y: number, m: number): boolean => {
            const pKey = `${y}-${String(m).padStart(2, '0')}`;
            return Boolean(existingMonthlySummary[pKey]?.paid);
          };

          // Tentukan transaksi lama yang boleh dibersihkan (lindungi histori LEBARAN, withdrawal, periode sudah paid di Engine 2 & Saldo Awal pra-cut-off)
          const deleteTxIds: string[] = [];
          if (initialSavingsCutOffDate) {
            for (const t of existingTxs) {
              if (!t?.id) continue;
              if (isProtectedSavingsTransaction(t, initialSavingsCutOffDate)) {
                continue;
              }
              if (
                t.for_year &&
                t.for_month &&
                isPeriodPaidInEngine2(Number(t.for_year), Number(t.for_month))
              ) {
                continue;
              }
              if (
                typeCode === 'LEBARAN' &&
                lastLebaranCutOffDate &&
                t.for_year &&
                isMonthSettledByCutOff(Number(t.for_year), Number(t.for_month), lastLebaranCutOffDate)
              ) {
                continue;
              }
              deleteTxIds.push(String(t.id));
            }
          } else if (typeCode !== 'LEBARAN' || !lastLebaranCutOffDate) {
            for (const t of existingTxs) {
              if (!t?.id) continue;
              if (['withdrawal', 'pos_spend'].includes(String(t.transaction_type || '').toLowerCase())) continue;
              if (isOpeningOrMigrationDepositDescription(t.description)) continue;
              if (
                t.for_year &&
                t.for_month &&
                isPeriodPaidInEngine2(Number(t.for_year), Number(t.for_month))
              ) {
                continue;
              }
              deleteTxIds.push(String(t.id));
            }
          }

          // Susun mutasi baru dari bulan bergabung (atau pasca cut-off) sampai bulan berjalan saat ini
          const txsToInsert: any[] = [];
          for (let y = joinYear; y <= currentYear; y++) {
            const startM = (y === joinYear) ? joinMonth : 1;
            const endM = (y === currentYear) ? currentMonth : 12;

            for (let mon = startM; mon <= endM; mon++) {
              // Abaikan bulan yang sudah berstatus paid: true di Engine 2 monthly_summary_json
              if (isPeriodPaidInEngine2(y, mon)) {
                continue;
              }
              // Abaikan bulan sebelum tanggal pengesahan Saldo Awal (cut-off)
              if (isMonthBeforeCutOff(y, mon, initialSavingsCutOffDate)) {
                continue;
              }
              // Abaikan bulan yang berada pada atau sebelum cut-off date jika tipe simpanan LEBARAN
              if (typeCode === 'LEBARAN' && isMonthSettledByCutOff(y, mon, lastLebaranCutOffDate)) {
                continue;
              }

              const rateAmount =
                resolveMemberSavingsRate(member.id, typeCode, y, mon, {
                  globalTiers: rateTiers,
                  depositTypes: depTypes,
                  memberLebaranRates
                }) || 200000;

              txsToInsert.push({
                member_id: member.id,
                nrp: member.nrp,
                ...(memberDepositId ? { member_deposit_id: memberDepositId } : {}),
                deposit_type_id: dType.id,
                deposit_type_code: typeCode,
                transaction_type: 'deposit',
                amount: rateAmount,
                for_month: mon,
                for_year: y,
                period_month: mon,
                period_year: y,
                transaction_date: getEffectivePeriodDateIso(y, mon),
                description: `Centang Setoran Rutin Matriks (${typeCode})`
              });
            }
          }

          if (deleteTxIds.length > 0 || txsToInsert.length > 0) {
            await apiFetch('/api/deposits/import', {
              method: 'POST',
              body: JSON.stringify({
                mode: 'matrix_overwrite',
                member_id: member.id,
                deposit_type_id: dType.id,
                deposit_type_code: typeCode,
                delete_tx_ids: deleteTxIds,
                record_cash_flow: true,
                category: 'Setoran Simpanan',
                rows: txsToInsert,
              }),
            });
          }

          memberSuccessCount++;
        } catch (typeErr) {
          console.error(`Gagal memproses ${typeCode} untuk anggota ${member.nama}:`, typeErr);
        }
      }

      if (memberSuccessCount > 0) {
        totalSuccess++;
      } else {
        totalFailed++;
      }
    } catch (err) {
      console.error(`Gagal centang massal untuk anggota ${member.nama}:`, err);
      totalFailed++;
    }

    // Throttle jeda antar anggota agar browser responsif
    if ((m + 1) % BATCH_MEMBER_SIZE === 0) {
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }

  if (totalSuccess > 0) {
    await invalidateMasterCache('member_deposits');
  }

  return { totalSuccess, totalFailed };
}

async function deleteCashFlowByReferenceIds(txIds: string[]): Promise<void> {
  const uniqueIds = Array.from(new Set((txIds || []).map((id) => String(id || '')).filter(Boolean)));
  if (uniqueIds.length === 0) return;

  try {
    const cfResp = await apiFetch<{ transactions?: Array<{ id?: string; reference_id?: string | null }> }>(
      '/api/cash-flow',
      { method: 'GET' }
    );
    const matchingCfIds = (cfResp?.transactions || [])
      .filter((cf) => cf?.id && cf?.reference_id && uniqueIds.includes(String(cf.reference_id)))
      .map((cf) => String(cf.id));

    for (const cfId of matchingCfIds) {
      await apiFetch(`/api/cash-flow/${encodeURIComponent(cfId)}`, { method: 'DELETE' });
    }
  } catch (err) {
    console.warn('Catatan: Gagal menghapus entri cash_flow terkait setoran matriks:', err);
  }
}

export const deleteMatrixDepositCashFlowByTxIds = deleteCashFlowByReferenceIds;

async function resolveDepositContextForCashFlow(
  memberDepositId: string,
  hints?: {
    memberNrp?: string;
    memberName?: string;
    depositTypeName?: string;
  }
): Promise<{
  memberNrp: string | null;
  memberName: string | null;
  depositTypeName: string | null;
}> {
  let memberNrp: string | null = hints?.memberNrp?.trim() || null;
  let memberName: string | null = hints?.memberName?.trim() || null;
  let depositTypeName: string | null = hints?.depositTypeName?.trim() || null;

  if ((memberNrp && memberName && depositTypeName) || !memberDepositId) {
    return { memberNrp, memberName, depositTypeName };
  }

  try {
    const depResp = await apiFetch<{ accounts?: any[] }>('/api/deposits?view=accounts', {
      method: 'GET',
    });
    const md = (depResp?.accounts || []).find((a: any) => a?.id === memberDepositId);
    if (md) {
      if (!memberNrp && md.anggota?.nrp) memberNrp = String(md.anggota.nrp);
      if (!memberName && md.anggota?.nama) memberName = String(md.anggota.nama);
      if (!depositTypeName && md.deposit_types?.name) {
        depositTypeName = String(md.deposit_types.name);
      }
    }
  } catch {
    // Non-blocking context lookup
  }

  return { memberNrp, memberName, depositTypeName };
}

async function resolveCurrentAdminInfo(): Promise<{ id: string | null; name: string }> {
  let userId: string | null = null;
  let adminName = 'Pengelola';
  try {
    const meResp = await apiFetch<{ user?: { id?: string; full_name?: string; email?: string } }>(
      '/api/auth/me',
      { method: 'GET' }
    );
    if (meResp?.user) {
      userId = meResp.user.id || null;
      adminName = meResp.user.full_name || meResp.user.email || 'Pengelola';
    }
  } catch {
    // fallback to default name
  }

  return { id: userId, name: adminName };
}

async function insertMatrixCancellationCashFlowRow(params: {
  txId?: string | null;
  amount: number;
  month: number;
  year: number;
  cancelReason: string;
  adminName?: string | null;
  createdAt?: string | null;
  memberNrp?: string | null;
  memberName?: string | null;
  depositTypeName?: string | null;
}): Promise<void> {
  const roundedAmount = Math.round(Number(params.amount || 0));
  if (roundedAmount <= 0) return;

  try {
    const description = formatMatrixCancellationCashFlowDescription({
      depositTypeName: params.depositTypeName,
      month: params.month,
      year: params.year,
      memberNrp: params.memberNrp,
      memberName: params.memberName,
      cancelReason: params.cancelReason,
      adminName: params.adminName,
    });
    const createdAt = params.createdAt || new Date().toISOString();
    const transactionDate = getEffectivePeriodDateIso(params.year, params.month, createdAt);

    await apiFetch('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        direction: 'out',
        category: CANCELLATION_REVERSAL_CATEGORY,
        amount: roundedAmount,
        reference_id: params.txId || null,
        description,
        transaction_date: transactionDate,
      }),
    });
  } catch (err) {
    console.warn('Catatan: Gagal mencatat jurnal balik pembatalan setoran matriks:', err);
  }
}

export async function recordMatrixCancellationReversalsForTxs(params: {
  memberDepositId: string;
  txs: Array<{
    id?: string;
    amount?: number;
    for_year?: number | null;
    for_month?: number | null;
    description?: string | null;
    transaction_type?: string | null;
  }>;
  reason: string;
  memberNrp?: string;
  memberName?: string;
  depositTypeName?: string;
  adminName?: string;
}): Promise<number> {
  if (!params.memberDepositId || !Array.isArray(params.txs) || params.txs.length === 0) {
    return 0;
  }

  const effectiveCutOffDate =
    (await getInitialSavingsCutOffDate()) || OFFICIAL_CUTOFF_DATE;

  const eligibleTxs = params.txs.filter((tx) => {
    if (isProtectedSavingsTransaction(tx, effectiveCutOffDate)) return false;
    const fy = Number(tx?.for_year);
    const fm = Number(tx?.for_month);
    if (!Number.isInteger(fy) || !Number.isInteger(fm) || fm < 1 || fm > 12) return false;
    if (isMonthBeforeCutOff(fy, fm, effectiveCutOffDate)) return false;
    return Math.round(Number(tx?.amount || 0)) > 0;
  });

  if (eligibleTxs.length === 0) return 0;

  const [ctx, adminInfo] = await Promise.all([
    resolveDepositContextForCashFlow(params.memberDepositId, {
      memberNrp: params.memberNrp,
      memberName: params.memberName,
      depositTypeName: params.depositTypeName,
    }),
    params.adminName?.trim()
      ? Promise.resolve({ id: null, name: params.adminName.trim() })
      : resolveCurrentAdminInfo(),
  ]);

  let recorded = 0;
  for (const tx of eligibleTxs) {
    await insertMatrixCancellationCashFlowRow({
      txId: tx.id ? String(tx.id) : null,
      amount: Number(tx.amount || 0),
      month: Number(tx.for_month),
      year: Number(tx.for_year),
      cancelReason: params.reason.trim(),
      adminName: adminInfo.name,
      memberNrp: ctx.memberNrp,
      memberName: ctx.memberName,
      depositTypeName: ctx.depositTypeName,
    });
    recorded += 1;
  }

  return recorded;
}

export async function insertMatrixDepositCashFlowRow(params: {
  txId: string;
  amount: number;
  month: number;
  year: number;
  referenceNo?: string | null;
  createdAt?: string | null;
  memberNrp?: string | null;
  memberName?: string | null;
  depositTypeName?: string | null;
}): Promise<void> {
  const roundedAmount = Math.round(Number(params.amount || 0));
  if (!params.txId || roundedAmount <= 0) return;

  const description = formatMatrixDepositCashFlowDescription({
    depositTypeName: params.depositTypeName,
    month: params.month,
    year: params.year,
    memberNrp: params.memberNrp,
    memberName: params.memberName,
    referenceNo: params.referenceNo,
  });
  const createdAt = params.createdAt || new Date().toISOString();
  const transactionDate = getEffectivePeriodDateIso(params.year, params.month, createdAt);

  try {
    await apiFetch('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        direction: 'in',
        category: 'Setoran Simpanan',
        amount: roundedAmount,
        reference_id: params.txId,
        description,
        transaction_date: transactionDate,
      }),
    });
  } catch (err: any) {
    console.error('[Matrix -> CashFlow] Insert gagal:', err);
    throw new Error(`Gagal mencatat ke Arus Kas: ${err?.message || String(err)}`);
  }
}

/**
 * Menyimpan pencatatan setoran bulanan individual ke deposit_transactions melalui /api/deposits/transactions
 * lengkap dengan bukti pembayaran dan sinkronisasi arus kas atomik.
 */
export async function saveMonthDepositWithEvidence(
  payload: CheckMonthPayload
): Promise<{
  success: boolean;
  data?: any;
  updated_deposits?: MemberDeposit[];
  sync_version?: number;
}> {
  if (!payload.memberDepositId || !payload.month || !payload.year) {
    throw new Error('memberDepositId, month, dan year wajib diisi');
  }

  const description =
    payload.description ||
    `Setoran Matriks Bulan ${MONTH_NAMES[payload.month - 1] || payload.month} ${payload.year}`;
  const isOpeningDesc = isOpeningOrMigrationDepositDescription(description);
  const roundedAmount = Math.round(Number(payload.amount || 0));
  const shouldRecordCashFlow = !isOpeningDesc && roundedAmount > 0;
  const cashFlowDescription = shouldRecordCashFlow
    ? formatMatrixDepositCashFlowDescription({
        depositTypeName: payload.depositTypeName,
        month: payload.month,
        year: payload.year,
        memberNrp: payload.memberNrp,
        memberName: payload.memberName,
        referenceNo: payload.referenceNo,
      })
    : undefined;

  const resp = await apiFetch<{
    success?: boolean;
    transaction?: any;
    updated_deposits?: MemberDeposit[];
    sync_version?: number;
  }>(
    '/api/deposits/transactions',
    {
      method: 'POST',
      body: JSON.stringify({
        member_deposit_id: payload.memberDepositId,
        amount: payload.amount,
        transaction_type: 'deposit',
        for_month: payload.month,
        for_year: payload.year,
        period_month: payload.month,
        period_year: payload.year,
        transaction_date: getEffectivePeriodDateIso(payload.year, payload.month),
        description,
        reference_no: payload.referenceNo || null,
        payment_method: payload.paymentMethod || 'tunai',
        notes: payload.notes || null,
        replace_period: true,
        record_cash_flow: shouldRecordCashFlow,
        category: 'Setoran Simpanan',
        ...(cashFlowDescription ? { cash_flow_description: cashFlowDescription } : {}),
      }),
    }
  );

  await patchMemberDepositsCacheInPlace(resp?.updated_deposits, resp?.sync_version);

  return {
    success: true,
    data: resp?.transaction ?? null,
    updated_deposits: resp?.updated_deposits,
    sync_version: resp?.sync_version,
  };
}

/**
 * Membatalkan (cancel pembayaran / uncheck) setoran bulanan individual pada matriks simpanan
 * melalui DELETE /api/deposits/transactions secara atomik: memperbarui member_deposits
 * (monthly_summary_json, yearly_summary_json, balance) dan membersihkan cash_flow terkait.
 */
export async function cancelMonthDepositWithReason(
  memberDepositId: string,
  year: number,
  month: number,
  reason: string,
  options?: {
    memberNrp?: string;
    memberName?: string;
    depositTypeName?: string;
    adminName?: string;
  }
): Promise<{
  success: boolean;
  cancelledCount: number;
  reversedAmount?: number;
  updated_deposits?: MemberDeposit[];
  sync_version?: number;
}> {
  if (!memberDepositId || !year || !month) {
    throw new Error('memberDepositId, year, dan month wajib diisi');
  }
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason) {
    throw new Error('Alasan pembatalan wajib diisi');
  }
  if (trimmedReason.length < 3) {
    throw new Error('Alasan pembatalan minimal 3 karakter');
  }

  try {
    const res = await apiFetch<{
      success?: boolean;
      cancelledCount?: number;
      deletedCount?: number;
      reversedAmount?: number;
      updated_deposits?: MemberDeposit[];
      sync_version?: number;
    }>('/api/deposits/transactions', {
      method: 'DELETE',
      body: JSON.stringify({
        action: 'cancel_pembayaran',
        member_deposit_id: memberDepositId,
        for_year: year,
        for_month: month,
        notes: trimmedReason || 'Cancel pembayaran simpanan',
        member_nrp: options?.memberNrp,
        member_name: options?.memberName,
        deposit_type_name: options?.depositTypeName,
        admin_name: options?.adminName,
      }),
    });

    await patchMemberDepositsCacheInPlace(res?.updated_deposits, res?.sync_version);

    const cancelledCount = Number(res?.cancelledCount ?? res?.deletedCount ?? 0);
    const reversedAmount = Number(res?.reversedAmount ?? 0);
    return {
      success: true,
      cancelledCount,
      reversedAmount,
      updated_deposits: res?.updated_deposits,
      sync_version: res?.sync_version,
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return { success: true, cancelledCount: 0, reversedAmount: 0 };
    }
    throw err;
  }
}

/**
 * Memeriksa apakah teks keterangan/alasan merupakan deskripsi otomatis bawaan sistem
 * (misal dari rekonsiliasi, mutasi matriks, atau fallback trigger database)
 * dan BUKAN alasan manual yang diketik oleh admin.
 */
export const isSystemDefaultDescription = (text?: string | null): boolean => {
  if (!text) return true;
  const t = text.trim().toLowerCase();
  return (
    t.includes('setoran matriks') ||
    t.includes('matriks') ||
    t.includes('rekonsiliasi otomatis') ||
    t.includes('centang setoran') ||
    t.includes('penghapusan / batal centang') ||
    t.includes('saldo awal') ||
    t.includes('migrasi') ||
    t.includes('belum teralokasi') ||
    t.includes('setoran parsial') ||
    t.includes('setoran rutin') ||
    t === 'pembatalan / batal centang simpanan' ||
    t === 'penghapusan / batal centang simpanan'
  );
};

/**
 * Mengambil kronologi riwayat periode untuk sel bulan tertentu pada rekening simpanan
 * dari Mesin 2 (`member_deposits.monthly_summary_json`) digabungkan dengan arsip read-only
 * `deposit_transactions` (tanpa query ke `audit_logs`), diurutkan descending dari terbaru.
 */
export async function getMonthAuditHistory(
  memberDepositId: string,
  year: number,
  month: number
): Promise<MonthAuditHistoryItem[]> {
  if (!memberDepositId || !year || !month) {
    return [];
  }

  const periodKey = `${year}-${String(month).padStart(2, '0')}`;

  // 1. Ambil akun member_deposits Engine 2 dari cache lokal (fallback ke /api/deposits?view=accounts)
  //    serta arsip read-only /api/deposits?view=transactions secara paralel (0 query ke audit_logs)
  let targetAccount: any = null;
  let activeTxs: any[] = [];

  const [syncedAccountsRes, txResp] = await Promise.all([
    getSyncedMemberDeposits().catch(() => [] as any[]),
    apiFetch<{ transactions?: any[] }>(
      `/api/deposits?view=transactions&period_year=${encodeURIComponent(String(year))}&period_month=${encodeURIComponent(String(month))}`,
      { method: 'GET' }
    ).catch((err) => {
      console.warn('Gagal mengambil transaksi arsip untuk riwayat periode:', err);
      return { transactions: [] };
    }),
  ]);

  targetAccount = (syncedAccountsRes || []).find((acc: any) => acc?.id === memberDepositId) || null;
  if (!targetAccount) {
    try {
      const accResp = await apiFetch<{ accounts?: any[] }>('/api/deposits?view=accounts', {
        method: 'GET',
      });
      targetAccount = (accResp?.accounts || []).find((acc: any) => acc?.id === memberDepositId) || null;
    } catch {
      // Non-blocking fallback
    }
  }

  activeTxs = (txResp?.transactions || []).filter((tx: any) => {
    if (tx?.member_deposit_id !== memberDepositId) return false;
    const ty = Number(tx?.for_year ?? tx?.period_year ?? 0);
    const tm = Number(tx?.for_month ?? tx?.period_month ?? 0);
    return ty === Number(year) && tm === Number(month);
  });

  // 2. Kumpulkan user IDs untuk lookup nama pengelola jika belum ada nama eksplisit
  const userIdsToLookup = new Set<string>();
  activeTxs.forEach((tx: any) => {
    if (tx.created_by && !tx.performer_name) userIdsToLookup.add(tx.created_by);
  });

  const performerNames = new Map<string, string>();
  if (userIdsToLookup.size > 0) {
    try {
      const usersResp = await apiFetch<{ users?: Array<{ id?: string; nama?: string; full_name?: string }> }>(
        '/api/manage-users',
        { method: 'GET' }
      );
      (usersResp?.users || []).forEach((u) => {
        const display = u.full_name || u.nama;
        if (u.id && display) performerNames.set(u.id, display);
      });
    } catch {
      // Non-blocking: operator non-admin tetap dapat melihat riwayat
    }
  }

  // 3. Petakan transaksi arsip ke MonthAuditHistoryItem
  const activeItems: MonthAuditHistoryItem[] = activeTxs.map((tx: any) => {
    const performer =
      tx.performer_name ||
      (tx.created_by ? performerNames.get(tx.created_by) : undefined) ||
      'Pengelola';
    const isOut = ['withdrawal', 'pos_spend'].includes(
      String(tx.transaction_type || '').toLowerCase()
    );

    return {
      id: String(tx.id),
      action: isOut ? 'UPDATE' : 'CREATE',
      amount: tx.amount ? Number(tx.amount) : undefined,
      forMonth: Number(tx.for_month ?? tx.period_month ?? month),
      forYear: Number(tx.for_year ?? tx.period_year ?? year),
      referenceNo: tx.reference_no || undefined,
      paymentMethod: tx.payment_method || undefined,
      notes: tx.notes || tx.description || undefined,
      performerName: performer,
      performerId: tx.created_by || undefined,
      createdAt: tx.created_at || new Date().toISOString()
    };
  });

  // 4. Rekonstruksi entri aktif periode dari Engine 2 monthly_summary_json (refs, in, out, paid)
  const engine2Items: MonthAuditHistoryItem[] = [];
  if (targetAccount) {
    const monthlySummary = parseMonthlySummary(
      targetAccount.monthly_summary ?? targetAccount.monthly_summary_json
    );
    const bucket = monthlySummary[periodKey];
    if (bucket) {
      const coveredRefs = new Set(
        activeTxs.map((t: any) => String(t?.reference_no || '').trim()).filter(Boolean)
      );
      const txTotalIn = activeTxs
        .filter((t: any) => !['withdrawal', 'pos_spend'].includes(String(t?.transaction_type || '').toLowerCase()))
        .reduce((sum: number, t: any) => sum + Math.max(0, Number(t?.amount || 0)), 0);
      const txTotalOut = activeTxs
        .filter((t: any) => ['withdrawal', 'pos_spend'].includes(String(t?.transaction_type || '').toLowerCase()))
        .reduce((sum: number, t: any) => sum + Math.max(0, Number(t?.amount || 0)), 0);

      const defaultTimestamp = String(
        targetAccount.updated_at || targetAccount.created_at || getEffectivePeriodDateIso(year, month)
      );

      if (bucket.in > 0 || bucket.paid) {
        const missingRefs = (bucket.refs || []).filter((ref) => !coveredRefs.has(ref));
        const remainingIn = Math.max(0, bucket.in - txTotalIn);

        if (missingRefs.length > 0) {
          missingRefs.forEach((ref, idx) => {
            engine2Items.push({
              id: `engine2-${memberDepositId}-${periodKey}-in-${ref}`,
              action: 'CREATE',
              amount: idx === 0 ? (remainingIn > 0 ? remainingIn : bucket.in) : undefined,
              forMonth: Number(month),
              forYear: Number(year),
              referenceNo: ref,
              notes: bucket.paid
                ? 'Setoran lunas tercatat (Mesin 2)'
                : 'Setoran parsial tercatat (Mesin 2)',
              performerName: 'Pengelola',
              createdAt: defaultTimestamp,
            });
          });
        } else if (remainingIn > 0 || (activeTxs.length === 0 && bucket.paid)) {
          engine2Items.push({
            id: `engine2-${memberDepositId}-${periodKey}-in`,
            action: 'CREATE',
            amount: remainingIn > 0 ? remainingIn : bucket.in,
            forMonth: Number(month),
            forYear: Number(year),
            notes: bucket.paid
              ? 'Setoran lunas tercatat (Mesin 2)'
              : 'Setoran parsial tercatat (Mesin 2)',
            performerName: 'Pengelola',
            createdAt: defaultTimestamp,
          });
        }
      }

      if (bucket.out > 0 && bucket.out > txTotalOut) {
        engine2Items.push({
          id: `engine2-${memberDepositId}-${periodKey}-out`,
          action: 'UPDATE',
          amount: bucket.out - txTotalOut,
          forMonth: Number(month),
          forYear: Number(year),
          notes: 'Pengurangan / pencairan saldo periode tercatat (Mesin 2)',
          performerName: 'Pengelola',
          createdAt: defaultTimestamp,
        });
      }
    }
  }

  // 5. Gabungkan dan urutkan descending berdasarkan waktu (terbaru lebih dulu)
  const allItems = [...activeItems, ...engine2Items];
  allItems.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return allItems;
}

export interface DiscrepancyWithdrawalItem {
  id: string;
  created_at: string;
  transaction_date?: string;
  amount: number;
  reference_no?: string;
  description?: string;
  payment_method?: string;
  created_by?: string;
  cashier_name?: string;
  notes?: string;
  is_pos_sale?: boolean;
  source?: string;
}

export interface SavingsDiscrepancyBreakdown {
  withdrawals: DiscrepancyWithdrawalItem[];
  totalSpent: number;
}

/**
 * Mengambil rincian faktor pengeluaran/penarikan simpanan yang menyebabkan selisih
 * antara Total Tercentang (Iuran) dengan Saldo Riil Database (misal: belanja POS atau penarikan tunai).
 * Mendukung signature:
 * - getSavingsDiscrepancyBreakdown(memberId: string, memberDepositId?: string, depositTypeCode?: string)
 * - getSavingsDiscrepancyBreakdown(memberDepositId: string, depositTypeCode?: string, memberId?: string)
 */
export async function getSavingsDiscrepancyBreakdown(
  memberId: string,
  memberDepositId?: string,
  depositTypeCode?: string
): Promise<SavingsDiscrepancyBreakdown>;
export async function getSavingsDiscrepancyBreakdown(
  memberDepositId: string,
  depositTypeCode?: string,
  memberId?: string
): Promise<SavingsDiscrepancyBreakdown>;
export async function getSavingsDiscrepancyBreakdown(
  arg1: string,
  arg2?: string,
  arg3: string = 'BELANJA'
): Promise<SavingsDiscrepancyBreakdown> {
  if (!arg1 && !arg2 && !arg3) {
    return { withdrawals: [], totalSpent: 0 };
  }

  // 1. Deteksi variasi signature parameter (lama vs baru)
  const KNOWN_CODES = ['BELANJA', 'WAJIB', 'LEBARAN', 'POKOK', 'SUKARELA', 'SB', 'SW', 'SP'];
  const isArg2TypeCode = typeof arg2 === 'string' &&
    (KNOWN_CODES.includes(arg2.toUpperCase()) || /^[A-Z_]{2,10}$/.test(arg2.trim()));

  let memberId = '';
  let memberDepositId = '';
  let depositTypeCode = 'BELANJA';

  if (isArg2TypeCode) {
    // Signature lama: (memberDepositId, depositTypeCode, memberId)
    memberDepositId = arg1 || '';
    depositTypeCode = arg2 || 'BELANJA';
    memberId = (arg3 && arg3 !== 'BELANJA') ? arg3 : '';
  } else {
    // Signature baru: (memberId, memberDepositId, depositTypeCode)
    memberId = arg1 || '';
    memberDepositId = arg2 || '';
    depositTypeCode = arg3 || 'BELANJA';
  }

  if (!memberId && !memberDepositId) {
    return { withdrawals: [], totalSpent: 0 };
  }

  // 2. Sinkronkan orphan sales POS jika tipe simpanan adalah BELANJA
  if (depositTypeCode?.toUpperCase() === 'BELANJA' || !depositTypeCode) {
    try {
      const { syncOrphanSalesToDepositLedger } = await import('./shoppingSavingsLedgerService');
      await syncOrphanSalesToDepositLedger();
    } catch {
      // Abaikan jika service tidak dapat dipanggil
    }
  }

  // 3 & 4. Resolusi akun simpanan dan transaksi pengurang melalui /api/deposits?view=all
  let targetDepositId = memberDepositId;
  let targetMemberId = memberId;

  const initialQueryUrl = targetMemberId && !targetDepositId
    ? `/api/deposits?view=all&member_id=${encodeURIComponent(targetMemberId)}`
    : '/api/deposits?view=all';

  let depData = await apiFetch<{
    accounts?: any[];
    transactions?: any[];
    types?: any[];
  }>(initialQueryUrl, { method: 'GET' });

  let accounts = Array.isArray(depData?.accounts) ? depData.accounts : [];
  let transactions = Array.isArray(depData?.transactions) ? depData.transactions : [];
  let types = Array.isArray(depData?.types) ? depData.types : [];

  // Jika targetMemberId awalnya sebenarnya adalah member_deposit_id (fallback dari signature lama), muat ulang tanpa filter member_id
  if (!targetDepositId && targetMemberId && accounts.length === 0) {
    depData = await apiFetch<{
      accounts?: any[];
      transactions?: any[];
      types?: any[];
    }>('/api/deposits?view=all', { method: 'GET' });
    accounts = Array.isArray(depData?.accounts) ? depData.accounts : [];
    transactions = Array.isArray(depData?.transactions) ? depData.transactions : [];
    types = Array.isArray(depData?.types) ? depData.types : [];
  }

  if (targetDepositId && !targetMemberId) {
    const matchedAcc = accounts.find((a: any) => a?.id === targetDepositId);
    if (matchedAcc?.member_id) {
      targetMemberId = matchedAcc.member_id;
    }
  }

  if (!targetDepositId && targetMemberId) {
    const directAcc = accounts.find((a: any) => a?.id === targetMemberId);
    if (directAcc?.id) {
      targetDepositId = directAcc.id;
      if (directAcc.member_id) targetMemberId = directAcc.member_id;
    }
  }

  if (!targetDepositId && targetMemberId && depositTypeCode) {
    const normalizedCode = depositTypeCode.trim().toUpperCase();
    const matchedType = types.find((dt: any) => {
      const code = String(dt?.code || '').toUpperCase();
      const name = String(dt?.name || '').toLowerCase();
      return (
        code === normalizedCode ||
        code.includes(normalizedCode) ||
        name.includes(normalizedCode.toLowerCase())
      );
    });
    const depTypeId = matchedType?.id;
    if (depTypeId) {
      const matchedAcc = accounts.find(
        (a: any) => a?.member_id === targetMemberId && a?.deposit_type_id === depTypeId
      );
      if (matchedAcc?.id) {
        targetDepositId = matchedAcc.id;
      }
    }
  }

  const rawList: any[] = [];

  if (targetDepositId) {
    const accountTxs = transactions
      .filter((tx: any) => tx?.member_deposit_id === targetDepositId)
      .sort(
        (a: any, b: any) =>
          new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );

    const withdrawals = accountTxs.filter((tx: any) =>
      ['withdrawal', 'pos_spend'].includes(String(tx?.transaction_type || '').toLowerCase())
    );

    if (withdrawals.length > 0) {
      rawList.push(...withdrawals);
    } else {
      const altTx = accountTxs.filter((tx: any) => {
        const amt = Number(tx?.amount || 0);
        const desc = String(tx?.description || '').toLowerCase();
        const pm = String(tx?.payment_method || '').toLowerCase();
        return (
          amt < 0 ||
          desc.includes('belanja') ||
          desc.includes('tarik') ||
          pm === 'potong_simpanan_belanja'
        );
      });
      if (altTx.length > 0) {
        rawList.push(...altTx);
      }
    }
  }

  // 5. Fallback & Rekonsiliasi ke Penjualan Kasir POS melalui /api/reports/retail?section=eod
  if (targetMemberId && (depositTypeCode?.toUpperCase() === 'BELANJA' || !depositTypeCode)) {
    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      const retailRes = await apiFetch<{ transactions?: any[] }>(
        `/api/reports/retail?section=eod&start_date=2020-01-01&end_date=${encodeURIComponent(todayIso)}`,
        { method: 'GET' }
      );
      const posSales = (retailRes?.transactions || []).filter(
        (sale: any) =>
          sale?.member_id === targetMemberId && Number(sale?.paid_deposit || 0) > 0
      );

      if (posSales.length > 0) {
        const existingRefs = new Set(
          rawList.map((w) => (w.reference_no || '').toUpperCase().trim()).filter(Boolean)
        );

        for (const sale of posSales) {
          const invNo =
            sale.invoice_number || sale.sale_number || `INV-${sale.id}`;
          if (!existingRefs.has(invNo.toUpperCase().trim())) {
            const amount = Math.abs(Number(sale.paid_deposit || 0));
            if (amount > 0) {
              rawList.push({
                id: sale.id,
                created_at: sale.created_at || new Date().toISOString(),
                transaction_date: sale.transaction_date || sale.created_at || new Date().toISOString(),
                amount,
                reference_no: invNo,
                description: `Belanja Kasir POS (Struk ${invNo})`,
                payment_method: 'potong_simpanan_belanja',
                created_by: sale.cashier_id,
                cashier_name: sale.cashier_name || sale.pengelola?.nama || undefined,
                is_pos_sale: true,
                source: 'sales_pos'
              });
              existingRefs.add(invNo.toUpperCase().trim());
            }
          }
        }
      }
    } catch {
      // Abaikan jika endpoint retail tidak tersedia
    }
  }

  if (rawList.length === 0 && !targetDepositId && !targetMemberId) {
    return { withdrawals: [], totalSpent: 0 };
  }

  // 6. Lengkapi nama kasir/pengelola untuk item yang belum memiliki cashier_name
  const missingCashierIds = Array.from(
    new Set(
      rawList
        .filter((w) => w.created_by && !w.cashier_name)
        .map((w) => String(w.created_by))
    )
  );
  const cashierMap = new Map<string, string>();
  if (missingCashierIds.length > 0) {
    try {
      const usersRes = await apiFetch<{ users?: Array<{ id?: string; nama?: string; full_name?: string }> }>(
        '/api/manage-users',
        { method: 'GET' }
      );
      (usersRes?.users || []).forEach((u) => {
        const display = u.full_name || u.nama;
        if (u?.id && display) cashierMap.set(u.id, display);
      });
    } catch {
      // Abaikan jika user non-admin tidak memiliki akses /api/manage-users
    }
  }

  // 7. Transformasi dan penandaan is_pos_sale
  const items: DiscrepancyWithdrawalItem[] = rawList.map(w => {
    const desc = (w.description || '').toLowerCase();
    const ref = (w.reference_no || '').toUpperCase();
    const pm = (w.payment_method || '').toLowerCase();
    const isPos =
      w.is_pos_sale ??
      (desc.includes('belanja') ||
        desc.includes('pos') ||
        desc.includes('kasir') ||
        ref.startsWith('INV') ||
        pm === 'potong_simpanan_belanja');

    return {
      id: w.id,
      created_at: w.created_at,
      transaction_date: w.transaction_date || w.created_at,
      amount: Math.abs(Number(w.amount || 0)),
      reference_no: w.reference_no || undefined,
      description: w.description || undefined,
      payment_method: w.payment_method || undefined,
      created_by: w.created_by || undefined,
      cashier_name: w.cashier_name || (w.created_by ? cashierMap.get(w.created_by) : undefined),
      notes: w.notes || undefined,
      is_pos_sale: isPos,
      source: w.source
    };
  });

  const totalSpent = items.reduce((acc, curr) => acc + curr.amount, 0);

  return {
    withdrawals: items,
    totalSpent
  };
}


