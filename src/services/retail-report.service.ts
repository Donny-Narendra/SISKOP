import { apiFetch } from '../lib/apiClient';
import { getShiftHistory, CashierShift } from './cashierShiftService';
import type { ParsedSalesInvoice } from '../utils/retailImporter';
import { invalidateMasterCache, type SyncMetadata } from '../utils/masterSyncCache';
import { markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import { loadSyncedProductsCatalog } from './productService';
import type { Produk } from './koperasiService';
import {
  buildRetailPeriodKey,
  computeMaxCreatedAt,
  computeSaleCashPortion,
  invalidateRetailReportPeriods,
  isHistoricalRetailPeriod,
  mergeRetailPeriodDelta,
  readCachedReceiptDetail,
  readCachedRetailPeriod,
  RETAIL_REPORT_COOLDOWN_MS,
  writeCachedReceiptDetail,
  writeCachedRetailPeriod,
} from '../utils/retailReportCache';

export type { CashierShift };

const PAGE_SIZE = 1000;
const CHUNK_SIZE = 100;

const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

/**
 * Mengambil seluruh baris dari builder kueri secara berulang menggunakan paginasi .range(from, from + 999)
 * per halaman (PAGE_SIZE = 1000) agar tidak terpotong batas jumlah baris per permintaan.
 * Tetap kompatibel dengan mock unit test yang tidak menyediakan method .range().
 */
export async function fetchAllPaged<T = any>(
  buildQuery: () => any
): Promise<T[]> {
  const probeQuery = buildQuery();
  if (!probeQuery || typeof probeQuery.range !== 'function') {
    const { data, error } = await probeQuery;
    if (error) throw error;
    return (data ?? []) as T[];
  }

  const allRows: T[] = [];
  let from = 0;

  while (true) {
    const q = buildQuery().range(from, from + PAGE_SIZE - 1);
    const { data, error } = await q;
    if (error) throw error;

    const rows = (data ?? []) as T[];
    allRows.push(...rows);

    if (rows.length < PAGE_SIZE) {
      break;
    }
    from += PAGE_SIZE;
  }

  return allRows;
}

/**
 * Memecah array ID/nilai menjadi potongan maksimal CHUNK_SIZE (100) untuk kueri .in()
 * agar tidak memicu error URL terlalu panjang (400/414) dan tetap dipaginasi per chunk.
 */
export async function fetchInChunks<T = any, V = string>(
  values: V[],
  buildChunkQuery: (chunk: V[]) => any
): Promise<T[]> {
  if (!values || values.length === 0) return [];
  const results: T[] = [];
  for (let i = 0; i < values.length; i += CHUNK_SIZE) {
    const chunk = values.slice(i, i + CHUNK_SIZE);
    const rows = await fetchAllPaged<T>(() => buildChunkQuery(chunk));
    results.push(...rows);
  }
  return results;
}

export interface EndOfDayReport {
  totalOmzet: number;
  totalDiscount: number;
  totalSubtotal: number;
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  totalHpp?: number;
  labaKotor?: number;
  transactions: any[];
  shifts?: CashierShift[];
}

export interface RetailSyncMetadata {
  periodKey: string;
  isHistorical: boolean;
  source: 'cache' | 'network';
  syncMode: 'full' | 'delta' | 'cache';
  deltaCount: number;
  syncedAt: string;
  lastSalesCreatedAt: string | null;
}

export interface SyncedRetailEodResult {
  report: EndOfDayReport & { totalHpp: number; labaKotor: number };
  shifts: CashierShift[];
  syncMeta: RetailSyncMetadata;
}

export interface SyncedFastMovingResult {
  items: FastMovingProduct[];
  source: 'cache' | 'network';
  syncedAt: string;
}

export interface SyncedStockValuationResult {
  valuation: StockValuation;
  syncMeta: SyncMetadata;
}

export interface PaginatedRetailTransactionsResult<T> {
  items: T[];
  totalItems: number;
  totalPages: number;
  safePage: number;
  startIndex: number;
  endIndex: number;
}

export interface FastMovingProduct {
  rank?: number;
  sku: string;
  name: string;
  category: string;
  qty: number;
  omzet: number;
  hpp: number;
  labaKotor: number;
  margin: number;
}

export interface StockValuation {
  totalValuasiAset: number;
  totalValuasiHpp?: number;
  potensiPenjualan: number;
  labaBruto?: number;
  kritisCount: number;
  items: any[];
}

// ─── Guardrail Constants ───────────────────────────────────────────────────────
export const MAX_SINGLE_ITEM_VALUATION = 1_000_000_000; // Rp 1 Miliar batas atas per item
export const MAX_REASONABLE_UNIT_PRICE = 100_000_000;  // Rp 100 Juta batas wajar harga satuan
export const MAX_REASONABLE_STOCK = 100_000;            // 100.000 unit batas stok wajar

/**
 * Helper untuk sanitasi nilai numerik agar kebal dari null, undefined, string kosong,
 * string non-angka, maupun nilai NaN / Infinity.
 */
export const sanitizeNumber = (val: any, fallback = 0): number => {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
};

/**
 * Menghitung ringkasan KPI End-of-Day secara murni di memori dari daftar transaksi.
 */
export function computeEodTotalsFromTransactions(transactions: ReadonlyArray<any>): {
  totalOmzet: number;
  totalDiscount: number;
  totalSubtotal: number;
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  totalHpp: number;
  labaKotor: number;
} {
  let totalOmzet = 0;
  let totalDiscount = 0;
  let totalSubtotal = 0;
  let paidCash = 0;
  let paidDeposit = 0;
  let paidCredit = 0;
  let totalHpp = 0;

  for (const tx of transactions || []) {
    if (!tx) continue;
    const status = String(tx.sale_status ?? 'completed').toLowerCase();
    if (status === 'cancelled' || status === 'parked') continue;

    const totalAmount = Math.max(0, sanitizeNumber(tx.total_amount));
    const discountVal = Math.max(0, sanitizeNumber(tx.discount));
    const subtotalVal = Math.max(0, sanitizeNumber(tx.subtotal));
    const depositVal = Math.max(0, sanitizeNumber(tx.paid_deposit));
    const creditVal = Math.max(0, sanitizeNumber(tx.paid_credit));
    const cashVal = computeSaleCashPortion(tx);
    const hppVal = Math.max(0, sanitizeNumber(tx.total_cogs ?? tx.hpp));

    totalOmzet += totalAmount;
    totalDiscount += discountVal;
    totalSubtotal += subtotalVal;
    paidCash += cashVal;
    paidDeposit += depositVal;
    paidCredit += creditVal;
    totalHpp += hppVal;
  }

  return {
    totalOmzet,
    totalDiscount,
    totalSubtotal,
    paidCash,
    paidDeposit,
    paidCredit,
    totalHpp,
    labaKotor: totalOmzet - totalHpp,
  };
}

/**
 * Memfilter transaksi retail secara case-insensitive di memori browser (0 D1 query).
 */
export function filterRetailTransactions<T = any>(
  transactions: ReadonlyArray<T>,
  searchQuery: string
): T[] {
  const query = String(searchQuery ?? '').trim().toLowerCase();
  if (!query) {
    return [...(transactions || [])];
  }

  return (transactions || []).filter((tx: any) => {
    if (!tx) return false;
    const candidates = [
      tx.sale_number,
      tx.invoice_number,
      tx.cashier_name,
      tx.pengelola?.nama,
      tx.anggota?.nama,
      tx.anggota?.nrp,
      tx.anggota?.satker,
      tx.payment_scheme,
      tx.notes,
    ];
    return candidates.some((val) => typeof val === 'string' && val.toLowerCase().includes(query));
  });
}

/**
 * Memaginasi daftar transaksi retail di memori browser tanpa memutus referensi WeakMap DataOrigin.
 */
export function paginateRetailTransactions<T>(
  transactions: ReadonlyArray<T>,
  page: number,
  pageSize: number
): PaginatedRetailTransactionsResult<T> {
  const list = transactions || [];
  const totalItems = list.length;
  const safePageSize = Math.max(1, Math.trunc(sanitizeNumber(pageSize, 10)) || 10);
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const requestedPage = Math.max(1, Math.trunc(sanitizeNumber(page, 1)) || 1);
  const safePage = Math.min(requestedPage, totalPages);
  const startIndex = (safePage - 1) * safePageSize;
  const endIndex = Math.min(startIndex + safePageSize, totalItems);

  return {
    items: list.slice(startIndex, endIndex),
    totalItems,
    totalPages,
    safePage,
    startIndex,
    endIndex,
  };
}

/**
 * Menghitung valuasi stok & peringatan restock di memori dari katalog produk tersinkronisasi,
 * menerapkan guardrail yang identik dengan backend D1 serta mempertahankan tag DataOrigin per baris.
 */
export function computeStockValuationFromProducts(
  products: ReadonlyArray<Produk>,
  options?: { categoryId?: string; stockStatus?: 'all' | 'low' | 'out' }
): StockValuation {
  const fallbackOrigin = peekDataOrigin(products) ?? 'INDEXEDDB_CACHE';
  const categoryId =
    options?.categoryId && options.categoryId !== 'all' ? options.categoryId : undefined;
  const stockStatus = options?.stockStatus ?? 'all';

  const activeProducts = (products || [])
    .filter((product) => Boolean(product && product.is_active))
    .filter((product) => !categoryId || product.category_id === categoryId)
    .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));

  let totalValuasiAset = 0;
  let potensiPenjualan = 0;
  let kritisCount = 0;
  const items: any[] = [];

  for (const product of activeProducts) {
    const rawStock = sanitizeNumber(product.stock);
    const stock = Math.max(0, Math.min(rawStock, MAX_REASONABLE_STOCK));
    const minAlert = Math.max(0, sanitizeNumber(product.min_stock_alert));
    let buyPrice = Math.max(0, sanitizeNumber(product.buy_price));
    let sellPrice = Math.max(0, sanitizeNumber(product.sell_price));

    if (buyPrice > MAX_REASONABLE_UNIT_PRICE) {
      buyPrice =
        sellPrice > 0 && sellPrice <= MAX_REASONABLE_UNIT_PRICE
          ? Math.round(sellPrice * 0.8)
          : MAX_REASONABLE_UNIT_PRICE;
    }
    if (sellPrice > MAX_REASONABLE_UNIT_PRICE) {
      sellPrice = MAX_REASONABLE_UNIT_PRICE;
    }

    let status: 'aman' | 'kritis' | 'habis' = 'aman';
    if (stock <= 0) status = 'habis';
    else if (minAlert > 0 && stock <= minAlert) status = 'kritis';

    if (stockStatus === 'low' && status === 'aman') continue;
    if (stockStatus === 'out' && status !== 'habis') continue;

    const itemValuasiAset = Math.min(stock * buyPrice, MAX_SINGLE_ITEM_VALUATION);
    const itemPotensiPenjualan = Math.min(stock * sellPrice, MAX_SINGLE_ITEM_VALUATION);

    totalValuasiAset += itemValuasiAset;
    potensiPenjualan += itemPotensiPenjualan;
    if (status !== 'aman') kritisCount += 1;

    const categoryName =
      product.category_name || product.product_categories?.name || 'Lainnya';

    const item = {
      id: product.id,
      sku: product.sku,
      name: product.name,
      stock,
      min_stock_alert: minAlert,
      buy_price: buyPrice,
      sell_price: sellPrice,
      unit: product.unit || 'pcs',
      category_id: product.category_id ?? null,
      categoryName,
      is_active: Boolean(product.is_active),
      status,
      valuasiAset: itemValuasiAset,
    };

    const rowOrigin = peekDataOrigin(product) ?? fallbackOrigin;
    markDataOrigin(item, rowOrigin, { deep: true });
    items.push(item);
  }

  markDataOrigin(items, fallbackOrigin, { deep: false });

  return {
    totalValuasiAset,
    totalValuasiHpp: totalValuasiAset,
    potensiPenjualan,
    labaBruto: potensiPenjualan - totalValuasiAset,
    kritisCount,
    items,
  };
}

