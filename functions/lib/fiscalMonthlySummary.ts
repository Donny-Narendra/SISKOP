import {
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
} from '../../src/shared/engines/depositSummaryEngine';
import {
  isValidFlexibleCreditType,
  normalizeFlexibleCreditType,
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
  type FlexibleCreditType,
} from '../../src/shared/engines/flexibleCreditEngine';
import {
  isValidPeriodKey,
  parseLoanMonthlySummaryJson,
  parseLoanPaymentHistoryJson,
  parseLoanYearlySummaryJson,
  type LoanMonthlySummaryBucket,
  type LoanPaymentHistoryEntry,
  type LoanYearlySummaryBucket,
} from '../../src/shared/engines/loanScheduleEngine';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  toIntRupiah,
} from './d1Helpers';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface FiscalMonthlySummaryRow {
  fiscal_year: number;
  period_month: number;
  opening_cash: number;
  cash_in: number;
  cash_out: number;
  closing_cash: number;
  closing_loan_receivable: number;
  closing_bon_receivable: number;
  closing_member_savings: number;
  closing_supplier_debt: number;
  closing_shu_accrued_payable?: number;
  monthly_revenue: number;
  monthly_cogs: number;
  monthly_loan_margin: number;
  monthly_expenses: number;
  monthly_net_shu: number;
  ytd_net_shu: number;
  needs_recalc: number;
  updated_at: string;
}

export interface EnsureFiscalSummariesFreshResult {
  summariesByMonth: Map<number, FiscalMonthlySummaryRow>;
  recalculatedFromMonth: number | null;
}

export interface TopupLoanRelationMeta {
  oldLoanId: string;
  oldLoanNumber: string;
  newLoanId: string;
  newLoanNumber: string;
  topupDate: string;
  settlementAmount: number;
}

export interface CashFlowItemLike {
  id: string;
  tanggal: string;
  transaction_date: string | null;
  referensi: string;
  deskripsi: string;
  kategori: string;
  unit_usaha: string;
  kas_masuk: number;
  kas_keluar: number;
  saldo_berjalan: number;
  reference_id: string | null;
  direction: 'in' | 'out';
  created_at: string;
  isOpeningRow?: boolean;
  opening_amount?: number;
  isTopupGroup?: boolean;
  topupOldLoanNumber?: string;
  topupNewLoanNumber?: string;
  subRows?: CashFlowItemLike[];
}

export interface ClearanceRowLike {
  id?: string | null;
  category?: string | null;
  kategori?: string | null;
  reference_id?: string | null;
  description?: string | null;
  deskripsi?: string | null;
  created_at?: string | null;
}

export interface FlexibleCreditSummaryQueryRow {
  id: string;
  member_id: string;
  credit_type: string;
  total_principal_accumulated?: number | null;
  total_paid?: number | null;
  remaining_balance?: number | null;
  status?: string | null;
  additions_json?: string | null;
  installments_json?: string | null;
  opened_date?: string | null;
  closed_at?: string | null;
}

export interface FlexibleCreditMemberPeriodBucket {
  beforeAdded: number;
  beforePaid: number;
  beforeRemaining: number;
  inMonthAdded: number;
  inMonthPaid: number;
  addedAsOf: number;
  paidAsOf: number;
  remainingAsOf: number;
  hasInMonthActivity: boolean;
}

export interface FlexibleCreditTypePeriodSummary {
  totalAddedAsOf: number;
  totalPaidAsOf: number;
  totalRemainingAsOf: number;
  activeCycleCount: number;
  memberIds: Set<string>;
  debtorMemberIds: Set<string>;
  legacyIds: Set<string>;
  refs: Set<string>;
  byMember: Map<string, FlexibleCreditMemberPeriodBucket>;
}

export interface FlexibleCreditPeriodAnalysis {
  byType: Record<FlexibleCreditType, FlexibleCreditTypePeriodSummary>;
}

function createEmptyTypeSummary(): FlexibleCreditTypePeriodSummary {
  return {
    totalAddedAsOf: 0,
    totalPaidAsOf: 0,
    totalRemainingAsOf: 0,
    activeCycleCount: 0,
    memberIds: new Set<string>(),
    debtorMemberIds: new Set<string>(),
    legacyIds: new Set<string>(),
    refs: new Set<string>(),
    byMember: new Map<string, FlexibleCreditMemberPeriodBucket>(),
  };
}

function stripBackfillFlexibleCreditPrefix(id: string): string {
  if (id.startsWith('fc-bon-')) return id.slice(7);
  if (id.startsWith('fc-fd-')) return id.slice(6);
  return id;
}

/**
 * Mengagregasi seluruh baris `flexible_credits` (Mesin 3) as-of `endDate` (opsional rentang `startDate..endDate`)
 * dengan mengurai `additions_json` & `installments_json` tanpa menyentuh tabel legacy.
 */
export function analyzeFlexibleCreditsForPeriod(
  rows: FlexibleCreditSummaryQueryRow[],
  endDate: string,
  startDate?: string | null
): FlexibleCreditPeriodAnalysis {
  const byType: Record<FlexibleCreditType, FlexibleCreditTypePeriodSummary> = {
    BON_TOKO: createEmptyTypeSummary(),
    DANA_TALANGAN: createEmptyTypeSummary(),
    BAYAR_SENDIRI: createEmptyTypeSummary(),
    SISA_KLIRING: createEmptyTypeSummary(),
  };

  const validStart = startDate ? extractValidYmd(startDate) : null;

  for (const row of rows) {
    if (!isValidFlexibleCreditType(row.credit_type)) continue;
    const creditType = normalizeFlexibleCreditType(row.credit_type);
    const bucket = byType[creditType];
    const memberId = String(row.member_id || '').trim();
    const rowId = String(row.id || '').trim();
    if (memberId) bucket.memberIds.add(memberId);
    if (rowId) bucket.legacyIds.add(stripBackfillFlexibleCreditPrefix(rowId));

    const openedYmd = extractValidYmd(row.opened_date);
    const closedYmd = extractValidYmd(row.closed_at);

    const parsedAdditions = parseFlexibleCreditAdditionsJson(row.additions_json);
    const additions =
      parsedAdditions.length > 0
        ? parsedAdditions
        : toIntRupiah(row.total_principal_accumulated, 0) > 0
          ? [
              {
                date: openedYmd || '1970-01-01',
                period: (openedYmd || '1970-01-01').slice(0, 7),
                amount: Math.max(0, toIntRupiah(row.total_principal_accumulated, 0)),
                due_date: openedYmd || '1970-01-01',
              },
            ]
          : [];

    const parsedInstallments = parseFlexibleCreditInstallmentsJson(row.installments_json);
    const installments =
      parsedInstallments.length > 0
        ? parsedInstallments
        : toIntRupiah(row.total_paid, 0) > 0
          ? [
              {
                installment_number: 1,
                date: closedYmd || openedYmd || '1970-01-01',
                period: (closedYmd || openedYmd || '1970-01-01').slice(0, 7),
                amount: Math.max(0, toIntRupiah(row.total_paid, 0)),
                balance_after: Math.max(0, toIntRupiah(row.remaining_balance, 0)),
              },
            ]
          : [];

    let beforeAdded = 0;
    let inMonthAdded = 0;
    let addedAsOf = 0;
    for (const addEntry of additions) {
      if (addEntry.ref) {
        const refTrim = addEntry.ref.trim();
        if (refTrim) bucket.refs.add(refTrim);
      }
      const amt = Math.max(0, toIntRupiah(addEntry.amount, 0));
      if (amt <= 0) continue;

      const effDate =
        extractValidYmd(addEntry.date) ||
        (addEntry.period ? extractValidYmd(`${addEntry.period}-01`) : null) ||
        openedYmd;
      if (effDate && effDate > endDate) continue;

      addedAsOf += amt;
      if (validStart && effDate && effDate < validStart) {
        beforeAdded += amt;
      } else {
        inMonthAdded += amt;
      }
    }

    let beforePaid = 0;
    let inMonthPaid = 0;
    let paidAsOf = 0;
    for (const instEntry of installments) {
      if (instEntry.ref) {
        const refTrim = instEntry.ref.trim();
        if (refTrim) bucket.refs.add(refTrim);
      }
      const amt = Math.max(0, toIntRupiah(instEntry.amount, 0));
      if (amt <= 0) continue;

      const effDate =
        extractValidYmd(instEntry.date) ||
        (instEntry.period ? extractValidYmd(`${instEntry.period}-01`) : null) ||
        openedYmd;
      if (effDate && effDate > endDate) continue;

      paidAsOf += amt;
      if (validStart && effDate && effDate < validStart) {
        beforePaid += amt;
      } else {
        inMonthPaid += amt;
      }
    }

    const beforeRemaining = Math.max(0, beforeAdded - beforePaid);
    const remainingAsOf = Math.max(0, addedAsOf - paidAsOf);

    bucket.totalAddedAsOf += addedAsOf;
    bucket.totalPaidAsOf += paidAsOf;
    bucket.totalRemainingAsOf += remainingAsOf;
    if (remainingAsOf > 0) {
      bucket.activeCycleCount += 1;
      if (memberId) bucket.debtorMemberIds.add(memberId);
    }

    if (memberId) {
      const existing = bucket.byMember.get(memberId) ?? {
        beforeAdded: 0,
        beforePaid: 0,
        beforeRemaining: 0,
        inMonthAdded: 0,
        inMonthPaid: 0,
        addedAsOf: 0,
        paidAsOf: 0,
        remainingAsOf: 0,
        hasInMonthActivity: false,
      };
      existing.beforeAdded += beforeAdded;
      existing.beforePaid += beforePaid;
      existing.beforeRemaining += beforeRemaining;
      existing.inMonthAdded += inMonthAdded;
      existing.inMonthPaid += inMonthPaid;
      existing.addedAsOf += addedAsOf;
      existing.paidAsOf += paidAsOf;
      existing.remainingAsOf += remainingAsOf;
      if (inMonthAdded > 0 || inMonthPaid > 0) {
        existing.hasInMonthActivity = true;
      }
      bucket.byMember.set(memberId, existing);
    }
  }

  return { byType };
}

// ─── Pure Date & Validation Helpers ──────────────────────────────────────────

export function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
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

export function extractValidYmd(raw?: string | null): string | null {
  if (!raw) return null;
  const candidate = String(raw).trim().slice(0, 10);
  if (!isValidYmd(candidate)) return null;
  return candidate;
}

export function parseFiscalYearMonth(
  dateStr: string | null | undefined
): { fiscalYear: number; periodMonth: number } | null {
  const ymd = extractValidYmd(dateStr);
  if (!ymd) return null;
  const fiscalYear = Number(ymd.slice(0, 4));
  const periodMonth = Number(ymd.slice(5, 7));
  if (
    !Number.isInteger(fiscalYear) ||
    fiscalYear < 2000 ||
    fiscalYear > 2100 ||
    !Number.isInteger(periodMonth) ||
    periodMonth < 1 ||
    periodMonth > 12
  ) {
    return null;
  }
  return { fiscalYear, periodMonth };
}

export function getMonthDateBounds(
  fiscalYear: number,
  periodMonth: number
): { startDate: string; endDate: string } {
  const safeYear = Math.min(2100, Math.max(2000, Math.trunc(Number(fiscalYear) || 2026)));
  const safeMonth = Math.min(12, Math.max(1, Math.trunc(Number(periodMonth) || 1)));
  const mm = String(safeMonth).padStart(2, '0');
  return {
    startDate: `${safeYear}-${mm}-01`,
    endDate: getEffectivePeriodDateIso(safeYear, safeMonth),
  };
}

export function pickEarliestDate(
  ...dates: Array<string | null | undefined>
): string | null {
  const validDates: string[] = [];
  for (const d of dates) {
    const ymd = extractValidYmd(d);
    if (ymd) validDates.push(ymd);
  }
  if (validDates.length === 0) return null;
  validDates.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return validDates[0];
}

