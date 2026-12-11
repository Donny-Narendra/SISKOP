import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt } from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../../lib/types';

interface ApproveLoanRow {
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
  transaction_date: string;
  notes: string | null;
  member_nrp: string;
  member_nama: string;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
}

interface OldLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  principal_amount: number;
  amount: number;
  cost_price: number;
  markup_amount: number;
  sisa_pinjaman: number;
  status: string;
  notes: string | null;
}

interface OldScheduleRow {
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
  scheduleMarginPortion: number;
  loanMarkupAmount: number;
  loanTotalAmount: number;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(params.amountPaid));
  if (paid <= 0) return { principalPortion: 0, marginPortion: 0 };

  const target = Math.max(0, Math.round(params.targetAmount));
  const schedMargin = Math.max(0, Math.round(params.scheduleMarginPortion));
  const loanMarkup = Math.max(0, Math.round(params.loanMarkupAmount));
  const loanTotal = Math.max(0, Math.round(params.loanTotalAmount));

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

/**
 * POST /api/loans/:id/approve
 * Menyetujui pengajuan pinjaman pending, membentuk jadwal angsuran mulai bulan efektif + 1,
 * melunasi pinjaman lama sejenis (Kompensasi Top-Up) secara atomik, dan mencatat arus kas masuk & keluar.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const id = String(context.params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID pinjaman tidak valid.' }, 400);
  }

  const body = await parseJsonBody(context.request);
  const overrideDateRaw = body?.disbursed_date ?? body?.transaction_date;
  if (
    overrideDateRaw !== undefined &&
    overrideDateRaw !== null &&
    overrideDateRaw !== '' &&
    !isValidYmd(overrideDateRaw)
  ) {
    return jsonResponse(
      { error: 'Format tanggal pencairan tidak valid. Gunakan format YYYY-MM-DD.' },
      400
    );
  }

  const loan = await context.env.DB.prepare(
    `SELECT
       l.id, l.loan_number, l.member_id, l.loan_type_id, l.refinanced_loan_id,
       l.topup_settlement_amount, l.purpose, l.item_description,
       l.amount, l.principal_amount, l.cost_price, l.markup_amount,
       l.tenor, l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
       l.sisa_pinjaman, l.status, l.transaction_date, l.notes,
       a.nrp AS member_nrp, a.nama AS member_nama,
       lt.code AS lt_code, lt.name AS lt_name, lt.financing_scheme AS lt_financing_scheme
     FROM loans l
     JOIN anggota a ON a.id = l.member_id
     LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
     WHERE l.id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<ApproveLoanRow>();

  if (!loan) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  if (String(loan.status || '').trim().toLowerCase() !== 'pending') {
    return jsonResponse(
      {
        error: `Pinjaman berstatus '${loan.status}' tidak dapat disetujui karena tidak berstatus pending.`,
      },
      409
    );
  }

  const effectiveDate = isValidYmd(overrideDateRaw)
    ? overrideDateRaw.trim()
    : isValidYmd(loan.transaction_date)
      ? loan.transaction_date.trim()
      : getTodayJakartaIso();

  const isGoodsMarkup =
    loan.lt_financing_scheme === 'GOODS_MARKUP' || Number(loan.markup_amount ?? 0) > 0;
  const tenor = Math.max(1, Math.trunc(Number(loan.tenor || loan.agreed_tenor_months || 1)));
  const rawPrincipal = toIntRupiah(loan.principal_amount || loan.amount, 0);

  let costPrice = rawPrincipal;
  let markupAmount = 0;
  let totalAmount = rawPrincipal;
  let fullDisbursementAmount = rawPrincipal;

  if (isGoodsMarkup) {
    markupAmount = Math.max(0, toIntRupiah(loan.markup_amount, 0));
    costPrice = Math.max(
      0,
      toIntRupiah(loan.cost_price, Math.max(0, rawPrincipal - markupAmount))
    );
    totalAmount = costPrice + markupAmount;
    fullDisbursementAmount = costPrice;
  } else {
    totalAmount = rawPrincipal;
    costPrice = totalAmount;
    markupAmount = 0;
    fullDisbursementAmount = totalAmount;
  }

  if (totalAmount <= 0) {
    return jsonResponse({ error: 'Nominal pinjaman harus lebih besar dari Rp 0.' }, 400);
  }

  // Hitung jadwal angsuran baru mulai (bulan effectiveDate + 1) sebanyak tenor bulan
  const [effYear, effMonth] = effectiveDate.split('-').map(Number);
  const baseCash = Math.floor(totalAmount / tenor);
  const remCash = totalAmount - baseCash * tenor;
  const basePrincipal = Math.floor(costPrice / tenor);
  const remPrincipal = costPrice - basePrincipal * tenor;
  const baseMargin = Math.floor(markupAmount / tenor);
  const remMargin = markupAmount - baseMargin * tenor;

  const newSchedules: Array<{
    id: string;
    periodNumber: number;
    dueDate: string;
    targetAmount: number;
    principalPortion: number;
    marginPortion: number;
  }> = [];

  for (let period = 1; period <= tenor; period++) {
    const totalMonths = effYear * 12 + (effMonth - 1) + period;
    const schedYear = Math.floor(totalMonths / 12);
    const schedMonth = (totalMonths % 12) + 1;
    const dueDate = getEffectivePeriodDateIso(schedYear, schedMonth);

    if (isGoodsMarkup) {
      const principalPortion = period < tenor ? basePrincipal : basePrincipal + remPrincipal;
      const marginPortion = period < tenor ? baseMargin : baseMargin + remMargin;
      newSchedules.push({
        id: crypto.randomUUID(),
        periodNumber: period,
        dueDate,
        targetAmount: principalPortion + marginPortion,
        principalPortion,
        marginPortion,
      });
    } else {
      const targetAmount = period < tenor ? baseCash : baseCash + remCash;
      newSchedules.push({
        id: crypto.randomUUID(),
        periodNumber: period,
        dueDate,
        targetAmount,
        principalPortion: targetAmount,
        marginPortion: 0,
      });
    }
  }

  // Kumpulkan pinjaman lama yang harus dilunasi kompensasi top-up
  const oldLoansMap = new Map<string, OldLoanRow>();

  if (loan.refinanced_loan_id) {
    const refOld = await context.env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_id, principal_amount, amount,
              cost_price, markup_amount, sisa_pinjaman, status, notes
       FROM loans
       WHERE id = ?
         AND id != ?
         AND LOWER(status) NOT IN ('paid', 'paid_off', 'completed', 'rejected')
       LIMIT 1`
    )
      .bind(loan.refinanced_loan_id, loan.id)
      .first<OldLoanRow>();
    if (refOld) {
      oldLoansMap.set(refOld.id, refOld);
    }
  }

  if (loan.loan_type_id) {
    const sameTypeRunningRes = await context.env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_id, principal_amount, amount,
              cost_price, markup_amount, sisa_pinjaman, status, notes
       FROM loans
       WHERE member_id = ?
         AND loan_type_id = ?
         AND id != ?
         AND LOWER(status) IN ('active', 'approved', 'berjalan', 'disbursed')
       ORDER BY created_at ASC`
    )
      .bind(loan.member_id, loan.loan_type_id, loan.id)
      .all<OldLoanRow>();

    for (const row of sameTypeRunningRes.results ?? []) {
      if (!oldLoansMap.has(row.id)) {
        oldLoansMap.set(row.id, row);
      }
    }
  }

  const oldSchedulesByLoan = new Map<string, OldScheduleRow[]>();
  if (oldLoansMap.size > 0) {
    const oldSchedRes = await context.env.DB.prepare(
      `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount,
              ls.principal_portion, ls.margin_portion, ls.paid_amount, ls.status
       FROM loan_schedules ls
       WHERE ls.loan_id IN (
         SELECT id FROM loans
         WHERE member_id = ?
           AND (loan_type_id = ? OR id = ?)
           AND id != ?
           AND LOWER(status) NOT IN ('paid', 'paid_off', 'completed', 'rejected')
       )
       ORDER BY ls.due_date ASC, ls.period_number ASC`
    )
      .bind(loan.member_id, loan.loan_type_id ?? '', loan.refinanced_loan_id ?? '', loan.id)
      .all<OldScheduleRow>();

    for (const s of oldSchedRes.results ?? []) {
      if (!oldLoansMap.has(s.loan_id)) continue;
      const arr = oldSchedulesByLoan.get(s.loan_id) ?? [];
      arr.push(s);
      oldSchedulesByLoan.set(s.loan_id, arr);
    }
  }

  // Validasi ulang tanggal efektif & plafon jika ada pinjaman lama yang belum lunas
  let totalCalculatedRemaining = 0;
  let minAllowedDateIso: string | null = null;
  for (const oldLoan of oldLoansMap.values()) {
    const scheds = oldSchedulesByLoan.get(oldLoan.id) ?? [];
    if (scheds.length > 0) {
      for (const s of scheds) {
        const deficit = Math.max(
          0,
          toIntRupiah(s.target_amount, 0) - toIntRupiah(s.paid_amount, 0)
        );
        const isPaid = String(s.status || '').trim().toLowerCase() === 'paid';
        if (!isPaid || deficit > 0) {
          totalCalculatedRemaining += deficit;
          const ym = extractYearMonth(s.due_date);
          if (ym) {
            const floorIso = `${ym.year}-${String(ym.month).padStart(2, '0')}-01`;
            if (!minAllowedDateIso || floorIso < minAllowedDateIso) {
              minAllowedDateIso = floorIso;
            }
          }
        }
      }
    } else {
      totalCalculatedRemaining += Math.max(
        0,
        toIntRupiah(oldLoan.sisa_pinjaman ?? oldLoan.principal_amount ?? oldLoan.amount, 0)
      );
    }
  }

  if (totalCalculatedRemaining > 0) {
    if (minAllowedDateIso && effectiveDate < minAllowedDateIso) {
      return jsonResponse(
        {
          error: `Tanggal pencairan (${effectiveDate}) tidak boleh lebih awal dari batas periode tunggakan pertama pinjaman sejenis (${minAllowedDateIso}).`,
        },
        400
      );
    }
    if (totalAmount < totalCalculatedRemaining) {
      return jsonResponse(
        {
          error: `Plafon pinjaman (Rp ${formatRupiahPlain(totalAmount)}) tidak cukup menutup sisa kewajiban pinjaman lama (Rp ${formatRupiahPlain(totalCalculatedRemaining)}).`,
        },
        400
      );
    }
  }

  const existingSchedCountRow = await context.env.DB.prepare(
    'SELECT COUNT(*) AS cnt FROM loan_schedules WHERE loan_id = ?'
  )
    .bind(loan.id)
    .first<{ cnt: number }>();
  const hasExistingSchedules = Number(existingSchedCountRow?.cnt ?? 0) > 0;

  const nowIso = new Date().toISOString();
  const newLoanNumber = String(loan.loan_number || loan.id);
  const memberSegment = [loan.member_nrp, loan.member_nama].filter(Boolean).join(' - ') || 'Anggota';
  const effectiveYm = extractYearMonth(effectiveDate);
  const statements: D1PreparedStatement[] = [];

  // 1. Proses pelunasan kompensasi untuk seluruh pinjaman lama terkait
  let totalRefinanceSettled = 0;
  const settledOldLoanIds: string[] = [];
  const settledOldLoanNumbers: string[] = [];

  const oldLoansWithUnpaid = Array.from(oldLoansMap.values()).filter((oldLoan) => {
    const scheds = oldSchedulesByLoan.get(oldLoan.id) ?? [];
    if (scheds.length > 0) {
      return scheds.some(
        (s) =>
          String(s.status || '').trim().toLowerCase() !== 'paid' ||
          toIntRupiah(s.paid_amount, 0) < toIntRupiah(s.target_amount, 0)
      );
    }
    return toIntRupiah(oldLoan.sisa_pinjaman ?? oldLoan.principal_amount ?? oldLoan.amount, 0) > 0;
  });

  const multipleOldLoans = oldLoansWithUnpaid.length > 1;

  for (const oldLoan of oldLoansWithUnpaid) {
    const oldLoanCode = String(oldLoan.loan_number || oldLoan.id);
    const scheds = oldSchedulesByLoan.get(oldLoan.id) ?? [];
    const unpaidScheds = scheds
      .filter(
        (s) =>
          String(s.status || '').trim().toLowerCase() !== 'paid' ||
          toIntRupiah(s.paid_amount, 0) < toIntRupiah(s.target_amount, 0)
      )
      .sort((a, b) => Number(a.period_number) - Number(b.period_number));

    let settledForOldLoan = 0;

    for (const term of unpaidScheds) {
      const targetAmt = toIntRupiah(term.target_amount, 0);
      const paidAmt = toIntRupiah(term.paid_amount, 0);
      const remainingTerm = Math.max(0, targetAmt - paidAmt);

      statements.push(
        context.env.DB.prepare(
          `UPDATE loan_schedules
           SET paid_amount = ?, status = 'paid', updated_at = ?
           WHERE id = ?`
        ).bind(targetAmt, nowIso, term.id)
      );

      if (remainingTerm > 0) {
        const portions = calculateRepaymentPortions({
          amountPaid: remainingTerm,
          targetAmount: targetAmt,
          scheduleMarginPortion: toIntRupiah(term.margin_portion, 0),
          loanMarkupAmount: toIntRupiah(oldLoan.markup_amount, 0),
          loanTotalAmount: toIntRupiah(oldLoan.principal_amount || oldLoan.amount, 0),
        });
        const termYm = extractYearMonth(term.due_date) ?? effectiveYm;
        const receiptNumber = multipleOldLoans
          ? `TOPUP-${newLoanNumber}-${oldLoanCode}-${term.period_number}`
          : `TOPUP-${newLoanNumber}-${term.period_number}`;
        const repayNotes = `Pelunasan Pinjaman (${oldLoanCode}) Potong Hutang Terbaru ${newLoanNumber} (Bln ke-${term.period_number}) — ${memberSegment}`;

        statements.push(
          context.env.DB.prepare(
            `INSERT INTO loan_repayments (
               id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
               period_year, period_month, transaction_date, payment_date,
               payment_method, receipt_number, notes, created_by, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Kompensasi Top-Up', ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            oldLoan.id,
            term.id,
            remainingTerm,
            portions.principalPortion,
            portions.marginPortion,
            termYm?.year ?? null,
            termYm?.month ?? null,
            effectiveDate,
            `${effectiveDate}T08:00:00.000Z`,
            receiptNumber,
            repayNotes,
            context.data.user!.id,
            nowIso
          )
        );
        settledForOldLoan += remainingTerm;
      }
    }

    if (scheds.length === 0) {
      const fallbackRemaining = Math.max(
        0,
        toIntRupiah(oldLoan.sisa_pinjaman ?? oldLoan.principal_amount ?? oldLoan.amount, 0)
      );
      if (fallbackRemaining > 0) {
        const portions = calculateRepaymentPortions({
          amountPaid: fallbackRemaining,
          targetAmount: fallbackRemaining,
          scheduleMarginPortion: 0,
          loanMarkupAmount: toIntRupiah(oldLoan.markup_amount, 0),
          loanTotalAmount: toIntRupiah(oldLoan.principal_amount || oldLoan.amount, 0),
        });
        const receiptNumber = multipleOldLoans
          ? `TOPUP-${newLoanNumber}-${oldLoanCode}-RES`
          : `TOPUP-${newLoanNumber}-RES`;
        const repayNotes = `Pelunasan Pinjaman (${oldLoanCode}) Potong Hutang Terbaru ${newLoanNumber} — ${memberSegment}`;

        statements.push(
          context.env.DB.prepare(
            `INSERT INTO loan_repayments (
               id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
               period_year, period_month, transaction_date, payment_date,
               payment_method, receipt_number, notes, created_by, created_at
             ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'Kompensasi Top-Up', ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            oldLoan.id,
            fallbackRemaining,
            portions.principalPortion,
            portions.marginPortion,
            effectiveYm?.year ?? null,
            effectiveYm?.month ?? null,
            effectiveDate,
            `${effectiveDate}T08:00:00.000Z`,
            receiptNumber,
            repayNotes,
            context.data.user!.id,
            nowIso
          )
        );
        settledForOldLoan += fallbackRemaining;
      }
    }

    if (settledForOldLoan > 0) {
      const oldCompNote = `[LUNAS KOMPENSASI] Dilunasi penuh sebesar Rp ${formatRupiahPlain(settledForOldLoan)} dari pencairan pinjaman baru ${newLoanNumber}`;
      const existingOldNotes = String(oldLoan.notes || '').trim();
      const updatedOldNotes = existingOldNotes.includes('[LUNAS KOMPENSASI]')
        ? existingOldNotes
        : existingOldNotes
          ? `${existingOldNotes} | ${oldCompNote}`
          : oldCompNote;

      statements.push(
        context.env.DB.prepare(
          `UPDATE loans
           SET status = 'paid', sisa_pinjaman = 0, notes = ?, updated_at = ?
           WHERE id = ?`
        ).bind(updatedOldNotes, nowIso, oldLoan.id),
        context.env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, 'loan_repayment', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          settledForOldLoan,
          oldLoan.id,
          `Pelunasan Kompensasi Top-Up Pinjaman (${oldLoanCode}) dari Pencairan ${newLoanNumber} — ${memberSegment}`,
          effectiveDate,
          context.data.user!.id,
          nowIso
        )
      );

      totalRefinanceSettled += settledForOldLoan;
      settledOldLoanIds.push(oldLoan.id);
      settledOldLoanNumbers.push(oldLoanCode);
    }
  }

  // 2. Update pinjaman baru menjadi 'active'
  const effectiveRefinancedId = loan.refinanced_loan_id || settledOldLoanIds[0] || null;
  const effectiveSettlementAmt =
    totalRefinanceSettled > 0
      ? totalRefinanceSettled
      : Math.max(0, toIntRupiah(loan.topup_settlement_amount, 0));

  let updatedNewNotes = loan.notes;
  if (totalRefinanceSettled > 0) {
    const netCashToBorrower = Math.max(0, fullDisbursementAmount - totalRefinanceSettled);
    const newCompNote = `[KOMPENSASI PELUNASAN SEJENIS] Pencairan Rp ${formatRupiahPlain(fullDisbursementAmount)} dipotong pelunasan ${settledOldLoanNumbers.join(', ')} sebesar Rp ${formatRupiahPlain(totalRefinanceSettled)} • Sisa uang diterima peminjam: Rp ${formatRupiahPlain(netCashToBorrower)}`;
    const existingNewNotes = String(loan.notes || '').trim();
    updatedNewNotes = existingNewNotes.includes('[KOMPENSASI PELUNASAN SEJENIS]')
      ? existingNewNotes
      : existingNewNotes
        ? `${existingNewNotes} | ${newCompNote}`
        : newCompNote;
  }

  statements.push(
    context.env.DB.prepare(
      `UPDATE loans
       SET status = 'active',
           start_date = ?,
           transaction_date = ?,
           disbursed_at = ?,
           approved_by = ?,
           approved_at = ?,
           sisa_pinjaman = ?,
           refinanced_loan_id = ?,
           topup_settlement_amount = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ?`
    ).bind(
      effectiveDate,
      effectiveDate,
      nowIso,
      context.data.user!.id,
      nowIso,
      totalAmount,
      effectiveRefinancedId,
      effectiveSettlementAmt,
      updatedNewNotes,
      nowIso,
      loan.id
    )
  );

  // 3. Insert jadwal angsuran pinjaman baru
  if (!hasExistingSchedules) {
    for (const sched of newSchedules) {
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO loan_schedules (
             id, loan_id, period_number, due_date, target_amount,
             principal_portion, margin_portion, paid_amount, status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'unpaid', ?, ?)`
        ).bind(
          sched.id,
          loan.id,
          sched.periodNumber,
          sched.dueDate,
          sched.targetAmount,
          sched.principalPortion,
          sched.marginPortion,
          nowIso,
          nowIso
        )
      );
    }
  }

  // 4. Insert cash_flow kas keluar pencairan penuh pinjaman baru
  if (fullDisbursementAmount > 0) {
    const topupCutSegment =
      effectiveSettlementAmt > 0
        ? settledOldLoanNumbers.length > 0
          ? `Potong Pelunasan ${settledOldLoanNumbers.join(', ')} Rp ${formatRupiahPlain(effectiveSettlementAmt)}`
          : `Potong Top-Up Rp ${formatRupiahPlain(effectiveSettlementAmt)}`
        : '';

    const itemDesc = String(loan.item_description || loan.notes || 'Barang').trim();
    const cfOutDescription = isGoodsMarkup
      ? `Pembiayaan Barang (${itemDesc}) [${newLoanNumber}] — ${memberSegment} | Modal Supplier: Rp ${formatRupiahPlain(costPrice)} (Harga Jual Akad: Rp ${formatRupiahPlain(totalAmount)})${topupCutSegment ? ` • ${topupCutSegment}` : ''}`
      : `Pencairan Pinjaman [${newLoanNumber}] — ${memberSegment} (Tenor ${tenor} Bln${topupCutSegment ? `, ${topupCutSegment}` : ''})`;

    statements.push(
      context.env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'out', ?, 'loan_disbursement', ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        fullDisbursementAmount,
        loan.id,
        cfOutDescription,
        effectiveDate,
        context.data.user!.id,
        nowIso
      )
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
    context.env.DB,
    effectiveDate,
    nowIso
  );
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  await executeChunkedBatch(context.env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(context.env.DB);

  const updatedLoan = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(loan.id)
    .first<Record<string, unknown>>();

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loans',
    recordId: loan.id,
    action: 'APPROVE',
    oldData: { status: loan.status, sisa_pinjaman: loan.sisa_pinjaman },
    newData: {
      id: loan.id,
      status: 'active',
      start_date: effectiveDate,
      transaction_date: effectiveDate,
      sisa_pinjaman: totalAmount,
      schedules_count: hasExistingSchedules ? 0 : newSchedules.length,
      refinanced_settlement_amount: totalRefinanceSettled,
      settled_old_loan_ids: settledOldLoanIds,
    },
    notes: `Persetujuan pinjaman ${newLoanNumber} (${memberSegment}) efektif ${effectiveDate}`,
  });

  return jsonResponse(
    {
      success: true,
      loan: updatedLoan,
      schedulesCount: hasExistingSchedules ? 0 : newSchedules.length,
      refinancedSettlement: {
        totalAmount: totalRefinanceSettled,
        settledLoanIds: settledOldLoanIds,
        settledLoanNumbers: settledOldLoanNumbers,
      },
    },
    200
  );
};
