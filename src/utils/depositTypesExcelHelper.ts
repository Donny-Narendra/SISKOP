import type ExcelJSType from 'exceljs';
import type { DepositType } from '../services/depositManagementService';
import {
  inferDepositUsageMode,
  isValidDepositUsageMode,
  type DepositUsageMode,
} from '../shared/engines/depositSummaryEngine';
import {
  exportMarkedImportAnalysisExcel,
  type MarkedExcelColumnDef,
  type MarkedImportRow,
} from './markedExcelAnalysisExporter';

export const DEPOSIT_TYPE_EXCEL_COLUMNS = [
  'kode',
  'nama',
  'frekuensi',
  'default_jumlah',
  'bisa_ditarik',
  'status',
] as const;

export type DepositTypeExcelColumn = (typeof DEPOSIT_TYPE_EXCEL_COLUMNS)[number];
export type DepositTypeExcelParseColumn = DepositTypeExcelColumn | 'mode_penggunaan';

type DepositTypeWithUsageMode = DepositType & { usage_mode?: DepositUsageMode | string | null };

export const DEPOSIT_TYPE_SHEET_NAME = 'Jenis Simpanan';
export const DEPOSIT_TYPE_GUIDE_SHEET_NAME = 'Panduan';

export const VALID_DEPOSIT_FREQUENCIES = [
  'one_time',
  'once',
  'monthly',
  'yearly',
  'voluntary',
] as const;

export type DepositFrequencyType = (typeof VALID_DEPOSIT_FREQUENCIES)[number];

export type DepositTypeImportRowStatus = 'NEW' | 'UPDATE' | 'UNCHANGED' | 'INVALID';

export interface ParsedDepositTypeRow {
  excelRowNumber: number;
  code: string;
  name: string;
  frequency_type: string;
  default_amount: number;
  can_be_withdrawn: boolean;
  usage_mode: DepositUsageMode;
  is_active: boolean;
  status: DepositTypeImportRowStatus;
  errorMessage?: string;
}

export interface ParsedDepositTypesResult {
  rows: ParsedDepositTypeRow[];
  validToImportRows: ParsedDepositTypeRow[];
  summary: {
    total: number;
    newCount: number;
    updateCount: number;
    unchangedCount: number;
    invalidCount: number;
  };
}

interface DepositTypeExcelRowData {
  kode: string;
  nama: string;
  frekuensi: string;
  default_jumlah: number;
  bisa_ditarik: 'YA' | 'TIDAK';
  status: 'AKTIF' | 'NONAKTIF';
}

const TEMPLATE_SAMPLE_ROWS: DepositTypeExcelRowData[] = [
  {
    kode: 'POKOK',
    nama: 'Simpanan Pokok',
    frekuensi: 'one_time',
    default_jumlah: 100000,
    bisa_ditarik: 'TIDAK',
    status: 'AKTIF',
  },
  {
    kode: 'WAJIB',
    nama: 'Simpanan Wajib',
    frekuensi: 'monthly',
    default_jumlah: 50000,
    bisa_ditarik: 'TIDAK',
    status: 'AKTIF',
  },
  {
    kode: 'BELANJA',
    nama: 'Simpanan Belanja',
    frekuensi: 'voluntary',
    default_jumlah: 0,
    bisa_ditarik: 'YA',
    status: 'AKTIF',
  },
  {
    kode: 'LEBARAN',
    nama: 'Simpanan Lebaran',
    frekuensi: 'yearly',
    default_jumlah: 100000,
    bisa_ditarik: 'YA',
    status: 'AKTIF',
  },
];

const FREQUENCY_ALIASES: Record<string, DepositFrequencyType> = {
  one_time: 'one_time',
  'one time': 'one_time',
  sekali: 'one_time',
  'sekali di awal': 'one_time',
  once: 'once',
  monthly: 'monthly',
  bulanan: 'monthly',
  yearly: 'yearly',
  tahunan: 'yearly',
  voluntary: 'voluntary',
  'ditambah mandiri': 'voluntary',
  mandiri: 'voluntary',
  sukarela: 'voluntary',
};

