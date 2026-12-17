import { apiFetch } from '../lib/apiClient';
import { markDataOrigin } from '../utils/dataOrigin';
import { registerMasterSyncCacheClearer } from '../utils/masterSyncCache';
import { loadSyncedProductsCatalog } from './productService';

export type MutationType =
  | 'KELUAR_PENJUALAN'
  | 'MASUK_PEMBELIAN'
  | 'KELUAR_RETUR'
  | 'MASUK_KLAIM_PENGGANTI'
  | 'PENYESUAIAN_OPNAME';

export interface InventoryMutation {
  mutation_id: string;
  mutation_date: string;
  product_id: string;
  mutation_type: MutationType;
  type_label: string;
  reference_number: string;
  qty_in: number;
  qty_out: number;
  unit_price: number;
  notes: string;
  product_name?: string;
  sku?: string;
  unit?: string;
  balance_after?: number;
}

export interface MutationFilter {
  startDate: string;
  endDate: string;
  productId?: string;
  mutationType?: string;
  search?: string;
  forceRefresh?: boolean;
}

export interface MutationKPISummary {
  totalMasuk: number;
  totalKeluar: number;
  netPerubahan: number;
  totalNilaiMasuk: number;
  totalNilaiKeluar: number;
  totalTransaksi: number;
}

export interface ProductStockLedger {
  productId: string;
  productName: string;
  sku: string;
  unit: string;
  currentStock: number;
  initialBalance: number;
  finalBalance: number;
  mutations: InventoryMutation[];
  kpi: MutationKPISummary;
}

export interface ProductOption {
  id: string;
  name: string;
  sku?: string;
  unit?: string;
  stock?: number;
}

interface MutationsApiResponse {
  products?: ProductOption[];
  mutations?: InventoryMutation[];
  kpi?: MutationKPISummary;
  product?: ProductOption | null;
  initialBalance?: number;
  finalBalance?: number;
}

// ─── Default In-Memory Mock Data for Offline Resilience & Unit Testing ──────────

const INITIAL_MOCK_PRODUCTS: ProductOption[] = [
  { id: 'prod-1', name: 'Beras Premium 5kg', sku: 'BRS-01', unit: 'karung', stock: 40 },
  { id: 'prod-2', name: 'Minyak Goreng 2L', sku: 'MYK-02', unit: 'pouch', stock: 55 },
  { id: 'prod-3', name: 'Gula Pasir 1kg', sku: 'GLA-03', unit: 'kg', stock: 30 },
  { id: 'prod-4', name: 'Kopi Bubuk 250g', sku: 'KOP-04', unit: 'bungkus', stock: 15 },
];

