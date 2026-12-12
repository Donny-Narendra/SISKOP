-- Migration: 0014_create_sync_versions.sql
-- Phase 111: Tabel dirty-flag versi master data (`sync_versions`) untuk sinkronisasi cache IndexedDB
-- Mengikuti aturan Cloudflare D1 Efficiency:
--   - `table_name TEXT PRIMARY KEY` (tanpa index sekunder tambahan untuk mencegah write amplification)
--   - Seed idempoten menggunakan INSERT OR IGNORE (tanpa INSERT OR REPLACE)

CREATE TABLE IF NOT EXISTS sync_versions (
  table_name TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO sync_versions (table_name, version)
VALUES
  ('anggota', 1),
  ('deposit_types', 1),
  ('loan_types', 1);
