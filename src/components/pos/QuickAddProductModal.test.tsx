import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { hookHarness, mockApiFetch } = vi.hoisted(() => ({
  hookHarness: {
    active: false,
    index: 0,
    states: [] as any[],
    effects: [] as Array<() => void | (() => void)>,
    cleanups: [] as Array<() => void>,
    beginRender() {
      this.index = 0;
      this.effects = [];
    },
    runEffects() {
      for (const eff of this.effects) {
        const cleanup = eff();
        if (typeof cleanup === 'function') {
          this.cleanups.push(cleanup);
        }
      }
      this.effects = [];
    },
    runCleanups() {
      while (this.cleanups.length > 0) {
        const fn = this.cleanups.pop();
        fn?.();
      }
    },
    reset() {
      this.runCleanups();
      this.active = false;
      this.index = 0;
      this.states = [];
      this.effects = [];
    },
  },
  mockApiFetch: vi.fn(),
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

  return {
    ...actual,
    useState: useStateMock,
    useEffect: useEffectMock,
    useRef: useRefMock,
    default: {
      ...((actual as any).default ?? actual),
      useState: useStateMock,
      useEffect: useEffectMock,
      useRef: useRefMock,
    },
  };
});

vi.mock('../../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../../lib/apiClient')>(
    '../../lib/apiClient'
  );
  return {
    ...actual,
    apiFetch: mockApiFetch,
  };
});

import QuickAddProductModal from './QuickAddProductModal';
import { ApiError } from '../../lib/apiClient';
import type { Produk } from '../../services/koperasiService';
import * as productService from '../../services/productService';
import { getDataOrigin } from '../../utils/dataOrigin';
import {
  clearAllMasterSyncCache,
  getCachedMasterIfFresh,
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

function findById(node: unknown, id: string): React.ReactElement<any> | undefined {
  return findElements(node, (el) => el.props?.id === id)[0];
}

function makeProduct(overrides: Partial<Produk> = {}): Produk {
  return {
    id: 'prod-existing',
    sku: '8991234567890',
    name: 'Minyak Goreng 1L',
    category_id: 'cat-1',
    category_name: 'Sembako',
    unit: 'botol',
    buy_price: 12000,
    sell_price: 16000,
    stock: 10,
    min_stock_alert: 2,
    is_active: true,
    updated_at: '2026-12-12T04:00:00.000Z',
    ...overrides,
  };
}

function createWindowStub() {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const alertSpy = vi.fn();
  const stub = {
    alert: alertSpy,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener);
    },
    dispatchKeyDown(event: { key: string; preventDefault: () => void }) {
      const set = listeners.get('keydown');
      if (!set) return;
      for (const listener of Array.from(set)) {
        if (typeof listener === 'function') {
          listener(event as unknown as Event);
        } else {
          listener.handleEvent(event as unknown as Event);
        }
      }
    },
    getListenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return { stub, alertSpy };
}

function renderModalWithHarness(props: React.ComponentProps<typeof QuickAddProductModal>) {
  hookHarness.active = true;
  hookHarness.beginRender();
  return QuickAddProductModal(props);
}

