import ExcelJS from 'exceljs';
import { apiFetch, ApiError } from '../lib/apiClient';
import { formatTanggalLahirWithAge } from '../utils/dateUtils';
import {
  getEffectivePeriodDateIso,
  extractYearMonthFromDate,
} from '../utils/depositCashFlowFormat';
import { getSatkerFileSlug, SATKER_ALL, SATKER_UNASSIGNED } from '../utils/satkerHelper';
import {
  invalidateMasterCache,
  registerMasterSyncCacheClearer,
} from '../utils/masterSyncCache';
import { markDataOrigin, peekDataOrigin } from '../utils/dataOrigin';
import {
  cancelFlexibleCreditInstallment,
  getFlexibleCreditsList,
  getRealtimeMemberFlexibleCredits,
  getSyncedActiveFlexibleCredits,
  normalizeFlexibleCreditRecord,
  payFlexibleCreditInstallment,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditRecord,
  type FlexibleCreditYearlySummaryBucket,
} from './flexibleCreditService';

export interface StoreCreditSummary {
  totalCreditSales: number;   // Total Belanja Bon Kumulatif
  totalPaid: number;          // Realisasi Pelunasan Masuk
  outstandingDebt: number;    // Sisa Piutang Bon Belum Lunas
  activeDebtorCount: number;  // Anggota Berutang Aktif
  totalTransactions: number;  // Total Transaksi Mutasi
}

export interface StoreCreditLedgerItem {
  id: string;
  credit_id?: string;
  source_type: 'sale' | 'payment';
  date: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  member_satker?: string | null;
  member_nomor_referensi?: string | null;
  member_tanggal_lahir?: string | null;
  reference_no: string;      // No. Struk POS (POS...) atau No. Kwitansi (KB.../ANG-BON-...)
  sale_id?: string;
  debit: number;             // Tambah Utang (+ Bon)
  credit: number;            // Pelunasan (- Bayar)
  running_debt: number;      // Sisa Saldo Utang Anggota saat mutasi terjadi
  status: 'PAID' | 'PARTIAL' | 'UNPAID';
  notes?: string;
  payment_method?: string;   // 'potong_gaji' | 'tunai' | 'transfer'
  cashier_name?: string;     // Kasir Toko atau Petugas Penerima
  created_at: string;
  is_pos_sale: boolean;
  parent_invoice_no?: string; // Referensi struk POS induk untuk baris pelunasan
  period_number?: number;     // Nomor urut angsuran ke-n
  installment_number?: number;
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  due_date?: string;
  is_overdue?: boolean;
  remaining_balance?: number;
  addition_count?: number;
  installment_count?: number;
}

export interface StoreCreditFilter {
  memberId?: string;
  statusFilter?: 'ALL' | 'UNPAID' | 'PAID';
  startDate?: string;
  endDate?: string;
  searchQuery?: string;
}

export interface SettleStoreCreditPayload {
  memberId: string;
  creditId?: string | null;
  saleId?: string | null;
  amount: number;
  paymentMethod: 'potong_gaji' | 'tunai' | 'transfer' | string;
  referenceNo?: string;
  notes?: string;
  receivedBy?: string | null;
  transactionDate?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
  settleFull?: boolean;
  recordCashFlow?: boolean;
}

export interface StoreCreditInstallmentPlan {
  id: string;
  member_id: string;
  credit_type?: string;
  latest_sale_id?: string | null;
  previous_unpaid_balance: number;
  new_credit_amount: number;
  total_consolidated_debt: number;
  total_principal_accumulated?: number;
  total_paid?: number;
  remaining_balance?: number;
  tenor_months: number;
  monthly_installment: number;
  status: 'active' | 'superseded' | 'paid_off';
  opened_date?: string;
  last_addition_date?: string;
  due_date?: string;
  is_overdue?: boolean;
  addition_count?: number;
  installment_count?: number;
  closed_at?: string | null;
  additions?: FlexibleCreditAdditionEntry[];
  installments?: FlexibleCreditInstallmentEntry[];
  monthly_summary?: Record<string, FlexibleCreditMonthlySummaryBucket>;
  yearly_summary?: Record<string, FlexibleCreditYearlySummaryBucket>;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  anggota?: {
    id?: string;
    nomor_referensi?: string | null;
    nama?: string;
    nrp?: string;
    satker?: string | null;
    tanggal_lahir?: string | null;
  };
  schedules?: StoreCreditSchedule[];
}

export interface StoreCreditSchedule {
  id: string;
  plan_id: string;
  member_id: string;
  period_number: number;
  due_year: number;
  due_month: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: 'unpaid' | 'partial' | 'paid';
  paid_at?: string | null;
  receipt_number?: string | null;
  notes?: string | null;
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  created_at: string;
}

export interface StoreCreditPlanWithSchedules extends StoreCreditInstallmentPlan {
  schedules: StoreCreditSchedule[];
}

export interface MemberStoreCreditSummary {
  unpaidBalance: number;
  activePlan: StoreCreditPlanWithSchedules | null;
  existingTenor: number;
  existingMonthlyInstallment: number;
  due_date?: string | null;
  is_overdue?: boolean;
  addition_count?: number;
  installment_count?: number;
  activeCredit?: FlexibleCreditRecord | null;
}

export interface CreateStoreCreditPlanPayload {
  memberId: string;
  saleId?: string | null;
  previousUnpaidBalance: number;
  newCreditAmount: number;
  tenorMonths: number;
  userId?: string;
  baseDate?: string;
}

export interface PayStoreCreditSchedulePayload {
  scheduleId: string;
  creditId?: string | null;
  amount: number;
  paymentMethod?: 'potong_gaji' | 'tunai' | 'transfer' | string;
  receiptNo?: string;
  notes?: string;
  receivedBy?: string | null;
  transactionDate?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
}

export interface PayStoreCreditInstallmentPayload {
  creditId?: string | null;
  memberId?: string | null;
  amount: number;
  paymentMethod?: string;
  receiptNo?: string;
  notes?: string;
  transactionDate?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
  settleFull?: boolean;
  recordCashFlow?: boolean;
}

export interface PayStoreCreditInstallmentResult {
  success: boolean;
  creditId?: string;
  paymentId?: string;
  receiptNumber?: string;
  installmentNumber?: number;
  isCycleClosed?: boolean;
  cashFlowRecorded?: boolean;
  credit?: FlexibleCreditRecord;
  error?: string;
}

export interface CancelStoreCreditInstallmentPayload {
  creditId?: string | null;
  memberId?: string | null;
  installmentNumber?: number;
  ref?: string;
}

export interface CancelStoreCreditInstallmentResult {
  success: boolean;
  credit?: FlexibleCreditRecord;
  cancelledInstallment?: FlexibleCreditInstallmentEntry | null;
  cashFlowAction?: string | null;
  error?: string;
  errorCode?: string;
}

export const sanitizeNumber = (val: any, fallback = 0): number => {
  const num = Number(val);
  return isNaN(num) ? fallback : num;
};

export function extractParentInvoiceFromNotes(notes?: string | null): string | undefined {
  if (!notes) return undefined;
  const match = String(notes).match(/Ref:\s*([A-Za-z0-9_-]+)/i);
  return match?.[1]?.trim() || undefined;
}

export function extractInstallmentPeriodNumber(
  referenceNo?: string | null,
  notes?: string | null
): number | undefined {
  if (referenceNo) {
    const refMatch = String(referenceNo).match(/-P(\d+)(?:-|$)/i);
    if (refMatch) {
      const n = Number(refMatch[1]);
      if (!Number.isNaN(n) && n > 0) return n;
    }
  }
  if (notes) {
    const noteMatch = String(notes).match(/Periode(?:\s+Ke-?)?\s*(\d+)/i);
    if (noteMatch) {
      const n = Number(noteMatch[1]);
      if (!Number.isNaN(n) && n > 0) return n;
    }
  }
  return undefined;
}

