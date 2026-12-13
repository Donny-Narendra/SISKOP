import { jsonResponse } from '../../lib/auth';
import { getEffectivePeriodDateIso, getTodayJakartaIso, toIntRupiah } from '../../lib/d1Helpers';
import { computeMemberMonthlyLoanDueFromRows, type LoanD1Row } from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

const THP_SAFETY_THRESHOLD = 1_500_000;

interface CreditSaleRow {
  id: string;
  sale_number: string | null;
  member_id: string | null;
  cashier_id: string | null;
  total_amount: number;
  paid_credit: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  created_at: string;
  member_nomor_referensi: string | null;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
  cashier_name: string | null;
}

interface CreditPaymentRow {
  id: string;
  sale_id: string | null;
  member_id: string | null;
  amount: number;
  payment_date: string | null;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  payment_method: string | null;
  receipt_number: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  sale_number: string | null;
  sale_member_id: string | null;
  member_nomor_referensi: string | null;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
  cashier_name: string | null;
}

interface PlanRow {
  id: string;
  member_id: string;
  latest_sale_id: string | null;
  previous_unpaid_balance: number;
  new_credit_amount: number;
  total_consolidated_debt: number;
  tenor_months: number;
  monthly_installment: number;
  status: 'active' | 'superseded' | 'paid_off';
  created_by: string | null;
  created_at: string;
  updated_at: string;
  member_nomor_referensi: string | null;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
}

interface ScheduleRow {
  id: string;
  plan_id: string;
  member_id: string;
  period_number: number;
  due_year: number;
  due_month: number;
  due_date: string;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string | null;
  target_amount: number;
  paid_amount: number;
  status: 'unpaid' | 'partial' | 'paid';
  paid_at: string | null;
  receipt_number: string | null;
  notes: string | null;
  created_at: string;
}

