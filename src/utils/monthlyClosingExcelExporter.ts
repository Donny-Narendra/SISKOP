import type ExcelJSType from 'exceljs';
import {
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../services/settingsService';
import {
  computeMonthlyBalanceSheet,
  formatMonthlyMemberStatusLabel,
  getMonthNameId,
  normalizeMemberSummaryStatus,
  resolveDisplayLoanTypes,
  resolveEffectiveClosingLoan,
  type MonthlyClosingRecord,
  type MonthlyClosingSnapshot,
  type MonthlyMemberSummaryRow,
  type MonthlyMemberSummaryStatus,
} from '../services/monthlyClosingService';

export interface ExportMonthlyClosingExcelParams {
  snapshot: MonthlyClosingSnapshot;
  record?: MonthlyClosingRecord | null;
  memberSummaries?: MonthlyMemberSummaryRow[];
  profile?: Partial<KoperasiProfile>;
  minutesNumber?: string;
  meetingDate?: string;
  attendees?: string;
  evaluationNotes?: string;
  autoSave?: boolean;
}

export const MONTHLY_CLOSING_SHEET_SUMMARY = 'Ringkasan Neraca & SHU';
export const MONTHLY_CLOSING_SHEET_SAVINGS = 'Posisi Simpanan Anggota';
export const MONTHLY_CLOSING_SHEET_RECEIVABLES = 'Pinjaman, Bon & Gagal Debet';

export const SAVINGS_SUMMARY_EXCEL_HEADERS = [
  'No',
  'No. Ref',
  'NRP',
  'Nama Anggota',
  'Satker',
  'Status',
  'Simp. Pokok',
  'Simp. Wajib',
  'Simp. Belanja',
  'Simp. Lebaran',
  'Total Simpanan',
] as const;

export const RECEIVABLES_SUMMARY_EXCEL_HEADERS = [
  'No',
  'No. Ref',
  'NRP',
  'Nama Anggota',
  'Satker',
  'Status',
  'Sisa Pinjaman',
  'Sisa Bon Toko',
  'Talangan Gagal Debet',
  'Total Kewajiban',
  'Rincian Jenis Pinjaman',
] as const;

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

const HIGHLIGHT_ROW_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const SAVINGS_TOTAL_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFECFDF5' },
};

const RECEIVABLES_TOTAL_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFEF3C7' },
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

function styleTableHeaderRow(row: ExcelJSType.Row, colCount: number): void {
  row.height = 24;
  row.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  for (let col = 1; col <= colCount; col++) {
    const cell = row.getCell(col);
    cell.fill = HEADER_FILL;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = HEADER_BORDER;
  }
}

