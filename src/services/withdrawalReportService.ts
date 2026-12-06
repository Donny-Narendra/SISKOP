import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import { formatTanggalLahir, formatTanggalLahirWithAge } from '../utils/dateUtils';

export interface DepositTypeOption {
  id: string;
  code: string;
  name: string;
  can_be_withdrawn?: boolean;
}

export async function getWithdrawableDepositTypes(): Promise<DepositTypeOption[]> {
  try {
    const response = await apiFetch<{ depositTypes?: DepositTypeOption[] }>(
      '/api/reports/withdrawals?view=types'
    );
    return Array.isArray(response?.depositTypes) ? response.depositTypes : [];
  } catch (error) {
    console.error('Error fetching deposit types for filter:', error);
    return [];
  }
}

export interface WithdrawalLedgerItem {
  id: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  tanggal_lahir: string | null;
  bank_name: string;
  bank_account_number: string;
  deposit_type_id: string;
  deposit_type_code: string;
  deposit_type_name: string;
  amount: number;
  transaction_date: string;
  reference_no: string;
  payment_method: string;
  notes: string;
  created_by: string | null;
  transaction_type?: string;
  has_active_loan: boolean;
  active_loan_balance: number;
  active_loan_count: number;
}

export interface PaymentMethodBreakdown {
  amount: number;
  percentage: number;
  count: number;
}

export interface WithdrawalSummary {
  totalWithdrawalAmount: number;
  totalTransactions: number;
  uniqueMembers: number;
  breakdownByType: {
    lebaran: number;
    belanja: number;
    pokok_wajib: number;
    sukarela_lainnya: number;
    [key: string]: number;
  };
  breakdownByMethod: {
    tunai: PaymentMethodBreakdown;
    transfer: PaymentMethodBreakdown;
    [key: string]: PaymentMethodBreakdown;
  };
  membersWithActiveLoansCount: number;
  totalActiveLoansObligation: number;
}

export interface WithdrawalReportFilters {
  startDate?: string;
  endDate?: string;
  depositTypeCode?: string; // 'all' | 'TERMINATION' | 'lebaran' | 'belanja' | 'pokok_wajib' | dynamic deposit code or ID
  paymentMethod?: string;   // 'all' | 'tunai' | 'transfer'
  searchQuery?: string;
  hasActiveLoanOnly?: boolean;
}

export const formatRupiah = (val: number): string => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(val || 0);
};

export const sanitizeNumber = (val: any, fallback = 0): number => {
  const num = Number(val);
  return isNaN(num) ? fallback : num;
};

/**
 * Memeriksa apakah suatu jenis simpanan atau keterangan transaksi merujuk pada Simpanan Lebaran / THR
 */
export const isLebaran = (code?: string, name?: string, description?: string, notes?: string): boolean => {
  const c = (code || '').toUpperCase().trim();
  const n = (name || '').toUpperCase().trim();
  const d = (description || '').toUpperCase().trim();
  const nt = (notes || '').toUpperCase().trim();

  return (
    c.includes('LEBARAN') ||
    c.includes('THR') ||
    c === 'SL' ||
    c === 'SIMPANAN_LEBARAN' ||
    n.includes('LEBARAN') ||
    n.includes('HARI RAYA') ||
    n.includes('THR') ||
    d.includes('LEBARAN') ||
    d.includes('HARI RAYA') ||
    d.includes('THR') ||
    nt.includes('LEBARAN') ||
    nt.includes('HARI RAYA') ||
    nt.includes('THR')
  );
};

/**
 * Memeriksa apakah suatu jenis simpanan atau keterangan transaksi merujuk pada Simpanan Belanja Bulanan
 */
