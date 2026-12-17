import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildCriticalStockDeltaUpdate,
  computeCriticalStockDelta,
} from '../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt, extractValidYmd } from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import { serializeProduct, type ProductJoinedRow } from '../products/index';

export interface PurchaseReturnRow {
  id: string;
  return_number: string;
  return_date: string;
  supplier_id: string | null;
  supplier_name: string | null;
  original_invoice_number: string | null;
  return_type: string;
  claim_status: string;
  total_amount: number;
  replacement_received_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PurchaseReturnItemJoinedRow {
  id: string;
  return_id: string;
  product_id: string;
  product_name: string | null;
  sku: string | null;
  qty: number;
  cost_per_unit: number;
  subtotal: number;
  reason: string | null;
  created_at: string;
}

export interface SerializedPurchaseReturnItem {
  id: string;
  return_id: string;
  product_id: string;
  product_name?: string;
  sku?: string;
  qty: number;
  cost_per_unit: number;
  subtotal: number;
  reason?: string;
  created_at: string;
}

export interface SerializedPurchaseReturn {
  id: string;
  return_number: string;
  return_date: string;
  supplier_id?: string;
  supplier_name: string;
  original_invoice_number?: string;
  return_type: string;
  claim_status: string;
  total_amount: number;
  replacement_received_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  items: SerializedPurchaseReturnItem[];
}

interface ProductMiniRow {
  id: string;
  sku: string;
  name: string;
  stock: number;
  is_active: number | null;
  min_stock_alert: number | null;
}

interface ValidatedReturnItem {
  product_id: string;
  qty: number;
  cost_per_unit: number;
  subtotal: number;
  reason: string | null;
}

const VALID_RETURN_TYPES = new Set(['BARANG_RUSAK', 'PIUTANG_PENGGANTIAN']);

export function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function resolveReturnPrefix(dateInput: string | null, explicitPrefix?: string | null): string {
  const cleanPrefix = typeof explicitPrefix === 'string' ? explicitPrefix.trim().toUpperCase() : '';
  if (cleanPrefix) {
    return cleanPrefix;
  }

  let ymd = getTodayJakartaIso();
  if (dateInput) {
    const trimmed = dateInput.trim();
    if (isValidYmd(trimmed)) {
      ymd = trimmed;
    } else {
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        ymd = getTodayJakartaIso(parsed);
      }
    }
  }

  return `RB${ymd.slice(2, 4)}${ymd.slice(5, 7)}-`;
}

export function computePrefixUpperBound(prefix: string): string {
  if (!prefix) return '\uffff';
  const lastCode = prefix.charCodeAt(prefix.length - 1);
  return prefix.slice(0, -1) + String.fromCharCode(lastCode + 1);
}

export async function fetchSerializedProductsByIds(
  db: D1Database,
  productIds: string[]
): Promise<Array<ReturnType<typeof serializeProduct>>> {
  const uniqueIds = Array.from(new Set(productIds.filter((id) => typeof id === 'string' && id.trim())));
  if (uniqueIds.length === 0) return [];

  const updatedProducts: Array<ReturnType<typeof serializeProduct>> = [];
  const CHUNK = 80;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const prodRes = await db
      .prepare(
        `SELECT
           p.id,
           p.sku,
           p.name,
           p.category_id,
           pc.name AS category_name,
           p.unit,
           p.buy_price,
           p.sell_price,
           p.stock,
           p.min_stock_alert,
           p.is_active,
           p.created_at,
           p.updated_at
         FROM products p
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.id IN (${placeholders})`
      )
      .bind(...slice)
      .all<ProductJoinedRow>();

    for (const row of prodRes.results ?? []) {
      updatedProducts.push(serializeProduct(row));
    }
  }
  return updatedProducts;
}

