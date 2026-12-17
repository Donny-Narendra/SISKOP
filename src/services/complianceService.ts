/**
 * complianceService.ts
 * Layanan kepatuhan simpanan anggota, analisis audit, dan rekonsiliasi mutasi buku besar.
 */
import { apiFetch } from '../lib/apiClient';
import type { ParsedMonthlyDeposit } from '../utils/savingsMatrixImporter';
import { getEffectivePeriodDateIso } from '../utils/depositCashFlowFormat';
import { generateNextCompactRegister } from '../utils/receiptGenerator';
import {
  getServerSyncVersions,
  invalidateMasterCache,
  registerMasterSyncCacheClearer,
} from '../utils/masterSyncCache';
import { getDataOrigin, markDataOrigin, type DataOrigin } from '../utils/dataOrigin';
import {
  getDepositTypes,
  getRealtimeMemberDeposits,
  getSyncedMemberDeposits,
  patchMemberDepositsCacheInPlace,
  parseMonthlySummary,
  parseYearlySummary,
  type MemberDeposit,
} from './depositManagementService';
import { getSyncedMembers } from './memberService';
import {
  SavingsRateTier,
  MemberLebaranRate,
  getRateTiers,
  getMemberLebaranRates,
  loadSavingsRateConfig,
  resolveMemberSavingsRate,
  getApplicableTierRate,
  getActivePokokTariff,
  buildSavingsRateResolver
} from './savingsRateService';

export { getApplicableTierRate, getActivePokokTariff } from './savingsRateService';
export { reconcileMemberSavingsDeposit, autoReconcileSavingsLedger } from './savingsMatrixService';

export interface DepositTypeItem {
  id: string;
  name: string;
  code?: string;
  default_amount?: number;
}

function hasEngine2AccountSummary(acc: any): boolean {
  if (!acc || typeof acc !== 'object') return false;
  const monthly = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
  if (Object.keys(monthly).length > 0) return true;
  const yearly = parseYearlySummary(acc.yearly_summary ?? acc.yearly_summary_json);
  if (Object.keys(yearly).length > 0) return true;
  return Number(acc.total_in_all_time || 0) > 0 || Number(acc.total_out_all_time || 0) > 0;
}

function parseEngine2PeriodKey(periodKey: string): { year: number; month: number; periodIndex: number } | null {
  const match = String(periodKey || '').trim().match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return { year, month, periodIndex: year * 12 + month };
}

function isEngine2OpeningBucket(
  bucket: { in: number; out: number; end_bal: number; paid: boolean; refs?: string[] }
): boolean {
  return Boolean(bucket.refs?.some((r) => r.toUpperCase().startsWith('SALDO-AWAL')));
}

/**
 * Helper kompatibel D1 untuk mengambil seluruh data dari endpoint Cloudflare D1
 * sambil mendukung filter chain opsional untuk caller eksternal.
 */
export async function fetchAllPaged<T = any>(
  table: string,
  _columns: string,
  filterFn?: (query: any) => any
): Promise<{ data: T[]; error: any }> {
  try {
    const filters: Array<{ op: 'eq' | 'in'; col: string; val: any }> = [];
    if (filterFn) {
      const chain: any = {
        eq: (col: string, val: any) => {
          filters.push({ op: 'eq', col, val });
          return chain;
        },
        in: (col: string, val: any[]) => {
          filters.push({ op: 'in', col, val });
          return chain;
        },
        order: () => chain,
        limit: () => chain,
        gte: () => chain,
        lte: () => chain,
        neq: () => chain,
      };
      filterFn(chain);
    }

    let rows: any[] = [];

    if (table === 'deposit_transactions') {
      const memberEq = filters.find((f) => f.op === 'eq' && f.col === 'member_id');
      const url = memberEq
        ? `/api/deposits?view=transactions&member_id=${encodeURIComponent(String(memberEq.val))}`
        : '/api/deposits?view=transactions';
      const resp = await apiFetch<{ transactions?: any[] }>(url, { method: 'GET' });
      rows = Array.isArray(resp?.transactions) ? resp.transactions : [];
    } else if (table === 'member_deposits') {
      const memberEq = filters.find((f) => f.op === 'eq' && f.col === 'member_id');
      const url = memberEq
        ? `/api/deposits?view=accounts&member_id=${encodeURIComponent(String(memberEq.val))}`
        : '/api/deposits?view=accounts';
      const resp = await apiFetch<{ accounts?: any[] }>(url, { method: 'GET' });
      rows = Array.isArray(resp?.accounts) ? resp.accounts : [];
    } else if (table === 'deposit_types') {
      const resp = await apiFetch<{ types?: any[] }>('/api/deposits/types', { method: 'GET' });
      rows = Array.isArray(resp?.types) ? resp.types : [];
    } else if (table === 'anggota') {
      const resp = await apiFetch<{ members?: any[] }>('/api/members', { method: 'GET' });
      rows = Array.isArray(resp?.members) ? resp.members : [];
    } else if (table === 'savings_rate_tiers') {
      const resp = await apiFetch<{ tiers?: any[] }>('/api/deposits/rates?scope=tiers', {
        method: 'GET',
      });
      rows = Array.isArray(resp?.tiers) ? resp.tiers : [];
    } else if (table === 'member_lebaran_rates') {
      const resp = await apiFetch<{ memberRates?: any[] }>(
        '/api/deposits/rates?scope=member_lebaran',
        { method: 'GET' }
      );
      rows = Array.isArray(resp?.memberRates) ? resp.memberRates : [];
    } else if (table === 'view_member_net_savings') {
      const resp = await apiFetch<{ accounts?: any[] }>('/api/deposits?view=accounts', {
        method: 'GET',
      });
      const accounts = Array.isArray(resp?.accounts) ? resp.accounts : [];
      rows = accounts.map((acc: any) => ({
        member_id: acc.member_id,
        deposit_type_code: acc.deposit_types?.code ?? acc.deposit_type_code,
        deposit_type_name: acc.deposit_types?.name ?? acc.deposit_type_name,
        net_cash_balance: Number(acc.balance ?? 0),
      }));
    } else if (table === 'system_settings') {
      const keyEq = filters.find((f) => f.op === 'eq' && f.col === 'key');
      if (keyEq) {
        const resp = await apiFetch<{ key?: string; value?: string | null; setting?: any }>(
          `/api/system-settings?key=${encodeURIComponent(String(keyEq.val))}`,
          { method: 'GET' }
        );
        rows = resp?.setting
          ? [resp.setting]
          : resp?.value !== undefined
            ? [{ key: String(keyEq.val), value: resp.value }]
            : [];
      } else {
        const resp = await apiFetch<{ settings?: any[] }>('/api/system-settings', {
          method: 'GET',
        });
        rows = Array.isArray(resp?.settings) ? resp.settings : [];
      }
    }

    if (filters.length > 0) {
      rows = rows.filter((row: any) =>
        filters.every((f) => {
          const val = row?.[f.col] ?? row?.member_deposits?.[f.col];
          if (f.op === 'eq') return val === f.val;
          if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(val);
          return true;
        })
      );
    }

    return { data: rows as T[], error: null };
  } catch (error: any) {
    return { data: [] as T[], error };
  }
}

/**
 * Helper to identify deposit type based on code or name keywords.
 */
export function matchDepositType(
  types: DepositTypeItem[],
  codes: string[],
  nameKeywords: string[]
): DepositTypeItem | undefined {
  return types.find((t) => {
    const code = (t.code || '').toUpperCase();
    if (codes.some((c) => c.toUpperCase() === code)) return true;
    const name = (t.name || '').toLowerCase();
    return nameKeywords.some((k) => name.includes(k.toLowerCase()));
  });
}

/**
 * Mengambil rentang tahun (descending) yang tersedia untuk tracking kepatuhan simpanan
 * berdasarkan 3 kondisi kewajiban masa lalu yang belum terselesaikan:
 * 1. Simpanan pokok belum lunas oleh anggota aktif (dihitung sejak tahun registrasinya).
 * 2. Simpanan hari raya/lebaran yang masih memiliki sisa saldo (belum ditarik habis).
 * 3. Bulan simpanan wajib yang belum terbayar (menunggak) oleh anggota aktif.
 *
 * Fallback: Mengembalikan [currentYear] jika terjadi gangguan koneksi/query atau seluruh
 * kewajiban masa lampau telah terpenuhi.
 */
