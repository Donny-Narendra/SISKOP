import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  capturedEffects,
  apiFetchCalls,
  fetchCalls,
  mockApiFetch,
} = vi.hoisted(() => ({
  capturedEffects: [] as Array<() => void | (() => void)>,
  apiFetchCalls: [] as string[],
  fetchCalls: [] as string[],
  mockApiFetch: vi.fn(async (url: string) => {
    apiFetchCalls.push(String(url));
    if (String(url).includes('/api/reports/financial/stamps')) {
      return { year: 2026, stamps: {} };
    }
    if (String(url).includes('/api/reports/financial')) {
      return {
        cashFlow: {
          openingBalance: 0,
          inflowTotal: 0,
          outflowTotal: 0,
          netCashflow: 0,
          transactions: [],
        },
        shu: {
          omzet: 0,
          hpp: 0,
          labaKotor: 0,
          marginBarang: 0,
          bebanOperasional: 0,
          shuBersih: 0,
          references: [],
        },
        balanceSheet: {
          totalCash: 0,
          totalLoanReceivable: 0,
          totalStoreCreditReceivable: 0,
          totalMemberSavings: 0,
          totalInventoryAssetValue: 0,
        },
      };
    }
    if (String(url).includes('/api/year-end')) {
      return {
        settings: null,
        closings: [],
        adjustments: [],
        history: [],
        preview: {
          fiscalYear: 2026,
          isClosed: false,
          closingRecord: null,
          memberRows: [],
          closingCashBalance: 0,
          postShuCashBalance: 0,
          closingLoanReceivable: 0,
          closingStoreReceivable: 0,
          closingMemberSavings: 0,
          postShuMemberSavings: 0,
          grossSales: 0,
          cogs: 0,
          grossProfit: 0,
          goodsFinancingMargin: 0,
          opex: 0,
          netShuAmount: 0,
        },
      };
    }
    if (String(url).includes('/api/monthly-closing')) {
      return { closings: [], archives: [] };
    }
    if (String(url).includes('/api/settings')) {
      return { settings: {} };
    }
    return {};
  }),
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();

  const useEffectMock: typeof actual.useEffect = (effect) => {
    capturedEffects.push(effect);
  };

  return {
    ...actual,
    useEffect: useEffectMock,
    default: {
      ...((actual as unknown as { default?: Record<string, unknown> }).default ?? actual),
      useEffect: useEffectMock,
    },
  };
});

vi.mock('../../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../../lib/apiClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/apiClient')>();
  return {
    ...actual,
    apiFetch: mockApiFetch,
  };
});

import Sidebar from '../../../components/layout/Sidebar';
import AuditDataOrphan from '../AuditDataOrphan';
import LaporanKeuangan from '../laporan-keuangan/index';
import TutupBuku from '../TutupBuku';

async function flushCapturedMountEffects(): Promise<void> {
  const effects = capturedEffects.splice(0, capturedEffects.length);
  for (const effect of effects) {
    try {
      const maybeCleanup = effect();
      if (typeof maybeCleanup === 'function') {
        // Keep cleanup callable for sanity without failing on mount
        void maybeCleanup;
      }
    } catch {
      // Unrelated DOM-only side effects are ignored safely
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 25));
}

