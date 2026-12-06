/**
 * savingsMatrixExporter.ts
 * Utility ekspor matriks buku besar simpanan (Wajib, Belanja, Lebaran) ke format Excel (.xlsx)
 * Dilengkapi dengan struktur horizontal kronologis, formula Excel dinamis (=SUM, =SELISIH, =IF),
 * conditional formatting warna status validasi, dan auto-download via browser.
 */

import ExcelJS from 'exceljs';
import type ExcelJSType from 'exceljs';
import { apiFetch } from '../lib/apiClient';
import {
  getRateTiers,
  getApplicableRate,
  SavingsRateTier
} from '../services/savingsRateService';
import {
  isMonthBeforeJoin,
  resolveDepositTypeCode,
  MONTH_NAMES
} from '../services/savingsMatrixService';

export const CUTOFF_YEAR = 2026;
export const CUTOFF_MONTH = 3; // Maret 2026
export const CUTOFF_PERIOD_INDEX = CUTOFF_YEAR * 12 + CUTOFF_MONTH;

export type DepositTypeKey = 'WAJIB' | 'BELANJA' | 'LEBARAN';

export interface ExportSavingsMatrixOptions {
  depositTypeCode: DepositTypeKey;
  startYear?: number;
  startMonth?: number;
  endYear?: number;
  endMonth?: number;
  autoSave?: boolean;
  // Overrides untuk kemudahan pengujian unit & isolasi data
  members?: any[];
  rateTiers?: SavingsRateTier[];
  memberDeposits?: any[];
}

export interface MonthColumnDef {
  year: number;
  month: number;
  label: string; // e.g. 'Mei-21', 'Jun-21'
  key: string;   // e.g. '2021-05'
  colIndex: number; // 1-based index di worksheet
  colLetter: string; // e.g. 'E', 'F', dst.
}

/**
 * Konversi indeks kolom 1-based menjadi huruf kolom Excel (misal 1 -> 'A', 27 -> 'AA')
 */
export function getColumnLetter(colIndex: number): string {
  let temp: number;
  let letter = '';
  let curr = colIndex;
  while (curr > 0) {
    temp = (curr - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    curr = Math.floor((curr - temp - 1) / 26);
  }
  return letter;
}

/**
 * Format tanggal bergabung menjadi format YYYY-MM-DD
 */
export function formatJoinDate(dateStr?: string | null): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  } catch {
    return dateStr;
  }
}

/**
 * Menghasilkan daftar kolom bulan horizontal dari rentang bulan awal hingga bulan akhir
 */
export function generateHorizontalMonths(
  startYear: number,
  startMonth: number,
  endYear: number,
  endMonth: number,
  baseColIndex: number = 5 // Kolom E
): MonthColumnDef[] {
  const result: MonthColumnDef[] = [];
  let currCol = baseColIndex;

  for (let y = startYear; y <= endYear; y++) {
    const mStart = (y === startYear) ? startMonth : 1;
    const mEnd = (y === endYear) ? endMonth : 12;

    for (let m = mStart; m <= mEnd; m++) {
      result.push({
        year: y,
        month: m,
        label: `${MONTH_NAMES[m - 1]}-${String(y).slice(-2)}`,
        key: `${y}-${String(m).padStart(2, '0')}`,
        colIndex: currCol,
        colLetter: getColumnLetter(currCol)
      });
      currCol++;
    }
  }

  return result;
}

/**
 * Menghitung saldo acuan deterministik berdasarkan jumlah bulan berhak anggota:
 * Jumlah Bulan Berhak = (TahunCutoff * 12 + BulanCutoff) - (TahunMasuk * 12 + BulanMasuk) + 1
 * Nilai Saldo Acuan Database otomatis persis sama dengan: Jumlah Bulan Berhak * Nominal Tarif Periode
 */
