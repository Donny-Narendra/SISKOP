-- Migration: 0024_purchase_returns_suppliers_sync.sql
-- Index pada purchase_returns(updated_at) dan seed dirty-flag 'purchase_returns' & 'suppliers' pada sync_versions untuk delta/master sync
CREATE INDEX IF NOT EXISTS idx_purchase_returns_updated_at ON purchase_returns (updated_at);

INSERT OR IGNORE INTO sync_versions (table_name, version, updated_at)
VALUES
  ('purchase_returns', 1, datetime('now')),
  ('suppliers', 1, datetime('now'));
