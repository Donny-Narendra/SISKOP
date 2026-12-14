import { requireAdmin } from '../lib/audit';
import { jsonResponse } from '../lib/auth';
import { getTodayJakartaIso, toIntRupiah } from '../lib/d1Helpers';
import type { AppPagesFunction } from '../lib/types';

const SHORT_MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Ags',
  'Sep',
  'Okt',
  'Nov',
  'Des',
] as const;

const ACTIVE_LOAN_STATUS_LIST = ['active', 'approved', 'berjalan', 'disbursed'] as const;

function normalizeDepositTypeCode(codeOrName?: string | null): string {
  const raw = String(codeOrName || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw === 'SP' || raw === 'POKOK') return 'POKOK';
  if (raw === 'SW' || raw === 'WAJIB') return 'WAJIB';
  if (raw === 'SB' || raw === 'BELANJA') return 'BELANJA';
  if (
    raw === 'SL' ||
    raw === 'SHR' ||
    raw === 'HARI_RAYA' ||
    raw === 'THR' ||
    raw === 'LEBARAN'
  ) {
    return 'LEBARAN';
  }
  if (raw.includes('POKOK')) return 'POKOK';
  if (raw.includes('WAJIB')) return 'WAJIB';
  if (raw.includes('BELANJA')) return 'BELANJA';
  if (raw.includes('LEBARAN') || raw.includes('HARI RAYA')) return 'LEBARAN';
  return raw;
}

function isWajibDepositType(dt: { code?: string | null; name?: string | null }): boolean {
  const code = String(dt.code || '').trim().toUpperCase();
  const name = String(dt.name || '').trim().toLowerCase();
  return code === 'WAJIB' || code === 'SW' || name.includes('wajib');
}

function isSaldoAwalCategory(category?: string | null): boolean {
  const normalized = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[-\s]+/g, '_');
  return normalized.startsWith('SALDO_AWAL');
}

