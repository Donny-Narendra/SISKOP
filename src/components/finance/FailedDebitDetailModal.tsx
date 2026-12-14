import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  X,
  Loader2,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  PlusCircle,
  Banknote,
  Receipt,
  Printer,
  Download,
  RotateCcw,
  ShieldAlert,
  Calendar,
} from 'lucide-react';
import { ApiError } from '../../lib/apiClient';
import { useFeedback } from '../../context/FeedbackContext';
import {
  cancelFailedDebitInstallment,
  mapFlexibleCreditToFailedDebitRecord,
  recordFailedDebitPayment,
  type FailedDebitRecord,
  type FailedDebitTransaction,
} from '../../services/failedDebitService';
import {
  getFlexibleCreditDetail,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditRecord,
} from '../../services/flexibleCreditService';
import {
  getKoperasiProfile,
  type KoperasiProfile,
} from '../../services/settingsService';
import { generateFailedDebitReceiptPdf } from '../../utils/failedDebitReceiptPdf';

export interface FailedDebitDetailModalProps {
  isOpen: boolean;
  failedDebit: FailedDebitRecord | null;
  onClose: () => void;
  onSuccess?: () => void;
  onOpenTopUp?: (record: FailedDebitRecord) => void;
  onOpenPayment?: (record: FailedDebitRecord) => void;
  koperasiProfile?: Partial<KoperasiProfile> | null;
}

const formatRp = (amount: number = 0): string =>
  'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');

