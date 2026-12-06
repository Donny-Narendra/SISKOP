import { apiFetch } from '../lib/apiClient';
import { type Pengelola } from './koperasiService';
import { reassignTasksFromInactiveOperators } from './stockOpnameService';

export interface CreateUserData {
  email: string;
  password: string;
  nama: string;
  role: 'admin' | 'operator';
  can_access_pos?: boolean;
  can_access_opname?: boolean;
  opname_only?: boolean;
  restrictions?: string[];
}

export interface UpdateUserPayload {
  full_name?: string;
  nama?: string;
  role?: 'admin' | 'operator';
  is_active?: boolean;
  can_access_pos?: boolean;
  can_access_opname?: boolean;
  opname_only?: boolean;
  opname_only_login?: boolean;
  deactivation_reason?: string | null;
  password?: string;
  restrictions?: string[];
}

export interface ManagedUserRecord {
  id: string;
  email: string;
  full_name: string;
  nama: string;
  role: 'admin' | 'operator';
  is_active: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
  opname_only: boolean;
  deactivated_at: string | null;
  deactivation_reason: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  restrictions: string[];
}

export interface UserActivitySummary {
  salesCount: number;
  shiftsCount: number;
  opnameTasksCount: number;
  hasHistory: boolean;
}

function mapManagedUserToPengelola(u: ManagedUserRecord): Pengelola {
  return {
    id: u.id,
    nama: u.full_name || u.nama || u.email,
    email: u.email,
    role: u.role,
    is_active: u.is_active,
    can_access_pos: u.can_access_pos,
    can_access_opname: u.can_access_opname,
    opname_only_login: u.opname_only_login ?? u.opname_only,
    deactivated_at: u.deactivated_at,
    deactivation_reason: u.deactivation_reason,
    created_at: u.created_at,
  } as Pengelola;
}

/**
 * Mengambil seluruh daftar pengguna sistem dari Cloudflare D1 via /api/manage-users.
 */
export async function listUsers(): Promise<ManagedUserRecord[]> {
  const res = await apiFetch<{ users?: ManagedUserRecord[] }>('/api/manage-users', {
    method: 'GET',
  });
  return Array.isArray(res?.users) ? res.users : [];
}

/**
 * Mendaftarkan pengguna baru sistem melalui Cloudflare Pages Function `/api/manage-users`.
 */
export async function createSystemUser(
  data: CreateUserData
): Promise<{ success: boolean; user?: ManagedUserRecord; error?: string }> {
  try {
    const res = await apiFetch<{ success?: boolean; user?: ManagedUserRecord }>('/api/manage-users', {
      method: 'POST',
      body: JSON.stringify({
        action: 'createUser',
        email: data.email,
        password: data.password,
        full_name: data.nama,
        nama: data.nama,
        role: data.role,
        can_access_pos: data.can_access_pos,
        can_access_opname: data.can_access_opname,
        opname_only: data.opname_only,
        restrictions: data.restrictions,
      }),
    });

    return { success: true, user: res.user };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal mendaftarkan pengguna baru.',
    };
  }
}

export const createUser = createSystemUser;

/**
 * Memperbarui data profil, role, hak akses POS/Opname, status aktif, atau user_restrictions.
 */
export async function updateSystemUser(
  userId: string,
  payload: UpdateUserPayload
): Promise<{ success: boolean; user?: ManagedUserRecord; error?: string }> {
  try {
    const res = await apiFetch<{ success?: boolean; user?: ManagedUserRecord }>('/api/manage-users', {
      method: 'PUT',
      body: JSON.stringify({
        userId,
        ...payload,
      }),
    });

    return { success: true, user: res.user };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal memperbarui data pengguna.',
    };
  }
}

export const updateUser = updateSystemUser;

/**
 * Menghapus pengguna pengelola sistem secara permanen melalui `/api/manage-users`.
 */
export async function deleteSystemUser(
  userId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await apiFetch<{ success?: boolean }>(
      `/api/manage-users?id=${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
      }
    );
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal menghapus pengguna.',
    };
  }
}

export const deleteUser = deleteSystemUser;

/**
 * Mengubah hak akses / role pengguna pengelola sistem ('admin' <-> 'operator').
 */
export async function updateSystemUserRole(
  userId: string,
  newRole: 'admin' | 'operator'
): Promise<{ success: boolean; error?: string }> {
  try {
    await apiFetch<{ success?: boolean }>('/api/manage-users', {
      method: 'PUT',
      body: JSON.stringify({ userId, role: newRole }),
    });
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal memperbarui role pengguna.',
    };
  }
}

/**
 * Mengambil ringkasan jumlah transaksi POS, shift kasir, dan stock opname per pengelola.
 * Pada fase migrasi Cloudflare D1, mengembalikan peta kosong secara aman hingga API transaksi dimigrasi.
 */
export async function getUserActivitySummaryMap(): Promise<Record<string, UserActivitySummary>> {
  return {};
}

/**
 * Menonaktifkan akun staf (soft-deactivation) dan mencabut seluruh akses fitur POS/Opname.
 */
export async function deactivateSystemUser(
  userId: string,
  reason: string
): Promise<{
  success: boolean;
  reassignedCount?: number;
  returnedToQueueCount?: number;
  error?: string;
}> {
  try {
    await apiFetch<{ success?: boolean }>('/api/manage-users', {
      method: 'POST',
      body: JSON.stringify({
        action: 'deactivateUser',
        userId,
        reason: reason.trim() || null,
      }),
    });

    let reassignedCount = 0;
    let returnedToQueueCount = 0;
    try {
      const handover = await reassignTasksFromInactiveOperators();
      reassignedCount = handover.reassignedCount;
      returnedToQueueCount = handover.returnedToQueueCount;
    } catch {
      // Auto-handover opsional bila modul stock opname belum terhubung ke D1
    }

    return { success: true, reassignedCount, returnedToQueueCount };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal menonaktifkan akun pengguna.',
    };
  }
}

/**
 * Mengaktifkan kembali akun staf yang sebelumnya dinonaktifkan.
 */
export async function reactivateSystemUser(
  userId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await apiFetch<{ success?: boolean }>('/api/manage-users', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reactivateUser',
        userId,
      }),
    });
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal mengaktifkan kembali akun pengguna.',
    };
  }
}

/**
 * Mengambil daftar pengelola beserta alamat email login lengkap dari Cloudflare D1 `/api/manage-users`.
 */
export async function getPengelolaWithEmails(): Promise<Pengelola[]> {
  const users = await listUsers();
  return users.map(mapManagedUserToPengelola);
}

/**
 * Mengganti / mereset kata sandi akun pengguna sistem oleh Admin aktif melalui `/api/manage-users`.
 */
export async function resetSystemUserPassword(
  userId: string,
  newPassword: string
): Promise<{ success: boolean; message?: string; error?: string }> {
  const cleanPassword = newPassword.trim();
  if (cleanPassword.length < 6) {
    return {
      success: false,
      error: 'Kata sandi baru minimal harus terdiri dari 6 karakter.',
    };
  }

  try {
    await apiFetch<{ success?: boolean }>('/api/manage-users', {
      method: 'POST',
      body: JSON.stringify({
        action: 'resetPassword',
        userId,
        newPassword: cleanPassword,
      }),
    });

    return {
      success: true,
      message: 'Kata sandi berhasil diperbarui.',
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Gagal mengganti kata sandi pengguna.',
    };
  }
}
