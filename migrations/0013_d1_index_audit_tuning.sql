-- Migration: 0013_d1_index_audit_tuning.sql
-- Comprehensive Cloudflare D1 Index Audit & Tuning (cloudflare-d1-efficiency)
--
-- Summary of changes (verified via EXPLAIN QUERY PLAN on siskop-db --local):
--   1. ADD 8 selective indexes on Category A transaction tables where critical
--      queries performed full table SCANs (date filters, foreign keys, partial FK).
--   2. DROP 15 redundant autoindex-prefix duplicates and low-cardinality/unused
--      secondary indexes (including Category C small tables) to reduce D1 Row Writes.

-- ============================================================================
-- 1. ADD MISSING SELECTIVE INDEXES (Fixes verified full-table SCANs)
-- ============================================================================

-- deposit_transactions: dashboard & dashboardMetrics filter by (for_year, for_month)
-- without member_deposit_id (existing idx_deposit_tx_for_period leads with member_deposit_id)
CREATE INDEX IF NOT EXISTS idx_deposit_tx_for_year_month
    ON deposit_transactions (for_year, for_month);

-- loan_repayments: loans/repayments.ts SELECT & DELETE by schedule_id
CREATE INDEX IF NOT EXISTS idx_loan_repayments_schedule_id
    ON loan_repayments (schedule_id);

-- loan_schedules: dashboard, pos/checkout, store-credit filter by due_date range
-- without loan_id (existing idx_loan_schedules_loan_due leads with loan_id)
CREATE INDEX IF NOT EXISTS idx_loan_schedules_due_date
    ON loan_schedules (due_date);

-- stock_movements: products/stock-movements.ts filters by transaction_date range
-- without product_id (existing idx_stock_movements_product_date leads with product_id)
CREATE INDEX IF NOT EXISTS idx_stock_movements_transaction_date
    ON stock_movements (transaction_date);

-- stock_opname_adjustments: v_inventory_mutations filters by product_id, and
-- financial/closing reports filter by created_at range (had zero secondary indexes)
CREATE INDEX IF NOT EXISTS idx_stock_opname_adj_product_id
    ON stock_opname_adjustments (product_id);
CREATE INDEX IF NOT EXISTS idx_stock_opname_adj_created_at
    ON stock_opname_adjustments (created_at);

-- stock_opname_tasks: stock-opname/index.ts filters by scheduled_date (6+ queries)
-- and recount_operator_id (partial index avoids write overhead when NULL)
CREATE INDEX IF NOT EXISTS idx_stock_opname_tasks_scheduled_date
    ON stock_opname_tasks (scheduled_date);
CREATE INDEX IF NOT EXISTS idx_stock_opname_tasks_recount_op
    ON stock_opname_tasks (recount_operator_id)
    WHERE recount_operator_id IS NOT NULL;

-- ============================================================================
-- 2. DROP REDUNDANT PREFIX / DUPLICATE AUTOINDEXES & LOW-CARDINALITY INDEXES
-- ============================================================================

-- audit_logs: (table_name) is a redundant leftmost prefix of idx_audit_logs_table_record (table_name, record_id)
DROP INDEX IF EXISTS idx_audit_logs_table_name;

-- fiscal_year_closings (Category C tiny table): duplicates UNIQUE (fiscal_year)
DROP INDEX IF EXISTS idx_fiscal_year_closings_year;

-- lebaran_disbursement_cycles (Category C tiny table): duplicates UNIQUE (disbursement_date) + low-cardinality status
DROP INDEX IF EXISTS idx_lebaran_cycles_disb_date;
DROP INDEX IF EXISTS idx_lebaran_cycles_status;

-- loan_schedules: low-cardinality 3-value status index on high-write transaction table
DROP INDEX IF EXISTS idx_loan_schedules_status;

-- member_deposits: redundant leftmost prefix of UNIQUE (member_id, deposit_type_id)
DROP INDEX IF EXISTS idx_member_deposits_member_id;

-- member_lebaran_rates: redundant leftmost prefix of UNIQUE (member_id, effective_year, effective_month)
DROP INDEX IF EXISTS idx_member_lebaran_rates_member_id;

-- monthly_closings (Category C tiny table): exact duplicate of UNIQUE (fiscal_year, period_month)
DROP INDEX IF EXISTS idx_monthly_closings_year_month;

-- monthly_member_summaries: (fiscal_year, period_month) is a redundant prefix of
-- UNIQUE (fiscal_year, period_month, member_id); member_status is never filtered in SQL
DROP INDEX IF EXISTS idx_mms_year_month;
DROP INDEX IF EXISTS idx_mms_year_month_status;

-- purchase_returns: low-cardinality status index on low-volume table
DROP INDEX IF EXISTS idx_purchase_returns_status;

-- shu_member_distributions: redundant leftmost prefix of UNIQUE (closing_id, member_id)
DROP INDEX IF EXISTS idx_shu_member_dist_closing;

-- stock_opname_tasks: redundant leftmost prefix of UNIQUE (cycle_id, product_id)
DROP INDEX IF EXISTS idx_stock_opname_tasks_cycle_id;

-- user_restrictions: redundant leftmost prefix of UNIQUE (user_id, feature_key)
DROP INDEX IF EXISTS idx_user_restrictions_user_id;

-- users (tiny master table): low-cardinality 2x2 (role, is_active) index
DROP INDEX IF EXISTS idx_users_role_active;
