import type ExcelJSType from 'exceljs';

export const FINANCIAL_REPORT_SHEET_NERACA = 'Neraca Seimbang';
export const FINANCIAL_REPORT_SHEET_CASHFLOW = 'Arus Kas';
export const FINANCIAL_REPORT_SHEET_SHU = 'Estimasi SHU';

export interface BalancedNeracaSummary {
  // Sisi Aktiva
  netCashBalance: number;
  totalLoanReceivable: number;
  totalStoreCreditReceivable: number;
  totalInventoryValue: number;
  stockedProductCount: number;
  totalAktiva: number;
  // Sisi Passiva
  totalMemberSavings: number;
  unpaidSupplierDebt: number;
  shuAccruedPayable?: number;
  totalLiabilities: number;
  initialCapitalAndReserves: number;
  currentPeriodNetShu: number;
  totalEquity: number;
  totalPassiva: number;
  isBalanced: boolean;
}

export interface FinancialReportShuExportData {
  grossSales: number;
  cogs: number;
  grossProfit: number;
  goodsFinancingMargin: number;
  opnameNetImpact?: number;
  opex: number;
  estimatedShu: number;
  marginPerKategori: Array<{
    kategori: string;
    omzet: number;
    hpp: number;
    laba_kotor: number;
    gross_margin_pct: number;
  }>;
  shuReferenceRows?: Array<{
    transactionDate: string;
    referenceNumber: string;
    paymentMethodLabel: string;
    memberNrp?: string | null;
    memberName: string;
    omzet: number;
    hpp: number;
    grossProfit: number;
    marginPercent: number;
  }>;
}

export interface ExportFinancialReportExcelParams {
  startDate: string;
  endDate: string;
  balancedNeraca: BalancedNeracaSummary;
  cashFlowRows?: Array<Array<string | number>>;
  shuData?: FinancialReportShuExportData | null;
  autoSave?: boolean;
}

const CURRENCY_NUM_FMT = 'Rp #,##0;-Rp #,##0;Rp 0';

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

const SUBHEADER_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const BALANCED_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFECFDF5' },
};

const UNBALANCED_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFF1F2' },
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

