import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import { CutoffDateInfo, parseCutoffDateInfo } from './complianceService';
import {
  getDepositTypes,
  getSyncedMemberDeposits,
  parseMonthlySummary,
  parseYearlySummary,
} from './depositManagementService';
import {
  getActivePokokTariff,
  getMemberLebaranRates,
  getRateTiers,
  MemberLebaranRate,
  normalizeDepositTypeCode,
  resolveMemberSavingsRate,
  SavingsRateTier,
} from './savingsRateService';
import {
  formatMatrixDepositCashFlowDescription,
  isOpeningOrMigrationDepositDescription,
  SHORT_MONTH_NAMES_ID,
} from '../utils/depositCashFlowFormat';
import { generateNextCompactRegister } from '../utils/receiptGenerator';

export const BILLING_CUTOFF_YEAR = 2026;
export const BILLING_CUTOFF_MONTH = 1; // Default fallback: Januari (awal tahun fiskal)

const FULL_MONTH_NAMES_ID = [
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

export type SavingsBillingStatus = 'LUNAS' | 'PARSIAL' | 'MENUNGGAK' | 'BELUM_BAYAR';

export interface SavingsBillingUnpaidMonth {
  year: number;
  month: number; // 1-12 untuk simpanan bulanan, 0 untuk POKOK
  periodIndex: number; // year * 12 + month (0 untuk POKOK)
  label: string; // misal 'Mar-26' atau 'Kewajiban Awal'
  fullLabel: string; // misal 'Maret 2026' atau 'Kewajiban Awal Keanggotaan'
  expectedAmount: number;
  paidAmount: number;
  remaining: number;
  isArrears: boolean;
}

export interface SavingsAggregateBillRow {
  id: string;
  member_id: string;
  member_deposit_id: string | null;
  deposit_type_id: string;
  deposit_code: string;
  deposit_name: string;
  isPokok: boolean;
  anggota: {
    id: string;
    nama: string;
    nrp: string;
    tanggal_lahir?: string | null;
  };
  selectedYear: number;
  selectedMonth: number;
  currentMonthDue: number;
  currentMonthPaid: number;
  currentMonthRemaining: number;
  previousArrearsAmount: number;
  previousArrearsMonthsCount: number;
  totalAggregateBill: number;
  remainingArrears: number;
  totalPaidAllUnpaid: number;
  unpaidMonths: SavingsBillingUnpaidMonth[];
  unpaidMonthsCount: number;
  unpaidMonthsSummary: string;
  unpaidMonthsFullList: string;
  status: SavingsBillingStatus;
}

export interface SavingsBillingDataset {
  rows: SavingsAggregateBillRow[];
  cutoffDate: string;
  cutoffYear: number;
  cutoffMonth: number;
  totalActiveMembersCount: number;
  availableDepositTypes: Array<{ code: string; name: string }>;
  isSelectedPeriodBeforeCutoff: boolean;
}

export interface PaySavingsBillInput {
  bill: SavingsAggregateBillRow;
  paymentAmount: number;
  selectedMonths?: Array<{ year: number; month: number }>;
  paymentMethod: 'tunai' | 'transfer_bank';
  referenceNo?: string;
  notes?: string;
}

export interface PaySavingsBillResult {
  success: boolean;
  referenceNo: string;
  totalAllocated: number;
  insertedCount: number;
  allocations: Array<{
    txId: string | null;
    year: number | null;
    month: number | null;
    label: string;
    amount: number;
  }>;
}

function parseYearMonth(raw?: string | null): { year: number; month: number } | null {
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
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return { year: parsed.getFullYear(), month: parsed.getMonth() + 1 };
  }
  return null;
}

function getCanonicalDepositCode(dt: any): string {
  const normalized = normalizeDepositTypeCode(dt?.code || dt?.name);
  if (normalized) return normalized;
  const rawCode = String(dt?.code || '').trim().toUpperCase();
  if (rawCode) return rawCode;
  return String(dt?.name || 'OTHER').trim().toUpperCase();
}

function isMatrixSettledTxDescription(desc?: string | null): boolean {
  const lower = String(desc || '').toLowerCase();
  return (
    lower.includes('buku besar') ||
    lower.includes('setoran rutin') ||
    lower.includes('matriks')
  );
}

