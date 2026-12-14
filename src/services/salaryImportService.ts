import ExcelJS from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import {
  getCachedMasterWithinCooldown,
  getServerSyncVersions,
  invalidateMasterCache,
} from '../utils/masterSyncCache';
import {
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  isValidPeriodKey,
} from '../shared/engines/loanScheduleEngine';
import { getEffectivePeriodDateIso } from '../utils/depositCashFlowFormat';
import { type InitialLoanRow } from '../utils/initialLoansParser';
import {
  getSyncedActiveLoans,
  normalizeEngine1LoanRow,
  type InitialLoansSyncResult,
  type Loan,
} from './loanService';
import {
  getDepositTypes,
  getSyncedMemberDeposits,
  parseMonthlySummary,
} from './depositManagementService';
import {
  matchesSatkerFilter,
  getSatkerFileSlug,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../utils/satkerHelper';
import {
  getRateTiers,
  getMemberLebaranRates,
  buildSavingsRateResolver,
  normalizeDepositTypeCode,
} from './savingsRateService';
import {
  getSyncedActiveFlexibleCredits,
  type FlexibleCreditRecord,
  type FlexibleCreditType,
} from './flexibleCreditService';

export type ReconciliationResult = {
  nomor_referensi?: string;
  nrp: string;
  nama: string;
  satker?: string | null;
  gaji_pokok?: number | null;
  thp?: number | null;
  take_home_pay: number | null;
  angsuran_lain_lain?: number | null;
  rekening_baru?: string | null;
  excel_account_number: string | null;
  db_account_number: string | null;
  status: 'MATCH' | 'NOT_FOUND' | 'CONFLICT';
};

export interface SalaryImportProgress {
  processed: number;
  total: number;
  currentLabel: string;
  updatedCount: number;
  skippedCount: number;
}

export interface ReconciliationItemPayload {
  nrp: string | number;
  gaji_pokok?: any;
  thp?: any;
  take_home_pay?: any;
  angsuran_lain_lain?: any;
  rekening_baru?: string | null;
  bank_account_number?: string | null;
  excel_account_number?: string | null;
  final_account_number?: string | null;
  [key: string]: any;
}

/**
 * Sanitasi nilai numerik agar bersih dari karakter non-numerik (Rp, titik, spasi, desimal ,00).
 */
export const cleanNumber = (val: any): number => {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  let str = String(val).trim();
  // Tangani format mata uang yang diakhiri sen seperti ',00' atau '.00'
  str = str.replace(/[,.]00$/, '');
  const cleaned = str.replace(/[^0-9]/g, '');
  return Number(cleaned) || 0;
};

/**
 * Mengambil nilai gaji pokok numerik secara konsisten dari berbagai alias kolom pada anggota.
 * Mengutamakan nilai positif pertama dari master_thp, take_home_pay, gaji_pokok, base_salary, atau salary.
 */
export function resolveMemberSalary(
  member: {
    master_thp?: any;
    take_home_pay?: any;
    gaji_pokok?: any;
    base_salary?: any;
    salary?: any;
  } | null | undefined
): number {
  if (!member) return 0;
  const candidates = [
    member.master_thp,
    member.take_home_pay,
    member.gaji_pokok,
    member.base_salary,
    member.salary,
  ];
  for (const val of candidates) {
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      const num = cleanNumber(val);
      if (num > 0) return num;
    }
  }
  return 0;
}

export function normalizeNrpValue(raw: any): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'number') {
    if (isNaN(raw)) return '';
    return String(Math.trunc(raw)).trim();
  }
  return String(raw).trim();
}

export function stripLeadingZeros(nrp: string): string {
  return nrp.replace(/^0+/, '') || nrp;
}

const extractCellValue = (val: any): any => {
  if (val && typeof val === 'object') {
    if ('result' in val && val.result !== undefined) return val.result;
    if ('text' in val && val.text !== undefined) return val.text;
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((rt: any) => rt?.text ?? '').join('');
    }
    if ('value' in val && val.value !== undefined) return val.value;
  }
  return val;
};

const normalizeHeader = (raw: any): string =>
  String(extractCellValue(raw) ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');

const queryActiveMembersForTemplate = async (): Promise<any[]> => {
  const res = await apiFetch<{ members?: any[] }>('/api/members?status=aktif', {
    method: 'GET',
  });
  return Array.isArray(res?.members) ? res.members : [];
};

/**
 * Membangun workbook Excel template rekonsiliasi 6 kolom:
 * nomor_referensi, NRP, Nama Lengkap, Nomor Rekening, Gaji Pokok, Angsuran Lain-lain.
 */
export const buildSalaryReconciliationWorkbook = (members: any[]): ExcelJS.Workbook => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Template Rekonsiliasi');

  worksheet.columns = [
    { header: 'nomor_referensi', key: 'nomor_referensi', width: 20 },
    { header: 'NRP', key: 'nrp', width: 20 },
    { header: 'Nama Lengkap', key: 'nama', width: 30 },
    { header: 'Nomor Rekening', key: 'nomor_rekening', width: 25 },
    { header: 'Gaji Pokok', key: 'gaji_pokok', width: 25 },
    { header: 'Angsuran Lain-lain', key: 'angsuran_lain_lain', width: 25 },
  ];

  worksheet.getRow(1).font = { bold: true };
  worksheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFD3D3D3' },
  };

  const applyRowFormats = (row: ExcelJS.Row) => {
    row.getCell(1).numFmt = '@';
    row.getCell(2).numFmt = '@';
    row.getCell(4).numFmt = '@';
    row.getCell(5).numFmt = '#,##0';
    row.getCell(6).numFmt = '#,##0';
  };

  if (members && members.length > 0) {
    members.forEach((anggota: any) => {
      const row = worksheet.addRow({
        nomor_referensi: String(anggota.nomor_referensi ?? ''),
        nrp: String(anggota.nrp ?? ''),
        nama: String(anggota.nama ?? ''),
        nomor_rekening: String(anggota.bank_account_number ?? ''),
        gaji_pokok: resolveMemberSalary(anggota),
        angsuran_lain_lain: Number(anggota.angsuran_lain_lain ?? 0) || 0,
      });
      applyRowFormats(row);
    });
  } else {
    const row = worksheet.addRow({
      nomor_referensi: 'REF-001',
      nrp: '12345678',
      nama: 'Contoh Nama',
      nomor_rekening: '0011223344',
      gaji_pokok: 0,
      angsuran_lain_lain: 0,
    });
    applyRowFormats(row);
  }

  return workbook;
};

/**
 * Menghasilkan dan mengunduh template Excel 6 kolom untuk rekonsiliasi gaji & rekening:
 * nomor_referensi, NRP, Nama Lengkap, Nomor Rekening, Gaji Pokok, Angsuran Lain-lain.
 */
export const downloadSalaryReconciliationTemplate = async (
  selectedSatker?: string
): Promise<boolean> => {
  try {
    // 1. Ambil data anggota aktif dari D1 (/api/members?status=aktif)
    const rawMembers = await queryActiveMembersForTemplate();
    const filteredMembers =
      selectedSatker && selectedSatker !== SATKER_ALL
        ? rawMembers.filter((m: any) => matchesSatkerFilter(m.satker, selectedSatker))
        : rawMembers;

    // 2. Inisialisasi workbook dan worksheet 6 kolom baku
    const workbook = buildSalaryReconciliationWorkbook(filteredMembers);

    // 3. Generate dan trigger unduhan file
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const satkerSuffix =
      selectedSatker && selectedSatker !== SATKER_ALL
        ? `_${getSatkerFileSlug(selectedSatker)}`
        : '';
    link.setAttribute(
      'download',
      `Template_Rekonsiliasi${satkerSuffix}_${new Date().toISOString().split('T')[0]}.xlsx`
    );
    document.body.appendChild(link);
    link.click();

    link.parentNode?.removeChild(link);
    window.URL.revokeObjectURL(url);

    return true;
  } catch (error) {
    console.error('Error generating salary template:', error);
    throw error;
  }
};

