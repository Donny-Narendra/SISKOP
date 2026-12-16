import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  hookHarness,
  mockShowToast,
  mockApiFetch,
  mockGetKoperasiProfile,
  mockExportRetailToExcel,
  mockExportRetailReportToPdf,
  mockExportSalesLogToExcel,
} = vi.hoisted(() => ({
  hookHarness: {
    active: false,
    index: 0,
    states: [] as any[],
    effects: [] as Array<() => void | (() => void)>,
    beginRender() {
      this.index = 0;
      this.effects = [];
    },
    reset() {
      this.active = false;
      this.index = 0;
      this.states = [];
      this.effects = [];
    },
  },
  mockShowToast: vi.fn(),
  mockApiFetch: vi.fn(),
  mockGetKoperasiProfile: vi.fn(),
  mockExportRetailToExcel: vi.fn(),
  mockExportRetailReportToPdf: vi.fn(),
  mockExportSalesLogToExcel: vi.fn(),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  const useStateMock = ((initialState?: any) => {
    if (!hookHarness.active) {
      return actual.useState(initialState);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] =
        typeof initialState === 'function' ? initialState() : initialState;
    }
    const setState = (next: any) => {
      hookHarness.states[idx] =
        typeof next === 'function' ? next(hookHarness.states[idx]) : next;
    };
    return [hookHarness.states[idx], setState];
  }) as typeof actual.useState;

  const useEffectMock: typeof actual.useEffect = (effect, deps) => {
    if (!hookHarness.active) {
      return actual.useEffect(effect, deps);
    }
    hookHarness.effects.push(effect);
  };

  const useRefMock = ((initialValue?: any) => {
    if (!hookHarness.active) {
      return actual.useRef(initialValue);
    }
    const idx = hookHarness.index++;
    if (!(idx in hookHarness.states)) {
      hookHarness.states[idx] = { current: initialValue };
    }
    return hookHarness.states[idx];
  }) as typeof actual.useRef;

  const useMemoMock: typeof actual.useMemo = (factory, deps) => {
    if (!hookHarness.active) {
      return actual.useMemo(factory, deps);
    }
    return factory();
  };

  const useCallbackMock: typeof actual.useCallback = (fn, deps) => {
    if (!hookHarness.active) {
      return actual.useCallback(fn, deps);
    }
    return fn;
  };

  return {
    ...actual,
    useState: useStateMock,
    useEffect: useEffectMock,
    useRef: useRefMock,
    useMemo: useMemoMock,
    useCallback: useCallbackMock,
    default: {
      ...((actual as any).default ?? actual),
      useState: useStateMock,
      useEffect: useEffectMock,
      useRef: useRefMock,
      useMemo: useMemoMock,
      useCallback: useCallbackMock,
    },
  };
});

vi.mock('../../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../../components/admin/SaleReceiptModal', () => ({
  default: ({ isOpen, saleId }: { isOpen: boolean; saleId: string | null }) =>
    isOpen ? <div data-testid="sale-receipt-modal">{saleId}</div> : null,
}));

vi.mock('../../../components/pos/ZReportSlip', () => ({
  ZReportSlip: ({ shiftNumber }: { shiftNumber: string }) => (
    <div data-testid="z-report-slip">{shiftNumber}</div>
  ),
}));

vi.mock('../../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/apiClient')>(
    '../../../lib/apiClient'
  );
  return {
    ...actual,
    apiFetch: mockApiFetch,
  };
});

vi.mock('../../../services/settingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: mockGetKoperasiProfile,
  };
});

vi.mock('../../../utils/retailExporter', () => ({
  exportRetailToExcel: mockExportRetailToExcel,
  exportRetailReportToPdf: mockExportRetailReportToPdf,
  exportSalesLogToExcel: mockExportSalesLogToExcel,
}));

import LaporanRetail, { formatRetailSyncBadgeLabel } from './index';
import * as retailReportService from '../../../services/retail-report.service';
import type {
  CashierShift,
  EndOfDayReport,
  FastMovingProduct,
  RetailSyncMetadata,
  StockValuation,
} from '../../../services/retail-report.service';
import * as productService from '../../../services/productService';
import type { Produk } from '../../../services/koperasiService';
import { markDataOrigin } from '../../../utils/dataOrigin';
import { clearAllMasterSyncCache, MASTER_SYNC_STORE_NAME } from '../../../utils/masterSyncCache';
import { getTodayJakartaYmd } from '../../../utils/retailReportCache';
import { DEFAULT_KOPERASI_PROFILE } from '../../../services/settingsService';

