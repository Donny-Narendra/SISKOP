import type ExcelJSType from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../services/settingsService';
import type { MemberShuPreviewRow } from '../services/yearEndClosingService';
import {
  getSatkerFileSlug,
  normalizeSatker,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from './satkerHelper';

export const SHU_SHEET_RECIPIENTS = 'Daftar Penerima SHU';
export const SHU_SHEET_SATKER_RECAP = 'Rekap per Satker';

export interface ExportMemberShuParams {
  rows: MemberShuPreviewRow[];
  fiscalYear: number;
  satkerFilter?: string;
  basisLabel: string;
  depositorPct?: number;
  borrowerPct?: number;
  includeBonOffset?: boolean;
  includeExMemberColumns?: boolean;
  profile?: Partial<KoperasiProfile>;
  autoSave?: boolean;
}

interface SatkerRecapItem {
  satker: string;
  memberCount: number;
  totalSavings: number;
  totalTransactions: number;
  totalJasaModal: number;
  totalJasaUsaha: number;
  totalShu: number;
  totalBonDeduction: number;
  totalSisaKliringDeduction: number;
  totalNetShuPayable: number;
  totalAccruedPayable: number;
}

const HEADER_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0F172A' },
};

const TOTAL_ROW_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF1F5F9' },
};

const ZEBRA_ROW_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const DATA_BORDER: Partial<ExcelJSType.Borders> = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
};

const HEADER_BORDER: Partial<ExcelJSType.Borders> = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const TOTAL_BORDER: Partial<ExcelJSType.Borders> = {
  top: { style: 'thin', color: { argb: 'FF94A3B8' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'medium', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
};

function toMoney(value: number | undefined | null): number {
  const rounded = Math.round(Number(value) || 0);
  return rounded === 0 ? 0 : rounded;
}

function formatRp(value: number | undefined | null): string {
  return 'Rp ' + toMoney(value).toLocaleString('id-ID');
}

const SHORT_MONTH_NAMES_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des',
] as const;

function isExMemberRow(row: MemberShuPreviewRow): boolean {
  return Boolean(
    row.isExMember ||
      row.settlementId ||
      row.memberStatus === 'RESIGNED' ||
      row.memberStatus === 'RESIGNED_DEBT'
  );
}

function hasExMemberDetailsInRows(
  rows: MemberShuPreviewRow[],
  explicitFlag?: boolean
): boolean {
  if (explicitFlag) return true;
  return rows.some(
    (r) =>
      isExMemberRow(r) ||
      toMoney(r.sisaKliringDeduction) > 0 ||
      toMoney(r.activeSisaKliring) > 0 ||
      Boolean(r.exMemberPayoutMode) ||
      String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE'
  );
}

function getMembershipStatusText(row: MemberShuPreviewRow): string {
  if (!isExMemberRow(row)) return 'Aktif';
  if (
    row.memberStatus === 'RESIGNED_DEBT' ||
    toMoney(row.activeSisaKliring) > 0 ||
    toMoney(row.sisaKliringDeduction) > 0
  ) {
    return 'Keluar — Sisa Kliring';
  }
  const settlementDate = row.settlementDate;
  if (!settlementDate) return 'Keluar — Hak SHU Disisihkan';
  const match = String(settlementDate).trim().match(/^\d{4}-(\d{2})-\d{2}/);
  let monthIdx = -1;
  if (match) {
    monthIdx = Number(match[1]) - 1;
  } else {
    const parsed = new Date(settlementDate);
    if (!Number.isNaN(parsed.getTime())) {
      monthIdx = parsed.getMonth();
    }
  }
  const shortMonth =
    monthIdx >= 0 && monthIdx < SHORT_MONTH_NAMES_ID.length
      ? SHORT_MONTH_NAMES_ID[monthIdx]
      : '';
  return shortMonth
    ? `Keluar ${shortMonth} — Hak SHU Disisihkan`
    : 'Keluar — Hak SHU Disisihkan';
}

function getDeliveryStatusText(row: MemberShuPreviewRow, sisaKliringDeduction: number, netShu: number): string {
  if (
    String(row.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE' ||
    row.exMemberPayoutMode === 'ACCRUED_PAYABLE'
  ) {
    return 'Titipan SHU Belum Diambil';
  }
  if (
    row.exMemberPayoutMode === 'OFFSET_TO_DEBT' ||
    (sisaKliringDeduction > 0 && netShu === 0)
  ) {
    return 'Kompensasi Utang';
  }
  return 'Lunas';
}

function computeRowBreakdown(row: MemberShuPreviewRow) {
  const savings = toMoney(row.totalSavingsContribution);
  const transactions = toMoney(row.totalTransactionContribution);
  const jasaModal = toMoney(row.jasaModalAmount);
  const jasaUsaha = toMoney(row.jasaUsahaAmount);
  const totalShu = toMoney(row.totalShuReceived);
  const bonDeduction = Math.min(totalShu, Math.max(0, toMoney(row.bonDeduction)));
  const sisaKliringDeduction = Math.min(
    Math.max(0, totalShu - bonDeduction),
    Math.max(0, toMoney(row.sisaKliringDeduction))
  );
  const netShuPayable =
    row.netShuPayable !== undefined
      ? toMoney(row.netShuPayable)
      : Math.max(0, totalShu - bonDeduction - sisaKliringDeduction);
  const membershipStatus = getMembershipStatusText(row);
  const deliveryStatus = getDeliveryStatusText(row, sisaKliringDeduction, netShuPayable);
  const isAccruedPayable = deliveryStatus === 'Titipan SHU Belum Diambil';

  return {
    savings,
    transactions,
    jasaModal,
    jasaUsaha,
    totalShu,
    bonDeduction,
    sisaKliringDeduction,
    netShuPayable,
    membershipStatus,
    deliveryStatus,
    isAccruedPayable,
  };
}

function getSatkerDisplayLabel(satkerFilter?: string): string {
  if (!satkerFilter || satkerFilter === SATKER_ALL) {
    return 'Semua Satker';
  }
  if (satkerFilter === SATKER_UNASSIGNED) {
    return 'Belum Diisi Satker';
  }
  return normalizeSatker(satkerFilter) || 'Semua Satker';
}

function buildSatkerRecap(rows: MemberShuPreviewRow[]): SatkerRecapItem[] {
  const map = new Map<string, SatkerRecapItem>();
  for (const row of rows) {
    const satker = normalizeSatker(row.satker) || 'BELUM DIISI SATKER';
    const existing = map.get(satker) ?? {
      satker,
      memberCount: 0,
      totalSavings: 0,
      totalTransactions: 0,
      totalJasaModal: 0,
      totalJasaUsaha: 0,
      totalShu: 0,
      totalBonDeduction: 0,
      totalSisaKliringDeduction: 0,
      totalNetShuPayable: 0,
      totalAccruedPayable: 0,
    };
    const b = computeRowBreakdown(row);
    existing.memberCount += 1;
    existing.totalSavings += b.savings;
    existing.totalTransactions += b.transactions;
    existing.totalJasaModal += b.jasaModal;
    existing.totalJasaUsaha += b.jasaUsaha;
    existing.totalShu += b.totalShu;
    existing.totalBonDeduction += b.bonDeduction;
    existing.totalSisaKliringDeduction += b.sisaKliringDeduction;
    existing.totalNetShuPayable += b.netShuPayable;
    if (b.isAccruedPayable) {
      existing.totalAccruedPayable += b.netShuPayable;
    }
    map.set(satker, existing);
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.totalShu !== a.totalShu) return b.totalShu - a.totalShu;
    return a.satker.localeCompare(b.satker, 'id-ID');
  });
}

