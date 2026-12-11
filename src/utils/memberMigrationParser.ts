/**
 * SIMKOP - Migration Loan Schedule Generator & Sanitizer
 * Modul kalkulasi amortisasi pinjaman migrasi, sanitasi data Excel, dan penyesuaian baki piutang.
 */

import ExcelJS from 'exceljs';
import { parseBirthDateInput } from './dateUtils';
import type { MarkedImportRow } from './markedExcelAnalysisExporter';

export interface MigrationLoanSchedule {
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: 'paid' | 'partial' | 'unpaid';
}

export interface SanitizedMigrationLoan {
  bank_account_number: string | null;
  jumlah_pinjaman: number;
  tgl_awal_pinjaman: string | null;
  tenor: number;
  sisa_pinjaman: number;
}

/**
 * Parsing angka / nominal mata uang secara aman dan non-negatif.
 * Mendukung format desimal US (1,000,000.00) dan Indo (1.000.000,00).
 */
export const parseAmount = (val: unknown): number => {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : Math.max(0, val);
  if (typeof val === 'string') {
    let str = val.trim();
    if (!str) return 0;

    // Bersihkan karakter pemisah ribuan dan desimal
    if (str.includes('.') && str.includes(',')) {
      const lastDot = str.lastIndexOf('.');
      const lastComma = str.lastIndexOf(',');
      if (lastDot < lastComma) {
        // Format Indo: 1.500.000,00 -> titik ribuan, koma desimal
        str = str.replace(/\./g, '').replace(',', '.');
      } else {
        // Format US: 1,500,000.00 -> koma ribuan, titik desimal
        str = str.replace(/,/g, '');
      }
    } else if (str.includes('.')) {
      // Deteksi format ribuan bertitik seperti "2.000.000" atau "50.000"
      const parts = str.split('.');
      if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) {
        str = str.replace(/\./g, '');
      }
    } else if (str.includes(',')) {
      // Deteksi format ribuan berkoma seperti "2,000,000" atau desimal koma "50000,50"
      const parts = str.split(',');
      if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) {
        str = str.replace(/,/g, '');
      } else {
        str = str.replace(',', '.');
      }
    }

    const cleaned = str.replace(/[^0-9.-]+/g, '');
    const num = parseFloat(cleaned);
    return isNaN(num) ? 0 : Math.max(0, num);
  }
  return 0;
};

/**
 * Parsing tanggal ke objek Date secara aman.
 * Menghindari interpretasi angka murni (seperti '10' atau '33') sebagai tahun/tanggal liar.
 */
export const parseSafeDate = (dateInput: Date | string | null | undefined): Date => {
  if (!dateInput) return new Date();

  if (dateInput instanceof Date) {
    return isNaN(dateInput.getTime()) ? new Date() : new Date(dateInput.getTime());
  }

  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    if (!trimmed) return new Date();

    // Jika berupa angka murni tanpa pemisah tanggal, bukan kalender valid
    if (/^\d+$/.test(trimmed)) {
      return new Date();
    }

    // Tangani format YYYY-MM-DD atau YYYY/MM/DD
    const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) {
      const y = parseInt(match[1], 10);
      const m = parseInt(match[2], 10) - 1;
      const d = parseInt(match[3], 10);
      const candidate = new Date(y, m, d);
      if (!isNaN(candidate.getTime())) return candidate;
    }

    const candidate = new Date(trimmed);
    if (!isNaN(candidate.getTime())) return candidate;
  }

  return new Date();
};

/**
 * Sanitasi string tanggal ke ISO Date YYYY-MM-DD jika valid.
 * Jika berupa angka Excel serial date, konversikan ke kalender.
 * Jika berupa string teks mentah yang tidak parseable, pertahankan string asli jika non-empty.
 */