function makeTx(overrides: Record<string, any> = {}) {
  return {
    id: 'sale-1',
    sale_number: 'POS-20261216-001',
    invoice_number: 'POS-20261216-001',
    member_id: 'mem-1',
    cashier_id: 'usr-1',
    shift_id: 'shift-1',
    subtotal: 100000,
    discount: 0,
    total_amount: 100000,
    paid_cash: 60000,
    paid_deposit: 25000,
    paid_credit: 15000,
    payment_scheme: 'mixed',
    sale_status: 'completed',
    transaction_date: '2026-12-16',
    created_at: '2026-12-16T08:00:00.000Z',
    completed_at: '2026-12-16T08:00:00.000Z',
    cashier_name: 'Kasir Andi',
    pengelola: { id: 'usr-1', nama: 'Kasir Andi' },
    anggota: { id: 'mem-1', nrp: '8801001', nama: 'Budi Santoso', satker: 'Reskrim' },
    total_cogs: 80000,
    gross_profit: 20000,
    ...overrides,
  };
}

function makeShift(overrides: Partial<CashierShift> = {}): CashierShift {
  return {
    id: 'shift-1',
    shift_number: 'SHF-001',
    cashier_id: 'usr-1',
    cashier_name: 'Kasir Andi',
    opened_at: '2026-12-16T07:00:00.000Z',
    closed_at: null,
    initial_cash: 200000,
    cash_sales: 60000,
    expected_cash: 260000,
    actual_cash: 0,
    difference: 0,
    status: 'open',
    notes: 'Shift pagi',
    transaction_count: 1,
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Produk> = {}): Produk {
  return {
    id: 'prod-1',
    sku: 'SKU-001',
    name: 'Minyak Goreng 2L',
    category_id: 'cat-1',
    category_name: 'Sembako',
    unit: 'pcs',
    buy_price: 30000,
    sell_price: 36000,
    stock: 0,
    min_stock_alert: 5,
    is_active: true,
    updated_at: '2026-12-16T05:00:00.000Z',
    ...overrides,
  };
}

function makeMasterSyncIdb() {
  const backingStore = new Map<string, unknown>();
  const storeNames = new Set<string>();
  const makeRequest = <T,>(executor: () => T): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    } as unknown as IDBRequest<T>;
    queueMicrotask(() => {
      (req as unknown as { result: T }).result = executor();
      req.onsuccess?.({} as Event);
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name: string) => storeNames.has(name) },
    createObjectStore: (name: string) => {
      storeNames.add(name);
      return {};
    },
    transaction: () => {
      const store = {
        get: (key: string) => makeRequest(() => backingStore.get(key)),
        put: (value: { tableName: string }) =>
          makeRequest(() => {
            backingStore.set(value.tableName, value);
            return value.tableName;
          }),
        delete: (key: string) =>
          makeRequest(() => {
            backingStore.delete(key);
            return undefined;
          }),
        clear: () =>
          makeRequest(() => {
            backingStore.clear();
            return undefined;
          }),
      };
      return { objectStore: () => store, onerror: null, onabort: null };
    },
    close: vi.fn(),
    onversionchange: null,
    onclose: null,
  };
  return {
    open: () => {
      const req = {
        result: db,
        error: null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onblocked: null as ((ev: Event) => void) | null,
      } as unknown as IDBOpenDBRequest;
      queueMicrotask(() => {
        if (!storeNames.has(MASTER_SYNC_STORE_NAME)) {
          req.onupgradeneeded?.({} as IDBVersionChangeEvent);
        }
        req.onsuccess?.({} as Event);
      });
      return req;
    },
  } as unknown as IDBFactory;
}

function findElements(
  node: unknown,
  predicate: (el: React.ReactElement<any>) => boolean
): React.ReactElement<any>[] {
  const results: React.ReactElement<any>[] = [];
  const visit = (cur: unknown) => {
    if (!cur) return;
    if (Array.isArray(cur)) {
      for (const item of cur) visit(item);
      return;
    }
    if (React.isValidElement(cur)) {
      const el = cur as React.ReactElement<any>;
      if (predicate(el)) results.push(el);
      if (el.props?.children !== undefined) visit(el.props.children);
    }
  };
  visit(node);
  return results;
}

