import { ApiError, apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

export interface POSSettings {
  id?: number;
  max_hold_duration_minutes: number;
  allow_negative_stock: boolean;
  member_discount_percentage: number;
  receipt_paper_size?: '58mm' | '80mm';
  daily_opname_quota?: number;
  updated_at?: string;
}

export const DEFAULT_POS_SETTINGS: POSSettings = {
  id: 1,
  max_hold_duration_minutes: 120, // 2 jam default
  allow_negative_stock: false,
  member_discount_percentage: 5.0,
  receipt_paper_size: '80mm',
  daily_opname_quota: 15,
};

export function normalizeDailyOpnameQuota(value: unknown): number {
  const parsed = Math.round(Number(value));
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_POS_SETTINGS.daily_opname_quota || 15;
  }
  return Math.min(200, Math.max(1, parsed));
}

export const POS_SETTINGS_STORAGE_KEY = 'simkop_pos_settings';

// In-memory cache for ultra-fast access in POS hot paths
let cachedSettings: POSSettings | null = null;

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch (err) {
    console.warn('Storage not accessible:', err);
  }
  return null;
}

function normalizePosSettings(
  data: Partial<POSSettings> & Record<string, any>,
  fallback: POSSettings = DEFAULT_POS_SETTINGS
): POSSettings {
  const rawHold = Number(data.max_hold_duration_minutes);
  const rawDiscount = data.member_discount_percentage;
  return {
    id: Number(data.id ?? fallback.id ?? 1),
    max_hold_duration_minutes:
      Number.isFinite(rawHold) && rawHold > 0
        ? Math.round(rawHold)
        : fallback.max_hold_duration_minutes,
    allow_negative_stock:
      data.allow_negative_stock !== undefined && data.allow_negative_stock !== null
        ? typeof data.allow_negative_stock === 'number'
          ? data.allow_negative_stock !== 0
          : Boolean(data.allow_negative_stock)
        : fallback.allow_negative_stock,
    member_discount_percentage:
      rawDiscount !== undefined && rawDiscount !== null && !Number.isNaN(Number(rawDiscount))
        ? Number(rawDiscount)
        : fallback.member_discount_percentage,
    receipt_paper_size:
      data.receipt_paper_size === '58mm' || data.receipt_paper_size === '80mm'
        ? data.receipt_paper_size
        : fallback.receipt_paper_size || '80mm',
    daily_opname_quota: normalizeDailyOpnameQuota(
      data.daily_opname_quota ?? fallback.daily_opname_quota
    ),
    updated_at: data.updated_at ?? fallback.updated_at,
  };
}

/**
 * Read settings from local browser storage
 */
export function getStoredLocalSettings(): POSSettings | null {
  try {
    const storage = getStorage();
    if (storage) {
      const stored = storage.getItem(POS_SETTINGS_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<POSSettings>;
        return normalizePosSettings(parsed, DEFAULT_POS_SETTINGS);
      }
    }
  } catch (err) {
    console.warn('Gagal membaca pos_settings dari localStorage:', err);
  }
  return null;
}

/**
 * Persist settings to local browser storage
 */
