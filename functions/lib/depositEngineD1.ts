import {
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  type DepositEngineState,
  type DepositUsageMode,
} from '../../src/shared/engines/depositSummaryEngine';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from './d1Helpers';
import { bumpSyncVersionStmt } from './syncVersion';

export interface MemberDepositEngineRow {
  id: string;
  member_id: string;
  deposit_type_id?: string | null;
  deposit_type_code?: string | null;
  md_deposit_type_code?: string | null;
  dt_code?: string | null;
  code?: string | null;
  usage_mode?: string | null;
  dt_usage_mode?: string | null;
  balance?: unknown;
  total_in_all_time?: unknown;
  total_out_all_time?: unknown;
  last_paid_period?: string | null;
  custom_monthly_rate?: unknown;
  status?: string | null;
  is_terminated?: unknown;
  monthly_summary_json?: unknown;
  yearly_summary_json?: unknown;
}

export interface UpsertConsolidatedCashFlowParams {
  referenceId: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  description: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  createdBy?: string | null;
  nowIso?: string;
  mergeDescription?: (existingDescription: string | null, nextAmount: number) => string;
  loanActiveGuard?: { loanId: string; updatedAt: string };
}

export interface UpsertConsolidatedCashFlowResult {
  action: 'inserted' | 'updated' | 'skipped';
  cashFlowId: string | null;
  amount: number;
  transactionDate: string;
}

export interface DecrementConsolidatedCashFlowParams {
  referenceId: string;
  direction: 'in' | 'out';
  reverseAmount: number;
  mergeDescription?: (existingDescription: string | null, remainingAmount: number) => string;
}

export interface DecrementConsolidatedCashFlowResult {
  action: 'decremented' | 'deleted' | 'not_found' | 'noop';
  cashFlowId: string | null;
  remainingAmount: number;
}

interface CashFlowLookupRow {
  id: string;
  amount: number;
  description: string | null;
  category: string;
  transaction_date: string;
}

function resolveConsolidatedCashFlowDate(
  periodYear?: number | null,
  periodMonth?: number | null,
  transactionDate?: string | null
): string {
  if (
    typeof periodYear === 'number' &&
    Number.isFinite(periodYear) &&
    typeof periodMonth === 'number' &&
    Number.isFinite(periodMonth) &&
    periodMonth >= 1 &&
    periodMonth <= 12
  ) {
    return getEffectivePeriodDateIso(periodYear, periodMonth);
  }
  if (typeof transactionDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(transactionDate.trim())) {
    return transactionDate.trim().slice(0, 10);
  }
  return getTodayJakartaIso();
}

/**
 * Mengonversi baris JOIN `member_deposits` + `deposit_types` D1 menjadi `DepositEngineState`.
 */
export function hydrateDepositEngineState(row: MemberDepositEngineRow): DepositEngineState {
  const depositTypeCode = String(
    row.md_deposit_type_code ?? row.deposit_type_code ?? row.dt_code ?? row.code ?? ''
  )
    .trim()
    .toUpperCase();

  const usageMode = inferDepositUsageMode(
    depositTypeCode,
    row.usage_mode ?? row.dt_usage_mode ?? null
  );

  const rawLastPaid =
    typeof row.last_paid_period === 'string' ? row.last_paid_period.trim() : '';
  const lastPaidPeriod = /^\d{4}-(0[1-9]|1[0-2])$/.test(rawLastPaid) ? rawLastPaid : null;

  const customMonthlyRate =
    row.custom_monthly_rate === null ||
    row.custom_monthly_rate === undefined ||
    row.custom_monthly_rate === ''
      ? null
      : toIntRupiah(row.custom_monthly_rate, 0);

  const isClosed =
    Number(row.is_terminated ?? 0) === 1 ||
    String(row.status ?? '').trim().toUpperCase() === 'CLOSED';

  return {
    id: row.id,
    member_id: row.member_id,
    deposit_type_code: depositTypeCode,
    usage_mode: usageMode,
    balance: toIntRupiah(row.balance, 0),
    total_in_all_time: toIntRupiah(row.total_in_all_time, 0),
    total_out_all_time: toIntRupiah(row.total_out_all_time, 0),
    last_paid_period: lastPaidPeriod,
    custom_monthly_rate: customMonthlyRate,
    status: isClosed ? 'CLOSED' : 'ACTIVE',
    monthly_summary: parseDepositSummaryJson(row.monthly_summary_json),
    yearly_summary: parseDepositYearlySummaryJson(row.yearly_summary_json),
  };
}

/**
 * Membangun prepared statement UPDATE `member_deposits` dengan dirty-check WHERE
 * agar baris yang identik menghasilkan 0 D1 row writes.
 */
