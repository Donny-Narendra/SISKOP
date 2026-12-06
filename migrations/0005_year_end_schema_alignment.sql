-- Migration: 0005_year_end_schema_alignment.sql
-- Wave 5: Penyelarasan Skema Tutup Buku RAT/SHU (AD/ART Primkoppol) & Penyesuaian Pasca-RAT (Cloudflare D1 / SQLite)
-- Catatan: SQLite/D1 tidak mendukung `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
--          Idempotensi dijaga oleh tracking tabel `d1_migrations` milik Wrangler.

-- ============================================================================
-- 1. PENYELARASAN TABEL rat_shu_settings (+7 kolom AD/ART & basis SHU)
-- ============================================================================
ALTER TABLE rat_shu_settings ADD COLUMN member_borrower_pct REAL NOT NULL DEFAULT 30;
ALTER TABLE rat_shu_settings ADD COLUMN member_depositor_pct REAL NOT NULL DEFAULT 25;
ALTER TABLE rat_shu_settings ADD COLUMN management_fund_pct REAL NOT NULL DEFAULT 10;
ALTER TABLE rat_shu_settings ADD COLUMN employee_fund_pct REAL NOT NULL DEFAULT 5;
ALTER TABLE rat_shu_settings ADD COLUMN social_fund_pct REAL NOT NULL DEFAULT 5;
ALTER TABLE rat_shu_settings ADD COLUMN education_fund_pct REAL NOT NULL DEFAULT 5;
ALTER TABLE rat_shu_settings ADD COLUMN shu_distribution_basis TEXT NOT NULL DEFAULT 'ACCRUAL' CHECK (
    shu_distribution_basis IN ('ACCRUAL', 'REALIZED_CASH')
);

-- ============================================================================
-- 2. PENYELARASAN TABEL fiscal_year_closings (+13 kolom AD/ART & basis SHU)
-- ============================================================================
ALTER TABLE fiscal_year_closings ADD COLUMN member_borrower_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN member_depositor_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN management_fund_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN employee_fund_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN social_fund_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN education_fund_pct REAL NOT NULL DEFAULT 0;

ALTER TABLE fiscal_year_closings ADD COLUMN member_borrower_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN member_depositor_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN management_fund_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN employee_fund_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN social_fund_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN education_fund_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_year_closings ADD COLUMN shu_distribution_basis TEXT NOT NULL DEFAULT 'ACCRUAL' CHECK (
    shu_distribution_basis IN ('ACCRUAL', 'REALIZED_CASH')
);

-- ============================================================================
-- 3. TABEL BARU prior_year_adjustments (Koreksi Pasca-RAT per 1 Januari)
-- ============================================================================
CREATE TABLE IF NOT EXISTS prior_year_adjustments (
    id TEXT PRIMARY KEY,
    closed_fiscal_year INTEGER NOT NULL,
    effective_year INTEGER NOT NULL,
    effective_date TEXT NOT NULL,
    adjustment_target TEXT NOT NULL CHECK (
        adjustment_target IN ('CASH_VAULT', 'MEMBER_SAVINGS', 'RESERVE_EQUITY')
    ),
    direction TEXT NOT NULL CHECK (direction IN ('INCREASE', 'DECREASE')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    member_id TEXT REFERENCES anggota(id) ON DELETE SET NULL,
    deposit_type_code TEXT,
    reference_no TEXT NOT NULL,
    reason TEXT NOT NULL,
    cash_flow_id TEXT,
    deposit_transaction_id TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_prior_year_adjustments_closed_year
    ON prior_year_adjustments (closed_fiscal_year, created_at DESC);
