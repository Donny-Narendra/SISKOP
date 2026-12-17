import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  getTermTargetAmount,
  hydrateLoanEngineStateFromRow,
  isValidPeriodKey,
  pruneArchivedLoanMonthlySummary,
  type LoanEngineState,
  type LoanPaymentKind,
} from '../../src/shared/engines/loanScheduleEngine';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from './d1Helpers';
import {
  prepareDecrementOrDeleteConsolidatedCashFlowStmt,
  prepareUpsertConsolidatedCashFlowStmt,
  type DecrementConsolidatedCashFlowResult,
  type UpsertConsolidatedCashFlowResult,
} from './depositEngineD1';
import { bumpSyncVersionStmt } from './syncVersion';

export interface LoanD1Row {
  id: string;
  loan_number?: string | null;
  member_id: string;
  loan_type_id?: string | null;
  refinanced_loan_id?: string | null;
  topup_settlement_amount?: number | null;
  purpose?: string | null;
  item_description?: string | null;
  amount?: number | null;
  principal_amount: number;
  cost_price?: number | null;
  markup_amount?: number | null;
  tenor?: number | null;
  agreed_tenor_months?: number | null;
  monthly_target?: number | null;
  planned_installment_amount?: number | null;
  sisa_pinjaman?: number | null;
  status?: string | null;
  start_date?: string | null;
  transaction_date?: string | null;
  disbursed_at?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  applied_at?: string | null;
  notes?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Kolom Mesin 1 (0017_three_engine_schema_expand.sql)
  loan_type_code?: string | null;
  first_due_period?: string | null;
  monthly_installment?: number | null;
  last_installment_amount?: number | null;
  paid_terms_count?: number | null;
  paid_principal?: number | null;
  remaining_principal?: number | null;
  next_unpaid_period?: string | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  payment_history_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  // Optional joined fields
  lt_code?: string | null;
  loan_type_name?: string | null;
  loan_type?: string | null;
}

export type LoanBatchRefKind = 'BATCH_REPAY' | 'TOPUP' | 'DISBURSE';

export interface BuildUpdateLoanEngineOptions {
  newUpdatedAt?: string;
  clearSettlementOnReopen?: boolean;
  settledDate?: string | null;
  expectedStatus?: string;
  extraSetsSql?: string[];
  extraBindings?: unknown[];
}

export interface UpsertLoanConsolidatedCashFlowParams {
  referenceId: string;
  direction?: 'in' | 'out';
  amount: number;
  category?: 'loan_repayment' | 'loan_disbursement' | 'loan_topup_compensation' | string;
  description: string;
  year?: number | null;
  month?: number | null;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  createdBy?: string | null;
  nowIso?: string;
  mergeDescription?: (existingDescription: string | null, nextAmount: number) => string;
  loanActiveGuard?: { loanId: string; updatedAt: string };
}

export interface DecrementLoanConsolidatedCashFlowParams {
  referenceId: string;
  direction?: 'in' | 'out';
  reverseAmount: number;
  mergeDescription?: (existingDescription: string | null, remainingAmount: number) => string;
}

export interface VirtualLoanScheduleApiRow {
  id: string;
  loan_id: string;
  period_number: number;
  term_number: number;
  due_date: string;
  due_period: string;
  target_amount: number;
  principal_portion: number;
  margin_portion: number;
  paid_amount: number;
  status: 'paid' | 'unpaid';
  paid_at: string | null;
  payment_ref: string | null;
  payment_kind: LoanPaymentKind | null;
}

export interface VirtualLoanRepaymentApiRow {
  id: string;
  loan_id: string;
  schedule_id: string;
  amount_paid: number;
  principal_portion: number;
  margin_portion: number;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string;
  payment_date: string;
  payment_method: string | null;
  receipt_number: string;
  notes: string | null;
  kind: LoanPaymentKind;
  from_term: number;
  to_term: number;
}

export interface MemberMonthlyLoanDueBreakdown {
  loanId: string;
  loanNumber: string;
  loanTypeCode: string;
  period: string;
  dueAmount: number;
}

export interface MemberMonthlyLoanDueResult {
  totalDue: number;
  breakdown: MemberMonthlyLoanDueBreakdown[];
}

