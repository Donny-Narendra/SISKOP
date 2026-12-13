import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import {
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  invalidateMasterCache,
} from '../utils/masterSyncCache';
import { getEffectivePeriodDateIso } from '../utils/depositCashFlowFormat';
import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  isValidPeriodKey,
  parseVirtualLoanScheduleId,
} from '../shared/engines/loanScheduleEngine';
import { getSyncedActiveLoans, normalizeEngine1LoanRow, type Loan } from './loanService';
import {
  getDepositTypes,
  getSyncedMemberDeposits,
  parseMonthlySummary,
} from './depositManagementService';
import {
  getActivePokokTariff,
  getRateTiers,
  buildSavingsRateResolver,
  getMemberLebaranRates,
  resolveMemberSavingsRate,
  SavingsRateTier,
  MemberLebaranRate,
} from './savingsRateService';

export type BatchPreviewRow = {
  nrp: string;
  nama: string;
  nomor_rekening: string;
  periode: string; // MM/YYYY
  jenis_tagihan: string; // e.g. WAJIB, LEBARAN or Loan Number
  nominal_lama: number;
  nominal_baru: number;
  status: 'READY' | 'MISMATCH' | 'ERROR';
  ref_id?: string; // loan_id or member_deposit_id
  schedule_id?: string; // for loans
  member_id?: string;
};

export interface BatchExecutionSummary {
  success: boolean;
  totalProcessed: number;
  recurringCount?: number;
  pokokCount?: number;
  loansCount?: number;
  message?: string;
}

export interface SavingsTemplateRow {
  nrp: string;
  nama: string;
  nomor_rekening: string;
  bank_account_number?: string;
  bulan: number;
  tahun: number;
  kode_simpanan: string;
  telah_dibayar: number;
  jumlah_bayar: number;
}

export interface MemberBatchItem {
  id: string;
  nrp: string;
  nama: string;
  bank_account_number?: string | null;
  status?: string;
  jumlah_simpanan_pokok?: number | null;
}

export interface DepositTypeItem {
  id?: string;
  code?: string;
  name?: string;
  default_amount?: number;
  frequency_type?: string;
}

export interface MemberDepositItem {
  id: string;
  member_id: string;
  deposit_type_id?: string;
  deposit_type_code?: string | null;
  balance?: number;
  total_in_all_time?: number;
  total_out_all_time?: number;
  monthly_summary_json?: string | Record<string, any>;
  monthly_summary?: Record<string, any>;
  deposit_types?: DepositTypeItem | DepositTypeItem[] | null;
}

export interface DepositTransactionItem {
  id?: string;
  member_deposit_id: string;
  amount: number;
  transaction_type?: string;
  for_month?: number | null;
  for_year?: number | null;
}

/**
 * Memeriksa apakah tipe simpanan merupakan Simpanan Pokok (POKOK / SP / nama 'pokok')
 */
export function isPokokDepositType(dt?: { code?: string; name?: string } | null): boolean {
  if (!dt) return false;
  const c = (dt.code || '').toUpperCase();
  const n = (dt.name || '').toLowerCase();
  return c === 'POKOK' || c === 'SP' || n.includes('pokok');
}

/**
 * Urutan prioritas simpanan rutin: 1: WAJIB, 2: LEBARAN, 3: BELANJA, sisanya urutan berikutnya
 */
export function getDepositTypeSortOrder(dt?: { code?: string; name?: string } | null): number {
  if (!dt) return 99;
  const c = (dt.code || '').toUpperCase();
  const n = (dt.name || '').toLowerCase();
  if (c === 'WAJIB' || c === 'SW' || n.includes('wajib')) return 1;
  if (c === 'LEBARAN' || c === 'SL' || n.includes('lebaran') || n.includes('hari raya')) return 2;
  if (c === 'BELANJA' || c === 'SB' || n.includes('belanja')) return 3;
  return 10;
}

/**
 * Menyusun baris-baris data template simpanan bulanan Excel.
 * Setiap anggota aktif memiliki urutan:
 * Baris 1: WAJIB
 * Baris 2: LEBARAN
 * Baris 3: BELANJA
 * Baris 4: POKOK (Kondisional: HANYA jika Simpanan Pokok anggota belum lunas).
 */