function styleTableHeaderRow(row: ExcelJSType.Row, colCount: number): void {
  row.height = 26;
  row.font = {
    name: 'Calibri',
    size: 10,
    bold: true,
    color: { argb: 'FFFFFFFF' },
  };
  for (let col = 1; col <= colCount; col += 1) {
    const cell = row.getCell(col);
    cell.fill = HEADER_FILL;
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = HEADER_BORDER;
  }
}

function applyRowBorders(
  row: ExcelJSType.Row,
  colCount: number,
  border: Partial<ExcelJSType.Borders> = DATA_BORDER
): void {
  for (let col = 1; col <= colCount; col += 1) {
    row.getCell(col).border = border;
  }
}

function addSheetHeaderBanner(
  ws: ExcelJSType.Worksheet,
  colCount: number,
  namaKoperasi: string,
  alamat: string,
  telepon: string,
  title: string,
  subtitle: string
): void {
  const kopRow = ws.addRow([namaKoperasi.toUpperCase()]);
  ws.mergeCells(kopRow.number, 1, kopRow.number, colCount);
  kopRow.height = 22;
  kopRow.font = {
    name: 'Calibri',
    size: 13,
    bold: true,
    color: { argb: 'FF0F172A' },
  };
  kopRow.alignment = { horizontal: 'center', vertical: 'middle' };

  const addrRow = ws.addRow([
    `${alamat}${telepon ? ` | Telp: ${telepon}` : ''}`,
  ]);
  ws.mergeCells(addrRow.number, 1, addrRow.number, colCount);
  addrRow.height = 17;
  addrRow.font = {
    name: 'Calibri',
    size: 9.5,
    color: { argb: 'FF475569' },
  };
  addrRow.alignment = { horizontal: 'center', vertical: 'middle' };

  const titleRow = ws.addRow([title]);
  ws.mergeCells(titleRow.number, 1, titleRow.number, colCount);
  titleRow.height = 22;
  titleRow.font = {
    name: 'Calibri',
    size: 11.5,
    bold: true,
    color: { argb: 'FF0F172A' },
  };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };
  for (let col = 1; col <= colCount; col += 1) {
    titleRow.getCell(col).fill = TOTAL_ROW_FILL;
    titleRow.getCell(col).border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    };
  }

  const subRow = ws.addRow([subtitle]);
  ws.mergeCells(subRow.number, 1, subRow.number, colCount);
  subRow.height = 18;
  subRow.font = {
    name: 'Calibri',
    size: 9.5,
    italic: true,
    color: { argb: 'FF334155' },
  };
  subRow.alignment = { horizontal: 'center', vertical: 'middle' };

  ws.addRow([]);
}

