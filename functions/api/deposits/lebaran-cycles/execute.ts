import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../../lib/types';
import {
  buildEffectiveDisbursementTimestamp,
  computeLebaranSimulation,
  formatBulkLebaranCashFlowDescription,
  normalizeCutOffDateOnly,
  resolveValidUserId,
  type LebaranDisbursementCycleRow,
} from '../lebaran-cycles';

/**
 * POST /api/deposits/lebaran-cycles/execute
 * Mengeksekusi pencairan massal simpanan lebaran secara atomik di Cloudflare D1.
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

  const cycleId = String(body.cycle_id ?? body.cycleId ?? '').trim();
  if (!cycleId) {
    return jsonResponse({ error: 'ID siklus pencairan (cycle_id) wajib diisi.' }, 400);
  }

  const cycle = await context.env.DB.prepare(
    'SELECT * FROM lebaran_disbursement_cycles WHERE id = ? LIMIT 1'
  )
    .bind(cycleId)
    .first<LebaranDisbursementCycleRow>();

  if (!cycle) {
    return jsonResponse(
      { error: `Siklus pencairan lebaran dengan ID ${cycleId} tidak ditemukan.` },
      404
    );
  }

  if (cycle.status !== 'DRAFT' && cycle.status !== 'APPROVED') {
    return jsonResponse(
      {
        error: `Siklus pencairan lebaran tidak dapat dieksekusi karena berstatus ${cycle.status}.`,
      },
      400
    );
  }

  const rawCutOffInput =
    typeof body.cut_off_date === 'string'
      ? body.cut_off_date
      : typeof body.cutOffDate === 'string'
        ? body.cutOffDate
        : undefined;

  const effectiveDateOnly =
    normalizeCutOffDateOnly(rawCutOffInput) ||
    normalizeCutOffDateOnly(cycle.cut_off_date) ||
    normalizeCutOffDateOnly(cycle.disbursement_date) ||
    getTodayJakartaIso();

  const conflictingCycle = await context.env.DB.prepare(
    'SELECT id FROM lebaran_disbursement_cycles WHERE disbursement_date = ? AND id != ? LIMIT 1'
  )
    .bind(effectiveDateOnly, cycleId)
    .first<{ id: string }>();

  if (conflictingCycle) {
    return jsonResponse(
      {
        error: `Tanggal pencairan ${effectiveDateOnly} sudah terdaftar pada siklus lain.`,
      },
      409
    );
  }

  const actor = context.data.user;
  const candidateApproverId =
    typeof body.approver_id === 'string' && body.approver_id.trim()
      ? body.approver_id.trim()
      : typeof body.approverId === 'string' && body.approverId.trim()
        ? body.approverId.trim()
        : actor.id;
  const validApproverId =
    (await resolveValidUserId(context.env.DB, candidateApproverId)) ?? actor.id;

  const effectiveTimestamp = buildEffectiveDisbursementTimestamp(effectiveDateOnly);
  const yearStr = effectiveDateOnly.slice(0, 4);
  const nowIso = new Date().toISOString();

  const simulation = await computeLebaranSimulation(context.env.DB, effectiveDateOnly);

  const memberStatements: D1PreparedStatement[] = [];
  let actualDisbursedCount = 0;
  let actualDisbursedTotal = 0;

  for (const m of simulation.members) {
    const eligibleAmt = toIntRupiah(m.eligibleAmount, 0);
    if (!m.memberDepositId || eligibleAmt <= 0) continue;

    const refNo = `KW-THR-${yearStr}-${(m.nrp || 'ANGGOTA').trim() || 'ANGGOTA'}`;
    const desc = `Pencairan Massal Simpanan Lebaran - ${cycle.cycle_name}`;
    const txId = crypto.randomUUID();
    const itemId = crypto.randomUUID();

    memberStatements.push(
      context.env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           transaction_date, payment_method, reference_no,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'withdrawal', ?, 'transfer', ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        m.memberDepositId,
        eligibleAmt,
        effectiveDateOnly,
        refNo,
        desc,
        'Pencairan Massal Simpanan Lebaran',
        validApproverId,
        effectiveTimestamp
      ),
      context.env.DB.prepare(
        `UPDATE member_deposits
         SET balance = MAX(
               0,
               COALESCE(
                 (
                   SELECT SUM(
                     CASE
                       WHEN transaction_type = 'deposit' THEN amount
                       WHEN transaction_type = 'withdrawal' THEN -amount
                       ELSE 0
                     END
                   )
                   FROM deposit_transactions
                   WHERE member_deposit_id = member_deposits.id
                 ),
                 0
               )
             ),
             updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, m.memberDepositId),
      context.env.DB.prepare(
        `INSERT INTO lebaran_disbursement_items (
           id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        itemId,
        cycleId,
        m.memberId,
        m.nrp || null,
        m.nama || null,
        m.bankAccount || null,
        eligibleAmt,
        effectiveTimestamp
      )
    );

    actualDisbursedCount += 1;
    actualDisbursedTotal += eligibleAmt;
  }

  // Bersihkan item/cash_flow lama milik cycleId sebelum menyisipkan batch baru
  await context.env.DB.batch([
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_items WHERE cycle_id = ?').bind(
      cycleId
    ),
    context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(cycleId),
  ]);

  if (memberStatements.length > 0) {
    await executeChunkedBatch(context.env.DB, memberStatements, 40);
  }

  const finalStatements: D1PreparedStatement[] = [];

  if (actualDisbursedCount > 0 && actualDisbursedTotal > 0) {
    const cashFlowDesc = formatBulkLebaranCashFlowDescription(
      cycle.cycle_name,
      actualDisbursedCount,
      actualDisbursedTotal
    );
    finalStatements.push(
      context.env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'out', ?, 'PENARIKAN_SIMPANAN', ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        actualDisbursedTotal,
        cycleId,
        cashFlowDesc,
        effectiveDateOnly,
        validApproverId,
        effectiveTimestamp
      )
    );
  }

  finalStatements.push(
    context.env.DB.prepare(
      `UPDATE lebaran_disbursement_cycles
       SET disbursement_date = ?,
           cut_off_date = ?,
           source_type = 'MASSAL',
           status = 'COMPLETED',
           approved_by = ?,
           approved_at = ?,
           created_at = ?,
           total_members = ?,
           total_amount = ?,
           updated_at = ?
       WHERE id = ?`
    ).bind(
      effectiveDateOnly,
      effectiveTimestamp,
      validApproverId,
      effectiveTimestamp,
      effectiveTimestamp,
      actualDisbursedCount,
      actualDisbursedTotal,
      nowIso,
      cycleId
    )
  );

  const minAffectedDate = pickEarliestDate(
    effectiveDateOnly,
    normalizeCutOffDateOnly(cycle.disbursement_date),
    normalizeCutOffDateOnly(cycle.cut_off_date)
  );
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(context.env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    finalStatements.push(dirtyStmt);
  }

  await executeChunkedBatch(context.env.DB, finalStatements, 40);

  if (actualDisbursedCount > 0) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  await writeAuditLog(context.env.DB, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'lebaran_disbursement_cycles',
    recordId: cycleId,
    entityName: 'lebaran_disbursement_cycles',
    entityId: cycleId,
    action: 'EXECUTE',
    newData: {
      cycle_id: cycleId,
      cycle_name: cycle.cycle_name,
      disbursement_date: effectiveDateOnly,
      cut_off_date: effectiveTimestamp,
      total_members: actualDisbursedCount,
      total_amount: actualDisbursedTotal,
      approved_by: validApproverId,
      status: 'COMPLETED',
    },
    notes: `Eksekusi massal pencairan simpanan lebaran: ${cycle.cycle_name} (${actualDisbursedCount} anggota, total Rp ${actualDisbursedTotal})`,
  });

  return jsonResponse(
    {
      success: true,
      cycleId,
      cycle_id: cycleId,
      totalMembers: actualDisbursedCount,
      total_members: actualDisbursedCount,
      totalAmount: actualDisbursedTotal,
      total_amount: actualDisbursedTotal,
      executionMode: 'rpc',
    },
    200
  );
};