export function buildSavingsTemplateRows(
  members: MemberBatchItem[],
  deposits: MemberDepositItem[],
  depositTypes: DepositTypeItem[] = [],
  txsForMonth: DepositTransactionItem[] = [],
  allPokokTxs: DepositTransactionItem[] = [],
  pokokTargetAmount: number = 10000,
  month: number,
  year: number,
  rateTiers?: SavingsRateTier[],
  memberLebaranRates?: MemberLebaranRate[]
): SavingsTemplateRow[] {
  const rows: SavingsTemplateRow[] = [];
  const { getRateForPeriod } = buildSavingsRateResolver(rateTiers || [], depositTypes);

  const getDepositTypeInfo = (dep: MemberDepositItem): DepositTypeItem | undefined => {
    if (dep.deposit_types) {
      return Array.isArray(dep.deposit_types) ? dep.deposit_types[0] : dep.deposit_types;
    }
    if (dep.deposit_type_id && depositTypes.length > 0) {
      return depositTypes.find(dt => dt.id === dep.deposit_type_id);
    }
    return undefined;
  };

  let effectivePokokTarget = Number(pokokTargetAmount) > 0 ? Number(pokokTargetAmount) : 0;
  if (effectivePokokTarget <= 0) {
    const rateFromTier = getRateForPeriod('POKOK', year, month);
    if (rateFromTier > 0) {
      effectivePokokTarget = rateFromTier;
    } else {
      const dtPokok = depositTypes.find(dt => isPokokDepositType(dt));
      if (dtPokok?.default_amount && Number(dtPokok.default_amount) > 0) {
        effectivePokokTarget = Number(dtPokok.default_amount);
      } else {
        effectivePokokTarget = 10000;
      }
    }
  }

  for (const m of members) {
    const memberDeps = deposits.filter(d => d.member_id === m.id);

    // 1. Akumulasi pembayaran Simpanan Pokok historis, Engine 2, & profil
    const memberPokokDeps = memberDeps.filter(dep => isPokokDepositType(getDepositTypeInfo(dep)));
    const memberPokokDepIds = new Set(memberPokokDeps.map(dep => dep.id));

    const memberPokokTxs = allPokokTxs.filter(tx =>
      memberPokokDepIds.has(tx.member_deposit_id) || (tx as any).member_id === m.id
    );

    const paidPokok = memberPokokTxs.reduce((sum, tx) => {
      const amt = Number(tx.amount) || 0;
      if (tx.transaction_type === 'withdrawal') {
        return sum - amt;
      }
      if (!tx.transaction_type || tx.transaction_type === 'deposit') {
        return sum + amt;
      }
      return sum;
    }, 0);

    const e2PokokPaid = memberPokokDeps.reduce((sum, dep) => {
      const ms = parseMonthlySummary(dep.monthly_summary ?? dep.monthly_summary_json);
      const hasMs = Object.keys(ms).length > 0;
      if (!hasMs && !(Number(dep.total_in_all_time || 0) > 0) && !(Number(dep.balance || 0) > 0)) {
        return sum;
      }
      const sumFromMs = Object.values(ms).reduce(
        (s, b) => s + Number(b.in || 0) - Number(b.out || 0),
        0
      );
      return (
        sum +
        Math.max(
          0,
          Number(dep.balance ?? (Number(dep.total_in_all_time || 0) - Number(dep.total_out_all_time || 0))),
          sumFromMs
        )
      );
    }, 0);

    const profilePokok = Number(m.jumlah_simpanan_pokok) || 0;
    const totalPokokPaid = Math.max(0, Math.max(paidPokok, e2PokokPaid, profilePokok));
    const isPokokLunas = totalPokokPaid >= effectivePokokTarget;

    // 2. Baris Simpanan Rutin Bulanan
    const memberRecurringDeps = memberDeps.filter(dep => {
      const dt = getDepositTypeInfo(dep);
      if (isPokokDepositType(dt)) return false;
      const freq = String(dt?.frequency_type || '').toLowerCase();
      if (freq === 'one_time' || freq === 'once' || freq === 'voluntary') return false;
      return true;
    });

    if (memberRecurringDeps.length > 0) {
      // Urutkan simpanan rutin: 1. WAJIB, 2. LEBARAN, 3. BELANJA, dll.
      memberRecurringDeps.sort((a, b) => {
        const dtA = getDepositTypeInfo(a);
        const dtB = getDepositTypeInfo(b);
        return getDepositTypeSortOrder(dtA) - getDepositTypeSortOrder(dtB);
      });

      for (const dep of memberRecurringDeps) {
        const dt = getDepositTypeInfo(dep);
        const typeCode = dt?.code || '';
        const resolvedRate = resolveMemberSavingsRate(
          m.id,
          typeCode || dt?.name || '',
          year,
          month,
          {
            globalTiers: rateTiers || [],
            depositTypes,
            memberLebaranRates,
          }
        );
        const expected = resolvedRate > 0 ? resolvedRate : (dt?.default_amount || 0);

        const depMonthlySummary = parseMonthlySummary(
          dep.monthly_summary ?? dep.monthly_summary_json
        );
        const hasEngine2Summary =
          Object.keys(depMonthlySummary).length > 0 || Number(dep.total_in_all_time || 0) > 0;
        const periodKey = `${year}-${String(month).padStart(2, '0')}`;
        const bucket = depMonthlySummary[periodKey];

        let effectivePaid = 0;
        let isPaidInEngine2 = false;
        if (hasEngine2Summary) {
          effectivePaid = Math.max(0, Number(bucket?.in ?? 0));
          isPaidInEngine2 = Boolean(bucket?.paid);
        } else {
          const memberTxs = txsForMonth.filter(tx => tx.member_deposit_id === dep.id);
          const paid = memberTxs.reduce((sum, tx) => {
            const amt = Number(tx.amount) || 0;
            if (tx.transaction_type === 'withdrawal') {
              return sum - amt;
            }
            return sum + amt;
          }, 0);
          effectivePaid = Math.max(0, paid);
        }

        rows.push({
          nrp: m.nrp,
          nama: m.nama,
          nomor_rekening: m.bank_account_number || '-',
          bank_account_number: m.bank_account_number || '-',
          bulan: month,
          tahun: year,
          kode_simpanan: typeCode,
          telah_dibayar: effectivePaid,
          jumlah_bayar: isPaidInEngine2
            ? 0
            : expected > effectivePaid
              ? expected - effectivePaid
              : 0
        });
      }
    } else {
      // Fallback jika belum memiliki rekening simpanan rutin terdaftar:
      // Sediakan 3 baris simpanan standar bulanan
      const standardCodes = ['WAJIB', 'LEBARAN', 'BELANJA'];
      for (const code of standardCodes) {
        const matchedDt = depositTypes.find(t => (t.code || '').toUpperCase() === code);
        const resolvedRate = resolveMemberSavingsRate(m.id, code, year, month, {
          globalTiers: rateTiers || [],
          depositTypes,
          memberLebaranRates,
        });
        const expected = resolvedRate > 0 ? resolvedRate : (matchedDt?.default_amount || 0);

        rows.push({
          nrp: m.nrp,
          nama: m.nama,
          nomor_rekening: m.bank_account_number || '-',
          bank_account_number: m.bank_account_number || '-',
          bulan: month,
          tahun: year,
          kode_simpanan: code,
          telah_dibayar: 0,
          jumlah_bayar: expected
        });
      }
    }

    // 3. Pengecekan Kondisional Pokok
    if (!isPokokLunas) {
      const sisaPokok = Math.max(0, effectivePokokTarget - totalPokokPaid);
      rows.push({
        nrp: m.nrp,
        nama: m.nama,
        nomor_rekening: m.bank_account_number || '-',
        bank_account_number: m.bank_account_number || '-',
        bulan: month,
        tahun: year,
        kode_simpanan: 'POKOK',
        telah_dibayar: totalPokokPaid,
        jumlah_bayar: sisaPokok
      });
    }
  }

  return rows;
}

