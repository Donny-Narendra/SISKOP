import {
  applyFifoLoanPayment,
  applyTopUpOrClearanceSettlement,
  cancelLoanPayment,
  generateVirtualLoanSchedule,
  isValidPeriodKey,
  parseVirtualLoanScheduleId,
  type LoanEngineState,
  type LoanPaymentHistoryEntry,
  type LoanPaymentKind,
} from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildLoanMetricDeltaUpdate,
  computeLoanMetricDelta,
  getTodayWib,
  hasNonZeroLoanDelta,
  type LoanMetricDeltaInput,
  type LoanMetricSnapshotInput,
} from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
  resolveRepaymentEffectiveYmd,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpActiveLoansSyncStmt,
  buildLoanRefPrefixSafeBatchRef,
  buildUpdateLoanEngineStmt,
  buildVirtualRepaymentsForLoan,
  buildVirtualSchedulesForLoan,
  checkActiveSameTypeLoan,
  hydrateLoanEngineState,
  prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt,
  prepareUpsertLoanConsolidatedCashFlowStmt,
  type LoanD1Row,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface RepaymentLoanRow extends LoanD1Row {
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  amount: number;
  principal_amount: number;
  cost_price: number;
  markup_amount: number;
  item_description: string | null;
  sisa_pinjaman: number;
  status: string;
  updated_at: string | null;
  member_nrp?: string;
  member_nama?: string;
  member_satker?: string | null;
  member_status_legacy?: string | null;
  member_membership_status?: string | null;
  lt_code?: string | null;
  loan_type_name?: string | null;
}

function toLoanMetricSnapshot(
  row: RepaymentLoanRow,
  nextState?: LoanEngineState,
  nowIso?: string
): LoanMetricSnapshotInput {
  if (!nextState) {
    return {
      ...row,
      member_status: row.member_status_legacy ?? 'aktif',
    };
  }
  return {
    ...row,
    member_status: row.member_status_legacy ?? 'aktif',
    status: nextState.status === 'PAID' ? 'paid' : 'active',
    paid_terms_count: nextState.paid_terms_count,
    paid_principal: nextState.paid_principal,
    remaining_principal: nextState.remaining_principal,
    sisa_pinjaman: nextState.remaining_principal,
    next_unpaid_period: nextState.next_unpaid_period,
    closed_at: nextState.status === 'PAID' ? (nextState.closed_at ?? nowIso ?? null) : null,
    closed_reason: nextState.closed_reason ?? null,
    payment_history_json: JSON.stringify(nextState.payment_history),
    monthly_summary_json: JSON.stringify(nextState.monthly_summary),
    yearly_summary_json: JSON.stringify(nextState.yearly_summary),
    updated_at: nowIso ?? row.updated_at,
  };
}

function accumulateLoanDelta(
  target: Required<
    Pick<
      LoanMetricDeltaInput,
      | 'activeLoansCountDelta'
      | 'activeLoansBalanceDelta'
      | 'paidOffLoansYearCountDelta'
      | 'installmentPaidDelta'
      | 'installmentUnpaidDelta'
    >
  >,
  delta: LoanMetricDeltaInput
): void {
  target.activeLoansCountDelta += delta.activeLoansCountDelta ?? 0;
  target.activeLoansBalanceDelta += delta.activeLoansBalanceDelta ?? 0;
  target.paidOffLoansYearCountDelta += delta.paidOffLoansYearCountDelta ?? 0;
  target.installmentPaidDelta += delta.installmentPaidDelta ?? 0;
  target.installmentUnpaidDelta += delta.installmentUnpaidDelta ?? 0;
}

interface LegacyScheduleLookupRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string | null;
  target_amount?: number | null;
  paid_amount?: number | null;
  status?: string | null;
}

interface BatchRepaymentItemInput {
  loan_id?: unknown;
  loanId?: unknown;
  member_id?: unknown;
  memberId?: unknown;
  loan_type_code?: unknown;
  loanTypeCode?: unknown;
  schedule_id?: unknown;
  scheduleId?: unknown;
  term_number?: unknown;
  termNumber?: unknown;
  period?: unknown;
  target_period?: unknown;
  amount?: unknown;
  amount_paid?: unknown;
  amountPaid?: unknown;
  count?: unknown;
  terms?: unknown;
  payment_date?: unknown;
  paymentDate?: unknown;
  effective_date?: unknown;
  effectiveDate?: unknown;
  satker?: unknown;
  ref?: unknown;
  notes?: unknown;
}

interface CancelTargetItem {
  loanId: string | null;
  scheduleId: string | null;
  termNumber: number | null;
  ref: string | null;
  period: string | null;
}

const CHUNK_SIZE = 50;
const RUNNING_STATUSES_SQL = "('active', 'approved', 'berjalan', 'disbursed')";

const LOAN_WITH_MEMBER_SELECT = `SELECT l.*,
  a.nrp AS member_nrp,
  a.nama AS member_nama,
  a.satker AS member_satker,
  a.status AS member_status_legacy,
  a.membership_status AS member_membership_status,
  lt.code AS lt_code,
  lt.name AS loan_type_name
FROM loans l
JOIN anggota a ON a.id = l.member_id
LEFT JOIN loan_types lt ON lt.id = l.loan_type_id`;

function buildUpdatedLoanPatchRow(
  loanRow: RepaymentLoanRow,
  nextState: LoanEngineState,
  nowIso: string
): Record<string, unknown> {
  const resolvedTypeCode =
    String(nextState.loan_type_code || loanRow.loan_type_code || loanRow.lt_code || 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';
  return {
    ...loanRow,
    member_name: loanRow.member_nama,
    member_nama: loanRow.member_nama,
    member_nrp: loanRow.member_nrp,
    member_satker: loanRow.member_satker,
    loan_type_code: resolvedTypeCode,
    loan_type_name: loanRow.loan_type_name ?? null,
    status: nextState.status === 'PAID' ? 'paid' : 'active',
    sisa_pinjaman: nextState.remaining_principal,
    remaining_principal: nextState.remaining_principal,
    paid_principal: nextState.paid_principal,
    paid_terms_count: nextState.paid_terms_count,
    next_unpaid_period: nextState.next_unpaid_period,
    closed_at: nextState.closed_at,
    payment_history_json: JSON.stringify(nextState.payment_history),
    monthly_summary_json: JSON.stringify(nextState.monthly_summary),
    yearly_summary_json: JSON.stringify(nextState.yearly_summary),
    updated_at: nowIso,
  };
}

async function fetchActiveLoansSyncVersion(db: D1Database): Promise<number | undefined> {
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

function parseOptionalPositiveInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Math.trunc(Number(val));
  return Number.isInteger(num) && num >= 1 ? num : null;
}

function parseOptionalPeriodFromParams(
  periodVal: unknown,
  yearVal: unknown,
  monthVal: unknown
): string | null {
  if (typeof periodVal === 'string') {
    const trimmed = periodVal.trim();
    if (isValidPeriodKey(trimmed)) return trimmed;
  }
  const yr = Math.trunc(Number(yearVal));
  const mo = Math.trunc(Number(monthVal));
  if (
    Number.isInteger(yr) &&
    yr >= 1900 &&
    yr <= 2100 &&
    Number.isInteger(mo) &&
    mo >= 1 &&
    mo <= 12
  ) {
    return `${String(yr).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
  }
  return null;
}

function extractYearMonth(dateStr: unknown): { year: number; month: number } | null {
  if (typeof dateStr !== 'string') return null;
  const m = dateStr.trim().match(/^(\d{4})-(\d{1,2})/);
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

function isAuditModeBody(body: Record<string, unknown>): boolean {
  if (
    body.audit === true ||
    body.audit_mode === true ||
    body.auditMode === true ||
    body.is_audit_only === true ||
    body.isAuditOnly === true
  ) {
    return true;
  }
  if (typeof body.mode === 'string' && body.mode.trim().toLowerCase() === 'audit') {
    return true;
  }
  if (body.record_cash_flow === false || body.recordCashFlow === false) {
    return true;
  }
  return false;
}

function hasUnsafeLoanPrefix(ref: string): boolean {
  const upper = ref.trim().toUpperCase();
  return upper.startsWith('LOAN-') || upper.startsWith('PJ-') || upper.startsWith('LN');
}

function makeSafePaymentRef(
  prefix: string,
  dateYmd: string,
  customRef?: string | null
): string {
  const cleanCustom = typeof customRef === 'string' ? customRef.trim() : '';
  if (cleanCustom) {
    return cleanCustom;
  }
  const ym = extractYearMonth(dateYmd);
  const yy = ym ? String(ym.year).slice(-2) : String(new Date().getUTCFullYear()).slice(-2);
  const mm = ym ? String(ym.month).padStart(2, '0') : '01';
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  const candidate = `${prefix}${yy}${mm}-${rand}`;
  return hasUnsafeLoanPrefix(candidate) ? `PINJ-${candidate}` : candidate;
}

function toSatkerSlug(satker: string | null | undefined): string {
  return (
    String(satker || 'ALL')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'ALL'
  );
}

function resolveBatchCashFlowRef(params: {
  explicitBatchRef: string;
  year: number;
  month: number;
  satkerKey: string;
  distinctBucketCount: number;
  distinctPeriodCount: number;
  distinctSatkerCount: number;
}): string {
  const cleanExplicit = params.explicitBatchRef.trim();
  if (cleanExplicit && !hasUnsafeLoanPrefix(cleanExplicit)) {
    if (params.distinctBucketCount <= 1) {
      return cleanExplicit;
    }
    const ym = `${String(params.year).padStart(4, '0')}-${String(params.month).padStart(2, '0')}`;
    const slug = toSatkerSlug(params.satkerKey);
    if (params.distinctPeriodCount <= 1) {
      return `${cleanExplicit}-${slug}`;
    }
    if (params.distinctSatkerCount <= 1) {
      return `${cleanExplicit}-${ym}`;
    }
    return `${cleanExplicit}-${ym}-${slug}`;
  }

  return buildLoanRefPrefixSafeBatchRef(
    params.year,
    params.month,
    params.satkerKey,
    'BATCH_REPAY'
  );
}

function buildConsolidatedRepaymentCashFlowDescription(params: {
  year: number;
  month: number;
  satkerKey: string;
  termCount: number;
  loanCount: number;
  batchRef: string;
  amount: number;
}): string {
  const ym = `${String(params.year).padStart(4, '0')}-${String(params.month).padStart(2, '0')}`;
  const satkerLabel = params.satkerKey !== 'ALL' ? ` Satker ${params.satkerKey}` : '';
  return `Angsuran Pinjaman Batch ${ym}${satkerLabel} [${params.batchRef}] (${params.loanCount} akad, ${params.termCount} termin — Rp ${formatRupiahPlain(params.amount)})`;
}

async function fetchSingleLoanWithMember(
  db: D1Database,
  loanId: string
): Promise<RepaymentLoanRow | null> {
  const row = await db
    .prepare(`${LOAN_WITH_MEMBER_SELECT} WHERE l.id = ? LIMIT 1`)
    .bind(loanId)
    .first<RepaymentLoanRow>();
  return row ?? null;
}

async function fetchLoansByIdsChunked(
  db: D1Database,
  loanIds: string[]
): Promise<Map<string, RepaymentLoanRow>> {
  const result = new Map<string, RepaymentLoanRow>();
  const uniqueIds = Array.from(new Set(loanIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  if (uniqueIds.length === 1) {
    const single = await fetchSingleLoanWithMember(db, uniqueIds[0]!);
    if (single) result.set(single.id, single);
    return result;
  }

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const slice = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(`${LOAN_WITH_MEMBER_SELECT} WHERE l.id IN (${placeholders})`)
      .bind(...slice)
      .all<RepaymentLoanRow>();
    for (const row of res.results ?? []) {
      result.set(row.id, row);
    }
  }

  return result;
}

async function fetchActiveLoansByMemberIdsChunked(
  db: D1Database,
  memberIds: string[]
): Promise<RepaymentLoanRow[]> {
  const rows: RepaymentLoanRow[] = [];
  const uniqueIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return rows;

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const slice = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `${LOAN_WITH_MEMBER_SELECT}
         WHERE l.member_id IN (${placeholders})
           AND LOWER(l.status) IN ${RUNNING_STATUSES_SQL}
         ORDER BY a.nrp ASC, l.created_at ASC`
      )
      .bind(...slice)
      .all<RepaymentLoanRow>();
    rows.push(...(res.results ?? []));
  }

  return rows;
}

async function fetchLegacySchedulesByIdsReadOnly(
  db: D1Database,
  scheduleIds: string[]
): Promise<Map<string, LegacyScheduleLookupRow>> {
  const map = new Map<string, LegacyScheduleLookupRow>();
  const uniqueIds = Array.from(new Set(scheduleIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return map;

  if (uniqueIds.length === 1) {
    const row = await db
      .prepare(
        `SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status
         FROM loan_schedules
         WHERE id = ?
         LIMIT 1`
      )
      .bind(uniqueIds[0]!)
      .first<LegacyScheduleLookupRow>();
    if (row) map.set(row.id, row);
    return map;
  }

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const slice = uniqueIds.slice(i, i + CHUNK_SIZE);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status
         FROM loan_schedules
         WHERE id IN (${placeholders})`
      )
      .bind(...slice)
      .all<LegacyScheduleLookupRow>();
    for (const row of res.results ?? []) {
      map.set(row.id, row);
    }
  }

  return map;
}

