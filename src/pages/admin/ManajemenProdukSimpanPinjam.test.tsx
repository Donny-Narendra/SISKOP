import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ManajemenProdukSimpanPinjam, {
  getUsageModeMeta,
  loadMasterSimpanPinjamData,
} from './ManajemenProdukSimpanPinjam';
import { DepositType } from '../../services/koperasiService';
import { clearTierCache } from '../../services/savingsRateService';
import { clearAllMasterSyncCache } from '../../utils/masterSyncCache';

// Mock AdminLayout
vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

// Mock FeedbackContext
vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

describe('ManajemenProdukSimpanPinjam Page Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders deposit types with effective amount and badge when synced from active tier', () => {
    const mockDepositTypes: DepositType[] = [
      {
        id: 'dep-1',
        code: 'SW',
        name: 'Simpanan Wajib',
        frequency_type: 'monthly',
        default_amount: 50000,
        effective_amount: 210000,
        can_be_withdrawn: false,
        is_active: true,
      },
      {
        id: 'dep-2',
        code: 'SP',
        name: 'Simpanan Pokok',
        frequency_type: 'one_time',
        default_amount: 100000,
        effective_amount: 100000,
        can_be_withdrawn: false,
        is_active: true,
      },
    ];

    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={mockDepositTypes}
        initialLoading={false}
      />
    );

    // SW should display the effective amount (210.000) and the sync badge
    expect(html).toContain('210.000');
    expect(html).toContain('* Sinkron Tarif Bertingkat');

    // SP should display 100.000 without the sync badge because effective matches default
    expect(html).toContain('100.000');
    expect(html).toContain('Simpanan Pokok');
    expect(html).toContain('Simpanan Wajib');
  });

  it('renders standard default_amount when effective_amount is not set', () => {
    const mockDepositTypes: DepositType[] = [
      {
        id: 'dep-3',
        code: 'SS',
        name: 'Simpanan Sukarela',
        frequency_type: 'monthly',
        default_amount: 75000,
        can_be_withdrawn: true,
        is_active: true,
      },
    ];

    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={mockDepositTypes}
        initialLoading={false}
      />
    );

    expect(html).toContain('75.000');
    expect(html).not.toContain('* Sinkron Tarif Bertingkat');
  });

  it('renders Simpanan Pokok with effective amount and badge when rate tier differs from default', () => {
    const mockDepositTypes: DepositType[] = [
      {
        id: 'dep-sp',
        code: 'SP',
        name: 'Simpanan Pokok',
        frequency_type: 'one_time',
        default_amount: 100000,
        effective_amount: 150000,
        can_be_withdrawn: false,
        is_active: true,
      },
    ];

    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={mockDepositTypes}
        initialLoading={false}
      />
    );

    expect(html).toContain('150.000');
    expect(html).toContain('* Sinkron Tarif Bertingkat');
    expect(html).toContain('Simpanan Pokok');
  });

  it('always renders Sinkronkan Ulang button and omits sync badge when initialSyncStatus is null', () => {
    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={[]}
        initialLoanTypes={[]}
        initialLoading={false}
      />
    );

    expect(html).toContain('data-testid="manual-resync-button"');
    expect(html).toContain('Sinkronkan Ulang');
    expect(html).not.toContain('data-testid="sync-status-badge"');
  });

  it('renders Cache Lokal v2 badge when initialSyncStatus source is cache', () => {
    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={[]}
        initialLoanTypes={[]}
        initialLoading={false}
        initialSyncStatus={{
          version: 2,
          source: 'cache',
          syncedAt: '2026-12-12T00:00:00.000Z',
        }}
      />
    );

    expect(html).toContain('data-testid="sync-status-badge"');
    expect(html).toContain('Cache Lokal v2');
    expect(html).toContain('bg-emerald-50');
    expect(html).toContain('data-testid="manual-resync-button"');
  });

  it('renders Tersinkron Online v5 badge when initialSyncStatus source is network', () => {
    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={[]}
        initialLoanTypes={[]}
        initialLoading={false}
        initialSyncStatus={{
          version: 5,
          source: 'network',
          syncedAt: '2026-12-12T00:00:00.000Z',
        }}
      />
    );

    expect(html).toContain('data-testid="sync-status-badge"');
    expect(html).toContain('Tersinkron Online v5');
    expect(html).toContain('bg-sky-50');
    expect(html).toContain('data-testid="manual-resync-button"');
  });

  it('renders Mode Penggunaan column and badges for TIDAK_DITARIK, KHUSUS_BELANJA_POS, and PENCAIRAN_MASSAL', () => {
    expect(getUsageModeMeta('TIDAK_DITARIK').label).toBe('Tidak Ditarik');
    expect(getUsageModeMeta('KHUSUS_BELANJA_POS').label).toBe('Khusus Belanja POS');
    expect(getUsageModeMeta('PENCAIRAN_MASSAL').label).toBe('Pencairan Massal');
    expect(getUsageModeMeta(undefined, 'BELANJA').label).toBe('Khusus Belanja POS');
    expect(getUsageModeMeta(undefined, 'LEBARAN').label).toBe('Pencairan Massal');

    const mockDepositTypes: DepositType[] = [
      {
        id: 'dep-sw',
        code: 'SW',
        name: 'Simpanan Wajib',
        frequency_type: 'monthly',
        default_amount: 50000,
        can_be_withdrawn: false,
        usage_mode: 'TIDAK_DITARIK',
        is_active: true,
      },
      {
        id: 'dep-sb',
        code: 'BELANJA',
        name: 'Simpanan Belanja',
        frequency_type: 'monthly',
        default_amount: 100000,
        can_be_withdrawn: false,
        is_active: true,
      },
      {
        id: 'dep-sl',
        code: 'LEBARAN',
        name: 'Simpanan Lebaran',
        frequency_type: 'monthly',
        default_amount: 50000,
        can_be_withdrawn: true,
        usage_mode: 'PENCAIRAN_MASSAL',
        is_active: true,
      },
    ];

    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={mockDepositTypes}
        initialLoading={false}
      />
    );

    expect(html).toContain('Mode Penggunaan');
    expect(html).toContain('data-testid="usage-mode-badge-SW"');
    expect(html).toContain('Tidak Ditarik');
    expect(html).toContain('data-testid="usage-mode-badge-BELANJA"');
    expect(html).toContain('Khusus Belanja POS');
    expect(html).toContain('data-testid="usage-mode-badge-LEBARAN"');
    expect(html).toContain('Pencairan Massal');
  });

  it('renders custom deposit code usage_mode badges accurately and falls back unknown voluntary codes to Tidak Ditarik', () => {
    const customDepositTypes: DepositType[] = [
      {
        id: 'dep-kupon',
        code: 'KUPON',
        name: 'Simpanan Kupon Toko',
        frequency_type: 'monthly',
        default_amount: 50000,
        can_be_withdrawn: false,
        usage_mode: 'KHUSUS_BELANJA_POS',
        is_active: true,
      },
      {
        id: 'dep-thr',
        code: 'THR_X',
        name: 'Simpanan Hari Raya Khusus',
        frequency_type: 'monthly',
        default_amount: 150000,
        can_be_withdrawn: true,
        usage_mode: 'PENCAIRAN_MASSAL',
        is_active: true,
      },
      {
        id: 'dep-ss',
        code: 'SUKARELA',
        name: 'Simpanan Sukarela',
        frequency_type: 'voluntary',
        default_amount: 0,
        can_be_withdrawn: false,
        is_active: true,
      },
    ];

    const html = renderToStaticMarkup(
      <ManajemenProdukSimpanPinjam
        initialDepositTypes={customDepositTypes}
        initialLoading={false}
      />
    );

    expect(html).toContain('data-testid="usage-mode-badge-KUPON"');
    expect(html).toContain('Khusus Belanja POS');
    expect(html).toContain('data-testid="usage-mode-badge-THR_X"');
    expect(html).toContain('Pencairan Massal');
    expect(html).toContain('data-testid="usage-mode-badge-SUKARELA"');
    expect(html).toContain('Tidak Ditarik');
  });
});

