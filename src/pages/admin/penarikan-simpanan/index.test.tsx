import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PenarikanSimpanan, { fetchSyncedActiveWithdrawalMembers } from './index';
import { apiFetch } from '../../../lib/apiClient';

const { mockGetSyncedActiveMembers } = vi.hoisted(() => ({
  mockGetSyncedActiveMembers: vi.fn(),
}));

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

vi.mock('../../../services/koperasiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/koperasiService')>();
  return {
    ...actual,
    getSyncedActiveMembers: mockGetSyncedActiveMembers,
  };
});

describe('PenarikanSimpanan Page with Navigation Tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSyncedActiveMembers.mockResolvedValue([
      {
        id: 'm-101',
        nomor_referensi: 'REF-101',
        nrp: '99010011',
        nama: 'Agus Salim',
        satker: 'POLDA METRO',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
    ]);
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

    // Default active tab should render regular search input & manual refresh button
    expect(html).toContain('Cari No. Referensi, NRP, Nama, atau Satker Anggota...');
    expect(html).toContain('title="Segarkan daftar anggota"');
    expect(html).toContain('aria-label="Segarkan daftar anggota"');
  });

  it('delegates fetchSyncedActiveWithdrawalMembers() and forceRefresh to getSyncedActiveMembers without direct /api/members calls', async () => {
    const initialMembers = await fetchSyncedActiveWithdrawalMembers();
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(1, { forceRefresh: undefined });
    expect(initialMembers).toHaveLength(1);
    expect(initialMembers[0].nama).toBe('Agus Salim');

    const refreshedMembers = await fetchSyncedActiveWithdrawalMembers({ forceRefresh: true });
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(refreshedMembers).toHaveLength(1);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
