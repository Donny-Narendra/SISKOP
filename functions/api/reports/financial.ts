import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  analyzeFlexibleCreditsForPeriod,
  calculateRepaymentPortions,
  consolidateTopupRows,
  deduplicateClearanceRows,
  ensureFiscalSummariesFresh,
  extractTopupRelationsFromLoans,
  extractValidYmd,
  filterRedundantLegacyRepayments,
  getMonthDateBounds,
  isOpeningCashFlowCategory,
  isPosCashSaleCategory,
  isTopupCompensationPaymentMethod,
  isValidYmd,
  resolveRepaymentEffectiveYmd,
  type CashFlowItemLike,
  type FiscalMonthlySummaryRow,
  type FlexibleCreditSummaryQueryRow,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

// ─── Pure Formatting & Classification Helpers ────────────────────────────────

const INDONESIAN_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

type CashFlowItem = CashFlowItemLike;

function formatYmdToLocaleId(ymd: string): string {
  const valid = extractValidYmd(ymd);
  if (!valid) return ymd;
  const [y, m, d] = valid.split('-').map(Number);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

function formatDisplayDateId(raw?: string | null): string {
  const valid = extractValidYmd(raw);
  if (valid) return formatYmdToLocaleId(valid);
  return raw ? String(raw) : '-';
}

function compareChronological(a: CashFlowItem, b: CashFlowItem): number {
  if (a.isOpeningRow && !b.isOpeningRow) return -1;
  if (!a.isOpeningRow && b.isOpeningRow) return 1;
  const dateA = extractValidYmd(a.transaction_date) || extractValidYmd(a.created_at) || '';
  const dateB = extractValidYmd(b.transaction_date) || extractValidYmd(b.created_at) || '';
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  const crA = String(a.created_at || '');
  const crB = String(b.created_at || '');
  if (crA !== crB) return crA < crB ? -1 : 1;
  return a.id.localeCompare(b.id);
}

function classifyPosPaymentSource(sale: {
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
}): { sourceType: 'pos_cash' | 'pos_deposit' | 'pos_credit' | 'pos_split'; paymentMethodLabel: string } {
  const count = [sale.paid_cash > 0, sale.paid_deposit > 0, sale.paid_credit > 0].filter(Boolean).length;
  if (count > 1) return { sourceType: 'pos_split', paymentMethodLabel: 'POS • Campuran' };
  if (sale.paid_credit > 0 || sale.payment_scheme === 'store_credit') {
    return { sourceType: 'pos_credit', paymentMethodLabel: 'POS • Bon Toko' };
  }
  if (sale.paid_deposit > 0) {
    return { sourceType: 'pos_deposit', paymentMethodLabel: 'POS • Potong Simpanan' };
  }
  return { sourceType: 'pos_cash', paymentMethodLabel: 'POS • Tunai' };
}

function extractReceiptPeriodNumber(receipt?: string | null): number | null {
  if (!receipt) return null;
  const m = String(receipt).match(/\/B(\d+)(?:\/|$)/i);
  if (!m?.[1]) return null;
  const num = Number.parseInt(m[1], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const today = getTodayJakartaIso();
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const rawYear = url.searchParams.get('year');
  const rawMonth = url.searchParams.get('month');
  const unit = (url.searchParams.get('unit') || 'all').trim() || 'all';

  let rawStart: string;
  let rawEnd: string;

  if (mode === 'month' && (rawYear !== null || rawMonth !== null)) {
    const parsedYear = rawYear !== null && rawYear.trim() !== '' ? Number(rawYear) : NaN;
    const parsedMonth = rawMonth !== null && rawMonth.trim() !== '' ? Number(rawMonth) : NaN;
    if (
      !Number.isInteger(parsedYear) ||
      parsedYear < 2000 ||
      parsedYear > 2100 ||
      !Number.isInteger(parsedMonth) ||
      parsedMonth < 1 ||
      parsedMonth > 12
    ) {
      return jsonResponse(
        { error: 'Format year (2000..2100) dan month (1..12) tidak valid.' },
        400
      );
    }
    const bounds = getMonthDateBounds(parsedYear, parsedMonth);
    rawStart = bounds.startDate;
    rawEnd = bounds.endDate;
  } else {
    const defaultStart = `${today.slice(0, 7)}-01`;
    rawStart = (
      url.searchParams.get('startDate') ||
      url.searchParams.get('start_date') ||
      defaultStart
    ).trim();
    rawEnd = (
      url.searchParams.get('endDate') ||
      url.searchParams.get('end_date') ||
      today
    ).trim();

    if (!isValidYmd(rawStart) || !isValidYmd(rawEnd)) {
      return jsonResponse({ error: 'Format startDate dan endDate wajib YYYY-MM-DD.' }, 400);
    }
    if (rawStart > rawEnd) {
      return jsonResponse({ error: 'startDate tidak boleh melebihi endDate.' }, 400);
    }
  }

  const startDate = rawStart;
  const endDate = rawEnd;
  const db = env.DB;

  const monthStartMatch = /^(\d{4})-(\d{2})-01$/.exec(startDate);
  const sy = monthStartMatch ? Number(monthStartMatch[1]) : null;
  const sm = monthStartMatch ? Number(monthStartMatch[2]) : null;
  const prevYear = sy !== null && sm !== null ? (sm === 1 ? sy - 1 : sy) : null;
  const prevMonth = sm !== null ? (sm === 1 ? 12 : sm - 1) : null;

  const fiscalYear = Number(endDate.slice(0, 4));
  const targetEndMonth = Number(endDate.slice(5, 7));
  const isFullMonthFilter = Boolean(
    monthStartMatch &&
      sy !== null &&
      sm !== null &&
      sy === fiscalYear &&
      endDate === getEffectivePeriodDateIso(sy, sm)
  );

  // 1. Cek arsip monthly_closings M-1 dan ringkasan lintas tahun (bila sm === 1)
  const [priorArchive, crossYearPrevSummaryInitial] =
    monthStartMatch && prevYear !== null && prevMonth !== null
      ? await Promise.all([
          db
            .prepare(
              `SELECT fiscal_year, period_month, cutoff_date, closing_cash_balance
               FROM monthly_closings
               WHERE fiscal_year = ? AND period_month = ?
               LIMIT 1`
            )
            .bind(prevYear, prevMonth)
            .first<{
              fiscal_year: number;
              period_month: number;
              cutoff_date: string;
              closing_cash_balance: number;
            }>(),
          prevYear !== fiscalYear
            ? db
                .prepare(
                  `SELECT *
                   FROM fiscal_monthly_summaries
                   WHERE fiscal_year = ? AND period_month = ?
                   LIMIT 1`
                )
                .bind(prevYear, prevMonth)
                .first<FiscalMonthlySummaryRow>()
            : Promise.resolve(null),
        ])
      : [null, null];

  let crossYearPrevSummary = crossYearPrevSummaryInitial;
  if (
    crossYearPrevSummary &&
    Number(crossYearPrevSummary.needs_recalc) !== 0 &&
    prevYear !== null &&
    prevMonth !== null
  ) {
    const refreshedPrev = await ensureFiscalSummariesFresh(db, prevYear, prevMonth);
    crossYearPrevSummary = refreshedPrev.summariesByMonth.get(prevMonth) ?? crossYearPrevSummary;
  }

  // 2. Pastikan ringkasan bulanan fiskal segar (0 scan transaksi bila bersih)
  const { summariesByMonth, recalculatedFromMonth } = await ensureFiscalSummariesFresh(
    db,
    fiscalYear,
    targetEndMonth
  );

  const prevSummaryRow: FiscalMonthlySummaryRow | null =
    prevYear !== null && prevMonth !== null
      ? prevYear === fiscalYear
        ? (summariesByMonth.get(prevMonth) ?? null)
        : crossYearPrevSummary
      : null;

  const currentMonthSummary: FiscalMonthlySummaryRow | null =
    isFullMonthFilter && sm !== null ? (summariesByMonth.get(sm) ?? null) : null;

  const month1Summary: FiscalMonthlySummaryRow | null =
    monthStartMatch && sy === fiscalYear && sm === 1
      ? (summariesByMonth.get(1) ?? null)
      : null;

  const hasPriorArchive = Boolean(
    priorArchive &&
      priorArchive.closing_cash_balance !== null &&
      priorArchive.closing_cash_balance !== undefined
  );
  const skipPrePeriodScan = Boolean(hasPriorArchive || prevSummaryRow || month1Summary);

  const endYearNum = fiscalYear;
  const [
    priorCfRes,
    priorSalesRes,
    periodCfRes,
    periodSalesRes,
    topupLoansRes,
    periodSaleItemsRes,
    allRepaymentsRes,
    opnameAdjRes,
    allLoansAsOfRes,
    allDepositTxRes,
    allMemberDepositsRes,
    allActiveProductsRes,
    storeCreditSalesRes,
    storeCreditPayRes,
    unpaidSupplierRow,
    failedDebitTxRes,
    failedDebitsRes,
    flexibleCreditsRes,
    closedFiscalRow,
  ] = await Promise.all([
    skipPrePeriodScan
      ? Promise.resolve({ results: [] as Array<{ id: string; direction: string; amount: number; category: string; reference_id: string | null; description: string | null; created_at: string }> })
      : db
          .prepare(
            `SELECT id, direction, amount, category, reference_id, description, created_at
             FROM cash_flow
             WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
          )
          .bind(startDate)
          .all<{ id: string; direction: string; amount: number; category: string; reference_id: string | null; description: string | null; created_at: string }>(),
    skipPrePeriodScan
      ? Promise.resolve({ results: [] as Array<{ id: string; paid_cash: number }> })
      : db
          .prepare(
            `SELECT id, paid_cash
             FROM sales
             WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
               AND paid_cash > 0
               AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
          )
          .bind(startDate)
          .all<{ id: string; paid_cash: number }>(),
    db
      .prepare(
        `SELECT
           id, direction, amount, category, reference_id, description,
           COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
           created_at
         FROM cash_flow
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, created_at ASC, id ASC`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        direction: string;
        amount: number;
        category: string;
        reference_id: string | null;
        description: string | null;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT
           s.id, s.sale_number, s.member_id, s.subtotal, s.discount, s.total_amount,
           s.paid_cash, s.paid_deposit, s.paid_credit, s.payment_scheme,
           COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) AS eff_date,
           s.created_at,
           a.nrp AS member_nrp,
           a.nama AS member_nama
         FROM sales s
         LEFT JOIN anggota a ON a.id = s.member_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, s.created_at ASC, s.id ASC`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        sale_number: string;
        member_id: string | null;
        subtotal: number;
        discount: number;
        total_amount: number;
        paid_cash: number;
        paid_deposit: number;
        paid_credit: number;
        payment_scheme: string;
        eff_date: string;
        created_at: string;
        member_nrp: string | null;
        member_nama: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, loan_number, refinanced_loan_id, topup_settlement_amount,
                transaction_date, disbursed_at, approved_at, created_at, notes
         FROM loans`
      )
      .all<{
        id: string;
        loan_number: string | null;
        refinanced_loan_id: string | null;
        topup_settlement_amount: number | null;
        transaction_date: string | null;
        disbursed_at: string | null;
        approved_at: string | null;
        created_at: string;
        notes: string | null;
      }>(),
    db
      .prepare(
        `SELECT
           si.sale_id,
           si.product_id,
           si.product_name,
           si.qty,
           si.price,
           si.buy_price AS item_buy_price,
           p.name AS product_master_name,
           p.buy_price AS master_buy_price,
           COALESCE(pc.name, 'Lainnya') AS category_name
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?`
      )
      .bind(startDate, endDate)
      .all<{
        sale_id: string;
        product_id: string | null;
        product_name: string;
        qty: number;
        price: number;
        item_buy_price: number;
        product_master_name: string | null;
        master_buy_price: number | null;
        category_name: string;
      }>(),
    db
      .prepare(
        `SELECT
           lr.id, lr.loan_id, lr.schedule_id, lr.amount_paid, lr.principal_portion,
           lr.margin_portion, lr.period_year, lr.period_month, lr.transaction_date,
           lr.payment_date, lr.payment_method, lr.receipt_number, lr.notes, lr.created_at,
           ls.period_number AS sched_period_number,
           ls.target_amount AS sched_target_amount,
           ls.principal_portion AS sched_principal_portion,
           ls.margin_portion AS sched_margin_portion,
           ls.paid_amount AS sched_paid_amount,
           ls.status AS sched_status,
           l.loan_number, l.member_id, l.amount AS loan_amount,
           l.principal_amount AS loan_principal_amount,
           l.cost_price AS loan_cost_price,
           l.markup_amount AS loan_markup_amount,
           l.item_description AS loan_item_description,
           l.status AS loan_status,
           a.nrp AS member_nrp,
           a.nama AS member_nama
         FROM loan_repayments lr
         LEFT JOIN loan_schedules ls ON ls.id = lr.schedule_id
         LEFT JOIN loans l ON l.id = lr.loan_id
         LEFT JOIN anggota a ON a.id = l.member_id`
      )
      .all<{
        id: string;
        loan_id: string;
        schedule_id: string | null;
        amount_paid: number;
        principal_portion: number;
        margin_portion: number;
        period_year: number | null;
        period_month: number | null;
        transaction_date: string | null;
        payment_date: string | null;
        payment_method: string | null;
        receipt_number: string | null;
        notes: string | null;
        created_at: string;
        sched_period_number: number | null;
        sched_target_amount: number | null;
        sched_principal_portion: number | null;
        sched_margin_portion: number | null;
        sched_paid_amount: number | null;
        sched_status: string | null;
        loan_number: string | null;
        member_id: string | null;
        loan_amount: number | null;
        loan_principal_amount: number | null;
        loan_cost_price: number | null;
        loan_markup_amount: number | null;
        loan_item_description: string | null;
        loan_status: string | null;
        member_nrp: string | null;
        member_nama: string | null;
      }>(),
    db
      .prepare(
        `SELECT
           soa.id, soa.product_id, soa.reference_no, soa.qty_in, soa.qty_out,
           soa.unit_cost, soa.total_value, soa.notes, soa.created_at,
           p.name AS product_name
         FROM stock_opname_adjustments soa
         LEFT JOIN products p ON p.id = soa.product_id
         WHERE substr(soa.created_at, 1, 10) BETWEEN ? AND ?`
      )
      .bind(startDate, endDate)
      .all<{
        id: string;
        product_id: string;
        reference_no: string;
        qty_in: number;
        qty_out: number;
        unit_cost: number;
        total_value: number;
        notes: string | null;
        created_at: string;
        product_name: string | null;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, amount, principal_amount, sisa_pinjaman, status,
                transaction_date, disbursed_at, start_date, created_at
         FROM loans`
      )
      .all<{
        id: string;
        member_id: string;
        amount: number;
        principal_amount: number;
        sisa_pinjaman: number;
        status: string;
        transaction_date: string | null;
        disbursed_at: string | null;
        start_date: string | null;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT member_deposit_id, transaction_type, amount, for_year, for_month, transaction_date, created_at
         FROM deposit_transactions`
      )
      .all<{
        member_deposit_id: string;
        transaction_type: string;
        amount: number;
        for_year: number | null;
        for_month: number | null;
        transaction_date: string | null;
        created_at: string;
      }>(),
    db.prepare('SELECT id, balance, created_at FROM member_deposits').all<{
      id: string;
      balance: number;
      created_at: string;
    }>(),
    db
      .prepare('SELECT id, stock, buy_price, is_active FROM products WHERE is_active = 1 AND stock > 0')
      .all<{ id: string; stock: number; buy_price: number; is_active: number }>(),
    db
      .prepare(
        `SELECT id, member_id, paid_credit
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{ id: string; member_id: string | null; paid_credit: number }>(),
    db
      .prepare(
        `SELECT scp.sale_id, scp.member_id, scp.amount, s.member_id AS sale_member_id
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE COALESCE(NULLIF(scp.transaction_date, ''), NULLIF(scp.payment_date, ''), substr(scp.created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{
        sale_id: string | null;
        member_id: string | null;
        amount: number;
        sale_member_id: string | null;
      }>(),
    currentMonthSummary
      ? Promise.resolve({ unpaid_debt: currentMonthSummary.closing_supplier_debt })
      : db
          .prepare(
            `SELECT COALESCE(SUM(total_amount), 0) AS unpaid_debt
             FROM purchases
             WHERE LOWER(COALESCE(payment_status, 'paid')) != 'paid'
               AND COALESCE(NULLIF(purchase_date, ''), substr(created_at, 1, 10)) <= ?`
          )
          .bind(endDate)
          .first<{ unpaid_debt: number }>(),
    db
      .prepare(
        `SELECT failed_debit_id, tx_type, amount
         FROM failed_debit_transactions
         WHERE COALESCE(NULLIF(transaction_date, ''), NULLIF(tx_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{ failed_debit_id: string; tx_type: string; amount: number }>(),
    db
      .prepare(
        `SELECT id, member_id, total_principal, total_paid, remaining_balance
         FROM failed_debits
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(endDate)
      .all<{
        id: string;
        member_id: string | null;
        total_principal: number;
        total_paid: number;
        remaining_balance: number;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                remaining_balance, status, additions_json, installments_json, opened_date, closed_at
         FROM flexible_credits`
      )
      .all<FlexibleCreditSummaryQueryRow>(),
    db
      .prepare(
        `SELECT * FROM fiscal_year_closings WHERE fiscal_year = ? AND status = 'CLOSED' LIMIT 1`
      )
      .bind(endYearNum)
      .first<Record<string, unknown>>(),
  ]);

  // ── A. Arus Kas (Opening Balance + Period Rows + Top-Up Consolidation) ──
  let prePeriodOpeningBalance = 0;
  let openingBalanceSource: 'monthly_closing' | 'live_scan' = 'live_scan';
  let openingBalanceArchive: {
    fiscalYear: number;
    periodMonth: number;
    cutoffDate: string;
  } | null = null;

  if (hasPriorArchive && priorArchive) {
    prePeriodOpeningBalance = toIntRupiah(priorArchive.closing_cash_balance, 0);
    openingBalanceSource = 'monthly_closing';
    openingBalanceArchive = {
      fiscalYear: toIntRupiah(priorArchive.fiscal_year, 0),
      periodMonth: toIntRupiah(priorArchive.period_month, 0),
      cutoffDate: String(priorArchive.cutoff_date || ''),
    };
  } else if (prevSummaryRow) {
    prePeriodOpeningBalance = toIntRupiah(prevSummaryRow.closing_cash, 0);
  } else if (!month1Summary) {
    const dedupedPriorCf = deduplicateClearanceRows(priorCfRes.results ?? []);
    let bal = 0;
    const priorPosCfRefs = new Set<string>();
    let hasPriorPosWithoutRef = false;
    for (const r of dedupedPriorCf) {
      const amt = toIntRupiah(r.amount, 0);
      bal += String(r.direction || '').toLowerCase() === 'out' ? -amt : amt;
      if (isPosCashSaleCategory(r.category)) {
        if (r.reference_id) priorPosCfRefs.add(String(r.reference_id));
        else hasPriorPosWithoutRef = true;
      }
    }
    if (!hasPriorPosWithoutRef) {
      for (const s of priorSalesRes.results ?? []) {
        const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (cash > 0 && !priorPosCfRefs.has(s.id)) bal += cash;
      }
    }
    prePeriodOpeningBalance = bal;
  }

  const dedupedPeriodCf = deduplicateClearanceRows(periodCfRes.results ?? []);
  const rawPeriodItems: CashFlowItem[] = [];
  let periodStartOpeningDelta = 0;
  let opex = 0;

  const periodPosCfRefs = new Set<string>();
  let hasPeriodPosWithoutRef = false;

  for (const r of dedupedPeriodCf) {
    const dir: 'in' | 'out' = String(r.direction || '').toLowerCase() === 'out' ? 'out' : 'in';
    const rawAmt = Math.max(0, toIntRupiah(r.amount, 0));
    const cat = String(r.category || 'lainnya');
    const effYmd = extractValidYmd(r.eff_date) || extractValidYmd(r.created_at);
    const isPeriodStartOpeningRow = Boolean(effYmd === startDate && isOpeningCashFlowCategory(cat));

    if (isPeriodStartOpeningRow) {
      periodStartOpeningDelta += dir === 'out' ? -rawAmt : rawAmt;
    }

    if (dir === 'out' && cat.trim().toLowerCase() === 'beban_operasional') {
      opex += rawAmt;
    }

    if (isPosCashSaleCategory(cat)) {
      if (r.reference_id) periodPosCfRefs.add(String(r.reference_id));
      else hasPeriodPosWithoutRef = true;
    }

    const rawDesc = String(r.description || '').trim();
    const catUpper = cat.trim().toUpperCase();
    const desc =
      rawDesc !== ''
        ? rawDesc
        : catUpper === 'SALDO_AWAL_SIMPANAN'
          ? 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)'
          : catUpper === 'MODAL_KASIR_AWAL'
            ? 'Penyerahan Modal Kas Kecil Awal Shift Kasir'
            : '-';

    rawPeriodItems.push({
      id: r.id,
      tanggal: effYmd ? formatYmdToLocaleId(effYmd) : formatDisplayDateId(r.created_at),
      transaction_date: effYmd,
      referensi: `CF-${r.id.slice(0, 8).toUpperCase()}`,
      deskripsi: desc,
      kategori: cat,
      unit_usaha: 'Umum',
      kas_masuk: isPeriodStartOpeningRow ? 0 : dir === 'in' ? rawAmt : 0,
      kas_keluar: isPeriodStartOpeningRow ? 0 : dir === 'out' ? rawAmt : 0,
      saldo_berjalan: 0,
      reference_id: r.reference_id ?? null,
      direction: dir,
      created_at: r.created_at,
      ...(isPeriodStartOpeningRow ? { isOpeningRow: true, opening_amount: rawAmt } : {}),
    });
  }

  if (!hasPriorArchive && !prevSummaryRow && month1Summary) {
    prePeriodOpeningBalance = toIntRupiah(month1Summary.opening_cash, 0) - periodStartOpeningDelta;
  }

  const openingBalance = prePeriodOpeningBalance + periodStartOpeningDelta;

  if (!hasPeriodPosWithoutRef) {
    for (const s of periodSalesRes.results ?? []) {
      const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
      if (cash > 0 && !periodPosCfRefs.has(s.id)) {
        const effYmd = extractValidYmd(s.eff_date) || extractValidYmd(s.created_at);
        const amtLabel = Math.round(cash).toLocaleString('id-ID');
        rawPeriodItems.push({
          id: s.id,
          tanggal: effYmd ? formatYmdToLocaleId(effYmd) : formatDisplayDateId(s.created_at),
          transaction_date: effYmd,
          referensi: `POS-${s.id.slice(0, 8).toUpperCase()}`,
          deskripsi: s.member_nama
            ? `Penjualan Tunai POS (${s.sale_number}) — ${s.member_nrp || '-'} - ${s.member_nama} (Rp ${amtLabel})`
            : `Penjualan Tunai POS (${s.sale_number}) - Pelanggan Umum (Rp ${amtLabel})`,
          kategori: 'penjualan_tunai',
          unit_usaha: 'Retail Toko',
          kas_masuk: cash,
          kas_keluar: 0,
          saldo_berjalan: 0,
          reference_id: s.id,
          direction: 'in',
          created_at: s.created_at,
        });
      }
    }
  }

  rawPeriodItems.sort(compareChronological);
  const topupRelations = extractTopupRelationsFromLoans(topupLoansRes.results ?? []);
  const consolidatedRows = consolidateTopupRows(rawPeriodItems, topupRelations).sort(
    compareChronological
  );

  let runningSaldo = openingBalance;
  const finalTransactions = consolidatedRows.map((tx) => {
    runningSaldo += tx.kas_masuk - tx.kas_keluar;
    return { ...tx, saldo_berjalan: runningSaldo };
  });

  const inflowTotal = finalTransactions.reduce((s, r) => s + r.kas_masuk, 0);
  const outflowTotal = finalTransactions.reduce((s, r) => s + r.kas_keluar, 0);
  const netCashflow = inflowTotal - outflowTotal;
  const closingBalance = openingBalance + netCashflow;

  // ── B. Estimasi SHU (POS + Pembiayaan Barang + Opname - OPEX) ──
  const salesList = periodSalesRes.results ?? [];
  const grossSales = salesList.reduce((s, r) => s + toIntRupiah(r.total_amount, 0), 0);

  let cogs = 0;
  const marginMap: Record<string, { omzet: number; hpp: number; kategori: string }> = {};
  const itemsBySaleId = new Map<
    string,
    Array<{
      productName: string;
      categoryName: string;
      qty: number;
      sellPrice: number;
      buyPrice: number;
      subtotalOmzet: number;
      subtotalHpp: number;
      subtotalProfit: number;
    }>
  >();

  for (const si of periodSaleItemsRes.results ?? []) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const sellPrice = Math.max(0, toIntRupiah(si.price, 0));
    const buyPrice =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    const subtotalOmzet = qty * sellPrice;
    const subtotalHpp = qty * buyPrice;
    const subtotalProfit = subtotalOmzet - subtotalHpp;
    const categoryName = si.category_name || 'Lainnya';
    const productName = si.product_name || si.product_master_name || 'Produk';

    cogs += subtotalHpp;

    if (!marginMap[categoryName]) {
      marginMap[categoryName] = { omzet: 0, hpp: 0, kategori: categoryName };
    }
    marginMap[categoryName].omzet += subtotalOmzet;
    marginMap[categoryName].hpp += subtotalHpp;

    const arr = itemsBySaleId.get(si.sale_id) ?? [];
    arr.push({
      productName,
      categoryName,
      qty,
      sellPrice,
      buyPrice,
      subtotalOmzet,
      subtotalHpp,
      subtotalProfit,
    });
    itemsBySaleId.set(si.sale_id, arr);
  }

  const shuReferenceRows: Array<Record<string, unknown> & { rawDate: string }> = [];

  for (const sale of salesList) {
    const lineItems = itemsBySaleId.get(sale.id) ?? [];
    const itemsHpp = lineItems.reduce((s, it) => s + it.subtotalHpp, 0);
    const omzet = toIntRupiah(sale.total_amount, 0);
    const grossProfitRow = omzet - itemsHpp;
    const marginPctRow = omzet > 0 ? (grossProfitRow / omzet) * 100 : 0;
    const { sourceType, paymentMethodLabel } = classifyPosPaymentSource(sale);
    const effYmd = extractValidYmd(sale.eff_date) || extractValidYmd(sale.created_at) || '';

    shuReferenceRows.push({
      id: `pos-${sale.id}`,
      referenceNumber: sale.sale_number || `INV-${sale.id.slice(0, 8).toUpperCase()}`,
      sourceType,
      transactionDate: formatDisplayDateId(effYmd || sale.created_at),
      rawDate: effYmd || sale.created_at,
      memberName: sale.member_nama || 'Pelanggan Umum',
      memberNrp: sale.member_nrp || '',
      paymentMethodLabel,
      omzet,
      hpp: itemsHpp,
      grossProfit: grossProfitRow,
      marginPercent: marginPctRow,
      discount: toIntRupiah(sale.discount, 0),
      items: lineItems,
    });
  }

  // Realisasi margin pembiayaan barang
  const repaymentsByLoan = new Map<string, typeof allRepaymentsRes.results>();
  for (const r of allRepaymentsRes.results ?? []) {
    if (!r.loan_id) continue;
    const bucket = repaymentsByLoan.get(r.loan_id) ?? [];
    bucket.push(r);
    repaymentsByLoan.set(r.loan_id, bucket);
  }

  const cleanedAllRepayments: NonNullable<typeof allRepaymentsRes.results> = [];
  for (const bucket of repaymentsByLoan.values()) {
    cleanedAllRepayments.push(...filterRedundantLegacyRepayments(bucket));
  }

  let goodsFinancingMargin = 0;
  const groupedLoanMap = new Map<
    string,
    {
      loanNumber: string | null;
      loanStatus: string | null;
      memberName: string;
      memberNrp: string;
      totalRealizedMargin: number;
      totalPaidInPeriod: number;
      totalPrincipalInPeriod: number;
      installmentCount: number;
      latestRawDate: string;
      items: Array<Record<string, unknown>>;
    }
  >();

  for (const r of cleanedAllRepayments) {
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    if (methodUpper === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(methodUpper)) continue;
    const paidAmt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (paidAmt <= 0) continue;

    const pDate = resolveRepaymentEffectiveYmd(r);
    if (!pDate || pDate < startDate || pDate > endDate) continue;

    if (r.schedule_id && r.sched_status) {
      const schedSt = String(r.sched_status).trim().toLowerCase();
      if (toIntRupiah(r.sched_paid_amount, 0) <= 0 || schedSt === 'unpaid') continue;
    }

    const totalAkad = Math.max(
      0,
      toIntRupiah(r.loan_principal_amount, 0) > 0
        ? toIntRupiah(r.loan_principal_amount, 0)
        : toIntRupiah(r.loan_amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(r.loan_markup_amount, 0));
    const explicitMargin = Math.max(0, toIntRupiah(r.margin_portion, 0));

    let marginPortion = 0;
    let principalPortion = 0;

    if (totalAkad > 0 && totalMargin > 0) {
      marginPortion = Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin));
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else if (explicitMargin > 0) {
      marginPortion = explicitMargin;
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else {
      const portions = calculateRepaymentPortions({
        amountPaid: paidAmt,
        targetAmount: toIntRupiah(r.sched_target_amount, paidAmt),
        scheduleMarginPortion: r.sched_margin_portion,
        loanCostPrice: r.loan_cost_price,
        loanMarkupAmount: r.loan_markup_amount,
        loanTotalAmount: totalAkad,
      });
      marginPortion = portions.marginPortion;
      principalPortion = portions.principalPortion;
    }

    goodsFinancingMargin += marginPortion;

    const groupKey = r.loan_id || r.loan_number || r.receipt_number || r.id;
    const receiptNumber = r.receipt_number || `PAY-${r.id.slice(0, 8).toUpperCase()}`;
    const periodNumber =
      r.sched_period_number !== null && r.sched_period_number !== undefined
        ? Number(r.sched_period_number)
        : extractReceiptPeriodNumber(receiptNumber);

    const lineItem = {
      productName: r.loan_item_description ? `${receiptNumber} — ${r.loan_item_description}` : receiptNumber,
      categoryName: marginPortion > 0 ? 'Pembiayaan Barang' : 'Pinjaman Reguler (0% Jasa)',
      qty: 1,
      sellPrice: marginPortion,
      buyPrice: 0,
      subtotalOmzet: marginPortion,
      subtotalHpp: 0,
      subtotalProfit: marginPortion,
      receiptNumber,
      periodNumber,
      paymentDate: formatDisplayDateId(pDate),
      rawPaymentDate: pDate,
      paidAmt,
      principalPortion,
      realizedMargin: marginPortion,
    };

    const existing = groupedLoanMap.get(groupKey);
    if (existing) {
      existing.totalRealizedMargin += marginPortion;
      existing.totalPaidInPeriod += paidAmt;
      existing.totalPrincipalInPeriod += principalPortion;
      existing.installmentCount += 1;
      if (!existing.latestRawDate || pDate > existing.latestRawDate) {
        existing.latestRawDate = pDate;
      }
      existing.items.push(lineItem);
    } else {
      groupedLoanMap.set(groupKey, {
        loanNumber: r.loan_number,
        loanStatus: r.loan_status,
        memberName: r.member_nama || 'Pelanggan Umum',
        memberNrp: r.member_nrp || '',
        totalRealizedMargin: marginPortion,
        totalPaidInPeriod: paidAmt,
        totalPrincipalInPeriod: principalPortion,
        installmentCount: 1,
        latestRawDate: pDate,
        items: [lineItem],
      });
    }
  }

  for (const [groupKey, group] of groupedLoanMap.entries()) {
    const hasMargin = group.totalRealizedMargin > 0;
    const isPaidOff = ['paid_off', 'lunas', 'completed', 'settled'].includes(
      String(group.loanStatus || '').trim().toLowerCase()
    );
    shuReferenceRows.push({
      id: `loan-contract-${groupKey}`,
      referenceNumber: group.loanNumber || `LOAN-${groupKey.slice(0, 8).toUpperCase()}`,
      subLabel: `${group.installmentCount} Angsuran${isPaidOff ? ' • Lunas Penuh' : ''}`,
      sourceType: 'LOAN_CONTRACT',
      transactionDate: formatDisplayDateId(group.latestRawDate),
      rawDate: group.latestRawDate,
      memberName: group.memberName,
      memberNrp: group.memberNrp,
      paymentMethodLabel: hasMargin ? 'Margin Pembiayaan' : 'Pinjaman Reguler (0% Jasa)',
      omzet: group.totalRealizedMargin,
      hpp: 0,
      grossProfit: group.totalRealizedMargin,
      marginPercent: hasMargin ? 100 : 0,
      repaymentAmount: group.totalPaidInPeriod,
      principalPortion: group.totalPrincipalInPeriod,
      loanNumber: group.loanNumber,
      installmentCount: group.installmentCount,
      isPaidOff,
      items: group.items,
    });
  }

  // Stock opname impact
  let opnameShrinkageLoss = 0;
  let opnameSurplusGain = 0;
  for (const adj of opnameAdjRes.results ?? []) {
    const qtyIn = Math.max(0, toIntRupiah(adj.qty_in, 0));
    const qtyOut = Math.max(0, toIntRupiah(adj.qty_out, 0));
    const unitCost = Math.max(0, toIntRupiah(adj.unit_cost, 0));
    const surplusVal = qtyIn * unitCost;
    const shrinkageVal = qtyOut * unitCost;
    const netVal = surplusVal - shrinkageVal;
    opnameSurplusGain += surplusVal;
    opnameShrinkageLoss += shrinkageVal;

    shuReferenceRows.push({
      id: `opname-${adj.id}`,
      referenceNumber: adj.reference_no || `OPN-${adj.id.slice(0, 8).toUpperCase()}`,
      sourceType: 'stock_opname',
      transactionDate: formatDisplayDateId(adj.created_at),
      rawDate: adj.created_at,
      memberName: 'Audit Inventori Gudang',
      memberNrp: '',
      paymentMethodLabel: qtyIn > 0 ? 'Surplus Stock Opname' : 'Selisih Kurang Opname',
      omzet: surplusVal,
      hpp: shrinkageVal,
      grossProfit: netVal,
      marginPercent: 0,
      items: [
        {
          productName: adj.product_name || adj.notes || 'Penyesuaian Opname',
          categoryName: 'Stock Opname',
          qty: qtyIn > 0 ? qtyIn : qtyOut,
          sellPrice: qtyIn > 0 ? unitCost : 0,
          buyPrice: unitCost,
          subtotalOmzet: surplusVal,
          subtotalHpp: shrinkageVal,
          subtotalProfit: netVal,
        },
      ],
    });
  }

  const opnameNetImpact = opnameSurplusGain - opnameShrinkageLoss;
  shuReferenceRows.sort((a, b) => (b.rawDate > a.rawDate ? 1 : b.rawDate < a.rawDate ? -1 : 0));

  const grossProfit = grossSales - cogs;
  const estimatedShu = grossProfit + goodsFinancingMargin + opnameNetImpact - opex;
  const totalRevenue = grossSales + goodsFinancingMargin;
  const marginPercentage = totalRevenue > 0 ? (estimatedShu / totalRevenue) * 100 : 0;

  const marginPerKategori = Object.values(marginMap).map((m) => ({
    kategori: m.kategori,
    omzet: m.omzet,
    hpp: m.hpp,
    laba_kotor: m.omzet - m.hpp,
    gross_margin_pct: m.omzet > 0 ? ((m.omzet - m.hpp) / m.omzet) * 100 : 0,
  }));

  // ── C. Ringkasan Neraca As-Of endDate ──
  const flexAnalysis = analyzeFlexibleCreditsForPeriod(
    flexibleCreditsRes.results ?? [],
    endDate
  );
  const flexBonSummary = flexAnalysis.byType.BON_TOKO;
  const flexTalanganSummary = flexAnalysis.byType.DANA_TALANGAN;
  const flexBayarSendiriSummary = flexAnalysis.byType.BAYAR_SENDIRI;
  const flexSisaKliringSummary = flexAnalysis.byType.SISA_KLIRING;

  // C1. Loan receivable as-of endDate (Mesin 1 loans + Mesin 3 BAYAR_SENDIRI / SISA_KLIRING)
  let totalLoanReceivable = 0;
  let activeLoanCount = 0;
  const activeBorrowerIds = new Set<string>();

  for (const loan of allLoansAsOfRes.results ?? []) {
    const statusLower = String(loan.status || '').trim().toLowerCase();
    if (['pending', 'rejected', 'draft', 'ditolak', 'cancelled'].includes(statusLower)) continue;
    const effDate =
      extractValidYmd(loan.transaction_date) ||
      extractValidYmd(loan.disbursed_at) ||
      extractValidYmd(loan.start_date) ||
      extractValidYmd(loan.created_at);
    if (effDate && effDate > endDate) continue;

    const principal = Math.max(
      0,
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0)
    );
    const loanRepays = filterRedundantLegacyRepayments(repaymentsByLoan.get(loan.id) ?? []);
    let paidUpToEnd = 0;
    let paidAfterEnd = 0;
    for (const r of loanRepays) {
      const amt = Math.max(0, toIntRupiah(r.amount_paid, 0));
      if (amt <= 0) continue;
      const repayEff = resolveRepaymentEffectiveYmd(r) || extractValidYmd(r.created_at);
      if (repayEff && repayEff > endDate) paidAfterEnd += amt;
      else paidUpToEnd += amt;
    }

    const isClosedStatus = ['paid_off', 'completed', 'lunas', 'paid'].includes(statusLower);
    let remainingAtEnd = 0;
    if (loan.sisa_pinjaman !== null && loan.sisa_pinjaman !== undefined) {
      const currentRem = isClosedStatus ? 0 : Math.max(0, toIntRupiah(loan.sisa_pinjaman, 0));
      remainingAtEnd = Math.min(principal || currentRem + paidAfterEnd, currentRem + paidAfterEnd);
    } else {
      remainingAtEnd = isClosedStatus && paidAfterEnd === 0 ? 0 : Math.max(0, principal - paidUpToEnd);
    }

    if (remainingAtEnd > 0) {
      totalLoanReceivable += remainingAtEnd;
      activeLoanCount += 1;
      activeBorrowerIds.add(loan.member_id || loan.id);
    }
  }

  for (const [mId, bucket] of flexBayarSendiriSummary.byMember.entries()) {
    if (bucket.remainingAsOf > 0) {
      totalLoanReceivable += bucket.remainingAsOf;
      activeBorrowerIds.add(mId);
    }
  }
  activeLoanCount += flexBayarSendiriSummary.activeCycleCount;

  for (const [mId, bucket] of flexSisaKliringSummary.byMember.entries()) {
    if (bucket.remainingAsOf > 0) {
      totalLoanReceivable += bucket.remainingAsOf;
      activeBorrowerIds.add(mId);
    }
  }
  activeLoanCount += flexSisaKliringSummary.activeCycleCount;

  const loanReceivableSummary = {
    totalLoanReceivable,
    activeBorrowersCount: activeBorrowerIds.size,
    activeLoanCount,
  };

  // C2. Member savings liability as-of endDate
  const endYear = Number(endDate.slice(0, 4));
  const endMonth = Number(endDate.slice(5, 7));
  const mdIdsWithAnyTx = new Set<string>();
  let totalDepositsIn = 0;
  let totalWithdrawalsOut = 0;

  for (const tx of allDepositTxRes.results ?? []) {
    if (tx.member_deposit_id) mdIdsWithAnyTx.add(tx.member_deposit_id);
    const txType = String(tx.transaction_type || 'deposit').toLowerCase();
    if (txType === 'deposit' && tx.for_year !== null && tx.for_month !== null) {
      const fy = Number(tx.for_year);
      const fm = Number(tx.for_month);
      if (Number.isInteger(fy) && Number.isInteger(fm) && (fy > endYear || (fy === endYear && fm > endMonth))) {
        continue;
      }
    } else {
      const eff = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (eff && eff > endDate) continue;
    }

    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    if (amt <= 0) continue;
    if (txType === 'withdrawal' || txType === 'termination') totalWithdrawalsOut += amt;
    else totalDepositsIn += amt;
  }

  for (const md of allMemberDepositsRes.results ?? []) {
    if (mdIdsWithAnyTx.has(md.id)) continue;
    const mdDate = extractValidYmd(md.created_at);
    if (!mdDate || mdDate <= endDate) {
      const bal = Math.max(0, toIntRupiah(md.balance, 0));
      if (bal > 0) totalDepositsIn += bal;
    }
  }

  const memberSavingsSummary = {
    totalMemberSavings: Math.max(0, totalDepositsIn - totalWithdrawalsOut),
    totalDepositsIn,
    totalWithdrawalsOut,
  };

  // C3. Inventory asset summary
  let totalInventoryAssetValue = 0;
  let activeSkuCount = 0;
  let totalStockUnits = 0;
  for (const p of allActiveProductsRes.results ?? []) {
    const stock = Math.max(0, toIntRupiah(p.stock, 0));
    if (stock <= 0) continue;
    activeSkuCount += 1;
    totalStockUnits += stock;
    totalInventoryAssetValue += stock * Math.max(0, toIntRupiah(p.buy_price, 0));
  }
  const inventoryAssetSummary = {
    totalInventoryAssetValue,
    activeSkuCount,
    totalStockUnits,
  };

  // C4. Store credit summary as-of endDate (Mesin 3 BON_TOKO + fallback arsip pra-cutover)
  const legacyCreditByMember = new Map<string, number>();
  const legacyPaidByMember = new Map<string, number>();
  let totalCreditSales = flexBonSummary.totalAddedAsOf;
  let totalRepaid = flexBonSummary.totalPaidAsOf;
  let unlinkedRepaid = 0;

  for (const sc of storeCreditSalesRes.results ?? []) {
    if (sc.member_id && flexBonSummary.memberIds.has(sc.member_id)) continue;
    if (flexBonSummary.refs.has(sc.id)) continue;
    const amt = Math.max(0, toIntRupiah(sc.paid_credit, 0));
    totalCreditSales += amt;
    const key = sc.member_id || `sale:${sc.id}`;
    legacyCreditByMember.set(key, (legacyCreditByMember.get(key) || 0) + amt);
  }
  for (const sp of storeCreditPayRes.results ?? []) {
    const mKey = sp.member_id || sp.sale_member_id || '';
    if (mKey && flexBonSummary.memberIds.has(mKey)) continue;
    if (sp.sale_id && flexBonSummary.refs.has(sp.sale_id)) continue;
    const amt = Math.max(0, toIntRupiah(sp.amount, 0));
    totalRepaid += amt;
    const key = sp.member_id || sp.sale_member_id || (sp.sale_id ? `sale:${sp.sale_id}` : '');
    if (key) legacyPaidByMember.set(key, (legacyPaidByMember.get(key) || 0) + amt);
    else unlinkedRepaid += amt;
  }

  let legacyOutstandingReceivable = 0;
  const activeBonDebtorIds = new Set<string>(flexBonSummary.debtorMemberIds);
  for (const [key, credit] of legacyCreditByMember.entries()) {
    const rem = Math.max(0, credit - (legacyPaidByMember.get(key) || 0));
    if (rem > 0) {
      legacyOutstandingReceivable += rem;
      activeBonDebtorIds.add(key);
    }
  }
  if (legacyCreditByMember.size > 0) {
    legacyOutstandingReceivable = Math.max(0, legacyOutstandingReceivable - unlinkedRepaid);
  }
  const totalOutstandingReceivable =
    flexBonSummary.totalRemainingAsOf + legacyOutstandingReceivable;
  const activeDebtorsCount = activeBonDebtorIds.size;
  const storeCreditSummary = {
    totalOutstandingReceivable,
    activeDebtorsCount,
    totalCreditSales,
    totalRepaid,
  };

  // C5. Unpaid supplier debt & failed debit receivable as-of endDate (Mesin 3 DANA_TALANGAN + fallback arsip)
  const unpaidSupplierDebt = currentMonthSummary
    ? currentMonthSummary.closing_supplier_debt
    : Math.max(0, toIntRupiah(unpaidSupplierRow?.unpaid_debt, 0));

  if (currentMonthSummary) {
    loanReceivableSummary.totalLoanReceivable = currentMonthSummary.closing_loan_receivable;
    memberSavingsSummary.totalMemberSavings = currentMonthSummary.closing_member_savings;
    storeCreditSummary.totalOutstandingReceivable = currentMonthSummary.closing_bon_receivable;
  }

  const fdMemberById = new Map<string, string>();
  for (const fd of failedDebitsRes.results ?? []) {
    if (fd.id && fd.member_id) {
      fdMemberById.set(fd.id, fd.member_id);
    }
  }

  const fdIdsWithTx = new Set<string>();
  let fdDisbTotal = 0;
  let fdPaidTotal = 0;
  for (const tx of failedDebitTxRes.results ?? []) {
    fdIdsWithTx.add(tx.failed_debit_id);
    const txMemberId = fdMemberById.get(tx.failed_debit_id);
    if (
      flexTalanganSummary.legacyIds.has(tx.failed_debit_id) ||
      (txMemberId && flexTalanganSummary.memberIds.has(txMemberId))
    ) {
      continue;
    }
    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    const txType = String(tx.tx_type || '').toLowerCase();
    if (txType === 'disbursement' || txType === 'topup') fdDisbTotal += amt;
    else if (txType === 'payment') fdPaidTotal += amt;
  }
  let fdFallbackNet = 0;
  for (const fd of failedDebitsRes.results ?? []) {
    if (fdIdsWithTx.has(fd.id)) continue;
    if (
      flexTalanganSummary.legacyIds.has(fd.id) ||
      (fd.member_id && flexTalanganSummary.memberIds.has(fd.member_id))
    ) {
      continue;
    }
    fdFallbackNet += Math.max(
      0,
      toIntRupiah(fd.total_principal, 0) - toIntRupiah(fd.total_paid, 0)
    );
  }
  const legacyFailedDebitReceivable = Math.max(0, fdDisbTotal - fdPaidTotal + fdFallbackNet);
  const totalFailedDebitReceivable =
    flexTalanganSummary.totalRemainingAsOf + legacyFailedDebitReceivable;

  const flexibleCreditSummary = {
    bonTokoReceivable: flexBonSummary.totalRemainingAsOf,
    danaTalanganReceivable: flexTalanganSummary.totalRemainingAsOf,
    bayarSendiriReceivable: flexBayarSendiriSummary.totalRemainingAsOf,
    sisaKliringReceivable: flexSisaKliringSummary.totalRemainingAsOf,
    totalFlexibleReceivable:
      flexBonSummary.totalRemainingAsOf +
      flexTalanganSummary.totalRemainingAsOf +
      flexBayarSendiriSummary.totalRemainingAsOf +
      flexSisaKliringSummary.totalRemainingAsOf,
  };

  // C6. 2-Sided Balance Sheet (Aktiva = Passiva)
  const totalCurrentAssets =
    closingBalance +
    loanReceivableSummary.totalLoanReceivable +
    storeCreditSummary.totalOutstandingReceivable +
    totalFailedDebitReceivable +
    inventoryAssetSummary.totalInventoryAssetValue;
  const totalLiabilities = memberSavingsSummary.totalMemberSavings + unpaidSupplierDebt;
  const initialCapitalAndReserves = totalCurrentAssets - totalLiabilities - estimatedShu;
  const totalEquity = initialCapitalAndReserves + estimatedShu;
  const totalPassiva = totalLiabilities + totalEquity;

  const balanceSheet = {
    netCashBalance: closingBalance,
    totalLoanReceivable: loanReceivableSummary.totalLoanReceivable,
    totalStoreCreditReceivable: storeCreditSummary.totalOutstandingReceivable,
    totalFailedDebitReceivable,
    totalInventoryAssetValue: inventoryAssetSummary.totalInventoryAssetValue,
    totalCurrentAssets,
    totalAssets: totalCurrentAssets,
    totalMemberSavings: memberSavingsSummary.totalMemberSavings,
    unpaidSupplierDebt,
    totalLiabilities,
    currentPeriodNetShu: estimatedShu,
    initialCapitalAndReserves,
    totalEquity,
    totalPassiva,
    isBalanced: totalCurrentAssets === totalPassiva,
    netAssetVsSavingsDiff: totalCurrentAssets - memberSavingsSummary.totalMemberSavings,
  };

  const usedFiscalSummary = Boolean(isFullMonthFilter || prevSummaryRow || month1Summary);
  const balanceSource: 'FISCAL_MONTHLY_SUMMARY' | 'LIVE_SCAN' = usedFiscalSummary
    ? 'FISCAL_MONTHLY_SUMMARY'
    : 'LIVE_SCAN';

  let openingBalanceSourceLabel: string | null = null;
  if (monthStartMatch && prevYear !== null && prevMonth !== null) {
    if (hasPriorArchive || prevSummaryRow) {
      openingBalanceSourceLabel = `Saldo Akhir Bulan ${INDONESIAN_MONTHS[prevMonth - 1]} ${prevYear}`;
    } else if (sm === 1 && sy !== null) {
      openingBalanceSourceLabel = `Saldo Awal Tahun Fiskal ${sy}`;
    }
  }

  const monthlySummaries = Array.from(summariesByMonth.values()).sort(
    (a, b) => a.period_month - b.period_month
  );

  return jsonResponse(
    {
      startDate,
      endDate,
      unit,
      openingBalance,
      prePeriodOpeningBalance,
      openingBalanceSource,
      openingBalanceArchive,
      balanceSource,
      openingBalanceSourceLabel,
      recalculatedFromMonth,
      monthlySummaries,
      totalCashIn: inflowTotal,
      totalCashOut: outflowTotal,
      inflowTotal,
      outflowTotal,
      netCashflow,
      closingBalance,
      cashFlow: {
        openingBalance,
        prePeriodOpeningBalance,
        openingBalanceSource,
        openingBalanceArchive,
        balanceSource,
        openingBalanceSourceLabel,
        recalculatedFromMonth,
        inflowTotal,
        outflowTotal,
        netCashflow,
        closingBalance,
        transactions: finalTransactions,
      },
      shu: {
        grossSales,
        cogs,
        grossProfit,
        goodsFinancingMargin,
        opnameShrinkageLoss,
        opnameSurplusGain,
        opnameNetImpact,
        opex,
        estimatedShu,
        marginPercentage,
        marginPerKategori,
        shuReferenceRows,
      },
      loanReceivableSummary,
      memberSavingsSummary,
      inventoryAssetSummary,
      storeCreditSummary,
      flexibleCreditSummary,
      unpaidSupplierDebt,
      totalFailedDebitReceivable,
      balanceSheet,
      closedFiscalYear: closedFiscalRow ?? null,
    },
    200
  );
};
