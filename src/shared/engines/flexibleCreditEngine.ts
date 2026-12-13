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

export interface FlexibleCreditAdditionEntry {
  date: string; // YYYY-MM-DD
  period: string; // YYYY-MM
  amount: number; // INTEGER > 0
  due_date: string; // YYYY-MM-DD (input manual)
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

function assertIsoDate(value: string, label: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) {
    throw new Error(`${label} harus berformat YYYY-MM-DD: ${value}`);
  }
}

/**
 * Merekalkulasi seluruh angka agregat, nomor urut Angsuran ke-n, status siklus,
 * serta estafet monthly_summary & yearly_summary dari daftar additions & installments.
 */
export function rebuildFlexibleCreditSummaries(
  credit: FlexibleCreditEngineState
): FlexibleCreditEngineState {
  const additions = [...credit.additions].sort((a, b) => a.date.localeCompare(b.date));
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

  const balanceAfterByIdx = new Map<number, number>();
  const periodTotals = new Map<string, { added: number; paid: number }>();

  let running = 0;
  for (const ev of events) {
    const bucket = periodTotals.get(ev.period) ?? { added: 0, paid: 0 };
    if (ev.kind === 'ADD') {
      running += ev.amount;
      bucket.added += ev.amount;
    } else {
      running = Math.max(0, running - ev.amount);
      bucket.paid += ev.amount;
      balanceAfterByIdx.set(ev.idx, running);
    }
    periodTotals.set(ev.period, bucket);
  }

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

  const latestAddition = additions[additions.length - 1];
  const latestInstallment = normalizedInstallments[normalizedInstallments.length - 1];
  const status: 'ACTIVE' | 'PAID' = remainingBalance === 0 ? 'PAID' : 'ACTIVE';

  return {
    ...credit,
    opened_date: additions[0]?.date ?? credit.opened_date,
    last_addition_date: latestAddition?.date ?? credit.last_addition_date,
    due_date: latestAddition?.due_date ?? credit.due_date,
    total_principal_accumulated: totalPrincipal,
    total_paid: totalPaid,
    remaining_balance: remainingBalance,
    addition_count: additions.length,
    installment_count: normalizedInstallments.length,
    status,
    closed_at: status === 'PAID' ? (credit.closed_at ?? latestInstallment?.date ?? null) : null,
    additions,
    installments: normalizedInstallments,
    monthly_summary: monthlySummary,
    yearly_summary: yearlySummary,
  };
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
    date: input.opened_date,
    period: input.opened_date.slice(0, 7),
    amount: input.initial_amount,
    due_date: input.due_date,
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

  const isOverdue = input.transactionDate > credit.due_date && credit.remaining_balance > 0;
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
    date: input.transactionDate,
    period: input.transactionDate.slice(0, 7),
    amount: input.amount,
    due_date: input.dueDate,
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