describe('loadMasterSimpanPinjamData sync orchestration', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    clearTierCache();
    await clearAllMasterSyncCache();
  });

  afterEach(async () => {
    clearTierCache();
    await clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('issues strictly 1 combined /api/sync/versions check, hits cache on subsequent load, and refetches on forceRefresh', async () => {
    const requestedUrls: string[] = [];
    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url.startsWith('/api/sync/versions')) {
        return new Response(
          JSON.stringify({
            versions: { deposit_types: 7, loan_types: 9, savings_rate_tiers: 3 },
            updatedAt: {
              deposit_types: '2026-12-12T01:00:00.000Z',
              loan_types: '2026-12-12T01:05:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/deposits/types') {
        return new Response(
          JSON.stringify({
            types: [
              {
                id: 'dep-1',
                code: 'SW',
                name: 'Simpanan Wajib',
                frequency_type: 'monthly',
                default_amount: 50000,
                can_be_withdrawn: false,
                usage_mode: 'TIDAK_DITARIK',
                is_active: true,
              },
              {
                id: 'dep-2',
                code: 'BELANJA',
                name: 'Simpanan Belanja',
                frequency_type: 'monthly',
                default_amount: 50000,
                can_be_withdrawn: false,
                usage_mode: 'KHUSUS_BELANJA_POS',
                is_active: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.startsWith('/api/deposits/rates')) {
        return new Response(
          JSON.stringify({ tiers: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === '/api/loans/products') {
        return new Response(
          JSON.stringify({
            products: [
              {
                id: 'loan-1',
                code: 'REG',
                name: 'Pinjaman Reguler',
                max_duration_months: 12,
                default_markup_percent: 0,
                is_active: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchStub);

    // 1. Cold load -> strictly 1 combined sync/versions call + 1 fetch per master table
    const first = await loadMasterSimpanPinjamData();
    expect(first.depositTypes).toHaveLength(2);
    expect(first.depositTypes.find((t) => t.code === 'BELANJA')?.usage_mode).toBe(
      'KHUSUS_BELANJA_POS'
    );
    expect(first.loanTypes).toHaveLength(1);
    expect(first.depositSyncMeta).toMatchObject({ version: 7, source: 'network' });
    expect(first.loanSyncMeta).toMatchObject({ version: 9, source: 'network' });

    const firstSyncCalls = requestedUrls.filter((u) => u.startsWith('/api/sync/versions'));
    expect(firstSyncCalls).toHaveLength(1);
    expect(decodeURIComponent(firstSyncCalls[0])).toBe(
      '/api/sync/versions?tables=deposit_types,loan_types,savings_rate_tiers'
    );
    expect(requestedUrls.filter((u) => u === '/api/deposits/types')).toHaveLength(1);
    expect(requestedUrls.filter((u) => u === '/api/loans/products')).toHaveLength(1);

    // 2. Subsequent load -> strictly 1 combined sync/versions call + 0 redundant master table requests
    requestedUrls.length = 0;
    const second = await loadMasterSimpanPinjamData();
    expect(second.depositTypes).toHaveLength(2);
    expect(second.depositTypes.find((t) => t.code === 'BELANJA')?.usage_mode).toBe(
      'KHUSUS_BELANJA_POS'
    );
    expect(second.loanTypes).toHaveLength(1);
    expect(second.depositSyncMeta).toMatchObject({ version: 7, source: 'cache' });
    expect(second.loanSyncMeta).toMatchObject({ version: 9, source: 'cache' });

    const secondSyncCalls = requestedUrls.filter((u) => u.startsWith('/api/sync/versions'));
    expect(secondSyncCalls).toHaveLength(1);
    expect(decodeURIComponent(secondSyncCalls[0])).toBe(
      '/api/sync/versions?tables=deposit_types,loan_types,savings_rate_tiers'
    );
    expect(requestedUrls.filter((u) => u === '/api/deposits/types')).toHaveLength(0);
    expect(requestedUrls.filter((u) => u === '/api/loans/products')).toHaveLength(0);
    expect(requestedUrls.filter((u) => u.startsWith('/api/deposits/rates'))).toHaveLength(0);

    // 3. Manual resync (forceRefresh: true) -> strictly 1 sync/versions call + fresh master table requests
    requestedUrls.length = 0;
    const third = await loadMasterSimpanPinjamData({ forceRefresh: true });
    expect(third.depositSyncMeta).toMatchObject({ version: 7, source: 'network' });
    expect(third.loanSyncMeta).toMatchObject({ version: 9, source: 'network' });

    const thirdSyncCalls = requestedUrls.filter((u) => u.startsWith('/api/sync/versions'));
    expect(thirdSyncCalls).toHaveLength(1);
    expect(requestedUrls.filter((u) => u === '/api/deposits/types')).toHaveLength(1);
    expect(requestedUrls.filter((u) => u === '/api/loans/products')).toHaveLength(1);
  });
});
