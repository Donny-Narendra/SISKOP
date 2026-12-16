import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockNavigate,
  mockShowToast,
  mockApiFetch,
  mockGetSyncedActiveMembers,
  mockGetMemberFinancials,
} = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockShowToast: vi.fn(),
  mockApiFetch: vi.fn(),
  mockGetSyncedActiveMembers: vi.fn(),
  mockGetMemberFinancials: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/admin/kasir', search: '', state: null }),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: mockShowToast,
    showConfirm: vi.fn(),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: { id: 'admin-pos-01', role: 'admin', full_name: 'Admin Kasir' },
    loading: false,
  }),
}));

vi.mock('../../lib/apiClient', () => ({
  apiFetch: mockApiFetch,
}));

vi.mock('../../services/koperasiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/koperasiService')>();
  return {
    ...actual,
    getSyncedActiveMembers: mockGetSyncedActiveMembers,
  };
});

vi.mock('../../services/posCreditService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/posCreditService')>();
  mockGetMemberFinancials.mockImplementation(actual.getMemberFinancials);
  return {
    ...actual,
    getMemberFinancials: mockGetMemberFinancials,
  };
});

vi.mock('../../services/posSettingsService', () => ({
  getPosSettings: vi.fn().mockResolvedValue({ member_discount_percentage: 5 }),
}));