export interface PruneArchivedLoanMonthlySummaryResult {
  year: number;
  activeLoansInYear: number;
  prunedLoansCount: number;
  blocked: boolean;
}

const ACTIVE_LOAN_STATUS_SET: ReadonlySet<string> = new Set([
  'active',
  'approved',
  'berjalan',
  'disbursed',
]);

/**
 * Mengonversi status Mesin 1 ('ACTIVE' | 'PAID') ke nilai lowercase D1 ('active' | 'paid')
 * agar mematuhi CHECK constraint dan kompatibel dengan query eksisting.
 */
export function toLoanD1Status(engineStatus: 'ACTIVE' | 'PAID'): 'active' | 'paid' {
  return engineStatus === 'PAID' ? 'paid' : 'active';
}

/**
 * Menghidrasi baris D1 `loans` (termasuk fallback kolom legacy) menjadi `LoanEngineState`.
 */
export function hydrateLoanEngineState(row: LoanD1Row): LoanEngineState {
  const principalAmount = toIntRupiah(row.principal_amount || row.amount || 0, 0);
  const tenorMonths = Math.max(
    1,
    Math.trunc(Number(row.agreed_tenor_months ?? row.tenor ?? 1) || 1)
  );
  const disbursementDate =
    row.disbursed_at ?? row.approved_at ?? row.transaction_date ?? row.created_at ?? null;

  return hydrateLoanEngineStateFromRow({
    id: row.id,
    member_id: row.member_id,
    loan_type_code: row.loan_type_code ?? row.lt_code ?? null,
    loan_type: row.loan_type ?? row.loan_type_name ?? null,
    principal_amount: principalAmount,
    amount: row.amount,
    tenor_months: tenorMonths,
    agreed_tenor_months: row.agreed_tenor_months,
    tenor: row.tenor,
    first_due_period: row.first_due_period,
    approved_at: row.approved_at,
    disbursement_date: disbursementDate,
    disbursed_at: row.disbursed_at,
    transaction_date: row.transaction_date,
    start_date: row.start_date,
    created_at: row.created_at,
    status: row.status,
    monthly_installment: row.monthly_installment,
    last_installment_amount: row.last_installment_amount,
    monthly_target: row.monthly_target,
    paid_terms_count: row.paid_terms_count,
    paid_principal: row.paid_principal,
    remaining_principal: row.remaining_principal,
    sisa_pinjaman: row.sisa_pinjaman,
    next_unpaid_period: row.next_unpaid_period,
    closed_at: row.closed_at,
    closed_reason: row.closed_reason,
    payment_history_json: row.payment_history_json,
    monthly_summary_json: row.monthly_summary_json,
    yearly_summary_json: row.yearly_summary_json,
    updated_at: row.updated_at,
  });
}

/**
 * Menghasilkan reference_id batch deterministik yang aman dari regex parser kontrak tunggal
 * (menghindari prefix LOAN-, PJ-, atau LN).
 */
export function buildLoanRefPrefixSafeBatchRef(
  year: number,
  month: number,
  satkerKey: string,
  kind: LoanBatchRefKind = 'BATCH_REPAY'
): string {
  const safeYear = Math.trunc(Number(year)) || new Date().getUTCFullYear();
  const safeMonth = Math.min(12, Math.max(1, Math.trunc(Number(month)) || 1));
  const ym = `${String(safeYear).padStart(4, '0')}-${String(safeMonth).padStart(2, '0')}`;
  const cleanSatker =
    String(satkerKey || 'ALL')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'ALL';

  const prefix =
    kind === 'TOPUP' ? 'PINJ-TOPUP' : kind === 'DISBURSE' ? 'PINJ-DISB' : 'PINJ-BATCH';
  return `${prefix}-${ym}-${cleanSatker}`;
}

/**
 * Membangun statement UPDATE `loans` Mesin 1 dengan optimistic lock `updated_at`
 * serta dirty-check WHERE agar mutasi identik tidak menghasilkan write berlebih di D1.
 */
