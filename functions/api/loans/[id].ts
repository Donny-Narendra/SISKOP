import {
  addMonthsToPeriod,
  isValidIsoDate,
  isValidPeriodKey,
  rebuildLoanSummaries,
} from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpActiveLoansSyncStmt,
  buildVirtualRepaymentsForLoan,
  buildVirtualSchedulesForLoan,
  checkActiveSameTypeLoan,
  hydrateLoanEngineState,
  type LoanD1Row,
} from '../../lib/loanEngineD1';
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

const RUNNING_LOAN_STATUSES = new Set(['active', 'approved', 'berjalan', 'disbursed']);
const PAID_LOAN_STATUSES = new Set(['paid', 'paid_off', 'completed']);
const UNAPPROVED_LOAN_STATUSES = new Set([
  'pending',
  'rejected',
  'draft',
  'ditolak',
  'cancelled',
]);

interface LoanDetailRow extends LoanD1Row {
  loan_number: string | null;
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

function asOptionalDateString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * GET /api/loans/:id
 * Mengambil detail lengkap 1 baris pinjaman Mesin 1, membangkitkan jadwal virtual (1..tenor)
 * dan riwayat pembayaran dari kolom JSON tanpa query ke tabel jadwal fisik.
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

  const refinancedLoanRow = loanRow.refinanced_loan_id
    ? await env.DB.prepare(
        `SELECT id, loan_number, loan_type_code, amount, principal_amount, status,
                sisa_pinjaman, remaining_principal, closed_at, closed_reason, transaction_date
         FROM loans
         WHERE id = ?
         LIMIT 1`
      )
        .bind(loanRow.refinanced_loan_id)
        .first<Record<string, unknown>>()
    : null;

  const state = hydrateLoanEngineState(loanRow);
  const statusLower = String(loanRow.status || '').trim().toLowerCase();
  const isUnapproved = UNAPPROVED_LOAN_STATUSES.has(statusLower);

  const schedules = buildVirtualSchedulesForLoan(loanRow);
  const repayments = buildVirtualRepaymentsForLoan(loanRow);

