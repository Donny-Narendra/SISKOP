import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import { parseAmount } from './memberMigrationParser';
import type { MarkedImportRow } from './markedExcelAnalysisExporter';

export const INITIAL_SAVINGS_TEMPLATE_FILENAME = 'template_saldo_awal_simpanan.xlsx';

export const REQUIRED_SAVINGS_HEADERS = [
  'nrp',
  'nama',
  'jumlah_simpanan_pokok',
  'jumlah_simpanan_wajib',
  'jumlah_simpanan_belanja',
  'jumlah_simpanan_lebaran',
] as const;

export const INITIAL_SAVINGS_HEADERS = [
  'nomor_referensi',
  'nrp',
  'nama',
  'jumlah_simpanan_pokok',
  'jumlah_simpanan_wajib',
  'jumlah_simpanan_belanja',
  'jumlah_simpanan_lebaran',
] as const;

export interface InitialSavingsRow {
  nomor_referensi?: string;
  nrp: string;
  nama: string;
  jumlah_simpanan_pokok: number;
  jumlah_simpanan_wajib: number;
  jumlah_simpanan_belanja: number;
  jumlah_simpanan_lebaran: number;
  isValid?: boolean;
  errorMessage?: string;
}

export interface InitialSavingsTemplateMember {
  nomor_referensi?: string | null;
  nrp?: string | null;
  nama?: string | null;
  status?: string | null;
  membership_status?: string | null;
}

export const normalizeName = (val: unknown): string =>
  String(val || '').trim().replace(/\s+/g, ' ').toLowerCase();

async function fetchRegisteredMembersFallback(): Promise<InitialSavingsTemplateMember[] | null> {
  try {
    const res = await apiFetch<{ members?: InitialSavingsTemplateMember[] }>('/api/members', {
      method: 'GET',
    });
    if (res && Array.isArray(res.members)) {
      return res.members;
    }
  } catch (err) {
    console.warn('Gagal mengambil daftar anggota untuk validasi saldo awal simpanan:', err);
  }
  return null;
}

/**
 * Membangun workbook Excel template 7 kolom Saldo Awal Simpanan.
 * Jika daftar anggota tidak disediakan, mencoba mengambil anggota aktif dari database D1.
 */
export async function buildInitialSavingsTemplateWorkbook(
  members?: InitialSavingsTemplateMember[]
): Promise<ExcelJS.Workbook> {
  let targetMembers: InitialSavingsTemplateMember[] = Array.isArray(members) ? [...members] : [];

  if (targetMembers.length === 0) {
    const fetched = await fetchRegisteredMembersFallback();
    if (fetched && fetched.length > 0) {
      targetMembers = fetched;
    }
  }

  // Filter hanya anggota aktif jika informasi status tersedia
  const activeMembers = targetMembers.filter((m) => {
    const ms = m.membership_status ? String(m.membership_status).toUpperCase().trim() : '';
    const st = m.status ? String(m.status).toLowerCase().trim() : '';
    if (ms && ms !== 'ACTIVE') return false;
    if (st && st !== 'aktif' && st !== 'active') return false;
    return Boolean(m.nrp && String(m.nrp).trim());
  });

  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Saldo Awal Simpanan');

  worksheet.columns = [
    { header: 'nomor_referensi', key: 'nomor_referensi', width: 20 },
    { header: 'nrp', key: 'nrp', width: 18 },
    { header: 'nama', key: 'nama', width: 30 },
    { header: 'jumlah_simpanan_pokok', key: 'jumlah_simpanan_pokok', width: 24 },
    { header: 'jumlah_simpanan_wajib', key: 'jumlah_simpanan_wajib', width: 24 },
    { header: 'jumlah_simpanan_belanja', key: 'jumlah_simpanan_belanja', width: 24 },
    { header: 'jumlah_simpanan_lebaran', key: 'jumlah_simpanan_lebaran', width: 24 },
  ];

  worksheet.getColumn('nomor_referensi').numFmt = '@';
  worksheet.getColumn('nrp').numFmt = '@';
  worksheet.getColumn('nama').numFmt = '@';

  if (activeMembers.length > 0) {
    for (const member of activeMembers) {
      worksheet.addRow({
        nomor_referensi: String(member.nomor_referensi ?? '').trim(),
        nrp: String(member.nrp ?? '').trim(),
        nama: String(member.nama ?? '-').trim(),
        jumlah_simpanan_pokok: 0,
        jumlah_simpanan_wajib: 0,
        jumlah_simpanan_belanja: 0,
        jumlah_simpanan_lebaran: 0,
      });
    }
  } else {
    worksheet.addRow({
      nomor_referensi: '0001',
      nrp: '95168420',
      nama: 'Budi Santoso',
      jumlah_simpanan_pokok: 0,
      jumlah_simpanan_wajib: 0,
      jumlah_simpanan_belanja: 0,
      jumlah_simpanan_lebaran: 0,
    });
  }

  return workbook;
}