export const isBelanja = (
  code?: string,
  name?: string,
  description?: string,
  notes?: string,
  paymentMethod?: string,
  referenceNo?: string
): boolean => {
  const c = (code || '').toUpperCase().trim();
  const n = (name || '').toUpperCase().trim();
  const d = (description || '').toUpperCase().trim();
  const nt = (notes || '').toUpperCase().trim();
  const pm = (paymentMethod || '').toLowerCase().trim();
  const ref = (referenceNo || '').toUpperCase().trim();

  return (
    c.includes('BELANJA') ||
    c === 'SB' ||
    n.includes('BELANJA') ||
    d.includes('BELANJA') ||
    nt.includes('BELANJA') ||
    pm.includes('belanja') ||
    pm === 'potong_simpanan_belanja' ||
    ref.startsWith('INV-') ||
    ref.startsWith('POS-') ||
    /^POS\d{4}-\d{4,}/i.test(ref) ||
    d.includes('KASIR POS') ||
    nt.includes('BELANJA TOKO')
  );
};

/**
 * Mengkategorikan kode / nama jenis simpanan ke dalam bucket utama
 */
export function categorizeDepositType(
  code?: string,
  name?: string,
  description?: string,
  notes?: string
): 'lebaran' | 'belanja' | 'pokok_wajib' | 'sukarela_lainnya' {
  if (isLebaran(code, name, description, notes)) {
    return 'lebaran';
  }

  if (isBelanja(code, name, description, notes)) {
    return 'belanja';
  }

  const c = (code || '').toUpperCase().trim();
  const n = (name || '').toLowerCase().trim();
  const d = (description || '').toLowerCase().trim();
  const nt = (notes || '').toLowerCase().trim();

  if (
    c.includes('POKOK') ||
    c.includes('WAJIB') ||
    c === 'SP' ||
    c === 'SW' ||
    n.includes('pokok') ||
    n.includes('wajib') ||
    d.includes('pokok') ||
    d.includes('wajib')
  ) {
    return 'pokok_wajib';
  }
  return 'sukarela_lainnya';
}

interface WithdrawalApiTransactionRow {
  id: string;
  member_deposit_id?: string;
  amount?: number | string | null;
  transaction_type?: string | null;
  transaction_date?: string | null;
  created_at?: string | null;
  reference_no?: string | null;
  payment_method?: string | null;
  description?: string | null;
  notes?: string | null;
  created_by?: string | null;
  member_id?: string | null;
  deposit_type_id?: string | null;
  deposit_type_code?: string | null;
  deposit_type_name?: string | null;
  member_name?: string | null;
  member_nama?: string | null;
  member_nrp?: string | null;
  tanggal_lahir?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  member_deposits?: any;
}

interface WithdrawalReportApiResponse {
  depositTypes?: DepositTypeOption[];
  transactions?: WithdrawalApiTransactionRow[];
  activeLoansByMember?: Record<string, { count: number; totalBalance: number }>;
}

/**
 * Mengambil buku besar detail pencairan simpanan lengkap dengan deteksi pinjaman aktif (Cross-Obligation Risk Indicator).
 */
