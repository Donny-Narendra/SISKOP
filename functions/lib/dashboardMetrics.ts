import { getTodayJakartaIso, toIntRupiah } from './d1Helpers';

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
    activeLoansRow,
    paidOffLoansRow,
    criticalStockRow,
    parkedNotesRow,
    wajibPaidRow,
    installmentRow,
    savingsRow,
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
        `WITH active_loans_per_loan AS (
           SELECT
             l.id,
             CASE
               WHEN COALESCE(l.principal_amount, 0) > 0 THEN COALESCE(l.principal_amount, 0)
               ELSE COALESCE(l.amount, 0)
             END AS base_amt,
             COALESCE(l.sisa_pinjaman, 0) AS sisa_pinjaman,
             COUNT(ls.id) AS sched_cnt,
             COALESCE(SUM(COALESCE(ls.target_amount, 0)), 0) AS sum_target,
             COALESCE(SUM(COALESCE(ls.paid_amount, 0)), 0) AS sum_paid
           FROM loans l
           JOIN anggota a ON a.id = l.member_id
           LEFT JOIN loan_schedules ls ON ls.loan_id = l.id
           WHERE LOWER(COALESCE(l.status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')
             AND LOWER(COALESCE(a.status, '')) = 'aktif'
           GROUP BY l.id
         )
         SELECT
           COUNT(*) AS active_loans_count,
           COALESCE(
             SUM(
               CASE
                 WHEN sched_cnt > 0 THEN MAX(0, MAX(base_amt, sum_target) - sum_paid)
                 ELSE MAX(0, CASE WHEN sisa_pinjaman > 0 THEN sisa_pinjaman ELSE base_amt END)
               END
             ),
             0
           ) AS active_loans_balance
         FROM active_loans_per_loan`
      )
      .first<{ active_loans_count: number; active_loans_balance: number }>(),
    db
      .prepare(
        `WITH paid_off_loan_dates AS (
           SELECT
             l.id,
             COALESCE(
               (
                 SELECT MAX(
                   CASE
                     WHEN substr(TRIM(COALESCE(NULLIF(TRIM(lr.transaction_date), ''), lr.payment_date, '')), 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                     THEN substr(TRIM(COALESCE(NULLIF(TRIM(lr.transaction_date), ''), lr.payment_date, '')), 1, 10)
                     ELSE NULL
                   END
                 )
                 FROM loan_repayments lr
                 WHERE lr.loan_id = l.id
               ),
               (
                 SELECT MAX(
                   CASE
                     WHEN substr(TRIM(COALESCE(ls.due_date, '')), 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                     THEN substr(TRIM(COALESCE(ls.due_date, '')), 1, 10)
                     ELSE NULL
                   END
                 )
                 FROM loan_schedules ls
                 WHERE ls.loan_id = l.id
               ),
               CASE
                 WHEN substr(TRIM(COALESCE(NULLIF(TRIM(l.updated_at), ''), NULLIF(TRIM(l.disbursed_at), ''), l.created_at, '')), 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                 THEN substr(TRIM(COALESCE(NULLIF(TRIM(l.updated_at), ''), NULLIF(TRIM(l.disbursed_at), ''), l.created_at, '')), 1, 10)
                 ELSE NULL
               END
             ) AS paid_off_ymd
           FROM loans l
           WHERE LOWER(COALESCE(l.status, '')) IN ('completed', 'paid_off', 'paid')
         )
         SELECT COUNT(*) AS cnt
         FROM paid_off_loan_dates
         WHERE paid_off_ymd IS NOT NULL
           AND CAST(substr(MIN(paid_off_ymd, ?), 1, 4) AS INTEGER) = ?`
      )
      .bind(todayWib, currentYearWib)
      .first<{ cnt: number }>(),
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
           CASE
             WHEN EXISTS (
               SELECT 1
               FROM deposit_types dep
               WHERE UPPER(TRIM(COALESCE(dep.code, ''))) IN ('WAJIB', 'SW')
                  OR LOWER(TRIM(COALESCE(dep.name, ''))) LIKE '%wajib%'
             )
             THEN COALESCE((
               SELECT COUNT(DISTINCT md.member_id)
               FROM deposit_transactions dt
               JOIN member_deposits md ON md.id = dt.member_deposit_id
               JOIN deposit_types dep ON dep.id = md.deposit_type_id
               JOIN anggota a ON a.id = md.member_id
               WHERE dt.for_month = ?
                 AND dt.for_year = ?
                 AND LOWER(COALESCE(dt.transaction_type, 'deposit')) = 'deposit'
                 AND dt.amount > 0
                 AND LOWER(COALESCE(a.status, '')) = 'aktif'
                 AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
                 AND (
                   UPPER(TRIM(COALESCE(dep.code, ''))) IN ('WAJIB', 'SW')
                   OR LOWER(TRIM(COALESCE(dep.name, ''))) LIKE '%wajib%'
                 )
             ), 0)
             ELSE 0
           END AS cnt`
      )
      .bind(currentMonthWib, currentYearWib)
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           COALESCE(
             SUM(
               CASE
                 WHEN LOWER(COALESCE(ls.status, '')) = 'paid'
                   OR (
                     COALESCE(ls.target_amount, 0) > 0
                     AND (
                       COALESCE(ls.paid_amount, 0) >= COALESCE(ls.target_amount, 0)
                       OR ABS(COALESCE(ls.target_amount, 0) - COALESCE(ls.paid_amount, 0)) <= 5
                     )
                   )
                 THEN 1
                 ELSE 0
               END
             ),
             0
           ) AS installment_paid_count,
           COALESCE(
             SUM(
               CASE
                 WHEN LOWER(COALESCE(ls.status, '')) = 'paid'
                   OR (
                     COALESCE(ls.target_amount, 0) > 0
                     AND (
                       COALESCE(ls.paid_amount, 0) >= COALESCE(ls.target_amount, 0)
                       OR ABS(COALESCE(ls.target_amount, 0) - COALESCE(ls.paid_amount, 0)) <= 5
                     )
                   )
                 THEN 0
                 ELSE 1
               END
             ),
             0
           ) AS installment_unpaid_count
         FROM loan_schedules ls
         JOIN loans l ON l.id = ls.loan_id
         JOIN anggota a ON a.id = l.member_id
         WHERE LOWER(COALESCE(l.status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')
           AND LOWER(COALESCE(a.status, '')) = 'aktif'
           AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
           AND substr(COALESCE(ls.due_date, ''), 1, 7) = ?`
      )
      .bind(currentPeriodWib)
      .first<{ installment_paid_count: number; installment_unpaid_count: number }>(),
    db
      .prepare(
        `WITH deposit_tx_agg AS (
           SELECT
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
             ) AS net_amount
           FROM deposit_transactions
           GROUP BY member_deposit_id
         ),
         member_deposit_buckets AS (
           SELECT
             CASE
               WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) IN ('SP', 'POKOK')
                 OR UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) LIKE '%POKOK%'
               THEN 'POKOK'
               WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) IN ('SW', 'WAJIB')
                 OR UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) LIKE '%WAJIB%'
               THEN 'WAJIB'
               WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) IN ('SB', 'BELANJA')
                 OR UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) LIKE '%BELANJA%'
               THEN 'BELANJA'
               WHEN UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) IN ('SL', 'SHR', 'HARI_RAYA', 'THR', 'LEBARAN')
                 OR UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) LIKE '%LEBARAN%'
                 OR UPPER(TRIM(COALESCE(NULLIF(TRIM(dt.code), ''), dt.name, ''))) LIKE '%HARI RAYA%'
               THEN 'LEBARAN'
               ELSE ''
             END AS bucket,
             CASE
               WHEN COALESCE(tx.tx_count, 0) > 0 THEN COALESCE(tx.net_amount, 0)
               ELSE COALESCE(md.balance, 0)
             END AS effective_balance
           FROM member_deposits md
           JOIN anggota a ON a.id = md.member_id
           JOIN deposit_types dt ON dt.id = md.deposit_type_id
           LEFT JOIN deposit_tx_agg tx ON tx.member_deposit_id = md.id
           WHERE LOWER(COALESCE(a.status, '')) = 'aktif'
         )
         SELECT
           MAX(0, COALESCE(SUM(CASE WHEN bucket = 'POKOK' THEN effective_balance ELSE 0 END), 0)) AS savings_pokok_total,
           MAX(0, COALESCE(SUM(CASE WHEN bucket = 'WAJIB' THEN effective_balance ELSE 0 END), 0)) AS savings_wajib_total,
           MAX(0, COALESCE(SUM(CASE WHEN bucket = 'BELANJA' THEN effective_balance ELSE 0 END), 0)) AS savings_belanja_total,
           MAX(0, COALESCE(SUM(CASE WHEN bucket = 'LEBARAN' THEN effective_balance ELSE 0 END), 0)) AS savings_lebaran_total
         FROM member_deposit_buckets`
      )
      .first<{
        savings_pokok_total: number;
        savings_wajib_total: number;
        savings_belanja_total: number;
        savings_lebaran_total: number;
      }>(),
  ]);

  const activeMembersCount = Math.max(0, toIntRupiah(activeMembersRow?.cnt, 0));
  const wajibPaidCount = Math.max(0, toIntRupiah(wajibPaidRow?.cnt, 0));
  const wajibUnpaidCount = Math.max(0, activeMembersCount - wajibPaidCount);

  const row: DashboardMetricsRow = {
    id: 'default',
    today_date: todayWib,
    today_pos_revenue: Math.max(0, toIntRupiah(todayPosRevenueRow?.total_today, 0)),
    active_loans_count: Math.max(0, toIntRupiah(activeLoansRow?.active_loans_count, 0)),
    active_loans_balance: Math.max(0, toIntRupiah(activeLoansRow?.active_loans_balance, 0)),
    paid_off_loans_year_count: Math.max(0, toIntRupiah(paidOffLoansRow?.cnt, 0)),
    critical_stock_count: Math.max(0, toIntRupiah(criticalStockRow?.cnt, 0)),
    parked_notes_count: Math.max(0, toIntRupiah(parkedNotesRow?.cnt, 0)),
    current_period: currentPeriodWib,
    current_year: currentYearWib,
    wajib_paid_count: wajibPaidCount,
    wajib_unpaid_count: wajibUnpaidCount,
    installment_paid_count: Math.max(0, toIntRupiah(installmentRow?.installment_paid_count, 0)),
    installment_unpaid_count: Math.max(0, toIntRupiah(installmentRow?.installment_unpaid_count, 0)),
    savings_pokok_total: Math.max(0, toIntRupiah(savingsRow?.savings_pokok_total, 0)),
    savings_wajib_total: Math.max(0, toIntRupiah(savingsRow?.savings_wajib_total, 0)),
    savings_belanja_total: Math.max(0, toIntRupiah(savingsRow?.savings_belanja_total, 0)),
    savings_lebaran_total: Math.max(0, toIntRupiah(savingsRow?.savings_lebaran_total, 0)),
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
