-- Migration: 0003_pos_cashflow_closing.sql
-- Wave 3: POS Retail, Inventori, Bon Toko, Arus Kas, Gagal Debet, Kliring Anggota, & Tutup Bulan/Tahun (Cloudflare D1 / SQLite)
-- Aturan tipe data:
--   - UUID / ID        : TEXT PRIMARY KEY
--   - Nominal Rupiah   : INTEGER (DEFAULT 0)
--   - Kuantitas Stok   : INTEGER (DEFAULT 0)
--   - Boolean          : INTEGER (0 / 1)
--   - Tanggal / Waktu  : TEXT (ISO-8601)

-- ============================================================================
-- 1. INVENTORI, SUPPLIER, PEMBELIAN, RETUR, & STOCK OPNAME
-- ============================================================================
CREATE TABLE IF NOT EXISTS product_categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category_id TEXT REFERENCES product_categories(id) ON DELETE SET NULL,
    unit TEXT NOT NULL DEFAULT 'pcs',
    buy_price INTEGER NOT NULL DEFAULT 0,
    sell_price INTEGER NOT NULL DEFAULT 0,
    stock INTEGER NOT NULL DEFAULT 0,
    min_stock_alert INTEGER NOT NULL DEFAULT 5,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_products_category_id ON products (category_id);
CREATE INDEX IF NOT EXISTS idx_products_name ON products (name);
CREATE INDEX IF NOT EXISTS idx_products_active ON products (is_active);

CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    address TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers (name);

CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    invoice_number TEXT,
    supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT,
    purchase_date TEXT NOT NULL DEFAULT (date('now')),
    total_amount INTEGER NOT NULL DEFAULT 0,
    payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'unpaid', 'partial')),
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_purchases_invoice_number ON purchases (invoice_number);
CREATE INDEX IF NOT EXISTS idx_purchases_purchase_date ON purchases (purchase_date DESC);
CREATE INDEX IF NOT EXISTS idx_purchases_supplier_id ON purchases (supplier_id);