function applyRowBorders(
  row: ExcelJSType.Row,
  colCount: number,
  border: Partial<ExcelJSType.Borders> = DATA_BORDER
): void {
  for (let col = 1; col <= colCount; col++) {
    row.getCell(col).border = border;
  }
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

function buildSummarySheet(
  wb: ExcelJSType.Workbook,
  params: {
    snapshot: MonthlyClosingSnapshot;
    namaKoperasi: string;
    alamat: string;
    telepon: string;
    monthName: string;
    statusLabel: string;
    effectiveMinutesNo: string;
    effectiveMeetingDate: string;
    effectiveAttendees: string;
    effectiveNotes: string;
  }
): void {
  const {
    snapshot,
    namaKoperasi,
    alamat,
    telepon,
    monthName,
    statusLabel,
    effectiveMinutesNo,
    effectiveMeetingDate,
    effectiveAttendees,
    effectiveNotes,
  } = params;

  const ws = wb.addWorksheet(MONTHLY_CLOSING_SHEET_SUMMARY, {
    views: [{ showGridLines: true }],
  });

  ws.columns = [{ width: 44 }, { width: 32 }, { width: 32 }];

  // Kop Koperasi & Judul
  const kopRow = ws.addRow([namaKoperasi.toUpperCase()]);
  ws.mergeCells(kopRow.number, 1, kopRow.number, 3);
  kopRow.height = 24;
  kopRow.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FF0F172A' } };
  kopRow.alignment = { horizontal: 'center', vertical: 'middle' };

  const addrRow = ws.addRow([
    `${alamat}${telepon ? ` | Telp: ${telepon}` : ''}`,
  ]);
  ws.mergeCells(addrRow.number, 1, addrRow.number, 3);
  addrRow.height = 18;
  addrRow.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };
  addrRow.alignment = { horizontal: 'center', vertical: 'middle' };

  const titleRow = ws.addRow(['REKAPITULASI AKHIR BULAN & KINERJA USAHA']);
  ws.mergeCells(titleRow.number, 1, titleRow.number, 3);
  titleRow.height = 24;
  titleRow.font = { name: 'Calibri', size: 11.5, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };
  for (let col = 1; col <= 3; col++) {
    titleRow.getCell(col).fill = TOTAL_ROW_FILL;
    titleRow.getCell(col).border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    };
  }

  ws.addRow([]);

  // Metadata Berita Acara
  const metadataRows: Array<[string, string]> = [
    ['Periode', `${monthName} ${snapshot.fiscalYear}`],
    ['Cut-Off', snapshot.cutoffDate],
    ['Status', statusLabel],
    ['Nomor BA', effectiveMinutesNo || '-'],
    ['Tanggal Rapat', effectiveMeetingDate || '-'],
    ['Hadir', effectiveAttendees || '-'],
  ];

  for (const [label, value] of metadataRows) {
    const row = ws.addRow([label, value]);
    ws.mergeCells(row.number, 2, row.number, 3);
    row.height = 19;
    row.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
    row.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(2).font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    applyRowBorders(row, 3);
  }

  ws.addRow([]);

  // Tabel I: Posisi Kas & Neraca Akhir Bulan
  const sec1Row = ws.addRow([
    `I. POSISI KAS & NERACA AKHIR BULAN (${monthName.toUpperCase()} ${snapshot.fiscalYear})`,
  ]);
  ws.mergeCells(sec1Row.number, 1, sec1Row.number, 3);
  sec1Row.height = 22;
  sec1Row.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
  sec1Row.alignment = { horizontal: 'left', vertical: 'middle' };

  const tbl1Header = ws.addRow(['Pos Keuangan & Neraca', 'Keterangan', 'Nominal (Rp)']);
  styleTableHeaderRow(tbl1Header, 3);

  const activeLoans = toMoney(snapshot.activeLoanCount);
  const balance = computeMonthlyBalanceSheet(snapshot);
  const balanceSheetRows: Array<{
    label: string;
    note: string;
    amount: number | string;
    isText?: boolean;
    bold?: boolean;
    fill?: ExcelJSType.Fill;
  }> = [
    {
      label: 'Saldo Kas Awal Bulan',
      note: 'Saldo bawaan awal periode',
      amount: toMoney(snapshot.openingCashBalance),
    },
    {
      label: 'Kas Masuk Bulan Ini',
      note: 'Mutasi kas masuk periode terpilih',
      amount: toMoney(snapshot.monthlyCashIn),
    },
    {
      label: 'Kas Keluar Bulan Ini',
      note: 'Mutasi kas keluar periode terpilih',
      amount: toMoney(snapshot.monthlyCashOut),
    },
    {
      label: 'Saldo Kas Akhir Brankas',
      note: 'Otomatis menjadi saldo awal bulan berikutnya',
      amount: toMoney(snapshot.closingCashBalance),
      bold: true,
      fill: HIGHLIGHT_ROW_FILL,
    },
    {
      label: 'Total Simpanan Anggota',
      note: 'Akumulasi saldo bersih anggota akhir bulan',
      amount: toMoney(snapshot.totalSavingsBalance),
      bold: true,
      fill: TOTAL_ROW_FILL,
    },
    {
      label: '  - Simpanan Pokok',
      note: 'Rincian simpanan pokok',
      amount: toMoney(snapshot.savingsPokok),
    },
    {
      label: '  - Simpanan Wajib',
      note: 'Rincian simpanan wajib',
      amount: toMoney(snapshot.savingsWajib),
    },
    {
      label: '  - Simpanan Belanja',
      note: 'Rincian simpanan belanja',
      amount: toMoney(snapshot.savingsBelanja),
    },
    {
      label: '  - Simpanan Lebaran',
      note: 'Rincian simpanan lebaran',
      amount: toMoney(snapshot.savingsLebaran),
    },
    {
      label: `Sisa Piutang Pinjaman (${activeLoans} berkas)`,
      note:
        toMoney(snapshot.totalSisaKliringReceivable) > 0
          ? `Saldo pokok pinjaman aktif (termasuk Sisa Kliring Rp ${toMoney(
              snapshot.totalSisaKliringReceivable
            ).toLocaleString('id-ID')})`
          : 'Saldo pokok pinjaman aktif',
      amount: toMoney(snapshot.totalLoanReceivable),
    },
    {
      label: 'Sisa Piutang Bon Toko',
      note: 'Tagihan kredit toko belum terbayar',
      amount: toMoney(snapshot.totalStoreCreditReceivable),
    },
    ...(balance.totalFailedDebitReceivable > 0
      ? [
          {
            label: 'Sisa Piutang Gagal Debet (Talangan)',
            note: 'Tagihan talangan gagal debet gaji',
            amount: balance.totalFailedDebitReceivable,
          },
        ]
      : []),
    {
      label: 'Valuasi Persediaan Barang',
      note: 'Nilai stok aktif berdasarkan harga modal (HPP)',
      amount: toMoney(snapshot.inventoryValuation),
    },
    {
      label: 'TOTAL AKTIVA (Harta Lancar)',
      note: 'Kas + Piutang Pinjaman + Bon Toko + Persediaan',
      amount: balance.totalAssets,
      bold: true,
      fill: TOTAL_ROW_FILL,
    },
    {
      label: 'Hutang Dagang Supplier',
      note: 'Pembelian stok tempo / belum lunas',
      amount: balance.unpaidSupplierDebt,
    },
    ...(balance.shuAccruedPayable > 0
      ? [
          {
            label: 'Titipan SHU Belum Diambil',
            note: 'Hak SHU eks-anggota belum dicairkan dari tutup buku RAT',
            amount: balance.shuAccruedPayable,
          },
        ]
      : []),
    {
      label: 'Subtotal Kewajiban / Hutang',
      note:
        balance.shuAccruedPayable > 0
          ? 'Simpanan Anggota + Hutang Supplier + Titipan SHU Belum Diambil'
          : 'Simpanan Anggota + Hutang Dagang Supplier',
      amount: balance.totalLiabilities,
      bold: true,
    },
    {
      label: 'Modal Awal & Cadangan Koperasi',
      note: 'Cut-off kas & stok awal + cadangan koperasi',
      amount: balance.initialCapitalAndReserves,
    },
    {
      label: 'SHU Tahun Berjalan (YTD)',
      note: `Akumulasi Jan–${monthName} ${snapshot.fiscalYear} (belum dibagi)`,
      amount: balance.ytdNetShu,
    },
    {
      label: 'Subtotal Modal & Ekuitas Koperasi',
      note: 'Modal Awal & Cadangan + SHU Tahun Berjalan',
      amount: balance.totalEquity,
      bold: true,
    },
    {
      label: 'TOTAL PASSIVA (Kewajiban + Ekuitas)',
      note: 'Kewajiban / Hutang + Modal & Ekuitas',
      amount: balance.totalPassiva,
      bold: true,
      fill: TOTAL_ROW_FILL,
    },
    {
      label: 'Status Neraca Akhir Bulan',
      note: 'Aktiva = Passiva',
      amount: balance.isBalanced ? 'BALANCE 100%' : 'TIDAK SEIMBANG',
      isText: true,
      bold: true,
      fill: HIGHLIGHT_ROW_FILL,
    },
  ];

  for (const item of balanceSheetRows) {
    const row = ws.addRow([item.label, item.note, item.amount]);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10, bold: Boolean(item.bold) };
    row.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(3).alignment = { horizontal: 'right', vertical: 'middle' };
    if (!item.isText) {
      row.getCell(3).numFmt = '#,##0';
    }
    if (item.fill) {
      for (let col = 1; col <= 3; col++) {
        row.getCell(col).fill = item.fill;
      }
    }
    applyRowBorders(row, 3);
  }

  ws.addRow([]);

  // Tabel II: Kinerja Usaha & SHU Sementara
  const sec2Row = ws.addRow([
    `II. KINERJA USAHA & SHU SEMENTARA (${monthName.toUpperCase()} vs AKUMULASI JAN–${monthName.toUpperCase()} ${snapshot.fiscalYear})`,
  ]);
  ws.mergeCells(sec2Row.number, 1, sec2Row.number, 3);
  sec2Row.height = 22;
  sec2Row.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
  sec2Row.alignment = { horizontal: 'left', vertical: 'middle' };

  const tbl2Header = ws.addRow([
    'Komponen',
    `Bulan ${monthName}`,
    `Akumulasi YTD Jan–${monthName}`,
  ]);
  styleTableHeaderRow(tbl2Header, 3);

  const performanceRows: Array<{
    label: string;
    monthly: number;
    ytd: number;
    bold?: boolean;
    fill?: ExcelJSType.Fill;
  }> = [
    {
      label: 'Omzet Penjualan POS',
      monthly: toMoney(snapshot.monthlyRevenue),
      ytd: toMoney(snapshot.ytdRevenue),
    },
    {
      label: 'HPP / Harga Modal',
      monthly: toMoney(snapshot.monthlyCogs),
      ytd: toMoney(snapshot.ytdCogs),
    },
    {
      label: 'Laba Kotor',
      monthly: toMoney(snapshot.monthlyGrossProfit),
      ytd: toMoney(snapshot.ytdGrossProfit),
      bold: true,
      fill: HIGHLIGHT_ROW_FILL,
    },
    {
      label: 'Realisasi Margin Pembiayaan',
      monthly: toMoney(snapshot.monthlyFinancingMargin),
      ytd: toMoney(snapshot.ytdFinancingMargin),
    },
    {
      label: 'Koreksi Stock Opname',
      monthly: toMoney(snapshot.monthlyOpnameImpact),
      ytd: toMoney(snapshot.ytdOpnameImpact),
    },
    {
      label: 'Beban Operasional',
      monthly: toMoney(snapshot.monthlyOpex),
      ytd: toMoney(snapshot.ytdOpex),
    },
    {
      label: 'SHU / Laba Bersih Sementara',
      monthly: toMoney(snapshot.monthlyNetShu),
      ytd: toMoney(snapshot.ytdNetShu),
      bold: true,
      fill: TOTAL_ROW_FILL,
    },
  ];

  for (const item of performanceRows) {
    const row = ws.addRow([item.label, item.monthly, item.ytd]);
    row.height = 20;
    row.font = { name: 'Calibri', size: 10, bold: Boolean(item.bold) };
    row.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(2).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(2).numFmt = '#,##0';
    row.getCell(3).alignment = { horizontal: 'right', vertical: 'middle' };
    row.getCell(3).numFmt = '#,##0';
    if (item.fill) {
      for (let col = 1; col <= 3; col++) {
        row.getCell(col).fill = item.fill;
      }
    }
    applyRowBorders(row, 3);
  }

  ws.addRow([]);

  // Bagian III: Catatan Evaluasi Rapat Pengurus
  const sec3Row = ws.addRow(['III. CATATAN EVALUASI RAPAT PENGURUS']);
  ws.mergeCells(sec3Row.number, 1, sec3Row.number, 3);
  sec3Row.height = 22;
  sec3Row.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF0F172A' } };
  sec3Row.alignment = { horizontal: 'left', vertical: 'middle' };

  const notesRow = ws.addRow([effectiveNotes]);
  ws.mergeCells(notesRow.number, 1, notesRow.number, 3);
  const estimatedLines = Math.max(2, Math.ceil(effectiveNotes.length / 90));
  notesRow.height = Math.max(32, estimatedLines * 16);
  notesRow.getCell(1).font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
  notesRow.getCell(1).alignment = { horizontal: 'left', vertical: 'top', wrapText: true };
  applyRowBorders(notesRow, 3);

  const disclaimerRow = ws.addRow([
    'Catatan: Rekap ini bersifat Soft Archive. SHU tetap terakumulasi tanpa pembagian & tanpa reset saldo hingga RAT akhir tahun.',
  ]);
  ws.mergeCells(disclaimerRow.number, 1, disclaimerRow.number, 3);
  disclaimerRow.height = 18;
  disclaimerRow.font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
  disclaimerRow.alignment = { horizontal: 'left', vertical: 'middle' };
}