export function formatDateDdMmYyyy(dateStr: string): string {
  const match = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(dateStr || '');
  return `${match[3]}/${match[2]}/${match[1]}`;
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

function buildNeracaSeimbangSheet(
  wb: ExcelJSType.Workbook,
  params: {
    startDate: string;
    endDate: string;
    balancedNeraca: BalancedNeracaSummary;
  }
): void {
  const { startDate, endDate, balancedNeraca } = params;
  const ws = wb.addWorksheet(FINANCIAL_REPORT_SHEET_NERACA, {
    views: [{ showGridLines: true }],
  });

  ws.columns = [
    { width: 38 },
    { width: 22 },
    { width: 4 },
    { width: 40 },
    { width: 22 },
  ];

  // Row 1: Title
  const titleRow = ws.addRow(['NERACA POSISI KEUANGAN LANCAR (AKTIVA = PASSIVA)']);
  ws.mergeCells('A1:E1');
  titleRow.height = 26;
  titleRow.font = { name: 'Calibri', size: 12, bold: true, color: { argb: 'FF0F172A' } };
  titleRow.alignment = { horizontal: 'center', vertical: 'middle' };
  for (let col = 1; col <= 5; col++) {
    const cell = titleRow.getCell(col);
    cell.fill = TOTAL_ROW_FILL;
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
    };
  }

  // Row 2: Subtitle
  const subRow = ws.addRow([
    `Per Tanggal Akhir Periode: ${formatDateDdMmYyyy(endDate)} (Periode Laporan: ${startDate} s/d ${endDate})`,
  ]);
  ws.mergeCells('A2:E2');
  subRow.height = 19;
  subRow.font = { name: 'Calibri', size: 9.5, italic: true, color: { argb: 'FF475569' } };
  subRow.alignment = { horizontal: 'center', vertical: 'middle' };

  // Row 3: Blank spacer
  ws.addRow([]);

  // Row 4: Table Header
  const headerRow = ws.addRow([
    'SISI AKTIVA (HARTA LANCAR)',
    'NOMINAL (RP)',
    '',
    'SISI PASSIVA (KEWAJIBAN & MODAL)',
    'NOMINAL (RP)',
  ]);
  headerRow.height = 24;
  for (const col of [1, 2, 4, 5]) {
    const cell = headerRow.getCell(col);
    cell.fill = HEADER_FILL;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = {
      horizontal: col === 2 || col === 5 ? 'right' : 'left',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = HEADER_BORDER;
  }

  const skuCount = Math.max(0, Math.round(Number(balancedNeraca.stockedProductCount) || 0));
  const netCashBalance = toMoney(balancedNeraca.netCashBalance);
  const totalLoanReceivable = toMoney(balancedNeraca.totalLoanReceivable);
  const totalStoreCreditReceivable = toMoney(balancedNeraca.totalStoreCreditReceivable);
  const totalInventoryValue = toMoney(balancedNeraca.totalInventoryValue);
  const totalAktiva = toMoney(balancedNeraca.totalAktiva);

  const totalMemberSavings = toMoney(balancedNeraca.totalMemberSavings);
  const unpaidSupplierDebt = toMoney(balancedNeraca.unpaidSupplierDebt);
  const shuAccruedPayable = Math.max(0, toMoney(balancedNeraca.shuAccruedPayable));
  const initialCapitalAndReserves = toMoney(balancedNeraca.initialCapitalAndReserves);
  const currentPeriodNetShu = toMoney(balancedNeraca.currentPeriodNetShu);
  const totalPassiva = toMoney(balancedNeraca.totalPassiva);

  const aktivaItems: Array<{ label: string; amount: number }> = [
    { label: 'Kas Bersih Brankas', amount: netCashBalance },
    { label: 'Piutang Pinjaman Anggota', amount: totalLoanReceivable },
    { label: 'Piutang Bon Toko', amount: totalStoreCreditReceivable },
    { label: `Persediaan Stok Barang (${skuCount} SKU)`, amount: totalInventoryValue },
  ];

  type PassivaItem =
    | { kind: 'subheader'; label: string }
    | { kind: 'item'; group: 'liability' | 'equity'; label: string; amount: number };

  const passivaItems: PassivaItem[] = [
    { kind: 'subheader', label: 'A. Kewajiban / Hutang' },
    {
      kind: 'item',
      group: 'liability',
      label: '  • Kewajiban Simpanan Anggota',
      amount: totalMemberSavings,
    },
    {
      kind: 'item',
      group: 'liability',
      label: '  • Hutang Dagang Supplier',
      amount: unpaidSupplierDebt,
    },
    ...(shuAccruedPayable > 0
      ? [
          {
            kind: 'item' as const,
            group: 'liability' as const,
            label: '  • Titipan SHU Belum Diambil',
            amount: shuAccruedPayable,
          },
        ]
      : []),
    { kind: 'subheader', label: 'B. Modal & Ekuitas Koperasi' },
    {
      kind: 'item',
      group: 'equity',
      label: '  • Modal Awal & Cadangan Koperasi',
      amount: initialCapitalAndReserves,
    },
    {
      kind: 'item',
      group: 'equity',
      label: '  • SHU Tahun Berjalan',
      amount: currentPeriodNetShu,
    },
  ];

  const firstDataRow = 5;
  const dataRowCount = Math.max(aktivaItems.length, passivaItems.length);
  for (let i = 0; i < dataRowCount; i++) {
    const aktiva = aktivaItems[i];
    const passiva = passivaItems[i];
    const row = ws.addRow([
      aktiva ? aktiva.label : '',
      aktiva ? aktiva.amount : '',
      '',
      passiva ? passiva.label : '',
      passiva && passiva.kind === 'item' ? passiva.amount : '',
    ]);
    row.height = 20;
    for (const col of [1, 2, 4, 5]) {
      const cell = row.getCell(col);
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      cell.alignment = {
        horizontal: col === 2 || col === 5 ? 'right' : 'left',
        vertical: 'middle',
      };
      cell.border = DATA_BORDER;
    }
    if (passiva?.kind === 'subheader') {
      row.getCell(4).font = {
        name: 'Calibri',
        size: 10,
        bold: true,
        color: { argb: 'FF0F172A' },
      };
      row.getCell(4).fill = SUBHEADER_FILL;
      row.getCell(5).fill = SUBHEADER_FILL;
    }
    if (aktiva) {
      row.getCell(2).numFmt = CURRENCY_NUM_FMT;
    }
    if (passiva?.kind === 'item') {
      row.getCell(5).numFmt = CURRENCY_NUM_FMT;
    }
  }

  const aktivaEndRow = firstDataRow + aktivaItems.length - 1;
  const liabilityFirstRow =
    firstDataRow + passivaItems.findIndex((p) => p.kind === 'item' && p.group === 'liability');
  const liabilityLastRow =
    firstDataRow +
    passivaItems.reduce(
      (lastIdx, p, idx) => (p.kind === 'item' && p.group === 'liability' ? idx : lastIdx),
      -1
    );
  const equityFirstRow =
    firstDataRow + passivaItems.findIndex((p) => p.kind === 'item' && p.group === 'equity');
  const equityLastRow =
    firstDataRow +
    passivaItems.reduce(
      (lastIdx, p, idx) => (p.kind === 'item' && p.group === 'equity' ? idx : lastIdx),
      -1
    );

  // Totals row with dynamic Excel formulas
  const totalRow = ws.addRow([
    'TOTAL AKTIVA',
    { formula: `SUM(B${firstDataRow}:B${aktivaEndRow})`, result: totalAktiva },
    '',
    'TOTAL PASSIVA',
    {
      formula: `SUM(E${liabilityFirstRow}:E${liabilityLastRow},E${equityFirstRow}:E${equityLastRow})`,
      result: totalPassiva,
    },
  ]);
  totalRow.height = 22;
  for (const col of [1, 2, 4, 5]) {
    const cell = totalRow.getCell(col);
    cell.fill = TOTAL_ROW_FILL;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    cell.alignment = {
      horizontal: col === 2 || col === 5 ? 'right' : 'left',
      vertical: 'middle',
    };
    cell.border = TOTAL_BORDER;
  }
  totalRow.getCell(2).numFmt = CURRENCY_NUM_FMT;
  totalRow.getCell(5).numFmt = CURRENCY_NUM_FMT;

  // Blank spacer
  ws.addRow([]);

  // Balance check row
  const totalRowNum = totalRow.number;
  const isBalanced = Math.round(totalAktiva) === Math.round(totalPassiva);
  const statusResult = isBalanced ? 'BALANCE (AKTIVA = PASSIVA)' : 'SELISIH';
  const statusRow = ws.addRow([
    'Status Keseimbangan Neraca',
    {
      formula: `IF(ROUND(B${totalRowNum},0)=ROUND(E${totalRowNum},0),"BALANCE (AKTIVA = PASSIVA)","SELISIH")`,
      result: statusResult,
    },
  ]);
  const statusRowNum = statusRow.number;
  ws.mergeCells(`B${statusRowNum}:E${statusRowNum}`);
  statusRow.height = 22;
  statusRow.getCell(1).font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FF334155' } };
  statusRow.getCell(1).alignment = { horizontal: 'left', vertical: 'middle' };
  statusRow.getCell(1).border = DATA_BORDER;

  const statusFill = isBalanced ? BALANCED_FILL : UNBALANCED_FILL;
  const statusColor = isBalanced ? 'FF065F46' : 'FF9F1239';
  for (let col = 2; col <= 5; col++) {
    const cell = statusRow.getCell(col);
    cell.fill = statusFill;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: statusColor } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = DATA_BORDER;
  }
}

