import { parseDepositSummaryJson } from '../../../src/shared/engines/depositSummaryEngine';
import {
  isValidFlexibleCreditType,
  normalizeFlexibleCreditStatus,
  normalizeFlexibleCreditType,
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
} from '../../../src/shared/engines/flexibleCreditEngine';
import {
  normalizeLoanEngineStatus,
  parseLoanPaymentHistoryJson,
} from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, toIntRupiah } from '../../lib/d1Helpers';
import { isPosCashSaleCategory } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

export type ConsistencyCategory =
  | 'engine1_loans'
  | 'engine2_deposits'
  | 'engine3_flexible_credits'
  | 'cash_flow_integrity';

export type ConsistencySeverity = 'HIGH' | 'MEDIUM';

export type ConsistencySourceTable =
  | 'loans'
  | 'member_deposits'
  | 'flexible_credits'
  | 'anggota'
  | 'sales'
  | 'cash_flow';

export type ConsistencySummaryByCategory = Record<ConsistencyCategory, number>;

export interface ConsistencyIssue {
  id: string;
  category: ConsistencyCategory;
  issueCode: string;
  severity: ConsistencySeverity;
  sourceTable: ConsistencySourceTable;
  recordId: string;
  referenceCode: string;
  memberName: string | null;
  memberNrp: string | null;
  transactionDate: string;
  expectedValue: string | number | null;
  actualValue: string | number | null;
  differenceAmount: number;
  description: string;
  reason: string;
  repairable: boolean;
  repairAction?: 'repair_engine_summaries';
  cashDirection?: 'in' | 'out';
}

export interface ConsistencyScanResult {
  year: number;
  scannedAt: string;
  totalIssues: number;
  summaryByCategory: ConsistencySummaryByCategory;
  issues: ConsistencyIssue[];
  excludedHistoricalImportedSalesCount?: number;
  summary: {
    totalCount: number;
  };
}

export interface EngineConsistencyAnalysisResult {
  issues: ConsistencyIssue[];
  excludedHistoricalImportedSalesCount: number;
}

export interface CashFlowScanRow {
  id: string;
  direction: string;
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_at: string;
}

export interface SaleScanRow {
  id: string;
  sale_number: string | null;
  member_id: string | null;
  shift_id?: string | null;
  notes?: string | null;
  paid_cash: number;
  total_amount: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string;
  created_at: string;
}

export interface LoanScanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_code: string | null;
  principal_amount: number;
  amount: number;
  tenor: number;
  agreed_tenor_months: number | null;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  status: string;
  closed_at: string | null;
  payment_history_json: string | null;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  transaction_date: string | null;
  disbursed_at: string | null;
  created_at: string;
}

export interface MemberDepositScanRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  status: string | null;
  is_terminated: number | null;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  created_at: string;
}

export interface FlexibleCreditScanRow {
  id: string;
  member_id: string;
  credit_type: string;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  status: string;
  closed_at: string | null;
  additions_json: string | null;
  installments_json: string | null;
  monthly_summary_json: string | null;
}

export interface MemberScanRow {
  id: string;
  nrp: string;
  nama: string;
  status: string;
  membership_status?: string | null;
}

export interface MemberSettlementScanRow {
  id: string;
  member_id: string;
  residual_credit_id: string | null;
  settlement_date: string;
  shu_status: string | null;
}

export interface PurchaseLookupRow {
  id: string;
  invoice_number: string | null;
}

export interface CashierShiftLookupRow {
  id: string;
}

export interface FiscalYearClosingLookupRow {
  id: string;
}

export interface ConsistencyDataset {
  year: number;
  cashFlows: CashFlowScanRow[];
  sales: SaleScanRow[];
  extraSales?: Array<Pick<SaleScanRow, 'id' | 'sale_number'>>;
  loans: LoanScanRow[];
  memberDeposits: MemberDepositScanRow[];
  flexibleCredits: FlexibleCreditScanRow[];
  members: MemberScanRow[];
  memberSettlements: MemberSettlementScanRow[];
  purchases: PurchaseLookupRow[];
  cashierShifts: CashierShiftLookupRow[];
  fiscalYearClosings: FiscalYearClosingLookupRow[];
}

const NO_STORE_HEADERS: HeadersInit = {
  'Cache-Control': 'no-store',
};

const SKIPPED_LOAN_STATUSES = new Set<string>([
  'pending',
  'rejected',
  'draft',
  'ditolak',
  'cancelled',
]);

/**
 * Operational / opening / adjustment categories that legitimately may have
 * free-text or empty reference_id without pointing to a transactional FK table.
 */
const EXEMPT_MANUAL_CASH_FLOW_CATEGORIES = new Set<string>([
  'SALDO_AWAL_SIMPANAN',
  'SALDO_AWAL',
  'BEBAN_OPERASIONAL',
  'KOREKSI_PEMBATALAN',
  'KOREKSI_TAHUN_LALU',
]);

const SHIFT_CASH_FLOW_CATEGORIES = new Set<string>([
  'MODAL_KASIR_AWAL',
  'PENUTUPAN_KASIR',
]);

const PURCHASE_CASH_FLOW_CATEGORIES = new Set<string>([
  'PEMBELIAN_STOK',
  'PEMBELIAN_BARANG',
  'RESTOCK_SUPPLIER',
]);

const DEPOSIT_CASH_FLOW_CATEGORIES = new Set<string>([
  'SETORAN_ANGGOTA',
  'SETORAN_SIMPANAN',
  'SIMPANAN',
  'PENARIKAN_SIMPANAN',
]);

const FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES = new Set<string>([
  'TALANGAN_GAGAL_DEBET',
  'PENCAIRAN_BAYAR_SENDIRI',
  'FLEXIBLE_CREDIT_DISBURSEMENT',
  'PELUNASAN_GAGAL_DEBET',
  'ANGSURAN_BAYAR_SENDIRI',
  'FLEXIBLE_CREDIT_REPAYMENT',
  'PELUNASAN_SISA_KLIRING',
  'PELUNASAN_BON_TOKO',
  'BON_TOKO',
  'DANA_TALANGAN',
  'BAYAR_SENDIRI',
  'SISA_KLIRING',
]);

const CLEARANCE_CASH_FLOW_CATEGORIES = new Set<string>([
  'KLIRING_ANGGOTA_KELUAR',
  'PELUNASAN_DEFISIT_KLIRING',
  'PEMBAYARAN_ANGSURAN_SISA_KLIRING',
]);

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function addIdVariants(set: Set<string>, rawValue: string | null | undefined): void {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) return;
  set.add(trimmed);
  set.add(trimmed.toUpperCase());
}

function hasRefInSets(refId: string, sets: ReadonlyArray<Set<string>>): boolean {
  if (!refId) return false;
  const upper = refId.toUpperCase();
  return sets.some((s) => s.has(refId) || s.has(upper));
}

function hasBatchPrefixMatch(refUpper: string, refSet: ReadonlySet<string>): boolean {
  for (const candidate of refSet) {
    const candidateUpper = candidate.toUpperCase();
    if (candidateUpper.length >= 4 && refUpper.startsWith(`${candidateUpper}-`)) {
      return true;
    }
  }
  return false;
}

function extractLoanDate(loan: LoanScanRow): string {
  return String(loan.disbursed_at || loan.transaction_date || loan.created_at || '').slice(0, 10);
}

function formatRupiah(amount: number): string {
  return `Rp ${toIntRupiah(amount, 0).toLocaleString('id-ID')}`;
}

function isLoanCategoryOrRef(catKey: string, refIdUpper: string): boolean {
  if (
    catKey.includes('PINJAMAN') ||
    catKey.includes('PEMBIAYAAN') ||
    catKey === 'LOAN_REPAYMENT' ||
    catKey === 'LOAN_DISBURSEMENT' ||
    catKey === 'LOAN_TOPUP_COMPENSATION' ||
    catKey === 'PELUNASAN_TOPUP'
  ) {
    return true;
  }
  return (
    refIdUpper.startsWith('PINJ-BATCH-') ||
    refIdUpper.startsWith('PINJ-TOPUP-') ||
    refIdUpper.startsWith('PINJ-DISB-')
  );
}

