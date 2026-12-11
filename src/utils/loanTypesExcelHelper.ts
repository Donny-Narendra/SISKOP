import type ExcelJSType from 'exceljs';
import type { FinancingScheme, LoanType } from '../services/koperasiService';
import {
  exportMarkedImportAnalysisExcel,
  type MarkedExcelColumnDef,
  type MarkedImportRow,
} from './markedExcelAnalysisExporter';

export const LOAN_TYPE_EXCEL_COLUMNS = [
  'kode',
  'nama',
  'skema_pembiayaan',
  'tenor_maksimal',
  'margin_persen',
  'status',
] as const;

export type LoanTypeExcelColumn = (typeof LOAN_TYPE_EXCEL_COLUMNS)[number];

export const LOAN_TYPE_SHEET_NAME = 'Jenis Pinjaman';
export const LOAN_TYPE_GUIDE_SHEET_NAME = 'Panduan';

export const VALID_FINANCING_SCHEMES: readonly FinancingScheme[] = [
  'CASH_ZERO_INTEREST',
  'GOODS_MARKUP',
] as const;

export type LoanTypeImportRowStatus = 'NEW' | 'UPDATE' | 'UNCHANGED' | 'INVALID';

export interface ParsedLoanTypeRow {
  excelRowNumber: number;
  code: string;
  name: string;
  financing_scheme: FinancingScheme;
  max_duration_months: number;
  default_markup_percent: number;
  is_active: boolean;
  status: LoanTypeImportRowStatus;
  errorMessage?: string;
}

export interface ParsedLoanTypesResult {
  rows: ParsedLoanTypeRow[];
  validToImportRows: ParsedLoanTypeRow[];
  summary: {
    total: number;
    newCount: number;
    updateCount: number;
    unchangedCount: number;
    invalidCount: number;
  };
}

interface LoanTypeExcelRowData {
  kode: string;
  nama: string;
  skema_pembiayaan: FinancingScheme;
  tenor_maksimal: number;
  margin_persen: number;
  status: 'AKTIF' | 'NONAKTIF';
}

const TEMPLATE_SAMPLE_ROWS: LoanTypeExcelRowData[] = [
  {
    kode: 'REGULER',
    nama: 'Pinjaman Reguler',
    skema_pembiayaan: 'CASH_ZERO_INTEREST',
    tenor_maksimal: 24,
    margin_persen: 0,
    status: 'AKTIF',
  },
  {
    kode: 'BARANG',
    nama: 'Pembiayaan Barang',
    skema_pembiayaan: 'GOODS_MARKUP',
    tenor_maksimal: 12,
    margin_persen: 0,
    status: 'AKTIF',
  },
  {
    kode: 'DARURAT',
    nama: 'Pinjaman Darurat',
    skema_pembiayaan: 'CASH_ZERO_INTEREST',
    tenor_maksimal: 6,
    margin_persen: 0,
    status: 'AKTIF',
  },
];

const SCHEME_ALIASES: Record<string, FinancingScheme> = {
  CASH_ZERO_INTEREST: 'CASH_ZERO_INTEREST',
  CASH: 'CASH_ZERO_INTEREST',
  TUNAI: 'CASH_ZERO_INTEREST',
  'TUNAI 0% BUNGA': 'CASH_ZERO_INTEREST',
  'PINJAMAN TUNAI': 'CASH_ZERO_INTEREST',
  'PINJAMAN TUNAI (0% BUNGA)': 'CASH_ZERO_INTEREST',
  '0% BUNGA': 'CASH_ZERO_INTEREST',
  GOODS_MARKUP: 'GOODS_MARKUP',
  GOODS: 'GOODS_MARKUP',
  BARANG: 'GOODS_MARKUP',
  MARKUP: 'GOODS_MARKUP',
  'PEMBIAYAAN BARANG': 'GOODS_MARKUP',
  'PEMBIAYAAN BARANG (MARKUP MARGIN)': 'GOODS_MARKUP',
};

const HEADER_ALIASES: Record<string, LoanTypeExcelColumn> = {
  kode: 'kode',
  code: 'kode',
  nama: 'nama',
  name: 'nama',
  nama_pinjaman: 'nama',
  skema_pembiayaan: 'skema_pembiayaan',
  skema: 'skema_pembiayaan',
  financing_scheme: 'skema_pembiayaan',
  tenor_maksimal: 'tenor_maksimal',
  max_duration_months: 'tenor_maksimal',
  max_tenor: 'tenor_maksimal',
  tenor: 'tenor_maksimal',
  margin_persen: 'margin_persen',
  default_markup_percent: 'margin_persen',
  margin: 'margin_persen',
  markup: 'margin_persen',
  status: 'status',
  is_active: 'status',
  aktif: 'status',
};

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