export async function getSavingsComplianceAvailableYears(
  referenceDate: Date = new Date()
): Promise<number[]> {
  const currentYear = referenceDate.getFullYear();
  const currentMonth = referenceDate.getMonth(); // 0-indexed (0: Jan, 11: Des)
  const candidateYears: number[] = [currentYear];

  try {
    // 1. Fetch deposit types, member_deposits, & anggota using 1 batched sync version check
    let dTypes: any[] = [];
    let memberAccounts: any[] = [];
    let txList: any[] = [];
    let members: any[] = [];
    const prefetchedVersions = await getServerSyncVersions([
      'anggota',
      'member_deposits',
      'deposit_types',
      'savings_rate_tiers',
    ]).catch(() => null);

    try {
      const [syncedTypes, syncedAccounts, syncedMembers] = await Promise.all([
        getDepositTypes({ prefetchedVersions }).catch(() => [] as any[]),
        getSyncedMemberDeposits({ prefetchedVersions }).catch(() => [] as any[]),
        getSyncedMembers({ prefetchedVersions }).catch(() => [] as any[]),
      ]);
      dTypes = Array.isArray(syncedTypes) ? syncedTypes : [];
      memberAccounts = Array.isArray(syncedAccounts) ? syncedAccounts : [];
      members = Array.isArray(syncedMembers) ? syncedMembers : [];

      if (
        dTypes.length === 0 ||
        memberAccounts.length === 0 ||
        !memberAccounts.some(hasEngine2AccountSummary)
      ) {
        const depositsResp = await apiFetch<{
          types?: any[];
          accounts?: any[];
          transactions?: any[];
        }>('/api/deposits?view=all', { method: 'GET' });
        if (dTypes.length === 0 && Array.isArray(depositsResp?.types)) {
          dTypes = depositsResp.types;
        }
        const respAccounts = Array.isArray(depositsResp?.accounts) ? depositsResp.accounts : [];
        if (memberAccounts.length === 0) {
          memberAccounts = respAccounts;
        } else if (
          !memberAccounts.some(hasEngine2AccountSummary) &&
          respAccounts.some(hasEngine2AccountSummary)
        ) {
          memberAccounts = respAccounts;
        }
        txList = Array.isArray(depositsResp?.transactions) ? depositsResp.transactions : [];
      }
    } catch (depositsErr) {
      console.error('Error fetching deposit types/transactions for available years:', depositsErr);
      return [currentYear];
    }

    if (!dTypes || dTypes.length === 0) {
      return [currentYear];
    }

    const engine2PairSet = new Set<string>();
    memberAccounts.forEach((acc: any) => {
      if (acc?.member_id && acc?.deposit_type_id && hasEngine2AccountSummary(acc)) {
        engine2PairSet.add(`${acc.member_id}::${acc.deposit_type_id}`);
      }
    });

    const pokokType = matchDepositType(dTypes, ['POKOK', 'SP'], ['pokok']);
    const wajibType = matchDepositType(dTypes, ['WAJIB', 'SW'], ['wajib']);
    const lebaranType = matchDepositType(dTypes, ['LEBARAN', 'SL'], ['lebaran', 'hari raya']);

    if (!members || members.length === 0) {
      return [currentYear];
    }

    const activeMembers = members.filter((m: any) => {
      const st = (m.status || '').toLowerCase();
      const mst = (m.membership_status || '').toUpperCase();
      if (mst === 'SUSPENDED') return true;
      return st !== 'nonaktif' && mst !== 'RESIGNED' && mst !== 'BLOCKED';
    });

    const membersToUse = activeMembers.length > 0 ? activeMembers : members;
    members = membersToUse;

    // Helper to extract transaction metadata safely
    const parseTx = (tx: any) => {
      const md = Array.isArray(tx.member_deposits) ? tx.member_deposits[0] : tx.member_deposits;
      const memberId = tx.member_id || md?.member_id;
      const depositTypeId = tx.deposit_type_id || md?.deposit_type_id;
      const amount = Number(tx.amount) || 0;
      const type = tx.transaction_type || 'deposit';

      let year = currentYear;
      if (tx.for_year !== null && tx.for_year !== undefined && !isNaN(Number(tx.for_year))) {
        year = Number(tx.for_year);
      } else if (tx.created_at) {
        const y = new Date(tx.created_at).getFullYear();
        if (!isNaN(y)) year = y;
      }

      let month = 0;
      const hasExplicitMonth = tx.for_month !== null && tx.for_month !== undefined && !isNaN(Number(tx.for_month));
      if (hasExplicitMonth) {
        month = Number(tx.for_month) - 1; // 1-indexed to 0-indexed
      } else if (tx.created_at) {
        const m = new Date(tx.created_at).getMonth();
        if (!isNaN(m)) month = m;
      }

      return { memberId, depositTypeId, amount, type, year, month, hasExplicitMonth };
    };

    // --- KONDISI 1: Simpanan Pokok Belum Lunas ---
    if (pokokType) {
      const pokokDefaultAmount = Number(pokokType.default_amount) || 100000;
      const pokokDepositsByMember: Record<string, number> = {};

      memberAccounts.forEach((acc: any) => {
        if (
          acc?.deposit_type_id === pokokType.id &&
          acc?.member_id &&
          engine2PairSet.has(`${acc.member_id}::${acc.deposit_type_id}`)
        ) {
          const ms = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
          const sumInOut = Object.values(ms).reduce(
            (s, b) => s + Number(b.in || 0) - Number(b.out || 0),
            0
          );
          const netPokok = Math.max(
            0,
            Number(acc.balance ?? (Object.keys(ms).length > 0 ? sumInOut : acc.total_in_all_time || 0))
          );
          pokokDepositsByMember[acc.member_id] =
            (pokokDepositsByMember[acc.member_id] || 0) + netPokok;
        }
      });

      txList.forEach((tx: any) => {
        const parsed = parseTx(tx);
        if (
          parsed.depositTypeId === pokokType.id &&
          parsed.memberId &&
          !engine2PairSet.has(`${parsed.memberId}::${parsed.depositTypeId}`)
        ) {
          if (!pokokDepositsByMember[parsed.memberId]) {
            pokokDepositsByMember[parsed.memberId] = 0;
          }
          if (parsed.type === 'deposit') {
            pokokDepositsByMember[parsed.memberId] += parsed.amount;
          } else if (parsed.type === 'withdrawal') {
            pokokDepositsByMember[parsed.memberId] -= parsed.amount;
          }
        }
      });

      members.forEach((m: any) => {
        const totalPokok = pokokDepositsByMember[m.id] || 0;
        if (totalPokok < pokokDefaultAmount) {
          const regDate = m.created_at ? new Date(m.created_at) : new Date();
          const regYear = isNaN(regDate.getFullYear()) ? currentYear : regDate.getFullYear();
          if (regYear <= currentYear) {
            candidateYears.push(regYear);
          }
        }
      });
    }

    // --- KONDISI 2: Saldo Simpanan Lebaran Belum Ditarik Habis ---
    if (lebaranType) {
      const lebaranTxsByMember: Record<
        string,
        { totalDeposit: number; totalWithdrawal: number; depositYears: number[] }
      > = {};

      memberAccounts.forEach((acc: any) => {
        if (
          acc?.deposit_type_id === lebaranType.id &&
          acc?.member_id &&
          engine2PairSet.has(`${acc.member_id}::${acc.deposit_type_id}`)
        ) {
          const ms = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
          const bal = Number(acc.balance ?? 0);
          if (bal > 0) {
            const years: number[] = [];
            for (const [pKey, b] of Object.entries(ms)) {
              if (b.in > 0) {
                const parsedP = parseEngine2PeriodKey(pKey);
                if (parsedP && parsedP.year <= currentYear) years.push(parsedP.year);
              }
            }
            lebaranTxsByMember[acc.member_id] = {
              totalDeposit: bal,
              totalWithdrawal: 0,
              depositYears: years,
            };
          }
        }
      });

      txList.forEach((tx: any) => {
        const parsed = parseTx(tx);
        if (
          parsed.depositTypeId === lebaranType.id &&
          parsed.memberId &&
          !engine2PairSet.has(`${parsed.memberId}::${parsed.depositTypeId}`)
        ) {
          if (!lebaranTxsByMember[parsed.memberId]) {
            lebaranTxsByMember[parsed.memberId] = {
              totalDeposit: 0,
              totalWithdrawal: 0,
              depositYears: [],
            };
          }
          if (parsed.type === 'deposit') {
            lebaranTxsByMember[parsed.memberId].totalDeposit += parsed.amount;
            if (parsed.year <= currentYear) {
              lebaranTxsByMember[parsed.memberId].depositYears.push(parsed.year);
            }
          } else if (parsed.type === 'withdrawal') {
            lebaranTxsByMember[parsed.memberId].totalWithdrawal += parsed.amount;
          }
        }
      });

      members.forEach((m: any) => {
        const record = lebaranTxsByMember[m.id];
        if (record) {
          const netBalance = record.totalDeposit - record.totalWithdrawal;
          if (netBalance > 0) {
            const uniqueYears = Array.from(new Set(record.depositYears));
            uniqueYears.forEach((y) => candidateYears.push(y));
          }
        }
      });
    }

    // --- KONDISI 3: Tunggakan Bulan Simpanan Wajib ---
    if (wajibType) {
      const paidWajibSet = new Set<string>();

      memberAccounts.forEach((acc: any) => {
        if (
          acc?.deposit_type_id === wajibType.id &&
          acc?.member_id &&
          engine2PairSet.has(`${acc.member_id}::${acc.deposit_type_id}`)
        ) {
          const ms = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
          for (const [pKey, b] of Object.entries(ms)) {
            if (b.paid || b.in > 0) {
              const parsedP = parseEngine2PeriodKey(pKey);
              if (parsedP) {
                paidWajibSet.add(`${acc.member_id}_${parsedP.year}_${parsedP.month - 1}`);
              }
            }
          }
        }
      });

      txList.forEach((tx: any) => {
        const parsed = parseTx(tx);
        if (
          parsed.depositTypeId === wajibType.id &&
          parsed.memberId &&
          !engine2PairSet.has(`${parsed.memberId}::${parsed.depositTypeId}`) &&
          parsed.type === 'deposit' &&
          parsed.amount > 0
        ) {
          paidWajibSet.add(`${parsed.memberId}_${parsed.year}_${parsed.month}`);
        }
      });

      let oldestRegYear = currentYear;
      members.forEach((m: any) => {
        const regDate = m.created_at ? new Date(m.created_at) : new Date();
        const y = isNaN(regDate.getFullYear()) ? currentYear : regDate.getFullYear();
        if (y < oldestRegYear) {
          oldestRegYear = y;
        }
      });

      for (let y = oldestRegYear; y <= currentYear; y++) {
        let yearHasArrears = false;

        for (const m of members) {
          const regDate = m.created_at ? new Date(m.created_at) : new Date();
          const joinYear = isNaN(regDate.getFullYear()) ? currentYear : regDate.getFullYear();
          const joinMonth = isNaN(regDate.getMonth()) ? 0 : regDate.getMonth();

          if (y < joinYear) {
            continue;
          }

          const startMonth = y === joinYear ? joinMonth : 0;
          const endMonth = y === currentYear ? currentMonth : 11;

          for (let month = startMonth; month <= endMonth; month++) {
            const key = `${m.id}_${y}_${month}`;
            if (!paidWajibSet.has(key)) {
              yearHasArrears = true;
              break;
            }
          }

          if (yearHasArrears) {
            break;
          }
        }

        if (yearHasArrears) {
          candidateYears.push(y);
        }
      }
    }

    const cutoffInfo = await resolveCutoffDateInfo(txList);

    let startYear = Math.min(...candidateYears);
    if (cutoffInfo?.year) {
      startYear = Math.max(startYear, cutoffInfo.year);
    }
    const maxYear = Math.max(currentYear, cutoffInfo?.year || currentYear);
    const years: number[] = [];
    for (let y = maxYear; y >= startYear; y--) {
      years.push(y);
    }

    return years.length > 0 ? years : [currentYear];
  } catch (err) {
    console.error('Unexpected error resolving savings compliance available years:', err);
    return [currentYear];
  }
}

export const getComplianceAvailableYears = getSavingsComplianceAvailableYears;


export interface SavingsSubItem {
  status: 'paid' | 'unpaid' | 'not_applicable' | 'partial' | 'unbilled' | 'covered_by_opening' | 'frozen';
  amount: number;
  targetAmount?: number;
  reference_no?: string;
  notes?: string;
}

export interface CutoffDateInfo {
  dateStr: string;
  year: number;
  month: number; // 1-12
  day: number;
  periodIndex: number;
  formattedDate: string;
}

export function parseCutoffDateInfo(dateStr?: string | null): CutoffDateInfo | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = trimmed.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  let year: number;
  let month: number;
  let day: number;
  let normalizedDateStr: string;

  if (match) {
    year = parseInt(match[1], 10);
    month = parseInt(match[2], 10);
    day = parseInt(match[3], 10);
    if (isNaN(year) || isNaN(month) || isNaN(day) || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    normalizedDateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  } else {
    const d = new Date(trimmed);
    if (isNaN(d.getTime())) return null;
    year = d.getFullYear();
    month = d.getMonth() + 1;
    day = d.getDate();
    normalizedDateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];
  return {
    dateStr: normalizedDateStr,
    year,
    month,
    day,
    periodIndex: year * 12 + month,
    formattedDate: `${day} ${MONTH_LABELS[month - 1]} ${year}`,
  };
}

const CUTOFF_SETTING_CACHE_TTL_MS = 15_000;
let cachedCutoffDateStr: string | null = null;
let cachedCutoffFetchedAt = 0;

export function clearComplianceCutoffCache(): void {
  cachedCutoffDateStr = null;
  cachedCutoffFetchedAt = 0;
}

registerMasterSyncCacheClearer(clearComplianceCutoffCache);

export async function resolveCutoffDateInfo(
  transactions?: any[] | null,
  options?: { useCache?: boolean }
): Promise<CutoffDateInfo | null> {
  const useCache = options?.useCache !== false;
  let rawCutoffDateStr: string | null = null;
  if (
    useCache &&
    cachedCutoffDateStr &&
    Date.now() - cachedCutoffFetchedAt < CUTOFF_SETTING_CACHE_TTL_MS
  ) {
    rawCutoffDateStr = cachedCutoffDateStr;
  } else {
    try {
      const res = await apiFetch<{
        key?: string;
        value?: string | null;
        setting?: { value?: string | null } | null;
      }>('/api/system-settings?key=initial_savings_effective_date', { method: 'GET' });
      const settingVal = res?.value ?? res?.setting?.value ?? null;
      if (settingVal) {
        rawCutoffDateStr = String(settingVal);
        cachedCutoffDateStr = rawCutoffDateStr;
        cachedCutoffFetchedAt = Date.now();
      }
    } catch {
      // Fallback ke pemindaian deskripsi transaksi di bawah
    }
  }

  if (!rawCutoffDateStr && Array.isArray(transactions) && transactions.length > 0) {
    let latestExtractedDate = '';
    for (const tx of transactions) {
      const desc = String(tx.description || '');
      if (
        desc.toLowerCase().includes('saldo awal simpanan') ||
        desc.toLowerCase().includes('saldo awal cut-off')
      ) {
        const descMatch = desc.match(/(\d{4}-\d{2}-\d{2})/);
        let candidate = descMatch ? descMatch[1] : '';
        if (!candidate && tx.created_at) {
          const parsed = parseCutoffDateInfo(String(tx.created_at));
          if (parsed) candidate = parsed.dateStr;
        }
        if (candidate && (!latestExtractedDate || candidate > latestExtractedDate)) {
          latestExtractedDate = candidate;
        }
      }
    }
    if (latestExtractedDate) {
      rawCutoffDateStr = latestExtractedDate;
    }
  }

  return parseCutoffDateInfo(rawCutoffDateStr);
}

