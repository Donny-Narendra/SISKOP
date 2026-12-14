import { useEffect, useState, useCallback, useMemo } from 'react';
import { Link, useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  X,
  Search,
  Copy,
  Check,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Receipt,
  Wallet,
  CreditCard,
  Clock,
  FileText,
  RefreshCw,
  Landmark,
  Users,
  UserX,
  ArrowRight,
  Layers,
  RotateCcw,
  ExternalLink,
  Download,
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  getCashFlowReferenceBreakdown,
  isFlexibleCreditCategory,
  isLoanDisbursementCategory,
  isLoanInstallmentCategory,
  isMemberDepositBatchCategory,
  type CashFlowReferenceBreakdown,
} from '../../services/cashFlowAuditService';
import {
  buildCashFlowJournalEntry,
  buildLoanVoucherJournal,
  extractTopupCompensationLoanNumbers,
  extractTopupDisbursementDetails,
  type DoubleEntryVoucher,
  type JournalLineItem,
} from '../../utils/journalAccountMapper';
import { formatTanggalLahir, formatTanggalLahirWithAge } from '../../utils/dateUtils';
import {
  formatPosPaymentSchemeLabel,
  isPosCashSaleCategory,
  sanitizePosTerminology,
} from '../../utils/posCashFlowFormat';
import { isMemberClearanceCategory } from '../../utils/clearanceCashFlowFormat';
import { isCancellationReversalCategory } from '../../utils/depositCashFlowFormat';

export interface CashFlowReferenceModalItem {
  id: string;
  tanggal: string;
  referensi: string;
  deskripsi: string;
  kategori: string;
  unit_usaha: string;
  kas_masuk: number;
  kas_keluar: number;
  reference_id?: string | null;
  direction?: 'in' | 'out';
  created_at?: string;
  isOpeningRow?: boolean;
}

export interface CashFlowReferenceModalProps {
  cashFlowItem: CashFlowReferenceModalItem | null;
  onClose: () => void;
  /** Optional preloaded breakdown for deterministic SSR unit testing */
  initialBreakdown?: CashFlowReferenceBreakdown | null;
  /** Optional list of related cash flow rows for a single loan contract */
  relatedCashFlows?: CashFlowReferenceModalItem[];
  /** Optional contract number/label displayed on the multi-journal switcher */
  contractLabel?: string;
  /** Optional callback when header CF-... badge is clicked while already on Laporan Keuangan */
  onFilterRefInReport?: (refCode: string) => void;
}

interface CashFlowReferenceModalInternalProps extends CashFlowReferenceModalProps {
  currentPathname?: string;
  onNavigate?: (to: string) => void;
}

const SAVINGS_LEDGER_ROUTE = '/admin/compliance-matrix';
const LOAN_LEDGER_ROUTE = '/admin/loan-matrix';
const FINANCE_REPORT_ROUTE = '/admin/laporan-keuangan';
const LOAN_APPROVAL_ROUTE = '/admin/approval';
const FAILED_DEBIT_ROUTE = '/admin/gagal-debet';

const buildLoanApprovalDetailUrl = (loanNumber: string): string => {
  const params = new URLSearchParams();
  params.set('tab', 'history');
  params.set('loanNo', loanNumber);
  params.set('openDetail', '1');
  return `${LOAN_APPROVAL_ROUTE}?${params.toString()}`;
};

const extractIsoDateParam = (
  rawCreatedAt?: string | null,
  rawTanggal?: string | null
): string => {
  const candidates = [rawCreatedAt, rawTanggal];
  for (const cand of candidates) {
    const trimmed = String(cand || '').trim();
    if (!trimmed) continue;
    const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd) return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
    const dmy = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dmy) {
      return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    }
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  return '';
};

const getContractJournalChipLabel = (item: CashFlowReferenceModalItem): string => {
  const isOut = item.direction === 'out' || item.kas_keluar > 0;
  if (isOut || isLoanDisbursementCategory(item.kategori)) {
    return String(item.kategori || '').toLowerCase().includes('pembiayaan')
      ? 'Pembiayaan'
      : 'Pencairan';
  }
  const angMatch = String(item.deskripsi || '').match(/\bAngsuran\s*ke-(\d+)\b/i);
  if (angMatch?.[1]) {
    return `Angsuran ke-${angMatch[1]}`;
  }
  const blnMatch = String(item.deskripsi || '').match(/\bBln\s*ke-(\d+)\b/i);
  if (blnMatch?.[1]) {
    return `Bln ke-${blnMatch[1]}`;
  }
  return 'Angsuran';
};

const buildFinanceReportUrl = (
  refCode: string,
  createdAt?: string | null,
  tanggal?: string | null
): string => {
  const params = new URLSearchParams();
  if (refCode) params.set('search', refCode);
  const txDate = extractIsoDateParam(createdAt, tanggal);
  if (txDate) params.set('date', txDate);
  const qs = params.toString();
  return qs ? `${FINANCE_REPORT_ROUTE}?${qs}` : FINANCE_REPORT_ROUTE;
};

const formatRp = (n: number): string =>
  'Rp ' + Math.round(n).toLocaleString('id-ID');

const LONG_MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

const extractYearMonthFromDate = (
  raw?: string | null
): { year: number; month: number } | null => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const ymd = trimmed.match(/^(\d{4})-(\d{2})(?:-\d{2})?/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) {
      return { year, month };
    }
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  return { year: parsed.getFullYear(), month: parsed.getMonth() + 1 };
};

