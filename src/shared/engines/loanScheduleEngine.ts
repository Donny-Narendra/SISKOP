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

  return rows;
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