const HEADER_ALIASES: Record<string, DepositTypeExcelParseColumn> = {
  kode: 'kode',
  code: 'kode',
  nama: 'nama',
  name: 'nama',
  nama_simpanan: 'nama',
  frekuensi: 'frekuensi',
  frequency: 'frekuensi',
  frequency_type: 'frekuensi',
  default_jumlah: 'default_jumlah',
  default_amount: 'default_jumlah',
  nominal_default: 'default_jumlah',
  jumlah: 'default_jumlah',
  bisa_ditarik: 'bisa_ditarik',
  can_be_withdrawn: 'bisa_ditarik',
  dapat_ditarik: 'bisa_ditarik',
  mode_penggunaan: 'mode_penggunaan',
  usage_mode: 'mode_penggunaan',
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

function parseFrequencyValue(raw: unknown): DepositFrequencyType | null {
  const normalized = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (!normalized) return null;
  return FREQUENCY_ALIASES[normalized] ?? null;
}

function parseAmountValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return 0;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return Math.round(raw);
  }
  const str = String(raw).trim();
  // Bersihkan prefix "Rp", spasi, dan pemisah ribuan Indonesia (50.000 -> 50000)
  const cleaned = str
    .replace(/rp\.?/gi, '')
    .replace(/\s+/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '')
    .replace(/,/g, '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

function parseCanBeWithdrawn(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  const str = String(raw ?? '')
    .trim()
    .toUpperCase();
  if (!str) return false;
  if (['YA', 'Y', 'YES', 'TRUE', '1', 'BISA'].includes(str)) return true;
  if (['TIDAK', 'T', 'NO', 'FALSE', '0'].includes(str)) return false;
  return null;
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
  if (['NONAKTIF', 'NON-AKTIF', 'NON AKTIF', 'INACTIVE', 'TIDAK', 'T', 'NO', 'FALSE', '0'].includes(str)) {
    return false;
  }
  return null;
}

function buildGuideSheet(wb: ExcelJSType.Workbook): void {
  const guide = wb.addWorksheet(DEPOSIT_TYPE_GUIDE_SHEET_NAME);
  guide.columns = [
    { header: 'Kolom', key: 'kolom', width: 20 },
    { header: 'Wajib', key: 'wajib', width: 12 },
    { header: 'Format / Nilai Valid', key: 'format', width: 52 },
    { header: 'Keterangan', key: 'keterangan', width: 50 },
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
      format: 'Teks unik huruf kapital (misal: POKOK, WAJIB, BELANJA)',
      keterangan: 'Kunci unik produk simpanan. Digunakan untuk mendeteksi pembaruan saat impor ulang.',
    },
    {
      kolom: 'nama',
      wajib: 'Ya',
      format: 'Teks bebas (misal: Simpanan Wajib)',
      keterangan: 'Nama tampilan jenis simpanan.',
    },
    {
      kolom: 'frekuensi',
      wajib: 'Ya',
      format: 'monthly | yearly | one_time | once | voluntary',
      keterangan:
        'monthly = Bulanan, yearly = Tahunan, one_time/once = Sekali di Awal, voluntary = Ditambah Mandiri.',
    },
    {
      kolom: 'default_jumlah',
      wajib: 'Tidak (0)',
      format: 'Angka bulat >= 0 (tanpa Rp/titik, misal: 50000)',
      keterangan: 'Nominal tagihan default produk simpanan (isi 0 untuk voluntary).',
    },
    {
      kolom: 'bisa_ditarik',
      wajib: 'Tidak (TIDAK)',
      format: 'YA | TIDAK (juga menerima TRUE/FALSE, 1/0)',
      keterangan: 'Menentukan apakah simpanan dapat ditarik sewaktu-waktu oleh anggota.',
    },
    {
      kolom: 'status',
      wajib: 'Tidak (AKTIF)',
      format: 'AKTIF | NONAKTIF (juga menerima TRUE/FALSE, 1/0)',
      keterangan: 'Menentukan apakah produk simpanan aktif digunakan.',
    },
    {
      kolom: 'mode_penggunaan',
      wajib: 'Tidak (otomatis)',
      format: 'TIDAK_DITARIK | KHUSUS_BELANJA_POS | PENCAIRAN_MASSAL',
      keterangan:
        'Opsional. Jika dikosongkan, sistem menentukan otomatis dari kode (BELANJA->KHUSUS_BELANJA_POS, LEBARAN->PENCAIRAN_MASSAL, lainnya->TIDAK_DITARIK).',
    },
  ];

  guideRows.forEach((item) => {
    const row = guide.addRow(item);
    row.font = { name: 'Calibri', size: 10 };
    row.alignment = { vertical: 'middle', wrapText: true };
  });
}

