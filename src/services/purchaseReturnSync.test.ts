import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllMasterSyncCache,
  getCachedMasterWithinCooldown,
  loadSyncedMasterData,
  loadSyncedPurchaseReturns,
  patchCachedProductRows,
  patchCachedPurchaseReturnRows,
  syncProductsDeltaCache,
} from '../utils/masterSyncCache';
import { peekDataOrigin } from '../utils/dataOrigin';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  SESSION_REPLACED_CODE: 'SESSION_REPLACED',
  SESSION_REPLACED_EVENT: 'siskop:session-replaced',
}));

import { apiFetch } from '../lib/apiClient';
import {
  completeReturnClaim,
  createPurchaseReturn,
  type PurchaseReturn,
} from './purchaseReturnService';

const mockedApiFetch = vi.mocked(apiFetch);

describe('Purchase Returns & Suppliers IndexedDB Sync Cache', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await clearAllMasterSyncCache();
  });

  it('supports cooldown hit, delta merge, and in-place patching for purchase_returns', async () => {
    const row1: PurchaseReturn = {
      id: 'ret-1',
      return_number: 'RB2612-0001',
      return_date: '2026-12-17',
      supplier_name: 'PT Sumber Jaya',
      return_type: 'PIUTANG_PENGGANTIAN',
      claim_status: 'MENUNGGU_PENGGANTIAN',
      total_amount: 100000,
      created_at: '2026-12-17T08:00:00.000Z',
      updated_at: '2026-12-17T08:00:00.000Z',
      items: [],
    };

    const fullFetcher = vi.fn().mockResolvedValue({
      items: [row1],
      syncVersion: 1,
      serverMaxUpdatedAt: '2026-12-17T08:00:00.000Z',
    });
    const deltaFetcher = vi.fn().mockResolvedValue({
      items: [
        {
          ...row1,
          id: 'ret-2',
          return_number: 'RB2612-0002',
          updated_at: '2026-12-17T09:00:00.000Z',
        },
      ],
      delta: true,
      sync_version: 1,
      server_max_updated_at: '2026-12-17T09:00:00.000Z',
    });

    const cold = await loadSyncedPurchaseReturns<PurchaseReturn>({
      fullFetcher,
      deltaFetcher,
      prefetchedVersions: { versions: { purchase_returns: 1 }, updatedAt: {} },
    });
    expect(cold.source).toBe('network');
    expect(cold.data).toHaveLength(1);
    expect(fullFetcher).toHaveBeenCalledTimes(1);

    // Within 15s cooldown -> 0 network calls
    const warm = await loadSyncedPurchaseReturns<PurchaseReturn>({
      fullFetcher,
      deltaFetcher,
    });
    expect(warm.source).toBe('cache');
    expect(fullFetcher).toHaveBeenCalledTimes(1);
    expect(deltaFetcher).toHaveBeenCalledTimes(0);

    // Forced delta check -> merges new row as D1_LIVE while old row stays INDEXEDDB_CACHE
    const delta = await loadSyncedPurchaseReturns<PurchaseReturn>({
      fullFetcher,
      deltaFetcher,
      forceDeltaCheck: true,
      prefetchedVersions: { versions: { purchase_returns: 1 }, updatedAt: {} },
    });
    expect(delta.syncMode).toBe('delta');
    expect(delta.data).toHaveLength(2);
    expect(peekDataOrigin(delta.data[0])).toBe('INDEXEDDB_CACHE');
    expect(peekDataOrigin(delta.data[1])).toBe('D1_LIVE');
  });

  it('patches products and purchase_returns in-place on createPurchaseReturn & completeReturnClaim without invalidating products cache', async () => {
    // Seed products & purchase_returns cache
    await syncProductsDeltaCache({
      fullFetcher: async () => ({
        items: [
          { id: 'prod-1', name: 'Beras 5kg', stock: 10, updated_at: '2026-12-17T07:00:00.000Z' },
          { id: 'prod-2', name: 'Gula 1kg', stock: 20, updated_at: '2026-12-17T07:00:00.000Z' },
        ],
        syncVersion: 1,
      }),
      deltaFetcher: async () => ({ items: [], delta: true }),
      prefetchedVersions: { versions: { products: 1 }, updatedAt: {} },
    });

    await loadSyncedPurchaseReturns<PurchaseReturn>({
      fullFetcher: async () => ({ items: [], syncVersion: 1 }),
      deltaFetcher: async () => ({ items: [], delta: true }),
      prefetchedVersions: { versions: { purchase_returns: 1 }, updatedAt: {} },
    });

    const createdReturn: PurchaseReturn = {
      id: 'ret-new',
      return_number: 'RB2612-0005',
      return_date: '2026-12-17',
      supplier_name: 'PT Indofood',
      return_type: 'PIUTANG_PENGGANTIAN',
      claim_status: 'MENUNGGU_PENGGANTIAN',
      total_amount: 140000,
      created_at: '2026-12-17T09:00:00.000Z',
      updated_at: '2026-12-17T09:00:00.000Z',
      items: [],
    };

    mockedApiFetch.mockResolvedValueOnce({
      success: true,
      data: createdReturn,
      purchase_return: createdReturn,
      updated_products: [
        { id: 'prod-1', name: 'Beras 5kg', stock: 8, updated_at: '2026-12-17T09:00:00.000Z' },
      ],
    });

    await createPurchaseReturn({
      return_number: 'RB2612-0005',
      return_date: '2026-12-17',
      supplier_name: 'PT Indofood',
      return_type: 'PIUTANG_PENGGANTIAN',
      items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 70000 }],
    });

    // Products cache MUST still exist (not invalidated!) and prod-1 stock patched to 8
    const cachedProdsAfterCreate = await getCachedMasterWithinCooldown<any[]>('products');
    expect(cachedProdsAfterCreate).not.toBeNull();
    const prod1AfterCreate = cachedProdsAfterCreate!.data.find((p) => p.id === 'prod-1');
    const prod2AfterCreate = cachedProdsAfterCreate!.data.find((p) => p.id === 'prod-2');
    expect(prod1AfterCreate.stock).toBe(8);
    expect(prod2AfterCreate.stock).toBe(20);

    // Direct patchCachedProductRows returns D1_LIVE for patched row and INDEXEDDB_CACHE for untouched row
    const directPatch = await patchCachedProductRows<any>([
      { id: 'prod-1', stock: 7 },
    ]);
    expect(directPatch).not.toBeNull();
    expect(peekDataOrigin(directPatch!.data.find((p) => p.id === 'prod-1'))).toBe('D1_LIVE');
    expect(peekDataOrigin(directPatch!.data.find((p) => p.id === 'prod-2'))).toBe('INDEXEDDB_CACHE');

    // Now completeReturnClaim -> stock restored to 10 in-place
    mockedApiFetch.mockResolvedValueOnce({
      success: true,
      return_id: 'ret-new',
      claim_status: 'SELESAI_DIGANTI',
      items_restocked: 1,
      total_restocked_qty: 2,
      completed_at: '2026-12-17T10:00:00.000Z',
      purchase_return: { ...createdReturn, claim_status: 'SELESAI_DIGANTI', updated_at: '2026-12-17T10:00:00.000Z' },
      updated_products: [
        { id: 'prod-1', name: 'Beras 5kg', stock: 10, updated_at: '2026-12-17T10:00:00.000Z' },
      ],
    });

    await completeReturnClaim('ret-new', 'admin-1', 'Pengganti diterima');

    const cachedProdsAfterComplete = await getCachedMasterWithinCooldown<any[]>('products');
    expect(cachedProdsAfterComplete).not.toBeNull();
    expect(cachedProdsAfterComplete!.data.find((p) => p.id === 'prod-1').stock).toBe(10);

    const cachedReturnsAfterComplete =
      await getCachedMasterWithinCooldown<PurchaseReturn[]>('purchase_returns');
    expect(cachedReturnsAfterComplete).not.toBeNull();
    expect(cachedReturnsAfterComplete!.data[0].claim_status).toBe('SELESAI_DIGANTI');
  });

  it('clears both purchase_returns and suppliers cache on clearAllMasterSyncCache (logout)', async () => {
    await loadSyncedMasterData({
      tableName: 'suppliers',
      fetcher: async () => [{ id: 'sup-1', name: 'PT Indofood' }],
      prefetchedVersions: { versions: { suppliers: 1 }, updatedAt: {} },
    });
    await patchCachedPurchaseReturnRows([
      { id: 'ret-1', return_number: 'RB2612-0001' },
    ]);

    expect(await getCachedMasterWithinCooldown('suppliers')).not.toBeNull();

    await clearAllMasterSyncCache();

    expect(await getCachedMasterWithinCooldown('suppliers')).toBeNull();
    expect(await getCachedMasterWithinCooldown('purchase_returns')).toBeNull();
  });
});
