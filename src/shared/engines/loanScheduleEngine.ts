import { markDataOrigin } from '../../utils/dataOrigin';

/**
 * Mesin 1 — Pure Calculation Engine untuk Pinjaman Berjadwal ("1 Baris + JSON").
 *
 * Aturan Bisnis Terkunci:
 * - 0% bunga, 1 baris per akad, tenor hingga 200+ bulan, jadwal virtual (tanpa loan_schedules fisik).
 * - Selisih pembulatan integer ditampung pada termin terakhir (last_installment_amount).
 * - Angsuran selalu utuh per termin (FIFO dari bulan tertua).
 * - Mendukung "cancel pembayaran" (bukan "gagal debet") yang merekonstruksi estafet ringkasan.
 * - Top-Up kompensasi / kliring menutup seluruh termin tersisa dalam 1 entri rentang di payment_history_json.
 * - monthly_summary_json utuh selama ACTIVE; dapat di-prune saat PAID & tahun approval-nya sudah 0 akad ACTIVE,
 *   sementara yearly_summary_json dipertahankan permanen.
 */

export type LoanPaymentKind = 'REGULAR' | 'KOMPENSASI_TOPUP' | 'KOMPENSASI_KLIRING';

export interface LoanPaymentHistoryEntry {
  ref: string;
  date: string; // YYYY-MM-DD
  period: string; // YYYY-MM (periode akuntansi pembayaran)
  kind: LoanPaymentKind;
  from_term: number; // 1-based inclusive
  to_term: number; // 1-based inclusive
  amount: number; // INTEGER Rupiah
  method?: string;
  notes?: string;
}

export interface LoanMonthlySummaryBucket {
  paid: number;
  remaining: number;
  terms_paid: number;
}

export interface LoanYearlySummaryBucket {
  disbursed: number;
  paid: number;
  end_remaining: number;
  terms_paid: number;
}

export interface LoanEngineState {
  id: string;
  member_id: string;
  loan_type_code: string;
  principal_amount: number;
  tenor_months: number;
  approval_date: string; // YYYY-MM-DD
  first_due_period: string; // YYYY-MM
  monthly_installment: number;
  last_installment_amount: number;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  next_unpaid_period: string | null;
  status: 'ACTIVE' | 'PAID';
  closed_at: string | null;
  closed_reason: string | null;
  payment_history: LoanPaymentHistoryEntry[];
  monthly_summary: Record<string, LoanMonthlySummaryBucket>;
  yearly_summary: Record<string, LoanYearlySummaryBucket>;
}

export interface VirtualLoanScheduleRow {
  term_number: number;
  due_period: string; // YYYY-MM
  target_amount: number;
  paid_amount: number;
  status: 'PAID' | 'UNPAID';
  payment_ref: string | null;
  payment_date: string | null;
  payment_kind: LoanPaymentKind | null;
}

export interface ApplyFifoLoanPaymentInput {
  ref: string;
  paymentDate: string; // YYYY-MM-DD
  accountingPeriod?: string; // YYYY-MM (defaults to paymentDate.slice(0, 7))
  method?: string;
  notes?: string;
}

export interface ApplyLoanSettlementInput {
  ref: string;
  settlementDate: string; // YYYY-MM-DD
  accountingPeriod?: string; // YYYY-MM
  kind: 'KOMPENSASI_TOPUP' | 'KOMPENSASI_KLIRING';
  closedReason?: string;
  method?: string;
  notes?: string;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} harus berupa bilangan bulat positif.`);
  }
}

export function isValidPeriodKey(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

export function isValidIsoDate(dateStr: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(dateStr);
}

export function addMonthsToPeriod(period: string, offsetMonths: number): string {
  if (!isValidPeriodKey(period)) {
    throw new Error(`Format periode tidak valid (harus YYYY-MM): ${period}`);
  }
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7)); // 1..12
  const totalMonths = year * 12 + (month - 1) + offsetMonths;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = (totalMonths % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}`;
}

export function enumeratePeriodsInclusive(startPeriod: string, endPeriod: string): string[] {
  if (!isValidPeriodKey(startPeriod) || !isValidPeriodKey(endPeriod)) {
    throw new Error(`Periode tidak valid: ${startPeriod} .. ${endPeriod}`);
  }
  if (startPeriod > endPeriod) {
    return [startPeriod];
  }
  const result: string[] = [];
  let cursor = startPeriod;
  while (cursor <= endPeriod) {
    result.push(cursor);
    cursor = addMonthsToPeriod(cursor, 1);
  }
  return result;
}

/**
 * Menghitung angsuran bulanan 0% bunga dengan pembulatan integer utuh.
 * Selisih pembulatan ditambahkan pada termin terakhir agar total = principalAmount persis.
 */
