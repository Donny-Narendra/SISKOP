import {
  applyLebaranMassPayout,
  cancelLebaranPayout,
  parseDepositSummaryJson,
  type DepositEngineState,
} from '../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { hydrateDepositEngineState } from '../../lib/depositEngineD1';
import type { AppPagesFunction } from '../../lib/types';

export type DisbursementCycleStatus = 'DRAFT' | 'APPROVED' | 'COMPLETED' | 'REJECTED';
export type DisbursementCycleSource = 'HISTORICAL_INPUT' | 'MASSAL' | 'MANUAL';

export interface LebaranDisbursementCycleRow {
  id: string;
  cycle_name: string;
  disbursement_date: string;
  cut_off_date: string | null;
  source_type: DisbursementCycleSource;
  total_members: number;
  total_amount: number;
  status: DisbursementCycleStatus;
  notes: string | null;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface LebaranDisbursementItemRow {
  id: string;
  cycle_id: string;
  member_id: string;
  nrp: string | null;
  member_name: string | null;
  bank_account: string | null;
  amount_disbursed: number;
  created_at: string;
}

export interface DepositHistorySegment {
  count: number;
  amount: number;
  label: string;
}

export interface LebaranSimulationMember {
  memberId: string;
  memberDepositId?: string;
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir: string | null;
  bankAccount: string;
  bankName: string;
  saldoLebaran: number;
  currentTotalBalance: number;
  eligibleAmount: number;
  remainingAfterDisbursement: number;
  breakdownSummary: string;
  hasActiveLoan: boolean;
  activeLoanRemaining: number;
  depositHistorySummary: string;
  depositHistorySegments: DepositHistorySegment[];
}

export interface LebaranSimulationSummary {
  totalMembers: number;
  totalAmount: number;
  averageAmount: number;
  cutOffDate: string | null;
  totalCurrentBalance: number;
  totalRemainingAfterDisbursement: number;
  members: LebaranSimulationMember[];
}

export interface LebaranEngineAccountRow {
  member_deposit_id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  deposit_type_name: string;
  dt_usage_mode: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string | null;
  is_terminated: number;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  nomor_referensi: string | null;
  nrp: string;
  nama: string;
  satker: string | null;
  tanggal_lahir: string | null;
  bank_account_number: string | null;
  bank_name: string | null;
  joined_at: string | null;
  member_created_at: string | null;
}

interface DepositTxSimulationRow {
  amount: number;
  for_year: number | null;
  for_month: number | null;
  description?: string | null;
  notes?: string | null;
}

interface ActiveLoanAggRow {
  id: string;
  member_id: string;
  amount: number;
  principal_amount: number;
  sisa_pinjaman: number;
  status: string;
  schedule_count: number;
  schedule_remaining: number;
  repayment_count: number;
  repayment_paid_total: number;
}

const SHORT_MONTH_LABELS_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Ags',
  'Sep',
  'Okt',
  'Nov',
  'Des',
] as const;

export function isLebaranDepositType(code?: string | null, name?: string | null): boolean {
  const c = (code || '').toUpperCase().trim();
  const n = (name || '').toLowerCase().trim();
  return (
    c.includes('LEBARAN') ||
    c === 'SL' ||
    c === 'THR' ||
    n.includes('lebaran') ||
    n.includes('hari raya')
  );
}

export function normalizeCutOffDateOnly(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return getTodayJakartaIso(parsed);
}

export function buildEffectiveDisbursementTimestamp(dateOnly: string): string {
  const cleanDate = normalizeCutOffDateOnly(dateOnly) || getTodayJakartaIso();
  return `${cleanDate}T12:00:00+07:00`;
}

export function resolveCycleEffectiveDate(
  cycle?: Partial<LebaranDisbursementCycleRow> | null
): string | null {
  if (!cycle) return null;
  return (
    normalizeCutOffDateOnly(cycle.cut_off_date) ||
    normalizeCutOffDateOnly(cycle.disbursement_date) ||
    normalizeCutOffDateOnly(cycle.approved_at) ||
    normalizeCutOffDateOnly(cycle.created_at) ||
    null
  );
}

export function formatBulkLebaranCashFlowDescription(
  cycleName: string,
  recipientCount: number,
  totalAmount: number
): string {
  const cleanCycleName = (cycleName || '').trim() || 'Simpanan Lebaran';
  const count = Math.max(0, Math.round(Number(recipientCount || 0)));
  const formattedTotal = new Intl.NumberFormat('id-ID').format(
    Math.round(Number(totalAmount || 0))
  );
  return `Pencairan Massal Simpanan Lebaran (${cleanCycleName}) — ${count} Anggota (Rp ${formattedTotal})`;
}

