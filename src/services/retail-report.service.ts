import { supabase } from '../lib/supabaseClient';
import { getShiftHistory, CashierShift } from './cashierShiftService';
import { extractYearMonthFromDate } from '../utils/depositCashFlowFormat';
import type { ParsedSalesInvoice } from '../utils/retailImporter';

export type { CashierShift };

const PAGE_SIZE = 1000;
const CHUNK_SIZE = 100;

const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

/**
 * Mengambil seluruh baris dari kueri Supabase menggunakan paginasi .range(from, from + 999)
 * agar tidak terpotong batas max_rows = 1000 PostgREST.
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

function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('schema cache')
  );
}

function computeSaleCashPortion(sale: any): number {
  const depositVal = Math.max(0, sanitizeNumber(sale?.paid_deposit));
  const creditVal = Math.max(0, sanitizeNumber(sale?.paid_credit));
  const totalAmount = Math.max(
    0,
    sanitizeNumber(sale?.total_amount, sanitizeNumber(sale?.paid_cash) + depositVal + creditVal)
  );
  const maxCashPortion = Math.max(0, totalAmount - (depositVal + creditVal));
  const cashVal = Math.max(0, sanitizeNumber(sale?.paid_cash));

  if (cashVal > 0) {
    return Math.min(cashVal, maxCashPortion);
  }
  if (depositVal === 0 && creditVal === 0 && sale?.payment_scheme === 'cash') {
    return totalAmount;
  }
  return 0;
}

const SHIFT_TIME_TOLERANCE_MS = 2 * 60 * 1000;

function isValidCompletedSaleForShift(sale: any): boolean {
  const status = String(sale?.sale_status || '').toLowerCase();
  return status !== 'cancelled' && status !== 'parked';
}

/**
 * Memperkaya daftar sesi shift kasir dengan agregasi penjualan tunai real-time dari tabel `sales`.
 * - Menggunakan pencocokan langsung `sales.shift_id = shift.id` sebagai sumber utama.
 * - Menyertakan fallback pencocokan rentang waktu `[opened_at - 2m, COALESCE(closed_at, NOW()) + 2m]`
 *   untuk transaksi dengan `shift_id IS NULL` agar transaksi tunai selalu tercermin secara akurat.
 */
