import type { LoanEngineState } from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import {
  buildVirtualRepaymentsForLoan,
  buildVirtualSchedulesForLoan,
  hydrateLoanEngineState,
  type LoanD1Row,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface PaidOffLoanRow extends LoanD1Row {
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
  member_tanggal_lahir: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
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

interface PruneYearAggRow {
  yr: string;
  active_count: number | null;
  paid_count: number | null;
  prunable_count: number | null;
}

const PAID_OFF_CANDIDATE_WHERE = `
  LOWER(l.status) IN ('paid', 'paid_off', 'completed')
  OR (
    LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
    AND COALESCE(l.principal_amount, l.amount, 0) > 0
    AND COALESCE(l.sisa_pinjaman, 0) <= 0
    AND COALESCE(l.remaining_principal, 0) <= 0
    AND (
      COALESCE(l.paid_principal, 0) >= COALESCE(l.principal_amount, l.amount, 0) - 5
      OR COALESCE(l.paid_terms_count, 0) >= COALESCE(l.agreed_tenor_months, l.tenor, 1)
      OR l.closed_at IS NOT NULL
    )
  )
`;

function extractValidYmd(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function resolveNormalizedClosedReason(
  row: PaidOffLoanRow,
  state: LoanEngineState
): 'TOPUP_SETTLED' | 'KOMPENSASI_KLIRING' | 'PELUNASAN_PENUH' | 'NORMAL_PAID' {
  const rawReason = String(row.closed_reason || state.closed_reason || '')
    .trim()
    .toUpperCase();
  const hasTopupHistory = state.payment_history.some(
    (entry) => entry.kind === 'KOMPENSASI_TOPUP'
  );
  const notesUpper = String(row.notes || '').toUpperCase();

  if (
    rawReason === 'TOPUP_SETTLED' ||
    rawReason === 'KOMPENSASI_TOPUP' ||
    hasTopupHistory ||
    notesUpper.includes('[LUNAS KOMPENSASI]')
  ) {
    return 'TOPUP_SETTLED';
  }
  if (rawReason === 'KOMPENSASI_KLIRING') {
    return 'KOMPENSASI_KLIRING';
  }
  if (rawReason === 'PELUNASAN_PENUH' || rawReason === 'NORMAL_PAID') {
    return rawReason;
  }
  return 'NORMAL_PAID';
}

function resolveClosedAtYmd(row: PaidOffLoanRow, state: LoanEngineState): string | null {
  const explicit = extractValidYmd(row.closed_at) ?? extractValidYmd(state.closed_at);
  if (explicit) return explicit;

  let latestHistoryYmd: string | null = null;
  for (const entry of state.payment_history) {
    const entryYmd = extractValidYmd(entry.date);
    if (entryYmd && (!latestHistoryYmd || entryYmd > latestHistoryYmd)) {
      latestHistoryYmd = entryYmd;
    }
  }
  if (latestHistoryYmd) return latestHistoryYmd;

  return (
    extractValidYmd(row.updated_at) ??
    extractValidYmd(row.disbursed_at) ??
    extractValidYmd(row.approved_at) ??
    extractValidYmd(row.transaction_date) ??
    extractValidYmd(row.created_at) ??
    null
  );
}

/**
 * GET /api/reports/paid-off-loans
 * Mengambil daftar pinjaman lunas langsung dari kolom Engine 1 tabel `loans`
 * (menghasilkan jadwal virtual & riwayat pembayaran dari JSON tanpa menyentuh `loan_schedules` / `loan_repayments`),
 * sekaligus menyajikan `closed_reason` dan `eligiblePruneYears` untuk arsip laporan.
 */
export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const [loansRes, loanTypesRes, pruneAggRes] = await Promise.all([
    env.DB.prepare(
      `SELECT
         l.id, l.loan_number, l.member_id, l.loan_type_id, l.loan_type_code,
         l.refinanced_loan_id, l.topup_settlement_amount, l.purpose, l.item_description,
         l.amount, l.principal_amount, l.cost_price, l.markup_amount,
         l.tenor, l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
         l.sisa_pinjaman, l.status, l.start_date, l.transaction_date, l.disbursed_at,
         l.approved_by, l.approved_at, l.applied_at, l.notes, l.created_at, l.updated_at,
         l.first_due_period, l.monthly_installment, l.last_installment_amount,
         l.paid_terms_count, l.paid_principal, l.remaining_principal, l.next_unpaid_period,
         l.closed_at, l.closed_reason,
         l.payment_history_json, l.monthly_summary_json, l.yearly_summary_json,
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
       ORDER BY COALESCE(l.closed_at, l.updated_at, l.created_at) DESC, l.created_at DESC`
    ).all<PaidOffLoanRow>(),
    env.DB.prepare(
      `SELECT id, code, name, financing_scheme, max_duration_months, default_markup_percent, is_active
       FROM loan_types
       ORDER BY name ASC, code ASC`
    ).all<LoanTypeRow>(),
    env.DB.prepare(
      `SELECT
         substr(COALESCE(disbursed_at, approved_at, transaction_date, created_at), 1, 4) AS yr,
         SUM(
           CASE
             WHEN LOWER(COALESCE(status, '')) IN ('active', 'approved', 'berjalan', 'disbursed')
             THEN 1
             ELSE 0
           END
         ) AS active_count,
         SUM(
           CASE
             WHEN LOWER(COALESCE(status, '')) IN ('paid', 'paid_off', 'completed')
             THEN 1
             ELSE 0
           END
         ) AS paid_count,
         SUM(
           CASE
             WHEN LOWER(COALESCE(status, '')) IN ('paid', 'paid_off', 'completed')
              AND COALESCE(monthly_summary_json, '{}') != '{}'
             THEN 1
             ELSE 0
           END
         ) AS prunable_count
       FROM loans
       WHERE substr(COALESCE(disbursed_at, approved_at, transaction_date, created_at), 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
       GROUP BY yr
       ORDER BY yr DESC`
    ).all<PruneYearAggRow>(),
  ]);

  const loans = (loansRes.results ?? []).map((row) => {
    const state = hydrateLoanEngineState(row);
    const closedReason = resolveNormalizedClosedReason(row, state);
    const closedAtYmd = resolveClosedAtYmd(row, state);
    const closedPeriod = closedAtYmd ? closedAtYmd.slice(0, 7) : null;
    const closedYear = closedAtYmd ? Number.parseInt(closedAtYmd.slice(0, 4), 10) : null;

    const statusLower = String(row.status || '').trim().toLowerCase();
    const isExplicitPaid =
      statusLower === 'paid' || statusLower === 'paid_off' || statusLower === 'completed';
    const principalAmount = toIntRupiah(row.principal_amount || row.amount || 0, 0);
    const costPrice = Math.max(0, toIntRupiah(row.cost_price, 0));
    const markupAmount = Math.max(0, toIntRupiah(row.markup_amount, 0));
    const loanTypeCode =
      String(row.loan_type_code ?? row.lt_code ?? state.loan_type_code ?? 'REGULER')
        .trim()
        .toUpperCase() || 'REGULER';
    const isGoodsMarkup =
      String(row.lt_financing_scheme || '').toUpperCase() === 'GOODS_MARKUP' ||
      costPrice > 0 ||
      markupAmount > 0 ||
      loanTypeCode === 'PEMBIAYAAN_BARANG' ||
      loanTypeCode === 'GOODS_MARKUP';

    const needsSyntheticSettlement =
      state.payment_history.length === 0 &&
      principalAmount > 0 &&
      (isExplicitPaid || toIntRupiah(row.paid_principal, 0) >= principalAmount - 5);

    const effectiveRowForVirtual: LoanD1Row = needsSyntheticSettlement
      ? {
          ...row,
          payment_history_json: JSON.stringify([
            {
              ref: row.loan_number || row.id,
              date: closedAtYmd || row.transaction_date || '2026-01-01',
              period: (closedAtYmd || row.transaction_date || '2026-01-01').slice(0, 7),
              kind: closedReason === 'TOPUP_SETTLED' ? 'KOMPENSASI_TOPUP' : 'REGULAR',
              from_term: 1,
              to_term: state.tenor_months,
              amount: principalAmount,
              method: closedReason === 'TOPUP_SETTLED' ? 'Kompensasi Top-Up' : 'Pelunasan',
            },
          ]),
        }
      : row;

    const virtualSchedules = buildVirtualSchedulesForLoan(effectiveRowForVirtual).map((s) => ({
      ...s,
      principal_portion: isGoodsMarkup ? null : s.principal_portion,
      margin_portion: isGoodsMarkup ? null : s.margin_portion,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));

    const virtualRepayments = buildVirtualRepaymentsForLoan(effectiveRowForVirtual).map((r) => ({
      ...r,
      principal_portion: isGoodsMarkup ? null : r.principal_portion,
      margin_portion: isGoodsMarkup ? null : r.margin_portion,
      created_by: row.approved_by,
      created_at: r.transaction_date || row.created_at,
    }));

    const resolvedMonthlyInstallment =
      toIntRupiah(row.monthly_installment, 0) > 0
        ? toIntRupiah(row.monthly_installment, 0)
        : state.monthly_installment;
    const resolvedLastInstallment =
      toIntRupiah(row.last_installment_amount, 0) > 0
        ? toIntRupiah(row.last_installment_amount, 0)
        : state.last_installment_amount;
    const resolvedPaidPrincipal =
      toIntRupiah(row.paid_principal, 0) > 0
        ? toIntRupiah(row.paid_principal, 0)
        : state.paid_principal || principalAmount;
    const resolvedPaidTermsCount =
      Math.max(0, Math.trunc(Number(row.paid_terms_count ?? 0) || 0)) ||
      state.paid_terms_count ||
      state.tenor_months;

    return {
      id: row.id,
      loan_number: row.loan_number,
      member_id: row.member_id,
      loan_type_id: row.loan_type_id,
      loan_type_code: loanTypeCode,
      refinanced_loan_id: row.refinanced_loan_id,
      topup_settlement_amount: toIntRupiah(row.topup_settlement_amount, 0),
      purpose: row.purpose,
      item_description: row.item_description,
      amount: toIntRupiah(row.amount, 0),
      principal_amount: principalAmount,
      cost_price: costPrice,
      markup_amount: markupAmount,
      tenor: Number(row.tenor ?? 1),
      agreed_tenor_months: Number(row.agreed_tenor_months ?? row.tenor ?? 1),
      monthly_target: toIntRupiah(row.monthly_target, 0) || resolvedMonthlyInstallment,
      planned_installment_amount:
        toIntRupiah(row.planned_installment_amount, 0) || resolvedMonthlyInstallment,
      monthly_installment: resolvedMonthlyInstallment,
      last_installment_amount: resolvedLastInstallment,
      paid_terms_count: resolvedPaidTermsCount,
      paid_principal: resolvedPaidPrincipal,
      remaining_principal: 0,
      sisa_pinjaman: 0,
      first_due_period: row.first_due_period ?? state.first_due_period,
      next_unpaid_period: row.next_unpaid_period ?? null,
      closed_at: row.closed_at ?? closedAtYmd,
      paid_off_at: row.closed_at ?? closedAtYmd,
      closed_period: closedPeriod,
      closed_year: closedYear,
      closed_reason: closedReason,
      is_topup_settled: closedReason === 'TOPUP_SETTLED',
      payment_history_json:
        typeof row.payment_history_json === 'string' && row.payment_history_json.trim()
          ? row.payment_history_json
          : JSON.stringify(state.payment_history),
      monthly_summary_json:
        typeof row.monthly_summary_json === 'string' && row.monthly_summary_json.trim()
          ? row.monthly_summary_json
          : JSON.stringify(state.monthly_summary),
      yearly_summary_json:
        typeof row.yearly_summary_json === 'string' && row.yearly_summary_json.trim()
          ? row.yearly_summary_json
          : JSON.stringify(state.yearly_summary),
      payment_history: state.payment_history,
      monthly_summary: state.monthly_summary,
      yearly_summary: state.yearly_summary,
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
            code: row.lt_code ?? loanTypeCode,
            name: row.lt_name ?? '',
            financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          }
        : null,
      loan_schedules: virtualSchedules,
      loan_repayments: virtualRepayments,
    };
  });

  const loanTypes = (loanTypesRes.results ?? []).map((lt) => ({
    id: lt.id,
    code: lt.code,
    name: lt.name,
    financing_scheme: lt.financing_scheme,
    max_duration_months: Number(lt.max_duration_months ?? 24),
    default_markup_percent: Number(lt.default_markup_percent ?? 0),
    is_active: Number(lt.is_active) === 1,
  }));

  const pruneYearSummaries = (pruneAggRes.results ?? [])
    .map((agg) => {
      const year = Number.parseInt(String(agg.yr || ''), 10);
      const activeCount = Math.max(0, Math.trunc(Number(agg.active_count ?? 0) || 0));
      const paidCount = Math.max(0, Math.trunc(Number(agg.paid_count ?? 0) || 0));
      const prunableCount = Math.max(0, Math.trunc(Number(agg.prunable_count ?? 0) || 0));
      return {
        year,
        active_count: activeCount,
        paid_count: paidCount,
        prunable_count: prunableCount,
        eligible: activeCount === 0 && paidCount > 0,
      };
    })
    .filter((item) => Number.isInteger(item.year) && item.year >= 2000 && item.year <= 2100);

  const eligiblePruneYears = pruneYearSummaries
    .filter((item) => item.eligible)
    .map((item) => item.year);

  return jsonResponse({ loans, loanTypes, eligiblePruneYears, pruneYearSummaries }, 200);
};
