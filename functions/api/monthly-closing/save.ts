import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import { calculateMonthlySnapshotD1, type MonthlyClosingSnapshotD1 } from './preview';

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
               monthly_shopping = excluded.monthly_shopping,
               ytd_shopping = excluded.ytd_shopping,
               monthly_loan_margin = excluded.monthly_loan_margin,
               ytd_loan_margin = excluded.ytd_loan_margin,
               updated_at = excluded.updated_at`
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

    for (const targetArchive of subsequentRes.results ?? []) {
      const targetMonth = toIntRupiah(targetArchive.period_month, 0);
      if (targetMonth < 1 || targetMonth > 12) continue;

      const nextSnap = await calculateMonthlySnapshotD1(env.DB, fiscalYear, targetMonth);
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

  return jsonResponse(
    {
      closing: savedClosing,
      snapshot: effectiveSnapshot,
      cascadedMonths,
    },
    200
  );
};
