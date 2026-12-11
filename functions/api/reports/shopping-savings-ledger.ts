import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface DepositTypeMiniRow {
  id: string;
  code: string;
  name: string;
}

interface ShoppingTxRow {
  id: string;
  member_deposit_id: string;
  member_id: string;
  deposit_type_id: string;
  amount: number;
  transaction_type: string;
  for_month: number | null;
  for_year: number | null;
  period_month: number | null;
  period_year: number | null;
  transaction_date: string | null;
  payment_method: string | null;
  reference_no: string | null;
  reference_id: string | null;
  description: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  member_nama: string | null;
  member_nrp: string | null;
  cashier_name: string | null;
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

interface OrphanSaleRow {
  id: string;
  sale_number: string;
  member_id: string;
  paid_deposit: number;
  cashier_id: string | null;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  created_at: string;
  valid_cashier_id: string | null;
}

const BELANJA_TYPE_WHERE_SQL =
  "(UPPER(code) IN ('BELANJA', 'SB') OR LOWER(name) LIKE '%belanja%')";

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
  createdAt: string | null | undefined,
  forYear: number | null | undefined,
  forMonth: number | null | undefined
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
  if (forYear && forMonth) {
    return `${forYear}-${String(forMonth).padStart(2, '0')}-01T00:00:00.000Z`;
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
 * Mendukung mode:
 *   - 'ledger' (default): daftar mutasi simpanan belanja dengan running_balance, member_running_balance, summary, depositTypeIds
 *   - 'sale_detail': detail struk POS berdasarkan sale_id atau sale_number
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

    const candidateNumber = rawSaleNumber || rawSaleId;
    const cleanId = (rawSaleId || rawSaleNumber).replace(/^sale-/, '');

    let sale = await env.DB.prepare(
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
       WHERE UPPER(TRIM(s.sale_number)) = UPPER(TRIM(?))
       LIMIT 1`
    )
      .bind(candidateNumber)
      .first<SaleHeaderRow>();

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
    `SELECT id, code, name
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

  const [txRes, salesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         dt_tx.id,
         dt_tx.member_deposit_id,
         md.member_id,
         md.deposit_type_id,
         dt_tx.amount,
         dt_tx.transaction_type,
         dt_tx.for_month,
         dt_tx.for_year,
         dt_tx.period_month,
         dt_tx.period_year,
         dt_tx.transaction_date,
         dt_tx.payment_method,
         dt_tx.reference_no,
         dt_tx.reference_id,
         dt_tx.description,
         dt_tx.notes,
         dt_tx.created_by,
         dt_tx.created_at,
         a.nama AS member_nama,
         a.nrp AS member_nrp,
         u.full_name AS cashier_name
       FROM deposit_transactions dt_tx
       JOIN member_deposits md ON md.id = dt_tx.member_deposit_id
       JOIN deposit_types dty ON dty.id = md.deposit_type_id
       LEFT JOIN anggota a ON a.id = md.member_id
       LEFT JOIN users u ON u.id = dt_tx.created_by
       WHERE (UPPER(dty.code) IN ('BELANJA', 'SB') OR LOWER(dty.name) LIKE '%belanja%')
       ORDER BY dt_tx.created_at ASC`
    ).all<ShoppingTxRow>(),
    env.DB.prepare(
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
       WHERE s.paid_deposit > 0
         AND LOWER(COALESCE(s.sale_status, 'completed')) IN ('completed', 'success')
       ORDER BY s.created_at ASC`
    ).all<PosSaleRow>(),
  ]);

  const allTransactions = txRes.results ?? [];
  const allPosSales = salesRes.results ?? [];

  // 1. Global summary across all members
  let totalDeposit = 0;
  let totalWithdrawal = 0;
  const globalActiveMembers = new Set<string>();

  for (const tx of allTransactions) {
    const amt = Number(tx.amount ?? 0);
    const txType = (tx.transaction_type || '').toLowerCase();
    if (txType === 'deposit') {
      totalDeposit += amt;
    } else if (txType === 'withdrawal' || txType === 'termination') {
      totalWithdrawal += amt;
    }
    if (tx.member_id) {
      globalActiveMembers.add(tx.member_id);
    }
  }

  let salesDepositTotal = 0;
  for (const sale of allPosSales) {
    salesDepositTotal += Number(sale.paid_deposit ?? 0);
    if (sale.member_id) {
      globalActiveMembers.add(sale.member_id);
    }
  }
  if (salesDepositTotal > totalWithdrawal) {
    totalWithdrawal = salesDepositTotal;
  }

  const summary = {
    totalDeposit,
    totalWithdrawal,
    currentBalance: totalDeposit - totalWithdrawal,
    activeMemberCount: globalActiveMembers.size,
    totalTransactions: allTransactions.length,
  };

  // 2. Build ledger items (filtered by member_id if supplied, matching historical service behavior)
  const scopedTransactions = filterMemberId
    ? allTransactions.filter((tx) => tx.member_id === filterMemberId)
    : allTransactions;
  const scopedSales = filterMemberId
    ? allPosSales.filter((s) => s.member_id === filterMemberId)
    : allPosSales;