export function resolvePaymentEffectiveTimestamp(p: {
  created_at?: string | null;
  payment_date?: string | null;
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
}): string {
  const txYmd = resolveStoreCreditPaymentEffectiveDateYmd(p);
  const created = String(p.created_at || '').trim();
  const createdYmd = extractYmd(created);
  if (txYmd && createdYmd && txYmd === createdYmd && created) {
    return created;
  }
  if (txYmd) return txYmd;
  if (created) return created;
  const payDate = String(p.payment_date || '').trim();
  if (payDate) return payDate;
  return new Date().toISOString();
}

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function extractYmd(raw?: string | null): string {
  if (!raw) return '';
  const match = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

export function resolveStoreCreditPaymentEffectiveDateYmd(p: {
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  payment_date?: string | null;
  created_at?: string | null;
}): string {
  const explicitTx = extractYmd(p?.transaction_date);
  if (explicitTx) return explicitTx;
  const py = Number(p?.period_year);
  const pm = Number(p?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractYmd(p?.payment_date) || extractYmd(p?.created_at);
}

export function resolveSaleEffectiveDateYmd(s: {
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
  created_at?: string | null;
}): string {
  const explicitTx = extractYmd(s?.transaction_date);
  if (explicitTx) return explicitTx;
  const py = Number(s?.period_year);
  const pm = Number(s?.period_month);
  if (Number.isInteger(py) && py >= 1900 && py <= 2100 && Number.isInteger(pm) && pm >= 1 && pm <= 12) {
    return getEffectivePeriodDateIso(py, pm);
  }
  return extractYmd(s?.created_at);
}

export interface OutstandingStoreCreditSummary {
  totalOutstandingReceivable: number;
  activeDebtorsCount: number;
  totalCreditSales: number;
  totalRepaid: number;
}

export function isShuOffsetStoreCreditPayment(p: {
  payment_method?: string | null;
  notes?: string | null;
}): boolean {
  const method = String(p?.payment_method || '').trim().toLowerCase();
  if (
    method === 'kompensasi_potong_shu' ||
    method === 'potong_shu' ||
    /kompensasi[\s_-]*potong[\s_-]*shu/i.test(method)
  ) {
    return true;
  }
  const notes = String(p?.notes || '').trim();
  if (
    /kompensasi[\s_-]*potong[\s_-]*shu/i.test(notes) ||
    /\[(?:kompensasi\s+)?potong\s+shu\]/i.test(notes)
  ) {
    return true;
  }
  return false;
}

export function formatStoreCreditPaymentMethodLabel(method?: string | null): string {
  const raw = String(method || '').trim();
  const norm = raw.toUpperCase().replace(/[\s-]+/g, '_');
  if (norm === 'KOMPENSASI_POTONG_SHU' || norm === 'POTONG_SHU') return 'Kompensasi Potong SHU';
  if (norm === 'PAYROLL_DEDUCTION' || norm === 'POTONG_GAJI') return 'Potong Gaji';
  if (norm === 'TRANSFER' || norm === 'TRANSFER_BANK') return 'Transfer Bank';
  if (norm === 'TUNAI' || norm === 'CASH' || norm === 'TUNAI_KASIR') return 'Tunai Kasir';
  return raw || 'Potong Gaji';
}

export function inferStoreCreditPaymentMethod(
  method?: string | null,
  notes?: string | null
): 'potong_gaji' | 'tunai' | 'transfer' {
  const raw = String(method || '').trim().toLowerCase();
  if (raw === 'tunai' || raw === 'cash' || raw.includes('tunai')) return 'tunai';
  if (raw === 'transfer' || raw === 'transfer_bank' || raw.includes('transfer')) return 'transfer';
  if (raw === 'potong_gaji' || raw === 'payroll_deduction' || raw.includes('potong')) {
    return 'potong_gaji';
  }

  const noteLower = String(notes || '').toLowerCase();
  if (noteLower.includes('[tunai]') || noteLower.includes('tunai')) return 'tunai';
  if (noteLower.includes('[transfer]') || noteLower.includes('transfer')) return 'transfer';
  return 'potong_gaji';
}

export function formatStoreCreditCashFlowDescription(params: {
  paymentMethod?: string | null;
  receiptNumber?: string | null;
  memberNrp?: string | null;
  memberName?: string | null;
  paidAmount: number;
  remainingDebt?: number | null;
}): string {
  const fmtPaid = new Intl.NumberFormat('id-ID').format(Math.round(params.paidAmount));
  const methodLabel = formatStoreCreditPaymentMethodLabel(params.paymentMethod);
  const receiptTag = params.receiptNumber ? ` • ${params.receiptNumber}` : '';
  const nrp = String(params.memberNrp || '').trim();
  const nama = String(params.memberName || '').trim();
  const hasNrp = nrp !== '' && nrp !== '-';
  const hasNama = nama !== '' && nama !== '-';
  const memberSegment =
    hasNrp && hasNama
      ? ` — ${nrp} - ${nama}`
      : hasNama
      ? ` — ${nama}`
      : hasNrp
      ? ` — ${nrp}`
      : '';
  const remSegment =
    typeof params.remainingDebt === 'number' && !isNaN(params.remainingDebt)
      ? ` (Sisa Piutang: Rp ${new Intl.NumberFormat('id-ID').format(Math.max(0, Math.round(params.remainingDebt)))})`
      : '';
  return `Pelunasan Bon Toko (${methodLabel}${receiptTag})${memberSegment} | Piutang -Rp ${fmtPaid}${remSegment}`;
}

function emptyStoreCreditSummary(): StoreCreditSummary {
  return {
    totalCreditSales: 0,
    totalPaid: 0,
    outstandingDebt: 0,
    activeDebtorCount: 0,
    totalTransactions: 0,
  };
}

/**
 * Memetakan 1 siklus `BON_TOKO` Mesin 3 menjadi struktur kompatibel `StoreCreditPlanWithSchedules`
 * untuk halaman Buku Besar Bon Toko, modal pembayaran, dan rekap ekspor Satker.
 */
export function mapFlexibleCreditToStoreCreditPlan(
  credit: FlexibleCreditRecord
): StoreCreditPlanWithSchedules {
  const latestAdd = credit.additions[credit.additions.length - 1];
  const latestAmount = latestAdd?.amount ?? credit.total_principal_accumulated;
  const previousUnpaid =
    latestAdd?.prev_rem !== undefined
      ? latestAdd.prev_rem
      : Math.max(0, credit.total_principal_accumulated - latestAmount);

  return {
    id: credit.id,
    member_id: credit.member_id,
    credit_type: credit.credit_type,
    latest_sale_id: null,
    previous_unpaid_balance: previousUnpaid,
    new_credit_amount: latestAmount,
    total_consolidated_debt: credit.total_principal_accumulated,
    total_principal_accumulated: credit.total_principal_accumulated,
    total_paid: credit.total_paid,
    remaining_balance: credit.remaining_balance,
    tenor_months: 1,
    monthly_installment: credit.remaining_balance,
    status: credit.status === 'PAID' ? 'paid_off' : 'active',
    opened_date: credit.opened_date,
    last_addition_date: credit.last_addition_date,
    due_date: credit.due_date,
    is_overdue: credit.is_overdue,
    addition_count: credit.addition_count,
    installment_count: credit.installment_count,
    closed_at: credit.closed_at,
    additions: credit.additions,
    installments: credit.installments,
    monthly_summary: credit.monthly_summary,
    yearly_summary: credit.yearly_summary,
    created_by: null,
    created_at: credit.created_at ?? credit.opened_date,
    updated_at: credit.updated_at ?? credit.created_at ?? credit.opened_date,
    anggota: {
      id: credit.member_id,
      nomor_referensi: null,
      nama: credit.member_nama || 'Anggota',
      nrp: credit.member_nrp || '-',
      satker: credit.member_satker ?? null,
      tanggal_lahir: credit.member_tanggal_lahir ?? null,
    },
    schedules: [],
  };
}

// ─── 15s Archive Cache & Client-Side ACTIVE Cycle Builder ──────────────────────

const STORE_CREDIT_ARCHIVE_COOLDOWN_MS = 15_000;

interface CachedCyclesEntry {
  fetchedAt: number;
  cycles: FlexibleCreditRecord[];
}

interface CachedLedgerEntry {
  fetchedAt: number;
  result: { items: StoreCreditLedgerItem[]; summary: StoreCreditSummary; totalItems: number };
}

const archiveCyclesCache = new Map<string, CachedCyclesEntry>();
const archiveLedgerCache = new Map<string, CachedLedgerEntry>();

export function clearStoreCreditArchiveCache(): void {
  archiveCyclesCache.clear();
  archiveLedgerCache.clear();
}

registerMasterSyncCacheClearer(clearStoreCreditArchiveCache);

export interface StoreCreditMemberLookupMeta {
  nama?: string;
  nrp?: string;
  satker?: string | null;
  nomor_referensi?: string | null;
  tanggal_lahir?: string | null;
}

/**
 * Menghitung ringkasan KPI Bon Toko 100% di memori browser dari daftar siklus `BON_TOKO`.
 */
export function buildStoreCreditSummaryFromCycles(
  cycles: FlexibleCreditRecord[]
): StoreCreditSummary {
  let totalCreditSales = 0;
  let totalPaid = 0;
  let outstandingDebt = 0;
  let activeDebtorCount = 0;
  let totalTransactions = 0;

  for (const cycle of cycles) {
    totalCreditSales += sanitizeNumber(cycle.total_principal_accumulated);
    totalPaid += sanitizeNumber(cycle.total_paid);
    const rem = Math.max(0, sanitizeNumber(cycle.remaining_balance));
    outstandingDebt += rem;
    if (cycle.status === 'ACTIVE' && rem > 0) {
      activeDebtorCount += 1;
    }
    totalTransactions +=
      (cycle.additions?.length || cycle.addition_count || 0) +
      (cycle.installments?.length || cycle.installment_count || 0);
  }

  return {
    totalCreditSales: Math.round(totalCreditSales),
    totalPaid: Math.round(totalPaid),
    outstandingDebt: Math.round(outstandingDebt),
    activeDebtorCount,
    totalTransactions,
  };
}

/**
 * Membangun daftar mutasi buku besar Bon Toko (`StoreCreditLedgerItem[]`) 100% di memori browser
 * dari siklus `flexible_credits` (selaras dengan `/api/store-credit`), mempertahankan DataOrigin per baris.
 */
export function buildStoreCreditLedgerFromCycles(
  cycles: FlexibleCreditRecord[],
  filters?: StoreCreditFilter,
  memberMap?: Map<string, StoreCreditMemberLookupMeta>
): { items: StoreCreditLedgerItem[]; summary: StoreCreditSummary; totalItems: number } {
  const memberFilter = filters?.memberId && filters.memberId !== 'all' ? filters.memberId : '';
  const statusFilter = filters?.statusFilter || 'ALL';
  const startDate = filters?.startDate || '';
  const endDate = filters?.endDate || '';
  const search = (filters?.searchQuery || '').trim().toLowerCase();

  type RawEntry = StoreCreditLedgerItem & { _origin: 'D1_LIVE' | 'INDEXEDDB_CACHE' };
  const unified: RawEntry[] = [];

  for (const cycle of cycles) {
    if (memberFilter && cycle.member_id !== memberFilter) continue;

    const cycleOrigin =
      peekDataOrigin(cycle) === 'D1_LIVE' ? 'D1_LIVE' : 'INDEXEDDB_CACHE';
    const memberMeta = memberMap?.get(cycle.member_id);
    const memberName = cycle.member_nama || memberMeta?.nama || 'Anggota Toko';
    const memberNrp = cycle.member_nrp || memberMeta?.nrp || '-';
    const memberSatker = cycle.member_satker ?? memberMeta?.satker ?? null;
    const memberRef = memberMeta?.nomor_referensi ?? null;
    const memberDob = cycle.member_tanggal_lahir ?? memberMeta?.tanggal_lahir ?? null;
    const cycleRefPrefix = `BON-${cycle.id.slice(0, 8)}`;

    (cycle.additions || []).forEach((add, idx) => {
      const seq = add.seq ?? idx + 1;
      const refNo = add.ref || `${cycleRefPrefix}-${seq}`;
      const txYmd = extractYmd(add.date) || cycle.opened_date || '';
      const [pyStr, pmStr] = txYmd.split('-');
      const py = Number(pyStr);
      const pm = Number(pmStr);

      unified.push({
        id: `fc-add-${cycle.id}-${seq}`,
        credit_id: cycle.id,
        source_type: 'sale',
        date: txYmd,
        member_id: cycle.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        member_satker: memberSatker,
        member_nomor_referensi: memberRef,
        member_tanggal_lahir: memberDob,
        reference_no: refNo,
        debit: sanitizeNumber(add.amount),
        credit: 0,
        running_debt: 0,
        status: cycle.status === 'PAID' ? 'PAID' : 'UNPAID',
        notes: add.notes || 'Belanja Kasir POS (Bon Toko)',
        payment_method: 'store_credit',
        cashier_name: 'Kasir Toko / Petugas',
        created_at: cycle.created_at || txYmd,
        is_pos_sale: true,
        parent_invoice_no: refNo,
        transaction_date: txYmd,
        period_year: Number.isInteger(py) ? py : null,
        period_month: Number.isInteger(pm) ? pm : null,
        due_date: add.due_date || cycle.due_date,
        is_overdue: cycle.is_overdue,
        remaining_balance: sanitizeNumber(cycle.remaining_balance),
        addition_count: sanitizeNumber(cycle.addition_count),
        installment_count: sanitizeNumber(cycle.installment_count),
        _origin: cycleOrigin,
      });
    });

    (cycle.installments || []).forEach((inst) => {
      const refNo =
        inst.ref || `ANG-${cycle.id.slice(0, 8)}-${inst.installment_number}`;
      const txYmd = extractYmd(inst.date) || cycle.last_addition_date || '';
      const [pyStr, pmStr] = txYmd.split('-');
      const py = Number(pyStr);
      const pm = Number(pmStr);
      const method = inst.method || 'potong_gaji';

      unified.push({
        id: `fc-inst-${cycle.id}-${inst.installment_number}`,
        credit_id: cycle.id,
        source_type: 'payment',
        date: txYmd,
        member_id: cycle.member_id,
        member_name: memberName,
        member_nrp: memberNrp,
        member_satker: memberSatker,
        member_nomor_referensi: memberRef,
        member_tanggal_lahir: memberDob,
        reference_no: refNo,
        debit: 0,
        credit: sanitizeNumber(inst.amount),
        running_debt: 0,
        status: 'PAID',
        notes:
          inst.notes ||
          `Angsuran ke-${inst.installment_number} Bon Toko (${method})`,
        payment_method: method,
        cashier_name: 'Kasir Toko / Petugas',
        created_at: cycle.updated_at || txYmd,
        is_pos_sale: false,
        period_number: inst.installment_number,
        installment_number: inst.installment_number,
        transaction_date: txYmd,
        period_year: Number.isInteger(py) ? py : null,
        period_month: Number.isInteger(pm) ? pm : null,
        due_date: cycle.due_date,
        is_overdue: cycle.is_overdue,
        remaining_balance: sanitizeNumber(cycle.remaining_balance),
        addition_count: sanitizeNumber(cycle.addition_count),
        installment_count: sanitizeNumber(cycle.installment_count),
        _origin: cycleOrigin,
      });
    });
  }

  unified.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (a.source_type !== b.source_type) {
      return a.source_type === 'sale' ? -1 : 1;
    }
    if (
      a.source_type === 'payment' &&
      b.source_type === 'payment' &&
      a.credit_id === b.credit_id &&
      a.period_number !== undefined &&
      b.period_number !== undefined &&
      a.period_number !== b.period_number
    ) {
      return a.period_number - b.period_number;
    }
    return a.id.localeCompare(b.id);
  });

  const memberDebtMap = new Map<string, number>();
  const ledger: StoreCreditLedgerItem[] = [];
  let totalCreditSales = 0;
  let totalPaid = 0;

  for (const tx of unified) {
    totalCreditSales += tx.debit;
    totalPaid += tx.credit;

    const prevDebt = memberDebtMap.get(tx.member_id) || 0;
    const runningDebt = Math.max(0, prevDebt + tx.debit - tx.credit);
    memberDebtMap.set(tx.member_id, runningDebt);

    const txYmd = tx.transaction_date || extractYmd(tx.date);
    if (startDate && txYmd && txYmd < startDate) continue;
    if (endDate && txYmd && txYmd > endDate) continue;

    if (statusFilter === 'PAID') {
      if (tx.source_type === 'sale' && tx.status !== 'PAID' && runningDebt > 0) continue;
    } else if (statusFilter === 'UNPAID') {
      if (tx.source_type === 'payment') continue;
      if (tx.status === 'PAID' || runningDebt === 0) continue;
    }

    if (search) {
      const matches =
        tx.member_name.toLowerCase().includes(search) ||
        tx.member_nrp.toLowerCase().includes(search) ||
        tx.reference_no.toLowerCase().includes(search) ||
        (tx.notes || '').toLowerCase().includes(search) ||
        (tx.cashier_name || '').toLowerCase().includes(search) ||
        (tx.parent_invoice_no || '').toLowerCase().includes(search);
      if (!matches) continue;
    }

    const finalStatus =
      tx.source_type === 'sale' && runningDebt === 0 ? 'PAID' : tx.status;

    const { _origin, ...cleanTx } = tx;
    const entry: StoreCreditLedgerItem = {
      ...cleanTx,
      status: finalStatus,
      running_debt: runningDebt,
    };
    markDataOrigin(entry, _origin);
    ledger.push(entry);
  }

  let activeDebtorCount = 0;
  for (const debt of memberDebtMap.values()) {
    if (debt > 0) activeDebtorCount += 1;
  }

  return {
    items: ledger,
    summary: {
      totalCreditSales: Math.round(totalCreditSales),
      totalPaid: Math.round(totalPaid),
      outstandingDebt: Math.round(Math.max(0, totalCreditSales - totalPaid)),
      activeDebtorCount,
      totalTransactions: ledger.length,
    },
    totalItems: ledger.length,
  };
}

