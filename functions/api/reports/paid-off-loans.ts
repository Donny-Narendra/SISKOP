import { jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

interface PaidOffLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  refinanced_loan_id: string | null;
  topup_settlement_amount: number;
  purpose: string | null;
  item_description: string | null;
  amount: number;
  principal_amount: number;
  cost_price: number;
  markup_amount: number;
  tenor: number;
  agreed_tenor_months: number;
  monthly_target: number;
  planned_installment_amount: number;
  sisa_pinjaman: number;
  status: string;
  start_date: string | null;
  transaction_date: string;
  disbursed_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  applied_at: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
  member_nomor_referensi: string | null;
  member_nrp: string;
  member_nama: string;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
}

interface ScheduleRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string;
  target_amount: number;
  principal_portion: number;
  margin_portion: number;
  paid_amount: number;
  status: string;
  created_at: string;
  updated_at: string;
}

interface RepaymentRow {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  principal_portion: number;
  margin_portion: number;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string;
  payment_date: string;
  payment_method: string;
  receipt_number: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

interface LoanTypeRow {
  id: string;
  code: string;
  name: string;
  financing_scheme: string;
  max_duration_months: number;
  default_markup_percent: number;
  is_active: number;
}

const PAID_OFF_CANDIDATE_WHERE = `
  LOWER(l.status) IN ('paid', 'paid_off', 'completed')
  OR (
    LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
    AND (
      l.sisa_pinjaman <= 0
      OR (
        EXISTS (SELECT 1 FROM loan_schedules ls_e WHERE ls_e.loan_id = l.id)
        AND NOT EXISTS (
          SELECT 1 FROM loan_schedules ls_u
          WHERE ls_u.loan_id = l.id
            AND LOWER(ls_u.status) != 'paid'
            AND ls_u.paid_amount < ls_u.target_amount
        )
      )
    )
  )
`;

/**
 * GET /api/reports/paid-off-loans
 * Mengambil daftar pinjaman lunas (atau kandidat lunas penuh berdasarkan jadwal)
 * lengkap dengan relasi anggota, jenis pinjaman, jadwal angsuran, dan riwayat pembayaran
 * tanpa batasan 1.000 baris.
 */
export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const [loansRes, schedulesRes, repaymentsRes, loanTypesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         l.id, l.loan_number, l.member_id, l.loan_type_id, l.refinanced_loan_id,
         l.topup_settlement_amount, l.purpose, l.item_description,
         l.amount, l.principal_amount, l.cost_price, l.markup_amount,
         l.tenor, l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
         l.sisa_pinjaman, l.status, l.start_date, l.transaction_date, l.disbursed_at,
         l.approved_by, l.approved_at, l.applied_at, l.notes, l.created_at, l.updated_at,
         a.nomor_referensi AS member_nomor_referensi,
         a.nrp AS member_nrp,
         a.nama AS member_nama,
         a.satker AS member_satker,
         a.tanggal_lahir AS member_tanggal_lahir,
         lt.code AS lt_code,
         lt.name AS lt_name,
         lt.financing_scheme AS lt_financing_scheme
       FROM loans l
       JOIN anggota a ON a.id = l.member_id
       LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
       WHERE ${PAID_OFF_CANDIDATE_WHERE}
       ORDER BY l.updated_at DESC, l.created_at DESC`
    ).all<PaidOffLoanRow>(),
    env.DB.prepare(
      `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount,
              ls.principal_portion, ls.margin_portion, ls.paid_amount, ls.status,
              ls.created_at, ls.updated_at
       FROM loan_schedules ls
       WHERE ls.loan_id IN (
         SELECT l.id FROM loans l WHERE ${PAID_OFF_CANDIDATE_WHERE}
       )
       ORDER BY ls.loan_id ASC, ls.period_number ASC`
    ).all<ScheduleRow>(),
    env.DB.prepare(
      `SELECT lr.id, lr.loan_id, lr.schedule_id, lr.amount_paid, lr.principal_portion,
              lr.margin_portion, lr.period_year, lr.period_month, lr.transaction_date,
              lr.payment_date, lr.payment_method, lr.receipt_number, lr.notes,
              lr.created_by, lr.created_at
       FROM loan_repayments lr
       WHERE lr.loan_id IN (
         SELECT l.id FROM loans l WHERE ${PAID_OFF_CANDIDATE_WHERE}
       )
       ORDER BY lr.payment_date ASC, lr.transaction_date ASC, lr.created_at ASC`
    ).all<RepaymentRow>(),
    env.DB.prepare(
      `SELECT id, code, name, financing_scheme, max_duration_months, default_markup_percent, is_active
       FROM loan_types
       ORDER BY name ASC, code ASC`
    ).all<LoanTypeRow>(),
  ]);

  const schedulesByLoan = new Map<string, Array<Record<string, unknown>>>();
  for (const s of schedulesRes.results ?? []) {
    const list = schedulesByLoan.get(s.loan_id) ?? [];
    list.push({
      id: s.id,
      loan_id: s.loan_id,
      period_number: Number(s.period_number ?? 0),
      due_date: s.due_date,
      target_amount: Number(s.target_amount ?? 0),
      principal_portion: Number(s.principal_portion ?? 0),
      margin_portion: Number(s.margin_portion ?? 0),
      paid_amount: Number(s.paid_amount ?? 0),
      status: s.status,
      created_at: s.created_at,
      updated_at: s.updated_at,
    });
    schedulesByLoan.set(s.loan_id, list);
  }

  const repaymentsByLoan = new Map<string, Array<Record<string, unknown>>>();
  for (const r of repaymentsRes.results ?? []) {
    const list = repaymentsByLoan.get(r.loan_id) ?? [];
    list.push({
      id: r.id,
      loan_id: r.loan_id,
      schedule_id: r.schedule_id,
      amount_paid: Number(r.amount_paid ?? 0),
      principal_portion: Number(r.principal_portion ?? 0),
      margin_portion: Number(r.margin_portion ?? 0),
      period_year: r.period_year !== null && r.period_year !== undefined ? Number(r.period_year) : null,
      period_month: r.period_month !== null && r.period_month !== undefined ? Number(r.period_month) : null,
      transaction_date: r.transaction_date,
      payment_date: r.payment_date,
      payment_method: r.payment_method,
      receipt_number: r.receipt_number,
      notes: r.notes,
      created_by: r.created_by,
      created_at: r.created_at,
    });
    repaymentsByLoan.set(r.loan_id, list);
  }

  const loans = (loansRes.results ?? []).map((row) => ({
    id: row.id,
    loan_number: row.loan_number,
    member_id: row.member_id,
    loan_type_id: row.loan_type_id,
    refinanced_loan_id: row.refinanced_loan_id,
    topup_settlement_amount: Number(row.topup_settlement_amount ?? 0),
    purpose: row.purpose,
    item_description: row.item_description,
    amount: Number(row.amount ?? 0),
    principal_amount: Number(row.principal_amount ?? 0),
    cost_price: Number(row.cost_price ?? 0),
    markup_amount: Number(row.markup_amount ?? 0),
    tenor: Number(row.tenor ?? 1),
    agreed_tenor_months: Number(row.agreed_tenor_months ?? 1),
    monthly_target: Number(row.monthly_target ?? 0),
    planned_installment_amount: Number(row.planned_installment_amount ?? 0),
    sisa_pinjaman: Number(row.sisa_pinjaman ?? 0),
    status: row.status,
    start_date: row.start_date,
    transaction_date: row.transaction_date,
    disbursed_at: row.disbursed_at,
    approved_by: row.approved_by,
    approved_at: row.approved_at,
    applied_at: row.applied_at,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
    anggota: {
      id: row.member_id,
      nomor_referensi: row.member_nomor_referensi,
      nrp: row.member_nrp,
      nama: row.member_nama,
      satker: row.member_satker,
      tanggal_lahir: row.member_tanggal_lahir,
    },
    loan_types: row.loan_type_id
      ? {
          id: row.loan_type_id,
          code: row.lt_code ?? '',
          name: row.lt_name ?? '',
          financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
        }
      : null,
    loan_schedules: schedulesByLoan.get(row.id) ?? [],
    loan_repayments: repaymentsByLoan.get(row.id) ?? [],
  }));

  const loanTypes = (loanTypesRes.results ?? []).map((lt) => ({
    id: lt.id,
    code: lt.code,
    name: lt.name,
    financing_scheme: lt.financing_scheme,
    max_duration_months: Number(lt.max_duration_months ?? 24),
    default_markup_percent: Number(lt.default_markup_percent ?? 0),
    is_active: Number(lt.is_active) === 1,
  }));

  return jsonResponse({ loans, loanTypes }, 200);
};