export const sanitizeDateString = (val: unknown): string | null => {
  if (val === null || val === undefined) return null;

  if (val instanceof Date) {
    if (isNaN(val.getTime())) return null;
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Excel serial date number (antara 1970 s/d 2099)
  if (typeof val === 'number') {
    if (val >= 25569 && val <= 73050) {
      const epochMs = (val - 25569) * 86400 * 1000;
      const d = new Date(epochMs);
      if (!isNaN(d.getTime())) {
        const y = d.getUTCFullYear();
        const m = String(d.getUTCMonth() + 1).padStart(2, '0');
        const date = String(d.getUTCDate()).padStart(2, '0');
        return `${y}-${m}-${date}`;
      }
    }
    // Jika angka mentah (seperti 10 atau 42), pertahankan sebagai string angka
    return String(val);
  }

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;

    // Format ISO YYYY-MM-DD
    const match = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (match) {
      const y = parseInt(match[1], 10);
      const m = parseInt(match[2], 10);
      const d = parseInt(match[3], 10);
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }

    // Jika string lain (termasuk format angka hari '10' atau ' 15 '), kembalikan trimmed string
    return trimmed;
  }

  return null;
};

/**
 * Sanitasi nomor rekening bank
 */
export const sanitizeBankAccountNumber = (val: unknown): string | null => {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (!str || str === '-' || str.toLowerCase() === 'null' || str.toLowerCase() === 'undefined') {
    return null;
  }
  return str;
};

/**
 * Normalisasi nama Satker / Tempat Tugas (trim + uppercase, atau null jika kosong/'-'/'null'/'undefined').
 */
export const normalizeSatker = (val: unknown): string | null => {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  if (!trimmed || trimmed === '-' || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
    return null;
  }
  return trimmed.toUpperCase();
};

export const REQUIRED_MEMBER_HEADERS = [
  'nomor_referensi',
  'nrp',
  'nama',
  'tanggal_lahir',
  'bank_account_number',
  'membership_status',
  'tgl_awal_anggota',
] as const;

export const MEMBER_IMPORT_TEMPLATE_HEADERS = [
  'nomor_referensi',
  'nrp',
  'nama',
  'satker',
  'tanggal_lahir',
  'bank_account_number',
  'membership_status',
  'tgl_awal_anggota',
] as const;

export const MEMBER_IMPORT_TEMPLATE_FILENAME = 'template_import_anggota.xlsx';

export const MEMBER_IMPORT_TEMPLATE_SAMPLE_ROWS = [
  {
    nomor_referensi: 'REF-001',
    nrp: '95168420',
    nama: 'Budi Santoso',
    satker: 'PITU',
    tanggal_lahir: '1985-05-20',
    bank_account_number: '367800973556',
    membership_status: 'ACTIVE',
    tgl_awal_anggota: '2026-11-13',
  },
  {
    nomor_referensi: 'REF-002',
    nrp: '95168421',
    nama: 'Agus Purwanto',
    satker: 'NGAWI',
    tanggal_lahir: '1986-08-12',
    bank_account_number: '367800973557',
    membership_status: 'ACTIVE',
    tgl_awal_anggota: '2026-11-13',
  },
  {
    nomor_referensi: 'REF-003',
    nrp: '95168422',
    nama: 'Agus Purwanto',
    satker: 'GENENG',
    tanggal_lahir: '1987-03-05',
    bank_account_number: '367800973558',
    membership_status: 'ACTIVE',
    tgl_awal_anggota: '2026-11-13',
  },
];

function normalizeMemberHeaderName(raw: unknown): string {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  if (s === 'tgl_lahir' || s === 'birth_date' || s === 'dob' || s === 'date_of_birth') {
    return 'tanggal_lahir';
  }
  if (s === 'satker' || s === 'tempat_tugas' || s === 'unit_kerja' || s === 'satuan_kerja' || s === 'polsek' || s === 'bagian') {
    return 'satker';
  }
  return s;
}

/**
 * Validasi ketat header kolom file Excel Import Data Induk Anggota.
 * Mencegah file template Saldo Awal Simpanan atau Saldo Awal Pinjaman tertukar.
 */
export function validateMemberImportHeaders(rawHeaders: unknown[]): string[] {
  const headers = rawHeaders
    .map((h) => normalizeMemberHeaderName(h))
    .filter(Boolean);

  if (headers.includes('jumlah_simpanan_wajib') || headers.includes('jumlah_simpanan_pokok')) {
    throw new Error(
      'File tidak sesuai! File ini adalah template "Saldo Awal Simpanan". Silakan unggah melalui tombol hijau "Saldo Awal Simpanan" agar tanggal cut-off tercatat.'
    );
  }

  if (headers.includes('jumlah_pinjaman') || headers.includes('jenis_pinjaman')) {
    throw new Error(
      'File tidak sesuai! File ini adalah template "Saldo Awal Pinjaman". Silakan unggah melalui tombol kuning "Saldo Awal Pinjaman".'
    );
  }

  const missing = REQUIRED_MEMBER_HEADERS.filter((col) => !headers.includes(col));
  if (missing.length > 0) {
    throw new Error(
      `Header kolom tidak sesuai template Data Anggota. Kolom yang kurang: ${missing.join(', ')}`
    );
  }

  return headers;
}

