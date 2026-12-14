import { apiFetch } from '../lib/apiClient';
import {
  extractYearMonthFromDate,
  getEffectivePeriodDateIso,
} from '../utils/depositCashFlowFormat';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import {
  cancelFlexibleCreditInstallment,
  FlexibleCreditOverdueError,
  getFlexibleCreditDetail,
  getFlexibleCreditsList,
  getRealtimeMemberFlexibleCredits,
  getSyncedActiveFlexibleCredits,
  normalizeFlexibleCreditRecord,
  parseFlexibleCreditOverdueError,
  type CancelFlexibleCreditInstallmentPayload,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditAdminOverrideAuth,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditOverdueOverride,
  type FlexibleCreditRecord,
  type FlexibleCreditYearlySummaryBucket,
} from './flexibleCreditService';

export {
  FlexibleCreditOverdueError,
  parseFlexibleCreditOverdueError,
  type CancelFlexibleCreditInstallmentPayload,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditAdminOverrideAuth,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditOverdueOverride,
  type FlexibleCreditRecord,
  type FlexibleCreditYearlySummaryBucket,
};

export type FailedDebitStatus = 'active' | 'paid_off';

export type FailedDebitTxType =
  | 'disbursement'
  | 'topup'
  | 'note_adjustment'
  | 'payment';

export interface FailedDebitMember {
  id: string;
  nrp: string;
  nama: string;
  pangkat?: string | null;
  satker?: string | null;
  tanggal_lahir?: string | null;
}

export interface FailedDebitTransaction {
  id: string;
  failed_debit_id: string;
  member_id: string;
  tx_type: FailedDebitTxType;
  amount: number;
  balance_after: number;
  payment_method?: string | null;
  receipt_number?: string | null;
  installment_number?: number;
  due_date?: string;
  overdue_override?: boolean;
  prev_due?: string | null;
  new_due?: string | null;
  approved_by?: string | null;
  reason?: string | null;
  tx_date: string;
  transaction_date?: string;
  period_year?: number | null;
  period_month?: number | null;
  description: string;
  created_by?: string | null;
  created_at: string;
}

export interface FailedDebitRecord {
  id: string;
  member_id: string;
  credit_type?: string;
  total_principal: number;
  total_principal_accumulated?: number;
  total_paid: number;
  remaining_balance: number;
  status: FailedDebitStatus;
  engine_status?: 'ACTIVE' | 'PAID';
  opened_date?: string | null;
  last_addition_date?: string | null;
  due_date?: string | null;
  is_overdue?: boolean;
  addition_count?: number;
  installment_count?: number;
  closed_at?: string | null;
  additions?: FlexibleCreditAdditionEntry[];
  installments?: FlexibleCreditInstallmentEntry[];
  monthly_summary?: Record<string, FlexibleCreditMonthlySummaryBucket>;
  yearly_summary?: Record<string, FlexibleCreditYearlySummaryBucket>;
  notes?: string | null;
  transaction_date?: string;
  period_year?: number | null;
  period_month?: number | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  anggota?: FailedDebitMember | null;
  transactions?: FailedDebitTransaction[];
  latest_transaction?: FailedDebitTransaction | null;
  transaction_count?: number;
}

export interface FailedDebitSummary {
  totalActiveBalance: number;
  activeMemberCount: number;
  totalPaidAmount: number;
  paidOffCount: number;
}

export interface RecordOrTopupFailedDebitPayload {
  memberId: string;
  amount: number;
  dueDate?: string | null;
  due_date?: string | null;
  txDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  description: string;
  ref?: string;
  recordCashOut?: boolean;
  recordCashFlow?: boolean;
  overdueOverride?: FlexibleCreditOverdueOverride | null;
  adminOverrideAuth?: FlexibleCreditAdminOverrideAuth | null;
  userId?: string;
}

export interface RecordOrTopupFailedDebitResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  mode: 'created' | 'topup' | 'note_adjustment';
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
  flexible_credit?: FlexibleCreditRecord;
}

export interface FailedDebitPaymentPeriodAllocation {
  periodYear: number;
  periodMonth: number;
  amount: number;
}

export interface RecordFailedDebitPaymentPayload {
  failedDebitId: string;
  amount: number;
  settleFull?: boolean;
  paymentDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  periodAllocations?: FailedDebitPaymentPeriodAllocation[];
  paymentMethod: string;
  receiptNumber?: string;
  notes?: string;
  recordCashIn?: boolean;
  recordCashFlow?: boolean;
  userId?: string;
}

export interface RecordFailedDebitPaymentResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  transactions?: FailedDebitTransaction[];
  receiptNumber: string;
  installmentNumber?: number;
  isPaidOff: boolean;
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
  flexible_credit?: FlexibleCreditRecord;
}

