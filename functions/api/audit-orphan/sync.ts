import { rebuildDepositSummaries } from '../../../src/shared/engines/depositSummaryEngine';
import { rebuildFlexibleCreditSummaries } from '../../../src/shared/engines/flexibleCreditEngine';
import {
  parseLoanPaymentHistoryJson,
  rebuildLoanSummaries,
} from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildUpdateMemberDepositEngineStmt,
  hydrateDepositEngineState,
  type MemberDepositEngineRow,
} from '../../lib/depositEngineD1';
import {
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  isPosCashSaleCategory,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  buildCashFlowReferenceSets,
  evaluateCashFlowOrphanStatus,
  fetchMissingSalesByRefsChunked,
  isHistoricalImportedSale,
  type CashFlowScanRow,
  type CashierShiftLookupRow,
  type FiscalYearClosingLookupRow,
  type FlexibleCreditScanRow,
  type LoanScanRow,
  type MemberDepositScanRow,
  type MemberScanRow,
  type MemberSettlementScanRow,
  type PurchaseLookupRow,
  type SaleScanRow,
} from './scan';
import {
  buildUpdateFlexibleCreditEngineStmt,
  hydrateFlexibleCreditFromRow,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import {
  buildUpdateLoanEngineStmt,
  hydrateLoanEngineState,
  type LoanD1Row,
} from '../../lib/loanEngineD1';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

type RepairableSourceTable = 'loans' | 'member_deposits' | 'flexible_credits';

const REPAIRABLE_TABLE_SET = new Set<string>([
  'loans',
  'member_deposits',
  'flexible_credits',
]);

const NO_STORE_HEADERS: HeadersInit = {
  'Cache-Control': 'no-store',
};

const MAX_CASH_FLOW_ACTION_IDS = 100;

interface QueuedRepairItem {
  sourceTable: RepairableSourceTable;
  recordId: string;
  dateHint: string | null;
}

function parseValidatedIdList(raw: unknown): { ids: string[]; error?: string } {
  if (!Array.isArray(raw)) {
    return { ids: [], error: 'Parameter ID wajib berupa array string.' };
  }
  const deduped = Array.from(
    new Set(
      raw
        .map((v) => String(v ?? '').trim())
        .filter((v) => v.length > 0)
    )
  );
  if (deduped.length === 0) {
    return { ids: [], error: 'Minimal 1 ID valid wajib dipilih.' };
  }
  if (deduped.length > MAX_CASH_FLOW_ACTION_IDS) {
    return {
      ids: [],
      error: `Maksimal ${MAX_CASH_FLOW_ACTION_IDS} ID per permintaan.`,
    };
  }
  return { ids: deduped };
}

async function fetchCashFlowRowsByIdsChunked(
  db: D1Database,
  ids: string[]
): Promise<CashFlowScanRow[]> {
  const rows: CashFlowScanRow[] = [];
  const chunkSize = 40;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const slice = ids.slice(i, i + chunkSize);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_at
         FROM cash_flow
         WHERE id IN (${placeholders})`
      )
      .bind(...slice)
      .all<CashFlowScanRow>();
    rows.push(...(res.results ?? []));
  }
  return rows;
}

async function fetchSalesRowsByIdsChunked(
  db: D1Database,
  ids: string[]
): Promise<SaleScanRow[]> {
  const rows: SaleScanRow[] = [];
  const chunkSize = 40;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const slice = ids.slice(i, i + chunkSize);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, sale_number, member_id, shift_id, notes, paid_cash, total_amount, payment_scheme, sale_status, transaction_date, created_at
         FROM sales
         WHERE id IN (${placeholders})`
      )
      .bind(...slice)
      .all<SaleScanRow>();
    rows.push(...(res.results ?? []));
  }
  return rows;
}