vi.mock('../../services/cashierShiftService', () => ({
  getActiveShift: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../services/posParkedService', () => ({
  holdTransaction: vi.fn(),
  getParkedSales: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../services/settingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../../services/posPrinterService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/posPrinterService')>();
  return {
    ...actual,
    loadPrinterConfig: vi.fn(() => actual.DEFAULT_POS_PRINTER_CONFIG),
    getBluetoothConnectionStatus: vi.fn(() => ({
      connected: false,
      deviceName: null,
    })),
    subscribeBluetoothStatus: vi.fn(() => () => {}),
  };
});

import POSPage, {
  POS_CATALOG_AUTO_SYNC_INTERVAL_MS,
  applyCatalogPriceUpdate,
  applyCatalogStockDeduction,
  applyQuickAddProductToCatalog,
  executePosCatalogSync,
  executePosCheckoutWithRefresh,
  fetchSyncedActivePosMembers,
  fetchSyncedPosCatalogData,
  loadPosInitialMasterSync,
  registerPosCatalogAutoSync,
  type CartItem,
} from './index';
import { submitQuickAddProduct } from '../../components/pos/QuickAddProductModal';
import { getMemberFinancials } from '../../services/posCreditService';
import { loadSyncedProductsCatalog } from '../../services/productService';
import type { Produk } from '../../services/koperasiService';
import { getDataOrigin } from '../../utils/dataOrigin';
import {
  LEGACY_POS_CATALOG_CACHE_KEY,
  clearAllMasterSyncCache,
  getCachedMasterIfFresh,
  patchCachedMasterData,
  patchCachedProductRows,
  patchCachedProductStocks,
} from '../../utils/masterSyncCache';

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
    sku: '8991000001',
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

describe('POSPage (/admin/kasir) - Synced Active Members, Products Cache & Live Financials', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mockApiFetch.mockReset();
    mockApiFetch.mockResolvedValue({});
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fetchSyncedActivePosMembers delegates to getSyncedActiveMembers without direct /api/members?status=aktif call', async () => {
    const sampleMembers = [
      {
        id: 'mem-001',
        nomor_referensi: 'REF-001',
        nrp: '85020954',
        nama: 'HARIYANTO',
        satker: 'PITU',
        status: 'aktif',
        membership_status: 'ACTIVE' as const,
      },
    ];
    mockGetSyncedActiveMembers.mockResolvedValue(sampleMembers);

    const initialResult = await fetchSyncedActivePosMembers();
    expect(initialResult).toEqual(sampleMembers);
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(1, {
      forceRefresh: undefined,
    });

    const refreshedResult = await fetchSyncedActivePosMembers({ forceRefresh: true });
    expect(refreshedResult).toEqual(sampleMembers);
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(2, {
      forceRefresh: true,
    });

    expect(mockApiFetch).not.toHaveBeenCalledWith(
      '/api/members?status=aktif',
      expect.anything()
    );
    expect(mockApiFetch).not.toHaveBeenCalled();
  });

  it('renders Identitas Anggota Koperasi section, Segarkan daftar anggota button, and accessible Refresh Katalog button in POSPage', () => {
    const html = renderToStaticMarkup(<POSPage />);

    expect(html).toContain('Identitas Anggota Koperasi');
    expect(html).toContain('title="Segarkan daftar anggota"');
    expect(html).toContain('aria-label="Segarkan daftar anggota"');
    expect(html).toContain('lucide-refresh-cw');
    expect(html).toContain('aria-label="Refresh Katalog"');
    expect(html).toContain('Refresh Katalog');
  });

  it('keeps getMemberFinancials uncached and live from D1 for a selected member including Mesin 3 Bon Toko fields', async () => {
    mockApiFetch.mockResolvedValueOnce({
      belanjaBalance: 250000,
      remainingCreditLimit: 1100000,
      thpSafetyThreshold: 1500000,
      bonBerjalan: 150000,
      bonDueDate: '2026-07-01',
      isBonOverdue: false,
      activeFlexibleCredit: {
        id: 'fc-bon-1',
        member_id: 'mem-001',
        credit_type: 'BON_TOKO',
        remaining_balance: 150000,
        due_date: '2026-07-01',
        status: 'ACTIVE',
      },
    });

    const financials = await getMemberFinancials('mem-001');

    expect(mockGetMemberFinancials).toHaveBeenCalledWith('mem-001');
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/store-credit?mode=member-financials&member_id=mem-001',
      { method: 'GET' }
    );
    expect(financials).toMatchObject({
      belanjaBalance: 250000,
      remainingCreditLimit: 1100000,
      thpSafetyThreshold: 1500000,
      bonBerjalan: 150000,
      bonDueDate: '2026-07-01',
      isBonOverdue: false,
    });
    expect(financials.activeFlexibleCredit?.id).toBe('fc-bon-1');
    expect(financials.activeFlexibleCredit?.credit_type).toBe('BON_TOKO');
  });

  it('combines anggota and products into 1 getServerSyncVersions call on mount without writing legacy localStorage', async () => {
    const serverVersions = { anggota: 4, products: 9 };
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/sync/versions')) {
        return makeVersionsResponse(serverVersions);
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const setItemSpy = vi.fn();
    const removeItemSpy = vi.fn();
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: setItemSpy,
      removeItem: removeItemSpy,
    });

    const sampleMembers = [
      {
        id: 'mem-001',
        nomor_referensi: 'REF-001',
        nrp: '85020954',
        nama: 'HARIYANTO',
        satker: 'PITU',
        status: 'aktif',
        membership_status: 'ACTIVE' as const,
      },
    ];
    mockGetSyncedActiveMembers.mockResolvedValue(sampleMembers);

    const activeProduct = makeProduct({ id: 'p-1', sku: 'SKU-1', stock: 10, is_active: true });
    const zeroStockProduct = makeProduct({ id: 'p-0', sku: 'SKU-0', stock: 0, is_active: true });
    const inactiveProduct = makeProduct({ id: 'p-off', sku: 'SKU-OFF', stock: 5, is_active: false });
    mockApiFetch.mockResolvedValueOnce({
      products: [activeProduct, zeroStockProduct, inactiveProduct],
    });

    const { prefetchedVersions } = await loadPosInitialMasterSync();

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const versionUrl = decodeURIComponent(String(fetchSpy.mock.calls[0][0]));
    expect(versionUrl).toBe('/api/sync/versions?tables=anggota,products');

    expect(prefetchedVersions?.versions).toEqual(serverVersions);
    expect(mockGetSyncedActiveMembers).toHaveBeenCalledTimes(1);
    expect(mockGetSyncedActiveMembers).toHaveBeenCalledWith({
      forceRefresh: undefined,
      prefetchedVersions,
    });

    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith('/api/products', { method: 'GET' });

    const cachedCatalog = await fetchSyncedPosCatalogData();
    expect(cachedCatalog.source).toBe('cache');
    expect(cachedCatalog.version).toBe(9);
    expect(cachedCatalog.data).toEqual([activeProduct]);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    expect(setItemSpy).not.toHaveBeenCalledWith(LEGACY_POS_CATALOG_CACHE_KEY, expect.anything());
    expect(removeItemSpy).toHaveBeenCalledWith(LEGACY_POS_CATALOG_CACHE_KEY);
  });

  it('forwards sync_version from QuickAddProductModal POST /api/products to patchCachedMasterData with 0 extra GET /api/products', async () => {
    const serverVersions = { products: 9 };
    const fetchSpy = vi.fn(async () => makeVersionsResponse(serverVersions));
    vi.stubGlobal('fetch', fetchSpy);

    const existingProduct = makeProduct({ id: 'p-1', sku: 'SKU-1', name: 'Kopi Susu', stock: 8 });
    mockApiFetch.mockResolvedValueOnce({ products: [existingProduct] });

    const initial = await fetchSyncedPosCatalogData();
    expect(initial.source).toBe('network');
    expect(initial.version).toBe(9);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);

    const createdProduct = makeProduct({
      id: 'p-quick',
      sku: '8998888123456',
      name: 'Teh Hijau',
      sell_price: 7500,
      buy_price: 5000,
      stock: 5,
    });
    mockApiFetch.mockResolvedValueOnce({
      product: createdProduct,
      sync_version: 10,
    });

    let reactProducts: Produk[] = initial.data;
    let patchPromise: Promise<unknown> | null = null;

    await submitQuickAddProduct({
      sku: '8998888123456',
      name: 'Teh Hijau',
      sellPrice: 7500,
      buyPrice: 5000,
      stock: 5,
      unit: 'pcs',
      qtyToCart: 2,
      onCreated: (newProduct, qtyToCart, syncVersion) => {
        expect(qtyToCart).toBe(2);
        expect(syncVersion).toBe(10);
        reactProducts = applyQuickAddProductToCatalog(reactProducts, newProduct, {
          activeInStockOnly: true,
        });
        patchPromise = patchCachedMasterData<Produk[]>(
          'products',
          (cached) => applyQuickAddProductToCatalog(cached, newProduct),
          syncVersion
        );
      },
    });

    await patchPromise;

    expect(mockApiFetch).toHaveBeenCalledTimes(2);
    expect(mockApiFetch).toHaveBeenLastCalledWith('/api/products', {
      method: 'POST',
      body: JSON.stringify({
        sku: '8998888123456',
        name: 'Teh Hijau',
        sell_price: 7500,
        buy_price: 5000,
        stock: 5,
        unit: 'pcs',
        min_stock_alert: 0,
        is_active: true,
      }),
    });

    expect(reactProducts.map((p) => p.id)).toEqual(['p-quick', 'p-1']);

    serverVersions.products = 10;
    const afterQuickAdd = await fetchSyncedPosCatalogData({
      prefetchedVersions: { versions: { products: 10 }, updatedAt: {} },
    });
    expect(afterQuickAdd.source).toBe('cache');
    expect(afterQuickAdd.version).toBe(10);
    expect(afterQuickAdd.data.map((p) => p.id)).toEqual(['p-quick', 'p-1']);
    expect(mockApiFetch).toHaveBeenCalledTimes(2);
  });

  it('patches stock deduction and inline price edits into IndexedDB cache without dropping zero-stock rows or triggering GET /api/products', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => makeVersionsResponse({ products: 5 })));

    const p1 = makeProduct({ id: 'p-1', sku: 'SKU-1', stock: 10, sell_price: 6000 });
    const p2 = makeProduct({ id: 'p-2', sku: 'SKU-2', stock: 2, sell_price: 12000 });
    const pInactive = makeProduct({ id: 'p-off', sku: 'SKU-OFF', stock: 4, is_active: false });
    mockApiFetch.mockResolvedValueOnce({ products: [p1, p2, pInactive] });

    const loaded = await fetchSyncedPosCatalogData();
    expect(loaded.data.map((p) => p.id)).toEqual(['p-1', 'p-2']);

    const deductItems = [
      { product_id: 'p-1', qty: 3 },
      { id: 'p-2', qty: 2 },
    ];
    const nextReactProducts = applyCatalogStockDeduction(loaded.data, deductItems, {
      activeInStockOnly: true,
    });
    expect(nextReactProducts).toHaveLength(1);
    expect(nextReactProducts[0].stock).toBe(7);

    await patchCachedMasterData<Produk[]>('products', (cached) =>
      applyCatalogStockDeduction(cached, deductItems)
    );

    const fullCachedAfterStock = await getCachedMasterIfFresh<Produk[]>('products', 5);
    expect(fullCachedAfterStock?.data.find((p) => p.id === 'p-1')?.stock).toBe(7);
    expect(fullCachedAfterStock?.data.find((p) => p.id === 'p-2')?.stock).toBe(0);
    expect(fullCachedAfterStock?.data.find((p) => p.id === 'p-off')?.is_active).toBe(false);

    const priceUpdatedReact = applyCatalogPriceUpdate(nextReactProducts, 'p-1', 7200, 'SKU-1');
    expect(priceUpdatedReact[0].sell_price).toBe(7200);

    await patchCachedMasterData<Produk[]>('products', (cached) =>
      applyCatalogPriceUpdate(cached, 'p-1', 7200, 'SKU-1')
    );

    const catalogAfterPatches = await fetchSyncedPosCatalogData({
      prefetchedVersions: { versions: { products: 5 }, updatedAt: {} },
    });
    expect(catalogAfterPatches.source).toBe('cache');
    expect(catalogAfterPatches.data).toHaveLength(1);
    expect(catalogAfterPatches.data[0].sell_price).toBe(7200);
    expect(catalogAfterPatches.data[0].stock).toBe(7);
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
  });

  it('runs non-destructive background auto-sync with network-only toast, re-entrancy guard, and tab-focus/interval listeners', async () => {
    const serverVersions = { products: 5 };
    const fetchSpy = vi.fn(async () => makeVersionsResponse(serverVersions));
    vi.stubGlobal('fetch', fetchSpy);

    const pInitial = makeProduct({ id: 'p-1', name: 'Kopi Susu', sell_price: 6000 });
    const pUpdated = makeProduct({ id: 'p-1', name: 'Kopi Susu', sell_price: 6500 });
    mockApiFetch
      .mockResolvedValueOnce({ products: [pInitial] })
      .mockResolvedValueOnce({ products: [pUpdated] })
      .mockResolvedValueOnce({ products: [pUpdated] });

    const activeCart: CartItem[] = [
      {
        id: 'p-1',
        product_id: 'p-1',
        barcode: pInitial.sku,
        name: pInitial.name,
        unit: pInitial.unit,
        price: 6000,
        stock: 15,
        qty: 2,
      },
    ];
    let productsState: Produk[] = [];
    const toastCalls: Array<{ message: string; type: string }> = [];
    const isSyncingRef = { current: false };

    await executePosCatalogSync({
      isSyncingRef,
      onProducts: (next) => {
        productsState = next;
      },
      onToast: (message, type) => toastCalls.push({ message, type }),
    });
    expect(toastCalls).toEqual([]);
    expect(productsState).toHaveLength(1);

    await executePosCatalogSync({
      options: { background: true },
      isSyncingRef,
      onProducts: (next) => {
        productsState = next;
      },
      onToast: (message, type) => toastCalls.push({ message, type }),
    });
    expect(toastCalls).toEqual([]);
    expect(activeCart).toHaveLength(1);

    // Simulate overlapping background sync while another sync is active
    isSyncingRef.current = true;
    const skipped = await executePosCatalogSync({
      options: { background: true },
      isSyncingRef,
      onProducts: (next) => {
        productsState = next;
      },
      onToast: (message, type) => toastCalls.push({ message, type }),
    });
    expect(skipped).toBeNull();
    isSyncingRef.current = false;

    // Advance past 15s cooldown and bump server version -> background sync detects network update
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 20_000));
    serverVersions.products = 6;

    await executePosCatalogSync({
      options: { background: true },
      isSyncingRef,
      onProducts: (next) => {
        productsState = next;
      },
      onToast: (message, type) => toastCalls.push({ message, type }),
    });

    expect(productsState[0].sell_price).toBe(6500);
    expect(activeCart[0].qty).toBe(2);
    expect(activeCart[0].price).toBe(6000);
    expect(toastCalls).toEqual([
      {
        message: 'Katalog produk diperbarui otomatis (v6)',
        type: 'info',
      },
    ]);

    // Manual Refresh Katalog triggers forceRefresh + success toast
    await executePosCatalogSync({
      options: { forceRefresh: true, showFeedback: true },
      isSyncingRef,
      onProducts: (next) => {
        productsState = next;
      },
      onToast: (message, type) => toastCalls.push({ message, type }),
    });
    expect(toastCalls[1]).toEqual({
      message: 'Katalog disinkronkan (1 produk aktif).',
      type: 'success',
    });

    // Verify registerPosCatalogAutoSync visibility, focus, 120s interval & cleanup
    const docListeners = new Map<string, EventListener>();
    const winListeners = new Map<string, EventListener>();
    const fakeDoc = {
      visibilityState: 'hidden' as DocumentVisibilityState,
      addEventListener: vi.fn((ev: string, fn: EventListenerOrEventListenerObject) => {
        docListeners.set(ev, fn as EventListener);
      }),
      removeEventListener: vi.fn((ev: string) => {
        docListeners.delete(ev);
      }),
    };
    const fakeWin = {
      addEventListener: vi.fn((ev: string, fn: EventListenerOrEventListenerObject) => {
        winListeners.set(ev, fn as EventListener);
      }),
      removeEventListener: vi.fn((ev: string) => {
        winListeners.delete(ev);
      }),
      setInterval: vi.fn((fn: TimerHandler, ms?: number) =>
        globalThis.setInterval(fn, ms)
      ) as unknown as Window['setInterval'],
      clearInterval: vi.fn((id?: number) =>
        globalThis.clearInterval(id)
      ) as unknown as Window['clearInterval'],
    };

    const syncTriggerSpy = vi.fn();
    const cleanup = registerPosCatalogAutoSync(syncTriggerSpy, {
      doc: fakeDoc,
      win: fakeWin,
    });

    docListeners.get('visibilitychange')?.({} as Event);
    winListeners.get('focus')?.({} as Event);
    vi.advanceTimersByTime(POS_CATALOG_AUTO_SYNC_INTERVAL_MS);
    expect(syncTriggerSpy).not.toHaveBeenCalled();

    fakeDoc.visibilityState = 'visible';
    docListeners.get('visibilitychange')?.({} as Event);
    winListeners.get('focus')?.({} as Event);
    vi.advanceTimersByTime(POS_CATALOG_AUTO_SYNC_INTERVAL_MS);
    expect(syncTriggerSpy).toHaveBeenCalledTimes(3);

    cleanup();
    expect(fakeDoc.removeEventListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(fakeWin.removeEventListener).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(fakeWin.clearInterval).toHaveBeenCalledTimes(1);
  });

  it('refreshes realtime BELANJA balance after checkout and surfaces 409 insufficient-balance errors cleanly without clearing cart', async () => {
    const cartItems: CartItem[] = [
      {
        id: 'p-1',
        product_id: 'p-1',
        barcode: 'SKU-1',
        name: 'Beras 5kg',
        unit: 'sak',
        price: 75000,
        stock: 10,
        qty: 1,
      },
    ];

    const refreshedFinancials: Array<{ belanjaBalance: number; remainingCreditLimit: number; thpSafetyThreshold: number }> = [];
    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    const syncStock = vi.fn();

    // 1. Success checkout refreshes realtime memberFinancials & syncs stock
    await executePosCheckoutWithRefresh({
      checkoutPayload: {
        memberId: 'mem-001',
        cashierId: 'cashier-1',
        shiftId: 'shift-1',
        cart: cartItems,
        subtotal: 75000,
        discount: 0,
        totalAmount: 75000,
        paidCash: 0,
        paidDeposit: 75000,
        paidCredit: 0,
        paymentScheme: 'split',
      },
      selectedMemberId: 'mem-001',
      cart: cartItems,
      syncStock,
      onSuccess,
      onFailure,
      onFinancialsRefreshed: (data) => refreshedFinancials.push(data),
      runCheckout: vi.fn().mockResolvedValue({
        success: true,
        saleId: 'sale-1',
        saleNumber: 'POS2612-001',
      }),
      fetchFinancials: vi.fn().mockResolvedValue({
        belanjaBalance: 125000,
        remainingCreditLimit: 900000,
        thpSafetyThreshold: 1500000,
      }),
    });

    await Promise.resolve();
    expect(syncStock).toHaveBeenCalledWith(cartItems);
    expect(onSuccess).toHaveBeenCalledWith({
      success: true,
      saleId: 'sale-1',
      saleNumber: 'POS2612-001',
    });
    expect(onFailure).not.toHaveBeenCalled();
    expect(refreshedFinancials).toEqual([
      {
        belanjaBalance: 125000,
        remainingCreditLimit: 900000,
        thpSafetyThreshold: 1500000,
      },
    ]);

    // 2. HTTP 409 insufficient BELANJA balance displays clear error and refreshes realtime balance without clearing cart
    onSuccess.mockClear();
    syncStock.mockClear();
    await executePosCheckoutWithRefresh({
      checkoutPayload: {
        memberId: 'mem-001',
        cashierId: 'cashier-1',
        shiftId: 'shift-1',
        cart: cartItems,
        subtotal: 75000,
        discount: 0,
        totalAmount: 75000,
        paidCash: 0,
        paidDeposit: 75000,
        paidCredit: 0,
        paymentScheme: 'split',
      },
      selectedMemberId: 'mem-001',
      cart: cartItems,
      syncStock,
      onSuccess,
      onFailure,
      onFinancialsRefreshed: (data) => refreshedFinancials.push(data),
      runCheckout: vi.fn().mockResolvedValue({
        success: false,
        error: 'Saldo Simpanan Belanja tidak mencukupi. Saldo tersedia: Rp 50.000, dibutuhkan: Rp 75.000.',
      }),
      fetchFinancials: vi.fn().mockResolvedValue({
        belanjaBalance: 50000,
        remainingCreditLimit: 900000,
        thpSafetyThreshold: 1500000,
      }),
    });

    await Promise.resolve();
    expect(syncStock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith(
      'Saldo Simpanan Belanja tidak mencukupi. Saldo tersedia: Rp 50.000, dibutuhkan: Rp 75.000.'
    );
    expect(cartItems).toHaveLength(1);
    expect(refreshedFinancials[1].belanjaBalance).toBe(50000);
  });

  it('passes creditDueDate, handles 409 requiresOverdueOverride, retries with adminOverrideAuth, and avoids flexible_credits reload storm', async () => {
    const fetchSpy = vi.fn(async () => makeVersionsResponse({ anggota: 4, products: 9 }));
    vi.stubGlobal('fetch', fetchSpy);

    const cartItems: CartItem[] = [
      {
        id: 'p-1',
        product_id: 'p-1',
        barcode: 'SKU-1',
        name: 'Gula Pasir 1kg',
        unit: 'kg',
        price: 50000,
        stock: 20,
        qty: 1,
      },
    ];

    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    const onOverdueOverrideRequired = vi.fn();
    const onFinancialsRefreshed = vi.fn();
    const syncStock = vi.fn();
    const fetchFinancials = vi.fn().mockResolvedValue({
      belanjaBalance: 0,
      remainingCreditLimit: 950000,
      thpSafetyThreshold: 1500000,
      bonBerjalan: 150000,
      bonDueDate: '2026-01-10',
      isBonOverdue: true,
    });

    // 1. Checkout Bon Toko tanpa otorisasi saat overdue -> 409 OVERDUE_ADMIN_APPROVAL_REQUIRED
    const runCheckout409 = vi.fn().mockResolvedValue({
      success: false,
      error: 'Bon Toko melewati batas waktu 2026-01-10. Diperlukan persetujuan Admin.',
      requiresOverdueOverride: true,
      errorCode: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
      overdueDetails: {
        remainingBalance: 150000,
        dueDate: '2026-01-10',
      },
    });

    await executePosCheckoutWithRefresh({
      checkoutPayload: {
        memberId: 'mem-001',
        cashierId: 'cashier-1',
        shiftId: 'shift-1',
        cart: cartItems,
        subtotal: 50000,
        discount: 0,
        totalAmount: 50000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 50000,
        paymentScheme: 'store_credit',
        creditDueDate: '2026-07-31',
      },
      selectedMemberId: 'mem-001',
      cart: cartItems,
      syncStock,
      onSuccess,
      onFailure,
      onOverdueOverrideRequired,
      onFinancialsRefreshed,
      runCheckout: runCheckout409,
      fetchFinancials,
    });

    await Promise.resolve();
    expect(runCheckout409).toHaveBeenCalledWith(
      expect.objectContaining({
        paidCredit: 50000,
        creditDueDate: '2026-07-31',
      })
    );
    expect(syncStock).not.toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onOverdueOverrideRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        requiresOverdueOverride: true,
        errorCode: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
        overdueDetails: { remainingBalance: 150000, dueDate: '2026-01-10' },
      })
    );
    expect(onFailure).toHaveBeenCalledWith(
      'Bon Toko melewati batas waktu 2026-01-10. Diperlukan persetujuan Admin.'
    );
    expect(fetchFinancials).toHaveBeenCalledTimes(1);
    expect(fetchFinancials).toHaveBeenCalledWith('mem-001');

    // 2. Retry dengan adminOverrideAuth + creditDueDate baru -> sukses tanpa reload storm
    onOverdueOverrideRequired.mockClear();
    onFailure.mockClear();
    fetchFinancials.mockResolvedValueOnce({
      belanjaBalance: 0,
      remainingCreditLimit: 900000,
      thpSafetyThreshold: 1500000,
      bonBerjalan: 200000,
      bonDueDate: '2026-07-31',
      isBonOverdue: false,
    });

    const runCheckout200 = vi.fn().mockResolvedValue({
      success: true,
      saleId: 'sale-bon-2',
      saleNumber: 'POS2606-002',
      flexibleCredit: {
        id: 'fc-bon-1',
        member_id: 'mem-001',
        credit_type: 'BON_TOKO',
        remaining_balance: 200000,
        due_date: '2026-07-31',
        status: 'ACTIVE',
      },
    });

    await executePosCheckoutWithRefresh({
      checkoutPayload: {
        memberId: 'mem-001',
        cashierId: 'cashier-1',
        shiftId: 'shift-1',
        cart: cartItems,
        subtotal: 50000,
        discount: 0,
        totalAmount: 50000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 50000,
        paymentScheme: 'store_credit',
        creditDueDate: '2026-07-31',
        adminOverrideAuth: {
          email: 'admin@koperasi.id',
          password: 'secret-password',
          reason: 'Disetujui Admin kasir',
        },
      },
      selectedMemberId: 'mem-001',
      cart: cartItems,
      syncStock,
      onSuccess,
      onFailure,
      onOverdueOverrideRequired,
      onFinancialsRefreshed,
      runCheckout: runCheckout200,
      fetchFinancials,
    });

    await Promise.resolve();
    expect(runCheckout200).toHaveBeenCalledWith(
      expect.objectContaining({
        creditDueDate: '2026-07-31',
        adminOverrideAuth: {
          email: 'admin@koperasi.id',
          password: 'secret-password',
          reason: 'Disetujui Admin kasir',
        },
      })
    );
    expect(syncStock).toHaveBeenCalledWith(cartItems);
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        saleNumber: 'POS2606-002',
      })
    );
    expect(onOverdueOverrideRequired).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
    // Anti-reload-storm: checkout tidak memanggil /api/sync/versions atau GET /api/flexible-credits
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockApiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining('/api/flexible-credits'),
      expect.anything()
    );
  });

  it('patchCachedProductStocks & patchCachedProductRows share products cache with /admin/produk without advancing lastSyncedAt (0 D1 reads on navigation)', async () => {
    let nowMs = 1_700_200_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    const anchorIso = '2026-12-12T04:00:00.000Z';
    const fetchSpy = vi.fn(async () => makeVersionsResponse({ products: 7 }));
    vi.stubGlobal('fetch', fetchSpy);

    const p1 = makeProduct({
      id: 'p-1',
      sku: 'SKU-1',
      name: 'Beras 5kg',
      stock: 5,
      sell_price: 65000,
      updated_at: anchorIso,
    });
    const p2 = makeProduct({
      id: 'p-2',
      sku: 'SKU-2',
      name: 'Minyak 1L',
      stock: 10,
      sell_price: 18000,
      updated_at: anchorIso,
    });

    mockApiFetch
      .mockResolvedValueOnce({
        products: [p1, p2],
        sync_version: 7,
        server_max_updated_at: anchorIso,
      })
      .mockResolvedValueOnce({
        items: [],
        delta: true,
        sync_version: 7,
        server_max_updated_at: anchorIso,
      });

    // 1. POS mounts and loads catalog via loadSyncedProductsCatalog
    const posInitial = await fetchSyncedPosCatalogData();
    expect(posInitial.source).toBe('network');
    expect(posInitial.lastSyncedAt).toBe(anchorIso);
    expect(posInitial.data.map((p) => p.id)).toEqual(['p-1', 'p-2']);

    // 2. POS checkout deducts all 5 units of p-1 (to 0) via patchCachedProductStocks
    const stockPatchRes = await patchCachedProductStocks<Produk>([
      { product_id: 'p-1', barcode: 'SKU-1', qty: 5 },
    ]);
    expect(stockPatchRes).not.toBeNull();
    expect(stockPatchRes?.lastSyncedAt).toBe(anchorIso); // MUST NOT advance lastSyncedAt
    expect(getDataOrigin(stockPatchRes?.data.find((p) => p.id === 'p-1'))).toBe('D1_LIVE');
    expect(getDataOrigin(stockPatchRes?.data.find((p) => p.id === 'p-2'))).toBe('INDEXEDDB_CACHE');

    // 3. Inline price edit & quick-add patch via patchCachedProductRows preserve lastSyncedAt
    const pricePatchRes = await patchCachedProductRows<Produk>([
      { id: 'p-2', sell_price: 19500 },
    ]);
    expect(pricePatchRes?.lastSyncedAt).toBe(anchorIso);

    // 4. Immediately navigate /admin/kasir -> /admin/produk within cooldown (0 D1 reads)
    nowMs += 2_000;
    const adminProductsLoad = await loadSyncedProductsCatalog();
    expect(adminProductsLoad.source).toBe('cache');
    expect(adminProductsLoad.syncMode).toBe('cache');
    expect(adminProductsLoad.lastSyncedAt).toBe(anchorIso);
    expect(adminProductsLoad.data.find((p) => p.id === 'p-1')?.stock).toBe(0); // 0-stock preserved!
    expect(adminProductsLoad.data.find((p) => p.id === 'p-2')?.sell_price).toBe(19500);
    expect(mockApiFetch).toHaveBeenCalledTimes(1); // Only initial mount fetch!

    // 5. Parked modal close / reload uses forceDeltaCheck -> lightweight ?updated_after= query
    const deltaSyncRes = await fetchSyncedPosCatalogData({ forceDeltaCheck: true });
    expect(deltaSyncRes.syncMode).toBe('delta');
    expect(mockApiFetch).toHaveBeenNthCalledWith(
      2,
      `/api/products?updated_after=${encodeURIComponent(anchorIso)}`,
      { method: 'GET' }
    );
    // Active in-stock POS catalog hides 0-stock p-1 while full admin catalog kept it
    expect(deltaSyncRes.data.map((p) => p.id)).toEqual(['p-2']);
  });
});