export interface CancelFailedDebitInstallmentResult {
  record: FailedDebitRecord;
  credit: FlexibleCreditRecord;
  cancelledInstallment: FlexibleCreditInstallmentEntry | null;
  cashFlowAction?: string | null;
  syncVersion?: number;
}

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeYmdDate(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return match[1];
  }
  return getTodayYmd();
}

function normalizeStrictYmd(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

export function resolveFailedDebitEffectivePeriod(params: {
  periodYear?: number | null;
  periodMonth?: number | null;
  fallbackDate?: string | null;
}): {
  periodYear: number;
  periodMonth: number;
  transactionDate: string;
} {
  const py = Number(params.periodYear);
  const pm = Number(params.periodMonth);
  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    return {
      periodYear: py,
      periodMonth: pm,
      transactionDate: getEffectivePeriodDateIso(py, pm),
    };
  }

  const normalizedFallback = normalizeYmdDate(params.fallbackDate);
  const ym = extractYearMonthFromDate(normalizedFallback);
  if (ym) {
    return {
      periodYear: ym.year,
      periodMonth: ym.month,
      transactionDate: normalizedFallback,
    };
  }

  const today = getTodayYmd();
  const todayYm = extractYearMonthFromDate(today)!;
  return {
    periodYear: todayYm.year,
    periodMonth: todayYm.month,
    transactionDate: today,
  };
}

function normalizeMemberRelation(raw: any): FailedDebitMember | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || !row.id) return null;
  return {
    id: String(row.id),
    nrp: String(row.nrp || ''),
    nama: String(row.nama || ''),
    pangkat: row.pangkat ?? null,
    satker: row.satker ?? null,
    tanggal_lahir: row.tanggal_lahir ?? null,
  };
}

function normalizeTransactionRow(raw: any): FailedDebitTransaction {
  const txDate = String(raw.tx_date || raw.transaction_date || getTodayYmd());
  const effDate = String(raw.transaction_date || raw.tx_date || getTodayYmd());
  const ym = extractYearMonthFromDate(effDate);
  const py =
    raw.period_year !== undefined && raw.period_year !== null
      ? Number(raw.period_year)
      : ym?.year ?? null;
  const pm =
    raw.period_month !== undefined && raw.period_month !== null
      ? Number(raw.period_month)
      : ym?.month ?? null;

  return {
    id: String(raw.id),
    failed_debit_id: String(raw.failed_debit_id),
    member_id: String(raw.member_id),
    tx_type: raw.tx_type as FailedDebitTxType,
    amount: Math.round(Number(raw.amount) || 0),
    balance_after: Math.round(Number(raw.balance_after) || 0),
    payment_method: raw.payment_method ?? null,
    receipt_number: raw.receipt_number ?? null,
    ...(raw.installment_number !== undefined && raw.installment_number !== null
      ? { installment_number: Number(raw.installment_number) }
      : {}),
    ...(typeof raw.due_date === 'string' && raw.due_date ? { due_date: raw.due_date } : {}),
    ...(raw.overdue_override !== undefined
      ? { overdue_override: Boolean(raw.overdue_override) }
      : {}),
    ...(raw.prev_due !== undefined ? { prev_due: raw.prev_due } : {}),
    ...(raw.new_due !== undefined ? { new_due: raw.new_due } : {}),
    ...(raw.approved_by !== undefined ? { approved_by: raw.approved_by } : {}),
    ...(raw.reason !== undefined ? { reason: raw.reason } : {}),
    tx_date: txDate,
    transaction_date: effDate,
    period_year: py,
    period_month: pm,
    description: String(raw.description || ''),
    created_by: raw.created_by ?? null,
    created_at: String(raw.created_at || new Date().toISOString()),
  };
}

const TX_TYPE_SORT_PRIORITY: Record<FailedDebitTxType, number> = {
  disbursement: 0,
  topup: 1,
  note_adjustment: 2,
  payment: 3,
};

function sortTransactionsChronologically(
  txs: FailedDebitTransaction[]
): FailedDebitTransaction[] {
  return [...txs].sort((a, b) => {
    const aDate = String(a.transaction_date || a.tx_date || '');
    const bDate = String(b.transaction_date || b.tx_date || '');
    const dateCmp = aDate.localeCompare(bDate);
    if (dateCmp !== 0) return dateCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    if (prioA !== prioB) return prioA - prioB;
    if (a.tx_type === 'payment' && b.tx_type === 'payment') {
      const instA = Number(a.installment_number ?? 0);
      const instB = Number(b.installment_number ?? 0);
      if (instA !== instB) return instA - instB;
    }
    const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });
}

/**
 * Memetakan 1 siklus `DANA_TALANGAN` Mesin 3 (`FlexibleCreditRecord`) menjadi `FailedDebitRecord`
 * lengkap dengan riwayat `transactions` kronologis dan seluruh metadata Mesin 3.
 */