function buildCashFlowSheet(
  wb: ExcelJSType.Workbook,
  cashFlowRows: Array<Array<string | number>>
): void {
  const ws = wb.addWorksheet(FINANCIAL_REPORT_SHEET_CASHFLOW, {
    views: [{ showGridLines: true }],
  });
  ws.columns = [
    { width: 14 },
    { width: 22 },
    { width: 42 },
    { width: 24 },
    { width: 16 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
  ];
  for (const row of cashFlowRows) {
    const addedRow = ws.addRow(row);
    if (typeof row[2] === 'string' && row[2].startsWith('↳ ')) {
      addedRow.height = 19;
      for (let col = 1; col <= 8; col++) {
        const cell = addedRow.getCell(col);
        cell.fill = SUBHEADER_FILL;
        cell.font = {
          name: 'Calibri',
          size: 9.5,
          italic: true,
          color: { argb: 'FF475569' },
        };
        cell.border = DATA_BORDER;
      }
    }
  }
}

function buildShuSheet(
  wb: ExcelJSType.Workbook,
  startDate: string,
  endDate: string,
  shuData: FinancialReportShuExportData
): void {
  const wsShu = wb.addWorksheet(FINANCIAL_REPORT_SHEET_SHU, {
    views: [{ showGridLines: true }],
  });
  wsShu.columns = [
    { width: 14 },
    { width: 22 },
    { width: 24 },
    { width: 32 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 14 },
  ];

  wsShu.addRow(['LAPORAN ESTIMASI SHU SIMKOP']);
  wsShu.addRow([`Periode: ${startDate} s/d ${endDate}`]);
  wsShu.addRow([]);
  wsShu.addRow(['Komponen', 'Jumlah (Rp)']);
  wsShu.addRow(['Total Omzet Penjualan', shuData.grossSales]);
  wsShu.addRow(['HPP / Modal Barang', shuData.cogs]);
  wsShu.addRow(['Laba Kotor', shuData.grossProfit]);
  wsShu.addRow(['Pendapatan Margin Pembiayaan Barang', shuData.goodsFinancingMargin]);
  wsShu.addRow(['Koreksi Selisih Stock Opname (Net HPP)', shuData.opnameNetImpact ?? 0]);
  wsShu.addRow(['Beban Operasional', shuData.opex]);
  wsShu.addRow(['Estimasi SHU Bersih', shuData.estimatedShu]);
  wsShu.addRow([]);

  if (shuData.shuReferenceRows) {
    wsShu.addRow([
      'Tanggal',
      'No. Referensi',
      'Sumber / Metode',
      'Anggota / Pembeli',
      'Omzet (Rp)',
      'HPP / Modal (Rp)',
      'Laba Kotor (Rp)',
      'Margin %',
    ]);
    let exportOmzet = 0;
    let exportHpp = 0;
    let exportProfit = 0;
    for (const row of shuData.shuReferenceRows) {
      const buyer = row.memberNrp ? `${row.memberNrp} - ${row.memberName}` : row.memberName;
      wsShu.addRow([
        row.transactionDate,
        row.referenceNumber,
        row.paymentMethodLabel,
        buyer,
        row.omzet,
        row.hpp,
        row.grossProfit,
        row.marginPercent.toFixed(1) + '%',
      ]);
      exportOmzet += row.omzet;
      exportHpp += row.hpp;
      exportProfit += row.grossProfit;
    }
    const exportMarginPct = exportOmzet > 0 ? (exportProfit / exportOmzet) * 100 : 0;
    wsShu.addRow([
      '',
      '',
      '',
      'TOTAL',
      exportOmzet,
      exportHpp,
      exportProfit,
      exportMarginPct.toFixed(1) + '%',
    ]);
  } else {
    wsShu.addRow(['Kategori Produk', 'Omzet', 'HPP', 'Laba Kotor', 'Gross Margin %']);
    for (const m of shuData.marginPerKategori) {
      wsShu.addRow([m.kategori, m.omzet, m.hpp, m.laba_kotor, m.gross_margin_pct.toFixed(1) + '%']);
    }
  }
}

/**
 * Mengekspor Laporan Keuangan Terpadu (/admin/laporan-keuangan) ke file Excel (.xlsx)
 * lengkap dengan sheet khusus "Neraca Seimbang" dua kolom (Aktiva = Passiva) dan rumus dinamis.
 */
export async function exportFinancialReportExcel({
  startDate,
  endDate,
  balancedNeraca,
  cashFlowRows,
  shuData,
  autoSave = true,
}: ExportFinancialReportExcelParams): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  buildNeracaSeimbangSheet(wb, { startDate, endDate, balancedNeraca });

  if (cashFlowRows && cashFlowRows.length > 0) {
    buildCashFlowSheet(wb, cashFlowRows);
  }

  if (shuData) {
    buildShuSheet(wb, startDate, endDate, shuData);
  }

  if (autoSave) {
    await triggerWorkbookDownload(wb, `Laporan-Keuangan-SIMKOP-${endDate}.xlsx`);
  }

  return wb;
}
