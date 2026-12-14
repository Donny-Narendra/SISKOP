import { parseDepositSummaryJson } from '../../src/shared/engines/depositSummaryEngine';
import {
  generateVirtualLoanSchedule,
  isValidPeriodKey,
  parseLoanPaymentHistoryJson,
} from '../../src/shared/engines/loanScheduleEngine';
import { getTodayJakartaIso, toIntRupiah } from './d1Helpers';
import { hydrateLoanEngineState, type LoanD1Row } from './loanEngineD1';

export interface DashboardMetricsRow {
  id: string;
  today_date: string;
  today_pos_revenue: number;
  active_loans_count: number;
  active_loans_balance: number;
  paid_off_loans_year_count: number;
  critical_stock_count: number;
  parked_notes_count: number;
  current_period: string;
  current_year: number;
  wajib_paid_count: number;
  wajib_unpaid_count: number;
  installment_paid_count: number;
  installment_unpaid_count: number;
  savings_pokok_total: number;
  savings_wajib_total: number;
  savings_belanja_total: number;
  savings_lebaran_total: number;
  updated_at: string;
}

export interface DashboardSavingsBreakdown {
  totalAll: number;
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
}

export interface DashboardSummaryPayload extends DashboardMetricsRow {
  metrics: DashboardMetricsRow;
  savingsBreakdown: DashboardSavingsBreakdown;
  updatedAt: string;
}

export interface ProductCriticalInput {
  isActive: number | boolean | null | undefined;
  stock: number | null | undefined;
  minStockAlert?: number | null;
}

export function getTodayWib(now: Date = new Date()): string {
  return getTodayJakartaIso(now);
}

export function getCurrentPeriodWib(now: Date = new Date()): string {
  return getTodayWib(now).slice(0, 7);
}

export function getCurrentYearWib(now: Date = new Date()): number {
  return Number(getTodayWib(now).slice(0, 4));
}

export function isProductCritical(
  isActive: number | boolean | null | undefined,
  stock: number | null | undefined,
  minStockAlert?: number | null
): boolean {
  const active = typeof isActive === 'boolean' ? isActive : Number(isActive ?? 0) === 1;
  if (!active) {
    return false;
  }

  const safeStock =
    stock !== null && stock !== undefined && Number.isFinite(Number(stock))
      ? Math.trunc(Number(stock))
      : 0;
  const threshold =
    minStockAlert !== null && minStockAlert !== undefined && Number.isFinite(Number(minStockAlert))
      ? Math.trunc(Number(minStockAlert))
      : 5;

  return safeStock <= threshold;
}

export function computeCriticalStockDelta(
  prev: ProductCriticalInput,
  next: ProductCriticalInput
): number {
  const prevCritical = isProductCritical(prev.isActive, prev.stock, prev.minStockAlert) ? 1 : 0;
  const nextCritical = isProductCritical(next.isActive, next.stock, next.minStockAlert) ? 1 : 0;
  return nextCritical - prevCritical;
}

export interface ActiveLoanMetricRow extends LoanD1Row {
  member_membership_status: string | null;
}

type SavingsMetricBucket = 'POKOK' | 'WAJIB' | 'BELANJA' | 'LEBARAN' | '';

interface ActiveMemberDepositMetricRow {
  id: string;
  member_id: string;
  md_deposit_type_code: string | null;
  dt_code: string | null;
  dt_name: string | null;
  balance: number | null;
  total_in_all_time: number | null;
  last_paid_period: string | null;
  status: string | null;
  is_terminated: number | null;
  monthly_summary_json: string | null;
}

interface LegacyDepositTxAggRow {
  member_deposit_id: string;
  tx_count: number;
  net_amount: number;
  paid_current_wajib: number;
}

function classifyDepositMetricBucket(
  mdCode?: string | null,
  dtCode?: string | null,
  dtName?: string | null
): SavingsMetricBucket {
  const candidates = [mdCode, dtCode, dtName]
    .map((v) => String(v || '').trim().toUpperCase())
    .filter(Boolean);

  for (const key of candidates) {
    if (key === 'SP' || key === 'POKOK' || key.includes('POKOK')) return 'POKOK';
    if (key === 'SW' || key === 'WAJIB' || key.includes('WAJIB')) return 'WAJIB';
    if (key === 'SB' || key === 'BELANJA' || key.includes('BELANJA')) return 'BELANJA';
    if (
      key === 'SL' ||
      key === 'SHR' ||
      key === 'HARI_RAYA' ||
      key === 'THR' ||
      key === 'LEBARAN' ||
      key.includes('LEBARAN') ||
      key.includes('HARI RAYA')
    ) {
      return 'LEBARAN';
    }
  }
  return '';
}

