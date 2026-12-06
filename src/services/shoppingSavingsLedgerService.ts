import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';

export interface ShoppingSavingsSummary {
  totalDeposit: number;
  totalWithdrawal: number;
  currentBalance: number;
  activeMemberCount: number;
  totalTransactions: number;
}

export interface ShoppingLedgerItem {
  id: string;
  member_deposit_id: string;
  transaction_date: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  transaction_type: 'deposit' | 'withdrawal';
  amount: number;
  debit: number; // Masuk (deposit)
  credit: number; // Keluar (withdrawal)
  running_balance: number; // Saldo berjalan
  member_running_balance: number; // Saldo spesifik anggota terkait saat mutasi terjadi
  reference_no: string;
  description: string;
  notes?: string;
  payment_method?: string;
  cashier_id?: string;
  cashier_name?: string;
  created_at: string;
  is_pos_sale: boolean;
}

export interface ShoppingLedgerFilter {
  memberId?: string;
  startDate?: string;
  endDate?: string;
  transactionType?: 'all' | 'deposit' | 'withdrawal';
  searchQuery?: string;
}

export interface SaleDetailItem {
  id: string;
  product_id?: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
}

export interface SaleDetail {
  id: string;
  sale_number: string;
  created_at: string;
  cashier_name: string;
  member_name: string;
  member_nrp?: string;
  subtotal: number;
  discount: number;
  total_amount: number;
  paid_amount: number;
  paid_cash: number;
  paid_deposit: number;
  paid_credit: number;
  payment_scheme: string;
  items: SaleDetailItem[];
}

export const sanitizeNumber = (val: any, fallback = 0): number => {
  const num = Number(val);
  return isNaN(num) ? fallback : num;
};

/**
 * Mengambil daftar ID deposit_types untuk kategori Simpanan Belanja.
 */
export async function getBelanjaDepositTypeIds(): Promise<string[]> {
  try {
    const response = await apiFetch<{ depositTypeIds?: string[] }>(
      '/api/reports/shopping-savings-ledger?mode=types'
    );
    return Array.isArray(response?.depositTypeIds) ? response.depositTypeIds : [];
  } catch (err: any) {
    console.warn('Exception getBelanjaDepositTypeIds:', err?.message || err);
    return [];
  }
}

/**
 * Sinkronkan penjualan kasir yang belum tercatat di deposit_transactions (backfill orphan sales)
 */
export async function syncOrphanSalesToDepositLedger(): Promise<void> {
  try {
    await apiFetch('/api/reports/shopping-savings-ledger', {
      method: 'POST',
      body: JSON.stringify({ action: 'sync_orphan_sales' }),
    });
  } catch (err: any) {
    console.warn('Exception syncOrphanSalesToDepositLedger:', err?.message || err);
  }
}

/**
 * 1. Mengambil ringkasan statistik Simpanan Belanja Koperasi
 */
export async function getShoppingSavingsSummary(): Promise<ShoppingSavingsSummary> {
  const emptySummary: ShoppingSavingsSummary = {
    totalDeposit: 0,
    totalWithdrawal: 0,
    currentBalance: 0,
    activeMemberCount: 0,
    totalTransactions: 0
  };

  try {
    await syncOrphanSalesToDepositLedger();

    const response = await apiFetch<{ summary?: Partial<ShoppingSavingsSummary> }>(
      '/api/reports/shopping-savings-ledger?mode=ledger'
    );

    if (!response?.summary) {
      return emptySummary;
    }

    return {
      totalDeposit: sanitizeNumber(response.summary.totalDeposit, 0),
      totalWithdrawal: sanitizeNumber(response.summary.totalWithdrawal, 0),
      currentBalance: sanitizeNumber(response.summary.currentBalance, 0),
      activeMemberCount: sanitizeNumber(response.summary.activeMemberCount, 0),
      totalTransactions: sanitizeNumber(response.summary.totalTransactions, 0)
    };
  } catch (err: any) {
    console.warn('Exception getShoppingSavingsSummary:', err?.message || err);
    return emptySummary;
  }
}

