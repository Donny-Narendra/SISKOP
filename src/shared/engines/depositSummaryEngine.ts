import { markDataOrigin } from '../../utils/dataOrigin';

/**
 * Mesin 2 — Pure Calculation Engine untuk Simpanan Anggota ("1 Baris + JSON").
 *
 * Aturan Bisnis Terkunci:
 * - 1 baris per (member_id, deposit_type_code): POKOK, WAJIB, BELANJA, LEBARAN, dll.
 * - usage_mode:
 *   - TIDAK_DITARIK (POKOK, WAJIB)
 *   - KHUSUS_BELANJA_POS (BELANJA — pemakaian POS menurunkan saldo tanpa merusak status kepatuhan paid: true)
 *   - PENCAIRAN_MASSAL (LEBARAN — pencairan massal selalu 100% saldo terkumpul sehingga kembali ke Rp 0,
 *     mendukung cancel pencairan yang memulihkan saldo persis)
 * - Mendukung "cancel pembayaran" (bukan "gagal debet") untuk pembatalan setoran batch.
 * - Menyimpan estafet monthly_summary_json (in, out, end_bal, paid) & yearly_summary_json.
 */

export type DepositUsageMode = 'TIDAK_DITARIK' | 'KHUSUS_BELANJA_POS' | 'PENCAIRAN_MASSAL';

export const VALID_DEPOSIT_USAGE_MODES: readonly DepositUsageMode[] = [
  'TIDAK_DITARIK',
  'KHUSUS_BELANJA_POS',
  'PENCAIRAN_MASSAL',
] as const;

const VALID_DEPOSIT_USAGE_MODE_SET: ReadonlySet<string> = new Set(VALID_DEPOSIT_USAGE_MODES);

/**
 * Memvalidasi apakah nilai merupakan `DepositUsageMode` yang sah.
 */
export function isValidDepositUsageMode(value: unknown): value is DepositUsageMode {
  return (
    typeof value === 'string' &&
    VALID_DEPOSIT_USAGE_MODE_SET.has(value.trim().toUpperCase())
  );
}

/**
 * Menyelesaikan `usage_mode` simpanan secara aman:
 * - Jika `explicitMode` valid ('TIDAK_DITARIK' | 'KHUSUS_BELANJA_POS' | 'PENCAIRAN_MASSAL'), pakai nilai tersebut.
 * - Jika tidak, infer dari `code`: BELANJA/SB -> KHUSUS_BELANJA_POS, LEBARAN/SL/SHR -> PENCAIRAN_MASSAL,
 *   selainnya -> TIDAK_DITARIK.
 */