export function mapFlexibleCreditToFailedDebitRecord(
  credit: FlexibleCreditRecord
): FailedDebitRecord {
  const normalized = normalizeFlexibleCreditRecord(credit);
  const transactions: FailedDebitTransaction[] = [];

  interface TimelineItem {
    kind: 'ADD' | 'PAY';
    date: string;
    order: number;
    addIndex?: number;
    add?: FlexibleCreditAdditionEntry;
    inst?: FlexibleCreditInstallmentEntry;
  }

  const timeline: TimelineItem[] = [
    ...(normalized.additions ?? []).map((add, idx) => ({
      kind: 'ADD' as const,
      date: add.date,
      order: idx,
      addIndex: idx,
      add,
    })),
    ...(normalized.installments ?? []).map((inst) => ({
      kind: 'PAY' as const,
      date: inst.date,
      order: inst.installment_number,
      inst,
    })),
  ];

  timeline.sort((a, b) => {
    const dCmp = a.date.localeCompare(b.date);
    if (dCmp !== 0) return dCmp;
    if (a.kind !== b.kind) return a.kind === 'ADD' ? -1 : 1;
    return a.order - b.order;
  });

  let runningBalance = 0;
  for (const item of timeline) {
    if (item.kind === 'ADD' && item.add) {
      const add = item.add;
      const idx = item.addIndex ?? 0;
      const seq = add.seq ?? idx + 1;
      runningBalance = Math.max(0, runningBalance + add.amount);
      const ym = extractYearMonthFromDate(add.date);
      transactions.push({
        id: `fc-add-${normalized.id}-${seq}`,
        failed_debit_id: normalized.id,
        member_id: normalized.member_id,
        tx_type: idx === 0 ? 'disbursement' : 'topup',
        amount: add.amount,
        balance_after: add.new_rem ?? runningBalance,
        payment_method: null,
        receipt_number: add.ref ?? null,
        due_date: add.due_date,
        overdue_override: Boolean(add.overdue_override),
        prev_due: add.prev_due ?? null,
        new_due: add.new_due ?? null,
        approved_by: add.approved_by ?? null,
        reason: add.reason ?? null,
        tx_date: add.date,
        transaction_date: add.date,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        description: add.notes || 'Gagal Debet (Dana Talangan)',
        created_by: null,
        created_at: normalized.created_at ?? add.date,
      });
    } else if (item.kind === 'PAY' && item.inst) {
      const inst = item.inst;
      runningBalance = Math.max(0, runningBalance - inst.amount);
      const ym = extractYearMonthFromDate(inst.date);
      transactions.push({
        id: `fc-inst-${normalized.id}-${inst.installment_number}`,
        failed_debit_id: normalized.id,
        member_id: normalized.member_id,
        tx_type: 'payment',
        amount: inst.amount,
        balance_after: inst.balance_after ?? runningBalance,
        payment_method: inst.method ?? null,
        receipt_number: inst.ref ?? null,
        installment_number: inst.installment_number,
        tx_date: inst.date,
        transaction_date: inst.date,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        description:
          inst.notes ||
          `Angsuran ke-${inst.installment_number} Gagal Debet (Dana Talangan)`,
        created_by: null,
        created_at: normalized.updated_at ?? inst.date,
      });
    }
  }

  const sortedTxs = sortTransactionsChronologically(transactions);
  const openYm = extractYearMonthFromDate(normalized.opened_date);
  const latestAddition = normalized.additions[normalized.additions.length - 1];

  return {
    id: normalized.id,
    member_id: normalized.member_id,
    credit_type: normalized.credit_type,
    total_principal: normalized.total_principal_accumulated,
    total_principal_accumulated: normalized.total_principal_accumulated,
    total_paid: normalized.total_paid,
    remaining_balance: normalized.remaining_balance,
    status: normalized.status === 'PAID' ? 'paid_off' : 'active',
    engine_status: normalized.status,
    opened_date: normalized.opened_date,
    last_addition_date: normalized.last_addition_date,
    due_date: normalized.due_date,
    is_overdue: Boolean(normalized.is_overdue),
    addition_count: normalized.addition_count,
    installment_count: normalized.installment_count,
    closed_at: normalized.closed_at,
    additions: normalized.additions,
    installments: normalized.installments,
    monthly_summary: normalized.monthly_summary,
    yearly_summary: normalized.yearly_summary,
    notes: latestAddition?.notes ?? null,
    transaction_date: normalized.opened_date,
    period_year: openYm?.year ?? null,
    period_month: openYm?.month ?? null,
    created_by: null,
    created_at: String(normalized.created_at || normalized.opened_date),
    updated_at: String(normalized.updated_at || normalized.created_at || normalized.opened_date),
    anggota: normalized.member_id
      ? {
          id: normalized.member_id,
          nrp: String(normalized.member_nrp || ''),
          nama: String(normalized.member_nama || ''),
          pangkat: null,
          satker: normalized.member_satker ?? null,
          tanggal_lahir: normalized.member_tanggal_lahir ?? null,
        }
      : null,
    transactions: sortedTxs,
    latest_transaction: sortedTxs.length > 0 ? sortedTxs[sortedTxs.length - 1] : null,
    transaction_count: sortedTxs.length,
  };
}