/**
 * Membangun workbook Excel template 8 kolom Data Induk Anggota.
 */
export async function buildMemberImportTemplateWorkbook(): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Template Import Anggota');

  worksheet.columns = [
    { header: 'nomor_referensi', key: 'nomor_referensi', width: 20 },
    { header: 'nrp', key: 'nrp', width: 15 },
    { header: 'nama', key: 'nama', width: 30 },
    { header: 'satker', key: 'satker', width: 20 },
    { header: 'tanggal_lahir', key: 'tanggal_lahir', width: 18 },
    { header: 'bank_account_number', key: 'bank_account_number', width: 25 },
    { header: 'membership_status', key: 'membership_status', width: 20 },
    { header: 'tgl_awal_anggota', key: 'tgl_awal_anggota', width: 20 },
  ];

  ['nomor_referensi', 'nrp', 'nama', 'satker', 'bank_account_number', 'membership_status'].forEach((k) => {
    worksheet.getColumn(k).numFmt = '@';
  });
  worksheet.getColumn('tanggal_lahir').numFmt = 'yyyy-mm-dd';
  worksheet.getColumn('tgl_awal_anggota').numFmt = 'yyyy-mm-dd';

  for (const sampleRow of MEMBER_IMPORT_TEMPLATE_SAMPLE_ROWS) {
    worksheet.addRow(sampleRow);
  }

  return workbook;
}

/**
 * Mengunduh file Excel template_import_anggota.xlsx ke browser pengguna.
 */
export async function downloadMemberImportTemplate(): Promise<void> {
  const workbook = await buildMemberImportTemplateWorkbook();
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = MEMBER_IMPORT_TEMPLATE_FILENAME;
  link.click();

  window.URL.revokeObjectURL(url);
}

function extractExcelCellValue(cell: ExcelJS.Cell): unknown {
  let val: unknown = cell.value;
  if (val && typeof val === 'object' && 'result' in val) {
    val = (val as { result: unknown }).result;
  }
  return val === null || val === undefined ? null : val;
}

export interface MemberImportAnalysisResult {
  rows: SanitizedMigrationMemberRow[];
  analyzedRows: Array<MarkedImportRow<Record<string, unknown>>>;
  totalRawRows: number;
  validRowCount: number;
  skippedRows: number;
  mergedRows: number;
  skipSummaryByReason: Record<string, { label: string; count: number }>;
}

const ALLOWED_MEMBER_STATUSES = [
  'ACTIVE',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'RESIGNED',
  'BLOCKED',
] as const;

async function toExcelArrayBuffer(fileOrBuffer: File | ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
  if (fileOrBuffer instanceof ArrayBuffer) {
    return fileOrBuffer;
  }
  if (ArrayBuffer.isView(fileOrBuffer)) {
    return fileOrBuffer.buffer.slice(
      fileOrBuffer.byteOffset,
      fileOrBuffer.byteOffset + fileOrBuffer.byteLength
    ) as ArrayBuffer;
  }
  if (typeof (fileOrBuffer as File)?.arrayBuffer === 'function') {
    return await (fileOrBuffer as File).arrayBuffer();
  }
  if (typeof FileReader !== 'undefined') {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target?.result as ArrayBuffer);
      reader.onerror = () => reject(new Error('Gagal membaca file Excel'));
      reader.readAsArrayBuffer(fileOrBuffer as File);
    });
  }
  throw new Error('Format input file Excel tidak didukung.');
}