function extractCellScalar(value: ExcelJSType.CellValue): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return extractCellScalar(value.result as ExcelJSType.CellValue);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || '').join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
  }
  return String(value);
}

function normalizeHeaderKey(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

function parseFinancingScheme(raw: unknown): FinancingScheme | null {
  const normalized = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (!normalized) return 'CASH_ZERO_INTEREST';
  return SCHEME_ALIASES[normalized] ?? null;
}

function parseTenorMonths(raw: unknown): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return null;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 1) return null;
    return Math.trunc(raw);
  }
  const cleaned = String(raw)
    .trim()
    .replace(/bulan/gi, '')
    .replace(/\s+/g, '');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 1) return null;
  return Math.trunc(num);
}

function parseMarginPercent(raw: unknown): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return 0;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return Number(raw.toFixed(2));
  }
  const cleaned = String(raw)
    .trim()
    .replace(/%/g, '')
    .replace(/\s+/g, '')
    .replace(/,/g, '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Number(num.toFixed(2));
}

function parseIsActive(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  const str = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (!str) return true;
  if (['AKTIF', 'ACTIVE', 'YA', 'Y', 'YES', 'TRUE', '1'].includes(str)) return true;
  if (
    ['NONAKTIF', 'NON-AKTIF', 'NON AKTIF', 'INACTIVE', 'TIDAK', 'T', 'NO', 'FALSE', '0'].includes(
      str
    )
  ) {
    return false;
  }
  return null;
}

function buildGuideSheet(wb: ExcelJSType.Workbook): void {
  const guide = wb.addWorksheet(LOAN_TYPE_GUIDE_SHEET_NAME);
  guide.columns = [
    { header: 'Kolom', key: 'kolom', width: 22 },
    { header: 'Wajib', key: 'wajib', width: 12 },
    { header: 'Format / Nilai Valid', key: 'format', width: 52 },
    { header: 'Keterangan', key: 'keterangan', width: 52 },
  ];

  const headerRow = guide.getRow(1);
  headerRow.height = 24;
  headerRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
  });

  const guideRows = [
    {
      kolom: 'kode',
      wajib: 'Ya',
      format: 'Teks unik huruf kapital (misal: REGULER, BARANG, DARURAT)',
      keterangan: 'Kunci unik produk pinjaman. Digunakan untuk deteksi pembaruan saat impor ulang.',
    },
    {
      kolom: 'nama',
      wajib: 'Ya',
      format: 'Teks bebas (misal: Pinjaman Reguler)',
      keterangan: 'Nama tampilan produk pinjaman.',
    },
    {
      kolom: 'skema_pembiayaan',
      wajib: 'Ya',
      format: 'CASH_ZERO_INTEREST | GOODS_MARKUP',
      keterangan:
        'CASH_ZERO_INTEREST = Pinjaman Tunai 0% Bunga (sesuai aturan SISKOP); GOODS_MARKUP = Pembiayaan Barang.',
    },
    {
      kolom: 'tenor_maksimal',
      wajib: 'Ya',
      format: 'Bilangan bulat >= 1 (satuan bulan, misal: 24)',
      keterangan: 'Batas maksimal tenor angsuran dalam bulan.',
    },
    {
      kolom: 'margin_persen',
      wajib: 'Tidak (0)',
      format: 'Angka desimal >= 0 (tanpa simbol %, misal: 0 atau 2.5)',
      keterangan: 'Default margin markup (%) untuk GOODS_MARKUP; isi 0 untuk CASH_ZERO_INTEREST (0% bunga).',
    },
    {
      kolom: 'status',
      wajib: 'Tidak (AKTIF)',
      format: 'AKTIF | NONAKTIF (juga menerima TRUE/FALSE, 1/0)',
      keterangan: 'Menentukan apakah produk pinjaman aktif ditawarkan.',
    },
  ];

  guideRows.forEach((item) => {
    const row = guide.addRow(item);
    row.font = { name: 'Calibri', size: 10 };
    row.alignment = { vertical: 'middle', wrapText: true };
  });
}

