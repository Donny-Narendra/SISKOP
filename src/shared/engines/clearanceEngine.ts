/**
 * Mesin Kliring Anggota Keluar — Pure Calculation Engine (3-Engine Architecture).
 *
 * Aturan Bisnis Terkunci:
 * - Seluruh aritmetika menggunakan integer Rupiah murni (tanpa desimal floating-point).
 * - Basis SHU tahun berjalan (simpanan modal & kontribusi usaha YTD) dibekukan SEBELUM
 *   penutupan/penolan saldo simpanan anggota.
 * - Waterfall defisit wajib memprioritaskan piutang bergulir dan pinjaman secara deterministik:
 *   1) BON_TOKO -> 2) DANA_TALANGAN -> 3) BAYAR_SENDIRI
 *   -> 4) Pinjaman Terjadwal Non-REGULER (approval_date ASC, id ASC)
 *   -> 5) Pinjaman Terjadwal REGULER (approval_date ASC, id ASC)
 * - Sisa tak tertutup (total_residual) wajib persis sama dengan Math.max(0, total_obligations - total_savings).
 */

export type ClearanceDeficitMode = 'PAY_NOW' | 'INSTALLMENT';

export type ClearanceSettlementType =
  | 'SURPLUS'
  | 'IMPAS'
  | 'DEFICIT_PAID'
  | 'DEFICIT_INSTALLMENT';

export type ClearancePosition = 'SURPLUS' | 'IMPAS' | 'DEFICIT';

export type ClearanceObligationSource = 'FLEXIBLE_CREDIT' | 'SCHEDULED_LOAN';

export interface FrozenShuBasisSavings {
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
  other: number;
  total: number;
  by_code: Record<string, number>;
}

export interface FrozenShuBasisUsaha {
  ytd_shopping: number;
  ytd_loan_margin: number;
  ytd_loan_principal_paid: number;
}

export interface ClearanceObligationItem {
  id: string;
  source: ClearanceObligationSource;
  credit_type?: string | null;
  loan_type_code?: string | null;
  approval_date?: string | null;
  label?: string | null;
  remaining_amount: number;
}

export interface ClearanceWaterfallAllocation {
  id: string;
  source: ClearanceObligationSource;
  credit_type: string | null;
  loan_type_code: string | null;
  approval_date: string | null;
  label: string | null;
  priority_rank: number;
  obligation_amount: number;
  allocated_offset: number;
  residual_uncovered: number;
}

export interface ClearanceWaterfallResult {
  total_savings_pool: number;
  total_obligations: number;
  total_allocated: number;
  total_residual: number;
  unallocated_savings: number;
  allocations: ClearanceWaterfallAllocation[];
}

export interface ClearancePreviewInput {
  deposits: Array<{ deposit_type_code: string; balance: number }>;
  loans: Array<{
    id: string;
    loan_type_code?: string | null;
    approval_date?: string | null;
    remaining_principal: number;
    label?: string | null;
  }>;
  flexible_credits: Array<{
    id: string;
    credit_type: string;
    opened_date?: string | null;
    remaining_balance: number;
    label?: string | null;
  }>;
  ytd_shopping: number;
  ytd_loan_margin: number;
  ytd_loan_principal_paid: number;
  deficit_mode?: ClearanceDeficitMode;
}

export interface ClearancePreviewResult {
  total_savings: number;
  total_loans: number;
  total_flexible_credits: number;
  total_obligations: number;
  selisih: number;
  abs_selisih: number;
  position: ClearancePosition;
  settlement_type: ClearanceSettlementType | null;
  shu_basis_savings: FrozenShuBasisSavings;
  shu_basis_usaha: FrozenShuBasisUsaha;
  waterfall_preview: ClearanceWaterfallResult | null;
}