const formatDateLongId = (raw?: string | null): string => {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';
  const ymdMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[2]);
    const day = Number(ymdMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${day} ${LONG_MONTH_NAMES_ID[month - 1]} ${year}`;
    }
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return trimmed;
  return `${parsed.getDate()} ${LONG_MONTH_NAMES_ID[parsed.getMonth()]} ${parsed.getFullYear()}`;
};

const formatDateTimeId = (raw?: string | null): string => {
  if (!raw) return '-';
  const d = new Date(raw);
  if (isNaN(d.getTime())) return String(raw);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatPaymentMethodLabel = (method?: string | null): string => {
  const m = String(method || '').trim().toLowerCase();
  if (!m) return '-';
  if (m === 'transfer' || m === 'transfer_bank') return 'Transfer Bank';
  if (m === 'tunai') return 'Tunai Kasir';
  if (m === 'potong_gaji') return 'Potong Gaji';
  return String(method);
};

const extractFlexibleDueDateFromNotes = (raw?: string | null): string | null => {
  const match = String(raw || '').match(/Batas\s+waktu\s*:\s*(\d{4}-\d{2}-\d{2})/i);
  return match?.[1] || null;
};

const formatHeaderCategoryLabel = (category?: string | null): string => {
  const catUpper = String(category || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (catUpper === 'TALANGAN_GAGAL_DEBET') {
    return 'Gagal Debet (Dana Talangan)';
  }
  if (catUpper === 'PELUNASAN_GAGAL_DEBET') {
    return 'Pelunasan Gagal Debet (Dana Talangan)';
  }
  if (
    catUpper === 'PENCAIRAN_BAYAR_SENDIRI' ||
    catUpper === 'FLEXIBLE_CREDIT_DISBURSEMENT'
  ) {
    return 'Pencairan Bayar Sendiri (Piutang Bergulir)';
  }
  if (
    catUpper === 'ANGSURAN_BAYAR_SENDIRI' ||
    catUpper === 'FLEXIBLE_CREDIT_REPAYMENT'
  ) {
    return 'Angsuran Bayar Sendiri (Piutang Bergulir)';
  }
  if (catUpper === 'PELUNASAN_BON_TOKO') {
    return 'Pelunasan Bon Toko';
  }
  if (catUpper === 'PELUNASAN_SISA_KLIRING') {
    return 'Pelunasan Sisa Kliring';
  }
  if (isPosCashSaleCategory(category)) {
    return 'Penjualan POS';
  }
  if (isMemberDepositBatchCategory(category)) {
    return 'Setoran Anggota';
  }
  if (isMemberClearanceCategory(category)) {
    return 'Kliring Anggota Keluar';
  }
  if (isCancellationReversalCategory(category)) {
    return 'Koreksi / Pembatalan';
  }
  if (isLoanInstallmentCategory(category)) {
    return 'Angsuran Pinjaman';
  }
  if (isLoanDisbursementCategory(category)) {
    const lower = String(category || '').toLowerCase();
    return lower.includes('pembiayaan') ? 'Pembiayaan Barang' : 'Pencairan Pinjaman';
  }
  const clean = String(category || '').trim();
  return clean ? sanitizePosTerminology(clean) : '-';
};

const getDepositTypeBadgeClass = (code?: string | null): string => {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'POKOK' || c === 'SP') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  }
  if (c === 'WAJIB' || c === 'SW') {
    return 'bg-blue-50 text-blue-700 border-blue-200';
  }
  if (c === 'BELANJA' || c === 'SB') {
    return 'bg-purple-50 text-purple-700 border-purple-200';
  }
  if (c === 'LEBARAN' || c === 'SL' || c === 'SHR') {
    return 'bg-amber-50 text-amber-800 border-amber-200';
  }
  if (c === 'PINJAMAN') {
    return 'bg-indigo-50 text-indigo-700 border-indigo-200';
  }
  return 'bg-slate-100 text-slate-700 border-slate-200';
};

const getJournalLineDescription = (
  line: JournalLineItem,
  voucher: DoubleEntryVoucher,
  item: CashFlowReferenceModalItem,
  breakdown: CashFlowReferenceBreakdown | null
): string => {
  if (line.note) return line.note;

  const accountLower = line.accountName.toLowerCase();
  if (accountLower.startsWith('kas brankas')) {
    if (line.side === 'DEBET') {
      return 'Penerimaan kas masuk ke brankas koperasi';
    }
    if (accountLower.includes('pencairan bersih')) {
      return 'Kas bersih diserahkan kepada peminjam';
    }
    return 'Pengeluaran kas keluar dari brankas koperasi';
  }

  if (
    accountLower.includes('lunas kompensasi') ||
    (voucher.title?.toLowerCase().includes('top-up') &&
      accountLower.includes('piutang pinjaman lama'))
  ) {
    return 'Pelunasan sisa pinjaman lama via kompensasi top-up';
  }

  if (
    accountLower.includes('piutang pinjaman baru') ||
    accountLower.includes('potongan pencairan pinjaman baru')
  ) {
    return 'Pengakuan / kompensasi pokok pinjaman baru';
  }

  return sanitizePosTerminology(
    breakdown?.journal?.description || item.deskripsi || voucher.title || '-'
  );
};

const buildSubsidiarySummaryRows = (
  breakdown: CashFlowReferenceBreakdown | null
): Array<[string, string]> => {
  if (!breakdown) return [];

  switch (breakdown.kind) {
    case 'loan_disbursement': {
      const ld = breakdown.loanDisbursement;
      const isMesin3 = isFlexibleCreditCategory(breakdown.journal.category);
      if (isMesin3) {
        return [
          ['Sumber Buku Pembantu', 'Piutang Bergulir (Mesin 3)'],
          ['No. Siklus / Referensi', ld.loanNumber || '-'],
          ['Anggota', ld.member ? `${ld.member.nama} (${ld.member.nrp})` : '-'],
          ['Jenis Piutang Mesin 3', ld.loanTypeName || 'Pinjaman Bayar Sendiri (Piutang Bergulir)'],
          ['Pencairan & Total Akumulasi', `${formatRp(ld.amount)} (Akumulasi: ${formatRp(ld.principalAmount ?? ld.amount)})`],
          ['Riwayat Siklus & Status', `Penambahan ke-${ld.tenor} • ${ld.status === 'paid' ? 'Lunas' : 'Aktif'}`],
          ['Tanggal Pencairan', formatDateTimeId(ld.disbursedAt)],
        ];
      }
      const rows: Array<[string, string]> = [
        ['Sumber Buku Pembantu', 'Pencairan Pinjaman / Pembiayaan Anggota'],
        ['No. Kontrak', ld.loanNumber || '-'],
        ['Anggota Peminjam', ld.member ? `${ld.member.nama} (${ld.member.nrp})` : '-'],
        [
          'Jenis / Objek',
          ld.itemDescription
            ? `${ld.loanTypeName || 'Pembiayaan Barang'} (${ld.itemDescription})`
            : ld.loanTypeName || 'Pinjaman Anggota',
        ],
        ['Tenor & Status', `${ld.tenor} bulan • ${ld.status}`],
        ['Tanggal Pencairan', formatDateTimeId(ld.disbursedAt)],
      ];
      if (ld.topupSettlementAmount && ld.topupSettlementAmount > 0) {
        rows.push(
          ['Kompensasi Pinjaman Lama', `${ld.refinancedLoanNumber || '-'} (${formatRp(ld.topupSettlementAmount)})`],
          ['Pencairan Kas Bersih', formatRp(ld.netDisbursementAmount ?? ld.amount)]
        );
      }
      if (ld.costPrice !== undefined || ld.markupAmount !== undefined) {
        rows.push([
          'Harga Modal & Margin',
          `Modal ${formatRp(ld.costPrice ?? 0)} • Margin ${formatRp(ld.markupAmount ?? 0)}`,
        ]);
      }
      return rows;
    }

    case 'loan_installment': {
      const inst = breakdown.loanInstallment;
      const isMesin3 = isFlexibleCreditCategory(breakdown.journal.category);
      if (isMesin3) {
        const rows: Array<[string, string]> = [
          ['Sumber Buku Pembantu', 'Angsuran Piutang Bergulir (Mesin 3)'],
          ['No. Referensi / Siklus', inst.loanNumber || '-'],
          ['Anggota', inst.member ? `${inst.member.nama} (${inst.member.nrp})` : '-'],
          ['Jenis Piutang Mesin 3', inst.loanTypeName || 'Pinjaman Bayar Sendiri (Piutang Bergulir)'],
          [
            'Progres Angsuran',
            inst.periodNumber !== null ? `Angsuran ke-${inst.periodNumber}` : '-',
          ],
          [
            'Batas Waktu (due_date)',
            inst.dueDate ? `${formatDateLongId(inst.dueDate)} (${inst.dueDate})` : '-',
          ],
          ['Sisa Piutang & Status', `${inst.itemDescription || '-'} • ${inst.status === 'paid' ? 'Lunas' : 'Aktif'}`],
          ['Metode Pembayaran', formatPaymentMethodLabel(inst.paymentMethod)],
        ];
        return rows;
      }
      const rows: Array<[string, string]> = [
        ['Sumber Buku Pembantu', 'Angsuran Pinjaman / Pembiayaan Anggota'],
        ['No. Kontrak', inst.loanNumber || '-'],
        ['Anggota', inst.member ? `${inst.member.nama} (${inst.member.nrp})` : '-'],
        [
          'Jenis / Objek',
          inst.itemDescription
            ? `${inst.loanTypeName} (${inst.itemDescription})`
            : inst.loanTypeName,
        ],
        [
          'Periode Angsuran',
          inst.periodNumber !== null
            ? inst.tenor
              ? `Bulan ke-${inst.periodNumber} dari ${inst.tenor} Bln`
              : `Bulan ke-${inst.periodNumber}`
            : '-',
        ],
        [
          'Porsi Pokok & Margin',
          inst.principalPortion !== null || inst.marginPortion !== null
            ? `Pokok ${formatRp(inst.principalPortion ?? 0)} • Margin ${formatRp(inst.marginPortion ?? 0)}`
            : '-',
        ],
        ['Metode Pembayaran', formatPaymentMethodLabel(inst.paymentMethod)],
      ];
      if (inst.isTopupCompensation) {
        rows.push([
          'Keterangan Kompensasi',
          `Pelunasan Kompensasi Top-Up${inst.newLoanNumber ? ` (Pinjaman Baru ${inst.newLoanNumber})` : ''}`,
        ]);
      }
      return rows;
    }

    case 'individual_deposit': {
      const d = breakdown.individualDeposit;
      return [
        ['Sumber Buku Pembantu', 'Setoran Simpanan Anggota (Matriks)'],
        ['No. Kwitansi / Ref', d.receiptNumber || d.referenceNo || '-'],
        ['Anggota', `${d.nama} (${d.nrp})`],
        ['Jenis Simpanan', `${d.depositTypeName} (${d.depositTypeCode})`],
        ['Periode', `${d.periodLabel} (${d.shortPeriodLabel})`],
        ['Metode Pembayaran', formatPaymentMethodLabel(d.paymentMethod)],
        ['Nominal', formatRp(d.amount)],
      ];
    }

    case 'MEMBER_DEPOSIT_BATCH': {
      const mb = breakdown.memberDepositBatch;
      return [
        ['Sumber Buku Pembantu', mb.sourceMenu || 'Setoran Anggota'],
        ['No. Kwitansi', mb.receiptNumber || '-'],
        ['Anggota', `${mb.member.nama} (${mb.member.nrp})`],
        ['Metode Pembayaran', formatPaymentMethodLabel(mb.paymentMethod)],
        ['Jumlah Item Setoran', `${mb.items.length} baris rincian`],
        ['Total Setoran', formatRp(mb.totalAmount)],
        [
          'Status Rekonsiliasi',
          mb.isMatched ? 'Cocok dengan Jurnal Kas' : `Selisih ${formatRp(Math.abs(mb.difference))}`,
        ],
      ];
    }

    case 'deposit_withdrawal': {
      const w = breakdown.depositWithdrawal;
      return [
        ['Sumber Buku Pembantu', 'Penarikan / Pencairan Simpanan Perorangan'],
        ['No. Referensi', w.referenceNo || '-'],
        ['Anggota', w.member ? `${w.member.nama} (${w.member.nrp})` : '-'],
        ['Jenis Simpanan', `${w.depositTypeName} (${w.depositTypeCode})`],
        ['Metode Pembayaran', formatPaymentMethodLabel(w.paymentMethod)],
        ['Nominal Dicairkan', formatRp(w.amount)],
      ];
    }

    case 'bulk_lebaran_withdrawal': {
      const b = breakdown.bulkLebaranWithdrawal;
      return [
        ['Sumber Buku Pembantu', 'Pencairan Massal Simpanan Lebaran'],
        ['Nama Siklus', b.cycleName],
        ['Tanggal Pencairan', formatDateLongId(b.disbursementDate)],
        ['Jumlah Penerima', `${b.recipientCount} Anggota`],
        ['Total Dicairkan', formatRp(b.calculatedTotal)],
        [
          'Status Rekonsiliasi',
          b.isMatched ? 'Cocok dengan Jurnal Kas' : `Selisih ${formatRp(Math.abs(b.difference))}`,
        ],
      ];
    }

    case 'opening_savings': {
      const o = breakdown.openingSavings;
      return [
        ['Sumber Buku Pembantu', 'Saldo Awal Simpanan Anggota (Cut-Off)'],
        ['Simpanan Pokok', formatRp(o.byDepositType.pokok)],
        ['Simpanan Wajib', formatRp(o.byDepositType.wajib)],
        ['Simpanan Belanja', formatRp(o.byDepositType.belanja)],
        ['Simpanan Lebaran', formatRp(o.byDepositType.lebaran)],
        ['Total Rincian Anggota', `${formatRp(o.calculatedTotal)} (${o.memberRows.length} anggota)`],
        [
          'Status Rekonsiliasi',
          o.isMatched ? 'Cocok dengan Jurnal Kas' : `Selisih ${formatRp(Math.abs(o.difference))}`,
        ],
      ];
    }

    case 'pos_sale': {
      const p = breakdown.posSale;
      const schemeLabel =
        p.paymentSchemeLabel ||
        formatPosPaymentSchemeLabel({
          paymentScheme: p.paymentScheme,
          paidCash: p.paidCash,
          paidDeposit: p.paidDeposit,
          paidCredit: p.paidCredit,
        });
      return [
        ['Sumber Buku Pembantu', 'Transaksi Penjualan POS Kasir'],
        ['No. Struk POS', p.saleNumber],
        ['Skema Pembayaran', schemeLabel],
        ['Pembeli / Anggota', p.member ? `${p.member.nama} (${p.member.nrp})` : 'Pelanggan Umum'],
        ['Total Struk / Dibayar Tunai', `${formatRp(p.totalAmount)} (Tunai: ${formatRp(p.paidCash)})`],
        ['Jumlah Item Barang', `${p.items.length} item`],
      ];
    }

    case 'store_credit_payment': {
      const sc = breakdown.storeCreditPayment;
      const bonDueDate = extractFlexibleDueDateFromNotes(sc.notes);
      const rows: Array<[string, string]> = [
        ['Sumber Buku Pembantu', 'Pelunasan Bon Toko Anggota (Mesin 3)'],
        ['No. Kwitansi', sc.receiptNumber || '-'],
        ['Anggota', sc.member ? `${sc.member.nama} (${sc.member.nrp})` : '-'],
        ['Nota / Ref Terkait', sc.saleNumber || '-'],
        ['Pelunasan Dibayar', formatRp(sc.amount)],
        ['Sisa Piutang Bon', formatRp(sc.afterBalance ?? 0)],
      ];
      if (bonDueDate) {
        rows.push(['Batas Waktu (due_date)', `${formatDateLongId(bonDueDate)} (${bonDueDate})`]);
      }
      return rows;
    }

    case 'deposit_cancellation_reversal': {
      const cr = breakdown.cancellationReversal;
      return [
        ['Sumber Buku Pembantu', 'Jurnal Balik / Pembatalan Setoran'],
        ['Anggota', `${cr.memberName} (${cr.memberNrp})`],
        ['Simpanan & Periode', `${cr.depositTypeName} — ${cr.periodLabel}`],
        ['Nominal Dibatalkan', formatRp(cr.amount)],
        ['Alasan Pembatalan', cr.cancelReason || '-'],
        ['Admin / Ref Asli', `${cr.adminName} • ${cr.originalReferenceNo || '-'}`],
      ];
    }

    case 'cashier_shift': {
      const cs = breakdown.cashierShift;
      return [
        ['Sumber Buku Pembantu', 'Shift Kasir Retail'],
        ['No. Shift & Kasir', `${cs.shiftNumber} • ${cs.cashierName || '-'}`],
        ['Modal Awal / Kas Penjualan', `${formatRp(cs.initialCash)} / ${formatRp(cs.cashSales)}`],
        ['Kas Diharapkan vs Aktual', `${formatRp(cs.expectedCash)} vs ${formatRp(cs.actualCash)}`],
      ];
    }

    case 'MEMBER_CLEARANCE': {
      const mc = breakdown.memberClearance;
      return [
        ['Sumber Buku Pembantu', 'Kliring Pengunduran Diri Anggota'],
        ['Anggota', `${mc.member.nama} (${mc.member.nrp})`],
        ['Total Hak Simpanan', formatRp(mc.totalSavings)],
        ['Potong Kewajiban Utang', formatRp(mc.totalDebtOffset)],
        ['Net Settlement Kas', formatRp(Math.abs(mc.netSettlement))],
        [
          'Status Rekonsiliasi',
          mc.isMatched ? 'Cocok dengan Jurnal Kas' : `Selisih ${formatRp(Math.abs(mc.difference))}`,
        ],
      ];
    }

    case 'FAILED_DEBIT_DETAIL': {
      const fd = breakdown.failedDebitDetail;
      const fdDueDate = extractFlexibleDueDateFromNotes(fd.failedDebit.notes);
      const additionCount = fd.transactions.filter(
        (tx) => tx.tx_type === 'disbursement' || tx.tx_type === 'topup'
      ).length;
      const installmentCount = fd.transactions.filter(
        (tx) => tx.tx_type === 'payment'
      ).length;
      const rows: Array<[string, string]> = [
        ['Sumber Buku Pembantu', 'Gagal Debet (Dana Talangan) — Mesin 3'],
        ['Anggota', fd.member ? `${fd.member.nama} (${fd.member.nrp})` : '-'],
        ['Total Akumulasi Talangan', formatRp(fd.failedDebit.total_principal)],
        ['Total Terbayar / Sisa', `${formatRp(fd.failedDebit.total_paid)} / ${formatRp(fd.failedDebit.remaining_balance)}`],
      ];
      if (fdDueDate) {
        rows.push(['Batas Waktu (due_date)', `${formatDateLongId(fdDueDate)} (${fdDueDate})`]);
      }
      rows.push([
        'Riwayat Mutasi',
        `${fd.transactions.length} transaksi (${additionCount} penambahan, ${installmentCount} angsuran)`,
      ]);
      return rows;
    }

    case 'journal_only':
    default: {
      const j = breakdown.journal;
      return [
        ['Sumber Buku Pembantu', 'Metadata Jurnal Umum Arus Kas'],
        ['UUID Jurnal', j.id],
        ['Unit Usaha & Kategori', `${j.unitUsaha} • ${j.category}`],
        ['Reference ID Sumber', j.referenceId || '-'],
      ];
    }
  }
};

export interface ExportJournalReferencePdfParams {
  item: CashFlowReferenceModalItem;
  breakdown: CashFlowReferenceBreakdown | null;
  doubleEntryVoucher: DoubleEntryVoucher | null;
  autoSave?: boolean;
}

export function exportJournalReferencePdf({
  item,
  breakdown,
  doubleEntryVoucher,
  autoSave = true,
}: ExportJournalReferencePdfParams): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 14;

  const nominal = item.kas_masuk > 0 ? item.kas_masuk : item.kas_keluar;
  const isOutflow = item.direction === 'out' || item.kas_keluar > 0;
  const categoryLabel = formatHeaderCategoryLabel(item.kategori);
  const fullDescription = sanitizePosTerminology(
    breakdown?.journal?.description || item.deskripsi || '-'
  );

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text('BUKTI JURNAL UMUM & BUKU PEMBANTU REFERENSI', pageWidth / 2, y, {
    align: 'center',
  });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Sistem Informasi Koperasi (SIMKOP) • Unit Usaha: ${item.unit_usaha || breakdown?.journal?.unitUsaha || 'Umum'}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );
  y += 3;

  doc.setDrawColor(30, 41, 59);
  doc.setLineWidth(0.5);
  doc.line(margin, y, pageWidth - margin, y);
  y += 5.5;

  // Transaction Header Info
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'plain',
    styles: {
      fontSize: 8.5,
      cellPadding: 1.5,
      textColor: [30, 41, 59],
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 34, textColor: [71, 85, 105] },
      1: { cellWidth: 'auto' },
    },
    body: [
      ['Referensi', item.referensi || '-'],
      [
        'Tanggal',
        item.created_at || breakdown?.journal?.createdAt
          ? `${item.tanggal} (${formatDateTimeId(item.created_at || breakdown?.journal?.createdAt)})`
          : item.tanggal || '-',
      ],
      ['Kategori', `${categoryLabel} (${isOutflow ? 'Kas Keluar' : 'Kas Masuk'}: ${formatRp(nominal)})`],
      ['Uraian', fullDescription],
    ],
  });

  y = ((doc as any).lastAutoTable?.finalY ?? y + 24) + 6;

  // Double-Entry Table
  if (doubleEntryVoucher && doubleEntryVoucher.lines.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(
      `AYAT JURNAL UMUM (DOUBLE-ENTRY)${doubleEntryVoucher.title ? ` — ${doubleEntryVoucher.title}` : ''}`,
      margin,
      y
    );

    if (doubleEntryVoucher.isBalanced) {
      doc.setFontSize(8.5);
      doc.setTextColor(5, 150, 105);
      doc.text('STATUS: BALANCE', pageWidth - margin, y, { align: 'right' });
    }
    y += 2.5;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      styles: {
        fontSize: 8,
        cellPadding: 2.2,
        textColor: [30, 41, 59],
      },
      headStyles: {
        fillColor: [15, 23, 42],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { halign: 'left', cellWidth: 56 },
        1: { halign: 'left' },
        2: { halign: 'center', cellWidth: 18 },
        3: { halign: 'right', cellWidth: 28 },
        4: { halign: 'right', cellWidth: 28 },
      },
      head: [['Akun Pembukuan', 'Keterangan', 'Posisi', 'Debet (Rp)', 'Kredit (Rp)']],
      body: doubleEntryVoucher.lines.map((line) => [
        line.side === 'KREDIT' ? `    -> ${line.accountName}` : line.accountName,
        getJournalLineDescription(line, doubleEntryVoucher, item, breakdown),
        line.side,
        line.debit > 0 ? formatRp(line.debit) : '-',
        line.credit > 0 ? formatRp(line.credit) : '-',
      ]),
      foot: [
        [
          {
            content: 'TOTAL',
            colSpan: 2,
            styles: { fontStyle: 'bold', halign: 'right' },
          },
          {
            content: doubleEntryVoucher.isBalanced ? 'BALANCE' : 'TIDAK SEIMBANG',
            styles: {
              fontStyle: 'bold',
              halign: 'center',
              textColor: doubleEntryVoucher.isBalanced ? [5, 150, 105] : [185, 28, 28],
            },
          },
          {
            content: formatRp(doubleEntryVoucher.totalDebit),
            styles: { fontStyle: 'bold', halign: 'right' },
          },
          {
            content: formatRp(doubleEntryVoucher.totalCredit),
            styles: { fontStyle: 'bold', halign: 'right' },
          },
        ],
      ],
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
      },
    });

    y = ((doc as any).lastAutoTable?.finalY ?? y + 36) + 7;
  }

  // Subsidiary Ledger Summary
  const summaryRows = buildSubsidiarySummaryRows(breakdown);
  if (summaryRows.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('RINGKASAN SUMBER BUKU PEMBANTU TERKAIT', margin, y);
    y += 2.5;

    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      styles: {
        fontSize: 8,
        cellPadding: 2,
        textColor: [30, 41, 59],
      },
      headStyles: {
        fillColor: [51, 65, 85],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 52 },
        1: { halign: 'left' },
      },
      head: [['Atribut Sumber Buku Pembantu', 'Keterangan / Nilai']],
      body: summaryRows,
    });

    y = ((doc as any).lastAutoTable?.finalY ?? y + 30) + 6;
  }

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(
    `Dicetak dari Bukti Jurnal Referensi ${item.referensi || '-'} • ${new Date().toLocaleString('id-ID')}`,
    margin,
    Math.min(y, doc.internal.pageSize.getHeight() - 10)
  );

  if (autoSave) {
    const safeRef = String(item.referensi || 'JURNAL').replace(/[^a-zA-Z0-9_-]/g, '_');
    doc.save(`Bukti_Jurnal_${safeRef}.pdf`);
  }

  return doc;
}

function CashFlowReferenceModalContent({
  cashFlowItem,
  onClose,
  initialBreakdown = null,
  relatedCashFlows,
  contractLabel,
  onFilterRefInReport,
  currentPathname = '',
  onNavigate,
}: CashFlowReferenceModalInternalProps) {
  const inRouter = useInRouterContext();
  const navigateTo = (url: string) => {
    if (onNavigate) {
      onNavigate(url);
    } else if (typeof window !== 'undefined') {
      window.location.assign(url);
    }
  };
  const [activeCashFlowItem, setActiveCashFlowItem] =
    useState<CashFlowReferenceModalItem | null>(cashFlowItem);
  const [breakdown, setBreakdown] = useState<CashFlowReferenceBreakdown | null>(
    initialBreakdown
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [copied, setCopied] = useState<boolean>(false);
  const [copiedReceipt, setCopiedReceipt] = useState<boolean>(false);
  const [downloadingPdf, setDownloadingPdf] = useState<boolean>(false);

  useEffect(() => {
    setActiveCashFlowItem(cashFlowItem);
  }, [cashFlowItem]);

  const activeItem = activeCashFlowItem;

  const loadBreakdown = useCallback(async () => {
    if (!activeItem) return;
    setLoading(true);
    setError(null);
    try {
      const amount =
        activeItem.kas_masuk > 0
          ? activeItem.kas_masuk
          : activeItem.kas_keluar;
      const direction: 'in' | 'out' =
        activeItem.direction ?? (activeItem.kas_keluar > 0 ? 'out' : 'in');
      const data = await getCashFlowReferenceBreakdown({
        id: activeItem.id,
        category: activeItem.kategori,
        amount,
        direction,
        description: activeItem.deskripsi,
        reference_id: activeItem.reference_id ?? null,
        referensi: activeItem.referensi,
        unit_usaha: activeItem.unit_usaha,
        created_at: activeItem.created_at || activeItem.tanggal,
      });
      setBreakdown(data);
    } catch (err: any) {
      setError(
        err?.message || 'Gagal memuat rincian buku pembantu untuk referensi ini.'
      );
    } finally {
      setLoading(false);
    }
  }, [activeItem]);

  useEffect(() => {
    setSearchQuery('');
    setPage(1);
    setCopied(false);
    setCopiedReceipt(false);

    if (!activeItem) {
      setBreakdown(null);
      setError(null);
      return;
    }

    if (initialBreakdown && activeItem.id === cashFlowItem?.id) {
      setBreakdown(initialBreakdown);
      setLoading(false);
      setError(null);
      return;
    }

    loadBreakdown();
  }, [activeItem, cashFlowItem, initialBreakdown, loadBreakdown]);

  useEffect(() => {
    if (!activeItem) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeItem, onClose]);

  const filteredMemberRows = useMemo(() => {
    if (!breakdown || breakdown.kind !== 'opening_savings') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return breakdown.openingSavings.memberRows;
    return breakdown.openingSavings.memberRows.filter(
      (r) =>
        r.nrp.toLowerCase().includes(q) ||
        r.nama.toLowerCase().includes(q) ||
        formatTanggalLahir(r.tanggal_lahir).toLowerCase().includes(q)
    );
  }, [breakdown, searchQuery]);

  const filteredBulkRecipients = useMemo(() => {
    if (!breakdown || breakdown.kind !== 'bulk_lebaran_withdrawal') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return breakdown.bulkLebaranWithdrawal.recipients;
    return breakdown.bulkLebaranWithdrawal.recipients.filter(
      (r) =>
        r.nrp.toLowerCase().includes(q) ||
        r.nama.toLowerCase().includes(q) ||
        formatTanggalLahir(r.tanggal_lahir).toLowerCase().includes(q) ||
        r.bankAccountNumber.toLowerCase().includes(q) ||
        r.bankName.toLowerCase().includes(q) ||
        (r.referenceNo || '').toLowerCase().includes(q)
    );
  }, [breakdown, searchQuery]);

  const doubleEntryVoucher = useMemo<DoubleEntryVoucher | null>(() => {
    if (!activeItem || !breakdown) return null;

    if (breakdown.kind === 'loan_disbursement') {
      const ld = breakdown.loanDisbursement;
      const ldDesc =
        ld.description || breakdown.journal.description || activeItem.deskripsi;
      const disbFallback = extractTopupDisbursementDetails(
        ldDesc,
        ld.loanNumber,
        ld.refinancedLoanNumber
      );
      const settledOldLoanAmount =
        ld.topupSettlementAmount !== undefined
          ? ld.topupSettlementAmount
          : disbFallback.settledOldLoanAmount;
      const oldLoanNumber = ld.refinancedLoanNumber ?? disbFallback.oldLoanNumber;
      const newLoanNumber = ld.loanNumber ?? disbFallback.newLoanNumber;

      return buildLoanVoucherJournal({
        kind: 'disbursement',
        amount: ld.amount,
        principalAmount: ld.principalAmount,
        costPrice: ld.costPrice,
        loanNumber: newLoanNumber,
        newLoanNumber,
        oldLoanNumber,
        settledOldLoanAmount,
        netCashDisbursed: ld.netDisbursementAmount,
        isGoodsFinancing: Boolean(
          ld.costPrice !== undefined ||
            ld.markupAmount !== undefined ||
            ld.itemDescription
        ),
        description: ldDesc,
      });
    }

    if (breakdown.kind === 'loan_installment') {
      const inst = breakdown.loanInstallment;
      const instDesc =
        inst.description || breakdown.journal.description || activeItem.deskripsi;
      const compFallback = extractTopupCompensationLoanNumbers(
        instDesc,
        inst.loanNumber,
        inst.newLoanNumber
      );
      const catLower = String(
        activeItem.kategori || breakdown.journal.category || ''
      )
        .trim()
        .toLowerCase();
      const isTopupComp =
        inst.isTopupCompensation !== undefined
          ? inst.isTopupCompensation
          : catLower === 'pelunasan_topup' ||
            catLower === 'pelunasan top-up' ||
            compFallback.isCompensation;

      return buildLoanVoucherJournal({
        kind: isTopupComp ? 'topup_compensation' : 'installment',
        amount: inst.amount,
        loanNumber: inst.loanNumber,
        oldLoanNumber: inst.loanNumber || compFallback.oldLoanNumber,
        newLoanNumber: inst.newLoanNumber || compFallback.newLoanNumber,
        isTopupCompensation: isTopupComp,
        isGoodsFinancing: inst.isGoodsFinancing,
        description: instDesc,
      });
    }

    const category = activeItem.kategori || breakdown.journal.category;
    const isOpening =
      Boolean(activeItem.isOpeningRow) ||
      breakdown.kind === 'opening_savings' ||
      String(category || '').trim().toUpperCase() === 'SALDO_AWAL_SIMPANAN';

    return buildCashFlowJournalEntry({
      type: breakdown.journal.direction,
      direction: breakdown.journal.direction,
      kas_masuk: activeItem.kas_masuk,
      kas_keluar: activeItem.kas_keluar,
      amount:
        breakdown.journal.amount ||
        (activeItem.kas_masuk > 0 ? activeItem.kas_masuk : activeItem.kas_keluar),
      category,
      categoryLabel: formatHeaderCategoryLabel(category),
      description: breakdown.journal.description || activeItem.deskripsi,
      isOpeningRow: isOpening,
    });
  }, [activeItem, breakdown]);

  if (!activeItem) return null;

  const nominal =
    activeItem.kas_masuk > 0 ? activeItem.kas_masuk : activeItem.kas_keluar;
  const isOutflow =
    activeItem.direction === 'out' || activeItem.kas_keluar > 0;
  const isOnFinanceReport = currentPathname.startsWith(FINANCE_REPORT_ROUTE);
  const isOnLoanMatrix = currentPathname.startsWith(LOAN_LEDGER_ROUTE);

  const isBulkLebaran = breakdown?.kind === 'bulk_lebaran_withdrawal';
  const totalMembers = isBulkLebaran
    ? filteredBulkRecipients.length
    : filteredMemberRows.length;
  const totalPages = Math.max(1, Math.ceil(totalMembers / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const endIdx = Math.min(startIdx + pageSize, totalMembers);
  const paginatedMembers = filteredMemberRows.slice(startIdx, endIdx);
  const paginatedBulkRecipients = filteredBulkRecipients.slice(startIdx, endIdx);
  const filteredBulkTotal = filteredBulkRecipients.reduce(
    (sum, r) => sum + r.amount,
    0
  );

  const hasLainnyaColumn =
    breakdown?.kind === 'opening_savings' &&
    breakdown.openingSavings.byDepositType.lainnya > 0;

  const handleCopyRef = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeItem.referensi);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Non-blocking clipboard error
    }
  };

  const handleCopyReceipt = async (receiptCode: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(receiptCode);
      }
      setCopiedReceipt(true);
      setTimeout(() => setCopiedReceipt(false), 2000);
    } catch {
      // Non-blocking clipboard error
    }
  };

  const handleDownloadJournalPdf = () => {
    if (!activeItem || downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      exportJournalReferencePdf({
        item: activeItem,
        breakdown,
        doubleEntryVoucher,
        autoSave: true,
      });
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm no-print"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cashflow-ref-modal-title"
        className="bg-white rounded-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-indigo-200/80"
      >
        {/* ── HEADER ── */}
        <div className="px-6 py-4 bg-slate-900 text-white border-b border-slate-800 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="p-2.5 rounded-xl bg-indigo-500/20 text-indigo-300 border border-indigo-400/30 shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3
                  id="cashflow-ref-modal-title"
                  className="text-base sm:text-lg font-bold tracking-tight text-white"
                >
                  Bukti Jurnal &amp; Buku Pembantu Referensi
                </h3>
                <button
                  type="button"
                  data-testid="btn-header-ref-filter"
                  title={`Filter baris ${activeItem.referensi} di Laporan Keuangan`}
                  onClick={() => {
                    const refCode = String(activeItem.referensi || '').trim();
                    if (!refCode) return;
                    onClose();
                    if (isOnFinanceReport && onFilterRefInReport) {
                      onFilterRefInReport(refCode);
                    }
                    const targetUrl = buildFinanceReportUrl(
                      refCode,
                      activeItem.created_at || breakdown?.journal?.createdAt,
                      activeItem.tanggal
                    );
                    navigateTo(targetUrl);
                  }}
                  className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 active:bg-indigo-600 text-white border border-indigo-300/70 font-mono text-sm font-bold tracking-wide shadow-md shadow-indigo-950/40 transition-all hover:-translate-y-0.5 cursor-pointer"
                >
                  <span>{activeItem.referensi}</span>
                  <ExternalLink className="w-4 h-4 text-indigo-100 shrink-0" />
                </button>
              </div>
              <p className="text-xs text-slate-300 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span>Tanggal: {activeItem.tanggal}</span>
                <span className="text-slate-500">•</span>
                <span>Kategori: {formatHeaderCategoryLabel(activeItem.kategori)}</span>
                <span className="text-slate-500">•</span>
                <span className={isOutflow ? 'text-rose-300 font-semibold' : 'text-emerald-300 font-semibold'}>
                  {isOutflow ? 'Kas Keluar' : 'Kas Masuk'}: {formatRp(nominal)}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* ── SWITCHER MUTASI KONTRAK (MULTI-JURNAL) ── */}
        {relatedCashFlows && relatedCashFlows.length > 1 && (
          <div
            data-testid="contract-journal-switcher"
            className="px-6 py-2.5 bg-indigo-50/80 border-b border-indigo-200/80 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-indigo-900">
              <span className="flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-indigo-600" />
                <span>
                  Mutasi Kas Kontrak {contractLabel ? `${contractLabel} ` : ''}({relatedCashFlows.length} jurnal)
                </span>
              </span>
              <span className="text-indigo-700 font-normal hidden sm:inline">
                Pilih mutasi untuk melihat bukti jurnal masing-masing
              </span>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {relatedCashFlows.map((cf) => {
                const isSelected = cf.id === activeItem.id;
                const cfOut = cf.direction === 'out' || cf.kas_keluar > 0;
                const cfAmount = cf.kas_masuk > 0 ? cf.kas_masuk : cf.kas_keluar;
                const chipLabel = getContractJournalChipLabel(cf);
                return (
                  <button
                    key={cf.id}
                    type="button"
                    data-testid={`contract-journal-tab-${cf.referensi}`}
                    onClick={() => setActiveCashFlowItem(cf)}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs border transition-all shrink-0 cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs font-semibold'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/70'
                    }`}
                  >
                    <span className="font-mono font-bold">{cf.referensi}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                        isSelected
                          ? 'bg-indigo-500/50 text-white'
                          : cfOut
                            ? 'bg-purple-50 text-purple-700'
                            : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {chipLabel}
                    </span>
                    <span className="tabular-nums opacity-90">{formatRp(cfAmount)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* ── BODY ── */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 bg-slate-50/70">
          {loading && (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-600">
              <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
              <span className="text-sm font-medium">Memuat rincian buku pembantu...</span>
            </div>
          )}

          {!loading && error && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold">Gagal Memuat Rincian</p>
                  <p className="text-xs mt-0.5 text-rose-700">{error}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={loadBreakdown}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Coba Lagi
              </button>
            </div>
          )}

          {/* ── AYAT JURNAL UMUM (DOUBLE-ENTRY) ── */}
          {!loading &&
            !error &&
            doubleEntryVoucher &&
            doubleEntryVoucher.lines.length > 0 && (
              <div
                data-testid="double-entry-journal-card"
                className="bg-white rounded-xl border border-indigo-200 shadow-xs overflow-hidden"
              >
                <div className="px-5 py-3.5 bg-indigo-50/70 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <BookOpen className="w-4 h-4 text-indigo-600 shrink-0" />
                    <h4 className="text-sm font-bold text-slate-900">
                      Ayat Jurnal Umum (Double-Entry)
                    </h4>
                    <span className="px-2 py-0.5 rounded-md bg-white border border-indigo-200 font-mono text-[11px] font-bold text-indigo-700">
                      {activeItem.referensi}
                    </span>
                  </div>
                  {doubleEntryVoucher.isBalanced && (
                    <span
                      data-testid="journal-balance-badge"
                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 text-[11px] font-bold tracking-wide"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>BALANCE</span>
                    </span>
                  )}
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-slate-100/90 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5 font-semibold">Akun Pembukuan</th>
                        <th className="px-4 py-2.5 font-semibold">Keterangan</th>
                        <th className="px-4 py-2.5 font-semibold text-center w-24">
                          Posisi
                        </th>
                        <th className="px-4 py-2.5 font-semibold text-right w-36">
                          Debet (Rp)
                        </th>
                        <th className="px-4 py-2.5 font-semibold text-right w-36">
                          Kredit (Rp)
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {doubleEntryVoucher.lines.map((line, idx) => {
                        const isCredit = line.side === 'KREDIT';
                        return (
                          <tr
                            key={`${line.side}-${line.accountName}-${idx}`}
                            className={isCredit ? 'bg-slate-50/70' : 'bg-white'}
                          >
                            <td className="px-4 py-2.5 align-middle">
                              {isCredit ? (
                                <div className="pl-4 flex items-center gap-1.5 text-slate-800 font-medium">
                                  <span
                                    className="text-slate-400 font-mono select-none"
                                    aria-hidden="true"
                                  >
                                    ↳
                                  </span>
                                  <span>{line.accountName}</span>
                                </div>
                              ) : (
                                <span className="font-semibold text-slate-900">
                                  {line.accountName}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 align-middle">
                              {getJournalLineDescription(
                                line,
                                doubleEntryVoucher,
                                activeItem,
                                breakdown
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-center align-middle">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wide border ${
                                  isCredit
                                    ? 'bg-amber-50 text-amber-800 border-amber-200/80'
                                    : 'bg-emerald-50 text-emerald-700 border-emerald-200/80'
                                }`}
                              >
                                {line.side}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap align-middle">
                              {line.debit > 0 ? (
                                <span className="text-emerald-700">
                                  {formatRp(line.debit)}
                                </span>
                              ) : (
                                <span className="text-slate-400">-</span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap align-middle">
                              {line.credit > 0 ? (
                                <span className="text-amber-800">
                                  {formatRp(line.credit)}
                                </span>
                              ) : (
                                <span className="text-slate-400">-</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900">
                        <td colSpan={2} className="px-4 py-2.5 text-right uppercase tracking-wider">
                          TOTAL
                        </td>
                        <td className="px-4 py-2.5 text-center">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wide border ${
                              doubleEntryVoucher.isBalanced
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                : 'bg-rose-100 text-rose-800 border-rose-300'
                            }`}
                          >
                            {doubleEntryVoucher.isBalanced ? 'BALANCE' : 'TIDAK SEIMBANG'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap text-emerald-800">
                          {formatRp(doubleEntryVoucher.totalDebit)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums whitespace-nowrap text-amber-900">
                          {formatRp(doubleEntryVoucher.totalCredit)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

          {/* ── KONTEN A: SALDO AWAL SIMPANAN ── */}
          {!loading && !error && breakdown?.kind === 'opening_savings' && (
            <div className="space-y-4">
              {/* 4 Kartu Rekapitulasi Pembentuk Agregat */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                    Simpanan Pokok
                  </p>
                  <p className="text-lg font-bold text-emerald-900 mt-1 tabular-nums">
                    {formatRp(breakdown.openingSavings.byDepositType.pokok)}
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-blue-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                    Simpanan Wajib
                  </p>
                  <p className="text-lg font-bold text-blue-900 mt-1 tabular-nums">
                    {formatRp(breakdown.openingSavings.byDepositType.wajib)}
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-purple-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-purple-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-purple-700">
                    Simpanan Belanja
                  </p>
                  <p className="text-lg font-bold text-purple-900 mt-1 tabular-nums">
                    {formatRp(breakdown.openingSavings.byDepositType.belanja)}
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-amber-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-amber-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
                    Simpanan Lebaran
                  </p>
                  <p className="text-lg font-bold text-amber-900 mt-1 tabular-nums">
                    {formatRp(breakdown.openingSavings.byDepositType.lebaran)}
                  </p>
                </div>
              </div>

              {hasLainnyaColumn && (
                <div className="px-4 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-center justify-between">
                  <span className="font-semibold">Simpanan Lainnya / Tambahan (Cut-Off)</span>
                  <span className="font-bold tabular-nums">
                    {formatRp(breakdown.openingSavings.byDepositType.lainnya)}
                  </span>
                </div>
              )}

              {/* Indikator Verifikasi Kecocokan */}
              <div
                className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  breakdown.openingSavings.isMatched
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-center gap-2">
                  {breakdown.openingSavings.isMatched ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  )}
                  <span>
                    Total Rincian Anggota ={' '}
                    <strong className="font-bold tabular-nums">
                      {formatRp(breakdown.openingSavings.calculatedTotal)}
                    </strong>{' '}
                    ({breakdown.openingSavings.memberRows.length} anggota,{' '}
                    {breakdown.openingSavings.transactionCount} mutasi)
                  </span>
                </div>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-bold text-[11px] ${
                    breakdown.openingSavings.isMatched
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                  }`}
                >
                  {breakdown.openingSavings.isMatched
                    ? '✓ Cocok dengan Jurnal Kas'
                    : `Selisih ${formatRp(Math.abs(breakdown.openingSavings.difference))}`}
                </span>
              </div>

              {/* Kotak Pencarian & Tabel Rincian per Anggota */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Cari NRP atau Nama Anggota..."
                      className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                    />
                  </div>
                  <div className="text-xs text-slate-500">
                    Menampilkan <strong>{filteredMemberRows.length}</strong> anggota
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold w-12">No</th>
                        <th className="px-3 py-2.5 font-semibold">NRP</th>
                        <th className="px-3 py-2.5 font-semibold">Nama Anggota</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Pokok</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Wajib</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Belanja</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Lebaran</th>
                        {hasLainnyaColumn && (
                          <th className="px-3 py-2.5 font-semibold text-right">Lainnya</th>
                        )}
                        <th className="px-3 py-2.5 font-semibold text-right">Total Saldo Awal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedMembers.length === 0 ? (
                        <tr>
                          <td
                            colSpan={hasLainnyaColumn ? 9 : 8}
                            className="py-8 text-center text-slate-500"
                          >
                            Tidak ada data anggota yang cocok dengan pencarian.
                          </td>
                        </tr>
                      ) : (
                        paginatedMembers.map((row, idx) => (
                          <tr
                            key={row.member_id}
                            className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
                          >
                            <td className="px-3 py-2 text-slate-500 tabular-nums">
                              {startIdx + idx + 1}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-800 whitespace-nowrap">
                              {row.nrp}
                            </td>
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {row.nama}
                              {row.tanggal_lahir ? (
                                <span className="ml-1.5 text-[11px] text-slate-500 font-normal">
                                  (Tgl Lahir: {formatTanggalLahirWithAge(row.tanggal_lahir)})
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-emerald-700">
                              {formatRp(row.pokok)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-blue-700">
                              {formatRp(row.wajib)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-purple-700">
                              {formatRp(row.belanja)}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums text-amber-700">
                              {formatRp(row.lebaran)}
                            </td>
                            {hasLainnyaColumn && (
                              <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                                {formatRp(row.lainnya)}
                              </td>
                            )}
                            <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">
                              {formatRp(row.total)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Footer */}
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
                  <div className="flex items-center gap-3">
                    <span>
                      Menampilkan{' '}
                      <strong className="text-slate-800">
                        {totalMembers > 0 ? startIdx + 1 : 0}-{endIdx}
                      </strong>{' '}
                      dari <strong className="text-slate-800">{totalMembers}</strong> anggota
                    </span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                      aria-label="Jumlah anggota per halaman"
                      className="px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-medium"
                    >
                      <option value={10}>10 / halaman</option>
                      <option value={25}>25 / halaman</option>
                      <option value={50}>50 / halaman</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Prev
                    </button>
                    <span className="px-2 font-semibold text-slate-800">
                      Halaman {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── KONTEN B: PENJUALAN POS ── */}
          {!loading && !error && breakdown?.kind === 'pos_sale' && (() => {
            const posSchemeLabel =
              breakdown.posSale.paymentSchemeLabel ||
              formatPosPaymentSchemeLabel({
                paymentScheme: breakdown.posSale.paymentScheme,
                paidCash: breakdown.posSale.paidCash,
                paidDeposit: breakdown.posSale.paidDeposit,
                paidCredit: breakdown.posSale.paidCredit,
              });

            return (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <Receipt className="w-4 h-4 text-emerald-600" />
                    <span className="text-sm font-bold text-slate-900">
                      Struk Penjualan POS: {breakdown.posSale.saleNumber}
                    </span>
                  </div>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                    Skema: {posSchemeLabel}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <p className="text-slate-500">Pembeli / Anggota</p>
                    <p className="font-semibold text-slate-800 mt-0.5">
                      {breakdown.posSale.member
                        ? `${breakdown.posSale.member.nama} (${breakdown.posSale.member.nrp})`
                        : 'Pelanggan Umum'}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Waktu Transaksi</p>
                    <p className="font-semibold text-slate-800 mt-0.5">
                      {formatDateTimeId(breakdown.posSale.createdAt)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Total Struk</p>
                    <p className="font-bold text-emerald-700 mt-0.5 tabular-nums">
                      {formatRp(breakdown.posSale.totalAmount)}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-2 border-t border-slate-100 text-xs">
                  <div className="bg-slate-50 rounded-lg p-2.5">
                    <p className="text-slate-500">Bayar Tunai</p>
                    <p className="font-bold text-slate-800 tabular-nums mt-0.5">
                      {formatRp(breakdown.posSale.paidCash)}
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-2.5">
                    <p className="text-slate-500">Potong Simpanan</p>
                    <p className="font-bold text-slate-800 tabular-nums mt-0.5">
                      {formatRp(breakdown.posSale.paidDeposit)}
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-lg p-2.5">
                    <p className="text-slate-500">Bon / Kredit Toko</p>
                    <p className="font-bold text-slate-800 tabular-nums mt-0.5">
                      {formatRp(breakdown.posSale.paidCredit)}
                    </p>
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                <div className="px-4 py-3 border-b border-slate-200 text-xs font-bold text-slate-800">
                  Daftar Item Belanja ({breakdown.posSale.items.length} item)
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-100 text-slate-700">
                      <tr>
                        <th className="px-4 py-2 font-semibold">Produk</th>
                        <th className="px-4 py-2 font-semibold text-right">Qty</th>
                        <th className="px-4 py-2 font-semibold text-right">Harga</th>
                        <th className="px-4 py-2 font-semibold text-right">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {breakdown.posSale.items.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-slate-500">
                            Rincian item produk tidak tersedia.
                          </td>
                        </tr>
                      ) : (
                        breakdown.posSale.items.map((item) => (
                          <tr key={item.id}>
                            <td className="px-4 py-2 font-medium text-slate-800">{item.productName}</td>
                            <td className="px-4 py-2 text-right tabular-nums text-slate-700">{item.qty}</td>
                            <td className="px-4 py-2 text-right tabular-nums text-slate-700">{formatRp(item.price)}</td>
                            <td className="px-4 py-2 text-right font-semibold tabular-nums text-slate-900">{formatRp(item.subtotal)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            );
          })()}

          {/* ── KONTEN C: PELUNASAN BON TOKO ── */}
          {!loading && !error && breakdown?.kind === 'store_credit_payment' && (() => {
            const scp = breakdown.storeCreditPayment;
            const paidAmount = Math.round(Number(scp.amount || 0));
            const beforeBalance =
              scp.beforeBalance !== undefined
                ? Math.round(scp.beforeBalance)
                : Math.max(
                    paidAmount,
                    Math.round(Number(scp.salePaidCredit ?? scp.saleTotal ?? paidAmount))
                  );
            const afterBalance =
              scp.afterBalance !== undefined
                ? Math.round(scp.afterBalance)
                : Math.max(0, beforeBalance - paidAmount);
            const relatedSales = scp.relatedSales || [];

            return (
              <div className="space-y-4">
                {/* Header Bukti Pelunasan */}
                <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-600">
                      <CreditCard className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">
                        Bukti Pelunasan Bon Toko ({scp.receiptNumber})
                      </h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Pelunasan mengurangi piutang bon anggota dan menambah saldo kas masuk koperasi
                      </p>
                    </div>
                  </div>
                  <span className="text-base font-bold text-emerald-700 tabular-nums">
                    +{formatRp(paidAmount)}
                  </span>
                </div>

                {/* 2 Kartu Pergerakan Akuntansi Berdampingan */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Kartu Kiri: Aset Piutang Bon Berkurang */}
                  <div className="bg-white rounded-xl border border-amber-200 p-4 shadow-xs relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-amber-500" />
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                        Aset Piutang Bon Berkurang
                      </span>
                      <Receipt className="w-4 h-4 text-amber-600" />
                    </div>
                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Piutang Awal (Sebelum Bayar)</span>
                        <span className="font-semibold text-slate-800 tabular-nums">
                          {formatRp(beforeBalance)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Dikurangi Pelunasan</span>
                        <span className="font-bold text-rose-600 tabular-nums">
                          -{formatRp(paidAmount)}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between">
                        <span className="font-semibold text-slate-800">Sisa Piutang Anggota</span>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-bold text-slate-900 tabular-nums">
                            {formatRp(afterBalance)}
                          </span>
                          {afterBalance === 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" />
                              Lunas
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Kartu Kanan: Kas Koperasi Bertambah */}
                  <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500" />
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                        Kas Koperasi Bertambah
                      </span>
                      <Wallet className="w-4 h-4 text-emerald-600" />
                    </div>
                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Kas Masuk Diterima</span>
                        <span className="text-sm font-bold text-emerald-700 tabular-nums">
                          +{formatRp(paidAmount)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Metode Bayar</span>
                        <span className="font-semibold text-slate-800">
                          {formatPaymentMethodLabel(scp.paymentMethod || 'potong_gaji')}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">No. Bukti Pelunasan</span>
                        <span className="font-mono font-semibold text-slate-800">
                          {scp.receiptNumber}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600">Tanggal Pembayaran</span>
                        <span className="font-semibold text-slate-800">
                          {formatDateLongId(scp.paymentDate)}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Identitas Anggota & Referensi Nota Belanja */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500">Anggota</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {scp.member
                          ? `${scp.member.nama} (${scp.member.nrp})${
                              scp.member.tanggal_lahir ? ` • Tgl Lahir: ${formatTanggalLahirWithAge(scp.member.tanggal_lahir)}` : ''
                            }`
                          : '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">No. Struk Terkait</p>
                      <p className="font-mono font-semibold text-slate-800 mt-0.5">
                        {scp.saleNumber || '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Catatan</p>
                      <p className="font-medium text-slate-700 mt-0.5">{scp.notes || '-'}</p>
                      {extractFlexibleDueDateFromNotes(scp.notes) && (
                        <p className="text-[11px] font-semibold text-amber-800 mt-1 font-mono">
                          Batas Waktu: {extractFlexibleDueDateFromNotes(scp.notes)}
                        </p>
                      )}
                    </div>
                  </div>

                  {relatedSales.length > 0 && (
                    <div className="pt-3 border-t border-slate-100">
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                        Daftar Nota Belanja Bon Terkait ({relatedSales.length} struk)
                      </p>
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2 font-semibold">No. Struk POS</th>
                              <th className="px-3 py-2 font-semibold">Tanggal Belanja</th>
                              <th className="px-3 py-2 font-semibold text-right">Total Struk</th>
                              <th className="px-3 py-2 font-semibold text-right">Porsi Bon Toko</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {relatedSales.map((rs) => (
                              <tr key={rs.saleId}>
                                <td className="px-3 py-2 font-mono font-semibold text-slate-800">
                                  {rs.saleNumber}
                                </td>
                                <td className="px-3 py-2 text-slate-600">
                                  {rs.createdAt ? formatDateLongId(rs.createdAt) : '-'}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                                  {formatRp(rs.totalAmount)}
                                </td>
                                <td className="px-3 py-2 text-right font-semibold tabular-nums text-amber-700">
                                  {formatRp(rs.paidCredit)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN D: PENARIKAN / PENCAIRAN SIMPANAN PERORANGAN ── */}
          {!loading && !error && breakdown?.kind === 'deposit_withdrawal' && (
            <div className="bg-white rounded-xl border border-rose-200 p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-rose-600" />
                  <h4 className="text-sm font-bold text-slate-900">
                    Bukti Penarikan / Pencairan Simpanan
                  </h4>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                    {breakdown.depositWithdrawal.isLebaranPersonal
                      ? 'Simpanan Lebaran (Personal)'
                      : 'Pencairan Perorangan'}
                  </span>
                </div>
                <span className="text-base font-bold text-rose-700 tabular-nums">
                  {formatRp(breakdown.depositWithdrawal.amount)}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                <div>
                  <p className="text-slate-500">Nama Anggota &amp; NRP</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {breakdown.depositWithdrawal.member ? (
                      <>
                        {breakdown.depositWithdrawal.member.nama}{' '}
                        <span className="font-mono text-slate-600">
                          ({breakdown.depositWithdrawal.member.nrp})
                        </span>
                      </>
                    ) : (
                      '-'
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Tanggal Lahir</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {formatTanggalLahirWithAge(breakdown.depositWithdrawal.member?.tanggal_lahir)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Jenis Simpanan</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {breakdown.depositWithdrawal.depositTypeName} ({breakdown.depositWithdrawal.depositTypeCode})
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Metode Penyaluran</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {formatPaymentMethodLabel(breakdown.depositWithdrawal.paymentMethod)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Rekening Bank Tujuan</p>
                  {breakdown.depositWithdrawal.member?.bankAccountNumber ? (
                    <p className="font-mono font-semibold text-slate-800 mt-0.5 flex items-center gap-1.5">
                      <Landmark className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span>
                        {breakdown.depositWithdrawal.member.bankName
                          ? `${breakdown.depositWithdrawal.member.bankName} — `
                          : ''}
                        {breakdown.depositWithdrawal.member.bankAccountNumber}
                      </span>
                    </p>
                  ) : (
                    <p className="font-medium text-slate-700 mt-0.5">
                      {String(breakdown.depositWithdrawal.paymentMethod || '').toLowerCase() === 'tunai'
                        ? 'Tunai (Tanpa Rekening)'
                        : '-'}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-slate-500">No. Referensi / Kwitansi</p>
                  <p className="font-mono font-semibold text-slate-800 mt-0.5">
                    {breakdown.depositWithdrawal.referenceNo || '-'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Waktu Pencairan</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {formatDateTimeId(breakdown.depositWithdrawal.createdAt)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Nominal Pencairan</p>
                  <p className="font-bold text-rose-700 tabular-nums mt-0.5">
                    {formatRp(breakdown.depositWithdrawal.amount)}
                  </p>
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <p className="text-slate-500">Keterangan / Catatan</p>
                  <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                    {breakdown.depositWithdrawal.description}
                    {breakdown.depositWithdrawal.notes &&
                    breakdown.depositWithdrawal.notes !== breakdown.depositWithdrawal.description
                      ? ` — ${breakdown.depositWithdrawal.notes}`
                      : ''}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ── KONTEN D2: PENCAIRAN MASSAL SIMPANAN LEBARAN ── */}
          {!loading && !error && breakdown?.kind === 'bulk_lebaran_withdrawal' && (
            <div className="space-y-4">
              {/* 3 Kartu Ringkasan Siklus */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-white rounded-xl border border-indigo-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-indigo-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
                    Nama Siklus Pencairan
                  </p>
                  <p className="text-sm sm:text-base font-bold text-slate-900 mt-1 leading-snug">
                    {breakdown.bulkLebaranWithdrawal.cycleName}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Tanggal Pencairan: {formatDateLongId(breakdown.bulkLebaranWithdrawal.disbursementDate)}
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-blue-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-blue-700">
                    Jumlah Penerima
                  </p>
                  <p className="text-lg font-bold text-blue-900 mt-1 tabular-nums flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-blue-600 shrink-0" />
                    <span>{breakdown.bulkLebaranWithdrawal.recipientCount} Anggota</span>
                  </p>
                </div>

                <div className="bg-white rounded-xl border border-rose-200 p-4 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-rose-500" />
                  <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">
                    Total Dana Dicairkan
                  </p>
                  <p className="text-lg font-bold text-rose-900 mt-1 tabular-nums">
                    {formatRp(breakdown.bulkLebaranWithdrawal.calculatedTotal)}
                  </p>
                </div>
              </div>

              {/* Indikator Verifikasi Kecocokan Jurnal */}
              <div
                className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  breakdown.bulkLebaranWithdrawal.isMatched
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-center gap-2">
                  {breakdown.bulkLebaranWithdrawal.isMatched ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  )}
                  <span>
                    Total Rincian Penerima ={' '}
                    <strong className="font-bold tabular-nums">
                      {formatRp(breakdown.bulkLebaranWithdrawal.calculatedTotal)}
                    </strong>{' '}
                    ({breakdown.bulkLebaranWithdrawal.recipientCount} anggota)
                  </span>
                </div>
                <span
                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-bold text-[11px] ${
                    breakdown.bulkLebaranWithdrawal.isMatched
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                  }`}
                >
                  {breakdown.bulkLebaranWithdrawal.isMatched
                    ? '✓ Cocok dengan Jurnal Kas'
                    : `Selisih ${formatRp(Math.abs(breakdown.bulkLebaranWithdrawal.difference))}`}
                </span>
              </div>

              {/* Kotak Pencarian & Tabel Terpaginasi Penerima Pencairan Massal */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="relative flex-1 max-w-md">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Cari NRP, Nama Anggota, atau Rekening..."
                      className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 bg-white"
                    />
                  </div>
                  <div className="text-xs text-slate-500">
                    Menampilkan <strong>{filteredBulkRecipients.length}</strong> anggota
                    {searchQuery.trim() !== '' && (
                      <span className="ml-1.5 text-slate-700">
                        (Total {formatRp(filteredBulkTotal)})
                      </span>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 font-semibold w-12">No</th>
                        <th className="px-3 py-2.5 font-semibold">NRP</th>
                        <th className="px-3 py-2.5 font-semibold">Nama Anggota</th>
                        <th className="px-3 py-2.5 font-semibold">Rekening Tujuan</th>
                        <th className="px-3 py-2.5 font-semibold text-right">Nominal Dicairkan (Rp)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedBulkRecipients.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-8 text-center text-slate-500">
                            Tidak ada data anggota penerima yang cocok dengan pencarian.
                          </td>
                        </tr>
                      ) : (
                        paginatedBulkRecipients.map((row, idx) => (
                          <tr
                            key={row.id || `${row.memberId}-${idx}`}
                            className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
                          >
                            <td className="px-3 py-2 text-slate-500 tabular-nums">
                              {startIdx + idx + 1}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-800 whitespace-nowrap">
                              {row.nrp}
                            </td>
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {row.nama}
                              {row.tanggal_lahir ? (
                                <span className="ml-1.5 text-[11px] text-slate-500 font-normal">
                                  (Tgl Lahir: {formatTanggalLahirWithAge(row.tanggal_lahir)})
                                </span>
                              ) : null}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                              {row.bankAccountNumber ? (
                                <div className="flex items-center gap-1.5">
                                  <Landmark className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                  <span>
                                    {row.bankName ? `${row.bankName} — ` : ''}
                                    {row.bankAccountNumber}
                                  </span>
                                </div>
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-bold tabular-nums text-rose-700">
                              {formatRp(row.amount)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {filteredBulkRecipients.length > 0 && (
                      <tfoot className="bg-slate-100/90 border-t-2 border-slate-200 font-bold text-slate-900">
                        <tr>
                          <td
                            colSpan={4}
                            className="px-3 py-2.5 text-xs uppercase tracking-wider text-slate-700"
                          >
                            TOTAL KOMPONEN PENERIMA
                            {searchQuery.trim() !== '' ? ' (HASIL FILTER)' : ''}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-rose-700 whitespace-nowrap">
                            {formatRp(
                              searchQuery.trim() !== ''
                                ? filteredBulkTotal
                                : breakdown.bulkLebaranWithdrawal.calculatedTotal
                            )}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>

                {/* Pagination Footer */}
                <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
                  <div className="flex items-center gap-3">
                    <span>
                      Menampilkan{' '}
                      <strong className="text-slate-800">
                        {totalMembers > 0 ? startIdx + 1 : 0}-{endIdx}
                      </strong>{' '}
                      dari <strong className="text-slate-800">{totalMembers}</strong> anggota
                    </span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                      aria-label="Jumlah anggota per halaman"
                      className="px-2 py-1 rounded-md border border-slate-300 bg-white text-slate-700 text-xs font-medium"
                    >
                      <option value={10}>10 / halaman</option>
                      <option value={25}>25 / halaman</option>
                      <option value={50}>50 / halaman</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                      className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Prev
                    </button>
                    <span className="px-2 font-semibold text-slate-800">
                      Halaman {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                      className="px-2.5 py-1 rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── KONTEN D3: SETORAN SIMPANAN ANGGOTA (MATRIKS) ── */}
          {!loading && !error && breakdown?.kind === 'individual_deposit' && (() => {
            const ind = breakdown.individualDeposit;
            const rawNrp = String(ind.memberNrp || ind.nrp || '').trim();
            const memberNrp = rawNrp && rawNrp !== '-' ? rawNrp : '';
            const rawPeriodCode = String(ind.periodCode || ind.shortPeriodLabel || '').trim();
            const periodCode = rawPeriodCode && rawPeriodCode !== '-' ? rawPeriodCode : '';
            const rawDepositTypeCode = String(ind.depositTypeCode || '').trim();
            const depositTypeCode =
              rawDepositTypeCode && rawDepositTypeCode !== '-' ? rawDepositTypeCode : '';
            const rawRefNo = String(ind.referenceNo || '').trim();
            const hasReceiptNo = Boolean(rawRefNo && rawRefNo !== '-');
            const rawReceiptNumber = String(ind.receiptNumber || '').trim();
            const traceCode =
              (hasReceiptNo ? rawRefNo : '') ||
              (rawReceiptNumber && rawReceiptNumber !== '-' ? rawReceiptNumber : '') ||
              breakdown.journal.refCode;
            const traceBadgeLabel = hasReceiptNo
              ? rawRefNo
              : memberNrp && periodCode
              ? `${memberNrp} • ${periodCode}`
              : memberNrp || traceCode;

            const traceParams = new URLSearchParams();
            if (memberNrp) {
              traceParams.set('search', memberNrp);
            }
            if (traceCode) {
              traceParams.set('ref', traceCode);
            }
            if (depositTypeCode) {
              traceParams.set('type', depositTypeCode);
            }
            if (periodCode) {
              traceParams.set('period', periodCode);
            }
            const traceQuery = traceParams.toString();
            const traceBackUrl = traceQuery
              ? `${SAVINGS_LEDGER_ROUTE}?${traceQuery}`
              : SAVINGS_LEDGER_ROUTE;

            return (
              <div className="space-y-4">
                <div className="bg-white rounded-xl border border-emerald-200 p-5 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <Receipt className="w-4 h-4 text-emerald-600" />
                      <h4 className="text-sm font-bold text-slate-900">
                        Bukti Setoran Simpanan Anggota
                      </h4>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Setoran Simpanan
                      </span>
                      {ind.shortPeriodLabel !== '-' && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {ind.shortPeriodLabel}
                        </span>
                      )}
                    </div>
                    <span className="text-base font-bold text-emerald-700 tabular-nums">
                      {formatRp(ind.amount)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <p className="text-slate-500">No. Kwitansi / Referensi</p>
                      {ind.referenceNo ? (
                        <p className="mt-0.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono font-bold">
                            {ind.referenceNo}
                          </span>
                        </p>
                      ) : (
                        <p className="font-mono font-semibold text-slate-700 mt-0.5">-</p>
                      )}
                    </div>
                    <div>
                      <p className="text-slate-500">Nama Anggota &amp; NRP</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {ind.nama}{' '}
                        <span className="font-mono text-slate-600">
                          ({ind.nrp})
                        </span>
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Tanggal Lahir</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatTanggalLahirWithAge(ind.tanggal_lahir)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Jenis Simpanan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {ind.depositTypeName}
                        {ind.depositTypeCode && ind.depositTypeCode !== '-'
                          ? ` (${ind.depositTypeCode})`
                          : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Periode Bulan Setoran</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {ind.periodLabel}
                        {ind.shortPeriodLabel !== '-'
                          ? ` (${ind.shortPeriodLabel})`
                          : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Metode Pembayaran</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatPaymentMethodLabel(ind.paymentMethod)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Waktu Pencatatan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(ind.createdAt)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Nominal Setoran</p>
                      <p className="font-bold text-emerald-700 tabular-nums mt-0.5">
                        {formatRp(ind.amount)}
                      </p>
                    </div>
                    <div className="sm:col-span-2 lg:col-span-3">
                      <p className="text-slate-500">Catatan / Keterangan</p>
                      <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                        {ind.notes || ind.description}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Bilah Audit Dua Arah ke Buku Besar Simpanan */}
                <div
                  data-testid="single-deposit-audit-bar"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80"
                >
                  <div className="text-xs text-slate-600">
                    <span className="font-bold text-slate-800">Audit Dua Arah:</span>{' '}
                    Lacak pembukuan simpanan anggota ini dengan filter otomatis{' '}
                    <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-indigo-700 font-semibold">
                      {traceBadgeLabel}
                    </code>
                  </div>
                  {inRouter ? (
                    <Link
                      to={traceBackUrl}
                      onClick={onClose}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  ) : (
                    <a
                      href={traceBackUrl}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN D3b: SETORAN ANGGOTA BATCH (TERIMA SETORAN / KW-SETOR) ── */}
          {!loading && !error && breakdown?.kind === 'MEMBER_DEPOSIT_BATCH' && (() => {
            const batch = breakdown.memberDepositBatch;
            const traceParams = new URLSearchParams();
            if (batch.member.nrp && batch.member.nrp !== '-') {
              traceParams.set('search', batch.member.nrp);
            }
            const traceRefValue =
              batch.receiptNumber && batch.receiptNumber !== '-'
                ? batch.receiptNumber
                : breakdown.journal.refCode;
            if (traceRefValue) {
              traceParams.set('ref', traceRefValue);
            }
            const traceBackUrl = `${SAVINGS_LEDGER_ROUTE}?${traceParams.toString()}`;

            return (
              <div className="space-y-4">
                {/* Metadata Lengkap Jurnal Arus Kas */}
                <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
                  <div className="flex items-center gap-2 pb-2.5 border-b border-slate-100">
                    <FileText className="w-4 h-4 text-indigo-600" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                      Metadata Lengkap Jurnal Arus Kas
                    </h4>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500">Kode Referensi</p>
                      <p className="font-mono font-bold text-indigo-700 mt-0.5">
                        {breakdown.journal.refCode}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Waktu Pencatatan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(breakdown.journal.createdAt)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Nominal Jurnal Kas Masuk</p>
                      <p className="font-bold text-emerald-700 mt-0.5 tabular-nums">
                        {formatRp(breakdown.journal.amount)}
                      </p>
                    </div>
                    <div className="sm:col-span-3">
                      <p className="text-slate-500">Uraian Jurnal</p>
                      <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                        {sanitizePosTerminology(breakdown.journal.description)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Banner Asal Menu & Bukti Setoran */}
                <div
                  data-testid="member-deposit-batch-banner"
                  className="bg-white rounded-xl border border-emerald-200 p-4 shadow-xs space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-emerald-600" />
                      <h4 className="text-sm font-bold text-slate-900">
                        Rincian Asal Setoran Simpanan Anggota
                      </h4>
                    </div>
                    {batch.receiptNumber !== '-' && (
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono text-xs font-bold">
                          {batch.receiptNumber}
                        </span>
                        <button
                          type="button"
                          data-testid="btn-copy-receipt-code"
                          onClick={() => handleCopyReceipt(batch.receiptNumber)}
                          title="Salin nomor kwitansi trace-back"
                          className="p-1.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                        >
                          {copiedReceipt ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500">Asal Menu Input</p>
                      <p className="font-semibold text-slate-900 mt-0.5">
                        {batch.sourceMenu}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Identitas Penyetor</p>
                      <p className="font-semibold text-slate-900 mt-0.5">
                        {batch.member.nama}{' '}
                        <span className="font-mono text-slate-600">
                          (NRP: {batch.member.nrp})
                        </span>
                        {batch.member.tanggal_lahir ? (
                          <span className="ml-1 text-slate-500 font-normal">
                            • Tgl Lahir: {formatTanggalLahirWithAge(batch.member.tanggal_lahir)}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Metode Pembayaran</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatPaymentMethodLabel(batch.paymentMethod)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Indikator Kecocokan Jurnal */}
                <div
                  className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    batch.isMatched
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {batch.isMatched ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <span>
                      Total Rincian Komponen ={' '}
                      <strong className="font-bold tabular-nums">
                        {formatRp(batch.totalAmount)}
                      </strong>{' '}
                      ({batch.items.length} item mutasi)
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-bold text-[11px] ${
                      batch.isMatched
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : 'bg-amber-100 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {batch.isMatched
                      ? '✓ Cocok dengan Jurnal Kas'
                      : batch.items.length === 0
                      ? 'Rincian transaksi tidak ditemukan'
                      : `Selisih ${formatRp(Math.abs(batch.difference))}`}
                  </span>
                </div>

                {/* Tabel Rincian Komponen Setoran Simpanan */}
                <div
                  data-testid="member-deposit-batch-table"
                  className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs"
                >
                  <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                      Tabel Rincian Komponen Setoran Simpanan
                    </span>
                    <span className="text-xs text-slate-500">
                      {batch.items.length} baris
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2.5 font-semibold w-12">NO</th>
                          <th className="px-3 py-2.5 font-semibold">JENIS SIMPANAN</th>
                          <th className="px-3 py-2.5 font-semibold">PERIODE / BULAN</th>
                          <th className="px-3 py-2.5 font-semibold">KETERANGAN</th>
                          <th className="px-3 py-2.5 font-semibold text-right">NOMINAL (RP)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {batch.items.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                              Belum ada rincian komponen setoran yang terhubung untuk jurnal ini.
                            </td>
                          </tr>
                        ) : (
                          batch.items.map((item, idx) => (
                            <tr
                              key={item.id || `${item.depositTypeCode}-${idx}`}
                              className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
                            >
                              <td className="px-3 py-2.5 text-slate-500 tabular-nums">
                                {idx + 1}
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getDepositTypeBadgeClass(
                                    item.depositTypeCode
                                  )}`}
                                >
                                  <span>{item.depositTypeName}</span>
                                  {item.depositTypeCode && item.depositTypeCode !== '-' && (
                                    <span className="font-mono text-[10px] opacity-80">
                                      ({item.depositTypeCode})
                                    </span>
                                  )}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-medium text-slate-800 whitespace-nowrap">
                                {item.periodLabel}
                              </td>
                              <td className="px-3 py-2.5 text-slate-600">
                                {item.notes || item.description}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                                {formatRp(item.amount)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                      {batch.items.length > 0 && (
                        <tfoot className="bg-emerald-50/80 border-t-2 border-emerald-200 font-bold text-slate-900">
                          <tr>
                            <td
                              colSpan={4}
                              className="px-3 py-3 text-xs uppercase tracking-wider text-emerald-900"
                            >
                              TOTAL SETORAN MASUK KAS
                            </td>
                            <td className="px-3 py-3 text-right text-sm font-extrabold tabular-nums text-emerald-700 whitespace-nowrap">
                              {formatRp(batch.totalAmount)}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                </div>

                {/* Tautan Trace-Back ke Buku Besar Simpanan */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-50/60 border border-indigo-200 rounded-xl px-4 py-3">
                  <div className="text-xs text-indigo-900">
                    <span className="font-semibold">Audit Dua Arah:</span> Lacak pembukuan simpanan anggota ini dengan filter otomatis kode bukti{' '}
                    <code className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-indigo-200">
                      {traceRefValue}
                    </code>
                  </div>
                  {inRouter ? (
                    <Link
                      to={traceBackUrl}
                      onClick={onClose}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors shadow-xs"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  ) : (
                    <a
                      href={traceBackUrl}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors shadow-xs"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN D3c: BUKTI JURNAL BALIK / PEMBATALAN SETORAN ── */}
          {!loading && !error && breakdown?.kind === 'deposit_cancellation_reversal' && (() => {
            const rev = breakdown.cancellationReversal;
            const rawNrp = String(rev.memberNrp || '').trim();
            const memberNrp = rawNrp && rawNrp !== '-' ? rawNrp : '';
            const rawPeriodCode = String(rev.shortPeriodLabel || '').trim();
            const periodCode = rawPeriodCode && rawPeriodCode !== '-' ? rawPeriodCode : '';
            const rawDepositTypeCode = String(rev.depositTypeCode || '').trim();
            const depositTypeCode =
              rawDepositTypeCode && rawDepositTypeCode !== '-' ? rawDepositTypeCode : '';

            const traceParams = new URLSearchParams();
            if (memberNrp) traceParams.set('search', memberNrp);
            if (depositTypeCode) traceParams.set('type', depositTypeCode);
            if (periodCode) traceParams.set('period', periodCode);
            const traceQuery = traceParams.toString();
            const traceBackUrl = traceQuery
              ? `${SAVINGS_LEDGER_ROUTE}?${traceQuery}`
              : SAVINGS_LEDGER_ROUTE;

            return (
              <div className="space-y-4">
                <div
                  data-testid="cancellation-reversal-card"
                  className="bg-white rounded-xl border border-rose-200 p-5 shadow-xs space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-600">
                        <RotateCcw className="w-4 h-4" />
                      </div>
                      <h4 className="text-sm font-bold text-slate-900">
                        Bukti Jurnal Balik / Pembatalan Setoran
                      </h4>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                        Koreksi / Pembatalan
                      </span>
                      {periodCode && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {periodCode}
                        </span>
                      )}
                    </div>
                    <span className="text-base font-bold text-rose-700 tabular-nums">
                      -{formatRp(rev.amount)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <p className="text-slate-500">Jenis Simpanan</p>
                      <div className="mt-1">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${getDepositTypeBadgeClass(
                            rev.depositTypeCode
                          )}`}
                        >
                          <span>{rev.depositTypeName}</span>
                          {depositTypeCode && (
                            <span className="font-mono text-[10px] opacity-80">
                              ({depositTypeCode})
                            </span>
                          )}
                        </span>
                      </div>
                    </div>
                    <div>
                      <p className="text-slate-500">Periode Bulan Dibatalkan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {rev.periodLabel}
                        {periodCode ? ` (${periodCode})` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Nama Anggota &amp; NRP</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {rev.memberName}{' '}
                        <span className="font-mono text-slate-600">
                          ({rev.memberNrp})
                        </span>
                        {rev.tanggal_lahir ? (
                          <span className="ml-1 text-slate-500 font-normal">
                            • Tgl Lahir: {formatTanggalLahirWithAge(rev.tanggal_lahir)}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Nominal Pengurangan Saldo</p>
                      <p className="font-bold text-rose-700 tabular-nums mt-0.5">
                        -{formatRp(rev.amount)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Admin Pelaksana</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {rev.adminName || 'Pengelola'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Waktu Pembatalan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(rev.canceledAt)}
                      </p>
                    </div>
                    {rev.originalReferenceNo && (
                      <div>
                        <p className="text-slate-500">No. Kwitansi Asli</p>
                        <p className="font-mono font-semibold text-slate-800 mt-0.5">
                          {rev.originalReferenceNo}
                        </p>
                      </div>
                    )}
                    {rev.originalPaymentMethod && (
                      <div>
                        <p className="text-slate-500">Metode Bayar Asli</p>
                        <p className="font-semibold text-slate-800 mt-0.5">
                          {formatPaymentMethodLabel(rev.originalPaymentMethod)}
                        </p>
                      </div>
                    )}
                  </div>

                  <div
                    data-testid="cancellation-reason-box"
                    className="rounded-xl bg-rose-50/70 border border-rose-200 p-3.5 text-xs"
                  >
                    <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700 mb-1">
                      Alasan Pembatalan
                    </p>
                    <p className="font-medium text-rose-950 leading-relaxed">
                      "{rev.cancelReason}"
                    </p>
                  </div>
                </div>

                {/* Bilah Audit Dua Arah ke Buku Besar Simpanan */}
                <div
                  data-testid="cancellation-audit-bar"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80"
                >
                  <div className="text-xs text-slate-600">
                    <span className="font-bold text-slate-800">Audit Dua Arah:</span>{' '}
                    Periksa status periode simpanan anggota di Buku Besar Matriks{' '}
                    {(memberNrp || periodCode) && (
                      <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-indigo-700 font-semibold">
                        {[memberNrp, periodCode].filter(Boolean).join(' • ')}
                      </code>
                    )}
                  </div>
                  {inRouter ? (
                    <Link
                      to={traceBackUrl}
                      onClick={onClose}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  ) : (
                    <a
                      href={traceBackUrl}
                      data-testid="btn-trace-savings-ledger"
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                    >
                      <span>Telusuri di Buku Besar Simpanan</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN E1: SHIFT KASIR ── */}
          {!loading && !error && breakdown?.kind === 'cashier_shift' && (
            <div className="bg-white rounded-xl border border-indigo-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-sm font-bold text-slate-900">
                    Rekonsiliasi Shift Kasir ({breakdown.cashierShift.shiftNumber})
                  </h4>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 uppercase">
                  {breakdown.cashierShift.status}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <p className="text-slate-500">Kasir</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {breakdown.cashierShift.cashierName || '-'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Buka Shift</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {formatDateTimeId(breakdown.cashierShift.openedAt)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Tutup Shift</p>
                  <p className="font-semibold text-slate-800 mt-0.5">
                    {formatDateTimeId(breakdown.cashierShift.closedAt)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Modal Awal Kasir</p>
                  <p className="font-bold text-slate-800 tabular-nums mt-0.5">
                    {formatRp(breakdown.cashierShift.initialCash)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Penjualan Tunai</p>
                  <p className="font-bold text-emerald-700 tabular-nums mt-0.5">
                    {formatRp(breakdown.cashierShift.cashSales)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Kas Aktual / Selisih</p>
                  <p className="font-bold text-slate-800 tabular-nums mt-0.5">
                    {formatRp(breakdown.cashierShift.actualCash)} ({formatRp(breakdown.cashierShift.difference)})
                  </p>
                </div>
              </div>
              {breakdown.cashierShift.notes && (
                <p className="text-xs text-slate-600 pt-2 border-t border-slate-100">
                  Catatan: {breakdown.cashierShift.notes}
                </p>
              )}
            </div>
          )}

          {/* ── KONTEN E2a: ANGSURAN PINJAMAN / PEMBIAYAAN BARANG ── */}
          {!loading && !error && breakdown?.kind === 'loan_installment' && (() => {
            const inst = breakdown.loanInstallment;
            const rawLoanNumber = String(inst.loanNumber || '').trim();
            const loanNumber = rawLoanNumber && rawLoanNumber !== '-' ? rawLoanNumber : '';
            const rawNrp = String(inst.member?.nrp || '').trim();
            const memberNrp = rawNrp && rawNrp !== '-' ? rawNrp : '';
            const filterToken = loanNumber || memberNrp;
            const displayRefCode = String(
              activeItem.referensi || breakdown.journal.refCode || ''
            ).trim();
            const traceBadgeLabel = filterToken || displayRefCode;
            const dueYm = extractYearMonthFromDate(inst.dueDate);
            const fallbackYm = extractYearMonthFromDate(
              inst.createdAt ||
                breakdown.journal.createdAt ||
                activeItem.created_at ||
                activeItem.tanggal
            );
            const targetMonth = dueYm?.month ?? null;
            const targetYear = dueYm?.year ?? fallbackYm?.year ?? null;

            const traceParams = new URLSearchParams();
            if (filterToken) traceParams.set('search', filterToken);
            if (displayRefCode) traceParams.set('traceRef', displayRefCode);
            if (loanNumber) traceParams.set('loanNo', loanNumber);
            if (memberNrp) traceParams.set('nrp', memberNrp);
            if (targetMonth) traceParams.set('traceMonth', String(targetMonth));
            if (targetYear) traceParams.set('traceYear', String(targetYear));
            if (inst.periodNumber !== null && inst.periodNumber !== undefined) {
              traceParams.set('installmentNo', String(inst.periodNumber));
            }
            traceParams.set(
              'traceAmount',
              String(Math.abs(Math.round(Number(inst.amount || nominal || 0))))
            );
            const traceDate = String(
              inst.createdAt ||
                breakdown.journal.createdAt ||
                activeItem.created_at ||
                activeItem.tanggal ||
                ''
            ).trim();
            if (traceDate) traceParams.set('traceDate', traceDate);
            const traceDesc = String(
              inst.description ||
                breakdown.journal.description ||
                activeItem.deskripsi ||
                ''
            ).trim();
            if (traceDesc) traceParams.set('traceDesc', traceDesc);
            const traceLoanType = inst.itemDescription
              ? `${inst.loanTypeName} (${inst.itemDescription})`
              : inst.loanTypeName;
            if (traceLoanType) traceParams.set('traceLoanType', traceLoanType);
            const traceMemberName = String(inst.member?.nama || '').trim();
            if (traceMemberName && traceMemberName !== '-') {
              traceParams.set('traceMemberName', traceMemberName);
            }

            const traceQuery = traceParams.toString();
            const traceBackUrl = traceQuery
              ? `${LOAN_LEDGER_ROUTE}?${traceQuery}`
              : LOAN_LEDGER_ROUTE;

            const hasPortionSplit =
              inst.principalPortion !== null || inst.marginPortion !== null;
            const isMesin3Installment = isFlexibleCreditCategory(
              breakdown.journal.category
            );

            return (
              <div className="space-y-4">
                <div
                  data-testid="loan-installment-card"
                  className="bg-white rounded-xl border border-emerald-200 p-5 shadow-xs space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <Receipt className="w-4 h-4 text-emerald-600" />
                      <h4 className="text-sm font-bold text-slate-900">
                        {isMesin3Installment
                          ? 'Bukti Angsuran Piutang Bergulir (Mesin 3)'
                          : 'Bukti Angsuran Pinjaman Anggota'}
                      </h4>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        {isMesin3Installment
                          ? inst.loanTypeName || formatHeaderCategoryLabel(breakdown.journal.category)
                          : inst.isGoodsFinancing
                          ? 'Angsuran Pembiayaan Barang'
                          : 'Angsuran Pinjaman'}
                      </span>
                      {inst.periodNumber !== null && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                          {isMesin3Installment
                            ? `Angsuran ke-${inst.periodNumber}`
                            : `Bln ke-${inst.periodNumber}`}
                        </span>
                      )}
                    </div>
                    <span className="text-base font-bold text-emerald-700 tabular-nums">
                      {formatRp(inst.amount)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <p className="mb-1.5 block text-xs font-semibold text-slate-600">No. Kontrak Pinjaman</p>
                      {loanNumber ? (
                        <p className="mt-0.5">
                          <button
                            type="button"
                            data-testid="btn-loan-contract-detail"
                            title="Buka Detail Kontrak Pinjaman di /admin/approval (Semua Riwayat)"
                            onClick={() => {
                              onClose();
                              navigateTo(buildLoanApprovalDetailUrl(loanNumber));
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white border border-emerald-500 font-mono text-sm font-bold tracking-wide shadow-sm shadow-emerald-600/25 transition-all hover:-translate-y-0.5 cursor-pointer"
                          >
                            <span>{loanNumber}</span>
                            <ExternalLink className="w-4 h-4 text-emerald-100 shrink-0" />
                          </button>
                        </p>
                      ) : (
                        <p className="font-mono font-semibold text-slate-700 mt-0.5">-</p>
                      )}
                    </div>
                    <div>
                      <p className="text-slate-500">Nama Anggota &amp; NRP</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {inst.member ? (
                          <>
                            {inst.member.nama}{' '}
                            <span className="font-mono text-slate-600">
                              ({inst.member.nrp})
                            </span>
                          </>
                        ) : (
                          '-'
                        )}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Tanggal Lahir</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatTanggalLahirWithAge(inst.member?.tanggal_lahir)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Jenis Pinjaman / Barang</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {inst.loanTypeName}
                        {inst.itemDescription ? ` (${inst.itemDescription})` : ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">
                        {isMesin3Installment ? 'Progres Angsuran' : 'Periode Angsuran'}
                      </p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {inst.periodNumber !== null
                          ? isMesin3Installment
                            ? `Angsuran ke-${inst.periodNumber}`
                            : inst.tenor
                            ? `Bulan ke-${inst.periodNumber} dari ${inst.tenor} Bln`
                            : `Bulan ke-${inst.periodNumber}`
                          : '-'}
                      </p>
                    </div>
                    {isMesin3Installment && inst.dueDate && (
                      <div>
                        <p className="text-slate-500">Batas Waktu (due_date)</p>
                        <p className="font-mono font-semibold text-amber-800 mt-0.5">
                          {formatDateLongId(inst.dueDate)} ({inst.dueDate})
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-slate-500">
                        {isMesin3Installment ? 'Status & Sisa Piutang' : 'Rincian Pokok & Margin'}
                      </p>
                      <p className="font-semibold text-slate-800 mt-0.5 tabular-nums">
                        {isMesin3Installment
                          ? `${inst.itemDescription || '-'} • ${inst.status === 'paid' ? 'Lunas' : 'Aktif'}`
                          : hasPortionSplit
                          ? `Pokok: ${formatRp(inst.principalPortion ?? 0)} • Margin: ${formatRp(
                              inst.marginPortion ?? 0
                            )}`
                          : '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Waktu Pencatatan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(inst.createdAt)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Nominal Angsuran</p>
                      <p className="font-bold text-emerald-700 tabular-nums mt-0.5">
                        {formatRp(inst.amount)}
                      </p>
                    </div>
                    {inst.paymentMethod && (
                      <div>
                        <p className="text-slate-500">Metode Pembayaran</p>
                        <p className="font-semibold text-slate-800 mt-0.5">
                          {formatPaymentMethodLabel(inst.paymentMethod)}
                        </p>
                      </div>
                    )}
                    <div className="sm:col-span-2 lg:col-span-3">
                      <p className="text-slate-500">Catatan / Keterangan Lengkap</p>
                      <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                        {inst.description || breakdown.journal.description}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Bilah Audit Dua Arah ke Buku Besar Pinjaman & Laporan Keuangan */}
                {(() => {
                  const financeReportUrl = buildFinanceReportUrl(
                    displayRefCode,
                    activeItem.created_at || breakdown.journal.createdAt,
                    activeItem.tanggal
                  );
                  return (
                    <div
                      data-testid="loan-installment-audit-bar"
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80"
                    >
                      <div className="text-xs text-slate-600">
                        <span className="font-bold text-slate-800">Audit Dua Arah:</span>{' '}
                        Lacak pembukuan pinjaman anggota ini dengan filter otomatis{' '}
                        <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-indigo-700 font-semibold">
                          {traceBadgeLabel}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!isOnFinanceReport && (
                          inRouter ? (
                            <Link
                              to={financeReportUrl}
                              onClick={onClose}
                              data-testid="btn-trace-laporan-keuangan"
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                            >
                              <span>Lihat Baris di Laporan Keuangan</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          ) : (
                            <a
                              href={financeReportUrl}
                              data-testid="btn-trace-laporan-keuangan"
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                            >
                              <span>Lihat Baris di Laporan Keuangan</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </a>
                          )
                        )}
                        {!isOnLoanMatrix && (
                          inRouter ? (
                            <Link
                              to={traceBackUrl}
                              onClick={onClose}
                              data-testid="btn-trace-loan-ledger"
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                            >
                              <span>Telusuri di Buku Besar Pinjaman</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          ) : (
                            <a
                              href={traceBackUrl}
                              data-testid="btn-trace-loan-ledger"
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                            >
                              <span>Telusuri di Buku Besar Pinjaman</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </a>
                          )
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* ── KONTEN E2: PENCAIRAN PINJAMAN ── */}
          {!loading && !error && breakdown?.kind === 'loan_disbursement' && (() => {
            const ld = breakdown.loanDisbursement;
            const rawLoanNumber = String(ld.loanNumber || '').trim();
            const loanNumber = rawLoanNumber && rawLoanNumber !== '-' ? rawLoanNumber : '';
            const rawNrp = String(ld.member?.nrp || '').trim();
            const memberNrp = rawNrp && rawNrp !== '-' ? rawNrp : '';
            const filterToken = loanNumber || memberNrp;
            const displayRefCode = String(
              activeItem.referensi || breakdown.journal.refCode || ''
            ).trim();
            const traceBadgeLabel = filterToken || displayRefCode;
            const disbursedYm = extractYearMonthFromDate(
              ld.disbursedAt ||
                breakdown.journal.createdAt ||
                activeItem.created_at ||
                activeItem.tanggal
            );
            const traceParams = new URLSearchParams();
            if (filterToken) traceParams.set('search', filterToken);
            if (displayRefCode) traceParams.set('traceRef', displayRefCode);
            if (loanNumber) traceParams.set('loanNo', loanNumber);
            if (memberNrp) traceParams.set('nrp', memberNrp);
            if (disbursedYm?.year) traceParams.set('traceYear', String(disbursedYm.year));
            traceParams.set(
              'traceAmount',
              String(Math.abs(Math.round(Number(ld.amount || nominal || 0))))
            );
            const traceDate = String(
              ld.disbursedAt ||
                breakdown.journal.createdAt ||
                activeItem.created_at ||
                activeItem.tanggal ||
                ''
            ).trim();
            if (traceDate) traceParams.set('traceDate', traceDate);
            const traceDesc = String(
              ld.description ||
                breakdown.journal.description ||
                activeItem.deskripsi ||
                ''
            ).trim();
            if (traceDesc) traceParams.set('traceDesc', traceDesc);
            const baseLoanTypeName = String(
              ld.loanTypeName ||
                (ld.itemDescription ? 'Pembiayaan Barang' : 'Pencairan Pinjaman')
            ).trim();
            const traceLoanType = ld.itemDescription
              ? `${baseLoanTypeName} (${ld.itemDescription})`
              : baseLoanTypeName;
            if (traceLoanType) traceParams.set('traceLoanType', traceLoanType);
            const traceMemberName = String(ld.member?.nama || '').trim();
            if (traceMemberName && traceMemberName !== '-') {
              traceParams.set('traceMemberName', traceMemberName);
            }
            traceParams.set('traceKind', 'disbursement');

            const traceQuery = traceParams.toString();
            const traceBackUrl = traceQuery
              ? `${LOAN_LEDGER_ROUTE}?${traceQuery}`
              : LOAN_LEDGER_ROUTE;

            const isMesin3Disbursement = isFlexibleCreditCategory(
              breakdown.journal.category
            );

            return (
              <div className="space-y-4">
                <div
                  data-testid="loan-disbursement-card"
                  className="bg-white rounded-xl border border-purple-200 p-5 shadow-xs space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <Wallet className="w-4 h-4 text-purple-600" />
                      <h4 className="text-sm font-bold text-slate-900">
                        {isMesin3Disbursement
                          ? 'Bukti Pencairan Piutang Bergulir (Mesin 3)'
                          : 'Bukti Pencairan Pinjaman Anggota'}
                      </h4>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-purple-50 text-purple-700 border border-purple-200">
                        {ld.loanTypeName ||
                          (ld.itemDescription ? 'Pembiayaan Barang' : 'Pencairan Pinjaman')}
                      </span>
                    </div>
                    <span className="text-base font-bold text-purple-700 tabular-nums">
                      {formatRp(ld.amount)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    {loanNumber && (
                      <div>
                        <p className="mb-1.5 block text-xs font-semibold text-slate-600">No. Kontrak Pinjaman</p>
                        <p className="mt-0.5">
                          <button
                            type="button"
                            data-testid="btn-loan-contract-detail"
                            title="Buka Detail Kontrak Pinjaman di /admin/approval (Semua Riwayat)"
                            onClick={() => {
                              onClose();
                              navigateTo(buildLoanApprovalDetailUrl(loanNumber));
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white border border-emerald-500 font-mono text-sm font-bold tracking-wide shadow-sm shadow-emerald-600/25 transition-all hover:-translate-y-0.5 cursor-pointer"
                          >
                            <span>{loanNumber}</span>
                            <ExternalLink className="w-4 h-4 text-emerald-100 shrink-0" />
                          </button>
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-slate-500">Anggota Peminjam</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {ld.member
                          ? `${ld.member.nama} (${ld.member.nrp})`
                          : '-'}
                      </p>
                    </div>
                    {ld.member?.tanggal_lahir && (
                      <div>
                        <p className="text-slate-500">Tanggal Lahir</p>
                        <p className="font-semibold text-slate-800 mt-0.5">
                          {formatTanggalLahirWithAge(ld.member.tanggal_lahir)}
                        </p>
                      </div>
                    )}
                    {ld.itemDescription && (
                      <div>
                        <p className="text-slate-500">Objek Pembiayaan / Barang</p>
                        <p className="font-semibold text-slate-800 mt-0.5">
                          {ld.itemDescription}
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-slate-500">
                        {isMesin3Disbursement ? 'Riwayat Siklus / Status' : 'Tenor / Status'}
                      </p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {isMesin3Disbursement
                          ? `Penambahan ke-${ld.tenor} • ${ld.status === 'paid' ? 'Lunas' : 'Aktif'}`
                          : `${ld.tenor} bulan • ${ld.status}`}
                      </p>
                    </div>
                    {isMesin3Disbursement && ld.principalAmount !== undefined && (
                      <div>
                        <p className="text-slate-500">Total Akumulasi Siklus</p>
                        <p className="font-bold text-slate-900 mt-0.5 tabular-nums">
                          {formatRp(ld.principalAmount)}
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-slate-500">Tanggal Pencairan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(ld.disbursedAt)}
                      </p>
                    </div>
                    {(ld.costPrice !== undefined || ld.markupAmount !== undefined) && (
                      <div>
                        <p className="text-slate-500">Harga Modal &amp; Margin</p>
                        <p className="font-semibold text-slate-800 mt-0.5 tabular-nums">
                          Modal: {formatRp(ld.costPrice ?? 0)} • Margin: {formatRp(ld.markupAmount ?? 0)}
                        </p>
                      </div>
                    )}
                    <div>
                      <p className="text-slate-500">ID Pinjaman</p>
                      <p className="font-mono text-slate-700 mt-0.5 break-all">
                        {ld.loanId}
                      </p>
                    </div>
                    {(ld.description || breakdown.journal.description) && (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <p className="text-slate-500">Catatan / Keterangan Lengkap</p>
                        <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                          {ld.description || breakdown.journal.description}
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bilah Audit Dua Arah ke Buku Besar Pinjaman & Laporan Keuangan */}
                {(() => {
                  const financeReportUrl = buildFinanceReportUrl(
                    displayRefCode,
                    activeItem.created_at || breakdown.journal.createdAt,
                    activeItem.tanggal
                  );
                  return (
                    <div
                      data-testid="loan-disbursement-audit-bar"
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80"
                    >
                      <div className="text-xs text-slate-600">
                        <span className="font-bold text-slate-800">Audit Dua Arah:</span>{' '}
                        Lacak pembukuan pinjaman anggota ini dengan filter otomatis{' '}
                        <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-indigo-700 font-semibold">
                          {traceBadgeLabel}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!isOnFinanceReport && (
                          inRouter ? (
                            <Link
                              to={financeReportUrl}
                              onClick={onClose}
                              data-testid="btn-trace-laporan-keuangan"
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                            >
                              <span>Lihat Baris di Laporan Keuangan</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          ) : (
                            <a
                              href={financeReportUrl}
                              data-testid="btn-trace-laporan-keuangan"
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                            >
                              <span>Lihat Baris di Laporan Keuangan</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </a>
                          )
                        )}
                        {!isOnLoanMatrix && (
                          inRouter ? (
                            <Link
                              to={traceBackUrl}
                              onClick={onClose}
                              data-testid="btn-trace-loan-ledger"
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                            >
                              <span>Telusuri di Buku Besar Pinjaman</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Link>
                          ) : (
                            <a
                              href={traceBackUrl}
                              data-testid="btn-trace-loan-ledger"
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm transition-colors cursor-pointer shrink-0"
                            >
                              <span>Telusuri di Buku Besar Pinjaman</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </a>
                          )
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* ── KONTEN E2b: KLIRING ANGGOTA KELUAR ── */}
          {!loading && !error && breakdown?.kind === 'MEMBER_CLEARANCE' && (() => {
            const mc = breakdown.memberClearance;
            const isSurplus = mc.netSettlement >= 0;

            return (
              <div className="space-y-4">
                {/* Kartu Status Anggota Keluar */}
                <div className="bg-white rounded-xl border border-rose-200 p-5 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-600">
                        <UserX className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-bold text-slate-900">
                            Detail Kliring &amp; Pengunduran Diri Anggota
                          </h4>
                          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            RESIGNED / KELUAR
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {isSurplus
                            ? 'Pencairan seluruh hak simpanan setelah kompensasi kewajiban pinjaman/bon'
                            : 'Pelunasan kekurangan utang oleh anggota keluar setelah pemotongan seluruh hak simpanan'}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`text-base font-bold tabular-nums ${
                        isSurplus ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatRp(Math.abs(mc.netSettlement))}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <p className="text-slate-500">Nama Anggota</p>
                      <p className="font-bold text-slate-900 mt-0.5">{mc.member.nama}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">NRP</p>
                      <p className="font-mono font-semibold text-slate-800 mt-0.5">
                        {mc.member.nrp}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Tanggal Lahir</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatTanggalLahirWithAge(mc.member.tanggal_lahir)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Status Keanggotaan</p>
                      <p className="mt-0.5">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                          RESIGNED / KELUAR
                        </span>
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Tanggal Kliring</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatDateTimeId(mc.clearanceDate)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Metode Penyaluran / Pelunasan</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {formatPaymentMethodLabel(mc.paymentMethod)}
                      </p>
                    </div>
                    {mc.member.bankAccountNumber && (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <p className="text-slate-500">Rekening Bank Tujuan</p>
                        <p className="font-mono font-semibold text-slate-800 mt-0.5 flex items-center gap-1.5">
                          <Landmark className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>
                            {mc.member.bankName ? `${mc.member.bankName} — ` : ''}
                            {mc.member.bankAccountNumber}
                          </span>
                        </p>
                      </div>
                    )}
                    {mc.notes && (
                      <div className="sm:col-span-2 lg:col-span-3">
                        <p className="text-slate-500">Catatan Kliring</p>
                        <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-2.5 border border-slate-200/70">
                          {mc.notes}
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Indikator Verifikasi Kecocokan Jurnal */}
                <div
                  className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    mc.isMatched
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {mc.isMatched ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    )}
                    <span>
                      Total Kas Kliring ={' '}
                      <strong className="font-bold tabular-nums">
                        {formatRp(Math.abs(mc.netSettlement))}
                      </strong>{' '}
                      ({mc.savingsItems.length} komponen simpanan)
                    </span>
                  </div>
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 rounded-full font-bold text-[11px] ${
                      mc.isMatched
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : 'bg-amber-100 text-amber-800 border border-amber-300'
                    }`}
                  >
                    {mc.isMatched
                      ? '✓ Cocok dengan Jurnal Kas'
                      : `Selisih ${formatRp(Math.abs(mc.difference))}`}
                  </span>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Rincian Hak Simpanan yang Dicairkan */}
                  <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                    <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                      <h5 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Rincian Hak Simpanan yang Dicairkan
                      </h5>
                      <span className="text-xs font-bold text-emerald-700 tabular-nums">
                        {formatRp(mc.totalSavings)}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="px-4 py-2 font-semibold">Jenis Simpanan</th>
                            <th className="px-4 py-2 font-semibold text-right">Nominal Dicairkan</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {mc.savingsItems.length === 0 ? (
                            mc.totalSavings > 0 ? (
                              <tr>
                                <td className="px-4 py-2.5 font-medium text-slate-800">
                                  Akumulasi Hak Simpanan Anggota
                                </td>
                                <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                                  {formatRp(mc.totalSavings)}
                                </td>
                              </tr>
                            ) : (
                              <tr>
                                <td colSpan={2} className="px-4 py-6 text-center text-slate-500">
                                  Tidak ada saldo simpanan yang dicairkan.
                                </td>
                              </tr>
                            )
                          ) : (
                            mc.savingsItems.map((item) => (
                              <tr key={item.depositTypeId}>
                                <td className="px-4 py-2.5 font-medium text-slate-800">
                                  <span>{item.name}</span>
                                  {item.code && (
                                    <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px]">
                                      {item.code}
                                    </span>
                                  )}
                                </td>
                                <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-slate-900">
                                  {formatRp(item.amount)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                        <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-bold text-slate-900">
                          <tr>
                            <td className="px-4 py-2.5">Total Hak Simpanan</td>
                            <td className="px-4 py-2.5 text-right tabular-nums text-emerald-700">
                              {formatRp(mc.totalSavings)}
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>

                  {/* Rincian Potongan Kewajiban & Hasil Akhir */}
                  <div className="space-y-4">
                    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
                      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
                        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          Rincian Potongan Kewajiban (Pinjaman / Bon)
                        </h5>
                        <span className="text-xs font-bold text-amber-700 tabular-nums">
                          {formatRp(mc.totalDebtOffset)}
                        </span>
                      </div>
                      {mc.debtItems.length === 0 ? (
                        <div className="p-4 text-xs text-slate-600 flex items-center justify-between">
                          <span>Tidak ada potongan kewajiban pinjaman / bon</span>
                          <span className="font-bold text-slate-800 tabular-nums">
                            Total Kewajiban Pinjaman / Bon: {formatRp(0)}
                          </span>
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs text-left">
                            <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                              <tr>
                                <th className="px-4 py-2 font-semibold">No. Pinjaman / Keterangan</th>
                                <th className="px-4 py-2 font-semibold text-right">Potongan</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {mc.debtItems.map((debt) => (
                                <tr key={debt.loanId}>
                                  <td className="px-4 py-2.5">
                                    <span className="font-mono font-semibold text-slate-800">
                                      {debt.loanNumber}
                                    </span>
                                    <span className="block text-[11px] text-slate-500">
                                      {debt.purpose}
                                    </span>
                                  </td>
                                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-amber-700">
                                    {formatRp(debt.offsetAmount)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            <tfoot className="bg-slate-50 border-t-2 border-slate-200 font-bold text-slate-900">
                              <tr>
                                <td className="px-4 py-2.5">Total Kewajiban Pinjaman / Bon</td>
                                <td className="px-4 py-2.5 text-right tabular-nums text-amber-700">
                                  {formatRp(mc.totalDebtOffset)}
                                </td>
                              </tr>
                            </tfoot>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* Kartu Hasil Akhir Net Settlement */}
                    <div
                      className={`rounded-xl border p-4 shadow-xs space-y-2 text-xs ${
                        isSurplus
                          ? 'bg-rose-50/70 border-rose-200'
                          : 'bg-emerald-50/70 border-emerald-200'
                      }`}
                    >
                      <div className="flex items-center justify-between text-slate-700">
                        <span>Total Hak Simpanan</span>
                        <span className="font-semibold tabular-nums">
                          {formatRp(mc.totalSavings)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-700">
                        <span>Total Kewajiban Pinjaman / Bon</span>
                        <span className="font-semibold tabular-nums">
                          -{formatRp(mc.totalDebtOffset)}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-200/80 flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900">
                          {isSurplus
                            ? 'Total Kas Bersih Diserahkan ke Anggota'
                            : 'Total Kekurangan Disetor Anggota ke Koperasi'}
                        </span>
                        <span
                          className={`text-sm sm:text-base font-extrabold tabular-nums ${
                            isSurplus ? 'text-rose-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatRp(Math.abs(mc.netSettlement))}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN E2c: RINCIAN DANA TALANGAN GAGAL DEBET ── */}
          {!loading && !error && breakdown?.kind === 'FAILED_DEBIT_DETAIL' && (() => {
            const fdDetail = breakdown.failedDebitDetail;
            const fd = fdDetail.failedDebit;
            const member = fdDetail.member;
            const isActiveStatus = fd.status === 'active';
            const isOutTx = fdDetail.direction === 'out';
            const fdDueDate = extractFlexibleDueDateFromNotes(fd.notes);
            const fdAdditionsCount = fdDetail.transactions.filter(
              (tx) => tx.tx_type === 'disbursement' || tx.tx_type === 'topup'
            ).length;
            const fdInstallmentsCount = fdDetail.transactions.filter(
              (tx) => tx.tx_type === 'payment'
            ).length;
            const traceQuery = encodeURIComponent(member?.nrp || member?.nama || '');
            const failedDebitUrl = `${FAILED_DEBIT_ROUTE}?search=${traceQuery}&status=all`;

            const getTxBadge = (txType: string) => {
              switch (txType) {
                case 'disbursement':
                  return {
                    label: 'Talangan Baru',
                    className: 'bg-rose-50 text-rose-700 border-rose-200',
                  };
                case 'topup':
                  return {
                    label: 'Top-Up',
                    className: 'bg-amber-50 text-amber-800 border-amber-200',
                  };
                case 'note_adjustment':
                  return {
                    label: 'Catatan',
                    className: 'bg-sky-50 text-sky-700 border-sky-200',
                  };
                case 'payment':
                  return {
                    label: 'Pembayaran',
                    className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
                  };
                default:
                  return {
                    label: txType,
                    className: 'bg-slate-50 text-slate-700 border-slate-200',
                  };
              }
            };

            return (
              <div className="space-y-4">
                {/* Kartu Ringkasan Talangan Anggota */}
                <div className="bg-white rounded-xl border border-amber-200 shadow-xs overflow-hidden">
                  <div className="px-5 py-3.5 bg-amber-50/70 border-b border-amber-200/80 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <h4 className="text-sm font-bold text-slate-900">
                        Bukti Mutasi Dana Talangan Gagal Debet
                      </h4>
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                          isActiveStatus
                            ? 'bg-amber-100 text-amber-800 border-amber-300'
                            : 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        }`}
                      >
                        {isActiveStatus ? (
                          <>
                            <Clock className="w-3 h-3" />
                            Aktif / Belum Lunas
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3 h-3" />
                            Sudah Lunas
                          </>
                        )}
                      </span>
                    </div>
                    <span
                      className={`text-xs font-extrabold tabular-nums px-2.5 py-1 rounded-lg border ${
                        isOutTx
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {isOutTx ? 'Kas Keluar' : 'Kas Masuk'}: {formatRp(fdDetail.transactionAmount)}
                    </span>
                  </div>

                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <p className="text-slate-500">Nama Anggota &amp; NRP</p>
                      <p className="font-bold text-slate-900 mt-0.5">
                        {member ? `${member.nama} (${member.nrp})` : '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Pangkat</p>
                      <p className="font-semibold text-slate-800 mt-0.5">
                        {member?.pangkat || '-'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Total Dana Talangan</p>
                      <p className="font-bold text-slate-900 mt-0.5 tabular-nums">
                        {formatRp(fd.total_principal)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Sudah Dibayar</p>
                      <p className="font-bold text-emerald-700 mt-0.5 tabular-nums">
                        {formatRp(fd.total_paid)}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Sisa Hutang Talangan</p>
                      <p
                        className={`font-extrabold mt-0.5 tabular-nums ${
                          fd.remaining_balance > 0 ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {formatRp(fd.remaining_balance)}
                      </p>
                    </div>
                    {fdDueDate && (
                      <div>
                        <p className="text-slate-500">Batas Waktu (due_date)</p>
                        <p className="font-mono font-bold text-amber-800 mt-0.5">
                          {formatDateLongId(fdDueDate)} ({fdDueDate})
                        </p>
                      </div>
                    )}
                    {fd.notes && (
                      <div>
                        <p className="text-slate-500">Catatan Rekening</p>
                        <p className="font-medium text-slate-700 mt-0.5">{fd.notes}</p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Tabel Kronologi Mutasi Rekening Gagal Debet */}
                <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800">
                      Riwayat Mutasi Rekening Gagal Debet (Penambahan &amp; Angsuran)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {fdAdditionsCount} penambahan • {fdInstallmentsCount} angsuran
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                        <tr>
                          <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">TANGGAL</th>
                          <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">JENIS MUTASI</th>
                          <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap">NO. KWITANSI</th>
                          <th className="px-3.5 py-2.5 font-semibold">KETERANGAN</th>
                          <th className="px-3.5 py-2.5 font-semibold text-right whitespace-nowrap">NOMINAL (RP)</th>
                          <th className="px-3.5 py-2.5 font-semibold text-right whitespace-nowrap">SISA SALDO (RP)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {fdDetail.transactions.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-slate-500">
                              Belum ada rincian riwayat mutasi pada rekening ini.
                            </td>
                          </tr>
                        ) : (
                          fdDetail.transactions.map((tx, idx) => {
                            const badge = getTxBadge(tx.tx_type);
                            const isPaymentTx = tx.tx_type === 'payment';
                            return (
                              <tr
                                key={tx.id || idx}
                                className={idx % 2 === 1 ? 'bg-slate-50/70' : 'bg-white'}
                              >
                                <td className="px-3.5 py-2.5 whitespace-nowrap text-slate-700">
                                  {formatDateLongId(tx.transaction_date || tx.tx_date || tx.created_at)}
                                </td>
                                <td className="px-3.5 py-2.5 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                </td>
                                <td className="px-3.5 py-2.5 whitespace-nowrap font-mono text-slate-700">
                                  {tx.receipt_number || '-'}
                                </td>
                                <td className="px-3.5 py-2.5 text-slate-800">
                                  {tx.description || '-'}
                                  {tx.payment_method ? (
                                    <span className="ml-1.5 text-[11px] text-slate-500">
                                      ({formatPaymentMethodLabel(tx.payment_method)})
                                    </span>
                                  ) : null}
                                </td>
                                <td
                                  className={`px-3.5 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap ${
                                    isPaymentTx ? 'text-emerald-700' : 'text-rose-700'
                                  }`}
                                >
                                  {isPaymentTx ? `-${formatRp(tx.amount)}` : formatRp(tx.amount)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right font-bold tabular-nums whitespace-nowrap text-slate-900">
                                  {formatRp(tx.balance_after)}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Panel Audit Dua Arah */}
                <div
                  data-testid="failed-debit-audit-bar"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50/70 border border-amber-200/80"
                >
                  <div className="text-xs text-slate-700">
                    <span className="font-bold text-slate-900">Audit Dua Arah:</span>{' '}
                    Telusuri dan kelola rekening talangan anggota ini langsung di menu Gagal Debet
                  </div>
                  <button
                    type="button"
                    data-testid="btn-trace-gagal-debet"
                    onClick={() => {
                      onClose();
                      navigateTo(failedDebitUrl);
                    }}
                    className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-amber-50 text-amber-800 border border-amber-300 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                  >
                    <span>Telusuri di Menu Gagal Debet →</span>
                  </button>
                </div>
              </div>
            );
          })()}

          {/* ── KONTEN E3: METADATA JURNAL UMUM ── */}
          {!loading && !error && breakdown?.kind === 'journal_only' && (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
                <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
                  <FileText className="w-4 h-4 text-indigo-600" />
                  <h4 className="text-sm font-bold text-slate-900">
                    Metadata Lengkap Jurnal Arus Kas
                  </h4>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div>
                    <p className="text-slate-500">Kode Referensi</p>
                    <p className="font-mono font-bold text-indigo-700 mt-0.5">
                      {breakdown.journal.refCode}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">UUID Baris Jurnal (cash_flow.id)</p>
                    <p className="font-mono text-slate-800 mt-0.5 break-all">
                      {breakdown.journal.id}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Waktu Pencatatan</p>
                    <p className="font-semibold text-slate-800 mt-0.5">
                      {formatDateTimeId(breakdown.journal.createdAt)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Unit Usaha &amp; Kategori</p>
                    <p className="font-semibold text-slate-800 mt-0.5">
                      {breakdown.journal.unitUsaha} • {breakdown.journal.category}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Arah &amp; Nominal</p>
                    <p className="font-bold text-slate-900 mt-0.5 tabular-nums">
                      {breakdown.journal.direction === 'out' ? 'Kas Keluar' : 'Kas Masuk'} —{' '}
                      {formatRp(breakdown.journal.amount)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Reference ID Sumber</p>
                    <p className="font-mono text-slate-700 mt-0.5 break-all">
                      {breakdown.journal.referenceId || '-'}
                    </p>
                  </div>
                  <div className="sm:col-span-2">
                    <p className="text-slate-500">Uraian Deskripsi Lengkap</p>
                    <p className="font-medium text-slate-800 mt-0.5 bg-slate-50 rounded-lg p-3 border border-slate-200/70">
                      {sanitizePosTerminology(breakdown.journal.description)}
                    </p>
                  </div>
                </div>
              </div>

              {!isOnFinanceReport && Boolean(currentPathname) && (() => {
                const displayRef = String(
                  activeItem.referensi || breakdown.journal.refCode || ''
                ).trim();
                const financeReportUrl = buildFinanceReportUrl(
                  displayRef,
                  activeItem.created_at || breakdown.journal.createdAt,
                  activeItem.tanggal
                );
                return (
                  <div
                    data-testid="journal-only-audit-bar"
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80"
                  >
                    <div className="text-xs text-slate-600">
                      <span className="font-bold text-slate-800">Audit Dua Arah:</span>{' '}
                      Temukan baris jurnal{' '}
                      <code className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[11px] text-indigo-700 font-semibold">
                        {displayRef}
                      </code>{' '}
                      di Laporan Keuangan
                    </div>
                    {inRouter ? (
                      <Link
                        to={financeReportUrl}
                        onClick={onClose}
                        data-testid="btn-trace-laporan-keuangan"
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                      >
                        <span>Lihat Baris di Laporan Keuangan</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    ) : (
                      <a
                        href={financeReportUrl}
                        data-testid="btn-trace-laporan-keuangan"
                        className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-semibold shadow-2xs transition-colors cursor-pointer shrink-0"
                      >
                        <span>Lihat Baris di Laporan Keuangan</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                );
              })()}
            </div>
          )}
        </div>

        {/* ── FOOTER ── */}
        <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyRef}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-indigo-200 bg-indigo-50/80 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Tersalin!</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Salin Kode Referensi</span>
                </>
              )}
            </button>

            <button
              type="button"
              data-testid="btn-download-journal-pdf"
              onClick={handleDownloadJournalPdf}
              disabled={loading || Boolean(error) || downloadingPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {downloadingPdf ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>
                {downloadingPdf ? 'Menyiapkan PDF...' : 'Unduh Bukti Jurnal (.pdf)'}
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}

function CashFlowReferenceModalWithRouter(props: CashFlowReferenceModalProps) {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <CashFlowReferenceModalContent
      {...props}
      currentPathname={location.pathname}
      onNavigate={navigate}
    />
  );
}

export default function CashFlowReferenceModal(
  props: CashFlowReferenceModalProps
) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <CashFlowReferenceModalWithRouter {...props} />;
  }
  return <CashFlowReferenceModalContent {...props} />;
}
