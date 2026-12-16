import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  hookHarness,
  mockShowToast,
  mockApiFetch,
  mockGetKoperasiProfile,
  mockGetPosSettings,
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
  mockGetPosSettings: vi.fn(),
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

  const useCallbackMock: typeof actual.useCallback = (fn, deps) => {
    if (!hookHarness.active) {
      return actual.useCallback(fn, deps);
    }
    return fn;
  };

  const useContextMock = ((ctx: any) => {
    if (!hookHarness.active) {
      return actual.useContext(ctx);
    }
    return {
      showToast: mockShowToast,
      showConfirm: vi.fn().mockResolvedValue(true),
      showAlert: vi.fn(),
    };
  }) as typeof actual.useContext;

  return {
    ...actual,
    useState: useStateMock,
    useEffect: useEffectMock,
    useCallback: useCallbackMock,
    useContext: useContextMock,
    default: {
      ...((actual as any).default ?? actual),
      useState: useStateMock,
      useEffect: useEffectMock,
      useCallback: useCallbackMock,
      useContext: useContextMock,
    },
  };
});

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => mockUseOptionalAuth(),
}));

vi.mock('../../lib/apiClient', async () => {
  const actual = await vi.importActual<typeof import('../../lib/apiClient')>(
    '../../lib/apiClient'
  );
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
  };
});

vi.mock('../../services/posSettingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/posSettingsService')>();
  return {
    ...actual,
    getPosSettings: mockGetPosSettings,
  };
});

import SaleReceiptModal from './SaleReceiptModal';
import FeedbackContext from '../../context/FeedbackContext';
import * as retailReportService from '../../services/retail-report.service';
import type { SaleReceiptDetail } from '../../services/retail-report.service';
import { DEFAULT_KOPERASI_PROFILE } from '../../services/settingsService';
import { clearAllMasterSyncCache } from '../../utils/masterSyncCache';

