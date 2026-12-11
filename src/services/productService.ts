import { apiFetch } from '../lib/apiClient';
import type { Produk } from './koperasiService';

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

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Menghasilkan kode SKU otomatis yang deterministik dan unik berbasis nama produk.
 * Format: AUTO-{SLUG_MAX_12}-{4_CHAR_HEX_HASH} dengan fallback akhiran -2, -3, dst.
 * bila terjadi bentrokan dengan SKU lain dalam berkas Excel.
 */
export function generateDeterministicAutoSku(
  productName: string,
  usedSkus: Set<string>
): string {
  const normalizedName = productName.trim().replace(/\s+/g, ' ').toUpperCase();
  const slug = normalizedName.replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'ITEM';
  const hash4 = fnv1a32(normalizedName).toString(16).toUpperCase().padStart(8, '0').slice(0, 4);
  const baseSku = `AUTO-${slug}-${hash4}`;

  let candidate = baseSku;
  let suffix = 2;
  while (usedSkus.has(candidate.toUpperCase())) {
    candidate = `${baseSku}-${suffix}`;
    suffix += 1;
  }

  usedSkus.add(candidate.toUpperCase());
  return candidate;
}

export interface PagedProductsResult {
  products: Produk[];
  total: number;
  lowStockCount: number;
  missingBuyPriceCount: number;
}

function normalizeProductRow(p: Produk): Produk {
  return {
    ...p,
    buy_price: Number(p.buy_price ?? 0),
    sell_price: Number(p.sell_price ?? 0),
    stock: Number(p.stock ?? 0),
    min_stock_alert: Number(p.min_stock_alert ?? 5),
    is_active: Boolean(p.is_active),
  };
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

  return {
    totalCount,
    duplicateMergedCount,
    totalBatches,
  };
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
