-- Migration: 0017_three_engine_schema_expand.sql
-- Arsitektur 3 Mesin "1 Baris + JSON" SISKOP — Fase 1 (Expand Only / Aditif)
-- Pola: Expand -> Backfill -> Switch -> Archive
-- Aturan Ketat:
--   - DILARANG DROP TABLE atau menghapus/mengubah kolom lama.
--   - 0 query/writes ke audit_logs.
--   - Nominal Rupiah: INTEGER | Boolean: INTEGER (0/1) | Tanggal & JSON: TEXT (ISO-8601).
--   - Jalankan HANYA di --local (`npx wrangler d1 migrations apply siskop-db --local`).
--
-- Catatan Audit Constraint `anggota.membership_status`:
--   Tabel `anggota` (0002_members_savings_loans.sql) memiliki CHECK constraint lama pada
--   `membership_status IN ('ACTIVE','SUSPENDED','PENDING_RESIGNED','READY_TO_RESIGN','RESIGNED','BLOCKED')`
--   dan `monthly_member_summaries.member_status IN ('ACTIVE','RESIGNED')`.
--   Sesuai aturan Expand-only Fase 1 (tanpa rebuild tabel `anggota` yang direferensikan banyak FK),
--   penambahan nilai `'RESIGNED_DEBT'` pada constraint `anggota.membership_status` dan
--   `monthly_member_summaries.member_status` dijadwalkan pada migrasi Fase 5 (Kliring & SHU)
--   menggunakan table-rebuild aman dengan PRAGMA foreign_keys = OFF.

-- ============================================================================
-- A. MESIN 1 — EKSPANSI TABEL `loans` (PINJAMAN BERJADWAL 1 BARIS + JSON)
-- ============================================================================
ALTER TABLE loans ADD COLUMN loan_type_code TEXT;
ALTER TABLE loans ADD COLUMN first_due_period TEXT;
ALTER TABLE loans ADD COLUMN monthly_installment INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loans ADD COLUMN last_installment_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loans ADD COLUMN paid_terms_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loans ADD COLUMN paid_principal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loans ADD COLUMN remaining_principal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loans ADD COLUMN next_unpaid_period TEXT;
ALTER TABLE loans ADD COLUMN closed_at TEXT;
ALTER TABLE loans ADD COLUMN closed_reason TEXT;
ALTER TABLE loans ADD COLUMN payment_history_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE loans ADD COLUMN monthly_summary_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE loans ADD COLUMN yearly_summary_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_loans_member_status
    ON loans (member_id, status);

CREATE UNIQUE INDEX IF NOT EXISTS uq_loans_active_member_type
    ON loans (member_id, loan_type_code)
    WHERE LOWER(status) = 'active' AND loan_type_code IS NOT NULL;

-- ============================================================================
-- B. MESIN 2 — EKSPANSI `deposit_types` & `member_deposits` (SIMPANAN 1 BARIS + JSON)
-- ============================================================================
ALTER TABLE deposit_types ADD COLUMN usage_mode TEXT NOT NULL DEFAULT 'TIDAK_DITARIK' CHECK (
    usage_mode IN ('TIDAK_DITARIK', 'KHUSUS_BELANJA_POS', 'PENCAIRAN_MASSAL')
);

UPDATE deposit_types
SET usage_mode = 'KHUSUS_BELANJA_POS'
WHERE UPPER(code) = 'BELANJA'
  AND usage_mode != 'KHUSUS_BELANJA_POS';

UPDATE deposit_types
SET usage_mode = 'PENCAIRAN_MASSAL'
WHERE UPPER(code) = 'LEBARAN'
  AND usage_mode != 'PENCAIRAN_MASSAL';

ALTER TABLE member_deposits ADD COLUMN deposit_type_code TEXT;
ALTER TABLE member_deposits ADD COLUMN total_in_all_time INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_deposits ADD COLUMN total_out_all_time INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_deposits ADD COLUMN last_paid_period TEXT;
ALTER TABLE member_deposits ADD COLUMN custom_monthly_rate INTEGER;
ALTER TABLE member_deposits ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE member_deposits ADD COLUMN monthly_summary_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE member_deposits ADD COLUMN yearly_summary_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_member_deposits_member_type_code
    ON member_deposits (member_id, deposit_type_code);

-- ============================================================================
-- C. MESIN 3 — TABEL BARU `flexible_credits` (PIUTANG BERGULIR TERPADU)
-- ============================================================================
CREATE TABLE IF NOT EXISTS flexible_credits (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    credit_type TEXT NOT NULL CHECK (
        credit_type IN ('BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI', 'SISA_KLIRING')
    ),
    opened_date TEXT NOT NULL,
    last_addition_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    total_principal_accumulated INTEGER NOT NULL DEFAULT 0,
    total_paid INTEGER NOT NULL DEFAULT 0,
    remaining_balance INTEGER NOT NULL DEFAULT 0,
    addition_count INTEGER NOT NULL DEFAULT 1,
    installment_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAID')),
    closed_at TEXT,
    additions_json TEXT NOT NULL DEFAULT '[]',
    installments_json TEXT NOT NULL DEFAULT '[]',
    monthly_summary_json TEXT NOT NULL DEFAULT '{}',
    yearly_summary_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_flexible_credits_active
    ON flexible_credits (member_id, credit_type)
    WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_flexible_credits_status_due
    ON flexible_credits (status, due_date);

-- ============================================================================
-- D. KLIRING & PEMBEKUAN HAK SHU TAHUN BERJALAN (`member_settlements`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS member_settlements (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    settlement_date TEXT NOT NULL DEFAULT (date('now')),
    settlement_type TEXT,
    total_savings INTEGER NOT NULL DEFAULT 0,
    total_loans INTEGER NOT NULL DEFAULT 0,
    total_flexible_credits INTEGER NOT NULL DEFAULT 0,
    net_amount INTEGER NOT NULL DEFAULT 0,
    residual_credit_id TEXT REFERENCES flexible_credits(id) ON DELETE SET NULL,
    shu_eligible_year INTEGER,
    shu_status TEXT DEFAULT 'PENDING_RAT',
    shu_basis_savings_json TEXT NOT NULL DEFAULT '{}',
    shu_basis_usaha_json TEXT NOT NULL DEFAULT '{}',
    payment_method TEXT,
    notes TEXT,
    processed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_member_settlements_member_year
    ON member_settlements (member_id, shu_eligible_year);

-- ============================================================================
-- E. SEED `sync_versions` UNTUK 3 MESIN TRANSAKSI
-- ============================================================================
INSERT OR IGNORE INTO sync_versions (table_name, version) VALUES
    ('active_loans', 1),
    ('member_deposits', 1),
    ('flexible_credits', 1);