function buildCanonicalLoanTypesSheet(
  wb: ExcelJSType.Workbook,
  rows: LoanTypeExcelRowData[]
): void {
  const ws = wb.addWorksheet(LOAN_TYPE_SHEET_NAME);
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  ws.columns = [
    { header: 'kode', key: 'kode', width: 20 },
    { header: 'nama', key: 'nama', width: 32 },
    { header: 'skema_pembiayaan', key: 'skema_pembiayaan', width: 24 },
    { header: 'tenor_maksimal', key: 'tenor_maksimal', width: 18 },
    { header: 'margin_persen', key: 'margin_persen', width: 16 },
    { header: 'status', key: 'status', width: 14 },
  ];

  const headerRow = ws.getRow(1);
  headerRow.height = 24;
  headerRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF334155' } },
      left: { style: 'thin', color: { argb: 'FF334155' } },
      bottom: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });

  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: LOAN_TYPE_EXCEL_COLUMNS.length },
  };

  rows.forEach((item) => {
    const row = ws.addRow(item);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10 };
    row.getCell('kode').numFmt = '@';
    row.getCell('kode').alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell('nama').alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell('skema_pembiayaan').alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell('tenor_maksimal').numFmt = '0';
    row.getCell('tenor_maksimal').alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell('margin_persen').numFmt = '0.##';
    row.getCell('margin_persen').alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell('status').alignment = { horizontal: 'center', vertical: 'middle' };
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  buildGuideSheet(wb);
}

export async function exportLoanTypesTemplate(options?: {
  autoSave?: boolean;
}): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  buildCanonicalLoanTypesSheet(wb, TEMPLATE_SAMPLE_ROWS);

  if (options?.autoSave !== false) {
    await triggerWorkbookDownload(wb, 'template_jenis_pinjaman.xlsx');
  }
  return wb;
}

export async function exportLoanTypesToExcel(
  loanTypes: LoanType[],
  options?: { autoSave?: boolean; date?: Date }
): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();

  const rows: LoanTypeExcelRowData[] = (loanTypes || []).map((lt) => {
    const scheme: FinancingScheme =
      lt.financing_scheme === 'GOODS_MARKUP' ? 'GOODS_MARKUP' : 'CASH_ZERO_INTEREST';
    return {
      kode: String(lt.code || '').trim().toUpperCase(),
      nama: String(lt.name || '').trim(),
      skema_pembiayaan: scheme,
      tenor_maksimal: Math.max(1, Math.trunc(Number(lt.max_duration_months ?? 24))),
      margin_persen:
        scheme === 'CASH_ZERO_INTEREST'
          ? 0
          : Math.max(0, Number(Number(lt.default_markup_percent ?? 0).toFixed(2))),
      status: lt.is_active !== false ? 'AKTIF' : 'NONAKTIF',
    };
  });

  buildCanonicalLoanTypesSheet(wb, rows);

  if (options?.autoSave !== false) {
    const today = getLocalTodayYmd(options?.date);
    await triggerWorkbookDownload(wb, `export_jenis_pinjaman_${today}.xlsx`);
  }
  return wb;
}

