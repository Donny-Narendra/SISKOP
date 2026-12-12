import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import { parseBirthDateInput } from '../utils/dateUtils';
import type { MarkedImportRow } from '../utils/markedExcelAnalysisExporter';
import {
  MEMBER_IMPORT_TEMPLATE_FILENAME,
  MEMBER_IMPORT_TEMPLATE_SAMPLE_ROWS,
  sanitizeMigrationLoanRow,
  normalizeSatker,
} from '../utils/memberMigrationParser';

export interface MigrationRowData {
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir: string | null;
  bank_account_number: string | null;
  membership_status: string;
  tgl_awal_anggota: string | null;
  jumlah_simpanan_pokok: number;
  jumlah_simpanan_wajib: number;
  jumlah_simpanan_belanja: number;
  jumlah_simpanan_lebaran: number;
  jumlah_pinjaman: number;
  tgl_awal_pinjaman: string | null;
  tenor: number;
  sisa_pinjaman: number;

  // Calculated distributions
  n_bulan_simpanan: number;
  wajib_per_bulan: number;
  belanja_per_bulan: number;
  lebaran_per_bulan: number;

  n_bulan_pinjaman: number;
  sudah_diangsur: number;
  angsuran_lampau_per_bulan: number;
}

export interface MemberParseResult {
  rows: MigrationRowData[];
  errors: string[];
  analyzedRows?: Array<MarkedImportRow<Record<string, unknown>>>;
  skippedRows?: number;
  duplicateMergedCount?: number;
  totalRawRows?: number;
}

export const buildMemberTemplateWorkbook = async (): Promise<ExcelJS.Workbook> => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Template Import Anggota');

  worksheet.columns = [
    { header: 'nrp', key: 'nrp', width: 15 },
    { header: 'nama', key: 'nama', width: 30 },
    { header: 'tanggal_lahir', key: 'tanggal_lahir', width: 18 },
    { header: 'bank_account_number', key: 'bank_account_number', width: 25 },
    { header: 'membership_status', key: 'membership_status', width: 20 },
    { header: 'tgl_awal_anggota', key: 'tgl_awal_anggota', width: 20 },
  ];

  ['nrp', 'nama', 'bank_account_number', 'membership_status'].forEach((k) => {
    worksheet.getColumn(k).numFmt = '@';
  });
  worksheet.getColumn('tanggal_lahir').numFmt = 'yyyy-mm-dd';
  worksheet.getColumn('tgl_awal_anggota').numFmt = 'yyyy-mm-dd';

  for (const sampleRow of MEMBER_IMPORT_TEMPLATE_SAMPLE_ROWS) {
    worksheet.addRow(sampleRow);
  }

  return workbook;
};

export const exportMemberTemplate = async () => {
  const workbook = await buildMemberTemplateWorkbook();
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = window.URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = MEMBER_IMPORT_TEMPLATE_FILENAME;
  link.click();

  window.URL.revokeObjectURL(url);
};

export const calculateExcelDatedifMonths = (
  startDate: Date | string,
  endDate: Date | string = new Date()
): number => {
  const start = typeof startDate === 'string' ? new Date(startDate) : startDate;
  const end = typeof endDate === 'string' ? new Date(endDate) : endDate;

  if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
    return 1;
  }

  let months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());

  // Jika tanggal hari pada end belum mencapai tanggal hari pada start, kurangi 1 bulan (belum genap)
  if (end.getDate() < start.getDate()) {
    months--;
  }

  return Math.max(1, months);
};

// Backward-compatible alias
export const diffInMonths = calculateExcelDatedifMonths;

const parseDate = (val: any): string | null => {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().split('T')[0];
  const parsed = new Date(val);
  if (!isNaN(parsed.getTime())) return parsed.toISOString().split('T')[0];
  return null;
};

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

export const parseNumber = parseAmount;