function sumRangeOrZero(
  colLetter: string,
  firstDataRow: number,
  lastDataRow: number,
  rowCount: number,
  result: number
): ExcelJSType.CellFormulaValue | number {
  return rowCount > 0
    ? { formula: `SUM(${colLetter}${firstDataRow}:${colLetter}${lastDataRow})`, result }
    : 0;
}

function createMemberDetailWorksheet(
  wb: ExcelJSType.Workbook,
  params: {
    sheetName: string;
    title: string;
    subtitle: string;
    headers: readonly string[];
    widths: number[];
  }
): { ws: ExcelJSType.Worksheet; headerRowNumber: number; colCount: number } {
  const headerRowNumber = 4;
  const colCount = params.headers.length;

  const ws = wb.addWorksheet(params.sheetName, {
    views: [{ state: 'frozen', ySplit: headerRowNumber, showGridLines: true }],
  });

  ws.columns = params.widths.map((width) => ({ width }));

  const titleRow = ws.addRow([params.title]);
  ws.mergeCells(titleRow.number, 1, titleRow.number, colCount);
  titleRow.height = 24;
  titleRow.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'left', vertical: 'middle' };

  const subtitleRow = ws.addRow([params.subtitle]);
  ws.mergeCells(subtitleRow.number, 1, subtitleRow.number, colCount);
  subtitleRow.height = 18;
  subtitleRow.font = { name: 'Calibri', size: 9.5, color: { argb: 'FF475569' } };
  subtitleRow.alignment = { horizontal: 'left', vertical: 'middle' };

  ws.addRow([]);

  const headerRow = ws.addRow([...params.headers]);
  styleTableHeaderRow(headerRow, colCount);
  headerRow.height = 26;

  return { ws, headerRowNumber, colCount };
}

