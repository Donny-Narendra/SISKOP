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
  const normalizedDateExpr =
    "COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', m.mutation_date), m.mutation_date)";

  let productDetail: {
    id: string;
    name: string;
    sku: string;
    unit: string;
    stock: number;
  } | null = null;

  if (productId && productId !== 'all') {
    const prodRow = await env.DB.prepare(
      'SELECT id, name, sku, unit, stock FROM products WHERE id = ? LIMIT 1'
    )
      .bind(productId)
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
        id: productId,
        name: `Produk ${productId}`,
        sku: '-',
        unit: 'pcs',
        stock: 0,
      };
    }
  }

  const whereClauses: string[] = [
    `${normalizedDateExpr} >= ?`,
    `${normalizedDateExpr} <= ?`,
  ];
  const bindings: unknown[] = [startIso, endIso];

  if (productId && productId !== 'all') {
    whereClauses.push('m.product_id = ?');
    bindings.push(productId);
  }

  if (mode === 'mutations' && mutationType && mutationType !== 'all') {
    whereClauses.push('m.mutation_type = ?');
    bindings.push(mutationType);
  }

  const mutRes = await env.DB.prepare(
    `SELECT
       m.mutation_id,
       m.mutation_date,
       m.product_id,
       m.mutation_type,
       m.type_label,
       m.reference_number,
       m.qty_in,
       m.qty_out,
       m.unit_price,
       m.notes,
       p.name AS product_name,
       p.sku AS product_sku,
       p.unit AS product_unit
     FROM v_inventory_mutations m
     LEFT JOIN products p ON p.id = m.product_id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY ${normalizedDateExpr} ASC, m.mutation_id ASC`
  )
    .bind(...bindings)
    .all<RawMutationJoinedRow>();

  let list: Omit<InventoryMutationDto, 'balance_after'>[] = (mutRes.results ?? []).map(
    (item) => ({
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
    })
  );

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
  } else if (productId && productId !== 'all') {
    const priorRow = await env.DB.prepare(
      `SELECT COALESCE(SUM(COALESCE(qty_in, 0) - COALESCE(qty_out, 0)), 0) AS prior_balance
       FROM v_inventory_mutations
       WHERE product_id = ?
         AND COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', mutation_date), mutation_date) < ?`
    )
      .bind(productId, startIso)
      .first<{ prior_balance: number | null }>();

    initialBalance = Number(priorRow?.prior_balance ?? 0);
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
