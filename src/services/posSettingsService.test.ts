import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getPosSettings,
  updatePosSettings,
  getStoredLocalSettings,
  clearSettingsCache,
  cleanupExpiredParkedSales,
  resetPosTransactionsHistory,
  DEFAULT_POS_SETTINGS,
  POS_SETTINGS_STORAGE_KEY,
} from './posSettingsService';
import { apiFetch, ApiError } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    data?: unknown;
    constructor(status: number, message: string, data?: unknown) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.data = data;
    }
  },
}));

// Mock localStorage for test environment
const mockStorage: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => mockStorage[key] || null),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = value.toString();
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    for (const key in mockStorage) {
      delete mockStorage[key];
    }
  }),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('posSettingsService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    clearSettingsCache();
  });

  it('should have DEFAULT_POS_SETTINGS with 5.0% member discount', () => {
    expect(DEFAULT_POS_SETTINGS.member_discount_percentage).toBe(5.0);
  });

  it('should have DEFAULT_POS_SETTINGS with 80mm receipt paper size', () => {
    expect(DEFAULT_POS_SETTINGS.receipt_paper_size).toBe('80mm');
  });

  it('should return default receipt_paper_size 80mm when fallback to default', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new ApiError(500, 'Database unavailable'));

    const settings = await getPosSettings(true);
    expect(settings.receipt_paper_size).toBe('80mm');
    expect(apiFetch).toHaveBeenCalledWith('/api/pos/settings', { method: 'GET' });
  });

  it('should read stored receipt_paper_size 58mm from localStorage', async () => {
    mockStorage[POS_SETTINGS_STORAGE_KEY] = JSON.stringify({
      id: 1,
      max_hold_duration_minutes: 60,
      allow_negative_stock: true,
      member_discount_percentage: 5.0,
      receipt_paper_size: '58mm',
    });

    const localSettings = getStoredLocalSettings();
    expect(localSettings?.receipt_paper_size).toBe('58mm');

    vi.mocked(apiFetch).mockRejectedValue(new ApiError(503, 'Service unavailable'));

    const settings = await getPosSettings(true);
    expect(settings.receipt_paper_size).toBe('58mm');
  });

  it('should fallback to 80mm if invalid receipt_paper_size is in localStorage', () => {
    mockStorage[POS_SETTINGS_STORAGE_KEY] = JSON.stringify({
      id: 1,
      receipt_paper_size: 'invalid-size',
    });

    const localSettings = getStoredLocalSettings();
    expect(localSettings?.receipt_paper_size).toBe('80mm');
  });

  it('should update receipt_paper_size to 58mm in localStorage and D1 PUT /api/pos/settings payload', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ settings: { ...DEFAULT_POS_SETTINGS } })
      .mockResolvedValueOnce({
        success: true,
        settings: {
          ...DEFAULT_POS_SETTINGS,
          receipt_paper_size: '58mm',
        },
      });

    const result = await updatePosSettings({ receipt_paper_size: '58mm' });
    expect(result.success).toBe(true);
    expect(result.isLocalFallback).toBe(false);
    expect(result.data.receipt_paper_size).toBe('58mm');

    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      '/api/pos/settings',
      expect.objectContaining({
        method: 'PUT',
        body: expect.any(String),
      })
    );

    const putCall = vi.mocked(apiFetch).mock.calls[1];
    const parsedBody = JSON.parse(String((putCall[1] as RequestInit).body));
    expect(parsedBody).toEqual(
      expect.objectContaining({
        receipt_paper_size: '58mm',
      })
    );

    const saved = JSON.parse(mockStorage[POS_SETTINGS_STORAGE_KEY]);
    expect(saved.receipt_paper_size).toBe('58mm');
  });

  it('should return default POS settings when API fails and localStorage is empty', async () => {
    vi.mocked(apiFetch).mockRejectedValue(new Error('Network error'));

    const settings = await getPosSettings(true);
    expect(settings.max_hold_duration_minutes).toBe(DEFAULT_POS_SETTINGS.max_hold_duration_minutes);
    expect(settings.allow_negative_stock).toBe(DEFAULT_POS_SETTINGS.allow_negative_stock);
    expect(settings.member_discount_percentage).toBe(DEFAULT_POS_SETTINGS.member_discount_percentage);
    expect(settings.member_discount_percentage).toBe(5.0);
  });

  it('should return stored localStorage settings when API fails but localStorage has data', async () => {
    mockStorage[POS_SETTINGS_STORAGE_KEY] = JSON.stringify({
      id: 1,
      max_hold_duration_minutes: 60,
      allow_negative_stock: true,
      member_discount_percentage: 7.5,
    });

    vi.mocked(apiFetch).mockRejectedValue(new ApiError(500, 'Server error'));

    const settings = await getPosSettings(true);
    expect(settings.max_hold_duration_minutes).toBe(60);
    expect(settings.allow_negative_stock).toBe(true);
    expect(settings.member_discount_percentage).toBe(7.5);
  });

  it('should return D1 API settings and sync to localStorage when GET /api/pos/settings succeeds', async () => {
    const mockData = {
      id: 1,
      max_hold_duration_minutes: 240,
      allow_negative_stock: false,
      member_discount_percentage: 8.0,
      receipt_paper_size: '80mm',
      daily_opname_quota: 25,
      updated_at: '2026-10-28T00:00:00Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ settings: mockData });

    const settings = await getPosSettings(true);
    expect(settings.max_hold_duration_minutes).toBe(240);
    expect(settings.allow_negative_stock).toBe(false);
    expect(settings.member_discount_percentage).toBe(8.0);
    expect(settings.daily_opname_quota).toBe(25);
    expect(mockStorage[POS_SETTINGS_STORAGE_KEY]).toBeDefined();
    const stored = JSON.parse(mockStorage[POS_SETTINGS_STORAGE_KEY]);
    expect(stored.member_discount_percentage).toBe(8.0);

    // Subsequent call without forceRefresh should hit in-memory cache
    const cached = await getPosSettings(false);
    expect(cached.member_discount_percentage).toBe(8.0);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('should send member_discount_percentage to PUT /api/pos/settings payload when updating settings', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ settings: { ...DEFAULT_POS_SETTINGS } })
      .mockResolvedValueOnce({
        success: true,
        settings: {
          ...DEFAULT_POS_SETTINGS,
          member_discount_percentage: 10.0,
        },
      });

    const result = await updatePosSettings({ member_discount_percentage: 10.0 });
    expect(result.success).toBe(true);
    expect(result.data.member_discount_percentage).toBe(10.0);

    const putCall = vi.mocked(apiFetch).mock.calls[1];
    const parsedBody = JSON.parse(String((putCall[1] as RequestInit).body));
    expect(parsedBody).toEqual(
      expect.objectContaining({
        member_discount_percentage: 10.0,
      })
    );

    const saved = JSON.parse(mockStorage[POS_SETTINGS_STORAGE_KEY]);
    expect(saved.member_discount_percentage).toBe(10.0);
  });

  it('should return error and keep localStorage copy when PUT /api/pos/settings fails', async () => {
    vi.mocked(apiFetch)
      .mockRejectedValueOnce(new Error('Offline'))
      .mockRejectedValueOnce(new ApiError(500, 'Gagal menyimpan ke D1'));

    const result = await updatePosSettings({ max_hold_duration_minutes: 45 });
    expect(result.success).toBe(false);
    expect(result.error).toBe('Gagal menyimpan ke D1');
    expect(result.data.max_hold_duration_minutes).toBe(45);

    const saved = JSON.parse(mockStorage[POS_SETTINGS_STORAGE_KEY]);
    expect(saved.max_hold_duration_minutes).toBe(45);
  });

  it('should successfully execute cleanupExpiredParkedSales via POST /api/pos/settings', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      cleaned_count: 3,
    });

    const result = await cleanupExpiredParkedSales();
    expect(result.success).toBe(true);
    expect(result.cleanedCount).toBe(3);
    expect(apiFetch).toHaveBeenCalledWith('/api/pos/settings', {
      method: 'POST',
      body: JSON.stringify({ action: 'cleanup_expired' }),
    });
  });

  it('should return error result when cleanupExpiredParkedSales API fails', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Cleanup failed'));

    const result = await cleanupExpiredParkedSales();
    expect(result.success).toBe(false);
    expect(result.cleanedCount).toBe(0);
    expect(result.error).toBe('Cleanup failed');
  });

  describe('resetPosTransactionsHistory', () => {
    it('should call POST /api/pos/settings with action reset_history and clear active shift localStorage', async () => {
      const mockResult = {
        success: true,
        deleted_sales: 10,
        deleted_purchases: 5,
        deleted_returns: 2,
        message:
          'Seluruh riwayat penjualan, shift kasir, pembelian, dan retur barang berhasil dikosongkan. Stok barang tetap utuh.',
      };

      vi.mocked(apiFetch).mockResolvedValueOnce(mockResult);

      localStorageMock.setItem('simkop_active_shift_id', 'shift-123');
      localStorageMock.setItem('simkop_active_shift_data', JSON.stringify({ id: 'shift-123' }));
      localStorageMock.setItem('simkop_pos_cart', JSON.stringify([{ id: 'p-1' }]));

      const result = await resetPosTransactionsHistory();

      expect(apiFetch).toHaveBeenCalledWith('/api/pos/settings', {
        method: 'POST',
        body: JSON.stringify({ action: 'reset_history' }),
      });
      expect(result).toEqual(mockResult);
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('simkop_active_shift_id');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('simkop_active_shift_data');
      expect(localStorageMock.removeItem).toHaveBeenCalledWith('simkop_pos_cart');
    });

    it('should throw an error when reset_history API call fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(403, 'Forbidden: Hanya admin yang diizinkan mengakses sumber daya ini.')
      );

      await expect(resetPosTransactionsHistory()).rejects.toThrow(
        'Forbidden: Hanya admin yang diizinkan mengakses sumber daya ini.'
      );
    });
  });
});
