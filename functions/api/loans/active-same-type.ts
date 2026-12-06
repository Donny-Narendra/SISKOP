import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

const ID_MONTH_NAMES = [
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

interface ActiveLoanRow {
  id: string;
  loan_number: string | null;
  principal_amount: number;
  amount: number;
  tenor: number;
  agreed_tenor_months: number;
  monthly_target: number;
  planned_installment_amount: number;
  sisa_pinjaman: number;
  status: string;
}

interface ScheduleRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: string;
}

function extractYearMonth(dueDate: unknown): { year: number; month: number } | null {
  if (typeof dueDate !== 'string') return null;
  const m = dueDate.trim().match(/^(\d{4})-(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

/**
 * GET /api/loans/active-same-type?member_id=...&loan_type_id=...
 * Mengembalikan ringkasan kewajiban pinjaman sejenis yang masih berjalan untuk validasi top-up/rollover.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const loanTypeId = (url.searchParams.get('loan_type_id') || '').trim();

  if (!memberId || !loanTypeId) {
    return jsonResponse(
      { error: 'Parameter member_id dan loan_type_id wajib diisi.' },
      400
    );
  }

  const loansRes = await env.DB.prepare(
    `SELECT id, loan_number, principal_amount, amount, tenor, agreed_tenor_months,
            monthly_target, planned_installment_amount, sisa_pinjaman, status
     FROM loans
     WHERE member_id = ?
       AND loan_type_id = ?
       AND LOWER(status) IN ('active', 'approved', 'berjalan', 'disbursed')
     ORDER BY created_at ASC`
  )
    .bind(memberId, loanTypeId)
    .all<ActiveLoanRow>();

  const runningLoans = loansRes.results ?? [];
  if (runningLoans.length === 0) {
    return jsonResponse({ summary: null }, 200);
  }

  const schedulesRes = await env.DB.prepare(
    `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount, ls.paid_amount, ls.status
     FROM loan_schedules ls
     WHERE ls.loan_id IN (
       SELECT id FROM loans
       WHERE member_id = ?
         AND loan_type_id = ?
         AND LOWER(status) IN ('active', 'approved', 'berjalan', 'disbursed')
     )
     ORDER BY ls.due_date ASC, ls.period_number ASC`
  )
    .bind(memberId, loanTypeId)
    .all<ScheduleRow>();

  const allSchedulesByLoan = new Map<string, ScheduleRow[]>();
  for (const sch of schedulesRes.results ?? []) {
    const arr = allSchedulesByLoan.get(sch.loan_id) ?? [];
    arr.push(sch);
    allSchedulesByLoan.set(sch.loan_id, arr);
  }

  const activeLoansWithBalance: ActiveLoanRow[] = [];
  const unpaidSchedulesAll: ScheduleRow[] = [];
  let remainingBalance = 0;
  let oldMonthlyInstallment = 0;

  for (const loan of runningLoans) {
    const loanSchedules = allSchedulesByLoan.get(loan.id) ?? [];
    let loanRemaining = 0;
    const loanUnpaid: ScheduleRow[] = [];

    if (loanSchedules.length > 0) {
      for (const sch of loanSchedules) {
        const targetAmt = toIntRupiah(sch.target_amount, 0);
        const paidAmt = toIntRupiah(sch.paid_amount, 0);
        const deficit = Math.max(0, targetAmt - paidAmt);
        const isPaidStatus = String(sch.status || '').trim().toLowerCase() === 'paid';
        if (!isPaidStatus || deficit > 0) {
          loanUnpaid.push(sch);
          loanRemaining += deficit;
        }
      }
    } else {
      loanRemaining = Math.max(
        0,
        toIntRupiah(loan.sisa_pinjaman ?? loan.principal_amount ?? loan.amount, 0)
      );
    }

    if (loanRemaining <= 0) {
      continue;
    }

    activeLoansWithBalance.push(loan);
    unpaidSchedulesAll.push(...loanUnpaid);
    remainingBalance += loanRemaining;

    const firstUnpaidTarget = loanUnpaid[0] ? toIntRupiah(loanUnpaid[0].target_amount, 0) : 0;
    const rawMonthly =
      toIntRupiah(loan.monthly_target, 0) ||
      toIntRupiah(loan.planned_installment_amount, 0) ||
      firstUnpaidTarget;
    oldMonthlyInstallment += rawMonthly;
  }

  if (activeLoansWithBalance.length === 0 || remainingBalance <= 0) {
    return jsonResponse({ summary: null }, 200);
  }

  unpaidSchedulesAll.sort((a, b) => {
    const dateCmp = String(a.due_date || '').localeCompare(String(b.due_date || ''));
    if (dateCmp !== 0) return dateCmp;
    return Number(a.period_number ?? 0) - Number(b.period_number ?? 0);
  });

  const earliestUnpaid = unpaidSchedulesAll[0] ?? null;
  const earliestYm = earliestUnpaid ? extractYearMonth(earliestUnpaid.due_date) : null;
  const earliestUnpaidDueDate = earliestUnpaid?.due_date ?? null;
  const earliestUnpaidPeriodLabel = earliestYm
    ? `${ID_MONTH_NAMES[earliestYm.month - 1]} ${earliestYm.year}`
    : null;
  const minAllowedDateIso = earliestYm
    ? `${earliestYm.year}-${String(earliestYm.month).padStart(2, '0')}-01`
    : null;
  const minAllowedDateLabel = earliestYm
    ? `01 ${ID_MONTH_NAMES[earliestYm.month - 1]} ${earliestYm.year}`
    : null;

  const loanIds = activeLoansWithBalance.map((l) => l.id);
  const loanCodes = activeLoansWithBalance.map((l) => String(l.loan_number || l.id));

  return jsonResponse(
    {
      summary: {
        hasActiveLoan: true,
        loanId: loanIds[0],
        loanCode: loanCodes[0],
        loanIds,
        loanCodes,
        remainingBalance,
        unpaidCount: unpaidSchedulesAll.length,
        oldMonthlyInstallment,
        earliestUnpaidDueDate,
        earliestUnpaidPeriodLabel,
        minAllowedDateIso,
        minAllowedDateLabel,
      },
    },
    200
  );
};