export const downloadSalaryTemplate = downloadSalaryReconciliationTemplate;

export const parseSalaryReconciliationFile = async (
  file: File,
  onProgress?: (progress: SalaryImportProgress) => void
): Promise<ReconciliationResult[]> => {
  try {
    onProgress?.({
      processed: 0,
      total: 0,
      currentLabel: 'Membaca file Excel...',
      updatedCount: 0,
      skippedCount: 0,
    });
    const arrayBuffer = await file.arrayBuffer();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(arrayBuffer);

    const worksheet = workbook.getWorksheet(1);
    if (!worksheet) {
      throw new Error('Worksheet tidak ditemukan dalam file Excel');
    }

    const results: ReconciliationResult[] = [];
    const nrpList: string[] = [];

    // Temporary store from excel
    const excelDataMap = new Map<string, any>();

    // Default posisi kolom 1-based dengan dukungan deteksi header dinamis
    const colIndex = {
      nomorReferensi: null as number | null,
      nrp: 1,
      nama: 2,
      account: 3,
      gajiPokok: 4,
      angsuranLainLain: 5,
    };

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) {
        row.eachCell((cell, colNum) => {
          const header = normalizeHeader(cell.value);
          const cleanHeader = header.replace(/\./g, '').trim();
          if (cleanHeader === 'nomor referensi' || cleanHeader === 'no referensi') {
            colIndex.nomorReferensi = colNum;
          } else if (header === 'nrp' || header === 'no nrp' || header === 'nomor nrp') {
            colIndex.nrp = colNum;
          } else if (header === 'nama lengkap' || header === 'nama' || header === 'nama anggota') {
            colIndex.nama = colNum;
          } else if (
            header.includes('rekening') ||
            header === 'bank account number'
          ) {
            colIndex.account = colNum;
          } else if (
            header.startsWith('gaji pokok') ||
            header.includes('take home pay') ||
            header === 'thp' ||
            header === 'master thp' ||
            header === 'gaji' ||
            header === 'base salary' ||
            header === 'salary'
          ) {
            colIndex.gajiPokok = colNum;
          } else if (
            header.startsWith('angsuran lain') ||
            header.includes('angsuran luar')
          ) {
            colIndex.angsuranLainLain = colNum;
          }
        });
        return;
      }

      const rawNomorReferensi = colIndex.nomorReferensi
        ? extractCellValue(row.getCell(colIndex.nomorReferensi).value)
        : '';
      const nomor_referensi = String(rawNomorReferensi ?? '').trim();

      const rawNrp = extractCellValue(row.getCell(colIndex.nrp).value);
      const nrp = normalizeNrpValue(rawNrp);

      const rawNama = extractCellValue(row.getCell(colIndex.nama).value);
      const nama = String(rawNama ?? '').trim();

      const rawAccount = extractCellValue(row.getCell(colIndex.account).value);
      const account_number = String(rawAccount ?? '').trim();

      const rawGajiPokok = extractCellValue(row.getCell(colIndex.gajiPokok).value);
      const gajiPokok =
        rawGajiPokok !== undefined && rawGajiPokok !== null && String(rawGajiPokok).trim() !== ''
          ? cleanNumber(rawGajiPokok)
          : null;

      const rawAngsuranLain = extractCellValue(row.getCell(colIndex.angsuranLainLain).value);
      const angsuranLainLain =
        rawAngsuranLain !== undefined && rawAngsuranLain !== null && String(rawAngsuranLain).trim() !== ''
          ? cleanNumber(rawAngsuranLain)
          : 0;

      if (nrp) {
        nrpList.push(nrp);
        excelDataMap.set(nrp, {
          nomor_referensi,
          nama,
          account_number,
          thp: gajiPokok,
          angsuran_lain_lain: angsuranLainLain,
        });
      }
    });

    // Fetch members from D1 (/api/members) & match exact or leading-zero-stripped NRP
    const uniqueNrps = Array.from(new Set(nrpList));
    const dbDataMap = new Map<string, any>();

    if (uniqueNrps.length > 0) {
      const membersRes = await apiFetch<{ members?: any[] }>('/api/members', {
        method: 'GET',
      });
      const allMembers = Array.isArray(membersRes?.members) ? membersRes.members : [];
      const byExact = new Map<string, any>();
      const byStripped = new Map<string, any>();

      for (const a of allMembers) {
        const cleanDbNrp = normalizeNrpValue(a.nrp);
        if (!cleanDbNrp) continue;
        if (!byExact.has(cleanDbNrp)) {
          byExact.set(cleanDbNrp, a);
        }
        const stripped = stripLeadingZeros(cleanDbNrp);
        if (stripped && !byStripped.has(stripped)) {
          byStripped.set(stripped, a);
        }
      }

      for (const excelNrp of uniqueNrps) {
        const match =
          byExact.get(excelNrp) ||
          byExact.get(stripLeadingZeros(excelNrp)) ||
          byStripped.get(stripLeadingZeros(excelNrp));
        if (match) {
          dbDataMap.set(excelNrp, match);
        }
      }
    }

    // Classify in measured chunks so UI progress stays responsive
    const entries = Array.from(excelDataMap.entries());
    const total = entries.length;
    const CHUNK_SIZE = 20;
    let processed = 0;
    let matchedCount = 0;
    let skippedCount = 0;

    if (total === 0) {
      onProgress?.({
        processed: 0,
        total: 0,
        currentLabel: 'Tidak ada baris data valid',
        updatedCount: 0,
        skippedCount: 0,
      });
    } else {
      for (let i = 0; i < total; i += CHUNK_SIZE) {
        const chunk = entries.slice(i, i + CHUNK_SIZE);
        let lastNama = '';
        let lastCanonicalNrp = '';

        for (const [nrp, excelRow] of chunk) {
          const dbRow = dbDataMap.get(nrp);
          const canonicalNrp = dbRow?.nrp ? normalizeNrpValue(dbRow.nrp) : nrp;

          let status: 'MATCH' | 'NOT_FOUND' | 'CONFLICT' = 'MATCH';

          if (!dbRow) {
            status = 'NOT_FOUND';
          } else if (
            excelRow.account_number &&
            dbRow.bank_account_number &&
            excelRow.account_number !== dbRow.bank_account_number
          ) {
            status = 'CONFLICT';
          } else if (excelRow.account_number && !dbRow.bank_account_number) {
            status = 'CONFLICT';
          }

          results.push({
            nomor_referensi: excelRow.nomor_referensi || '',
            nrp: canonicalNrp,
            nama: excelRow.nama,
            satker: dbRow?.satker ?? null,
            gaji_pokok: excelRow.thp,
            thp: excelRow.thp,
            take_home_pay: excelRow.thp,
            angsuran_lain_lain: excelRow.angsuran_lain_lain ?? 0,
            rekening_baru: excelRow.account_number || null,
            excel_account_number: excelRow.account_number || null,
            db_account_number: dbRow?.bank_account_number || null,
            status,
          });

          processed += 1;
          if (status === 'NOT_FOUND') {
            skippedCount += 1;
          } else {
            matchedCount += 1;
          }
          lastNama = excelRow.nama || dbRow?.nama || '';
          lastCanonicalNrp = canonicalNrp;
        }

        onProgress?.({
          processed,
          total,
          currentLabel: `${lastNama || 'Tanpa Nama'} (NRP: ${lastCanonicalNrp})`,
          updatedCount: matchedCount,
          skippedCount,
        });

        if (onProgress && i + CHUNK_SIZE < total) {
          await new Promise((resolve) => setTimeout(resolve, 16));
        }
      }
    }

    return results;
  } catch (error) {
    console.error('Error parsing excel file:', error);
    throw error;
  }
};

export type FinalReconciliationPayload = {
  nrp: string;
  gaji_pokok?: number | null;
  take_home_pay: number | null;
  angsuran_lain_lain?: number | null;
  final_account_number: string | null;
};

/**
 * Update data Gaji Pokok (master_thp, take_home_pay), Angsuran Lain-lain, dan nomor rekening
 * secara batch per chunk ke D1 melalui `/api/members/batch` (`action: 'update_salary'`).
 */
