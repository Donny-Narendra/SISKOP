-- Migration: 0011_dashboard_metrics.sql
-- Phase 108: Tabel singleton `dashboard_metrics` (id = 'default') untuk menggantikan ~18 full-scan query pada `/admin`
-- Mengikuti aturan Cloudflare D1 Efficiency:
--   - Singleton 1-baris dengan lookup via PRIMARY KEY (tanpa index tambahan)
--   - Seed awal memakai INSERT OR IGNORE (zero index rewrite)

CREATE TABLE IF NOT EXISTS dashboard_metrics (
    id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
    today_date TEXT,
    today_pos_revenue INTEGER NOT NULL DEFAULT 0,
    active_loans_count INTEGER NOT NULL DEFAULT 0,
    active_loans_balance INTEGER NOT NULL DEFAULT 0,
    paid_off_loans_year_count INTEGER NOT NULL DEFAULT 0,
    critical_stock_count INTEGER NOT NULL DEFAULT 0,
    parked_notes_count INTEGER NOT NULL DEFAULT 0,
    current_period TEXT,
    current_year INTEGER NOT NULL DEFAULT 0,
    wajib_paid_count INTEGER NOT NULL DEFAULT 0,
    wajib_unpaid_count INTEGER NOT NULL DEFAULT 0,
    installment_paid_count INTEGER NOT NULL DEFAULT 0,
    installment_unpaid_count INTEGER NOT NULL DEFAULT 0,
    savings_pokok_total INTEGER NOT NULL DEFAULT 0,
    savings_wajib_total INTEGER NOT NULL DEFAULT 0,
    savings_belanja_total INTEGER NOT NULL DEFAULT 0,
    savings_lebaran_total INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO dashboard_metrics (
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
)
WITH
    wib_ctx AS (
        SELECT
            date('now', '+7 hours') AS today_date,
            strftime('%Y-%m', 'now', '+7 hours') AS current_period,
            CAST(strftime('%Y', 'now', '+7 hours') AS INTEGER) AS current_year,
            CAST(strftime('%m', 'now', '+7 hours') AS INTEGER) AS current_month
    ),
    active_members_stat AS (
        SELECT COUNT(*) AS active_members_count
        FROM anggota
        WHERE LOWER(COALESCE(status, '')) = 'aktif'
          AND UPPER(COALESCE(membership_status, 'ACTIVE')) = 'ACTIVE'
    ),
    pos_revenue_stat AS (
        SELECT COALESCE(SUM(COALESCE(s.total_amount, 0)), 0) AS today_pos_revenue
        FROM sales s
        CROSS JOIN wib_ctx w
        WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
          AND (
              s.transaction_date = w.today_date
              OR substr(COALESCE(s.created_at, ''), 1, 10) = w.today_date
          )
    ),
    active_loans_per_loan AS (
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
    ),
    active_loans_stat AS (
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
        FROM active_loans_per_loan
    ),
    paid_off_loan_dates AS (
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
    ),
    paid_off_loans_stat AS (
        SELECT COUNT(*) AS paid_off_loans_year_count
        FROM paid_off_loan_dates p
        CROSS JOIN wib_ctx w
        WHERE p.paid_off_ymd IS NOT NULL
          AND CAST(substr(MIN(p.paid_off_ymd, w.today_date), 1, 4) AS INTEGER) = w.current_year
    ),
    critical_stock_stat AS (
        SELECT COUNT(*) AS critical_stock_count
        FROM products
        WHERE is_active = 1
          AND stock <= COALESCE(min_stock_alert, 5)
    ),
    parked_notes_stat AS (
        SELECT COUNT(*) AS parked_notes_count
        FROM parked_notes
        WHERE status = 'parked'
          AND (expires_at IS NULL OR expires_at > datetime('now'))
    ),
    wajib_paid_stat AS (
        SELECT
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
                    CROSS JOIN wib_ctx w
                    JOIN member_deposits md ON md.id = dt.member_deposit_id
                    JOIN deposit_types dep ON dep.id = md.deposit_type_id
                    JOIN anggota a ON a.id = md.member_id
                    WHERE dt.for_month = w.current_month
                      AND dt.for_year = w.current_year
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
            END AS wajib_paid_count
    ),
    installment_stat AS (
        SELECT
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
        CROSS JOIN wib_ctx w
        JOIN loans l ON l.id = ls.loan_id
        JOIN anggota a ON a.id = l.member_id
        WHERE LOWER(COALESCE(l.status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')
          AND LOWER(COALESCE(a.status, '')) = 'aktif'
          AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
          AND substr(COALESCE(ls.due_date, ''), 1, 7) = w.current_period
    ),
    deposit_tx_agg AS (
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
    ),
    savings_stat AS (
        SELECT
            MAX(0, COALESCE(SUM(CASE WHEN bucket = 'POKOK' THEN effective_balance ELSE 0 END), 0)) AS savings_pokok_total,
            MAX(0, COALESCE(SUM(CASE WHEN bucket = 'WAJIB' THEN effective_balance ELSE 0 END), 0)) AS savings_wajib_total,
            MAX(0, COALESCE(SUM(CASE WHEN bucket = 'BELANJA' THEN effective_balance ELSE 0 END), 0)) AS savings_belanja_total,
            MAX(0, COALESCE(SUM(CASE WHEN bucket = 'LEBARAN' THEN effective_balance ELSE 0 END), 0)) AS savings_lebaran_total
        FROM member_deposit_buckets
    )
SELECT
    'default',
    w.today_date,
    pr.today_pos_revenue,
    al.active_loans_count,
    al.active_loans_balance,
    po.paid_off_loans_year_count,
    cs.critical_stock_count,
    pn.parked_notes_count,
    w.current_period,
    w.current_year,
    wp.wajib_paid_count,
    MAX(0, am.active_members_count - wp.wajib_paid_count),
    ins.installment_paid_count,
    ins.installment_unpaid_count,
    sv.savings_pokok_total,
    sv.savings_wajib_total,
    sv.savings_belanja_total,
    sv.savings_lebaran_total,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM wib_ctx w
CROSS JOIN active_members_stat am
CROSS JOIN pos_revenue_stat pr
CROSS JOIN active_loans_stat al
CROSS JOIN paid_off_loans_stat po
CROSS JOIN critical_stock_stat cs
CROSS JOIN parked_notes_stat pn
CROSS JOIN wajib_paid_stat wp
CROSS JOIN installment_stat ins
CROSS JOIN savings_stat sv;
