import { jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

export type MutationType =
  | 'KELUAR_PENJUALAN'
  | 'MASUK_PEMBELIAN'
  | 'KELUAR_RETUR'
  | 'MASUK_KLAIM_PENGGANTI'
  | 'PENYESUAIAN_OPNAME';

interface ProductRow {
  id: string;
  name: string;
  sku: string | null;
  unit: string | null;
  stock: number | null;
}

interface RawMutationJoinedRow {
  mutation_id: string;
  mutation_date: string;
  product_id: string;
  mutation_type: string;
  type_label: string | null;
  reference_number: string | null;
  qty_in: number | null;
  qty_out: number | null;
  unit_price: number | null;
  notes: string | null;
  product_name: string | null;
  product_sku: string | null;
  product_unit: string | null;
}

export interface InventoryMutationDto {
  mutation_id: string;
  mutation_date: string;
  product_id: string;
  mutation_type: MutationType;
  type_label: string;
  reference_number: string;
  qty_in: number;
  qty_out: number;
  unit_price: number;
  notes: string;
  product_name: string;
  sku: string;
  unit: string;
  balance_after: number;
}

export interface MutationKPISummaryDto {
  totalMasuk: number;
  totalKeluar: number;
  netPerubahan: number;
  totalNilaiMasuk: number;
  totalNilaiKeluar: number;
  totalTransaksi: number;
}

function parseDateBoundaryIso(dateStr?: string | null, isEnd = false): string {
  const trimmed = (dateStr || '').trim();
  if (!trimmed) {
    return isEnd ? '9999-12-31T23:59:59.999Z' : '1970-01-01T00:00:00.000Z';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T${isEnd ? '23:59:59.999Z' : '00:00:00.000Z'}`;
  }
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) {
    return isEnd ? '9999-12-31T23:59:59.999Z' : '1970-01-01T00:00:00.000Z';
  }
  return dt.toISOString();
}

/**
 * Menormalkan string tanggal SQLite/ISO menjadi format ISO-8601 `YYYY-MM-DDTHH:MM:SS.sssZ`
 * agar 100% paritas dengan `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', dt), dt)`.
 */
function normalizeMutationDateIso(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(trimmed)) {
    return trimmed;
  }
  // SQLite 'YYYY-MM-DD HH:MM:SS' (UTC) -> ubah spasi jadi 'T' + 'Z' agar cocok dengan strftime UTC
  const sqliteMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/);
  if (sqliteMatch) {
    const dt = new Date(`${sqliteMatch[1]}T${sqliteMatch[2]}Z`);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  const dt = new Date(trimmed);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString();
  }
  return trimmed;
}

/**
 * Mengembalikan batas bawah & batas atas SARGable untuk kolom TEXT tanggal SQLite
 * (menangkap format `'YYYY-MM-DD HH:MM:SS'` maupun `'YYYY-MM-DDTHH:MM:SS.sssZ'`).
 */
function buildSqlDateBounds(startIso: string, endIso: string): {
  startSql: string;
  endSql: string;
  startYmd: string;
  endYmd: string;
} {
  const startYmd = startIso.slice(0, 10);
  const endYmd = endIso.slice(0, 10);
  return {
    startSql: startYmd,
    endSql: `${endYmd}T23:59:59.999Z`,
    startYmd,
    endYmd,
  };
}

const ALL_MUTATION_TYPES: MutationType[] = [
  'KELUAR_PENJUALAN',
  'MASUK_PEMBELIAN',
  'KELUAR_RETUR',
  'MASUK_KLAIM_PENGGANTI',
  'PENYESUAIAN_OPNAME',
];

async function queryBranchMutations(
  db: D1Database,
  branch: MutationType,
  opts: {
    productId: string | null;
    startSql: string;
    endSql: string;
    startYmd: string;
    endYmd: string;
    hasStartFilter: boolean;
    hasEndFilter: boolean;
  }
): Promise<RawMutationJoinedRow[]> {
  const { productId, startSql, endSql, startYmd, endYmd, hasStartFilter, hasEndFilter } = opts;

  if (branch === 'KELUAR_PENJUALAN') {
    if (productId) {
      // Mulai dari sale_items via idx_sale_items_product_id -> sales PK
      const clauses = [
        'si.product_id = ?',
        "COALESCE(s.sale_status, 'completed') = 'completed'",
      ];
      const binds: unknown[] = [productId];
      if (hasStartFilter) {
        clauses.push('s.created_at >= ?');
        binds.push(startSql);
      }
      if (hasEndFilter) {
        clauses.push('s.created_at <= ?');
        binds.push(endSql);
      }
      const res = await db
        .prepare(
          `SELECT
             si.id AS mutation_id,
             s.created_at AS mutation_date,
             si.product_id AS product_id,
             'KELUAR_PENJUALAN' AS mutation_type,
             'Penjualan Kasir' AS type_label,
             COALESCE(s.sale_number, '-') AS reference_number,
             0 AS qty_in,
             COALESCE(si.qty, 0) AS qty_out,
             COALESCE(si.price, 0) AS unit_price,
             COALESCE('Penjualan Kasir - ' || s.sale_number, 'Penjualan Kasir') AS notes,
             p.name AS product_name,
             p.sku AS product_sku,
             p.unit AS product_unit
           FROM sale_items si
           INNER JOIN sales s ON si.sale_id = s.id
           LEFT JOIN products p ON p.id = si.product_id
           WHERE ${clauses.join(' AND ')}`
        )
        .bind(...binds)
        .all<RawMutationJoinedRow>();
      return res.results ?? [];
    }

    // Mode periode (semua produk): mulai dari sales via idx_sales_created_at -> sale_items via idx_sale_items_sale_id
    const clauses = ["COALESCE(s.sale_status, 'completed') = 'completed'"];
    const binds: unknown[] = [];
    if (hasStartFilter) {
      clauses.push('s.created_at >= ?');
      binds.push(startSql);
    }
    if (hasEndFilter) {
      clauses.push('s.created_at <= ?');
      binds.push(endSql);
    }
    const res = await db
      .prepare(
        `SELECT
           si.id AS mutation_id,
           s.created_at AS mutation_date,
           si.product_id AS product_id,
           'KELUAR_PENJUALAN' AS mutation_type,
           'Penjualan Kasir' AS type_label,
           COALESCE(s.sale_number, '-') AS reference_number,
           0 AS qty_in,
           COALESCE(si.qty, 0) AS qty_out,
           COALESCE(si.price, 0) AS unit_price,
           COALESCE('Penjualan Kasir - ' || s.sale_number, 'Penjualan Kasir') AS notes,
           p.name AS product_name,
           p.sku AS product_sku,
           p.unit AS product_unit
         FROM sales s
         INNER JOIN sale_items si ON si.sale_id = s.id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE ${clauses.join(' AND ')}`
      )
      .bind(...binds)
      .all<RawMutationJoinedRow>();
    return res.results ?? [];
  }

  if (branch === 'MASUK_PEMBELIAN') {
    if (productId) {
      // Mulai dari purchase_items via idx_purchase_items_product_id -> purchases PK
      const res = await db
        .prepare(
          `SELECT
             pi.id AS mutation_id,
             COALESCE(pu.created_at, pu.purchase_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
             pi.product_id AS product_id,
             'MASUK_PEMBELIAN' AS mutation_type,
             'Restock Pembelian' AS type_label,
             COALESCE(pu.invoice_number, '-') AS reference_number,
             COALESCE(pi.qty, 0) AS qty_in,
             0 AS qty_out,
             COALESCE(pi.buy_price, 0) AS unit_price,
             COALESCE('Restock Pembelian - Faktur: ' || pu.invoice_number, 'Restock Pembelian') AS notes,
             p.name AS product_name,
             p.sku AS product_sku,
             p.unit AS product_unit
           FROM purchase_items pi
           INNER JOIN purchases pu ON pi.purchase_id = pu.id
           LEFT JOIN products p ON p.id = pi.product_id
           WHERE pi.product_id = ?`
        )
        .bind(productId)
        .all<RawMutationJoinedRow>();
      return res.results ?? [];
    }

    // Mode periode: filter SARGable pada purchases (idx_purchases_purchase_date / idx_purchases_updated_at)
    const clauses: string[] = [];
    const binds: unknown[] = [];
    if (hasStartFilter && hasEndFilter) {
      clauses.push('(pu.purchase_date >= ? AND pu.purchase_date <= ? OR pu.created_at >= ? AND pu.created_at <= ?)');
      binds.push(startYmd, endYmd, startSql, endSql);
    } else if (hasStartFilter) {
      clauses.push('(pu.purchase_date >= ? OR pu.created_at >= ?)');
      binds.push(startYmd, startSql);
    } else if (hasEndFilter) {
      clauses.push('(pu.purchase_date <= ? OR pu.created_at <= ?)');
      binds.push(endYmd, endSql);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await db
      .prepare(
        `SELECT
           pi.id AS mutation_id,
           COALESCE(pu.created_at, pu.purchase_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
           pi.product_id AS product_id,
           'MASUK_PEMBELIAN' AS mutation_type,
           'Restock Pembelian' AS type_label,
           COALESCE(pu.invoice_number, '-') AS reference_number,
           COALESCE(pi.qty, 0) AS qty_in,
           0 AS qty_out,
           COALESCE(pi.buy_price, 0) AS unit_price,
           COALESCE('Restock Pembelian - Faktur: ' || pu.invoice_number, 'Restock Pembelian') AS notes,
           p.name AS product_name,
           p.sku AS product_sku,
           p.unit AS product_unit
         FROM purchases pu
         INNER JOIN purchase_items pi ON pi.purchase_id = pu.id
         LEFT JOIN products p ON p.id = pi.product_id
         ${whereSql}`
      )
      .bind(...binds)
      .all<RawMutationJoinedRow>();
    return res.results ?? [];
  }

  if (branch === 'KELUAR_RETUR') {
    if (productId) {
      const res = await db
        .prepare(
          `SELECT
             pri.id AS mutation_id,
             COALESCE(pr.created_at, pr.return_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
             pri.product_id AS product_id,
             'KELUAR_RETUR' AS mutation_type,
             'Retur ke Supplier' AS type_label,
             COALESCE(pr.return_number, '-') AS reference_number,
             0 AS qty_in,
             COALESCE(pri.qty, 0) AS qty_out,
             COALESCE(pri.cost_per_unit, 0) AS unit_price,
             ('Retur ke Supplier - ' || COALESCE(pr.return_number, '-') || COALESCE(' (' || pr.notes || ')', '')) AS notes,
             p.name AS product_name,
             p.sku AS product_sku,
             p.unit AS product_unit
           FROM purchase_return_items pri
           INNER JOIN purchase_returns pr ON pri.return_id = pr.id
           LEFT JOIN products p ON p.id = pri.product_id
           WHERE pri.product_id = ?`
        )
        .bind(productId)
        .all<RawMutationJoinedRow>();
      return res.results ?? [];
    }

    const clauses: string[] = [];
    const binds: unknown[] = [];
    if (hasStartFilter && hasEndFilter) {
      clauses.push('(pr.return_date >= ? AND pr.return_date <= ? OR pr.created_at >= ? AND pr.created_at <= ?)');
      binds.push(startYmd, endYmd, startSql, endSql);
    } else if (hasStartFilter) {
      clauses.push('(pr.return_date >= ? OR pr.created_at >= ?)');
      binds.push(startYmd, startSql);
    } else if (hasEndFilter) {
      clauses.push('(pr.return_date <= ? OR pr.created_at <= ?)');
      binds.push(endYmd, endSql);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await db
      .prepare(
        `SELECT
           pri.id AS mutation_id,
           COALESCE(pr.created_at, pr.return_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
           pri.product_id AS product_id,
           'KELUAR_RETUR' AS mutation_type,
           'Retur ke Supplier' AS type_label,
           COALESCE(pr.return_number, '-') AS reference_number,
           0 AS qty_in,
           COALESCE(pri.qty, 0) AS qty_out,
           COALESCE(pri.cost_per_unit, 0) AS unit_price,
           ('Retur ke Supplier - ' || COALESCE(pr.return_number, '-') || COALESCE(' (' || pr.notes || ')', '')) AS notes,
           p.name AS product_name,
           p.sku AS product_sku,
           p.unit AS product_unit
         FROM purchase_returns pr
         INNER JOIN purchase_return_items pri ON pri.return_id = pr.id
         LEFT JOIN products p ON p.id = pri.product_id
         ${whereSql}`
      )
      .bind(...binds)
      .all<RawMutationJoinedRow>();
    return res.results ?? [];
  }

  if (branch === 'MASUK_KLAIM_PENGGANTI') {
    if (productId) {
      const clauses = [
        'pri.product_id = ?',
        "pr.claim_status = 'SELESAI_DIGANTI'",
        'pr.replacement_received_at IS NOT NULL',
      ];
      const binds: unknown[] = [productId];
      if (hasStartFilter) {
        clauses.push('pr.replacement_received_at >= ?');
        binds.push(startSql);
      }
      if (hasEndFilter) {
        clauses.push('pr.replacement_received_at <= ?');
        binds.push(endSql);
      }
      const res = await db
        .prepare(
          `SELECT
             (pri.id || '-claim') AS mutation_id,
             pr.replacement_received_at AS mutation_date,
             pri.product_id AS product_id,
             'MASUK_KLAIM_PENGGANTI' AS mutation_type,
             'Penerimaan Klaim Pengganti' AS type_label,
             COALESCE(pr.return_number, '-') AS reference_number,
             COALESCE(pri.qty, 0) AS qty_in,
             0 AS qty_out,
             COALESCE(pri.cost_per_unit, 0) AS unit_price,
             ('Penerimaan Fisik Pengganti Retur - ' || COALESCE(pr.return_number, '-')) AS notes,
             p.name AS product_name,
             p.sku AS product_sku,
             p.unit AS product_unit
           FROM purchase_return_items pri
           INNER JOIN purchase_returns pr ON pri.return_id = pr.id
           LEFT JOIN products p ON p.id = pri.product_id
           WHERE ${clauses.join(' AND ')}`
        )
        .bind(...binds)
        .all<RawMutationJoinedRow>();
      return res.results ?? [];
    }

    const clauses = [
      "pr.claim_status = 'SELESAI_DIGANTI'",
      'pr.replacement_received_at IS NOT NULL',
    ];
    const binds: unknown[] = [];
    if (hasStartFilter) {
      clauses.push('pr.replacement_received_at >= ?');
      binds.push(startSql);
    }
    if (hasEndFilter) {
      clauses.push('pr.replacement_received_at <= ?');
      binds.push(endSql);
    }
    const res = await db
      .prepare(
        `SELECT
           (pri.id || '-claim') AS mutation_id,
           pr.replacement_received_at AS mutation_date,
           pri.product_id AS product_id,
           'MASUK_KLAIM_PENGGANTI' AS mutation_type,
           'Penerimaan Klaim Pengganti' AS type_label,
           COALESCE(pr.return_number, '-') AS reference_number,
           COALESCE(pri.qty, 0) AS qty_in,
           0 AS qty_out,
           COALESCE(pri.cost_per_unit, 0) AS unit_price,
           ('Penerimaan Fisik Pengganti Retur - ' || COALESCE(pr.return_number, '-')) AS notes,
           p.name AS product_name,
           p.sku AS product_sku,
           p.unit AS product_unit
         FROM purchase_returns pr
         INNER JOIN purchase_return_items pri ON pri.return_id = pr.id
         LEFT JOIN products p ON p.id = pri.product_id
         WHERE ${clauses.join(' AND ')}`
      )
      .bind(...binds)
      .all<RawMutationJoinedRow>();
    return res.results ?? [];
  }

  // PENYESUAIAN_OPNAME: idx_stock_opname_adj_product_id / idx_stock_opname_adj_created_at
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (productId) {
    clauses.push('soa.product_id = ?');
    binds.push(productId);
  }
  if (hasStartFilter) {
    clauses.push('soa.created_at >= ?');
    binds.push(startSql);
  }
  if (hasEndFilter) {
    clauses.push('soa.created_at <= ?');
    binds.push(endSql);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await db
    .prepare(
      `SELECT
         (soa.id || '-opname') AS mutation_id,
         soa.created_at AS mutation_date,
         soa.product_id AS product_id,
         'PENYESUAIAN_OPNAME' AS mutation_type,
         'Penyesuaian Stock Opname' AS type_label,
         COALESCE(soa.reference_no, '-') AS reference_number,
         COALESCE(soa.qty_in, 0) AS qty_in,
         COALESCE(soa.qty_out, 0) AS qty_out,
         COALESCE(soa.unit_cost, 0) AS unit_price,
         COALESCE(soa.notes, 'Penyesuaian Stock Opname - ' || COALESCE(soa.reference_no, '-')) AS notes,
         p.name AS product_name,
         p.sku AS product_sku,
         p.unit AS product_unit
       FROM stock_opname_adjustments soa
       LEFT JOIN products p ON p.id = soa.product_id
       ${whereSql}`
    )
    .bind(...binds)
    .all<RawMutationJoinedRow>();
  return res.results ?? [];
}

interface PriorDeltaRow {
  mutation_date: string | null;
  delta: number | null;
}

/**
 * Menghitung `prior_balance` untuk 1 produk secara SARGable paralel memakai indeks `product_id`
 * di masing-masing tabel sumber (0 full scan `v_inventory_mutations`).
 */
async function calculateProductPriorBalance(
  db: D1Database,
  productId: string,
  startIso: string
): Promise<number> {
  const [salesRes, purchasesRes, returnsRes, claimsRes, opnameRes] = await Promise.all([
    db
      .prepare(
        `SELECT s.created_at AS mutation_date, -COALESCE(si.qty, 0) AS delta
         FROM sale_items si
         INNER JOIN sales s ON si.sale_id = s.id
         WHERE si.product_id = ?
           AND COALESCE(s.sale_status, 'completed') = 'completed'`
      )
      .bind(productId)
      .all<PriorDeltaRow>(),
    db
      .prepare(
        `SELECT
           COALESCE(pu.created_at, pu.purchase_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
           COALESCE(pi.qty, 0) AS delta
         FROM purchase_items pi
         INNER JOIN purchases pu ON pi.purchase_id = pu.id
         WHERE pi.product_id = ?`
      )
      .bind(productId)
      .all<PriorDeltaRow>(),
    db
      .prepare(
        `SELECT
           COALESCE(pr.created_at, pr.return_date || 'T00:00:00.000Z', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS mutation_date,
           -COALESCE(pri.qty, 0) AS delta
         FROM purchase_return_items pri
         INNER JOIN purchase_returns pr ON pri.return_id = pr.id
         WHERE pri.product_id = ?`
      )
      .bind(productId)
      .all<PriorDeltaRow>(),
    db
      .prepare(
        `SELECT
           pr.replacement_received_at AS mutation_date,
           COALESCE(pri.qty, 0) AS delta
         FROM purchase_return_items pri
         INNER JOIN purchase_returns pr ON pri.return_id = pr.id
         WHERE pri.product_id = ?
           AND pr.claim_status = 'SELESAI_DIGANTI'
           AND pr.replacement_received_at IS NOT NULL`
      )
      .bind(productId)
      .all<PriorDeltaRow>(),
    db
      .prepare(
        `SELECT
           soa.created_at AS mutation_date,
           (COALESCE(soa.qty_in, 0) - COALESCE(soa.qty_out, 0)) AS delta
         FROM stock_opname_adjustments soa
         WHERE soa.product_id = ?`
      )
      .bind(productId)
      .all<PriorDeltaRow>(),
  ]);

  let priorBalance = 0;
  const allRows = [
    ...(salesRes.results ?? []),
    ...(purchasesRes.results ?? []),
    ...(returnsRes.results ?? []),
    ...(claimsRes.results ?? []),
    ...(opnameRes.results ?? []),
  ];

  for (const row of allRows) {
    const normDate = normalizeMutationDateIso(row.mutation_date);
    if (normDate && normDate < startIso) {
      priorBalance += Number(row.delta ?? 0);
    }
  }

  return priorBalance;
}

function calculateKpiSummary(mutations: InventoryMutationDto[]): MutationKPISummaryDto {
  let totalMasuk = 0;
  let totalKeluar = 0;
  let totalNilaiMasuk = 0;
  let totalNilaiKeluar = 0;

  for (const m of mutations) {
    const qtyIn = Number(m.qty_in) || 0;
    const qtyOut = Number(m.qty_out) || 0;
    const price = Number(m.unit_price) || 0;

    totalMasuk += qtyIn;
    totalKeluar += qtyOut;
    totalNilaiMasuk += qtyIn * price;
    totalNilaiKeluar += qtyOut * price;
  }

  return {
    totalMasuk,
    totalKeluar,
    netPerubahan: totalMasuk - totalKeluar,
    totalNilaiMasuk,
    totalNilaiKeluar,
    totalTransaksi: mutations.length,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || 'mutations').trim().toLowerCase();

  if (mode === 'products') {
    const res = await env.DB.prepare(
      'SELECT id, name, sku, unit, stock FROM products ORDER BY name ASC, id ASC'
    ).all<ProductRow>();

    const products = (res.results ?? []).map((p) => ({
      id: String(p.id),
      name: String(p.name || ''),
      sku: p.sku ? String(p.sku) : undefined,
      unit: String(p.unit || 'pcs'),
      stock: Number(p.stock ?? 0),
    }));

    return jsonResponse({ products }, 200);
  }

  if (mode !== 'mutations' && mode !== 'ledger') {
    return jsonResponse(
      { error: `Mode '${mode}' tidak didukung. Gunakan products, mutations, atau ledger.` },
      400
    );
  }

  const productId = (url.searchParams.get('product_id') || '').trim();
  const mutationType = (url.searchParams.get('mutation_type') || '').trim();
  const startDateRaw = url.searchParams.get('start_date');
  const endDateRaw = url.searchParams.get('end_date');
  const search = (url.searchParams.get('search') || '').trim().toLowerCase();
  const initialOverrideRaw = url.searchParams.get('initial_balance_override');

  if (mode === 'ledger' && (!productId || productId === 'all')) {
    return jsonResponse(
      { error: 'Parameter product_id wajib diisi untuk mode ledger.' },
      400
    );
  }

  const startIso = parseDateBoundaryIso(startDateRaw, false);
  const endIso = parseDateBoundaryIso(endDateRaw, true);
  const hasStartFilter = Boolean((startDateRaw || '').trim());
  const hasEndFilter = Boolean((endDateRaw || '').trim());
  const { startSql, endSql, startYmd, endYmd } = buildSqlDateBounds(startIso, endIso);
  const scopedProductId = productId && productId !== 'all' ? productId : null;

  let productDetail: {
    id: string;
    name: string;
    sku: string;
    unit: string;
    stock: number;
  } | null = null;

  if (scopedProductId) {
    const prodRow = await env.DB.prepare(
      'SELECT id, name, sku, unit, stock FROM products WHERE id = ? LIMIT 1'
    )
      .bind(scopedProductId)
      .first<ProductRow>();

    if (prodRow) {
      productDetail = {
        id: String(prodRow.id),
        name: String(prodRow.name || ''),
        sku: String(prodRow.sku || '-'),
        unit: String(prodRow.unit || 'pcs'),
        stock: Number(prodRow.stock ?? 0),
      };
    } else {
      productDetail = {
        id: scopedProductId,
        name: `Produk ${scopedProductId}`,
        sku: '-',
        unit: 'pcs',
        stock: 0,
      };
    }
  }

  const activeBranches: MutationType[] =
    mode === 'mutations' &&
    mutationType &&
    mutationType !== 'all' &&
    (ALL_MUTATION_TYPES as string[]).includes(mutationType)
      ? [mutationType as MutationType]
      : ALL_MUTATION_TYPES;

  const branchResults = await Promise.all(
    activeBranches.map((branch) =>
      queryBranchMutations(env.DB, branch, {
        productId: scopedProductId,
        startSql,
        endSql,
        startYmd,
        endYmd,
        hasStartFilter,
        hasEndFilter,
      })
    )
  );

  const combinedRows = branchResults
    .flat()
    .map((item) => ({
      item,
      normalizedDate: normalizeMutationDateIso(item.mutation_date),
    }))
    .filter(({ normalizedDate }) => normalizedDate >= startIso && normalizedDate <= endIso)
    .sort((a, b) => {
      if (a.normalizedDate !== b.normalizedDate) {
        return a.normalizedDate < b.normalizedDate ? -1 : 1;
      }
      const idA = String(a.item.mutation_id);
      const idB = String(b.item.mutation_id);
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    });

  let list: Omit<InventoryMutationDto, 'balance_after'>[] = combinedRows.map(({ item }) => ({
    mutation_id: String(item.mutation_id),
    mutation_date: String(item.mutation_date),
    product_id: String(item.product_id),
    mutation_type: item.mutation_type as MutationType,
    type_label: String(item.type_label || item.mutation_type),
    reference_number: String(item.reference_number || '-'),
    qty_in: Number(item.qty_in ?? 0),
    qty_out: Number(item.qty_out ?? 0),
    unit_price: Number(item.unit_price ?? 0),
    notes: String(item.notes || ''),
    product_name:
      item.product_name ||
      (productDetail && productDetail.id === item.product_id
        ? productDetail.name
        : `Produk ${item.product_id}`),
    sku:
      item.product_sku ||
      (productDetail && productDetail.id === item.product_id ? productDetail.sku : '-'),
    unit:
      item.product_unit ||
      (productDetail && productDetail.id === item.product_id ? productDetail.unit : 'pcs'),
  }));

  if (search) {
    list = list.filter(
      (m) =>
        m.reference_number.toLowerCase().includes(search) ||
        m.product_name.toLowerCase().includes(search) ||
        m.sku.toLowerCase().includes(search) ||
        m.notes.toLowerCase().includes(search) ||
        m.type_label.toLowerCase().includes(search)
    );
  }

  let initialBalance = 0;
  const hasOverride =
    initialOverrideRaw !== null &&
    initialOverrideRaw.trim() !== '' &&
    Number.isFinite(Number(initialOverrideRaw));

  if (hasOverride) {
    initialBalance = Number(initialOverrideRaw);
  } else if (scopedProductId) {
    initialBalance = await calculateProductPriorBalance(env.DB, scopedProductId, startIso);
  }

  let mutations: InventoryMutationDto[];
  let finalBalance = initialBalance;

  if (productId && productId !== 'all') {
    let running = initialBalance;
    mutations = list.map((item) => {
      running = running + item.qty_in - item.qty_out;
      return {
        ...item,
        balance_after: running,
      };
    });
    finalBalance = running;
  } else {
    const productBalanceMap = new Map<string, number>();
    mutations = list.map((item) => {
      const prev = productBalanceMap.get(item.product_id) || 0;
      const next = prev + item.qty_in - item.qty_out;
      productBalanceMap.set(item.product_id, next);
      return {
        ...item,
        balance_after: next,
      };
    });
    finalBalance = 0;
  }

  const kpi = calculateKpiSummary(mutations);

  return jsonResponse(
    {
      mutations,
      kpi,
      product: productDetail,
      initialBalance,
      finalBalance,
    },
    200
  );
};