export function computeLoanInstallmentAmounts(
  principalAmount: number,
  tenorMonths: number
): { monthlyInstallment: number; lastInstallmentAmount: number } {
  assertPositiveInteger(principalAmount, 'Pokok pinjaman');
  assertPositiveInteger(tenorMonths, 'Tenor pinjaman');

  const monthlyInstallment = Math.floor(principalAmount / tenorMonths);
  const lastInstallmentAmount = principalAmount - monthlyInstallment * (tenorMonths - 1);
  return { monthlyInstallment, lastInstallmentAmount };
}

export function getTermTargetAmount(
  loan: Pick<LoanEngineState, 'principal_amount' | 'tenor_months' | 'monthly_installment' | 'last_installment_amount'>,
  termNumber: number
): number {
  if (!Number.isInteger(termNumber) || termNumber < 1 || termNumber > loan.tenor_months) {
    throw new Error(`Nomor termin ${termNumber} di luar rentang 1..${loan.tenor_months}.`);
  }
  const computed =
    loan.monthly_installment > 0 && loan.last_installment_amount > 0
      ? {
          monthlyInstallment: loan.monthly_installment,
          lastInstallmentAmount: loan.last_installment_amount,
        }
      : computeLoanInstallmentAmounts(loan.principal_amount, loan.tenor_months);

  return termNumber === loan.tenor_months
    ? computed.lastInstallmentAmount
    : computed.monthlyInstallment;
}

/**
 * Membentangkan jadwal virtual 1..tenor_months (termasuk tenor 200 bulan)
 * dan menempelkan status lunas dari payment_history (termasuk entri rentang Top-Up / Kliring).
 */
export function generateVirtualLoanSchedule(loan: LoanEngineState): VirtualLoanScheduleRow[] {
  const paidByTerm = new Map<number, LoanPaymentHistoryEntry>();

  for (const entry of loan.payment_history) {
    const start = Math.max(1, entry.from_term);
    const end = Math.min(loan.tenor_months, entry.to_term);
    for (let t = start; t <= end; t += 1) {
      paidByTerm.set(t, entry);
    }
  }

  const rows: VirtualLoanScheduleRow[] = [];
  for (let term = 1; term <= loan.tenor_months; term += 1) {
    const targetAmount = getTermTargetAmount(loan, term);
    const matched = paidByTerm.get(term);
    rows.push({
      term_number: term,
      due_period: addMonthsToPeriod(loan.first_due_period, term - 1),
      target_amount: targetAmount,
      paid_amount: matched ? targetAmount : 0,
      status: matched ? 'PAID' : 'UNPAID',
      payment_ref: matched ? matched.ref : null,
      payment_date: matched ? matched.date : null,
      payment_kind: matched ? matched.kind : null,
    });
  }

  return markDataOrigin(rows, 'VIRTUAL_COMPUTED', { deep: true });
}

/**
 * Merekalkulasi seluruh ringkasan deterministik (paid_terms_count, paid_principal,
 * remaining_principal, next_unpaid_period, status, monthly_summary, yearly_summary)
 * dari payment_history.
 */
