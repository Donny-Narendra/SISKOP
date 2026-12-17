import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildCriticalStockDeltaUpdate,
  computeCriticalStockDelta,
} from '../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';
import {
  readProductsSyncVersion,
  serializeProduct,
  type ProductJoinedRow,
} from './index';

interface StockMovementRow {
  id: string;
  product_id: string;
  product_sku: string | null;
  product_name: string | null;
  product_unit: string | null;
  movement_type: string;
  qty_in: number;
  qty_out: number;
  unit_cost: number;
  reference_id: string | null;
  reference_no: string | null;
  supplier_invoice_number: string | null;
  transaction_date: string;
  notes: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}

interface PurchaseRow {
  id: string;
  invoice_number: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  purchase_date: string;
  total_amount: number;
  payment_status: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface PurchaseItemRow {
  id: string;
  purchase_id: string;
  product_id: string | null;
  product_sku: string | null;
  product_name: string | null;
  product_unit: string | null;
  qty: number;
  buy_price: number;
  subtotal: number;
  created_at: string;
}

interface ProductMiniRow {
  id: string;
  sku: string;
  name: string;
  unit: string;
  buy_price: number;
  stock: number;
  min_stock_alert?: number | null;
  is_active?: number | null;
}

const VALID_MOVEMENT_TYPES = new Set([
  'purchase',
  'sale',
  'return',
  'adjustment',
  'opname',
  'restock',
]);

function isValidYmd(value: unknown): value is string {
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

async function readPurchasesSyncVersion(db: D1Database): Promise<number | null> {
  try {
    const verRow = await db
      .prepare('SELECT version FROM sync_versions WHERE table_name = ? LIMIT 1')
      .bind('purchases')
      .first<{ version: number }>();
    const parsed = Number(verRow?.version);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function computeMaxUpdatedAt(
  rows: ReadonlyArray<{ updated_at?: string | null }>
): string | null {
  let maxTs: string | null = null;
  for (const row of rows) {
    const ts = typeof row?.updated_at === 'string' ? row.updated_at.trim() : '';
    if (ts && (!maxTs || ts > maxTs)) {
      maxTs = ts;
    }
  }
  return maxTs;
}

async function generateNextPurchaseInvoiceNumber(db: D1Database, dateYmd: string): Promise<string> {
  const [yyyy, mm] = dateYmd.split('-');
  const prefix = `PB${yyyy.slice(-2)}${mm}-`;
  const res = await db
    .prepare('SELECT invoice_number FROM purchases WHERE invoice_number LIKE ?')
    .bind(`${prefix}%`)
    .all<{ invoice_number: string | null }>();

  let maxSeq = 0;
  for (const row of res.results ?? []) {
    const clean = String(row.invoice_number || '').trim().toUpperCase();
    if (clean.startsWith(prefix)) {
      const tail = clean.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const num = Number.parseInt(tail, 10);
        if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
      }
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const productId = (url.searchParams.get('product_id') || '').trim();
  const movementType = (url.searchParams.get('movement_type') || '').trim().toLowerCase();
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();
  const supplierInvoice = (url.searchParams.get('supplier_invoice_number') || '').trim();
  const search = (url.searchParams.get('search') || '').trim();
  const sortOrder =
    (url.searchParams.get('sort') || 'desc').trim().toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  if (mode === 'purchases') {
    const updatedAfter = (url.searchParams.get('updated_after') || '').trim();
    const pWhere: string[] = [];
    const pBind: unknown[] = [];

    if (updatedAfter) {
      if (Number.isNaN(Date.parse(updatedAfter)) || /^\d+$/.test(updatedAfter)) {
        return jsonResponse(
          { error: 'Parameter updated_after harus berupa ISO timestamp yang valid.' },
          400
        );
      }
      pWhere.unshift('pu.updated_at > ?');
      pBind.unshift(updatedAfter);
    }

    if (startDate) {
      pWhere.push('pu.purchase_date >= ?');
      pBind.push(startDate);
    }
    if (endDate) {
      pWhere.push('pu.purchase_date <= ?');
      pBind.push(endDate);
    }
    if (supplierInvoice) {
      pWhere.push('LOWER(COALESCE(pu.invoice_number, \'\')) LIKE ?');
      pBind.push(`%${supplierInvoice.toLowerCase()}%`);
    }

    const whereSql = pWhere.length > 0 ? `WHERE ${pWhere.join(' AND ')}` : '';
    const purchasesOrderBy = updatedAfter
      ? 'pu.updated_at ASC, pu.id ASC'
      : 'pu.purchase_date DESC, pu.created_at DESC';

    const [purchasesRes, purchasesSyncVersion] = await Promise.all([
      env.DB.prepare(
        `SELECT
           pu.id, pu.invoice_number, pu.supplier_id, pu.supplier_name,
           pu.purchase_date, pu.total_amount, pu.payment_status,
           pu.notes, pu.created_by, pu.created_at, pu.updated_at
         FROM purchases pu
         ${whereSql}
         ORDER BY ${purchasesOrderBy}`
      )
        .bind(...pBind)
        .all<PurchaseRow>(),
      readPurchasesSyncVersion(env.DB),
    ]);

    const purchasesList = purchasesRes.results ?? [];
    const itemsByPurchaseId = new Map<string, PurchaseItemRow[]>();

    if (purchasesList.length > 0) {
      const purchaseIds = Array.from(new Set(purchasesList.map((p) => p.id)));
      const CHUNK = 80;
      for (let i = 0; i < purchaseIds.length; i += CHUNK) {
        const slice = purchaseIds.slice(i, i + CHUNK);
        const placeholders = slice.map(() => '?').join(', ');
        const itemsRes = await env.DB.prepare(
          `SELECT
             pi.id, pi.purchase_id, pi.product_id,
             p.sku AS product_sku, p.name AS product_name, p.unit AS product_unit,
             pi.qty, pi.buy_price, pi.subtotal, pi.created_at
           FROM purchase_items pi
           LEFT JOIN products p ON p.id = pi.product_id
           WHERE pi.purchase_id IN (${placeholders})
           ORDER BY pi.created_at ASC`
        )
          .bind(...slice)
          .all<PurchaseItemRow>();

        for (const item of itemsRes.results ?? []) {
          const arr = itemsByPurchaseId.get(item.purchase_id) || [];
          arr.push({
            ...item,
            qty: Number(item.qty ?? 0),
            buy_price: Number(item.buy_price ?? 0),
            subtotal: Number(item.subtotal ?? 0),
          });
          itemsByPurchaseId.set(item.purchase_id, arr);
        }
      }
    }

    const purchases = purchasesList.map((p) => ({
      ...p,
      total_amount: Number(p.total_amount ?? 0),
      items: itemsByPurchaseId.get(p.id) || [],
    }));

    if (updatedAfter) {
      const serverMaxUpdatedAt = computeMaxUpdatedAt(purchases) ?? updatedAfter;
      return jsonResponse(
        {
          items: purchases,
          delta: true,
          sync_version: purchasesSyncVersion,
          server_max_updated_at: serverMaxUpdatedAt,
        },
        200
      );
    }

    const serverMaxUpdatedAt = computeMaxUpdatedAt(purchases);
    return jsonResponse(
      {
        purchases,
        total: purchases.length,
        sync_version: purchasesSyncVersion,
        server_max_updated_at: serverMaxUpdatedAt,
      },
      200
    );
  }

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (productId && productId !== 'all') {
    whereClauses.push('sm.product_id = ?');
    bindings.push(productId);
  }

  if (movementType && movementType !== 'all') {
    whereClauses.push('LOWER(sm.movement_type) = ?');
    bindings.push(movementType);
  }

  if (startDate) {
    whereClauses.push('sm.transaction_date >= ?');
    bindings.push(startDate);
  }

  if (endDate) {
    whereClauses.push('sm.transaction_date <= ?');
    bindings.push(endDate);
  }

  if (supplierInvoice) {
    const pattern = `%${supplierInvoice.toLowerCase()}%`;
    whereClauses.push(
      `(LOWER(COALESCE(sm.supplier_invoice_number, '')) LIKE ? OR LOWER(COALESCE(sm.reference_no, '')) LIKE ?)`
    );
    bindings.push(pattern, pattern);
  }

  if (search) {
    const pattern = `%${search.toLowerCase()}%`;
    whereClauses.push(
      `(LOWER(COALESCE(sm.reference_no, '')) LIKE ?
        OR LOWER(COALESCE(sm.supplier_invoice_number, '')) LIKE ?
        OR LOWER(COALESCE(sm.notes, '')) LIKE ?
        OR LOWER(COALESCE(p.name, '')) LIKE ?
        OR LOWER(COALESCE(p.sku, '')) LIKE ?)`
    );
    bindings.push(pattern, pattern, pattern, pattern, pattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const [movRes, initialRow] = await Promise.all([
    env.DB.prepare(
      `SELECT
         sm.id,
         sm.product_id,
         p.sku AS product_sku,
         p.name AS product_name,
         p.unit AS product_unit,
         sm.movement_type,
         sm.qty_in,
         sm.qty_out,
         sm.unit_cost,
         sm.reference_id,
         sm.reference_no,
         sm.supplier_invoice_number,
         sm.transaction_date,
         sm.notes,
         sm.created_by,
         u.full_name AS created_by_name,
         sm.created_at
       FROM stock_movements sm
       LEFT JOIN products p ON p.id = sm.product_id
       LEFT JOIN users u ON u.id = sm.created_by
       ${whereSql}
       ORDER BY sm.transaction_date ${sortOrder}, sm.created_at ${sortOrder}`
    )
      .bind(...bindings)
      .all<StockMovementRow>(),
    productId && productId !== 'all' && startDate
      ? env.DB.prepare(
          `SELECT COALESCE(SUM(qty_in - qty_out), 0) AS initial_balance
           FROM stock_movements
           WHERE product_id = ? AND transaction_date < ?`
        )
          .bind(productId, startDate)
          .first<{ initial_balance: number }>()
      : Promise.resolve(null),
  ]);

  const movements = (movRes.results ?? []).map((row) => ({
    ...row,
    qty_in: Number(row.qty_in ?? 0),
    qty_out: Number(row.qty_out ?? 0),
    unit_cost: Number(row.unit_cost ?? 0),
  }));

  return jsonResponse(
    {
      movements,
      total: movements.length,
      initial_balance: initialRow ? Number(initialRow.initial_balance ?? 0) : 0,
    },
    200
  );
};

interface RestockLineInput {
  product_id: string;
  qty: number;
  unit_cost: number;
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawMovementType =
    typeof body.movement_type === 'string'
      ? body.movement_type.trim().toLowerCase()
      : 'restock';

  if (!VALID_MOVEMENT_TYPES.has(rawMovementType) || rawMovementType === 'sale') {
    return jsonResponse(
      {
        error:
          'movement_type harus bernilai restock, purchase, adjustment, opname, atau return.',
      },
      400
    );
  }

  // Permission guard per action
  if (rawMovementType === 'opname') {
    if (data.user.role !== 'admin' && !data.user.can_access_opname) {
      return jsonResponse(
        { error: 'Forbidden: Anda tidak memiliki akses untuk mencatat stock opname.' },
        403
      );
    }
  } else {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;
  }

  const txDate = isValidYmd(body.transaction_date ?? body.purchase_date)
    ? String(body.transaction_date ?? body.purchase_date).trim()
    : getTodayJakartaIso();
  const nowIso = new Date().toISOString();
  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  // ============================================================================
  // CASE 1: RESTOCK / PURCHASE
  // ============================================================================
  if (rawMovementType === 'restock' || rawMovementType === 'purchase') {
    const rawItems = Array.isArray(body.items)
      ? (body.items as unknown[])
      : [
          {
            product_id: body.product_id ?? body.produkId,
            qty: body.qty ?? body.qty_in,
            unit_cost: body.unit_cost ?? body.buy_price ?? body.hargaBeli,
          },
        ];

    const lines: RestockLineInput[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const pid = String(obj.product_id ?? obj.produkId ?? obj.id ?? '').trim();
      const qty = toIntRupiah(obj.qty ?? obj.qty_in, 0);
      const unitCost = toIntRupiah(
        obj.unit_cost ?? obj.buy_price ?? obj.hargaBeli ?? obj.unitPrice,
        -1
      );
      if (!pid || qty <= 0) {
        return jsonResponse(
          { error: 'Setiap item restock wajib memiliki product_id dan qty > 0.' },
          400
        );
      }
      if (unitCost < 0) {
        return jsonResponse({ error: 'unit_cost / buy_price tidak boleh negatif.' }, 400);
      }
      lines.push({ product_id: pid, qty, unit_cost: unitCost });
    }

    if (lines.length === 0) {
      return jsonResponse({ error: 'Minimal 1 item restock wajib disertakan.' }, 400);
    }

    // Lookup and verify all products exist
    const uniqueProductIds = Array.from(new Set(lines.map((l) => l.product_id)));
    const productMap = new Map<string, ProductMiniRow>();
    const CHUNK = 80;
    for (let i = 0; i < uniqueProductIds.length; i += CHUNK) {
      const slice = uniqueProductIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const prodRes = await env.DB.prepare(
        `SELECT id, sku, name, unit, buy_price, stock, min_stock_alert, is_active FROM products WHERE id IN (${placeholders})`
      )
        .bind(...slice)
        .all<ProductMiniRow>();
      for (const p of prodRes.results ?? []) {
        productMap.set(p.id, p);
      }
    }

    for (const line of lines) {
      if (!productMap.has(line.product_id)) {
        return jsonResponse(
          { error: `Produk dengan ID ${line.product_id} tidak ditemukan.` },
          404
        );
      }
    }

    const rawInvoiceNo = String(
      body.supplier_invoice_number ?? body.invoice_number ?? body.reference_no ?? ''
    ).trim();
    const shouldCreatePurchase =
      body.create_purchase === true ||
      rawMovementType === 'purchase' ||
      Array.isArray(body.items) ||
      Boolean(rawInvoiceNo);

    const invoiceNo =
      rawInvoiceNo ||
      (shouldCreatePurchase
        ? await generateNextPurchaseInvoiceNumber(env.DB, txDate)
        : `RST-${txDate.replace(/-/g, '')}-${Date.now().toString().slice(-4)}`);

    const supplierId =
      typeof body.supplier_id === 'string' && body.supplier_id.trim()
        ? body.supplier_id.trim()
        : null;
    const supplierName =
      typeof body.supplier_name === 'string' && body.supplier_name.trim()
        ? body.supplier_name.trim()
        : null;

    const rawPaymentStatus =
      typeof body.payment_status === 'string'
        ? body.payment_status.trim().toLowerCase()
        : 'paid';
    const paymentStatus: 'paid' | 'unpaid' | 'partial' =
      rawPaymentStatus === 'unpaid' || rawPaymentStatus === 'partial'
        ? rawPaymentStatus
        : 'paid';

    const totalCost = lines.reduce((sum, l) => {
      const prod = productMap.get(l.product_id)!;
      const effectiveCost = l.unit_cost > 0 ? l.unit_cost : Number(prod.buy_price ?? 0);
      return sum + l.qty * effectiveCost;
    }, 0);

    const purchaseId = shouldCreatePurchase ? crypto.randomUUID() : null;
    const statements: D1PreparedStatement[] = [];
    const createdMovements: Array<Record<string, unknown>> = [];
    const createdPurchaseItems: PurchaseItemRow[] = [];

    if (shouldCreatePurchase && purchaseId) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO purchases (
             id, invoice_number, supplier_id, supplier_name, purchase_date,
             total_amount, payment_status, notes, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          purchaseId,
          invoiceNo,
          supplierId,
          supplierName,
          txDate,
          totalCost,
          paymentStatus,
          notes,
          data.user.id,
          nowIso,
          nowIso
        )
      );
    }

    const runningStockByProduct = new Map<string, number>();
    let totalCriticalStockDelta = 0;

    for (const line of lines) {
      const prod = productMap.get(line.product_id)!;
      const prevStock = runningStockByProduct.has(line.product_id)
        ? runningStockByProduct.get(line.product_id)!
        : Number(prod.stock ?? 0);
      const nextStock = prevStock + line.qty;
      runningStockByProduct.set(line.product_id, nextStock);
      totalCriticalStockDelta += computeCriticalStockDelta(
        { isActive: prod.is_active, stock: prevStock, minStockAlert: prod.min_stock_alert },
        { isActive: prod.is_active, stock: nextStock, minStockAlert: prod.min_stock_alert }
      );
      const effectiveCost = line.unit_cost > 0 ? line.unit_cost : Number(prod.buy_price ?? 0);
      const lineSubtotal = line.qty * effectiveCost;

      statements.push(
        env.DB.prepare(
          `UPDATE products
           SET stock = stock + ?,
               buy_price = CASE WHEN ? > 0 THEN ? ELSE buy_price END,
               updated_at = ?
           WHERE id = ?`
        ).bind(line.qty, line.unit_cost, line.unit_cost, nowIso, line.product_id)
      );

      if (shouldCreatePurchase && purchaseId) {
        const purchaseItemId = crypto.randomUUID();
        statements.push(
          env.DB.prepare(
            `INSERT INTO purchase_items (
               id, purchase_id, product_id, qty, buy_price, subtotal, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            purchaseItemId,
            purchaseId,
            line.product_id,
            line.qty,
            effectiveCost,
            lineSubtotal,
            nowIso
          )
        );
        createdPurchaseItems.push({
          id: purchaseItemId,
          purchase_id: purchaseId,
          product_id: line.product_id,
          product_sku: prod.sku,
          product_name: prod.name,
          product_unit: prod.unit ?? null,
          qty: line.qty,
          buy_price: effectiveCost,
          subtotal: lineSubtotal,
          created_at: nowIso,
        });
      }

      const movId = crypto.randomUUID();
      const movNotes =
        notes ||
        `Restock ${rawMovementType === 'purchase' ? 'Pembelian' : 'Stok'} (${invoiceNo})`;

      statements.push(
        env.DB.prepare(
          `INSERT INTO stock_movements (
             id, product_id, movement_type, qty_in, qty_out, unit_cost,
             reference_id, reference_no, supplier_invoice_number,
             transaction_date, notes, created_by, created_at
           ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          movId,
          line.product_id,
          rawMovementType,
          line.qty,
          effectiveCost,
          purchaseId ?? movId,
          invoiceNo,
          rawInvoiceNo || invoiceNo,
          txDate,
          movNotes,
          data.user.id,
          nowIso
        )
      );

      createdMovements.push({
        id: movId,
        product_id: line.product_id,
        product_sku: prod.sku,
        product_name: prod.name,
        movement_type: rawMovementType,
        qty_in: line.qty,
        qty_out: 0,
        unit_cost: effectiveCost,
        reference_id: purchaseId ?? movId,
        reference_no: invoiceNo,
        supplier_invoice_number: rawInvoiceNo || invoiceNo,
        transaction_date: txDate,
        notes: movNotes,
      });
    }

    const shouldRecordCashFlow =
      totalCost > 0 &&
      (body.record_cash_flow === true ||
        (body.record_cash_flow !== false && paymentStatus === 'paid'));

    let cashFlowId: string | null = null;
    if (shouldRecordCashFlow) {
      cashFlowId = crypto.randomUUID();
      const cfDesc = `Pembelian Stok (${invoiceNo})${
        supplierName ? ` — ${supplierName}` : ''
      } (Rp ${totalCost.toLocaleString('id-ID')})`;

      statements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'out', ?, 'Pembelian Stok', ?, ?, ?, ?, ?)`
        ).bind(
          cashFlowId,
          totalCost,
          purchaseId ?? (createdMovements[0]?.id as string),
          cfDesc,
          txDate,
          data.user.id,
          nowIso
        )
      );
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    if (totalCriticalStockDelta !== 0) {
      statements.push(buildCriticalStockDeltaUpdate(env.DB, totalCriticalStockDelta, nowIso));
    }

    await executeChunkedBatch(env.DB, statements);

    const fetchUpdatedProducts = async () => {
      const updatedProducts: Array<ReturnType<typeof serializeProduct>> = [];
      for (let i = 0; i < uniqueProductIds.length; i += CHUNK) {
        const slice = uniqueProductIds.slice(i, i + CHUNK);
        const placeholders = slice.map(() => '?').join(', ');
        const prodRes = await env.DB.prepare(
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
    };

    const createdPurchase =
      shouldCreatePurchase && purchaseId
        ? {
            id: purchaseId,
            invoice_number: invoiceNo,
            supplier_id: supplierId,
            supplier_name: supplierName,
            purchase_date: txDate,
            total_amount: totalCost,
            payment_status: paymentStatus,
            notes,
            created_by: data.user.id,
            created_at: nowIso,
            updated_at: nowIso,
            items: createdPurchaseItems,
          }
        : null;

    const [updatedProducts, syncVersion, purchasesSyncVersion] = await Promise.all([
      fetchUpdatedProducts(),
      readProductsSyncVersion(env.DB),
      readPurchasesSyncVersion(env.DB),
    ]);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: shouldCreatePurchase ? 'purchases' : 'stock_movements',
      recordId: purchaseId ?? String(createdMovements[0]?.id || ''),
      action: rawMovementType.toUpperCase(),
      newData: {
        invoice_number: invoiceNo,
        total_cost: totalCost,
        payment_status: paymentStatus,
        cash_flow_id: cashFlowId,
        items: lines,
      },
      notes: `${rawMovementType === 'purchase' ? 'Pembelian' : 'Restock'} ${lines.length} produk (${invoiceNo})`,
    });

    return jsonResponse(
      {
        success: true,
        purchase_id: purchaseId,
        invoice_number: invoiceNo,
        total_cost: totalCost,
        cash_flow_id: cashFlowId,
        movements: createdMovements,
        products: updatedProducts,
        updated_products: updatedProducts,
        purchase: createdPurchase,
        sync_version: syncVersion,
        purchases_sync_version: purchasesSyncVersion,
      },
      201
    );
  }

  // ============================================================================
  // CASE 2: OPNAME / ADJUSTMENT / RETURN
  // ============================================================================
  const productId = String(body.product_id ?? body.produkId ?? '').trim();
  if (!productId) {
    return jsonResponse({ error: 'product_id wajib diisi.' }, 400);
  }

  const product = await env.DB.prepare(
    'SELECT id, sku, name, unit, buy_price, stock, min_stock_alert, is_active FROM products WHERE id = ? LIMIT 1'
  )
    .bind(productId)
    .first<ProductMiniRow>();

  if (!product) {
    return jsonResponse({ error: 'Produk tidak ditemukan.' }, 404);
  }

  const currentStock = Number(product.stock ?? 0);
  let qtyIn = 0;
  let qtyOut = 0;

  if (body.actual_stock !== undefined && body.actual_stock !== null && body.actual_stock !== '') {
    const actualStock = toIntRupiah(body.actual_stock, -1);
    if (actualStock < 0) {
      return jsonResponse({ error: 'actual_stock tidak boleh negatif.' }, 400);
    }
    const delta = actualStock - currentStock;
    qtyIn = delta > 0 ? delta : 0;
    qtyOut = delta < 0 ? Math.abs(delta) : 0;
  } else if (body.qty_delta !== undefined && body.qty_delta !== null && body.qty_delta !== '') {
    const delta = toIntRupiah(body.qty_delta, 0);
    qtyIn = delta > 0 ? delta : 0;
    qtyOut = delta < 0 ? Math.abs(delta) : 0;
  } else if (rawMovementType === 'return') {
    qtyOut = Math.max(0, toIntRupiah(body.qty ?? body.qty_out, 0));
    qtyIn = 0;
  } else {
    qtyIn = Math.max(0, toIntRupiah(body.qty_in, 0));
    qtyOut = Math.max(0, toIntRupiah(body.qty_out, 0));
  }

  if (rawMovementType !== 'opname' && qtyIn === 0 && qtyOut === 0) {
    return jsonResponse(
      { error: 'Perubahan kuantitas stok (qty_in, qty_out, qty_delta, atau actual_stock) harus bukan nol.' },
      400
    );
  }

  if (qtyOut > currentStock) {
    return jsonResponse(
      {
        error: `Stok produk "${product.name}" tidak mencukupi. Stok tersedia: ${currentStock}, diminta keluar: ${qtyOut}.`,
      },
      409
    );
  }

  const unitCost = Math.max(
    0,
    toIntRupiah(body.unit_cost ?? product.buy_price, Number(product.buy_price ?? 0))
  );
  const movId = crypto.randomUUID();
  const refNo =
    typeof body.reference_no === 'string' && body.reference_no.trim()
      ? body.reference_no.trim()
      : `${rawMovementType.toUpperCase()}-${txDate.replace(/-/g, '')}-${Date.now().toString().slice(-4)}`;
  const supplierInvoice =
    typeof body.supplier_invoice_number === 'string' && body.supplier_invoice_number.trim()
      ? body.supplier_invoice_number.trim()
      : null;

  const stockUpdateStmt =
    qtyOut > 0
      ? env.DB.prepare(
          `UPDATE products
           SET stock = CASE WHEN stock >= ? THEN stock + ? - ? ELSE NULL END,
               updated_at = ?
           WHERE id = ?`
        ).bind(qtyOut, qtyIn, qtyOut, nowIso, productId)
      : env.DB.prepare(
          `UPDATE products
           SET stock = stock + ?,
               updated_at = ?
           WHERE id = ?`
        ).bind(qtyIn, nowIso, productId);

  const insertMovStmt = env.DB.prepare(
    `INSERT INTO stock_movements (
       id, product_id, movement_type, qty_in, qty_out, unit_cost,
       reference_id, reference_no, supplier_invoice_number,
       transaction_date, notes, created_by, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    movId,
    productId,
    rawMovementType,
    qtyIn,
    qtyOut,
    unitCost,
    movId,
    refNo,
    supplierInvoice,
    txDate,
    notes || `${rawMovementType.toUpperCase()} (${refNo})`,
    data.user.id,
    nowIso
  );

  const case2Statements: D1PreparedStatement[] = [stockUpdateStmt, insertMovStmt];
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso);
  if (dirtyStmt) {
    case2Statements.push(dirtyStmt);
  }
  const case2CriticalDelta = computeCriticalStockDelta(
    { isActive: product.is_active, stock: currentStock, minStockAlert: product.min_stock_alert },
    {
      isActive: product.is_active,
      stock: currentStock + qtyIn - qtyOut,
      minStockAlert: product.min_stock_alert,
    }
  );
  if (case2CriticalDelta !== 0) {
    case2Statements.push(buildCriticalStockDeltaUpdate(env.DB, case2CriticalDelta, nowIso));
  }

  try {
    const batchResults = await env.DB.batch(case2Statements);
    if (Number(batchResults[0]?.meta?.changes ?? 0) === 0) {
      return jsonResponse({ error: 'Produk tidak ditemukan saat memperbarui stok.' }, 404);
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('NOT NULL constraint failed: products.stock')) {
      return jsonResponse(
        { error: `Stok produk "${product.name}" tidak mencukupi (konflik transaksi bersamaan).` },
        409
      );
    }
    throw err;
  }

  const [updatedRow, syncVersion] = await Promise.all([
    env.DB.prepare(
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
       WHERE p.id = ?
       LIMIT 1`
    )
      .bind(productId)
      .first<ProductJoinedRow>(),
    readProductsSyncVersion(env.DB),
  ]);
  const serializedProduct = updatedRow ? serializeProduct(updatedRow) : null;

  const newStock = currentStock + qtyIn - qtyOut;

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'stock_movements',
    recordId: movId,
    action: rawMovementType.toUpperCase(),
    oldData: { stock: currentStock },
    newData: { stock: newStock, qty_in: qtyIn, qty_out: qtyOut, reference_no: refNo },
    notes: `${rawMovementType.toUpperCase()} ${product.sku} (${product.name}): ${currentStock} -> ${newStock}`,
  });

  return jsonResponse(
    {
      success: true,
      movement: {
        id: movId,
        product_id: productId,
        product_sku: product.sku,
        product_name: product.name,
        movement_type: rawMovementType,
        qty_in: qtyIn,
        qty_out: qtyOut,
        unit_cost: unitCost,
        reference_no: refNo,
        supplier_invoice_number: supplierInvoice,
        transaction_date: txDate,
        notes: notes || `${rawMovementType.toUpperCase()} (${refNo})`,
      },
      previous_stock: currentStock,
      new_stock: newStock,
      product: serializedProduct,
      sync_version: syncVersion,
    },
    201
  );
};
