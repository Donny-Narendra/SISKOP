import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../lib/apiClient')>('../lib/apiClient');
  return {
    ...actual,
    apiFetch: vi.fn(),
  };
});

import { apiFetch } from '../lib/apiClient';
import {
  clearAllMasterSyncCache,
  loadSyncedMasterData,
  VERSION_CHECK_COOLDOWN_MS,
  type SyncMetadata,
} from '../utils/masterSyncCache';
import {
  addDepositType,
  bulkImportDepositTypes,
  deleteDepositType,
  getDepositTypes,
  updateDepositType,
  type DepositType,
} from './depositManagementService';
import {
  clearTierCache,
  loadSavingsRateConfig,
  type SavingsRateTier,
} from './savingsRateService';
import {
  bulkImportLoanTypes,
  getActiveLoanTypes,
  loanService,
} from './loanService';
import {
  addLoanType,
  batchUpdateMemberSatker,
  deleteLoanType,
  getLoanTypes,
  updateLoanType,
  type LoanType,
} from './koperasiService';

const mockedApiFetch = vi.mocked(apiFetch);

function makeVersionsResponse(versions: Record<string, number>): Response {
  const updatedAt: Record<string, string> = {};
  for (const key of Object.keys(versions)) {
    updatedAt[key] = '2026-12-12T02:00:00.000Z';
  }
  return new Response(JSON.stringify({ versions, updatedAt }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getApiUrls(): string[] {
  return mockedApiFetch.mock.calls.map((call) => String(call[0]));
}

function getGetApiUrls(): string[] {
  return mockedApiFetch.mock.calls
    .filter((call) => !call[1]?.method || call[1].method === 'GET')
    .map((call) => String(call[0]));
}

describe('productSyncCache - deposit_types, loan_types & satker batch sync cache', () => {
  let serverVersions: Record<string, number>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockedApiFetch.mockReset();
    clearTierCache();
    await clearAllMasterSyncCache();

    serverVersions = {
      anggota: 1,
      deposit_types: 1,
      loan_types: 1,
    };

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
    clearTierCache();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('deposit_types raw caching & tier re-enrichment', () => {
    const rawTypesV1: DepositType[] = [
      {
        id: 'dt-sw',
        code: 'SW',
        name: 'Simpanan Wajib',
        frequency_type: 'monthly',
        default_amount: 50000,
        can_be_withdrawn: false,
        is_active: true,
      },
      {
        id: 'dt-sp',
        code: 'SP',
        name: 'Simpanan Pokok',
        frequency_type: 'one_time',
        default_amount: 100000,
        can_be_withdrawn: false,
        is_active: true,
      },
    ];

    it('caches raw deposit_types on v1 and re-enriches with updated rate tiers on cache hit without calling /api/deposits/types', async () => {
      let nowMs = 1_700_000_000_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      let currentWajibTierRate = 250000;

      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: rawTypesV1 };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          const tiers: SavingsRateTier[] = [
            {
              id: 'tier-wajib',
              deposit_type_code: 'WAJIB',
              start_year: 2025,
              start_month: 1,
              end_year: null,
              end_month: null,
              monthly_rate: currentWajibTierRate,
            },
          ];
          return { tiers, memberRates: [] };
        }
        return {};
      });

      const metaEvents: SyncMetadata[] = [];

      // 1. Cold cache (v1): fetches /api/deposits/types once + enriches tier = 250,000
      const first = await getDepositTypes({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);
      expect(metaEvents[0]).toMatchObject({ version: 1, source: 'network' });
      const firstSw = first.find((dt) => dt.code === 'SW');
      expect(firstSw?.default_amount).toBe(50000);
      expect(firstSw?.effective_amount).toBe(250000);
      expect(firstSw?.rate_source).toBe('tier');

      // 2. Tier edited to 300,000 (deposit_types still v1) + clearTierCache()
      clearTierCache();
      currentWajibTierRate = 300000;

      // Second call hits 'deposit_types' cache (0 additional calls to /api/deposits/types)
      // while getRateTiers refreshes and enriches effective_amount to 300,000!
      const second = await getDepositTypes({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);
      expect(metaEvents[1]).toMatchObject({ version: 1, source: 'cache' });
      const secondSw = second.find((dt) => dt.code === 'SW');
      expect(secondSw?.default_amount).toBe(50000);
      expect(secondSw?.effective_amount).toBe(300000);
      expect(secondSw?.rate_source).toBe('tier');

      // 3. forceRefresh: true re-fetches /api/deposits/types
      await getDepositTypes({
        forceRefresh: true,
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(2);
      expect(metaEvents[2]).toMatchObject({ version: 1, source: 'network' });

      // 4. Server version bumped to v2 after cooldown expires -> re-fetches /api/deposits/types
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      serverVersions.deposit_types = 2;
      await getDepositTypes({
        onSyncMeta: (meta) => metaEvents.push(meta),
      });
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(3);
      expect(metaEvents[3]).toMatchObject({ version: 2, source: 'network' });
    });

    it('fails open on sync error and preserves deposit_types cache when a mutation rejects', async () => {
      let nowMs = 1_700_000_100_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      mockedApiFetch.mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url === '/api/deposits/types' && (!opts?.method || opts.method === 'GET')) {
          return { types: rawTypesV1 };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: [], memberRates: [] };
        }
        throw new Error('D1 constraint failed');
      });

      // Prime cache at v1
      await getDepositTypes();
      expect(getGetApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);

      // Failed mutation must NOT invalidate cached deposit_types
      await expect(
        addDepositType({
          code: 'SW',
          name: 'Duplicate',
          frequency_type: 'monthly',
          default_amount: 50000,
          can_be_withdrawn: false,
          is_active: true,
        })
      ).rejects.toThrow('D1 constraint failed');

      const stillWarm = await getDepositTypes();
      expect(stillWarm).toHaveLength(2);
      expect(getGetApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);

      // Fail-open when /api/sync/versions rejects after cooldown expires
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Sync service offline')));
      const failOpenMeta: SyncMetadata[] = [];
      const fallback = await getDepositTypes({ onSyncMeta: (m) => failOpenMeta.push(m) });
      expect(fallback).toHaveLength(2);
      expect(failOpenMeta[0]).toMatchObject({ version: 0, source: 'network' });
      expect(getGetApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(2);
    });

    it('supports optional synced deposit_types inside loadSavingsRateConfig without changing default behavior', async () => {
      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/deposits/types') {
          return { types: rawTypesV1 };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: [], memberRates: [] };
        }
        if (url.startsWith('/api/deposits/rates?scope=member_lebaran')) {
          return { memberRates: [] };
        }
        return {};
      });

      // Warm 'deposit_types' cache via getDepositTypes()
      await getDepositTypes();
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);

      // With useSyncedDepositTypes: true (even when forceRefresh=true for tiers), 0 extra /api/deposits/types calls!
      const syncedResolver = await loadSavingsRateConfig(true, {
        useSyncedDepositTypes: true,
      });
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);
      expect(syncedResolver.getRateForPeriod('WAJIB', 2026, 11)).toBe(50000);

      // Default call loadSavingsRateConfig(true) without useSyncedDepositTypes keeps legacy direct fetch
      await loadSavingsRateConfig(true);
      expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(2);
    });

    it('invalidates deposit_types cache after addDepositType, updateDepositType, deleteDepositType, and bulkImportDepositTypes', async () => {
      async function primeDepositTypesCache() {
        await clearAllMasterSyncCache();
        clearTierCache();
        mockedApiFetch.mockReset();
        mockedApiFetch.mockImplementation(async (url: string) => {
          if (url === '/api/deposits/types') {
            return { types: rawTypesV1 };
          }
          if (url.startsWith('/api/deposits/rates?scope=tiers')) {
            return { tiers: [], memberRates: [] };
          }
          return { success: true, type: rawTypesV1[0] };
        });

        await getDepositTypes();
        expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);

        // Confirm warm hit
        await getDepositTypes();
        expect(getApiUrls().filter((u) => u === '/api/deposits/types')).toHaveLength(1);
      }

      async function expectCacheInvalidatedOnNextLoad() {
        const callsBefore = getApiUrls().filter((u) => u === '/api/deposits/types').length;
        const meta: SyncMetadata[] = [];
        await getDepositTypes({ onSyncMeta: (m) => meta.push(m) });
        const callsAfter = getApiUrls().filter((u) => u === '/api/deposits/types').length;
        expect(callsAfter).toBe(callsBefore + 1);
        expect(meta[0]).toMatchObject({ version: 1, source: 'network' });
      }

      // addDepositType
      await primeDepositTypesCache();
      await addDepositType({
        code: 'ST',
        name: 'Simpanan Tambahan',
        frequency_type: 'monthly',
        default_amount: 75000,
        can_be_withdrawn: true,
        is_active: true,
      });
      await expectCacheInvalidatedOnNextLoad();

      // updateDepositType
      await primeDepositTypesCache();
      await updateDepositType('dt-sw', { default_amount: 60000 });
      await expectCacheInvalidatedOnNextLoad();

      // deleteDepositType
      await primeDepositTypesCache();
      await deleteDepositType('dt-sw');
      await expectCacheInvalidatedOnNextLoad();

      // bulkImportDepositTypes
      await primeDepositTypesCache();
      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/deposit-types/bulk-import') {
          return { success: true, imported: 1, updated: 0, skipped: 0, total: 1 };
        }
        if (url === '/api/deposits/types') {
          return { types: rawTypesV1 };
        }
        if (url.startsWith('/api/deposits/rates?scope=tiers')) {
          return { tiers: [], memberRates: [] };
        }
        return {};
      });
      await bulkImportDepositTypes([
        {
          code: 'SK',
          name: 'Simpanan Khusus',
          frequency_type: 'voluntary',
          default_amount: 0,
          can_be_withdrawn: true,
          is_active: true,
        },
      ]);
      await expectCacheInvalidatedOnNextLoad();
    });
  });

  describe('loan_types caching, active-only isolation & invalidations', () => {
    const fullLoanTypesV1: LoanType[] = [
      {
        id: 'lt-reg',
        code: 'REG',
        name: 'Pinjaman Reguler',
        max_duration_months: 24,
        financing_scheme: 'CASH_ZERO_INTEREST',
        default_markup_percent: 0,
        is_active: true,
      },
      {
        id: 'lt-old',
        code: 'OLD',
        name: 'Pinjaman Nonaktif',
        max_duration_months: 12,
        financing_scheme: 'CASH_ZERO_INTEREST',
        default_markup_percent: 0,
        is_active: false,
      },
    ];

    it('caches full loan_types via getLoanTypes() and reuses cache in getActiveLoanTypes() with 0 extra D1 calls', async () => {
      let nowMs = 1_700_000_200_000;
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/loans/products') {
          return { products: fullLoanTypesV1, loan_types: fullLoanTypesV1 };
        }
        return {};
      });

      const metaEvents: SyncMetadata[] = [];

      // 1. Cold getLoanTypes() (v1) caches both active & inactive rows
      const first = await getLoanTypes({ onSyncMeta: (m) => metaEvents.push(m) });
      expect(first).toHaveLength(2);
      expect(first.some((lt) => lt.id === 'lt-old' && !lt.is_active)).toBe(true);
      expect(getApiUrls().filter((u) => u === '/api/loans/products')).toHaveLength(1);
      expect(metaEvents[0]).toMatchObject({ version: 1, source: 'network' });

      // 2. Second getLoanTypes() makes 0 calls to /api/loans/products
      const second = await getLoanTypes({ onSyncMeta: (m) => metaEvents.push(m) });
      expect(second).toHaveLength(2);
      expect(getApiUrls().filter((u) => u === '/api/loans/products')).toHaveLength(1);
      expect(metaEvents[1]).toMatchObject({ version: 1, source: 'cache' });

      // 3. Subsequent getActiveLoanTypes() hits warm 'loan_types' cache within 15s cooldown
      //    with 0 calls to ?active_only=true and 0 extra /api/sync/versions calls
      const activeMeta: SyncMetadata[] = [];
      const activeOnly = await getActiveLoanTypes({
        onSyncMeta: (m) => activeMeta.push(m),
      });
      expect(activeOnly).toHaveLength(1);
      expect(activeOnly[0].id).toBe('lt-reg');
      expect(getApiUrls().filter((u) => u.includes('/api/loans/products'))).toHaveLength(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(activeMeta[0]).toMatchObject({ version: 1, source: 'cache' });

      // 4. loanService.getAllLoanTypes() also shares the same warm cache
      const allViaLoanService = await loanService.getAllLoanTypes();
      expect(allViaLoanService).toHaveLength(2);
      expect(getApiUrls().filter((u) => u.includes('/api/loans/products'))).toHaveLength(1);

      // 5. forceRefresh: true on getActiveLoanTypes bypasses warm cache and calls ?active_only=true
      const activeOnlyRows = fullLoanTypesV1.filter((lt) => lt.is_active);
      mockedApiFetch.mockResolvedValueOnce({ products: activeOnlyRows });
      const forcedActive = await getActiveLoanTypes({
        forceRefresh: true,
        onSyncMeta: (m) => activeMeta.push(m),
      });
      expect(forcedActive).toEqual(activeOnlyRows);
      expect(activeMeta[1]).toMatchObject({ version: 0, source: 'network' });
      expect(getApiUrls()).toContain('/api/loans/products?active_only=true');

      // 6. Server version bump (v2) after cooldown expires causes getLoanTypes() to re-fetch full list
      nowMs += VERSION_CHECK_COOLDOWN_MS + 1;
      serverVersions.loan_types = 2;
      const v2List: LoanType[] = [
        ...fullLoanTypesV1,
        {
          id: 'lt-brg',
          code: 'BRG',
          name: 'Barang Elektronik',
          max_duration_months: 12,
          financing_scheme: 'GOODS_MARKUP',
          default_markup_percent: 5,
          is_active: true,
        },
      ];
      mockedApiFetch.mockResolvedValueOnce({ products: v2List, loan_types: v2List });
      const bumped = await getLoanTypes({ onSyncMeta: (m) => metaEvents.push(m) });
      expect(bumped).toHaveLength(3);
      expect(metaEvents[2]).toMatchObject({ version: 2, source: 'network' });
    });

    it('keeps cold getActiveLoanTypes() isolated so partial active_only rows never overwrite loan_types cache', async () => {
      const activeOnlyRows = fullLoanTypesV1.filter((lt) => lt.is_active);
      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/loans/products?active_only=true') {
          return { products: activeOnlyRows };
        }
        if (url === '/api/loans/products') {
          return { products: fullLoanTypesV1, loan_types: fullLoanTypesV1 };
        }
        return {};
      });

      // Cold getActiveLoanTypes() -> calls /api/loans/products?active_only=true
      const active = await getActiveLoanTypes();
      expect(active).toHaveLength(1);
      expect(getApiUrls()).toEqual(['/api/loans/products?active_only=true']);

      // Subsequent getLoanTypes() MUST still fetch full list (both active + inactive)
      const fullMeta: SyncMetadata[] = [];
      const full = await getLoanTypes({ onSyncMeta: (m) => fullMeta.push(m) });
      expect(full).toHaveLength(2);
      expect(full.some((lt) => !lt.is_active)).toBe(true);
      expect(fullMeta[0]).toMatchObject({ version: 1, source: 'network' });
      expect(getApiUrls()).toEqual([
        '/api/loans/products?active_only=true',
        '/api/loans/products',
      ]);
    });

    it('invalidates loan_types cache after addLoanType, updateLoanType, deleteLoanType, bulkImportLoanTypes, and loanService product mutations', async () => {
      async function primeLoanTypesCache() {
        await clearAllMasterSyncCache();
        mockedApiFetch.mockReset();
        mockedApiFetch.mockImplementation(async (url: string) => {
          if (url === '/api/loans/products') {
            return { products: fullLoanTypesV1, loan_types: fullLoanTypesV1 };
          }
          return {
            success: true,
            product: fullLoanTypesV1[0],
            loan_type: fullLoanTypesV1[0],
          };
        });

        await getLoanTypes();
        expect(getApiUrls().filter((u) => u === '/api/loans/products')).toHaveLength(1);

        await getLoanTypes();
        expect(getApiUrls().filter((u) => u === '/api/loans/products')).toHaveLength(1);
      }

      async function expectLoanCacheInvalidated() {
        const callsBefore = getApiUrls().filter((u) => u === '/api/loans/products').length;
        const meta: SyncMetadata[] = [];
        await getLoanTypes({ onSyncMeta: (m) => meta.push(m) });
        const callsAfter = getApiUrls().filter((u) => u === '/api/loans/products').length;
        expect(callsAfter).toBe(callsBefore + 1);
        expect(meta[0]).toMatchObject({ version: 1, source: 'network' });
      }

      // addLoanType
      await primeLoanTypesCache();
      await addLoanType({
        code: 'DARURAT',
        name: 'Pinjaman Darurat',
        max_duration_months: 6,
        is_active: true,
      });
      await expectLoanCacheInvalidated();

      // updateLoanType
      await primeLoanTypesCache();
      await updateLoanType('lt-reg', { max_duration_months: 36 });
      await expectLoanCacheInvalidated();

      // deleteLoanType
      await primeLoanTypesCache();
      await deleteLoanType('lt-old');
      await expectLoanCacheInvalidated();

      // bulkImportLoanTypes
      await primeLoanTypesCache();
      mockedApiFetch.mockImplementation(async (url: string) => {
        if (url === '/api/loan-types/bulk-import') {
          return { success: true, imported: 1, updated: 0, skipped: 0, total: 1 };
        }
        if (url === '/api/loans/products') {
          return { products: fullLoanTypesV1, loan_types: fullLoanTypesV1 };
        }
        return {};
      });
      await bulkImportLoanTypes([
        {
          code: 'IMP',
          name: 'Pinjaman Impor',
          financing_scheme: 'CASH_ZERO_INTEREST',
          max_duration_months: 12,
          default_markup_percent: 0,
          is_active: true,
        },
      ]);
      await expectLoanCacheInvalidated();

      // loanService.createLoanProduct
      await primeLoanTypesCache();
      await loanService.createLoanProduct({
        code: 'PROD',
        name: 'Produk Baru',
        max_duration_months: 12,
        is_active: true,
      });
      await expectLoanCacheInvalidated();

      // loanService.updateLoanProduct
      await primeLoanTypesCache();
      await loanService.updateLoanProduct('lt-reg', { name: 'Pinjaman Reguler Baru' });
      await expectLoanCacheInvalidated();

      // loanService.deleteLoanProduct
      await primeLoanTypesCache();
      await loanService.deleteLoanProduct('lt-old', true);
      await expectLoanCacheInvalidated();
    });
  });

  describe('batchUpdateMemberSatker anggota cache invalidation', () => {
    it('invalidates anggota cache after batchUpdateMemberSatker succeeds and preserves cache on failure', async () => {
      const anggotaFetcher = vi
        .fn()
        .mockResolvedValueOnce([{ id: 'm-1', nrp: '101', nama: 'Anggota 1', satker: 'LAMA' }])
        .mockResolvedValueOnce([{ id: 'm-1', nrp: '101', nama: 'Anggota 1', satker: 'NGAWI' }]);

      // Prime 'anggota' cache (v1)
      const first = await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher: anggotaFetcher,
      });
      expect(first.source).toBe('network');

      // Failed batch update (updatedCount=0 and errors non-empty) should preserve warm cache
      mockedApiFetch.mockRejectedValueOnce(new Error('Network timeout'));
      const failedRes = await batchUpdateMemberSatker([{ id: 'm-1', satker: 'ngawi' }]);
      expect(failedRes.updatedCount).toBe(0);
      expect(failedRes.errors).toHaveLength(1);

      const stillWarm = await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher: anggotaFetcher,
      });
      expect(stillWarm.source).toBe('cache');
      expect(anggotaFetcher).toHaveBeenCalledTimes(1);

      // Successful batch update invalidates 'anggota' cache
      mockedApiFetch.mockResolvedValueOnce({
        success: true,
        updatedCount: 1,
        errors: [],
      });
      const okRes = await batchUpdateMemberSatker([{ id: 'm-1', satker: 'ngawi' }]);
      expect(okRes.updatedCount).toBe(1);
      expect(okRes.errors).toEqual([]);

      const afterUpdate = await loadSyncedMasterData({
        tableName: 'anggota',
        fetcher: anggotaFetcher,
      });
      expect(afterUpdate.source).toBe('network');
      expect(afterUpdate.data).toEqual([
        { id: 'm-1', nrp: '101', nama: 'Anggota 1', satker: 'NGAWI' },
      ]);
      expect(anggotaFetcher).toHaveBeenCalledTimes(2);
    });
  });
});
