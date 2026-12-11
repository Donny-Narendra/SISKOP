import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface MemberMini {
  id: string;
  nrp: string;
  nama: string;
}

interface PlanMini {
  id: string;
  member_id: string;
  latest_sale_id: string | null;
  status: 'active' | 'superseded' | 'paid_off';
}

interface ScheduleMini {
  id: string;
  plan_id: string;
  member_id: string;
  period_number: number;
  due_year: number;
  due_month: number;
  due_date: string;
  period_year: number | null;
  period_month: number | null;
  target_amount: number;
  paid_amount: number;
  status: 'unpaid' | 'partial' | 'paid';
  notes: string | null;
}

interface CreditSaleMini {
  id: string;
  sale_number: string | null;
  member_id: string | null;
  paid_credit: number;
  transaction_date: string | null;
  created_at: string;
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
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

function isValidPeriod(year: number | null, month: number | null): year is number {
  return (
    year !== null &&
    month !== null &&
    Number.isInteger(year) &&
    year >= 1900 &&
    year <= 2100 &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12
  );
}

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
}

function formatMethodLabel(method: string): string {
  const norm = method.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (norm === 'KOMPENSASI_POTONG_SHU' || norm === 'POTONG_SHU') return 'Kompensasi Potong SHU';
  if (norm === 'PAYROLL_DEDUCTION' || norm === 'POTONG_GAJI') return 'Potong Gaji';
  if (norm === 'TRANSFER' || norm === 'TRANSFER_BANK') return 'Transfer Bank';
  if (norm === 'TUNAI' || norm === 'CASH' || norm === 'TUNAI_KASIR') return 'Tunai Kasir';
  return method || 'Potong Gaji';
}

function formatCashFlowDescription(params: {
  paymentMethod: string;
  receiptNumber: string;
  memberNrp?: string | null;
  memberName?: string | null;
  paidAmount: number;
  remainingDebt?: number | null;
}): string {
  const fmtPaid = Math.round(params.paidAmount).toLocaleString('id-ID');
  const methodLabel = formatMethodLabel(params.paymentMethod);
  const receiptTag = params.receiptNumber ? ` • ${params.receiptNumber}` : '';
  const nrp = String(params.memberNrp || '').trim();
  const nama = String(params.memberName || '').trim();
  const hasNrp = nrp !== '' && nrp !== '-';
  const hasNama = nama !== '' && nama !== '-';
  const memberSegment =
    hasNrp && hasNama
      ? ` — ${nrp} - ${nama}`
      : hasNama
      ? ` — ${nama}`
      : hasNrp
      ? ` — ${nrp}`
      : '';
  const remSegment =
    typeof params.remainingDebt === 'number' && Number.isFinite(params.remainingDebt)
      ? ` (Sisa Piutang: Rp ${Math.max(0, Math.round(params.remainingDebt)).toLocaleString('id-ID')})`
      : '';
  return `Pelunasan Bon Toko (${methodLabel}${receiptTag})${memberSegment} | Piutang -Rp ${fmtPaid}${remSegment}`;
}

class CompactReceiptSequence {
  private prefixMax = new Map<string, number>();

  async next(db: D1Database, dateYmd: string): Promise<string> {
    const [yyyy, mm] = dateYmd.split('-');
    const prefix = `KB${yyyy.slice(-2)}${mm}-`;

    let maxSeq = this.prefixMax.get(prefix);
    if (maxSeq === undefined) {
      const res = await db
        .prepare('SELECT receipt_number FROM store_credit_payments WHERE receipt_number LIKE ?')
        .bind(`${prefix}%`)
        .all<{ receipt_number: string | null }>();

      maxSeq = 0;
      for (const row of res.results ?? []) {
        const clean = String(row.receipt_number || '').trim().toUpperCase();
        if (clean.startsWith(prefix)) {
          const tail = clean.slice(prefix.length);
          if (/^\d+$/.test(tail)) {
            const num = Number.parseInt(tail, 10);
            if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
          }
        }
      }
    }

    const nextSeq = maxSeq + 1;
    this.prefixMax.set(prefix, nextSeq);
    return `${prefix}${String(nextSeq).padStart(4, '0')}`;
  }
}