async function fetchLegacyDepositTxAggChunked(
  db: D1Database,
  depositIds: string[],
  currentMonthWib: number,
  currentYearWib: number
): Promise<Map<string, { txCount: number; netAmount: number; paidCurrentWajib: number }>> {
  const result = new Map<
    string,
    { txCount: number; netAmount: number; paidCurrentWajib: number }
  >();
  const uniqueIds = Array.from(new Set(depositIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const CHUNK = 40;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT
           member_deposit_id,
           COUNT(*) AS tx_count,
           COALESCE(
             SUM(
               CASE
                 WHEN LOWER(COALESCE(transaction_type, 'deposit')) IN ('withdrawal', 'termination')
                 THEN -COALESCE(amount, 0)
                 ELSE COALESCE(amount, 0)
               END
             ),
             0
           ) AS net_amount,
           MAX(
             CASE
               WHEN for_month = ?
                 AND for_year = ?
                 AND LOWER(COALESCE(transaction_type, 'deposit')) = 'deposit'
                 AND amount > 0
               THEN 1
               ELSE 0
             END
           ) AS paid_current_wajib
         FROM deposit_transactions
         WHERE member_deposit_id IN (${placeholders})
         GROUP BY member_deposit_id`
      )
      .bind(currentMonthWib, currentYearWib, ...slice)
      .all<LegacyDepositTxAggRow>();

    for (const row of res.results ?? []) {
      result.set(row.member_deposit_id, {
        txCount: toIntRupiah(row.tx_count, 0),
        netAmount: toIntRupiah(row.net_amount, 0),
        paidCurrentWajib: toIntRupiah(row.paid_current_wajib, 0),
      });
    }
  }

  return result;
}

interface PaidOffLoanMetricRow {
  id: string;
  closed_at: string | null;
  payment_history_json: string | null;
  updated_at: string | null;
  disbursed_at: string | null;
  approved_at: string | null;
  created_at: string | null;
}

function extractValidYmdPrefix(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function resolvePaidOffYmdFromLoanRow(row: PaidOffLoanMetricRow): string | null {
  const explicitClosed = extractValidYmdPrefix(row.closed_at);
  if (explicitClosed) {
    return explicitClosed;
  }

  const history = parseLoanPaymentHistoryJson(row.payment_history_json);
  let latestHistoryYmd: string | null = null;
  for (const entry of history) {
    const entryYmd = extractValidYmdPrefix(entry.date);
    if (entryYmd && (!latestHistoryYmd || entryYmd > latestHistoryYmd)) {
      latestHistoryYmd = entryYmd;
    }
  }
  if (latestHistoryYmd) {
    return latestHistoryYmd;
  }

  return (
    extractValidYmdPrefix(row.updated_at) ??
    extractValidYmdPrefix(row.disbursed_at) ??
    extractValidYmdPrefix(row.approved_at) ??
    extractValidYmdPrefix(row.created_at) ??
    null
  );
}

export async function recalculateDashboardMetrics(db: D1Database): Promise<DashboardMetricsRow> {
  const now = new Date();
  const todayWib = getTodayWib(now);
  const currentPeriodWib = todayWib.slice(0, 7);
  const currentYearWib = Number(todayWib.slice(0, 4));
  const currentMonthWib = Number(todayWib.slice(5, 7));
  const nowIso = now.toISOString();

  const [
    activeMembersRow,
    todayPosRevenueRow,
    activeLoansRes,
    paidOffLoansRes,
    criticalStockRow,
    parkedNotesRow,
    activeMemberDepositsRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM anggota
         WHERE LOWER(COALESCE(status, '')) = 'aktif'
           AND UPPER(COALESCE(membership_status, 'ACTIVE')) = 'ACTIVE'`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(total_amount, 0)), 0) AS total_today
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND (
             transaction_date = ?
             OR substr(COALESCE(created_at, ''), 1, 10) = ?
           )`
      )
      .bind(todayWib, todayWib)
      .first<{ total_today: number }>(),
    db
      .prepare(
        `SELECT
           l.id, l.loan_number, l.member_id, l.loan_type_id, l.loan_type_code,
           l.principal_amount, l.amount, l.tenor, l.agreed_tenor_months,
           l.monthly_target, l.planned_installment_amount, l.sisa_pinjaman, l.status,
           l.start_date, l.transaction_date, l.disbursed_at, l.approved_at,
           l.created_at, l.updated_at,
           l.first_due_period, l.monthly_installment, l.last_installment_amount,
           l.paid_terms_count, l.paid_principal, l.remaining_principal, l.next_unpaid_period,
           l.closed_at, l.closed_reason,
           l.payment_history_json, l.monthly_summary_json, l.yearly_summary_json,
           a.membership_status AS member_membership_status,
           lt.code AS lt_code
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
         WHERE LOWER(COALESCE(l.status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')
           AND LOWER(COALESCE(a.status, '')) = 'aktif'`
      )
      .all<ActiveLoanMetricRow>(),
    db
      .prepare(
        `SELECT id, closed_at, payment_history_json, updated_at, disbursed_at, approved_at, created_at
         FROM loans
         WHERE LOWER(COALESCE(status, '')) IN ('completed', 'paid_off', 'paid')`
      )
      .all<PaidOffLoanMetricRow>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM products
         WHERE is_active = 1
           AND stock <= COALESCE(min_stock_alert, 5)`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM parked_notes
         WHERE status = 'parked'
           AND (expires_at IS NULL OR expires_at > datetime('now'))`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           md.id,
           md.member_id,
           md.deposit_type_code AS md_deposit_type_code,
           dt.code AS dt_code,
           dt.name AS dt_name,
           md.balance,
           md.total_in_all_time,
           md.last_paid_period,
           md.status,
           md.is_terminated,
           md.monthly_summary_json
         FROM member_deposits md
         JOIN anggota a ON a.id = md.member_id
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE LOWER(COALESCE(a.status, '')) = 'aktif'
           AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
           AND UPPER(COALESCE(md.status, 'ACTIVE')) = 'ACTIVE'
           AND COALESCE(md.is_terminated, 0) = 0`
      )
      .all<ActiveMemberDepositMetricRow>(),
  ]);

  let savingsPokokTotal = 0;
  let savingsWajibTotal = 0;
  let savingsBelanjaTotal = 0;
  let savingsLebaranTotal = 0;
  const wajibPaidMemberIds = new Set<string>();
  const legacyFallbackRows: Array<{
    id: string;
    member_id: string;
    bucket: SavingsMetricBucket;
    balance: number;
    last_paid_period: string | null;
  }> = [];

  for (const dep of activeMemberDepositsRes.results ?? []) {
    const bucket = classifyDepositMetricBucket(
      dep.md_deposit_type_code,
      dep.dt_code,
      dep.dt_name
    );
    const monthlySummary = parseDepositSummaryJson(dep.monthly_summary_json);
    const hasEngine2Summary = Object.keys(monthlySummary).length > 0;

    if (hasEngine2Summary) {
      const bal = toIntRupiah(dep.balance, 0);
      if (bucket === 'POKOK') savingsPokokTotal += bal;
      else if (bucket === 'WAJIB') {
        savingsWajibTotal += bal;
        const periodBucket = monthlySummary[currentPeriodWib];
        if (Boolean(periodBucket?.paid) || toIntRupiah(periodBucket?.in, 0) > 0) {
          wajibPaidMemberIds.add(dep.member_id);
        }
      } else if (bucket === 'BELANJA') savingsBelanjaTotal += bal;
      else if (bucket === 'LEBARAN') savingsLebaranTotal += bal;
    } else {
      legacyFallbackRows.push({
        id: dep.id,
        member_id: dep.member_id,
        bucket,
        balance: toIntRupiah(dep.balance, 0),
        last_paid_period: dep.last_paid_period ?? null,
      });
    }
  }

  if (legacyFallbackRows.length > 0) {
    const legacyAggMap = await fetchLegacyDepositTxAggChunked(
      db,
      legacyFallbackRows.map((r) => r.id),
      currentMonthWib,
      currentYearWib
    );
    for (const leg of legacyFallbackRows) {
      const agg = legacyAggMap.get(leg.id);
      const effectiveBalance =
        agg && agg.txCount > 0 ? agg.netAmount : leg.balance;
      if (leg.bucket === 'POKOK') savingsPokokTotal += effectiveBalance;
      else if (leg.bucket === 'WAJIB') {
        savingsWajibTotal += effectiveBalance;
        if (
          (agg && agg.paidCurrentWajib > 0) ||
          String(leg.last_paid_period || '').trim() === currentPeriodWib
        ) {
          wajibPaidMemberIds.add(leg.member_id);
        }
      } else if (leg.bucket === 'BELANJA') savingsBelanjaTotal += effectiveBalance;
      else if (leg.bucket === 'LEBARAN') savingsLebaranTotal += effectiveBalance;
    }
  }

  let activeLoansCount = 0;
  let activeLoansBalance = 0;
  let installmentPaidCount = 0;
  let installmentUnpaidCount = 0;

  for (const loanRow of activeLoansRes.results ?? []) {
    const state = hydrateLoanEngineState(loanRow);
    activeLoansCount += 1;
    activeLoansBalance += Math.max(0, toIntRupiah(state.remaining_principal, 0));

    const membershipUpper = String(loanRow.member_membership_status || 'ACTIVE')
      .trim()
      .toUpperCase();
    const loanTypeUpper = String(loanRow.lt_code ?? loanRow.loan_type_code ?? '')
      .trim()
      .toUpperCase();
    if (membershipUpper !== 'ACTIVE' || loanTypeUpper === 'SISA_KLIRING') {
      continue;
    }

    const principal = toIntRupiah(loanRow.principal_amount || loanRow.amount || 0, 0);
    if (principal <= 0) {
      continue;
    }

    const virtualSchedule = generateVirtualLoanSchedule(state);
    const currentDueTerm = virtualSchedule.find((v) => v.due_period === currentPeriodWib);
    if (!currentDueTerm) {
      continue;
    }

    const isPaidInCurrentPeriod =
      currentDueTerm.status === 'PAID' ||
      (state.payment_history.length === 0 &&
        state.paid_terms_count > 0 &&
        currentDueTerm.term_number <= state.paid_terms_count) ||
      (state.next_unpaid_period !== null &&
        isValidPeriodKey(state.next_unpaid_period) &&
        currentDueTerm.due_period < state.next_unpaid_period) ||
      (state.remaining_principal === 0 && state.paid_principal > 0);

    if (isPaidInCurrentPeriod) {
      installmentPaidCount += 1;
    } else {
      installmentUnpaidCount += 1;
    }
  }

  let paidOffLoansYearCount = 0;
  for (const paidRow of paidOffLoansRes.results ?? []) {
    const paidOffYmd = resolvePaidOffYmdFromLoanRow(paidRow);
    if (!paidOffYmd) continue;
    const clampedYmd = paidOffYmd > todayWib ? todayWib : paidOffYmd;
    if (Number(clampedYmd.slice(0, 4)) === currentYearWib) {
      paidOffLoansYearCount += 1;
    }
  }

  const activeMembersCount = Math.max(0, toIntRupiah(activeMembersRow?.cnt, 0));
  const wajibPaidCount = Math.max(0, wajibPaidMemberIds.size);
  const wajibUnpaidCount = Math.max(0, activeMembersCount - wajibPaidCount);

  const row: DashboardMetricsRow = {
    id: 'default',
    today_date: todayWib,
    today_pos_revenue: Math.max(0, toIntRupiah(todayPosRevenueRow?.total_today, 0)),
    active_loans_count: activeLoansCount,
    active_loans_balance: activeLoansBalance,
    paid_off_loans_year_count: paidOffLoansYearCount,
    critical_stock_count: Math.max(0, toIntRupiah(criticalStockRow?.cnt, 0)),
    parked_notes_count: Math.max(0, toIntRupiah(parkedNotesRow?.cnt, 0)),
    current_period: currentPeriodWib,
    current_year: currentYearWib,
    wajib_paid_count: wajibPaidCount,
    wajib_unpaid_count: wajibUnpaidCount,
    installment_paid_count: installmentPaidCount,
    installment_unpaid_count: installmentUnpaidCount,
    savings_pokok_total: Math.max(0, savingsPokokTotal),
    savings_wajib_total: Math.max(0, savingsWajibTotal),
    savings_belanja_total: Math.max(0, savingsBelanjaTotal),
    savings_lebaran_total: Math.max(0, savingsLebaranTotal),
    updated_at: nowIso,
  };

  await db
    .prepare(
      `INSERT INTO dashboard_metrics (
         id,
         today_date,
         today_pos_revenue,
         active_loans_count,
         active_loans_balance,
         paid_off_loans_year_count,
         critical_stock_count,
         parked_notes_count,
         current_period,
         current_year,
         wajib_paid_count,
         wajib_unpaid_count,
         installment_paid_count,
         installment_unpaid_count,
         savings_pokok_total,
         savings_wajib_total,
         savings_belanja_total,
         savings_lebaran_total,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         today_date = excluded.today_date,
         today_pos_revenue = excluded.today_pos_revenue,
         active_loans_count = excluded.active_loans_count,
         active_loans_balance = excluded.active_loans_balance,
         paid_off_loans_year_count = excluded.paid_off_loans_year_count,
         critical_stock_count = excluded.critical_stock_count,
         parked_notes_count = excluded.parked_notes_count,
         current_period = excluded.current_period,
         current_year = excluded.current_year,
         wajib_paid_count = excluded.wajib_paid_count,
         wajib_unpaid_count = excluded.wajib_unpaid_count,
         installment_paid_count = excluded.installment_paid_count,
         installment_unpaid_count = excluded.installment_unpaid_count,
         savings_pokok_total = excluded.savings_pokok_total,
         savings_wajib_total = excluded.savings_wajib_total,
         savings_belanja_total = excluded.savings_belanja_total,
         savings_lebaran_total = excluded.savings_lebaran_total,
         updated_at = excluded.updated_at`
    )
    .bind(
      row.id,
      row.today_date,
      row.today_pos_revenue,
      row.active_loans_count,
      row.active_loans_balance,
      row.paid_off_loans_year_count,
      row.critical_stock_count,
      row.parked_notes_count,
      row.current_period,
      row.current_year,
      row.wajib_paid_count,
      row.wajib_unpaid_count,
      row.installment_paid_count,
      row.installment_unpaid_count,
      row.savings_pokok_total,
      row.savings_wajib_total,
      row.savings_belanja_total,
      row.savings_lebaran_total,
      row.updated_at
    )
    .run();

  return row;
}