export function buildUpdateMemberDepositEngineStmt(
  db: D1Database,
  state: DepositEngineState,
  nowIso: string = new Date().toISOString()
): D1PreparedStatement {
  const typeCode = String(state.deposit_type_code || '').trim().toUpperCase();
  const balance = toIntRupiah(state.balance, 0);
  const totalIn = toIntRupiah(state.total_in_all_time, 0);
  const totalOut = toIntRupiah(state.total_out_all_time, 0);
  const lastPaidPeriod = state.last_paid_period ?? null;
  const customMonthlyRate =
    state.custom_monthly_rate === null || state.custom_monthly_rate === undefined
      ? null
      : toIntRupiah(state.custom_monthly_rate, 0);
  const status = state.status === 'CLOSED' ? 'CLOSED' : 'ACTIVE';
  const isTerminated = status === 'CLOSED' ? 1 : 0;
  const monthlySummaryJson = JSON.stringify(state.monthly_summary ?? {});
  const yearlySummaryJson = JSON.stringify(state.yearly_summary ?? {});

  return db
    .prepare(
      `UPDATE member_deposits
       SET
         deposit_type_code = ?,
         balance = ?,
         total_in_all_time = ?,
         total_out_all_time = ?,
         last_paid_period = ?,
         custom_monthly_rate = ?,
         status = ?,
         is_terminated = ?,
         monthly_summary_json = ?,
         yearly_summary_json = ?,
         updated_at = ?
       WHERE id = ?
         AND (
           COALESCE(deposit_type_code, '') != COALESCE(?, '')
           OR balance != ?
           OR total_in_all_time != ?
           OR total_out_all_time != ?
           OR COALESCE(last_paid_period, '') != COALESCE(?, '')
           OR custom_monthly_rate IS NOT ?
           OR COALESCE(status, '') != COALESCE(?, '')
           OR COALESCE(is_terminated, 0) != ?
           OR monthly_summary_json != ?
           OR yearly_summary_json != ?
         )`
    )
    .bind(
      typeCode,
      balance,
      totalIn,
      totalOut,
      lastPaidPeriod,
      customMonthlyRate,
      status,
      isTerminated,
      monthlySummaryJson,
      yearlySummaryJson,
      nowIso,
      state.id,
      typeCode,
      balance,
      totalIn,
      totalOut,
      lastPaidPeriod,
      customMonthlyRate,
      status,
      isTerminated,
      monthlySummaryJson,
      yearlySummaryJson
    );
}

/**
 * Mengembalikan prepared statement bump `sync_versions` untuk `member_deposits`.
 */
export function buildBumpMemberDepositsSyncStmt(db: D1Database): D1PreparedStatement {
  return bumpSyncVersionStmt(db, 'member_deposits');
}

/**
 * Menyiapkan prepared statement `cash_flow` konsolidasi berdasarkan `(reference_id, direction)`:
 * - Jika sudah ada baris `cash_flow` (mis. impor batch per chunk Satker), nilai `amount` ditambah.
 * - Jika belum ada, menyisipkan 1 baris `cash_flow` baru.
 */
export async function prepareUpsertConsolidatedCashFlowStmt(
  db: D1Database,
  params: UpsertConsolidatedCashFlowParams
): Promise<
  UpsertConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }
> {
  const referenceId = params.referenceId.trim();
  const addAmount = toIntRupiah(params.amount, 0);
  const txDate = resolveConsolidatedCashFlowDate(
    params.periodYear,
    params.periodMonth,
    params.transactionDate
  );

  if (!referenceId || addAmount <= 0) {
    return {
      action: 'skipped',
      cashFlowId: null,
      amount: 0,
      transactionDate: txDate,
      stmt: null,
    };
  }

  const existing = await db
    .prepare(
      `SELECT id, amount, description, category, transaction_date
       FROM cash_flow
       WHERE reference_id = ? AND direction = ?
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .bind(referenceId, params.direction)
    .first<CashFlowLookupRow>();

  if (existing) {
    const nextAmount = Math.max(0, toIntRupiah(existing.amount, 0) + addAmount);
    const nextDescription = params.mergeDescription
      ? params.mergeDescription(existing.description, nextAmount)
      : params.description || existing.description || '';
    const nextCategory = params.category || existing.category;
    const stmt = params.loanActiveGuard
      ? db
          .prepare(
            `UPDATE cash_flow
             SET amount = ?,
                 description = ?,
                 category = ?,
                 transaction_date = ?
             WHERE id = ?
               AND EXISTS (SELECT 1 FROM loans WHERE id = ? AND status = 'active' AND updated_at = ?)`
          )
          .bind(
            nextAmount,
            nextDescription,
            nextCategory,
            txDate,
            existing.id,
            params.loanActiveGuard.loanId,
            params.loanActiveGuard.updatedAt
          )
      : db
          .prepare(
            `UPDATE cash_flow
             SET amount = ?,
                 description = ?,
                 category = ?,
                 transaction_date = ?
             WHERE id = ?`
          )
          .bind(nextAmount, nextDescription, nextCategory, txDate, existing.id);

    return {
      action: 'updated',
      cashFlowId: existing.id,
      amount: nextAmount,
      transactionDate: txDate,
      stmt,
    };
  }

  const cashFlowId = crypto.randomUUID();
  const nowIso = params.nowIso || new Date().toISOString();
  const stmt = params.loanActiveGuard
    ? db
        .prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM loans WHERE id = ? AND status = 'active' AND updated_at = ?)`
        )
        .bind(
          cashFlowId,
          params.direction,
          addAmount,
          params.category,
          referenceId,
          params.description,
          txDate,
          params.createdBy ?? null,
          nowIso,
          params.loanActiveGuard.loanId,
          params.loanActiveGuard.updatedAt
        )
    : db
        .prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          cashFlowId,
          params.direction,
          addAmount,
          params.category,
          referenceId,
          params.description,
          txDate,
          params.createdBy ?? null,
          nowIso
        );

  return {
    action: 'inserted',
    cashFlowId,
    amount: addAmount,
    transactionDate: txDate,
    stmt,
  };
}

