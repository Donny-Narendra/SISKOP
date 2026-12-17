// File: src/services/depositManagementService.ts
// Domain service untuk konfigurasi jenis simpanan, tagihan komitmen bulanan, dan mutasi setoran simpanan

import { apiFetch } from '../lib/apiClient';
import {
  loadSyncedMasterData,
  invalidateMasterCache,
  patchCachedMasterData,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import { markDataOrigin } from '../utils/dataOrigin';
import {
  getRateTiers,
  buildSavingsRateResolver,
  loadSavingsRateConfig,
  clearTierCache,
  normalizeDepositTypeCode,
  getMemberLebaranRates,
  resolveMemberSavingsRate
} from './savingsRateService';
import { getEffectivePeriodDateIso } from '../utils/depositCashFlowFormat';
import {
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  type DepositMonthlySummaryBucket,
  type DepositUsageMode,
  type DepositYearlySummaryBucket,
} from '../shared/engines/depositSummaryEngine';

export type {
  DepositMonthlySummaryBucket,
  DepositUsageMode,
  DepositYearlySummaryBucket,
};

export interface Simpanan {
  id: string;
  anggota_id: string;
  jenis_simpanan: 'pokok' | 'wajib';
  jumlah: number;
  tanggal: string;
}

export interface DepositType {
  id: string;
  code: string;
  name: string;
  frequency_type: 'one_time' | 'once' | 'monthly' | 'yearly' | 'voluntary' | string;
  default_amount: number;
  can_be_withdrawn: boolean;
  usage_mode?: DepositUsageMode;
  is_active: boolean;
  effective_amount?: number;
  rate_source?: 'tier' | 'master';
}

export interface MemberDeposit {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code?: string | null;
  usage_mode?: DepositUsageMode;
  balance?: number;
  total_in_all_time?: number;
  total_out_all_time?: number;
  last_paid_period?: string | null;
  custom_monthly_rate?: number | null;
  status?: 'ACTIVE' | 'CLOSED' | string;
  monthly_summary_json?: string | Record<string, DepositMonthlySummaryBucket>;
  yearly_summary_json?: string | Record<string, DepositYearlySummaryBucket>;
  monthly_summary?: Record<string, DepositMonthlySummaryBucket>;
  yearly_summary?: Record<string, DepositYearlySummaryBucket>;
  deposit_types?: Partial<DepositType>;
  anggota?: {
    id: string;
    nrp?: string;
    nama?: string;
    satker?: string;
    membership_status?: string;
  };
  is_terminated?: boolean;
  created_at?: string;
}

export function parseMonthlySummary(
  raw: unknown
): Record<string, DepositMonthlySummaryBucket> {
  return parseDepositSummaryJson(raw);
}

export function parseYearlySummary(
  raw: unknown
): Record<string, DepositYearlySummaryBucket> {
  return parseDepositYearlySummaryJson(raw);
}

function formatDepositPeriodKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function getAccountMonthlySummary(
  account?: Partial<MemberDeposit> | null
): Record<string, DepositMonthlySummaryBucket> {
  if (!account) return {};
  const preParsed = account.monthly_summary
    ? parseMonthlySummary(account.monthly_summary)
    : {};
  if (Object.keys(preParsed).length > 0) {
    return preParsed;
  }
  return parseMonthlySummary(account.monthly_summary_json);
}

export interface DepositTransaction {
  id: string;
  member_deposit_id: string;
  amount: number;
  for_month?: number;
  for_year?: number;
  transaction_date?: string;
  transaction_type: string;
  description?: string;
  created_at?: string;
}

export interface MonthlyDepositCommitment {
  id?: string;
  member_deposit_id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_name: string;
  commitment_amount: number;
  for_month: number | null;
  for_year: number | null;
  total_paid: number;
  remaining_balance: number;
  status: 'lunas' | 'belum_lunas' | string;
  expected_amount?: number;
  paid_amount?: number;
  anggota?: {
    nama: string;
    nrp: string;
    created_at?: string;
    status?: string;
    membership_status?: string;
  };
}

export async function getDepositTypes(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}): Promise<DepositType[]> {
  const syncRes = await loadSyncedMasterData<DepositType[]>({
    tableName: 'deposit_types',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<{ types?: DepositType[] }>('/api/deposits/types', {
        method: 'GET',
      });
      return (res?.types || []) as DepositType[];
    },
  });

  options?.onSyncMeta?.({
    version: syncRes.version,
    source: syncRes.source,
    syncedAt: syncRes.syncedAt,
  });

  const depositTypes = syncRes.data;

  try {
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth() + 1;
    const tiers = await getRateTiers(undefined, false, {
      prefetchedVersions: options?.prefetchedVersions,
    });
    const { getRateForPeriod, hasActiveTier } = buildSavingsRateResolver(tiers, depositTypes);

    return depositTypes.map((dt) => {
      const codeOrName = dt.code || dt.name || '';
      const resolvedRate = getRateForPeriod(codeOrName, currentYear, currentMonth);
      const isTierActive = hasActiveTier(codeOrName, currentYear, currentMonth);

      return {
        ...dt,
        usage_mode: inferDepositUsageMode(dt.code, dt.usage_mode),
        effective_amount: resolvedRate > 0 ? resolvedRate : dt.default_amount,
        rate_source: isTierActive ? 'tier' : 'master',
      };
    });
  } catch (err) {
    console.warn('Gagal menyinkronkan tarif bertingkat ke deposit_types:', err);
    return depositTypes.map((dt) => ({
      ...dt,
      usage_mode: inferDepositUsageMode(dt.code, dt.usage_mode),
      effective_amount: dt.default_amount,
      rate_source: 'master',
    }));
  }
}