function extractYmd(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function resolveEffectiveYmd(row: {
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  payment_date?: string | null;
  created_at?: string | null;
}): string {
  const explicitTx = extractYmd(row.transaction_date);
  if (explicitTx) return explicitTx;
  const py = Number(row.period_year);
  const pm = Number(row.period_month);
  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractYmd(row.payment_date) || extractYmd(row.created_at);
}

function extractParentInvoiceFromNotes(notes?: string | null): string | undefined {
  if (!notes) return undefined;
  const match = String(notes).match(/Ref:\s*([A-Za-z0-9_-]+)/i);
  return match?.[1]?.trim() || undefined;
}

function extractPeriodNumber(refNo?: string | null, notes?: string | null): number | undefined {
  if (refNo) {
    const m = String(refNo).match(/-P(\d+)(?:-|$)/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  if (notes) {
    const m = String(notes).match(/Periode(?:\s+Ke-?)?\s*(\d+)/i);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return undefined;
}

async function computeMemberUnpaidSummary(db: D1Database, memberId: string) {
  const activePlan = await db
    .prepare(
      `SELECT *
       FROM store_credit_installment_plans
       WHERE member_id = ? AND status = 'active'
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .bind(memberId)
    .first<Omit<PlanRow, 'member_nomor_referensi' | 'member_nrp' | 'member_nama' | 'member_satker' | 'member_tanggal_lahir'>>();

  if (activePlan) {
    const schedRes = await db
      .prepare(
        `SELECT *
         FROM store_credit_schedules
         WHERE plan_id = ?
         ORDER BY period_number ASC`
      )
      .bind(activePlan.id)
      .all<ScheduleRow>();

    const schedules = (schedRes.results ?? []).map((s) => ({
      ...s,
      target_amount: Number(s.target_amount ?? 0),
      paid_amount: Number(s.paid_amount ?? 0),
    }));

    const unpaidBalance = schedules.reduce(
      (sum, s) => sum + Math.max(0, s.target_amount - s.paid_amount),
      0
    );

    return {
      unpaidBalance,
      activePlan: {
        ...activePlan,
        previous_unpaid_balance: Number(activePlan.previous_unpaid_balance ?? 0),
        new_credit_amount: Number(activePlan.new_credit_amount ?? 0),
        total_consolidated_debt: Number(activePlan.total_consolidated_debt ?? 0),
        tenor_months: Number(activePlan.tenor_months ?? 1),
        monthly_installment: Number(activePlan.monthly_installment ?? 0),
        schedules,
      },
      existingTenor: Math.max(1, Number(activePlan.tenor_months ?? 1)),
      existingMonthlyInstallment: Number(activePlan.monthly_installment ?? 0),
    };
  }

  const [salesCreditRow, paymentsRow] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(SUM(paid_credit), 0) AS total_credit
         FROM sales
         WHERE member_id = ?
           AND paid_credit > 0
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')`
      )
      .bind(memberId)
      .first<{ total_credit: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(scp.amount), 0) AS total_paid
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE scp.member_id = ? OR s.member_id = ?`
      )
      .bind(memberId, memberId)
      .first<{ total_paid: number }>(),
  ]);

  const unpaidBalance = Math.max(
    0,
    Number(salesCreditRow?.total_credit ?? 0) - Number(paymentsRow?.total_paid ?? 0)
  );

  return {
    unpaidBalance,
    activePlan: null,
    existingTenor: 1,
    existingMonthlyInstallment: unpaidBalance,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const memberId = (url.searchParams.get('member_id') || '').trim();

  // Mode 1: Member financials for POS split-payment validation
  if (mode === 'member-financials') {
    if (!memberId) {
      return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
    }

    const member = await env.DB.prepare(
      'SELECT id, take_home_pay FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<{ id: string; take_home_pay: number }>();

    if (!member) {
      return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
    }

    const todayIso = getTodayJakartaIso();
    const targetYear = Number(todayIso.slice(0, 4));
    const targetMonth = Number(todayIso.slice(5, 7));

    const [belanjaRow, activeLoansRes, rutinRow, unpaidSummary] = await Promise.all([
      env.DB.prepare(
        `SELECT md.balance
         FROM member_deposits md
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE md.member_id = ?
           AND COALESCE(md.is_terminated, 0) = 0
           AND UPPER(COALESCE(md.status, 'ACTIVE')) = 'ACTIVE'
           AND (
             UPPER(COALESCE(dt.usage_mode, '')) = 'KHUSUS_BELANJA_POS'
             OR UPPER(dt.code) IN ('BELANJA', 'SB')
             OR LOWER(dt.name) LIKE '%belanja%'
           )
         ORDER BY CASE
           WHEN UPPER(COALESCE(dt.usage_mode, '')) = 'KHUSUS_BELANJA_POS' THEN 0
           WHEN UPPER(dt.code) = 'BELANJA' THEN 1
           WHEN UPPER(dt.code) = 'SB' THEN 2
           ELSE 3
         END
         LIMIT 1`
      )
        .bind(memberId)
        .first<{ balance: number }>(),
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
      computeMemberUnpaidSummary(env.DB, memberId),
    ]);

    const thp = Math.max(0, toIntRupiah(member.take_home_pay, 0));
    const belanjaBalance = Math.max(0, toIntRupiah(belanjaRow?.balance, 0));
    const cicilanBulanIni = Math.max(
      0,
      toIntRupiah(
        computeMemberMonthlyLoanDueFromRows(
          activeLoansRes.results ?? [],
          targetYear,
          targetMonth
        ).totalDue,
        0
      )
    );
    const simpananRutin = Math.max(0, toIntRupiah(rutinRow?.total_rutin, 0));
    const bonBerjalan = unpaidSummary.unpaidBalance;
    const remainingCreditLimit = Math.max(
      0,
      thp - (cicilanBulanIni + simpananRutin) - THP_SAFETY_THRESHOLD - bonBerjalan
    );

    return jsonResponse(
      {
        belanjaBalance,
        cicilanBulanIni,
        simpananRutin,
        bonBerjalan,
        thpSafetyThreshold: THP_SAFETY_THRESHOLD,
        remainingCreditLimit,
      },
      200
    );
  }

  // Mode 2: Member unpaid store credit summary
  if (mode === 'member-summary') {
    if (!memberId) {
      return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
    }

    const summary = await computeMemberUnpaidSummary(env.DB, memberId);
    return jsonResponse(summary, 200);
  }

  // Mode 3: Full store credit ledger, summary, plans & schedules
  const statusFilter = (url.searchParams.get('status') || 'ALL').trim().toUpperCase();
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();
  const search = (url.searchParams.get('search') || '').trim().toLowerCase();
  const planStatus = (url.searchParams.get('plan_status') || 'active').trim().toLowerCase();

  const salesWhere: string[] = [
    's.paid_credit > 0',
    "LOWER(COALESCE(s.sale_status, 'completed')) NOT IN ('cancelled', 'parked')",
  ];
  const salesBind: unknown[] = [];
  if (memberId) {
    salesWhere.push('s.member_id = ?');
    salesBind.push(memberId);
  }

  const payWhere: string[] = ['scp.amount > 0'];
  const payBind: unknown[] = [];
  if (memberId) {
    payWhere.push('(scp.member_id = ? OR s.member_id = ?)');
    payBind.push(memberId, memberId);
  }

  const planWhere: string[] = [];
  const planBind: unknown[] = [];
  if (memberId) {
    planWhere.push('p.member_id = ?');
    planBind.push(memberId);
  }
  if (planStatus !== 'all') {
    planWhere.push('p.status = ?');
    planBind.push(planStatus);
  }

  const [salesRes, payRes, plansRes, schedRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         s.id, s.sale_number, s.member_id, s.cashier_id,
         s.total_amount, s.paid_credit, s.payment_scheme, s.sale_status,
         s.transaction_date, s.period_year, s.period_month, s.created_at,
         a.nomor_referensi AS member_nomor_referensi,
         a.nrp AS member_nrp,
         a.nama AS member_nama,
         a.satker AS member_satker,
         a.tanggal_lahir AS member_tanggal_lahir,
         u.full_name AS cashier_name
       FROM sales s
       LEFT JOIN anggota a ON a.id = s.member_id
       LEFT JOIN users u ON u.id = s.cashier_id
       WHERE ${salesWhere.join(' AND ')}`
    )
      .bind(...salesBind)
      .all<CreditSaleRow>(),
    env.DB.prepare(
      `SELECT
         scp.id, scp.sale_id, scp.member_id, scp.amount,
         scp.payment_date, scp.transaction_date, scp.period_year, scp.period_month,
         scp.payment_method, scp.receipt_number, scp.notes, scp.created_by, scp.created_at,
         s.sale_number AS sale_number,
         s.member_id AS sale_member_id,
         COALESCE(am.nomor_referensi, asale.nomor_referensi) AS member_nomor_referensi,
         COALESCE(am.nrp, asale.nrp) AS member_nrp,
         COALESCE(am.nama, asale.nama) AS member_nama,
         COALESCE(am.satker, asale.satker) AS member_satker,
         COALESCE(am.tanggal_lahir, asale.tanggal_lahir) AS member_tanggal_lahir,
         u.full_name AS cashier_name
       FROM store_credit_payments scp
       LEFT JOIN sales s ON s.id = scp.sale_id
       LEFT JOIN anggota am ON am.id = scp.member_id
       LEFT JOIN anggota asale ON asale.id = s.member_id
       LEFT JOIN users u ON u.id = scp.created_by
       WHERE ${payWhere.join(' AND ')}`
    )
      .bind(...payBind)
      .all<CreditPaymentRow>(),
    env.DB.prepare(
      `SELECT
         p.*,
         a.nomor_referensi AS member_nomor_referensi,
         a.nrp AS member_nrp,
         a.nama AS member_nama,
         a.satker AS member_satker,
         a.tanggal_lahir AS member_tanggal_lahir
       FROM store_credit_installment_plans p
       LEFT JOIN anggota a ON a.id = p.member_id
       ${planWhere.length > 0 ? `WHERE ${planWhere.join(' AND ')}` : ''}
       ORDER BY p.created_at DESC`
    )
      .bind(...planBind)
      .all<PlanRow>(),
    env.DB.prepare(
      `SELECT sc.*
       FROM store_credit_schedules sc
       JOIN store_credit_installment_plans p ON p.id = sc.plan_id
       ${planWhere.length > 0 ? `WHERE ${planWhere.join(' AND ')}` : ''}
       ORDER BY sc.period_number ASC`
    )
      .bind(...planBind)
      .all<ScheduleRow>(),
  ]);

  const rawSales = salesRes.results ?? [];
  const rawPayments = payRes.results ?? [];
  const rawPlans = plansRes.results ?? [];
  const rawSchedules = (schedRes.results ?? []).map((sc) => ({
    ...sc,
    target_amount: Number(sc.target_amount ?? 0),
    paid_amount: Number(sc.paid_amount ?? 0),
  }));

  const salePaidMap = new Map<string, number>();
  const saleNumberMap = new Map<string, string>();
  const saleTimeMap = new Map<string, number>();

  for (const s of rawSales) {
    const invNo = s.sale_number || `INV-${s.id.slice(0, 8)}`;
    saleNumberMap.set(s.id, invNo);
    const effYmd = resolveEffectiveYmd(s) || s.created_at;
    const ts = new Date(effYmd).getTime();
    if (!Number.isNaN(ts)) saleTimeMap.set(s.id, ts);
  }

  for (const p of rawPayments) {
    if (p.sale_id) {
      salePaidMap.set(p.sale_id, (salePaidMap.get(p.sale_id) || 0) + Number(p.amount ?? 0));
    }
  }

  interface UnifiedEntry {
    id: string;
    source_type: 'sale' | 'payment';
    date: string;
    member_id: string;
    member_name: string;
    member_nrp: string;
    member_satker: string | null;
    member_nomor_referensi: string | null;
    member_tanggal_lahir: string | null;
    reference_no: string;
    sale_id?: string;
    debit: number;
    credit: number;
    status: 'PAID' | 'PARTIAL' | 'UNPAID';
    notes?: string;
    payment_method: string;
    cashier_name: string;
    created_at: string;
    is_pos_sale: boolean;
    parent_invoice_no?: string;
    period_number?: number;
    transaction_date: string | null;
    period_year: number | null;
    period_month: number | null;
  }

  const unified: UnifiedEntry[] = [];

  for (const s of rawSales) {
    const debitAmt = Math.max(0, Number(s.paid_credit ?? 0));
    const invNo = s.sale_number || `INV-${s.id.slice(0, 8)}`;
    const directPaid = salePaidMap.get(s.id) || 0;
    const effYmd = resolveEffectiveYmd(s);
    const createdYmd = extractYmd(s.created_at);
    const displayDate =
      effYmd && createdYmd && effYmd === createdYmd && s.created_at
        ? s.created_at
        : effYmd || s.created_at;

    const status: 'PAID' | 'PARTIAL' | 'UNPAID' =
      directPaid >= debitAmt ? 'PAID' : directPaid > 0 ? 'PARTIAL' : 'UNPAID';

    unified.push({
      id: `sale-${s.id}`,
      source_type: 'sale',
      date: displayDate,
      member_id: s.member_id || '',
      member_name: s.member_nama || 'Anggota Toko',
      member_nrp: s.member_nrp || '-',
      member_satker: s.member_satker ?? null,
      member_nomor_referensi: s.member_nomor_referensi ?? null,
      member_tanggal_lahir: s.member_tanggal_lahir ?? null,
      reference_no: invNo,
      sale_id: s.id,
      debit: debitAmt,
      credit: 0,
      status,
      notes: 'Belanja Kasir POS (Bon Toko)',
      payment_method: s.payment_scheme || 'store_credit',
      cashier_name: s.cashier_name || 'Kasir Toko / Petugas',
      created_at: s.created_at || displayDate,
      is_pos_sale: true,
      parent_invoice_no: invNo,
      transaction_date: effYmd || null,
      period_year: s.period_year ?? null,
      period_month: s.period_month ?? null,
    });
  }

  for (const p of rawPayments) {
    const creditAmt = Math.max(0, Number(p.amount ?? 0));
    const resolvedMemberId = p.member_id || p.sale_member_id || '';
    const refNo = p.receipt_number || `BYR-${p.id.slice(0, 8)}`;
    const effYmd = resolveEffectiveYmd(p);
    const createdYmd = extractYmd(p.created_at);
    const displayDate =
      effYmd && createdYmd && effYmd === createdYmd && p.created_at
        ? p.created_at
        : effYmd || p.created_at;
    const parentInvoiceNo =
      (p.sale_id && saleNumberMap.get(p.sale_id)) ||
      p.sale_number ||
      extractParentInvoiceFromNotes(p.notes);
    const periodNo = extractPeriodNumber(refNo, p.notes);

    unified.push({
      id: `pay-${p.id}`,
      source_type: 'payment',
      date: displayDate,
      member_id: resolvedMemberId,
      member_name: p.member_nama || 'Anggota Toko',
      member_nrp: p.member_nrp || '-',
      member_satker: p.member_satker ?? null,
      member_nomor_referensi: p.member_nomor_referensi ?? null,
      member_tanggal_lahir: p.member_tanggal_lahir ?? null,
      reference_no: refNo,
      sale_id: p.sale_id ?? undefined,
      debit: 0,
      credit: creditAmt,
      status: 'PAID',
      notes: p.notes || `Pelunasan Bon Toko (${p.payment_method || 'potong_gaji'})`,
      payment_method: p.payment_method || 'potong_gaji',
      cashier_name: p.cashier_name || 'Kasir Toko / Petugas',
      created_at: p.created_at || displayDate,
      is_pos_sale: false,
      parent_invoice_no: parentInvoiceNo,
      period_number: periodNo,
      transaction_date: effYmd || null,
      period_year: p.period_year ?? null,
      period_month: p.period_month ?? null,
    });
  }

  const getSortTs = (tx: UnifiedEntry): number => {
    const rawTs = new Date(tx.date).getTime();
    const safeTs = Number.isNaN(rawTs) ? 0 : rawTs;
    if (tx.source_type === 'payment' && tx.sale_id && saleTimeMap.has(tx.sale_id)) {
      const parentTs = saleTimeMap.get(tx.sale_id)!;
      if (safeTs < parentTs) {
        return parentTs + (tx.period_number || 1);
      }
    }
    return safeTs;
  };

  unified.sort((a, b) => {
    const diff = getSortTs(a) - getSortTs(b);
    if (diff !== 0) return diff;
    if (a.source_type !== b.source_type) {
      return a.source_type === 'sale' ? -1 : 1;
    }
    if (
      a.source_type === 'payment' &&
      b.source_type === 'payment' &&
      a.member_id === b.member_id &&
      a.period_number !== undefined &&
      b.period_number !== undefined &&
      a.period_number !== b.period_number
    ) {
      return a.period_number - b.period_number;
    }
    return a.id.localeCompare(b.id);
  });

  const memberDebtMap = new Map<string, number>();
  const ledger: Array<UnifiedEntry & { running_debt: number }> = [];
  let totalCreditSales = 0;
  let totalPaid = 0;

  for (const tx of unified) {
    totalCreditSales += tx.debit;
    totalPaid += tx.credit;

    const prevDebt = memberDebtMap.get(tx.member_id) || 0;
    const runningDebt = Math.max(0, prevDebt + tx.debit - tx.credit);
    memberDebtMap.set(tx.member_id, runningDebt);

    const txYmd = tx.transaction_date || extractYmd(tx.date);
    if (startDate && txYmd && txYmd < startDate) continue;
    if (endDate && txYmd && txYmd > endDate) continue;

    if (statusFilter === 'PAID') {
      if (tx.source_type === 'sale' && tx.status !== 'PAID' && runningDebt > 0) continue;
    } else if (statusFilter === 'UNPAID') {
      if (tx.source_type === 'payment') continue;
      if (tx.status === 'PAID' || runningDebt === 0) continue;
    }

    if (search) {
      const matches =
        tx.member_name.toLowerCase().includes(search) ||
        tx.member_nrp.toLowerCase().includes(search) ||
        tx.reference_no.toLowerCase().includes(search) ||
        (tx.notes || '').toLowerCase().includes(search) ||
        tx.cashier_name.toLowerCase().includes(search) ||
        (tx.parent_invoice_no || '').toLowerCase().includes(search);
      if (!matches) continue;
    }

    const finalStatus =
      tx.source_type === 'sale' && runningDebt === 0 ? 'PAID' : tx.status;

    ledger.push({
      ...tx,
      status: finalStatus,
      running_debt: runningDebt,
    });
  }

  let activeDebtorCount = 0;
  for (const debt of memberDebtMap.values()) {
    if (debt > 0) activeDebtorCount++;
  }

  const schedulesByPlan = new Map<string, typeof rawSchedules>();
  for (const sc of rawSchedules) {
    const list = schedulesByPlan.get(sc.plan_id) || [];
    list.push(sc);
    schedulesByPlan.set(sc.plan_id, list);
  }

  const plans = rawPlans.map((p) => ({
    id: p.id,
    member_id: p.member_id,
    latest_sale_id: p.latest_sale_id,
    previous_unpaid_balance: Number(p.previous_unpaid_balance ?? 0),
    new_credit_amount: Number(p.new_credit_amount ?? 0),
    total_consolidated_debt: Number(p.total_consolidated_debt ?? 0),
    tenor_months: Number(p.tenor_months ?? 1),
    monthly_installment: Number(p.monthly_installment ?? 0),
    status: p.status,
    created_by: p.created_by,
    created_at: p.created_at,
    updated_at: p.updated_at,
    anggota: {
      id: p.member_id,
      nomor_referensi: p.member_nomor_referensi ?? null,
      nama: p.member_nama || 'Anggota',
      nrp: p.member_nrp || '-',
      satker: p.member_satker ?? null,
      tanggal_lahir: p.member_tanggal_lahir ?? null,
    },
    schedules: schedulesByPlan.get(p.id) || [],
  }));

  const summary = {
    totalCreditSales,
    totalPaid,
    outstandingDebt: Math.max(0, totalCreditSales - totalPaid),
    activeDebtorCount,
    totalTransactions: ledger.length,
  };

  return jsonResponse(
    {
      summary,
      ledger,
      plans,
      schedules: rawSchedules,
      totalItems: ledger.length,
    },
    200
  );
};
