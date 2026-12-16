import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  hookHarness,
  mockShowToast,
  mockApiFetch,
  mockGetKoperasiProfile,
  mockGetStoredLocalProfile,
  mockExportToExcel,
  mockExportToPDF,
  mockGeneratePurchaseInvoicePdf,
  mockUseOptionalAuth,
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
  mockGetStoredLocalProfile: vi.fn(),
  mockExportToExcel: vi.fn(),
  mockExportToPDF: vi.fn(),
  mockGeneratePurchaseInvoicePdf: vi.fn(),
  mockUseOptionalAuth: vi.fn(),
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

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => mockUseOptionalAuth(),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../../lib/apiClient')>('../../lib/apiClient');
  return {
    ...actual,
    apiFetch: mockApiFetch,
  };
});

vi.mock('../../services/settingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: mockGetKoperasiProfile,
    getStoredLocalProfile: mockGetStoredLocalProfile,
  };
});

vi.mock('../../lib/exportUtils', () => ({
  exportToExcel: mockExportToExcel,
  exportToPDF: mockExportToPDF,
}));

vi.mock('../../utils/purchaseInvoicePdf', () => ({
  generatePurchaseInvoicePdf: mockGeneratePurchaseInvoicePdf,
}));

import ManajemenPembelian, {
  applyProductPatchesInPlace,
  applyPurchaseCreateInPlace,
  applyPurchaseUpdateInPlace,
  computePurchaseKpis,
  filterAndSortPurchases,
  formatPurchaseSyncDeltaToast,
  paginatePurchases,
} from './ManajemenPembelian';
import type { Produk } from '../../services/koperasiService';
import * as productService from '../../services/productService';
import * as purchaseInvoiceService from '../../services/purchaseInvoiceService';
import type { FakturPembelian } from '../../services/purchaseInvoiceService';
import { getDataOrigin, markDataOrigin, peekDataOrigin } from '../../utils/dataOrigin';
import * as masterSyncCache from '../../utils/masterSyncCache';
import {
  clearAllMasterSyncCache,
  getCachedMasterIfFresh,
  MASTER_SYNC_STORE_NAME,
  VERSION_CHECK_COOLDOWN_MS,
} from '../../utils/masterSyncCache';
import { DEFAULT_KOPERASI_PROFILE } from '../../services/settingsService';

function makeProduct(overrides: Partial<Produk> = {}): Produk {
  return {
    id: 'prod-1',
    sku: 'SKU-001',
    name: 'Beras Premium 5kg',
    category_id: 'cat-1',
    category_name: 'Sembako',
    unit: 'sak',
    buy_price: 65000,
    sell_price: 72000,
    stock: 20,
    min_stock_alert: 5,
    is_active: true,
    updated_at: '2026-12-14T04:00:00.000Z',
    ...overrides,
  };
}

function makeFaktur(overrides: Partial<FakturPembelian> = {}): FakturPembelian {
  return {
    id: 'pur-1',
    noFaktur: 'PB2612-0001',
    tanggal: '2026-12-15',
    totalNilai: 650000,
    supplierName: 'PT Pangan Sejahtera',
    notes: 'Pengiriman pagi',
    createdAt: '2026-12-15T08:00:00.000Z',
    updated_at: '2026-12-15T08:00:00.000Z',
    items: [
      {
        id: 'pi-1',
        produkId: 'prod-1',
        qty: 10,
        hargaBeli: 65000,
        productSku: 'SKU-001',
        productName: 'Beras Premium 5kg',
        productUnit: 'sak',
        subtotal: 650000,
      },
    ],
    ...overrides,
  };
}

function makeVersionsResponse(versions: Record<string, number>): Response {
  const updatedAt: Record<string, string> = {};
  for (const key of Object.keys(versions)) {
    updatedAt[key] = '2026-12-15T08:00:00.000Z';
  }
  return new Response(JSON.stringify({ versions, updatedAt }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createMockIndexedDB() {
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
      contains: (name: string) => storeNames.has(name),
    },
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

  return { idbFactory, backingStore };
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
      if (predicate(el)) {
        results.push(el);
      }
      if (el.props?.children !== undefined) {
        visit(el.props.children);
      }
    }
  };
  visit(node);
  return results;
}