export interface MonthSavingsCell {
  month: number;
  wajib: SavingsSubItem;
  belanja: SavingsSubItem;
  lebaran: SavingsSubItem;
}

export interface MonthPeriod {
  year: number;
  month: number; // 1-12
  label: string; // misal 'Des-25', 'Jan-26', ..., 'Nov-26'
  periodIndex: number; // year * 12 + month
}

export function getRolling12MonthRange(endYear: number, endMonth: number): MonthPeriod[] {
  const months: MonthPeriod[] = [];
  const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];

  for (let i = 11; i >= 0; i--) {
    let m = endMonth - i;
    let y = endYear;
    while (m <= 0) {
      m += 12;
      y -= 1;
    }
    months.push({
      year: y,
      month: m,
      label: `${MONTH_LABELS[m - 1]}-${String(y).slice(-2)}`,
      periodIndex: y * 12 + m
    });
  }
  return months;
}

export function getRolling12Months(refYear: number, refMonth: number): MonthPeriod[] {
  return getRolling12MonthRange(refYear, refMonth);
}

export interface ComplianceMonthData {
  w: number;
  b: number;
  l: number;
  bal_w: number;
  bal_b: number;
  bal_l: number;
  cum_w?: number;
  cum_b?: number;
  cum_l?: number;
  isOpeningBalanceMonth?: boolean;
  isBeforeCutoff?: boolean;
  wajib?: SavingsSubItem;
  belanja?: SavingsSubItem;
  lebaran?: SavingsSubItem;
}

export interface MemberNetSavings {
  wajib: number;
  belanja: number;
  lebaran: number;
  total: number;
}

export interface PriorBalanceSummary {
  pokok?: number;
  wajib: number;
  belanja: number;
  lebaran: number;
  total: number;
}

export interface ComplianceMatrixRow {
  member_id: string;
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  status?: string;
  membership_status?: string;
  suspended_at?: string | null;
  suspension_reason?: string | null;
  pokokLunas: boolean;
  pokokBalance?: number;
  compliance: number;
  balances: { w: number; b: number; l: number };
  openingBalance?: { w: number; b: number; l: number };
  priorSummary?: PriorBalanceSummary;
  cutoffDate?: string | null;
  cutoffYear?: number | null;
  cutoffMonth?: number | null;
  cutoffPeriodIndex?: number | null;
  periods?: MonthPeriod[];
  months: (ComplianceMonthData | null)[];
  created_at?: string;
  tgl_awal_anggota?: string;
  netSavings?: MemberNetSavings;
  additionalSavingsBalance?: number;
}

export interface ComplianceMatrixResult {
  rows: ComplianceMatrixRow[];
  targets: {
    wajib: number;
    belanja: number;
    lebaran: number;
  };
  rateTiers?: SavingsRateTier[];
  periods?: MonthPeriod[];
  windowStartIndex?: number;
  cutoffIndex?: number;
  cutoffDate?: string | null;
  cutoffYear?: number | null;
  cutoffMonth?: number | null;
  cutoffPeriodIndex?: number | null;
}

/**
 * Memuat data matriks kepatuhan simpanan seluruh anggota aktif untuk tahun tertentu atau jendela 12 bulan bergulir.
 * Menjamin:
 * 1. Mengambil master data dari tabel `public.anggota` (BUKAN `members`).
 * 2. Menyertakan seluruh anggota aktif yang terdaftar sebelum atau pada rentang periode tersebut.
 * 3. Menggunakan LEFT JOIN / pemisahan kueri transaksi sehingga anggota yang belum memiliki setoran TIDAK tereliminasi.
 * 4. Mendukung jendela 12 bulan bergulir (rolling) dengan Saldo Bawaan (Opening Balance) dan akumulasi berantai.
 */