async function generateNextReturnNumber(
  db: D1Database,
  periodPrefix: string
): Promise<{ nextNumber: string; prefix: string; sequence: number }> {
  const normalizedPrefix = periodPrefix.toUpperCase();
  const upperBound = computePrefixUpperBound(normalizedPrefix);
  const row = await db
    .prepare(
      `SELECT return_number
       FROM purchase_returns
       WHERE return_number >= ? AND return_number < ?
       ORDER BY return_number DESC
       LIMIT 1`
    )
    .bind(normalizedPrefix, upperBound)
    .first<{ return_number: string | null }>();

  let maxSeq = 0;
  if (row?.return_number) {
    const clean = String(row.return_number).trim().toUpperCase();
    if (clean.startsWith(normalizedPrefix)) {
      const tail = clean.slice(normalizedPrefix.length);
      if (/^\d+$/.test(tail)) {
        const num = Number.parseInt(tail, 10);
        if (Number.isFinite(num) && num > maxSeq) {
          maxSeq = num;
        }
      }
    }
  }

  const nextSeq = maxSeq + 1;
  return {
    nextNumber: `${normalizedPrefix}${String(nextSeq).padStart(4, '0')}`,
    prefix: normalizedPrefix,
    sequence: nextSeq,
  };
}

function incrementReturnCode(code: string, periodPrefix: string): string {
  if (code.toUpperCase().startsWith(periodPrefix)) {
    const tail = code.slice(periodPrefix.length);
    if (/^\d+$/.test(tail)) {
      const next = Number.parseInt(tail, 10) + 1;
      return `${periodPrefix}${String(next).padStart(Math.max(4, tail.length), '0')}`;
    }
  }
  const match = code.match(/^(.*?)(\d+)$/);
  if (match) {
    const [, base, digits] = match;
    const next = Number.parseInt(digits, 10) + 1;
    return `${base}${String(next).padStart(digits.length, '0')}`;
  }
  return `${periodPrefix}${String(Date.now()).slice(-4)}`;
}

export function serializePurchaseReturnItem(
  item: PurchaseReturnItemJoinedRow
): SerializedPurchaseReturnItem {
  return {
    id: item.id,
    return_id: item.return_id,
    product_id: item.product_id,
    product_name: item.product_name ?? undefined,
    sku: item.sku ?? undefined,
    qty: Number(item.qty ?? 0),
    cost_per_unit: Number(item.cost_per_unit ?? 0),
    subtotal: Number(item.subtotal ?? 0),
    reason: item.reason ?? undefined,
    created_at: item.created_at,
  };
}

export function serializePurchaseReturn(
  row: PurchaseReturnRow,
  items: SerializedPurchaseReturnItem[] = []
): SerializedPurchaseReturn {
  return {
    id: row.id,
    return_number: row.return_number,
    return_date: row.return_date,
    supplier_id: row.supplier_id ?? undefined,
    supplier_name: row.supplier_name || 'Supplier Umum',
    original_invoice_number: row.original_invoice_number ?? undefined,
    return_type: row.return_type,
    claim_status: row.claim_status,
    total_amount: Number(row.total_amount ?? 0),
    replacement_received_at: row.replacement_received_at ?? null,
    notes: row.notes ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    items,
  };
}

