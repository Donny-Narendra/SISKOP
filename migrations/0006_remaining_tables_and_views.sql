-- Migration: 0006_remaining_tables_and_views.sql
-- Deskripsi: Menambahkan tabel operasional system_settings, siklus pencairan simpanan lebaran
--            (lebaran_disbursement_cycles & lebaran_disbursement_items), serta view mutasi
--            inventori terpadu (v_inventory_mutations) dalam dialek SQLite / Cloudflare D1.

-- ============================================================================
-- 1. PENGATURAN SISTEM KEY-VALUE (system_settings)
-- ============================================================================
CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ============================================================================
-- 2. SIKLUS PENCAIRAN MASSAL SIMPANAN LEBARAN (lebaran_disbursement_cycles)
-- ============================================================================
CREATE TABLE IF NOT EXISTS lebaran_disbursement_cycles (
    id TEXT PRIMARY KEY,
    cycle_name TEXT NOT NULL,
    disbursement_date TEXT NOT NULL UNIQUE,
    cut_off_date TEXT,
    source_type TEXT NOT NULL DEFAULT 'MASSAL' CHECK (source_type IN ('HISTORICAL_INPUT', 'MASSAL', 'MANUAL')),
    total_members INTEGER NOT NULL DEFAULT 0,
    total_amount INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'COMPLETED', 'REJECTED')),
    notes TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    approved_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_lebaran_cycles_status ON lebaran_disbursement_cycles (status);
CREATE INDEX IF NOT EXISTS idx_lebaran_cycles_disb_date ON lebaran_disbursement_cycles (disbursement_date DESC);
CREATE INDEX IF NOT EXISTS idx_lebaran_cycles_source_type ON lebaran_disbursement_cycles (source_type);

-- ============================================================================
-- 3. RINCIAN PENERIMA PENCAIRAN LEBARAN (lebaran_disbursement_items)
-- ============================================================================
CREATE TABLE IF NOT EXISTS lebaran_disbursement_items (
    id TEXT PRIMARY KEY,
    cycle_id TEXT NOT NULL REFERENCES lebaran_disbursement_cycles(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES anggota(id) ON DELETE CASCADE,
    nrp TEXT,
    member_name TEXT,
    bank_account TEXT,
    amount_disbursed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_lebaran_items_cycle_id ON lebaran_disbursement_items (cycle_id);
CREATE INDEX IF NOT EXISTS idx_lebaran_items_member_id ON lebaran_disbursement_items (member_id);

-- ============================================================================
-- 4. VIEW MUTASI INVENTORI TERPADU (v_inventory_mutations)
-- ============================================================================
CREATE VIEW IF NOT EXISTS v_inventory_mutations AS
-- 1. Barang Keluar: Penjualan Kasir POS
SELECT
    si.id AS mutation_id,
    s.created_at AS mutation_date,
    si.product_id AS product_id,
    'KELUAR_PENJUALAN' AS mutation_type,
    'Penjualan Kasir' AS type_label,
    COALESCE(s.sale_number, '-') AS reference_number,
    0 AS qty_in,
    COALESCE(si.qty, 0) AS qty_out,
    COALESCE(si.price, 0) AS unit_price,
    COALESCE('Penjualan Kasir - ' || s.sale_number, 'Penjualan Kasir') AS notes
FROM sale_items si
INNER JOIN sales s ON si.sale_id = s.id
WHERE COALESCE(s.sale_status, 'completed') = 'completed'

UNION ALL

-- 2. Barang Masuk: Restock Faktur Pembelian Supplier
SELECT
    pi.id AS mutation_id,
    COALESCE(p.created_at, p.purchase_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
    pi.product_id AS product_id,
    'MASUK_PEMBELIAN' AS mutation_type,
    'Restock Pembelian' AS type_label,
    COALESCE(p.invoice_number, '-') AS reference_number,
    COALESCE(pi.qty, 0) AS qty_in,
    0 AS qty_out,
    COALESCE(pi.buy_price, 0) AS unit_price,
    COALESCE('Restock Pembelian - Faktur: ' || p.invoice_number, 'Restock Pembelian') AS notes
FROM purchase_items pi
INNER JOIN purchases p ON pi.purchase_id = p.id

UNION ALL

-- 3. Barang Keluar: Pengeluaran Retur ke Supplier
SELECT
    pri.id AS mutation_id,
    COALESCE(pr.created_at, pr.return_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
    pri.product_id AS product_id,
    'KELUAR_RETUR' AS mutation_type,
    'Retur ke Supplier' AS type_label,
    COALESCE(pr.return_number, '-') AS reference_number,
    0 AS qty_in,
    COALESCE(pri.qty, 0) AS qty_out,
    COALESCE(pri.cost_per_unit, 0) AS unit_price,
    ('Retur ke Supplier - ' || COALESCE(pr.return_number, '-') || COALESCE(' (' || pr.notes || ')', '')) AS notes
FROM purchase_return_items pri
INNER JOIN purchase_returns pr ON pri.return_id = pr.id

UNION ALL

-- 4. Barang Masuk: Penerimaan Fisik Barang Pengganti Retur Klaim Supplier
SELECT
    (pri.id || '-claim') AS mutation_id,
    pr.replacement_received_at AS mutation_date,
    pri.product_id AS product_id,
    'MASUK_KLAIM_PENGGANTI' AS mutation_type,
    'Penerimaan Klaim Pengganti' AS type_label,
    COALESCE(pr.return_number, '-') AS reference_number,
    COALESCE(pri.qty, 0) AS qty_in,
    0 AS qty_out,
    COALESCE(pri.cost_per_unit, 0) AS unit_price,
    ('Penerimaan Fisik Pengganti Retur - ' || COALESCE(pr.return_number, '-')) AS notes
FROM purchase_return_items pri
INNER JOIN purchase_returns pr ON pri.return_id = pr.id
WHERE pr.claim_status = 'SELESAI_DIGANTI'
  AND pr.replacement_received_at IS NOT NULL

UNION ALL

-- 5. Penyesuaian Selisih Stock Opname Harian
SELECT
    (soa.id || '-opname') AS mutation_id,
    soa.created_at AS mutation_date,
    soa.product_id AS product_id,
    'PENYESUAIAN_OPNAME' AS mutation_type,
    'Penyesuaian Stock Opname' AS type_label,
    COALESCE(soa.reference_no, '-') AS reference_number,
    COALESCE(soa.qty_in, 0) AS qty_in,
    COALESCE(soa.qty_out, 0) AS qty_out,
    COALESCE(soa.unit_cost, 0) AS unit_price,
    COALESCE(soa.notes, 'Penyesuaian Stock Opname - ' || COALESCE(soa.reference_no, '-')) AS notes
FROM stock_opname_adjustments soa;