export function formatCompactK(amount: number): string {
  const val = Math.round(Number(amount || 0));
  if (val >= 1000 && val % 1000 === 0) {
    return `${val / 1000}k`;
  }
  if (val >= 1000) {
    return `${(val / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${val}`;
}

function formatCompactKWithSep(amount: number): string {
  const val = Math.round(Number(amount || 0));
  if (val >= 1000) {
    const thousands = val / 1000;
    if (val % 1000 === 0) {
      return `${Math.round(thousands).toLocaleString('id-ID')}k`;
    }
    return `${thousands.toLocaleString('id-ID', { maximumFractionDigits: 1 })}k`;
  }
  return val.toLocaleString('id-ID');
}

export function buildDepositBreakdownSummary(
  depositAmounts: number[],
  fallbackTotalBalance: number
): { summaryText: string; segments: DepositHistorySegment[] } {
  const cleanAmounts = depositAmounts.filter((a) => Number(a) > 0);
  if (cleanAmounts.length === 0) {
    if (fallbackTotalBalance > 0) {
      const roundedFallback = Math.round(Number(fallbackTotalBalance));
      const singleLabel = `1x${formatCompactK(roundedFallback)}`;
      return {
        summaryText: `(${singleLabel})`,
        segments: [{ count: 1, amount: roundedFallback, label: singleLabel }],
      };
    }
    return { summaryText: '-', segments: [] };
  }

  const segments: DepositHistorySegment[] = [];
  for (const amt of cleanAmounts) {
    const rounded = Math.round(Number(amt));
    const last = segments[segments.length - 1];
    if (last && last.amount === rounded) {
      last.count += 1;
      last.label = `${last.count}x${formatCompactK(rounded)}`;
    } else {
      segments.push({
        count: 1,
        amount: rounded,
        label: `1x${formatCompactK(rounded)}`,
      });
    }
  }

  return {
    summaryText: `(${segments.map((s) => s.label).join(', ')})`,
    segments,
  };
}

export function isOpeningBalanceDeposit(tx: {
  description?: string | null;
  notes?: string | null;
}): boolean {
  const desc = String(tx?.description || '').toLowerCase();
  const notes = String(tx?.notes || '').toLowerCase();
  const combined = `${desc} ${notes}`;
  return (
    combined.includes('saldo awal') ||
    combined.includes('cut-off') ||
    combined.includes('cutoff')
  );
}

function resolveTxDateOnly(tx: {
  transaction_date?: string | null;
  created_at?: string | null;
}): string | null {
  return (
    normalizeCutOffDateOnly(tx?.transaction_date) ||
    normalizeCutOffDateOnly(tx?.created_at) ||
    null
  );
}

export function isTransactionEligibleForCutOff(
  tx: {
    transaction_type?: string | null;
    for_year?: number | null;
    for_month?: number | null;
    transaction_date?: string | null;
    created_at?: string | null;
    description?: string | null;
    notes?: string | null;
  },
  cutOffDate: string
): boolean {
  const normalizedCutOff = normalizeCutOffDateOnly(cutOffDate);
  if (!normalizedCutOff) return true;

  const cutOffYM = normalizedCutOff.slice(0, 7);
  const forYear = Number(tx?.for_year || 0);
  const forMonth = Number(tx?.for_month || 0);
  const hasPeriod = forYear > 0 && forMonth > 0;
  const periodYM = hasPeriod
    ? `${String(forYear).padStart(4, '0')}-${String(forMonth).padStart(2, '0')}`
    : null;
  const txDate = resolveTxDateOnly(tx);

  if (tx?.transaction_type === 'deposit') {
    if (isOpeningBalanceDeposit(tx)) {
      if (periodYM !== null && periodYM < cutOffYM) return true;
      if (txDate !== null) return txDate <= normalizedCutOff;
      return periodYM === null;
    }

    if (periodYM !== null) {
      return periodYM < cutOffYM;
    }

    return txDate === null || txDate <= normalizedCutOff;
  }

  if (tx?.transaction_type === 'withdrawal') {
    return txDate === null || txDate <= normalizedCutOff;
  }

  return false;
}

export function buildCutOffBreakdownSummary(
  eligibleDeposits: DepositTxSimulationRow[],
  fallbackAmount: number
): string {
  const positiveDeposits = (eligibleDeposits || []).filter(
    (tx) => Number(tx?.amount || 0) > 0
  );

  if (positiveDeposits.length === 0) {
    return buildDepositBreakdownSummary([], fallbackAmount).summaryText;
  }

  const openingDeposits = positiveDeposits.filter((tx) => isOpeningBalanceDeposit(tx));
  const regularDeposits = positiveDeposits.filter((tx) => !isOpeningBalanceDeposit(tx));
  const monthlyRegular = regularDeposits.filter(
    (tx) => Number(tx?.for_year || 0) > 0 && Number(tx?.for_month || 0) > 0
  );
  const otherRegular = regularDeposits.filter(
    (tx) => !(Number(tx?.for_year || 0) > 0 && Number(tx?.for_month || 0) > 0)
  );

  if (openingDeposits.length === 0 && monthlyRegular.length === 0) {
    return buildDepositBreakdownSummary(
      regularDeposits.map((tx) => Number(tx.amount || 0)),
      fallbackAmount
    ).summaryText;
  }

  const parts: string[] = [];

  if (openingDeposits.length > 0) {
    const openingSum = openingDeposits.reduce(
      (sum, tx) => sum + Number(tx.amount || 0),
      0
    );
    parts.push(`Saldo Awal (Rp ${formatCompactKWithSep(openingSum)})`);
  }

  if (monthlyRegular.length > 0) {
    const sortedMonthly = [...monthlyRegular].sort((a, b) => {
      const yearDiff = Number(a.for_year || 0) - Number(b.for_year || 0);
      if (yearDiff !== 0) return yearDiff;
      return Number(a.for_month || 0) - Number(b.for_month || 0);
    });

    const first = sortedMonthly[0];
    const last = sortedMonthly[sortedMonthly.length - 1];
    const m1 = SHORT_MONTH_LABELS_ID[Number(first.for_month) - 1] || String(first.for_month);
    const m2 = SHORT_MONTH_LABELS_ID[Number(last.for_month) - 1] || String(last.for_month);
    const y1 = Number(first.for_year);
    const y2 = Number(last.for_year);

    const periodLabel =
      sortedMonthly.length === 1
        ? `${m1} ${y1}`
        : y1 === y2
          ? `${m1}–${m2} ${y1}`
          : `${m1} ${y1}–${m2} ${y2}`;

    const firstAmt = Math.round(Number(sortedMonthly[0].amount || 0));
    const allEqual = sortedMonthly.every(
      (tx) => Math.round(Number(tx.amount || 0)) === firstAmt
    );

    if (allEqual) {
      parts.push(
        `${sortedMonthly.length} bln (${periodLabel} @ Rp ${formatCompactKWithSep(firstAmt)})`
      );
    } else {
      const segText = buildDepositBreakdownSummary(
        sortedMonthly.map((tx) => Number(tx.amount || 0)),
        0
      ).summaryText;
      parts.push(`${sortedMonthly.length} bln (${periodLabel} ${segText})`);
    }
  }

  if (otherRegular.length > 0) {
    const otherSum = otherRegular.reduce(
      (sum, tx) => sum + Number(tx.amount || 0),
      0
    );
    parts.push(
      `${otherRegular.length}x setoran lain (Rp ${formatCompactKWithSep(otherSum)})`
    );
  }

  return parts.join(' + ');
}

export function formatCycleRow(row: Record<string, unknown>): LebaranDisbursementCycleRow {
  return {
    id: String(row.id),
    cycle_name: String(row.cycle_name ?? ''),
    disbursement_date: String(row.disbursement_date ?? ''),
    cut_off_date: row.cut_off_date ? String(row.cut_off_date) : null,
    source_type: (row.source_type as DisbursementCycleSource) || 'MASSAL',
    total_members: toIntRupiah(row.total_members, 0),
    total_amount: toIntRupiah(row.total_amount, 0),
    status: (row.status as DisbursementCycleStatus) || 'DRAFT',
    notes: row.notes ? String(row.notes) : null,
    created_by: row.created_by ? String(row.created_by) : null,
    approved_by: row.approved_by ? String(row.approved_by) : null,
    approved_at: row.approved_at ? String(row.approved_at) : null,
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

export async function resolveValidUserId(
  db: D1Database,
  candidateUserId: string | null | undefined
): Promise<string | null> {
  const id = typeof candidateUserId === 'string' ? candidateUserId.trim() : '';
  if (!id) return null;
  const userRow = await db
    .prepare('SELECT id FROM users WHERE id = ? LIMIT 1')
    .bind(id)
    .first<{ id: string }>();
  return userRow ? userRow.id : null;
}

export function isEffectiveLebaranAccount(row: {
  deposit_type_code?: string | null;
  deposit_type_name?: string | null;
  dt_usage_mode?: string | null;
}): boolean {
  const mode = String(row.dt_usage_mode ?? '')
    .trim()
    .toUpperCase();
  if (mode === 'PENCAIRAN_MASSAL') return true;
  if (mode === 'KHUSUS_BELANJA_POS') return false;
  return isLebaranDepositType(row.deposit_type_code, row.deposit_type_name);
}

export function hydrateLebaranEngineState(row: LebaranEngineAccountRow): DepositEngineState {
  return hydrateDepositEngineState({
    id: row.member_deposit_id,
    member_id: row.member_id,
    deposit_type_id: row.deposit_type_id,
    deposit_type_code: row.deposit_type_code,
    dt_code: row.deposit_type_code,
    dt_usage_mode: 'PENCAIRAN_MASSAL',
    balance: row.balance,
    total_in_all_time: row.total_in_all_time,
    total_out_all_time: row.total_out_all_time,
    last_paid_period: row.last_paid_period,
    custom_monthly_rate: row.custom_monthly_rate,
    status: row.status,
    is_terminated: row.is_terminated,
    monthly_summary_json: row.monthly_summary_json,
    yearly_summary_json: row.yearly_summary_json,
  });
}

export function applySafeLebaranMassPayout(
  state: DepositEngineState,
  periodKey: string,
  payoutDate: string,
  ref: string
): {
  nextState: DepositEngineState;
  payoutAmount: number;
  payoutDate: string;
  ref: string;
} {
  const hadEmptySummary = Object.keys(state.monthly_summary).length === 0 && state.balance > 0;
  const result = applyLebaranMassPayout(state, periodKey, payoutDate, ref);
  if (!hadEmptySummary) {
    return result;
  }

  const nextMonthly = { ...result.nextState.monthly_summary };
  if (nextMonthly[periodKey]) {
    nextMonthly[periodKey] = {
      ...nextMonthly[periodKey],
      end_bal: 0,
    };
  }
  return {
    ...result,
    nextState: {
      ...result.nextState,
      balance: 0,
      total_in_all_time: Math.max(state.total_in_all_time, state.balance),
      total_out_all_time: state.total_out_all_time + result.payoutAmount,
      monthly_summary: nextMonthly,
    },
  };
}

export function applySafeCancelLebaranPayout(
  state: DepositEngineState,
  periodKey: string,
  payoutAmount: number,
  ref: string
): DepositEngineState {
  const restored = cancelLebaranPayout(state, periodKey, payoutAmount, ref);
  if (restored.total_in_all_time === 0 && state.total_in_all_time >= payoutAmount) {
    return {
      ...restored,
      balance: state.balance + payoutAmount,
      total_in_all_time: state.total_in_all_time,
      total_out_all_time: Math.max(0, state.total_out_all_time - payoutAmount),
    };
  }
  return restored;
}

export async function fetchEligibleLebaranEngineAccounts(
  db: D1Database,
  options?: {
    satker?: string | null;
    requirePositiveBalance?: boolean;
    requireActiveMember?: boolean;
  }
): Promise<LebaranEngineAccountRow[]> {
  const normalizedSatker = normalizeSatker(options?.satker);
  const requirePositive = options?.requirePositiveBalance !== false;
  const requireActiveMember = options?.requireActiveMember !== false;

  const whereClauses: string[] = [
    `(
      UPPER(COALESCE(dt.usage_mode, '')) = 'PENCAIRAN_MASSAL'
      OR UPPER(dt.code) LIKE '%LEBARAN%'
      OR UPPER(dt.code) IN ('SL', 'SHR', 'THR')
      OR LOWER(dt.name) LIKE '%lebaran%'
      OR LOWER(dt.name) LIKE '%hari raya%'
    )`,
    'COALESCE(md.is_terminated, 0) = 0',
    "UPPER(COALESCE(md.status, 'ACTIVE')) = 'ACTIVE'",
  ];
  const bindings: unknown[] = [];

  if (requirePositive) {
    whereClauses.push('md.balance > 0');
  }
  if (requireActiveMember) {
    whereClauses.push(
      "LOWER(COALESCE(a.status, '')) = 'aktif'",
      "(a.membership_status IS NULL OR TRIM(a.membership_status) = '' OR UPPER(TRIM(a.membership_status)) = 'ACTIVE')"
    );
  }
  if (normalizedSatker) {
    whereClauses.push("UPPER(TRIM(COALESCE(a.satker, ''))) = ?");
    bindings.push(normalizedSatker);
  }

  const sql = `SELECT
       md.id AS member_deposit_id,
       md.member_id,
       md.deposit_type_id,
       COALESCE(NULLIF(TRIM(md.deposit_type_code), ''), dt.code) AS deposit_type_code,
       dt.name AS deposit_type_name,
       dt.usage_mode AS dt_usage_mode,
       md.balance,
       md.total_in_all_time,
       md.total_out_all_time,
       md.last_paid_period,
       md.custom_monthly_rate,
       md.status,
       md.is_terminated,
       md.monthly_summary_json,
       md.yearly_summary_json,
       a.nomor_referensi,
       a.nrp,
       a.nama,
       a.satker,
       a.tanggal_lahir,
       a.bank_account_number,
       a.bank_name,
       a.joined_at,
       a.created_at AS member_created_at
     FROM member_deposits md
     JOIN deposit_types dt ON dt.id = md.deposit_type_id
     JOIN anggota a ON a.id = md.member_id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY a.nama ASC`;

  const res =
    bindings.length > 0
      ? await db.prepare(sql).bind(...bindings).all<LebaranEngineAccountRow>()
      : await db.prepare(sql).all<LebaranEngineAccountRow>();

  return (res.results ?? []).filter((row) => {
    if (!isEffectiveLebaranAccount(row)) return false;
    if (normalizedSatker && normalizeSatker(row.satker) !== normalizedSatker) return false;
    return true;
  });
}

function buildBreakdownFromMonthlySummary(
  monthlySummaryRaw: unknown,
  totalBalance: number
): {
  breakdownSummary: string;
  depositHistorySummary: string;
  depositHistorySegments: DepositHistorySegment[];
} {
  const summaryMap = parseDepositSummaryJson(monthlySummaryRaw);
  const sortedKeys = Object.keys(summaryMap).sort();

  let lastResetIdx = -1;
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const b = summaryMap[sortedKeys[i]];
    if (b && (b.end_bal <= 0 || b.out > 0)) {
      lastResetIdx = i;
    }
  }

  const candidateKeys = sortedKeys.slice(lastResetIdx + 1);
  const positiveBuckets: DepositTxSimulationRow[] = [];
  let sumIn = 0;

  for (const key of candidateKeys) {
    const b = summaryMap[key];
    if (!b || b.in <= 0) continue;
    const m = key.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
    positiveBuckets.push({
      amount: b.in,
      for_year: m ? Number(m[1]) : null,
      for_month: m ? Number(m[2]) : null,
      description: null,
      notes: null,
    });
    sumIn += b.in;
  }

  if (positiveBuckets.length > 0 && sumIn === totalBalance) {
    const amounts = positiveBuckets.map((b) => b.amount);
    const breakdown = buildDepositBreakdownSummary(amounts, totalBalance);
    const breakdownSummary = buildCutOffBreakdownSummary(positiveBuckets, totalBalance);
    return {
      breakdownSummary,
      depositHistorySummary: breakdown.summaryText,
      depositHistorySegments: breakdown.segments,
    };
  }

  const fallback = buildDepositBreakdownSummary([], totalBalance);
  return {
    breakdownSummary: fallback.summaryText,
    depositHistorySummary: fallback.summaryText,
    depositHistorySegments: fallback.segments,
  };
}

export async function computeLebaranSimulation(
  db: D1Database,
  cutOffDate?: string,
  satker?: string
): Promise<LebaranSimulationSummary> {
  const targetCutOffDate = cutOffDate ? normalizeCutOffDateOnly(cutOffDate) : null;

  const emptySummary: LebaranSimulationSummary = {
    totalMembers: 0,
    totalAmount: 0,
    averageAmount: 0,
    cutOffDate: targetCutOffDate,
    totalCurrentBalance: 0,
    totalRemainingAfterDisbursement: 0,
    members: [],
  };

  const activeDeposits = await fetchEligibleLebaranEngineAccounts(db, {
    satker,
    requirePositiveBalance: true,
    requireActiveMember: true,
  });

  if (activeDeposits.length === 0) {
    return emptySummary;
  }

  const memberBalances = activeDeposits
    .map((dep) => {
      const eligibleAmount = Math.max(0, toIntRupiah(dep.balance, 0));
      return {
        deposit: dep,
        currentTotalBalance: eligibleAmount,
        eligibleAmount,
        remainingAfterDisbursement: 0,
      };
    })
    .filter((mb) => mb.eligibleAmount > 0);

  if (memberBalances.length === 0) {
    return emptySummary;
  }

  const eligibleMemberIdSet = new Set(memberBalances.map((mb) => mb.deposit.member_id));
  const loanMap = new Map<string, { hasActiveLoan: boolean; remaining: number }>();

  const loansRes = await db
    .prepare(
      `SELECT
         l.id,
         l.member_id,
         l.amount,
         l.principal_amount,
         l.sisa_pinjaman,
         l.status,
         COALESCE(sched.schedule_count, 0) AS schedule_count,
         COALESCE(sched.unpaid_remaining, 0) AS schedule_remaining,
         COALESCE(rep.repayment_count, 0) AS repayment_count,
         COALESCE(rep.paid_total, 0) AS repayment_paid_total
       FROM loans l
       LEFT JOIN (
         SELECT
           loan_id,
           COUNT(*) AS schedule_count,
           SUM(
             CASE
               WHEN LOWER(COALESCE(status, '')) != 'paid'
               THEN MAX(0, target_amount - paid_amount)
               ELSE 0
             END
           ) AS unpaid_remaining
         FROM loan_schedules
         GROUP BY loan_id
       ) sched ON sched.loan_id = l.id
       LEFT JOIN (
         SELECT
           loan_id,
           COUNT(*) AS repayment_count,
           SUM(amount_paid) AS paid_total
         FROM loan_repayments
         GROUP BY loan_id
       ) rep ON rep.loan_id = l.id
       WHERE LOWER(COALESCE(l.status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')`
    )
    .all<ActiveLoanAggRow>();

  for (const loan of loansRes.results ?? []) {
    if (!loan.member_id || !eligibleMemberIdSet.has(loan.member_id)) continue;

    const principal =
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0);

    let remaining = 0;
    const sisaPinjaman = toIntRupiah(loan.sisa_pinjaman, 0);
    if (sisaPinjaman > 0) {
      remaining = sisaPinjaman;
    } else if (Number(loan.schedule_count || 0) > 0) {
      remaining = Math.max(0, toIntRupiah(loan.schedule_remaining, 0));
    } else if (Number(loan.repayment_count || 0) > 0) {
      remaining = Math.max(0, principal - toIntRupiah(loan.repayment_paid_total, 0));
    } else {
      remaining = Math.max(0, principal);
    }

    const prev = loanMap.get(loan.member_id) || { hasActiveLoan: false, remaining: 0 };
    loanMap.set(loan.member_id, {
      hasActiveLoan: true,
      remaining: prev.remaining + remaining,
    });
  }

  const members: LebaranSimulationMember[] = memberBalances.map((mb) => {
    const dep = mb.deposit;
    const loanInfo = loanMap.get(dep.member_id) || { hasActiveLoan: false, remaining: 0 };
    const breakdown = buildBreakdownFromMonthlySummary(dep.monthly_summary_json, mb.eligibleAmount);

    return {
      memberId: dep.member_id,
      memberDepositId: dep.member_deposit_id,
      nomor_referensi: dep.nomor_referensi ?? null,
      nrp: dep.nrp || '',
      nama: dep.nama || '',
      satker: dep.satker ?? null,
      tanggal_lahir: dep.tanggal_lahir ?? null,
      bankAccount: dep.bank_account_number || '',
      bankName: dep.bank_name || 'Bank BRI',
      saldoLebaran: mb.eligibleAmount,
      currentTotalBalance: mb.currentTotalBalance,
      eligibleAmount: mb.eligibleAmount,
      remainingAfterDisbursement: 0,
      breakdownSummary: breakdown.breakdownSummary,
      hasActiveLoan: loanInfo.hasActiveLoan,
      activeLoanRemaining: loanInfo.remaining,
      depositHistorySummary: breakdown.depositHistorySummary,
      depositHistorySegments: breakdown.depositHistorySegments,
    };
  });

  members.sort((a, b) => a.nama.localeCompare(b.nama));

  const totalMembers = members.length;
  const totalAmount = members.reduce((sum, m) => sum + m.eligibleAmount, 0);
  const totalCurrentBalance = members.reduce((sum, m) => sum + m.currentTotalBalance, 0);
  const averageAmount = totalMembers > 0 ? Math.round(totalAmount / totalMembers) : 0;

  return {
    totalMembers,
    totalAmount,
    averageAmount,
    cutOffDate: targetCutOffDate,
    totalCurrentBalance,
    totalRemainingAfterDisbursement: 0,
    members,
  };
}

/**
 * GET /api/deposits/lebaran-cycles
 * Supports action=list (default), action=last_completed, action=recipients&cycle_id=..., action=simulation&cut_off_date=...
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const action = (url.searchParams.get('action') || 'list').trim().toLowerCase();

  if (action === 'last_completed') {
    const res = await env.DB.prepare(
      `SELECT *
       FROM lebaran_disbursement_cycles
       WHERE status = 'COMPLETED'
       ORDER BY COALESCE(cut_off_date, disbursement_date, created_at) DESC`
    ).all<Record<string, unknown>>();

    const rows = (res.results ?? [])
      .map(formatCycleRow)
      .sort((a, b) =>
        (resolveCycleEffectiveDate(b) || '').localeCompare(resolveCycleEffectiveDate(a) || '')
      );

    return jsonResponse({ cycle: rows[0] ?? null }, 200);
  }

  if (action === 'recipients') {
    const cycleId = (url.searchParams.get('cycle_id') || '').trim();
    if (!cycleId) {
      return jsonResponse({ error: 'Parameter cycle_id wajib diisi.' }, 400);
    }

    const res = await env.DB.prepare(
      `SELECT id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
       FROM lebaran_disbursement_items
       WHERE cycle_id = ?
       ORDER BY member_name ASC`
    )
      .bind(cycleId)
      .all<Record<string, unknown>>();

    const recipients = (res.results ?? []).map((row) => ({
      id: String(row.id),
      cycle_id: String(row.cycle_id),
      member_id: String(row.member_id),
      nrp: row.nrp ? String(row.nrp) : null,
      member_name: row.member_name ? String(row.member_name) : null,
      bank_account: row.bank_account ? String(row.bank_account) : null,
      amount_disbursed: toIntRupiah(row.amount_disbursed, 0),
      created_at: String(row.created_at ?? ''),
    }));

    return jsonResponse({ recipients }, 200);
  }

  if (action === 'simulation') {
    const cutOffDate = (url.searchParams.get('cut_off_date') || '').trim() || undefined;
    const satker = (url.searchParams.get('satker') || '').trim() || undefined;
    const simulation = await computeLebaranSimulation(env.DB, cutOffDate, satker);
    return jsonResponse({ simulation, ...simulation }, 200);
  }

  const res = await env.DB.prepare(
    `SELECT *
     FROM lebaran_disbursement_cycles
     ORDER BY COALESCE(cut_off_date, disbursement_date, created_at) DESC`
  ).all<Record<string, unknown>>();

  const cycles = (res.results ?? [])
    .map(formatCycleRow)
    .sort((a, b) =>
      (resolveCycleEffectiveDate(b) || '').localeCompare(resolveCycleEffectiveDate(a) || '')
    );

  return jsonResponse({ cycles }, 200);
};

/**
 * POST /api/deposits/lebaran-cycles
 * Supports action=create_draft | add_historical | record_manual (admin only).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  const actor = context.data.user;
  const nowIso = new Date().toISOString();

  if (action === 'create_draft') {
    const cycleName = String(body.cycle_name ?? body.cycleName ?? '').trim();
    const rawCutOff = String(body.cut_off_date ?? body.cutOffDate ?? '').trim();

    if (!cycleName) {
      return jsonResponse({ error: 'Nama siklus pencairan wajib diisi.' }, 400);
    }
    if (!rawCutOff) {
      return jsonResponse({ error: 'Tanggal cut-off wajib diisi.' }, 400);
    }

    const dateOnly = normalizeCutOffDateOnly(rawCutOff);
    if (!dateOnly) {
      return jsonResponse({ error: 'Format tanggal cut-off tidak valid.' }, 400);
    }

    const existing = await context.env.DB.prepare(
      'SELECT id FROM lebaran_disbursement_cycles WHERE disbursement_date = ? LIMIT 1'
    )
      .bind(dateOnly)
      .first<{ id: string }>();

    if (existing) {
      return jsonResponse(
        { error: `Tanggal pencairan ${dateOnly} sudah terdaftar dalam siklus.` },
        409
      );
    }

    const simulation = await computeLebaranSimulation(context.env.DB, dateOnly);
    const effectiveTimestamp = buildEffectiveDisbursementTimestamp(dateOnly);
    const createdBy =
      (await resolveValidUserId(
        context.env.DB,
        typeof body.created_by === 'string'
          ? body.created_by
          : typeof body.createdBy === 'string'
            ? body.createdBy
            : actor.id
      )) ?? actor.id;
    const notes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const id = crypto.randomUUID();

    await context.env.DB.prepare(
      `INSERT INTO lebaran_disbursement_cycles (
         id, cycle_name, disbursement_date, cut_off_date, source_type,
         total_members, total_amount, status, notes, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'MASSAL', ?, ?, 'DRAFT', ?, ?, ?, ?)`
    )
      .bind(
        id,
        cycleName,
        dateOnly,
        effectiveTimestamp,
        simulation.totalMembers,
        toIntRupiah(simulation.totalAmount, 0),
        notes,
        createdBy,
        effectiveTimestamp,
        nowIso
      )
      .run();

    const createdRow = await context.env.DB.prepare(
      'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<Record<string, unknown>>();

    const cycle = createdRow ? formatCycleRow(createdRow) : null;

    return jsonResponse({ success: true, cycle }, 201);
  }

  if (action === 'add_historical') {
    const validActorId = await resolveValidUserId(context.env.DB, actor.id);

    if (Array.isArray(body.dates)) {
      const uniqueDates = Array.from(
        new Set(body.dates.map((d) => String(d ?? '').trim()).filter(Boolean))
      );
      const defaultPrefix =
        typeof body.default_prefix === 'string'
          ? body.default_prefix.trim()
          : typeof body.defaultPrefix === 'string'
            ? body.defaultPrefix.trim()
            : '';

      if (uniqueDates.length === 0) {
        return jsonResponse({ success: true, added: 0, errors: [], cycles: [] }, 200);
      }

      const existingRows = await context.env.DB.prepare(
        'SELECT disbursement_date FROM lebaran_disbursement_cycles'
      ).all<{ disbursement_date: string }>();
      const existingDates = new Set(
        (existingRows.results ?? []).map((r) => String(r.disbursement_date || '').trim())
      );

      const statements: D1PreparedStatement[] = [];
      const insertedCycles: LebaranDisbursementCycleRow[] = [];
      const errors: string[] = [];
      let duplicateCount = 0;

      for (const date of uniqueDates) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          errors.push(`Format tanggal tidak valid: "${date}" (harus YYYY-MM-DD)`);
          continue;
        }
        if (existingDates.has(date)) {
          duplicateCount += 1;
          errors.push(`${date}: Tanggal pencairan ${date} sudah terdaftar dalam siklus.`);
          continue;
        }

        existingDates.add(date);
        const id = crypto.randomUUID();
        const year = date.slice(0, 4);
        const name = defaultPrefix ? `${defaultPrefix} ${year}` : `Pencairan Lebaran ${year}`;
        const notes = 'Input tanggal pencairan historis';

        statements.push(
          context.env.DB.prepare(
            `INSERT INTO lebaran_disbursement_cycles (
               id, cycle_name, disbursement_date, cut_off_date, source_type,
               total_members, total_amount, status, notes, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, 'HISTORICAL_INPUT', 0, 0, 'COMPLETED', ?, ?, ?, ?)`
          ).bind(id, name, date, date, notes, validActorId, nowIso, nowIso)
        );

        insertedCycles.push({
          id,
          cycle_name: name,
          disbursement_date: date,
          cut_off_date: date,
          source_type: 'HISTORICAL_INPUT',
          total_members: 0,
          total_amount: 0,
          status: 'COMPLETED',
          notes,
          created_by: validActorId,
          approved_by: null,
          approved_at: null,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }

      if (statements.length > 0) {
        await executeChunkedBatch(context.env.DB, statements, 40);
      }

      if (insertedCycles.length === 0 && duplicateCount > 0 && duplicateCount === uniqueDates.length) {
        return jsonResponse(
          { error: errors[0], added: 0, errors, cycles: [] },
          409
        );
      }

      return jsonResponse(
        {
          success: true,
          added: insertedCycles.length,
          errors,
          cycles: insertedCycles,
        },
        insertedCycles.length > 0 ? 201 : 200
      );
    }

    const cleanDate = String(body.date ?? '').trim();
    if (!cleanDate) {
      return jsonResponse({ error: 'Tanggal pencairan wajib diisi.' }, 400);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return jsonResponse(
        { error: `Format tanggal tidak valid: "${cleanDate}" (harus YYYY-MM-DD)` },
        400
      );
    }

    const existing = await context.env.DB.prepare(
      'SELECT id FROM lebaran_disbursement_cycles WHERE disbursement_date = ? LIMIT 1'
    )
      .bind(cleanDate)
      .first<{ id: string }>();

    if (existing) {
      return jsonResponse(
        { error: `Tanggal pencairan ${cleanDate} sudah terdaftar dalam siklus.` },
        409
      );
    }

    const year = cleanDate.slice(0, 4);
    const rawCycleName = String(body.cycle_name ?? body.cycleName ?? '').trim();
    const cycleName = rawCycleName || `Pencairan Lebaran ${year}`;
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : 'Input tanggal pencairan historis';
    const id = crypto.randomUUID();

    await context.env.DB.prepare(
      `INSERT INTO lebaran_disbursement_cycles (
         id, cycle_name, disbursement_date, cut_off_date, source_type,
         total_members, total_amount, status, notes, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'HISTORICAL_INPUT', 0, 0, 'COMPLETED', ?, ?, ?, ?)`
    )
      .bind(id, cycleName, cleanDate, cleanDate, notes, validActorId, nowIso, nowIso)
      .run();

    const createdRow = await context.env.DB.prepare(
      'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
    )
      .bind(id)
      .first<Record<string, unknown>>();
    const cycle = createdRow ? formatCycleRow(createdRow) : null;

    return jsonResponse({ success: true, cycle }, 201);
  }

  if (action === 'record_manual') {
    const memberId = String(body.member_id ?? body.memberId ?? '').trim();
    if (!memberId) {
      return jsonResponse({ error: 'Parameter member_id wajib diisi.' }, 400);
    }

    const amount = toIntRupiah(body.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal pencairan harus lebih besar dari 0.' }, 400);
    }

    const rawDate = String(body.transaction_date ?? body.transactionDate ?? '').trim();
    const dateStr = normalizeCutOffDateOnly(rawDate) || getTodayJakartaIso();
    const rawCycleName = String(body.cycle_name ?? body.cycleName ?? '').trim();
    const cycleName = rawCycleName || 'Pencairan Simpanan Lebaran';
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : 'Pencairan Simpanan Lebaran Manual';

    const memberRow = await context.env.DB.prepare(
      'SELECT id, nrp, nama, bank_account_number FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<{
        id: string;
        nrp: string;
        nama: string;
        bank_account_number: string | null;
      }>();

    const nrp =
      (typeof body.nrp === 'string' && body.nrp.trim()) || memberRow?.nrp || null;
    const memberName =
      (typeof body.member_name === 'string' && body.member_name.trim()) ||
      (typeof body.memberName === 'string' && body.memberName.trim()) ||
      memberRow?.nama ||
      null;
    const bankAccount =
      (typeof body.bank_account === 'string' && body.bank_account.trim()) ||
      (typeof body.bankAccount === 'string' && body.bankAccount.trim()) ||
      memberRow?.bank_account_number ||
      null;

    const existingCycle = await context.env.DB.prepare(
      'SELECT id, total_members, total_amount FROM lebaran_disbursement_cycles WHERE disbursement_date = ? LIMIT 1'
    )
      .bind(dateStr)
      .first<{ id: string; total_members: number; total_amount: number }>();

    const validActorId = await resolveValidUserId(context.env.DB, actor.id);
    const statements: D1PreparedStatement[] = [];
    let cycleId: string;

    if (!existingCycle) {
      cycleId = crypto.randomUUID();
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO lebaran_disbursement_cycles (
             id, cycle_name, disbursement_date, cut_off_date, source_type,
             total_members, total_amount, status, notes, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 'MANUAL', 1, ?, 'COMPLETED', ?, ?, ?, ?)`
        ).bind(cycleId, cycleName, dateStr, dateStr, amount, notes, validActorId, nowIso, nowIso)
      );
    } else {
      cycleId = existingCycle.id;
      statements.push(
        context.env.DB.prepare(
          `UPDATE lebaran_disbursement_cycles
           SET total_members = COALESCE(total_members, 0) + 1,
               total_amount = COALESCE(total_amount, 0) + ?,
               updated_at = ?
           WHERE id = ?`
        ).bind(amount, nowIso, cycleId)
      );
    }

    const itemId = crypto.randomUUID();
    statements.push(
      context.env.DB.prepare(
        `INSERT INTO lebaran_disbursement_items (
           id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(itemId, cycleId, memberId, nrp, memberName, bankAccount, amount, nowIso)
    );

    await context.env.DB.batch(statements);

    return jsonResponse({ success: true, cycleId, itemId }, 200);
  }

  return jsonResponse(
    { error: 'Action tidak valid. Gunakan create_draft, add_historical, atau record_manual.' },
    400
  );
};

async function handleRejectCycle(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const body = await parseJsonBody(context.request);
  const id = String(
    body?.id ?? body?.cycle_id ?? body?.cycleId ?? url.searchParams.get('id') ?? ''
  ).trim();

  if (!id) {
    return jsonResponse({ error: 'ID siklus pencairan wajib diisi.' }, 400);
  }

  const existing = await context.env.DB.prepare(
    'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) {
    return jsonResponse({ error: 'Siklus pencairan lebaran tidak ditemukan.' }, 404);
  }

  const existingCycle = formatCycleRow(existing);
  if (existingCycle.status === 'COMPLETED') {
    return jsonResponse(
      { error: 'Siklus pencairan yang sudah selesai (COMPLETED) tidak dapat dibatalkan.' },
      400
    );
  }

  const rawNotes = typeof body?.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
  const nowIso = new Date().toISOString();

  if (rawNotes !== null) {
    await context.env.DB.prepare(
      `UPDATE lebaran_disbursement_cycles
       SET status = 'REJECTED', notes = ?, updated_at = ?
       WHERE id = ?`
    )
      .bind(rawNotes, nowIso, id)
      .run();
  } else {
    await context.env.DB.prepare(
      `UPDATE lebaran_disbursement_cycles
       SET status = 'REJECTED', updated_at = ?
       WHERE id = ?`
    )
      .bind(nowIso, id)
      .run();
  }

  const updatedRow = await context.env.DB.prepare(
    'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<Record<string, unknown>>();
  const cycle = updatedRow ? formatCycleRow(updatedRow) : null;

  return jsonResponse({ success: true, cycle }, 200);
}

export const onRequestPut: AppPagesFunction = handleRejectCycle;
export const onRequestPatch: AppPagesFunction = handleRejectCycle;

/**
 * DELETE /api/deposits/lebaran-cycles?id=...
 */
export const onRequestDelete: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  let id = (url.searchParams.get('id') || '').trim();
  if (!id) {
    const body = await parseJsonBody(context.request);
    id = String(body?.id ?? body?.cycle_id ?? body?.cycleId ?? '').trim();
  }

  if (!id) {
    return jsonResponse({ error: 'ID siklus pencairan wajib diisi.' }, 400);
  }

  const existing = await context.env.DB.prepare(
    'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) {
    return jsonResponse({ error: 'Siklus pencairan lebaran tidak ditemukan.' }, 404);
  }

  await context.env.DB.batch([
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_items WHERE cycle_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_cycles WHERE id = ?').bind(id),
  ]);

  return jsonResponse({ success: true, deletedId: id }, 200);
};
