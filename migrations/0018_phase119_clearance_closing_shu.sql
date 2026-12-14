-- Migration: 0018_phase119_clearance_closing_shu.sql
-- Arsitektur 3 Mesin "1 Baris + JSON" SISKOP — Fase 5 (Kliring Atomik, RESIGNED_DEBT, Tutup Bulan, SHU Berjalan)
-- Aturan Ketat:
--   - Jalankan HANYA di --local (`npx wrangler d1 migrations apply siskop-db --local`).
--   - JANGAN jalankan terhadap --remote sebelum persetujuan eksplisit user.
--   - 0 query/writes ke audit_logs.
--   - Tidak ada DROP TABLE permanen pada tabel legacy (hanya table-rebuild sementara
--     untuk memperluas CHECK constraint `anggota` dan `monthly_member_summaries` dengan 100% preservasi data).
--   - Nominal Rupiah: INTEGER | Tanggal & JSON: TEXT (ISO-8601).

-- ============================================================================
-- 0. PENGAMANAN RELASI FK SAAT TABLE-REBUILD DI D1 TRANSACTIONAL BATCH
--    Catatan: SQLite mengabaikan `PRAGMA foreign_keys = OFF` di dalam transaksi
--    (seperti D1/Miniflare `db.batch()`), sehingga `DROP TABLE anggota` tetap
--    menjalankan ON DELETE CASCADE/SET NULL jika FK aktif. Snapshot staging
--    `_bak_*` di bawah memastikan 100% baris child/grandchild tetap terjaga
--    baik pada SQLite standalone maupun Cloudflare D1/Miniflare.
-- ============================================================================
PRAGMA foreign_keys = OFF;
PRAGMA defer_foreign_keys = ON;

CREATE TABLE _bak_member_lebaran_rates AS SELECT * FROM member_lebaran_rates;
CREATE TABLE _bak_member_deposits AS SELECT * FROM member_deposits;
CREATE TABLE _bak_deposit_transactions AS SELECT * FROM deposit_transactions;
CREATE TABLE _bak_loans AS SELECT * FROM loans;
CREATE TABLE _bak_loan_schedules AS SELECT * FROM loan_schedules;
CREATE TABLE _bak_loan_repayments AS SELECT * FROM loan_repayments;
CREATE TABLE _bak_store_credit_installment_plans AS SELECT * FROM store_credit_installment_plans;
CREATE TABLE _bak_store_credit_schedules AS SELECT * FROM store_credit_schedules;
CREATE TABLE _bak_failed_debits AS SELECT * FROM failed_debits;
CREATE TABLE _bak_failed_debit_transactions AS SELECT * FROM failed_debit_transactions;
CREATE TABLE _bak_member_clearance_logs AS SELECT * FROM member_clearance_logs;
CREATE TABLE _bak_monthly_member_summaries AS SELECT * FROM monthly_member_summaries;
CREATE TABLE _bak_shu_member_distributions AS SELECT * FROM shu_member_distributions;
CREATE TABLE _bak_lebaran_disbursement_items AS SELECT * FROM lebaran_disbursement_items;
CREATE TABLE _bak_flexible_credits AS SELECT * FROM flexible_credits;
CREATE TABLE _bak_member_settlements AS SELECT * FROM member_settlements;
CREATE TABLE _bak_sales_member AS SELECT id, member_id FROM sales WHERE member_id IS NOT NULL;
CREATE TABLE _bak_parked_notes_member AS SELECT id, member_id FROM parked_notes WHERE member_id IS NOT NULL;
CREATE TABLE _bak_store_credit_payments_member AS SELECT id, member_id FROM store_credit_payments WHERE member_id IS NOT NULL;
CREATE TABLE _bak_prior_year_adjustments_member AS SELECT id, member_id FROM prior_year_adjustments WHERE member_id IS NOT NULL;