function matchesDueDatePeriod(dueDate: unknown, month: number, year: number): boolean {
  if (!dueDate) return false;
  const raw = String(dueDate).trim();
  const match = raw.match(/^(\d{4})-(\d{1,2})/);
  if (match) {
    return Number(match[1]) === year && Number(match[2]) === month;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return false;
  return d.getMonth() + 1 === month && d.getFullYear() === year;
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

function hasGenuineEngine1LoanShape(rawLoan: any): boolean {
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

function buildEngine1SchedulesForBatch(loan: any): any[] {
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
    target_amount: v.target_amount,
    paid_amount: v.paid_amount,
    status: v.status === 'PAID' ? 'paid' : 'unpaid',
  }));
}

async function readActiveLoansCacheSafely(): Promise<Loan[] | null> {
  try {
    const cooldownHit = await getCachedMasterWithinCooldown<Loan[]>('active_loans').catch(
      () => null
    );
    if (cooldownHit && Array.isArray(cooldownHit.data)) {
      return cooldownHit.data;
    }
    const versionsRes = await getServerSyncVersions(['active_loans']).catch(() => null);
    if (
      typeof versionsRes?.versions?.active_loans === 'number' &&
      Number.isFinite(versionsRes.versions.active_loans)
    ) {
      return await getSyncedActiveLoans({ prefetchedVersions: versionsRes });
    }
  } catch {
    // Fallback aman ke fetch server langsung bila cache/sync tidak tersedia
  }
  return null;
}

function normalizeCanonicalDepositAlias(code?: string | null): string {
  const upper = String(code || '').trim().toUpperCase();
  if (upper === 'SP' || upper === 'POKOK') return 'POKOK';
  if (upper === 'SW' || upper === 'WAJIB') return 'WAJIB';
  if (upper === 'SB' || upper === 'BELANJA') return 'BELANJA';
  if (upper === 'SL' || upper === 'SHR' || upper === 'LEBARAN') return 'LEBARAN';
  return upper;
}

/**
 * Menghasilkan workbook template batch update simpanan bulanan lengkap dengan baris pokok kondisional.
 */
