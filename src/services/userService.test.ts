import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  createSystemUser,
  createUser,
  deactivateSystemUser,
  deleteSystemUser,
  deleteUser,
  getPengelolaWithEmails,
  getUserActivitySummaryMap,
  listUsers,
  reactivateSystemUser,
  resetSystemUserPassword,
  updateSystemUser,
  updateSystemUserRole,
  updateUser,
} from './userService';
import { apiFetch } from '../lib/apiClient';
import { reassignTasksFromInactiveOperators } from './stockOpnameService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('./stockOpnameService', () => ({
  reassignTasksFromInactiveOperators: vi.fn(),
}));

describe('userService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('listUsers & getPengelolaWithEmails', () => {
    it('listUsers mengambil daftar user dari GET /api/manage-users', async () => {
      const mockUsers = [
        {
          id: 'u-1',
          email: 'kasir@simkop.pages.dev',
          full_name: 'Kasir Satu',
          nama: 'Kasir Satu',
          role: 'operator' as const,
          is_active: true,
          can_access_pos: true,
          can_access_opname: false,
          opname_only_login: false,
          opname_only: false,
          deactivated_at: null,
          deactivation_reason: null,
          last_login_at: null,
          created_at: '2026-11-01T00:00:00Z',
          updated_at: '2026-11-01T00:00:00Z',
          restrictions: [],
        },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ users: mockUsers });

      const users = await listUsers();
      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', { method: 'GET' });
      expect(users).toEqual(mockUsers);
    });

    it('getPengelolaWithEmails memetakan daftar pengguna sistem ke format Pengelola dengan email lengkap', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        users: [
          {
            id: 'u-1',
            email: 'kasir@simkop.pages.dev',
            full_name: 'Kasir Utama',
            nama: 'Kasir',
            role: 'operator',
            is_active: true,
            can_access_pos: true,
            can_access_opname: false,
            opname_only: false,
            deactivated_at: null,
            deactivation_reason: null,
            created_at: '2026-11-01T00:00:00Z',
          },
          {
            id: 'u-2',
            email: 'opname@gmail.com',
            full_name: '',
            nama: '',
            role: 'operator',
            is_active: true,
            can_access_pos: false,
            can_access_opname: true,
            opname_only: true,
            deactivated_at: null,
            deactivation_reason: null,
            created_at: '2026-11-02T00:00:00Z',
          },
        ],
      });

      const list = await getPengelolaWithEmails();

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', { method: 'GET' });
      expect(list).toHaveLength(2);
      expect(list[0]).toMatchObject({
        id: 'u-1',
        nama: 'Kasir Utama',
        email: 'kasir@simkop.pages.dev',
        role: 'operator',
        is_active: true,
        can_access_pos: true,
        opname_only_login: false,
      });
      expect(list[1]).toMatchObject({
        id: 'u-2',
        nama: 'opname@gmail.com',
        email: 'opname@gmail.com',
        can_access_opname: true,
        opname_only_login: true,
      });
    });
  });

  describe('createSystemUser', () => {
    it('berhasil membuat user melalui POST /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        user: { id: 'u-1', email: 'staff@koperasi.com', nama: 'Staff Baru', role: 'operator' },
      });

      const result = await createSystemUser({
        email: 'staff@koperasi.com',
        password: 'password123',
        nama: 'Staff Baru',
        role: 'operator',
        can_access_pos: true,
        can_access_opname: false,
        opname_only: false,
        restrictions: ['no_delete'],
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'POST',
        body: JSON.stringify({
          action: 'createUser',
          email: 'staff@koperasi.com',
          password: 'password123',
          full_name: 'Staff Baru',
          nama: 'Staff Baru',
          role: 'operator',
          can_access_pos: true,
          can_access_opname: false,
          opname_only: false,
          restrictions: ['no_delete'],
        }),
      });
      expect(result.success).toBe(true);
      expect(result.user?.id).toBe('u-1');
      expect(createUser).toBe(createSystemUser);
    });

    it('mengembalikan error jika endpoint mengembalikan error (misal email duplikat)', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Email sudah terdaftar di sistem.'));

      const result = await createSystemUser({
        email: 'existing@koperasi.com',
        password: 'password123',
        nama: 'Existing User',
        role: 'operator',
      });

      expect(result).toEqual({
        success: false,
        error: 'Email sudah terdaftar di sistem.',
      });
    });
  });

  describe('updateSystemUser & updateSystemUserRole', () => {
    it('memperbarui data user melalui PUT /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        user: { id: 'user-1', role: 'admin', full_name: 'Admin Baru' },
      });

      const res = await updateSystemUser('user-1', {
        full_name: 'Admin Baru',
        role: 'admin',
        restrictions: [],
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'PUT',
        body: JSON.stringify({
          userId: 'user-1',
          full_name: 'Admin Baru',
          role: 'admin',
          restrictions: [],
        }),
      });
      expect(res.success).toBe(true);
      expect(res.user?.role).toBe('admin');
      expect(updateUser).toBe(updateSystemUser);
    });

    it('berhasil memperbarui role melalui PUT /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const result = await updateSystemUserRole('user-1', 'admin');

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'PUT',
        body: JSON.stringify({ userId: 'user-1', role: 'admin' }),
      });
      expect(result).toEqual({ success: true });
    });
  });

  describe('deleteSystemUser', () => {
    it('berhasil menghapus user melalui DELETE /api/manage-users?id=...', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const result = await deleteSystemUser('target/user id');

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users?id=target%2Fuser%20id', {
        method: 'DELETE',
      });
      expect(result).toEqual({ success: true });
      expect(deleteUser).toBe(deleteSystemUser);
    });

    it('mengembalikan error jika admin mencoba menghapus dirinya sendiri', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new Error('Tidak dapat menghapus akun admin yang sedang Anda gunakan.')
      );

      const result = await deleteSystemUser('self-id');

      expect(result.success).toBe(false);
      expect(result.error).toContain('Tidak dapat menghapus akun admin');
    });
  });

  describe('deactivateSystemUser & reactivateSystemUser', () => {
    it('menonaktifkan user via POST /api/manage-users dan memicu handover tugas opname', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });
      vi.mocked(reassignTasksFromInactiveOperators).mockResolvedValueOnce({
        reassignedCount: 3,
        returnedToQueueCount: 1,
      });

      const result = await deactivateSystemUser('op-1', '  Resign  ');

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'POST',
        body: JSON.stringify({
          action: 'deactivateUser',
          userId: 'op-1',
          reason: 'Resign',
        }),
      });
      expect(reassignTasksFromInactiveOperators).toHaveBeenCalledTimes(1);
      expect(result).toEqual({
        success: true,
        reassignedCount: 3,
        returnedToQueueCount: 1,
      });
    });

    it('tetap sukses meski auto-handover stock opname gagal', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });
      vi.mocked(reassignTasksFromInactiveOperators).mockRejectedValueOnce(new Error('Opname offline'));

      const result = await deactivateSystemUser('op-1', '');

      expect(result).toEqual({
        success: true,
        reassignedCount: 0,
        returnedToQueueCount: 0,
      });
    });

    it('mengaktifkan kembali user via POST /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const result = await reactivateSystemUser('op-1');

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'POST',
        body: JSON.stringify({
          action: 'reactivateUser',
          userId: 'op-1',
        }),
      });
      expect(result).toEqual({ success: true });
    });
  });

  describe('getUserActivitySummaryMap', () => {
    it('mengembalikan peta kosong secara aman pada fase migrasi D1', async () => {
      const map = await getUserActivitySummaryMap();
      expect(map).toEqual({});
      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  describe('resetSystemUserPassword', () => {
    it('berhasil mereset password melalui POST /api/manage-users', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

      const res = await resetSystemUserPassword('u-kasir', '  Kasir#1234  ');

      expect(apiFetch).toHaveBeenCalledWith('/api/manage-users', {
        method: 'POST',
        body: JSON.stringify({
          action: 'resetPassword',
          userId: 'u-kasir',
          newPassword: 'Kasir#1234',
        }),
      });
      expect(res).toEqual({
        success: true,
        message: 'Kata sandi berhasil diperbarui.',
      });
    });

    it('menolak password kurang dari 6 karakter sebelum memanggil apiFetch', async () => {
      const res = await resetSystemUserPassword('u-kasir', ' 12345 ');

      expect(apiFetch).not.toHaveBeenCalled();
      expect(res.success).toBe(false);
      expect(res.error).toContain('minimal harus terdiri dari 6 karakter');
    });

    it('mengembalikan pesan error jika API mengembalikan error', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new Error('Akses ditolak: Hanya Admin yang dapat mengganti kata sandi pengguna.')
      );

      const res = await resetSystemUserPassword('u-kasir', 'Kasir#1234');

      expect(res.success).toBe(false);
      expect(res.error).toContain('Akses ditolak');
    });
  });
});