function normalizeFailedDebitRow(raw: any): FailedDebitRecord {
  const rawTxs = Array.isArray(raw.transactions) ? raw.transactions : [];
  const sortedTxs = sortTransactionsChronologically(rawTxs.map(normalizeTransactionRow));
  const fallbackEffDate = String(
    raw.transaction_date ||
      raw.opened_date ||
      sortedTxs[0]?.transaction_date ||
      sortedTxs[0]?.tx_date ||
      String(raw.created_at || '').slice(0, 10) ||
      getTodayYmd()
  ).slice(0, 10);
  const ym = extractYearMonthFromDate(fallbackEffDate);
  const py =
    raw.period_year !== undefined && raw.period_year !== null
      ? Number(raw.period_year)
      : ym?.year ?? null;
  const pm =
    raw.period_month !== undefined && raw.period_month !== null
      ? Number(raw.period_month)
      : ym?.month ?? null;

  const hasEngineFields =
    raw.due_date !== undefined ||
    raw.additions !== undefined ||
    raw.installments !== undefined ||
    raw.total_principal_accumulated !== undefined;
  const normalizedEngine = hasEngineFields
    ? normalizeFlexibleCreditRecord({
        ...raw,
        credit_type: raw.credit_type ?? 'DANA_TALANGAN',
        status:
          raw.engine_status ??
          (raw.status === 'paid_off' || raw.status === 'PAID' ? 'PAID' : 'ACTIVE'),
        total_principal_accumulated:
          raw.total_principal_accumulated ?? raw.total_principal,
      })
    : null;

  return {
    id: String(raw.id),
    member_id: String(raw.member_id),
    ...(raw.credit_type ? { credit_type: String(raw.credit_type) } : {}),
    total_principal: Math.round(
      Number(raw.total_principal ?? raw.total_principal_accumulated) || 0
    ),
    ...(normalizedEngine
      ? { total_principal_accumulated: normalizedEngine.total_principal_accumulated }
      : {}),
    total_paid: Math.round(Number(raw.total_paid) || 0),
    remaining_balance: Math.round(Number(raw.remaining_balance) || 0),
    status: (raw.status === 'paid_off' || raw.status === 'PAID'
      ? 'paid_off'
      : 'active') as FailedDebitStatus,
    ...(normalizedEngine ? { engine_status: normalizedEngine.status } : {}),
    ...(normalizedEngine
      ? {
          opened_date: normalizedEngine.opened_date,
          last_addition_date: normalizedEngine.last_addition_date,
          due_date: normalizedEngine.due_date,
          is_overdue: Boolean(raw.is_overdue ?? normalizedEngine.is_overdue),
          addition_count: normalizedEngine.addition_count,
          installment_count: normalizedEngine.installment_count,
          closed_at: normalizedEngine.closed_at,
          additions: normalizedEngine.additions,
          installments: normalizedEngine.installments,
          monthly_summary: normalizedEngine.monthly_summary,
          yearly_summary: normalizedEngine.yearly_summary,
        }
      : {
          ...(raw.due_date !== undefined ? { due_date: raw.due_date } : {}),
          ...(raw.is_overdue !== undefined
            ? { is_overdue: Boolean(raw.is_overdue) }
            : {}),
          ...(raw.addition_count !== undefined
            ? { addition_count: Number(raw.addition_count) }
            : {}),
          ...(raw.installment_count !== undefined
            ? { installment_count: Number(raw.installment_count) }
            : {}),
        }),
    notes: raw.notes ?? null,
    transaction_date: fallbackEffDate,
    period_year: py,
    period_month: pm,
    created_by: raw.created_by ?? null,
    created_at: String(raw.created_at || ''),
    updated_at: String(raw.updated_at || ''),
    anggota: normalizeMemberRelation(raw.anggota),
    transactions: sortedTxs,
    latest_transaction: sortedTxs.length > 0 ? sortedTxs[sortedTxs.length - 1] : null,
    transaction_count: sortedTxs.length,
  };
}

/**
 * Mengambil seluruh daftar Gagal Debet (Dana Talangan) dari Mesin 3 (`DANA_TALANGAN`).
 * - `'active'`: membaca langsung dari cache lokal IndexedDB `'flexible_credits'` (`getSyncedActiveFlexibleCredits`).
 * - `'paid_off'` / `'all'`: memanggil `/api/flexible-credits?credit_type=DANA_TALANGAN&status=...`.
 */