describe('ManajemenPembelian (/admin/pembelian) - Shared IndexedDB Delta Cache, Option B 3-Layer DataOrigin & In-Place Mutations', () => {
  let serverVersions: Record<string, number>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    hookHarness.reset();
    mockApiFetch.mockReset();
    mockGetKoperasiProfile.mockResolvedValue(DEFAULT_KOPERASI_PROFILE);
    mockGetStoredLocalProfile.mockReturnValue(DEFAULT_KOPERASI_PROFILE);
    mockUseOptionalAuth.mockReturnValue({
      user: {
        id: '11111111-1111-4111-8111-111111111111',
        full_name: 'Admin Koperasi',
        role: 'admin',
      },
    });
    await clearAllMasterSyncCache();

    serverVersions = { products: 5, purchases: 3 };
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
    hookHarness.reset();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('static source guard: uses shared delta caches without legacy getProduk/getFakturPembelian/getPurchaseAuditLogs or coarse D1_LIVE page wrapper', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const source = fsModule.readFileSync(
      new URL('./ManajemenPembelian.tsx', import.meta.url),
      'utf8'
    );

    expect(source).toContain('loadSyncedProductsCatalog');
    expect(source).toContain('loadSyncedPurchaseHistory');
    expect(source).toContain('catatRestockFakturWithDetails');
    expect(source).not.toContain('getProduk');
    expect(source).not.toContain('getFakturPembelian');
    expect(source).not.toContain('getPurchaseAuditLogs');
    expect(source).not.toContain('<DataOriginScope origin="D1_LIVE">');
    expect(source).not.toContain('/api/audit-logs');
    expect(source).not.toContain('/api/auth/me');
  });

  it('computes purchase KPIs, filters by search/date range, sorts newest first, paginates cleanly, and performs in-place mutations preserving WeakMap tags', () => {
    const prodA = makeProduct({ id: 'prod-a', sku: 'BRS-05', name: 'Beras Pandan Wangi' });
    const prodB = makeProduct({ id: 'prod-b', sku: 'MYK-02', name: 'Minyak Goreng 2L' });
    const prodC = makeProduct({ id: 'prod-c', sku: 'GUL-01', name: 'Gula Pasir Putih' });
    const products = [prodA, prodB, prodC];

    const f1 = markDataOrigin(
      makeFaktur({
        id: 'pur-1',
        noFaktur: 'PB2612-0001',
        tanggal: '2026-12-10',
        totalNilai: 300000,
        supplierName: 'CV Makmur',
        notes: 'Stok awal bulan',
        createdAt: '2026-12-10T08:00:00.000Z',
        items: [{ id: 'i1', produkId: 'prod-a', qty: 4, hargaBeli: 75000 }],
      }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const f2 = markDataOrigin(
      makeFaktur({
        id: 'pur-2',
        noFaktur: 'PB2612-0002',
        tanggal: '2026-12-15',
        totalNilai: 150000,
        supplierName: 'PT Sumber Jaya',
        notes: 'Restock urgent',
        createdAt: '2026-12-15T07:00:00.000Z',
        items: [
          { id: 'i2', produkId: 'prod-b', qty: 5, hargaBeli: 30000 },
        ],
      }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const f3 = markDataOrigin(
      makeFaktur({
        id: 'pur-3',
        noFaktur: 'PB2612-0003',
        tanggal: '2026-12-15',
        totalNilai: 240000,
        supplierName: 'UD Barokah',
        notes: 'Pengiriman siang',
        createdAt: '2026-12-15T11:30:00.000Z',
        items: [{ id: 'i3', produkId: 'prod-c', qty: 20, hargaBeli: 12000 }],
      }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );

    const all = [f1, f2, f3];

    // Search by invoice number, supplierName, notes, product name & SKU
    expect(
      filterAndSortPurchases(all, products, { searchQuery: 'pb2612-0002', startDate: '', endDate: '' }).map((f) => f.id)
    ).toEqual(['pur-2']);
    expect(
      filterAndSortPurchases(all, products, { searchQuery: 'cv makmur', startDate: '', endDate: '' }).map((f) => f.id)
    ).toEqual(['pur-1']);
    expect(
      filterAndSortPurchases(all, products, { searchQuery: 'urgent', startDate: '', endDate: '' }).map((f) => f.id)
    ).toEqual(['pur-2']);
    expect(
      filterAndSortPurchases(all, products, { searchQuery: 'pandan wangi', startDate: '', endDate: '' }).map((f) => f.id)
    ).toEqual(['pur-1']);
    expect(
      filterAndSortPurchases(all, products, { searchQuery: 'gul-01', startDate: '', endDate: '' }).map((f) => f.id)
    ).toEqual(['pur-3']);

    // Date range filter + newest-first ordering (tanggal DESC, createdAt DESC)
    const dateFiltered = filterAndSortPurchases(all, products, {
      searchQuery: '',
      startDate: '2026-12-14',
      endDate: '2026-12-15',
    });
    expect(dateFiltered.map((f) => f.id)).toEqual(['pur-3', 'pur-2']);

    // KPI calculation across all vs filtered
    expect(computePurchaseKpis(all, dateFiltered)).toEqual({
      totalInvoicesCount: 3,
      totalPurchaseValue: 690000,
      filteredInvoicesCount: 2,
      filteredPurchaseValue: 390000,
      totalItemsQty: 29,
    });

    // Pagination & safePage clamping
    const page2 = paginatePurchases([f3, f2, f1], 2, 2);
    expect(page2.totalFaktur).toBe(3);
    expect(page2.totalPages).toBe(2);
    expect(page2.safePage).toBe(2);
    expect(page2.paginatedFakturList.map((f) => f.id)).toEqual(['pur-1']);

    const clamped = paginatePurchases([f3, f2, f1], 99, 2);
    expect(clamped.safePage).toBe(2);
    expect(clamped.paginatedFakturList.map((f) => f.id)).toEqual(['pur-1']);

    // In-place create prepends D1_LIVE and preserves existing INDEXEDDB_CACHE tags
    const f4 = makeFaktur({
      id: 'pur-4',
      noFaktur: 'PB2612-0004',
      tanggal: '2026-12-16',
      totalNilai: 100000,
    });
    const afterCreate = applyPurchaseCreateInPlace(all, f4);
    expect(afterCreate.map((f) => f.id)).toEqual(['pur-4', 'pur-1', 'pur-2', 'pur-3']);
    expect(getDataOrigin(afterCreate[0])).toBe('D1_LIVE');
    expect(getDataOrigin(afterCreate[1])).toBe('INDEXEDDB_CACHE');

    // In-place update replaces target with D1_LIVE without re-tagging untouched rows
    const f2Updated = makeFaktur({
      ...f2,
      totalNilai: 180000,
      updated_at: '2026-12-16T09:00:00.000Z',
    });
    const afterUpdate = applyPurchaseUpdateInPlace(afterCreate, f2Updated);
    expect(afterUpdate.find((f) => f.id === 'pur-2')?.totalNilai).toBe(180000);
    expect(getDataOrigin(afterUpdate.find((f) => f.id === 'pur-2'))).toBe('D1_LIVE');
    expect(getDataOrigin(afterUpdate.find((f) => f.id === 'pur-1'))).toBe('INDEXEDDB_CACHE');

    // In-place product patches merge stock & buy_price with D1_LIVE while preserving untouched products
    const cachedProducts = products.map((p) => markDataOrigin(p, 'INDEXEDDB_CACHE', { deep: true }));
    const patchedProducts = applyProductPatchesInPlace(cachedProducts, [
      { id: 'prod-b', stock: 35, buy_price: 31500, updated_at: '2026-12-16T09:00:00.000Z' },
    ]);
    expect(patchedProducts.find((p) => p.id === 'prod-b')?.stock).toBe(35);
    expect(patchedProducts.find((p) => p.id === 'prod-b')?.buy_price).toBe(31500);
    expect(getDataOrigin(patchedProducts.find((p) => p.id === 'prod-b'))).toBe('D1_LIVE');
    expect(getDataOrigin(patchedProducts.find((p) => p.id === 'prod-a'))).toBe('INDEXEDDB_CACHE');

    // Toast formatting helper
    expect(
      formatPurchaseSyncDeltaToast({
        data: all,
        version: 3,
        source: 'network',
        syncedAt: '2026-12-16T00:00:00.000Z',
        syncMode: 'delta',
        deltaCount: 2,
      })
    ).toEqual({ message: '2 faktur pembelian diperbarui', type: 'success' });
    expect(
      formatPurchaseSyncDeltaToast({
        data: all,
        version: 3,
        source: 'cache',
        syncedAt: '2026-12-16T00:00:00.000Z',
        syncMode: 'delta',
        deltaCount: 0,
      })
    ).toEqual({ message: 'Data pembelian sudah terbaru', type: 'info' });
  });

  it('renders Option B 3-layer DataOrigin coloring across list view, KPI strip, create form, sync badge, and controls', () => {
    const prod1 = makeProduct({ id: 'prod-1', name: 'Beras Premium 5kg', buy_price: 65000 });
    const cachedFaktur = markDataOrigin(
      makeFaktur({ id: 'pur-cache', noFaktur: 'PB2612-0001', tanggal: '2026-12-14', totalNilai: 650000 }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const liveFaktur = markDataOrigin(
      makeFaktur({ id: 'pur-live', noFaktur: 'PB2612-0002', tanggal: '2026-12-15', totalNilai: 325000 }),
      'D1_LIVE',
      { deep: true }
    );

    const listHtml = renderToStaticMarkup(
      <ManajemenPembelian
        initialFakturList={[cachedFaktur, liveFaktur]}
        initialProducts={[prod1]}
        initialSyncMeta={{
          version: 4,
          source: 'cache',
          syncedAt: '2026-12-15T10:00:00.000Z',
          lastSyncedAt: '2026-12-15T10:00:00.000Z',
          syncMode: 'cache',
          deltaCount: 0,
        }}
        initialLoading={false}
      />
    );

    // Layer 1: outer wrapper uses INDEXEDDB_CACHE (never D1_LIVE), static labels carry data-origin-static, thead th has no data-origin-value
    expect(listHtml).toContain('<div data-origin="INDEXEDDB_CACHE">');
    expect(listHtml).not.toContain('<div data-origin="D1_LIVE">');
    expect(listHtml).toContain('<thead>');
    expect(listHtml).not.toMatch(/<th[^>]*data-origin-value="true"/);
    expect(listHtml).toContain('data-origin-static="true"');

    // Layer 2: per-row DataOriginScope (Black cached vs Green live/delta)
    expect(listHtml).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(listHtml).toContain('<tr data-origin="D1_LIVE"');
    expect(listHtml).toContain('PB2612-0001');
    expect(listHtml).toContain('PB2612-0002');

    // Layer 3: VIRTUAL_COMPUTED on all 4 KPI cards & filtered total summary
    expect(listHtml).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(listHtml).toContain('data-testid="kpi-total-invoices"');
    expect(listHtml).toContain('data-testid="kpi-total-purchase-value"');
    expect(listHtml).toContain('data-testid="kpi-filtered-purchase-value"');
    expect(listHtml).toContain('data-testid="kpi-total-items-qty"');
    expect(listHtml).toContain('data-testid="filtered-total-value"');

    // Sync badge, Sinkronkan, Muat Ulang Penuh & search/date filter inputs
    expect(listHtml).toContain('data-testid="purchases-sync-badge"');
    expect(listHtml).toContain('Cache Lokal (v4)');
    expect(listHtml).toContain('data-testid="sync-purchases-button"');
    expect(listHtml).toContain('Sinkronkan');
    expect(listHtml).toContain('data-testid="force-full-sync-purchases-button"');
    expect(listHtml).toContain('Muat Ulang Penuh');
    expect(listHtml).toContain('data-testid="purchase-search-input"');
    expect(listHtml).toContain('data-testid="purchase-start-date-input"');
    expect(listHtml).toContain('data-testid="purchase-end-date-input"');

    // Network badge variant
    const networkHtml = renderToStaticMarkup(
      <ManajemenPembelian
        initialFakturList={[liveFaktur]}
        initialProducts={[prod1]}
        initialSyncMeta={{
          version: 9,
          source: 'network',
          syncedAt: '2026-12-15T12:00:00.000Z',
          syncMode: 'delta',
          deltaCount: 1,
        }}
        initialLoading={false}
      />
    );
    expect(networkHtml).toContain('Tersinkron (v9)');

    // Create form Option B rendering
    const formHtml = renderToStaticMarkup(
      <ManajemenPembelian
        initialFakturList={[cachedFaktur]}
        initialProducts={[prod1]}
        initialLoading={false}
        initialIsFormOpen={true}
        initialCartItems={[{ id: 'temp-1', produkId: 'prod-1', qty: 3, hargaBeli: 65000 }]}
      />
    );
    expect(formHtml).toContain('<div data-origin="INDEXEDDB_CACHE">');
    expect(formHtml).not.toContain('<div data-origin="D1_LIVE">');
    expect(formHtml).not.toMatch(/<th[^>]*data-origin-value="true"/);
    expect(formHtml).toContain('data-testid="cart-total-value"');
    expect(formHtml).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(formHtml).toContain('195.000');
  });

  it('mounts via shared delta caches with single getServerSyncVersions call, handles Sinkronkan delta & Shift+click full refresh, and exports filtered rows with 0 D1 calls', async () => {
    const versionSpy = vi.spyOn(masterSyncCache, 'getServerSyncVersions');
    const purchLoadSpy = vi.spyOn(purchaseInvoiceService, 'loadSyncedPurchaseHistory');
    const prodLoadSpy = vi.spyOn(productService, 'loadSyncedProductsCatalog');

    const prod1 = makeProduct({ id: 'prod-1', sku: 'SKU-1', name: 'Beras 5kg' });
    const f1 = makeFaktur({
      id: 'pur-1',
      noFaktur: 'PB2612-0001',
      tanggal: '2026-12-14',
      totalNilai: 130000,
      updated_at: '2026-12-14T08:00:00.000Z',
      items: [{ id: 'pi-1', produkId: 'prod-1', qty: 2, hargaBeli: 65000 }],
    });
    const deltaF2 = makeFaktur({
      id: 'pur-2',
      noFaktur: 'PB2612-0002',
      tanggal: '2026-12-15',
      totalNilai: 260000,
      updated_at: '2026-12-15T10:00:00.000Z',
      items: [{ id: 'pi-2', produkId: 'prod-1', qty: 4, hargaBeli: 65000 }],
    });

    mockApiFetch.mockImplementation(async (url: string) => {
      if (url === '/api/products/stock-movements?mode=purchases') {
        return {
          purchases: [
            {
              id: f1.id,
              invoice_number: f1.noFaktur,
              purchase_date: f1.tanggal,
              total_amount: f1.totalNilai,
              updated_at: f1.updated_at,
              items: [{ id: 'pi-1', product_id: 'prod-1', qty: 2, buy_price: 65000 }],
            },
          ],
          sync_version: 3,
          server_max_updated_at: '2026-12-14T08:00:00.000Z',
        };
      }
      if (url === '/api/products') {
        return {
          products: [prod1],
          sync_version: 5,
          server_max_updated_at: '2026-12-14T04:00:00.000Z',
        };
      }
      if (url.startsWith('/api/products/stock-movements?mode=purchases&updated_after=')) {
        return {
          items: [
            {
              id: deltaF2.id,
              invoice_number: deltaF2.noFaktur,
              purchase_date: deltaF2.tanggal,
              total_amount: deltaF2.totalNilai,
              updated_at: deltaF2.updated_at,
              items: [{ id: 'pi-2', product_id: 'prod-1', qty: 4, buy_price: 65000 }],
            },
          ],
          delta: true,
          sync_version: 3,
          server_max_updated_at: '2026-12-15T10:00:00.000Z',
        };
      }
      if (url.startsWith('/api/products?updated_after=')) {
        return {
          items: [],
          delta: true,
          sync_version: 5,
          server_max_updated_at: '2026-12-14T04:00:00.000Z',
        };
      }
      throw new Error(`Unexpected apiFetch URL: ${url}`);
    });

    hookHarness.active = true;
    hookHarness.beginRender();
    ManajemenPembelian({});

    for (const eff of hookHarness.effects) {
      eff();
    }

    await vi.waitFor(() => {
      expect(purchLoadSpy).toHaveBeenCalledTimes(1);
      expect(prodLoadSpy).toHaveBeenCalledTimes(1);
    });
    await purchLoadSpy.mock.results[0]?.value;
    await prodLoadSpy.mock.results[0]?.value;

    // Single batched version check on mount, and 0 /api/auth/me calls
    expect(versionSpy).toHaveBeenCalledTimes(1);
    expect(versionSpy).toHaveBeenCalledWith(['purchases', 'products']);
    expect(mockApiFetch.mock.calls.some((c) => String(c[0]).includes('/api/auth/me'))).toBe(false);

    // Re-render to inspect controls
    hookHarness.beginRender();
    const loadedTree = ManajemenPembelian({});
    const syncBtn = findElements(
      loadedTree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'sync-purchases-button'
    )[0];
    expect(syncBtn).toBeDefined();

    // Normal click -> forceDeltaCheck: true
    syncBtn.props.onClick({ shiftKey: false } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(purchLoadSpy).toHaveBeenCalledTimes(2);
    });
    await purchLoadSpy.mock.results[1]?.value;
    await prodLoadSpy.mock.results[1]?.value;
    expect(purchLoadSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        forceDeltaCheck: true,
        forceFullRefresh: undefined,
      })
    );
    expect(mockShowToast).toHaveBeenCalledWith('1 faktur pembelian diperbarui', 'success');

    // Shift+click -> forceFullRefresh: true
    mockApiFetch.mockImplementationOnce(async () => ({
      purchases: [
        {
          id: f1.id,
          invoice_number: f1.noFaktur,
          purchase_date: f1.tanggal,
          total_amount: f1.totalNilai,
          updated_at: f1.updated_at,
          items: [{ id: 'pi-1', product_id: 'prod-1', qty: 2, buy_price: 65000 }],
        },
        {
          id: deltaF2.id,
          invoice_number: deltaF2.noFaktur,
          purchase_date: deltaF2.tanggal,
          total_amount: deltaF2.totalNilai,
          updated_at: deltaF2.updated_at,
          items: [{ id: 'pi-2', product_id: 'prod-1', qty: 4, buy_price: 65000 }],
        },
      ],
      sync_version: 3,
      server_max_updated_at: '2026-12-15T10:00:00.000Z',
    }));
    mockApiFetch.mockImplementationOnce(async () => ({
      products: [prod1],
      sync_version: 5,
      server_max_updated_at: '2026-12-14T04:00:00.000Z',
    }));

    syncBtn.props.onClick({ shiftKey: true } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(purchLoadSpy).toHaveBeenCalledTimes(3);
    });
    await purchLoadSpy.mock.results[2]?.value;
    await prodLoadSpy.mock.results[2]?.value;
    expect(purchLoadSpy).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        forceFullRefresh: true,
      })
    );
    expect(mockShowToast).toHaveBeenCalledWith(
      'Riwayat pembelian dimuat ulang penuh (2 faktur).',
      'success'
    );

    // Filter + in-memory Export Excel / PDF -> 0 D1 calls
    mockApiFetch.mockClear();
    hookHarness.reset();
    hookHarness.active = true;
    hookHarness.beginRender();
    const filteredTree = ManajemenPembelian({
      initialFakturList: [f1, deltaF2],
      initialProducts: [prod1],
      initialLoading: false,
      initialSearchQuery: 'PB2612-0002',
    });
    const excelBtn = findElements(
      filteredTree,
      (el) => el.type === 'button' && String(el.props.children).includes('Export Excel')
    )[0];
    const pdfBtn = findElements(
      filteredTree,
      (el) => el.type === 'button' && String(el.props.children).includes('Export PDF')
    )[0];
    excelBtn?.props.onClick?.();
    pdfBtn?.props.onClick?.();
    expect(mockExportToExcel).toHaveBeenCalledTimes(1);
    expect(mockExportToExcel).toHaveBeenCalledWith(
      [{ Tanggal: '2026-12-15', 'No. Faktur': 'PB2612-0002', 'Jml Item (Macam)': 1, 'Total Nilai': 260000 }],
      'Laporan_Pembelian'
    );
    expect(mockExportToPDF).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('performs 0 GET ?mode=purchases on invoice checks and patches both purchases & products IndexedDB caches on restock save so /admin/produk & /admin/kasir see updated stock/buy_price with 0 D1 reads', async () => {
    let nowMs = 1_700_100_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const { idbFactory, backingStore } = createMockIndexedDB();
    vi.stubGlobal('indexedDB', idbFactory);

    const anchorProducts = '2026-12-14T04:00:00.000Z';
    const anchorPurchases = '2026-12-14T08:00:00.000Z';

    const prod1 = makeProduct({
      id: 'prod-1',
      sku: 'SKU-1',
      name: 'Beras 5kg',
      buy_price: 60000,
      stock: 10,
      updated_at: anchorProducts,
    });
    const f1 = makeFaktur({
      id: 'pur-1',
      noFaktur: 'PB2612-0001',
      tanggal: '2026-12-14',
      totalNilai: 600000,
      updated_at: anchorPurchases,
    });

    // 1. Seed shared 'products' & 'purchases' caches
    mockApiFetch
      .mockResolvedValueOnce({
        products: [prod1],
        sync_version: 5,
        server_max_updated_at: anchorProducts,
      })
      .mockResolvedValueOnce({
        purchases: [
          {
            id: f1.id,
            invoice_number: f1.noFaktur,
            purchase_date: f1.tanggal,
            total_amount: f1.totalNilai,
            updated_at: anchorPurchases,
            items: [{ id: 'pi-1', product_id: 'prod-1', qty: 10, buy_price: 60000 }],
          },
        ],
        sync_version: 3,
        server_max_updated_at: anchorPurchases,
      });

    await productService.loadSyncedProductsCatalog();
    await purchaseInvoiceService.loadSyncedPurchaseHistory();

    // 2. Navigate within cooldown to /admin/pembelian -> 0 network calls, cached rows tagged INDEXEDDB_CACHE
    nowMs += 2_000;
    mockApiFetch.mockClear();
    fetchSpy.mockClear();

    hookHarness.active = true;
    hookHarness.beginRender();
    ManajemenPembelian({});
    for (const eff of hookHarness.effects) {
      eff();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. Re-render after cooldown cache load, open form, generate invoice number & check uniqueness -> 0 GET ?mode=purchases calls
    hookHarness.beginRender();
    const cachedTree = ManajemenPembelian({});
    const inputFakturBtn = findElements(
      cachedTree,
      (el) => el.type === 'button' && String(el.props.children).includes('Input Faktur')
    )[0];
    expect(inputFakturBtn).toBeDefined();
    inputFakturBtn.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mockApiFetch).not.toHaveBeenCalled();

    // Verify direct calls with local fakturList also make 0 network requests
    await expect(
      purchaseInvoiceService.generateNextPurchaseInvoiceNumber('2026-12-15', [f1])
    ).resolves.toBe('PB2612-0002');
    await expect(
      purchaseInvoiceService.isPurchaseInvoiceNumberExists('PB2612-0001', [f1])
    ).resolves.toBe(true);
    expect(mockApiFetch).not.toHaveBeenCalled();

    // 4. Save restock via catatRestockFakturWithDetails -> patches BOTH 'purchases' and 'products' IndexedDB without full fetch
    mockApiFetch.mockResolvedValueOnce({
      success: true,
      purchase_id: 'pur-2',
      invoice_number: 'PB2612-0002',
      total_cost: 680000,
      updated_products: [
        {
          id: 'prod-1',
          sku: 'SKU-1',
          name: 'Beras 5kg',
          unit: 'sak',
          buy_price: 68000,
          sell_price: 72000,
          stock: 20,
          min_stock_alert: 5,
          is_active: 1,
          updated_at: '2026-12-16T09:00:00.000Z',
        },
      ],
      purchase: {
        id: 'pur-2',
        invoice_number: 'PB2612-0002',
        purchase_date: '2026-12-16',
        total_amount: 680000,
        payment_status: 'paid',
        created_at: '2026-12-16T09:00:00.000Z',
        updated_at: '2026-12-16T09:00:00.000Z',
        items: [
          {
            id: 'pi-2',
            product_id: 'prod-1',
            product_sku: 'SKU-1',
            product_name: 'Beras 5kg',
            product_unit: 'sak',
            qty: 10,
            buy_price: 68000,
            subtotal: 680000,
          },
        ],
      },
    });

    const saved = await purchaseInvoiceService.catatRestockFakturWithDetails({
      noFaktur: 'PB2612-0002',
      tanggal: '2026-12-16',
      items: [{ produkId: 'prod-1', qty: 10, hargaBeli: 68000 }],
    });

    // Apply in-place state helpers just as handleSubmitFaktur does
    const nextFakturState = applyPurchaseCreateInPlace([f1], saved.faktur);
    const nextProductsState = applyProductPatchesInPlace([prod1], saved.updatedProducts);
    expect(nextFakturState.map((f) => f.id)).toEqual(['pur-2', 'pur-1']);
    expect(getDataOrigin(nextFakturState[0])).toBe('D1_LIVE');
    expect(nextProductsState[0].stock).toBe(20);
    expect(nextProductsState[0].buy_price).toBe(68000);

    // Check IndexedDB stores preserved lastSyncedAt & updated rows
    const purchCache = backingStore.get('purchases') as { lastSyncedAt: string; data: FakturPembelian[] };
    const prodCache = backingStore.get('products') as { lastSyncedAt: string; data: Produk[] };
    expect(purchCache.lastSyncedAt).toBe(anchorPurchases);
    expect(prodCache.lastSyncedAt).toBe(anchorProducts);

    // 5. Simulate /admin/produk or /admin/kasir loading shared catalog within cooldown -> 0 D1 reads & sees updated stock/buy_price!
    nowMs += 1_000;
    expect(nowMs).toBeLessThan(1_700_100_000_000 + VERSION_CHECK_COOLDOWN_MS);
    mockApiFetch.mockClear();
    fetchSpy.mockClear();

    const posCatalog = await productService.getSyncedPosCatalog();
    expect(posCatalog.source).toBe('cache');
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(posCatalog.data[0].stock).toBe(20);
    expect(posCatalog.data[0].buy_price).toBe(68000);

    const cachedPurchases = await getCachedMasterIfFresh<FakturPembelian[]>('purchases', 3);
    expect(cachedPurchases?.data.map((f) => f.id)).toEqual(['pur-2', 'pur-1']);
    expect(peekDataOrigin(cachedPurchases?.data[0])).toBe('INDEXEDDB_CACHE');

    // 6. Opening Detail Modal & Edit Modal on a row triggers 0 /api/audit-logs D1 calls and renders VIRTUAL_COMPUTED totals
    hookHarness.reset();
    hookHarness.active = true;
    hookHarness.beginRender();
    const modalBaseTree = ManajemenPembelian({
      initialFakturList: nextFakturState,
      initialProducts: nextProductsState,
      initialLoading: false,
    });
    const detailBtn = findElements(
      modalBaseTree,
      (el) => el.type === 'button' && String(el.props.title).includes('Detail, Checklist Barang')
    )[0];
    detailBtn?.props.onClick?.();
    expect(mockApiFetch).not.toHaveBeenCalled();

    hookHarness.beginRender();
    const detailOpenTree = ManajemenPembelian({
      initialFakturList: nextFakturState,
      initialProducts: nextProductsState,
      initialLoading: false,
    });
    const detailHtml = renderToStaticMarkup(detailOpenTree);
    expect(detailHtml).toContain('data-testid="detail-total-value"');
    expect(detailHtml).toContain('data-origin="VIRTUAL_COMPUTED"');

    const editBtn = findElements(
      modalBaseTree,
      (el) => el.type === 'button' && el.props.title === 'Edit Faktur'
    )[0];
    editBtn?.props.onClick?.();
    hookHarness.beginRender();
    const editOpenTree = ManajemenPembelian({
      initialFakturList: nextFakturState,
      initialProducts: nextProductsState,
      initialLoading: false,
    });
    const editHtml = renderToStaticMarkup(editOpenTree);
    expect(editHtml).toContain('data-testid="edit-cart-total-value"');
    expect(editHtml).toContain('data-origin="VIRTUAL_COMPUTED"');
  });
});
