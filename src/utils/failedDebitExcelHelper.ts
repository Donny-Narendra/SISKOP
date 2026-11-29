import * as XLSX from 'xlsx';
import type ExcelJSType from 'exceljs';
import type {
  FailedDebitRecord,
  FailedDebitTransaction,
  FailedDebitTxType,
} from '../services/failedDebitService';
import { DEFAULT_KOPERASI_PROFILE } from '../services/settingsService';

export interface FailedDebitExportTransactionRow extends FailedDebitTransaction {
  nrp: string;
  nama: string;
}

export interface ExportFailedDebitsOptions {
  summaryRows: FailedDebitRecord[];
  transactionRows?: FailedDebitExportTransactionRow[];
  statusLabel?: string;
  koperasiName?: string;
  autoSave?: boolean;
}

export interface FailedDebitMemberLookup {
  id: string;
  nrp: string;
  nama: string;
}

export type FailedDebitImportTxType = 'TALANGAN' | 'PEMBAYARAN';

export interface ParsedFailedDebitImportRow {
  rowNumber: number;
  nrp: string;
  namaExcel: string;
  namaAnggota: string;
  memberId: string | null;
  tanggal: string;
  jenis_transaksi: FailedDebitImportTxType | null;
  rawJenisTransaksi: string;
  nominal: number;
  metode_bayar: string;
  keterangan: string;
  status: 'valid' | 'invalid';
  errorReason?: string;
}

export interface ParsedFailedDebitImportResult {
  rows: ParsedFailedDebitImportRow[];
  validRows: ParsedFailedDebitImportRow[];
  invalidRows: ParsedFailedDebitImportRow[];
  totalRows: number;
}

function getLocalTodayYmd(d: Date = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function formatDateIdDisplay(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed;
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function mapTxTypeLabel(txType: FailedDebitTxType): string {
  switch (txType) {
    case 'disbursement':
      return 'Talangan Baru';
    case 'topup':
      return 'Top-Up Talangan';
    case 'note_adjustment':
      return 'Catatan Tambahan';
    case 'payment':
      return 'Pembayaran';
    default:
      return String(txType);
  }
}

function mapPaymentMethodLabel(method?: string | null): string {
  const clean = String(method || '').trim().toLowerCase();
  if (!clean) return '-';
  if (clean === 'tunai') return 'Tunai';
  if (clean === 'transfer') return 'Transfer Bank';
  if (clean === 'potong_gaji') return 'Potong Gaji';
  return String(method);
}

async function triggerWorkbookDownload(wb: ExcelJSType.Workbook, filename: string): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function styleTableHeaderRow(row: ExcelJSType.Row): void {
  row.height = 24;
  row.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  row.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF334155' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      bottom: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });
}

function applyDataRowBorders(row: ExcelJSType.Row): void {
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
    };
  });
}

/**
 * Menghasilkan workbook Excel (.xlsx) 2 sheet untuk data Gagal Debet:
 * 1. Rekap_Gagal_Debet
 * 2. Riwayat_Mutasi
 */
