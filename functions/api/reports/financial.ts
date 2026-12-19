import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  analyzeFlexibleCreditsForPeriod,
  collectLoanMarginRealizationsForRange,
  computeMemberSavingsAsOf,
  computeShuAccruedPayableAsOf,
  computeSingleLoanRemainingAsOf,
  consolidateTopupRows,
  deduplicateClearanceRows,
  ensureFiscalSummariesFresh,
  extractTopupRelationsFromLoans,
  extractValidYmd,
  getMonthDateBounds,
  indexEngine1Loans,
  isOpeningCashFlowCategory,
  isPosCashSaleCategory,
  isValidYmd,
  type CashFlowItemLike,
  type FiscalLoanQueryRow,
  type FiscalMemberDepositQueryRow,
  type FiscalMonthlySummaryRow,
  type FiscalRepaymentQueryRow,
  type FiscalYearClosingShuQueryRow,
  type FlexibleCreditSummaryQueryRow,
  type TitipanShuCashFlowQueryRow,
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
  const action = (url.searchParams.get('action') || '').trim().toLowerCase();
  const db = env.DB;

  // ── Mode Super-Ringan: Validasi Stempel Periode (≤13 rows_read) ──
  if (action === 'stamps') {
    const rawYearParam = url.searchParams.get('year');
    const parsedYear =
      rawYearParam !== null && rawYearParam.trim() !== ''
        ? Number(rawYearParam)
        : Number(getTodayJakartaIso().slice(0, 4));
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return jsonResponse({ error: 'Format year (2000..2100) tidak valid.' }, 400);
    }

    const [monthsRes, closingRow] = await Promise.all([
      db
        .prepare(
          `SELECT fiscal_year, period_month, needs_recalc, updated_at
           FROM fiscal_monthly_summaries
           WHERE fiscal_year = ?
           ORDER BY period_month ASC`
        )
        .bind(parsedYear)
        .all<{
          fiscal_year: number;
          period_month: number;
          needs_recalc: number;
          updated_at: string;
        }>(),
      db
        .prepare(
          `SELECT fiscal_year, status, closing_date, executed_at
           FROM fiscal_year_closings
           WHERE fiscal_year = ?
           LIMIT 1`
        )
        .bind(parsedYear)
        .first<{
          fiscal_year: number;
          status: string;
          closing_date: string;
          executed_at?: string | null;
        }>(),
    ]);

    const months = (monthsRes.results ?? []).map((row) => ({
      fiscal_year: Number(row.fiscal_year),
      period_month: Number(row.period_month),
      needs_recalc: Number(row.needs_recalc) !== 0 ? 1 : 0,
      updated_at: String(row.updated_at ?? ''),
    }));

    const yearClosing = closingRow
      ? {
          fiscal_year: Number(closingRow.fiscal_year),
          status: String(closingRow.status ?? 'CLOSED'),
          closing_date: String(closingRow.closing_date ?? ''),
          executed_at: closingRow.executed_at ?? null,
          updated_at: String(closingRow.executed_at ?? closingRow.closing_date ?? ''),
        }
      : null;

    return jsonResponse(
      {
        year: parsedYear,
        months,
        yearClosing,
      },
      200
    );
  }

  const today = getTodayJakartaIso();
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const rawYear = url.searchParams.get('year');
  const rawMonth = url.searchParams.get('month');
  const unit = (url.searchParams.get('unit') || 'all').trim() || 'all';
  const skipInventory =
    url.searchParams.get('skip_inventory') === '1' ||
    url.searchParams.get('skip_inventory') === 'true';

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

  // 2. Pastikan ringkasan bulanan fiskal segar (0 scan transaksi bila bersih; sharedDatasets menghilangkan double-read)
  const { summariesByMonth, recalculatedFromMonth, sharedDatasets } =
    await ensureFiscalSummariesFresh(db, fiscalYear, targetEndMonth);

  const canReuseSharedRange = Boolean(
    sharedDatasets &&
      sharedDatasets.rangeStart <= startDate &&
      sharedDatasets.rangeEnd >= endDate
  );
  const canReuseSharedAll = Boolean(sharedDatasets);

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
  const opnameStartIso = `${startDate}T00:00:00.000Z`;
  const opnameEndIso = `${endDate}T23:59:59.999Z`;

  // Pre-filter sharedDatasets in memory if Scenario B already fetched them
  const sharedPeriodCf =
    canReuseSharedRange && sharedDatasets
      ? sharedDatasets.rangeCfRows.filter((r) => {
          const eff = extractValidYmd(r.eff_date) || extractValidYmd(r.created_at);
          return Boolean(eff && eff >= startDate && eff <= endDate);
        })
      : null;
  const sharedPeriodSales =
    canReuseSharedRange && sharedDatasets
      ? sharedDatasets.rangeSalesRows.filter((s) => {
          const eff = extractValidYmd(s.eff_date) || extractValidYmd(s.created_at);
          return Boolean(eff && eff >= startDate && eff <= endDate);
        })
      : null;
  const sharedPeriodSaleIdSet = sharedPeriodSales
    ? new Set(sharedPeriodSales.map((s) => s.id))
    : null;
  const sharedPeriodSaleItems =
    sharedPeriodSaleIdSet && sharedDatasets
      ? sharedDatasets.rangeSaleItemsRows.filter((si) => sharedPeriodSaleIdSet.has(si.sale_id))
      : null;
  const sharedPeriodOpname =
    canReuseSharedRange && sharedDatasets
      ? sharedDatasets.rangeOpnameRows.filter((adj) => {
          const d = extractValidYmd(adj.created_at);
          return Boolean(d && d >= startDate && d <= endDate);
        })
      : null;

  const [
    priorCfRes,
    priorSalesRes,
    periodCfRes,
    periodSalesRes,
    allLoansRes,
    periodSaleItemsRes,
    opnameAdjRes,
    allMemberDepositsRes,
    allActiveProductsRes,
    unpaidSupplierRow,
    flexibleCreditsRes,
    closedFiscalRow,
    allClosedYearClosingsRes,
    titipanShuPayoutsRes,
  ] = await Promise.all([
    skipPrePeriodScan
      ? Promise.resolve({
          results: [] as Array<{
            id: string;
            direction: string;
            amount: number;
            category: string;
            reference_id: string | null;
            description: string | null;
            created_at: string;
          }>,
        })
      : db
          .prepare(
            `SELECT id, direction, amount, category, reference_id, description, created_at
             FROM cash_flow
             WHERE transaction_date < ?`
          )
          .bind(startDate)
          .all<{
            id: string;
            direction: string;
            amount: number;
            category: string;
            reference_id: string | null;
            description: string | null;
            created_at: string;
          }>(),
    skipPrePeriodScan
      ? Promise.resolve({ results: [] as Array<{ id: string; paid_cash: number }> })
      : db
          .prepare(
            `SELECT id, paid_cash
             FROM sales
             WHERE sale_status = 'completed'
               AND paid_cash > 0
               AND transaction_date < ?`
          )
          .bind(startDate)
          .all<{ id: string; paid_cash: number }>(),
    sharedPeriodCf !== null
      ? Promise.resolve({ results: sharedPeriodCf })
      : db
          .prepare(
            `SELECT
               id, direction, amount, category, reference_id, description,
               transaction_date AS eff_date,
               created_at
             FROM cash_flow
             WHERE transaction_date >= ? AND transaction_date <= ?
             ORDER BY transaction_date ASC, created_at ASC, id ASC`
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
    sharedPeriodSales !== null
      ? Promise.resolve({ results: sharedPeriodSales })
      : db
          .prepare(
            `SELECT
               s.id, s.sale_number, s.member_id, s.subtotal, s.discount, s.total_amount,
               s.paid_cash, s.paid_deposit, s.paid_credit, s.payment_scheme,
               s.transaction_date AS eff_date,
               s.created_at,
               a.nrp AS member_nrp,
               a.nama AS member_nama
             FROM sales s
             LEFT JOIN anggota a ON a.id = s.member_id
             WHERE s.sale_status = 'completed'
               AND s.transaction_date >= ? AND s.transaction_date <= ?
             ORDER BY s.transaction_date ASC, s.created_at ASC, s.id ASC`
          )
          .bind(startDate, endDate)
          .all<{
            id: string;
            sale_number: string | null;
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
    canReuseSharedAll && sharedDatasets
      ? Promise.resolve({ results: sharedDatasets.allLoans })
      : db
          .prepare(
            `SELECT l.id, l.loan_number, l.member_id, l.refinanced_loan_id, l.topup_settlement_amount,
                    l.amount, l.principal_amount, l.cost_price, l.markup_amount, l.sisa_pinjaman, l.status,
                    l.transaction_date, l.disbursed_at, l.start_date, l.approved_at, l.created_at, l.notes,
                    l.item_description, l.remaining_principal, l.paid_principal, l.closed_at, l.closed_reason,
                    l.payment_history_json, l.monthly_summary_json, l.yearly_summary_json,
                    a.nrp AS member_nrp, a.nama AS member_nama
             FROM loans l
             LEFT JOIN anggota a ON a.id = l.member_id`
          )
          .all<FiscalLoanQueryRow>(),
    sharedPeriodSaleItems !== null
      ? Promise.resolve({ results: sharedPeriodSaleItems })
      : db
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
             FROM sales s
             JOIN sale_items si ON si.sale_id = s.id
             LEFT JOIN products p ON p.id = si.product_id
             LEFT JOIN product_categories pc ON pc.id = p.category_id
             WHERE s.sale_status = 'completed'
               AND s.transaction_date >= ? AND s.transaction_date <= ?`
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
    sharedPeriodOpname !== null
      ? Promise.resolve({ results: sharedPeriodOpname })
      : db
          .prepare(
            `SELECT
               soa.id, soa.product_id, soa.reference_no, soa.qty_in, soa.qty_out,
               soa.unit_cost, soa.total_value, soa.notes, soa.created_at,
               p.name AS product_name
             FROM stock_opname_adjustments soa
             LEFT JOIN products p ON p.id = soa.product_id
             WHERE soa.created_at >= ? AND soa.created_at <= ?`
          )
          .bind(opnameStartIso, opnameEndIso)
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
    currentMonthSummary
      ? Promise.resolve({ results: [] as FiscalMemberDepositQueryRow[] })
      : canReuseSharedAll && sharedDatasets
        ? Promise.resolve({ results: sharedDatasets.allMemberDeposits })
        : db
            .prepare(
              `SELECT id, deposit_type_code, status, balance, monthly_summary_json, yearly_summary_json, created_at
               FROM member_deposits`
            )
            .all<FiscalMemberDepositQueryRow>(),
    skipInventory
      ? Promise.resolve({
          results: [] as Array<{ id: string; stock: number; buy_price: number; is_active: number }>,
        })
      : db
          .prepare('SELECT id, stock, buy_price, is_active FROM products WHERE is_active = 1 AND stock > 0')
          .all<{ id: string; stock: number; buy_price: number; is_active: number }>(),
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
    canReuseSharedAll && sharedDatasets
      ? Promise.resolve({ results: sharedDatasets.allFlexibleCredits })
      : db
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
    currentMonthSummary
      ? Promise.resolve({ results: [] as FiscalYearClosingShuQueryRow[] })
      : canReuseSharedAll && sharedDatasets
        ? Promise.resolve({ results: sharedDatasets.closedYearClosings })
        : db
            .prepare(
              `SELECT id, fiscal_year, closing_date, shu_accrued_payable, status
               FROM fiscal_year_closings
               WHERE UPPER(COALESCE(status, 'CLOSED')) = 'CLOSED'`
            )
            .all<FiscalYearClosingShuQueryRow>(),
    currentMonthSummary
      ? Promise.resolve({ results: [] as TitipanShuCashFlowQueryRow[] })
      : canReuseSharedAll && sharedDatasets
        ? Promise.resolve({ results: sharedDatasets.titipanShuCashFlows })
        : db
            .prepare(
              `SELECT id, direction, amount, category,
                      transaction_date AS eff_date,
                      created_at
               FROM cash_flow
               WHERE direction = 'out'
                 AND category = 'PEMBAYARAN_TITIPAN_SHU'
                 AND transaction_date <= ?`
            )
            .bind(endDate)
            .all<TitipanShuCashFlowQueryRow>(),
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
    const catUpper = cat.trim().toUpperCase().replace(/[\s-]+/g, '_');
    const desc =
      rawDesc !== ''
        ? rawDesc
        : catUpper === 'SALDO_AWAL_SIMPANAN'
          ? 'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)'
          : catUpper === 'MODAL_KASIR_AWAL'
            ? 'Penyerahan Modal Kas Kecil Awal Shift Kasir'
            : catUpper === 'KLIRING_ANGGOTA_KELUAR'
              ? 'Kliring Anggota Keluar'
              : catUpper === 'PELUNASAN_DEFISIT_KLIRING'
                ? 'Pelunasan Defisit Kliring Anggota Keluar'
                : catUpper === 'PEMBAYARAN_ANGSURAN_SISA_KLIRING' || catUpper === 'PELUNASAN_SISA_KLIRING'
                  ? 'Pembayaran Angsuran Sisa Kliring'
                  : catUpper === 'PEMBAYARAN_TITIPAN_SHU'
                    ? 'Pembayaran Titipan SHU Belum Diambil'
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

  const allLoans = allLoansRes.results ?? [];
  const { byId: engine1ById, engine1LoanIds } = indexEngine1Loans(allLoans);

  rawPeriodItems.sort(compareChronological);
  const topupRelations = extractTopupRelationsFromLoans(
    allLoans.map((l) => ({
      id: l.id,
      loan_number: l.loan_number ?? null,
      refinanced_loan_id: l.refinanced_loan_id ?? null,
      topup_settlement_amount: l.topup_settlement_amount ?? null,
      transaction_date: l.transaction_date,
      disbursed_at: l.disbursed_at,
      approved_at: l.approved_at ?? null,
      created_at: l.created_at,
      notes: l.notes ?? null,
    }))
  );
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

  // Realisasi margin pembiayaan barang (100% Engine 1 JSON — 0 legacy loan_repayments scan)
  const cleanedRepaymentsByLoan = new Map<string, FiscalRepaymentQueryRow[]>();
  const cleanedAllRepayments: FiscalRepaymentQueryRow[] = [];

  const loanMarginResult = collectLoanMarginRealizationsForRange({
    loans: allLoans,
    engine1ById,
    engine1LoanIds,
    cleanedAllRepayments,
    startDate,
    endDate,
  });

  const goodsFinancingMargin = loanMarginResult.totalLoanMargin;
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

  for (const item of loanMarginResult.items) {
    const groupKey = item.loanId || item.loanNumber || item.receiptNumber;
    const periodNumber =
      item.periodNumber !== null && item.periodNumber !== undefined
        ? item.periodNumber
        : extractReceiptPeriodNumber(item.receiptNumber);

    const lineItem = {
      productName: item.loanItemDescription
        ? `${item.receiptNumber} — ${item.loanItemDescription}`
        : item.receiptNumber,
      categoryName: item.marginPortion > 0 ? 'Pembiayaan Barang' : 'Pinjaman Reguler (0% Jasa)',
      qty: 1,
      sellPrice: item.marginPortion,
      buyPrice: 0,
      subtotalOmzet: item.marginPortion,
      subtotalHpp: 0,
      subtotalProfit: item.marginPortion,
      receiptNumber: item.receiptNumber,
      periodNumber,
      paymentDate: formatDisplayDateId(item.effectiveDate),
      rawPaymentDate: item.effectiveDate,
      paidAmt: item.paidAmount,
      principalPortion: item.principalPortion,
      realizedMargin: item.marginPortion,
    };

    const existing = groupedLoanMap.get(groupKey);
    if (existing) {
      existing.totalRealizedMargin += item.marginPortion;
      existing.totalPaidInPeriod += item.paidAmount;
      existing.totalPrincipalInPeriod += item.principalPortion;
      existing.installmentCount += 1;
      if (!existing.latestRawDate || item.effectiveDate > existing.latestRawDate) {
        existing.latestRawDate = item.effectiveDate;
      }
      existing.items.push(lineItem);
    } else {
      groupedLoanMap.set(groupKey, {
        loanNumber: item.loanNumber,
        loanStatus: item.loanStatus,
        memberName: item.memberName,
        memberNrp: item.memberNrp,
        totalRealizedMargin: item.marginPortion,
        totalPaidInPeriod: item.paidAmount,
        totalPrincipalInPeriod: item.principalPortion,
        installmentCount: 1,
        latestRawDate: item.effectiveDate,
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

  for (const loan of allLoans) {
    const info = engine1ById.get(loan.id);
    if (!info) continue;
    const remainingAtEnd = computeSingleLoanRemainingAsOf(
      info,
      cleanedRepaymentsByLoan.get(loan.id) ?? [],
      endDate
    );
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

  // C2. Member savings liability as-of endDate (100% Engine 2 monthly_summary_json atau currentMonthSummary)
  const endYear = Number(endDate.slice(0, 4));
  const endMonth = Number(endDate.slice(5, 7));
  const memberSavingsSummary = currentMonthSummary
    ? {
        totalMemberSavings: currentMonthSummary.closing_member_savings,
        totalDepositsIn: currentMonthSummary.closing_member_savings,
        totalWithdrawalsOut: 0,
      }
    : computeMemberSavingsAsOf({
        memberDeposits: allMemberDepositsRes.results ?? [],
        depositTransactions: [],
        targetYear: endYear,
        targetMonth: endMonth,
        endDate,
      });

  // C3. Inventory asset summary (lewati jika ?skip_inventory=1; frontend suntikkan dari IndexedDB 'products')
  let totalInventoryAssetValue = 0;
  let activeSkuCount = 0;
  let totalStockUnits = 0;
  if (!skipInventory) {
    for (const p of allActiveProductsRes.results ?? []) {
      const stock = Math.max(0, toIntRupiah(p.stock, 0));
      if (stock <= 0) continue;
      activeSkuCount += 1;
      totalStockUnits += stock;
      totalInventoryAssetValue += stock * Math.max(0, toIntRupiah(p.buy_price, 0));
    }
  }
  const inventoryAssetSummary = {
    totalInventoryAssetValue,
    activeSkuCount,
    totalStockUnits,
  };

  // C4. Store credit summary as-of endDate (100% Mesin 3 BON_TOKO — 0 legacy scan)
  const totalCreditSales = flexBonSummary.totalAddedAsOf;
  const totalRepaid = flexBonSummary.totalPaidAsOf;
  const totalOutstandingReceivable = flexBonSummary.totalRemainingAsOf;
  const activeDebtorsCount = flexBonSummary.debtorMemberIds.size;
  const storeCreditSummary = {
    totalOutstandingReceivable,
    activeDebtorsCount,
    totalCreditSales,
    totalRepaid,
  };

  // C5. Unpaid supplier debt, Titipan SHU Belum Diambil, & failed debit receivable as-of endDate
  const unpaidSupplierDebt = currentMonthSummary
    ? currentMonthSummary.closing_supplier_debt
    : Math.max(0, toIntRupiah(unpaidSupplierRow?.unpaid_debt, 0));

  const shuAccruedPayable = currentMonthSummary
    ? Math.max(0, toIntRupiah(currentMonthSummary.closing_shu_accrued_payable, 0))
    : computeShuAccruedPayableAsOf({
        closedYearClosings: allClosedYearClosingsRes.results ?? [],
        titipanShuCashFlows: titipanShuPayoutsRes.results ?? [],
        endDate,
      });

  if (currentMonthSummary) {
    loanReceivableSummary.totalLoanReceivable = currentMonthSummary.closing_loan_receivable;
    memberSavingsSummary.totalMemberSavings = currentMonthSummary.closing_member_savings;
    storeCreditSummary.totalOutstandingReceivable = currentMonthSummary.closing_bon_receivable;
  }

  const totalFailedDebitReceivable = flexTalanganSummary.totalRemainingAsOf;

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
  // Pos SHU Tahun Berjalan pada Neraca (per endDate) selalu menggunakan akumulasi YTD
  // dari 1 Januari tahun fiskal endDate s/d endDate, bukan hanya rentang filter parsial.
  const endMonthSummaryForYtd = summariesByMonth.get(targetEndMonth) ?? null;
  const isEndAtMonthCutoff = endDate === getEffectivePeriodDateIso(fiscalYear, targetEndMonth);
  const ytdShuAsOfEndDate = currentMonthSummary
    ? currentMonthSummary.ytd_net_shu
    : isEndAtMonthCutoff && endMonthSummaryForYtd
      ? endMonthSummaryForYtd.ytd_net_shu
      : startDate === `${fiscalYear}-01-01`
        ? estimatedShu
        : endMonthSummaryForYtd
          ? endMonthSummaryForYtd.ytd_net_shu
          : estimatedShu;

  const totalCurrentAssets =
    closingBalance +
    loanReceivableSummary.totalLoanReceivable +
    storeCreditSummary.totalOutstandingReceivable +
    totalFailedDebitReceivable +
    inventoryAssetSummary.totalInventoryAssetValue;
  const totalLiabilities =
    memberSavingsSummary.totalMemberSavings + unpaidSupplierDebt + shuAccruedPayable;
  const initialCapitalAndReserves = totalCurrentAssets - totalLiabilities - ytdShuAsOfEndDate;
  const totalEquity = initialCapitalAndReserves + ytdShuAsOfEndDate;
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
    shuAccruedPayable,
    totalLiabilities,
    currentPeriodNetShu: ytdShuAsOfEndDate,
    ytdShuAsOfEndDate,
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
      inventorySkipped: skipInventory,
      storeCreditSummary,
      flexibleCreditSummary,
      unpaidSupplierDebt,
      shuAccruedPayable,
      totalFailedDebitReceivable,
      ytdShuAsOfEndDate,
      balanceSheet,
      closedFiscalYear: closedFiscalRow ?? null,
    },
    200
  );
};