  const matchedInvoiceSet = new Set<string>();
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

  for (const tx of scopedTransactions) {
    const isDeposit = (tx.transaction_type || '').toLowerCase() === 'deposit';
    const amt = Number(tx.amount ?? 0);
    const refNo = tx.reference_no || '';
    const desc = tx.description || '';
    const notes = tx.notes || '';
    const payMethod =
      tx.payment_method || (isDeposit ? 'Manual / Potong Gaji' : 'potong_simpanan_belanja');

    let isPosSale =
      refNo.toUpperCase().startsWith('INV-') ||
      refNo.toUpperCase().startsWith('POS-') ||
      /^POS\d{4}-\d{4,}/i.test(refNo) ||
      payMethod === 'potong_simpanan_belanja' ||
      desc.toLowerCase().includes('kasir pos') ||
      desc.toLowerCase().includes('belanja toko') ||
      desc.toLowerCase().includes('nota #');

    const matchingSale = scopedSales.find(
      (s) =>
        (s.sale_number && refNo && s.sale_number.toUpperCase() === refNo.toUpperCase()) ||
        (s.sale_number && desc.includes(s.sale_number)) ||
        (s.id && notes.includes(s.id))
    );

    let effectiveRefNo = refNo;
    let effectiveCashierId = tx.created_by ?? undefined;
    let effectiveCashierName = tx.cashier_name || '';

    if (matchingSale) {
      isPosSale = true;
      effectiveRefNo = matchingSale.sale_number || effectiveRefNo;
      effectiveCashierId = matchingSale.cashier_id ?? effectiveCashierId;
      effectiveCashierName = matchingSale.cashier_name || effectiveCashierName;
      matchedInvoiceSet.add(matchingSale.sale_number || matchingSale.id);
    } else if (refNo) {
      matchedInvoiceSet.add(refNo);
    }

    const displayDate = resolveDisplayTxDate(
      tx.transaction_date,
      tx.created_at,
      tx.for_year ?? tx.period_year,
      tx.for_month ?? tx.period_month
    );

    rawItems.push({
      id: tx.id,
      member_deposit_id: tx.member_deposit_id,
      member_id: tx.member_id || '',
      member_name: tx.member_nama || 'Anggota Tanpa Nama',
      member_nrp: tx.member_nrp || '-',
      transaction_date: displayDate,
      transaction_type: isDeposit ? 'deposit' : 'withdrawal',
      amount: amt,
      reference_no: effectiveRefNo || (isDeposit ? 'SETORAN' : 'BELANJA'),
      description: desc || (isDeposit ? 'Setoran Simpanan Belanja' : 'Belanja Toko di Kasir POS'),
      notes,
      payment_method: payMethod,
      cashier_id: effectiveCashierId,
      cashier_name: effectiveCashierName || 'Kasir Toko / Petugas',
      created_at: tx.created_at || displayDate,
      is_pos_sale: isPosSale,
    });
  }

  for (const sale of scopedSales) {
    const invNo = sale.sale_number || `INV-${sale.id}`;
    if (matchedInvoiceSet.has(invNo) || matchedInvoiceSet.has(sale.id)) {
      continue;
    }
    const saleDisplayDate = resolveDisplayTxDate(sale.transaction_date, sale.created_at, null, null);
    rawItems.push({
      id: `sale-${sale.id}`,
      member_deposit_id: '',
      member_id: sale.member_id || '',
      member_name: sale.member_nama || 'Anggota Tanpa Nama',
      member_nrp: sale.member_nrp || '-',
      transaction_date: saleDisplayDate,
      transaction_type: 'withdrawal',
      amount: Number(sale.paid_deposit ?? 0),
      reference_no: invNo,
      description: `Belanja Kasir POS (${invNo})`,
      notes: `Transaksi belanja kasir POS nota #${invNo}`,
      payment_method: 'potong_simpanan_belanja',
      cashier_id: sale.cashier_id ?? undefined,
      cashier_name: sale.cashier_name || 'Kasir Toko / Petugas',
      created_at: sale.created_at || saleDisplayDate,
      is_pos_sale: true,
    });
    matchedInvoiceSet.add(invNo);
  }

  rawItems.sort((a, b) => {
    const diff =
      resolveOrderEpochMs(a.transaction_date, a.created_at) -
      resolveOrderEpochMs(b.transaction_date, b.created_at);
    if (diff !== 0) return diff;
    return a.created_at.localeCompare(b.created_at);
  });

  // 3. Running balances computed chronologically across all scoped items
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
 * Mendukung action === 'sync_orphan_sales' untuk menyinkronkan penjualan POS (paid_deposit > 0)
 * yang belum tercatat di deposit_transactions dan memperbarui saldo rekening BELANJA.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  const action = typeof body?.action === 'string' ? body.action.trim() : '';

  if (action !== 'sync_orphan_sales') {
    return jsonResponse({ error: 'Action tidak valid.' }, 400);
  }

