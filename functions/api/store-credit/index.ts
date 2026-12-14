import {
  isFlexibleCreditOverdue,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditInstallmentEntry,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, toIntRupiah } from '../../lib/d1Helpers';
import {
  findActiveFlexibleCredit,
  hydrateFlexibleCreditFromRow,
  serializeFlexibleCreditResponse,
  type FlexibleCreditD1Row,
  type SerializedFlexibleCreditResponse,
} from '../../lib/flexibleCreditEngineD1';
import { computeMemberMonthlyLoanDueFromRows, type LoanD1Row } from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

const THP_SAFETY_THRESHOLD = 1_500_000;

interface FlexibleCreditRowWithRef extends FlexibleCreditD1Row {
  member_nomor_referensi?: string | null;
}

interface UnifiedBonLedgerEntry {
  id: string;
  credit_id: string;
  source_type: 'sale' | 'payment';
  date: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  member_satker: string | null;
  member_nomor_referensi: string | null;
  member_tanggal_lahir: string | null;
  reference_no: string;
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
  installment_number?: number;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  due_date: string;
  is_overdue: boolean;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
}

function extractYmd(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function synthesizeBonPlanFromSerialized(
  s: SerializedFlexibleCreditResponse,
  row: FlexibleCreditRowWithRef
) {
  const latestAdd: FlexibleCreditAdditionEntry | undefined =
    s.additions[s.additions.length - 1];
  const latestAmount = latestAdd?.amount ?? s.total_principal_accumulated;
  const previousUnpaid =
    latestAdd?.prev_rem !== undefined
      ? latestAdd.prev_rem
      : Math.max(0, s.total_principal_accumulated - latestAmount);

  return {
    id: s.id,
    member_id: s.member_id,
    credit_type: s.credit_type,
    latest_sale_id: null,
    previous_unpaid_balance: previousUnpaid,
    new_credit_amount: latestAmount,
    total_consolidated_debt: s.total_principal_accumulated,
    total_principal_accumulated: s.total_principal_accumulated,
    total_paid: s.total_paid,
    remaining_balance: s.remaining_balance,
    tenor_months: 1,
    monthly_installment: s.remaining_balance,
    status: s.status === 'PAID' ? ('paid_off' as const) : ('active' as const),
    opened_date: s.opened_date,
    last_addition_date: s.last_addition_date,
    due_date: s.due_date,
    is_overdue: s.is_overdue,
    addition_count: s.addition_count,
    installment_count: s.installment_count,
    closed_at: s.closed_at,
    additions: s.additions,
    installments: s.installments,
    monthly_summary: s.monthly_summary,
    yearly_summary: s.yearly_summary,
    created_by: null,
    created_at: row.created_at ?? s.opened_date,
    updated_at: s.updated_at ?? row.created_at ?? s.opened_date,
    anggota: {
      id: s.member_id,
      nomor_referensi: row.member_nomor_referensi ?? null,
      nama: s.member_nama || 'Anggota',
      nrp: s.member_nrp || '-',
      satker: s.member_satker ?? null,
      tanggal_lahir: s.member_tanggal_lahir ?? null,
    },
    schedules: [],
  };
}

async function computeMemberUnpaidSummary(
  db: D1Database,
  memberId: string,
  todayIso: string
) {
  const activeBon = await findActiveFlexibleCredit(db, memberId, 'BON_TOKO');
  if (!activeBon) {
    return {
      unpaidBalance: 0,
      activePlan: null,
      existingTenor: 1,
      existingMonthlyInstallment: 0,
      due_date: null,
      addition_count: 0,
      installment_count: 0,
      is_overdue: false,
    };
  }

  const serialized = serializeFlexibleCreditResponse(activeBon, { asOfDate: todayIso });
  const activePlan = synthesizeBonPlanFromSerialized(serialized, activeBon);

  return {
    unpaidBalance: serialized.remaining_balance,
    activePlan,
    existingTenor: 1,
    existingMonthlyInstallment: serialized.remaining_balance,
    due_date: serialized.due_date,
    addition_count: serialized.addition_count,
    installment_count: serialized.installment_count,
    is_overdue: serialized.is_overdue,
  };
}

/**
 * Compatibility GET endpoint untuk Bon Toko di atas Mesin 3 (`flexible_credits` `credit_type = 'BON_TOKO'`).
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const todayIso = getTodayJakartaIso();

  // Mode 1: Member financials untuk validasi limit kredit & banner overdue POS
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

    const targetYear = Number(todayIso.slice(0, 4));
    const targetMonth = Number(todayIso.slice(5, 7));

    const [belanjaRow, activeLoansRes, rutinRow, activeBon] = await Promise.all([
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
      findActiveFlexibleCredit(env.DB, memberId, 'BON_TOKO'),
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
    const bonBerjalan = activeBon
      ? Math.max(0, toIntRupiah(activeBon.remaining_balance, 0))
      : 0;
    const remainingCreditLimit = Math.max(
      0,
      thp - (cicilanBulanIni + simpananRutin) - THP_SAFETY_THRESHOLD - bonBerjalan
    );
    const bonDueDate = activeBon?.due_date ?? null;
    const isBonOverdue = activeBon
      ? isFlexibleCreditOverdue(hydrateFlexibleCreditFromRow(activeBon), todayIso)
      : false;
    const activeFlexibleCredit = activeBon
      ? serializeFlexibleCreditResponse(activeBon, { asOfDate: todayIso })
      : null;

    return jsonResponse(
      {
        belanjaBalance,
        cicilanBulanIni,
        simpananRutin,
        bonBerjalan,
        thpSafetyThreshold: THP_SAFETY_THRESHOLD,
        remainingCreditLimit,
        bonDueDate,
        isBonOverdue,
        activeFlexibleCredit,
      },
      200
    );
  }

  // Mode 2: Member unpaid store credit summary
  if (mode === 'member-summary') {
    if (!memberId) {
      return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
    }

    const summary = await computeMemberUnpaidSummary(env.DB, memberId, todayIso);
    return jsonResponse(summary, 200);
  }

  // Mode 3: Full store credit ledger, summary & synthesized plans from Mesin 3 (BON_TOKO)
  const statusFilter = (url.searchParams.get('status') || 'ALL').trim().toUpperCase();
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();
  const search = (url.searchParams.get('search') || '').trim().toLowerCase();
  const planStatus = (url.searchParams.get('plan_status') || 'active').trim().toLowerCase();

  const whereClauses: string[] = ["fc.credit_type = 'BON_TOKO'"];
  const bindParams: unknown[] = [];
  if (memberId) {
    whereClauses.push('fc.member_id = ?');
    bindParams.push(memberId);
  }

  const cyclesRes = await env.DB.prepare(
    `SELECT fc.*,
            a.nomor_referensi AS member_nomor_referensi,
            a.nrp AS member_nrp,
            a.nama AS member_nama,
            a.satker AS member_satker,
            a.tanggal_lahir AS member_tanggal_lahir
     FROM flexible_credits fc
     LEFT JOIN anggota a ON a.id = fc.member_id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY fc.opened_date ASC, fc.created_at ASC, fc.id ASC`
  )
    .bind(...bindParams)
    .all<FlexibleCreditRowWithRef>();

  const rawRows = cyclesRes.results ?? [];
  const unified: UnifiedBonLedgerEntry[] = [];
  const plans: Array<ReturnType<typeof synthesizeBonPlanFromSerialized>> = [];

  for (const row of rawRows) {
    const serialized = serializeFlexibleCreditResponse(row, { asOfDate: todayIso });

    const matchesPlanStatus =
      planStatus === 'all' ||
      (planStatus === 'active' && serialized.status === 'ACTIVE') ||
      ((planStatus === 'paid' || planStatus === 'paid_off') && serialized.status === 'PAID');
    if (matchesPlanStatus) {
      plans.push(synthesizeBonPlanFromSerialized(serialized, row));
    }

    const memberName = row.member_nama || 'Anggota Toko';
    const memberNrp = row.member_nrp || '-';
    const cycleRefPrefix = `BON-${row.id.slice(0, 8)}`;

    serialized.additions.forEach((add: FlexibleCreditAdditionEntry, idx: number) => {
      const seq = add.seq ?? idx + 1;
      const refNo = add.ref || `${cycleRefPrefix}-${seq}`;
      const txYmd = extractYmd(add.date) || serialized.opened_date;
      const [pyStr, pmStr] = txYmd.split('-');
      const py = Number(pyStr);
      const pm = Number(pmStr);

      unified.push({
        id: `fc-add-${row.id}-${seq}`,
        credit_id: row.id,
        source_type: 'sale',
        date: txYmd,
        member_id: row.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        member_satker: row.member_satker ?? null,
        member_nomor_referensi: row.member_nomor_referensi ?? null,
        member_tanggal_lahir: row.member_tanggal_lahir ?? null,
        reference_no: refNo,
        debit: add.amount,
        credit: 0,
        status: serialized.status === 'PAID' ? 'PAID' : 'UNPAID',
        notes: add.notes || 'Belanja Kasir POS (Bon Toko)',
        payment_method: 'store_credit',
        cashier_name: 'Kasir Toko / Petugas',
        created_at: row.created_at || txYmd,
        is_pos_sale: true,
        parent_invoice_no: refNo,
        transaction_date: txYmd,
        period_year: Number.isInteger(py) ? py : null,
        period_month: Number.isInteger(pm) ? pm : null,
        due_date: add.due_date || serialized.due_date,
        is_overdue: serialized.is_overdue,
        remaining_balance: serialized.remaining_balance,
        addition_count: serialized.addition_count,
        installment_count: serialized.installment_count,
      });
    });

    serialized.installments.forEach((inst: FlexibleCreditInstallmentEntry) => {
      const refNo =
        inst.ref || `ANG-${row.id.slice(0, 8)}-${inst.installment_number}`;
      const txYmd = extractYmd(inst.date) || serialized.last_addition_date;
      const [pyStr, pmStr] = txYmd.split('-');
      const py = Number(pyStr);
      const pm = Number(pmStr);
      const method = inst.method || 'potong_gaji';

      unified.push({
        id: `fc-inst-${row.id}-${inst.installment_number}`,
        credit_id: row.id,
        source_type: 'payment',
        date: txYmd,
        member_id: row.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        member_satker: row.member_satker ?? null,
        member_nomor_referensi: row.member_nomor_referensi ?? null,
        member_tanggal_lahir: row.member_tanggal_lahir ?? null,
        reference_no: refNo,
        debit: 0,
        credit: inst.amount,
        status: 'PAID',
        notes:
          inst.notes ||
          `Angsuran ke-${inst.installment_number} Bon Toko (${method})`,
        payment_method: method,
        cashier_name: 'Kasir Toko / Petugas',
        created_at: row.updated_at || txYmd,
        is_pos_sale: false,
        period_number: inst.installment_number,
        installment_number: inst.installment_number,
        transaction_date: txYmd,
        period_year: Number.isInteger(py) ? py : null,
        period_month: Number.isInteger(pm) ? pm : null,
        due_date: serialized.due_date,
        is_overdue: serialized.is_overdue,
        remaining_balance: serialized.remaining_balance,
        addition_count: serialized.addition_count,
        installment_count: serialized.installment_count,
      });
    });
  }

  unified.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.source_type !== b.source_type) {
      return a.source_type === 'sale' ? -1 : 1;
    }
    if (
      a.source_type === 'payment' &&
      b.source_type === 'payment' &&
      a.credit_id === b.credit_id &&
      a.period_number !== undefined &&
      b.period_number !== undefined &&
      a.period_number !== b.period_number
    ) {
      return a.period_number - b.period_number;
    }
    return a.id.localeCompare(b.id);
  });

  const memberDebtMap = new Map<string, number>();
  const ledger: Array<UnifiedBonLedgerEntry & { running_debt: number }> = [];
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
      schedules: [],
      totalItems: ledger.length,
    },
    200
  );
};