export function buildUpdateLoanEngineStmt(
  db: D1Database,
  loanId: string,
  prevUpdatedAt: string | null,
  nextState: LoanEngineState,
  options: BuildUpdateLoanEngineOptions = {}
): D1PreparedStatement {
  const loanTypeCode =
    String(nextState.loan_type_code || '')
      .trim()
      .toUpperCase() || null;
  const firstDuePeriod =
    typeof nextState.first_due_period === 'string' && nextState.first_due_period.trim()
      ? nextState.first_due_period.trim()
      : null;
  const monthlyInstallment = toIntRupiah(nextState.monthly_installment, 0);
  const lastInstallmentAmount = toIntRupiah(nextState.last_installment_amount, 0);
  const paidTermsCount = Math.max(0, Math.trunc(Number(nextState.paid_terms_count) || 0));
  const paidPrincipal = Math.max(0, toIntRupiah(nextState.paid_principal, 0));
  const remainingPrincipal = Math.max(0, toIntRupiah(nextState.remaining_principal, 0));
  const nextUnpaidPeriod =
    typeof nextState.next_unpaid_period === 'string' && nextState.next_unpaid_period.trim()
      ? nextState.next_unpaid_period.trim()
      : null;
  const d1Status = toLoanD1Status(nextState.status);
  const isPaid = nextState.status === 'PAID';

  const closedAt = isPaid
    ? options.settledDate !== undefined
      ? options.settledDate
      : nextState.closed_at ?? getTodayJakartaIso()
    : options.clearSettlementOnReopen
      ? null
      : nextState.closed_at ?? null;
  const closedReason = isPaid
    ? nextState.closed_reason ?? 'LUNAS_NORMAL'
    : options.clearSettlementOnReopen
      ? null
      : nextState.closed_reason ?? null;

  const paymentHistoryJson = JSON.stringify(nextState.payment_history ?? []);
  const monthlySummaryJson = JSON.stringify(nextState.monthly_summary ?? {});
  const yearlySummaryJson = JSON.stringify(nextState.yearly_summary ?? {});
  const newUpdatedAt = options.newUpdatedAt || new Date().toISOString();

  const extraSets = (options.extraSetsSql ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const extraBindings = options.extraBindings ?? [];

  const setClauses = [
    'loan_type_code = ?',
    'first_due_period = ?',
    'monthly_installment = ?',
    'last_installment_amount = ?',
    'paid_terms_count = ?',
    'paid_principal = ?',
    'remaining_principal = ?',
    'sisa_pinjaman = ?',
    'monthly_target = ?',
    'planned_installment_amount = ?',
    'next_unpaid_period = ?',
    'status = ?',
    'closed_at = ?',
    'closed_reason = ?',
    'payment_history_json = ?',
    'monthly_summary_json = ?',
    'yearly_summary_json = ?',
    'updated_at = ?',
    ...extraSets,
  ];

  const expectedStatus =
    typeof options.expectedStatus === 'string' && options.expectedStatus.trim()
      ? options.expectedStatus.trim()
      : null;

  const baseBindings: unknown[] = [
    loanTypeCode,
    firstDuePeriod,
    monthlyInstallment,
    lastInstallmentAmount,
    paidTermsCount,
    paidPrincipal,
    remainingPrincipal,
    remainingPrincipal,
    monthlyInstallment,
    monthlyInstallment,
    nextUnpaidPeriod,
    d1Status,
    closedAt,
    closedReason,
    paymentHistoryJson,
    monthlySummaryJson,
    yearlySummaryJson,
    newUpdatedAt,
    ...extraBindings,
    loanId,
    ...(expectedStatus ? [expectedStatus] : []),
    prevUpdatedAt ?? null,
  ];

  const statusGuardSql = expectedStatus ? '\n  AND status = ?' : '';

  if (extraSets.length > 0) {
    const sql = `UPDATE loans
SET ${setClauses.join(',\n    ')}
WHERE id = ?${statusGuardSql}
  AND COALESCE(updated_at, '') = COALESCE(?, '')`;
    return db.prepare(sql).bind(...baseBindings);
  }

  const sql = `UPDATE loans
SET ${setClauses.join(',\n    ')}
WHERE id = ?${statusGuardSql}
  AND COALESCE(updated_at, '') = COALESCE(?, '')
  AND (
    COALESCE(loan_type_code, '') != COALESCE(?, '')
    OR COALESCE(first_due_period, '') != COALESCE(?, '')
    OR monthly_installment != ?
    OR last_installment_amount != ?
    OR paid_terms_count != ?
    OR paid_principal != ?
    OR remaining_principal != ?
    OR sisa_pinjaman != ?
    OR monthly_target != ?
    OR planned_installment_amount != ?
    OR COALESCE(next_unpaid_period, '') != COALESCE(?, '')
    OR LOWER(COALESCE(status, '')) != ?
    OR COALESCE(closed_at, '') != COALESCE(?, '')
    OR COALESCE(closed_reason, '') != COALESCE(?, '')
    OR COALESCE(payment_history_json, '[]') != ?
    OR COALESCE(monthly_summary_json, '{}') != ?
    OR COALESCE(yearly_summary_json, '{}') != ?
  )`;

  return db.prepare(sql).bind(
    ...baseBindings,
    loanTypeCode,
    firstDuePeriod,
    monthlyInstallment,
    lastInstallmentAmount,
    paidTermsCount,
    paidPrincipal,
    remainingPrincipal,
    remainingPrincipal,
    monthlyInstallment,
    monthlyInstallment,
    nextUnpaidPeriod,
    d1Status,
    closedAt,
    closedReason,
    paymentHistoryJson,
    monthlySummaryJson,
    yearlySummaryJson
  );
}

/**
 * Menyiapkan statement upsert `cash_flow` konsolidasi untuk pembayaran/pencairan/kompensasi pinjaman.
 * Jika `year` dan `month` diberikan, `transaction_date` ditetapkan ke `getEffectivePeriodDateIso(year, month)`.
 */
export async function prepareUpsertLoanConsolidatedCashFlowStmt(
  db: D1Database,
  params: UpsertLoanConsolidatedCashFlowParams
): Promise<UpsertConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }> {
  const periodYear = params.year ?? params.periodYear ?? null;
  const periodMonth = params.month ?? params.periodMonth ?? null;
  const hasValidPeriod =
    typeof periodYear === 'number' &&
    Number.isFinite(periodYear) &&
    typeof periodMonth === 'number' &&
    Number.isFinite(periodMonth) &&
    periodMonth >= 1 &&
    periodMonth <= 12;

  const effectiveTransactionDate = hasValidPeriod
    ? getEffectivePeriodDateIso(periodYear, periodMonth)
    : params.transactionDate ?? null;

  return prepareUpsertConsolidatedCashFlowStmt(db, {
    referenceId: params.referenceId,
    direction: params.direction ?? 'in',
    amount: toIntRupiah(params.amount, 0),
    category: params.category || 'loan_repayment',
    description: params.description,
    periodYear: hasValidPeriod ? periodYear : null,
    periodMonth: hasValidPeriod ? periodMonth : null,
    transactionDate: effectiveTransactionDate,
    createdBy: params.createdBy ?? null,
    nowIso: params.nowIso,
    mergeDescription: params.mergeDescription,
    loanActiveGuard: params.loanActiveGuard,
  });
}