function buildCanonicalDepositTypesSheet(
  wb: ExcelJSType.Workbook,
  rows: DepositTypeExcelRowData[]
): void {
  const ws = wb.addWorksheet(DEPOSIT_TYPE_SHEET_NAME);
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  ws.columns = [
    { header: 'kode', key: 'kode', width: 18 },
    { header: 'nama', key: 'nama', width: 30 },
    { header: 'frekuensi', key: 'frekuensi', width: 16 },
    { header: 'default_jumlah', key: 'default_jumlah', width: 18 },
    { header: 'bisa_ditarik', key: 'bisa_ditarik', width: 16 },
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
    to: { row: 1, column: DEPOSIT_TYPE_EXCEL_COLUMNS.length },
  };

  rows.forEach((item) => {
    const row = ws.addRow(item);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10 };
    row.getCell('kode').numFmt = '@';
    row.getCell('kode').alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell('nama').alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell('frekuensi').alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell('default_jumlah').numFmt = '#,##0';
    row.getCell('default_jumlah').alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell('bisa_ditarik').alignment = { horizontal: 'center', vertical: 'middle' };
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

export async function exportDepositTypesTemplate(options?: {
  autoSave?: boolean;
}): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  buildCanonicalDepositTypesSheet(wb, TEMPLATE_SAMPLE_ROWS);

  if (options?.autoSave !== false) {
    await triggerWorkbookDownload(wb, 'template_jenis_simpanan.xlsx');
  }
  return wb;
}

export async function exportDepositTypesToExcel(
  depositTypes: DepositType[],
  options?: { autoSave?: boolean; date?: Date }
): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();

  const rows: DepositTypeExcelRowData[] = (depositTypes || []).map((dt) => ({
    kode: String(dt.code || '').trim().toUpperCase(),
    nama: String(dt.name || '').trim(),
    frekuensi: String(dt.frequency_type || 'monthly').trim().toLowerCase(),
    default_jumlah: Math.max(0, Math.round(Number(dt.default_amount ?? 0))),
    bisa_ditarik: dt.can_be_withdrawn ? 'YA' : 'TIDAK',
    status: dt.is_active !== false ? 'AKTIF' : 'NONAKTIF',
  }));

  buildCanonicalDepositTypesSheet(wb, rows);

  if (options?.autoSave !== false) {
    const today = getLocalTodayYmd(options?.date);
    await triggerWorkbookDownload(wb, `export_jenis_simpanan_${today}.xlsx`);
  }
  return wb;
}