describe('QuickAddProductModal', () => {
  let windowStub: ReturnType<typeof createWindowStub>;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    hookHarness.reset();
    mockApiFetch.mockReset();
    windowStub = createWindowStub();
    vi.stubGlobal('window', windowStub.stub);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/sync/versions')) {
          return makeVersionsResponse({ products: 9 });
        }
        return new Response('{}', { status: 404 });
      })
    );
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    hookHarness.reset();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders nothing when isOpen is false and renders Opsi B static labels + Kategori options when open', () => {
    const closedHtml = renderToStaticMarkup(
      <QuickAddProductModal
        isOpen={false}
        initialQuery="8991234567890"
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      <QuickAddProductModal
        isOpen={true}
        initialQuery=""
        categories={[
          { id: 'cat-1', name: 'Minuman' },
          { id: 'cat-2', name: 'Sembako' },
        ]}
        onClose={vi.fn()}
        onCreated={vi.fn()}
      />
    );
    expect(openHtml).toContain('Tambah Barang Cepat');
    expect(openHtml).toContain('data-origin-static="true"');
    expect(openHtml).toContain('Kategori');
    expect(openHtml).toContain('Tanpa kategori (opsional)');
    expect(openHtml).toContain('Minuman');
    expect(openHtml).toContain('Sembako');
    expect(openHtml).toContain('Perlu Cek Modal');
  });

  it('smart pre-fills SKU/Barcode for numeric barcode >= 6 digits and Nama Produk for text or short numeric query', () => {
    const props = {
      isOpen: true,
      initialQuery: '8991234567890',
      onClose: vi.fn(),
      onCreated: vi.fn(),
    };

    renderModalWithHarness(props);
    hookHarness.runEffects();
    const barcodeTree = renderModalWithHarness(props);
    expect(findById(barcodeTree, 'quick-add-sku')?.props.value).toBe('8991234567890');
    expect(findById(barcodeTree, 'quick-add-name')?.props.value).toBe('');

    hookHarness.reset();
    const textProps = {
      ...props,
      initialQuery: 'Minyak Sereh 100ml',
    };
    renderModalWithHarness(textProps);
    hookHarness.runEffects();
    const textTree = renderModalWithHarness(textProps);
    expect(findById(textTree, 'quick-add-sku')?.props.value).toBe('');
    expect(findById(textTree, 'quick-add-name')?.props.value).toBe('Minyak Sereh 100ml');

    hookHarness.reset();
    const shortNumProps = {
      ...props,
      initialQuery: '12345',
    };
    renderModalWithHarness(shortNumProps);
    hookHarness.runEffects();
    const shortNumTree = renderModalWithHarness(shortNumProps);
    expect(findById(shortNumTree, 'quick-add-sku')?.props.value).toBe('');
    expect(findById(shortNumTree, 'quick-add-name')?.props.value).toBe('12345');
  });

  it('validates empty name and sell_price <= 0 inline without calling API or window.alert', async () => {
    const quickCreateSpy = vi.spyOn(productService, 'quickCreateProduct');
    const onCreated = vi.fn();
    const props = {
      isOpen: true,
      initialQuery: '',
      onClose: vi.fn(),
      onCreated,
    };

    renderModalWithHarness(props);
    hookHarness.runEffects();
    let tree = renderModalWithHarness(props);

    const preventDefault = vi.fn();
    let form = findElements(tree, (el) => el.type === 'form')[0];
    await form.props.onSubmit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);

    tree = renderModalWithHarness(props);
    const nameErr = findElements(tree, (el) => el.props?.role === 'alert')[0];
    expect(nameErr?.props.children).toBe('Nama produk wajib diisi.');
    expect(quickCreateSpy).not.toHaveBeenCalled();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(windowStub.alertSpy).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();

    // Fill name, leave sell_price empty / 0
    findById(tree, 'quick-add-name')?.props.onChange({ target: { value: 'Sabun Cair' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-sell-price')?.props.onChange({ target: { value: '0' } });
    tree = renderModalWithHarness(props);

    form = findElements(tree, (el) => el.type === 'form')[0];
    await form.props.onSubmit({ preventDefault });

    tree = renderModalWithHarness(props);
    const priceErr = findElements(tree, (el) => el.props?.role === 'alert')[0];
    expect(priceErr?.props.children).toBe('Harga jual wajib lebih dari Rp 0.');
    expect(quickCreateSpy).not.toHaveBeenCalled();
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(windowStub.alertSpy).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();

    // Negative sell price also rejected
    findById(tree, 'quick-add-sell-price')?.props.onChange({ target: { value: '-5000' } });
    tree = renderModalWithHarness(props);
    form = findElements(tree, (el) => el.type === 'form')[0];
    await form.props.onSubmit({ preventDefault });

    tree = renderModalWithHarness(props);
    expect(findElements(tree, (el) => el.props?.role === 'alert')[0]?.props.children).toBe(
      'Harga jual wajib lebih dari Rp 0.'
    );
    expect(mockApiFetch).not.toHaveBeenCalled();
    expect(windowStub.alertSpy).not.toHaveBeenCalled();
  });

  it('closes modal on Escape key when idle and ignores Escape while submitting', async () => {
    const onClose = vi.fn();
    const props = {
      isOpen: true,
      initialQuery: 'Kopi Sachet',
      onClose,
      onCreated: vi.fn(),
    };

    renderModalWithHarness(props);
    hookHarness.runEffects();
    expect(windowStub.stub.getListenerCount('keydown')).toBe(1);

    const preventDefault = vi.fn();
    windowStub.stub.dispatchKeyDown({ key: 'Escape', preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Simulate in-flight submit: Escape must NOT close modal
    let resolveSubmit!: (value: unknown) => void;
    mockApiFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSubmit = resolve;
        })
    );

    let tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-sell-price')?.props.onChange({ target: { value: '2500' } });
    tree = renderModalWithHarness(props);
    const form = findElements(tree, (el) => el.type === 'form')[0];
    const submitPromise = form.props.onSubmit({ preventDefault: vi.fn() });

    hookHarness.runCleanups();
    renderModalWithHarness(props);
    hookHarness.runEffects();
    windowStub.stub.dispatchKeyDown({ key: 'Escape', preventDefault: vi.fn() });
    expect(onClose).toHaveBeenCalledTimes(1);

    resolveSubmit({
      product: makeProduct({ id: 'prod-new', sku: 'AUTO-1', name: 'Kopi Sachet', sell_price: 2500 }),
      sync_version: 10,
    });
    await submitPromise;

    hookHarness.runCleanups();
    expect(windowStub.stub.getListenerCount('keydown')).toBe(0);
  });

  it('calls quickCreateProduct, patches IndexedDB cache in-place with 0 full reloads, and invokes onCreated(product, qtyToCart, syncVersion)', async () => {
    const existingCached = makeProduct({
      id: 'prod-cached',
      sku: 'SKU-CACHE',
      name: 'Teh Celup',
      stock: 20,
    });
    mockApiFetch.mockResolvedValueOnce({
      products: [existingCached],
      sync_version: 9,
      server_max_updated_at: '2026-12-12T04:00:00.000Z',
    });
    await productService.loadSyncedProductsCatalog();
    mockApiFetch.mockClear();

    const serverCreated = makeProduct({
      id: 'prod-quick-1',
      sku: '8990001112223',
      name: 'Susu Kotak UHT',
      category_id: 'cat-1',
      category_name: 'Minuman',
      sell_price: 6500,
      buy_price: 0,
      stock: 3,
      unit: 'pack',
      updated_at: '2026-12-12T06:00:00.000Z',
    });
    mockApiFetch.mockResolvedValueOnce({
      product: serverCreated,
      sync_version: 10,
    });

    const quickCreateSpy = vi.spyOn(productService, 'quickCreateProduct');
    const onCreated = vi.fn();
    const props = {
      isOpen: true,
      initialQuery: '8990001112223',
      categories: [{ id: 'cat-1', name: 'Minuman' }],
      onClose: vi.fn(),
      onCreated,
    };

    renderModalWithHarness(props);
    hookHarness.runEffects();
    let tree = renderModalWithHarness(props);

    findById(tree, 'quick-add-name')?.props.onChange({ target: { value: 'Susu Kotak UHT' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-category')?.props.onChange({ target: { value: 'cat-1' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-sell-price')?.props.onChange({ target: { value: '6500' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-qty')?.props.onChange({ target: { value: '3' } });
    tree = renderModalWithHarness(props);
    const packBtn = findElements(
      tree,
      (el) => el.type === 'button' && el.props.children === 'pack'
    )[0];
    packBtn?.props.onClick();
    tree = renderModalWithHarness(props);

    // Stock auto-raised to match qtyToCart (3 > default 1)
    expect(findById(tree, 'quick-add-stock')?.props.value).toBe('3');

    const form = findElements(tree, (el) => el.type === 'form')[0];
    await form.props.onSubmit({ preventDefault: vi.fn() });

    expect(quickCreateSpy).toHaveBeenCalledTimes(1);
    expect(quickCreateSpy).toHaveBeenCalledWith({
      sku: '8990001112223',
      name: 'Susu Kotak UHT',
      sell_price: 6500,
      buy_price: 0,
      stock: 3,
      unit: 'pack',
      category_id: 'cat-1',
      min_stock_alert: 0,
      is_active: true,
    });

    // Only 1 POST /api/products — zero GET /api/products full reloads
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith(
      '/api/products',
      expect.objectContaining({ method: 'POST' })
    );

    expect(onCreated).toHaveBeenCalledTimes(1);
    const [createdArg, qtyArg, versionArg] = onCreated.mock.calls[0] as [
      Produk,
      number,
      number | undefined,
    ];
    expect(createdArg.id).toBe('prod-quick-1');
    expect(createdArg.sku).toBe('8990001112223');
    expect(getDataOrigin(createdArg)).toBe('D1_LIVE');
    expect(qtyArg).toBe(3);
    expect(versionArg).toBe(10);

    // Verify IndexedDB 'products' cache was patched in-place at sync_version 10
    const cachedAfter = await getCachedMasterIfFresh<Produk[]>('products', 10);
    expect(cachedAfter?.data.map((p) => p.id)).toEqual(['prod-quick-1', 'prod-cached']);
  });

  it('displays inline 409 conflict banner with existing_product and allows reusing it into cache and cart', async () => {
    const existingCached = makeProduct({
      id: 'prod-other',
      sku: 'SKU-OTHER',
      name: 'Gula Pasir',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith('/api/sync/versions')) {
          return makeVersionsResponse({ products: 12 });
        }
        return new Response('{}', { status: 404 });
      })
    );
    mockApiFetch.mockResolvedValueOnce({
      products: [existingCached],
      sync_version: 12,
      server_max_updated_at: '2026-12-12T04:00:00.000Z',
    });
    await productService.loadSyncedProductsCatalog();
    mockApiFetch.mockClear();

    const serverExisting = makeProduct({
      id: 'prod-dup-99',
      sku: '8995556667778',
      name: 'Sabun Mandi Herbal',
      sell_price: 9500,
      buy_price: 6000,
      stock: 7,
      unit: 'buah',
    });
    mockApiFetch.mockRejectedValueOnce(
      new ApiError(
        409,
        'SKU "8995556667778" sudah digunakan oleh produk lain.',
        { existing_product: serverExisting }
      )
    );

    const onCreated = vi.fn();
    const props = {
      isOpen: true,
      initialQuery: '8995556667778',
      onClose: vi.fn(),
      onCreated,
    };

    renderModalWithHarness(props);
    hookHarness.runEffects();
    let tree = renderModalWithHarness(props);

    findById(tree, 'quick-add-name')?.props.onChange({ target: { value: 'Sabun Baru' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-sell-price')?.props.onChange({ target: { value: '10000' } });
    tree = renderModalWithHarness(props);
    findById(tree, 'quick-add-qty')?.props.onChange({ target: { value: '2' } });
    tree = renderModalWithHarness(props);

    const form = findElements(tree, (el) => el.type === 'form')[0];
    await form.props.onSubmit({ preventDefault: vi.fn() });

    expect(onCreated).not.toHaveBeenCalled();

    tree = renderModalWithHarness(props);
    const conflictHtml = renderToStaticMarkup(<>{tree}</>);
    expect(conflictHtml).toContain('role="alert"');
    expect(conflictHtml).toContain('SKU sudah terdaftar di server');
    expect(conflictHtml).toContain('Sabun Mandi Herbal');
    expect(conflictHtml).toContain('8995556667778');
    expect(conflictHtml).toContain('9.500');
    expect(conflictHtml).toContain('Gunakan Produk Ini &amp; Masuk Keranjang');

    const reuseBtn = findElements(
      tree,
      (el) =>
        el.type === 'button' &&
        String(el.props.children).includes('Gunakan Produk Ini')
    )[0];
    expect(reuseBtn).toBeDefined();

    await reuseBtn.props.onClick();

    // No extra API call made when reusing existing_product
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledTimes(1);
    const [reusedArg, reusedQty, reusedVersion] = onCreated.mock.calls[0] as [
      Produk,
      number,
      number | undefined,
    ];
    expect(reusedArg.id).toBe('prod-dup-99');
    expect(reusedArg.name).toBe('Sabun Mandi Herbal');
    expect(getDataOrigin(reusedArg)).toBe('D1_LIVE');
    expect(reusedQty).toBe(2);
    expect(reusedVersion).toBeUndefined();

    const cachedAfter = await getCachedMasterIfFresh<Produk[]>('products', 12);
    expect(cachedAfter?.data.map((p) => p.id)).toEqual(['prod-dup-99', 'prod-other']);
  });
});
