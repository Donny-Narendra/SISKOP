import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

const MAX_SINGLE_ITEM_VALUATION = 1_000_000_000;
const MAX_REASONABLE_UNIT_PRICE = 100_000_000;
const MAX_REASONABLE_STOCK = 100_000;

interface EodSaleRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  cashier_id: string | null;
  shift_id: string | null;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string;
  period_year: number | null;
  period_month: number | null;
  notes: string | null;
  created_at: string;
  member_nomor_referensi: string | null;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  cashier_name: string | null;
}

interface EodSaleItemRow {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  price: number;
  buy_price: number;
  subtotal: number;
  master_buy_price: number | null;
}

interface EodSaleCogsRow {
  sale_id: string;
  total_cogs: number | null;
}

function isValidIsoTimestamp(value: string): boolean {
  if (!value || /^\d+$/.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

function computeMaxCreatedAt(rows: ReadonlyArray<{ created_at?: string | null }>): string | null {
  let maxVal: string | null = null;
  for (const row of rows) {
    const ts = typeof row.created_at === 'string' ? row.created_at.trim() : '';
    if (!ts) continue;
    if (maxVal === null || ts > maxVal) {
      maxVal = ts;
    }
  }
  return maxVal;
}

interface ShiftRow {
  id: string;
  cashier_id: string;
  shift_number: string;
  opened_at: string;
  closed_at: string | null;
  initial_cash: number;
  cash_sales: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  status: 'open' | 'closed';
  notes: string | null;
  created_at: string;
  cashier_name: string | null;
}

interface ShiftLiveRow {
  shift_id: string | null;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
}

interface FastMovingAggRow {
  item_key: string;
  product_id: string | null;
  sku: string | null;
  name: string;
  category: string | null;
  qty: number;
  omzet: number;
  hpp: number;
}

interface StockValuationRow {
  id: string;
  sku: string;
  name: string;
  stock: number;
  min_stock_alert: number;
  buy_price: number;
  sell_price: number;
  unit: string;
  category_id: string | null;
  category_name: string | null;
  is_active: number;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function computeSaleCashPortion(sale: {
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
}): number {
  const depositVal = Math.max(0, Number(sale.paid_deposit ?? 0));
  const creditVal = Math.max(0, Number(sale.paid_credit ?? 0));
  const totalAmount = Math.max(
    0,
    Number(sale.total_amount ?? Number(sale.paid_cash ?? 0) + depositVal + creditVal)
  );
  const maxCashPortion = Math.max(0, totalAmount - (depositVal + creditVal));
  const cashVal = Math.max(0, Number(sale.paid_cash ?? 0));

  if (cashVal > 0) {
    return Math.min(cashVal, maxCashPortion);
  }
  if (depositVal === 0 && creditVal === 0 && sale.payment_scheme === 'cash') {
    return totalAmount;
  }
  return 0;
}

async function fetchShiftsWithLiveSales(
  db: D1Database,
  startDate: string,
  endDate: string,
  cashierId?: string,
  options?: { createdAfter?: string }
) {
  const startIso = new Date(`${startDate}T00:00:00+07:00`).toISOString();
  const endIso = new Date(`${endDate}T23:59:59.999+07:00`).toISOString();
  const createdAfter = options?.createdAfter?.trim() || '';

  const whereClauses = [
    `((cs.opened_at >= ? AND cs.opened_at <= ?)
      OR (cs.closed_at IS NOT NULL AND cs.closed_at >= ? AND cs.closed_at <= ?)
      OR EXISTS (
        SELECT 1 FROM sales sx
        WHERE sx.shift_id = cs.id
          AND sx.transaction_date BETWEEN ? AND ?
          AND LOWER(COALESCE(sx.sale_status, 'completed')) NOT IN ('cancelled', 'parked')
      ))`,
  ];
  const bindings: unknown[] = [startIso, endIso, startIso, endIso, startDate, endDate];

  if (createdAfter) {
    whereClauses.unshift(
      `(cs.status = 'open' OR cs.opened_at > ? OR (cs.closed_at IS NOT NULL AND cs.closed_at > ?))`
    );
    bindings.unshift(createdAfter, createdAfter);
  }

  if (cashierId && cashierId !== 'all') {
    whereClauses.push('cs.cashier_id = ?');
    bindings.push(cashierId);
  }

  const orderByClause = createdAfter ? 'ORDER BY +cs.opened_at DESC' : 'ORDER BY cs.opened_at DESC';

  const shiftsRes = await db
    .prepare(
      `SELECT cs.*, u.full_name AS cashier_name
       FROM cashier_shifts cs
       LEFT JOIN users u ON u.id = cs.cashier_id
       WHERE ${whereClauses.join(' AND ')}
       ${orderByClause}`
    )
    .bind(...bindings)
    .all<ShiftRow>();

  const rows = shiftsRes.results ?? [];
  if (rows.length === 0) return [];

  const shiftIds = rows.map((r) => r.id);
  const aggMap = new Map<
    string,
    { cash: number; deposit: number; credit: number; total: number; count: number }
  >();

  const CHUNK = 80;
  for (let i = 0; i < shiftIds.length; i += CHUNK) {
    const slice = shiftIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const salesRes = await db
      .prepare(
        `SELECT shift_id, total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme
         FROM sales
         WHERE shift_id IN (${placeholders})
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')`
      )
      .bind(...slice)
      .all<ShiftLiveRow>();

    for (const s of salesRes.results ?? []) {
      if (!s.shift_id) continue;
      const cur = aggMap.get(s.shift_id) || {
        cash: 0,
        deposit: 0,
        credit: 0,
        total: 0,
        count: 0,
      };
      const cashVal = computeSaleCashPortion(s);
      const depVal = Math.max(0, Number(s.paid_deposit ?? 0));
      const crVal = Math.max(0, Number(s.paid_credit ?? 0));
      const totVal = Math.max(0, Number(s.total_amount ?? 0));

      cur.cash += cashVal;
      cur.deposit += depVal;
      cur.credit += crVal;
      cur.total += totVal;
      if (cashVal > 0 || totVal > 0) cur.count += 1;
      aggMap.set(s.shift_id, cur);
    }
  }

  return rows.map((row) => {
    const agg = aggMap.get(row.id);
    const initialCash = Math.max(0, Number(row.initial_cash ?? 0));
    const snapshotCash = Math.max(0, Number(row.cash_sales ?? 0));
    const actualCash = Math.max(0, Number(row.actual_cash ?? 0));
    const liveCash = agg?.cash ?? 0;
    const depositSales = agg?.deposit ?? 0;
    const creditSales = agg?.credit ?? 0;
    const nonCashSales = depositSales + creditSales;
    const transactionCount = agg?.count ?? 0;
    const isOpen = row.status === 'open' || !row.closed_at;

    const cashSales = isOpen
      ? liveCash
      : snapshotCash === 0 && liveCash > 0
      ? liveCash
      : snapshotCash;
    const expectedCash = initialCash + cashSales;
    const totalSales =
      agg && agg.total > 0 ? Math.max(agg.total, cashSales + nonCashSales) : cashSales + nonCashSales;
    const difference = isOpen ? 0 : actualCash - expectedCash;

    return {
      id: row.id,
      cashier_id: row.cashier_id,
      cashier_name: row.cashier_name ?? 'Kasir POS',
      shift_number: row.shift_number,
      opened_at: row.opened_at,
      closed_at: row.closed_at ?? null,
      initial_cash: initialCash,
      cash_sales: cashSales,
      deposit_sales: depositSales,
      credit_sales: creditSales,
      non_cash_sales: nonCashSales,
      total_sales: totalSales,
      transaction_count: transactionCount,
      expected_cash: expectedCash,
      actual_cash: actualCash,
      difference,
      status: row.status,
      notes: row.notes ?? null,
      created_at: row.created_at,
    };
  });
}

async function fetchEodReport(
  db: D1Database,
  startDate: string,
  endDate: string,
  cashierId?: string,
  options?: { createdAfter?: string; includeItems?: boolean }
) {
  const createdAfter = options?.createdAfter?.trim() || '';
  const includeItems = Boolean(options?.includeItems);

  const whereClauses = createdAfter
    ? [
        's.created_at > ?',
        '+s.transaction_date BETWEEN ? AND ?',
        "LOWER(COALESCE(s.sale_status, 'completed')) NOT IN ('cancelled', 'parked')",
      ]
    : [
        's.transaction_date BETWEEN ? AND ?',
        "LOWER(COALESCE(s.sale_status, 'completed')) NOT IN ('cancelled', 'parked')",
      ];
  const bindings: unknown[] = createdAfter
    ? [createdAfter, startDate, endDate]
    : [startDate, endDate];

  if (cashierId && cashierId !== 'all') {
    whereClauses.push('s.cashier_id = ?');
    bindings.push(cashierId);
  }

  const whereSql = whereClauses.join(' AND ');
  const salesOrderBy = createdAfter
    ? 'ORDER BY s.created_at ASC'
    : 'ORDER BY s.transaction_date DESC, s.created_at DESC';

  const [salesRes, shifts] = await Promise.all([
    db
      .prepare(
        `SELECT
           s.*,
           a.nomor_referensi AS member_nomor_referensi,
           a.nrp AS member_nrp,
           a.nama AS member_nama,
           a.satker AS member_satker,
           u.full_name AS cashier_name
         FROM sales s
         LEFT JOIN anggota a ON a.id = s.member_id
         LEFT JOIN users u ON u.id = s.cashier_id
         WHERE ${whereSql}
         ${salesOrderBy}`
      )
      .bind(...bindings)
      .all<EodSaleRow>(),
    fetchShiftsWithLiveSales(db, startDate, endDate, cashierId, {
      createdAfter: createdAfter || undefined,
    }),
  ]);

  const salesRows = salesRes.results ?? [];
  const serverNow = new Date(Date.now() - 2000).toISOString();

  const cogsBySaleId = new Map<string, number>();
  const itemsBySaleId = new Map<
    string,
    Array<{
      id: string;
      sale_id: string;
      product_id: string | null;
      product_name: string;
      qty: number;
      quantity: number;
      price: number;
      unit_price: number;
      buy_price: number;
      subtotal: number;
    }>
  >();

  if (salesRows.length > 0) {
    const saleIds = Array.from(new Set(salesRows.map((s) => s.id)));
    const CHUNK = 80;

    if (!includeItems) {
      for (let i = 0; i < saleIds.length; i += CHUNK) {
        const slice = saleIds.slice(i, i + CHUNK);
        const placeholders = slice.map(() => '?').join(', ');
        const cogsRes = await db
          .prepare(
            `SELECT
               si.sale_id,
               SUM(
                 (CASE WHEN COALESCE(si.qty, 0) > 0 THEN si.qty ELSE 0 END) *
                 (CASE WHEN COALESCE(si.buy_price, 0) > 0 THEN si.buy_price ELSE (CASE WHEN COALESCE(p.buy_price, 0) > 0 THEN p.buy_price ELSE 0 END) END)
               ) AS total_cogs
             FROM sale_items si
             LEFT JOIN products p ON p.id = si.product_id
             WHERE si.sale_id IN (${placeholders})
             GROUP BY si.sale_id`
          )
          .bind(...slice)
          .all<EodSaleCogsRow>();

        for (const row of cogsRes.results ?? []) {
          if (!row.sale_id) continue;
          const prev = cogsBySaleId.get(row.sale_id) ?? 0;
          cogsBySaleId.set(row.sale_id, prev + Math.max(0, Number(row.total_cogs ?? 0)));
        }
      }
    } else {
      for (let i = 0; i < saleIds.length; i += CHUNK) {
        const slice = saleIds.slice(i, i + CHUNK);
        const placeholders = slice.map(() => '?').join(', ');
        const itemsRes = await db
          .prepare(
            `SELECT
               si.id, si.sale_id, si.product_id, si.product_name,
               si.qty, si.price, si.buy_price, si.subtotal,
               p.buy_price AS master_buy_price
             FROM sale_items si
             LEFT JOIN products p ON p.id = si.product_id
             WHERE si.sale_id IN (${placeholders})
             ORDER BY si.created_at ASC`
          )
          .bind(...slice)
          .all<EodSaleItemRow>();

        for (const it of itemsRes.results ?? []) {
          const qty = Math.max(0, Number(it.qty ?? 0));
          const unitBuy =
            Number(it.buy_price ?? 0) > 0
              ? Number(it.buy_price)
              : Math.max(0, Number(it.master_buy_price ?? 0));
          const prevCogs = cogsBySaleId.get(it.sale_id) ?? 0;
          cogsBySaleId.set(it.sale_id, prevCogs + qty * unitBuy);

          const arr = itemsBySaleId.get(it.sale_id) || [];
          arr.push({
            id: it.id,
            sale_id: it.sale_id,
            product_id: it.product_id,
            product_name: it.product_name,
            qty,
            quantity: qty,
            price: Number(it.price ?? 0),
            unit_price: Number(it.price ?? 0),
            buy_price: unitBuy,
            subtotal: Number(it.subtotal ?? qty * Number(it.price ?? 0)),
          });
          itemsBySaleId.set(it.sale_id, arr);
        }
      }
    }
  }

  let totalOmzet = 0;
  let totalDiscount = 0;
  let totalSubtotal = 0;
  let paidCash = 0;
  let paidDeposit = 0;
  let paidCredit = 0;
  let totalHpp = 0;

  const transactions = salesRows.map((sale) => {
    const totalAmount = Math.max(0, Number(sale.total_amount ?? 0));
    const discountVal = Math.max(0, Number(sale.discount ?? 0));
    const subtotalVal = Math.max(0, Number(sale.subtotal ?? 0));
    const depositVal = Math.max(0, Number(sale.paid_deposit ?? 0));
    const creditVal = Math.max(0, Number(sale.paid_credit ?? 0));
    const cashVal = computeSaleCashPortion(sale);

    const saleCogs = Math.max(0, Number(cogsBySaleId.get(sale.id) ?? 0));
    const grossProfit = totalAmount - saleCogs;

    totalOmzet += totalAmount;
    totalDiscount += discountVal;
    totalSubtotal += subtotalVal;
    paidCash += cashVal;
    paidDeposit += depositVal;
    paidCredit += creditVal;
    totalHpp += saleCogs;

    return {
      id: sale.id,
      sale_number: sale.sale_number,
      member_id: sale.member_id,
      cashier_id: sale.cashier_id,
      shift_id: sale.shift_id,
      subtotal: subtotalVal,
      discount: discountVal,
      total_amount: totalAmount,
      paid_cash: cashVal,
      paid_deposit: depositVal,
      paid_credit: creditVal,
      payment_scheme: sale.payment_scheme,
      sale_status: sale.sale_status,
      transaction_date: sale.transaction_date,
      period_year: sale.period_year,
      period_month: sale.period_month,
      notes: sale.notes,
      created_at: sale.created_at,
      completed_at: sale.created_at,
      cashier_name: sale.cashier_name ?? 'Kasir POS',
      pengelola: sale.cashier_id
        ? { id: sale.cashier_id, nama: sale.cashier_name ?? 'Kasir POS' }
        : null,
      anggota: sale.member_id
        ? {
            id: sale.member_id,
            nomor_referensi: sale.member_nomor_referensi ?? null,
            nrp: sale.member_nrp ?? '-',
            nama: sale.member_nama ?? 'Anggota',
            satker: sale.member_satker ?? null,
          }
        : null,
      total_cogs: saleCogs,
      gross_profit: grossProfit,
      ...(includeItems ? { sale_items: itemsBySaleId.get(sale.id) || [] } : {}),
    };
  });

  const labaKotor = totalOmzet - totalHpp;
  const serverMaxCreatedAt = computeMaxCreatedAt(salesRows) ?? (createdAfter || null);

  return {
    sync_mode: (createdAfter ? 'delta' : 'full') as 'delta' | 'full',
    delta: Boolean(createdAfter),
    server_max_created_at: serverMaxCreatedAt,
    server_now: serverNow,
    totalOmzet,
    totalDiscount,
    totalSubtotal,
    paidCash,
    paidDeposit,
    paidCredit,
    totalHpp,
    labaKotor,
    transactions,
    shifts,
  };
}

async function fetchFastMovingProducts(
  db: D1Database,
  startDate: string,
  endDate: string,
  categoryId?: string
) {
  const whereClauses = [
    's.transaction_date BETWEEN ? AND ?',
    "LOWER(COALESCE(s.sale_status, 'completed')) NOT IN ('cancelled', 'parked')",
  ];
  const bindings: unknown[] = [startDate, endDate];

  if (categoryId && categoryId !== 'all') {
    whereClauses.push('p.category_id = ?');
    bindings.push(categoryId);
  }

  const res = await db
    .prepare(
      `SELECT
         COALESCE(si.product_id, si.product_name) AS item_key,
         si.product_id AS product_id,
         COALESCE(p.sku, '-') AS sku,
         COALESCE(p.name, si.product_name, '-') AS name,
         COALESCE(pc.name, 'Lainnya') AS category,
         SUM(si.qty) AS qty,
         SUM(CASE WHEN si.subtotal > 0 THEN si.subtotal ELSE si.qty * si.price END) AS omzet,
         SUM(
           si.qty * CASE
             WHEN si.buy_price > 0 THEN si.buy_price
             ELSE COALESCE(p.buy_price, 0)
           END
         ) AS hpp
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN product_categories pc ON pc.id = p.category_id
       WHERE ${whereClauses.join(' AND ')}
       GROUP BY COALESCE(si.product_id, si.product_name)
       ORDER BY qty DESC`
    )
    .bind(...bindings)
    .all<FastMovingAggRow>();

  return (res.results ?? []).map((row, idx) => {
    const qty = Math.max(0, Number(row.qty ?? 0));
    const omzet = Math.max(0, Number(row.omzet ?? 0));
    const hpp = Math.max(0, Number(row.hpp ?? 0));
    const labaKotor = omzet - hpp;
    const margin = omzet > 0 ? (labaKotor / omzet) * 100 : 0;

    return {
      rank: idx + 1,
      product_id: row.product_id ?? null,
      sku: row.sku || '-',
      name: row.name || '-',
      category: row.category || 'Lainnya',
      qty,
      omzet,
      hpp,
      labaKotor,
      margin,
    };
  });
}

async function fetchStockValuation(
  db: D1Database,
  categoryId?: string,
  stockStatus?: string
) {
  const whereClauses = ['p.is_active = 1'];
  const bindings: unknown[] = [];

  if (categoryId && categoryId !== 'all') {
    whereClauses.push('p.category_id = ?');
    bindings.push(categoryId);
  }

  const res = await db
    .prepare(
      `SELECT
         p.id, p.sku, p.name, p.stock, p.min_stock_alert,
         p.buy_price, p.sell_price, p.unit, p.category_id, p.is_active,
         pc.name AS category_name
       FROM products p
       LEFT JOIN product_categories pc ON pc.id = p.category_id
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY p.name ASC`
    )
    .bind(...bindings)
    .all<StockValuationRow>();

  let totalValuasiAset = 0;
  let potensiPenjualan = 0;
  let kritisCount = 0;
  const items: Array<Record<string, unknown>> = [];

  for (const product of res.results ?? []) {
    const rawStock = Number(product.stock ?? 0);
    const stock = Math.max(0, Math.min(rawStock, MAX_REASONABLE_STOCK));
    const minAlert = Math.max(0, Number(product.min_stock_alert ?? 0));
    let buyPrice = Math.max(0, Number(product.buy_price ?? 0));
    let sellPrice = Math.max(0, Number(product.sell_price ?? 0));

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

    items.push({
      id: product.id,
      sku: product.sku,
      name: product.name,
      stock,
      min_stock_alert: minAlert,
      buy_price: buyPrice,
      sell_price: sellPrice,
      unit: product.unit || 'pcs',
      category_id: product.category_id,
      categoryName: product.category_name || 'Lainnya',
      is_active: Number(product.is_active) === 1,
      status,
      valuasiAset: itemValuasiAset,
    });
  }

  const labaBruto = potensiPenjualan - totalValuasiAset;

  return {
    totalValuasiAset,
    totalValuasiHpp: totalValuasiAset,
    potensiPenjualan,
    labaBruto,
    kritisCount,
    items,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const today = getTodayJakartaIso();
  const rawStart = (url.searchParams.get('start_date') || today).trim();
  const rawEnd = (url.searchParams.get('end_date') || today).trim();
  const startDate = isValidYmd(rawStart) ? rawStart : today;
  const endDate = isValidYmd(rawEnd) ? rawEnd : today;

  const section = (url.searchParams.get('section') || 'all').trim().toLowerCase();
  const cashierId = (url.searchParams.get('cashier_id') || '').trim();
  const categoryId = (url.searchParams.get('category_id') || '').trim();
  const stockStatus = (url.searchParams.get('stock_status') || 'all').trim().toLowerCase();
  const createdAfter = (url.searchParams.get('created_after') || '').trim();
  const includeItems = url.searchParams.get('include_items') === '1';

  if (createdAfter && !isValidIsoTimestamp(createdAfter)) {
    return jsonResponse(
      { error: 'Parameter created_after harus berupa ISO timestamp yang valid.' },
      400
    );
  }

  if (section === 'eod') {
    const eod = await fetchEodReport(env.DB, startDate, endDate, cashierId, {
      createdAfter: createdAfter || undefined,
      includeItems,
    });
    return jsonResponse({ start_date: startDate, end_date: endDate, ...eod }, 200);
  }

  if (section === 'fast_moving') {
    const fastMoving = await fetchFastMovingProducts(
      env.DB,
      startDate,
      endDate,
      categoryId
    );
    return jsonResponse(
      { start_date: startDate, end_date: endDate, fast_moving: fastMoving, items: fastMoving },
      200
    );
  }

  if (section === 'stock_valuation') {
    const valuation = await fetchStockValuation(env.DB, categoryId, stockStatus);
    return jsonResponse(valuation, 200);
  }

  if (section === 'shifts') {
    const shifts = await fetchShiftsWithLiveSales(
      env.DB,
      startDate,
      endDate,
      cashierId
    );
    return jsonResponse({ start_date: startDate, end_date: endDate, shifts }, 200);
  }

  const [eod, fastMoving, stockValuation] = await Promise.all([
    fetchEodReport(env.DB, startDate, endDate, cashierId, { includeItems }),
    fetchFastMovingProducts(env.DB, startDate, endDate, categoryId),
    fetchStockValuation(env.DB, categoryId, stockStatus),
  ]);

  return jsonResponse(
    {
      start_date: startDate,
      end_date: endDate,
      eod,
      shifts: eod.shifts,
      fast_moving: fastMoving,
      stock_valuation: stockValuation,
    },
    200
  );
};