/**
 * Mengambil seluruh siklus aktif `BON_TOKO` dari cache lokal IndexedDB `'flexible_credits'`.
 */
export async function getSyncedActiveStoreCreditCycles(): Promise<FlexibleCreditRecord[]> {
  return getSyncedActiveFlexibleCredits({ creditType: 'BON_TOKO' });
}

/**
 * Mengambil daftar siklus `BON_TOKO` langsung dari `/api/flexible-credits` (mendukung status `PAID` & `ALL`)
 * dengan cache memori 15 detik untuk mencegah request berulang.
 */
export async function getAllStoreCreditCycles(
  status: 'ACTIVE' | 'PAID' | 'ALL' = 'ALL',
  options?: { forceRefresh?: boolean }
): Promise<FlexibleCreditRecord[]> {
  const cacheKey = `BON_TOKO_${status}`;
  if (!options?.forceRefresh) {
    const cached = archiveCyclesCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < STORE_CREDIT_ARCHIVE_COOLDOWN_MS) {
      return cached.cycles.map((c) => markDataOrigin({ ...c }, 'INDEXEDDB_CACHE'));
    }
  }
  const cycles = await getFlexibleCreditsList({ creditType: 'BON_TOKO', status });
  const tagged = cycles.map((c) => markDataOrigin({ ...c }, 'D1_LIVE'));
  archiveCyclesCache.set(cacheKey, {
    fetchedAt: Date.now(),
    cycles: cycles.map((c) => ({ ...c })),
  });
  return tagged;
}