function formatYmdToLocaleId(ymd: string): string {
  const valid = extractValidYmd(ymd);
  if (!valid) return ymd;
  const [y, m, d] = valid.split('-').map(Number);
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

// ─── Dirty-Flag Builders & Safe Execution Wrappers ───────────────────────────

export function buildMarkFiscalMonthDirtyStmt(
  db: D1Database,
  transactionDate: string | null | undefined,
  nowIso?: string
): D1PreparedStatement | null {
  const parsed = parseFiscalYearMonth(transactionDate);
  if (!parsed) return null;
  const effectiveNowIso = nowIso || new Date().toISOString();
  return db
    .prepare(
      'UPDATE fiscal_monthly_summaries SET needs_recalc = 1, updated_at = ? WHERE (fiscal_year > ? OR (fiscal_year = ? AND period_month >= ?)) AND needs_recalc = 0'
    )
    .bind(effectiveNowIso, parsed.fiscalYear, parsed.fiscalYear, parsed.periodMonth);
}

export function buildMarkAllFiscalMonthsDirtyStmt(
  db: D1Database,
  nowIso?: string
): D1PreparedStatement {
  const effectiveNowIso = nowIso || new Date().toISOString();
  return db
    .prepare(
      'UPDATE fiscal_monthly_summaries SET needs_recalc = 1, updated_at = ? WHERE needs_recalc = 0'
    )
    .bind(effectiveNowIso);
}

export async function markFiscalMonthDirtySafe(
  db: D1Database,
  transactionDate: string | null | undefined,
  nowIso?: string
): Promise<void> {
  try {
    const stmt = buildMarkFiscalMonthDirtyStmt(db, transactionDate, nowIso);
    if (stmt) {
      await stmt.run();
    }
  } catch (err) {
    console.warn('[fiscalMonthlySummary] markFiscalMonthDirtySafe failed:', err);
  }
}

export async function markAllFiscalMonthsDirtySafe(
  db: D1Database,
  nowIso?: string
): Promise<void> {
  try {
    await buildMarkAllFiscalMonthsDirtyStmt(db, nowIso).run();
  } catch (err) {
    console.warn('[fiscalMonthlySummary] markAllFiscalMonthsDirtySafe failed:', err);
  }
}

// ─── Financial Classification & Deduplication Helpers ────────────────────────

export function isOpeningCashFlowCategory(category?: string | null): boolean {
  const norm = String(category || '').toUpperCase().trim();
  return norm === 'SALDO_AWAL_SIMPANAN' || norm.startsWith('SALDO_AWAL');
}

export function isPosCashSaleCategory(category?: string | null): boolean {
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return (
    norm === 'PENJUALAN_TUNAI' ||
    norm === 'PENJUALAN_KASIR_TUNAI' ||
    norm === 'POS_TUNAI' ||
    norm === 'PENJUALAN_POS'
  );
}

function isMemberClearanceCategory(category?: string | null): boolean {
  const norm = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return norm === 'KLIRING_ANGGOTA_KELUAR';
}

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function isDisbursementCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  return key === 'PENCAIRAN_PINJAMAN' || key === 'PEMBIAYAAN_BARANG';
}

function isLoanInstallmentCategory(category?: string | null): boolean {
  const key = normalizeCategoryKey(category);
  if (
    key === 'ANGSURAN_PINJAMAN' ||
    key === 'ANGSURAN_PEMBIAYAAN' ||
    key === 'ANGSURAN_PEMBIAYAAN_BARANG' ||
    key === 'PEMBAYARAN_PINJAMAN' ||
    key === 'PELUNASAN_PINJAMAN' ||
    key === 'PELUNASAN_TOPUP'
  ) {
    return true;
  }
  return (
    (key.includes('ANGSURAN') || key.includes('PELUNASAN')) &&
    (key.includes('PINJAMAN') || key.includes('PEMBIAYAAN') || key.includes('TOPUP'))
  );
}