async function loadValidatedMemberImportSheet(fileOrBuffer: File | ArrayBuffer | Uint8Array): Promise<{
  worksheet: ExcelJS.Worksheet;
  headerMap: Record<string, number>;
}> {
  const buffer = await toExcelArrayBuffer(fileOrBuffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error('File Excel kosong atau tidak valid');
  }

  const rawHeaders: unknown[] = [];
  const headerMap: Record<string, number> = {};
  worksheet.getRow(1).eachCell((cell, colNumber) => {
    const raw = extractExcelCellValue(cell);
    rawHeaders.push(raw);
    const headerName = normalizeMemberHeaderName(raw);
    if (headerName) {
      headerMap[headerName] = colNumber;
    }
  });

  validateMemberImportHeaders(rawHeaders);
  return { worksheet, headerMap };
}

function readRawMemberImportRow(row: ExcelJS.Row, headerMap: Record<string, number>) {
  const getVal = (colName: string): unknown => {
    const idx = headerMap[colName];
    if (!idx) return null;
    return extractExcelCellValue(row.getCell(idx));
  };

  const rawNomorReferensi = getVal('nomor_referensi');
  const rawNrp = getVal('nrp');
  const rawNama = getVal('nama');
  const rawSatker = getVal('satker');
  const rawTanggalLahir = getVal('tanggal_lahir');
  const rawBank = getVal('bank_account_number');
  const rawStatus = getVal('membership_status');
  const rawTgl = getVal('tgl_awal_anggota');

  const nomor_referensi =
    rawNomorReferensi !== null && rawNomorReferensi !== undefined
      ? String(rawNomorReferensi).trim()
      : '';
  const nrp = rawNrp !== null && rawNrp !== undefined ? String(rawNrp).trim() : '';
  const nama = rawNama !== null && rawNama !== undefined ? String(rawNama).trim() : '';

  const isBlank =
    !nomor_referensi &&
    !nrp &&
    !nama &&
    !rawSatker &&
    !rawTanggalLahir &&
    !rawBank &&
    !rawStatus &&
    !rawTgl;

  return {
    isBlank,
    nomor_referensi,
    nrp,
    nama,
    rawSatker,
    rawTanggalLahir,
    rawBank,
    rawStatus,
    rawTgl,
  };
}

/**
 * Mem-parsing file Excel Import Data Induk Anggota (7 kolom profil) dengan validasi header ketat.
 * Seluruh nilai simpanan & pinjaman di-nolkan sehingga hanya memproses profil induk anggota.
 */
export async function parseMemberImportExcel(
  fileOrBuffer: File | ArrayBuffer | Uint8Array
): Promise<SanitizedMigrationMemberRow[]> {
  const { worksheet, headerMap } = await loadValidatedMemberImportSheet(fileOrBuffer);
  const rows: SanitizedMigrationMemberRow[] = [];

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const extracted = readRawMemberImportRow(row, headerMap);
    if (extracted.isBlank) return;

    const {
      nomor_referensi,
      nrp,
      nama,
      rawSatker,
      rawTanggalLahir,
      rawBank,
      rawStatus,
      rawTgl,
    } = extracted;

    if (!nrp || !nama) {
      throw new Error(`Baris ${rowNumber}: NRP dan Nama wajib diisi.`);
    }

    let membership_status = 'ACTIVE';
    if (rawStatus !== null && rawStatus !== undefined && String(rawStatus).trim() !== '') {
      const upperStatus = String(rawStatus).trim().toUpperCase();
      if (!ALLOWED_MEMBER_STATUSES.includes(upperStatus as (typeof ALLOWED_MEMBER_STATUSES)[number])) {
        throw new Error(
          `Baris ${rowNumber}: membership_status "${String(rawStatus).trim()}" tidak valid. Gunakan salah satu dari: ${ALLOWED_MEMBER_STATUSES.join(', ')}.`
        );
      }
      membership_status = upperStatus;
    }

    rows.push(
      sanitizeMigrationMemberRow({
        nomor_referensi,
        nrp,
        nama,
        satker: rawSatker,
        tanggal_lahir: rawTanggalLahir,
        bank_account_number: rawBank,
        membership_status,
        tgl_awal_anggota: rawTgl,
        jumlah_simpanan_pokok: 0,
        jumlah_simpanan_wajib: 0,
        jumlah_simpanan_belanja: 0,
        jumlah_simpanan_lebaran: 0,
        jumlah_pinjaman: 0,
        tgl_awal_pinjaman: null,
        tenor: 0,
        sisa_pinjaman: 0,
      })
    );
  });

  if (rows.length === 0) {
    throw new Error('Tidak ada data anggota valid yang ditemukan di dalam file Excel.');
  }

  return rows;
}