/**
 * Menyiapkan statement decrement/delete `cash_flow` konsolidasi saat cancel pembayaran pinjaman.
 * Menghapus baris `cash_flow` jika sisa nominal <= 0.
 */
export async function prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt(
  db: D1Database,
  params: DecrementLoanConsolidatedCashFlowParams
): Promise<DecrementConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }> {
  return prepareDecrementOrDeleteConsolidatedCashFlowStmt(db, {
    referenceId: params.referenceId,
    direction: params.direction ?? 'in',
    reverseAmount: toIntRupiah(params.reverseAmount, 0),
    mergeDescription: params.mergeDescription,
  });
}

/**
 * Memeriksa apakah anggota sudah memiliki pinjaman `active` dengan `loan_type_code` yang sama
 * (validasi sebelum terkena partial unique index `uq_loans_active_member_type`).
 */
export async function checkActiveSameTypeLoan(
  db: D1Database,
  memberId: string,
  loanTypeCode: string,
  excludeLoanId?: string | null
): Promise<LoanD1Row | null> {
  const cleanMemberId = String(memberId || '').trim();
  const cleanTypeCode = String(loanTypeCode || '')
    .trim()
    .toUpperCase();
  if (!cleanMemberId || !cleanTypeCode) {
    return null;
  }

  const cleanExcludeId = typeof excludeLoanId === 'string' ? excludeLoanId.trim() : '';
  const whereExclude = cleanExcludeId ? 'AND l.id != ?' : '';
  const bindings: unknown[] = cleanExcludeId
    ? [cleanMemberId, cleanTypeCode, cleanExcludeId]
    : [cleanMemberId, cleanTypeCode];

  const row = await db
    .prepare(
      `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
       FROM loans l
       LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
       WHERE l.member_id = ?
         AND l.status IN ('active', 'ACTIVE')
         AND UPPER(COALESCE(NULLIF(l.loan_type_code, ''), lt.code, '')) = ?
         ${whereExclude}
       ORDER BY COALESCE(l.disbursed_at, l.approved_at, l.transaction_date, l.created_at) ASC
       LIMIT 1`
    )
    .bind(...bindings)
    .first<LoanD1Row>();

  return row ?? null;
}