function formatCommonMemberColumns(
  row: ExcelJSType.Row,
  memberStatus: MonthlyMemberSummaryStatus
): void {
  row.height = 20;
  row.font = { name: 'Calibri', size: 10 };

  row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  row.getCell(1).numFmt = '#,##0';
  row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' };
  row.getCell(2).numFmt = '@';
  row.getCell(3).alignment = { horizontal: 'center', vertical: 'middle' };
  row.getCell(3).numFmt = '@';
  row.getCell(4).alignment = { horizontal: 'left', vertical: 'middle' };
  row.getCell(5).alignment = { horizontal: 'left', vertical: 'middle' };
  row.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };
  if (memberStatus === 'RESIGNED_DEBT') {
    row.getCell(6).font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: 'FF6D28D9' },
    };
  } else if (memberStatus === 'RESIGNED') {
    row.getCell(6).font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: { argb: 'FFB45309' },
    };
  }
}

function buildSavingsSheet(
  wb: ExcelJSType.Workbook,
  params: {
    snapshot: MonthlyClosingSnapshot;
    memberRows: MonthlyMemberSummaryRow[];
    namaKoperasi: string;
    monthName: string;
    statusLabel: string;
  }
): void {
  const { snapshot, memberRows, namaKoperasi, monthName, statusLabel } = params;
  const savingsRows = memberRows.filter(
    (r) => toMoney(r.closingSavingsTotal) > 0
  );

  const { ws, headerRowNumber, colCount } = createMemberDetailWorksheet(wb, {
    sheetName: MONTHLY_CLOSING_SHEET_SAVINGS,
    title: 'POSISI SIMPANAN ANGGOTA (SALDO > 0)',
    subtitle: `${namaKoperasi.toUpperCase()} — Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate} | Status: ${statusLabel} | Total: ${savingsRows.length} Anggota`,
    headers: SAVINGS_SUMMARY_EXCEL_HEADERS,
    widths: [6, 16, 16, 30, 22, 18, 16, 16, 16, 16, 18],
  });

  const totals = {
    pokok: 0,
    wajib: 0,
    belanja: 0,
    lebaran: 0,
    savingsTotal: 0,
  };

  const firstDataRow = headerRowNumber + 1;

  savingsRows.forEach((member, idx) => {
    const rowNum = firstDataRow + idx;
    const pokok = toMoney(member.closingPokok);
    const wajib = toMoney(member.closingWajib);
    const belanja = toMoney(member.closingBelanja);
    const lebaran = toMoney(member.closingLebaran);
    const savingsTotal = pokok + wajib + belanja + lebaran;

    totals.pokok += pokok;
    totals.wajib += wajib;
    totals.belanja += belanja;
    totals.lebaran += lebaran;
    totals.savingsTotal += savingsTotal;

    const noRef = member.nomorReferensi?.trim() || '-';
    const nrp = String(member.memberNrp || '');
    const name = String(member.memberName || '');
    const satker = member.satker?.trim() || '-';
    const status = normalizeMemberSummaryStatus(member.memberStatus);
    const statusText = formatMonthlyMemberStatusLabel(status, 'ui');

    const row = ws.addRow([
      idx + 1,
      noRef,
      nrp,
      name,
      satker,
      statusText,
      pokok,
      wajib,
      belanja,
      lebaran,
      { formula: `SUM(G${rowNum}:J${rowNum})`, result: savingsTotal },
    ]);

    formatCommonMemberColumns(row, status);

    for (let col = 7; col <= colCount; col++) {
      const cell = row.getCell(col);
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      cell.numFmt = '#,##0';
    }
    row.getCell(11).font = { name: 'Calibri', size: 10, bold: true };

    applyRowBorders(row, colCount);
  });

  const lastDataRow = firstDataRow + savingsRows.length - 1;
  const totalRow = ws.addRow([
    'TOTAL SIMPANAN',
    '',
    '',
    '',
    '',
    `${savingsRows.length} Angg.`,
    sumRangeOrZero('G', firstDataRow, lastDataRow, savingsRows.length, totals.pokok),
    sumRangeOrZero('H', firstDataRow, lastDataRow, savingsRows.length, totals.wajib),
    sumRangeOrZero('I', firstDataRow, lastDataRow, savingsRows.length, totals.belanja),
    sumRangeOrZero('J', firstDataRow, lastDataRow, savingsRows.length, totals.lebaran),
    sumRangeOrZero('K', firstDataRow, lastDataRow, savingsRows.length, totals.savingsTotal),
  ]);

  ws.mergeCells(totalRow.number, 1, totalRow.number, 5);
  totalRow.height = 22;
  totalRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF065F46' } };
  totalRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' };
  totalRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };

  for (let col = 1; col <= colCount; col++) {
    const cell = totalRow.getCell(col);
    cell.fill = SAVINGS_TOTAL_FILL;
    if (col >= 7) {
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      cell.numFmt = '#,##0';
    }
  }
  applyRowBorders(totalRow, colCount, TOTAL_BORDER);
}

