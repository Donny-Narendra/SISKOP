import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildCriticalStockDeltaUpdate,
  computeCriticalStockDelta,
  isProductCritical,
} from '../../lib/dashboardMetrics';
import { bumpSyncVersion } from '../../lib/syncVersion';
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

async function fetchProductById(db: D1Database, id: string): Promise<ProductJoinedRow | null> {
  return db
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
       WHERE p.id = ?
       LIMIT 1`
    )
    .bind(id)
    .first<ProductJoinedRow>();
}

export const onRequestGet: AppPagesFunction = async ({ params, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID produk tidak valid.' }, 400);
  }

  const row = await fetchProductById(env.DB, id);
  if (!row) {
    return jsonResponse({ error: 'Produk tidak ditemukan.' }, 404);
  }

  return jsonResponse({ product: serializeProduct(row) }, 200);
};

export const onRequestPut: AppPagesFunction = async (context) => {
  const { params, request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID produk tidak valid.' }, 400);
  }

  const existing = await fetchProductById(env.DB, id);
  if (!existing) {
    return jsonResponse({ error: 'Produk tidak ditemukan.' }, 404);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const sku =
    body.sku !== undefined ? String(body.sku ?? '').trim() : existing.sku;
  const name =
    body.name !== undefined ? String(body.name ?? '').trim() : existing.name;
  if (!sku || !name) {
    return jsonResponse({ error: 'SKU dan nama produk tidak boleh kosong.' }, 400);
  }

  const duplicateSku = await env.DB.prepare(
    'SELECT id FROM products WHERE LOWER(TRIM(sku)) = LOWER(?) AND id != ? LIMIT 1'
  )
    .bind(sku, id)
    .first<{ id: string }>();

  if (duplicateSku) {
    return jsonResponse({ error: `SKU "${sku}" sudah digunakan produk lain.` }, 409);
  }

  let categoryId = existing.category_id;
  if (body.category_id !== undefined) {
    if (body.category_id === null || String(body.category_id).trim() === '') {
      categoryId = null;
    } else {
      categoryId = String(body.category_id).trim();
      const catRow = await env.DB.prepare(
        'SELECT id FROM product_categories WHERE id = ? LIMIT 1'
      )
        .bind(categoryId)
        .first<{ id: string }>();
      if (!catRow) {
        return jsonResponse({ error: 'Kategori produk tidak ditemukan.' }, 404);
      }
    }
  }

  const unit =
    body.unit !== undefined
      ? String(body.unit ?? '').trim() || 'pcs'
      : existing.unit;
  const buyPrice =
    body.buy_price !== undefined
      ? toIntRupiah(body.buy_price, existing.buy_price)
      : existing.buy_price;
  const sellPrice =
    body.sell_price !== undefined
      ? toIntRupiah(body.sell_price, existing.sell_price)
      : existing.sell_price;
  const stock =
    body.stock !== undefined
      ? toIntRupiah(body.stock, existing.stock)
      : existing.stock;
  const minStockAlert =
    body.min_stock_alert !== undefined
      ? toIntRupiah(body.min_stock_alert, existing.min_stock_alert)
      : existing.min_stock_alert;
  const isActive =
    body.is_active !== undefined
      ? body.is_active === false || body.is_active === 0
        ? 0
        : 1
      : existing.is_active;

  if (buyPrice < 0 || sellPrice < 0 || stock < 0 || minStockAlert < 0) {
    return jsonResponse(
      { error: 'Harga beli, harga jual, stok, dan min stok alert tidak boleh negatif.' },
      400
    );
  }

  const nowIso = new Date().toISOString();

  const updateStmt = env.DB.prepare(
    `UPDATE products
     SET sku = ?, name = ?, category_id = ?, unit = ?,
         buy_price = ?, sell_price = ?, stock = ?,
         min_stock_alert = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).bind(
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
    id
  );

  const criticalDelta = computeCriticalStockDelta(
    {
      isActive: existing.is_active,
      stock: existing.stock,
      minStockAlert: existing.min_stock_alert,
    },
    {
      isActive,
      stock,
      minStockAlert,
    }
  );

  if (criticalDelta !== 0) {
    await env.DB.batch([
      updateStmt,
      buildCriticalStockDeltaUpdate(env.DB, criticalDelta, nowIso),
    ]);
  } else {
    await updateStmt.run();
  }

  await bumpSyncVersion(env.DB, 'products');

  const updated = await fetchProductById(env.DB, id);
  const serialized = updated ? serializeProduct(updated) : null;

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'products',
    recordId: id,
    action: 'UPDATE',
    oldData: serializeProduct(existing),
    newData: serialized,
    notes: `Perbarui produk: ${sku} - ${name}`,
  });

  return jsonResponse({ product: serialized }, 200);
};

export const onRequestPatch = onRequestPut;

export const onRequestDelete: AppPagesFunction = async (context) => {
  const { params, request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID produk tidak valid.' }, 400);
  }

  const existing = await fetchProductById(env.DB, id);
  if (!existing) {
    return jsonResponse({ error: 'Produk tidak ditemukan.' }, 404);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const soft = url.searchParams.get('soft') === 'true' || mode === 'deactivate';
  const nowIso = new Date().toISOString();
  const wasCritical = isProductCritical(
    existing.is_active,
    existing.stock,
    existing.min_stock_alert
  );

  if (soft) {
    const deactivateStmt = env.DB.prepare(
      'UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?'
    ).bind(nowIso, id);
    if (wasCritical) {
      await env.DB.batch([
        deactivateStmt,
        buildCriticalStockDeltaUpdate(env.DB, -1, nowIso),
      ]);
    } else {
      await deactivateStmt.run();
    }

    await bumpSyncVersion(env.DB, 'products');

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'products',
      recordId: id,
      action: 'DEACTIVATE',
      oldData: serializeProduct(existing),
      newData: { ...serializeProduct(existing), is_active: false },
      notes: `Nonaktifkan produk: ${existing.sku} - ${existing.name}`,
    });

    return jsonResponse({ success: true, id, deactivated: true }, 200);
  }

  const fkRefs = await env.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM purchase_items WHERE product_id = ?) AS purchase_count,
       (SELECT COUNT(*) FROM purchase_return_items WHERE product_id = ?) AS return_count`
  )
    .bind(id, id)
    .first<{ purchase_count: number; return_count: number }>();

  if (
    Number(fkRefs?.purchase_count ?? 0) > 0 ||
    Number(fkRefs?.return_count ?? 0) > 0
  ) {
    return jsonResponse(
      {
        error:
          'Produk tidak dapat dihapus karena masih terikat pada riwayat pembelian atau retur supplier. Nonaktifkan produk sebagai gantinya.',
      },
      409
    );
  }

  try {
    const deleteStmt = env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id);
    if (wasCritical) {
      await env.DB.batch([
        deleteStmt,
        buildCriticalStockDeltaUpdate(env.DB, -1, nowIso),
      ]);
    } else {
      await deleteStmt.run();
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('foreign key') || msg.toLowerCase().includes('constraint')) {
      return jsonResponse(
        {
          error:
            'Produk tidak dapat dihapus karena masih memiliki referensi transaksi terkait.',
        },
        409
      );
    }
    throw err;
  }

  await bumpSyncVersion(env.DB, 'products');

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'products',
    recordId: id,
    action: 'DELETE',
    oldData: serializeProduct(existing),
    notes: `Hapus produk: ${existing.sku} - ${existing.name}`,
  });

  return jsonResponse({ success: true, id, deleted: true }, 200);
};