CREATE TABLE IF NOT EXISTS purchase_items (
    id TEXT PRIMARY KEY,
    purchase_id TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
    product_id TEXT REFERENCES products(id) ON DELETE RESTRICT,
    qty INTEGER NOT NULL DEFAULT 0 CHECK (qty >= 0),
    buy_price INTEGER NOT NULL DEFAULT 0 CHECK (buy_price >= 0),
    subtotal INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase_id ON purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_product_id ON purchase_items (product_id);

CREATE TABLE IF NOT EXISTS purchase_returns (
    id TEXT PRIMARY KEY,
    return_number TEXT NOT NULL UNIQUE,
    return_date TEXT NOT NULL DEFAULT (date('now')),
    supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT,
    original_invoice_number TEXT,
    return_type TEXT NOT NULL DEFAULT 'BARANG_RUSAK' CHECK (return_type IN ('BARANG_RUSAK', 'PIUTANG_PENGGANTIAN')),
    claim_status TEXT NOT NULL DEFAULT 'MENUNGGU_PENGGANTIAN' CHECK (
        claim_status IN ('MENUNGGU_PENGGANTIAN', 'SELESAI_DIGANTI', 'HAPUS_BUKU')
    ),
    total_amount INTEGER NOT NULL DEFAULT 0,
    replacement_received_at TEXT,
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_purchase_returns_supplier ON purchase_returns (supplier_id);
CREATE INDEX IF NOT EXISTS idx_purchase_returns_date ON purchase_returns (return_date DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_returns_status ON purchase_returns (claim_status);

CREATE TABLE IF NOT EXISTS purchase_return_items (
    id TEXT PRIMARY KEY,
    return_id TEXT NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty INTEGER NOT NULL CHECK (qty > 0),
    cost_per_unit INTEGER NOT NULL DEFAULT 0,
    subtotal INTEGER NOT NULL DEFAULT 0,
    reason TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_purchase_return_items_return ON purchase_return_items (return_id);
CREATE INDEX IF NOT EXISTS idx_purchase_return_items_product ON purchase_return_items (product_id);

CREATE TABLE IF NOT EXISTS stock_movements (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    movement_type TEXT NOT NULL CHECK (
        movement_type IN ('purchase', 'sale', 'return', 'adjustment', 'opname', 'restock')
    ),
    qty_in INTEGER NOT NULL DEFAULT 0 CHECK (qty_in >= 0),
    qty_out INTEGER NOT NULL DEFAULT 0 CHECK (qty_out >= 0),
    unit_cost INTEGER NOT NULL DEFAULT 0,
    reference_id TEXT,
    reference_no TEXT,
    supplier_invoice_number TEXT,
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_date ON stock_movements (product_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_stock_movements_invoice ON stock_movements (supplier_invoice_number);

CREATE TABLE IF NOT EXISTS stock_opname_cycles (
    id TEXT PRIMARY KEY,
    cycle_number INTEGER NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at TEXT
);

CREATE TABLE IF NOT EXISTS stock_opname_tasks (
    id TEXT PRIMARY KEY,
    cycle_id TEXT NOT NULL REFERENCES stock_opname_cycles(id) ON DELETE CASCADE,
    cycle_number INTEGER NOT NULL,
    slot_index INTEGER NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    category_group TEXT NOT NULL DEFAULT 'Tanpa Kategori',
    assigned_operator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reassigned_from_operator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    scheduled_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'counted', 'recount_requested', 'recounted', 'resolved')
    ),
    observed_qty INTEGER CHECK (observed_qty IS NULL OR observed_qty >= 0),
    system_stock_snapshot INTEGER,
    counted_at TEXT,
    recount_operator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    recount_qty INTEGER CHECK (recount_qty IS NULL OR recount_qty >= 0),
    recount_system_snapshot INTEGER,
    recounted_at TEXT,
    resolution_choice TEXT CHECK (resolution_choice IN ('use_system', 'use_observed', 'use_recount')),
    final_approved_qty INTEGER,
    applied_delta INTEGER NOT NULL DEFAULT 0,
    unit_cost_snapshot INTEGER NOT NULL DEFAULT 0,
    variance_value INTEGER NOT NULL DEFAULT 0,
    resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    resolved_at TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (cycle_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_opname_tasks_cycle_id ON stock_opname_tasks (cycle_id);
CREATE INDEX IF NOT EXISTS idx_stock_opname_tasks_operator_date ON stock_opname_tasks (assigned_operator_id, scheduled_date);

CREATE TABLE IF NOT EXISTS stock_opname_adjustments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES stock_opname_tasks(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    reference_no TEXT NOT NULL UNIQUE,
    qty_in INTEGER NOT NULL DEFAULT 0 CHECK (qty_in >= 0),
    qty_out INTEGER NOT NULL DEFAULT 0 CHECK (qty_out >= 0),
    unit_cost INTEGER NOT NULL DEFAULT 0,
    total_value INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- 2. POS RETAIL, SHIFT KASIR, PARKIR NOTA, & BON TOKO
-- ============================================================================
CREATE TABLE IF NOT EXISTS pos_settings (
    id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    max_hold_duration_minutes INTEGER NOT NULL DEFAULT 120,
    allow_negative_stock INTEGER NOT NULL DEFAULT 0 CHECK (allow_negative_stock IN (0, 1)),
    member_discount_percentage REAL NOT NULL DEFAULT 5.0 CHECK (
        member_discount_percentage >= 0 AND member_discount_percentage <= 100
    ),
    receipt_paper_size TEXT NOT NULL DEFAULT '80mm' CHECK (receipt_paper_size IN ('58mm', '80mm')),
    daily_opname_quota INTEGER NOT NULL DEFAULT 15 CHECK (
        daily_opname_quota >= 1 AND daily_opname_quota <= 200
    ),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO pos_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS cashier_shifts (
    id TEXT PRIMARY KEY,
    cashier_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shift_number TEXT NOT NULL UNIQUE,
    opened_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    closed_at TEXT,
    initial_cash INTEGER NOT NULL DEFAULT 0 CHECK (initial_cash >= 0),
    cash_sales INTEGER NOT NULL DEFAULT 0 CHECK (cash_sales >= 0),
    expected_cash INTEGER NOT NULL DEFAULT 0,
    actual_cash INTEGER NOT NULL DEFAULT 0,
    difference INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_cashier_shifts_cashier_status ON cashier_shifts (cashier_id, status);
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_opened_at ON cashier_shifts (opened_at DESC);

CREATE TABLE IF NOT EXISTS sales (
    id TEXT PRIMARY KEY,
    sale_number TEXT NOT NULL UNIQUE,
    member_id TEXT REFERENCES anggota(id) ON DELETE SET NULL,
    cashier_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    shift_id TEXT REFERENCES cashier_shifts(id) ON DELETE SET NULL,
    subtotal INTEGER NOT NULL DEFAULT 0,
    discount INTEGER NOT NULL DEFAULT 0,
    total_amount INTEGER NOT NULL DEFAULT 0,
    paid_cash INTEGER NOT NULL DEFAULT 0,
    paid_deposit INTEGER NOT NULL DEFAULT 0,
    paid_credit INTEGER NOT NULL DEFAULT 0,
    payment_scheme TEXT NOT NULL DEFAULT 'cash' CHECK (payment_scheme IN ('cash', 'split', 'store_credit')),
    sale_status TEXT NOT NULL DEFAULT 'completed' CHECK (
        sale_status IN ('completed', 'parked', 'cancelled', 'paid', 'unpaid')
    ),
    expires_at TEXT,
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sales_transaction_date ON sales (transaction_date);
CREATE INDEX IF NOT EXISTS idx_sales_period_ym ON sales (period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_sales_member_id ON sales (member_id);
CREATE INDEX IF NOT EXISTS idx_sales_shift_id ON sales (shift_id);

CREATE TABLE IF NOT EXISTS sale_items (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    product_id TEXT REFERENCES products(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    qty INTEGER NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    buy_price INTEGER NOT NULL DEFAULT 0,
    subtotal INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id ON sale_items (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_product_id ON sale_items (product_id);

CREATE TABLE IF NOT EXISTS parked_notes (
    id TEXT PRIMARY KEY,
    note_number TEXT NOT NULL UNIQUE,
    member_id TEXT REFERENCES anggota(id) ON DELETE SET NULL,
    cashier_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    items_json TEXT NOT NULL,
    subtotal INTEGER NOT NULL DEFAULT 0,
    discount INTEGER NOT NULL DEFAULT 0,
    total_amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'parked' CHECK (status IN ('parked', 'resumed', 'expired', 'cancelled')),
    expires_at TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_parked_notes_status ON parked_notes (status);

CREATE TABLE IF NOT EXISTS store_credit_installment_plans (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    latest_sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
    previous_unpaid_balance INTEGER NOT NULL DEFAULT 0,
    new_credit_amount INTEGER NOT NULL DEFAULT 0,
    total_consolidated_debt INTEGER NOT NULL DEFAULT 0,
    tenor_months INTEGER NOT NULL CHECK (tenor_months >= 1),
    monthly_installment INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'paid_off')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sc_plans_member_status ON store_credit_installment_plans (member_id, status);
CREATE INDEX IF NOT EXISTS idx_sc_plans_latest_sale ON store_credit_installment_plans (latest_sale_id);

CREATE TABLE IF NOT EXISTS store_credit_schedules (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES store_credit_installment_plans(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    period_number INTEGER NOT NULL,
    due_year INTEGER NOT NULL,
    due_month INTEGER NOT NULL CHECK (due_month >= 1 AND due_month <= 12),
    due_date TEXT NOT NULL,
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    transaction_date TEXT,
    target_amount INTEGER NOT NULL DEFAULT 0,
    paid_amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'partial', 'paid')),
    paid_at TEXT,
    receipt_number TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_sc_schedules_plan_id ON store_credit_schedules (plan_id);
CREATE INDEX IF NOT EXISTS idx_sc_schedules_member_status ON store_credit_schedules (member_id, status);
CREATE INDEX IF NOT EXISTS idx_sc_schedules_due_period ON store_credit_schedules (due_year, due_month);
CREATE INDEX IF NOT EXISTS idx_sc_schedules_tx_date ON store_credit_schedules (transaction_date);

CREATE TABLE IF NOT EXISTS store_credit_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT REFERENCES sales(id) ON DELETE SET NULL,
    member_id TEXT REFERENCES anggota(id) ON DELETE SET NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    payment_date TEXT NOT NULL DEFAULT (date('now')),
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    payment_method TEXT DEFAULT 'tunai',
    receipt_number TEXT,
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_store_credit_payments_sale ON store_credit_payments (sale_id);
CREATE INDEX IF NOT EXISTS idx_store_credit_payments_tx_date ON store_credit_payments (transaction_date);

-- ============================================================================
-- 3. ARUS KAS, GAGAL DEBET (DANA TALANGAN), & KLIRING ANGGOTA
-- ============================================================================
CREATE TABLE IF NOT EXISTS cash_flow (
    id TEXT PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    amount INTEGER NOT NULL DEFAULT 0,
    category TEXT NOT NULL,
    reference_id TEXT,
    description TEXT,
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_cash_flow_transaction_date ON cash_flow (transaction_date);
CREATE INDEX IF NOT EXISTS idx_cash_flow_category ON cash_flow (category);
CREATE INDEX IF NOT EXISTS idx_cash_flow_direction ON cash_flow (direction);

CREATE TABLE IF NOT EXISTS failed_debits (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    total_principal INTEGER NOT NULL DEFAULT 0 CHECK (total_principal >= 0),
    total_paid INTEGER NOT NULL DEFAULT 0 CHECK (total_paid >= 0),
    remaining_balance INTEGER NOT NULL DEFAULT 0 CHECK (remaining_balance >= 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid_off')),
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_failed_debits_one_active_per_member
    ON failed_debits (member_id)
    WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_failed_debits_member_status ON failed_debits (member_id, status);
CREATE INDEX IF NOT EXISTS idx_failed_debits_tx_date ON failed_debits (transaction_date);

CREATE TABLE IF NOT EXISTS failed_debit_transactions (
    id TEXT PRIMARY KEY,
    failed_debit_id TEXT NOT NULL REFERENCES failed_debits(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    tx_type TEXT NOT NULL CHECK (tx_type IN ('disbursement', 'topup', 'note_adjustment', 'payment')),
    amount INTEGER NOT NULL DEFAULT 0 CHECK (amount >= 0),
    balance_after INTEGER NOT NULL DEFAULT 0 CHECK (balance_after >= 0),
    payment_method TEXT,
    receipt_number TEXT,
    tx_date TEXT NOT NULL DEFAULT (date('now')),
    period_year INTEGER,
    period_month INTEGER CHECK (period_month IS NULL OR (period_month >= 1 AND period_month <= 12)),
    transaction_date TEXT NOT NULL DEFAULT (date('now')),
    description TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_parent ON failed_debit_transactions (failed_debit_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_member ON failed_debit_transactions (member_id, transaction_date);
CREATE INDEX IF NOT EXISTS idx_failed_debit_tx_period ON failed_debit_transactions (period_year, period_month);

CREATE TABLE IF NOT EXISTS member_clearance_logs (
    id TEXT PRIMARY KEY,
    anggota_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    settlement_type TEXT NOT NULL CHECK (
        settlement_type IN ('INSTANT_PAYOFF', 'TRANSFERRED_TO_DEBTOR', 'SURPLUS_PAYOUT')
    ),
    total_savings INTEGER NOT NULL DEFAULT 0,
    total_loans INTEGER NOT NULL DEFAULT 0,
    net_amount INTEGER NOT NULL DEFAULT 0,
    payment_method TEXT,
    notes TEXT,
    processed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_member_clearance_logs_anggota ON member_clearance_logs (anggota_id);

-- ============================================================================
-- 4. TUTUP BULAN BERJENJANG & TUTUP BUKU AKHIR TAHUN (SHU)
-- ============================================================================
CREATE TABLE IF NOT EXISTS monthly_closings (
    id TEXT PRIMARY KEY,
    fiscal_year INTEGER NOT NULL,
    period_month INTEGER NOT NULL CHECK (period_month >= 1 AND period_month <= 12),
    cutoff_date TEXT NOT NULL,
    opening_cash_balance INTEGER NOT NULL DEFAULT 0,
    monthly_cash_in INTEGER NOT NULL DEFAULT 0,
    monthly_cash_out INTEGER NOT NULL DEFAULT 0,
    closing_cash_balance INTEGER NOT NULL DEFAULT 0,
    total_savings_balance INTEGER NOT NULL DEFAULT 0,
    savings_pokok INTEGER NOT NULL DEFAULT 0,
    savings_wajib INTEGER NOT NULL DEFAULT 0,
    savings_belanja INTEGER NOT NULL DEFAULT 0,
    savings_lebaran INTEGER NOT NULL DEFAULT 0,
    active_loan_count INTEGER NOT NULL DEFAULT 0,
    total_loan_receivable INTEGER NOT NULL DEFAULT 0,
    total_store_credit_receivable INTEGER NOT NULL DEFAULT 0,
    total_failed_debit_receivable INTEGER NOT NULL DEFAULT 0,
    inventory_valuation INTEGER NOT NULL DEFAULT 0,
    unpaid_supplier_debt INTEGER NOT NULL DEFAULT 0,
    total_assets INTEGER NOT NULL DEFAULT 0,
    total_liabilities INTEGER NOT NULL DEFAULT 0,
    initial_capital_and_reserves INTEGER NOT NULL DEFAULT 0,
    total_equity INTEGER NOT NULL DEFAULT 0,
    total_passiva INTEGER NOT NULL DEFAULT 0,
    monthly_revenue INTEGER NOT NULL DEFAULT 0,
    monthly_cogs INTEGER NOT NULL DEFAULT 0,
    monthly_financing_margin INTEGER NOT NULL DEFAULT 0,
    monthly_opname_impact INTEGER NOT NULL DEFAULT 0,
    monthly_opex INTEGER NOT NULL DEFAULT 0,
    monthly_net_shu INTEGER NOT NULL DEFAULT 0,
    ytd_revenue INTEGER NOT NULL DEFAULT 0,
    ytd_cogs INTEGER NOT NULL DEFAULT 0,
    ytd_financing_margin INTEGER NOT NULL DEFAULT 0,
    ytd_opname_impact INTEGER NOT NULL DEFAULT 0,
    ytd_opex INTEGER NOT NULL DEFAULT 0,
    ytd_net_shu INTEGER NOT NULL DEFAULT 0,
    minutes_number TEXT,
    meeting_date TEXT,
    attendees TEXT,
    evaluation_notes TEXT,
    approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    approved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (fiscal_year, period_month)
);

CREATE INDEX IF NOT EXISTS idx_monthly_closings_year_month ON monthly_closings (fiscal_year, period_month);

CREATE TABLE IF NOT EXISTS monthly_member_summaries (
    id TEXT PRIMARY KEY,
    monthly_closing_id TEXT REFERENCES monthly_closings(id) ON DELETE CASCADE,
    fiscal_year INTEGER NOT NULL,
    period_month INTEGER NOT NULL CHECK (period_month >= 1 AND period_month <= 12),
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    member_nrp TEXT NOT NULL,
    member_name TEXT NOT NULL,
    member_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (member_status IN ('ACTIVE', 'RESIGNED')),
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

    -- Kontribusi SHU Anggota
    monthly_shopping INTEGER NOT NULL DEFAULT 0,
    ytd_shopping INTEGER NOT NULL DEFAULT 0,
    monthly_loan_margin INTEGER NOT NULL DEFAULT 0,
    ytd_loan_margin INTEGER NOT NULL DEFAULT 0,

    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

    UNIQUE (fiscal_year, period_month, member_id)
);

CREATE INDEX IF NOT EXISTS idx_mms_year_month ON monthly_member_summaries (fiscal_year, period_month);
CREATE INDEX IF NOT EXISTS idx_mms_member_year_month ON monthly_member_summaries (member_id, fiscal_year, period_month);
CREATE INDEX IF NOT EXISTS idx_mms_closing_id ON monthly_member_summaries (monthly_closing_id);
CREATE INDEX IF NOT EXISTS idx_mms_year_month_status ON monthly_member_summaries (fiscal_year, period_month, member_status);

CREATE TABLE IF NOT EXISTS rat_shu_settings (
    id TEXT PRIMARY KEY,
    fiscal_year INTEGER NOT NULL UNIQUE,
    reserve_fund_pct REAL NOT NULL DEFAULT 40,
    member_shu_pct REAL NOT NULL DEFAULT 60,
    other_fund_pct REAL NOT NULL DEFAULT 0,
    member_business_pct REAL NOT NULL DEFAULT 70,
    member_capital_pct REAL NOT NULL DEFAULT 30,
    payout_method TEXT NOT NULL DEFAULT 'CASH_PAYOUT' CHECK (payout_method IN ('CASH_PAYOUT', 'CREDIT_SAVINGS')),
    target_deposit_type_code TEXT DEFAULT 'BELANJA',
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS fiscal_year_closings (
    id TEXT PRIMARY KEY,
    fiscal_year INTEGER NOT NULL UNIQUE,
    closing_date TEXT NOT NULL,
    opening_next_year_date TEXT NOT NULL,
    closing_cash_balance INTEGER NOT NULL DEFAULT 0,
    closing_loan_receivable INTEGER NOT NULL DEFAULT 0,
    closing_store_receivable INTEGER NOT NULL DEFAULT 0,
    closing_member_savings INTEGER NOT NULL DEFAULT 0,
    net_shu_amount INTEGER NOT NULL DEFAULT 0,
    reserve_fund_amount INTEGER NOT NULL DEFAULT 0,
    member_shu_total INTEGER NOT NULL DEFAULT 0,
    other_fund_amount INTEGER NOT NULL DEFAULT 0,
    gross_sales INTEGER NOT NULL DEFAULT 0,
    cogs_amount INTEGER NOT NULL DEFAULT 0,
    gross_profit_amount INTEGER NOT NULL DEFAULT 0,
    goods_financing_margin INTEGER NOT NULL DEFAULT 0,
    opex_amount INTEGER NOT NULL DEFAULT 0,
    post_shu_cash_balance INTEGER NOT NULL DEFAULT 0,
    post_shu_member_savings INTEGER NOT NULL DEFAULT 0,
    reserve_fund_pct REAL NOT NULL DEFAULT 40,
    member_shu_pct REAL NOT NULL DEFAULT 60,
    other_fund_pct REAL NOT NULL DEFAULT 0,
    member_business_pct REAL NOT NULL DEFAULT 70,
    member_capital_pct REAL NOT NULL DEFAULT 30,
    target_deposit_type_code TEXT DEFAULT 'BELANJA',
    payout_method TEXT NOT NULL DEFAULT 'CASH_PAYOUT' CHECK (payout_method IN ('CASH_PAYOUT', 'CREDIT_SAVINGS')),
    status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('CLOSED')),
    notes TEXT,
    executed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_fiscal_year_closings_year ON fiscal_year_closings (fiscal_year DESC);

CREATE TABLE IF NOT EXISTS shu_member_distributions (
    id TEXT PRIMARY KEY,
    closing_id TEXT NOT NULL REFERENCES fiscal_year_closings(id) ON DELETE CASCADE,
    fiscal_year INTEGER NOT NULL,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    total_savings_contribution INTEGER NOT NULL DEFAULT 0,
    total_transaction_contribution INTEGER NOT NULL DEFAULT 0,
    jasa_modal_amount INTEGER NOT NULL DEFAULT 0,
    jasa_usaha_amount INTEGER NOT NULL DEFAULT 0,
    total_shu_received INTEGER NOT NULL DEFAULT 0,
    payout_status TEXT NOT NULL DEFAULT 'PAID',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (closing_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_shu_member_dist_closing ON shu_member_distributions (closing_id);
CREATE INDEX IF NOT EXISTS idx_shu_member_dist_year ON shu_member_distributions (fiscal_year);