/**
 * Mengunduh file Excel template_saldo_awal_simpanan.xlsx ke browser pengguna.
 */
export async function downloadInitialSavingsTemplate(
  members?: InitialSavingsTemplateMember[]
): Promise<void> {
  const workbook = await buildInitialSavingsTemplateWorkbook(members);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = INITIAL_SAVINGS_TEMPLATE_FILENAME;
  link.click();

  window.URL.revokeObjectURL(url);
}

function extractCellValue(cell: ExcelJS.Cell): unknown {
  let val: unknown = cell.value;
  if (val && typeof val === 'object' && 'result' in val) {
    val = (val as { result: unknown }).result;
  }
  return val === null || val === undefined ? null : val;
}

export interface InitialSavingsAnalysisResult {
  rows: InitialSavingsRow[];
  analyzedRows: Array<MarkedImportRow<Record<string, unknown>>>;
  totalRawRows: number;
  validRowCount: number;
  skippedRows: number;
  mergedRows: number;
  invalidCount: number;
}

async function toExcelArrayBuffer(
  fileOrBuffer: File | ArrayBuffer | Uint8Array
): Promise<ArrayBuffer> {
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

async function prepareInitialSavingsParsingContext(
  fileOrBuffer: File | ArrayBuffer | Uint8Array,
  registeredMembers?: InitialSavingsTemplateMember[]
) {
  const buffer = await toExcelArrayBuffer(fileOrBuffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) {
    throw new Error('File Excel kosong atau tidak valid');
  }

  const headers: Record<string, number> = {};
  worksheet.getRow(1).eachCell((cell, colNumber) => {
    const raw = extractCellValue(cell);
    const headerName = raw !== null && raw !== undefined ? String(raw).trim().toLowerCase() : '';
    if (headerName) {
      headers[headerName] = colNumber;
    }
  });

  const headerList = Object.keys(headers);

  if (
    headerList.includes('jumlah_pinjaman') ||
    headerList.includes('jenis_pinjaman') ||
    headerList.includes('pangkat') ||
    headerList.includes('tanggal_lahir') ||
    headerList.includes('tanggal lahir')
  ) {
    throw new Error(
      'File tidak sesuai! Pastikan Anda mengunggah file dari "Unduh Template Saldo Awal (.xlsx)" pada menu ini.'
    );
  }

  const missingColumns = REQUIRED_SAVINGS_HEADERS.filter((col) => !headers[col]);
  if (missingColumns.length > 0) {
    throw new Error(
      `Header kolom tidak sesuai template Saldo Awal Simpanan. Kolom yang kurang: ${missingColumns.join(', ')}`
    );
  }

  let membersToValidate: InitialSavingsTemplateMember[] | null = null;
  if (Array.isArray(registeredMembers)) {
    membersToValidate = registeredMembers;
  } else if (registeredMembers === undefined) {
    membersToValidate = await fetchRegisteredMembersFallback();
  }

  const memberMap = new Map<string, string>();
  if (membersToValidate !== null) {
    for (const m of membersToValidate) {
      const nrpKey = m.nrp !== null && m.nrp !== undefined ? String(m.nrp).trim() : '';
      if (nrpKey) {
        memberMap.set(nrpKey, m.nama !== null && m.nama !== undefined ? String(m.nama).trim() : '');
      }
    }
  }

  return { worksheet, headers, membersToValidate, memberMap };
}

function validateSavingsMemberRow(
  nrp: string,
  namaDisplay: string,
  totalNominal: number,
  membersToValidate: InitialSavingsTemplateMember[] | null,
  memberMap: Map<string, string>
): { isValid: boolean; errorMessage?: string; reasonCode?: string } {
  if (
    membersToValidate !== null &&
    (totalNominal > 0 ||
      !memberMap.has(nrp) ||
      normalizeName(namaDisplay) !== normalizeName(memberMap.get(nrp) || ''))
  ) {
    if (!memberMap.has(nrp)) {
      return {
        isValid: false,
        reasonCode: 'UNREGISTERED_NRP',
        errorMessage: `NRP ${nrp} (${namaDisplay}) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!`,
      };
    }
    if (normalizeName(namaDisplay) !== normalizeName(memberMap.get(nrp) || '')) {
      const dbNama = memberMap.get(nrp) || '';
      return {
        isValid: false,
        reasonCode: 'NAME_MISMATCH',
        errorMessage: `Nama tidak cocok! Di Excel tertulis '${namaDisplay}', sedangkan di sistem untuk NRP ${nrp} terdaftar atas nama '${dbNama}'.`,
      };
    }
  }
  return { isValid: true };
}

/**
 * Mem-parsing file Excel upload Saldo Awal Simpanan dan memvalidasi keberadaan kolom wajib
 * serta kecocokan NRP dan Nama terhadap master data anggota.
 * Mengembalikan nilai nominal murni (as-is, tanpa rumus pembagian/perkalian, default 0 jika kosong).
 */
export async function parseInitialSavingsExcel(
  fileOrBuffer: File | ArrayBuffer | Uint8Array,
  registeredMembers?: InitialSavingsTemplateMember[]
): Promise<InitialSavingsRow[]> {
  const { worksheet, headers, membersToValidate, memberMap } =
    await prepareInitialSavingsParsingContext(fileOrBuffer, registeredMembers);

  const rows: InitialSavingsRow[] = [];

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const getVal = (colName: string): unknown => {
      const idx = headers[colName];
      if (!idx) return null;
      return extractCellValue(row.getCell(idx));
    };

    const rawNoRef = getVal('nomor_referensi');
    const nomorReferensi = rawNoRef !== null && rawNoRef !== undefined ? String(rawNoRef).trim() : '';
    const rawNrp = getVal('nrp');
    const nrp = rawNrp !== null && rawNrp !== undefined ? String(rawNrp).trim() : '';
    const rawNama = getVal('nama');
    const namaStr = rawNama !== null && rawNama !== undefined ? String(rawNama).trim() : '';

    // Lewati baris yang benar-benar kosong
    if (!nrp && !namaStr) {
      return;
    }

    if (!nrp) {
      return;
    }

    const pokok = parseAmount(getVal('jumlah_simpanan_pokok'));
    const wajib = parseAmount(getVal('jumlah_simpanan_wajib'));
    const belanja = parseAmount(getVal('jumlah_simpanan_belanja'));
    const lebaran = parseAmount(getVal('jumlah_simpanan_lebaran'));
    const totalNominal = pokok + wajib + belanja + lebaran;
    const namaDisplay = namaStr || '-';

    const { isValid, errorMessage } = validateSavingsMemberRow(
      nrp,
      namaDisplay,
      totalNominal,
      membersToValidate,
      memberMap
    );

    rows.push({
      nomor_referensi: nomorReferensi,
      nrp,
      nama: namaDisplay,
      jumlah_simpanan_pokok: pokok,
      jumlah_simpanan_wajib: wajib,
      jumlah_simpanan_belanja: belanja,
      jumlah_simpanan_lebaran: lebaran,
      isValid,
      errorMessage,
    });
  });

  if (rows.length === 0) {
    throw new Error('Tidak ada data saldo awal valid yang ditemukan di dalam file Excel.');
  }

  return rows;
}