function makeReceiptDetail(overrides: Partial<SaleReceiptDetail> = {}): SaleReceiptDetail {
  return {
    id: 'sale-100',
    sale_number: 'POS-20261216-100',
    invoice_number: 'POS-20261216-100',
    transaction_date: '2026-12-16',
    created_at: '2026-12-16T08:15:00.000Z',
    completed_at: '2026-12-16T08:15:00.000Z',
    cashier_name: 'Kasir Rina',
    member: {
      id: 'mem-1',
      nomor_referensi: 'REF-001',
      nrp: '87010099',
      nama: 'Anggota Pratama',
      satker: 'Opsnal',
    },
    subtotal: 50000,
    discount: 2500,
    total_amount: 47500,
    paid_cash: 50000,
    paid_deposit: 0,
    paid_credit: 0,
    cash_received: 50000,
    change_amount: 2500,
    payment_scheme: 'cash',
    sale_status: 'completed',
    items: [
      {
        id: 'item-1',
        product_id: 'prod-1',
        product_name: 'Kopi Tubruk 250g',
        barcode: 'SKU-KOPI-250',
        unit: 'bks',
        qty: 2,
        unit_price: 25000,
        subtotal: 50000,
      },
    ],
    ...overrides,
  };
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

describe('SaleReceiptModal - Lazy Receipt Cache, Option B DataOriginScope & Pure Black @media print', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    hookHarness.reset();
    mockApiFetch.mockReset();
    mockGetKoperasiProfile.mockResolvedValue(DEFAULT_KOPERASI_PROFILE);
    mockGetPosSettings.mockResolvedValue({ receipt_paper_size: '58mm' });
    mockUseOptionalAuth.mockReturnValue({
      user: { id: 'usr-admin', full_name: 'Admin', role: 'admin' },
    });
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      print: vi.fn(),
    });
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    hookHarness.reset();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('fetches via getSaleReceiptDetail as D1_LIVE on first open, serves INDEXEDDB_CACHE with 0 D1 calls on second open, keeps static labels & thead black, and enforces #000000 !important in @media print', async () => {
    const rawDetail = makeReceiptDetail();
    mockApiFetch.mockResolvedValueOnce({ receipt: rawDetail });

    const receiptSpy = vi.spyOn(retailReportService, 'getSaleReceiptDetail');

    // 1. First open -> fetches from /api/pos/sales/sale-100 and tags D1_LIVE
    hookHarness.active = true;
    hookHarness.beginRender();
    SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });

    for (const eff of hookHarness.effects) {
      eff();
    }

    await vi.waitFor(() => {
      expect(receiptSpy).toHaveBeenCalledTimes(1);
    });
    await receiptSpy.mock.results[0]?.value;
    expect(mockApiFetch).toHaveBeenCalledTimes(1);
    expect(mockApiFetch).toHaveBeenCalledWith('/api/pos/sales/sale-100', { method: 'GET' });

    hookHarness.beginRender();
    const firstOpenTree = SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });
    hookHarness.active = false;
    const firstOpenHtml = renderToStaticMarkup(
      <FeedbackContext.Provider
        value={{
          showToast: mockShowToast,
          showConfirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
        }}
      >
        {firstOpenTree}
      </FeedbackContext.Provider>
    );

    // D1_LIVE on DataOriginScope, item row <tr data-origin="D1_LIVE">, detail fields, and badge
    expect(firstOpenHtml).toContain('data-origin="D1_LIVE"');
    expect(firstOpenHtml).toContain('<tr data-origin="D1_LIVE"');
    expect(firstOpenHtml).toContain('data-testid="receipt-cache-badge"');
    expect(firstOpenHtml).toContain('D1 Live');
    expect(firstOpenHtml).toContain('Kopi Tubruk 250g');
    expect(firstOpenHtml).toContain('data-origin-static="true"');
    expect(firstOpenHtml).not.toMatch(/<th[^>]*data-origin-value="true"/);

    // Verify @media print stylesheet enforces pure black #000000 !important for [data-origin]
    expect(firstOpenHtml).toContain('#printable-sale-receipt-modal [data-origin]');
    expect(firstOpenHtml).toContain('--data-origin-color: #000000 !important');
    expect(firstOpenHtml).toContain('color: #000000 !important');

    // 2. Second open (re-opening same saleId) -> hits lazy receipt cache with 0 D1 calls & INDEXEDDB_CACHE origin
    mockApiFetch.mockClear();
    hookHarness.reset();
    hookHarness.active = true;
    hookHarness.beginRender();
    SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });

    for (const eff of hookHarness.effects) {
      eff();
    }

    await vi.waitFor(() => {
      expect(receiptSpy).toHaveBeenCalledTimes(2);
    });
    await receiptSpy.mock.results[1]?.value;
    expect(mockApiFetch).not.toHaveBeenCalled();

    hookHarness.beginRender();
    const secondOpenTree = SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });
    hookHarness.active = false;
    const secondOpenHtml = renderToStaticMarkup(
      <FeedbackContext.Provider
        value={{
          showToast: mockShowToast,
          showConfirm: vi.fn().mockResolvedValue(true),
          showAlert: vi.fn(),
        }}
      >
        {secondOpenTree}
      </FeedbackContext.Provider>
    );

    expect(secondOpenHtml).toContain('data-origin="INDEXEDDB_CACHE"');
    expect(secondOpenHtml).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(secondOpenHtml).not.toContain('data-origin="D1_LIVE"');
    expect(secondOpenHtml).toContain('Cache Lokal');

    // 3. Preview viewMode also wraps ThermalReceiptPaper in DataOriginScope with static labels black
    hookHarness.active = true;
    hookHarness.beginRender();
    const switchableTree = SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });
    const getElementText = (node: unknown): string => {
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(getElementText).join('');
      if (React.isValidElement(node)) return getElementText((node as React.ReactElement<any>).props?.children);
      return '';
    };
    const previewBtn = findElements(
      switchableTree,
      (el) => el.type === 'button' && getElementText(el.props.children).includes('Pratinjau Struk Thermal')
    )[0];
    expect(previewBtn).toBeDefined();
    previewBtn.props.onClick();

    hookHarness.beginRender();
    const previewTree = SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-100',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });
    hookHarness.active = false;
    const previewHtml = renderToStaticMarkup(previewTree);
    expect(previewHtml).toContain('data-origin="INDEXEDDB_CACHE"');
    expect(previewHtml).toContain('data-origin-value="true"');
    expect(previewHtml).toContain('data-origin-static="true"');
    expect(previewHtml).toContain('Kopi Tubruk 250g');
  });

  it('keeps Coba Lagi retry path intact when getSaleReceiptDetail fails', async () => {
    mockApiFetch.mockRejectedValueOnce(new Error('Network error'));

    hookHarness.active = true;
    hookHarness.beginRender();
    SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-err',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });

    for (const eff of hookHarness.effects) {
      eff();
    }

    await vi.waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledTimes(1);
    });
    await new Promise((resolve) => setTimeout(resolve, 10));

    hookHarness.beginRender();
    const errorTree = SaleReceiptModal({
      isOpen: true,
      saleId: 'sale-err',
      onClose: vi.fn(),
      profile: DEFAULT_KOPERASI_PROFILE,
    });
    hookHarness.active = false;
    const errorHtml = renderToStaticMarkup(errorTree);
    expect(errorHtml).toContain('Gagal Memuat Detail Nota');
    expect(errorHtml).toContain('Coba Lagi');
  });
});