/**
 * 1. Mengambil ringkasan metrik global Piutang Bon Toko dari Mesin 3 (`BON_TOKO`)
 */
export async function getStoreCreditSummary(): Promise<StoreCreditSummary> {
  try {
    const cycles = await getFlexibleCreditsList({
      creditType: 'BON_TOKO',
      status: 'ALL',
    });

    let totalCreditSales = 0;
    let totalPaid = 0;
    let outstandingDebt = 0;
    let activeDebtorCount = 0;
    let totalTransactions = 0;

    for (const cycle of cycles) {
      totalCreditSales += sanitizeNumber(cycle.total_principal_accumulated);
      totalPaid += sanitizeNumber(cycle.total_paid);
      const rem = Math.max(0, sanitizeNumber(cycle.remaining_balance));
      outstandingDebt += rem;
      if (cycle.status === 'ACTIVE' && rem > 0) {
        activeDebtorCount += 1;
      }
      totalTransactions +=
        (cycle.additions?.length || cycle.addition_count || 0) +
        (cycle.installments?.length || cycle.installment_count || 0);
    }

    return {
      totalCreditSales: Math.round(totalCreditSales),
      totalPaid: Math.round(totalPaid),
      outstandingDebt: Math.round(outstandingDebt),
      activeDebtorCount,
      totalTransactions,
    };
  } catch (err: any) {
    console.warn('Exception getStoreCreditSummary:', err?.message || err);
    return emptyStoreCreditSummary();
  }
}

export async function getOutstandingStoreCreditSummary(): Promise<OutstandingStoreCreditSummary> {
  const summary = await getStoreCreditSummary();
  return {
    totalOutstandingReceivable: summary.outstandingDebt,
    activeDebtorsCount: summary.activeDebtorCount,
    totalCreditSales: summary.totalCreditSales,
    totalRepaid: summary.totalPaid,
  };
}

/**
 * 2. Mengambil Buku Besar / Mutasi Piutang Bon Toko beserta Running Balance Utang
 */
export async function getStoreCreditLedger(
  filters?: StoreCreditFilter,
  options?: { forceRefresh?: boolean }
): Promise<{ items: StoreCreditLedgerItem[]; summary: StoreCreditSummary; totalItems: number }> {
  try {
    const params = new URLSearchParams();
    if (filters?.memberId) params.set('member_id', filters.memberId);
    if (filters?.statusFilter && filters.statusFilter !== 'ALL') {
      params.set('status', filters.statusFilter);
    }
    if (filters?.startDate) params.set('start_date', filters.startDate);
    if (filters?.endDate) params.set('end_date', filters.endDate);
    if (filters?.searchQuery && filters.searchQuery.trim() !== '') {
      params.set('search', filters.searchQuery.trim());
    }

    const qs = params.toString();
    const cacheKey = qs || '__ALL__';
    if (!options?.forceRefresh) {
      const cached = archiveLedgerCache.get(cacheKey);
      if (cached && Date.now() - cached.fetchedAt < STORE_CREDIT_ARCHIVE_COOLDOWN_MS) {
        return {
          items: cached.result.items.map((item) =>
            markDataOrigin({ ...item }, 'INDEXEDDB_CACHE')
          ),
          summary: { ...cached.result.summary },
          totalItems: cached.result.totalItems,
        };
      }
    }

    const res = await apiFetch<{
      ledger?: StoreCreditLedgerItem[];
      summary?: StoreCreditSummary;
      totalItems?: number;
    }>(`/api/store-credit${qs ? `?${qs}` : ''}`, { method: 'GET' });

    const items: StoreCreditLedgerItem[] = Array.isArray(res.ledger)
      ? res.ledger.map((item) =>
          markDataOrigin(
            {
              ...item,
              debit: sanitizeNumber(item.debit),
              credit: sanitizeNumber(item.credit),
              running_debt: sanitizeNumber(item.running_debt),
              ...(item.remaining_balance !== undefined
                ? { remaining_balance: sanitizeNumber(item.remaining_balance) }
                : {}),
              ...(item.addition_count !== undefined
                ? { addition_count: sanitizeNumber(item.addition_count) }
                : {}),
              ...(item.installment_count !== undefined
                ? { installment_count: sanitizeNumber(item.installment_count) }
                : {}),
            },
            'D1_LIVE'
          )
        )
      : [];
    const summary: StoreCreditSummary = res.summary
      ? {
          totalCreditSales: sanitizeNumber(res.summary.totalCreditSales),
          totalPaid: sanitizeNumber(res.summary.totalPaid),
          outstandingDebt: sanitizeNumber(res.summary.outstandingDebt),
          activeDebtorCount: sanitizeNumber(res.summary.activeDebtorCount),
          totalTransactions: sanitizeNumber(res.summary.totalTransactions),
        }
      : emptyStoreCreditSummary();

    const result = {
      items,
      summary,
      totalItems: Number(res.totalItems ?? items.length),
    };
    archiveLedgerCache.set(cacheKey, {
      fetchedAt: Date.now(),
      result: {
        items: items.map((item) => ({ ...item })),
        summary: { ...summary },
        totalItems: result.totalItems,
      },
    });
    return result;
  } catch (err: any) {
    console.warn('Exception getStoreCreditLedger:', err?.message || err);
    return {
      items: [],
      summary: emptyStoreCreditSummary(),
      totalItems: 0,
    };
  }
}

/**
 * Sinkronisasi arus kas bon toko: pada D1 pencatatan cash_flow dilakukan atomik di endpoint pembayaran.
 */
export async function syncUnrecordedStoreCreditPaymentsToCashFlow(): Promise<{ syncedCount: number }> {
  return { syncedCount: 0 };
}

export const syncStoreCreditPaymentsToCashFlow = syncUnrecordedStoreCreditPaymentsToCashFlow;

function resolveStoreCreditEffectiveTxDate(params: {
  transactionDate?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
}): string | undefined {
  const explicit = extractYmd(params.transactionDate);
  if (explicit) return explicit;
  const py = Number(params.periodYear);
  const pm = Number(params.periodMonth);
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
  return undefined;
}

/**
 * 3. Catat Pelunasan Bon Toko (Angsuran ke-n nominal bebas) & invalidasi cache `'flexible_credits'`
 */
export async function settleStoreCredit(
  payload: SettleStoreCreditPayload
): Promise<{
  success: boolean;
  paymentId?: string;
  receiptNumber?: string;
  installmentNumber?: number;
  isCycleClosed?: boolean;
  credit?: FlexibleCreditRecord;
  error?: string;
}> {
  try {
    const cleanCreditId = String(payload.creditId || '').trim();
    if (!payload.memberId && !cleanCreditId) {
      return { success: false, error: 'Pilih anggota yang akan melunasi bon.' };
    }

    const amount = Math.round(Number(payload.amount));
    if (!payload.settleFull && (Number.isNaN(amount) || amount <= 0)) {
      return { success: false, error: 'Nominal pelunasan harus lebih dari Rp 0.' };
    }

    const effectiveTxDate = resolveStoreCreditEffectiveTxDate({
      transactionDate: payload.transactionDate,
      periodYear: payload.periodYear,
      periodMonth: payload.periodMonth,
    });

    if (cleanCreditId && !payload.settleFull) {
      const paid = await payFlexibleCreditInstallment(cleanCreditId, {
        amount,
        transactionDate: effectiveTxDate,
        method: payload.paymentMethod || 'potong_gaji',
        ref: payload.referenceNo?.trim() || undefined,
        notes: payload.notes,
        recordCashFlow: payload.recordCashFlow,
      });
      clearStoreCreditArchiveCache();
      const matchedInst = paid.credit.installments.find(
        (inst) => inst.installment_number === paid.installmentNumber
      );
      return {
        success: true,
        paymentId: `${paid.credit.id}#${paid.installmentNumber}`,
        receiptNumber: matchedInst?.ref,
        installmentNumber: paid.installmentNumber,
        isCycleClosed: paid.isCycleClosed,
        credit: paid.credit,
      };
    }

    const res = await apiFetch<{
      success: boolean;
      paymentId?: string;
      receiptNumber?: string;
      installmentNumber?: number;
      isCycleClosed?: boolean;
      payment?: { id?: string; receipt_number?: string };
      credit?: Record<string, unknown>;
      flexible_credit?: Record<string, unknown>;
      error?: string;
    }>('/api/store-credit/payments', {
      method: 'POST',
      body: JSON.stringify({
        action: payload.settleFull ? 'settle_full' : 'settle',
        ...(cleanCreditId ? { credit_id: cleanCreditId } : {}),
        member_id: payload.memberId,
        sale_id: payload.saleId || undefined,
        amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
        payment_method: payload.paymentMethod || 'potong_gaji',
        receipt_number: payload.referenceNo?.trim() || undefined,
        notes: payload.notes,
        transaction_date: payload.transactionDate || effectiveTxDate || undefined,
        period_year: payload.periodYear ?? undefined,
        period_month: payload.periodMonth ?? undefined,
        ...(payload.recordCashFlow !== undefined
          ? { record_cash_flow: payload.recordCashFlow }
          : {}),
      }),
    });

    await invalidateMasterCache('flexible_credits');
    clearStoreCreditArchiveCache();

    const rawCredit = res.flexible_credit ?? res.credit;
    const normalizedCredit =
      rawCredit && typeof rawCredit === 'object'
        ? normalizeFlexibleCreditRecord(rawCredit)
        : undefined;

    return {
      success: true,
      paymentId: res.paymentId || res.payment?.id,
      receiptNumber: res.receiptNumber || res.payment?.receipt_number,
      installmentNumber: res.installmentNumber,
      isCycleClosed: res.isCycleClosed,
      credit: normalizedCredit,
    };
  } catch (err: any) {
    console.error('Error settleStoreCredit:', err);
    return { success: false, error: err?.message || 'Gagal menyimpan pelunasan bon toko.' };
  }
}

