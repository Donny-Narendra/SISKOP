import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getKoperasiProfile,
  updateKoperasiProfile,
  clearProfileCache,
  DEFAULT_KOPERASI_PROFILE,
  KOPERASI_PROFILE_STORAGE_KEY,
  getLoanSettings,
  updateLoanSettings,
  DEFAULT_MIN_REMAINING_THP,
  DEFAULT_RAT_NOTES,
} from './settingsService';
import {
  loanService,
  getLoanSettings as loanGetLoanSettings,
  updateLoanSettings as loanUpdateLoanSettings,
} from './loanService';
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

describe('settingsService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    clearProfileCache();
  });

  it('should return default profile when API query fails and localStorage is empty', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Database unavailable'));

    const profile = await getKoperasiProfile(true);
    expect(profile.nama_koperasi).toBe(DEFAULT_KOPERASI_PROFILE.nama_koperasi);
    expect(profile.alamat).toBe(DEFAULT_KOPERASI_PROFILE.alamat);
    expect(profile.terminal_name).toBe(DEFAULT_KOPERASI_PROFILE.terminal_name);
    expect(apiFetch).toHaveBeenCalledWith('/api/settings', { method: 'GET' });
  });

  it('should return stored localStorage profile when API fails but localStorage has data', async () => {
    mockStorage[KOPERASI_PROFILE_STORAGE_KEY] = JSON.stringify({
      nama_koperasi: 'KOPERASI PRIMKOPPOL NGAWI',
      alamat: 'Jl. Jaksa Agung Suprapto No. 10',
      telepon: '0812345678',
      terminal_name: 'POS-01',
      footer_notes: 'Terima kasih',
    });

    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(503, 'Service unavailable'));

    const profile = await getKoperasiProfile(true);
    expect(profile.nama_koperasi).toBe('KOPERASI PRIMKOPPOL NGAWI');
    expect(profile.alamat).toBe('Jl. Jaksa Agung Suprapto No. 10');
  });

  it('should return stored profile when API returns data and sync it to localStorage', async () => {
    const mockData = {
      id: 1,
      nama_koperasi: 'KOPERASI KARYAWAN PT MAJU',
      alamat: 'Jl. Sudirman Kav 20, Jakarta Selatan',
      telepon: '(021) 1234567',
      terminal_name: 'POS Terminal 02',
      footer_notes: 'Terima kasih telah berbelanja!',
      updated_at: '2026-10-28T00:00:00Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ settings: mockData });

    const profile = await getKoperasiProfile(true);
    expect(profile.nama_koperasi).toBe('KOPERASI KARYAWAN PT MAJU');
    expect(profile.alamat).toBe('Jl. Sudirman Kav 20, Jakarta Selatan');
    expect(profile.terminal_name).toBe('POS Terminal 02');

    // Check localStorage was synced
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      KOPERASI_PROFILE_STORAGE_KEY,
      expect.stringContaining('KOPERASI KARYAWAN PT MAJU')
    );
  });

  it('should return error when PUT /api/settings fails while saving localStorage backup', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Server D1 error'));

    const res = await updateKoperasiProfile({
      nama_koperasi: 'KOPERASI PRIMKOPPOL',
      alamat: 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe('Server D1 error');

    // Optimistic localStorage backup is preserved
    expect(mockStorage[KOPERASI_PROFILE_STORAGE_KEY]).toBeDefined();
    const stored = JSON.parse(mockStorage[KOPERASI_PROFILE_STORAGE_KEY]);
    expect(stored.nama_koperasi).toBe('KOPERASI PRIMKOPPOL');
  });

  it('should update profile via PUT /api/settings and return isLocalFallback false', async () => {
    const updatedRecord = {
      id: 1,
      nama_koperasi: 'KOPERASI PRIMKOPPOL RESMI',
      alamat: 'Jl. Jaksa Agung Suprapto No. 10',
      telepon: '08123456789',
      terminal_name: 'POS Kasir #01',
      footer_notes: 'Struk resmi koperasi',
      audit_logging_enabled: 1,
      updated_at: '2026-10-28T10:00:00Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, settings: updatedRecord });

    const res = await updateKoperasiProfile({
      nama_koperasi: 'KOPERASI PRIMKOPPOL RESMI',
    });

    expect(res.success).toBe(true);
    expect(res.isLocalFallback).toBe(false);
    expect(res.data?.nama_koperasi).toBe('KOPERASI PRIMKOPPOL RESMI');
    expect(apiFetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({
        method: 'PUT',
        body: expect.any(String),
      })
    );

    // Subsequent call should hit cache without calling apiFetch again
    const cached = await getKoperasiProfile(false);
    expect(cached.nama_koperasi).toBe('KOPERASI PRIMKOPPOL RESMI');
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('should preserve and update logo_url correctly via D1 API and local storage', async () => {
    const logoUrl =
      'https://res.cloudinary.com/demo/image/upload/v123456/simkop/branding/logo.png';
    const updatedRecord = {
      id: 1,
      nama_koperasi: 'KOPERASI PRIMKOPPOL RESMI',
      alamat: 'Jl. Jaksa Agung Suprapto No. 10',
      telepon: '08123456789',
      terminal_name: 'POS Kasir #01',
      footer_notes: 'Struk resmi koperasi',
      logo_url: logoUrl,
      updated_at: '2026-10-31T10:00:00Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, settings: updatedRecord });

    const res = await updateKoperasiProfile({
      nama_koperasi: 'KOPERASI PRIMKOPPOL RESMI',
      logo_url: logoUrl,
    });

    expect(res.success).toBe(true);
    expect(res.data?.logo_url).toBe(logoUrl);

    const profile = await getKoperasiProfile(false);
    expect(profile.logo_url).toBe(logoUrl);
  });

  it('should store and retrieve logo_url in localStorage fallback when API fails', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Update failed'));

    const testLogo = 'https://res.cloudinary.com/test/image/upload/v1/logo.png';
    const res = await updateKoperasiProfile({
      nama_koperasi: 'KOPERASI TEST LOCAL',
      logo_url: testLogo,
    });

    expect(res.success).toBe(false);
    expect(res.error).toBe('Update failed');

    // Verify localStorage has the logo_url
    const stored = JSON.parse(mockStorage[KOPERASI_PROFILE_STORAGE_KEY]);
    expect(stored.logo_url).toBe(testLogo);

    // Verify getKoperasiProfile returns this logo_url from fallback
    clearProfileCache();
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network offline'));

    const fetched = await getKoperasiProfile(true);
    expect(fetched.logo_url).toBe(testLogo);
  });

  describe('LoanSettings dynamic threshold', () => {
    it('should return default loan settings when API and localStorage are empty', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));

      const settings = await getLoanSettings(true);
      expect(settings.minRemainingThp).toBe(DEFAULT_MIN_REMAINING_THP);
      expect(settings.minRemainingThp).toBe(1500000);
      expect(settings.maxLoanAgeYears).toBe(58);
      expect(settings.ratNotes).toBe(DEFAULT_RAT_NOTES);
    });

    it('should return configured loan settings from D1 /api/settings', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        settings: {
          id: 1,
          nama_koperasi: 'KOPERASI PRIMKOPPOL',
          min_remaining_thp: 2000000,
          max_loan_age_years: 60,
          min_thp_rat_notes: 'Keputusan RAT 2026 Batas Rp 2.000.000',
        },
      });

      const settings = await getLoanSettings(true);
      expect(settings.minRemainingThp).toBe(2000000);
      expect(settings.maxLoanAgeYears).toBe(60);
      expect(settings.ratNotes).toBe('Keputusan RAT 2026 Batas Rp 2.000.000');
    });

    it('should fallback to default 1.500.000 if stored/db value is non-positive or invalid', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        settings: {
          id: 1,
          min_remaining_thp: 0,
          max_loan_age_years: 10,
          min_thp_rat_notes: null,
        },
      });

      const settings = await getLoanSettings(true);
      expect(settings.minRemainingThp).toBe(1500000);
      expect(settings.maxLoanAgeYears).toBe(58);
      expect(settings.ratNotes).toBe(DEFAULT_RAT_NOTES);
    });

    it('should return stored loan settings from localStorage fallback when API fails', async () => {
      mockStorage[KOPERASI_PROFILE_STORAGE_KEY] = JSON.stringify({
        nama_koperasi: 'KOPERASI PRIMKOPPOL',
        min_remaining_thp: 1750000,
        min_thp_rat_notes: 'Keputusan RAT Luar Biasa Rp 1.750.000',
      });

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network offline'));

      const settings = await getLoanSettings(true);
      expect(settings.minRemainingThp).toBe(1750000);
      expect(settings.ratNotes).toBe('Keputusan RAT Luar Biasa Rp 1.750.000');
    });

    it('should update loan settings via PUT /api/settings and sync to local cache and storage', async () => {
      const updatedRecord = {
        id: 1,
        nama_koperasi: 'KOPERASI PRIMKOPPOL',
        alamat: 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
        telepon: '(0354)7654321',
        terminal_name: 'POS Terminal #01',
        footer_notes: 'Barang yang sudah dibeli tidak dapat ditukar/dikembalikan',
        min_remaining_thp: 1800000,
        max_loan_age_years: 60,
        min_thp_rat_notes: 'Keputusan RAT Tahun Buku 2025: Batas THP Rp 1.800.000',
        updated_at: '2026-11-01T00:00:00Z',
      };

      vi.mocked(apiFetch)
        .mockResolvedValueOnce({ settings: { ...DEFAULT_KOPERASI_PROFILE } })
        .mockResolvedValueOnce({ success: true, settings: updatedRecord });

      const res = await updateLoanSettings({
        minRemainingThp: 1800000,
        maxLoanAgeYears: 60,
        ratNotes: 'Keputusan RAT Tahun Buku 2025: Batas THP Rp 1.800.000',
      });

      expect(res.success).toBe(true);
      expect(res.isLocalFallback).toBe(false);
      expect(res.data?.min_remaining_thp).toBe(1800000);
      expect(res.data?.max_loan_age_years).toBe(60);
      expect(res.data?.min_thp_rat_notes).toBe(
        'Keputusan RAT Tahun Buku 2025: Batas THP Rp 1.800.000'
      );

      // Check subsequent getLoanSettings returns updated cached value
      const cached = await getLoanSettings(false);
      expect(cached.minRemainingThp).toBe(1800000);
      expect(cached.maxLoanAgeYears).toBe(60);
      expect(cached.ratNotes).toBe('Keputusan RAT Tahun Buku 2025: Batas THP Rp 1.800.000');
    });

    it('should return error and persist localStorage backup when PUT /api/settings fails during updateLoanSettings', async () => {
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({ settings: { ...DEFAULT_KOPERASI_PROFILE } })
        .mockRejectedValueOnce(new ApiError(500, 'D1 write timeout'));

      const res = await updateLoanSettings({
        minRemainingThp: 1600000,
        ratNotes: 'Keputusan RAT Lokal',
      });

      expect(res.success).toBe(false);
      expect(res.error).toBe('D1 write timeout');

      // Verify in localStorage
      const stored = JSON.parse(mockStorage[KOPERASI_PROFILE_STORAGE_KEY]);
      expect(stored.min_remaining_thp).toBe(1600000);
      expect(stored.min_thp_rat_notes).toBe('Keputusan RAT Lokal');
    });

    it('should be re-exported by loanService and accessible via helper or service object', () => {
      expect(typeof loanGetLoanSettings).toBe('function');
      expect(typeof loanUpdateLoanSettings).toBe('function');
      expect(typeof loanService.getLoanSettings).toBe('function');
      expect(typeof loanService.updateLoanSettings).toBe('function');
    });
  });
});
