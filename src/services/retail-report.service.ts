import { apiFetch } from '../lib/apiClient';
import { getShiftHistory, CashierShift } from './cashierShiftService';
import type { ParsedSalesInvoice } from '../utils/retailImporter';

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
  transactions: any[];
  shifts?: CashierShift[];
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

  if (
    createdProducts > 0 &&
    typeof localStorage !== 'undefined' &&
    typeof localStorage.removeItem === 'function'
  ) {
    localStorage.removeItem('siskop_pos_catalog_cache_v1');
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

export const getSaleReceiptDetail = async (saleId: string): Promise<SaleReceiptDetail> => {
  const trimmedId = String(saleId || '').trim();
  if (!trimmedId) {
    throw new Error('ID transaksi tidak valid.');
  }

  const res = await apiFetch<SaleReceiptDetail & { receipt?: SaleReceiptDetail }>(
    `/api/pos/sales/${encodeURIComponent(trimmedId)}`,
    { method: 'GET' }
  );

  return res.receipt ?? res;
};
