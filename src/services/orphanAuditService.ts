import { apiFetch } from '../lib/apiClient';
import { stripResignedNrpPrefix } from '../utils/clearanceCashFlowFormat';

export const ORPHAN_AUDIT_UPDATED_EVENT = 'simkop:orphan-audit-updated';

export function notifyOrphanAuditUpdated(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(ORPHAN_AUDIT_UPDATED_EVENT));
    }
  } catch {
    // Non-blocking in SSR/non-browser environments
  }
}

export type OrphanSourceTable =
  | 'cash_flow'
  | 'loans'
  | 'member_deposits'
  | 'loan_schedules'
  | 'loan_repayments'
  | 'deposit_transactions';

export type OrphanAnomalyType = 'orphan_delete' | 'missing_receipt_and_cashflow';

export type OrphanModuleCategory =
  | 'Arus Kas Pinjaman'
  | 'Arus Kas Simpanan'
  | 'Arus Kas Retail/Bon'
  | 'Kontrak Pinjaman'
  | 'Rekening Simpanan'
  | 'Jadwal Angsuran'
  | 'Pembayaran Angsuran'
  | 'Transaksi Simpanan'
  | 'Angsuran Tanpa Kwitansi/Kas';

export interface OrphanRecordItem {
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
  rawRecord: Record<string, any>;
}

export interface OrphanScanSummary {
  totalCount: number;
  cashInImpact: number;
  cashOutImpact: number;
  cashFlowOrphanCount: number;
  orphanDeleteCount: number;
  missingSyncCount: number;
  missingSyncAmount: number;
}

export interface SyncUnreceiptedInstallmentsResult {
  syncedCount: number;
  createdReceiptsCount: number;
  createdCashFlowsCount: number;
  skippedCount: number;
  errors: string[];
}

export interface OrphanScanResult {
  items: OrphanRecordItem[];
  scannedAt: string;
  summary: OrphanScanSummary;
}

export interface OrphanScanDataset {
  cashFlows: any[];
  loans: any[];
  loanSchedules: any[];
  loanRepayments: any[];
  loanInstallments?: any[];
  members: any[];
  memberDeposits: any[];
  depositTransactions: any[];
  lebaranCycles: any[];
  sales: any[];
  storeCreditPayments: any[];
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
  'TALANGAN_GAGAL_DEBET',
  'PELUNASAN_GAGAL_DEBET',
]);

const ALLOWED_DELETE_TABLES = new Set<OrphanSourceTable>([
  'cash_flow',
  'loans',
  'member_deposits',
  'loan_schedules',
  'loan_repayments',
  'deposit_transactions',
]);

function normalizeCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
}

function isEightDigitDateStamp(token: string): boolean {
  return /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(token);
}

