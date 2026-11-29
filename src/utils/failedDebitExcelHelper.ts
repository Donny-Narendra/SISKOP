import * as XLSX from 'xlsx';
import type ExcelJSType from 'exceljs';
import type {
  FailedDebitRecord,
  FailedDebitStatus,
  FailedDebitTransaction,
} from '../services/failedDebitService';

export const FAILED_DEBIT_EXCEL_HEADERS = [
  'nrp',
  'nama',
  'pangkat',
  'total_talangan',
  'sudah_dibayar',
  'sisa_hutang',
  'status',
  'catatan',
] as const;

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

export interface ParsedFailedDebitImportRow {
  rowNumber: number;
  nrp: string;
  namaExcel: string;
  namaAnggota: string;
  pangkat: string;
  memberId: string | null;
  totalTalangan: number;
  sudahDibayar: number;
  sisaHutang: number;
  debitStatus: FailedDebitStatus;
  rawStatus: string;
  catatan: string;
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
 * Menghasilkan workbook Excel (.xlsx) 1 sheet bersih (`Data_Gagal_Debet`)
 * dengan 8 kolom baku seragam pada baris ke-1 (tanpa kop laporan dan tanpa baris TOTAL)
 * sehingga file hasil ekspor dapat langsung diunggah kembali untuk import.
 */
export async function exportFailedDebitsToExcel(
  options: ExportFailedDebitsOptions
): Promise<ExcelJSType.Workbook> {
  const { summaryRows, autoSave = true } = options;

  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const todayYmd = getLocalTodayYmd();

  const ws = wb.addWorksheet('Data_Gagal_Debet', {
    views: [{ showGridLines: true }],
  });

  const headerRow = ws.addRow([...FAILED_DEBIT_EXCEL_HEADERS]);
  styleTableHeaderRow(headerRow);

  summaryRows.forEach((rec) => {
    const totalTalangan = Math.round(Number(rec.total_principal) || 0);
    const sudahDibayar = Math.round(Number(rec.total_paid) || 0);
    const sisaHutang =
      rec.remaining_balance !== undefined && rec.remaining_balance !== null
        ? Math.round(Number(rec.remaining_balance) || 0)
        : Math.max(0, totalTalangan - sudahDibayar);
    const statusText = rec.status === 'paid_off' ? 'LUNAS' : 'AKTIF';
    const catatan = String(rec.notes || '');

    const row = ws.addRow([
      String(rec.anggota?.nrp || ''),
      String(rec.anggota?.nama || ''),
      String(rec.anggota?.pangkat || ''),
      totalTalangan,
      sudahDibayar,
      sisaHutang,
      statusText,
      catatan,
    ]);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10 };

    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(1).numFmt = '@';
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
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

  ws.columns = [
    { width: 16 },
    { width: 28 },
    { width: 16 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
    { width: 14 },
    { width: 42 },
  ];

  if (autoSave) {
    await triggerWorkbookDownload(wb, `Data_Gagal_Debet_${todayYmd}.xlsx`);
  }

  return wb;
}

/**
 * Menghasilkan dan mengunduh template Excel (.xlsx) untuk Import Data Gagal Debet
 * dengan 8 header baku yang identik dengan file Export.
 */
export async function downloadFailedDebitImportTemplate(
  autoSave: boolean = true
): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const wsTemplate = wb.addWorksheet('Data_Gagal_Debet', {
    views: [{ showGridLines: true }],
  });

  const headerRow = wsTemplate.addRow([...FAILED_DEBIT_EXCEL_HEADERS]);
  styleTableHeaderRow(headerRow);

  const sampleRow = wsTemplate.addRow([
    '11223344',
    'CONTOH: BUDI SANTOSO',
    'AIPDA',
    500000,
    100000,
    400000,
    'AKTIF',
    'Talangan Angsuran Simpanan & Pinjaman',
  ]);
  sampleRow.height = 20;
  sampleRow.font = { name: 'Calibri', size: 10 };
  sampleRow.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  sampleRow.getCell(1).numFmt = '@';
  sampleRow.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
  sampleRow.getCell(3).alignment = { horizontal: 'left', vertical: 'middle' };
  sampleRow.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
  sampleRow.getCell(4).numFmt = '#,##0';
  sampleRow.getCell(5).alignment = { horizontal: 'right', vertical: 'middle' };
  sampleRow.getCell(5).numFmt = '#,##0';
  sampleRow.getCell(6).alignment = { horizontal: 'right', vertical: 'middle' };
  sampleRow.getCell(6).numFmt = '#,##0';
  sampleRow.getCell(7).alignment = { horizontal: 'center', vertical: 'middle' };
  sampleRow.getCell(8).alignment = { horizontal: 'left', vertical: 'middle' };
  applyDataRowBorders(sampleRow);

  wsTemplate.columns = [
    { width: 16 },
    { width: 28 },
    { width: 16 },
    { width: 20 },
    { width: 20 },
    { width: 20 },
    { width: 14 },
    { width: 42 },
  ];

  const wsGuide = wb.addWorksheet('Panduan_Pengisian', {
    views: [{ showGridLines: true }],
  });

  const guideHeader = wsGuide.addRow(['Kolom', 'Wajib?', 'Aturan & Nilai yang Didukung']);
  styleTableHeaderRow(guideHeader);

  const guideRows: Array<[string, string, string]> = [
    ['nrp', 'Wajib', 'NRP anggota yang terdaftar di Master Anggota (format Teks agar angka 0 di depan tidak hilang).'],
    ['nama', 'Opsional', 'Nama anggota untuk verifikasi visual (pencocokan sistem tetap menggunakan NRP).'],
    ['pangkat', 'Opsional', 'Pangkat anggota untuk referensi (boleh dikosongkan).'],
    ['total_talangan', 'Wajib', 'Total nilai talangan (angka >= 0 tanpa simbol mata uang).'],
    ['sudah_dibayar', 'Wajib', 'Total nominal yang sudah dibayarkan anggota (angka >= 0).'],
    ['sisa_hutang', 'Wajib', 'Sisa tanggungan gagal debet (jika dikosongkan otomatis dihitung: total_talangan - sudah_dibayar).'],
    ['status', 'Opsional', 'Isi AKTIF atau LUNAS. Jika kosong, otomatis LUNAS bila sisa_hutang = 0 dan total_talangan > 0.'],
    ['catatan', 'Opsional', 'Catatan/keterangan gagal debet untuk anggota terkait.'],
    ['Catatan Penting', '-', 'Hapus baris CONTOH sebelum mengunggah. File hasil Export Data juga dapat langsung diedit dan diunggah kembali.'],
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
    { width: 78 },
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

const HEADER_ALIAS_MAP: Record<(typeof FAILED_DEBIT_EXCEL_HEADERS)[number], string[]> = {
  nrp: ['nrp'],
  nama: ['nama', 'nama_anggota'],
  pangkat: ['pangkat'],
  total_talangan: ['total_talangan', 'total_talangan_rp', 'total_talangan__rp_', 'total_principal'],
  sudah_dibayar: ['sudah_dibayar', 'sudah_dibayar_rp', 'sudah_dibayar__rp_', 'total_paid'],
  sisa_hutang: [
    'sisa_hutang',
    'sisa_hutang_rp',
    'sisa_hutang_talangan_rp',
    'sisa_hutang_talangan__rp_',
    'remaining_balance',
  ],
  status: ['status'],
  catatan: ['catatan', 'catatan_terakhir', 'keterangan', 'notes'],
};

function findHeaderRowIndex(rawMatrix: unknown[][]): number {
  const maxScan = Math.min(rawMatrix.length, 20);
  for (let i = 0; i < maxScan; i++) {
    const row = rawMatrix[i];
    if (!Array.isArray(row)) continue;
    const normalized = row.map(normalizeHeaderKey);
    if (normalized.includes('nrp')) {
      return i;
    }
  }
  for (let i = 0; i < maxScan; i++) {
    const row = rawMatrix[i];
    if (Array.isArray(row) && row.some((c) => String(c ?? '').trim() !== '')) {
      return i;
    }
  }
  return 0;
}

function buildCanonicalColumnIndexMap(normalizedHeaders: string[]): Map<string, number> {
  const rawIdxMap = new Map<string, number>();
  normalizedHeaders.forEach((h, idx) => {
    if (h && !rawIdxMap.has(h)) {
      rawIdxMap.set(h, idx);
    }
  });

  const canonicalMap = new Map<string, number>();
  for (const [canonicalKey, aliases] of Object.entries(HEADER_ALIAS_MAP)) {
    for (const alias of aliases) {
      const idx = rawIdxMap.get(alias);
      if (idx !== undefined) {
        canonicalMap.set(canonicalKey, idx);
        break;
      }
    }
  }
  return canonicalMap;
}

function validateImportHeaders(
  normalizedHeaders: string[],
  canonicalColMap: Map<string, number>
): void {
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

  const requiredCols = ['nrp', 'total_talangan', 'sudah_dibayar', 'sisa_hutang'] as const;
  const missingCols = requiredCols.filter((col) => !canonicalColMap.has(col));
  if (missingCols.length > 0) {
    throw new Error(
      `Struktur kolom Excel tidak sesuai template Gagal Debet. Kolom wajib yang tidak ditemukan: ${missingCols.join(', ')}.`
    );
  }
}

/**
 * Membaca file Excel Import Gagal Debet (mendukung file hasil Export maupun Template Import),
 * memvalidasi struktur 8 kolom baku, dan memetakan setiap baris terhadap master anggota berdasarkan NRP.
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

  const headerRowIndex = findHeaderRowIndex(rawMatrix);
  const rawHeaderRow = Array.isArray(rawMatrix[headerRowIndex]) ? rawMatrix[headerRowIndex] : [];
  const normalizedHeaders = rawHeaderRow.map(normalizeHeaderKey);
  const colIndexMap = buildCanonicalColumnIndexMap(normalizedHeaders);
  validateImportHeaders(normalizedHeaders, colIndexMap);

  const getCell = (row: unknown[], colName: string): unknown => {
    const idx = colIndexMap.get(colName);
    if (idx === undefined) return '';
    return row[idx];
  };

  const rows: ParsedFailedDebitImportRow[] = [];

  for (let i = headerRowIndex + 1; i < rawMatrix.length; i++) {
    const rawRow = rawMatrix[i];
    if (!Array.isArray(rawRow)) continue;

    const isEmptyRow = rawRow.every((cell) => String(cell ?? '').trim() === '');
    if (isEmptyRow) continue;

    const firstCellText = String(rawRow[0] ?? '').trim().toUpperCase();
    const nrp = normalizeNrp(getCell(rawRow, 'nrp'));
    if (firstCellText === 'TOTAL' || nrp.toUpperCase() === 'TOTAL') {
      continue;
    }

    const rowNumber = i + 1;
    const namaExcel = String(getCell(rawRow, 'nama') ?? '').trim();
    const pangkat = String(getCell(rawRow, 'pangkat') ?? '').trim();
    const rawTotalTalangan = getCell(rawRow, 'total_talangan');
    const rawSudahDibayar = getCell(rawRow, 'sudah_dibayar');
    const rawSisaHutang = getCell(rawRow, 'sisa_hutang');
    const rawStatus = String(getCell(rawRow, 'status') ?? '').trim();
    const rawCatatan = String(getCell(rawRow, 'catatan') ?? '').trim();

    const errors: string[] = [];

    const member = nrp ? memberMapByNrp.get(nrp) : undefined;
    if (!nrp) {
      errors.push('NRP wajib diisi');
    } else if (!member) {
      errors.push('NRP tidak ditemukan di master anggota');
    }

    const parsedTotalTalangan = parseNumericAmount(rawTotalTalangan);
    if (parsedTotalTalangan === null || parsedTotalTalangan < 0) {
      errors.push('total_talangan harus berupa angka >= 0');
    }

    const isPaidBlank = String(rawSudahDibayar ?? '').trim() === '';
    const parsedSudahDibayar = isPaidBlank ? 0 : parseNumericAmount(rawSudahDibayar);
    if (parsedSudahDibayar === null || parsedSudahDibayar < 0) {
      errors.push('sudah_dibayar harus berupa angka >= 0');
    }

    const totalTalangan = parsedTotalTalangan ?? 0;
    const sudahDibayar = parsedSudahDibayar ?? 0;

    const isRemainingBlank = String(rawSisaHutang ?? '').trim() === '';
    const parsedSisaHutang = isRemainingBlank
      ? Math.max(0, totalTalangan - sudahDibayar)
      : parseNumericAmount(rawSisaHutang);
    if (parsedSisaHutang === null || parsedSisaHutang < 0) {
      errors.push('sisa_hutang harus berupa angka >= 0');
    }

    const sisaHutang = parsedSisaHutang ?? 0;

    const upperStatus = rawStatus.toUpperCase();
    const isExplicitPaidOff =
      upperStatus === 'LUNAS' ||
      upperStatus === 'PAID_OFF' ||
      upperStatus === 'SUDAH LUNAS' ||
      (upperStatus.includes('LUNAS') && !upperStatus.includes('BELUM'));

    const debitStatus: FailedDebitStatus =
      (sisaHutang === 0 && totalTalangan > 0) || isExplicitPaidOff
        ? 'paid_off'
        : 'active';

    const catatan =
      rawCatatan && rawCatatan !== '-' ? rawCatatan : 'Import Data Gagal Debet';

    const status: 'valid' | 'invalid' = errors.length === 0 ? 'valid' : 'invalid';

    rows.push({
      rowNumber,
      nrp,
      namaExcel,
      namaAnggota: member?.nama || namaExcel || '-',
      pangkat,
      memberId: member?.id || null,
      totalTalangan,
      sudahDibayar,
      sisaHutang,
      debitStatus,
      rawStatus,
      catatan,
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
