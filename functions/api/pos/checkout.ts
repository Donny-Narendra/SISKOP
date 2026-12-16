import { applyPosBelanjaSpend, type DepositEngineState } from '../../../src/shared/engines/depositSummaryEngine';
import {
  addFlexibleCreditAmount,
  createFlexibleCreditCycle,
  isFlexibleCreditOverdue,
  type FlexibleCreditEngineState,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { buildPosSaleMetricUpdate, computeCriticalStockDelta } from '../../lib/dashboardMetrics';
import { hydrateDepositEngineState } from '../../lib/depositEngineD1';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import {
  buildInsertFlexibleCreditStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  FlexibleCreditHttpError,
  hydrateFlexibleCreditFromRow,
  serializeFlexibleCreditResponse,
  verifyOverdueAdminOverride,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import { computeMemberMonthlyLoanDueFromRows, type LoanD1Row } from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface CheckoutItemInput {
  product_id: string;
  product_name: string;
  qty: number;
  price: number;
}

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number | null;
  is_active: number;
}

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir?: string | null;
  status: string | null;
  take_home_pay: number;
  membership_status: string;
}

interface BelanjaDepositAccountRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string | null;
  is_terminated: number | null;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
}

interface BelanjaOriginalSnapshot {
  id: string;
  balance: number;
  totalOutAllTime: number;
  monthlySummaryJson: string;
  yearlySummaryJson: string;
}

const THP_SAFETY_THRESHOLD = 1_500_000;

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function formatPosCashFlowDescription(params: {
  saleNumber: string;
  memberNrp?: string | null;
  memberName?: string | null;
  amount: number;
}): string {
  const nrp = String(params.memberNrp || '').trim();
  const nama = String(params.memberName || '').trim();
  const hasNrp = nrp !== '' && nrp !== '-';
  const hasNama = nama !== '' && nama !== '-';
  const buyerInfo =
    hasNrp && hasNama
      ? `${nrp} - ${nama}`
      : hasNama
      ? nama
      : hasNrp
      ? nrp
      : 'Pelanggan Umum';
  const fmtCash = Math.round(params.amount).toLocaleString('id-ID');
  return `Penjualan Tunai (${params.saleNumber}) — ${buyerInfo} (Rp ${fmtCash})`;
}

