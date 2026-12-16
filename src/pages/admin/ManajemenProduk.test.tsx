import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  hookHarness,
  mockShowToast,
  mockShowConfirm,
  mockApiFetch,
  mockGetProductCategories,
  mockGetRiwayatStok,
  mockExportToExcel,
  mockExportToPDF,
  mockSetSearchParams,
} = vi.hoisted(() => ({
  hookHarness: {
    active: false,
    index: 0,
    states: [] as any[],
    effects: [] as Array<() => void | (() => void)>,
    searchParams: new URLSearchParams(),
    beginRender() {
      this.index = 0;
      this.effects = [];
    },
    reset() {
      this.active = false;
      this.index = 0;
      this.states = [];
      this.effects = [];
      this.searchParams = new URLSearchParams();
    },
  },
  mockShowToast: vi.fn(),
  mockShowConfirm: vi.fn().mockResolvedValue(true),
  mockApiFetch: vi.fn(),
  mockGetProductCategories: vi.fn(),
  mockGetRiwayatStok: vi.fn(),
  mockExportToExcel: vi.fn(),
  mockExportToPDF: vi.fn(),
  mockSetSearchParams: vi.fn(),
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

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [hookHarness.searchParams, mockSetSearchParams],
}));

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: mockShowConfirm,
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

vi.mock('../../services/koperasiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/koperasiService')>();
  return {
    ...actual,
    getProductCategories: mockGetProductCategories,
    getRiwayatStok: mockGetRiwayatStok,
  };
});

vi.mock('../../lib/exportUtils', () => ({
  exportToExcel: mockExportToExcel,
  exportToPDF: mockExportToPDF,
}));

vi.mock('../../services/productExcelService', () => ({
  exportProductTemplate: vi.fn(),
  parseProductUpload: vi.fn(),
  batchUpsertProducts: vi.fn(),
}));

vi.mock('../../utils/markedExcelAnalysisExporter', () => ({
  exportMarkedImportAnalysisExcel: vi.fn(),
}));

import ManajemenProduk, {
  applyProductCreateInPlace,
  applyProductDeleteInPlace,
  applyProductUpdateInPlace,
  applyStockMovementInPlace,
  buildStockMovementPayload,
  computeProductKpis,
  filterAndSortProducts,
  formatSyncDeltaToast,
  paginateProducts,
} from './ManajemenProduk';
import type { ProductCategory, Produk } from '../../services/koperasiService';
import * as productService from '../../services/productService';
import { getDataOrigin, markDataOrigin } from '../../utils/dataOrigin';
import {
  clearAllMasterSyncCache,
  getCachedMasterIfFresh,
  VERSION_CHECK_COOLDOWN_MS,
} from '../../utils/masterSyncCache';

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
    updated_at: '2026-12-12T04:00:00.000Z',
    ...overrides,
  };
}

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