export async function getComplianceMatrixData(
  yearOrRolling?: number | string,
  depositType?: string,
  refMonth?: number
): Promise<ComplianceMatrixResult> {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-indexed (0 = Jan .. 11 = Des)
  const currentMonth1Based = currentMonth + 1; // 1-indexed (1 = Jan .. 12 = Des)

  const isRolling =
    yearOrRolling === 'rolling' ||
    yearOrRolling === undefined ||
    (typeof yearOrRolling === 'string' && yearOrRolling.toLowerCase() === 'rolling') ||
    refMonth !== undefined;

  // 1 & 2. Ambil seluruh master cache dalam 1 pengecekan versi gabungan
  const prefetchedVersions = await getServerSyncVersions([
    'anggota',
    'member_deposits',
    'deposit_types',
    'savings_rate_tiers',
  ]).catch(() => null);

  let typeList: any[] = [];
  let memberDepositsList: any[] = [];
  let transactions: any[] = [];
  let rawMembers: any[] = [];
  let memberErr: any = null;
  let rateTiers: SavingsRateTier[] = [];
  let memberLebaranRates: MemberLebaranRate[] = [];

  try {
    const [syncedTypes, syncedAccounts, syncedMembersRes, rateConfigRes] = await Promise.all([
      getDepositTypes({ prefetchedVersions }).catch(() => [] as any[]),
      getSyncedMemberDeposits({ prefetchedVersions }).catch(() => [] as any[]),
      getSyncedMembers({ prefetchedVersions })
        .then((data) => ({ data, error: null }))
        .catch((error) => ({ data: [] as any[], error })),
      loadSavingsRateConfig(false, {
        useSyncedDepositTypes: true,
        prefetchedVersions,
      }).catch(() => null),
    ]);
    typeList = Array.isArray(syncedTypes) ? syncedTypes : [];
    memberDepositsList = Array.isArray(syncedAccounts) ? syncedAccounts : [];
    rawMembers = Array.isArray(syncedMembersRes.data) ? syncedMembersRes.data : [];
    memberErr = syncedMembersRes.error;
    if (rateConfigRes) {
      rateTiers = Array.isArray(rateConfigRes.tiers) ? rateConfigRes.tiers : [];
      memberLebaranRates = Array.isArray(rateConfigRes.memberLebaranRates)
        ? rateConfigRes.memberLebaranRates
        : [];
    }

    if (
      typeList.length === 0 ||
      memberDepositsList.length === 0 ||
      !memberDepositsList.some(hasEngine2AccountSummary)
    ) {
      const depositsResp = await apiFetch<{
        types?: any[];
        accounts?: any[];
        transactions?: any[];
      }>('/api/deposits?view=all', { method: 'GET' });
      if (typeList.length === 0 && Array.isArray(depositsResp?.types)) {
        typeList = depositsResp.types;
      }
      const respAccounts = Array.isArray(depositsResp?.accounts) ? depositsResp.accounts : [];
      if (memberDepositsList.length === 0) {
        memberDepositsList = respAccounts;
      } else if (
        !memberDepositsList.some(hasEngine2AccountSummary) &&
        respAccounts.some(hasEngine2AccountSummary)
      ) {
        memberDepositsList = respAccounts;
      }
      transactions = Array.isArray(depositsResp?.transactions) ? depositsResp.transactions : [];
    }
  } catch (err) {
    console.warn('Gagal memuat data simpanan untuk matriks kepatuhan:', err);
  }

  const typeMap: Record<string, string> = {};
  typeList.forEach((dt: any) => {
    typeMap[(dt.name || '').toLowerCase()] = dt.id;
    if (dt.code) typeMap[(dt.code || '').toLowerCase()] = dt.id;
  });

  const isTypeMatch = (dt: any, codes: string[], keywords: string[]) => {
    const c = (dt.code || '').toUpperCase();
    const n = (dt.name || '').toLowerCase();
    return codes.some((code) => c === code.toUpperCase()) || keywords.some((k) => n.includes(k.toLowerCase()));
  };

  const pokokType = matchDepositType(typeList, ['POKOK', 'SP'], ['pokok']);
  const wajibType = matchDepositType(typeList, ['WAJIB', 'SW'], ['wajib']);
  const belanjaType = matchDepositType(typeList, ['BELANJA', 'SB'], ['belanja']);
  const lebaranType = matchDepositType(typeList, ['LEBARAN', 'SL', 'SHR'], ['lebaran', 'hari raya']);

  const keys = Object.keys(typeMap);
  const pokokId = pokokType?.id || typeMap[keys.find((k) => k.includes('pokok') || k === 'sp') || ''] || '';
  const wajibId = wajibType?.id || typeMap[keys.find((k) => k.includes('wajib') || k === 'sw') || ''] || '';
  const belanjaId = belanjaType?.id || typeMap[keys.find((k) => k.includes('belanja') || k === 'sb') || ''] || '';
  const lebaranId = lebaranType?.id || typeMap[keys.find((k) => k.includes('lebaran') || k.includes('hari raya') || k === 'sl') || ''] || '';

  const pokokTypeIds = new Set(typeList.filter((dt) => isTypeMatch(dt, ['POKOK', 'SP'], ['pokok'])).map((dt) => dt.id));
  const wajibTypeIds = new Set(typeList.filter((dt) => isTypeMatch(dt, ['WAJIB', 'SW'], ['wajib'])).map((dt) => dt.id));
  const belanjaTypeIds = new Set(typeList.filter((dt) => isTypeMatch(dt, ['BELANJA', 'SB'], ['belanja'])).map((dt) => dt.id));
  const lebaranTypeIds = new Set(typeList.filter((dt) => isTypeMatch(dt, ['LEBARAN', 'SL', 'SHR'], ['lebaran', 'hari raya'])).map((dt) => dt.id));

  if (pokokId) pokokTypeIds.add(pokokId);
  if (wajibId) wajibTypeIds.add(wajibId);
  if (belanjaId) belanjaTypeIds.add(belanjaId);
  if (lebaranId) lebaranTypeIds.add(lebaranId);

  const additionalTypeIds = new Set(
    typeList
      .filter((dt: any) => {
        const freq = String(dt.frequency_type || '').toLowerCase();
        const isAdditionalFreq = freq === 'voluntary' || freq === 'one_time' || freq === 'once';
        return isAdditionalFreq && !pokokTypeIds.has(dt.id);
      })
      .map((dt: any) => dt.id)
  );

  const mdMap = new Map<string, { member_id: string; deposit_type_id: string }>();
  const engine2PairSet = new Set<string>();
  (memberDepositsList || []).forEach((md: any) => {
    if (md.id) {
      mdMap.set(md.id, { member_id: md.member_id, deposit_type_id: md.deposit_type_id });
    }
    if (md?.member_id && md?.deposit_type_id && hasEngine2AccountSummary(md)) {
      engine2PairSet.add(`${md.member_id}::${md.deposit_type_id}`);
    }
  });

  // Helper untuk mengekstrak member_id dan deposit_type_id dari transaksi
  const parseTxInfo = (tx: any) => {
    const md = Array.isArray(tx.member_deposits) ? tx.member_deposits[0] : tx.member_deposits;
    const mdFromMap = tx.member_deposit_id ? mdMap.get(tx.member_deposit_id) : undefined;
    const memberId = tx.member_id || md?.member_id || mdFromMap?.member_id;
    const depositTypeId = tx.deposit_type_id || md?.deposit_type_id || mdFromMap?.deposit_type_id;
    return { memberId, depositTypeId };
  };

  // 3. Tentukan jendela 12 bulan bergulir lintas tahun berdasarkan Engine 2 monthly_summary atau transaksi setoran terakhir
  let latestDepositYear = currentYear;
  let latestDepositMonth = currentMonth1Based;
  let hasDepositTx = false;
  let maxDepositPeriod = -1;

  (memberDepositsList || []).forEach((acc: any) => {
    if (!acc?.member_id || !acc?.deposit_type_id) return;
    if (!engine2PairSet.has(`${acc.member_id}::${acc.deposit_type_id}`)) return;
    const ms = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
    for (const [pKey, bucket] of Object.entries(ms)) {
      if (bucket.in <= 0 && !bucket.paid) continue;
      const parsedP = parseEngine2PeriodKey(pKey);
      if (parsedP && parsedP.periodIndex > maxDepositPeriod) {
        maxDepositPeriod = parsedP.periodIndex;
        latestDepositYear = parsedP.year;
        latestDepositMonth = parsedP.month;
        hasDepositTx = true;
      }
    }
    if (typeof acc.last_paid_period === 'string') {
      const parsedLast = parseEngine2PeriodKey(acc.last_paid_period);
      if (parsedLast && parsedLast.periodIndex > maxDepositPeriod) {
        maxDepositPeriod = parsedLast.periodIndex;
        latestDepositYear = parsedLast.year;
        latestDepositMonth = parsedLast.month;
        hasDepositTx = true;
      }
    }
  });

  if (transactions && Array.isArray(transactions) && transactions.length > 0) {
    transactions.forEach((tx: any) => {
      const { memberId: mId, depositTypeId: tId } = parseTxInfo(tx);
      if (mId && tId && engine2PairSet.has(`${mId}::${tId}`)) return;
      if (tx.transaction_type === 'deposit') {
        let ty = 0;
        let tm = -1;

        if (tx.for_year !== null && tx.for_year !== undefined && !isNaN(Number(tx.for_year))) {
          ty = Number(tx.for_year);
        } else if (tx.created_at) {
          ty = new Date(tx.created_at).getFullYear();
        }

        if (tx.for_month !== null && tx.for_month !== undefined && !isNaN(Number(tx.for_month))) {
          const rawM = Number(tx.for_month);
          tm = rawM >= 1 && rawM <= 12 ? rawM : rawM + 1;
        } else if (tx.created_at) {
          tm = new Date(tx.created_at).getMonth() + 1;
        }

        if (ty > 0 && tm >= 1 && tm <= 12) {
          const pIdx = ty * 12 + tm;
          if (pIdx > maxDepositPeriod) {
            maxDepositPeriod = pIdx;
            latestDepositYear = ty;
            latestDepositMonth = tm;
            hasDepositTx = true;
          }
        }
      }
    });
  }

  let targetYear: number;
  let periods: MonthPeriod[];

  if (refMonth !== undefined) {
    targetYear = typeof yearOrRolling === 'number' ? yearOrRolling : currentYear;
    periods = getRolling12MonthRange(targetYear, refMonth);
  } else if (isRolling) {
    if (hasDepositTx) {
      targetYear = latestDepositYear;
      periods = getRolling12MonthRange(latestDepositYear, latestDepositMonth);
    } else {
      targetYear = currentYear;
      periods = getRolling12MonthRange(currentYear, currentMonth1Based);
    }
  } else {
    targetYear = typeof yearOrRolling === 'number' ? yearOrRolling : parseInt(String(yearOrRolling), 10) || currentYear;
    // Mode kalender 12 bulan (Jan s/d Des untuk targetYear)
    periods = getRolling12MonthRange(targetYear, 12);
  }

  const cutoffIndex = periods[0].periodIndex;
  const windowStartIndex = cutoffIndex;

  // 4. Anggota sudah dimuat dari cache tersinkronisasi (termasuk SUSPENDED agar saldo tetap terlihat di neraca)
  const endPeriod = periods[11];
  const lastDayOfMonth = new Date(endPeriod.year, endPeriod.month, 0).getDate();
  const windowEndIso = `${endPeriod.year}-${String(endPeriod.month).padStart(2, '0')}-${String(lastDayOfMonth).padStart(2, '0')}T23:59:59.999Z`;

  if (memberErr) {
    console.error('Error fetching members from anggota for compliance matrix:', memberErr);
    return { rows: [], targets: { wajib: 0, belanja: 0, lebaran: 0 } };
  }

  const allMembers = [...(rawMembers || [])].sort((a: any, b: any) =>
    String(a?.nama || '').localeCompare(String(b?.nama || ''), 'id')
  );

  // Filter anggota aktif & nonaktif sementara (SUSPENDED tetap dimuat agar saldo tersimpan tetap terlihat di neraca)
  const activeMembers = allMembers.filter((m: any) => {
    const st = (m.status || '').toLowerCase();
    const mst = (m.membership_status || '').toUpperCase();
    if (mst === 'SUSPENDED') return true;
    return st !== 'nonaktif' && mst !== 'RESIGNED' && mst !== 'BLOCKED';
  });

  const membersToFilter = activeMembers.length > 0 ? activeMembers : allMembers;

  // Filter berdasarkan masa keanggotaan: anggota yang bergabung sebelum atau pada akhir jendela periode
  const windowEndDate = new Date(windowEndIso);
  const eligibleMembers = membersToFilter.filter((m: any) => {
    const joinDateStr = m.created_at || m.tgl_awal_anggota;
    if (!joinDateStr) return true;
    const joinDate = new Date(joinDateStr);
    return isNaN(joinDate.getTime()) || joinDate <= windowEndDate;
  });

  // Fallback jika loadSavingsRateConfig gagal di awal
  if (rateTiers.length === 0 && memberLebaranRates.length === 0) {
    try {
      rateTiers = await getRateTiers(undefined, false, { prefetchedVersions });
    } catch {
      rateTiers = [];
    }
    memberLebaranRates = await getMemberLebaranRates(undefined, false, { prefetchedVersions }).catch(
      () => [] as MemberLebaranRate[]
    );
  }

  // Petakan DataOrigin per anggota dari member_deposits sumber agar baris yang baru diubah menyala Hijau (D1_LIVE)
  const memberDepositOriginByMember = new Map<string, DataOrigin>();
  (memberDepositsList || []).forEach((acc: any) => {
    const mId = acc?.member_id;
    if (!mId) return;
    const accOrigin = getDataOrigin(acc);
    if (accOrigin === 'D1_LIVE') {
      memberDepositOriginByMember.set(mId, 'D1_LIVE');
    } else if (accOrigin && !memberDepositOriginByMember.has(mId)) {
      memberDepositOriginByMember.set(mId, accOrigin);
    }
  });

  // 5. Hitung pelunasan simpanan pokok dari Engine 2 member_deposits & fallback transaksi legacy
  const pokokTxs = transactions;

  const pokokPaidByMember = new Set<string>();
  const openingPokokByMember: Record<string, number> = {};
  {
    const pokokSums: Record<string, number> = {};

    (memberDepositsList || []).forEach((acc: any) => {
      const mId = acc?.member_id;
      const tId = acc?.deposit_type_id;
      if (!mId || !tId || !engine2PairSet.has(`${mId}::${tId}`)) return;
      if (!pokokId || pokokTypeIds.has(tId) || tId === pokokId) {
        const ms = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
        const sumInOut = Object.values(ms).reduce(
          (s, b) => s + Number(b.in || 0) - Number(b.out || 0),
          0
        );
        const netPokok = Math.max(
          0,
          Number(acc.balance ?? (Object.keys(ms).length > 0 ? sumInOut : acc.total_in_all_time || 0))
        );
        pokokSums[mId] = (pokokSums[mId] || 0) + netPokok;
      }
    });

    if (pokokTxs) {
      pokokTxs.forEach((tx: any) => {
        const { memberId: mId, depositTypeId: tId } = parseTxInfo(tx);
        if (mId && tId && engine2PairSet.has(`${mId}::${tId}`)) return;
        if (mId && (!pokokId || pokokTypeIds.has(tId) || tId === pokokId)) {
          const amt = Number(tx.amount) || 0;
          if (tx.transaction_type === 'deposit') {
            pokokSums[mId] = (pokokSums[mId] || 0) + amt;
          } else if (tx.transaction_type === 'withdrawal') {
            pokokSums[mId] = (pokokSums[mId] || 0) - amt;
          }
        }
      });
    }

    const activePokokTier = (rateTiers || []).find((t: any) => {
      const c = (t.deposit_type_code || '').toUpperCase();
      return (c === 'POKOK' || c === 'SP') && (t.end_year === null || t.end_year === undefined);
    });
    const pokokTarget = activePokokTier && Number(activePokokTier.monthly_rate) > 0
      ? Number(activePokokTier.monthly_rate)
      : (typeList.find((dt: any) => dt.id === pokokId)?.default_amount || 100000);
    Object.keys(pokokSums).forEach((mId) => {
      if (pokokId || pokokTypeIds.size > 0) {
        openingPokokByMember[mId] = Math.max(0, pokokSums[mId]);
      }
      if (pokokSums[mId] >= pokokTarget) {
        pokokPaidByMember.add(mId);
      }
    });
  }

  // Ambil tanggal pengesahan saldo awal (cut-off) dari system_settings atau transaksi Saldo Awal Simpanan
  const cutoffInfo = await resolveCutoffDateInfo(transactions, { useCache: true });

  // 3b. Hitung posisi saldo kas riil netto dari member_deposits.balance
  const netSavingsByMember: Record<string, MemberNetSavings> = {};
  const hasAccountTypeByMember: Record<string, { w: boolean; b: boolean; l: boolean }> = {};
  const hasEngine2TypeByMember: Record<string, { w: boolean; b: boolean; l: boolean }> = {};
  const additionalEngine2BalanceByMember: Record<string, number> = {};
  const hasAdditionalEngine2ByMember: Record<string, boolean> = {};

  (memberDepositsList || []).forEach((acc: any) => {
    const mId = acc?.member_id;
    const tId = acc?.deposit_type_id;
    if (!mId) return;

    const isEngine2 = Boolean(tId && engine2PairSet.has(`${mId}::${tId}`));
    if (tId && additionalTypeIds.has(tId) && (isEngine2 || (acc.balance !== undefined && acc.balance !== null))) {
      additionalEngine2BalanceByMember[mId] =
        (additionalEngine2BalanceByMember[mId] || 0) + Number(acc.balance || 0);
      if (isEngine2) hasAdditionalEngine2ByMember[mId] = true;
    }

    if (acc.balance === undefined || acc.balance === null) return;

    const dtObj = acc.deposit_types || typeList.find((t: any) => t.id === acc.deposit_type_id);
    const code = String(dtObj?.code || acc.deposit_type_code || '').toUpperCase();
    const name = String(dtObj?.name || acc.deposit_type_name || '').toLowerCase();
    const netAmt = Number(acc.balance) || 0;

    if (!netSavingsByMember[mId]) {
      netSavingsByMember[mId] = { wajib: 0, belanja: 0, lebaran: 0, total: 0 };
    }
    if (!hasAccountTypeByMember[mId]) {
      hasAccountTypeByMember[mId] = { w: false, b: false, l: false };
    }
    if (!hasEngine2TypeByMember[mId]) {
      hasEngine2TypeByMember[mId] = { w: false, b: false, l: false };
    }

    if (code === 'WAJIB' || code === 'SW' || name.includes('wajib')) {
      netSavingsByMember[mId].wajib += netAmt;
      hasAccountTypeByMember[mId].w = true;
      if (isEngine2) hasEngine2TypeByMember[mId].w = true;
    } else if (code === 'BELANJA' || code === 'SB' || name.includes('belanja')) {
      netSavingsByMember[mId].belanja += netAmt;
      hasAccountTypeByMember[mId].b = true;
      if (isEngine2) hasEngine2TypeByMember[mId].b = true;
    } else if (
      code === 'LEBARAN' ||
      code === 'SL' ||
      code === 'SHR' ||
      name.includes('lebaran') ||
      name.includes('hari raya')
    ) {
      netSavingsByMember[mId].lebaran += netAmt;
      hasAccountTypeByMember[mId].l = true;
      if (isEngine2) hasEngine2TypeByMember[mId].l = true;
    }
  });

  Object.keys(netSavingsByMember).forEach((mId) => {
    const s = netSavingsByMember[mId];
    s.total = s.wajib + s.belanja + s.lebaran;
  });

  // Helper untuk mengidentifikasi transaksi saldo awal cut-off resmi
  const isInitialSavingsCutoffTx = (tx: any): boolean => {
    const desc = (tx.description || '').toLowerCase();
    return desc.includes('saldo awal simpanan') || desc.includes('saldo awal cut-off');
  };

  // Helper untuk mengidentifikasi transaksi gelondongan migrasi / saldo awal
  const isBulkMigrationTx = (tx: any): boolean => {
    const desc = (tx.description || '').toLowerCase();
    const isMigrationDesc =
      desc.includes('migra') ||
      desc.includes('saldo awal') ||
      desc.includes('historical') ||
      desc.includes('one-time');

    const hasExplicitMonth =
      tx.for_month !== null && tx.for_month !== undefined && !isNaN(Number(tx.for_month));
    const isLumpSumAmount = Number(tx.amount) > 210000;

    return (
      isMigrationDesc &&
      (!hasExplicitMonth ||
        (isLumpSumAmount &&
          (desc.includes('saldo awal migrasi sistem') || desc.includes('migrasi saldo awal (as-is)'))))
    );
  };

  // Cek apakah akun simpanan anggota sudah memiliki rincian bulanan (breakdown mutasi)
  const hasBreakdownSet = new Set<string>();
  if (transactions) {
    transactions.forEach((tx: any) => {
      const { memberId: mId, depositTypeId: tId } = parseTxInfo(tx);
      if (!mId) return;
      const key = `${mId}_${tId}`;

      const desc = (tx.description || '').toLowerCase();
      const isBreakdown =
        tx.transaction_type === 'deposit' &&
        tx.for_month !== null &&
        tx.for_month !== undefined &&
        tx.for_year !== null &&
        tx.for_year !== undefined &&
        (desc.includes('setoran matriks') || !isBulkMigrationTx(tx));

      if (isBreakdown) {
        hasBreakdownSet.add(key);
      }
    });
  }

  // Agregasi setoran bulanan dan transaksi anggota
  const isMatrixSettledDescription = (description?: string | null): boolean => {
    const desc = String(description || '').toLowerCase();
    return (
      desc.includes('buku besar') ||
      desc.includes('setoran rutin') ||
      desc.includes('matriks')
    );
  };

  interface MonthlyPaymentDetail {
    w: number;
    b: number;
    l: number;
    ref_w?: string;
    ref_b?: string;
    ref_l?: string;
    notes_w?: string;
    notes_b?: string;
    notes_l?: string;
    matrix_w?: boolean;
    matrix_b?: boolean;
    matrix_l?: boolean;
    paid_w?: boolean;
    paid_b?: boolean;
    paid_l?: boolean;
  }
  // Keyed by member_id, then by column index (0..11) matching periods[0..11]
  const paymentsByMember: Record<string, Record<number, MonthlyPaymentDetail>> = {};
  const withdrawalsByMember: Record<string, Record<number, { w: number; b: number; l: number }>> = {};

  // Saldo bawaan pra-jendela 12 bulan atau Saldo Awal Cut-Off utuh
  const openingBalances: Record<string, { w: number; b: number; l: number }> = {};

  const memberTxs: Record<
    string,
    Array<{ year: number; month: number; periodIndex: number; type: string; amt: number; tId: string }>
  > = {};

  const billedMonthsW = new Set<number>();
  const billedMonthsB = new Set<number>();
  const billedMonthsL = new Set<number>();

  // 2A. Petakan Engine 2 monthly_summary_json terlebih dahulu
  (memberDepositsList || []).forEach((acc: any) => {
    const mId = acc?.member_id;
    const tId = acc?.deposit_type_id;
    if (!mId || !tId || !engine2PairSet.has(`${mId}::${tId}`)) return;

    const dtObj = acc.deposit_types || typeList.find((t: any) => t.id === tId);
    const code = String(dtObj?.code || acc.deposit_type_code || '').toUpperCase();
    const name = String(dtObj?.name || acc.deposit_type_name || '').toLowerCase();

    const isWajib = wajibTypeIds.has(tId) || tId === wajibId || code === 'WAJIB' || code === 'SW' || name.includes('wajib');
    const isBelanja = belanjaTypeIds.has(tId) || tId === belanjaId || code === 'BELANJA' || code === 'SB' || name.includes('belanja');
    const isLebaran =
      lebaranTypeIds.has(tId) ||
      tId === lebaranId ||
      code === 'LEBARAN' ||
      code === 'SL' ||
      code === 'SHR' ||
      name.includes('lebaran') ||
      name.includes('hari raya');

    if (!isWajib && !isBelanja && !isLebaran) return;
    if (!openingBalances[mId]) {
      openingBalances[mId] = { w: 0, b: 0, l: 0 };
    }

    const monthlySummary = parseMonthlySummary(acc.monthly_summary ?? acc.monthly_summary_json);
    for (const [pKey, bucket] of Object.entries(monthlySummary)) {
      const parsedP = parseEngine2PeriodKey(pKey);
      if (!parsedP) continue;

      const netBucket = Number(bucket.in || 0) - Number(bucket.out || 0);
      const isOpeningRef = isEngine2OpeningBucket(bucket);
      const isBeforeCutoffPeriod = cutoffInfo !== null && parsedP.periodIndex < cutoffInfo.periodIndex;
      const isBeforeWindowPeriod = cutoffInfo === null && parsedP.periodIndex < windowStartIndex;

      if (isOpeningRef || isBeforeCutoffPeriod || isBeforeWindowPeriod) {
        if (isWajib) openingBalances[mId].w += netBucket;
        if (isBelanja) openingBalances[mId].b += netBucket;
        if (isLebaran) openingBalances[mId].l += netBucket;
        continue;
      }

      const colIdx = periods.findIndex((p) => p.periodIndex === parsedP.periodIndex);
      if (colIdx < 0 || colIdx >= 12) continue;

      if (bucket.out > 0) {
        if (!withdrawalsByMember[mId]) withdrawalsByMember[mId] = {};
        if (!withdrawalsByMember[mId][colIdx]) withdrawalsByMember[mId][colIdx] = { w: 0, b: 0, l: 0 };
        if (isWajib) withdrawalsByMember[mId][colIdx].w += bucket.out;
        if (isBelanja) withdrawalsByMember[mId][colIdx].b += bucket.out;
        if (isLebaran) withdrawalsByMember[mId][colIdx].l += bucket.out;
      }

      if (bucket.in > 0 || bucket.paid) {
        if (!paymentsByMember[mId]) paymentsByMember[mId] = {};
        if (!paymentsByMember[mId][colIdx]) paymentsByMember[mId][colIdx] = { w: 0, b: 0, l: 0 };
        const latestRef =
          bucket.refs && bucket.refs.length > 0 ? bucket.refs[bucket.refs.length - 1] : undefined;

        if (isWajib) {
          paymentsByMember[mId][colIdx].w += bucket.in;
          if (latestRef) paymentsByMember[mId][colIdx].ref_w = latestRef;
          if (bucket.paid) {
            paymentsByMember[mId][colIdx].matrix_w = true;
            paymentsByMember[mId][colIdx].paid_w = true;
          }
          billedMonthsW.add(colIdx);
        }
        if (isBelanja) {
          paymentsByMember[mId][colIdx].b += bucket.in;
          if (latestRef) paymentsByMember[mId][colIdx].ref_b = latestRef;
          if (bucket.paid) {
            paymentsByMember[mId][colIdx].matrix_b = true;
            paymentsByMember[mId][colIdx].paid_b = true;
          }
          billedMonthsB.add(colIdx);
        }
        if (isLebaran) {
          paymentsByMember[mId][colIdx].l += bucket.in;
          if (latestRef) paymentsByMember[mId][colIdx].ref_l = latestRef;
          if (bucket.paid) {
            paymentsByMember[mId][colIdx].matrix_l = true;
            paymentsByMember[mId][colIdx].paid_l = true;
          }
          billedMonthsL.add(colIdx);
        }
      }
    }
  });

  if (transactions) {
    transactions.forEach((tx: any) => {
      const { memberId: mId, depositTypeId: tId } = parseTxInfo(tx);
      if (!mId) return;
      if (tId && engine2PairSet.has(`${mId}::${tId}`)) return;
      const amt = Number(tx.amount) || 0;
      const key = `${mId}_${tId}`;

      const isCutoffOpening = isInitialSavingsCutoffTx(tx);
      const isBulk = isBulkMigrationTx(tx);
      const hasBreakdown = hasBreakdownSet.has(key);

      // Jika bukan mode cut-off saldo awal dan rincian bulanan sudah ada, singkirkan transaksi gelondongan awal migrasi agar tidak terhitung dua kali
      if (!isCutoffOpening && cutoffInfo === null && isBulk && hasBreakdown) {
        return;
      }

      let txYear = 0;
      let txMonth = -1; // 0-indexed: 0 = Jan .. 11 = Des

      if (tx.for_year !== null && tx.for_year !== undefined && !isNaN(Number(tx.for_year))) {
        txYear = Number(tx.for_year);
      } else if (tx.created_at) {
        txYear = new Date(tx.created_at).getFullYear();
      } else {
        txYear = new Date().getFullYear();
      }

      if (tx.for_month !== null && tx.for_month !== undefined && !isNaN(Number(tx.for_month))) {
        const rawM = Number(tx.for_month);
        txMonth = rawM >= 1 && rawM <= 12 ? rawM - 1 : rawM;
      } else if (tx.created_at) {
        txMonth = new Date(tx.created_at).getMonth();
      } else {
        txMonth = new Date().getMonth();
      }

      const txPeriodIndex = txYear * 12 + (txMonth + 1);

      if (!memberTxs[mId]) memberTxs[mId] = [];
      memberTxs[mId].push({ year: txYear, month: txMonth, periodIndex: txPeriodIndex, type: tx.transaction_type, amt, tId });

      if (!openingBalances[mId]) {
        openingBalances[mId] = { w: 0, b: 0, l: 0 };
      }

      const isWajib = wajibTypeIds.has(tId) || tId === wajibId;
      const isBelanja = belanjaTypeIds.has(tId) || tId === belanjaId;
      const isLebaran = lebaranTypeIds.has(tId) || tId === lebaranId;
      const hasExplicitMonth = tx.for_month !== null && tx.for_month !== undefined && !isNaN(Number(tx.for_month));

      // 1A. Mode Cut-Off Saldo Awal Utuh:
      // Transaksi Saldo Awal Simpanan / migrasi gelondongan masuk utuh ke openingBalance (tidak diurai mundur)
      if (
        isCutoffOpening ||
        (cutoffInfo !== null &&
          (isBulk || (tx.transaction_type === 'deposit' && !hasExplicitMonth && txPeriodIndex <= cutoffInfo.periodIndex))) ||
        (cutoffInfo === null && isBulk && !hasBreakdown && !hasExplicitMonth)
      ) {
        if (tx.transaction_type === 'deposit') {
          if (isWajib) openingBalances[mId].w += amt;
          if (isBelanja) openingBalances[mId].b += amt;
          if (isLebaran) openingBalances[mId].l += amt;
        } else if (tx.transaction_type === 'withdrawal') {
          if (isWajib) openingBalances[mId].w -= amt;
          if (isBelanja) openingBalances[mId].b -= amt;
          if (isLebaran) openingBalances[mId].l -= amt;
        }
        return;
      }

      // Jika mode Cut-Off aktif dan transaksi berada sebelum bulan cut-off, abaikan dari sel bulanan (sudah terangkum di Saldo Awal)
      if (cutoffInfo !== null && txPeriodIndex < cutoffInfo.periodIndex) {
        return;
      }

      // 1B. Akumulasi ke Saldo Bawaan (Opening Balance) jika transaksi terjadi sebelum jendela 12 bulan (mode tanpa cut-off)
      if (cutoffInfo === null && txPeriodIndex < windowStartIndex) {
        if (tx.transaction_type === 'deposit') {
          if (isWajib) openingBalances[mId].w += amt;
          if (isBelanja) openingBalances[mId].b += amt;
          if (isLebaran) openingBalances[mId].l += amt;
        } else if (tx.transaction_type === 'withdrawal') {
          if (isWajib) openingBalances[mId].w -= amt;
          if (isBelanja) openingBalances[mId].b -= amt;
          if (isLebaran) openingBalances[mId].l -= amt;
        }
        return;
      }

      // 2. Transaksi dalam jendela 12 bulan (dan >= cutoffPeriodIndex jika mode cut-off aktif)
      const colIdx = periods.findIndex((p) => p.periodIndex === txPeriodIndex);

      if (colIdx >= 0 && colIdx < 12) {
        if (tx.transaction_type === 'withdrawal') {
          if (!withdrawalsByMember[mId]) withdrawalsByMember[mId] = {};
          if (!withdrawalsByMember[mId][colIdx]) withdrawalsByMember[mId][colIdx] = { w: 0, b: 0, l: 0 };
          if (isWajib) withdrawalsByMember[mId][colIdx].w += amt;
          if (isBelanja) withdrawalsByMember[mId][colIdx].b += amt;
          if (isLebaran) withdrawalsByMember[mId][colIdx].l += amt;
        } else if (tx.transaction_type === 'deposit') {
          const isRoutineMonthly = hasExplicitMonth && !isBulk && !isCutoffOpening;
          if (isRoutineMonthly) {
            if (!paymentsByMember[mId]) paymentsByMember[mId] = {};
            if (!paymentsByMember[mId][colIdx]) paymentsByMember[mId][colIdx] = { w: 0, b: 0, l: 0 };
            const isMatrixTx = isMatrixSettledDescription(tx.description);

            if (isWajib) {
              paymentsByMember[mId][colIdx].w += amt;
              if (tx.reference_no) paymentsByMember[mId][colIdx].ref_w = tx.reference_no;
              if (tx.notes) paymentsByMember[mId][colIdx].notes_w = tx.notes;
              if (isMatrixTx) paymentsByMember[mId][colIdx].matrix_w = true;
              billedMonthsW.add(colIdx);
            }
            if (isBelanja) {
              paymentsByMember[mId][colIdx].b += amt;
              if (tx.reference_no) paymentsByMember[mId][colIdx].ref_b = tx.reference_no;
              if (tx.notes) paymentsByMember[mId][colIdx].notes_b = tx.notes;
              if (isMatrixTx) paymentsByMember[mId][colIdx].matrix_b = true;
              billedMonthsB.add(colIdx);
            }
            if (isLebaran) {
              paymentsByMember[mId][colIdx].l += amt;
              if (tx.reference_no) paymentsByMember[mId][colIdx].ref_l = tx.reference_no;
              if (tx.notes) paymentsByMember[mId][colIdx].notes_l = tx.notes;
              if (isMatrixTx) paymentsByMember[mId][colIdx].matrix_l = true;
              billedMonthsL.add(colIdx);
            }
          }
        }
      }
    });
  }

  const { getRateForPeriod } = buildSavingsRateResolver(rateTiers, typeList);
  const currentPeriod = periods[periods.length - 1] || {
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1
  };
  const targetWajib = getRateForPeriod('WAJIB', currentPeriod.year, currentPeriod.month);
  const targetBelanja = getRateForPeriod('BELANJA', currentPeriod.year, currentPeriod.month);
  const targetLebaran = getRateForPeriod('LEBARAN', currentPeriod.year, currentPeriod.month);

  // 4. Susun baris untuk setiap anggota yang eligible
  // PENTING: Jangan buang anggota yang belum memiliki transaksi di tahun tersebut!
  const results: ComplianceMatrixRow[] = eligibleMembers.map((m: any) => {
    const monthsData: (ComplianceMonthData | null)[] = [];
    let expectedCount = 0;
    let paidCount = 0;

    const joinDateStr = m.tgl_awal_anggota || m.created_at;
    const joinDate = joinDateStr ? new Date(joinDateStr) : new Date(0);
    const joinMonth = isNaN(joinDate.getMonth()) ? 0 : joinDate.getMonth();
    const joinYear = isNaN(joinDate.getFullYear()) ? currentYear : joinDate.getFullYear();
    const joinPeriodIndex = joinYear * 12 + (joinMonth + 1);

    // Saldo bawaan pra-jendela atau Saldo Awal Cut-Off anggota
    const openBal = openingBalances[m.id] || { w: 0, b: 0, l: 0 };
    const priorSummary: PriorBalanceSummary = {
      wajib: openBal.w,
      belanja: openBal.b,
      lebaran: openBal.l,
      total: openBal.w + openBal.b + openBal.l,
    };

    // Deteksi transaksi dan status sisa parsial anggota pada 12 kolom periode ini
    let lastPaidColW = -1;
    let hasPartialW = false;
    let partialColW = -1;

    let lastPaidColB = -1;
    let hasPartialB = false;
    let partialColB = -1;

    let lastPaidColL = -1;
    let hasPartialL = false;
    let partialColL = -1;

    for (let k = 0; k < 12; k++) {
      const pk = paymentsByMember[m.id]?.[k];
      const pPeriod = periods[k];
      if (pk) {
        if (pk.w > 0) {
          lastPaidColW = k;
          const rateW = getRateForPeriod('WAJIB', pPeriod.year, pPeriod.month);
          if (rateW > 0 && pk.w < rateW && !pk.matrix_w) {
            hasPartialW = true;
            partialColW = k;
          }
        }
        if (pk.b > 0) {
          lastPaidColB = k;
          const rateB = getRateForPeriod('BELANJA', pPeriod.year, pPeriod.month);
          if (rateB > 0 && pk.b < rateB && !pk.matrix_b) {
            hasPartialB = true;
            partialColB = k;
          }
        }
        if (pk.l > 0) {
          lastPaidColL = k;
          const rateL = resolveMemberSavingsRate(m.id, 'LEBARAN', pPeriod.year, pPeriod.month, {
            globalTiers: rateTiers,
            depositTypes: typeList,
            memberLebaranRates
          });
          if (rateL > 0 && pk.l < rateL && !pk.matrix_l) {
            hasPartialL = true;
            partialColL = k;
          }
        }
      }
    }

    // Running cumulative balance yang mengalir dari priorSummary / opening balance
    let runningCumW = priorSummary.wajib;
    let runningCumB = priorSummary.belanja;
    let runningCumL = priorSummary.lebaran;

    const isMemberSuspended = (m.membership_status || '').toUpperCase() === 'SUSPENDED';
    let suspendedStartPeriodIndex = 0;
    if (isMemberSuspended && m.suspended_at) {
      const suspDate = new Date(m.suspended_at);
      if (!isNaN(suspDate.getTime())) {
        suspendedStartPeriodIndex = suspDate.getFullYear() * 12 + (suspDate.getMonth() + 1);
      }
    }

    for (let i = 0; i < 12; i++) {
      const colPeriod = periods[i];
      const isBeforeJoin = colPeriod.periodIndex < joinPeriodIndex;
      const isBeforeCutoff = cutoffInfo !== null && colPeriod.periodIndex < cutoffInfo.periodIndex;
      const isFuture = !isRolling && colPeriod.periodIndex > (currentYear * 12 + currentMonth1Based);
      const isFrozenPeriod =
        isMemberSuspended &&
        colPeriod.periodIndex >= suspendedStartPeriodIndex &&
        colPeriod.periodIndex <= (currentYear * 12 + currentMonth1Based);

      const p = paymentsByMember[m.id]?.[i] || { w: 0, b: 0, l: 0 };
      const wDraw = withdrawalsByMember[m.id]?.[i] || { w: 0, b: 0, l: 0 };
      const hasAnyPayment = p.w > 0 || p.b > 0 || p.l > 0;

      // Akumulasikan setoran bulan ini dan kurangkan penarikan ke running balance
      runningCumW += p.w - wDraw.w;
      runningCumB += p.b - wDraw.b;
      runningCumL += p.l - wDraw.l;

      if (isFuture && !hasAnyPayment) {
        monthsData.push(null);
      } else if (isBeforeCutoff) {
        const coveredItem: SavingsSubItem = {
          status: 'covered_by_opening',
          amount: 0,
          notes: 'Sudah tercakup dalam Saldo Awal',
        };
        monthsData.push({
          w: 0,
          b: 0,
          l: 0,
          bal_w: runningCumW,
          bal_b: runningCumB,
          bal_l: runningCumL,
          cum_w: runningCumW,
          cum_b: runningCumB,
          cum_l: runningCumL,
          isOpeningBalanceMonth: i === 0,
          isBeforeCutoff: true,
          wajib: { ...coveredItem },
          belanja: { ...coveredItem },
          lebaran: { ...coveredItem },
        });
      } else if (isBeforeJoin && !hasAnyPayment) {
        monthsData.push(null);
      } else {
        // Resolusi tarif dinamis berjenjang untuk periode kolom i
        const applicableTariffW = getRateForPeriod('WAJIB', colPeriod.year, colPeriod.month);
        const applicableTariffB = getRateForPeriod('BELANJA', colPeriod.year, colPeriod.month);
        const applicableTariffL = resolveMemberSavingsRate(m.id, 'LEBARAN', colPeriod.year, colPeriod.month, {
          globalTiers: rateTiers,
          depositTypes: typeList,
          memberLebaranRates
        });

        // Evaluasi status bulan untuk WAJIB
        const isPostAllocationW = hasPartialW && i > partialColW;
        const isUnbilledW = isFuture || isPostAllocationW || (
          colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based) &&
          i > lastPaidColW &&
          (!billedMonthsW.has(i) || colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based))
        );
        let statusW: SavingsSubItem['status'];
        let amtW = p.w;

        if (
          (p.w >= applicableTariffW && applicableTariffW > 0) ||
          (p.w > 0 && Boolean(p.matrix_w)) ||
          Boolean(p.paid_w)
        ) {
          statusW = 'paid';
          amtW = p.w;
        } else if (p.w > 0) {
          statusW = 'partial';
          amtW = p.w;
        } else if (isBeforeJoin) {
          statusW = 'not_applicable';
          amtW = 0;
        } else if (isFrozenPeriod) {
          statusW = 'frozen';
          amtW = 0;
        } else if (isUnbilledW) {
          statusW = 'unbilled';
          amtW = 0;
        } else {
          statusW = 'unpaid';
          amtW = applicableTariffW;
        }

        const wajibItem: SavingsSubItem = {
          status: statusW,
          amount: amtW,
          ...(statusW === 'partial' ? { targetAmount: applicableTariffW } : {}),
          ...(p.ref_w ? { reference_no: p.ref_w } : {}),
          ...(p.notes_w ? { notes: p.notes_w } : {}),
        };

        // Evaluasi status bulan untuk BELANJA
        const isPostAllocationB = hasPartialB && i > partialColB;
        const isUnbilledB = isFuture || isPostAllocationB || (
          colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based) &&
          i > lastPaidColB &&
          (!billedMonthsB.has(i) || colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based))
        );
        let statusB: SavingsSubItem['status'];
        let amtB = p.b;

        if (
          (p.b >= applicableTariffB && applicableTariffB > 0) ||
          (p.b > 0 && Boolean(p.matrix_b)) ||
          Boolean(p.paid_b)
        ) {
          statusB = 'paid';
          amtB = p.b;
        } else if (p.b > 0) {
          statusB = 'partial';
          amtB = p.b;
        } else if (isBeforeJoin) {
          statusB = 'not_applicable';
          amtB = 0;
        } else if (isFrozenPeriod) {
          statusB = 'frozen';
          amtB = 0;
        } else if (isUnbilledB) {
          statusB = 'unbilled';
          amtB = 0;
        } else {
          statusB = 'unpaid';
          amtB = applicableTariffB;
        }

        const belanjaItem: SavingsSubItem = {
          status: statusB,
          amount: amtB,
          ...(statusB === 'partial' ? { targetAmount: applicableTariffB } : {}),
          ...(p.ref_b ? { reference_no: p.ref_b } : {}),
          ...(p.notes_b ? { notes: p.notes_b } : {}),
        };

        // Evaluasi status bulan untuk LEBARAN
        const isPostAllocationL = hasPartialL && i > partialColL;
        const isUnbilledL = isFuture || isPostAllocationL || (
          colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based) &&
          i > lastPaidColL &&
          (!billedMonthsL.has(i) || colPeriod.periodIndex >= (currentYear * 12 + currentMonth1Based))
        );
        let statusL: SavingsSubItem['status'];
        let amtL = p.l;

        if (
          (p.l >= applicableTariffL && applicableTariffL > 0) ||
          (p.l > 0 && Boolean(p.matrix_l)) ||
          Boolean(p.paid_l)
        ) {
          statusL = 'paid';
          amtL = p.l;
        } else if (p.l > 0) {
          statusL = 'partial';
          amtL = p.l;
        } else if (isBeforeJoin) {
          statusL = 'not_applicable';
          amtL = 0;
        } else if (isFrozenPeriod) {
          statusL = 'frozen';
          amtL = 0;
        } else if (isUnbilledL) {
          statusL = 'unbilled';
          amtL = 0;
        } else {
          statusL = 'unpaid';
          amtL = applicableTariffL;
        }

        const lebaranItem: SavingsSubItem = {
          status: statusL,
          amount: amtL,
          ...(statusL === 'partial' ? { targetAmount: applicableTariffL } : {}),
          ...(p.ref_l ? { reference_no: p.ref_l } : {}),
          ...(p.notes_l ? { notes: p.notes_l } : {}),
        };

        monthsData.push({
          ...p,
          bal_w: runningCumW,
          bal_b: runningCumB,
          bal_l: runningCumL,
          cum_w: runningCumW,
          cum_b: runningCumB,
          cum_l: runningCumL,
          isOpeningBalanceMonth: i === 0,
          wajib: wajibItem,
          belanja: belanjaItem,
          lebaran: lebaranItem,
        });

        if (wajibItem.status !== 'not_applicable' && wajibItem.status !== 'unbilled' && wajibItem.status !== 'covered_by_opening' && wajibItem.status !== 'frozen') {
          expectedCount += 1;
          if (wajibItem.status === 'paid') paidCount += 1;
        }
        if (belanjaItem.status !== 'not_applicable' && belanjaItem.status !== 'unbilled' && belanjaItem.status !== 'covered_by_opening' && belanjaItem.status !== 'frozen') {
          expectedCount += 1;
          if (belanjaItem.status === 'paid') paidCount += 1;
        }
        if (lebaranItem.status !== 'not_applicable' && lebaranItem.status !== 'unbilled' && lebaranItem.status !== 'covered_by_opening' && lebaranItem.status !== 'frozen') {
          expectedCount += 1;
          if (lebaranItem.status === 'paid') paidCount += 1;
        }
      }
    }

    const compliance = expectedCount > 0 ? Math.round((paidCount / expectedCount) * 100) : 100;

    // Hitung posisi saldo kas riil netto (gabungkan view & kalkulasi langsung log transaksi per komponen)
    const memberTxList = memberTxs[m.id] || [];
    let fallbackWajib = 0;
    let fallbackBelanja = 0;
    let fallbackLebaran = 0;

    for (const t of memberTxList) {
      const isWajib = wajibTypeIds.has(t.tId) || t.tId === wajibId;
      const isBelanja = belanjaTypeIds.has(t.tId) || t.tId === belanjaId;
      const isLebaran = lebaranTypeIds.has(t.tId) || t.tId === lebaranId;

      const amt = Math.abs(t.amt);
      if (t.type === 'deposit') {
        if (isWajib) fallbackWajib += amt;
        if (isBelanja) fallbackBelanja += amt;
        if (isLebaran) fallbackLebaran += amt;
      } else if (t.type === 'withdrawal') {
        if (isWajib) fallbackWajib -= amt;
        if (isBelanja) fallbackBelanja -= amt;
        if (isLebaran) fallbackLebaran -= amt;
      }
    }

    const viewNet = netSavingsByMember[m.id];
    const hasAccFlags = hasAccountTypeByMember[m.id];
    const hasE2Flags = hasEngine2TypeByMember[m.id];
    const resolvedWajib = hasE2Flags?.w
      ? (viewNet?.wajib ?? 0)
      : hasAccFlags?.w && viewNet
        ? Math.max(viewNet.wajib, fallbackWajib)
        : viewNet
          ? Math.max(viewNet.wajib, fallbackWajib)
          : fallbackWajib;
    const resolvedBelanja = hasE2Flags?.b
      ? (viewNet?.belanja ?? 0)
      : hasAccFlags?.b && viewNet
        ? Math.max(viewNet.belanja, fallbackBelanja)
        : viewNet
          ? Math.max(viewNet.belanja, fallbackBelanja)
          : fallbackBelanja;
    const resolvedLebaran = hasE2Flags?.l
      ? (viewNet?.lebaran ?? 0)
      : hasAccFlags?.l && viewNet
        ? Math.max(viewNet.lebaran, fallbackLebaran)
        : viewNet
          ? Math.max(viewNet.lebaran, fallbackLebaran)
          : fallbackLebaran;
    const netSavings: MemberNetSavings = {
      wajib: resolvedWajib,
      belanja: resolvedBelanja,
      lebaran: resolvedLebaran,
      total: resolvedWajib + resolvedBelanja + resolvedLebaran,
    };

    let additionalSavingsBalance = additionalEngine2BalanceByMember[m.id] || 0;
    if (!hasAdditionalEngine2ByMember[m.id]) {
      let fallbackAdditional = 0;
      for (const t of memberTxs[m.id] || []) {
        if (!additionalTypeIds.has(t.tId)) continue;
        const amt = Math.abs(Number(t.amt || 0));
        fallbackAdditional += t.type === 'withdrawal' ? -amt : amt;
      }
      if (fallbackAdditional !== 0 && additionalSavingsBalance === 0) {
        additionalSavingsBalance = fallbackAdditional;
      }
    }

    const rowOrigin: DataOrigin =
      memberDepositOriginByMember.get(m.id) === 'D1_LIVE' || getDataOrigin(m) === 'D1_LIVE'
        ? 'D1_LIVE'
        : 'INDEXEDDB_CACHE';

    return markDataOrigin(
      {
        member_id: m.id,
        nomor_referensi: m.nomor_referensi ?? null,
        nrp: m.nrp,
        nama: m.nama,
        satker: m.satker ?? null,
        status: m.status,
        membership_status: m.membership_status,
        suspended_at: m.suspended_at ?? null,
        suspension_reason: m.suspension_reason ?? null,
        pokokLunas: pokokPaidByMember.has(m.id),
        pokokBalance: openingPokokByMember[m.id] || 0,
        compliance,
        balances: { w: 0, b: 0, l: 0 },
        openingBalance: openBal,
        priorSummary,
        cutoffDate: cutoffInfo?.dateStr || null,
        cutoffYear: cutoffInfo?.year || null,
        cutoffMonth: cutoffInfo?.month || null,
        cutoffPeriodIndex: cutoffInfo?.periodIndex || null,
        periods,
        months: monthsData,
        created_at: m.created_at,
        tgl_awal_anggota: m.tgl_awal_anggota || m.created_at,
        netSavings,
        additionalSavingsBalance,
      },
      rowOrigin
    );
  });

  return {
    rows: results,
    targets: {
      wajib: targetWajib,
      belanja: targetBelanja,
      lebaran: targetLebaran,
    },
    rateTiers,
    periods,
    windowStartIndex: cutoffIndex,
    cutoffIndex,
    cutoffDate: cutoffInfo?.dateStr || null,
    cutoffYear: cutoffInfo?.year || null,
    cutoffMonth: cutoffInfo?.month || null,
    cutoffPeriodIndex: cutoffInfo?.periodIndex || null,
  };
}