-- ============================================================================
-- 1. TABLE-REBUILD `anggota` (Tambah 'RESIGNED_DEBT' ke CHECK membership_status)
-- ============================================================================
CREATE TABLE anggota_new (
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
            'RESIGNED_DEBT',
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

INSERT INTO anggota_new (
    id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
    status, membership_status, tgl_awal_anggota, tgl_keluar_anggota,
    joined_at, suspended_at, suspension_reason,
    master_thp, take_home_pay, angsuran_lain_lain,
    bank_account_number, bank_name, user_id, created_at, updated_at
)
SELECT
    id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
    status, membership_status, tgl_awal_anggota, tgl_keluar_anggota,
    joined_at, suspended_at, suspension_reason,
    master_thp, take_home_pay, angsuran_lain_lain,
    bank_account_number, bank_name, user_id, created_at, updated_at
FROM anggota;

DROP TABLE anggota;
ALTER TABLE anggota_new RENAME TO anggota;

-- Hanya 4 indeks non-redundant (tanpa idx_anggota_nrp yang sudah dihapus di 0010)
CREATE INDEX IF NOT EXISTS idx_anggota_nomor_referensi ON anggota (nomor_referensi);
CREATE INDEX IF NOT EXISTS idx_anggota_satker ON anggota (satker);
CREATE INDEX IF NOT EXISTS idx_anggota_membership_status ON anggota (membership_status);
CREATE INDEX IF NOT EXISTS idx_anggota_nama ON anggota (nama);

-- Pulihkan seluruh baris child & grandchild `anggota` dalam urutan topologis
INSERT OR IGNORE INTO member_lebaran_rates SELECT * FROM _bak_member_lebaran_rates;
INSERT OR IGNORE INTO member_deposits SELECT * FROM _bak_member_deposits;
INSERT OR IGNORE INTO deposit_transactions SELECT * FROM _bak_deposit_transactions;
INSERT OR IGNORE INTO loans SELECT * FROM _bak_loans;
INSERT OR IGNORE INTO loan_schedules SELECT * FROM _bak_loan_schedules;
INSERT OR IGNORE INTO loan_repayments SELECT * FROM _bak_loan_repayments;
INSERT OR IGNORE INTO store_credit_installment_plans SELECT * FROM _bak_store_credit_installment_plans;
INSERT OR IGNORE INTO store_credit_schedules SELECT * FROM _bak_store_credit_schedules;
INSERT OR IGNORE INTO failed_debits SELECT * FROM _bak_failed_debits;
INSERT OR IGNORE INTO failed_debit_transactions SELECT * FROM _bak_failed_debit_transactions;
INSERT OR IGNORE INTO member_clearance_logs SELECT * FROM _bak_member_clearance_logs;
INSERT OR IGNORE INTO monthly_member_summaries SELECT * FROM _bak_monthly_member_summaries;
INSERT OR IGNORE INTO shu_member_distributions SELECT * FROM _bak_shu_member_distributions;
INSERT OR IGNORE INTO lebaran_disbursement_items SELECT * FROM _bak_lebaran_disbursement_items;
INSERT OR IGNORE INTO flexible_credits SELECT * FROM _bak_flexible_credits;
INSERT OR IGNORE INTO member_settlements SELECT * FROM _bak_member_settlements;

UPDATE sales
SET member_id = (SELECT b.member_id FROM _bak_sales_member b WHERE b.id = sales.id)
WHERE id IN (SELECT id FROM _bak_sales_member)
  AND member_id IS NULL;

UPDATE parked_notes
SET member_id = (SELECT b.member_id FROM _bak_parked_notes_member b WHERE b.id = parked_notes.id)
WHERE id IN (SELECT id FROM _bak_parked_notes_member)
  AND member_id IS NULL;

UPDATE store_credit_payments
SET member_id = (SELECT b.member_id FROM _bak_store_credit_payments_member b WHERE b.id = store_credit_payments.id)
WHERE id IN (SELECT id FROM _bak_store_credit_payments_member)
  AND member_id IS NULL;

UPDATE prior_year_adjustments
SET member_id = (SELECT b.member_id FROM _bak_prior_year_adjustments_member b WHERE b.id = prior_year_adjustments.id)
WHERE id IN (SELECT id FROM _bak_prior_year_adjustments_member)
  AND member_id IS NULL;

DROP TABLE _bak_member_settlements;
DROP TABLE _bak_flexible_credits;
DROP TABLE _bak_lebaran_disbursement_items;
DROP TABLE _bak_shu_member_distributions;
DROP TABLE _bak_monthly_member_summaries;
DROP TABLE _bak_member_clearance_logs;
DROP TABLE _bak_failed_debit_transactions;
DROP TABLE _bak_failed_debits;
DROP TABLE _bak_store_credit_schedules;
DROP TABLE _bak_store_credit_installment_plans;
DROP TABLE _bak_loan_repayments;
DROP TABLE _bak_loan_schedules;
DROP TABLE _bak_loans;
DROP TABLE _bak_deposit_transactions;
DROP TABLE _bak_member_deposits;
DROP TABLE _bak_member_lebaran_rates;
DROP TABLE _bak_sales_member;
DROP TABLE _bak_parked_notes_member;
DROP TABLE _bak_store_credit_payments_member;
DROP TABLE _bak_prior_year_adjustments_member;

-- ============================================================================
-- 2. TABLE-REBUILD `monthly_member_summaries`
--    (Tambah 'RESIGNED_DEBT' ke CHECK member_status + kolom closing_sisa_kliring)
-- ============================================================================
CREATE TABLE monthly_member_summaries_new (
    id TEXT PRIMARY KEY,
    monthly_closing_id TEXT REFERENCES monthly_closings(id) ON DELETE CASCADE,
    fiscal_year INTEGER NOT NULL,
    period_month INTEGER NOT NULL CHECK (period_month >= 1 AND period_month <= 12),
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    member_nrp TEXT NOT NULL,
    member_name TEXT NOT NULL,
    member_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'RESIGNED', 'RESIGNED_DEBT')),
    member_status_snapshot TEXT DEFAULT 'ACTIVE',

    -- Simpanan Pokok
    opening_pokok INTEGER NOT NULL DEFAULT 0,
    in_pokok INTEGER NOT NULL DEFAULT 0,
    out_pokok INTEGER NOT NULL DEFAULT 0,
    closing_pokok INTEGER NOT NULL DEFAULT 0,

    -- Simpanan Wajib
    opening_wajib INTEGER NOT NULL DEFAULT 0,
    in_wajib INTEGER NOT NULL DEFAULT 0,
    out_wajib INTEGER NOT NULL DEFAULT 0,
    closing_wajib INTEGER NOT NULL DEFAULT 0,

    -- Simpanan Belanja
    opening_belanja INTEGER NOT NULL DEFAULT 0,
    in_belanja INTEGER NOT NULL DEFAULT 0,
    out_belanja INTEGER NOT NULL DEFAULT 0,
    closing_belanja INTEGER NOT NULL DEFAULT 0,

    -- Simpanan Lebaran
    opening_lebaran INTEGER NOT NULL DEFAULT 0,
    in_lebaran INTEGER NOT NULL DEFAULT 0,
    out_lebaran INTEGER NOT NULL DEFAULT 0,
    closing_lebaran INTEGER NOT NULL DEFAULT 0,

    -- Total Simpanan Akhir Bulan
    closing_savings_total INTEGER NOT NULL DEFAULT 0,

    -- Piutang Pinjaman
    opening_loan INTEGER NOT NULL DEFAULT 0,
    new_loan INTEGER NOT NULL DEFAULT 0,
    paid_loan INTEGER NOT NULL DEFAULT 0,
    closing_loan INTEGER NOT NULL DEFAULT 0,

    -- Piutang Bon Toko
    opening_store_credit INTEGER NOT NULL DEFAULT 0,
    new_store_credit INTEGER NOT NULL DEFAULT 0,
    paid_store_credit INTEGER NOT NULL DEFAULT 0,
    closing_store_credit INTEGER NOT NULL DEFAULT 0,

    -- Piutang Gagal Debet
    opening_failed_debit INTEGER NOT NULL DEFAULT 0,
    new_failed_debit INTEGER NOT NULL DEFAULT 0,
    paid_failed_debit INTEGER NOT NULL DEFAULT 0,
    closing_failed_debit INTEGER NOT NULL DEFAULT 0,

    -- Sisa Kliring Eks-Anggota
    closing_sisa_kliring INTEGER NOT NULL DEFAULT 0,

    -- Kontribusi SHU Anggota
    monthly_shopping INTEGER NOT NULL DEFAULT 0,
    ytd_shopping INTEGER NOT NULL DEFAULT 0,
    monthly_loan_margin INTEGER NOT NULL DEFAULT 0,
    ytd_loan_margin INTEGER NOT NULL DEFAULT 0,

    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

    UNIQUE (fiscal_year, period_month, member_id)
);