const INITIAL_MOCK_MUTATIONS: InventoryMutation[] = [
  {
    mutation_id: 'mut-1',
    mutation_date: '2026-10-01T08:30:00.000Z',
    product_id: 'prod-1',
    product_name: 'Beras Premium 5kg',
    sku: 'BRS-01',
    unit: 'karung',
    mutation_type: 'MASUK_PEMBELIAN',
    type_label: 'Restock Pembelian',
    reference_number: 'PO-202610-001',
    qty_in: 50,
    qty_out: 0,
    unit_price: 65000,
    notes: 'Restock Pembelian - Faktur: PO-202610-001',
  },
  {
    mutation_id: 'mut-2',
    mutation_date: '2026-10-05T10:15:00.000Z',
    product_id: 'prod-1',
    product_name: 'Beras Premium 5kg',
    sku: 'BRS-01',
    unit: 'karung',
    mutation_type: 'KELUAR_PENJUALAN',
    type_label: 'Penjualan Kasir',
    reference_number: 'SL-20261005-001',
    qty_in: 0,
    qty_out: 12,
    unit_price: 75000,
    notes: 'Penjualan Kasir - SL-20261005-001',
  },
  {
    mutation_id: 'mut-3',
    mutation_date: '2026-10-10T14:00:00.000Z',
    product_id: 'prod-1',
    product_name: 'Beras Premium 5kg',
    sku: 'BRS-01',
    unit: 'karung',
    mutation_type: 'KELUAR_RETUR',
    type_label: 'Retur ke Supplier',
    reference_number: 'RET/202610/0001',
    qty_in: 0,
    qty_out: 3,
    unit_price: 65000,
    notes: 'Retur ke Supplier - RET/202610/0001 (Kemasan Rusak)',
  },
  {
    mutation_id: 'mut-4',
    mutation_date: '2026-10-15T09:30:00.000Z',
    product_id: 'prod-1',
    product_name: 'Beras Premium 5kg',
    sku: 'BRS-01',
    unit: 'karung',
    mutation_type: 'MASUK_KLAIM_PENGGANTI',
    type_label: 'Penerimaan Klaim Pengganti',
    reference_number: 'RET/202610/0001',
    qty_in: 3,
    qty_out: 0,
    unit_price: 65000,
    notes: 'Penerimaan Fisik Pengganti Retur - RET/202610/0001',
  },
  {
    mutation_id: 'mut-5',
    mutation_date: '2026-10-18T11:20:00.000Z',
    product_id: 'prod-2',
    product_name: 'Minyak Goreng 2L',
    sku: 'MYK-02',
    unit: 'pouch',
    mutation_type: 'MASUK_PEMBELIAN',
    type_label: 'Restock Pembelian',
    reference_number: 'PO-202610-002',
    qty_in: 60,
    qty_out: 0,
    unit_price: 28000,
    notes: 'Restock Pembelian - Faktur: PO-202610-002',
  },
  {
    mutation_id: 'mut-6',
    mutation_date: '2026-10-22T15:45:00.000Z',
    product_id: 'prod-2',
    product_name: 'Minyak Goreng 2L',
    sku: 'MYK-02',
    unit: 'pouch',
    mutation_type: 'KELUAR_PENJUALAN',
    type_label: 'Penjualan Kasir',
    reference_number: 'SL-20261022-008',
    qty_in: 0,
    qty_out: 15,
    unit_price: 32000,
    notes: 'Penjualan Kasir - SL-20261022-008',
  },
  {
    mutation_id: 'mut-7',
    mutation_date: '2026-10-25T13:10:00.000Z',
    product_id: 'prod-3',
    product_name: 'Gula Pasir 1kg',
    sku: 'GLA-03',
    unit: 'kg',
    mutation_type: 'MASUK_PEMBELIAN',
    type_label: 'Restock Pembelian',
    reference_number: 'PO-202610-003',
    qty_in: 30,
    qty_out: 0,
    unit_price: 13000,
    notes: 'Restock Pembelian - Faktur: PO-202610-003',
  },
];

let mockProducts: ProductOption[] = INITIAL_MOCK_PRODUCTS.map(p => ({ ...p }));
let mockInventoryMutations: InventoryMutation[] = INITIAL_MOCK_MUTATIONS.map(m => ({ ...m }));

export function setMockProducts(products: ProductOption[]): void {
  mockProducts = products.map(p => ({ ...p }));
}

export function getMockProducts(): ProductOption[] {
  return mockProducts.map(p => ({ ...p }));
}

export function setMockInventoryMutations(mutations: InventoryMutation[]): void {
  mockInventoryMutations = mutations.map(m => ({ ...m }));
}

export function getMockInventoryMutations(): InventoryMutation[] {
  return mockInventoryMutations.map(m => ({ ...m }));
}

export function resetInventoryMutationMockState(): void {
  mockProducts = INITIAL_MOCK_PRODUCTS.map(p => ({ ...p }));
  mockInventoryMutations = INITIAL_MOCK_MUTATIONS.map(m => ({ ...m }));
  clearInventoryMutationCache();
}

// ─── Period Cache (15s Cooldown, LRU max 12) ──────────────────────────────────

const INVENTORY_MUTATION_CACHE_COOLDOWN_MS = 15_000;
const INVENTORY_MUTATION_CACHE_MAX_ENTRIES = 12;

interface CachedPeriodPayload {
  fetchedAt: number;
  mutations: InventoryMutation[];
  product: ProductOption | null;
  initialBalance: number;
  finalBalance: number;
}

const periodMutationCache = new Map<string, CachedPeriodPayload>();

function buildPeriodCacheKey(
  startDate: string,
  endDate: string,
  productId?: string,
  initialBalanceOverride?: number
): string {
  const pid = productId && productId !== 'all' ? productId : 'all';
  const overridePart = initialBalanceOverride !== undefined ? `_ov${initialBalanceOverride}` : '';
  return `${startDate || ''}_${endDate || ''}_${pid}${overridePart}`;
}