export async function exportFailedDebitsToExcel(
  options: ExportFailedDebitsOptions
): Promise<ExcelJSType.Workbook> {
  const {
    summaryRows,
    transactionRows,
    statusLabel = 'Semua Data',
    koperasiName = DEFAULT_KOPERASI_PROFILE.nama_koperasi,
    autoSave = true,
  } = options;

  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const todayYmd = getLocalTodayYmd();
  const printDateDisplay = formatDateIdDisplay(todayYmd);

  // ── Sheet 1: Rekap_Gagal_Debet ───────────────────────────────────────────
  const wsSummary = wb.addWorksheet('Rekap_Gagal_Debet', {
    views: [{ showGridLines: true }],
  });

  wsSummary.mergeCells('A1:H1');
  const title1 = wsSummary.getCell('A1');
  title1.value = koperasiName || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  title1.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  title1.alignment = { horizontal: 'left', vertical: 'middle' };

  wsSummary.mergeCells('A2:H2');
  const title2 = wsSummary.getCell('A2');
  title2.value = 'REKAPITULASI DANA TALANGAN GAGAL DEBET ANGGOTA';
  title2.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF1E293B' } };
  title2.alignment = { horizontal: 'left', vertical: 'middle' };

  wsSummary.mergeCells('A3:H3');
  const title3 = wsSummary.getCell('A3');
  title3.value = `Filter Status: ${statusLabel} | Tanggal Cetak: ${printDateDisplay}`;
  title3.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  title3.alignment = { horizontal: 'left', vertical: 'middle' };

  wsSummary.addRow([]); // Row 4 kosong

  const summaryHeaderRow = wsSummary.addRow([
    'NO',
    'NRP',
    'NAMA ANGGOTA',
    'TOTAL TALANGAN (RP)',
    'SUDAH DIBAYAR (RP)',
    'SISA HUTANG TALANGAN (RP)',
    'STATUS',
    'CATATAN TERAKHIR',
  ]);
  styleTableHeaderRow(summaryHeaderRow);

  let sumPrincipal = 0;
  let sumPaid = 0;
  let sumRemaining = 0;

  summaryRows.forEach((rec, idx) => {
    const principal = Math.round(Number(rec.total_principal) || 0);
    const paid = Math.round(Number(rec.total_paid) || 0);
    const remaining = Math.round(Number(rec.remaining_balance) || 0);
    sumPrincipal += principal;
    sumPaid += paid;
    sumRemaining += remaining;

    const statusText = rec.status === 'paid_off' ? 'Sudah Lunas' : 'Belum Lunas (Aktif)';
    const lastNote = rec.latest_transaction?.description || rec.notes || '-';

    const row = wsSummary.addRow([
      idx + 1,
      String(rec.anggota?.nrp || '-'),
      String(rec.anggota?.nama || 'Anggota'),
      principal,
      paid,
      remaining,
      statusText,
      lastNote,
    ]);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10 };

    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(2).numFmt = '@';
    row.getCell(3).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(4).numFmt = '#,##0';
    row.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(5).numFmt = '#,##0';
    row.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(6).numFmt = '#,##0';
    row.getCell(6).font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: rec.status === 'active' ? 'FFBE123C' : 'FF64748B' },
    };
    row.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(8).alignment = { horizontal: 'left', vertical: 'middle' };

    applyDataRowBorders(row);
  });

  const totalRow = wsSummary.addRow([
    'TOTAL',
    '',
    '',
    sumPrincipal,
    sumPaid,
    sumRemaining,
    `${summaryRows.length} Rekening`,
    '',
  ]);
  totalRow.height = 22;
  totalRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
  totalRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  totalRow.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
  totalRow.getCell(4).numFmt = '#,##0';
  totalRow.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' };
  totalRow.getCell(5).numFmt = '#,##0';
  totalRow.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' };
  totalRow.getCell(6).numFmt = '#,##0';
  totalRow.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };

  totalRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF1F5F9' },
    };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF0F172A' } },
      bottom: { style: 'double', color: { argb: 'FF0F172A' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  wsSummary.columns = [
    { width: 6 },
    { width: 16 },
    { width: 28 },
    { width: 22 },
    { width: 22 },
    { width: 25 },
    { width: 22 },
    { width: 38 },
  ];

  // ── Sheet 2: Riwayat_Mutasi ──────────────────────────────────────────────
  const wsHistory = wb.addWorksheet('Riwayat_Mutasi', {
    views: [{ showGridLines: true }],
  });

  const resolvedTransactions: FailedDebitExportTransactionRow[] = transactionRows
    ? [...transactionRows]
    : summaryRows
        .flatMap((rec) =>
          (rec.transactions || []).map((tx) => ({
            ...tx,
            nrp: rec.anggota?.nrp || '-',
            nama: rec.anggota?.nama || 'Anggota',
          }))
        )
        .sort((a, b) => {
          const dateCmp = String(a.tx_date || '').localeCompare(String(b.tx_date || ''));
          if (dateCmp !== 0) return dateCmp;
          return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        });

  const historyHeaderRow = wsHistory.addRow([
    'NO',
    'TANGGAL',
    'NRP',
    'NAMA ANGGOTA',
    'JENIS MUTASI',
    'NOMINAL (RP)',
    'SALDO SESUDAH (RP)',
    'METODE BAYAR',
    'NO. KWITANSI',
    'KETERANGAN',
  ]);
  styleTableHeaderRow(historyHeaderRow);

  resolvedTransactions.forEach((tx, idx) => {
    const row = wsHistory.addRow([
      idx + 1,
      formatDateIdDisplay(tx.tx_date),
      String(tx.nrp || '-'),
      String(tx.nama || 'Anggota'),
      mapTxTypeLabel(tx.tx_type),
      Math.round(Number(tx.amount) || 0),
      Math.round(Number(tx.balance_after) || 0),
      mapPaymentMethodLabel(tx.payment_method),
      tx.receipt_number || '-',
      tx.description || '-',
    ]);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10 };

    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(3).numFmt = '@';
    row.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(6).numFmt = '#,##0';
    row.getCell(7).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(7).numFmt = '#,##0';
    row.getCell(8).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(9).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(10).alignment = { horizontal: 'left', vertical: 'middle' };

    applyDataRowBorders(row);
  });

  wsHistory.columns = [
    { width: 6 },
    { width: 14 },
    { width: 16 },
    { width: 28 },
    { width: 20 },
    { width: 18 },
    { width: 20 },
    { width: 16 },
    { width: 18 },
    { width: 40 },
  ];

  if (autoSave) {
    await triggerWorkbookDownload(wb, `Data_Gagal_Debet_${todayYmd}.xlsx`);
  }

  return wb;
}

