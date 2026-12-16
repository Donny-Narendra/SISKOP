-- Migration: 0020_idx_purchases_updated_at.sql
-- Phase 121: Index pada purchases(updated_at) dan seed dirty-flag 'purchases' pada sync_versions untuk delta row sync
CREATE INDEX IF NOT EXISTS idx_purchases_updated_at ON purchases (updated_at);

INSERT OR IGNORE INTO sync_versions (table_name, version, updated_at)
VALUES ('purchases', 1, datetime('now'));