export async function addDepositType(depositType: Omit<DepositType, 'id'>): Promise<DepositType> {
  const { effective_amount: _ea, rate_source: _rs, ...dbPayload } = depositType as any;
  const res = await apiFetch<{ success?: boolean; type: DepositType }>('/api/deposits/types', {
    method: 'POST',
    body: JSON.stringify(dbPayload),
  });
  clearTierCache();
  await invalidateMasterCache('deposit_types');
  return res.type;
}

export async function updateDepositType(id: string, updates: Partial<Omit<DepositType, 'id'>>): Promise<DepositType> {
  const { effective_amount: _ea, rate_source: _rs, ...dbUpdates } = updates as any;
  const res = await apiFetch<{ success?: boolean; type: DepositType }>('/api/deposits/types', {
    method: 'PUT',
    body: JSON.stringify({ id, ...dbUpdates }),
  });
  clearTierCache();
  await invalidateMasterCache('deposit_types');
  return res.type;
}

export async function deleteDepositType(id: string): Promise<void> {
  await apiFetch<{ success?: boolean }>(`/api/deposits/types?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  clearTierCache();
  await invalidateMasterCache('deposit_types');
}

export interface BulkImportDepositTypeItem {
  code: string;
  name: string;
  frequency_type: string;
  default_amount: number;
  can_be_withdrawn: boolean;
  usage_mode?: DepositUsageMode;
  is_active: boolean;
}

export interface BulkImportDepositTypesResult {
  success: boolean;
  imported: number;
  updated: number;
  skipped: number;
  total: number;
}

export async function bulkImportDepositTypes(
  items: BulkImportDepositTypeItem[]
): Promise<BulkImportDepositTypesResult> {
  if (!Array.isArray(items) || items.length === 0) {
    return { success: true, imported: 0, updated: 0, skipped: 0, total: 0 };
  }

  const res = await apiFetch<BulkImportDepositTypesResult>('/api/deposit-types/bulk-import', {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
  clearTierCache();
  await invalidateMasterCache('deposit_types');
  return {
    success: Boolean(res?.success ?? true),
    imported: Number(res?.imported ?? 0),
    updated: Number(res?.updated ?? 0),
    skipped: Number(res?.skipped ?? 0),
    total: Number(res?.total ?? items.length),
  };
}

const recentlyPatchedMemberDepositIds = new Set<string>();

export async function patchMemberDepositsCacheInPlace(
  updatedDeposits: MemberDeposit[] | undefined,
  syncVersion?: number
): Promise<boolean> {
  if (!Array.isArray(updatedDeposits) || updatedDeposits.length === 0) {
    await invalidateMasterCache('member_deposits');
    return false;
  }

  const byId = new Map<string, MemberDeposit>();
  for (const dep of updatedDeposits) {
    if (dep && dep.id) {
      byId.set(dep.id, dep);
      recentlyPatchedMemberDepositIds.add(dep.id);
    }
  }

  if (byId.size === 0) {
    await invalidateMasterCache('member_deposits');
    return false;
  }

  const patched = await patchCachedMasterData<MemberDeposit[]>(
    'member_deposits',
    (currentData) => {
      const list = Array.isArray(currentData) ? currentData : [];
      const seen = new Set<string>();
      const next: MemberDeposit[] = list.map((item) => {
        const replacement = byId.get(item.id);
        if (replacement) {
          seen.add(item.id);
          return markDataOrigin({ ...replacement }, 'D1_LIVE');
        }
        return item;
      });
      for (const [id, replacement] of byId.entries()) {
        if (!seen.has(id)) {
          next.push(markDataOrigin({ ...replacement }, 'D1_LIVE'));
        }
      }
      return next;
    },
    syncVersion
  );

  if (!patched) {
    await invalidateMasterCache('member_deposits');
    return false;
  }

  for (const item of patched.data) {
    if (byId.has(item.id)) {
      markDataOrigin(item, 'D1_LIVE');
    }
  }
  return true;
}

export async function getSyncedMemberDeposits(options?: {
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}): Promise<MemberDeposit[]> {
  const syncRes = await loadSyncedMasterData<MemberDeposit[]>({
    tableName: 'member_deposits',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<{ accounts?: MemberDeposit[] }>(
        '/api/deposits?view=accounts&scope=active',
        { method: 'GET' }
      );
      return (res?.accounts || []) as MemberDeposit[];
    },
  });

  if (syncRes.source === 'network') {
    recentlyPatchedMemberDepositIds.clear();
  } else if (recentlyPatchedMemberDepositIds.size > 0 && Array.isArray(syncRes.data)) {
    for (const item of syncRes.data) {
      if (item && recentlyPatchedMemberDepositIds.has(item.id)) {
        markDataOrigin(item, 'D1_LIVE');
      }
    }
  }

  options?.onSyncMeta?.({
    version: syncRes.version,
    source: syncRes.source,
    syncedAt: syncRes.syncedAt,
  });

  return syncRes.data;
}

export interface RealtimeMemberDepositsResponse {
  accounts: MemberDeposit[];
  transactions: DepositTransaction[];
  types: DepositType[];
}

export async function getRealtimeMemberDeposits(
  memberId: string
): Promise<RealtimeMemberDepositsResponse> {
  const [res, syncedTypes] = await Promise.all([
    apiFetch<{
      accounts?: MemberDeposit[];
    }>(`/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}&realtime=1`, {
      method: 'GET',
    }),
    getDepositTypes().catch(() => [] as DepositType[]),
  ]);
  return {
    accounts: (res?.accounts || []) as MemberDeposit[],
    transactions: [],
    types: syncedTypes,
  };
}

export async function getMemberDeposits(memberId: string): Promise<MemberDeposit[]> {
  const res = await apiFetch<{ accounts?: MemberDeposit[] }>(
    `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );
  return (res?.accounts || []) as MemberDeposit[];
}