/**
 * Mem-parsing file Excel Import Data Induk Anggota tanpa throw per baris,
 * mengumpulkan analisa baris-per-baris (`VALID`, `SKIPPED`, `MERGED_DUPLICATE`)
 * untuk pratinjau selisih dan Export Excel Bertanda (.xlsx).
 */
export async function parseMemberImportExcelWithAnalysis(
  fileOrBuffer: File | ArrayBuffer | Uint8Array
): Promise<MemberImportAnalysisResult> {
  const { worksheet, headerMap } = await loadValidatedMemberImportSheet(fileOrBuffer);

  const analyzedRows: Array<MarkedImportRow<Record<string, unknown>>> = [];
  const dedupedRows: Array<SanitizedMigrationMemberRow | null> = [];
  const lastValidByNrp = new Map<string, { analyzedIndex: number; rowIndex: number }>();

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const extracted = readRawMemberImportRow(row, headerMap);
    if (extracted.isBlank) return;

    const {
      nomor_referensi,
      nrp,
      nama,
      rawSatker,
      rawTanggalLahir,
      rawBank,
      rawStatus,
      rawTgl,
    } = extracted;

    const rawStatusStr =
      rawStatus !== null && rawStatus !== undefined ? String(rawStatus).trim() : '';
    const rawSnapshot: Record<string, unknown> = {
      nomor_referensi,
      nrp,
      nama,
      satker:
        normalizeSatker(rawSatker) ??
        (rawSatker !== null && rawSatker !== undefined ? String(rawSatker).trim() : ''),
      tanggal_lahir:
        parseBirthDateInput(rawTanggalLahir) ??
        (rawTanggalLahir !== null && rawTanggalLahir !== undefined
          ? String(rawTanggalLahir).trim()
          : ''),
      bank_account_number:
        sanitizeBankAccountNumber(rawBank) ??
        (rawBank !== null && rawBank !== undefined ? String(rawBank).trim() : ''),
      membership_status: rawStatusStr,
      tgl_awal_anggota:
        sanitizeDateString(rawTgl) ??
        (rawTgl !== null && rawTgl !== undefined ? String(rawTgl).trim() : ''),
    };

    if (!nrp || !nama) {
      analyzedRows.push({
        excelRowNumber: rowNumber,
        data: rawSnapshot,
        status: 'SKIPPED',
        reasonCode: 'MISSING_NRP_OR_NAME',
        reasonLabel: 'NRP dan Nama wajib diisi',
      });
      return;
    }

    let membership_status = 'ACTIVE';
    if (rawStatusStr !== '') {
      const upperStatus = rawStatusStr.toUpperCase();
      if (!ALLOWED_MEMBER_STATUSES.includes(upperStatus as (typeof ALLOWED_MEMBER_STATUSES)[number])) {
        analyzedRows.push({
          excelRowNumber: rowNumber,
          data: rawSnapshot,
          status: 'SKIPPED',
          reasonCode: 'INVALID_STATUS',
          reasonLabel: 'membership_status tidak valid',
        });
        return;
      }
      membership_status = upperStatus;
    }

    const sanitized = sanitizeMigrationMemberRow({
      nomor_referensi,
      nrp,
      nama,
      satker: rawSatker,
      tanggal_lahir: rawTanggalLahir,
      bank_account_number: rawBank,
      membership_status,
      tgl_awal_anggota: rawTgl,
      jumlah_simpanan_pokok: 0,
      jumlah_simpanan_wajib: 0,
      jumlah_simpanan_belanja: 0,
      jumlah_simpanan_lebaran: 0,
      jumlah_pinjaman: 0,
      tgl_awal_pinjaman: null,
      tenor: 0,
      sisa_pinjaman: 0,
    });

    const prev = lastValidByNrp.get(sanitized.nrp);
    if (prev) {
      analyzedRows[prev.analyzedIndex] = {
        ...analyzedRows[prev.analyzedIndex],
        status: 'MERGED_DUPLICATE',
        reasonCode: 'DUPLICATE_NRP',
        reasonLabel: 'NRP duplikat di file Excel — baris terakhir digunakan',
      };
      dedupedRows[prev.rowIndex] = null;
    }

    const rowIndex = dedupedRows.length;
    dedupedRows.push(sanitized);

    const analyzedIndex = analyzedRows.length;
    analyzedRows.push({
      excelRowNumber: rowNumber,
      data: {
        nomor_referensi: sanitized.nomor_referensi,
        nrp: sanitized.nrp,
        nama: sanitized.nama,
        satker: sanitized.satker ?? '',
        tanggal_lahir: sanitized.tanggal_lahir ?? '',
        bank_account_number: sanitized.bank_account_number ?? '',
        membership_status: sanitized.membership_status,
        tgl_awal_anggota: sanitized.tgl_awal_anggota ?? '',
      },
      status: 'VALID',
      reasonCode: 'VALID',
      reasonLabel: 'Siap impor',
    });

    lastValidByNrp.set(sanitized.nrp, { analyzedIndex, rowIndex });
  });

  if (analyzedRows.length === 0) {
    throw new Error('Tidak ada data anggota valid yang ditemukan di dalam file Excel.');
  }

  const rows = dedupedRows.filter(
    (r): r is SanitizedMigrationMemberRow => r !== null
  );

  let validRowCount = 0;
  let skippedRows = 0;
  let mergedRows = 0;
  const skipSummaryByReason: Record<string, { label: string; count: number }> = {};

  for (const item of analyzedRows) {
    if (item.status === 'VALID') {
      validRowCount += 1;
      continue;
    }
    if (item.status === 'SKIPPED') {
      skippedRows += 1;
    } else if (item.status === 'MERGED_DUPLICATE') {
      mergedRows += 1;
    }
    const code = item.reasonCode || item.status;
    if (!skipSummaryByReason[code]) {
      skipSummaryByReason[code] = { label: item.reasonLabel, count: 0 };
    }
    skipSummaryByReason[code].count += 1;
  }

  return {
    rows,
    analyzedRows,
    totalRawRows: analyzedRows.length,
    validRowCount,
    skippedRows,
    mergedRows,
    skipSummaryByReason,
  };
}