export async function getWithdrawalDetailedLedger(filters?: WithdrawalReportFilters): Promise<WithdrawalLedgerItem[]> {
  try {
    const params = new URLSearchParams();
    if (filters?.startDate && filters.startDate.trim() !== '') {
      params.set('start_date', filters.startDate.trim());
    }
    if (filters?.endDate && filters.endDate.trim() !== '') {
      params.set('end_date', filters.endDate.trim());
    }

    const filterDepositCode = (filters?.depositTypeCode || '').trim().toUpperCase();
    if (filterDepositCode === 'TERMINATION') {
      params.set('transaction_type', 'termination');
    }

    const qs = params.toString();
    const url = qs ? `/api/reports/withdrawals?${qs}` : '/api/reports/withdrawals';
    const response = await apiFetch<WithdrawalReportApiResponse>(url);

    const rawTxList = Array.isArray(response?.transactions) ? response.transactions : [];
    if (rawTxList.length === 0) {
      return [];
    }

    const activeLoansByMember = response?.activeLoansByMember || {};

    const preliminaryItems: Array<Omit<WithdrawalLedgerItem, 'has_active_loan' | 'active_loan_balance' | 'active_loan_count'>> = [];

    for (const tx of rawTxList) {
      const md = Array.isArray(tx.member_deposits) ? tx.member_deposits[0] : tx.member_deposits;
      const dt = Array.isArray(md?.deposit_types) ? md.deposit_types[0] : md?.deposit_types;
      const nestedMember = Array.isArray(md?.anggota) ? md.anggota[0] : md?.anggota;

      const memberId = tx.member_id || nestedMember?.id || md?.member_id || '';
      const rawDtCode = tx.deposit_type_code || dt?.code || undefined;
      const rawDtName = tx.deposit_type_name || dt?.name || undefined;
      const rawDtId = tx.deposit_type_id || dt?.id || md?.deposit_type_id || '';

      // Deteksi terminasi, simpanan lebaran & belanja secara fleksibel dan akurat
      const txType = (tx.transaction_type || '').toLowerCase();
      const notesStr = tx.notes || '';
      const descStr = tx.description || '';
      const isTerminationTx = txType === 'termination' ||
        notesStr.toLowerCase().includes('terminasi') ||
        notesStr.toLowerCase().includes('kliring') ||
        descStr.toLowerCase().includes('terminasi') ||
        descStr.toLowerCase().includes('kliring');

      const lebaranCheck = isLebaran(rawDtCode, rawDtName, descStr, notesStr);
      const belanjaCheck = isBelanja(
        rawDtCode,
        rawDtName,
        descStr,
        notesStr,
        tx.payment_method ?? undefined,
        tx.reference_no ?? undefined
      );

      let resolvedCode = rawDtCode;
      if (!resolvedCode) {
        if (isTerminationTx) resolvedCode = 'TERMINATION';
        else if (lebaranCheck) resolvedCode = 'LEBARAN';
        else if (belanjaCheck) resolvedCode = 'BELANJA';
        else resolvedCode = 'LAINNYA';
      }

      let resolvedName = rawDtName;
      if (!resolvedName) {
        if (isTerminationTx) resolvedName = 'Kliring Penutupan Keanggotaan';
        else if (lebaranCheck) resolvedName = 'Simpanan Lebaran';
        else if (belanjaCheck) resolvedName = 'Simpanan Belanja Bulanan';
        else resolvedName = 'Simpanan Lainnya';
      } else if (belanjaCheck && (resolvedName.toLowerCase() === 'simpanan belanja' || resolvedCode === 'BELANJA')) {
        resolvedName = 'Simpanan Belanja Bulanan';
      }

      const memberName =
        tx.member_name ||
        tx.member_nama ||
        nestedMember?.nama ||
        nestedMember?.name ||
        'Anggota Tidak Dikenal';
      const memberNrp = tx.member_nrp || nestedMember?.nrp || '-';
      const memberTanggalLahir = tx.tanggal_lahir ?? nestedMember?.tanggal_lahir ?? null;
      const bankName = tx.bank_name || nestedMember?.bank_name || '-';
      const bankAccountNumber = tx.bank_account_number || nestedMember?.bank_account_number || '-';

      const rawTxDate = (tx.transaction_date || '').trim();
      const rawCreatedAt = (tx.created_at || '').trim();
      const effectiveTransactionDate =
        rawTxDate && rawCreatedAt && rawCreatedAt.slice(0, 10) === rawTxDate.slice(0, 10)
          ? rawCreatedAt
          : rawTxDate || rawCreatedAt || new Date().toISOString();

      preliminaryItems.push({
        id: tx.id,
        member_id: memberId,
        member_name: memberName,
        member_nrp: memberNrp,
        tanggal_lahir: memberTanggalLahir,
        bank_name: bankName,
        bank_account_number: bankAccountNumber,
        deposit_type_id: rawDtId,
        deposit_type_code: resolvedCode,
        deposit_type_name: resolvedName,
        amount: sanitizeNumber(tx.amount, 0),
        transaction_date: effectiveTransactionDate,
        reference_no: tx.reference_no || '-',
        payment_method: tx.payment_method || 'tunai',
        notes: tx.notes || tx.description || '-',
        created_by: tx.created_by || null,
        transaction_type: tx.transaction_type || 'withdrawal'
      });
    }

    // Gabungkan data pencairan dengan status pinjaman aktif
    let items: WithdrawalLedgerItem[] = preliminaryItems.map(item => {
      const loanInfo = item.member_id ? activeLoansByMember[item.member_id] : undefined;
      const loanCount = sanitizeNumber(loanInfo?.count, 0);
      const loanBalance = sanitizeNumber(loanInfo?.totalBalance, 0);
      const hasActiveLoan = loanCount > 0 && loanBalance > 0;
      return {
        ...item,
        has_active_loan: hasActiveLoan,
        active_loan_balance: loanBalance,
        active_loan_count: loanCount
      };
    });

    // Terapkan filter lanjutan di memori (depositTypeCode, paymentMethod, hasActiveLoanOnly, searchQuery)
    if (filters?.depositTypeCode && filters.depositTypeCode !== 'all') {
      const target = filters.depositTypeCode.toLowerCase().trim();
      items = items.filter(i => {
        if (target === 'termination') {
          const notesText = `${i.notes || ''}`.toLowerCase();
          return (
            i.deposit_type_code.toLowerCase() === 'termination' ||
            i.deposit_type_name.toLowerCase().includes('kliring') ||
            i.deposit_type_name.toLowerCase().includes('terminasi') ||
            notesText.includes('terminasi') ||
            notesText.includes('kliring') ||
            notesText.includes('pengunduran') ||
            i.transaction_type?.toLowerCase() === 'termination'
          );
        }
        if (target === 'lebaran') {
          return isLebaran(i.deposit_type_code, i.deposit_type_name, i.notes);
        }
        if (target === 'belanja') {
          return isBelanja(i.deposit_type_code, i.deposit_type_name, i.notes, undefined, i.payment_method, i.reference_no);
        }
        const cat = categorizeDepositType(i.deposit_type_code, i.deposit_type_name, i.notes);
        return (
          cat === target ||
          i.deposit_type_code.toLowerCase() === target ||
          i.deposit_type_name.toLowerCase() === target ||
          i.deposit_type_name.toLowerCase().includes(target) ||
          (i.deposit_type_id && i.deposit_type_id.toLowerCase() === target)
        );
      });
    }

    if (filters?.paymentMethod && filters.paymentMethod !== 'all') {
      const targetMethod = filters.paymentMethod.toLowerCase();
      items = items.filter(i => (i.payment_method || '').toLowerCase().includes(targetMethod));
    }

    if (filters?.hasActiveLoanOnly === true) {
      items = items.filter(i => i.has_active_loan);
    }

    if (filters?.searchQuery && filters.searchQuery.trim().length > 0) {
      const q = filters.searchQuery.toLowerCase().trim();
      items = items.filter(i =>
        i.member_name.toLowerCase().includes(q) ||
        i.member_nrp.toLowerCase().includes(q) ||
        formatTanggalLahir(i.tanggal_lahir).toLowerCase().includes(q) ||
        i.reference_no.toLowerCase().includes(q) ||
        i.deposit_type_name.toLowerCase().includes(q) ||
        i.notes.toLowerCase().includes(q)
      );
    }

    // Pastikan terurut tanggal terbaru
    items.sort((a, b) => new Date(b.transaction_date).getTime() - new Date(a.transaction_date).getTime());

    return items;
  } catch (err: any) {
    console.warn('Exception getWithdrawalDetailedLedger:', err?.message || err);
    return [];
  }
}