export async function getAllFailedDebits(
  statusFilter: 'active' | 'paid_off' | 'all' = 'all'
): Promise<FailedDebitRecord[]> {
  if (statusFilter === 'active') {
    const activeCredits = await getSyncedActiveFlexibleCredits({
      creditType: 'DANA_TALANGAN',
    });
    return activeCredits.map(mapFlexibleCreditToFailedDebitRecord);
  }

  const engineStatus = statusFilter === 'paid_off' ? 'PAID' : 'ALL';
  const credits = await getFlexibleCreditsList({
    creditType: 'DANA_TALANGAN',
    status: engineStatus,
  });
  return credits.map(mapFlexibleCreditToFailedDebitRecord);
}

/**
 * Mengambil siklus `ACTIVE` Gagal Debet (Dana Talangan) milik 1 anggota secara real-time dari D1.
 */
export async function getRealtimeMemberFailedDebit(
  memberId: string
): Promise<FailedDebitRecord | null> {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) return null;

  const credits = await getRealtimeMemberFlexibleCredits(cleanMemberId, 'DANA_TALANGAN');
  const active = credits.find((c) => c.status === 'ACTIVE') ?? null;
  return active ? mapFlexibleCreditToFailedDebitRecord(active) : null;
}

export function computeFailedDebitSummary(records: FailedDebitRecord[]): FailedDebitSummary {
  let totalActiveBalance = 0;
  let activeMemberCount = 0;
  let totalPaidAmount = 0;
  let paidOffCount = 0;

  for (const rec of records) {
    totalPaidAmount += Math.round(Number(rec.total_paid) || 0);
    if (rec.status === 'active') {
      activeMemberCount += 1;
      totalActiveBalance += Math.round(Number(rec.remaining_balance) || 0);
    } else if (rec.status === 'paid_off') {
      paidOffCount += 1;
    }
  }

  return {
    totalActiveBalance,
    activeMemberCount,
    totalPaidAmount,
    paidOffCount,
  };
}

export async function recordOrTopupFailedDebit(
  payload: RecordOrTopupFailedDebitPayload
): Promise<RecordOrTopupFailedDebitResult> {
  const memberId = String(payload.memberId || '').trim();
  if (!memberId) {
    throw new Error('Anggota wajib dipilih terlebih dahulu.');
  }

  const cleanDesc = String(payload.description || '').trim();
  if (!cleanDesc) {
    throw new Error('Keterangan / catatan gagal debet wajib diisi.');
  }

  const rawAmount = Number(payload.amount);
  if (!Number.isFinite(rawAmount) || rawAmount < 0) {
    throw new Error('Nominal talangan gagal debet tidak boleh negatif.');
  }
  const roundedAmount = Math.round(rawAmount);

  const rawDueDate = payload.dueDate ?? payload.due_date;
  const cleanDueDate = normalizeStrictYmd(rawDueDate);
  if (roundedAmount > 0 && !cleanDueDate) {
    throw new Error(
      'Batas waktu pelunasan (due_date) wajib diisi dengan format YYYY-MM-DD.'
    );
  }
  if (
    roundedAmount === 0 &&
    rawDueDate !== undefined &&
    rawDueDate !== null &&
    String(rawDueDate).trim() !== '' &&
    !cleanDueDate
  ) {
    throw new Error('Format batas waktu pelunasan (due_date) wajib YYYY-MM-DD.');
  }

  const requestBody: Record<string, unknown> = {
    memberId,
    amount: roundedAmount,
    description: cleanDesc,
    ...(payload.txDate ? { txDate: payload.txDate } : {}),
    ...(payload.periodYear !== undefined ? { periodYear: payload.periodYear } : {}),
    ...(payload.periodMonth !== undefined ? { periodMonth: payload.periodMonth } : {}),
    ...(payload.transactionDate ? { transactionDate: payload.transactionDate } : {}),
    ...(payload.ref ? { ref: payload.ref } : {}),
    ...(payload.userId ? { userId: payload.userId } : {}),
    ...(cleanDueDate ? { dueDate: cleanDueDate, due_date: cleanDueDate } : {}),
  };

  const effectiveRecordCashFlow =
    payload.recordCashFlow !== undefined
      ? payload.recordCashFlow
      : payload.recordCashOut;
  if (effectiveRecordCashFlow !== undefined) {
    requestBody.recordCashFlow = effectiveRecordCashFlow;
    requestBody.recordCashOut = effectiveRecordCashFlow;
  }

  if (payload.overdueOverride) {
    requestBody.overdue_override = {
      approved: payload.overdueOverride.approved,
      reason: String(payload.overdueOverride.reason ?? '').trim(),
    };
  }
  if (payload.adminOverrideAuth) {
    requestBody.admin_override_auth = {
      email: String(payload.adminOverrideAuth.email ?? '').trim(),
      password: String(payload.adminOverrideAuth.password ?? ''),
      reason: String(payload.adminOverrideAuth.reason ?? '').trim(),
    };
  }

  let res: RecordOrTopupFailedDebitResult;
  try {
    res = await apiFetch<RecordOrTopupFailedDebitResult>('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify(requestBody),
    });
  } catch (err) {
    const overdueErr = parseFlexibleCreditOverdueError(err);
    if (overdueErr) {
      throw overdueErr;
    }
    throw err;
  }

  await invalidateMasterCache('flexible_credits');

  const normalizedFlexibleCredit = res.flexible_credit
    ? normalizeFlexibleCreditRecord(res.flexible_credit)
    : undefined;

  return {
    record: normalizeFailedDebitRow(res.record),
    transaction: normalizeTransactionRow(res.transaction),
    mode: res.mode,
    cashFlowRecorded: Boolean(res.cashFlowRecorded),
    cashFlowWarning: res.cashFlowWarning,
    ...(normalizedFlexibleCredit ? { flexible_credit: normalizedFlexibleCredit } : {}),
  };
}