export const applySalaryReconciliation = async (
  previewRows: (ReconciliationItemPayload | ReconciliationResult | FinalReconciliationPayload)[],
  onProgress?: (progress: SalaryImportProgress) => void
): Promise<boolean> => {
  const errors: string[] = [];

  // Deduplicate rows by member_id/nrp (last-row wins) while preserving NOT_FOUND/keyless rows for skip count
  const dedupedValid = new Map<
    string,
    ReconciliationItemPayload | ReconciliationResult | FinalReconciliationPayload
  >();
  const passthroughRows: (
    | ReconciliationItemPayload
    | ReconciliationResult
    | FinalReconciliationPayload
  )[] = [];
  for (const row of previewRows) {
    const cleanNrp = normalizeNrpValue(row.nrp);
    const memberId = String((row as any).member_id ?? (row as any).id ?? '').trim();
    if ((row as any).status === 'NOT_FOUND' || (!memberId && !cleanNrp)) {
      passthroughRows.push(row);
    } else {
      const key = memberId ? `id:${memberId}` : `nrp:${cleanNrp}`;
      dedupedValid.set(key, row);
    }
  }
  const effectiveRows = [...dedupedValid.values(), ...passthroughRows];

  const total = effectiveRows.length;
  const CHUNK_SIZE = 250;
  let processed = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let hadSuccessfulBatch = false;

  onProgress?.({
    processed: 0,
    total,
    currentLabel: 'Memulai sinkronisasi data...',
    updatedCount: 0,
    skippedCount: 0,
  });

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = effectiveRows.slice(i, i + CHUNK_SIZE);
    const batchItems: Array<Record<string, any>> = [];
    let lastLabel = '';

    for (const item of chunk) {
      const cleanNrp = normalizeNrpValue(item.nrp);
      const memberId = String((item as any).member_id ?? (item as any).id ?? '').trim();
      const rowName = String((item as any).nama ?? '').trim();
      const rowLabel = rowName ? `${rowName} (NRP: ${cleanNrp || '-'})` : `NRP: ${cleanNrp || '-'}`;
      lastLabel = rowLabel;

      const rawGajiPokok = (item as any).gaji_pokok ?? (item as any).thp ?? item.take_home_pay;
      const hasGajiPokok =
        rawGajiPokok !== undefined && rawGajiPokok !== null && String(rawGajiPokok).trim() !== '';
      const gajiPokok = cleanNumber(rawGajiPokok);

      const rawAngsuranLain =
        (item as any).angsuran_lain_lain ??
        (item as any)['Angsuran Lain-lain'] ??
        (item as any).angsuran_luar;
      const hasAngsuranLain =
        rawAngsuranLain !== undefined && rawAngsuranLain !== null && String(rawAngsuranLain).trim() !== '';
      const angsuranLainLain = cleanNumber(rawAngsuranLain);

      const bankAcc = String(
        (item as any).rekening_baru ||
        (item as any).bank_account_number ||
        (item as any).final_account_number ||
        (item as any).excel_account_number ||
        ''
      ).trim();

      const updatePayload: Record<string, any> = {};

      if (hasGajiPokok && gajiPokok >= 0) {
        updatePayload.master_thp = gajiPokok;
        updatePayload.take_home_pay = gajiPokok;
      }

      if (hasAngsuranLain && angsuranLainLain >= 0) {
        updatePayload.angsuran_lain_lain = angsuranLainLain;
      }

      if (bankAcc) {
        updatePayload.bank_account_number = bankAcc;
      }

      if ((item as any).status === 'NOT_FOUND' || (!memberId && !cleanNrp) || Object.keys(updatePayload).length === 0) {
        skippedCount += 1;
        processed += 1;
        continue;
      }

      batchItems.push({
        ...(memberId ? { id: memberId } : {}),
        ...(cleanNrp ? { nrp: cleanNrp } : {}),
        ...updatePayload,
      });
    }

    if (batchItems.length > 0) {
      try {
        const res = await apiFetch<{
          success?: boolean;
          updatedCount?: number;
          errors?: string[];
        }>('/api/members/batch', {
          method: 'POST',
          body: JSON.stringify({
            action: 'update_salary',
            items: batchItems,
          }),
        });
        updatedCount += Number(res?.updatedCount ?? batchItems.length);
        hadSuccessfulBatch = true;
        if (Array.isArray(res?.errors) && res.errors.length > 0) {
          errors.push(...res.errors);
        }
      } catch (err: any) {
        console.error('Gagal update batch gaji:', err);
        errors.push(err?.message || 'Gagal memperbarui data gaji anggota.');
      }
      processed += batchItems.length;
    }

    onProgress?.({
      processed,
      total,
      currentLabel: lastLabel || 'Memproses...',
      updatedCount,
      skippedCount,
    });

    if (onProgress && i + CHUNK_SIZE < total) {
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }

  if (updatedCount > 0 || hadSuccessfulBatch) {
    await invalidateMasterCache('anggota');
  }

  return true;
};

export const confirmSalaryReconciliation = async (payload: FinalReconciliationPayload[]): Promise<boolean> => {
  try {
    const deduped = new Map<string, Record<string, any>>();
    for (const item of payload as any[]) {
      const memberId = String(item.member_id ?? item.id ?? '').trim();
      const nrp = normalizeNrpValue(item.nrp);
      if (!memberId && !nrp) continue;
      const bankAcc = String(
        item.bank_account_number ?? item.rekening_baru ?? item.final_account_number ?? ''
      ).trim();
      const key = memberId ? `id:${memberId}` : `nrp:${nrp}`;
      deduped.set(key, {
        id: item.member_id ?? item.id,
        nrp: item.nrp,
        master_thp: item.master_thp ?? item.take_home_pay ?? item.thp ?? item.gaji_bersih ?? 0,
        take_home_pay: item.take_home_pay ?? item.master_thp ?? item.thp ?? item.gaji_bersih ?? 0,
        angsuran_lain_lain: item.angsuran_lain_lain,
        ...(bankAcc ? { bank_account_number: bankAcc } : {}),
      });
    }

    const items = Array.from(deduped.values());
    if (items.length === 0) {
      await apiFetch<{ success?: boolean; updatedCount?: number }>('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_salary',
          items: [],
        }),
      });
      return true;
    }

    const CHUNK_SIZE = 250;
    for (let i = 0; i < items.length; i += CHUNK_SIZE) {
      const chunk = items.slice(i, i + CHUNK_SIZE);
      await apiFetch<{ success?: boolean; updatedCount?: number }>('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_salary',
          items: chunk,
        }),
      });
    }

    await invalidateMasterCache('anggota');

    return true;
  } catch (error) {
    console.error('Error confirming reconciliation:', error);
    throw error;
  }
};

