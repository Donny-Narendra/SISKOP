import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../../lib/apiClient';
import SetoranPage, { fetchSyncedActiveSetoranMembers } from './SetoranPage';

const { mockGetSyncedActiveMembers } = vi.hoisted(() => ({
  mockGetSyncedActiveMembers: vi.fn(),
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
    getSyncedActiveMembers: mockGetSyncedActiveMembers,
  };
});

describe('SetoranPage - Synced Member Cache & Manual Refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSyncedActiveMembers.mockResolvedValue([
      {
        id: 'm-1',
        nomor_referensi: 'REF-001',
        nrp: '88010023',
        nama: 'Budi Santoso',
        satker: 'POLRES METRO',
        status: 'aktif',
        membership_status: 'ACTIVE',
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

  it('delegates fetchSyncedActiveSetoranMembers() and forceRefresh to getSyncedActiveMembers without direct /api/members calls', async () => {
    const initialMembers = await fetchSyncedActiveSetoranMembers();
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(1, { forceRefresh: undefined });
    expect(initialMembers).toHaveLength(1);
    expect(initialMembers[0].nama).toBe('Budi Santoso');

    const refreshedMembers = await fetchSyncedActiveSetoranMembers({ forceRefresh: true });
    expect(mockGetSyncedActiveMembers).toHaveBeenNthCalledWith(2, { forceRefresh: true });
    expect(refreshedMembers).toHaveLength(1);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