/**
 * Detects whether a completed sale row originates from historical sales import
 * (which by design does not require a matching cash_flow row unless explicitly opted in).
 * Live POS checkout sales (with shift_id or POS... sale numbers) return false.
 */
export function isHistoricalImportedSale(
  sale: Pick<SaleScanRow, 'shift_id' | 'notes' | 'sale_number'>
): boolean {
  const notes = String(sale.notes ?? '')
    .trim()
    .toLowerCase();
  if (notes.includes('import riwayat penjualan')) {
    return true;
  }

  const shiftId = String(sale.shift_id ?? '').trim();
  const saleNumber = String(sale.sale_number ?? '').trim();
  if (!shiftId && /^\d+$/.test(saleNumber)) {
    return true;
  }

  return false;
}

export interface CashFlowReferenceSets {
  validLoanIds: Set<string>;
  validLoanNumbers: Set<string>;
  validLoanPaymentRefs: Set<string>;
  validMemberDepositIds: Set<string>;
  validDepositRefs: Set<string>;
  validFlexibleCreditIds: Set<string>;
  validFlexibleAdditionRefs: Set<string>;
  validFlexibleInstallmentRefs: Set<string>;
  validSettlementIds: Set<string>;
  validSettlementMemberIds: Set<string>;
  validResidualCreditIds: Set<string>;
  validMemberIds: Set<string>;
  validSaleIds: Set<string>;
  validSaleNumbers: Set<string>;
  validPurchaseIds: Set<string>;
  validPurchaseInvoices: Set<string>;
  validCashierShiftIds: Set<string>;
  validClosingIds: Set<string>;
  allValidReferenceSets: ReadonlyArray<Set<string>>;
}

export interface CashFlowOrphanEvaluation {
  checked: boolean;
  isOrphan: boolean;
  refId: string;
  missingDomainLabel: string;
}

export function buildCashFlowReferenceSets(dataset: {
  loans: ReadonlyArray<Pick<LoanScanRow, 'id' | 'loan_number' | 'payment_history_json'>>;
  memberDeposits: ReadonlyArray<Pick<MemberDepositScanRow, 'id' | 'monthly_summary_json'>>;
  flexibleCredits: ReadonlyArray<Pick<FlexibleCreditScanRow, 'id' | 'additions_json' | 'installments_json'>>;
  members: ReadonlyArray<Pick<MemberScanRow, 'id'>>;
  memberSettlements: ReadonlyArray<Pick<MemberSettlementScanRow, 'id' | 'member_id' | 'residual_credit_id'>>;
  sales?: ReadonlyArray<Pick<SaleScanRow, 'id' | 'sale_number'>>;
  extraSales?: ReadonlyArray<Pick<SaleScanRow, 'id' | 'sale_number'>>;
  purchases: ReadonlyArray<Pick<PurchaseLookupRow, 'id' | 'invoice_number'>>;
  cashierShifts: ReadonlyArray<Pick<CashierShiftLookupRow, 'id'>>;
  fiscalYearClosings: ReadonlyArray<Pick<FiscalYearClosingLookupRow, 'id'>>;
}): CashFlowReferenceSets {
  const validMemberIds = new Set<string>();
  for (const member of dataset.members) {
    addIdVariants(validMemberIds, member.id);
  }

  const validLoanIds = new Set<string>();
  const validLoanNumbers = new Set<string>();
  const validLoanPaymentRefs = new Set<string>();
  for (const loan of dataset.loans) {
    if (!loan.id) continue;
    addIdVariants(validLoanIds, loan.id);
    addIdVariants(validLoanNumbers, loan.loan_number);
    const paymentHistory = parseLoanPaymentHistoryJson(loan.payment_history_json);
    for (const entry of paymentHistory) {
      addIdVariants(validLoanPaymentRefs, entry.ref);
    }
  }

  const validMemberDepositIds = new Set<string>();
  const validDepositRefs = new Set<string>();
  for (const dep of dataset.memberDeposits) {
    if (!dep.id) continue;
    addIdVariants(validMemberDepositIds, dep.id);
    const monthlySummary = parseDepositSummaryJson(dep.monthly_summary_json);
    for (const periodKey of Object.keys(monthlySummary)) {
      const bucket = monthlySummary[periodKey];
      if (!bucket?.refs) continue;
      for (const ref of bucket.refs) {
        addIdVariants(validDepositRefs, ref);
      }
    }
  }

  const validFlexibleCreditIds = new Set<string>();
  const validFlexibleAdditionRefs = new Set<string>();
  const validFlexibleInstallmentRefs = new Set<string>();
  for (const fc of dataset.flexibleCredits) {
    if (!fc.id) continue;
    addIdVariants(validFlexibleCreditIds, fc.id);
    const additions = parseFlexibleCreditAdditionsJson(fc.additions_json);
    const installments = parseFlexibleCreditInstallmentsJson(fc.installments_json);
    for (const add of additions) {
      addIdVariants(validFlexibleAdditionRefs, add.ref);
    }
    for (const inst of installments) {
      addIdVariants(validFlexibleInstallmentRefs, inst.ref);
    }
  }

  const validSettlementIds = new Set<string>();
  const validSettlementMemberIds = new Set<string>();
  const validResidualCreditIds = new Set<string>();
  for (const ms of dataset.memberSettlements) {
    addIdVariants(validSettlementIds, ms.id);
    addIdVariants(validSettlementMemberIds, ms.member_id);
    addIdVariants(validResidualCreditIds, ms.residual_credit_id);
  }

  const validSaleIds = new Set<string>();
  const validSaleNumbers = new Set<string>();
  for (const sale of dataset.sales ?? []) {
    addIdVariants(validSaleIds, sale.id);
    addIdVariants(validSaleNumbers, sale.sale_number);
  }
  for (const extraSale of dataset.extraSales ?? []) {
    addIdVariants(validSaleIds, extraSale.id);
    addIdVariants(validSaleNumbers, extraSale.sale_number);
  }

  const validPurchaseIds = new Set<string>();
  const validPurchaseInvoices = new Set<string>();
  for (const purchase of dataset.purchases) {
    addIdVariants(validPurchaseIds, purchase.id);
    addIdVariants(validPurchaseInvoices, purchase.invoice_number);
  }

  const validCashierShiftIds = new Set<string>();
  for (const shift of dataset.cashierShifts) {
    addIdVariants(validCashierShiftIds, shift.id);
  }

  const validClosingIds = new Set<string>();
  for (const closing of dataset.fiscalYearClosings) {
    addIdVariants(validClosingIds, closing.id);
  }

  const allValidReferenceSets: ReadonlyArray<Set<string>> = [
    validLoanIds,
    validLoanNumbers,
    validLoanPaymentRefs,
    validMemberDepositIds,
    validDepositRefs,
    validFlexibleCreditIds,
    validFlexibleAdditionRefs,
    validFlexibleInstallmentRefs,
    validSettlementIds,
    validSettlementMemberIds,
    validResidualCreditIds,
    validMemberIds,
    validSaleIds,
    validSaleNumbers,
    validPurchaseIds,
    validPurchaseInvoices,
    validCashierShiftIds,
    validClosingIds,
  ];

  return {
    validLoanIds,
    validLoanNumbers,
    validLoanPaymentRefs,
    validMemberDepositIds,
    validDepositRefs,
    validFlexibleCreditIds,
    validFlexibleAdditionRefs,
    validFlexibleInstallmentRefs,
    validSettlementIds,
    validSettlementMemberIds,
    validResidualCreditIds,
    validMemberIds,
    validSaleIds,
    validSaleNumbers,
    validPurchaseIds,
    validPurchaseInvoices,
    validCashierShiftIds,
    validClosingIds,
    allValidReferenceSets,
  };
}

