import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDataOrigin, markDataOrigin } from './dataOrigin';
import { clearAllMasterSyncCache } from './masterSyncCache';
import {
  buildReceiptCacheKey,
  buildRetailPeriodKey,
  clearAllRetailReportCache,
  computeMaxCreatedAt,
  computeSaleCashPortion,
  getTodayJakartaYmd,
  invalidateRetailReportPeriods,
  isHistoricalRetailPeriod,
  MAX_CACHED_RECEIPTS,
  MAX_CACHED_RETAIL_PERIODS,
  mergeRetailPeriodDelta,
  patchRetailCacheAfterCheckout,
  readCachedReceiptDetail,
  readCachedRetailPeriod,
  recomputeOpenShiftLiveSales,
  RETAIL_PERIOD_STORE_NAME,
  RETAIL_RECEIPT_STORE_NAME,
  RETAIL_REPORT_CACHE_DB_NAME,
  RETAIL_REPORT_CACHE_DB_VERSION,
  writeCachedReceiptDetail,
  writeCachedRetailPeriod,
} from './retailReportCache';

function createMockRetailIndexedDB(options?: { failOnOpen?: boolean; failOnPut?: boolean }) {
  const stores = new Map<string, Map<string, any>>();
  const storeKeyPaths = new Map<string, string>();
  const spies = {
    open: vi.fn(),
    createObjectStore: vi.fn(),
    put: vi.fn(),
    get: vi.fn(),
    getAll: vi.fn(),
    delete: vi.fn(),
    clear: vi.fn(),
  };

  const makeRequest = <T>(executor: () => T, forceError?: boolean): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      if (forceError) {
        (req as unknown as { error: Error }).error = new Error('IDB request failed');
        req.onerror?.({} as Event);
        return;
      }
      try {
        (req as unknown as { result: T }).result = executor();
        req.onsuccess?.({} as Event);
      } catch (err) {
        (req as unknown as { error: unknown }).error = err;
        req.onerror?.({} as Event);
      }
    });

    return req;
  };

  const db = {
    objectStoreNames: {
      contains: (name: string) => stores.has(name),
    },
    createObjectStore: (name: string, opts?: IDBObjectStoreParameters) => {
      spies.createObjectStore(name, opts);
      if (!stores.has(name)) {
        stores.set(name, new Map());
      }
      storeKeyPaths.set(name, String(opts?.keyPath || 'id'));
      return {};
    },
    transaction: (storeName: string, _mode: IDBTransactionMode) => {
      const storeMap = stores.get(storeName) ?? new Map<string, any>();
      const keyPath = storeKeyPaths.get(storeName) ?? 'id';
      const store = {
        get: (key: string) => {
          spies.get(storeName, key);
          return makeRequest(() => storeMap.get(key));
        },
        getAll: () => {
          spies.getAll(storeName);
          return makeRequest(() => Array.from(storeMap.values()));
        },
        put: (value: Record<string, any>) => {
          spies.put(storeName, value);
          return makeRequest(() => {
            const key = String(value[keyPath]);
            storeMap.set(key, value);
            return key;
          }, options?.failOnPut);
        },
        delete: (key: string) => {
          spies.delete(storeName, key);
          return makeRequest(() => {
            storeMap.delete(key);
            return undefined;
          });
        },
        clear: () => {
          spies.clear(storeName);
          return makeRequest(() => {
            storeMap.clear();
            return undefined;
          });
        },
      };
      return {
        objectStore: () => store,
        onerror: null,
        onabort: null,
      };
    },
    close: vi.fn(),
    onversionchange: null,
    onclose: null,
  };

  const idbFactory = {
    open: (name: string, version?: number) => {
      spies.open(name, version);
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onblocked: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;

      queueMicrotask(() => {
        if (options?.failOnOpen) {
          (req as unknown as { error: Error }).error = new Error('IDB open blocked');
          req.onerror?.({} as Event);
          return;
        }
        if (!stores.has(RETAIL_PERIOD_STORE_NAME) || !stores.has(RETAIL_RECEIPT_STORE_NAME)) {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        req.onsuccess?.({} as Event);
      });

      return req;
    },
  } as unknown as IDBFactory;

  return { idbFactory, stores, spies };
}