/**
 * 3B. Catat pembayaran Angsuran ke-n Bon Toko langsung ke Mesin 3 (`/api/flexible-credits/:id/installments`)
 */
export async function payStoreCreditInstallment(
  payload: PayStoreCreditInstallmentPayload
): Promise<PayStoreCreditInstallmentResult> {
  try {
    let targetCreditId = String(payload.creditId || '').trim();
    let targetCredit: FlexibleCreditRecord | null = null;

    if (!targetCreditId) {
      const cleanMemberId = String(payload.memberId || '').trim();
      if (!cleanMemberId) {
        return { success: false, error: 'ID siklus atau anggota wajib diisi.' };
      }
      const memberCredits = await getRealtimeMemberFlexibleCredits(
        cleanMemberId,
        'BON_TOKO'
      );
      targetCredit =
        memberCredits.find(
          (item) => item.status === 'ACTIVE' && item.remaining_balance > 0
        ) ?? null;
      if (!targetCredit) {
        return {
          success: false,
          error: 'Siklus Bon Toko aktif untuk anggota ini tidak ditemukan.',
        };
      }
      targetCreditId = targetCredit.id;
    }

    let cleanAmount = Math.round(Number(payload.amount));
    if (payload.settleFull && (!Number.isFinite(cleanAmount) || cleanAmount <= 0)) {
      if (targetCredit) {
        cleanAmount = targetCredit.remaining_balance;
      } else {
        const res = await apiFetch<{
          success: boolean;
          paymentId?: string;
          receiptNumber?: string;
          installmentNumber?: number;
          isCycleClosed?: boolean;
          cashFlowRecorded?: boolean;
          credit?: Record<string, unknown>;
          flexible_credit?: Record<string, unknown>;
        }>('/api/flexible-credits/installments', {
          method: 'POST',
          body: JSON.stringify({
            credit_id: targetCreditId,
            settle_full: true,
            transaction_date: resolveStoreCreditEffectiveTxDate({
              transactionDate: payload.transactionDate,
              periodYear: payload.periodYear,
              periodMonth: payload.periodMonth,
            }),
            method: payload.paymentMethod || 'potong_gaji',
            ref: payload.receiptNo?.trim() || undefined,
            notes: payload.notes?.trim() || undefined,
            ...(payload.recordCashFlow !== undefined
              ? { record_cash_flow: payload.recordCashFlow }
              : {}),
          }),
        });
        await invalidateMasterCache('flexible_credits');
    clearStoreCreditArchiveCache();
        const credit = normalizeFlexibleCreditRecord(res.flexible_credit ?? res.credit);
        return {
          success: true,
          creditId: credit.id || targetCreditId,
          paymentId: res.paymentId || `${credit.id}#${res.installmentNumber ?? credit.installment_count}`,
          receiptNumber: res.receiptNumber,
          installmentNumber: res.installmentNumber ?? credit.installment_count,
          isCycleClosed: Boolean(res.isCycleClosed ?? credit.status === 'PAID'),
          cashFlowRecorded: Boolean(res.cashFlowRecorded ?? false),
          credit,
        };
      }
    }

    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return { success: false, error: 'Nominal angsuran harus lebih besar dari Rp 0.' };
    }

    const effectiveTxDate = resolveStoreCreditEffectiveTxDate({
      transactionDate: payload.transactionDate,
      periodYear: payload.periodYear,
      periodMonth: payload.periodMonth,
    });

    const paid = await payFlexibleCreditInstallment(targetCreditId, {
      amount: cleanAmount,
      transactionDate: effectiveTxDate,
      method: payload.paymentMethod || 'potong_gaji',
      ref: payload.receiptNo?.trim() || undefined,
      notes: payload.notes?.trim() || undefined,
      recordCashFlow: payload.recordCashFlow,
    });
    clearStoreCreditArchiveCache();

    const matchedInst = paid.credit.installments.find(
      (inst) => inst.installment_number === paid.installmentNumber
    );

    return {
      success: true,
      creditId: paid.credit.id,
      paymentId: `${paid.credit.id}#${paid.installmentNumber}`,
      receiptNumber: matchedInst?.ref,
      installmentNumber: paid.installmentNumber,
      isCycleClosed: paid.isCycleClosed,
      cashFlowRecorded: paid.cashFlowRecorded,
      credit: paid.credit,
    };
  } catch (err: any) {
    console.error('Error payStoreCreditInstallment:', err);
    return {
      success: false,
      error: err?.message || 'Gagal memproses angsuran Bon Toko.',
    };
  }
}

/**
 * 3C. Membatalkan Angsuran ke-n Bon Toko & merekonsiliasi summary/cash_flow + invalidasi cache
 */
export async function cancelStoreCreditInstallment(
  payload: CancelStoreCreditInstallmentPayload
): Promise<CancelStoreCreditInstallmentResult> {
  try {
    const cleanCreditId = String(payload.creditId || '').trim();
    if (cleanCreditId) {
      const res = await cancelFlexibleCreditInstallment(cleanCreditId, {
        installmentNumber: payload.installmentNumber,
        ref: payload.ref,
      });
      clearStoreCreditArchiveCache();
      return {
        success: true,
        credit: res.credit,
        cancelledInstallment: res.cancelledInstallment,
        cashFlowAction: res.cashFlowAction,
      };
    }

    const cleanMemberId = String(payload.memberId || '').trim();
    if (!cleanMemberId) {
      return {
        success: false,
        error: 'creditId atau memberId wajib diisi untuk pembatalan angsuran.',
      };
    }

    const res = await apiFetch<{
      success: boolean;
      credit?: Record<string, unknown>;
      flexible_credit?: Record<string, unknown>;
      cancelledInstallment?: FlexibleCreditInstallmentEntry | null;
      cashFlowAction?: string | null;
    }>('/api/store-credit/payments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'cancel_installment',
        member_id: cleanMemberId,
        ...(payload.installmentNumber !== undefined
          ? { installment_number: payload.installmentNumber }
          : {}),
        ...(payload.ref ? { ref: payload.ref } : {}),
      }),
    });

    await invalidateMasterCache('flexible_credits');
    clearStoreCreditArchiveCache();

    const rawCredit = res.flexible_credit ?? res.credit;
    return {
      success: true,
      credit:
        rawCredit && typeof rawCredit === 'object'
          ? normalizeFlexibleCreditRecord(rawCredit)
          : undefined,
      cancelledInstallment: res.cancelledInstallment ?? null,
      cashFlowAction: res.cashFlowAction ?? null,
    };
  } catch (err: any) {
    const dataObj =
      err instanceof ApiError && err.data && typeof err.data === 'object'
        ? (err.data as Record<string, unknown>)
        : null;
    const errorCode =
      (typeof dataObj?.code === 'string' && dataObj.code) ||
      (err instanceof ApiError && err.code) ||
      undefined;
    return {
      success: false,
      error: err?.message || 'Gagal membatalkan angsuran Bon Toko.',
      errorCode,
    };
  }
}

/**
 * 4. Mengambil Sisa Utang Bon Aktif untuk Seorang Anggota Tertentu (real-time dari D1)
 */
export async function getMemberActiveDebt(memberId: string): Promise<number> {
  try {
    if (!memberId) return 0;

    const credits = await getRealtimeMemberFlexibleCredits(memberId, 'BON_TOKO');
    const active = credits.find((c) => c.status === 'ACTIVE');
    return Math.max(0, sanitizeNumber(active?.remaining_balance ?? 0));
  } catch (err) {
    console.warn('Error getMemberActiveDebt:', err);
    return 0;
  }
}

/**
 * 5. Mengambil daftar anggota yang masih memiliki sisa utang bon aktif (> 0) dari cache `'flexible_credits'`
 */