/**
 * Menyisipkan atau mengakumulasi 1 baris `cash_flow` konsolidasi berdasarkan `(reference_id, direction)`.
 */
export async function upsertConsolidatedCashFlow(
  db: D1Database,
  params: UpsertConsolidatedCashFlowParams
): Promise<UpsertConsolidatedCashFlowResult> {
  const prepared = await prepareUpsertConsolidatedCashFlowStmt(db, params);
  if (prepared.stmt) {
    await prepared.stmt.run();
  }
  return {
    action: prepared.action,
    cashFlowId: prepared.cashFlowId,
    amount: prepared.amount,
    transactionDate: prepared.transactionDate,
  };
}

/**
 * Menyiapkan prepared statement decrement/delete baris `cash_flow` konsolidasi saat cancel.
 * Menghapus baris jika saldo tersisa <= 0.
 */
export async function prepareDecrementOrDeleteConsolidatedCashFlowStmt(
  db: D1Database,
  params: DecrementConsolidatedCashFlowParams
): Promise<
  DecrementConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }
> {
  const referenceId = params.referenceId.trim();
  const reverseAmount = toIntRupiah(params.reverseAmount, 0);

  if (!referenceId || reverseAmount <= 0) {
    return {
      action: 'noop',
      cashFlowId: null,
      remainingAmount: 0,
      stmt: null,
    };
  }

  const existing = await db
    .prepare(
      `SELECT id, amount, description, category, transaction_date
       FROM cash_flow
       WHERE reference_id = ? AND direction = ?
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .bind(referenceId, params.direction)
    .first<CashFlowLookupRow>();

  if (!existing) {
    return {
      action: 'not_found',
      cashFlowId: null,
      remainingAmount: 0,
      stmt: null,
    };
  }

  const currentAmount = toIntRupiah(existing.amount, 0);
  const remainingAmount = currentAmount - reverseAmount;

  if (remainingAmount <= 0) {
    return {
      action: 'deleted',
      cashFlowId: existing.id,
      remainingAmount: 0,
      stmt: db.prepare('DELETE FROM cash_flow WHERE id = ?').bind(existing.id),
    };
  }

  const nextDescription = params.mergeDescription
    ? params.mergeDescription(existing.description, remainingAmount)
    : existing.description;

  return {
    action: 'decremented',
    cashFlowId: existing.id,
    remainingAmount,
    stmt: db
      .prepare('UPDATE cash_flow SET amount = ?, description = ? WHERE id = ?')
      .bind(remainingAmount, nextDescription, existing.id),
  };
}

/**
 * Mengurangi `amount` baris `cash_flow` konsolidasi sebesar `reverseAmount` dan menghapus baris jika <= 0.
 */
export async function decrementOrDeleteConsolidatedCashFlow(
  db: D1Database,
  params: DecrementConsolidatedCashFlowParams
): Promise<DecrementConsolidatedCashFlowResult> {
  const prepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(db, params);
  if (prepared.stmt) {
    await prepared.stmt.run();
  }
  return {
    action: prepared.action,
    cashFlowId: prepared.cashFlowId,
    remainingAmount: prepared.remainingAmount,
  };
}

/**
 * Menghasilkan pesan error berbahasa Indonesia saat jenis simpanan dilarang ditarik tunai reguler.
 */
export function buildWithdrawalBlockedMessage(
  usageMode: DepositUsageMode | string | null | undefined,
  depositTypeName?: string | null
): string {
  const mode = typeof usageMode === 'string' ? usageMode.trim().toUpperCase() : '';
  const label =
    typeof depositTypeName === 'string' && depositTypeName.trim()
      ? depositTypeName.trim()
      : '';

  if (mode === 'KHUSUS_BELANJA_POS') {
    if (label && label.toLowerCase() !== 'simpanan belanja') {
      return `Simpanan Belanja (${label}) hanya dapat digunakan untuk belanja di Kasir POS (dilarang tarik tunai reguler).`;
    }
    return 'Simpanan Belanja hanya dapat digunakan untuk belanja di Kasir POS (dilarang tarik tunai reguler).';
  }

  if (label) {
    return `Jenis simpanan ini tidak dapat ditarik secara reguler (${label}).`;
  }
  return 'Jenis simpanan ini tidak dapat ditarik secara reguler.';
}
