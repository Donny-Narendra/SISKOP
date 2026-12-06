import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import { formatTanggalLahirWithAge } from '../utils/dateUtils';
import {
  getEffectivePeriodDateIso,
  extractYearMonthFromDate,
} from '../utils/depositCashFlowFormat';
import { getSatkerFileSlug, SATKER_ALL, SATKER_UNASSIGNED } from '../utils/satkerHelper';

export interface StoreCreditSummary {
  totalCreditSales: number;   // Total Belanja Bon Kumulatif
  totalPaid: number;          // Realisasi Pelunasan Masuk
  outstandingDebt: number;    // Sisa Piutang Bon Belum Lunas
  activeDebtorCount: number;  // Anggota Berutang Aktif
  totalTransactions: number;  // Total Transaksi Mutasi
}

export interface StoreCreditLedgerItem {
  id: string;
  source_type: 'sale' | 'payment';
  date: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  member_satker?: string | null;
  member_nomor_referensi?: string | null;
  member_tanggal_lahir?: string | null;
  reference_no: string;      // No. Struk POS (INV-...) atau No. Kwitansi (BYR-...)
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
  parent_invoice_no?: string; // Referensi struk POS induk (INV-...) untuk baris pelunasan
  period_number?: number;     // Nomor periode angsuran (mis. 1, 2, 3) bila terdeteksi
  transaction_date?: string | null;
  period_year?: number | null;
  period_month?: number | null;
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
  saleId?: string | null;
  amount: number;
  paymentMethod: 'potong_gaji' | 'tunai' | 'transfer';
  referenceNo?: string;
  notes?: string;
  receivedBy?: string | null;
  transactionDate?: string | null;
  periodYear?: number | null;
  periodMonth?: number | null;
}

export interface StoreCreditInstallmentPlan {
  id: string;
  member_id: string;
  latest_sale_id?: string | null;
  previous_unpaid_balance: number;
  new_credit_amount: number;
  total_consolidated_debt: number;
  tenor_months: number;
  monthly_installment: number;
  status: 'active' | 'superseded' | 'paid_off';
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
  amount: number;
  paymentMethod?: 'potong_gaji' | 'tunai' | 'transfer';
  receiptNo?: string;
  notes?: string;
  receivedBy?: string | null;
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
 * 1. Mengambil ringkasan metrik global Piutang Bon Toko
 */
export async function getStoreCreditSummary(): Promise<StoreCreditSummary> {
  try {
    const res = await apiFetch<{ summary?: StoreCreditSummary }>('/api/store-credit', {
      method: 'GET',
    });

    if (res.summary) {
      return {
        totalCreditSales: sanitizeNumber(res.summary.totalCreditSales),
        totalPaid: sanitizeNumber(res.summary.totalPaid),
        outstandingDebt: sanitizeNumber(res.summary.outstandingDebt),
        activeDebtorCount: sanitizeNumber(res.summary.activeDebtorCount),
        totalTransactions: sanitizeNumber(res.summary.totalTransactions),
      };
    }

    return emptyStoreCreditSummary();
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
  filters?: StoreCreditFilter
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
    const res = await apiFetch<{
      ledger?: StoreCreditLedgerItem[];
      summary?: StoreCreditSummary;
      totalItems?: number;
    }>(`/api/store-credit${qs ? `?${qs}` : ''}`, { method: 'GET' });

    const items = Array.isArray(res.ledger) ? res.ledger : [];
    const summary: StoreCreditSummary = res.summary
      ? {
          totalCreditSales: sanitizeNumber(res.summary.totalCreditSales),
          totalPaid: sanitizeNumber(res.summary.totalPaid),
          outstandingDebt: sanitizeNumber(res.summary.outstandingDebt),
          activeDebtorCount: sanitizeNumber(res.summary.activeDebtorCount),
          totalTransactions: sanitizeNumber(res.summary.totalTransactions),
        }
      : emptyStoreCreditSummary();

    return {
      items,
      summary,
      totalItems: Number(res.totalItems ?? items.length),
    };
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

/**
 * 3. Catat Pelunasan Bon Toko (Bayar Tunai Kasir / Potong Gaji)
 */
export async function settleStoreCredit(
  payload: SettleStoreCreditPayload
): Promise<{ success: boolean; paymentId?: string; error?: string }> {
  try {
    if (!payload.memberId) {
      return { success: false, error: 'Pilih anggota yang akan melunasi bon.' };
    }

    const amount = Number(payload.amount);
    if (isNaN(amount) || amount <= 0) {
      return { success: false, error: 'Nominal pelunasan harus lebih dari Rp 0.' };
    }

    const res = await apiFetch<{
      success: boolean;
      paymentId?: string;
      payment?: { id?: string };
      error?: string;
    }>('/api/store-credit/payments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'settle',
        member_id: payload.memberId,
        sale_id: payload.saleId || undefined,
        amount,
        payment_method: payload.paymentMethod || 'potong_gaji',
        receipt_number: payload.referenceNo?.trim() || undefined,
        notes: payload.notes,
        transaction_date: payload.transactionDate || undefined,
        period_year: payload.periodYear ?? undefined,
        period_month: payload.periodMonth ?? undefined,
      }),
    });

    return {
      success: true,
      paymentId: res.paymentId || res.payment?.id,
    };
  } catch (err: any) {
    console.error('Error settleStoreCredit:', err);
    return { success: false, error: err?.message || 'Gagal menyimpan pelunasan bon toko.' };
  }
}