async function triggerWorkbookDownload(
  wb: ExcelJSType.Workbook,
  filename: string
): Promise<void> {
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

/**
 * Mengekspor daftar pembagian & tanda terima SHU anggota ke Excel (.xlsx)
 * berisi 2 sheet: "Daftar Penerima SHU" (11 kolom termasuk kolom Tanda Tangan)
 * dan "Rekap per Satker" dengan rumus =SUM(...).
 */
export async function exportMemberShuExcel(
  params: ExportMemberShuParams
): Promise<ExcelJSType.Workbook> {
  const {
    rows,
    fiscalYear,
    satkerFilter = SATKER_ALL,
    basisLabel,
    depositorPct,
    borrowerPct,
    includeBonOffset,
    includeExMemberColumns,
    profile,
    autoSave = true,
  } = params;

  const hasBonOffset =
    Boolean(includeBonOffset) || rows.some((r) => toMoney(r.bonDeduction) > 0);
  const hasExMemberDetails = hasExMemberDetailsInRows(rows, includeExMemberColumns);
  const sheet1ColCount = hasExMemberDetails
    ? hasBonOffset
      ? 16
      : 15
    : hasBonOffset
      ? 13
      : 11;
  const sheet2ColCount = hasExMemberDetails
    ? hasBonOffset
      ? 12
      : 11
    : hasBonOffset
      ? 10
      : 8;

  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const namaKoperasi =
    profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  const alamat = profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;
  const satkerLabel = getSatkerDisplayLabel(satkerFilter);

  // ── SHEET 1: DAFTAR PENERIMA SHU ────────────────────────────────────────────
  const ws1 = wb.addWorksheet(SHU_SHEET_RECIPIENTS, {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  ws1.columns = hasExMemberDetails
    ? hasBonOffset
      ? [
          { width: 6 },  // A: No
          { width: 12 }, // B: No. Ref
          { width: 16 }, // C: NRP
          { width: 26 }, // D: Nama Anggota
          { width: 16 }, // E: Satker
          { width: 30 }, // F: Status Keanggotaan
          { width: 20 }, // G: Kontribusi Simpanan
          { width: 20 }, // H: Kontribusi Transaksi
          { width: 20 }, // I: Jasa Simpanan
          { width: 22 }, // J: Jasa Usaha / Peminjam
          { width: 20 }, // K: SHU Kotor
          { width: 20 }, // L: Potong Bon Toko
          { width: 22 }, // M: Potong Sisa Kliring
          { width: 22 }, // N: SHU Bersih Diterima
          { width: 26 }, // O: Status Penyerahan
          { width: 28 }, // P: Tanda Tangan Penerima
        ]
      : [
          { width: 6 },  // A: No
          { width: 12 }, // B: No. Ref
          { width: 16 }, // C: NRP
          { width: 26 }, // D: Nama Anggota
          { width: 16 }, // E: Satker
          { width: 30 }, // F: Status Keanggotaan
          { width: 20 }, // G: Kontribusi Simpanan
          { width: 20 }, // H: Kontribusi Transaksi
          { width: 20 }, // I: Jasa Simpanan
          { width: 22 }, // J: Jasa Usaha / Peminjam
          { width: 20 }, // K: SHU Kotor
          { width: 22 }, // L: Potong Sisa Kliring
          { width: 22 }, // M: SHU Bersih Diterima
          { width: 26 }, // N: Status Penyerahan
          { width: 28 }, // O: Tanda Tangan Penerima
        ]
    : hasBonOffset
      ? [
          { width: 6 },  // A: No
          { width: 12 }, // B: No. Ref
          { width: 16 }, // C: NRP
          { width: 28 }, // D: Nama Anggota
          { width: 18 }, // E: Satker
          { width: 20 }, // F: Kontribusi Simpanan
          { width: 20 }, // G: Kontribusi Transaksi
          { width: 20 }, // H: Jasa Simpanan
          { width: 22 }, // I: Jasa Usaha / Peminjam
          { width: 20 }, // J: SHU Kotor
          { width: 20 }, // K: Potong Bon Toko
          { width: 22 }, // L: SHU Bersih Diterima
          { width: 28 }, // M: Tanda Tangan Penerima
        ]
      : [
          { width: 6 },  // A: No
          { width: 12 }, // B: No. Ref
          { width: 16 }, // C: NRP
          { width: 28 }, // D: Nama Anggota
          { width: 18 }, // E: Satker
          { width: 20 }, // F: Kontribusi Simpanan
          { width: 20 }, // G: Kontribusi Transaksi
          { width: 20 }, // H: Jasa Simpanan
          { width: 22 }, // I: Jasa Usaha / Peminjam
          { width: 22 }, // J: Total SHU Diterima
          { width: 28 }, // K: Tanda Tangan Penerima
        ];

  addSheetHeaderBanner(
    ws1,
    sheet1ColCount,
    namaKoperasi,
    alamat,
    telepon,
    `DAFTAR PEMBAGIAN & TANDA TERIMA SHU ANGGOTA — TAHUN BUKU ${fiscalYear}`,
    `Satker / Unit: ${satkerLabel} | Basis Perhitungan: ${basisLabel} | Jumlah Penerima: ${rows.length} Anggota`
  );

  const jasaSimpananHeader =
    depositorPct != null
      ? `Jasa Simpanan (${depositorPct}%) (Rp)`
      : 'Jasa Simpanan (Rp)';
  const jasaUsahaHeader =
    borrowerPct != null
      ? `Jasa Usaha / Peminjam (${borrowerPct}%) (Rp)`
      : 'Jasa Usaha / Peminjam (Rp)';

  const headerRow1 = ws1.addRow(
    hasExMemberDetails
      ? hasBonOffset
        ? [
            'No',
            'No. Ref',
            'NRP',
            'Nama Anggota',
            'Satker',
            'Status Keanggotaan',
            'Kontribusi Simpanan (Rp)',
            'Kontribusi Transaksi (Rp)',
            jasaSimpananHeader,
            jasaUsahaHeader,
            'SHU Kotor (Rp)',
            'Potong Bon Toko (Rp)',
            'Potong Sisa Kliring (Rp)',
            'SHU Bersih Diterima (Rp)',
            'Status Penyerahan',
            'Tanda Tangan Penerima',
          ]
        : [
            'No',
            'No. Ref',
            'NRP',
            'Nama Anggota',
            'Satker',
            'Status Keanggotaan',
            'Kontribusi Simpanan (Rp)',
            'Kontribusi Transaksi (Rp)',
            jasaSimpananHeader,
            jasaUsahaHeader,
            'SHU Kotor (Rp)',
            'Potong Sisa Kliring (Rp)',
            'SHU Bersih Diterima (Rp)',
            'Status Penyerahan',
            'Tanda Tangan Penerima',
          ]
      : hasBonOffset
        ? [
            'No',
            'No. Ref',
            'NRP',
            'Nama Anggota',
            'Satker',
            'Kontribusi Simpanan (Rp)',
            'Kontribusi Transaksi (Rp)',
            jasaSimpananHeader,
            jasaUsahaHeader,
            'SHU Kotor (Rp)',
            'Potong Bon Toko (Rp)',
            'SHU Bersih Diterima (Rp)',
            'Tanda Tangan Penerima',
          ]
        : [
            'No',
            'No. Ref',
            'NRP',
            'Nama Anggota',
            'Satker',
            'Kontribusi Simpanan (Rp)',
            'Kontribusi Transaksi (Rp)',
            jasaSimpananHeader,
            jasaUsahaHeader,
            'Total SHU Diterima (Rp)',
            'Tanda Tangan Penerima',
          ]
  );
  styleTableHeaderRow(headerRow1, sheet1ColCount);

  const firstDataRow1 = headerRow1.number + 1;
  let sumSavings = 0;
  let sumTransactions = 0;
  let sumJasaModal = 0;
  let sumJasaUsaha = 0;
  let sumTotalShu = 0;
  let sumBonDeduction = 0;
  let sumSisaKliringDeduction = 0;
  let sumNetShuPayable = 0;
  let sumAccruedPayable = 0;

  rows.forEach((row, idx) => {
    const b = computeRowBreakdown(row);

    sumSavings += b.savings;
    sumTransactions += b.transactions;
    sumJasaModal += b.jasaModal;
    sumJasaUsaha += b.jasaUsaha;
    sumTotalShu += b.totalShu;
    sumBonDeduction += b.bonDeduction;
    sumSisaKliringDeduction += b.sisaKliringDeduction;
    sumNetShuPayable += b.netShuPayable;
    if (b.isAccruedPayable) {
      sumAccruedPayable += b.netShuPayable;
    }

    const refStr = row.nomor_referensi ? String(row.nomor_referensi).trim() : '-';
    const satkerStr = row.satker ? String(row.satker).trim() : '-';
    const sigStr = `${idx + 1}. ......................`;

    const r = ws1.addRow(
      hasExMemberDetails
        ? hasBonOffset
          ? [
              idx + 1,
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              b.membershipStatus,
              b.savings,
              b.transactions,
              b.jasaModal,
              b.jasaUsaha,
              b.totalShu,
              b.bonDeduction,
              b.sisaKliringDeduction,
              b.netShuPayable,
              b.deliveryStatus,
              sigStr,
            ]
          : [
              idx + 1,
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              b.membershipStatus,
              b.savings,
              b.transactions,
              b.jasaModal,
              b.jasaUsaha,
              b.totalShu,
              b.sisaKliringDeduction,
              b.netShuPayable,
              b.deliveryStatus,
              sigStr,
            ]
        : hasBonOffset
          ? [
              idx + 1,
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              b.savings,
              b.transactions,
              b.jasaModal,
              b.jasaUsaha,
              b.totalShu,
              b.bonDeduction,
              b.netShuPayable,
              sigStr,
            ]
          : [
              idx + 1,
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              b.savings,
              b.transactions,
              b.jasaModal,
              b.jasaUsaha,
              b.totalShu,
              sigStr,
            ]
    );
    r.height = 24;
    r.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    applyRowBorders(r, sheet1ColCount, DATA_BORDER);

    if (idx % 2 === 1) {
      for (let col = 1; col <= sheet1ColCount; col += 1) {
        r.getCell(col).fill = ZEBRA_ROW_FILL;
      }
    }

    r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(3).alignment = { horizontal: 'left', vertical: 'middle' };
    r.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
    r.getCell(5).alignment = { horizontal: 'left', vertical: 'middle' };

    if (hasExMemberDetails) {
      r.getCell(6).alignment = { horizontal: 'left', vertical: 'middle' };
      const firstNumCol = 7;
      const lastNumCol = hasBonOffset ? 14 : 13;
      for (let col = firstNumCol; col <= lastNumCol; col += 1) {
        const cell = r.getCell(col);
        cell.numFmt = '#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
      if (hasBonOffset && b.bonDeduction > 0) {
        r.getCell(12).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFB45309' },
        };
      }
      const skCol = hasBonOffset ? 13 : 12;
      if (b.sisaKliringDeduction > 0) {
        r.getCell(skCol).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFBE123C' },
        };
      }
      r.getCell(lastNumCol).font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FF065F46' },
      };
      const statusCol = lastNumCol + 1;
      r.getCell(statusCol).alignment = { horizontal: 'center', vertical: 'middle' };
      if (b.isAccruedPayable) {
        r.getCell(statusCol).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFB45309' },
        };
      }
    } else {
      const lastNumericCol1 = hasBonOffset ? 12 : 10;
      for (let col = 6; col <= lastNumericCol1; col += 1) {
        const cell = r.getCell(col);
        cell.numFmt = '#,##0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
      if (hasBonOffset) {
        if (b.bonDeduction > 0) {
          r.getCell(11).font = {
            name: 'Calibri',
            size: 10,
            bold: true,
            color: { argb: 'FFB45309' },
          };
        }
        r.getCell(12).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FF065F46' },
        };
      } else {
        r.getCell(10).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FF065F46' },
        };
      }
    }

    const sigCell = r.getCell(sheet1ColCount);
    sigCell.alignment = {
      horizontal: idx % 2 === 0 ? 'left' : 'right',
      vertical: 'middle',
    };
    sigCell.font = {
      name: 'Calibri',
      size: 9.5,
      color: { argb: 'FF64748B' },
    };
  });

  const lastDataRow1 =
    rows.length > 0 ? firstDataRow1 + rows.length - 1 : firstDataRow1 - 1;
  const totalRow1 = ws1.addRow(
    hasExMemberDetails
      ? hasBonOffset
        ? [
            '',
            '',
            '',
            `TOTAL (${rows.length} Anggota)`,
            satkerLabel,
            '',
            rows.length > 0
              ? { formula: `SUM(G${firstDataRow1}:G${lastDataRow1})`, result: sumSavings }
              : 0,
            rows.length > 0
              ? { formula: `SUM(H${firstDataRow1}:H${lastDataRow1})`, result: sumTransactions }
              : 0,
            rows.length > 0
              ? { formula: `SUM(I${firstDataRow1}:I${lastDataRow1})`, result: sumJasaModal }
              : 0,
            rows.length > 0
              ? { formula: `SUM(J${firstDataRow1}:J${lastDataRow1})`, result: sumJasaUsaha }
              : 0,
            rows.length > 0
              ? { formula: `SUM(K${firstDataRow1}:K${lastDataRow1})`, result: sumTotalShu }
              : 0,
            rows.length > 0
              ? { formula: `SUM(L${firstDataRow1}:L${lastDataRow1})`, result: sumBonDeduction }
              : 0,
            rows.length > 0
              ? { formula: `SUM(M${firstDataRow1}:M${lastDataRow1})`, result: sumSisaKliringDeduction }
              : 0,
            rows.length > 0
              ? { formula: `SUM(N${firstDataRow1}:N${lastDataRow1})`, result: sumNetShuPayable }
              : 0,
            sumAccruedPayable > 0 ? `Titipan: ${formatRp(sumAccruedPayable)}` : '',
            '',
          ]
        : [
            '',
            '',
            '',
            `TOTAL (${rows.length} Anggota)`,
            satkerLabel,
            '',
            rows.length > 0
              ? { formula: `SUM(G${firstDataRow1}:G${lastDataRow1})`, result: sumSavings }
              : 0,
            rows.length > 0
              ? { formula: `SUM(H${firstDataRow1}:H${lastDataRow1})`, result: sumTransactions }
              : 0,
            rows.length > 0
              ? { formula: `SUM(I${firstDataRow1}:I${lastDataRow1})`, result: sumJasaModal }
              : 0,
            rows.length > 0
              ? { formula: `SUM(J${firstDataRow1}:J${lastDataRow1})`, result: sumJasaUsaha }
              : 0,
            rows.length > 0
              ? { formula: `SUM(K${firstDataRow1}:K${lastDataRow1})`, result: sumTotalShu }
              : 0,
            rows.length > 0
              ? { formula: `SUM(L${firstDataRow1}:L${lastDataRow1})`, result: sumSisaKliringDeduction }
              : 0,
            rows.length > 0
              ? { formula: `SUM(M${firstDataRow1}:M${lastDataRow1})`, result: sumNetShuPayable }
              : 0,
            sumAccruedPayable > 0 ? `Titipan: ${formatRp(sumAccruedPayable)}` : '',
            '',
          ]
      : hasBonOffset
        ? [
            '',
            '',
            '',
            `TOTAL (${rows.length} Anggota)`,
            satkerLabel,
            rows.length > 0
              ? { formula: `SUM(F${firstDataRow1}:F${lastDataRow1})`, result: sumSavings }
              : 0,
            rows.length > 0
              ? { formula: `SUM(G${firstDataRow1}:G${lastDataRow1})`, result: sumTransactions }
              : 0,
            rows.length > 0
              ? { formula: `SUM(H${firstDataRow1}:H${lastDataRow1})`, result: sumJasaModal }
              : 0,
            rows.length > 0
              ? { formula: `SUM(I${firstDataRow1}:I${lastDataRow1})`, result: sumJasaUsaha }
              : 0,
            rows.length > 0
              ? { formula: `SUM(J${firstDataRow1}:J${lastDataRow1})`, result: sumTotalShu }
              : 0,
            rows.length > 0
              ? { formula: `SUM(K${firstDataRow1}:K${lastDataRow1})`, result: sumBonDeduction }
              : 0,
            rows.length > 0
              ? { formula: `SUM(L${firstDataRow1}:L${lastDataRow1})`, result: sumNetShuPayable }
              : 0,
            '',
          ]
        : [
            '',
            '',
            '',
            `TOTAL (${rows.length} Anggota)`,
            satkerLabel,
            rows.length > 0
              ? { formula: `SUM(F${firstDataRow1}:F${lastDataRow1})`, result: sumSavings }
              : 0,
            rows.length > 0
              ? { formula: `SUM(G${firstDataRow1}:G${lastDataRow1})`, result: sumTransactions }
              : 0,
            rows.length > 0
              ? { formula: `SUM(H${firstDataRow1}:H${lastDataRow1})`, result: sumJasaModal }
              : 0,
            rows.length > 0
              ? { formula: `SUM(I${firstDataRow1}:I${lastDataRow1})`, result: sumJasaUsaha }
              : 0,
            rows.length > 0
              ? { formula: `SUM(J${firstDataRow1}:J${lastDataRow1})`, result: sumTotalShu }
              : 0,
            '',
          ]
  );
  totalRow1.height = 24;
  totalRow1.font = {
    name: 'Calibri',
    size: 10,
    bold: true,
    color: { argb: 'FF0F172A' },
  };
  applyRowBorders(totalRow1, sheet1ColCount, TOTAL_BORDER);
  for (let col = 1; col <= sheet1ColCount; col += 1) {
    totalRow1.getCell(col).fill = TOTAL_ROW_FILL;
  }
  totalRow1.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
  totalRow1.getCell(5).alignment = { horizontal: 'left', vertical: 'middle' };
  const firstTotalNumCol1 = hasExMemberDetails ? 7 : 6;
  const lastTotalNumericCol1 = hasExMemberDetails
    ? hasBonOffset
      ? 14
      : 13
    : hasBonOffset
      ? 12
      : 10;
  for (let col = firstTotalNumCol1; col <= lastTotalNumericCol1; col += 1) {
    const cell = totalRow1.getCell(col);
    cell.numFmt = '#,##0';
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  }

  // ── SHEET 2: REKAP PER SATKER ───────────────────────────────────────────────
  const ws2 = wb.addWorksheet(SHU_SHEET_SATKER_RECAP, {
    views: [{ showGridLines: true }],
    pageSetup: {
      paperSize: 9,
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    },
  });

  ws2.columns = hasExMemberDetails
    ? hasBonOffset
      ? [
          { width: 6 },  // A: No
          { width: 26 }, // B: Satker / Unit Kerja
          { width: 16 }, // C: Jumlah Anggota
          { width: 22 }, // D: Total Simpanan
          { width: 22 }, // E: Total Transaksi
          { width: 22 }, // F: Total Jasa Simpanan
          { width: 22 }, // G: Total Jasa Usaha
          { width: 22 }, // H: Total SHU Kotor
          { width: 22 }, // I: Total Potong Bon Toko
          { width: 22 }, // J: Total Potong Sisa Kliring
          { width: 24 }, // K: Total SHU Bersih Diterima
          { width: 26 }, // L: Total Titipan SHU Belum Diambil
        ]
      : [
          { width: 6 },  // A: No
          { width: 26 }, // B: Satker / Unit Kerja
          { width: 16 }, // C: Jumlah Anggota
          { width: 22 }, // D: Total Simpanan
          { width: 22 }, // E: Total Transaksi
          { width: 22 }, // F: Total Jasa Simpanan
          { width: 22 }, // G: Total Jasa Usaha
          { width: 22 }, // H: Total SHU Kotor
          { width: 22 }, // I: Total Potong Sisa Kliring
          { width: 24 }, // J: Total SHU Bersih Diterima
          { width: 26 }, // K: Total Titipan SHU Belum Diambil
        ]
    : hasBonOffset
      ? [
          { width: 6 },  // A: No
          { width: 26 }, // B: Satker / Unit Kerja
          { width: 16 }, // C: Jumlah Anggota
          { width: 22 }, // D: Total Simpanan
          { width: 22 }, // E: Total Transaksi
          { width: 22 }, // F: Total Jasa Simpanan
          { width: 22 }, // G: Total Jasa Usaha
          { width: 22 }, // H: Total SHU Kotor
          { width: 22 }, // I: Total Potong Bon Toko
          { width: 24 }, // J: Total SHU Bersih Diterima
        ]
      : [
          { width: 6 },  // A: No
          { width: 26 }, // B: Satker / Unit Kerja
          { width: 16 }, // C: Jumlah Anggota
          { width: 22 }, // D: Total Simpanan
          { width: 22 }, // E: Total Transaksi
          { width: 22 }, // F: Total Jasa Simpanan
          { width: 22 }, // G: Total Jasa Usaha
          { width: 24 }, // H: Total SHU
        ];

  addSheetHeaderBanner(
    ws2,
    sheet2ColCount,
    namaKoperasi,
    alamat,
    telepon,
    `REKAPITULASI PEMBAGIAN SHU PER SATKER / UNIT KERJA — TAHUN BUKU ${fiscalYear}`,
    `Filter Aktif: ${satkerLabel} | Basis Perhitungan: ${basisLabel}`
  );

  const headerRow2 = ws2.addRow(
    hasExMemberDetails
      ? hasBonOffset
        ? [
            'No',
            'Satker / Unit Kerja',
            'Jumlah Anggota',
            'Total Simpanan (Rp)',
            'Total Transaksi (Rp)',
            'Total Jasa Simpanan (Rp)',
            'Total Jasa Usaha (Rp)',
            'Total SHU Kotor (Rp)',
            'Total Potong Bon Toko (Rp)',
            'Total Potong Sisa Kliring (Rp)',
            'Total SHU Bersih Diterima (Rp)',
            'Total Titipan SHU Belum Diambil (Rp)',
          ]
        : [
            'No',
            'Satker / Unit Kerja',
            'Jumlah Anggota',
            'Total Simpanan (Rp)',
            'Total Transaksi (Rp)',
            'Total Jasa Simpanan (Rp)',
            'Total Jasa Usaha (Rp)',
            'Total SHU Kotor (Rp)',
            'Total Potong Sisa Kliring (Rp)',
            'Total SHU Bersih Diterima (Rp)',
            'Total Titipan SHU Belum Diambil (Rp)',
          ]
      : hasBonOffset
        ? [
            'No',
            'Satker / Unit Kerja',
            'Jumlah Anggota',
            'Total Simpanan (Rp)',
            'Total Transaksi (Rp)',
            'Total Jasa Simpanan (Rp)',
            'Total Jasa Usaha (Rp)',
            'Total SHU Kotor (Rp)',
            'Total Potong Bon Toko (Rp)',
            'Total SHU Bersih Diterima (Rp)',
          ]
        : [
            'No',
            'Satker / Unit Kerja',
            'Jumlah Anggota',
            'Total Simpanan (Rp)',
            'Total Transaksi (Rp)',
            'Total Jasa Simpanan (Rp)',
            'Total Jasa Usaha (Rp)',
            'Total SHU (Rp)',
          ]
  );
  styleTableHeaderRow(headerRow2, sheet2ColCount);

  const satkerRecap = buildSatkerRecap(rows);
  const firstDataRow2 = headerRow2.number + 1;

  satkerRecap.forEach((item, idx) => {
    const r = ws2.addRow(
      hasExMemberDetails
        ? hasBonOffset
          ? [
              idx + 1,
              item.satker,
              item.memberCount,
              item.totalSavings,
              item.totalTransactions,
              item.totalJasaModal,
              item.totalJasaUsaha,
              item.totalShu,
              item.totalBonDeduction,
              item.totalSisaKliringDeduction,
              item.totalNetShuPayable,
              item.totalAccruedPayable,
            ]
          : [
              idx + 1,
              item.satker,
              item.memberCount,
              item.totalSavings,
              item.totalTransactions,
              item.totalJasaModal,
              item.totalJasaUsaha,
              item.totalShu,
              item.totalSisaKliringDeduction,
              item.totalNetShuPayable,
              item.totalAccruedPayable,
            ]
        : hasBonOffset
          ? [
              idx + 1,
              item.satker,
              item.memberCount,
              item.totalSavings,
              item.totalTransactions,
              item.totalJasaModal,
              item.totalJasaUsaha,
              item.totalShu,
              item.totalBonDeduction,
              item.totalNetShuPayable,
            ]
          : [
              idx + 1,
              item.satker,
              item.memberCount,
              item.totalSavings,
              item.totalTransactions,
              item.totalJasaModal,
              item.totalJasaUsaha,
              item.totalShu,
            ]
    );
    r.height = 22;
    r.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    applyRowBorders(r, sheet2ColCount, DATA_BORDER);
    if (idx % 2 === 1) {
      for (let col = 1; col <= sheet2ColCount; col += 1) {
        r.getCell(col).fill = ZEBRA_ROW_FILL;
      }
    }
    r.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
    r.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
    r.getCell(3).numFmt = '#,##0';
    for (let col = 4; col <= sheet2ColCount; col += 1) {
      const cell = r.getCell(col);
      cell.numFmt = '#,##0';
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
    }
    if (hasExMemberDetails) {
      const netCol = hasBonOffset ? 11 : 10;
      const accruedCol = hasBonOffset ? 12 : 11;
      r.getCell(netCol).font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FF065F46' },
      };
      if (item.totalAccruedPayable > 0) {
        r.getCell(accruedCol).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFB45309' },
        };
      }
    } else if (hasBonOffset) {
      if (item.totalBonDeduction > 0) {
        r.getCell(9).font = {
          name: 'Calibri',
          size: 10,
          bold: true,
          color: { argb: 'FFB45309' },
        };
      }
      r.getCell(10).font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FF065F46' },
      };
    } else {
      r.getCell(8).font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FF065F46' },
      };
    }
  });

  const lastDataRow2 =
    satkerRecap.length > 0
      ? firstDataRow2 + satkerRecap.length - 1
      : firstDataRow2 - 1;
  const totalRow2 = ws2.addRow(
    hasExMemberDetails
      ? hasBonOffset
        ? [
            '',
            'TOTAL KESELURUHAN',
            satkerRecap.length > 0
              ? { formula: `SUM(C${firstDataRow2}:C${lastDataRow2})`, result: rows.length }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(D${firstDataRow2}:D${lastDataRow2})`, result: sumSavings }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(E${firstDataRow2}:E${lastDataRow2})`, result: sumTransactions }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(F${firstDataRow2}:F${lastDataRow2})`, result: sumJasaModal }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(G${firstDataRow2}:G${lastDataRow2})`, result: sumJasaUsaha }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(H${firstDataRow2}:H${lastDataRow2})`, result: sumTotalShu }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(I${firstDataRow2}:I${lastDataRow2})`, result: sumBonDeduction }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(J${firstDataRow2}:J${lastDataRow2})`, result: sumSisaKliringDeduction }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(K${firstDataRow2}:K${lastDataRow2})`, result: sumNetShuPayable }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(L${firstDataRow2}:L${lastDataRow2})`, result: sumAccruedPayable }
              : 0,
          ]
        : [
            '',
            'TOTAL KESELURUHAN',
            satkerRecap.length > 0
              ? { formula: `SUM(C${firstDataRow2}:C${lastDataRow2})`, result: rows.length }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(D${firstDataRow2}:D${lastDataRow2})`, result: sumSavings }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(E${firstDataRow2}:E${lastDataRow2})`, result: sumTransactions }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(F${firstDataRow2}:F${lastDataRow2})`, result: sumJasaModal }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(G${firstDataRow2}:G${lastDataRow2})`, result: sumJasaUsaha }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(H${firstDataRow2}:H${lastDataRow2})`, result: sumTotalShu }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(I${firstDataRow2}:I${lastDataRow2})`, result: sumSisaKliringDeduction }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(J${firstDataRow2}:J${lastDataRow2})`, result: sumNetShuPayable }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(K${firstDataRow2}:K${lastDataRow2})`, result: sumAccruedPayable }
              : 0,
          ]
      : hasBonOffset
        ? [
            '',
            'TOTAL KESELURUHAN',
            satkerRecap.length > 0
              ? { formula: `SUM(C${firstDataRow2}:C${lastDataRow2})`, result: rows.length }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(D${firstDataRow2}:D${lastDataRow2})`, result: sumSavings }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(E${firstDataRow2}:E${lastDataRow2})`, result: sumTransactions }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(F${firstDataRow2}:F${lastDataRow2})`, result: sumJasaModal }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(G${firstDataRow2}:G${lastDataRow2})`, result: sumJasaUsaha }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(H${firstDataRow2}:H${lastDataRow2})`, result: sumTotalShu }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(I${firstDataRow2}:I${lastDataRow2})`, result: sumBonDeduction }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(J${firstDataRow2}:J${lastDataRow2})`, result: sumNetShuPayable }
              : 0,
          ]
        : [
            '',
            'TOTAL KESELURUHAN',
            satkerRecap.length > 0
              ? { formula: `SUM(C${firstDataRow2}:C${lastDataRow2})`, result: rows.length }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(D${firstDataRow2}:D${lastDataRow2})`, result: sumSavings }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(E${firstDataRow2}:E${lastDataRow2})`, result: sumTransactions }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(F${firstDataRow2}:F${lastDataRow2})`, result: sumJasaModal }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(G${firstDataRow2}:G${lastDataRow2})`, result: sumJasaUsaha }
              : 0,
            satkerRecap.length > 0
              ? { formula: `SUM(H${firstDataRow2}:H${lastDataRow2})`, result: sumTotalShu }
              : 0,
          ]
  );
  totalRow2.height = 24;
  totalRow2.font = {
    name: 'Calibri',
    size: 10,
    bold: true,
    color: { argb: 'FF0F172A' },
  };
  applyRowBorders(totalRow2, sheet2ColCount, TOTAL_BORDER);
  for (let col = 1; col <= sheet2ColCount; col += 1) {
    totalRow2.getCell(col).fill = TOTAL_ROW_FILL;
  }
  totalRow2.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
  totalRow2.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
  totalRow2.getCell(3).numFmt = '#,##0';
  for (let col = 4; col <= sheet2ColCount; col += 1) {
    const cell = totalRow2.getCell(col);
    cell.numFmt = '#,##0';
    cell.alignment = { horizontal: 'right', vertical: 'middle' };
  }

  if (autoSave !== false) {
    const slug = getSatkerFileSlug(satkerFilter || SATKER_ALL);
    await triggerWorkbookDownload(
      wb,
      `Pembagian-SHU-Anggota-${slug}-${fiscalYear}.xlsx`
    );
  }

  return wb;
}

