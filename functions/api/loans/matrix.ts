import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, normalizeSatker } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface MatrixLoanRow {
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
  approved_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  member_nomor_referensi: string | null;
  member_nrp: string;
  member_nama: string;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
  member_status: string;
  member_membership_status: string;
  member_suspended_at: string | null;
  member_suspension_reason: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
  lt_default_markup_percent: number | null;
}

function extractCutoffDateFromNotes(loans: Array<{ notes: string | null }>): string | null {
  let latestCutoff: string | null = null;
  for (const loan of loans) {
    if (!loan.notes) continue;
    const match = loan.notes.match(/\[CUTOFF:(\d{4}-\d{2}-\d{2})\]/i);
    if (match && (!latestCutoff || match[1] > latestCutoff)) {
      latestCutoff = match[1];
    }
  }
  return latestCutoff;
}

/**
 * GET /api/loans/matrix?year=YYYY&search=...&include_paid=true|false&satker=...
 * Mengambil seluruh data pinjaman, anggota, produk pinjaman, jadwal angsuran, dan riwayat pembayaran
 * secara langsung dari Cloudflare D1 tanpa terpotong limit 1.000 baris.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const currentYear = Number(getTodayJakartaIso().slice(0, 4));
  const yearParam = url.searchParams.get('year');
  const parsedYear = yearParam ? Number.parseInt(yearParam, 10) : currentYear;
  const year =
    Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2100
      ? parsedYear
      : currentYear;

  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();
  const includePaidParam = (url.searchParams.get('include_paid') || '').trim().toLowerCase();
  const includePaid = includePaidParam === 'true' || includePaidParam === '1';
  const satker = normalizeSatker(url.searchParams.get('satker'));

  const startOfYear = `${year}-01-01`;
  const endOfYear = `${year}-12-31`;

  const whereClauses: string[] = [
    "LOWER(l.status) NOT IN ('draft', 'pending', 'rejected')",
  ];
  const bindParams: unknown[] = [];

  if (satker) {
    whereClauses.push("UPPER(TRIM(COALESCE(a.satker, ''))) = ?");
    bindParams.push(satker);
  }

  if (rawSearch) {
    const likeTerm = `%${rawSearch}%`;
    whereClauses.push(
      `(LOWER(COALESCE(l.loan_number, '')) LIKE ?
        OR LOWER(COALESCE(a.nomor_referensi, '')) LIKE ?
        OR LOWER(COALESCE(a.nrp, '')) LIKE ?
        OR LOWER(COALESCE(a.nama, '')) LIKE ?
        OR LOWER(COALESCE(a.satker, '')) LIKE ?)`
    );
    bindParams.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);
  } else if (!includePaid) {
    whereClauses.push(
      `(LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
        OR l.sisa_pinjaman > 0
        OR EXISTS (
          SELECT 1 FROM loan_schedules ls_y
          WHERE ls_y.loan_id = l.id
            AND ls_y.due_date >= ?
            AND ls_y.due_date <= ?
        ))`
    );
    bindParams.push(startOfYear, endOfYear);
  }

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

  const [loansRes, schedulesRes, repaymentsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         l.id, l.loan_number, l.member_id, l.loan_type_id, l.refinanced_loan_id,
         l.topup_settlement_amount, l.purpose, l.item_description,
         l.amount, l.principal_amount, l.cost_price, l.markup_amount,
         l.tenor, l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
         l.sisa_pinjaman, l.status, l.start_date, l.transaction_date,
         l.disbursed_at, l.approved_at, l.notes, l.created_at, l.updated_at,
         a.nomor_referensi AS member_nomor_referensi,
         a.nrp AS member_nrp,
         a.nama AS member_nama,
         a.satker AS member_satker,
         a.tanggal_lahir AS member_tanggal_lahir,
         a.status AS member_status,
         a.membership_status AS member_membership_status,
         a.suspended_at AS member_suspended_at,
         a.suspension_reason AS member_suspension_reason,
         lt.code AS lt_code,
         lt.name AS lt_name,
         lt.financing_scheme AS lt_financing_scheme,
         lt.default_markup_percent AS lt_default_markup_percent
       FROM loans l
       JOIN anggota a ON a.id = l.member_id
       LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
       ${whereSql}
       ORDER BY a.nrp ASC, l.created_at ASC`
    )
      .bind(...bindParams)
      .all<MatrixLoanRow>(),
    env.DB.prepare(
      `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount,
              ls.principal_portion, ls.margin_portion, ls.paid_amount, ls.status,
              ls.created_at, ls.updated_at
       FROM loan_schedules ls
       WHERE ls.loan_id IN (
         SELECT l.id
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         ${whereSql}
       )
       ORDER BY ls.loan_id ASC, ls.period_number ASC, ls.due_date ASC`
    )
      .bind(...bindParams)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT lr.id, lr.loan_id, lr.schedule_id, lr.amount_paid, lr.principal_portion,
              lr.margin_portion, lr.period_year, lr.period_month, lr.transaction_date,
              lr.payment_date, lr.payment_method, lr.receipt_number, lr.notes,
              lr.created_by, lr.created_at
       FROM loan_repayments lr
       WHERE lr.loan_id IN (
         SELECT l.id
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         ${whereSql}
       )
       ORDER BY lr.transaction_date ASC, lr.created_at ASC`
    )
      .bind(...bindParams)
      .all<Record<string, unknown>>(),
  ]);

  const rawLoans = loansRes.results ?? [];
  const loans = rawLoans.map((row) => ({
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
    approved_at: row.approved_at,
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
      status: row.member_status,
      membership_status: row.member_membership_status,
      suspended_at: row.member_suspended_at,
      suspension_reason: row.member_suspension_reason,
    },
    loan_types: row.loan_type_id
      ? {
          id: row.loan_type_id,
          code: row.lt_code ?? '',
          name: row.lt_name ?? '',
          financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          default_markup_percent: Number(row.lt_default_markup_percent ?? 0),
        }
      : null,
  }));

  const schedules = (schedulesRes.results ?? []).map((s) => ({
    ...s,
    period_number: Number(s.period_number ?? 0),
    target_amount: Number(s.target_amount ?? 0),
    principal_portion: Number(s.principal_portion ?? 0),
    margin_portion: Number(s.margin_portion ?? 0),
    paid_amount: Number(s.paid_amount ?? 0),
  }));

  const repayments = (repaymentsRes.results ?? []).map((r) => ({
    ...r,
    amount_paid: Number(r.amount_paid ?? 0),
    principal_portion: Number(r.principal_portion ?? 0),
    margin_portion: Number(r.margin_portion ?? 0),
    period_year: r.period_year !== null && r.period_year !== undefined ? Number(r.period_year) : null,
    period_month: r.period_month !== null && r.period_month !== undefined ? Number(r.period_month) : null,
  }));

  const cutoffDate = extractCutoffDateFromNotes(rawLoans);

  return jsonResponse(
    {
      year,
      loans,
      schedules,
      repayments,
      cutoffDate,
    },
    200
  );
};