/**
 * 2. Mengambil Buku Besar / Mutasi Simpanan Belanja dengan Running Balance
 */
export async function getMemberShoppingLedger(
  filters?: ShoppingLedgerFilter
): Promise<{ items: ShoppingLedgerItem[]; openingBalance: number; totalItems: number }> {
  try {
    await syncOrphanSalesToDepositLedger();

    const params = new URLSearchParams();
    params.set('mode', 'ledger');
    if (filters?.memberId && filters.memberId.trim() !== '') {
      params.set('member_id', filters.memberId.trim());
    }
    if (filters?.startDate && filters.startDate.trim() !== '') {
      params.set('start_date', filters.startDate.trim());
    }
    if (filters?.endDate && filters.endDate.trim() !== '') {
      params.set('end_date', filters.endDate.trim());
    }
    if (filters?.transactionType && filters.transactionType !== 'all') {
      params.set('transaction_type', filters.transactionType);
    }
    if (filters?.searchQuery && filters.searchQuery.trim() !== '') {
      params.set('search', filters.searchQuery.trim());
    }

    const response = await apiFetch<{
      items?: ShoppingLedgerItem[];
      openingBalance?: number;
      totalItems?: number;
    }>(`/api/reports/shopping-savings-ledger?${params.toString()}`);

    const items = Array.isArray(response?.items) ? response.items : [];
    const openingBalance = sanitizeNumber(response?.openingBalance, 0);
    const totalItems = sanitizeNumber(response?.totalItems, items.length);

    return {
      items,
      openingBalance,
      totalItems
    };
  } catch (err: any) {
    console.warn('Exception getMemberShoppingLedger:', err?.message || err);
    return { items: [], openingBalance: 0, totalItems: 0 };
  }
}

/**
 * 3. Mengambil rincian struk POS saat admin klik No. Bukti / Struk Kasir
 */
export async function getSaleDetailByInvoice(invoiceNumber: string): Promise<SaleDetail | null> {
  try {
    if (!invoiceNumber || !invoiceNumber.trim()) return null;

    const trimmed = invoiceNumber.trim();
    const params = new URLSearchParams();
    params.set('mode', 'sale_detail');
    params.set('sale_number', trimmed);
    params.set('sale_id', trimmed.replace(/^sale-/, ''));

    const response = await apiFetch<{ sale?: SaleDetail | null }>(
      `/api/reports/shopping-savings-ledger?${params.toString()}`
    );

    if (!response?.sale) {
      return null;
    }

    const sale = response.sale;
    return {
      id: sale.id,
      sale_number: sale.sale_number,
      created_at: sale.created_at,
      cashier_name: sale.cashier_name || 'Kasir Toko',
      member_name: sale.member_name || 'Anggota Toko',
      member_nrp: sale.member_nrp || '-',
      subtotal: sanitizeNumber(sale.subtotal),
      discount: sanitizeNumber(sale.discount),
      total_amount: sanitizeNumber(sale.total_amount),
      paid_amount: sanitizeNumber(sale.paid_amount),
      paid_cash: sanitizeNumber(sale.paid_cash),
      paid_deposit: sanitizeNumber(sale.paid_deposit),
      paid_credit: sanitizeNumber(sale.paid_credit),
      payment_scheme: sale.payment_scheme || 'deposit',
      items: Array.isArray(sale.items)
        ? sale.items.map(i => ({
            id: i.id,
            product_id: i.product_id,
            product_name: i.product_name || 'Produk Kasir',
            quantity: sanitizeNumber(i.quantity, 1),
            unit_price: sanitizeNumber(i.unit_price, 0),
            subtotal: sanitizeNumber(
              i.subtotal,
              sanitizeNumber(i.quantity, 1) * sanitizeNumber(i.unit_price, 0)
            )
          }))
        : []
    };
  } catch (err: any) {
    console.warn('Exception getSaleDetailByInvoice:', err?.message || err);
    return null;
  }
}

/**
 * 4. Ekspor Buku Besar Simpanan Belanja ke File Excel (.xlsx) dengan Format Akuntansi Standar
 */