  const resolvedTypeCode =
    String(loanRow.loan_type_code ?? loanRow.lt_code ?? state.loan_type_code ?? 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  const resolvedFirstDuePeriod =
    typeof loanRow.first_due_period === 'string' && loanRow.first_due_period.trim()
      ? loanRow.first_due_period.trim()
      : isUnapproved
        ? null
        : state.first_due_period;

  const resolvedRemainingPrincipal = isUnapproved
    ? Math.max(
        0,
        toIntRupiah(
          loanRow.remaining_principal ??
            loanRow.sisa_pinjaman ??
            loanRow.principal_amount ??
            loanRow.amount,
          0
        )
      )
    : state.remaining_principal;

  const resolvedNextUnpaidPeriod = isUnapproved
    ? (typeof loanRow.next_unpaid_period === 'string' && loanRow.next_unpaid_period.trim()
        ? loanRow.next_unpaid_period.trim()
        : resolvedFirstDuePeriod)
    : state.next_unpaid_period;

  const formattedLoan = {
    id: loanRow.id,
    loan_number: loanRow.loan_number,
    member_id: loanRow.member_id,
    loan_type_id: loanRow.loan_type_id,
    loan_type_code: resolvedTypeCode,
    refinanced_loan_id: loanRow.refinanced_loan_id,
    topup_settlement_amount: toIntRupiah(loanRow.topup_settlement_amount, 0),
    purpose: loanRow.purpose,
    item_description: loanRow.item_description,
    amount: toIntRupiah(loanRow.amount, 0),
    principal_amount: toIntRupiah(loanRow.principal_amount, 0),
    cost_price: toIntRupiah(loanRow.cost_price, 0),
    markup_amount: toIntRupiah(loanRow.markup_amount, 0),
    tenor: Number(loanRow.tenor ?? 1),
    agreed_tenor_months: Number(loanRow.agreed_tenor_months ?? 1),
    monthly_target: toIntRupiah(loanRow.monthly_target, 0),
    planned_installment_amount: toIntRupiah(loanRow.planned_installment_amount, 0),
    sisa_pinjaman: resolvedRemainingPrincipal,
    first_due_period: resolvedFirstDuePeriod,
    monthly_installment:
      toIntRupiah(loanRow.monthly_installment, 0) > 0
        ? toIntRupiah(loanRow.monthly_installment, 0)
        : state.monthly_installment,
    last_installment_amount:
      toIntRupiah(loanRow.last_installment_amount, 0) > 0
        ? toIntRupiah(loanRow.last_installment_amount, 0)
        : state.last_installment_amount,
    paid_terms_count: isUnapproved ? 0 : state.paid_terms_count,
    paid_principal: isUnapproved ? 0 : state.paid_principal,
    remaining_principal: resolvedRemainingPrincipal,
    next_unpaid_period: resolvedNextUnpaidPeriod,
    closed_at: loanRow.closed_at ?? state.closed_at,
    closed_reason: loanRow.closed_reason ?? state.closed_reason,
    payment_history_json:
      typeof loanRow.payment_history_json === 'string' && loanRow.payment_history_json.trim()
        ? loanRow.payment_history_json
        : JSON.stringify(state.payment_history),
    monthly_summary_json:
      typeof loanRow.monthly_summary_json === 'string' && loanRow.monthly_summary_json.trim()
        ? loanRow.monthly_summary_json
        : JSON.stringify(state.monthly_summary),
    yearly_summary_json:
      typeof loanRow.yearly_summary_json === 'string' && loanRow.yearly_summary_json.trim()
        ? loanRow.yearly_summary_json
        : JSON.stringify(state.yearly_summary),
    payment_history: state.payment_history,
    monthly_summary: state.monthly_summary,
    yearly_summary: state.yearly_summary,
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
      master_thp: toIntRupiah(loanRow.member_master_thp, 0),
      take_home_pay: toIntRupiah(loanRow.member_take_home_pay, 0),
      angsuran_lain_lain: toIntRupiah(loanRow.member_angsuran_lain_lain, 0),
      bank_account_number: loanRow.member_bank_account_number,
    },
    loan_types: loanRow.loan_type_id
      ? {
          id: loanRow.loan_type_id,
          code: loanRow.lt_code ?? resolvedTypeCode,
          name: loanRow.lt_name ?? '',
          financing_scheme: loanRow.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          default_markup_percent: Number(loanRow.lt_default_markup_percent ?? 0),
          max_duration_months: Number(loanRow.lt_max_duration_months ?? 24),
        }
      : {
          id: '',
          code: resolvedTypeCode,
          name: resolvedTypeCode,
          financing_scheme: 'CASH_ZERO_INTEREST',
          default_markup_percent: 0,
          max_duration_months: 24,
        },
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
      payment_history: state.payment_history,
      monthly_summary: state.monthly_summary,
      yearly_summary: state.yearly_summary,
      closed_reason: formattedLoan.closed_reason,
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
};

/**
 * DELETE /api/loans/:id
 * Menghapus akad pending/draft/rejected atau akad active tanpa histori pembayaran (koreksi admin),
 * menghapus entri cash_flow terkait, dan mem-bump sync_versions('active_loans') tanpa menyentuh tabel jadwal fisik.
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
  const deletableStatuses = new Set([
    'pending',
    'rejected',
    'draft',
    'ditolak',
    'cancelled',
    'active',
  ]);

  const state = hydrateLoanEngineState(existing as unknown as LoanD1Row);
  const hasPaymentHistory =
    state.payment_history.length > 0 ||
    Math.max(0, Number(existing.paid_terms_count ?? 0)) > 0 ||
    toIntRupiah(existing.paid_principal, 0) > 0;

  if (!deletableStatuses.has(statusLower) || hasPaymentHistory) {
    return jsonResponse(
      {
        error: hasPaymentHistory
          ? 'Pinjaman tidak dapat dihapus karena sudah memiliki riwayat pembayaran angsuran.'
          : `Pinjaman berstatus '${String(existing.status)}' tidak dapat dihapus. Hanya pengajuan pending/draft/rejected atau akad active tanpa histori pembayaran yang diizinkan.`,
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
    context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(id),
    context.env.DB.prepare('DELETE FROM loans WHERE id = ?').bind(id),
    buildBumpActiveLoansSyncStmt(context.env.DB),
  ]);

  const deletedCfChanges = Number(batchResults[0]?.meta?.changes ?? 0);
  const isStrictlyUnapprovedZeroImpact =
    UNAPPROVED_LOAN_STATUSES.has(statusLower) &&
    !hasPaymentHistory &&
    deletedCfChanges === 0 &&
    !asOptionalDateString(existing.disbursed_at) &&
    !asOptionalDateString(existing.approved_at);

  if (!isStrictlyUnapprovedZeroImpact) {
    await markFiscalMonthDirtySafe(context.env.DB, oldEffDate);
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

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

  const existing = await context.env.DB.prepare(
    `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
     FROM loans l
     LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
     WHERE l.id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<LoanD1Row>();

  if (!existing) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  const prevState = hydrateLoanEngineState(existing);
  const principalAmount = prevState.principal_amount;
  const tenorMonths = prevState.tenor_months;
  const oldStatusLower = String(existing.status || '').trim().toLowerCase();

  const updates = new Map<string, unknown>();

  let nextStatusLower = oldStatusLower;
  if (body.status !== undefined) {
    const rawStatus =
      typeof body.status === 'string' ? body.status.trim().toLowerCase() : '';
    if (!rawStatus || !VALID_LOAN_STATUSES.has(rawStatus)) {
      return jsonResponse(
        { error: `Status pinjaman '${String(body.status)}' tidak valid.` },
        400
      );
    }
    nextStatusLower = rawStatus;
    updates.set('status', rawStatus);
  }

  let nextLoanTypeCode =
    String(existing.loan_type_code ?? existing.lt_code ?? prevState.loan_type_code ?? 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  if (body.loan_type_code !== undefined) {
    if (typeof body.loan_type_code !== 'string' || !body.loan_type_code.trim()) {
      return jsonResponse({ error: 'loan_type_code harus berupa teks non-kosong.' }, 400);
    }
    nextLoanTypeCode = body.loan_type_code.trim().toUpperCase();
    updates.set('loan_type_code', nextLoanTypeCode);
  }

  if (nextStatusLower === 'active' && (oldStatusLower !== 'active' || body.loan_type_code !== undefined)) {
    const conflict = await checkActiveSameTypeLoan(
      context.env.DB,
      existing.member_id,
      nextLoanTypeCode,
      id
    );
    if (conflict) {
      return jsonResponse(
        {
          error: `Anggota sudah memiliki pinjaman aktif jenis ${nextLoanTypeCode} (${conflict.loan_number || conflict.id}).`,
        },
        409
      );
    }
  }

  const remainingRaw =
    body.remaining_principal !== undefined ? body.remaining_principal : body.sisa_pinjaman;
  let nextRemaining = prevState.remaining_principal;
  const hasExplicitRemaining = remainingRaw !== undefined;

  if (hasExplicitRemaining) {
    const parsedRemaining = Number(remainingRaw);
    if (
      remainingRaw === null ||
      remainingRaw === '' ||
      typeof remainingRaw === 'boolean' ||
      !Number.isFinite(parsedRemaining) ||
      parsedRemaining < 0
    ) {
      return jsonResponse(
        { error: 'Nilai remaining_principal / sisa_pinjaman harus berupa angka >= 0.' },
        400
      );
    }
    nextRemaining = toIntRupiah(parsedRemaining, 0);
    const nextPaid = Math.max(0, principalAmount - nextRemaining);
    updates.set('remaining_principal', nextRemaining);
    updates.set('sisa_pinjaman', nextRemaining);
    updates.set('paid_principal', nextPaid);
  }

  let nextMonthlyInstallment = prevState.monthly_installment;
  let nextLastInstallment = prevState.last_installment_amount;
  let scheduleShapeChanged = false;

  if (body.monthly_installment !== undefined) {
    const parsedMonthly = Number(body.monthly_installment);
    if (
      body.monthly_installment === null ||
      body.monthly_installment === '' ||
      typeof body.monthly_installment === 'boolean' ||
      !Number.isFinite(parsedMonthly) ||
      parsedMonthly <= 0
    ) {
      return jsonResponse(
        { error: 'monthly_installment harus berupa angka bulat > 0.' },
        400
      );
    }
    nextMonthlyInstallment = toIntRupiah(parsedMonthly, 0);
    if (tenorMonths > 1 && nextMonthlyInstallment * (tenorMonths - 1) > principalAmount) {
      return jsonResponse(
        {
          error: `monthly_installment * (${tenorMonths - 1}) tidak boleh melebihi pokok pinjaman (Rp ${principalAmount.toLocaleString('id-ID')}).`,
        },
        400
      );
    }
    if (body.last_installment_amount === undefined) {
      nextLastInstallment =
        tenorMonths === 1
          ? nextMonthlyInstallment
          : Math.max(0, principalAmount - nextMonthlyInstallment * (tenorMonths - 1));
    }
    updates.set('monthly_installment', nextMonthlyInstallment);
    updates.set('last_installment_amount', nextLastInstallment);
    updates.set('monthly_target', nextMonthlyInstallment);
    updates.set('planned_installment_amount', nextMonthlyInstallment);
    scheduleShapeChanged = true;
  }

  if (body.last_installment_amount !== undefined) {
    const parsedLast = Number(body.last_installment_amount);
    if (
      body.last_installment_amount === null ||
      body.last_installment_amount === '' ||
      typeof body.last_installment_amount === 'boolean' ||
      !Number.isFinite(parsedLast) ||
      parsedLast < 0
    ) {
      return jsonResponse(
        { error: 'last_installment_amount harus berupa angka >= 0.' },
        400
      );
    }
    nextLastInstallment = toIntRupiah(parsedLast, 0);
    updates.set('last_installment_amount', nextLastInstallment);
    scheduleShapeChanged = true;
  }

  let nextFirstDuePeriod = prevState.first_due_period;
  if (body.first_due_period !== undefined) {
    const rawPeriod =
      typeof body.first_due_period === 'string' ? body.first_due_period.trim() : '';
    if (!isValidPeriodKey(rawPeriod)) {
      return jsonResponse(
        { error: 'first_due_period harus berformat YYYY-MM.' },
        400
      );
    }
    nextFirstDuePeriod = rawPeriod;
    updates.set('first_due_period', rawPeriod);
    scheduleShapeChanged = true;
  }

  if (body.next_unpaid_period !== undefined) {
    if (body.next_unpaid_period === null || body.next_unpaid_period === '') {
      updates.set('next_unpaid_period', null);
    } else if (
      typeof body.next_unpaid_period === 'string' &&
      isValidPeriodKey(body.next_unpaid_period.trim())
    ) {
      updates.set('next_unpaid_period', body.next_unpaid_period.trim());
    } else {
      return jsonResponse(
        { error: 'next_unpaid_period harus berformat YYYY-MM atau null.' },
        400
      );
    }
  } else if (body.first_due_period !== undefined && !PAID_LOAN_STATUSES.has(nextStatusLower)) {
    const derivedNextUnpaid =
      nextRemaining <= 0
        ? null
        : addMonthsToPeriod(
            nextFirstDuePeriod,
            Math.min(Math.max(0, tenorMonths - 1), prevState.paid_terms_count)
          );
    updates.set('next_unpaid_period', derivedNextUnpaid);
  }

  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') {
      return jsonResponse({ error: 'Format notes harus berupa string atau null.' }, 400);
    }
    updates.set('notes', body.notes === null ? null : body.notes.trim() || null);
  }

  if (body.purpose !== undefined) {
    if (body.purpose !== null && typeof body.purpose !== 'string') {
      return jsonResponse({ error: 'Format purpose harus berupa string atau null.' }, 400);
    }
    updates.set('purpose', body.purpose === null ? null : body.purpose.trim() || null);
  }

  if (body.item_description !== undefined) {
    if (body.item_description !== null && typeof body.item_description !== 'string') {
      return jsonResponse(
        { error: 'Format item_description harus berupa string atau null.' },
        400
      );
    }
    updates.set(
      'item_description',
      body.item_description === null ? null : body.item_description.trim() || null
    );
  }

  if (body.closed_at !== undefined) {
    if (body.closed_at === null || body.closed_at === '') {
      updates.set('closed_at', null);
    } else if (typeof body.closed_at === 'string' && isValidIsoDate(body.closed_at.trim().slice(0, 10))) {
      updates.set('closed_at', body.closed_at.trim().slice(0, 10));
    } else {
      return jsonResponse({ error: 'Format closed_at harus YYYY-MM-DD atau null.' }, 400);
    }
  }

  if (body.closed_reason !== undefined) {
    if (body.closed_reason !== null && typeof body.closed_reason !== 'string') {
      return jsonResponse({ error: 'Format closed_reason harus string atau null.' }, 400);
    }
    updates.set(
      'closed_reason',
      body.closed_reason === null ? null : body.closed_reason.trim() || null
    );
  }

  if (updates.size === 0) {
    return jsonResponse(
      {
        error:
          'Tidak ada field yang diperbarui. Field yang didukung: status, sisa_pinjaman, remaining_principal, monthly_installment, last_installment_amount, first_due_period, next_unpaid_period, notes, purpose, item_description, loan_type_code.',
      },
      400
    );
  }

  if (PAID_LOAN_STATUSES.has(nextStatusLower)) {
    nextRemaining = 0;
    if (!updates.has('remaining_principal')) updates.set('remaining_principal', 0);
    if (!updates.has('sisa_pinjaman')) updates.set('sisa_pinjaman', 0);
    if (!updates.has('next_unpaid_period')) updates.set('next_unpaid_period', null);
    if (!updates.has('closed_at')) {
      updates.set('closed_at', existing.closed_at || getTodayJakartaIso());
    }
    if (!updates.has('closed_reason')) {
      updates.set('closed_reason', existing.closed_reason || 'LUNAS_NORMAL');
    }
  } else if (nextStatusLower === 'active') {
    if (!updates.has('closed_at')) updates.set('closed_at', null);
    if (!updates.has('closed_reason')) updates.set('closed_reason', null);
    if (!updates.has('next_unpaid_period') && !existing.next_unpaid_period && nextRemaining > 0) {
      updates.set(
        'next_unpaid_period',
        addMonthsToPeriod(
          nextFirstDuePeriod,
          Math.min(Math.max(0, tenorMonths - 1), prevState.paid_terms_count)
        )
      );
    }
  }

  if (scheduleShapeChanged && prevState.principal_amount > 0 && !UNAPPROVED_LOAN_STATUSES.has(nextStatusLower)) {
    const rebuilt = rebuildLoanSummaries({
      ...prevState,
      loan_type_code: nextLoanTypeCode,
      first_due_period: nextFirstDuePeriod,
      monthly_installment: nextMonthlyInstallment,
      last_installment_amount: nextLastInstallment,
    });
    updates.set('monthly_summary_json', JSON.stringify(rebuilt.monthly_summary));
    updates.set('yearly_summary_json', JSON.stringify(rebuilt.yearly_summary));
    if (!hasExplicitRemaining && !PAID_LOAN_STATUSES.has(nextStatusLower)) {
      updates.set('paid_terms_count', rebuilt.paid_terms_count);
      updates.set('paid_principal', rebuilt.paid_principal);
      updates.set('remaining_principal', rebuilt.remaining_principal);
      updates.set('sisa_pinjaman', rebuilt.remaining_principal);
      if (!updates.has('next_unpaid_period')) {
        updates.set('next_unpaid_period', rebuilt.next_unpaid_period);
      }
    }
  }

  const nowIso = new Date().toISOString();
  updates.set('updated_at', nowIso);

  const setClauses: string[] = [];
  const bindParams: unknown[] = [];
  for (const [col, val] of updates.entries()) {
    setClauses.push(`${col} = ?`);
    bindParams.push(val);
  }
  bindParams.push(id);

  const oldEffDate = pickEarliestDate(
    asOptionalDateString(existing.transaction_date),
    asOptionalDateString(existing.disbursed_at),
    asOptionalDateString(existing.start_date),
    asOptionalDateString(existing.created_at)
  );

  const shouldBumpActiveLoans =
    RUNNING_LOAN_STATUSES.has(oldStatusLower) || RUNNING_LOAN_STATUSES.has(nextStatusLower);

  const updateStmt = context.env.DB.prepare(
    `UPDATE loans SET ${setClauses.join(', ')} WHERE id = ?`
  ).bind(...bindParams);

  if (shouldBumpActiveLoans) {
    await context.env.DB.batch([
      updateStmt,
      buildBumpActiveLoansSyncStmt(context.env.DB),
    ]);
  } else {
    await updateStmt.run();
  }

  await safeRecalculateDashboardMetrics(context.env.DB);

  const updated = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  const finalStatusLower = String(updated?.status ?? existing.status ?? '')
    .trim()
    .toLowerCase();
  const wasCounted = !UNAPPROVED_LOAN_STATUSES.has(oldStatusLower);
  const isNowCounted = !UNAPPROVED_LOAN_STATUSES.has(finalStatusLower);

  const newEffDate =
    pickEarliestDate(
      asOptionalDateString(updated?.transaction_date),
      asOptionalDateString(updated?.disbursed_at),
      asOptionalDateString(updated?.start_date),
      asOptionalDateString(updated?.created_at)
    ) || oldEffDate;

  const statusChanged = finalStatusLower !== oldStatusLower;
  const sisaChanged =
    hasExplicitRemaining &&
    toIntRupiah(updated?.sisa_pinjaman, 0) !== toIntRupiah(existing.sisa_pinjaman, 0);
  const dateChanged = newEffDate !== oldEffDate;
  const notesChanged =
    body.notes !== undefined &&
    String(updated?.notes ?? '') !== String(existing.notes ?? '');

  if (
    (wasCounted || isNowCounted) &&
    (statusChanged || sisaChanged || dateChanged || notesChanged || scheduleShapeChanged)
  ) {
    await markFiscalMonthDirtySafe(
      context.env.DB,
      pickEarliestDate(oldEffDate, newEffDate),
      nowIso
    );
  }

  return jsonResponse({ success: true, loan: updated }, 200);
}

/**
 * PATCH /api/loans/:id
 * Memperbarui data Engine 1 dan administratif pinjaman secara aman tanpa menulis tabel jadwal fisik.
 */
export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdateLoan(context);
};

/**
 * PUT /api/loans/:id
 * Alias PATCH /api/loans/:id untuk pembaruan pinjaman Engine 1.
 */
export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdateLoan(context);
};