INSERT INTO monthly_member_summaries_new (
    id, monthly_closing_id, fiscal_year, period_month, member_id,
    member_nrp, member_name, member_status, member_status_snapshot,
    opening_pokok, in_pokok, out_pokok, closing_pokok,
    opening_wajib, in_wajib, out_wajib, closing_wajib,
    opening_belanja, in_belanja, out_belanja, closing_belanja,
    opening_lebaran, in_lebaran, out_lebaran, closing_lebaran,
    closing_savings_total,
    opening_loan, new_loan, paid_loan, closing_loan,
    opening_store_credit, new_store_credit, paid_store_credit, closing_store_credit,
    opening_failed_debit, new_failed_debit, paid_failed_debit, closing_failed_debit,
    closing_sisa_kliring,
    monthly_shopping, ytd_shopping, monthly_loan_margin, ytd_loan_margin,
    created_at, updated_at
)
SELECT
    id, monthly_closing_id, fiscal_year, period_month, member_id,
    member_nrp, member_name, member_status, member_status_snapshot,
    opening_pokok, in_pokok, out_pokok, closing_pokok,
    opening_wajib, in_wajib, out_wajib, closing_wajib,
    opening_belanja, in_belanja, out_belanja, closing_belanja,
    opening_lebaran, in_lebaran, out_lebaran, closing_lebaran,
    closing_savings_total,
    opening_loan, new_loan, paid_loan, closing_loan,
    opening_store_credit, new_store_credit, paid_store_credit, closing_store_credit,
    opening_failed_debit, new_failed_debit, paid_failed_debit, closing_failed_debit,
    0,
    monthly_shopping, ytd_shopping, monthly_loan_margin, ytd_loan_margin,
    created_at, updated_at
