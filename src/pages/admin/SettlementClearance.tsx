import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlertTriangle,
  Banknote,
  CalendarClock,
  CheckCircle,
  FileCheck2,
  FileText,
  History,
  Lock,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  Unlock,
  Users,
} from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import {
  ClearanceActionModal,
  formatDepositUsageBadge,
  formatFlexibleCreditLabel,
  getTodayJakartaYmd,
} from '../../components/settlement/ClearanceActionModal';
import { ClearancePrintTemplate } from '../../components/settlement/ClearancePrintTemplate';
import { ResidualDebtPaymentModal } from '../../components/settlement/ResidualDebtPaymentModal';
import { useFeedback } from '../../context/FeedbackContext';
import { Anggota, getSyncedActiveMembers } from '../../services/koperasiService';
import {
  DEFAULT_KOPERASI_PROFILE,
  getKoperasiProfile,
  type KoperasiProfile,
} from '../../services/settingsService';
import {
  MemberSettlementHistoryItem,
  ProcessClearanceSettlementPayload,
  ResidualDebtItem,
  settlementService,
  SettlementSummary,
} from '../../services/settlementService';
import { formatCurrency } from '../../utils/formatCurrency';

type ClearanceTab = 'clearance' | 'residual_debts' | 'history';
type ResidualStatusFilter = 'ACTIVE' | 'PAID' | 'ALL';

function formatSettlementTypeLabel(type?: string | null): {
  label: string;
  badgeClass: string;
} {
  const upper = String(type || '').trim().toUpperCase();
  if (upper === 'SURPLUS' || upper === 'SURPLUS_PAYOUT') {
    return {
      label: 'SURPLUS (Kas Keluar)',
      badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
    };
  }
  if (upper === 'IMPAS') {
    return {
      label: 'IMPAS (Rp 0)',
      badgeClass: 'bg-slate-100 text-slate-800 border-slate-200',
    };
  }
  if (upper === 'DEFICIT_PAID' || upper === 'INSTANT_PAYOFF') {
    return {
      label: 'DEFICIT PAID (Lunas Seketika)',
      badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    };
  }
  if (upper === 'DEFICIT_INSTALLMENT' || upper === 'TRANSFERRED_TO_DEBTOR') {
    return {
      label: 'DEFICIT INSTALLMENT (Sisa Kliring)',
      badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    };
  }
  return {
    label: upper || '-',
    badgeClass: 'bg-gray-100 text-gray-700 border-gray-200',
  };
}

function formatShuStatusBadge(status?: string | null): {
  label: string;
  badgeClass: string;
} {
  const upper = String(status || 'PENDING_RAT').trim().toUpperCase();
  if (upper === 'DISTRIBUTED') {
    return {
      label: 'DISTRIBUTED',
      badgeClass: 'bg-emerald-100 text-emerald-800',
    };
  }
  if (upper === 'COMPENSATED_TO_DEBT') {
    return {
      label: 'COMPENSATED_TO_DEBT',
      badgeClass: 'bg-blue-100 text-blue-800',
    };
  }
  if (upper === 'ACCRUED_PAYABLE') {
    return {
      label: 'ACCRUED_PAYABLE',
      badgeClass: 'bg-purple-100 text-purple-800',
    };
  }
  return {
    label: upper || 'PENDING_RAT',
    badgeClass: 'bg-indigo-100 text-indigo-800',
  };
}

function getDueDateStatusBadge(dueDate: string, isOverdue: boolean, creditStatus: string) {
  if (creditStatus === 'PAID') {
    return {
      label: 'Lunas (PAID)',
      badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    };
  }
  const today = getTodayJakartaYmd();
  const dueMs = Date.parse(`${dueDate}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const diffDays =
    Number.isFinite(dueMs) && Number.isFinite(todayMs)
      ? Math.round((dueMs - todayMs) / 86_400_000)
      : 0;

  if (isOverdue || diffDays < 0) {
    return {
      label: `Lewat Jatuh Tempo (${Math.abs(diffDays)} hr)`,
      badgeClass: 'bg-red-100 text-red-800 border-red-200',
    };
  }
  if (diffDays <= 7) {
    return {
      label: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Segera Tempo (${diffDays} hr)`,
      badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    };
  }
  return {
    label: `Aktif (${diffDays} hr lagi)`,
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200',
  };
}

function drawPdfHeader(
  doc: jsPDF,
  profile: KoperasiProfile,
  title: string,
  subtitle?: string
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 14;

  const nama = (profile.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi).toUpperCase();
  const alamat = profile.alamat || DEFAULT_KOPERASI_PROFILE.alamat;
  const telepon = profile.telepon || DEFAULT_KOPERASI_PROFILE.telepon;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(nama, pageWidth / 2, y, { align: 'center' });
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

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(title, pageWidth / 2, y, { align: 'center' });
  y += 4.5;

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(subtitle, pageWidth / 2, y, { align: 'center' });
    y += 5;
  }

  return y;
}

