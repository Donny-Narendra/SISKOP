import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface ProductJoinedRow {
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

function serializeProduct(row: ProductJoinedRow) {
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

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const hasPagination = Number.isFinite(limitParam) && limitParam > 0;
  const limit = hasPagination ? Math.min(500, Math.max(1, Math.floor(limitParam))) : 0;
  const offset = hasPagination
    ? offsetParam !== null
      ? offsetParam
      : (pageParam - 1) * limit
    : 0;

  if (hasPagination) {
    const [countRow, lowStockRow, res] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total FROM products p ${whereSql}`)
        .bind(...bindings)
        .first<{ total: number }>(),
      env.DB.prepare('SELECT COUNT(*) AS low_stock_count FROM products WHERE stock <= min_stock_alert')
        .first<{ low_stock_count: number }>(),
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
        page: pageParam,
        limit,
      },
      200
    );
  }

  const res = await env.DB.prepare(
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
    .all<ProductJoinedRow>();

  const products = (res.results ?? []).map(serializeProduct);
  return jsonResponse({ products, total: products.length }, 200);
};

interface NormalizedProductInput {
  sku: string;
  name: string;
  category_id?: string | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
}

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

  const nowIso = new Date().toISOString();

  // Optional bulk utilities for ManajemenProduk inventory tools
  if (!Array.isArray(body.products) && typeof body.action === 'string') {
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

      const res = await env.DB.prepare('DELETE FROM products').run();
      const deletedCount = Number(res.meta?.changes ?? 0);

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

  // Batch upsert mode (Excel catalog import)
  if (Array.isArray(body.products)) {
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

      const hasCategoryField =
        item.category_id !== undefined &&
        item.category_id !== null &&
        String(item.category_id).trim() !== '';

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
      if (hasCategoryField) {
        normalized.category_id = String(item.category_id).trim();
      }

      uniqueMap.set(key, normalized);
    }

    const items = Array.from(uniqueMap.values());
    if (items.length === 0) {
      return jsonResponse({ error: 'Tidak ada produk valid untuk diimpor.' }, 400);
    }

    const existingRows = await env.DB.prepare('SELECT id, sku FROM products').all<{
      id: string;
      sku: string;
    }>();
    const existingBySkuLower = new Map<string, { id: string; sku: string }>();
    for (const row of existingRows.results ?? []) {
      existingBySkuLower.set(String(row.sku).trim().toLowerCase(), row);
    }

    const statements: D1PreparedStatement[] = [];
    let insertedCount = 0;
    let updatedCount = 0;

    for (const item of items) {
      const existing = existingBySkuLower.get(item.sku.toLowerCase());
      if (existing) {
        updatedCount += 1;
        if (item.category_id !== undefined) {
          statements.push(
            env.DB.prepare(
              `UPDATE products
               SET sku = ?, name = ?, category_id = ?, unit = ?, buy_price = ?, sell_price = ?,
                   stock = ?, min_stock_alert = ?, is_active = ?, updated_at = ?
               WHERE id = ?
                 AND (
                   COALESCE(sku, '') != COALESCE(?, '')
                   OR COALESCE(name, '') != COALESCE(?, '')
                   OR COALESCE(category_id, '') != COALESCE(?, '')
                   OR COALESCE(unit, '') != COALESCE(?, '')
                   OR COALESCE(buy_price, 0) != ?
                   OR COALESCE(sell_price, 0) != ?
                   OR COALESCE(stock, 0) != ?
                   OR COALESCE(min_stock_alert, 0) != ?
                   OR COALESCE(is_active, 1) != ?
                 )`
            ).bind(
              item.sku,
              item.name,
              item.category_id,
              item.unit,
              item.buy_price,
              item.sell_price,
              item.stock,
              item.min_stock_alert,
              item.is_active,
              nowIso,
              existing.id,
              item.sku,
              item.name,
              item.category_id,
              item.unit,
              item.buy_price,
              item.sell_price,
              item.stock,
              item.min_stock_alert,
              item.is_active
            )
          );
        } else {
          // Preserve existing category_id when Excel row leaves category_id unspecified
          statements.push(
            env.DB.prepare(
              `UPDATE products
               SET sku = ?, name = ?, unit = ?, buy_price = ?, sell_price = ?,
                   stock = ?, min_stock_alert = ?, is_active = ?, updated_at = ?
               WHERE id = ?
                 AND (
                   COALESCE(sku, '') != COALESCE(?, '')
                   OR COALESCE(name, '') != COALESCE(?, '')
                   OR COALESCE(unit, '') != COALESCE(?, '')
                   OR COALESCE(buy_price, 0) != ?
                   OR COALESCE(sell_price, 0) != ?
                   OR COALESCE(stock, 0) != ?
                   OR COALESCE(min_stock_alert, 0) != ?
                   OR COALESCE(is_active, 1) != ?
                 )`
            ).bind(
              item.sku,
              item.name,
              item.unit,
              item.buy_price,
              item.sell_price,
              item.stock,
              item.min_stock_alert,
              item.is_active,
              nowIso,
              existing.id,
              item.sku,
              item.name,
              item.unit,
              item.buy_price,
              item.sell_price,
              item.stock,
              item.min_stock_alert,
              item.is_active
            )
          );
        }
      } else {
        insertedCount += 1;
        const newId = crypto.randomUUID();
        statements.push(
          env.DB.prepare(
            `INSERT INTO products (
               id, sku, name, category_id, unit, buy_price, sell_price,
               stock, min_stock_alert, is_active, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            newId,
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
      }
    }

    await executeChunkedBatch(env.DB, statements);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'products',
      recordId: 'BATCH_UPSERT',
      action: 'BATCH_UPSERT',
      newData: {
        totalCount: items.length,
        insertedCount,
        updatedCount,
        duplicateMergedCount,
      },
      notes: `Impor batch katalog produk: ${insertedCount} baru, ${updatedCount} diperbarui`,
    });

    return jsonResponse(
      {
        success: true,
        totalCount: items.length,
        insertedCount,
        updatedCount,
        duplicateMergedCount,
      },
      201
    );
  }

  // Single product insert
  const sku = typeof body.sku === 'string' ? body.sku.trim() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const unit =
    typeof body.unit === 'string' && body.unit.trim() ? body.unit.trim() : 'pcs';
  const categoryId =
    typeof body.category_id === 'string' && body.category_id.trim()
      ? body.category_id.trim()
      : null;

  if (!sku || !name) {
    return jsonResponse({ error: 'SKU dan nama produk wajib diisi.' }, 400);
  }

  const buyPrice = toIntRupiah(body.buy_price, 0);
  const sellPrice = toIntRupiah(body.sell_price, 0);
  const stock = toIntRupiah(body.stock, 0);
  const minStockAlert = toIntRupiah(body.min_stock_alert, 5);
  const isActive = body.is_active === false || body.is_active === 0 ? 0 : 1;

  if (buyPrice < 0 || sellPrice < 0 || stock < 0 || minStockAlert < 0) {
    return jsonResponse(
      { error: 'Harga beli, harga jual, stok, dan min stok alert tidak boleh negatif.' },
      400
    );
  }

  const duplicateSku = await env.DB.prepare(
    'SELECT id FROM products WHERE LOWER(TRIM(sku)) = LOWER(?) LIMIT 1'
  )
    .bind(sku)
    .first<{ id: string }>();

  if (duplicateSku) {
    return jsonResponse({ error: `SKU "${sku}" sudah terdaftar pada produk lain.` }, 409);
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
  await env.DB.prepare(
    `INSERT INTO products (
       id, sku, name, category_id, unit, buy_price, sell_price,
       stock, min_stock_alert, is_active, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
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
    )
    .run();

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

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'products',
    recordId: id,
    action: 'CREATE',
    newData: product,
    notes: `Tambah produk baru: ${sku} - ${name}`,
  });

  return jsonResponse({ product }, 201);
};