/**
 * Mengekspor PDF resmi Lampiran Daftar Pembagian & Tanda Terima SHU Anggota
 * dalam orientasi Landscape A4 dengan kolom Tanda Tangan Penerima zig-zag
 * dan blok pengesahan Ketua, Bendahara, serta Perwakilan Satker.
 */
export function exportMemberShuPdf(params: ExportMemberShuParams): jsPDF {
  const {
    rows,
    fiscalYear,
    satkerFilter = SATKER_ALL,
    basisLabel,
    depositorPct,
    borrowerPct,
    includeBonOffset,
    includeExMemberColumns,
    profile,
    autoSave = true,
  } = params;

  const hasBonOffset =
    Boolean(includeBonOffset) || rows.some((r) => toMoney(r.bonDeduction) > 0);
  const hasExMemberDetails = hasExMemberDetailsInRows(rows, includeExMemberColumns);

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const namaKoperasi =
    profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  const alamat = profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;
  const satkerLabel = getSatkerDisplayLabel(satkerFilter);

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 10;
  let y = 12;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(namaKoperasi.toUpperCase(), pageWidth / 2, y, { align: 'center' });
  y += 4.2;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text(
    `${alamat}${telepon ? ` | Telp: ${telepon}` : ''}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 2.5;

  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.45);
  doc.line(margin, y, pageWidth - margin, y);
  y += 5.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(
    'LAMPIRAN DAFTAR PEMBAGIAN & TANDA TERIMA SHU ANGGOTA',
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `Tahun Buku ${fiscalYear} | Satker / Unit: ${satkerLabel} | Basis SHU: ${basisLabel} | Jumlah: ${rows.length} Anggota`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 4;

  const totalSavings = rows.reduce(
    (sum, r) => sum + toMoney(r.totalSavingsContribution),
    0
  );
  const totalTransactions = rows.reduce(
    (sum, r) => sum + toMoney(r.totalTransactionContribution),
    0
  );
  const totalJasaModal = rows.reduce(
    (sum, r) => sum + toMoney(r.jasaModalAmount),
    0
  );
  const totalJasaUsaha = rows.reduce(
    (sum, r) => sum + toMoney(r.jasaUsahaAmount),
    0
  );
  const totalShu = rows.reduce(
    (sum, r) => sum + toMoney(r.totalShuReceived),
    0
  );
  const totalBonDeduction = rows.reduce(
    (sum, r) => sum + computeRowBreakdown(r).bonDeduction,
    0
  );
  const totalSisaKliringDeduction = rows.reduce(
    (sum, r) => sum + computeRowBreakdown(r).sisaKliringDeduction,
    0
  );
  const totalNetShuPayable = rows.reduce(
    (sum, r) => sum + computeRowBreakdown(r).netShuPayable,
    0
  );

  const jasaSimpananHead =
    depositorPct != null ? `Jasa Simpanan (${depositorPct}%)` : 'Jasa Simpanan';
  const jasaUsahaHead =
    borrowerPct != null ? `Jasa Usaha (${borrowerPct}%)` : 'Jasa Usaha';

  const pdfColCount = hasExMemberDetails
    ? hasBonOffset
      ? 16
      : 15
    : hasBonOffset
      ? 13
      : 11;

  const tableBody =
    rows.length > 0
      ? rows.map((row, idx) => {
          const b = computeRowBreakdown(row);
          const refStr = row.nomor_referensi ? String(row.nomor_referensi).trim() : '-';
          const satkerStr = row.satker ? String(row.satker).trim() : '-';
          const sigCell = {
            content: `${idx + 1}. ..................`,
            styles: {
              halign: (idx % 2 === 0 ? 'left' : 'right') as 'left' | 'right',
              textColor: [100, 116, 139] as [number, number, number],
            },
          };
          if (hasExMemberDetails) {
            if (hasBonOffset) {
              return [
                String(idx + 1),
                refStr,
                row.nrp || '-',
                row.nama || '-',
                satkerStr,
                b.membershipStatus,
                formatRp(b.savings),
                formatRp(b.transactions),
                formatRp(b.jasaModal),
                formatRp(b.jasaUsaha),
                formatRp(b.totalShu),
                b.bonDeduction > 0 ? `- ${formatRp(b.bonDeduction)}` : '-',
                b.sisaKliringDeduction > 0 ? `- ${formatRp(b.sisaKliringDeduction)}` : '-',
                formatRp(b.netShuPayable),
                b.deliveryStatus,
                sigCell,
              ];
            }
            return [
              String(idx + 1),
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              b.membershipStatus,
              formatRp(b.savings),
              formatRp(b.transactions),
              formatRp(b.jasaModal),
              formatRp(b.jasaUsaha),
              formatRp(b.totalShu),
              b.sisaKliringDeduction > 0 ? `- ${formatRp(b.sisaKliringDeduction)}` : '-',
              formatRp(b.netShuPayable),
              b.deliveryStatus,
              sigCell,
            ];
          }
          if (hasBonOffset) {
            return [
              String(idx + 1),
              refStr,
              row.nrp || '-',
              row.nama || '-',
              satkerStr,
              formatRp(b.savings),
              formatRp(b.transactions),
              formatRp(b.jasaModal),
              formatRp(b.jasaUsaha),
              formatRp(b.totalShu),
              b.bonDeduction > 0 ? `- ${formatRp(b.bonDeduction)}` : '-',
              formatRp(b.netShuPayable),
              sigCell,
            ];
          }
          return [
            String(idx + 1),
            refStr,
            row.nrp || '-',
            row.nama || '-',
            satkerStr,
            formatRp(b.savings),
            formatRp(b.transactions),
            formatRp(b.jasaModal),
            formatRp(b.jasaUsaha),
            formatRp(b.totalShu),
            sigCell,
          ];
        })
      : [
          [
            {
              content: 'Tidak ada data penerima SHU pada filter yang dipilih.',
              colSpan: pdfColCount,
              styles: {
                halign: 'center' as const,
                fontStyle: 'italic' as const,
              },
            },
          ],
        ];

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, bottom: 16 },
    head: [
      hasExMemberDetails
        ? hasBonOffset
          ? [
              'No',
              'No. Ref',
              'NRP',
              'Nama Anggota',
              'Satker',
              'Status Keanggotaan',
              'Kontribusi Simpanan',
              'Kontribusi Transaksi',
              jasaSimpananHead,
              jasaUsahaHead,
              'SHU Kotor',
              'Potong Bon Toko',
              'Potong Sisa Kliring',
              'SHU Bersih Diterima',
              'Status Penyerahan',
              'Tanda Tangan Penerima',
            ]
          : [
              'No',
              'No. Ref',
              'NRP',
              'Nama Anggota',
              'Satker',
              'Status Keanggotaan',
              'Kontribusi Simpanan',
              'Kontribusi Transaksi',
              jasaSimpananHead,
              jasaUsahaHead,
              'SHU Kotor',
              'Potong Sisa Kliring',
              'SHU Bersih Diterima',
              'Status Penyerahan',
              'Tanda Tangan Penerima',
            ]
        : hasBonOffset
          ? [
              'No',
              'No. Ref',
              'NRP',
              'Nama Anggota',
              'Satker',
              'Kontribusi Simpanan',
              'Kontribusi Transaksi',
              jasaSimpananHead,
              jasaUsahaHead,
              'SHU Kotor',
              'Potong Bon Toko',
              'SHU Bersih Diterima',
              'Tanda Tangan Penerima',
            ]
          : [
              'No',
              'No. Ref',
              'NRP',
              'Nama Anggota',
              'Satker',
              'Kontribusi Simpanan',
              'Kontribusi Transaksi',
              jasaSimpananHead,
              jasaUsahaHead,
              'Total SHU Diterima',
              'Tanda Tangan Penerima',
            ],
    ],
    body: tableBody as any,
    foot: [
      hasExMemberDetails
        ? hasBonOffset
          ? [
              '',
              '',
              '',
              `TOTAL (${rows.length} Anggota)`,
              satkerLabel,
              '',
              formatRp(totalSavings),
              formatRp(totalTransactions),
              formatRp(totalJasaModal),
              formatRp(totalJasaUsaha),
              formatRp(totalShu),
              totalBonDeduction > 0 ? `- ${formatRp(totalBonDeduction)}` : formatRp(0),
              totalSisaKliringDeduction > 0
                ? `- ${formatRp(totalSisaKliringDeduction)}`
                : formatRp(0),
              formatRp(totalNetShuPayable),
              '',
              '',
            ]
          : [
              '',
              '',
              '',
              `TOTAL (${rows.length} Anggota)`,
              satkerLabel,
              '',
              formatRp(totalSavings),
              formatRp(totalTransactions),
              formatRp(totalJasaModal),
              formatRp(totalJasaUsaha),
              formatRp(totalShu),
              totalSisaKliringDeduction > 0
                ? `- ${formatRp(totalSisaKliringDeduction)}`
                : formatRp(0),
              formatRp(totalNetShuPayable),
              '',
              '',
            ]
        : hasBonOffset
          ? [
              '',
              '',
              '',
              `TOTAL (${rows.length} Anggota)`,
              satkerLabel,
              formatRp(totalSavings),
              formatRp(totalTransactions),
              formatRp(totalJasaModal),
              formatRp(totalJasaUsaha),
              formatRp(totalShu),
              totalBonDeduction > 0 ? `- ${formatRp(totalBonDeduction)}` : formatRp(0),
              formatRp(totalNetShuPayable),
              '',
            ]
          : [
              '',
              '',
              '',
              `TOTAL (${rows.length} Anggota)`,
              satkerLabel,
              formatRp(totalSavings),
              formatRp(totalTransactions),
              formatRp(totalJasaModal),
              formatRp(totalJasaUsaha),
              formatRp(totalShu),
              '',
            ],
    ],
    showHead: 'everyPage',
    showFoot: 'lastPage',
    theme: 'grid',
    headStyles: {
      fillColor: [15, 30, 54],
      textColor: 255,
      fontSize: hasExMemberDetails ? 6.1 : hasBonOffset ? 6.8 : 7.5,
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
      cellPadding: hasExMemberDetails ? 1.2 : hasBonOffset ? 1.4 : 1.8,
    },
    bodyStyles: {
      fontSize: hasExMemberDetails ? 6.1 : hasBonOffset ? 6.8 : 7.5,
      cellPadding: hasExMemberDetails ? 1.1 : hasBonOffset ? 1.3 : 1.6,
      minCellHeight: 9,
      valign: 'middle',
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: hasExMemberDetails ? 6.1 : hasBonOffset ? 6.8 : 7.5,
      cellPadding: hasExMemberDetails ? 1.2 : hasBonOffset ? 1.4 : 1.8,
    },
    // Total column width = 277mm (Landscape A4 297mm - 2*10mm margin)
    columnStyles: hasExMemberDetails
      ? hasBonOffset
        ? {
            0: { halign: 'center', cellWidth: 7 },
            1: { halign: 'center', cellWidth: 11 },
            2: { halign: 'left', cellWidth: 16 },
            3: { halign: 'left', cellWidth: 25 },
            4: { halign: 'left', cellWidth: 13 },
            5: { halign: 'left', cellWidth: 24 },
            6: { halign: 'right', cellWidth: 18 },
            7: { halign: 'right', cellWidth: 18 },
            8: { halign: 'right', cellWidth: 17 },
            9: { halign: 'right', cellWidth: 17 },
            10: { halign: 'right', cellWidth: 18 },
            11: { halign: 'right', cellWidth: 16, textColor: [180, 83, 9] },
            12: { halign: 'right', cellWidth: 17, textColor: [190, 18, 60] },
            13: { halign: 'right', cellWidth: 18, fontStyle: 'bold', textColor: [6, 95, 70] },
            14: { halign: 'center', cellWidth: 20 },
            15: { halign: 'left', cellWidth: 22 },
          }
        : {
            0: { halign: 'center', cellWidth: 7 },
            1: { halign: 'center', cellWidth: 12 },
            2: { halign: 'left', cellWidth: 17 },
            3: { halign: 'left', cellWidth: 27 },
            4: { halign: 'left', cellWidth: 14 },
            5: { halign: 'left', cellWidth: 26 },
            6: { halign: 'right', cellWidth: 19 },
            7: { halign: 'right', cellWidth: 19 },
            8: { halign: 'right', cellWidth: 18 },
            9: { halign: 'right', cellWidth: 18 },
            10: { halign: 'right', cellWidth: 19 },
            11: { halign: 'right', cellWidth: 18, textColor: [190, 18, 60] },
            12: { halign: 'right', cellWidth: 19, fontStyle: 'bold', textColor: [6, 95, 70] },
            13: { halign: 'center', cellWidth: 21 },
            14: { halign: 'left', cellWidth: 23 },
          }
      : hasBonOffset
        ? {
            0: { halign: 'center', cellWidth: 8 },
            1: { halign: 'center', cellWidth: 14 },
            2: { halign: 'left', cellWidth: 20 },
            3: { halign: 'left', cellWidth: 34 },
            4: { halign: 'left', cellWidth: 18 },
            5: { halign: 'right', cellWidth: 22 },
            6: { halign: 'right', cellWidth: 22 },
            7: { halign: 'right', cellWidth: 21 },
            8: { halign: 'right', cellWidth: 21 },
            9: { halign: 'right', cellWidth: 22 },
            10: { halign: 'right', cellWidth: 21, textColor: [180, 83, 9] },
            11: { halign: 'right', cellWidth: 22, fontStyle: 'bold', textColor: [6, 95, 70] },
            12: { halign: 'left', cellWidth: 32 },
          }
        : {
            0: { halign: 'center', cellWidth: 9 },
            1: { halign: 'center', cellWidth: 16 },
            2: { halign: 'left', cellWidth: 22 },
            3: { halign: 'left', cellWidth: 40 },
            4: { halign: 'left', cellWidth: 22 },
            5: { halign: 'right', cellWidth: 26 },
            6: { halign: 'right', cellWidth: 26 },
            7: { halign: 'right', cellWidth: 26 },
            8: { halign: 'right', cellWidth: 26 },
            9: { halign: 'right', cellWidth: 28, fontStyle: 'bold' },
            10: { halign: 'left', cellWidth: 36 },
          },
  });

  // Blok Tanda Tangan Pengesahan pada halaman terakhir
  const finalY = (doc as any).lastAutoTable?.finalY ?? y + 20;
  let sigY = finalY + 8;
  if (sigY + 38 > pageHeight - 14) {
    doc.addPage();
    sigY = 18;
  }

  const todayStr = new Date().toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Dicetak pada: ${todayStr}`, pageWidth - margin, sigY, {
    align: 'right',
  });
  sigY += 6;

  const colCenters = [
    margin + 46,
    pageWidth / 2,
    pageWidth - margin - 46,
  ];
  const isSpecificSatker =
    Boolean(satkerFilter) &&
    satkerFilter !== SATKER_ALL &&
    satkerFilter !== SATKER_UNASSIGNED;

  const sigLabels = [
    'Ketua Koperasi',
    'Bendahara',
    isSpecificSatker
      ? `Perwakilan / Koordinator Satker (${satkerLabel})`
      : 'Perwakilan / Koordinator Satker',
  ];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  sigLabels.forEach((label, idx) => {
    doc.text(label, colCenters[idx], sigY, { align: 'center' });
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  colCenters.forEach((cx) => {
    doc.text('( .............................. )', cx, sigY + 20, {
      align: 'center',
    });
  });

  // Footer penomoran halaman otomatis
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(margin, pageHeight - 11, pageWidth - margin, pageHeight - 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Lampiran Pembagian SHU Anggota Tahun Buku ${fiscalYear} — ${satkerLabel}`,
      margin,
      pageHeight - 7
    );
    doc.text(
      `Halaman ${p} dari ${totalPages}`,
      pageWidth - margin,
      pageHeight - 7,
      { align: 'right' }
    );
  }
  doc.setTextColor(0, 0, 0);

  if (autoSave !== false) {
    const slug = getSatkerFileSlug(satkerFilter || SATKER_ALL);
    doc.save(`Daftar-Penerima-SHU-${slug}-${fiscalYear}.pdf`);
  }

  return doc;
}