function drawPdfSignatures(
  doc: jsPDF,
  startY: number,
  memberName: string,
  memberNrp: string,
  cityDateLine: string
): void {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  let y = startY;
  if (y + 38 > pageHeight - 12) {
    doc.addPage();
    y = 20;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(cityDateLine, pageWidth - 14, y, { align: 'right' });
  y += 6;

  const col1 = 42;
  const col2 = pageWidth / 2;
  const col3 = pageWidth - 42;

  doc.text('Eks-Anggota / Debitur,', col1, y, { align: 'center' });
  doc.text('Petugas Simpan Pinjam,', col2, y, { align: 'center' });
  doc.text('Mengetahui, Ketua Koperasi', col3, y, { align: 'center' });
  y += 18;

  doc.setFont('helvetica', 'bold');
  doc.text(memberName || '-', col1, y, { align: 'center' });
  doc.text('_______________________', col2, y, { align: 'center' });
  doc.text('_______________________', col3, y, { align: 'center' });
  y += 4;
  doc.setFont('helvetica', 'normal');
  doc.text(`NRP: ${memberNrp || '-'}`, col1, y, { align: 'center' });
}

function generateSuratTagihanPdf(debt: ResidualDebtItem, profile: KoperasiProfile): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [215, 330],
  });
  const margin = 14;
  const pageWidth = doc.internal.pageSize.getWidth();
  const today = getTodayJakartaYmd();

  let y = drawPdfHeader(
    doc,
    profile,
    'SURAT PENGAKUAN SISA KEWAJIBAN & TAGIHAN SISA KLIRING',
    `Ref Kliring: ${debt.settlement_ref || debt.credit_id} | Tanggal Cetak: ${today}`
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const intro = `Yang bertanda tangan di bawah ini menerangkan rincian kewajiban Sisa Kliring (RESIGNED_DEBT) atas nama eks-anggota berikut:`;
  const introLines = doc.splitTextToSize(intro, pageWidth - margin * 2);
  doc.text(introLines, margin, y);
  y += introLines.length * 4 + 2;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    body: [
      ['Nama Eks-Anggota', debt.nama || '-'],
      ['NRP / Nomor Referensi', debt.nrp || '-'],
      ['Satker / Unit', debt.satker || '-'],
      ['Tanggal Kliring Keluar', debt.settlement_date || debt.opened_date || '-'],
      ['Jatuh Tempo Pelunasan', `${debt.due_date || '-'}${debt.is_overdue ? ' (LEWAT JATUH TEMPO)' : ''}`],
      ['Status Keanggotaan', debt.membership_status || 'RESIGNED_DEBT'],
    ],
    styles: { fontSize: 8.5, cellPadding: 2 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55, fillColor: [248, 250, 252] },
      1: { cellWidth: 132 },
    },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 32) + 5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('A. RINGKASAN SISA KEWAJIBAN SISA KLIRING', margin, y);
  y += 2;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    head: [['Keterangan', 'Nominal']],
    body: [
      ['Pokok Awal Sisa Kliring (Hasil Waterfall Kliring)', formatCurrency(debt.total_principal_accumulated)],
      ['Total Angsuran Masuk', formatCurrency(debt.total_paid)],
      ['SISA KEWAJIBAN YANG HARUS DILUNASI', formatCurrency(debt.remaining_balance)],
    ],
    headStyles: { fillColor: [180, 83, 9], textColor: 255, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
    columnStyles: {
      0: { cellWidth: 122 },
      1: { halign: 'right', cellWidth: 65, fontStyle: 'bold' },
    },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 24) + 5;

  if (debt.waterfall?.allocations && debt.waterfall.allocations.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('B. RINCIAN ALOKASI WATERFALL SAAT KLIRING', margin, y);
    y += 2;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      head: [['Pos Kewajiban', 'Sisa Awal', 'Dipotong Simpanan', 'Masuk Sisa Kliring']],
      body: debt.waterfall.allocations.map((a) => [
        a.credit_type ? formatFlexibleCreditLabel(a.credit_type) : a.label,
        formatCurrency(a.original_remaining),
        formatCurrency(a.allocated_offset),
        formatCurrency(a.residual_uncovered),
      ]),
      headStyles: { fillColor: [30, 41, 59], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
      },
    });
    y = ((doc as any).lastAutoTable?.finalY ?? y + 24) + 5;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('C. RIWAYAT ANGSURAN TERCATAT', margin, y);
  y += 2;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    head: [['Angsuran', 'Tanggal', 'Metode', 'Referensi', 'Nominal']],
    body:
      debt.installments.length === 0
        ? [['Belum ada pembayaran angsuran tercatat', '-', '-', '-', formatCurrency(0)]]
        : debt.installments.map((inst) => [
            `Angsuran ke-${inst.installment_number}`,
            inst.date,
            inst.method,
            inst.ref || '-',
            formatCurrency(inst.amount),
          ]),
    headStyles: { fillColor: [15, 23, 42], textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    columnStyles: { 4: { halign: 'right' } },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 24) + 5;

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  const noteText =
    'Catatan: Surat Keterangan Lunas & Bebas Tanggungan hanya diterbitkan setelah Sisa Kliring bernilai Rp 0 (RESIGNED). Apabila terdapat hak SHU tahun berjalan yang dibekukan pada saat RAT, hak SHU tersebut terlebih dahulu dikompensasikan untuk mengurangi sisa kewajiban ini.';
  const noteLines = doc.splitTextToSize(noteText, pageWidth - margin * 2);
  doc.text(noteLines, margin, y);
  y += noteLines.length * 3.8 + 4;

  drawPdfSignatures(doc, y, debt.nama, debt.nrp, `Dicetak tanggal: ${today}`);
  doc.save(`Surat-Tagihan-Sisa-Kliring-${debt.nrp || debt.member_id}.pdf`);
}