function getTodayJakartaYmd(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getDueDateHighlight(
  dueDate: string | null | undefined,
  remainingBalance: number,
  isPaidOff: boolean
): { tone: 'paid' | 'overdue' | 'due_soon' | 'normal'; label: string } {
  if (isPaidOff || remainingBalance <= 0) {
    return { tone: 'paid', label: 'Lunas' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return { tone: 'normal', label: 'Berjalan' };
  }
  const today = getTodayJakartaYmd();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );
  if (diffDays < 0) {
    return { tone: 'overdue', label: `Overdue (${Math.abs(diffDays)} hari)` };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      label: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Jatuh Tempo ${diffDays} Hari`,
    };
  }
  return { tone: 'normal', label: `${diffDays} hari lagi` };
}

function formatDateId(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }
  const d = new Date(trimmed);
  if (isNaN(d.getTime())) return trimmed;
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function formatPaymentMethodLabel(method?: string | null): string {
  const m = String(method || '').trim().toLowerCase();
  if (!m) return '-';
  if (m === 'tunai' || m === 'cash') return 'Tunai';
  if (m === 'transfer' || m === 'transfer_bank') return 'Transfer Bank';
  if (m === 'potong_gaji' || m === 'payroll_deduction') return 'Potong Gaji';
  if (m === 'kompensasi_potong_shu' || m === 'kompensasi_shu') return 'Kompensasi SHU';
  return method || '-';
}

function parseNumericInput(raw: string): number {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return 0;
  return Math.max(0, Number(digits) || 0);
}

export const FailedDebitDetailModal: React.FC<FailedDebitDetailModalProps> = ({
  isOpen,
  failedDebit,
  onClose,
  onSuccess,
  onOpenTopUp,
  onOpenPayment,
  koperasiProfile,
}) => {
  const { showToast, showConfirm } = useFeedback();

  const [detailCredit, setDetailCredit] = useState<FlexibleCreditRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedProfile, setResolvedProfile] =
    useState<Partial<KoperasiProfile> | null>(koperasiProfile ?? null);

  // Quick free-amount payment state
  const [payAmountInput, setPayAmountInput] = useState<string>('');
  const [payDate, setPayDate] = useState<string>(getTodayJakartaYmd);
  const [payMethod, setPayMethod] = useState<string>('tunai');
  const [payNotes, setPayNotes] = useState<string>('');
  const [isPaying, setIsPaying] = useState<boolean>(false);
  const [cancellingInstallmentNo, setCancellingInstallmentNo] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (koperasiProfile) {
      setResolvedProfile(koperasiProfile);
      return;
    }

    let cancelled = false;
    getKoperasiProfile()
      .then((profile) => {
        if (!cancelled) {
          setResolvedProfile(profile);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isOpen, koperasiProfile]);

  const loadDetail = useCallback(async (creditId: string) => {
    if (!creditId) return;
    setLoading(true);
    setError(null);
    try {
      const credit = await getFlexibleCreditDetail(creditId);
      setDetailCredit(credit);
      setPayAmountInput(
        credit.remaining_balance > 0
          ? credit.remaining_balance.toLocaleString('id-ID')
          : ''
      );
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat detail siklus Gagal Debet (Dana Talangan).');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !failedDebit?.id) {
      setDetailCredit(null);
      setError(null);
      setPayAmountInput('');
      return;
    }

    setDetailCredit(null);
    setError(null);
    setPayDate(getTodayJakartaYmd());
    setPayMethod('tunai');
    setPayNotes('');
    setPayAmountInput(
      failedDebit.remaining_balance > 0
        ? failedDebit.remaining_balance.toLocaleString('id-ID')
        : ''
    );
    loadDetail(failedDebit.id);
  }, [isOpen, failedDebit?.id, loadDetail]);

  const activeRecord: FailedDebitRecord | null = useMemo(() => {
    if (!failedDebit) return null;
    if (!detailCredit) return failedDebit;
    return mapFlexibleCreditToFailedDebitRecord(detailCredit);
  }, [failedDebit, detailCredit]);

  if (!isOpen || !activeRecord) return null;

  const isActive = activeRecord.status === 'active';
  const memberName = activeRecord.anggota?.nama || 'Anggota';
  const memberNrp = activeRecord.anggota?.nrp || '-';
  const memberPangkat =
    (activeRecord.anggota as { pangkat?: string | null } | null | undefined)?.pangkat ?? null;

  const additions: FlexibleCreditAdditionEntry[] =
    detailCredit?.additions ?? activeRecord.additions ?? [];
  const installments: FlexibleCreditInstallmentEntry[] = (
    detailCredit?.installments ??
    activeRecord.installments ??
    []
  )
    .slice()
    .sort((a, b) => a.installment_number - b.installment_number);

  const totalPrincipal =
    detailCredit?.total_principal_accumulated ??
    activeRecord.total_principal_accumulated ??
    activeRecord.total_principal;
  const totalPaid = detailCredit?.total_paid ?? activeRecord.total_paid;
  const remainingBalance =
    detailCredit?.remaining_balance ?? activeRecord.remaining_balance;
  const dueDate = detailCredit?.due_date ?? activeRecord.due_date ?? '';
  const installmentCount =
    detailCredit?.installment_count ??
    activeRecord.installment_count ??
    installments.length;

  const dueHighlight = getDueDateHighlight(
    dueDate,
    remainingBalance,
    activeRecord.status === 'paid_off'
  );

  const paymentTransactions = (activeRecord.transactions ?? []).filter(
    (t) => t.tx_type === 'payment'
  );
  const latestPaymentTx =
    paymentTransactions.length > 0
      ? paymentTransactions[paymentTransactions.length - 1]
      : null;

  const handleReceiptAction = (
    tx: FailedDebitTransaction,
    mode: 'print' | 'download'
  ) => {
    generateFailedDebitReceiptPdf({
      transaction: tx,
      member: {
        nrp: memberNrp,
        nama: memberName,
        pangkat: memberPangkat,
      },
      koperasiProfile: resolvedProfile,
      mode,
    });
  };

  const buildPaymentTxForInst = (
    inst: FlexibleCreditInstallmentEntry
  ): FailedDebitTransaction => {
    const matched = paymentTransactions.find(
      (t) =>
        t.installment_number === inst.installment_number ||
        (inst.ref && t.receipt_number === inst.ref)
    );
    if (matched) return matched;
    return {
      id: `fc-inst-${activeRecord.id}-${inst.installment_number}`,
      failed_debit_id: activeRecord.id,
      member_id: activeRecord.member_id,
      tx_type: 'payment',
      amount: inst.amount,
      balance_after: inst.balance_after,
      payment_method: inst.method ?? null,
      receipt_number: inst.ref ?? null,
      installment_number: inst.installment_number,
      tx_date: inst.date,
      transaction_date: inst.date,
      description:
        inst.notes ||
        `Angsuran ke-${inst.installment_number} Gagal Debet (Dana Talangan)`,
      created_at: activeRecord.updated_at || inst.date,
    };
  };

  const handleSubmitQuickPayment = async (
    overrideAmount?: number,
    settleFull = false
  ) => {
    if (remainingBalance <= 0 || isPaying || cancellingInstallmentNo !== null) return;

    const amountToPay = Math.round(
      overrideAmount !== undefined ? overrideAmount : parseNumericInput(payAmountInput)
    );
    if (!Number.isFinite(amountToPay) || amountToPay <= 0) {
      showToast('Nominal pembayaran harus lebih besar dari Rp 0.', 'warning');
      return;
    }
    if (amountToPay > remainingBalance) {
      showToast(
        `Nominal pembayaran melebihi sisa utang (${formatRp(remainingBalance)}).`,
        'warning'
      );
      return;
    }

    setError(null);
    setIsPaying(true);
    try {
      const res = await recordFailedDebitPayment({
        failedDebitId: activeRecord.id,
        amount: amountToPay,
        paymentDate: payDate || getTodayJakartaYmd(),
        paymentMethod: payMethod,
        notes: payNotes.trim() || undefined,
        settleFull: settleFull || amountToPay === remainingBalance,
      });

      if (res.flexible_credit) {
        setDetailCredit(res.flexible_credit);
        setPayAmountInput(
          res.flexible_credit.remaining_balance > 0
            ? res.flexible_credit.remaining_balance.toLocaleString('id-ID')
            : ''
        );
      } else {
        await loadDetail(activeRecord.id);
      }
      setPayNotes('');
      const angsuranNo = res.installmentNumber ?? installmentCount + 1;
      showToast(
        `Angsuran ke-${angsuranNo} Gagal Debet (Dana Talangan) sebesar ${formatRp(
          amountToPay
        )} berhasil dicatat (${res.receiptNumber}).`,
        'success'
      );
      onSuccess?.();
    } catch (err: any) {
      const errMsg = err?.message || 'Gagal mencatat pembayaran Gagal Debet (Dana Talangan).';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setIsPaying(false);
    }
  };

  const handleCancelInstallment = async (inst: FlexibleCreditInstallmentEntry) => {
    if (cancellingInstallmentNo !== null || isPaying) return;

    const confirmed = await showConfirm({
      title: `Batalkan Angsuran ke-${inst.installment_number}?`,
      message: `Angsuran ke-${inst.installment_number} sebesar ${formatRp(
        inst.amount
      )} (${inst.ref || 'tanpa referensi'}) akan dibatalkan. Sisa utang Dana Talangan dan arus kas terkait akan disesuaikan kembali.`,
      confirmText: 'Ya, Batalkan Angsuran',
      cancelText: 'Batal',
      variant: 'danger',
    });
    if (!confirmed) return;

    setError(null);
    setCancellingInstallmentNo(inst.installment_number);
    try {
      const res = await cancelFailedDebitInstallment(activeRecord.id, {
        installmentNumber: inst.installment_number,
        ref: inst.ref,
      });

      setDetailCredit(res.credit);
      setPayAmountInput(
        res.credit.remaining_balance > 0
          ? res.credit.remaining_balance.toLocaleString('id-ID')
          : ''
      );
      showToast(
        `Angsuran ke-${inst.installment_number} Gagal Debet (Dana Talangan) berhasil dibatalkan.`,
        'success'
      );
      onSuccess?.();
    } catch (err: any) {
      const isConflict409 =
        err instanceof ApiError && err.status === 409;
      const errMsg = isConflict409
        ? err.message ||
          'Pembatalan ditolak (409): Siklus yang sudah LUNAS tidak dapat dibuka kembali karena anggota sudah memiliki siklus Gagal Debet (Dana Talangan) AKTIF yang baru.'
        : err?.message || 'Gagal membatalkan angsuran Gagal Debet (Dana Talangan).';
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setCancellingInstallmentNo(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="failed-debit-detail-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2
                  id="failed-debit-detail-title"
                  className="text-base font-bold text-white truncate"
                >
                  Detail Siklus &amp; Mutasi Gagal Debet (Dana Talangan)
                </h2>
                {isActive ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-200 border border-amber-400/30">
                    <Clock className="w-3 h-3" />
                    Aktif / Belum Lunas
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                    <CheckCircle2 className="w-3 h-3" />
                    Lunas
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 mt-1">
                <span className="font-mono bg-slate-800 px-1.5 py-0.5 rounded text-slate-200 mr-2">
                  NRP: {memberNrp}
                </span>
                <span className="font-semibold text-white">{memberName}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal riwayat mutasi"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Cards */}
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
          <div className="bg-white p-3.5 rounded-xl border border-slate-200">
            <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
              Akumulasi Utang
            </div>
            <div className="text-base font-bold text-slate-900 mt-0.5 font-mono">
              {formatRp(totalPrincipal)}
            </div>
          </div>
          <div className="bg-white p-3.5 rounded-xl border border-emerald-200">
            <div className="text-[11px] font-medium text-emerald-700 uppercase tracking-wide">
              Total Terbayar
            </div>
            <div className="text-base font-bold text-emerald-700 mt-0.5 font-mono">
              {formatRp(totalPaid)}
            </div>
          </div>
          <div
            className={`p-3.5 rounded-xl border ${
              isActive
                ? 'bg-rose-50/70 border-rose-200'
                : 'bg-emerald-50/70 border-emerald-200'
            }`}
          >
            <div
              className={`text-[11px] font-medium uppercase tracking-wide ${
                isActive ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              Sisa Utang
            </div>
            <div
              className={`text-base font-bold mt-0.5 font-mono ${
                isActive ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {formatRp(remainingBalance)}
            </div>
          </div>
          <div
            className={`p-3.5 rounded-xl border ${
              dueHighlight.tone === 'overdue'
                ? 'bg-rose-50 border-rose-300'
                : dueHighlight.tone === 'due_soon'
                  ? 'bg-amber-50 border-amber-300'
                  : 'bg-white border-slate-200'
            }`}
          >
            <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide flex items-center justify-between">
              <span>Batas Waktu</span>
              <span className="font-bold text-slate-700">
                Angsuran ke-{installmentCount}
              </span>
            </div>
            <div className="text-sm font-bold font-mono text-slate-900 mt-0.5 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5 text-slate-500" />
              <span>{dueDate || '-'}</span>
            </div>
            <div
              className={`text-[11px] font-semibold mt-0.5 ${
                dueHighlight.tone === 'overdue'
                  ? 'text-rose-700'
                  : dueHighlight.tone === 'due_soon'
                    ? 'text-amber-800'
                    : 'text-emerald-700'
              }`}
            >
              {dueHighlight.label}
            </div>
          </div>
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2.5 text-xs"
            >
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{error}</div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-rose-500 hover:text-rose-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Quick Payment Form (Free-amount & Lunasi Penuh) */}
          {remainingBalance > 0 && (
            <div className="p-4 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-emerald-900">
                  <Banknote className="w-4 h-4 text-emerald-600" />
                  <span>
                    Pembayaran Cepat — Angsuran ke-{installmentCount + 1}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleSubmitQuickPayment(remainingBalance, true)}
                  disabled={isPaying || cancellingInstallmentNo !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {isPaying ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>Lunasi Penuh ({formatRp(remainingBalance)})</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Nominal Bebas (Rp)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={payAmountInput}
                    onChange={(e) => {
                      const num = parseNumericInput(e.target.value);
                      setPayAmountInput(
                        e.target.value === '' ? '' : num.toLocaleString('id-ID')
                      );
                    }}
                    placeholder="Nominal..."
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Tanggal Bayar
                  </label>
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value || getTodayJakartaYmd())}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Metode Pembayaran
                  </label>
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    <option value="tunai">Tunai</option>
                    <option value="transfer_bank">Transfer Bank</option>
                    <option value="potong_gaji">Potong Gaji</option>
                  </select>
                </div>
                <div className="flex items-end gap-1.5">
                  <input
                    type="text"
                    value={payNotes}
                    onChange={(e) => setPayNotes(e.target.value)}
                    placeholder="Catatan (opsional)"
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => handleSubmitQuickPayment()}
                    disabled={isPaying || cancellingInstallmentNo !== null}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    Bayar
                  </button>
                </div>
              </div>
            </div>
          )}

          {loading && !detailCredit && (
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
              <span>Memuat rincian penambahan &amp; angsuran siklus...</span>
            </div>
          )}

          {/* Section 1: Riwayat Penambahan (Additions) */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-rose-600" />
              Riwayat Penambahan Dana Talangan ({additions.length} Kali)
            </h3>
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                      <th className="px-3 py-2.5 text-center w-10">#</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Tanggal</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Referensi</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Batas Waktu</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Nominal (+)</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Saldo Setelah</th>
                      <th className="px-3 py-2.5">Keterangan &amp; Override</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {additions.map((add, idx) => (
                      <tr key={`${add.date}-${add.ref || idx}`} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2.5 text-center font-semibold text-slate-500">
                          {add.seq ?? idx + 1}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap text-slate-700 font-medium">
                          {formatDateId(add.date)}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-slate-700 whitespace-nowrap">
                          {add.ref || '-'}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-amber-800 whitespace-nowrap">
                          {add.due_date || '-'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700 whitespace-nowrap">
                          +{formatRp(add.amount)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {add.new_rem !== undefined ? formatRp(add.new_rem) : '-'}
                        </td>
                        <td className="px-3 py-2.5 text-slate-700 space-y-1">
                          <div>{add.notes || 'Gagal Debet (Dana Talangan)'}</div>
                          {add.overdue_override && (
                            <div className="inline-flex flex-col gap-0.5 px-2 py-1 rounded-lg bg-amber-50 border border-amber-300 text-[11px] text-amber-900">
                              <span className="inline-flex items-center gap-1 font-bold text-rose-700">
                                <ShieldAlert className="w-3 h-3" />
                                Overdue Override Disetujui
                              </span>
                              <span>
                                Oleh: <strong>{add.approved_by || 'Admin'}</strong>
                              </span>
                              {add.reason && <span>Alasan: {add.reason}</span>}
                              {(add.prev_due || add.new_due) && (
                                <span className="font-mono text-[10px]">
                                  {add.prev_due || '-'} → {add.new_due || add.due_date}
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                    {additions.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                          Belum ada riwayat penambahan pada siklus ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Section 2: Daftar Angsuran ke-1..ke-n */}
          <div className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-emerald-600" />
              Daftar Angsuran ke-1 s/d ke-{installments.length} ({installments.length} Pembayaran)
            </h3>
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                      <th className="px-3 py-2.5 whitespace-nowrap">Angsuran</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Tanggal</th>
                      <th className="px-3 py-2.5 whitespace-nowrap">Metode</th>
                      <th className="px-3 py-2.5">Referensi &amp; Catatan</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Nominal (-)</th>
                      <th className="px-3 py-2.5 text-right whitespace-nowrap">Sisa Setelah</th>
                      <th className="px-3 py-2.5 text-center whitespace-nowrap">Bukti &amp; Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {installments.map((inst) => {
                      const txObj = buildPaymentTxForInst(inst);
                      const isCancelling = cancellingInstallmentNo === inst.installment_number;
                      return (
                        <tr
                          key={`${inst.installment_number}-${inst.ref || inst.date}`}
                          className="hover:bg-slate-50/70 transition-colors"
                        >
                          <td className="px-3 py-2.5 font-bold text-slate-900 whitespace-nowrap">
                            Angsuran ke-{inst.installment_number}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {formatDateId(inst.date)}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 whitespace-nowrap">
                            {formatPaymentMethodLabel(inst.method)}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-mono text-slate-800">{inst.ref || '-'}</div>
                            {inst.notes && (
                              <div className="text-[11px] text-slate-500">{inst.notes}</div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                            -{formatRp(inst.amount)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                            {formatRp(inst.balance_after)}
                          </td>
                          <td className="px-3 py-2.5 text-center whitespace-nowrap">
                            <div className="inline-flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReceiptAction(txObj, 'print')}
                                title="Cetak Bukti / Kwitansi Pembayaran"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold transition-colors cursor-pointer"
                              >
                                <Printer className="w-3 h-3" />
                                <span>Kwitansi</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleReceiptAction(txObj, 'download')}
                                title="Unduh PDF Kwitansi"
                                aria-label="Unduh PDF Kwitansi"
                                className="inline-flex items-center justify-center p-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200 transition-colors cursor-pointer"
                              >
                                <Download className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelInstallment(inst)}
                                disabled={cancellingInstallmentNo !== null || isPaying}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                {isCancelling ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>Membatalkan...</span>
                                  </>
                                ) : (
                                  <>
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Batalkan Angsuran</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {installments.length === 0 && (
                      <tr>
                        <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                          Belum ada pembayaran angsuran tercatat pada siklus ini.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            {isActive && onOpenTopUp && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenTopUp(activeRecord);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors cursor-pointer"
              >
                <PlusCircle className="w-4 h-4" />
                + Tambah Talangan / Catatan
              </button>
            )}
            {isActive && remainingBalance > 0 && onOpenPayment && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPayment(activeRecord);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
              >
                <Banknote className="w-4 h-4" />
                Terima Bayar
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap ml-auto">
            {latestPaymentTx && (
              <button
                type="button"
                onClick={() => handleReceiptAction(latestPaymentTx, 'print')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition-colors cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                Cetak Kwitansi Pembayaran Terakhir
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Tutup
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FailedDebitDetailModal;