FROM monthly_member_summaries;

DROP TABLE monthly_member_summaries;
ALTER TABLE monthly_member_summaries_new RENAME TO monthly_member_summaries;

-- Hanya 2 indeks non-redundant (tanpa idx_mms_year_month & idx_mms_year_month_status yang dihapus di 0013)
CREATE INDEX IF NOT EXISTS idx_mms_member_year_month ON monthly_member_summaries (member_id, fiscal_year, period_month);
CREATE INDEX IF NOT EXISTS idx_mms_closing_id ON monthly_member_summaries (monthly_closing_id);

PRAGMA defer_foreign_keys = OFF;
PRAGMA foreign_keys = ON;
PRAGMA foreign_key_check;

-- ============================================================================
-- 3. KOLOM ADITIF TRACKING SHU TITIPAN (`shu_accrued_payable`) & KLIRING
-- ============================================================================
ALTER TABLE member_settlements ADD COLUMN shu_closing_id TEXT;
ALTER TABLE member_settlements ADD COLUMN shu_distributed_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_settlements ADD COLUMN shu_compensated_amount INTEGER NOT NULL DEFAULT 0;
ALTER TABLE member_settlements ADD COLUMN shu_payout_mode TEXT;
ALTER TABLE fiscal_year_closings ADD COLUMN shu_accrued_payable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fiscal_monthly_summaries ADD COLUMN closing_shu_accrued_payable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE monthly_closings ADD COLUMN shu_accrued_payable INTEGER NOT NULL DEFAULT 0;
