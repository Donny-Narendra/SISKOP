import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
  prepareDecrementOrDeleteConsolidatedCashFlowStmt,
  prepareUpsertConsolidatedCashFlowStmt,
} from '../../lib/depositEngineD1';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';
import {
  applySafeCancelLebaranPayout,
  applySafeLebaranMassPayout,
  buildEffectiveDisbursementTimestamp,
  computeLebaranSimulation,
  fetchEligibleLebaranEngineAccounts,
  formatBulkLebaranCashFlowDescription,
  formatCycleRow,
  hydrateLebaranEngineState,
  isEffectiveLebaranAccount,
  normalizeCutOffDateOnly,
  resolveCycleEffectiveDate,
  resolveValidUserId,
  type LebaranDisbursementCycleRow,
  type LebaranDisbursementItemRow,
  type LebaranEngineAccountRow,
} from './lebaran-cycles';

function toSatkerSlug(satker: string): string {
  return satker
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function extractPayoutRefsFromNotes(notes: string | null | undefined): string[] {
  if (!notes) return [];
  const refs: string[] = [];
  const seen = new Set<string>();
  const pattern = /(?:Ref:\s*|\[payout_ref:)([A-Za-z0-9_-]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(notes)) !== null) {
    const val = match[1]?.trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      refs.push(val);
    }
  }
  return refs;
}

function buildCycleNotesWithRef(
  existingNotes: string | null | undefined,
  requestedNotes: string | null,
  payoutRef: string,
  satkerLabel: string | null
): string {
  const base = requestedNotes || (existingNotes ? existingNotes.trim() : '');
  const refTag = satkerLabel
    ? `Satker ${satkerLabel} (Ref: ${payoutRef})`
    : `Ref: ${payoutRef}`;
  if (!base) {
    return `Pencairan Massal Simpanan Lebaran • ${refTag}`;
  }
  if (base.includes(payoutRef)) {
    return base;
  }
  return `${base} • ${refTag}`;
}

function resolveMemberPayoutRef(
  explicitRef: string,
  notesRefs: string[],
  cycleId: string,
  bucketRefs: string[] | undefined
): string {
  if (explicitRef) {
    return explicitRef;
  }
  const refs = Array.isArray(bucketRefs) ? bucketRefs : [];
  for (const candidate of notesRefs) {
    if (refs.includes(candidate)) {
      return candidate;
    }
  }
  if (refs.includes(cycleId)) {
    return cycleId;
  }
  for (let i = refs.length - 1; i >= 0; i -= 1) {
    const r = refs[i];
    if (r.startsWith('LBR-')) {
      return r;
    }
  }
  return notesRefs[0] || cycleId;
}

