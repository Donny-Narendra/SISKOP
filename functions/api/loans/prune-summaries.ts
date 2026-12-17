import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody } from '../../lib/d1Helpers';
import { pruneArchivedLoanMonthlySummaryInD1 } from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface YearSummaryAggRow {
  yr: string;
  active_count: number | null;
  paid_count: number | null;
  prunable_count: number | null;
}

function parseArchiveYearInput(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d{4}$/.test(trimmed)) return null;
    return Number.parseInt(trimmed, 10);
  }
  return null;
}

/**
 * GET /api/loans/prune-summaries
 * Mengembalikan daftar ringkasan per tahun akad pinjaman untuk mengecek tahun arsip yang layak di-prune
 * (`eligible: active_count === 0 && paid_count > 0`) dengan 1 query agregasi ringan (tanpa N+1).
 */
export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const aggRes = await context.env.DB.prepare(
    `SELECT
       substr(COALESCE(disbursed_at, approved_at, transaction_date, created_at), 1, 4) AS yr,
       SUM(
         CASE
           WHEN status IN ('active', 'ACTIVE', 'approved', 'APPROVED', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED')
           THEN 1
           ELSE 0
         END
       ) AS active_count,
       SUM(
         CASE
           WHEN status IN ('paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED')
           THEN 1
           ELSE 0
         END
       ) AS paid_count,
       SUM(
         CASE
           WHEN status IN ('paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED')
            AND COALESCE(monthly_summary_json, '{}') != '{}'
           THEN 1
           ELSE 0
         END
       ) AS prunable_count
     FROM loans
     WHERE substr(COALESCE(disbursed_at, approved_at, transaction_date, created_at), 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
     GROUP BY yr
     ORDER BY yr DESC`
  ).all<YearSummaryAggRow>();

  const years = (aggRes.results ?? [])
    .map((row) => {
      const year = Number.parseInt(String(row.yr || ''), 10);
      const activeCount = Math.max(0, Math.trunc(Number(row.active_count ?? 0) || 0));
      const paidCount = Math.max(0, Math.trunc(Number(row.paid_count ?? 0) || 0));
      const prunableCount = Math.max(0, Math.trunc(Number(row.prunable_count ?? 0) || 0));
      return {
        year,
        active_count: activeCount,
        paid_count: paidCount,
        prunable_count: prunableCount,
        eligible: activeCount === 0 && paidCount > 0,
      };
    })
    .filter((entry) => Number.isInteger(entry.year) && entry.year >= 2000 && entry.year <= 2100);

  return jsonResponse({ success: true, years }, 200, { 'Cache-Control': 'no-store' });
};

/**
 * POST /api/loans/prune-summaries
 * Meringkas `monthly_summary_json` untuk tahun arsip pinjaman yang sudah 100% PAID (`activeLoansInYear === 0`).
 * Tetap mempertahankan `yearly_summary_json` dan `payment_history_json` secara utuh.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const year = parseArchiveYearInput(body.year);
  if (year === null || year < 2000 || year > 2100) {
    return jsonResponse(
      { error: 'Parameter year wajib berupa bilangan bulat tahun 4 digit antara 2000 dan 2100.' },
      400
    );
  }

  const currentYear = Number.parseInt(getTodayJakartaIso().slice(0, 4), 10);
  if (Number.isInteger(currentYear) && year > currentYear) {
    return jsonResponse(
      { error: `Tahun ${year} merupakan tahun mendatang dan tidak dapat diringkas.` },
      400
    );
  }

  const result = await pruneArchivedLoanMonthlySummaryInD1(context.env.DB, year);

  if (result.blocked) {
    return jsonResponse(
      {
        error: `Masih terdapat ${result.activeLoansInYear} pinjaman ACTIVE pada tahun ${year}; ringkas arsip hanya diizinkan jika seluruh pinjaman tahun tersebut sudah PAID.`,
        blocked: true,
        year,
        activeLoansInYear: result.activeLoansInYear,
      },
      409
    );
  }

  return jsonResponse(
    {
      success: true,
      year: result.year,
      prunedLoansCount: result.prunedLoansCount,
    },
    200
  );
};
