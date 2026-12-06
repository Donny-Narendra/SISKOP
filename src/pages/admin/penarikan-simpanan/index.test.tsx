import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PenarikanSimpanan from './index';

// Mock AdminLayout
vi.mock('../../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-001', role: 'admin', full_name: 'Admin' },
    loading: false,
  }),
}));

vi.mock('../../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({}),
}));

describe('PenarikanSimpanan Page with Navigation Tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders 3 dedicated navigation tabs including the separate Lebaran Dates Tab', () => {
    const html = renderToStaticMarkup(<PenarikanSimpanan />);

    // Header & Breadcrumb
    expect(html).toContain('Pencairan Simpanan');

    // Tab 1: Pencairan Perorangan 3 jenis Simpanan
    expect(html).toContain('Pencairan Perorangan 3 jenis Simpanan');

    // Tab 2: Pencairan Massal Simpanan Lebaran
    expect(html).toContain('Pencairan Massal Simpanan Lebaran');
    expect(html).toContain('THR');

    // Tab 3: Tanggal Pencairan Lebaran
    expect(html).toContain('Tanggal Pencairan Lebaran');

    // Default active tab should render regular search input
    expect(html).toContain('Cari No. Referensi, NRP, Nama, atau Satker Anggota...');
  });
});