function generateBeritaAcaraKliringPdf(
  item: MemberSettlementHistoryItem,
  profile: KoperasiProfile
): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [215, 330],
  });
  const margin = 14;
  const pageWidth = doc.internal.pageSize.getWidth();
  const memberName = item.nama || item.anggota?.nama || '-';
  const memberNrp = item.nrp || item.anggota?.nrp || '-';
  const memberSatker = item.satker || item.anggota?.satker || '-';
  const typeInfo = formatSettlementTypeLabel(item.settlement_type);

  let y = drawPdfHeader(
    doc,
    profile,
    'BERITA ACARA KLIRING PENGUNDURAN DIRI ANGGOTA (3 MESIN)',
    `Ref: ${item.settlement_ref || item.id} | Tanggal Kliring: ${item.settlement_date || '-'}`
  );

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    body: [
      ['Nama Anggota', memberName],
      ['NRP / Satker', `${memberNrp} / ${memberSatker}`],
      ['Jenis Penyelesaian', typeInfo.label],
      ['Metode Pembayaran', item.payment_method || '-'],
      ['Status Keanggotaan Saat Ini', item.membership_status || item.anggota?.membership_status || '-'],
    ],
    styles: { fontSize: 8.5, cellPadding: 2 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55, fillColor: [248, 250, 252] },
      1: { cellWidth: 132 },
    },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 30) + 5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('A. RINGKASAN KOMPENSASI 3 MESIN', margin, y);
  y += 2;

  const totalLoans = Number(item.total_loans || 0);
  const totalFlex = Number(item.total_flexible_credits || 0);
  const totalObligations = Number(item.total_obligations ?? totalLoans + totalFlex);

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    head: [['Komponen 3 Mesin', 'Nominal']],
    body: [
      ['Total Hak Simpanan (Mesin 2 — Ditutup ke Rp 0)', formatCurrency(item.total_savings || 0)],
      ['Kewajiban Pinjaman Berjadwal (Mesin 1)', formatCurrency(totalLoans)],
      ['Kewajiban Piutang Bergulir (Mesin 3)', formatCurrency(totalFlex)],
      ['Total Kewajiban Gabungan (Mesin 1 + Mesin 3)', formatCurrency(totalObligations)],
      [
        Number(item.net_amount || 0) >= 0
          ? 'Selisih Bersih (Surplus / Impas)'
          : 'Selisih Defisit',
        formatCurrency(item.net_amount || 0),
      ],
    ],
    headStyles: { fillColor: [15, 30, 54], textColor: 255, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 30) + 5;

  if (item.waterfall?.allocations && item.waterfall.allocations.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('B. RINCIAN WATERFALL KLIRING DEFISIT', margin, y);
    y += 2;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      head: [['Pos Kewajiban', 'Sisa Awal', 'Dipotong Simpanan', 'Sisa Kliring']],
      body: item.waterfall.allocations.map((a) => [
        a.credit_type ? formatFlexibleCreditLabel(a.credit_type) : a.label,
        formatCurrency(a.original_remaining),
        formatCurrency(a.allocated_offset),
        formatCurrency(a.residual_uncovered),
      ]),
      headStyles: { fillColor: [180, 83, 9], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8 },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
      },
    });
    y = ((doc as any).lastAutoTable?.finalY ?? y + 25) + 5;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('C. BASIS SHU TAHUN BERJALAN YANG DIBEKUKAN', margin, y);
  y += 2;

  const shuSav = item.shu_basis_savings;
  const shuUsaha = item.shu_basis_usaha;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    body: [
      ['Tahun Buku SHU & Status', `${item.shu_eligible_year || '-'} — ${item.shu_status || 'PENDING_RAT'}`],
      [
        'Basis Modal Simpanan (Pokok/Wajib/Belanja/Lebaran)',
        shuSav
          ? `${formatCurrency(shuSav.total)} (P: ${formatCurrency(shuSav.pokok)}, W: ${formatCurrency(shuSav.wajib)}, B: ${formatCurrency(shuSav.belanja)}, L: ${formatCurrency(shuSav.lebaran)})`
          : '-',
      ],
      [
        'Basis Kontribusi Usaha YTD (Belanja & Jasa Pinjaman)',
        shuUsaha
          ? `Belanja POS: ${formatCurrency(shuUsaha.ytd_shopping)} | Jasa Pinjaman: ${formatCurrency(shuUsaha.ytd_loan_margin)}`
          : '-',
      ],
      [
        'Realisasi SHU RAT (Setelah Tutup Buku)',
        `Dibagikan: ${formatCurrency(item.shu_distributed_amount || 0)} | Dikompensasi Utang: ${formatCurrency(item.shu_compensated_amount || 0)}`,
      ],
    ],
    styles: { fontSize: 8, cellPadding: 2 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 68, fillColor: [248, 250, 252] },
      1: { cellWidth: 119 },
    },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 28) + 5;

  if (item.admin_notes || item.waterfall_notes) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const notesLines = doc.splitTextToSize(
      `Catatan: ${item.admin_notes || item.waterfall_notes || '-'}`,
      pageWidth - margin * 2
    );
    doc.text(notesLines, margin, y);
    y += notesLines.length * 3.8 + 4;
  }

  drawPdfSignatures(
    doc,
    y,
    memberName,
    memberNrp,
    `Tanggal Kliring: ${item.settlement_date || getTodayJakartaYmd()}`
  );
  doc.save(`Berita-Acara-Kliring-${memberNrp}-${item.settlement_date || 'dok'}.pdf`);
}

function generateSuratKeteranganLunasPdf(
  item: MemberSettlementHistoryItem,
  profile: KoperasiProfile
): void {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [215, 330],
  });
  const margin = 16;
  const pageWidth = doc.internal.pageSize.getWidth();
  const memberName = item.nama || item.anggota?.nama || '-';
  const memberNrp = item.nrp || item.anggota?.nrp || '-';
  const memberSatker = item.satker || item.anggota?.satker || '-';
  const today = getTodayJakartaYmd();

  let y = drawPdfHeader(
    doc,
    profile,
    'SURAT KETERANGAN LUNAS & BEBAS TANGGUNGAN',
    `Nomor Referensi: SKL-${item.settlement_ref || item.id}`
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  const opening = `Pengurus ${profile.nama_koperasi || DEFAULT_KOPERASI_PROFILE.nama_koperasi} dengan ini menerangkan secara resmi bahwa mantan anggota di bawah ini telah menyelesaikan seluruh proses kliring pengunduran diri dan dinyatakan LUNAS serta BEBAS TANGGUNGAN pada seluruh mesin pembukuan koperasi:`;
  const openLines = doc.splitTextToSize(opening, pageWidth - margin * 2);
  doc.text(openLines, margin, y);
  y += openLines.length * 4.5 + 4;

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    body: [
      ['Nama Lengkap', memberName],
      ['NRP / Nomor Referensi', memberNrp],
      ['Satker / Unit', memberSatker],
      ['Tanggal Kliring Keluar', item.settlement_date || '-'],
      ['Status Akhir Keanggotaan', 'RESIGNED (Keluar Final — Lunas)'],
      ['Sisa Simpanan / Pinjaman / Piutang', 'Rp 0 (Seluruh Rekening Ditutup & Lunas)'],
    ],
    styles: { fontSize: 9, cellPadding: 2.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 64, fillColor: [241, 245, 249] },
      1: { cellWidth: 119 },
    },
  });
  y = ((doc as any).lastAutoTable?.finalY ?? y + 36) + 6;

  const shuNote =
    item.shu_status === 'PENDING_RAT'
      ? `Hak SHU Tahun Buku ${item.shu_eligible_year || '-'} tetap dibekukan (status PENDING_RAT) dan akan diselesaikan sesuai keputusan Rapat Anggota Tahunan (RAT).`
      : `Status SHU Tahun Buku ${item.shu_eligible_year || '-'}: ${item.shu_status || '-'} (Dibagikan: ${formatCurrency(item.shu_distributed_amount || 0)}, Kompensasi Utang: ${formatCurrency(item.shu_compensated_amount || 0)}).`;

  const closingLines = doc.splitTextToSize(
    `Demikian Surat Keterangan Lunas & Bebas Tanggungan ini diterbitkan untuk dipergunakan sebagaimana mestinya. ${shuNote}`,
    pageWidth - margin * 2
  );
  doc.text(closingLines, margin, y);
  y += closingLines.length * 4.5 + 8;

  drawPdfSignatures(doc, y, memberName, memberNrp, `Diterbitkan tanggal: ${today}`);
  doc.save(`Surat-Keterangan-Lunas-${memberNrp}.pdf`);
}

