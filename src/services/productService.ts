import { apiFetch } from '../lib/apiClient';
import { generateDeterministicAutoSku } from '../utils/autoSku';
import { markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import {
  invalidateMasterCache,
  loadOrDeltaSyncMasterData,
  patchCachedProductRows,
  removeCachedProductRows,
  type SyncedMasterLoadResult,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import type { Produk } from './koperasiService';

export { generateDeterministicAutoSku } from '../utils/autoSku';

export interface ImportProgress {
  currentBatch: number;
  totalBatches: number;
  processedCount: number;
  totalCount: number;
}

export interface ImportExcelProductRow {
  sku?: unknown;
  nama_produk?: unknown;
  name?: unknown;
  kategori?: unknown;
  category?: unknown;
  category_id?: unknown;
  satuan?: unknown;
  unit?: unknown;
  harga_beli?: unknown;
  buy_price?: unknown;
  harga_jual?: unknown;
  sell_price?: unknown;
  stok_awal?: unknown;
  stock?: unknown;
  min_stok_alert?: unknown;
  min_stock_alert?: unknown;
}

export interface ImportProductsResult {
  totalCount: number;
  duplicateMergedCount: number;
  totalBatches: number;
}

interface ProductUpsertPayload {
  sku: string;
  name: string;
  category_id?: string | null;
  kategori?: string;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: boolean;
  updated_at: string;
}

export const PRODUCT_IMPORT_CHUNK_SIZE = 250;

export interface PagedProductsResult {
  products: Produk[];
  total: number;
  lowStockCount: number;
  missingBuyPriceCount: number;
}

export function normalizeProductRow(p: Produk): Produk {
  const origin = peekDataOrigin(p);
  const normalized: Produk = {
    ...p,
    buy_price: Number(p.buy_price ?? 0),
    sell_price: Number(p.sell_price ?? 0),
    stock: Number(p.stock ?? 0),
    min_stock_alert: Number(p.min_stock_alert ?? 5),
    is_active: Boolean(p.is_active),
  };
  if (origin) {
    markDataOrigin(normalized, origin, { deep: true });
  }
  return normalized;
}

/**
 * Mengambil satu halaman produk dari D1 dengan server-side pagination, search, dan sorting.
 */
export async function fetchProductsPage(params: {
  page: number;
  limit: number;
  search?: string;
  categoryId?: string;
  sortField?: string;
  sortDirection?: 'asc' | 'desc';
  missingBuyPrice?: boolean;
}): Promise<PagedProductsResult> {
  const qs = new URLSearchParams();
  qs.set('page', String(Math.max(1, params.page)));
  qs.set('limit', String(Math.max(1, params.limit)));
  if (params.search && params.search.trim()) {
    qs.set('search', params.search.trim());
  }
  if (params.categoryId && params.categoryId.trim() && params.categoryId !== 'all') {
    qs.set('category_id', params.categoryId.trim());
  }
  if (params.sortField) {
    qs.set('sort_by', params.sortField);
    qs.set('sort_dir', params.sortDirection || 'asc');
  }
  if (params.missingBuyPrice) {
    qs.set('missing_buy_price', '1');
  }

  const res = await apiFetch<{
    products?: Produk[];
    total?: number;
    low_stock_count?: number;
    missing_buy_price_count?: number;
  }>(`/api/products?${qs.toString()}`, { method: 'GET' });

  const products = (res.products ?? []).map(normalizeProductRow);
  return {
    products,
    total: Number(res.total ?? products.length),
    lowStockCount: Number(res.low_stock_count ?? 0),
    missingBuyPriceCount: Number(res.missing_buy_price_count ?? 0),
  };
}

export interface ProductDeltaSyncOptions {
  forceFullRefresh?: boolean;
  forceDeltaCheck?: boolean;
  forceRefresh?: boolean;
  activeOnly?: boolean;
  inStockOnly?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}

export type ProductSyncOptions = ProductDeltaSyncOptions;

export interface CreateStockMovementPayload {
  movement_type: 'restock' | 'purchase' | 'adjustment' | 'opname' | 'return';
  product_id?: string;
  actual_stock?: number;
  qty_delta?: number;
  qty_in?: number;
  qty_out?: number;
  qty?: number;
  unit_cost?: number;
  buy_price?: number;
  notes?: string;
  transaction_date?: string;
  reference_no?: string;
  supplier_invoice_number?: string;
  items?: Array<{
    product_id: string;
    qty: number;
    unit_cost?: number;
    buy_price?: number;
  }>;
  create_purchase?: boolean;
  invoice_number?: string;
  purchase_date?: string;
}

export interface StockMovementResult {
  success: boolean;
  movement?: Record<string, unknown>;
  movements?: Array<Record<string, unknown>>;
  previous_stock?: number;
  new_stock?: number;
  product?: Produk | null;
  products?: Produk[];
  syncVersion?: number;
}

/**
 * Mengambil seluruh baris produk beserta metadata sync (`sync_version` & `server_max_updated_at`).
 */
export async function fetchFullProductsCatalogMeta(): Promise<{
  items: Produk[];
  syncVersion: number | null;
  serverMaxUpdatedAt: string | null;
}> {
  const res = await apiFetch<{
    products?: Produk[];
    sync_version?: number | null;
    server_max_updated_at?: string | null;
  }>('/api/products', {
    method: 'GET',
  });
  return {
    items: (res.products ?? []).map(normalizeProductRow),
    syncVersion: res.sync_version ?? null,
    serverMaxUpdatedAt: res.server_max_updated_at ?? null,
  };
}

/**
 * Mengambil delta perubahan baris produk sejak `updatedAfter` (`GET /api/products?updated_after=...`).
 */
export async function fetchProductsDelta(updatedAfter: string): Promise<{
  items: Produk[];
  delta: true;
  sync_version: number | null;
  server_max_updated_at: string | null;
}> {
  const res = await apiFetch<{
    items?: Produk[];
    products?: Produk[];
    delta?: boolean;
    sync_version?: number | null;
    server_max_updated_at?: string | null;
  }>(`/api/products?updated_after=${encodeURIComponent(updatedAfter)}`, {
    method: 'GET',
  });
  const rawItems = Array.isArray(res?.items)
    ? res.items
    : Array.isArray(res?.products)
      ? res.products
      : [];
  return {
    items: rawItems.map(normalizeProductRow),
    delta: true,
    sync_version: res?.sync_version ?? null,
    server_max_updated_at: res?.server_max_updated_at ?? null,
  };
}

/**
 * Mengambil seluruh baris produk dari D1 via GET /api/products.
 */
export async function fetchAllProductsPaged(): Promise<Produk[]> {
  const res = await apiFetch<{ products?: Produk[] }>('/api/products', {
    method: 'GET',
  });
  return (res.products ?? []).map(normalizeProductRow);
}

/**
 * Memuat katalog produk dari cache `'products'` IndexedDB terpadu menggunakan
 * delta sync (`updated_after`) dan mempertahankan tag WeakMap `DataOrigin` per baris.
 */
export async function loadSyncedProductsCatalog(
  options?: ProductDeltaSyncOptions
): Promise<SyncedMasterLoadResult<Produk[]>> {
  const result = await loadOrDeltaSyncMasterData<Produk>({
    tableName: 'products',
    fullFetcher: fetchFullProductsCatalogMeta,
    deltaFetcher: fetchProductsDelta,
    forceFullRefresh: options?.forceFullRefresh ?? options?.forceRefresh,
    forceDeltaCheck: options?.forceDeltaCheck,
    prefetchedVersions: options?.prefetchedVersions,
  });

  const outerOrigin =
    peekDataOrigin(result.data) ??
    (result.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE');

  let finalData = Array.isArray(result.data)
    ? result.data.map(normalizeProductRow)
    : [];

  if (options?.activeOnly) {
    finalData = finalData.filter((p) => p.is_active);
  }
  if (options?.inStockOnly) {
    finalData = finalData.filter((p) => p.stock > 0);
  }

  markDataOrigin(finalData, outerOrigin, { deep: false });

  options?.onSyncMeta?.({
    version: result.version,
    source: result.source,
    syncedAt: result.syncedAt,
    lastSyncedAt: result.lastSyncedAt,
    syncMode: result.syncMode,
    deltaCount: result.deltaCount,
  });

  return {
    ...result,
    data: finalData,
  };
}

/**
 * Mengambil seluruh daftar produk dari cache `'products'` terpadu (`masterSyncCache.ts`)
 * berbasis delta row sync dengan normalisasi tipe numerik/boolean.
 */
export async function getSyncedProducts(
  options?: ProductSyncOptions
): Promise<SyncedMasterLoadResult<Produk[]>> {
  return loadSyncedProductsCatalog(options);
}

/**
 * Mengambil katalog aktif siap jual (`is_active && stock > 0`) untuk kasir POS
 * dengan memfilter cache `'products'` terpadu di memori browser (0 cache duplikat).
 */
export async function getSyncedPosCatalog(
  options?: ProductSyncOptions
): Promise<SyncedMasterLoadResult<Produk[]>> {
  return loadSyncedProductsCatalog({
    ...options,
    activeOnly: true,
    inStockOnly: true,
  });
}

/**
 * Membuat produk baru di D1 dan melakukan patching baris ke IndexedDB tanpa menghapus cache.
 */
export async function createProduct(
  produk: Omit<Produk, 'id' | 'created_at' | 'updated_at'>
): Promise<{ product: Produk; syncVersion?: number }> {
  const res = await apiFetch<{ product: Produk; sync_version?: number | null }>(
    '/api/products',
    {
      method: 'POST',
      body: JSON.stringify(produk),
    }
  );
  const normalized = normalizeProductRow(res.product);
  markDataOrigin(normalized, 'D1_LIVE', { deep: true });
  await patchCachedProductRows<Produk>([normalized], { prependNew: true });
  const syncVersion =
    typeof res?.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;
  return {
    product: normalized,
    ...(syncVersion !== undefined ? { syncVersion } : {}),
  };
}

export interface QuickCreateProductPayload {
  sku?: string;
  name: string;
  sell_price: number;
  buy_price?: number;
  stock?: number;
  unit?: string;
  category_id?: string | null;
  min_stock_alert?: number;
  is_active?: boolean;
}

/**
 * Tambah barang cepat dari kasir POS: kirim 1 POST /api/products,
 * tandai baris baru sebagai D1_LIVE, dan patch cache IndexedDB 'products'
 * secara in-place beserta sync_version terbaru tanpa full catalog reload.
 */
export async function quickCreateProduct(
  payload: QuickCreateProductPayload
): Promise<{ product: Produk; syncVersion?: number }> {
  const trimmedSku = payload.sku?.trim();
  const trimmedCategoryId =
    typeof payload.category_id === 'string' ? payload.category_id.trim() : '';

  const res = await apiFetch<{ product?: Produk; sync_version?: number | null }>(
    '/api/products',
    {
      method: 'POST',
      body: JSON.stringify({
        sku: trimmedSku || undefined,
        name: payload.name.trim(),
        sell_price: Math.max(0, Math.round(Number(payload.sell_price) || 0)),
        buy_price: Math.max(0, Math.round(Number(payload.buy_price ?? 0) || 0)),
        stock: Math.max(0, Math.round(Number(payload.stock ?? 0) || 0)),
        unit: payload.unit?.trim() || 'buah',
        ...(trimmedCategoryId ? { category_id: trimmedCategoryId } : {}),
        min_stock_alert: Math.max(0, Math.round(Number(payload.min_stock_alert ?? 0) || 0)),
        is_active: payload.is_active ?? true,
      }),
    }
  );

  if (!res?.product) {
    throw new Error('Respons server tidak mengembalikan data produk.');
  }

  const normalized = normalizeProductRow(res.product);
  markDataOrigin(normalized, 'D1_LIVE', { deep: true });

  const syncVersion =
    typeof res.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;

  await patchCachedProductRows<Produk>([normalized], {
    prependNew: true,
    overrideVersion: syncVersion,
  });

  // Pertahankan tag D1_LIVE pada objek hasil yang dikembalikan ke pemanggil UI.
  markDataOrigin(normalized, 'D1_LIVE', { deep: true });

  return {
    product: normalized,
    ...(syncVersion !== undefined ? { syncVersion } : {}),
  };
}

/**
 * Memperbarui satu produk di D1 dan melakukan patching baris ke IndexedDB tanpa menghapus cache.
 */
export async function updateProduct(
  id: string,
  updates: Partial<Omit<Produk, 'id' | 'created_at' | 'updated_at'>>
): Promise<{ product: Produk; syncVersion?: number }> {
  const res = await apiFetch<{ product: Produk; sync_version?: number | null }>(
    `/api/products/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(updates),
    }
  );
  const normalized = normalizeProductRow(res.product);
  markDataOrigin(normalized, 'D1_LIVE', { deep: true });
  await patchCachedProductRows<Produk>([normalized]);
  const syncVersion =
    typeof res?.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;
  return {
    product: normalized,
    ...(syncVersion !== undefined ? { syncVersion } : {}),
  };
}

/**
 * Menghapus (hard delete) atau menonaktifkan (soft delete) produk di D1 dan menyinkronkan cache IndexedDB secara lokal.
 */
export async function deleteProduct(
  id: string,
  options?: { soft?: boolean }
): Promise<{
  deleted?: boolean;
  deactivated?: boolean;
  product?: Produk;
  syncVersion?: number;
}> {
  const res = await apiFetch<{
    success?: boolean;
    id?: string;
    deleted?: boolean;
    deactivated?: boolean;
    product?: Produk;
    sync_version?: number | null;
  }>(`/api/products/${encodeURIComponent(id)}${options?.soft ? '?soft=true' : ''}`, {
    method: 'DELETE',
  });

  const syncVersion =
    typeof res?.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;

  if (res?.deactivated && res.product) {
    const normalized = normalizeProductRow(res.product);
    markDataOrigin(normalized, 'D1_LIVE', { deep: true });
    await patchCachedProductRows<Produk>([normalized]);
    return {
      deactivated: true,
      product: normalized,
      ...(syncVersion !== undefined ? { syncVersion } : {}),
    };
  }

  await removeCachedProductRows<Produk>([id], {
    overrideVersion: syncVersion,
  });

  return {
    deleted: res?.deleted ?? true,
    ...(syncVersion !== undefined ? { syncVersion } : {}),
  };
}

/**
 * Mencatat mutasi stok (opname/adjustment/restock/return) di D1 dan mem-patch baris produk terkait di IndexedDB.
 */
export async function createStockMovement(
  payload: CreateStockMovementPayload
): Promise<StockMovementResult> {
  const res = await apiFetch<{
    success?: boolean;
    movement?: Record<string, unknown>;
    movements?: Array<Record<string, unknown>>;
    previous_stock?: number;
    new_stock?: number;
    product?: Produk | null;
    products?: Produk[];
    sync_version?: number | null;
  }>('/api/products/stock-movements', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const normalizedProducts = Array.isArray(res?.products)
    ? res.products.map((p) => {
        const normalized = normalizeProductRow(p);
        markDataOrigin(normalized, 'D1_LIVE', { deep: true });
        return normalized;
      })
    : [];

  const normalizedProduct = res?.product
    ? (() => {
        const normalized = normalizeProductRow(res.product);
        markDataOrigin(normalized, 'D1_LIVE', { deep: true });
        return normalized;
      })()
    : null;

  if (normalizedProducts.length > 0) {
    await patchCachedProductRows<Produk>(normalizedProducts);
  } else if (normalizedProduct) {
    await patchCachedProductRows<Produk>([normalizedProduct]);
  } else {
    await invalidateMasterCache('products');
  }

  const syncVersion =
    typeof res?.sync_version === 'number' && Number.isFinite(res.sync_version)
      ? res.sync_version
      : undefined;

  return {
    success: res?.success ?? true,
    ...(res?.movement !== undefined ? { movement: res.movement } : {}),
    ...(res?.movements !== undefined ? { movements: res.movements } : {}),
    ...(res?.previous_stock !== undefined ? { previous_stock: res.previous_stock } : {}),
    ...(res?.new_stock !== undefined ? { new_stock: res.new_stock } : {}),
    ...(normalizedProduct !== null ? { product: normalizedProduct } : {}),
    ...(normalizedProducts.length > 0 ? { products: normalizedProducts } : {}),
    ...(syncVersion !== undefined ? { syncVersion } : {}),
  };
}

export async function adjustStock(
  payload: CreateStockMovementPayload
): Promise<StockMovementResult> {
  return createStockMovement(payload);
}

/**
 * Mengimpor produk dari baris Excel dengan deduplikasi SKU (last-row wins)
 * dan chunked upsert berurutan (250 baris/request) melalui POST /api/products.
 * Backend menjalankan ON CONFLICT(sku) DO UPDATE + dirty-check tanpa menulis
 * audit_logs maupun stock_movements untuk menjaga kuota Cloudflare D1.
 */
export async function importProductsFromExcel(
  rows: ImportExcelProductRow[],
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportProductsResult> {
  const uniqueMap = new Map<string, ProductUpsertPayload>();
  const usedSkus = new Set<string>();
  let duplicateMergedCount = 0;
  const nowIso = new Date().toISOString();

  // Pass 1: Kumpulkan seluruh SKU eksplisit agar Auto-SKU tidak pernah bentrok
  for (const row of rows) {
    const name = String(row.nama_produk ?? row.name ?? '').trim();
    const explicitSku = String(row.sku ?? '').trim();
    if (name && explicitSku) {
      usedSkus.add(explicitSku.toUpperCase());
    }
  }

  // Pass 2: Bangun payload upsert, otomatis buatkan SKU unik bila kosong
  for (const row of rows) {
    const name = String(row.nama_produk ?? row.name ?? '').trim();
    if (!name) continue;

    let sku = String(row.sku ?? '').trim();
    if (!sku) {
      sku = generateDeterministicAutoSku(name, usedSkus);
    }

    const key = sku.toLowerCase();
    if (uniqueMap.has(key)) {
      duplicateMergedCount += 1;
    }

    const unit = String(row.satuan ?? row.unit ?? 'pcs').trim() || 'pcs';
    const buy_price = Math.max(0, Number(row.harga_beli ?? row.buy_price ?? 0) || 0);
    const sell_price = Math.max(0, Number(row.harga_jual ?? row.sell_price ?? 0) || 0);
    const stock = Math.max(0, Math.round(Number(row.stok_awal ?? row.stock ?? 0) || 0));
    const min_stock_alert = Math.max(
      0,
      Math.round(Number(row.min_stok_alert ?? row.min_stock_alert ?? 5) || 5)
    );

    const resolvedCategoryId =
      typeof row.category_id === 'string' && row.category_id.trim() !== ''
        ? row.category_id.trim()
        : undefined;

    const rawCategoryName = String(row.kategori ?? row.category ?? '').trim();

    const payload: ProductUpsertPayload = {
      sku,
      name,
      unit,
      buy_price,
      sell_price,
      stock,
      min_stock_alert,
      is_active: true,
      updated_at: nowIso,
    };

    if (resolvedCategoryId !== undefined) {
      payload.category_id = resolvedCategoryId;
    } else if (rawCategoryName) {
      payload.kategori = rawCategoryName;
    }

    uniqueMap.set(key, payload);
  }

  const uniqueProducts = Array.from(uniqueMap.values());
  const totalCount = uniqueProducts.length;
  if (totalCount === 0) {
    return { totalCount: 0, duplicateMergedCount, totalBatches: 0 };
  }

  const totalBatches = Math.ceil(totalCount / PRODUCT_IMPORT_CHUNK_SIZE);
  let processedCount = 0;

  onProgress?.({
    currentBatch: 1,
    totalBatches,
    processedCount: 0,
    totalCount,
  });

  for (let i = 0; i < totalBatches; i++) {
    const currentBatch = i + 1;
    const batch = uniqueProducts.slice(
      i * PRODUCT_IMPORT_CHUNK_SIZE,
      (i + 1) * PRODUCT_IMPORT_CHUNK_SIZE
    );

    await apiFetch('/api/products', {
      method: 'POST',
      body: JSON.stringify({ products: batch }),
    });

    processedCount = Math.min(processedCount + batch.length, totalCount);
    onProgress?.({
      currentBatch,
      totalBatches,
      processedCount,
      totalCount,
    });
  }

  await invalidateMasterCache('products');

  return {
    totalCount,
    duplicateMergedCount,
    totalBatches,
  };
}

export async function importProductsChunked(
  rows: ImportExcelProductRow[],
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportProductsResult> {
  return importProductsFromExcel(rows, onProgress);
}

/**
 * Mereset stok seluruh produk di tabel products menjadi 0.
 */
export async function resetAllProductStockToZero(): Promise<void> {
  await bulkSetAllProductStock(0);
}

/**
 * Menghapus seluruh data produk dari tabel products di D1.
 */
export async function deleteAllProductsInventory(): Promise<number> {
  const res = await apiFetch<{ success: boolean; deletedCount?: number }>('/api/products', {
    method: 'POST',
    body: JSON.stringify({ action: 'delete_all' }),
  });

  await invalidateMasterCache('products');
  return Number(res.deletedCount ?? 0);
}

/**
 * Memperbarui stok seluruh produk di tabel products menjadi targetStock (default 100).
 */
export async function bulkSetAllProductStock(targetStock: number = 100): Promise<void> {
  await apiFetch('/api/products', {
    method: 'POST',
    body: JSON.stringify({
      action: 'bulk_set_stock',
      target_stock: targetStock,
    }),
  });
  await invalidateMasterCache('products');
}

export async function bulkSetStock(targetStock: number = 100): Promise<void> {
  return bulkSetAllProductStock(targetStock);
}

/**
 * Memperbarui harga jual produk (sell_price) langsung dari kasir POS
 * serta mencatat perubahan harga tersebut ke audit_logs di server.
 */
export async function updateProductSellPriceFromPos(
  productId: string,
  newSellPrice: number,
  _oldSellPrice: number,
  _userId?: string
): Promise<void> {
  const validPrice = Math.max(0, Math.round(Number(newSellPrice) || 0));

  await apiFetch(`/api/products/${encodeURIComponent(productId)}`, {
    method: 'PUT',
    body: JSON.stringify({
      sell_price: validPrice,
    }),
  });
}
