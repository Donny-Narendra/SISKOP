import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface DepositTypeMiniRow {
  id: string;
  code: string;
  name: string;
  usage_mode?: string | null;
}

interface MemberDepositBelanjaRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  created_at: string | null;
  updated_at: string | null;
  member_nama: string | null;
  member_nrp: string | null;
}

interface GlobalBelanjaSummaryRow {
  total_in: number;
  total_out: number;
  total_balance: number;
  active_members: number;
}

interface PosSaleRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  cashier_id: string | null;
  paid_deposit: number;
  total_amount: number;
  payment_scheme: string | null;
  sale_status: string | null;
  transaction_date: string | null;
  created_at: string;
  member_nama: string | null;
  member_nrp: string | null;
  cashier_name: string | null;
}

interface SaleHeaderRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  cashier_id: string | null;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  created_at: string;
  member_nama: string | null;
  member_nrp: string | null;
  cashier_name: string | null;
}

interface SaleItemRow {
  id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  price: number;
  subtotal: number;
}

interface SummaryBucket {
  in: number;
  out: number;
  end_bal: number;
  refs?: string[];
}

const BELANJA_TYPE_WHERE_SQL =
  "(usage_mode = 'KHUSUS_BELANJA_POS' OR code IN ('BELANJA', 'SB'))";

function parseSummaryJsonMap(raw: string | null | undefined): Record<string, SummaryBucket> {
  if (!raw) return {};
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '{}') return {};
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, SummaryBucket> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanKey = key.trim();
      if (!cleanKey || !val || typeof val !== 'object' || Array.isArray(val)) {
        continue;
      }
      const rec = val as Record<string, unknown>;
      const amountIn = Math.max(0, Math.trunc(Number(rec.in ?? 0)) || 0);
      const amountOut = Math.max(0, Math.trunc(Number(rec.out ?? 0)) || 0);
      const endBal = Math.trunc(Number(rec.end_bal ?? 0)) || 0;
      const refs = Array.isArray(rec.refs)
        ? rec.refs
            .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
            .map((r) => r.trim())
        : undefined;
      result[cleanKey] = {
        in: amountIn,
        out: amountOut,
        end_bal: endBal,
        ...(refs && refs.length > 0 ? { refs } : {}),
      };
    }
    return result;
  } catch {
    return {};
  }
}