/**
 * Menghitung ringkasan agregasi metrik dari mutasi penarikan simpanan
 */
export function calculateWithdrawalSummary(items: WithdrawalLedgerItem[]): WithdrawalSummary {
  let totalWithdrawalAmount = 0;
  const uniqueMemberIds = new Set<string>();
  const membersWithLoans = new Set<string>();
  const memberLoanBalances = new Map<string, number>();

  const breakdownByType = {
    lebaran: 0,
    belanja: 0,
    pokok_wajib: 0,
    sukarela_lainnya: 0
  };

  let tunaiAmount = 0;
  let tunaiCount = 0;
  let transferAmount = 0;
  let transferCount = 0;

  for (const item of items) {
    const amt = sanitizeNumber(item.amount, 0);
    totalWithdrawalAmount += amt;

    if (item.member_id) {
      uniqueMemberIds.add(item.member_id);
      if (item.has_active_loan) {
        membersWithLoans.add(item.member_id);
        if (!memberLoanBalances.has(item.member_id)) {
          memberLoanBalances.set(item.member_id, item.active_loan_balance);
        }
      }
    }

    // Periksa fokus simpanan lebaran secara fleksibel
    if (isLebaran(item.deposit_type_code, item.deposit_type_name, item.notes)) {
      breakdownByType.lebaran += amt;
    } else {
      const category = categorizeDepositType(item.deposit_type_code, item.deposit_type_name, item.notes);
      breakdownByType[category] = (breakdownByType[category] || 0) + amt;
    }

    // Evaluasi metode transfer non-tunai (ILIKE %transfer% / bank / rekening)
    const method = (item.payment_method || '').toLowerCase();
    if (method.includes('transfer') || method.includes('bank') || method.includes('rekening')) {
      transferAmount += amt;
      transferCount += 1;
    } else {
      tunaiAmount += amt;
      tunaiCount += 1;
    }
  }

  const tunaiPercentage = totalWithdrawalAmount > 0 ? (tunaiAmount / totalWithdrawalAmount) * 100 : 0;
  const transferPercentage = totalWithdrawalAmount > 0 ? (transferAmount / totalWithdrawalAmount) * 100 : 0;

  let totalActiveLoansObligation = 0;
  for (const bal of memberLoanBalances.values()) {
    totalActiveLoansObligation += bal;
  }

  return {
    totalWithdrawalAmount,
    totalTransactions: items.length,
    uniqueMembers: uniqueMemberIds.size,
    breakdownByType,
    breakdownByMethod: {
      tunai: {
        amount: tunaiAmount,
        percentage: Number(tunaiPercentage.toFixed(1)),
        count: tunaiCount
      },
      transfer: {
        amount: transferAmount,
        percentage: Number(transferPercentage.toFixed(1)),
        count: transferCount
      }
    },
    membersWithActiveLoansCount: membersWithLoans.size,
    totalActiveLoansObligation
  };
}