export function calculateDeterministicBaseline(
  joinDate: string | Date | null | undefined,
  cutoffYear: number,
  cutoffMonth: number,
  depositTypeCode: string,
  rateTiers: SavingsRateTier[]
): number {
  if (!joinDate) return 0;
  const d = typeof joinDate === 'string' ? new Date(joinDate) : joinDate;
  if (isNaN(d.getTime())) return 0;

  const joinYear = d.getFullYear();
  const joinMonth = d.getMonth() + 1;

  const cutoffIndex = cutoffYear * 12 + cutoffMonth;
  const joinIndex = joinYear * 12 + joinMonth;

  if (joinIndex > cutoffIndex) return 0;

  let total = 0;
  for (let y = joinYear; y <= cutoffYear; y++) {
    const mStart = (y === joinYear) ? joinMonth : 1;
    const mEnd = (y === cutoffYear) ? cutoffMonth : 12;
    for (let m = mStart; m <= mEnd; m++) {
      total += getApplicableRate(depositTypeCode, y, m, rateTiers);
    }
  }
  return total;
}

/**
 * Menghasilkan Workbook ExcelJS untuk matriks simpanan dengan formula validasi selisih
 */
export async function generateSavingsMatrixWorkbook(
  options: ExportSavingsMatrixOptions
): Promise<ExcelJSType.Workbook> {
  const depositTypeCode = options.depositTypeCode;

  // 1. Ambil data anggota aktif (atau gunakan opsi override)
  let members: any[] = options.members || [];
  if (!options.members) {
    try {
      const resp = await apiFetch<{ members?: any[] }>('/api/members', { method: 'GET' });
      const allMembers = Array.isArray(resp?.members) ? resp.members : [];
      const filtered = allMembers.filter((m: any) => {
        return (
          m.status?.toLowerCase() === 'aktif' ||
          m.membership_status?.toUpperCase() === 'ACTIVE' ||
          !m.status
        );
      });
      members = filtered.length > 0 ? filtered : allMembers;
    } catch (err) {
      console.warn('Gagal memuat anggota untuk ekspor matriks:', err);
      throw err;
    }
  }

  // 2. Ambil master deposit_types
  const findMatchingDepositTypeId = (dtList: any[]): string | undefined => {
    const match = dtList.find((dt: any) => {
      const c = (dt.code || '').toUpperCase();
      const n = (dt.name || '').toLowerCase();
      if (depositTypeCode === 'WAJIB') return c === 'WAJIB' || c === 'SW' || n.includes('wajib');
      if (depositTypeCode === 'BELANJA') return c === 'BELANJA' || c === 'SB' || n.includes('belanja');
      if (depositTypeCode === 'LEBARAN') return c === 'LEBARAN' || c === 'SL' || n.includes('lebaran') || n.includes('hari raya');
      return c === depositTypeCode;
    });
    return match?.id;
  };

  let targetDepTypeId: string | undefined;
  try {
    const typesResp = await apiFetch<{ types?: any[] }>('/api/deposits/types', { method: 'GET' });
    const dtList = Array.isArray(typesResp?.types) ? typesResp.types : [];
    targetDepTypeId = findMatchingDepositTypeId(dtList);
  } catch (err) {
    console.warn('Gagal memuat deposit_types:', err);
  }

  // 3. Ambil savings_rate_tiers
  let rateTiers: SavingsRateTier[] = options.rateTiers || [];
  if (!options.rateTiers || options.rateTiers.length === 0) {
    try {
      rateTiers = await getRateTiers(depositTypeCode, false);
    } catch (err) {
      console.warn('Gagal getRateTiers:', err);
    }

    if (!rateTiers || rateTiers.length === 0) {
      try {
        const ratesResp = await apiFetch<{ tiers?: SavingsRateTier[] }>(
          `/api/deposits/rates?scope=tiers&deposit_type_code=${encodeURIComponent(depositTypeCode)}`,
          { method: 'GET' }
        );
        if (Array.isArray(ratesResp?.tiers) && ratesResp.tiers.length > 0) {
          rateTiers = ratesResp.tiers;
        }
      } catch (err) {
        console.warn('Gagal query savings_rate_tiers:', err);
      }
    }

    if (!rateTiers) {
      rateTiers = [];
    }
  }

  // 4. Ambil member_deposits & deposit_transactions dari D1 (/api/deposits?view=all)
  let memberDeposits: any[] = options.memberDeposits || [];
  if (!options.memberDeposits) {
    try {
      const depResp = await apiFetch<{
        accounts?: any[];
        transactions?: any[];
        types?: any[];
      }>('/api/deposits?view=all', { method: 'GET' });
      const accounts = Array.isArray(depResp?.accounts) ? depResp.accounts : [];
      const transactions = Array.isArray(depResp?.transactions) ? depResp.transactions : [];

      if (!targetDepTypeId && Array.isArray(depResp?.types)) {
        targetDepTypeId = findMatchingDepositTypeId(depResp.types);
      }

      const txByAccountId = new Map<string, any[]>();
      for (const tx of transactions) {
        if (!tx?.member_deposit_id) continue;
        const list = txByAccountId.get(tx.member_deposit_id) || [];
        list.push(tx);
        txByAccountId.set(tx.member_deposit_id, list);
      }

      memberDeposits = accounts.map((acc: any) => ({
        ...acc,
        deposit_transactions: Array.isArray(acc.deposit_transactions)
          ? acc.deposit_transactions
          : txByAccountId.get(acc.id) || []
      }));
    } catch (err) {
      console.warn('Gagal memuat member_deposits:', err);
      memberDeposits = [];
    }
  }

  // 5. Tentukan rentang horizontal bulan (selalu dimulai tepat dari Mar-26 sesuai cut-off resmi)
  let sYear = options.startYear ?? CUTOFF_YEAR;
  let sMonth = options.startMonth ?? CUTOFF_MONTH;
  if (sYear * 12 + sMonth < CUTOFF_PERIOD_INDEX) {
    sYear = CUTOFF_YEAR;
    sMonth = CUTOFF_MONTH;
  }

  // Tentukan batas akhir periode ekspor secara deterministik (default: bulan berjalan saat file diekspor)
  const endPeriodDate = new Date();
  const currentYear = endPeriodDate.getFullYear();
  const currentMonth = endPeriodDate.getMonth() + 1;

  let eYear = options.endYear ?? currentYear;
  let eMonth = options.endMonth ?? (options.endYear !== undefined && options.endYear !== currentYear ? 12 : currentMonth);

  // Pastikan rentang akhir tidak lebih awal dari rentang awal
  if (eYear * 12 + eMonth < sYear * 12 + sMonth) {
    eYear = sYear;
    eMonth = sMonth;
  }

  const monthColumns = generateHorizontalMonths(sYear, sMonth, eYear, eMonth, 5);
  const totalMonths = monthColumns.length;
  const lastMonthColLetter = totalMonths > 0 ? monthColumns[totalMonths - 1].colLetter : 'E';

  // Kolom formula agregasi
  const totalColIndex = 5 + totalMonths;
  const dbColIndex = totalColIndex + 1;
  const selisihColIndex = dbColIndex + 1;
  const statusColIndex = selisihColIndex + 1;

  const totalColLetter = getColumnLetter(totalColIndex);
  const dbColLetter = getColumnLetter(dbColIndex);
  const selisihColLetter = getColumnLetter(selisihColIndex);
  const statusColLetter = getColumnLetter(statusColIndex);

  // Buat Workbook ExcelJS
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const ws = wb.addWorksheet(`Matriks ${depositTypeCode}`, {
    views: [
      {
        state: 'frozen',
        xSplit: 4, // Bekukan kolom A s/d D
        ySplit: 1, // Bekukan baris 1 (Header)
        showGridLines: true
      }
    ]
  });

  // 6. Header Tabel
  const headers = [
    'NRP',
    'Nama Anggota',
    'Tgl Masuk',
    'Saldo Awal (Per Mar-26)',
    ...monthColumns.map(m => m.label),
    'Total Saldo Akhir',
    'Saldo Acuan Database',
    'Selisih',
    'Status Validasi'
  ];

  const headerRow = ws.addRow(headers);
  headerRow.height = 26;
  headerRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

  headerRow.eachCell((cell, colNum) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F766E' } // Teal 700
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F766E' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
    };

    // Styling khusus header formula
    if (colNum === totalColIndex) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
    } else if (colNum === selisihColIndex) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14B8A6' } };
    } else if (colNum === statusColIndex) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    }
  });

  // 7. Pengisian Baris Data Anggota
  members.forEach((member, idx) => {
    const rowNum = idx + 2; // Baris 2 dst
    const joinDate = member.tgl_awal_anggota || member.created_at;
    const formattedJoin = formatJoinDate(joinDate);

    // Cari member_deposit rekening simpanan ini untuk anggota yang bersangkutan
    const md = memberDeposits.find((d: any) => {
      const depMemberId = d.member_id || d.memberId;
      if (depMemberId && depMemberId !== member.id) return false;
      if (targetDepTypeId && d.deposit_type_id === targetDepTypeId) return true;
      const resCode = resolveDepositTypeCode(d.deposit_types);
      return resCode === depositTypeCode;
    });

    const txs: any[] = Array.isArray(md?.deposit_transactions) ? md.deposit_transactions : [];

    // Hitung total saldo riil jenis simpanan di database
    let totalSaldoRiilDatabase = 0;
    for (const t of txs) {
      const amt = Number(t.amount || 0);
      if (t.transaction_type === 'withdrawal') totalSaldoRiilDatabase -= amt;
      else totalSaldoRiilDatabase += amt;
    }
    totalSaldoRiilDatabase = Math.max(0, totalSaldoRiilDatabase);

    // Kumpulkan mutasi bulanan hanya untuk periode Mar-26 ke atas (>= CUTOFF_PERIOD_INDEX)
    const monthlyTxMap = new Map<string, number>();
    let sumMutasiSetelahMaret = 0;
    for (const t of txs) {
      if (t.transaction_type === 'deposit' && t.for_year && t.for_month) {
        const periodIndex = Number(t.for_year) * 12 + Number(t.for_month);
        if (periodIndex >= CUTOFF_PERIOD_INDEX) {
          const amt = Number(t.amount || 0);
          const k = `${t.for_year}-${String(t.for_month).padStart(2, '0')}`;
          monthlyTxMap.set(k, (monthlyTxMap.get(k) || 0) + amt);
          sumMutasiSetelahMaret += amt;
        }
      }
    }

    // Saldo Awal (Per Mar-26) = total riil dikurangi mutasi Mar-26+ (jika ada); tanpa penguraian mundur
    const saldoAwalPerMaret = monthlyTxMap.size > 0
      ? Math.max(0, totalSaldoRiilDatabase - sumMutasiSetelahMaret)
      : totalSaldoRiilDatabase;

    // Susun nilai baris bulanan mulai Mar-26 (kosong/null jika belum ada transaksi)
    let calculatedMonthlySum = 0;
    const monthValues: Array<number | null> = monthColumns.map(m => {
      if (isMonthBeforeJoin(m.year, m.month, joinDate)) {
        return null;
      }

      if (monthlyTxMap.has(m.key)) {
        const val = monthlyTxMap.get(m.key)!;
        calculatedMonthlySum += val;
        return val;
      }

      return null;
    });

    const calculatedTotalSaldoAkhir = saldoAwalPerMaret + calculatedMonthlySum;
    const calculatedSelisih = calculatedTotalSaldoAkhir - totalSaldoRiilDatabase;
    const calculatedStatus = calculatedSelisih === 0
      ? 'SEIMBANG'
      : (calculatedSelisih < 0 ? 'KURANG' : 'LEBIH');

    // Buat baris baru
    const rowValues = [
      member.nrp || '-',
      member.nama || '-',
      formattedJoin,
      saldoAwalPerMaret,
      ...monthValues,
      // Total Saldo Akhir (Formula)
      {
        formula: totalMonths > 0 ? `D${rowNum}+SUM(E${rowNum}:${lastMonthColLetter}${rowNum})` : `D${rowNum}`,
        result: calculatedTotalSaldoAkhir
      },
      // Saldo Acuan Database
      totalSaldoRiilDatabase,
      // Selisih (Formula)
      {
        formula: `${totalColLetter}${rowNum}-${dbColLetter}${rowNum}`,
        result: calculatedSelisih
      },
      // Status Validasi (Formula)
      {
        formula: `IF(${selisihColLetter}${rowNum}=0,"SEIMBANG",IF(${selisihColLetter}${rowNum}<0,"KURANG","LEBIH"))`,
        result: calculatedStatus
      }
    ];

    const row = ws.addRow(rowValues);
    row.height = 20;
    row.font = { name: 'Calibri', size: 9 };

    // Format & Alignment
    row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };

    // Saldo Acuan Database
    row.getCell(4).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(4).numFmt = '#,##0';

    // Kolom Bulan
    for (let c = 5; c <= 4 + totalMonths; c++) {
      const cell = row.getCell(c);
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      if (cell.value !== null && cell.value !== undefined) {
        cell.numFmt = '#,##0';
      }
    }

    // Kolom Total Saldo Akhir
    const totalCell = row.getCell(totalColIndex);
    totalCell.alignment = { horizontal: 'right', vertical: 'middle' };
    totalCell.numFmt = '#,##0';
    totalCell.font = { name: 'Calibri', size: 9, bold: true };

    // Kolom Saldo Acuan Database
    const dbCell = row.getCell(dbColIndex);
    dbCell.alignment = { horizontal: 'right', vertical: 'middle' };
    dbCell.numFmt = '#,##0';

    // Kolom Selisih
    const selisihCell = row.getCell(selisihColIndex);
    selisihCell.alignment = { horizontal: 'right', vertical: 'middle' };
    selisihCell.numFmt = '#,##0';
    selisihCell.font = { name: 'Calibri', size: 9, bold: true };

    // Kolom Status Validasi
    const statusCell = row.getCell(statusColIndex);
    statusCell.alignment = { horizontal: 'center', vertical: 'middle' };
    statusCell.font = { name: 'Calibri', size: 9, bold: true };

    // Initial visual styling untuk status validasi
    if (calculatedStatus === 'SEIMBANG') {
      statusCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFD1FAE5' } // Emerald 100
      };
      statusCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF065F46' } };
    } else {
      statusCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFEE2E2' } // Rose 100
      };
      statusCell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF991B1B' } };
    }

    // Border sel
    row.eachCell(cell => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      };
    });
  });

  // 8. Terapkan Conditional Formatting pada Kolom Status Validasi
  const lastRow = members.length > 0 ? members.length + 1 : 2;
  ws.addConditionalFormatting({
    ref: `${statusColLetter}2:${statusColLetter}${lastRow}`,
    rules: [
      {
        priority: 1,
        type: 'cellIs',
        operator: 'equal',
        formulae: ['"SEIMBANG"'],
        style: {
          fill: {
            type: 'pattern',
            pattern: 'solid',
            bgColor: { argb: 'FFD1FAE5' },
            fgColor: { argb: 'FFD1FAE5' }
          },
          font: {
            color: { argb: 'FF065F46' },
            bold: true
          }
        }
      },
      {
        priority: 2,
        type: 'cellIs',
        operator: 'equal',
        formulae: ['"KURANG"'],
        style: {
          fill: {
            type: 'pattern',
            pattern: 'solid',
            bgColor: { argb: 'FFFEE2E2' },
            fgColor: { argb: 'FFFEE2E2' }
          },
          font: {
            color: { argb: 'FF991B1B' },
            bold: true
          }
        }
      },
      {
        priority: 3,
        type: 'cellIs',
        operator: 'equal',
        formulae: ['"LEBIH"'],
        style: {
          fill: {
            type: 'pattern',
            pattern: 'solid',
            bgColor: { argb: 'FFFEE2E2' },
            fgColor: { argb: 'FFFEE2E2' }
          },
          font: {
            color: { argb: 'FF991B1B' },
            bold: true
          }
        }
      }
    ]
  });

  // 9. Penyesuaian Lebar Kolom
  const colWidths: { width: number }[] = [
    { width: 14 }, // A: NRP
    { width: 28 }, // B: Nama Anggota
    { width: 14 }, // C: Tgl Masuk
    { width: 24 }, // D: Saldo Awal (Per Mar-26)
    ...monthColumns.map(() => ({ width: 12 })), // E..[N]: Bulan
    { width: 20 }, // Total Saldo Akhir
    { width: 22 }, // Saldo Acuan Database
    { width: 16 }, // Selisih
    { width: 18 }  // Status Validasi
  ];
  ws.columns = colWidths;

  return wb;
}

/**
 * Memicu ekspor matriks simpanan dan unduhan berkas ke format Excel (.xlsx)
 */
export async function exportSavingsMatrixExcel(
  depositTypeCode: DepositTypeKey,
  options?: Partial<ExportSavingsMatrixOptions>
): Promise<ExcelJSType.Workbook> {
  const mergedOptions: ExportSavingsMatrixOptions = {
    depositTypeCode,
    autoSave: true,
    ...options
  };

  const workbook = await generateSavingsMatrixWorkbook(mergedOptions);

  if (mergedOptions.autoSave !== false && typeof document !== 'undefined') {
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `periksa_simpanan_${depositTypeCode.toLowerCase()}.xlsx`;
    document.body?.appendChild?.(a);
    a.click();
    document.body?.removeChild?.(a);
    URL.revokeObjectURL(url);
  }

  return workbook;
}
