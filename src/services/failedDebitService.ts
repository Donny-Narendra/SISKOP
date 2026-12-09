import { apiFetch } from '../lib/apiClient';
import {
  extractYearMonthFromDate,
  getEffectivePeriodDateIso,
} from '../utils/depositCashFlowFormat';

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
  total_principal: number;
  total_paid: number;
  remaining_balance: number;
  status: FailedDebitStatus;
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
  txDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  description: string;
  recordCashOut?: boolean;
  userId?: string;
}

export interface RecordOrTopupFailedDebitResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  mode: 'created' | 'topup' | 'note_adjustment';
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
}

export interface FailedDebitPaymentPeriodAllocation {
  periodYear: number;
  periodMonth: number;
  amount: number;
}

export interface RecordFailedDebitPaymentPayload {
  failedDebitId: string;
  amount: number;
  paymentDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  periodAllocations?: FailedDebitPaymentPeriodAllocation[];
  paymentMethod: string;
  notes?: string;
  recordCashIn?: boolean;
  userId?: string;
}

export interface RecordFailedDebitPaymentResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  transactions?: FailedDebitTransaction[];
  receiptNumber: string;
  isPaidOff: boolean;
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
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
    const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    return prioA - prioB;
  });
}

function normalizeFailedDebitRow(raw: any): FailedDebitRecord {
  const rawTxs = Array.isArray(raw.transactions) ? raw.transactions : [];
  const sortedTxs = sortTransactionsChronologically(rawTxs.map(normalizeTransactionRow));
  const fallbackEffDate = String(
    raw.transaction_date ||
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

  return {
    id: String(raw.id),
    member_id: String(raw.member_id),
    total_principal: Math.round(Number(raw.total_principal) || 0),
    total_paid: Math.round(Number(raw.total_paid) || 0),
    remaining_balance: Math.round(Number(raw.remaining_balance) || 0),
    status: (raw.status === 'paid_off' ? 'paid_off' : 'active') as FailedDebitStatus,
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

export async function getAllFailedDebits(
  statusFilter: 'active' | 'paid_off' | 'all' = 'all'
): Promise<FailedDebitRecord[]> {
  const res = await apiFetch<{ records?: FailedDebitRecord[] }>(
    '/api/failed-debits?status=' + encodeURIComponent(statusFilter),
    { method: 'GET' }
  );
  return (res?.records ?? []).map(normalizeFailedDebitRow);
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

  const res = await apiFetch<RecordOrTopupFailedDebitResult>('/api/failed-debits', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  return {
    record: normalizeFailedDebitRow(res.record),
    transaction: normalizeTransactionRow(res.transaction),
    mode: res.mode,
    cashFlowRecorded: Boolean(res.cashFlowRecorded),
    cashFlowWarning: res.cashFlowWarning,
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
  if (!Number.isFinite(rawAmount) || Math.round(rawAmount) <= 0) {
    throw new Error('Nominal pembayaran harus lebih besar dari Rp 0.');
  }
  const cleanAmount = Math.round(rawAmount);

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

  const res = await apiFetch<RecordFailedDebitPaymentResult>('/api/failed-debits/payments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const normalizedTxs = Array.isArray(res.transactions)
    ? res.transactions.map(normalizeTransactionRow)
    : res.transaction
      ? [normalizeTransactionRow(res.transaction)]
      : [];

  return {
    record: normalizeFailedDebitRow(res.record),
    transaction: res.transaction
      ? normalizeTransactionRow(res.transaction)
      : normalizedTxs[normalizedTxs.length - 1],
    transactions: normalizedTxs,
    receiptNumber: String(res.receiptNumber || ''),
    isPaidOff: Boolean(res.isPaidOff),
    cashFlowRecorded: Boolean(res.cashFlowRecorded),
    cashFlowWarning: res.cashFlowWarning,
  };
}

export async function getFailedDebitHistory(
  failedDebitId: string
): Promise<FailedDebitTransaction[]> {
  if (!failedDebitId) return [];

  const res = await apiFetch<{
    history?: FailedDebitTransaction[];
    transactions?: FailedDebitTransaction[];
  }>('/api/failed-debits?failed_debit_id=' + encodeURIComponent(failedDebitId), {
    method: 'GET',
  });

  const rawHistory =
    Array.isArray(res?.history) && res.history.length > 0
      ? res.history
      : res?.transactions ?? [];

  return sortTransactionsChronologically(rawHistory.map(normalizeTransactionRow));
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
  const res = await apiFetch<{
    records?: FailedDebitRecord[];
    transactions?: FailedDebitTransaction[];
  }>('/api/failed-debits?status=' + encodeURIComponent(statusFilter), {
    method: 'GET',
  });

  const records = (res?.records ?? []).map(normalizeFailedDebitRow);
  const memberByRecordId = new Map<string, { nrp: string; nama: string }>();

  for (const rec of records) {
    memberByRecordId.set(rec.id, {
      nrp: rec.anggota?.nrp || '-',
      nama: rec.anggota?.nama || 'Anggota',
    });
  }

  const rawTransactions = Array.isArray(res?.transactions)
    ? res.transactions
    : records.flatMap((rec) => rec.transactions ?? []);

  const normalizedTxs = sortTransactionsChronologically(
    rawTransactions.map(normalizeTransactionRow)
  );

  const transactions: FailedDebitExportTransaction[] = normalizedTxs.map((tx: any) => {
    const memberInfo = memberByRecordId.get(tx.failed_debit_id);
    return {
      ...tx,
      nrp: String(tx.nrp || memberInfo?.nrp || '-'),
      nama: String(tx.nama || memberInfo?.nama || 'Anggota'),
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
    periodYear?: number | null;
    periodMonth?: number | null;
    transactionDate?: string | null;
  },
  onProgress?: (current: number, total: number, label: string) => void
): Promise<FailedDebitImportBatchResult> {
  if (!Array.isArray(validRows) || validRows.length === 0) {
    return { successCount: 0, failedCount: 0, errors: [] };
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

  // Pack rows into sequential chunks <= 250 rows, keeping same-member rows together when possible
  const chunks: FailedDebitImportBatchRow[][] = [];
  if (importMode === 'append' && orderedRows.length > CHUNK_SIZE) {
    const grouped = new Map<string, FailedDebitImportBatchRow[]>();
    for (const row of orderedRows) {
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
    for (let i = 0; i < orderedRows.length; i += CHUNK_SIZE) {
      chunks.push(orderedRows.slice(i, i + CHUNK_SIZE));
    }
  }

  const total = orderedRows.length;
  const first = orderedRows[0];
  onProgress?.(0, total, `${first.nrp} - ${first.nama}`);

  let successCount = 0;
  let failedCount = 0;
  const errors: FailedDebitImportBatchError[] = [];
  let processed = 0;

  for (const chunk of chunks) {
    const result = await apiFetch<FailedDebitImportBatchResult>('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify({
        action: 'batch_import',
        rows: chunk,
        importMode,
        periodYear: options.periodYear,
        periodMonth: options.periodMonth,
        transactionDate: options.transactionDate,
      }),
    });

    successCount += Number(result?.successCount ?? 0);
    failedCount += Number(result?.failedCount ?? 0);
    if (Array.isArray(result?.errors) && result.errors.length > 0) {
      errors.push(...result.errors);
    }

    processed = Math.min(processed + chunk.length, total);
    const lastInChunk = chunk[chunk.length - 1];
    onProgress?.(processed, total, `${lastInChunk.nrp} - ${lastInChunk.nama}`);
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
  return { success: true };
}