/**
 * 4. Mengambil Sisa Utang Bon Aktif untuk Seorang Anggota Tertentu
 */
export async function getMemberActiveDebt(memberId: string): Promise<number> {
  try {
    if (!memberId) return 0;

    const res = await apiFetch<{ unpaidBalance?: number }>(
      `/api/store-credit?mode=member-summary&member_id=${encodeURIComponent(memberId)}`,
      { method: 'GET' }
    );

    return Math.max(0, sanitizeNumber(res.unpaidBalance));
  } catch (err) {
    console.warn('Error getMemberActiveDebt:', err);
    return 0;
  }
}

/**
 * 5. Mengambil daftar anggota yang masih memiliki sisa utang bon aktif (> 0)
 */
export async function getMembersWithDebt(): Promise<{ id: string; nama: string; nrp: string; debt: number }[]> {
  try {
    const res = await apiFetch<{ ledger?: StoreCreditLedgerItem[] }>('/api/store-credit', {
      method: 'GET',
    });

    const memberDebtMap = new Map<string, { id: string; nama: string; nrp: string; debt: number }>();
    for (const item of res.ledger ?? []) {
      if (!item.member_id) continue;
      const cur = memberDebtMap.get(item.member_id) || {
        id: item.member_id,
        nama: item.member_name || 'Anggota Tanpa Nama',
        nrp: item.member_nrp || '-',
        debt: 0,
      };
      cur.debt += sanitizeNumber(item.debit) - sanitizeNumber(item.credit);
      memberDebtMap.set(item.member_id, cur);
    }

    return Array.from(memberDebtMap.values())
      .filter((m) => Math.round(m.debt) > 0)
      .map((m) => ({ ...m, debt: Math.round(m.debt) }))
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
      const totalPlanDebt =
        schedules.length > 0
          ? schedules.reduce((acc, s) => acc + Number(s.target_amount || 0), 0)
          : Number(plan.total_consolidated_debt || 0);
      const totalPlanPaid =
        schedules.length > 0
          ? schedules.reduce((acc, s) => acc + Number(s.paid_amount || 0), 0)
          : 0;
      memberBillMap.set(plan.member_id, {
        member_id: plan.member_id,
        nomor_referensi: String(plan.anggota?.nomor_referensi || '-'),
        nrp: String(plan.anggota?.nrp || '-'),
        nama: String(plan.anggota?.nama || 'Anggota'),
        satker: String(plan.anggota?.satker || '-').trim().toUpperCase() || '-',
        totalDebit: totalPlanDebt,
        totalPaid: totalPlanPaid,
        remaining: Math.max(0, totalPlanDebt - totalPlanPaid),
        currentDue: 0,
      });
    }
  }

  const rows: MemberBonBill[] = [];
  for (const entry of memberBillMap.values()) {
    entry.remaining = Math.max(0, entry.totalDebit - entry.totalPaid);
    const plan = planByMemberId.get(entry.member_id);
    if (plan) {
      const unpaidSchedule = (plan.schedules || []).find(
        (s) => s.status !== 'paid' && Number(s.target_amount || 0) > Number(s.paid_amount || 0)
      );
      if (unpaidSchedule) {
        entry.currentDue = Math.max(
          0,
          Number(unpaidSchedule.target_amount || 0) - Number(unpaidSchedule.paid_amount || 0)
        );
      } else {
        entry.currentDue = Math.min(Number(plan.monthly_installment || 0), entry.remaining);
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
 * 7. Mengambil Ringkasan Sisa Saldo Bon Belum Lunas Anggota & Tenor Aktif
 * (Digunakan oleh kasir POS sebelum checkout untuk mencegah double-counting)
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
      };
    }

    const res = await apiFetch<MemberStoreCreditSummary>(
      `/api/store-credit?mode=member-summary&member_id=${encodeURIComponent(memberId)}`,
      { method: 'GET' }
    );

    return {
      unpaidBalance: sanitizeNumber(res.unpaidBalance),
      activePlan: res.activePlan ?? null,
      existingTenor: Math.max(1, sanitizeNumber(res.existingTenor, 1)),
      existingMonthlyInstallment: sanitizeNumber(res.existingMonthlyInstallment),
    };
  } catch (err) {
    console.warn('Error getMemberUnpaidStoreCreditSummary:', err);
    return {
      unpaidBalance: 0,
      activePlan: null,
      existingTenor: 1,
      existingMonthlyInstallment: 0,
    };
  }
}

