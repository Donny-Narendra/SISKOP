import {
  allocateDeficitWaterfall,
  buildFrozenShuBasisSavings,
  buildFrozenShuBasisUsaha,
  classifySettlementType,
  computeClearancePreview,
  type ClearanceDeficitMode,
  type ClearancePosition,
  type ClearanceSettlementType,
  type ClearanceWaterfallResult,
  type FrozenShuBasisSavings,
  type FrozenShuBasisUsaha,
} from '../../src/shared/engines/clearanceEngine';
import {
  applyDepositClearanceCloseout,
  type DepositEngineState,
} from '../../src/shared/engines/depositSummaryEngine';
import {
  applyFlexibleCreditInstallment,
  createFlexibleCreditCycle,
  isFlexibleCreditOverdue,
  type FlexibleCreditEngineState,
} from '../../src/shared/engines/flexibleCreditEngine';
import {
  applyTopUpOrClearanceSettlement,
  isValidIsoDate,
  isValidPeriodKey,
  type LoanEngineState,
} from '../../src/shared/engines/loanScheduleEngine';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from './d1Helpers';
import { safeRecalculateDashboardMetrics } from './dashboardMetrics';
import {
  buildUpdateMemberDepositEngineStmt,
  hydrateDepositEngineState,
  type MemberDepositEngineRow,
} from './depositEngineD1';
import { buildMarkFiscalMonthDirtyStmt } from './fiscalMonthlySummary';
import {
  buildInsertFlexibleCreditStmt,
  buildUpdateFlexibleCreditEngineStmt,
  hydrateFlexibleCreditFromRow,
  listMemberActiveFlexibleCredits,
  type FlexibleCreditD1Row,
} from './flexibleCreditEngineD1';
import {
  buildUpdateLoanEngineStmt,
  hydrateLoanEngineState,
  type LoanD1Row,
} from './loanEngineD1';
import { bumpSyncVersionStmt } from './syncVersion';

export class ClearanceHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ClearanceHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ClearanceMemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tgl_awal_anggota: string | null;
  tgl_keluar_anggota: string | null;
  updated_at?: string | null;
}

interface ClearanceMemberDepositRow extends MemberDepositEngineRow {
  deposit_type_id: string;
  deposit_type_name: string | null;
  can_be_withdrawn: number | null;
  dt_is_active: number | null;
  updated_at?: string | null;
}

interface ClearanceSalesRow {
  id: string;
  total_amount: number | string | null;
  sale_status: string | null;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  created_at: string | null;
}

export interface ClearancePreviewDepositItem {
  id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  deposit_type_name: string;
  usage_mode: DepositEngineState['usage_mode'];
  balance: number;
  status: 'ACTIVE' | 'CLOSED';
  can_be_withdrawn: boolean;
  state: DepositEngineState;
}

export interface ClearancePreviewLoanItem {
  id: string;
  loan_number: string | null;
  loan_type_code: string;
  loan_type_name: string | null;
  approval_date: string;
  principal_amount: number;
  paid_principal: number;
  remaining_principal: number;
  tenor_months: number;
  paid_terms_count: number;
  next_unpaid_period: string | null;
  purpose: string | null;
  state: LoanEngineState;
  row_updated_at: string | null;
}

export interface ClearancePreviewFlexibleCreditItem {
  id: string;
  credit_type: FlexibleCreditEngineState['credit_type'];
  opened_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  is_overdue: boolean;
  state: FlexibleCreditEngineState;
  row_updated_at: string | null;
}

export interface Member3EngineClearancePreview {
  member: ClearanceMemberRow;
  as_of_date: string;
  clearance_year: number;
  already_cleared: boolean;
  deposits: ClearancePreviewDepositItem[];
  loans: ClearancePreviewLoanItem[];
  flexible_credits: ClearancePreviewFlexibleCreditItem[];
  total_savings: number;
  total_loans: number;
  total_flexible_credits: number;
  total_obligations: number;
  selisih: number;
  abs_selisih: number;
  position: ClearancePosition;
  shu_eligible_year: number;
  shu_basis_savings: FrozenShuBasisSavings;
  shu_basis_usaha: FrozenShuBasisUsaha;
  estimated_shu_note: string;
  waterfall_preview: ClearanceWaterfallResult | null;
}

export interface ExecuteMemberClearanceParams {
  memberId: string;
  settlementDate?: string | null;
  deficitMode?: ClearanceDeficitMode | null;
  dueDate?: string | null;
  paymentMethod?: string | null;
  notes?: string | null;
  processedBy?: string | null;
  settlementRef?: string | null;
}

