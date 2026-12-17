import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildYearEndArchiveStamp,
  clearAllClosingArchiveCache,
  invalidateMonthlyArchiveCacheFrom,
  invalidateYearEndArchiveCache,
  loadMonthlyArchiveWithCache,
  loadYearEndArchiveWithCache,
  mergeLocalInventoryIntoMonthlySnapshot,
  readCachedMonthlyArchive,
  readCachedYearEndArchive,
} from './closingArchiveCache';
import { clearAllMasterSyncCache } from './masterSyncCache';

describe('closingArchiveCache (TB-2 Monthly Archive & RAT-2 Year-End Archive)', () => {
  beforeEach(async () => {
    await clearAllClosingArchiveCache();
  });

  it('TB-2: serves IndexedDB cache hit (0 extra fetch, INDEXEDDB_CACHE) when updated_at matches, and refreshes on change or cascade invalidation', async () => {
    const fetcher = vi.fn(async () => [
      { member_id: 'm-1', closing_savings: 500_000 },
      { member_id: 'm-2', closing_savings: 750_000 },
    ]);

    // 1. Cold miss -> D1_LIVE
    const first = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
      fetcher,
    });
    expect(first.origin).toBe('D1_LIVE');
    expect(first.fromCache).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 2. Warm hit with matching updated_at -> INDEXEDDB_CACHE, 0 extra fetch
    const second = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
      fetcher,
    });
    expect(second.origin).toBe('INDEXEDDB_CACHE');
    expect(second.fromCache).toBe(true);
    expect(second.memberSummaries).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 3. Seed month 11 as well, then cascade-invalidate from month 10 -> clears 10 & 11
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 11,
      closingId: 'mc-2026-11',
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
      fetcher,
    });
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 9,
      closingId: 'mc-2026-09',
      expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
      fetcher,
    });

    await invalidateMonthlyArchiveCacheFrom(2026, 10);
    expect(await readCachedMonthlyArchive(2026, 9)).not.toBeNull();
    expect(await readCachedMonthlyArchive(2026, 10)).toBeNull();
    expect(await readCachedMonthlyArchive(2026, 11)).toBeNull();

    // 4. Re-load month 10 with new updated_at -> D1_LIVE
    const afterInvalidation = await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 10,
      closingId: 'mc-2026-10',
      expectedUpdatedAt: '2026-12-15T10:00:00.000Z',
      fetcher,
    });
    expect(afterInvalidation.origin).toBe('D1_LIVE');
    expect(afterInvalidation.fromCache).toBe(false);
  });

  it('TB-3: merges local products inventory valuation into MonthlyClosingSnapshot with Total Aktiva === Total Passiva (Rp 0 diff)', () => {
    const baseSnapshot = {
      fiscalYear: 2026,
      periodMonth: 12,
      inventoryValuation: 0,
      totalAssets: 15_000_000,
      totalLiabilities: 10_000_000,
      initialCapitalAndReserves: 4_000_000,
      totalEquity: 5_000_000,
      totalPassiva: 15_000_000,
    };

    const products = [
      { id: 'p-1', stock: 10, buy_price: 20_000, is_active: 1 }, // 200,000
      { id: 'p-2', stock: 5, buy_price: 60_000, is_active: true }, // 300,000
      { id: 'p-off', stock: 100, buy_price: 10_000, is_active: 0 }, // ignored
    ];

    const merged = mergeLocalInventoryIntoMonthlySnapshot(baseSnapshot, products);
    expect(merged.inventoryValuation).toBe(500_000);
    expect(merged.totalAssets).toBe(15_500_000);
    expect(merged.initialCapitalAndReserves).toBe(4_500_000);
    expect(merged.totalEquity).toBe(5_500_000);
    expect(merged.totalPassiva).toBe(15_500_000);
    expect(merged.totalAssets - merged.totalPassiva).toBe(0);
  });

  it('RAT-2: serves IndexedDB archive cache hit for CLOSED fiscal year and invalidates on adjustment or explicit invalidation', async () => {
    const closing = {
      id: 'fyc-2025',
      status: 'CLOSED',
      closing_date: '2025-12-31',
      executed_at: '2026-01-15T10:00:00.000Z',
      shu_accrued_payable: 250_000,
    };
    const stampV1 = buildYearEndArchiveStamp({
      closing,
      adjustmentsCount: 0,
      latestAdjustmentAt: null,
    });

    const fetcher = vi.fn(async () => ({
      preview: { fiscalYear: 2025, isClosed: true, netShuAmount: 12_000_000, memberRows: [] },
      adjustments: [],
    }));

    // 1. Cold miss -> D1_LIVE
    const first = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV1,
      fetcher,
    });
    expect(first.origin).toBe('D1_LIVE');
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 2. Warm hit -> INDEXEDDB_CACHE, 0 extra fetch
    const second = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV1,
      fetcher,
    });
    expect(second.origin).toBe('INDEXEDDB_CACHE');
    expect(second.fromCache).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 3. New prior-year adjustment changes stamp -> D1_LIVE refresh
    const stampV2 = buildYearEndArchiveStamp({
      closing,
      adjustmentsCount: 1,
      latestAdjustmentAt: '2026-02-01T08:00:00.000Z',
    });
    const third = await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: stampV2,
      fetcher,
    });
    expect(third.origin).toBe('D1_LIVE');
    expect(fetcher).toHaveBeenCalledTimes(2);

    // 4. Explicit invalidation removes entry
    await invalidateYearEndArchiveCache(2025);
    expect(await readCachedYearEndArchive(2025)).toBeNull();
  });

  it('clearAllMasterSyncCache() clears both TB-2 and RAT-2 closing archive caches on logout', async () => {
    await loadMonthlyArchiveWithCache({
      fiscalYear: 2026,
      periodMonth: 11,
      closingId: 'mc-2026-11',
      expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
      fetcher: async () => [{ member_id: 'm-1' }],
    });
    await loadYearEndArchiveWithCache({
      fiscalYear: 2025,
      expectedStamp: 'fyc-2025|CLOSED|2026-01-15|0|0|',
      fetcher: async () => ({ preview: { fiscalYear: 2025 }, adjustments: [] }),
    });

    expect(await readCachedMonthlyArchive(2026, 11)).not.toBeNull();
    expect(await readCachedYearEndArchive(2025)).not.toBeNull();

    await clearAllMasterSyncCache();

    expect(await readCachedMonthlyArchive(2026, 11)).toBeNull();
    expect(await readCachedYearEndArchive(2025)).toBeNull();
  });
});