function buildReceivablesSheet(
  wb: ExcelJSType.Workbook,
  params: {
    snapshot: MonthlyClosingSnapshot;
    memberRows: MonthlyMemberSummaryRow[];
    namaKoperasi: string;
    monthName: string;
    statusLabel: string;
  }
): void {
  const { snapshot, memberRows, namaKoperasi, monthName, statusLabel } = params;
  const receivablesRows = memberRows.filter((r) => {
    const total =
      resolveEffectiveClosingLoan(r) +
      toMoney(r.closingStoreCredit) +
      toMoney(r.closingFailedDebit);
    return total > 0;
  });

  const { ws, headerRowNumber, colCount } = createMemberDetailWorksheet(wb, {
    sheetName: MONTHLY_CLOSING_SHEET_RECEIVABLES,
    title: 'POSISI PINJAMAN, BON TOKO, & GAGAL DEBET ANGGOTA (SALDO > 0)',
    subtitle: `${namaKoperasi.toUpperCase()} — Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate} | Status: ${statusLabel} | Total: ${receivablesRows.length} Anggota`,
    headers: RECEIVABLES_SUMMARY_EXCEL_HEADERS,
    widths: [6, 16, 16, 30, 22, 18, 18, 18, 20, 18, 36],
  });

  const totals = {
    loan: 0,
    storeCredit: 0,
    failedDebit: 0,
    totalObligation: 0,
  };

  const firstDataRow = headerRowNumber + 1;

  receivablesRows.forEach((member, idx) => {
    const rowNum = firstDataRow + idx;
    const loan = resolveEffectiveClosingLoan(member);
    const storeCredit = toMoney(member.closingStoreCredit);
    const failedDebit = toMoney(member.closingFailedDebit);
    const totalObligation = loan + storeCredit + failedDebit;

    totals.loan += loan;
    totals.storeCredit += storeCredit;
    totals.failedDebit += failedDebit;
    totals.totalObligation += totalObligation;

    const noRef = member.nomorReferensi?.trim() || '-';
    const nrp = String(member.memberNrp || '');
    const name = String(member.memberName || '');
    const satker = member.satker?.trim() || '-';
    const status = normalizeMemberSummaryStatus(member.memberStatus);
    const statusText = formatMonthlyMemberStatusLabel(status, 'ui');
    const displayTypes = resolveDisplayLoanTypes(member);
    const loanTypesText =
      displayTypes.length > 0
        ? displayTypes
            .map((lt) => `${lt.typeName}: Rp ${toMoney(lt.remaining).toLocaleString('id-ID')}`)
            .join(' | ')
        : '-';

    const row = ws.addRow([
      idx + 1,
      noRef,
      nrp,
      name,
      satker,
      statusText,
      loan,
      storeCredit,
      failedDebit,
      { formula: `SUM(G${rowNum}:I${rowNum})`, result: totalObligation },
      loanTypesText,
    ]);

    formatCommonMemberColumns(row, status);

    for (let col = 7; col <= 10; col++) {
      const cell = row.getCell(col);
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      cell.numFmt = '#,##0';
    }
    row.getCell(10).font = { name: 'Calibri', size: 10, bold: true };
    row.getCell(11).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };

    applyRowBorders(row, colCount);
  });

  const lastDataRow = firstDataRow + receivablesRows.length - 1;
  const totalRow = ws.addRow([
    'TOTAL KEWAJIBAN',
    '',
    '',
    '',
    '',
    `${receivablesRows.length} Angg.`,
    sumRangeOrZero('G', firstDataRow, lastDataRow, receivablesRows.length, totals.loan),
    sumRangeOrZero('H', firstDataRow, lastDataRow, receivablesRows.length, totals.storeCredit),
    sumRangeOrZero('I', firstDataRow, lastDataRow, receivablesRows.length, totals.failedDebit),
    sumRangeOrZero('J', firstDataRow, lastDataRow, receivablesRows.length, totals.totalObligation),
    '',
  ]);

  ws.mergeCells(totalRow.number, 1, totalRow.number, 5);
  totalRow.height = 22;
  totalRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF78350F' } };
  totalRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' };
  totalRow.getCell(6).alignment = { horizontal: 'center', vertical: 'middle' };

  for (let col = 1; col <= colCount; col++) {
    const cell = totalRow.getCell(col);
    cell.fill = RECEIVABLES_TOTAL_FILL;
    if (col >= 7 && col <= 10) {
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      cell.numFmt = '#,##0';
    }
  }
  applyRowBorders(totalRow, colCount, TOTAL_BORDER);
}

