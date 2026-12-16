import { markDataOrigin } from '../../utils/dataOrigin';

/**
 * Mesin 3 — Pure Calculation Engine untuk Piutang Bergulir (`flexible_credits`).
 *
 * Aturan Bisnis Terkunci:
 * - 1 tabel terpadu untuk BON_TOKO, DANA_TALANGAN (Gagal Debet), BAYAR_SENDIRI, dan SISA_KLIRING.
 * - Khusus 3 jenis pertama: dapat ditambah tanpa melunasi utang sebelumnya (akumulasi remaining_balance),
 *   tidak ditagih bulanan, angsuran nominal bebas dicatat sebagai "Angsuran ke-n" (installment_count),
 *   dan due_date diinput manual setiap kali penambahan.
 * - Jika anggota melewati due_date dan masih memiliki sisa (remaining_balance > 0), penambahan tetap
 *   diizinkan HANYA dengan persetujuan eksplisit Admin (overdue_override, prev_due, new_due,
 *   approved_by, reason direkam di additions_json).
 * - SISA_KLIRING terkunci keras dari penambahan utang baru (hanya boleh diangsur hingga Rp 0).
 * - Saat remaining_balance === 0, status otomatis berubah menjadi PAID; pinjaman baru berikutnya
 *   membuka siklus baru mulai Angsuran ke-1.
 */

export type FlexibleCreditType =
  | 'BON_TOKO'
  | 'DANA_TALANGAN'
  | 'BAYAR_SENDIRI'
  | 'SISA_KLIRING';

export const VALID_FLEXIBLE_CREDIT_TYPES: readonly FlexibleCreditType[] = [
  'BON_TOKO',
  'DANA_TALANGAN',
  'BAYAR_SENDIRI',
  'SISA_KLIRING',
] as const;

const VALID_FLEXIBLE_CREDIT_TYPE_SET: ReadonlySet<string> = new Set(
  VALID_FLEXIBLE_CREDIT_TYPES
);

export interface FlexibleCreditAdditionEntry {
  seq?: number; // Urutan penambahan ke-n dalam siklus (1-based)
  date: string; // YYYY-MM-DD
  period: string; // YYYY-MM
  amount: number; // INTEGER > 0
  due_date: string; // YYYY-MM-DD (input manual)
  prev_rem?: number; // Sisa piutang sebelum penambahan (INTEGER >= 0)
  new_rem?: number; // Sisa piutang sesudah penambahan (INTEGER >= 0)
  ref?: string;
  notes?: string;
  overdue_override?: boolean;
  prev_due?: string;
  new_due?: string;
  approved_by?: string;
  reason?: string;
}

export interface FlexibleCreditInstallmentEntry {
  installment_number: number; // Angsuran ke-n (1-based)
  date: string; // YYYY-MM-DD
  period: string; // YYYY-MM
  amount: number; // INTEGER > 0
  balance_after: number; // INTEGER >= 0
  method?: string;
  ref?: string;
  notes?: string;
}

export interface FlexibleCreditMonthlySummaryBucket {
  added: number;
  paid: number;
  end_bal: number;
}

export interface FlexibleCreditYearlySummaryBucket {
  added: number;
  paid: number;
  end_bal: number;
}

export interface FlexibleCreditEngineState {
  id: string;
  member_id: string;
  credit_type: FlexibleCreditType;
  opened_date: string; // YYYY-MM-DD
  last_addition_date: string; // YYYY-MM-DD
  due_date: string; // YYYY-MM-DD
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  status: 'ACTIVE' | 'PAID';
  closed_at: string | null;
  additions: FlexibleCreditAdditionEntry[];
  installments: FlexibleCreditInstallmentEntry[];
  monthly_summary: Record<string, FlexibleCreditMonthlySummaryBucket>;
  yearly_summary: Record<string, FlexibleCreditYearlySummaryBucket>;
}

export interface CreateFlexibleCreditInput {
  id: string;
  member_id: string;
  credit_type: FlexibleCreditType;
  opened_date: string; // YYYY-MM-DD
  due_date: string; // YYYY-MM-DD
  initial_amount: number; // INTEGER > 0
  ref?: string;
  notes?: string;
}

