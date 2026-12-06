import { apiFetch } from '../lib/apiClient';
import type { CommitmentStats } from './koperasiService';

export interface DashboardStats {
  totalPenjualanHariIni: number;
  totalPinjamanAktif: number;
  stokKritis: number;
  transaksiTersimpan: number;
}

export interface DashboardSavingsBreakdown {
  totalAll: number;
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
}

export interface DashboardMonthlyMutationPoint {
  month: number;
  label: string;
  cashIn: number;
  cashOut: number;
  net: number;
  salesTotal: number;
}

export interface DashboardOverview {
  generatedAt?: string;
  year?: number;
  month?: number;
  today?: string;
  activeMembersCount: number;
  stats: DashboardStats;
  savingsBreakdown: DashboardSavingsBreakdown;
  totalActiveLoanReceivable: number;
  totalStoreCreditReceivable: number;
  cashVaultBalance: number;
  monthlyMutationChart: DashboardMonthlyMutationPoint[];
  recentPendingLoans: Array<Record<string, unknown>>;
  commitmentStats: CommitmentStats;
  paidOffLoansCount: number;
}

/**
 * Mengambil seluruh ringkasan KPI dashboard admin dalam satu request ke Cloudflare D1.
 */
export async function getDashboardOverview(
  month?: number,
  year?: number
): Promise<DashboardOverview> {
  const params = new URLSearchParams();
  if (typeof year === 'number' && Number.isFinite(year)) {
    params.set('year', String(Math.trunc(year)));
  }
  if (typeof month === 'number' && Number.isFinite(month)) {
    params.set('month', String(Math.trunc(month)));
  }
  const qs = params.toString();
  return apiFetch<DashboardOverview>(qs ? `/api/dashboard?${qs}` : '/api/dashboard');
}

/**
 * Mengambil metrik operasional dashboard admin dari Cloudflare D1 (/api/dashboard).
 */
export async function getDashboardStats(): Promise<DashboardStats> {
  try {
    const res = await apiFetch<{ stats?: Partial<DashboardStats> }>('/api/dashboard');
    return {
      totalPenjualanHariIni: Number(res?.stats?.totalPenjualanHariIni ?? 0),
      totalPinjamanAktif: Number(res?.stats?.totalPinjamanAktif ?? 0),
      stokKritis: Number(res?.stats?.stokKritis ?? 0),
      transaksiTersimpan: Number(res?.stats?.transaksiTersimpan ?? 0),
    };
  } catch (err) {
    console.error('Error fetching dashboard stats:', err);
    return {
      totalPenjualanHariIni: 0,
      totalPinjamanAktif: 0,
      stokKritis: 0,
      transaksiTersimpan: 0,
    };
  }
}

/**
 * Alias fungsi untuk fetchDashboardMetrics sesuai spesifikasi task
 */
export const fetchDashboardMetrics = getDashboardStats;