async function computeMemberCurrentDebt(db: D1Database, memberId: string): Promise<number> {
  const [salesRow, payRow] = await Promise.all([
    db
      .prepare(
        `SELECT COALESCE(SUM(paid_credit), 0) AS total_credit
         FROM sales
         WHERE member_id = ?
           AND paid_credit > 0
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')`
      )
      .bind(memberId)
      .first<{ total_credit: number }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(scp.amount), 0) AS total_paid
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE scp.member_id = ? OR s.member_id = ?`
      )
      .bind(memberId, memberId)
      .first<{ total_paid: number }>(),
  ]);

  return Math.max(0, Number(salesRow?.total_credit ?? 0) - Number(payRow?.total_paid ?? 0));
}

async function getMemberOpenCreditSales(
  db: D1Database,
  memberId: string
): Promise<Array<{ id: string; sale_number: string | null; remaining: number }>> {
  const [salesRes, payRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, sale_number, member_id, paid_credit, transaction_date, created_at
         FROM sales
         WHERE member_id = ?
           AND paid_credit > 0
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')
         ORDER BY transaction_date ASC, created_at ASC`
      )
      .bind(memberId)
      .all<CreditSaleMini>(),
    db
      .prepare(
        `SELECT scp.sale_id, COALESCE(SUM(scp.amount), 0) AS paid_sum
         FROM store_credit_payments scp
         JOIN sales s ON s.id = scp.sale_id
         WHERE s.member_id = ?
         GROUP BY scp.sale_id`
      )
      .bind(memberId)
      .all<{ sale_id: string; paid_sum: number }>(),
  ]);

  const paidBySale = new Map<string, number>();
  for (const row of payRes.results ?? []) {
    if (row.sale_id) paidBySale.set(row.sale_id, Number(row.paid_sum ?? 0));
  }

  return (salesRes.results ?? []).map((s) => ({
    id: s.id,
    sale_number: s.sale_number,
    remaining: Math.max(0, Number(s.paid_credit ?? 0) - (paidBySale.get(s.id) || 0)),
  }));
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses pelunasan bon toko.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawAction =
    typeof body.action === 'string' && body.action.trim()
      ? body.action.trim().toLowerCase()
      : body.schedule_id || body.scheduleId
      ? 'pay_schedule'
      : 'settle';

  const receiptSeq = new CompactReceiptSequence();
  const nowIso = new Date().toISOString();

  // ============================================================================
  // ACTION 1: PAY SCHEDULE (Per-Installment / Period)
  // ============================================================================
  if (rawAction === 'pay_schedule') {
    const scheduleIdParam = String(body.schedule_id ?? body.scheduleId ?? '').trim();
    const memberIdParam = String(body.member_id ?? body.memberId ?? '').trim();
    const reqPeriodYear = parseOptionalInt(body.period_year ?? body.periodYear);
    const reqPeriodMonth = parseOptionalInt(body.period_month ?? body.periodMonth);

    let schedule: ScheduleMini | null = null;
    if (scheduleIdParam) {
      schedule = await env.DB.prepare(
        'SELECT * FROM store_credit_schedules WHERE id = ? LIMIT 1'
      )
        .bind(scheduleIdParam)
        .first<ScheduleMini>();
    } else if (memberIdParam && isValidPeriod(reqPeriodYear, reqPeriodMonth)) {
      schedule = await env.DB.prepare(
        `SELECT sc.*
         FROM store_credit_schedules sc
         JOIN store_credit_installment_plans p ON p.id = sc.plan_id
         WHERE sc.member_id = ?
           AND p.status = 'active'
           AND sc.due_year = ?
           AND sc.due_month = ?
         ORDER BY sc.period_number ASC
         LIMIT 1`
      )
        .bind(memberIdParam, reqPeriodYear, reqPeriodMonth)
        .first<ScheduleMini>();
    } else {
      return jsonResponse(
        { error: 'schedule_id atau (member_id + period_year + period_month) wajib diisi.' },
        400
      );
    }

    if (!schedule) {
      return jsonResponse({ error: 'Jadwal angsuran bon toko tidak ditemukan.' }, 404);
    }

    const amount = toIntRupiah(body.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal pembayaran harus lebih dari Rp 0.' }, 400);
    }

    const [plan, member, siblingRes, currentDebtBefore] = await Promise.all([
      env.DB.prepare(
        'SELECT id, member_id, latest_sale_id, status FROM store_credit_installment_plans WHERE id = ? LIMIT 1'
      )
        .bind(schedule.plan_id)
        .first<PlanMini>(),
      env.DB.prepare('SELECT id, nrp, nama FROM anggota WHERE id = ? LIMIT 1')
        .bind(schedule.member_id)
        .first<MemberMini>(),
      env.DB.prepare(
        'SELECT id, status FROM store_credit_schedules WHERE plan_id = ?'
      )
        .bind(schedule.plan_id)
        .all<{ id: string; status: string }>(),
      computeMemberCurrentDebt(env.DB, schedule.member_id),
    ]);

    if (!plan) {
      return jsonResponse({ error: 'Rencana angsuran bon toko induk tidak ditemukan.' }, 404);
    }

    const periodYear =
      reqPeriodYear ?? schedule.period_year ?? schedule.due_year ?? null;
    const periodMonth =
      reqPeriodMonth ?? schedule.period_month ?? schedule.due_month ?? null;
    const hasPeriod = isValidPeriod(periodYear, periodMonth);

    const effectiveTxDate = hasPeriod
      ? getEffectivePeriodDateIso(periodYear!, periodMonth!)
      : isValidYmd(body.transaction_date)
      ? String(body.transaction_date).trim()
      : getTodayJakartaIso();

    const [effYear, effMonth] = effectiveTxDate.split('-').map(Number);
    const finalPeriodYear = hasPeriod ? periodYear! : effYear;
    const finalPeriodMonth = hasPeriod ? periodMonth! : effMonth;

    const paymentMethod =
      typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim()
        : typeof body.paymentMethod === 'string' && body.paymentMethod.trim()
        ? body.paymentMethod.trim()
        : 'potong_gaji';

    const rawReceipt = String(body.receipt_number ?? body.receiptNo ?? '').trim();
    const receiptNumber = rawReceipt || (await receiptSeq.next(env.DB, effectiveTxDate));

    const currentPaid = Math.max(0, Number(schedule.paid_amount ?? 0));
    const targetAmount = Math.max(0, Number(schedule.target_amount ?? 0));
    const newPaid = currentPaid + amount;
    const newScheduleStatus: 'paid' | 'partial' =
      newPaid >= targetAmount ? 'paid' : 'partial';

    const siblings = siblingRes.results ?? [];
    const allSiblingsPaid =
      siblings.length > 0 &&
      siblings.every((s) =>
        s.id === schedule!.id ? newScheduleStatus === 'paid' : s.status === 'paid'
      );

    let linkedSaleId = plan.latest_sale_id;
    let parentInvoiceNo: string | null = null;
    if (linkedSaleId) {
      const sRow = await env.DB.prepare('SELECT sale_number FROM sales WHERE id = ? LIMIT 1')
        .bind(linkedSaleId)
        .first<{ sale_number: string | null }>();
      parentInvoiceNo = sRow?.sale_number ?? null;
    } else {
      const openSales = await getMemberOpenCreditSales(env.DB, plan.member_id);
      const firstOpen = openSales.find((s) => s.remaining > 0) || openSales[0];
      if (firstOpen) {
        linkedSaleId = firstOpen.id;
        parentInvoiceNo = firstOpen.sale_number;
      }
    }

    const baseNote =
      typeof body.notes === 'string' && body.notes.trim()
        ? /periode/i.test(body.notes.trim())
          ? body.notes.trim()
          : `Angsuran Bon Periode Ke-${schedule.period_number} - ${body.notes.trim()}`
        : `Angsuran Bon Periode Ke-${schedule.period_number}`;
    const noteWithRef =
      parentInvoiceNo && !/\bRef:\s*[A-Za-z0-9_-]+/i.test(baseNote)
        ? `${baseNote} | Ref: ${parentInvoiceNo}`
        : baseNote;
    const formattedPaymentNotes = `[${formatMethodLabel(paymentMethod)}] ${noteWithRef}`.trim();

    const paymentId = crypto.randomUUID();
    const cashFlowId = crypto.randomUUID();
    const remainingDebtAfter = Math.max(0, currentDebtBefore - amount);
    const cfDesc = formatCashFlowDescription({
      paymentMethod,
      receiptNumber,
      memberNrp: member?.nrp ?? null,
      memberName: member?.nama ?? null,
      paidAmount: amount,
      remainingDebt: remainingDebtAfter,
    });

    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE store_credit_schedules
         SET paid_amount = ?,
             status = ?,
             paid_at = ?,
             receipt_number = ?,
             notes = ?,
             transaction_date = ?,
             period_year = ?,
             period_month = ?
         WHERE id = ?`
      ).bind(
        newPaid,
        newScheduleStatus,
        nowIso,
        receiptNumber,
        typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim()
          : schedule.notes,
        effectiveTxDate,
        finalPeriodYear,
        finalPeriodMonth,
        schedule.id
      ),
      env.DB.prepare(
        `INSERT INTO store_credit_payments (
           id, sale_id, member_id, amount, payment_date, transaction_date,
           period_year, period_month, payment_method, receipt_number, notes,
           created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        paymentId,
        linkedSaleId,
        plan.member_id,
        amount,
        effectiveTxDate,
        effectiveTxDate,
        finalPeriodYear,
        finalPeriodMonth,
        paymentMethod,
        receiptNumber,
        formattedPaymentNotes,
        data.user.id,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'in', ?, 'Pelunasan Bon Toko', ?, ?, ?, ?, ?)`
      ).bind(
        cashFlowId,
        amount,
        paymentId,
        cfDesc,
        effectiveTxDate,
        data.user.id,
        nowIso
      ),
    ];

    if (allSiblingsPaid) {
      statements.push(
        env.DB.prepare(
          `UPDATE store_credit_installment_plans
           SET status = 'paid_off', updated_at = ?
           WHERE id = ?`
        ).bind(nowIso, plan.id)
      );
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    await env.DB.batch(statements);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'store_credit_payments',
      recordId: paymentId,
      action: 'PAY_STORE_CREDIT_SCHEDULE',
      newData: {
        schedule_id: schedule.id,
        plan_id: plan.id,
        member_id: plan.member_id,
        amount,
        receipt_number: receiptNumber,
        transaction_date: effectiveTxDate,
        period_year: finalPeriodYear,
        period_month: finalPeriodMonth,
        plan_paid_off: allSiblingsPaid,
      },
      notes: `Pelunasan jadwal bon toko Periode ${schedule.period_number} (${receiptNumber}): Rp ${amount.toLocaleString('id-ID')}`,
    });

    return jsonResponse(
      {
        success: true,
        payment: {
          id: paymentId,
          sale_id: linkedSaleId,
          member_id: plan.member_id,
          amount,
          transaction_date: effectiveTxDate,
          period_year: finalPeriodYear,
          period_month: finalPeriodMonth,
          payment_method: paymentMethod,
          receipt_number: receiptNumber,
        },
        paymentId,
        scheduleId: schedule.id,
        planPaidOff: allSiblingsPaid,
        effectiveTransactionDate: effectiveTxDate,
        cashFlowId,
      },
      201
    );
  }

  // ============================================================================
  // ACTION 2: SETTLE / SETTLE_FULL (FIFO Schedule & Sale Allocation)
  // ============================================================================
  if (rawAction === 'settle_full' || rawAction === 'settle') {
    const memberId = String(body.member_id ?? body.memberId ?? '').trim();
    if (!memberId) {
      return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
    }

    const member = await env.DB.prepare(
      'SELECT id, nrp, nama FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<MemberMini>();
    if (!member) {
      return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
    }

    const [openSales, unpaidSchedRes, currentDebtBefore] = await Promise.all([
      getMemberOpenCreditSales(env.DB, memberId),
      env.DB.prepare(
        `SELECT sc.*
         FROM store_credit_schedules sc
         JOIN store_credit_installment_plans p ON p.id = sc.plan_id
         WHERE sc.member_id = ?
           AND p.status = 'active'
           AND sc.status IN ('unpaid', 'partial')
         ORDER BY sc.due_year ASC, sc.due_month ASC, sc.period_number ASC`
      )
        .bind(memberId)
        .all<ScheduleMini>(),
      computeMemberCurrentDebt(env.DB, memberId),
    ]);

    const unpaidSchedules = unpaidSchedRes.results ?? [];
    const scheduleDebt = unpaidSchedules.reduce(
      (sum, sc) => sum + Math.max(0, Number(sc.target_amount) - Number(sc.paid_amount)),
      0
    );

    let amount = toIntRupiah(body.amount, 0);
    if (rawAction === 'settle_full' && amount <= 0) {
      amount = Math.max(currentDebtBefore, scheduleDebt);
    }
    if (amount <= 0) {
      return jsonResponse(
        { error: 'Nominal pelunasan harus lebih dari Rp 0 (atau tidak ada sisa bon aktif).' },
        400
      );
    }

    const reqPeriodYear = parseOptionalInt(body.period_year ?? body.periodYear);
    const reqPeriodMonth = parseOptionalInt(body.period_month ?? body.periodMonth);
    const hasPeriod = isValidPeriod(reqPeriodYear, reqPeriodMonth);

    const effectiveTxDate = hasPeriod
      ? isValidYmd(body.transaction_date)
        ? String(body.transaction_date).trim()
        : getEffectivePeriodDateIso(reqPeriodYear!, reqPeriodMonth!)
      : isValidYmd(body.transaction_date)
      ? String(body.transaction_date).trim()
      : getTodayJakartaIso();

    const [effYear, effMonth] = effectiveTxDate.split('-').map(Number);
    const finalPeriodYear = hasPeriod ? reqPeriodYear! : effYear;
    const finalPeriodMonth = hasPeriod ? reqPeriodMonth! : effMonth;

    const paymentMethod =
      typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim()
        : typeof body.paymentMethod === 'string' && body.paymentMethod.trim()
        ? body.paymentMethod.trim()
        : 'potong_gaji';

    const baseReceipt = String(
      body.receipt_number ?? body.referenceNo ?? body.receiptNo ?? ''
    ).trim();
    const baseReceiptNo = baseReceipt || (await receiptSeq.next(env.DB, effectiveTxDate));

    const statements: D1PreparedStatement[] = [];

    // A. Allocate FIFO to active plan schedules
    let schedRemaining = amount;
    const touchedPlans = new Map<string, Set<string>>();

    for (const sc of unpaidSchedules) {
      if (schedRemaining <= 0) break;
      const due = Math.max(0, Number(sc.target_amount) - Number(sc.paid_amount));
      if (due <= 0) continue;

      const payThis = Math.min(schedRemaining, due);
      const nextPaid = Number(sc.paid_amount) + payThis;
      const nextStatus: 'paid' | 'partial' =
        nextPaid >= Number(sc.target_amount) ? 'paid' : 'partial';
      schedRemaining -= payThis;

      statements.push(
        env.DB.prepare(
          `UPDATE store_credit_schedules
           SET paid_amount = ?,
               status = ?,
               paid_at = ?,
               receipt_number = ?,
               transaction_date = ?,
               period_year = ?,
               period_month = ?
           WHERE id = ?`
        ).bind(
          nextPaid,
          nextStatus,
          nowIso,
          baseReceiptNo,
          effectiveTxDate,
          finalPeriodYear,
          finalPeriodMonth,
          sc.id
        )
      );

      if (nextStatus === 'paid') {
        const set = touchedPlans.get(sc.plan_id) || new Set<string>();
        set.add(sc.id);
        touchedPlans.set(sc.plan_id, set);
      }
    }

    // Check if any touched active plan now has all schedules paid
    for (const [planId, newlyPaidIds] of touchedPlans.entries()) {
      const allScheds = await env.DB.prepare(
        'SELECT id, status FROM store_credit_schedules WHERE plan_id = ?'
      )
        .bind(planId)
        .all<{ id: string; status: string }>();

      const allPaid =
        (allScheds.results ?? []).length > 0 &&
        (allScheds.results ?? []).every(
          (s) => s.status === 'paid' || newlyPaidIds.has(s.id)
        );

      if (allPaid) {
        statements.push(
          env.DB.prepare(
            `UPDATE store_credit_installment_plans
             SET status = 'paid_off', updated_at = ?
             WHERE id = ?`
          ).bind(nowIso, planId)
        );
      }
    }

    // B. Allocate payment records against open credit sales (or specific sale_id)
    const targetSaleId =
      typeof body.sale_id === 'string' && body.sale_id.trim()
        ? body.sale_id.trim()
        : typeof body.saleId === 'string' && body.saleId.trim()
        ? body.saleId.trim()
        : null;

    const saleAllocations: Array<{
      saleId: string | null;
      saleNumber: string | null;
      amount: number;
    }> = [];

    if (targetSaleId) {
      const matched = openSales.find((s) => s.id === targetSaleId);
      saleAllocations.push({
        saleId: targetSaleId,
        saleNumber: matched?.sale_number ?? null,
        amount,
      });
    } else {
      const positiveOpen = openSales.filter((s) => s.remaining > 0);
      if (positiveOpen.length > 0) {
        let unallocated = amount;
        for (let i = 0; i < positiveOpen.length; i++) {
          if (unallocated <= 0) break;
          const s = positiveOpen[i];
          const isLast = i === positiveOpen.length - 1;
          const payThis = isLast ? unallocated : Math.min(unallocated, s.remaining);
          saleAllocations.push({
            saleId: s.id,
            saleNumber: s.sale_number,
            amount: payThis,
          });
          unallocated -= payThis;
        }
      } else {
        const fallbackSale = openSales[openSales.length - 1];
        saleAllocations.push({
          saleId: fallbackSale?.id ?? null,
          saleNumber: fallbackSale?.sale_number ?? null,
          amount,
        });
      }
    }

    const createdPayments: Array<Record<string, unknown>> = [];
    let runningDebt = Math.max(amount, currentDebtBefore);
    let firstPaymentId = '';
    let firstCashFlowId = '';

    for (let i = 0; i < saleAllocations.length; i++) {
      const alloc = saleAllocations[i];
      const receiptNo =
        i === 0
          ? baseReceiptNo
          : await receiptSeq.next(env.DB, effectiveTxDate);

      const baseNotes =
        typeof body.notes === 'string' && body.notes.trim()
          ? body.notes.trim()
          : 'Pelunasan Bon Toko';
      const notesWithRef =
        alloc.saleNumber && !/\bRef:\s*[A-Za-z0-9_-]+/i.test(baseNotes)
          ? `${baseNotes} | Ref: ${alloc.saleNumber}`
          : baseNotes;
      const formattedNotes = `[${formatMethodLabel(paymentMethod)}] ${notesWithRef}`.trim();

      const paymentId = crypto.randomUUID();
      const cashFlowId = crypto.randomUUID();
      if (!firstPaymentId) firstPaymentId = paymentId;
      if (!firstCashFlowId) firstCashFlowId = cashFlowId;

      runningDebt = Math.max(0, runningDebt - alloc.amount);
      const cfDesc = formatCashFlowDescription({
        paymentMethod,
        receiptNumber: receiptNo,
        memberNrp: member.nrp,
        memberName: member.nama,
        paidAmount: alloc.amount,
        remainingDebt: runningDebt,
      });

      statements.push(
        env.DB.prepare(
          `INSERT INTO store_credit_payments (
             id, sale_id, member_id, amount, payment_date, transaction_date,
             period_year, period_month, payment_method, receipt_number, notes,
             created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          paymentId,
          alloc.saleId,
          memberId,
          alloc.amount,
          effectiveTxDate,
          effectiveTxDate,
          finalPeriodYear,
          finalPeriodMonth,
          paymentMethod,
          receiptNo,
          formattedNotes,
          data.user.id,
          nowIso
        ),
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'Pelunasan Bon Toko', ?, ?, ?, ?, ?)`
        ).bind(
          cashFlowId,
          alloc.amount,
          paymentId,
          cfDesc,
          effectiveTxDate,
          data.user.id,
          nowIso
        )
      );

      createdPayments.push({
        id: paymentId,
        sale_id: alloc.saleId,
        member_id: memberId,
        amount: alloc.amount,
        transaction_date: effectiveTxDate,
        period_year: finalPeriodYear,
        period_month: finalPeriodMonth,
        payment_method: paymentMethod,
        receipt_number: receiptNo,
        cash_flow_id: cashFlowId,
      });
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    await executeChunkedBatch(env.DB, statements);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'store_credit_payments',
      recordId: firstPaymentId,
      action: rawAction === 'settle_full' ? 'SETTLE_FULL_STORE_CREDIT' : 'SETTLE_STORE_CREDIT',
      newData: {
        member_id: memberId,
        amount,
        payment_method: paymentMethod,
        transaction_date: effectiveTxDate,
        payments_count: createdPayments.length,
      },
      notes: `Pelunasan bon toko ${member.nrp} - ${member.nama}: Rp ${amount.toLocaleString('id-ID')}`,
    });

    return jsonResponse(
      {
        success: true,
        payment: createdPayments[0] ?? null,
        payments: createdPayments,
        paymentId: firstPaymentId,
        cashFlowId: firstCashFlowId,
        effectiveTransactionDate: effectiveTxDate,
      },
      201
    );
  }

  // ============================================================================
  // ACTION 3: BATCH SALARY IMPORT (Potong Gaji Kolektif Bon Toko)
  // ============================================================================
  if (rawAction === 'batch_salary_import') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const periodYear = parseOptionalInt(body.period_year ?? body.periodYear ?? body.year);
    const periodMonth = parseOptionalInt(body.period_month ?? body.periodMonth ?? body.month);

    if (!isValidPeriod(periodYear, periodMonth)) {
      return jsonResponse(
        { error: 'period_year dan period_month yang valid wajib diisi.' },
        400
      );
    }

    const rawItems = Array.isArray(body.items) ? (body.items as unknown[]) : [];
    if (rawItems.length === 0) {
      return jsonResponse({ error: 'Daftar items potong gaji bon toko tidak boleh kosong.' }, 400);
    }

    const effectiveTxDate = getEffectivePeriodDateIso(periodYear!, periodMonth!);

    const [membersRes, plansRes, schedRes, salesRes, payRes] = await Promise.all([
      env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberMini>(),
      env.DB.prepare(
        `SELECT id, member_id, latest_sale_id, status
         FROM store_credit_installment_plans
         WHERE status = 'active'`
      ).all<PlanMini>(),
      env.DB.prepare(
        `SELECT sc.*
         FROM store_credit_schedules sc
         JOIN store_credit_installment_plans p ON p.id = sc.plan_id
         WHERE p.status = 'active'
           AND sc.status IN ('unpaid', 'partial')
         ORDER BY sc.due_year ASC, sc.due_month ASC, sc.period_number ASC`
      ).all<ScheduleMini>(),
      env.DB.prepare(
        `SELECT id, sale_number, member_id, paid_credit, transaction_date, created_at
         FROM sales
         WHERE paid_credit > 0
           AND LOWER(COALESCE(sale_status, 'completed')) NOT IN ('cancelled', 'parked')
         ORDER BY transaction_date ASC, created_at ASC`
      ).all<CreditSaleMini>(),
      env.DB.prepare(
        `SELECT scp.sale_id, scp.member_id, scp.amount, s.member_id AS sale_member_id
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id`
      ).all<{ sale_id: string | null; member_id: string | null; amount: number; sale_member_id: string | null }>(),
    ]);

    const memberById = new Map<string, MemberMini>();
    const memberByNrp = new Map<string, MemberMini>();
    for (const m of membersRes.results ?? []) {
      memberById.set(m.id, m);
      if (m.nrp) memberByNrp.set(m.nrp.trim().toUpperCase(), m);
    }

    const schedulesByMember = new Map<string, ScheduleMini[]>();
    for (const sc of schedRes.results ?? []) {
      const list = schedulesByMember.get(sc.member_id) || [];
      list.push(sc);
      schedulesByMember.set(sc.member_id, list);
    }

    const planById = new Map<string, PlanMini>();
    for (const p of plansRes.results ?? []) {
      planById.set(p.id, p);
    }

    const paidBySale = new Map<string, number>();
    const totalCreditByMember = new Map<string, number>();
    const totalPaidByMember = new Map<string, number>();
    for (const p of payRes.results ?? []) {
      const amt = Number(p.amount ?? 0);
      if (p.sale_id) {
        paidBySale.set(p.sale_id, (paidBySale.get(p.sale_id) || 0) + amt);
      }
      const mId = p.member_id || p.sale_member_id;
      if (mId) {
        totalPaidByMember.set(mId, (totalPaidByMember.get(mId) || 0) + amt);
      }
    }

    const openSalesByMember = new Map<
      string,
      Array<{ id: string; sale_number: string | null; remaining: number }>
    >();
    for (const s of salesRes.results ?? []) {
      if (!s.member_id) continue;
      const creditAmt = Number(s.paid_credit ?? 0);
      totalCreditByMember.set(
        s.member_id,
        (totalCreditByMember.get(s.member_id) || 0) + creditAmt
      );
      const rem = Math.max(0, creditAmt - (paidBySale.get(s.id) || 0));
      const list = openSalesByMember.get(s.member_id) || [];
      list.push({ id: s.id, sale_number: s.sale_number, remaining: rem });
      openSalesByMember.set(s.member_id, list);
    }

    const statements: D1PreparedStatement[] = [];
    const createdPayments: Array<Record<string, unknown>> = [];
    const errors: string[] = [];
    const touchedPlanPaidIds = new Map<string, Set<string>>();
    let processedCount = 0;
    let skippedCount = 0;
    let totalAmount = 0;

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') {
        skippedCount += 1;
        continue;
      }
      const obj = raw as Record<string, unknown>;
      const mId = String(obj.member_id ?? obj.memberId ?? '').trim();
      const nrp = String(obj.nrp ?? '').trim().toUpperCase();
      const member = (mId && memberById.get(mId)) || (nrp && memberByNrp.get(nrp)) || null;

      if (!member) {
        skippedCount += 1;
        errors.push(`Anggota tidak ditemukan (${mId || nrp || 'tanpa identitas'}).`);
        continue;
      }

      const amount = toIntRupiah(obj.amount, 0);
      if (amount <= 0) {
        skippedCount += 1;
        continue;
      }

      const paymentMethod =
        typeof obj.payment_method === 'string' && obj.payment_method.trim()
          ? obj.payment_method.trim()
          : 'potong_gaji';

      // Prioritize period-matching schedule, then remaining unpaid schedules FIFO
      const memberScheds = schedulesByMember.get(member.id) || [];
      const sortedScheds = [...memberScheds].sort((a, b) => {
        const aExact = a.due_year === periodYear && a.due_month === periodMonth ? 0 : 1;
        const bExact = b.due_year === periodYear && b.due_month === periodMonth ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        if (a.due_year !== b.due_year) return a.due_year - b.due_year;
        if (a.due_month !== b.due_month) return a.due_month - b.due_month;
        return a.period_number - b.period_number;
      });

      const receiptNo =
        typeof obj.receipt_number === 'string' && obj.receipt_number.trim()
          ? obj.receipt_number.trim()
          : await receiptSeq.next(env.DB, effectiveTxDate);

      let schedRem = amount;
      for (const sc of sortedScheds) {
        if (schedRem <= 0) break;
        const due = Math.max(0, Number(sc.target_amount) - Number(sc.paid_amount));
        if (due <= 0) continue;
        const payThis = Math.min(schedRem, due);
        sc.paid_amount = Number(sc.paid_amount) + payThis;
        const nextStatus: 'paid' | 'partial' =
          sc.paid_amount >= Number(sc.target_amount) ? 'paid' : 'partial';
        sc.status = nextStatus;
        schedRem -= payThis;

        statements.push(
          env.DB.prepare(
            `UPDATE store_credit_schedules
             SET paid_amount = ?,
                 status = ?,
                 paid_at = ?,
                 receipt_number = ?,
                 transaction_date = ?,
                 period_year = ?,
                 period_month = ?
             WHERE id = ?`
          ).bind(
            sc.paid_amount,
            nextStatus,
            nowIso,
            receiptNo,
            effectiveTxDate,
            periodYear,
            periodMonth,
            sc.id
          )
        );

        if (nextStatus === 'paid') {
          const set = touchedPlanPaidIds.get(sc.plan_id) || new Set<string>();
          set.add(sc.id);
          touchedPlanPaidIds.set(sc.plan_id, set);
        }
      }

      const memberSales = openSalesByMember.get(member.id) || [];
      const targetSale = memberSales.find((s) => s.remaining > 0) || memberSales[0] || null;
      if (targetSale) {
        targetSale.remaining = Math.max(0, targetSale.remaining - amount);
      }

      const prevDebt = Math.max(
        amount,
        (totalCreditByMember.get(member.id) || 0) - (totalPaidByMember.get(member.id) || 0)
      );
      totalPaidByMember.set(member.id, (totalPaidByMember.get(member.id) || 0) + amount);
      const remDebt = Math.max(0, prevDebt - amount);

      const paymentId = crypto.randomUUID();
      const cashFlowId = crypto.randomUUID();
      const rawNote =
        typeof obj.notes === 'string' && obj.notes.trim()
          ? obj.notes.trim()
          : `Potong Gaji Bon Toko Periode ${String(periodMonth).padStart(2, '0')}/${periodYear}`;
      const noteWithRef =
        targetSale?.sale_number && !/\bRef:\s*[A-Za-z0-9_-]+/i.test(rawNote)
          ? `${rawNote} | Ref: ${targetSale.sale_number}`
          : rawNote;
      const formattedNotes = `[${formatMethodLabel(paymentMethod)}] ${noteWithRef}`.trim();
      const cfDesc = formatCashFlowDescription({
        paymentMethod,
        receiptNumber: receiptNo,
        memberNrp: member.nrp,
        memberName: member.nama,
        paidAmount: amount,
        remainingDebt: remDebt,
      });

      statements.push(
        env.DB.prepare(
          `INSERT INTO store_credit_payments (
             id, sale_id, member_id, amount, payment_date, transaction_date,
             period_year, period_month, payment_method, receipt_number, notes,
             created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          paymentId,
          targetSale?.id ?? null,
          member.id,
          amount,
          effectiveTxDate,
          effectiveTxDate,
          periodYear,
          periodMonth,
          paymentMethod,
          receiptNo,
          formattedNotes,
          data.user.id,
          nowIso
        ),
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'Pelunasan Bon Toko', ?, ?, ?, ?, ?)`
        ).bind(
          cashFlowId,
          amount,
          paymentId,
          cfDesc,
          effectiveTxDate,
          data.user.id,
          nowIso
        )
      );

      processedCount += 1;
      totalAmount += amount;
      createdPayments.push({
        id: paymentId,
        member_id: member.id,
        sale_id: targetSale?.id ?? null,
        amount,
        receipt_number: receiptNo,
        transaction_date: effectiveTxDate,
        cash_flow_id: cashFlowId,
      });
    }

    for (const [planId, newlyPaidIds] of touchedPlanPaidIds.entries()) {
      if (!planById.has(planId)) continue;
      const allScheds = await env.DB.prepare(
        'SELECT id, status FROM store_credit_schedules WHERE plan_id = ?'
      )
        .bind(planId)
        .all<{ id: string; status: string }>();

      const allPaid =
        (allScheds.results ?? []).length > 0 &&
        (allScheds.results ?? []).every(
          (s) => s.status === 'paid' || newlyPaidIds.has(s.id)
        );
      if (allPaid) {
        statements.push(
          env.DB.prepare(
            `UPDATE store_credit_installment_plans
             SET status = 'paid_off', updated_at = ?
             WHERE id = ?`
          ).bind(nowIso, planId)
        );
      }
    }

    if (statements.length > 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso);
      if (dirtyStmt) {
        statements.push(dirtyStmt);
      }

      await executeChunkedBatch(env.DB, statements);

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'store_credit_payments',
        recordId: `BATCH_${periodYear}_${periodMonth}`,
        action: 'BATCH_SALARY_IMPORT',
        newData: {
          period_year: periodYear,
          period_month: periodMonth,
          processedCount,
          skippedCount,
          totalAmount,
          effectiveTransactionDate: effectiveTxDate,
        },
        notes: `Impor potong gaji bon toko ${String(periodMonth).padStart(2, '0')}/${periodYear}: ${processedCount} anggota, total Rp ${totalAmount.toLocaleString('id-ID')}`,
      });
    }

    return jsonResponse(
      {
        success: true,
        processedCount,
        skippedCount,
        totalAmount,
        errors,
        effectiveTransactionDate: effectiveTxDate,
        payment: createdPayments[0] ?? null,
        payments: createdPayments,
        cashFlowId: (createdPayments[0]?.cash_flow_id as string) ?? null,
      },
      201
    );
  }

  return jsonResponse(
    {
      error:
        "action tidak valid. Gunakan 'pay_schedule', 'settle_full', 'settle', atau 'batch_salary_import'.",
    },
    400
  );
};