describe('retailReportCache (Period-Scoped IDB + Lazy Receipt Cache)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await clearAllRetailReportCache();
  });

  afterEach(async () => {
    await clearAllRetailReportCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('computes Jakarta WIB dates, historical detection, keys, max cursor, and cash portion accurately', () => {
    // 2026-12-16T20:00:00.000Z = 2026-12-17 03:00 WIB
    expect(getTodayJakartaYmd(new Date('2026-12-16T20:00:00.000Z'))).toBe('2026-12-17');
    expect(isHistoricalRetailPeriod('2026-12-15', '2026-12-16')).toBe(true);
    expect(isHistoricalRetailPeriod('2026-12-16', '2026-12-16')).toBe(false);
    expect(isHistoricalRetailPeriod('2026-12-17', '2026-12-16')).toBe(false);

    expect(buildRetailPeriodKey('2026-12-01', '2026-12-16')).toBe('2026-12-01__2026-12-16__all');
    expect(buildRetailPeriodKey('2026-12-01', '2026-12-16', 'all')).toBe(
      '2026-12-01__2026-12-16__all'
    );
    expect(buildRetailPeriodKey('2026-12-01', '2026-12-16', 'kasir-1')).toBe(
      '2026-12-01__2026-12-16__kasir-1'
    );
    expect(buildReceiptCacheKey('sale-123')).toBe('sale_receipt:sale-123');

    expect(
      computeMaxCreatedAt([
        { created_at: '2026-12-16T01:00:00.000Z' },
        { created_at: '2026-12-16T09:15:30.000Z' },
        { created_at: null },
      ])
    ).toBe('2026-12-16T09:15:30.000Z');

    expect(
      computeSaleCashPortion({
        total_amount: 40000,
        paid_cash: 50000,
        paid_deposit: 0,
        paid_credit: 0,
        payment_scheme: 'cash',
      })
    ).toBe(40000);
    expect(
      computeSaleCashPortion({
        total_amount: 50000,
        paid_cash: 0,
        paid_deposit: 0,
        paid_credit: 0,
        payment_scheme: 'cash',
      })
    ).toBe(50000);
  });

  it('enforces LRU eviction capping period_eod at 12 periods and updates lastAccessedAt on read', async () => {
    const mockIdb = createMockRetailIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);

    expect(MAX_CACHED_RETAIL_PERIODS).toBe(12);

    for (let day = 1; day <= 12; day += 1) {
      const dateStr = `2026-11-${String(day).padStart(2, '0')}`;
      await writeCachedRetailPeriod({
        periodKey: buildRetailPeriodKey(dateStr, dateStr),
        startDate: dateStr,
        endDate: dateStr,
        cashierId: 'all',
        transactions: [{ id: `tx-${day}` }],
        shifts: [],
        lastSalesCreatedAt: `${dateStr}T10:00:00.000Z`,
        syncedAt: `${dateStr}T10:05:00.000Z`,
        lastCheckedAt: 1000 + day,
      });
    }

    expect(mockIdb.spies.open).toHaveBeenCalledWith(
      RETAIL_REPORT_CACHE_DB_NAME,
      RETAIL_REPORT_CACHE_DB_VERSION
    );

    // Touch day 1 so day 2 & day 3 become the 2 least recently accessed periods
    const touchedDay1 = await readCachedRetailPeriod('2026-11-01__2026-11-01__all');
    expect(touchedDay1).not.toBeNull();

    for (let day = 13; day <= 14; day += 1) {
      const dateStr = `2026-11-${String(day).padStart(2, '0')}`;
      await writeCachedRetailPeriod({
        periodKey: buildRetailPeriodKey(dateStr, dateStr),
        startDate: dateStr,
        endDate: dateStr,
        cashierId: 'all',
        transactions: [{ id: `tx-${day}` }],
        shifts: [],
        lastSalesCreatedAt: `${dateStr}T10:00:00.000Z`,
        syncedAt: `${dateStr}T10:05:00.000Z`,
        lastCheckedAt: 1000 + day,
      });
    }

    const periodStore = mockIdb.stores.get(RETAIL_PERIOD_STORE_NAME)!;
    expect(periodStore.size).toBe(12);
    expect(periodStore.has('2026-11-01__2026-11-01__all')).toBe(true);
    expect(periodStore.has('2026-11-02__2026-11-02__all')).toBe(false);
    expect(periodStore.has('2026-11-03__2026-11-03__all')).toBe(false);
    expect(periodStore.has('2026-11-14__2026-11-14__all')).toBe(true);
    expect(await readCachedRetailPeriod('2026-11-02__2026-11-02__all')).toBeNull();
    expect(await readCachedRetailPeriod('2026-11-03__2026-11-03__all')).toBeNull();
  });

  it('enforces LRU eviction capping receipt_details (sale_receipt:${saleId}) at 100 receipts', async () => {
    const mockIdb = createMockRetailIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);

    expect(MAX_CACHED_RECEIPTS).toBe(100);

    for (let i = 1; i <= 100; i += 1) {
      await writeCachedReceiptDetail(
        `sale-${i}`,
        { id: `sale-${i}`, sale_number: `POS-${i}`, total_amount: i * 1000 },
        'D1_LIVE'
      );
    }

    // Touch sale-1 so sale-2 and sale-3 become oldest
    const hit1 = await readCachedReceiptDetail('sale-1');
    expect(hit1?.id).toBe('sale-1');
    expect(getDataOrigin(hit1)).toBe('INDEXEDDB_CACHE');

    await writeCachedReceiptDetail(
      'sale-101',
      { id: 'sale-101', sale_number: 'POS-101', total_amount: 101000 },
      'D1_LIVE'
    );
    await writeCachedReceiptDetail(
      'sale-102',
      { id: 'sale-102', sale_number: 'POS-102', total_amount: 102000 },
      'D1_LIVE'
    );

    const receiptStore = mockIdb.stores.get(RETAIL_RECEIPT_STORE_NAME)!;
    expect(receiptStore.size).toBe(100);
    expect(receiptStore.has('sale_receipt:sale-1')).toBe(true);
    expect(receiptStore.has('sale_receipt:sale-2')).toBe(false);
    expect(receiptStore.has('sale_receipt:sale-3')).toBe(false);
    expect(receiptStore.has('sale_receipt:sale-102')).toBe(true);
    expect(await readCachedReceiptDetail('sale-2')).toBeNull();
    expect(await readCachedReceiptDetail('sale-3')).toBeNull();
  });

  it('purges both period_eod and receipt_details when clearAllMasterSyncCache() is invoked', async () => {
    const mockIdb = createMockRetailIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);

    await writeCachedRetailPeriod({
      periodKey: '2026-12-16__2026-12-16__all',
      startDate: '2026-12-16',
      endDate: '2026-12-16',
      cashierId: 'all',
      transactions: [{ id: 'sale-1', total_amount: 15000 }],
      shifts: [{ id: 'shift-1', status: 'open' }],
      lastSalesCreatedAt: '2026-12-16T05:00:00.000Z',
      syncedAt: '2026-12-16T05:01:00.000Z',
      lastCheckedAt: Date.now(),
    });
    await writeCachedReceiptDetail('sale-1', { id: 'sale-1', items: [] }, 'D1_LIVE');

    expect(mockIdb.stores.get(RETAIL_PERIOD_STORE_NAME)!.size).toBe(1);
    expect(mockIdb.stores.get(RETAIL_RECEIPT_STORE_NAME)!.size).toBe(1);

    await clearAllMasterSyncCache();

    expect(mockIdb.stores.get(RETAIL_PERIOD_STORE_NAME)!.size).toBe(0);
    expect(mockIdb.stores.get(RETAIL_RECEIPT_STORE_NAME)!.size).toBe(0);
    expect(await readCachedRetailPeriod('2026-12-16__2026-12-16__all')).toBeNull();
    expect(await readCachedReceiptDetail('sale-1')).toBeNull();
  });

  it('falls back cleanly to in-memory Maps when indexedDB fails on open or put', async () => {
    const brokenIdb = createMockRetailIndexedDB({ failOnOpen: true });
    vi.stubGlobal('indexedDB', brokenIdb.idbFactory);

    await writeCachedRetailPeriod({
      periodKey: '2026-12-10__2026-12-10__all',
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      cashierId: 'all',
      transactions: [{ id: 'mem-tx-1' }],
      shifts: [],
      lastSalesCreatedAt: '2026-12-10T01:00:00.000Z',
      syncedAt: '2026-12-10T01:01:00.000Z',
      lastCheckedAt: Date.now(),
    });
    await writeCachedReceiptDetail('mem-tx-1', { id: 'mem-tx-1', total_amount: 5000 }, 'D1_LIVE');

    const periodHit = await readCachedRetailPeriod('2026-12-10__2026-12-10__all');
    expect(periodHit?.transactions[0].id).toBe('mem-tx-1');

    const receiptHit = await readCachedReceiptDetail('mem-tx-1');
    expect(receiptHit?.id).toBe('mem-tx-1');
    expect(getDataOrigin(receiptHit)).toBe('INDEXEDDB_CACHE');

    // Clear and also test failOnPut
    await clearAllRetailReportCache();
    const failPutIdb = createMockRetailIndexedDB({ failOnPut: true });
    vi.stubGlobal('indexedDB', failPutIdb.idbFactory);

    await writeCachedRetailPeriod({
      periodKey: '2026-12-11__2026-12-11__all',
      startDate: '2026-12-11',
      endDate: '2026-12-11',
      cashierId: 'all',
      transactions: [{ id: 'mem-tx-2' }],
      shifts: [],
      lastSalesCreatedAt: '2026-12-11T01:00:00.000Z',
      syncedAt: '2026-12-11T01:01:00.000Z',
      lastCheckedAt: Date.now(),
    });
    expect((await readCachedRetailPeriod('2026-12-11__2026-12-11__all'))?.transactions[0].id).toBe(
      'mem-tx-2'
    );
  });

  it('mergeRetailPeriodDelta preserves INDEXEDDB_CACHE on untouched rows, marks delta rows D1_LIVE, recomputes open shift liveCashSales, and clears fastMoving only on new sales', () => {
    const existingFastMoving = [{ sku: 'SKU-1', name: 'Beras', qty: 2, omzet: 100000 }];
    const existingEntry = {
      periodKey: '2026-12-16__2026-12-16__all',
      startDate: '2026-12-16',
      endDate: '2026-12-16',
      cashierId: 'all',
      transactions: [
        {
          id: 'tx-old',
          shift_id: 'shift-open',
          transaction_date: '2026-12-16',
          created_at: '2026-12-16T02:00:00.000Z',
          total_amount: 50000,
          paid_cash: 50000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
        },
      ],
      shifts: [
        {
          id: 'shift-open',
          opened_at: '2026-12-16T01:00:00.000Z',
          closed_at: null,
          status: 'open',
          initial_cash: 100000,
          cash_sales: 50000,
          deposit_sales: 0,
          credit_sales: 0,
          non_cash_sales: 0,
          total_sales: 50000,
          expected_cash: 150000,
          transaction_count: 1,
        },
        {
          id: 'shift-closed',
          opened_at: '2026-12-16T00:10:00.000Z',
          closed_at: '2026-12-16T00:50:00.000Z',
          status: 'closed',
          initial_cash: 100000,
          cash_sales: 20000,
          expected_cash: 120000,
          actual_cash: 120000,
          difference: 0,
          transaction_count: 1,
        },
      ],
      lastSalesCreatedAt: '2026-12-16T02:00:00.000Z',
      syncedAt: '2026-12-16T02:05:00.000Z',
      lastCheckedAt: 1000,
      lastAccessedAt: 1000,
      fastMoving: existingFastMoving,
      fastMovingSyncedAt: '2026-12-16T02:05:00.000Z',
      fastMovingCheckedAt: 1000,
    };

    // 1. Empty delta preserves fastMoving & INDEXEDDB_CACHE
    const unchanged = mergeRetailPeriodDelta({
      existing: existingEntry,
      deltaTransactions: [],
      deltaShifts: [{ ...existingEntry.shifts[0] }],
      serverMaxCreatedAt: '2026-12-16T02:00:00.000Z',
    });
    expect(unchanged.fastMoving).toEqual(existingFastMoving);
    expect(unchanged.lastSalesCreatedAt).toBe('2026-12-16T02:00:00.000Z');
    expect(getDataOrigin(unchanged.transactions[0])).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(unchanged.shifts[0])).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(unchanged.shifts[1])).toBe('INDEXEDDB_CACHE');

    // 2. New delta sale arrives -> sorted DESC, new tx = D1_LIVE, old tx = INDEXEDDB_CACHE, open shift recomputed & D1_LIVE, fastMoving invalidated
    const updated = mergeRetailPeriodDelta({
      existing: existingEntry,
      deltaTransactions: [
        {
          id: 'tx-new',
          shift_id: 'shift-open',
          transaction_date: '2026-12-16',
          created_at: '2026-12-16T04:00:00.000Z',
          total_amount: 35000,
          paid_cash: 25000,
          paid_deposit: 10000,
          paid_credit: 0,
          payment_scheme: 'split',
          sale_status: 'completed',
        },
      ],
      deltaShifts: [],
      serverMaxCreatedAt: '2026-12-16T04:00:00.000Z',
    });

    expect(updated.transactions.map((t) => t.id)).toEqual(['tx-new', 'tx-old']);
    expect(getDataOrigin(updated.transactions.find((t) => t.id === 'tx-new'))).toBe('D1_LIVE');
    expect(getDataOrigin(updated.transactions.find((t) => t.id === 'tx-old'))).toBe(
      'INDEXEDDB_CACHE'
    );
    const openShift = updated.shifts.find((s) => s.id === 'shift-open');
    expect(openShift?.cash_sales).toBe(75000);
    expect(openShift?.deposit_sales).toBe(10000);
    expect(openShift?.total_sales).toBe(85000);
    expect(openShift?.transaction_count).toBe(2);
    expect(openShift?.expected_cash).toBe(175000);
    expect(getDataOrigin(openShift)).toBe('D1_LIVE');
    expect(getDataOrigin(updated.shifts.find((s) => s.id === 'shift-closed'))).toBe(
      'INDEXEDDB_CACHE'
    );
    expect(updated.fastMoving).toBeNull();
    expect(updated.lastSalesCreatedAt).toBe('2026-12-16T04:00:00.000Z');
  });

  it('recomputeOpenShiftLiveSales preserves pre-period cash_sales for cross-day open shifts', () => {
    const crossDayShift: Record<string, any> = {
      id: 'shift-cross',
      opened_at: '2026-12-15T22:00:00+07:00',
      closed_at: null,
      status: 'open',
      initial_cash: 100000,
      cash_sales: 120000,
      deposit_sales: 0,
      credit_sales: 0,
      total_sales: 120000,
      transaction_count: 3,
    };

    const result = recomputeOpenShiftLiveSales(
      [crossDayShift],
      [
        {
          id: 'tx-today',
          shift_id: 'shift-cross',
          total_amount: 30000,
          paid_cash: 30000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
        },
      ],
      { startDate: '2026-12-16', endDate: '2026-12-16' }
    );

    expect(result[0].cash_sales).toBe(120000);
    expect(result[0].expected_cash).toBe(220000);
  });

  it('patchRetailCacheAfterCheckout patches matching period and open shift in-place while strictly preserving lastSalesCreatedAt', async () => {
    const mockIdb = createMockRetailIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);

    const anchorCursor = '2026-12-16T03:00:00.000Z';
    const existingTx = {
      id: 'tx-existing',
      shift_id: 'shift-active',
      sale_number: 'POS-001',
      transaction_date: '2026-12-16',
      created_at: anchorCursor,
      total_amount: 40000,
      paid_cash: 40000,
      paid_deposit: 0,
      paid_credit: 0,
      payment_scheme: 'cash',
      sale_status: 'completed',
    };
    markDataOrigin(existingTx, 'INDEXEDDB_CACHE', { deep: true });

    await writeCachedRetailPeriod({
      periodKey: '2026-12-16__2026-12-16__all',
      startDate: '2026-12-16',
      endDate: '2026-12-16',
      cashierId: 'all',
      transactions: [existingTx],
      shifts: [
        {
          id: 'shift-active',
          cashier_id: 'kasir-1',
          opened_at: '2026-12-16T01:00:00.000Z',
          closed_at: null,
          status: 'open',
          initial_cash: 100000,
          cash_sales: 40000,
          expected_cash: 140000,
          transaction_count: 1,
        },
      ],
      lastSalesCreatedAt: anchorCursor,
      syncedAt: '2026-12-16T03:01:00.000Z',
      lastCheckedAt: 1000,
      fastMoving: [{ sku: 'SKU-1', qty: 1 }],
      fastMovingSyncedAt: '2026-12-16T03:01:00.000Z',
    });

    await writeCachedRetailPeriod({
      periodKey: '2026-12-01__2026-12-10__all',
      startDate: '2026-12-01',
      endDate: '2026-12-10',
      cashierId: 'all',
      transactions: [{ id: 'tx-past' }],
      shifts: [],
      lastSalesCreatedAt: '2026-12-10T09:00:00.000Z',
      syncedAt: '2026-12-10T09:05:00.000Z',
      lastCheckedAt: 1000,
    });

    const patched = await patchRetailCacheAfterCheckout({
      saleId: 'tx-checkout-1',
      saleNumber: 'POS-002',
      transactionDate: '2026-12-16',
      cashierId: 'kasir-1',
      cashierName: 'Kasir Andi',
      memberId: 'mem-1',
      memberName: 'Budi',
      memberNrp: '9988',
      shiftId: 'shift-active',
      subtotal: 25000,
      discount: 0,
      totalAmount: 25000,
      paidCash: 25000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash',
      createdAt: '2026-12-16T05:00:00.000Z',
      totalCogs: 18000,
      grossProfit: 7000,
    });

    expect(patched).toHaveLength(1);
    const updatedToday = await readCachedRetailPeriod('2026-12-16__2026-12-16__all');
    expect(updatedToday?.lastSalesCreatedAt).toBe(anchorCursor);
    expect(updatedToday?.fastMoving).toBeNull();
    expect(updatedToday?.transactions.map((t) => t.id)).toEqual(['tx-checkout-1', 'tx-existing']);
    expect(getDataOrigin(updatedToday?.transactions.find((t) => t.id === 'tx-checkout-1'))).toBe(
      'D1_LIVE'
    );
    expect(getDataOrigin(updatedToday?.transactions.find((t) => t.id === 'tx-existing'))).toBe(
      'INDEXEDDB_CACHE'
    );
    expect(updatedToday?.shifts[0].cash_sales).toBe(65000);
    expect(updatedToday?.shifts[0].expected_cash).toBe(165000);
    expect(updatedToday?.shifts[0].transaction_count).toBe(2);
    expect(getDataOrigin(updatedToday?.shifts[0])).toBe('D1_LIVE');

    // Non-overlapping period stays completely untouched
    const pastPeriod = await readCachedRetailPeriod('2026-12-01__2026-12-10__all');
    expect(pastPeriod?.transactions).toHaveLength(1);
  });

  it('invalidateRetailReportPeriods evicts only overlapping periods and leaves non-overlapping periods & receipt_details intact', async () => {
    const mockIdb = createMockRetailIndexedDB();
    vi.stubGlobal('indexedDB', mockIdb.idbFactory);

    await writeCachedRetailPeriod({
      periodKey: '2026-10-01__2026-10-15__all',
      startDate: '2026-10-01',
      endDate: '2026-10-15',
      cashierId: 'all',
      transactions: [{ id: 'oct-1' }],
      shifts: [],
      lastSalesCreatedAt: '2026-10-15T10:00:00.000Z',
      syncedAt: '2026-10-15T10:00:00.000Z',
      lastCheckedAt: 1000,
    });
    await writeCachedRetailPeriod({
      periodKey: '2026-11-01__2026-11-30__all',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      cashierId: 'all',
      transactions: [{ id: 'nov-1' }],
      shifts: [],
      lastSalesCreatedAt: '2026-11-30T10:00:00.000Z',
      syncedAt: '2026-11-30T10:00:00.000Z',
      lastCheckedAt: 1000,
    });
    await writeCachedReceiptDetail('oct-1', { id: 'oct-1', items: [] }, 'D1_LIVE');

    await invalidateRetailReportPeriods({ minDate: '2026-10-05', maxDate: '2026-10-20' });

    expect(await readCachedRetailPeriod('2026-10-01__2026-10-15__all')).toBeNull();
    expect(await readCachedRetailPeriod('2026-11-01__2026-11-30__all')).not.toBeNull();
    expect(await readCachedReceiptDetail('oct-1')).not.toBeNull();
  });
});
