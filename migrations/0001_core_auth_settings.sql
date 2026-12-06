-- Migration: 0001_core_auth_settings.sql
-- Wave 1: Core Auth, User Restrictions, Cooperative Settings, dan Audit Logs (Cloudflare D1 / SQLite)

-- 1. Tabel users (pengganti auth.users + public.pengelola)
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'operator' CHECK (role IN ('admin', 'operator')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    can_access_pos INTEGER NOT NULL DEFAULT 1 CHECK (can_access_pos IN (0, 1)),
    can_access_opname INTEGER NOT NULL DEFAULT 1 CHECK (can_access_opname IN (0, 1)),
    opname_only_login INTEGER NOT NULL DEFAULT 0 CHECK (opname_only_login IN (0, 1)),
    deactivated_at TEXT,
    deactivation_reason TEXT,
    last_login_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_role_active ON users (role, is_active);

-- 2. Tabel user_restrictions (pembatasan fitur dinamis untuk role operator)
CREATE TABLE IF NOT EXISTS user_restrictions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    feature_key TEXT NOT NULL,
    is_allowed INTEGER NOT NULL DEFAULT 1 CHECK (is_allowed IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (user_id, feature_key)
);

CREATE INDEX IF NOT EXISTS idx_user_restrictions_user_id ON user_restrictions (user_id);

-- 3. Tabel cooperative_settings (pengganti public.koperasi_profile, baris tunggal id = 1)
CREATE TABLE IF NOT EXISTS cooperative_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    nama_koperasi TEXT NOT NULL DEFAULT 'KOPERASI PRIMKOPPOL',
    alamat TEXT NOT NULL DEFAULT 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
    telepon TEXT DEFAULT '(0354)7654321',
    terminal_name TEXT DEFAULT 'POS Terminal #01',
    footer_notes TEXT DEFAULT 'Barang yang sudah dibeli tidak dapat ditukar/dikembalikan',
    logo_url TEXT,
    min_remaining_thp REAL NOT NULL DEFAULT 1500000,
    max_loan_age_years INTEGER NOT NULL DEFAULT 58,
    min_thp_rat_notes TEXT DEFAULT 'Keputusan RAT Batas Minimum Sisa THP Rp 1.500.000',
    audit_logging_enabled INTEGER NOT NULL DEFAULT 1 CHECK (audit_logging_enabled IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO cooperative_settings (id) VALUES (1);

-- 4. Tabel audit_logs (jejak audit perubahan data terpusat)
CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    user_email TEXT,
    table_name TEXT NOT NULL,
    record_id TEXT,
    entity_name TEXT,
    entity_id TEXT,
    action TEXT NOT NULL,
    old_data TEXT,
    new_data TEXT,
    performer_name TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_name ON audit_logs (table_name);
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_record ON audit_logs (table_name, record_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs (entity_name, entity_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs (user_id);