function assertRepaymentMemberActive(params: {
  memberId: string;
  memberName?: string | null;
  legacyStatus?: string | null;
  membershipStatus?: string | null;
}): Response | null {
  const memSt = String(params.membershipStatus || 'ACTIVE')
    .trim()
    .toUpperCase();
  const legSt = String(params.legacyStatus || 'aktif')
    .trim()
    .toLowerCase();
  if (memSt !== 'ACTIVE' || (legSt !== 'aktif' && legSt !== 'active')) {
    const effectiveStatus = memSt !== 'ACTIVE' ? memSt : legSt;
    return jsonResponse(
      {
        error: `Anggota ${params.memberName || params.memberId} berstatus ${effectiveStatus} dan tidak diizinkan melakukan pembayaran angsuran pinjaman berjadwal.`,
        code: 'MEMBER_NOT_ACTIVE',
      },
      403
    );
  }
  return null;
}

function checkLoanMemberActive(loanRow: RepaymentLoanRow): Response | null {
  return assertRepaymentMemberActive({
    memberId: loanRow.member_id,
    memberName: loanRow.member_nama,
    legacyStatus: loanRow.member_status_legacy,
    membershipStatus: loanRow.member_membership_status,
  });
}

function buildSingleRepaymentCashFlowDescription(
  loan: RepaymentLoanRow,
  termLabel: string,
  paymentMethod?: string | null
): string {
  const memberSeg = [loan.member_nrp, loan.member_nama].filter(Boolean).join(' - ');
  const methodSeg = paymentMethod ? ` [${paymentMethod}]` : '';
  return `Angsuran Pinjaman (${loan.loan_number || loan.id}) ${termLabel}${memberSeg ? ` — ${memberSeg}` : ''}${methodSeg}`;
}

function makeVirtualRepaymentResponseItem(params: {
  loanId: string;
  termNumber: number;
  amountPaid: number;
  txDate: string;
  receiptRef: string;
  kind?: LoanPaymentKind;
}) {
  return {
    id: `virt-rep:${params.loanId}:${params.termNumber}`,
    loan_id: params.loanId,
    schedule_id: `virt:${params.loanId}:${params.termNumber}`,
    period_number: params.termNumber,
    amount_paid: params.amountPaid,
    principal_portion: params.amountPaid,
    margin_portion: 0,
    transaction_date: params.txDate,
    receipt_number: params.receiptRef,
    kind: params.kind ?? 'REGULAR',
  };
}