async function handleExecutePayout(
  context: Parameters<AppPagesFunction>[0],
  body: Record<string, unknown>
): Promise<Response> {
  const actor = context.data.user!;
  const nowIso = new Date().toISOString();

  const cycleIdInput = String(body.cycle_id ?? body.cycleId ?? '').trim();
  const cycleNameInput = String(body.cycle_name ?? body.cycleName ?? '').trim();
  const satkerFilter = normalizeSatker(body.satker);
  const satkerSlug = satkerFilter ? toSatkerSlug(satkerFilter) : '';
  const rawMemberIds = Array.isArray(body.member_ids)
    ? body.member_ids
    : Array.isArray(body.memberIds)
      ? body.memberIds
      : null;
  const selectedMemberIdSet = rawMemberIds
    ? new Set(rawMemberIds.map((id) => String(id ?? '').trim()).filter(Boolean))
    : null;
  if (rawMemberIds && selectedMemberIdSet && selectedMemberIdSet.size === 0) {
    return jsonResponse(
      { error: 'Pilih minimal 1 anggota dengan saldo > Rp 0 untuk dicairkan.' },
      400
    );
  }
  const isScopedBatch = Boolean(satkerFilter || selectedMemberIdSet);
  const payoutRefInput = String(body.payout_ref ?? body.payoutRef ?? '').trim();
  const requestedNotes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  const rawDateInput =
    body.payout_date ??
    body.payoutDate ??
    body.cut_off_date ??
    body.cutOffDate ??
    body.disbursement_date ??
    body.disbursementDate;
  const parsedInputDate =
    typeof rawDateInput === 'string' ? normalizeCutOffDateOnly(rawDateInput) : null;

  let existingCycle: LebaranDisbursementCycleRow | null = null;
  let isNewCycle = false;

  if (cycleIdInput) {
    const row = await context.env.DB.prepare(
      'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
    )
      .bind(cycleIdInput)
      .first<Record<string, unknown>>();
    if (!row) {
      return jsonResponse(
        { error: `Siklus pencairan lebaran dengan ID ${cycleIdInput} tidak ditemukan.` },
        404
      );
    }
    existingCycle = formatCycleRow(row);
    if (existingCycle.status === 'REJECTED') {
      return jsonResponse(
        { error: 'Siklus pencairan lebaran tidak dapat dieksekusi karena berstatus REJECTED.' },
        400
      );
    }
    if (existingCycle.status === 'COMPLETED' && !isScopedBatch) {
      return jsonResponse(
        { error: 'Siklus pencairan lebaran sudah berstatus COMPLETED.' },
        400
      );
    }
  }

  const payoutDate =
    parsedInputDate ||
    (existingCycle ? normalizeCutOffDateOnly(existingCycle.disbursement_date) : null) ||
    (existingCycle ? normalizeCutOffDateOnly(existingCycle.cut_off_date) : null) ||
    getTodayJakartaIso();

  if (existingCycle) {
    const conflict = await context.env.DB.prepare(
      'SELECT id FROM lebaran_disbursement_cycles WHERE disbursement_date = ? AND id != ? LIMIT 1'
    )
      .bind(payoutDate, existingCycle.id)
      .first<{ id: string }>();
    if (conflict) {
      return jsonResponse(
        { error: `Tanggal pencairan ${payoutDate} sudah terdaftar pada siklus lain.` },
        409
      );
    }
  } else {
    const rowByDate = await context.env.DB.prepare(
      'SELECT * FROM lebaran_disbursement_cycles WHERE disbursement_date = ? LIMIT 1'
    )
      .bind(payoutDate)
      .first<Record<string, unknown>>();
    if (rowByDate) {
      const candidate = formatCycleRow(rowByDate);
      if (candidate.status === 'COMPLETED' && !isScopedBatch) {
        return jsonResponse(
          { error: `Tanggal pencairan ${payoutDate} sudah terdaftar pada siklus yang selesai.` },
          409
        );
      }
      existingCycle = candidate;
    } else {
      isNewCycle = true;
    }
  }

  const cycleId = existingCycle ? existingCycle.id : crypto.randomUUID();
  const payoutRef =
    payoutRefInput || (satkerSlug ? `LBR-${payoutDate}-${satkerSlug}` : cycleId);
  const periodKey = payoutDate.slice(0, 7);
  const effectiveTimestamp = buildEffectiveDisbursementTimestamp(payoutDate);

  const candidateApproverId =
    typeof body.approver_id === 'string' && body.approver_id.trim()
      ? body.approver_id.trim()
      : typeof body.approverId === 'string' && body.approverId.trim()
        ? body.approverId.trim()
        : actor.id;
  const validApproverId =
    (await resolveValidUserId(context.env.DB, candidateApproverId)) ?? actor.id;

  const eligibleAccounts = await fetchEligibleLebaranEngineAccounts(context.env.DB, {
    satker: satkerFilter,
    requirePositiveBalance: true,
    requireActiveMember: true,
  });

  const isAppendingCompletedSatker = Boolean(
    existingCycle && existingCycle.status === 'COMPLETED' && isScopedBatch
  );

  let existingItems: Array<{ member_id: string; amount_disbursed: number }> = [];
  if (isAppendingCompletedSatker) {
    const itemsRes = await context.env.DB.prepare(
      'SELECT member_id, amount_disbursed FROM lebaran_disbursement_items WHERE cycle_id = ?'
    )
      .bind(cycleId)
      .all<{ member_id: string; amount_disbursed: number }>();
    existingItems = itemsRes.results ?? [];
  }

  const existingMemberIds = new Set(existingItems.map((it) => it.member_id));
  const accountsToDisburse = eligibleAccounts.filter((acc) => {
    if (existingMemberIds.has(acc.member_id)) return false;
    if (selectedMemberIdSet && !selectedMemberIdSet.has(acc.member_id)) return false;
    return true;
  });

  if (!cycleIdInput && accountsToDisburse.length === 0) {
    return jsonResponse(
      {
        error: satkerFilter
          ? `Tidak ada rekening Simpanan Lebaran aktif dengan saldo > Rp 0 pada Satker ${satkerFilter}.`
          : 'Tidak ada rekening Simpanan Lebaran aktif dengan saldo > Rp 0 untuk dicairkan.',
      },
      400
    );
  }

  const memberStatements: D1PreparedStatement[] = [];
  let batchCount = 0;
  let batchTotal = 0;

  for (const acc of accountsToDisburse) {
    const balanceVal = toIntRupiah(acc.balance, 0);
    if (balanceVal <= 0) continue;

    const state = hydrateLebaranEngineState(acc);
    const { nextState, payoutAmount } = applySafeLebaranMassPayout(
      state,
      periodKey,
      payoutDate,
      payoutRef
    );

    memberStatements.push(
      buildUpdateMemberDepositEngineStmt(context.env.DB, nextState, nowIso),
      context.env.DB.prepare(
        `INSERT INTO lebaran_disbursement_items (
           id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        cycleId,
        acc.member_id,
        acc.nrp || null,
        acc.nama || null,
        acc.bank_account_number || null,
        payoutAmount,
        effectiveTimestamp
      )
    );

    batchCount += 1;
    batchTotal += payoutAmount;
  }

  if (existingCycle && !isAppendingCompletedSatker) {
    await context.env.DB.batch([
      context.env.DB.prepare('DELETE FROM lebaran_disbursement_items WHERE cycle_id = ?').bind(
        cycleId
      ),
      context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(cycleId),
    ]);
  }

  const cycleName =
    cycleNameInput ||
    existingCycle?.cycle_name ||
    `Pencairan Simpanan Lebaran ${payoutDate.slice(0, 4)}`;
  const cycleNotes = buildCycleNotesWithRef(
    existingCycle?.notes,
    requestedNotes,
    payoutRef,
    satkerFilter
  );

  const priorCount = isAppendingCompletedSatker ? existingItems.length : 0;
  const priorTotal = isAppendingCompletedSatker
    ? existingItems.reduce((s, it) => s + toIntRupiah(it.amount_disbursed, 0), 0)
    : 0;
  const totalCycleMembers = priorCount + batchCount;
  const totalCycleAmount = priorTotal + batchTotal;

  // Parent cycle row MUST be inserted BEFORE child lebaran_disbursement_items rows
  // so SQLite/D1 foreign key constraint (cycle_id REFERENCES lebaran_disbursement_cycles(id)) passes.
  if (isNewCycle) {
    const insertCycleStmt = context.env.DB.prepare(
      `INSERT INTO lebaran_disbursement_cycles (
         id, cycle_name, disbursement_date, cut_off_date, source_type,
         total_members, total_amount, status, notes, created_by, approved_by, approved_at,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'MASSAL', ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?)`
    ).bind(
      cycleId,
      cycleName,
      payoutDate,
      effectiveTimestamp,
      totalCycleMembers,
      totalCycleAmount,
      cycleNotes,
      validApproverId,
      validApproverId,
      effectiveTimestamp,
      effectiveTimestamp,
      nowIso
    );
    memberStatements.unshift(insertCycleStmt);
  }

  if (memberStatements.length > 0) {
    await executeChunkedBatch(context.env.DB, memberStatements, 40);
  }

  const finalStatements: D1PreparedStatement[] = [];
  let cashFlowId: string | null = null;

  if (batchCount > 0 && batchTotal > 0) {
    const cfLabel = satkerFilter ? `${cycleName} — Satker ${satkerFilter}` : cycleName;
    const cfDesc = formatBulkLebaranCashFlowDescription(cfLabel, batchCount, batchTotal);
    const cfPrepared = await prepareUpsertConsolidatedCashFlowStmt(context.env.DB, {
      referenceId: payoutRef,
      direction: 'out',
      amount: batchTotal,
      category: 'PENARIKAN_SIMPANAN',
      description: cfDesc,
      transactionDate: payoutDate,
      createdBy: validApproverId,
      nowIso,
      mergeDescription:
        payoutRef === cycleId
          ? (_existingDesc, nextAmt) =>
              formatBulkLebaranCashFlowDescription(cycleName, totalCycleMembers, nextAmt)
          : undefined,
    });
    if (cfPrepared.stmt) {
      finalStatements.push(cfPrepared.stmt);
      cashFlowId = cfPrepared.cashFlowId;
    }
  }

  if (!isNewCycle) {
    finalStatements.push(
      context.env.DB.prepare(
        `UPDATE lebaran_disbursement_cycles
         SET cycle_name = ?,
             disbursement_date = ?,
             cut_off_date = ?,
             source_type = 'MASSAL',
             status = 'COMPLETED',
             approved_by = ?,
             approved_at = ?,
             total_members = ?,
             total_amount = ?,
             notes = ?,
             updated_at = ?
         WHERE id = ?`
      ).bind(
        cycleName,
        payoutDate,
        effectiveTimestamp,
        validApproverId,
        effectiveTimestamp,
        totalCycleMembers,
        totalCycleAmount,
        cycleNotes,
        nowIso,
        cycleId
      )
    );
  }

  const minAffectedDate = pickEarliestDate(
    payoutDate,
    existingCycle ? normalizeCutOffDateOnly(existingCycle.disbursement_date) : null,
    existingCycle ? normalizeCutOffDateOnly(existingCycle.cut_off_date) : null
  );
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(context.env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    finalStatements.push(dirtyStmt);
  }

  if (batchCount > 0) {
    finalStatements.push(buildBumpMemberDepositsSyncStmt(context.env.DB));
  }

  await executeChunkedBatch(context.env.DB, finalStatements, 40);

  if (batchCount > 0) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  return jsonResponse(
    {
      success: true,
      action: 'execute',
      cycleId,
      cycle_id: cycleId,
      payoutDate,
      payout_date: payoutDate,
      payoutRef,
      payout_ref: payoutRef,
      satker: satkerFilter,
      totalMembers: batchCount,
      total_members: batchCount,
      totalAmount: batchTotal,
      total_amount: batchTotal,
      cycleTotalMembers: totalCycleMembers,
      cycleTotalAmount: totalCycleAmount,
      cashFlowId,
      executionMode: 'rpc',
    },
    200
  );
}

async function handleCancelPencairan(
  context: Parameters<AppPagesFunction>[0],
  params: {
    cycleId: string;
    memberId: string;
    payoutRef: string;
    reason: string | null;
  }
): Promise<Response> {
  const { cycleId, memberId, payoutRef, reason } = params;
  if (!cycleId) {
    return jsonResponse({ error: 'ID siklus pencairan (cycle_id) wajib diisi.' }, 400);
  }

  const cycleRow = await context.env.DB.prepare(
    'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
  )
    .bind(cycleId)
    .first<Record<string, unknown>>();

  if (!cycleRow) {
    return jsonResponse(
      { error: `Siklus pencairan lebaran dengan ID ${cycleId} tidak ditemukan.` },
      404
    );
  }

  const cycle = formatCycleRow(cycleRow);
  const allItemsRes = await context.env.DB.prepare(
    `SELECT id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
     FROM lebaran_disbursement_items
     WHERE cycle_id = ?`
  )
    .bind(cycleId)
    .all<LebaranDisbursementItemRow>();

  const allItems = (allItemsRes.results ?? []).map((it) => ({
    ...it,
    amount_disbursed: toIntRupiah(it.amount_disbursed, 0),
  }));

  const targetItems = memberId
    ? allItems.filter((it) => it.member_id === memberId)
    : allItems;

  if (targetItems.length === 0) {
    return jsonResponse(
      {
        error: memberId
          ? 'Item pencairan anggota pada siklus ini tidak ditemukan.'
          : 'Tidak ada item pencairan pada siklus ini untuk dibatalkan.',
      },
      memberId ? 404 : 400
    );
  }

  const targetMemberIds = Array.from(new Set(targetItems.map((it) => it.member_id)));
  const accountByMemberId = new Map<string, LebaranEngineAccountRow>();

  for (let i = 0; i < targetMemberIds.length; i += 80) {
    const slice = targetMemberIds.slice(i, i + 80);
    const placeholders = slice.map(() => '?').join(', ');
    const accRes = await context.env.DB.prepare(
      `SELECT
         md.id AS member_deposit_id,
         md.member_id,
         md.deposit_type_id,
         COALESCE(NULLIF(TRIM(md.deposit_type_code), ''), dt.code) AS deposit_type_code,
         dt.name AS deposit_type_name,
         dt.usage_mode AS dt_usage_mode,
         md.balance,
         md.total_in_all_time,
         md.total_out_all_time,
         md.last_paid_period,
         md.custom_monthly_rate,
         md.status,
         md.is_terminated,
         md.monthly_summary_json,
         md.yearly_summary_json,
         a.nrp,
         a.nama,
         a.satker,
         a.tanggal_lahir,
         a.bank_account_number,
         a.bank_name,
         a.joined_at,
         a.created_at AS member_created_at
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       JOIN anggota a ON a.id = md.member_id
       WHERE md.member_id IN (${placeholders})`
    )
      .bind(...slice)
      .all<LebaranEngineAccountRow>();

    for (const row of accRes.results ?? []) {
      if (!isEffectiveLebaranAccount(row)) continue;
      if (!accountByMemberId.has(row.member_id)) {
        accountByMemberId.set(row.member_id, row);
      }
    }
  }

  const effectiveDate =
    resolveCycleEffectiveDate(cycle) ||
    normalizeCutOffDateOnly(targetItems[0]?.created_at) ||
    getTodayJakartaIso();
  const periodKey = effectiveDate.slice(0, 7);
  const notesRefs = extractPayoutRefsFromNotes(cycle.notes);
  const nowIso = new Date().toISOString();

  const updateStmts: D1PreparedStatement[] = [];
  const cashFlowReversals = new Map<string, { amount: number; count: number }>();
  let totalRestoredAmount = 0;

  for (const item of targetItems) {
    const amountDisbursed = toIntRupiah(item.amount_disbursed, 0);
    const acc = accountByMemberId.get(item.member_id);
    if (!acc) {
      return jsonResponse(
        {
          error: `Rekening Simpanan Lebaran untuk anggota ${item.member_name || item.member_id} tidak ditemukan.`,
        },
        404
      );
    }

    if (amountDisbursed > 0) {
      const state = hydrateLebaranEngineState(acc);
      const itemRef = resolveMemberPayoutRef(
        payoutRef,
        notesRefs,
        cycleId,
        state.monthly_summary[periodKey]?.refs
      );

      let nextState;
      try {
        nextState = applySafeCancelLebaranPayout(state, periodKey, amountDisbursed, itemRef);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Gagal melakukan cancel pencairan simpanan lebaran.';
        return jsonResponse({ error: msg }, 400);
      }

      // Update in-memory snapshot in case duplicate items ever target same account
      acc.balance = nextState.balance;
      acc.total_in_all_time = nextState.total_in_all_time;
      acc.total_out_all_time = nextState.total_out_all_time;
      acc.monthly_summary_json = JSON.stringify(nextState.monthly_summary);
      acc.yearly_summary_json = JSON.stringify(nextState.yearly_summary);

      updateStmts.push(buildUpdateMemberDepositEngineStmt(context.env.DB, nextState, nowIso));

      const prevRev = cashFlowReversals.get(itemRef) ?? { amount: 0, count: 0 };
      cashFlowReversals.set(itemRef, {
        amount: prevRev.amount + amountDisbursed,
        count: prevRev.count + 1,
      });
      totalRestoredAmount += amountDisbursed;
    }

    updateStmts.push(
      context.env.DB.prepare('DELETE FROM lebaran_disbursement_items WHERE id = ?').bind(item.id)
    );
  }

  if (updateStmts.length > 0) {
    await executeChunkedBatch(context.env.DB, updateStmts, 40);
  }

  const remainingItemsCount = Math.max(0, allItems.length - targetItems.length);
  const totalAllAmount = allItems.reduce((s, it) => s + toIntRupiah(it.amount_disbursed, 0), 0);
  const remainingAmount = Math.max(0, totalAllAmount - totalRestoredAmount);
  const nextStatus =
    remainingItemsCount === 0 || remainingAmount <= 0 ? 'REJECTED' : cycle.status;

  const nextNotes =
    reason && nextStatus === 'REJECTED'
      ? cycle.notes
        ? `${cycle.notes} | Cancel Pencairan: ${reason}`
        : `Cancel Pencairan: ${reason}`
      : cycle.notes;

  const finalStatements: D1PreparedStatement[] = [];

  for (const [refKey, rev] of cashFlowReversals.entries()) {
    let cfPrepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(context.env.DB, {
      referenceId: refKey,
      direction: 'out',
      reverseAmount: rev.amount,
      mergeDescription: (_existingDesc, remaining) =>
        formatBulkLebaranCashFlowDescription(cycle.cycle_name, remainingItemsCount, remaining),
    });
    if (cfPrepared.action === 'not_found' && refKey !== cycleId) {
      cfPrepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(context.env.DB, {
        referenceId: cycleId,
        direction: 'out',
        reverseAmount: rev.amount,
        mergeDescription: (_existingDesc, remaining) =>
          formatBulkLebaranCashFlowDescription(cycle.cycle_name, remainingItemsCount, remaining),
      });
    }
    if (cfPrepared.stmt) {
      finalStatements.push(cfPrepared.stmt);
    }
  }

  finalStatements.push(
    context.env.DB.prepare(
      `UPDATE lebaran_disbursement_cycles
       SET total_members = ?,
           total_amount = ?,
           status = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ?`
    ).bind(
      remainingItemsCount,
      remainingAmount,
      nextStatus,
      nextNotes,
      nowIso,
      cycleId
    )
  );

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(context.env.DB, effectiveDate, nowIso);
  if (dirtyStmt) {
    finalStatements.push(dirtyStmt);
  }
  finalStatements.push(buildBumpMemberDepositsSyncStmt(context.env.DB));

  await executeChunkedBatch(context.env.DB, finalStatements, 40);
  await safeRecalculateDashboardMetrics(context.env.DB);

  return jsonResponse(
    {
      success: true,
      action: 'cancel_pencairan',
      cycleId,
      cycle_id: cycleId,
      cancelledMembers: targetItems.length,
      cancelled_members: targetItems.length,
      restoredAmount: totalRestoredAmount,
      restored_amount: totalRestoredAmount,
      remainingMembers: remainingItemsCount,
      remaining_members: remainingItemsCount,
      remainingAmount,
      remaining_amount: remainingAmount,
      cycleStatus: nextStatus,
      reason,
    },
    200
  );
}

/**
 * GET /api/deposits/lebaran-payout
 * Mengembalikan simulasi pencairan massal 100% dari saldo member_deposits (opsional filter ?satker=).
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const cutOffDate =
    (url.searchParams.get('cut_off_date') || url.searchParams.get('payout_date') || '').trim() ||
    undefined;
  const satker = normalizeSatker(url.searchParams.get('satker'));

  const simulation = await computeLebaranSimulation(env.DB, cutOffDate, satker ?? undefined);
  return jsonResponse({ simulation, ...simulation, satker }, 200);
};

/**
 * POST /api/deposits/lebaran-payout
 * Mendukung action='execute' (default) dan action='cancel_pencairan'.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action =
    typeof body.action === 'string' && body.action.trim()
      ? body.action.trim().toLowerCase()
      : 'execute';

  if (action === 'cancel_pencairan' || action === 'cancel_payout') {
    const cycleId = String(body.cycle_id ?? body.cycleId ?? body.id ?? '').trim();
    const memberId = String(body.member_id ?? body.memberId ?? '').trim();
    const payoutRef = String(body.payout_ref ?? body.payoutRef ?? '').trim();
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;
    return handleCancelPencairan(context, { cycleId, memberId, payoutRef, reason });
  }

  if (action === 'execute') {
    return handleExecutePayout(context, body);
  }

  return jsonResponse(
    { error: "Action tidak valid. Gunakan 'execute' atau 'cancel_pencairan'." },
    400
  );
};

/**
 * DELETE /api/deposits/lebaran-payout
 * Membatalkan pencairan (cancel pencairan) per anggota atau per siklus.
 */
export const onRequestDelete: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const body = (await parseJsonBody(context.request)) ?? {};

  const cycleId = String(
    body.cycle_id ??
      body.cycleId ??
      body.id ??
      url.searchParams.get('cycle_id') ??
      url.searchParams.get('cycleId') ??
      url.searchParams.get('id') ??
      ''
  ).trim();
  const memberId = String(
    body.member_id ??
      body.memberId ??
      url.searchParams.get('member_id') ??
      url.searchParams.get('memberId') ??
      ''
  ).trim();
  const payoutRef = String(
    body.payout_ref ??
      body.payoutRef ??
      url.searchParams.get('payout_ref') ??
      url.searchParams.get('payoutRef') ??
      ''
  ).trim();
  const rawReason = body.reason ?? url.searchParams.get('reason');
  const reason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;

  return handleCancelPencairan(context, { cycleId, memberId, payoutRef, reason });
};
