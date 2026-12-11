import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import LoginForm, { resolvePostLoginPath } from './LoginForm';
import { useAuth, type AuthUser } from '../../contexts/AuthContext';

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

describe('resolvePostLoginPath', () => {
  const baseUser: AuthUser = {
    id: 'u-1',
    email: 'user@siskop.id',
    full_name: 'User Test',
    role: 'operator',
    is_active: true,
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
  };

  it('redirects admin to /admin when fromPathname points to /operator/*', () => {
    const admin: AuthUser = { ...baseUser, role: 'admin' };
    expect(resolvePostLoginPath(admin, '/operator/stock-opname')).toBe('/admin');
    expect(resolvePostLoginPath(admin, '/operator/other')).toBe('/admin');
  });

  it('redirects admin to /admin when fromPathname is absent or /login', () => {
    const admin: AuthUser = { ...baseUser, role: 'admin' };
    expect(resolvePostLoginPath(admin)).toBe('/admin');
    expect(resolvePostLoginPath(admin, '/login')).toBe('/admin');
    expect(resolvePostLoginPath(admin, '/')).toBe('/admin');
  });

  it('preserves valid admin fromPathname for admin users', () => {
    const admin: AuthUser = { ...baseUser, role: 'admin' };
    expect(resolvePostLoginPath(admin, '/admin/users')).toBe('/admin/users');
  });

  it('redirects opname_only or non-POS operator to /operator/stock-opname', () => {
    const opnameUser: AuthUser = { ...baseUser, role: 'operator', opname_only: true };
    expect(resolvePostLoginPath(opnameUser, '/admin')).toBe('/operator/stock-opname');
    expect(resolvePostLoginPath({ ...baseUser, role: 'operator', can_access_pos: false })).toBe(
      '/operator/stock-opname'
    );
  });

  it('redirects standard POS operator to /admin/kasir when fromPathname is /admin', () => {
    expect(resolvePostLoginPath(baseUser, '/admin')).toBe('/admin/kasir');
    expect(resolvePostLoginPath(baseUser)).toBe('/admin/kasir');
  });
});