export async function ensureMandatoryDepositsAndEnroll(_memberId: string) {
  // Pada Cloudflare D1, akun member_deposits dibuat otomatis saat setoran pertama pada /api/deposits/transactions.
  return;
}

export async function getMemberDepositBills(memberId: string, month: number, year: number) {
  const dTypes = await getDepositTypes();
  const [tiers, memberLebaranRates, depositData] = await Promise.all([
    getRateTiers(undefined, false).catch(() => []),
    getMemberLebaranRates(memberId, true).catch(() => []),
    apiFetch<{ accounts?: MemberDeposit[]; transactions?: DepositTransaction[] }>(
      `/api/deposits?view=all&member_id=${encodeURIComponent(memberId)}`,
      { method: 'GET' }
    ).catch(() => ({ accounts: [], transactions: [] })),
  ]);
  const mDeposits = depositData.accounts || [];
  const txs = depositData.transactions || [];
  const periodKey = formatDepositPeriodKey(year, month);

  const bills = [];
  for (const dt of dTypes) {
    if (!dt.is_active) continue;
    if (String(dt.frequency_type || '').toLowerCase() === 'voluntary') continue;

    const md: MemberDeposit = mDeposits.find((m) => m.deposit_type_id === dt.id) || {
      id: `mock-md-${dt.id}`,
      deposit_type_id: dt.id,
      member_id: memberId,
    };

    const resolvedRate = resolveMemberSavingsRate(
      memberId,
      dt.code || dt.name || '',
      year,
      month,
      { globalTiers: tiers, depositTypes: dTypes, memberLebaranRates }
    );
    const targetAmount = resolvedRate > 0 ? resolvedRate : dt.default_amount;
    const monthlySummary = getAccountMonthlySummary(md);
    const hasMonthlySummary = Object.keys(monthlySummary).length > 0;

    if (dt.frequency_type === 'one_time' || dt.frequency_type === 'once') {
      const summaryTotalIn = Object.values(monthlySummary).reduce(
        (sum, bucket) => sum + Math.max(0, Number(bucket.in || 0)),
        0
      );
      const hasEngine2Totals =
        hasMonthlySummary ||
        (typeof md.total_in_all_time === 'number' && Number(md.total_in_all_time) > 0);
      const totalPaid = hasEngine2Totals
        ? Math.max(Number(md.total_in_all_time ?? 0), summaryTotalIn)
        : txs
            .filter((tx) => tx.member_deposit_id === md.id)
            .reduce((sum, tx) => sum + tx.amount, 0);
      const remaining = targetAmount - totalPaid;
      if (remaining > 0) {
        bills.push({
          member_deposit_id: md.id,
          deposit_name: dt.name,
          remaining_balance: remaining,
        });
      }
    } else if (dt.frequency_type === 'monthly') {
      const totalPaid = hasMonthlySummary
        ? Math.max(0, Number(monthlySummary[periodKey]?.in || 0))
        : txs
            .filter(
              (tx) =>
                tx.member_deposit_id === md.id &&
                tx.for_month === month &&
                tx.for_year === year
            )
            .reduce((sum, tx) => sum + tx.amount, 0);
      const remaining = targetAmount - totalPaid;
      if (remaining > 0) {
        bills.push({
          member_deposit_id: md.id,
          deposit_name: dt.name,
          remaining_balance: remaining,
        });
      }
    }
  }
  return bills;
}