/**
 * Mengambil seluruh pinjaman berstatus `active` milik seorang anggota
 * (mendukung pinjaman paralel lintas `loan_type_code`).
 */
export async function listMemberActiveLoans(
  db: D1Database,
  memberId: string
): Promise<LoanD1Row[]> {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) return [];

  const res = await db
    .prepare(
      `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
       FROM loans l
       LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
       WHERE l.member_id = ?
         AND LOWER(l.status) = 'active'
       ORDER BY COALESCE(l.disbursed_at, l.approved_at, l.transaction_date, l.created_at) ASC, l.id ASC`
    )
    .bind(cleanMemberId)
    .all<LoanD1Row>();

  return res.results ?? [];
}

/**
 * Mengembalikan prepared statement bump `sync_versions` untuk `active_loans`.
 */
export function buildBumpActiveLoansSyncStmt(db: D1Database): D1PreparedStatement {
  return bumpSyncVersionStmt(db, 'active_loans');
}

/**
 * Menghasilkan daftar jadwal virtual 1..tenor dari 1 baris `loans` Mesin 1
 * dengan ID deterministik `virt:${loanId}:${termNumber}` dan tanpa menyentuh tabel jadwal fisik.
 */
export function buildVirtualSchedulesForLoan(row: LoanD1Row): VirtualLoanScheduleApiRow[] {
  const principal = toIntRupiah(row.principal_amount || row.amount || 0, 0);
  if (principal <= 0) {
    return [];
  }

  const state = hydrateLoanEngineState(row);
  const virtualRows = generateVirtualLoanSchedule(state);

  return virtualRows.map((v) => {
    const dueYear = Number(v.due_period.slice(0, 4));
    const dueMonth = Number(v.due_period.slice(5, 7));
    return {
      id: formatVirtualLoanScheduleId(row.id, v.term_number),
      loan_id: row.id,
      period_number: v.term_number,
      term_number: v.term_number,
      due_date: getEffectivePeriodDateIso(dueYear, dueMonth),
      due_period: v.due_period,
      target_amount: v.target_amount,
      principal_portion: v.target_amount,
      margin_portion: 0,
      paid_amount: v.paid_amount,
      status: v.status === 'PAID' ? 'paid' : 'unpaid',
      paid_at: v.payment_date,
      payment_ref: v.payment_ref,
      payment_kind: v.payment_kind,
    };
  });
}

/**
 * Mengonversi `payment_history_json` dari 1 baris `loans` menjadi daftar entri riwayat angsuran
 * yang kompatibel dengan struktur API respons laporan/matriks tanpa query tambahan ke D1.
 */
