import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { markFiscalMonthDirtySafe } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';
import {
  calculateMonthlySnapshotD1,
  type MonthlyClosingPreloadedDatasets,
  type MonthlyClosingSnapshotD1,
} from './preview';

const MONTH_NAMES_ID = [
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

function getMonthNameId(month: number): string {
  return MONTH_NAMES_ID[month - 1] || `Bulan ${month}`;
}

interface ArchiveMinutesInput {
  minutesNumber: string | null;
  meetingDate: string | null;
  attendees: string | null;
  evaluationNotes: string | null;
}

async function persistClosingSnapshot(
  db: D1Database,
  snapshot: MonthlyClosingSnapshotD1,
  minutes: ArchiveMinutesInput,
  approvedByUserId: string
): Promise<Record<string, unknown>> {
  const nowIso = new Date().toISOString();
  const closingId = crypto.randomUUID();

  await db
    .prepare(
      `INSERT INTO monthly_closings (
         id, fiscal_year, period_month, cutoff_date,
         opening_cash_balance, monthly_cash_in, monthly_cash_out, closing_cash_balance,
         total_savings_balance, savings_pokok, savings_wajib, savings_belanja, savings_lebaran,
         active_loan_count, total_loan_receivable, total_store_credit_receivable,
         total_failed_debit_receivable, inventory_valuation, unpaid_supplier_debt,
         shu_accrued_payable,
         total_assets, total_liabilities, initial_capital_and_reserves, total_equity, total_passiva,
         monthly_revenue, monthly_cogs, monthly_financing_margin, monthly_opname_impact,
         monthly_opex, monthly_net_shu,
         ytd_revenue, ytd_cogs, ytd_financing_margin, ytd_opname_impact, ytd_opex, ytd_net_shu,
         minutes_number, meeting_date, attendees, evaluation_notes,
         approved_by, approved_at, updated_at
       ) VALUES (
         ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?,
         ?, ?, ?,
         ?,
         ?, ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?,
         ?, ?, ?, ?, ?, ?,
         ?, ?, ?, ?,
         ?, ?, ?
       )
       ON CONFLICT (fiscal_year, period_month) DO UPDATE SET
         cutoff_date = excluded.cutoff_date,
         opening_cash_balance = excluded.opening_cash_balance,
         monthly_cash_in = excluded.monthly_cash_in,
         monthly_cash_out = excluded.monthly_cash_out,
         closing_cash_balance = excluded.closing_cash_balance,
         total_savings_balance = excluded.total_savings_balance,
         savings_pokok = excluded.savings_pokok,
         savings_wajib = excluded.savings_wajib,
         savings_belanja = excluded.savings_belanja,
         savings_lebaran = excluded.savings_lebaran,
         active_loan_count = excluded.active_loan_count,
         total_loan_receivable = excluded.total_loan_receivable,
         total_store_credit_receivable = excluded.total_store_credit_receivable,
         total_failed_debit_receivable = excluded.total_failed_debit_receivable,
         inventory_valuation = excluded.inventory_valuation,
         unpaid_supplier_debt = excluded.unpaid_supplier_debt,
         shu_accrued_payable = excluded.shu_accrued_payable,
         total_assets = excluded.total_assets,
         total_liabilities = excluded.total_liabilities,
         initial_capital_and_reserves = excluded.initial_capital_and_reserves,
         total_equity = excluded.total_equity,
         total_passiva = excluded.total_passiva,
         monthly_revenue = excluded.monthly_revenue,
         monthly_cogs = excluded.monthly_cogs,
         monthly_financing_margin = excluded.monthly_financing_margin,
         monthly_opname_impact = excluded.monthly_opname_impact,
         monthly_opex = excluded.monthly_opex,
         monthly_net_shu = excluded.monthly_net_shu,
         ytd_revenue = excluded.ytd_revenue,
         ytd_cogs = excluded.ytd_cogs,
         ytd_financing_margin = excluded.ytd_financing_margin,
         ytd_opname_impact = excluded.ytd_opname_impact,
         ytd_opex = excluded.ytd_opex,
         ytd_net_shu = excluded.ytd_net_shu,
         minutes_number = excluded.minutes_number,
         meeting_date = excluded.meeting_date,
         attendees = excluded.attendees,
         evaluation_notes = excluded.evaluation_notes,
         approved_by = excluded.approved_by,
         approved_at = excluded.approved_at,
         updated_at = excluded.updated_at`
    )
    .bind(
      closingId,
      snapshot.fiscalYear,
      snapshot.periodMonth,
      snapshot.cutoffDate,
      snapshot.openingCashBalance,
      snapshot.monthlyCashIn,
      snapshot.monthlyCashOut,
      snapshot.closingCashBalance,
      snapshot.totalSavingsBalance,
      snapshot.savingsPokok,
      snapshot.savingsWajib,
      snapshot.savingsBelanja,
      snapshot.savingsLebaran,
      snapshot.activeLoanCount,
      snapshot.totalLoanReceivable,
      snapshot.totalStoreCreditReceivable,
      snapshot.totalFailedDebitReceivable,
      snapshot.inventoryValuation,
      snapshot.unpaidSupplierDebt,
      snapshot.shuAccruedPayable,
      snapshot.totalAssets,
      snapshot.totalLiabilities,
      snapshot.initialCapitalAndReserves,
      snapshot.totalEquity,
      snapshot.totalPassiva,
      snapshot.monthlyRevenue,
      snapshot.monthlyCogs,
      snapshot.monthlyFinancingMargin,
      snapshot.monthlyOpnameImpact,
      snapshot.monthlyOpex,
      snapshot.monthlyNetShu,
      snapshot.ytdRevenue,
      snapshot.ytdCogs,
      snapshot.ytdFinancingMargin,
      snapshot.ytdOpnameImpact,
      snapshot.ytdOpex,
      snapshot.ytdNetShu,
      minutes.minutesNumber,
      minutes.meetingDate,
      minutes.attendees,
      minutes.evaluationNotes,
      approvedByUserId,
      nowIso,
      nowIso
    )
    .run();

  const savedClosing = await db
    .prepare('SELECT * FROM monthly_closings WHERE fiscal_year = ? AND period_month = ? LIMIT 1')
    .bind(snapshot.fiscalYear, snapshot.periodMonth)
    .first<Record<string, unknown>>();

  const savedId = savedClosing ? String(savedClosing.id) : closingId;
  const statements: D1PreparedStatement[] = [];

  if (snapshot.memberSummaries.length === 0) {
    statements.push(
      db
        .prepare('DELETE FROM monthly_member_summaries WHERE fiscal_year = ? AND period_month = ?')
        .bind(snapshot.fiscalYear, snapshot.periodMonth)
    );
  } else {
    const validMemberIds = new Set(snapshot.memberSummaries.map((m) => m.memberId));

    const existingMmsRes = await db
      .prepare('SELECT member_id FROM monthly_member_summaries WHERE fiscal_year = ? AND period_month = ?')
      .bind(snapshot.fiscalYear, snapshot.periodMonth)
      .all<{ member_id: string }>();

    for (const existingRow of existingMmsRes.results ?? []) {
      if (existingRow.member_id && !validMemberIds.has(existingRow.member_id)) {
        statements.push(
          db
            .prepare(
              'DELETE FROM monthly_member_summaries WHERE fiscal_year = ? AND period_month = ? AND member_id = ?'
            )
            .bind(snapshot.fiscalYear, snapshot.periodMonth, existingRow.member_id)
        );
      }
    }

    for (const m of snapshot.memberSummaries) {
      statements.push(
        db
          .prepare(
            `INSERT INTO monthly_member_summaries (
               id, monthly_closing_id, fiscal_year, period_month,
               member_id, member_nrp, member_name, member_status, member_status_snapshot,
               opening_pokok, in_pokok, out_pokok, closing_pokok,
               opening_wajib, in_wajib, out_wajib, closing_wajib,
               opening_belanja, in_belanja, out_belanja, closing_belanja,
               opening_lebaran, in_lebaran, out_lebaran, closing_lebaran,
               closing_savings_total,
               opening_loan, new_loan, paid_loan, closing_loan,
               opening_store_credit, new_store_credit, paid_store_credit, closing_store_credit,
               opening_failed_debit, new_failed_debit, paid_failed_debit, closing_failed_debit,
               closing_sisa_kliring,
               monthly_shopping, ytd_shopping, monthly_loan_margin, ytd_loan_margin,
               created_at, updated_at
             ) VALUES (
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?,
               ?, ?, ?, ?,
               ?, ?
             )
             ON CONFLICT (fiscal_year, period_month, member_id) DO UPDATE SET
               monthly_closing_id = excluded.monthly_closing_id,
               member_nrp = excluded.member_nrp,
               member_name = excluded.member_name,
               member_status = excluded.member_status,
               member_status_snapshot = excluded.member_status_snapshot,
               opening_pokok = excluded.opening_pokok,
               in_pokok = excluded.in_pokok,
               out_pokok = excluded.out_pokok,
               closing_pokok = excluded.closing_pokok,
               opening_wajib = excluded.opening_wajib,
               in_wajib = excluded.in_wajib,
               out_wajib = excluded.out_wajib,
               closing_wajib = excluded.closing_wajib,
               opening_belanja = excluded.opening_belanja,
               in_belanja = excluded.in_belanja,
               out_belanja = excluded.out_belanja,
               closing_belanja = excluded.closing_belanja,
               opening_lebaran = excluded.opening_lebaran,
               in_lebaran = excluded.in_lebaran,
               out_lebaran = excluded.out_lebaran,
               closing_lebaran = excluded.closing_lebaran,
               closing_savings_total = excluded.closing_savings_total,
               opening_loan = excluded.opening_loan,
               new_loan = excluded.new_loan,
               paid_loan = excluded.paid_loan,
               closing_loan = excluded.closing_loan,
               opening_store_credit = excluded.opening_store_credit,
               new_store_credit = excluded.new_store_credit,
               paid_store_credit = excluded.paid_store_credit,
               closing_store_credit = excluded.closing_store_credit,
               opening_failed_debit = excluded.opening_failed_debit,
               new_failed_debit = excluded.new_failed_debit,
               paid_failed_debit = excluded.paid_failed_debit,
               closing_failed_debit = excluded.closing_failed_debit,
               closing_sisa_kliring = excluded.closing_sisa_kliring,
               monthly_shopping = excluded.monthly_shopping,
               ytd_shopping = excluded.ytd_shopping,
               monthly_loan_margin = excluded.monthly_loan_margin,
               ytd_loan_margin = excluded.ytd_loan_margin,
               updated_at = excluded.updated_at
             WHERE monthly_member_summaries.monthly_closing_id IS NOT excluded.monthly_closing_id
               OR monthly_member_summaries.member_nrp IS NOT excluded.member_nrp
               OR monthly_member_summaries.member_name IS NOT excluded.member_name
               OR monthly_member_summaries.member_status IS NOT excluded.member_status
               OR monthly_member_summaries.member_status_snapshot IS NOT excluded.member_status_snapshot
               OR monthly_member_summaries.opening_pokok IS NOT excluded.opening_pokok
               OR monthly_member_summaries.in_pokok IS NOT excluded.in_pokok
               OR monthly_member_summaries.out_pokok IS NOT excluded.out_pokok
               OR monthly_member_summaries.closing_pokok IS NOT excluded.closing_pokok
               OR monthly_member_summaries.opening_wajib IS NOT excluded.opening_wajib
               OR monthly_member_summaries.in_wajib IS NOT excluded.in_wajib
               OR monthly_member_summaries.out_wajib IS NOT excluded.out_wajib
               OR monthly_member_summaries.closing_wajib IS NOT excluded.closing_wajib
               OR monthly_member_summaries.opening_belanja IS NOT excluded.opening_belanja
               OR monthly_member_summaries.in_belanja IS NOT excluded.in_belanja
               OR monthly_member_summaries.out_belanja IS NOT excluded.out_belanja
               OR monthly_member_summaries.closing_belanja IS NOT excluded.closing_belanja
               OR monthly_member_summaries.opening_lebaran IS NOT excluded.opening_lebaran
               OR monthly_member_summaries.in_lebaran IS NOT excluded.in_lebaran
               OR monthly_member_summaries.out_lebaran IS NOT excluded.out_lebaran
               OR monthly_member_summaries.closing_lebaran IS NOT excluded.closing_lebaran
               OR monthly_member_summaries.closing_savings_total IS NOT excluded.closing_savings_total
               OR monthly_member_summaries.opening_loan IS NOT excluded.opening_loan
               OR monthly_member_summaries.new_loan IS NOT excluded.new_loan
               OR monthly_member_summaries.paid_loan IS NOT excluded.paid_loan
               OR monthly_member_summaries.closing_loan IS NOT excluded.closing_loan
               OR monthly_member_summaries.opening_store_credit IS NOT excluded.opening_store_credit
               OR monthly_member_summaries.new_store_credit IS NOT excluded.new_store_credit
               OR monthly_member_summaries.paid_store_credit IS NOT excluded.paid_store_credit
               OR monthly_member_summaries.closing_store_credit IS NOT excluded.closing_store_credit
               OR monthly_member_summaries.opening_failed_debit IS NOT excluded.opening_failed_debit
               OR monthly_member_summaries.new_failed_debit IS NOT excluded.new_failed_debit
               OR monthly_member_summaries.paid_failed_debit IS NOT excluded.paid_failed_debit
               OR monthly_member_summaries.closing_failed_debit IS NOT excluded.closing_failed_debit
               OR monthly_member_summaries.closing_sisa_kliring IS NOT excluded.closing_sisa_kliring
               OR monthly_member_summaries.monthly_shopping IS NOT excluded.monthly_shopping
               OR monthly_member_summaries.ytd_shopping IS NOT excluded.ytd_shopping
               OR monthly_member_summaries.monthly_loan_margin IS NOT excluded.monthly_loan_margin
               OR monthly_member_summaries.ytd_loan_margin IS NOT excluded.ytd_loan_margin`
          )
          .bind(
            crypto.randomUUID(),
            savedId,
            snapshot.fiscalYear,
            snapshot.periodMonth,
            m.memberId,
            m.memberNrp,
            m.memberName,
            m.memberStatus,
            m.memberStatus,
            m.openingPokok,
            m.inPokok,
            m.outPokok,
            m.closingPokok,
            m.openingWajib,
            m.inWajib,
            m.outWajib,
            m.closingWajib,
            m.openingBelanja,
            m.inBelanja,
            m.outBelanja,
            m.closingBelanja,
            m.openingLebaran,
            m.inLebaran,
            m.outLebaran,
            m.closingLebaran,
            m.closingSavingsTotal,
            m.openingLoan,
            m.newLoan,
            m.paidLoan,
            m.closingLoan,
            m.openingStoreCredit,
            m.newStoreCredit,
            m.paidStoreCredit,
            m.closingStoreCredit,
            m.openingFailedDebit,
            m.newFailedDebit,
            m.paidFailedDebit,
            m.closingFailedDebit,
            m.closingSisaKliring,
            m.monthlyShopping,
            m.ytdShopping,
            m.monthlyLoanMargin,
            m.ytdLoanMargin,
            nowIso,
            nowIso
          )
      );
    }
  }

  await executeChunkedBatch(db, statements, 40);

  return savedClosing ?? { id: savedId, fiscal_year: snapshot.fiscalYear, period_month: snapshot.periodMonth };
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const snapObj =
    body.snapshot && typeof body.snapshot === 'object' && !Array.isArray(body.snapshot)
      ? (body.snapshot as Record<string, unknown>)
      : null;

  const fiscalYear = Math.trunc(
    Number(body.fiscalYear ?? body.year ?? snapObj?.fiscalYear ?? snapObj?.fiscal_year)
  );
  const periodMonth = Math.trunc(
    Number(body.periodMonth ?? body.month ?? snapObj?.periodMonth ?? snapObj?.period_month)
  );

  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    return jsonResponse({ error: 'fiscalYear tidak valid (wajib 2000-2100).' }, 400);
  }
  if (!Number.isInteger(periodMonth) || periodMonth < 1 || periodMonth > 12) {
    return jsonResponse({ error: 'periodMonth tidak valid (wajib 1-12).' }, 400);
  }

  const skipCascade = Boolean(body.skipCascade);

  // Validasi urutan berjenjang M-1 -> M
  if (periodMonth > 1 && !skipCascade) {
    const existingMonthsRes = await env.DB.prepare(
      'SELECT period_month FROM monthly_closings WHERE fiscal_year = ?'
    )
      .bind(fiscalYear)
      .all<{ period_month: number }>();

    const approvedMonths = new Set(
      (existingMonthsRes.results ?? []).map((r) => toIntRupiah(r.period_month, 0))
    );
    if (!approvedMonths.has(periodMonth - 1)) {
      return jsonResponse(
        {
          error: `Harap sahkan Rekap Akhir Bulan ${getMonthNameId(periodMonth - 1)} terlebih dahulu agar estafet saldo awal berurutan.`,
        },
        400
      );
    }
  }

  const normalizeOptionalStr = (val: unknown): string | null => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim();
    return trimmed ? trimmed : null;
  };

  const minutes: ArchiveMinutesInput = {
    minutesNumber: normalizeOptionalStr(body.minutesNumber ?? body.minutes_number),
    meetingDate: normalizeOptionalStr(body.meetingDate ?? body.meeting_date),
    attendees: normalizeOptionalStr(body.attendees),
    evaluationNotes: normalizeOptionalStr(body.evaluationNotes ?? body.evaluation_notes),
  };

  // Hitung snapshot otoritatif server-side (tidak menulis apa pun ke audit_logs)
  const effectiveSnapshot = await calculateMonthlySnapshotD1(env.DB, fiscalYear, periodMonth);
  const savedClosing = await persistClosingSnapshot(
    env.DB,
    effectiveSnapshot,
    minutes,
    data.user.id
  );

  // Soft Archive Cascade Refresh (M+1..12) sambil mempertahankan notulensi masing-masing bulan
  const cascadedMonths: number[] = [];
  if (!skipCascade) {
    const subsequentRes = await env.DB.prepare(
      `SELECT period_month, minutes_number, meeting_date, attendees, evaluation_notes
       FROM monthly_closings
       WHERE fiscal_year = ? AND period_month > ?
       ORDER BY period_month ASC`
    )
      .bind(fiscalYear, periodMonth)
      .all<{
        period_month: number;
        minutes_number: string | null;
        meeting_date: string | null;
        attendees: string | null;
        evaluation_notes: string | null;
      }>();

    const subsequentTargets = subsequentRes.results ?? [];
    if (subsequentTargets.length > 0) {
      // Pre-load dataset bersama 1x di luar loop cascade (0 query ulang penuh per bulan!)
      const [
        anggotaRes,
        memberSettlementsRes,
        clearanceLogsRes,
        depositTypesRes,
        memberDepositsRes,
        loansRes,
        loanTypesRes,
        productsRes,
        flexibleCreditsRes,
        closedYearClosingsRes,
        clearanceCfAllRes,
      ] = await Promise.all([
        env.DB.prepare(
          `SELECT id, nrp, nama, satker, nomor_referensi, status, membership_status, tgl_keluar_anggota, updated_at
           FROM anggota`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['anggota']>[number]>(),
        env.DB.prepare(
          `SELECT member_id, settlement_date, settlement_type, residual_credit_id
           FROM member_settlements`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['memberSettlements']>[number]>(),
        env.DB.prepare('SELECT anggota_id, created_at FROM member_clearance_logs').all<
          NonNullable<MonthlyClosingPreloadedDatasets['clearanceLogs']>[number]
        >(),
        env.DB.prepare('SELECT id, code, name FROM deposit_types').all<
          NonNullable<MonthlyClosingPreloadedDatasets['depositTypes']>[number]
        >(),
        env.DB.prepare(
          `SELECT id, member_id, deposit_type_id, deposit_type_code, balance,
                  monthly_summary_json, yearly_summary_json, status, is_terminated, created_at
           FROM member_deposits`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['memberDeposits']>[number]>(),
        env.DB.prepare(
          `SELECT id, loan_number, member_id, loan_type_id, loan_type_code, amount, principal_amount,
                  sisa_pinjaman, status, disbursed_at, start_date, approved_at, transaction_date,
                  created_at, cost_price, markup_amount, notes,
                  remaining_principal, paid_principal, closed_at, closed_reason,
                  payment_history_json, monthly_summary_json, yearly_summary_json
           FROM loans`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['loans']>[number]>(),
        env.DB.prepare('SELECT id, code, name FROM loan_types').all<
          NonNullable<MonthlyClosingPreloadedDatasets['loanTypes']>[number]
        >(),
        env.DB.prepare('SELECT id, buy_price, stock, is_active FROM products').all<
          NonNullable<MonthlyClosingPreloadedDatasets['products']>[number]
        >(),
        env.DB.prepare(
          `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                  remaining_balance, status, additions_json, installments_json, opened_date, closed_at
           FROM flexible_credits`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['flexibleCredits']>[number]>(),
        env.DB.prepare(
          `SELECT id, fiscal_year, closing_date, shu_accrued_payable, status
           FROM fiscal_year_closings
           WHERE UPPER(COALESCE(status, 'CLOSED')) = 'CLOSED'`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['closedYearClosings']>[number]>(),
        env.DB.prepare(
          `SELECT id, transaction_date, created_at, description, category, reference_id
           FROM cash_flow
           WHERE category = 'KLIRING_ANGGOTA_KELUAR'`
        ).all<NonNullable<MonthlyClosingPreloadedDatasets['clearanceCfAll']>[number]>(),
      ]);

      const preloaded: MonthlyClosingPreloadedDatasets = {
        anggota: anggotaRes.results ?? [],
        memberSettlements: memberSettlementsRes.results ?? [],
        clearanceLogs: clearanceLogsRes.results ?? [],
        depositTypes: depositTypesRes.results ?? [],
        memberDeposits: memberDepositsRes.results ?? [],
        loans: loansRes.results ?? [],
        loanTypes: loanTypesRes.results ?? [],
        products: productsRes.results ?? [],
        flexibleCredits: flexibleCreditsRes.results ?? [],
        closedYearClosings: closedYearClosingsRes.results ?? [],
        clearanceCfAll: clearanceCfAllRes.results ?? [],
      };

      for (const targetArchive of subsequentTargets) {
        const targetMonth = toIntRupiah(targetArchive.period_month, 0);
        if (targetMonth < 1 || targetMonth > 12) continue;

        const nextSnap = await calculateMonthlySnapshotD1(env.DB, fiscalYear, targetMonth, {
          preloaded,
        });
        await persistClosingSnapshot(
          env.DB,
          nextSnap,
          {
            minutesNumber: targetArchive.minutes_number ?? null,
            meetingDate: targetArchive.meeting_date ?? null,
            attendees: targetArchive.attendees ?? null,
            evaluationNotes: targetArchive.evaluation_notes ?? null,
          },
          data.user.id
        );
        cascadedMonths.push(targetMonth);
      }
    }
  }

  await markFiscalMonthDirtySafe(
    env.DB,
    `${fiscalYear}-${String(periodMonth).padStart(2, '0')}-01`
  );

  return jsonResponse(
    {
      closing: savedClosing,
      snapshot: effectiveSnapshot,
      cascadedMonths,
    },
    200
  );
};