export async function addDepositTransaction(
  member_deposit_id: string,
  amount: number,
  for_month: number,
  for_year: number,
  transaction_type: string = 'deposit',
  description: string = 'Pembayaran cicilan simpanan'
) {
  const res = await apiFetch<{ success?: boolean; transaction: DepositTransaction }>(
    '/api/deposits/transactions',
    {
      method: 'POST',
      body: JSON.stringify({
        member_deposit_id,
        amount,
        for_month,
        for_year,
        period_month: for_month,
        period_year: for_year,
        transaction_date: getEffectivePeriodDateIso(for_year, for_month),
        transaction_type,
        description,
      }),
    }
  );
  await invalidateMasterCache('member_deposits');
  return res.transaction;
}

function parseMemberJoinYearMonth(raw?: string | null): { year: number; month: number } | null {
  if (!raw) return null;
  const str = String(raw).trim();
  const match = str.match(/^(\d{4})-(\d{1,2})/);
  if (match) {
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    if (year > 1900 && month >= 1 && month <= 12) {
      return { year, month };
    }
  }
  const d = new Date(str);
  if (!Number.isNaN(d.getTime())) {
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }
  return null;
}

export async function getMonthlyDepositCommitments(month?: number, year?: number): Promise<MonthlyDepositCommitment[]> {
  const today = new Date();
  const targetYear = year ? Math.trunc(Number(year)) : today.getFullYear();
  const targetMonth = month ? Math.trunc(Number(month)) : today.getMonth() + 1;

  const [membersRes, depositRes, resolver] = await Promise.all([
    apiFetch<{ members?: any[] }>('/api/members?status=ACTIVE', { method: 'GET' }),
    apiFetch<{ accounts?: any[]; transactions?: any[]; types?: DepositType[] }>('/api/deposits?view=all', {
      method: 'GET',
    }),
    loadSavingsRateConfig(true).catch(() => buildSavingsRateResolver([], [], [])),
  ]);

  const rawMembers = Array.isArray(membersRes?.members) ? membersRes.members : [];
  const activeMembers = rawMembers.filter((m: any) => {
    const rowStatus = String(m?.status || 'aktif').trim().toLowerCase();
    const memStatus = String(m?.membership_status || 'ACTIVE').trim().toUpperCase();
    if (rowStatus !== 'aktif' || memStatus !== 'ACTIVE') return false;

    if (!m?.created_at) return true;
    const joinYm = parseMemberJoinYearMonth(m.created_at);
    if (!joinYm) return true;
    if (targetYear < joinYm.year) return false;
    if (targetYear === joinYm.year && targetMonth < joinYm.month) return false;
    return true;
  });

  const accounts = Array.isArray(depositRes?.accounts) ? depositRes.accounts : [];
  const transactions = Array.isArray(depositRes?.transactions) ? depositRes.transactions : [];
  const depositTypesSource =
    Array.isArray(depositRes?.types) && depositRes.types.length > 0
      ? depositRes.types
      : (resolver.depositTypes as DepositType[]);

  const routineTypes = (depositTypesSource || []).filter((dt: any) => {
    if (!dt || dt.is_active === false) return false;
    const freq = String(dt.frequency_type || 'monthly').trim().toLowerCase();
    return freq !== 'voluntary' && freq !== 'one_time' && freq !== 'once';
  });

  const mdById = new Map<string, { member_id: string; deposit_type_id: string; is_terminated?: boolean }>();
  const mdByMemberType = new Map<string, any>();
  for (const acc of accounts) {
    if (!acc?.id || !acc?.member_id || !acc?.deposit_type_id) continue;
    mdById.set(String(acc.id), acc);
    mdByMemberType.set(`${acc.member_id}::${acc.deposit_type_id}`, acc);
  }

  const paidByMemberType = new Map<string, number>();
  const matrixSettledKeys = new Set<string>();

  for (const tx of transactions) {
    const txType = String(tx?.transaction_type || 'deposit').trim().toLowerCase();
    if (txType !== 'deposit') continue;

    const txYear = Number(tx?.for_year ?? tx?.period_year ?? 0);
    const txMonth = Number(tx?.for_month ?? tx?.period_month ?? 0);
    if (txYear !== targetYear || txMonth !== targetMonth) continue;

    const mdInfo = tx?.member_deposit_id ? mdById.get(String(tx.member_deposit_id)) : undefined;
    const memberId = String(
      tx?.member_id ?? mdInfo?.member_id ?? tx?.member_deposits?.member_id ?? ''
    );
    const depositTypeId = String(
      tx?.deposit_type_id ?? mdInfo?.deposit_type_id ?? tx?.member_deposits?.deposit_type_id ?? ''
    );
    if (!memberId || !depositTypeId) continue;

    const key = `${memberId}::${depositTypeId}`;
    paidByMemberType.set(key, (paidByMemberType.get(key) || 0) + Number(tx?.amount || 0));

    const desc = String(tx?.description || '').toLowerCase();
    if (
      desc.includes('buku besar') ||
      desc.includes('setoran rutin') ||
      desc.includes('matriks')
    ) {
      matrixSettledKeys.add(`${memberId}_${depositTypeId}_${targetYear}_${targetMonth}`);
    }
  }

  const targetPeriodKey = formatDepositPeriodKey(targetYear, targetMonth);
  const commitments: MonthlyDepositCommitment[] = [];

  for (const member of activeMembers) {
    const memberId = String(member.id);
    for (const dt of routineTypes) {
      const dtId = String(dt.id);
      const account = mdByMemberType.get(`${memberId}::${dtId}`) as MemberDeposit | undefined;
      if (account?.is_terminated || String(account?.status || '').toUpperCase() === 'CLOSED') {
        continue;
      }

      const lookupCode =
        normalizeDepositTypeCode(dt.code || dt.name || '') ||
        String(dt.code || dt.name || '').trim().toUpperCase();
      if (!lookupCode) continue;

      const resolvedRate = resolver.resolveMemberRate(memberId, lookupCode, targetYear, targetMonth);
      const dynamicRate = resolvedRate > 0 ? resolvedRate : Number(dt.default_amount || 0);
      if (dynamicRate <= 0) continue;

      const monthlySummary = getAccountMonthlySummary(account);
      const hasMonthlySummary = Object.keys(monthlySummary).length > 0;

      let totalPaid = 0;
      let remaining = dynamicRate;
      let status: 'lunas' | 'belum_lunas' = 'belum_lunas';

      if (hasMonthlySummary) {
        const bucket = monthlySummary[targetPeriodKey];
        totalPaid = bucket ? Math.max(0, Number(bucket.in || 0)) : 0;
        remaining = Math.max(0, dynamicRate - totalPaid);
        status = Boolean(bucket?.paid) && remaining <= 0 ? 'lunas' : 'belum_lunas';
      } else {
        totalPaid = paidByMemberType.get(`${memberId}::${dtId}`) || 0;
        const isMatrixSettled =
          totalPaid > 0 && matrixSettledKeys.has(`${memberId}_${dtId}_${targetYear}_${targetMonth}`);
        remaining = isMatrixSettled ? 0 : Math.max(0, dynamicRate - totalPaid);
        status = remaining <= 0 ? 'lunas' : 'belum_lunas';
      }

      commitments.push({
        id: account
          ? `${account.id}-${targetYear}-${targetMonth}`
          : `${memberId}-${dtId}-${targetYear}-${targetMonth}`,
        member_deposit_id: account ? String(account.id) : '',
        member_id: memberId,
        deposit_type_id: dtId,
        deposit_name: String(dt.name || lookupCode),
        commitment_amount: dynamicRate,
        expected_amount: dynamicRate,
        for_month: targetMonth,
        for_year: targetYear,
        total_paid: totalPaid,
        paid_amount: totalPaid,
        remaining_balance: remaining,
        status,
        anggota: {
          nama: String(member.nama || '-'),
          nrp: String(member.nrp || '-'),
          created_at: member.created_at,
          status: member.status,
          membership_status: member.membership_status,
        },
      });
    }
  }

  return commitments;
}
