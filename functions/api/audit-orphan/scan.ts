import {
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { parseLoanPaymentHistoryJson } from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

type OrphanSourceTable =
  | 'cash_flow'
  | 'loans'
  | 'member_deposits'
  | 'loan_schedules'
  | 'loan_repayments'
  | 'deposit_transactions'
  | 'flexible_credits';

type OrphanAnomalyType = 'orphan_delete' | 'missing_receipt_and_cashflow';

type OrphanModuleCategory =
  | 'Arus Kas Pinjaman'
  | 'Arus Kas Simpanan'
  | 'Arus Kas Retail/Bon'
  | 'Kontrak Pinjaman'
  | 'Rekening Simpanan'
  | 'Jadwal Angsuran'
  | 'Pembayaran Angsuran'
  | 'Transaksi Simpanan'
  | 'Angsuran Tanpa Kwitansi/Kas'
  | 'Piutang Bergulir';

interface OrphanRecordItem {
  id: string;
  sourceTable: OrphanSourceTable;
  anomalyType?: OrphanAnomalyType;
  recommendedActionLabel?: string;
  referenceCode: string;
  transactionDate: string;
  moduleCategory: OrphanModuleCategory;
  description: string;
  amount: number;
  direction?: 'in' | 'out' | 'neutral';
  missingTarget: string;
  reason: string;
  rawRecord: Record<string, unknown>;
}

interface OrphanScanSummary {
  totalCount: number;
  cashInImpact: number;
  cashOutImpact: number;
  cashFlowOrphanCount: number;
  orphanDeleteCount: number;
  missingSyncCount: number;
  missingSyncAmount: number;
}

interface CashFlowScanRow {
  id: string;
  direction: string;
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_at: string;
}

interface LoanScanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_code: string | null;
  refinanced_loan_id: string | null;
  topup_settlement_amount: number;
  principal_amount: number;
  amount: number;
  cost_price: number;
  item_description: string | null;
  notes: string | null;
  status: string;
  transaction_date: string;
  disbursed_at: string | null;
  created_at: string;
  first_due_period: string | null;
  monthly_installment: number;
  last_installment_amount: number;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  next_unpaid_period: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  payment_history_json: string | null;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
}

interface LoanScheduleScanRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: string;
}

interface LoanRepaymentScanRow {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  transaction_date: string;
  payment_date: string;
  receipt_number: string | null;
  notes: string | null;
  payment_method: string;
  created_at: string;
}

interface MemberScanRow {
  id: string;
  nrp: string;
  nama: string;
  status: string;
  membership_status?: string | null;
}

interface MemberSettlementScanRow {
  id: string;
  member_id: string;
  residual_credit_id: string | null;
}

interface MemberDepositScanRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  balance: number;
  created_at: string;
}

interface DepositTxScanRow {
  id: string;
  member_deposit_id: string;
  reference_no: string | null;
  amount: number;
  transaction_type: string;
  notes: string | null;
  description: string | null;
  created_at: string;
}

interface SaleScanRow {
  id: string;
  sale_number: string;
  total_amount: number;
}

interface StoreCreditPaymentScanRow {
  id: string;
  sale_id: string | null;
  receipt_number: string | null;
  amount: number;
}

interface FlexibleCreditScanRow {
  id: string;
  member_id: string;
  credit_type: string;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  status: string;
  additions_json: string | null;
  installments_json: string | null;
}

interface FailedDebitScanRow {
  id: string;
}

interface FailedDebitTxScanRow {
  id: string;
  receipt_number: string | null;
}

interface OrphanScanDataset {
  cashFlows: CashFlowScanRow[];
  loans: LoanScanRow[];
  loanSchedules: LoanScheduleScanRow[];
  loanRepayments: LoanRepaymentScanRow[];
  loanInstallments: never[];
  members: MemberScanRow[];
  memberDeposits: MemberDepositScanRow[];
  depositTransactions: DepositTxScanRow[];
  lebaranCycles: never[];
  sales: SaleScanRow[];
  storeCreditPayments: StoreCreditPaymentScanRow[];
  flexibleCredits: FlexibleCreditScanRow[];
  memberSettlements?: MemberSettlementScanRow[];
  failedDebits?: FailedDebitScanRow[];
  failedDebitTransactions?: FailedDebitTxScanRow[];
}

const EXEMPT_CASH_FLOW_CATEGORIES = new Set<string>([
  'SALDO_AWAL_SIMPANAN',
  'SALDO_AWAL',
  'SALDO-AWAL',
  'MODAL_KASIR_AWAL',
  'PENUTUPAN_KASIR',
  'PENJUALAN_KASIR_TUNAI',
  'BEBAN_OPERASIONAL',
  'RESTOCK_SUPPLIER',
  'PEMBELIAN_BARANG',
  'PEMBAGIAN_SHU_RAT',
  'KOREKSI_PEMBATALAN',
]);

const FLEXIBLE_CREDIT_OUTFLOW_CATEGORIES = new Set<string>([
  'TALANGAN_GAGAL_DEBET',
  'PENCAIRAN_BAYAR_SENDIRI',
  'FLEXIBLE_CREDIT_DISBURSEMENT',
]);

const FLEXIBLE_CREDIT_REPAYMENT_CATEGORIES = new Set<string>([
  'PELUNASAN_GAGAL_DEBET',
  'ANGSURAN_BAYAR_SENDIRI',
  'FLEXIBLE_CREDIT_REPAYMENT',
  'PELUNASAN_SISA_KLIRING',
]);

const CLEARANCE_CASH_FLOW_CATEGORIES = new Set<string>([
  'KLIRING_ANGGOTA_KELUAR',
  'PELUNASAN_DEFISIT_KLIRING',
  'PEMBAYARAN_ANGSURAN_SISA_KLIRING',
  'PEMBAYARAN_TITIPAN_SHU',
]);

function hasRefInSets(refId: string, sets: ReadonlyArray<Set<string>>): boolean {
  if (!refId) return false;
  const upper = refId.toUpperCase();
  return sets.some((s) => s.has(refId) || s.has(upper));
}

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
}

function stripResignedNrpPrefix(nrp?: string | null): string {
  return String(nrp || '')
    .trim()
    .replace(/^\(lama\s*\d+\)\s*/i, '')
    .trim();
}

function isEightDigitDateStamp(token: string): boolean {
  return /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(token);
}

function extractContractCodes(description: string): string[] {
  const matches =
    description.match(
      /\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi
    ) || [];
  return Array.from(new Set(matches.map((m) => m.toUpperCase())));
}

function extractReceiptCodes(description: string): string[] {
  const matches =
    description.match(/\b(KW-[A-Z0-9/_-]+|(?:KW|KS|KB)\d{4}-\d{4,})\b/gi) || [];
  return Array.from(new Set(matches.map((m) => m.toUpperCase())));
}

function extractEngine1BatchRefs(description: string): string[] {
  const matches =
    description.match(/\b(PINJ-(?:BATCH|TOPUP|DISB)-[A-Z0-9_-]+)\b/gi) || [];
  return Array.from(new Set(matches.map((m) => m.toUpperCase())));
}

function extractCandidateNrps(description: string): string[] {
  if (!description) return [];
  const cleaned = description.replace(
    /\b((?:LOAN|PJ)-[A-Z0-9-]+|SALDO-AWAL-[^\s—|,)\]"']+|KW-[A-Z0-9/_-]+|CF-[A-Z0-9-]+|(?:LN|KW|KS|POS|PB|KB|RB)\d{4}-\d{4,})\b/gi,
    ' '
  );
  const matches = cleaned.match(/\b\d{5,12}\b/g) || [];
  const candidates: string[] = [];
  for (const token of matches) {
    if (isEightDigitDateStamp(token)) continue;
    if (!candidates.includes(token)) {
      candidates.push(token);
    }
  }
  return candidates;
}

