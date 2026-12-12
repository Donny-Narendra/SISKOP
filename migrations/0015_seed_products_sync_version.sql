-- Migration: 0015_seed_products_sync_version.sql
-- Phase 113: Seed baris dirty-flag 'products' pada tabel sync_versions untuk cache katalog POS
INSERT OR IGNORE INTO sync_versions (table_name, version, updated_at)
VALUES ('products', 1, datetime('now'));
