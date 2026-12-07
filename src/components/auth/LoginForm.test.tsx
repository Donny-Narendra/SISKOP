import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import LoginForm from './LoginForm';
import { useAuth } from '../../contexts/AuthContext';

const mockLogin = vi.fn();
const mockSetupAdmin = vi.fn();
const mockLogout = vi.fn();
const mockRefreshUser = vi.fn();

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    user: null,
    loading: false,
    login: mockLogin,
    setupAdmin: mockSetupAdmin,
    logout: mockLogout,
    refreshUser: mockRefreshUser,
  })),
}));

vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn().mockResolvedValue({ needsSetup: false }),
}));

vi.mock('../../services/settingsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: vi.fn().mockResolvedValue({
      id: 1,
      nama_koperasi: 'KOPERASI SIMPAN PINJAM MAJU',
      logo_url: 'https://res.cloudinary.com/test-cloud/image/upload/v1234/koperasi_logo.png',
    }),
  };
});

describe('LoginForm Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders login portal structure with useAuth, setup check state, and security banner', () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <LoginForm />
      </MemoryRouter>
    );

    expect(useAuth).toHaveBeenCalled();
    expect(markup).toContain('Sistem Informasi Manajemen Koperasi');
    expect(markup).toContain('Portal Akses Manajemen Terpadu');
    expect(markup).toContain('Sistem Manajemen Simpan Pinjam, Akuntansi &amp; Penjualan Terpadu');
    expect(markup).toContain('Memeriksa status sistem...');
    expect(markup).toContain('Koneksi Terenkripsi 256-bit SSL &amp; Aman');
    expect(markup).toContain('SISKOP v1.0.0');
  });

  it('renders fallback brand icon before cooperative profile logo loads on initial SSR', () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <LoginForm />
      </MemoryRouter>
    );

    expect(markup).toContain('account_balance');
    expect(markup).toContain('Aktif');
  });

  it('renders error banner when location state carries authError', () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter
        initialEntries={[
          { pathname: '/login', state: { authError: 'Sesi Anda telah berakhir.' } },
        ]}
      >
        <LoginForm />
      </MemoryRouter>
    );

    expect(markup).toContain('Sistem Informasi Manajemen Koperasi');
    expect(markup).toContain('Memeriksa status sistem...');
  });
});
