import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

vi.mock('../utils/masterSyncCache', async () => {
  const actual = await vi.importActual<typeof import('../utils/masterSyncCache')>(
    '../utils/masterSyncCache'
  );
  return {
    ...actual,
    invalidateMasterCache: vi.fn(actual.invalidateMasterCache),
    patchCachedProductRows: vi.fn(actual.patchCachedProductRows),
    removeCachedProductRows: vi.fn(actual.removeCachedProductRows),
  };
});

import { apiFetch, ApiError } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';
import {
  addProductCategory,
  addProduk,
  deleteProductCategory,
  deleteProduk,
  getProductCategories,
  getProduk,
  saveTransaction,
  updateProductCategory,
  updateProduk,
} from './koperasiService';
import { batchInsertCategories } from './categoryExcelService';
import { catatRestockFaktur } from './purchaseInvoiceService';
import {
  completeReturnClaim,
  createPurchaseReturn,
  resetPurchaseReturnMockState,
  setMockReturnItems,
  setMockReturns,
} from './purchaseReturnService';
import { resolveBulkZeroVarianceTasks, resolveOpnameTask } from './stockOpnameService';
import { cleanupExpiredParkedSales } from './posSettingsService';

const mockedApiFetch = vi.mocked(apiFetch);
const invalidateSpy = vi.mocked(masterSyncCache.invalidateMasterCache);
const patchProductRowsSpy = vi.mocked(masterSyncCache.patchCachedProductRows);
const removeProductRowsSpy = vi.mocked(masterSyncCache.removeCachedProductRows);