export interface MemberSalaryAccountItem {
  id: string;
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir?: string | null;
  bank_account_number?: string | null;
  take_home_pay?: number | null;
  master_thp?: number | null;
  gaji_pokok?: number | null;
  base_salary?: number | null;
  salary?: number | null;
  angsuran_lain_lain?: number | null;
  status?: string | null;
  membership_status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

const OPTIONAL_MEMBER_SALARY_SELECT_COLS = [
  'nomor_referensi',
  'satker',
  'salary',
  'angsuran_lain_lain',
  'gaji_pokok',
  'take_home_pay',
  'master_thp',
  'tanggal_lahir',
  'membership_status',
];

export function isFallbackError(error: any): boolean {
  if (!error) return false;
  const msg = String(error.message || '').toLowerCase();
  return (
    error.code === '42P01' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist') ||
    msg.includes('fetch') ||
    msg.includes('network') ||
    msg.includes('failed to fetch')
  );
}

/**
 * Mengambil data gaji, angsuran lain-lain, dan rekening anggota dari D1 (`/api/members`) untuk refresh instan.
 */
export async function fetchMemberSalaryData(): Promise<MemberSalaryAccountItem[]> {
  try {
    const res = await apiFetch<{ members?: MemberSalaryAccountItem[] }>('/api/members', {
      method: 'GET',
    });
    return Array.isArray(res?.members) ? res.members : [];
  } catch (err: any) {
    if (isFallbackError(err)) {
      return [];
    }
    throw err;
  }
}

/**
 * Mengambil seluruh data anggota beserta gaji (`take_home_pay`/`master_thp`),
 * `angsuran_lain_lain`, dan nomor rekening dari Cloudflare D1 (`/api/members`).
 */
export async function fetchMembersSalaryAndAccounts(): Promise<MemberSalaryAccountItem[]> {
  try {
    const res = await apiFetch<{ members?: MemberSalaryAccountItem[] }>('/api/members', {
      method: 'GET',
    });
    return Array.isArray(res?.members) ? res.members : [];
  } catch (err: any) {
    if (isFallbackError(err)) {
      console.warn('Graceful fallback for fetchMembersSalaryAndAccounts:', err?.message);
      return [];
    }
    throw err;
  }
}

const PAYROLL_FULL_MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

/**
 * Mengekspor daftar tagihan kolektif potong gaji per Satker (.xlsx) untuk periode bulan & tahun terpilih,
 * mencakup Simpanan Wajib, Simpanan Belanja, Simpanan Lebaran, Angsuran Pinjaman, Tagihan Bon Toko,
 * dan Tunggakan Gagal Debet beserta kolom Realisasi Terpotong.
 */
export async function exportPayrollBillingBySatkerExcel(params: {
  year: number;
  month: number;
  selectedSatker: string;
  members?: MemberSalaryAccountItem[];
}): Promise<{ exportedCount: number; totalBill: number }> {
  const { year, month, selectedSatker, members: providedMembers } = params;

  const baseMembers =
    providedMembers && providedMembers.length > 0
      ? providedMembers
      : await fetchMembersSalaryAndAccounts();

  const targetMembers = baseMembers
    .filter((m) => {
      const st = String(m.status || '').toLowerCase();
      const mst = String(m.membership_status || '').toUpperCase();
      if (mst === 'RESIGNED' || mst === 'BLOCKED') return false;
      if (st === 'nonaktif' && mst !== 'SUSPENDED') return false;
      return matchesSatkerFilter(m.satker, selectedSatker);
    })
    .sort((a, b) => String(a.nama || '').localeCompare(String(b.nama || ''), 'id-ID'));

  const [
    syncedDepositTypes,
    syncedMemberDeposits,
    rateTiers,
    memberLebaranRates,
    periodDepositTxs,
    syncedActiveLoansResult,
    flexibleCreditsSync,
  ] = await Promise.all([
    getDepositTypes().catch(() => [] as any[]),
    getSyncedMemberDeposits().catch(() => [] as any[]),
    getRateTiers(undefined, false).catch(() => []),
    getMemberLebaranRates().catch(() => []),
    apiFetch<{ transactions?: any[] }>(
      '/api/deposits?view=transactions&period_year=' +
        encodeURIComponent(String(year)) +
        '&period_month=' +
        encodeURIComponent(String(month)),
      { method: 'GET' }
    )
      .then((r) => (Array.isArray(r?.transactions) ? r.transactions : []))
      .catch(() => []),
    (async (): Promise<Loan[]> => {
      try {
        const cooldownHit = await getCachedMasterWithinCooldown<Loan[]>('active_loans').catch(
          () => null
        );
        if (cooldownHit && Array.isArray(cooldownHit.data)) {
          return cooldownHit.data;
        }
        const versionsRes = await getServerSyncVersions(['active_loans']).catch(() => null);
        if (
          typeof versionsRes?.versions?.active_loans === 'number' &&
          Number.isFinite(versionsRes.versions.active_loans)
        ) {
          return await getSyncedActiveLoans({ prefetchedVersions: versionsRes });
        }
      } catch {
        // Fallback ke /api/loans/matrix di bawah
      }
      return [];
    })(),
    getSyncedActiveFlexibleCredits()
      .then((credits) => ({ ok: true as const, credits }))
      .catch(() => ({ ok: false as const, credits: [] as FlexibleCreditRecord[] })),
  ]);

  let storeCreditRes: { plans?: any[]; schedules?: any[] } = { plans: [], schedules: [] };
  let activeFailedDebits: any[] = [];
  if (flexibleCreditsSync.credits.length === 0) {
    const [fallbackScRes, fallbackFdRes] = await Promise.all([
      apiFetch<{ plans?: any[]; schedules?: any[] }>(
        '/api/store-credit?plan_status=active',
        { method: 'GET' }
      ).catch(() => ({ plans: [], schedules: [] })),
      apiFetch<{ records?: any[] }>('/api/failed-debits?status=active', { method: 'GET' })
        .then((r) => (Array.isArray(r?.records) ? r.records : []))
        .catch(() => []),
    ]);
    storeCreditRes = fallbackScRes;
    activeFailedDebits = fallbackFdRes;
  }

  const hasEngine1SyncedLoans =
    Array.isArray(syncedActiveLoansResult) &&
    syncedActiveLoansResult.length > 0 &&
    syncedActiveLoansResult.some(
      (l) => Boolean(l?.first_due_period) || l?.monthly_installment !== undefined
    );

  const loanMatrixRes = hasEngine1SyncedLoans
    ? { loans: syncedActiveLoansResult, schedules: [] as any[] }
    : await apiFetch<{ loans?: any[]; schedules?: any[] }>(
        `/api/loans/matrix?year=${encodeURIComponent(String(year))}`,
        { method: 'GET' }
      ).catch(() => ({ loans: [], schedules: [] }));

  let depositTypes = Array.isArray(syncedDepositTypes) ? syncedDepositTypes : [];
  if (depositTypes.length === 0) {
    depositTypes = await apiFetch<{ types?: any[] }>('/api/deposits/types', { method: 'GET' })
      .then((r) => (Array.isArray(r?.types) ? r.types : []))
      .catch(() => []);
  }

  const unpaidStoreCreditSchedules = (storeCreditRes?.schedules || []).filter(
    (s: any) =>
      Number(s?.due_year) === year &&
      Number(s?.due_month) === month &&
      ['unpaid', 'partial'].includes(String(s?.status || '').toLowerCase())
  );
  const activeStoreCreditPlans = (storeCreditRes?.plans || []).filter(
    (p: any) => String(p?.status || '').toLowerCase() === 'active'
  );

  const activeLoans = (loanMatrixRes?.loans || []).filter((l: any) =>
    ['active', 'approved', 'berjalan', 'disbursed'].includes(String(l?.status || '').toLowerCase())
  );
  const unpaidLoanSchedules = (loanMatrixRes?.schedules || []).filter((s: any) =>
    ['unpaid', 'partial'].includes(String(s?.status || '').toLowerCase())
  );

  // 1. Paid savings for (year, month) per member & deposit code (Engine 2 monthly_summary_json + archive fallback)
  const typeCodeById = new Map<string, string>();
  for (const dt of depositTypes) {
    typeCodeById.set(dt.id, normalizeDepositTypeCode(dt.code || dt.name));
  }
  const rateResolver = buildSavingsRateResolver(rateTiers, depositTypes, memberLebaranRates);
  const paidSavingsMap = new Map<string, { wajib: number; belanja: number; lebaran: number }>();
  const settledSavingsMap = new Map<string, { wajib: boolean; belanja: boolean; lebaran: boolean }>();
  const engine2MemberTypeSet = new Set<string>();
  const targetPeriodKey = `${year}-${String(month).padStart(2, '0')}`;

  for (const acc of syncedMemberDeposits || []) {
    const mId = acc?.member_id;
    const tCode =
      typeCodeById.get(acc?.deposit_type_id) ||
      normalizeDepositTypeCode(acc?.deposit_type_code || acc?.deposit_types?.code || '');
    if (!mId || !tCode) continue;

    const monthlySummary = parseMonthlySummary(acc?.monthly_summary ?? acc?.monthly_summary_json);
    const hasEngine2 =
      Object.keys(monthlySummary).length > 0 || Number(acc?.total_in_all_time || 0) > 0;
    if (!hasEngine2) continue;

    engine2MemberTypeSet.add(`${mId}::${tCode}`);
    const bucket = monthlySummary[targetPeriodKey];
    if (!bucket) continue;

    const curPaid = paidSavingsMap.get(mId) || { wajib: 0, belanja: 0, lebaran: 0 };
    const curSettled = settledSavingsMap.get(mId) || { wajib: false, belanja: false, lebaran: false };
    const amt = Math.max(0, Number(bucket.in || 0));
    if (tCode === 'WAJIB') {
      curPaid.wajib += amt;
      if (bucket.paid) curSettled.wajib = true;
    } else if (tCode === 'BELANJA') {
      curPaid.belanja += amt;
      if (bucket.paid) curSettled.belanja = true;
    } else if (tCode === 'LEBARAN') {
      curPaid.lebaran += amt;
      if (bucket.paid) curSettled.lebaran = true;
    }
    paidSavingsMap.set(mId, curPaid);
    settledSavingsMap.set(mId, curSettled);
  }

  for (const tx of periodDepositTxs) {
    if (String(tx?.transaction_type || '').toLowerCase() !== 'deposit') continue;
    const md = Array.isArray(tx.member_deposits) ? tx.member_deposits[0] : tx.member_deposits;
    const mId = tx?.member_id ?? md?.member_id;
    const tCode = typeCodeById.get(tx?.deposit_type_id ?? md?.deposit_type_id);
    if (!mId || !tCode) continue;
    if (engine2MemberTypeSet.has(`${mId}::${tCode}`)) continue;
    const cur = paidSavingsMap.get(mId) || { wajib: 0, belanja: 0, lebaran: 0 };
    const amt = Number(tx.amount || 0);
    if (tCode === 'WAJIB') cur.wajib += amt;
    else if (tCode === 'BELANJA') cur.belanja += amt;
    else if (tCode === 'LEBARAN') cur.lebaran += amt;
    paidSavingsMap.set(mId, cur);
  }

  // 2. Loan installments for (year, month) — Engine 1 virtual schedule + paralel beda jenis
  const loanOwnerMap = new Map<string, string>();
  const loansWithSchedules = new Set<string>();
  const engine1LoanIds = new Set<string>();
  for (const l of activeLoans) {
    if (l.id && l.member_id) loanOwnerMap.set(l.id, l.member_id);
  }
  const loanDueByMember = new Map<string, number>();
  const ymPrefix = `${year}-${String(month).padStart(2, '0')}`;

  for (const l of activeLoans) {
    const hasEngine1 =
      (typeof l.first_due_period === 'string' && isValidPeriodKey(l.first_due_period.trim())) ||
      Number(l.monthly_installment ?? 0) > 0;
    if (!hasEngine1 || !l.id || !l.member_id) continue;

    engine1LoanIds.add(l.id);
    loansWithSchedules.add(l.id);
    const normalized = normalizeEngine1LoanRow(l);
    const state = hydrateLoanEngineStateFromRow({
      ...normalized,
      id: String(l.id),
      member_id: String(l.member_id),
      principal_amount: Math.max(
        0,
        Math.round(Number(normalized.principal_amount ?? normalized.amount ?? 0) || 0)
      ),
    });
    const virtualRows = generateVirtualLoanSchedule(state);
    for (const v of virtualRows) {
      if (v.due_period === ymPrefix && v.status === 'UNPAID' && v.target_amount > 0) {
        loanDueByMember.set(l.member_id, (loanDueByMember.get(l.member_id) || 0) + v.target_amount);
      }
    }
  }

  for (const sched of unpaidLoanSchedules) {
    if (sched.loan_id && engine1LoanIds.has(sched.loan_id)) continue;
    const ownerId = sched.member_id || loanOwnerMap.get(sched.loan_id);
    if (!ownerId) continue;
    if (sched.loan_id) loansWithSchedules.add(sched.loan_id);
    const sYear = Number(sched.due_year || 0);
    const sMonth = Number(sched.due_month || 0);
    const matchesPeriod =
      (sYear === year && sMonth === month) ||
      (!sYear && !sMonth && String(sched.due_date || '').startsWith(ymPrefix));
    if (!matchesPeriod) continue;
    const expected = Number(
      sched.target_amount ??
        sched.total_amount ??
        sched.amount ??
        sched.installment_amount ??
        Number(sched.principal_amount || 0) + Number(sched.interest_amount || 0)
    );
    const rem = Math.max(0, expected - Number(sched.paid_amount || 0));
    if (rem > 0) {
      loanDueByMember.set(ownerId, (loanDueByMember.get(ownerId) || 0) + rem);
    }
  }
  for (const l of activeLoans) {
    if (!l.member_id || loansWithSchedules.has(l.id)) continue;
    const fallbackInst = Number(
      l.monthly_target ??
        l.planned_installment_amount ??
        l.monthly_installment ??
        l.angsuran_per_bulan ??
        0
    );
    if (fallbackInst > 0) {
      loanDueByMember.set(l.member_id, (loanDueByMember.get(l.member_id) || 0) + fallbackInst);
    }
  }

  // 3 & 4. Store credit (BON_TOKO) & Failed debit (DANA_TALANGAN) from Mesin 3 flexible_credits
  // Mesin 3 tidak memiliki jadwal tenor bulanan -> tagihan menggunakan remaining_balance siklus ACTIVE
  const bonDueByMember = new Map<string, number>();
  const failedDebitByMember = new Map<string, number>();

  if (flexibleCreditsSync.credits.length > 0) {
    for (const fc of flexibleCreditsSync.credits) {
      if (!fc || fc.status !== 'ACTIVE' || !fc.member_id) continue;
      const rem = Math.max(0, Math.round(Number(fc.remaining_balance || 0)));
      if (rem <= 0) continue;
      if (fc.credit_type === 'BON_TOKO') {
        bonDueByMember.set(fc.member_id, (bonDueByMember.get(fc.member_id) || 0) + rem);
      } else if (fc.credit_type === 'DANA_TALANGAN') {
        failedDebitByMember.set(
          fc.member_id,
          (failedDebitByMember.get(fc.member_id) || 0) + rem
        );
      }
    }
  } else {
    const bonScheduleMembers = new Set<string>();
    for (const sc of unpaidStoreCreditSchedules) {
      if (!sc.member_id) continue;
      bonScheduleMembers.add(sc.member_id);
      const rem = Math.max(0, Number(sc.target_amount || 0) - Number(sc.paid_amount || 0));
      if (rem > 0) {
        bonDueByMember.set(sc.member_id, (bonDueByMember.get(sc.member_id) || 0) + rem);
      }
    }
    for (const plan of activeStoreCreditPlans) {
      if (!plan.member_id || bonScheduleMembers.has(plan.member_id)) continue;
      const amt = Math.max(
        0,
        Math.round(
          Number(
            plan.remaining_balance ??
              plan.remaining_amount ??
              plan.monthly_installment ??
              0
          )
        )
      );
      if (amt > 0) {
        bonDueByMember.set(plan.member_id, (bonDueByMember.get(plan.member_id) || 0) + amt);
      }
    }

    for (const fd of activeFailedDebits) {
      if (!fd.member_id) continue;
      const rem = Math.max(0, Math.round(Number(fd.remaining_balance || 0)));
      if (rem > 0) {
        failedDebitByMember.set(
          fd.member_id,
          (failedDebitByMember.get(fd.member_id) || 0) + rem
        );
      }
    }
  }

  // Build Excel workbook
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
  const monthName = PAYROLL_FULL_MONTH_NAMES[month - 1] || String(month);

  const ws = workbook.addWorksheet(`Potong Gaji ${satkerSlug}`.slice(0, 31), {
    views: [{ showGridLines: true }],
  });

  ws.mergeCells('A1:M1');
  const titleCell = ws.getCell('A1');
  titleCell.value = 'DAFTAR TAGIHAN POTONG GAJI ANGGOTA PER SATKER';
  titleCell.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.mergeCells('A2:M2');
  const subCell = ws.getCell('A2');
  subCell.value = `Satker: ${satkerLabel} | Periode Potong Gaji: ${monthName} ${year}`;
  subCell.font = { name: 'Arial', size: 10, italic: true, color: { argb: 'FF475569' } };
  subCell.alignment = { horizontal: 'center', vertical: 'middle' };

  const headerRow = ws.getRow(4);
  headerRow.values = [
    'No',
    'No. Ref',
    'NRP',
    'Nama Anggota',
    'Satker',
    'Simp. Wajib',
    'Simp. Belanja',
    'Simp. Lebaran',
    'Angsuran Pinjaman',
    'Tagihan Bon Toko',
    'Tunggakan Gagal Debet',
    'Total Tagihan Potong Gaji',
    'Realisasi Terpotong',
  ];
  headerRow.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });

  let sumW = 0;
  let sumB = 0;
  let sumL = 0;
  let sumLoan = 0;
  let sumBon = 0;
  let sumFailedDebit = 0;
  let grandTotal = 0;

  targetMembers.forEach((m, idx) => {
    const isSuspended = String(m.membership_status || '').toUpperCase() === 'SUSPENDED';
    const paid = paidSavingsMap.get(m.id) || { wajib: 0, belanja: 0, lebaran: 0 };
    const settled = settledSavingsMap.get(m.id) || { wajib: false, belanja: false, lebaran: false };

    const dueW =
      isSuspended || settled.wajib
        ? 0
        : Math.max(0, rateResolver.getRateForPeriod('WAJIB', year, month) - paid.wajib);
    const dueB =
      isSuspended || settled.belanja
        ? 0
        : Math.max(0, rateResolver.getRateForPeriod('BELANJA', year, month) - paid.belanja);
    const dueL =
      isSuspended || settled.lebaran
        ? 0
        : Math.max(0, rateResolver.resolveMemberRate(m.id, 'LEBARAN', year, month) - paid.lebaran);

    const dueLoan = loanDueByMember.get(m.id) || 0;
    const dueBon = bonDueByMember.get(m.id) || 0;
    const dueFailedDebit = failedDebitByMember.get(m.id) || 0;
    const rowTotal = dueW + dueB + dueL + dueLoan + dueBon + dueFailedDebit;

    sumW += dueW;
    sumB += dueB;
    sumL += dueL;
    sumLoan += dueLoan;
    sumBon += dueBon;
    sumFailedDebit += dueFailedDebit;
    grandTotal += rowTotal;

    const excelRow = ws.addRow([
      idx + 1,
      String(m.nomor_referensi || '-'),
      String(m.nrp || '-'),
      String(m.nama || '-'),
      String(m.satker || '-').trim().toUpperCase() || '-',
      dueW,
      dueB,
      dueL,
      dueLoan,
      dueBon,
      dueFailedDebit,
      rowTotal,
      null,
    ]);

    excelRow.getCell(2).numFmt = '@';
    excelRow.getCell(3).numFmt = '@';
    for (let c = 6; c <= 13; c++) {
      excelRow.getCell(c).numFmt = '#,##0';
    }
  });

  const totalRow = ws.addRow([
    '',
    '',
    '',
    'TOTAL',
    `${targetMembers.length} Anggota`,
    sumW,
    sumB,
    sumL,
    sumLoan,
    sumBon,
    sumFailedDebit,
    grandTotal,
    null,
  ]);
  totalRow.font = { name: 'Arial', size: 10, bold: true };
  totalRow.eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF64748B' } },
      bottom: { style: 'double', color: { argb: 'FF64748B' } },
    };
  });
  for (let c = 6; c <= 13; c++) {
    totalRow.getCell(c).numFmt = '#,##0';
  }

  ws.getColumn(1).width = 6;
  ws.getColumn(2).width = 16;
  ws.getColumn(3).width = 16;
  ws.getColumn(4).width = 28;
  ws.getColumn(5).width = 18;
  ws.getColumn(6).width = 15;
  ws.getColumn(7).width = 15;
  ws.getColumn(8).width = 15;
  ws.getColumn(9).width = 18;
  ws.getColumn(10).width = 18;
  ws.getColumn(11).width = 20;
  ws.getColumn(12).width = 22;
  ws.getColumn(13).width = 20;

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Tagihan-Potong-Gaji-${satkerSlug}-${year}-${String(month).padStart(2, '0')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.parentNode?.removeChild(a);
  window.URL.revokeObjectURL(url);

  return { exportedCount: targetMembers.length, totalBill: grandTotal };
}