function extractContractCodes(description: string): string[] {
  const matches =
    description.match(/\b((?:LOAN|PJ)-[A-Z0-9-]+|LN\d{4}-\d{4,}|SALDO-AWAL-[^\s—|,)\]"']+)/gi) || [];
  return Array.from(new Set(matches.map((m) => m.toUpperCase())));
}

function extractReceiptCodes(description: string): string[] {
  const matches =
    description.match(/\b(KW-[A-Z0-9/_-]+|(?:KW|KS|KB)\d{4}-\d{4,})\b/gi) || [];
  return Array.from(new Set(matches.map((m) => m.toUpperCase())));
}

function extractCandidateNrps(description: string): string[] {
  if (!description) return [];
  const cleaned = description.replace(
    /\b((?:LOAN|PJ)-[A-Z0-9-]+|SALDO-AWAL-[^\s—|,)\]"']+|KW-[A-Z0-9/_-]+|CF-[A-Z0-9-]+|(?:LN|KW|KS|POS|PB|KB|RB)\d{4}-\d{4,})\b/gi,
    ' '
  );

  const candidates: string[] = [];

  const explicitNrpRegex = /NRP[:\s.-]*([A-Z0-9-]{4,20})/gi;
  let match: RegExpExecArray | null;
  while ((match = explicitNrpRegex.exec(cleaned)) !== null) {
    if (match[1]) candidates.push(match[1].trim().toUpperCase());
  }

  const parenRegex = /\(\s*(\d{5,18})\s*\)/g;
  while ((match = parenRegex.exec(cleaned)) !== null) {
    if (match[1] && !isEightDigitDateStamp(match[1])) {
      candidates.push(match[1].trim().toUpperCase());
    }
  }

  const standaloneDigitsRegex = /\b(\d{6,18})\b/g;
  while ((match = standaloneDigitsRegex.exec(cleaned)) !== null) {
    const token = match[1];
    if (token && !isEightDigitDateStamp(token)) {
      candidates.push(token.toUpperCase());
    }
  }

  return Array.from(new Set(candidates));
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

function isLoanInstallmentCashFlowRow(cf: any): boolean {
  if (!cf) return false;
  if (String(cf.direction || '').trim().toLowerCase() === 'out') return false;
  const catKey = normalizeCategoryKey(cf.category);
  if (
    catKey === 'ANGSURAN_PINJAMAN' ||
    catKey === 'ANGSURAN_PEMBIAYAAN' ||
    catKey === 'ANGSURAN_PEMBIAYAAN_BARANG' ||
    catKey === 'PEMBAYARAN_PINJAMAN' ||
    catKey === 'PELUNASAN_PINJAMAN'
  ) {
    return true;
  }
  return (
    catKey.includes('ANGSURAN') &&
    (catKey.includes('PINJAMAN') || catKey.includes('PEMBIAYAAN'))
  );
}

export function buildOrphanScanSummary(items: OrphanRecordItem[]): OrphanScanSummary {
  let cashInImpact = 0;
  let cashOutImpact = 0;
  let cashFlowOrphanCount = 0;
  let missingSyncCount = 0;
  let missingSyncAmount = 0;

  for (const item of items) {
    const anomalyType: OrphanAnomalyType = item.anomalyType ?? 'orphan_delete';
    if (anomalyType === 'missing_receipt_and_cashflow') {
      missingSyncCount += 1;
      missingSyncAmount += Number(item.amount || 0);
      continue;
    }

    if (item.sourceTable === 'cash_flow') {
      cashFlowOrphanCount += 1;
      const amt = Number(item.amount || 0);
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

export function isTopupCompensationPaymentMethod(method?: string | null): boolean {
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

export function isPerPeriodTopupRepayment(rep: any): boolean {
  if (!rep) return false;
  const hasScheduleId = Boolean(rep.schedule_id ?? rep.scheduleId);
  return hasScheduleId && isTopupCompensationPaymentMethod(rep.payment_method ?? rep.paymentMethod);
}

export function isLegacyLumpSumTopupRepayment(rep: any): boolean {
  if (!rep) return false;
  const hasScheduleId = Boolean(rep.schedule_id ?? rep.scheduleId);
  return !hasScheduleId && isTopupCompensationPaymentMethod(rep.payment_method ?? rep.paymentMethod);
}

/**
 * Memfilter keluar baris gelondongan TOPUP_COMPENSATION / Kompensasi Top-Up lama (schedule_id null)
 * apabila kontrak sudah memiliki rekaman kwitansi per termin dengan schedule_id.
 */
export function filterRedundantLegacyTopupRepayments<T>(
  repayments: T[]
): { cleaned: T[]; redundant: T[] } {
  const list = Array.isArray(repayments) ? repayments : [];
  if (!list.some((r) => isPerPeriodTopupRepayment(r))) {
    return { cleaned: list, redundant: [] };
  }
  const cleaned: T[] = [];
  const redundant: T[] = [];
  for (const rep of list) {
    if (isLegacyLumpSumTopupRepayment(rep)) {
      redundant.push(rep);
    } else {
      cleaned.push(rep);
    }
  }
  return { cleaned, redundant };
}

export function isPerPeriodMigrationRepayment(rep: any): boolean {
  if (!rep) return false;
  const methodUpper = String(rep.payment_method ?? rep.paymentMethod ?? '')
    .trim()
    .toUpperCase();
  const receiptUpper = String(rep.receipt_number ?? rep.receiptNumber ?? '')
    .trim()
    .toUpperCase();
  return methodUpper === 'SALDO_AWAL_MIGRASI' || receiptUpper.startsWith('KW-MIGRASI/');
}

export function isLegacyLumpSumSaldoAwalRepayment(rep: any): boolean {
  if (!rep || isPerPeriodMigrationRepayment(rep)) return false;
  const methodUpper = String(rep.payment_method ?? rep.paymentMethod ?? '')
    .trim()
    .toUpperCase();
  const notesLower = String(rep.notes ?? '').trim().toLowerCase();
  const hasScheduleId = Boolean(rep.schedule_id ?? rep.scheduleId);

  if (notesLower.includes('total terangsur saldo awal')) {
    return true;
  }
  return !hasScheduleId && (methodUpper === 'SALDO_AWAL' || methodUpper === 'MIGRASI_AWAL');
}

/**
 * Memfilter keluar baris gelondongan SALDO_AWAL / migrasi_awal lama apabila kontrak
 * sudah memiliki rekaman kwitansi per periode (`SALDO_AWAL_MIGRASI` / `KW-MIGRASI/...`).
 */
export function filterRedundantLegacySaldoAwalRepayments<T>(
  repayments: T[]
): { cleaned: T[]; redundant: T[] } {
  const list = Array.isArray(repayments) ? repayments : [];
  if (!list.some((r) => isPerPeriodMigrationRepayment(r))) {
    return { cleaned: list, redundant: [] };
  }
  const cleaned: T[] = [];
  const redundant: T[] = [];
  for (const rep of list) {
    if (isLegacyLumpSumSaldoAwalRepayment(rep)) {
      redundant.push(rep);
    } else {
      cleaned.push(rep);
    }
  }
  return { cleaned, redundant };
}

/**
 * Pure cross-table orphan analyzer so both runtime scanning and unit tests
 * share identical detection rules without duplicating logic.
 */
export function analyzeOrphanRecords(dataset: OrphanScanDataset): OrphanRecordItem[] {
  const validLoanIds = new Set<string>();
  const validLoanNumbers = new Set<string>();
  const memberIdsWithLoans = new Set<string>();

  for (const loan of dataset.loans || []) {
    if (loan?.id) validLoanIds.add(String(loan.id));
    if (loan?.loan_number) validLoanNumbers.add(String(loan.loan_number).trim().toUpperCase());
    if (loan?.member_id) memberIdsWithLoans.add(String(loan.member_id));
  }

  const validScheduleIds = new Set<string>();
  for (const sch of dataset.loanSchedules || []) {
    if (sch?.id) validScheduleIds.add(String(sch.id));
  }

  const validRepaymentIds = new Set<string>();
  for (const rep of dataset.loanRepayments || []) {
    if (rep?.id) validRepaymentIds.add(String(rep.id));
  }

  const validLoanInstallmentIds = new Set<string>();
  for (const inst of dataset.loanInstallments || []) {
    if (inst?.id) validLoanInstallmentIds.add(String(inst.id));
  }

  const validMemberIds = new Set<string>();
  const validMemberNrps = new Set<string>();
  const nrpToMemberId = new Map<string, string>();
  for (const member of dataset.members || []) {
    if (!member?.id) continue;
    const memberId = String(member.id);
    validMemberIds.add(memberId);

    const rawNrp = String(member.nrp || '').trim().toUpperCase();
    if (rawNrp) {
      validMemberNrps.add(rawNrp);
      nrpToMemberId.set(rawNrp, memberId);
      const stripped = stripResignedNrpPrefix(rawNrp).toUpperCase();
      if (stripped) {
        validMemberNrps.add(stripped);
        nrpToMemberId.set(stripped, memberId);
      }
    }
  }

  const validMemberDepositIds = new Set<string>();
  for (const md of dataset.memberDeposits || []) {
    if (md?.id) validMemberDepositIds.add(String(md.id));
  }

  const validDepositTxIds = new Set<string>();
  const validDepositReceipts = new Set<string>();
  for (const tx of dataset.depositTransactions || []) {
    if (tx?.id) validDepositTxIds.add(String(tx.id));
    if (tx?.reference_no) {
      validDepositReceipts.add(String(tx.reference_no).trim().toUpperCase());
    }
    const combinedText = `${String(tx?.notes || '')} ${String(tx?.description || '')}`;
    for (const code of extractReceiptCodes(combinedText)) {
      validDepositReceipts.add(code);
    }
  }

  const validLebaranCycleIds = new Set<string>();
  for (const cycle of dataset.lebaranCycles || []) {
    if (cycle?.id) validLebaranCycleIds.add(String(cycle.id));
  }

  const validSaleIds = new Set<string>();
  const validSaleNumbers = new Set<string>();
  for (const sale of dataset.sales || []) {
    if (sale?.id) validSaleIds.add(String(sale.id));
    if (sale?.sale_number) validSaleNumbers.add(String(sale.sale_number).trim().toUpperCase());
  }

  const validCreditPaymentIds = new Set<string>();
  const validCreditReceipts = new Set<string>();
  for (const cp of dataset.storeCreditPayments || []) {
    if (cp?.id) validCreditPaymentIds.add(String(cp.id));
    if (cp?.receipt_number) {
      validCreditReceipts.add(String(cp.receipt_number).trim().toUpperCase());
    }
  }

  const allValidReferenceIds = new Set<string>([
    ...validLoanIds,
    ...validScheduleIds,
    ...validRepaymentIds,
    ...validLoanInstallmentIds,
    ...validDepositTxIds,
    ...validMemberDepositIds,
    ...validMemberIds,
    ...validLebaranCycleIds,
    ...validSaleIds,
    ...validCreditPaymentIds,
  ]);

  const findings: OrphanRecordItem[] = [];

  // 1. Scan public.cash_flow
  for (const cf of dataset.cashFlows || []) {
    if (!cf?.id) continue;
    const id = String(cf.id);
    const referenceCode = `CF-${id.slice(0, 8).toUpperCase()}`;
    const transactionDate = String(cf.created_at || cf.transaction_date || '');
    const description = String(cf.description || '');
    const amount = Number(cf.amount || 0);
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

    const candidateNrps = extractCandidateNrps(description);
    const hasValidGenericRefId = Boolean(refId) && allValidReferenceIds.has(refId);

    // 1a. Mutasi Pinjaman & Pembiayaan
    if (catKey.includes('PINJAMAN') || catKey.includes('PEMBIAYAAN')) {
      const contractCodes = extractContractCodes(description);
      const hasValidRefId =
        hasValidGenericRefId || (Boolean(refId) && validLoanNumbers.has(refId.toUpperCase()));
      const hasValidContractInDesc = contractCodes.some((code) =>
        validLoanNumbers.has(code)
      );

      let missingTarget = '';
      let reason = '';

      if (contractCodes.length > 0 && !hasValidContractInDesc && !hasValidRefId) {
        missingTarget = 'loans (kontrak)';
        reason = `Nomor kontrak ${contractCodes.join(', ')} pada deskripsi tidak ditemukan di tabel loans.`;
      } else if (refId && !hasValidRefId) {
        missingTarget = 'loans / loan_schedules / loan_repayments / loan_installments';
        reason = `reference_id "${refId}" tidak ditemukan pada tabel loans, loan_schedules, loan_repayments, maupun loan_installments.`;
      } else if (!refId && !hasValidContractInDesc) {
        if (candidateNrps.length > 0) {
          const matchedMemberWithLoan = candidateNrps.some((nrp) => {
            const mId = nrpToMemberId.get(nrp);
            return Boolean(mId && memberIdsWithLoans.has(mId));
          });

          if (!matchedMemberWithLoan) {
            const anyMemberExists = candidateNrps.some((nrp) => validMemberNrps.has(nrp));
            if (anyMemberExists) {
              missingTarget = 'loans';
              reason = `Anggota NRP ${candidateNrps.join(', ')} tidak lagi memiliki data kontrak pinjaman di tabel loans (kemungkinan sudah dihapus) dan reference_id kosong.`;
            } else {
              missingTarget = 'loans / anggota';
              reason = `NRP ${candidateNrps.join(', ')} tidak ditemukan di tabel anggota dan kontrak pinjamannya tidak ada di tabel loans.`;
            }
          }
        } else if (validLoanIds.size === 0) {
          missingTarget = 'loans';
          reason =
            'Mutasi pinjaman tidak memiliki reference_id dan tabel loans saat ini kosong.';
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
          rawRecord: cf,
        });
      }
      continue;
    }

    // 1b. Mutasi Simpanan & Kliring
    if (
      catKey === 'SETORAN_ANGGOTA' ||
      catKey === 'SETORAN_SIMPANAN' ||
      catKey === 'SIMPANAN' ||
      catKey === 'PENARIKAN_SIMPANAN' ||
      catKey === 'KLIRING_ANGGOTA_KELUAR'
    ) {
      const receiptCodes = extractReceiptCodes(description);
      const hasValidReceiptInDesc = receiptCodes.some((code) =>
        validDepositReceipts.has(code)
      );
      const hasValidMemberNrp = candidateNrps.some((nrp) => validMemberNrps.has(nrp));

      let missingTarget = '';
      let reason = '';

      if (catKey === 'KLIRING_ANGGOTA_KELUAR') {
        const hasValidKliringRef =
          hasValidGenericRefId ||
          (Boolean(refId) &&
            (validMemberIds.has(refId) ||
              validDepositTxIds.has(refId) ||
              validMemberDepositIds.has(refId)));

        if (!hasValidKliringRef && !hasValidMemberNrp) {
          missingTarget = 'anggota / deposit_transactions';
          reason = refId
            ? `reference_id "${refId}" untuk kliring anggota keluar tidak ditemukan di tabel anggota maupun deposit_transactions.`
            : 'Data anggota atau transaksi penutupan untuk mutasi kliring keluar tidak ditemukan.';
        }
      } else if (catKey === 'PENARIKAN_SIMPANAN') {
        const hasValidWithdrawalRef =
          hasValidGenericRefId ||
          (Boolean(refId) &&
            (validDepositTxIds.has(refId) ||
              validMemberDepositIds.has(refId) ||
              validLebaranCycleIds.has(refId) ||
              validMemberIds.has(refId)));

        if (refId && !hasValidWithdrawalRef) {
          missingTarget = 'deposit_transactions / lebaran_disbursement_cycles';
          reason = `reference_id "${refId}" pada mutasi penarikan simpanan tidak ditemukan di deposit_transactions maupun lebaran_disbursement_cycles.`;
        } else if (!refId) {
          if (receiptCodes.length > 0 && !hasValidReceiptInDesc) {
            missingTarget = 'deposit_transactions';
            reason = `Kode kwitansi ${receiptCodes.join(', ')} pada penarikan simpanan tidak ditemukan di tabel deposit_transactions.`;
          } else if (
            receiptCodes.length === 0 &&
            candidateNrps.length > 0 &&
            !hasValidMemberNrp
          ) {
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
          rawRecord: cf,
        });
      }
      continue;
    }

    // 1c. Mutasi Retail POS & Bon Toko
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
          (Boolean(refId) &&
            (validCreditPaymentIds.has(refId) ||
              validSaleIds.has(refId) ||
              validCreditReceipts.has(refId.toUpperCase())));
        if (refId && !hasValidBonRef) {
          missingTarget = 'store_credit_payments';
          reason = `reference_id "${refId}" pada pelunasan bon toko tidak ditemukan di tabel store_credit_payments maupun sales.`;
        }
      } else {
        const hasValidSaleRef =
          hasValidGenericRefId ||
          (Boolean(refId) &&
            (validSaleIds.has(refId) || validSaleNumbers.has(refId.toUpperCase())));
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
          rawRecord: cf,
        });
      }
    }
  }

  // 2. Scan public.loans without valid anggota or refinanced_loan_id
  for (const loan of dataset.loans || []) {
    if (!loan?.id) continue;
    const memberId = loan.member_id ? String(loan.member_id) : '';
    const refinancedLoanId = loan.refinanced_loan_id ? String(loan.refinanced_loan_id) : '';
    const missingMember = !memberId || !validMemberIds.has(memberId);
    const missingRefinancedLoan =
      refinancedLoanId !== '' && !validLoanIds.has(refinancedLoanId);

    if (missingMember || missingRefinancedLoan) {
      const id = String(loan.id);
      const loanCode = loan.loan_number
        ? String(loan.loan_number)
        : `LOAN-${id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id,
        sourceTable: 'loans',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: loanCode,
        transactionDate: String(loan.created_at || loan.applied_at || ''),
        moduleCategory: 'Kontrak Pinjaman',
        description: String(
          loan.purpose || loan.item_description || loan.notes || `Kontrak pinjaman ${loanCode}`
        ),
        amount: Number(loan.amount ?? loan.principal_amount ?? 0),
        direction: 'neutral',
        missingTarget: missingMember ? 'anggota' : 'loans (refinanced_loan_id)',
        reason: missingMember
          ? `member_id "${memberId || '-'}" pada kontrak pinjaman tidak terdaftar di tabel anggota.`
          : `refinanced_loan_id "${refinancedLoanId}" pada kontrak pinjaman tidak ditemukan di tabel loans.`,
        rawRecord: loan,
      });
    }
  }

  // 3. Scan public.member_deposits without valid anggota
  for (const md of dataset.memberDeposits || []) {
    if (!md?.id) continue;
    const memberId = md.member_id ? String(md.member_id) : '';
    if (!memberId || !validMemberIds.has(memberId)) {
      const id = String(md.id);
      findings.push({
        id,
        sourceTable: 'member_deposits',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `DEP-${id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(md.updated_at || md.created_at || ''),
        moduleCategory: 'Rekening Simpanan',
        description: `Rekening simpanan yatim (member_id: ${memberId || '-'})`,
        amount: Number(md.balance || 0),
        direction: 'neutral',
        missingTarget: 'anggota',
        reason: `member_id "${memberId || '-'}" pada rekening simpanan tidak terdaftar di tabel anggota.`,
        rawRecord: md,
      });
    }
  }

  // 4. Scan public.deposit_transactions without valid member_deposits
  for (const dt of dataset.depositTransactions || []) {
    if (!dt?.id) continue;
    const memberDepositId = dt.member_deposit_id ? String(dt.member_deposit_id) : '';
    if (!memberDepositId || !validMemberDepositIds.has(memberDepositId)) {
      const id = String(dt.id);
      const refCode = dt.reference_no
        ? String(dt.reference_no)
        : `DTX-${id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id,
        sourceTable: 'deposit_transactions',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: refCode,
        transactionDate: String(dt.created_at || ''),
        moduleCategory: 'Transaksi Simpanan',
        description: String(
          dt.description || dt.notes || `Transaksi simpanan yatim (${refCode})`
        ),
        amount: Number(dt.amount || 0),
        direction: 'neutral',
        missingTarget: 'member_deposits',
        reason: `member_deposit_id "${memberDepositId || '-'}" pada transaksi simpanan tidak ditemukan di tabel member_deposits.`,
        rawRecord: dt,
      });
    }
  }

  // 5. Scan public.loan_schedules without valid loans
  for (const sch of dataset.loanSchedules || []) {
    if (!sch?.id) continue;
    const loanId = sch.loan_id ? String(sch.loan_id) : '';
    if (!loanId || !validLoanIds.has(loanId)) {
      const id = String(sch.id);
      findings.push({
        id,
        sourceTable: 'loan_schedules',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `SCH-${id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(sch.due_date || sch.created_at || ''),
        moduleCategory: 'Jadwal Angsuran',
        description: `Jadwal angsuran ke-${sch.period_number ?? '-'} (loan_id: ${loanId || '-'})`,
        amount: Number(sch.target_amount || 0),
        direction: 'neutral',
        missingTarget: 'loans',
        reason: `loan_id "${loanId || '-'}" pada jadwal angsuran tidak ditemukan di tabel loans.`,
        rawRecord: sch,
      });
    }
  }

  // 6. Scan public.loan_repayments without valid loans or loan_schedules,
  //    redundant legacy lump-sum SALDO_AWAL rows superseded by per-period SALDO_AWAL_MIGRASI receipts,
  //    or redundant legacy lump-sum TOPUP_COMPENSATION rows superseded by per-period Kompensasi Top-Up receipts
  const loanIdsWithPerPeriodMigration = new Set<string>();
  const loanIdsWithPerPeriodTopup = new Set<string>();
  for (const rep of dataset.loanRepayments || []) {
    if (!rep?.loan_id) continue;
    if (isPerPeriodMigrationRepayment(rep)) {
      loanIdsWithPerPeriodMigration.add(String(rep.loan_id));
    }
    if (isPerPeriodTopupRepayment(rep)) {
      loanIdsWithPerPeriodTopup.add(String(rep.loan_id));
    }
  }

  for (const rep of dataset.loanRepayments || []) {
    if (!rep?.id) continue;
    const loanId = rep.loan_id ? String(rep.loan_id) : '';
    const scheduleId = rep.schedule_id ? String(rep.schedule_id) : '';
    const missingLoan = !loanId || !validLoanIds.has(loanId);
    const missingSchedule = scheduleId !== '' && !validScheduleIds.has(scheduleId);

    if (missingLoan || missingSchedule) {
      const id = String(rep.id);
      findings.push({
        id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: `REP-${id.slice(0, 8).toUpperCase()}`,
        transactionDate: String(rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: `Pembayaran angsuran yatim (loan_id: ${loanId || '-'})`,
        amount: Number(rep.amount_paid || 0),
        direction: 'neutral',
        missingTarget: missingLoan ? 'loans' : 'loan_schedules',
        reason: missingLoan
          ? `loan_id "${loanId || '-'}" pada pembayaran angsuran tidak ditemukan di tabel loans.`
          : `schedule_id "${scheduleId}" pada pembayaran angsuran tidak ditemukan di tabel loan_schedules.`,
        rawRecord: rep,
      });
      continue;
    }

    if (loanIdsWithPerPeriodMigration.has(loanId) && isLegacyLumpSumSaldoAwalRepayment(rep)) {
      const id = String(rep.id);
      const receiptCode = rep.receipt_number
        ? String(rep.receipt_number).trim()
        : `REP-${id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: receiptCode,
        transactionDate: String(rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: String(
          rep.notes || `Duplikasi saldo awal gelondongan (${receiptCode})`
        ),
        amount: Number(rep.amount_paid || 0),
        direction: 'neutral',
        missingTarget: 'duplikasi SALDO_AWAL',
        reason:
          'Rekaman gelondongan SALDO_AWAL lama ini sudah dipecah menjadi kwitansi per periode (SALDO_AWAL_MIGRASI / KW-MIGRASI) sehingga menyebabkan perhitungan ganda (double counting).',
        rawRecord: rep,
      });
      continue;
    }

    if (loanIdsWithPerPeriodTopup.has(loanId) && isLegacyLumpSumTopupRepayment(rep)) {
      const id = String(rep.id);
      const receiptCode = rep.receipt_number
        ? String(rep.receipt_number).trim()
        : `REP-${id.slice(0, 8).toUpperCase()}`;
      findings.push({
        id,
        sourceTable: 'loan_repayments',
        anomalyType: 'orphan_delete',
        recommendedActionLabel: 'Hapus Permanen',
        referenceCode: receiptCode,
        transactionDate: String(rep.transaction_date || rep.payment_date || rep.created_at || ''),
        moduleCategory: 'Pembayaran Angsuran',
        description: String(
          rep.notes || `Duplikasi pelunasan top-up gelondongan (${receiptCode})`
        ),
        amount: Number(rep.amount_paid || 0),
        direction: 'neutral',
        missingTarget: 'duplikasi TOPUP_COMPENSATION',
        reason:
          'Rekaman gelondongan pelunasan top-up lama (schedule_id kosong) ini sudah digantikan oleh kwitansi per termin (Kompensasi Top-Up) sehingga perlu dibersihkan agar tidak terjadi perhitungan ganda.',
        rawRecord: rep,
      });
    }
  }

  // 7. Scan paid loan_schedules missing loan_repayments and/or cash_flow entries
  const loanById = new Map<string, any>();
  const loanByNumber = new Map<string, any>();
  for (const loan of dataset.loans || []) {
    if (loan?.id) loanById.set(String(loan.id), loan);
    if (loan?.loan_number) loanByNumber.set(String(loan.loan_number).trim().toUpperCase(), loan);
  }

  const memberById = new Map<string, any>();
  for (const member of dataset.members || []) {
    if (member?.id) memberById.set(String(member.id), member);
  }

  const repaymentsByScheduleId = new Map<string, any[]>();
  const repaymentsByLoanId = new Map<string, any[]>();
  for (const rep of dataset.loanRepayments || []) {
    if (!rep) continue;
    const schId = rep.schedule_id ? String(rep.schedule_id).trim() : '';
    if (schId) {
      const list = repaymentsByScheduleId.get(schId) ?? [];
      list.push(rep);
      repaymentsByScheduleId.set(schId, list);
    }
    const lId = rep.loan_id ? String(rep.loan_id).trim() : '';
    if (lId) {
      const list = repaymentsByLoanId.get(lId) ?? [];
      list.push(rep);
      repaymentsByLoanId.set(lId, list);
    }
  }

  const schedulesByLoanId = new Map<string, any[]>();
  for (const sch of dataset.loanSchedules || []) {
    if (!sch?.loan_id) continue;
    const lid = String(sch.loan_id);
    const list = schedulesByLoanId.get(lid) ?? [];
    list.push(sch);
    schedulesByLoanId.set(lid, list);
  }

  const refinancingLoanByOldLoanId = new Map<string, any>();
  for (const loan of dataset.loans || []) {
    if (loan?.refinanced_loan_id) {
      const oldId = String(loan.refinanced_loan_id);
      if (!refinancingLoanByOldLoanId.has(oldId)) {
        refinancingLoanByOldLoanId.set(oldId, loan);
      }
    }
  }
  for (const oldLoan of dataset.loans || []) {
    if (!oldLoan?.id) continue;
    const oldId = String(oldLoan.id);
    if (refinancingLoanByOldLoanId.has(oldId)) continue;
    const oldNotes = String(oldLoan.notes || '');
    if (!oldNotes.toUpperCase().includes('[LUNAS KOMPENSASI]')) continue;
    for (const code of extractContractCodes(oldNotes)) {
      const matchedNew = loanByNumber.get(code);
      if (matchedNew && String(matchedNew.id) !== oldId) {
        refinancingLoanByOldLoanId.set(oldId, matchedNew);
        break;
      }
    }
  }

  const loanOutCashFlowByLoanId = new Map<string, any[]>();
  const addLoanOutCf = (lid: string, cf: any) => {
    if (!lid || !cf?.id) return;
    const list = loanOutCashFlowByLoanId.get(lid) ?? [];
    if (!list.some((existing) => String(existing.id) === String(cf.id))) {
      list.push(cf);
      loanOutCashFlowByLoanId.set(lid, list);
    }
  };

  for (const cf of dataset.cashFlows || []) {
    const dirLower = String(cf?.direction ?? '').trim().toLowerCase();
    if (dirLower !== 'out') continue;
    const catKey = normalizeCategoryKey(cf?.category);
    if (!catKey.includes('PINJAMAN') && !catKey.includes('PEMBIAYAAN')) continue;
    const refId = cf?.reference_id ? String(cf.reference_id).trim() : '';
    if (refId && loanById.has(refId)) {
      addLoanOutCf(refId, cf);
    }
    const desc = String(cf?.description || '');
    for (const code of extractContractCodes(desc)) {
      const matchedLoan = loanByNumber.get(code);
      if (matchedLoan?.id) {
        addLoanOutCf(String(matchedLoan.id), cf);
      }
    }
  }

  const cfRefIds = new Set<string>();
  const cfLoanPeriodKeys = new Set<string>();
  const cfReceiptCodes = new Set<string>();
  const unperiodizedLoanCfPool = new Map<string, number>();

  for (const cf of dataset.cashFlows || []) {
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
        (unperiodizedLoanCfPool.get(refId) ?? 0) + Math.round(Number(cf.amount || 0))
      );
    }
  }

  const topupScheduleMetaByScheduleId = new Map<
    string,
    { newLoanNumber: string; topupDate: string; hasNettedOutflow: boolean }
  >();

  for (const oldLoan of dataset.loans || []) {
    if (!oldLoan?.id) continue;
    const oldLoanId = String(oldLoan.id);
    const loanReps = repaymentsByLoanId.get(oldLoanId) ?? [];
    const legacyLumpReps = loanReps.filter((r) => isLegacyLumpSumTopupRepayment(r));
    let refinancingLoan = refinancingLoanByOldLoanId.get(oldLoanId) ?? null;

    if (!refinancingLoan && legacyLumpReps.length > 0) {
      for (const lr of legacyLumpReps) {
        for (const code of extractContractCodes(String(lr?.notes || ''))) {
          const matchedNew = loanByNumber.get(code);
          if (matchedNew && String(matchedNew.id) !== oldLoanId) {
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
      ? Number(refinancingLoan.cost_price || 0) > 0
        ? Math.round(Number(refinancingLoan.cost_price))
        : Math.round(Number(refinancingLoan.principal_amount ?? refinancingLoan.amount ?? 0))
      : 0;
    const outCfs = refinancingLoan?.id ? loanOutCashFlowByLoanId.get(String(refinancingLoan.id)) ?? [] : [];
    const totalOutRecorded = outCfs.reduce(
      (sum, cf) => sum + Math.round(Number(cf?.amount || 0)),
      0
    );
    const lumpSumAmount = legacyLumpReps.reduce(
      (sum, r) => sum + Math.round(Number(r?.amount_paid || 0)),
      0
    );
    const notesCompAmount = extractCompensationAmountFromNotes(oldLoan.notes);
    const expectedSettlement =
      Math.round(Number(refinancingLoan?.topup_settlement_amount || 0)) > 0
        ? Math.round(Number(refinancingLoan?.topup_settlement_amount || 0))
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
            outCfs.some((cf) => String(cf?.description || '').toLowerCase().includes('potong top-up')))) ||
          (totalOutRecorded === 0 && expectedSettlement >= grossBase - 5))
    );

    const topupPoolAmount =
      expectedSettlement > 0
        ? expectedSettlement
        : hasNettedOutflow
          ? Math.max(0, grossBase - totalOutRecorded)
          : 0;

    const oldSchedules = [...(schedulesByLoanId.get(oldLoanId) ?? [])].sort(
      (a, b) => Number(b?.period_number || 0) - Number(a?.period_number || 0)
    );
    const oldLoanNumber = String(
      oldLoan.loan_number || `LOAN-${oldLoanId.slice(0, 8).toUpperCase()}`
    ).trim();
    const oldLoanNumberUpper = oldLoanNumber.toUpperCase();

    const topupCandidateSchedules = oldSchedules.filter((sch) => {
      if (!sch?.id) return false;
      const paidAmt = Math.round(Number(sch.paid_amount ?? 0));
      const statusLower = String(sch.status || '').trim().toLowerCase();
      if (!(paidAmt > 0 || statusLower === 'paid')) return false;

      const schId = String(sch.id);
      const periodNumber = Number(sch.period_number || 0);
      const directReps = repaymentsByScheduleId.get(schId) ?? [];
      const fallbackReps = loanReps.filter((r) => {
        const nPeriod = extractPeriodNumberFromText(r?.notes);
        const recUpper = String(r?.receipt_number || '').trim().toUpperCase();
        return (
          (periodNumber > 0 && nPeriod === periodNumber) ||
          (periodNumber > 0 && recUpper.endsWith(`/B${periodNumber}`))
        );
      });
      const matchedReps = directReps.length > 0 ? directReps : fallbackReps;

      const hasDirectCashFlow =
        cfRefIds.has(schId) ||
        matchedReps.some(
          (r) =>
            (r?.id && cfRefIds.has(String(r.id))) ||
            (r?.receipt_number && cfReceiptCodes.has(String(r.receipt_number).trim().toUpperCase()))
        ) ||
        (periodNumber > 0 && cfLoanPeriodKeys.has(`${oldLoanNumberUpper}::${periodNumber}`));
      if (hasDirectCashFlow) return false;

      const hasNonTopupNonMigrationReceipt = matchedReps.some(
        (r) =>
          !isTopupCompensationPaymentMethod(r?.payment_method ?? r?.paymentMethod) &&
          !isPerPeriodMigrationRepayment(r)
      );
      return !hasNonTopupNonMigrationReceipt;
    });

    if (topupPoolAmount > 0) {
      let remainingPool = topupPoolAmount;
      for (const sch of topupCandidateSchedules) {
        const schAmt =
          Math.round(Number(sch.paid_amount ?? 0)) > 0
            ? Math.round(Number(sch.paid_amount ?? 0))
            : Math.round(Number(sch.target_amount || 0));
        if (schAmt <= 0) continue;
        if (remainingPool + 5 >= schAmt) {
          topupScheduleMetaByScheduleId.set(String(sch.id), {
            newLoanNumber,
            topupDate,
            hasNettedOutflow,
          });
          remainingPool = Math.max(0, remainingPool - schAmt);
        }
      }
    } else if (String(oldLoan.notes || '').toUpperCase().includes('[LUNAS KOMPENSASI]')) {
      for (const sch of topupCandidateSchedules) {
        topupScheduleMetaByScheduleId.set(String(sch.id), {
          newLoanNumber,
          topupDate,
          hasNettedOutflow,
        });
      }
    }
  }

  for (const sch of dataset.loanSchedules || []) {
    if (!sch?.id) continue;
    const schId = String(sch.id);
    const loanId = sch.loan_id ? String(sch.loan_id) : '';
    const loan = loanId ? loanById.get(loanId) : null;
    if (!loan) continue;

    const paidAmt = Math.round(Number(sch.paid_amount ?? 0));
    const statusLower = String(sch.status || '').trim().toLowerCase();
    if (!(paidAmt > 0 || statusLower === 'paid')) continue;

    const amount = paidAmt > 0 ? paidAmt : Math.round(Number(sch.target_amount || 0));
    if (amount <= 0) continue;

    const member = loan.member_id ? memberById.get(String(loan.member_id)) ?? null : null;
    const loanNumber = String(
      loan.loan_number || `LOAN-${loanId.slice(0, 8).toUpperCase()}`
    ).trim();
    const loanNumberUpper = loanNumber.toUpperCase();
    const periodNumber = Number(sch.period_number || 0);

    const directReps = repaymentsByScheduleId.get(schId) ?? [];
    const fallbackReps = (repaymentsByLoanId.get(loanId) ?? []).filter((r) => {
      const nPeriod = extractPeriodNumberFromText(r?.notes);
      const recUpper = String(r?.receipt_number || '').trim().toUpperCase();
      return (
        (periodNumber > 0 && nPeriod === periodNumber) ||
        (periodNumber > 0 && recUpper.endsWith(`/B${periodNumber}`))
      );
    });
    const matchedReps = directReps.length > 0 ? directReps : fallbackReps;
    const hasReceipt = matchedReps.length > 0;

    let hasCashFlow = false;
    if (cfRefIds.has(schId)) {
      hasCashFlow = true;
    } else if (
      matchedReps.some(
        (r) =>
          (r?.id && cfRefIds.has(String(r.id))) ||
          (r?.receipt_number && cfReceiptCodes.has(String(r.receipt_number).trim().toUpperCase()))
      )
    ) {
      hasCashFlow = true;
    } else if (periodNumber > 0 && cfLoanPeriodKeys.has(`${loanNumberUpper}::${periodNumber}`)) {
      hasCashFlow = true;
    } else if (hasReceipt) {
      const poolAmt = unperiodizedLoanCfPool.get(loanId) ?? 0;
      if (poolAmt >= amount - 5) {
        unperiodizedLoanCfPool.set(loanId, Math.max(0, poolAmt - amount));
        hasCashFlow = true;
      }
    }

    const topupMeta = topupScheduleMetaByScheduleId.get(schId);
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
        id: schId,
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

/**
 * Memindai seluruh tabel transaksi utama pada Cloudflare D1 melalui `/api/audit-orphan/scan`
 * untuk menemukan data yatim (orphan) lintas modul.
 */
export async function scanAllOrphanRecords(): Promise<OrphanScanResult> {
  const res = await apiFetch<{
    dataset?: OrphanScanDataset;
    items?: OrphanRecordItem[];
    scannedAt?: string;
  }>('/api/audit-orphan/scan', { method: 'GET' });

  const items = res?.dataset ? analyzeOrphanRecords(res.dataset) : (res?.items ?? []);

  return {
    items,
    scannedAt: res?.scannedAt || new Date().toISOString(),
    summary: buildOrphanScanSummary(items),
  };
}

/**
 * Menghapus record orphan terpilih yang dikelompokkan berdasarkan `sourceTable`
 * melalui `/api/audit-orphan/sync` (`action: 'delete_orphans'`).
 */
export async function deleteOrphanRecords(
  items: OrphanRecordItem[]
): Promise<{ deletedCount: number; errors: string[] }> {
  const validItems = (items || []).filter(
    (item) =>
      Boolean(item?.id) &&
      item.anomalyType !== 'missing_receipt_and_cashflow' &&
      ALLOWED_DELETE_TABLES.has(item.sourceTable)
  );

  if (validItems.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const res = await apiFetch<{ deletedCount?: number; errors?: string[] }>(
    '/api/audit-orphan/sync',
    {
      method: 'POST',
      body: JSON.stringify({
        action: 'delete_orphans',
        items: validItems.map((item) => ({
          id: item.id,
          sourceTable: item.sourceTable,
          anomalyType: item.anomalyType,
        })),
      }),
    }
  );

  const deletedCount = Number(res?.deletedCount ?? 0);
  if (deletedCount > 0) {
    notifyOrphanAuditUpdated();
  }

  return {
    deletedCount,
    errors: Array.isArray(res?.errors) ? res.errors : [],
  };
}

/**
 * Menghapus rekaman gelondongan SALDO_AWAL lama pada tabel `loan_repayments`
 * untuk kontrak yang sudah memiliki kwitansi migrasi per periode (`SALDO_AWAL_MIGRASI`).
 */
export async function cleanupRedundantLegacySaldoAwalRepayments(
  loanIds: string[]
): Promise<{ deletedCount: number; errors: string[] }> {
  const uniqueLoanIds = Array.from(
    new Set((loanIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueLoanIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const res = await apiFetch<{ deletedCount?: number; errors?: string[] }>(
    '/api/audit-orphan/sync',
    {
      method: 'POST',
      body: JSON.stringify({
        action: 'cleanup_saldo_awal',
        loanIds: uniqueLoanIds,
      }),
    }
  );

  return {
    deletedCount: Number(res?.deletedCount ?? 0),
    errors: Array.isArray(res?.errors) ? res.errors : [],
  };
}

/**
 * Menghapus rekaman gelondongan TOPUP_COMPENSATION / Kompensasi Top-Up lama (schedule_id null)
 * pada tabel `loan_repayments` setelah termin lunas pinjaman terkait memiliki kwitansi per termin.
 */
export async function cleanupRedundantLegacyTopupRepayments(
  loanIds: string[]
): Promise<{ deletedCount: number; errors: string[] }> {
  const uniqueLoanIds = Array.from(
    new Set((loanIds || []).map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueLoanIds.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const res = await apiFetch<{ deletedCount?: number; errors?: string[] }>(
    '/api/audit-orphan/sync',
    {
      method: 'POST',
      body: JSON.stringify({
        action: 'cleanup_topup',
        loanIds: uniqueLoanIds,
      }),
    }
  );

  return {
    deletedCount: Number(res?.deletedCount ?? 0),
    errors: Array.isArray(res?.errors) ? res.errors : [],
  };
}

/**
 * Menyinkronkan jadwal angsuran yang sudah lunas namun belum memiliki kwitansi
 * (`loan_repayments`) dan/atau catatan kas masuk (`cash_flow`) secara idempoten.
 */
export async function syncUnreceiptedInstallments(
  items: OrphanRecordItem[]
): Promise<SyncUnreceiptedInstallmentsResult> {
  const targetItems = (items || []).filter(
    (item) => item?.anomalyType === 'missing_receipt_and_cashflow'
  );

  if (targetItems.length === 0) {
    return {
      syncedCount: 0,
      createdReceiptsCount: 0,
      createdCashFlowsCount: 0,
      skippedCount: 0,
      errors: [],
    };
  }

  const res = await apiFetch<
    SyncUnreceiptedInstallmentsResult & { cleanedLegacyCount?: number }
  >('/api/audit-orphan/sync', {
    method: 'POST',
    body: JSON.stringify({
      action: 'sync_installments',
      items: targetItems,
    }),
  });

  const syncedCount = Number(res?.syncedCount ?? 0);
  const createdReceiptsCount = Number(res?.createdReceiptsCount ?? 0);
  const createdCashFlowsCount = Number(res?.createdCashFlowsCount ?? 0);
  const skippedCount = Number(res?.skippedCount ?? 0);
  const cleanedLegacyCount = Number(res?.cleanedLegacyCount ?? 0);

  if (createdReceiptsCount > 0 || createdCashFlowsCount > 0 || cleanedLegacyCount > 0) {
    notifyOrphanAuditUpdated();
  }

  return {
    syncedCount,
    createdReceiptsCount,
    createdCashFlowsCount,
    skippedCount,
    errors: Array.isArray(res?.errors) ? res.errors : [],
  };
}
