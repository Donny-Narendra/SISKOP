import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildFinancialPeriodKey,
  clearAllFinancialReportCache,
  computeLocalInventoryValuation,
  FINANCIAL_REPORT_COOLDOWN_MS,
  loadFinancialReportWithCache,
  mergeLocalInventoryIntoFinancialPayload,
  readCachedFinancialPeriod,
  type FinancialStampsApiResponse,
} from './financialReportCache';
import { clearAllMasterSyncCache } from './masterSyncCache';

function makeMockPayload(overrides?: Record<string, any>) {
  return {
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    unit: 'all',
    openingBalance: 10_000_000,
    closingBalance: 12_000_000,
    inventorySkipped: true,
    monthlySummaries: [
      {
        fiscal_year: 2026,
        period_month: 11,
        needs_recalc: 0,
        updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    inventoryAssetSummary: {
      totalInventoryAssetValue: 0,
      activeSkuCount: 0,
      totalStockUnits: 0,
    },
    balanceSheet: {
      netCashBalance: 12_000_000,
      totalLoanReceivable: 5_000_000,
      totalStoreCreditReceivable: 1_000_000,
      totalFailedDebitReceivable: 250_000,
      totalInventoryAssetValue: 0,
      totalCurrentAssets: 18_250_000,
      totalAssets: 18_250_000,
      totalMemberSavings: 14_000_000,
      unpaidSupplierDebt: 500_000,
      shuAccruedPayable: 250_000,
      totalLiabilities: 14_750_000,
      currentPeriodNetShu: 1_500_000,
      initialCapitalAndReserves: 2_000_000,
      totalEquity: 3_500_000,
      totalPassiva: 18_250_000,
      isBalanced: true,
      netAssetVsSavingsDiff: 4_250_000,
    },
    closedFiscalYear: null,
    ...overrides,
  };
}

describe('financialReportCache (Stamp-Validated IndexedDB Period Cache)', () => {
  beforeEach(async () => {
    await clearAllFinancialReportCache();
  });

  it('serves cache hit with 0 full fetches & INDEXEDDB_CACHE origin when needs_recalc === 0 and updated_at matches', async () => {
    const baseTime = 1_700_000_000_000;
    const products = [
      { id: 'p-1', stock: 10, buy_price: 25_000, is_active: true },
      { id: 'p-2', stock: 4, buy_price: 50_000, is_active: 1 },
      { id: 'p-inactive', stock: 99, buy_price: 100_000, is_active: false },
    ];

    const fetchStamps = vi.fn(async (year: number): Promise<FinancialStampsApiResponse> => ({
      year,
      months: [
        {
          fiscal_year: 2026,
          period_month: 11,
          needs_recalc: 0,
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      yearClosing: null,
    }));

    const fetchFullReport = vi.fn(async () => makeMockPayload());
    const loadProducts = vi.fn(async () => products);

    // 1. Cold miss -> fetches from D1 with skipInventory=true
    const first = await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      unit: 'all',
      fetchStamps,
      fetchFullReport,
      loadProducts,
      nowMs: baseTime,
    });
    expect(first.origin).toBe('D1_LIVE');
    expect(first.fromCache).toBe(false);
    expect(fetchFullReport).toHaveBeenCalledTimes(1);
    expect(fetchFullReport).toHaveBeenCalledWith('2026-11-01', '2026-11-30', 'all', true);

    // 2. Within 15s cooldown -> 0 D1 calls at all
    const withinCooldown = await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      unit: 'all',
      fetchStamps,
      fetchFullReport,
      loadProducts,
      nowMs: baseTime + 5_000,
    });
    expect(withinCooldown.origin).toBe('INDEXEDDB_CACHE');
    expect(withinCooldown.fromCache).toBe(true);
    expect(withinCooldown.stampsChecked).toBe(false);
    expect(fetchStamps).toHaveBeenCalledTimes(0);
    expect(fetchFullReport).toHaveBeenCalledTimes(1);

    // 3. Past cooldown -> checks stamps only, 0 full fetch
    const pastCooldown = await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      unit: 'all',
      fetchStamps,
      fetchFullReport,
      loadProducts,
      nowMs: baseTime + FINANCIAL_REPORT_COOLDOWN_MS + 1_000,
    });
    expect(pastCooldown.origin).toBe('INDEXEDDB_CACHE');
    expect(pastCooldown.fromCache).toBe(true);
    expect(pastCooldown.stampsChecked).toBe(true);
    expect(fetchStamps).toHaveBeenCalledTimes(1);
    expect(fetchFullReport).toHaveBeenCalledTimes(1);
  });

  it('auto-refreshes from D1 (D1_LIVE) when needs_recalc === 1 or updated_at changes (backdate)', async () => {
    const baseTime = 1_700_000_000_000;
    let serverStamp = '2026-12-01T00:00:00.000Z';
    let serverNeedsRecalc = 0;

    const fetchStamps = vi.fn(async (year: number): Promise<FinancialStampsApiResponse> => ({
      year,
      months: [
        {
          fiscal_year: 2026,
          period_month: 11,
          needs_recalc: serverNeedsRecalc,
          updated_at: serverStamp,
        },
      ],
      yearClosing: null,
    }));

    const fetchFullReport = vi.fn(async () =>
      makeMockPayload({
        monthlySummaries: [
          {
            fiscal_year: 2026,
            period_month: 11,
            needs_recalc: 0,
            updated_at: serverStamp,
          },
        ],
      })
    );

    // Seed cache
    await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      fetchStamps,
      fetchFullReport,
      nowMs: baseTime,
    });
    expect(fetchFullReport).toHaveBeenCalledTimes(1);

    // Case A: needs_recalc becomes 1
    serverNeedsRecalc = 1;
    const dirtyRefresh = await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      fetchStamps,
      fetchFullReport,
      nowMs: baseTime + FINANCIAL_REPORT_COOLDOWN_MS + 2_000,
    });
    expect(dirtyRefresh.origin).toBe('D1_LIVE');
    expect(dirtyRefresh.fromCache).toBe(false);
    expect(fetchFullReport).toHaveBeenCalledTimes(2);

    // Case B: backdate changes updated_at stamp while needs_recalc === 0
    serverNeedsRecalc = 0;
    serverStamp = '2026-12-10T09:30:00.000Z';
    const backdateRefresh = await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      fetchStamps,
      fetchFullReport,
      nowMs: baseTime + FINANCIAL_REPORT_COOLDOWN_MS * 3,
    });
    expect(backdateRefresh.origin).toBe('D1_LIVE');
    expect(backdateRefresh.fromCache).toBe(false);
    expect(fetchFullReport).toHaveBeenCalledTimes(3);
  });

  it('merges local products inventory valuation while preserving Total Aktiva === Total Passiva (Rp 0 diff)', () => {
    const products = [
      { id: 'p-1', stock: 10, buy_price: 25_000, is_active: true }, // 250,000
      { id: 'p-2', stock: 4, buy_price: 50_000, is_active: 1 }, // 200,000
      { id: 'p-zero', stock: 0, buy_price: 99_000, is_active: true }, // ignored
      { id: 'p-neg', stock: -5, buy_price: 10_000, is_active: true }, // ignored
      { id: 'p-off', stock: 20, buy_price: 15_000, is_active: 0 }, // ignored
    ];

    const valuation = computeLocalInventoryValuation(products);
    expect(valuation).toEqual({
      totalInventoryAssetValue: 450_000,
      activeSkuCount: 2,
      totalStockUnits: 14,
    });

    const basePayload = makeMockPayload();
    const merged = mergeLocalInventoryIntoFinancialPayload(basePayload, products);

    expect(merged.inventoryAssetSummary).toEqual(valuation);
    expect(merged.balanceSheet.totalInventoryAssetValue).toBe(450_000);
    expect(merged.balanceSheet.totalCurrentAssets).toBe(18_250_000 + 450_000);
    expect(merged.balanceSheet.totalPassiva).toBe(merged.balanceSheet.totalCurrentAssets);
    expect(merged.balanceSheet.isBalanced).toBe(true);
    expect(
      merged.balanceSheet.totalCurrentAssets - merged.balanceSheet.totalPassiva
    ).toBe(0);
  });

  it('clears financial report cache when clearAllMasterSyncCache() is called on logout', async () => {
    const fetchStamps = vi.fn(async (year: number): Promise<FinancialStampsApiResponse> => ({
      year,
      months: [],
      yearClosing: null,
    }));
    const fetchFullReport = vi.fn(async () => makeMockPayload());

    await loadFinancialReportWithCache({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      fetchStamps,
      fetchFullReport,
    });

    const key = buildFinancialPeriodKey('2026-11-01', '2026-11-30', 'all');
    expect(await readCachedFinancialPeriod(key)).not.toBeNull();

    await clearAllMasterSyncCache();

    expect(await readCachedFinancialPeriod(key)).toBeNull();
  });
});