export function buildPosSaleMetricUpdate(
  db: D1Database,
  params: {
    saleTotal: number;
    txDateWib: string;
    criticalStockDelta: number;
    savingsBelanjaDelta: number;
    todayWib?: string;
    nowIso?: string;
  }
): D1PreparedStatement {
  const effectiveTodayWib = params.todayWib || getTodayWib();
  const effectiveNowIso = params.nowIso || new Date().toISOString();
  const safeSaleTotal = Math.max(0, toIntRupiah(params.saleTotal, 0));
  const todayRevenueDelta = params.txDateWib === effectiveTodayWib ? safeSaleTotal : 0;
  const safeCriticalDelta = Math.trunc(Number(params.criticalStockDelta) || 0);
  const safeBelanjaDelta = Math.trunc(Number(params.savingsBelanjaDelta) || 0);

  return db
    .prepare(
      `UPDATE dashboard_metrics
       SET
         today_pos_revenue = CASE
           WHEN today_date = ? THEN MAX(0, today_pos_revenue + ?)
           ELSE MAX(0, ?)
         END,
         today_date = ?,
         critical_stock_count = MAX(0, critical_stock_count + ?),
         savings_belanja_total = MAX(0, savings_belanja_total + ?),
         updated_at = ?
       WHERE id = 'default'`
    )
    .bind(
      effectiveTodayWib,
      todayRevenueDelta,
      todayRevenueDelta,
      effectiveTodayWib,
      safeCriticalDelta,
      safeBelanjaDelta,
      effectiveNowIso
    );
}