export async function getMembersWithDebt(): Promise<
  Array<{
    id: string;
    nama: string;
    nrp: string;
    debt: number;
    creditId?: string;
    dueDate?: string;
    isOverdue?: boolean;
  }>
> {
  try {
    const activeCredits = await getSyncedActiveFlexibleCredits({
      creditType: 'BON_TOKO',
    });

    return activeCredits
      .filter((c) => c.member_id && Math.round(sanitizeNumber(c.remaining_balance)) > 0)
      .map((c) => ({
        id: c.member_id,
        nama: c.member_nama || 'Anggota Tanpa Nama',
        nrp: c.member_nrp || '-',
        debt: Math.round(sanitizeNumber(c.remaining_balance)),
        creditId: c.id,
        dueDate: c.due_date,
        isOverdue: Boolean(c.is_overdue),
      }))
      .sort((a, b) => a.nama.localeCompare(b.nama, 'id-ID'));
  } catch (err) {
    console.warn('Error getMembersWithDebt:', err);
    return [];
  }
}

/**
 * 6. Ekspor Buku Besar Bon Toko ke File Excel (.xlsx) Siap Potong Gaji Dinas
 */
export async function exportStoreCreditToExcel(
  items: StoreCreditLedgerItem[],
  filterInfo?: {
    memberName?: string;
    startDate?: string;
    endDate?: string;
    statusLabel?: string;
  }
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SIMKOP - Sistem Informasi Manajemen Koperasi';
  workbook.lastModifiedBy = 'Admin Kasir Toko Retail';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('Buku Besar Bon Toko', {
    views: [{ showGridLines: true }]
  });

  // Judul Laporan & Info Header
  worksheet.mergeCells('A1:J1');
  const titleRow = worksheet.getCell('A1');
  titleRow.value = 'BUKU BESAR PEMBANTU PIUTANG BON TOKO (STORE CREDIT)';
  titleRow.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };

  worksheet.mergeCells('A2:J2');
  const subtitleRow = worksheet.getCell('A2');
  subtitleRow.value = 'Rekapitulasi Tagihan Belanja Bon Anggota Siap Potong Gaji Dinas Koperasi';
  subtitleRow.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF475569' } };
  subtitleRow.alignment = { horizontal: 'center', vertical: 'middle' };

  // Informasi Filter
  worksheet.getCell('A4').value = 'Filter Anggota:';
  worksheet.getCell('A4').font = { bold: true };
  worksheet.getCell('B4').value = filterInfo?.memberName || 'Semua Anggota';

  worksheet.getCell('A5').value = 'Periode:';
  worksheet.getCell('A5').font = { bold: true };
  const periodeText = (filterInfo?.startDate || filterInfo?.endDate)
    ? `${filterInfo?.startDate || 'Awal'} s/d ${filterInfo?.endDate || 'Sekarang'}`
    : 'Semua Periode';
  worksheet.getCell('B5').value = periodeText;

  worksheet.getCell('A6').value = 'Status Tagihan:';
  worksheet.getCell('A6').font = { bold: true };
  worksheet.getCell('B6').value = filterInfo?.statusLabel || 'Semua Status';

  worksheet.getCell('A7').value = 'Tanggal Unduh:';
  worksheet.getCell('A7').font = { bold: true };
  worksheet.getCell('B7').value = new Date().toLocaleString('id-ID');

  // Set Definisi Kolom Tabel
  worksheet.getRow(9).values = [
    'No',
    'Tanggal & Waktu',
    'NRP',
    'Nama Anggota',
    'Tanggal Lahir',
    'Jenis Mutasi',
    'No. Struk / Bukti',
    'Kasir / Petugas',
    'Tambah Utang (Debet)',
    'Pelunasan (Kredit)',
    'Sisa Saldo Utang',
    'Status'
  ];

  // Header Styling
  const headerRow = worksheet.getRow(9);
  headerRow.height = 26;
  headerRow.eachCell(cell => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF9F1239' } // Rose dark burgundy
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'thin' },
      right: { style: 'thin' }
    };
  });

  // Lebar Kolom
  worksheet.columns = [
    { key: 'no', width: 6 },
    { key: 'date', width: 20 },
    { key: 'nrp', width: 14 },
    { key: 'name', width: 26 },
    { key: 'tanggal_lahir', width: 22 },
    { key: 'type', width: 18 },
    { key: 'ref', width: 22 },
    { key: 'cashier', width: 20 },
    { key: 'debit', width: 18 },
    { key: 'credit', width: 18 },
    { key: 'debt', width: 20 },
    { key: 'status', width: 14 }
  ];

  let totalDebit = 0;
  let totalCredit = 0;
  let currentRowIdx = 10;

  items.forEach((item, index) => {
    totalDebit += item.debit;
    totalCredit += item.credit;

    const row = worksheet.getRow(currentRowIdx);
    row.values = [
      index + 1,
      new Date(item.date).toLocaleString('id-ID'),
      item.member_nrp,
      item.member_name,
      formatTanggalLahirWithAge(item.member_tanggal_lahir),
      item.source_type === 'sale' ? 'Belanja Bon POS' : 'Pelunasan Bon',
      item.reference_no,
      item.cashier_name || '-',
      item.debit > 0 ? item.debit : 0,
      item.credit > 0 ? item.credit : 0,
      item.running_debt,
      item.status === 'PAID' ? 'Lunas' : item.status === 'PARTIAL' ? 'Sebagian' : 'Belum Lunas'
    ];

    // Format per baris
    row.getCell(1).alignment = { horizontal: 'center' };
    row.getCell(2).alignment = { horizontal: 'center' };
    row.getCell(3).alignment = { horizontal: 'center' };
    row.getCell(5).alignment = { horizontal: 'center' };
    row.getCell(6).alignment = { horizontal: 'center' };
    row.getCell(7).alignment = { horizontal: 'center' };
    row.getCell(12).alignment = { horizontal: 'center' };

    // Currency formatting
    const numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';
    row.getCell(9).numFmt = numFmt;
    row.getCell(10).numFmt = numFmt;
    row.getCell(11).numFmt = numFmt;

    // Borders
    row.eachCell(cell => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      };
    });

    currentRowIdx++;
  });

  // Baris Total Akuntansi
  const summaryRow = worksheet.getRow(currentRowIdx);
  summaryRow.height = 24;
  summaryRow.getCell(8).value = 'TOTAL MUTASI:';
  summaryRow.getCell(8).font = { bold: true };
  summaryRow.getCell(8).alignment = { horizontal: 'right' };

  summaryRow.getCell(9).value = totalDebit;
  summaryRow.getCell(9).font = { bold: true, color: { argb: 'FF9F1239' } };
  summaryRow.getCell(9).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  summaryRow.getCell(10).value = totalCredit;
  summaryRow.getCell(10).font = { bold: true, color: { argb: 'FF065F46' } };
  summaryRow.getCell(10).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  const finalOutstandingDebt = Math.max(0, totalDebit - totalCredit);
  summaryRow.getCell(11).value = finalOutstandingDebt;
  summaryRow.getCell(11).font = { bold: true, color: { argb: 'FF0F172A' } };
  summaryRow.getCell(11).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  summaryRow.eachCell(cell => {
    cell.border = {
      top: { style: 'medium' },
      bottom: { style: 'double' }
    };
  });

  // Write buffer and download in browser
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const fileName = `Buku_Besar_Bon_Toko_${new Date().toISOString().slice(0, 10)}.xlsx`;
  a.download = fileName;
  a.click();
  window.URL.revokeObjectURL(url);
}

/**
 * 6B. Ekspor Rekap Tagihan Bon Toko Kolektif per Satker (.xlsx)
 */