export interface AddFlexibleCreditInput {
  transactionDate: string; // YYYY-MM-DD
  amount: number; // INTEGER > 0
  dueDate: string; // YYYY-MM-DD (manual)
  ref?: string;
  notes?: string;
  overdueOverride?: {
    approvedBy: string;
    reason: string;
  };
}

export interface ApplyFlexibleCreditInstallmentInput {
  transactionDate: string; // YYYY-MM-DD
  amount: number; // INTEGER > 0, <= remaining_balance
  method?: string;
  ref?: string;
  notes?: string;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} harus berupa bilangan bulat positif.`);
  }
}

function isIsoDateString(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value);
}

function isPeriodKeyString(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function assertIsoDate(value: string, label: string): void {
  if (!isIsoDateString(value)) {
    throw new Error(`${label} harus berformat YYYY-MM-DD: ${value}`);
  }
}

function toIntFlexibleRupiah(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.round(value) : fallback;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/[^\d.-]/g, '');
    if (!cleaned) return fallback;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
}

function parseJsonArraySafe(raw: unknown): unknown[] | null {
  if (raw === null || raw === undefined) return null;
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  return Array.isArray(candidate) ? candidate : null;
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '{}') return {};
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return null;
  }
  return candidate as Record<string, unknown>;
}

/**
 * Memeriksa apakah string merupakan `FlexibleCreditType` yang valid.
 */
export function isValidFlexibleCreditType(value: unknown): value is FlexibleCreditType {
  return (
    typeof value === 'string' &&
    VALID_FLEXIBLE_CREDIT_TYPE_SET.has(value.trim().toUpperCase())
  );
}

/**
 * Menormalkan jenis piutang bergulir Mesin 3 (`BON_TOKO` | `DANA_TALANGAN` | `BAYAR_SENDIRI` | `SISA_KLIRING`).
 * Melempar error jika tidak valid kecuali `fallback` diberikan.
 */
export function normalizeFlexibleCreditType(raw?: string | null): FlexibleCreditType;
export function normalizeFlexibleCreditType(
  raw: string | null | undefined,
  fallback: FlexibleCreditType
): FlexibleCreditType;
export function normalizeFlexibleCreditType(
  raw?: string | null,
  fallback?: FlexibleCreditType
): FlexibleCreditType {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (VALID_FLEXIBLE_CREDIT_TYPE_SET.has(normalized)) {
    return normalized as FlexibleCreditType;
  }
  if (fallback !== undefined) {
    return fallback;
  }
  throw new Error(`Jenis piutang bergulir tidak valid: ${String(raw ?? '')}`);
}

/**
 * Menormalkan status siklus piutang bergulir menjadi `'ACTIVE' | 'PAID'`.
 */
export function normalizeFlexibleCreditStatus(raw?: string | null): 'ACTIVE' | 'PAID' {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (
    normalized === 'PAID' ||
    normalized === 'PAID_OFF' ||
    normalized === 'LUNAS' ||
    normalized === 'CLOSED'
  ) {
    return 'PAID';
  }
  return 'ACTIVE';
}

/**
 * Menentukan apakah siklus piutang bergulir sedang melewati jatuh tempo (`transactionDate > due_date`)
 * dan masih memiliki sisa saldo (`remaining_balance > 0`).
 */
export function isFlexibleCreditOverdue(
  credit: Pick<FlexibleCreditEngineState, 'due_date' | 'remaining_balance'> & {
    status?: string | null;
  },
  transactionDate: string
): boolean;
export function isFlexibleCreditOverdue(
  dueDate: string | null | undefined,
  transactionDate: string,
  remainingBalance?: number
): boolean;
export function isFlexibleCreditOverdue(
  creditOrDueDate:
    | (Pick<FlexibleCreditEngineState, 'due_date' | 'remaining_balance'> & {
        status?: string | null;
      })
    | string
    | null
    | undefined,
  transactionDate: string,
  remainingBalanceArg?: number
): boolean {
  const txDate = typeof transactionDate === 'string' ? transactionDate.trim().slice(0, 10) : '';
  if (!isIsoDateString(txDate)) {
    return false;
  }

  if (creditOrDueDate && typeof creditOrDueDate === 'object') {
    const status = creditOrDueDate.status
      ? normalizeFlexibleCreditStatus(creditOrDueDate.status)
      : 'ACTIVE';
    const remaining = toIntFlexibleRupiah(creditOrDueDate.remaining_balance, 0);
    const dueDate =
      typeof creditOrDueDate.due_date === 'string'
        ? creditOrDueDate.due_date.trim().slice(0, 10)
        : '';
    if (status !== 'ACTIVE' || remaining <= 0 || !isIsoDateString(dueDate)) {
      return false;
    }
    return txDate > dueDate;
  }

  const dueDate =
    typeof creditOrDueDate === 'string' ? creditOrDueDate.trim().slice(0, 10) : '';
  const remaining =
    remainingBalanceArg === undefined ? 1 : toIntFlexibleRupiah(remainingBalanceArg, 0);
  if (remaining <= 0 || !isIsoDateString(dueDate)) {
    return false;
  }
  return txDate > dueDate;
}

/**
 * Parser aman untuk `flexible_credits.additions_json`.
 */
export function parseFlexibleCreditAdditionsJson(
  raw: unknown
): FlexibleCreditAdditionEntry[] {
  const arr = parseJsonArraySafe(raw);
  if (!arr) return [];

  const result: FlexibleCreditAdditionEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rawEntry = item as Record<string, unknown>;
    const rawDate =
      typeof rawEntry.date === 'string'
        ? rawEntry.date.trim().slice(0, 10)
        : typeof rawEntry.dt === 'string'
          ? rawEntry.dt.trim().slice(0, 10)
          : '';
    const rawPeriod = typeof rawEntry.period === 'string' ? rawEntry.period.trim() : '';
    const period = isPeriodKeyString(rawPeriod)
      ? rawPeriod
      : rawDate.length >= 7 && isPeriodKeyString(rawDate.slice(0, 7))
        ? rawDate.slice(0, 7)
        : '';
    const date = isIsoDateString(rawDate) ? rawDate : period ? `${period}-01` : '';
    const rawDue =
      typeof rawEntry.due_date === 'string'
        ? rawEntry.due_date.trim().slice(0, 10)
        : typeof rawEntry.due === 'string'
          ? rawEntry.due.trim().slice(0, 10)
          : '';
    const dueDate = isIsoDateString(rawDue) ? rawDue : date;
    const amount = Math.max(
      0,
      toIntFlexibleRupiah(rawEntry.amount ?? rawEntry.amt, 0)
    );

    if (amount <= 0 && !date) {
      continue;
    }

    const entry: FlexibleCreditAdditionEntry = {
      date,
      period,
      amount,
      due_date: dueDate,
    };

    if (rawEntry.seq !== undefined && rawEntry.seq !== null) {
      const seqNum = Math.trunc(Number(rawEntry.seq));
      if (Number.isInteger(seqNum) && seqNum >= 1) {
        entry.seq = seqNum;
      }
    }
    if (rawEntry.prev_rem !== undefined && rawEntry.prev_rem !== null) {
      entry.prev_rem = Math.max(0, toIntFlexibleRupiah(rawEntry.prev_rem, 0));
    }
    if (rawEntry.new_rem !== undefined && rawEntry.new_rem !== null) {
      entry.new_rem = Math.max(0, toIntFlexibleRupiah(rawEntry.new_rem, 0));
    }
    if (typeof rawEntry.ref === 'string' && rawEntry.ref.trim()) {
      entry.ref = rawEntry.ref.trim();
    }
    if (typeof rawEntry.notes === 'string' && rawEntry.notes.trim()) {
      entry.notes = rawEntry.notes.trim();
    }
    if (rawEntry.overdue_override === true || rawEntry.overdue_override === 1) {
      entry.overdue_override = true;
    }
    if (typeof rawEntry.prev_due === 'string' && rawEntry.prev_due.trim()) {
      entry.prev_due = rawEntry.prev_due.trim().slice(0, 10);
    }
    if (typeof rawEntry.new_due === 'string' && rawEntry.new_due.trim()) {
      entry.new_due = rawEntry.new_due.trim().slice(0, 10);
    }
    if (typeof rawEntry.approved_by === 'string' && rawEntry.approved_by.trim()) {
      entry.approved_by = rawEntry.approved_by.trim();
    }
    if (typeof rawEntry.reason === 'string' && rawEntry.reason.trim()) {
      entry.reason = rawEntry.reason.trim();
    }

    result.push(entry);
  }
  return result;
}

/**
 * Parser aman untuk `flexible_credits.installments_json`.
 */
export function parseFlexibleCreditInstallmentsJson(
  raw: unknown
): FlexibleCreditInstallmentEntry[] {
  const arr = parseJsonArraySafe(raw);
  if (!arr) return [];

  const result: FlexibleCreditInstallmentEntry[] = [];
  arr.forEach((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return;
    }
    const rawEntry = item as Record<string, unknown>;
    const rawDate =
      typeof rawEntry.date === 'string'
        ? rawEntry.date.trim().slice(0, 10)
        : typeof rawEntry.dt === 'string'
          ? rawEntry.dt.trim().slice(0, 10)
          : '';
    const rawPeriod = typeof rawEntry.period === 'string' ? rawEntry.period.trim() : '';
    const period = isPeriodKeyString(rawPeriod)
      ? rawPeriod
      : rawDate.length >= 7 && isPeriodKeyString(rawDate.slice(0, 7))
        ? rawDate.slice(0, 7)
        : '';
    const date = isIsoDateString(rawDate) ? rawDate : period ? `${period}-01` : '';
    const amount = Math.max(
      0,
      toIntFlexibleRupiah(rawEntry.amount ?? rawEntry.amt, 0)
    );
    const balanceAfter = Math.max(
      0,
      toIntFlexibleRupiah(rawEntry.balance_after ?? rawEntry.rem_after, 0)
    );
    const rawNumber = Math.trunc(Number(rawEntry.installment_number ?? idx + 1));
    const installmentNumber =
      Number.isInteger(rawNumber) && rawNumber >= 1 ? rawNumber : idx + 1;

    if (amount <= 0 && !date) {
      return;
    }

    const entry: FlexibleCreditInstallmentEntry = {
      installment_number: installmentNumber,
      date,
      period,
      amount,
      balance_after: balanceAfter,
    };

    const rawMethod = rawEntry.method ?? rawEntry.m;
    if (typeof rawMethod === 'string' && rawMethod.trim()) {
      entry.method = rawMethod.trim();
    }
    if (typeof rawEntry.ref === 'string' && rawEntry.ref.trim()) {
      entry.ref = rawEntry.ref.trim();
    }
    if (typeof rawEntry.notes === 'string' && rawEntry.notes.trim()) {
      entry.notes = rawEntry.notes.trim();
    }

    result.push(entry);
  });
  return result;
}

/**
 * Parser aman untuk `flexible_credits.monthly_summary_json`.
 */
export function parseFlexibleCreditMonthlySummaryJson(
  raw: unknown
): Record<string, FlexibleCreditMonthlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, FlexibleCreditMonthlySummaryBucket> = {};
  for (const [periodKey, value] of Object.entries(parsed)) {
    const trimmedKey = periodKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    result[trimmedKey] = {
      added: Math.max(0, toIntFlexibleRupiah(rawBucket.added, 0)),
      paid: Math.max(0, toIntFlexibleRupiah(rawBucket.paid, 0)),
      end_bal: Math.max(0, toIntFlexibleRupiah(rawBucket.end_bal, 0)),
    };
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

/**
 * Parser aman untuk `flexible_credits.yearly_summary_json`.
 */
export function parseFlexibleCreditYearlySummaryJson(
  raw: unknown
): Record<string, FlexibleCreditYearlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, FlexibleCreditYearlySummaryBucket> = {};
  for (const [yearKey, value] of Object.entries(parsed)) {
    const trimmedKey = yearKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    result[trimmedKey] = {
      added: Math.max(0, toIntFlexibleRupiah(rawBucket.added, 0)),
      paid: Math.max(0, toIntFlexibleRupiah(rawBucket.paid, 0)),
      end_bal: Math.max(0, toIntFlexibleRupiah(rawBucket.end_bal, 0)),
    };
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

export interface HydrateFlexibleCreditRowInput {
  id: string;
  member_id: string;
  credit_type: string;
  opened_date?: string | null;
  last_addition_date?: string | null;
  due_date?: string | null;
  total_principal_accumulated?: unknown;
  total_paid?: unknown;
  remaining_balance?: unknown;
  addition_count?: unknown;
  installment_count?: unknown;
  status?: string | null;
  closed_at?: string | null;
  additions_json?: unknown;
  installments_json?: unknown;
  monthly_summary_json?: unknown;
  yearly_summary_json?: unknown;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * Mengonversi 1 baris mentah `flexible_credits` D1 menjadi `FlexibleCreditEngineState`.
 * Bila `monthly_summary_json` kosong padahal `additions`/`installments` terisi, merekonstruksi ringkasan.
 */
export function hydrateFlexibleCreditStateFromRow(
  row: HydrateFlexibleCreditRowInput
): FlexibleCreditEngineState {
  const creditType = normalizeFlexibleCreditType(row.credit_type);
  const status = normalizeFlexibleCreditStatus(row.status);
  const additions = parseFlexibleCreditAdditionsJson(row.additions_json);
  const installments = parseFlexibleCreditInstallmentsJson(row.installments_json);
  const monthlySummary = parseFlexibleCreditMonthlySummaryJson(row.monthly_summary_json);
  const yearlySummary = parseFlexibleCreditYearlySummaryJson(row.yearly_summary_json);

  const pickIsoDate = (candidates: Array<string | null | undefined>, fallback: string): string => {
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const sliced = candidate.trim().slice(0, 10);
        if (isIsoDateString(sliced)) {
          return sliced;
        }
      }
    }
    return fallback;
  };

  const openedDate = pickIsoDate(
    [row.opened_date, additions[0]?.date, row.created_at],
    '1970-01-01'
  );
  const lastAdditionDate = pickIsoDate(
    [row.last_addition_date, additions[additions.length - 1]?.date, openedDate],
    openedDate
  );
  const dueDate = pickIsoDate(
    [row.due_date, additions[additions.length - 1]?.due_date, lastAdditionDate],
    lastAdditionDate
  );
  const closedAt =
    status === 'PAID'
      ? pickIsoDate(
          [row.closed_at, installments[installments.length - 1]?.date],
          ''
        ) || null
      : null;

  const totalPrincipal = Math.max(
    0,
    toIntFlexibleRupiah(row.total_principal_accumulated, 0)
  );
  const totalPaid = Math.max(0, toIntFlexibleRupiah(row.total_paid, 0));
  const remainingBalance = Math.max(
    0,
    toIntFlexibleRupiah(row.remaining_balance, Math.max(0, totalPrincipal - totalPaid))
  );
  const additionCount =
    row.addition_count !== null && row.addition_count !== undefined
      ? Math.max(0, Math.trunc(Number(row.addition_count) || 0))
      : additions.length;
  const installmentCount =
    row.installment_count !== null && row.installment_count !== undefined
      ? Math.max(0, Math.trunc(Number(row.installment_count) || 0))
      : installments.length;

  const hasMonthly = Object.keys(monthlySummary).length > 0;
  if (!hasMonthly && additions.length > 0) {
    return rebuildFlexibleCreditSummaries({
      id: String(row.id),
      member_id: String(row.member_id),
      credit_type: creditType,
      opened_date: openedDate,
      last_addition_date: lastAdditionDate,
      due_date: dueDate,
      total_principal_accumulated: totalPrincipal,
      total_paid: totalPaid,
      remaining_balance: remainingBalance,
      addition_count: additionCount,
      installment_count: installmentCount,
      status,
      closed_at: closedAt,
      additions,
      installments,
      monthly_summary: {},
      yearly_summary: {},
    });
  }

  return {
    id: String(row.id),
    member_id: String(row.member_id),
    credit_type: creditType,
    opened_date: openedDate,
    last_addition_date: lastAdditionDate,
    due_date: dueDate,
    total_principal_accumulated: totalPrincipal,
    total_paid: totalPaid,
    remaining_balance: remainingBalance,
    addition_count: additionCount,
    installment_count: installmentCount,
    status,
    closed_at: closedAt,
    additions,
    installments,
    monthly_summary: monthlySummary,
    yearly_summary: yearlySummary,
  };
}

/**
 * Merekalkulasi seluruh angka agregat, nomor urut Angsuran ke-n, status siklus,
 * serta estafet monthly_summary & yearly_summary dari daftar additions & installments.
 */
export function rebuildFlexibleCreditSummaries(
  credit: FlexibleCreditEngineState
): FlexibleCreditEngineState {
  const additions = [...credit.additions].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (typeof a.seq === 'number' && typeof b.seq === 'number' && a.seq !== b.seq) {
      return a.seq - b.seq;
    }
    return 0;
  });
  const rawInstallments = [...credit.installments].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.installment_number - b.installment_number;
  });

  const totalPrincipal = additions.reduce((sum, item) => sum + item.amount, 0);
  const totalPaid = rawInstallments.reduce((sum, item) => sum + item.amount, 0);
  const remainingBalance = Math.max(0, totalPrincipal - totalPaid);

  // Gabungkan kronologi untuk menghitung balance_after per angsuran dan estafet per periode
  type TimelineEvent =
    | { kind: 'ADD'; date: string; period: string; amount: number; order: number }
    | { kind: 'PAY'; date: string; period: string; amount: number; order: number; idx: number };

  const events: TimelineEvent[] = [];
  additions.forEach((a, i) => {
    events.push({ kind: 'ADD', date: a.date, period: a.period, amount: a.amount, order: i });
  });
  rawInstallments.forEach((p, i) => {
    events.push({ kind: 'PAY', date: p.date, period: p.period, amount: p.amount, order: i, idx: i });
  });

  events.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.kind !== b.kind) return a.kind === 'ADD' ? -1 : 1; // penambahan di tanggal sama sebelum pembayaran
    return a.order - b.order;
  });

  const additionMetricsByIdx = new Map<
    number,
    { seq: number; prev_rem: number; new_rem: number }
  >();
  const balanceAfterByIdx = new Map<number, number>();
  const periodTotals = new Map<string, { added: number; paid: number }>();

  let running = 0;
  for (const ev of events) {
    const bucket = periodTotals.get(ev.period) ?? { added: 0, paid: 0 };
    if (ev.kind === 'ADD') {
      const prevRem = running;
      running += ev.amount;
      additionMetricsByIdx.set(ev.order, {
        seq: ev.order + 1,
        prev_rem: prevRem,
        new_rem: running,
      });
      bucket.added += ev.amount;
    } else {
      running = Math.max(0, running - ev.amount);
      bucket.paid += ev.amount;
      balanceAfterByIdx.set(ev.idx, running);
    }
    periodTotals.set(ev.period, bucket);
  }

  const normalizedAdditions: FlexibleCreditAdditionEntry[] = additions.map((item, i) => {
    const metrics = additionMetricsByIdx.get(i);
    return {
      ...item,
      seq: metrics?.seq ?? i + 1,
      prev_rem: metrics?.prev_rem ?? item.prev_rem ?? 0,
      new_rem: metrics?.new_rem ?? item.new_rem ?? item.amount,
    };
  });

  const normalizedInstallments: FlexibleCreditInstallmentEntry[] = rawInstallments.map((item, i) => ({
    ...item,
    installment_number: i + 1,
    balance_after: balanceAfterByIdx.get(i) ?? remainingBalance,
  }));

  const sortedPeriods = Array.from(periodTotals.keys()).sort();
  const monthlySummary: Record<string, FlexibleCreditMonthlySummaryBucket> = {};
  const yearlySummary: Record<string, FlexibleCreditYearlySummaryBucket> = {};

  let runningEndBal = 0;
  for (const period of sortedPeriods) {
    const t = periodTotals.get(period)!;
    runningEndBal = Math.max(0, runningEndBal + t.added - t.paid);

    monthlySummary[period] = {
      added: t.added,
      paid: t.paid,
      end_bal: runningEndBal,
    };

    const yearKey = period.slice(0, 4);
    const yBucket = yearlySummary[yearKey] ?? {
      added: 0,
      paid: 0,
      end_bal: runningEndBal,
    };
    yBucket.added += t.added;
    yBucket.paid += t.paid;
    yBucket.end_bal = runningEndBal;
    yearlySummary[yearKey] = yBucket;
  }

  const latestAddition = normalizedAdditions[normalizedAdditions.length - 1];
  const latestInstallment = normalizedInstallments[normalizedInstallments.length - 1];
  const status: 'ACTIVE' | 'PAID' = remainingBalance === 0 ? 'PAID' : 'ACTIVE';

  return markDataOrigin(
    {
      ...credit,
      opened_date: normalizedAdditions[0]?.date ?? credit.opened_date,
      last_addition_date: latestAddition?.date ?? credit.last_addition_date,
      due_date: latestAddition?.due_date ?? credit.due_date,
      total_principal_accumulated: totalPrincipal,
      total_paid: totalPaid,
      remaining_balance: remainingBalance,
      addition_count: normalizedAdditions.length,
      installment_count: normalizedInstallments.length,
      status,
      closed_at: status === 'PAID' ? (credit.closed_at ?? latestInstallment?.date ?? null) : null,
      additions: normalizedAdditions,
      installments: normalizedInstallments,
      monthly_summary: monthlySummary,
      yearly_summary: yearlySummary,
    },
    'VIRTUAL_COMPUTED',
    { deep: true }
  );
}

/**
 * Membuka siklus baru piutang bergulir (dimulai dari Angsuran ke-0, siap menerima Angsuran ke-1).
 */
export function createFlexibleCreditCycle(
  input: CreateFlexibleCreditInput
): FlexibleCreditEngineState {
  assertPositiveInteger(input.initial_amount, 'Nominal awal piutang');
  assertIsoDate(input.opened_date, 'opened_date');
  assertIsoDate(input.due_date, 'due_date');

  const firstAddition: FlexibleCreditAdditionEntry = {
    seq: 1,
    date: input.opened_date,
    period: input.opened_date.slice(0, 7),
    amount: input.initial_amount,
    due_date: input.due_date,
    prev_rem: 0,
    new_rem: input.initial_amount,
    ref: input.ref,
    notes: input.notes,
  };

  return rebuildFlexibleCreditSummaries({
    id: input.id,
    member_id: input.member_id,
    credit_type: input.credit_type,
    opened_date: input.opened_date,
    last_addition_date: input.opened_date,
    due_date: input.due_date,
    total_principal_accumulated: input.initial_amount,
    total_paid: 0,
    remaining_balance: input.initial_amount,
    addition_count: 1,
    installment_count: 0,
    status: 'ACTIVE',
    closed_at: null,
    additions: [firstAddition],
    installments: [],
    monthly_summary: {},
    yearly_summary: {},
  });
}

/**
 * Menambahkan nominal baru ke siklus piutang bergulir aktif (akumulasi saldo).
 * - Menolak keras penambahan pada SISA_KLIRING.
 * - Mewajibkan persetujuan eksplisit Admin (overdueOverride) jika melewati due_date & belum lunas.
 */
export function addFlexibleCreditAmount(
  credit: FlexibleCreditEngineState,
  input: AddFlexibleCreditInput
): FlexibleCreditEngineState {
  if (credit.credit_type === 'SISA_KLIRING') {
    throw new Error(
      'Penambahan utang baru dilarang pada piutang SISA_KLIRING (anggota berstatus RESIGNED_DEBT).'
    );
  }
  if (credit.status !== 'ACTIVE') {
    throw new Error(
      `Siklus piutang ${credit.id} sudah berstatus PAID. Buka siklus baru untuk pinjaman berikutnya.`
    );
  }
  assertPositiveInteger(input.amount, 'Nominal penambahan piutang');
  assertIsoDate(input.transactionDate, 'transactionDate');
  assertIsoDate(input.dueDate, 'dueDate');

  const isOverdue = isFlexibleCreditOverdue(credit, input.transactionDate);
  let overrideFields: Partial<FlexibleCreditAdditionEntry> = {};

  if (isOverdue) {
    const approvedBy = input.overdueOverride?.approvedBy?.trim() ?? '';
    const reason = input.overdueOverride?.reason?.trim() ?? '';
    if (!approvedBy || !reason) {
      throw new Error(
        `Piutang ${credit.credit_type} telah melewati jatuh tempo (${credit.due_date}). Penambahan memerlukan persetujuan eksplisit Admin (approvedBy & reason).`
      );
    }
    overrideFields = {
      overdue_override: true,
      prev_due: credit.due_date,
      new_due: input.dueDate,
      approved_by: approvedBy,
      reason,
    };
  }

  const newAddition: FlexibleCreditAdditionEntry = {
    seq: credit.additions.length + 1,
    date: input.transactionDate,
    period: input.transactionDate.slice(0, 7),
    amount: input.amount,
    due_date: input.dueDate,
    prev_rem: credit.remaining_balance,
    new_rem: credit.remaining_balance + input.amount,
    ref: input.ref,
    notes: input.notes,
    ...overrideFields,
  };

  return rebuildFlexibleCreditSummaries({
    ...credit,
    due_date: input.dueDate,
    last_addition_date: input.transactionDate,
    additions: [...credit.additions, newAddition],
  });
}

/**
 * Mencatat pembayaran angsuran nominal bebas sebagai "Angsuran ke-n".
 * Otomatis menutup siklus ke status PAID saat remaining_balance === 0.
 */
export function applyFlexibleCreditInstallment(
  credit: FlexibleCreditEngineState,
  input: ApplyFlexibleCreditInstallmentInput
): {
  nextState: FlexibleCreditEngineState;
  installmentNumber: number;
  isCycleClosed: boolean;
} {
  if (credit.status !== 'ACTIVE' || credit.remaining_balance <= 0) {
    throw new Error(`Siklus piutang ${credit.id} sudah lunas atau tidak aktif.`);
  }
  assertPositiveInteger(input.amount, 'Nominal angsuran');
  assertIsoDate(input.transactionDate, 'transactionDate');

  if (input.amount > credit.remaining_balance) {
    throw new Error(
      `Nominal angsuran (${input.amount}) melebihi sisa piutang (${credit.remaining_balance}).`
    );
  }

  const nextInstallmentNumber = credit.installment_count + 1;
  const nextBalance = credit.remaining_balance - input.amount;

  const newInstallment: FlexibleCreditInstallmentEntry = {
    installment_number: nextInstallmentNumber,
    date: input.transactionDate,
    period: input.transactionDate.slice(0, 7),
    amount: input.amount,
    balance_after: nextBalance,
    method: input.method,
    ref: input.ref,
    notes: input.notes,
  };

  const nextState = rebuildFlexibleCreditSummaries({
    ...credit,
    closed_at: nextBalance === 0 ? input.transactionDate : null,
    installments: [...credit.installments, newInstallment],
  });

  return {
    nextState,
    installmentNumber: nextInstallmentNumber,
    isCycleClosed: nextState.status === 'PAID',
  };
}

/**
 * Membatalkan angsuran tertentu berdasarkan installment_number (1-based) untuk koreksi bersih.
 */
export function cancelFlexibleCreditInstallment(
  credit: FlexibleCreditEngineState,
  installmentNumber: number
): {
  nextState: FlexibleCreditEngineState;
  cancelledInstallment: FlexibleCreditInstallmentEntry;
} {
  const index = credit.installments.findIndex(
    (item) => item.installment_number === installmentNumber
  );
  if (index === -1) {
    throw new Error(`Angsuran ke-${installmentNumber} tidak ditemukan.`);
  }

  const cancelledInstallment = credit.installments[index]!;
  const remainingInstallments = credit.installments.filter((_, i) => i !== index);

  const nextState = rebuildFlexibleCreditSummaries({
    ...credit,
    status: 'ACTIVE',
    closed_at: null,
    installments: remainingInstallments,
  });

  return { nextState, cancelledInstallment };
}

/**
 * Membatalkan angsuran berdasarkan `installmentNumber` atau `ref` (trimmed exact / case-insensitive).
 */
export function cancelFlexibleCreditInstallmentByRefOrNumber(
  credit: FlexibleCreditEngineState,
  selector: { installmentNumber?: number | null; ref?: string | null }
): {
  nextState: FlexibleCreditEngineState;
  cancelledInstallment: FlexibleCreditInstallmentEntry;
} {
  if (
    selector.installmentNumber !== null &&
    selector.installmentNumber !== undefined &&
    Number.isInteger(selector.installmentNumber) &&
    selector.installmentNumber >= 1
  ) {
    return cancelFlexibleCreditInstallment(credit, selector.installmentNumber);
  }

  const cleanRef = typeof selector.ref === 'string' ? selector.ref.trim() : '';
  if (!cleanRef) {
    throw new Error(
      'Nomor angsuran atau referensi (ref) wajib diisi untuk pembatalan angsuran.'
    );
  }

  const exactMatch = credit.installments.find(
    (item) => typeof item.ref === 'string' && item.ref.trim() === cleanRef
  );
  const matched =
    exactMatch ??
    credit.installments.find(
      (item) =>
        typeof item.ref === 'string' &&
        item.ref.trim().toLowerCase() === cleanRef.toLowerCase()
    );

  if (!matched) {
    throw new Error(`Angsuran dengan referensi "${cleanRef}" tidak ditemukan.`);
  }

  return cancelFlexibleCreditInstallment(credit, matched.installment_number);
}