async function fetchExistingPosCashFlowRefsChunked(
  db: D1Database,
  refs: string[]
): Promise<Set<string>> {
  const uniqueRefs = Array.from(new Set(refs.map((r) => r.trim()).filter(Boolean)));
  const covered = new Set<string>();
  if (uniqueRefs.length === 0) return covered;

  const chunkSize = 20;
  for (let i = 0; i < uniqueRefs.length; i += chunkSize) {
    const slice = uniqueRefs.slice(i, i + chunkSize);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, direction, category, reference_id
         FROM cash_flow
         WHERE reference_id IN (${placeholders})
            OR UPPER(TRIM(COALESCE(reference_id, ''))) IN (${placeholders})`
      )
      .bind(...slice, ...slice.map((r) => r.toUpperCase()))
      .all<Pick<CashFlowScanRow, 'id' | 'direction' | 'category' | 'reference_id'>>();
    for (const cf of res.results ?? []) {
      if (!isPosCashSaleCategory(cf.category)) continue;
      if (String(cf.direction || '').trim().toLowerCase() === 'out') continue;
      const refTrim = String(cf.reference_id || '').trim();
      if (!refTrim) continue;
      covered.add(refTrim);
      covered.add(refTrim.toUpperCase());
    }
  }
  return covered;
}

async function handleDeleteOrphanCashFlow(
  env: { DB: D1Database },
  rawCashFlowIds: unknown
): Promise<Response> {
  const { ids, error } = parseValidatedIdList(rawCashFlowIds);
  if (error) {
    return jsonResponse({ error }, 400, NO_STORE_HEADERS);
  }

  const requestedRows = await fetchCashFlowRowsByIdsChunked(env.DB, ids);
  const rowById = new Map<string, CashFlowScanRow>();
  const refIdsToLookup: string[] = [];
  for (const row of requestedRows) {
    if (!row.id) continue;
    rowById.set(row.id, row);
    const refTrim = String(row.reference_id || '').trim();
    if (refTrim) {
      refIdsToLookup.push(refTrim);
    }
  }

  let refSets = buildCashFlowReferenceSets({
    loans: [],
    memberDeposits: [],
    flexibleCredits: [],
    members: [],
    memberSettlements: [],
    extraSales: [],
    purchases: [],
    cashierShifts: [],
    fiscalYearClosings: [],
  });

  if (requestedRows.length > 0) {
    const [
      loansRes,
      memberDepositsRes,
      flexibleCreditsRes,
      membersRes,
      memberSettlementsRes,
      purchasesRes,
      cashierShiftsRes,
      fiscalYearClosingsRes,
      extraSales,
    ] = await Promise.all([
      env.DB.prepare('SELECT id, loan_number, payment_history_json FROM loans').all<
        Pick<LoanScanRow, 'id' | 'loan_number' | 'payment_history_json'>
      >(),
      env.DB.prepare('SELECT id, monthly_summary_json FROM member_deposits').all<
        Pick<MemberDepositScanRow, 'id' | 'monthly_summary_json'>
      >(),
      env.DB.prepare('SELECT id, additions_json, installments_json FROM flexible_credits').all<
        Pick<FlexibleCreditScanRow, 'id' | 'additions_json' | 'installments_json'>
      >(),
      env.DB.prepare('SELECT id FROM anggota').all<Pick<MemberScanRow, 'id'>>(),
      env.DB.prepare(
        'SELECT id, member_id, residual_credit_id FROM member_settlements'
      ).all<Pick<MemberSettlementScanRow, 'id' | 'member_id' | 'residual_credit_id'>>(),
      env.DB.prepare('SELECT id, invoice_number FROM purchases').all<PurchaseLookupRow>(),
      env.DB.prepare('SELECT id FROM cashier_shifts').all<CashierShiftLookupRow>(),
      env.DB.prepare('SELECT id FROM fiscal_year_closings').all<FiscalYearClosingLookupRow>(),
      fetchMissingSalesByRefsChunked(env.DB, refIdsToLookup),
    ]);

    refSets = buildCashFlowReferenceSets({
      loans: loansRes.results ?? [],
      memberDeposits: memberDepositsRes.results ?? [],
      flexibleCredits: flexibleCreditsRes.results ?? [],
      members: membersRes.results ?? [],
      memberSettlements: memberSettlementsRes.results ?? [],
      extraSales,
      purchases: purchasesRes.results ?? [],
      cashierShifts: cashierShiftsRes.results ?? [],
      fiscalYearClosings: fiscalYearClosingsRes.results ?? [],
    });
  }

  const verifiedOrphanRows: CashFlowScanRow[] = [];
  let skippedCount = 0;

  for (const cfId of ids) {
    const row = rowById.get(cfId);
    if (!row) {
      skippedCount += 1;
      continue;
    }
    const evalRes = evaluateCashFlowOrphanStatus(row, refSets);
    if (!evalRes.checked || !evalRes.isOrphan) {
      skippedCount += 1;
      continue;
    }
    verifiedOrphanRows.push(row);
  }

  let deletedCount = 0;
  let netCashImpact = 0;
  let earliestAffectedDate: string | null = null;
  const nowIso = new Date().toISOString();

  if (verifiedOrphanRows.length > 0) {
    const deleteStmts = verifiedOrphanRows.map((row) =>
      env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(row.id)
    );
    const results = await executeChunkedBatch(env.DB, deleteStmts, 40);
    for (let i = 0; i < results.length; i += 1) {
      const changes = Number(results[i]?.meta?.changes ?? 0);
      const row = verifiedOrphanRows[i];
      if (changes > 0 && row) {
        deletedCount += changes;
        const amount = toIntRupiah(row.amount, 0);
        const isOut = String(row.direction || '').trim().toLowerCase() === 'out';
        netCashImpact += isOut ? amount : -amount;
        earliestAffectedDate = pickEarliestDate(
          earliestAffectedDate,
          row.transaction_date,
          row.created_at
        );
      } else {
        skippedCount += 1;
      }
    }
  }

  if (deletedCount > 0) {
    const dirtyStmt =
      buildMarkFiscalMonthDirtyStmt(env.DB, earliestAffectedDate, nowIso) ??
      buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso);
    await executeChunkedBatch(env.DB, [dirtyStmt], 40);
    await safeRecalculateDashboardMetrics(env.DB);
  }

  return jsonResponse(
    {
      ok: true,
      action: 'delete_orphan_cash_flow',
      deletedCount,
      skippedCount,
      netCashImpact,
      earliestAffectedDate,
    },
    200,
    NO_STORE_HEADERS
  );
}

async function handleBackfillPosCashFlow(
  env: { DB: D1Database },
  rawSaleIds: unknown,
  actorId: string | null
): Promise<Response> {
  const { ids, error } = parseValidatedIdList(rawSaleIds);
  if (error) {
    return jsonResponse({ error }, 400, NO_STORE_HEADERS);
  }

  const fetchedSales = await fetchSalesRowsByIdsChunked(env.DB, ids);
  const saleById = new Map<string, SaleScanRow>();
  const lookupRefs: string[] = [];
  for (const sale of fetchedSales) {
    if (!sale.id) continue;
    saleById.set(sale.id, sale);
    lookupRefs.push(sale.id);
    if (sale.sale_number?.trim()) {
      lookupRefs.push(sale.sale_number.trim());
    }
  }

  const existingPosRefs = await fetchExistingPosCashFlowRefsChunked(env.DB, lookupRefs);
  const verifiedSales: SaleScanRow[] = [];
  let skippedCount = 0;

  for (const saleId of ids) {
    const sale = saleById.get(saleId);
    if (!sale) {
      skippedCount += 1;
      continue;
    }
    if (String(sale.sale_status || '').trim().toLowerCase() !== 'completed') {
      skippedCount += 1;
      continue;
    }
    const paidCash = toIntRupiah(sale.paid_cash, 0);
    if (paidCash <= 0) {
      skippedCount += 1;
      continue;
    }
    if (isHistoricalImportedSale(sale)) {
      skippedCount += 1;
      continue;
    }
    const saleNumUpper = String(sale.sale_number || '').trim().toUpperCase();
    if (
      existingPosRefs.has(sale.id) ||
      existingPosRefs.has(sale.id.toUpperCase()) ||
      (saleNumUpper && existingPosRefs.has(saleNumUpper))
    ) {
      skippedCount += 1;
      continue;
    }
    verifiedSales.push(sale);
  }

  let insertedCount = 0;
  let earliestAffectedDate: string | null = null;
  const nowIso = new Date().toISOString();

  if (verifiedSales.length > 0) {
    const insertStmts = verifiedSales.map((sale) => {
      const paidCash = toIntRupiah(sale.paid_cash, 0);
      const txDate = String(sale.transaction_date || sale.created_at || nowIso).slice(0, 10);
      const saleLabel = sale.sale_number?.trim() || sale.id;
      const description = `Penjualan POS ${saleLabel} (Pemulihan Audit)`;
      return env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'in', ?, 'Penjualan POS', ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        paidCash,
        sale.id,
        description,
        txDate,
        actorId,
        nowIso
      );
    });

    const results = await executeChunkedBatch(env.DB, insertStmts, 40);
    for (let i = 0; i < results.length; i += 1) {
      const changes = Number(results[i]?.meta?.changes ?? 0);
      const sale = verifiedSales[i];
      if (changes > 0 && sale) {
        insertedCount += changes;
        earliestAffectedDate = pickEarliestDate(
          earliestAffectedDate,
          sale.transaction_date,
          sale.created_at
        );
      } else {
        skippedCount += 1;
      }
    }
  }

  if (insertedCount > 0) {
    const dirtyStmt =
      buildMarkFiscalMonthDirtyStmt(env.DB, earliestAffectedDate, nowIso) ??
      buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso);
    await executeChunkedBatch(env.DB, [dirtyStmt], 40);
    await safeRecalculateDashboardMetrics(env.DB);
  }

  return jsonResponse(
    {
      ok: true,
      action: 'backfill_pos_cash_flow',
      insertedCount,
      skippedCount,
      earliestAffectedDate,
    },
    200,
    NO_STORE_HEADERS
  );
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) {
    const headers = new Headers(denied.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(denied.body, { status: denied.status, headers });
  }

  const { request, env } = context;
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse(
      { error: 'Format body JSON tidak valid.' },
      400,
      NO_STORE_HEADERS
    );
  }

  const action = String(body.action ?? '').trim().toLowerCase();
  if (action === 'delete_orphan_cash_flow') {
    return handleDeleteOrphanCashFlow(env, body.cashFlowIds);
  }
  if (action === 'backfill_pos_cash_flow') {
    const actorId = context.data.user?.id ?? null;
    return handleBackfillPosCashFlow(env, body.saleIds, actorId);
  }
  if (action !== 'repair_engine_summaries') {
    return jsonResponse(
      {
        error: `Aksi '${action || '-'}' tidak didukung. Gunakan action 'repair_engine_summaries', 'delete_orphan_cash_flow', atau 'backfill_pos_cash_flow'.`,
      },
      400,
      NO_STORE_HEADERS
    );
  }

  if (!Array.isArray(body.items)) {
    return jsonResponse(
      { error: 'Parameter items wajib berupa array.' },
      400,
      NO_STORE_HEADERS
    );
  }

  if (body.items.length === 0) {
    return jsonResponse(
      {
        repairedCount: 0,
        skippedCount: 0,
        errors: [],
        updatedTables: [],
      },
      200,
      NO_STORE_HEADERS
    );
  }

  const dedupedPairs = new Map<string, { sourceTable: RepairableSourceTable; recordId: string }>();
  let skippedCount = 0;
  const errors: string[] = [];

  for (const rawItem of body.items) {
    const item = (rawItem ?? {}) as Record<string, unknown>;
    const sourceTable = String(item.sourceTable ?? item.source_table ?? '').trim();
    const recordId = String(item.recordId ?? item.record_id ?? item.id ?? '').trim();

    if (!recordId || !REPAIRABLE_TABLE_SET.has(sourceTable)) {
      skippedCount += 1;
      continue;
    }

    const key = `${sourceTable}::${recordId}`;
    if (!dedupedPairs.has(key)) {
      dedupedPairs.set(key, {
        sourceTable: sourceTable as RepairableSourceTable,
        recordId,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const updateStmts: D1PreparedStatement[] = [];
  const queuedItems: QueuedRepairItem[] = [];

  for (const pair of dedupedPairs.values()) {
    if (pair.sourceTable === 'loans') {
      const row = await env.DB.prepare(
        `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
         FROM loans l
         LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
         WHERE l.id = ?
         LIMIT 1`
      )
        .bind(pair.recordId)
        .first<LoanD1Row>();

      if (!row) {
        errors.push(`${pair.recordId}: Data pinjaman tidak ditemukan.`);
        skippedCount += 1;
        continue;
      }

      const history = parseLoanPaymentHistoryJson(row.payment_history_json);
      const rawPaidPrincipal = toIntRupiah(row.paid_principal, 0);
      if (history.length === 0 && rawPaidPrincipal > 0) {
        // Cannot reconstruct summary deterministically without payment_history_json
        skippedCount += 1;
        continue;
      }

      const principal =
        toIntRupiah(row.principal_amount, 0) > 0
          ? toIntRupiah(row.principal_amount, 0)
          : toIntRupiah(row.amount, 0);
      const tenor = Math.max(
        1,
        Math.trunc(Number(row.agreed_tenor_months ?? row.tenor ?? 1) || 1)
      );
      const historySum = history.reduce((sum, entry) => sum + toIntRupiah(entry.amount, 0), 0);

      if (principal - historySum < 0) {
        errors.push(
          `${pair.recordId}: Total payment_history_json (${historySum}) melebihi pokok pinjaman (${principal}).`
        );
        skippedCount += 1;
        continue;
      }

      const coveredTerms = new Set<number>();
      let hasOverlap = false;
      for (const entry of history) {
        const fromTerm = Math.max(1, Math.trunc(Number(entry.from_term) || 1));
        const toTerm = Math.min(
          tenor,
          Math.max(fromTerm, Math.trunc(Number(entry.to_term) || fromTerm))
        );
        for (let t = fromTerm; t <= toTerm; t += 1) {
          if (coveredTerms.has(t)) {
            hasOverlap = true;
            break;
          }
          coveredTerms.add(t);
        }
        if (hasOverlap) break;
      }

      if (hasOverlap) {
        errors.push(
          `${pair.recordId}: Terdapat termin tumpang tindih pada payment_history_json.`
        );
        skippedCount += 1;
        continue;
      }

      const hydrated = hydrateLoanEngineState(row);
      const rebuilt = rebuildLoanSummaries(hydrated);
      if (rebuilt.remaining_principal < 0) {
        errors.push(`${pair.recordId}: Sisa pokok hasil rekalkulasi bernilai negatif.`);
        skippedCount += 1;
        continue;
      }
      if (rebuilt.status === 'PAID' && !rebuilt.closed_at) {
        rebuilt.closed_at = history[history.length - 1]?.date ?? rebuilt.approval_date;
      }

      updateStmts.push(
        buildUpdateLoanEngineStmt(env.DB, row.id, row.updated_at ?? null, rebuilt, {
          newUpdatedAt: nowIso,
          clearSettlementOnReopen: rebuilt.status === 'ACTIVE',
        })
      );
      queuedItems.push({
        sourceTable: 'loans',
        recordId: pair.recordId,
        dateHint: pickEarliestDate(
          row.disbursed_at,
          row.transaction_date,
          row.created_at,
          history[0]?.date
        ),
      });
      continue;
    }

    if (pair.sourceTable === 'member_deposits') {
      const row = await env.DB.prepare(
        `SELECT md.*,
                md.deposit_type_code AS md_deposit_type_code,
                dt.code AS dt_code,
                dt.usage_mode AS dt_usage_mode
         FROM member_deposits md
         LEFT JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE md.id = ?
         LIMIT 1`
      )
        .bind(pair.recordId)
        .first<MemberDepositEngineRow & { created_at?: string | null }>();

      if (!row) {
        errors.push(`${pair.recordId}: Data rekening simpanan tidak ditemukan.`);
        skippedCount += 1;
        continue;
      }

      const state = hydrateDepositEngineState(row);
      if (Object.keys(state.monthly_summary).length === 0) {
        skippedCount += 1;
        continue;
      }

      const rebuilt = rebuildDepositSummaries(state);
      if (rebuilt.balance < 0) {
        errors.push(
          `${pair.recordId}: Saldo simpanan hasil rekalkulasi bernilai negatif (${rebuilt.balance}).`
        );
        skippedCount += 1;
        continue;
      }

      const earliestPeriod = Object.keys(rebuilt.monthly_summary).sort()[0];
      updateStmts.push(buildUpdateMemberDepositEngineStmt(env.DB, rebuilt, nowIso));
      queuedItems.push({
        sourceTable: 'member_deposits',
        recordId: pair.recordId,
        dateHint: pickEarliestDate(
          earliestPeriod ? `${earliestPeriod}-01` : null,
          row.created_at
        ),
      });
      continue;
    }

    // pair.sourceTable === 'flexible_credits'
    const row = await env.DB.prepare('SELECT * FROM flexible_credits WHERE id = ? LIMIT 1')
      .bind(pair.recordId)
      .first<FlexibleCreditD1Row>();

    if (!row) {
      errors.push(`${pair.recordId}: Data piutang bergulir tidak ditemukan.`);
      skippedCount += 1;
      continue;
    }

    const state = hydrateFlexibleCreditFromRow(row);
    const rawPrincipal = toIntRupiah(row.total_principal_accumulated, 0);
    const rawPaid = toIntRupiah(row.total_paid, 0);
    if (
      (state.additions.length === 0 &&
        state.installments.length === 0 &&
        (rawPrincipal > 0 || rawPaid > 0)) ||
      (state.additions.length === 0 && rawPrincipal > 0)
    ) {
      skippedCount += 1;
      continue;
    }

    const additionsSum = state.additions.reduce((sum, a) => sum + a.amount, 0);
    const installmentsSum = state.installments.reduce((sum, i) => sum + i.amount, 0);
    if (additionsSum - installmentsSum < 0) {
      errors.push(
        `${pair.recordId}: Total angsuran (${installmentsSum}) melebihi akumulasi pokok (${additionsSum}).`
      );
      skippedCount += 1;
      continue;
    }

    const rebuilt = rebuildFlexibleCreditSummaries(state);
    if (rebuilt.remaining_balance < 0) {
      errors.push(`${pair.recordId}: Sisa piutang hasil rekalkulasi bernilai negatif.`);
      skippedCount += 1;
      continue;
    }

    updateStmts.push(
      buildUpdateFlexibleCreditEngineStmt(
        env.DB,
        row.updated_at ?? null,
        rebuilt,
        nowIso
      )
    );
    queuedItems.push({
      sourceTable: 'flexible_credits',
      recordId: pair.recordId,
      dateHint: pickEarliestDate(
        rebuilt.opened_date,
        rebuilt.last_addition_date,
        row.created_at
      ),
    });
  }

  let repairedCount = 0;
  let loansChanged = false;
  let depositsChanged = false;
  let flexibleChanged = false;
  let earliestTouchedDate: string | null = null;

  if (updateStmts.length > 0) {
    const results = await executeChunkedBatch(env.DB, updateStmts, 40);
    for (let i = 0; i < results.length; i += 1) {
      const changes = Number(results[i]?.meta?.changes ?? 0);
      const queued = queuedItems[i];
      if (changes > 0 && queued) {
        repairedCount += changes;
        earliestTouchedDate = pickEarliestDate(earliestTouchedDate, queued.dateHint);
        if (queued.sourceTable === 'loans') loansChanged = true;
        else if (queued.sourceTable === 'member_deposits') depositsChanged = true;
        else if (queued.sourceTable === 'flexible_credits') flexibleChanged = true;
      } else {
        skippedCount += 1;
      }
    }
  }

  const updatedTables: RepairableSourceTable[] = [];
  if (repairedCount > 0) {
    const postStmts: D1PreparedStatement[] = [];
    if (loansChanged) {
      postStmts.push(bumpSyncVersionStmt(env.DB, 'active_loans'));
      updatedTables.push('loans');
    }
    if (depositsChanged) {
      postStmts.push(bumpSyncVersionStmt(env.DB, 'member_deposits'));
      updatedTables.push('member_deposits');
    }
    if (flexibleChanged) {
      postStmts.push(bumpSyncVersionStmt(env.DB, 'flexible_credits'));
      updatedTables.push('flexible_credits');
    }

    const dirtyStmt =
      buildMarkFiscalMonthDirtyStmt(env.DB, earliestTouchedDate, nowIso) ??
      buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso);
    postStmts.push(dirtyStmt);

    await executeChunkedBatch(env.DB, postStmts, 40);
    await safeRecalculateDashboardMetrics(env.DB);
  }

  return jsonResponse(
    {
      repairedCount,
      skippedCount,
      errors,
      updatedTables,
    },
    200,
    NO_STORE_HEADERS
  );
};