export async function exportStoreCreditBillingBySatkerExcel(params: {
  items: StoreCreditLedgerItem[];
  activePlans: StoreCreditPlanWithSchedules[];
  selectedSatker: string;
  periodLabel?: string;
}): Promise<{ exportedCount: number; totalRemaining: number }> {
  const { items, activePlans, selectedSatker, periodLabel } = params;

  interface MemberBonBill {
    member_id: string;
    nomor_referensi: string;
    nrp: string;
    nama: string;
    satker: string;
    totalDebit: number;
    totalPaid: number;
    remaining: number;
    currentDue: number;
  }

  const memberBillMap = new Map<string, MemberBonBill>();

  for (const item of items) {
    if (!item.member_id) continue;
    const existing = memberBillMap.get(item.member_id) || {
      member_id: item.member_id,
      nomor_referensi: String(item.member_nomor_referensi || '-'),
      nrp: String(item.member_nrp || '-'),
      nama: String(item.member_name || 'Anggota'),
      satker: String(item.member_satker || '-').trim().toUpperCase() || '-',
      totalDebit: 0,
      totalPaid: 0,
      remaining: 0,
      currentDue: 0,
    };
    existing.totalDebit += Number(item.debit || 0);
    existing.totalPaid += Number(item.credit || 0);
    if (existing.nomor_referensi === '-' && item.member_nomor_referensi) {
      existing.nomor_referensi = item.member_nomor_referensi;
    }
    if (existing.satker === '-' && item.member_satker) {
      existing.satker = item.member_satker.trim().toUpperCase();
    }
    memberBillMap.set(item.member_id, existing);
  }

  const planByMemberId = new Map<string, StoreCreditPlanWithSchedules>();
  for (const plan of activePlans || []) {
    if (!plan.member_id) continue;
    if (!planByMemberId.has(plan.member_id)) {
      planByMemberId.set(plan.member_id, plan);
    }
    if (!memberBillMap.has(plan.member_id)) {
      const schedules = plan.schedules || [];
      const hasFlexibleTotals =
        plan.total_principal_accumulated !== undefined ||
        plan.remaining_balance !== undefined;
      const totalPlanDebt = hasFlexibleTotals
        ? sanitizeNumber(
            plan.total_principal_accumulated,
            sanitizeNumber(plan.total_consolidated_debt)
          )
        : schedules.length > 0
          ? schedules.reduce((acc, s) => acc + Number(s.target_amount || 0), 0)
          : Number(plan.total_consolidated_debt || 0);
      const totalPlanPaid = hasFlexibleTotals
        ? sanitizeNumber(
            plan.total_paid,
            Math.max(0, totalPlanDebt - sanitizeNumber(plan.remaining_balance))
          )
        : schedules.length > 0
          ? schedules.reduce((acc, s) => acc + Number(s.paid_amount || 0), 0)
          : 0;
      const planRemaining =
        plan.remaining_balance !== undefined
          ? Math.max(0, sanitizeNumber(plan.remaining_balance))
          : Math.max(0, totalPlanDebt - totalPlanPaid);

      memberBillMap.set(plan.member_id, {
        member_id: plan.member_id,
        nomor_referensi: String(plan.anggota?.nomor_referensi || '-'),
        nrp: String(plan.anggota?.nrp || '-'),
        nama: String(plan.anggota?.nama || 'Anggota'),
        satker: String(plan.anggota?.satker || '-').trim().toUpperCase() || '-',
        totalDebit: totalPlanDebt,
        totalPaid: totalPlanPaid,
        remaining: planRemaining,
        currentDue: 0,
      });
    }
  }

  const rows: MemberBonBill[] = [];
  for (const entry of memberBillMap.values()) {
    const plan = planByMemberId.get(entry.member_id);
    if (plan?.remaining_balance !== undefined) {
      entry.remaining = Math.max(0, sanitizeNumber(plan.remaining_balance));
    } else {
      entry.remaining = Math.max(0, entry.totalDebit - entry.totalPaid);
    }

    if (plan && (plan.schedules || []).length > 0) {
      const unpaidSchedule = (plan.schedules || []).find(
        (s) => s.status !== 'paid' && Number(s.target_amount || 0) > Number(s.paid_amount || 0)
      );
      if (unpaidSchedule) {
        entry.currentDue = Math.max(
          0,
          Number(unpaidSchedule.target_amount || 0) - Number(unpaidSchedule.paid_amount || 0)
        );
      } else {
        entry.currentDue = entry.remaining;
      }
    } else {
      entry.currentDue = entry.remaining;
    }

    if (entry.totalDebit > 0 || entry.remaining > 0 || entry.currentDue > 0) {
      rows.push(entry);
    }
  }

  rows.sort((a, b) => a.nama.localeCompare(b.nama, 'id-ID'));

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SIMKOP';
  workbook.created = new Date();

  const satkerSlug = getSatkerFileSlug(selectedSatker);
  const satkerLabel =
    selectedSatker === SATKER_ALL
      ? 'Semua Satker'
      : selectedSatker === SATKER_UNASSIGNED
      ? 'Belum Diisi Satker'
      : selectedSatker;
  const effectivePeriod = periodLabel || new Date().toISOString().slice(0, 7);

  const ws = workbook.addWorksheet(`Tagihan Bon ${satkerSlug}`.slice(0, 31), {
    views: [{ showGridLines: true }],
  });

  ws.mergeCells('A1:I1');
  const titleCell = ws.getCell('A1');
  titleCell.value = 'REKAP TAGIHAN BON TOKO ANGGOTA PER SATKER';
  titleCell.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells('A2:I2');
  const subCell = ws.getCell('A2');
  subCell.value = `Satker: ${satkerLabel} | Periode: ${effectivePeriod}`;
  subCell.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.alignment = { horizontal: 'center', vertical: 'middle' };

  const headerRow = ws.getRow(4);
  headerRow.values = [
    'No',
    'No. Ref',
    'NRP',
    'Nama Anggota',
    'Satker',
    'Total Belanja Bon',
    'Sudah Terbayar',
    'Sisa Tagihan Bon',
    'Tagihan Periode Ini',
  ];
  headerRow.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBE123C' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });

  let sumDebit = 0;
  let sumPaid = 0;
  let sumRemaining = 0;
  let sumCurrentDue = 0;

  rows.forEach((row, idx) => {
    sumDebit += row.totalDebit;
    sumPaid += row.totalPaid;
    sumRemaining += row.remaining;
    sumCurrentDue += row.currentDue;

    const excelRow = ws.addRow([
      idx + 1,
      row.nomor_referensi,
      row.nrp,
      row.nama,
      row.satker,
      row.totalDebit,
      row.totalPaid,
      row.remaining,
      row.currentDue,
    ]);
    excelRow.getCell(2).numFmt = '@';
    excelRow.getCell(3).numFmt = '@';
    excelRow.getCell(6).numFmt = '#,##0';
    excelRow.getCell(7).numFmt = '#,##0';
    excelRow.getCell(8).numFmt = '#,##0';
    excelRow.getCell(9).numFmt = '#,##0';
  });

  const totalRow = ws.addRow([
    '',
    '',
    '',
    'TOTAL',
    `${rows.length} Anggota`,
    sumDebit,
    sumPaid,
    sumRemaining,
    sumCurrentDue,
  ]);
  totalRow.font = { name: 'Arial', size: 10, bold: true };
  totalRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF64748B' } },
      bottom: { style: 'double', color: { argb: 'FF64748B' } },
    };
  });
  totalRow.getCell(6).numFmt = '#,##0';
  totalRow.getCell(7).numFmt = '#,##0';
  totalRow.getCell(8).numFmt = '#,##0';
  totalRow.getCell(9).numFmt = '#,##0';

  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 16;
  ws.getColumn(4).width = 30;
  ws.getColumn(5).width = 18;
  ws.getColumn(6).width = 20;
  ws.getColumn(7).width = 20;
  ws.getColumn(8).width = 20;
  ws.getColumn(9).width = 22;

  const safePeriod = String(effectivePeriod).replace(/[^A-Za-z0-9_-]+/g, '-');
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Tagihan-Bon-Toko-${satkerSlug}-${safePeriod}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.parentNode?.removeChild(a);
  window.URL.revokeObjectURL(url);

  return { exportedCount: rows.length, totalRemaining: sumRemaining };
}

/**
 * 7. Mengambil Ringkasan Sisa Saldo Bon Belum Lunas Anggota secara real-time dari Mesin 3 (`BON_TOKO`)
 */
export async function getMemberUnpaidStoreCreditSummary(
  memberId: string
): Promise<MemberStoreCreditSummary> {
  try {
    if (!memberId) {
      return {
        unpaidBalance: 0,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 0,
        due_date: null,
        is_overdue: false,
        addition_count: 0,
        installment_count: 0,
        activeCredit: null,
      };
    }

    const credits = await getRealtimeMemberFlexibleCredits(memberId, 'BON_TOKO');
    const activeCredit = credits.find((c) => c.status === 'ACTIVE') ?? null;

    if (!activeCredit) {
      return {
        unpaidBalance: 0,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 0,
        due_date: null,
        is_overdue: false,
        addition_count: 0,
        installment_count: 0,
        activeCredit: null,
      };
    }

    const unpaidBalance = Math.max(0, sanitizeNumber(activeCredit.remaining_balance));
    return {
      unpaidBalance,
      activePlan: mapFlexibleCreditToStoreCreditPlan(activeCredit),
      existingTenor: 1,
      existingMonthlyInstallment: unpaidBalance,
      due_date: activeCredit.due_date,
      is_overdue: Boolean(activeCredit.is_overdue),
      addition_count: activeCredit.addition_count,
      installment_count: activeCredit.installment_count,
      activeCredit,
    };
  } catch (err) {
    console.warn('Error getMemberUnpaidStoreCreditSummary:', err);
    return {
      unpaidBalance: 0,
      activePlan: null,
      existingTenor: 1,
      existingMonthlyInstallment: 0,
      due_date: null,
      is_overdue: false,
      addition_count: 0,
      installment_count: 0,
      activeCredit: null,
    };
  }
}

/**
 * 8. Buat Rencana Angsuran Bon Toko Baru atau Ambil Alih (Takeover) Rencana Aktif Sebelumnya
 * Pada arsitektur Mesin 3 D1, akumulasi siklus Bon Toko dijalankan atomik oleh POST /api/pos/checkout.
 */