export interface SanitizedMigrationMemberRow extends SanitizedMigrationLoan {
  nomor_referensi: string;
  nrp: string;
  nama: string;
  satker: string | null;
  tanggal_lahir: string | null;
  membership_status: string;
  tgl_awal_anggota: string | null;
  jumlah_simpanan_pokok: number;
  jumlah_simpanan_wajib: number;
  jumlah_simpanan_belanja: number;
  jumlah_simpanan_lebaran: number;
}

/**
 * Helper sanitasi lengkap baris impor/migrasi anggota (mendukung 7/8 kolom profil maupun 14 kolom migrasi).
 * Kolom simpanan & pinjaman yang tidak ada atau kosong otomatis bernilai 0.
 */
export const sanitizeMigrationMemberRow = (row: any): SanitizedMigrationMemberRow => {
  const loan = sanitizeMigrationLoanRow(row);
  return {
    nomor_referensi: row?.nomor_referensi !== undefined && row?.nomor_referensi !== null ? String(row.nomor_referensi).trim() : '',
    nrp: row?.nrp !== undefined && row?.nrp !== null ? String(row.nrp).trim() : '',
    nama: row?.nama !== undefined && row?.nama !== null ? String(row.nama).trim() : '',
    satker: normalizeSatker(row?.satker),
    tanggal_lahir: parseBirthDateInput(row?.tanggal_lahir),
    bank_account_number: loan.bank_account_number,
    membership_status: row?.membership_status ? String(row.membership_status).trim().toUpperCase() : 'ACTIVE',
    tgl_awal_anggota: sanitizeDateString(row?.tgl_awal_anggota),
    jumlah_simpanan_pokok: parseAmount(row?.jumlah_simpanan_pokok),
    jumlah_simpanan_wajib: parseAmount(row?.jumlah_simpanan_wajib),
    jumlah_simpanan_belanja: parseAmount(row?.jumlah_simpanan_belanja),
    jumlah_simpanan_lebaran: parseAmount(row?.jumlah_simpanan_lebaran),
    jumlah_pinjaman: loan.jumlah_pinjaman,
    tgl_awal_pinjaman: loan.tgl_awal_pinjaman,
    tenor: loan.tenor,
    sisa_pinjaman: loan.sisa_pinjaman,
  };
};

