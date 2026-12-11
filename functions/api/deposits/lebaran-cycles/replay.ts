import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  toIntRupiah,
} from '../../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../../lib/dashboardMetrics';
import { buildMarkAllFiscalMonthsDirtyStmt } from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../../lib/types';
import {
  buildEffectiveDisbursementTimestamp,
  isLebaranDepositType,
  normalizeCutOffDateOnly,
  resolveValidUserId,
  type LebaranDisbursementCycleRow,
} from '../lebaran-cycles';

interface ReplayMemberDepositRow {
  member_deposit_id: string;
  member_id: string;
  deposit_type_code: string;
  deposit_type_name: string;
  nrp: string;
  nama: string;
  bank_account_number: string | null;
  joined_at: string | null;
  member_created_at: string | null;
}

interface ReplayTxRow {
  id: string;
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  transaction_date: string | null;
  created_at: string | null;
}

interface InMemoryTxEntry {
  amount: number;
  transaction_type: string;
  dateStr: string;
}

/**
 * POST /api/deposits/lebaran-cycles/replay
 * Porting logika replay_lebaran_disbursement_cycles ke Cloudflare D1:
 * membersihkan penarikan lebaran hasil pencairan/replay sebelumnya,
 * memutar ulang seluruh siklus secara kronologis (ASC), dan menyinkronkan saldo akhir member_deposits.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user;
  const validActorId = (await resolveValidUserId(context.env.DB, actor.id)) ?? actor.id;
  const nowIso = new Date().toISOString();

  // 1. Bersihkan seluruh transaksi penarikan simpanan lebaran hasil pencairan/replay sebelumnya & item penerima
  await context.env.DB.batch([
    context.env.DB.prepare(
      `DELETE FROM deposit_transactions
       WHERE transaction_type = 'withdrawal'
         AND (
           LOWER(COALESCE(description, '')) LIKE '%pencairan%simpanan lebaran%'
           OR LOWER(COALESCE(description, '')) LIKE '%pencairan massal simpanan lebaran%'
           OR LOWER(COALESCE(notes, '')) LIKE '%pencairan%simpanan lebaran%'
           OR UPPER(COALESCE(reference_no, '')) LIKE 'KW-THR-%'
         )`
    ),
    context.env.DB.prepare('DELETE FROM lebaran_disbursement_items'),
  ]);

  // 2. Muat seluruh siklus, rekening simpanan lebaran, dan mutasi tersisa
  const [cyclesRes, activeMdsRes, remainingTxsRes] = await Promise.all([
    context.env.DB.prepare(
      `SELECT *
       FROM lebaran_disbursement_cycles
       ORDER BY COALESCE(NULLIF(disbursement_date, ''), cut_off_date, created_at) ASC`
    ).all<LebaranDisbursementCycleRow>(),
    context.env.DB.prepare(
      `SELECT
         md.id AS member_deposit_id,
         md.member_id,
         dt.code AS deposit_type_code,
         dt.name AS deposit_type_name,
         a.nrp,
         a.nama,
         a.bank_account_number,
         a.joined_at,
         a.created_at AS member_created_at
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       JOIN anggota a ON a.id = md.member_id
       WHERE (
         UPPER(dt.code) LIKE '%LEBARAN%'
         OR UPPER(dt.code) IN ('SL', 'THR')
         OR LOWER(dt.name) LIKE '%lebaran%'
         OR LOWER(dt.name) LIKE '%hari raya%'
       )
       ORDER BY a.nama ASC`
    ).all<ReplayMemberDepositRow>(),
    context.env.DB.prepare(
      `SELECT
         tx.id,
         tx.member_deposit_id,
         tx.amount,
         tx.transaction_type,
         tx.transaction_date,
         tx.created_at
       FROM deposit_transactions tx
       JOIN member_deposits md ON md.id = tx.member_deposit_id
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       WHERE (
         UPPER(dt.code) LIKE '%LEBARAN%'
         OR UPPER(dt.code) IN ('SL', 'THR')
         OR LOWER(dt.name) LIKE '%lebaran%'
         OR LOWER(dt.name) LIKE '%hari raya%'
       )`
    ).all<ReplayTxRow>(),
  ]);

  const activeMds = (activeMdsRes.results ?? []).filter((md) =>
    isLebaranDepositType(md.deposit_type_code, md.deposit_type_name)
  );

  const txsByMd = new Map<string, InMemoryTxEntry[]>();
  for (const tx of remainingTxsRes.results ?? []) {
    const list = txsByMd.get(tx.member_deposit_id) || [];
    const dateStr =
      normalizeCutOffDateOnly(tx.transaction_date) ||
      normalizeCutOffDateOnly(tx.created_at) ||
      '';
    list.push({
      amount: toIntRupiah(tx.amount, 0),
      transaction_type: tx.transaction_type,
      dateStr,
    });
    txsByMd.set(tx.member_deposit_id, list);
  }

  const sortedCycles = [...(cyclesRes.results ?? [])].sort((a, b) => {
    const dateA =
      normalizeCutOffDateOnly(a.disbursement_date) ||
      normalizeCutOffDateOnly(a.cut_off_date) ||
      normalizeCutOffDateOnly(a.created_at) ||
      '';
    const dateB =
      normalizeCutOffDateOnly(b.disbursement_date) ||
      normalizeCutOffDateOnly(b.cut_off_date) ||
      normalizeCutOffDateOnly(b.created_at) ||
      '';
    return dateA.localeCompare(dateB);
  });

  const statements: D1PreparedStatement[] = [];
  let totalRecipientsAll = 0;
  let totalAmountAll = 0;

  // 3. Replay berantai dari tanggal tertua ASC
  for (const cycle of sortedCycles) {
    const cycleDateStr =
      normalizeCutOffDateOnly(cycle.disbursement_date) ||
      normalizeCutOffDateOnly(cycle.cut_off_date) ||
      normalizeCutOffDateOnly(cycle.created_at) ||
      getTodayJakartaIso();
    const yearStr = cycleDateStr.slice(0, 4);
    const cycleTimestamp = buildEffectiveDisbursementTimestamp(cycleDateStr);

    let cycleMembersCount = 0;
    let cycleTotalAmount = 0;

    for (const md of activeMds) {
      const joinDateStr =
        normalizeCutOffDateOnly(md.joined_at) ||
        normalizeCutOffDateOnly(md.member_created_at) ||
        '';
      if (joinDateStr && joinDateStr > cycleDateStr) {
        continue;
      }

      const mdTxs = txsByMd.get(md.member_deposit_id) || [];
      let saldo = 0;
      for (const tx of mdTxs) {
        if (tx.dateStr && tx.dateStr <= cycleDateStr) {
          if (tx.transaction_type === 'deposit') {
            saldo += tx.amount;
          } else if (tx.transaction_type === 'withdrawal') {
            saldo -= tx.amount;
          }
        }
      }

      if (saldo > 0) {
        const refNo = `KW-THR-${yearStr}-${(md.nrp || 'ANGGOTA').trim() || 'ANGGOTA'}`;
        const desc = `Pencairan Massal Simpanan Lebaran - ${cycle.cycle_name}`;

        mdTxs.push({
          amount: saldo,
          transaction_type: 'withdrawal',
          dateStr: cycleDateStr,
        });
        txsByMd.set(md.member_deposit_id, mdTxs);

        statements.push(
          context.env.DB.prepare(
            `INSERT INTO deposit_transactions (
               id, member_deposit_id, amount, transaction_type,
               transaction_date, payment_method, reference_no,
               description, notes, created_by, created_at
             ) VALUES (?, ?, ?, 'withdrawal', ?, 'transfer', ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            md.member_deposit_id,
            saldo,
            cycleDateStr,
            refNo,
            desc,
            'Pencairan Simpanan Lebaran (Replay Timeline)',
            validActorId,
            cycleTimestamp
          ),
          context.env.DB.prepare(
            `INSERT INTO lebaran_disbursement_items (
               id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            cycle.id,
            md.member_id,
            md.nrp || null,
            md.nama || null,
            md.bank_account_number || null,
            saldo,
            cycleTimestamp
          )
        );

        cycleMembersCount += 1;
        cycleTotalAmount += saldo;
      }
    }

    statements.push(
      context.env.DB.prepare(
        `UPDATE lebaran_disbursement_cycles
         SET total_members = ?,
             total_amount = ?,
             status = 'COMPLETED',
             updated_at = ?
         WHERE id = ?`
      ).bind(cycleMembersCount, cycleTotalAmount, nowIso, cycle.id)
    );

    totalRecipientsAll += cycleMembersCount;
    totalAmountAll += cycleTotalAmount;
  }

  // 4. Sinkronkan ulang saldo akhir seluruh rekening Simpanan Lebaran di member_deposits
  for (const md of activeMds) {
    const mdTxs = txsByMd.get(md.member_deposit_id) || [];
    let finalBalance = 0;
    for (const tx of mdTxs) {
      if (tx.transaction_type === 'deposit') {
        finalBalance += tx.amount;
      } else if (tx.transaction_type === 'withdrawal') {
        finalBalance -= tx.amount;
      }
    }
    const safeBalance = Math.max(0, finalBalance);

    statements.push(
      context.env.DB.prepare(
        'UPDATE member_deposits SET balance = ?, updated_at = ? WHERE id = ?'
      ).bind(safeBalance, nowIso, md.member_deposit_id)
    );
  }

  const dirtyStmt = buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso);
  if (statements.length > 0) {
    statements.push(dirtyStmt);
    await executeChunkedBatch(context.env.DB, statements, 40);
  } else {
    await dirtyStmt.run();
  }

  await safeRecalculateDashboardMetrics(context.env.DB);

  await writeAuditLog(context.env.DB, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'lebaran_disbursement_cycles',
    recordId: 'replay-all',
    entityName: 'lebaran_disbursement_cycles',
    entityId: 'replay-all',
    action: 'REPLAY',
    newData: {
      totalCycles: sortedCycles.length,
      totalRecipients: totalRecipientsAll,
      totalAmount: totalAmountAll,
    },
    notes: `Replay timeline pencairan lebaran (${sortedCycles.length} siklus, ${totalRecipientsAll} penerima, Rp ${totalAmountAll})`,
  });

  return jsonResponse(
    {
      success: true,
      totalCycles: sortedCycles.length,
      total_cycles: sortedCycles.length,
      totalRecipients: totalRecipientsAll,
      total_recipients: totalRecipientsAll,
      totalAmount: totalAmountAll,
      total_amount: totalAmountAll,
      mode: 'rpc',
    },
    200
  );
};