function setPeriodCacheEntry(key: string, entry: CachedPeriodPayload): void {
  if (periodMutationCache.has(key)) {
    periodMutationCache.delete(key);
  }
  periodMutationCache.set(key, entry);
  while (periodMutationCache.size > INVENTORY_MUTATION_CACHE_MAX_ENTRIES) {
    const oldestKey = periodMutationCache.keys().next().value;
    if (oldestKey !== undefined) {
      periodMutationCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

export function clearInventoryMutationCache(): void {
  periodMutationCache.clear();
}

registerMasterSyncCacheClearer(clearInventoryMutationCache);

/**
 * Filter mutasi berdasarkan `mutationType` & `search` 100% di memori browser (0 request D1)
 * sambil mempertahankan tanda DataOrigin pada masing-masing baris.
 */
export function filterInventoryMutationsLocally(
  sourceMutations: InventoryMutation[],
  filters: { mutationType?: string; search?: string }
): { mutations: InventoryMutation[]; kpi: MutationKPISummary } {
  let filtered = sourceMutations;
  if (filters.mutationType && filters.mutationType !== 'all') {
    filtered = filtered.filter((m) => m.mutation_type === filters.mutationType);
  }
  const search = (filters.search || '').trim().toLowerCase();
  if (search) {
    filtered = filtered.filter(
      (m) =>
        (m.reference_number && m.reference_number.toLowerCase().includes(search)) ||
        (m.product_name && m.product_name.toLowerCase().includes(search)) ||
        (m.sku && m.sku.toLowerCase().includes(search)) ||
        (m.notes && m.notes.toLowerCase().includes(search)) ||
        (m.type_label && m.type_label.toLowerCase().includes(search))
    );
  }
  return {
    mutations: filtered,
    kpi: calculateKPISummary(filtered),
  };
}

export function shouldFallback(e: any): boolean {
  if (!e) return false;
  const status = Number(e.status || 0);
  const code = String(e.code || '');
  const msg = String(e.message || '').toLowerCase();
  return (
    status === 404 ||
    status === 502 ||
    status === 503 ||
    code === '42P01' ||
    code === '42703' ||
    code === '42883' ||
    code === '42725' ||
    code === '22P02' ||
    msg.includes('schema cache') ||
    msg.includes('no such table') ||
    msg.includes('fetch') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('not found') ||
    msg.includes('does not exist') ||
    msg.includes('v_inventory_mutations') ||
    msg.includes('mock')
  );
}

// ─── Helper Functions ──────────────────────────────────────────────────────────

export function parseDateBoundary(dateStr?: string, isEnd = false): Date {
  if (!dateStr) {
    return isEnd ? new Date('9999-12-31T23:59:59.999Z') : new Date('1970-01-01T00:00:00.000Z');
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return new Date(`${dateStr}T${isEnd ? '23:59:59.999Z' : '00:00:00.000Z'}`);
  }
  return new Date(dateStr);
}

export function calculateKPISummary(mutations: InventoryMutation[]): MutationKPISummary {
  let totalMasuk = 0;
  let totalKeluar = 0;
  let totalNilaiMasuk = 0;
  let totalNilaiKeluar = 0;

  for (const m of mutations) {
    const qtyIn = Number(m.qty_in) || 0;
    const qtyOut = Number(m.qty_out) || 0;
    const price = Number(m.unit_price) || 0;

    totalMasuk += qtyIn;
    totalKeluar += qtyOut;
    totalNilaiMasuk += qtyIn * price;
    totalNilaiKeluar += qtyOut * price;
  }

  return {
    totalMasuk,
    totalKeluar,
    netPerubahan: totalMasuk - totalKeluar,
    totalNilaiMasuk,
    totalNilaiKeluar,
    totalTransaksi: mutations.length,
  };
}

// ─── Core Service Methods ──────────────────────────────────────────────────────

/**
 * Mengambil daftar produk singkat untuk dropdown filter di antarmuka laporan mutasi.
 * Menggunakan shared `masterSyncCache('products')` via `loadSyncedProductsCatalog()`
 * agar tidak memindai 1.360 baris produk di D1 setiap kali halaman dibuka.
 */
export async function getAllProductsForFilter(options?: {
  forceRefresh?: boolean;
}): Promise<ProductOption[]> {
  try {
    const result = await loadSyncedProductsCatalog({
      forceRefresh: options?.forceRefresh,
    });
    const catalog = result?.data;
    if (!Array.isArray(catalog) || catalog.length === 0) {
      return getMockProducts();
    }

    return catalog
      .map((p) => ({
        id: p.id,
        name: p.name,
        sku: p.sku || undefined,
        stock: Number(p.stock) || 0,
        unit: p.unit || 'pcs',
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'id-ID'));
  } catch (err: any) {
    if (!shouldFallback(err)) {
      console.warn('[inventoryMutationService] getAllProductsForFilter fallback:', err?.message || err);
    }
    return getMockProducts();
  }
}

async function fetchOrGetCachedPeriodMutations(params: {
  startDate: string;
  endDate: string;
  productId?: string;
  mode: 'mutations' | 'ledger';
  forceRefresh?: boolean;
  initialBalanceOverride?: number;
}): Promise<{
  mutations: InventoryMutation[];
  product: ProductOption | null;
  initialBalance: number;
  finalBalance: number;
  fromCache: boolean;
} | null> {
  const { startDate, endDate, productId, mode, forceRefresh, initialBalanceOverride } = params;
  const scopedProductId = productId && productId !== 'all' ? productId : undefined;
  const cacheKey = buildPeriodCacheKey(startDate, endDate, scopedProductId, initialBalanceOverride);

  if (!forceRefresh) {
    const cached = periodMutationCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < INVENTORY_MUTATION_CACHE_COOLDOWN_MS) {
      // Refresh LRU position
      periodMutationCache.delete(cacheKey);
      periodMutationCache.set(cacheKey, cached);
      const tagged = cached.mutations.map((item) =>
        markDataOrigin({ ...item }, 'INDEXEDDB_CACHE')
      );
      return {
        mutations: tagged,
        product: cached.product ? { ...cached.product } : null,
        initialBalance: cached.initialBalance,
        finalBalance: cached.finalBalance,
        fromCache: true,
      };
    }
  }

  const queryParams = new URLSearchParams({
    mode: scopedProductId ? 'ledger' : mode,
  });
  if (scopedProductId) {
    queryParams.set('product_id', scopedProductId);
  }
  queryParams.set('start_date', startDate || '');
  queryParams.set('end_date', endDate || '');
  if (initialBalanceOverride !== undefined) {
    queryParams.set('initial_balance_override', String(initialBalanceOverride));
  }

  const res = await apiFetch<MutationsApiResponse>(
    `/api/products/mutations?${queryParams.toString()}`
  );
  if (!res || !Array.isArray(res.mutations)) {
    return null;
  }

  const product: ProductOption | null = res.product
    ? {
        id: res.product.id,
        name: res.product.name,
        sku: res.product.sku || '-',
        unit: res.product.unit || 'pcs',
        stock: Number(res.product.stock) || 0,
      }
    : scopedProductId
      ? {
          id: scopedProductId,
          name: `Produk ${scopedProductId}`,
          sku: '-',
          unit: 'pcs',
          stock: 0,
        }
      : null;

  const initialBalance =
    initialBalanceOverride !== undefined
      ? initialBalanceOverride
      : Number(res.initialBalance ?? 0);

  let running = initialBalance;
  const normalized: InventoryMutation[] = res.mutations.map((item) => {
    const qtyIn = Number(item.qty_in) || 0;
    const qtyOut = Number(item.qty_out) || 0;
    if (scopedProductId) {
      running =
        item.balance_after !== undefined
          ? Number(item.balance_after)
          : running + qtyIn - qtyOut;
    }

    return {
      mutation_id: String(item.mutation_id),
      mutation_date: item.mutation_date,
      product_id: item.product_id,
      mutation_type: item.mutation_type as MutationType,
      type_label: item.type_label || item.mutation_type,
      reference_number: item.reference_number || '-',
      qty_in: qtyIn,
      qty_out: qtyOut,
      unit_price: Number(item.unit_price) || 0,
      notes: item.notes || '',
      product_name: item.product_name || product?.name || `Produk ${item.product_id}`,
      sku: item.sku || product?.sku || '-',
      unit: item.unit || product?.unit || 'pcs',
      balance_after: scopedProductId
        ? running
        : item.balance_after !== undefined
          ? Number(item.balance_after)
          : undefined,
    };
  });

  const finalBalance =
    res.finalBalance !== undefined ? Number(res.finalBalance) : scopedProductId ? running : 0;

  setPeriodCacheEntry(cacheKey, {
    fetchedAt: Date.now(),
    mutations: normalized.map((item) => ({ ...item })),
    product: product ? { ...product } : null,
    initialBalance,
    finalBalance,
  });

  return {
    mutations: normalized.map((item) => markDataOrigin({ ...item }, 'D1_LIVE')),
    product,
    initialBalance,
    finalBalance,
    fromCache: false,
  };
}

/**
 * Mengambil mutasi inventori berdasarkan filter (rentang tanggal, tipe mutasi, produk, & teks pencarian).
 * Rentang tanggal + produk di-cache 15 detik; filter `mutationType` & `search` dijalankan 100% di memori.
 */
export async function getInventoryMutations(filters: MutationFilter): Promise<{
  mutations: InventoryMutation[];
  kpi: MutationKPISummary;
}> {
  const startDate = parseDateBoundary(filters.startDate, false);
  const endDate = parseDateBoundary(filters.endDate, true);

  try {
    const periodData = await fetchOrGetCachedPeriodMutations({
      startDate: filters.startDate || '',
      endDate: filters.endDate || '',
      productId: filters.productId,
      mode: 'mutations',
      forceRefresh: filters.forceRefresh,
    });
    if (!periodData) {
      return getMockInventoryMutationsWithFilter(filters, startDate, endDate);
    }

    return filterInventoryMutationsLocally(periodData.mutations, {
      mutationType: filters.mutationType,
      search: filters.search,
    });
  } catch (err: any) {
    if (!shouldFallback(err)) {
      console.warn('[inventoryMutationService] getInventoryMutations fallback:', err?.message || err);
    }
    return getMockInventoryMutationsWithFilter(filters, startDate, endDate);
  }
}

/**
 * Filter mock data secara in-memory untuk ketahanan offline dan vitest testing.
 */
function getMockInventoryMutationsWithFilter(
  filters: MutationFilter,
  startDate: Date,
  endDate: Date
): { mutations: InventoryMutation[]; kpi: MutationKPISummary } {
  const productMap = new Map<string, ProductOption>(
    mockProducts.map(p => [p.id, p])
  );

  let filtered = mockInventoryMutations.filter(m => {
    const mTime = new Date(m.mutation_date).getTime();
    if (mTime < startDate.getTime() || mTime > endDate.getTime()) {
      return false;
    }
    if (filters.productId && filters.productId !== 'all' && m.product_id !== filters.productId) {
      return false;
    }
    if (filters.mutationType && filters.mutationType !== 'all' && m.mutation_type !== filters.mutationType) {
      return false;
    }
    return true;
  });

  // Enrich mock data dengan nama produk & SKU
  filtered = filtered.map(item => {
    const prod = productMap.get(item.product_id);
    return {
      ...item,
      product_name: prod?.name || item.product_name || 'Produk ' + item.product_id,
      sku: prod?.sku || item.sku || '-',
      unit: prod?.unit || item.unit || 'pcs',
    };
  });

  // Urutkan kronologis
  filtered.sort((a, b) => new Date(a.mutation_date).getTime() - new Date(b.mutation_date).getTime());

  // Terapkan pencarian teks jika ada
  const search = (filters.search || '').trim().toLowerCase();
  if (search) {
    filtered = filtered.filter(m =>
      (m.reference_number && m.reference_number.toLowerCase().includes(search)) ||
      (m.product_name && m.product_name.toLowerCase().includes(search)) ||
      (m.sku && m.sku.toLowerCase().includes(search)) ||
      (m.notes && m.notes.toLowerCase().includes(search)) ||
      (m.type_label && m.type_label.toLowerCase().includes(search))
    );
  }

  // Hitung running balance
  if (filters.productId && filters.productId !== 'all') {
    const priorMutations = mockInventoryMutations.filter(m => {
      const mTime = new Date(m.mutation_date).getTime();
      return m.product_id === filters.productId && mTime < startDate.getTime();
    });
    const initialBalance = priorMutations.reduce(
      (acc, m) => acc + (Number(m.qty_in) || 0) - (Number(m.qty_out) || 0),
      0
    );

    let running = initialBalance;
    filtered = filtered.map(item => {
      running = running + item.qty_in - item.qty_out;
      return {
        ...item,
        balance_after: running,
      };
    });
  } else {
    const productBalanceMap = new Map<string, number>();
    filtered = filtered.map(item => {
      const prev = productBalanceMap.get(item.product_id) || 0;
      const next = prev + item.qty_in - item.qty_out;
      productBalanceMap.set(item.product_id, next);
      return {
        ...item,
        balance_after: next,
      };
    });
  }

  const kpi = calculateKPISummary(filtered);

  return {
    mutations: filtered,
    kpi,
  };
}

/**
 * Mengambil buku besar kartu stok individual per produk (Product Stock Ledger).
 * Mengembalikan saldo awal (sebelum periode), saldo akhir, akumulasi running balance per baris, dan ringkasan KPI.
 */
export async function getProductStockLedger(
  productId: string,
  startDateStr: string,
  endDateStr: string,
  initialBalanceOverride?: number,
  options?: { forceRefresh?: boolean }
): Promise<ProductStockLedger> {
  const startDate = parseDateBoundary(startDateStr, false);
  const endDate = parseDateBoundary(endDateStr, true);

  try {
    const periodData = await fetchOrGetCachedPeriodMutations({
      startDate: startDateStr,
      endDate: endDateStr,
      productId,
      mode: 'ledger',
      forceRefresh: options?.forceRefresh,
      initialBalanceOverride,
    });
    if (!periodData) {
      return getMockProductStockLedger(productId, startDate, endDate, initialBalanceOverride);
    }

    const product: ProductOption = periodData.product || {
      id: productId,
      name: `Produk ${productId}`,
      sku: '-',
      unit: 'pcs',
      stock: 0,
    };

    return {
      productId,
      productName: product.name,
      sku: product.sku || '-',
      unit: product.unit || 'pcs',
      currentStock: Number(product.stock) || 0,
      initialBalance: periodData.initialBalance,
      finalBalance: periodData.finalBalance,
      mutations: periodData.mutations,
      kpi: calculateKPISummary(periodData.mutations),
    };
  } catch (err: any) {
    if (!shouldFallback(err)) {
      console.warn('[inventoryMutationService] getProductStockLedger fallback:', err?.message || err);
    }
    return getMockProductStockLedger(productId, startDate, endDate, initialBalanceOverride);
  }
}

/**
 * Menghitung ProductStockLedger dari data mock in-memory
 */
function getMockProductStockLedger(
  productId: string,
  startDate: Date,
  endDate: Date,
  initialBalanceOverride?: number
): ProductStockLedger {
  const prod = mockProducts.find(p => p.id === productId) || {
    id: productId,
    name: 'Produk ' + productId,
    sku: '-',
    unit: 'pcs',
    stock: 0,
  };

  let initialBalance = 0;
  if (initialBalanceOverride !== undefined) {
    initialBalance = initialBalanceOverride;
  } else {
    const priorMutations = mockInventoryMutations.filter(m => {
      const mTime = new Date(m.mutation_date).getTime();
      return m.product_id === productId && mTime < startDate.getTime();
    });
    initialBalance = priorMutations.reduce(
      (acc, m) => acc + (Number(m.qty_in) || 0) - (Number(m.qty_out) || 0),
      0
    );
  }

  const periodMutations = mockInventoryMutations.filter(m => {
    const mTime = new Date(m.mutation_date).getTime();
    return m.product_id === productId && mTime >= startDate.getTime() && mTime <= endDate.getTime();
  });

  periodMutations.sort((a, b) => new Date(a.mutation_date).getTime() - new Date(b.mutation_date).getTime());

  let running = initialBalance;
  const mutationsWithBalance: InventoryMutation[] = periodMutations.map(m => {
    const qtyIn = Number(m.qty_in) || 0;
    const qtyOut = Number(m.qty_out) || 0;
    running = running + qtyIn - qtyOut;

    return {
      ...m,
      product_name: prod.name,
      sku: prod.sku || '-',
      unit: prod.unit || 'pcs',
      balance_after: running,
    };
  });

  const finalBalance = running;
  const kpi = calculateKPISummary(mutationsWithBalance);

  return {
    productId,
    productName: prod.name,
    sku: prod.sku || '-',
    unit: prod.unit || 'pcs',
    currentStock: Number(prod.stock) || 0,
    initialBalance,
    finalBalance,
    mutations: mutationsWithBalance,
    kpi,
  };
}