/**
 * Menghasilkan dan mengunduh template Excel (.xlsx) untuk Import Data Gagal Debet.
 */
export async function downloadFailedDebitImportTemplate(
  autoSave: boolean = true
): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const wsTemplate = wb.addWorksheet('Template_Gagal_Debet', {
    views: [{ showGridLines: true }],
  });

  const headerRow = wsTemplate.addRow([
    'nrp',
    'nama',
    'tanggal',
    'jenis_transaksi',
    'nominal',
    'metode_bayar',
    'keterangan',
  ]);
  styleTableHeaderRow(headerRow);

  const todayYmd = getLocalTodayYmd();

  const sample1 = wsTemplate.addRow([
    '11223344',
    'CONTOH: BUDI SANTOSO',
    todayYmd,
    'TALANGAN',
    500000,
    '',
    'Talangan Angsuran Simpanan & Pinjaman Bulan Ini',
  ]);
  sample1.height = 20;
  sample1.getCell(1).numFmt = '@';
  sample1.getCell(5).numFmt = '#,##0';
  applyDataRowBorders(sample1);

  const sample2 = wsTemplate.addRow([
    '55667788',
    'CONTOH: SITI AMINAH',
    todayYmd,
    'PEMBAYARAN',
    250000,
    'potong_gaji',
    'Pelunasan Gagal Debet via Potong Gaji',
  ]);
  sample2.height = 20;
  sample2.getCell(1).numFmt = '@';
  sample2.getCell(5).numFmt = '#,##0';
  applyDataRowBorders(sample2);

  wsTemplate.columns = [
    { width: 18 },
    { width: 28 },
    { width: 14 },
    { width: 18 },
    { width: 16 },
    { width: 16 },
    { width: 44 },
  ];

  // ── Sheet 2: Panduan_Pengisian ───────────────────────────────────────────
  const wsGuide = wb.addWorksheet('Panduan_Pengisian', {
    views: [{ showGridLines: true }],
  });

  const guideHeader = wsGuide.addRow(['Kolom', 'Wajib?', 'Aturan & Nilai yang Didukung']);
  styleTableHeaderRow(guideHeader);

  const guideRows: Array<[string, string, string]> = [
    ['nrp', 'Wajib', 'NRP anggota yang terdaftar di Master Anggota (disarankan format Teks agar angka 0 di depan tidak hilang).'],
    ['nama', 'Opsional', 'Nama anggota untuk memudahkan verifikasi visual (pencocokan sistem tetap menggunakan NRP).'],
    ['tanggal', 'Opsional', 'Format YYYY-MM-DD (misal 2026-11-29) atau DD/MM/YYYY. Jika kosong, menggunakan tanggal hari ini.'],
    ['jenis_transaksi', 'Wajib', 'Isi TALANGAN (mencatat talangan baru / top-up saldo aktif) atau PEMBAYARAN (angsuran / pelunasan).'],
    ['nominal', 'Wajib', 'Angka Rupiah tanpa titik/koma teks (contoh: 500000). Boleh 0 khusus TALANGAN jika hanya menambah catatan pada akun aktif.'],
    ['metode_bayar', 'Opsional', 'Khusus PEMBAYARAN: tunai, transfer, atau potong_gaji (default: tunai). Abaikan/kosongkan untuk TALANGAN.'],
    ['keterangan', 'Wajib (TALANGAN)', 'Alasan talangan atau catatan pembayaran (contoh: Talangan Angsuran Simpanan / Potong Gaji).'],
    ['Catatan Penting', '-', 'Hapus 2 baris CONTOH pada sheet Template_Gagal_Debet sebelum mengunggah file ke sistem.'],
  ];

  guideRows.forEach(([col, req, desc]) => {
    const r = wsGuide.addRow([col, req, desc]);
    r.height = 22;
    r.font = { name: 'Calibri', size: 10 };
    r.getCell(1).font = { name: 'Calibri', size: 10, bold: true };
    r.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(3).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    applyDataRowBorders(r);
  });

  wsGuide.columns = [
    { width: 22 },
    { width: 18 },
    { width: 76 },
  ];

  if (autoSave) {
    await triggerWorkbookDownload(wb, 'Template_Import_Gagal_Debet.xlsx');
  }

  return wb;
}