function toIntClearanceRupiah(value: unknown, fallback = 0): number {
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

function toNonNegativeInt(value: unknown): number {
  return Math.max(0, toIntClearanceRupiah(value, 0));
}

/**
 * Menormalkan kode jenis simpanan ke kode kanonik kliring & SHU:
 * `SP` -> `POKOK`, `SW` -> `WAJIB`, `SB` -> `BELANJA`, `SL`/`SHR`/`THR`/`HARI_RAYA` -> `LEBARAN`.
 */
export function canonicalizeDepositTypeCode(rawCode?: string | null): string {
  const upper = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (upper === 'SP' || upper === 'POKOK') return 'POKOK';
  if (upper === 'SW' || upper === 'WAJIB') return 'WAJIB';
  if (upper === 'SB' || upper === 'BELANJA') return 'BELANJA';
  if (
    upper === 'SL' ||
    upper === 'SHR' ||
    upper === 'THR' ||
    upper === 'HARI_RAYA' ||
    upper === 'LEBARAN'
  ) {
    return 'LEBARAN';
  }
  return upper || 'OTHER';
}

/**
 * Membekukan komposisi saldo simpanan anggota sebelum penutupan rekening ke Rp 0
 * agar dasar modal SHU tahun berjalan tetap tersimpan akurat untuk perhitungan RAT.
 */
export function buildFrozenShuBasisSavings(
  deposits: Array<{ deposit_type_code: string; balance: number }>
): FrozenShuBasisSavings {
  let pokok = 0;
  let wajib = 0;
  let belanja = 0;
  let lebaran = 0;
  let other = 0;
  const byCode: Record<string, number> = {};

  for (const dep of deposits ?? []) {
    const code = canonicalizeDepositTypeCode(dep?.deposit_type_code);
    const amount = toNonNegativeInt(dep?.balance);

    byCode[code] = (byCode[code] ?? 0) + amount;

    if (code === 'POKOK') {
      pokok += amount;
    } else if (code === 'WAJIB') {
      wajib += amount;
    } else if (code === 'BELANJA') {
      belanja += amount;
    } else if (code === 'LEBARAN') {
      lebaran += amount;
    } else {
      other += amount;
    }
  }

  return {
    pokok,
    wajib,
    belanja,
    lebaran,
    other,
    total: pokok + wajib + belanja + lebaran + other,
    by_code: byCode,
  };
}

/**
 * Membekukan basis partisipasi usaha tahun berjalan anggota (belanja POS YTD,
 * margin pembiayaan barang YTD, dan pokok angsuran pinjaman YTD) dalam integer Rupiah >= 0.
 */
export function buildFrozenShuBasisUsaha(params: {
  ytd_shopping: number;
  ytd_loan_margin: number;
  ytd_loan_principal_paid: number;
}): FrozenShuBasisUsaha {
  return {
    ytd_shopping: toNonNegativeInt(params?.ytd_shopping),
    ytd_loan_margin: toNonNegativeInt(params?.ytd_loan_margin),
    ytd_loan_principal_paid: toNonNegativeInt(params?.ytd_loan_principal_paid),
  };
}

function getWaterfallPriorityRank(item: ClearanceObligationItem): number {
  if (item.source === 'FLEXIBLE_CREDIT') {
    const creditType = String(item.credit_type ?? '')
      .trim()
      .toUpperCase();
    if (creditType === 'BON_TOKO') return 1;
    if (creditType === 'DANA_TALANGAN') return 2;
    if (creditType === 'BAYAR_SENDIRI') return 3;
    return 6;
  }

  const loanTypeCode = String(item.loan_type_code ?? '')
    .trim()
    .toUpperCase();
  return loanTypeCode === '' || loanTypeCode === 'REGULER' || loanTypeCode === 'GAJISIPA'
    ? 5
    : 4;
}

function compareAscii(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Mengalokasikan total simpanan anggota secara deterministik terhadap seluruh kewajiban:
 * 1) FLEXIBLE_CREDIT: BON_TOKO
 * 2) FLEXIBLE_CREDIT: DANA_TALANGAN
 * 3) FLEXIBLE_CREDIT: BAYAR_SENDIRI
 * 4) SCHEDULED_LOAN: Non-REGULER (approval_date ASC, id ASC)
 * 5) SCHEDULED_LOAN: REGULER (approval_date ASC, id ASC)
 */
export function allocateDeficitWaterfall(
  totalSavings: number,
  obligations: ClearanceObligationItem[]
): ClearanceWaterfallResult {
  const totalSavingsPool = toNonNegativeInt(totalSavings);

  const sorted = [...(obligations ?? [])].sort((a, b) => {
    const rankA = getWaterfallPriorityRank(a);
    const rankB = getWaterfallPriorityRank(b);
    if (rankA !== rankB) return rankA - rankB;

    const dateA =
      typeof a.approval_date === 'string' && a.approval_date.trim()
        ? a.approval_date.trim().slice(0, 10)
        : '9999-12-31';
    const dateB =
      typeof b.approval_date === 'string' && b.approval_date.trim()
        ? b.approval_date.trim().slice(0, 10)
        : '9999-12-31';
    if (dateA !== dateB) return compareAscii(dateA, dateB);

    return compareAscii(String(a.id ?? ''), String(b.id ?? ''));
  });

  let remainingPool = totalSavingsPool;
  let totalObligations = 0;
  let totalAllocated = 0;
  let totalResidual = 0;

  const allocations: ClearanceWaterfallAllocation[] = [];

  for (const item of sorted) {
    const obligationAmount = toNonNegativeInt(item.remaining_amount);
    const allocatedOffset = Math.min(remainingPool, obligationAmount);
    const residualUncovered = obligationAmount - allocatedOffset;

    remainingPool -= allocatedOffset;
    totalObligations += obligationAmount;
    totalAllocated += allocatedOffset;
    totalResidual += residualUncovered;

    const normalizedCreditType =
      item.source === 'FLEXIBLE_CREDIT'
        ? String(item.credit_type ?? '').trim().toUpperCase() || null
        : null;
    const normalizedLoanType =
      item.source === 'SCHEDULED_LOAN'
        ? String(item.loan_type_code ?? '').trim().toUpperCase() || 'REGULER'
        : null;

    allocations.push({
      id: String(item.id ?? ''),
      source: item.source,
      credit_type: normalizedCreditType,
      loan_type_code: normalizedLoanType,
      approval_date:
        typeof item.approval_date === 'string' && item.approval_date.trim()
          ? item.approval_date.trim().slice(0, 10)
          : null,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : null,
      priority_rank: getWaterfallPriorityRank(item),
      obligation_amount: obligationAmount,
      allocated_offset: allocatedOffset,
      residual_uncovered: residualUncovered,
    });
  }

  const expectedResidual = Math.max(0, totalObligations - totalSavingsPool);
  if (totalResidual !== expectedResidual || totalAllocated + totalResidual !== totalObligations) {
    throw new Error(
      `Ketidakkonsistenan waterfall kliring: allocated=${totalAllocated}, residual=${totalResidual}, obligations=${totalObligations}, savings=${totalSavingsPool}`
    );
  }

  return {
    total_savings_pool: totalSavingsPool,
    total_obligations: totalObligations,
    total_allocated: totalAllocated,
    total_residual: totalResidual,
    unallocated_savings: remainingPool,
    allocations,
  };
}