export function buildCriticalStockDeltaUpdate(
  db: D1Database,
  delta: number,
  nowIso?: string
): D1PreparedStatement {
  const safeDelta = Math.trunc(Number(delta) || 0);
  const effectiveNowIso = nowIso || new Date().toISOString();

  return db
    .prepare(
      `UPDATE dashboard_metrics
       SET
         critical_stock_count = MAX(0, critical_stock_count + ?),
         updated_at = ?
       WHERE id = 'default'`
    )
    .bind(safeDelta, effectiveNowIso);
}

export function buildParkedNotesDeltaUpdate(
  db: D1Database,
  params: {
    parkedDelta: number;
    criticalStockDelta: number;
    nowIso?: string;
  }
): D1PreparedStatement {
  const safeParkedDelta = Math.trunc(Number(params.parkedDelta) || 0);
  const safeCriticalDelta = Math.trunc(Number(params.criticalStockDelta) || 0);
  const effectiveNowIso = params.nowIso || new Date().toISOString();

  return db
    .prepare(
      `UPDATE dashboard_metrics
       SET
         parked_notes_count = MAX(0, parked_notes_count + ?),
         critical_stock_count = MAX(0, critical_stock_count + ?),
         updated_at = ?
       WHERE id = 'default'`
    )
    .bind(safeParkedDelta, safeCriticalDelta, effectiveNowIso);
}

