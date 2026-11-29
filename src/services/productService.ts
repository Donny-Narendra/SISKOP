import { supabase } from '../lib/supabaseClient';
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
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: boolean;
  updated_at: string;
}

/**
 * Mengambil seluruh baris produk dari public.products menggunakan paged fetching
 * agar tidak terpotong batas max_rows = 1000 pada PostgREST.
 */
export async function fetchAllProductsPaged(): Promise<Produk[]> {
  const PAGE_SIZE = 1000;
  const allProducts: Produk[] = [];
  let from = 0;

  while (true) {
    const { data, error } = await supabase
      .from('products')
      .select('*')
      .order('name', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) {
      console.error('Error fetching paged products:', error);
      throw new Error(`Gagal mengambil data produk: ${error.message}`);
    }

    const rows = (data ?? []) as Produk[];
    allProducts.push(...rows);

    if (rows.length < PAGE_SIZE) {
      break;
    }
    from += PAGE_SIZE;
  }

  return allProducts;
}

/**
 * Mengimpor produk dari baris Excel dengan deduplikasi SKU dan chunked upsert
 * (maksimal 100 baris per batch) berbasis onConflict: 'sku'.
 * Tidak menyertakan category_id agar kategori produk lama yang sudah diatur admin tetap terjaga.
 */
export async function importProductsFromExcel(
  rows: ImportExcelProductRow[],
  onProgress?: (progress: ImportProgress) => void
): Promise<ImportProductsResult> {
  const uniqueMap = new Map<string, ProductUpsertPayload>();
  let duplicateMergedCount = 0;
  const nowIso = new Date().toISOString();

  for (const row of rows) {
    const sku = String(row.sku ?? '').trim();
    const name = String(row.nama_produk ?? row.name ?? '').trim();
    if (!sku || !name) continue;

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
    }

    uniqueMap.set(key, payload);
  }

  const uniqueProducts = Array.from(uniqueMap.values());
  const totalCount = uniqueProducts.length;
  if (totalCount === 0) {
    return { totalCount: 0, duplicateMergedCount, totalBatches: 0 };
  }

  // Pisahkan baris yang memiliki category_id dan yang tidak agar PostgREST
  // tidak mengisi null secara otomatis pada baris yang tidak menyertakan category_id.
  const withCategory = uniqueProducts.filter((p) => p.category_id !== undefined);
  const withoutCategory = uniqueProducts.filter((p) => p.category_id === undefined);

  const CHUNK_SIZE = 100;
  const groups = [withCategory, withoutCategory].filter((g) => g.length > 0);
  const totalBatches = groups.reduce((acc, g) => acc + Math.ceil(g.length / CHUNK_SIZE), 0);

  let currentBatch = 0;
  let processedCount = 0;

  for (const group of groups) {
    const groupBatches = Math.ceil(group.length / CHUNK_SIZE);
    for (let i = 0; i < groupBatches; i++) {
      currentBatch += 1;
      const batch = group.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      processedCount = Math.min(processedCount + batch.length, totalCount);

      onProgress?.({
        currentBatch,
        totalBatches,
        processedCount,
        totalCount,
      });

      const { error } = await supabase
        .from('products')
        .upsert(batch, { onConflict: 'sku' });

      if (error) {
        throw new Error(`Gagal pada batch ${currentBatch}/${totalBatches}: ${error.message}`);
      }
    }
  }

  return {
    totalCount,
    duplicateMergedCount,
    totalBatches,
  };
}

/**
 * Mereset stok seluruh produk di tabel public.products menjadi 0.
 */
export async function resetAllProductStockToZero(): Promise<void> {
  await bulkSetAllProductStock(0);
}

/**
 * Menghapus seluruh data produk dari tabel public.products secara bertahap (chunked).
 * Melempar error yang jelas jika ada produk yang masih terikat riwayat transaksi.
 */
export async function deleteAllProductsInventory(): Promise<number> {
  const allProducts = await fetchAllProductsPaged();
  if (allProducts.length === 0) return 0;

  const CHUNK_SIZE = 100;
  let deletedCount = 0;

  for (let i = 0; i < allProducts.length; i += CHUNK_SIZE) {
    const ids = allProducts.slice(i, i + CHUNK_SIZE).map((p) => p.id);
    const { error } = await supabase
      .from('products')
      .delete()
      .in('id', ids);

    if (error) {
      if (error.code === '23503' || error.message.toLowerCase().includes('foreign key')) {
        throw new Error(
          'Sebagian produk tidak dapat dihapus karena sudah memiliki riwayat transaksi/mutasi stok. Gunakan opsi "Reset Stok ke 0" atau lakukan Reset Data Transaksional terlebih dahulu.'
        );
      }
      throw new Error(`Gagal menghapus produk inventory: ${error.message}`);
    }
    deletedCount += ids.length;
  }

  return deletedCount;
}

/**
 * Memperbarui stok seluruh produk di tabel public.products menjadi targetStock (default 100)
 * untuk keperluan uji coba katalog, POS kasir, retur pembelian, dan mutasi gudang.
 */
export async function bulkSetAllProductStock(targetStock: number = 100): Promise<void> {
  const { error } = await supabase
    .from('products')
    .update({
      stock: targetStock,
      updated_at: new Date().toISOString(),
    })
    .not('id', 'is', null);

  if (error) throw error;
}

/**
 * Memperbarui harga jual produk (sell_price) langsung dari kasir POS
 * serta mencatat perubahan harga tersebut ke tabel public.audit_logs (best-effort).
 */
export async function updateProductSellPriceFromPos(
  productId: string,
  newSellPrice: number,
  oldSellPrice: number,
  userId?: string
): Promise<void> {
  const validPrice = Math.max(0, Math.round(Number(newSellPrice) || 0));

  const { error } = await supabase
    .from('products')
    .update({
      sell_price: validPrice,
      updated_at: new Date().toISOString(),
    })
    .eq('id', productId);

  if (error) throw error;

  const validPerformerId =
    userId && userId !== '00000000-0000-0000-0000-000000000000' ? userId : null;

  // Catat jejak perubahan harga ke audit_logs (best-effort)
  try {
    const { error: auditError } = await supabase.from('audit_logs').insert({
      table_name: 'products',
      record_id: productId,
      entity_name: 'products',
      entity_id: productId,
      action: 'UPDATE_SELL_PRICE_POS',
      old_data: { sell_price: oldSellPrice },
      new_data: { sell_price: validPrice },
      performed_by: validPerformerId,
      notes: `Perubahan harga jual langsung dari kasir POS: Rp ${oldSellPrice.toLocaleString('id-ID')} -> Rp ${validPrice.toLocaleString('id-ID')}`,
    });
    if (auditError) {
      console.warn('Audit log update harga POS dilewati:', auditError);
    }
  } catch (auditErr) {
    console.warn('Audit log update harga POS dilewati:', auditErr);
  }
}