export const generateSavingsBatchTemplate = async (
  month: number,
  year: number
): Promise<{ workbook: ExcelJS.Workbook; rows: SavingsTemplateRow[] }> => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet(`Template Simpanan ${month}-${year}`);

  worksheet.columns = [
    { header: 'NRP', key: 'nrp', width: 15 },
    { header: 'Nama', key: 'nama', width: 30 },
    { header: 'Nomor Rekening', key: 'nomor_rekening', width: 20 },
    { header: 'Bulan', key: 'bulan', width: 10 },
    { header: 'Tahun', key: 'tahun', width: 10 },
    { header: 'Kode Simpanan', key: 'kode_simpanan', width: 15 },
    { header: 'Telah Dibayar', key: 'telah_dibayar', width: 20 },
    { header: 'Jumlah Bayar', key: 'jumlah_bayar', width: 20 },
  ];

  const [membersRes, syncedTypes, syncedAccounts, rateTiers, memberLebaranRates] = await Promise.all([
    apiFetch<{ members?: MemberBatchItem[] }>('/api/members?status=aktif', { method: 'GET' }).catch(
      (err) => {
        console.error('Error fetching anggota:', err);
        return { members: [] as MemberBatchItem[] };
      }
    ),
    getDepositTypes().catch(() => [] as DepositTypeItem[]),
    getSyncedMemberDeposits().catch(() => [] as MemberDepositItem[]),
    getRateTiers(undefined, false).catch(() => []),
    getMemberLebaranRates(undefined, true).catch(() => [] as MemberLebaranRate[]),
  ]);

  const hasEngine2SummaryOnList = (list: MemberDepositItem[]) =>
    list.some(
      (d) =>
        Object.keys(parseMonthlySummary(d?.monthly_summary ?? d?.monthly_summary_json)).length > 0 ||
        Number(d?.total_in_all_time || 0) > 0
    );

  let depositTypes: DepositTypeItem[] = Array.isArray(syncedTypes) ? syncedTypes : [];
  let deposits: MemberDepositItem[] = Array.isArray(syncedAccounts) ? syncedAccounts : [];
  let allTxs: Array<DepositTransactionItem & { period_month?: number | null; period_year?: number | null }> = [];

  if (depositTypes.length === 0 || deposits.length === 0 || !hasEngine2SummaryOnList(deposits)) {
    const depositsRes = await apiFetch<{
      accounts?: MemberDepositItem[];
      transactions?: Array<DepositTransactionItem & { period_month?: number | null; period_year?: number | null }>;
      types?: DepositTypeItem[];
    }>('/api/deposits?view=all', { method: 'GET' }).catch((err) => {
      console.error('Error fetching savings batch template data:', err);
      return { accounts: [], transactions: [], types: [] };
    });

    if (depositTypes.length === 0 && Array.isArray(depositsRes?.types)) {
      depositTypes = depositsRes.types;
    }
    const respAccounts = Array.isArray(depositsRes?.accounts) ? depositsRes.accounts : [];
    if (deposits.length === 0) {
      deposits = respAccounts;
    } else if (!hasEngine2SummaryOnList(deposits) && hasEngine2SummaryOnList(respAccounts)) {
      deposits = respAccounts;
    }
    allTxs = Array.isArray(depositsRes?.transactions) ? depositsRes.transactions : [];
  }

  const members: MemberBatchItem[] = Array.isArray(membersRes?.members) ? membersRes.members : [];

  const txs = allTxs.filter((tx) => {
    const txMonth = Number(tx.for_month ?? tx.period_month ?? 0);
    const txYear = Number(tx.for_year ?? tx.period_year ?? 0);
    return txMonth === month && txYear === year;
  });

  const { getRateForPeriod } = buildSavingsRateResolver(rateTiers, depositTypes || [], memberLebaranRates);

  // Ambil nominal tarif Simpanan Pokok aktif
  let pokokTargetAmount = await getActivePokokTariff().catch(() => 0);
  if (!pokokTargetAmount || pokokTargetAmount <= 0) {
    pokokTargetAmount = getRateForPeriod('POKOK', year, month);
  }
  if (!pokokTargetAmount || pokokTargetAmount <= 0) {
    const matchedDt = (depositTypes || []).find(t => isPokokDepositType(t));
    pokokTargetAmount = matchedDt?.default_amount && Number(matchedDt.default_amount) > 0
      ? Number(matchedDt.default_amount)
      : 10000;
  }

  // Ambil riwayat setoran pokok dari semua rekening simpanan pokok anggota
  const pokokDepositIdSet = new Set(
    (deposits || [])
      .filter((d) => {
        const dt = Array.isArray(d.deposit_types) ? d.deposit_types[0] : d.deposit_types;
        if (isPokokDepositType(dt)) return true;
        if (d.deposit_type_id && depositTypes) {
          const match = depositTypes.find((t) => t.id === d.deposit_type_id);
          return isPokokDepositType(match);
        }
        return false;
      })
      .map((d) => d.id)
  );

  const allPokokTxs = allTxs.filter((tx) => pokokDepositIdSet.has(tx.member_deposit_id));

  const rows = buildSavingsTemplateRows(
    members || [],
    deposits || [],
    depositTypes || [],
    txs || [],
    allPokokTxs,
    pokokTargetAmount,
    month,
    year,
    rateTiers,
    memberLebaranRates
  );

  rows.forEach(r => worksheet.addRow(r));

  return { workbook, rows };
};