/**
 * Helper sanitasi data pinjaman dari row Excel / objek migrasi.
 */
export const sanitizeMigrationLoanRow = (row: any): SanitizedMigrationLoan => {
  if (!row || typeof row !== 'object') {
    return {
      bank_account_number: null,
      jumlah_pinjaman: 0,
      tgl_awal_pinjaman: null,
      tenor: 0,
      sisa_pinjaman: 0,
    };
  }

  const bank_account_number = sanitizeBankAccountNumber(row.bank_account_number);
  const rawJumlah = parseAmount(row.jumlah_pinjaman);
  const tenor = Math.max(0, Math.floor(parseAmount(row.tenor)));
  const rawSisa = parseAmount(row.sisa_pinjaman);

  // Jika jumlah pinjaman 0, pastikan sisa pinjaman juga 0
  const jumlah_pinjaman = rawJumlah;
  // Sisa pinjaman tidak boleh melebihi jumlah pinjaman
  const sisa_pinjaman = jumlah_pinjaman > 0 ? Math.min(rawSisa, jumlah_pinjaman) : 0;
  const tgl_awal_pinjaman = sanitizeDateString(row.tgl_awal_pinjaman);

  return {
    bank_account_number,
    jumlah_pinjaman,
    tgl_awal_pinjaman,
    tenor,
    sisa_pinjaman,
  };
};

/**
 * Generator jadwal amortisasi pinjaman migrasi.
 * Menghasilkan array MigrationLoanSchedule dengan pendistribusian amortisasi historis secara matematis.
 * Nilai unpaid/partial persis sama dengan remainingBalance.
 */
export function generateMigrationLoanSchedules(
  principal: number,
  tenor: number,
  remainingBalance: number,
  startDate: Date | string = new Date()
): MigrationLoanSchedule[] {
  if (principal <= 0 || tenor <= 0) {
    return [];
  }

  // Batasi sisa pinjaman agar valid antara 0 dan principal
  const safeRemaining = Math.max(0, Math.min(principal, remainingBalance));
  const monthlyInstallment = Math.round(principal / tenor);

  // Total yang telah diangsur sebelum proses migrasi
  let alreadyPaid = Math.max(0, principal - safeRemaining);

  const schedules: MigrationLoanSchedule[] = [];
  const baseDate = parseSafeDate(startDate);
  const baseYear = baseDate.getFullYear();
  const baseMonth = baseDate.getMonth();
  const baseDay = baseDate.getDate();

  for (let i = 0; i < tenor; i++) {
    // Pada periode terakhir, serap selisih pembulatan agar total target tepat sama dengan principal
    const targetAmount = (i === tenor - 1)
      ? (principal - (monthlyInstallment * (tenor - 1)))
      : monthlyInstallment;

    // Kalkulasi tanggal jatuh tempo berturut-turut per bulan dari startDate
    const targetMonthOffset = baseMonth + (i + 1);
    const targetYear = baseYear + Math.floor(targetMonthOffset / 12);
    const targetMonth = ((targetMonthOffset % 12) + 12) % 12;

    // Dapatkan hari terakhir bulan target untuk menangani rollover akhir bulan (misal 31 Jan -> 28/29 Feb)
    const maxDayInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
    const targetDay = Math.min(baseDay, maxDayInMonth);

    const yyyy = targetYear;
    const mm = String(targetMonth + 1).padStart(2, '0');
    const dd = String(targetDay).padStart(2, '0');
    const dueDate = `${yyyy}-${mm}-${dd}`;

    // Alokasikan alreadyPaid secara progresif
    let paidAmount = 0;
    let status: 'paid' | 'partial' | 'unpaid' = 'unpaid';

    if (alreadyPaid >= targetAmount) {
      paidAmount = targetAmount;
      status = 'paid';
      alreadyPaid -= targetAmount;
    } else if (alreadyPaid > 0) {
      paidAmount = alreadyPaid;
      status = 'partial';
      alreadyPaid = 0;
    } else {
      paidAmount = 0;
      status = 'unpaid';
    }

    schedules.push({
      period_number: i + 1,
      due_date: dueDate,
      target_amount: targetAmount,
      paid_amount: paidAmount,
      status: status,
    });
  }

  return schedules;
}