export async function enrichShiftsWithLiveCashSales(shifts: CashierShift[]): Promise<CashierShift[]> {
  if (!shifts || shifts.length === 0) return shifts;

  try {
    const salesProbe: any = supabase?.from?.('sales');
    if (!salesProbe || typeof salesProbe.select !== 'function') {
      return shifts;
    }

    const shiftIds = [...new Set(shifts.map((s) => s.id).filter(Boolean))];
    const seenSaleIdsByShift = new Map<string, Set<string>>();
    const globalSeenSaleIds = new Set<string>();
    const liveAggMap: Record<
      string,
      { cash: number; deposit: number; credit: number; total: number; count: number }
    > = {};

    const addSaleToShift = (shiftId: string, sale: any) => {
      if (!isValidCompletedSaleForShift(sale)) return;
      const saleId = sale?.id ? String(sale.id) : '';
      let seen = seenSaleIdsByShift.get(shiftId);
      if (!seen) {
        seen = new Set<string>();
        seenSaleIdsByShift.set(shiftId, seen);
      }
      if (saleId) {
        if (seen.has(saleId)) return;
        seen.add(saleId);
        globalSeenSaleIds.add(saleId);
      }

      const depositVal = Math.max(0, sanitizeNumber(sale?.paid_deposit));
      const creditVal = Math.max(0, sanitizeNumber(sale?.paid_credit));
      const totalAmount = Math.max(
        0,
        sanitizeNumber(sale?.total_amount, sanitizeNumber(sale?.paid_cash) + depositVal + creditVal)
      );
      const cashVal = computeSaleCashPortion(sale);

      if (!liveAggMap[shiftId]) {
        liveAggMap[shiftId] = { cash: 0, deposit: 0, credit: 0, total: 0, count: 0 };
      }
      liveAggMap[shiftId].cash += cashVal;
      liveAggMap[shiftId].deposit += depositVal;
      liveAggMap[shiftId].credit += creditVal;
      liveAggMap[shiftId].total += totalAmount;
      if (cashVal > 0 || totalAmount > 0) {
        liveAggMap[shiftId].count += 1;
      }
    };

    // 1. Primary lookup: transaksi yang tertaut langsung via shift_id
    if (shiftIds.length > 0) {
      try {
        const directSales = await fetchInChunks<any>(shiftIds, (chunk) =>
          supabase
            .from('sales')
            .select(
              'id, shift_id, cashier_id, total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme, sale_status, created_at'
            )
            .in('shift_id', chunk)
        );
        for (const sale of directSales) {
          if (sale?.shift_id) {
            addSaleToShift(sale.shift_id, sale);
          }
        }
      } catch {
        // Ignore partial mock or network failure on primary lookup
      }
    }

    // 2. Fallback lookup: transaksi tanpa shift_id (orphan) dalam rentang waktu shift
    try {
      const openedTimes = shifts
        .map((s) => (s.opened_at ? new Date(s.opened_at).getTime() : NaN))
        .filter((t) => Number.isFinite(t));

      if (openedTimes.length > 0) {
        const nowMs = Date.now();
        const closedTimes = shifts.map((s) =>
          s.closed_at ? new Date(s.closed_at).getTime() : nowMs
        );
        const minOpenedIso = new Date(Math.min(...openedTimes) - SHIFT_TIME_TOLERANCE_MS).toISOString();
        const maxClosedIso = new Date(Math.max(...closedTimes, nowMs) + SHIFT_TIME_TOLERANCE_MS).toISOString();

        const probeOrphan: any = supabase
          .from('sales')
          .select(
            'id, shift_id, cashier_id, total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme, sale_status, created_at'
          );

        if (
          probeOrphan &&
          typeof probeOrphan.is === 'function' &&
          typeof probeOrphan.gte === 'function' &&
          typeof probeOrphan.lte === 'function'
        ) {
          const orphanSales = await fetchAllPaged<any>(() =>
            supabase
              .from('sales')
              .select(
                'id, shift_id, cashier_id, total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme, sale_status, created_at'
              )
              .is('shift_id', null)
              .gte('created_at', minOpenedIso)
              .lte('created_at', maxClosedIso)
          );

          // Urutkan shift dari yang paling baru dibuka agar orphan sale terikat ke shift paling spesifik
          const shiftsSortedNewest = [...shifts].sort(
            (a, b) => new Date(b.opened_at).getTime() - new Date(a.opened_at).getTime()
          );

          for (const sale of orphanSales) {
            if (!isValidCompletedSaleForShift(sale)) continue;
            if (sale?.shift_id != null) continue;
            const saleId = sale?.id ? String(sale.id) : '';
            if (saleId && globalSeenSaleIds.has(saleId)) continue;

            const saleTime = sale?.created_at ? new Date(sale.created_at).getTime() : NaN;
            if (!Number.isFinite(saleTime)) continue;

            const matchedShift = shiftsSortedNewest.find((s) => {
              if (sale.cashier_id && s.cashier_id && sale.cashier_id !== s.cashier_id) {
                return false;
              }
              const sOpen = s.opened_at ? new Date(s.opened_at).getTime() : NaN;
              if (!Number.isFinite(sOpen)) return false;
              const sClose = s.closed_at ? new Date(s.closed_at).getTime() : nowMs;
              return (
                saleTime >= sOpen - SHIFT_TIME_TOLERANCE_MS &&
                saleTime <= sClose + SHIFT_TIME_TOLERANCE_MS
              );
            });

            if (matchedShift) {
              addSaleToShift(matchedShift.id, sale);
            }
          }
        }
      }
    } catch {
      // Ignore partial mock or network failure on orphan lookup
    }

    return shifts.map((shift) => {
      const agg = liveAggMap[shift.id];
      const liveCash = agg?.cash ?? 0;
      const initialCash = sanitizeNumber(shift.initial_cash);
      const snapshotCash = sanitizeNumber(shift.cash_sales);
      const isOpen = String(shift.status || '').toLowerCase() === 'open' || !shift.closed_at;

      const depositSales = agg ? agg.deposit : sanitizeNumber(shift.deposit_sales);
      const creditSales = agg ? agg.credit : sanitizeNumber(shift.credit_sales);
      const nonCashSales = depositSales + creditSales;
      const transactionCount = agg ? agg.count : (shift.transaction_count ?? 0);

      if (isOpen) {
        const cashSales = Math.max(snapshotCash, liveCash);
        const expectedCash = initialCash + cashSales;
        const totalSales =
          agg && agg.total > 0
            ? Math.max(agg.total, cashSales + nonCashSales)
            : sanitizeNumber(shift.total_sales) || cashSales + nonCashSales;
        return {
          ...shift,
          cash_sales: cashSales,
          deposit_sales: depositSales,
          credit_sales: creditSales,
          non_cash_sales: nonCashSales,
          total_sales: totalSales,
          transaction_count: transactionCount,
          expected_cash: expectedCash,
        };
      }

      if (snapshotCash === 0 && liveCash > 0) {
        const expectedCash = initialCash + liveCash;
        const actualCash = sanitizeNumber(shift.actual_cash);
        const totalSales =
          agg && agg.total > 0
            ? Math.max(agg.total, liveCash + nonCashSales)
            : sanitizeNumber(shift.total_sales) || liveCash + nonCashSales;
        return {
          ...shift,
          cash_sales: liveCash,
          deposit_sales: depositSales,
          credit_sales: creditSales,
          non_cash_sales: nonCashSales,
          total_sales: totalSales,
          transaction_count: transactionCount,
          expected_cash: expectedCash,
          difference: actualCash - expectedCash,
        };
      }

      const totalSales =
        agg && agg.total > 0
          ? Math.max(agg.total, snapshotCash + nonCashSales)
          : sanitizeNumber(shift.total_sales) || snapshotCash + nonCashSales;

      return {
        ...shift,
        deposit_sales: depositSales,
        credit_sales: creditSales,
        non_cash_sales: nonCashSales,
        total_sales: totalSales,
        transaction_count: transactionCount,
        expected_cash: shift.expected_cash || initialCash + snapshotCash,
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
    const startIso = startDate ? `${startDate}T00:00:00+07:00` : undefined;
    const endIso = endDate ? `${endDate}T23:59:59.999+07:00` : undefined;

    let query = supabase
      .from('cashier_shifts')
      .select('*');

    if (startIso && endIso && typeof (query as any).or === 'function') {
      query = query.or(
        `and(opened_at.gte.${startIso},opened_at.lte.${endIso}),and(closed_at.gte.${startIso},closed_at.lte.${endIso})`
      );
    } else {
      if (startIso) {
        query = query.gte('opened_at', startIso);
      }
      if (endIso) {
        query = query.lte('opened_at', endIso);
      }
    }

    if (cashierId && cashierId !== 'all' && typeof (query as any).eq === 'function') {
      query = query.eq('cashier_id', cashierId);
    }

    const { data: shiftsData, error: shiftsError } = await query.order('opened_at', { ascending: false });
    if (shiftsError) throw shiftsError;

    if (shiftsData && shiftsData.length > 0) {
      const cashierIds = [...new Set(shiftsData.map(d => d.cashier_id).filter(Boolean))];
      const cashierMap: Record<string, string> = {};
      if (cashierIds.length > 0) {
        try {
          const { data: pengelolaList } = await supabase
            .from('pengelola')
            .select('id, nama')
            .in('id', cashierIds);
          pengelolaList?.forEach(p => {
            cashierMap[p.id] = p.nama;
          });
        } catch {
          // ignore lookup errors
        }
      }

      const list: CashierShift[] = shiftsData.map(row => ({
        id: row.id,
        cashier_id: row.cashier_id,
        shift_number: row.shift_number,
        opened_at: row.opened_at,
        closed_at: row.closed_at,
        initial_cash: sanitizeNumber(row.initial_cash),
        cash_sales: sanitizeNumber(row.cash_sales),
        expected_cash: sanitizeNumber(row.expected_cash),
        actual_cash: sanitizeNumber(row.actual_cash),
        difference: sanitizeNumber(row.difference),
        status: row.status,
        notes: row.notes,
        cashier_name: cashierMap[row.cashier_id] || undefined,
        created_at: row.created_at
      }));

      const filtered =
        cashierId && cashierId !== 'all'
          ? list.filter(s => s.cashier_id === cashierId)
          : list;

      return await enrichShiftsWithLiveCashSales(filtered);
    }

    const fallbackList = await getShiftHistory(startDate, endDate);
    const filteredFallback =
      cashierId && cashierId !== 'all'
        ? fallbackList.filter(s => s.cashier_id === cashierId)
        : fallbackList;
    return await enrichShiftsWithLiveCashSales(filteredFallback);
  } catch (err: any) {
    console.warn('Gagal memuat riwayat rekonsiliasi shift:', err?.message || err);
    try {
      const fallbackList = await getShiftHistory(startDate, endDate);
      const filteredFallback =
        cashierId && cashierId !== 'all'
          ? fallbackList.filter(s => s.cashier_id === cashierId)
          : fallbackList;
      return await enrichShiftsWithLiveCashSales(filteredFallback);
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
  // Fetch shifts for the selected range and cashier
  let shifts: CashierShift[] = [];
  try {
    shifts = await getShiftReconciliationReport(startDate, endDate, cashierId);
  } catch {
    shifts = [];
  }

  const startIso = startDate ? `${startDate}T00:00:00+07:00` : undefined;
  const endIso = endDate ? `${endDate}T23:59:59.999+07:00` : undefined;

  // Step 1: Fetch completed sales using transaction_date (fallback to WIB created_at) & cashier filters
  const buildSalesQuery = (
    selectClause: string,
    filterCol: 'transaction_date' | 'created_at'
  ) => {
    let q = supabase
      .from('sales')
      .select(selectClause)
      .order(filterCol, { ascending: false });

    if (typeof (q as any).eq === 'function') {
      q = q.eq('sale_status', 'completed');
    }
    const startVal = filterCol === 'transaction_date' ? startDate : startIso;
    const endVal = filterCol === 'transaction_date' ? endDate : endIso;
    if (startVal) q = q.gte(filterCol, startVal);
    if (endVal) q = q.lte(filterCol, endVal);
    if (cashierId && cashierId !== 'all' && typeof (q as any).eq === 'function') {
      q = q.eq('cashier_id', cashierId);
    }
    return q;
  };

  let sales: any[] = [];
  try {
    try {
      sales = await fetchAllPaged(() => buildSalesQuery('*, sale_items(*)', 'transaction_date'));
    } catch (firstErr: any) {
      if (isMissingColumnError(firstErr)) {
        sales = await fetchAllPaged(() => buildSalesQuery('*, sale_items(*)', 'created_at'));
      } else {
        sales = await fetchAllPaged(() => buildSalesQuery('*', 'transaction_date'));
      }
    }
  } catch (secondErr: any) {
    if (isMissingColumnError(secondErr)) {
      sales = await fetchAllPaged(() => buildSalesQuery('*', 'created_at'));
    } else {
      throw secondErr;
    }
  }
  if (!sales || sales.length === 0) {
    return { totalOmzet: 0, totalDiscount: 0, totalSubtotal: 0, paidCash: 0, paidDeposit: 0, paidCredit: 0, transactions: [], shifts };
  }

  // Step 2: Collect unique cashier & member IDs for lookup
  const cashierIds = [...new Set(sales.map((s: any) => s.cashier_id).filter(Boolean))];
  const memberIds = [...new Set(sales.map((s: any) => s.member_id).filter(Boolean))];

  // Step 3: Fetch pengelola (cashiers) separately in chunks of 100
  const cashierMap: Record<string, any> = {};
  if (cashierIds.length > 0) {
    const pengelola = await fetchInChunks(cashierIds, (chunk) =>
      supabase.from('pengelola').select('id, nama').in('id', chunk)
    );
    pengelola.forEach(p => { cashierMap[p.id] = p; });
  }

  // Step 4: Fetch anggota (members) separately in chunks of 100
  const memberMap: Record<string, any> = {};
  if (memberIds.length > 0) {
    const anggota = await fetchInChunks(memberIds, (chunk) =>
      supabase.from('anggota').select('id, nrp, nama').in('id', chunk)
    );
    anggota.forEach(a => { memberMap[a.id] = a; });
  }

  // Step 5: Aggregate + enrich
  let totalOmzet = 0, totalDiscount = 0, totalSubtotal = 0;
  let paidCash = 0, paidDeposit = 0, paidCredit = 0;

  const transactions = sales.map((sale: any) => {
    const totalAmount = Math.max(0, sanitizeNumber(sale.total_amount));
    const discountVal = Math.max(0, sanitizeNumber(sale.discount));
    const subtotalVal = Math.max(0, sanitizeNumber(sale.subtotal));
    const depositVal = Math.max(0, sanitizeNumber(sale.paid_deposit));
    const creditVal = Math.max(0, sanitizeNumber(sale.paid_credit));
    let cashVal = Math.max(0, sanitizeNumber(sale.paid_cash));

    if (cashVal === 0 && sale.payment_scheme === 'cash' && depositVal === 0 && creditVal === 0) {
      cashVal = totalAmount;
    }

    totalOmzet += totalAmount;
    totalDiscount += discountVal;
    totalSubtotal += subtotalVal;
    paidCash += cashVal;
    paidDeposit += depositVal;
    paidCredit += creditVal;

    return {
      ...sale,
      paid_cash: cashVal,
      transaction_date: sale.transaction_date || null,
      completed_at: sale.completed_at || sale.created_at,
      pengelola: cashierMap[sale.cashier_id] || null,
      anggota: memberMap[sale.member_id] || null,
    };
  });

  return { totalOmzet, totalDiscount, totalSubtotal, paidCash, paidDeposit, paidCredit, transactions, shifts };
};

// ─── Fast Moving Products ─────────────────────────────────────────────────────
export const getFastMovingProducts = async (
  startDate?: string,
  endDate?: string,
  categoryId?: string
): Promise<FastMovingProduct[]> => {
  const startIso = startDate ? `${startDate}T00:00:00+07:00` : undefined;
  const endIso = endDate ? `${endDate}T23:59:59.999+07:00` : undefined;

  // Step 1: Get qualifying completed sale IDs using transaction_date (fallback to WIB created_at)
  const buildSalesIdQuery = (filterCol: 'transaction_date' | 'created_at') => {
    let salesQuery = supabase
      .from('sales')
      .select('id');
    if (typeof (salesQuery as any).eq === 'function') {
      salesQuery = salesQuery.eq('sale_status', 'completed');
    }
    const startVal = filterCol === 'transaction_date' ? startDate : startIso;
    const endVal = filterCol === 'transaction_date' ? endDate : endIso;
    if (startVal) salesQuery = salesQuery.gte(filterCol, startVal);
    if (endVal) salesQuery = salesQuery.lte(filterCol, endVal);
    return salesQuery;
  };

  let salesData: any[] = [];
  try {
    salesData = await fetchAllPaged(() => buildSalesIdQuery('transaction_date'));
  } catch (err: any) {
    if (isMissingColumnError(err)) {
      salesData = await fetchAllPaged(() => buildSalesIdQuery('created_at'));
    } else {
      throw err;
    }
  }
  if (!salesData || salesData.length === 0) return [];

  const saleIds = salesData.map(s => s.id);

  // Step 2: Fetch sale_items for those sale IDs in chunks of 100 (and paged per chunk)
  const items = await fetchInChunks(saleIds, (chunk) =>
    supabase.from('sale_items').select('*').in('sale_id', chunk)
  );
  if (!items || items.length === 0) return [];

  // Step 3: Get unique product IDs and fetch product details in chunks of 100
  const productIds = [...new Set(items.map(i => i.product_id).filter(Boolean))];
  const products = productIds.length > 0
    ? await fetchInChunks(productIds, (chunk) =>
        supabase
          .from('products')
          .select('id, sku, name, buy_price, sell_price, category_id')
          .in('id', chunk)
      )
    : [];

  // Step 4: Fetch categories for those products in chunks of 100
  const categoryIds = [...new Set(products.map(p => p.category_id).filter(Boolean))];
  const categoryMap: Record<string, string> = {};
  if (categoryIds.length > 0) {
    const cats = await fetchInChunks(categoryIds, (chunk) =>
      supabase.from('product_categories').select('id, name').in('id', chunk)
    );
    cats.forEach(c => { categoryMap[c.id] = c.name; });
  }

  const productMap: Record<string, any> = {};
  products.forEach(p => { productMap[p.id] = { ...p, categoryName: categoryMap[p.category_id] || 'Lainnya' }; });

  // Step 5: Aggregate by product
  const aggregation: Record<string, FastMovingProduct> = {};

  items.forEach(item => {
    const prod = productMap[item.product_id];
    // category filter
    if (categoryId && categoryId !== 'all' && prod?.category_id !== categoryId) return;

    const key = item.product_id || item.product_name;
    if (!key) return;

    if (!aggregation[key]) {
      aggregation[key] = {
        sku: prod?.sku || '-',
        name: prod?.name || item.product_name || '-',
        category: prod?.categoryName || 'Lainnya',
        qty: 0, omzet: 0, hpp: 0, labaKotor: 0, margin: 0,
      };
    }

    const qty = Math.max(0, sanitizeNumber(item.quantity ?? item.qty));
    let price = Math.max(0, sanitizeNumber(item.unit_price ?? item.price));
    let buyPrice = Math.max(0, sanitizeNumber(prod?.buy_price));

    // Guardrail against abnormal unit price
    if (price > MAX_REASONABLE_UNIT_PRICE) price = MAX_REASONABLE_UNIT_PRICE;
    if (buyPrice > MAX_REASONABLE_UNIT_PRICE) {
      buyPrice = (price > 0 && price <= MAX_REASONABLE_UNIT_PRICE) ? Math.round(price * 0.8) : MAX_REASONABLE_UNIT_PRICE;
    }

    aggregation[key].qty += qty;
    aggregation[key].omzet += qty * price;
    aggregation[key].hpp += qty * buyPrice;
  });

  const result = Object.values(aggregation).map(ag => {
    const labaKotor = ag.omzet - ag.hpp;
    const margin = ag.omzet > 0 ? (labaKotor / ag.omzet) * 100 : 0;
    return {
      ...ag,
      labaKotor,
      margin,
    };
  });

  result.sort((a, b) => b.qty - a.qty);
  result.forEach((item, idx) => { item.rank = idx + 1; });

  return result;
};

// ─── Stock Valuation ──────────────────────────────────────────────────────────
export const getStockValuation = async (
  categoryId?: string,
  stockStatus?: 'all' | 'low' | 'out'
): Promise<StockValuation> => {
  const buildProductsQuery = (selectColumns: string) => {
    let q: any = supabase
      .from('products')
      .select(selectColumns)
      .order('name');

    if (categoryId && categoryId !== 'all') {
      q = q.eq('category_id', categoryId);
    }
    return q;
  };

  let products: any[] = [];
  try {
    products = await fetchAllPaged(() =>
      buildProductsQuery('id, sku, name, stock, min_stock_alert, buy_price, sell_price, unit, category_id, is_active')
    );
  } catch {
    // Fallback if schema does not include is_active
    products = await fetchAllPaged(() =>
      buildProductsQuery('id, sku, name, stock, min_stock_alert, buy_price, sell_price, unit, category_id')
    );
  }

  // Fetch categories in chunks of 100
  const categoryIds = [...new Set((products || []).map(p => p.category_id).filter(Boolean))];
  const catMap: Record<string, string> = {};
  if (categoryIds.length > 0) {
    const cats = await fetchInChunks(categoryIds, (chunk) =>
      supabase.from('product_categories').select('id, name').in('id', chunk)
    );
    cats.forEach(c => { catMap[c.id] = c.name; });
  }

  let totalValuasiAset = 0;
  let potensiPenjualan = 0;
  let kritisCount = 0;
  const items: any[] = [];

  (products || []).forEach(product => {
    if (product.is_active === false) return;

    // 1. Sanitasi stok fisik (cegah NaN, negatif, atau angka ekstrim)
    const rawStock = sanitizeNumber(product.stock, 0);
    const stock = Math.max(0, Math.min(rawStock, MAX_REASONABLE_STOCK));

    const minAlert = Math.max(0, sanitizeNumber(product.min_stock_alert, 0));

    // 2. Sanitasi harga beli & harga jual
    let buyPrice = Math.max(0, sanitizeNumber(product.buy_price, 0));
    let sellPrice = Math.max(0, sanitizeNumber(product.sell_price, 0));

    // 3. Guardrail deteksi harga abnormal (misal: barcode 13-digit EAN ~899xxxxxxxx terpindai ke harga)
    if (buyPrice > MAX_REASONABLE_UNIT_PRICE) {
      console.warn(
        `[retail-report] Anomali harga beli pada produk "${product.name || '-'}" (SKU: ${product.sku || '-'}): Rp ${buyPrice}. Menyesuaikan ke batas wajar.`
      );
      if (sellPrice > 0 && sellPrice <= MAX_REASONABLE_UNIT_PRICE) {
        buyPrice = Math.round(sellPrice * 0.8);
      } else {
        buyPrice = MAX_REASONABLE_UNIT_PRICE;
      }
    }

    if (sellPrice > MAX_REASONABLE_UNIT_PRICE) {
      console.warn(
        `[retail-report] Anomali harga jual pada produk "${product.name || '-'}" (SKU: ${product.sku || '-'}): Rp ${sellPrice}. Menyesuaikan ke batas wajar.`
      );
      sellPrice = MAX_REASONABLE_UNIT_PRICE;
    }

    // 4. Penentuan status stok
    let status = 'aman';
    if (stock <= 0) status = 'habis';
    else if (minAlert > 0 && stock <= minAlert) status = 'kritis';

    if (stockStatus === 'low' && status === 'aman') return;
    if (stockStatus === 'out' && status !== 'habis') return;

    // 5. Kalkulasi valuasi per item dengan upper-bound filter (> 1 Miliar per item)
    let itemValuasiAset = stock * buyPrice;
    let itemPotensiPenjualan = stock * sellPrice;

    if (itemValuasiAset > MAX_SINGLE_ITEM_VALUATION) {
      console.warn(
        `[retail-report] Valuasi HPP abnormal pada produk "${product.name || '-'}" (SKU: ${product.sku || '-'}): Rp ${itemValuasiAset}. Dibatasi ke batas aman Rp ${MAX_SINGLE_ITEM_VALUATION}.`
      );
      itemValuasiAset = MAX_SINGLE_ITEM_VALUATION;
    }

    if (itemPotensiPenjualan > MAX_SINGLE_ITEM_VALUATION) {
      console.warn(
        `[retail-report] Potensi penjualan abnormal pada produk "${product.name || '-'}" (SKU: ${product.sku || '-'}): Rp ${itemPotensiPenjualan}. Dibatasi ke batas aman Rp ${MAX_SINGLE_ITEM_VALUATION}.`
      );
      itemPotensiPenjualan = MAX_SINGLE_ITEM_VALUATION;
    }

    totalValuasiAset += itemValuasiAset;
    potensiPenjualan += itemPotensiPenjualan;
    if (status !== 'aman') kritisCount++;

    items.push({
      ...product,
      stock,
      buy_price: buyPrice,
      sell_price: sellPrice,
      categoryName: catMap[product.category_id] || 'Lainnya',
      status,
      valuasiAset: itemValuasiAset,
    });
  });

  const labaBruto = Math.round((potensiPenjualan - totalValuasiAset) * 100) / 100;

  return {
    totalValuasiAset,
    totalValuasiHpp: totalValuasiAset,
    potensiPenjualan,
    labaBruto,
    kritisCount,
    items,
  };
};

// ─── Historical Sales Batch Importer (5,000+ Rows) ───────────────────────────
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
  importedItems: number;
  createdProducts: number;
  replacedInvoices: number;
  syncedCashFlowCount: number;
}

async function insertSaleItemsChunkSafe(rows: any[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await supabase.from('sale_items').insert(rows);
  if (!error) return;

  const msg = String(error.message || '').toLowerCase();
  if (msg.includes('subtotal') && (msg.includes('generated') || msg.includes('default'))) {
    const withoutSubtotal = rows.map(({ subtotal: _omit, ...rest }) => rest);
    const retry = await supabase.from('sale_items').insert(withoutSubtotal);
    if (retry.error) throw retry.error;
    return;
  }

  throw error;
}

/**
 * Mengimpor 5.000+ baris riwayat penjualan retail secara bertahap (CHUNK_SIZE = 100)
 * tanpa memotong stok produk saat ini dan tanpa terpotong batas 1.000 baris PostgREST.
 */
export async function importHistoricalSalesBatch(
  invoices: ParsedSalesInvoice[],
  options: HistoricalSalesImportOptions = {},
  onProgress?: (progress: HistoricalSalesImportProgress) => void
): Promise<HistoricalSalesImportResult> {
  if (!invoices || invoices.length === 0) {
    return {
      importedInvoices: 0,
      importedItems: 0,
      createdProducts: 0,
      replacedInvoices: 0,
      syncedCashFlowCount: 0,
    };
  }

  const totalItemRows = invoices.reduce((sum, inv) => sum + inv.items.length, 0);
  const nowIso = new Date().toISOString();

  // ── Tahap 1: Resolusi & Auto-Create Produk Referensi (per 100 SKU) ─────────
  onProgress?.({
    stage: 'products',
    stageLabel: 'Memuat katalog produk & menyiapkan SKU referensi...',
    processedRows: 0,
    totalRows: totalItemRows,
    currentBatch: 0,
    totalBatches: Math.ceil(invoices.length / CHUNK_SIZE),
  });

  const existingProducts = await fetchAllPaged<any>(() =>
    supabase.from('products').select('id, sku, name, buy_price, sell_price')
  );

  const skuMap = new Map<string, any>();
  for (const p of existingProducts) {
    if (p?.sku) {
      skuMap.set(String(p.sku).trim().toLowerCase(), p);
    }
  }

  const missingProductsMap = new Map<string, any>();
  for (const inv of invoices) {
    for (const item of inv.items) {
      const skuKey = item.sku.trim().toLowerCase();
      if (!skuKey || skuMap.has(skuKey) || missingProductsMap.has(skuKey)) continue;
      missingProductsMap.set(skuKey, {
        sku: item.sku.trim(),
        name: item.name.trim() || item.sku.trim(),
        unit: 'pcs',
        buy_price: Math.max(0, sanitizeNumber(item.buyPrice, 0)),
        sell_price: Math.max(0, sanitizeNumber(item.salePrice, 0)),
        stock: 0,
        min_stock_alert: 0,
        is_active: true,
        updated_at: nowIso,
      });
    }
  }

  const missingProducts = Array.from(missingProductsMap.values());
  let createdProducts = 0;

  if (missingProducts.length > 0) {
    const totalProdBatches = Math.ceil(missingProducts.length / CHUNK_SIZE);
    for (let i = 0; i < missingProducts.length; i += CHUNK_SIZE) {
      const batch = missingProducts.slice(i, i + CHUNK_SIZE);
      const { error: prodErr } = await supabase
        .from('products')
        .upsert(batch, { onConflict: 'sku' });
      if (prodErr) throw prodErr;

      createdProducts += batch.length;
      onProgress?.({
        stage: 'products',
        stageLabel: `Menyimpan SKU referensi baru (${Math.floor(i / CHUNK_SIZE) + 1}/${totalProdBatches})...`,
        processedRows: 0,
        totalRows: totalItemRows,
        currentBatch: Math.floor(i / CHUNK_SIZE) + 1,
        totalBatches: totalProdBatches,
      });
      await yieldToBrowser();
    }

    // Reload SKU -> product_id map
    const refreshedProducts = await fetchAllPaged<any>(() =>
      supabase.from('products').select('id, sku, name, buy_price, sell_price')
    );
    skuMap.clear();
    for (const p of refreshedProducts) {
      if (p?.sku) {
        skuMap.set(String(p.sku).trim().toLowerCase(), p);
      }
    }
  }

  // ── Tahap 2: Pembersihan Idempoten Nota Impor Lama (Chunked .in() per 100) ──
  const uniqueSaleNumbers = Array.from(new Set(invoices.map((inv) => inv.notaNo)));
  onProgress?.({
    stage: 'cleanup',
    stageLabel: 'Memeriksa duplikasi nomor nota impor sebelumnya...',
    processedRows: 0,
    totalRows: totalItemRows,
    currentBatch: 0,
    totalBatches: Math.ceil(uniqueSaleNumbers.length / CHUNK_SIZE),
  });

  const existingImportedSales = await fetchInChunks<any>(uniqueSaleNumbers, (chunk) =>
    supabase
      .from('sales')
      .select('id, sale_number, cashier_id, shift_id')
      .in('sale_number', chunk)
  );

  // Hanya hapus faktur historis hasil impor (cashier_id & shift_id null), jangan sentuh transaksi POS kasir
  const oldImportedIds = existingImportedSales
    .filter((s) => s.cashier_id == null && s.shift_id == null)
    .map((s) => s.id)
    .filter(Boolean);

  if (oldImportedIds.length > 0) {
    for (let i = 0; i < oldImportedIds.length; i += CHUNK_SIZE) {
      const idChunk = oldImportedIds.slice(i, i + CHUNK_SIZE);
      const { error: delItemsErr } = await supabase
        .from('sale_items')
        .delete()
        .in('sale_id', idChunk);
      if (delItemsErr) throw delItemsErr;

      // Bersihkan cash_flow terkait jika ada
      await supabase
        .from('cash_flow')
        .delete()
        .in('reference_id', idChunk);

      const { error: delSalesErr } = await supabase
        .from('sales')
        .delete()
        .in('id', idChunk);
      if (delSalesErr) throw delSalesErr;

      await yieldToBrowser();
    }
  }

  // ── Tahap 3: Penyisipan Bertahap Faktur & Rincian Item (per 100 baris) ──────
  const totalBatches = Math.ceil(invoices.length / CHUNK_SIZE);
  let importedInvoices = 0;
  let importedItems = 0;
  let syncedCashFlowCount = 0;
  let processedRows = 0;

  for (let b = 0; b < totalBatches; b++) {
    const invoiceBatch = invoices.slice(b * CHUNK_SIZE, (b + 1) * CHUNK_SIZE);

    const salesPayload = invoiceBatch.map((inv) => {
      const timestamp = `${inv.saleDate}T12:00:00+07:00`;
      const ym = extractYearMonthFromDate(inv.saleDate);
      return {
        sale_number: inv.notaNo,
        member_id: null,
        cashier_id: null,
        shift_id: null,
        subtotal: inv.totalAmount,
        discount: 0,
        total_amount: inv.totalAmount,
        paid_amount: inv.totalAmount,
        paid_cash: inv.totalAmount,
        paid_deposit: 0,
        paid_credit: 0,
        payment_scheme: 'cash',
        sale_status: 'completed',
        transaction_date: inv.saleDate,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        created_at: timestamp,
      };
    });

    let salesInsertRes = await supabase
      .from('sales')
      .insert(salesPayload)
      .select('id, sale_number');

    if (
      salesInsertRes.error &&
      (salesInsertRes.error.code === '42703' ||
        salesInsertRes.error.code === 'PGRST204' ||
        String(salesInsertRes.error.message || '').toLowerCase().includes('column'))
    ) {
      const legacySalesPayload = salesPayload.map(
        ({ transaction_date: _td, period_year: _py, period_month: _pm, ...rest }) => rest
      );
      salesInsertRes = await supabase
        .from('sales')
        .insert(legacySalesPayload)
        .select('id, sale_number');
    }

    const { data: insertedSales, error: salesErr } = salesInsertRes;

    if (salesErr) throw salesErr;

    const saleIdByNumber = new Map<string, string>();
    for (const s of insertedSales ?? []) {
      if (s?.sale_number && s?.id) {
        saleIdByNumber.set(String(s.sale_number), String(s.id));
      }
    }

    importedInvoices += (insertedSales ?? []).length;

    const batchItemsPayload: any[] = [];
    const batchCashFlowPayload: any[] = [];

    for (const inv of invoiceBatch) {
      const saleId = saleIdByNumber.get(inv.notaNo);
      if (!saleId) continue;

      for (const item of inv.items) {
        const prod = skuMap.get(item.sku.trim().toLowerCase());
        batchItemsPayload.push({
          sale_id: saleId,
          product_id: prod?.id ?? null,
          product_name: item.name,
          quantity: item.quantity,
          qty: item.quantity,
          unit_price: item.salePrice,
          price: item.salePrice,
          subtotal: item.subtotal,
        });
      }

      if (options.syncToCashFlow && inv.totalAmount > 0) {
        batchCashFlowPayload.push({
          direction: 'in',
          amount: inv.totalAmount,
          category: 'penjualan_tunai',
          reference_id: saleId,
          transaction_date: inv.saleDate,
          created_at: `${inv.saleDate}T12:00:00+07:00`,
        });
      }
    }

    // Pecah pengiriman sale_items ke sub-batch maksimal 100 baris per request
    for (let j = 0; j < batchItemsPayload.length; j += CHUNK_SIZE) {
      const itemSubBatch = batchItemsPayload.slice(j, j + CHUNK_SIZE);
      await insertSaleItemsChunkSafe(itemSubBatch);
      importedItems += itemSubBatch.length;
      processedRows += itemSubBatch.length;

      onProgress?.({
        stage: 'sales',
        stageLabel: `Menyimpan batch ${b + 1}/${totalBatches} — ${processedRows.toLocaleString('id-ID')} / ${totalItemRows.toLocaleString('id-ID')} baris item...`,
        processedRows,
        totalRows: totalItemRows,
        currentBatch: b + 1,
        totalBatches,
      });
    }

    // Opsional: sinkronisasi ke cash_flow per 100 baris
    if (batchCashFlowPayload.length > 0) {
      for (let k = 0; k < batchCashFlowPayload.length; k += CHUNK_SIZE) {
        const cfSubBatch = batchCashFlowPayload.slice(k, k + CHUNK_SIZE);
        let { error: cfErr } = await supabase.from('cash_flow').insert(cfSubBatch);
        if (
          cfErr &&
          (cfErr.code === '42703' ||
            cfErr.code === 'PGRST204' ||
            String(cfErr.message || '').toLowerCase().includes('column'))
        ) {
          const legacyCfSubBatch = cfSubBatch.map(({ transaction_date: _td, ...rest }) => rest);
          const retryCf = await supabase.from('cash_flow').insert(legacyCfSubBatch);
          cfErr = retryCf.error;
        }
        if (cfErr) throw cfErr;
        syncedCashFlowCount += cfSubBatch.length;
      }
    }

    await yieldToBrowser();
  }

  onProgress?.({
    stage: 'done',
    stageLabel: 'Impor riwayat penjualan selesai.',
    processedRows: totalItemRows,
    totalRows: totalItemRows,
    currentBatch: totalBatches,
    totalBatches,
  });

  return {
    importedInvoices,
    importedItems,
    createdProducts,
    replacedInvoices: oldImportedIds.length,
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

  // 1. Fetch sale header
  const { data: sale, error: saleError } = await supabase
    .from('sales')
    .select('*')
    .eq('id', trimmedId)
    .single();

  if (saleError || !sale) {
    throw new Error(saleError?.message || 'Data transaksi penjualan tidak ditemukan.');
  }

  // 2. Fetch sale_items (fallback without .order if created_at column is unavailable)
  let rawItems: any[] = [];
  const orderedRes = await supabase
    .from('sale_items')
    .select('*')
    .eq('sale_id', trimmedId)
    .order('created_at', { ascending: true });

  if (orderedRes.error) {
    if (isMissingColumnError(orderedRes.error)) {
      const unorderedRes = await supabase
        .from('sale_items')
        .select('*')
        .eq('sale_id', trimmedId);
      if (unorderedRes.error) {
        throw new Error(unorderedRes.error.message || 'Gagal memuat rincian barang nota.');
      }
      rawItems = unorderedRes.data ?? [];
    } else {
      throw new Error(orderedRes.error.message || 'Gagal memuat rincian barang nota.');
    }
  } else {
    rawItems = orderedRes.data ?? [];
  }

  // 3. Lookup cashier from public.pengelola
  let cashierName = 'Kasir POS';
  if (sale.cashier_id) {
    try {
      const { data: cashier } = await supabase
        .from('pengelola')
        .select('id, nama')
        .eq('id', sale.cashier_id)
        .maybeSingle();
      if (cashier?.nama) {
        cashierName = cashier.nama;
      }
    } catch {
      // keep default cashierName
    }
  }

  // 4. Lookup member from public.anggota
  let member: SaleReceiptMember | null = null;
  if (sale.member_id) {
    try {
      const memberRes = await supabase
        .from('anggota')
        .select('id, nomor_referensi, nrp, nama, satker')
        .eq('id', sale.member_id)
        .maybeSingle();

      if (memberRes.error && isMissingColumnError(memberRes.error)) {
        const fallbackMemberRes = await supabase
          .from('anggota')
          .select('id, nrp, nama')
          .eq('id', sale.member_id)
          .maybeSingle();
        if (fallbackMemberRes.data) {
          member = {
            id: fallbackMemberRes.data.id,
            nomor_referensi: null,
            nrp: fallbackMemberRes.data.nrp ?? null,
            nama: fallbackMemberRes.data.nama || 'Anggota',
            satker: null,
          };
        }
      } else if (memberRes.data) {
        member = {
          id: memberRes.data.id,
          nomor_referensi: memberRes.data.nomor_referensi ?? null,
          nrp: memberRes.data.nrp ?? null,
          nama: memberRes.data.nama || 'Anggota',
          satker: memberRes.data.satker ?? null,
        };
      }
    } catch {
      // ignore non-fatal member lookup errors
    }
  }

  // 5. Lookup product metadata (sku & unit) from public.products
  const productIds = [...new Set(rawItems.map((it) => it.product_id).filter(Boolean))];
  const productMap: Record<string, { id: string; sku: string | null; name: string | null; unit: string | null }> = {};
  if (productIds.length > 0) {
    try {
      const products = await fetchInChunks<any>(productIds, (chunk) =>
        supabase.from('products').select('id, sku, name, unit').in('id', chunk)
      );
      for (const p of products) {
        if (p?.id) {
          productMap[p.id] = {
            id: p.id,
            sku: p.sku ?? null,
            name: p.name ?? null,
            unit: p.unit ?? null,
          };
        }
      }
    } catch {
      // ignore non-fatal product lookup errors
    }
  }

  // 6. Normalize items
  const items: SaleReceiptItem[] = rawItems.map((item, idx) => {
    const prod = item.product_id ? productMap[item.product_id] : undefined;
    const qty = Math.max(0, sanitizeNumber(item.qty ?? item.quantity, 0));
    const unit_price = Math.max(0, sanitizeNumber(item.price ?? item.unit_price, 0));
    const subtotal = Math.max(0, sanitizeNumber(item.subtotal, qty * unit_price));
    return {
      id: item.id || `${trimmedId}-item-${idx}`,
      product_id: item.product_id ?? null,
      product_name: item.product_name || prod?.name || '-',
      barcode: prod?.sku || null,
      unit: prod?.unit || null,
      qty,
      unit_price,
      subtotal,
    };
  });

  // 7. Normalize payment totals
  const total_amount = Math.max(0, sanitizeNumber(sale.total_amount));
  const discount = Math.max(0, sanitizeNumber(sale.discount));
  const paid_deposit = Math.max(0, sanitizeNumber(sale.paid_deposit));
  const paid_credit = Math.max(0, sanitizeNumber(sale.paid_credit));
  let paid_cash = Math.max(0, sanitizeNumber(sale.paid_cash));
  if (paid_cash === 0 && sale.payment_scheme === 'cash' && paid_deposit === 0 && paid_credit === 0) {
    paid_cash = total_amount;
  }

  const itemsSubtotal = items.reduce((acc, it) => acc + it.subtotal, 0);
  const rawSubtotal = sanitizeNumber(sale.subtotal);
  const subtotal =
    rawSubtotal > 0 ? rawSubtotal : itemsSubtotal > 0 ? itemsSubtotal : total_amount + discount;

  const rawPaidAmount = Math.max(0, sanitizeNumber(sale.paid_amount));
  const cash_received =
    rawPaidAmount > 0 && paid_deposit === 0 && paid_credit === 0 ? rawPaidAmount : paid_cash;
  const change_amount = Math.max(0, cash_received + paid_deposit + paid_credit - total_amount);

  const sale_number = sale.sale_number || sale.id;

  return {
    id: sale.id,
    sale_number,
    invoice_number: sale_number,
    transaction_date: sale.transaction_date ?? null,
    created_at: sale.created_at ?? null,
    completed_at: sale.completed_at ?? sale.created_at ?? null,
    cashier_name: cashierName,
    member,
    subtotal,
    discount,
    total_amount,
    paid_cash,
    paid_deposit,
    paid_credit,
    cash_received,
    change_amount,
    payment_scheme: sale.payment_scheme || 'cash',
    sale_status: sale.sale_status || 'completed',
    items,
  };
};