export function saveStoredLocalSettings(settings: POSSettings): void {
  try {
    const storage = getStorage();
    if (storage) {
      storage.setItem(POS_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    }
  } catch (err) {
    console.warn('Gagal menyimpan pos_settings ke localStorage:', err);
  }
}

/**
 * Clear in-memory cache (primarily for tests)
 */
export function clearSettingsCache(): void {
  cachedSettings = null;
}

/**
 * Mengambil pengaturan POS dari `GET /api/pos/settings` (Cloudflare D1)
 * dengan cache in-memory dan fallback aman ke localStorage / nilai default.
 */
export async function getPosSettings(forceRefresh: boolean = false): Promise<POSSettings> {
  if (!forceRefresh && cachedSettings) {
    return cachedSettings;
  }

  try {
    const res = await apiFetch<{ settings?: Record<string, any> }>('/api/pos/settings', {
      method: 'GET',
    });

    if (res?.settings) {
      cachedSettings = normalizePosSettings(res.settings, DEFAULT_POS_SETTINGS);
      saveStoredLocalSettings(cachedSettings);
      return cachedSettings;
    }
  } catch (err: any) {
    if (!(err instanceof ApiError && err.status === 401)) {
      console.warn(
        'Could not fetch pos_settings from API, using localStorage/default fallback:',
        err?.message || err
      );
    }
  }

  const local = getStoredLocalSettings();
  cachedSettings = local || { ...DEFAULT_POS_SETTINGS };
  return cachedSettings;
}

/**
 * Memperbarui pengaturan POS melalui `PUT /api/pos/settings` (Cloudflare D1)
 * serta menyinkronkan ke cache in-memory dan localStorage.
 */
export async function updatePosSettings(
  settings: Partial<POSSettings>
): Promise<{ success: boolean; data: POSSettings; isLocalFallback?: boolean; error?: string }> {
  const current = await getPosSettings();
  const merged: POSSettings = {
    ...current,
    ...settings,
    id: 1,
    allow_negative_stock:
      settings.allow_negative_stock !== undefined
        ? Boolean(settings.allow_negative_stock)
        : current.allow_negative_stock,
    member_discount_percentage:
      settings.member_discount_percentage !== undefined &&
      settings.member_discount_percentage !== null
        ? Number(settings.member_discount_percentage)
        : current.member_discount_percentage,
    receipt_paper_size:
      settings.receipt_paper_size === '58mm' || settings.receipt_paper_size === '80mm'
        ? settings.receipt_paper_size
        : current.receipt_paper_size,
    daily_opname_quota:
      settings.daily_opname_quota !== undefined && settings.daily_opname_quota !== null
        ? normalizeDailyOpnameQuota(settings.daily_opname_quota)
        : normalizeDailyOpnameQuota(current.daily_opname_quota),
    updated_at: new Date().toISOString(),
  };

  saveStoredLocalSettings(merged);
  cachedSettings = merged;

  try {
    const res = await apiFetch<{ success?: boolean; settings?: Record<string, any> }>(
      '/api/pos/settings',
      {
        method: 'PUT',
        body: JSON.stringify({
          max_hold_duration_minutes: merged.max_hold_duration_minutes,
          allow_negative_stock: merged.allow_negative_stock,
          member_discount_percentage: merged.member_discount_percentage,
          receipt_paper_size: merged.receipt_paper_size,
          daily_opname_quota: merged.daily_opname_quota,
        }),
      }
    );

    const updatedData = res?.settings
      ? normalizePosSettings(res.settings, merged)
      : merged;

    saveStoredLocalSettings(updatedData);
    cachedSettings = updatedData;

    return {
      success: true,
      data: updatedData,
      isLocalFallback: false,
    };
  } catch (err: any) {
    console.warn('API updatePosSettings error:', err?.message || err);
    return {
      success: false,
      data: merged,
      error: err?.message || 'Gagal menyimpan pengaturan ke database',
    };
  }
}

/**
 * Membersihkan transaksi pending (`parked_notes` / `sales` berstatus `parked`)
 * yang sudah kadaluwarsa dan mengembalikan stok produk via `POST /api/pos/settings`.
 */
export async function cleanupExpiredParkedSales(): Promise<{
  success: boolean;
  cleanedCount: number;
  error?: string;
}> {
  try {
    const res = await apiFetch<{
      success?: boolean;
      cleaned_count?: number;
      cleanedCount?: number;
      error?: string;
    }>('/api/pos/settings', {
      method: 'POST',
      body: JSON.stringify({ action: 'cleanup_expired' }),
    });

    const rawCount = res?.cleaned_count ?? res?.cleanedCount ?? 0;
    const cleanedCount = Number.isFinite(Number(rawCount)) ? Number(rawCount) : 0;

    if (res?.success !== false && cleanedCount > 0) {
      await invalidateMasterCache('products');
    }

    return {
      success: res?.success !== false,
      cleanedCount,
    };
  } catch (err: any) {
    console.warn('cleanupExpiredParkedSales API error:', err?.message || err);
    return {
      success: false,
      cleanedCount: 0,
      error: err?.message || 'Gagal menjalankan pembersihan transaksi kadaluwarsa',
    };
  }
}

function clearLocalPosCache(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem('simkop_active_shift_id');
    localStorage.removeItem('simkop_active_shift_data');
    localStorage.removeItem('simkop_pos_cart');
  } catch (_) {}
}

/**
 * Reset all POS sales, shifts, purchase invoices, and return history via atomic D1 batch
 * on `POST /api/pos/settings` (`action: 'reset_history'`).
 * Products catalog and stock quantity are preserved untouched.
 */
export async function resetPosTransactionsHistory(): Promise<{
  success: boolean;
  deleted_sales?: number;
  deleted_purchases?: number;
  deleted_returns?: number;
  message: string;
}> {
  try {
    const res = await apiFetch<{
      success?: boolean;
      deleted_sales?: number;
      deleted_purchases?: number;
      deleted_returns?: number;
      message?: string;
    }>('/api/pos/settings', {
      method: 'POST',
      body: JSON.stringify({ action: 'reset_history' }),
    });

    clearLocalPosCache();

    return {
      success: res?.success !== false,
      deleted_sales: res?.deleted_sales,
      deleted_purchases: res?.deleted_purchases,
      deleted_returns: res?.deleted_returns,
      message:
        res?.message ||
        'Seluruh riwayat transaksi kasir, pembelian, dan retur berhasil dikosongkan. Stok produk tetap utuh.',
    };
  } catch (err: any) {
    console.error('Gagal mereset transaksi kasir:', err);
    throw new Error(err?.message || 'Gagal mereset transaksi kasir');
  }
}