export const downloadBatchTemplate = async (type: 'savings' | 'loans', month: number, year: number) => {
  let workbook: ExcelJS.Workbook;

  if (type === 'savings') {
    const res = await generateSavingsBatchTemplate(month, year);
    workbook = res.workbook;
  } else {
    workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(`Template Pinjaman ${month}-${year}`);

    worksheet.columns = [
      { header: 'NRP', key: 'nrp', width: 15 },
      { header: 'Nama', key: 'nama', width: 30 },
      { header: 'Nomor Rekening', key: 'nomor_rekening', width: 20 },
      { header: 'ID Pinjaman', key: 'loan_number', width: 40 },
      { header: 'Bulan', key: 'bulan', width: 10 },
      { header: 'Tahun', key: 'tahun', width: 10 },
      { header: 'Target Angsuran', key: 'target_angsuran', width: 20 },
      { header: 'Telah Dibayar', key: 'telah_dibayar', width: 20 },
      { header: 'Jumlah Bayar', key: 'jumlah_bayar', width: 20 },
    ];

    try {
      let activeLoans: any[] = (await readActiveLoansCacheSafely()) ?? [];
      if (activeLoans.length === 0) {
        const scopeRes = await apiFetch<{ loans?: any[] }>('/api/loans?scope=active', {
          method: 'GET',
        }).catch(() => null);
        if (Array.isArray(scopeRes?.loans) && scopeRes.loans.length > 0) {
          activeLoans = scopeRes.loans;
        } else {
          const loansRes = await apiFetch<{ loans?: any[] }>('/api/loans?status=ACTIVE', {
            method: 'GET',
          });
          activeLoans = Array.isArray(loansRes?.loans) ? loansRes.loans : [];
        }
      }

      const loanDetails: Array<{ loan: any; schedules: any[] }> = [];
      const legacyToFetch: any[] = [];

      for (const loan of activeLoans) {
        if (Array.isArray(loan.loan_schedules) && loan.loan_schedules.length > 0) {
          loanDetails.push({ loan, schedules: loan.loan_schedules });
        } else if (hasGenuineEngine1LoanShape(loan)) {
          loanDetails.push({
            loan: normalizeEngine1LoanRow(loan),
            schedules: buildEngine1SchedulesForBatch(loan),
          });
        } else {
          legacyToFetch.push(loan);
        }
      }

      for (let i = 0; i < legacyToFetch.length; i += 10) {
        const chunk = legacyToFetch.slice(i, i + 10);
        const fetched = await Promise.all(
          chunk.map(async (loan) => {
            try {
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
                  : hasGenuineEngine1LoanShape(detailLoan)
                    ? buildEngine1SchedulesForBatch(detailLoan)
                    : [];
              return { loan: detailLoan, schedules };
            } catch {
              return { loan, schedules: [] as any[] };
            }
          })
        );
        loanDetails.push(...fetched);
      }

      const targetPeriod = `${year}-${String(month).padStart(2, '0')}`;
      for (const { loan, schedules } of loanDetails) {
        const member =
          loan.anggota ||
          loan.member ||
          (loan.member_nrp || loan.member_nama
            ? {
                nrp: loan.member_nrp,
                nama: loan.member_nama,
                bank_account_number: loan.member_bank_account_number ?? null,
              }
            : null);
        if (!member) continue;

        const currentSchedule =
          schedules.find((s: any) =>
            matchesDueDatePeriod(s?.due_period ?? s?.due_date, month, year)
          ) ??
          (loan.next_unpaid_period === targetPeriod
            ? schedules.find((s: any) => s?.status !== 'paid')
            : undefined);
        const target = currentSchedule ? Number(currentSchedule.target_amount ?? 0) : 0;
        const paid = currentSchedule ? Number(currentSchedule.paid_amount ?? 0) : 0;

        worksheet.addRow({
          nrp: member.nrp,
          nama: member.nama,
          nomor_rekening: member.bank_account_number || '-',
          loan_number: loan.id,
          bulan: month,
          tahun: year,
          target_angsuran: target,
          telah_dibayar: paid,
          jumlah_bayar: target > paid ? target - paid : 0,
        });
      }
    } catch (lErr) {
      console.error('Error fetching loans data:', lErr);
    }
  }

  if (typeof window !== 'undefined' && window.URL && document.createElement) {
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `Template_${type}_${month}_${year}.xlsx`;
    anchor.click();
    window.URL.revokeObjectURL(url);
  }
};