export function rebuildLoanSummaries(
  loan: LoanEngineState,
  asOfPeriod?: string
): LoanEngineState {
  const { monthlyInstallment, lastInstallmentAmount } =
    loan.monthly_installment > 0 && loan.last_installment_amount > 0
      ? {
          monthlyInstallment: loan.monthly_installment,
          lastInstallmentAmount: loan.last_installment_amount,
        }
      : computeLoanInstallmentAmounts(loan.principal_amount, loan.tenor_months);

  const sortedHistory = [...loan.payment_history].sort((a, b) => {
    if (a.from_term !== b.from_term) return a.from_term - b.from_term;
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    return a.ref.localeCompare(b.ref);
  });

  const paidTermsSet = new Set<number>();
  let paidPrincipal = 0;

  for (const entry of sortedHistory) {
    paidPrincipal += entry.amount;
    for (let t = entry.from_term; t <= entry.to_term; t += 1) {
      if (t >= 1 && t <= loan.tenor_months) {
        paidTermsSet.add(t);
      }
    }
  }

  const paidTermsCount = paidTermsSet.size;
  const remainingPrincipal = Math.max(0, loan.principal_amount - paidPrincipal);

  let nextUnpaidPeriod: string | null = null;
  if (remainingPrincipal > 0) {
    for (let t = 1; t <= loan.tenor_months; t += 1) {
      if (!paidTermsSet.has(t)) {
        nextUnpaidPeriod = addMonthsToPeriod(loan.first_due_period, t - 1);
        break;
      }
    }
  }

  const status: 'ACTIVE' | 'PAID' = remainingPrincipal === 0 ? 'PAID' : 'ACTIVE';
  const closedAt = status === 'PAID' ? loan.closed_at : null;
  const closedReason = status === 'PAID' ? loan.closed_reason : null;

  // Bangun estafet monthly_summary dari bulan approval s/d bulan aktivitas terakhir (atau asOfPeriod)
  const approvalPeriod = loan.approval_date.slice(0, 7);
  let maxPeriod = approvalPeriod;
  for (const entry of sortedHistory) {
    if (entry.period > maxPeriod) {
      maxPeriod = entry.period;
    }
  }
  if (asOfPeriod && isValidPeriodKey(asOfPeriod) && asOfPeriod > maxPeriod) {
    maxPeriod = asOfPeriod;
  }

  const paidByPeriod = new Map<string, { paid: number; terms: number }>();
  for (const entry of sortedHistory) {
    const existing = paidByPeriod.get(entry.period) ?? { paid: 0, terms: 0 };
    const termsInEntry = Math.max(0, entry.to_term - entry.from_term + 1);
    existing.paid += entry.amount;
    existing.terms += termsInEntry;
    paidByPeriod.set(entry.period, existing);
  }

  const allPeriods = enumeratePeriodsInclusive(approvalPeriod, maxPeriod);
  const monthlySummary: Record<string, LoanMonthlySummaryBucket> = {};
  const yearlySummary: Record<string, LoanYearlySummaryBucket> = {};

  let runningRemaining = loan.principal_amount;
  const approvalYear = approvalPeriod.slice(0, 4);

  for (const period of allPeriods) {
    const activity = paidByPeriod.get(period) ?? { paid: 0, terms: 0 };
    runningRemaining = Math.max(0, runningRemaining - activity.paid);

    monthlySummary[period] = {
      paid: activity.paid,
      remaining: runningRemaining,
      terms_paid: activity.terms,
    };

    const yearKey = period.slice(0, 4);
    const existingYear = yearlySummary[yearKey] ?? {
      disbursed: yearKey === approvalYear ? loan.principal_amount : 0,
      paid: 0,
      end_remaining: runningRemaining,
      terms_paid: 0,
    };
    existingYear.paid += activity.paid;
    existingYear.terms_paid += activity.terms;
    existingYear.end_remaining = runningRemaining;
    yearlySummary[yearKey] = existingYear;
  }

  return {
    ...loan,
    monthly_installment: monthlyInstallment,
    last_installment_amount: lastInstallmentAmount,
    paid_terms_count: paidTermsCount,
    paid_principal: paidPrincipal,
    remaining_principal: remainingPrincipal,
    next_unpaid_period: nextUnpaidPeriod,
    status,
    closed_at: closedAt,
    closed_reason: closedReason,
    payment_history: sortedHistory,
    monthly_summary: monthlySummary,
    yearly_summary: yearlySummary,
  };
}

/**
 * Membuat state awal akad pinjaman baru (0% bunga, 1 baris + JSON).
 */
export function createLoanEngineState(input: {
  id: string;
  member_id: string;
  loan_type_code: string;
  principal_amount: number;
  tenor_months: number;
  approval_date: string;
  first_due_period: string;
}): LoanEngineState {
  assertPositiveInteger(input.principal_amount, 'Pokok pinjaman');
  assertPositiveInteger(input.tenor_months, 'Tenor pinjaman');
  if (!isValidIsoDate(input.approval_date)) {
    throw new Error(`Tanggal approval tidak valid (YYYY-MM-DD): ${input.approval_date}`);
  }
  if (!isValidPeriodKey(input.first_due_period)) {
    throw new Error(`first_due_period tidak valid (YYYY-MM): ${input.first_due_period}`);
  }

  const { monthlyInstallment, lastInstallmentAmount } = computeLoanInstallmentAmounts(
    input.principal_amount,
    input.tenor_months
  );

  return rebuildLoanSummaries({
    id: input.id,
    member_id: input.member_id,
    loan_type_code: input.loan_type_code,
    principal_amount: input.principal_amount,
    tenor_months: input.tenor_months,
    approval_date: input.approval_date,
    first_due_period: input.first_due_period,
    monthly_installment: monthlyInstallment,
    last_installment_amount: lastInstallmentAmount,
    paid_terms_count: 0,
    paid_principal: 0,
    remaining_principal: input.principal_amount,
    next_unpaid_period: input.first_due_period,
    status: 'ACTIVE',
    closed_at: null,
    closed_reason: null,
    payment_history: [],
    monthly_summary: {},
    yearly_summary: {},
  });
}

/**
 * Menerapkan pembayaran 1 termin utuh secara FIFO (dari termin tertua yang belum lunas).
 */