export async function recordFailedDebitPayment(
  payload: RecordFailedDebitPaymentPayload
): Promise<RecordFailedDebitPaymentResult> {
  const failedDebitId = String(payload.failedDebitId || '').trim();
  if (!failedDebitId) {
    throw new Error('Rekening Gagal Debet tidak valid.');
  }

  const rawAmount = Number(payload.amount);
  const cleanAmount = Math.round(rawAmount);
  if (!payload.settleFull && (!Number.isFinite(rawAmount) || cleanAmount <= 0)) {
    throw new Error('Nominal pembayaran harus lebih besar dari Rp 0.');
  }

  const rawAllocations = Array.isArray(payload.periodAllocations)
    ? payload.periodAllocations
    : [];

  if (rawAllocations.length > 0) {
    let allocSum = 0;
    for (const alloc of rawAllocations) {
      const allocAmt = Math.round(Number(alloc.amount) || 0);
      if (allocAmt <= 0) {
        throw new Error('Nominal alokasi pembayaran per periode harus lebih besar dari Rp 0.');
      }
      allocSum += allocAmt;
    }
    if (allocSum !== cleanAmount) {
      throw new Error(
        `Total alokasi periode (Rp ${allocSum.toLocaleString('id-ID')}) harus sama dengan nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}).`
      );
    }
  }

  const requestBody: Record<string, unknown> = {
    failedDebitId,
    amount: cleanAmount,
    paymentMethod: payload.paymentMethod,
    ...(payload.settleFull ? { settle_full: true, settleFull: true } : {}),
    ...(payload.paymentDate ? { paymentDate: payload.paymentDate } : {}),
    ...(payload.periodYear !== undefined ? { periodYear: payload.periodYear } : {}),
    ...(payload.periodMonth !== undefined ? { periodMonth: payload.periodMonth } : {}),
    ...(payload.transactionDate ? { transactionDate: payload.transactionDate } : {}),
    ...(rawAllocations.length > 0 ? { periodAllocations: rawAllocations } : {}),
    ...(payload.receiptNumber ? { receiptNumber: payload.receiptNumber } : {}),
    ...(payload.notes ? { notes: payload.notes } : {}),
    ...(payload.userId ? { userId: payload.userId } : {}),
  };

  const effectiveRecordCashFlow =
    payload.recordCashFlow !== undefined
      ? payload.recordCashFlow
      : payload.recordCashIn;
  if (effectiveRecordCashFlow !== undefined) {
    requestBody.recordCashFlow = effectiveRecordCashFlow;
    requestBody.recordCashIn = effectiveRecordCashFlow;
  }

  const res = await apiFetch<RecordFailedDebitPaymentResult>('/api/failed-debits/payments', {
    method: 'POST',
    body: JSON.stringify(requestBody),
  });

  await invalidateMasterCache('flexible_credits');

  const normalizedTxs = Array.isArray(res.transactions)
    ? res.transactions.map(normalizeTransactionRow)
    : res.transaction
      ? [normalizeTransactionRow(res.transaction)]
      : [];

  const normalizedFlexibleCredit = res.flexible_credit
    ? normalizeFlexibleCreditRecord(res.flexible_credit)
    : undefined;

  return {
    record: normalizeFailedDebitRow(res.record),
    transaction: res.transaction
      ? normalizeTransactionRow(res.transaction)
      : normalizedTxs[normalizedTxs.length - 1],
    transactions: normalizedTxs,
    receiptNumber: String(res.receiptNumber || ''),
    ...(res.installmentNumber !== undefined
      ? { installmentNumber: Number(res.installmentNumber) }
      : {}),
    isPaidOff: Boolean(res.isPaidOff),
    cashFlowRecorded: Boolean(res.cashFlowRecorded),
    cashFlowWarning: res.cashFlowWarning,
    ...(normalizedFlexibleCredit ? { flexible_credit: normalizedFlexibleCredit } : {}),
  };
}

