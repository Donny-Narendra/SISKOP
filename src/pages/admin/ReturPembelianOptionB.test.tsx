import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { markDataOrigin } from '../../utils/dataOrigin';

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', full_name: 'Admin', email: 'admin@test.id', role: 'admin' },
  }),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
  }),
}));

import ManajemenReturPembelian from './ManajemenReturPembelian';
import InputReturPembelian from './InputReturPembelian';

describe('Option B 3-Layer Data Origin Coloring on Retur Pembelian UI', () => {
  it('renders static headings, Sinkronkan button, and VIRTUAL_COMPUTED metric cards on ManajemenReturPembelian', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ManajemenReturPembelian />
      </MemoryRouter>
    );

    expect(html).toContain('data-origin="INDEXEDDB_CACHE"');
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('Manajemen Retur Pembelian');
    expect(html).toContain('Sinkronkan');

    // All 4 metric summary cards are wrapped in VIRTUAL_COMPUTED
    expect(html).toContain('data-testid="metric-total-invoices"');
    expect(html).toContain('data-testid="metric-total-amount"');
    expect(html).toContain('data-testid="metric-waiting-claim"');
    expect(html).toContain('data-testid="metric-completed-claim"');
    const virtualMatches = html.match(/data-origin="VIRTUAL_COMPUTED"/g) ?? [];
    expect(virtualMatches.length).toBeGreaterThanOrEqual(4);
  });

  it('renders DataOriginScope table rows distinguishing INDEXEDDB_CACHE and D1_LIVE', () => {
    const cachedRow = { id: 'ret-1', return_number: 'RB2612-0001' };
    markDataOrigin(cachedRow, 'INDEXEDDB_CACHE', { deep: true });

    const liveRow = { id: 'ret-2', return_number: 'RB2612-0002' };
    markDataOrigin(liveRow, 'D1_LIVE', { deep: true });

    const html = renderToStaticMarkup(
      <table>
        <tbody>
          <DataOriginScope as="tr" source={cachedRow}>
            <td>{cachedRow.return_number}</td>
          </DataOriginScope>
          <DataOriginScope as="tr" source={liveRow}>
            <td>{liveRow.return_number}</td>
          </DataOriginScope>
        </tbody>
      </table>
    );

    expect(html).toContain('<tr data-origin="INDEXEDDB_CACHE"');
    expect(html).toContain('<tr data-origin="D1_LIVE"');
  });

  it('renders static headings and DataOriginScope wrapper on InputReturPembelian', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <InputReturPembelian />
      </MemoryRouter>
    );

    expect(html).toContain('data-origin="INDEXEDDB_CACHE"');
    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('Input Retur Pembelian ke Supplier');
  });
});