/**
 * Single source of truth for verifying whether a cash_flow row has an orphan reference_id.
 * Used by both GET /api/audit-orphan/scan and POST /api/audit-orphan/sync.
 */
export function evaluateCashFlowOrphanStatus(
  cf: Pick<CashFlowScanRow, 'id' | 'category' | 'reference_id'>,
  refSets: CashFlowReferenceSets
): CashFlowOrphanEvaluation {
  const refId = String(cf.reference_id || '').trim();
  if (!cf.id || !refId) {
    return { checked: false, isOrphan: false, refId, missingDomainLabel: '' };
  }

  const catKey = normalizeCategoryKey(cf.category);
  if (
    !catKey ||
    EXEMPT_MANUAL_CASH_FLOW_CATEGORIES.has(catKey) ||
    catKey.startsWith('SALDO_AWAL')
  ) {
    return { checked: false, isOrphan: false, refId, missingDomainLabel: '' };
  }

  const refIdUpper = refId.toUpperCase();
  let hasValidTarget = false;
  let missingDomainLabel = 'tabel referensi';

  if (isPosCashSaleCategory(cf.category)) {
    missingDomainLabel = 'sales';
    hasValidTarget = hasRefInSets(refId, [refSets.validSaleIds, refSets.validSaleNumbers]);
  } else if (isLoanCategoryOrRef(catKey, refIdUpper)) {
    missingDomainLabel = 'loans';
    hasValidTarget = hasRefInSets(refId, [
      refSets.validLoanIds,
      refSets.validLoanNumbers,
      refSets.validLoanPaymentRefs,
    ]);
  } else if (DEPOSIT_CASH_FLOW_CATEGORIES.has(catKey)) {
    missingDomainLabel = 'member_deposits';
    hasValidTarget =
      hasRefInSets(refId, [
        refSets.validMemberDepositIds,
        refSets.validDepositRefs,
        refSets.validMemberIds,
      ]) || hasBatchPrefixMatch(refIdUpper, refSets.validDepositRefs);
  } else if (FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES.has(catKey)) {
    missingDomainLabel = 'flexible_credits';
    hasValidTarget = hasRefInSets(refId, [
      refSets.validFlexibleCreditIds,
      refSets.validFlexibleAdditionRefs,
      refSets.validFlexibleInstallmentRefs,
      ...(catKey === 'PELUNASAN_SISA_KLIRING'
        ? [refSets.validSettlementIds, refSets.validMemberIds, refSets.validSettlementMemberIds]
        : []),
    ]);
  } else if (CLEARANCE_CASH_FLOW_CATEGORIES.has(catKey)) {
    missingDomainLabel = 'member_settlements / anggota / flexible_credits';
    hasValidTarget = hasRefInSets(refId, [
      refSets.validSettlementIds,
      refSets.validSettlementMemberIds,
      refSets.validResidualCreditIds,
      refSets.validMemberIds,
      refSets.validFlexibleCreditIds,
      refSets.validFlexibleInstallmentRefs,
      refSets.validMemberDepositIds,
      refSets.validDepositRefs,
    ]);
  } else if (catKey === 'PEMBAYARAN_TITIPAN_SHU') {
    missingDomainLabel = 'member_settlements / anggota';
    hasValidTarget = hasRefInSets(refId, [refSets.validSettlementIds, refSets.validMemberIds]);
  } else if (PURCHASE_CASH_FLOW_CATEGORIES.has(catKey)) {
    missingDomainLabel = 'purchases';
    hasValidTarget = hasRefInSets(refId, [
      refSets.validPurchaseIds,
      refSets.validPurchaseInvoices,
    ]);
  } else if (SHIFT_CASH_FLOW_CATEGORIES.has(catKey)) {
    missingDomainLabel = 'cashier_shifts';
    hasValidTarget = hasRefInSets(refId, [refSets.validCashierShiftIds]);
  } else if (catKey === 'PEMBAGIAN_SHU_RAT') {
    missingDomainLabel = 'fiscal_year_closings';
    hasValidTarget = hasRefInSets(refId, [refSets.validClosingIds]);
  } else {
    missingDomainLabel = 'tabel transaksi utama';
    hasValidTarget =
      hasRefInSets(refId, refSets.allValidReferenceSets) ||
      hasBatchPrefixMatch(refIdUpper, refSets.validDepositRefs);
  }

  return {
    checked: true,
    isOrphan: !hasValidTarget,
    refId,
    missingDomainLabel,
  };
}

/**
 * Pure 4-category 3-Engine & Cash Flow consistency analyzer with metadata.
 * Audits Engine 1 (loans), Engine 2 (member_deposits), Engine 3 (flexible_credits & clearance),
 * and fiscal-year-bounded cash_flow vs completed cash sales / reference integrity.
 */