export function buildVirtualRepaymentsForLoan(row: LoanD1Row): VirtualLoanRepaymentApiRow[] {
  const state = hydrateLoanEngineState(row);
  return state.payment_history.map((entry, idx) => {
    const hasValidPeriod = isValidPeriodKey(entry.period);
    const periodYear = hasValidPeriod ? Number(entry.period.slice(0, 4)) : null;
    const periodMonth = hasValidPeriod ? Number(entry.period.slice(5, 7)) : null;
    const scheduleId = formatVirtualLoanScheduleId(row.id, entry.from_term);
    return {
      id: `virt-rep:${row.id}:${entry.from_term}:${entry.to_term}:${idx + 1}`,
      loan_id: row.id,
      schedule_id: scheduleId,
      amount_paid: entry.amount,
      principal_portion: entry.amount,
      margin_portion: 0,
      period_year: periodYear,
      period_month: periodMonth,
      transaction_date: entry.date,
      payment_date: entry.date,
      payment_method: entry.method ?? null,
      receipt_number: entry.ref,
      notes: entry.notes ?? null,
      kind: entry.kind,
      from_term: entry.from_term,
      to_term: entry.to_term,
    };
  });
}

/**
 * Menghitung kewajiban angsuran jatuh tempo pada periode `(year, month)` murni dari
 * baris `loans` Mesin 1 (tanpa query jadwal fisik).
 */
export function computeMemberMonthlyLoanDueFromRows(
  loans: LoanD1Row[],
  year: number,
  month: number
): MemberMonthlyLoanDueResult {
  const safeYear = Math.trunc(Number(year));
  const safeMonth = Math.trunc(Number(month));
  if (
    !Number.isFinite(safeYear) ||
    safeYear < 1900 ||
    safeYear > 2100 ||
    !Number.isFinite(safeMonth) ||
    safeMonth < 1 ||
    safeMonth > 12
  ) {
    return { totalDue: 0, breakdown: [] };
  }

  const targetPeriod = `${String(safeYear).padStart(4, '0')}-${String(safeMonth).padStart(2, '0')}`;
  const targetTotalMonths = safeYear * 12 + (safeMonth - 1);

  let totalDue = 0;
  const breakdown: MemberMonthlyLoanDueBreakdown[] = [];

  for (const row of loans) {
    const rawStatus = String(row.status || '')
      .trim()
      .toLowerCase();
    if (rawStatus && !ACTIVE_LOAN_STATUS_SET.has(rawStatus)) {
      continue;
    }

    const principal = toIntRupiah(row.principal_amount || row.amount || 0, 0);
    if (principal <= 0) {
      continue;
    }

    const state = hydrateLoanEngineState(row);
    if (state.status === 'PAID' || state.remaining_principal <= 0) {
      continue;
    }

    if (!isValidPeriodKey(state.first_due_period)) {
      continue;
    }

    const firstYear = Number(state.first_due_period.slice(0, 4));
    const firstMonth = Number(state.first_due_period.slice(5, 7));
    const firstTotalMonths = firstYear * 12 + (firstMonth - 1);
    const termNumber = targetTotalMonths - firstTotalMonths + 1;

    if (termNumber < 1 || termNumber > state.tenor_months) {
      continue;
    }

    let alreadyPaid = false;
    if (state.payment_history.length > 0) {
      for (const entry of state.payment_history) {
        if (termNumber >= entry.from_term && termNumber <= entry.to_term) {
          alreadyPaid = true;
          break;
        }
      }
    } else if (state.paid_terms_count > 0 && termNumber <= state.paid_terms_count) {
      alreadyPaid = true;
    }

    if (alreadyPaid) {
      continue;
    }

    const termTarget = getTermTargetAmount(state, termNumber);
    const dueAmount = Math.min(state.remaining_principal, termTarget);
    if (dueAmount <= 0) {
      continue;
    }

    totalDue += dueAmount;
    breakdown.push({
      loanId: row.id,
      loanNumber: String(row.loan_number ?? ''),
      loanTypeCode: state.loan_type_code,
      period: targetPeriod,
      dueAmount,
    });
  }

  return { totalDue, breakdown };
}

/**
 * Memangkas `monthly_summary_json` pada akad `paid` di tahun `targetYear` HANYA jika
 * sudah tidak ada lagi akad `active` pada tahun tersebut (`yearly_summary_json` tetap utuh).
 */