/**
 * Memperkaya daftar sesi shift kasir dengan agregasi penjualan tunai real-time dari D1 API.
 */
export async function enrichShiftsWithLiveCashSales(shifts: CashierShift[]): Promise<CashierShift[]> {
  if (!shifts || shifts.length === 0) return shifts;

  try {
    const shiftTimestamps = shifts
      .flatMap((s) => [s.opened_at, s.closed_at])
      .filter((d): d is string => Boolean(d))
      .map((d) => d.slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();

    const params = new URLSearchParams({ section: 'shifts' });
    if (shiftTimestamps.length > 0) {
      params.set('start_date', shiftTimestamps[0]);
      params.set('end_date', shiftTimestamps[shiftTimestamps.length - 1]);
    }

    const res = await apiFetch<{ shifts?: CashierShift[] }>(
      `/api/reports/retail?${params.toString()}`,
      { method: 'GET' }
    );

    const liveById = new Map<string, CashierShift>();
    for (const s of res.shifts ?? []) {
      if (s?.id) liveById.set(s.id, s);
    }

    return shifts.map((shift) => {
      const live = liveById.get(shift.id);
      if (live) {
        return { ...shift, ...live };
      }
      const initialCash = Math.max(0, sanitizeNumber(shift.initial_cash));
      const cashSales = Math.max(0, sanitizeNumber(shift.cash_sales));
      const depositSales = Math.max(0, sanitizeNumber(shift.deposit_sales));
      const creditSales = Math.max(0, sanitizeNumber(shift.credit_sales));
      const nonCashSales = depositSales + creditSales;
      const expectedCash = initialCash + cashSales;
      const actualCash = Math.max(0, sanitizeNumber(shift.actual_cash));
      const isOpen = String(shift.status || '').toLowerCase() === 'open' || !shift.closed_at;
      return {
        ...shift,
        deposit_sales: depositSales,
        credit_sales: creditSales,
        non_cash_sales: nonCashSales,
        total_sales: sanitizeNumber(shift.total_sales) || cashSales + nonCashSales,
        expected_cash: shift.expected_cash || expectedCash,
        difference: isOpen ? 0 : actualCash - expectedCash,
      };
    });
  } catch {
    return shifts;
  }
}

// ─── Cashier Shift Reconciliation Report ──────────────────────────────────────
export const getShiftReconciliationReport = async (
  startDate?: string,
  endDate?: string,
  cashierId?: string
): Promise<CashierShift[]> => {
  try {
    const params = new URLSearchParams({ section: 'shifts' });
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (cashierId && cashierId !== 'all') params.set('cashier_id', cashierId);

    const res = await apiFetch<{ shifts?: CashierShift[] }>(
      `/api/reports/retail?${params.toString()}`,
      { method: 'GET' }
    );
    return res.shifts ?? [];
  } catch (err: any) {
    console.warn('Gagal memuat riwayat rekonsiliasi shift:', err?.message || err);
    try {
      const fallbackList = await getShiftHistory(startDate, endDate);
      return cashierId && cashierId !== 'all'
        ? fallbackList.filter((s) => s.cashier_id === cashierId)
        : fallbackList;
    } catch {
      return [];
    }
  }
};

// ─── End of Day Report ────────────────────────────────────────────────────────
export const getEndOfDayReport = async (
  startDate?: string,
  endDate?: string,
  cashierId?: string
): Promise<EndOfDayReport> => {
  const params = new URLSearchParams({ section: 'eod' });
  if (startDate) params.set('start_date', startDate);
  if (endDate) params.set('end_date', endDate);
  if (cashierId && cashierId !== 'all') params.set('cashier_id', cashierId);

  const res = await apiFetch<Partial<EndOfDayReport>>(
    `/api/reports/retail?${params.toString()}`,
    { method: 'GET' }
  );

  return {
    totalOmzet: sanitizeNumber(res.totalOmzet),
    totalDiscount: sanitizeNumber(res.totalDiscount),
    totalSubtotal: sanitizeNumber(res.totalSubtotal),
    paidCash: sanitizeNumber(res.paidCash),
    paidDeposit: sanitizeNumber(res.paidDeposit),
    paidCredit: sanitizeNumber(res.paidCredit),
    transactions: Array.isArray(res.transactions) ? res.transactions : [],
    shifts: Array.isArray(res.shifts) ? res.shifts : [],
  };
};

/**
 * Memuat laporan End-of-Day dan sesi shift berbasis period-scoped IndexedDB cache,
 * cooldown 15 detik untuk periode aktif, hit 0-D1 untuk periode historis, serta
 * delta sync (`created_after`) dengan penandaan WeakMap `DataOrigin` per baris.
 */
export async function loadSyncedRetailEod(
  startDate: string,
  endDate: string,
  options?: {
    cashierId?: string;
    forceDeltaCheck?: boolean;
    forceFullRefresh?: boolean;
  }
): Promise<SyncedRetailEodResult> {
  const normalizedCashier =
    options?.cashierId && options.cashierId.trim() && options.cashierId.trim() !== 'all'
      ? options.cashierId.trim()
      : undefined;
  const periodKey = buildRetailPeriodKey(startDate, endDate, normalizedCashier);
  const isHistorical = isHistoricalRetailPeriod(endDate);
  const cached = await readCachedRetailPeriod(periodKey);
  const hasEodCache = Boolean(cached && cached.syncedAt);

  if (
    isHistorical &&
    hasEodCache &&
    cached &&
    !options?.forceDeltaCheck &&
    !options?.forceFullRefresh
  ) {
    const transactions = cached.transactions || [];
    const shifts = cached.shifts || [];
    for (const tx of transactions) {
      markDataOrigin(tx, 'INDEXEDDB_CACHE', { deep: true });
    }
    for (const shift of shifts) {
      markDataOrigin(shift, 'INDEXEDDB_CACHE', { deep: true });
    }
    markDataOrigin(transactions, 'INDEXEDDB_CACHE', { deep: false });
    markDataOrigin(shifts, 'INDEXEDDB_CACHE', { deep: false });

    const totals = computeEodTotalsFromTransactions(transactions);
    return {
      report: { ...totals, transactions, shifts },
      shifts,
      syncMeta: {
        periodKey,
        isHistorical: true,
        source: 'cache',
        syncMode: 'cache',
        deltaCount: 0,
        syncedAt: cached.syncedAt,
        lastSalesCreatedAt: cached.lastSalesCreatedAt,
      },
    };
  }

  const elapsed = cached ? Date.now() - cached.lastCheckedAt : -1;
  if (
    !isHistorical &&
    hasEodCache &&
    cached &&
    !options?.forceDeltaCheck &&
    !options?.forceFullRefresh &&
    elapsed >= 0 &&
    elapsed < RETAIL_REPORT_COOLDOWN_MS
  ) {
    const transactions = cached.transactions || [];
    const shifts = cached.shifts || [];
    for (const tx of transactions) {
      markDataOrigin(tx, 'INDEXEDDB_CACHE', { deep: true });
    }
    for (const shift of shifts) {
      markDataOrigin(shift, 'INDEXEDDB_CACHE', { deep: true });
    }
    markDataOrigin(transactions, 'INDEXEDDB_CACHE', { deep: false });
    markDataOrigin(shifts, 'INDEXEDDB_CACHE', { deep: false });

    const totals = computeEodTotalsFromTransactions(transactions);
    return {
      report: { ...totals, transactions, shifts },
      shifts,
      syncMeta: {
        periodKey,
        isHistorical: false,
        source: 'cache',
        syncMode: 'cache',
        deltaCount: 0,
        syncedAt: cached.syncedAt,
        lastSalesCreatedAt: cached.lastSalesCreatedAt,
      },
    };
  }

  if (hasEodCache && cached && !options?.forceFullRefresh && cached.lastSalesCreatedAt) {
    const params = new URLSearchParams({
      section: 'eod',
      start_date: startDate,
      end_date: endDate,
      created_after: cached.lastSalesCreatedAt,
    });
    if (normalizedCashier) {
      params.set('cashier_id', normalizedCashier);
    }

    const res = await apiFetch<
      Partial<EndOfDayReport> & {
        server_max_created_at?: string | null;
        server_now?: string | null;
      }
    >(`/api/reports/retail?${params.toString()}`, { method: 'GET' });

    const deltaTransactions = Array.isArray(res.transactions) ? res.transactions : [];
    const deltaShifts = Array.isArray(res.shifts) ? res.shifts : [];

    const merged = mergeRetailPeriodDelta({
      existing: cached,
      deltaTransactions,
      deltaShifts,
      serverMaxCreatedAt: res.server_max_created_at ?? null,
      serverNow: res.server_now ?? null,
    });

    await writeCachedRetailPeriod(merged);

    const changedShiftCount = merged.shifts.filter(
      (s) => peekDataOrigin(s) === 'D1_LIVE'
    ).length;
    const deltaCount = deltaTransactions.length + changedShiftCount;
    const totals = computeEodTotalsFromTransactions(merged.transactions);

    return {
      report: {
        ...totals,
        transactions: merged.transactions,
        shifts: merged.shifts,
      },
      shifts: merged.shifts,
      syncMeta: {
        periodKey,
        isHistorical,
        source: deltaCount > 0 ? 'network' : 'cache',
        syncMode: 'delta',
        deltaCount,
        syncedAt: merged.syncedAt,
        lastSalesCreatedAt: merged.lastSalesCreatedAt,
      },
    };
  }

  const params = new URLSearchParams({
    section: 'eod',
    start_date: startDate,
    end_date: endDate,
  });
  if (normalizedCashier) {
    params.set('cashier_id', normalizedCashier);
  }

  const res = await apiFetch<
    Partial<EndOfDayReport> & {
      server_max_created_at?: string | null;
      server_now?: string | null;
    }
  >(`/api/reports/retail?${params.toString()}`, { method: 'GET' });

  const transactions = Array.isArray(res.transactions) ? res.transactions : [];
  const shifts = Array.isArray(res.shifts) ? res.shifts : [];

  for (const tx of transactions) {
    markDataOrigin(tx, 'D1_LIVE', { deep: true });
  }
  for (const shift of shifts) {
    markDataOrigin(shift, 'D1_LIVE', { deep: true });
  }
  markDataOrigin(transactions, 'D1_LIVE', { deep: false });
  markDataOrigin(shifts, 'D1_LIVE', { deep: false });

  const serverMaxCreatedAt =
    typeof res.server_max_created_at === 'string' && res.server_max_created_at.trim()
      ? res.server_max_created_at.trim()
      : null;
  const serverNow =
    typeof res.server_now === 'string' && res.server_now.trim() ? res.server_now.trim() : null;
  const lastSalesCreatedAt =
    serverMaxCreatedAt ||
    computeMaxCreatedAt(transactions) ||
    serverNow ||
    new Date(Date.now() - 2000).toISOString();

  const syncedAt = new Date().toISOString();
  const preserveFastMoving =
    cached && !options?.forceFullRefresh && !cached.syncedAt && Array.isArray(cached.fastMoving);

  await writeCachedRetailPeriod({
    periodKey,
    startDate,
    endDate,
    cashierId: normalizedCashier ?? 'all',
    transactions,
    shifts,
    lastSalesCreatedAt,
    syncedAt,
    lastCheckedAt: Date.now(),
    fastMoving: preserveFastMoving ? cached.fastMoving : null,
    fastMovingSyncedAt: preserveFastMoving ? cached.fastMovingSyncedAt ?? null : null,
    fastMovingCheckedAt: preserveFastMoving ? cached.fastMovingCheckedAt ?? null : null,
  });

  const totals = computeEodTotalsFromTransactions(transactions);
  return {
    report: {
      ...totals,
      transactions,
      shifts,
    },
    shifts,
    syncMeta: {
      periodKey,
      isHistorical,
      source: 'network',
      syncMode: 'full',
      deltaCount: transactions.length,
      syncedAt,
      lastSalesCreatedAt,
    },
  };
}

// ─── Fast Moving Products ─────────────────────────────────────────────────────
export const getFastMovingProducts = async (
  startDate?: string,
  endDate?: string,
  categoryId?: string
): Promise<FastMovingProduct[]> => {
  const params = new URLSearchParams({ section: 'fast_moving' });
  if (startDate) params.set('start_date', startDate);
  if (endDate) params.set('end_date', endDate);
  if (categoryId && categoryId !== 'all') params.set('category_id', categoryId);

  const res = await apiFetch<{ fast_moving?: FastMovingProduct[]; items?: FastMovingProduct[] }>(
    `/api/reports/retail?${params.toString()}`,
    { method: 'GET' }
  );

  return res.fast_moving ?? res.items ?? [];
};

/**
 * Memuat produk terlaris dengan cache period-scoped (untuk tampilan tanpa filter kategori).
 */
export async function loadSyncedFastMovingProducts(
  startDate: string,
  endDate: string,
  options?: { categoryId?: string; forceRefresh?: boolean }
): Promise<SyncedFastMovingResult> {
  const categoryId =
    options?.categoryId && options.categoryId !== 'all' ? options.categoryId : undefined;
  const isUnfiltered = !categoryId;
  const periodKey = buildRetailPeriodKey(startDate, endDate);
  const isHistorical = isHistoricalRetailPeriod(endDate);

  if (isUnfiltered && !options?.forceRefresh) {
    const cached = await readCachedRetailPeriod(periodKey);
    if (cached && Array.isArray(cached.fastMoving)) {
      const checkedAt =
        typeof cached.fastMovingCheckedAt === 'number' && Number.isFinite(cached.fastMovingCheckedAt)
          ? cached.fastMovingCheckedAt
          : cached.fastMovingSyncedAt
            ? Date.parse(cached.fastMovingSyncedAt)
            : 0;
      const elapsed = Number.isFinite(checkedAt) ? Date.now() - checkedAt : -1;
      const withinCooldown = elapsed >= 0 && elapsed < RETAIL_REPORT_COOLDOWN_MS;

      if (isHistorical || withinCooldown) {
        const items = cached.fastMoving as FastMovingProduct[];
        for (const item of items) {
          markDataOrigin(item, 'INDEXEDDB_CACHE', { deep: true });
        }
        markDataOrigin(items, 'INDEXEDDB_CACHE', { deep: false });
        return {
          items,
          source: 'cache',
          syncedAt: cached.fastMovingSyncedAt || cached.syncedAt || new Date().toISOString(),
        };
      }
    }
  }

  const items = await getFastMovingProducts(startDate, endDate, categoryId);
  for (const item of items) {
    markDataOrigin(item, 'D1_LIVE', { deep: true });
  }
  markDataOrigin(items, 'D1_LIVE', { deep: false });

  const syncedAt = new Date().toISOString();
  if (isUnfiltered) {
    const existing = await readCachedRetailPeriod(periodKey);
    if (existing) {
      await writeCachedRetailPeriod({
        ...existing,
        fastMoving: items,
        fastMovingSyncedAt: syncedAt,
        fastMovingCheckedAt: Date.now(),
        lastAccessedAt: undefined,
      });
    } else {
      await writeCachedRetailPeriod({
        periodKey,
        startDate,
        endDate,
        cashierId: 'all',
        transactions: [],
        shifts: [],
        lastSalesCreatedAt: null,
        syncedAt: '',
        lastCheckedAt: 0,
        fastMoving: items,
        fastMovingSyncedAt: syncedAt,
        fastMovingCheckedAt: Date.now(),
      });
    }
  }

  return {
    items,
    source: 'network',
    syncedAt,
  };
}

// ─── Stock Valuation ──────────────────────────────────────────────────────────
export const getStockValuation = async (
  categoryId?: string,
  stockStatus?: 'all' | 'low' | 'out'
): Promise<StockValuation> => {
  const params = new URLSearchParams({ section: 'stock_valuation' });
  if (categoryId && categoryId !== 'all') params.set('category_id', categoryId);
  if (stockStatus && stockStatus !== 'all') params.set('stock_status', stockStatus);

  const res = await apiFetch<Partial<StockValuation>>(
    `/api/reports/retail?${params.toString()}`,
    { method: 'GET' }
  );

  return {
    totalValuasiAset: sanitizeNumber(res.totalValuasiAset),
    totalValuasiHpp: sanitizeNumber(res.totalValuasiHpp ?? res.totalValuasiAset),
    potensiPenjualan: sanitizeNumber(res.potensiPenjualan),
    labaBruto: sanitizeNumber(res.labaBruto),
    kritisCount: sanitizeNumber(res.kritisCount),
    items: Array.isArray(res.items) ? res.items : [],
  };
};

/**
 * Menghitung valuasi stok dari katalog `'products'` terpadu (`loadSyncedProductsCatalog({ activeOnly: true })`)
 * dengan 0 D1 reads saat cache produk sudah hangat.
 */
export async function getSyncedStockValuation(options?: {
  categoryId?: string;
  stockStatus?: 'all' | 'low' | 'out';
  forceDeltaCheck?: boolean;
  forceFullRefresh?: boolean;
}): Promise<SyncedStockValuationResult> {
  const catalogRes = await loadSyncedProductsCatalog({
    activeOnly: true,
    forceDeltaCheck: options?.forceDeltaCheck,
    forceFullRefresh: options?.forceFullRefresh,
  });

  const valuation = computeStockValuationFromProducts(catalogRes.data, {
    categoryId: options?.categoryId,
    stockStatus: options?.stockStatus,
  });

  return {
    valuation,
    syncMeta: {
      version: catalogRes.version,
      source: catalogRes.source,
      syncedAt: catalogRes.syncedAt,
      lastSyncedAt: catalogRes.lastSyncedAt,
      syncMode: catalogRes.syncMode,
      deltaCount: catalogRes.deltaCount,
    },
  };
}

// ─── Historical Sales Batch Importer ──────────────────────────────────────────
export interface HistoricalSalesImportOptions {
  syncToCashFlow?: boolean;
}

export interface HistoricalSalesImportProgress {
  stage: 'products' | 'cleanup' | 'sales' | 'done';
  stageLabel: string;
  processedRows: number;
  totalRows: number;
  currentBatch: number;
  totalBatches: number;
}

export interface HistoricalSalesImportResult {
  importedInvoices: number;
  skippedExistingInvoices: number;
  importedItems: number;
  createdProducts: number;
  replacedInvoices: number;
  syncedCashFlowCount: number;
}

export interface DuplicateSalesCheckResult {
  existingInvoices: string[];
  existingCount: number;
}

const DUPLICATE_CHECK_BATCH_SIZE = 500;
const IMPORT_MAX_ITEMS_PER_CHUNK = 250;
const IMPORT_MAX_INVOICES_PER_CHUNK = 200;

/**
 * Memeriksa nomor nota yang sudah pernah diimpor di Cloudflare D1 secara berurutan
 * dalam potongan maksimal 500 nomor nota per request.
 */
export async function checkDuplicateHistoricalSalesInvoices(params: {
  minDate?: string;
  maxDate?: string;
  invoiceNumbers: string[];
}): Promise<DuplicateSalesCheckResult> {
  const uniqueInvoices = Array.from(
    new Set(
      (params.invoiceNumbers || [])
        .map((n) => String(n ?? '').trim())
        .filter(Boolean)
    )
  );

  if (uniqueInvoices.length === 0) {
    return { existingInvoices: [], existingCount: 0 };
  }

  const existingSet = new Set<string>();
  for (let i = 0; i < uniqueInvoices.length; i += DUPLICATE_CHECK_BATCH_SIZE) {
    const chunk = uniqueInvoices.slice(i, i + DUPLICATE_CHECK_BATCH_SIZE);
    const res = await apiFetch<{ existingInvoices?: string[]; existingCount?: number }>(
      '/api/reports/retail/import-sales/check-duplicates',
      {
        method: 'POST',
        body: JSON.stringify({
          minDate: params.minDate,
          maxDate: params.maxDate,
          invoiceNumbers: chunk,
        }),
      }
    );

    for (const nota of res?.existingInvoices ?? []) {
      const trimmed = String(nota ?? '').trim();
      if (trimmed) {
        existingSet.add(trimmed);
      }
    }

    if (i + DUPLICATE_CHECK_BATCH_SIZE < uniqueInvoices.length) {
      await yieldToBrowser();
    }
  }

  const existingInvoices = Array.from(existingSet);
  return {
    existingInvoices,
    existingCount: existingInvoices.length,
  };
}

/**
 * Mengimpor riwayat penjualan retail secara bertahap (sequential chunking) ke Cloudflare D1
 * dengan batas maksimal 250 baris item dan 200 nota per permintaan HTTP.
 */
export async function importHistoricalSalesBatch(
  invoices: ParsedSalesInvoice[],
  options: HistoricalSalesImportOptions = {},
  onProgress?: (progress: HistoricalSalesImportProgress) => void
): Promise<HistoricalSalesImportResult> {
  if (!invoices || invoices.length === 0) {
    return {
      importedInvoices: 0,
      skippedExistingInvoices: 0,
      importedItems: 0,
      createdProducts: 0,
      replacedInvoices: 0,
      syncedCashFlowCount: 0,
    };
  }

  const chunks: ParsedSalesInvoice[][] = [];
  let currentChunk: ParsedSalesInvoice[] = [];
  let currentItemCount = 0;

  for (const inv of invoices) {
    const itemCount = inv.items?.length ?? 0;
    if (
      currentChunk.length > 0 &&
      (currentItemCount + itemCount > IMPORT_MAX_ITEMS_PER_CHUNK ||
        currentChunk.length >= IMPORT_MAX_INVOICES_PER_CHUNK)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentItemCount = 0;
    }
    currentChunk.push(inv);
    currentItemCount += itemCount;
  }
  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const totalRows = Math.max(
    1,
    invoices.reduce((sum, inv) => sum + (inv.items?.length ?? 0), 0)
  );

  let importedInvoices = 0;
  let skippedExistingInvoices = 0;
  let importedItems = 0;
  let createdProducts = 0;
  let replacedInvoices = 0;
  let syncedCashFlowCount = 0;
  let processedRows = 0;

  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx];
    const chunkItemCount = chunk.reduce((sum, inv) => sum + (inv.items?.length ?? 0), 0);

    onProgress?.({
      stage: 'sales',
      stageLabel: `Mengimpor batch ${idx + 1} dari ${chunks.length} (${chunk.length} nota)...`,
      processedRows,
      totalRows,
      currentBatch: idx + 1,
      totalBatches: chunks.length,
    });

    const res = await apiFetch<Partial<HistoricalSalesImportResult>>(
      '/api/reports/retail/import-sales',
      {
        method: 'POST',
        body: JSON.stringify({
          syncToCashFlow: Boolean(options.syncToCashFlow),
          invoices: chunk,
        }),
      }
    );

    importedInvoices += sanitizeNumber(res?.importedInvoices);
    skippedExistingInvoices += sanitizeNumber(res?.skippedExistingInvoices);
    importedItems += sanitizeNumber(res?.importedItems);
    createdProducts += sanitizeNumber(res?.createdProducts);
    replacedInvoices += sanitizeNumber(res?.replacedInvoices);
    syncedCashFlowCount += sanitizeNumber(res?.syncedCashFlowCount);
    processedRows += chunkItemCount;

    onProgress?.({
      stage: 'sales',
      stageLabel: `Batch ${idx + 1}/${chunks.length} selesai (${importedInvoices.toLocaleString('id-ID')} nota disimpan)...`,
      processedRows,
      totalRows,
      currentBatch: idx + 1,
      totalBatches: chunks.length,
    });

    if (idx + 1 < chunks.length) {
      await yieldToBrowser();
    }
  }

  if (createdProducts > 0) {
    await invalidateMasterCache('products');
  }

  if (importedInvoices > 0 || replacedInvoices > 0) {
    const validDates = invoices
      .map((inv) => String(inv?.saleDate ?? '').trim().slice(0, 10))
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();

    if (validDates.length > 0) {
      await invalidateRetailReportPeriods({
        minDate: validDates[0],
        maxDate: validDates[validDates.length - 1],
      });
    } else {
      await invalidateRetailReportPeriods();
    }
  }

  onProgress?.({
    stage: 'done',
    stageLabel: 'Impor riwayat penjualan selesai.',
    processedRows: totalRows,
    totalRows,
    currentBatch: chunks.length,
    totalBatches: chunks.length,
  });

  return {
    importedInvoices,
    skippedExistingInvoices,
    importedItems,
    createdProducts,
    replacedInvoices,
    syncedCashFlowCount,
  };
}