export async function fetchPurchaseReturnById(
  db: D1Database,
  returnId: string
): Promise<SerializedPurchaseReturn | null> {
  const row = await db
    .prepare('SELECT * FROM purchase_returns WHERE id = ? LIMIT 1')
    .bind(returnId)
    .first<PurchaseReturnRow>();

  if (!row) {
    return null;
  }

  const itemsRes = await db
    .prepare(
      `SELECT
         pri.id, pri.return_id, pri.product_id,
         p.name AS product_name, p.sku AS sku,
         pri.qty, pri.cost_per_unit, pri.subtotal, pri.reason, pri.created_at
       FROM purchase_return_items pri
       LEFT JOIN products p ON p.id = pri.product_id
       WHERE pri.return_id = ?
       ORDER BY pri.created_at ASC`
    )
    .bind(returnId)
    .all<PurchaseReturnItemJoinedRow>();

  const items = (itemsRes.results ?? []).map(serializePurchaseReturnItem);
  return serializePurchaseReturn(row, items);
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const generateNext = (url.searchParams.get('generate_next_number') || '').trim().toLowerCase();
  const returnPrefixParam = (url.searchParams.get('return_prefix') || '').trim();

  if (generateNext === '1' || generateNext === 'true') {
    const periodPrefix = resolveReturnPrefix(url.searchParams.get('date'), returnPrefixParam);
    const next = await generateNextReturnNumber(env.DB, periodPrefix);
    return jsonResponse(
      {
        next_number: next.nextNumber,
        code: next.nextNumber,
        prefix: next.prefix,
        sequence: next.sequence,
      },
      200
    );
  }

  const statusFilter = (
    url.searchParams.get('status') ||
    url.searchParams.get('claim_status') ||
    ''
  )
    .trim()
    .toUpperCase();
  const typeFilter = (url.searchParams.get('return_type') || '').trim().toUpperCase();

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (statusFilter && statusFilter !== 'ALL') {
    whereClauses.push('pr.claim_status = ?');
    bindings.push(statusFilter);
  }

  if (typeFilter && typeFilter !== 'ALL') {
    whereClauses.push('pr.return_type = ?');
    bindings.push(typeFilter);
  }

  const updatedAfter = (url.searchParams.get('updated_after') || '').trim();

  if (returnPrefixParam) {
    const normalizedPrefix = returnPrefixParam.toUpperCase();
    whereClauses.push('pr.return_number >= ? AND pr.return_number < ?');
    bindings.push(normalizedPrefix, computePrefixUpperBound(normalizedPrefix));
  }

  if (updatedAfter) {
    whereClauses.push('pr.updated_at > ?');
    bindings.push(updatedAfter);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const returnsRes = await env.DB.prepare(
    `SELECT pr.*
     FROM purchase_returns pr
     ${whereSql}
     ORDER BY pr.return_date DESC, pr.created_at DESC`
  )
    .bind(...bindings)
    .all<PurchaseReturnRow>();

  const returnRows = returnsRes.results ?? [];
  const itemsByReturnId = new Map<string, SerializedPurchaseReturnItem[]>();

  if (returnRows.length > 0) {
    const CHUNK = 80;
    const returnIds = returnRows.map((r) => r.id);
    for (let i = 0; i < returnIds.length; i += CHUNK) {
      const slice = returnIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const itemsRes = await env.DB.prepare(
        `SELECT
           pri.id, pri.return_id, pri.product_id,
           p.name AS product_name, p.sku AS sku,
           pri.qty, pri.cost_per_unit, pri.subtotal, pri.reason, pri.created_at
         FROM purchase_return_items pri
         LEFT JOIN products p ON p.id = pri.product_id
         WHERE pri.return_id IN (${placeholders})
         ORDER BY pri.created_at ASC`
      )
        .bind(...slice)
        .all<PurchaseReturnItemJoinedRow>();

      for (const item of itemsRes.results ?? []) {
        const list = itemsByReturnId.get(item.return_id) ?? [];
        list.push(serializePurchaseReturnItem(item));
        itemsByReturnId.set(item.return_id, list);
      }
    }
  }

  const returns = returnRows.map((row) =>
    serializePurchaseReturn(row, itemsByReturnId.get(row.id) ?? [])
  );

  if (updatedAfter) {
    let serverMaxTimestamp = updatedAfter;
    for (const row of returnRows) {
      if (row.updated_at && row.updated_at > serverMaxTimestamp) {
        serverMaxTimestamp = row.updated_at;
      }
    }
    return jsonResponse(
      {
        returns,
        items: returns,
        total: returns.length,
        delta: true,
        server_max_timestamp: serverMaxTimestamp,
      },
      200
    );
  }

  return jsonResponse({ returns, total: returns.length }, 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const supplierName =
    typeof body.supplier_name === 'string' ? body.supplier_name.trim() : '';
  if (!supplierName) {
    return jsonResponse({ error: 'Nama supplier harus diisi.' }, 400);
  }

  const returnDateRaw =
    typeof body.return_date === 'string' ? body.return_date.trim() : '';
  if (!returnDateRaw) {
    return jsonResponse({ error: 'Tanggal retur harus diisi.' }, 400);
  }
  if (!isValidYmd(returnDateRaw)) {
    return jsonResponse(
      { error: 'Format tanggal retur tidak valid. Gunakan format YYYY-MM-DD.' },
      400
    );
  }

  const returnType =
    typeof body.return_type === 'string' ? body.return_type.trim().toUpperCase() : '';
  if (!VALID_RETURN_TYPES.has(returnType)) {
    return jsonResponse(
      { error: 'return_type harus bernilai BARANG_RUSAK atau PIUTANG_PENGGANTIAN.' },
      400
    );
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return jsonResponse(
      { error: 'Retur pembelian harus memiliki minimal satu item produk.' },
      400
    );
  }

  const validatedItems: ValidatedReturnItem[] = [];
  for (const rawItem of body.items) {
    if (!rawItem || typeof rawItem !== 'object') {
      return jsonResponse({ error: 'Format item retur tidak valid.' }, 400);
    }
    const obj = rawItem as Record<string, unknown>;
    const productId = typeof obj.product_id === 'string' ? obj.product_id.trim() : '';
    if (!productId) {
      return jsonResponse({ error: 'Setiap item retur harus memiliki ID produk.' }, 400);
    }

    const rawQty = Number(obj.qty);
    if (!Number.isFinite(rawQty) || rawQty <= 0 || !Number.isInteger(rawQty)) {
      return jsonResponse(
        { error: 'Kuantitas item retur harus lebih besar dari 0.' },
        400
      );
    }

    const rawCost = Number(obj.cost_per_unit);
    if (!Number.isFinite(rawCost) || rawCost < 0) {
      return jsonResponse(
        { error: 'Biaya/harga beli per unit tidak boleh negatif.' },
        400
      );
    }

    const qty = Math.trunc(rawQty);
    const costPerUnit = toIntRupiah(rawCost, 0);
    const reason =
      typeof obj.reason === 'string' && obj.reason.trim() ? obj.reason.trim() : null;

    validatedItems.push({
      product_id: productId,
      qty,
      cost_per_unit: costPerUnit,
      subtotal: qty * costPerUnit,
      reason,
    });
  }

  // Verify products and aggregate requested qty per product_id
  const requestedQtyByProduct = new Map<string, number>();
  for (const item of validatedItems) {
    requestedQtyByProduct.set(
      item.product_id,
      (requestedQtyByProduct.get(item.product_id) ?? 0) + item.qty
    );
  }

  const uniqueProductIds = Array.from(requestedQtyByProduct.keys());
  const productMap = new Map<string, ProductMiniRow>();
  const CHUNK = 80;
  for (let i = 0; i < uniqueProductIds.length; i += CHUNK) {
    const slice = uniqueProductIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const prodRes = await env.DB.prepare(
      `SELECT id, sku, name, stock, is_active, min_stock_alert FROM products WHERE id IN (${placeholders})`
    )
      .bind(...slice)
      .all<ProductMiniRow>();
    for (const p of prodRes.results ?? []) {
      productMap.set(p.id, p);
    }
  }

  for (const [productId, totalQty] of requestedQtyByProduct.entries()) {
    const prod = productMap.get(productId);
    if (!prod) {
      return jsonResponse(
        { error: `Produk dengan ID ${productId} tidak ditemukan.` },
        404
      );
    }
    const availableStock = Number(prod.stock ?? 0);
    if (availableStock < totalQty) {
      return jsonResponse(
        {
          error: `Stok produk "${prod.name || productId}" tidak mencukupi untuk diretur. Stok saat ini: ${availableStock}, kuantitas retur: ${totalQty}`,
        },
        409
      );
    }
  }

  // Validate optional supplier_id against suppliers table (fallback to null if custom/non-existent)
  let supplierId: string | null = null;
  if (typeof body.supplier_id === 'string' && body.supplier_id.trim()) {
    const candidateSupplierId = body.supplier_id.trim();
    const existingSupplier = await env.DB.prepare(
      'SELECT id FROM suppliers WHERE id = ? LIMIT 1'
    )
      .bind(candidateSupplierId)
      .first<{ id: string }>();
    if (existingSupplier) {
      supplierId = existingSupplier.id;
    }
  }

  const explicitReturnNumber =
    typeof body.return_number === 'string' ? body.return_number.trim() : '';
  const periodPrefix = resolveReturnPrefix(returnDateRaw);

  let currentReturnNumber = explicitReturnNumber;
  if (currentReturnNumber) {
    const duplicate = await env.DB.prepare(
      'SELECT id FROM purchase_returns WHERE return_number = ? LIMIT 1'
    )
      .bind(currentReturnNumber)
      .first<{ id: string }>();
    if (duplicate) {
      return jsonResponse(
        { error: `Nomor retur "${currentReturnNumber}" sudah digunakan.` },
        409
      );
    }
  } else {
    const generated = await generateNextReturnNumber(env.DB, periodPrefix);
    currentReturnNumber = generated.nextNumber;
  }

  const originalInvoiceNumber =
    typeof body.original_invoice_number === 'string' && body.original_invoice_number.trim()
      ? body.original_invoice_number.trim()
      : null;
  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
  const claimStatus =
    returnType === 'BARANG_RUSAK' ? 'HAPUS_BUKU' : 'MENUNGGU_PENGGANTIAN';
  const totalAmount = validatedItems.reduce((sum, item) => sum + item.subtotal, 0);
  const effectiveReturnDate = extractValidYmd(returnDateRaw) || getTodayJakartaIso();
  const nowIso = new Date().toISOString();
  const returnId = crypto.randomUUID();

  let criticalStockDelta = 0;
  for (const [productId, totalQty] of requestedQtyByProduct.entries()) {
    const prod = productMap.get(productId);
    if (!prod) continue;
    const prevStock = Number(prod.stock ?? 0);
    criticalStockDelta += computeCriticalStockDelta(
      {
        isActive: prod.is_active,
        stock: prevStock,
        minStockAlert: prod.min_stock_alert,
      },
      {
        isActive: prod.is_active,
        stock: prevStock - totalQty,
        minStockAlert: prod.min_stock_alert,
      }
    );
  }

  const itemIds = validatedItems.map(() => crypto.randomUUID());

  const buildAtomicBatchStatements = (returnNo: string): D1PreparedStatement[] => {
    const statements: D1PreparedStatement[] = [];

    // Atomic stock deduction per product (CASE ensures NOT NULL rollback if stock < qty concurrently)
    for (const [productId, totalQty] of requestedQtyByProduct.entries()) {
      statements.push(
        env.DB.prepare(
          `UPDATE products
           SET stock = CASE WHEN stock >= ? THEN stock - ? ELSE NULL END,
               updated_at = ?
           WHERE id = ?`
        ).bind(totalQty, totalQty, nowIso, productId)
      );
    }

    statements.push(
      env.DB.prepare(
        `INSERT INTO purchase_returns (
           id, return_number, return_date, supplier_id, supplier_name,
           original_invoice_number, return_type, claim_status, total_amount,
           replacement_received_at, notes, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`
      ).bind(
        returnId,
        returnNo,
        returnDateRaw,
        supplierId,
        supplierName,
        originalInvoiceNumber,
        returnType,
        claimStatus,
        totalAmount,
        notes,
        data.user!.id,
        nowIso,
        nowIso
      )
    );

    validatedItems.forEach((item, idx) => {
      const itemId = itemIds[idx];
      statements.push(
        env.DB.prepare(
          `INSERT INTO purchase_return_items (
             id, return_id, product_id, qty, cost_per_unit, subtotal, reason, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          itemId,
          returnId,
          item.product_id,
          item.qty,
          item.cost_per_unit,
          item.subtotal,
          item.reason,
          nowIso
        )
      );

      const movementNote = item.reason
        ? `Retur Pembelian (${returnNo}): ${item.reason}`
        : notes
          ? `Retur Pembelian (${returnNo}): ${notes}`
          : `Retur Pembelian (${returnNo})`;

      statements.push(
        env.DB.prepare(
          `INSERT INTO stock_movements (
             id, product_id, movement_type, qty_in, qty_out, unit_cost,
             reference_id, reference_no, supplier_invoice_number,
             transaction_date, notes, created_by, created_at
           ) VALUES (?, ?, 'return', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          item.product_id,
          item.qty,
          item.cost_per_unit,
          returnId,
          returnNo,
          originalInvoiceNumber,
          returnDateRaw,
          movementNote,
          data.user!.id,
          nowIso
        )
      );
    });

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveReturnDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    if (criticalStockDelta !== 0) {
      statements.push(buildCriticalStockDeltaUpdate(env.DB, criticalStockDelta, nowIso));
    }

    statements.push(bumpSyncVersionStmt(env.DB, 'products'));
    statements.push(bumpSyncVersionStmt(env.DB, 'purchase_returns'));

    return statements;
  };

  const maxAttempts = explicitReturnNumber ? 1 : 5;
  let executed = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const results = await env.DB.batch(buildAtomicBatchStatements(currentReturnNumber));
      const productCount = requestedQtyByProduct.size;
      for (let i = 0; i < productCount; i++) {
        if (Number(results[i]?.meta?.changes ?? 0) === 0) {
          return jsonResponse(
            { error: 'Produk tidak ditemukan saat memperbarui stok retur.' },
            404
          );
        }
      }
      executed = true;
      break;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('NOT NULL constraint failed: products.stock')) {
        return jsonResponse(
          { error: 'Stok produk tidak mencukupi untuk diretur (konflik transaksi bersamaan).' },
          409
        );
      }
      if (msg.includes('UNIQUE constraint failed: purchase_returns.return_number')) {
        if (!explicitReturnNumber && attempt < maxAttempts) {
          currentReturnNumber = incrementReturnCode(currentReturnNumber, periodPrefix);
          continue;
        }
        return jsonResponse(
          { error: `Nomor retur "${currentReturnNumber}" sudah digunakan.` },
          409
        );
      }
      throw err;
    }
  }

  if (!executed) {
    return jsonResponse({ error: 'Gagal menyimpan data retur pembelian.' }, 500);
  }

  const updatedProducts = await fetchSerializedProductsByIds(env.DB, uniqueProductIds);

  const createdItems: SerializedPurchaseReturnItem[] = validatedItems.map((item, idx) => {
    const prod = productMap.get(item.product_id);
    return {
      id: itemIds[idx],
      return_id: returnId,
      product_id: item.product_id,
      product_name: prod?.name,
      sku: prod?.sku,
      qty: item.qty,
      cost_per_unit: item.cost_per_unit,
      subtotal: item.subtotal,
      reason: item.reason ?? undefined,
      created_at: nowIso,
    };
  });

  const createdReturn: SerializedPurchaseReturn = {
    id: returnId,
    return_number: currentReturnNumber,
    return_date: returnDateRaw,
    supplier_id: supplierId ?? undefined,
    supplier_name: supplierName,
    original_invoice_number: originalInvoiceNumber ?? undefined,
    return_type: returnType,
    claim_status: claimStatus,
    total_amount: totalAmount,
    replacement_received_at: null,
    notes,
    created_by: data.user.id,
    created_at: nowIso,
    updated_at: nowIso,
    items: createdItems,
  };

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'purchase_returns',
    recordId: returnId,
    entityName: 'purchase_returns',
    entityId: returnId,
    action: 'CREATE_RETURN',
    newData: { return: createdReturn, items: createdItems },
    notes: `Pembuatan retur pembelian nomor ${currentReturnNumber}`,
  });

  return jsonResponse(
    {
      success: true,
      data: createdReturn,
      purchase_return: createdReturn,
      updated_products: updatedProducts,
    },
    201
  );
};