export interface LoanPayrollDeductionRow {
  loanId?: string;
  memberId?: string;
  nrp?: string;
  loanTypeCode?: string;
  amount?: number;
  count?: number;
  period?: string;
  paymentDate?: string;
  satker?: string;
  ref?: string;
  notes?: string;
}

export interface ImportLoanPayrollDeductionsParams {
  rows: LoanPayrollDeductionRow[];
  year: number;
  month: number;
  batchRef?: string;
  paymentMethod?: string;
  recordCashFlow?: boolean;
  auditMode?: boolean;
  onProgress?: (progress: SalaryImportProgress) => void;
}

export interface ImportLoanPayrollDeductionsResult {
  success: boolean;
  totalProcessed: number;
  totalInstallmentsPaid: number;
  totalAmountCollected: number;
  cashFlowRefs: string[];
  batchRef: string;
}

/**
 * Mengirimkan batch angsuran potong gaji bulanan Engine 1 ke `POST /api/loans/repayments`
 * (`action: 'batch_fifo'`), mendukung pinjaman paralel lewat `loan_type_code` dan
 * menginvalidasi cache `'active_loans'` setelah selesai.
 */
export async function importLoanPayrollDeductions(
  params: ImportLoanPayrollDeductionsParams
): Promise<ImportLoanPayrollDeductionsResult> {
  const {
    rows,
    year,
    month,
    batchRef,
    paymentMethod = 'potong_gaji',
    recordCashFlow = true,
    auditMode = false,
    onProgress,
  } = params;

  const effectivePeriodDate = getEffectivePeriodDateIso(year, month);
  const resolvedBatchRef =
    (batchRef || '').trim() || `PAYROLL-LOAN-${year}-${String(month).padStart(2, '0')}`;

  // Resolve member_id by NRP in 1 request if any row only supplies NRP
  const needsMemberLookup = rows.some((r) => !r.loanId && !r.memberId && Boolean(r.nrp));
  const memberIdByNrp = new Map<string, string>();
  if (needsMemberLookup) {
    const membersRes = await apiFetch<{ members?: Array<{ id: string; nrp: string }> }>(
      '/api/members',
      { method: 'GET' }
    );
    for (const m of membersRes?.members || []) {
      const cleanNrp = normalizeNrpValue(m.nrp);
      if (cleanNrp && m.id) {
        memberIdByNrp.set(cleanNrp, m.id);
        memberIdByNrp.set(stripLeadingZeros(cleanNrp), m.id);
      }
    }
  }

  // Deduplicate by loan_id or (member_id, loan_type_code) keeping latest row
  const deduped = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const cleanLoanId = String(r.loanId || '').trim();
    const cleanNrp = normalizeNrpValue(r.nrp);
    const resolvedMemberId =
      String(r.memberId || '').trim() ||
      (cleanNrp ? memberIdByNrp.get(cleanNrp) ?? memberIdByNrp.get(stripLeadingZeros(cleanNrp)) ?? '' : '');
    const cleanTypeCode = String(r.loanTypeCode || '').trim().toUpperCase();

    if (!cleanLoanId && !resolvedMemberId) continue;

    const dedupeKey = cleanLoanId
      ? `loan:${cleanLoanId}`
      : `member:${resolvedMemberId}::${cleanTypeCode || 'DEFAULT'}`;

    deduped.set(dedupeKey, {
      ...(cleanLoanId ? { loan_id: cleanLoanId } : {}),
      ...(resolvedMemberId ? { member_id: resolvedMemberId } : {}),
      ...(cleanTypeCode ? { loan_type_code: cleanTypeCode } : {}),
      ...(r.amount !== undefined ? { amount: Math.round(Number(r.amount)) } : {}),
      ...(r.count !== undefined ? { count: r.count } : {}),
      ...(r.period ? { period: r.period } : {}),
      ...(r.paymentDate ? { payment_date: r.paymentDate } : {}),
      ...(r.satker ? { satker: r.satker } : {}),
      ...(r.ref ? { ref: r.ref } : {}),
      ...(r.notes ? { notes: r.notes } : {}),
    });
  }

  const items = Array.from(deduped.values());
  const total = items.length;
  onProgress?.({
    processed: 0,
    total,
    currentLabel: 'Memproses angsuran potong gaji pinjaman...',
    updatedCount: 0,
    skippedCount: Math.max(0, rows.length - total),
  });

  if (total === 0) {
    return {
      success: true,
      totalProcessed: 0,
      totalInstallmentsPaid: 0,
      totalAmountCollected: 0,
      cashFlowRefs: [],
      batchRef: resolvedBatchRef,
    };
  }

  const CHUNK_SIZE = 250;
  let processed = 0;
  let totalInstallmentsPaid = 0;
  let totalAmountCollected = 0;
  const cashFlowRefs = new Set<string>();

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    const res = await apiFetch<{
      success?: boolean;
      totalInstallmentsPaid?: number;
      totalAmountCollected?: number;
      cashFlowRefs?: string[];
    }>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'batch_fifo',
        batch_ref: resolvedBatchRef,
        year,
        month,
        cutoff_date: effectivePeriodDate,
        payment_method: paymentMethod,
        record_cash_flow: auditMode ? false : recordCashFlow,
        ...(auditMode ? { audit_mode: true } : {}),
        items: chunk,
      }),
    });

    processed = Math.min(processed + chunk.length, total);
    totalInstallmentsPaid += Number(res?.totalInstallmentsPaid ?? 0);
    totalAmountCollected += Number(res?.totalAmountCollected ?? 0);
    for (const ref of res?.cashFlowRefs || []) {
      if (ref) cashFlowRefs.add(ref);
    }

    onProgress?.({
      processed,
      total,
      currentLabel: `Memproses angsuran pinjaman (${processed}/${total})...`,
      updatedCount: processed,
      skippedCount: Math.max(0, rows.length - total),
    });
  }

  await invalidateMasterCache('active_loans');

  return {
    success: true,
    totalProcessed: total,
    totalInstallmentsPaid,
    totalAmountCollected,
    cashFlowRefs: Array.from(cashFlowRefs),
    batchRef: resolvedBatchRef,
  };
}

