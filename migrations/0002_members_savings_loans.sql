-- Migration: 0002_members_savings_loans.sql
-- Wave 2: Master Anggota, Modul Simpanan, dan Modul Pinjaman 0% Bunga (Cloudflare D1 / SQLite)
-- Aturan tipe data:
--   - UUID / ID        : TEXT PRIMARY KEY
--   - Nominal Rupiah   : INTEGER (tanpa REAL untuk mencegah galat floating-point)
--   - Boolean          : INTEGER (0 / 1)
--   - Tanggal / Waktu  : TEXT (ISO-8601)

-- ============================================================================
-- 1. MASTER ANGGOTA
-- ============================================================================
CREATE TABLE IF NOT EXISTS anggota (
    id TEXT PRIMARY KEY,
    nomor_referensi TEXT,
    nrp TEXT NOT NULL UNIQUE,
    nama TEXT NOT NULL,
    satker TEXT,
    tanggal_lahir TEXT,
    status TEXT NOT NULL DEFAULT 'aktif' CHECK (status IN ('aktif', 'nonaktif')),
    membership_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (
        membership_status IN (
            'ACTIVE',
            'SUSPENDED',
            'PENDING_RESIGNED',
            'READY_TO_RESIGN',
            'RESIGNED',
            'BLOCKED'
        )
    ),
    tgl_awal_anggota TEXT,
    tgl_keluar_anggota TEXT,
    joined_at TEXT,
    suspended_at TEXT,
    suspension_reason TEXT,
    master_thp INTEGER NOT NULL DEFAULT 0,
    take_home_pay INTEGER NOT NULL DEFAULT 0,
    angsuran_lain_lain INTEGER NOT NULL DEFAULT 0,
    bank_account_number TEXT,
    bank_name TEXT,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_anggota_nrp ON anggota (nrp);
CREATE INDEX IF NOT EXISTS idx_anggota_nomor_referensi ON anggota (nomor_referensi);
CREATE INDEX IF NOT EXISTS idx_anggota_satker ON anggota (satker);
CREATE INDEX IF NOT EXISTS idx_anggota_membership_status ON anggota (membership_status);
CREATE INDEX IF NOT EXISTS idx_anggota_nama ON anggota (nama);

-- ============================================================================
-- 2. MODUL SIMPANAN
-- ============================================================================
CREATE TABLE IF NOT EXISTS deposit_types (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    frequency_type TEXT NOT NULL DEFAULT 'monthly' CHECK (
        LOWER(frequency_type) IN ('one_time', 'once', 'monthly', 'yearly', 'voluntary')
    ),
    default_amount INTEGER NOT NULL DEFAULT 0,
    can_be_withdrawn INTEGER NOT NULL DEFAULT 0 CHECK (can_be_withdrawn IN (0, 1)),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS savings_rate_tiers (
    id TEXT PRIMARY KEY,
    deposit_type_code TEXT NOT NULL,
    start_year INTEGER NOT NULL,
    start_month INTEGER NOT NULL CHECK (start_month >= 1 AND start_month <= 12),
    end_year INTEGER,
    end_month INTEGER CHECK (end_month IS NULL OR (end_month >= 1 AND end_month <= 12)),
    monthly_rate INTEGER NOT NULL CHECK (monthly_rate > 0),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_savings_rate_tiers_lookup
    ON savings_rate_tiers (deposit_type_code, start_year, start_month);

CREATE TABLE IF NOT EXISTS member_lebaran_rates (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    effective_year INTEGER NOT NULL,
    effective_month INTEGER NOT NULL CHECK (effective_month >= 1 AND effective_month <= 12),
    monthly_rate INTEGER NOT NULL CHECK (monthly_rate > 0),
    cycle_label TEXT,
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (member_id, effective_year, effective_month)
);

CREATE INDEX IF NOT EXISTS idx_member_lebaran_rates_member_id
    ON member_lebaran_rates (member_id);

CREATE TABLE IF NOT EXISTS member_deposits (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    deposit_type_id TEXT NOT NULL REFERENCES deposit_types(id) ON DELETE RESTRICT,
    is_terminated INTEGER NOT NULL DEFAULT 0 CHECK (is_terminated IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (member_id, deposit_type_id)
);

CREATE INDEX IF NOT EXISTS idx_member_deposits_member_id ON member_deposits (member_id);
CREATE INDEX IF NOT EXISTS idx_member_deposits_type_id ON member_deposits (deposit_type_id);

CREATE TABLE IF NOT EXISTS deposit_transactions (
    id TEXT PRIMARY KEY,
    member_deposit_id TEXT NOT NULL REFERENCES member_deposits(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL DEFAULT 0,
    transaction_type TEXT NOT NULL DEFAULT 'deposit',
    for_month INTEGER CHECK (for_month IS NULL OR (for_month >= 1 AND for_month <= 12)),
    for_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    period_year INTEGER,
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    payment_method TEXT NOT NULL DEFAULT 'tunai',
    reference_no TEXT,
    reference_id TEXT,
    description TEXT,
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_deposit_tx_member_date
    ON deposit_transactions (member_deposit_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_period
    ON deposit_transactions (period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_for_period
    ON deposit_transactions (member_deposit_id, for_year, for_month);
CREATE INDEX IF NOT EXISTS idx_deposit_tx_reference_no
    ON deposit_transactions (reference_no);

-- ============================================================================
-- 3. MODUL PINJAMAN (0% BUNGA & PEMBIAYAAN BARANG MARKUP)
-- ============================================================================
CREATE TABLE IF NOT EXISTS loan_types (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    max_duration_months INTEGER NOT NULL DEFAULT 24,
    financing_scheme TEXT NOT NULL DEFAULT 'CASH_ZERO_INTEREST' CHECK (
        financing_scheme IN ('CASH_ZERO_INTEREST', 'GOODS_MARKUP')
    ),
    default_markup_percent REAL NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS loans (
    id TEXT PRIMARY KEY,
    loan_number TEXT UNIQUE,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    loan_type_id TEXT REFERENCES loan_types(id) ON DELETE SET NULL,
    refinanced_loan_id TEXT REFERENCES loans(id) ON DELETE SET NULL,
    topup_settlement_amount INTEGER NOT NULL DEFAULT 0,
    purpose TEXT,
    item_description TEXT,
    amount INTEGER NOT NULL DEFAULT 0,
    principal_amount INTEGER NOT NULL DEFAULT 0,
    cost_price INTEGER NOT NULL DEFAULT 0,
    markup_amount INTEGER NOT NULL DEFAULT 0,
    tenor INTEGER NOT NULL DEFAULT 1,
    agreed_tenor_months INTEGER NOT NULL DEFAULT 1,
    monthly_target INTEGER NOT NULL DEFAULT 0,
    planned_installment_amount INTEGER NOT NULL DEFAULT 0,
    sisa_pinjaman INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        LOWER(status) IN (
            'draft',
            'pending',
            'approved',
            'active',
            'berjalan',
            'disbursed',
            'paid',
            'paid_off',
            'completed',
            'rejected',
            'defaulted'
        )
    ),
    start_date TEXT,
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    disbursed_at TEXT,
    approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    approved_at TEXT,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_loans_member_status ON loans (member_id, status);
CREATE INDEX IF NOT EXISTS idx_loans_transaction_date ON loans (transaction_date);
CREATE INDEX IF NOT EXISTS idx_loans_loan_type_id ON loans (loan_type_id);

CREATE TABLE IF NOT EXISTS loan_schedules (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    period_number INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    target_amount INTEGER NOT NULL DEFAULT 0,
    principal_portion INTEGER NOT NULL DEFAULT 0,
    margin_portion INTEGER NOT NULL DEFAULT 0,
    paid_amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (loan_id, period_number)
);

CREATE INDEX IF NOT EXISTS idx_loan_schedules_loan_due ON loan_schedules (loan_id, due_date);
CREATE INDEX IF NOT EXISTS idx_loan_schedules_status ON loan_schedules (status);

CREATE TABLE IF NOT EXISTS loan_repayments (
    id TEXT PRIMARY KEY,
    loan_id TEXT NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    schedule_id TEXT REFERENCES loan_schedules(id) ON DELETE SET NULL,
    amount_paid INTEGER NOT NULL DEFAULT 0,
    principal_portion INTEGER NOT NULL DEFAULT 0,
    margin_portion INTEGER NOT NULL DEFAULT 0,
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    payment_date TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    payment_method TEXT NOT NULL DEFAULT 'tunai',
    receipt_number TEXT,
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_loan_repayments_loan_period
    ON loan_repayments (loan_id, period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_loan_repayments_tx_date
    ON loan_repayments (transaction_date);
CREATE INDEX IF NOT EXISTS idx_loan_repayments_receipt_number
    ON loan_repayments (receipt_number);