export const parseBatchUpdateFile = async (file: File, type: 'savings' | 'loans', month: number, year: number): Promise<BatchPreviewRow[]> => {
    const arrayBuffer = typeof (file as any).arrayBuffer === 'function'
      ? await (file as any).arrayBuffer()
      : file;
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(arrayBuffer);
    const worksheet = workbook.getWorksheet(1);
    
    if (!worksheet) throw new Error('Worksheet tidak ditemukan');

    const results: BatchPreviewRow[] = [];
    
    // Helper to get string
    const getVal = (row: ExcelJS.Row, col: number) => {
        let val = row.getCell(col).value;
        if (typeof val === 'object' && val !== null) {
            const richObj: any = val;
            val = richObj.result || richObj.text || '';
        }
        return val?.toString().trim() || '';
    };

    if (type === 'savings') {
        const [membersRes, syncedAccounts] = await Promise.all([
            apiFetch<{ members?: any[] }>('/api/members', { method: 'GET' }),
            getSyncedMemberDeposits().catch(() => [] as any[]),
        ]);
        let accountsList = Array.isArray(syncedAccounts) ? syncedAccounts : [];
        if (accountsList.length === 0) {
            const accountsRes = await apiFetch<{ accounts?: any[] }>('/api/deposits?view=accounts', { method: 'GET' });
            accountsList = Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : [];
        }

        const accountsByMemberId = new Map<string, any[]>();
        for (const acc of accountsList) {
            if (!acc?.member_id) continue;
            const list = accountsByMemberId.get(acc.member_id) || [];
            list.push(acc);
            accountsByMemberId.set(acc.member_id, list);
        }

        const memberMap = new Map<string, any>();
        for (const m of membersRes?.members || []) {
            if (!m?.nrp) continue;
            const existingDeps = Array.isArray(m.member_deposits) ? m.member_deposits : [];
            const fetchedDeps = accountsByMemberId.get(m.id) || [];
            memberMap.set(String(m.nrp).trim(), {
                ...m,
                member_deposits: fetchedDeps.length > 0 ? fetchedDeps : existingDeps,
            });
        }

        worksheet.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const nrp = getVal(row, 1);
            if (!nrp) return;
            
            // Kolom 7: Telah Dibayar, Kolom 8: Jumlah Bayar
            const nominalLamaStr = getVal(row, 7);
            const nominalBaruStr = getVal(row, 8); 
            const nominal_baru = parseFloat(nominalBaruStr.replace(/[^0-9.-]+/g, '')) || 0;
            const nominal_lama = parseFloat(nominalLamaStr.replace(/[^0-9.-]+/g, '')) || 0;
            const kode_simpanan = getVal(row, 6).trim().toUpperCase();
            const canonicalKode = normalizeCanonicalDepositAlias(kode_simpanan);

            const m = memberMap.get(nrp);
            let status: 'READY' | 'MISMATCH' | 'ERROR' = 'READY';
            let ref_id = undefined;

            if (!m) {
                status = 'ERROR'; // NRP not found
            } else {
                const isPokok = kode_simpanan === 'POKOK' || kode_simpanan === 'SP';
                const depList = Array.isArray(m.member_deposits) ? m.member_deposits : [];
                const dep = depList.find((d: any) => {
                    const dt = Array.isArray(d.deposit_types) ? d.deposit_types[0] : d.deposit_types;
                    if (isPokok) {
                        return isPokokDepositType(dt);
                    }
                    const dtCode = (dt?.code || '').toUpperCase();
                    return dtCode === kode_simpanan || normalizeCanonicalDepositAlias(dtCode) === canonicalKode;
                });

                if (dep) {
                    ref_id = dep.id;
                    status = 'READY';
                } else if (isPokok) {
                    // Jika anggota belum memiliki entri member_deposits bertipe POKOK,
                    // tandai status tetap READY (akan dibuat otomatis saat eksekusi)
                    status = 'READY';
                    ref_id = undefined;
                } else {
                    status = 'MISMATCH';
                }
            }

            results.push({
                nrp,
                nama: m ? m.nama : getVal(row, 2),
                nomor_rekening: getVal(row, 3),
                periode: `${month.toString().padStart(2, '0')}/${year}`,
                jenis_tagihan: kode_simpanan,
                nominal_lama,
                nominal_baru,
                status,
                ref_id,
                member_id: m?.id
            });
        });
    } else {
        worksheet.eachRow((row, rowNumber) => {
            if (rowNumber === 1) return;
            const nrp = getVal(row, 1);
            if (!nrp) return;
            
            // Kolom 8: Telah Dibayar, Kolom 9: Jumlah Bayar
            const nominalLamaStr = getVal(row, 8);
            const nominalBaruStr = getVal(row, 9);
            const nominal_baru = parseFloat(nominalBaruStr.replace(/[^0-9.-]+/g, '')) || 0;
            const nominal_lama = parseFloat(nominalLamaStr.replace(/[^0-9.-]+/g, '')) || 0;

            const loan_number = getVal(row, 4);

            results.push({
                nrp,
                nama: getVal(row, 2),
                nomor_rekening: getVal(row, 3),
                periode: `${month.toString().padStart(2, '0')}/${year}`,
                jenis_tagihan: `Pinjaman: ${loan_number}`,
                nominal_lama,
                nominal_baru,
                status: loan_number ? 'READY' : 'ERROR',
                ref_id: loan_number
            });
        });
    }

    return results;
};