describe('Zero Auto-Scan on Mount Guard (Sidebar + 3 Admin Pages)', () => {
  beforeEach(() => {
    capturedEffects.length = 0;
    apiFetchCalls.length = 0;
    fetchCalls.length = 0;
    mockApiFetch.mockClear();

    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      clearTimeout: vi.fn(),
      setTimeout: globalThis.setTimeout,
      innerWidth: 1280,
      location: { hostname: 'localhost', pathname: '/admin' },
    });
    vi.stubGlobal('document', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push(url);
        return new Response(JSON.stringify({ ok: true, versions: {}, updatedAt: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Sidebar triggers 0 /api/audit-orphan/scan requests on mount', async () => {
    renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/laporan-keuangan']}>
        <Sidebar userRole="admin" />
      </MemoryRouter>
    );
    await flushCapturedMountEffects();

    const scanApiCalls = apiFetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    const scanFetchCalls = fetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    expect(scanApiCalls).toHaveLength(0);
    expect(scanFetchCalls).toHaveLength(0);
  });

  it('/admin/audit-orphan (AuditDataOrphan) triggers 0 /api/audit-orphan/scan requests on mount', async () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/audit-orphan']}>
        <AuditDataOrphan />
      </MemoryRouter>
    );
    await flushCapturedMountEffects();

    expect(html).toContain('data-testid="consistency-ready-state"');
    const scanApiCalls = apiFetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    const scanFetchCalls = fetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    expect(scanApiCalls).toHaveLength(0);
    expect(scanFetchCalls).toHaveLength(0);
  });

  it('/admin/laporan-keuangan (LaporanKeuangan) triggers 0 /api/audit-orphan/scan requests on mount', async () => {
    renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/laporan-keuangan']}>
        <LaporanKeuangan />
      </MemoryRouter>
    );
    await flushCapturedMountEffects();

    const scanApiCalls = apiFetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    const scanFetchCalls = fetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    expect(scanApiCalls).toHaveLength(0);
    expect(scanFetchCalls).toHaveLength(0);
  });

  it('/admin/tutup-buku (TutupBuku) triggers 0 /api/audit-orphan/scan requests on mount', async () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/admin/tutup-buku']}>
        <TutupBuku />
      </MemoryRouter>
    );
    await flushCapturedMountEffects();

    expect(html).toContain('data-testid="tutup-buku-consistency-link"');
    const scanApiCalls = apiFetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    const scanFetchCalls = fetchCalls.filter((u) => u.includes('/api/audit-orphan/scan'));
    expect(scanApiCalls).toHaveLength(0);
    expect(scanFetchCalls).toHaveLength(0);
  });

  it('static source guard confirms zero mount auto-scan useEffects across Sidebar, AuditDataOrphan, LaporanKeuangan, and TutupBuku', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const sidebarSrc = fsModule.readFileSync(
      new URL('../../../components/layout/Sidebar.tsx', import.meta.url),
      'utf8'
    );
    const auditSrc = fsModule.readFileSync(
      new URL('../AuditDataOrphan.tsx', import.meta.url),
      'utf8'
    );
    const laporanSrc = fsModule.readFileSync(
      new URL('../laporan-keuangan/index.tsx', import.meta.url),
      'utf8'
    );
    const tutupBukuSrc = fsModule.readFileSync(
      new URL('../TutupBuku.tsx', import.meta.url),
      'utf8'
    );

    expect(sidebarSrc).not.toContain('scanAllOrphanRecords');
    expect(sidebarSrc).not.toContain('scanEngineConsistency');

    expect(auditSrc).not.toMatch(/useEffect\s*\(/);

    expect(tutupBukuSrc).not.toContain('scanAllOrphanRecords');
    expect(tutupBukuSrc).not.toContain('scanEngineConsistency');

    // Extract every balanced useEffect(...) call block in laporan-keuangan/index.tsx
    const extractUseEffectCalls = (source: string): string[] => {
      const blocks: string[] = [];
      let idx = 0;
      while ((idx = source.indexOf('useEffect(', idx)) !== -1) {
        let depth = 0;
        let end = idx;
        for (let i = idx; i < source.length; i += 1) {
          if (source[i] === '(') depth += 1;
          else if (source[i] === ')') {
            depth -= 1;
            if (depth === 0) {
              end = i + 1;
              break;
            }
          }
        }
        blocks.push(source.slice(idx, end));
        idx = end;
      }
      return blocks;
    };

    // LaporanKeuangan only invokes scanEngineConsistency inside user-clicked handleCheckOrphanOnDemand (not inside any useEffect)
    const laporanUseEffectBlocks = extractUseEffectCalls(laporanSrc);
    expect(laporanUseEffectBlocks.length).toBeGreaterThan(0);
    for (const block of laporanUseEffectBlocks) {
      expect(block).not.toContain('scanEngineConsistency');
      expect(block).not.toContain('handleCheckOrphanOnDemand');
    }
  });
});
