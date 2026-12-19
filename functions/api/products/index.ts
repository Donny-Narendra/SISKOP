import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildCriticalStockDeltaUpdate,
  isProductCritical,
  safeRecalculateDashboardMetrics,
} from '../../lib/dashboardMetrics';
import { bumpSyncVersion, bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

export interface ProductJoinedRow {
  id: string;
  sku: string;
  name: string;
  category_id: string | null;
  category_name: string | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export function serializeProduct(row: ProductJoinedRow) {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    category_id: row.category_id ?? null,
    category_name: row.category_name ?? null,
    product_categories: row.category_id
      ? { id: row.category_id, name: row.category_name ?? null }
      : null,
    unit: row.unit || 'pcs',
    buy_price: Number(row.buy_price ?? 0),
    sell_price: Number(row.sell_price ?? 0),
    stock: Number(row.stock ?? 0),
    min_stock_alert: Number(row.min_stock_alert ?? 5),
    is_active: Number(row.is_active) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function readProductsSyncVersion(db: D1Database): Promise<number | null> {
  try {
    const verRow = await db
      .prepare('SELECT version FROM sync_versions WHERE table_name = ? LIMIT 1')
      .bind('products')
      .first<{ version: number }>();
    const parsed = Number(verRow?.version);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function computeMaxProductUpdatedAt(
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

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const search = (url.searchParams.get('search') || '').trim();
  const categoryId = (url.searchParams.get('category_id') || '').trim();
  const activeOnly = (url.searchParams.get('active_only') || '').trim().toLowerCase();
  const inStock = (url.searchParams.get('in_stock') || '').trim().toLowerCase();
  const lowStock = (url.searchParams.get('low_stock') || '').trim().toLowerCase();
  const missingBuyPrice = (url.searchParams.get('missing_buy_price') || '').trim().toLowerCase();
  const needCostCheck = (url.searchParams.get('need_cost_check') || '').trim().toLowerCase();
  const filterMissingBuyPrice =
    missingBuyPrice === 'true' ||
    missingBuyPrice === '1' ||
    needCostCheck === 'true' ||
    needCostCheck === '1';
  const limitParam = Number(url.searchParams.get('limit') || 0);
  const pageParam = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
  const offsetParam = url.searchParams.has('offset')
    ? Math.max(0, Number(url.searchParams.get('offset') || 0) || 0)
    : null;
  const sortByRaw = (url.searchParams.get('sort_by') || '').trim().toLowerCase();
  const sortDirRaw = (url.searchParams.get('sort_dir') || 'asc').trim().toLowerCase();
  const sortDir = sortDirRaw === 'desc' ? 'DESC' : 'ASC';

  const sortColumnMap: Record<string, string> = {
    name: 'p.name',
    sku: 'p.sku',
    buy_price: 'p.buy_price',
    sell_price: 'p.sell_price',
    stock: 'p.stock',
  };
  const orderBySql = sortColumnMap[sortByRaw]
    ? `${sortColumnMap[sortByRaw]} ${sortDir}, p.created_at ASC`
    : 'p.name ASC, p.created_at ASC';

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (search) {
    const pattern = `%${search.toLowerCase()}%`;
    whereClauses.push('(LOWER(p.sku) LIKE ? OR LOWER(p.name) LIKE ?)');
    bindings.push(pattern, pattern);
  }

  if (categoryId && categoryId !== 'all') {
    whereClauses.push('p.category_id = ?');
    bindings.push(categoryId);
  }

  if (activeOnly === 'true' || activeOnly === '1') {
    whereClauses.push('p.is_active = 1');
  }

  if (inStock === 'true' || inStock === '1') {
    whereClauses.push('p.stock > 0');
  }

  if (lowStock === 'true' || lowStock === '1') {
    whereClauses.push('p.stock <= p.min_stock_alert');
  }

  if (filterMissingBuyPrice) {
    whereClauses.push('COALESCE(p.buy_price, 0) <= 0');
  }

  const updatedAfter = (url.searchParams.get('updated_after') || '').trim();
  const hasPagination = Number.isFinite(limitParam) && limitParam > 0;

  if (!hasPagination && updatedAfter) {
    if (Number.isNaN(Date.parse(updatedAfter)) || /^\d+$/.test(updatedAfter)) {
      return jsonResponse(
        { error: 'Parameter updated_after harus berupa ISO timestamp yang valid.' },
        400
      );
    }
    whereClauses.unshift('p.updated_at > ?');
    bindings.unshift(updatedAfter);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const limit = hasPagination ? Math.min(500, Math.max(1, Math.floor(limitParam))) : 0;
  const offset = hasPagination
    ? offsetParam !== null
      ? offsetParam
      : (pageParam - 1) * limit
    : 0;

  if (hasPagination) {
    const [countRow, lowStockRow, missingBuyPriceRow, res] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM products p ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      env.DB.prepare('SELECT COUNT(*) AS low_stock_count FROM products WHERE stock <= min_stock_alert')
        .first<{ low_stock_count: number }>(),
      env.DB.prepare(
        'SELECT COUNT(*) AS count FROM products WHERE is_active = 1 AND COALESCE(buy_price, 0) <= 0'
      ).first<{ count: number }>(),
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
         ${whereSql}
         ORDER BY ${orderBySql}
         LIMIT ? OFFSET ?`
      )
        .bind(...bindings, limit, offset)
        .all<ProductJoinedRow>(),
    ]);

    const products = (res.results ?? []).map(serializeProduct);
    return jsonResponse(
      {
        products,
        total: Number(countRow?.total ?? products.length),
        low_stock_count: Number(lowStockRow?.low_stock_count ?? 0),
        missing_buy_price_count: Number(missingBuyPriceRow?.count ?? 0),
        page: pageParam,
        limit,
      },
      200
    );
  }

  if (updatedAfter) {
    const [res, syncVersion] = await Promise.all([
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
         ${whereSql}
         ORDER BY p.updated_at ASC, p.id ASC`
      )
        .bind(...bindings)
        .all<ProductJoinedRow>(),
      readProductsSyncVersion(env.DB),
    ]);

    const items = (res.results ?? []).map(serializeProduct);
    const serverMaxUpdatedAt = computeMaxProductUpdatedAt(items) ?? updatedAfter;
    return jsonResponse(
      {
        items,
        delta: true,
        sync_version: syncVersion,
        server_max_updated_at: serverMaxUpdatedAt,
      },
      200
    );
  }

  const [res, syncVersion] = await Promise.all([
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
       ${whereSql}
       ORDER BY ${orderBySql}`
    )
      .bind(...bindings)
      .all<ProductJoinedRow>(),
    readProductsSyncVersion(env.DB),
  ]);

  const products = (res.results ?? []).map(serializeProduct);
  const serverMaxUpdatedAt = computeMaxProductUpdatedAt(products);
  return jsonResponse(
    {
      products,
      total: products.length,
      sync_version: syncVersion,
      server_max_updated_at: serverMaxUpdatedAt,
    },
    200
  );
};

interface NormalizedProductInput {
  sku: string;
  name: string;
  category_id?: string | null;
  category_name?: string | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function generateDeterministicAutoSkuBase(productName: string): string {
  const normalizedName = productName.trim().replace(/\s+/g, ' ').toUpperCase();
  const slug = normalizedName.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'ITEM';
  const hash4 = fnv1a32(normalizedName).toString(16).toUpperCase().padStart(8, '0').slice(0, 4);
  return `AUTO-${slug}-${hash4}`;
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

  const nowIso = new Date().toISOString();

  // Optional bulk utilities for ManajemenProduk inventory tools (Admin only)
  if (!Array.isArray(body.products) && typeof body.action === 'string') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;
    const action = body.action.trim().toLowerCase();

    if (action === 'bulk_set_stock') {
      const targetStock = toIntRupiah(body.target_stock ?? body.stock, -1);
      if (targetStock < 0) {
        return jsonResponse({ error: 'target_stock harus bernilai >= 0.' }, 400);
      }

      const res = await env.DB.prepare(
        'UPDATE products SET stock = ?, updated_at = ? WHERE COALESCE(stock, 0) != ?'
      )
        .bind(targetStock, nowIso, targetStock)
        .run();

      const updatedCount = Number(res.meta?.changes ?? 0);
      if (updatedCount > 0) {
        await bumpSyncVersion(env.DB, 'products');
        await safeRecalculateDashboardMetrics(env.DB);
      }

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'products',
        recordId: 'BULK_STOCK',
        action: 'BULK_SET_STOCK',
        newData: { target_stock: targetStock, updated_count: updatedCount },
        notes: `Set stok massal seluruh produk menjadi ${targetStock}`,
      });

      return jsonResponse({ success: true, target_stock: targetStock, updatedCount }, 200);
    }

    if (action === 'delete_all') {
      const fkCheck = await env.DB.prepare(
        `SELECT
           (SELECT COUNT(*) FROM purchase_items) AS purchase_item_count,
           (SELECT COUNT(*) FROM purchase_return_items) AS return_item_count`
      ).first<{ purchase_item_count: number; return_item_count: number }>();

      if (
        Number(fkCheck?.purchase_item_count ?? 0) > 0 ||
        Number(fkCheck?.return_item_count ?? 0) > 0
      ) {
        return jsonResponse(
          {
            error:
              'Sebagian produk tidak dapat dihapus karena sudah memiliki riwayat transaksi pembelian/retur. Gunakan opsi Reset Stok ke 0.',
          },
          409
        );
      }

      const batchResults = await env.DB.batch([
        env.DB.prepare('DELETE FROM products'),
        env.DB.prepare(
          "UPDATE dashboard_metrics SET critical_stock_count = 0, updated_at = ? WHERE id = 'default'"
        ).bind(nowIso),
      ]);
      const deletedCount = Number(batchResults[0]?.meta?.changes ?? 0);
      if (deletedCount > 0) {
        await bumpSyncVersion(env.DB, 'products');
      }

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'products',
        recordId: 'DELETE_ALL',
        action: 'DELETE_ALL',
        oldData: { deleted_count: deletedCount },
        notes: `Hapus seluruh ${deletedCount} produk dari katalog`,
      });

      return jsonResponse({ success: true, deletedCount }, 200);
    }
  }

  // Batch upsert mode (Excel catalog import) — Admin only, Direct-to-products only (zero audit_logs & zero stock_movements)
  if (Array.isArray(body.products)) {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;
    const rawList = body.products as unknown[];
    const uniqueMap = new Map<string, NormalizedProductInput>();
    let duplicateMergedCount = 0;

    for (const raw of rawList) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as Record<string, unknown>;
      const sku = String(item.sku ?? '').trim();
      const name = String(item.name ?? item.nama_produk ?? '').trim();
      if (!sku || !name) continue;

      const key = sku.toLowerCase();
      if (uniqueMap.has(key)) {
        duplicateMergedCount += 1;
      }

      const unit = String(item.unit ?? item.satuan ?? 'pcs').trim() || 'pcs';
      const buy_price = Math.max(0, toIntRupiah(item.buy_price ?? item.harga_beli, 0));
      const sell_price = Math.max(0, toIntRupiah(item.sell_price ?? item.harga_jual, 0));
      const stock = Math.max(0, toIntRupiah(item.stock ?? item.stok_awal, 0));
      const min_stock_alert = Math.max(
        0,
        toIntRupiah(item.min_stock_alert ?? item.min_stok_alert, 5)
      );
      const is_active =
        item.is_active === false || item.is_active === 0 ? 0 : 1;

      const hasCategoryIdField =
        item.category_id !== undefined &&
        item.category_id !== null &&
        String(item.category_id).trim() !== '';

      const rawCategoryName = String(
        item.kategori ?? item.category ?? item.category_name ?? ''
      ).trim();

      const normalized: NormalizedProductInput = {
        sku,
        name,
        unit,
        buy_price,
        sell_price,
        stock,
        min_stock_alert,
        is_active,
      };
      if (hasCategoryIdField) {
        normalized.category_id = String(item.category_id).trim();
      } else if (rawCategoryName) {
        normalized.category_name = rawCategoryName;
      }

      uniqueMap.set(key, normalized);
    }

    const items = Array.from(uniqueMap.values());
    if (items.length === 0) {
      return jsonResponse({ error: 'Tidak ada produk valid untuk diimpor.' }, 400);
    }

    // Anti-N+1 category resolution: 1 SELECT + 1 batched INSERT only for missing unique categories
    const neededCategoryNames = new Map<string, string>();
    for (const item of items) {
      if (!item.category_id && item.category_name) {
        const lowerKey = item.category_name.toLowerCase();
        if (!neededCategoryNames.has(lowerKey)) {
          neededCategoryNames.set(lowerKey, item.category_name);
        }
      }
    }

    if (neededCategoryNames.size > 0) {
      const existingCatsRes = await env.DB.prepare(
        'SELECT id, LOWER(TRIM(name)) AS key FROM product_categories'
      ).all<{ id: string; key: string }>();

      const categoryIdByKey = new Map<string, string>();
      for (const row of existingCatsRes.results ?? []) {
        if (row.key) {
          categoryIdByKey.set(String(row.key), String(row.id));
        }
      }

      const newCatStmts: D1PreparedStatement[] = [];
      for (const [lowerKey, displayName] of neededCategoryNames.entries()) {
        if (!categoryIdByKey.has(lowerKey)) {
          const newCatId = crypto.randomUUID();
          categoryIdByKey.set(lowerKey, newCatId);
          newCatStmts.push(
            env.DB.prepare(
              'INSERT OR IGNORE INTO product_categories (id, name, created_at) VALUES (?, ?, ?)'
            ).bind(newCatId, displayName, nowIso)
          );
        }
      }

      if (newCatStmts.length > 0) {
        await executeChunkedBatch(env.DB, newCatStmts, 50);
      }

      for (const item of items) {
        if (!item.category_id && item.category_name) {
          item.category_id = categoryIdByKey.get(item.category_name.toLowerCase()) ?? null;
        }
      }
    }

    // True Upsert with dirty-check WHERE clause: 0 SELECT on products, 0 writes for unchanged rows
    const upsertSql = `INSERT INTO products (
         id, sku, name, category_id, unit, buy_price, sell_price,
         stock, min_stock_alert, is_active, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku) DO UPDATE SET
         name = excluded.name,
         category_id = COALESCE(excluded.category_id, products.category_id),
         unit = excluded.unit,
         buy_price = excluded.buy_price,
         sell_price = excluded.sell_price,
         stock = excluded.stock,
         min_stock_alert = excluded.min_stock_alert,
         is_active = excluded.is_active,
         updated_at = excluded.updated_at
       WHERE products.name != excluded.name
         OR COALESCE(products.category_id, '') != COALESCE(COALESCE(excluded.category_id, products.category_id), '')
         OR COALESCE(products.unit, '') != COALESCE(excluded.unit, '')
         OR products.buy_price != excluded.buy_price
         OR products.sell_price != excluded.sell_price
         OR products.stock != excluded.stock
         OR products.min_stock_alert != excluded.min_stock_alert
         OR products.is_active != excluded.is_active`;

    const statements: D1PreparedStatement[] = items.map((item) =>
      env.DB.prepare(upsertSql).bind(
        crypto.randomUUID(),
        item.sku,
        item.name,
        item.category_id ?? null,
        item.unit,
        item.buy_price,
        item.sell_price,
        item.stock,
        item.min_stock_alert,
        item.is_active,
        nowIso,
        nowIso
      )
    );

    const results = await executeChunkedBatch(env.DB, statements, 50);
    const writtenCount = results.reduce(
      (sum, r) => sum + Number(r.meta?.changes ?? 0),
      0
    );

    if (writtenCount > 0) {
      await bumpSyncVersion(env.DB, 'products');
      await safeRecalculateDashboardMetrics(env.DB);
    }

    return jsonResponse(
      {
        success: true,
        totalCount: items.length,
        writtenCount,
        duplicateMergedCount,
      },
      201
    );
  }

  // Single product insert (allowed for admin & POS operator without pos/quick_add_product restriction)
  const isAdmin = data.user.role === 'admin';
  const restrictions = data.user.restrictions ?? [];
  const isOperatorAllowed =
    data.user.role === 'operator' &&
    data.user.can_access_pos !== false &&
    !restrictions.includes('pos') &&
    !restrictions.includes('quick_add_product');

  if (!isAdmin && !isOperatorAllowed) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki izin untuk menambahkan produk baru.' },
      403
    );
  }

  let sku = typeof body.sku === 'string' ? body.sku.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const unit =
    typeof body.unit === 'string' && body.unit.trim() ? body.unit.trim() : 'buah';
  const categoryId =
    typeof body.category_id === 'string' && body.category_id.trim()
      ? body.category_id.trim()
      : null;

  if (!name) {
    return jsonResponse({ error: 'Nama produk wajib diisi.' }, 400);
  }

  const buyPrice = toIntRupiah(body.buy_price, 0);
  const sellPrice = toIntRupiah(body.sell_price, 0);
  const stock =
    body.stock !== undefined && body.stock !== null && body.stock !== ''
      ? toIntRupiah(body.stock, 1)
      : 1;
  const minStockAlert =
    body.min_stock_alert !== undefined &&
    body.min_stock_alert !== null &&
    body.min_stock_alert !== ''
      ? toIntRupiah(body.min_stock_alert, 0)
      : 0;
  const isActive = body.is_active === false || body.is_active === 0 ? 0 : 1;

  if (sellPrice <= 0) {
    return jsonResponse({ error: 'Harga jual wajib lebih dari Rp 0.' }, 400);
  }

  if (buyPrice < 0 || stock < 0 || minStockAlert < 0) {
    return jsonResponse(
      { error: 'Harga beli, stok, dan min stok alert tidak boleh negatif.' },
      400
    );
  }

  if (!sku) {
    const baseSku = generateDeterministicAutoSkuBase(name);
    const existingAutoRes = await env.DB.prepare(
      'SELECT sku FROM products WHERE LOWER(TRIM(sku)) LIKE ?'
    )
      .bind(`${baseSku.toLowerCase()}%`)
      .all<{ sku: string }>();

    const existingSet = new Set(
      (existingAutoRes.results ?? []).map((r) => String(r.sku).trim().toUpperCase())
    );
    let candidate = baseSku;
    let suffix = 2;
    while (existingSet.has(candidate.toUpperCase())) {
      candidate = `${baseSku}-${suffix}`;
      suffix += 1;
    }
    sku = candidate;
  } else {
    const duplicateSku = await env.DB.prepare(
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
       WHERE LOWER(TRIM(p.sku)) = LOWER(?)
       LIMIT 1`
    )
      .bind(sku)
      .first<ProductJoinedRow>();

    if (duplicateSku) {
      return jsonResponse(
        {
          error: `SKU "${sku}" sudah terdaftar pada produk lain.`,
          existing_product: serializeProduct(duplicateSku),
        },
        409
      );
    }
  }

  let categoryName: string | null = null;
  if (categoryId) {
    const catRow = await env.DB.prepare(
      'SELECT id, name FROM product_categories WHERE id = ? LIMIT 1'
    )
      .bind(categoryId)
      .first<{ id: string; name: string }>();
    if (!catRow) {
      return jsonResponse({ error: 'Kategori produk tidak ditemukan.' }, 404);
    }
    categoryName = catRow.name;
  }

  const id = crypto.randomUUID();
  const insertStmt = env.DB.prepare(
    `INSERT INTO products (
       id, sku, name, category_id, unit, buy_price, sell_price,
       stock, min_stock_alert, is_active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    sku,
    name,
    categoryId,
    unit,
    buyPrice,
    sellPrice,
    stock,
    minStockAlert,
    isActive,
    nowIso,
    nowIso
  );

  const batchStmts: D1PreparedStatement[] = [
    insertStmt,
    bumpSyncVersionStmt(env.DB, 'products'),
  ];
  if (isProductCritical(isActive, stock, minStockAlert)) {
    batchStmts.push(buildCriticalStockDeltaUpdate(env.DB, 1, nowIso));
  }
  await env.DB.batch(batchStmts);

  const syncVersion = await readProductsSyncVersion(env.DB);

  const product = serializeProduct({
    id,
    sku,
    name,
    category_id: categoryId,
    category_name: categoryName,
    unit,
    buy_price: buyPrice,
    sell_price: sellPrice,
    stock,
    min_stock_alert: minStockAlert,
    is_active: isActive,
    created_at: nowIso,
    updated_at: nowIso,
  });

  return jsonResponse({ product, sync_version: syncVersion }, 201);
};