/**
 * 8. Buat Rencana Angsuran Bon Toko Baru atau Ambil Alih (Takeover) Rencana Aktif Sebelumnya
 * Pada arsitektur D1, pembuatan / takeover rencana tenor dilakukan atomik oleh POST /api/pos/checkout.
 */
export async function createOrTakeoverStoreCreditPlan(
  _payload: CreateStoreCreditPlanPayload
): Promise<{ success: boolean; planId?: string; plan?: StoreCreditPlanWithSchedules; error?: string }> {
  return {
    success: false,
    error: 'Pembuatan atau takeover rencana bon toko dijalankan atomik saat checkout POS (/api/pos/checkout).',
  };
}

/**
 * 9. Mengambil Seluruh Rencana Angsuran Bon Toko yang Berstatus Aktif
 */
export async function getActiveStoreCreditPlans(): Promise<StoreCreditPlanWithSchedules[]> {
  try {
    const res = await apiFetch<{ plans?: StoreCreditPlanWithSchedules[] }>(
      '/api/store-credit?plan_status=active',
      { method: 'GET' }
    );

    return (res.plans ?? []).map((p) => ({
      ...p,
      schedules: [...(p.schedules || [])].sort(
        (a, b) => (a.period_number || 0) - (b.period_number || 0)
      ),
    }));
  } catch (err) {
    console.warn('Error getActiveStoreCreditPlans:', err);
    return [];
  }
}

/**
 * 10. Pelunasan Jadwal Angsuran Bon Toko
 */
export async function payStoreCreditSchedule(
  payload: PayStoreCreditSchedulePayload
): Promise<{ success: boolean; scheduleId?: string; paymentId?: string; error?: string }> {
  try {
    if (!payload.scheduleId) {
      return { success: false, error: 'ID jadwal angsuran wajib diisi.' };
    }
    const payAmount = Number(payload.amount);
    if (isNaN(payAmount) || payAmount <= 0) {
      return { success: false, error: 'Nominal pembayaran harus lebih dari 0.' };
    }

    const res = await apiFetch<{
      success: boolean;
      scheduleId?: string;
      paymentId?: string;
      payment?: { id?: string };
      error?: string;
    }>('/api/store-credit/payments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay_schedule',
        schedule_id: payload.scheduleId,
        amount: payAmount,
        payment_method: payload.paymentMethod || 'potong_gaji',
        receipt_number: payload.receiptNo?.trim() || undefined,
        notes: payload.notes,
      }),
    });

    return {
      success: true,
      scheduleId: res.scheduleId || payload.scheduleId,
      paymentId: res.paymentId || res.payment?.id,
    };
  } catch (err: any) {
    console.error('Error payStoreCreditSchedule:', err);
    return {
      success: false,
      error: err?.message || 'Gagal memproses pembayaran jadwal angsuran bon toko.',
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
    const params = new URLSearchParams();
    if (cleanAsOf) params.set('end_date', cleanAsOf);
    const qs = params.toString();

    const res = await apiFetch<{ ledger?: StoreCreditLedgerItem[] }>(
      `/api/store-credit${qs ? `?${qs}` : ''}`,
      { method: 'GET' }
    );

    const memberCreditMap = new Map<string, number>();
    for (const item of res.ledger ?? []) {
      if (!item.member_id) continue;
      const delta = sanitizeNumber(item.debit) - sanitizeNumber(item.credit);
      memberCreditMap.set(
        item.member_id,
        (memberCreditMap.get(item.member_id) || 0) + delta
      );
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

  return {
    settledMembersCount,
    totalOffsetAmount,
    settledSchedulesCount,
    errors,
  };
}

