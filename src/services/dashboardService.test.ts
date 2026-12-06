import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getDashboardStats,
  getDashboardOverview,
  fetchDashboardMetrics,
  type DashboardOverview,
} from './dashboardService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('dashboardService (Cloudflare D1 /api/dashboard)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchDashboardMetrics should be an alias of getDashboardStats', () => {
    expect(fetchDashboardMetrics).toBe(getDashboardStats);
  });

  it('getDashboardStats harus mengambil metrik operasional murni dari /api/dashboard', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      stats: {
        totalPenjualanHariIni: 500000,
        totalPinjamanAktif: 12,
        stokKritis: 5,
        transaksiTersimpan: 2,
      },
    });

    const result = await getDashboardStats();

    expect(apiFetch).toHaveBeenCalledWith('/api/dashboard');
    expect(result).toEqual({
      totalPenjualanHariIni: 500000,
      totalPinjamanAktif: 12,
      stokKritis: 5,
      transaksiTersimpan: 2,
    });
  });

  it('getDashboardStats harus mengembalikan angka 0 MURNI ketika payload kosong atau field hilang', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      stats: {
        totalPenjualanHariIni: 0,
        totalPinjamanAktif: 0,
        stokKritis: 0,
      },
    });

    const result = await getDashboardStats();

    expect(result).toEqual({
      totalPenjualanHariIni: 0,
      totalPinjamanAktif: 0,
      stokKritis: 0,
      transaksiTersimpan: 0,
    });
  });

  it('getDashboardStats harus mengembalikan 0 jika API error (tanpa fallback mockup statis)', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));

    const result = await getDashboardStats();

    expect(result).toEqual({
      totalPenjualanHariIni: 0,
      totalPinjamanAktif: 0,
      stokKritis: 0,
      transaksiTersimpan: 0,
    });
  });

  it('getDashboardOverview harus memanggil /api/dashboard dengan query year & month dan mengembalikan struktur lengkap', async () => {
    const mockOverview: DashboardOverview = {
      generatedAt: '2026-12-06T09:00:00.000Z',
      year: 2026,
      month: 12,
      today: '2026-12-06',
      activeMembersCount: 150,
      stats: {
        totalPenjualanHariIni: 1250000,
        totalPinjamanAktif: 24,
        stokKritis: 3,
        transaksiTersimpan: 1,
      },
      savingsBreakdown: {
        totalAll: 185000000,
        pokok: 15000000,
        wajib: 95000000,
        belanja: 50000000,
        lebaran: 25000000,
      },
      totalActiveLoanReceivable: 120000000,
      totalStoreCreditReceivable: 4500000,
      cashVaultBalance: 89000000,
      monthlyMutationChart: [
        { month: 1, label: 'Jan', cashIn: 10000000, cashOut: 4000000, net: 6000000, salesTotal: 7500000 },
      ],
      recentPendingLoans: [],
      commitmentStats: {
        deposit: { lunas: 140, belum_lunas: 10 },
        loan: { lunas: 20, belum_lunas: 4, active_loans: 24 },
      },
      paidOffLoansCount: 7,
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(mockOverview);

    const overview = await getDashboardOverview(12, 2026);

    expect(apiFetch).toHaveBeenCalledWith('/api/dashboard?year=2026&month=12');
    expect(overview).toEqual(mockOverview);
  });

  it('getDashboardOverview tanpa argumen memanggil /api/dashboard tanpa query string', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      activeMembersCount: 0,
      stats: {
        totalPenjualanHariIni: 0,
        totalPinjamanAktif: 0,
        stokKritis: 0,
        transaksiTersimpan: 0,
      },
      savingsBreakdown: { totalAll: 0, pokok: 0, wajib: 0, belanja: 0, lebaran: 0 },
      totalActiveLoanReceivable: 0,
      totalStoreCreditReceivable: 0,
      cashVaultBalance: 0,
      monthlyMutationChart: [],
      recentPendingLoans: [],
      commitmentStats: {
        deposit: { lunas: 0, belum_lunas: 0 },
        loan: { lunas: 0, belum_lunas: 0, active_loans: 0 },
      },
      paidOffLoansCount: 0,
    });

    await getDashboardOverview();
    expect(apiFetch).toHaveBeenCalledWith('/api/dashboard');
  });
});
