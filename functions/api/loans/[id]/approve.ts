import {
  addMonthsToPeriod,
  applyTopUpOrClearanceSettlement,
  createLoanEngineState,
  isValidPeriodKey,
  periodToEffectiveDueDateIso,
  type LoanEngineState,
} from '../../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../../lib/d1Helpers';
import { buildLoanMetricDeltaUpdate } from '../../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt } from '../../../lib/fiscalMonthlySummary';
import {
  buildBumpActiveLoansSyncStmt,
  buildLoanRefPrefixSafeBatchRef,
  buildUpdateLoanEngineStmt,
  checkActiveSameTypeLoan,
  fetchActiveLoansSyncVersion,
  hydrateLoanEngineState,
  prepareUpsertLoanConsolidatedCashFlowStmt,
  type LoanD1Row,
} from '../../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../../lib/types';

interface ApproveLoanRow extends LoanD1Row {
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
  updated_at: string | null;
  member_nrp: string;
  member_nama: string;
  member_satker?: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
}

const CLOSED_LOAN_STATUS_SET = new Set(['paid', 'paid_off', 'completed', 'rejected']);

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

function formatRupiahPlain(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString('id-ID');
}

/**
 * Hydrates an old loan row for Top-Up settlement, preserving already-paid legacy
 * counters if `payment_history_json` has not been populated yet.
 */
function hydrateOldLoanStateForTopUp(oldLoan: LoanD1Row): LoanEngineState {
  const baseState = hydrateLoanEngineState(oldLoan);
  if (
    baseState.payment_history.length === 0 &&
    baseState.paid_terms_count > 0 &&
    baseState.paid_principal > 0 &&
    baseState.remaining_principal > 0
  ) {
    return {
      ...baseState,
      payment_history: [
        {
          ref: `LEGACY-PRE-TOPUP-${oldLoan.id.slice(0, 8)}`,
          date: baseState.approval_date,
          period: baseState.approval_date.slice(0, 7),
          kind: 'REGULAR',
          from_term: 1,
          to_term: Math.min(baseState.tenor_months, baseState.paid_terms_count),
          amount: baseState.paid_principal,
          method: 'Migrasi',
        },
      ],
    };
  }
  return baseState;
}