export async function pruneArchivedLoanMonthlySummaryInD1(
  db: D1Database,
  targetYear: number
): Promise<PruneArchivedLoanMonthlySummaryResult> {
  const safeYear = Math.trunc(Number(targetYear));
  if (!Number.isFinite(safeYear) || safeYear < 1900 || safeYear > 2100) {
    return {
      year: safeYear || 0,
      activeLoansInYear: 0,
      prunedLoansCount: 0,
      blocked: false,
    };
  }

  const yearStr = String(safeYear).padStart(4, '0');

  const loansRes = await db
    .prepare(
      `SELECT
         id, member_id, loan_type_code, status,
         amount, principal_amount, tenor, agreed_tenor_months,
         start_date, transaction_date, disbursed_at, approved_at, created_at,
         first_due_period, monthly_installment, last_installment_amount,
         paid_terms_count, paid_principal, remaining_principal, next_unpaid_period,
         closed_at, closed_reason,
         payment_history_json, monthly_summary_json, yearly_summary_json
       FROM loans
       WHERE status IN (
         'active', 'ACTIVE', 'approved', 'APPROVED', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED',
         'paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED'
       )`
    )
    .all<LoanD1Row>();

  let activeLoansInYear = 0;
  const activeApprovalYearsSet = new Set<number>();
  const candidates: LoanD1Row[] = [];

  for (const row of loansRes.results ?? []) {
    const statusLower = String(row.status ?? '').trim().toLowerCase();
    const isActive =
      statusLower === 'active' ||
      statusLower === 'approved' ||
      statusLower === 'berjalan' ||
      statusLower === 'disbursed';
    const isPaid =
      statusLower === 'paid' || statusLower === 'paid_off' || statusLower === 'completed';

    const loanYearStr = String(
      row.disbursed_at || row.approved_at || row.transaction_date || row.created_at || ''
    ).slice(0, 4);

    if (isActive) {
      if (loanYearStr === yearStr) {
        activeLoansInYear += 1;
      }
      const approvalYr = Number(
        String(
          row.approved_at || row.disbursed_at || row.transaction_date || row.created_at || ''
        ).slice(0, 4)
      );
      if (Number.isInteger(approvalYr) && approvalYr !== safeYear) {
        activeApprovalYearsSet.add(approvalYr);
      }
    } else if (isPaid) {
      if (
        loanYearStr === yearStr &&
        String(row.monthly_summary_json ?? '{}').trim() !== '{}'
      ) {
        candidates.push(row);
      }
    }
  }

  if (activeLoansInYear > 0) {
    return {
      year: safeYear,
      activeLoansInYear,
      prunedLoansCount: 0,
      blocked: true,
    };
  }

  if (candidates.length === 0) {
    return {
      year: safeYear,
      activeLoansInYear: 0,
      prunedLoansCount: 0,
      blocked: false,
    };
  }

  const now = new Date().toISOString();
  const updateStmts: D1PreparedStatement[] = [];

  for (const row of candidates) {
    const state = hydrateLoanEngineState(row);
    const pruned = pruneArchivedLoanMonthlySummary(state, activeApprovalYearsSet);
    if (
      Object.keys(pruned.monthly_summary).length === 0 &&
      (Object.keys(state.monthly_summary).length > 0 ||
        String(row.monthly_summary_json ?? '{}').trim() !== '{}')
    ) {
      updateStmts.push(
        db
          .prepare(
            `UPDATE loans
             SET monthly_summary_json = '{}',
                 updated_at = ?
             WHERE id = ?
               AND COALESCE(monthly_summary_json, '{}') != '{}'`
          )
          .bind(now, row.id)
      );
    }
  }

  if (updateStmts.length === 0) {
    return {
      year: safeYear,
      activeLoansInYear: 0,
      prunedLoansCount: 0,
      blocked: false,
    };
  }

  await executeChunkedBatch(db, [...updateStmts, buildBumpActiveLoansSyncStmt(db)]);

  return {
    year: safeYear,
    activeLoansInYear: 0,
    prunedLoansCount: updateStmts.length,
    blocked: false,
  };
}

/**
 * Mengambil versi sinkronisasi terbaru untuk `active_loans` (untuk in-place patch IndexedDB).
 */
export async function fetchActiveLoansSyncVersion(db: D1Database): Promise<number | undefined> {
  try {
    const row = await db
      .prepare("SELECT version FROM sync_versions WHERE table_name = 'active_loans' LIMIT 1")
      .first<{ version?: number | string | null }>();
    const parsed = Number(row?.version);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : undefined;
  } catch {
    return undefined;
  }
}
