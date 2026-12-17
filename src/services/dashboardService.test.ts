import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DASHBOARD_SUMMARY_COOLDOWN_MS,
  clearDashboardSummaryCache,
  getDashboardStats,
  getDashboardOverview,
  getDashboardSummary,
  syncDashboardSummary,
  normalizeDashboardSummary,
  fetchDashboardMetrics,
  type DashboardOverview,
  type DashboardSummaryResponse,
} from './dashboardService';
import { clearAllMasterSyncCache } from '../utils/masterSyncCache';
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

describe('dashboardService singleton (/api/admin/dashboard-summary)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearDashboardSummaryCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearDashboardSummaryCache();
  });

  it('getDashboardSummary memanggil GET /api/admin/dashboard-summary dan menormalisasi field numerik serta savingsBreakdown', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      id: 'default',
      today_date: '2026-12-11',
      today_pos_revenue: '2500000' as unknown as number,
      active_loans_count: 18,
      active_loans_balance: 95000000,
      paid_off_loans_year_count: 5,
      critical_stock_count: 4,
      parked_notes_count: 3,
      current_period: '2026-12',
      current_year: 2026,
      wajib_paid_count: 120,
      wajib_unpaid_count: 30,
      installment_paid_count: 14,
      installment_unpaid_count: 4,
      savings_pokok_total: 15000000,
      savings_wajib_total: 80000000,
      savings_belanja_total: 40000000,
      savings_lebaran_total: 25000000,
      updated_at: '2026-12-11T02:00:00.000Z',
    });

    const summary = await getDashboardSummary();

    expect(apiFetch).toHaveBeenCalledWith('/api/admin/dashboard-summary', { method: 'GET' });
    expect(summary).toEqual({
      id: 'default',
      today_date: '2026-12-11',
      today_pos_revenue: 2500000,
      active_loans_count: 18,
      active_loans_balance: 95000000,
      paid_off_loans_year_count: 5,
      critical_stock_count: 4,
      parked_notes_count: 3,
      current_period: '2026-12',
      current_year: 2026,
      wajib_paid_count: 120,
      wajib_unpaid_count: 30,
      installment_paid_count: 14,
      installment_unpaid_count: 4,
      savings_pokok_total: 15000000,
      savings_wajib_total: 80000000,
      savings_belanja_total: 40000000,
      savings_lebaran_total: 25000000,
      updated_at: '2026-12-11T02:00:00.000Z',
      updatedAt: '2026-12-11T02:00:00.000Z',
      savingsBreakdown: {
        totalAll: 160000000,
        pokok: 15000000,
        wajib: 80000000,
        belanja: 40000000,
        lebaran: 25000000,
      },
    });
  });

  it('normalizeDashboardSummary menangani payload null/undefined atau angka NaN dengan aman', () => {
    const emptyNormalized = normalizeDashboardSummary(null);
    expect(emptyNormalized.id).toBe('default');
    expect(emptyNormalized.today_pos_revenue).toBe(0);
    expect(emptyNormalized.parked_notes_count).toBe(0);
    expect(emptyNormalized.savingsBreakdown).toEqual({
      totalAll: 0,
      pokok: 0,
      wajib: 0,
      belanja: 0,
      lebaran: 0,
    });

    const invalidNumbers = normalizeDashboardSummary({
      today_pos_revenue: Number.NaN,
      parked_notes_count: 'abc' as unknown as number,
    });
    expect(invalidNumbers.today_pos_revenue).toBe(0);
    expect(invalidNumbers.parked_notes_count).toBe(0);
  });

  it('syncDashboardSummary memanggil POST /api/admin/dashboard-summary dan mengembalikan ringkasan terbaru', async () => {
    const serverPayload: Partial<DashboardSummaryResponse> = {
      success: true,
      id: 'default',
      today_date: '2026-12-11',
      today_pos_revenue: 3100000,
      active_loans_count: 19,
      active_loans_balance: 98000000,
      paid_off_loans_year_count: 6,
      critical_stock_count: 2,
      parked_notes_count: 5,
      current_period: '2026-12',
      current_year: 2026,
      wajib_paid_count: 125,
      wajib_unpaid_count: 25,
      installment_paid_count: 15,
      installment_unpaid_count: 4,
      savings_pokok_total: 15000000,
      savings_wajib_total: 82000000,
      savings_belanja_total: 41000000,
      savings_lebaran_total: 25000000,
      savingsBreakdown: {
        totalAll: 163000000,
        pokok: 15000000,
        wajib: 82000000,
        belanja: 41000000,
        lebaran: 25000000,
      },
      updated_at: '2026-12-11T03:30:00.000Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce(serverPayload);

    const synced = await syncDashboardSummary();

    expect(apiFetch).toHaveBeenCalledWith('/api/admin/dashboard-summary', { method: 'POST' });
    expect(synced.success).toBe(true);
    expect(synced.today_pos_revenue).toBe(3100000);
    expect(synced.parked_notes_count).toBe(5);
    expect(synced.savingsBreakdown.totalAll).toBe(163000000);
    expect(synced.updated_at).toBe('2026-12-11T03:30:00.000Z');
  });

  it('getDashboardSummary dan syncDashboardSummary meneruskan error jika request gagal', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('D1 read error'));
    await expect(getDashboardSummary()).rejects.toThrow('D1 read error');

    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Forbidden'));
    await expect(syncDashboardSummary()).rejects.toThrow('Forbidden');
  });

  it('cooldown 15 detik: getDashboardSummary mengembalikan cache memori tanpa memanggil API ulang dalam 15 detik, dan fetch ulang setelah kedaluwarsa', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T09:00:00.000Z'));

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ today_pos_revenue: 1000000, updated_at: '2026-12-17T09:00:00.000Z' })
      .mockResolvedValueOnce({ today_pos_revenue: 2000000, updated_at: '2026-12-17T09:00:20.000Z' });

    const first = await getDashboardSummary();
    expect(first.today_pos_revenue).toBe(1000000);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    // 10 detik kemudian: masih dalam cooldown 15 detik -> 0 request baru
    vi.advanceTimersByTime(DASHBOARD_SUMMARY_COOLDOWN_MS - 5000);
    const cached = await getDashboardSummary();
    expect(cached.today_pos_revenue).toBe(1000000);
    expect(apiFetch).toHaveBeenCalledTimes(1);

    // Lewat 15 detik: fetch ulang ke server
    vi.advanceTimersByTime(5001);
    const refreshed = await getDashboardSummary();
    expect(refreshed.today_pos_revenue).toBe(2000000);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('deduplikasi in-flight: 2 panggilan getDashboardSummary bersamaan hanya memicu 1 request apiFetch', async () => {
    let resolveFetch!: (value: Partial<DashboardSummaryResponse>) => void;
    const pendingPromise = new Promise<Partial<DashboardSummaryResponse>>((resolve) => {
      resolveFetch = resolve;
    });
    vi.mocked(apiFetch).mockReturnValueOnce(pendingPromise);

    const p1 = getDashboardSummary();
    const p2 = getDashboardSummary();
    expect(apiFetch).toHaveBeenCalledTimes(1);

    resolveFetch({ today_pos_revenue: 750000 });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.today_pos_revenue).toBe(750000);
    expect(r2.today_pos_revenue).toBe(750000);
  });

  it('forceRefresh: true melewati cooldown, syncDashboardSummary memperbarui cache, dan clearAllMasterSyncCache mengosongkan cache', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'));

    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ today_pos_revenue: 100000 })
      .mockResolvedValueOnce({ today_pos_revenue: 200000 })
      .mockResolvedValueOnce({ today_pos_revenue: 300000, success: true })
      .mockResolvedValueOnce({ today_pos_revenue: 400000 });

    await getDashboardSummary();
    expect(apiFetch).toHaveBeenCalledTimes(1);

    // forceRefresh bypasses 15s cooldown
    const forced = await getDashboardSummary({ forceRefresh: true });
    expect(forced.today_pos_revenue).toBe(200000);
    expect(apiFetch).toHaveBeenCalledTimes(2);

    // syncDashboardSummary updates cache & resets cooldown timer
    const synced = await syncDashboardSummary();
    expect(synced.today_pos_revenue).toBe(300000);
    expect(apiFetch).toHaveBeenCalledTimes(3);

    const fromSyncedCache = await getDashboardSummary();
    expect(fromSyncedCache.today_pos_revenue).toBe(300000);
    expect(apiFetch).toHaveBeenCalledTimes(3);

    // Logout cleanup via clearAllMasterSyncCache() invalidates cache
    await clearAllMasterSyncCache();
    const afterLogout = await getDashboardSummary();
    expect(afterLogout.today_pos_revenue).toBe(400000);
    expect(apiFetch).toHaveBeenCalledTimes(4);
  });
});
