-- Wave 3: Cloudflare D1 Index Balance Audit
-- Add essential read/join indexes for high-frequency date-range and foreign-key/reference lookups,
-- and drop redundant/low-cardinality indexes to reduce D1 index write amplification.

-- 1. Essential read & JOIN indexes
CREATE INDEX IF NOT EXISTS idx_cash_flow_reference_id ON cash_flow (reference_id);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_transaction_date ON deposit_transactions (transaction_date);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_reference_id ON deposit_transactions (reference_id);
CREATE INDEX IF NOT EXISTS idx_store_credit_payments_member_id ON store_credit_payments (member_id);

-- 2. Drop redundant autoindex duplicate & low-cardinality 2-3 value indexes
DROP INDEX IF EXISTS idx_anggota_nrp;
DROP INDEX IF EXISTS idx_cash_flow_direction;
DROP INDEX IF EXISTS idx_lebaran_cycles_source_type;
