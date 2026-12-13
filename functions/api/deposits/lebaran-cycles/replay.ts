import {
  rebuildDepositSummaries,
  type DepositEngineState,
} from '../../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  toIntRupiah,
} from '../../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../../lib/dashboardMetrics';
import {
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
} from '../../../lib/depositEngineD1';
import { buildMarkAllFiscalMonthsDirtyStmt } from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../../lib/types';
import {
  applySafeCancelLebaranPayout,
  buildEffectiveDisbursementTimestamp,
  fetchEligibleLebaranEngineAccounts,
  formatCycleRow,
  hydrateLebaranEngineState,
  normalizeCutOffDateOnly,
  resolveCycleEffectiveDate,
  type LebaranDisbursementCycleRow,
  type LebaranDisbursementItemRow,
  type LebaranEngineAccountRow,
} from '../lebaran-cycles';

function resolveReplayPayoutRef(
  cycleId: string,
  bucketRefs: string[] | undefined
): string {
  const refs = Array.isArray(bucketRefs) ? bucketRefs : [];
  if (refs.includes(cycleId)) return cycleId;
  for (let i = refs.length - 1; i >= 0; i -= 1) {
    if (refs[i].startsWith('LBR-')) return refs[i];
  }
  return cycleId;
}

/**
 * POST /api/deposits/lebaran-cycles/replay
 * Memutar ulang timeline pencairan simpanan lebaran secara kronologis (ASC) berbasis
 * Engine 2 (`member_deposits.monthly_summary_json` & `lebaran_disbursement_cycles`)
 * tanpa menyentuh `deposit_transactions` maupun `audit_logs`.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const nowIso = new Date().toISOString();

  // 1. Muat seluruh siklus, rekening simpanan lebaran (Engine 2), dan item pencairan sebelumnya
  const [cyclesRes, activeMds, existingItemsRes] = await Promise.all([
    context.env.DB.prepare(
      `SELECT *
       FROM lebaran_disbursement_cycles
       WHERE UPPER(COALESCE(status, 'DRAFT')) != 'REJECTED'
       ORDER BY COALESCE(NULLIF(disbursement_date, ''), cut_off_date, created_at) ASC`
    ).all<Record<string, unknown>>(),
    fetchEligibleLebaranEngineAccounts(context.env.DB, {
      requirePositiveBalance: false,
      requireActiveMember: false,
    }),
    context.env.DB.prepare(
      `SELECT id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
       FROM lebaran_disbursement_items`
    ).all<LebaranDisbursementItemRow>(),
  ]);

  const sortedCycles: LebaranDisbursementCycleRow[] = (cyclesRes.results ?? [])
    .map(formatCycleRow)
    .filter((c) => c.status !== 'REJECTED')
    .sort((a, b) => {
      const dateA = resolveCycleEffectiveDate(a) || '';
      const dateB = resolveCycleEffectiveDate(b) || '';
      return dateA.localeCompare(dateB);
    });

  const cycleById = new Map<string, LebaranDisbursementCycleRow>();
  for (const cycle of sortedCycles) {
    cycleById.set(cycle.id, cycle);
  }

  // 2. Bersihkan item penerima lama untuk direkonstruksi secara berantai
  await context.env.DB.prepare('DELETE FROM lebaran_disbursement_items').run();

  const stateByAccountId = new Map<string, DepositEngineState>();
  const accountByMemberId = new Map<string, LebaranEngineAccountRow>();
  const skipAccountIds = new Set<string>();

  for (const md of activeMds) {
    const state = hydrateLebaranEngineState(md);
    if (Object.keys(state.monthly_summary).length === 0 && toIntRupiah(md.balance, 0) > 0) {
      // Jaga rekening lama yang JSON-nya belum ter-backfill agar tidak tertimpa Rp 0
      skipAccountIds.add(md.member_deposit_id);
    }
    stateByAccountId.set(md.member_deposit_id, state);
    if (!accountByMemberId.has(md.member_id)) {
      accountByMemberId.set(md.member_id, md);
    }
  }

  // 3. Pulihkan sementara pencairan siklus lama pada state in-memory
  for (const item of existingItemsRes.results ?? []) {
    const cycle = cycleById.get(item.cycle_id);
    const md = accountByMemberId.get(item.member_id);
    if (!cycle || !md || skipAccountIds.has(md.member_deposit_id)) continue;

    const amountDisbursed = toIntRupiah(item.amount_disbursed, 0);
    if (amountDisbursed <= 0) continue;

    const currentState = stateByAccountId.get(md.member_deposit_id);
    if (!currentState) continue;

    const cycleDateStr =
      resolveCycleEffectiveDate(cycle) ||
      normalizeCutOffDateOnly(item.created_at) ||
      getTodayJakartaIso();
    const cyclePeriodKey = cycleDateStr.slice(0, 7);
    const bucket = currentState.monthly_summary[cyclePeriodKey];
    if (!bucket || bucket.out < amountDisbursed) continue;

    const payoutRef = resolveReplayPayoutRef(cycle.id, bucket.refs);
    try {
      const restored = applySafeCancelLebaranPayout(
        currentState,
        cyclePeriodKey,
        amountDisbursed,
        payoutRef
      );
      stateByAccountId.set(md.member_deposit_id, restored);
    } catch {
      // Abaikan item historis yang tidak terikat ke bucket Engine 2
    }
  }

  const statements: D1PreparedStatement[] = [];
  let totalRecipientsAll = 0;
  let totalAmountAll = 0;

  // 4. Replay berantai dari tanggal tertua ASC berbasis monthly_summary_json
  for (const cycle of sortedCycles) {
    const cycleDateStr = resolveCycleEffectiveDate(cycle) || getTodayJakartaIso();
    const cyclePeriodKey = cycleDateStr.slice(0, 7);
    const cycleTimestamp = buildEffectiveDisbursementTimestamp(cycleDateStr);

    let cycleMembersCount = 0;
    let cycleTotalAmount = 0;

    for (const md of activeMds) {
      if (skipAccountIds.has(md.member_deposit_id)) continue;

      const joinDateStr =
        normalizeCutOffDateOnly(md.joined_at) ||
        normalizeCutOffDateOnly(md.member_created_at) ||
        '';
      if (joinDateStr && joinDateStr > cycleDateStr) {
        continue;
      }

      const state = stateByAccountId.get(md.member_deposit_id);
      if (!state) continue;

      let availableAtPeriod = 0;
      for (const [ym, bucket] of Object.entries(state.monthly_summary)) {
        if (ym <= cyclePeriodKey) {
          availableAtPeriod += toIntRupiah(bucket.in, 0) - toIntRupiah(bucket.out, 0);
        }
      }

      if (availableAtPeriod <= 0) continue;

      const existingBucket = state.monthly_summary[cyclePeriodKey] ?? {
        in: 0,
        out: 0,
        end_bal: 0,
        paid: false,
        refs: [],
      };
      const nextRefs = existingBucket.refs ? [...existingBucket.refs, cycle.id] : [cycle.id];
      const nextState = rebuildDepositSummaries({
        ...state,
        monthly_summary: {
          ...state.monthly_summary,
          [cyclePeriodKey]: {
            in: existingBucket.in,
            out: existingBucket.out + availableAtPeriod,
            end_bal: 0,
            paid: existingBucket.paid,
            refs: nextRefs,
          },
        },
      });
      stateByAccountId.set(md.member_deposit_id, nextState);

      statements.push(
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
          availableAtPeriod,
          cycleTimestamp
        )
      );

      cycleMembersCount += 1;
      cycleTotalAmount += availableAtPeriod;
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

  // 5. Sinkronkan ulang saldo & JSON seluruh rekening Simpanan Lebaran (dirty-checked)
  for (const md of activeMds) {
    if (skipAccountIds.has(md.member_deposit_id)) continue;
    const state = stateByAccountId.get(md.member_deposit_id);
    if (!state) continue;
    const finalState = rebuildDepositSummaries(state);
    statements.push(buildUpdateMemberDepositEngineStmt(context.env.DB, finalState, nowIso));
  }

  statements.push(
    buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso),
    buildBumpMemberDepositsSyncStmt(context.env.DB)
  );

  await executeChunkedBatch(context.env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(context.env.DB);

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