export async function safeRecalculateDashboardMetrics(
  db: D1Database
): Promise<DashboardMetricsRow | null> {
  try {
    return await recalculateDashboardMetrics(db);
  } catch (err) {
    console.warn('[dashboardMetrics] safeRecalculateDashboardMetrics failed:', err);
    return null;
  }
}

export async function safeRunDashboardStatement(stmt: D1PreparedStatement): Promise<void> {
  try {
    await stmt.run();
  } catch (err) {
    console.warn('[dashboardMetrics] safeRunDashboardStatement failed:', err);
  }
}

export function formatDashboardSummaryResponse(
  row: DashboardMetricsRow,
  now: Date = new Date()
): DashboardSummaryPayload {
  const todayWib = getTodayWib(now);
  const currentPeriodWib = todayWib.slice(0, 7);
  const currentYearWib = Number(todayWib.slice(0, 4));
  const isSameDay = String(row.today_date || '') === todayWib;

  const pokok = Math.max(0, toIntRupiah(row.savings_pokok_total, 0));
  const wajib = Math.max(0, toIntRupiah(row.savings_wajib_total, 0));
  const belanja = Math.max(0, toIntRupiah(row.savings_belanja_total, 0));
  const lebaran = Math.max(0, toIntRupiah(row.savings_lebaran_total, 0));

  const normalizedRow: DashboardMetricsRow = {
    id: String(row.id || 'default'),
    today_date: todayWib,
    today_pos_revenue: isSameDay ? Math.max(0, toIntRupiah(row.today_pos_revenue, 0)) : 0,
    active_loans_count: Math.max(0, toIntRupiah(row.active_loans_count, 0)),
    active_loans_balance: Math.max(0, toIntRupiah(row.active_loans_balance, 0)),
    paid_off_loans_year_count: Math.max(0, toIntRupiah(row.paid_off_loans_year_count, 0)),
    critical_stock_count: Math.max(0, toIntRupiah(row.critical_stock_count, 0)),
    parked_notes_count: Math.max(0, toIntRupiah(row.parked_notes_count, 0)),
    current_period: String(row.current_period || currentPeriodWib),
    current_year: toIntRupiah(row.current_year, 0) || currentYearWib,
    wajib_paid_count: Math.max(0, toIntRupiah(row.wajib_paid_count, 0)),
    wajib_unpaid_count: Math.max(0, toIntRupiah(row.wajib_unpaid_count, 0)),
    installment_paid_count: Math.max(0, toIntRupiah(row.installment_paid_count, 0)),
    installment_unpaid_count: Math.max(0, toIntRupiah(row.installment_unpaid_count, 0)),
    savings_pokok_total: pokok,
    savings_wajib_total: wajib,
    savings_belanja_total: belanja,
    savings_lebaran_total: lebaran,
    updated_at: String(row.updated_at || now.toISOString()),
  };

  const savingsBreakdown: DashboardSavingsBreakdown = {
    totalAll: pokok + wajib + belanja + lebaran,
    pokok,
    wajib,
    belanja,
    lebaran,
  };

  return {
    ...normalizedRow,
    metrics: normalizedRow,
    savingsBreakdown,
    updatedAt: normalizedRow.updated_at,
  };
}