function toJakartaYmd(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed.slice(0, 10);
  }
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(parsed);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback to fixed UTC+7 offset calculation
  }
  const wibDate = new Date(parsed.getTime() + 7 * 60 * 60 * 1000);
  const y = wibDate.getUTCFullYear();
  const m = String(wibDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(wibDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function resolveDisplayTxDate(
  txDate: string | null | undefined,
  createdAt: string | null | undefined
): string {
  const cleanTxDate = (txDate || '').trim();
  const cleanCreatedAt = (createdAt || '').trim();

  if (cleanTxDate && cleanTxDate.includes('T')) {
    return cleanTxDate;
  }
  if (cleanTxDate && /^\d{4}-\d{2}-\d{2}$/.test(cleanTxDate)) {
    if (cleanCreatedAt && toJakartaYmd(cleanCreatedAt) === cleanTxDate) {
      return cleanCreatedAt;
    }
    return `${cleanTxDate}T00:00:00.000Z`;
  }
  if (cleanCreatedAt) {
    return cleanCreatedAt;
  }
  return new Date().toISOString();
}

function resolveOrderEpochMs(displayDate: string, createdAt?: string | null): number {
  const primary = new Date(displayDate).getTime();
  if (!Number.isNaN(primary)) return primary;
  const secondary = createdAt ? new Date(createdAt).getTime() : Number.NaN;
  return Number.isNaN(secondary) ? 0 : secondary;
}

/**
 * GET /api/reports/shopping-savings-ledger
 * Sumber data: Mesin 2 (`member_deposits`) + nota POS (`sales` berindeks).
 * Mendukung mode:
 *   - 'ledger' (default): daftar mutasi simpanan belanja dengan running_balance, member_running_balance, summary, depositTypeIds
 *   - 'sale_detail': detail struk POS berdasarkan sale_number (SARGable) atau sale_id
 *   - 'types': daftar ID jenis simpanan Belanja
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || 'ledger').trim().toLowerCase();

  if (mode === 'sale_detail') {
    const rawSaleId = (url.searchParams.get('sale_id') || '').trim();
    const rawSaleNumber = (url.searchParams.get('sale_number') || '').trim();

    if (!rawSaleId && !rawSaleNumber) {
      return jsonResponse({ error: 'Parameter sale_id atau sale_number wajib diisi.' }, 400);
    }

    const candidateNumber = (rawSaleNumber || rawSaleId).trim();
    const normalizedSaleNumber = candidateNumber.toUpperCase();
    const cleanId = (rawSaleId || rawSaleNumber).replace(/^sale-/, '');

    const saleByNumberSql = `SELECT
         s.id, s.sale_number, s.member_id, s.cashier_id,
         s.subtotal, s.discount, s.total_amount,
         s.paid_cash, s.paid_deposit, s.paid_credit,
         s.payment_scheme, s.created_at,
         a.nama AS member_nama, a.nrp AS member_nrp,
         u.full_name AS cashier_name
       FROM sales s
       LEFT JOIN anggota a ON a.id = s.member_id
       LEFT JOIN users u ON u.id = s.cashier_id
       WHERE s.sale_number = ?
       LIMIT 1`;

    let sale = await env.DB.prepare(saleByNumberSql)
      .bind(normalizedSaleNumber)
      .first<SaleHeaderRow>();

    if (!sale && candidateNumber !== normalizedSaleNumber) {
      sale = await env.DB.prepare(saleByNumberSql)
        .bind(candidateNumber)
        .first<SaleHeaderRow>();
    }

    if (!sale && cleanId) {
      sale = await env.DB.prepare(
        `SELECT
           s.id, s.sale_number, s.member_id, s.cashier_id,
           s.subtotal, s.discount, s.total_amount,
           s.paid_cash, s.paid_deposit, s.paid_credit,
           s.payment_scheme, s.created_at,
           a.nama AS member_nama, a.nrp AS member_nrp,
           u.full_name AS cashier_name
         FROM sales s
         LEFT JOIN anggota a ON a.id = s.member_id
         LEFT JOIN users u ON u.id = s.cashier_id
         WHERE s.id = ?
         LIMIT 1`
      )
        .bind(cleanId)
        .first<SaleHeaderRow>();
    }

    if (!sale) {
      return jsonResponse({ sale: null }, 200);
    }

    const itemsRes = await env.DB.prepare(
      `SELECT id, product_id, product_name, qty, price, subtotal
       FROM sale_items
       WHERE sale_id = ?
       ORDER BY created_at ASC`
    )
      .bind(sale.id)
      .all<SaleItemRow>();

    const items = (itemsRes.results ?? []).map((item) => {
      const quantity = Number(item.qty ?? 1);
      const unitPrice = Number(item.price ?? 0);
      const subtotal = Number(item.subtotal ?? quantity * unitPrice);
      return {
        id: item.id,
        product_id: item.product_id ?? undefined,
        product_name: item.product_name || 'Produk Kasir',
        quantity,
        unit_price: unitPrice,
        subtotal,
      };
    });

    const paidCash = Number(sale.paid_cash ?? 0);
    const paidDeposit = Number(sale.paid_deposit ?? 0);
    const paidCredit = Number(sale.paid_credit ?? 0);
    const totalAmount = Number(sale.total_amount ?? 0);
    const paidSum = paidCash + paidDeposit + paidCredit;

    return jsonResponse(
      {
        sale: {
          id: sale.id,
          sale_number: sale.sale_number,
          created_at: sale.created_at,
          cashier_name: sale.cashier_name || 'Kasir Toko',
          member_name: sale.member_nama || 'Anggota Toko',
          member_nrp: sale.member_nrp || '-',
          subtotal: Number(sale.subtotal ?? 0),
          discount: Number(sale.discount ?? 0),
          total_amount: totalAmount,
          paid_amount: paidSum > 0 ? paidSum : totalAmount,
          paid_cash: paidCash,
          paid_deposit: paidDeposit,
          paid_credit: paidCredit,
          payment_scheme: sale.payment_scheme || 'deposit',
          items,
        },
      },
      200
    );
  }

  const typesRes = await env.DB.prepare(
    `SELECT id, code, name, usage_mode
     FROM deposit_types
     WHERE ${BELANJA_TYPE_WHERE_SQL}
     ORDER BY name ASC`
  ).all<DepositTypeMiniRow>();

  const depositTypeIds = (typesRes.results ?? []).map((dt) => dt.id);

  const emptySummary = {
    totalDeposit: 0,
    totalWithdrawal: 0,
    currentBalance: 0,
    activeMemberCount: 0,
    totalTransactions: 0,
  };

  if (mode === 'types' || depositTypeIds.length === 0) {
    return jsonResponse(
      {
        items: [],
        openingBalance: 0,
        totalItems: 0,
        summary: emptySummary,
        depositTypeIds,
      },
      200
    );
  }

  const filterMemberId = (url.searchParams.get('member_id') || '').trim();
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();
  const transactionTypeFilter = (url.searchParams.get('transaction_type') || 'all').trim().toLowerCase();
  const searchQuery = (url.searchParams.get('search') || '').trim().toLowerCase();

  const typePlaceholders = depositTypeIds.map(() => '?').join(', ');

  // 1. Query Mesin 2 (member_deposits) — memakai idx_member_deposits_type_id / idx_member_deposits_member_type_code
  const mdWhereParts: string[] = [];
  const mdBindings: unknown[] = [];
  if (filterMemberId) {
    mdWhereParts.push('md.member_id = ?');
    mdBindings.push(filterMemberId);
  }
  mdWhereParts.push(`md.deposit_type_id IN (${typePlaceholders})`);
  mdBindings.push(...depositTypeIds);

  const mdQueryPromise = env.DB.prepare(
    `SELECT
       md.id,
       md.member_id,
       md.deposit_type_id,
       md.deposit_type_code,
       md.balance,
       md.total_in_all_time,
       md.total_out_all_time,
       md.monthly_summary_json,
       md.yearly_summary_json,
       md.created_at,
       md.updated_at,
       a.nama AS member_nama,
       a.nrp AS member_nrp
     FROM member_deposits md
     LEFT JOIN anggota a ON a.id = md.member_id
     WHERE ${mdWhereParts.join(' AND ')}`
  )
    .bind(...mdBindings)
    .all<MemberDepositBelanjaRow>();

  // Global summary ringan saat filterMemberId aktif (memakai idx_member_deposits_type_id)
  const globalSummaryPromise = filterMemberId
    ? env.DB.prepare(
        `SELECT
           COALESCE(SUM(total_in_all_time), 0) AS total_in,
           COALESCE(SUM(total_out_all_time), 0) AS total_out,
           COALESCE(SUM(balance), 0) AS total_balance,
           COUNT(DISTINCT member_id) AS active_members
         FROM member_deposits
         WHERE deposit_type_id IN (${typePlaceholders})`
      )
        .bind(...depositTypeIds)
        .first<GlobalBelanjaSummaryRow>()
    : Promise.resolve(null);

  // 2. Query SARGable `sales` dengan pushdown member_id / rentang transaction_date
  //    - Dengan member_id -> SEARCH s USING INDEX idx_sales_member_id
  //    - Tanpa member_id -> SEARCH s USING INDEX idx_sales_status_tx_date
  const salesWhereParts: string[] = ["s.sale_status = 'completed'", 's.paid_deposit > 0'];
  const salesBindings: unknown[] = [];

  if (filterMemberId) {
    salesWhereParts.unshift('s.member_id = ?');
    salesBindings.push(filterMemberId);
  }
  if (startDate) {
    const startBound = startDate.includes('T') ? startDate : startDate.slice(0, 10);
    salesWhereParts.push('s.transaction_date >= ?');
    salesBindings.push(startBound);
  }
  if (endDate) {
    const endBound = endDate.includes('T') ? endDate : `${endDate.slice(0, 10)}T23:59:59.999Z`;
    salesWhereParts.push('s.transaction_date <= ?');
    salesBindings.push(endBound);
  }

  const salesOrderSql = filterMemberId ? '' : 'ORDER BY s.transaction_date ASC';

  const salesQueryPromise = env.DB.prepare(
    `SELECT
       s.id,
       s.sale_number,
       s.member_id,
       s.cashier_id,
       s.paid_deposit,
       s.total_amount,
       s.payment_scheme,
       s.sale_status,
       s.transaction_date,
       s.created_at,
       a.nama AS member_nama,
       a.nrp AS member_nrp,
       u.full_name AS cashier_name
     FROM sales s
     LEFT JOIN anggota a ON a.id = s.member_id
     LEFT JOIN users u ON u.id = s.cashier_id
     WHERE ${salesWhereParts.join(' AND ')}
     ${salesOrderSql}`
  )
    .bind(...salesBindings)
    .all<PosSaleRow>();

  const [mdRes, globalSummaryRow, salesRes] = await Promise.all([
    mdQueryPromise,
    globalSummaryPromise,
    salesQueryPromise,
  ]);

  const memberDeposits = mdRes.results ?? [];
  const scopedSales = salesRes.results ?? [];

  // Bangun mutasi setoran masuk dari Mesin 2 (`member_deposits`) + pemakaian POS (`sales`)
  const rawItems: Array<{
    id: string;
    member_deposit_id: string;
    member_id: string;
    member_name: string;
    member_nrp: string;
    transaction_date: string;
    transaction_type: 'deposit' | 'withdrawal';
    amount: number;
    reference_no: string;
    description: string;
    notes: string;
    payment_method: string;
    cashier_id?: string;
    cashier_name: string;
    created_at: string;
    is_pos_sale: boolean;
  }> = [];

  let computedGlobalIn = 0;
  let computedGlobalOut = 0;
  let computedGlobalBalance = 0;
  const globalActiveMembers = new Set<string>();

  for (const md of memberDeposits) {
    const totalIn = Math.max(0, Number(md.total_in_all_time ?? 0));
    const totalOut = Math.max(0, Number(md.total_out_all_time ?? 0));
    const balance = Number(md.balance ?? 0);

    computedGlobalIn += totalIn;
    computedGlobalOut += totalOut;
    computedGlobalBalance += balance;
    if (md.member_id) {
      globalActiveMembers.add(md.member_id);
    }

    const memberName = md.member_nama || 'Anggota Tanpa Nama';
    const memberNrp = md.member_nrp || '-';
    const monthlyMap = parseSummaryJsonMap(md.monthly_summary_json);
    const yearlyMap = parseSummaryJsonMap(md.yearly_summary_json);

    const coveredYears = new Set<string>();
    let accountedIn = 0;

    const sortedMonths = Object.keys(monthlyMap).sort();
    for (const periodKey of sortedMonths) {
      const bucket = monthlyMap[periodKey];
      if (!bucket) continue;
      if (/^\d{4}-\d{2}$/.test(periodKey)) {
        coveredYears.add(periodKey.slice(0, 4));
      }
      if (bucket.in > 0) {
        accountedIn += bucket.in;
        const txDate = /^\d{4}-\d{2}$/.test(periodKey)
          ? `${periodKey}-01T00:00:00.000Z`
          : resolveDisplayTxDate(md.created_at, md.updated_at);
        const refNo = bucket.refs?.[0] || `SETORAN-${periodKey}`;
        rawItems.push({
          id: `md-in-${md.id}-${periodKey}`,
          member_deposit_id: md.id,
          member_id: md.member_id,
          member_name: memberName,
          member_nrp: memberNrp,
          transaction_date: txDate,
          transaction_type: 'deposit',
          amount: bucket.in,
          reference_no: refNo,
          description: `Setoran Simpanan Belanja (${periodKey})`,
          notes: `Ringkasan Mesin 2 periode ${periodKey}`,
          payment_method: 'Manual / Potong Gaji',
          cashier_name: 'Sistem / Admin',
          created_at: txDate,
          is_pos_sale: false,
        });
      }
    }

    const sortedYears = Object.keys(yearlyMap).sort();
    for (const yearKey of sortedYears) {
      if (coveredYears.has(yearKey)) continue;
      const bucket = yearlyMap[yearKey];
      if (!bucket || bucket.in <= 0) continue;
      accountedIn += bucket.in;
      const txDate = /^\d{4}$/.test(yearKey)
        ? `${yearKey}-01-01T00:00:00.000Z`
        : resolveDisplayTxDate(md.created_at, md.updated_at);
      rawItems.push({
        id: `md-yr-${md.id}-${yearKey}`,
        member_deposit_id: md.id,
        member_id: md.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        transaction_date: txDate,
        transaction_type: 'deposit',
        amount: bucket.in,
        reference_no: `SETORAN-${yearKey}`,
        description: `Setoran Simpanan Belanja Tahun ${yearKey}`,
        notes: `Ringkasan tahunan Mesin 2 (${yearKey})`,
        payment_method: 'Manual / Potong Gaji',
        cashier_name: 'Sistem / Admin',
        created_at: txDate,
        is_pos_sale: false,
      });
    }

    // Saldo pembuka / migrasi bila ada selisih total_in_all_time di luar ringkasan JSON
    const remainingOpeningIn = totalIn - accountedIn;
    if (remainingOpeningIn > 0) {
      const openingDate = resolveDisplayTxDate(md.created_at, md.updated_at);
      rawItems.push({
        id: `md-open-${md.id}`,
        member_deposit_id: md.id,
        member_id: md.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        transaction_date: openingDate,
        transaction_type: 'deposit',
        amount: remainingOpeningIn,
        reference_no: 'SALDO-AWAL',
        description: 'Saldo Awal / Akumulasi Setoran Simpanan Belanja',
        notes: 'Penyesuaian saldo awal Mesin 2',
        payment_method: 'Saldo Awal',
        cashier_name: 'Sistem / Admin',
        created_at: openingDate,
        is_pos_sale: false,
      });
    }
  }

  let salesDepositTotal = 0;
  for (const sale of scopedSales) {
    const paidDeposit = Number(sale.paid_deposit ?? 0);
    salesDepositTotal += paidDeposit;
    if (sale.member_id) {
      globalActiveMembers.add(sale.member_id);
    }
    const invNo = sale.sale_number || `INV-${sale.id}`;
    const saleDisplayDate = resolveDisplayTxDate(sale.transaction_date, sale.created_at);
    rawItems.push({
      id: `sale-${sale.id}`,
      member_deposit_id: '',
      member_id: sale.member_id || '',
      member_name: sale.member_nama || 'Anggota Tanpa Nama',
      member_nrp: sale.member_nrp || '-',
      transaction_date: saleDisplayDate,
      transaction_type: 'withdrawal',
      amount: paidDeposit,
      reference_no: invNo,
      description: `Belanja Kasir POS (${invNo})`,
      notes: `Transaksi belanja kasir POS nota #${invNo}`,
      payment_method: 'potong_simpanan_belanja',
      cashier_id: sale.cashier_id ?? undefined,
      cashier_name: sale.cashier_name || 'Kasir Toko / Petugas',
      created_at: sale.created_at || saleDisplayDate,
      is_pos_sale: true,
    });
  }

  rawItems.sort((a, b) => {
    const diff =
      resolveOrderEpochMs(a.transaction_date, a.created_at) -
      resolveOrderEpochMs(b.transaction_date, b.created_at);
    if (diff !== 0) return diff;
    return a.created_at.localeCompare(b.created_at);
  });

  const totalDeposit = globalSummaryRow
    ? Number(globalSummaryRow.total_in ?? 0)
    : computedGlobalIn;
  const baseTotalWithdrawal = globalSummaryRow
    ? Number(globalSummaryRow.total_out ?? 0)
    : computedGlobalOut;
  const totalWithdrawal =
    !filterMemberId && !startDate && !endDate
      ? Math.max(baseTotalWithdrawal, salesDepositTotal)
      : baseTotalWithdrawal;
  const currentBalance = globalSummaryRow
    ? Number(globalSummaryRow.total_balance ?? 0)
    : computedGlobalBalance;
  const activeMemberCount = globalSummaryRow
    ? Number(globalSummaryRow.active_members ?? 0)
    : globalActiveMembers.size;

  const summary = {
    totalDeposit,
    totalWithdrawal,
    currentBalance,
    activeMemberCount,
    totalTransactions: rawItems.length,
  };

  // Running balances computed chronologically across all scoped items
  let runningBalance = 0;
  const memberBalanceMap = new Map<string, number>();
  let openingBalance = 0;

  const hasTimeStart = startDate.includes('T');
  const hasTimeEnd = endDate.includes('T');
  const startMs = hasTimeStart ? new Date(startDate).getTime() : null;
  const endMs = hasTimeEnd ? new Date(endDate).getTime() : null;
  const startYmd = !hasTimeStart && startDate ? startDate.slice(0, 10) : '';
  const endYmd = !hasTimeEnd && endDate ? endDate.slice(0, 10) : '';

  const items: Array<Record<string, unknown>> = [];

  for (const tx of rawItems) {
    const amt = tx.amount;
    const isDeposit = tx.transaction_type === 'deposit';
    const delta = isDeposit ? amt : -amt;

    runningBalance += delta;
    const prevMemberBal = memberBalanceMap.get(tx.member_id) ?? 0;
    const currentMemberBal = prevMemberBal + delta;
    memberBalanceMap.set(tx.member_id, currentMemberBal);

    if (startMs !== null && Number.isFinite(startMs)) {
      if (resolveOrderEpochMs(tx.transaction_date, tx.created_at) < startMs) {
        openingBalance += delta;
        continue;
      }
    } else if (startYmd) {
      if (toJakartaYmd(tx.transaction_date) < startYmd) {
        openingBalance += delta;
        continue;
      }
    }

    if (endMs !== null && Number.isFinite(endMs)) {
      if (resolveOrderEpochMs(tx.transaction_date, tx.created_at) > endMs) {
        continue;
      }
    } else if (endYmd) {
      if (toJakartaYmd(tx.transaction_date) > endYmd) {
        continue;
      }
    }

    if (transactionTypeFilter && transactionTypeFilter !== 'all') {
      if (transactionTypeFilter !== tx.transaction_type) {
        continue;
      }
    }

    if (searchQuery) {
      const matches =
        tx.member_name.toLowerCase().includes(searchQuery) ||
        tx.member_nrp.toLowerCase().includes(searchQuery) ||
        tx.reference_no.toLowerCase().includes(searchQuery) ||
        tx.description.toLowerCase().includes(searchQuery) ||
        tx.cashier_name.toLowerCase().includes(searchQuery);
      if (!matches) {
        continue;
      }
    }

    items.push({
      id: tx.id,
      member_deposit_id: tx.member_deposit_id,
      transaction_date: tx.transaction_date,
      member_id: tx.member_id,
      member_name: tx.member_name,
      member_nrp: tx.member_nrp,
      transaction_type: tx.transaction_type,
      amount: amt,
      debit: isDeposit ? amt : 0,
      credit: !isDeposit ? amt : 0,
      running_balance: runningBalance,
      member_running_balance: currentMemberBal,
      reference_no: tx.reference_no,
      description: tx.description,
      notes: tx.notes,
      payment_method: tx.payment_method,
      cashier_id: tx.cashier_id,
      cashier_name: tx.cashier_name,
      created_at: tx.created_at,
      is_pos_sale: tx.is_pos_sale,
    });
  }

  return jsonResponse(
    {
      items,
      openingBalance,
      totalItems: items.length,
      summary,
      depositTypeIds,
    },
    200
  );
};

/**
 * POST /api/reports/shopping-savings-ledger
 * Setelah cutover Mesin 2 (`member_deposits`), tabel legacy berstatus arsip read-only.
 * `action === 'sync_orphan_sales'` dipertahankan sebagai safe no-op untuk kompatibilitas mundur.
 */
export const onRequestPost: AppPagesFunction = async ({ request, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  const action = typeof body?.action === 'string' ? body.action.trim() : '';

  if (action !== 'sync_orphan_sales') {
    return jsonResponse({ error: 'Action tidak valid.' }, 400);
  }

  return jsonResponse({ success: true, syncedCount: 0, archived: true }, 200);
};