export const parseMemberUpload = async (file: File): Promise<MemberParseResult> => {
  let buffer: ArrayBuffer;
  if (typeof file.arrayBuffer === 'function') {
    buffer = await file.arrayBuffer();
  } else {
    buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (e) => resolve(e.target?.result as ArrayBuffer);
      reader.onerror = () => reject(new Error('Gagal membaca file'));
      reader.readAsArrayBuffer(file);
    });
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error('File Excel kosong atau tidak valid');

  const rows: MigrationRowData[] = [];
  const errors: string[] = [];
  const analyzedRows: Array<MarkedImportRow<Record<string, unknown>>> = [];
  const lastValidByNrp = new Map<string, number>();
  let skippedRows = 0;
  let duplicateMergedCount = 0;

  const headers: { [key: string]: number } = {};
  worksheet.getRow(1).eachCell((cell, colNumber) => {
    const value = cell.value?.toString().toLowerCase().trim();
    if (value) headers[value] = colNumber;
  });

  if (!headers['nrp'] || !headers['nama']) {
    throw new Error('Format kolom tidak valid. Pastikan kolom minimal (nrp, nama) ada.');
  }

  const allowedStatus = ['ACTIVE', 'SUSPENDED', 'PENDING_RESIGNED', 'READY_TO_RESIGN', 'RESIGNED', 'BLOCKED'];
  const currentDate = new Date();

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const getVal = (colName: string) => {
      const idx = headers[colName.toLowerCase()];
      if (!idx) return null;
      const cell = row.getCell(idx);
      let val = cell.value;
      if (val && typeof val === 'object' && 'result' in val) val = (val as any).result;
      return val === null || val === undefined ? null : val;
    };

    const nomorReferensi = getVal('nomor_referensi')?.toString().trim() || '';
    const nrp = getVal('nrp')?.toString().trim() || '';
    const nama = getVal('nama')?.toString().trim() || '';
    const rawStatus = getVal('membership_status')?.toString().trim() || '';
    const satker = normalizeSatker(
      getVal('satker') ?? getVal('tempat_tugas') ?? getVal('unit_kerja') ?? getVal('satuan_kerja')
    );
    const tanggalLahir = parseBirthDateInput(
      getVal('tanggal_lahir') ?? getVal('tanggal lahir') ?? getVal('tgl_lahir')
    );
    const tgl_awal_anggota = parseDate(getVal('tgl_awal_anggota'));
    const jumlah_simpanan_pokok = parseAmount(getVal('jumlah_simpanan_pokok'));
    const jumlah_simpanan_wajib = parseAmount(getVal('jumlah_simpanan_wajib'));
    const jumlah_simpanan_belanja = parseAmount(getVal('jumlah_simpanan_belanja'));
    const jumlah_simpanan_lebaran = parseAmount(getVal('jumlah_simpanan_lebaran'));

    const sanitizedLoan = sanitizeMigrationLoanRow({
      bank_account_number: getVal('bank_account_number'),
      jumlah_pinjaman: getVal('jumlah_pinjaman'),
      tgl_awal_pinjaman: getVal('tgl_awal_pinjaman'),
      tenor: getVal('tenor'),
      sisa_pinjaman: getVal('sisa_pinjaman'),
    });

    const {
      bank_account_number,
      jumlah_pinjaman,
      tgl_awal_pinjaman,
      tenor,
      sisa_pinjaman,
    } = sanitizedLoan;

    const snapshotData: Record<string, unknown> = {
      nomor_referensi: nomorReferensi,
      nrp,
      nama,
      satker: satker ?? '',
      tanggal_lahir: tanggalLahir ?? '',
      bank_account_number: bank_account_number ?? '',
      membership_status: rawStatus,
      tgl_awal_anggota: tgl_awal_anggota ?? '',
      jumlah_simpanan_pokok,
      jumlah_simpanan_wajib,
      jumlah_simpanan_belanja,
      jumlah_simpanan_lebaran,
      jumlah_pinjaman,
      tgl_awal_pinjaman: tgl_awal_pinjaman ?? '',
      tenor,
      sisa_pinjaman,
    };

    if (!nrp || !nama) {
      errors.push(`Baris ${rowNumber}: NRP dan Nama wajib diisi.`);
      skippedRows += 1;
      analyzedRows.push({
        excelRowNumber: rowNumber,
        data: snapshotData,
        status: 'SKIPPED',
        reasonCode: 'MISSING_NRP_OR_NAME',
        reasonLabel: 'NRP dan Nama wajib diisi',
      });
      return;
    }

    let membership_status = 'ACTIVE';
    if (rawStatus) {
      const upperStatus = rawStatus.toUpperCase();
      if (allowedStatus.includes(upperStatus)) membership_status = upperStatus;
      else {
        errors.push(`Baris ${rowNumber}: membership_status tidak valid.`);
        skippedRows += 1;
        analyzedRows.push({
          excelRowNumber: rowNumber,
          data: snapshotData,
          status: 'SKIPPED',
          reasonCode: 'INVALID_STATUS',
          reasonLabel: 'membership_status tidak valid',
        });
        return;
      }
    }

    // Hilangkan rumus pembagian bulanan simpanan wajib: murni As-Is apa adanya dari Excel
    const wajib_per_bulan = jumlah_simpanan_wajib;
    const belanja_per_bulan = jumlah_simpanan_belanja;
    const lebaran_per_bulan = jumlah_simpanan_lebaran;
    const n_bulan_simpanan = 1;

    let n_bulan_pinjaman = 1;
    let sudah_diangsur = 0;
    let angsuran_lampau_per_bulan = 0;

    if (jumlah_pinjaman > 0) {
      sudah_diangsur = Math.max(0, jumlah_pinjaman - sisa_pinjaman);
      if (tgl_awal_pinjaman && !/^\d+$/.test(tgl_awal_pinjaman)) {
        const parsedDate = new Date(tgl_awal_pinjaman);
        if (!isNaN(parsedDate.getTime())) {
          const diffP = diffInMonths(parsedDate, currentDate);
          n_bulan_pinjaman = Math.max(1, diffP);
        }
      }
      angsuran_lampau_per_bulan = Math.floor(sudah_diangsur / n_bulan_pinjaman);
    }

    const rowData: MigrationRowData = {
      nomor_referensi: nomorReferensi || null,
      nrp,
      nama,
      satker,
      tanggal_lahir: tanggalLahir,
      bank_account_number,
      membership_status,
      tgl_awal_anggota,
      jumlah_simpanan_pokok,
      jumlah_simpanan_wajib,
      jumlah_simpanan_belanja,
      jumlah_simpanan_lebaran,
      jumlah_pinjaman,
      tgl_awal_pinjaman,
      tenor,
      sisa_pinjaman,
      n_bulan_simpanan,
      wajib_per_bulan,
      belanja_per_bulan,
      lebaran_per_bulan,
      n_bulan_pinjaman,
      sudah_diangsur,
      angsuran_lampau_per_bulan,
    };

    rows.push(rowData);

    const prevIdx = lastValidByNrp.get(nrp);
    if (prevIdx !== undefined) {
      analyzedRows[prevIdx] = {
        ...analyzedRows[prevIdx],
        status: 'MERGED_DUPLICATE',
        reasonCode: 'DUPLICATE_NRP',
        reasonLabel: 'NRP duplikat di file Excel — baris terakhir digunakan',
      };
      duplicateMergedCount += 1;
    }

    const analyzedIndex = analyzedRows.length;
    analyzedRows.push({
      excelRowNumber: rowNumber,
      data: {
        ...snapshotData,
        membership_status,
      },
      status: 'VALID',
      reasonCode: 'VALID',
      reasonLabel: 'Siap impor',
    });
    lastValidByNrp.set(nrp, analyzedIndex);
  });

  if (rows.length === 0) throw new Error('Tidak ada data valid yang ditemukan.');
  return {
    rows,
    errors,
    analyzedRows,
    skippedRows,
    duplicateMergedCount,
    totalRawRows: analyzedRows.length,
  };
};