async function generateNextSaleNumber(db: D1Database, txDate: string): Promise<string> {
  const [yyyy, mm] = txDate.split('-');
  const prefix = `POS${yyyy.slice(-2)}${mm}-`;
  const res = await db
    .prepare('SELECT sale_number FROM sales WHERE sale_number LIKE ?')
    .bind(`${prefix}%`)
    .all<{ sale_number: string | null }>();

  let maxSeq = 0;
  for (const row of res.results ?? []) {
    const clean = String(row.sale_number || '').trim().toUpperCase();
    if (clean.startsWith(prefix)) {
      const tail = clean.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const num = Number.parseInt(tail, 10);
        if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
      }
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

function incrementSaleNumber(saleNumber: string, offset = 1): string {
  const idx = saleNumber.lastIndexOf('-');
  if (idx === -1) return `${saleNumber}-${offset}`;
  const prefix = saleNumber.slice(0, idx + 1);
  const tail = saleNumber.slice(idx + 1);
  const num = Number.parseInt(tail, 10);
  if (!Number.isFinite(num)) return `${saleNumber}-${offset}`;
  return `${prefix}${String(num + offset).padStart(tail.length, '0')}`;
}

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses kasir POS.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawItems = Array.isArray(body.items)
    ? body.items
    : Array.isArray(body.cart)
    ? body.cart
    : [];

  if (rawItems.length === 0) {
    return jsonResponse({ error: 'Keranjang belanja tidak boleh kosong.' }, 400);
  }

  const items: CheckoutItemInput[] = [];
  const qtyByProduct = new Map<string, number>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') {
      return jsonResponse({ error: 'Format item keranjang tidak valid.' }, 400);
    }
    const obj = raw as Record<string, unknown>;
    const productId = String(obj.product_id ?? obj.id ?? '').trim();
    const qty = toIntRupiah(obj.qty ?? obj.quantity, 0);
    const price = toIntRupiah(obj.price ?? obj.unit_price, -1);
    const productName = String(obj.product_name ?? obj.name ?? '').trim();

    if (!productId || qty <= 0) {
      return jsonResponse(
        { error: 'Setiap item wajib memiliki product_id valid dan qty > 0.' },
        400
      );
    }
    if (price < 0) {
      return jsonResponse({ error: 'Harga item tidak boleh negatif.' }, 400);
    }

    items.push({
      product_id: productId,
      product_name: productName,
      qty,
      price,
    });
    qtyByProduct.set(productId, (qtyByProduct.get(productId) || 0) + qty);
  }

  const memberId =
    typeof body.member_id === 'string' && body.member_id.trim()
      ? body.member_id.trim()
      : typeof body.memberId === 'string' && body.memberId.trim()
      ? body.memberId.trim()
      : null;

  const computedSubtotal = items.reduce((sum, it) => sum + it.qty * it.price, 0);
  const subtotal =
    body.subtotal !== undefined
      ? Math.max(0, toIntRupiah(body.subtotal, computedSubtotal))
      : computedSubtotal;
  const discount = Math.max(0, toIntRupiah(body.discount, 0));
  const totalAmount =
    body.total_amount !== undefined || body.totalAmount !== undefined
      ? Math.max(0, toIntRupiah(body.total_amount ?? body.totalAmount, Math.max(0, subtotal - discount)))
      : Math.max(0, subtotal - discount);

  const paidCash = Math.max(0, toIntRupiah(body.paid_cash ?? body.paidCash, 0));
  const paidDeposit = Math.max(0, toIntRupiah(body.paid_deposit ?? body.paidDeposit, 0));
  const paidCredit = Math.max(0, toIntRupiah(body.paid_credit ?? body.paidCredit, 0));

  if (!memberId && (paidDeposit > 0 || paidCredit > 0)) {
    return jsonResponse(
      { error: 'Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.' },
      400
    );
  }

  if (paidDeposit + paidCredit > totalAmount) {
    return jsonResponse(
      { error: 'Pembayaran Simpanan Belanja + Bon Toko melebihi total belanja.' },
      400
    );
  }

  const totalTendered = paidCash + paidDeposit + paidCredit;
  if (totalTendered < totalAmount) {
    return jsonResponse(
      {
        error: `Nominal pembayaran (Rp ${totalTendered.toLocaleString('id-ID')}) kurang dari total belanja (Rp ${totalAmount.toLocaleString('id-ID')}).`,
      },
      400
    );
  }

  const change = Math.max(0, totalTendered - totalAmount);
  const effectivePaidCash = Math.max(0, paidCash - change);

  // Normalize payment_scheme strictly to CHECK ('cash', 'split', 'store_credit')
  const activeChannelCount = [
    effectivePaidCash > 0,
    paidDeposit > 0,
    paidCredit > 0,
  ].filter(Boolean).length;
  const paymentScheme: 'cash' | 'split' | 'store_credit' =
    paidDeposit > 0 || activeChannelCount > 1
      ? 'split'
      : paidCredit > 0
      ? 'store_credit'
      : 'cash';

  const rawTxDate = body.transaction_date ?? body.transactionDate;
  const txDate = isValidYmd(rawTxDate) ? rawTxDate.trim() : getTodayJakartaIso();
  const [periodYear, periodMonth] = txDate.split('-').map(Number);

  let creditDueDate: string | null = null;
  if (paidCredit > 0) {
    const rawCreditDueDate = body.credit_due_date ?? body.creditDueDate ?? body.due_date;
    if (!isValidYmd(rawCreditDueDate)) {
      return jsonResponse(
        {
          error:
            'Batas waktu pelunasan (credit_due_date) wajib diisi untuk pembayaran Bon Toko.',
          code: 'DUE_DATE_REQUIRED',
        },
        400
      );
    }
    creditDueDate = rawCreditDueDate.trim();
  }

  // 1. Pre-validate all products & stock availability
  const distinctProductIds = Array.from(qtyByProduct.keys());
  const productMap = new Map<string, ProductRow>();
  const CHUNK_SIZE = 80;
  for (let i = 0; i < distinctProductIds.length; i += CHUNK_SIZE) {
    const slice = distinctProductIds.slice(i, i + CHUNK_SIZE);
    const placeholders = slice.map(() => '?').join(', ');
    const prodRes = await env.DB.prepare(
      `SELECT id, sku, name, buy_price, sell_price, stock, min_stock_alert, is_active
       FROM products
       WHERE id IN (${placeholders})`
    )
      .bind(...slice)
      .all<ProductRow>();

    for (const row of prodRes.results ?? []) {
      productMap.set(row.id, row);
    }
  }

  for (const [productId, neededQty] of qtyByProduct.entries()) {
    const product = productMap.get(productId);
    if (!product) {
      return jsonResponse({ error: `Produk dengan ID ${productId} tidak ditemukan.` }, 404);
    }
    const availableStock = Number(product.stock ?? 0);
    if (availableStock < neededQty) {
      return jsonResponse(
        {
          error: `Stok produk "${product.name}" tidak mencukupi. Tersedia: ${availableStock}, diminta: ${neededQty}.`,
        },
        409
      );
    }
  }

  // 2. Pre-validate member if specified
  let member: MemberRow | null = null;
  if (memberId) {
    member = await env.DB.prepare(
      `SELECT id, nrp, nama, satker, tanggal_lahir, status, take_home_pay, membership_status
       FROM anggota
       WHERE id = ?
       LIMIT 1`
    )
      .bind(memberId)
      .first<MemberRow>();
    if (!member) {
      return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
    }

    if (paidDeposit > 0 || paidCredit > 0) {
      const memberMembershipStatus = String(member.membership_status || 'ACTIVE')
        .trim()
        .toUpperCase();
      const memberLegacyStatus = String(member.status || 'aktif')
        .trim()
        .toLowerCase();
      if (memberMembershipStatus !== 'ACTIVE' || memberLegacyStatus !== 'aktif') {
        const effectiveStatus =
          memberMembershipStatus !== 'ACTIVE' ? memberMembershipStatus : memberLegacyStatus;
        return jsonResponse(
          {
            error: `Anggota berstatus ${effectiveStatus} tidak diizinkan menggunakan Simpanan Belanja atau Bon Toko di POS. Gunakan pembayaran tunai.`,
            code: 'MEMBER_NOT_ACTIVE',
          },
          403
        );
      }
    }
  }

  // 3. Pre-validate Simpanan Belanja balance if paidDeposit > 0 (Engine 2)
  let memberDepositAccountId: string | null = null;
  let belanjaEngineState: DepositEngineState | null = null;
  let originalBelanjaSnapshot: BelanjaOriginalSnapshot | null = null;

  if (paidDeposit > 0 && memberId) {
    const belanjaType = await env.DB.prepare(
      `SELECT id, code, usage_mode
       FROM deposit_types
       WHERE UPPER(COALESCE(usage_mode, '')) = 'KHUSUS_BELANJA_POS'
          OR UPPER(code) IN ('BELANJA', 'SB')
          OR LOWER(name) LIKE '%belanja%'
       ORDER BY CASE
         WHEN UPPER(COALESCE(usage_mode, '')) = 'KHUSUS_BELANJA_POS' THEN 0
         WHEN UPPER(code) = 'BELANJA' THEN 1
         WHEN UPPER(code) = 'SB' THEN 2
         ELSE 3
       END
       LIMIT 1`
    ).first<{ id: string; code: string | null; usage_mode: string | null }>();

    if (!belanjaType) {
      return jsonResponse(
        { error: 'Jenis Simpanan Belanja belum dikonfigurasi pada sistem.' },
        409
      );
    }

    const depAcc = await env.DB.prepare(
      `SELECT id, member_id, deposit_type_id, deposit_type_code, balance,
              total_in_all_time, total_out_all_time, last_paid_period,
              custom_monthly_rate, status, is_terminated,
              monthly_summary_json, yearly_summary_json
       FROM member_deposits
       WHERE member_id = ? AND deposit_type_id = ?
       LIMIT 1`
    )
      .bind(memberId, belanjaType.id)
      .first<BelanjaDepositAccountRow>();

    const currentBalance = toIntRupiah(depAcc?.balance, 0);
    if (!depAcc || currentBalance < paidDeposit) {
      return jsonResponse(
        {
          error: `Saldo Simpanan Belanja tidak mencukupi. Saldo tersedia: Rp ${currentBalance.toLocaleString('id-ID')}, dibutuhkan: Rp ${paidDeposit.toLocaleString('id-ID')}.`,
        },
        409
      );
    }

    const hydrated = hydrateDepositEngineState({
      ...depAcc,
      dt_code: belanjaType.code || 'BELANJA',
      dt_usage_mode: 'KHUSUS_BELANJA_POS',
    });

    if (hydrated.status !== 'ACTIVE') {
      return jsonResponse(
        { error: 'Rekening Simpanan Belanja anggota tidak aktif.' },
        409
      );
    }

    memberDepositAccountId = depAcc.id;
    belanjaEngineState = hydrated;
    originalBelanjaSnapshot = {
      id: depAcc.id,
      balance: currentBalance,
      totalOutAllTime: toIntRupiah(depAcc.total_out_all_time, 0),
      monthlySummaryJson:
        typeof depAcc.monthly_summary_json === 'string' && depAcc.monthly_summary_json.trim()
          ? depAcc.monthly_summary_json
          : JSON.stringify(hydrated.monthly_summary),
      yearlySummaryJson:
        typeof depAcc.yearly_summary_json === 'string' && depAcc.yearly_summary_json.trim()
          ? depAcc.yearly_summary_json
          : JSON.stringify(hydrated.yearly_summary),
    };
  }

  // 4. Pre-validate Bon Toko THP limit & Overdue Admin override via Mesin 3 (BON_TOKO)
  let activeBonRow: FlexibleCreditD1Row | null = null;
  let prevBonState: FlexibleCreditEngineState | null = null;
  let overdueOverride: { approvedBy: string; reason: string } | undefined;

  if (paidCredit > 0 && memberId && member) {
    const [activeLoansRes, rutinRow, foundActiveBonRow] = await Promise.all([
      env.DB.prepare(
        `SELECT l.id, l.member_id, l.loan_number, l.loan_type_id, l.loan_type_code,
                l.principal_amount, l.amount, l.tenor, l.agreed_tenor_months, l.status,
                l.start_date, l.transaction_date, l.disbursed_at, l.approved_at,
                l.created_at, l.updated_at, l.first_due_period, l.monthly_installment,
                l.last_installment_amount, l.paid_terms_count, l.paid_principal,
                l.remaining_principal, l.sisa_pinjaman, l.monthly_target,
                l.planned_installment_amount, l.next_unpaid_period,
                l.payment_history_json, l.monthly_summary_json, l.yearly_summary_json,
                lt.code AS lt_code
         FROM loans l
         LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
         WHERE l.member_id = ?
           AND LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')`
      )
        .bind(memberId)
        .all<LoanD1Row>(),
      env.DB.prepare(
        `SELECT COALESCE(SUM(dt.default_amount), 0) AS total_rutin
         FROM member_deposits md
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE md.member_id = ? AND md.is_terminated = 0 AND dt.is_active = 1`
      )
        .bind(memberId)
        .first<{ total_rutin: number }>(),
      findActiveFlexibleCredit(env.DB, memberId, 'BON_TOKO'),
    ]);

    activeBonRow = foundActiveBonRow;
    const previousUnpaidBalance = activeBonRow
      ? Math.max(0, toIntRupiah(activeBonRow.remaining_balance, 0))
      : 0;

    const thp = Math.max(0, toIntRupiah(member.take_home_pay, 0));
    const cicilanBulanIni = Math.max(
      0,
      toIntRupiah(
        computeMemberMonthlyLoanDueFromRows(
          activeLoansRes.results ?? [],
          periodYear,
          periodMonth
        ).totalDue,
        0
      )
    );
    const simpananRutin = Math.max(0, toIntRupiah(rutinRow?.total_rutin, 0));
    const remainingCreditLimit = Math.max(
      0,
      thp - (cicilanBulanIni + simpananRutin) - THP_SAFETY_THRESHOLD - previousUnpaidBalance
    );

    const allowAdminBypass =
      body.bypass_credit_limit === true && data.user.role === 'admin';
    if (!allowAdminBypass && paidCredit > remainingCreditLimit) {
      return jsonResponse(
        {
          error: `Nominal bon toko (Rp ${paidCredit.toLocaleString('id-ID')}) melebihi sisa limit kredit THP aman anggota (Rp ${remainingCreditLimit.toLocaleString('id-ID')}).`,
        },
        400
      );
    }

    if (activeBonRow) {
      prevBonState = hydrateFlexibleCreditFromRow(activeBonRow);
      if (isFlexibleCreditOverdue(prevBonState, txDate)) {
        try {
          const verified = await verifyOverdueAdminOverride(env.DB, data.user, body, {
            creditType: 'BON_TOKO',
            remainingBalance: prevBonState.remaining_balance,
            dueDate: prevBonState.due_date,
          });
          overdueOverride = {
            approvedBy: verified.approvedBy,
            reason: verified.reason,
          };
        } catch (err) {
          if (err instanceof FlexibleCreditHttpError) {
            return jsonResponse(
              {
                error: err.message,
                code: err.code,
                ...(err.details ?? {}),
                ...(err.details ? { details: err.details } : {}),
              },
              err.status
            );
          }
          throw err;
        }
      }
    }
  }

  // 5. Resolve active shift
  const effectiveCashierId =
    typeof body.cashier_id === 'string' && body.cashier_id.trim() && data.user.role === 'admin'
      ? body.cashier_id.trim()
      : data.user.id;

  const requestedShiftId =
    typeof body.shift_id === 'string' && body.shift_id.trim()
      ? body.shift_id.trim()
      : typeof body.shiftId === 'string' && body.shiftId.trim()
      ? body.shiftId.trim()
      : null;

  let activeShiftId: string | null = null;
  if (requestedShiftId) {
    const shiftRow = await env.DB.prepare(
      'SELECT id, status FROM cashier_shifts WHERE id = ? LIMIT 1'
    )
      .bind(requestedShiftId)
      .first<{ id: string; status: string }>();

    if (!shiftRow) {
      return jsonResponse({ error: 'Shift kasir yang dipilih tidak ditemukan.' }, 404);
    }
    if (shiftRow.status !== 'open') {
      return jsonResponse(
        { error: 'Shift kasir yang dipilih sudah ditutup. Harap buka shift baru.' },
        409
      );
    }
    activeShiftId = shiftRow.id;
  } else {
    const openShift = await env.DB.prepare(
      `SELECT id
       FROM cashier_shifts
       WHERE cashier_id = ? AND status = 'open'
       ORDER BY opened_at DESC
       LIMIT 1`
    )
      .bind(effectiveCashierId)
      .first<{ id: string }>();
    activeShiftId = openShift?.id ?? null;
  }

  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
  const nowIso = new Date().toISOString();
  const saleId = crypto.randomUUID();
  let saleNumber = await generateNextSaleNumber(env.DB, txDate);

  let criticalStockDelta = 0;
  for (const [productId, neededQty] of qtyByProduct.entries()) {
    const prod = productMap.get(productId)!;
    const prevStock = Number(prod.stock ?? 0);
    criticalStockDelta += computeCriticalStockDelta(
      {
        isActive: prod.is_active,
        stock: prevStock,
        minStockAlert: prod.min_stock_alert,
      },
      {
        isActive: prod.is_active,
        stock: prevStock - neededQty,
        minStockAlert: prod.min_stock_alert,
      }
    );
  }
  const savingsBelanjaDelta =
    paidDeposit > 0 && member && String(member.status || '').trim().toLowerCase() === 'aktif'
      ? -paidDeposit
      : 0;

  const periodKey = `${periodYear}-${String(periodMonth).padStart(2, '0')}`;

  const newBonCycleId = crypto.randomUUID();

  const buildBatchStatements = (
    currentSaleNumber: string,
    retryDepositJsonSync: DepositEngineState | null
  ): {
    statements: D1PreparedStatement[];
    flexibleCreditStmtIndex: number | null;
    nextBonState: FlexibleCreditEngineState | null;
  } => {
    const stmts: D1PreparedStatement[] = [];

    // A. Optimistic atomic stock deduction (NOT NULL constraint enforces rollback on race)
    for (const [productId, neededQty] of qtyByProduct.entries()) {
      stmts.push(
        env.DB.prepare(
          `UPDATE products
           SET stock = CASE WHEN stock >= ? THEN stock - ? ELSE NULL END,
               updated_at = ?
           WHERE id = ?`
        ).bind(neededQty, neededQty, nowIso, productId)
      );
    }

    // B. Insert sales header
    stmts.push(
      env.DB.prepare(
        `INSERT INTO sales (
           id, sale_number, member_id, cashier_id, shift_id,
           subtotal, discount, total_amount,
           paid_cash, paid_deposit, paid_credit,
           payment_scheme, sale_status,
           transaction_date, period_year, period_month, notes, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?)`
      ).bind(
        saleId,
        currentSaleNumber,
        memberId,
        effectiveCashierId,
        activeShiftId,
        subtotal,
        discount,
        totalAmount,
        effectivePaidCash,
        paidDeposit,
        paidCredit,
        paymentScheme,
        txDate,
        periodYear,
        periodMonth,
        notes,
        nowIso
      )
    );

    // D. Insert sale_items & stock_movements
    for (const item of items) {
      const prod = productMap.get(item.product_id)!;
      const officialBuyPrice = Math.max(0, Number(prod.buy_price ?? 0));
      const itemName = item.product_name || prod.name;
      const itemSubtotal = item.qty * item.price;

      stmts.push(
        env.DB.prepare(
          `INSERT INTO sale_items (
             id, sale_id, product_id, product_name, qty, price, buy_price, subtotal, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          saleId,
          item.product_id,
          itemName,
          item.qty,
          item.price,
          officialBuyPrice,
          itemSubtotal,
          nowIso
        )
      );

      stmts.push(
        env.DB.prepare(
          `INSERT INTO stock_movements (
             id, product_id, movement_type, qty_in, qty_out, unit_cost,
             reference_id, reference_no, transaction_date, notes, created_by, created_at
           ) VALUES (?, ?, 'sale', 0, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          item.product_id,
          item.qty,
          officialBuyPrice,
          saleId,
          currentSaleNumber,
          txDate,
          `Penjualan Kasir POS (${currentSaleNumber})`,
          effectiveCashierId,
          nowIso
        )
      );
    }

    // E. Cash flow & shift accumulator when effectivePaidCash > 0
    if (effectivePaidCash > 0) {
      const cfDesc = formatPosCashFlowDescription({
        saleNumber: currentSaleNumber,
        memberNrp: member?.nrp ?? null,
        memberName: member?.nama ?? null,
        amount: effectivePaidCash,
      });

      stmts.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'Penjualan POS', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          effectivePaidCash,
          saleId,
          cfDesc,
          txDate,
          effectiveCashierId,
          nowIso
        )
      );

      if (activeShiftId) {
        stmts.push(
          env.DB.prepare(
            `UPDATE cashier_shifts
             SET cash_sales = cash_sales + ?,
                 expected_cash = initial_cash + cash_sales + ?
             WHERE id = ? AND status = 'open'`
          ).bind(effectivePaidCash, effectivePaidCash, activeShiftId)
        );
      }
    }

    // F. Mesin 3 BON_TOKO cycle create/accumulate when paidCredit > 0 (0 cash_flow, 0 sync versions bump)
    let flexibleCreditStmtIndex: number | null = null;
    let nextBonState: FlexibleCreditEngineState | null = null;

    if (paidCredit > 0 && memberId && creditDueDate) {
      const creditNotes = notes ?? `Bon Toko POS (${currentSaleNumber})`;
      if (activeBonRow && prevBonState) {
        nextBonState = addFlexibleCreditAmount(prevBonState, {
          transactionDate: txDate,
          amount: paidCredit,
          dueDate: creditDueDate,
          ref: currentSaleNumber,
          notes: creditNotes,
          overdueOverride,
        });
        flexibleCreditStmtIndex = stmts.length;
        stmts.push(
          buildUpdateFlexibleCreditEngineStmt(
            env.DB,
            activeBonRow.updated_at ?? null,
            nextBonState,
            nowIso
          )
        );
      } else {
        nextBonState = createFlexibleCreditCycle({
          id: newBonCycleId,
          member_id: memberId,
          credit_type: 'BON_TOKO',
          opened_date: txDate,
          due_date: creditDueDate,
          initial_amount: paidCredit,
          ref: currentSaleNumber,
          notes: creditNotes,
        });
        flexibleCreditStmtIndex = stmts.length;
        stmts.push(buildInsertFlexibleCreditStmt(env.DB, nextBonState, nowIso));
      }
    }

    stmts.push(
      buildPosSaleMetricUpdate(env.DB, {
        saleTotal: totalAmount,
        txDateWib: txDate,
        criticalStockDelta,
        savingsBelanjaDelta,
        nowIso,
      })
    );

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso);
    if (dirtyStmt) {
      stmts.push(dirtyStmt);
    }

    if (retryDepositJsonSync && memberDepositAccountId) {
      stmts.push(
        env.DB.prepare(
          `UPDATE member_deposits
           SET monthly_summary_json = ?,
               yearly_summary_json = ?,
               updated_at = ?
           WHERE id = ?`
        ).bind(
          JSON.stringify(retryDepositJsonSync.monthly_summary),
          JSON.stringify(retryDepositJsonSync.yearly_summary),
          nowIso,
          memberDepositAccountId
        )
      );
    }

    return {
      statements: stmts,
      flexibleCreditStmtIndex,
      nextBonState,
    };
  };

  let executed = false;
  let depositDebited = false;
  let lastErrorMsg = '';
  let finalBonState: FlexibleCreditEngineState | null = null;
  const stockCheckCount = qtyByProduct.size;

  const rollbackDepositDebit = async () => {
    if (!depositDebited || !originalBelanjaSnapshot) return;
    depositDebited = false;
    await env.DB.prepare(
      `UPDATE member_deposits
       SET balance = ?,
           total_out_all_time = ?,
           monthly_summary_json = ?,
           yearly_summary_json = ?,
           updated_at = ?
       WHERE id = ?`
    )
      .bind(
        originalBelanjaSnapshot.balance,
        originalBelanjaSnapshot.totalOutAllTime,
        originalBelanjaSnapshot.monthlySummaryJson,
        originalBelanjaSnapshot.yearlySummaryJson,
        new Date().toISOString(),
        originalBelanjaSnapshot.id
      )
      .run();
  };

  for (let attempt = 1; attempt <= 3; attempt++) {
    let nextDepositState: DepositEngineState | null = null;
    const wasAlreadyDebited = depositDebited;

    if (paidDeposit > 0 && belanjaEngineState && memberDepositAccountId && originalBelanjaSnapshot) {
      try {
        nextDepositState = applyPosBelanjaSpend(
          belanjaEngineState,
          paidDeposit,
          periodKey,
          saleNumber
        );
      } catch (depErr) {
        await rollbackDepositDebit();
        const msg =
          depErr instanceof Error
            ? depErr.message
            : 'Saldo Simpanan Belanja tidak mencukupi.';
        return jsonResponse({ error: msg }, 409);
      }

      if (!depositDebited) {
        const nextTotalOut = Math.max(
          nextDepositState.total_out_all_time,
          originalBelanjaSnapshot.totalOutAllTime + paidDeposit
        );
        const depRes = await env.DB.prepare(
          `UPDATE member_deposits
           SET balance = balance - ?,
               total_out_all_time = ?,
               monthly_summary_json = ?,
               yearly_summary_json = ?,
               updated_at = ?
           WHERE id = ? AND balance >= ?`
        )
          .bind(
            paidDeposit,
            nextTotalOut,
            JSON.stringify(nextDepositState.monthly_summary),
            JSON.stringify(nextDepositState.yearly_summary),
            nowIso,
            memberDepositAccountId,
            paidDeposit
          )
          .run();

        if (Number(depRes.meta?.changes ?? 0) !== 1) {
          return jsonResponse(
            { error: 'Saldo Simpanan Belanja tidak mencukupi (konflik transaksi bersamaan).' },
            409
          );
        }
        depositDebited = true;
      }
    }

    const { statements, flexibleCreditStmtIndex, nextBonState } = buildBatchStatements(
      saleNumber,
      wasAlreadyDebited ? nextDepositState : null
    );
    try {
      const results = await env.DB.batch(statements);

      for (let i = 0; i < stockCheckCount; i++) {
        if (Number(results[i]?.meta?.changes ?? 0) === 0) {
          await rollbackDepositDebit();
          return jsonResponse(
            { error: 'Salah satu produk tidak ditemukan saat checkout.' },
            404
          );
        }
      }

      if (
        activeBonRow &&
        flexibleCreditStmtIndex !== null &&
        Number(results[flexibleCreditStmtIndex]?.meta?.changes ?? 0) === 0
      ) {
        await rollbackDepositDebit();
        return jsonResponse(
          {
            error:
              'Konflik transaksi bersamaan pada data Bon Toko anggota. Silakan muat ulang dan coba lagi.',
            code: 'FLEXIBLE_CREDIT_CONFLICT',
          },
          409
        );
      }

      finalBonState = nextBonState;
      executed = true;
      break;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErrorMsg = msg;

      if (msg.includes('NOT NULL constraint failed: products.stock')) {
        await rollbackDepositDebit();
        return jsonResponse(
          { error: 'Stok produk tidak mencukupi (konflik transaksi bersamaan).' },
          409
        );
      }
      const lowerMsg = msg.toLowerCase();
      if (
        lowerMsg.includes('uq_flexible_credits_active') ||
        (lowerMsg.includes('unique constraint failed') &&
          lowerMsg.includes('flexible_credits'))
      ) {
        await rollbackDepositDebit();
        return jsonResponse(
          {
            error:
              'Konflik siklus aktif Bon Toko: terjadi transaksi bersamaan untuk anggota ini. Silakan muat ulang dan coba lagi.',
            code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT',
          },
          409
        );
      }
      if (msg.includes('UNIQUE constraint failed: sales.sale_number') && attempt < 3) {
        saleNumber = incrementSaleNumber(saleNumber, 1);
        continue;
      }
      await rollbackDepositDebit();
      throw err;
    }
  }

  if (!executed) {
    await rollbackDepositDebit();
    return jsonResponse(
      { error: lastErrorMsg || 'Gagal memproses transaksi kasir.' },
      409
    );
  }

  const serializedFlexibleCredit = finalBonState
    ? serializeFlexibleCreditResponse(finalBonState, {
        member_nrp: member?.nrp ?? activeBonRow?.member_nrp ?? null,
        member_nama: member?.nama ?? activeBonRow?.member_nama ?? null,
        member_satker: member?.satker ?? activeBonRow?.member_satker ?? null,
        member_tanggal_lahir:
          member?.tanggal_lahir ?? activeBonRow?.member_tanggal_lahir ?? null,
        updated_at: nowIso,
        asOfDate: getTodayJakartaIso(),
      })
    : null;

  const updatedProducts = Array.from(qtyByProduct.entries()).map(([productId, neededQty]) => {
    const prevStock = Number(productMap.get(productId)?.stock ?? 0);
    return {
      id: productId,
      stock: prevStock - neededQty,
      updated_at: nowIso,
    };
  });

  return jsonResponse(
    {
      success: true,
      sale_id: saleId,
      saleId,
      sale_number: saleNumber,
      saleNumber,
      transaction_date: txDate,
      period_year: periodYear,
      period_month: periodMonth,
      subtotal,
      discount,
      total_amount: totalAmount,
      paid_cash: effectivePaidCash,
      paid_deposit: paidDeposit,
      paid_credit: paidCredit,
      change,
      payment_scheme: paymentScheme,
      shift_id: activeShiftId,
      updated_products: updatedProducts,
      ...(serializedFlexibleCredit
        ? {
            flexible_credit: serializedFlexibleCredit,
            credit_due_date: creditDueDate,
          }
        : {}),
    },
    201
  );
};
