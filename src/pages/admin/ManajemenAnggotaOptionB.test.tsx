import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { markDataOrigin } from '../../utils/dataOrigin';
import { clearAllMasterSyncCache } from '../../utils/masterSyncCache';
import {
  MEMBER_LEBARAN_RATES_STORAGE_KEY,
  saveStoredLocalMemberLebaranRates,
} from '../../services/savingsRateService';

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
  }),
}));

import ManajemenAnggota from './ManajemenAnggota';

describe('ManajemenAnggota — Wave 2 Logout PII Cleanup & Wave 3 Option B Coloring', () => {
  it('renders static headings, thead th with data-origin-static="true", and VIRTUAL_COMPUTED KPI summary cards without global hardcoded wrapper', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ManajemenAnggota />
      </MemoryRouter>
    );

    // Layer 1: Static UI headings & table headers marked static (#000000)
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('Manajemen Anggota');
    expect(html).toContain('Sinkronkan Ulang');
    expect(html).toContain('<th data-origin-static="true"');

    // Layer 3: KPI summary counts wrapped with VIRTUAL_COMPUTED (#6d28d9)
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(html).toContain('Total Anggota');
    expect(html).toContain('Anggota Aktif');
    expect(html).toContain('Keluar (Berutang)');
    expect(html).toContain('Keluar (Selesai)');
    expect(html).toContain('Jumlah Satker');

    // Global hardcoded <div data-origin="INDEXEDDB_CACHE"> wrapper must be removed
    expect(html).not.toContain('<div data-testid="admin-layout"><div data-origin="INDEXEDDB_CACHE">');
  });

  it('per-row DataOriginScope renders INDEXEDDB_CACHE vs D1_LIVE distinctly per member row', () => {
    const cachedRow = markDataOrigin({ id: 'm-1', nama: 'Anggota Cache' }, 'INDEXEDDB_CACHE');
    const liveRow = markDataOrigin({ id: 'm-2', nama: 'Anggota Baru Diedit' }, 'D1_LIVE');

    const html = renderToStaticMarkup(
      <table>
        <tbody>
          <DataOriginScope as="tr" source={cachedRow} fallback="INDEXEDDB_CACHE">
            <td>{cachedRow.nama}</td>
          </DataOriginScope>
          <DataOriginScope as="tr" source={liveRow} fallback="INDEXEDDB_CACHE">
            <td>{liveRow.nama}</td>
          </DataOriginScope>
        </tbody>
      </table>
    );

    expect(html).toContain('<tr data-origin="INDEXEDDB_CACHE"><td>Anggota Cache</td></tr>');
    expect(html).toContain('<tr data-origin="D1_LIVE"><td>Anggota Baru Diedit</td></tr>');
  });

  it('clearAllMasterSyncCache removes simkop_member_lebaran_rates from localStorage on logout', async () => {
    const mockStorage = new Map<string, string>();
    const storageStub = {
      getItem: (k: string) => (mockStorage.has(k) ? mockStorage.get(k)! : null),
      setItem: (k: string, v: string) => {
        mockStorage.set(k, String(v));
      },
      removeItem: (k: string) => {
        mockStorage.delete(k);
      },
      clear: () => mockStorage.clear(),
      key: (i: number) => Array.from(mockStorage.keys())[i] ?? null,
      get length() {
        return mockStorage.size;
      },
    } as Storage;

    vi.stubGlobal('localStorage', storageStub);
    try {
      saveStoredLocalMemberLebaranRates([
        {
          id: 'mlr-1',
          member_id: 'm-1',
          effective_year: 2026,
          effective_month: 4,
          monthly_rate: 150000,
        },
      ]);
      expect(localStorage.getItem(MEMBER_LEBARAN_RATES_STORAGE_KEY)).not.toBeNull();

      await clearAllMasterSyncCache();

      expect(localStorage.getItem(MEMBER_LEBARAN_RATES_STORAGE_KEY)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