export interface ImportSavingsMatrixLedgerResult {
  success: boolean;
  totalMembers: number;
  totalTransactions: number;
  totalSuccess?: number;
  totalFailed?: number;
  errorList?: string[];
  errors?: string[];
}

export interface ImportSavingsMatrixProgress {
  processed: number;
  total: number;
  percent: number;
  currentMember?: string;
  memberIndex?: number;
  totalMembers?: number;
  message?: string;
}

/**
 * Menyinkronkan mutasi bulanan hasil parsing matriks simpanan Excel ke tabel deposit_transactions.
 * Dilengkapi isolasi pemrosesan per anggota (try-catch), auto-provisioning akun rekening member_deposits,
 * pembersihan mutasi lama/migrasi gelondongan, dan chunking massal maksimal 100 baris per request.
 */
export async function importSavingsMatrixLedger(
  depositTypeCode: 'WAJIB' | 'BELANJA' | 'LEBARAN',
  mutations: ParsedMonthlyDeposit[],
  onProgress?: (progress: ImportSavingsMatrixProgress) => void
): Promise<ImportSavingsMatrixLedgerResult> {
  const errorList: string[] = [];

  if (!mutations || mutations.length === 0) {
    return {
      success: true,
      totalMembers: 0,
      totalTransactions: 0,
      totalSuccess: 0,
      totalFailed: 0,
      errorList: [],
      errors: []
    };
  }

  try {
    // 1. Resolusi Deposit Type ID dari /api/deposits?view=all
    let dTypes: any[] = [];
    let existingAccounts: any[] = [];
    try {
      const depositsResp = await apiFetch<{ types?: any[]; accounts?: any[] }>(
        '/api/deposits?view=all',
        { method: 'GET' }
      );
      dTypes = Array.isArray(depositsResp?.types) ? depositsResp.types : [];
      existingAccounts = Array.isArray(depositsResp?.accounts) ? depositsResp.accounts : [];
    } catch (dtErr: any) {
      const msg = 'Gagal memuat tipe simpanan: ' + (dtErr?.message || String(dtErr));
      return {
        success: false,
        totalMembers: 0,
        totalTransactions: 0,
        totalSuccess: 0,
        totalFailed: 0,
        errorList: [msg],
        errors: [msg]
      };
    }

    if (!dTypes || dTypes.length === 0) {
      const msg = 'Gagal memuat tipe simpanan: Data deposit_types kosong';
      return {
        success: false,
        totalMembers: 0,
        totalTransactions: 0,
        totalSuccess: 0,
        totalFailed: 0,
        errorList: [msg],
        errors: [msg]
      };
    }

    let targetType: DepositTypeItem | undefined;
    if (depositTypeCode === 'WAJIB') {
      targetType = matchDepositType(dTypes, ['WAJIB', 'SW'], ['wajib']);
    } else if (depositTypeCode === 'BELANJA') {
      targetType = matchDepositType(dTypes, ['BELANJA', 'SB'], ['belanja']);
    } else if (depositTypeCode === 'LEBARAN') {
      targetType = matchDepositType(dTypes, ['LEBARAN', 'SL'], ['lebaran', 'hari raya']);
    }

    if (!targetType) {
      const msg = `Tipe simpanan "${depositTypeCode}" tidak ditemukan dalam database.`;
      return {
        success: false,
        totalMembers: 0,
        totalTransactions: 0,
        totalSuccess: 0,
        totalFailed: 0,
        errorList: [msg],
        errors: [msg]
      };
    }

    // 2. Resolusi Master Anggota dari /api/members
    const uniqueNrps = Array.from(
      new Set(mutations.map(m => String(m.nrp || '').trim()).filter(Boolean))
    );

    let allMembers: any[] = [];
    try {
      const membersResp = await apiFetch<{ members?: any[] }>('/api/members', { method: 'GET' });
      allMembers = Array.isArray(membersResp?.members) ? membersResp.members : [];
    } catch (mErr: any) {
      const msg = 'Gagal memuat data anggota: ' + (mErr?.message || String(mErr));
      return {
        success: false,
        totalMembers: 0,
        totalTransactions: 0,
        totalSuccess: 0,
        totalFailed: 0,
        errorList: [msg],
        errors: [msg]
      };
    }

    const nrpToMemberMap = new Map<string, any>();
    for (const m of allMembers) {
      if (m?.nrp) {
        nrpToMemberMap.set(String(m.nrp).trim().toUpperCase(), m);
      }
    }

    const missingNrps = uniqueNrps.filter(nrp => !nrpToMemberMap.has(nrp.toUpperCase()));
    if (missingNrps.length > 0) {
      errorList.push(`Beberapa NRP tidak ditemukan di database: ${missingNrps.join(', ')}`);
    }

    // Saring mutasi valid (anggota ada di database dan nominal > 0)
    const validMutations = mutations.filter(
      m => nrpToMemberMap.has(String(m.nrp || '').trim().toUpperCase()) && m.amount > 0
    );

    if (validMutations.length === 0) {
      const msg = 'Tidak ada data mutasi yang cocok dengan anggota aktif di sistem.';
      errorList.unshift(msg);
      return {
        success: false,
        totalMembers: 0,
        totalTransactions: 0,
        totalSuccess: 0,
        totalFailed: 0,
        errorList,
        errors: errorList
      };
    }

    // Identifikasi urutan anggota unik yang akan diproses
    const matchedMembers: any[] = [];
    const seenMemberIds = new Set<string>();
    for (const nrp of uniqueNrps) {
      const member = nrpToMemberMap.get(nrp.toUpperCase());
      if (member && !seenMemberIds.has(member.id)) {
        seenMemberIds.add(member.id);
        matchedMembers.push(member);
      }
    }

    const memberIdToDepositId = new Map<string, string>();
    for (const acc of existingAccounts) {
      if (acc?.member_id && acc?.deposit_type_id === targetType.id && acc?.id) {
        memberIdToDepositId.set(acc.member_id, acc.id);
      }
    }

    // 3. Pemrosesan Sequential Member-Grouped Chunking (maks 250 baris transaksi/request)
    //    via POST /api/deposits/import (mode: 'matrix_overwrite') untuk meminimalkan D1 reads/HTTP calls
    const MAX_ROWS_PER_CHUNK = 250;
    const mutationsByNrpUpper = new Map<string, typeof validMutations>();
    for (const m of validMutations) {
      const key = String(m.nrp || '').trim().toUpperCase();
      if (!key) continue;
      const list = mutationsByNrpUpper.get(key) ?? [];
      list.push(m);
      mutationsByNrpUpper.set(key, list);
    }

    interface MemberMatrixBundle {
      member: any;
      depositAccountId?: string;
      transactions: Array<Record<string, any>>;
    }

    const memberBundles: MemberMatrixBundle[] = matchedMembers.map((member) => {
      const memberNrpUpper = String(member.nrp || '').trim().toUpperCase();
      const depositAccountId = memberIdToDepositId.get(member.id);
      const rawMemberMutations = mutationsByNrpUpper.get(memberNrpUpper) ?? [];

      // Deduplikasi mutasi ganda pada (tahun, bulan, opening) dalam satu anggota (baris terakhir menang)
      const dedupedMutMap = new Map<string, (typeof validMutations)[number]>();
      for (const mut of rawMemberMutations) {
        const mutKey = `${mut.year}-${mut.month}-${mut.isOpeningBalance ? 'open' : 'reg'}`;
        dedupedMutMap.set(mutKey, mut);
      }

      const transactions = Array.from(dedupedMutMap.values()).map((m) => {
        const isCutOffOpening = Boolean(m.isOpeningBalance) || (m.year === 2026 && m.month === 2);
        if (isCutOffOpening) {
          return {
            member_id: member.id,
            nrp: member.nrp,
            ...(depositAccountId ? { member_deposit_id: depositAccountId } : {}),
            deposit_type_id: targetType!.id,
            deposit_type_code: depositTypeCode,
            transaction_type: 'deposit',
            amount: Math.round(m.amount),
            for_month: 2,
            for_year: 2026,
            period_month: 2,
            period_year: 2026,
            transaction_date: getEffectivePeriodDateIso(2026, 2),
            description: 'Saldo Awal Cut-Off (s/d Feb 2026)',
            created_at: '2026-03-01T00:00:00.000Z',
          };
        }
        return {
          member_id: member.id,
          nrp: member.nrp,
          ...(depositAccountId ? { member_deposit_id: depositAccountId } : {}),
          deposit_type_id: targetType!.id,
          deposit_type_code: depositTypeCode,
          transaction_type: 'deposit',
          amount: Math.round(m.amount),
          for_month: m.month,
          for_year: m.year,
          period_month: m.month,
          period_year: m.year,
          transaction_date: getEffectivePeriodDateIso(m.year, m.month),
          description: 'Import Matriks Buku Besar Excel',
          created_at: new Date(m.year, m.month - 1, 10).toISOString(),
        };
      });

      return { member, depositAccountId, transactions };
    });

    // Kelompokkan anggota ke dalam chunk berurutan <= 250 baris transaksi tanpa memecah 1 anggota
    const chunks: MemberMatrixBundle[][] = [];
    let currentChunk: MemberMatrixBundle[] = [];
    let currentChunkRows = 0;

    for (const bundle of memberBundles) {
      const rowCount = bundle.transactions.length;
      if (currentChunk.length > 0 && currentChunkRows + rowCount > MAX_ROWS_PER_CHUNK) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentChunkRows = 0;
      }
      currentChunk.push(bundle);
      currentChunkRows += rowCount;
    }
    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
    }

    const totalDedupedTx = memberBundles.reduce((sum, b) => sum + b.transactions.length, 0);
    let totalSuccess = 0;
    let totalFailed = 0;
    let totalTransactions = 0;
    let processedMembers = 0;
    const totalMemberCount = matchedMembers.length;

    for (const chunk of chunks) {
      const lastBundle = chunk[chunk.length - 1];
      const currentMemberName = lastBundle.member.nama || lastBundle.member.nrp;

      if (onProgress) {
        const percent = Math.round((processedMembers / Math.max(1, totalMemberCount)) * 100);
        onProgress({
          processed: totalTransactions,
          total: totalDedupedTx,
          percent,
          currentMember: currentMemberName,
          memberIndex: Math.min(processedMembers + 1, totalMemberCount),
          totalMembers: totalMemberCount,
          message: `Memproses anggota ${processedMembers} / ${totalMemberCount} (${percent}%)...`,
        });
      }

      const chunkMemberIds = chunk.map((b) => b.member.id);
      const chunkAccountIds = chunk
        .map((b) => b.depositAccountId)
        .filter((id): id is string => Boolean(id));
      const chunkTransactions = chunk.flatMap((b) => b.transactions);

      try {
        await apiFetch<{ success?: boolean; importedCount?: number }>('/api/deposits/import', {
          method: 'POST',
          body: JSON.stringify({
            mode: 'matrix_overwrite',
            deposit_type_id: targetType.id,
            deposit_type_code: depositTypeCode,
            overwrite_member_ids: chunkMemberIds,
            ...(chunkAccountIds.length > 0 ? { overwrite_account_ids: chunkAccountIds } : {}),
            record_cash_flow: false,
            rows: chunkTransactions,
          }),
        });

        totalTransactions += chunkTransactions.length;
        totalSuccess += chunk.length;
      } catch (chunkErr: any) {
        if (chunk.length > 1) {
          // Fallback isolasi per anggota hanya ketika chunk multi-anggota gagal
          for (const bundle of chunk) {
            const singleMemberName = bundle.member.nama || bundle.member.nrp;
            try {
              await apiFetch<{ success?: boolean; importedCount?: number }>('/api/deposits/import', {
                method: 'POST',
                body: JSON.stringify({
                  mode: 'matrix_overwrite',
                  deposit_type_id: targetType.id,
                  deposit_type_code: depositTypeCode,
                  overwrite_member_ids: [bundle.member.id],
                  ...(bundle.depositAccountId
                    ? { overwrite_account_ids: [bundle.depositAccountId] }
                    : {}),
                  record_cash_flow: false,
                  rows: bundle.transactions,
                }),
              });
              totalTransactions += bundle.transactions.length;
              totalSuccess += 1;
            } catch (memberErr: any) {
              totalFailed += 1;
              const errMsg = `Gagal memproses anggota ${singleMemberName} (${bundle.member.nrp}): ${memberErr?.message || String(memberErr)}`;
              console.error(errMsg, memberErr);
              errorList.push(errMsg);
            }
          }
        } else {
          totalFailed += 1;
          const errMsg = `Gagal memproses anggota ${chunk[0].member.nama || chunk[0].member.nrp} (${chunk[0].member.nrp}): ${chunkErr?.message || String(chunkErr)}`;
          console.error(errMsg, chunkErr);
          errorList.push(errMsg);
        }
      }

      processedMembers += chunk.length;

      if (onProgress) {
        const percent = Math.round((processedMembers / Math.max(1, totalMemberCount)) * 100);
        onProgress({
          processed: totalTransactions,
          total: totalDedupedTx,
          percent,
          currentMember: currentMemberName,
          memberIndex: processedMembers,
          totalMembers: totalMemberCount,
          message: `Memproses anggota ${processedMembers} / ${totalMemberCount} (${percent}%)...`,
        });
      }
    }

    if (totalSuccess > 0) {
      await invalidateMasterCache('member_deposits');
    }

    return {
      success: totalSuccess > 0,
      totalMembers: totalMemberCount,
      totalTransactions,
      totalSuccess,
      totalFailed,
      errorList,
      errors: errorList.length > 0 ? errorList : undefined
    };
  } catch (err: any) {
    const fatalMsg = 'Terjadi kesalahan saat memproses impor mutasi: ' + (err?.message || String(err));
    return {
      success: false,
      totalMembers: 0,
      totalTransactions: 0,
      totalSuccess: 0,
      totalFailed: 0,
      errorList: [fatalMsg],
      errors: [fatalMsg]
    };
  }
}

