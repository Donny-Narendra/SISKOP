import { jsonResponse } from '../../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../../lib/d1Helpers';
import { buildPosSaleMetricUpdate, getTodayWib } from '../../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../../lib/fiscalMonthlySummary';
import { bumpSyncVersion } from '../../../lib/syncVersion';
import type { AppPagesFunction } from '../../../lib/types';

const IN_CLAUSE_BATCH_SIZE = 80;
const D1_WRITE_BATCH_SIZE = 50;
const IMPORT_SALE_NOTES = 'Import Riwayat Penjualan Historis';

interface NormalizedSalesItem {
  sku: string;
  name: string;
  quantity: number;
  salePrice: number;
  buyPrice: number;
}

interface NormalizedSalesInvoice {
  notaNo: string;
  saleDate: string;
  items: NormalizedSalesItem[];
}

interface SkuProductDefaults {
  sku: string;
  name: string;
  buyPrice: number;
  sellPrice: number;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const [yearStr, monthStr, dayStr] = value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseOptionalNonNegativeRupiah(value: unknown): number | null {
  if (value === undefined || value === null || value === '') {
    return 0;
  }
  const parsed = toIntRupiah(value, -1);
  return parsed >= 0 ? parsed : null;
}

function normalizeIncomingInvoices(rawInvoices: unknown[]): NormalizedSalesInvoice[] {
  const seenNotas = new Set<string>();
  const normalized: NormalizedSalesInvoice[] = [];

  for (const rawInv of rawInvoices) {
    if (!rawInv || typeof rawInv !== 'object') continue;
    const invObj = rawInv as Record<string, unknown>;

    const notaNo = String(invObj.notaNo ?? '').trim();
    const saleDate = String(invObj.saleDate ?? '').trim();
    if (!notaNo || !isValidYmd(saleDate) || !Array.isArray(invObj.items)) {
      continue;
    }

    // Intra-batch deduplication: first occurrence wins so duplicate notaNo never collide
    if (seenNotas.has(notaNo)) {
      continue;
    }

    const items: NormalizedSalesItem[] = [];
    for (const rawItem of invObj.items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const itemObj = rawItem as Record<string, unknown>;

      const sku = String(itemObj.sku ?? '').trim();
      const name = String(itemObj.name ?? '').trim();
      if (!sku || !name) continue;

      const rawQty =
        typeof itemObj.quantity === 'number'
          ? itemObj.quantity
          : typeof itemObj.quantity === 'string' && itemObj.quantity.trim() !== ''
            ? Number(itemObj.quantity.trim())
            : Number.NaN;
      if (!Number.isFinite(rawQty) || !Number.isInteger(rawQty) || rawQty <= 0) {
        continue;
      }

      const salePrice = parseOptionalNonNegativeRupiah(itemObj.salePrice);
      const buyPrice = parseOptionalNonNegativeRupiah(itemObj.buyPrice);
      if (salePrice === null || buyPrice === null) {
        continue;
      }

      items.push({
        sku,
        name,
        quantity: rawQty,
        salePrice,
        buyPrice,
      });
    }

    if (items.length === 0) {
      continue;
    }

    seenNotas.add(notaNo);
    normalized.push({ notaNo, saleDate, items });
  }

  return normalized;
}

async function fetchExistingSaleNumbers(
  db: D1Database,
  notaNos: string[]
): Promise<Set<string>> {
  const existingSet = new Set<string>();
  for (let i = 0; i < notaNos.length; i += IN_CLAUSE_BATCH_SIZE) {
    const chunk = notaNos.slice(i, i + IN_CLAUSE_BATCH_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT sale_number FROM sales WHERE sale_number IN (${placeholders})`)
      .bind(...chunk)
      .all<{ sale_number: string | null }>();

    for (const row of res.results ?? []) {
      const saleNumber = String(row.sale_number ?? '').trim();
      if (saleNumber) {
        existingSet.add(saleNumber);
      }
    }
  }
  return existingSet;
}

async function fetchProductIdsBySku(
  db: D1Database,
  skus: string[]
): Promise<Map<string, string>> {
  const productIdBySku = new Map<string, string>();
  for (let i = 0; i < skus.length; i += IN_CLAUSE_BATCH_SIZE) {
    const chunk = skus.slice(i, i + IN_CLAUSE_BATCH_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT id, sku FROM products WHERE sku IN (${placeholders})`)
      .bind(...chunk)
      .all<{ id: string; sku: string }>();

    for (const row of res.results ?? []) {
      if (row.id && row.sku) {
        productIdBySku.set(String(row.sku).trim().toUpperCase(), String(row.id));
      }
    }
  }
  return productIdBySku;
}

async function resolveAndCreateMissingProducts(
  db: D1Database,
  invoices: NormalizedSalesInvoice[],
  nowIso: string
): Promise<{ productIdBySku: Map<string, string>; createdProducts: number }> {
  const skuDefaultsMap = new Map<string, SkuProductDefaults>();
  for (const inv of invoices) {
    for (const item of inv.items) {
      const upperSku = item.sku.toUpperCase();
      if (!skuDefaultsMap.has(upperSku)) {
        skuDefaultsMap.set(upperSku, {
          sku: item.sku,
          name: item.name,
          buyPrice: item.buyPrice,
          sellPrice: item.salePrice,
        });
      }
    }
  }

  const allSkus = Array.from(skuDefaultsMap.values()).map((entry) => entry.sku);
  const productIdBySku = await fetchProductIdsBySku(db, allSkus);

  const missingEntries = Array.from(skuDefaultsMap.entries())
    .filter(([upperSku]) => !productIdBySku.has(upperSku))
    .map(([, entry]) => entry);

  if (missingEntries.length === 0) {
    return { productIdBySku, createdProducts: 0 };
  }

  const missingProductStmts: D1PreparedStatement[] = missingEntries.map((entry) =>
    db
      .prepare(
        `INSERT INTO products (
           id, sku, name, category_id, unit, buy_price, sell_price,
           stock, min_stock_alert, is_active, created_at, updated_at
         ) VALUES (?, ?, ?, NULL, 'pcs', ?, ?, 0, 5, 1, ?, ?)
         ON CONFLICT(sku) DO NOTHING`
      )
      .bind(
        crypto.randomUUID(),
        entry.sku,
        entry.name,
        entry.buyPrice,
        entry.sellPrice,
        nowIso,
        nowIso
      )
  );

  const createResults = await executeChunkedBatch(
    db,
    missingProductStmts,
    D1_WRITE_BATCH_SIZE
  );

  let createdProducts = 0;
  let hasMetaChanges = false;
  for (const res of createResults) {
    if (typeof res.meta?.changes === 'number') {
      hasMetaChanges = true;
      createdProducts += res.meta.changes;
    }
  }
  if (!hasMetaChanges) {
    createdProducts = missingEntries.length;
  }

  // Re-select newly created SKUs so every product_id is definitively resolved from D1
  const resolvedMissing = await fetchProductIdsBySku(
    db,
    missingEntries.map((entry) => entry.sku)
  );
  for (const [upperSku, productId] of resolvedMissing.entries()) {
    productIdBySku.set(upperSku, productId);
  }

  return { productIdBySku, createdProducts };
}

/**
 * Idempotent chunked batch importer for historical retail sales.
 * Enforces anti-double-revenue via chunked `sale_number` pre-checks + `INSERT OR IGNORE`,
 * auto-creates missing SKUs at `stock = 0` (`ON CONFLICT(sku) DO NOTHING`),
 * writes zero `audit_logs` and zero `stock_movements`,
 * and updates `dashboard_metrics.today_pos_revenue` only for today's WIB date.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body || !Array.isArray(body.invoices)) {
    return jsonResponse(
      { error: 'Payload tidak valid: invoices harus berupa array.' },
      400
    );
  }

  if (body.invoices.length === 0) {
    return jsonResponse(
      {
        importedInvoices: 0,
        skippedExistingInvoices: 0,
        skippedInvoiceNumbers: [],
        importedItems: 0,
        createdProducts: 0,
        syncedCashFlowCount: 0,
      },
      200
    );
  }

  const syncToCashFlow = body.syncToCashFlow === true;
  const dedupedInvoices = normalizeIncomingInvoices(body.invoices);

  if (dedupedInvoices.length === 0) {
    return jsonResponse(
      { error: 'Tidak ada data nota penjualan yang valid untuk diimpor.' },
      400
    );
  }

  const existingSaleSet = await fetchExistingSaleNumbers(
    env.DB,
    dedupedInvoices.map((inv) => inv.notaNo)
  );

  const newInvoices: NormalizedSalesInvoice[] = [];
  const skippedInvoiceNumbers: string[] = [];

  for (const inv of dedupedInvoices) {
    if (existingSaleSet.has(inv.notaNo)) {
      skippedInvoiceNumbers.push(inv.notaNo);
    } else {
      newInvoices.push(inv);
    }
  }

  if (newInvoices.length === 0) {
    return jsonResponse(
      {
        importedInvoices: 0,
        skippedExistingInvoices: skippedInvoiceNumbers.length,
        skippedInvoiceNumbers,
        importedItems: 0,
        createdProducts: 0,
        syncedCashFlowCount: 0,
      },
      200
    );
  }

  const nowIso = new Date().toISOString();
  const todayWib = getTodayWib();
  const { productIdBySku, createdProducts } = await resolveAndCreateMissingProducts(
    env.DB,
    newInvoices,
    nowIso
  );

  const writeStmts: D1PreparedStatement[] = [];
  let importedItems = 0;
  let syncedCashFlowCount = 0;
  let todayRevenueAdded = 0;
  let minSaleDate: string | null = null;

  for (const inv of newInvoices) {
    minSaleDate = pickEarliestDate(minSaleDate, inv.saleDate);
    const saleId = crypto.randomUUID();
    const periodYear = Number(inv.saleDate.slice(0, 4));
    const periodMonth = Number(inv.saleDate.slice(5, 7));

    let totalAmount = 0;
    for (const item of inv.items) {
      totalAmount += item.quantity * item.salePrice;
    }

    writeStmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO sales (
           id, sale_number, member_id, cashier_id, shift_id,
           subtotal, discount, total_amount, paid_cash, paid_deposit, paid_credit,
           payment_scheme, sale_status, transaction_date, period_year, period_month,
           notes, created_at
         ) VALUES (?, ?, NULL, ?, NULL, ?, 0, ?, ?, 0, 0, 'cash', 'completed', ?, ?, ?, ?, ?)`
      ).bind(
        saleId,
        inv.notaNo,
        data.user.id,
        totalAmount,
        totalAmount,
        totalAmount,
        inv.saleDate,
        periodYear,
        periodMonth,
        IMPORT_SALE_NOTES,
        nowIso
      )
    );

    for (const item of inv.items) {
      const itemSubtotal = item.quantity * item.salePrice;
      const productId = productIdBySku.get(item.sku.toUpperCase()) ?? null;

      writeStmts.push(
        env.DB.prepare(
          `INSERT INTO sale_items (
             id, sale_id, product_id, product_name, qty, price, buy_price, subtotal, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          saleId,
          productId,
          item.name,
          item.quantity,
          item.salePrice,
          item.buyPrice,
          itemSubtotal,
          nowIso
        )
      );
      importedItems += 1;
    }

    if (syncToCashFlow && totalAmount > 0) {
      writeStmts.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'Penjualan POS', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          totalAmount,
          saleId,
          `Penjualan Historis POS (${inv.notaNo})`,
          inv.saleDate,
          data.user.id,
          nowIso
        )
      );
      syncedCashFlowCount += 1;
    }

    if (inv.saleDate === todayWib) {
      todayRevenueAdded += totalAmount;
    }
  }

  if (todayRevenueAdded > 0) {
    writeStmts.push(
      buildPosSaleMetricUpdate(env.DB, {
        saleTotal: todayRevenueAdded,
        txDateWib: todayWib,
        criticalStockDelta: 0,
        savingsBelanjaDelta: 0,
        todayWib,
        nowIso,
      })
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minSaleDate, nowIso);
  if (dirtyStmt) {
    writeStmts.push(dirtyStmt);
  }

  await executeChunkedBatch(env.DB, writeStmts, D1_WRITE_BATCH_SIZE);

  if (createdProducts > 0) {
    await bumpSyncVersion(env.DB, 'products');
  }

  return jsonResponse(
    {
      importedInvoices: newInvoices.length,
      skippedExistingInvoices: skippedInvoiceNumbers.length,
      skippedInvoiceNumbers,
      importedItems,
      createdProducts,
      syncedCashFlowCount,
    },
    200
  );
};