export const executeMigration = async (
  result: MemberParseResult,
  onProgress?: (current: number, total: number) => void
): Promise<void> => {
  const { rows } = result;
  if (rows.length === 0) return;

  // Deduplikasi NRP di browser sebelum upload (baris terakhir menang)
  const dedupedMap = new Map<string, MigrationRowData>();
  for (const row of rows) {
    const nrpKey = String(row.nrp || '').trim();
    if (!nrpKey) continue;
    dedupedMap.set(nrpKey, row);
  }
  const uniqueRows = Array.from(dedupedMap.values());
  if (uniqueRows.length === 0) return;

  const hasAnyLoans = uniqueRows.some((r) => (Number(r.jumlah_pinjaman) || 0) > 0);
  const CHUNK_SIZE = hasAnyLoans ? 50 : 250;
  let processedCount = 0;
  onProgress?.(0, uniqueRows.length);

  for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
    const chunk = uniqueRows.slice(i, i + CHUNK_SIZE).map((row) => {
      const normalizedSatker = normalizeSatker(row.satker);
      const { satker: _rawSatker, ...rest } = row;
      return {
        ...rest,
        nomor_referensi: row.nomor_referensi ? String(row.nomor_referensi).trim() : null,
        tanggal_lahir: parseBirthDateInput(row.tanggal_lahir),
        ...(normalizedSatker ? { satker: normalizedSatker } : {}),
      };
    });

    const response = await apiFetch<{
      success?: boolean;
      processedCount?: number;
      errors?: string[];
    }>('/api/members/migrate', {
      method: 'POST',
      body: JSON.stringify({ rows: chunk }),
    });

    if (response?.errors && response.errors.length > 0) {
      console.warn('Sebagian baris migrasi anggota mengalami kendala:', response.errors);
    }

    processedCount += chunk.length;
    onProgress?.(Math.min(processedCount, uniqueRows.length), uniqueRows.length);
  }

  await invalidateMasterCache('anggota');
  const hasPositiveSavings = uniqueRows.some(
    (r) =>
      (Number(r.jumlah_simpanan_pokok) || 0) > 0 ||
      (Number(r.jumlah_simpanan_wajib) || 0) > 0 ||
      (Number(r.jumlah_simpanan_belanja) || 0) > 0 ||
      (Number(r.jumlah_simpanan_lebaran) || 0) > 0
  );
  if (hasPositiveSavings) {
    await invalidateMasterCache('deposit_types');
  }
  if (hasAnyLoans) {
    await invalidateMasterCache('loan_types');
  }
};

export const parseMemberMigrationExcel = parseMemberUpload;
export const syncMigratedMembers = executeMigration;