export function isTopupCompensationPaymentMethod(method?: string | null): boolean {
  const norm = String(method ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return (
    norm === 'TOPUP_COMPENSATION' ||
    norm === 'KOMPENSASI TOP-UP' ||
    norm === 'KOMPENSASI_TOP_UP' ||
    norm === 'KOMPENSASI_TOPUP'
  );
}

export function filterRedundantLegacyRepayments<
  T extends {
    schedule_id?: unknown;
    payment_method?: unknown;
    receipt_number?: unknown;
    notes?: unknown;
  },
>(repayments: T[]): T[] {
  if (!Array.isArray(repayments) || repayments.length === 0) return [];
  const hasPerPeriodMigrasi = repayments.some((r) => {
    const m = String(r.payment_method || '').trim().toUpperCase();
    const rec = String(r.receipt_number || '').trim().toUpperCase();
    return m === 'SALDO_AWAL_MIGRASI' || rec.startsWith('KW-MIGRASI/');
  });
  const hasPerPeriodTopup = repayments.some(
    (r) => Boolean(r.schedule_id) && isTopupCompensationPaymentMethod(String(r.payment_method || ''))
  );

  return repayments.filter((r) => {
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    const receiptUpper = String(r.receipt_number || '').trim().toUpperCase();
    const notesLower = String(r.notes || '').trim().toLowerCase();
    const hasScheduleId = Boolean(r.schedule_id);

    if (
      hasPerPeriodMigrasi &&
      methodUpper !== 'SALDO_AWAL_MIGRASI' &&
      !receiptUpper.startsWith('KW-MIGRASI/') &&
      (notesLower.includes('total terangsur saldo awal') ||
        (!hasScheduleId && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL')))
    ) {
      return false;
    }

    if (hasPerPeriodTopup && !hasScheduleId && isTopupCompensationPaymentMethod(methodUpper)) {
      return false;
    }

    return true;
  });
}

function extractNrpFromClearanceDescription(description?: string | null): string | null {
  const raw = String(description || '').trim();
  if (!raw || raw === '-') return null;
  const header = raw.split('|')[0] || raw;
  const structuredMatch = header.match(
    /(?:—|–|-)\s*(?:\(lama\s*\d+\)\s*)?([A-Za-z0-9./-]*\d{3,}[A-Za-z0-9./-]*)\s*-\s+/i
  );
  if (structuredMatch?.[1]) return structuredMatch[1].trim();
  const sanitizedHeader = header.replace(/\bKLR-\d{6,8}-[A-Z0-9]+\b/gi, '');
  const fallbackMatch = sanitizedHeader.match(/\b(\d{6,})\b/);
  return fallbackMatch?.[1] ? fallbackMatch[1].trim() : null;
}

export function deduplicateClearanceRows<T extends ClearanceRowLike>(rows: T[]): T[] {
  if (!Array.isArray(rows) || rows.length <= 1) return rows;
  const clearanceRows = rows.filter((r) => isMemberClearanceCategory(r.category ?? r.kategori));
  if (clearanceRows.length <= 1) return rows;

  const sorted = [...clearanceRows].sort((a, b) => {
    const rawA = String(a.created_at || '').trim();
    const rawB = String(b.created_at || '').trim();
    const ta = rawA ? Date.parse(rawA) : NaN;
    const tb = rawB ? Date.parse(rawB) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    if (rawA !== rawB) return rawA < rawB ? -1 : 1;
    const idA = String(a.id || '').toLowerCase();
    const idB = String(b.id || '').toLowerCase();
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });

  const duplicates = new Set<T>();
  const seenRefIds = new Set<string>();
  const seenNrps = new Set<string>();
  const seenDescs = new Set<string>();

  for (const row of sorted) {
    const refKey = String(row.reference_id || '').trim().toLowerCase();
    const rawDesc = String(row.description ?? row.deskripsi ?? '').trim();
    const nrpKey = (extractNrpFromClearanceDescription(rawDesc) || '').toLowerCase();
    const normDesc = rawDesc && rawDesc !== '-' ? rawDesc.toLowerCase() : '';

    const isDup =
      (refKey !== '' && seenRefIds.has(refKey)) ||
      (nrpKey !== '' && seenNrps.has(nrpKey)) ||
      (refKey === '' && nrpKey === '' && normDesc !== '' && seenDescs.has(normDesc));

    if (isDup) {
      duplicates.add(row);
      continue;
    }
    if (refKey) seenRefIds.add(refKey);
    if (nrpKey) seenNrps.add(nrpKey);
    if (normDesc) seenDescs.add(normDesc);
  }

  return duplicates.size === 0 ? rows : rows.filter((r) => !duplicates.has(r));
}

function extractContractCodes(text: string): string[] {
  if (!text) return [];
  const matches =
    text.match(/\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi) || [];
  return Array.from(new Set(matches.map((m) => m.trim())));
}

export function extractTopupRelationsFromLoans(
  loans: Array<{
    id: string;
    loan_number: string | null;
    refinanced_loan_id: string | null;
    topup_settlement_amount: number | null;
    transaction_date: string | null;
    disbursed_at: string | null;
    approved_at: string | null;
    created_at: string;
    notes: string | null;
  }>
): TopupLoanRelationMeta[] {
  const loanById = new Map<string, (typeof loans)[number]>();
  const loanByNumber = new Map<string, (typeof loans)[number]>();
  for (const loan of loans) {
    loanById.set(loan.id, loan);
    if (loan.loan_number) {
      loanByNumber.set(loan.loan_number.trim().toUpperCase(), loan);
    }
  }

  const relations: TopupLoanRelationMeta[] = [];
  const seenPairs = new Set<string>();

  const pushRel = (oldLoan: (typeof loans)[number], newLoan: (typeof loans)[number]) => {
    if (oldLoan.id === newLoan.id) return;
    const key = `${oldLoan.id}::${newLoan.id}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);

    relations.push({
      oldLoanId: oldLoan.id,
      oldLoanNumber: (oldLoan.loan_number || `LOAN-${oldLoan.id.slice(0, 8).toUpperCase()}`).trim(),
      newLoanId: newLoan.id,
      newLoanNumber: (newLoan.loan_number || `LOAN-${newLoan.id.slice(0, 8).toUpperCase()}`).trim(),
      topupDate:
        extractValidYmd(newLoan.transaction_date) ||
        extractValidYmd(newLoan.disbursed_at) ||
        extractValidYmd(newLoan.approved_at) ||
        extractValidYmd(newLoan.created_at) ||
        '',
      settlementAmount: Math.max(0, toIntRupiah(newLoan.topup_settlement_amount, 0)),
    });
  };

  for (const newLoan of loans) {
    if (newLoan.refinanced_loan_id) {
      const oldLoan = loanById.get(newLoan.refinanced_loan_id);
      if (oldLoan) pushRel(oldLoan, newLoan);
    }
    const notes = String(newLoan.notes || '');
    if (notes.toUpperCase().includes('[KOMPENSASI PELUNASAN SEJENIS]')) {
      for (const code of extractContractCodes(notes)) {
        const matchedOld = loanByNumber.get(code.toUpperCase());
        if (matchedOld) pushRel(matchedOld, newLoan);
      }
    }
  }

  for (const oldLoan of loans) {
    const oldNotes = String(oldLoan.notes || '');
    if (!oldNotes.toUpperCase().includes('[LUNAS KOMPENSASI]')) continue;
    for (const code of extractContractCodes(oldNotes)) {
      const matchedNew = loanByNumber.get(code.toUpperCase());
      if (matchedNew) pushRel(oldLoan, matchedNew);
    }
  }

  return relations;
}

function cleanMemberSegment(rawSegment: string): string {
  return rawSegment
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\((?:Ref:|Rp\s|Kompensasi|Tenor)[^)]*\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTopupSettlementRowInfo(
  tx: CashFlowItemLike,
  byOldLoanNumber: Map<string, TopupLoanRelationMeta>
) {
  if (tx.isOpeningRow || tx.isTopupGroup) return null;
  if (tx.direction === 'out' || tx.kas_keluar > 0 || tx.kas_masuk <= 0) return null;
  if (!isLoanInstallmentCategory(tx.kategori)) return null;

  const desc = tx.deskripsi.trim();
  if (!desc) return null;

  const hasPotongHutangTerbaru = /Potong\s+Hutang\s+Terbaru\s+[A-Z0-9-]+/i.test(desc);
  const hasKompensasiTopup = /Kompensasi\s+Top[-\s]?Up/i.test(desc);
  const hasLunasKompensasi = /LUNAS\s+KOMPENSASI/i.test(desc);
  const hasPelunasanTopupLabel = /^Pelunasan\s+Top-Up\s+Pinjaman/i.test(desc);
  const kwTopupMatch = desc.match(/\[KW-TOPUP\/([^/\]]+)\/B(\d+)\]/i);
  const kwMigrasiMatch = desc.match(/\[KW-MIGRASI\/([^/\]]+)\/B(\d+)\]/i);

  const hasExplicitTopupMarker =
    hasPotongHutangTerbaru ||
    hasKompensasiTopup ||
    hasLunasKompensasi ||
    hasPelunasanTopupLabel ||
    Boolean(kwTopupMatch) ||
    normalizeCategoryKey(tx.kategori) === 'PELUNASAN_TOPUP';

  const isKwMigrasi = Boolean(kwMigrasiMatch);

  let oldLoanNumber = '';
  const parenLoanMatch = desc.match(
    /\(((?:SALDO-AWAL-[^)]+|(?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}))\)/i
  );
  if (parenLoanMatch?.[1]) oldLoanNumber = parenLoanMatch[1].trim();
  else if (kwTopupMatch?.[1]) oldLoanNumber = kwTopupMatch[1].trim();
  else if (kwMigrasiMatch?.[1]) oldLoanNumber = kwMigrasiMatch[1].trim();
  else {
    const codes = extractContractCodes(desc);
    if (codes.length > 0) oldLoanNumber = codes[0];
  }
  if (!oldLoanNumber) return null;

  let newLoanNumber = '';
  const potongNewMatch = desc.match(/Potong\s+Hutang\s+Terbaru\s+([A-Z0-9-]+)/i);
  const compNewMatch = desc.match(/\[Kompensasi\s+Top-Up\s+([A-Z0-9-]+)\]/i);
  if (potongNewMatch?.[1]) newLoanNumber = potongNewMatch[1].trim();
  else if (compNewMatch?.[1]) newLoanNumber = compNewMatch[1].trim();
  else {
    const meta = byOldLoanNumber.get(oldLoanNumber.toUpperCase());
    if (meta?.newLoanNumber) newLoanNumber = meta.newLoanNumber;
  }
  if (newLoanNumber && newLoanNumber.toUpperCase() === oldLoanNumber.toUpperCase()) {
    newLoanNumber = '';
  }

  let periodNumber: number | null = null;
  const periodMatch = desc.match(/(?:\b(?:bln|bulan|angsuran)\s*ke[-\s]*|\/B)(\d+)\b/i);
  if (periodMatch?.[1]) {
    const parsed = Number.parseInt(periodMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) periodNumber = parsed;
  }

  let memberSegment = '';
  const dashIdx = desc.indexOf('—');
  if (dashIdx !== -1) {
    memberSegment = cleanMemberSegment(desc.slice(dashIdx + 1));
  } else {
    const nrpNameMatch = desc.match(/\b(\d{5,18}\s*-\s*[^|[\]()•\n]+)/);
    if (nrpNameMatch?.[1]) memberSegment = cleanMemberSegment(nrpNameMatch[1]);
  }

  const effectiveYmd = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at) || '';

  return {
    oldLoanNumber,
    newLoanNumber,
    periodNumber,
    memberSegment,
    hasExplicitTopupMarker,
    isKwMigrasi,
    effectiveYmd,
  };
}

function enrichDisbursementDescription<T extends CashFlowItemLike>(
  tx: T,
  relations: TopupLoanRelationMeta[]
): T {
  if (tx.isOpeningRow || tx.direction !== 'out' || !isDisbursementCategory(tx.kategori)) return tx;
  if (relations.length === 0) return tx;

  const oldLoanNumbers = Array.from(new Set(relations.map((r) => r.oldLoanNumber).filter(Boolean)));
  if (oldLoanNumbers.length === 0) return tx;

  const desc = tx.deskripsi;
  const descUpper = desc.toUpperCase();
  if (
    descUpper.includes('POTONG PELUNASAN') &&
    oldLoanNumbers.every((n) => descUpper.includes(n.toUpperCase()))
  ) {
    return tx;
  }

  const totalSettlement = relations.reduce((s, r) => s + r.settlementAmount, 0);
  const oldLabel = oldLoanNumbers.join(', ');
  const potongTopupRegex = /Potong\s+Top-Up:?\s*Rp\s*([\d.,]+)/i;
  const existingMatch = desc.match(potongTopupRegex);
  if (existingMatch) {
    const parsedAmt = Number.parseInt(existingMatch[1].replace(/[^\d]/g, ''), 10);
    const effectiveAmt = totalSettlement > 0 ? totalSettlement : Number.isFinite(parsedAmt) ? parsedAmt : 0;
    const replacement =
      effectiveAmt > 0
        ? `Potong Pelunasan ${oldLabel} Rp ${Math.round(effectiveAmt).toLocaleString('id-ID')}`
        : `Potong Pelunasan ${oldLabel}`;
    return { ...tx, deskripsi: desc.replace(potongTopupRegex, replacement) };
  }

  if (totalSettlement <= 0) return tx;
  const cutText = `Potong Pelunasan ${oldLabel} Rp ${Math.round(totalSettlement).toLocaleString('id-ID')}`;
  if (/Tenor\s+\d+\s+Bln\)$/i.test(desc)) {
    return { ...tx, deskripsi: desc.replace(/\)$/, `, ${cutText})`) };
  }
  return { ...tx, deskripsi: `${desc} • ${cutText}` };
}

export function consolidateTopupRows<T extends CashFlowItemLike>(
  transactions: T[],
  relations: TopupLoanRelationMeta[]
): T[] {
  if (transactions.length === 0) return [];

  const byOldLoanNumber = new Map<string, TopupLoanRelationMeta>();
  const byNewLoanId = new Map<string, TopupLoanRelationMeta[]>();
  const byNewLoanNumber = new Map<string, TopupLoanRelationMeta[]>();

  for (const rel of relations) {
    if (rel.oldLoanNumber) byOldLoanNumber.set(rel.oldLoanNumber.toUpperCase(), rel);
    if (rel.newLoanId) {
      const list = byNewLoanId.get(rel.newLoanId) ?? [];
      list.push(rel);
      byNewLoanId.set(rel.newLoanId, list);
    }
    if (rel.newLoanNumber) {
      const key = rel.newLoanNumber.toUpperCase();
      const list = byNewLoanNumber.get(key) ?? [];
      list.push(rel);
      byNewLoanNumber.set(key, list);
    }
  }

  const disbursementDates = new Set<string>();
  for (const tx of transactions) {
    if ((tx.direction === 'out' || tx.kas_keluar > 0) && isDisbursementCategory(tx.kategori)) {
      const ymd = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (ymd) disbursementDates.add(ymd);
    }
  }

  const migrasiDateCounts = new Map<string, number>();
  for (const tx of transactions) {
    const info = parseTopupSettlementRowInfo(tx, byOldLoanNumber);
    if (info && info.isKwMigrasi && info.effectiveYmd) {
      const key = `${info.oldLoanNumber.toUpperCase()}::${info.effectiveYmd}`;
      migrasiDateCounts.set(key, (migrasiDateCounts.get(key) ?? 0) + 1);
    }
  }

  type CandidateEntry = {
    tx: T;
    info: NonNullable<ReturnType<typeof parseTopupSettlementRowInfo>>;
    groupDateYmd: string;
  };

  const processedRows: Array<
    | { kind: 'passthrough'; tx: T }
    | { kind: 'group'; groupKey: string }
  > = [];
  const groups = new Map<string, CandidateEntry[]>();

  for (const rawTx of transactions) {
    if ((rawTx.direction === 'out' || rawTx.kas_keluar > 0) && isDisbursementCategory(rawTx.kategori)) {
      const matchedRels: TopupLoanRelationMeta[] = [];
      if (rawTx.reference_id && byNewLoanId.has(rawTx.reference_id)) {
        matchedRels.push(...(byNewLoanId.get(rawTx.reference_id) ?? []));
      }
      if (matchedRels.length === 0) {
        for (const code of extractContractCodes(rawTx.deskripsi)) {
          const list = byNewLoanNumber.get(code.toUpperCase());
          if (list) matchedRels.push(...list);
        }
      }
      processedRows.push({
        kind: 'passthrough',
        tx: matchedRels.length > 0 ? enrichDisbursementDescription(rawTx, matchedRels) : rawTx,
      });
      continue;
    }

    const info = parseTopupSettlementRowInfo(rawTx, byOldLoanNumber);
    if (!info) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    const meta = byOldLoanNumber.get(info.oldLoanNumber.toUpperCase());
    let isTopupSettlement = info.hasExplicitTopupMarker;

    if (!isTopupSettlement && info.isKwMigrasi) {
      if (meta) {
        if (!meta.topupDate || !info.effectiveYmd || info.effectiveYmd >= meta.topupDate) {
          isTopupSettlement = true;
        }
      } else if (info.effectiveYmd) {
        const countOnDate =
          migrasiDateCounts.get(`${info.oldLoanNumber.toUpperCase()}::${info.effectiveYmd}`) ?? 0;
        if (countOnDate >= 2 && disbursementDates.has(info.effectiveYmd)) {
          isTopupSettlement = true;
        }
      }
    }

    if (!isTopupSettlement) {
      processedRows.push({ kind: 'passthrough', tx: rawTx });
      continue;
    }

    const resolvedNewLoanNumber = info.newLoanNumber || meta?.newLoanNumber || '';
    const groupDateYmd =
      meta?.topupDate && info.effectiveYmd > meta.topupDate
        ? meta.topupDate
        : info.effectiveYmd || meta?.topupDate || '';
    const groupKey = `${info.oldLoanNumber.toUpperCase()}::${(
      resolvedNewLoanNumber || 'TOPUP'
    ).toUpperCase()}::${groupDateYmd}`;

    const entry: CandidateEntry = {
      tx: rawTx,
      info: { ...info, newLoanNumber: resolvedNewLoanNumber },
      groupDateYmd,
    };

    const existing = groups.get(groupKey);
    if (existing) existing.push(entry);
    else {
      groups.set(groupKey, [entry]);
      processedRows.push({ kind: 'group', groupKey });
    }
  }

  const result: T[] = [];
  for (const item of processedRows) {
    if (item.kind === 'passthrough') {
      result.push(item.tx);
      continue;
    }
    const entries = groups.get(item.groupKey);
    if (!entries || entries.length === 0) continue;

    if (entries.length === 1) {
      const single = entries[0];
      const normalizedTx: T = {
        ...single.tx,
        kategori:
          single.info.hasExplicitTopupMarker || single.info.newLoanNumber
            ? 'pelunasan_topup'
            : single.tx.kategori,
      };
      if (single.groupDateYmd && extractValidYmd(single.tx.transaction_date) !== single.groupDateYmd) {
        normalizedTx.transaction_date = single.groupDateYmd;
        normalizedTx.tanggal = formatYmdToLocaleId(single.groupDateYmd);
      }
      result.push(normalizedTx);
      continue;
    }

    const sortedEntries = [...entries].sort((a, b) => {
      const pA = a.info.periodNumber ?? Number.MAX_SAFE_INTEGER;
      const pB = b.info.periodNumber ?? Number.MAX_SAFE_INTEGER;
      if (pA !== pB) return pA - pB;
      return a.tx.id.localeCompare(b.tx.id);
    });

    const first = sortedEntries[0];
    const oldLoanNumber = first.info.oldLoanNumber;
    const newLoanNumber =
      sortedEntries.find((e) => e.info.newLoanNumber)?.info.newLoanNumber || '';
    const memberSegment =
      sortedEntries.find((e) => e.info.memberSegment)?.info.memberSegment || '';
    const validPeriods = sortedEntries
      .map((e) => e.info.periodNumber)
      .filter((p): p is number => typeof p === 'number' && p > 0);

    let terminSuffix = `(${sortedEntries.length} Termin)`;
    if (validPeriods.length > 0) {
      const minBln = Math.min(...validPeriods);
      const maxBln = Math.max(...validPeriods);
      terminSuffix =
        minBln === maxBln
          ? `(${sortedEntries.length} Termin: Bln ke-${minBln})`
          : `(${sortedEntries.length} Termin: Bln ke-${minBln} s/d ke-${maxBln})`;
    }

    const memberPart = memberSegment ? ` • ${memberSegment}` : '';
    const consolidatedDescription = newLoanNumber
      ? `Pelunasan Pinjaman (${oldLoanNumber}) Potong Hutang Terbaru ${newLoanNumber}${memberPart} ${terminSuffix}`
      : `Pelunasan Pinjaman (${oldLoanNumber}) Kompensasi Top-Up${memberPart} ${terminSuffix}`;
    const totalKasMasuk = sortedEntries.reduce((s, e) => s + e.tx.kas_masuk, 0);
    const groupDateYmd = first.groupDateYmd;

    result.push({
      ...first.tx,
      id: `topup-group-${first.tx.id}`,
      tanggal: groupDateYmd ? formatYmdToLocaleId(groupDateYmd) : first.tx.tanggal,
      transaction_date: groupDateYmd || first.tx.transaction_date,
      deskripsi: consolidatedDescription,
      kategori: 'pelunasan_topup',
      kas_masuk: totalKasMasuk,
      kas_keluar: 0,
      saldo_berjalan: 0,
      isTopupGroup: true,
      topupOldLoanNumber: oldLoanNumber,
      topupNewLoanNumber: newLoanNumber || undefined,
      subRows: sortedEntries.map((e) => e.tx),
    });
  }

  return result;
}

function compareChronological(a: CashFlowItemLike, b: CashFlowItemLike): number {
  if (a.isOpeningRow && !b.isOpeningRow) return -1;
  if (!a.isOpeningRow && b.isOpeningRow) return 1;
  const dateA = extractValidYmd(a.transaction_date) || extractValidYmd(a.created_at) || '';
  const dateB = extractValidYmd(b.transaction_date) || extractValidYmd(b.created_at) || '';
  if (dateA !== dateB) return dateA < dateB ? -1 : 1;
  const crA = String(a.created_at || '');
  const crB = String(b.created_at || '');
  if (crA !== crB) return crA < crB ? -1 : 1;
  return a.id.localeCompare(b.id);
}

export function calculateRepaymentPortions(params: {
  amountPaid: number;
  targetAmount: number;
  scheduleMarginPortion?: number | null;
  loanCostPrice?: number | null;
  loanMarkupAmount?: number | null;
  loanTotalAmount?: number | null;
}): { principalPortion: number; marginPortion: number } {
  const paid = Math.max(0, Math.round(params.amountPaid || 0));
  if (paid <= 0) return { principalPortion: 0, marginPortion: 0 };

  const target = Math.max(0, Math.round(params.targetAmount || 0));
  const schedMargin = Math.max(0, Math.round(params.scheduleMarginPortion || 0));
  const loanMarkup = Math.max(0, Math.round(params.loanMarkupAmount || 0));
  const loanTotal = Math.max(
    0,
    Math.round(params.loanTotalAmount || 0) ||
      Math.round(params.loanCostPrice || 0) + loanMarkup
  );

  if (target > 0 && paid > target + 5) {
    if (loanMarkup > 0 && loanTotal > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
    if (schedMargin > 0) {
      const marginPortion = Math.min(paid, Math.round((paid * schedMargin) / target));
      return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
    }
  }

  if (schedMargin > 0 && target > 0) {
    const isExactOrFull = paid >= target || Math.abs(target - paid) <= 5;
    const marginPortion = isExactOrFull
      ? Math.min(paid, schedMargin)
      : Math.min(paid, Math.round((paid * schedMargin) / target));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  if (loanMarkup > 0 && loanTotal > 0) {
    const marginPortion = Math.min(paid, Math.round((paid * loanMarkup) / loanTotal));
    return { principalPortion: Math.max(0, paid - marginPortion), marginPortion };
  }

  return { principalPortion: paid, marginPortion: 0 };
}

export function resolveRepaymentEffectiveYmd(r: {
  payment_method?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  transaction_date?: string | null;
  payment_date?: string | null;
}): string | null {
  const method = String(r.payment_method || '').trim().toUpperCase();
  if (method !== 'POTONG_SIMPANAN_KLIRING' && !isTopupCompensationPaymentMethod(method)) {
    const py = Number(r.period_year);
    const pm = Number(r.period_month);
    if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
      return getEffectivePeriodDateIso(py, pm);
    }
  }
  return extractValidYmd(r.transaction_date) || extractValidYmd(r.payment_date);
}

export interface FiscalMemberDepositQueryRow {
  id: string;
  deposit_type_code?: string | null;
  status?: string | null;
  balance: number;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  created_at: string;
}

export interface FiscalDepositTxQueryRow {
  member_deposit_id: string;
  transaction_type: string;
  amount: number;
  for_year: number | null;
  for_month: number | null;
  transaction_date: string | null;
  created_at: string;
}

export interface FiscalLoanQueryRow {
  id: string;
  loan_number?: string | null;
  member_id: string;
  refinanced_loan_id?: string | null;
  topup_settlement_amount?: number | null;
  amount: number;
  principal_amount: number;
  cost_price?: number | null;
  markup_amount?: number | null;
  sisa_pinjaman: number | null;
  status: string;
  transaction_date: string | null;
  disbursed_at: string | null;
  start_date: string | null;
  approved_at?: string | null;
  created_at: string;
  notes?: string | null;
  item_description?: string | null;
  remaining_principal?: number | null;
  paid_principal?: number | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  payment_history_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  member_nrp?: string | null;
  member_nama?: string | null;
}

export interface FiscalRepaymentQueryRow {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  principal_portion: number;
  margin_portion: number;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string | null;
  payment_date: string | null;
  payment_method: string | null;
  receipt_number: string | null;
  notes: string | null;
  created_at: string;
  sched_period_number?: number | null;
  sched_target_amount: number | null;
  sched_margin_portion: number | null;
  sched_paid_amount: number | null;
  sched_status: string | null;
  loan_number?: string | null;
  member_id?: string | null;
  loan_amount: number | null;
  loan_principal_amount: number | null;
  loan_cost_price: number | null;
  loan_markup_amount: number | null;
  loan_item_description?: string | null;
  loan_status?: string | null;
  member_nrp?: string | null;
  member_nama?: string | null;
}

export interface FiscalYearClosingShuQueryRow {
  id?: string | null;
  fiscal_year: number;
  closing_date?: string | null;
  shu_accrued_payable?: number | null;
  status?: string | null;
}

export interface TitipanShuCashFlowQueryRow {
  id?: string | null;
  direction?: string | null;
  amount: number;
  category?: string | null;
  eff_date?: string | null;
  transaction_date?: string | null;
  created_at?: string | null;
}

export interface ParsedEngine1LoanInfo {
  loan: FiscalLoanQueryRow;
  paymentHistory: LoanPaymentHistoryEntry[];
  monthlySummary: Record<string, LoanMonthlySummaryBucket>;
  yearlySummary: Record<string, LoanYearlySummaryBucket>;
  hasEngine1Json: boolean;
  isClearanceClosed: boolean;
}

export interface LoanMarginRealizationItem {
  loanId: string;
  loanNumber: string | null;
  loanStatus: string | null;
  loanItemDescription: string | null;
  memberName: string;
  memberNrp: string;
  receiptNumber: string;
  periodNumber: number | null;
  effectiveDate: string;
  paidAmount: number;
  principalPortion: number;
  marginPortion: number;
}

const CLEARANCE_CLOSED_REASONS: ReadonlySet<string> = new Set([
  'KOMPENSASI_KLIRING',
  'CONVERTED_TO_SETTLEMENT_DEBT',
  'RESIGNATION_SETTLED',
  'KLIRING_RESIGN',
]);

const SKIPPED_LOAN_STATUSES: ReadonlySet<string> = new Set([
  'pending',
  'rejected',
  'draft',
  'ditolak',
  'cancelled',
]);

const CLOSED_LOAN_STATUSES: ReadonlySet<string> = new Set([
  'paid_off',
  'completed',
  'lunas',
  'paid',
  'settled',
]);

export function resolveEngine1EntryEffectiveYmd(entry: LoanPaymentHistoryEntry): string | null {
  const entryDate = extractValidYmd(entry.date);
  const entryPeriod = isValidPeriodKey(entry.period) ? entry.period : null;
  if (entry.kind === 'REGULAR' && entryPeriod) {
    if (entryDate && entryDate.slice(0, 7) === entryPeriod) {
      return entryDate;
    }
    const py = Number(entryPeriod.slice(0, 4));
    const pm = Number(entryPeriod.slice(5, 7));
    return getEffectivePeriodDateIso(py, pm);
  }
  if (entryDate) return entryDate;
  if (entryPeriod) {
    const py = Number(entryPeriod.slice(0, 4));
    const pm = Number(entryPeriod.slice(5, 7));
    return getEffectivePeriodDateIso(py, pm);
  }
  return null;
}

export function indexEngine1Loans(loans: FiscalLoanQueryRow[]): {
  byId: Map<string, ParsedEngine1LoanInfo>;
  engine1LoanIds: Set<string>;
} {
  const byId = new Map<string, ParsedEngine1LoanInfo>();
  const engine1LoanIds = new Set<string>();

  for (const loan of loans) {
    const paymentHistory = parseLoanPaymentHistoryJson(loan.payment_history_json);
    const monthlySummary = parseLoanMonthlySummaryJson(loan.monthly_summary_json);
    const yearlySummary = parseLoanYearlySummaryJson(loan.yearly_summary_json);
    const closedReasonUpper = String(loan.closed_reason || '').trim().toUpperCase();
    const isClearanceClosed = CLEARANCE_CLOSED_REASONS.has(closedReasonUpper);
    const hasEngine1Json =
      paymentHistory.length > 0 ||
      Object.keys(monthlySummary).length > 0 ||
      Object.keys(yearlySummary).length > 0 ||
      isClearanceClosed;

    if (hasEngine1Json) {
      engine1LoanIds.add(loan.id);
    }

    byId.set(loan.id, {
      loan,
      paymentHistory,
      monthlySummary,
      yearlySummary,
      hasEngine1Json,
      isClearanceClosed,
    });
  }

  return { byId, engine1LoanIds };
}

/**
 * Menghitung sisa pokok 1 baris pinjaman as-of `endDate` dengan prioritas Engine 1 JSON
 * (`payment_history_json` / `monthly_summary_json` / `yearly_summary_json`) dan fallback
 * read-only ke `loan_repayments` hanya bila Engine 1 JSON kosong.
 */
export function computeSingleLoanRemainingAsOf(
  info: ParsedEngine1LoanInfo,
  legacyRepayments: FiscalRepaymentQueryRow[],
  endDate: string
): number {
  const { loan, paymentHistory, monthlySummary, yearlySummary, hasEngine1Json, isClearanceClosed } = info;
  const statusLower = String(loan.status || '').trim().toLowerCase();
  if (SKIPPED_LOAN_STATUSES.has(statusLower)) return 0;

  const effDate =
    extractValidYmd(loan.transaction_date) ||
    extractValidYmd(loan.disbursed_at) ||
    extractValidYmd(loan.start_date) ||
    extractValidYmd(loan.approved_at) ||
    extractValidYmd(loan.created_at);
  if (effDate && effDate > endDate) return 0;

  const principal = Math.max(
    0,
    toIntRupiah(loan.principal_amount, 0) > 0
      ? toIntRupiah(loan.principal_amount, 0)
      : toIntRupiah(loan.amount, 0)
  );
  const isClosedStatus = CLOSED_LOAN_STATUSES.has(statusLower);
  const endPeriod = endDate.slice(0, 7);

  if (hasEngine1Json) {
    const closedYmd = extractValidYmd(loan.closed_at);
    if (isClearanceClosed && isClosedStatus && closedYmd && endDate >= closedYmd) {
      return 0;
    }

    if (paymentHistory.length > 0) {
      let paidUpToEnd = 0;
      let paidAfterEnd = 0;
      for (const entry of paymentHistory) {
        const amt = Math.max(0, toIntRupiah(entry.amount, 0));
        if (amt <= 0) continue;
        const entryEff = resolveEngine1EntryEffectiveYmd(entry);
        if (entryEff && entryEff > endDate) paidAfterEnd += amt;
        else paidUpToEnd += amt;
      }

      if (isClosedStatus && paidAfterEnd === 0) {
        return 0;
      }

      const explicitRem =
        loan.remaining_principal !== null && loan.remaining_principal !== undefined
          ? Math.max(0, toIntRupiah(loan.remaining_principal, 0))
          : null;
      const explicitPaid = Math.max(0, toIntRupiah(loan.paid_principal, 0));

      if (isClosedStatus) {
        return Math.min(principal || paidAfterEnd, paidAfterEnd);
      }
      if (explicitRem !== null && (explicitRem > 0 || explicitPaid > 0)) {
        return Math.min(principal || explicitRem + paidAfterEnd, explicitRem + paidAfterEnd);
      }
      return Math.max(0, principal - paidUpToEnd);
    }

    const monthlyKeys = Object.keys(monthlySummary)
      .filter((k) => isValidPeriodKey(k) && k <= endPeriod)
      .sort();
    if (monthlyKeys.length > 0) {
      const latestBucket = monthlySummary[monthlyKeys[monthlyKeys.length - 1]!]!;
      return Math.max(0, toIntRupiah(latestBucket.remaining, 0));
    }

    if (Object.keys(monthlySummary).length > 0) {
      return principal;
    }

    if (Object.keys(yearlySummary).length > 0) {
      if (isClosedStatus && (!closedYmd || endDate >= closedYmd)) {
        return 0;
      }
      const endYearKey = endDate.slice(0, 4);
      const yearKeys = Object.keys(yearlySummary)
        .filter((y) => /^\d{4}$/.test(y) && y <= endYearKey)
        .sort();
      if (yearKeys.length > 0) {
        return Math.max(0, toIntRupiah(yearlySummary[yearKeys[yearKeys.length - 1]!]!.end_remaining, 0));
      }
      return principal;
    }

    if (isClearanceClosed && isClosedStatus) {
      return closedYmd && endDate < closedYmd ? principal : 0;
    }
  }

  // Fallback read-only pra-cutover ke loan_repayments / sisa_pinjaman
  let paidUpToEnd = 0;
  let paidAfterEnd = 0;
  for (const r of legacyRepayments) {
    const amt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (amt <= 0) continue;
    const repayEff = resolveRepaymentEffectiveYmd(r) || extractValidYmd(r.created_at);
    if (repayEff && repayEff > endDate) paidAfterEnd += amt;
    else paidUpToEnd += amt;
  }

  if (loan.sisa_pinjaman !== null && loan.sisa_pinjaman !== undefined) {
    const currentRem = isClosedStatus ? 0 : Math.max(0, toIntRupiah(loan.sisa_pinjaman, 0));
    return Math.min(principal || currentRem + paidAfterEnd, currentRem + paidAfterEnd);
  }
  return isClosedStatus && paidAfterEnd === 0 ? 0 : Math.max(0, principal - paidUpToEnd);
}

function isEngine1SaldoAwalEntry(entry: LoanPaymentHistoryEntry): boolean {
  const methodUpper = String(entry.method || '').trim().toUpperCase();
  const refUpper = String(entry.ref || '').trim().toUpperCase();
  return (
    methodUpper === 'SALDO_AWAL' ||
    methodUpper === 'SALDO_AWAL_MIGRASI' ||
    methodUpper === 'MIGRASI_AWAL' ||
    refUpper.startsWith('KW-MIGRASI/')
  );
}

/**
 * Mengagregasi realisasi margin pembiayaan barang & item rincian pinjaman untuk rentang `startDate..endDate`
 * dari Engine 1 JSON (`payment_history_json` / `monthly_summary_json`), dengan fallback read-only
 * `loan_repayments` HANYA untuk pinjaman pra-cutover yang belum memiliki Engine 1 JSON.
 */
export function collectLoanMarginRealizationsForRange(params: {
  loans: FiscalLoanQueryRow[];
  engine1ById: Map<string, ParsedEngine1LoanInfo>;
  engine1LoanIds: Set<string>;
  cleanedAllRepayments: FiscalRepaymentQueryRow[];
  startDate: string;
  endDate: string;
}): { totalLoanMargin: number; items: LoanMarginRealizationItem[] } {
  const { loans, engine1ById, engine1LoanIds, cleanedAllRepayments, startDate, endDate } = params;
  let totalLoanMargin = 0;
  const items: LoanMarginRealizationItem[] = [];

  for (const loan of loans) {
    const info = engine1ById.get(loan.id);
    if (!info || !info.hasEngine1Json) continue;
    const statusLower = String(loan.status || '').trim().toLowerCase();
    if (SKIPPED_LOAN_STATUSES.has(statusLower)) continue;

    const totalAkad = Math.max(
      0,
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(loan.markup_amount, 0));

    if (info.paymentHistory.length > 0) {
      for (const entry of info.paymentHistory) {
        if (entry.kind === 'KOMPENSASI_TOPUP') continue;
        if (isEngine1SaldoAwalEntry(entry) || isTopupCompensationPaymentMethod(entry.method)) {
          continue;
        }
        const paidAmt = Math.max(0, toIntRupiah(entry.amount, 0));
        if (paidAmt <= 0) continue;

        const pDate = resolveEngine1EntryEffectiveYmd(entry);
        if (!pDate || pDate < startDate || pDate > endDate) continue;

        const marginPortion =
          totalAkad > 0 && totalMargin > 0
            ? Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin))
            : 0;
        const principalPortion = Math.max(0, paidAmt - marginPortion);

        totalLoanMargin += marginPortion;
        items.push({
          loanId: loan.id,
          loanNumber: loan.loan_number ?? null,
          loanStatus: loan.status ?? null,
          loanItemDescription: loan.item_description ?? null,
          memberName: loan.member_nama || 'Pelanggan Umum',
          memberNrp: loan.member_nrp || '',
          receiptNumber: entry.ref || `PAY-${loan.id.slice(0, 8).toUpperCase()}`,
          periodNumber: entry.from_term === entry.to_term ? entry.from_term : null,
          effectiveDate: pDate,
          paidAmount: paidAmt,
          principalPortion,
          marginPortion,
        });
      }
      continue;
    }

    if (totalMargin > 0 && totalAkad > 0 && Object.keys(info.monthlySummary).length > 0) {
      const startPeriod = startDate.slice(0, 7);
      const endPeriod = endDate.slice(0, 7);
      for (const [periodKey, bucket] of Object.entries(info.monthlySummary)) {
        if (!isValidPeriodKey(periodKey) || periodKey < startPeriod || periodKey > endPeriod) {
          continue;
        }
        const paidAmt = Math.max(0, toIntRupiah(bucket.paid, 0));
        if (paidAmt <= 0) continue;
        const pDate = getEffectivePeriodDateIso(
          Number(periodKey.slice(0, 4)),
          Number(periodKey.slice(5, 7))
        );
        if (pDate < startDate || pDate > endDate) continue;

        const marginPortion = Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin));
        const principalPortion = Math.max(0, paidAmt - marginPortion);
        totalLoanMargin += marginPortion;
        items.push({
          loanId: loan.id,
          loanNumber: loan.loan_number ?? null,
          loanStatus: loan.status ?? null,
          loanItemDescription: loan.item_description ?? null,
          memberName: loan.member_nama || 'Pelanggan Umum',
          memberNrp: loan.member_nrp || '',
          receiptNumber: `SUM-${periodKey}`,
          periodNumber: null,
          effectiveDate: pDate,
          paidAmount: paidAmt,
          principalPortion,
          marginPortion,
        });
      }
    }
  }

  // Fallback read-only pra-cutover ke loan_repayments untuk akad yang Engine 1 JSON-nya kosong
  for (const r of cleanedAllRepayments) {
    if (r.loan_id && engine1LoanIds.has(r.loan_id)) continue;
    const methodUpper = String(r.payment_method || '').trim().toUpperCase();
    if (methodUpper === 'SALDO_AWAL' || isTopupCompensationPaymentMethod(methodUpper)) continue;
    const paidAmt = Math.max(0, toIntRupiah(r.amount_paid, 0));
    if (paidAmt <= 0) continue;

    const pDate = resolveRepaymentEffectiveYmd(r);
    if (!pDate || pDate < startDate || pDate > endDate) continue;

    if (r.schedule_id && r.sched_status) {
      const schedSt = String(r.sched_status).trim().toLowerCase();
      if (toIntRupiah(r.sched_paid_amount, 0) <= 0 || schedSt === 'unpaid') continue;
    }

    const totalAkad = Math.max(
      0,
      toIntRupiah(r.loan_principal_amount, 0) > 0
        ? toIntRupiah(r.loan_principal_amount, 0)
        : toIntRupiah(r.loan_amount, 0)
    );
    const totalMargin = Math.max(0, toIntRupiah(r.loan_markup_amount, 0));
    const explicitMargin = Math.max(0, toIntRupiah(r.margin_portion, 0));

    let marginPortion = 0;
    let principalPortion = 0;
    if (totalAkad > 0 && totalMargin > 0) {
      marginPortion = Math.min(paidAmt, Math.round((paidAmt / totalAkad) * totalMargin));
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else if (explicitMargin > 0) {
      marginPortion = explicitMargin;
      principalPortion = Math.max(0, paidAmt - marginPortion);
    } else {
      const portions = calculateRepaymentPortions({
        amountPaid: paidAmt,
        targetAmount: toIntRupiah(r.sched_target_amount, paidAmt),
        scheduleMarginPortion: r.sched_margin_portion,
        loanCostPrice: r.loan_cost_price,
        loanMarkupAmount: r.loan_markup_amount,
        loanTotalAmount: totalAkad,
      });
      marginPortion = portions.marginPortion;
      principalPortion = portions.principalPortion;
    }

    totalLoanMargin += marginPortion;
    items.push({
      loanId: r.loan_id || r.id,
      loanNumber: r.loan_number ?? null,
      loanStatus: r.loan_status ?? null,
      loanItemDescription: r.loan_item_description ?? null,
      memberName: r.member_nama || 'Pelanggan Umum',
      memberNrp: r.member_nrp || '',
      receiptNumber: r.receipt_number || `PAY-${r.id.slice(0, 8).toUpperCase()}`,
      periodNumber:
        r.sched_period_number !== null && r.sched_period_number !== undefined
          ? Number(r.sched_period_number)
          : null,
      effectiveDate: pDate,
      paidAmount: paidAmt,
      principalPortion,
      marginPortion,
    });
  }

  return { totalLoanMargin, items };
}

/**
 * Menghitung kewajiban simpanan anggota as-of `(targetYear, targetMonth)` / `endDate`
 * dari Engine 2 (`member_deposits.monthly_summary_json`), dengan fallback read-only ke
 * `deposit_transactions` HANYA untuk rekening pra-cutover yang `monthly_summary_json`-nya `'{}'`.
 */
export function computeMemberSavingsAsOf(params: {
  memberDeposits: FiscalMemberDepositQueryRow[];
  depositTransactions: FiscalDepositTxQueryRow[];
  targetYear: number;
  targetMonth: number;
  endDate: string;
}): {
  totalMemberSavings: number;
  totalDepositsIn: number;
  totalWithdrawalsOut: number;
} {
  const { memberDeposits, depositTransactions, targetYear, targetMonth, endDate } = params;
  const targetPeriod = `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}`;

  const engine2DepositIds = new Set<string>();
  let engine2TotalSavings = 0;
  let engine2TotalIn = 0;
  let engine2TotalOut = 0;

  for (const md of memberDeposits) {
    const monthlySummary = parseDepositSummaryJson(md.monthly_summary_json);
    const allPeriodKeys = Object.keys(monthlySummary)
      .filter((k) => isValidPeriodKey(k))
      .sort();

    if (allPeriodKeys.length > 0) {
      engine2DepositIds.add(md.id);
      const eligibleKeys = allPeriodKeys.filter((k) => k <= targetPeriod);
      if (eligibleKeys.length === 0) continue;

      for (const k of eligibleKeys) {
        const bucket = monthlySummary[k]!;
        engine2TotalIn += Math.max(0, toIntRupiah(bucket.in, 0));
        engine2TotalOut += Math.max(0, toIntRupiah(bucket.out, 0));
      }
      const latestKey = eligibleKeys[eligibleKeys.length - 1]!;
      engine2TotalSavings += Math.max(0, toIntRupiah(monthlySummary[latestKey]!.end_bal, 0));
    }
  }

  const mdIdsWithAnyLegacyTx = new Set<string>();
  let legacyDepositsIn = 0;
  let legacyWithdrawalsOut = 0;

  for (const tx of depositTransactions) {
    if (tx.member_deposit_id) {
      mdIdsWithAnyLegacyTx.add(tx.member_deposit_id);
      if (engine2DepositIds.has(tx.member_deposit_id)) continue;
    }
    const txType = String(tx.transaction_type || 'deposit').toLowerCase();
    if (txType === 'deposit' && tx.for_year !== null && tx.for_month !== null) {
      const fy = Number(tx.for_year);
      const fm = Number(tx.for_month);
      if (
        Number.isInteger(fy) &&
        Number.isInteger(fm) &&
        (fy > targetYear || (fy === targetYear && fm > targetMonth))
      ) {
        continue;
      }
    } else {
      const eff = extractValidYmd(tx.transaction_date) || extractValidYmd(tx.created_at);
      if (eff && eff > endDate) continue;
    }

    const amt = Math.max(0, toIntRupiah(tx.amount, 0));
    if (amt <= 0) continue;
    if (txType === 'withdrawal' || txType === 'termination') legacyWithdrawalsOut += amt;
    else legacyDepositsIn += amt;
  }

  for (const md of memberDeposits) {
    if (engine2DepositIds.has(md.id) || mdIdsWithAnyLegacyTx.has(md.id)) continue;
    const yearlySummary = parseDepositYearlySummaryJson(md.yearly_summary_json);
    const yearKeys = Object.keys(yearlySummary)
      .filter((y) => /^\d{4}$/.test(y) && Number(y) <= targetYear)
      .sort();
    if (yearKeys.length > 0) {
      const latestYear = yearlySummary[yearKeys[yearKeys.length - 1]!]!;
      const bal = Math.max(0, toIntRupiah(latestYear.end_bal, 0));
      legacyDepositsIn += bal;
      continue;
    }

    const mdDate = extractValidYmd(md.created_at);
    if (!mdDate || mdDate <= endDate) {
      const bal = Math.max(0, toIntRupiah(md.balance, 0));
      if (bal > 0) legacyDepositsIn += bal;
    }
  }

  const legacySavings = Math.max(0, legacyDepositsIn - legacyWithdrawalsOut);
  return {
    totalMemberSavings: engine2TotalSavings + legacySavings,
    totalDepositsIn: engine2TotalIn + legacyDepositsIn,
    totalWithdrawalsOut: engine2TotalOut + legacyWithdrawalsOut,
  };
}

/**
 * Menghitung liabilitas `Titipan SHU Belum Diambil` (`closing_shu_accrued_payable`) as-of `endDate`:
 * total `fiscal_year_closings.shu_accrued_payable` (status CLOSED, `closing_date <= endDate`)
 * dikurangi total arus kas keluar `PEMBAYARAN_TITIPAN_SHU` hingga `endDate`.
 */
export function computeShuAccruedPayableAsOf(params: {
  closedYearClosings: FiscalYearClosingShuQueryRow[];
  titipanShuCashFlows: TitipanShuCashFlowQueryRow[];
  endDate: string;
}): number {
  const { closedYearClosings, titipanShuCashFlows, endDate } = params;

  let totalAccrued = 0;
  for (const fyc of closedYearClosings) {
    const statusUpper = String(fyc.status ?? 'CLOSED').trim().toUpperCase();
    if (statusUpper !== 'CLOSED') continue;
    const fallbackClosingDate =
      Number.isInteger(Number(fyc.fiscal_year)) && Number(fyc.fiscal_year) >= 1900
        ? `${Number(fyc.fiscal_year)}-12-31`
        : '1970-01-01';
    const closingYmd = extractValidYmd(fyc.closing_date) || fallbackClosingDate;
    if (closingYmd > endDate) continue;
    totalAccrued += Math.max(0, toIntRupiah(fyc.shu_accrued_payable, 0));
  }

  let totalPaidOut = 0;
  for (const cf of titipanShuCashFlows) {
    if (String(cf.direction || '').trim().toLowerCase() !== 'out') continue;
    if (normalizeCategoryKey(cf.category) !== 'PEMBAYARAN_TITIPAN_SHU') continue;
    const effYmd =
      extractValidYmd(cf.eff_date) ||
      extractValidYmd(cf.transaction_date) ||
      extractValidYmd(cf.created_at);
    if (effYmd && effYmd > endDate) continue;
    totalPaidOut += Math.max(0, toIntRupiah(cf.amount, 0));
  }

  return Math.max(0, totalAccrued - totalPaidOut);
}

// ─── Row Normalization ───────────────────────────────────────────────────────

function normalizeSummaryRow(raw: Record<string, unknown>): FiscalMonthlySummaryRow {
  return {
    fiscal_year: toIntRupiah(raw.fiscal_year, 0),
    period_month: toIntRupiah(raw.period_month, 0),
    opening_cash: toIntRupiah(raw.opening_cash, 0),
    cash_in: toIntRupiah(raw.cash_in, 0),
    cash_out: toIntRupiah(raw.cash_out, 0),
    closing_cash: toIntRupiah(raw.closing_cash, 0),
    closing_loan_receivable: toIntRupiah(raw.closing_loan_receivable, 0),
    closing_bon_receivable: toIntRupiah(raw.closing_bon_receivable, 0),
    closing_member_savings: toIntRupiah(raw.closing_member_savings, 0),
    closing_supplier_debt: toIntRupiah(raw.closing_supplier_debt, 0),
    closing_shu_accrued_payable: toIntRupiah(raw.closing_shu_accrued_payable, 0),
    monthly_revenue: toIntRupiah(raw.monthly_revenue, 0),
    monthly_cogs: toIntRupiah(raw.monthly_cogs, 0),
    monthly_loan_margin: toIntRupiah(raw.monthly_loan_margin, 0),
    monthly_expenses: toIntRupiah(raw.monthly_expenses, 0),
    monthly_net_shu: toIntRupiah(raw.monthly_net_shu, 0),
    ytd_net_shu: toIntRupiah(raw.ytd_net_shu, 0),
    needs_recalc: toIntRupiah(raw.needs_recalc, 0),
    updated_at: String(raw.updated_at || new Date().toISOString()),
  };
}

// ─── Cascade Recalculate Engine & Lazy Freshness Guard ───────────────────────

export async function recalculateFiscalSummariesFrom(
  db: D1Database,
  fiscalYear: number,
  startMonth: number,
  endMonth: number
): Promise<FiscalMonthlySummaryRow[]> {
  const safeYear = Math.min(2100, Math.max(2000, Math.trunc(Number(fiscalYear) || 2026)));
  const clampedStart = Math.min(12, Math.max(1, Math.trunc(Number(startMonth) || 1)));
  const clampedEnd = Math.min(12, Math.max(1, Math.trunc(Number(endMonth) || 12)));
  const safeStart = Math.min(clampedStart, clampedEnd);
  const safeEnd = Math.max(clampedStart, clampedEnd);

  const prevYear = safeStart === 1 ? safeYear - 1 : safeYear;
  const prevMonth = safeStart === 1 ? 12 : safeStart - 1;

  // 1. Resolve opening cash & YTD SHU anchor before safeStart
  const [prevSummaryRaw, prevClosingRaw] = await Promise.all([
    db
      .prepare(
        'SELECT closing_cash, ytd_net_shu, needs_recalc FROM fiscal_monthly_summaries WHERE fiscal_year = ? AND period_month = ? LIMIT 1'
      )
      .bind(prevYear, prevMonth)
      .first<Record<string, unknown>>(),
    db
      .prepare(
        'SELECT closing_cash_balance FROM monthly_closings WHERE fiscal_year = ? AND period_month = ? LIMIT 1'
      )
      .bind(prevYear, prevMonth)
      .first<Record<string, unknown>>(),
  ]);

  let carryClosingCash = 0;
  if (prevSummaryRaw) {
    carryClosingCash = toIntRupiah(prevSummaryRaw.closing_cash, 0);
  } else if (
    prevClosingRaw &&
    prevClosingRaw.closing_cash_balance !== null &&
    prevClosingRaw.closing_cash_balance !== undefined
  ) {
    carryClosingCash = toIntRupiah(prevClosingRaw.closing_cash_balance, 0);
  } else if (safeStart === 1) {
    const yearStartDate = `${safeYear}-01-01`;
    const [priorCfRes, priorSalesRes] = await Promise.all([
      db
        .prepare(
          `SELECT id, direction, amount, category, reference_id, description, created_at
           FROM cash_flow
           WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
        )
        .bind(yearStartDate)
        .all<{
          id: string;
          direction: string;
          amount: number;
          category: string;
          reference_id: string | null;
          description: string | null;
          created_at: string;
        }>(),
      db
        .prepare(
          `SELECT id, paid_cash
           FROM sales
           WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
             AND paid_cash > 0
             AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?`
        )
        .bind(yearStartDate)
        .all<{ id: string; paid_cash: number }>(),
    ]);

    const dedupedPriorCf = deduplicateClearanceRows(priorCfRes.results ?? []);
    let bal = 0;
    const priorPosCfRefs = new Set<string>();
    let hasPriorPosWithoutRef = false;
    for (const r of dedupedPriorCf) {
      const amt = toIntRupiah(r.amount, 0);
      bal += String(r.direction || '').toLowerCase() === 'out' ? -amt : amt;
      if (isPosCashSaleCategory(r.category)) {
        if (r.reference_id) priorPosCfRefs.add(String(r.reference_id));
        else hasPriorPosWithoutRef = true;
      }
    }
    if (!hasPriorPosWithoutRef) {
      for (const s of priorSalesRes.results ?? []) {
        const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (cash > 0 && !priorPosCfRefs.has(s.id)) bal += cash;
      }
    }
    carryClosingCash = bal;
  } else {
    carryClosingCash = 0;
  }

  let ytdNetShuSoFar = 0;
  if (safeStart > 1) {
    if (prevSummaryRaw) {
      ytdNetShuSoFar = toIntRupiah(prevSummaryRaw.ytd_net_shu, 0);
    } else {
      const ytdFallbackRow = await db
        .prepare(
          'SELECT COALESCE(SUM(monthly_net_shu), 0) AS ytd_sum FROM fiscal_monthly_summaries WHERE fiscal_year = ? AND period_month < ?'
        )
        .bind(safeYear, safeStart)
        .first<{ ytd_sum: number }>();
      ytdNetShuSoFar = toIntRupiah(ytdFallbackRow?.ytd_sum, 0);
    }
  }

  // 2. Read all needed datasets ONCE for the full range up to rangeEnd
  const rangeStart = getMonthDateBounds(safeYear, safeStart).startDate;
  const rangeEnd = getMonthDateBounds(safeYear, safeEnd).endDate;

  const [
    rangeCfRes,
    rangeSalesRes,
    rangeSaleItemsRes,
    storeCreditSalesRes,
    allLoansRes,
    allRepaymentsRes,
    rangeOpnameRes,
    allDepositTxRes,
    allMemberDepositsRes,
    storeCreditPayRes,
    unpaidPurchasesRes,
    flexibleCreditsRes,
    allClosedYearClosingsRes,
    titipanShuPayoutsRes,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT id, direction, amount, category, reference_id, description,
                COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
                created_at
         FROM cash_flow
         WHERE COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, created_at ASC, id ASC`
      )
      .bind(rangeStart, rangeEnd)
      .all<{
        id: string;
        direction: string;
        amount: number;
        category: string;
        reference_id: string | null;
        description: string | null;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT s.id, s.sale_number, s.member_id, s.total_amount, s.paid_cash,
                COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) AS eff_date,
                s.created_at
         FROM sales s
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?
         ORDER BY eff_date ASC, s.created_at ASC, s.id ASC`
      )
      .bind(rangeStart, rangeEnd)
      .all<{
        id: string;
        sale_number: string | null;
        member_id: string | null;
        total_amount: number;
        paid_cash: number;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT si.sale_id, si.qty, si.buy_price AS item_buy_price, p.buy_price AS master_buy_price
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         LEFT JOIN products p ON p.id = si.product_id
         WHERE LOWER(COALESCE(s.sale_status, 'completed')) = 'completed'
           AND COALESCE(NULLIF(s.transaction_date, ''), substr(s.created_at, 1, 10)) BETWEEN ? AND ?`
      )
      .bind(rangeStart, rangeEnd)
      .all<{
        sale_id: string;
        qty: number;
        item_buy_price: number;
        master_buy_price: number | null;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, paid_credit,
                COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
                created_at
         FROM sales
         WHERE LOWER(COALESCE(sale_status, 'completed')) = 'completed'
           AND paid_credit > 0
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(rangeEnd)
      .all<{
        id: string;
        member_id: string | null;
        paid_credit: number;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT id, loan_number, member_id, refinanced_loan_id, topup_settlement_amount,
                amount, principal_amount, cost_price, markup_amount, sisa_pinjaman, status,
                transaction_date, disbursed_at, start_date, approved_at, created_at, notes,
                remaining_principal, paid_principal, closed_at, closed_reason,
                payment_history_json, monthly_summary_json, yearly_summary_json
         FROM loans`
      )
      .all<FiscalLoanQueryRow>(),
    db
      .prepare(
        `SELECT lr.id, lr.loan_id, lr.schedule_id, lr.amount_paid, lr.principal_portion,
                lr.margin_portion, lr.period_year, lr.period_month, lr.transaction_date,
                lr.payment_date, lr.payment_method, lr.receipt_number, lr.notes, lr.created_at,
                ls.target_amount AS sched_target_amount,
                ls.margin_portion AS sched_margin_portion,
                ls.paid_amount AS sched_paid_amount,
                ls.status AS sched_status,
                l.amount AS loan_amount,
                l.principal_amount AS loan_principal_amount,
                l.cost_price AS loan_cost_price,
                l.markup_amount AS loan_markup_amount
         FROM loan_repayments lr
         LEFT JOIN loan_schedules ls ON ls.id = lr.schedule_id
         LEFT JOIN loans l ON l.id = lr.loan_id`
      )
      .all<FiscalRepaymentQueryRow>(),
    db
      .prepare(
        `SELECT id, qty_in, qty_out, unit_cost, created_at
         FROM stock_opname_adjustments
         WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`
      )
      .bind(rangeStart, rangeEnd)
      .all<{
        id: string;
        qty_in: number;
        qty_out: number;
        unit_cost: number;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT member_deposit_id, transaction_type, amount, for_year, for_month, transaction_date, created_at
         FROM deposit_transactions`
      )
      .all<FiscalDepositTxQueryRow>(),
    db
      .prepare(
        `SELECT id, deposit_type_code, status, balance, monthly_summary_json, yearly_summary_json, created_at
         FROM member_deposits`
      )
      .all<FiscalMemberDepositQueryRow>(),
    db
      .prepare(
        `SELECT scp.sale_id, scp.member_id, scp.amount, s.member_id AS sale_member_id,
                COALESCE(NULLIF(scp.transaction_date, ''), NULLIF(scp.payment_date, ''), substr(scp.created_at, 1, 10)) AS eff_date,
                scp.created_at
         FROM store_credit_payments scp
         LEFT JOIN sales s ON s.id = scp.sale_id
         WHERE COALESCE(NULLIF(scp.transaction_date, ''), NULLIF(scp.payment_date, ''), substr(scp.created_at, 1, 10)) <= ?`
      )
      .bind(rangeEnd)
      .all<{
        sale_id: string | null;
        member_id: string | null;
        amount: number;
        sale_member_id: string | null;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT total_amount,
                COALESCE(NULLIF(purchase_date, ''), substr(created_at, 1, 10)) AS eff_date,
                created_at
         FROM purchases
         WHERE LOWER(COALESCE(payment_status, 'paid')) != 'paid'
           AND COALESCE(NULLIF(purchase_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(rangeEnd)
      .all<{
        total_amount: number;
        eff_date: string;
        created_at: string;
      }>(),
    db
      .prepare(
        `SELECT id, member_id, credit_type, total_principal_accumulated, total_paid,
                remaining_balance, status, additions_json, installments_json, opened_date, closed_at
         FROM flexible_credits`
      )
      .all<FlexibleCreditSummaryQueryRow>(),
    db
      .prepare(
        `SELECT id, fiscal_year, closing_date, shu_accrued_payable, status
         FROM fiscal_year_closings
         WHERE UPPER(COALESCE(status, 'CLOSED')) = 'CLOSED'`
      )
      .all<FiscalYearClosingShuQueryRow>(),
    db
      .prepare(
        `SELECT id, direction, amount, category,
                COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) AS eff_date,
                created_at
         FROM cash_flow
         WHERE LOWER(COALESCE(direction, '')) = 'out'
           AND UPPER(REPLACE(REPLACE(TRIM(COALESCE(category, '')), ' ', '_'), '-', '_')) = 'PEMBAYARAN_TITIPAN_SHU'
           AND COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) <= ?`
      )
      .bind(rangeEnd)
      .all<TitipanShuCashFlowQueryRow>(),
  ]);

  // Pre-index shared datasets in memory
  const rangeCfRows = rangeCfRes.results ?? [];
  const rangeSalesRows = rangeSalesRes.results ?? [];
  const storeCreditSales = storeCreditSalesRes.results ?? [];
  const storeCreditPayments = storeCreditPayRes.results ?? [];
  const allFlexibleCredits = flexibleCreditsRes.results ?? [];
  const allLoans = allLoansRes.results ?? [];
  const topupRelations = extractTopupRelationsFromLoans(
    allLoans.map((l) => ({
      id: l.id,
      loan_number: l.loan_number ?? null,
      refinanced_loan_id: l.refinanced_loan_id ?? null,
      topup_settlement_amount: l.topup_settlement_amount ?? null,
      transaction_date: l.transaction_date,
      disbursed_at: l.disbursed_at,
      approved_at: l.approved_at ?? null,
      created_at: l.created_at,
      notes: l.notes ?? null,
    }))
  );
  const { byId: engine1ById, engine1LoanIds } = indexEngine1Loans(allLoans);
  const opnameAdjustments = rangeOpnameRes.results ?? [];
  const allDepositTx = allDepositTxRes.results ?? [];
  const allMemberDeposits = allMemberDepositsRes.results ?? [];
  const unpaidPurchases = unpaidPurchasesRes.results ?? [];
  const closedYearClosings = allClosedYearClosingsRes.results ?? [];
  const titipanShuCashFlows = titipanShuPayoutsRes.results ?? [];

  const cogsBySaleId = new Map<string, number>();
  for (const si of rangeSaleItemsRes.results ?? []) {
    const qty = Math.max(0, toIntRupiah(si.qty, 0));
    const buyPrice =
      toIntRupiah(si.item_buy_price, 0) > 0
        ? toIntRupiah(si.item_buy_price, 0)
        : Math.max(0, toIntRupiah(si.master_buy_price, 0));
    const itemCost = qty * buyPrice;
    cogsBySaleId.set(si.sale_id, (cogsBySaleId.get(si.sale_id) || 0) + itemCost);
  }

  const repaymentsByLoan = new Map<string, FiscalRepaymentQueryRow[]>();
  for (const r of allRepaymentsRes.results ?? []) {
    if (!r.loan_id) continue;
    const bucket = repaymentsByLoan.get(r.loan_id) ?? [];
    bucket.push(r);
    repaymentsByLoan.set(r.loan_id, bucket);
  }

  const cleanedRepaymentsByLoan = new Map<string, FiscalRepaymentQueryRow[]>();
  const cleanedAllRepayments: FiscalRepaymentQueryRow[] = [];
  for (const [loanId, bucket] of repaymentsByLoan.entries()) {
    const cleaned = filterRedundantLegacyRepayments(bucket);
    cleanedRepaymentsByLoan.set(loanId, cleaned);
    cleanedAllRepayments.push(...cleaned);
  }

  // 3. Iterate sequentially m = safeStart..safeEnd with zero D1 reads inside loop
  const nowIso = new Date().toISOString();
  const computedRows: FiscalMonthlySummaryRow[] = [];

  for (let m = safeStart; m <= safeEnd; m++) {
    const { startDate: mStart, endDate: mEnd } = getMonthDateBounds(safeYear, m);

    // 3a. Cash flow & OPEX for month m
    const monthCfCandidates = rangeCfRows.filter((r) => {
      const effYmd = extractValidYmd(r.eff_date) || extractValidYmd(r.created_at);
      return Boolean(effYmd && effYmd >= mStart && effYmd <= mEnd);
    });
    const dedupedMonthCf = deduplicateClearanceRows(monthCfCandidates);

    const rawMonthItems: CashFlowItemLike[] = [];
    let monthOpeningDelta = 0;
    let monthlyExpenses = 0;
    const monthPosCfRefs = new Set<string>();
    let hasMonthPosWithoutRef = false;

    for (const r of dedupedMonthCf) {
      const dir: 'in' | 'out' = String(r.direction || '').toLowerCase() === 'out' ? 'out' : 'in';
      const rawAmt = Math.max(0, toIntRupiah(r.amount, 0));
      const cat = String(r.category || 'lainnya');
      const effYmd = extractValidYmd(r.eff_date) || extractValidYmd(r.created_at);
      const isMonthStartOpeningRow = Boolean(effYmd === mStart && isOpeningCashFlowCategory(cat));

      if (isMonthStartOpeningRow) {
        monthOpeningDelta += dir === 'out' ? -rawAmt : rawAmt;
      }

      if (dir === 'out' && cat.trim().toLowerCase() === 'beban_operasional') {
        monthlyExpenses += rawAmt;
      }

      if (isPosCashSaleCategory(cat)) {
        if (r.reference_id) monthPosCfRefs.add(String(r.reference_id));
        else hasMonthPosWithoutRef = true;
      }

      rawMonthItems.push({
        id: r.id,
        tanggal: effYmd ? formatYmdToLocaleId(effYmd) : String(r.created_at || '-'),
        transaction_date: effYmd,
        referensi: `CF-${r.id.slice(0, 8).toUpperCase()}`,
        deskripsi: String(r.description || '').trim() || '-',
        kategori: cat,
        unit_usaha: 'Umum',
        kas_masuk: isMonthStartOpeningRow ? 0 : dir === 'in' ? rawAmt : 0,
        kas_keluar: isMonthStartOpeningRow ? 0 : dir === 'out' ? rawAmt : 0,
        saldo_berjalan: 0,
        reference_id: r.reference_id ?? null,
        direction: dir,
        created_at: r.created_at,
        ...(isMonthStartOpeningRow ? { isOpeningRow: true, opening_amount: rawAmt } : {}),
      });
    }

    const openingCash = carryClosingCash + monthOpeningDelta;

    // 3b. Sales revenue, COGS & non-cashflow POS cash sales for month m
    let monthlyRevenue = 0;
    let monthlyCogs = 0;
    for (const s of rangeSalesRows) {
      const effYmd = extractValidYmd(s.eff_date) || extractValidYmd(s.created_at);
      if (!effYmd || effYmd < mStart || effYmd > mEnd) continue;

      monthlyRevenue += toIntRupiah(s.total_amount, 0);
      monthlyCogs += cogsBySaleId.get(s.id) || 0;

      if (!hasMonthPosWithoutRef) {
        const cash = Math.max(0, toIntRupiah(s.paid_cash, 0));
        if (cash > 0 && !monthPosCfRefs.has(s.id)) {
          rawMonthItems.push({
            id: s.id,
            tanggal: formatYmdToLocaleId(effYmd),
            transaction_date: effYmd,
            referensi: `POS-${s.id.slice(0, 8).toUpperCase()}`,
            deskripsi: `Penjualan Tunai POS (${s.sale_number || s.id})`,
            kategori: 'penjualan_tunai',
            unit_usaha: 'Retail Toko',
            kas_masuk: cash,
            kas_keluar: 0,
            saldo_berjalan: 0,
            reference_id: s.id,
            direction: 'in',
            created_at: s.created_at,
          });
        }
      }
    }

    rawMonthItems.sort(compareChronological);
    const consolidatedMonthItems = consolidateTopupRows(rawMonthItems, topupRelations);

    const cashIn = consolidatedMonthItems.reduce((sum, item) => sum + item.kas_masuk, 0);
    const cashOut = consolidatedMonthItems.reduce((sum, item) => sum + item.kas_keluar, 0);
    const closingCash = openingCash + cashIn - cashOut;

    // 3c. Loan margin for month m (Engine 1 JSON + fallback pra-cutover loan_repayments)
    const { totalLoanMargin: monthlyLoanMargin } = collectLoanMarginRealizationsForRange({
      loans: allLoans,
      engine1ById,
      engine1LoanIds,
      cleanedAllRepayments,
      startDate: mStart,
      endDate: mEnd,
    });

    // 3d. Opname net impact for month m
    let opnameSurplusGain = 0;
    let opnameShrinkageLoss = 0;
    for (const adj of opnameAdjustments) {
      const d = extractValidYmd(adj.created_at);
      if (!d || d < mStart || d > mEnd) continue;
      const qtyIn = Math.max(0, toIntRupiah(adj.qty_in, 0));
      const qtyOut = Math.max(0, toIntRupiah(adj.qty_out, 0));
      const unitCost = Math.max(0, toIntRupiah(adj.unit_cost, 0));
      opnameSurplusGain += qtyIn * unitCost;
      opnameShrinkageLoss += qtyOut * unitCost;
    }
    const opnameNetImpact = opnameSurplusGain - opnameShrinkageLoss;

    const monthlyNetShu =
      monthlyRevenue - monthlyCogs + monthlyLoanMargin + opnameNetImpact - monthlyExpenses;
    const ytdNetShu = ytdNetShuSoFar + monthlyNetShu;

    // 3e. As-of mEnd balances (C1 Loan Receivable, C2 Member Savings, C4 Bon Receivable, C5 Supplier Debt, C6 Titipan SHU)
    const flexAnalysisAsOf = analyzeFlexibleCreditsForPeriod(allFlexibleCredits, mEnd);
    const flexBonSummary = flexAnalysisAsOf.byType.BON_TOKO;
    const flexBayarSendiriSummary = flexAnalysisAsOf.byType.BAYAR_SENDIRI;
    const flexSisaKliringSummary = flexAnalysisAsOf.byType.SISA_KLIRING;

    let closingLoanReceivable =
      flexBayarSendiriSummary.totalRemainingAsOf + flexSisaKliringSummary.totalRemainingAsOf;
    for (const loan of allLoans) {
      const info = engine1ById.get(loan.id);
      if (!info) continue;
      const remainingAtEnd = computeSingleLoanRemainingAsOf(
        info,
        cleanedRepaymentsByLoan.get(loan.id) ?? [],
        mEnd
      );
      if (remainingAtEnd > 0) {
        closingLoanReceivable += remainingAtEnd;
      }
    }

    const { totalMemberSavings: closingMemberSavings } = computeMemberSavingsAsOf({
      memberDeposits: allMemberDeposits,
      depositTransactions: allDepositTx,
      targetYear: safeYear,
      targetMonth: m,
      endDate: mEnd,
    });

    const creditByMember = new Map<string, number>();
    const paidByMember = new Map<string, number>();
    let unlinkedRepaid = 0;
    for (const sc of storeCreditSales) {
      if (sc.member_id && flexBonSummary.memberIds.has(sc.member_id)) continue;
      if (flexBonSummary.refs.has(sc.id)) continue;
      const eff = extractValidYmd(sc.eff_date) || extractValidYmd(sc.created_at);
      if (eff && eff > mEnd) continue;
      const amt = Math.max(0, toIntRupiah(sc.paid_credit, 0));
      const key = sc.member_id || `sale:${sc.id}`;
      creditByMember.set(key, (creditByMember.get(key) || 0) + amt);
    }
    for (const sp of storeCreditPayments) {
      const mKey = sp.member_id || sp.sale_member_id || '';
      if (mKey && flexBonSummary.memberIds.has(mKey)) continue;
      if (sp.sale_id && flexBonSummary.refs.has(sp.sale_id)) continue;
      const eff = extractValidYmd(sp.eff_date) || extractValidYmd(sp.created_at);
      if (eff && eff > mEnd) continue;
      const amt = Math.max(0, toIntRupiah(sp.amount, 0));
      const key = sp.member_id || sp.sale_member_id || (sp.sale_id ? `sale:${sp.sale_id}` : '');
      if (key) paidByMember.set(key, (paidByMember.get(key) || 0) + amt);
      else unlinkedRepaid += amt;
    }
    let legacyBonReceivable = 0;
    for (const [key, credit] of creditByMember.entries()) {
      const rem = Math.max(0, credit - (paidByMember.get(key) || 0));
      if (rem > 0) legacyBonReceivable += rem;
    }
    if (creditByMember.size > 0) {
      legacyBonReceivable = Math.max(0, legacyBonReceivable - unlinkedRepaid);
    }
    const closingBonReceivable = flexBonSummary.totalRemainingAsOf + legacyBonReceivable;

    let closingSupplierDebt = 0;
    for (const p of unpaidPurchases) {
      const eff = extractValidYmd(p.eff_date) || extractValidYmd(p.created_at);
      if (eff && eff > mEnd) continue;
      closingSupplierDebt += Math.max(0, toIntRupiah(p.total_amount, 0));
    }

    const closingShuAccruedPayable = computeShuAccruedPayableAsOf({
      closedYearClosings,
      titipanShuCashFlows,
      endDate: mEnd,
    });

    computedRows.push({
      fiscal_year: safeYear,
      period_month: m,
      opening_cash: openingCash,
      cash_in: cashIn,
      cash_out: cashOut,
      closing_cash: closingCash,
      closing_loan_receivable: closingLoanReceivable,
      closing_bon_receivable: closingBonReceivable,
      closing_member_savings: closingMemberSavings,
      closing_supplier_debt: closingSupplierDebt,
      closing_shu_accrued_payable: closingShuAccruedPayable,
      monthly_revenue: monthlyRevenue,
      monthly_cogs: monthlyCogs,
      monthly_loan_margin: monthlyLoanMargin,
      monthly_expenses: monthlyExpenses,
      monthly_net_shu: monthlyNetShu,
      ytd_net_shu: ytdNetShu,
      needs_recalc: 0,
      updated_at: nowIso,
    });

    carryClosingCash = closingCash;
    ytdNetShuSoFar = ytdNetShu;
  }

  // 4. Persist via ON CONFLICT(fiscal_year, period_month) DO UPDATE (true upsert only)
  const upsertStatements = computedRows.map((row) =>
    db
      .prepare(
        `INSERT INTO fiscal_monthly_summaries (
           fiscal_year, period_month, opening_cash, cash_in, cash_out, closing_cash,
           closing_loan_receivable, closing_bon_receivable, closing_member_savings, closing_supplier_debt,
           monthly_revenue, monthly_cogs, monthly_loan_margin, monthly_expenses,
           monthly_net_shu, ytd_net_shu, needs_recalc, updated_at, closing_shu_accrued_payable
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(fiscal_year, period_month) DO UPDATE SET
           opening_cash = excluded.opening_cash,
           cash_in = excluded.cash_in,
           cash_out = excluded.cash_out,
           closing_cash = excluded.closing_cash,
           closing_loan_receivable = excluded.closing_loan_receivable,
           closing_bon_receivable = excluded.closing_bon_receivable,
           closing_member_savings = excluded.closing_member_savings,
           closing_supplier_debt = excluded.closing_supplier_debt,
           monthly_revenue = excluded.monthly_revenue,
           monthly_cogs = excluded.monthly_cogs,
           monthly_loan_margin = excluded.monthly_loan_margin,
           monthly_expenses = excluded.monthly_expenses,
           monthly_net_shu = excluded.monthly_net_shu,
           ytd_net_shu = excluded.ytd_net_shu,
           needs_recalc = 0,
           updated_at = excluded.updated_at,
           closing_shu_accrued_payable = excluded.closing_shu_accrued_payable
         WHERE fiscal_monthly_summaries.needs_recalc != 0
            OR fiscal_monthly_summaries.opening_cash IS NOT excluded.opening_cash
            OR fiscal_monthly_summaries.cash_in IS NOT excluded.cash_in
            OR fiscal_monthly_summaries.cash_out IS NOT excluded.cash_out
            OR fiscal_monthly_summaries.closing_cash IS NOT excluded.closing_cash
            OR fiscal_monthly_summaries.closing_loan_receivable IS NOT excluded.closing_loan_receivable
            OR fiscal_monthly_summaries.closing_bon_receivable IS NOT excluded.closing_bon_receivable
            OR fiscal_monthly_summaries.closing_member_savings IS NOT excluded.closing_member_savings
            OR fiscal_monthly_summaries.closing_supplier_debt IS NOT excluded.closing_supplier_debt
            OR fiscal_monthly_summaries.monthly_revenue IS NOT excluded.monthly_revenue
            OR fiscal_monthly_summaries.monthly_cogs IS NOT excluded.monthly_cogs
            OR fiscal_monthly_summaries.monthly_loan_margin IS NOT excluded.monthly_loan_margin
            OR fiscal_monthly_summaries.monthly_expenses IS NOT excluded.monthly_expenses
            OR fiscal_monthly_summaries.monthly_net_shu IS NOT excluded.monthly_net_shu
            OR fiscal_monthly_summaries.ytd_net_shu IS NOT excluded.ytd_net_shu
            OR fiscal_monthly_summaries.closing_shu_accrued_payable IS NOT excluded.closing_shu_accrued_payable`
      )
      .bind(
        row.fiscal_year,
        row.period_month,
        row.opening_cash,
        row.cash_in,
        row.cash_out,
        row.closing_cash,
        row.closing_loan_receivable,
        row.closing_bon_receivable,
        row.closing_member_savings,
        row.closing_supplier_debt,
        row.monthly_revenue,
        row.monthly_cogs,
        row.monthly_loan_margin,
        row.monthly_expenses,
        row.monthly_net_shu,
        row.ytd_net_shu,
        row.updated_at,
        row.closing_shu_accrued_payable ?? 0
      )
  );

  await executeChunkedBatch(db, upsertStatements);
  return computedRows;
}

export async function ensureFiscalSummariesFresh(
  db: D1Database,
  fiscalYear: number,
  targetEndMonth: number
): Promise<EnsureFiscalSummariesFreshResult> {
  const safeYear = Math.min(2100, Math.max(2000, Math.trunc(Number(fiscalYear) || 2026)));
  const safeEndMonth = Math.min(12, Math.max(1, Math.trunc(Number(targetEndMonth) || 1)));

  const res = await db
    .prepare(
      'SELECT * FROM fiscal_monthly_summaries WHERE fiscal_year = ? ORDER BY period_month ASC'
    )
    .bind(safeYear)
    .all<Record<string, unknown>>();

  const summariesByMonth = new Map<number, FiscalMonthlySummaryRow>();
  for (const raw of res.results ?? []) {
    const normalized = normalizeSummaryRow(raw);
    if (normalized.period_month >= 1 && normalized.period_month <= 12) {
      summariesByMonth.set(normalized.period_month, normalized);
    }
  }

  let firstDirtyMonth: number | null = null;
  for (let m = 1; m <= safeEndMonth; m++) {
    const existing = summariesByMonth.get(m);
    if (!existing || Number(existing.needs_recalc) !== 0) {
      firstDirtyMonth = m;
      break;
    }
  }

  if (firstDirtyMonth === null) {
    return {
      summariesByMonth,
      recalculatedFromMonth: null,
    };
  }

  const recalculatedRows = await recalculateFiscalSummariesFrom(
    db,
    safeYear,
    firstDirtyMonth,
    safeEndMonth
  );
  for (const row of recalculatedRows) {
    summariesByMonth.set(row.period_month, row);
  }

  return {
    summariesByMonth,
    recalculatedFromMonth: firstDirtyMonth,
  };
}
