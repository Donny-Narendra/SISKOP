import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../services/settingsService';
import {
  formatDateDdMmYyyy,
  type BalancedNeracaSummary,
  type FinancialReportShuExportData,
} from './financialReportExcelExporter';

export interface FinancialReportCashFlowPdfSummary {
  openingBalance: number;
  inflowTotal: number;
  outflowTotal: number;
  closingBalance: number;
}

export interface FinancialReportCashFlowPdfRow {
  tanggal: string;
  referensi: string;
  deskripsi: string;
  kategori: string;
  kas_masuk: number;
  kas_keluar: number;
  saldo_berjalan: number;
  isCounterpart?: boolean;
  counterpartSide?: 'DEBET' | 'KREDIT';
}

export interface ExportFinancialReportPdfParams {
  startDate: string;
  endDate: string;
  unitLabel?: string;
  balancedNeraca: BalancedNeracaSummary;
  cashFlowSummary?: FinancialReportCashFlowPdfSummary | null;
  cashFlowTransactions?: FinancialReportCashFlowPdfRow[];
  showJournalPairs?: boolean;
  shuData?: FinancialReportShuExportData | null;
  profile?: Partial<KoperasiProfile>;
  autoSave?: boolean;
}

const formatRp = (n: number): string =>
  'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

const formatRpSigned = (n: number): string => {
  const rounded = Math.round(Number(n) || 0);
  if (rounded < 0) {
    return `- Rp ${Math.abs(rounded).toLocaleString('id-ID')}`;
  }
  return `Rp ${rounded.toLocaleString('id-ID')}`;
};

function getLastAutoTableY(doc: jsPDF, fallbackY: number): number {
  const lastY = (doc as any)?.lastAutoTable?.finalY;
  return typeof lastY === 'number' && Number.isFinite(lastY) ? lastY : fallbackY;
}

/**
 * Mencetak Laporan Keuangan Terpadu (/admin/laporan-keuangan) ke PDF (.pdf)
 * dengan tabel Neraca Seimbang 4 kolom sejajar (Sisi Aktiva vs Sisi Passiva).
 */