/**
 * GET /api/loans/repayments
 * Membaca riwayat angsuran Mesin 1 langsung dari `loans.payment_history_json`
 * beserta jadwal virtual (`generateVirtualLoanSchedule`) tanpa menyentuh `loan_repayments`.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const loanId = (url.searchParams.get('loan_id') || '').trim();
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const batchRef = (url.searchParams.get('batch_ref') || url.searchParams.get('ref') || '').trim();
  const periodFilter = parseOptionalPeriodFromParams(
    url.searchParams.get('period'),
    url.searchParams.get('year') ?? url.searchParams.get('period_year'),
    url.searchParams.get('month') ?? url.searchParams.get('period_month')
  );
  const yearOnly = parseOptionalPositiveInt(url.searchParams.get('year'));
  const includeSchedules =
    Boolean(loanId) ||
    ['1', 'true'].includes((url.searchParams.get('include_schedules') || '').toLowerCase());

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (loanId) {
    whereClauses.push('l.id = ?');
    bindings.push(loanId);
  }
  if (memberId) {
    whereClauses.push('l.member_id = ?');
    bindings.push(memberId);
  }
  if (batchRef) {
    const escaped = batchRef.replace(/[%_\\]/g, '\\$&');
    whereClauses.push("l.payment_history_json LIKE ? ESCAPE '\\'");
    bindings.push(`%${escaped}%`);
  } else if (periodFilter) {
    const escaped = periodFilter.replace(/[%_\\]/g, '\\$&');
    whereClauses.push("l.payment_history_json LIKE ? ESCAPE '\\'");
    bindings.push(`%${escaped}%`);
  } else if (!loanId && !memberId) {
    whereClauses.push("COALESCE(l.payment_history_json, '[]') != '[]'");
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const limitSql = !loanId && !memberId ? 'LIMIT 200' : '';

  const loansRes = await env.DB.prepare(
    `${LOAN_WITH_MEMBER_SELECT}
     ${whereSql}
     ORDER BY l.updated_at DESC, l.created_at DESC
     ${limitSql}`
  )
    .bind(...bindings)
    .all<RepaymentLoanRow>();

  const loanRows = loansRes.results ?? [];
  if (loanId && loanRows.length === 0) {
    return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
  }

  const repayments: Array<Record<string, unknown>> = [];
  let totalAmount = 0;

  for (const row of loanRows) {
    const virtualEntries = buildVirtualRepaymentsForLoan(row);
    for (const entry of virtualEntries) {
      if (batchRef && entry.receipt_number !== batchRef && !entry.receipt_number.includes(batchRef)) {
        continue;
      }
      if (periodFilter) {
        const entryPeriod =
          entry.period_year && entry.period_month
            ? `${String(entry.period_year).padStart(4, '0')}-${String(entry.period_month).padStart(2, '0')}`
            : '';
        if (entryPeriod !== periodFilter) continue;
      } else if (yearOnly && entry.period_year !== yearOnly) {
        continue;
      }

      totalAmount += entry.amount_paid;
      repayments.push({
        ...entry,
        loan_number: row.loan_number,
        loan_type_code: row.loan_type_code ?? row.lt_code ?? null,
        loan_type_name: row.loan_type_name ?? null,
        member_id: row.member_id,
        member_nrp: row.member_nrp ?? null,
        member_nama: row.member_nama ?? null,
        member_satker: row.member_satker ?? null,
      });
    }
  }

  if (loanId && loanRows[0]) {
    const targetRow = loanRows[0];
    const state = hydrateLoanEngineState(targetRow);
    return jsonResponse(
      {
        success: true,
        loan: {
          id: targetRow.id,
          loan_number: targetRow.loan_number,
          member_id: targetRow.member_id,
          loan_type_code: state.loan_type_code,
          principal_amount: state.principal_amount,
          tenor_months: state.tenor_months,
          monthly_installment: state.monthly_installment,
          last_installment_amount: state.last_installment_amount,
          paid_terms_count: state.paid_terms_count,
          paid_principal: state.paid_principal,
          remaining_principal: state.remaining_principal,
          sisa_pinjaman: state.remaining_principal,
          next_unpaid_period: state.next_unpaid_period,
          status: targetRow.status,
          closed_at: state.closed_at,
          closed_reason: state.closed_reason,
          payment_history: state.payment_history,
        },
        schedules: includeSchedules ? buildVirtualSchedulesForLoan(targetRow) : [],
        repayments,
        totalCount: repayments.length,
        totalAmount,
      },
      200
    );
  }

  return jsonResponse(
    {
      success: true,
      repayments,
      totalCount: repayments.length,
      totalAmount,
    },
    200
  );
};

async function handleBatchFifoRepayment(
  db: D1Database,
  userId: string,
  body: Record<string, unknown>,
  nowIso: string
): Promise<Response> {
  const todayIso = getTodayJakartaIso();
  const [curY, curM] = todayIso.split('-').map(Number);

  const cutoffPeriodParam =
    typeof body.cutoff_period === 'string'
      ? body.cutoff_period.trim()
      : typeof body.period === 'string'
        ? body.period.trim()
        : '';
  const hasExplicitCutoff =
    Boolean(cutoffPeriodParam && isValidPeriodKey(cutoffPeriodParam)) ||
    body.cutoff_year !== undefined ||
    body.cutoffYear !== undefined ||
    body.targetYear !== undefined ||
    body.period_year !== undefined ||
    body.cutoff_month !== undefined ||
    body.cutoffMonth !== undefined ||
    body.targetMonth !== undefined ||
    body.period_month !== undefined;

  const rawYear =
    cutoffPeriodParam && isValidPeriodKey(cutoffPeriodParam)
      ? Number(cutoffPeriodParam.slice(0, 4))
      : body.cutoff_year ?? body.cutoffYear ?? body.targetYear ?? body.period_year ?? curY;
  const rawMonth =
    cutoffPeriodParam && isValidPeriodKey(cutoffPeriodParam)
      ? Number(cutoffPeriodParam.slice(5, 7))
      : body.cutoff_month ?? body.cutoffMonth ?? body.targetMonth ?? body.period_month ?? curM;

  const cutoffYear = Math.trunc(Number(rawYear));
  const cutoffMonth = Math.trunc(Number(rawMonth));
  if (
    !Number.isFinite(cutoffYear) ||
    cutoffYear < 1900 ||
    cutoffYear > 2100 ||
    !Number.isFinite(cutoffMonth) ||
    cutoffMonth < 1 ||
    cutoffMonth > 12
  ) {
    return jsonResponse({ error: 'cutoff_year atau cutoff_month tidak valid.' }, 400);
  }

  const cutoffPeriod = `${String(cutoffYear).padStart(4, '0')}-${String(cutoffMonth).padStart(2, '0')}`;
  const startPeriod = `${String(cutoffYear).padStart(4, '0')}-01`;
  const cutoffDateStr = getEffectivePeriodDateIso(cutoffYear, cutoffMonth);

  const restrictToTargetYear = Boolean(
    body.restrict_to_target_year ?? body.restrictToTargetYear
  );
  const auditMode = isAuditModeBody(body);
  const recordCashFlow = !auditMode;
  const paymentMethod =
    String(body.payment_method ?? body.paymentMethod ?? 'POTONG_GAJI').trim() ||
    'POTONG_GAJI';
  const explicitBatchRef = String(
    body.batch_ref ?? body.batchRef ?? body.reference_no ?? body.receipt_number ?? ''
  ).trim();
  const topLevelSatker = normalizeSatker(body.satker);
  const customNotes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  const explicitDateRaw =
    body.effective_date ?? body.effectiveDate ?? body.transaction_date ?? body.payment_date;
  if (
    explicitDateRaw !== undefined &&
    explicitDateRaw !== null &&
    explicitDateRaw !== '' &&
    !isValidYmd(explicitDateRaw)
  ) {
    return jsonResponse(
      { error: 'Format effective_date / transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
      400
    );
  }
  const explicitEffectiveDate = isValidYmd(explicitDateRaw) ? explicitDateRaw.trim() : null;

  const rawItems = Array.isArray(body.items) ? (body.items as BatchRepaymentItemInput[]) : null;
  const rawLoanIds = Array.isArray(body.loan_ids)
    ? body.loan_ids
    : Array.isArray(body.loanIds)
      ? body.loanIds
      : null;

  interface PlannedBatchLoanItem {
    loanRow: RepaymentLoanRow;
    explicitAmount: number | null;
    explicitTermsCount: number | null;
    satkerKey: string;
    itemDate: string | null;
    itemNotes: string | null;
    itemRef: string | null;
  }

  const plannedQueue: PlannedBatchLoanItem[] = [];

  if (rawItems && rawItems.length > 0) {
    const itemLoanIds: string[] = [];
    const itemMemberIds: string[] = [];
    for (const item of rawItems) {
      const lid = String(item.loan_id ?? item.loanId ?? '').trim();
      const mid = String(item.member_id ?? item.memberId ?? '').trim();
      if (lid) itemLoanIds.push(lid);
      else if (mid) itemMemberIds.push(mid);
    }

    const [loansById, memberLoansList] = await Promise.all([
      fetchLoansByIdsChunked(db, itemLoanIds),
      fetchActiveLoansByMemberIdsChunked(db, itemMemberIds),
    ]);

    const loansByMember = new Map<string, RepaymentLoanRow[]>();
    for (const row of memberLoansList) {
      const arr = loansByMember.get(row.member_id) ?? [];
      arr.push(row);
      loansByMember.set(row.member_id, arr);
    }

    const missingMemberIds = Array.from(
      new Set(
        rawItems
          .map((item) => {
            const lid = String(item.loan_id ?? item.loanId ?? '').trim();
            const mid = String(item.member_id ?? item.memberId ?? '').trim();
            return !lid && mid && (loansByMember.get(mid)?.length ?? 0) === 0 ? mid : '';
          })
          .filter(Boolean)
      )
    );
    if (missingMemberIds.length > 0) {
      for (let i = 0; i < missingMemberIds.length; i += CHUNK_SIZE) {
        const slice = missingMemberIds.slice(i, i + CHUNK_SIZE);
        const placeholders = slice.map(() => '?').join(', ');
        const mRes = await db
          .prepare(
            `SELECT id, nrp, nama, status, membership_status
             FROM anggota
             WHERE id IN (${placeholders})`
          )
          .bind(...slice)
          .all<{
            id: string;
            nrp: string;
            nama: string;
            status: string | null;
            membership_status: string | null;
          }>();
        for (const m of mRes.results ?? []) {
          const memberErr = assertRepaymentMemberActive({
            memberId: m.id,
            memberName: m.nama,
            legacyStatus: m.status,
            membershipStatus: m.membership_status,
          });
          if (memberErr) {
            return memberErr;
          }
        }
      }
    }

    for (const item of rawItems) {
      const lid = String(item.loan_id ?? item.loanId ?? '').trim();
      const mid = String(item.member_id ?? item.memberId ?? '').trim();
      const typeCode = String(item.loan_type_code ?? item.loanTypeCode ?? '')
        .trim()
        .toUpperCase();

      let loanRow: RepaymentLoanRow | undefined;
      if (lid) {
        loanRow = loansById.get(lid);
      } else if (mid) {
        const candidates = loansByMember.get(mid) ?? [];
        loanRow = typeCode
          ? candidates.find(
              (c) =>
                String(c.loan_type_code ?? c.lt_code ?? '')
                  .trim()
                  .toUpperCase() === typeCode
            )
          : candidates[0];
      }

      if (!loanRow) continue;

      const memberErr = checkLoanMemberActive(loanRow);
      if (memberErr) {
        return memberErr;
      }

      const rawAmt = item.amount ?? item.amount_paid ?? item.amountPaid;
      const explicitAmount =
        rawAmt !== undefined && rawAmt !== null && rawAmt !== ''
          ? Math.max(0, toIntRupiah(rawAmt, 0))
          : null;
      const explicitTermsCount = parseOptionalPositiveInt(item.count ?? item.terms);
      const rawItemDate =
        item.effective_date ?? item.effectiveDate ?? item.payment_date ?? item.paymentDate;
      const itemDate = isValidYmd(rawItemDate) ? rawItemDate.trim() : explicitEffectiveDate;
      const satkerKey =
        normalizeSatker(item.satker) ?? normalizeSatker(loanRow.member_satker) ?? topLevelSatker ?? 'ALL';

      plannedQueue.push({
        loanRow,
        explicitAmount,
        explicitTermsCount,
        satkerKey,
        itemDate,
        itemNotes: typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim() : null,
        itemRef: typeof item.ref === 'string' && item.ref.trim() ? item.ref.trim() : null,
      });
    }
  } else {
    let candidateLoans: RepaymentLoanRow[] = [];
    if (rawLoanIds && rawLoanIds.length > 0) {
      const ids = rawLoanIds.map((id) => String(id || '').trim()).filter(Boolean);
      const map = await fetchLoansByIdsChunked(db, ids);
      for (const id of ids) {
        const row = map.get(id);
        if (row) {
          const memberErr = checkLoanMemberActive(row);
          if (memberErr) {
            return memberErr;
          }
          candidateLoans.push(row);
        }
      }
    } else {
      const satkerWhere = topLevelSatker
        ? "AND UPPER(TRIM(COALESCE(a.satker, ''))) = ?"
        : '';
      const binds: unknown[] = topLevelSatker ? [topLevelSatker] : [];
      const res = await db.prepare(
        `${LOAN_WITH_MEMBER_SELECT}
         WHERE LOWER(l.status) IN ${RUNNING_STATUSES_SQL}
         ${satkerWhere}
         ORDER BY a.nrp ASC, l.created_at ASC`
      )
        .bind(...binds)
        .all<RepaymentLoanRow>();
      candidateLoans = res.results ?? [];
    }

    for (const row of candidateLoans) {
      const legacySt = String(row.member_status_legacy || 'aktif')
        .trim()
        .toLowerCase();
      const memSt = String(row.member_membership_status || 'ACTIVE')
        .trim()
        .toUpperCase();
      if ((legacySt === 'aktif' || legacySt === 'active') && memSt === 'ACTIVE') {
        plannedQueue.push({
          loanRow: row,
          explicitAmount: null,
          explicitTermsCount: null,
          satkerKey: normalizeSatker(row.member_satker) ?? topLevelSatker ?? 'ALL',
          itemDate: explicitEffectiveDate,
          itemNotes: null,
          itemRef: null,
        });
      }
    }
  }

  interface PlannedTermPayment {
    loanId: string;
    satkerKey: string;
    cashYear: number;
    cashMonth: number;
    accountingPeriod: string;
    paymentDate: string;
    duePeriod: string;
    notes: string;
    customRef: string | null;
  }

  const workingStates = new Map<string, LoanEngineState>();
  const loanMetaById = new Map<string, RepaymentLoanRow>();
  const plannedStepsByLoan = new Map<string, PlannedTermPayment[]>();

  // Pass 1: Simulasikan termin yang akan dibayar per akad untuk menentukan jumlah bucket kas konsolidasi
  for (const planItem of plannedQueue) {
    const loanRow = planItem.loanRow;
    loanMetaById.set(loanRow.id, loanRow);

    const currentState = workingStates.get(loanRow.id) ?? hydrateLoanEngineState(loanRow);
    if (currentState.status !== 'ACTIVE' || currentState.remaining_principal <= 0) {
      continue;
    }

    const virtualSchedule = generateVirtualLoanSchedule(currentState);
    const unpaidRows = virtualSchedule.filter((r) => r.status === 'UNPAID');
    if (unpaidRows.length === 0) continue;

    const termsToPay: Array<(typeof unpaidRows)[number]> = [];
    if (planItem.explicitAmount !== null) {
      let rem = planItem.explicitAmount;
      for (const u of unpaidRows) {
        if (rem < u.target_amount) break;
        termsToPay.push(u);
        rem -= u.target_amount;
      }
    } else if (planItem.explicitTermsCount !== null) {
      for (const u of unpaidRows.slice(0, planItem.explicitTermsCount)) {
        termsToPay.push(u);
      }
    } else if (rawItems && !hasExplicitCutoff && body.check_all !== true) {
      termsToPay.push(unpaidRows[0]!);
    } else {
      for (const u of unpaidRows) {
        const isDue = restrictToTargetYear
          ? u.due_period >= startPeriod && u.due_period <= cutoffPeriod
          : u.due_period <= cutoffPeriod;
        if (isDue) {
          termsToPay.push(u);
        }
      }
    }

    if (termsToPay.length === 0) continue;

    const loanSteps = plannedStepsByLoan.get(loanRow.id) ?? [];
    for (const term of termsToPay) {
      let cashYear = cutoffYear;
      let cashMonth = cutoffMonth;
      let accountingPeriod = cutoffPeriod;
      let paymentDate = cutoffDateStr;

      if (planItem.itemDate) {
        const ym = extractYearMonth(planItem.itemDate);
        if (ym) {
          cashYear = ym.year;
          cashMonth = ym.month;
          accountingPeriod = `${String(ym.year).padStart(4, '0')}-${String(ym.month).padStart(2, '0')}`;
          paymentDate = planItem.itemDate;
        }
      } else if (!rawItems || body.action === 'matrix_bulk_settle') {
        const termYear = Number(term.due_period.slice(0, 4));
        const termMonth = Number(term.due_period.slice(5, 7));
        if (Number.isInteger(termYear) && Number.isInteger(termMonth)) {
          cashYear = termYear;
          cashMonth = termMonth;
          accountingPeriod = term.due_period;
          paymentDate = getEffectivePeriodDateIso(termYear, termMonth);
        }
      }

      const noteText =
        planItem.itemNotes ??
        customNotes ??
        (recordCashFlow
          ? `Angsuran Batch FIFO s/d ${cutoffMonth}/${cutoffYear}`
          : `Angsuran Batch FIFO s/d ${cutoffMonth}/${cutoffYear} (Mode Histori / Audit)`);

      loanSteps.push({
        loanId: loanRow.id,
        satkerKey: planItem.satkerKey,
        cashYear,
        cashMonth,
        accountingPeriod,
        paymentDate,
        duePeriod: term.due_period,
        notes: noteText,
        customRef: planItem.itemRef,
      });
    }

    if (loanSteps.length > 0) {
      plannedStepsByLoan.set(loanRow.id, loanSteps);
      workingStates.set(loanRow.id, currentState);
    }
  }

  const distinctPeriods = new Set<string>();
  const distinctSatkers = new Set<string>();
  const distinctBuckets = new Set<string>();

  for (const steps of plannedStepsByLoan.values()) {
    for (const st of steps) {
      distinctPeriods.add(st.accountingPeriod);
      distinctSatkers.add(st.satkerKey);
      distinctBuckets.add(`${st.accountingPeriod}::${st.satkerKey}`);
    }
  }

  const cashFlowAgg = new Map<
    string,
    {
      cfRef: string;
      year: number;
      month: number;
      satkerKey: string;
      amount: number;
      termCount: number;
      loanIds: Set<string>;
    }
  >();

  const loanUpdateStmts: D1PreparedStatement[] = [];
  const batchMetricTodayWib = getTodayWib();
  const batchMetricPeriodWib = batchMetricTodayWib.slice(0, 7);
  const batchMetricYearWib = Number(batchMetricTodayWib.slice(0, 4));
  const batchAccLoanDelta = {
    activeLoansCountDelta: 0,
    activeLoansBalanceDelta: 0,
    paidOffLoansYearCountDelta: 0,
    installmentPaidDelta: 0,
    installmentUnpaidDelta: 0,
  };
  let totalInstallmentsPaid = 0;
  let totalAmountCollected = 0;
  let successCount = 0;
  let minTxDate: string | null = null;

  // Pass 2: Aplikasikan `applyFifoLoanPayment` murni di memori per akad
  for (const [loanId, steps] of plannedStepsByLoan.entries()) {
    const loanRow = loanMetaById.get(loanId)!;
    const prevState = workingStates.get(loanId)!;
    let nextState = prevState;

    for (const step of steps) {
      const cfRef = step.customRef && !hasUnsafeLoanPrefix(step.customRef)
        ? step.customRef
        : resolveBatchCashFlowRef({
            explicitBatchRef,
            year: step.cashYear,
            month: step.cashMonth,
            satkerKey: step.satkerKey,
            distinctBucketCount: distinctBuckets.size,
            distinctPeriodCount: distinctPeriods.size,
            distinctSatkerCount: distinctSatkers.size,
          });

      const applied = applyFifoLoanPayment(nextState, {
        ref: cfRef,
        paymentDate: step.paymentDate,
        accountingPeriod: step.accountingPeriod,
        method: paymentMethod,
        notes: step.notes,
      });

      nextState = applied.nextState;
      totalInstallmentsPaid += 1;
      totalAmountCollected += applied.paidAmount;
      minTxDate = pickEarliestDate(minTxDate, step.paymentDate);

      const aggKey = `${cfRef}::${step.cashYear}-${String(step.cashMonth).padStart(2, '0')}::${step.satkerKey}`;
      const existingAgg = cashFlowAgg.get(aggKey) ?? {
        cfRef,
        year: step.cashYear,
        month: step.cashMonth,
        satkerKey: step.satkerKey,
        amount: 0,
        termCount: 0,
        loanIds: new Set<string>(),
      };
      existingAgg.amount += applied.paidAmount;
      existingAgg.termCount += 1;
      existingAgg.loanIds.add(loanId);
      cashFlowAgg.set(aggKey, existingAgg);
    }

    loanUpdateStmts.push(
      buildUpdateLoanEngineStmt(db, loanId, loanRow.updated_at ?? null, nextState, {
        newUpdatedAt: nowIso,
      })
    );

    const itemLoanDelta = computeLoanMetricDelta(
      toLoanMetricSnapshot(loanRow),
      toLoanMetricSnapshot(loanRow, nextState, nowIso),
      {
        todayWib: batchMetricTodayWib,
        currentPeriodWib: batchMetricPeriodWib,
        currentYearWib: batchMetricYearWib,
        nowIso,
      }
    );
    accumulateLoanDelta(batchAccLoanDelta, itemLoanDelta);

    successCount += 1;
  }

  const statements: D1PreparedStatement[] = [...loanUpdateStmts];
  const consolidatedCashFlowRefs: string[] = [];

  if (loanUpdateStmts.length > 0) {
    if (recordCashFlow) {
      for (const agg of cashFlowAgg.values()) {
        if (agg.amount <= 0) continue;
        const desc = buildConsolidatedRepaymentCashFlowDescription({
          year: agg.year,
          month: agg.month,
          satkerKey: agg.satkerKey,
          termCount: agg.termCount,
          loanCount: agg.loanIds.size,
          batchRef: agg.cfRef,
          amount: agg.amount,
        });
        const prepared = await prepareUpsertLoanConsolidatedCashFlowStmt(db, {
          referenceId: agg.cfRef,
          direction: 'in',
          amount: agg.amount,
          category: 'loan_repayment',
          description: desc,
          year: agg.year,
          month: agg.month,
          createdBy: userId,
          nowIso,
          mergeDescription: (_prevDesc, nextAmt) =>
            buildConsolidatedRepaymentCashFlowDescription({
              year: agg.year,
              month: agg.month,
              satkerKey: agg.satkerKey,
              termCount: agg.termCount,
              loanCount: agg.loanIds.size,
              batchRef: agg.cfRef,
              amount: nextAmt,
            }),
        });
        if (prepared.stmt) {
          statements.push(prepared.stmt);
          consolidatedCashFlowRefs.push(agg.cfRef);
        }
      }
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
      db,
      minTxDate ?? cutoffDateStr,
      nowIso
    );
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }

    statements.push(buildBumpActiveLoansSyncStmt(db));
    if (hasNonZeroLoanDelta(batchAccLoanDelta)) {
      statements.push(
        buildLoanMetricDeltaUpdate(db, {
          ...batchAccLoanDelta,
          periodWib: batchMetricPeriodWib,
          yearWib: batchMetricYearWib,
          nowIso,
        })
      );
    }

    await executeChunkedBatch(db, statements, 40);
  }

  return jsonResponse(
    {
      success: true,
      action:
        String(body.action || '').trim().toLowerCase() === 'matrix_bulk_settle'
          ? 'matrix_bulk_settle'
          : 'batch_fifo',
      totalLoans: plannedQueue.length,
      totalSuccess: successCount,
      totalFailed: 0,
      successCount,
      failCount: 0,
      totalInstallmentsPaid,
      totalAmountCollected,
      cutoffDate: cutoffDateStr,
      auditMode,
      cashFlowRefs: consolidatedCashFlowRefs,
      errors: [],
      errorMessages: [],
    },
    200
  );
}

async function handleCancelPembayaran(
  db: D1Database,
  body: Record<string, unknown>,
  nowIso: string
): Promise<Response> {
  const auditMode = isAuditModeBody(body);
  const recordCashFlow = !auditMode;

  const topLevelRef = String(
    body.ref ?? body.receipt_number ?? body.receiptNumber ?? body.batch_ref ?? body.batchRef ?? ''
  ).trim();
  const topLevelPeriod = parseOptionalPeriodFromParams(
    body.period ?? body.target_period,
    body.period_year ?? body.for_year ?? body.year,
    body.period_month ?? body.for_month ?? body.month
  );
  const topLevelScheduleId = String(body.schedule_id ?? body.scheduleId ?? '').trim();
  const topLevelLoanId = String(body.loan_id ?? body.loanId ?? '').trim();
  const topLevelTerm = parseOptionalPositiveInt(
    body.term_number ?? body.termNumber ?? body.period_number ?? body.periodNumber
  );

  const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : null;
  const rawScheduleIds = Array.isArray(body.schedule_ids)
    ? body.schedule_ids
    : Array.isArray(body.scheduleIds)
      ? body.scheduleIds
      : null;
  const rawLoanIds = Array.isArray(body.loan_ids)
    ? body.loan_ids
    : Array.isArray(body.loanIds)
      ? body.loanIds
      : null;

  const rawTargets: CancelTargetItem[] = [];

  if (rawItems && rawItems.length > 0) {
    for (const item of rawItems) {
      const scheduleId = String(item.schedule_id ?? item.scheduleId ?? '').trim() || null;
      const loanId = String(item.loan_id ?? item.loanId ?? topLevelLoanId ?? '').trim() || null;
      const termNumber = parseOptionalPositiveInt(
        item.term_number ?? item.termNumber ?? item.period_number ?? item.periodNumber
      );
      const ref =
        String(
          item.ref ?? item.receipt_number ?? item.batch_ref ?? item.batchRef ?? topLevelRef ?? ''
        ).trim() || null;
      const period =
        parseOptionalPeriodFromParams(
          item.period ?? item.target_period,
          item.period_year ?? item.year,
          item.period_month ?? item.month
        ) ?? topLevelPeriod;

      rawTargets.push({ loanId, scheduleId, termNumber, ref, period });
    }
  } else if (rawScheduleIds && rawScheduleIds.length > 0) {
    for (const sid of rawScheduleIds) {
      const cleanSid = String(sid || '').trim();
      if (cleanSid) {
        rawTargets.push({
          loanId: topLevelLoanId || null,
          scheduleId: cleanSid,
          termNumber: null,
          ref: topLevelRef || null,
          period: topLevelPeriod,
        });
      }
    }
  } else if (rawLoanIds && rawLoanIds.length > 0) {
    for (const lid of rawLoanIds) {
      const cleanLid = String(lid || '').trim();
      if (cleanLid) {
        rawTargets.push({
          loanId: cleanLid,
          scheduleId: null,
          termNumber: topLevelTerm,
          ref: topLevelRef || null,
          period: topLevelPeriod,
        });
      }
    }
  } else if (topLevelScheduleId || topLevelLoanId) {
    rawTargets.push({
      loanId: topLevelLoanId || null,
      scheduleId: topLevelScheduleId || null,
      termNumber: topLevelTerm,
      ref: topLevelRef || null,
      period: topLevelPeriod,
    });
  }

  // Batch lookup by batch_ref when no explicit targets supplied
  let preloadedLoansById = new Map<string, RepaymentLoanRow>();
  if (rawTargets.length === 0 && topLevelRef) {
    const escaped = topLevelRef.replace(/[%_\\]/g, '\\$&');
    const matchedRes = await db.prepare(
      `${LOAN_WITH_MEMBER_SELECT} WHERE l.payment_history_json LIKE ? ESCAPE '\\'`
    )
      .bind(`%${escaped}%`)
      .all<RepaymentLoanRow>();

    for (const row of matchedRes.results ?? []) {
      const state = hydrateLoanEngineState(row);
      const hasMatch = state.payment_history.some(
        (e) => e.ref === topLevelRef && (!topLevelPeriod || e.period === topLevelPeriod)
      );
      if (hasMatch) {
        preloadedLoansById.set(row.id, row);
        rawTargets.push({
          loanId: row.id,
          scheduleId: null,
          termNumber: null,
          ref: topLevelRef,
          period: topLevelPeriod,
        });
      }
    }

    if (rawTargets.length === 0) {
      return jsonResponse(
        { error: `Entri pembayaran untuk cancel pembayaran '${topLevelRef}' tidak ditemukan.` },
        404
      );
    }
  }

  if (rawTargets.length === 0) {
    return jsonResponse(
      { error: 'schedule_id, loan_id, items, atau batch_ref wajib diisi untuk cancel pembayaran.' },
      400
    );
  }

  // Resolve virtual schedule IDs and collect legacy UUID schedule IDs for read-only fallback
  const legacyScheduleIdsToLookup: string[] = [];
  for (const t of rawTargets) {
    if (t.scheduleId) {
      const parsedVirt = parseVirtualLoanScheduleId(t.scheduleId);
      if (parsedVirt) {
        t.loanId = t.loanId || parsedVirt.loanId;
        t.termNumber = t.termNumber ?? parsedVirt.termNumber;
      } else {
        legacyScheduleIdsToLookup.push(t.scheduleId);
      }
    }
  }

  const legacySchedMap = await fetchLegacySchedulesByIdsReadOnly(
    db,
    legacyScheduleIdsToLookup
  );

  for (const t of rawTargets) {
    if (t.scheduleId && !parseVirtualLoanScheduleId(t.scheduleId)) {
      const legacySched = legacySchedMap.get(t.scheduleId);
      if (!legacySched) {
        if (!t.loanId) {
          return jsonResponse({ error: 'Jadwal angsuran tidak ditemukan.' }, 404);
        }
      } else {
        t.loanId = t.loanId || legacySched.loan_id;
        t.termNumber = t.termNumber ?? Number(legacySched.period_number || 1);
      }
    }
  }

  const targetLoanIds = Array.from(
    new Set(rawTargets.map((t) => t.loanId).filter((id): id is string => Boolean(id)))
  );
  if (targetLoanIds.length === 0) {
    return jsonResponse({ error: 'loan_id pinjaman untuk cancel pembayaran tidak ditemukan.' }, 400);
  }

  const missingLoanIds = targetLoanIds.filter((id) => !preloadedLoansById.has(id));
  if (missingLoanIds.length > 0) {
    const fetched = await fetchLoansByIdsChunked(db, missingLoanIds);
    for (const [k, v] of fetched.entries()) {
      preloadedLoansById.set(k, v);
    }
  }

  for (const t of rawTargets) {
    if (!t.loanId || !preloadedLoansById.has(t.loanId)) {
      return jsonResponse({ error: 'Data pinjaman induk tidak ditemukan.' }, 404);
    }
  }

  // Hydrate initial states and process cancellations per loan in memory
  const initialStatesByLoanId = new Map<string, LoanEngineState>();
  const workingStatesByLoanId = new Map<string, LoanEngineState>();
  const cancelledEntriesAll: Array<{
    loanRow: RepaymentLoanRow;
    entry: LoanPaymentHistoryEntry;
    fallbackScheduleId: string | null;
  }> = [];

  for (const target of rawTargets) {
    const loanId = target.loanId!;
    const loanRow = preloadedLoansById.get(loanId)!;

    let initialState = initialStatesByLoanId.get(loanId);
    if (!initialState) {
      initialState = hydrateLoanEngineState(loanRow);
      initialStatesByLoanId.set(loanId, initialState);
      workingStatesByLoanId.set(loanId, initialState);
    }

    let currentState = workingStatesByLoanId.get(loanId)!;

    // Fallback read-only reconstruction ONLY if unbackfilled legacy loan has empty payment_history
    if (
      currentState.payment_history.length === 0 &&
      target.scheduleId &&
      !parseVirtualLoanScheduleId(target.scheduleId)
    ) {
      const legacyAllRes = await db.prepare(
        `SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status
         FROM loan_schedules
         WHERE loan_id = ? AND COALESCE(paid_amount, 0) > 0
         ORDER BY period_number ASC`
      )
        .bind(loanId)
        .all<LegacyScheduleLookupRow>();
      const legacyPaidRows = legacyAllRes.results ?? [];
      if (legacyPaidRows.length > 0) {
        const reconstructedHistory: LoanPaymentHistoryEntry[] = legacyPaidRows.map((ls) => {
          const ym = extractYearMonth(ls.due_date);
          const period = ym
            ? `${String(ym.year).padStart(4, '0')}-${String(ym.month).padStart(2, '0')}`
            : currentState.first_due_period;
          const date = ym ? getEffectivePeriodDateIso(ym.year, ym.month) : currentState.approval_date;
          return {
            ref: ls.id,
            date,
            period,
            kind: 'REGULAR',
            from_term: Number(ls.period_number || 1),
            to_term: Number(ls.period_number || 1),
            amount: toIntRupiah(ls.paid_amount, 0),
          };
        });
        currentState = {
          ...currentState,
          payment_history: reconstructedHistory,
        };
      }
    }

    const cancelledForThisTarget: LoanPaymentHistoryEntry[] = [];

    if (target.termNumber !== null) {
      try {
        const res = cancelLoanPayment(currentState, target.termNumber);
        currentState = res.nextState;
        cancelledForThisTarget.push(res.cancelledEntry);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Entri pembayaran tidak ditemukan.';
        return jsonResponse({ error: msg }, 404);
      }
    } else if (target.ref) {
      const matchingEntries = currentState.payment_history.filter(
        (e) => e.ref === target.ref && (!target.period || e.period === target.period)
      );
      if (matchingEntries.length === 0) {
        return jsonResponse(
          {
            error: `Entri pembayaran dengan referensi '${target.ref}' tidak ditemukan pada pinjaman ${loanRow.loan_number || loanRow.id}.`,
          },
          404
        );
      }

      for (const mEntry of matchingEntries) {
        const res = cancelLoanPayment(
          currentState,
          target.period ? mEntry.from_term : target.ref
        );
        currentState = res.nextState;
        cancelledForThisTarget.push(res.cancelledEntry);
      }
    } else if (target.period) {
      const matchingByPeriod = currentState.payment_history.filter(
        (e) => e.period === target.period
      );
      if (matchingByPeriod.length > 0) {
        for (const mEntry of matchingByPeriod) {
          const res = cancelLoanPayment(currentState, mEntry.from_term);
          currentState = res.nextState;
          cancelledForThisTarget.push(res.cancelledEntry);
        }
      } else {
        const virtualSched = generateVirtualLoanSchedule(currentState);
        const matchedCell = virtualSched.find(
          (row) => row.due_period === target.period && row.status === 'PAID'
        );
        if (!matchedCell) {
          return jsonResponse(
            {
              error: `Entri pembayaran periode ${target.period} tidak ditemukan pada pinjaman ${loanRow.loan_number || loanRow.id}.`,
            },
            404
          );
        }
        const res = cancelLoanPayment(currentState, matchedCell.term_number);
        currentState = res.nextState;
        cancelledForThisTarget.push(res.cancelledEntry);
      }
    } else {
      return jsonResponse(
        {
          error:
            'schedule_id, ref, period, atau term_number wajib diisi untuk cancel pembayaran pinjaman.',
        },
        400
      );
    }

    workingStatesByLoanId.set(loanId, currentState);
    for (const cEntry of cancelledForThisTarget) {
      cancelledEntriesAll.push({
        loanRow,
        entry: cEntry,
        fallbackScheduleId: target.scheduleId,
      });
    }
  }

  // CRITICAL 409 CONFLICT GUARD (uq_loans_active_member_type):
  // Jika mengembalikan akad 'paid' -> 'active' bentrok dengan akad aktif sejenis lain
  // atau ada pinjaman pengganti Top-Up (refinanced_loan_id = loan.id) yang masih aktif.
  const reopeningPairs = new Set<string>();
  for (const [loanId, nextState] of workingStatesByLoanId.entries()) {
    const initialState = initialStatesByLoanId.get(loanId)!;
    const loanRow = preloadedLoansById.get(loanId)!;

    if (initialState.status === 'PAID' && nextState.status === 'ACTIVE') {
      const pairKey = `${loanRow.member_id}::${nextState.loan_type_code}`;
      if (reopeningPairs.has(pairKey)) {
        return jsonResponse(
          {
            error: `Cancel pembayaran ditolak (409 Conflict): tidak dapat mengaktifkan lebih dari satu pinjaman aktif jenis ${nextState.loan_type_code} untuk anggota yang sama.`,
          },
          409
        );
      }
      reopeningPairs.add(pairKey);

      const conflict = await checkActiveSameTypeLoan(
        db,
        loanRow.member_id,
        nextState.loan_type_code,
        loanRow.id
      );
      if (conflict) {
        const conflictLabel = conflict.loan_number || conflict.id;
        return jsonResponse(
          {
            error: `Cancel pembayaran ditolak: mengembalikan pinjaman ${loanRow.loan_number || loanRow.id} dari lunas ke aktif bentrok dengan pinjaman aktif jenis ${nextState.loan_type_code} yang sudah berjalan (${conflictLabel}).`,
            code: 'ACTIVE_LOAN_TYPE_CONFLICT',
            conflictLoanId: conflict.id,
            conflictLoanNumber: conflict.loan_number ?? null,
          },
          409
        );
      }

      const activeReplacement = await db.prepare(
        `SELECT id, loan_number
         FROM loans
         WHERE refinanced_loan_id = ?
           AND id != ?
           AND LOWER(status) IN ${RUNNING_STATUSES_SQL}
         LIMIT 1`
      )
        .bind(loanRow.id, loanRow.id)
        .first<{ id: string; loan_number: string | null }>();
      if (activeReplacement) {
        const repLabel = activeReplacement.loan_number || activeReplacement.id;
        return jsonResponse(
          {
            error: `Cancel pembayaran ditolak: pinjaman ${loanRow.loan_number || loanRow.id} sudah dilunasi oleh pinjaman pengganti aktif (${repLabel}). Batalkan/hapus pinjaman pengganti terlebih dahulu.`,
            code: 'ACTIVE_REPLACEMENT_LOAN_CONFLICT',
            conflictLoanId: activeReplacement.id,
            conflictLoanNumber: activeReplacement.loan_number ?? null,
          },
          409
        );
      }
    }
  }

  let totalCancelledDelta = 0;
  let earliestCancelledDate: string | null = null;
  const statements: D1PreparedStatement[] = [];
  const reversedByCfRef = new Map<
    string,
    { amount: number; fallbackLoanId: string | null; fallbackScheduleId: string | null }
  >();
  const summaryItems: Array<Record<string, unknown>> = [];

  const cancelMetricTodayWib = getTodayWib();
  const cancelMetricPeriodWib = cancelMetricTodayWib.slice(0, 7);
  const cancelMetricYearWib = Number(cancelMetricTodayWib.slice(0, 4));
  const cancelAccLoanDelta = {
    activeLoansCountDelta: 0,
    activeLoansBalanceDelta: 0,
    paidOffLoansYearCountDelta: 0,
    installmentPaidDelta: 0,
    installmentUnpaidDelta: 0,
  };

  for (const [loanId, nextState] of workingStatesByLoanId.entries()) {
    const initialState = initialStatesByLoanId.get(loanId)!;
    const loanRow = preloadedLoansById.get(loanId)!;
    const cancelledDelta = Math.max(0, initialState.paid_principal - nextState.paid_principal);

    if (cancelledDelta <= 0 && cancelledEntriesAll.length === 0) {
      return jsonResponse(
        { error: 'Tidak ada nominal pembayaran yang dapat dibatalkan.' },
        400
      );
    }

    totalCancelledDelta += cancelledDelta;

    statements.push(
      buildUpdateLoanEngineStmt(db, loanRow.id, loanRow.updated_at ?? null, nextState, {
        newUpdatedAt: nowIso,
        clearSettlementOnReopen: initialState.status === 'PAID' && nextState.status === 'ACTIVE',
      })
    );

    const itemCancelDelta = computeLoanMetricDelta(
      toLoanMetricSnapshot(loanRow),
      toLoanMetricSnapshot(loanRow, nextState, nowIso),
      {
        todayWib: cancelMetricTodayWib,
        currentPeriodWib: cancelMetricPeriodWib,
        currentYearWib: cancelMetricYearWib,
        nowIso,
      }
    );
    accumulateLoanDelta(cancelAccLoanDelta, itemCancelDelta);

    summaryItems.push({
      loanId: loanRow.id,
      loanNumber: loanRow.loan_number,
      cancelledDelta,
      remainingPrincipal: nextState.remaining_principal,
      sisaPinjaman: nextState.remaining_principal,
      loanStatus: nextState.status === 'PAID' ? 'paid' : 'active',
    });
  }

  for (const item of cancelledEntriesAll) {
    earliestCancelledDate = pickEarliestDate(earliestCancelledDate, item.entry.date);
    if (recordCashFlow && item.entry.amount > 0) {
      const cfRef = item.entry.ref || item.loanRow.id;
      const prev = reversedByCfRef.get(cfRef) ?? {
        amount: 0,
        fallbackLoanId: item.entry.kind === 'KOMPENSASI_TOPUP' ? item.loanRow.id : null,
        fallbackScheduleId: item.fallbackScheduleId,
      };
      prev.amount += item.entry.amount;
      reversedByCfRef.set(cfRef, prev);
    }
  }

  if (recordCashFlow) {
    for (const [cfRef, info] of reversedByCfRef.entries()) {
      if (info.amount <= 0) continue;
      const prepared = await prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt(db, {
        referenceId: cfRef,
        direction: 'in',
        reverseAmount: info.amount,
      });
      if (prepared.stmt) {
        statements.push(prepared.stmt);
      } else if (info.fallbackLoanId && info.fallbackLoanId !== cfRef) {
        const fbLoan = await prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt(db, {
          referenceId: info.fallbackLoanId,
          direction: 'in',
          reverseAmount: info.amount,
        });
        if (fbLoan.stmt) statements.push(fbLoan.stmt);
      } else if (info.fallbackScheduleId && info.fallbackScheduleId !== cfRef) {
        const fbSched = await prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt(db, {
          referenceId: info.fallbackScheduleId,
          direction: 'in',
          reverseAmount: info.amount,
        });
        if (fbSched.stmt) statements.push(fbSched.stmt);
      }
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
    db,
    earliestCancelledDate ?? getTodayJakartaIso(),
    nowIso
  );
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }
  statements.push(buildBumpActiveLoansSyncStmt(db));
  if (hasNonZeroLoanDelta(cancelAccLoanDelta)) {
    statements.push(
      buildLoanMetricDeltaUpdate(db, {
        ...cancelAccLoanDelta,
        periodWib: cancelMetricPeriodWib,
        yearWib: cancelMetricYearWib,
        nowIso,
      })
    );
  }

  try {
    await executeChunkedBatch(db, statements, 40);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('uq_loans_active_member_type') || msg.includes('unique constraint')) {
      return jsonResponse(
        {
          error:
            'Cancel pembayaran ditolak: mengembalikan akad menjadi aktif bentrok dengan pinjaman aktif jenis yang sama.',
          code: 'ACTIVE_LOAN_TYPE_CONFLICT',
        },
        409
      );
    }
    throw err;
  }

  const singleSummary = summaryItems.length === 1 ? summaryItems[0]! : null;

  return jsonResponse(
    {
      success: true,
      action: 'cancel_pembayaran',
      cancelledCount: cancelledEntriesAll.length,
      reversedAmount: totalCancelledDelta,
      totalCancelledAmount: totalCancelledDelta,
      auditMode,
      ...(singleSummary
        ? {
            scheduleId: topLevelScheduleId || null,
            loanId: singleSummary.loanId,
            sisaPinjaman: singleSummary.sisaPinjaman,
            remainingPrincipal: singleSummary.remainingPrincipal,
            loanStatus: singleSummary.loanStatus,
          }
        : {}),
      items: summaryItems,
    },
    200
  );
}

/**
 * POST /api/loans/repayments
 * Cutover Mesin 1:
 * - 'pay'                         : angsuran 1 termin / multi-bulan FIFO / target virtual schedule + Mode Audit
 * - 'pelunasan'                   : pelunasan penuh sisa termin dalam 1 entri rentang
 * - 'bulk_settle'                 : pelunasan beberapa termin pada 1 pinjaman secara FIFO + 1 kas konsolidasi
 * - 'batch_fifo' / 'matrix_bulk_settle' : angsuran massal FIFO (~1.000 anggota) + 1 kas konsolidasi per batch/Satker
 * - 'cancel_pembayaran' ('cancel_payment') : pembatalan pembayaran (~20 anggota) dengan guard konflik 409
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = String(body.action || 'pay').trim().toLowerCase();
  const nowIso = new Date().toISOString();

  // 1. Cancel Pembayaran (juga menerima alias 'cancel_payment' untuk kompatibilitas pemanggil lama)
  if (action === 'cancel_pembayaran' || action === 'cancel_payment') {
    return handleCancelPembayaran(env.DB, body, nowIso);
  }

  // 2. Batch FIFO / Matrix Bulk Settle (~1.000 anggota)
  const isBatchMode =
    action === 'batch_fifo' ||
    action === 'matrix_bulk_settle' ||
    String(body.mode || '').trim().toLowerCase() === 'batch' ||
    body.check_all === true ||
    (action === 'pay' &&
      (Array.isArray(body.items) ||
        Array.isArray(body.loan_ids) ||
        Array.isArray(body.loanIds)));

  if (isBatchMode) {
    return handleBatchFifoRepayment(env.DB, data.user.id, body, nowIso);
  }

  // 3. Bulk Settle beberapa termin pada 1 pinjaman
  if (action === 'bulk_settle') {
    const loanId = String(body.loan_id ?? body.loanId ?? '').trim();
    const rawScheduleIds = Array.isArray(body.schedule_ids)
      ? body.schedule_ids
      : Array.isArray(body.installmentIds)
        ? body.installmentIds
        : [];
    const selectedIds = Array.from(
      new Set(rawScheduleIds.map((id) => String(id || '').trim()).filter(Boolean))
    );

    if (!loanId) {
      return jsonResponse({ error: 'loan_id wajib diisi.' }, 400);
    }
    if (selectedIds.length === 0) {
      return jsonResponse(
        { error: 'Pilih minimal satu termin angsuran (schedule_ids) yang akan dilunasi.' },
        400
      );
    }

    const loanRow = await fetchSingleLoanWithMember(env.DB, loanId);
    if (!loanRow) {
      return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
    }
    const memberErr = checkLoanMemberActive(loanRow);
    if (memberErr) {
      return memberErr;
    }

    const legacyIds: string[] = [];
    const selectedTerms = new Set<number>();
    for (const sid of selectedIds) {
      const parsedVirt = parseVirtualLoanScheduleId(sid);
      if (parsedVirt) {
        if (parsedVirt.loanId !== loanId) {
          return jsonResponse({ error: 'schedule_id tidak cocok dengan loan_id.' }, 400);
        }
        selectedTerms.add(parsedVirt.termNumber);
      } else {
        legacyIds.push(sid);
      }
    }

    if (legacyIds.length > 0) {
      const legacyMap = await fetchLegacySchedulesByIdsReadOnly(env.DB, legacyIds);
      for (const lid of legacyIds) {
        const legacySched = legacyMap.get(lid);
        if (legacySched && legacySched.loan_id === loanId) {
          selectedTerms.add(Number(legacySched.period_number || 1));
        }
      }
    }

    const prevState = hydrateLoanEngineState(loanRow);
    const virtualSchedule = generateVirtualLoanSchedule(prevState);
    const unpaidSelectedCount = virtualSchedule.filter(
      (s) => s.status === 'UNPAID' && selectedTerms.has(s.term_number)
    ).length;

    if (unpaidSelectedCount === 0) {
      return jsonResponse(
        { error: 'Tidak ada termin belum lunas yang dapat dilunasi dari pilihan tersebut.' },
        400
      );
    }

    const auditMode = isAuditModeBody(body);
    const recordCashFlow = !auditMode;
    const paymentMethod =
      String(body.payment_method ?? body.paymentMethod ?? 'Potong Gaji').trim() || 'Potong Gaji';
    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : recordCashFlow
          ? 'Pelunasan Audit Termin Lampau'
          : 'Pelunasan Histori / Audit';

    const explicitDateRaw =
      body.effective_date ?? body.effectiveDate ?? body.transaction_date ?? body.payment_date;
    if (
      explicitDateRaw !== undefined &&
      explicitDateRaw !== null &&
      explicitDateRaw !== '' &&
      !isValidYmd(explicitDateRaw)
    ) {
      return jsonResponse(
        { error: 'Format effective_date / transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
        400
      );
    }
    const explicitEffectiveDate = isValidYmd(explicitDateRaw) ? explicitDateRaw.trim() : null;
    const customBatchRef = String(
      body.batch_ref ?? body.batchRef ?? body.receipt_number ?? body.receiptNumber ?? ''
    ).trim();

    const baseBatchRef =
      customBatchRef && !hasUnsafeLoanPrefix(customBatchRef)
        ? customBatchRef
        : makeSafePaymentRef('PINJ-SETTLE-', explicitEffectiveDate || getTodayJakartaIso());

    let workingState = prevState;
    const plannedTerms: Array<{
      termNumber: number;
      duePeriod: string;
      year: number;
      month: number;
      txDate: string;
    }> = [];

    const allUnpaid = virtualSchedule.filter((s) => s.status === 'UNPAID');
    for (const u of allUnpaid.slice(0, unpaidSelectedCount)) {
      const dueYear = Number(u.due_period.slice(0, 4));
      const dueMonth = Number(u.due_period.slice(5, 7));
      const txDate =
        explicitEffectiveDate ||
        (Number.isInteger(dueYear) && Number.isInteger(dueMonth)
          ? getEffectivePeriodDateIso(dueYear, dueMonth)
          : getTodayJakartaIso());
      const txYm = extractYearMonth(txDate) ?? { year: dueYear, month: dueMonth };
      plannedTerms.push({
        termNumber: u.term_number,
        duePeriod: u.due_period,
        year: txYm.year,
        month: txYm.month,
        txDate,
      });
    }

    const distinctPeriods = new Set(
      plannedTerms.map((t) => `${String(t.year).padStart(4, '0')}-${String(t.month).padStart(2, '0')}`)
    );

    const cfAgg = new Map<string, { year: number; month: number; amount: number; count: number }>();
    const details: Array<Record<string, unknown>> = [];
    let totalAmount = 0;
    let settledCount = 0;
    let minEffectiveDate: string | null = null;

    for (const pt of plannedTerms) {
      const ymKey = `${String(pt.year).padStart(4, '0')}-${String(pt.month).padStart(2, '0')}`;
      const cfRef = distinctPeriods.size > 1 ? `${baseBatchRef}-${ymKey}` : baseBatchRef;

      const applied = applyFifoLoanPayment(workingState, {
        ref: cfRef,
        paymentDate: pt.txDate,
        accountingPeriod: ymKey,
        method: paymentMethod,
        notes,
      });
      workingState = applied.nextState;

      const repayEffDate = resolveRepaymentEffectiveYmd({
        payment_method: paymentMethod,
        period_year: pt.year,
        period_month: pt.month,
        transaction_date: pt.txDate,
      });
      minEffectiveDate = pickEarliestDate(minEffectiveDate, pt.txDate, repayEffDate);

      const curAgg = cfAgg.get(cfRef) ?? { year: pt.year, month: pt.month, amount: 0, count: 0 };
      curAgg.amount += applied.paidAmount;
      curAgg.count += 1;
      cfAgg.set(cfRef, curAgg);

      details.push({
        scheduleId: `virt:${loanId}:${applied.paidTerm}`,
        periodNumber: applied.paidTerm,
        dueDate: getEffectivePeriodDateIso(Number(applied.duePeriod.slice(0, 4)), Number(applied.duePeriod.slice(5, 7))),
        periodYear: pt.year,
        periodMonth: pt.month,
        effectiveDate: pt.txDate,
        settledAmount: applied.paidAmount,
        repaymentId: `virt-rep:${loanId}:${applied.paidTerm}`,
        receiptNumber: cfRef,
      });

      settledCount += 1;
      totalAmount += applied.paidAmount;
    }

    const statements: D1PreparedStatement[] = [
      buildUpdateLoanEngineStmt(env.DB, loanId, loanRow.updated_at ?? null, workingState, {
        newUpdatedAt: nowIso,
      }),
    ];

    if (recordCashFlow) {
      for (const [cfRef, agg] of cfAgg.entries()) {
        if (agg.amount <= 0) continue;
        const desc = buildSingleRepaymentCashFlowDescription(
          loanRow,
          `(${agg.count} termin)`,
          paymentMethod
        );
        const prepared = await prepareUpsertLoanConsolidatedCashFlowStmt(env.DB, {
          referenceId: cfRef,
          direction: 'in',
          amount: agg.amount,
          category: 'loan_repayment',
          description: desc,
          year: agg.year,
          month: agg.month,
          createdBy: data.user.id,
          nowIso,
        });
        if (prepared.stmt) statements.push(prepared.stmt);
      }
    }

    const isLoanFullyPaid = workingState.status === 'PAID';

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minEffectiveDate, nowIso);
    if (dirtyStmt) statements.push(dirtyStmt);
    statements.push(buildBumpActiveLoansSyncStmt(env.DB));

    const multiPeriodDelta = computeLoanMetricDelta(
      toLoanMetricSnapshot(loanRow),
      toLoanMetricSnapshot(loanRow, workingState, nowIso),
      { nowIso }
    );
    if (hasNonZeroLoanDelta(multiPeriodDelta)) {
      statements.push(buildLoanMetricDeltaUpdate(env.DB, multiPeriodDelta));
    }

    await executeChunkedBatch(env.DB, statements, 40);

    const updatedLoan = buildUpdatedLoanPatchRow(loanRow, workingState, nowIso);
    const syncVersion = await fetchActiveLoansSyncVersion(env.DB);

    return jsonResponse(
      {
        success: true,
        settledCount,
        totalAmount,
        isLoanFullyPaid,
        sisaPinjaman: workingState.remaining_principal,
        remainingPrincipal: workingState.remaining_principal,
        auditMode,
        details,
        updated_loan: updatedLoan,
        ...(syncVersion !== undefined ? { sync_version: syncVersion } : {}),
      },
      200
    );
  }

  // 4. Pelunasan Penuh (action: 'pelunasan' / kind: 'PELUNASAN_PENUH' / 'KOMPENSASI_TOPUP' / 'KOMPENSASI_KLIRING')
  const requestedKindRaw = String(body.kind || '').trim().toUpperCase();
  const isFullClearance =
    action === 'pelunasan' ||
    requestedKindRaw === 'PELUNASAN_PENUH' ||
    requestedKindRaw === 'KOMPENSASI_TOPUP' ||
    requestedKindRaw === 'KOMPENSASI_KLIRING';

  if (action !== 'pay' && !isFullClearance) {
    return jsonResponse(
      {
        error: `Action '${action}' tidak dikenali. Gunakan pay, pelunasan, bulk_settle, batch_fifo, matrix_bulk_settle, atau cancel_pembayaran.`,
      },
      400
    );
  }

  const explicitDateRaw =
    body.effective_date ?? body.effectiveDate ?? body.transaction_date ?? body.payment_date;
  if (
    explicitDateRaw !== undefined &&
    explicitDateRaw !== null &&
    explicitDateRaw !== '' &&
    !isValidYmd(explicitDateRaw)
  ) {
    return jsonResponse(
      { error: 'Format effective_date / transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
      400
    );
  }
  const explicitEffectiveDate = isValidYmd(explicitDateRaw) ? explicitDateRaw.trim() : null;
  const auditMode = isAuditModeBody(body);
  const recordCashFlow = !auditMode;
  const paymentMethod =
    String(body.payment_method ?? body.paymentMethod ?? 'tunai').trim() || 'tunai';
  const customReceipt = String(
    body.receipt_number ?? body.receiptNumber ?? body.receiptNo ?? body.ref ?? ''
  ).trim();
  const customNotes =
    typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim()
      : typeof body.note === 'string' && body.note.trim()
        ? body.note.trim()
        : null;
  const explicitAccountingPeriod = parseOptionalPeriodFromParams(
    body.accounting_period ?? body.accountingPeriod ?? body.period_hint ?? body.periodHint,
    body.period_year ?? body.year,
    body.period_month ?? body.month
  );

  let loanId = String(body.loan_id ?? body.loanId ?? '').trim();
  const scheduleId = String(body.schedule_id ?? body.scheduleId ?? '').trim() || null;
  let targetTermNumber = parseOptionalPositiveInt(
    body.term_number ?? body.termNumber ?? body.period_number ?? body.periodNumber
  );
  let targetScheduleDueDate: string | null = null;

  if (scheduleId) {
    const parsedVirt = parseVirtualLoanScheduleId(scheduleId);
    if (parsedVirt) {
      if (loanId && loanId !== parsedVirt.loanId) {
        return jsonResponse(
          { error: 'schedule_id tidak cocok dengan loan_id yang dikirim.' },
          400
        );
      }
      loanId = parsedVirt.loanId;
      targetTermNumber = targetTermNumber ?? parsedVirt.termNumber;
    } else {
      const legacySched = await env.DB.prepare(
        'SELECT id, loan_id, period_number, due_date FROM loan_schedules WHERE id = ? LIMIT 1'
      )
        .bind(scheduleId)
        .first<LegacyScheduleLookupRow>();
      if (!legacySched) {
        return jsonResponse({ error: 'Jadwal angsuran tidak ditemukan.' }, 404);
      }
      if (loanId && loanId !== legacySched.loan_id) {
        return jsonResponse(
          { error: 'schedule_id tidak cocok dengan loan_id yang dikirim.' },
          400
        );
      }
      loanId = legacySched.loan_id;
      targetTermNumber = targetTermNumber ?? Number(legacySched.period_number || 1);
      targetScheduleDueDate = legacySched.due_date ?? null;
    }
  }

  if (!loanId) {
    return jsonResponse({ error: 'loan_id wajib diisi untuk pembayaran angsuran.' }, 400);
  }

  const loanRow = await fetchSingleLoanWithMember(env.DB, loanId);
  if (!loanRow) {
    return jsonResponse({ error: 'Data pinjaman tidak ditemukan.' }, 404);
  }
  const memberErr = checkLoanMemberActive(loanRow);
  if (memberErr) {
    return memberErr;
  }

  const prevState = hydrateLoanEngineState(loanRow);
  if (prevState.status !== 'ACTIVE' || prevState.remaining_principal <= 0) {
    return jsonResponse(
      { error: 'Seluruh termin angsuran untuk pinjaman ini sudah lunas.' },
      400
    );
  }

  // 4A. Jalur Pelunasan Penuh (1 entri rentang via applyTopUpOrClearanceSettlement)
  if (isFullClearance) {
    const settlementDate = explicitEffectiveDate || getTodayJakartaIso();
    const accountingPeriod = explicitAccountingPeriod || settlementDate.slice(0, 7);
    const settlementRef = makeSafePaymentRef('PINJ-LUNAS-', settlementDate, customReceipt);
    const settlementKind: 'KOMPENSASI_TOPUP' | 'KOMPENSASI_KLIRING' =
      requestedKindRaw === 'KOMPENSASI_TOPUP'
        ? 'KOMPENSASI_TOPUP'
        : requestedKindRaw === 'KOMPENSASI_KLIRING'
          ? 'KOMPENSASI_KLIRING'
          : ('REGULAR' as unknown as 'KOMPENSASI_TOPUP');
    const closedReason =
      typeof body.closed_reason === 'string' && body.closed_reason.trim()
        ? body.closed_reason.trim()
        : requestedKindRaw === 'KOMPENSASI_TOPUP'
          ? 'TOPUP_SETTLED'
          : requestedKindRaw === 'KOMPENSASI_KLIRING'
            ? 'KLIRING_RESIGN'
            : 'PELUNASAN_PENUH';

    const settled = applyTopUpOrClearanceSettlement(prevState, {
      ref: settlementRef,
      settlementDate,
      accountingPeriod,
      kind: settlementKind,
      closedReason,
      method: paymentMethod,
      notes: customNotes || 'Pelunasan Penuh Pinjaman',
    });

    const settledAmount = toIntRupiah(settled.settledEntry.amount, 0);
    const statements: D1PreparedStatement[] = [
      buildUpdateLoanEngineStmt(env.DB, loanId, loanRow.updated_at ?? null, settled.nextState, {
        newUpdatedAt: nowIso,
        settledDate: settlementDate,
      }),
    ];

    if (recordCashFlow && settledAmount > 0) {
      const cfDesc = buildSingleRepaymentCashFlowDescription(
        loanRow,
        `Pelunasan Penuh (Termin ${settled.settledEntry.from_term}..${settled.settledEntry.to_term})`,
        paymentMethod
      );
      const cfYm = extractYearMonth(settlementDate);
      const preparedCf = await prepareUpsertLoanConsolidatedCashFlowStmt(env.DB, {
        referenceId: settlementRef,
        direction: 'in',
        amount: settledAmount,
        category: 'loan_repayment',
        description: cfDesc,
        year: cfYm?.year ?? null,
        month: cfYm?.month ?? null,
        transactionDate: settlementDate,
        createdBy: data.user.id,
        nowIso,
      });
      if (preparedCf.stmt) statements.push(preparedCf.stmt);
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, settlementDate, nowIso);
    if (dirtyStmt) statements.push(dirtyStmt);
    statements.push(buildBumpActiveLoansSyncStmt(env.DB));

    const clearanceDelta = computeLoanMetricDelta(
      toLoanMetricSnapshot(loanRow),
      toLoanMetricSnapshot(loanRow, settled.nextState, nowIso),
      { nowIso }
    );
    if (hasNonZeroLoanDelta(clearanceDelta)) {
      statements.push(buildLoanMetricDeltaUpdate(env.DB, clearanceDelta));
    }

    await executeChunkedBatch(env.DB, statements, 40);

    const updatedLoan = buildUpdatedLoanPatchRow(loanRow, settled.nextState, nowIso);
    const syncVersion = await fetchActiveLoansSyncVersion(env.DB);

    return jsonResponse(
      {
        success: true,
        action: 'pelunasan',
        totalPaid: settledAmount,
        excess_amount: 0,
        sisaPinjaman: settled.nextState.remaining_principal,
        remainingPrincipal: settled.nextState.remaining_principal,
        isAllPaid: true,
        receiptNumber: settlementRef,
        auditMode,
        updated_loan: updatedLoan,
        ...(syncVersion !== undefined ? { sync_version: syncVersion } : {}),
        repayments: [
          makeVirtualRepaymentResponseItem({
            loanId,
            termNumber: settled.settledEntry.from_term,
            amountPaid: settledAmount,
            txDate: settlementDate,
            receiptRef: settlementRef,
            kind: settled.settledEntry.kind,
          }),
        ],
      },
      200
    );
  }

  // 4B. Jalur Pembayaran Satuan / Target Schedule / Multi-Bulan FIFO
  const virtualSchedule = generateVirtualLoanSchedule(prevState);
  const unpaidRows = virtualSchedule.filter((r) => r.status === 'UNPAID');
  if (unpaidRows.length === 0) {
    return jsonResponse(
      { error: 'Seluruh termin angsuran untuk pinjaman ini sudah lunas.' },
      400
    );
  }

  if (targetTermNumber !== null) {
    const targetedRow = virtualSchedule.find((r) => r.term_number === targetTermNumber);
    if (!targetedRow) {
      return jsonResponse({ error: 'Jadwal angsuran tidak ditemukan.' }, 404);
    }
    if (targetedRow.status === 'PAID') {
      return jsonResponse({ error: 'Termin angsuran tersebut sudah lunas.' }, 400);
    }
  }

  const hasExplicitAmount =
    body.amount_paid !== undefined ||
    body.amountPaid !== undefined ||
    body.amount !== undefined;
  const requestedAmount = hasExplicitAmount
    ? toIntRupiah(body.amount_paid ?? body.amountPaid ?? body.amount, 0)
    : unpaidRows[0]!.target_amount;

  if (requestedAmount <= 0) {
    return jsonResponse({ error: 'Nominal pembayaran harus lebih besar dari Rp 0.' }, 400);
  }

  const oldestUnpaid = unpaidRows[0]!;
  if (requestedAmount < oldestUnpaid.target_amount) {
    if (!recordCashFlow) {
      return jsonResponse(
        {
          success: true,
          totalPaid: 0,
          excess_amount: requestedAmount,
          sisaPinjaman: prevState.remaining_principal,
          remainingPrincipal: prevState.remaining_principal,
          isAllPaid: false,
          auditMode,
          repayments: [],
        },
        200
      );
    }
    return jsonResponse(
      {
        error: `Nominal pembayaran (Rp ${formatRupiahPlain(requestedAmount)}) lebih kecil dari angsuran 1 termin utuh (Rp ${formatRupiahPlain(oldestUnpaid.target_amount)}). Mesin 1 mewajibkan pembayaran utuh per termin.`,
      },
      400
    );
  }

  const baseAnchorDate =
    explicitEffectiveDate ||
    (targetScheduleDueDate && extractYearMonth(targetScheduleDueDate)
      ? getEffectivePeriodDateIso(
          extractYearMonth(targetScheduleDueDate)!.year,
          extractYearMonth(targetScheduleDueDate)!.month
        )
      : (() => {
          const ym = extractYearMonth(`${oldestUnpaid.due_period}-01`);
          return ym ? getEffectivePeriodDateIso(ym.year, ym.month) : getTodayJakartaIso();
        })());

  const paymentRef = makeSafePaymentRef('KW', baseAnchorDate, customReceipt);
  const notesText =
    customNotes ||
    (scheduleId
      ? 'Pelunasan parsial jadwal periode terkait'
      : 'Pembayaran angsuran pinjaman (FIFO)');

  let workingState = prevState;
  let remainingPayment = requestedAmount;
  let totalPaidNow = 0;
  let minTxDate: string | null = null;
  const createdRepayments: Array<Record<string, unknown>> = [];

  for (const unpaid of unpaidRows) {
    if (remainingPayment < unpaid.target_amount) break;
    if (scheduleId && !hasExplicitAmount && createdRepayments.length >= 1) break;

    const dueYm = extractYearMonth(`${unpaid.due_period}-01`);
    const txDate =
      explicitEffectiveDate ||
      (targetScheduleDueDate &&
      createdRepayments.length === 0 &&
      extractYearMonth(targetScheduleDueDate)
        ? getEffectivePeriodDateIso(
            extractYearMonth(targetScheduleDueDate)!.year,
            extractYearMonth(targetScheduleDueDate)!.month
          )
        : dueYm
          ? getEffectivePeriodDateIso(dueYm.year, dueYm.month)
          : getTodayJakartaIso());

    const accountingPeriod = explicitAccountingPeriod || txDate.slice(0, 7);

    const applied = applyFifoLoanPayment(workingState, {
      ref: paymentRef,
      paymentDate: txDate,
      accountingPeriod,
      method: paymentMethod,
      notes: notesText,
    });

    workingState = applied.nextState;
    remainingPayment -= applied.paidAmount;
    totalPaidNow += applied.paidAmount;

    const txYm = extractYearMonth(txDate);
    const repayEffDate = resolveRepaymentEffectiveYmd({
      payment_method: paymentMethod,
      period_year: txYm?.year ?? null,
      period_month: txYm?.month ?? null,
      transaction_date: txDate,
    });
    minTxDate = pickEarliestDate(minTxDate, txDate, repayEffDate);

    createdRepayments.push(
      makeVirtualRepaymentResponseItem({
        loanId,
        termNumber: applied.paidTerm,
        amountPaid: applied.paidAmount,
        txDate,
        receiptRef: paymentRef,
        kind: 'REGULAR',
      })
    );
  }

  const statements: D1PreparedStatement[] = [
    buildUpdateLoanEngineStmt(env.DB, loanId, loanRow.updated_at ?? null, workingState, {
      newUpdatedAt: nowIso,
    }),
  ];

  if (recordCashFlow && totalPaidNow > 0) {
    const cashTxDate = minTxDate ?? baseAnchorDate;
    const cashYm = extractYearMonth(cashTxDate);
    const termLabel =
      createdRepayments.length === 1
        ? `Bln ke-${createdRepayments[0]!.period_number}`
        : `(${createdRepayments.length} termin)`;
    const cfDesc = buildSingleRepaymentCashFlowDescription(
      loanRow,
      termLabel,
      paymentMethod
    );
    const preparedCf = await prepareUpsertLoanConsolidatedCashFlowStmt(env.DB, {
      referenceId: paymentRef,
      direction: 'in',
      amount: totalPaidNow,
      category: 'loan_repayment',
      description: cfDesc,
      year: cashYm?.year ?? null,
      month: cashYm?.month ?? null,
      transactionDate: cashTxDate,
      createdBy: data.user.id,
      nowIso,
    });
    if (preparedCf.stmt) statements.push(preparedCf.stmt);
  }

  const isAllPaid = workingState.status === 'PAID';

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso);
  if (dirtyStmt) statements.push(dirtyStmt);
  statements.push(buildBumpActiveLoansSyncStmt(env.DB));

  const singleRepayDelta = computeLoanMetricDelta(
    toLoanMetricSnapshot(loanRow),
    toLoanMetricSnapshot(loanRow, workingState, nowIso),
    { nowIso }
  );
  if (hasNonZeroLoanDelta(singleRepayDelta)) {
    statements.push(buildLoanMetricDeltaUpdate(env.DB, singleRepayDelta));
  }

  await executeChunkedBatch(env.DB, statements, 40);

  const updatedLoan = buildUpdatedLoanPatchRow(loanRow, workingState, nowIso);
  const syncVersion = await fetchActiveLoansSyncVersion(env.DB);

  return jsonResponse(
    {
      success: true,
      newStatus: 'paid',
      newPaidTotal: totalPaidNow,
      totalPaid: totalPaidNow,
      excess_amount: remainingPayment,
      sisaPinjaman: workingState.remaining_principal,
      remainingPrincipal: workingState.remaining_principal,
      isAllPaid,
      repaymentId: createdRepayments[0]?.id ?? null,
      receiptNumber: paymentRef,
      auditMode,
      repayments: createdRepayments,
      updated_loan: updatedLoan,
      ...(syncVersion !== undefined ? { sync_version: syncVersion } : {}),
    },
    200
  );
};

/**
 * DELETE /api/loans/repayments
 * Mendukung pembatalan pembayaran (cancel pembayaran) via query params atau JSON body
 * untuk jadwal virtual (`virt:${loanId}:${term}`) maupun `batch_ref` / `ref`.
 */
export const onRequestDelete: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  let body: Record<string, unknown> = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    }
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const mergedBody: Record<string, unknown> = {
    ...body,
    action: 'cancel_pembayaran',
    schedule_id: body.schedule_id ?? body.scheduleId ?? url.searchParams.get('schedule_id') ?? undefined,
    loan_id: body.loan_id ?? body.loanId ?? url.searchParams.get('loan_id') ?? undefined,
    ref: body.ref ?? url.searchParams.get('ref') ?? undefined,
    batch_ref: body.batch_ref ?? body.batchRef ?? url.searchParams.get('batch_ref') ?? undefined,
    period: body.period ?? url.searchParams.get('period') ?? undefined,
    period_year: body.period_year ?? url.searchParams.get('period_year') ?? undefined,
    period_month: body.period_month ?? url.searchParams.get('period_month') ?? undefined,
    term_number: body.term_number ?? url.searchParams.get('term_number') ?? undefined,
  };

  if (url.searchParams.get('record_cash_flow') === 'false' || url.searchParams.get('audit') === 'true') {
    mergedBody.record_cash_flow = false;
  }

  return handleCancelPembayaran(env.DB, mergedBody, new Date().toISOString());
};