export interface CancelLoanPayrollDeductionsParams {
  batchRef?: string;
  loanIds?: string[];
  period?: string;
  items?: Array<{ loanId?: string; termNumber?: number; period?: string; ref?: string }>;
  recordCashFlow?: boolean;
  auditMode?: boolean;
}

/**
 * Membatalkan batch angsuran potong gaji pinjaman menggunakan `action: 'cancel_pembayaran'`
 * dan menginvalidasi cache `'active_loans'`.
 */
export async function cancelLoanPayrollDeductions(
  params: CancelLoanPayrollDeductionsParams
): Promise<Record<string, unknown>> {
  const payload: Record<string, unknown> = {
    action: 'cancel_pembayaran',
  };
  if (params.batchRef) payload.batch_ref = params.batchRef;
  if (Array.isArray(params.loanIds) && params.loanIds.length > 0) {
    payload.loan_ids = params.loanIds;
  }
  if (params.period) payload.period = params.period;
  if (Array.isArray(params.items) && params.items.length > 0) {
    payload.items = params.items.map((item) => ({
      ...(item.loanId ? { loan_id: item.loanId } : {}),
      ...(item.termNumber !== undefined ? { term_number: item.termNumber } : {}),
      ...(item.period ? { period: item.period } : {}),
      ...(item.ref ? { ref: item.ref } : {}),
    }));
  }
  if (params.recordCashFlow !== undefined) payload.record_cash_flow = params.recordCashFlow;
  if (params.auditMode !== undefined) payload.audit_mode = params.auditMode;

  const res = await apiFetch<Record<string, unknown>>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  await invalidateMasterCache('active_loans');
  return res;
}