export interface ExecuteMemberClearanceResult {
  success: true;
  settlement: {
    id: string;
    settlement_ref: string;
    member_id: string;
    settlement_date: string;
    settlement_type: ClearanceSettlementType;
    total_savings: number;
    total_loans: number;
    total_flexible_credits: number;
    total_obligations: number;
    net_amount: number;
    abs_net_amount: number;
    residual_credit_id: string | null;
    shu_eligible_year: number;
    shu_status: 'PENDING_RAT';
    shu_basis_savings: FrozenShuBasisSavings;
    shu_basis_usaha: FrozenShuBasisUsaha;
    payment_method: string;
    notes: string;
    processed_by: string | null;
  };
  settlement_type: ClearanceSettlementType;
  membership_status: 'RESIGNED' | 'RESIGNED_DEBT';
  member_status_legacy: 'nonaktif';
  residual_credit_id: string | null;
  sisa_kliring_cycle: FlexibleCreditEngineState | null;
  cash_flow_recorded: boolean;
  cash_flow_direction: 'in' | 'out' | null;
  cash_flow_amount: number;
  cash_flow_category: string | null;
  waterfall: ClearanceWaterfallResult | null;
  shu_frozen: {
    shu_eligible_year: number;
    shu_status: 'PENDING_RAT';
    shu_basis_savings: FrozenShuBasisSavings;
    shu_basis_usaha: FrozenShuBasisUsaha;
  };
  closed_deposits_count: number;
  closed_loans_count: number;
  closed_flexible_credits_count: number;
  batch_statements_count: number;
}

function assertValidCalendarIsoDate(raw: string, errorCode: string, label: string): string {
  const trimmed = raw.trim();
  if (!isValidIsoDate(trimmed)) {
    throw new ClearanceHttpError(400, errorCode, `${label} harus berformat YYYY-MM-DD.`);
  }
  const [y, m, d] = trimmed.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    throw new ClearanceHttpError(400, errorCode, `${label} bukan tanggal kalender yang valid.`);
  }
  return trimmed;
}

function resolveSaleEffectiveYmd(row: ClearanceSalesRow): string | null {
  if (typeof row.transaction_date === 'string') {
    const sliced = row.transaction_date.trim().slice(0, 10);
    if (isValidIsoDate(sliced)) return sliced;
  }
  const py = Number(row.period_year);
  const pm = Number(row.period_month);
  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    return getEffectivePeriodDateIso(py, pm);
  }
  if (typeof row.created_at === 'string') {
    const sliced = row.created_at.trim().slice(0, 10);
    if (isValidIsoDate(sliced)) return sliced;
  }
  return null;
}

function formatRupiahId(amount: number): string {
  return new Intl.NumberFormat('id-ID').format(Math.max(0, Math.round(amount)));
}