export function applyFifoLoanPayment(
  loan: LoanEngineState,
  input: ApplyFifoLoanPaymentInput
): { nextState: LoanEngineState; paidTerm: number; paidAmount: number; duePeriod: string } {
  if (loan.status !== 'ACTIVE' || loan.remaining_principal <= 0) {
    throw new Error(`Pinjaman ${loan.id} sudah lunas atau tidak aktif.`);
  }
  if (!isValidIsoDate(input.paymentDate)) {
    throw new Error(`Tanggal pembayaran tidak valid: ${input.paymentDate}`);
  }

  const accountingPeriod = input.accountingPeriod ?? input.paymentDate.slice(0, 7);
  if (!isValidPeriodKey(accountingPeriod)) {
    throw new Error(`Periode akuntansi tidak valid: ${accountingPeriod}`);
  }

  const schedule = generateVirtualLoanSchedule(loan);
  const oldestUnpaid = schedule.find((row) => row.status === 'UNPAID');
  if (!oldestUnpaid) {
    throw new Error(`Tidak ada termin tersisa pada pinjaman ${loan.id}.`);
  }

  const newEntry: LoanPaymentHistoryEntry = {
    ref: input.ref,
    date: input.paymentDate,
    period: accountingPeriod,
    kind: 'REGULAR',
    from_term: oldestUnpaid.term_number,
    to_term: oldestUnpaid.term_number,
    amount: oldestUnpaid.target_amount,
    method: input.method,
    notes: input.notes,
  };

  const willBePaidOff = loan.remaining_principal - oldestUnpaid.target_amount <= 0;
  const nextState = rebuildLoanSummaries(
    {
      ...loan,
      closed_at: willBePaidOff ? input.paymentDate : null,
      closed_reason: willBePaidOff ? 'LUNAS_NORMAL' : null,
      payment_history: [...loan.payment_history, newEntry],
    },
    accountingPeriod
  );

  return {
    nextState,
    paidTerm: oldestUnpaid.term_number,
    paidAmount: oldestUnpaid.target_amount,
    duePeriod: oldestUnpaid.due_period,
  };
}

/**
 * Cancel pembayaran (bukan "gagal debet"):
 * Menghapus entri pembayaran berdasarkan `ref` atau nomor termin, lalu menyusun ulang
 * estafet monthly_summary & yearly_summary serta mengembalikan status ke ACTIVE bila masih ada sisa.
 */
export function cancelLoanPayment(
  loan: LoanEngineState,
  targetRefOrTerm: string | number
): { nextState: LoanEngineState; cancelledEntry: LoanPaymentHistoryEntry } {
  const index = loan.payment_history.findIndex((entry) => {
    if (typeof targetRefOrTerm === 'number') {
      return targetRefOrTerm >= entry.from_term && targetRefOrTerm <= entry.to_term;
    }
    return entry.ref === targetRefOrTerm;
  });

  if (index === -1) {
    throw new Error(`Entri pembayaran untuk cancel tidak ditemukan: ${String(targetRefOrTerm)}`);
  }

  const cancelledEntry = loan.payment_history[index]!;
  const remainingHistory = loan.payment_history.filter((_, i) => i !== index);

  const nextState = rebuildLoanSummaries({
    ...loan,
    status: 'ACTIVE',
    closed_at: null,
    closed_reason: null,
    payment_history: remainingHistory,
  });

  return { nextState, cancelledEntry };
}

/**
 * Pelunasan kompensasi Top-Up atau Kliring Resign dalam 1 baris tulis:
 * Menutup seluruh termin tersisa sekaligus menjadi 1 entri rentang di payment_history_json.
 */
export function applyTopUpOrClearanceSettlement(
  loan: LoanEngineState,
  input: ApplyLoanSettlementInput
): { nextState: LoanEngineState; settledEntry: LoanPaymentHistoryEntry } {
  if (loan.status !== 'ACTIVE' || loan.remaining_principal <= 0) {
    throw new Error(`Pinjaman ${loan.id} sudah lunas atau tidak aktif.`);
  }
  if (!isValidIsoDate(input.settlementDate)) {
    throw new Error(`Tanggal pelunasan tidak valid: ${input.settlementDate}`);
  }

  const accountingPeriod = input.accountingPeriod ?? input.settlementDate.slice(0, 7);
  if (!isValidPeriodKey(accountingPeriod)) {
    throw new Error(`Periode akuntansi tidak valid: ${accountingPeriod}`);
  }

  const schedule = generateVirtualLoanSchedule(loan);
  const unpaidRows = schedule.filter((row) => row.status === 'UNPAID');
  if (unpaidRows.length === 0) {
    throw new Error(`Tidak ada termin tersisa pada pinjaman ${loan.id}.`);
  }

  const fromTerm = unpaidRows[0]!.term_number;
  const toTerm = unpaidRows[unpaidRows.length - 1]!.term_number;
  const settlementAmount = unpaidRows.reduce((sum, row) => sum + row.target_amount, 0);

  const settledEntry: LoanPaymentHistoryEntry = {
    ref: input.ref,
    date: input.settlementDate,
    period: accountingPeriod,
    kind: input.kind,
    from_term: fromTerm,
    to_term: toTerm,
    amount: settlementAmount,
    method: input.method,
    notes: input.notes,
  };

  const nextState = rebuildLoanSummaries(
    {
      ...loan,
      closed_at: input.settlementDate,
      closed_reason: input.closedReason ?? input.kind,
      payment_history: [...loan.payment_history, settledEntry],
    },
    accountingPeriod
  );

  return { nextState, settledEntry };
}