export const executeBatchUpdate = async (
    payload: BatchPreviewRow[],
    type: 'savings' | 'loans',
    month: number,
    year: number,
    onProgress?: (processed: number, total: number) => void
): Promise<BatchExecutionSummary> => {
    const isPokokTag = (tag: string) => {
        const t = (tag || '').trim().toUpperCase();
        return t === 'POKOK' || t === 'SP';
    };

    // Valid rows: status READY and nominal_baru > 0
    const validRows = payload.filter(r => {
        if (r.status !== 'READY' || r.nominal_baru <= 0) return false;
        if (type === 'loans') {
            return r.nominal_baru !== r.nominal_lama;
        }
        return true;
    });

    if (validRows.length === 0) {
        throw new Error("Tidak ada data dengan nominal pembayaran > 0 yang valid untuk diproses.");
    }

    // Sequential chunked bulk operations (250 rows/request) via Cloudflare D1 /api/deposits/import
    if (type === 'savings') {
        // Deduplicate by (member_id || nrp, jenis_tagihan) keeping last valid row
        const dedupedRows = new Map<string, BatchPreviewRow>();
        for (const r of validRows) {
            const memberKey = String(r.member_id || r.nrp || '').trim();
            const typeKey = String(r.jenis_tagihan || '').trim().toUpperCase();
            dedupedRows.set(`${memberKey}::${typeKey}`, r);
        }
        const uniqueSavingsRows = Array.from(dedupedRows.values());
        const pokokRows = uniqueSavingsRows.filter(r => isPokokTag(r.jenis_tagihan));
        const recurringRows = uniqueSavingsRows.filter(r => !isPokokTag(r.jenis_tagihan));
        const effectivePeriodDate = getEffectivePeriodDateIso(year, month);

        const importRows = uniqueSavingsRows.map(r => ({
            member_id: r.member_id,
            nrp: r.nrp,
            deposit_type_code: r.jenis_tagihan,
            amount: r.nominal_baru,
            period_month: month,
            period_year: year,
            for_month: month,
            for_year: year,
            transaction_date: effectivePeriodDate,
            payment_method: 'potong_gaji',
            description: isPokokTag(r.jenis_tagihan)
                ? 'Setoran Simpanan Pokok via Update Massal Bulanan'
                : `Batch Update ${month}/${year}`,
        }));

        const CHUNK_SIZE = 250;
        const batchRef = `BATCH-${year}-${String(month).padStart(2, '0')}`;
        let processed = 0;
        onProgress?.(0, importRows.length);

        for (let i = 0; i < importRows.length; i += CHUNK_SIZE) {
            const chunk = importRows.slice(i, i + CHUNK_SIZE);
            await apiFetch<{ success?: boolean; importedCount?: number }>('/api/deposits/import', {
                method: 'POST',
                body: JSON.stringify({
                    mode: 'salary_deduction',
                    batch_ref: batchRef,
                    rows: chunk,
                }),
            });
            processed = Math.min(processed + chunk.length, importRows.length);
            onProgress?.(processed, importRows.length);
        }

        await invalidateMasterCache('member_deposits');

        return {
            success: true,
            totalProcessed: uniqueSavingsRows.length,
            recurringCount: recurringRows.length,
            pokokCount: pokokRows.length,
            message: `Update massal simpanan berhasil diproses (${recurringRows.length} simpanan rutin, ${pokokRows.length} simpanan pokok).`
        };
    } else {
        // Loans Engine 1: gunakan cache 'active_loans' / virtual schedule + batch_fifo (1 kas konsolidasi),
        // dengan fallback kompatibel untuk jadwal legacy.
        const uniqueLoanIds = Array.from(
            new Set(validRows.map((r) => String(r.ref_id || '').trim()).filter(Boolean))
        );

        const loanById = new Map<string, any>();
        const schedulesByLoanId = new Map<string, any[]>();

        const cachedLoans = await readActiveLoansCacheSafely();
        if (Array.isArray(cachedLoans) && cachedLoans.length > 0) {
            for (const cLoan of cachedLoans) {
                if (!cLoan?.id) continue;
                loanById.set(cLoan.id, cLoan);
                if (hasGenuineEngine1LoanShape(cLoan)) {
                    schedulesByLoanId.set(cLoan.id, buildEngine1SchedulesForBatch(cLoan));
                }
            }
        }

        const missingLoanIds = uniqueLoanIds.filter((id) => !schedulesByLoanId.has(id));
        for (let i = 0; i < missingLoanIds.length; i += 10) {
            const chunk = missingLoanIds.slice(i, i + 10);
            await Promise.all(
                chunk.map(async (loanId) => {
                    const detailRes = await apiFetch<{ loan?: any; schedules?: any[] }>(
                        `/api/loans/${encodeURIComponent(loanId)}`,
                        { method: 'GET' }
                    );
                    const detailLoan = detailRes?.loan;
                    if (detailLoan) {
                        loanById.set(loanId, detailLoan);
                    }
                    const rawScheds = Array.isArray(detailRes?.schedules)
                        ? detailRes.schedules
                        : Array.isArray(detailLoan?.loan_schedules)
                          ? detailLoan.loan_schedules
                          : [];
                    const schedules =
                        rawScheds.length > 0
                            ? rawScheds
                            : hasGenuineEngine1LoanShape(detailLoan)
                              ? buildEngine1SchedulesForBatch(detailLoan)
                              : [];
                    schedulesByLoanId.set(loanId, schedules);
                })
            );
        }

        const targetPeriod = `${year}-${String(month).padStart(2, '0')}`;
        const effectiveTxDate = getEffectivePeriodDateIso(year, month);
        const engine1FifoItems: Array<Record<string, unknown>> = [];
        let processedLoans = 0;
        onProgress?.(0, validRows.length);

        for (const r of validRows) {
            const loanId = String(r.ref_id || '').trim();
            if (!loanId) continue;

            const loan = loanById.get(loanId);
            const schedules = schedulesByLoanId.get(loanId) || [];
            const sched =
                schedules.find((s) =>
                    matchesDueDatePeriod(s?.due_period ?? s?.due_date, month, year)
                ) ??
                (loan?.next_unpaid_period === targetPeriod
                    ? schedules.find((s) => s?.status !== 'paid')
                    : undefined);

            const isEngine1Row =
                hasGenuineEngine1LoanShape(loan) ||
                Boolean(sched?.id && parseVirtualLoanScheduleId(String(sched.id)));

            if (!sched && !isEngine1Row) continue;

            const currentPaid = Number(sched?.paid_amount ?? 0);
            const delta = r.nominal_baru - currentPaid;
            if (delta === 0) continue;

            if (isEngine1Row) {
                const parsedVirt = sched?.id
                    ? parseVirtualLoanScheduleId(String(sched.id))
                    : null;
                const resolvedTermNumber =
                    parsedVirt?.termNumber ??
                    (sched?.term_number !== undefined
                        ? Number(sched.term_number)
                        : sched?.period_number !== undefined
                          ? Number(sched.period_number)
                          : undefined);

                if (delta < 0 && sched) {
                    await apiFetch('/api/loans/repayments', {
                        method: 'POST',
                        body: JSON.stringify({
                            action: 'cancel_pembayaran',
                            loan_id: sched.loan_id || loanId,
                            schedule_id: sched.id,
                            ...(resolvedTermNumber !== undefined
                                ? { term_number: resolvedTermNumber }
                                : {}),
                            period: targetPeriod,
                        }),
                    });
                    if (r.nominal_baru > 0) {
                        engine1FifoItems.push({
                            loan_id: sched.loan_id || loanId,
                            ...(loan?.loan_type_code
                                ? { loan_type_code: loan.loan_type_code }
                                : {}),
                            schedule_id: sched.id,
                            ...(resolvedTermNumber !== undefined
                                ? { term_number: resolvedTermNumber }
                                : {}),
                            period: targetPeriod,
                            amount: Math.round(r.nominal_baru),
                            payment_date: effectiveTxDate,
                            ...(loan?.anggota?.satker || loan?.member_satker
                                ? { satker: loan.anggota?.satker ?? loan.member_satker }
                                : {}),
                            notes: `Batch Update Potong Gaji ${month}/${year}`,
                        });
                    } else {
                        processedLoans++;
                        onProgress?.(processedLoans, validRows.length);
                    }
                } else if (delta > 0) {
                    const effectiveSchedId =
                        sched?.id ??
                        (resolvedTermNumber !== undefined
                            ? formatVirtualLoanScheduleId(loanId, resolvedTermNumber)
                            : undefined);
                    engine1FifoItems.push({
                        loan_id: sched?.loan_id || loanId,
                        ...(loan?.loan_type_code ? { loan_type_code: loan.loan_type_code } : {}),
                        ...(effectiveSchedId ? { schedule_id: effectiveSchedId } : {}),
                        ...(resolvedTermNumber !== undefined
                            ? { term_number: resolvedTermNumber }
                            : {}),
                        period: targetPeriod,
                        amount: Math.round(delta),
                        payment_date: effectiveTxDate,
                        ...(loan?.anggota?.satker || loan?.member_satker
                            ? { satker: loan.anggota?.satker ?? loan.member_satker }
                            : {}),
                        notes: `Batch Update Potong Gaji ${month}/${year}`,
                    });
                }
                continue;
            }

            if (delta > 0) {
                await apiFetch('/api/loans/repayments', {
                    method: 'POST',
                    body: JSON.stringify({
                        action: 'pay',
                        loan_id: sched.loan_id || loanId,
                        schedule_id: sched.id,
                        amount_paid: delta,
                        payment_method: 'batch_transfer',
                        transaction_date: effectiveTxDate,
                        notes: `Batch Update Correction ${month}/${year}`,
                    }),
                });
            } else {
                await apiFetch('/api/loans/repayments', {
                    method: 'POST',
                    body: JSON.stringify({
                        action: 'cancel_payment',
                        schedule_id: sched.id,
                    }),
                });
                if (r.nominal_baru > 0) {
                    await apiFetch('/api/loans/repayments', {
                        method: 'POST',
                        body: JSON.stringify({
                            action: 'pay',
                            loan_id: sched.loan_id || loanId,
                            schedule_id: sched.id,
                            amount_paid: r.nominal_baru,
                            payment_method: 'batch_transfer',
                            transaction_date: effectiveTxDate,
                            notes: `Batch Update Correction ${month}/${year}`,
                        }),
                    });
                }
            }
            processedLoans++;
            onProgress?.(processedLoans, validRows.length);
        }

        if (engine1FifoItems.length > 0) {
            const CHUNK_SIZE = 250;
            const batchRef = `BATCH-LOAN-${year}-${String(month).padStart(2, '0')}`;
            for (let i = 0; i < engine1FifoItems.length; i += CHUNK_SIZE) {
                const chunk = engine1FifoItems.slice(i, i + CHUNK_SIZE);
                await apiFetch('/api/loans/repayments', {
                    method: 'POST',
                    body: JSON.stringify({
                        action: 'batch_fifo',
                        batch_ref: batchRef,
                        year,
                        month,
                        cutoff_date: effectiveTxDate,
                        payment_method: 'potong_gaji',
                        record_cash_flow: true,
                        items: chunk,
                    }),
                });
                processedLoans += chunk.length;
                onProgress?.(processedLoans, validRows.length);
            }
        }

        await invalidateMasterCache('active_loans');

        return {
            success: true,
            totalProcessed: processedLoans,
            loansCount: processedLoans,
            message: `Update massal pinjaman berhasil diproses (${processedLoans} pinjaman).`
        };
    }
};
