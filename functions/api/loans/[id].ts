import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

const VALID_LOAN_STATUSES = new Set([
  'draft',
  'pending',
  'approved',
  'active',
  'berjalan',
  'disbursed',
  'paid',
  'paid_off',
  'completed',
  'rejected',
  'defaulted',
]);

interface LoanDetailRow {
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
  member_membership_status: string;
  member_tanggal_lahir: string | null;
  member_master_thp: number;
  member_take_home_pay: number;
  member_angsuran_lain_lain: number;
  member_bank_account_number: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
  lt_default_markup_percent: number | null;
  lt_max_duration_months: number | null;
}

const UNAPPROVED_LOAN_STATUSES = new Set([
  'pending',
  'rejected',
  'draft',
  'ditolak',
  'cancelled',
]);

function asOptionalDateString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * GET /api/loans/:id
 * Mengambil detail lengkap satu pinjaman beserta relasi anggota, jenis pinjaman, refinanced_loan,
 * seluruh jadwal angsuran (`loan_schedules`), dan riwayat pembayaran (`loan_repayments`).
 */
export const onRequestGet: AppPagesFunction = async ({ params, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const id = String(params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID pinjaman tidak valid.' }, 400);
  }

  const loanRow = await env.DB.prepare(
    `SELECT
       l.*,
       a.nomor_referensi AS member_nomor_referensi,
       a.nrp AS member_nrp,
       a.nama AS member_nama,
       a.satker AS member_satker,
       a.membership_status AS member_membership_status,
       a.tanggal_lahir AS member_tanggal_lahir,
       a.master_thp AS member_master_thp,
       a.take_home_pay AS member_take_home_pay,
       a.angsuran_lain_lain AS member_angsuran_lain_lain,
       a.bank_account_number AS member_bank_account_number,
       lt.code AS lt_code,
       lt.name AS lt_name,
       lt.financing_scheme AS lt_financing_scheme,
       lt.default_markup_percent AS lt_default_markup_percent,
       lt.max_duration_months AS lt_max_duration_months
     FROM loans l
     JOIN anggota a ON a.id = l.member_id
     LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
     WHERE l.id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<LoanDetailRow>();

  if (!loanRow) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  const [schedulesRes, repaymentsRes, refinancedLoanRow] = await Promise.all([
    env.DB.prepare(
      `SELECT id, loan_id, period_number, due_date, target_amount, principal_portion, margin_portion,
              paid_amount, status, created_at, updated_at
       FROM loan_schedules
       WHERE loan_id = ?
       ORDER BY period_number ASC`
    )
      .bind(id)
      .all<Record<string, unknown>>(),
    env.DB.prepare(
      `SELECT id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
              period_year, period_month, transaction_date, payment_date, payment_method,
              receipt_number, notes, created_by, created_at
       FROM loan_repayments
       WHERE loan_id = ?
       ORDER BY transaction_date ASC, created_at ASC`
    )
      .bind(id)
      .all<Record<string, unknown>>(),
    loanRow.refinanced_loan_id
      ? env.DB.prepare(
          `SELECT id, loan_number, amount, principal_amount, status, sisa_pinjaman, transaction_date
           FROM loans
           WHERE id = ?
           LIMIT 1`
        )
          .bind(loanRow.refinanced_loan_id)
          .first<Record<string, unknown>>()
      : Promise.resolve(null),
  ]);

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
  }));

  const formattedLoan = {
    id: loanRow.id,
    loan_number: loanRow.loan_number,
    member_id: loanRow.member_id,
    loan_type_id: loanRow.loan_type_id,
    refinanced_loan_id: loanRow.refinanced_loan_id,
    topup_settlement_amount: Number(loanRow.topup_settlement_amount ?? 0),
    purpose: loanRow.purpose,
    item_description: loanRow.item_description,
    amount: Number(loanRow.amount ?? 0),
    principal_amount: Number(loanRow.principal_amount ?? 0),
    cost_price: Number(loanRow.cost_price ?? 0),
    markup_amount: Number(loanRow.markup_amount ?? 0),
    tenor: Number(loanRow.tenor ?? 1),
    agreed_tenor_months: Number(loanRow.agreed_tenor_months ?? 1),
    monthly_target: Number(loanRow.monthly_target ?? 0),
    planned_installment_amount: Number(loanRow.planned_installment_amount ?? 0),
    sisa_pinjaman: Number(loanRow.sisa_pinjaman ?? 0),
    status: loanRow.status,
    start_date: loanRow.start_date,
    transaction_date: loanRow.transaction_date,
    disbursed_at: loanRow.disbursed_at,
    approved_by: loanRow.approved_by,
    approved_at: loanRow.approved_at,
    applied_at: loanRow.applied_at,
    notes: loanRow.notes,
    created_at: loanRow.created_at,
    updated_at: loanRow.updated_at,
    anggota: {
      id: loanRow.member_id,
      nomor_referensi: loanRow.member_nomor_referensi,
      nrp: loanRow.member_nrp,
      nama: loanRow.member_nama,
      satker: loanRow.member_satker,
      membership_status: loanRow.member_membership_status,
      tanggal_lahir: loanRow.member_tanggal_lahir,
      master_thp: Number(loanRow.member_master_thp ?? 0),
      take_home_pay: Number(loanRow.member_take_home_pay ?? 0),
      angsuran_lain_lain: Number(loanRow.member_angsuran_lain_lain ?? 0),
      bank_account_number: loanRow.member_bank_account_number,
    },
    loan_types: loanRow.loan_type_id
      ? {
          id: loanRow.loan_type_id,
          code: loanRow.lt_code ?? '',
          name: loanRow.lt_name ?? '',
          financing_scheme: loanRow.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          default_markup_percent: Number(loanRow.lt_default_markup_percent ?? 0),
          max_duration_months: Number(loanRow.lt_max_duration_months ?? 24),
        }
      : null,
    refinanced_loan: refinancedLoanRow,
    loan_schedules: schedules,
    loan_repayments: repayments,
  };

  return jsonResponse(
    {
      loan: formattedLoan,
      schedules,
      repayments,
      refinanced_loan: refinancedLoanRow,
    },
    200
  );
};

/**
 * DELETE /api/loans/:id
 * Menghapus pengajuan pinjaman berstatus pending/draft/rejected secara atomik (khusus admin).
 */
export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const id = String(context.params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID pinjaman tidak valid.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  const statusLower = String(existing.status || '').trim().toLowerCase();
  const deletableStatuses = new Set(['pending', 'rejected', 'draft']);

  const repayCountRow = await context.env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM loan_repayments WHERE loan_id = ?'
  )
    .bind(id)
    .first<{ cnt: number }>();
  const repayCount = Number(repayCountRow?.cnt ?? 0);

  if (!deletableStatuses.has(statusLower) || repayCount > 0) {
    return jsonResponse(
      {
        error:
          repayCount > 0
            ? 'Pinjaman tidak dapat dihapus karena sudah memiliki riwayat pembayaran angsuran.'
            : `Pinjaman berstatus '${String(existing.status)}' tidak dapat dihapus. Hanya pengajuan pending, draft, atau rejected yang diizinkan.`,
      },
      409
    );
  }

  const oldEffDate = pickEarliestDate(
    asOptionalDateString(existing.transaction_date),
    asOptionalDateString(existing.disbursed_at),
    asOptionalDateString(existing.start_date),
    asOptionalDateString(existing.created_at)
  );

  const batchResults = await context.env.DB.batch([
    context.env.DB.prepare('DELETE FROM loan_repayments WHERE loan_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM loan_schedules WHERE loan_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM loans WHERE id = ?').bind(id),
  ]);

  const deletedSchedChanges = Number(batchResults[1]?.meta?.changes ?? 0);
  const deletedCfChanges = Number(batchResults[2]?.meta?.changes ?? 0);
  const isStrictlyUnapprovedZeroImpact =
    UNAPPROVED_LOAN_STATUSES.has(statusLower) &&
    repayCount === 0 &&
    deletedCfChanges === 0 &&
    deletedSchedChanges === 0 &&
    !asOptionalDateString(existing.disbursed_at) &&
    !asOptionalDateString(existing.approved_at);

  if (!isStrictlyUnapprovedZeroImpact) {
    await markFiscalMonthDirtySafe(context.env.DB, oldEffDate);
  }

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loans',
    recordId: id,
    action: 'DELETE',
    oldData: existing,
    notes: `Penghapusan pengajuan pinjaman ${String(existing.loan_number || id)}`,
  });

  return jsonResponse({ success: true }, 200);
};

async function handleUpdateLoan(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const id = String(context.params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID pinjaman tidak valid.' }, 400);
  }

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  const setClauses: string[] = [];
  const bindParams: unknown[] = [];

  if (body.status !== undefined) {
    const rawStatus =
      typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
    if (!rawStatus || !VALID_LOAN_STATUSES.has(rawStatus)) {
      return jsonResponse(
        { error: `Status pinjaman '${String(body.status)}' tidak valid.` },
        400
      );
    }
    setClauses.push('status = ?');
    bindParams.push(rawStatus);
  }

  if (body.sisa_pinjaman !== undefined) {
    const parsedSisa = Number(body.sisa_pinjaman);
    if (
      body.sisa_pinjaman === null ||
      body.sisa_pinjaman === '' ||
      typeof body.sisa_pinjaman === 'boolean' ||
      !Number.isFinite(parsedSisa) ||
      parsedSisa < 0
    ) {
      return jsonResponse(
        { error: 'Nilai sisa_pinjaman harus berupa angka >= 0.' },
        400
      );
    }
    setClauses.push('sisa_pinjaman = ?');
    bindParams.push(toIntRupiah(parsedSisa, 0));
  }

  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') {
      return jsonResponse({ error: 'Format notes harus berupa string atau null.' }, 400);
    }
    const nextNotes = body.notes === null ? null : body.notes.trim() || null;
    setClauses.push('notes = ?');
    bindParams.push(nextNotes);
  }

  if (setClauses.length === 0) {
    return jsonResponse(
      {
        error:
          'Tidak ada field yang diperbarui. Field yang diizinkan: status, sisa_pinjaman, notes.',
      },
      400
    );
  }

  const nowIso = new Date().toISOString();
  setClauses.push('updated_at = ?');
  bindParams.push(nowIso, id);

  const oldEffDate = pickEarliestDate(
    asOptionalDateString(existing.transaction_date),
    asOptionalDateString(existing.disbursed_at),
    asOptionalDateString(existing.start_date),
    asOptionalDateString(existing.created_at)
  );

  await context.env.DB.prepare(
    `UPDATE loans SET ${setClauses.join(', ')} WHERE id = ?`
  )
    .bind(...bindParams)
    .run();

  await safeRecalculateDashboardMetrics(context.env.DB);

  const updated = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  const oldStatusLower = String(existing.status || '').trim().toLowerCase();
  const nextStatusLower = String(updated?.status ?? existing.status ?? '')
    .trim()
    .toLowerCase();
  const wasCounted = !UNAPPROVED_LOAN_STATUSES.has(oldStatusLower);
  const isNowCounted = !UNAPPROVED_LOAN_STATUSES.has(nextStatusLower);

  const newEffDate =
    pickEarliestDate(
      asOptionalDateString(updated?.transaction_date),
      asOptionalDateString(updated?.disbursed_at),
      asOptionalDateString(updated?.start_date),
      asOptionalDateString(updated?.created_at)
    ) || oldEffDate;

  const statusChanged = nextStatusLower !== oldStatusLower;
  const sisaChanged =
    body.sisa_pinjaman !== undefined &&
    toIntRupiah(updated?.sisa_pinjaman, 0) !== toIntRupiah(existing.sisa_pinjaman, 0);
  const dateChanged = newEffDate !== oldEffDate;
  const notesChanged =
    body.notes !== undefined &&
    String(updated?.notes ?? '') !== String(existing.notes ?? '');

  if (
    (wasCounted || isNowCounted) &&
    (statusChanged || sisaChanged || dateChanged || notesChanged)
  ) {
    await markFiscalMonthDirtySafe(
      context.env.DB,
      pickEarliestDate(oldEffDate, newEffDate),
      nowIso
    );
  }

  await writeAuditLog(context.env.DB, {
    userId: context.data.user.id,
    userEmail: context.data.user.email,
    performerName: context.data.user.full_name,
    tableName: 'loans',
    recordId: id,
    action: 'UPDATE',
    oldData: existing,
    newData: updated,
    notes: `Pembaruan pinjaman ${String(existing.loan_number || id)}`,
  });

  return jsonResponse({ success: true, loan: updated }, 200);
}

/**
 * PATCH /api/loans/:id
 * Memperbarui field yang diizinkan (status, sisa_pinjaman, notes) secara aman.
 */
export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateLoan(context);
};

/**
 * PUT /api/loans/:id
 * Alias untuk memperbarui field pinjaman yang diizinkan (status, sisa_pinjaman, notes).
 */
export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateLoan(context);
};