/**
 * Mengekspor Rekap Akhir Bulan menjadi workbook Excel (.xlsx) 3 sheet:
 * 1. Ringkasan Neraca & SHU
 * 2. Posisi Simpanan Anggota (Saldo > 0)
 * 3. Pinjaman, Bon & Gagal Debet (Saldo > 0)
 * via dynamic import exceljs.
 */
export async function exportMonthlyClosingExcel(
  params: ExportMonthlyClosingExcelParams
): Promise<ExcelJSType.Workbook> {
  const {
    snapshot,
    record,
    memberSummaries,
    profile,
    minutesNumber,
    meetingDate,
    attendees,
    evaluationNotes,
    autoSave = true,
  } = params;

  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const namaKoperasi =
    profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  const alamat = profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;
  const monthName = getMonthNameId(snapshot.periodMonth);
  const statusLabel = record
    ? 'DISAHKAN (SOFT ARCHIVE)'
    : 'DRAFT PRATINJAU';
  const effectiveMinutesNo = minutesNumber ?? record?.minutes_number ?? '-';
  const effectiveMeetingDate = meetingDate ?? record?.meeting_date ?? '-';
  const effectiveAttendees = attendees ?? record?.attendees ?? '-';
  const effectiveNotes =
    evaluationNotes ??
    record?.evaluation_notes ??
    'Tidak ada catatan tambahan rapat evaluasi bulanan.';

  buildSummarySheet(wb, {
    snapshot,
    namaKoperasi,
    alamat,
    telepon,
    monthName,
    statusLabel,
    effectiveMinutesNo,
    effectiveMeetingDate,
    effectiveAttendees,
    effectiveNotes,
  });

  const rows = memberSummaries ?? snapshot.memberSummaries ?? [];
  buildSavingsSheet(wb, {
    snapshot,
    memberRows: rows,
    namaKoperasi,
    monthName,
    statusLabel,
  });
  buildReceivablesSheet(wb, {
    snapshot,
    memberRows: rows,
    namaKoperasi,
    monthName,
    statusLabel,
  });

  if (autoSave !== false) {
    const mm = String(snapshot.periodMonth).padStart(2, '0');
    await triggerWorkbookDownload(
      wb,
      `Rekap-Akhir-Bulan-${snapshot.fiscalYear}-${mm}.xlsx`
    );
  }

  return wb;
}