export default function SettlementClearance() {
  const { showToast } = useFeedback();

  const [activeTab, setActiveTab] = useState<ClearanceTab>('clearance');
  const [profile, setProfile] = useState<KoperasiProfile>(DEFAULT_KOPERASI_PROFILE);

  // Tab 1 state (Kliring 3 Mesin)
  const [members, setMembers] = useState<Anggota[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>('');
  const [selectedMember, setSelectedMember] = useState<Anggota | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [summary, setSummary] = useState<SettlementSummary | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isClearanceModalOpen, setIsClearanceModalOpen] = useState(false);

  // Tab 2 state (Daftar Penagihan Eks-Anggota RESIGNED_DEBT)
  const [residualDebts, setResidualDebts] = useState<ResidualDebtItem[]>([]);
  const [residualStatusFilter, setResidualStatusFilter] =
    useState<ResidualStatusFilter>('ACTIVE');
  const [residualSearch, setResidualSearch] = useState('');
  const [loadingResidual, setLoadingResidual] = useState(false);
  const [selectedResidualDebt, setSelectedResidualDebt] =
    useState<ResidualDebtItem | null>(null);

  // Tab 3 state (Riwayat Kliring)
  const [historyItems, setHistoryItems] = useState<MemberSettlementHistoryItem[]>([]);
  const [historySearch, setHistorySearch] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);

  const printRef = useRef<HTMLDivElement>(null);
  const processingRef = useRef(false);

  const loadCandidates = useCallback(async (forceRefresh = false) => {
    try {
      const activeMembers = await getSyncedActiveMembers(
        forceRefresh ? { forceRefresh: true } : undefined
      );
      const eligible = activeMembers.filter(
        (m) =>
          !['RESIGNED', 'RESIGNED_DEBT'].includes(
            String(m.membership_status || '').trim().toUpperCase()
          )
      );
      setMembers(eligible);
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat daftar anggota aktif.');
    }
  }, []);

  const loadResidualDebts = useCallback(
    async (statusFilter: ResidualStatusFilter = residualStatusFilter) => {
      setLoadingResidual(true);
      try {
        const list = await settlementService.getResidualDebts(statusFilter);
        setResidualDebts(list);
      } catch (err: any) {
        showToast(err?.message || 'Gagal memuat daftar penagihan Sisa Kliring.', 'error');
      } finally {
        setLoadingResidual(false);
      }
    },
    [residualStatusFilter, showToast]
  );

  const loadHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const rows = await settlementService.getSettlementHistory();
      setHistoryItems(rows);
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat riwayat kliring anggota.', 'error');
    } finally {
      setLoadingHistory(false);
    }
  }, [showToast]);

  useEffect(() => {
    getKoperasiProfile()
      .then((p) => setProfile(p))
      .catch(() => {});
    loadCandidates();
    loadResidualDebts('ACTIVE');
    loadHistory();
  }, [loadCandidates, loadResidualDebts, loadHistory]);

  const handleSelectMember = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const mId = e.target.value;
    setSelectedMemberId(mId);
    setSummary(null);
    setError(null);
    setSuccess(null);

    if (!mId) {
      setSelectedMember(null);
      return;
    }

    const member = members.find((m) => m.id === mId) || null;
    setSelectedMember(member);
    if (!member) return;

    setLoadingPreview(true);
    try {
      const data = await settlementService.getSettlementByMember(member.id);
      setSummary(data);
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat preview kliring 3 Mesin.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleConfirmSettlement = async (payload: ProcessClearanceSettlementPayload) => {
    if (!selectedMember || processingRef.current) return;
    processingRef.current = true;
    setError(null);
    try {
      const result = await settlementService.processClearanceSettlement(payload);
      const nextStatus = result.membership_status || 'RESIGNED';
      const successMsg =
        nextStatus === 'RESIGNED_DEBT'
          ? `Kliring defisit bertahap selesai. ${selectedMember.nama} berstatus RESIGNED_DEBT dan tercatat di Tab Penagihan Eks-Anggota (Sisa Kliring).`
          : `Kliring atomik 3 Mesin selesai. ${selectedMember.nama} resmi keluar final (RESIGNED).`;

      setSuccess(successMsg);
      showToast(successMsg, 'success');
      setSummary(null);
      setSelectedMember(null);
      setSelectedMemberId('');

      await Promise.all([
        loadCandidates(true),
        loadResidualDebts(residualStatusFilter),
        loadHistory(),
      ]);
    } finally {
      processingRef.current = false;
    }
  };

  const handlePrintPreview = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    window.print();
  };

  const filteredMembers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return members;
    return members.filter(
      (m) =>
        m.nama.toLowerCase().includes(q) ||
        String(m.nrp || '').toLowerCase().includes(q) ||
        String(m.satker || '').toLowerCase().includes(q) ||
        String(m.nomor_referensi || '').toLowerCase().includes(q)
    );
  }, [members, searchTerm]);

  const filteredResidualDebts = useMemo(() => {
    const q = residualSearch.trim().toLowerCase();
    if (!q) return residualDebts;
    return residualDebts.filter(
      (d) =>
        d.nama.toLowerCase().includes(q) ||
        d.nrp.toLowerCase().includes(q) ||
        String(d.satker || '').toLowerCase().includes(q) ||
        String(d.settlement_ref || '').toLowerCase().includes(q)
    );
  }, [residualDebts, residualSearch]);

  const residualStats = useMemo(() => {
    const activeRows = residualDebts.filter((d) => d.credit_status === 'ACTIVE');
    return {
      count: activeRows.length,
      totalRemaining: activeRows.reduce((sum, d) => sum + d.remaining_balance, 0),
      overdueCount: activeRows.filter((d) => d.is_overdue).length,
    };
  }, [residualDebts]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return historyItems;
    return historyItems.filter((item) => {
      const nama = String(item.nama || item.anggota?.nama || '').toLowerCase();
      const nrp = String(item.nrp || item.anggota?.nrp || '').toLowerCase();
      const tipe = String(item.settlement_type || '').toLowerCase();
      const ref = String(item.settlement_ref || '').toLowerCase();
      return (
        nama.includes(q) ||
        nrp.includes(q) ||
        tipe.includes(q) ||
        ref.includes(q)
      );
    });
  }, [historyItems, historySearch]);

  const handleResidualFilterChange = (nextFilter: ResidualStatusFilter) => {
    setResidualStatusFilter(nextFilter);
    loadResidualDebts(nextFilter);
  };

  return (
    <AdminLayout>
      <div className="space-y-6 print:hidden">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              Kliring Anggota Keluar &amp; Penagihan Sisa Kliring
            </h1>
            <p className="text-sm text-gray-500 mt-0.5">
              Penyelesaian atomik 3 Mesin (Simpanan, Pinjaman Berjadwal, Piutang Bergulir), pembekuan
              SHU tahun berjalan, dan kontrol piutang <code>RESIGNED_DEBT</code>.
            </p>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="bg-white rounded-xl border border-gray-200 p-1.5 flex flex-wrap gap-1.5 shadow-sm">
          <button
            type="button"
            onClick={() => setActiveTab('clearance')}
            className={`flex-1 min-w-[200px] px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
              activeTab === 'clearance'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <Users className="w-4 h-4" />
            Kliring Anggota Keluar (3 Mesin)
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('residual_debts')}
            className={`flex-1 min-w-[220px] px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
              activeTab === 'residual_debts'
                ? 'bg-amber-600 text-white shadow-sm'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <CalendarClock className="w-4 h-4" />
            Penagihan Eks-Anggota (RESIGNED_DEBT)
            {residualStats.count > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                  activeTab === 'residual_debts'
                    ? 'bg-white text-amber-700'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {residualStats.count}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`flex-1 min-w-[200px] px-4 py-2.5 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 transition-colors ${
              activeTab === 'history'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <History className="w-4 h-4" />
            Riwayat Kliring &amp; Surat Keterangan ({historyItems.length})
          </button>
        </div>

        {/* Feedback Alerts */}
        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 p-4 rounded-xl flex items-center gap-2.5 text-sm">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div className="bg-green-50 border border-green-200 text-green-700 p-4 rounded-xl flex items-center gap-2.5 text-sm">
            <CheckCircle className="w-5 h-5 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        {/* TAB 1: KLIRING 3 MESIN */}
        {activeTab === 'clearance' && (
          <div className="space-y-6">
            {/* Candidate Selector */}
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                    Cari Anggota Aktif (NRP / Nama / Satker)
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Search className="h-4 w-4 text-gray-400" />
                    </div>
                    <input
                      type="text"
                      placeholder="Ketik NRP, Nama, atau Satker..."
                      className="pl-9 w-full rounded-lg border border-gray-300 px-3.5 py-2.5 text-sm bg-gray-50/50 focus:border-blue-500 focus:ring-blue-500"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                    Pilih Anggota untuk Kliring 3 Mesin
                  </label>
                  <select
                    value={selectedMemberId}
                    onChange={handleSelectMember}
                    className="w-full rounded-lg border border-gray-300 px-3.5 py-2.5 text-sm bg-white font-medium focus:border-blue-500 focus:ring-blue-500"
                  >
                    <option value="">-- Pilih Anggota ({filteredMembers.length} kandidat aktif) --</option>
                    {filteredMembers.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.nrp} - {m.nama} {m.satker ? `(${m.satker})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {loadingPreview && (
              <div className="bg-white rounded-xl border border-gray-200 py-12 text-center text-gray-500 text-sm">
                Memuat kalkulasi posisi 3 Mesin &amp; basis SHU anggota...
              </div>
            )}

            {!loadingPreview && summary && selectedMember && (
              <div className="space-y-6">
                {/* 4 Executive Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-emerald-50 rounded-xl p-5 border border-emerald-200 shadow-sm">
                    <p className="text-emerald-800 text-xs font-semibold uppercase tracking-wide">
                      1. Hak Simpanan (Mesin 2)
                    </p>
                    <p className="text-2xl font-bold text-emerald-700 mt-1.5">
                      {formatCurrency(summary.total_savings)}
                    </p>
                    <p className="text-[11px] text-emerald-700 mt-1">
                      Termasuk Pokok, Wajib, Lebaran, &amp; Belanja (Legal Keluar)
                    </p>
                  </div>

                  <div className="bg-orange-50 rounded-xl p-5 border border-orange-200 shadow-sm">
                    <p className="text-orange-800 text-xs font-semibold uppercase tracking-wide">
                      2. Pinjaman Berjadwal (Mesin 1)
                    </p>
                    <p className="text-2xl font-bold text-orange-700 mt-1.5">
                      {formatCurrency(summary.total_loans)}
                    </p>
                    <p className="text-[11px] text-orange-700 mt-1">
                      {summary.loan_details.length} akad pinjaman aktif
                    </p>
                  </div>

                  <div className="bg-amber-50 rounded-xl p-5 border border-amber-200 shadow-sm">
                    <p className="text-amber-900 text-xs font-semibold uppercase tracking-wide">
                      3. Piutang Bergulir (Mesin 3)
                    </p>
                    <p className="text-2xl font-bold text-amber-800 mt-1.5">
                      {formatCurrency(summary.total_flexible_credits)}
                    </p>
                    <p className="text-[11px] text-amber-800 mt-1">
                      {summary.flexible_credit_details.length} pos piutang bergulir aktif
                    </p>
                  </div>

                  <div
                    className={`rounded-xl p-5 border shadow-sm ${
                      summary.net_settlement > 0
                        ? 'bg-blue-50 border-blue-200'
                        : summary.net_settlement === 0
                        ? 'bg-slate-50 border-slate-300'
                        : 'bg-red-50 border-red-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold uppercase tracking-wide text-gray-800">
                        Net Settlement
                      </p>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          summary.net_settlement > 0
                            ? 'bg-blue-100 text-blue-800'
                            : summary.net_settlement === 0
                            ? 'bg-slate-200 text-slate-800'
                            : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {summary.net_settlement > 0
                          ? 'SURPLUS'
                          : summary.net_settlement === 0
                          ? 'IMPAS'
                          : 'DEFISIT'}
                      </span>
                    </div>
                    <p
                      className={`text-2xl font-black mt-1.5 ${
                        summary.net_settlement > 0
                          ? 'text-blue-700'
                          : summary.net_settlement === 0
                          ? 'text-slate-800'
                          : 'text-red-700'
                      }`}
                    >
                      {formatCurrency(summary.net_settlement)}
                    </p>
                    <p className="text-[11px] text-gray-700 mt-1">
                      {summary.net_settlement > 0
                        ? 'Kas keluar diserahkan ke anggota.'
                        : summary.net_settlement === 0
                        ? 'Hak & kewajiban impas Rp 0.'
                        : 'Pilih PAY_NOW atau Sisa Kliring (INSTALLMENT).'}
                    </p>
                  </div>
                </div>

                {/* Frozen SHU Preview Card */}
                {summary.shu_preview && (
                  <div className="bg-indigo-50/70 rounded-xl border border-indigo-200 p-5 shadow-sm">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-indigo-200/70">
                      <div className="flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-indigo-600" />
                        <h3 className="font-bold text-indigo-950 text-sm">
                          Hak SHU Tahun Berjalan yang Dibekukan (Tahun Buku{' '}
                          {summary.shu_preview.shu_eligible_year})
                        </h3>
                      </div>
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                        {summary.shu_preview.shu_status}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 text-xs text-indigo-950">
                      <div className="bg-white/80 rounded-lg p-3 border border-indigo-100 space-y-1">
                        <p className="font-bold text-indigo-900">
                          Basis Modal Simpanan (Sebelum Ditutup Rp 0):
                        </p>
                        <p>
                          Pokok: <strong>{formatCurrency(summary.shu_preview.basis_savings.pokok)}</strong>{' '}
                          | Wajib: <strong>{formatCurrency(summary.shu_preview.basis_savings.wajib)}</strong>
                        </p>
                        <p>
                          Belanja:{' '}
                          <strong>{formatCurrency(summary.shu_preview.basis_savings.belanja)}</strong> |
                          Lebaran:{' '}
                          <strong>{formatCurrency(summary.shu_preview.basis_savings.lebaran)}</strong> |
                          Total:{' '}
                          <strong className="text-indigo-700">
                            {formatCurrency(summary.shu_preview.basis_savings.total)}
                          </strong>
                        </p>
                      </div>
                      <div className="bg-white/80 rounded-lg p-3 border border-indigo-100 space-y-1">
                        <p className="font-bold text-indigo-900">Basis Kontribusi Usaha YTD:</p>
                        <p>
                          Belanja POS YTD:{' '}
                          <strong>{formatCurrency(summary.shu_preview.basis_usaha.ytd_shopping)}</strong>{' '}
                          | Jasa Pinjaman YTD:{' '}
                          <strong>
                            {formatCurrency(summary.shu_preview.basis_usaha.ytd_loan_margin)}
                          </strong>
                        </p>
                        <p className="text-[11px] text-indigo-700">
                          {summary.shu_preview.estimated_shu_note ||
                            'Dibekukan untuk RAT akhir tahun; dipotong ke SISA_KLIRING bila masih berutang.'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                {/* 3-Engine Detail Tables */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                  {/* Mesin 2: Simpanan */}
                  <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    <div className="px-4 py-3 border-b border-gray-200 bg-gray-50">
                      <h3 className="font-bold text-gray-800 text-sm">
                        Mesin 2: Rincian Simpanan
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold text-gray-600">Jenis</th>
                            <th className="px-3 py-2 text-right font-semibold text-gray-600">Saldo</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {summary.deposit_details.map((d, idx) => (
                            <tr key={d.id || d.deposit_type_id || idx}>
                              <td className="px-3 py-2.5 text-gray-900">
                                <span className="font-semibold">
                                  {d.deposit_code ? `[${d.deposit_code}] ` : ''}
                                  {d.deposit_name}
                                </span>
                                <span className="block text-[11px] text-gray-500 mt-0.5">
                                  {formatDepositUsageBadge(d.usage_mode, d.can_be_withdrawn)}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold text-emerald-700">
                                {formatCurrency(d.total_amount)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Mesin 1: Pinjaman Berjadwal */}
                  <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    <div className="px-4 py-3 border-b border-gray-200 bg-gray-50">
                      <h3 className="font-bold text-gray-800 text-sm">
                        Mesin 1: Pinjaman Berjadwal
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold text-gray-600">Akad</th>
                            <th className="px-3 py-2 text-right font-semibold text-gray-600">Sisa Pokok</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {summary.loan_details.length === 0 ? (
                            <tr>
                              <td colSpan={2} className="px-3 py-6 text-center text-gray-500">
                                Tidak ada pinjaman berjadwal aktif
                              </td>
                            </tr>
                          ) : (
                            summary.loan_details.map((l, idx) => (
                              <tr key={l.loan_id || idx}>
                                <td className="px-3 py-2.5 text-gray-900">
                                  <span className="font-semibold">{l.loan_number || '-'}</span>
                                  <span className="block text-[11px] text-gray-500">
                                    {l.loan_type_name || l.purpose} ({l.tenor} bln)
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right font-semibold text-orange-700">
                                  {formatCurrency(Math.max(0, Math.abs(l.remaining_balance)))}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Mesin 3: Piutang Bergulir */}
                  <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                    <div className="px-4 py-3 border-b border-gray-200 bg-gray-50">
                      <h3 className="font-bold text-gray-800 text-sm">
                        Mesin 3: Piutang Bergulir
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold text-gray-600">Pos Piutang</th>
                            <th className="px-3 py-2 text-right font-semibold text-gray-600">Sisa</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {summary.flexible_credit_details.length === 0 ? (
                            <tr>
                              <td colSpan={2} className="px-3 py-6 text-center text-gray-500">
                                Tidak ada piutang bergulir aktif
                              </td>
                            </tr>
                          ) : (
                            summary.flexible_credit_details.map((fc, idx) => (
                              <tr key={fc.credit_id || idx}>
                                <td className="px-3 py-2.5 text-gray-900">
                                  <span className="font-semibold">
                                    {formatFlexibleCreditLabel(fc.credit_type)}
                                  </span>
                                  <span className="block text-[11px] text-gray-500">
                                    Jatuh tempo: {fc.due_date || '-'}
                                    {fc.is_overdue ? ' (Lewat Tempo)' : ''}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-right font-semibold text-amber-800">
                                  {formatCurrency(fc.remaining_balance)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {/* Live Waterfall Preview (when Deficit) */}
                {summary.net_settlement < 0 &&
                  summary.waterfall_preview &&
                  summary.waterfall_preview.allocations.length > 0 && (
                    <div className="bg-white rounded-xl shadow-sm border border-amber-200 overflow-hidden">
                      <div className="px-4 py-3 border-b border-amber-200 bg-amber-50 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-bold text-amber-950 text-sm">
                          Simulasi Waterfall Defisit (Jika Memilih Opsi Cicilan Sisa Kliring / RESIGNED_DEBT)
                        </h3>
                        <span className="text-xs font-semibold text-amber-900">
                          Prioritas: Bon Toko → Gagal Debet (Dana Talangan) → Bayar Sendiri → Pinjaman
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-xs">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-4 py-2 text-left font-semibold text-gray-600">#</th>
                              <th className="px-4 py-2 text-left font-semibold text-gray-600">Pos Kewajiban</th>
                              <th className="px-4 py-2 text-right font-semibold text-gray-600">Sisa Awal</th>
                              <th className="px-4 py-2 text-right font-semibold text-emerald-700">Dipotong Simpanan</th>
                              <th className="px-4 py-2 text-right font-semibold text-red-700">Masuk Sisa Kliring</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {summary.waterfall_preview.allocations.map((a, idx) => (
                              <tr key={a.item_id || idx}>
                                <td className="px-4 py-2 text-gray-500">{a.priority_rank ?? idx + 1}</td>
                                <td className="px-4 py-2 font-medium text-gray-900">
                                  {a.credit_type ? formatFlexibleCreditLabel(a.credit_type) : a.label}
                                </td>
                                <td className="px-4 py-2 text-right">
                                  {formatCurrency(a.original_remaining)}
                                </td>
                                <td className="px-4 py-2 text-right font-semibold text-emerald-700">
                                  {formatCurrency(a.allocated_offset)}
                                </td>
                                <td className="px-4 py-2 text-right font-bold text-red-700">
                                  {formatCurrency(a.residual_uncovered)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                {/* Action Bar */}
                <div className="flex flex-wrap gap-3 pt-2 justify-end">
                  <button
                    type="button"
                    onClick={handlePrintPreview}
                    className="px-5 py-2.5 bg-gray-100 text-gray-800 rounded-lg hover:bg-gray-200 flex items-center text-sm font-semibold border border-gray-300"
                  >
                    <Printer className="w-4 h-4 mr-2" />
                    Cetak Lembar Preview (F4)
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsClearanceModalOpen(true)}
                    disabled={Boolean(summary.already_cleared)}
                    className="px-6 py-2.5 rounded-lg text-white text-sm font-semibold flex items-center bg-blue-600 hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed shadow-sm"
                  >
                    <CheckCircle className="w-4 h-4 mr-2" />
                    Proses Kliring Pengunduran Diri
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: DAFTAR PENAGIHAN EKS-ANGGOTA (RESIGNED_DEBT) */}
        {activeTab === 'residual_debts' && (
          <div className="space-y-5">
            {/* KPI Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
                <p className="text-xs font-semibold text-amber-800 uppercase">
                  Debitur RESIGNED_DEBT Aktif
                </p>
                <p className="text-2xl font-bold text-amber-900 mt-1">
                  {residualStats.count} Orang
                </p>
              </div>
              <div className="bg-white border border-gray-200 rounded-xl p-4">
                <p className="text-xs font-semibold text-gray-600 uppercase">
                  Total Sisa Piutang SISA_KLIRING
                </p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {formatCurrency(residualStats.totalRemaining)}
                </p>
              </div>
              <div className="bg-red-50 border border-red-200 rounded-xl p-4">
                <p className="text-xs font-semibold text-red-700 uppercase">
                  Melewati Jatuh Tempo
                </p>
                <p className="text-2xl font-bold text-red-800 mt-1">
                  {residualStats.overdueCount} Debitur
                </p>
              </div>
            </div>

            {/* Filter & Search Bar */}
            <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={residualSearch}
                  onChange={(e) => setResidualSearch(e.target.value)}
                  placeholder="Cari NRP, Nama, Satker, atau Ref Kliring..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-gray-300 focus:border-amber-500 focus:ring-amber-500"
                />
              </div>
              <div className="flex items-center gap-2">
                {(['ACTIVE', 'PAID', 'ALL'] as ResidualStatusFilter[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => handleResidualFilterChange(st)}
                    className={`px-3 py-2 rounded-lg text-xs font-semibold border ${
                      residualStatusFilter === st
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {st === 'ACTIVE' ? 'Aktif' : st === 'PAID' ? 'Lunas' : 'Semua'}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => loadResidualDebts(residualStatusFilter)}
                  className="p-2 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50"
                  title="Muat Ulang"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingResidual ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Table */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">
                        Eks-Anggota
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">
                        Jatuh Tempo
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">
                        Pokok Awal / Terbayar
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">
                        Sisa SISA_KLIRING
                      </th>
                      <th className="px-4 py-3 text-center text-xs font-semibold text-gray-600 uppercase">
                        Angsuran ke-n
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">
                        Aksi Penagihan
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {loadingResidual ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                          Memuat data piutang Sisa Kliring...
                        </td>
                      </tr>
                    ) : filteredResidualDebts.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-gray-500">
                          Tidak ada data piutang Sisa Kliring untuk filter ini.
                        </td>
                      </tr>
                    ) : (
                      filteredResidualDebts.map((debt) => {
                        const dueBadge = getDueDateStatusBadge(
                          debt.due_date,
                          debt.is_overdue,
                          debt.credit_status
                        );
                        return (
                          <tr key={debt.credit_id} className="hover:bg-gray-50/70">
                            <td className="px-4 py-3">
                              <p className="font-bold text-gray-900">{debt.nama}</p>
                              <p className="text-xs text-gray-500">
                                NRP: {debt.nrp} {debt.satker ? `• ${debt.satker}` : ''}
                              </p>
                              <p className="text-[11px] text-gray-400">
                                Kliring: {debt.settlement_date || debt.opened_date}{' '}
                                {debt.settlement_ref ? `(${debt.settlement_ref})` : ''}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-semibold text-gray-800 text-xs">
                                {debt.due_date || '-'}
                              </p>
                              <span
                                className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${dueBadge.badgeClass}`}
                              >
                                {dueBadge.label}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right text-xs">
                              <p className="font-semibold text-gray-800">
                                {formatCurrency(debt.total_principal_accumulated)}
                              </p>
                              <p className="text-emerald-700">
                                Terbayar: {formatCurrency(debt.total_paid)}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <p
                                className={`text-sm font-extrabold ${
                                  debt.remaining_balance === 0
                                    ? 'text-emerald-700'
                                    : debt.is_overdue
                                    ? 'text-red-700'
                                    : 'text-amber-800'
                                }`}
                              >
                                {formatCurrency(debt.remaining_balance)}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-center text-xs">
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-gray-100 text-gray-800 font-semibold">
                                {debt.installment_count}x tercatat
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="flex flex-wrap justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setSelectedResidualDebt(debt)}
                                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <Banknote className="w-3.5 h-3.5" />
                                  {debt.credit_status === 'ACTIVE'
                                    ? `Angsuran ke-${debt.installment_count + 1}`
                                    : 'Riwayat Angsuran'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => generateSuratTagihanPdf(debt, profile)}
                                  className="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  Cetak Surat Tagihan (PDF)
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: RIWAYAT KLIRING & SURAT KETERANGAN */}
        {activeTab === 'history' && (
          <div className="space-y-4">
            <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Cari NRP, Nama, Ref Kliring, atau Jenis Settlement..."
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-gray-300 focus:border-blue-500 focus:ring-blue-500"
                />
              </div>
              <button
                type="button"
                onClick={loadHistory}
                className="px-3 py-2 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <RefreshCw className={`w-4 h-4 ${loadingHistory ? 'animate-spin' : ''}`} />
                Muat Ulang
              </button>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">
                        Tanggal &amp; Anggota
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">
                        Tipe Kliring &amp; Status
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">
                        Ringkasan 3 Mesin
                      </th>
                      <th className="px-4 py-3 text-left text-xs font-semibold text-gray-600 uppercase">
                        Status SHU RAT
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-semibold text-gray-600 uppercase">
                        Dokumen PDF
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white">
                    {loadingHistory ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                          Memuat riwayat kliring anggota...
                        </td>
                      </tr>
                    ) : filteredHistory.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                          Belum ada riwayat kliring anggota keluar.
                        </td>
                      </tr>
                    ) : (
                      filteredHistory.map((item) => {
                        const memberName = item.nama || item.anggota?.nama || '-';
                        const memberNrp = item.nrp || item.anggota?.nrp || '-';
                        const memberSatker = item.satker || item.anggota?.satker || '';
                        const currentMembership = String(
                          item.membership_status || item.anggota?.membership_status || ''
                        )
                          .trim()
                          .toUpperCase();
                        const suratLunasUnlocked =
                          Boolean(item.surat_lunas_unlocked) || currentMembership === 'RESIGNED';
                        const typeBadge = formatSettlementTypeLabel(item.settlement_type);
                        const shuBadge = formatShuStatusBadge(item.shu_status);
                        const totalObligations = Number(
                          item.total_obligations ??
                            Number(item.total_loans || 0) + Number(item.total_flexible_credits || 0)
                        );

                        return (
                          <tr key={item.id} className="hover:bg-gray-50/70">
                            <td className="px-4 py-3">
                              <p className="font-bold text-gray-900">{memberName}</p>
                              <p className="text-xs text-gray-500">
                                NRP: {memberNrp} {memberSatker ? `• ${memberSatker}` : ''}
                              </p>
                              <p className="text-[11px] text-gray-400">
                                Tgl: {item.settlement_date || '-'}{' '}
                                {item.settlement_ref ? `• ${item.settlement_ref}` : ''}
                              </p>
                            </td>
                            <td className="px-4 py-3 space-y-1">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border ${typeBadge.badgeClass}`}
                              >
                                {typeBadge.label}
                              </span>
                              <div>
                                <span
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                    suratLunasUnlocked
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-amber-100 text-amber-900'
                                  }`}
                                >
                                  {suratLunasUnlocked ? (
                                    <>
                                      <Unlock className="w-3 h-3" /> RESIGNED
                                    </>
                                  ) : (
                                    <>
                                      <Lock className="w-3 h-3" />{' '}
                                      {currentMembership || 'RESIGNED_DEBT'}
                                    </>
                                  )}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-xs">
                              <p className="text-emerald-700">
                                Simpanan: {formatCurrency(item.total_savings || 0)}
                              </p>
                              <p className="text-orange-700">
                                Kewajiban: {formatCurrency(totalObligations)}
                              </p>
                              <p className="font-bold text-gray-900">
                                Net: {formatCurrency(item.net_amount || 0)}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-xs">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold ${shuBadge.badgeClass}`}
                              >
                                {shuBadge.label}
                              </span>
                              <p className="text-[11px] text-gray-500 mt-1">
                                Tahun Buku: {item.shu_eligible_year || '-'}
                              </p>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="flex flex-col items-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => generateBeritaAcaraKliringPdf(item, profile)}
                                  className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-800 text-xs font-semibold inline-flex items-center gap-1.5"
                                >
                                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                                  Berita Acara Kliring (PDF)
                                </button>

                                {suratLunasUnlocked ? (
                                  <button
                                    type="button"
                                    onClick={() => generateSuratKeteranganLunasPdf(item, profile)}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                                  >
                                    <FileCheck2 className="w-3.5 h-3.5" />
                                    Surat Keterangan Lunas &amp; Bebas Tanggungan (PDF)
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled
                                    title="Terkunci — Sisa Kliring Belum Lunas"
                                    className="px-3 py-1.5 rounded-lg bg-gray-100 border border-gray-300 text-gray-500 text-xs font-semibold inline-flex items-center gap-1.5 cursor-not-allowed"
                                  >
                                    <Lock className="w-3.5 h-3.5" />
                                    Terkunci — Sisa Kliring Belum Lunas
                                    {item.residual_credit && item.residual_credit.remaining_balance > 0
                                      ? ` (${formatCurrency(item.residual_credit.remaining_balance)})`
                                      : ''}
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Printable Settlement F4 Template */}
      {!loadingPreview && summary && selectedMember && (
        <div className="hidden print:block">
          <ClearancePrintTemplate
            ref={printRef}
            member={selectedMember}
            summary={summary}
            profile={profile}
          />
        </div>
      )}

      {/* Tab 1 Clearance Action Modal */}
      {selectedMember && summary && (
        <ClearanceActionModal
          isOpen={isClearanceModalOpen}
          onClose={() => setIsClearanceModalOpen(false)}
          summary={summary}
          member={selectedMember}
          onConfirmSettlement={handleConfirmSettlement}
        />
      )}

      {/* Tab 2 Residual Debt Payment & Cancel Modal */}
      <ResidualDebtPaymentModal
        isOpen={Boolean(selectedResidualDebt)}
        onClose={() => setSelectedResidualDebt(null)}
        debt={selectedResidualDebt}
        onSuccess={async () => {
          await Promise.all([loadResidualDebts(residualStatusFilter), loadHistory()]);
        }}
      />
    </AdminLayout>
  );
}