/**
 * Membatalkan Angsuran ke-n pada siklus Gagal Debet (Dana Talangan) via Mesin 3
 * dan menginvalidasi cache `'flexible_credits'`.
 */
export async function cancelFailedDebitInstallment(
  creditId: string,
  payload: CancelFlexibleCreditInstallmentPayload
): Promise<CancelFailedDebitInstallmentResult> {
  const res = await cancelFlexibleCreditInstallment(creditId, payload);
  return {
    record: mapFlexibleCreditToFailedDebitRecord(res.credit),
    credit: res.credit,
    cancelledInstallment: res.cancelledInstallment,
    cashFlowAction: res.cashFlowAction,
    syncVersion: res.syncVersion,
  };
}

export async function getFailedDebitHistory(
  failedDebitId: string
): Promise<FailedDebitTransaction[]> {
  if (!failedDebitId) return [];

  const detail = await getFlexibleCreditDetail(failedDebitId);
  return mapFlexibleCreditToFailedDebitRecord(detail).transactions ?? [];
}

export interface FailedDebitExportTransaction extends FailedDebitTransaction {
  nrp: string;
  nama: string;
}

export interface FailedDebitExportDataResult {
  records: FailedDebitRecord[];
  transactions: FailedDebitExportTransaction[];
}

export async function getAllFailedDebitDataForExport(
  statusFilter: 'active' | 'paid_off' | 'all' = 'all'
): Promise<FailedDebitExportDataResult> {
  const records = await getAllFailedDebits(statusFilter);
  const memberByRecordId = new Map<string, { nrp: string; nama: string }>();

  for (const rec of records) {
    memberByRecordId.set(rec.id, {
      nrp: rec.anggota?.nrp || '-',
      nama: rec.anggota?.nama || 'Anggota',
    });
  }

  const normalizedTxs = sortTransactionsChronologically(
    records.flatMap((rec) => rec.transactions ?? []).map(normalizeTransactionRow)
  );

  const transactions: FailedDebitExportTransaction[] = normalizedTxs.map((tx) => {
    const memberInfo = memberByRecordId.get(tx.failed_debit_id);
    return {
      ...tx,
      nrp: String(memberInfo?.nrp || '-'),
      nama: String(memberInfo?.nama || 'Anggota'),
    };
  });

  return {
    records,
    transactions,
  };
}

export type FailedDebitImportMode = 'overwrite' | 'append';

export interface FailedDebitImportBatchRow {
  rowNumber: number;
  memberId: string;
  nrp: string;
  nama: string;
  pangkat?: string;
  totalTalangan: number;
  sudahDibayar: number;
  sisaHutang: number;
  status: FailedDebitStatus;
  catatan: string;
  dueDate?: string | null;
  due_date?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  paymentPeriodYear?: number | null;
  paymentPeriodMonth?: number | null;
  paymentTransactionDate?: string | null;
}

export interface FailedDebitImportBatchError {
  rowNumber: number;
  nrp: string;
  nama: string;
  reason: string;
}

export interface FailedDebitImportBatchResult {
  successCount: number;
  failedCount: number;
  errors: FailedDebitImportBatchError[];
}

