import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

import { apiFetch } from '../lib/apiClient';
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
  bulkSetAllProductStock,
  deleteAllProductsInventory,
  fetchAllProductsPaged,
  getSyncedPosCatalog,
  getSyncedProducts,
  importProductsFromExcel,
  resetAllProductStockToZero,
  updateProductSellPriceFromPos,
} from './productService';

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

    it('hits warm cache with prefetchedVersions (0 GET /api/products & 0 version calls) and re-fetches on forceRefresh: true', async () => {
      let nowMs = 1_700_100_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const v3Products = [
        makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Minyak Goreng', stock: 8, is_active: true }),
        makeProduct({ id: 'p-2', sku: 'SKU-2', name: 'Gula Pasir', stock: 0, is_active: true }),
      ];
      const refreshedProducts = [
        makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Minyak Goreng', stock: 10, is_active: true }),
        makeProduct({ id: 'p-2', sku: 'SKU-2', name: 'Gula Pasir', stock: 5, is_active: true }),
      ];

      serverVersions = { products: 3 };
      mockedApiFetch
        .mockResolvedValueOnce({ products: v3Products })
        .mockResolvedValueOnce({ products: refreshedProducts });

      const prefetchedV3: SyncVersionsResponse = {
        versions: { anggota: 2, products: 3 },
        updatedAt: { products: '2026-12-12T04:00:00.000Z' },
      };

      const cold = await getSyncedPosCatalog({ prefetchedVersions: prefetchedV3 });
      expect(cold.source).toBe('network');
      expect(cold.version).toBe(3);
      expect(cold.data.map((p) => p.id)).toEqual(['p-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Advance past 15s cooldown -> prefetchedVersions v3 still hits cache with 0 network calls
      nowMs += VERSION_CHECK_COOLDOWN_MS + 5_000;
      const warmMeta: SyncMetadata[] = [];
      const warm = await getSyncedPosCatalog({
        prefetchedVersions: prefetchedV3,
        onSyncMeta: (meta) => warmMeta.push(meta),
      });
      expect(warm.source).toBe('cache');
      expect(warm.version).toBe(3);
      expect(warm.data.map((p) => p.id)).toEqual(['p-1']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(warmMeta[0]).toMatchObject({ version: 3, source: 'cache' });

      // forceRefresh: true bypasses cache and fetches fresh GET /api/products
      const forced = await getSyncedPosCatalog({ forceRefresh: true });
      expect(forced.source).toBe('network');
      expect(forced.version).toBe(3);
      expect(forced.data.map((p) => p.id)).toEqual(['p-1', 'p-2']);
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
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
});