// ─── Sale Receipt Detail (Modal Detail Item Nota & Cetak Ulang Struk) ─────────
export interface SaleReceiptMember {
  id: string;
  nomor_referensi: string | null;
  nrp: string | null;
  nama: string;
  satker: string | null;
}

export interface SaleReceiptItem {
  id: string;
  product_id: string | null;
  product_name: string;
  barcode: string | null;
  unit: string | null;
  qty: number;
  unit_price: number;
  subtotal: number;
}

export interface SaleReceiptDetail {
  id: string;
  sale_number: string;
  invoice_number: string;
  transaction_date: string | null;
  created_at: string | null;
  completed_at: string | null;
  cashier_name: string;
  member: SaleReceiptMember | null;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  cash_received: number;
  change_amount: number;
  payment_scheme: string;
  sale_status: string;
  items: SaleReceiptItem[];
}

export const getSaleReceiptDetail = async (
  saleId: string,
  options?: { forceRefresh?: boolean }
): Promise<SaleReceiptDetail> => {
  const trimmedId = String(saleId || '').trim();
  if (!trimmedId) {
    throw new Error('ID transaksi tidak valid.');
  }

  if (!options?.forceRefresh) {
    const cached = await readCachedReceiptDetail<SaleReceiptDetail>(trimmedId);
    if (cached) {
      return cached;
    }
  }

  const res = await apiFetch<SaleReceiptDetail & { receipt?: SaleReceiptDetail }>(
    `/api/pos/sales/${encodeURIComponent(trimmedId)}`,
    { method: 'GET' }
  );

  const detail = res.receipt ?? res;
  await writeCachedReceiptDetail(trimmedId, detail, 'D1_LIVE');
  return detail;
};
