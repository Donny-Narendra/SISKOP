import { apiFetch } from '../lib/apiClient';

export interface ResetFinancialTransactionsResult {
  success: boolean;
  message: string;
  sales_deleted?: number;
  withdrawals_deleted?: number;
  cash_flow_deleted?: number;
  shifts_deleted?: number;
  deleted_sales?: number;
  deleted_withdrawals?: number;
  deleted_cash_flows?: number;
}

export interface SyncInitialSavingsCashFlowResult {
  synced: boolean;
  totalOpening: number;
  diff: number;
}

export interface CashFlowEntry {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by: string | null;
  created_at: string;
}

export interface CashFlowSummary {
  openingBalance: number;
  saldoAwalTotal: number;
  priorOperationalNet: number;
  inflowTotal: number;
  outflowTotal: number;
  netCashflow: number;
  closingBalance: number;
}

export interface CashFlowListParams {
  start_date?: string;
  end_date?: string;
  period_year?: number;
  period_month?: number;
  direction?: 'in' | 'out' | 'all';
  category?: string;
  reference_id?: string;
  search?: string;
  sort?: 'asc' | 'desc';
}

export interface CashFlowListResult extends CashFlowSummary {
  transactions: CashFlowEntry[];
  summary: CashFlowSummary;
}

export interface CreateManualCashFlowPayload {
  direction: 'in' | 'out';
  amount: number;
  category: string;
  description?: string | null;
  transaction_date?: string;
  period_year?: number;
  period_month?: number;
  reference_id?: string | null;
}

export interface UpdateManualCashFlowPayload {
  direction?: 'in' | 'out';
  amount?: number;
  category?: string;
  description?: string | null;
  transaction_date?: string;
  period_year?: number;
  period_month?: number;
}

const DEFAULT_CUTOFF_DATE = '2026-03-01';

function normalizeCutOffDate(dateStr?: string | null): string | null {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const parsed = new Date(`${trimmed}T00:00:00.000Z`);
  if (isNaN(parsed.getTime())) return null;
  return trimmed;
}

export function isOpeningDepositTransaction(
  tx: any,
  cutOffDateStr?: string | null
): boolean {
  if (tx?.transaction_type !== 'deposit') return false;
  const desc = String(tx?.description || '').toLowerCase();
  if (
    desc.includes('saldo awal') ||
    desc.includes('cut-off') ||
    desc.includes('migra') ||
    desc.includes('historical') ||
    desc.includes('one-time')
  ) {
    return true;
  }
  if (
    desc.includes('setoran') ||
    desc.includes('pelunasan') ||
    desc.includes('mandiri') ||
    desc.includes('angsuran')
  ) {
    return false;
  }

  const normalizedCutOff = normalizeCutOffDate(cutOffDateStr) || DEFAULT_CUTOFF_DATE;
  const cutOffYear = Number(normalizedCutOff.slice(0, 4));
  const cutOffMonth = Number(normalizedCutOff.slice(5, 7));

  const fy =
    tx?.for_year !== null && tx?.for_year !== undefined && tx?.for_year !== ''
      ? Number(tx.for_year)
      : NaN;
  const fm =
    tx?.for_month !== null && tx?.for_month !== undefined && tx?.for_month !== ''
      ? Number(tx.for_month)
      : NaN;

  if (!isNaN(fy) && (fy < cutOffYear || (fy === cutOffYear && !isNaN(fm) && fm < cutOffMonth))) {
    return true;
  }

  if (isNaN(fy) && isNaN(fm)) {
    return true;
  }

  return false;
}

/**
 * Mengambil daftar mutasi arus kas dan ringkasan saldo operasional dari D1 (`/api/cash-flow`).
 */
export async function listCashFlowEntries(
  params: CashFlowListParams = {}
): Promise<CashFlowListResult> {
  const qs = new URLSearchParams();
  if (params.start_date) qs.set('start_date', params.start_date);
  if (params.end_date) qs.set('end_date', params.end_date);
  if (params.period_year !== undefined) qs.set('period_year', String(params.period_year));
  if (params.period_month !== undefined) qs.set('period_month', String(params.period_month));
  if (params.direction) qs.set('direction', params.direction);
  if (params.category) qs.set('category', params.category);
  if (params.reference_id) qs.set('reference_id', params.reference_id);
  if (params.search) qs.set('search', params.search);
  if (params.sort) qs.set('sort', params.sort);

  const query = qs.toString();
  const url = query ? `/api/cash-flow?${query}` : '/api/cash-flow';
  return apiFetch<CashFlowListResult>(url, { method: 'GET' });
}

/**
 * Membuat entri arus kas manual baru melalui `POST /api/cash-flow`.
 */
