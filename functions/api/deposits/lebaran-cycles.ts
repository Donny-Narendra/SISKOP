import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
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
  nrp: string;
  nama: string;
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

interface ActiveLebaranDepositRow {
  member_deposit_id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  deposit_type_name: string;
  nrp: string;
  nama: string;
  tanggal_lahir: string | null;
  bank_account_number: string | null;
  bank_name: string | null;
}

interface DepositTxSimulationRow {
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  for_year: number | null;
  for_month: number | null;
  transaction_date: string | null;
  created_at: string | null;
  description: string | null;
  notes: string | null;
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

function sortDepositsChronologically(txs: DepositTxSimulationRow[]): DepositTxSimulationRow[] {
  return [...txs].sort((a, b) => {
    const yearA = Number(a.for_year || 0);
    const yearB = Number(b.for_year || 0);
    if (yearA !== yearB) return yearA - yearB;

    const monthA = Number(a.for_month || 0);
    const monthB = Number(b.for_month || 0);
    if (monthA !== monthB) return monthA - monthB;

    const dateA = String(a.transaction_date || a.created_at || '');
    const dateB = String(b.transaction_date || b.created_at || '');
    return dateA.localeCompare(dateB);
  });
}

function formatCycleRow(row: Record<string, unknown>): LebaranDisbursementCycleRow {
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

export async function computeLebaranSimulation(
  db: D1Database,
  cutOffDate?: string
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

  const [completedCyclesRes, activeDepositsRes, txRes] = await Promise.all([
    db
      .prepare("SELECT * FROM lebaran_disbursement_cycles WHERE status = 'COMPLETED'")
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT
           md.id AS member_deposit_id,
           md.member_id,
           md.deposit_type_id,
           dt.code AS deposit_type_code,
           dt.name AS deposit_type_name,
           a.nrp,
           a.nama,
           a.tanggal_lahir,
           a.bank_account_number,
           a.bank_name
         FROM member_deposits md
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         JOIN anggota a ON a.id = md.member_id
         WHERE (
           UPPER(dt.code) LIKE '%LEBARAN%'
           OR UPPER(dt.code) IN ('SL', 'THR')
           OR LOWER(dt.name) LIKE '%lebaran%'
           OR LOWER(dt.name) LIKE '%hari raya%'
         )
         AND LOWER(COALESCE(a.status, '')) = 'aktif'
         AND (
           a.membership_status IS NULL
           OR TRIM(a.membership_status) = ''
           OR UPPER(TRIM(a.membership_status)) = 'ACTIVE'
         )`
      )
      .all<ActiveLebaranDepositRow>(),
    db
      .prepare(
        `SELECT
           tx.member_deposit_id,
           tx.amount,
           tx.transaction_type,
           tx.for_year,
           tx.for_month,
           tx.transaction_date,
           tx.created_at,
           tx.description,
           tx.notes
         FROM deposit_transactions tx
         JOIN member_deposits md ON md.id = tx.member_deposit_id
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         JOIN anggota a ON a.id = md.member_id
         WHERE (
           UPPER(dt.code) LIKE '%LEBARAN%'
           OR UPPER(dt.code) IN ('SL', 'THR')
           OR LOWER(dt.name) LIKE '%lebaran%'
           OR LOWER(dt.name) LIKE '%hari raya%'
         )
         AND LOWER(COALESCE(a.status, '')) = 'aktif'
         AND (
           a.membership_status IS NULL
           OR TRIM(a.membership_status) = ''
           OR UPPER(TRIM(a.membership_status)) = 'ACTIVE'
         )`
      )
      .all<DepositTxSimulationRow>(),
  ]);

  const activeDeposits = (activeDepositsRes.results ?? []).filter((row) =>
    isLebaranDepositType(row.deposit_type_code, row.deposit_type_name)
  );
  if (activeDeposits.length === 0) {
    return emptySummary;
  }

  const completedCycles = (completedCyclesRes.results ?? [])
    .map(formatCycleRow)
    .sort((a, b) =>
      (resolveCycleEffectiveDate(b) || '').localeCompare(resolveCycleEffectiveDate(a) || '')
    );
  const lastCutOffDate = resolveCycleEffectiveDate(completedCycles[0] ?? null);
  const cutOffDateOnly = lastCutOffDate ? String(lastCutOffDate).slice(0, 10) : null;

  const mdBalanceMap = new Map<string, number>();
  const mdEligibleRawMap = new Map<string, number>();
  const mdActiveDepositsMap = new Map<string, DepositTxSimulationRow[]>();
  const mdEligibleDepositsMap = new Map<string, DepositTxSimulationRow[]>();
  const mdEligibleAfterLastCutOffMap = new Map<string, DepositTxSimulationRow[]>();

  for (const tx of txRes.results ?? []) {
    const current = mdBalanceMap.get(tx.member_deposit_id) || 0;
    const amt = toIntRupiah(tx.amount, 0);
    const isEligible = !targetCutOffDate || isTransactionEligibleForCutOff(tx, targetCutOffDate);

    if (tx.transaction_type === 'deposit') {
      mdBalanceMap.set(tx.member_deposit_id, current + amt);

      if (isEligible) {
        mdEligibleRawMap.set(
          tx.member_deposit_id,
          (mdEligibleRawMap.get(tx.member_deposit_id) || 0) + amt
        );
      }

      if (amt > 0) {
        const txDateRaw = tx.transaction_date || tx.created_at || null;
        const isAfterCutOff =
          !cutOffDateOnly ||
          !txDateRaw ||
          String(txDateRaw).slice(0, 10) > cutOffDateOnly;

        if (isAfterCutOff && (!targetCutOffDate || isEligible)) {
          const list = mdActiveDepositsMap.get(tx.member_deposit_id) || [];
          list.push(tx);
          mdActiveDepositsMap.set(tx.member_deposit_id, list);
        }

        if (isEligible) {
          const eligList = mdEligibleDepositsMap.get(tx.member_deposit_id) || [];
          eligList.push(tx);
          mdEligibleDepositsMap.set(tx.member_deposit_id, eligList);

          if (isAfterCutOff) {
            const afterList = mdEligibleAfterLastCutOffMap.get(tx.member_deposit_id) || [];
            afterList.push(tx);
            mdEligibleAfterLastCutOffMap.set(tx.member_deposit_id, afterList);
          }
        }
      }
    } else if (tx.transaction_type === 'withdrawal') {
      mdBalanceMap.set(tx.member_deposit_id, current - amt);

      if (isEligible) {
        mdEligibleRawMap.set(
          tx.member_deposit_id,
          (mdEligibleRawMap.get(tx.member_deposit_id) || 0) - amt
        );
      }
    }
  }

  const mdDepositAmountsMap = new Map<string, number[]>();
  for (const [mdId, depositTxs] of mdActiveDepositsMap.entries()) {
    const sorted = sortDepositsChronologically(depositTxs);
    mdDepositAmountsMap.set(
      mdId,
      sorted.map((t) => toIntRupiah(t.amount, 0))
    );
  }

  const memberBalances: Array<{
    deposit: ActiveLebaranDepositRow;
    currentTotalBalance: number;
    eligibleAmount: number;
    remainingAfterDisbursement: number;
  }> = [];

  for (const dep of activeDeposits) {
    const rawCurrentBalance = mdBalanceMap.get(dep.member_deposit_id) || 0;
    const rawEligible = targetCutOffDate
      ? mdEligibleRawMap.get(dep.member_deposit_id) || 0
      : rawCurrentBalance;
    const eligibleAmount = targetCutOffDate
      ? Math.max(0, Math.min(rawCurrentBalance, rawEligible))
      : Math.max(0, rawCurrentBalance);

    if (eligibleAmount > 0) {
      const currentTotalBalance = Math.max(0, rawCurrentBalance);
      const remainingAfterDisbursement = Math.max(0, currentTotalBalance - eligibleAmount);
      memberBalances.push({
        deposit: dep,
        currentTotalBalance,
        eligibleAmount,
        remainingAfterDisbursement,
      });
    }
  }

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
    const allEligibleTxs = sortDepositsChronologically(
      mdEligibleDepositsMap.get(dep.member_deposit_id) || []
    );
    const afterLastEligibleTxs = sortDepositsChronologically(
      mdEligibleAfterLastCutOffMap.get(dep.member_deposit_id) || []
    );
    const afterLastSum = afterLastEligibleTxs.reduce(
      (sum, tx) => sum + toIntRupiah(tx.amount, 0),
      0
    );

    const selectedForBreakdown =
      targetCutOffDate &&
      cutOffDateOnly &&
      cutOffDateOnly < targetCutOffDate &&
      afterLastEligibleTxs.length > 0 &&
      Math.round(afterLastSum) === Math.round(mb.eligibleAmount)
        ? afterLastEligibleTxs
        : allEligibleTxs;

    const depositAmounts = targetCutOffDate
      ? selectedForBreakdown.map((tx) => toIntRupiah(tx.amount, 0))
      : mdDepositAmountsMap.get(dep.member_deposit_id) || [];

    const breakdown = buildDepositBreakdownSummary(depositAmounts, mb.eligibleAmount);
    const breakdownSummary = buildCutOffBreakdownSummary(
      selectedForBreakdown,
      mb.eligibleAmount
    );

    return {
      memberId: dep.member_id,
      memberDepositId: dep.member_deposit_id,
      nrp: dep.nrp || '',
      nama: dep.nama || '',
      tanggal_lahir: dep.tanggal_lahir ?? null,
      bankAccount: dep.bank_account_number || '',
      bankName: dep.bank_name || 'Bank BRI',
      saldoLebaran: mb.eligibleAmount,
      currentTotalBalance: mb.currentTotalBalance,
      eligibleAmount: mb.eligibleAmount,
      remainingAfterDisbursement: mb.remainingAfterDisbursement,
      breakdownSummary,
      hasActiveLoan: loanInfo.hasActiveLoan,
      activeLoanRemaining: loanInfo.remaining,
      depositHistorySummary: breakdown.summaryText,
      depositHistorySegments: breakdown.segments,
    };
  });

  members.sort((a, b) => a.nama.localeCompare(b.nama));

  const totalMembers = members.length;
  const totalAmount = members.reduce((sum, m) => sum + m.eligibleAmount, 0);
  const totalCurrentBalance = members.reduce((sum, m) => sum + m.currentTotalBalance, 0);
  const totalRemainingAfterDisbursement = members.reduce(
    (sum, m) => sum + m.remainingAfterDisbursement,
    0
  );
  const averageAmount = totalMembers > 0 ? Math.round(totalAmount / totalMembers) : 0;

  return {
    totalMembers,
    totalAmount,
    averageAmount,
    cutOffDate: targetCutOffDate,
    totalCurrentBalance,
    totalRemainingAfterDisbursement,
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
    const simulation = await computeLebaranSimulation(env.DB, cutOffDate);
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

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'lebaran_disbursement_cycles',
      recordId: id,
      entityName: 'lebaran_disbursement_cycles',
      entityId: id,
      action: 'CREATE_DRAFT',
      newData: cycle,
      notes: `Pembuatan draf siklus pencairan lebaran ${cycleName} (${dateOnly})`,
    });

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
        await writeAuditLog(context.env.DB, {
          userId: actor.id,
          userEmail: actor.email,
          performerName: actor.full_name,
          tableName: 'lebaran_disbursement_cycles',
          recordId: insertedCycles[0]?.id ?? 'bulk-historical',
          entityName: 'lebaran_disbursement_cycles',
          entityId: insertedCycles[0]?.id ?? 'bulk-historical',
          action: 'ADD_HISTORICAL_BULK',
          newData: { added: insertedCycles.length, dates: insertedCycles.map((c) => c.disbursement_date) },
          notes: `Penambahan ${insertedCycles.length} tanggal pencairan lebaran historis`,
        });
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

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'lebaran_disbursement_cycles',
      recordId: id,
      entityName: 'lebaran_disbursement_cycles',
      entityId: id,
      action: 'ADD_HISTORICAL',
      newData: cycle,
      notes: `Penambahan tanggal pencairan historis ${cleanDate}`,
    });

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

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'lebaran_disbursement_items',
      recordId: itemId,
      entityName: 'lebaran_disbursement_cycles',
      entityId: cycleId,
      action: 'RECORD_MANUAL',
      newData: { cycleId, itemId, memberId, memberName, amount, transactionDate: dateStr },
      notes: `Sinkronisasi pencairan manual simpanan lebaran ${memberName || memberId} (${dateStr})`,
    });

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

  await writeAuditLog(context.env.DB, {
    userId: context.data.user.id,
    userEmail: context.data.user.email,
    performerName: context.data.user.full_name,
    tableName: 'lebaran_disbursement_cycles',
    recordId: id,
    entityName: 'lebaran_disbursement_cycles',
    entityId: id,
    action: 'REJECT',
    oldData: existingCycle,
    newData: cycle,
    notes: rawNotes || `Pembatalan draf siklus pencairan ${existingCycle.cycle_name}`,
  });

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

  const existingCycle = formatCycleRow(existing);

  await context.env.DB.batch([
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_items WHERE cycle_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_cycles WHERE id = ?').bind(id),
  ]);

  await writeAuditLog(context.env.DB, {
    userId: context.data.user.id,
    userEmail: context.data.user.email,
    performerName: context.data.user.full_name,
    tableName: 'lebaran_disbursement_cycles',
    recordId: id,
    entityName: 'lebaran_disbursement_cycles',
    entityId: id,
    action: 'DELETE',
    oldData: existingCycle,
    notes: `Penghapusan siklus pencairan lebaran ${existingCycle.cycle_name} (${existingCycle.disbursement_date})`,
  });

  return jsonResponse({ success: true, deletedId: id }, 200);
};
