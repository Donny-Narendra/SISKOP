import { apiFetch } from '../lib/apiClient';

export interface CashierShift {
  id: string;
  cashier_id: string;
  shift_number: string;
  opened_at: string;
  closed_at?: string | null;
  initial_cash: number;
  cash_sales: number;
  deposit_sales?: number;
  credit_sales?: number;
  non_cash_sales?: number;
  total_sales?: number;
  transaction_count?: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  status: 'open' | 'closed';
  notes?: string | null;
  cashier_name?: string;
  created_at?: string;
}

export interface OpenShiftPayload {
  cashierId: string;
  initialCash: number;
  notes?: string;
  cashierName?: string;
}

export interface CloseShiftPayload {
  shiftId: string;
  actualCash: number;
  notes?: string;
  cashierId?: string;
}

export interface ShiftReconciliationSummary {
  shiftId: string;
  initialCash: number;
  cashSales: number;
  nonCashSales: number;
  depositSales?: number;
  creditSales?: number;
  totalSales: number;
  expectedCash: number;
  actualCash: number;
  difference: number;
  transactionCount: number;
}

// Storage keys for dual-layer offline fallback & persistent active shift tracking
export const ACTIVE_SHIFT_STORAGE_KEY = 'simkop_active_shift';
export const ACTIVE_SHIFT_ID_KEY = 'simkop_active_shift_id';
export const ACTIVE_SHIFT_DATA_KEY = 'simkop_active_shift_data';
export const SHIFT_HISTORY_STORAGE_KEY = 'simkop_shift_history';

// In-memory cache
let inMemoryActiveShift: CashierShift | null = null;
let inMemoryShiftHistory: CashierShift[] = [];

/**
 * Helper to safely access localStorage across web and test runtimes
 */
function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch (err) {
    // ignore storage restrictions
  }
  return null;
}

/**
 * Sanitizes numeric inputs to prevent NaN or undefined crashes
 */
export const sanitizeNumber = (val: any, fallback = 0): number => {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
};

/**
 * Generates unique shift number with format SHF-YYYYMMDD-HHMMSS
 */
export function generateShiftNumber(d = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `SHF-${yyyy}${mm}${dd}-${hh}${min}${ss}`;
}

/**
 * Generates standard UUID v4 for offline or mock resilience
 */
export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID();
    } catch {
      // fallback to manual RFC4122 v4
    }
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Retrieve active shift from local storage / memory
 */
export function getLocalActiveShift(): CashierShift | null {
  try {
    const storage = getStorage();
    if (storage) {
      const data = storage.getItem(ACTIVE_SHIFT_STORAGE_KEY);
      if (data) return JSON.parse(data);
    }
  } catch (e) {
    console.warn('Gagal membaca active shift dari localStorage:', e);
  }
  return inMemoryActiveShift;
}

/**
 * Retrieve active shift ID with maximum persistence
 */