/**
 * Mengosongkan `monthly_summary` hanya jika akad sudah `PAID` DAN tahun approval-nya
 * tidak lagi memiliki akad `ACTIVE` (tidak ada di `activeApprovalYearsSet`).
 * `yearly_summary` tetap dijaga utuh sebagai arsip permanen.
 */
export function pruneArchivedLoanMonthlySummary(
  loan: LoanEngineState,
  activeApprovalYearsSet: ReadonlySet<number>
): LoanEngineState {
  if (loan.status !== 'PAID') {
    return loan;
  }
  const approvalYear = Number(loan.approval_date.slice(0, 4));
  if (!Number.isFinite(approvalYear) || activeApprovalYearsSet.has(approvalYear)) {
    return loan;
  }
  if (Object.keys(loan.monthly_summary).length === 0) {
    return loan;
  }
  return {
    ...loan,
    monthly_summary: {},
  };
}

function toIntLoanRupiah(value: unknown, fallback = 0): number {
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

function normalizeLoanPaymentKind(raw: unknown): LoanPaymentKind {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (upper === 'KOMPENSASI_TOPUP' || upper === 'KOMPENSASI_KLIRING') {
      return upper;
    }
  }
  return 'REGULAR';
}

/**
 * Parser aman untuk `loans.payment_history_json` -> `LoanPaymentHistoryEntry[]`.
 * Toleran terhadap null, string kosong, maupun JSON korup.
 */
export function parseLoanPaymentHistoryJson(raw?: unknown): LoanPaymentHistoryEntry[] {
  if (raw === null || raw === undefined) return [];
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === '[]') return [];
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(candidate)) {
    return [];
  }

  const result: LoanPaymentHistoryEntry[] = [];
  for (const item of candidate) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const rawEntry = item as Record<string, unknown>;
    const ref = typeof rawEntry.ref === 'string' ? rawEntry.ref.trim() : String(rawEntry.ref ?? '').trim();
    const rawDate = typeof rawEntry.date === 'string' ? rawEntry.date.trim().slice(0, 10) : '';
    const rawPeriod = typeof rawEntry.period === 'string' ? rawEntry.period.trim() : '';
    const period = isValidPeriodKey(rawPeriod)
      ? rawPeriod
      : rawDate.length >= 7 && isValidPeriodKey(rawDate.slice(0, 7))
        ? rawDate.slice(0, 7)
        : '';
    const date = isValidIsoDate(rawDate) ? rawDate : period ? `${period}-01` : '';
    const fromTerm = Math.max(1, Math.trunc(Number(rawEntry.from_term ?? 1)) || 1);
    const toTerm = Math.max(fromTerm, Math.trunc(Number(rawEntry.to_term ?? fromTerm)) || fromTerm);
    const amount = Math.max(0, toIntLoanRupiah(rawEntry.amount, 0));

    if (!ref && amount <= 0) {
      continue;
    }

    const entry: LoanPaymentHistoryEntry = {
      ref,
      date,
      period,
      kind: normalizeLoanPaymentKind(rawEntry.kind),
      from_term: fromTerm,
      to_term: toTerm,
      amount,
    };

    if (typeof rawEntry.method === 'string' && rawEntry.method.trim()) {
      entry.method = rawEntry.method.trim();
    }
    if (typeof rawEntry.notes === 'string' && rawEntry.notes.trim()) {
      entry.notes = rawEntry.notes.trim();
    }

    result.push(entry);
  }
  return result;
}

/**
 * Parser aman untuk `loans.monthly_summary_json` -> `Record<YYYY-MM, LoanMonthlySummaryBucket>`.
 */