export async function parseLoanTypesExcel(
  fileOrBuffer: File | ArrayBuffer | Uint8Array,
  existingLoanTypes: LoanType[]
): Promise<ParsedLoanTypesResult> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();

  let buffer: ArrayBuffer;
  if (typeof File !== 'undefined' && fileOrBuffer instanceof File) {
    buffer = await fileOrBuffer.arrayBuffer();
  } else if (fileOrBuffer instanceof Uint8Array) {
    buffer = fileOrBuffer.buffer.slice(
      fileOrBuffer.byteOffset,
      fileOrBuffer.byteOffset + fileOrBuffer.byteLength
    ) as ArrayBuffer;
  } else {
    buffer = fileOrBuffer as ArrayBuffer;
  }

  await wb.xlsx.load(buffer);

  const worksheet =
    wb.worksheets.find(
      (ws) => ws.name.trim().toLowerCase() === LOAN_TYPE_SHEET_NAME.toLowerCase()
    ) || wb.worksheets[0];

  if (!worksheet) {
    throw new Error('File Excel tidak memiliki worksheet.');
  }

  const headerRow = worksheet.getRow(1);
  const colIndexMap = new Map<LoanTypeExcelColumn, number>();

  headerRow.eachCell((cell, colNumber) => {
    const rawHeader = normalizeHeaderKey(extractCellScalar(cell.value));
    const canonical = HEADER_ALIASES[rawHeader];
    if (canonical && !colIndexMap.has(canonical)) {
      colIndexMap.set(canonical, colNumber);
    }
  });

  if (!colIndexMap.has('kode') || !colIndexMap.has('nama') || !colIndexMap.has('tenor_maksimal')) {
    throw new Error(
      'Header kolom wajib tidak ditemukan. Pastikan Sheet 1 memiliki kolom: kode, nama, skema_pembiayaan, tenor_maksimal, margin_persen, status.'
    );
  }

  const existingByCode = new Map<string, LoanType>();
  for (const lt of existingLoanTypes || []) {
    const key = String(lt.code || '').trim().toUpperCase();
    if (key) existingByCode.set(key, lt);
  }

  const parsedRows: ParsedLoanTypeRow[] = [];
  const lastRowNumber = worksheet.rowCount;

  for (let rowNum = 2; rowNum <= lastRowNumber; rowNum++) {
    const row = worksheet.getRow(rowNum);
    const rawKode = extractCellScalar(row.getCell(colIndexMap.get('kode')!).value);
    const rawNama = extractCellScalar(row.getCell(colIndexMap.get('nama')!).value);
    const rawScheme = colIndexMap.has('skema_pembiayaan')
      ? extractCellScalar(row.getCell(colIndexMap.get('skema_pembiayaan')!).value)
      : 'CASH_ZERO_INTEREST';
    const rawTenor = extractCellScalar(row.getCell(colIndexMap.get('tenor_maksimal')!).value);
    const rawMargin = colIndexMap.has('margin_persen')
      ? extractCellScalar(row.getCell(colIndexMap.get('margin_persen')!).value)
      : 0;
    const rawStatus = colIndexMap.has('status')
      ? extractCellScalar(row.getCell(colIndexMap.get('status')!).value)
      : 'AKTIF';

    const allEmpty = [rawKode, rawNama, rawScheme, rawTenor, rawMargin, rawStatus].every(
      (v) => v === null || String(v).trim() === ''
    );
    if (allEmpty) continue;

    const code = String(rawKode ?? '').trim().toUpperCase();
    const name = String(rawNama ?? '').trim();
    const parsedScheme = parseFinancingScheme(rawScheme);
    const parsedTenor = parseTenorMonths(rawTenor);
    const parsedMargin = parseMarginPercent(rawMargin);
    const parsedActive = parseIsActive(rawStatus);

    const errors: string[] = [];
    if (!code) errors.push('Kode wajib diisi');
    if (!name) errors.push('Nama wajib diisi');
    if (!parsedScheme) {
      errors.push(
        `Skema '${String(rawScheme ?? '').trim()}' tidak valid (gunakan: CASH_ZERO_INTEREST atau GOODS_MARKUP)`
      );
    }
    if (parsedTenor === null) {
      errors.push('Tenor maksimal harus bilangan bulat >= 1 bulan');
    }
    if (parsedMargin === null) {
      errors.push('Margin persen harus angka >= 0');
    }
    if (parsedActive === null) {
      errors.push("Status harus 'AKTIF' atau 'NONAKTIF'");
    }

    const effectiveMargin =
      parsedScheme === 'CASH_ZERO_INTEREST' ? 0 : (parsedMargin ?? 0);

    if (errors.length > 0) {
      parsedRows.push({
        excelRowNumber: rowNum,
        code,
        name,
        financing_scheme: parsedScheme || 'CASH_ZERO_INTEREST',
        max_duration_months: parsedTenor ?? 24,
        default_markup_percent: effectiveMargin,
        is_active: parsedActive ?? true,
        status: 'INVALID',
        errorMessage: errors.join('; '),
      });
      continue;
    }

    const existing = existingByCode.get(code);
    let rowStatus: LoanTypeImportRowStatus = 'NEW';
    if (existing) {
      const existingName = String(existing.name || '').trim();
      const existingScheme: FinancingScheme =
        existing.financing_scheme === 'GOODS_MARKUP' ? 'GOODS_MARKUP' : 'CASH_ZERO_INTEREST';
      const existingTenor = Math.max(1, Math.trunc(Number(existing.max_duration_months ?? 24)));
      const existingMargin =
        existingScheme === 'CASH_ZERO_INTEREST'
          ? 0
          : Math.max(0, Number(Number(existing.default_markup_percent ?? 0).toFixed(2)));
      const existingActive = existing.is_active !== false;

      const isIdentical =
        existingName === name &&
        existingScheme === parsedScheme &&
        existingTenor === parsedTenor &&
        existingMargin === effectiveMargin &&
        existingActive === parsedActive;

      rowStatus = isIdentical ? 'UNCHANGED' : 'UPDATE';
    }

    parsedRows.push({
      excelRowNumber: rowNum,
      code,
      name,
      financing_scheme: parsedScheme!,
      max_duration_months: parsedTenor!,
      default_markup_percent: effectiveMargin,
      is_active: parsedActive!,
      status: rowStatus,
    });
  }

  // Deteksi duplikat kode di dalam file Excel (tandai baris duplikat lebih awal sebagai INVALID, simpan baris terakhir)
  const codeIndicesMap = new Map<string, number[]>();
  parsedRows.forEach((item, idx) => {
    if (!item.code) return;
    const list = codeIndicesMap.get(item.code) || [];
    list.push(idx);
    codeIndicesMap.set(item.code, list);
  });

  codeIndicesMap.forEach((indices) => {
    if (indices.length <= 1) return;
    const lastIdx = indices[indices.length - 1];
    const lastExcelRow = parsedRows[lastIdx].excelRowNumber;
    for (let i = 0; i < indices.length - 1; i++) {
      const target = parsedRows[indices[i]];
      const dupMsg = `Kode duplikat di dalam file (baris ${lastExcelRow} dipakai)`;
      target.status = 'INVALID';
      target.errorMessage = target.errorMessage ? `${target.errorMessage}; ${dupMsg}` : dupMsg;
    }
  });

  const validToImportRows = parsedRows.filter(
    (r) => r.status === 'NEW' || r.status === 'UPDATE'
  );

  const summary = {
    total: parsedRows.length,
    newCount: parsedRows.filter((r) => r.status === 'NEW').length,
    updateCount: parsedRows.filter((r) => r.status === 'UPDATE').length,
    unchangedCount: parsedRows.filter((r) => r.status === 'UNCHANGED').length,
    invalidCount: parsedRows.filter((r) => r.status === 'INVALID').length,
  };

  return {
    rows: parsedRows,
    validToImportRows,
    summary,
  };
}