  const belanjaTypeRow = await env.DB.prepare(
    `SELECT id, code, name
     FROM deposit_types
     WHERE ${BELANJA_TYPE_WHERE_SQL}
     ORDER BY CASE
       WHEN UPPER(code) = 'BELANJA' THEN 0
       WHEN UPPER(code) = 'SB' THEN 1
       ELSE 2
     END, name ASC
     LIMIT 1`
  ).first<DepositTypeMiniRow>();

  if (!belanjaTypeRow?.id) {
    return jsonResponse(
      {
        success: true,
        syncedCount: 0,
        message: 'Jenis simpanan belanja belum tersedia.',
      },
      200
    );
  }

  const depTypeId = belanjaTypeRow.id;

  const [orphanRes, existingAccountsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         s.id,
         s.sale_number,
         s.member_id,
         s.paid_deposit,
         s.cashier_id,
         s.transaction_date,
         s.period_year,
         s.period_month,
         s.created_at,
         u.id AS valid_cashier_id
       FROM sales s
       JOIN anggota a ON a.id = s.member_id
       LEFT JOIN users u ON u.id = s.cashier_id
       WHERE s.paid_deposit > 0
         AND LOWER(COALESCE(s.sale_status, 'completed')) IN ('completed', 'success')
         AND s.member_id IS NOT NULL
         AND TRIM(s.member_id) != ''
         AND NOT EXISTS (
           SELECT 1
           FROM deposit_transactions dt
           WHERE dt.transaction_type = 'withdrawal'
             AND (
               UPPER(TRIM(COALESCE(dt.reference_no, ''))) = UPPER(TRIM(COALESCE(NULLIF(TRIM(s.sale_number), ''), 'INV-' || s.id)))
               OR (dt.reference_id IS NOT NULL AND dt.reference_id = s.id)
             )
         )
       ORDER BY s.created_at ASC`
    ).all<OrphanSaleRow>(),
    env.DB.prepare(
      `SELECT id, member_id
       FROM member_deposits
       WHERE deposit_type_id = ?`
    )
      .bind(depTypeId)
      .all<{ id: string; member_id: string }>(),
  ]);

  const orphanSales = orphanRes.results ?? [];
  if (orphanSales.length === 0) {
    return jsonResponse({ success: true, syncedCount: 0 }, 200);
  }

  const accountByMember = new Map<string, string>();
  for (const acc of existingAccountsRes.results ?? []) {
    accountByMember.set(acc.member_id, acc.id);
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  const touchedAccountIds = new Set<string>();
  let syncedCount = 0;
  let minTxDate: string | null = null;

  for (const sale of orphanSales) {
    const amt = toIntRupiah(sale.paid_deposit, 0);
    if (amt <= 0 || !sale.member_id) continue;

    let memberDepositId = accountByMember.get(sale.member_id);
    if (!memberDepositId) {
      memberDepositId = crypto.randomUUID();
      accountByMember.set(sale.member_id, memberDepositId);
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO member_deposits (
             id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 0, ?, ?)`
        ).bind(memberDepositId, sale.member_id, depTypeId, nowIso, nowIso)
      );
    }

    const invNo =
      sale.sale_number && sale.sale_number.trim()
        ? sale.sale_number.trim()
        : `INV-${sale.id}`;
    const txDate =
      sale.transaction_date && /^\d{4}-\d{2}-\d{2}/.test(sale.transaction_date.trim())
        ? sale.transaction_date.trim().slice(0, 10)
        : toJakartaYmd(sale.created_at || nowIso);
    minTxDate = pickEarliestDate(minTxDate, txDate);

    statements.push(
      env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           for_month, for_year, period_month, period_year,
           transaction_date, payment_method, reference_no, reference_id,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'withdrawal', ?, ?, ?, ?, ?, 'potong_simpanan_belanja', ?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        memberDepositId,
        amt,
        sale.period_month ?? null,
        sale.period_year ?? null,
        sale.period_month ?? null,
        sale.period_year ?? null,
        txDate,
        invNo,
        sale.id,
        `Belanja Kasir POS (${invNo})`,
        'Sinkronisasi transaksi penjualan POS',
        sale.valid_cashier_id ?? null,
        sale.created_at || nowIso
      )
    );

    touchedAccountIds.add(memberDepositId);
    syncedCount += 1;
  }

  for (const accountId of touchedAccountIds) {
    statements.push(
      env.DB.prepare(
        `UPDATE member_deposits
         SET balance = MAX(
               0,
               COALESCE(
                 (
                   SELECT SUM(
                     CASE
                       WHEN LOWER(transaction_type) IN ('withdrawal', 'termination') THEN -amount
                       ELSE amount
                     END
                   )
                   FROM deposit_transactions
                   WHERE member_deposit_id = member_deposits.id
                 ),
                 0
               )
             ),
             updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, accountId)
    );
  }

  if (statements.length > 0) {
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    await executeChunkedBatch(env.DB, statements, 40);
    if (syncedCount > 0) {
      await safeRecalculateDashboardMetrics(env.DB);
    }
  }

  return jsonResponse({ success: true, syncedCount }, 200);
};