describe('LaporanRetail (/admin/laporan-retail) - Period Cache, Lazy Tabs, Search/Pagination & Option B 3-Layer DataOrigin', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    hookHarness.reset();
    mockApiFetch.mockReset();
    mockGetKoperasiProfile.mockResolvedValue(DEFAULT_KOPERASI_PROFILE);
    mockExportRetailToExcel.mockResolvedValue(undefined);
    mockExportRetailReportToPdf.mockResolvedValue(undefined);
    mockExportSalesLogToExcel.mockResolvedValue(undefined);
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    hookHarness.reset();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('static source guard: eliminates getShiftReconciliationReport, legacy eager getters, and coarse D1_LIVE page wrapper', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const source = fsModule.readFileSync(new URL('./index.tsx', import.meta.url), 'utf8');

    expect(source).toContain('loadSyncedRetailEod');
    expect(source).toContain('loadSyncedFastMovingProducts');
    expect(source).toContain('getSyncedStockValuation');
    expect(source).not.toContain('getShiftReconciliationReport');
    expect(source).not.toContain('getEndOfDayReport');
    expect(source).not.toContain('getFastMovingProducts');
    expect(source).not.toContain('getStockValuation');
    expect(source).not.toContain('<DataOriginScope origin="D1_LIVE">');
    expect(source).toContain('<DataOriginScope origin="INDEXEDDB_CACHE">');
  });

  it('renders Option B 3-layer DataOrigin coloring across Tab 1, Tab 2, Tab 3, Sync badge, Sinkronkan controls, and search/pagination footer', () => {
    const cachedTx = markDataOrigin(
      makeTx({ id: 'tx-cache', sale_number: 'POS-CACHE-01', total_amount: 100000, paid_cash: 100000, paid_deposit: 0, paid_credit: 0 }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const liveTx = markDataOrigin(
      makeTx({ id: 'tx-live', sale_number: 'POS-LIVE-02', total_amount: 150000, paid_cash: 50000, paid_deposit: 50000, paid_credit: 50000 }),
      'D1_LIVE',
      { deep: true }
    );
    const cachedShift = markDataOrigin(
      makeShift({ id: 'shf-cache', shift_number: 'SHF-CACHE-1', status: 'closed', closed_at: '2026-12-16T14:00:00.000Z', actual_cash: 260000 }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const liveShift = markDataOrigin(
      makeShift({ id: 'shf-live', shift_number: 'SHF-LIVE-2', status: 'open', closed_at: null }),
      'D1_LIVE',
      { deep: true }
    );

    const eodData: EndOfDayReport = {
      totalOmzet: 250000,
      totalDiscount: 0,
      totalSubtotal: 250000,
      paidCash: 150000,
      paidDeposit: 50000,
      paidCredit: 50000,
      transactions: [cachedTx, liveTx],
      shifts: [cachedShift, liveShift],
    };

    const syncMeta: RetailSyncMetadata = {
      periodKey: '2026-12-16__2026-12-16__all',
      isHistorical: false,
      source: 'cache',
      syncMode: 'delta',
      deltaCount: 1,
      syncedAt: '2026-12-16T07:35:00.000Z',
      lastSalesCreatedAt: '2026-12-16T08:00:00.000Z',
    };

    const expectedBadgeLabel = formatRetailSyncBadgeLabel(syncMeta);
    expect(expectedBadgeLabel).toMatch(/^Cache Periode • Sinkron \d{2}:\d{2}$/);

    // Tab 1 SSR render
    const tab1Html = renderToStaticMarkup(
      <LaporanRetail
        initialEodData={eodData}
        initialShifts={[cachedShift, liveShift]}
        initialSyncMeta={syncMeta}
        initialLoading={false}
        initialStartDate="2026-12-16"
        initialEndDate="2026-12-16"
      />
    );

    // Layer 1: Outer scope INDEXEDDB_CACHE (never D1_LIVE), static labels marked, thead th clean
    expect(tab1Html).toContain('<div data-origin="INDEXEDDB_CACHE">');
    expect(tab1Html).not.toContain('<div data-origin="D1_LIVE">');
    expect(tab1Html).not.toMatch(/<th[^>]*data-origin-value="true"/);
    expect(tab1Html).toContain('data-origin-static="true"');

    // Layer 2: Mixed INDEXEDDB_CACHE + D1_LIVE rows in Shift & Sales Log tables
    expect(tab1Html).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(tab1Html).toContain('<tr data-origin="D1_LIVE"');
    expect(tab1Html).toContain('SHF-CACHE-1');
    expect(tab1Html).toContain('SHF-LIVE-2');
    expect(tab1Html).toContain('POS-CACHE-01');
    expect(tab1Html).toContain('POS-LIVE-02');

    // Layer 3: VIRTUAL_COMPUTED KPI cards & tfoot TOTAL REKONSILIASI
    expect(tab1Html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(tab1Html).toContain('data-testid="kpi-total-omzet"');
    expect(tab1Html).toContain('data-testid="kpi-total-tx-count"');
    expect(tab1Html).toContain('data-testid="kpi-paid-cash"');
    expect(tab1Html).toContain('data-testid="kpi-paid-deposit"');
    expect(tab1Html).toContain('data-testid="kpi-paid-credit"');
    expect(tab1Html).toContain('TOTAL REKONSILIASI');

    // Controls, cache badge, search input, & pagination footer
    expect(tab1Html).toContain('data-testid="retail-cache-status"');
    expect(tab1Html).toContain(expectedBadgeLabel);
    expect(tab1Html).toContain('data-testid="sync-retail-button"');
    expect(tab1Html).toContain('Sinkronkan');
    expect(tab1Html).toContain('data-testid="force-full-sync-retail-button"');
    expect(tab1Html).toContain('Muat Ulang Penuh');
    expect(tab1Html).toContain('data-testid="retail-sales-search-input"');
    expect(tab1Html).toContain('Menampilkan 1-2 dari 2 transaksi');

    // Tab 2 (terlaris) SSR render
    const fastCached: FastMovingProduct = markDataOrigin(
      {
        rank: 1,
        sku: 'SKU-FAST-1',
        name: 'Kopi Susu',
        category: 'Minuman',
        qty: 20,
        omzet: 300000,
        hpp: 180000,
        labaKotor: 120000,
        margin: 40,
      },
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const fastLive: FastMovingProduct = markDataOrigin(
      {
        rank: 2,
        sku: 'SKU-FAST-2',
        name: 'Teh Botol',
        category: 'Minuman',
        qty: 10,
        omzet: 60000,
        hpp: 40000,
        labaKotor: 20000,
        margin: 33.3,
      },
      'D1_LIVE',
      { deep: true }
    );
    const tab2Html = renderToStaticMarkup(
      <LaporanRetail
        initialEodData={eodData}
        initialFastMoving={[fastCached, fastLive]}
        initialActiveTab="terlaris"
        initialLoading={false}
        initialStartDate="2026-12-16"
        initialEndDate="2026-12-16"
      />
    );
    expect(tab2Html).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(tab2Html).toContain('<tr data-origin="D1_LIVE"');
    expect(tab2Html).toContain('SKU-FAST-1');
    expect(tab2Html).toContain('SKU-FAST-2');
    expect(tab2Html).not.toMatch(/<th[^>]*data-origin-value="true"/);

    // Tab 3 (stok) SSR render
    const stockOutCached = markDataOrigin(
      {
        id: 'prod-out-1',
        sku: 'SKU-OUT-1',
        name: 'Gula Habis',
        stock: 0,
        buy_price: 14000,
        sell_price: 17000,
        unit: 'kg',
        status: 'habis',
        valuasiAset: 0,
      },
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const stockData: StockValuation = {
      totalValuasiAset: 500000,
      totalValuasiHpp: 500000,
      potensiPenjualan: 650000,
      labaBruto: 150000,
      kritisCount: 2,
      items: [stockOutCached],
    };
    const tab3Html = renderToStaticMarkup(
      <LaporanRetail
        initialEodData={eodData}
        initialStockData={stockData}
        initialActiveTab="stok"
        initialLoading={false}
        initialStartDate="2026-12-16"
        initialEndDate="2026-12-16"
      />
    );
    expect(tab3Html).toContain('data-testid="kpi-stock-valuasi"');
    expect(tab3Html).toContain('data-testid="kpi-stock-potensi"');
    expect(tab3Html).toContain('data-testid="kpi-stock-laba-bruto"');
    expect(tab3Html).toContain('data-testid="kpi-stock-kritis"');
    expect(tab3Html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(tab3Html).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(tab3Html).toContain('SKU-OUT-1');
  });

  it('lazy-loads Tab 1 mount (0 fast_moving, 0 stock_valuation, 0 section=shifts), handles Sinkronkan delta & Shift+click/Muat Ulang Penuh, filters in memory, switches to Tab 3 via cached products, and lazily resolves Excel export', async () => {
    const todayYmd = getTodayJakartaYmd();
    const idbFactory = makeMasterSyncIdb();
    vi.stubGlobal('indexedDB', idbFactory);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            versions: { products: 4 },
            updatedAt: { products: `${todayYmd}T05:00:00.000Z` },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const tx1 = makeTx({
      id: 'tx-1',
      sale_number: 'POS-ALPHA-001',
      transaction_date: todayYmd,
      created_at: `${todayYmd}T08:00:00.000Z`,
      completed_at: `${todayYmd}T08:00:00.000Z`,
      total_amount: 100000,
      paid_cash: 100000,
      paid_deposit: 0,
      paid_credit: 0,
      anggota: { id: 'm1', nrp: '111222', nama: 'Budi', satker: 'Logistik' },
    });
    const tx2Delta = makeTx({
      id: 'tx-2',
      sale_number: 'POS-BETA-002',
      transaction_date: todayYmd,
      created_at: `${todayYmd}T10:00:00.000Z`,
      completed_at: `${todayYmd}T10:00:00.000Z`,
      total_amount: 75000,
      paid_cash: 75000,
      paid_deposit: 0,
      paid_credit: 0,
      anggota: { id: 'm2', nrp: '333444', nama: 'Sari', satker: 'Keuangan' },
    });
    const shift1 = makeShift({
      id: 'shf-1',
      shift_number: 'SHF-01',
      opened_at: `${todayYmd}T07:00:00.000Z`,
      cash_sales: 100000,
    });
    const prod1 = makeProduct({ id: 'p-1', sku: 'SKU-OUT-99', name: 'Tepung Terigu', stock: 0, buy_price: 12000, sell_price: 15000 });
    const prod2 = makeProduct({ id: 'p-2', sku: 'SKU-OK-10', name: 'Beras 5kg', stock: 10, buy_price: 60000, sell_price: 70000 });
    let serverTransactions = [tx1];

    mockApiFetch.mockImplementation(async (url: string) => {
      if (url === '/api/products') {
        return {
          products: [prod1, prod2],
          sync_version: 4,
          server_max_updated_at: `${todayYmd}T05:00:00.000Z`,
        };
      }
      if (url.includes('section=eod') && url.includes('created_after=')) {
        serverTransactions = [tx1, tx2Delta];
        return {
          transactions: [tx2Delta],
          shifts: [{ ...shift1, cash_sales: 175000, transaction_count: 2 }],
          server_max_created_at: `${todayYmd}T10:00:00.000Z`,
          server_now: `${todayYmd}T10:00:05.000Z`,
        };
      }
      if (url.includes('section=eod')) {
        return {
          transactions: serverTransactions,
          shifts: [shift1],
          server_max_created_at: serverTransactions.length > 1 ? `${todayYmd}T10:00:00.000Z` : `${todayYmd}T08:00:00.000Z`,
          server_now: `${todayYmd}T10:00:05.000Z`,
        };
      }
      if (url.includes('section=fast_moving')) {
        return {
          fast_moving: [
            {
              rank: 1,
              sku: 'SKU-OK-10',
              name: 'Beras 5kg',
              category: 'Sembako',
              qty: 5,
              omzet: 350000,
              hpp: 300000,
              labaKotor: 50000,
              margin: 14.3,
            },
          ],
        };
      }
      throw new Error(`Unexpected apiFetch URL: ${url}`);
    });

    // Seed shared 'products' cache first (as if user already visited /admin/kasir or /admin/produk)
    await productService.loadSyncedProductsCatalog({ activeOnly: true });
    mockApiFetch.mockClear();

    const eodSpy = vi.spyOn(retailReportService, 'loadSyncedRetailEod');
    const fastSpy = vi.spyOn(retailReportService, 'loadSyncedFastMovingProducts');
    const stockSpy = vi.spyOn(retailReportService, 'getSyncedStockValuation');

    hookHarness.active = true;
    hookHarness.beginRender();
    LaporanRetail({});

    for (const eff of hookHarness.effects) {
      eff();
    }

    await vi.waitFor(() => {
      expect(eodSpy).toHaveBeenCalledTimes(1);
    });
    await eodSpy.mock.results[0]?.value;

    // 1. Mount on Tab 1 calls ONLY loadSyncedRetailEod (0 fast_moving, 0 stock_valuation, 0 section=shifts)
    expect(fastSpy).not.toHaveBeenCalled();
    expect(stockSpy).not.toHaveBeenCalled();
    expect(mockApiFetch.mock.calls.some((c) => String(c[0]).includes('section=shifts'))).toBe(false);
    expect(mockApiFetch.mock.calls.some((c) => String(c[0]).includes('section=fast_moving'))).toBe(false);
    expect(mockApiFetch.mock.calls.some((c) => String(c[0]).includes('section=stock_valuation'))).toBe(false);

    // 2. Re-render after mount and click Sinkronkan (normal click -> forceDeltaCheck: true)
    hookHarness.beginRender();
    const mountedTree = LaporanRetail({});
    const syncBtn = findElements(
      mountedTree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'sync-retail-button'
    )[0];
    expect(syncBtn).toBeDefined();

    syncBtn.props.onClick({ shiftKey: false } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(eodSpy).toHaveBeenCalledTimes(2);
    });
    await eodSpy.mock.results[1]?.value;
    expect(eodSpy).toHaveBeenNthCalledWith(
      2,
      todayYmd,
      todayYmd,
      expect.objectContaining({ forceDeltaCheck: true, forceFullRefresh: undefined })
    );
    expect(mockShowToast).toHaveBeenCalledWith(
      expect.stringContaining('Sinkronisasi POS berhasil:'),
      'success'
    );

    // 3. Click Muat Ulang Penuh (and verify Shift+click also forces full refresh)
    const fullBtn = findElements(
      mountedTree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'force-full-sync-retail-button'
    )[0];
    expect(fullBtn).toBeDefined();

    fullBtn.props.onClick();
    await vi.waitFor(() => {
      expect(eodSpy).toHaveBeenCalledTimes(3);
    });
    await eodSpy.mock.results[2]?.value;
    expect(eodSpy).toHaveBeenNthCalledWith(
      3,
      todayYmd,
      todayYmd,
      expect.objectContaining({ forceFullRefresh: true })
    );

    syncBtn.props.onClick({ shiftKey: true } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(eodSpy).toHaveBeenCalledTimes(4);
    });
    await eodSpy.mock.results[3]?.value;
    expect(eodSpy).toHaveBeenNthCalledWith(
      4,
      todayYmd,
      todayYmd,
      expect.objectContaining({ forceFullRefresh: true })
    );

    // 4. In-memory search filters Log Transaksi Penjualan with 0 API calls
    mockApiFetch.mockClear();
    hookHarness.beginRender();
    const afterDeltaTree = LaporanRetail({});
    const searchInput = findElements(
      afterDeltaTree,
      (el) => el.type === 'input' && el.props['data-testid'] === 'retail-sales-search-input'
    )[0];
    expect(searchInput).toBeDefined();

    searchInput.props.onChange({ target: { value: '333444' } });
    expect(mockApiFetch).not.toHaveBeenCalled();

    hookHarness.beginRender();
    const filteredTree = LaporanRetail({});
    hookHarness.active = false;
    const filteredHtml = renderToStaticMarkup(filteredTree);
    expect(filteredHtml).toContain('POS-BETA-002');
    expect(filteredHtml).not.toContain('POS-ALPHA-001');
    expect(filteredHtml).toContain('Menampilkan 1-1 dari 1 transaksi');

    // Clear search and test Tab 3 lazy load via cached 'products' (0 section=stock_valuation D1 calls!)
    hookHarness.active = true;
    hookHarness.beginRender();
    const resetTree = LaporanRetail({});
    const tabStokBtn = findElements(
      resetTree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'tab-stok'
    )[0];
    expect(tabStokBtn).toBeDefined();

    tabStokBtn.props.onClick();
    await vi.waitFor(() => {
      expect(stockSpy).toHaveBeenCalledTimes(1);
    });
    await stockSpy.mock.results[0]?.value;
    expect(mockApiFetch.mock.calls.some((c) => String(c[0]).includes('section=stock_valuation'))).toBe(false);
    expect(mockApiFetch).not.toHaveBeenCalled();

    // 5. Clicking Export Excel lazily loads Tab 2 (fast_moving) since Tab 2 wasn't opened yet
    const exportExcelBtn = findElements(
      resetTree,
      (el) => el.type === 'button' && String(el.props.children).includes('Export Excel') && !String(el.props.children).includes('(.xlsx)')
    )[0];
    expect(exportExcelBtn).toBeDefined();
    await exportExcelBtn.props.onClick();
    expect(fastSpy).toHaveBeenCalledTimes(1);
    expect(mockExportRetailToExcel).toHaveBeenCalledTimes(1);
  });
});