export function inferDepositUsageMode(
  code?: string | null,
  explicitMode?: string | null
): DepositUsageMode {
  if (typeof explicitMode === 'string') {
    const normalizedMode = explicitMode.trim().toUpperCase();
    if (VALID_DEPOSIT_USAGE_MODE_SET.has(normalizedMode)) {
      return normalizedMode as DepositUsageMode;
    }
  }

  const normalizedCode = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (normalizedCode === 'BELANJA' || normalizedCode === 'SB') {
    return 'KHUSUS_BELANJA_POS';
  }
  if (
    normalizedCode === 'LEBARAN' ||
    normalizedCode === 'SL' ||
    normalizedCode === 'SHR'
  ) {
    return 'PENCAIRAN_MASSAL';
  }
  return 'TIDAK_DITARIK';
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
 * Parser aman untuk `member_deposits.monthly_summary_json` -> Record<YYYY-MM, DepositMonthlySummaryBucket>.
 */
export function parseDepositSummaryJson(
  raw: unknown
): Record<string, DepositMonthlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, DepositMonthlySummaryBucket> = {};
  for (const [periodKey, value] of Object.entries(parsed)) {
    const trimmedKey = periodKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    const amountIn = Math.max(0, Math.trunc(Number(rawBucket.in ?? 0)) || 0);
    const amountOut = Math.max(0, Math.trunc(Number(rawBucket.out ?? 0)) || 0);
    const endBal = Math.trunc(Number(rawBucket.end_bal ?? 0)) || 0;
    const paid = Boolean(rawBucket.paid);

    const bucket: DepositMonthlySummaryBucket = {
      in: amountIn,
      out: amountOut,
      end_bal: endBal,
      paid,
    };

    if (Array.isArray(rawBucket.refs)) {
      const refs = rawBucket.refs
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .map((r) => r.trim());
      if (refs.length > 0) {
        bucket.refs = refs;
      }
    }

    result[trimmedKey] = bucket;
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

/**
 * Parser aman untuk `member_deposits.yearly_summary_json` -> Record<YYYY, DepositYearlySummaryBucket>.
 */
export function parseDepositYearlySummaryJson(
  raw: unknown
): Record<string, DepositYearlySummaryBucket> {
  const parsed = parseJsonObjectSafe(raw);
  if (!parsed) return markDataOrigin({}, 'VIRTUAL_COMPUTED');

  const result: Record<string, DepositYearlySummaryBucket> = {};
  for (const [yearKey, value] of Object.entries(parsed)) {
    const trimmedKey = yearKey.trim();
    if (!trimmedKey || !value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    const rawBucket = value as Record<string, unknown>;
    result[trimmedKey] = {
      in: Math.max(0, Math.trunc(Number(rawBucket.in ?? 0)) || 0),
      out: Math.max(0, Math.trunc(Number(rawBucket.out ?? 0)) || 0),
      end_bal: Math.trunc(Number(rawBucket.end_bal ?? 0)) || 0,
      paid_months: Math.max(0, Math.trunc(Number(rawBucket.paid_months ?? 0)) || 0),
    };
  }
  return markDataOrigin(result, 'VIRTUAL_COMPUTED', { deep: true });
}

export interface DepositMonthlySummaryBucket {
  in: number;
  out: number;
  end_bal: number;
  paid: boolean;
  refs?: string[];
}

export interface DepositYearlySummaryBucket {
  in: number;
  out: number;
  end_bal: number;
  paid_months: number;
}

export interface DepositEngineState {
  id: string;
  member_id: string;
  deposit_type_code: string;
  usage_mode: DepositUsageMode;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: 'ACTIVE' | 'CLOSED';
  monthly_summary: Record<string, DepositMonthlySummaryBucket>;
  yearly_summary: Record<string, DepositYearlySummaryBucket>;
}

export interface ApplyDepositInInput {
  amount: number;
  periodKey: string; // YYYY-MM
  ref?: string;
  marksCompliancePaid?: boolean;
}

export interface CancelDepositPaymentInput {
  periodKey: string; // YYYY-MM
  amount: number;
  ref?: string;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} harus berupa bilangan bulat positif.`);
  }
}

function assertValidPeriodKey(periodKey: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey)) {
    throw new Error(`Format periode tidak valid (harus YYYY-MM): ${periodKey}`);
  }
}

function assertValidIsoDate(dateStr: string, label = 'Tanggal'): string {
  const trimmed = typeof dateStr === 'string' ? dateStr.trim() : '';
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(trimmed)) {
    throw new Error(`${label} harus berformat YYYY-MM-DD: ${String(dateStr ?? '')}`);
  }
  const [y, m, d] = trimmed.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    throw new Error(`${label} bukan tanggal kalender yang valid: ${trimmed}`);
  }
  return trimmed;
}

/**
 * Merekalkulasi estafet `end_bal` bulanan secara kronologis, total_in_all_time,
 * total_out_all_time, balance akhir, last_paid_period, dan yearly_summary.
 */
export function rebuildDepositSummaries(
  deposit: DepositEngineState
): DepositEngineState {
  const sortedPeriods = Object.keys(deposit.monthly_summary).sort();

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {};
  const nextYearly: Record<string, DepositYearlySummaryBucket> = {};

  let runningBalance = 0;
  let totalIn = 0;
  let totalOut = 0;
  let lastPaidPeriod: string | null = null;

  for (const periodKey of sortedPeriods) {
    const raw = deposit.monthly_summary[periodKey]!;
    const amountIn = Math.max(0, Math.trunc(raw.in));
    const amountOut = Math.max(0, Math.trunc(raw.out));
    const isPaid = Boolean(raw.paid);

    runningBalance += amountIn - amountOut;
    totalIn += amountIn;
    totalOut += amountOut;

    if (isPaid) {
      lastPaidPeriod = periodKey;
    }

    const bucket: DepositMonthlySummaryBucket = {
      in: amountIn,
      out: amountOut,
      end_bal: runningBalance,
      paid: isPaid,
    };
    if (raw.refs && raw.refs.length > 0) {
      bucket.refs = [...raw.refs];
    }
    nextMonthly[periodKey] = bucket;

    const yearKey = periodKey.slice(0, 4);
    const yBucket = nextYearly[yearKey] ?? {
      in: 0,
      out: 0,
      end_bal: runningBalance,
      paid_months: 0,
    };
    yBucket.in += amountIn;
    yBucket.out += amountOut;
    yBucket.end_bal = runningBalance;
    if (isPaid) {
      yBucket.paid_months += 1;
    }
    nextYearly[yearKey] = yBucket;
  }

  return markDataOrigin(
    {
      ...deposit,
      balance: runningBalance,
      total_in_all_time: totalIn,
      total_out_all_time: totalOut,
      last_paid_period: lastPaidPeriod,
      monthly_summary: nextMonthly,
      yearly_summary: nextYearly,
    },
    'VIRTUAL_COMPUTED',
    { deep: true }
  );
}

/**
 * Membuat state awal baris simpanan anggota (1 baris per member_id + deposit_type_code).
 */
export function createDepositEngineState(input: {
  id: string;
  member_id: string;
  deposit_type_code: string;
  usage_mode: DepositUsageMode;
  custom_monthly_rate?: number | null;
}): DepositEngineState {
  return {
    id: input.id,
    member_id: input.member_id,
    deposit_type_code: input.deposit_type_code,
    usage_mode: input.usage_mode,
    balance: 0,
    total_in_all_time: 0,
    total_out_all_time: 0,
    last_paid_period: null,
    custom_monthly_rate: input.custom_monthly_rate ?? null,
    status: 'ACTIVE',
    monthly_summary: {},
    yearly_summary: {},
  };
}

/**
 * Mencatat setoran masuk simpanan pada periode tertentu dan menandai kepatuhan bulanan.
 */
export function applyDepositIn(
  deposit: DepositEngineState,
  input: ApplyDepositInInput
): DepositEngineState {
  if (deposit.status !== 'ACTIVE') {
    throw new Error(`Rekening simpanan ${deposit.deposit_type_code} tidak aktif.`);
  }
  assertPositiveInteger(input.amount, 'Nominal setoran');
  assertValidPeriodKey(input.periodKey);

  const existing = deposit.monthly_summary[input.periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: deposit.balance,
    paid: false,
    refs: [],
  };

  const refs = existing.refs ? [...existing.refs] : [];
  if (input.ref) {
    refs.push(input.ref);
  }

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [input.periodKey]: {
      in: existing.in + input.amount,
      out: existing.out,
      end_bal: existing.end_bal,
      paid: input.marksCompliancePaid === false ? existing.paid : true,
      ...(refs.length > 0 ? { refs } : {}),
    },
  };

  return rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });
}

/**
 * Cancel pembayaran setoran (bukan "gagal debet"):
 * Mengurangi `in` pada periode terkait, menghapus `ref`, mengubah `paid` menjadi false
 * jika tidak ada lagi setoran masuk di bulan tersebut, lalu merambatkan ulang `end_bal`.
 */
export function cancelDepositPayment(
  deposit: DepositEngineState,
  input: CancelDepositPaymentInput
): DepositEngineState {
  assertPositiveInteger(input.amount, 'Nominal cancel pembayaran');
  assertValidPeriodKey(input.periodKey);

  const existing = deposit.monthly_summary[input.periodKey];
  if (!existing) {
    throw new Error(`Periode ${input.periodKey} tidak ditemukan pada simpanan ${deposit.deposit_type_code}.`);
  }
  if (input.amount > existing.in) {
    throw new Error(
      `Nominal cancel pembayaran (${input.amount}) melebihi total setoran masuk periode ${input.periodKey} (${existing.in}).`
    );
  }
  if (input.amount > deposit.balance) {
    throw new Error(
      `Cancel pembayaran (${input.amount}) akan menyebabkan saldo negatif (saldo saat ini: ${deposit.balance}).`
    );
  }

  const nextIn = existing.in - input.amount;
  const nextRefs = existing.refs
    ? input.ref
      ? existing.refs.filter((r) => r !== input.ref)
      : [...existing.refs]
    : [];

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [input.periodKey]: {
      in: nextIn,
      out: existing.out,
      end_bal: existing.end_bal,
      paid: nextIn > 0 ? existing.paid : false,
      ...(nextRefs.length > 0 ? { refs: nextRefs } : {}),
    },
  };

  return rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });
}

/**
 * Pemakaian Simpanan Belanja pada Kasir POS (`KHUSUS_BELANJA_POS`).
 * Menurunkan `balance`, menambah `out`, dan menghitung ulang `end_bal`
 * TANPA merusak status `paid: true` kepatuhan bulan tersebut.
 */
export function applyPosBelanjaSpend(
  deposit: DepositEngineState,
  amount: number,
  periodKey: string,
  ref?: string
): DepositEngineState {
  if (deposit.status !== 'ACTIVE') {
    throw new Error(`Rekening simpanan ${deposit.deposit_type_code} tidak aktif.`);
  }
  if (deposit.usage_mode !== 'KHUSUS_BELANJA_POS') {
    throw new Error(
      `Simpanan ${deposit.deposit_type_code} bukan bertipe KHUSUS_BELANJA_POS.`
    );
  }
  assertPositiveInteger(amount, 'Nominal belanja POS');
  assertValidPeriodKey(periodKey);

  if (amount > deposit.balance) {
    throw new Error(
      `Saldo Simpanan Belanja tidak mencukupi (dibutuhkan: ${amount}, saldo: ${deposit.balance}).`
    );
  }

  const existing = deposit.monthly_summary[periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: deposit.balance,
    paid: false,
    refs: [],
  };

  const refs = existing.refs ? [...existing.refs] : [];
  if (ref) {
    refs.push(ref);
  }

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [periodKey]: {
      in: existing.in,
      out: existing.out + amount,
      end_bal: existing.end_bal,
      paid: existing.paid, // status kepatuhan tidak rusak meski saldo habis ke Rp 0
      ...(refs.length > 0 ? { refs } : {}),
    },
  };

  return rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });
}

/**
 * Pencairan Massal Simpanan Lebaran (`PENCAIRAN_MASSAL`):
 * Selalu mencairkan 100% saldo terkumpul sehingga `balance` kembali tepat ke Rp 0.
 */
export function applyLebaranMassPayout(
  deposit: DepositEngineState,
  periodKey: string,
  payoutDate: string,
  ref: string
): {
  nextState: DepositEngineState;
  payoutAmount: number;
  payoutDate: string;
  ref: string;
} {
  if (deposit.status !== 'ACTIVE') {
    throw new Error(`Rekening simpanan ${deposit.deposit_type_code} tidak aktif.`);
  }
  if (deposit.usage_mode !== 'PENCAIRAN_MASSAL') {
    throw new Error(
      `Simpanan ${deposit.deposit_type_code} bukan bertipe PENCAIRAN_MASSAL.`
    );
  }
  assertValidPeriodKey(periodKey);
  if (deposit.balance <= 0) {
    throw new Error(`Saldo Simpanan ${deposit.deposit_type_code} adalah Rp 0; tidak ada saldo untuk dicairkan.`);
  }

  const payoutAmount = deposit.balance;
  const existing = deposit.monthly_summary[periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: deposit.balance,
    paid: false,
    refs: [],
  };

  const refs = existing.refs ? [...existing.refs, ref] : [ref];
  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [periodKey]: {
      in: existing.in,
      out: existing.out + payoutAmount,
      end_bal: 0,
      paid: existing.paid,
      refs,
    },
  };

  const nextState = rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });

  return { nextState, payoutAmount, payoutDate, ref };
}

/**
 * Cancel Pencairan Massal Lebaran:
 * Memulihkan saldo persis seperti sebelum pencairan dan menyusun ulang estafet bulanan/tahunan.
 */
export function cancelLebaranPayout(
  deposit: DepositEngineState,
  periodKey: string,
  payoutAmount: number,
  ref: string
): DepositEngineState {
  if (deposit.usage_mode !== 'PENCAIRAN_MASSAL') {
    throw new Error(
      `Simpanan ${deposit.deposit_type_code} bukan bertipe PENCAIRAN_MASSAL.`
    );
  }
  assertPositiveInteger(payoutAmount, 'Nominal cancel pencairan');
  assertValidPeriodKey(periodKey);

  const existing = deposit.monthly_summary[periodKey];
  if (!existing) {
    throw new Error(`Periode pencairan ${periodKey} tidak ditemukan.`);
  }
  if (payoutAmount > existing.out) {
    throw new Error(
      `Nominal cancel pencairan (${payoutAmount}) melebihi total pencairan periode ${periodKey} (${existing.out}).`
    );
  }

  const nextRefs = existing.refs ? existing.refs.filter((r) => r !== ref) : [];
  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [periodKey]: {
      in: existing.in,
      out: existing.out - payoutAmount,
      end_bal: existing.end_bal,
      paid: existing.paid,
      ...(nextRefs.length > 0 ? { refs: nextRefs } : {}),
    },
  };

  return rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });
}

/**
 * Penarikan tunai/reguler simpanan (non-POS):
 * - Menolak rekening yang tidak ACTIVE.
 * - Menolak usage_mode TIDAK_DITARIK (POKOK, WAJIB) & KHUSUS_BELANJA_POS (BELANJA).
 * - Menambahkan nominal penarikan ke `monthly_summary[periodKey].out`, menjaga flag `paid`,
 *   menambahkan `ref`, lalu menyusun ulang estafet bulanan/tahunan.
 */
export function applyDepositWithdrawal(
  deposit: DepositEngineState,
  amount: number,
  periodKey: string,
  ref?: string
): DepositEngineState {
  if (deposit.status !== 'ACTIVE') {
    throw new Error(`Rekening simpanan ${deposit.deposit_type_code} tidak aktif.`);
  }
  if (deposit.usage_mode === 'KHUSUS_BELANJA_POS') {
    throw new Error(
      `Simpanan ${deposit.deposit_type_code} hanya dapat digunakan untuk belanja di Kasir POS (dilarang tarik tunai reguler).`
    );
  }
  if (deposit.usage_mode === 'TIDAK_DITARIK') {
    throw new Error(
      `Jenis simpanan ${deposit.deposit_type_code} tidak dapat ditarik secara reguler.`
    );
  }
  assertPositiveInteger(amount, 'Nominal penarikan');
  assertValidPeriodKey(periodKey);

  if (amount > deposit.balance) {
    throw new Error(
      `Saldo Simpanan ${deposit.deposit_type_code} tidak mencukupi (dibutuhkan: ${amount}, saldo: ${deposit.balance}).`
    );
  }

  const existing = deposit.monthly_summary[periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: deposit.balance,
    paid: false,
    refs: [],
  };

  const refs = existing.refs ? [...existing.refs] : [];
  if (ref) {
    refs.push(ref);
  }

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [periodKey]: {
      in: existing.in,
      out: existing.out + amount,
      end_bal: existing.end_bal,
      paid: existing.paid,
      ...(refs.length > 0 ? { refs } : {}),
    },
  };

  return rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });
}

/**
 * Penutupan penuh rekening simpanan pada Kliring Pengunduran Diri Anggota.
 * Berbeda dari `applyDepositWithdrawal`, fungsi ini mengosongkan 100% saldo
 * tanpa terhalang `usage_mode` (`TIDAK_DITARIK` / `KHUSUS_BELANJA_POS` / `PENCAIRAN_MASSAL`)
 * dan menutup status rekening menjadi `'CLOSED'`.
 */
export function applyDepositClearanceCloseout(
  deposit: DepositEngineState,
  settlementDate: string,
  ref?: string
): { nextState: DepositEngineState; closedAmount: number } {
  const cleanDate = assertValidIsoDate(settlementDate, 'Tanggal kliring');
  const periodKey = cleanDate.slice(0, 7);
  assertValidPeriodKey(periodKey);

  const closedAmount = Math.max(0, Math.trunc(Number(deposit.balance) || 0));
  if (closedAmount === 0) {
    return {
      nextState: {
        ...deposit,
        balance: 0,
        status: 'CLOSED',
      },
      closedAmount: 0,
    };
  }

  const existing = deposit.monthly_summary[periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: closedAmount,
    paid: false,
    refs: [],
  };

  const refs = existing.refs ? [...existing.refs] : [];
  const cleanRef = typeof ref === 'string' ? ref.trim() : '';
  if (cleanRef) {
    refs.push(cleanRef);
  }

  const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {
    ...deposit.monthly_summary,
    [periodKey]: {
      in: existing.in,
      out: existing.out + closedAmount,
      end_bal: existing.end_bal,
      paid: existing.paid,
      ...(refs.length > 0 ? { refs } : {}),
    },
  };

  const rebuilt = rebuildDepositSummaries({
    ...deposit,
    monthly_summary: nextMonthly,
  });

  return {
    nextState: {
      ...rebuilt,
      balance: 0,
      status: 'CLOSED',
    },
    closedAmount,
  };
}