export interface TierRate {
  startYear: number;
  startMonth: number;
  endYear?: number | null;
  endMonth?: number | null;
  monthlyAmount: number;
}

export interface MonthlyBreakdownItem {
  year: number;
  month: number;
  amount: number;
}

export interface ReverseWajibBreakdownResult {
  monthlyBreakdown: MonthlyBreakdownItem[];
  monthsCount: number;
  calculatedTotal: number;
  pre2020LumpSum: number;
  excelWajibAmount: number;
  difference: number;
  hasDifference: boolean;
  isPre2020Member: boolean;
}

/**
 * Penguraian mundur Simpanan Wajib dari bulan berjalan ke belakang hingga tanggal awal anggota.
 * Periode sebelum Jan 2020 tidak diurai bulanan melainkan dicatat utuh (lump sum) dan digabung dengan total uraian.
 * Mendeteksi selisih antara nilai Excel dan ekspektasi sistem.
 */
export function computeReverseWajibBreakdown(
  joinDateStr: string | null | undefined,
  excelWajibAmount: number,
  tiers: TierRate[],
  currentDate: Date = new Date()
): ReverseWajibBreakdownResult {
  const safeExcelAmount = parseAmount(excelWajibAmount);
  const cutoff2020 = new Date(2020, 0, 1); // 1 Januari 2020

  const joinDate = joinDateStr ? parseSafeDate(joinDateStr) : null;
  const isPre2020Member = !!(joinDate && joinDate < cutoff2020);

  let currYear = currentDate.getFullYear();
  let currMonth = currentDate.getMonth() + 1; // 1-12

  const joinYear = joinDate ? joinDate.getFullYear() : currYear;
  const joinMonth = joinDate ? joinDate.getMonth() + 1 : currMonth;

  let calculatedTotal = 0;
  const monthlyBreakdown: MonthlyBreakdownItem[] = [];

  // Loop mundur dari bulan berjalan sampai batas tanggal bergabung atau batas 2020
  while (true) {
    const isPastJoin = currYear < joinYear || (currYear === joinYear && currMonth < joinMonth);
    const isPre2020 = currYear < 2020;

    if (isPastJoin || isPre2020) break;

    // Cari tarif yang berlaku pada currYear & currMonth
    const targetIndex = currYear * 12 + currMonth;
    const matchedTier = tiers.find(t => {
      const startIdx = t.startYear * 12 + t.startMonth;
      const endIdx = t.endYear && t.endMonth ? t.endYear * 12 + t.endMonth : 999999;
      return targetIndex >= startIdx && targetIndex <= endIdx;
    });

    const rate = matchedTier ? matchedTier.monthlyAmount : 200000;
    monthlyBreakdown.push({ year: currYear, month: currMonth, amount: rate });
    calculatedTotal += rate;

    // Geser mundur 1 bulan
    currMonth--;
    if (currMonth === 0) {
      currMonth = 12;
      currYear--;
    }
  }

  // Jika tanggal bergabung sebelum Jan 2020:
  // Saldo sebelum 2020 tidak diurai per bulan, melainkan dicatat utuh
  let pre2020LumpSum = 0;
  let difference = 0;
  let hasDifference = false;

  if (isPre2020Member) {
    if (safeExcelAmount >= calculatedTotal) {
      pre2020LumpSum = safeExcelAmount - calculatedTotal;
      difference = 0;
      hasDifference = false;
    } else {
      // Jika total Excel lebih kecil dari uraian >= 2020 yang wajib dibayar
      pre2020LumpSum = 0;
      difference = safeExcelAmount - calculatedTotal;
      hasDifference = true;
    }
  } else {
    // Anggota bergabung >= Jan 2020
    difference = safeExcelAmount - calculatedTotal;
    hasDifference = Math.abs(difference) > 0;
  }

  return {
    monthlyBreakdown,
    monthsCount: monthlyBreakdown.length,
    calculatedTotal,
    pre2020LumpSum,
    excelWajibAmount: safeExcelAmount,
    difference,
    hasDifference,
    isPre2020Member,
  };
}