export interface FlexibleCreditPayrollDeductionRow {
  creditId?: string;
  memberId?: string;
  nrp?: string;
  creditType?: FlexibleCreditType;
  amount?: number;
  settleFull?: boolean;
  paymentDate?: string;
  ref?: string;
  notes?: string;
}

export interface ImportFlexibleCreditPayrollDeductionsParams {
  rows: FlexibleCreditPayrollDeductionRow[];
  year: number;
  month: number;
  batchRef?: string;
  paymentMethod?: string;
  recordCashFlow?: boolean;
  auditMode?: boolean;
  onProgress?: (progress: SalaryImportProgress) => void;
}

export interface ImportFlexibleCreditPayrollDeductionsResult {
  success: boolean;
  processedCount: number;
  closedCount: number;
  totalAmount: number;
  cashFlowRefs: string[];
  batchRef: string;
}

/**
 * Mengirimkan batch pemotongan gaji piutang bergulir Mesin 3 (`BON_TOKO`, `DANA_TALANGAN`,
 * `BAYAR_SENDIRI`, `SISA_KLIRING`) ke `POST /api/flexible-credits/installments` dan
 * menginvalidasi cache `'flexible_credits'` setelah selesai.
 */
export async function importFlexibleCreditPayrollDeductions(
  params: ImportFlexibleCreditPayrollDeductionsParams
): Promise<ImportFlexibleCreditPayrollDeductionsResult> {
  const {
    rows,
    year,
    month,
    batchRef,
    paymentMethod = 'potong_gaji',
    recordCashFlow = true,
    auditMode = false,
    onProgress,
  } = params;

  const effectivePeriodDate = getEffectivePeriodDateIso(year, month);
  const resolvedBatchRef =
    (batchRef || '').trim() || `PAYROLL-FC-${year}-${String(month).padStart(2, '0')}`;

  const needsMemberLookup = rows.some((r) => !r.creditId && !r.memberId && Boolean(r.nrp));
  const memberIdByNrp = new Map<string, string>();
  if (needsMemberLookup) {
    const membersRes = await apiFetch<{ members?: Array<{ id: string; nrp: string }> }>(
      '/api/members',
      { method: 'GET' }
    );
    for (const m of membersRes?.members || []) {
      const cleanNrp = normalizeNrpValue(m.nrp);
      if (cleanNrp && m.id) {
        memberIdByNrp.set(cleanNrp, m.id);
        memberIdByNrp.set(stripLeadingZeros(cleanNrp), m.id);
      }
    }
  }

  const deduped = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const cleanCreditId = String(r.creditId || '').trim();
    const cleanNrp = normalizeNrpValue(r.nrp);
    const resolvedMemberId =
      String(r.memberId || '').trim() ||
      (cleanNrp ? memberIdByNrp.get(cleanNrp) ?? memberIdByNrp.get(stripLeadingZeros(cleanNrp)) ?? '' : '');
    const cleanCreditType = String(r.creditType || '').trim().toUpperCase();

    if (!cleanCreditId && (!resolvedMemberId || !cleanCreditType)) continue;
    const roundedAmt = r.amount !== undefined ? Math.round(Number(r.amount)) : undefined;
    if (!r.settleFull && (roundedAmt === undefined || !Number.isFinite(roundedAmt) || roundedAmt <= 0)) {
      continue;
    }

    const dedupeKey = cleanCreditId
      ? `fc:${cleanCreditId}`
      : `member:${resolvedMemberId}::${cleanCreditType}`;

    deduped.set(dedupeKey, {
      ...(cleanCreditId ? { credit_id: cleanCreditId } : {}),
      ...(resolvedMemberId ? { member_id: resolvedMemberId } : {}),
      ...(cleanCreditType ? { credit_type: cleanCreditType } : {}),
      ...(roundedAmt !== undefined && roundedAmt > 0 ? { amount: roundedAmt } : {}),
      ...(r.settleFull ? { settle_full: true } : {}),
      ...(r.paymentDate ? { transaction_date: r.paymentDate } : {}),
      ...(r.ref ? { ref: r.ref } : {}),
      ...(r.notes ? { notes: r.notes } : {}),
    });
  }

  const items = Array.from(deduped.values());
  const total = items.length;
  onProgress?.({
    processed: 0,
    total,
    currentLabel: 'Memproses potongan gaji Bon Toko & Dana Talangan...',
    updatedCount: 0,
    skippedCount: Math.max(0, rows.length - total),
  });

  if (total === 0) {
    return {
      success: true,
      processedCount: 0,
      closedCount: 0,
      totalAmount: 0,
      cashFlowRefs: [],
      batchRef: resolvedBatchRef,
    };
  }

  const CHUNK_SIZE = 250;
  let processed = 0;
  let closedCount = 0;
  let totalAmount = 0;
  const cashFlowRefs = new Set<string>();

  for (let i = 0; i < total; i += CHUNK_SIZE) {
    const chunk = items.slice(i, i + CHUNK_SIZE);
    const res = await apiFetch<{
      success?: boolean;
      processedCount?: number;
      closedCount?: number;
      totalAmount?: number;
      cashFlowRefs?: string[];
    }>('/api/flexible-credits/installments', {
      method: 'POST',
      body: JSON.stringify({
        batch_ref: resolvedBatchRef,
        period_year: year,
        period_month: month,
        transaction_date: effectivePeriodDate,
        method: paymentMethod,
        record_cash_flow: auditMode ? false : recordCashFlow,
        ...(auditMode ? { audit_mode: true } : {}),
        items: chunk,
      }),
    });

    processed = Math.min(processed + chunk.length, total);
    closedCount += Number(res?.closedCount ?? 0);
    totalAmount += Number(res?.totalAmount ?? 0);
    for (const ref of res?.cashFlowRefs || []) {
      if (ref) cashFlowRefs.add(ref);
    }

    onProgress?.({
      processed,
      total,
      currentLabel: `Memproses potongan piutang bergulir (${processed}/${total})...`,
      updatedCount: processed,
      skippedCount: Math.max(0, rows.length - total),
    });
  }

  await invalidateMasterCache('flexible_credits');

  return {
    success: true,
    processedCount: total,
    closedCount,
    totalAmount,
    cashFlowRefs: Array.from(cashFlowRefs),
    batchRef: resolvedBatchRef,
  };
}

