import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
  resolveRepaymentEffectiveYmd,
} from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface LoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  amount: number;
  principal_amount: number;
  cost_price: number;
  markup_amount: number;
  item_description: string | null;
  sisa_pinjaman: number;
  status: string;
  member_nrp?: string;
  member_nama?: string;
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
}

function isValidYmd(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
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

function formatRupiahPlain(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString('id-ID');
}

function calculateRepaymentPortions(params: {
  amountPaid: number;
  targetAmount: number;
  scheduleMarginPortion?: number | null;
  loanCostPrice?: number | null;
  loanMarkupAmount?: number | null;
  loanTotalAmount?: number | null;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(Number(params.amountPaid) || 0));
  if (paid <= 0) return { principalPortion: 0, marginPortion: 0 };

  const target = Math.max(0, Math.round(Number(params.targetAmount) || 0));
  const schedMargin = Math.max(0, Math.round(Number(params.scheduleMarginPortion || 0)));
  const loanMarkup = Math.max(0, Math.round(Number(params.loanMarkupAmount || 0)));
  const loanTotal = Math.max(
    0,
    Math.round(Number(params.loanTotalAmount || 0)) ||
      Math.round(Number(params.loanCostPrice || 0)) + loanMarkup
  );

  if (target > 0 && paid > target + 5) {
    if (loanMarkup > 0 && loanTotal > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
    if (schedMargin > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * schedMargin) / target));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
  }

  if (schedMargin > 0 && target > 0) {
    const isExactOrFull = paid >= target || Math.abs(target - paid) <= 5;
    const marginPortion = isExactOrFull
      ? Math.min(paid, schedMargin)
      : Math.min(paid, Math.round((paid * schedMargin) / target));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  if (loanMarkup > 0 && loanTotal > 0) {
    const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  return { principalPortion: paid, marginPortion: 0 };
}

class CompactReceiptGenerator {
  private prefixMap = new Map<string, number>();

  async nextForDate(db: D1Database, dateYmd: string): Promise<string> {
    const [yyyy, mm] = dateYmd.split('-');
    const periodPrefix = `KW${yyyy.slice(-2)}${mm}-`;

    let currentMax = this.prefixMap.get(periodPrefix);
    if (currentMax === undefined) {
      const res = await db
        .prepare('SELECT receipt_number FROM loan_repayments WHERE receipt_number LIKE ?')
        .bind(`${periodPrefix}%`)
        .all<{ receipt_number: string | null }>();
      currentMax = 0;
      for (const r of res.results ?? []) {
        const clean = String(r.receipt_number || '').trim().toUpperCase();
        if (clean.startsWith(periodPrefix)) {
          const tail = clean.slice(periodPrefix.length);
          if (/^\d+$/.test(tail)) {
            const num = Number.parseInt(tail, 10);
            if (Number.isFinite(num) && num > currentMax) {
              currentMax = num;
            }
          }
        }
      }
    }

    const nextSeq = currentMax + 1;
    this.prefixMap.set(periodPrefix, nextSeq);
    return `${periodPrefix}${String(nextSeq).padStart(4, '0')}`;
  }
}

function buildInstallmentCashFlowDescription(params: {
  loan: LoanRow;
  periodNumber: number | string;
  principalPortion: number;
  marginPortion: number;
  paymentMethod?: string | null;
  includeMethod?: boolean;
}): string {
  const memberSeg = [params.loan.member_nrp, params.loan.member_nama]
    .filter(Boolean)
    .join(' - ');
  const methodSeg =
    params.includeMethod && params.paymentMethod ? ` [${params.paymentMethod}]` : '';

  if (params.marginPortion > 0) {
    return `Angsuran Pembiayaan Barang (${params.loan.item_description || params.loan.loan_number || 'Barang'}) Bln ke-${params.periodNumber}${memberSeg ? ` — ${memberSeg}` : ''}${methodSeg} | Pokok: Rp ${formatRupiahPlain(params.principalPortion)} | Margin: Rp ${formatRupiahPlain(params.marginPortion)}`;
  }

  return `Angsuran Pinjaman (${params.loan.loan_number || params.loan.id}) Bln ke-${params.periodNumber}${memberSeg ? ` — ${memberSeg}` : ''}${methodSeg}`;
}

async function appendResignCheckStatement(
  db: D1Database,
  statements: D1PreparedStatement[],
  memberId: string,
  excludedLoanId: string,
  isAllPaid: boolean,
  nowIso: string
): Promise<number | null> {
  if (!isAllPaid || !memberId) return null;
  const otherRunning = await db
    .prepare(
      `SELECT id FROM loans
       WHERE member_id = ?
         AND id != ?
         AND LOWER(status) IN ('approved', 'active', 'berjalan', 'disbursed')
       LIMIT 1`
    )
    .bind(memberId, excludedLoanId)
    .first<{ id: string }>();

  if (!otherRunning) {
    statements.push(
      db
        .prepare(
          `UPDATE anggota
           SET membership_status = 'READY_TO_RESIGN', updated_at = ?
           WHERE id = ? AND membership_status = 'PENDING_RESIGNED'`
        )
        .bind(nowIso, memberId)
    );
    return statements.length - 1;
  }

  return null;
}

function computeLoanCompletionState(loan: LoanRow, schedules: ScheduleRow[]) {
  const principalAmount = toIntRupiah(loan.principal_amount || loan.amount, 0);
  const totalTargetAll = schedules.reduce(
    (sum, s) => sum + toIntRupiah(s.target_amount, 0),
    0
  );
  const totalPaidAll = schedules.reduce(
    (sum, s) => sum + toIntRupiah(s.paid_amount, 0),
    0
  );
  const effectivePrincipal = principalAmount > 0 ? principalAmount : totalTargetAll;
  const sisaPinjaman = Math.max(0, effectivePrincipal - totalPaidAll);
  const isAllPaid =
    sisaPinjaman <= 0 ||
    (schedules.length > 0 &&
      schedules.every((s) => {
        const st = String(s.status || '').trim().toLowerCase();
        const paid = toIntRupiah(s.paid_amount, 0);
        const target = toIntRupiah(s.target_amount, 0);
        return st === 'paid' || paid >= target || Math.abs(target - paid) <= 5;
      }));

  return {
    sisaPinjaman: isAllPaid ? 0 : sisaPinjaman,
    isAllPaid,
    newStatus: isAllPaid ? 'paid' : 'active',
  };
}

/**
 * POST /api/loans/repayments
 * Mendukung 4 action:
 * - 'pay'                : pelunasan 1 termin spesifik atau alokasi FIFO
 * - 'bulk_settle'        : pelunasan beberapa schedule_ids pada satu pinjaman
 * - 'matrix_bulk_settle' : centang massal seluruh pinjaman aktif s/d (cutoffYear, cutoffMonth)
 * - 'cancel_payment'     : pembatalan pembayaran 1 termin (uncheck)
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = String(body.action || 'pay').trim().toLowerCase();
  const nowIso = new Date().toISOString();
  const receiptGen = new CompactReceiptGenerator();

  // ==========================================================================
  // 1. ACTION: CANCEL_PAYMENT (UNCHECK DARI GRID MATRIKS)
  // ==========================================================================
  if (action === 'cancel_payment') {
    const scheduleId = String(body.schedule_id ?? body.scheduleId ?? '').trim();
    if (!scheduleId) {
      return jsonResponse({ error: 'schedule_id wajib diisi untuk pembatalan pembayaran.' }, 400);
    }

    const schedule = await env.DB.prepare(
      'SELECT * FROM loan_schedules WHERE id = ? LIMIT 1'
    )
      .bind(scheduleId)
      .first<ScheduleRow>();
    if (!schedule) {
      return jsonResponse({ error: 'Jadwal angsuran tidak ditemukan.' }, 404);
    }

    const loan = await env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
      .bind(schedule.loan_id)
      .first<LoanRow>();
    if (!loan) {
      return jsonResponse({ error: 'Data pinjaman induk tidak ditemukan.' }, 404);
    }

    const [repaymentsRes, allSchedulesRes] = await Promise.all([
      env.DB.prepare(
        `SELECT id, payment_method, period_year, period_month, transaction_date, payment_date, created_at
         FROM loan_repayments
         WHERE schedule_id = ?`
      )
        .bind(scheduleId)
        .all<{
          id: string;
          payment_method: string | null;
          period_year: number | null;
          period_month: number | null;
          transaction_date: string | null;
          payment_date: string | null;
          created_at: string | null;
        }>(),
      env.DB.prepare('SELECT * FROM loan_schedules WHERE loan_id = ? ORDER BY period_number ASC')
        .bind(loan.id)
        .all<ScheduleRow>(),
    ]);

    const repaymentRows = repaymentsRes.results ?? [];
    let cancelledEffDate: string | null = null;
    for (const rep of repaymentRows) {
      cancelledEffDate = pickEarliestDate(
        cancelledEffDate,
        resolveRepaymentEffectiveYmd(rep),
        rep.transaction_date,
        rep.payment_date,
        rep.created_at
      );
    }
    if (!cancelledEffDate) {
      cancelledEffDate = pickEarliestDate(schedule.due_date, getTodayJakartaIso());
    }
    const allSchedules = (allSchedulesRes.results ?? []).map((s) =>
      s.id === scheduleId ? { ...s, paid_amount: 0, status: 'unpaid' } : s
    );

    const { sisaPinjaman } = computeLoanCompletionState(loan, allSchedules);
    const currentStatusLower = String(loan.status || '').trim().toLowerCase();
    const nextLoanStatus = ['paid', 'completed', 'paid_off'].includes(currentStatusLower)
      ? 'active'
      : loan.status;

    const statements: D1PreparedStatement[] = [
      env.DB.prepare('DELETE FROM loan_repayments WHERE schedule_id = ?').bind(scheduleId),
      env.DB.prepare(
        `DELETE FROM cash_flow WHERE direction = 'in' AND reference_id = ?`
      ).bind(scheduleId),
    ];

    for (const rep of repaymentRows) {
      statements.push(
        env.DB.prepare(
          `DELETE FROM cash_flow WHERE direction = 'in' AND reference_id = ?`
        ).bind(rep.id)
      );
    }

    statements.push(
      env.DB.prepare(
        `UPDATE loan_schedules
         SET paid_amount = 0, status = 'unpaid', updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, scheduleId),
      env.DB.prepare(
        `UPDATE loans
         SET sisa_pinjaman = ?, status = ?, updated_at = ?
         WHERE id = ?`
      ).bind(sisaPinjaman, nextLoanStatus, nowIso, loan.id)
    );

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, cancelledEffDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    await executeChunkedBatch(env.DB, statements, 40);
    await safeRecalculateDashboardMetrics(env.DB);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'loan_repayments',
      recordId: scheduleId,
      action: 'CANCEL_LOAN_REPAYMENT',
      oldData: {
        schedule_id: scheduleId,
        loan_id: loan.id,
        previous_paid_amount: schedule.paid_amount,
        deleted_repayment_ids: repaymentRows.map((r) => r.id),
      },
      newData: {
        schedule_id: scheduleId,
        loan_id: loan.id,
        sisa_pinjaman: sisaPinjaman,
        loan_status: nextLoanStatus,
      },
      notes: `Pembatalan pembayaran termin ke-${schedule.period_number} pinjaman ${loan.loan_number || loan.id}`,
    });

    return jsonResponse(
      {
        success: true,
        scheduleId,
        loanId: loan.id,
        sisaPinjaman,
        loanStatus: nextLoanStatus,
        deletedRepaymentsCount: repaymentRows.length,
      },
      200
    );
  }

  // ==========================================================================
  // 2. ACTION: MATRIX_BULK_SETTLE (CENTANG MASSAL MATRIKS S/D PERIODE)
  // ==========================================================================
  if (action === 'matrix_bulk_settle') {
    const todayIso = getTodayJakartaIso();
    const [curY, curM] = todayIso.split('-').map(Number);

    const rawYear = body.cutoff_year ?? body.cutoffYear ?? body.targetYear ?? curY;
    const rawMonth = body.cutoff_month ?? body.cutoffMonth ?? body.targetMonth ?? curM;
    const cutoffYear = Math.trunc(Number(rawYear));
    const cutoffMonth = Math.trunc(Number(rawMonth));

    if (
      !Number.isFinite(cutoffYear) ||
      cutoffYear < 1900 ||
      cutoffYear > 2100 ||
      !Number.isFinite(cutoffMonth) ||
      cutoffMonth < 1 ||
      cutoffMonth > 12
    ) {
      return jsonResponse({ error: 'cutoff_year atau cutoff_month tidak valid.' }, 400);
    }

    const cutoffDateStr = getEffectivePeriodDateIso(cutoffYear, cutoffMonth);
    const startDateStr = `${cutoffYear}-01-01`;
    const restrictToTargetYear = Boolean(
      body.restrict_to_target_year ?? body.restrictToTargetYear
    );
    const recordCashFlow =
      body.record_cash_flow !== false && body.recordCashFlow !== false;
    const paymentMethod =
      String(body.payment_method ?? body.paymentMethod ?? 'POTONG_GAJI').trim() ||
      'POTONG_GAJI';

    const rawLoanIds = Array.isArray(body.loan_ids)
      ? body.loan_ids
      : Array.isArray(body.loanIds)
        ? body.loanIds
        : null;
    const allowedLoanIds =
      rawLoanIds && rawLoanIds.length > 0
        ? new Set(rawLoanIds.map((id) => String(id || '').trim()).filter(Boolean))
        : null;

    const loansRes = await env.DB.prepare(
      `SELECT l.id, l.loan_number, l.member_id, l.amount, l.principal_amount,
              l.cost_price, l.markup_amount, l.item_description, l.sisa_pinjaman, l.status,
              a.nrp AS member_nrp, a.nama AS member_nama,
              a.status AS member_status_legacy, a.membership_status AS member_membership_status
       FROM loans l
       JOIN anggota a ON a.id = l.member_id
       WHERE LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')
       ORDER BY a.nrp ASC, l.created_at ASC`
    ).all<
      LoanRow & { member_status_legacy: string | null; member_membership_status: string | null }
    >();

    let targetLoans = (loansRes.results ?? []).filter((l) => {
      const legacySt = String(l.member_status_legacy || 'aktif').trim().toLowerCase();
      const memSt = String(l.member_membership_status || 'ACTIVE').trim().toUpperCase();
      return (legacySt === 'aktif' || legacySt === 'active') && memSt === 'ACTIVE';
    });

    if (allowedLoanIds) {
      targetLoans = targetLoans.filter((l) => allowedLoanIds.has(l.id));
    }

    const schedulesRes = await env.DB.prepare(
      `SELECT ls.*
       FROM loan_schedules ls
       WHERE ls.loan_id IN (
         SELECT id FROM loans
         WHERE LOWER(status) IN ('active', 'approved', 'berjalan', 'disbursed')
       )
       ORDER BY ls.loan_id ASC, ls.period_number ASC`
    ).all<ScheduleRow>();

    const schedulesByLoan = new Map<string, ScheduleRow[]>();
    for (const s of schedulesRes.results ?? []) {
      const arr = schedulesByLoan.get(s.loan_id) ?? [];
      arr.push(s);
      schedulesByLoan.set(s.loan_id, arr);
    }

    const statements: D1PreparedStatement[] = [];
    const resignStmtIndices: number[] = [];
    let totalInstallmentsPaid = 0;
    let totalAmountCollected = 0;
    let successCount = 0;
    let minTxDate: string | null = null;

    for (const loan of targetLoans) {
      const loanSchedules = (schedulesByLoan.get(loan.id) ?? []).map((s) => ({ ...s }));
      let loanHadChanges = false;

      for (const sched of loanSchedules) {
        if (!sched.due_date) continue;
        const dueDateYmd = String(sched.due_date).slice(0, 10);
        const isDue = restrictToTargetYear
          ? dueDateYmd >= startDateStr && dueDateYmd <= cutoffDateStr
          : dueDateYmd <= cutoffDateStr;
        if (!isDue) continue;

        const targetAmt = toIntRupiah(sched.target_amount, 0);
        const paidAmt = toIntRupiah(sched.paid_amount, 0);
        const isPaid = String(sched.status || '').trim().toLowerCase() === 'paid';
        if (isPaid && paidAmt >= targetAmt) continue;

        const remainingAmt = Math.max(0, targetAmt - paidAmt);
        loanHadChanges = true;
        sched.paid_amount = targetAmt;
        sched.status = 'paid';

        statements.push(
          env.DB.prepare(
            `UPDATE loan_schedules
             SET paid_amount = ?, status = 'paid', updated_at = ?
             WHERE id = ?`
          ).bind(targetAmt, nowIso, sched.id)
        );

        if (remainingAmt > 0) {
          const schedYm = extractYearMonth(sched.due_date) ?? {
            year: cutoffYear,
            month: cutoffMonth,
          };
          const txDate = getEffectivePeriodDateIso(schedYm.year, schedYm.month);
          minTxDate = pickEarliestDate(minTxDate, txDate);
          const portions = calculateRepaymentPortions({
            amountPaid: remainingAmt,
            targetAmount: targetAmt,
            scheduleMarginPortion: sched.margin_portion,
            loanCostPrice: loan.cost_price,
            loanMarkupAmount: loan.markup_amount,
            loanTotalAmount: loan.principal_amount || loan.amount,
          });
          const repaymentId = crypto.randomUUID();
          const receiptNo = await receiptGen.nextForDate(env.DB, txDate);
          const repayNotes = recordCashFlow
            ? `Centang Massal Angsuran s/d Bulan ${cutoffMonth}/${cutoffYear}`
            : `Centang Massal Angsuran s/d Bulan ${cutoffMonth}/${cutoffYear} (Mode Histori / Audit)`;

          statements.push(
            env.DB.prepare(
              `INSERT INTO loan_repayments (
                 id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
                 period_year, period_month, transaction_date, payment_date,
                 payment_method, receipt_number, notes, created_by, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              repaymentId,
              loan.id,
              sched.id,
              remainingAmt,
              portions.principalPortion,
              portions.marginPortion,
              schedYm.year,
              schedYm.month,
              txDate,
              `${txDate}T08:00:00.000Z`,
              paymentMethod,
              receiptNo,
              repayNotes,
              data.user.id,
              nowIso
            )
          );

          if (recordCashFlow) {
            const cfDescription = buildInstallmentCashFlowDescription({
              loan,
              periodNumber: sched.period_number ?? '-',
              principalPortion: portions.principalPortion,
              marginPortion: portions.marginPortion,
            });
            statements.push(
              env.DB.prepare(
                `INSERT INTO cash_flow (
                   id, direction, amount, category, reference_id, description,
                   transaction_date, created_by, created_at
                 ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
              ).bind(
                crypto.randomUUID(),
                remainingAmt,
                repaymentId,
                cfDescription,
                txDate,
                data.user.id,
                nowIso
              )
            );
          }

          totalInstallmentsPaid += 1;
          totalAmountCollected += remainingAmt;
        }
      }

      if (loanHadChanges) {
        const completion = computeLoanCompletionState(loan, loanSchedules);
        statements.push(
          env.DB.prepare(
            `UPDATE loans
             SET status = ?, sisa_pinjaman = ?, updated_at = ?
             WHERE id = ?`
          ).bind(completion.newStatus, completion.sisaPinjaman, nowIso, loan.id)
        );
        const resignIdx = await appendResignCheckStatement(
          env.DB,
          statements,
          loan.member_id,
          loan.id,
          completion.isAllPaid,
          nowIso
        );
        if (resignIdx !== null) {
          resignStmtIndices.push(resignIdx);
        }
      }
      successCount += 1;
    }

    if (statements.length > 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
        env.DB,
        minTxDate ?? cutoffDateStr,
        nowIso
      );
      if (dirtyStmt) {
        statements.push(dirtyStmt);
      }
      const batchResults = await executeChunkedBatch(env.DB, statements, 40);
      if (
        resignStmtIndices.some(
          (idx) => Number(batchResults[idx]?.meta?.changes ?? 0) > 0
        )
      ) {
        await bumpSyncVersion(env.DB, 'anggota');
      }
      await safeRecalculateDashboardMetrics(env.DB);
    }

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'loan_repayments',
      recordId: `matrix-${cutoffDateStr}`,
      action: 'BATCH_MATRIX_SETTLE',
      newData: {
        cutoff_date: cutoffDateStr,
        total_loans: targetLoans.length,
        total_installments_paid: totalInstallmentsPaid,
        total_amount_collected: totalAmountCollected,
        record_cash_flow: recordCashFlow,
      },
      notes: `Centang massal matriks pinjaman s/d ${cutoffMonth}/${cutoffYear} (${totalInstallmentsPaid} termin, Rp ${formatRupiahPlain(totalAmountCollected)})`,
    });

    return jsonResponse(
      {
        success: true,
        totalLoans: targetLoans.length,
        totalSuccess: successCount,
        totalFailed: 0,
        successCount,
        failCount: 0,
        totalInstallmentsPaid,
        totalAmountCollected,
        cutoffDate: cutoffDateStr,
        errors: [],
        errorMessages: [],
      },
      200
    );
  }

  // ==========================================================================
  // 3. ACTION: BULK_SETTLE (PELUNASAN BEBERAPA TERMIN PADA SATU PINJAMAN)
  // ==========================================================================
  if (action === 'bulk_settle') {
    const loanId = String(body.loan_id ?? body.loanId ?? '').trim();
    const rawScheduleIds = Array.isArray(body.schedule_ids)
      ? body.schedule_ids
      : Array.isArray(body.installmentIds)
        ? body.installmentIds
        : [];
    const selectedIds = Array.from(
      new Set(rawScheduleIds.map((id) => String(id || '').trim()).filter(Boolean))
    );

    if (!loanId) {
      return jsonResponse({ error: 'loan_id wajib diisi.' }, 400);
    }
    if (selectedIds.length === 0) {
      return jsonResponse(
        { error: 'Pilih minimal satu termin angsuran (schedule_ids) yang akan dilunasi.' },
        400
      );
    }

    const loan = await env.DB.prepare(
      `SELECT l.id, l.loan_number, l.member_id, l.amount, l.principal_amount,
              l.cost_price, l.markup_amount, l.item_description, l.sisa_pinjaman, l.status,
              a.nrp AS member_nrp, a.nama AS member_nama
       FROM loans l
       JOIN anggota a ON a.id = l.member_id
       WHERE l.id = ?
       LIMIT 1`
    )
      .bind(loanId)
      .first<LoanRow>();

    if (!loan) {
      return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
    }

    const schedulesRes = await env.DB.prepare(
      'SELECT * FROM loan_schedules WHERE loan_id = ? ORDER BY period_number ASC'
    )
      .bind(loanId)
      .all<ScheduleRow>();
    const workingSchedules = (schedulesRes.results ?? []).map((s) => ({ ...s }));
    const selectedSet = new Set(selectedIds);

    const targetSchedules = workingSchedules.filter((s) => {
      if (!selectedSet.has(s.id)) return false;
      const st = String(s.status || '').trim().toLowerCase();
      if (st === 'paid') return false;
      return toIntRupiah(s.target_amount, 0) - toIntRupiah(s.paid_amount, 0) > 0;
    });

    if (targetSchedules.length === 0) {
      return jsonResponse(
        { error: 'Tidak ada termin belum lunas yang dapat dilunasi dari pilihan tersebut.' },
        400
      );
    }

    const paymentMethod =
      String(body.payment_method ?? body.paymentMethod ?? 'Potong Gaji').trim() ||
      'Potong Gaji';
    const recordCashFlow =
      body.record_cash_flow !== false && body.recordCashFlow !== false;
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : recordCashFlow
          ? 'Pelunasan Audit Termin Lampau'
          : 'Pelunasan Histori / Audit';

    const statements: D1PreparedStatement[] = [];
    const details: Array<Record<string, unknown>> = [];
    let settledCount = 0;
    let totalAmount = 0;
    let minEffectiveDate: string | null = null;

    for (const sched of targetSchedules) {
      const targetAmt = toIntRupiah(sched.target_amount, 0);
      const currentPaid = toIntRupiah(sched.paid_amount, 0);
      const remainingAmt = Math.max(0, targetAmt - currentPaid);
      const ym = extractYearMonth(sched.due_date);
      const effectiveDate = ym
        ? getEffectivePeriodDateIso(ym.year, ym.month)
        : getTodayJakartaIso();
      const repayEffDate = resolveRepaymentEffectiveYmd({
        payment_method: paymentMethod,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        transaction_date: effectiveDate,
      });
      minEffectiveDate = pickEarliestDate(minEffectiveDate, effectiveDate, repayEffDate);

      const portions = calculateRepaymentPortions({
        amountPaid: remainingAmt,
        targetAmount: targetAmt,
        scheduleMarginPortion: sched.margin_portion,
        loanCostPrice: loan.cost_price,
        loanMarkupAmount: loan.markup_amount,
        loanTotalAmount: loan.principal_amount || loan.amount,
      });

      sched.paid_amount = targetAmt;
      sched.status = 'paid';

      const repaymentId = crypto.randomUUID();
      const receiptNo = await receiptGen.nextForDate(env.DB, effectiveDate);

      statements.push(
        env.DB.prepare(
          `UPDATE loan_schedules
           SET paid_amount = ?, status = 'paid', updated_at = ?
           WHERE id = ?`
        ).bind(targetAmt, nowIso, sched.id),
        env.DB.prepare(
          `INSERT INTO loan_repayments (
             id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
             period_year, period_month, transaction_date, payment_date,
             payment_method, receipt_number, notes, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          repaymentId,
          loanId,
          sched.id,
          remainingAmt,
          portions.principalPortion,
          portions.marginPortion,
          ym?.year ?? null,
          ym?.month ?? null,
          effectiveDate,
          `${effectiveDate}T08:00:00.000Z`,
          paymentMethod,
          receiptNo,
          notes,
          data.user.id,
          nowIso
        )
      );

      if (recordCashFlow) {
        const cfDescription = buildInstallmentCashFlowDescription({
          loan,
          periodNumber: sched.period_number ?? '-',
          principalPortion: portions.principalPortion,
          marginPortion: portions.marginPortion,
          paymentMethod,
          includeMethod: true,
        });
        statements.push(
          env.DB.prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            remainingAmt,
            repaymentId,
            cfDescription,
            effectiveDate,
            data.user.id,
            nowIso
          )
        );
      }

      details.push({
        scheduleId: sched.id,
        periodNumber: Number(sched.period_number || 0),
        dueDate: String(sched.due_date || ''),
        periodYear: ym?.year ?? null,
        periodMonth: ym?.month ?? null,
        effectiveDate,
        settledAmount: remainingAmt,
        repaymentId,
        receiptNumber: receiptNo,
      });
      settledCount += 1;
      totalAmount += remainingAmt;
    }

    const completion = computeLoanCompletionState(loan, workingSchedules);
    statements.push(
      env.DB.prepare(
        `UPDATE loans
         SET status = ?, sisa_pinjaman = ?, updated_at = ?
         WHERE id = ?`
      ).bind(completion.newStatus, completion.sisaPinjaman, nowIso, loanId)
    );
    const resignIdx = await appendResignCheckStatement(
      env.DB,
      statements,
      loan.member_id,
      loanId,
      completion.isAllPaid,
      nowIso
    );

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minEffectiveDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    const batchResults = await executeChunkedBatch(env.DB, statements, 40);
    if (resignIdx !== null && Number(batchResults[resignIdx]?.meta?.changes ?? 0) > 0) {
      await bumpSyncVersion(env.DB, 'anggota');
    }
    await safeRecalculateDashboardMetrics(env.DB);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'loans',
      recordId: loanId,
      action: 'BULK_AUDIT_SETTLEMENT',
      newData: {
        settled_count: settledCount,
        total_amount: totalAmount,
        is_loan_fully_paid: completion.isAllPaid,
        sisa_pinjaman: completion.sisaPinjaman,
        record_cash_flow: recordCashFlow,
        payment_method: paymentMethod,
        schedule_ids: details.map((d) => d.scheduleId),
      },
      notes,
    });

    return jsonResponse(
      {
        success: true,
        settledCount,
        totalAmount,
        isLoanFullyPaid: completion.isAllPaid,
        sisaPinjaman: completion.sisaPinjaman,
        details,
      },
      200
    );
  }

  // ==========================================================================
  // 4. ACTION: PAY (PELUNASAN SATUAN ATAU FIFO)
  // ==========================================================================
  if (action !== 'pay') {
    return jsonResponse(
      {
        error: `Action '${action}' tidak dikenali. Gunakan pay, bulk_settle, matrix_bulk_settle, atau cancel_payment.`,
      },
      400
    );
  }

  const scheduleId = String(body.schedule_id ?? body.scheduleId ?? '').trim() || null;
  let loanId = String(body.loan_id ?? body.loanId ?? '').trim();

  const explicitDateRaw =
    body.effective_date ?? body.effectiveDate ?? body.transaction_date;
  if (
    explicitDateRaw !== undefined &&
    explicitDateRaw !== null &&
    explicitDateRaw !== '' &&
    !isValidYmd(explicitDateRaw)
  ) {
    return jsonResponse(
      { error: 'Format effective_date / transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
      400
    );
  }
  const explicitEffectiveDate = isValidYmd(explicitDateRaw)
    ? explicitDateRaw.trim()
    : null;

  const paymentMethod =
    String(body.payment_method ?? body.paymentMethod ?? 'tunai').trim() || 'tunai';
  const recordCashFlow =
    body.record_cash_flow !== false && body.recordCashFlow !== false;
  const customReceipt = String(
    body.receipt_number ?? body.receiptNumber ?? body.receiptNo ?? ''
  ).trim();
  const customNotes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  // 4A. Pelunasan Terisolasi pada 1 Jadwal Spesifik (`schedule_id` terisi)
  if (scheduleId) {
    const targetSchedule = await env.DB.prepare(
      'SELECT * FROM loan_schedules WHERE id = ? LIMIT 1'
    )
      .bind(scheduleId)
      .first<ScheduleRow>();
    if (!targetSchedule) {
      return jsonResponse({ error: 'Jadwal angsuran tidak ditemukan.' }, 404);
    }

    if (loanId && loanId !== targetSchedule.loan_id) {
      return jsonResponse(
        { error: 'schedule_id tidak cocok dengan loan_id yang dikirim.' },
        400
      );
    }
    loanId = targetSchedule.loan_id;

    const [loan, allSchedulesRes] = await Promise.all([
      env.DB.prepare(
        `SELECT l.id, l.loan_number, l.member_id, l.amount, l.principal_amount,
                l.cost_price, l.markup_amount, l.item_description, l.sisa_pinjaman, l.status,
                a.nrp AS member_nrp, a.nama AS member_nama
         FROM loans l
         JOIN anggota a ON a.id = l.member_id
         WHERE l.id = ?
         LIMIT 1`
      )
        .bind(loanId)
        .first<LoanRow>(),
      env.DB.prepare('SELECT * FROM loan_schedules WHERE loan_id = ? ORDER BY period_number ASC')
        .bind(loanId)
        .all<ScheduleRow>(),
    ]);

    if (!loan) {
      return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
    }

    const workingSchedules = (allSchedulesRes.results ?? []).map((s) => ({ ...s }));
    const activeSched = workingSchedules.find((s) => s.id === scheduleId)!;
    const targetAmt = toIntRupiah(activeSched.target_amount, 0);
    const currentPaid = toIntRupiah(activeSched.paid_amount, 0);

    const hasExplicitAmount =
      body.amount_paid !== undefined ||
      body.amountPaid !== undefined ||
      body.amount !== undefined;
    const payAmount = hasExplicitAmount
      ? toIntRupiah(body.amount_paid ?? body.amountPaid ?? body.amount, 0)
      : Math.max(0, targetAmt - currentPaid);

    if (payAmount <= 0) {
      return jsonResponse({ error: 'Nominal pembayaran harus lebih besar dari Rp 0.' }, 400);
    }

    const schedYm = extractYearMonth(activeSched.due_date);
    const txDate =
      explicitEffectiveDate ||
      (schedYm
        ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
        : getTodayJakartaIso());
    const schedEffDate = schedYm
      ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
      : null;
    const repayEffDate = resolveRepaymentEffectiveYmd({
      payment_method: paymentMethod,
      period_year: schedYm?.year ?? null,
      period_month: schedYm?.month ?? null,
      transaction_date: txDate,
    });
    const dirtyDate = pickEarliestDate(txDate, repayEffDate, schedEffDate);

    const newPaid = currentPaid + payAmount;
    const isFullyPaid = newPaid >= targetAmt || Math.abs(targetAmt - newPaid) <= 5;
    const newPaidTotal = newPaid >= targetAmt ? newPaid : isFullyPaid ? targetAmt : newPaid;
    const newSchedStatus: 'paid' | 'partial' | 'unpaid' = isFullyPaid
      ? 'paid'
      : newPaidTotal > 0
        ? 'partial'
        : 'unpaid';
    const overpayment = Math.max(0, newPaidTotal - targetAmt);

    activeSched.paid_amount = newPaidTotal;
    activeSched.status = newSchedStatus;

    const portions = calculateRepaymentPortions({
      amountPaid: payAmount,
      targetAmount: targetAmt,
      scheduleMarginPortion: activeSched.margin_portion,
      loanCostPrice: loan.cost_price,
      loanMarkupAmount: loan.markup_amount,
      loanTotalAmount: loan.principal_amount || loan.amount,
    });

    const repaymentId = crypto.randomUUID();
    const receiptNumber = customReceipt || (await receiptGen.nextForDate(env.DB, txDate));
    const notes = customNotes || 'Pelunasan parsial jadwal periode terkait';

    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE loan_schedules
         SET paid_amount = ?, status = ?, updated_at = ?
         WHERE id = ?`
      ).bind(newPaidTotal, newSchedStatus, nowIso, scheduleId),
      env.DB.prepare(
        `INSERT INTO loan_repayments (
           id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
           period_year, period_month, transaction_date, payment_date,
           payment_method, receipt_number, notes, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        repaymentId,
        loanId,
        scheduleId,
        payAmount,
        portions.principalPortion,
        portions.marginPortion,
        schedYm?.year ?? null,
        schedYm?.month ?? null,
        txDate,
        `${txDate}T08:00:00.000Z`,
        paymentMethod,
        receiptNumber,
        notes,
        data.user.id,
        nowIso
      ),
    ];

    // Bila terjadi kelebihan bayar (overpayment), potong sisa target pada termin berikutnya dari belakang ke depan
    if (overpayment > 0) {
      let remainingDeduction = overpayment;
      const futureDescending = workingSchedules
        .filter(
          (f) =>
            Number(f.period_number) > Number(activeSched.period_number) &&
            String(f.status || '').trim().toLowerCase() !== 'paid'
        )
        .sort((a, b) => Number(b.period_number) - Number(a.period_number));

      for (const fSch of futureDescending) {
        if (remainingDeduction <= 0) break;
        const fTarget = toIntRupiah(fSch.target_amount, 0);
        const fPaid = toIntRupiah(fSch.paid_amount, 0);
        const fRemaining = Math.max(0, fTarget - fPaid);
        if (fRemaining <= 0) continue;

        const deduct = Math.min(remainingDeduction, fRemaining);
        const updatedTarget = Math.max(0, fTarget - deduct);
        remainingDeduction -= deduct;

        const fMarginRaw = toIntRupiah(fSch.margin_portion, 0);
        const updatedMargin =
          fMarginRaw > 0 && fTarget > 0
            ? Math.min(updatedTarget, Math.round((updatedTarget * fMarginRaw) / fTarget))
            : 0;
        const updatedPrincipal = Math.max(0, updatedTarget - updatedMargin);
        const futureStatus: 'paid' | 'partial' | 'unpaid' =
          updatedTarget <= fPaid ? 'paid' : fPaid > 0 ? 'partial' : 'unpaid';

        fSch.target_amount = updatedTarget;
        fSch.principal_portion = updatedPrincipal;
        fSch.margin_portion = updatedMargin;
        fSch.status = futureStatus;

        statements.push(
          env.DB.prepare(
            `UPDATE loan_schedules
             SET target_amount = ?, principal_portion = ?, margin_portion = ?, status = ?, updated_at = ?
             WHERE id = ?`
          ).bind(
            updatedTarget,
            updatedPrincipal,
            updatedMargin,
            futureStatus,
            nowIso,
            fSch.id
          )
        );
      }
    }

    const completion = computeLoanCompletionState(loan, workingSchedules);
    statements.push(
      env.DB.prepare(
        `UPDATE loans
         SET status = ?, sisa_pinjaman = ?, updated_at = ?
         WHERE id = ?`
      ).bind(completion.newStatus, completion.sisaPinjaman, nowIso, loanId)
    );
    const resignIdx = await appendResignCheckStatement(
      env.DB,
      statements,
      loan.member_id,
      loanId,
      completion.isAllPaid,
      nowIso
    );

    if (recordCashFlow) {
      const cfDescription = buildInstallmentCashFlowDescription({
        loan,
        periodNumber: activeSched.period_number ?? '-',
        principalPortion: portions.principalPortion,
        marginPortion: portions.marginPortion,
      });
      statements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          payAmount,
          repaymentId,
          cfDescription,
          txDate,
          data.user.id,
          nowIso
        )
      );
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, dirtyDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    const batchResults = await executeChunkedBatch(env.DB, statements, 40);
    if (resignIdx !== null && Number(batchResults[resignIdx]?.meta?.changes ?? 0) > 0) {
      await bumpSyncVersion(env.DB, 'anggota');
    }
    await safeRecalculateDashboardMetrics(env.DB);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'loan_repayments',
      recordId: repaymentId,
      action: 'INSERT',
      newData: {
        id: repaymentId,
        loan_id: loanId,
        schedule_id: scheduleId,
        amount_paid: payAmount,
        transaction_date: txDate,
        receipt_number: receiptNumber,
        sisa_pinjaman: completion.sisaPinjaman,
      },
      notes: `Pembayaran angsuran termin ke-${activeSched.period_number} (${loan.loan_number || loanId})`,
    });

    return jsonResponse(
      {
        success: true,
        newStatus: newSchedStatus,
        newPaidTotal,
        sisaPinjaman: completion.sisaPinjaman,
        isAllPaid: completion.isAllPaid,
        repaymentId,
        receiptNumber,
      },
      200
    );
  }

  // 4B. Alokasi FIFO ke Termin Belum Lunas Tertua (`schedule_id` tidak diisi)
  if (!loanId) {
    return jsonResponse({ error: 'loan_id wajib diisi untuk pembayaran FIFO.' }, 400);
  }

  const payAmount = toIntRupiah(body.amount_paid ?? body.amountPaid ?? body.amount, 0);
  if (payAmount <= 0) {
    return jsonResponse({ error: 'Nominal pembayaran harus lebih besar dari Rp 0.' }, 400);
  }

  const [loan, allSchedulesRes] = await Promise.all([
    env.DB.prepare(
      `SELECT l.id, l.loan_number, l.member_id, l.amount, l.principal_amount,
              l.cost_price, l.markup_amount, l.item_description, l.sisa_pinjaman, l.status,
              a.nrp AS member_nrp, a.nama AS member_nama
       FROM loans l
       JOIN anggota a ON a.id = l.member_id
       WHERE l.id = ?
       LIMIT 1`
    )
      .bind(loanId)
      .first<LoanRow>(),
    env.DB.prepare('SELECT * FROM loan_schedules WHERE loan_id = ? ORDER BY period_number ASC')
      .bind(loanId)
      .all<ScheduleRow>(),
  ]);

  if (!loan) {
    return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
  }

  const workingSchedules = (allSchedulesRes.results ?? []).map((s) => ({ ...s }));
  const unpaidSchedules = workingSchedules.filter(
    (s) =>
      String(s.status || '').trim().toLowerCase() !== 'paid' &&
      toIntRupiah(s.target_amount, 0) > toIntRupiah(s.paid_amount, 0)
  );

  if (unpaidSchedules.length === 0) {
    return jsonResponse(
      { error: 'Seluruh termin angsuran untuk pinjaman ini sudah lunas.' },
      400
    );
  }

  let remainingPayment = payAmount;
  let totalPaidNow = 0;
  let minTxDate: string | null = null;
  const statements: D1PreparedStatement[] = [];
  const createdRepayments: Array<Record<string, unknown>> = [];

  for (const sched of unpaidSchedules) {
    if (remainingPayment <= 0) break;
    const targetAmt = toIntRupiah(sched.target_amount, 0);
    const currentPaid = toIntRupiah(sched.paid_amount, 0);
    const shortfall = Math.max(0, targetAmt - currentPaid);
    if (shortfall <= 0) continue;

    const alloc = Math.min(remainingPayment, shortfall);
    const nextPaid = currentPaid + alloc;
    const nextStatus: 'paid' | 'partial' = nextPaid >= targetAmt ? 'paid' : 'partial';

    sched.paid_amount = nextPaid;
    sched.status = nextStatus;

    const schedYm = extractYearMonth(sched.due_date);
    const txDate =
      explicitEffectiveDate ||
      (schedYm
        ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
        : getTodayJakartaIso());
    const schedEffDate = schedYm
      ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
      : null;
    const repayEffDate = resolveRepaymentEffectiveYmd({
      payment_method: paymentMethod,
      period_year: schedYm?.year ?? null,
      period_month: schedYm?.month ?? null,
      transaction_date: txDate,
    });
    minTxDate = pickEarliestDate(minTxDate, txDate, repayEffDate, schedEffDate);

    const portions = calculateRepaymentPortions({
      amountPaid: alloc,
      targetAmount: targetAmt,
      scheduleMarginPortion: sched.margin_portion,
      loanCostPrice: loan.cost_price,
      loanMarkupAmount: loan.markup_amount,
      loanTotalAmount: loan.principal_amount || loan.amount,
    });

    const repaymentId = crypto.randomUUID();
    const receiptNumber =
      customReceipt && createdRepayments.length === 0
        ? customReceipt
        : await receiptGen.nextForDate(env.DB, txDate);
    const notes = customNotes || 'Pembayaran angsuran pinjaman (FIFO)';

    statements.push(
      env.DB.prepare(
        `UPDATE loan_schedules
         SET paid_amount = ?, status = ?, updated_at = ?
         WHERE id = ?`
      ).bind(nextPaid, nextStatus, nowIso, sched.id),
      env.DB.prepare(
        `INSERT INTO loan_repayments (
           id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
           period_year, period_month, transaction_date, payment_date,
           payment_method, receipt_number, notes, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        repaymentId,
        loanId,
        sched.id,
        alloc,
        portions.principalPortion,
        portions.marginPortion,
        schedYm?.year ?? null,
        schedYm?.month ?? null,
        txDate,
        `${txDate}T08:00:00.000Z`,
        paymentMethod,
        receiptNumber,
        notes,
        data.user.id,
        nowIso
      )
    );

    if (recordCashFlow) {
      const cfDescription = buildInstallmentCashFlowDescription({
        loan,
        periodNumber: sched.period_number ?? '-',
        principalPortion: portions.principalPortion,
        marginPortion: portions.marginPortion,
      });
      statements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          alloc,
          repaymentId,
          cfDescription,
          txDate,
          data.user.id,
          nowIso
        )
      );
    }

    createdRepayments.push({
      id: repaymentId,
      schedule_id: sched.id,
      period_number: sched.period_number,
      amount_paid: alloc,
      transaction_date: txDate,
      receipt_number: receiptNumber,
    });

    totalPaidNow += alloc;
    remainingPayment -= alloc;
  }

  const completion = computeLoanCompletionState(loan, workingSchedules);
  statements.push(
    env.DB.prepare(
      `UPDATE loans
       SET status = ?, sisa_pinjaman = ?, updated_at = ?
       WHERE id = ?`
    ).bind(completion.newStatus, completion.sisaPinjaman, nowIso, loanId)
  );
  const resignIdx = await appendResignCheckStatement(
    env.DB,
    statements,
    loan.member_id,
    loanId,
    completion.isAllPaid,
    nowIso
  );

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  const batchResults = await executeChunkedBatch(env.DB, statements, 40);
  if (resignIdx !== null && Number(batchResults[resignIdx]?.meta?.changes ?? 0) > 0) {
    await bumpSyncVersion(env.DB, 'anggota');
  }
  await safeRecalculateDashboardMetrics(env.DB);

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'loan_repayments',
    recordId: String(createdRepayments[0]?.id ?? loanId),
    action: 'FIFO_REPAYMENT',
    newData: {
      loan_id: loanId,
      total_paid: totalPaidNow,
      excess_amount: remainingPayment,
      sisa_pinjaman: completion.sisaPinjaman,
      is_all_paid: completion.isAllPaid,
      repayments: createdRepayments,
    },
    notes: `Pembayaran FIFO pinjaman ${loan.loan_number || loanId} sebesar Rp ${formatRupiahPlain(totalPaidNow)}`,
  });

  return jsonResponse(
    {
      success: true,
      totalPaid: totalPaidNow,
      excess_amount: remainingPayment,
      sisaPinjaman: completion.sisaPinjaman,
      isAllPaid: completion.isAllPaid,
      repayments: createdRepayments,
    },
    200
  );
};