/**
 * Mengambil ringkasan metrik pencairan (mendukung pemuatan otomatis atau reuse data).
 */
export async function getWithdrawalSummary(
  filters?: WithdrawalReportFilters,
  preloadedItems?: WithdrawalLedgerItem[]
): Promise<WithdrawalSummary> {
  const items = preloadedItems || (await getWithdrawalDetailedLedger(filters));
  return calculateWithdrawalSummary(items);
}

/**
 * Ekspor Laporan Audit Pengawasan & Pencairan Simpanan ke file Excel (.xlsx) dengan ExcelJS
 */
export async function exportWithdrawalReportExcel(
  data: WithdrawalLedgerItem[],
  summary: WithdrawalSummary,
  filterInfo?: {
    startDate?: string;
    endDate?: string;
    filterLabel?: string;
  }
): Promise<any> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SIMKOP - Sistem Informasi Manajemen Koperasi';
  workbook.lastModifiedBy = 'Pengawas & Admin Simpanan';
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet('Laporan Pengawasan Pencairan', {
    views: [{ showGridLines: true }]
  });

  // 1. Header Judul Laporan
  worksheet.mergeCells('A1:L1');
  const titleRow = worksheet.getCell('A1');
  titleRow.value = 'LAPORAN AUDIT PENGAWASAN & PENCAIRAN SIMPANAN';
  titleRow.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };

  worksheet.mergeCells('A2:L2');
  const subtitleRow = worksheet.getCell('A2');
  subtitleRow.value = 'Koperasi Pegawai Republik Indonesia (KPRI) - Sistem Informasi Manajemen Terpadu';
  subtitleRow.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF475569' } };
  subtitleRow.alignment = { horizontal: 'center', vertical: 'middle' };

  // 2. Metadata Periode & Filter
  worksheet.getCell('A4').value = 'Periode Pencairan:';
  worksheet.getCell('A4').font = { bold: true };
  const periodeText = (filterInfo?.startDate || filterInfo?.endDate)
    ? `${filterInfo?.startDate || 'Awal'} s/d ${filterInfo?.endDate || 'Sekarang'}`
    : 'Semua Periode (Keseluruhan)';
  worksheet.getCell('B4').value = periodeText;

  worksheet.getCell('A5').value = 'Kriteria Filter:';
  worksheet.getCell('A5').font = { bold: true };
  worksheet.getCell('B5').value = filterInfo?.filterLabel || 'Semua Jenis Simpanan & Metode Pembayaran';

  worksheet.getCell('A6').value = 'Tanggal Unduh Dokumen:';
  worksheet.getCell('A6').font = { bold: true };
  worksheet.getCell('B6').value = new Date().toLocaleString('id-ID');

  // 3. Ringkasan KPI Audit (Box Summary)
  worksheet.mergeCells('A8:B8');
  worksheet.getCell('A8').value = 'RINGKASAN PENGAWASAN KAS';
  worksheet.getCell('A8').font = { bold: true, color: { argb: 'FFFFFFFF' } };
  worksheet.getCell('A8').fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E293B' } // Slate 800
  };

  worksheet.getRow(9).values = ['Total Nominal Pencairan:', summary.totalWithdrawalAmount];
  worksheet.getRow(10).values = ['Total Frekuensi Transaksi:', `${summary.totalTransactions} Transaksi`];
  worksheet.getRow(11).values = ['Jumlah Anggota Mencairkan:', `${summary.uniqueMembers} Orang`];
  worksheet.getRow(12).values = ['Metode Kas Tunai:', `${formatRupiah(summary.breakdownByMethod.tunai.amount)} (${summary.breakdownByMethod.tunai.percentage}% - ${summary.breakdownByMethod.tunai.count} Trx)`];
  worksheet.getRow(13).values = ['Metode Transfer Bank:', `${formatRupiah(summary.breakdownByMethod.transfer.amount)} (${summary.breakdownByMethod.transfer.percentage}% - ${summary.breakdownByMethod.transfer.count} Trx)`];
  worksheet.getRow(14).values = ['Anggota dg Pinjaman Aktif:', `${summary.membersWithActiveLoansCount} Orang`];
  worksheet.getRow(15).values = ['Total Kewajiban Pinjaman Aktif:', summary.totalActiveLoansObligation];

  // Number formatting untuk box KPI
  worksheet.getCell('B9').numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';
  worksheet.getCell('B9').font = { bold: true, color: { argb: 'FFB91C1C' } };
  worksheet.getCell('B15').numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';
  worksheet.getCell('B15').font = { bold: true, color: { argb: 'FFC2410C' } };

  for (let r = 9; r <= 15; r++) {
    worksheet.getCell(`A${r}`).font = { bold: true };
    worksheet.getCell(`A${r}`).border = {
      left: { style: 'thin' },
      right: { style: 'thin' },
      top: { style: 'thin' },
      bottom: { style: 'thin' }
    };
    worksheet.getCell(`B${r}`).border = {
      left: { style: 'thin' },
      right: { style: 'thin' },
      top: { style: 'thin' },
      bottom: { style: 'thin' }
    };
  }

  // 4. Header Tabel Data Pencairan
  const startTableRow = 17;
  const headerRow = worksheet.getRow(startTableRow);
  headerRow.values = [
    'No',
    'Tanggal Transaksi',
    'No. Referensi',
    'NRP',
    'Nama Anggota',
    'Tanggal Lahir',
    'Jenis Simpanan',
    'Nominal Pencairan',
    'Metode Bayar',
    'Rekening Bank Tujuan',
    'Pengawasan Pinjaman Aktif',
    'Keterangan'
  ];
  headerRow.height = 28;
  headerRow.eachCell(cell => {
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' } // Dark Navy / Slate 900
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'medium' },
      left: { style: 'thin' },
      bottom: { style: 'medium' },
      right: { style: 'thin' }
    };
  });

  // Lebar Kolom
  worksheet.columns = [
    { key: 'no', width: 6 },
    { key: 'date', width: 18 },
    { key: 'ref', width: 22 },
    { key: 'nrp', width: 14 },
    { key: 'name', width: 26 },
    { key: 'rank', width: 18 },
    { key: 'deposit_type', width: 22 },
    { key: 'amount', width: 20 },
    { key: 'method', width: 15 },
    { key: 'bank_account', width: 24 },
    { key: 'active_loan_status', width: 30 },
    { key: 'notes', width: 32 }
  ];

  // 5. Isi Data Baris Tabel
  let currentRowIdx = startTableRow + 1;
  let totalNominal = 0;

  data.forEach((item, index) => {
    totalNominal += item.amount;
    const row = worksheet.getRow(currentRowIdx);

    const loanAlert = item.has_active_loan
      ? `PERINGATAN: Ada Pinjaman (${formatRupiah(item.active_loan_balance)})`
      : 'Bebas Pinjaman';

    const bankInfo = item.payment_method.toLowerCase() === 'transfer'
      ? `${item.bank_name || '-'} (${item.bank_account_number || '-'})`
      : 'Kasir Tunai Koperasi';

    row.values = [
      index + 1,
      new Date(item.transaction_date).toLocaleString('id-ID'),
      item.reference_no,
      item.member_nrp,
      item.member_name,
      formatTanggalLahirWithAge(item.tanggal_lahir),
      item.deposit_type_name,
      item.amount,
      item.payment_method.toUpperCase(),
      bankInfo,
      loanAlert,
      item.notes
    ];

    // Alignments
    row.getCell(1).alignment = { horizontal: 'center' };
    row.getCell(2).alignment = { horizontal: 'center' };
    row.getCell(3).alignment = { horizontal: 'center' };
    row.getCell(4).alignment = { horizontal: 'center' };
    row.getCell(5).alignment = { horizontal: 'left' };
    row.getCell(6).alignment = { horizontal: 'left' };
    row.getCell(7).alignment = { horizontal: 'center' };
    row.getCell(8).alignment = { horizontal: 'right' };
    row.getCell(9).alignment = { horizontal: 'center' };
    row.getCell(10).alignment = { horizontal: 'left' };
    row.getCell(11).alignment = { horizontal: 'center' };
    row.getCell(12).alignment = { horizontal: 'left' };

    // Currency Formatting
    const numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';
    row.getCell(8).numFmt = numFmt;

    // Styling alert pinjaman aktif
    if (item.has_active_loan) {
      row.getCell(11).font = { bold: true, color: { argb: 'FFDC2626' } }; // Red
      row.getCell(11).fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEE2E2' } // Light red fill
      };
    } else {
      row.getCell(11).font = { color: { argb: 'FF16A34A' } }; // Green
    }

    // Cell Borders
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

  // 6. Baris Total Akuntansi
  const summaryRow = worksheet.getRow(currentRowIdx);
  summaryRow.height = 26;
  summaryRow.getCell(7).value = 'TOTAL PENCAIRAN:';
  summaryRow.getCell(7).font = { bold: true };
  summaryRow.getCell(7).alignment = { horizontal: 'right' };

  summaryRow.getCell(8).value = totalNominal;
  summaryRow.getCell(8).font = { bold: true, color: { argb: 'FFB91C1C' } };
  summaryRow.getCell(8).numFmt = '_("Rp"* #,##0_);_("Rp"* (#,##0);_("Rp"* "-"_);_(@_)';

  summaryRow.eachCell(cell => {
    cell.border = {
      top: { style: 'medium' },
      bottom: { style: 'double' }
    };
  });

  // 7. Unduh File di Browser
  const buffer = await workbook.xlsx.writeBuffer();
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const dateStr = new Date().toISOString().slice(0, 10);
    a.download = `Laporan_Pengawasan_Pencairan_Simpanan_${dateStr}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
  }

  return buffer;
}