/**
 * Companion analysis parser untuk Saldo Awal Simpanan:
 * Mengumpulkan status baris-per-baris (`VALID`, `SKIPPED`, `MERGED_DUPLICATE`)
 * untuk pratinjau selisih dan Export Excel Bertanda (.xlsx) dengan 0 query D1.
 */
export async function parseInitialSavingsExcelWithAnalysis(
  fileOrBuffer: File | ArrayBuffer | Uint8Array,
  registeredMembers?: InitialSavingsTemplateMember[]
): Promise<InitialSavingsAnalysisResult> {
  const { worksheet, headers, membersToValidate, memberMap } =
    await prepareInitialSavingsParsingContext(fileOrBuffer, registeredMembers);

  const analyzedRows: Array<MarkedImportRow<Record<string, unknown>>> = [];
  const dedupedRows: Array<InitialSavingsRow | null> = [];
  const lastValidByNrp = new Map<string, { analyzedIndex: number; rowIndex: number }>();

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;

    const getVal = (colName: string): unknown => {
      const idx = headers[colName];
      if (!idx) return null;
      return extractCellValue(row.getCell(idx));
    };

    const rawNoRef = getVal('nomor_referensi');
    const nomorReferensi = rawNoRef !== null && rawNoRef !== undefined ? String(rawNoRef).trim() : '';
    const rawNrp = getVal('nrp');
    const nrp = rawNrp !== null && rawNrp !== undefined ? String(rawNrp).trim() : '';
    const rawNama = getVal('nama');
    const namaStr = rawNama !== null && rawNama !== undefined ? String(rawNama).trim() : '';
    const rawPokok = getVal('jumlah_simpanan_pokok');
    const rawWajib = getVal('jumlah_simpanan_wajib');
    const rawBelanja = getVal('jumlah_simpanan_belanja');
    const rawLebaran = getVal('jumlah_simpanan_lebaran');

    // Lewati baris yang benar-benar kosong di seluruh kolom
    if (
      !nomorReferensi &&
      !nrp &&
      !namaStr &&
      rawPokok === null &&
      rawWajib === null &&
      rawBelanja === null &&
      rawLebaran === null
    ) {
      return;
    }

    const pokok = parseAmount(rawPokok);
    const wajib = parseAmount(rawWajib);
    const belanja = parseAmount(rawBelanja);
    const lebaran = parseAmount(rawLebaran);

    const snapshotData: Record<string, unknown> = {
      nomor_referensi: nomorReferensi,
      nrp,
      nama: namaStr,
      jumlah_simpanan_pokok: pokok,
      jumlah_simpanan_wajib: wajib,
      jumlah_simpanan_belanja: belanja,
      jumlah_simpanan_lebaran: lebaran,
    };

    if (!nrp) {
      analyzedRows.push({
        excelRowNumber: rowNumber,
        data: snapshotData,
        status: 'SKIPPED',
        reasonCode: 'MISSING_NRP',
        reasonLabel: 'Kolom NRP kosong',
      });
      return;
    }

    const totalNominal = pokok + wajib + belanja + lebaran;
    const namaDisplay = namaStr || '-';
    const { isValid, errorMessage, reasonCode } = validateSavingsMemberRow(
      nrp,
      namaDisplay,
      totalNominal,
      membersToValidate,
      memberMap
    );

    const parsedRow: InitialSavingsRow = {
      nomor_referensi: nomorReferensi,
      nrp,
      nama: namaDisplay,
      jumlah_simpanan_pokok: pokok,
      jumlah_simpanan_wajib: wajib,
      jumlah_simpanan_belanja: belanja,
      jumlah_simpanan_lebaran: lebaran,
      isValid,
      errorMessage,
    };

    if (isValid) {
      const prev = lastValidByNrp.get(nrp);
      if (prev) {
        analyzedRows[prev.analyzedIndex] = {
          ...analyzedRows[prev.analyzedIndex],
          status: 'MERGED_DUPLICATE',
          reasonCode: 'DUPLICATE_NRP',
          reasonLabel: 'NRP duplikat di file Excel — baris terakhir digunakan',
        };
        dedupedRows[prev.rowIndex] = null;
      }
    }

    const rowIndex = dedupedRows.length;
    dedupedRows.push(parsedRow);

    const analyzedIndex = analyzedRows.length;
    analyzedRows.push({
      excelRowNumber: rowNumber,
      data: {
        ...snapshotData,
        nama: namaDisplay,
      },
      status: isValid ? 'VALID' : 'SKIPPED',
      reasonCode: isValid ? 'VALID' : (reasonCode ?? 'INVALID_ROW'),
      reasonLabel: isValid ? 'Cocok & siap impor' : (errorMessage ?? 'Data tidak valid'),
    });

    if (isValid) {
      lastValidByNrp.set(nrp, { analyzedIndex, rowIndex });
    }
  });

  if (analyzedRows.length === 0) {
    throw new Error('Tidak ada data saldo awal valid yang ditemukan di dalam file Excel.');
  }

  const rows = dedupedRows.filter((r): r is InitialSavingsRow => r !== null);
  const totalRawRows = analyzedRows.length;
  const validRowCount = analyzedRows.filter((r) => r.status === 'VALID').length;
  const skippedRows = analyzedRows.filter((r) => r.status === 'SKIPPED').length;
  const mergedRows = analyzedRows.filter((r) => r.status === 'MERGED_DUPLICATE').length;
  const invalidCount = rows.filter((r) => r.isValid === false).length;

  return {
    rows,
    analyzedRows,
    totalRawRows,
    validRowCount,
    skippedRows,
    mergedRows,
    invalidCount,
  };
}

