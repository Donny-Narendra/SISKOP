// File: src/services/purchaseInvoiceService.ts
// Domain service untuk pengelolaan Faktur Pembelian (Restock) dan Riwayat Pergerakan Stok Barang Masuk

import { apiFetch } from '../lib/apiClient';
import { markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import {
  getCachedMasterSnapshot,
  invalidateMasterCache,
  patchCachedProductRows,
  patchCachedPurchaseRows,
  syncPurchasesDeltaCache,
  type SyncedMasterLoadResult,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import type { Produk } from './koperasiService';
import { normalizeProductRow } from './productService';
import {
  formatCompactRegister,
  getNextCompactRegister,
  resolveValidDate,
} from '../utils/receiptGenerator';

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeInvoiceDate(invoiceDate?: string): string {
  const trimmed = (invoiceDate || '').trim();
  if (!trimmed) {
    return getLocalDateString();
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }
  return trimmed;
}

export function formatPurchaseInvoiceNumber(invoiceDate: string, seq: number): string {
  const normalizedDate = normalizeInvoiceDate(invoiceDate);
  const targetDate = resolveValidDate(normalizedDate);
  return formatCompactRegister('PB', seq, targetDate);
}

export interface RestockItem {
  id?: string;
  produkId: string;
  qty: number;
  hargaBeli: number;
  productSku?: string | null;
  productName?: string | null;
  productUnit?: string | null;
  subtotal?: number;
}

export interface FakturPembelian {
  id: string;
  noFaktur: string;
  tanggal: string;
  totalNilai: number;
  items: RestockItem[];
  supplierId?: string | null;
  supplierName?: string | null;
  paymentStatus?: string;
  notes?: string | null;
  createdAt?: string;
  updated_at?: string;
}

export interface PurchaseDeltaSyncOptions {
  forceFullRefresh?: boolean;
  forceDeltaCheck?: boolean;
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}

export interface RiwayatStok {
  id: string;
  tanggal: string;
  tipe: 'in' | 'out';
  qty: number;
  keterangan: string;
}

// In-memory fallback state untuk pengujian offline / kompatibilitas unit test
let mockFakturList: FakturPembelian[] = [];

export function getMockFakturList(): FakturPembelian[] {
  return mockFakturList;
}

export function setMockFakturList(list: FakturPembelian[]): void {
  mockFakturList = list;
}

export function normalizePurchaseRow(raw: any): FakturPembelian {
  const origin = peekDataOrigin(raw);
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const normalizedItems: RestockItem[] = rawItems.map((pi: any) => {
    const qty = Number(pi?.qty ?? 0);
    const hargaBeli = Number(pi?.buy_price ?? pi?.hargaBeli ?? 0);
    const item: RestockItem = {
      ...(pi?.id !== undefined ? { id: pi.id } : {}),
      produkId: String(pi?.product_id ?? pi?.produkId ?? ''),
      qty,
      hargaBeli,
    };
    if (pi?.product_sku !== undefined || pi?.productSku !== undefined) {
      item.productSku = (pi?.product_sku ?? pi?.productSku) ?? null;
    }
    if (pi?.product_name !== undefined || pi?.productName !== undefined) {
      item.productName = (pi?.product_name ?? pi?.productName) ?? null;
    }
    if (pi?.product_unit !== undefined || pi?.productUnit !== undefined) {
      item.productUnit = (pi?.product_unit ?? pi?.productUnit) ?? null;
    }
    if (pi?.subtotal !== undefined) {
      item.subtotal = Number(pi.subtotal ?? qty * hargaBeli);
    }
    return item;
  });

  const normalized: FakturPembelian = {
    id: String(raw?.id ?? ''),
    noFaktur: String(raw?.invoice_number ?? raw?.noFaktur ?? ''),
    tanggal: String(raw?.purchase_date ?? raw?.tanggal ?? ''),
    totalNilai: Number(raw?.total_amount ?? raw?.totalNilai ?? 0),
    items: normalizedItems,
  };

  if (raw?.supplier_id !== undefined || raw?.supplierId !== undefined) {
    normalized.supplierId = (raw?.supplier_id ?? raw?.supplierId) ?? null;
  }
  if (raw?.supplier_name !== undefined || raw?.supplierName !== undefined) {
    normalized.supplierName = (raw?.supplier_name ?? raw?.supplierName) ?? null;
  }
  if (raw?.payment_status !== undefined || raw?.paymentStatus !== undefined) {
    normalized.paymentStatus = String(raw?.payment_status ?? raw?.paymentStatus);
  }
  if (raw?.notes !== undefined) {
    normalized.notes = raw.notes ?? null;
  }
  if (raw?.created_at !== undefined || raw?.createdAt !== undefined) {
    normalized.createdAt = String(raw?.created_at ?? raw?.createdAt);
  }
  if (raw?.updated_at !== undefined) {
    normalized.updated_at = String(raw.updated_at);
  }

  if (origin) {
    markDataOrigin(normalized, origin, { deep: true });
  }
  return normalized;
}

export async function fetchFullPurchasesMeta(): Promise<{
  items: FakturPembelian[];
  syncVersion: number | null;
  serverMaxUpdatedAt: string | null;
}> {
  const res = await apiFetch<{
    purchases?: any[];
    sync_version?: number | null;
    server_max_updated_at?: string | null;
  }>('/api/products/stock-movements?mode=purchases', { method: 'GET' });

  return {
    items: (res?.purchases ?? []).map(normalizePurchaseRow),
    syncVersion: res?.sync_version ?? null,
    serverMaxUpdatedAt: res?.server_max_updated_at ?? null,
  };
}

export async function fetchPurchasesDelta(updatedAfter: string): Promise<{
  items: FakturPembelian[];
  delta: true;
  sync_version: number | null;
  server_max_updated_at: string | null;
}> {
  const res = await apiFetch<{
    items?: any[];
    purchases?: any[];
    delta?: boolean;
    sync_version?: number | null;
    server_max_updated_at?: string | null;
  }>(
    `/api/products/stock-movements?mode=purchases&updated_after=${encodeURIComponent(updatedAfter)}`,
    { method: 'GET' }
  );

  const rawItems = Array.isArray(res?.items)
    ? res.items
    : Array.isArray(res?.purchases)
      ? res.purchases
      : [];

  return {
    items: rawItems.map(normalizePurchaseRow),
    delta: true,
    sync_version: res?.sync_version ?? null,
    server_max_updated_at: res?.server_max_updated_at ?? null,
  };
}

export async function loadSyncedPurchaseHistory(
  options?: PurchaseDeltaSyncOptions
): Promise<SyncedMasterLoadResult<FakturPembelian[]>> {
  const result = await syncPurchasesDeltaCache<FakturPembelian>({
    fullFetcher: fetchFullPurchasesMeta,
    deltaFetcher: fetchPurchasesDelta,
    forceFullRefresh: options?.forceFullRefresh ?? options?.forceRefresh,
    forceDeltaCheck: options?.forceDeltaCheck,
    prefetchedVersions: options?.prefetchedVersions,
  });

  const outerOrigin =
    peekDataOrigin(result.data) ??
    (result.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE');

  const finalData = Array.isArray(result.data)
    ? result.data.map(normalizePurchaseRow)
    : [];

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

export async function getFakturPembelian(
  options?: PurchaseDeltaSyncOptions
): Promise<FakturPembelian[]> {
  try {
    const result = await loadSyncedPurchaseHistory(options);
    return result.data;
  } catch (err: any) {
    if (mockFakturList.length > 0) {
      return [...mockFakturList].sort(
        (a, b) => new Date(b.tanggal).getTime() - new Date(a.tanggal).getTime()
      );
    }
    throw new Error(`Gagal memuat faktur pembelian: ${err?.message || err}`);
  }
}

export async function catatRestockFakturWithDetails(
  faktur: Omit<FakturPembelian, 'id' | 'totalNilai'>
): Promise<{ faktur: FakturPembelian; updatedProducts: Produk[] }> {
  if (!faktur.noFaktur || faktur.noFaktur.trim() === '') {
    throw new Error('Nomor Faktur (noFaktur) harus diisi');
  }

  if (!faktur.items || !Array.isArray(faktur.items) || faktur.items.length === 0) {
    throw new Error('Faktur pembelian harus memiliki minimal satu item produk.');
  }

  const totalNilai = faktur.items.reduce((sum, item) => sum + item.qty * item.hargaBeli, 0);
  const purchaseDate = normalizeInvoiceDate(faktur.tanggal);

  const res = await apiFetch<{
    success: boolean;
    purchase_id?: string | null;
    invoice_number?: string;
    total_cost?: number;
    products?: Produk[];
    updated_products?: Produk[];
    purchase?: Record<string, unknown> | null;
  }>('/api/products/stock-movements', {
    method: 'POST',
    body: JSON.stringify({
      movement_type: 'purchase',
      create_purchase: true,
      invoice_number: faktur.noFaktur.trim(),
      supplier_invoice_number: faktur.noFaktur.trim(),
      purchase_date: purchaseDate,
      transaction_date: purchaseDate,
      items: faktur.items.map((item) => ({
        product_id: item.produkId,
        qty: item.qty,
        buy_price: item.hargaBeli,
        unit_cost: item.hargaBeli,
      })),
    }),
  });

  const rawProducts =
    Array.isArray(res?.updated_products) && res.updated_products.length > 0
      ? res.updated_products
      : Array.isArray(res?.products) && res.products.length > 0
        ? res.products
        : [];

  let updatedProducts: Produk[] = [];
  if (rawProducts.length > 0) {
    updatedProducts = rawProducts.map((p) => {
      const normalized = normalizeProductRow(p);
      markDataOrigin(normalized, 'D1_LIVE', { deep: true });
      return normalized;
    });
    await patchCachedProductRows<Produk>(updatedProducts);
  } else {
    await invalidateMasterCache('products');
  }

  const nowIso = new Date().toISOString();
  const savedFaktur: FakturPembelian = res?.purchase
    ? normalizePurchaseRow(res.purchase)
    : {
        ...faktur,
        id: res?.purchase_id || `faktur-${Date.now()}`,
        noFaktur: res?.invoice_number || faktur.noFaktur.trim(),
        tanggal: purchaseDate,
        totalNilai: Number(res?.total_cost ?? totalNilai),
        updated_at: nowIso,
      };

  markDataOrigin(savedFaktur, 'D1_LIVE', { deep: true });
  await patchCachedPurchaseRows<FakturPembelian>([savedFaktur], { prependNew: true });

  return {
    faktur: savedFaktur,
    updatedProducts,
  };
}

export async function catatRestockFaktur(
  faktur: Omit<FakturPembelian, 'id' | 'totalNilai'>
): Promise<FakturPembelian> {
  const res = await catatRestockFakturWithDetails(faktur);
  return res.faktur;
}

export async function getRiwayatStok(produkId: string): Promise<RiwayatStok[]> {
  try {
    const res = await apiFetch<{ movements?: any[] }>(
      `/api/products/stock-movements?product_id=${encodeURIComponent(produkId)}`,
      { method: 'GET' }
    );

    return (res.movements ?? []).map((m: any) => {
      const qtyIn = Number(m.qty_in || 0);
      const qtyOut = Number(m.qty_out || 0);
      const isOut = qtyOut > 0 && qtyIn === 0;
      return {
        id: String(m.id),
        tanggal: String(m.transaction_date || m.created_at || new Date().toISOString()),
        tipe: isOut ? 'out' : 'in',
        qty: isOut ? qtyOut : qtyIn || qtyOut,
        keterangan:
          m.notes ||
          (m.supplier_invoice_number
            ? `Restock (Faktur: ${m.supplier_invoice_number})`
            : m.reference_no || m.movement_type || 'Mutasi Stok'),
      };
    });
  } catch {
    const riwayat: RiwayatStok[] = [];
    mockFakturList.forEach((faktur) => {
      const item = faktur.items.find((i) => i.produkId === produkId);
      if (item) {
        riwayat.push({
          id: `riwayat-${faktur.id}`,
          tanggal: faktur.tanggal,
          tipe: 'in',
          qty: item.qty,
          keterangan: `Restock (Faktur: ${faktur.noFaktur})`,
        });
      }
    });
    return riwayat;
  }
}

async function resolvePurchaseInvoiceCandidates(
  knownPurchases?: ReadonlyArray<Pick<FakturPembelian, 'noFaktur'>>
): Promise<ReadonlyArray<Pick<FakturPembelian, 'noFaktur'>>> {
  if (Array.isArray(knownPurchases)) {
    return knownPurchases;
  }

  const cached = await getCachedMasterSnapshot<FakturPembelian[]>('purchases');
  if (cached && Array.isArray(cached.data)) {
    return cached.data;
  }

  try {
    return await getFakturPembelian();
  } catch {
    return mockFakturList;
  }
}

export async function generateNextPurchaseInvoiceNumber(
  invoiceDate: string,
  knownPurchases?: ReadonlyArray<Pick<FakturPembelian, 'noFaktur'>>
): Promise<string> {
  const normalizedDate = normalizeInvoiceDate(invoiceDate);
  const targetDate = resolveValidDate(normalizedDate);
  const purchases = await resolvePurchaseInvoiceCandidates(knownPurchases);

  return getNextCompactRegister(
    'PB',
    purchases.map((p) => p.noFaktur),
    targetDate
  );
}

export async function isPurchaseInvoiceNumberExists(
  invoiceNumber: string,
  knownPurchases?: ReadonlyArray<Pick<FakturPembelian, 'noFaktur'>>
): Promise<boolean> {
  const trimmed = invoiceNumber.trim();
  if (!trimmed) {
    return false;
  }

  const purchases = await resolvePurchaseInvoiceCandidates(knownPurchases);
  return purchases.some(
    (p) => (p.noFaktur ?? '').trim().toLowerCase() === trimmed.toLowerCase()
  );
}

