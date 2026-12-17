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

export interface DashboardSummaryResponse {
  id: string;
  today_date: string;
  today_pos_revenue: number;
  active_loans_count: number;
  active_loans_balance: number;
  paid_off_loans_year_count: number;
  critical_stock_count: number;
  parked_notes_count: number;
  current_period: string;
  current_year: number;
  wajib_paid_count: number;
  wajib_unpaid_count: number;
  installment_paid_count: number;
  installment_unpaid_count: number;
  savings_pokok_total: number;
  savings_wajib_total: number;
  savings_belanja_total: number;
  savings_lebaran_total: number;
  updated_at: string;
  updatedAt?: string;
  savingsBreakdown: DashboardSavingsBreakdown;
  metrics?: Record<string, unknown>;
  success?: boolean;
}

function toSafeNumber(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

export function normalizeDashboardSummary(
  raw: Partial<DashboardSummaryResponse> | null | undefined
): DashboardSummaryResponse {
  const source = raw ?? {};
  const metricsObj =
    source.metrics && typeof source.metrics === 'object'
      ? (source.metrics as Record<string, unknown>)
      : undefined;

  const savingsPokokTotal = toSafeNumber(
    source.savings_pokok_total ?? metricsObj?.savings_pokok_total ?? source.savingsBreakdown?.pokok
  );
  const savingsWajibTotal = toSafeNumber(
    source.savings_wajib_total ?? metricsObj?.savings_wajib_total ?? source.savingsBreakdown?.wajib
  );
  const savingsBelanjaTotal = toSafeNumber(
    source.savings_belanja_total ??
      metricsObj?.savings_belanja_total ??
      source.savingsBreakdown?.belanja
  );
  const savingsLebaranTotal = toSafeNumber(
    source.savings_lebaran_total ??
      metricsObj?.savings_lebaran_total ??
      source.savingsBreakdown?.lebaran
  );

  const rawBreakdown = source.savingsBreakdown;
  const breakdownPokok = toSafeNumber(rawBreakdown?.pokok ?? savingsPokokTotal);
  const breakdownWajib = toSafeNumber(rawBreakdown?.wajib ?? savingsWajibTotal);
  const breakdownBelanja = toSafeNumber(rawBreakdown?.belanja ?? savingsBelanjaTotal);
  const breakdownLebaran = toSafeNumber(rawBreakdown?.lebaran ?? savingsLebaranTotal);
  const breakdownTotalAll =
    rawBreakdown && rawBreakdown.totalAll !== undefined && rawBreakdown.totalAll !== null
      ? toSafeNumber(rawBreakdown.totalAll)
      : breakdownPokok + breakdownWajib + breakdownBelanja + breakdownLebaran;

  const updatedAtValue = String(
    source.updated_at ?? source.updatedAt ?? metricsObj?.updated_at ?? ''
  );

  const normalized: DashboardSummaryResponse = {
    id: String(source.id ?? metricsObj?.id ?? 'default'),
    today_date: String(source.today_date ?? metricsObj?.today_date ?? ''),
    today_pos_revenue: toSafeNumber(source.today_pos_revenue ?? metricsObj?.today_pos_revenue),
    active_loans_count: toSafeNumber(source.active_loans_count ?? metricsObj?.active_loans_count),
    active_loans_balance: toSafeNumber(
      source.active_loans_balance ?? metricsObj?.active_loans_balance
    ),
    paid_off_loans_year_count: toSafeNumber(
      source.paid_off_loans_year_count ?? metricsObj?.paid_off_loans_year_count
    ),
    critical_stock_count: toSafeNumber(
      source.critical_stock_count ?? metricsObj?.critical_stock_count
    ),
    parked_notes_count: toSafeNumber(source.parked_notes_count ?? metricsObj?.parked_notes_count),
    current_period: String(source.current_period ?? metricsObj?.current_period ?? ''),
    current_year: toSafeNumber(source.current_year ?? metricsObj?.current_year),
    wajib_paid_count: toSafeNumber(source.wajib_paid_count ?? metricsObj?.wajib_paid_count),
    wajib_unpaid_count: toSafeNumber(source.wajib_unpaid_count ?? metricsObj?.wajib_unpaid_count),
    installment_paid_count: toSafeNumber(
      source.installment_paid_count ?? metricsObj?.installment_paid_count
    ),
    installment_unpaid_count: toSafeNumber(
      source.installment_unpaid_count ?? metricsObj?.installment_unpaid_count
    ),
    savings_pokok_total: savingsPokokTotal,
    savings_wajib_total: savingsWajibTotal,
    savings_belanja_total: savingsBelanjaTotal,
    savings_lebaran_total: savingsLebaranTotal,
    updated_at: updatedAtValue,
    updatedAt: updatedAtValue,
    savingsBreakdown: {
      totalAll: breakdownTotalAll,
      pokok: breakdownPokok,
      wajib: breakdownWajib,
      belanja: breakdownBelanja,
      lebaran: breakdownLebaran,
    },
  };

  if (metricsObj) {
    normalized.metrics = metricsObj;
  }
  if (source.success !== undefined) {
    normalized.success = Boolean(source.success);
  }

  return normalized;
}

export const DASHBOARD_SUMMARY_COOLDOWN_MS = 15_000;

interface CachedDashboardSummaryEntry {
  data: DashboardSummaryResponse;
  fetchedAt: number;
}

let cachedDashboardSummary: CachedDashboardSummaryEntry | null = null;
let inFlightDashboardSummary: Promise<DashboardSummaryResponse> | null = null;

/**
 * Membersihkan cache memori cooldown ringkasan dashboard `/admin` (dipanggil saat logout / ganti akun).
 */
export function clearDashboardSummaryCache(): void {
  cachedDashboardSummary = null;
  inFlightDashboardSummary = null;
}

/**
 * Mengambil ringkasan metrik dashboard dari tabel singleton `dashboard_metrics` (1 Row Read)
 * dengan perlindungan cooldown memori 15 detik & deduplikasi in-flight request.
 */
export async function getDashboardSummary(options?: {
  forceRefresh?: boolean;
}): Promise<DashboardSummaryResponse> {
  const forceRefresh = options?.forceRefresh === true;

  if (!forceRefresh && cachedDashboardSummary) {
    const elapsed = Date.now() - cachedDashboardSummary.fetchedAt;
    if (elapsed >= 0 && elapsed < DASHBOARD_SUMMARY_COOLDOWN_MS) {
      return cachedDashboardSummary.data;
    }
  }

  if (!forceRefresh && inFlightDashboardSummary) {
    return inFlightDashboardSummary;
  }

  const requestPromise = (async (): Promise<DashboardSummaryResponse> => {
    const res = await apiFetch<Partial<DashboardSummaryResponse>>('/api/admin/dashboard-summary', {
      method: 'GET',
    });
    const normalized = normalizeDashboardSummary(res);
    cachedDashboardSummary = {
      data: normalized,
      fetchedAt: Date.now(),
    };
    return normalized;
  })().finally(() => {
    if (inFlightDashboardSummary === requestPromise) {
      inFlightDashboardSummary = null;
    }
  });

  inFlightDashboardSummary = requestPromise;
  return requestPromise;
}

/**
 * Memicu sinkronisasi ulang (recalculate) tabel singleton `dashboard_metrics` khusus Admin
 * dan langsung memperbarui cache memori cooldown 15 detik.
 */
export async function syncDashboardSummary(): Promise<DashboardSummaryResponse> {
  const res = await apiFetch<Partial<DashboardSummaryResponse>>('/api/admin/dashboard-summary', {
    method: 'POST',
  });
  const normalized = normalizeDashboardSummary(res);
  cachedDashboardSummary = {
    data: normalized,
    fetchedAt: Date.now(),
  };
  return normalized;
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
