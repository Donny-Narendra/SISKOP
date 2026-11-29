import jsPDF from 'jspdf';
import {
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../services/settingsService';
import type { FailedDebitTransaction } from '../services/failedDebitService';

export interface FailedDebitReceiptMember {
  nrp: string;
  nama: string;
  pangkat?: string | null;
}

export interface FailedDebitReceiptParams {
  transaction: FailedDebitTransaction;
  member: FailedDebitReceiptMember;
  koperasiProfile?: Partial<KoperasiProfile> | null;
  mode?: 'print' | 'download';
}

const INDONESIAN_MONTHS = [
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

const TERBILANG_UNITS = [
  '',
  'Satu',
  'Dua',
  'Tiga',
  'Empat',
  'Lima',
  'Enam',
  'Tujuh',
  'Delapan',
  'Sembilan',
  'Sepuluh',
  'Sebelas',
];

const formatId = (amount: number = 0): string =>
  Math.round(Number(amount) || 0).toLocaleString('id-ID');

function terbilangInteger(num: number): string {
  const n = Math.floor(num);
  if (n === 0) return '';
  if (n < 12) return TERBILANG_UNITS[n];
  if (n < 20) return `${terbilangInteger(n - 10)} Belas`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return `${TERBILANG_UNITS[tens]} Puluh${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 200) {
    const rem = n - 100;
    return `Seratus${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return `${TERBILANG_UNITS[hundreds]} Ratus${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 2000) {
    const rem = n - 1000;
    return `Seribu${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 1_000_000) {
    const thousands = Math.floor(n / 1000);
    const rem = n % 1000;
    return `${terbilangInteger(thousands)} Ribu${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 1_000_000_000) {
    const millions = Math.floor(n / 1_000_000);
    const rem = n % 1_000_000;
    return `${terbilangInteger(millions)} Juta${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }
  if (n < 1_000_000_000_000) {
    const billions = Math.floor(n / 1_000_000_000);
    const rem = n % 1_000_000_000;
    return `${terbilangInteger(billions)} Miliar${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
  }

  const trillions = Math.floor(n / 1_000_000_000_000);
  const rem = n % 1_000_000_000_000;
  return `${terbilangInteger(trillions)} Triliun${rem > 0 ? ` ${terbilangInteger(rem)}` : ''}`;
}

/**
 * Mengonversi nominal angka menjadi kalimat terbilang Rupiah dalam Bahasa Indonesia.
 */
export function terbilangRupiah(angka: number): string {
  const numeric = Math.round(Number(angka) || 0);
  if (numeric === 0) {
    return 'Nol Rupiah';
  }
  if (numeric < 0) {
    return `Minus ${terbilangInteger(Math.abs(numeric))} Rupiah`;
  }
  return `${terbilangInteger(numeric)} Rupiah`;
}

/**
 * Memformat tanggal YYYY-MM-DD (atau ISO string) menjadi DD MMMM YYYY dalam Bahasa Indonesia tanpa pergeseran zona waktu.
 */
export function formatReceiptDateId(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (match) {
    const year = match[1];
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);
    const monthName = INDONESIAN_MONTHS[monthIndex];
    if (monthName && !Number.isNaN(day) && day >= 1 && day <= 31) {
      return `${day} ${monthName} ${year}`;
    }
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return trimmed;
  }

  return `${parsed.getDate()} ${INDONESIAN_MONTHS[parsed.getMonth()]} ${parsed.getFullYear()}`;
}

/**
 * Memformat label metode pembayaran ke format yang mudah dibaca pada kwitansi.
 */
export function formatReceiptPaymentMethod(method?: string | null): string {
  const trimmed = String(method || '').trim();
  if (!trimmed) return 'Tunai';

  const normalized = trimmed.toLowerCase();
  if (normalized === 'tunai') return 'Tunai';
  if (normalized === 'transfer' || normalized === 'transfer_bank') {
    return 'Transfer Bank';
  }
  if (normalized === 'potong_gaji') return 'Potong Gaji';

  return trimmed;
}

/**
 * Menentukan nomor kwitansi dari transaksi atau fallback KW-GD-<8-char-uppercase-id>.
 */
export function resolveReceiptNumber(
  transaction: Pick<FailedDebitTransaction, 'id' | 'receipt_number'>
): string {
  const explicit = String(transaction.receipt_number || '').trim();
  if (explicit) return explicit;

  const fallbackPrefix = String(transaction.id || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 8)
    .toUpperCase();

  return `KW-GD-${fallbackPrefix || '00000000'}`;
}

/**
 * Membersihkan karakter tidak aman untuk nama berkas PDF kwitansi gagal debet.
 */
export function sanitizeReceiptFilename(receiptNo: string, nrp: string): string {
  const sanitizePart = (val: string, fallback: string): string => {
    const clean = String(val || '')
      .trim()
      .replace(/[/\\:*?"<>|\s]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '');
    return clean || fallback;
  };

  const cleanReceipt = sanitizePart(receiptNo, 'KW-GD');
  const cleanNrp = sanitizePart(nrp, 'ANGGOTA');
  return `Kwitansi_Gagal_Debet_${cleanReceipt}_${cleanNrp}.pdf`;
}

/**
 * Menghasilkan dokumen PDF Kwitansi Pembayaran / Pelunasan Gagal Debet berukuran A5 Landscape (210mm x 148mm).
 */
export function generateFailedDebitReceiptPdf(
  params: FailedDebitReceiptParams
): jsPDF {
  const { transaction, member, koperasiProfile, mode = 'print' } = params;

  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a5',
  });

  const pageWidth = 210;
  const pageHeight = 148;
  const margin = 12;
  const contentWidth = pageWidth - margin * 2; // 186mm
  const centerX = pageWidth / 2; // 105mm

  const profile = {
    nama_koperasi:
      String(koperasiProfile?.nama_koperasi || '').trim() ||
      DEFAULT_KOPERASI_PROFILE.nama_koperasi,
    alamat:
      String(koperasiProfile?.alamat || '').trim() ||
      DEFAULT_KOPERASI_PROFILE.alamat,
    telepon:
      koperasiProfile?.telepon !== undefined
        ? String(koperasiProfile.telepon || '').trim()
        : DEFAULT_KOPERASI_PROFILE.telepon,
  };

  const receiptNo = resolveReceiptNumber(transaction);
  const formattedDate = formatReceiptDateId(
    transaction.tx_date || transaction.created_at
  );
  const paymentMethod = formatReceiptPaymentMethod(transaction.payment_method);
  const description =
    String(transaction.description || '').trim() ||
    'Pembayaran Angsuran Dana Talangan Gagal Debet';

  const amount = Math.max(0, Math.round(Number(transaction.amount) || 0));
  const balanceAfter = Math.max(
    0,
    Math.round(Number(transaction.balance_after) || 0)
  );
  const balanceBefore = balanceAfter + amount;
  const isPaidOff = balanceAfter === 0;

  // 1. Kop Surat Koperasi
  let y = 12;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(profile.nama_koperasi.toUpperCase(), centerX, y, {
    align: 'center',
  });

  y += 4.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const addressLines = doc.splitTextToSize(profile.alamat, contentWidth - 16);
  const firstAddressLine = addressLines[0] || '';
  doc.text(firstAddressLine, centerX, y, { align: 'center' });

  if (profile.telepon) {
    y += 3.8;
    doc.text(`Telp: ${profile.telepon}`, centerX, y, { align: 'center' });
  }

  // Garis pemisah ganda
  const lineY = y + 3.2;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.7);
  doc.line(margin, lineY, pageWidth - margin, lineY);
  doc.setDrawColor(71, 85, 105);
  doc.setLineWidth(0.25);
  doc.line(margin, lineY + 1.2, pageWidth - margin, lineY + 1.2);

  // 2. Judul & Nomor Kwitansi
  y = lineY + 6.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    'BUKTI KWITANSI PEMBAYARAN / PELUNASAN GAGAL DEBET',
    centerX,
    y,
    { align: 'center' }
  );

  y += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(30, 41, 59);
  doc.text(`No. Kwitansi : ${receiptNo}`, margin, y);
  doc.setFont('helvetica', 'normal');
  doc.text(`Tanggal Bayar : ${formattedDate}`, pageWidth - margin, y, {
    align: 'right',
  });

  y += 2.5;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.line(margin, y, pageWidth - margin, y);

  // 3. Blok Informasi Pembayar & Rincian Mutasi
  const labelX = margin;
  const colonX = margin + 34;
  const valueX = margin + 37;
  const valueWidth = contentWidth - 37;

  const memberIdentity = `${member.nama || 'Anggota'} (NRP: ${member.nrp || '-'}${
    member.pangkat ? ` • ${member.pangkat}` : ''
  })`;

  y += 5.2;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Telah Terima Dari', labelX, y);
  doc.text(':', colonX, y);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  const memberLines = doc.splitTextToSize(memberIdentity, valueWidth);
  doc.text(memberLines[0] || memberIdentity, valueX, y);

  y += 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text('Metode Pembayaran', labelX, y);
  doc.text(':', colonX, y);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(paymentMethod, valueX, y);

  y += 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(71, 85, 105);
  doc.text('Keterangan', labelX, y);
  doc.text(':', colonX, y);
  doc.setTextColor(30, 41, 59);
  const descLines = doc
    .splitTextToSize(description, valueWidth)
    .slice(0, 2);
  descLines.forEach((line: string, idx: number) => {
    doc.text(line, valueX, y + idx * 4.1);
  });
  y += (descLines.length - 1) * 4.1;

  // 4. Kotak Rincian Saldo (3 Baris)
  const boxY = Math.max(y + 4.5, 62);
  const terbilangText = `Terbilang: ${terbilangRupiah(amount)}`;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.8);
  const terbilangLines = doc
    .splitTextToSize(terbilangText, contentWidth - 10)
    .slice(0, 2);

  const boxHeight = 25.5 + (terbilangLines.length > 1 ? 3.8 : 0);

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.roundedRect(margin, boxY, contentWidth, boxHeight, 2, 2, 'FD');

  const boxLeft = margin + 4;
  const boxRight = pageWidth - margin - 4;

  // Baris 1: Saldo Sebelum Bayar
  let rowY = boxY + 5.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Saldo Talangan Sebelum Bayar', boxLeft, rowY);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(15, 23, 42);
  doc.text(`Rp ${formatId(balanceBefore)}`, boxRight, rowY, {
    align: 'right',
  });

  // Baris 2: Jumlah Dibayarkan Saat Ini + Terbilang
  rowY += 6;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(4, 120, 87);
  doc.text('Jumlah Dibayarkan Saat Ini', boxLeft, rowY);
  doc.text(`Rp ${formatId(amount)}`, boxRight, rowY, { align: 'right' });

  rowY += 4.3;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.8);
  doc.setTextColor(51, 65, 85);
  terbilangLines.forEach((line: string, idx: number) => {
    doc.text(line, boxLeft, rowY + idx * 3.6);
  });
  rowY += (terbilangLines.length - 1) * 3.6;

  // Pemisah tipis sebelum Baris 3
  const innerLineY = rowY + 2.4;
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.25);
  doc.line(boxLeft, innerLineY, boxRight, innerLineY);

  // Baris 3: Sisa Hutang Talangan Akhir + Badge LUNAS jika 0
  rowY = innerLineY + 5.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('Sisa Hutang Talangan Akhir', boxLeft, rowY);

  const balanceAfterStr = `Rp ${formatId(balanceAfter)}`;
  if (isPaidOff) {
    const badgeW = 20;
    const badgeH = 5;
    const badgeX = boxRight - badgeW;
    const badgeY = rowY - 3.7;
    doc.setFillColor(220, 252, 231);
    doc.setDrawColor(22, 163, 74);
    doc.setLineWidth(0.35);
    doc.roundedRect(badgeX, badgeY, badgeW, badgeH, 1.2, 1.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(21, 128, 61);
    doc.text('[ LUNAS ]', badgeX + badgeW / 2, rowY - 0.3, {
      align: 'center',
    });

    doc.setFontSize(9);
    doc.text(balanceAfterStr, badgeX - 3, rowY, { align: 'right' });
  } else {
    doc.setTextColor(180, 83, 9);
    doc.text(balanceAfterStr, boxRight, rowY, { align: 'right' });
  }

  // 5. Blok Pengesahan Tanda Tangan
  const sigTopY = Math.max(boxY + boxHeight + 7, 107);
  const leftSigX = 56;
  const rightSigX = 154;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  doc.text('Penyetor / Anggota', leftSigX, sigTopY, { align: 'center' });
  doc.text('Petugas / Bendahara Koperasi', rightSigX, sigTopY, {
    align: 'center',
  });

  const sigNameY = Math.min(sigTopY + 19, pageHeight - 13);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text(`( ${member.nama || 'Anggota'} )`, leftSigX, sigNameY, {
    align: 'center',
  });
  doc.setFont('helvetica', 'normal');
  doc.text('( .................................... )', rightSigX, sigNameY, {
    align: 'center',
  });

  // 6. Footer Timestamp
  const printTimestamp = new Date().toLocaleString('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Dicetak otomatis oleh SIMKOP pada ${printTimestamp} | Bukti Pembayaran Gagal Debet`,
    margin,
    pageHeight - 5.5
  );

  // 7. Output
  if (mode === 'print') {
    doc.autoPrint();
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      const blobUrl = doc.output('bloburl');
      window.open(String(blobUrl), '_blank', 'noopener,noreferrer');
    }
  } else {
    doc.save(sanitizeReceiptFilename(receiptNo, member.nrp));
  }

  return doc;
}