export async function createOrTakeoverStoreCreditPlan(
  _payload: CreateStoreCreditPlanPayload
): Promise<{ success: boolean; planId?: string; plan?: StoreCreditPlanWithSchedules; error?: string }> {
  return {
    success: false,
    error: 'Pembuatan atau akumulasi Bon Toko dijalankan atomik saat checkout POS (/api/pos/checkout).',
  };
}

/**
 * 9. Mengambil Seluruh Siklus Aktif Bon Toko dari cache lokal `'flexible_credits'` (`BON_TOKO`)
 */
export async function getActiveStoreCreditPlans(): Promise<StoreCreditPlanWithSchedules[]> {
  try {
    const activeCredits = await getSyncedActiveFlexibleCredits({
      creditType: 'BON_TOKO',
    });

    return activeCredits
      .map((credit) => mapFlexibleCreditToStoreCreditPlan(credit))
      .sort((a, b) =>
        String(a.due_date || '').localeCompare(String(b.due_date || ''))
      );
  } catch (err) {
    console.warn('Error getActiveStoreCreditPlans:', err);
    return [];
  }
}

/**
 * 10. Pelunasan Siklus / Angsuran ke-n Bon Toko (kompatibel dengan caller lama & Mesin 3)
 */
export async function payStoreCreditSchedule(
  payload: PayStoreCreditSchedulePayload
): Promise<{
  success: boolean;
  scheduleId?: string;
  paymentId?: string;
  installmentNumber?: number;
  isCycleClosed?: boolean;
  credit?: FlexibleCreditRecord;
  error?: string;
}> {
  try {
    const targetCreditId = String(payload.creditId || payload.scheduleId || '').trim();
    if (!targetCreditId) {
      return { success: false, error: 'ID jadwal / siklus angsuran wajib diisi.' };
    }
    const payAmount = Math.round(Number(payload.amount));
    if (Number.isNaN(payAmount) || payAmount <= 0) {
      return { success: false, error: 'Nominal pembayaran harus lebih dari 0.' };
    }

    const effectiveTxDate = resolveStoreCreditEffectiveTxDate({
      transactionDate: payload.transactionDate,
      periodYear: payload.periodYear,
      periodMonth: payload.periodMonth,
    });

    if (payload.creditId) {
      const paid = await payFlexibleCreditInstallment(targetCreditId, {
        amount: payAmount,
        transactionDate: effectiveTxDate,
        method: payload.paymentMethod || 'potong_gaji',
        ref: payload.receiptNo?.trim() || undefined,
        notes: payload.notes,
      });
      return {
        success: true,
        scheduleId: payload.scheduleId || paid.credit.id,
        paymentId: `${paid.credit.id}#${paid.installmentNumber}`,
        installmentNumber: paid.installmentNumber,
        isCycleClosed: paid.isCycleClosed,
        credit: paid.credit,
      };
    }

    const res = await apiFetch<{
      success: boolean;
      scheduleId?: string;
      paymentId?: string;
      installmentNumber?: number;
      isCycleClosed?: boolean;
      payment?: { id?: string };
      credit?: Record<string, unknown>;
      flexible_credit?: Record<string, unknown>;
      error?: string;
    }>('/api/store-credit/payments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay_schedule',
        schedule_id: payload.scheduleId,
        credit_id: payload.scheduleId,
        amount: payAmount,
        payment_method: payload.paymentMethod || 'potong_gaji',
        receipt_number: payload.receiptNo?.trim() || undefined,
        notes: payload.notes,
        ...(effectiveTxDate ? { transaction_date: effectiveTxDate } : {}),
        ...(payload.periodYear !== undefined && payload.periodYear !== null
          ? { period_year: payload.periodYear }
          : {}),
        ...(payload.periodMonth !== undefined && payload.periodMonth !== null
          ? { period_month: payload.periodMonth }
          : {}),
      }),
    });

    await invalidateMasterCache('flexible_credits');
    clearStoreCreditArchiveCache();

    const rawCredit = res.flexible_credit ?? res.credit;
    return {
      success: true,
      scheduleId: res.scheduleId || payload.scheduleId,
      paymentId: res.paymentId || res.payment?.id,
      installmentNumber: res.installmentNumber,
      isCycleClosed: res.isCycleClosed,
      credit:
        rawCredit && typeof rawCredit === 'object'
          ? normalizeFlexibleCreditRecord(rawCredit)
          : undefined,
    };
  } catch (err: any) {
    console.error('Error payStoreCreditSchedule:', err);
    return {
      success: false,
      error: err?.message || 'Gagal memproses pembayaran angsuran bon toko.',
    };
  }
}

/**
 * 11. Mengambil peta sisa tagihan Bon Toko belum lunas per member_id (Record<member_id, number>).
 */
export async function getActiveStoreCreditByMember(
  asOfDate?: string
): Promise<Record<string, number>> {
  try {
    const cleanAsOf = extractYmd(asOfDate);

    if (!cleanAsOf) {
      const activeCredits = await getSyncedActiveFlexibleCredits({
        creditType: 'BON_TOKO',
      });
      const result: Record<string, number> = {};
      for (const credit of activeCredits) {
        if (!credit.member_id) continue;
        const rem = Math.round(sanitizeNumber(credit.remaining_balance));
        if (rem > 0) {
          result[credit.member_id] = (result[credit.member_id] || 0) + rem;
        }
      }
      return result;
    }

    const allCredits = await getFlexibleCreditsList({
      creditType: 'BON_TOKO',
      status: 'ALL',
    });

    const memberCreditMap = new Map<string, number>();
    for (const credit of allCredits) {
      if (!credit.member_id) continue;
      let cycleAdded = 0;
      for (const add of credit.additions ?? []) {
        const addDate = extractYmd(add.date);
        if (!addDate || addDate <= cleanAsOf) {
          cycleAdded += sanitizeNumber(add.amount);
        }
      }
      let cyclePaid = 0;
      for (const inst of credit.installments ?? []) {
        const instDate = extractYmd(inst.date);
        if (!instDate || instDate <= cleanAsOf) {
          cyclePaid += sanitizeNumber(inst.amount);
        }
      }
      const delta = Math.max(0, cycleAdded - cyclePaid);
      if (delta > 0) {
        memberCreditMap.set(
          credit.member_id,
          (memberCreditMap.get(credit.member_id) || 0) + delta
        );
      }
    }

    const result: Record<string, number> = {};
    for (const [mId, remaining] of memberCreditMap.entries()) {
      const rounded = Math.round(remaining);
      if (rounded > 0) {
        result[mId] = rounded;
      }
    }
    return result;
  } catch (err) {
    console.warn('Error getActiveStoreCreditByMember:', err);
    return {};
  }
}

/**
 * 12. Mengeksekusi pelunasan otomatis piutang Bon Toko dari pemotongan jatah SHU anggota.
 */
export async function applyStoreCreditShuOffset(
  offsets: Array<{ memberId: string; amount: number }>,
  effectiveDate: string,
  fiscalYear: number
): Promise<{
  settledMembersCount: number;
  totalOffsetAmount: number;
  settledSchedulesCount: number;
  errors: string[];
}> {
  const validOffsets = (offsets || [])
    .map((item) => ({
      memberId: String(item?.memberId || '').trim(),
      amount: Math.round(Number(item?.amount) || 0),
    }))
    .filter((item) => Boolean(item.memberId) && item.amount > 0);

  if (validOffsets.length === 0) {
    return {
      settledMembersCount: 0,
      totalOffsetAmount: 0,
      settledSchedulesCount: 0,
      errors: [],
    };
  }

  const effectiveTxDate = extractYmd(effectiveDate) || `${fiscalYear}-12-31`;
  const derivedYm = extractYearMonthFromDate(effectiveTxDate);
  const effectivePeriodYear = derivedYm?.year ?? fiscalYear;
  const effectivePeriodMonth = derivedYm?.month ?? 12;

  let settledMembersCount = 0;
  let totalOffsetAmount = 0;
  let settledSchedulesCount = 0;
  const errors: string[] = [];

  for (const offset of validOffsets) {
    try {
      const res = await apiFetch<{ success: boolean; payments?: any[] }>(
        '/api/store-credit/payments',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'settle',
            member_id: offset.memberId,
            amount: offset.amount,
            payment_method: 'kompensasi_potong_shu',
            notes: `Kompensasi Potong SHU Tahun Buku ${fiscalYear}`,
            transaction_date: effectiveTxDate,
            period_year: effectivePeriodYear,
            period_month: effectivePeriodMonth,
          }),
        }
      );

      settledMembersCount += 1;
      totalOffsetAmount += offset.amount;
      settledSchedulesCount += Array.isArray(res.payments) ? res.payments.length : 1;
    } catch (err: any) {
      errors.push(
        `Gagal memproses kompensasi bon anggota ${offset.memberId}: ${err?.message || String(err)}`
      );
    }
  }

  if (settledMembersCount > 0) {
    await invalidateMasterCache('flexible_credits');
    clearStoreCreditArchiveCache();
  }

  return {
    settledMembersCount,
    totalOffsetAmount,
    settledSchedulesCount,
    errors,
  };
}