describe('productInvalidationHooks - frontend products master cache invalidation', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockedApiFetch.mockReset();
    resetPurchaseReturnMockState();
    await masterSyncCache.clearAllMasterSyncCache();
    invalidateSpy.mockClear();
    patchProductRowsSpy.mockClear();
    removeProductRowsSpy.mockClear();
  });

  describe('koperasiService product & category CRUD hooks', () => {
    it("patches 'products' cache in place on addProduk, updateProduk, and deleteProduk without calling invalidateMasterCache", async () => {
      await masterSyncCache.loadSyncedMasterData({
        tableName: 'products',
        prefetchedVersions: { versions: { products: 5 }, updatedAt: { products: '2026-12-12T00:00:00Z' } },
        fetcher: async () => [{ id: 'p-0', name: 'Existing', sell_price: 1000, stock: 5 }],
      });
      expect(await masterSyncCache.getCachedMasterIfFresh('products', 5)).not.toBeNull();

      mockedApiFetch.mockResolvedValueOnce({
        product: {
          id: 'p-1',
          sku: 'SKU-001',
          name: 'Kopi Susu',
          unit: 'pcs',
          buy_price: 4000,
          sell_price: 5500,
          stock: 12,
          min_stock_alert: 3,
          is_active: true,
        },
        sync_version: 5,
      });

      const created = await addProduk({
        sku: 'SKU-001',
        name: 'Kopi Susu',
        unit: 'pcs',
        buy_price: 4000,
        sell_price: 5500,
        stock: 12,
        min_stock_alert: 3,
        is_active: true,
      });

      expect(created.id).toBe('p-1');
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(patchProductRowsSpy).toHaveBeenCalledTimes(1);
      let cachedV5 = await masterSyncCache.getCachedMasterIfFresh<Array<{ id: string; sell_price?: number }>>('products', 5);
      expect(cachedV5?.data.map((p) => p.id)).toEqual(['p-1', 'p-0']);

      patchProductRowsSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({
        product: { ...created, sell_price: 6000 },
        sync_version: 5,
      });
      await updateProduk('p-1', { sell_price: 6000 });
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(patchProductRowsSpy).toHaveBeenCalledTimes(1);
      cachedV5 = await masterSyncCache.getCachedMasterIfFresh<Array<{ id: string; sell_price?: number }>>('products', 5);
      expect(cachedV5?.data.find((p) => p.id === 'p-1')?.sell_price).toBe(6000);

      mockedApiFetch.mockResolvedValueOnce({ success: true, deleted: true, sync_version: 6 });
      await deleteProduk('p-1');
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(removeProductRowsSpy).toHaveBeenCalledTimes(1);
      const cachedV6 = await masterSyncCache.getCachedMasterIfFresh<Array<{ id: string }>>('products', 6);
      expect(cachedV6?.data.map((p) => p.id)).toEqual(['p-0']);
    });

    it("invalidates 'products' on addProductCategory, updateProductCategory, and deleteProductCategory", async () => {
      mockedApiFetch.mockResolvedValueOnce({ category: { id: 'cat-1', name: 'MINUMAN' } });
      await addProductCategory('MINUMAN');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({ category: { id: 'cat-1', name: 'MINUMAN DINGIN' } });
      await updateProductCategory('cat-1', 'MINUMAN DINGIN');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({ success: true });
      await deleteProductCategory('cat-1');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');
    });

    it("does NOT invalidate 'products' on read calls (getProduk, getProductCategories) or POS checkout saveTransaction", async () => {
      mockedApiFetch.mockResolvedValueOnce({ products: [] });
      await getProduk();

      mockedApiFetch.mockResolvedValueOnce({ categories: [] });
      await getProductCategories();

      mockedApiFetch.mockResolvedValueOnce({ success: true, sale_id: 'sale-1', change: 0 });
      await saveTransaction([{ id: 'p-1', name: 'Kopi', qty: 1, price: 5000 }], 5000, 5000);

      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it('does NOT invalidate when CRUD API call rejects', async () => {
      mockedApiFetch.mockRejectedValueOnce(new ApiError(500, 'Server error'));
      await expect(
        addProduk({
          sku: 'ERR-1',
          name: 'Gagal',
          unit: 'pcs',
          buy_price: 1000,
          sell_price: 2000,
          stock: 1,
          min_stock_alert: 1,
          is_active: true,
        })
      ).rejects.toThrow();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('categoryExcelService.batchInsertCategories', () => {
    it("invalidates 'products' once after multi-chunk import completes when inserted > 0", async () => {
      const categories = Array.from({ length: 260 }, (_, idx) => `KATEGORI ${idx + 1}`);
      mockedApiFetch
        .mockResolvedValueOnce({ inserted: 250, skipped: [] })
        .mockResolvedValueOnce({ inserted: 10, skipped: [] });

      const result = await batchInsertCategories(categories);

      expect(result).toEqual({ inserted: 260, skipped: 0 });
      expect(mockedApiFetch).toHaveBeenCalledTimes(2);
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');
    });

    it("skips invalidating 'products' when inserted === 0 or input is empty", async () => {
      const emptyResult = await batchInsertCategories([]);
      expect(emptyResult).toEqual({ inserted: 0, skipped: 0 });
      expect(invalidateSpy).not.toHaveBeenCalled();

      mockedApiFetch.mockResolvedValueOnce({ inserted: 0, skipped: ['MINUMAN'] });
      const zeroInserted = await batchInsertCategories(['MINUMAN']);
      expect(zeroInserted).toEqual({ inserted: 0, skipped: 1 });
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('purchaseInvoiceService.catatRestockFaktur', () => {
    it("invalidates 'products' when restock invoice succeeds via API and skips on API error", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        purchase_id: 'pur-1',
        invoice_number: 'PB2612-0001',
        total_cost: 50000,
      });

      const saved = await catatRestockFaktur({
        noFaktur: 'PB2612-0001',
        tanggal: '2026-12-12',
        items: [{ produkId: 'p-1', qty: 5, hargaBeli: 10000 }],
      });

      expect(saved.id).toBe('pur-1');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      invalidateSpy.mockClear();
      mockedApiFetch.mockRejectedValueOnce(new ApiError(500, 'Failed'));
      await expect(
        catatRestockFaktur({
          noFaktur: 'PB2612-0002',
          tanggal: '2026-12-12',
          items: [{ produkId: 'p-1', qty: 2, hargaBeli: 10000 }],
        })
      ).rejects.toThrow();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('purchaseReturnService hooks', () => {
    const validPayload = {
      return_number: 'RB2612-0001',
      return_date: '2026-12-12',
      supplier_name: 'PT Pemasok',
      return_type: 'PIUTANG_PENGGANTIAN' as const,
      items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 10000 }],
    };

    it("invalidates 'products' on createPurchaseReturn when res.data succeeds via API", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        data: {
          id: 'ret-1',
          return_number: 'RB2612-0001',
          return_date: '2026-12-12',
          supplier_name: 'PT Pemasok',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          total_amount: 20000,
          created_at: '2026-12-12T00:00:00.000Z',
          items: [],
        },
      });

      const ret = await createPurchaseReturn(validPayload, 'admin-1', 'Admin');
      expect(ret.id).toBe('ret-1');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');
    });

    it("skips invalidating 'products' when createPurchaseReturn falls back to in-memory state", async () => {
      mockedApiFetch.mockResolvedValueOnce({});
      const fallbackRet = await createPurchaseReturn(validPayload, 'admin-1', 'Admin');
      expect(fallbackRet.return_number).toBe('RB2612-0001');
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("invalidates 'products' on completeReturnClaim when API succeeds and skips on fallback or error", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        return_id: 'ret-1',
        claim_status: 'SELESAI_DIGANTI',
        items_restocked: 1,
        total_restocked_qty: 2,
        completed_at: '2026-12-12T01:00:00.000Z',
      });

      const completed = await completeReturnClaim('ret-1', 'admin-1', 'Pengganti diterima');
      expect(completed.claim_status).toBe('SELESAI_DIGANTI');
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      // Fallback path when apiFetch returns undefined
      invalidateSpy.mockClear();
      setMockReturns([
        {
          id: 'ret-local',
          return_number: 'RB2612-0009',
          return_date: '2026-12-12',
          supplier_name: 'PT Pemasok',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          total_amount: 10000,
          created_at: '2026-12-12T00:00:00.000Z',
          updated_at: '2026-12-12T00:00:00.000Z',
        },
      ]);
      setMockReturnItems([
        {
          id: 'ri-1',
          return_id: 'ret-local',
          product_id: 'prod-1',
          qty: 1,
          cost_per_unit: 10000,
          subtotal: 10000,
        },
      ]);
      mockedApiFetch.mockResolvedValueOnce(undefined);
      await completeReturnClaim('ret-local', 'admin-1');
      expect(invalidateSpy).not.toHaveBeenCalled();

      // Error catch path
      invalidateSpy.mockClear();
      mockedApiFetch.mockRejectedValueOnce(new ApiError(409, 'Already claimed'));
      await expect(completeReturnClaim('ret-1', 'admin-1')).rejects.toThrow('Already claimed');
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('stockOpnameService hooks', () => {
    it("invalidates 'products' on resolveOpnameTask only when applied_delta !== 0", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        task: {
          id: 'task-1',
          product_id: 'prod-1',
          status: 'resolved',
          applied_delta: -3,
        },
      });

      await resolveOpnameTask({
        taskId: 'task-1',
        choice: 'use_observed',
        resolvedBy: 'admin-1',
      });

      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({
        task: {
          id: 'task-2',
          product_id: 'prod-2',
          status: 'resolved',
          applied_delta: 0,
        },
      });

      await resolveOpnameTask({
        taskId: 'task-2',
        choice: 'use_system',
        resolvedBy: 'admin-1',
      });

      expect(invalidateSpy).not.toHaveBeenCalled();

      mockedApiFetch.mockResolvedValueOnce({ approvedCount: 4 });
      await resolveBulkZeroVarianceTasks(['task-3', 'task-4'], 'admin-1');
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });

  describe('posSettingsService.cleanupExpiredParkedSales', () => {
    it("invalidates 'products' only when success !== false and cleaned_count > 0", async () => {
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        cleaned_count: 2,
      });

      const positive = await cleanupExpiredParkedSales();
      expect(positive).toEqual({ success: true, cleanedCount: 2 });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);
      expect(invalidateSpy).toHaveBeenCalledWith('products');

      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        cleaned_count: 0,
      });

      const zero = await cleanupExpiredParkedSales();
      expect(zero).toEqual({ success: true, cleanedCount: 0 });
      expect(invalidateSpy).not.toHaveBeenCalled();

      invalidateSpy.mockClear();
      mockedApiFetch.mockResolvedValueOnce({
        success: false,
        cleaned_count: 2,
      });

      const failedFlag = await cleanupExpiredParkedSales();
      expect(failedFlag).toEqual({ success: false, cleanedCount: 2 });
      expect(invalidateSpy).not.toHaveBeenCalled();

      invalidateSpy.mockClear();
      mockedApiFetch.mockRejectedValueOnce(new ApiError(500, 'Timeout'));
      const errored = await cleanupExpiredParkedSales();
      expect(errored.success).toBe(false);
      expect(errored.cleanedCount).toBe(0);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });
  });
});
