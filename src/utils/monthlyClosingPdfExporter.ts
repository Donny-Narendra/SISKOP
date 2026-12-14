import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../services/settingsService';
import {
  computeMonthlyBalanceSheet,
  formatMonthlyMemberStatusLabel,
  getMonthNameId,
  resolveDisplayLoanTypes,
  resolveEffectiveClosingLoan,
  type MonthlyClosingRecord,
  type MonthlyClosingSnapshot,
  type MonthlyMemberSummaryRow,
} from '../services/monthlyClosingService';

export interface ExportMonthlyClosingPdfParams {
  snapshot: MonthlyClosingSnapshot;
  record?: MonthlyClosingRecord | null;
  profile?: Partial<KoperasiProfile>;
  minutesNumber?: string;
  meetingDate?: string;
  attendees?: string;
  evaluationNotes?: string;
  memberSummaries?: MonthlyMemberSummaryRow[];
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

/** Ukuran kertas F4 / Folio Indonesia dalam mm (215mm × 330mm). */
const F4_PAPER_FORMAT: [number, number] = [215, 330];

/**
 * Mencetak dokumen PDF resmi Berita Acara Rekapitulasi Keuangan & Evaluasi Bulanan Pengurus.
 */
export function exportMonthlyClosingPdf({
  snapshot,
  record,
  profile,
  minutesNumber,
  meetingDate,
  attendees,
  evaluationNotes,
  memberSummaries,
  autoSave = true,
}: ExportMonthlyClosingPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: F4_PAPER_FORMAT,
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
  y += 5.5;

  // 2. Judul Berita Acara
  const monthName = getMonthNameId(snapshot.periodMonth);
  const balance = computeMonthlyBalanceSheet(snapshot);
  const isArchived = Boolean(record);
  const effectiveMinutesNo = minutesNumber ?? record?.minutes_number ?? '-';
  const effectiveMeetingDate = meetingDate ?? record?.meeting_date ?? '-';
  const effectiveAttendees = attendees ?? record?.attendees ?? '-';
  const effectiveNotes =
    evaluationNotes ??
    record?.evaluation_notes ??
    'Tidak ada catatan tambahan rapat evaluasi bulanan.';

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(
    'BERITA ACARA REKAPITULASI KEUANGAN & EVALUASI BULANAN PENGURUS',
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.text(
    `Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate} | Status: ${
      isArchived ? 'DISAHKAN (SOFT ARCHIVE)' : 'DRAFT PRATINJAU'
    }`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 4;

  doc.text(
    `Nomor BA: ${effectiveMinutesNo || '-'} | Tanggal Rapat: ${effectiveMeetingDate || '-'}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 4;

  const attendeesLines = doc.splitTextToSize(
    `Pengurus / Pengawas Hadir: ${effectiveAttendees || '-'}`,
    pageWidth - margin * 2
  );
  doc.text(attendeesLines, margin, y);
  y += attendeesLines.length * 3.8 + 2.5;

  // 3. Tabel I: Posisi Kas & Neraca Akhir Bulan (Aktiva = Passiva)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(
    `I. POSISI KAS & NERACA AKHIR BULAN (${monthName.toUpperCase()} ${snapshot.fiscalYear}) — ${
      balance.isBalanced ? 'STATUS: BALANCE 100%' : 'TIDAK SEIMBANG'
    }`,
    margin,
    y
  );
  y += 2;

  const neracaBody: any[] = [
    [
      {
        content: 'A. SISI AKTIVA (Harta Lancar)',
        colSpan: 3,
        styles: {
          fillColor: [241, 245, 249],
          textColor: [15, 23, 42],
          fontStyle: 'bold',
        },
      },
    ],
    [
      'Saldo Kas Akhir Brankas',
      `Awal ${formatRpSigned(snapshot.openingCashBalance)} | +Masuk ${formatRp(snapshot.monthlyCashIn)} | -Keluar ${formatRp(snapshot.monthlyCashOut)}`,
      formatRpSigned(balance.closingCashBalance),
    ],
    [
      'Piutang Pinjaman Anggota',
      (snapshot.totalSisaKliringReceivable ?? 0) > 0
        ? `${snapshot.activeLoanCount} berkas aktif (termasuk Sisa Kliring ${formatRp(
            snapshot.totalSisaKliringReceivable ?? 0
          )})`
        : `${snapshot.activeLoanCount} berkas pinjaman aktif`,
      formatRp(balance.totalLoanReceivable),
    ],
    [
      'Piutang Bon Toko',
      'Tagihan kredit toko belum terbayar',
      formatRp(balance.totalStoreCreditReceivable),
    ],
  ];

  if (balance.totalFailedDebitReceivable > 0) {
    neracaBody.push([
      'Piutang Gagal Debet (Talangan)',
      'Tagihan talangan gagal debet gaji',
      formatRp(balance.totalFailedDebitReceivable),
    ]);
  }

  neracaBody.push(
    [
      'Persediaan Stok Barang Gudang',
      'Nilai stok aktif berdasarkan harga modal (HPP)',
      formatRp(balance.inventoryValuation),
    ],
    [
      {
        content: 'TOTAL AKTIVA',
        styles: { fillColor: [241, 245, 249], fontStyle: 'bold', textColor: [15, 23, 42] },
      },
      {
        content: 'Jumlah seluruh harta lancar akhir bulan',
        styles: { fillColor: [241, 245, 249], fontStyle: 'bold', textColor: [51, 65, 85] },
      },
      {
        content: formatRpSigned(balance.totalAssets),
        styles: {
          fillColor: [241, 245, 249],
          fontStyle: 'bold',
          halign: 'right',
          textColor: [15, 23, 42],
        },
      },
    ],
    [
      {
        content: 'B. SISI PASSIVA (Kewajiban & Ekuitas Modal)',
        colSpan: 3,
        styles: {
          fillColor: [236, 253, 245],
          textColor: [6, 95, 70],
          fontStyle: 'bold',
        },
      },
    ],
    [
      'Kewajiban Simpanan Anggota (Total)',
      `Pokok ${formatRp(snapshot.savingsPokok)} | Wajib ${formatRp(snapshot.savingsWajib)} | Belanja ${formatRp(snapshot.savingsBelanja)} | Lebaran ${formatRp(snapshot.savingsLebaran)}`,
      formatRp(balance.totalSavingsBalance),
    ],
    [
      'Hutang Dagang Supplier',
      'Pembelian stok tempo / belum lunas',
      formatRp(balance.unpaidSupplierDebt),
    ],
    ...(balance.shuAccruedPayable > 0
      ? [
          [
            'Titipan SHU Belum Diambil',
            'Hak SHU eks-anggota belum dicairkan dari tutup buku RAT',
            formatRp(balance.shuAccruedPayable),
          ],
        ]
      : []),
    [
      { content: 'Subtotal Kewajiban / Hutang', styles: { fontStyle: 'bold' } },
      balance.shuAccruedPayable > 0
        ? 'Simpanan Anggota + Hutang Supplier + Titipan SHU'
        : 'Simpanan Anggota + Hutang Dagang Supplier',
      { content: formatRp(balance.totalLiabilities), styles: { fontStyle: 'bold', halign: 'right' } },
    ],
    [
      'Modal Awal & Cadangan Koperasi',
      'Cut-off kas & stok awal + cadangan koperasi',
      formatRpSigned(balance.initialCapitalAndReserves),
    ],
    [
      'SHU Tahun Berjalan (YTD)',
      `Akumulasi Jan–${monthName} ${snapshot.fiscalYear} (belum dibagi)`,
      formatRpSigned(balance.ytdNetShu),
    ],
    [
      { content: 'Subtotal Modal & Ekuitas Koperasi', styles: { fontStyle: 'bold' } },
      'Modal Awal & Cadangan + SHU Tahun Berjalan',
      { content: formatRpSigned(balance.totalEquity), styles: { fontStyle: 'bold', halign: 'right' } },
    ],
    [
      {
        content: 'TOTAL PASSIVA',
        styles: { fillColor: [236, 253, 245], fontStyle: 'bold', textColor: [6, 95, 70] },
      },
      {
        content: 'Kewajiban / Hutang + Modal & Ekuitas',
        styles: { fillColor: [236, 253, 245], fontStyle: 'bold', textColor: [6, 95, 70] },
      },
      {
        content: formatRpSigned(balance.totalPassiva),
        styles: {
          fillColor: [236, 253, 245],
          fontStyle: 'bold',
          halign: 'right',
          textColor: [6, 95, 70],
        },
      },
    ],
    [
      {
        content: 'STATUS NERACA AKHIR BULAN',
        styles: {
          fillColor: balance.isBalanced ? [209, 250, 229] : [254, 226, 226],
          fontStyle: 'bold',
          textColor: balance.isBalanced ? [6, 95, 70] : [153, 27, 27],
        },
      },
      {
        content: `Aktiva = Passiva (${formatRpSigned(balance.totalAssets)} = ${formatRpSigned(balance.totalPassiva)})`,
        styles: {
          fillColor: balance.isBalanced ? [209, 250, 229] : [254, 226, 226],
          fontStyle: 'bold',
          textColor: balance.isBalanced ? [6, 95, 70] : [153, 27, 27],
        },
      },
      {
        content: balance.isBalanced ? 'BALANCE 100%' : 'TIDAK SEIMBANG',
        styles: {
          fillColor: balance.isBalanced ? [209, 250, 229] : [254, 226, 226],
          fontStyle: 'bold',
          halign: 'right',
          textColor: balance.isBalanced ? [6, 95, 70] : [153, 27, 27],
        },
      },
    ]
  );

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, bottom: 16 },
    head: [['Pos Keuangan & Neraca', 'Keterangan', 'Nominal (Rp)']],
    body: neracaBody,
    theme: 'grid',
    headStyles: {
      fillColor: [15, 30, 54],
      textColor: 255,
      fontSize: 8,
      cellPadding: { top: 1.2, right: 1.8, bottom: 1.2, left: 1.8 },
    },
    bodyStyles: {
      fontSize: 7.2,
      cellPadding: { top: 0.9, right: 1.8, bottom: 0.9, left: 1.8 },
    },
    columnStyles: {
      0: { cellWidth: 56 },
      2: { halign: 'right', fontStyle: 'bold', cellWidth: 34 },
    },
  });

  y = ((doc as any).lastAutoTable?.finalY ?? y + 60) + 5;

  // 4. Tabel II: Kinerja Usaha Bulan Ini vs Akumulasi Tahun Berjalan (YTD)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(
    `II. KINERJA USAHA & SHU SEMENTARA (${monthName.toUpperCase()} vs AKUMULASI JAN–${monthName.toUpperCase()} ${snapshot.fiscalYear})`,
    margin,
    y
  );
  y += 2;

  const perfBody: string[][] = [
    ['Omzet Penjualan Retail (POS)', formatRp(snapshot.monthlyRevenue), formatRp(snapshot.ytdRevenue)],
    ['HPP / Harga Modal Barang Terjual', formatRp(snapshot.monthlyCogs), formatRp(snapshot.ytdCogs)],
    ['Laba Kotor Toko Retail', formatRp(snapshot.monthlyGrossProfit), formatRp(snapshot.ytdGrossProfit)],
    [
      'Realisasi Margin Pembiayaan Barang',
      formatRp(snapshot.monthlyFinancingMargin),
      formatRp(snapshot.ytdFinancingMargin),
    ],
  ];

  if (snapshot.monthlyOpnameImpact !== 0 || snapshot.ytdOpnameImpact !== 0) {
    perfBody.push([
      'Koreksi Stock Opname (Surplus/Susut)',
      formatRpSigned(snapshot.monthlyOpnameImpact),
      formatRpSigned(snapshot.ytdOpnameImpact),
    ]);
  }

  perfBody.push(
    ['Beban Operasional Koperasi', formatRp(snapshot.monthlyOpex), formatRp(snapshot.ytdOpex)],
    [
      'SHU / LABA BERSIH SEMENTARA (Belum Dibagi)',
      formatRpSigned(snapshot.monthlyNetShu),
      formatRpSigned(snapshot.ytdNetShu),
    ]
  );

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, bottom: 16 },
    head: [['Komponen Kinerja Usaha', `Bulan ${monthName}`, `Akumulasi YTD (Jan–${monthName})`]],
    body: perfBody,
    theme: 'grid',
    headStyles: {
      fillColor: [16, 185, 129],
      textColor: 255,
      fontSize: 8,
      cellPadding: { top: 1.2, right: 1.8, bottom: 1.2, left: 1.8 },
    },
    bodyStyles: {
      fontSize: 7.4,
      cellPadding: { top: 1.0, right: 1.8, bottom: 1.0, left: 1.8 },
    },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right', fontStyle: 'bold' },
    },
  });

  y = ((doc as any).lastAutoTable?.finalY ?? y + 40) + 5;

  // 5. Bagian III: Notulensi & Keputusan Rapat
  if (y + 34 > pageHeight) {
    doc.addPage();
    y = 18;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('III. CATATAN EVALUASI & KEPUTUSAN RAPAT PENGURUS', margin, y);
  y += 3.5;

  const noteLines = doc.splitTextToSize(effectiveNotes, pageWidth - margin * 2 - 6);
  const boxHeight = Math.max(14, noteLines.length * 4.0 + 4.5);
  if (y + boxHeight + 30 > pageHeight) {
    doc.addPage();
    y = 18;
  }

  doc.setDrawColor(203, 213, 225);
  doc.rect(margin, y, pageWidth - margin * 2, boxHeight);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.text(noteLines, margin + 3, y + 4.5);
  y += boxHeight + 3.5;

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.2);
  doc.text(
    'Catatan: Rekap ini bersifat Soft Archive. SHU tetap terakumulasi tanpa pembagian & tanpa reset saldo hingga RAT akhir tahun.',
    margin,
    y
  );
  y += 6.5;

  // 6. Blok Tanda Tangan
  if (y + 28 > pageHeight) {
    doc.addPage();
    y = 24;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  const colW = (pageWidth - margin * 2) / 3;
  const roles = ['Ketua Koperasi', 'Bendahara', 'Ketua Pengawas'];
  roles.forEach((roleLabel, idx) => {
    const cx = margin + colW * idx + colW / 2;
    doc.text(roleLabel, cx, y, { align: 'center' });
    doc.text('( .............................. )', cx, y + 16, { align: 'center' });
  });

  // 7. Lampiran Halaman 2+: Daftar Rincian Posisi Keuangan per Anggota (Landscape F4)
  doc.addPage(F4_PAPER_FORMAT, 'landscape');
  const landWidth = doc.internal.pageSize.getWidth();
  const landMargin = 12;
  let landY = 14;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(
    'LAMPIRAN: DAFTAR RINCIAN POSISI KEUANGAN PER ANGGOTA',
    landMargin,
    landY
  );
  landY += 4.8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate} | ${namaKoperasi}`,
    landMargin,
    landY
  );
  landY += 2.2;

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.line(landMargin, landY, landWidth - landMargin, landY);
  landY += 3;

  const rows: MonthlyMemberSummaryRow[] =
    memberSummaries ?? snapshot.memberSummaries ?? [];

  const totPokok = rows.reduce((sum, r) => sum + (Number(r.closingPokok) || 0), 0);
  const totWajib = rows.reduce((sum, r) => sum + (Number(r.closingWajib) || 0), 0);
  const totBelanja = rows.reduce((sum, r) => sum + (Number(r.closingBelanja) || 0), 0);
  const totLebaran = rows.reduce((sum, r) => sum + (Number(r.closingLebaran) || 0), 0);
  const totSavings = rows.reduce(
    (sum, r) => sum + (Number(r.closingSavingsTotal) || 0),
    0
  );
  const totLoan = rows.reduce((sum, r) => sum + resolveEffectiveClosingLoan(r), 0);
  const totStoreCredit = rows.reduce(
    (sum, r) => sum + (Number(r.closingStoreCredit) || 0),
    0
  );

  const appendixBody =
    rows.length > 0
      ? rows.map((row, idx) => {
          const loanVal = resolveEffectiveClosingLoan(row);
          const displayTypes = resolveDisplayLoanTypes(row);
          const kliringPart = displayTypes.find((lt) => lt.typeCode === 'SISA_KLIRING');
          const loanText = `${formatRp(loanVal)}${
            kliringPart ? `\n(${kliringPart.typeName}: ${formatRp(kliringPart.remaining)})` : ''
          }`;
          return [
            String(idx + 1),
            row.memberNrp || '-',
            row.memberName || '-',
            formatMonthlyMemberStatusLabel(row.memberStatus, 'pdf'),
            formatRp(row.closingPokok),
            formatRp(row.closingWajib),
            formatRp(row.closingBelanja),
            formatRp(row.closingLebaran),
            formatRp(row.closingSavingsTotal),
            loanText,
            formatRp(row.closingStoreCredit),
          ];
        })
      : [
          [
            {
              content: 'Belum ada rincian per anggota pada periode ini.',
              colSpan: 11,
              styles: { halign: 'center' as const, fontStyle: 'italic' as const },
            },
          ],
        ];

  autoTable(doc, {
    startY: landY,
    margin: { left: landMargin, right: landMargin, top: 16, bottom: 16 },
    head: [
      [
        'No',
        'NRP',
        'Nama Anggota',
        'Status',
        'Simp. Pokok',
        'Simp. Wajib',
        'Simp. Belanja',
        'Simp. Lebaran',
        'Total Simpanan',
        'Sisa Pinjaman',
        'Sisa Bon Toko',
      ],
    ],
    body: appendixBody as any,
    foot: [
      [
        '',
        '',
        'TOTAL',
        `${rows.length} Angg.`,
        formatRp(totPokok),
        formatRp(totWajib),
        formatRp(totBelanja),
        formatRp(totLebaran),
        formatRp(totSavings),
        formatRp(totLoan),
        formatRp(totStoreCredit),
      ],
    ],
    showHead: 'everyPage',
    showFoot: 'lastPage',
    theme: 'grid',
    headStyles: {
      fillColor: [15, 30, 54],
      textColor: 255,
      fontSize: 7.5,
      cellPadding: 1.6,
      halign: 'center',
    },
    bodyStyles: { fontSize: 7.2, cellPadding: 1.5 },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 7.3,
      cellPadding: 1.6,
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 10 },
      1: { cellWidth: 24 },
      2: { cellWidth: 52 },
      3: { halign: 'center', cellWidth: 22 },
      4: { halign: 'right', cellWidth: 28 },
      5: { halign: 'right', cellWidth: 28 },
      6: { halign: 'right', cellWidth: 28 },
      7: { halign: 'right', cellWidth: 28 },
      8: { halign: 'right', cellWidth: 30, fontStyle: 'bold' },
      9: { halign: 'right', cellWidth: 28 },
      10: { halign: 'right', cellWidth: 28 },
    },
  });

  // 8. Footer Penomoran Halaman Dinamis per Halaman (Portrait maupun Landscape)
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    const pWidth = doc.internal.pageSize.getWidth();
    const pHeight = doc.internal.pageSize.getHeight();
    const fMargin = pWidth > pHeight ? landMargin : margin;

    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(fMargin, pHeight - 11, pWidth - fMargin, pHeight - 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Berita Acara ${monthName} ${snapshot.fiscalYear} — ${namaKoperasi}`,
      fMargin,
      pHeight - 7
    );
    doc.text(
      `Halaman ${p} dari ${totalPages}`,
      pWidth - fMargin,
      pHeight - 7,
      { align: 'right' }
    );
  }
  doc.setTextColor(0, 0, 0);

  if (autoSave) {
    const mm = String(snapshot.periodMonth).padStart(2, '0');
    doc.save(`Berita-Acara-Rekap-Bulanan-${snapshot.fiscalYear}-${mm}.pdf`);
  }

  return doc;
}

export type MonthlyAttachmentPdfMode = 'ALL' | 'SAVINGS_ONLY' | 'RECEIVABLES_ONLY';

export interface ExportMonthlyMemberAttachmentsPdfParams {
  snapshot: MonthlyClosingSnapshot;
  record?: MonthlyClosingRecord | null;
  memberSummaries?: MonthlyMemberSummaryRow[];
  profile?: Partial<KoperasiProfile>;
  minutesNumber?: string;
  meetingDate?: string;
  mode?: MonthlyAttachmentPdfMode;
  activeFilterLabel?: string;
  autoSave?: boolean;
}

/**
 * Mengekspor Lampiran Rincian Posisi Simpanan (3A) dan/atau Kewajiban Pinjaman,
 * Bon Toko, & Talangan Gagal Debet Anggota (3B) dengan filter non-nol dalam PDF F4 Landscape.
 */
export function exportMonthlyMemberAttachmentsLandscapePdf({
  snapshot,
  record,
  memberSummaries,
  profile,
  minutesNumber,
  meetingDate,
  mode = 'ALL',
  activeFilterLabel,
  autoSave = true,
}: ExportMonthlyMemberAttachmentsPdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: F4_PAPER_FORMAT,
  });

  const namaKoperasi =
    profile?.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi;
  const alamat = profile?.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile?.telepon || DEFAULT_KOPERASI_PROFILE.telepon;

  const monthName = getMonthNameId(snapshot.periodMonth);
  const effectiveMinutesNo = minutesNumber ?? record?.minutes_number ?? '-';
  const effectiveMeetingDate = meetingDate ?? record?.meeting_date ?? '-';
  const isArchived = Boolean(record);

  const margin = 12;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const sourceRows: MonthlyMemberSummaryRow[] =
    memberSummaries ?? snapshot.memberSummaries ?? [];

  const savingsRows = sourceRows.filter(
    (r) => (Number(r.closingSavingsTotal) || 0) > 0
  );
  const receivablesRows = sourceRows.filter((r) => {
    const total =
      resolveEffectiveClosingLoan(r) +
      (Number(r.closingStoreCredit) || 0) +
      (Number(r.closingFailedDebit) || 0);
    return total > 0;
  });

  const renderLandscapeHeader = (sectionTitle: string): number => {
    let curY = 12;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text(namaKoperasi.toUpperCase(), margin, curY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `BA: ${effectiveMinutesNo || '-'} | Tgl Rapat: ${effectiveMeetingDate || '-'} | Status: ${
        isArchived ? 'DISAHKAN' : 'DRAFT'
      }`,
      pageWidth - margin,
      curY,
      { align: 'right' }
    );
    curY += 4.2;

    doc.text(
      `${alamat}${telepon ? ` | Telp: ${telepon}` : ''}`,
      margin,
      curY
    );
    doc.text(
      `Periode: ${monthName} ${snapshot.fiscalYear} | Cut-Off: ${snapshot.cutoffDate}`,
      pageWidth - margin,
      curY,
      { align: 'right' }
    );
    curY += 2.2;

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.45);
    doc.line(margin, curY, pageWidth - margin, curY);
    curY += 4.8;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(sectionTitle, margin, curY);
    curY += 4;

    if (activeFilterLabel && activeFilterLabel.trim()) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.8);
      doc.setTextColor(71, 85, 105);
      doc.text(`Filter Aktif: ${activeFilterLabel.trim()}`, margin, curY);
      curY += 3.8;
    }

    doc.setTextColor(0, 0, 0);
    return curY;
  };

  let lastTableFinalY = 18;
  let renderedFirstSection = false;

  // Lampiran 3A: Posisi Simpanan Anggota (Saldo > 0)
  if (mode === 'ALL' || mode === 'SAVINGS_ONLY') {
    const startY = renderLandscapeHeader(
      'LAMPIRAN 3A: DAFTAR RINCIAN POSISI SIMPANAN ANGGOTA (SALDO > 0)'
    );
    renderedFirstSection = true;

    const totPokok = savingsRows.reduce(
      (sum, r) => sum + (Number(r.closingPokok) || 0),
      0
    );
    const totWajib = savingsRows.reduce(
      (sum, r) => sum + (Number(r.closingWajib) || 0),
      0
    );
    const totBelanja = savingsRows.reduce(
      (sum, r) => sum + (Number(r.closingBelanja) || 0),
      0
    );
    const totLebaran = savingsRows.reduce(
      (sum, r) => sum + (Number(r.closingLebaran) || 0),
      0
    );
    const totSavings = savingsRows.reduce(
      (sum, r) => sum + (Number(r.closingSavingsTotal) || 0),
      0
    );

    const savingsBody =
      savingsRows.length > 0
        ? savingsRows.map((row, idx) => [
            String(idx + 1),
            row.nomorReferensi || '-',
            row.memberNrp || '-',
            row.memberName || '-',
            row.satker || '-',
            formatMonthlyMemberStatusLabel(row.memberStatus, 'pdf'),
            formatRp(row.closingPokok),
            formatRp(row.closingWajib),
            formatRp(row.closingBelanja),
            formatRp(row.closingLebaran),
            formatRp(row.closingSavingsTotal),
          ])
        : [
            [
              {
                content: 'Tidak ada anggota dengan saldo simpanan > 0 pada filter ini.',
                colSpan: 11,
                styles: { halign: 'center' as const, fontStyle: 'italic' as const },
              },
            ],
          ];

    autoTable(doc, {
      startY,
      margin: { left: margin, right: margin, top: 14, bottom: 16 },
      head: [
        [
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
        ],
      ],
      body: savingsBody as any,
      foot: [
        [
          '',
          '',
          '',
          'TOTAL SIMPANAN',
          '',
          `${savingsRows.length} Angg.`,
          formatRp(totPokok),
          formatRp(totWajib),
          formatRp(totBelanja),
          formatRp(totLebaran),
          formatRp(totSavings),
        ],
      ],
      showHead: 'everyPage',
      showFoot: 'lastPage',
      theme: 'grid',
      headStyles: {
        fillColor: [15, 30, 54],
        textColor: 255,
        fontSize: 7.4,
        cellPadding: 1.6,
        halign: 'center',
      },
      bodyStyles: { fontSize: 7.1, cellPadding: 1.5 },
      footStyles: {
        fillColor: [236, 253, 245],
        textColor: [6, 95, 70],
        fontStyle: 'bold',
        fontSize: 7.3,
        cellPadding: 1.6,
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { cellWidth: 22 },
        2: { cellWidth: 24 },
        3: { cellWidth: 48 },
        4: { cellWidth: 30 },
        5: { halign: 'center', cellWidth: 22 },
        6: { halign: 'right', cellWidth: 29 },
        7: { halign: 'right', cellWidth: 30 },
        8: { halign: 'right', cellWidth: 29 },
        9: { halign: 'right', cellWidth: 29 },
        10: { halign: 'right', cellWidth: 33, fontStyle: 'bold' },
      },
    });

    lastTableFinalY = (doc as any).lastAutoTable?.finalY ?? startY + 20;
  }

  // Lampiran 3B: Kewajiban Pinjaman, Bon Toko, & Talangan Gagal Debet Anggota (Tagihan > 0)
  if (mode === 'ALL' || mode === 'RECEIVABLES_ONLY') {
    if (renderedFirstSection) {
      doc.addPage(F4_PAPER_FORMAT, 'landscape');
    }
    const startY = renderLandscapeHeader(
      'LAMPIRAN 3B: DAFTAR RINCIAN PINJAMAN, BON TOKO, & TALANGAN GAGAL DEBET ANGGOTA (TAGIHAN > 0)'
    );

    const totLoan = receivablesRows.reduce(
      (sum, r) => sum + resolveEffectiveClosingLoan(r),
      0
    );
    const totStoreCredit = receivablesRows.reduce(
      (sum, r) => sum + (Number(r.closingStoreCredit) || 0),
      0
    );
    const totFailedDebit = receivablesRows.reduce(
      (sum, r) => sum + (Number(r.closingFailedDebit) || 0),
      0
    );
    const totReceivables = totLoan + totStoreCredit + totFailedDebit;

    const receivablesBody =
      receivablesRows.length > 0
        ? receivablesRows.map((row, idx) => {
            const loanVal = resolveEffectiveClosingLoan(row);
            const scVal = Number(row.closingStoreCredit) || 0;
            const fdVal = Number(row.closingFailedDebit) || 0;
            const rowTotal = loanVal + scVal + fdVal;
            const displayTypes = resolveDisplayLoanTypes(row);
            const loanTypesText =
              displayTypes.length > 0
                ? `\n${displayTypes
                    .map((lt) => `${lt.typeName}: ${formatRp(lt.remaining)}`)
                    .join(' | ')}`
                : '';

            return [
              String(idx + 1),
              row.nomorReferensi || '-',
              row.memberNrp || '-',
              row.memberName || '-',
              row.satker || '-',
              formatMonthlyMemberStatusLabel(row.memberStatus, 'pdf'),
              `${formatRp(loanVal)}${loanTypesText}`,
              formatRp(scVal),
              formatRp(fdVal),
              formatRp(rowTotal),
            ];
          })
        : [
            [
              {
                content:
                  'Tidak ada anggota dengan tagihan pinjaman, bon toko, atau talangan gagal debet > 0 pada filter ini.',
                colSpan: 10,
                styles: { halign: 'center' as const, fontStyle: 'italic' as const },
              },
            ],
          ];

    autoTable(doc, {
      startY,
      margin: { left: margin, right: margin, top: 14, bottom: 16 },
      head: [
        [
          'No',
          'No. Ref',
          'NRP',
          'Nama Anggota',
          'Satker',
          'Status',
          'Sisa Pinjaman (Rincian Jenis)',
          'Sisa Bon Toko',
          'Talangan Gagal Debet',
          'Total Kewajiban',
        ],
      ],
      body: receivablesBody as any,
      foot: [
        [
          '',
          '',
          '',
          'TOTAL KEWAJIBAN',
          '',
          `${receivablesRows.length} Angg.`,
          formatRp(totLoan),
          formatRp(totStoreCredit),
          formatRp(totFailedDebit),
          formatRp(totReceivables),
        ],
      ],
      showHead: 'everyPage',
      showFoot: 'lastPage',
      theme: 'grid',
      headStyles: {
        fillColor: [15, 30, 54],
        textColor: 255,
        fontSize: 7.4,
        cellPadding: 1.6,
        halign: 'center',
      },
      bodyStyles: { fontSize: 7.1, cellPadding: 1.5, valign: 'top' },
      footStyles: {
        fillColor: [254, 243, 199],
        textColor: [120, 53, 15],
        fontStyle: 'bold',
        fontSize: 7.3,
        cellPadding: 1.6,
      },
      columnStyles: {
        0: { halign: 'center', cellWidth: 10 },
        1: { cellWidth: 22 },
        2: { cellWidth: 24 },
        3: { cellWidth: 46 },
        4: { cellWidth: 28 },
        5: { halign: 'center', cellWidth: 22 },
        6: { halign: 'right', cellWidth: 54 },
        7: { halign: 'right', cellWidth: 32 },
        8: { halign: 'right', cellWidth: 33 },
        9: { halign: 'right', cellWidth: 35, fontStyle: 'bold' },
      },
    });

    lastTableFinalY = (doc as any).lastAutoTable?.finalY ?? startY + 20;
  }

  // Blok Pengesahan Pengurus setelah tabel terakhir
  let sigY = lastTableFinalY + 8;
  if (sigY + 30 > pageHeight - 14) {
    doc.addPage(F4_PAPER_FORMAT, 'landscape');
    sigY = 22;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  const sigColW = (pageWidth - margin * 2) / 3;
  const sigRoles = ['Ketua Koperasi', 'Bendahara', 'Ketua Pengawas'];
  sigRoles.forEach((roleLabel, idx) => {
    const cx = margin + sigColW * idx + sigColW / 2;
    doc.text(roleLabel, cx, sigY, { align: 'center' });
    doc.text('( .............................. )', cx, sigY + 16, { align: 'center' });
  });

  // Footer Halaman X dari Y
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
      `Lampiran Posisi Keuangan Anggota ${monthName} ${snapshot.fiscalYear} — ${namaKoperasi}`,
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

  if (autoSave) {
    const mm = String(snapshot.periodMonth).padStart(2, '0');
    const filename =
      mode === 'SAVINGS_ONLY'
        ? `Lampiran-Simpanan-Anggota-${snapshot.fiscalYear}-${mm}.pdf`
        : mode === 'RECEIVABLES_ONLY'
          ? `Lampiran-Kewajiban-Anggota-${snapshot.fiscalYear}-${mm}.pdf`
          : `Lampiran-Posisi-Keuangan-Anggota-${snapshot.fiscalYear}-${mm}.pdf`;
    doc.save(filename);
  }

  return doc;
}