export interface PayPrincipalSavingsPayload {
  memberId: string;
  amount: number;
  paymentMethod?: string;
  notes?: string;
}

/**
 * Melakukan pembayaran / pelunasan Simpanan Pokok anggota melalui endpoint D1.
 */
export async function payMemberPrincipalSavings(payload: PayPrincipalSavingsPayload): Promise<{
  success: boolean;
  data?: any;
  error?: string;
}> {
  try {
    const { memberId, amount, paymentMethod = 'cash', notes } = payload;
    if (!memberId) {
      throw new Error('Member ID wajib diisi');
    }
    if (!amount || amount <= 0) {
      throw new Error('Nominal setoran simpanan pokok harus lebih dari 0');
    }

    // 1. Ambil master deposit_types tersinkronisasi & akun simpanan realtime anggota (0 deposit_transactions read)
    const depositsResp = await getRealtimeMemberDeposits(memberId);
    const dTypes = Array.isArray(depositsResp?.types) ? depositsResp.types : [];
    const memberAccounts = Array.isArray(depositsResp?.accounts) ? depositsResp.accounts : [];

    const matchedType = matchDepositType(dTypes, ['POKOK', 'SP'], ['pokok']);
    if (!matchedType?.id) {
      throw new Error('Jenis simpanan pokok tidak ditemukan di master deposit_types.');
    }

    const existingAccount = memberAccounts.find(
      (acc: any) => acc?.member_id === memberId && acc?.deposit_type_id === matchedType.id
    );

    const existingRefs: string[] = [];
    if (existingAccount) {
      const ms = parseMonthlySummary(existingAccount.monthly_summary ?? existingAccount.monthly_summary_json);
      for (const bucket of Object.values(ms)) {
        if (Array.isArray(bucket.refs)) {
          existingRefs.push(...bucket.refs);
        }
      }
    }

    // 2. Hasilkan nomor register KSYYMM-XXXX (read-only + extraCodes dari Engine 2 summary)
    const refNo = await generateNextCompactRegister({
      table: 'deposit_transactions',
      column: 'reference_no',
      prefix: 'KS',
      extraCodes: existingRefs,
    });

    // 3. Catat setoran (auto-provisioning member_deposits ditangani atomik oleh backend)
    const txRes = await apiFetch<{
      success?: boolean;
      transaction?: any;
      updated_deposits?: MemberDeposit[];
      sync_version?: number;
    }>(
      '/api/deposits/transactions',
      {
        method: 'POST',
        body: JSON.stringify({
          ...(existingAccount?.id
            ? { member_deposit_id: existingAccount.id }
            : {
                member_id: memberId,
                deposit_type_id: matchedType.id,
                deposit_type_code: matchedType.code || 'POKOK',
              }),
          transaction_type: 'deposit',
          amount,
          payment_method: paymentMethod || 'cash',
          reference_no: refNo,
          transaction_date: getEffectivePeriodDateIso(null, null),
          description: notes || 'Pelunasan Simpanan Pokok Anggota',
        }),
      }
    );

    await patchMemberDepositsCacheInPlace(txRes?.updated_deposits, txRes?.sync_version);

    return {
      success: true,
      data: txRes?.transaction,
    };
  } catch (err: any) {
    console.error('Error saat pelunasan simpanan pokok:', err);
    return {
      success: false,
      error: err?.message || String(err)
    };
  }
}