export function analyzeEngineConsistencyWithMeta(
  dataset: ConsistencyDataset
): EngineConsistencyAnalysisResult {
  const issues: ConsistencyIssue[] = [];
  let excludedHistoricalImportedSalesCount = 0;

  const memberById = new Map<string, MemberScanRow>();
  const validMemberIds = new Set<string>();
  for (const member of dataset.members) {
    if (!member.id) continue;
    memberById.set(member.id, member);
    addIdVariants(validMemberIds, member.id);
  }

  const validLoanIds = new Set<string>();
  const validLoanNumbers = new Set<string>();
  const validLoanPaymentRefs = new Set<string>();
  const activeOrResidualLoansByMember = new Map<string, LoanScanRow[]>();

  // ---------------------------------------------------------------------------
  // CHECK 1: ENGINE 1 (loans — "1 Baris + JSON")
  // ---------------------------------------------------------------------------
  for (const loan of dataset.loans) {
    if (!loan.id) continue;
    addIdVariants(validLoanIds, loan.id);
    addIdVariants(validLoanNumbers, loan.loan_number);

    const paymentHistory = parseLoanPaymentHistoryJson(loan.payment_history_json);
    for (const entry of paymentHistory) {
      addIdVariants(validLoanPaymentRefs, entry.ref);
    }

    const rawStatus = String(loan.status || '').trim().toLowerCase();
    if (SKIPPED_LOAN_STATUSES.has(rawStatus)) {
      continue;
    }

    const member = loan.member_id ? memberById.get(loan.member_id) ?? null : null;
    const memberName = member?.nama ?? null;
    const memberNrp = member?.nrp ?? null;
    const loanCode = loan.loan_number?.trim() || `LOAN-${loan.id.slice(0, 8).toUpperCase()}`;
    const txDate = extractLoanDate(loan);

    const principal =
      toIntRupiah(loan.principal_amount, 0) > 0
        ? toIntRupiah(loan.principal_amount, 0)
        : toIntRupiah(loan.amount, 0);
    const tenor = Math.max(1, Math.trunc(Number(loan.agreed_tenor_months ?? loan.tenor ?? 1) || 1));
    const paidPrincipal = toIntRupiah(loan.paid_principal, 0);
    const remainingPrincipal = toIntRupiah(loan.remaining_principal, 0);
    const paidTermsCount = Math.max(0, Math.trunc(Number(loan.paid_terms_count ?? 0) || 0));
    const normStatus = normalizeLoanEngineStatus(loan.status);

    if (loan.member_id && (normStatus === 'ACTIVE' || remainingPrincipal > 0)) {
      const list = activeOrResidualLoansByMember.get(loan.member_id) ?? [];
      list.push(loan);
      activeOrResidualLoansByMember.set(loan.member_id, list);
    }

    const historySum = paymentHistory.reduce((sum, entry) => sum + toIntRupiah(entry.amount, 0), 0);
    const coveredTerms = new Set<number>();
    let hasTermOverlap = false;
    for (const entry of paymentHistory) {
      const fromTerm = Math.max(1, Math.trunc(Number(entry.from_term) || 1));
      const toTerm = Math.min(
        tenor,
        Math.max(fromTerm, Math.trunc(Number(entry.to_term) || fromTerm))
      );
      for (let t = fromTerm; t <= toTerm; t += 1) {
        if (coveredTerms.has(t)) {
          hasTermOverlap = true;
        }
        coveredTerms.add(t);
      }
    }

    const canRepairLoan =
      !hasTermOverlap && (paymentHistory.length > 0 || paidPrincipal === 0) && historySum <= principal;

    // 1a. Arithmetic invariant: paid_principal + remaining_principal === principal
    const actualSum = paidPrincipal + remainingPrincipal;
    if (actualSum !== principal || paidPrincipal < 0 || remainingPrincipal < 0) {
      issues.push({
        id: `loan-arith:${loan.id}`,
        category: 'engine1_loans',
        issueCode: 'LOAN_ARITHMETIC_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'loans',
        recordId: loan.id,
        referenceCode: loanCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: principal,
        actualValue: actualSum,
        differenceAmount: Math.abs(principal - actualSum),
        description: `Pinjaman ${loanCode} tidak seimbang (${formatRupiah(paidPrincipal)} + ${formatRupiah(remainingPrincipal)} != ${formatRupiah(principal)})`,
        reason: `Kolom paid_principal (${formatRupiah(paidPrincipal)}) + remaining_principal (${formatRupiah(remainingPrincipal)}) tidak sama dengan pokok pinjaman (${formatRupiah(principal)}).`,
        repairable: canRepairLoan,
        ...(canRepairLoan ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 1b. payment_history_json sum & covered term set invariant
    const hasOverlapAnomaly =
      hasTermOverlap && (paymentHistory.length > 0 || paidTermsCount > 0);
    if (
      historySum !== paidPrincipal ||
      coveredTerms.size !== paidTermsCount ||
      hasOverlapAnomaly
    ) {
      const reasons: string[] = [];
      if (historySum !== paidPrincipal) {
        reasons.push(
          `jumlah payment_history_json (${formatRupiah(historySum)}) != paid_principal (${formatRupiah(paidPrincipal)})`
        );
      }
      if (coveredTerms.size !== paidTermsCount) {
        reasons.push(
          `jumlah termin unik pada payment_history_json (${coveredTerms.size}) != paid_terms_count (${paidTermsCount})`
        );
      }
      if (hasOverlapAnomaly) {
        reasons.push('terdapat tumpang tindih termin pada payment_history_json');
      }

      issues.push({
        id: `loan-history:${loan.id}`,
        category: 'engine1_loans',
        issueCode: 'LOAN_HISTORY_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'loans',
        recordId: loan.id,
        referenceCode: loanCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: historySum,
        actualValue: paidPrincipal,
        differenceAmount: Math.abs(historySum - paidPrincipal),
        description: `Riwayat JSON pinjaman ${loanCode} tidak sinkron dengan ringkasan`,
        reason: `Ketidaksesuaian payment_history_json pada ${loanCode}: ${reasons.join('; ')}.`,
        repairable: canRepairLoan,
        ...(canRepairLoan ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 1c. Status invariant: PAID <-> remaining_principal === 0
    if (
      (normStatus === 'PAID' && remainingPrincipal > 0) ||
      (normStatus === 'ACTIVE' && remainingPrincipal === 0)
    ) {
      const expectedStatus = remainingPrincipal === 0 ? 'PAID' : 'ACTIVE';
      issues.push({
        id: `loan-status:${loan.id}`,
        category: 'engine1_loans',
        issueCode: 'LOAN_STATUS_MISMATCH',
        severity: 'MEDIUM',
        sourceTable: 'loans',
        recordId: loan.id,
        referenceCode: loanCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: expectedStatus,
        actualValue: loan.status || normStatus,
        differenceAmount: remainingPrincipal,
        description: `Status pinjaman ${loanCode} (${loan.status}) tidak sesuai sisa pokok (${formatRupiah(remainingPrincipal)})`,
        reason:
          normStatus === 'PAID'
            ? `Status pinjaman tercatat lunas (${loan.status}), namun remaining_principal masih ${formatRupiah(remainingPrincipal)}.`
            : `Sisa pokok pinjaman sudah Rp 0, namun status masih tercatat aktif (${loan.status}).`,
        repairable: canRepairLoan,
        ...(canRepairLoan ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 1d. Dangling member_id
    if (!loan.member_id || !validMemberIds.has(loan.member_id)) {
      issues.push({
        id: `loan-member:${loan.id}`,
        category: 'engine1_loans',
        issueCode: 'LOAN_DANGLING_MEMBER',
        severity: 'HIGH',
        sourceTable: 'loans',
        recordId: loan.id,
        referenceCode: loanCode,
        memberName: null,
        memberNrp: null,
        transactionDate: txDate,
        expectedValue: 'Anggota terdaftar',
        actualValue: loan.member_id || '-',
        differenceAmount: remainingPrincipal,
        description: `Pinjaman ${loanCode} merujuk member_id tidak terdaftar`,
        reason: `member_id "${loan.member_id || '-'}" pada tabel loans tidak ditemukan di tabel anggota.`,
        repairable: false,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // CHECK 2: ENGINE 2 (member_deposits — "1 Baris + JSON")
  // ---------------------------------------------------------------------------
  const validMemberDepositIds = new Set<string>();
  const validDepositRefs = new Set<string>();
  const positiveDepositsByMember = new Map<string, MemberDepositScanRow[]>();

  for (const dep of dataset.memberDeposits) {
    if (!dep.id) continue;
    addIdVariants(validMemberDepositIds, dep.id);

    const monthlySummary = parseDepositSummaryJson(dep.monthly_summary_json);
    const sortedPeriods = Object.keys(monthlySummary).sort();
    for (const periodKey of sortedPeriods) {
      const bucket = monthlySummary[periodKey];
      if (!bucket?.refs) continue;
      for (const ref of bucket.refs) {
        addIdVariants(validDepositRefs, ref);
      }
    }

    const member = dep.member_id ? memberById.get(dep.member_id) ?? null : null;
    const memberName = member?.nama ?? null;
    const memberNrp = member?.nrp ?? null;
    const typeCode = String(dep.deposit_type_code || 'SIMPANAN').trim().toUpperCase();
    const refCode = `${typeCode}-${dep.id.slice(0, 8).toUpperCase()}`;
    const txDate = String(dep.created_at || '').slice(0, 10);

    const balance = toIntRupiah(dep.balance, 0);
    const totalIn = toIntRupiah(dep.total_in_all_time, 0);
    const totalOut = toIntRupiah(dep.total_out_all_time, 0);

    if (dep.member_id && balance > 0) {
      const list = positiveDepositsByMember.get(dep.member_id) ?? [];
      list.push(dep);
      positiveDepositsByMember.set(dep.member_id, list);
    }

    const computedNetFromMonthly = sortedPeriods.reduce(
      (sum, periodKey) => sum + monthlySummary[periodKey]!.in - monthlySummary[periodKey]!.out,
      0
    );
    const canRepairDeposit = sortedPeriods.length > 0 && computedNetFromMonthly >= 0;

    // 2a. Negative balance guard
    if (balance < 0) {
      issues.push({
        id: `dep-neg:${dep.id}`,
        category: 'engine2_deposits',
        issueCode: 'DEPOSIT_NEGATIVE_BALANCE',
        severity: 'HIGH',
        sourceTable: 'member_deposits',
        recordId: dep.id,
        referenceCode: refCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: 0,
        actualValue: balance,
        differenceAmount: Math.abs(balance),
        description: `Saldo simpanan ${typeCode} bernilai negatif (${formatRupiah(balance)})`,
        reason: `Rekening simpanan ${typeCode} memiliki balance negatif (${formatRupiah(balance)}) yang tidak diizinkan.`,
        repairable: false,
      });
    }

    // 2b. All-time totals invariant (when populated)
    if ((totalIn > 0 || totalOut > 0) && totalIn - totalOut !== balance) {
      const expectedBalance = totalIn - totalOut;
      issues.push({
        id: `dep-alltime:${dep.id}`,
        category: 'engine2_deposits',
        issueCode: 'DEPOSIT_ALL_TIME_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'member_deposits',
        recordId: dep.id,
        referenceCode: refCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: expectedBalance,
        actualValue: balance,
        differenceAmount: Math.abs(expectedBalance - balance),
        description: `Akumulasi simpanan ${typeCode} (${formatRupiah(totalIn)} - ${formatRupiah(totalOut)}) != saldo (${formatRupiah(balance)})`,
        reason: `Selisih total_in_all_time (${formatRupiah(totalIn)}) - total_out_all_time (${formatRupiah(totalOut)}) = ${formatRupiah(expectedBalance)}, berbeda dengan kolom balance (${formatRupiah(balance)}).`,
        repairable: canRepairDeposit,
        ...(canRepairDeposit ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 2c. Latest monthly_summary_json end_bal invariant
    if (sortedPeriods.length > 0) {
      const latestPeriodKey = sortedPeriods[sortedPeriods.length - 1]!;
      const latestEndBal = toIntRupiah(monthlySummary[latestPeriodKey]?.end_bal, 0);
      if (latestEndBal !== balance) {
        issues.push({
          id: `dep-monthly:${dep.id}`,
          category: 'engine2_deposits',
          issueCode: 'DEPOSIT_MONTHLY_END_BAL_MISMATCH',
          severity: 'MEDIUM',
          sourceTable: 'member_deposits',
          recordId: dep.id,
          referenceCode: refCode,
          memberName,
          memberNrp,
          transactionDate: txDate,
          expectedValue: latestEndBal,
          actualValue: balance,
          differenceAmount: Math.abs(latestEndBal - balance),
          description: `Saldo akhir monthly_summary_json (${latestPeriodKey}) != kolom balance`,
          reason: `Periode terakhir ${latestPeriodKey} pada monthly_summary_json mencatat end_bal ${formatRupiah(latestEndBal)}, sedangkan kolom balance bernilai ${formatRupiah(balance)}.`,
          repairable: canRepairDeposit,
          ...(canRepairDeposit ? { repairAction: 'repair_engine_summaries' as const } : {}),
        });
      }
    }

    // 2d. Dangling member_id
    if (!dep.member_id || !validMemberIds.has(dep.member_id)) {
      issues.push({
        id: `dep-member:${dep.id}`,
        category: 'engine2_deposits',
        issueCode: 'DEPOSIT_DANGLING_MEMBER',
        severity: 'HIGH',
        sourceTable: 'member_deposits',
        recordId: dep.id,
        referenceCode: refCode,
        memberName: null,
        memberNrp: null,
        transactionDate: txDate,
        expectedValue: 'Anggota terdaftar',
        actualValue: dep.member_id || '-',
        differenceAmount: Math.max(0, balance),
        description: `Rekening simpanan ${typeCode} merujuk member_id tidak terdaftar`,
        reason: `member_id "${dep.member_id || '-'}" pada tabel member_deposits tidak ditemukan di tabel anggota.`,
        repairable: false,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // CHECK 3: ENGINE 3 (flexible_credits & Clearance RESIGNED_DEBT / RESIGNED)
  // ---------------------------------------------------------------------------
  const validFlexibleCreditIds = new Set<string>();
  const validFlexibleAdditionRefs = new Set<string>();
  const validFlexibleInstallmentRefs = new Set<string>();
  const activeOrResidualFlexByMember = new Map<string, FlexibleCreditScanRow[]>();
  const activeSisaKliringMembers = new Set<string>();

  for (const fc of dataset.flexibleCredits) {
    if (!fc.id) continue;
    addIdVariants(validFlexibleCreditIds, fc.id);

    const additions = parseFlexibleCreditAdditionsJson(fc.additions_json);
    const installments = parseFlexibleCreditInstallmentsJson(fc.installments_json);

    for (const add of additions) {
      addIdVariants(validFlexibleAdditionRefs, add.ref);
    }
    for (const inst of installments) {
      addIdVariants(validFlexibleInstallmentRefs, inst.ref);
    }

    const member = fc.member_id ? memberById.get(fc.member_id) ?? null : null;
    const memberName = member?.nama ?? null;
    const memberNrp = member?.nrp ?? null;
    const typeLabel = isValidFlexibleCreditType(fc.credit_type)
      ? normalizeFlexibleCreditType(fc.credit_type)
      : String(fc.credit_type || 'FLEXIBLE').trim().toUpperCase();
    const refCode = `${typeLabel}-${fc.id.slice(0, 8).toUpperCase()}`;
    const txDate = String(fc.last_addition_date || fc.opened_date || '').slice(0, 10);

    const totalPrincipal = toIntRupiah(fc.total_principal_accumulated, 0);
    const totalPaid = toIntRupiah(fc.total_paid, 0);
    const remainingBalance = toIntRupiah(fc.remaining_balance, 0);
    const additionCount = Math.max(0, Math.trunc(Number(fc.addition_count ?? 0) || 0));
    const installmentCount = Math.max(0, Math.trunc(Number(fc.installment_count ?? 0) || 0));
    const normStatus = normalizeFlexibleCreditStatus(fc.status);

    if (fc.member_id && (normStatus === 'ACTIVE' || remainingBalance > 0)) {
      const list = activeOrResidualFlexByMember.get(fc.member_id) ?? [];
      list.push(fc);
      activeOrResidualFlexByMember.set(fc.member_id, list);

      if (typeLabel === 'SISA_KLIRING' && normStatus === 'ACTIVE' && remainingBalance > 0) {
        activeSisaKliringMembers.add(fc.member_id);
      }
    }

    const additionsSum = additions.reduce((sum, a) => sum + toIntRupiah(a.amount, 0), 0);
    const installmentsSum = installments.reduce((sum, i) => sum + toIntRupiah(i.amount, 0), 0);

    const hasJsonEntries = additions.length > 0 || installments.length > 0;
    const hasTotalsWithoutJson = !hasJsonEntries && (totalPrincipal > 0 || totalPaid > 0);
    const canRepairFlexible =
      !hasTotalsWithoutJson &&
      !(additions.length === 0 && totalPrincipal > 0) &&
      additionsSum >= installmentsSum;

    // 3a. Arithmetic invariant
    const expectedRemaining = totalPrincipal - totalPaid;
    if (expectedRemaining !== remainingBalance || remainingBalance < 0) {
      issues.push({
        id: `fc-arith:${fc.id}`,
        category: 'engine3_flexible_credits',
        issueCode: 'FLEXIBLE_ARITHMETIC_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'flexible_credits',
        recordId: fc.id,
        referenceCode: refCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: expectedRemaining,
        actualValue: remainingBalance,
        differenceAmount: Math.abs(expectedRemaining - remainingBalance),
        description: `Piutang ${typeLabel} tidak seimbang (${formatRupiah(totalPrincipal)} - ${formatRupiah(totalPaid)} != ${formatRupiah(remainingBalance)})`,
        reason: `Selisih total_principal_accumulated (${formatRupiah(totalPrincipal)}) - total_paid (${formatRupiah(totalPaid)}) = ${formatRupiah(expectedRemaining)}, berbeda dengan remaining_balance (${formatRupiah(remainingBalance)}).`,
        repairable: canRepairFlexible,
        ...(canRepairFlexible ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 3b. additions_json & installments_json sum/count invariant
    const additionsMismatch =
      (additions.length > 0 || additionCount > 0 || totalPrincipal > 0) &&
      (additionsSum !== totalPrincipal || additions.length !== additionCount);
    const installmentsMismatch =
      installmentsSum !== totalPaid || installments.length !== installmentCount;

    if (additionsMismatch || installmentsMismatch) {
      const reasons: string[] = [];
      if (additionsSum !== totalPrincipal) {
        reasons.push(
          `sum(additions_json) (${formatRupiah(additionsSum)}) != total_principal_accumulated (${formatRupiah(totalPrincipal)})`
        );
      }
      if (additions.length !== additionCount) {
        reasons.push(`additions_json.length (${additions.length}) != addition_count (${additionCount})`);
      }
      if (installmentsSum !== totalPaid) {
        reasons.push(
          `sum(installments_json) (${formatRupiah(installmentsSum)}) != total_paid (${formatRupiah(totalPaid)})`
        );
      }
      if (installments.length !== installmentCount) {
        reasons.push(
          `installments_json.length (${installments.length}) != installment_count (${installmentCount})`
        );
      }

      const diffAmt =
        Math.abs(additionsSum - totalPrincipal) + Math.abs(installmentsSum - totalPaid);
      issues.push({
        id: `fc-json:${fc.id}`,
        category: 'engine3_flexible_credits',
        issueCode: 'FLEXIBLE_JSON_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'flexible_credits',
        recordId: fc.id,
        referenceCode: refCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: additionsSum - installmentsSum,
        actualValue: totalPrincipal - totalPaid,
        differenceAmount: diffAmt,
        description: `Ringkasan kolom ${typeLabel} tidak sinkron dengan JSON mutasi`,
        reason: `Ketidaksesuaian JSON Mesin 3 pada ${refCode}: ${reasons.join('; ')}.`,
        repairable: canRepairFlexible,
        ...(canRepairFlexible ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 3c. Status invariant
    if (
      (normStatus === 'PAID' && remainingBalance > 0) ||
      (normStatus === 'ACTIVE' && remainingBalance === 0)
    ) {
      const expectedStatus = remainingBalance === 0 ? 'PAID' : 'ACTIVE';
      issues.push({
        id: `fc-status:${fc.id}`,
        category: 'engine3_flexible_credits',
        issueCode: 'FLEXIBLE_STATUS_MISMATCH',
        severity: 'MEDIUM',
        sourceTable: 'flexible_credits',
        recordId: fc.id,
        referenceCode: refCode,
        memberName,
        memberNrp,
        transactionDate: txDate,
        expectedValue: expectedStatus,
        actualValue: fc.status || normStatus,
        differenceAmount: remainingBalance,
        description: `Status ${typeLabel} (${fc.status}) tidak sesuai sisa piutang (${formatRupiah(remainingBalance)})`,
        reason:
          normStatus === 'PAID'
            ? `Status piutang tercatat lunas (${fc.status}), namun remaining_balance masih ${formatRupiah(remainingBalance)}.`
            : `Sisa piutang sudah Rp 0, namun status masih tercatat ${fc.status || 'ACTIVE'}.`,
        repairable: canRepairFlexible,
        ...(canRepairFlexible ? { repairAction: 'repair_engine_summaries' as const } : {}),
      });
    }

    // 3e. Dangling member_id
    if (!fc.member_id || !validMemberIds.has(fc.member_id)) {
      issues.push({
        id: `fc-member:${fc.id}`,
        category: 'engine3_flexible_credits',
        issueCode: 'FLEXIBLE_DANGLING_MEMBER',
        severity: 'HIGH',
        sourceTable: 'flexible_credits',
        recordId: fc.id,
        referenceCode: refCode,
        memberName: null,
        memberNrp: null,
        transactionDate: txDate,
        expectedValue: 'Anggota terdaftar',
        actualValue: fc.member_id || '-',
        differenceAmount: Math.max(0, remainingBalance),
        description: `Piutang ${typeLabel} merujuk member_id tidak terdaftar`,
        reason: `member_id "${fc.member_id || '-'}" pada tabel flexible_credits tidak ditemukan di tabel anggota.`,
        repairable: false,
      });
    }
  }

  // 3d. Clearance integrity on RESIGNED_DEBT / RESIGNED members across 3 Engines
  const settlementDateByMember = new Map<string, string>();
  const validSettlementIds = new Set<string>();
  const validSettlementMemberIds = new Set<string>();
  const validResidualCreditIds = new Set<string>();

  for (const ms of dataset.memberSettlements) {
    addIdVariants(validSettlementIds, ms.id);
    addIdVariants(validSettlementMemberIds, ms.member_id);
    addIdVariants(validResidualCreditIds, ms.residual_credit_id);
    if (ms.member_id && ms.settlement_date) {
      settlementDateByMember.set(ms.member_id, ms.settlement_date.slice(0, 10));
    }
  }

  for (const member of dataset.members) {
    if (!member.id) continue;
    const membershipStatus = String(member.membership_status || '').trim().toUpperCase();
    const txDate = settlementDateByMember.get(member.id) || '';

    if (membershipStatus === 'RESIGNED_DEBT' && !activeSisaKliringMembers.has(member.id)) {
      issues.push({
        id: `clearance-resigned-debt:${member.id}`,
        category: 'engine3_flexible_credits',
        issueCode: 'RESIGNED_DEBT_MISSING_SISA_KLIRING',
        severity: 'HIGH',
        sourceTable: 'anggota',
        recordId: member.id,
        referenceCode: member.nrp || member.id.slice(0, 8).toUpperCase(),
        memberName: member.nama,
        memberNrp: member.nrp,
        transactionDate: txDate,
        expectedValue: 'SISA_KLIRING ACTIVE > Rp 0',
        actualValue: 'Tidak ditemukan SISA_KLIRING ACTIVE',
        differenceAmount: 0,
        description: `Anggota RESIGNED_DEBT (${member.nama}) tidak memiliki siklus SISA_KLIRING ACTIVE`,
        reason: `Anggota ${member.nrp} - ${member.nama} berstatus RESIGNED_DEBT namun tidak memiliki record flexible_credits ACTIVE bertipe SISA_KLIRING dengan remaining_balance > 0.`,
        repairable: false,
      });
    }

    if (membershipStatus === 'RESIGNED') {
      const remLoans = activeOrResidualLoansByMember.get(member.id) ?? [];
      const remDeposits = positiveDepositsByMember.get(member.id) ?? [];
      const remFlex = activeOrResidualFlexByMember.get(member.id) ?? [];

      const totalLoanRem = remLoans.reduce(
        (sum, l) => sum + Math.max(0, toIntRupiah(l.remaining_principal, 0)),
        0
      );
      const totalDepRem = remDeposits.reduce(
        (sum, d) => sum + Math.max(0, toIntRupiah(d.balance, 0)),
        0
      );
      const totalFlexRem = remFlex.reduce(
        (sum, f) => sum + Math.max(0, toIntRupiah(f.remaining_balance, 0)),
        0
      );

      if (remLoans.length > 0 || remDeposits.length > 0 || remFlex.length > 0) {
        const parts: string[] = [];
        if (remLoans.length > 0) {
          parts.push(`Pinjaman (${remLoans.length} akad, sisa ${formatRupiah(totalLoanRem)})`);
        }
        if (remDeposits.length > 0) {
          parts.push(`Simpanan (${remDeposits.length} rekening, saldo ${formatRupiah(totalDepRem)})`);
        }
        if (remFlex.length > 0) {
          parts.push(`Piutang Bergulir (${remFlex.length} siklus, sisa ${formatRupiah(totalFlexRem)})`);
        }

        const totalOutstanding = totalLoanRem + totalDepRem + totalFlexRem;
        issues.push({
          id: `clearance-resigned:${member.id}`,
          category: 'engine3_flexible_credits',
          issueCode: 'RESIGNED_STILL_HAS_ENGINE_BALANCE',
          severity: 'HIGH',
          sourceTable: 'anggota',
          recordId: member.id,
          referenceCode: member.nrp || member.id.slice(0, 8).toUpperCase(),
          memberName: member.nama,
          memberNrp: member.nrp,
          transactionDate: txDate,
          expectedValue: 0,
          actualValue: totalOutstanding,
          differenceAmount: totalOutstanding,
          description: `Anggota RESIGNED (${member.nama}) masih memiliki saldo/kewajiban di 3 Mesin`,
          reason: `Anggota ${member.nrp} - ${member.nama} berstatus RESIGNED namun masih tercatat memiliki saldo/kewajiban aktif: ${parts.join(', ')}.`,
          repairable: false,
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // CHECK 4: CASH FLOW INTEGRITY (bounded strictly to dataset.year)
  // ---------------------------------------------------------------------------
  const validSaleIds = new Set<string>();
  const validSaleNumbers = new Set<string>();
  for (const sale of dataset.sales) {
    addIdVariants(validSaleIds, sale.id);
    addIdVariants(validSaleNumbers, sale.sale_number);
  }
  for (const extraSale of dataset.extraSales ?? []) {
    addIdVariants(validSaleIds, extraSale.id);
    addIdVariants(validSaleNumbers, extraSale.sale_number);
  }

  const validPurchaseIds = new Set<string>();
  const validPurchaseInvoices = new Set<string>();
  for (const purchase of dataset.purchases) {
    addIdVariants(validPurchaseIds, purchase.id);
    addIdVariants(validPurchaseInvoices, purchase.invoice_number);
  }

  const validCashierShiftIds = new Set<string>();
  for (const shift of dataset.cashierShifts) {
    addIdVariants(validCashierShiftIds, shift.id);
  }

  const validClosingIds = new Set<string>();
  for (const closing of dataset.fiscalYearClosings) {
    addIdVariants(validClosingIds, closing.id);
  }

  const allValidReferenceSets: ReadonlyArray<Set<string>> = [
    validLoanIds,
    validLoanNumbers,
    validLoanPaymentRefs,
    validMemberDepositIds,
    validDepositRefs,
    validFlexibleCreditIds,
    validFlexibleAdditionRefs,
    validFlexibleInstallmentRefs,
    validSettlementIds,
    validSettlementMemberIds,
    validResidualCreditIds,
    validMemberIds,
    validSaleIds,
    validSaleNumbers,
    validPurchaseIds,
    validPurchaseInvoices,
    validCashierShiftIds,
    validClosingIds,
  ];

  // Index POS cash_flow rows in year by exact & upper reference_id
  const posCashFlowsByRef = new Map<string, CashFlowScanRow[]>();
  const addPosCfRef = (key: string, row: CashFlowScanRow) => {
    if (!key) return;
    const list = posCashFlowsByRef.get(key) ?? [];
    list.push(row);
    posCashFlowsByRef.set(key, list);
  };

  for (const cf of dataset.cashFlows) {
    if (!cf.id || !isPosCashSaleCategory(cf.category)) continue;
    if (String(cf.direction || '').trim().toLowerCase() === 'out') continue;
    const refTrim = String(cf.reference_id || '').trim();
    if (!refTrim) continue;
    addPosCfRef(refTrim, cf);
    if (refTrim.toUpperCase() !== refTrim) {
      addPosCfRef(refTrim.toUpperCase(), cf);
    }
  }

  // 4a. Completed sales in year with paid_cash > 0 vs POS cash_flow parity
  for (const sale of dataset.sales) {
    if (!sale.id) continue;
    if (String(sale.sale_status || '').trim().toLowerCase() !== 'completed') continue;
    const paidCash = toIntRupiah(sale.paid_cash, 0);
    if (paidCash <= 0) continue;

    const matchedById = posCashFlowsByRef.get(sale.id) ?? [];
    const saleNumUpper = String(sale.sale_number || '').trim().toUpperCase();
    const matchedByNum = saleNumUpper ? posCashFlowsByRef.get(saleNumUpper) ?? [] : [];

    const uniqueCfMap = new Map<string, CashFlowScanRow>();
    for (const r of matchedById) uniqueCfMap.set(r.id, r);
    for (const r of matchedByNum) uniqueCfMap.set(r.id, r);
    const matchedCfs = Array.from(uniqueCfMap.values());

    const saleCode = sale.sale_number?.trim() || `POS-${sale.id.slice(0, 8).toUpperCase()}`;
    const txDate = String(sale.transaction_date || sale.created_at || '').slice(0, 10);
    const member = sale.member_id ? memberById.get(sale.member_id) ?? null : null;

    if (matchedCfs.length === 0) {
      if (isHistoricalImportedSale(sale)) {
        excludedHistoricalImportedSalesCount += 1;
        continue;
      }

      issues.push({
        id: `pos-missing-cf:${sale.id}`,
        category: 'cash_flow_integrity',
        issueCode: 'POS_CASH_MISSING_CASH_FLOW',
        severity: 'HIGH',
        sourceTable: 'sales',
        recordId: sale.id,
        referenceCode: saleCode,
        memberName: member?.nama ?? null,
        memberNrp: member?.nrp ?? null,
        transactionDate: txDate,
        expectedValue: paidCash,
        actualValue: 0,
        differenceAmount: paidCash,
        description: `Penjualan POS tunai ${saleCode} (${formatRupiah(paidCash)}) belum tercatat di cash_flow`,
        reason: `Transaksi penjualan selesai ${saleCode} dengan paid_cash ${formatRupiah(paidCash)} pada tahun buku ${dataset.year} tidak memiliki pasangan mutasi kas masuk pada tabel cash_flow.`,
        repairable: false,
        cashDirection: 'in',
      });
      continue;
    }

    const totalCfAmount = matchedCfs.reduce((sum, r) => sum + toIntRupiah(r.amount, 0), 0);
    if (totalCfAmount !== paidCash) {
      issues.push({
        id: `pos-mismatch-cf:${sale.id}`,
        category: 'cash_flow_integrity',
        issueCode: 'POS_CASH_AMOUNT_MISMATCH',
        severity: 'HIGH',
        sourceTable: 'sales',
        recordId: sale.id,
        referenceCode: saleCode,
        memberName: member?.nama ?? null,
        memberNrp: member?.nrp ?? null,
        transactionDate: txDate,
        expectedValue: paidCash,
        actualValue: totalCfAmount,
        differenceAmount: Math.abs(paidCash - totalCfAmount),
        description: `Nominal kas POS ${saleCode} berbeda dengan cash_flow (${formatRupiah(totalCfAmount)} vs ${formatRupiah(paidCash)})`,
        reason: `Penjualan ${saleCode} mencatat paid_cash ${formatRupiah(paidCash)}, namun total entri POS pada cash_flow berjumlah ${formatRupiah(totalCfAmount)}.`,
        repairable: false,
      });
    }
  }

  const cfRefSets: CashFlowReferenceSets = {
    validLoanIds,
    validLoanNumbers,
    validLoanPaymentRefs,
    validMemberDepositIds,
    validDepositRefs,
    validFlexibleCreditIds,
    validFlexibleAdditionRefs,
    validFlexibleInstallmentRefs,
    validSettlementIds,
    validSettlementMemberIds,
    validResidualCreditIds,
    validMemberIds,
    validSaleIds,
    validSaleNumbers,
    validPurchaseIds,
    validPurchaseInvoices,
    validCashierShiftIds,
    validClosingIds,
    allValidReferenceSets,
  };

  // 4b. cash_flow rows in year with non-empty reference_id -> verify non-legacy targets
  for (const cf of dataset.cashFlows) {
    const evalRes = evaluateCashFlowOrphanStatus(cf, cfRefSets);
    if (!evalRes.checked) continue;

    if (evalRes.isOrphan) {
      const amount = toIntRupiah(cf.amount, 0);
      const cfCode = `CF-${cf.id.slice(0, 8).toUpperCase()}`;
      const txDate = String(cf.transaction_date || cf.created_at || '').slice(0, 10);
      const cashDirection: 'in' | 'out' =
        String(cf.direction || '').trim().toLowerCase() === 'out' ? 'out' : 'in';
      issues.push({
        id: `cf-orphan:${cf.id}`,
        category: 'cash_flow_integrity',
        issueCode: 'CASH_FLOW_ORPHAN_REFERENCE',
        severity: 'HIGH',
        sourceTable: 'cash_flow',
        recordId: cf.id,
        referenceCode: cfCode,
        memberName: null,
        memberNrp: null,
        transactionDate: txDate,
        expectedValue: `Referensi valid (${evalRes.missingDomainLabel})`,
        actualValue: amount,
        differenceAmount: amount,
        description: String(cf.description || `Mutasi kas ${cf.category} (${cfCode})`),
        reason: `Mutasi cash_flow kategori ${cf.category} memiliki reference_id "${evalRes.refId}" yang tidak ditemukan pada ${evalRes.missingDomainLabel}.`,
        repairable: false,
        cashDirection,
      });
    }
  }

  const sortedIssues = issues.sort((a, b) => {
    if (a.severity !== b.severity) {
      return a.severity === 'HIGH' ? -1 : 1;
    }
    const dateCmp = String(b.transactionDate || '').localeCompare(String(a.transactionDate || ''));
    if (dateCmp !== 0) return dateCmp;
    return a.id.localeCompare(b.id);
  });

  return {
    issues: sortedIssues,
    excludedHistoricalImportedSalesCount,
  };
}

/**
 * Pure 4-category 3-Engine & Cash Flow consistency analyzer.
 */
export function analyzeEngineConsistency(dataset: ConsistencyDataset): ConsistencyIssue[] {
  return analyzeEngineConsistencyWithMeta(dataset).issues;
}

export async function fetchMissingSalesByRefsChunked(
  db: D1Database,
  missingRefs: string[]
): Promise<Array<Pick<SaleScanRow, 'id' | 'sale_number'>>> {
  const uniqueRefs = Array.from(new Set(missingRefs.map((r) => r.trim()).filter(Boolean)));
  if (uniqueRefs.length === 0) return [];

  const found: Array<Pick<SaleScanRow, 'id' | 'sale_number'>> = [];
  const chunkSize = 20; // 20 * 2 IN-list bind params = 40 bind params max per query
  for (let i = 0; i < uniqueRefs.length; i += chunkSize) {
    const slice = uniqueRefs.slice(i, i + chunkSize);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT id, sale_number
         FROM sales
         WHERE id IN (${placeholders})
            OR UPPER(TRIM(COALESCE(sale_number, ''))) IN (${placeholders})`
      )
      .bind(...slice, ...slice.map((s) => s.toUpperCase()))
      .all<Pick<SaleScanRow, 'id' | 'sale_number'>>();
    found.push(...(res.results ?? []));
  }
  return found;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) {
    const headers = new Headers(denied.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(denied.body, { status: denied.status, headers });
  }

  const url = new URL(context.request.url);
  const rawYear = url.searchParams.get('year');
  const defaultYear = Number(getTodayJakartaIso().slice(0, 4));
  let year = defaultYear;

  if (rawYear !== null && rawYear.trim() !== '') {
    const trimmedYear = rawYear.trim();
    if (!/^\d{4}$/.test(trimmedYear)) {
      return jsonResponse(
        { error: 'Parameter year tidak valid (harus 2000–2100).' },
        400,
        NO_STORE_HEADERS
      );
    }
    const parsedYear = Number.parseInt(trimmedYear, 10);
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      return jsonResponse(
        { error: 'Parameter year tidak valid (harus 2000–2100).' },
        400,
        NO_STORE_HEADERS
      );
    }
    year = parsedYear;
  }

  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const { env } = context;

  const [
    cashFlowsRes,
    salesRes,
    loansRes,
    memberDepositsRes,
    flexibleCreditsRes,
    membersRes,
    memberSettlementsRes,
    purchasesRes,
    cashierShiftsRes,
    fiscalYearClosingsRes,
  ] = await Promise.all([
    env.DB.prepare(
      `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_at
       FROM cash_flow
       WHERE transaction_date >= ? AND transaction_date <= ?`
    )
      .bind(yearStart, yearEnd)
      .all<CashFlowScanRow>(),
    env.DB.prepare(
      `SELECT id, sale_number, member_id, shift_id, notes, paid_cash, total_amount, payment_scheme, sale_status, transaction_date, created_at
       FROM sales
       WHERE sale_status = 'completed' AND transaction_date >= ? AND transaction_date <= ?`
    )
      .bind(yearStart, yearEnd)
      .all<SaleScanRow>(),
    env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_code, principal_amount, amount, tenor, agreed_tenor_months,
              paid_terms_count, paid_principal, remaining_principal, status, closed_at,
              payment_history_json, monthly_summary_json, yearly_summary_json,
              transaction_date, disbursed_at, created_at
       FROM loans`
    ).all<LoanScanRow>(),
    env.DB.prepare(
      `SELECT md.id, md.member_id, md.deposit_type_id,
              COALESCE(NULLIF(TRIM(md.deposit_type_code), ''), dt.code) AS deposit_type_code,
              md.balance, md.total_in_all_time, md.total_out_all_time,
              md.status, md.is_terminated, md.monthly_summary_json, md.yearly_summary_json, md.created_at
       FROM member_deposits md
       LEFT JOIN deposit_types dt ON dt.id = md.deposit_type_id`
    ).all<MemberDepositScanRow>(),
    env.DB.prepare(
      `SELECT id, member_id, credit_type, opened_date, last_addition_date, due_date,
              total_principal_accumulated, total_paid, remaining_balance,
              addition_count, installment_count, status, closed_at,
              additions_json, installments_json, monthly_summary_json
       FROM flexible_credits`
    ).all<FlexibleCreditScanRow>(),
    env.DB.prepare('SELECT id, nrp, nama, status, membership_status FROM anggota').all<MemberScanRow>(),
    env.DB.prepare(
      'SELECT id, member_id, residual_credit_id, settlement_date, shu_status FROM member_settlements'
    ).all<MemberSettlementScanRow>(),
    env.DB.prepare('SELECT id, invoice_number FROM purchases').all<PurchaseLookupRow>(),
    env.DB.prepare('SELECT id FROM cashier_shifts').all<CashierShiftLookupRow>(),
    env.DB.prepare('SELECT id FROM fiscal_year_closings').all<FiscalYearClosingLookupRow>(),
  ]);

  const cashFlows = cashFlowsRes.results ?? [];
  const sales = salesRes.results ?? [];

  // Bounded chunked lookup on sales only if a POS cash_flow row in `year` references a sale outside `year`
  const yearSaleRefs = new Set<string>();
  for (const s of sales) {
    addIdVariants(yearSaleRefs, s.id);
    addIdVariants(yearSaleRefs, s.sale_number);
  }
  const missingPosRefs: string[] = [];
  for (const cf of cashFlows) {
    if (!isPosCashSaleCategory(cf.category)) continue;
    const refId = String(cf.reference_id || '').trim();
    if (refId && !yearSaleRefs.has(refId) && !yearSaleRefs.has(refId.toUpperCase())) {
      missingPosRefs.push(refId);
    }
  }
  const extraSales =
    missingPosRefs.length > 0
      ? await fetchMissingSalesByRefsChunked(env.DB, missingPosRefs)
      : [];

  const { issues, excludedHistoricalImportedSalesCount } = analyzeEngineConsistencyWithMeta({
    year,
    cashFlows,
    sales,
    extraSales,
    loans: loansRes.results ?? [],
    memberDeposits: memberDepositsRes.results ?? [],
    flexibleCredits: flexibleCreditsRes.results ?? [],
    members: membersRes.results ?? [],
    memberSettlements: memberSettlementsRes.results ?? [],
    purchases: purchasesRes.results ?? [],
    cashierShifts: cashierShiftsRes.results ?? [],
    fiscalYearClosings: fiscalYearClosingsRes.results ?? [],
  });

  const summaryByCategory: ConsistencySummaryByCategory = {
    engine1_loans: 0,
    engine2_deposits: 0,
    engine3_flexible_credits: 0,
    cash_flow_integrity: 0,
  };
  for (const issue of issues) {
    summaryByCategory[issue.category] += 1;
  }

  const result: ConsistencyScanResult = {
    year,
    scannedAt: new Date().toISOString(),
    totalIssues: issues.length,
    summaryByCategory,
    issues,
    excludedHistoricalImportedSalesCount,
    summary: {
      totalCount: issues.length,
    },
  };

  return jsonResponse(result, 200, NO_STORE_HEADERS);
};