function getDepositSortOrder(code: string): number {
  switch (code) {
    case 'WAJIB':
      return 0;
    case 'BELANJA':
      return 1;
    case 'LEBARAN':
      return 2;
    case 'POKOK':
      return 3;
    default:
      return 4;
  }
}

export function formatShortPeriod(year: number, month: number): string {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return '-';
  }
  return `${SHORT_MONTH_NAMES_ID[month - 1]}-${String(year).slice(-2)}`;
}

export function formatUnpaidMonthsSummary(unpaidMonths: SavingsBillingUnpaidMonth[]): {
  summary: string;
  fullList: string;
} {
  if (!unpaidMonths || unpaidMonths.length === 0) {
    return { summary: '', fullList: '' };
  }

  if (unpaidMonths.some((m) => m.month === 0)) {
    return {
      summary: 'Kewajiban Awal Keanggotaan',
      fullList: 'Kewajiban Awal Keanggotaan',
    };
  }

  const sorted = [...unpaidMonths].sort((a, b) => a.periodIndex - b.periodIndex);
  const fullList = sorted.map((m) => m.label).join(', ');

  if (sorted.length <= 3) {
    return { summary: fullList, fullList };
  }

  let isContiguous = true;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].periodIndex !== sorted[i - 1].periodIndex + 1) {
      isContiguous = false;
      break;
    }
  }

  if (isContiguous) {
    return {
      summary: `${sorted[0].label} s/d ${sorted[sorted.length - 1].label}`,
      fullList,
    };
  }

  const preview = sorted
    .slice(0, 3)
    .map((m) => m.label)
    .join(', ');
  return {
    summary: `${preview} (+${sorted.length - 3} bln)`,
    fullList,
  };
}

function getLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function fetchActiveMembersResilient(): Promise<any[]> {
  const resp = await apiFetch<{ members?: any[] }>('/api/members?status=ACTIVE', {
    method: 'GET',
  });
  const rows = Array.isArray(resp?.members) ? resp.members : [];
  return rows
    .filter((m: any) => {
      const rowStatus = String(m?.status || 'aktif').trim().toLowerCase();
      const memStatus = String(m?.membership_status || 'ACTIVE').trim().toUpperCase();
      return rowStatus === 'aktif' && memStatus === 'ACTIVE';
    })
    .sort((a: any, b: any) => String(a?.nama || '').localeCompare(String(b?.nama || ''), 'id'));
}