export interface ProcessSalaryDeductionBatchParams {
  year: number;
  month: number;
  loanRows?: LoanPayrollDeductionRow[];
  flexibleCreditRows?: FlexibleCreditPayrollDeductionRow[];
  batchRef?: string;
  paymentMethod?: string;
  recordCashFlow?: boolean;
  auditMode?: boolean;
  onProgress?: (progress: SalaryImportProgress) => void;
}

export interface ProcessSalaryDeductionBatchResult {
  success: boolean;
  loanResult: ImportLoanPayrollDeductionsResult | null;
  flexibleCreditResult: ImportFlexibleCreditPayrollDeductionsResult | null;
}

/**
 * Menjalankan eksekusi batch potong gaji gabungan (pinjaman Mesin 1 + piutang bergulir Mesin 3)
 * sekaligus menginvalidasi cache lokal `'active_loans'` dan `'flexible_credits'`.
 */
export async function processSalaryDeductionBatch(
  params: ProcessSalaryDeductionBatchParams
): Promise<ProcessSalaryDeductionBatchResult> {
  const {
    year,
    month,
    loanRows = [],
    flexibleCreditRows = [],
    batchRef,
    paymentMethod = 'potong_gaji',
    recordCashFlow = true,
    auditMode = false,
    onProgress,
  } = params;

  const loanResult =
    loanRows.length > 0
      ? await importLoanPayrollDeductions({
          rows: loanRows,
          year,
          month,
          batchRef,
          paymentMethod,
          recordCashFlow,
          auditMode,
          onProgress,
        })
      : null;

  const flexibleCreditResult =
    flexibleCreditRows.length > 0
      ? await importFlexibleCreditPayrollDeductions({
          rows: flexibleCreditRows,
          year,
          month,
          batchRef,
          paymentMethod,
          recordCashFlow,
          auditMode,
          onProgress,
        })
      : null;

  return {
    success: true,
    loanResult,
    flexibleCreditResult,
  };
}

export interface ImportInitialLoansEngine1Params {
  rows: Array<
    InitialLoanRow & {
      loan_type_code?: string;
      first_due_period?: string;
      member_id?: string;
    }
  >;
  effectiveDate?: string;
  mode?: 'replace' | 'full' | 'append' | 'strict' | 'audit' | 'saldo_awal_tanpa_kas';
  recordCashFlow?: boolean;
  batchRef?: string;
  skipNameCheck?: boolean;
  onProgress?: (current: number, total: number) => void;
}

/**
 * Mengimpor saldo awal pinjaman Engine 1 (mendukung paralel beda `loan_type_code`)
 * ke `POST /api/loans/import` dan menginvalidasi cache `'active_loans'`.
 */
export async function importInitialLoansEngine1(
  params: ImportInitialLoansEngine1Params
): Promise<InitialLoansSyncResult> {
  const {
    rows,
    effectiveDate,
    mode,
    recordCashFlow = true,
    batchRef,
    skipNameCheck,
    onProgress,
  } = params;

  const trimmedEffective =
    typeof effectiveDate === 'string' && effectiveDate.trim()
      ? effectiveDate.trim()
      : new Date().toISOString().slice(0, 10);

  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      insertedCount: 0,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: trimmedEffective,
    };
  }

  const deduped = new Map<string, (typeof rows)[number]>();
  const keyless: Array<(typeof rows)[number]> = [];
  for (const row of rows) {
    const nrpKey = normalizeNrpValue(row.nrp);
    const typeKey = String(
      row.loan_type_code || row.jenis_pinjaman || row.loan_type_id || ''
    )
      .trim()
      .toUpperCase();
    if (nrpKey && typeKey) {
      deduped.set(`${nrpKey}::${typeKey}`, row);
    } else {
      keyless.push(row);
    }
  }
  const uniqueRows = [...deduped.values(), ...keyless];

  const CHUNK_SIZE = 50;
  let insertedCount = 0;
  let skippedCount = 0;
  const skippedNrps: string[] = [];
  let resolvedEffectiveDate = trimmedEffective;
  let processed = 0;

  onProgress?.(0, uniqueRows.length);

  for (let i = 0; i < uniqueRows.length; i += CHUNK_SIZE) {
    const chunk = uniqueRows.slice(i, i + CHUNK_SIZE);
    const res = await apiFetch<{
      insertedCount?: number;
      skippedCount?: number;
      skippedNrps?: string[];
      effectiveDate?: string;
    }>('/api/loans/import', {
      method: 'POST',
      body: JSON.stringify({
        rows: chunk,
        effective_date: trimmedEffective,
        record_cash_flow: recordCashFlow,
        ...(mode ? { mode } : {}),
        ...(batchRef ? { batch_ref: batchRef } : {}),
        ...(skipNameCheck !== undefined ? { skip_name_check: skipNameCheck } : {}),
      }),
    });

    insertedCount += Number(res?.insertedCount ?? 0);
    skippedCount += Number(res?.skippedCount ?? 0);
    if (Array.isArray(res?.skippedNrps)) {
      skippedNrps.push(...res.skippedNrps);
    }
    if (res?.effectiveDate) {
      resolvedEffectiveDate = res.effectiveDate;
    }

    processed = Math.min(processed + chunk.length, uniqueRows.length);
    onProgress?.(processed, uniqueRows.length);
  }

  await invalidateMasterCache('active_loans');

  return {
    insertedCount,
    skippedCount,
    skippedNrps,
    effectiveDate: resolvedEffectiveDate,
  };
}