export async function importFailedDebitsBatch(
  validRows: FailedDebitImportBatchRow[],
  options: {
    importMode?: FailedDebitImportMode;
    recordCashFlow?: boolean;
    userId?: string;
    dueDate?: string | null;
    due_date?: string | null;
    periodYear?: number | null;
    periodMonth?: number | null;
    transactionDate?: string | null;
    overdueOverride?: FlexibleCreditOverdueOverride | null;
    adminOverrideAuth?: FlexibleCreditAdminOverrideAuth | null;
  },
  onProgress?: (current: number, total: number, label: string) => void
): Promise<FailedDebitImportBatchResult> {
  if (!Array.isArray(validRows) || validRows.length === 0) {
    return { successCount: 0, failedCount: 0, errors: [] };
  }

  const rawDefaultDue = options.dueDate ?? options.due_date;
  const cleanDefaultDueDate = normalizeStrictYmd(rawDefaultDue);
  if (
    rawDefaultDue !== undefined &&
    rawDefaultDue !== null &&
    String(rawDefaultDue).trim() !== '' &&
    !cleanDefaultDueDate
  ) {
    throw new Error(
      'Format batas waktu pelunasan (due_date) batch tidak valid. Gunakan YYYY-MM-DD.'
    );
  }

  const importMode: FailedDebitImportMode = options.importMode ?? 'overwrite';
  const CHUNK_SIZE = 250;

  let orderedRows: FailedDebitImportBatchRow[];
  if (importMode === 'overwrite') {
    // Deduplicate by memberId || nrp (last-row wins) so overwrite never double-writes
    const deduped = new Map<string, FailedDebitImportBatchRow>();
    for (const row of validRows) {
      const key = String(row.memberId || row.nrp || '').trim();
      if (key) {
        deduped.set(key, row);
      }
    }
    orderedRows = Array.from(deduped.values());
  } else {
    orderedRows = validRows;
  }

  if (orderedRows.length === 0) {
    return { successCount: 0, failedCount: 0, errors: [] };
  }

  const normalizedRows: FailedDebitImportBatchRow[] = orderedRows.map((row) => {
    const rowDueDate =
      normalizeStrictYmd(row.dueDate ?? row.due_date) ?? cleanDefaultDueDate;
    if (!rowDueDate) {
      throw new Error(
        `Baris #${row.rowNumber} (${row.nrp || row.nama}): batas waktu pelunasan (due_date) wajib berformat YYYY-MM-DD.`
      );
    }
    return {
      ...row,
      dueDate: rowDueDate,
      due_date: rowDueDate,
    };
  });

  // Pack rows into sequential chunks <= 250 rows, keeping same-member rows together when possible
  const chunks: FailedDebitImportBatchRow[][] = [];
  if (importMode === 'append' && normalizedRows.length > CHUNK_SIZE) {
    const grouped = new Map<string, FailedDebitImportBatchRow[]>();
    for (const row of normalizedRows) {
      const key = String(row.memberId || row.nrp || '').trim() || `row-${row.rowNumber}`;
      const list = grouped.get(key) ?? [];
      list.push(row);
      grouped.set(key, list);
    }
    let currentChunk: FailedDebitImportBatchRow[] = [];
    for (const memberRows of grouped.values()) {
      if (currentChunk.length > 0 && currentChunk.length + memberRows.length > CHUNK_SIZE) {
        chunks.push(currentChunk);
        currentChunk = [];
      }
      currentChunk.push(...memberRows);
    }
    if (currentChunk.length > 0) chunks.push(currentChunk);
  } else {
    for (let i = 0; i < normalizedRows.length; i += CHUNK_SIZE) {
      chunks.push(normalizedRows.slice(i, i + CHUNK_SIZE));
    }
  }

  const total = normalizedRows.length;
  const first = normalizedRows[0];
  onProgress?.(0, total, `${first.nrp} - ${first.nama}`);

  let successCount = 0;
  let failedCount = 0;
  const errors: FailedDebitImportBatchError[] = [];
  let processed = 0;

  for (const chunk of chunks) {
    const chunkBody: Record<string, unknown> = {
      action: 'batch_import',
      rows: chunk,
      importMode,
      periodYear: options.periodYear,
      periodMonth: options.periodMonth,
      transactionDate: options.transactionDate,
      ...(cleanDefaultDueDate
        ? { dueDate: cleanDefaultDueDate, due_date: cleanDefaultDueDate }
        : {}),
      ...(options.recordCashFlow !== undefined
        ? { recordCashFlow: options.recordCashFlow }
        : {}),
      ...(options.overdueOverride
        ? {
            overdue_override: {
              approved: options.overdueOverride.approved,
              reason: String(options.overdueOverride.reason ?? '').trim(),
            },
          }
        : {}),
      ...(options.adminOverrideAuth
        ? {
            admin_override_auth: {
              email: String(options.adminOverrideAuth.email ?? '').trim(),
              password: String(options.adminOverrideAuth.password ?? ''),
              reason: String(options.adminOverrideAuth.reason ?? '').trim(),
            },
          }
        : {}),
    };

    let result: FailedDebitImportBatchResult;
    try {
      result = await apiFetch<FailedDebitImportBatchResult>('/api/failed-debits', {
        method: 'POST',
        body: JSON.stringify(chunkBody),
      });
    } catch (err) {
      const overdueErr = parseFlexibleCreditOverdueError(err);
      if (overdueErr) {
        throw overdueErr;
      }
      throw err;
    }

    successCount += Number(result?.successCount ?? 0);
    failedCount += Number(result?.failedCount ?? 0);
    if (Array.isArray(result?.errors) && result.errors.length > 0) {
      errors.push(...result.errors);
    }

    processed = Math.min(processed + chunk.length, total);
    const lastInChunk = chunk[chunk.length - 1];
    onProgress?.(processed, total, `${lastInChunk.nrp} - ${lastInChunk.nama}`);
  }

  if (successCount > 0) {
    await invalidateMasterCache('flexible_credits');
  }

  return {
    successCount,
    failedCount,
    errors,
  };
}

export async function resetAllFailedDebitsData(): Promise<{ success: true }> {
  await apiFetch<{ success?: boolean }>('/api/failed-debits', {
    method: 'DELETE',
  });
  await invalidateMasterCache('flexible_credits');
  return { success: true };
}
