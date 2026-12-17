import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  isValidPeriodKey,
  type LoanPaymentKind,
} from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  normalizeSatker,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildVirtualRepaymentsForLoan,
  hydrateLoanEngineState,
  type LoanD1Row,
  type VirtualLoanRepaymentApiRow,
  type VirtualLoanScheduleApiRow,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface MatrixLoanRow extends LoanD1Row {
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

export interface Engine1MatrixMonthCell {
  scheduleId: string;
  termNumber: number;
  period: string;
  targetAmount: number;
  paidAmount: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID';
  paidDate: string | null;
  paymentRef: string | null;
  kind: LoanPaymentKind | null;
}

function extractCutoffDateFromNotes(loans: Array<{ notes?: string | null }>): string | null {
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
 * GET /api/loans/matrix?year=YYYY&search=...&include_paid=true|false&include_paid_off=true|false&satker=...&loan_type=...&loan_type_code=...&unpaid_before=...
 * Memproyeksikan matriks pinjaman tahunan langsung dari 1 baris `loans` Mesin 1 + kolom JSON + jadwal virtual
 * tanpa menyentuh tabel jadwal fisik ataupun log audit.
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
  const yearPrefix = `${year}-`;

  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();
  const includePaidRaw = (
    url.searchParams.get('include_paid_off') ||
    url.searchParams.get('include_paid') ||
    ''
  )
    .trim()
    .toLowerCase();
  const includePaid = includePaidRaw === 'true' || includePaidRaw === '1';
  const satker = normalizeSatker(url.searchParams.get('satker'));
  const loanTypeFilter = (
    url.searchParams.get('loan_type_id') ||
    url.searchParams.get('loan_type') ||
    ''
  ).trim();
  const loanTypeCodeFilter = (url.searchParams.get('loan_type_code') || '')
    .trim()
    .toUpperCase();
  const unpaidBeforeRaw = (url.searchParams.get('unpaid_before') || '').trim();
  const unpaidBeforeIsFullDate = /^\d{4}-\d{2}-\d{2}$/.test(unpaidBeforeRaw);
  const unpaidBeforePeriod =
    unpaidBeforeRaw.length >= 7 && isValidPeriodKey(unpaidBeforeRaw.slice(0, 7))
      ? unpaidBeforeRaw.slice(0, 7)
      : '';

  const whereClauses: string[] = [
    "l.status NOT IN ('draft', 'DRAFT', 'pending', 'PENDING', 'rejected', 'REJECTED', 'ditolak', 'DITOLAK', 'cancelled', 'CANCELLED')",
  ];
  const bindParams: unknown[] = [];

  if (satker) {
    whereClauses.push("UPPER(TRIM(COALESCE(a.satker, ''))) = ?");
    bindParams.push(satker);
  }

  if (loanTypeFilter) {
    whereClauses.push(
      "(l.loan_type_id = ? OR UPPER(COALESCE(NULLIF(l.loan_type_code, ''), lt.code, '')) = ?)"
    );
    bindParams.push(loanTypeFilter, loanTypeFilter.toUpperCase());
  }

  if (loanTypeCodeFilter) {
    whereClauses.push("UPPER(COALESCE(NULLIF(l.loan_type_code, ''), lt.code, '')) = ?");
    bindParams.push(loanTypeCodeFilter);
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
      `(l.status IN ('active', 'ACTIVE', 'approved', 'APPROVED', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED')
        OR COALESCE(l.remaining_principal, 0) > 0
        OR COALESCE(l.sisa_pinjaman, 0) > 0)`
    );
  }

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

  const loansRes = await env.DB.prepare(
    `SELECT
       l.*,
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
    .all<MatrixLoanRow>();

  const rawLoans = loansRes.results ?? [];
  const loans: Array<Record<string, unknown>> = [];
  const matrix: Array<Record<string, unknown>> = [];
  const schedules: VirtualLoanScheduleApiRow[] = [];
  const repayments: VirtualLoanRepaymentApiRow[] = [];
  const includedRawLoans: MatrixLoanRow[] = [];

  for (const row of rawLoans) {
    const state = hydrateLoanEngineState(row);
    const virtualRows = generateVirtualLoanSchedule(state);

    const virtualScheduleApiRows: VirtualLoanScheduleApiRow[] = [];
    const months: Record<string, Engine1MatrixMonthCell> = {};
    let hasUnpaidBeforeMatch = !unpaidBeforeRaw;

    if (unpaidBeforeRaw) {
      if (state.status === 'ACTIVE' && state.remaining_principal > 0) {
        if (!unpaidBeforeIsFullDate && unpaidBeforePeriod && state.next_unpaid_period) {
          if (state.next_unpaid_period < unpaidBeforePeriod) {
            hasUnpaidBeforeMatch = true;
          }
        }
      }
    }

    for (const v of virtualRows) {
      const dueYear = Number(v.due_period.slice(0, 4));
      const dueMonth = Number(v.due_period.slice(5, 7));
      const dueDate = getEffectivePeriodDateIso(dueYear, dueMonth);
      const scheduleId = formatVirtualLoanScheduleId(row.id, v.term_number);

      virtualScheduleApiRows.push({
        id: scheduleId,
        loan_id: row.id,
        period_number: v.term_number,
        term_number: v.term_number,
        due_date: dueDate,
        due_period: v.due_period,
        target_amount: v.target_amount,
        principal_portion: v.target_amount,
        margin_portion: 0,
        paid_amount: v.paid_amount,
        status: v.status === 'PAID' ? 'paid' : 'unpaid',
        paid_at: v.payment_date,
        payment_ref: v.payment_ref,
        payment_kind: v.payment_kind,
      });

      const cellStatus: 'PAID' | 'PARTIAL' | 'UNPAID' =
        v.status === 'PAID'
          ? 'PAID'
          : v.paid_amount > 0 && v.paid_amount < v.target_amount
            ? 'PARTIAL'
            : 'UNPAID';

      if (unpaidBeforeRaw && !hasUnpaidBeforeMatch && (cellStatus === 'UNPAID' || cellStatus === 'PARTIAL')) {
        if (unpaidBeforeIsFullDate) {
          if (dueDate < unpaidBeforeRaw) {
            hasUnpaidBeforeMatch = true;
          }
        } else if (unpaidBeforePeriod && v.due_period < unpaidBeforePeriod) {
          hasUnpaidBeforeMatch = true;
        }
      }

      if (v.due_period.startsWith(yearPrefix)) {
        const monthKey = v.due_period.slice(5, 7);
        months[monthKey] = {
          scheduleId,
          termNumber: v.term_number,
          period: v.due_period,
          targetAmount: v.target_amount,
          paidAmount: v.paid_amount,
          status: cellStatus,
          paidDate: v.payment_date,
          paymentRef: v.payment_ref,
          kind: v.payment_kind,
        };
      }
    }

    if (unpaidBeforeRaw && !hasUnpaidBeforeMatch) {
      continue;
    }

    includedRawLoans.push(row);
    schedules.push(...virtualScheduleApiRows);
    const virtualRepayments = buildVirtualRepaymentsForLoan(row);
    repayments.push(...virtualRepayments);

    const resolvedTypeCode =
      String(row.loan_type_code ?? row.lt_code ?? state.loan_type_code ?? 'REGULER')
        .trim()
        .toUpperCase() || 'REGULER';

    const paymentHistoryJson =
      typeof row.payment_history_json === 'string' && row.payment_history_json.trim()
        ? row.payment_history_json
        : JSON.stringify(state.payment_history);
    const monthlySummaryJson =
      typeof row.monthly_summary_json === 'string' && row.monthly_summary_json.trim()
        ? row.monthly_summary_json
        : JSON.stringify(state.monthly_summary);
    const yearlySummaryJson =
      typeof row.yearly_summary_json === 'string' && row.yearly_summary_json.trim()
        ? row.yearly_summary_json
        : JSON.stringify(state.yearly_summary);

    const formattedLoan = {
      id: row.id,
      loan_number: row.loan_number,
      member_id: row.member_id,
      loan_type_id: row.loan_type_id,
      loan_type_code: resolvedTypeCode,
      refinanced_loan_id: row.refinanced_loan_id,
      topup_settlement_amount: toIntRupiah(row.topup_settlement_amount, 0),
      purpose: row.purpose,
      item_description: row.item_description,
      amount: toIntRupiah(row.amount, 0),
      principal_amount: toIntRupiah(row.principal_amount, 0),
      cost_price: toIntRupiah(row.cost_price, 0),
      markup_amount: toIntRupiah(row.markup_amount, 0),
      tenor: Number(row.tenor ?? 1),
      agreed_tenor_months: Number(row.agreed_tenor_months ?? 1),
      monthly_target: toIntRupiah(row.monthly_target, 0),
      planned_installment_amount: toIntRupiah(row.planned_installment_amount, 0),
      sisa_pinjaman: state.remaining_principal,
      first_due_period: row.first_due_period ?? state.first_due_period,
      monthly_installment:
        toIntRupiah(row.monthly_installment, 0) > 0
          ? toIntRupiah(row.monthly_installment, 0)
          : state.monthly_installment,
      last_installment_amount:
        toIntRupiah(row.last_installment_amount, 0) > 0
          ? toIntRupiah(row.last_installment_amount, 0)
          : state.last_installment_amount,
      paid_terms_count: state.paid_terms_count,
      paid_principal: state.paid_principal,
      remaining_principal: state.remaining_principal,
      next_unpaid_period: state.next_unpaid_period,
      closed_at: row.closed_at ?? state.closed_at,
      closed_reason: row.closed_reason ?? state.closed_reason,
      payment_history_json: paymentHistoryJson,
      monthly_summary_json: monthlySummaryJson,
      yearly_summary_json: yearlySummaryJson,
      payment_history: state.payment_history,
      monthly_summary: state.monthly_summary,
      yearly_summary: state.yearly_summary,
      months,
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
            code: row.lt_code ?? resolvedTypeCode,
            name: row.lt_name ?? '',
            financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
            default_markup_percent: Number(row.lt_default_markup_percent ?? 0),
          }
        : {
            id: '',
            code: resolvedTypeCode,
            name: resolvedTypeCode,
            financing_scheme: 'CASH_ZERO_INTEREST',
            default_markup_percent: 0,
          },
    };

    loans.push(formattedLoan);
    matrix.push({
      loanId: row.id,
      loanNumber: row.loan_number,
      memberId: row.member_id,
      nrp: row.member_nrp,
      nama: row.member_nama,
      satker: row.member_satker,
      loan_type_code: resolvedTypeCode,
      first_due_period: formattedLoan.first_due_period,
      monthly_installment: formattedLoan.monthly_installment,
      last_installment_amount: formattedLoan.last_installment_amount,
      paid_terms_count: formattedLoan.paid_terms_count,
      paid_principal: formattedLoan.paid_principal,
      remaining_principal: formattedLoan.remaining_principal,
      next_unpaid_period: formattedLoan.next_unpaid_period,
      closed_reason: formattedLoan.closed_reason,
      payment_history_json: paymentHistoryJson,
      monthly_summary_json: monthlySummaryJson,
      yearly_summary_json: yearlySummaryJson,
      months,
    });
  }

  const cutoffDate = extractCutoffDateFromNotes(includedRawLoans);

  return jsonResponse(
    {
      year,
      loans,
      schedules,
      repayments,
      matrix,
      cutoffDate,
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
};