export function getActiveShiftId(): string | null {
  const local = getLocalActiveShift();
  if (local?.id) return local.id;
  try {
    const storage = getStorage();
    if (storage) {
      const id = storage.getItem(ACTIVE_SHIFT_ID_KEY);
      if (id) return id;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Persist active shift to local storage / memory
 */
export function saveLocalActiveShift(shift: CashierShift | null): void {
  inMemoryActiveShift = shift;
  try {
    const storage = getStorage();
    if (storage) {
      if (shift) {
        storage.setItem(ACTIVE_SHIFT_STORAGE_KEY, JSON.stringify(shift));
        storage.setItem(ACTIVE_SHIFT_ID_KEY, shift.id);
        storage.setItem(ACTIVE_SHIFT_DATA_KEY, JSON.stringify(shift));
      } else {
        storage.removeItem(ACTIVE_SHIFT_STORAGE_KEY);
        storage.removeItem(ACTIVE_SHIFT_ID_KEY);
        storage.removeItem(ACTIVE_SHIFT_DATA_KEY);
      }
    }
  } catch (e) {
    console.warn('Gagal menyimpan active shift ke localStorage:', e);
  }
}

/**
 * Retrieve shift history from local storage / memory
 */
export function getLocalShiftHistory(): CashierShift[] {
  try {
    const storage = getStorage();
    if (storage) {
      const data = storage.getItem(SHIFT_HISTORY_STORAGE_KEY);
      if (data) return JSON.parse(data);
    }
  } catch (e) {
    console.warn('Gagal membaca shift history dari localStorage:', e);
  }
  return inMemoryShiftHistory;
}

/**
 * Persist shift history to local storage / memory
 */
export function saveLocalShiftHistory(shifts: CashierShift[]): void {
  inMemoryShiftHistory = shifts;
  try {
    const storage = getStorage();
    if (storage) {
      storage.setItem(SHIFT_HISTORY_STORAGE_KEY, JSON.stringify(shifts));
    }
  } catch (e) {
    console.warn('Gagal menyimpan shift history ke localStorage:', e);
  }
}

/**
 * Prepend or update a shift in the local history list
 */
function addShiftToLocalHistory(shift: CashierShift): void {
  const current = getLocalShiftHistory();
  const filtered = current.filter(s => s.id !== shift.id);
  const updated = [shift, ...filtered];
  saveLocalShiftHistory(updated);
}

/**
 * Filter local history by date range (WIB +07:00, checking opened_at or closed_at)
 */
function filterLocalShiftHistory(startDate?: string, endDate?: string): CashierShift[] {
  let list = getLocalShiftHistory();
  const start = startDate ? new Date(`${startDate}T00:00:00+07:00`).getTime() : null;
  const end = endDate ? new Date(`${endDate}T23:59:59.999+07:00`).getTime() : null;

  if (start !== null || end !== null) {
    list = list.filter(s => {
      const openedTime = s.opened_at ? new Date(s.opened_at).getTime() : NaN;
      const closedTime = s.closed_at ? new Date(s.closed_at).getTime() : NaN;
      const openedInRange = !Number.isNaN(openedTime) && (start === null || openedTime >= start) && (end === null || openedTime <= end);
      const closedInRange = !Number.isNaN(closedTime) && (start === null || closedTime >= start) && (end === null || closedTime <= end);
      return openedInRange || closedInRange;
    });
  }
  return list.sort((a, b) => new Date(b.opened_at).getTime() - new Date(a.opened_at).getTime());
}

/**
 * Clear in-memory and local storage shift data (useful for resets & unit tests)
 */
export function resetLocalShiftState(): void {
  inMemoryActiveShift = null;
  inMemoryShiftHistory = [];
  try {
    const storage = getStorage();
    if (storage) {
      storage.removeItem(ACTIVE_SHIFT_STORAGE_KEY);
      storage.removeItem(ACTIVE_SHIFT_ID_KEY);
      storage.removeItem(ACTIVE_SHIFT_DATA_KEY);
      storage.removeItem(SHIFT_HISTORY_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

function mapApiShift(row: any): CashierShift {
  const initialCash = sanitizeNumber(row?.initial_cash);
  const cashSales = sanitizeNumber(row?.cash_sales);
  const expectedCash =
    row?.expected_cash !== undefined ? sanitizeNumber(row.expected_cash) : initialCash + cashSales;
  return {
    id: String(row.id),
    cashier_id: String(row.cashier_id || ''),
    shift_number: String(row.shift_number || ''),
    opened_at: String(row.opened_at || row.created_at || new Date().toISOString()),
    closed_at: row.closed_at ?? null,
    initial_cash: initialCash,
    cash_sales: cashSales,
    deposit_sales: row.deposit_sales !== undefined ? sanitizeNumber(row.deposit_sales) : undefined,
    credit_sales: row.credit_sales !== undefined ? sanitizeNumber(row.credit_sales) : undefined,
    non_cash_sales: row.non_cash_sales !== undefined ? sanitizeNumber(row.non_cash_sales) : undefined,
    total_sales: row.total_sales !== undefined ? sanitizeNumber(row.total_sales) : undefined,
    transaction_count:
      row.transaction_count !== undefined ? sanitizeNumber(row.transaction_count) : undefined,
    expected_cash: expectedCash,
    actual_cash: sanitizeNumber(row?.actual_cash),
    difference: sanitizeNumber(row?.difference),
    status: row?.status === 'closed' ? 'closed' : 'open',
    notes: row?.notes ?? null,
    cashier_name: row?.cashier_name ?? undefined,
    created_at: row?.created_at,
  };
}

/**
 * Ambil shift aktif (status = 'open') untuk kasir atau sesi saat ini
 */
export async function getActiveShift(cashierId?: string): Promise<CashierShift | null> {
  try {
    const params = new URLSearchParams({ active: 'true' });
    if (cashierId) {
      params.set('cashier_id', cashierId);
    }

    const res = await apiFetch<{ shift: any | null }>(`/api/pos/shifts?${params.toString()}`, {
      method: 'GET',
    });

    if (res.shift) {
      const shift = mapApiShift(res.shift);
      saveLocalActiveShift(shift);
      return shift;
    }

    saveLocalActiveShift(null);
    return null;
  } catch (err: any) {
    console.warn('Error in getActiveShift, using offline fallback:', err?.message || err);
    const local = getLocalActiveShift();
    if (local && (!cashierId || local.cashier_id === cashierId) && local.status === 'open') {
      return local;
    }
    return null;
  }
}

/**
 * Buka shift baru untuk kasir dengan modal kas kecil awal
 */
export async function openShift(payload: OpenShiftPayload): Promise<CashierShift> {
  const initialCash = Math.max(0, sanitizeNumber(payload.initialCash, 0));

  const res = await apiFetch<{ shift: any }>('/api/pos/shifts', {
    method: 'POST',
    body: JSON.stringify({
      cashier_id: payload.cashierId,
      initial_cash: initialCash,
      notes: payload.notes || null,
    }),
  });

  const shift = mapApiShift(res.shift);
  if (!shift.cashier_name && payload.cashierName) {
    shift.cashier_name = payload.cashierName;
  }

  saveLocalActiveShift(shift);
  return shift;
}

/**
 * Menghitung ringkasan transaksi penjualan pada rentang shift aktif
 */
export async function getShiftSalesSummary(
  shiftId: string,
  _cashierId?: string,
  _openedAt?: string
): Promise<ShiftReconciliationSummary> {
  try {
    const res = await apiFetch<{ shift: any; summary?: ShiftReconciliationSummary }>(
      `/api/pos/shifts?shift_id=${encodeURIComponent(shiftId)}`,
      { method: 'GET' }
    );

    if (res.summary) {
      return {
        shiftId: res.summary.shiftId || shiftId,
        initialCash: sanitizeNumber(res.summary.initialCash),
        cashSales: sanitizeNumber(res.summary.cashSales),
        nonCashSales: sanitizeNumber(res.summary.nonCashSales),
        depositSales: sanitizeNumber(res.summary.depositSales),
        creditSales: sanitizeNumber(res.summary.creditSales),
        totalSales: sanitizeNumber(res.summary.totalSales),
        expectedCash: sanitizeNumber(res.summary.expectedCash),
        actualCash: sanitizeNumber(res.summary.actualCash),
        difference: sanitizeNumber(res.summary.difference),
        transactionCount: sanitizeNumber(res.summary.transactionCount),
      };
    }

    if (res.shift) {
      const mapped = mapApiShift(res.shift);
      return {
        shiftId,
        initialCash: mapped.initial_cash,
        cashSales: mapped.cash_sales,
        nonCashSales: sanitizeNumber(mapped.non_cash_sales),
        depositSales: sanitizeNumber(mapped.deposit_sales),
        creditSales: sanitizeNumber(mapped.credit_sales),
        totalSales: sanitizeNumber(mapped.total_sales),
        expectedCash: mapped.expected_cash,
        actualCash: mapped.actual_cash,
        difference: mapped.difference,
        transactionCount: sanitizeNumber(mapped.transaction_count),
      };
    }
  } catch (err: any) {
    console.warn('Gagal memuat sales summary shift dari API D1:', err?.message || err);
  }

  const localActive = getLocalActiveShift();
  const fallbackShift =
    localActive && localActive.id === shiftId
      ? localActive
      : getLocalShiftHistory().find((s) => s.id === shiftId) || null;

  const initialCash = fallbackShift ? sanitizeNumber(fallbackShift.initial_cash) : 0;
  const cashSales = fallbackShift ? sanitizeNumber(fallbackShift.cash_sales) : 0;
  const expectedCash = initialCash + cashSales;
  const actualCash = fallbackShift ? sanitizeNumber(fallbackShift.actual_cash) : 0;

  return {
    shiftId,
    initialCash,
    cashSales,
    nonCashSales: fallbackShift ? sanitizeNumber(fallbackShift.non_cash_sales) : 0,
    depositSales: fallbackShift ? sanitizeNumber(fallbackShift.deposit_sales) : 0,
    creditSales: fallbackShift ? sanitizeNumber(fallbackShift.credit_sales) : 0,
    totalSales: fallbackShift ? sanitizeNumber(fallbackShift.total_sales, cashSales) : cashSales,
    expectedCash,
    actualCash,
    difference: actualCash - expectedCash,
    transactionCount: fallbackShift ? sanitizeNumber(fallbackShift.transaction_count) : 0,
  };
}

/**
 * Alias for compatibility
 */
export const getShiftReconciliation = getShiftSalesSummary;

/**
 * Tutup shift operasional kasir dan rekonsiliasi kas fisik
 */
export async function closeShift(payload: CloseShiftPayload): Promise<CashierShift> {
  const actualCash = sanitizeNumber(payload.actualCash, 0);

  const res = await apiFetch<{ shift: any; summary?: ShiftReconciliationSummary }>(
    '/api/pos/shifts',
    {
      method: 'PATCH',
      body: JSON.stringify({
        shift_id: payload.shiftId,
        actual_cash: actualCash,
        notes: payload.notes,
      }),
    }
  );

  const shift = mapApiShift(res.shift);

  const localActive = getLocalActiveShift();
  if (localActive && localActive.id === shift.id) {
    saveLocalActiveShift(null);
  }
  addShiftToLocalHistory(shift);

  return shift;
}

/**
 * Mengambil daftar riwayat shift tertutup untuk audit laporan
 */
export async function getShiftHistory(startDate?: string, endDate?: string): Promise<CashierShift[]> {
  try {
    const params = new URLSearchParams();
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);

    const qs = params.toString();
    const res = await apiFetch<{ shifts?: any[] }>(
      `/api/pos/shifts${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );

    const list: CashierShift[] = (res.shifts ?? []).map(mapApiShift);
    saveLocalShiftHistory(list);
    return list;
  } catch (err: any) {
    console.warn('Error getShiftHistory:', err?.message || err);
    return filterLocalShiftHistory(startDate, endDate);
  }
}
