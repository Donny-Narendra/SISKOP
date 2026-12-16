import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

import { apiFetch } from '../lib/apiClient';
import { getDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import * as masterSyncCache from '../utils/masterSyncCache';
import {
  clearAllMasterSyncCache,
  getCachedMasterIfFresh,
  VERSION_CHECK_COOLDOWN_MS,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';
import type { Produk } from './koperasiService';
import {
  adjustStock,
  bulkSetAllProductStock,
  bulkSetStock,
  createProduct,
  createStockMovement,
  deleteAllProductsInventory,
  deleteProduct,
  fetchAllProductsPaged,
  getSyncedPosCatalog,
  getSyncedProducts,
  importProductsChunked,
  importProductsFromExcel,
  loadSyncedProductsCatalog,
  resetAllProductStockToZero,
  updateProduct,
  updateProductSellPriceFromPos,
} from './productService';
import { catatRestockFaktur } from './purchaseInvoiceService';

const mockedApiFetch = vi.mocked(apiFetch);

function makeVersionsResponse(versions: Record<string, number>): Response {
  const updatedAt: Record<string, string> = {};
  for (const key of Object.keys(versions)) {
    updatedAt[key] = '2026-12-12T04:00:00.000Z';
  }
  return new Response(JSON.stringify({ versions, updatedAt }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeProduct(overrides: Partial<Produk> = {}): Produk {
  return {
    id: 'prod-1',
    sku: 'SKU-001',
    name: 'Kopi Susu',
    category_id: 'cat-1',
    category_name: 'Minuman',
    unit: 'pcs',
    buy_price: 4000,
    sell_price: 6000,
    stock: 15,
    min_stock_alert: 5,
    is_active: true,
    ...overrides,
  };
}

describe('productService - synced POS catalog & bulk invalidations', () => {
  let serverVersions: Record<string, number>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockedApiFetch.mockReset();
    await clearAllMasterSyncCache();

    serverVersions = { products: 1 };
    fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/sync/versions')) {
        return makeVersionsResponse(serverVersions);
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('getSyncedProducts & getSyncedPosCatalog', () => {
    it('performs cold fetch via GET /api/products, caches full dataset under products, and filters active & in-stock items in memory', async () => {
      const rawProducts = [
        makeProduct({
          id: 'p-active',
          sku: 'SKU-ACT',
          name: 'Teh Botol',
          stock: '12' as unknown as number,
          buy_price: '2500' as unknown as number,
          sell_price: '4000' as unknown as number,
          min_stock_alert: '3' as unknown as number,
          is_active: 1 as unknown as boolean,
        }),
        makeProduct({
          id: 'p-inactive',
          sku: 'SKU-OFF',
          name: 'Produk Nonaktif',
          stock: 10,
          is_active: false,
        }),
        makeProduct({
          id: 'p-zero-stock',
          sku: 'SKU-ZERO',
          name: 'Stok Habis',
          stock: 0,
          is_active: true,
        }),
        makeProduct({
          id: 'p-neg-stock',
          sku: 'SKU-NEG',
          name: 'Stok Minus',
          stock: -2,
          is_active: true,
        }),
      ];

      mockedApiFetch.mockResolvedValueOnce({ products: rawProducts });

      const metaEvents: SyncMetadata[] = [];
      const posResult = await getSyncedPosCatalog({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });

      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(mockedApiFetch).toHaveBeenCalledWith('/api/products', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/sync/versions?tables=products',
        expect.objectContaining({ method: 'GET' })
      );

      expect(posResult.source).toBe('network');
      expect(posResult.version).toBe(1);
      expect(posResult.data).toHaveLength(1);
      expect(posResult.data[0]).toMatchObject({
        id: 'p-active',
        sku: 'SKU-ACT',
        stock: 12,
        buy_price: 2500,
        sell_price: 4000,
        min_stock_alert: 3,
        is_active: true,
      });
      expect(metaEvents).toHaveLength(1);
      expect(metaEvents[0]).toMatchObject({ version: 1, source: 'network' });

      // Full dataset (all 4 products) remains cached under 'products' without partial overwrite
      const rawCached = await getCachedMasterIfFresh<Produk[]>('products', 1);
      expect(rawCached?.data).toHaveLength(4);

      const allSynced = await getSyncedProducts();
      expect(allSynced.source).toBe('cache');
      expect(allSynced.data.map((p) => p.id)).toEqual([
        'p-active',
        'p-inactive',
        'p-zero-stock',
        'p-neg-stock',
      ]);
      expect(allSynced.data.find((p) => p.id === 'p-inactive')?.is_active).toBe(false);
    });

    it('hits cooldown cache with 0 calls, runs ?updated_after delta check past cooldown, and re-fetches full catalog on forceRefresh: true', async () => {
      let nowMs = 1_700_100_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const anchorIso = '2026-12-12T04:00:00.000Z';
      const v3Products = [
        makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Minyak Goreng', stock: 8, is_active: true, updated_at: anchorIso }),
        makeProduct({ id: 'p-2', sku: 'SKU-2', name: 'Gula Pasir', stock: 0, is_active: true, updated_at: anchorIso }),
      ];
      const refreshedProducts = [
        makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Minyak Goreng', stock: 10, is_active: true, updated_at: '2026-12-12T05:00:00.000Z' }),
        makeProduct({ id: 'p-2', sku: 'SKU-2', name: 'Gula Pasir', stock: 5, is_active: true, updated_at: '2026-12-12T05:00:00.000Z' }),
      ];

      serverVersions = { products: 3 };
      mockedApiFetch
        .mockResolvedValueOnce({
          products: v3Products,
          sync_version: 3,
          server_max_updated_at: anchorIso,
        })
        .mockResolvedValueOnce({
          items: [],
          delta: true,
          sync_version: 3,
          server_max_updated_at: anchorIso,
        })
        .mockResolvedValueOnce({
          products: refreshedProducts,
          sync_version: 3,
          server_max_updated_at: '2026-12-12T05:00:00.000Z',
        });

      const prefetchedV3: SyncVersionsResponse = {
        versions: { anggota: 2, products: 3 },
        updatedAt: { products: anchorIso },
      };

      const cold = await getSyncedPosCatalog({ prefetchedVersions: prefetchedV3 });
      expect(cold.source).toBe('network');
      expect(cold.syncMode).toBe('full');
      expect(cold.version).toBe(3);
      expect(cold.data.map((p) => p.id)).toEqual(['p-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Within 15s cooldown -> 0 GET /api/products & 0 version calls
      nowMs += 5_000;
      const withinCooldown = await getSyncedPosCatalog({ prefetchedVersions: prefetchedV3 });
      expect(withinCooldown.source).toBe('cache');
      expect(withinCooldown.syncMode).toBe('cache');
      expect(withinCooldown.data.map((p) => p.id)).toEqual(['p-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Advance past 15s cooldown -> runs delta check (?updated_after=...) with 0 /api/sync/versions calls
      nowMs += VERSION_CHECK_COOLDOWN_MS + 5_000;
      const warmMeta: SyncMetadata[] = [];
      const warm = await getSyncedPosCatalog({
        prefetchedVersions: prefetchedV3,
        onSyncMeta: (meta) => warmMeta.push(meta),
      });
      expect(warm.source).toBe('cache');
      expect(warm.syncMode).toBe('delta');
      expect(warm.deltaCount).toBe(0);
      expect(warm.version).toBe(3);
      expect(warm.data.map((p) => p.id)).toEqual(['p-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
      expect(mockedApiFetch).toHaveBeenNthCalledWith(
        2,
        `/api/products?updated_after=${encodeURIComponent(anchorIso)}`,
        { method: 'GET' }
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(warmMeta[0]).toMatchObject({ version: 3, source: 'cache', syncMode: 'delta' });

      // forceRefresh: true bypasses cache and fetches fresh GET /api/products
      const forced = await getSyncedPosCatalog({ forceRefresh: true });
      expect(forced.source).toBe('network');
      expect(forced.syncMode).toBe('full');
      expect(forced.version).toBe(3);
      expect(forced.data.map((p) => p.id)).toEqual(['p-1', 'p-2']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(3);
      expect(mockedApiFetch).toHaveBeenNthCalledWith(3, '/api/products', { method: 'GET' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps fetchAllProductsPaged uncached for live Excel/export reads', async () => {
      mockedApiFetch
        .mockResolvedValueOnce({ products: [makeProduct({ id: 'p-live-1', stock: 3 })] })
        .mockResolvedValueOnce({ products: [makeProduct({ id: 'p-live-2', stock: 9 })] });

      const first = await fetchAllProductsPaged();
      const second = await fetchAllProductsPaged();

      expect(first[0].id).toBe('p-live-1');
      expect(second[0].id).toBe('p-live-2');
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('bulk mutators & cache invalidation', () => {
    async function seedProductsCache(): Promise<void> {
      mockedApiFetch.mockResolvedValueOnce({
        products: [makeProduct({ id: 'p-cached', sku: 'SKU-CACHED', stock: 10 })],
      });
      await getSyncedPosCatalog();
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).not.toBeNull();
    }

    it('invalidates products cache after importProductsFromExcel when totalCount > 0 and skips when empty', async () => {
      await seedProductsCache();
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      const emptyResult = await importProductsFromExcel([]);
      expect(emptyResult).toEqual({ totalCount: 0, duplicateMergedCount: 0, totalBatches: 0 });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).not.toBeNull();

      mockedApiFetch.mockResolvedValueOnce({ success: true });
      const nonEmptyResult = await importProductsFromExcel([
        {
          sku: 'SKU-NEW',
          nama_produk: 'Beras 5kg',
          satuan: 'sak',
          harga_beli: 60000,
          harga_jual: 72000,
          stok_awal: 20,
        },
      ]);

      expect(nonEmptyResult).toEqual({
        totalCount: 1,
        duplicateMergedCount: 0,
        totalBatches: 1,
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).toBeNull();
    });

    it('invalidates products cache on bulkSetAllProductStock, resetAllProductStockToZero, and deleteAllProductsInventory', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      // 1. bulkSetAllProductStock
      await seedProductsCache();
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await bulkSetAllProductStock(25);
      expect(invalidateSpy).toHaveBeenNthCalledWith(1, 'products');
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).toBeNull();

      // 2. resetAllProductStockToZero
      await seedProductsCache();
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await resetAllProductStockToZero();
      expect(invalidateSpy).toHaveBeenNthCalledWith(2, 'products');
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).toBeNull();

      // 3. deleteAllProductsInventory
      await seedProductsCache();
      mockedApiFetch.mockResolvedValueOnce({ success: true, deletedCount: 14 });
      const deletedCount = await deleteAllProductsInventory();
      expect(deletedCount).toBe(14);
      expect(invalidateSpy).toHaveBeenNthCalledWith(3, 'products');
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).toBeNull();
      expect(invalidateSpy).toHaveBeenCalledTimes(3);
    });

    it('does NOT invalidate products cache inside updateProductSellPriceFromPos so POS can patch in place', async () => {
      await seedProductsCache();
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      mockedApiFetch.mockResolvedValueOnce({ success: true });

      await updateProductSellPriceFromPos('p-cached', 7500, 6000, 'user-1');

      expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/products/p-cached', {
        method: 'PUT',
        body: JSON.stringify({ sell_price: 7500 }),
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(await getCachedMasterIfFresh<Produk[]>('products', 1)).not.toBeNull();
    });
  });

  describe('Phase 120 loadSyncedProductsCatalog, WeakMap DataOrigin preservation, & in-place mutations', () => {
    it('preserves per-row WeakMap DataOrigin tags through normalizeProductRow and activeOnly/inStockOnly filtering during delta sync', async () => {
      let nowMs = 1_700_200_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const anchorIso = '2026-12-13T01:00:00.000Z';
      const deltaIso = '2026-12-13T02:00:00.500Z';

      mockedApiFetch
        .mockResolvedValueOnce({
          products: [
            makeProduct({
              id: 'p-1',
              sku: 'SKU-1',
              stock: '10' as unknown as number,
              is_active: 1 as unknown as boolean,
              updated_at: anchorIso,
            }),
            makeProduct({
              id: 'p-2',
              sku: 'SKU-2',
              stock: '0' as unknown as number,
              is_active: 1 as unknown as boolean,
              updated_at: anchorIso,
            }),
            makeProduct({
              id: 'p-3',
              sku: 'SKU-3',
              stock: '5' as unknown as number,
              is_active: 0 as unknown as boolean,
              updated_at: anchorIso,
            }),
          ],
          sync_version: 1,
          server_max_updated_at: anchorIso,
        })
        .mockResolvedValueOnce({
          items: [
            makeProduct({
              id: 'p-2',
              sku: 'SKU-2',
              name: 'Gula Restocked',
              stock: '25' as unknown as number,
              buy_price: '12000' as unknown as number,
              sell_price: '15000' as unknown as number,
              is_active: 1 as unknown as boolean,
              updated_at: deltaIso,
            }),
          ],
          delta: true,
          sync_version: 1,
          server_max_updated_at: deltaIso,
        });

      const cold = await loadSyncedProductsCatalog();
      expect(cold.syncMode).toBe('full');
      expect(getDataOrigin(cold.data)).toBe('D1_LIVE');
      expect(peekDataOrigin(cold.data[0])).toBe('D1_LIVE');

      // Advance past cooldown -> delta returns only p-2 changed
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1_000;
      const filteredDelta = await loadSyncedProductsCatalog({
        activeOnly: true,
        inStockOnly: true,
      });

      expect(filteredDelta.syncMode).toBe('delta');
      expect(filteredDelta.deltaCount).toBe(1);
      expect(filteredDelta.lastSyncedAt).toBe(deltaIso);
      expect(filteredDelta.data.map((p) => p.id)).toEqual(['p-1', 'p-2']);

      // Verify normalized primitive types AND per-row WeakMap DataOrigin preservation
      const p1 = filteredDelta.data.find((p) => p.id === 'p-1')!;
      const p2 = filteredDelta.data.find((p) => p.id === 'p-2')!;
      expect(p1.stock).toBe(10);
      expect(p1.is_active).toBe(true);
      expect(p2.stock).toBe(25);
      expect(p2.buy_price).toBe(12000);
      expect(peekDataOrigin(p1)).toBe('INDEXEDDB_CACHE');
      expect(peekDataOrigin(p2)).toBe('D1_LIVE');
    });

    it('patches IndexedDB in place without wiping cache or advancing lastSyncedAt on createProduct, updateProduct, deleteProduct, adjustStock, and catatRestockFaktur', async () => {
      const anchorIso = '2026-12-14T00:00:00.000Z';
      serverVersions = { products: 2 };

      mockedApiFetch.mockResolvedValueOnce({
        products: [
          makeProduct({
            id: 'p-base',
            sku: 'SKU-BASE',
            name: 'Produk Awal',
            stock: 10,
            updated_at: anchorIso,
          }),
        ],
        sync_version: 2,
        server_max_updated_at: anchorIso,
      });

      const initial = await loadSyncedProductsCatalog();
      expect(initial.lastSyncedAt).toBe(anchorIso);
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const patchSpy = vi.spyOn(masterSyncCache, 'patchCachedProductRows');

      // 1. createProduct patches in place without advancing lastSyncedAt
      mockedApiFetch.mockResolvedValueOnce({
        product: makeProduct({
          id: 'p-new',
          sku: 'SKU-NEW',
          name: 'Produk Baru',
          stock: '8' as unknown as number,
          is_active: 1 as unknown as boolean,
          updated_at: '2026-12-14T01:00:00.000Z',
        }),
        sync_version: 2,
      });

      const created = await createProduct({
        sku: 'SKU-NEW',
        name: 'Produk Baru',
        unit: 'pcs',
        buy_price: 4000,
        sell_price: 6000,
        stock: 8,
        min_stock_alert: 5,
        is_active: true,
      });
      expect(created.product.id).toBe('p-new');
      expect(created.product.stock).toBe(8);
      expect(peekDataOrigin(created.product)).toBe('D1_LIVE');
      expect(invalidateSpy).not.toHaveBeenCalled();

      const patch1Result = await patchSpy.mock.results[0].value;
      expect(patch1Result?.lastSyncedAt).toBe(anchorIso);
      expect(peekDataOrigin(patch1Result?.data.find((p) => p.id === 'p-new'))).toBe('D1_LIVE');
      expect(peekDataOrigin(patch1Result?.data.find((p) => p.id === 'p-base'))).toBe('INDEXEDDB_CACHE');

      let cached = await getCachedMasterIfFresh<Produk[]>('products', 2);
      expect(cached?.lastSyncedAt).toBe(anchorIso);
      expect(cached?.data.map((p) => p.id)).toEqual(['p-new', 'p-base']);

      // 2. updateProduct patches in place without advancing lastSyncedAt
      mockedApiFetch.mockResolvedValueOnce({
        product: makeProduct({
          id: 'p-base',
          sku: 'SKU-BASE',
          name: 'Produk Awal Edited',
          sell_price: 7500,
          stock: 10,
          updated_at: '2026-12-14T02:00:00.000Z',
        }),
        sync_version: 2,
      });

      const updated = await updateProduct('p-base', { name: 'Produk Awal Edited', sell_price: 7500 });
      expect(updated.product.name).toBe('Produk Awal Edited');
      expect(peekDataOrigin(updated.product)).toBe('D1_LIVE');
      expect(invalidateSpy).not.toHaveBeenCalled();

      const patch2Result = await patchSpy.mock.results[1].value;
      expect(patch2Result?.lastSyncedAt).toBe(anchorIso);
      expect(peekDataOrigin(patch2Result?.data.find((p) => p.id === 'p-base'))).toBe('D1_LIVE');
      expect(peekDataOrigin(patch2Result?.data.find((p) => p.id === 'p-new'))).toBe('INDEXEDDB_CACHE');

      cached = await getCachedMasterIfFresh<Produk[]>('products', 2);
      expect(cached?.lastSyncedAt).toBe(anchorIso);
      expect(cached?.data.find((p) => p.id === 'p-base')?.sell_price).toBe(7500);

      // 3. adjustStock / createStockMovement (opname) patches single product in place
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        previous_stock: 10,
        new_stock: 14,
        product: makeProduct({
          id: 'p-base',
          sku: 'SKU-BASE',
          name: 'Produk Awal Edited',
          stock: 14,
          updated_at: '2026-12-14T03:00:00.000Z',
        }),
        sync_version: 2,
      });

      const adjusted = await adjustStock({
        movement_type: 'opname',
        product_id: 'p-base',
        actual_stock: 14,
      });
      expect(adjusted.new_stock).toBe(14);
      expect(invalidateSpy).not.toHaveBeenCalled();
      cached = await getCachedMasterIfFresh<Produk[]>('products', 2);
      expect(cached?.lastSyncedAt).toBe(anchorIso);
      expect(cached?.data.find((p) => p.id === 'p-base')?.stock).toBe(14);

      // 4. catatRestockFaktur with res.products patches in place without invalidating
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        purchase_id: 'pur-1',
        invoice_number: 'PB2612-0001',
        total_cost: 40000,
        products: [
          makeProduct({
            id: 'p-new',
            sku: 'SKU-NEW',
            name: 'Produk Baru',
            stock: 18,
            updated_at: '2026-12-14T04:00:00.000Z',
          }),
        ],
      });
      await catatRestockFaktur({
        noFaktur: 'PB2612-0001',
        tanggal: '2026-12-14',
        items: [{ produkId: 'p-new', qty: 10, hargaBeli: 4000 }],
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
      cached = await getCachedMasterIfFresh<Produk[]>('products', 2);
      expect(cached?.lastSyncedAt).toBe(anchorIso);
      expect(cached?.data.find((p) => p.id === 'p-new')?.stock).toBe(18);

      // 5. createStockMovement fallback when product payload omitted invalidates safely
      mockedApiFetch.mockResolvedValueOnce({ success: true, new_stock: 15 });
      await createStockMovement({ movement_type: 'adjustment', product_id: 'p-base', qty_in: 1 });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);

      // Re-seed for soft & hard delete assertions
      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({
        products: [
          makeProduct({ id: 'p-base', stock: 14, updated_at: anchorIso }),
          makeProduct({ id: 'p-new', stock: 18, updated_at: anchorIso }),
        ],
        sync_version: 2,
        server_max_updated_at: anchorIso,
      });
      await loadSyncedProductsCatalog({ forceFullRefresh: true });

      // 6. Soft delete (?soft=true) patches is_active: false in place without advancing lastSyncedAt
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        id: 'p-new',
        deactivated: true,
        product: makeProduct({
          id: 'p-new',
          is_active: false,
          stock: 18,
          updated_at: '2026-12-14T05:00:00.000Z',
        }),
        sync_version: 2,
      });
      const softDel = await deleteProduct('p-new', { soft: true });
      expect(softDel.deactivated).toBe(true);
      expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/products/p-new?soft=true', {
        method: 'DELETE',
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
      cached = await getCachedMasterIfFresh<Produk[]>('products', 2);
      expect(cached?.lastSyncedAt).toBe(anchorIso);
      expect(cached?.data.find((p) => p.id === 'p-new')?.is_active).toBe(false);

      // 7. Hard delete removes row in place & updates version to server sync_version without advancing lastSyncedAt
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        id: 'p-new',
        deleted: true,
        sync_version: 3,
      });
      const hardDel = await deleteProduct('p-new');
      expect(hardDel.deleted).toBe(true);
      expect(hardDel.syncVersion).toBe(3);
      expect(mockedApiFetch).toHaveBeenLastCalledWith('/api/products/p-new', {
        method: 'DELETE',
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
      const cachedV3 = await getCachedMasterIfFresh<Produk[]>('products', 3);
      expect(cachedV3?.lastSyncedAt).toBe(anchorIso);
      expect(cachedV3?.data.map((p) => p.id)).toEqual(['p-base']);

      // 8. Verify importProductsChunked & bulkSetStock wrappers exist and delegate cleanly
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await bulkSetStock(50);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      const emptyImport = await importProductsChunked([]);
      expect(emptyImport.totalCount).toBe(0);
    });
  });
});
