-- Migration: 0016_seed_savings_rate_tiers_sync_version.sql
-- Phase 114: Seed baris dirty-flag 'savings_rate_tiers' pada tabel sync_versions untuk cache tier tarif simpanan
INSERT OR IGNORE INTO sync_versions (table_name, version, updated_at)
VALUES ('savings_rate_tiers', 1, datetime('now'));