function normalizeDateYmd(value?: string | null): string {
  if (!value) return '';
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function extractPeriodNumberFromText(text?: string | null): number | null {
  if (!text) return null;
  const match = String(text).match(
    /(?:\b(?:bln|bulan|angsuran)\s*ke[-\s]*|\bke[-\s]*|\/B)(\d+)\b/i
  );
  if (!match) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function extractCompensationAmountFromNotes(notes?: string | null): number {
  if (!notes) return 0;
  const match = String(notes).match(/\[LUNAS KOMPENSASI\][^|]*?\bRp\s*([\d.,]+)/i);
  if (!match) return 0;
  const digits = match[1].replace(/[^\d]/g, '');
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function isLoanInstallmentCashFlowRow(cf: CashFlowScanRow): boolean {
  if (String(cf.direction || '').trim().toLowerCase() === 'out') return false;
  const catKey = normalizeCategoryKey(cf.category);
  if (
    catKey === 'ANGSURAN_PINJAMAN' ||
    catKey === 'ANGSURAN_PEMBIAYAAN' ||
    catKey === 'ANGSURAN_PEMBIAYAAN_BARANG' ||
    catKey === 'PEMBAYARAN_PINJAMAN' ||
    catKey === 'PELUNASAN_PINJAMAN' ||
    catKey === 'LOAN_REPAYMENT' ||
    catKey === 'LOAN_TOPUP_COMPENSATION'
  ) {
    return true;
  }
  return (
    catKey.includes('ANGSURAN') &&
    (catKey.includes('PINJAMAN') || catKey.includes('PEMBIAYAAN'))
  );
}

function isTopupCompensationPaymentMethod(method?: string | null): boolean {
  const normalized = String(method ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return (
    normalized === 'TOPUP_COMPENSATION' ||
    normalized === 'KOMPENSASI TOP-UP' ||
    normalized === 'KOMPENSASI_TOP_UP' ||
    normalized === 'KOMPENSASI_TOPUP'
  );
}

function isPerPeriodTopupRepayment(rep: LoanRepaymentScanRow): boolean {
  return Boolean(rep.schedule_id) && isTopupCompensationPaymentMethod(rep.payment_method);
}

function isLegacyLumpSumTopupRepayment(rep: LoanRepaymentScanRow): boolean {
  return !rep.schedule_id && isTopupCompensationPaymentMethod(rep.payment_method);
}

function isPerPeriodMigrationRepayment(rep: LoanRepaymentScanRow): boolean {
  const methodUpper = String(rep.payment_method ?? '').trim().toUpperCase();
  const receiptUpper = String(rep.receipt_number ?? '').trim().toUpperCase();
  return methodUpper === 'SALDO_AWAL_MIGRASI' || receiptUpper.startsWith('KW-MIGRASI/');
}

function isLegacyLumpSumSaldoAwalRepayment(rep: LoanRepaymentScanRow): boolean {
  if (isPerPeriodMigrationRepayment(rep)) return false;
  const methodUpper = String(rep.payment_method ?? '').trim().toUpperCase();
  const notesLower = String(rep.notes ?? '').trim().toLowerCase();
  if (notesLower.includes('total terangsur saldo awal')) {
    return true;
  }
  return !rep.schedule_id && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL');
}

function analyzeOrphanRecords(dataset: OrphanScanDataset): OrphanRecordItem[] {
  const validLoanIds = new Set<string>();
  const validLoanNumbers = new Set<string>();
  const memberIdsWithLoans = new Set<string>();
  const validLoanPaymentRefs = new Set<string>();
  const loanPaymentHistoryByLoanId = new Map<
    string,
    ReturnType<typeof parseLoanPaymentHistoryJson>
  >();

  for (const loan of dataset.loans) {
    if (loan.id) validLoanIds.add(loan.id);
    if (loan.loan_number) validLoanNumbers.add(loan.loan_number.trim().toUpperCase());
    if (loan.member_id) memberIdsWithLoans.add(loan.member_id);
    const history = parseLoanPaymentHistoryJson(loan.payment_history_json);
    if (loan.id && history.length > 0) {
      loanPaymentHistoryByLoanId.set(loan.id, history);
    }
    for (const entry of history) {
      const trimmedRef = String(entry.ref || '').trim();
      if (trimmedRef) {
        validLoanPaymentRefs.add(trimmedRef);
        validLoanPaymentRefs.add(trimmedRef.toUpperCase());
      }
    }
  }

  const validScheduleIds = new Set<string>();
  for (const sch of dataset.loanSchedules) {
    if (sch.id) validScheduleIds.add(sch.id);
  }

  const validRepaymentIds = new Set<string>();
  for (const rep of dataset.loanRepayments) {
    if (rep.id) validRepaymentIds.add(rep.id);
  }

  const validMemberIds = new Set<string>();
  const validMemberNrps = new Set<string>();
  const nrpToMemberId = new Map<string, string>();
  for (const member of dataset.members) {
    if (!member.id) continue;
    validMemberIds.add(member.id);
    const rawNrp = String(member.nrp || '').trim().toUpperCase();
    if (rawNrp) {
      validMemberNrps.add(rawNrp);
      nrpToMemberId.set(rawNrp, member.id);
      const stripped = stripResignedNrpPrefix(rawNrp).toUpperCase();
      if (stripped) {
        validMemberNrps.add(stripped);
        nrpToMemberId.set(stripped, member.id);
      }
    }
  }

  const validMemberDepositIds = new Set<string>();
  for (const md of dataset.memberDeposits) {
    if (md.id) validMemberDepositIds.add(md.id);
  }

  const validDepositTxIds = new Set<string>();
  const validDepositReceipts = new Set<string>();
  for (const tx of dataset.depositTransactions) {
    if (tx.id) validDepositTxIds.add(tx.id);
    if (tx.reference_no) {
      validDepositReceipts.add(tx.reference_no.trim().toUpperCase());
    }
    const combinedText = `${String(tx.notes || '')} ${String(tx.description || '')}`;
    for (const code of extractReceiptCodes(combinedText)) {
      validDepositReceipts.add(code);
    }
  }

  const validSaleIds = new Set<string>();
  const validSaleNumbers = new Set<string>();
  for (const sale of dataset.sales) {
    if (sale.id) validSaleIds.add(sale.id);
    if (sale.sale_number) validSaleNumbers.add(sale.sale_number.trim().toUpperCase());
  }

  const validCreditPaymentIds = new Set<string>();
  const validCreditReceipts = new Set<string>();
  for (const cp of dataset.storeCreditPayments) {
    if (cp.id) validCreditPaymentIds.add(cp.id);
    if (cp.receipt_number) {
      validCreditReceipts.add(cp.receipt_number.trim().toUpperCase());
    }
  }

  const validFlexibleCreditIds = new Set<string>();
  const validFlexibleAdditionRefs = new Set<string>();
  const validFlexibleInstallmentRefs = new Set<string>();
  for (const fc of dataset.flexibleCredits ?? []) {
    if (fc.id) {
      const fcId = String(fc.id).trim();
      if (fcId) {
        validFlexibleCreditIds.add(fcId);
        validFlexibleCreditIds.add(fcId.toUpperCase());
      }
    }
    for (const add of parseFlexibleCreditAdditionsJson(fc.additions_json)) {
      const ref = String(add.ref || '').trim();
      if (ref) {
        validFlexibleAdditionRefs.add(ref);
        validFlexibleAdditionRefs.add(ref.toUpperCase());
      }
    }
    for (const inst of parseFlexibleCreditInstallmentsJson(fc.installments_json)) {
      const ref = String(inst.ref || '').trim();
      if (ref) {
        validFlexibleInstallmentRefs.add(ref);
        validFlexibleInstallmentRefs.add(ref.toUpperCase());
      }
    }
  }

  const validFailedDebitIds = new Set<string>();
  for (const fd of dataset.failedDebits ?? []) {
    const fdId = String(fd.id || '').trim();
    if (fdId) {
      validFailedDebitIds.add(fdId);
      validFailedDebitIds.add(fdId.toUpperCase());
    }
  }
  for (const fdt of dataset.failedDebitTransactions ?? []) {
    const fdtId = String(fdt.id || '').trim();
    if (fdtId) {
      validFailedDebitIds.add(fdtId);
      validFailedDebitIds.add(fdtId.toUpperCase());
    }
    const receiptNo = String(fdt.receipt_number || '').trim();
    if (receiptNo) {
      validFailedDebitIds.add(receiptNo);
      validFailedDebitIds.add(receiptNo.toUpperCase());
    }
  }

  const validSettlementIds = new Set<string>();
  const validSettlementMemberIds = new Set<string>();
  for (const ms of dataset.memberSettlements ?? []) {
    const msId = String(ms.id || '').trim();
    if (msId) {
      validSettlementIds.add(msId);
      validSettlementIds.add(msId.toUpperCase());
    }
    const msMemberId = String(ms.member_id || '').trim();
    if (msMemberId) {
      validSettlementMemberIds.add(msMemberId);
      validSettlementMemberIds.add(msMemberId.toUpperCase());
    }
  }

  const allValidReferenceIds = new Set<string>([
    ...validLoanIds,
    ...validScheduleIds,
    ...validRepaymentIds,
    ...validDepositTxIds,
    ...validMemberDepositIds,
    ...validMemberIds,
    ...validSaleIds,
    ...validCreditPaymentIds,
  ]);

  const findings: OrphanRecordItem[] = [];

  // 1. Scan cash_flow
  for (const cf of dataset.cashFlows) {
    if (!cf.id) continue;
    const id = cf.id;
    const referenceCode = `CF-${id.slice(0, 8).toUpperCase()}`;
    const transactionDate = String(cf.created_at || cf.transaction_date || '');
    const description = String(cf.description || '');
    const amount = toIntRupiah(cf.amount, 0);
    const direction: 'in' | 'out' =
      String(cf.direction || '').toLowerCase() === 'out' ? 'out' : 'in';
    const refId = cf.reference_id ? String(cf.reference_id).trim() : '';
    const catKey = normalizeCategoryKey(cf.category);

    if (
      !catKey ||
      EXEMPT_CASH_FLOW_CATEGORIES.has(catKey) ||
      catKey.startsWith('SALDO_AWAL') ||
      catKey.startsWith('SALDO-AWAL')
    ) {
      continue;
    }

    if (FLEXIBLE_CREDIT_OUTFLOW_CATEGORIES.has(catKey)) {
      const hasValidOutflowRef =
        hasRefInSets(refId, [validFlexibleCreditIds, validFlexibleAdditionRefs]) ||
        (catKey === 'TALANGAN_GAGAL_DEBET' && hasRefInSets(refId, [validFailedDebitIds]));
      if (refId && !hasValidOutflowRef) {
        findings.push({
          id,
          sourceTable: 'cash_flow',
          anomalyType: 'orphan_delete',
          recommendedActionLabel: 'Hapus Permanen',
          referenceCode,
          transactionDate,
          moduleCategory: 'Arus Kas Retail/Bon',
          description: description || `(${cf.category})`,
          amount,
          direction,
          missingTarget:
            catKey === 'TALANGAN_GAGAL_DEBET'
              ? 'flexible_credits / failed_debits'
              : 'flexible_credits',
          reason: `reference_id "${refId}" pada mutasi ${catKey} tidak ditemukan di tabel flexible_credits${
            catKey === 'TALANGAN_GAGAL_DEBET' ? ' maupun arsip failed_debits' : ''
          }.`,
          rawRecord: cf as unknown as Record<string, unknown>,
        });
      }
      continue;
    }

    if (FLEXIBLE_CREDIT_REPAYMENT_CATEGORIES.has(catKey)) {
      const hasValidRepaymentRef =
        hasRefInSets(refId, [validFlexibleCreditIds, validFlexibleInstallmentRefs]) ||
        (catKey === 'PELUNASAN_GAGAL_DEBET' && hasRefInSets(refId, [validFailedDebitIds])) ||
        (catKey === 'PELUNASAN_SISA_KLIRING' &&
          hasRefInSets(refId, [validSettlementIds, validMemberIds, validSettlementMemberIds]));
      if (refId && !hasValidRepaymentRef) {
        findings.push({
          id,
          sourceTable: 'cash_flow',
          anomalyType: 'orphan_delete',
          recommendedActionLabel: 'Hapus Permanen',
          referenceCode,
          transactionDate,
          moduleCategory: 'Arus Kas Retail/Bon',
          description: description || `(${cf.category})`,
          amount,
          direction,
          missingTarget:
            catKey === 'PELUNASAN_GAGAL_DEBET'
              ? 'flexible_credits / failed_debits'
              : 'flexible_credits',
          reason: `reference_id "${refId}" pada mutasi ${catKey} tidak ditemukan di tabel flexible_credits${
            catKey === 'PELUNASAN_GAGAL_DEBET' ? ' maupun arsip failed_debits' : ''
          }.`,
          rawRecord: cf as unknown as Record<string, unknown>,
        });
      }
      continue;
    }

    const candidateNrps = extractCandidateNrps(description);
    const hasValidGenericRefId = Boolean(refId) && allValidReferenceIds.has(refId);
    const refIdUpper = refId.toUpperCase();
    const isEngine1LoanCategory =
      catKey === 'LOAN_REPAYMENT' ||
      catKey === 'LOAN_DISBURSEMENT' ||
      catKey === 'LOAN_TOPUP_COMPENSATION';
    const isEngine1BatchRef =
      refIdUpper.startsWith('PINJ-BATCH-') ||
      refIdUpper.startsWith('PINJ-TOPUP-') ||
      refIdUpper.startsWith('PINJ-DISB-');

    if (
      catKey.includes('PINJAMAN') ||
      catKey.includes('PEMBIAYAAN') ||
      isEngine1LoanCategory ||
      isEngine1BatchRef
    ) {
      const contractCodes = extractContractCodes(description);
      const engine1BatchRefsInDesc = extractEngine1BatchRefs(description);
      const receiptCodesInDesc = extractReceiptCodes(description);
      const hasValidPaymentRef =
        Boolean(refId) &&
        (validLoanPaymentRefs.has(refId) || validLoanPaymentRefs.has(refIdUpper));
      const hasValidRefId =
        hasValidGenericRefId ||
        (Boolean(refId) && validLoanNumbers.has(refIdUpper)) ||
        hasValidPaymentRef;
      const hasValidContractInDesc = contractCodes.some((code) => validLoanNumbers.has(code));
      const hasValidPaymentRefInDesc =
        engine1BatchRefsInDesc.some((code) => validLoanPaymentRefs.has(code)) ||
        receiptCodesInDesc.some((code) => validLoanPaymentRefs.has(code));

      let missingTarget = '';
      let reason = '';

      if (contractCodes.length > 0 && !hasValidContractInDesc && !hasValidRefId) {
        missingTarget = 'loans (kontrak)';
        reason = `Nomor kontrak ${contractCodes.join(', ')} pada deskripsi tidak ditemukan di tabel loans.`;
      } else if (refId && !hasValidRefId) {
        missingTarget = 'loans / loan_schedules / loan_repayments';
        reason = `reference_id "${refId}" tidak ditemukan pada tabel loans, loan_schedules, maupun loan_repayments.`;
      } else if (!refId && !hasValidContractInDesc && !hasValidPaymentRefInDesc) {
        if (candidateNrps.length > 0) {
          const matchedMemberWithLoan = candidateNrps.some((nrp) => {
            const mId = nrpToMemberId.get(nrp);
            return Boolean(mId && memberIdsWithLoans.has(mId));
          });
          if (!matchedMemberWithLoan) {
            const anyMemberExists = candidateNrps.some((nrp) => validMemberNrps.has(nrp));
            missingTarget = anyMemberExists ? 'loans' : 'loans / anggota';
            reason = anyMemberExists
              ? `Anggota NRP ${candidateNrps.join(', ')} tidak lagi memiliki data kontrak pinjaman di tabel loans dan reference_id kosong.`
              : `NRP ${candidateNrps.join(', ')} tidak ditemukan di tabel anggota dan kontrak pinjamannya tidak ada di tabel loans.`;
          }
        } else if (validLoanIds.size === 0) {
          missingTarget = 'loans';
          reason = 'Mutasi pinjaman tidak memiliki reference_id dan tabel loans saat ini kosong.';
        }
      }

      if (reason) {
        findings.push({
          id,
          sourceTable: 'cash_flow',
          anomalyType: 'orphan_delete',
          recommendedActionLabel: 'Hapus Permanen',
          referenceCode,
          transactionDate,
          moduleCategory: 'Arus Kas Pinjaman',
          description: description || `(${cf.category})`,
          amount,
          direction,
          missingTarget,
          reason,
          rawRecord: cf as unknown as Record<string, unknown>,
        });
      }
      continue;
    }

    if (
      catKey === 'SETORAN_ANGGOTA' ||
      catKey === 'SETORAN_SIMPANAN' ||
      catKey === 'SIMPANAN' ||
      catKey === 'PENARIKAN_SIMPANAN' ||
      CLEARANCE_CASH_FLOW_CATEGORIES.has(catKey)
    ) {
      const receiptCodes = extractReceiptCodes(description);
      const hasValidReceiptInDesc = receiptCodes.some((code) => validDepositReceipts.has(code));
      const hasValidMemberNrp = candidateNrps.some((nrp) => validMemberNrps.has(nrp));

      let missingTarget = '';
      let reason = '';

      if (CLEARANCE_CASH_FLOW_CATEGORIES.has(catKey)) {
        const hasValidKliringRef =
          hasValidGenericRefId ||
          hasRefInSets(refId, [
            validSettlementIds,
            validMemberIds,
            validFlexibleCreditIds,
            validFlexibleInstallmentRefs,
            validSettlementMemberIds,
            validDepositTxIds,
            validMemberDepositIds,
          ]);
        if (!hasValidKliringRef && !hasValidMemberNrp) {
          missingTarget = 'anggota / member_settlements / flexible_credits';
          reason = refId
            ? `reference_id "${refId}" untuk mutasi kliring anggota keluar (${cf.category}) tidak ditemukan di tabel member_settlements, anggota, maupun flexible_credits.`
            : `Data anggota atau penyelesaian kliring keluar (${cf.category}) tidak ditemukan.`;
        }
      } else if (catKey === 'PENARIKAN_SIMPANAN') {
        const hasValidWithdrawalRef =
          hasValidGenericRefId ||
          (Boolean(refId) &&
            (validDepositTxIds.has(refId) ||
              validMemberDepositIds.has(refId) ||
              validMemberIds.has(refId)));
        if (refId && !hasValidWithdrawalRef) {
          missingTarget = 'deposit_transactions';
          reason = `reference_id "${refId}" pada mutasi penarikan simpanan tidak ditemukan di deposit_transactions.`;
        } else if (!refId) {
          if (receiptCodes.length > 0 && !hasValidReceiptInDesc) {
            missingTarget = 'deposit_transactions';
            reason = `Kode kwitansi ${receiptCodes.join(', ')} pada penarikan simpanan tidak ditemukan di tabel deposit_transactions.`;
          } else if (receiptCodes.length === 0 && candidateNrps.length > 0 && !hasValidMemberNrp) {
            missingTarget = 'anggota / deposit_transactions';
            reason = `NRP ${candidateNrps.join(', ')} pada penarikan simpanan tidak ditemukan di tabel anggota.`;
          }
        }
      } else {
        const hasValidDepositRef =
          hasValidGenericRefId ||
          (Boolean(refId) &&
            (validDepositTxIds.has(refId) ||
              validMemberDepositIds.has(refId) ||
              validMemberIds.has(refId) ||
              validDepositReceipts.has(refId.toUpperCase())));
        if (receiptCodes.length > 0 && !hasValidReceiptInDesc && !hasValidDepositRef) {
          missingTarget = 'deposit_transactions';
          reason = `Kode kwitansi ${receiptCodes.join(', ')} tidak lagi ditemukan di tabel deposit_transactions.`;
        } else if (refId && !hasValidDepositRef) {
          missingTarget = 'deposit_transactions / member_deposits / anggota';
          reason = `reference_id "${refId}" pada mutasi simpanan tidak ditemukan di deposit_transactions, member_deposits, maupun anggota.`;
        } else if (
          !refId &&
          receiptCodes.length === 0 &&
          candidateNrps.length > 0 &&
          !hasValidMemberNrp
        ) {
          missingTarget = 'anggota / deposit_transactions';
          reason = `NRP ${candidateNrps.join(', ')} pada mutasi simpanan tidak ditemukan di tabel anggota.`;
        }
      }

      if (reason) {
        findings.push({
          id,
          sourceTable: 'cash_flow',
          anomalyType: 'orphan_delete',
          recommendedActionLabel: 'Hapus Permanen',
          referenceCode,
          transactionDate,
          moduleCategory: 'Arus Kas Simpanan',
          description: description || `(${cf.category})`,
          amount,
          direction,
          missingTarget,
          reason,
          rawRecord: cf as unknown as Record<string, unknown>,
        });
      }
      continue;
    }

    if (
      catKey === 'PENJUALAN_TUNAI' ||
      catKey === 'PENJUALAN_POS' ||
      catKey === 'PELUNASAN_BON_TOKO'
    ) {
      let missingTarget = '';
      let reason = '';

      if (catKey === 'PELUNASAN_BON_TOKO') {
        const hasValidBonRef =
          hasValidGenericRefId ||
          hasRefInSets(refId, [
            validFlexibleCreditIds,
            validFlexibleInstallmentRefs,
            validCreditPaymentIds,
            validSaleIds,
            validCreditReceipts,
          ]);
        if (refId && !hasValidBonRef) {
          missingTarget = 'flexible_credits / store_credit_payments';
          reason = `reference_id "${refId}" pada pelunasan bon toko tidak ditemukan di tabel flexible_credits, store_credit_payments, maupun sales.`;
        }
      } else {
        const hasValidSaleRef =
          hasValidGenericRefId ||
          (Boolean(refId) && (validSaleIds.has(refId) || validSaleNumbers.has(refId.toUpperCase())));
        if (refId && !hasValidSaleRef) {
          missingTarget = 'sales';
          reason = `reference_id "${refId}" pada penjualan POS tidak ditemukan di tabel sales.`;
        }
      }

      if (reason) {
        findings.push({
          id,
          sourceTable: 'cash_flow',
          anomalyType: 'orphan_delete',
          recommendedActionLabel: 'Hapus Permanen',
          referenceCode,
          transactionDate,
          moduleCategory: 'Arus Kas Retail/Bon',
          description: description || `(${cf.category})`,
          amount,
          direction,
          missingTarget,
          reason,
          rawRecord: cf as unknown as Record<string, unknown>,
        });
      }
    }
  }

  // 2. Scan loans without valid anggota or refinanced_loan_id
  for (const loan of dataset.loans) {
    if (!loan.id) continue;
    const memberId = loan.member_id ? String(loan.member_id) : '';
    const refinancedLoanId = loan.refinanced_loan_id ? String(loan.refinanced_loan_id) : '';
    const missingMember = !memberId || !validMemberIds.has(memberId);
    const missingRefinanced = refinancedLoanId !== '' && !validLoanIds.has(refinancedLoanId);

    if (missingMember || missingRefinanced) {
      const loanCode = loan.loan_number || `LOAN-${loan.id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id: loan.id,
        sourceTable: 'loans',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: loanCode,
        transactionDate: String(loan.created_at || loan.transaction_date || ''),
        moduleCategory: 'Kontrak Pinjaman',
        description: String(
          loan.item_description || loan.notes || `Kontrak pinjaman ${loanCode}`
        ),
        amount: toIntRupiah(loan.amount ?? loan.principal_amount, 0),
        direction: 'neutral',
        missingTarget: missingMember ? 'anggota' : 'loans (refinanced_loan_id)',
        reason: missingMember
          ? `member_id "${memberId || '-'}" pada kontrak pinjaman tidak terdaftar di tabel anggota.`
          : `refinanced_loan_id "${refinancedLoanId}" pada kontrak pinjaman tidak ditemukan di tabel loans.`,
        rawRecord: loan as unknown as Record<string, unknown>,
      });
    }
  }

  // 2b. Scan flexible_credits without valid anggota
  for (const fc of dataset.flexibleCredits ?? []) {
    if (!fc.id) continue;
    const memberId = fc.member_id ? String(fc.member_id).trim() : '';
    if (!memberId || !validMemberIds.has(memberId)) {
      findings.push({
        id: fc.id,
        sourceTable: 'flexible_credits',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `FC-${fc.id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(fc.last_addition_date || fc.opened_date || ''),
        moduleCategory: 'Piutang Bergulir',
        description: `Piutang bergulir ${fc.credit_type} yatim (member_id: ${memberId || '-'})`,
        amount: toIntRupiah(fc.remaining_balance ?? fc.total_principal_accumulated, 0),
        direction: 'neutral',
        missingTarget: 'anggota',
        reason: `member_id "${memberId || '-'}" pada piutang bergulir tidak terdaftar di tabel anggota.`,
        rawRecord: fc as unknown as Record<string, unknown>,
      });
    }
  }

  // 3. Scan member_deposits without valid anggota
  for (const md of dataset.memberDeposits) {
    if (!md.id) continue;
    if (!md.member_id || !validMemberIds.has(md.member_id)) {
      findings.push({
        id: md.id,
        sourceTable: 'member_deposits',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `DEP-${md.id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(md.created_at || ''),
        moduleCategory: 'Rekening Simpanan',
        description: `Rekening simpanan yatim (member_id: ${md.member_id || '-'})`,
        amount: toIntRupiah(md.balance, 0),
        direction: 'neutral',
        missingTarget: 'anggota',
        reason: `member_id "${md.member_id || '-'}" pada rekening simpanan tidak terdaftar di tabel anggota.`,
        rawRecord: md as unknown as Record<string, unknown>,
      });
    }
  }

  // 4. Scan deposit_transactions without valid member_deposits
  for (const dt of dataset.depositTransactions) {
    if (!dt.id) continue;
    if (!dt.member_deposit_id || !validMemberDepositIds.has(dt.member_deposit_id)) {
      const refCode = dt.reference_no || `DTX-${dt.id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id: dt.id,
        sourceTable: 'deposit_transactions',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: refCode,
        transactionDate: String(dt.created_at || ''),
        moduleCategory: 'Transaksi Simpanan',
        description: String(dt.description || dt.notes || `Transaksi simpanan yatim (${refCode})`),
        amount: toIntRupiah(dt.amount, 0),
        direction: 'neutral',
        missingTarget: 'member_deposits',
        reason: `member_deposit_id "${dt.member_deposit_id || '-'}" pada transaksi simpanan tidak ditemukan di tabel member_deposits.`,
        rawRecord: dt as unknown as Record<string, unknown>,
      });
    }
  }

  // 5. Scan loan_schedules without valid loans
  for (const sch of dataset.loanSchedules) {
    if (!sch.id) continue;
    if (!sch.loan_id || !validLoanIds.has(sch.loan_id)) {
      findings.push({
        id: sch.id,
        sourceTable: 'loan_schedules',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `SCH-${sch.id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(sch.due_date || ''),
        moduleCategory: 'Jadwal Angsuran',
        description: `Jadwal angsuran ke-${sch.period_number ?? '-'} (loan_id: ${sch.loan_id || '-'})`,
        amount: toIntRupiah(sch.target_amount, 0),
        direction: 'neutral',
        missingTarget: 'loans',
        reason: `loan_id "${sch.loan_id || '-'}" pada jadwal angsuran tidak ditemukan di tabel loans.`,
        rawRecord: sch as unknown as Record<string, unknown>,
      });
    }
  }

  // 6. Scan loan_repayments orphans + redundant legacy rows
  const loanIdsWithPerPeriodMigration = new Set<string>();
  const loanIdsWithPerPeriodTopup = new Set<string>();
  for (const rep of dataset.loanRepayments) {
    if (!rep.loan_id) continue;
    if (isPerPeriodMigrationRepayment(rep)) loanIdsWithPerPeriodMigration.add(rep.loan_id);
    if (isPerPeriodTopupRepayment(rep)) loanIdsWithPerPeriodTopup.add(rep.loan_id);
  }

  for (const rep of dataset.loanRepayments) {
    if (!rep.id) continue;
    const missingLoan = !rep.loan_id || !validLoanIds.has(rep.loan_id);
    const missingSchedule = Boolean(rep.schedule_id) && !validScheduleIds.has(rep.schedule_id!);

    if (missingLoan || missingSchedule) {
      findings.push({
        id: rep.id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `REP-${rep.id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: `Pembayaran angsuran yatim (loan_id: ${rep.loan_id || '-'})`,
        amount: toIntRupiah(rep.amount_paid, 0),
        direction: 'neutral',
        missingTarget: missingLoan ? 'loans' : 'loan_schedules',
        reason: missingLoan
          ? `loan_id "${rep.loan_id || '-'}" pada pembayaran angsuran tidak ditemukan di tabel loans.`
          : `schedule_id "${rep.schedule_id}" pada pembayaran angsuran tidak ditemukan di tabel loan_schedules.`,
        rawRecord: rep as unknown as Record<string, unknown>,
      });
      continue;
    }

    if (loanIdsWithPerPeriodMigration.has(rep.loan_id) && isLegacyLumpSumSaldoAwalRepayment(rep)) {
      const receiptCode = rep.receipt_number?.trim() || `REP-${rep.id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id: rep.id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: receiptCode,
        transactionDate: String(rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: String(rep.notes || `Duplikasi saldo awal gelondongan (${receiptCode})`),
        amount: toIntRupiah(rep.amount_paid, 0),
        direction: 'neutral',
        missingTarget: 'duplikasi SALDO_AWAL',
        reason:
          'Rekaman gelondongan SALDO_AWAL lama ini sudah dipecah menjadi kwitansi per periode (SALDO_AWAL_MIGRASI / KW-MIGRASI) sehingga menyebabkan perhitungan ganda (double counting).',
        rawRecord: rep as unknown as Record<string, unknown>,
      });
      continue;
    }

    if (loanIdsWithPerPeriodTopup.has(rep.loan_id) && isLegacyLumpSumTopupRepayment(rep)) {
      const receiptCode = rep.receipt_number?.trim() || `REP-${rep.id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id: rep.id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: receiptCode,
        transactionDate: String(rep.transaction_date || rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: String(rep.notes || `Duplikasi pelunasan top-up gelondongan (${receiptCode})`),
        amount: toIntRupiah(rep.amount_paid, 0),
        direction: 'neutral',
        missingTarget: 'duplikasi TOPUP_COMPENSATION',
        reason:
          'Rekaman gelondongan pelunasan top-up lama (schedule_id kosong) ini sudah digantikan oleh kwitansi per termin (Kompensasi Top-Up) sehingga perlu dibersihkan agar tidak terjadi perhitungan ganda.',
        rawRecord: rep as unknown as Record<string, unknown>,
      });
    }
  }

  // 7. Scan paid loan_schedules missing loan_repayments and/or cash_flow entries
  const loanById = new Map<string, LoanScanRow>();
  const loanByNumber = new Map<string, LoanScanRow>();
  for (const loan of dataset.loans) {
    if (loan.id) loanById.set(loan.id, loan);
    if (loan.loan_number) loanByNumber.set(loan.loan_number.trim().toUpperCase(), loan);
  }

  const memberById = new Map<string, MemberScanRow>();
  for (const m of dataset.members) {
    if (m.id) memberById.set(m.id, m);
  }

  const repaymentsByScheduleId = new Map<string, LoanRepaymentScanRow[]>();
  const repaymentsByLoanId = new Map<string, LoanRepaymentScanRow[]>();
  for (const rep of dataset.loanRepayments) {
    if (rep.schedule_id) {
      const list = repaymentsByScheduleId.get(rep.schedule_id) ?? [];
      list.push(rep);
      repaymentsByScheduleId.set(rep.schedule_id, list);
    }
    if (rep.loan_id) {
      const list = repaymentsByLoanId.get(rep.loan_id) ?? [];
      list.push(rep);
      repaymentsByLoanId.set(rep.loan_id, list);
    }
  }

  const schedulesByLoanId = new Map<string, LoanScheduleScanRow[]>();
  for (const sch of dataset.loanSchedules) {
    if (!sch.loan_id) continue;
    const list = schedulesByLoanId.get(sch.loan_id) ?? [];
    list.push(sch);
    schedulesByLoanId.set(sch.loan_id, list);
  }

  const refinancingLoanByOldLoanId = new Map<string, LoanScanRow>();
  for (const loan of dataset.loans) {
    if (loan.refinanced_loan_id && !refinancingLoanByOldLoanId.has(loan.refinanced_loan_id)) {
      refinancingLoanByOldLoanId.set(loan.refinanced_loan_id, loan);
    }
  }
  for (const oldLoan of dataset.loans) {
    if (!oldLoan.id || refinancingLoanByOldLoanId.has(oldLoan.id)) continue;
    const oldNotes = String(oldLoan.notes || '');
    if (!oldNotes.toUpperCase().includes('[LUNAS KOMPENSASI]')) continue;
    for (const code of extractContractCodes(oldNotes)) {
      const matchedNew = loanByNumber.get(code);
      if (matchedNew && matchedNew.id !== oldLoan.id) {
        refinancingLoanByOldLoanId.set(oldLoan.id, matchedNew);
        break;
      }
    }
  }

  const loanOutCashFlowByLoanId = new Map<string, CashFlowScanRow[]>();
  const addLoanOutCf = (lid: string, cf: CashFlowScanRow) => {
    const list = loanOutCashFlowByLoanId.get(lid) ?? [];
    if (!list.some((existing) => existing.id === cf.id)) {
      list.push(cf);
      loanOutCashFlowByLoanId.set(lid, list);
    }
  };

  for (const cf of dataset.cashFlows) {
    if (String(cf.direction || '').trim().toLowerCase() !== 'out') continue;
    const catKey = normalizeCategoryKey(cf.category);
    if (
      !catKey.includes('PINJAMAN') &&
      !catKey.includes('PEMBIAYAAN') &&
      catKey !== 'LOAN_DISBURSEMENT'
    ) {
      continue;
    }
    const refId = cf.reference_id ? String(cf.reference_id).trim() : '';
    if (refId && loanById.has(refId)) addLoanOutCf(refId, cf);
    for (const code of extractContractCodes(String(cf.description || ''))) {
      const matchedLoan = loanByNumber.get(code);
      if (matchedLoan) addLoanOutCf(matchedLoan.id, cf);
    }
  }

  const cfRefIds = new Set<string>();
  const cfLoanPeriodKeys = new Set<string>();
  const cfReceiptCodes = new Set<string>();
  const unperiodizedLoanCfPool = new Map<string, number>();

  for (const cf of dataset.cashFlows) {
    if (!isLoanInstallmentCashFlowRow(cf)) continue;
    const refId = cf.reference_id ? String(cf.reference_id).trim() : '';
    if (refId) cfRefIds.add(refId);

    const desc = String(cf.description || '');
    for (const rCode of extractReceiptCodes(desc)) {
      cfReceiptCodes.add(rCode);
    }

    const periodInDesc = extractPeriodNumberFromText(desc);
    if (periodInDesc !== null) {
      for (const rawContractCode of extractContractCodes(desc)) {
        const cleanContract = rawContractCode.split('/')[0];
        if (cleanContract) {
          cfLoanPeriodKeys.add(`${cleanContract}::${periodInDesc}`);
        }
      }
    } else if (refId && loanById.has(refId)) {
      unperiodizedLoanCfPool.set(
        refId,
        (unperiodizedLoanCfPool.get(refId) ?? 0) + toIntRupiah(cf.amount, 0)
      );
    }
  }

  const topupScheduleMetaByScheduleId = new Map<
    string,
    { newLoanNumber: string; topupDate: string; hasNettedOutflow: boolean }
  >();

  for (const oldLoan of dataset.loans) {
    if (!oldLoan.id) continue;
    const loanReps = repaymentsByLoanId.get(oldLoan.id) ?? [];
    const legacyLumpReps = loanReps.filter((r) => isLegacyLumpSumTopupRepayment(r));
    let refinancingLoan = refinancingLoanByOldLoanId.get(oldLoan.id) ?? null;

    if (!refinancingLoan && legacyLumpReps.length > 0) {
      for (const lr of legacyLumpReps) {
        for (const code of extractContractCodes(String(lr.notes || ''))) {
          const matchedNew = loanByNumber.get(code);
          if (matchedNew && matchedNew.id !== oldLoan.id) {
            refinancingLoan = matchedNew;
            break;
          }
        }
        if (refinancingLoan) break;
      }
    }

    if (!refinancingLoan && legacyLumpReps.length === 0) continue;

    const firstLumpRep = legacyLumpReps[0];
    const newLoanNumber = String(
      refinancingLoan?.loan_number ||
        extractContractCodes(String(firstLumpRep?.notes || ''))[0] ||
        extractContractCodes(String(oldLoan.notes || ''))[0] ||
        ''
    ).trim();
    const topupDate =
      normalizeDateYmd(refinancingLoan?.transaction_date) ||
      normalizeDateYmd(refinancingLoan?.disbursed_at) ||
      normalizeDateYmd(refinancingLoan?.created_at) ||
      normalizeDateYmd(firstLumpRep?.transaction_date) ||
      normalizeDateYmd(firstLumpRep?.payment_date) ||
      normalizeDateYmd(oldLoan.disbursed_at) ||
      normalizeDateYmd(oldLoan.created_at) ||
      '2026-01-01';

    const grossBase = refinancingLoan
      ? toIntRupiah(refinancingLoan.cost_price, 0) > 0
        ? toIntRupiah(refinancingLoan.cost_price, 0)
        : toIntRupiah(
            toIntRupiah(refinancingLoan.principal_amount, 0) > 0
              ? refinancingLoan.principal_amount
              : refinancingLoan.amount,
            0
          )
      : 0;
    const outCfs = refinancingLoan ? loanOutCashFlowByLoanId.get(refinancingLoan.id) ?? [] : [];
    const totalOutRecorded = outCfs.reduce((sum, cf) => sum + toIntRupiah(cf.amount, 0), 0);
    const lumpSumAmount = legacyLumpReps.reduce((sum, r) => sum + toIntRupiah(r.amount_paid, 0), 0);
    const notesCompAmount = extractCompensationAmountFromNotes(oldLoan.notes);
    const expectedSettlement =
      toIntRupiah(refinancingLoan?.topup_settlement_amount, 0) > 0
        ? toIntRupiah(refinancingLoan?.topup_settlement_amount, 0)
        : lumpSumAmount > 0
        ? lumpSumAmount
        : notesCompAmount;

    const hasNettedOutflow = Boolean(
      refinancingLoan &&
        grossBase > 0 &&
        ((totalOutRecorded > 0 &&
          totalOutRecorded < grossBase - 5 &&
          (expectedSettlement <= 0 ||
            grossBase - totalOutRecorded >= Math.min(expectedSettlement, grossBase) - 5 ||
            outCfs.some((cf) => String(cf.description || '').toLowerCase().includes('potong top-up')))) ||
          (totalOutRecorded === 0 && expectedSettlement >= grossBase - 5))
    );

    const topupPoolAmount =
      expectedSettlement > 0
        ? expectedSettlement
        : hasNettedOutflow
        ? Math.max(0, grossBase - totalOutRecorded)
        : 0;

    const oldSchedules = [...(schedulesByLoanId.get(oldLoan.id) ?? [])].sort(
      (a, b) => Number(b.period_number || 0) - Number(a.period_number || 0)
    );
    const oldLoanNumber = String(
      oldLoan.loan_number || `LOAN-${oldLoan.id.slice(0, 8).toUpperCase()}`
    ).trim();
    const oldLoanNumberUpper = oldLoanNumber.toUpperCase();

    const topupCandidateSchedules = oldSchedules.filter((sch) => {
      const paidAmt = toIntRupiah(sch.paid_amount, 0);
      const statusLower = String(sch.status || '').trim().toLowerCase();
      if (!(paidAmt > 0 || statusLower === 'paid')) return false;

      const periodNumber = Number(sch.period_number || 0);
      const directReps = repaymentsByScheduleId.get(sch.id) ?? [];
      const fallbackReps = loanReps.filter((r) => {
        const nPeriod = extractPeriodNumberFromText(r.notes);
        const recUpper = String(r.receipt_number || '').trim().toUpperCase();
        return (
          (periodNumber > 0 && nPeriod === periodNumber) ||
          (periodNumber > 0 && recUpper.endsWith(`/B${periodNumber}`))
        );
      });
      const matchedReps = directReps.length > 0 ? directReps : fallbackReps;

      const hasDirectCashFlow =
        cfRefIds.has(sch.id) ||
        matchedReps.some(
          (r) =>
            cfRefIds.has(r.id) ||
            (r.receipt_number && cfReceiptCodes.has(r.receipt_number.trim().toUpperCase()))
        ) ||
        (periodNumber > 0 && cfLoanPeriodKeys.has(`${oldLoanNumberUpper}::${periodNumber}`));
      if (hasDirectCashFlow) return false;

      const hasNonTopupNonMigrationReceipt = matchedReps.some(
        (r) =>
          !isTopupCompensationPaymentMethod(r.payment_method) &&
          !isPerPeriodMigrationRepayment(r)
      );
      return !hasNonTopupNonMigrationReceipt;
    });

    if (topupPoolAmount > 0) {
      let remainingPool = topupPoolAmount;
      for (const sch of topupCandidateSchedules) {
        const schAmt =
          toIntRupiah(sch.paid_amount, 0) > 0
            ? toIntRupiah(sch.paid_amount, 0)
            : toIntRupiah(sch.target_amount, 0);
        if (schAmt <= 0) continue;
        if (remainingPool + 5 >= schAmt) {
          topupScheduleMetaByScheduleId.set(sch.id, {
            newLoanNumber,
            topupDate,
            hasNettedOutflow,
          });
          remainingPool = Math.max(0, remainingPool - schAmt);
        }
      }
    } else if (String(oldLoan.notes || '').toUpperCase().includes('[LUNAS KOMPENSASI]')) {
      for (const sch of topupCandidateSchedules) {
        topupScheduleMetaByScheduleId.set(sch.id, {
          newLoanNumber,
          topupDate,
          hasNettedOutflow,
        });
      }
    }
  }

  for (const sch of dataset.loanSchedules) {
    if (!sch.id || !sch.loan_id) continue;
    const loan = loanById.get(sch.loan_id);
    if (!loan) continue;

    const paidAmt = toIntRupiah(sch.paid_amount, 0);
    const statusLower = String(sch.status || '').trim().toLowerCase();
    if (!(paidAmt > 0 || statusLower === 'paid')) continue;

    const amount = paidAmt > 0 ? paidAmt : toIntRupiah(sch.target_amount, 0);
    if (amount <= 0) continue;

    const member = loan.member_id ? memberById.get(loan.member_id) ?? null : null;
    const loanNumber = String(
      loan.loan_number || `LOAN-${loan.id.slice(0, 8).toUpperCase()}`
    ).trim();
    const loanNumberUpper = loanNumber.toUpperCase();
    const periodNumber = Number(sch.period_number || 0);

    const directReps = repaymentsByScheduleId.get(sch.id) ?? [];
    const fallbackReps = (repaymentsByLoanId.get(loan.id) ?? []).filter((r) => {
      const nPeriod = extractPeriodNumberFromText(r.notes);
      const recUpper = String(r.receipt_number || '').trim().toUpperCase();
      return (
        (periodNumber > 0 && nPeriod === periodNumber) ||
        (periodNumber > 0 && recUpper.endsWith(`/B${periodNumber}`))
      );
    });
    const matchedReps = directReps.length > 0 ? directReps : fallbackReps;
    const engine1History = loanPaymentHistoryByLoanId.get(loan.id) ?? [];
    const matchedEngine1Entries =
      periodNumber > 0
        ? engine1History.filter(
            (entry) => periodNumber >= entry.from_term && periodNumber <= entry.to_term
          )
        : [];
    const hasEngine1HistoryMatch = matchedEngine1Entries.length > 0;
    const hasReceipt = matchedReps.length > 0 || hasEngine1HistoryMatch;

    let hasCashFlow = false;
    if (cfRefIds.has(sch.id)) {
      hasCashFlow = true;
    } else if (
      matchedReps.some(
        (r) =>
          cfRefIds.has(r.id) ||
          (r.receipt_number && cfReceiptCodes.has(r.receipt_number.trim().toUpperCase()))
      )
    ) {
      hasCashFlow = true;
    } else if (
      matchedEngine1Entries.some((entry) => {
        const ref = String(entry.ref || '').trim();
        if (!ref) return false;
        return cfRefIds.has(ref) || cfReceiptCodes.has(ref.toUpperCase());
      }) ||
      (matchedEngine1Entries.some((entry) => entry.kind === 'KOMPENSASI_TOPUP') &&
        cfRefIds.has(loan.id)) ||
      (matchedEngine1Entries.some((entry) => entry.kind === 'KOMPENSASI_KLIRING') &&
        (validSettlementMemberIds.has(loan.member_id) ||
          ['RESIGNED', 'RESIGNED_DEBT'].includes(
            String(member?.membership_status || '').trim().toUpperCase()
          )))
    ) {
      hasCashFlow = true;
    } else if (periodNumber > 0 && cfLoanPeriodKeys.has(`${loanNumberUpper}::${periodNumber}`)) {
      hasCashFlow = true;
    } else if (hasReceipt) {
      const poolAmt = unperiodizedLoanCfPool.get(loan.id) ?? 0;
      if (poolAmt >= amount - 5) {
        unperiodizedLoanCfPool.set(loan.id, Math.max(0, poolAmt - amount));
        hasCashFlow = true;
      }
    }

    const topupMeta = topupScheduleMetaByScheduleId.get(sch.id);
    if (!hasCashFlow && topupMeta?.hasNettedOutflow) {
      hasCashFlow = true;
    }

    if (!hasReceipt || !hasCashFlow) {
      const isTopupRollover = Boolean(topupMeta);
      const previewReceiptNumber = isTopupRollover
        ? `KW-TOPUP/${loanNumber}/B${periodNumber}`
        : `KW-MIGRASI/${loanNumber}/B${periodNumber}`;
      const previewCashFlowDate = isTopupRollover
        ? topupMeta!.topupDate
        : normalizeDateYmd(sch.due_date) ||
          normalizeDateYmd(loan.disbursed_at) ||
          normalizeDateYmd(loan.created_at) ||
          '2026-01-01';

      let missingTarget = '';
      let reason = '';
      let recommendedActionLabel = 'Sinkronkan Kwitansi & Kas';

      if (!hasReceipt && !hasCashFlow) {
        missingTarget = 'loan_repayments & cash_flow';
        reason = isTopupRollover
          ? `Termin lunas hasil Kompensasi Top-Up (${topupMeta!.newLoanNumber || loanNumber}) belum memiliki kwitansi per termin di loan_repayments dan belum tercatat di Arus Kas.`
          : 'Jadwal angsuran sudah lunas namun belum memiliki No. Kwitansi (loan_repayments) dan belum tercatat di Arus Kas (/admin/laporan-keuangan).';
      } else if (!hasReceipt) {
        missingTarget = 'loan_repayments';
        if (isTopupRollover) {
          recommendedActionLabel = 'Tautkan Kwitansi Top-Up';
          reason = `Termin lunas hasil Kompensasi Top-Up (${topupMeta!.newLoanNumber || loanNumber}) belum memiliki kwitansi per termin di loan_repayments. Arus kas sudah diperhitungkan secara bersih pada pencairan ${topupMeta!.newLoanNumber || 'pinjaman baru'} sehingga sinkronisasi hanya menautkan kwitansi tanpa duplikasi kas.`;
        } else {
          reason =
            'Jadwal angsuran sudah lunas namun belum memiliki rekaman kwitansi di tabel loan_repayments.';
        }
      } else {
        missingTarget = 'cash_flow';
        reason =
          'Jadwal angsuran sudah lunas namun belum tercatat sebagai mutasi kas masuk di tabel cash_flow (/admin/laporan-keuangan).';
      }

      const memberSeg = [member?.nrp, member?.nama].filter(Boolean).join(' - ');
      findings.push({
        id: sch.id,
        sourceTable: 'loan_schedules',
        anomalyType: 'missing_receipt_and_cashflow',
        recommendedActionLabel,
        referenceCode: `${loanNumber} • Bln Ke-${periodNumber}`,
        transactionDate: isTopupRollover
          ? topupMeta!.topupDate
          : String(sch.due_date || loan.disbursed_at || loan.created_at || ''),
        moduleCategory: 'Angsuran Tanpa Kwitansi/Kas',
        description: `Angsuran Ke-${periodNumber} (${loanNumber})${
          memberSeg ? ` — ${memberSeg}` : ''
        }`,
        amount,
        direction: 'neutral',
        missingTarget,
        reason,
        rawRecord: {
          schedule: sch,
          loan,
          member,
          hasReceipt,
          hasCashFlow,
          previewReceiptNumber,
          previewCashFlowDate,
          ...(isTopupRollover
            ? {
                isTopupRollover: true,
                topupNewLoanNumber: topupMeta!.newLoanNumber,
                previewPaymentMethod: 'Kompensasi Top-Up',
              }
            : {}),
        },
      });
    }
  }

  return findings.sort((a, b) =>
    String(b.transactionDate || '').localeCompare(String(a.transactionDate || ''))
  );
}

function buildOrphanScanSummary(items: OrphanRecordItem[]): OrphanScanSummary {
  let cashInImpact = 0;
  let cashOutImpact = 0;
  let cashFlowOrphanCount = 0;
  let missingSyncCount = 0;
  let missingSyncAmount = 0;

  for (const item of items) {
    const anomalyType: OrphanAnomalyType = item.anomalyType ?? 'orphan_delete';
    if (anomalyType === 'missing_receipt_and_cashflow') {
      missingSyncCount += 1;
      missingSyncAmount += toIntRupiah(item.amount, 0);
      continue;
    }

    if (item.sourceTable === 'cash_flow') {
      cashFlowOrphanCount += 1;
      const amt = toIntRupiah(item.amount, 0);
      if (item.direction === 'in') {
        cashInImpact += amt;
      } else if (item.direction === 'out') {
        cashOutImpact += amt;
      }
    }
  }

  return {
    totalCount: items.length,
    cashInImpact,
    cashOutImpact,
    cashFlowOrphanCount,
    orphanDeleteCount: items.length - missingSyncCount,
    missingSyncCount,
    missingSyncAmount,
  };
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env } = context;

  // Query primary D1 tables in parallel without a 1000-row cap.
  // `loan_installments` is an unused legacy schema in D1, and
  // `lebaran_disbursement_cycles` (added via D1 migration 0006) is not scanned here;
  // both intentionally default to empty arrays [].
  const [
    cashFlowsRes,
    loansRes,
    loanSchedulesRes,
    loanRepaymentsRes,
    membersRes,
    memberDepositsRes,
    depositTransactionsRes,
    salesRes,
    storeCreditPaymentsRes,
    flexibleCreditsRes,
    memberSettlementsRes,
    failedDebitsRes,
    failedDebitTransactionsRes,
  ] = await Promise.all([
    env.DB.prepare(
      'SELECT id, direction, amount, category, reference_id, description, transaction_date, created_at FROM cash_flow'
    ).all<CashFlowScanRow>(),
    env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_code, refinanced_loan_id, topup_settlement_amount,
              principal_amount, amount, cost_price, item_description, notes, status,
              transaction_date, disbursed_at, created_at,
              first_due_period, monthly_installment, last_installment_amount,
              paid_terms_count, paid_principal, remaining_principal, next_unpaid_period,
              closed_at, closed_reason,
              payment_history_json, monthly_summary_json, yearly_summary_json
       FROM loans`
    ).all<LoanScanRow>(),
    env.DB.prepare(
      'SELECT id, loan_id, period_number, due_date, target_amount, paid_amount, status FROM loan_schedules'
    ).all<LoanScheduleScanRow>(),
    env.DB.prepare(
      `SELECT id, loan_id, schedule_id, amount_paid, transaction_date, payment_date,
              receipt_number, notes, payment_method, created_at
       FROM loan_repayments`
    ).all<LoanRepaymentScanRow>(),
    env.DB.prepare('SELECT id, nrp, nama, status, membership_status FROM anggota').all<MemberScanRow>(),
    env.DB.prepare(
      'SELECT id, member_id, deposit_type_id, balance, created_at FROM member_deposits'
    ).all<MemberDepositScanRow>(),
    env.DB.prepare(
      `SELECT id, member_deposit_id, reference_no, amount, transaction_type,
              notes, description, created_at
       FROM deposit_transactions`
    ).all<DepositTxScanRow>(),
    env.DB.prepare('SELECT id, sale_number, total_amount FROM sales').all<SaleScanRow>(),
    env.DB.prepare(
      'SELECT id, sale_id, receipt_number, amount FROM store_credit_payments'
    ).all<StoreCreditPaymentScanRow>(),
    env.DB.prepare(
      `SELECT id, member_id, credit_type, opened_date, last_addition_date, due_date,
              total_principal_accumulated, total_paid, remaining_balance, status,
              additions_json, installments_json
       FROM flexible_credits`
    ).all<FlexibleCreditScanRow>(),
    env.DB.prepare(
      'SELECT id, member_id, residual_credit_id FROM member_settlements'
    ).all<MemberSettlementScanRow>(),
    env.DB.prepare('SELECT id FROM failed_debits').all<FailedDebitScanRow>(),
    env.DB.prepare('SELECT id, receipt_number FROM failed_debit_transactions').all<FailedDebitTxScanRow>(),
  ]);

  const dataset: OrphanScanDataset = {
    cashFlows: cashFlowsRes.results ?? [],
    loans: loansRes.results ?? [],
    loanSchedules: loanSchedulesRes.results ?? [],
    loanRepayments: loanRepaymentsRes.results ?? [],
    loanInstallments: [],
    members: membersRes.results ?? [],
    memberDeposits: memberDepositsRes.results ?? [],
    depositTransactions: depositTransactionsRes.results ?? [],
    lebaranCycles: [],
    sales: salesRes.results ?? [],
    storeCreditPayments: storeCreditPaymentsRes.results ?? [],
    flexibleCredits: flexibleCreditsRes.results ?? [],
    memberSettlements: memberSettlementsRes.results ?? [],
    failedDebits: failedDebitsRes.results ?? [],
    failedDebitTransactions: failedDebitTransactionsRes.results ?? [],
  };

  const items = analyzeOrphanRecords(dataset);
  const summary = buildOrphanScanSummary(items);

  return jsonResponse({
    dataset,
    items,
    summary,
    scannedAt: new Date().toISOString(),
    legacyTablesSkipped: ['loan_installments', 'lebaran_disbursement_cycles'],
  });
};