// ── Parser & Header Validator ──────────────────────────────────────────────

function normalizeHeaderKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

function normalizeNrp(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '');
}

function parseExcelDateToYmd(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return getLocalTodayYmd(raw);
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const yyyy = String(parsed.y).padStart(4, '0');
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }
  }

  const str = String(raw ?? '').trim();
  if (!str) return getLocalTodayYmd();

  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  const fallback = new Date(str);
  if (!Number.isNaN(fallback.getTime())) {
    return getLocalTodayYmd(fallback);
  }

  return getLocalTodayYmd();
}

function parseNumericAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw) : null;
  }

  const str = String(raw ?? '').trim();
  if (!str) return null;

  const cleaned = str.replace(/rp/gi, '').replace(/\s+/g, '');
  if (!cleaned) return null;

  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num) ? Math.round(num) : null;
  }

  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) {
    const normalized = cleaned.replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num) ? Math.round(num) : null;
  }

  const num = Number(cleaned.replace(/,/g, '.'));
  return Number.isFinite(num) ? Math.round(num) : null;
}

function normalizeImportTxType(raw: unknown): FailedDebitImportTxType | null {
  const token = String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

  if (
    token === 'TALANGAN' ||
    token === 'TOPUP' ||
    token === 'TOP_UP' ||
    token === 'BARU' ||
    token === 'DISBURSEMENT'
  ) {
    return 'TALANGAN';
  }

  if (
    token === 'PEMBAYARAN' ||
    token === 'BAYAR' ||
    token === 'PELUNASAN' ||
    token === 'CICILAN' ||
    token === 'PAYMENT'
  ) {
    return 'PEMBAYARAN';
  }

  return null;
}

function normalizePaymentMethod(raw: unknown): string {
  const token = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

  if (!token) return 'tunai';
  if (token === 'potong_gaji' || token === 'gaji' || token === 'payroll') {
    return 'potong_gaji';
  }
  if (token === 'transfer' || token === 'transfer_bank' || token === 'bank' || token === 'tf') {
    return 'transfer';
  }
  if (token === 'tunai' || token === 'cash') {
    return 'tunai';
  }
  return token;
}

async function readFileAsArrayBuffer(file: File | ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
  if (file instanceof ArrayBuffer) return file;
  if (ArrayBuffer.isView(file)) {
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  }
  if (typeof (file as File).arrayBuffer === 'function') {
    return await (file as File).arrayBuffer();
  }
  throw new Error('Format input file Excel tidak valid.');
}

function validateImportHeaders(normalizedHeaders: string[]): void {
  const headerSet = new Set(normalizedHeaders.filter(Boolean));

  const hasSavingsSignature =
    headerSet.has('simpanan_pokok') ||
    headerSet.has('simpanan_wajib') ||
    headerSet.has('simpanan_sukarela');
  if (hasSavingsSignature) {
    throw new Error(
      'File ini terdeteksi sebagai template Simpanan, bukan template Gagal Debet. Silakan unduh dan gunakan Template Import Gagal Debet (.xlsx).'
    );
  }

  const hasLoanSignature =
    headerSet.has('tenor') ||
    headerSet.has('plafon') ||
    headerSet.has('pokok_pinjaman') ||
    headerSet.has('jumlah_pinjaman') ||
    headerSet.has('bunga');
  if (hasLoanSignature) {
    throw new Error(
      'File ini terdeteksi sebagai template Pinjaman, bukan template Gagal Debet. Silakan unduh dan gunakan Template Import Gagal Debet (.xlsx).'
    );
  }

  const hasProductSignature =
    headerSet.has('sku') ||
    headerSet.has('harga_jual') ||
    headerSet.has('harga_beli') ||
    headerSet.has('barcode') ||
    headerSet.has('stok');
  if (hasProductSignature) {
    throw new Error(
      'File ini terdeteksi sebagai template Produk / Retail, bukan template Gagal Debet. Silakan unduh dan gunakan Template Import Gagal Debet (.xlsx).'
    );
  }

  const requiredCols = ['nrp', 'jenis_transaksi', 'nominal', 'keterangan'];
  const missingCols = requiredCols.filter((col) => !headerSet.has(col));
  if (missingCols.length > 0) {
    throw new Error(
      `Struktur kolom Excel tidak sesuai template Gagal Debet. Kolom wajib yang tidak ditemukan: ${missingCols.join(', ')}.`
    );
  }
}