function resolveBillingCutoffDateInfo(
  settingRes: { value?: string | null; setting?: { value?: string | null } | null } | null,
  transactions: any[]
): CutoffDateInfo | null {
  let rawCutoffDateStr: string | null = null;
  const settingValue = settingRes?.value ?? settingRes?.setting?.value ?? null;
  if (settingValue && String(settingValue).trim()) {
    rawCutoffDateStr = String(settingValue).trim();
  }

  if (!rawCutoffDateStr && Array.isArray(transactions) && transactions.length > 0) {
    let latestExtractedDate = '';
    for (const tx of transactions) {
      const desc = String(tx?.description || '');
      const lower = desc.toLowerCase();
      if (
        lower.includes('saldo awal simpanan') ||
        lower.includes('saldo awal cut-off')
      ) {
        const descMatch = desc.match(/(\d{4}-\d{2}-\d{2})/);
        let candidate = descMatch ? descMatch[1] : '';
        if (!candidate && tx?.created_at) {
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

/**
 * Menghitung tagihan & agregat tunggakan simpanan per anggota aktif per jenis simpanan
 * mulai dari batas cut-off aktual / awal tahun fiskal (atau tanggal bergabung pasca cut-off)
 * hingga periode (selectedMonth, selectedYear) yang dipilih.
 */
export async function getAggregateSavingsBills(
  selectedMonth: number,
  selectedYear: number
): Promise<SavingsBillingDataset> {
  const safeMonth = Math.min(12, Math.max(1, Math.trunc(selectedMonth || 1)));
  const safeYear = Math.max(1900, Math.trunc(selectedYear || new Date().getFullYear()));
  const selectedPeriodIndex = safeYear * 12 + safeMonth;

  const [
    activeMembers,
    syncedTypes,
    syncedAccounts,
    rateTiers,
    memberLebaranRates,
    activePokokRate,
    cutoffSettingRes,
  ] = await Promise.all([
    fetchActiveMembersResilient(),
    getDepositTypes().catch(() => [] as any[]),
    getSyncedMemberDeposits().catch(() => [] as any[]),
    getRateTiers(undefined, false).catch(() => [] as SavingsRateTier[]),
    getMemberLebaranRates(undefined, true).catch(() => [] as MemberLebaranRate[]),
    getActivePokokTariff().catch(() => 0),
    apiFetch<{ key?: string; value?: string | null; setting?: { value?: string | null } | null }>(
      '/api/system-settings?key=initial_savings_effective_date',
      { method: 'GET' }
    ).catch(() => null),
  ]);

  const hasAccountSummary = (md: any): boolean =>
    Object.keys(parseMonthlySummary(md?.monthly_summary ?? md?.monthly_summary_json)).length > 0 ||
    Object.keys(parseYearlySummary(md?.yearly_summary ?? md?.yearly_summary_json)).length > 0 ||
    Number(md?.total_in_all_time || 0) > 0;

  let rawDepositTypes: any[] = Array.isArray(syncedTypes) ? syncedTypes : [];
  let memberDeposits: any[] = Array.isArray(syncedAccounts) ? syncedAccounts : [];
  let allTransactions: any[] = [];

  if (
    rawDepositTypes.length === 0 ||
    memberDeposits.length === 0 ||
    !memberDeposits.some(hasAccountSummary)
  ) {
    const depositRes = await apiFetch<{ accounts?: any[]; transactions?: any[]; types?: any[] }>(
      '/api/deposits?view=all',
      { method: 'GET' }
    );
    if (rawDepositTypes.length === 0 && Array.isArray(depositRes?.types)) {
      rawDepositTypes = depositRes.types;
    }
    const respAccounts = Array.isArray(depositRes?.accounts) ? depositRes.accounts : [];
    if (memberDeposits.length === 0) {
      memberDeposits = respAccounts;
    } else if (!memberDeposits.some(hasAccountSummary) && respAccounts.some(hasAccountSummary)) {
      memberDeposits = respAccounts;
    }
    allTransactions = Array.isArray(depositRes?.transactions) ? depositRes.transactions : [];
  }

  const depositTypes = rawDepositTypes.filter((dt: any) => dt?.is_active !== false);

  // Tentukan tanggal cut-off aktual selaras dengan /admin/compliance-matrix & /admin/setoran
  // Prioritas: system_settings (initial_savings_effective_date) -> transaksi Saldo Awal -> fallback 1 Januari tahun terpilih
  const cutoffInfo = resolveBillingCutoffDateInfo(cutoffSettingRes, allTransactions);
  const cutoffYear = cutoffInfo ? cutoffInfo.year : safeYear;
  const cutoffMonth = cutoffInfo ? cutoffInfo.month : BILLING_CUTOFF_MONTH;
  const resolvedCutoffIndex = cutoffYear * 12 + cutoffMonth;
  const cutoffDate =
    cutoffInfo?.dateStr || `${cutoffYear}-${String(cutoffMonth).padStart(2, '0')}-01`;

  // Indeks rekening simpanan anggota & jenis simpanan
  const dtById = new Map<string, any>();
  for (const dt of depositTypes) {
    if (dt?.id) dtById.set(String(dt.id), dt);
  }

  const mdById = new Map<string, { member_id: string; deposit_type_id: string }>();
  const mdByMemberType = new Map<string, string>();
  for (const md of memberDeposits) {
    if (!md?.id || !md?.member_id || !md?.deposit_type_id) continue;
    const mdId = String(md.id);
    const memberId = String(md.member_id);
    const dtId = String(md.deposit_type_id);
    mdById.set(mdId, { member_id: memberId, deposit_type_id: dtId });
    mdByMemberType.set(`${memberId}::${dtId}`, mdId);
  }

  // Indeks mutasi setoran & pelacakan saldo awal / setoran matriks dari Engine 2 JSON + arsip
  const pokokNetPaidByMemberType = new Map<string, number>();
  const paidByMemberTypePeriod = new Map<string, number>();
  const matrixSettledKeys = new Set<string>();
  const hasOpeningOrEarlyTxByMember = new Set<string>();
  const engine2PairSet = new Set<string>();

  for (const md of memberDeposits) {
    if (!md?.member_id || !md?.deposit_type_id || !hasAccountSummary(md)) continue;
    const memberId = String(md.member_id);
    const dtId = String(md.deposit_type_id);
    const pairKey = `${memberId}::${dtId}`;
    engine2PairSet.add(pairKey);

    const dt = dtById.get(dtId);
    const canonicalCode = dt
      ? getCanonicalDepositCode(dt)
      : normalizeDepositTypeCode(md.deposit_type_code || md.deposit_types?.code || '');
    const monthlySummary = parseMonthlySummary(md.monthly_summary ?? md.monthly_summary_json);

    if (canonicalCode === 'POKOK') {
      const summaryNet = Object.values(monthlySummary).reduce(
        (sum, b) => sum + Number(b.in || 0) - Number(b.out || 0),
        0
      );
      const netPokok = Math.max(
        0,
        Number(md.balance ?? 0),
        Number(md.total_in_all_time ?? 0) - Number(md.total_out_all_time ?? 0),
        summaryNet
      );
      pokokNetPaidByMemberType.set(pairKey, netPokok);
      continue;
    }

    for (const [pKey, bucket] of Object.entries(monthlySummary)) {
      const pMatch = pKey.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
      if (!pMatch) continue;
      const fy = Number(pMatch[1]);
      const fm = Number(pMatch[2]);
      const isOpeningRef = Boolean(
        bucket.refs?.some((r) => r.toUpperCase().startsWith('SALDO-AWAL'))
      );

      if (isOpeningRef || fy * 12 + fm <= resolvedCutoffIndex) {
        hasOpeningOrEarlyTxByMember.add(memberId);
      }
      if (isOpeningRef) continue;

      const periodKey = `${memberId}::${dtId}::${fy}-${fm}`;
      paidByMemberTypePeriod.set(
        periodKey,
        (paidByMemberTypePeriod.get(periodKey) || 0) + Math.max(0, Number(bucket.in || 0))
      );
      if (bucket.paid) {
        matrixSettledKeys.add(periodKey);
      }
    }
  }

  for (const tx of allTransactions) {
    const mdInfo = tx?.member_deposit_id
      ? mdById.get(String(tx.member_deposit_id))
      : tx?.member_id && tx?.deposit_type_id
        ? { member_id: String(tx.member_id), deposit_type_id: String(tx.deposit_type_id) }
        : undefined;
    if (!mdInfo) continue;

    const { member_id: memberId, deposit_type_id: dtId } = mdInfo;
    if (engine2PairSet.has(`${memberId}::${dtId}`)) continue;
    const dt = dtById.get(dtId);
    const canonicalCode = dt ? getCanonicalDepositCode(dt) : '';
    const amount = Number(tx?.amount || 0);
    const txType = String(tx?.transaction_type || 'deposit').toLowerCase();

    const rawFy = tx?.for_year ?? tx?.period_year;
    const rawFm = tx?.for_month ?? tx?.period_month;
    const fy =
      rawFy !== null && rawFy !== undefined && rawFy !== ''
        ? Number(rawFy)
        : NaN;
    const fm =
      rawFm !== null && rawFm !== undefined && rawFm !== ''
        ? Number(rawFm)
        : NaN;

    if (isOpeningOrMigrationDepositDescription(tx?.description)) {
      hasOpeningOrEarlyTxByMember.add(memberId);
    } else if (Number.isInteger(fy) && Number.isInteger(fm) && fm >= 1 && fm <= 12) {
      if (fy * 12 + fm <= resolvedCutoffIndex) {
        hasOpeningOrEarlyTxByMember.add(memberId);
      }
    }

    if (canonicalCode === 'POKOK') {
      const key = `${memberId}::${dtId}`;
      const prev = pokokNetPaidByMemberType.get(key) || 0;
      if (txType === 'withdrawal') {
        pokokNetPaidByMemberType.set(key, prev - amount);
      } else if (txType === 'deposit') {
        pokokNetPaidByMemberType.set(key, prev + amount);
      }
      continue;
    }

    if (txType !== 'deposit') continue;
    if (!Number.isInteger(fy) || !Number.isInteger(fm) || fm < 1 || fm > 12) continue;

    const descLower = String(tx?.description || '').toLowerCase();
    if (isOpeningOrMigrationDepositDescription(tx?.description) || descLower.includes('bulk')) {
      continue;
    }

    const periodKey = `${memberId}::${dtId}::${fy}-${fm}`;
    paidByMemberTypePeriod.set(periodKey, (paidByMemberTypePeriod.get(periodKey) || 0) + amount);
    if (isMatrixSettledTxDescription(tx?.description)) {
      matrixSettledKeys.add(periodKey);
    }
  }

  // Klasifikasi jenis simpanan aktif (Pokok + Rutin Bulanan)
  const pokokTypes = depositTypes.filter((dt: any) => getCanonicalDepositCode(dt) === 'POKOK');
  const routineMonthlyTypes = depositTypes
    .filter((dt: any) => {
      const code = getCanonicalDepositCode(dt);
      if (code === 'POKOK') return false;
      const freq = String(dt?.frequency_type || '').trim().toLowerCase();
      return freq !== 'voluntary' && freq !== 'one_time' && freq !== 'once';
    })
    .sort((a: any, b: any) => {
      const ca = getCanonicalDepositCode(a);
      const cb = getCanonicalDepositCode(b);
      const diff = getDepositSortOrder(ca) - getDepositSortOrder(cb);
      if (diff !== 0) return diff;
      return String(a?.name || '').localeCompare(String(b?.name || ''), 'id');
    });

  const normalizedDepositTypesForResolver = depositTypes.map((dt: any) => ({
    ...dt,
    default_amount: dt.default_amount ?? dt.monthly_amount ?? 0,
  }));

  const rows: SavingsAggregateBillRow[] = [];
  const emittedDepositTypesMap = new Map<string, string>();

  for (const member of activeMembers) {
    const memberId = String(member.id);
    // Abaikan created_at agar anggota hasil impor massal tetap ditagih sejak cut-off aktual / awal tahun fiskal;
    // hanya maju jika ada joined_at eksplisit pasca cut-off dan belum memiliki mutasi awal.
    let memberStartIndex = resolvedCutoffIndex;
    const explicitJoin = parseYearMonth((member as any).joined_at || (member as any).tgl_awal_anggota);
    if (explicitJoin && !hasOpeningOrEarlyTxByMember.has(memberId)) {
      const joinIdx = explicitJoin.year * 12 + explicitJoin.month;
      if (joinIdx > memberStartIndex) {
        memberStartIndex = joinIdx;
      }
    }

    // 1. Evaluasi Simpanan Rutin Bulanan (WAJIB, BELANJA, LEBARAN, dll.)
    for (const dt of routineMonthlyTypes) {
      const dtId = String(dt.id);
      const canonicalCode = getCanonicalDepositCode(dt);
      const depositName = String(dt.name || canonicalCode);
      const memberDepositId = mdByMemberType.get(`${memberId}::${dtId}`) || null;

      let currentMonthDue = 0;
      let currentMonthPaid = 0;
      let currentMonthRemaining = 0;
      let previousArrearsAmount = 0;
      let previousArrearsMonthsCount = 0;
      let hasPositiveRate = false;
      const unpaidMonths: SavingsBillingUnpaidMonth[] = [];

      if (selectedPeriodIndex < memberStartIndex) {
        const previewRate = resolveMemberSavingsRate(
          memberId,
          canonicalCode || dt.code || dt.name || '',
          safeYear,
          safeMonth,
          {
            globalTiers: rateTiers,
            depositTypes: normalizedDepositTypesForResolver,
            memberLebaranRates,
          }
        );
        hasPositiveRate = previewRate > 0;
      } else {
        for (let p = memberStartIndex; p <= selectedPeriodIndex; p++) {
          const y = Math.floor((p - 1) / 12);
          const mo = ((p - 1) % 12) + 1;
          const expectedRate = resolveMemberSavingsRate(
            memberId,
            canonicalCode || dt.code || dt.name || '',
            y,
            mo,
            {
              globalTiers: rateTiers,
              depositTypes: normalizedDepositTypesForResolver,
              memberLebaranRates,
            }
          );

          if (expectedRate <= 0) continue;
          hasPositiveRate = true;

          const periodKey = `${memberId}::${dtId}::${y}-${mo}`;
          const paidForMonth = paidByMemberTypePeriod.get(periodKey) || 0;
          const isMatrixSettled =
            (paidForMonth > 0 || engine2PairSet.has(`${memberId}::${dtId}`)) &&
            matrixSettledKeys.has(periodKey);
          const shortfall = isMatrixSettled ? 0 : Math.max(0, expectedRate - paidForMonth);

          if (p === selectedPeriodIndex) {
            currentMonthDue = expectedRate;
            currentMonthPaid = paidForMonth;
            currentMonthRemaining = shortfall;
          } else if (shortfall > 0) {
            previousArrearsAmount += shortfall;
            previousArrearsMonthsCount += 1;
          }

          if (shortfall > 0) {
            const isArrears = p < selectedPeriodIndex;
            unpaidMonths.push({
              year: y,
              month: mo,
              periodIndex: p,
              label: formatShortPeriod(y, mo),
              fullLabel: `${FULL_MONTH_NAMES_ID[mo - 1]} ${y}`,
              expectedAmount: expectedRate,
              paidAmount: paidForMonth,
              remaining: shortfall,
              isArrears,
            });
          }
        }
      }

      if (!hasPositiveRate) {
        continue;
      }

      const totalAggregateBill = currentMonthDue + previousArrearsAmount;
      const remainingArrears = currentMonthRemaining + previousArrearsAmount;
      const totalPaidAllUnpaid = unpaidMonths.reduce((sum, u) => sum + u.paidAmount, 0);
      const { summary, fullList } = formatUnpaidMonthsSummary(unpaidMonths);

      let status: SavingsBillingStatus;
      if (remainingArrears <= 0) {
        status = 'LUNAS';
      } else if (unpaidMonths.some((u) => u.paidAmount > 0)) {
        status = 'PARSIAL';
      } else if (previousArrearsMonthsCount > 0) {
        status = 'MENUNGGAK';
      } else {
        status = 'BELUM_BAYAR';
      }

      emittedDepositTypesMap.set(canonicalCode, depositName);
      rows.push({
        id: `${memberId}:${dtId}`,
        member_id: memberId,
        member_deposit_id: memberDepositId,
        deposit_type_id: dtId,
        deposit_code: canonicalCode,
        deposit_name: depositName,
        isPokok: false,
        anggota: {
          id: memberId,
          nama: String(member.nama || '-'),
          nrp: String(member.nrp || '-'),
          tanggal_lahir: member.tanggal_lahir ?? null,
        },
        selectedYear: safeYear,
        selectedMonth: safeMonth,
        currentMonthDue,
        currentMonthPaid,
        currentMonthRemaining,
        previousArrearsAmount,
        previousArrearsMonthsCount,
        totalAggregateBill,
        remainingArrears,
        totalPaidAllUnpaid,
        unpaidMonths,
        unpaidMonthsCount: unpaidMonths.length,
        unpaidMonthsSummary: summary,
        unpaidMonthsFullList: fullList,
        status,
      });
    }

    // 2. Evaluasi Simpanan Pokok (POKOK) sekali bayar awal keanggotaan
    const pokokType = pokokTypes[0];
    if (pokokType) {
      const dtId = String(pokokType.id);
      const depositName = String(pokokType.name || 'Simpanan Pokok');
      const memberDepositId = mdByMemberType.get(`${memberId}::${dtId}`) || null;
      const resolvedPokok = resolveMemberSavingsRate(
        memberId,
        'POKOK',
        safeYear,
        safeMonth,
        {
          globalTiers: rateTiers,
          depositTypes: normalizedDepositTypesForResolver,
          memberLebaranRates,
        }
      );
      const pokokTariff =
        activePokokRate > 0
          ? activePokokRate
          : resolvedPokok > 0
          ? resolvedPokok
          : Number(pokokType.default_amount ?? pokokType.monthly_amount ?? 0);

      if (pokokTariff > 0) {
        const netPaid = Math.max(0, pokokNetPaidByMemberType.get(`${memberId}::${dtId}`) || 0);
        const shortfall = selectedPeriodIndex < memberStartIndex && explicitJoin ? 0 : Math.max(0, pokokTariff - netPaid);
        const unpaidMonths: SavingsBillingUnpaidMonth[] =
          shortfall > 0
            ? [
                {
                  year: safeYear,
                  month: 0,
                  periodIndex: 0,
                  label: 'Kewajiban Awal',
                  fullLabel: 'Kewajiban Awal Keanggotaan',
                  expectedAmount: pokokTariff,
                  paidAmount: netPaid,
                  remaining: shortfall,
                  isArrears: true,
                },
              ]
            : [];

        const status: SavingsBillingStatus =
          shortfall <= 0 ? 'LUNAS' : netPaid > 0 ? 'PARSIAL' : 'MENUNGGAK';

        emittedDepositTypesMap.set('POKOK', depositName);
        rows.push({
          id: `${memberId}:${dtId}`,
          member_id: memberId,
          member_deposit_id: memberDepositId,
          deposit_type_id: dtId,
          deposit_code: 'POKOK',
          deposit_name: depositName,
          isPokok: true,
          anggota: {
            id: memberId,
            nama: String(member.nama || '-'),
            nrp: String(member.nrp || '-'),
            tanggal_lahir: member.tanggal_lahir ?? null,
          },
          selectedYear: safeYear,
          selectedMonth: safeMonth,
          currentMonthDue: 0,
          currentMonthPaid: 0,
          currentMonthRemaining: 0,
          previousArrearsAmount: shortfall,
          previousArrearsMonthsCount: shortfall > 0 ? 1 : 0,
          totalAggregateBill: shortfall > 0 ? shortfall : pokokTariff,
          remainingArrears: shortfall,
          totalPaidAllUnpaid: shortfall > 0 ? netPaid : pokokTariff,
          unpaidMonths,
          unpaidMonthsCount: shortfall > 0 ? 1 : 0,
          unpaidMonthsSummary: shortfall > 0 ? 'Kewajiban Awal Keanggotaan' : 'Lunas',
          unpaidMonthsFullList: 'Kewajiban Awal Keanggotaan',
          status,
        });
      }
    }
  }

  // Urutkan default: Sisa tagihan terbesar di atas, lalu nama A-Z, lalu urutan jenis simpanan
  rows.sort((a, b) => {
    if (b.remainingArrears !== a.remainingArrears) {
      return b.remainingArrears - a.remainingArrears;
    }
    const nameDiff = (a.anggota.nama || '').localeCompare(b.anggota.nama || '', 'id');
    if (nameDiff !== 0) return nameDiff;
    return getDepositSortOrder(a.deposit_code) - getDepositSortOrder(b.deposit_code);
  });

  const availableDepositTypes = Array.from(emittedDepositTypesMap.entries())
    .sort((a, b) => getDepositSortOrder(a[0]) - getDepositSortOrder(b[0]))
    .map(([code, name]) => ({ code, name }));

  return {
    rows,
    cutoffDate,
    cutoffYear,
    cutoffMonth,
    totalActiveMembersCount: activeMembers.length,
    availableDepositTypes,
    isSelectedPeriodBeforeCutoff: selectedPeriodIndex < resolvedCutoffIndex,
  };
}

/**
 * Mencatat pelunasan tagihan & tunggakan simpanan (1 bulan, beberapa bulan, seluruh tunggakan, atau parsial)
 * ke Cloudflare D1 melalui `POST /api/deposits/transactions` secara kronologis (FIFO).
 */
export async function paySavingsBillArrears(
  input: PaySavingsBillInput
): Promise<PaySavingsBillResult> {
  const { bill } = input;
  const payAmount = Math.round(Number(input.paymentAmount || 0));

  if (payAmount <= 0) {
    throw new Error('Nominal pembayaran harus lebih dari Rp 0.');
  }
  if (bill.remainingArrears <= 0) {
    throw new Error('Tagihan simpanan ini sudah lunas.');
  }

  const now = new Date();
  const todayIsoDate = getLocalIsoDate(now);
  const effectiveRefNo =
    input.referenceNo?.trim() ||
    (await generateNextCompactRegister({
      table: 'deposit_transactions',
      column: 'reference_no',
      prefix: 'KS',
      date: now,
    }));

  const paymentMethodLabel = input.paymentMethod === 'transfer_bank' ? 'Transfer Bank' : 'Tunai';
  const notesText = input.notes?.trim()
    ? `${input.notes.trim()} | Metode: ${paymentMethodLabel} | Ref: ${effectiveRefNo}`
    : `Metode: ${paymentMethodLabel} | Ref: ${effectiveRefNo}`;

  const plannedAllocations: Array<{
    amount: number;
    month: number | null;
    year: number | null;
    label: string;
    description: string;
  }> = [];
  let totalAllocated = 0;

  if (bill.isPokok) {
    const alloc = Math.min(payAmount, bill.remainingArrears);
    if (alloc > 0) {
      plannedAllocations.push({
        amount: alloc,
        month: null,
        year: null,
        label: 'Kewajiban Awal Keanggotaan',
        description: formatMatrixDepositCashFlowDescription({
          depositTypeName: bill.deposit_name,
          month: null,
          year: null,
          memberNrp: bill.anggota.nrp,
          memberName: bill.anggota.nama,
          referenceNo: effectiveRefNo,
        }),
      });
      totalAllocated = alloc;
    }
  } else {
    let targetMonths = [...bill.unpaidMonths].sort((a, b) => a.periodIndex - b.periodIndex);

    if (input.selectedMonths && input.selectedMonths.length > 0) {
      const selectedKeys = new Set(input.selectedMonths.map((m) => `${m.year}-${m.month}`));
      const filtered = targetMonths.filter((m) => selectedKeys.has(`${m.year}-${m.month}`));
      if (filtered.length > 0) {
        targetMonths = filtered;
      }
    }

    let remainingPay = payAmount;
    for (const m of targetMonths) {
      if (remainingPay <= 0) break;
      const alloc = Math.min(remainingPay, m.remaining);
      if (alloc <= 0) continue;

      plannedAllocations.push({
        amount: alloc,
        month: m.month,
        year: m.year,
        label: m.label,
        description: formatMatrixDepositCashFlowDescription({
          depositTypeName: bill.deposit_name,
          month: m.month,
          year: m.year,
          memberNrp: bill.anggota.nrp,
          memberName: bill.anggota.nama,
          referenceNo: effectiveRefNo,
        }),
      });
      remainingPay -= alloc;
      totalAllocated += alloc;
    }

    // Jika nominal melebihi bulan terpilih tetapi masih ada sisa tagihan pada bulan belum lunas lainnya
    if (remainingPay > 0 && input.selectedMonths && input.selectedMonths.length > 0) {
      const alreadyHandled = new Set(plannedAllocations.map((a) => `${a.year}-${a.month}`));
      const fallbackMonths = [...bill.unpaidMonths]
        .filter((m) => !alreadyHandled.has(`${m.year}-${m.month}`))
        .sort((a, b) => a.periodIndex - b.periodIndex);

      for (const m of fallbackMonths) {
        if (remainingPay <= 0) break;
        const alloc = Math.min(remainingPay, m.remaining);
        if (alloc <= 0) continue;

        plannedAllocations.push({
          amount: alloc,
          month: m.month,
          year: m.year,
          label: m.label,
          description: formatMatrixDepositCashFlowDescription({
            depositTypeName: bill.deposit_name,
            month: m.month,
            year: m.year,
            memberNrp: bill.anggota.nrp,
            memberName: bill.anggota.nama,
            referenceNo: effectiveRefNo,
          }),
        });
        remainingPay -= alloc;
        totalAllocated += alloc;
      }
    }
  }

  if (totalAllocated <= 0 || plannedAllocations.length === 0) {
    throw new Error('Tidak ada nominal pembayaran yang dapat dialokasikan ke tagihan.');
  }

  const accountRef = bill.member_deposit_id
    ? { member_deposit_id: bill.member_deposit_id }
    : { member_id: bill.member_id, deposit_type_id: bill.deposit_type_id };

  const items = plannedAllocations.map((plan) => ({
    ...accountRef,
    transaction_type: 'deposit',
    amount: plan.amount,
    for_month: plan.month,
    for_year: plan.year,
    period_month: plan.month,
    period_year: plan.year,
    transaction_date: todayIsoDate,
    payment_method: input.paymentMethod,
    reference_no: effectiveRefNo,
    description: plan.description,
    notes: notesText,
    category: 'Setoran Simpanan',
  }));

  const res = await apiFetch<{
    success?: boolean;
    transaction?: { id?: string } | null;
    transactions?: Array<{ id?: string }>;
  }>('/api/deposits/transactions', {
    method: 'POST',
    body: JSON.stringify({
      transaction_type: 'deposit',
      batch_ref: effectiveRefNo,
      reference_no: effectiveRefNo,
      items,
    }),
  });

  await invalidateMasterCache('member_deposits');

  const createdTxs = Array.isArray(res?.transactions)
    ? res.transactions
    : res?.transaction
      ? [res.transaction]
      : [];

  const allocations: PaySavingsBillResult['allocations'] = plannedAllocations.map((plan, idx) => ({
    txId: createdTxs[idx]?.id ? String(createdTxs[idx].id) : null,
    year: plan.year,
    month: plan.month,
    label: plan.label,
    amount: plan.amount,
  }));

  return {
    success: true,
    referenceNo: effectiveRefNo,
    totalAllocated,
    insertedCount: allocations.length,
    allocations,
  };
}