function extractYmd(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function clampYmdToToday(rawDate: string | null | undefined, todayYmd: string): string | null {
  const ymd = extractYmd(rawDate);
  if (!ymd) return null;
  return ymd > todayYmd ? todayYmd : ymd;
}

async function handleBackupAction(context: Parameters<AppPagesFunction>[0]): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const db = context.env.DB;
  const [
    anggotaRes,
    usersRes,
    depositTypesRes,
    memberDepositsRes,
    depositTxRes,
    loanTypesRes,
    loansRes,
    loanSchedulesRes,
    loanRepaymentsRes,
    productCategoriesRes,
    productsRes,
    salesRes,
    saleItemsRes,
    cashFlowRes,
    storeCreditPaymentsRes,
    failedDebitsRes,
    failedDebitTxRes,
    monthlyClosingsRes,
    fiscalYearClosingsRes,
    flexibleCreditsRes,
  ] = await Promise.all([
    db.prepare('SELECT * FROM anggota').all(),
    db
      .prepare(
        `SELECT id, email, full_name, role, is_active, can_access_pos, can_access_opname,
                opname_only_login, deactivated_at, deactivation_reason, last_login_at,
                created_at, updated_at
         FROM users`
      )
      .all(),
    db.prepare('SELECT * FROM deposit_types').all(),
    db.prepare('SELECT * FROM member_deposits').all(),
    db.prepare('SELECT * FROM deposit_transactions').all(),
    db.prepare('SELECT * FROM loan_types').all(),
    db.prepare('SELECT * FROM loans').all(),
    db.prepare('SELECT * FROM loan_schedules').all(),
    db.prepare('SELECT * FROM loan_repayments').all(),
    db.prepare('SELECT * FROM product_categories').all(),
    db.prepare('SELECT * FROM products').all(),
    db.prepare('SELECT * FROM sales').all(),
    db.prepare('SELECT * FROM sale_items').all(),
    db.prepare('SELECT * FROM cash_flow').all(),
    db.prepare('SELECT * FROM store_credit_payments').all(),
    db.prepare('SELECT * FROM failed_debits').all(),
    db.prepare('SELECT * FROM failed_debit_transactions').all(),
    db.prepare('SELECT * FROM monthly_closings').all(),
    db.prepare('SELECT * FROM fiscal_year_closings').all(),
    db.prepare('SELECT * FROM flexible_credits').all(),
  ]);

  const backupData = {
    anggota: anggotaRes.results ?? [],
    users: usersRes.results ?? [],
    deposit_types: depositTypesRes.results ?? [],
    member_deposits: memberDepositsRes.results ?? [],
    deposit_transactions: depositTxRes.results ?? [],
    loan_types: loanTypesRes.results ?? [],
    loans: loansRes.results ?? [],
    loan_schedules: loanSchedulesRes.results ?? [],
    loan_repayments: loanRepaymentsRes.results ?? [],
    product_categories: productCategoriesRes.results ?? [],
    products: productsRes.results ?? [],
    sales: salesRes.results ?? [],
    sale_items: saleItemsRes.results ?? [],
    cash_flow: cashFlowRes.results ?? [],
    store_credit_payments: storeCreditPaymentsRes.results ?? [],
    failed_debits: failedDebitsRes.results ?? [],
    failed_debit_transactions: failedDebitTxRes.results ?? [],
    monthly_closings: monthlyClosingsRes.results ?? [],
    fiscal_year_closings: fiscalYearClosingsRes.results ?? [],
    flexible_credits: flexibleCreditsRes.results ?? [],
  };

  return jsonResponse(
    {
      timestamp: new Date().toISOString(),
      version: '2.0-d1',
      data: backupData,
    },
    200
  );
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const action = (url.searchParams.get('action') || '').trim().toLowerCase();
  if (action === 'backup') {
    return handleBackupAction(context);
  }

  const today = getTodayJakartaIso();
  const defaultYear = Number(today.slice(0, 4));
  const defaultMonth = Number(today.slice(5, 7));

  const rawYear = url.searchParams.get('year');
  const rawMonth = url.searchParams.get('month');

  const year = rawYear !== null && rawYear.trim() !== '' ? Math.trunc(Number(rawYear)) : defaultYear;
  const month =
    rawMonth !== null && rawMonth.trim() !== '' ? Math.trunc(Number(rawMonth)) : defaultMonth;

  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return jsonResponse({ error: 'Parameter month tidak valid (wajib 1-12).' }, 400);
  }

  const db = env.DB;
  const mm = String(month).padStart(2, '0');
  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStart = `${year}-${mm}-01`;
  const monthEnd = `${year}-${mm}-${String(lastDayOfMonth).padStart(2, '0')}`;
  const yearStr = String(year);

  const [
    activeMembersRow,
    todaySalesRow,
    activeLoansCountRow,
    criticalStockRow,
    parkedNotesRow,
    memberDepositsRes,
    depositTxAggRes,
    activeLoansAggRes,
    flexibleCreditsAggRes,
    storeCreditSalesRow,
    storeCreditPaidRow,
    failedDebitsActiveRow,
    cashVaultRow,
    yearlyCashFlowRes,
    yearlySalesRes,
    pendingLoansRes,
    depositTypesRes,
    wajibPaidMembersRes,
    loanSchedulesMonthRes,
    paidOffLoansRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM anggota
         WHERE LOWER(COALESCE(status, '')) = 'aktif'
           AND UPPER(COALESCE(membership_status, 'ACTIVE')) = 'ACTIVE'`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) AS total_today
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND (transaction_date = ? OR substr(created_at, 1, 10) = ?)`
      )
      .bind(today, today)
      .first<{ total_today: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         WHERE LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
           AND LOWER(COALESCE(a.status, '')) = 'aktif'`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM products
         WHERE is_active = 1 AND stock <= 5`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM parked_notes
         WHERE status = 'parked'
           AND (expires_at IS NULL OR expires_at > datetime('now'))`
      )
      .first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT
           md.id,
           md.balance,
           dt.code AS deposit_code,
           dt.name AS deposit_name
         FROM member_deposits md
         JOIN anggota a ON a.id = md.member_id
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE LOWER(COALESCE(a.status, '')) = 'aktif'`
      )
      .all<{
        id: string;
        balance: number;
        deposit_code: string;
        deposit_name: string;
      }>(),
    db
      .prepare(
        `SELECT
           member_deposit_id,
           COUNT(*) AS tx_count,
           COALESCE(
             SUM(
               CASE
                 WHEN LOWER(COALESCE(transaction_type, 'deposit')) IN ('withdrawal', 'termination')
                 THEN -amount
                 ELSE amount
               END
             ),
             0
           ) AS net_amount
         FROM deposit_transactions
         GROUP BY member_deposit_id`
      )
      .all<{ member_deposit_id: string; tx_count: number; net_amount: number }>(),
    db
      .prepare(
        `SELECT
           l.id,
           l.principal_amount,
           l.amount,
           l.sisa_pinjaman,
           COUNT(ls.id) AS schedule_count,
           COALESCE(SUM(ls.target_amount), 0) AS sum_target,
           COALESCE(SUM(ls.paid_amount), 0) AS sum_paid
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         LEFT JOIN loan_schedules ls ON ls.loan_id = l.id
         WHERE LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
           AND LOWER(COALESCE(a.status, '')) = 'aktif'
         GROUP BY l.id`
      )
      .all<{
        id: string;
        principal_amount: number;
        amount: number;
        sisa_pinjaman: number;
        schedule_count: number;
        sum_target: number;
        sum_paid: number;
      }>(),
    db
      .prepare(
        `SELECT
           credit_type,
           COUNT(*) AS total_rows,
           COALESCE(SUM(CASE WHEN status = 'ACTIVE' THEN remaining_balance ELSE 0 END), 0) AS active_remaining
         FROM flexible_credits
         GROUP BY credit_type`
      )
      .all<{
        credit_type: string;
        total_rows: number;
        active_remaining: number;
      }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(paid_credit), 0) AS total_credit
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0`
      )
      .first<{ total_credit: number }>(),
    db
      .prepare('SELECT COALESCE(SUM(amount), 0) AS total_paid FROM store_credit_payments')
      .first<{ total_paid: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(remaining_balance), 0) AS total_remaining
         FROM failed_debits
         WHERE LOWER(COALESCE(status, 'active')) IN ('active', 'unpaid')`
      )
      .first<{ total_remaining: number }>(),
    db
      .prepare(
        `SELECT COALESCE(
           SUM(CASE WHEN LOWER(direction) = 'in' THEN amount ELSE -amount END),
           0
         ) AS balance
         FROM cash_flow`
      )
      .first<{ balance: number }>(),
    db
      .prepare(
        `SELECT
           direction,
           amount,
           category,
           COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date
         FROM cash_flow
         WHERE substr(COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)), 1, 4) = ?`
      )
      .bind(yearStr)
      .all<{ direction: string; amount: number; category: string; eff_date: string }>(),
    db
      .prepare(
        `SELECT
           total_amount,
           COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND substr(COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)), 1, 4) = ?`
      )
      .bind(yearStr)
      .all<{ total_amount: number; eff_date: string }>(),
    db
      .prepare(
        `SELECT
           l.id,
           l.loan_number,
           l.member_id,
           l.loan_type_id,
           l.amount,
           l.principal_amount,
           l.tenor,
           l.agreed_tenor_months,
           l.monthly_target,
           l.planned_installment_amount,
           l.purpose,
           l.item_description,
           l.status,
           l.transaction_date,
           l.applied_at,
           l.created_at,
           a.nrp AS member_nrp,
           a.nama AS member_nama,
           a.satker AS member_satker,
           lt.code AS loan_type_code,
           lt.name AS loan_type_name
         FROM loans l
         LEFT JOIN anggota a ON a.id = l.member_id
         LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
         WHERE LOWER(l.status) IN ('pending', 'draft')
         ORDER BY l.created_at DESC
         LIMIT 10`
      )
      .all<Record<string, unknown>>(),
    db.prepare('SELECT id, code, name FROM deposit_types').all<{
      id: string;
      code: string;
      name: string;
    }>(),
    db
      .prepare(
        `SELECT DISTINCT md.member_id
         FROM deposit_transactions dt
         JOIN member_deposits md ON md.id = dt.member_deposit_id
         JOIN deposit_types dep ON dep.id = md.deposit_type_id
         JOIN anggota a ON a.id = md.member_id
         WHERE dt.for_month = ?
           AND dt.for_year = ?
           AND LOWER(COALESCE(dt.transaction_type, 'deposit')) = 'deposit'
           AND dt.amount > 0
           AND LOWER(COALESCE(a.status, '')) = 'aktif'
           AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
           AND (UPPER(dep.code) IN ('WAJIB', 'SW') OR LOWER(dep.name) LIKE '%wajib%')`
      )
      .bind(month, year)
      .all<{ member_id: string }>(),
    db
      .prepare(
        `SELECT
           ls.id,
           ls.loan_id,
           ls.target_amount,
           ls.paid_amount,
           ls.status
         FROM loan_schedules ls
         JOIN loans l ON l.id = ls.loan_id
         JOIN anggota a ON a.id = l.member_id
         WHERE LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
           AND LOWER(COALESCE(a.status, '')) = 'aktif'
           AND UPPER(COALESCE(a.membership_status, 'ACTIVE')) = 'ACTIVE'
           AND ls.due_date >= ?
           AND ls.due_date <= ?`
      )
      .bind(monthStart, monthEnd)
      .all<{
        id: string;
        loan_id: string;
        target_amount: number;
        paid_amount: number;
        status: string;
      }>(),
    db
      .prepare(
        `SELECT
           l.id,
           l.updated_at,
           l.disbursed_at,
           l.created_at,
           (
             SELECT MAX(COALESCE(NULLIF(lr.transaction_date, ''), substr(lr.payment_date, 1, 10)))
             FROM loan_repayments lr
             WHERE lr.loan_id = l.id
           ) AS last_repay_date,
           (
             SELECT MAX(ls.due_date)
             FROM loan_schedules ls
             WHERE ls.loan_id = l.id
           ) AS last_sched_date
         FROM loans l
         WHERE LOWER(l.status) IN ('completed', 'paid_off')`
      )
      .all<{
        id: string;
        updated_at: string | null;
        disbursed_at: string | null;
        created_at: string | null;
        last_repay_date: string | null;
        last_sched_date: string | null;
      }>(),
  ]);

  const activeMembersCount = toIntRupiah(activeMembersRow?.cnt, 0);

  // Savings breakdown per deposit type for active members
  const txAggByMdId = new Map<string, { txCount: number; netAmount: number }>();
  for (const row of depositTxAggRes.results ?? []) {
    txAggByMdId.set(row.member_deposit_id, {
      txCount: toIntRupiah(row.tx_count, 0),
      netAmount: toIntRupiah(row.net_amount, 0),
    });
  }

  let netPokok = 0;
  let netWajib = 0;
  let netBelanja = 0;
  let netLebaran = 0;

  for (const md of memberDepositsRes.results ?? []) {
    const code = normalizeDepositTypeCode(md.deposit_code || md.deposit_name);
    const agg = txAggByMdId.get(md.id);
    const balance = agg && agg.txCount > 0 ? agg.netAmount : toIntRupiah(md.balance, 0);

    if (code === 'POKOK') netPokok += balance;
    else if (code === 'WAJIB') netWajib += balance;
    else if (code === 'BELANJA') netBelanja += balance;
    else if (code === 'LEBARAN') netLebaran += balance;
  }

  const safePokok = Math.max(0, netPokok);
  const safeWajib = Math.max(0, netWajib);
  const safeBelanja = Math.max(0, netBelanja);
  const safeLebaran = Math.max(0, netLebaran);
  const savingsBreakdown = {
    totalAll: safePokok + safeWajib + safeBelanja + safeLebaran,
    pokok: safePokok,
    wajib: safeWajib,
    belanja: safeBelanja,
    lebaran: safeLebaran,
  };

  // Total active loan receivable for active members (Mesin 1 + Mesin 3 BAYAR_SENDIRI / SISA_KLIRING)
  let totalActiveLoanReceivable = 0;
  for (const loan of activeLoansAggRes.results ?? []) {
    const principalOrAmount =
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0);
    const schedCount = toIntRupiah(loan.schedule_count, 0);
    if (schedCount > 0) {
      const totalAkad = Math.max(principalOrAmount, toIntRupiah(loan.sum_target, 0));
      const totalPaid = toIntRupiah(loan.sum_paid, 0);
      totalActiveLoanReceivable += Math.max(0, totalAkad - totalPaid);
    } else {
      const sisa = toIntRupiah(loan.sisa_pinjaman, 0);
      totalActiveLoanReceivable += Math.max(0, sisa > 0 ? sisa : principalOrAmount);
    }
  }

  // Mesin 3 Piutang Bergulir (`flexible_credits` sebagai Sumber Kebenaran Tunggal)
  const flexByType = new Map<string, { totalRows: number; activeRemaining: number }>();
  for (const row of flexibleCreditsAggRes.results ?? []) {
    const key = String(row.credit_type || '').trim().toUpperCase();
    if (!key) continue;
    flexByType.set(key, {
      totalRows: toIntRupiah(row.total_rows, 0),
      activeRemaining: Math.max(0, toIntRupiah(row.active_remaining, 0)),
    });
  }

  const flexBon = flexByType.get('BON_TOKO');
  const flexTalangan = flexByType.get('DANA_TALANGAN');
  const flexBayarSendiri = flexByType.get('BAYAR_SENDIRI');
  const flexSisaKliring = flexByType.get('SISA_KLIRING');

  const legacyStoreCreditReceivable = Math.max(
    0,
    toIntRupiah(storeCreditSalesRow?.total_credit, 0) -
      toIntRupiah(storeCreditPaidRow?.total_paid, 0)
  );
  const totalStoreCreditReceivable =
    flexBon && flexBon.totalRows > 0 ? flexBon.activeRemaining : legacyStoreCreditReceivable;

  const totalFailedDebitReceivable =
    flexTalangan && flexTalangan.totalRows > 0
      ? flexTalangan.activeRemaining
      : Math.max(0, toIntRupiah(failedDebitsActiveRow?.total_remaining, 0));

  const bayarSendiriReceivable = flexBayarSendiri?.activeRemaining ?? 0;
  const sisaKliringReceivable = flexSisaKliring?.activeRemaining ?? 0;
  totalActiveLoanReceivable += bayarSendiriReceivable + sisaKliringReceivable;

  const flexibleCreditSummary = {
    bonToko: totalStoreCreditReceivable,
    danaTalangan: totalFailedDebitReceivable,
    bayarSendiri: bayarSendiriReceivable,
    sisaKliring: sisaKliringReceivable,
    totalActive:
      totalStoreCreditReceivable +
      totalFailedDebitReceivable +
      bayarSendiriReceivable +
      sisaKliringReceivable,
  };

  // Cash vault balance
  const cashVaultBalance = toIntRupiah(cashVaultRow?.balance, 0);

  // 12-month mutation chart for `year`
  const monthlyMutationChart = SHORT_MONTH_LABELS.map((label, index) => ({
    month: index + 1,
    label,
    cashIn: 0,
    cashOut: 0,
    net: 0,
    salesTotal: 0,
  }));

  for (const cf of yearlyCashFlowRes.results ?? []) {
    if (isSaldoAwalCategory(cf.category)) continue;
    const mNum = Number(String(cf.eff_date || '').slice(5, 7));
    if (!Number.isInteger(mNum) || mNum < 1 || mNum > 12) continue;
    const amt = Math.max(0, toIntRupiah(cf.amount, 0));
    const bucket = monthlyMutationChart[mNum - 1];
    if (String(cf.direction || '').toLowerCase() === 'out') {
      bucket.cashOut += amt;
    } else {
      bucket.cashIn += amt;
    }
  }

  for (const sale of yearlySalesRes.results ?? []) {
    const mNum = Number(String(sale.eff_date || '').slice(5, 7));
    if (!Number.isInteger(mNum) || mNum < 1 || mNum > 12) continue;
    monthlyMutationChart[mNum - 1].salesTotal += Math.max(0, toIntRupiah(sale.total_amount, 0));
  }

  for (const item of monthlyMutationChart) {
    item.net = item.cashIn - item.cashOut;
  }

  // Recent pending/draft loans
  const recentPendingLoans = (pendingLoansRes.results ?? []).map((row) => ({
    id: String(row.id),
    loan_number: row.loan_number ? String(row.loan_number) : null,
    member_id: String(row.member_id),
    loan_type_id: row.loan_type_id ? String(row.loan_type_id) : null,
    amount: toIntRupiah(row.amount, 0),
    principal_amount: toIntRupiah(row.principal_amount, 0),
    tenor: toIntRupiah(row.tenor, 1),
    agreed_tenor_months: toIntRupiah(row.agreed_tenor_months, 1),
    monthly_target: toIntRupiah(row.monthly_target, 0),
    planned_installment_amount: toIntRupiah(row.planned_installment_amount, 0),
    purpose: row.purpose ? String(row.purpose) : null,
    item_description: row.item_description ? String(row.item_description) : null,
    status: String(row.status || 'pending'),
    transaction_date: row.transaction_date ? String(row.transaction_date) : null,
    applied_at: row.applied_at ? String(row.applied_at) : null,
    created_at: String(row.created_at || ''),
    anggota: row.member_id
      ? {
          id: String(row.member_id),
          nrp: String(row.member_nrp || '-'),
          nama: String(row.member_nama || 'Anggota'),
          satker: row.member_satker ? String(row.member_satker) : null,
        }
      : null,
    loan_types: row.loan_type_id
      ? {
          id: String(row.loan_type_id),
          code: String(row.loan_type_code || ''),
          name: String(row.loan_type_name || ''),
        }
      : null,
  }));

  // Commitment stats for (month, year)
  const hasWajibType = (depositTypesRes.results ?? []).some(isWajibDepositType);
  const depositLunas = hasWajibType ? (wajibPaidMembersRes.results ?? []).length : 0;
  const depositBelumLunas = Math.max(0, activeMembersCount - depositLunas);

  let loanLunas = 0;
  let loanBelumLunas = 0;
  const loanScheduleRows = loanSchedulesMonthRes.results ?? [];
  for (const sched of loanScheduleRows) {
    const statusLower = String(sched.status || '').toLowerCase();
    const target = toIntRupiah(sched.target_amount, 0);
    const paid = toIntRupiah(sched.paid_amount, 0);
    const isPaid =
      statusLower === 'paid' ||
      (target > 0 && (paid >= target || Math.abs(target - paid) <= 5));
    if (isPaid) loanLunas += 1;
    else loanBelumLunas += 1;
  }

  const commitmentStats = {
    deposit: {
      lunas: depositLunas,
      belum_lunas: depositBelumLunas,
    },
    loan: {
      lunas: loanLunas,
      belum_lunas: loanBelumLunas,
      active_loans: toIntRupiah(activeLoansCountRow?.cnt, 0),
    },
  };

  // Paid-off loans count in `year`
  let paidOffLoansCount = 0;
  for (const loan of paidOffLoansRes.results ?? []) {
    const paidOffDate =
      clampYmdToToday(loan.last_repay_date, today) ||
      clampYmdToToday(loan.last_sched_date, today) ||
      clampYmdToToday(loan.updated_at || loan.disbursed_at || loan.created_at, today);
    if (paidOffDate && Number(paidOffDate.slice(0, 4)) === year) {
      paidOffLoansCount += 1;
    }
  }

  // Keep reference to ACTIVE_LOAN_STATUS_LIST in sync
  void ACTIVE_LOAN_STATUS_LIST;

  return jsonResponse(
    {
      generatedAt: new Date().toISOString(),
      year,
      month,
      today,
      activeMembersCount,
      stats: {
        totalPenjualanHariIni: toIntRupiah(todaySalesRow?.total_today, 0),
        totalPinjamanAktif: toIntRupiah(activeLoansCountRow?.cnt, 0),
        stokKritis: toIntRupiah(criticalStockRow?.cnt, 0),
        transaksiTersimpan: toIntRupiah(parkedNotesRow?.cnt, 0),
      },
      savingsBreakdown,
      totalActiveLoanReceivable,
      totalStoreCreditReceivable,
      totalFailedDebitReceivable,
      flexibleCreditSummary,
      cashVaultBalance,
      monthlyMutationChart,
      recentPendingLoans,
      commitmentStats,
      paidOffLoansCount,
    },
    200
  );
};