/**
 * Membaca file Excel Import Gagal Debet, memvalidasi header secara ketat,
 * dan memetakan setiap baris terhadap daftar master anggota (berdasarkan NRP).
 */
export async function parseFailedDebitImportFile(
  file: File | ArrayBuffer | Uint8Array,
  memberMapByNrp: Map<string, FailedDebitMemberLookup>
): Promise<ParsedFailedDebitImportResult> {
  const buffer = await readFileAsArrayBuffer(file);
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });

  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('File Excel tidak memiliki lembar kerja (sheet).');
  }

  const worksheet = workbook.Sheets[firstSheetName];
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    defval: '',
    raw: true,
  });

  if (!rawMatrix || rawMatrix.length === 0) {
    throw new Error('Lembar kerja Excel kosong.');
  }

  const rawHeaderRow = Array.isArray(rawMatrix[0]) ? rawMatrix[0] : [];
  const normalizedHeaders = rawHeaderRow.map(normalizeHeaderKey);
  validateImportHeaders(normalizedHeaders);

  const colIndexMap = new Map<string, number>();
  normalizedHeaders.forEach((h, idx) => {
    if (h && !colIndexMap.has(h)) {
      colIndexMap.set(h, idx);
    }
  });

  const getCell = (row: unknown[], colName: string): unknown => {
    const idx = colIndexMap.get(colName);
    if (idx === undefined) return '';
    return row[idx];
  };

  const rows: ParsedFailedDebitImportRow[] = [];

  for (let i = 1; i < rawMatrix.length; i++) {
    const rawRow = rawMatrix[i];
    if (!Array.isArray(rawRow)) continue;

    const isEmptyRow = rawRow.every((cell) => String(cell ?? '').trim() === '');
    if (isEmptyRow) continue;

    const rowNumber = i + 1;
    const nrp = normalizeNrp(getCell(rawRow, 'nrp'));
    const namaExcel = String(getCell(rawRow, 'nama') ?? '').trim();
    const rawTanggal = getCell(rawRow, 'tanggal');
    const rawJenis = String(getCell(rawRow, 'jenis_transaksi') ?? '').trim();
    const rawNominal = getCell(rawRow, 'nominal');
    const rawMethod = getCell(rawRow, 'metode_bayar');
    const rawKeterangan = String(getCell(rawRow, 'keterangan') ?? '').trim();

    const errors: string[] = [];

    const member = nrp ? memberMapByNrp.get(nrp) : undefined;
    if (!nrp) {
      errors.push('NRP wajib diisi');
    } else if (!member) {
      errors.push('NRP tidak ditemukan di master anggota');
    }

    const jenisTransaksi = normalizeImportTxType(rawJenis);
    if (!jenisTransaksi) {
      errors.push('Jenis transaksi harus TALANGAN atau PEMBAYARAN');
    }

    const parsedAmount = parseNumericAmount(rawNominal);
    if (parsedAmount === null || parsedAmount < 0) {
      errors.push('Nominal harus berupa angka >= 0');
    } else if (jenisTransaksi === 'PEMBAYARAN' && parsedAmount <= 0) {
      errors.push('Nominal PEMBAYARAN harus lebih besar dari Rp 0');
    }

    let finalKeterangan = rawKeterangan;
    if (jenisTransaksi === 'TALANGAN' && !finalKeterangan) {
      errors.push('Keterangan wajib diisi untuk transaksi TALANGAN');
    } else if (jenisTransaksi === 'PEMBAYARAN' && !finalKeterangan) {
      finalKeterangan = 'Pembayaran Gagal Debet (Import Excel)';
    }

    const tanggal = parseExcelDateToYmd(rawTanggal);
    const metodeBayar = normalizePaymentMethod(rawMethod);

    const status: 'valid' | 'invalid' = errors.length === 0 ? 'valid' : 'invalid';

    rows.push({
      rowNumber,
      nrp,
      namaExcel,
      namaAnggota: member?.nama || namaExcel || '-',
      memberId: member?.id || null,
      tanggal,
      jenis_transaksi: jenisTransaksi,
      rawJenisTransaksi: rawJenis,
      nominal: parsedAmount ?? 0,
      metode_bayar: metodeBayar,
      keterangan: finalKeterangan,
      status,
      errorReason: errors.length > 0 ? errors.join('; ') : undefined,
    });
  }

  if (rows.length === 0) {
    throw new Error('Tidak ditemukan baris data di bawah header Excel.');
  }

  return {
    rows,
    validRows: rows.filter((r) => r.status === 'valid'),
    invalidRows: rows.filter((r) => r.status === 'invalid'),
    totalRows: rows.length,
  };
}