export function exportFinancialReportPdf({
  startDate,
  endDate,
  unitLabel,
  balancedNeraca,
  cashFlowSummary,
  cashFlowTransactions,
  showJournalPairs = false,
  shuData,
  profile,
  autoSave = true,
}: ExportFinancialReportPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const namaKoperasi =
    profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  const alamat = profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  let y = 13;

  // 1. Kop Surat Koperasi
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.text(namaKoperasi.toUpperCase(), pageWidth / 2, y, { align: 'center' });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`${alamat}${telepon ? ` | Telp: ${telepon}` : ''}`, pageWidth / 2, y, {
    align: 'center',
  });
  y += 2.5;

  doc.setLineWidth(0.5);
  doc.line(margin, y, pageWidth - margin, y);
  y += 6;

  // 2. Judul Laporan
  const formattedStart = formatDateDdMmYyyy(startDate);
  const formattedEnd = formatDateDdMmYyyy(endDate);
  const resolvedUnit = unitLabel || 'Semua Unit';

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('LAPORAN KEUANGAN TERPADU KOPERASI', pageWidth / 2, y, { align: 'center' });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `Periode: ${formattedStart} s/d ${formattedEnd} | Unit Usaha: ${resolvedUnit}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 7;

  // 3. Section I: POSISI NERACA LANCAR SEIMBANG
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`POSISI NERACA LANCAR SEIMBANG (PER ${formattedEnd})`, margin, y);
  y += 2.5;

  const skuCount = Math.max(0, Math.round(Number(balancedNeraca.stockedProductCount) || 0));
  const shuAccruedPayable = Math.max(
    0,
    Math.round(Number(balancedNeraca.shuAccruedPayable) || 0)
  );

  const aktivaCells: Array<[string, string]> = [
    ['Kas Bersih Brankas', formatRpSigned(balancedNeraca.netCashBalance)],
    ['Piutang Pinjaman Anggota', formatRp(balancedNeraca.totalLoanReceivable)],
    ['Piutang Bon Toko', formatRp(balancedNeraca.totalStoreCreditReceivable)],
    [`Persediaan Stok Barang (${skuCount} SKU)`, formatRp(balancedNeraca.totalInventoryValue)],
  ];

  const passivaCells: Array<[any, any]> = [
    [
      {
        content: 'A. Kewajiban / Hutang',
        styles: { fontStyle: 'bold', fillColor: [248, 250, 252] },
      },
      {
        content: '',
        styles: { fillColor: [248, 250, 252] },
      },
    ],
    ['• Kewajiban Simpanan Anggota', formatRp(balancedNeraca.totalMemberSavings)],
    ['• Hutang Dagang Supplier', formatRp(balancedNeraca.unpaidSupplierDebt)],
    ...(shuAccruedPayable > 0
      ? ([['• Titipan SHU Belum Diambil', formatRp(shuAccruedPayable)]] as Array<[any, any]>)
      : []),
    [
      {
        content: 'B. Modal & Ekuitas Koperasi',
        styles: { fontStyle: 'bold', fillColor: [248, 250, 252] },
      },
      {
        content: '',
        styles: { fillColor: [248, 250, 252] },
      },
    ],
    [
      '• Modal Awal & Cadangan Koperasi',
      formatRpSigned(balancedNeraca.initialCapitalAndReserves),
    ],
    ['• SHU Tahun Berjalan', formatRpSigned(balancedNeraca.currentPeriodNetShu)],
  ];

  const dataRowCount = Math.max(aktivaCells.length, passivaCells.length);
  const neracaBody: any[] = [];
  for (let i = 0; i < dataRowCount; i += 1) {
    const [aktivaLabel, aktivaVal] = aktivaCells[i] ?? ['', ''];
    const [passivaLabel, passivaVal] = passivaCells[i] ?? ['', ''];
    neracaBody.push([aktivaLabel, aktivaVal, passivaLabel, passivaVal]);
  }
  neracaBody.push([
    {
      content: 'TOTAL AKTIVA',
      styles: {
        fillColor: [241, 245, 249],
        fontStyle: 'bold',
        textColor: [15, 23, 42],
      },
    },
    {
      content: formatRpSigned(balancedNeraca.totalAktiva),
      styles: {
        fillColor: [241, 245, 249],
        fontStyle: 'bold',
        halign: 'right',
        textColor: [15, 23, 42],
      },
    },
    {
      content: 'TOTAL PASSIVA',
      styles: {
        fillColor: [241, 245, 249],
        fontStyle: 'bold',
        textColor: [15, 23, 42],
      },
    },
    {
      content: formatRpSigned(balancedNeraca.totalPassiva),
      styles: {
        fillColor: [241, 245, 249],
        fontStyle: 'bold',
        halign: 'right',
        textColor: [15, 23, 42],
      },
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, bottom: 16 },
    head: [
      [
        'SISI AKTIVA (HARTA LANCAR)',
        'NOMINAL (RP)',
        'SISI PASSIVA (KEWAJIBAN & MODAL)',
        'NOMINAL (RP)',
      ],
    ],
    body: neracaBody,
    theme: 'grid',
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: 255,
      fontSize: 7.8,
      fontStyle: 'bold',
      cellPadding: { top: 1.8, right: 2, bottom: 1.8, left: 2 },
    },
    bodyStyles: {
      fontSize: 7.8,
      textColor: [15, 23, 42],
      cellPadding: { top: 1.6, right: 2, bottom: 1.6, left: 2 },
    },
    columnStyles: {
      0: { cellWidth: 56, halign: 'left' },
      1: { cellWidth: 35, halign: 'right' },
      2: { cellWidth: 56, halign: 'left' },
      3: { cellWidth: 35, halign: 'right' },
    },
  });

  y = getLastAutoTableY(doc, y + 48) + 4.5;

  // Balance footnote
  const statusLabel = balancedNeraca.isBalanced
    ? 'BALANCE (Aktiva = Passiva)'
    : 'SELISIH';
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.6);
  doc.setTextColor(
    balancedNeraca.isBalanced ? 6 : 159,
    balancedNeraca.isBalanced ? 95 : 18,
    balancedNeraca.isBalanced ? 70 : 57
  );
  doc.text(
    `Status Keseimbangan: ${statusLabel} — Total Aktiva = Kewajiban / Hutang + Modal Awal & Cadangan + SHU Tahun Berjalan.`,
    margin,
    y
  );
  doc.setTextColor(15, 23, 42);
  y += 8;

  // 4. Section II: Ringkasan Arus Kas Periode (optional)
  if (cashFlowSummary) {
    if (y > pageHeight - 50) {
      doc.addPage();
      y = 16;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('RINGKASAN ARUS KAS PERIODE', margin, y);
    y += 2.5;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, bottom: 16 },
      head: [['Komponen Arus Kas', 'Nominal (Rp)']],
      body: [
        ['Saldo Kas Awal Periode', formatRpSigned(cashFlowSummary.openingBalance)],
        ['Total Kas Masuk', formatRp(cashFlowSummary.inflowTotal)],
        ['Total Kas Keluar', formatRp(cashFlowSummary.outflowTotal)],
        [
          { content: 'Saldo Kas Akhir Brankas', styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
          {
            content: formatRpSigned(cashFlowSummary.closingBalance),
            styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] },
          },
        ],
      ],
      theme: 'grid',
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: 255,
        fontSize: 8,
        fontStyle: 'bold',
        cellPadding: { top: 1.6, right: 2, bottom: 1.6, left: 2 },
      },
      bodyStyles: {
        fontSize: 8,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.5, right: 2, bottom: 1.5, left: 2 },
      },
      columnStyles: {
        0: { cellWidth: 122, halign: 'left' },
        1: { cellWidth: 60, halign: 'right' },
      },
    });

    y = getLastAutoTableY(doc, y + 32) + 8;
  }

  // 4b. Section II-B: Mutasi Arus Kas Terperinci (optional)
  if (cashFlowTransactions && cashFlowTransactions.length > 0) {
    if (y > pageHeight - 50) {
      doc.addPage();
      y = 16;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('MUTASI ARUS KAS TERPERINCI', margin, y);
    y += 2.5;

    const hasJournalPairs =
      Boolean(showJournalPairs) || cashFlowTransactions.some((t) => t.isCounterpart);

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, bottom: 16 },
      head: [
        hasJournalPairs
          ? ['Tanggal', 'Referensi', 'Deskripsi', 'Kategori', 'Masuk / Debet', 'Keluar / Kredit', 'Saldo']
          : ['Tanggal', 'Referensi', 'Deskripsi', 'Kategori', 'Masuk', 'Keluar', 'Saldo'],
      ],
      body: cashFlowTransactions.map((t) => {
        if (t.isCounterpart) {
          const counterpartStyle = {
            fillColor: [248, 250, 252] as [number, number, number],
            textColor: [71, 85, 105] as [number, number, number],
            fontStyle: 'italic' as const,
          };
          return [
            { content: t.tanggal || '', styles: counterpartStyle },
            { content: t.referensi || '', styles: counterpartStyle },
            { content: t.deskripsi, styles: counterpartStyle },
            { content: t.kategori, styles: counterpartStyle },
            {
              content: t.kas_masuk > 0 ? formatRp(t.kas_masuk) : '-',
              styles: { ...counterpartStyle, halign: 'right' as const },
            },
            {
              content: t.kas_keluar > 0 ? formatRp(t.kas_keluar) : '-',
              styles: { ...counterpartStyle, halign: 'right' as const },
            },
            {
              content: '-',
              styles: { ...counterpartStyle, halign: 'right' as const },
            },
          ];
        }

        return [
          t.tanggal,
          t.referensi,
          t.deskripsi,
          t.kategori,
          t.kas_masuk > 0 ? formatRp(t.kas_masuk) : '-',
          t.kas_keluar > 0 ? formatRp(t.kas_keluar) : '-',
          formatRpSigned(t.saldo_berjalan),
        ];
      }),
      theme: 'grid',
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: 255,
        fontSize: 7.2,
        fontStyle: 'bold',
        cellPadding: { top: 1.5, right: 1.5, bottom: 1.5, left: 1.5 },
      },
      bodyStyles: {
        fontSize: 7,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.4, right: 1.5, bottom: 1.4, left: 1.5 },
        overflow: 'linebreak',
      },
      columnStyles: {
        0: { cellWidth: 18, halign: 'left' },
        1: { cellWidth: 22, halign: 'left' },
        2: { cellWidth: 54, halign: 'left' },
        3: { cellWidth: 22, halign: 'left' },
        4: { cellWidth: 22, halign: 'right' },
        5: { cellWidth: 22, halign: 'right' },
        6: { cellWidth: 22, halign: 'right' },
      },
    });

    y = getLastAutoTableY(doc, y + 36) + 8;
  }

  // 5. Section III: Ringkasan Estimasi SHU Berjalan (optional)
  if (shuData) {
    if (y > pageHeight - 50) {
      doc.addPage();
      y = 16;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('RINGKASAN ESTIMASI SHU BERJALAN', margin, y);
    y += 2.5;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin, bottom: 16 },
      head: [['Komponen Estimasi SHU', 'Nominal (Rp)']],
      body: [
        ['Total Omzet Penjualan', formatRp(shuData.grossSales)],
        ['HPP / Modal Barang', formatRp(shuData.cogs)],
        ['Laba Kotor', formatRpSigned(shuData.grossProfit)],
        ['Pendapatan Margin Pembiayaan Barang', formatRp(shuData.goodsFinancingMargin)],
        ['Koreksi Selisih Stock Opname (Net HPP)', formatRpSigned(shuData.opnameNetImpact ?? 0)],
        ['Beban Operasional', formatRp(shuData.opex)],
        [
          { content: 'Estimasi SHU Bersih', styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
          {
            content: formatRpSigned(shuData.estimatedShu),
            styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] },
          },
        ],
      ],
      theme: 'grid',
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: 255,
        fontSize: 8,
        fontStyle: 'bold',
        cellPadding: { top: 1.6, right: 2, bottom: 1.6, left: 2 },
      },
      bodyStyles: {
        fontSize: 8,
        textColor: [15, 23, 42],
        cellPadding: { top: 1.5, right: 2, bottom: 1.5, left: 2 },
      },
      columnStyles: {
        0: { cellWidth: 122, halign: 'left' },
        1: { cellWidth: 60, halign: 'right' },
      },
    });
  }

  // 6. Page Footers
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    const pWidth = doc.internal.pageSize.getWidth();
    const pHeight = doc.internal.pageSize.getHeight();

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(margin, pHeight - 11, pWidth - margin, pHeight - 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Dicetak melalui SIMKOP • Halaman ${p} dari ${totalPages}`,
      margin,
      pHeight - 7
    );
  }
  doc.setTextColor(0, 0, 0);

  if (autoSave) {
    doc.save(`Laporan-Keuangan-SIMKOP-${endDate}.pdf`);
  }

  return doc;
}