export async function exportShoppingLedgerToExcel(
  items: ShoppingLedgerItem[],
  filterInfo?: {
    memberName?: string;
    startDate?: string;
    endDate?: string;
    transactionTypeLabel?: string;
  }
): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SIMKOP - Sistem Informasi Manajemen Koperasi';
  workbook.lastModifiedBy = 'Admin Simpan Pinjam';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('Buku Besar Belanja', {
    views: [{ showGridLines: true }]
  });

  // Judul Laporan & Info Header
  worksheet.mergeCells('A1:J1');
  const titleRow = worksheet.getCell('A1');
  titleRow.value = 'BUKU BESAR PEMBANTU SIMPANAN BELANJA';
  titleRow.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };

  worksheet.mergeCells('A2:J2');
  const subtitleRow = worksheet.getCell('A2');
  subtitleRow.value = 'Koperasi Pegawai Republik Indonesia (KPRI)';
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

  worksheet.getCell('A6').value = 'Tanggal Unduh:';
  worksheet.getCell('A6').font = { bold: true };
  worksheet.getCell('B6').value = new Date().toLocaleString('id-ID');

  // Set Definisi Kolom Tabel
  worksheet.getRow(8).values = [
    'No',
    'Tanggal & Waktu',
    'NRP',
    'Nama Anggota',
    'Jenis Mutasi',
    'No. Bukti / Struk',
    'Uraian Transaksi',
    'Kasir / Petugas',
    'Masuk (Setoran)',
    'Keluar (Belanja POS)',
    'Saldo Berjalan'
  ];

  // Header Styling
  const headerRow = worksheet.getRow(8);
  headerRow.height = 26;
  headerRow.eachCell(cell => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF065F46' } // Emerald Dark Green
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
    { key: 'name', width: 28 },
    { key: 'type', width: 18 },
    { key: 'ref', width: 22 },
    { key: 'desc', width: 35 },
    { key: 'cashier', width: 20 },
    { key: 'debit', width: 18 },
    { key: 'credit', width: 18 },
    { key: 'balance', width: 20 }
  ];

  let totalDebit = 0;
  let totalCredit = 0;
  let currentRowIdx = 9;

  items.forEach((item, index) => {
    totalDebit += item.debit;
    totalCredit += item.credit;

    const row = worksheet.getRow(currentRowIdx);
    row.values = [
      index + 1,
      new Date(item.transaction_date).toLocaleString('id-ID'),
      item.member_nrp,
      item.member_name,
      item.transaction_type === 'deposit' ? 'Setoran Simpanan' : 'Belanja Toko POS',
      item.reference_no,
      item.description,
      item.cashier_name || '-',
      item.debit > 0 ? item.debit : 0,
      item.credit > 0 ? item.credit : 0,
      item.running_balance
    ];

    // Format per baris
    row.getCell(1).alignment = { horizontal: 'center' };
    row.getCell(2).alignment = { horizontal: 'center' };
    row.getCell(3).alignment = { horizontal: 'center' };
    row.getCell(5).alignment = { horizontal: 'center' };
    row.getCell(6).alignment = { horizontal: 'center' };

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
  summaryRow.getCell(7).value = 'TOTAL MUTASI:';
  summaryRow.getCell(7).font = { bold: true };
  summaryRow.getCell(7).alignment = { horizontal: 'right' };

  summaryRow.getCell(9).value = totalDebit;
  summaryRow.getCell(9).font = { bold: true, color: { argb: 'FF065F46' } };
  summaryRow.getCell(9).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  summaryRow.getCell(10).value = totalCredit;
  summaryRow.getCell(10).font = { bold: true, color: { argb: 'FF1E40AF' } };
  summaryRow.getCell(10).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  const finalBalance = items.length > 0 ? items[items.length - 1].running_balance : 0;
  summaryRow.getCell(11).value = finalBalance;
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
  const fileName = `Buku_Besar_Simpanan_Belanja_${new Date().toISOString().slice(0, 10)}.xlsx`;
  a.download = fileName;
  a.click();
  window.URL.revokeObjectURL(url);
}