function computeYtdLoanRepaymentsForYear(
  allLoanRows: LoanD1Row[],
  clearanceYear: number,
  asOfDate: string
): { ytdLoanMargin: number; ytdLoanPrincipalPaid: number } {
  const yearStr = String(clearanceYear).padStart(4, '0');
  const yearStartDate = `${yearStr}-01-01`;
  const asOfPeriod = asOfDate.slice(0, 7);

  let ytdLoanMargin = 0;
  let ytdLoanPrincipalPaid = 0;

  for (const row of allLoanRows) {
    const statusLower = String(row.status ?? '').trim().toLowerCase();
    if (
      statusLower === 'draft' ||
      statusLower === 'pending' ||
      statusLower === 'rejected' ||
      statusLower === 'ditolak'
    ) {
      continue;
    }

    const state = hydrateLoanEngineState(row);
    const totalAkad = Math.max(
      0,
      toIntRupiah(row.principal_amount, 0) > 0
        ? toIntRupiah(row.principal_amount, 0)
        : toIntRupiah(row.amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(row.markup_amount, 0));

    const addPaidAmount = (paidAmt: number) => {
      if (paidAmt <= 0) return;
      if (totalAkad > 0 && totalMargin > 0) {
        const marginPortion = Math.min(paidAmt, Math.round((paidAmt * totalMargin) / totalAkad));
        ytdLoanMargin += marginPortion;
        ytdLoanPrincipalPaid += Math.max(0, paidAmt - marginPortion);
      } else {
        ytdLoanPrincipalPaid += paidAmt;
      }
    };

    if (state.payment_history.length > 0) {
      for (const entry of state.payment_history) {
        if (entry.kind !== 'REGULAR') continue;
        const methodUpper = String(entry.method ?? '').trim().toUpperCase();
        if (methodUpper === 'SALDO_AWAL') continue;

        const entryDate = isValidIsoDate(entry.date)
          ? entry.date
          : isValidPeriodKey(entry.period)
            ? `${entry.period}-01`
            : '';
        if (!entryDate || entryDate < yearStartDate || entryDate > asOfDate) {
          continue;
        }
        addPaidAmount(Math.max(0, toIntRupiah(entry.amount, 0)));
      }
      continue;
    }

    const monthlyEntries = Object.entries(state.monthly_summary);
    if (monthlyEntries.length > 0) {
      for (const [periodKey, bucket] of monthlyEntries) {
        if (!periodKey.startsWith(`${yearStr}-`) || periodKey > asOfPeriod) continue;
        addPaidAmount(Math.max(0, toIntRupiah(bucket.paid, 0)));
      }
      continue;
    }

    const yearlyBucket = state.yearly_summary[yearStr];
    if (yearlyBucket) {
      addPaidAmount(Math.max(0, toIntRupiah(yearlyBucket.paid, 0)));
    }
  }

  return { ytdLoanMargin, ytdLoanPrincipalPaid };
}

function buildClearanceCashFlowDescription(params: {
  settlementType: 'SURPLUS' | 'DEFICIT_PAID';
  settlementRef: string;
  nrp: string;
  nama: string;
  totalSavings: number;
  totalObligations: number;
  netAmount: number;
}): string {
  const memberLabel = [params.nrp.trim(), params.nama.trim()].filter(Boolean).join(' - ') || 'Anggota';
  if (params.settlementType === 'SURPLUS') {
    return `Kliring Pengunduran Diri (${params.settlementRef}) — ${memberLabel} | Hak Simpanan: Rp ${formatRupiahId(params.totalSavings)}, Potong Kewajiban: Rp ${formatRupiahId(params.totalObligations)}, Kas Dibayarkan: Rp ${formatRupiahId(params.netAmount)}`;
  }
  return `Pelunasan Defisit Kliring (${params.settlementRef}) — ${memberLabel} | Hak Simpanan: Rp ${formatRupiahId(params.totalSavings)}, Total Kewajiban: Rp ${formatRupiahId(params.totalObligations)}, Kekurangan Disetor Anggota: Rp ${formatRupiahId(Math.abs(params.netAmount))}`;
}

function buildSisaKliringNotes(
  settlementRef: string,
  waterfall: ClearanceWaterfallResult,
  adminNotes: string | null
): string {
  const residualItems = waterfall.allocations
    .filter((a) => a.residual_uncovered > 0)
    .map((a) => {
      const tag = a.credit_type || a.loan_type_code || a.source;
      return `${tag}: sisa Rp ${formatRupiahId(a.residual_uncovered)}`;
    })
    .join('; ');
  const base = `Sisa Kliring (${settlementRef}) — Kewajiban Rp ${formatRupiahId(waterfall.total_obligations)}, Potong Simpanan Rp ${formatRupiahId(waterfall.total_savings_pool)}, Sisa Piutang Rp ${formatRupiahId(waterfall.total_residual)}${residualItems ? ` [${residualItems}]` : ''}`;
  return adminNotes ? `${base} | Catatan: ${adminNotes}` : base;
}

/**
 * Memuat pratinjau kliring 3 mesin lengkap untuk seorang anggota murni dari
 * tabel 3-Engine (`member_deposits`, `loans`, `flexible_credits`) dan `sales`.
 */
export async function loadMember3EngineClearancePreview(
  db: D1Database,
  memberId: string,
  asOfDate?: string | null
): Promise<Member3EngineClearancePreview> {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) {
    throw new ClearanceHttpError(400, 'MEMBER_ID_REQUIRED', 'Parameter member_id wajib diisi.');
  }

  const effectiveAsOfDate =
    typeof asOfDate === 'string' && asOfDate.trim()
      ? assertValidCalendarIsoDate(asOfDate, 'INVALID_AS_OF_DATE', 'Tanggal kliring')
      : getTodayJakartaIso();

  const clearanceYear = Number(effectiveAsOfDate.slice(0, 4));
  const yearStartDate = `${String(clearanceYear).padStart(4, '0')}-01-01`;

  const [member, depositsRes, allLoansRes, activeFlexibleCredits, salesRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, nrp, nama, satker, status, membership_status,
                tgl_awal_anggota, tgl_keluar_anggota, updated_at
         FROM anggota
         WHERE id = ?
         LIMIT 1`
      )
      .bind(cleanMemberId)
      .first<ClearanceMemberRow>(),
    db
      .prepare(
        `SELECT
           md.id,
           md.member_id,
           md.deposit_type_id,
           md.deposit_type_code AS md_deposit_type_code,
           dt.code AS dt_code,
           dt.name AS deposit_type_name,
           dt.usage_mode AS dt_usage_mode,
           dt.can_be_withdrawn,
           dt.is_active AS dt_is_active,
           md.balance,
           md.total_in_all_time,
           md.total_out_all_time,
           md.last_paid_period,
           md.custom_monthly_rate,
           md.status,
           md.is_terminated,
           md.monthly_summary_json,
           md.yearly_summary_json,
           md.updated_at
         FROM member_deposits md
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         WHERE md.member_id = ?
         ORDER BY dt.name ASC, md.id ASC`
      )
      .bind(cleanMemberId)
      .all<ClearanceMemberDepositRow>(),
    db
      .prepare(
        `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
         FROM loans l
         LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
         WHERE l.member_id = ?
         ORDER BY COALESCE(l.disbursed_at, l.approved_at, l.transaction_date, l.created_at) ASC, l.id ASC`
      )
      .bind(cleanMemberId)
      .all<LoanD1Row>(),
    listMemberActiveFlexibleCredits(db, cleanMemberId),
    db
      .prepare(
        `SELECT id, total_amount, sale_status, transaction_date, period_year, period_month, created_at
         FROM sales
         WHERE member_id = ?
           AND LOWER(COALESCE(sale_status, 'completed')) = 'completed'`
      )
      .bind(cleanMemberId)
      .all<ClearanceSalesRow>(),
  ]);

  if (!member) {
    throw new ClearanceHttpError(404, 'MEMBER_NOT_FOUND', 'Data anggota tidak ditemukan.');
  }

  const membershipStatusUpper = String(member.membership_status ?? '')
    .trim()
    .toUpperCase();
  const alreadyCleared =
    membershipStatusUpper === 'RESIGNED' || membershipStatusUpper === 'RESIGNED_DEBT';

  const deposits: ClearancePreviewDepositItem[] = (depositsRes.results ?? []).map((row) => {
    const state = hydrateDepositEngineState(row);
    return {
      id: state.id,
      deposit_type_id: row.deposit_type_id,
      deposit_type_code: state.deposit_type_code,
      deposit_type_name: String(row.deposit_type_name || state.deposit_type_code || 'Simpanan'),
      usage_mode: state.usage_mode,
      balance: state.balance,
      status: state.status,
      can_be_withdrawn: Number(row.can_be_withdrawn ?? 0) === 1,
      state,
    };
  });

  const allLoanRows = allLoansRes.results ?? [];
  const activeLoanRows = allLoanRows.filter(
    (row) => String(row.status ?? '').trim().toLowerCase() === 'active'
  );

  const loans: ClearancePreviewLoanItem[] = activeLoanRows.map((row) => {
    const state = hydrateLoanEngineState(row);
    return {
      id: state.id,
      loan_number: row.loan_number ?? null,
      loan_type_code: state.loan_type_code,
      loan_type_name: row.loan_type_name ?? null,
      approval_date: state.approval_date,
      principal_amount: state.principal_amount,
      paid_principal: state.paid_principal,
      remaining_principal: state.remaining_principal,
      tenor_months: state.tenor_months,
      paid_terms_count: state.paid_terms_count,
      next_unpaid_period: state.next_unpaid_period,
      purpose: row.purpose ?? row.notes ?? null,
      state,
      row_updated_at: row.updated_at ?? null,
    };
  });

  const flexibleCredits: ClearancePreviewFlexibleCreditItem[] = activeFlexibleCredits.map(
    (row: FlexibleCreditD1Row) => {
      const state = hydrateFlexibleCreditFromRow(row);
      return {
        id: state.id,
        credit_type: state.credit_type,
        opened_date: state.opened_date,
        due_date: state.due_date,
        total_principal_accumulated: state.total_principal_accumulated,
        total_paid: state.total_paid,
        remaining_balance: state.remaining_balance,
        addition_count: state.addition_count,
        installment_count: state.installment_count,
        is_overdue: isFlexibleCreditOverdue(state, effectiveAsOfDate),
        state,
        row_updated_at: row.updated_at ?? null,
      };
    }
  );

  let ytdShopping = 0;
  for (const sale of salesRes.results ?? []) {
    const effDate = resolveSaleEffectiveYmd(sale);
    if (!effDate || effDate < yearStartDate || effDate > effectiveAsOfDate) {
      continue;
    }
    ytdShopping += Math.max(0, toIntRupiah(sale.total_amount, 0));
  }

  const { ytdLoanMargin, ytdLoanPrincipalPaid } = computeYtdLoanRepaymentsForYear(
    allLoanRows,
    clearanceYear,
    effectiveAsOfDate
  );

  const preview = computeClearancePreview({
    deposits: deposits.map((d) => ({
      deposit_type_code: d.deposit_type_code,
      balance: d.balance,
    })),
    loans: loans.map((l) => ({
      id: l.id,
      loan_type_code: l.loan_type_code,
      approval_date: l.approval_date,
      remaining_principal: l.remaining_principal,
      label: l.loan_number || l.loan_type_name || l.loan_type_code,
    })),
    flexible_credits: flexibleCredits.map((fc) => ({
      id: fc.id,
      credit_type: fc.credit_type,
      opened_date: fc.opened_date,
      remaining_balance: fc.remaining_balance,
      label: fc.credit_type,
    })),
    ytd_shopping: ytdShopping,
    ytd_loan_margin: ytdLoanMargin,
    ytd_loan_principal_paid: ytdLoanPrincipalPaid,
  });

  const estimatedShuNote = `Basis SHU tahun buku ${clearanceYear} (modal simpanan pra-kliring Rp ${formatRupiahId(preview.shu_basis_savings.total)} & kontribusi usaha YTD hingga ${effectiveAsOfDate}) akan dibekukan saat kliring dan diperhitungkan pada RAT Tutup Buku ${clearanceYear}.`;

  return {
    member,
    as_of_date: effectiveAsOfDate,
    clearance_year: clearanceYear,
    already_cleared: alreadyCleared,
    deposits,
    loans,
    flexible_credits: flexibleCredits,
    total_savings: preview.total_savings,
    total_loans: preview.total_loans,
    total_flexible_credits: preview.total_flexible_credits,
    total_obligations: preview.total_obligations,
    selisih: preview.selisih,
    abs_selisih: preview.abs_selisih,
    position: preview.position,
    shu_eligible_year: clearanceYear,
    shu_basis_savings: preview.shu_basis_savings,
    shu_basis_usaha: preview.shu_basis_usaha,
    estimated_shu_note: estimatedShuNote,
    waterfall_preview: preview.waterfall_preview,
  };
}

/**
 * Mengeksekusi kliring pengunduran diri anggota secara atomik dalam 1 `db.batch()`:
 * - Membekukan basis SHU sebelum menolkan 100% simpanan.
 * - Menutup seluruh simpanan (POKOK, WAJIB, BELANJA, LEBARAN) ke status 'CLOSED' & balance = 0.
 * - Melunasi seluruh pinjaman aktif & piutang bergulir dengan metode 'KOMPENSASI_KLIRING'.
 * - Menangani 4 mode hasil (SURPLUS, IMPAS, DEFICIT_PAID, DEFICIT_INSTALLMENT -> SISA_KLIRING).
 * - Murni 3-Engine (`member_deposits`, `loans`, `flexible_credits`, `member_settlements`, `cash_flow`).
 */
export async function executeMemberAtomicClearance(
  db: D1Database,
  params: ExecuteMemberClearanceParams
): Promise<ExecuteMemberClearanceResult> {
  const settlementDate =
    typeof params.settlementDate === 'string' && params.settlementDate.trim()
      ? assertValidCalendarIsoDate(
          params.settlementDate,
          'INVALID_SETTLEMENT_DATE',
          'Tanggal kliring'
        )
      : getTodayJakartaIso();

  const preview = await loadMember3EngineClearancePreview(
    db,
    params.memberId,
    settlementDate
  );

  const membershipUpper = String(preview.member.membership_status ?? '')
    .trim()
    .toUpperCase();
  if (membershipUpper === 'RESIGNED' || membershipUpper === 'RESIGNED_DEBT') {
    throw new ClearanceHttpError(
      409,
      'MEMBER_ALREADY_RESIGNED',
      `Anggota ini sudah berstatus ${membershipUpper} dan tidak dapat diproses kliring ulang.`
    );
  }

  const existingSisaKliring = preview.flexible_credits.find(
    (fc) => fc.credit_type === 'SISA_KLIRING'
  );
  if (existingSisaKliring) {
    throw new ClearanceHttpError(
      409,
      'ACTIVE_SISA_KLIRING_EXISTS',
      'Anggota masih memiliki siklus SISA_KLIRING aktif.'
    );
  }

  if (preview.selisih >= 0 && params.deficitMode === 'INSTALLMENT') {
    throw new ClearanceHttpError(
      400,
      'INVALID_DEFICIT_MODE',
      'Mode cicilan SISA_KLIRING hanya dapat digunakan apabila kewajiban melebihi simpanan (defisit).'
    );
  }

  let settlementType: ClearanceSettlementType;
  try {
    settlementType = classifySettlementType(
      preview.selisih,
      params.deficitMode ?? undefined
    );
  } catch (err) {
    throw new ClearanceHttpError(
      400,
      'DEFICIT_MODE_REQUIRED',
      err instanceof Error
        ? err.message
        : 'Mode penyelesaian defisit (PAY_NOW atau INSTALLMENT) wajib dipilih.'
    );
  }

  let manualDueDate: string | null = null;
  if (settlementType === 'DEFICIT_INSTALLMENT') {
    const rawDue = typeof params.dueDate === 'string' ? params.dueDate.trim() : '';
    if (!rawDue) {
      throw new ClearanceHttpError(
        400,
        'DUE_DATE_REQUIRED',
        'Tanggal jatuh tempo (due_date) wajib diisi manual untuk pengalihan defisit ke SISA_KLIRING.'
      );
    }
    manualDueDate = assertValidCalendarIsoDate(
      rawDue,
      'DUE_DATE_REQUIRED',
      'Tanggal jatuh tempo (due_date)'
    );
  }

  // Bekukan basis SHU SEBELUM mutasi penolan simpanan
  const shuBasisSavings = buildFrozenShuBasisSavings(
    preview.deposits.map((d) => ({
      deposit_type_code: d.deposit_type_code,
      balance: d.balance,
    }))
  );
  const shuBasisUsaha = buildFrozenShuBasisUsaha(preview.shu_basis_usaha);
  const shuBasisSavingsJson = JSON.stringify(shuBasisSavings);
  const shuBasisUsahaJson = JSON.stringify(shuBasisUsaha);

  const settlementId = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const compactYmd = settlementDate.replace(/-/g, '');
  const settlementRef =
    typeof params.settlementRef === 'string' && params.settlementRef.trim()
      ? params.settlementRef.trim()
      : `KLR-${compactYmd}-${settlementId.slice(0, 8).toUpperCase()}`;

  const cleanAdminNotes =
    typeof params.notes === 'string' && params.notes.trim() ? params.notes.trim() : null;
  const processedBy =
    typeof params.processedBy === 'string' && params.processedBy.trim()
      ? params.processedBy.trim()
      : null;

  const defaultMethod =
    settlementType === 'DEFICIT_INSTALLMENT'
      ? 'KONVERSI_SISA_KLIRING'
      : settlementType === 'IMPAS'
        ? 'KOMPENSASI_KLIRING'
        : 'TUNAI';
  const paymentMethod =
    typeof params.paymentMethod === 'string' && params.paymentMethod.trim()
      ? params.paymentMethod.trim()
      : defaultMethod;

  const waterfall: ClearanceWaterfallResult | null =
    preview.selisih < 0
      ? allocateDeficitWaterfall(preview.total_savings, [
          ...preview.flexible_credits.map((fc) => ({
            id: fc.id,
            source: 'FLEXIBLE_CREDIT' as const,
            credit_type: fc.credit_type,
            approval_date: fc.opened_date,
            label: fc.credit_type,
            remaining_amount: fc.remaining_balance,
          })),
          ...preview.loans.map((l) => ({
            id: l.id,
            source: 'SCHEDULED_LOAN' as const,
            loan_type_code: l.loan_type_code,
            approval_date: l.approval_date,
            label: l.loan_number || l.loan_type_name || l.loan_type_code,
            remaining_amount: l.remaining_principal,
          })),
        ])
      : null;

  const nextMembershipStatus: 'RESIGNED' | 'RESIGNED_DEBT' =
    settlementType === 'DEFICIT_INSTALLMENT' ? 'RESIGNED_DEBT' : 'RESIGNED';

  const stmts: D1PreparedStatement[] = [];

  // 1. Update status anggota (guard concurrency terhadap RESIGNED / RESIGNED_DEBT)
  stmts.push(
    db
      .prepare(
        `UPDATE anggota
         SET status = 'nonaktif',
             membership_status = ?,
             tgl_keluar_anggota = ?,
             updated_at = ?
         WHERE id = ?
           AND UPPER(COALESCE(membership_status, 'ACTIVE')) NOT IN ('RESIGNED', 'RESIGNED_DEBT')`
      )
      .bind(nextMembershipStatus, settlementDate, nowIso, preview.member.id)
  );

  // 2. Tutup 100% rekening member_deposits via Mesin 2 (status = 'CLOSED', balance = 0, is_terminated = 1)
  let closedDepositsCount = 0;
  for (const dep of preview.deposits) {
    const { nextState } = applyDepositClearanceCloseout(
      dep.state,
      settlementDate,
      settlementRef
    );
    stmts.push(buildUpdateMemberDepositEngineStmt(db, nextState, nowIso));
    closedDepositsCount += 1;
  }

  // 3. Lunasi 100% akad pinjaman aktif via Mesin 1 (status = 'paid' lowercase)
  const loanClosedReason =
    settlementType === 'DEFICIT_INSTALLMENT'
      ? 'CONVERTED_TO_SETTLEMENT_DEBT'
      : 'RESIGNATION_SETTLED';
  let closedLoansCount = 0;
  for (const loan of preview.loans) {
    let nextLoanState: LoanEngineState;
    if (loan.state.remaining_principal > 0) {
      nextLoanState = applyTopUpOrClearanceSettlement(loan.state, {
        ref: settlementRef,
        settlementDate,
        accountingPeriod: settlementDate.slice(0, 7),
        kind: 'KOMPENSASI_KLIRING',
        closedReason: loanClosedReason,
        method: 'KOMPENSASI_KLIRING',
        notes:
          settlementType === 'DEFICIT_INSTALLMENT'
            ? `Dialihkan ke SISA_KLIRING (${settlementRef})`
            : `Pelunasan kliring anggota keluar (${settlementRef})`,
      }).nextState;
    } else {
      nextLoanState = {
        ...loan.state,
        status: 'PAID',
        remaining_principal: 0,
        next_unpaid_period: null,
        closed_at: loan.state.closed_at ?? settlementDate,
        closed_reason: loan.state.closed_reason ?? loanClosedReason,
      };
    }

    stmts.push(
      buildUpdateLoanEngineStmt(
        db,
        loan.state.id,
        loan.row_updated_at,
        nextLoanState,
        {
          newUpdatedAt: nowIso,
          settledDate: settlementDate,
        }
      )
    );
    closedLoansCount += 1;
  }

  // 4. Lunasi 100% siklus aktif flexible_credits (BON_TOKO / DANA_TALANGAN / BAYAR_SENDIRI) via Mesin 3
  let closedFlexibleCreditsCount = 0;
  for (const fc of preview.flexible_credits) {
    let nextFcState: FlexibleCreditEngineState;
    if (fc.state.remaining_balance > 0) {
      nextFcState = applyFlexibleCreditInstallment(fc.state, {
        transactionDate: settlementDate,
        amount: fc.state.remaining_balance,
        method: 'KOMPENSASI_KLIRING',
        ref: settlementRef,
        notes:
          settlementType === 'DEFICIT_INSTALLMENT'
            ? `Kompensasi kliring & pengalihan sisa ke SISA_KLIRING (${settlementRef})`
            : `Pelunasan otomatis via kliring anggota keluar (${settlementRef})`,
      }).nextState;
    } else {
      nextFcState = {
        ...fc.state,
        status: 'PAID',
        remaining_balance: 0,
        closed_at: fc.state.closed_at ?? settlementDate,
      };
    }

    stmts.push(
      buildUpdateFlexibleCreditEngineStmt(db, fc.row_updated_at, nextFcState, nowIso)
    );
    closedFlexibleCreditsCount += 1;
  }

  // 5. Mode-specific: SISA_KLIRING atau 1 baris cash_flow (0 cash_flow untuk IMPAS & DEFICIT_INSTALLMENT)
  let residualCreditId: string | null = null;
  let sisaKliringCycle: FlexibleCreditEngineState | null = null;
  let cashFlowRecorded = false;
  let cashFlowDirection: 'in' | 'out' | null = null;
  let cashFlowAmount = 0;
  let cashFlowCategory: string | null = null;

  if (settlementType === 'DEFICIT_INSTALLMENT') {
    residualCreditId = crypto.randomUUID();
    const sisaNotes = buildSisaKliringNotes(
      settlementRef,
      waterfall!,
      cleanAdminNotes
    );
    sisaKliringCycle = createFlexibleCreditCycle({
      id: residualCreditId,
      member_id: preview.member.id,
      credit_type: 'SISA_KLIRING',
      opened_date: settlementDate,
      due_date: manualDueDate!,
      initial_amount: preview.abs_selisih,
      ref: settlementRef,
      notes: sisaNotes,
    });
    stmts.push(buildInsertFlexibleCreditStmt(db, sisaKliringCycle, nowIso));
  } else if (settlementType === 'SURPLUS') {
    cashFlowRecorded = true;
    cashFlowDirection = 'out';
    cashFlowAmount = preview.selisih;
    cashFlowCategory = 'KLIRING_ANGGOTA_KELUAR';
    const cfDescription = buildClearanceCashFlowDescription({
      settlementType: 'SURPLUS',
      settlementRef,
      nrp: preview.member.nrp,
      nama: preview.member.nama,
      totalSavings: preview.total_savings,
      totalObligations: preview.total_obligations,
      netAmount: preview.selisih,
    });
    stmts.push(
      db
        .prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          'out',
          cashFlowAmount,
          cashFlowCategory,
          settlementId,
          cfDescription,
          settlementDate,
          processedBy,
          nowIso
        )
    );
  } else if (settlementType === 'DEFICIT_PAID') {
    cashFlowRecorded = true;
    cashFlowDirection = 'in';
    cashFlowAmount = preview.abs_selisih;
    cashFlowCategory = 'Pelunasan Defisit Kliring';
    const cfDescription = buildClearanceCashFlowDescription({
      settlementType: 'DEFICIT_PAID',
      settlementRef,
      nrp: preview.member.nrp,
      nama: preview.member.nama,
      totalSavings: preview.total_savings,
      totalObligations: preview.total_obligations,
      netAmount: preview.selisih,
    });
    stmts.push(
      db
        .prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          'in',
          cashFlowAmount,
          cashFlowCategory,
          settlementId,
          cfDescription,
          settlementDate,
          processedBy,
          nowIso
        )
    );
  }

  // 6. Catat 1 baris ke member_settlements dengan basis SHU terbekukan & detail waterfall
  const settlementNotes = JSON.stringify({
    settlement_ref: settlementRef,
    admin_notes: cleanAdminNotes,
    waterfall: waterfall
      ? {
          total_savings_pool: waterfall.total_savings_pool,
          total_obligations: waterfall.total_obligations,
          total_allocated: waterfall.total_allocated,
          total_residual: waterfall.total_residual,
          allocations: waterfall.allocations,
        }
      : null,
  });

  stmts.push(
    db
      .prepare(
        `INSERT INTO member_settlements (
           id, member_id, settlement_date, settlement_type,
           total_savings, total_loans, total_flexible_credits, net_amount,
           residual_credit_id, shu_eligible_year, shu_status,
           shu_basis_savings_json, shu_basis_usaha_json,
           payment_method, notes, processed_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_RAT', ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        settlementId,
        preview.member.id,
        settlementDate,
        settlementType,
        preview.total_savings,
        preview.total_loans,
        preview.total_flexible_credits,
        preview.selisih,
        residualCreditId,
        preview.clearance_year,
        shuBasisSavingsJson,
        shuBasisUsahaJson,
        paymentMethod,
        settlementNotes,
        processedBy,
        nowIso,
        nowIso
      )
  );

  // 7. Bump sync_versions & tandai fiscal_monthly_summaries dirty
  stmts.push(
    bumpSyncVersionStmt(db, 'anggota'),
    bumpSyncVersionStmt(db, 'member_deposits'),
    bumpSyncVersionStmt(db, 'active_loans'),
    bumpSyncVersionStmt(db, 'flexible_credits')
  );

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(db, settlementDate, nowIso);
  if (dirtyStmt) {
    stmts.push(dirtyStmt);
  }

  const batchResults = await db.batch(stmts);
  if (Number(batchResults[0]?.meta?.changes ?? 0) !== 1) {
    throw new ClearanceHttpError(
      409,
      'CLEARANCE_CONFLICT',
      'Konflik status keanggotaan: anggota sudah berstatus keluar atau sedang diproses oleh admin lain.'
    );
  }

  await safeRecalculateDashboardMetrics(db);

  return {
    success: true,
    settlement: {
      id: settlementId,
      settlement_ref: settlementRef,
      member_id: preview.member.id,
      settlement_date: settlementDate,
      settlement_type: settlementType,
      total_savings: preview.total_savings,
      total_loans: preview.total_loans,
      total_flexible_credits: preview.total_flexible_credits,
      total_obligations: preview.total_obligations,
      net_amount: preview.selisih,
      abs_net_amount: preview.abs_selisih,
      residual_credit_id: residualCreditId,
      shu_eligible_year: preview.clearance_year,
      shu_status: 'PENDING_RAT',
      shu_basis_savings: shuBasisSavings,
      shu_basis_usaha: shuBasisUsaha,
      payment_method: paymentMethod,
      notes: settlementNotes,
      processed_by: processedBy,
    },
    settlement_type: settlementType,
    membership_status: nextMembershipStatus,
    member_status_legacy: 'nonaktif',
    residual_credit_id: residualCreditId,
    sisa_kliring_cycle: sisaKliringCycle,
    cash_flow_recorded: cashFlowRecorded,
    cash_flow_direction: cashFlowDirection,
    cash_flow_amount: cashFlowAmount,
    cash_flow_category: cashFlowCategory,
    waterfall,
    shu_frozen: {
      shu_eligible_year: preview.clearance_year,
      shu_status: 'PENDING_RAT',
      shu_basis_savings: shuBasisSavings,
      shu_basis_usaha: shuBasisUsaha,
    },
    closed_deposits_count: closedDepositsCount,
    closed_loans_count: closedLoansCount,
    closed_flexible_credits_count: closedFlexibleCreditsCount,
    batch_statements_count: stmts.length,
  };
}