export async function createManualCashFlowEntry(
  payload: CreateManualCashFlowPayload
): Promise<{ success: boolean; entry: CashFlowEntry }> {
  return apiFetch<{ success: boolean; entry: CashFlowEntry }>('/api/cash-flow', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create',
      ...payload,
    }),
  });
}

/**
 * Memperbarui entri arus kas manual melalui `PUT /api/cash-flow/:id`.
 * Entri yang terhubung transaksi sistem ditolak server dengan HTTP 409.
 */
export async function updateManualCashFlowEntry(
  id: string,
  payload: UpdateManualCashFlowPayload
): Promise<{ success: boolean; entry: CashFlowEntry }> {
  return apiFetch<{ success: boolean; entry: CashFlowEntry }>(
    `/api/cash-flow/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

/**
 * Menghapus entri arus kas manual melalui `DELETE /api/cash-flow/:id`.
 * Entri yang terhubung transaksi sistem ditolak server dengan HTTP 409.
 */
export async function deleteManualCashFlowEntry(
  id: string
): Promise<{ success: boolean; deletedId: string }> {
  return apiFetch<{ success: boolean; deletedId: string }>(
    `/api/cash-flow/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
}

/**
 * Menyinkronkan total Saldo Awal Simpanan Cut-Off ke tabel D1 `cash_flow`
 * (`category = 'SALDO_AWAL_SIMPANAN'`, `direction = 'in'`) secara idempoten.
 * Mengembalikan `{ synced: false, totalOpening: 0, diff: 0 }` secara defensif
 * apabila jaringan/sesi belum siap bagi caller non-blocking.
 */
export async function syncOpeningSavingsBalanceToCashFlow(
  cutOffDateStr?: string,
  overrideTotalOpening?: number
): Promise<SyncInitialSavingsCashFlowResult> {
  try {
    const res = await apiFetch<SyncInitialSavingsCashFlowResult>('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'sync_opening_savings',
        cutOffDateStr,
        overrideTotalOpening,
      }),
    });
    return {
      synced: Boolean(res?.synced),
      totalOpening: Math.round(Number(res?.totalOpening ?? 0)),
      diff: Math.round(Number(res?.diff ?? 0)),
    };
  } catch (err) {
    console.warn('Warning syncOpeningSavingsBalanceToCashFlow:', err);
    return { synced: false, totalOpening: 0, diff: 0 };
  }
}

export async function syncInitialSavingsOpeningCashFlow(
  overrideTotalOpening?: number,
  effectiveDateStr?: string
): Promise<SyncInitialSavingsCashFlowResult> {
  return syncOpeningSavingsBalanceToCashFlow(effectiveDateStr, overrideTotalOpening);
}

/**
 * Mereset seluruh transaksi keuangan kas (`cash_flow`), penjualan kasir retail POS
 * (`sales`, `sale_items`, `cashier_shifts`, `store_credit_*`), serta mengembalikan hak
 * simpanan anggota secara atomik melalui Cloudflare Pages Function D1 (`/api/cash-flow`).
 *
 * @param adminId UUID admin yang memicu reset (opsional)
 */
export async function resetFinancialTransactions(
  adminId?: string
): Promise<ResetFinancialTransactionsResult> {
  try {
    const data = await apiFetch<ResetFinancialTransactionsResult>('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reset_financial_transactions',
        adminId: adminId || null,
      }),
    });

    if (data && typeof data === 'object') {
      return {
        success: data.success ?? true,
        message: data.message || 'Seluruh transaksi kas keuangan berhasil di-reset.',
        sales_deleted: data.sales_deleted ?? data.deleted_sales ?? 0,
        withdrawals_deleted: data.withdrawals_deleted ?? data.deleted_withdrawals ?? 0,
        cash_flow_deleted: data.cash_flow_deleted ?? data.deleted_cash_flows ?? 0,
        shifts_deleted: data.shifts_deleted ?? 0,
        deleted_sales: data.deleted_sales ?? data.sales_deleted ?? 0,
        deleted_withdrawals: data.deleted_withdrawals ?? data.withdrawals_deleted ?? 0,
        deleted_cash_flows: data.deleted_cash_flows ?? data.cash_flow_deleted ?? 0,
      };
    }

    return {
      success: true,
      message: 'Seluruh transaksi kas keuangan berhasil di-reset.',
      sales_deleted: 0,
      withdrawals_deleted: 0,
      cash_flow_deleted: 0,
    };
  } catch (err: any) {
    console.error('Exception in resetFinancialTransactions:', err);
    return {
      success: false,
      message: err?.message || 'Terjadi kesalahan sistem saat mereset transaksi keuangan.',
    };
  }
}
