import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/apiClient';
import SetoranPage, { fetchSyncedActiveSetoranMembers } from './SetoranPage';

const { mockGetSyncedSetoranEligibleMembers } = vi.hoisted(() => ({
  mockGetSyncedSetoranEligibleMembers: vi.fn(),
}));

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    user: { id: 'admin-001', role: 'admin', full_name: 'Admin SIMKOP' },
    loading: false,
  }),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
  }),
}));

vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../services/koperasiService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/koperasiService')>();
  return {
    ...actual,
    getSyncedSetoranEligibleMembers: mockGetSyncedSetoranEligibleMembers,
  };
});

describe('SetoranPage - Synced Member Cache & Manual Refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSyncedSetoranEligibleMembers.mockResolvedValue([
      {
        id: 'm-1',
        nomor_referensi: 'REF-001',
        nrp: '88010023',
        nama: 'Budi Santoso',
        satker: 'POLRES METRO',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
      {
        id: 'm-2',
        nomor_referensi: 'REF-002',
        nrp: '88010099',
        nama: 'Ex Anggota Sisa Kliring',
        satker: 'POLRES METRO',
        status: 'nonaktif',
        membership_status: 'RESIGNED_DEBT',
      },
    ]);
  });

  it('renders Cari & Pilih Anggota, Segarkan daftar anggota button, and distinct Muat ulang tagihan button', () => {
    const html = renderToStaticMarkup(<SetoranPage />);

    expect(html).toContain('Cari &amp; Pilih Anggota');
    expect(html).toContain('title="Segarkan daftar anggota"');
    expect(html).toContain('aria-label="Segarkan daftar anggota"');
    expect(html).toContain('title="Muat ulang tagihan"');
  });

  it('delegates fetchSyncedActiveSetoranMembers() and forceRefresh to getSyncedSetoranEligibleMembers without direct /api/members calls', async () => {
    const initialMembers = await fetchSyncedActiveSetoranMembers();
    expect(mockGetSyncedSetoranEligibleMembers).toHaveBeenNthCalledWith(1, { forceRefresh: undefined });
    expect(initialMembers).toHaveLength(2);
    expect(initialMembers[0].nama).toBe('Budi Santoso');
    expect(initialMembers[1].membership_status).toBe('RESIGNED_DEBT');

    const refreshedMembers = await fetchSyncedActiveSetoranMembers({ forceRefresh: true });
    expect(mockGetSyncedSetoranEligibleMembers).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(refreshedMembers).toHaveLength(2);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('applies Option B 3-layer DataOrigin coloring without a global page-level INDEXEDDB_CACHE scope', () => {
    const html = renderToStaticMarkup(<SetoranPage />);

    expect(html).not.toContain('<div data-testid="admin-layout"><div data-origin="INDEXEDDB_CACHE">');
    expect(html).toContain('data-origin-static="true"');
    expect(html).toMatch(/<h1[^>]*data-origin-static="true"[^>]*>Pusat Pembayaran Anggota<\/h1>/);
    expect(html).toMatch(/<label[^>]*data-origin-static="true"[^>]*>Sampai Bulan<\/label>/);
    expect(html).toMatch(/<label[^>]*data-origin-static="true"[^>]*>Tahun<\/label>/);
  });
});