/**
 * POST /api/loans/:id/approve
 * Menyetujui pengajuan pinjaman pending pada Mesin 1 (1 baris + JSON):
 * - Tenor berapapun (termasuk 200+ bulan) hanya menulis 1 UPDATE `loans` + cash flow + sync_versions.
 * - Pinjaman paralel berbeda `loan_type_code` diizinkan; jenis sama tanpa Top-Up valid ditolak 409.
 * - Pada Top-Up Kompensasi, akad lama di-UPDATE ke `status = 'paid'` (`closed_reason = 'TOPUP_SETTLED'`)
 *   SEBELUM akad baru di-UPDATE ke `status = 'active'` dalam `db.batch()` agar lolos `uq_loans_active_member_type`.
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

  const rawBodyFirstDue =
    typeof body?.first_due_period === 'string' ? body.first_due_period.trim() : '';
  const rawBodyFirstInstDate =
    typeof body?.first_installment_date === 'string'
      ? body.first_installment_date.trim()
      : '';
  if (rawBodyFirstDue && !isValidPeriodKey(rawBodyFirstDue)) {
    return jsonResponse(
      { error: 'Format first_due_period tidak valid. Gunakan format YYYY-MM.' },
      400
    );
  }
  if (
    rawBodyFirstInstDate &&
    !isValidYmd(rawBodyFirstInstDate) &&
    !isValidPeriodKey(rawBodyFirstInstDate)
  ) {
    return jsonResponse(
      { error: 'Format first_installment_date tidak valid. Gunakan format YYYY-MM-DD atau YYYY-MM.' },
      400
    );
  }

  const loan = await context.env.DB.prepare(
    `SELECT
       l.*,
       a.nrp AS member_nrp, a.nama AS member_nama, a.satker AS member_satker,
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

  const hasOverrideDate = isValidYmd(overrideDateRaw);
  const effectiveDate = hasOverrideDate
    ? overrideDateRaw.trim()
    : isValidYmd(loan.transaction_date)
      ? loan.transaction_date.trim()
      : getTodayJakartaIso();

  const rawBodyTypeCode =
    typeof body?.loan_type_code === 'string' ? body.loan_type_code.trim().toUpperCase() : '';
  const loanTypeCode =
    String(rawBodyTypeCode || loan.loan_type_code || loan.lt_code || 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  const firstDuePeriod = rawBodyFirstDue
    ? rawBodyFirstDue
    : rawBodyFirstInstDate
      ? rawBodyFirstInstDate.slice(0, 7)
      : !hasOverrideDate &&
          typeof loan.first_due_period === 'string' &&
          isValidPeriodKey(loan.first_due_period.trim())
        ? loan.first_due_period.trim()
        : addMonthsToPeriod(effectiveDate.slice(0, 7), 1);

  const isGoodsMarkup =
    loan.lt_financing_scheme === 'GOODS_MARKUP' || Number(loan.markup_amount ?? 0) > 0;
  const tenorInt = Math.max(1, Math.trunc(Number(loan.agreed_tenor_months || loan.tenor || 1)));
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

  const newEngineState = createLoanEngineState({
    id: loan.id,
    member_id: loan.member_id,
    loan_type_code: loanTypeCode,
    principal_amount: totalAmount,
    tenor_months: tenorInt,
    approval_date: effectiveDate,
    first_due_period: firstDuePeriod,
  });

  // Cek pinjaman ACTIVE sejenis (uq_loans_active_member_type per member_id + loan_type_code)
  const activeSameType = await checkActiveSameTypeLoan(
    context.env.DB,
    loan.member_id,
    loanTypeCode,
    loan.id
  );

  const bodyRefinancedId =
    typeof body?.refinanced_loan_id === 'string' && body.refinanced_loan_id.trim()
      ? body.refinanced_loan_id.trim()
      : null;
  const requestedRefinancedId = loan.refinanced_loan_id || bodyRefinancedId;
  const topupExplicitlyDisabled = body?.topup_mode === false || body?.confirm_topup === false;

  let targetOldLoan: LoanD1Row | null = null;

  if (activeSameType) {
    if (topupExplicitlyDisabled || !requestedRefinancedId) {
      return jsonResponse(
        {
          error: `Anggota sudah memiliki pinjaman aktif jenis ${loanTypeCode} (${activeSameType.loan_number || activeSameType.id}). Persetujuan pada jenis yang sama wajib melalui Top-Up Kompensasi atau gunakan jenis pinjaman berbeda.`,
        },
        409
      );
    }
    if (requestedRefinancedId !== activeSameType.id) {
      return jsonResponse(
        {
          error: `Target Top-Up (refinanced_loan_id) harus merujuk ke pinjaman aktif sejenis yang sedang berjalan (${activeSameType.loan_number || activeSameType.id}).`,
        },
        409
      );
    }
    targetOldLoan = activeSameType;
  } else if (requestedRefinancedId) {
    const refRow = await context.env.DB.prepare(
      `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
       FROM loans l
       LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
       WHERE l.id = ?
         AND l.id != ?
       LIMIT 1`
    )
      .bind(requestedRefinancedId, loan.id)
      .first<LoanD1Row>();

    if (!refRow) {
      return jsonResponse({ error: 'Pinjaman lama (refinanced_loan_id) tidak ditemukan.' }, 404);
    }
    if (refRow.member_id !== loan.member_id) {
      return jsonResponse(
        { error: 'refinanced_loan_id bukan milik anggota yang mengajukan pinjaman.' },
        400
      );
    }
    if (!CLOSED_LOAN_STATUS_SET.has(String(refRow.status || '').trim().toLowerCase())) {
      targetOldLoan = refRow;
    }
  }

  const nowIso = new Date().toISOString();
  const newLoanNumber = String(loan.loan_number || loan.id);
  const memberSegment =
    [loan.member_nrp, loan.member_nama].filter(Boolean).join(' - ') || 'Anggota';
  const [effYear, effMonth] = effectiveDate.split('-').map(Number);

  const statements: D1PreparedStatement[] = [];
  let totalRefinanceSettled = 0;
  let oldRemainingPrincipalSum = 0;
  const settledOldLoanIds: string[] = [];
  const settledOldLoanNumbers: string[] = [];
  let oldLoanCashFlowStmt: D1PreparedStatement | null = null;

  if (targetOldLoan) {
    const oldState = hydrateOldLoanStateForTopUp(targetOldLoan);
    if (oldState.status === 'ACTIVE' && oldState.remaining_principal > 0) {
      if (oldState.next_unpaid_period && isValidPeriodKey(oldState.next_unpaid_period)) {
        const minAllowedDateIso = periodToEffectiveDueDateIso(oldState.next_unpaid_period);
        if (effectiveDate < minAllowedDateIso) {
          return jsonResponse(
            {
              error: `Tanggal pencairan (${effectiveDate}) tidak boleh lebih awal dari batas periode tunggakan pertama pinjaman sejenis (${minAllowedDateIso}).`,
            },
            400
          );
        }
      }

      if (totalAmount < oldState.remaining_principal) {
        return jsonResponse(
          {
            error: `Plafon pinjaman (Rp ${formatRupiahPlain(totalAmount)}) tidak cukup menutup sisa kewajiban pinjaman lama (Rp ${formatRupiahPlain(oldState.remaining_principal)}).`,
          },
          400
        );
      }

      const oldLoanCode = String(targetOldLoan.loan_number || targetOldLoan.id);
      const topupRef = buildLoanRefPrefixSafeBatchRef(
        effYear,
        effMonth,
        `${newLoanNumber}-${oldLoanCode}`,
        'TOPUP'
      );

      const settlement = applyTopUpOrClearanceSettlement(oldState, {
        ref: topupRef,
        settlementDate: effectiveDate,
        accountingPeriod: effectiveDate.slice(0, 7),
        kind: 'KOMPENSASI_TOPUP',
        closedReason: 'TOPUP_SETTLED',
        method: 'Kompensasi Top-Up',
        notes: `Kompensasi Pelunasan Top-Up Pinjaman Baru ${newLoanNumber} — ${memberSegment}`,
      });

      const settledAmount = toIntRupiah(settlement.settledEntry.amount, 0);
      totalRefinanceSettled = settledAmount;
      oldRemainingPrincipalSum += Math.max(0, toIntRupiah(oldState.remaining_principal, 0));
      settledOldLoanIds.push(targetOldLoan.id);
      settledOldLoanNumbers.push(oldLoanCode);

      const oldCompNote = `[LUNAS KOMPENSASI] Dilunasi penuh sebesar Rp ${formatRupiahPlain(settledAmount)} dari pencairan pinjaman baru ${newLoanNumber}`;
      const existingOldNotes = String(targetOldLoan.notes || '').trim();
      const updatedOldNotes = existingOldNotes.includes('[LUNAS KOMPENSASI]')
        ? existingOldNotes
        : existingOldNotes
          ? `${existingOldNotes} | ${oldCompNote}`
          : oldCompNote;

      // 1) WAJIB DIURUTKAN PERTAMA: UPDATE akad lama ke status = 'paid' sebelum aktivasi akad baru
      statements.push(
        buildUpdateLoanEngineStmt(
          context.env.DB,
          targetOldLoan.id,
          targetOldLoan.updated_at ?? null,
          settlement.nextState,
          {
            newUpdatedAt: nowIso,
            settledDate: effectiveDate,
            extraSetsSql: ['notes = ?'],
            extraBindings: [updatedOldNotes],
          }
        )
      );

      if (settledAmount > 0) {
        const cfInPrepared = await prepareUpsertLoanConsolidatedCashFlowStmt(context.env.DB, {
          referenceId: targetOldLoan.id,
          direction: 'in',
          amount: settledAmount,
          category: 'loan_repayment',
          description: `Pelunasan Kompensasi Top-Up Pinjaman (${oldLoanCode}) dari Pencairan ${newLoanNumber} — ${memberSegment}`,
          transactionDate: effectiveDate,
          createdBy: context.data.user!.id,
          nowIso,
          loanActiveGuard: { loanId: loan.id, updatedAt: nowIso },
        });
        oldLoanCashFlowStmt = cfInPrepared.stmt;
      }
    } else if (!CLOSED_LOAN_STATUS_SET.has(String(targetOldLoan.status || '').trim().toLowerCase())) {
      const closedOldState: LoanEngineState = {
        ...oldState,
        status: 'PAID',
        remaining_principal: 0,
        next_unpaid_period: null,
        closed_at: oldState.closed_at ?? effectiveDate,
        closed_reason: oldState.closed_reason ?? 'TOPUP_SETTLED',
      };
      statements.push(
        buildUpdateLoanEngineStmt(
          context.env.DB,
          targetOldLoan.id,
          targetOldLoan.updated_at ?? null,
          closedOldState,
          {
            newUpdatedAt: nowIso,
            settledDate: effectiveDate,
          }
        )
      );
      settledOldLoanIds.push(targetOldLoan.id);
      settledOldLoanNumbers.push(String(targetOldLoan.loan_number || targetOldLoan.id));
    }
  }

  const effectiveRefinancedId =
    requestedRefinancedId || settledOldLoanIds[0] || null;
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

  // 2) UPDATE akad baru menjadi status = 'active' (setelah statement akad lama -> 'paid')
  // Guard atomik `status = 'pending'` + optimistic lock `updated_at` mencegah double-approval
  const newLoanUpdateIndex = statements.length;
  statements.push(
    buildUpdateLoanEngineStmt(
      context.env.DB,
      loan.id,
      loan.updated_at ?? null,
      newEngineState,
      {
        newUpdatedAt: nowIso,
        expectedStatus: 'pending',
        clearSettlementOnReopen: true,
        extraSetsSql: [
          'start_date = ?',
          'transaction_date = ?',
          'disbursed_at = ?',
          'approved_by = ?',
          'approved_at = ?',
          'refinanced_loan_id = ?',
          'topup_settlement_amount = ?',
          'notes = ?',
        ],
        extraBindings: [
          effectiveDate,
          effectiveDate,
          effectiveDate,
          context.data.user!.id,
          effectiveDate,
          effectiveRefinancedId,
          effectiveSettlementAmt,
          updatedNewNotes,
        ],
      }
    )
  );

  // 3) Arus kas kompensasi Top-Up (in) + pencairan pinjaman baru (out)
  // Dilindungi WHERE EXISTS (loans.id = ? AND status = 'active' AND updated_at = nowIso) agar 0 duplikat pada race
  if (oldLoanCashFlowStmt) {
    statements.push(oldLoanCashFlowStmt);
  }

  const disbursementAmtInt = toIntRupiah(fullDisbursementAmount, 0);
  if (disbursementAmtInt > 0) {
    const topupCutSegment =
      effectiveSettlementAmt > 0
        ? settledOldLoanNumbers.length > 0
          ? `Potong Pelunasan ${settledOldLoanNumbers.join(', ')} Rp ${formatRupiahPlain(effectiveSettlementAmt)}`
          : `Potong Top-Up Rp ${formatRupiahPlain(effectiveSettlementAmt)}`
        : '';

    const itemDesc = String(loan.item_description || loan.notes || 'Barang').trim();
    const cfOutDescription = isGoodsMarkup
      ? `Pembiayaan Barang (${itemDesc}) [${newLoanNumber}] — ${memberSegment} | Modal Supplier: Rp ${formatRupiahPlain(costPrice)} (Harga Jual Akad: Rp ${formatRupiahPlain(totalAmount)})${topupCutSegment ? ` • ${topupCutSegment}` : ''}`
      : `Pencairan Pinjaman [${newLoanNumber}] — ${memberSegment} (Tenor ${tenorInt} Bln${topupCutSegment ? `, ${topupCutSegment}` : ''})`;

    const cfOutPrepared = await prepareUpsertLoanConsolidatedCashFlowStmt(context.env.DB, {
      referenceId: loan.id,
      direction: 'out',
      amount: disbursementAmtInt,
      category: 'loan_disbursement',
      description: cfOutDescription,
      transactionDate: effectiveDate,
      createdBy: context.data.user!.id,
      nowIso,
      loanActiveGuard: { loanId: loan.id, updatedAt: nowIso },
    });
    if (cfOutPrepared.stmt) {
      statements.push(cfOutPrepared.stmt);
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(context.env.DB, effectiveDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  // 4) 1x bump sync_versions('active_loans')
  statements.push(buildBumpActiveLoansSyncStmt(context.env.DB));

  let batchResults: D1Result[] = [];
  try {
    batchResults = await executeChunkedBatch(context.env.DB, statements, 40);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('uq_loans_active_member_type') || msg.includes('unique constraint')) {
      return jsonResponse(
        {
          error: `Konflik pinjaman aktif sejenis (${loanTypeCode}): anggota masih memiliki pinjaman aktif pada jenis yang sama.`,
        },
        409
      );
    }
    throw err;
  }

  // Verifikasi atomik: jika UPDATE akad baru mengubah 0 baris, request paralel kalah lomba -> 409 Conflict
  const newLoanUpdateChanges = Number(batchResults[newLoanUpdateIndex]?.meta?.changes ?? 0);
  if (newLoanUpdateChanges === 0) {
    return jsonResponse(
      {
        error: 'Pengajuan pinjaman sudah diproses atau berubah status oleh proses lain. Muat ulang halaman.',
      },
      409
    );
  }

  // 5) Update inkremental dashboard_metrics (0 full table scan loans)
  const isTopUpSettlement = settledOldLoanIds.length > 0;
  const activeLoansCountDelta = isTopUpSettlement ? 1 - settledOldLoanIds.length : 1;
  const activeLoansBalanceDelta = isTopUpSettlement
    ? newEngineState.remaining_principal - oldRemainingPrincipalSum
    : newEngineState.remaining_principal;
  const paidOffLoansYearCountDelta = isTopUpSettlement ? settledOldLoanIds.length : 0;

  try {
    await buildLoanMetricDeltaUpdate(context.env.DB, {
      activeLoansCountDelta,
      activeLoansBalanceDelta,
      paidOffLoansYearCountDelta,
      yearWib: Number.isFinite(effYear) ? effYear : undefined,
      nowIso,
    }).run();
  } catch (metricErr) {
    console.warn('[approve] incremental dashboard_metrics update failed:', metricErr);
  }

  const [updatedLoan, syncVersion] = await Promise.all([
    context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
      .bind(loan.id)
      .first<Record<string, unknown>>(),
    fetchActiveLoansSyncVersion(context.env.DB),
  ]);

  const updatedLoanPatch: Record<string, unknown> = {
    ...(updatedLoan ?? loan),
    id: loan.id,
    loan_number: loan.loan_number,
    member_id: loan.member_id,
    member_name: loan.member_nama,
    member_nama: loan.member_nama,
    member_nrp: loan.member_nrp,
    member_satker: loan.member_satker ?? null,
    loan_type_code: loanTypeCode,
    loan_type_name: loan.lt_name ?? null,
    status: 'active',
    sisa_pinjaman: newEngineState.remaining_principal,
    remaining_principal: newEngineState.remaining_principal,
    paid_principal: newEngineState.paid_principal,
    paid_terms_count: newEngineState.paid_terms_count,
    monthly_installment: newEngineState.monthly_installment,
    last_installment_amount: newEngineState.last_installment_amount,
    first_due_period: newEngineState.first_due_period,
    next_unpaid_period: newEngineState.next_unpaid_period,
    start_date: effectiveDate,
    transaction_date: effectiveDate,
    disbursed_at: effectiveDate,
    approved_by: context.data.user!.id,
    approved_at: effectiveDate,
    refinanced_loan_id: effectiveRefinancedId,
    topup_settlement_amount: effectiveSettlementAmt,
    notes: updatedNewNotes,
    updated_at: nowIso,
  };

  return jsonResponse(
    {
      success: true,
      loan: updatedLoan,
      updated_loan: updatedLoanPatch,
      settled_loan_id: settledOldLoanIds[0] ?? null,
      settled_loan_ids: settledOldLoanIds,
      sync_version: syncVersion,
      schedulesCount: 0,
      virtualSchedulesCount: tenorInt,
      refinancedSettlement: {
        totalAmount: totalRefinanceSettled,
        settledLoanIds: settledOldLoanIds,
        settledLoanNumbers: settledOldLoanNumbers,
      },
    },
    200
  );
};