export async function exportMarkedLoanTypesAnalysisExcel(
  rows: ParsedLoanTypeRow[],
  options?: { autoSave?: boolean }
): Promise<ExcelJSType.Workbook> {
  const columns: Array<MarkedExcelColumnDef<Record<string, unknown>>> = [
    { key: 'kode', header: 'kode', width: 20, isText: true },
    { key: 'nama', header: 'nama', width: 32 },
    { key: 'skema_pembiayaan', header: 'skema_pembiayaan', width: 24 },
    { key: 'tenor_maksimal', header: 'tenor_maksimal', width: 18, numFmt: '0' },
    { key: 'margin_persen', header: 'margin_persen', width: 16, numFmt: '0.##' },
    { key: 'status', header: 'status', width: 14 },
  ];

  const markedRows: Array<MarkedImportRow<Record<string, unknown>>> = rows.map((r) => ({
    excelRowNumber: r.excelRowNumber,
    data: {
      kode: r.code,
      nama: r.name,
      skema_pembiayaan: r.financing_scheme,
      tenor_maksimal: r.max_duration_months,
      margin_persen: r.default_markup_percent,
      status: r.is_active ? 'AKTIF' : 'NONAKTIF',
    },
    status: r.status === 'INVALID' ? 'SKIPPED' : 'VALID',
    statusLabel:
      r.status === 'NEW'
        ? 'BARU'
        : r.status === 'UPDATE'
          ? 'PERBARUI'
          : r.status === 'UNCHANGED'
            ? 'TIDAK BERUBAH'
            : 'ERROR / DILEWATI',
    reasonLabel:
      r.errorMessage || (r.status === 'UNCHANGED' ? 'Tidak ada perubahan' : 'Siap impor'),
  }));

  const today = getLocalTodayYmd();
  return exportMarkedImportAnalysisExcel({
    fileName: `analisis_impor_jenis_pinjaman_${today}.xlsx`,
    columns,
    rows: markedRows,
    autoSave: options?.autoSave ?? true,
  });
}