describe('ManajemenProduk (/admin/produk) - Shared IndexedDB Delta Cache, Per-Row DataOrigin & In-Place Mutations', () => {
  let serverVersions: Record<string, number>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    hookHarness.reset();
    mockApiFetch.mockReset();
    mockGetProductCategories.mockResolvedValue([
      { id: 'cat-1', name: 'Minuman' },
      { id: 'cat-2', name: 'Makanan' },
    ] satisfies ProductCategory[]);
    mockGetRiwayatStok.mockResolvedValue([]);
    await clearAllMasterSyncCache();

    serverVersions = { products: 5 };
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

  it('has zero fetchProductsPage or fetchAllProductsPaged imports/calls in ManajemenProduk.tsx', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const source = fsModule.readFileSync(
      new URL('./ManajemenProduk.tsx', import.meta.url),
      'utf8'
    );
    expect(source).not.toContain('fetchProductsPage');
    expect(source).not.toContain('fetchAllProductsPaged');
    expect(source).toContain('loadSyncedProductsCatalog');
  });

  it('computes KPI summaries, client-side search/category/stock-status/missing-buy-price filtering, sorting, and pagination in memory', () => {
    const p1 = makeProduct({
      id: 'p-1',
      sku: 'BRG-01',
      name: 'Teh Botol',
      category_id: 'cat-1',
      category_name: 'Minuman',
      buy_price: 3000,
      sell_price: 5000,
      stock: 20,
      min_stock_alert: 5,
      is_active: true,
    });
    const p2 = makeProduct({
      id: 'p-2',
      sku: 'BRG-02',
      name: 'Roti Tawar',
      category_id: 'cat-2',
      category_name: 'Makanan',
      buy_price: 0,
      sell_price: 12000,
      stock: 3,
      min_stock_alert: 5,
      is_active: true,
    });
    const p3 = makeProduct({
      id: 'p-3',
      sku: 'BRG-03',
      name: 'Air Mineral',
      category_id: 'cat-1',
      category_name: 'Minuman',
      buy_price: 2000,
      sell_price: 3500,
      stock: 0,
      min_stock_alert: 10,
      is_active: true,
    });
    const p4 = makeProduct({
      id: 'p-4',
      sku: 'BRG-04',
      name: 'Snack Nonaktif',
      category_id: 'cat-2',
      category_name: 'Makanan',
      buy_price: 0,
      sell_price: 4000,
      stock: 10,
      min_stock_alert: 2,
      is_active: false,
    });

    const catalog = [p1, p2, p3, p4];
    expect(computeProductKpis(catalog)).toEqual({
      totalCatalogCount: 4,
      lowStockCount: 2, // p2 (3 <= 5) & p3 (0 <= 10)
      outOfStockCount: 1, // p3 (0 <= 0)
      missingBuyPriceCount: 1, // p2 (is_active && buy_price <= 0)
    });

    // Search matches SKU, name, and category_name case-insensitively
    expect(
      filterAndSortProducts(catalog, {
        searchQuery: 'minuman',
        categoryId: '',
        stockStatus: 'all',
        missingBuyPriceOnly: false,
        sortField: '',
        sortDirection: 'asc',
      }).map((p) => p.id)
    ).toEqual(['p-1', 'p-3']);

    // Category + low stock filter
    expect(
      filterAndSortProducts(catalog, {
        searchQuery: '',
        categoryId: 'cat-2',
        stockStatus: 'low',
        missingBuyPriceOnly: false,
        sortField: '',
        sortDirection: 'asc',
      }).map((p) => p.id)
    ).toEqual(['p-2']);

    // Out-of-stock filter
    expect(
      filterAndSortProducts(catalog, {
        searchQuery: '',
        categoryId: '',
        stockStatus: 'out',
        missingBuyPriceOnly: false,
        sortField: '',
        sortDirection: 'asc',
      }).map((p) => p.id)
    ).toEqual(['p-3']);

    // Missing buy price filter (active only)
    expect(
      filterAndSortProducts(catalog, {
        searchQuery: '',
        categoryId: '',
        stockStatus: 'all',
        missingBuyPriceOnly: true,
        sortField: '',
        sortDirection: 'asc',
      }).map((p) => p.id)
    ).toEqual(['p-2']);

    // Sorting by sell_price desc & sku desc
    expect(
      filterAndSortProducts(catalog, {
        searchQuery: '',
        categoryId: '',
        stockStatus: 'all',
        missingBuyPriceOnly: false,
        sortField: 'sell_price',
        sortDirection: 'desc',
      }).map((p) => p.id)
    ).toEqual(['p-2', 'p-1', 'p-4', 'p-3']);

    expect(
      filterAndSortProducts(catalog, {
        searchQuery: '',
        categoryId: '',
        stockStatus: 'all',
        missingBuyPriceOnly: false,
        sortField: 'sku',
        sortDirection: 'desc',
      }).map((p) => p.id)
    ).toEqual(['p-4', 'p-3', 'p-2', 'p-1']);

    // Pagination & safePage clamping
    const page2 = paginateProducts(catalog, 2, 2);
    expect(page2.totalProducts).toBe(4);
    expect(page2.totalPages).toBe(2);
    expect(page2.safePage).toBe(2);
    expect(page2.paginatedProducts.map((p) => p.id)).toEqual(['p-3', 'p-4']);

    const clamped = paginateProducts(catalog, 99, 2);
    expect(clamped.safePage).toBe(2);
    expect(clamped.paginatedProducts.map((p) => p.id)).toEqual(['p-3', 'p-4']);
  });

  it('renders per-row DataOriginScope (Black INDEXEDDB_CACHE vs Green D1_LIVE), Purple VIRTUAL_COMPUTED KPIs, neutral thead, cache badge, and Stock Adjust modal', () => {
    const cachedRow = markDataOrigin(
      makeProduct({ id: 'p-cache', sku: 'SKU-CACHE', name: 'Beras Cached', stock: 12, buy_price: 50000 }),
      'INDEXEDDB_CACHE',
      { deep: true }
    );
    const liveRow = markDataOrigin(
      makeProduct({ id: 'p-live', sku: 'SKU-LIVE', name: 'Minyak Delta', stock: 2, min_stock_alert: 5, buy_price: 0 }),
      'D1_LIVE',
      { deep: true }
    );

    const html = renderToStaticMarkup(
      <ManajemenProduk
        initialProducts={[cachedRow, liveRow]}
        initialCategories={[{ id: 'cat-1', name: 'Minuman' }]}
        initialSyncMeta={{
          version: 7,
          source: 'cache',
          syncedAt: '2026-12-12T04:00:00.000Z',
          lastSyncedAt: '2026-12-12T04:00:00.000Z',
          syncMode: 'cache',
          deltaCount: 0,
        }}
        initialLoading={false}
        initialAdjustProduct={liveRow}
      />
    );

    // Outer scope uses INDEXEDDB_CACHE and keeps static thead headers neutral (no data-origin-value on th)
    expect(html).toContain('<div data-origin="INDEXEDDB_CACHE">');
    expect(html).toContain('<thead>');
    expect(html).not.toMatch(/<th[^>]*data-origin-value="true"/);

    // Per-row DataOriginScope: cached row -> Black (INDEXEDDB_CACHE), delta/mutated row -> Green (D1_LIVE)
    expect(html).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(html).toContain('<tr data-origin="D1_LIVE"');
    expect(html).toContain('Beras Cached');
    expect(html).toContain('Minyak Delta');

    // KPI summaries render VIRTUAL_COMPUTED (Dark Purple)
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(html).toContain('data-testid="kpi-total-catalog"');
    expect(html).toContain('data-testid="kpi-low-stock"');
    expect(html).toContain('data-testid="kpi-out-of-stock"');
    expect(html).toContain('data-testid="kpi-missing-buy-price"');

    // Cache indicator badge & Sinkronkan controls
    expect(html).toContain('Cache Lokal (v7)');
    expect(html).toContain('data-testid="sync-products-button"');
    expect(html).toContain('Sinkronkan');
    expect(html).toContain('Muat Ulang Penuh');

    // Stock status filter pills & category select
    expect(html).toContain('data-testid="category-filter-select"');
    expect(html).toContain('data-testid="stock-status-pill-all"');
    expect(html).toContain('data-testid="stock-status-pill-low"');
    expect(html).toContain('data-testid="stock-status-pill-out"');

    // Stock Adjust modal renders cleanly with 3 modes
    expect(html).toContain('Penyesuaian Stok Produk');
    expect(html).toContain('data-testid="adjust-mode-adjustment"');
    expect(html).toContain('data-testid="adjust-mode-opname"');
    expect(html).toContain('data-testid="adjust-mode-restock"');

    // Network badge variant
    const networkHtml = renderToStaticMarkup(
      <ManajemenProduk
        initialProducts={[liveRow]}
        initialSyncMeta={{
          version: 8,
          source: 'network',
          syncedAt: '2026-12-12T05:00:00.000Z',
          syncMode: 'delta',
          deltaCount: 1,
        }}
        initialLoading={false}
      />
    );
    expect(networkHtml).toContain('Tersinkron (v8)');
  });

  it('loads via loadSyncedProductsCatalog on mount, triggers delta check on Sinkronkan click, and full refresh on Shift+click without fetchProductsPage', async () => {
    const loadSpy = vi.spyOn(productService, 'loadSyncedProductsCatalog');
    const initialP1 = makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Kopi Susu', stock: 10 });
    const deltaP2 = makeProduct({
      id: 'p-2',
      sku: 'SKU-2',
      name: 'Teh Hijau Delta',
      stock: 5,
      updated_at: '2026-12-12T05:00:00.000Z',
    });

    mockApiFetch
      // 1. Mount full fetch
      .mockResolvedValueOnce({
        products: [initialP1],
        sync_version: 5,
        server_max_updated_at: '2026-12-12T04:00:00.000Z',
      })
      // 2. Normal click delta fetch (?updated_after=...)
      .mockResolvedValueOnce({
        items: [deltaP2],
        delta: true,
        sync_version: 5,
        server_max_updated_at: '2026-12-12T05:00:00.000Z',
      })
      // 3. Shift+click full refresh
      .mockResolvedValueOnce({
        products: [initialP1, deltaP2],
        sync_version: 5,
        server_max_updated_at: '2026-12-12T05:00:00.000Z',
      });

    hookHarness.active = true;
    hookHarness.beginRender();
    const initialTree = ManajemenProduk({});

    // Execute mount effects (including loadCatalog)
    for (const eff of hookHarness.effects) {
      eff();
    }
    await vi.waitFor(() => {
      expect(loadSpy).toHaveBeenCalledTimes(1);
    });
    await loadSpy.mock.results[0]?.value;
    expect(loadSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        forceDeltaCheck: undefined,
        forceFullRefresh: undefined,
      })
    );

    // Re-render to pick up loaded products & syncMeta
    hookHarness.beginRender();
    const loadedTree = ManajemenProduk({});
    const syncBtn = findElements(
      loadedTree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'sync-products-button'
    )[0];
    expect(syncBtn).toBeDefined();
    expect(initialTree).toBeDefined();

    // Normal click -> forceDeltaCheck: true
    syncBtn.props.onClick({ shiftKey: false } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(loadSpy).toHaveBeenCalledTimes(2);
    });
    await loadSpy.mock.results[1]?.value;
    expect(loadSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        forceDeltaCheck: true,
        forceFullRefresh: undefined,
      })
    );
    expect(mockShowToast).toHaveBeenCalledWith('1 produk diperbarui', 'success');

    // Shift+click -> forceFullRefresh: true
    syncBtn.props.onClick({ shiftKey: true } as React.MouseEvent<HTMLButtonElement>);
    await vi.waitFor(() => {
      expect(loadSpy).toHaveBeenCalledTimes(3);
    });
    await loadSpy.mock.results[2]?.value;
    expect(loadSpy).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        forceFullRefresh: true,
      })
    );
    expect(mockShowToast).toHaveBeenCalledWith(
      'Katalog dimuat ulang penuh (2 produk).',
      'success'
    );

    // Ensure formatSyncDeltaToast handles 0-delta properly
    expect(
      formatSyncDeltaToast({
        data: [initialP1],
        version: 5,
        source: 'cache',
        syncedAt: '2026-12-12T05:00:00.000Z',
        syncMode: 'delta',
        deltaCount: 0,
      })
    ).toEqual({ message: 'Data produk sudah terbaru', type: 'info' });
  });

  it('updates catalog state & IndexedDB in place for Create, Edit, Stock Adjust (adjustment/opname/restock), and Delete without full GET /api/products re-fetch', async () => {
    let nowMs = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const p1 = makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Kopi Tubruk', stock: 10, buy_price: 3000 });
    const p2 = makeProduct({ id: 'p-2', sku: 'SKU-2', name: 'Gula Merah', stock: 8, buy_price: 4000 });

    // 1. Seed initial shared 'products' cache
    mockApiFetch.mockResolvedValueOnce({
      products: [p1, p2],
      sync_version: 5,
      server_max_updated_at: '2026-12-12T04:00:00.000Z',
    });
    const seedRes = await productService.loadSyncedProductsCatalog();
    expect(seedRes.data).toHaveLength(2);

    // Simulate navigating within cooldown so rows are tagged INDEXEDDB_CACHE
    nowMs += 1_000;
    const cachedLoad = await productService.loadSyncedProductsCatalog();
    expect(cachedLoad.source).toBe('cache');
    let stateProducts = cachedLoad.data;
    expect(getDataOrigin(stateProducts[0])).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(stateProducts[1])).toBe('INDEXEDDB_CACHE');

    // 2. Create in-place -> 0 GET /api/products calls
    const createdServer = makeProduct({
      id: 'p-3',
      sku: 'SKU-3',
      name: 'Susu Kental',
      stock: 12,
      updated_at: '2026-12-12T05:00:00.000Z',
    });
    mockApiFetch.mockResolvedValueOnce({ product: createdServer, sync_version: 6 });
    const createRes = await productService.createProduct({
      sku: 'SKU-3',
      name: 'Susu Kental',
      category_id: 'cat-1',
      unit: 'pcs',
      buy_price: 5000,
      sell_price: 7500,
      stock: 12,
      min_stock_alert: 3,
      is_active: true,
    });
    stateProducts = applyProductCreateInPlace(stateProducts, createRes.product);
    expect(stateProducts.map((p) => p.id)).toEqual(['p-3', 'p-1', 'p-2']);
    expect(getDataOrigin(stateProducts[0])).toBe('D1_LIVE');
    expect(getDataOrigin(stateProducts[1])).toBe('INDEXEDDB_CACHE');
    expect(getDataOrigin(stateProducts[2])).toBe('INDEXEDDB_CACHE');

    // 3. Edit in-place -> updates only p-1
    const editedServer = makeProduct({
      id: 'p-1',
      sku: 'SKU-1',
      name: 'Kopi Tubruk Spesial',
      stock: 10,
      sell_price: 8000,
      updated_at: '2026-12-12T05:05:00.000Z',
    });
    mockApiFetch.mockResolvedValueOnce({ product: editedServer, sync_version: 6 });
    const editRes = await productService.updateProduct('p-1', {
      name: 'Kopi Tubruk Spesial',
      sell_price: 8000,
    });
    stateProducts = applyProductUpdateInPlace(stateProducts, editRes.product);
    expect(stateProducts.find((p) => p.id === 'p-1')?.name).toBe('Kopi Tubruk Spesial');
    expect(getDataOrigin(stateProducts.find((p) => p.id === 'p-1'))).toBe('D1_LIVE');
    expect(getDataOrigin(stateProducts.find((p) => p.id === 'p-2'))).toBe('INDEXEDDB_CACHE');

    // 4. Stock Adjust (adjustment, opname, restock) in-place -> updates only target row
    const adjPayload = buildStockMovementPayload({
      productId: 'p-2',
      mode: 'adjustment',
      qtyDelta: 4,
      actualStock: 0,
      restockQty: 1,
      restockUnitCost: 0,
      notes: 'Koreksi rak',
    });
    expect(adjPayload).toEqual({
      movement_type: 'adjustment',
      product_id: 'p-2',
      qty_delta: 4,
      notes: 'Koreksi rak',
    });
    mockApiFetch.mockResolvedValueOnce({
      success: true,
      previous_stock: 8,
      new_stock: 12,
      product: makeProduct({ ...p2, stock: 12, updated_at: '2026-12-12T05:10:00.000Z' }),
      sync_version: 6,
    });
    const adjRes = await productService.createStockMovement(adjPayload);
    stateProducts = applyStockMovementInPlace(stateProducts, 'p-2', adjRes);
    expect(stateProducts.find((p) => p.id === 'p-2')?.stock).toBe(12);
    expect(getDataOrigin(stateProducts.find((p) => p.id === 'p-2'))).toBe('D1_LIVE');

    const opnamePayload = buildStockMovementPayload({
      productId: 'p-2',
      mode: 'opname',
      qtyDelta: 0,
      actualStock: 9,
      restockQty: 1,
      restockUnitCost: 0,
      notes: 'Opname fisik',
    });
    expect(opnamePayload).toEqual({
      movement_type: 'opname',
      product_id: 'p-2',
      actual_stock: 9,
      notes: 'Opname fisik',
    });
    mockApiFetch.mockResolvedValueOnce({
      success: true,
      previous_stock: 12,
      new_stock: 9,
      product: makeProduct({ ...p2, stock: 9, updated_at: '2026-12-12T05:11:00.000Z' }),
      sync_version: 6,
    });
    const opnameRes = await productService.createStockMovement(opnamePayload);
    stateProducts = applyStockMovementInPlace(stateProducts, 'p-2', opnameRes);
    expect(stateProducts.find((p) => p.id === 'p-2')?.stock).toBe(9);

    const restockPayload = buildStockMovementPayload({
      productId: 'p-2',
      mode: 'restock',
      qtyDelta: 0,
      actualStock: 0,
      restockQty: 5,
      restockUnitCost: 4200,
      supplierInvoiceNumber: 'INV-01',
      notes: 'Restock cepat',
    });
    expect(restockPayload).toEqual({
      movement_type: 'restock',
      product_id: 'p-2',
      qty: 5,
      unit_cost: 4200,
      supplier_invoice_number: 'INV-01',
      notes: 'Restock cepat',
    });
    mockApiFetch.mockResolvedValueOnce({
      success: true,
      products: [makeProduct({ ...p2, stock: 14, buy_price: 4200, updated_at: '2026-12-12T05:12:00.000Z' })],
      sync_version: 6,
    });
    const restockRes = await productService.createStockMovement(restockPayload);
    stateProducts = applyStockMovementInPlace(stateProducts, 'p-2', restockRes);
    expect(stateProducts.find((p) => p.id === 'p-2')?.stock).toBe(14);
    expect(stateProducts.find((p) => p.id === 'p-2')?.buy_price).toBe(4200);

    // 5. Delete (hard delete) in-place & soft-deactivate in-place
    mockApiFetch.mockResolvedValueOnce({ success: true, id: 'p-3', deleted: true, sync_version: 6 });
    const delRes = await productService.deleteProduct('p-3');
    stateProducts = applyProductDeleteInPlace(stateProducts, 'p-3', delRes);
    expect(stateProducts.map((p) => p.id)).toEqual(['p-1', 'p-2']);

    // Soft-deactivate preserves row in state with is_active=false and D1_LIVE tag
    mockApiFetch.mockResolvedValueOnce({
      success: true,
      id: 'p-2',
      deactivated: true,
      product: makeProduct({ ...p2, stock: 14, is_active: false }),
      sync_version: 6,
    });
    const softDelRes = await productService.deleteProduct('p-2', { soft: true });
    const softState = applyProductDeleteInPlace(stateProducts, 'p-2', softDelRes);
    expect(softState.find((p) => p.id === 'p-2')?.is_active).toBe(false);
    expect(getDataOrigin(softState.find((p) => p.id === 'p-2'))).toBe('D1_LIVE');

    // Verify IndexedDB cache matches all in-place updates & NO extra GET /api/products calls occurred
    serverVersions.products = 6;
    const cachedAfterMutations = await getCachedMasterIfFresh<Produk[]>('products', 6);
    expect(cachedAfterMutations?.data.map((p) => ({ id: p.id, stock: p.stock }))).toEqual([
      { id: 'p-1', stock: 10 },
      { id: 'p-2', stock: 14 },
    ]);

    const getCatalogCalls = mockApiFetch.mock.calls.filter(
      (call) => String(call[0]).startsWith('/api/products') && (!call[1]?.method || call[1].method === 'GET')
    );
    expect(getCatalogCalls).toHaveLength(1); // Only initial seed GET /api/products!

    // Advance past cooldown & verify exports run from in-memory products with 0 D1 calls
    nowMs += VERSION_CHECK_COOLDOWN_MS + 1_000;
    hookHarness.active = true;
    hookHarness.beginRender();
    const exportTree = ManajemenProduk({ initialProducts: stateProducts, initialLoading: false });
    const excelBtn = findElements(
      exportTree,
      (el) => el.type === 'button' && String(el.props.children).includes('Excel')
    )[0];
    const pdfBtn = findElements(
      exportTree,
      (el) => el.type === 'button' && String(el.props.children).includes('PDF')
    )[0];
    excelBtn?.props.onClick?.();
    pdfBtn?.props.onClick?.();
    expect(mockExportToExcel).toHaveBeenCalledTimes(1);
    expect(mockExportToPDF).toHaveBeenCalledTimes(1);
    expect(
      mockApiFetch.mock.calls.filter(
        (call) => String(call[0]).startsWith('/api/products') && (!call[1]?.method || call[1].method === 'GET')
      )
    ).toHaveLength(1);
  });
});