export async function parseDepositTypesExcel(
  fileOrBuffer: File | ArrayBuffer | Uint8Array,
  existingDepositTypes: DepositType[]
): Promise<ParsedDepositTypesResult> {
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
      (ws) => ws.name.trim().toLowerCase() === DEPOSIT_TYPE_SHEET_NAME.toLowerCase()
    ) || wb.worksheets[0];

  if (!worksheet) {
    throw new Error('File Excel tidak memiliki worksheet.');
  }

  const headerRow = worksheet.getRow(1);
  const colIndexMap = new Map<DepositTypeExcelParseColumn, number>();

  headerRow.eachCell((cell, colNumber) => {
    const rawHeader = normalizeHeaderKey(extractCellScalar(cell.value));
    const canonical = HEADER_ALIASES[rawHeader];
    if (canonical && !colIndexMap.has(canonical)) {
      colIndexMap.set(canonical, colNumber);
    }
  });

  if (!colIndexMap.has('kode') || !colIndexMap.has('nama') || !colIndexMap.has('frekuensi')) {
    throw new Error(
      'Header kolom wajib tidak ditemukan. Pastikan Sheet 1 memiliki kolom: kode, nama, frekuensi, default_jumlah, bisa_ditarik, status.'
    );
  }

  const existingByCode = new Map<string, DepositTypeWithUsageMode>();
  for (const dt of (existingDepositTypes || []) as DepositTypeWithUsageMode[]) {
    const key = String(dt.code || '').trim().toUpperCase();
    if (key) existingByCode.set(key, dt);
  }

  const parsedRows: ParsedDepositTypeRow[] = [];
  const lastRowNumber = worksheet.rowCount;

  for (let rowNum = 2; rowNum <= lastRowNumber; rowNum++) {
    const row = worksheet.getRow(rowNum);
    const rawKode = extractCellScalar(row.getCell(colIndexMap.get('kode')!).value);
    const rawNama = extractCellScalar(row.getCell(colIndexMap.get('nama')!).value);
    const rawFreq = extractCellScalar(row.getCell(colIndexMap.get('frekuensi')!).value);
    const rawDefault = colIndexMap.has('default_jumlah')
      ? extractCellScalar(row.getCell(colIndexMap.get('default_jumlah')!).value)
      : 0;
    const rawWithdrawable = colIndexMap.has('bisa_ditarik')
      ? extractCellScalar(row.getCell(colIndexMap.get('bisa_ditarik')!).value)
      : 'TIDAK';
    const rawUsageMode = colIndexMap.has('mode_penggunaan')
      ? extractCellScalar(row.getCell(colIndexMap.get('mode_penggunaan')!).value)
      : null;
    const rawStatus = colIndexMap.has('status')
      ? extractCellScalar(row.getCell(colIndexMap.get('status')!).value)
      : 'AKTIF';

    const allEmpty = [
      rawKode,
      rawNama,
      rawFreq,
      rawDefault,
      rawWithdrawable,
      rawUsageMode,
      rawStatus,
    ].every((v) => v === null || String(v).trim() === '');
    if (allEmpty) continue;

    const code = String(rawKode ?? '').trim().toUpperCase();
    const name = String(rawNama ?? '').trim();
    const existing = existingByCode.get(code);
    const parsedFreq = parseFrequencyValue(rawFreq);
    const parsedAmount = parseAmountValue(rawDefault);
    const parsedWithdrawable = parseCanBeWithdrawn(rawWithdrawable);
    const rawUsageModeStr =
      rawUsageMode === null || rawUsageMode === undefined ? '' : String(rawUsageMode).trim();
    const parsedUsageMode = inferDepositUsageMode(
      code,
      rawUsageModeStr || (typeof existing?.usage_mode === 'string' ? existing.usage_mode : null)
    );
    const parsedActive = parseIsActive(rawStatus);

    const errors: string[] = [];
    if (!code) errors.push('Kode wajib diisi');
    if (!name) errors.push('Nama wajib diisi');
    if (!parsedFreq) {
      errors.push(
        `Frekuensi '${String(rawFreq ?? '').trim()}' tidak valid (gunakan: monthly, yearly, one_time, once, atau voluntary)`
      );
    }
    if (parsedAmount === null) {
      errors.push('Default jumlah harus angka >= 0');
    }
    if (parsedWithdrawable === null) {
      errors.push("Bisa ditarik harus 'YA' atau 'TIDAK'");
    }
    if (rawUsageModeStr !== '' && !isValidDepositUsageMode(rawUsageModeStr)) {
      errors.push(
        `Mode penggunaan '${rawUsageModeStr}' tidak valid (gunakan: TIDAK_DITARIK, KHUSUS_BELANJA_POS, atau PENCAIRAN_MASSAL)`
      );
    }
    if (parsedActive === null) {
      errors.push("Status harus 'AKTIF' atau 'NONAKTIF'");
    }

    if (errors.length > 0) {
      parsedRows.push({
        excelRowNumber: rowNum,
        code,
        name,
        frequency_type: parsedFreq || String(rawFreq ?? '').trim(),
        default_amount: parsedAmount ?? 0,
        can_be_withdrawn: parsedWithdrawable ?? false,
        usage_mode: parsedUsageMode,
        is_active: parsedActive ?? true,
        status: 'INVALID',
        errorMessage: errors.join('; '),
      });
      continue;
    }

    let rowStatus: DepositTypeImportRowStatus = 'NEW';
    if (existing) {
      const existingName = String(existing.name || '').trim();
      const existingFreq = String(existing.frequency_type || 'monthly').trim().toLowerCase();
      const existingAmount = Math.max(0, Math.round(Number(existing.default_amount ?? 0)));
      const existingWithdrawable = Boolean(existing.can_be_withdrawn);
      const existingUsageMode = inferDepositUsageMode(
        existing.code,
        typeof existing.usage_mode === 'string' ? existing.usage_mode : null
      );
      const existingActive = existing.is_active !== false;

      const isIdentical =
        existingName === name &&
        existingFreq === parsedFreq &&
        existingAmount === parsedAmount &&
        existingWithdrawable === parsedWithdrawable &&
        existingUsageMode === parsedUsageMode &&
        existingActive === parsedActive;

      rowStatus = isIdentical ? 'UNCHANGED' : 'UPDATE';
    }

    parsedRows.push({
      excelRowNumber: rowNum,
      code,
      name,
      frequency_type: parsedFreq!,
      default_amount: parsedAmount!,
      can_be_withdrawn: parsedWithdrawable!,
      usage_mode: parsedUsageMode,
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

export async function exportMarkedDepositTypesAnalysisExcel(
  rows: ParsedDepositTypeRow[],
  options?: { autoSave?: boolean }
): Promise<ExcelJSType.Workbook> {
  const columns: Array<MarkedExcelColumnDef<Record<string, unknown>>> = [
    { key: 'kode', header: 'kode', width: 18, isText: true },
    { key: 'nama', header: 'nama', width: 30 },
    { key: 'frekuensi', header: 'frekuensi', width: 16 },
    { key: 'default_jumlah', header: 'default_jumlah', width: 18, numFmt: '#,##0' },
    { key: 'bisa_ditarik', header: 'bisa_ditarik', width: 16 },
    { key: 'mode_penggunaan', header: 'mode_penggunaan', width: 22 },
    { key: 'status', header: 'status', width: 14 },
  ];

  const markedRows: Array<MarkedImportRow<Record<string, unknown>>> = rows.map((r) => ({
    excelRowNumber: r.excelRowNumber,
    data: {
      kode: r.code,
      nama: r.name,
      frekuensi: r.frequency_type,
      default_jumlah: r.default_amount,
      bisa_ditarik: r.can_be_withdrawn ? 'YA' : 'TIDAK',
      mode_penggunaan: r.usage_mode,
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
    reasonLabel: r.errorMessage || (r.status === 'UNCHANGED' ? 'Tidak ada perubahan' : 'Siap impor'),
  }));

  const today = getLocalTodayYmd();
  return exportMarkedImportAnalysisExcel({
    fileName: `analisis_impor_jenis_simpanan_${today}.xlsx`,
    columns,
    rows: markedRows,
    autoSave: options?.autoSave ?? true,
  });
}