export function parseLoanMonthlySummaryJson(
  raw?: unknown
): Record<string, LoanMonthlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, LoanMonthlySummaryBucket> = {};
  for (const [periodKey, value] of Object.entries(parsed)) {
    const trimmedKey = periodKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    result[trimmedKey] = {
      paid: Math.max(0, toIntLoanRupiah(rawBucket.paid, 0)),
      remaining: Math.max(0, toIntLoanRupiah(rawBucket.remaining, 0)),
      terms_paid: Math.max(0, Math.trunc(Number(rawBucket.terms_paid ?? 0)) || 0),
    };
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

/**
 * Parser aman untuk `loans.yearly_summary_json` -> `Record<YYYY, LoanYearlySummaryBucket>`.
 */
export function parseLoanYearlySummaryJson(
  raw?: unknown
): Record<string, LoanYearlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, LoanYearlySummaryBucket> = {};
  for (const [yearKey, value] of Object.entries(parsed)) {
    const trimmedKey = yearKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    result[trimmedKey] = {
      disbursed: Math.max(0, toIntLoanRupiah(rawBucket.disbursed, 0)),
      paid: Math.max(0, toIntLoanRupiah(rawBucket.paid, 0)),
      end_remaining: Math.max(0, toIntLoanRupiah(rawBucket.end_remaining, 0)),
      terms_paid: Math.max(0, Math.trunc(Number(rawBucket.terms_paid ?? 0)) || 0),
    };
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

/**
 * Menormalkan status pinjaman menjadi status Engine 1 (`'ACTIVE' | 'PAID'`).
 */
export function normalizeLoanEngineStatus(status?: string | null): 'ACTIVE' | 'PAID' {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (
    normalized === 'paid' ||
    normalized === 'paid_off' ||
    normalized === 'completed' ||
    normalized === 'lunas'
  ) {
    return 'PAID';
  }
  return 'ACTIVE';
}

/**
 * Mengonversi period key (`YYYY-MM`) ke tanggal awal bulan (`YYYY-MM-01`) untuk sorting/filter periode.
 */
export function periodToEffectiveDueDateIso(periodKey: string): string {
  const trimmed = periodKey.trim();
  if (!isValidPeriodKey(trimmed)) {
    throw new Error(`Format periode tidak valid (harus YYYY-MM): ${periodKey}`);
  }
  return `${trimmed}-01`;
}

/**
 * Menghitung `YYYY-MM` untuk nomor termin `termNumber` (1-based) secara O(1).
 */
export function computeTermPeriodKey(firstDuePeriod: string, termNumber: number): string {
  if (!Number.isInteger(termNumber) || termNumber < 1) {
    throw new Error(`Nomor termin harus bilangan bulat >= 1: ${termNumber}`);
  }
  return addMonthsToPeriod(firstDuePeriod, termNumber - 1);
}

/**
 * Membangun ID deterministik untuk baris jadwal virtual Engine 1 (`virt:${loanId}:${termNumber}`).
 */
export function formatVirtualLoanScheduleId(loanId: string, termNumber: number): string {
  const cleanLoanId = String(loanId ?? '').trim();
  if (!cleanLoanId) {
    throw new Error('loanId wajib diisi untuk membuat ID jadwal virtual.');
  }
  if (!Number.isInteger(termNumber) || termNumber < 1) {
    throw new Error(`Nomor termin harus bilangan bulat >= 1: ${termNumber}`);
  }
  return `virt:${cleanLoanId}:${termNumber}`;
}

/**
 * Mem-parse ID jadwal virtual `virt:${loanId}:${termNumber}` -> `{ loanId, termNumber }` atau `null`.
 */
export function parseVirtualLoanScheduleId(
  scheduleId: string
): { loanId: string; termNumber: number } | null {
  if (typeof scheduleId !== 'string') return null;
  const trimmed = scheduleId.trim();
  if (!trimmed.startsWith('virt:')) return null;
  const rest = trimmed.slice(5);
  const lastColon = rest.lastIndexOf(':');
  if (lastColon <= 0) return null;
  const loanId = rest.slice(0, lastColon).trim();
  const termStr = rest.slice(lastColon + 1).trim();
  if (!loanId || !/^\d+$/.test(termStr)) return null;
  const termNumber = Number.parseInt(termStr, 10);
  if (!Number.isInteger(termNumber) || termNumber < 1) return null;
  return { loanId, termNumber };
}

export interface HydrateLoanEngineRowInput {
  id: string;
  member_id: string;
  loan_type_code?: string | null;
  loan_type?: string | null;
  principal_amount: number;
  amount?: number | null;
  tenor_months?: number | null;
  agreed_tenor_months?: number | null;
  tenor?: number | null;
  first_due_period?: string | null;
  approval_date?: string | null;
  approved_at?: string | null;
  disbursement_date?: string | null;
  disbursed_at?: string | null;
  transaction_date?: string | null;
  start_date?: string | null;
  created_at?: string | null;
  status?: string | null;
  monthly_installment?: number | null;
  last_installment_amount?: number | null;
  monthly_target?: number | null;
  paid_terms_count?: number | null;
  paid_principal?: number | null;
  remaining_principal?: number | null;
  sisa_pinjaman?: number | null;
  next_unpaid_period?: string | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  payment_history_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  updated_at?: string | null;
}

/**
 * Mengonversi 1 baris `loans` (dari D1 maupun mock) menjadi `LoanEngineState` Engine 1 yang tervalidasi.
 */
export function hydrateLoanEngineStateFromRow(row: HydrateLoanEngineRowInput): LoanEngineState {
  const principalAmount = Math.max(
    0,
    toIntLoanRupiah(row.principal_amount || row.amount || 0, 0)
  );
  const rawTenor = row.tenor_months ?? row.agreed_tenor_months ?? row.tenor ?? 1;
  const tenorMonths = Math.max(1, Math.trunc(Number(rawTenor) || 1));

  const loanTypeCode =
    String(row.loan_type_code ?? row.loan_type ?? 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  const dateCandidates = [
    row.approval_date,
    row.approved_at,
    row.disbursement_date,
    row.disbursed_at,
    row.transaction_date,
    row.created_at,
  ];
  let approvalDate = '';
  for (const candidate of dateCandidates) {
    if (typeof candidate === 'string') {
      const sliced = candidate.trim().slice(0, 10);
      if (isValidIsoDate(sliced)) {
        approvalDate = sliced;
        break;
      }
    }
  }

  const rawFirstDue =
    typeof row.first_due_period === 'string' ? row.first_due_period.trim() : '';
  const startDatePeriod =
    typeof row.start_date === 'string' ? row.start_date.trim().slice(0, 7) : '';
  const disbursementPeriod =
    typeof row.disbursement_date === 'string'
      ? row.disbursement_date.trim().slice(0, 7)
      : typeof row.disbursed_at === 'string'
        ? row.disbursed_at.trim().slice(0, 7)
        : '';

  const firstDuePeriod = isValidPeriodKey(rawFirstDue)
    ? rawFirstDue
    : isValidPeriodKey(startDatePeriod)
      ? startDatePeriod
      : isValidPeriodKey(disbursementPeriod)
        ? disbursementPeriod
        : approvalDate
          ? approvalDate.slice(0, 7)
          : '1970-01';

  if (!approvalDate) {
    approvalDate = `${firstDuePeriod}-01`;
  }

  const rawMonthly = Math.max(
    0,
    toIntLoanRupiah(row.monthly_installment ?? row.monthly_target ?? 0, 0)
  );
  const rawLast = Math.max(0, toIntLoanRupiah(row.last_installment_amount ?? 0, 0));
  const { monthlyInstallment, lastInstallmentAmount } =
    principalAmount > 0 && (rawMonthly <= 0 || rawLast <= 0)
      ? computeLoanInstallmentAmounts(principalAmount, tenorMonths)
      : { monthlyInstallment: rawMonthly, lastInstallmentAmount: rawLast };

  const paymentHistory = parseLoanPaymentHistoryJson(row.payment_history_json);
  const monthlySummary = parseLoanMonthlySummaryJson(row.monthly_summary_json);
  const yearlySummary = parseLoanYearlySummaryJson(row.yearly_summary_json);
  const normalizedStatus = normalizeLoanEngineStatus(row.status);

  const hasMonthly = Object.keys(monthlySummary).length > 0;
  const hasYearly = Object.keys(yearlySummary).length > 0;
  const isPrunedPaid = normalizedStatus === 'PAID' && !hasMonthly && hasYearly;

  const lastEntryDate =
    paymentHistory.length > 0 ? paymentHistory[paymentHistory.length - 1]!.date : null;
  const totalHistoryPaid = paymentHistory.reduce((sum, entry) => sum + entry.amount, 0);
  const hintPaid =
    normalizedStatus === 'PAID' ||
    (principalAmount > 0 && totalHistoryPaid >= principalAmount);
  const resolvedClosedAt = hintPaid
    ? (typeof row.closed_at === 'string' && row.closed_at.trim()
        ? row.closed_at.trim()
        : lastEntryDate ?? approvalDate)
    : null;
  const resolvedClosedReason = hintPaid
    ? (typeof row.closed_reason === 'string' && row.closed_reason.trim()
        ? row.closed_reason.trim()
        : 'LUNAS_NORMAL')
    : null;

  if (principalAmount > 0 && !hasMonthly && paymentHistory.length > 0 && !isPrunedPaid) {
    return rebuildLoanSummaries({
      id: row.id,
      member_id: row.member_id,
      loan_type_code: loanTypeCode,
      principal_amount: principalAmount,
      tenor_months: tenorMonths,
      approval_date: approvalDate,
      first_due_period: firstDuePeriod,
      monthly_installment: monthlyInstallment,
      last_installment_amount: lastInstallmentAmount,
      paid_terms_count: 0,
      paid_principal: 0,
      remaining_principal: principalAmount,
      next_unpaid_period: firstDuePeriod,
      status: normalizedStatus,
      closed_at: resolvedClosedAt,
      closed_reason: resolvedClosedReason,
      payment_history: paymentHistory,
      monthly_summary: {},
      yearly_summary: {},
    });
  }

  let remainingPrincipal = 0;
  let paidPrincipal = 0;
  let paidTermsCount = 0;
  let nextUnpaidPeriod: string | null = null;

  if (normalizedStatus === 'PAID') {
    remainingPrincipal = 0;
    const rawPaid = toIntLoanRupiah(row.paid_principal, 0);
    paidPrincipal = rawPaid > 0 ? rawPaid : principalAmount;
    const rawPaidTerms = Math.trunc(Number(row.paid_terms_count ?? 0) || 0);
    paidTermsCount = rawPaidTerms > 0 ? Math.min(tenorMonths, rawPaidTerms) : tenorMonths;
    nextUnpaidPeriod = null;
  } else {
    const explicitRemaining =
      row.remaining_principal !== null && row.remaining_principal !== undefined
        ? Math.max(0, toIntLoanRupiah(row.remaining_principal, 0))
        : null;
    const explicitPaid = Math.max(0, toIntLoanRupiah(row.paid_principal, 0));
    const legacySisa =
      row.sisa_pinjaman !== null && row.sisa_pinjaman !== undefined
        ? Math.max(0, toIntLoanRupiah(row.sisa_pinjaman, 0))
        : null;

    if (
      explicitRemaining !== null &&
      (explicitRemaining > 0 || explicitPaid > 0 || paymentHistory.length > 0)
    ) {
      remainingPrincipal = explicitRemaining;
    } else if (legacySisa !== null && legacySisa > 0) {
      remainingPrincipal = legacySisa;
    } else {
      remainingPrincipal = principalAmount;
    }

    paidPrincipal =
      explicitPaid > 0 || remainingPrincipal === principalAmount
        ? explicitPaid
        : Math.max(0, principalAmount - remainingPrincipal);

    const rawPaidTerms = Math.trunc(Number(row.paid_terms_count ?? 0) || 0);
    if (rawPaidTerms > 0) {
      paidTermsCount = Math.min(tenorMonths, rawPaidTerms);
    } else if (paymentHistory.length > 0) {
      const paidTerms = new Set<number>();
      for (const entry of paymentHistory) {
        const start = Math.max(1, entry.from_term);
        const end = Math.min(tenorMonths, entry.to_term);
        for (let t = start; t <= end; t += 1) {
          paidTerms.add(t);
        }
      }
      paidTermsCount = paidTerms.size;
    } else if (monthlyInstallment > 0 && paidPrincipal > 0) {
      paidTermsCount = Math.min(tenorMonths, Math.floor(paidPrincipal / monthlyInstallment));
    } else {
      paidTermsCount = 0;
    }

    if (remainingPrincipal > 0) {
      const rawNext =
        typeof row.next_unpaid_period === 'string' ? row.next_unpaid_period.trim() : '';
      nextUnpaidPeriod = isValidPeriodKey(rawNext)
        ? rawNext
        : addMonthsToPeriod(firstDuePeriod, Math.min(Math.max(0, tenorMonths - 1), paidTermsCount));
    }
  }

  const finalStatus: 'ACTIVE' | 'PAID' =
    remainingPrincipal === 0 && principalAmount > 0 ? 'PAID' : normalizedStatus;
  const finalClosedAt =
    finalStatus === 'PAID'
      ? (resolvedClosedAt ??
          (typeof row.closed_at === 'string' && row.closed_at.trim()
            ? row.closed_at.trim()
            : lastEntryDate ?? approvalDate))
      : null;
  const finalClosedReason =
    finalStatus === 'PAID'
      ? (resolvedClosedReason ??
          (typeof row.closed_reason === 'string' && row.closed_reason.trim()
            ? row.closed_reason.trim()
            : 'LUNAS_NORMAL'))
      : null;

  return {
    id: row.id,
    member_id: row.member_id,
    loan_type_code: loanTypeCode,
    principal_amount: principalAmount,
    tenor_months: tenorMonths,
    approval_date: approvalDate,
    first_due_period: firstDuePeriod,
    monthly_installment: monthlyInstallment,
    last_installment_amount: lastInstallmentAmount,
    paid_terms_count: paidTermsCount,
    paid_principal: paidPrincipal,
    remaining_principal: remainingPrincipal,
    next_unpaid_period: nextUnpaidPeriod,
    status: finalStatus,
    closed_at: finalClosedAt,
    closed_reason: finalClosedReason,
    payment_history: paymentHistory,
    monthly_summary: monthlySummary,
    yearly_summary: yearlySummary,
  };
}