/**
 * Mengklasifikasikan jenis penyelesaian kliring berdasarkan `selisih = total_savings - total_obligations`
 * dan mode penyelesaian defisit (`PAY_NOW` | `INSTALLMENT`).
 */
export function classifySettlementType(
  selisih: number,
  deficitMode?: ClearanceDeficitMode
): ClearanceSettlementType {
  const net = toIntClearanceRupiah(selisih, 0);
  if (net > 0) return 'SURPLUS';
  if (net === 0) return 'IMPAS';

  if (deficitMode === 'PAY_NOW') return 'DEFICIT_PAID';
  if (deficitMode === 'INSTALLMENT') return 'DEFICIT_INSTALLMENT';

  throw new Error(
    'Mode penyelesaian defisit (PAY_NOW atau INSTALLMENT) wajib dipilih ketika kewajiban melebihi simpanan.'
  );
}

/**
 * Menghitung ringkasan pratinjau kliring 3 mesin beserta basis SHU terbekukan dan
 * alokasi waterfall apabila posisi defisit (`selisih < 0`).
 */
export function computeClearancePreview(
  input: ClearancePreviewInput
): ClearancePreviewResult {
  const shuBasisSavings = buildFrozenShuBasisSavings(input.deposits ?? []);
  const shuBasisUsaha = buildFrozenShuBasisUsaha({
    ytd_shopping: input.ytd_shopping,
    ytd_loan_margin: input.ytd_loan_margin,
    ytd_loan_principal_paid: input.ytd_loan_principal_paid,
  });

  const totalSavings = shuBasisSavings.total;

  let totalLoans = 0;
  const obligations: ClearanceObligationItem[] = [];

  for (const loan of input.loans ?? []) {
    const rem = toNonNegativeInt(loan.remaining_principal);
    totalLoans += rem;
    if (rem > 0) {
      obligations.push({
        id: String(loan.id),
        source: 'SCHEDULED_LOAN',
        loan_type_code: loan.loan_type_code ?? 'REGULER',
        approval_date: loan.approval_date ?? null,
        label: loan.label ?? null,
        remaining_amount: rem,
      });
    }
  }

  let totalFlexibleCredits = 0;
  for (const fc of input.flexible_credits ?? []) {
    const rem = toNonNegativeInt(fc.remaining_balance);
    totalFlexibleCredits += rem;
    if (rem > 0) {
      obligations.push({
        id: String(fc.id),
        source: 'FLEXIBLE_CREDIT',
        credit_type: fc.credit_type,
        approval_date: fc.opened_date ?? null,
        label: fc.label ?? null,
        remaining_amount: rem,
      });
    }
  }

  const totalObligations = totalLoans + totalFlexibleCredits;
  const selisih = totalSavings - totalObligations;
  const absSelisih = Math.abs(selisih);
  const position: ClearancePosition =
    selisih > 0 ? 'SURPLUS' : selisih === 0 ? 'IMPAS' : 'DEFICIT';

  let settlementType: ClearanceSettlementType | null = null;
  if (selisih > 0) {
    settlementType = 'SURPLUS';
  } else if (selisih === 0) {
    settlementType = 'IMPAS';
  } else if (input.deficit_mode === 'PAY_NOW' || input.deficit_mode === 'INSTALLMENT') {
    settlementType = classifySettlementType(selisih, input.deficit_mode);
  }

  const waterfallPreview =
    selisih < 0 ? allocateDeficitWaterfall(totalSavings, obligations) : null;

  return {
    total_savings: totalSavings,
    total_loans: totalLoans,
    total_flexible_credits: totalFlexibleCredits,
    total_obligations: totalObligations,
    selisih,
    abs_selisih: absSelisih,
    position,
    settlement_type: settlementType,
    shu_basis_savings: shuBasisSavings,
    shu_basis_usaha: shuBasisUsaha,
    waterfall_preview: waterfallPreview,
  };
}
