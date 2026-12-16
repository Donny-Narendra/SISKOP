-- Migration 0022: SARGable normalization & composite indexes for /api/reports/financial
-- Applied to --local only. Ensures sales.transaction_date, sales.sale_status, and
-- cash_flow.transaction_date are always populated so WHERE clauses can use indexes directly.

-- 1. Idempotent backfill for NULL/empty date & status columns
UPDATE sales
SET transaction_date = substr(created_at, 1, 10)
WHERE transaction_date IS NULL OR transaction_date = '';

UPDATE sales
SET sale_status = 'completed'
WHERE sale_status IS NULL OR sale_status = '';

UPDATE cash_flow
SET transaction_date = substr(created_at, 1, 10)
WHERE transaction_date IS NULL OR transaction_date = '';

-- 2. Composite SARGable indexes
CREATE INDEX IF NOT EXISTS idx_sales_status_tx_date
  ON sales (sale_status, transaction_date);

CREATE INDEX IF NOT EXISTS idx_cash_flow_dir_cat_tx_date
  ON cash_flow (direction, category, transaction_date);
