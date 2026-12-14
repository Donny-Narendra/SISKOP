import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Calendar,
  CheckCircle2,
  Clock,
  AlertCircle,
  AlertTriangle,
  Coins,
  Receipt,
  Loader2,
  Wallet,
  Building2,
  User,
  Layers,
  ShieldAlert,
  RotateCcw,
  PlusCircle,
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { formatTanggalLahirWithAge } from '../../utils/dateUtils';
import { useFeedback } from '../../context/FeedbackContext';
import {
  generateCompactRegisterSync,
  generateNextCompactRegister,
} from '../../utils/receiptGenerator';
import {
  cancelStoreCreditInstallment,
  formatStoreCreditPaymentMethodLabel,
  payStoreCreditInstallment,
  StoreCreditPlanWithSchedules,
} from '../../services/storeCreditLedgerService';
import {
  getFlexibleCreditDetail,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditRecord,
} from '../../services/flexibleCreditService';

export interface StoreCreditScheduleModalProps {
  isOpen: boolean;
  plan: StoreCreditPlanWithSchedules | null;
  onClose: () => void;
  onSuccess: () => void;
}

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

function getDueDateStatus(dueDate: string | null | undefined, remainingBalance: number): {
  tone: 'paid' | 'overdue' | 'due_soon' | 'normal';
  diffDays: number | null;
  label: string;
} {
  if (remainingBalance <= 0) {
    return { tone: 'paid', diffDays: null, label: 'LUNAS' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return { tone: 'normal', diffDays: null, label: 'BELUM DISET' };
  }
  const today = getTodayJakartaYmd();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );
  if (diffDays < 0) {
    return {
      tone: 'overdue',
      diffDays,
      label: `OVERDUE (${Math.abs(diffDays)} hari)`,
    };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      diffDays,
      label: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Jatuh Tempo ${diffDays} Hari`,
    };
  }
  return { tone: 'normal', diffDays, label: 'AKTIF' };
}

function formatYmdIndo(dateStr?: string | null): string {
  if (!dateStr) return '-';
  const clean = String(dateStr).trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const [y, m, d] = clean.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export default function StoreCreditScheduleModal({
  isOpen,
  plan,
  onClose,
  onSuccess,
}: StoreCreditScheduleModalProps) {
  const { showToast, showConfirm } = useFeedback();

  const [detailCredit, setDetailCredit] = useState<FlexibleCreditRecord | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState<boolean>(false);

  const [paymentMethod, setPaymentMethod] = useState<'potong_gaji' | 'tunai' | 'transfer_bank'>('potong_gaji');
  const [transactionDate, setTransactionDate] = useState<string>(getTodayJakartaYmd);
  const generateReceiptNo = () => generateCompactRegisterSync('KB');
  const [receiptNo, setReceiptNo] = useState<string>(generateReceiptNo);
  const [notes, setNotes] = useState<string>('');
  const [customAmount, setCustomAmount] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [cancellingInstallmentNo, setCancellingInstallmentNo] = useState<number | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  const fetchLatestDetail = useCallback(async (creditId: string) => {
    if (!creditId) return;
    setIsLoadingDetail(true);
    try {
      const fresh = await getFlexibleCreditDetail(creditId);
      setDetailCredit(fresh);
      setCustomAmount(fresh.remaining_balance > 0 ? String(fresh.remaining_balance) : '');
    } catch {
      // Tetap gunakan snapshot dari props `plan` bila endpoint detail belum tersedia di test/offline
    } finally {
      setIsLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !plan) {
      setDetailCredit(null);
      setPaymentError(null);
      return;
    }

    setDetailCredit(null);
    setPaymentError(null);
    setTransactionDate(getTodayJakartaYmd());
    const initialRemaining =
      plan.remaining_balance !== undefined
        ? Math.max(0, Number(plan.remaining_balance) || 0)
        : Math.max(
            0,
            Number(plan.total_principal_accumulated ?? plan.total_consolidated_debt ?? 0) -
              Number(plan.total_paid ?? 0)
          );
    setCustomAmount(initialRemaining > 0 ? String(initialRemaining) : '');

    let active = true;
    generateNextCompactRegister({
      table: 'flexible_credits',
      column: 'installments_json',
      prefix: 'KB',
    })
      .then((nextCode) => {
        if (active) setReceiptNo(nextCode);
      })
      .catch(() => {});

    if (plan.id) {
      fetchLatestDetail(plan.id);
    }

    return () => {
      active = false;
    };
  }, [isOpen, plan?.id, fetchLatestDetail]);

  if (!isOpen || !plan) return null;

  const additions: FlexibleCreditAdditionEntry[] =
    detailCredit?.additions ?? plan.additions ?? [];
  const installments: FlexibleCreditInstallmentEntry[] = (
    detailCredit?.installments ??
    plan.installments ??
    []
  )
    .slice()
    .sort((a, b) => a.installment_number - b.installment_number);

  const totalPrincipal =
    detailCredit?.total_principal_accumulated ??
    plan.total_principal_accumulated ??
    plan.total_consolidated_debt ??
    additions.reduce((sum, a) => sum + a.amount, 0);
  const totalPaid =
    detailCredit?.total_paid ??
    plan.total_paid ??
    installments.reduce((sum, i) => sum + i.amount, 0);
  const remainingBalance =
    detailCredit?.remaining_balance ??
    plan.remaining_balance ??
    Math.max(0, totalPrincipal - totalPaid);

  const dueDate =
    detailCredit?.due_date ??
    plan.due_date ??
    additions[additions.length - 1]?.due_date ??
    '';
  const additionCount =
    detailCredit?.addition_count ?? plan.addition_count ?? additions.length;
  const installmentCount =
    detailCredit?.installment_count ?? plan.installment_count ?? installments.length;

  const isCyclePaid =
    (detailCredit?.status === 'PAID' || plan.status === 'paid_off') &&
    remainingBalance <= 0;
  const dueStatus = getDueDateStatus(dueDate, remainingBalance);

  const memberName = detailCredit?.member_nama || plan.anggota?.nama || 'Anggota';
  const memberNrp = detailCredit?.member_nrp || plan.anggota?.nrp || '-';
  const memberSatker = detailCredit?.member_satker || plan.anggota?.satker || null;
  const memberDob =
    detailCredit?.member_tanggal_lahir || plan.anggota?.tanggal_lahir || null;

  const handlePayInstallment = async (overrideAmount?: number, settleFull = false) => {
    if (remainingBalance <= 0 || isSubmitting || cancellingInstallmentNo !== null) return;

    const amountToPay = Math.round(
      overrideAmount !== undefined ? overrideAmount : Number(customAmount)
    );
    if (!Number.isFinite(amountToPay) || amountToPay <= 0) {
      showToast('Nominal angsuran harus lebih besar dari Rp 0.', 'warning');
      return;
    }
    if (amountToPay > remainingBalance) {
      showToast(
        `Nominal angsuran melebihi sisa utang (${formatCurrency(remainingBalance)}).`,
        'warning'
      );
      return;
    }

    setPaymentError(null);
    setIsSubmitting(true);
    try {
      const res = await payStoreCreditInstallment({
        creditId: detailCredit?.id || plan.id,
        memberId: detailCredit?.member_id || plan.member_id,
        amount: amountToPay,
        paymentMethod,
        receiptNo: receiptNo.trim() || undefined,
        notes: notes.trim() || undefined,
        transactionDate: transactionDate || getTodayJakartaYmd(),
        settleFull: settleFull || amountToPay === remainingBalance,
      });

      if (res.success) {
        if (res.credit) {
          setDetailCredit(res.credit);
          setCustomAmount(
            res.credit.remaining_balance > 0 ? String(res.credit.remaining_balance) : ''
          );
        }
        setReceiptNo(generateReceiptNo());
        setNotes('');
        const angsuranNo = res.installmentNumber ?? installmentCount + 1;
        showToast(
          `Angsuran ke-${angsuranNo} Bon Toko sebesar ${formatCurrency(amountToPay)} berhasil dicatat.`,
          'success'
        );
        onSuccess();
      } else {
        const errMsg = res.error || 'Gagal menyimpan angsuran bon toko.';
        setPaymentError(errMsg);
        showToast(errMsg, 'error');
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Terjadi kesalahan sistem saat memproses angsuran.';
      setPaymentError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelInstallment = async (inst: FlexibleCreditInstallmentEntry) => {
    if (cancellingInstallmentNo !== null || isSubmitting) return;

    const confirmed = await showConfirm({
      title: `Batalkan Angsuran ke-${inst.installment_number}?`,
      message: `Angsuran ke-${inst.installment_number} sebesar ${formatCurrency(
        inst.amount
      )} (${inst.ref || 'tanpa referensi'}) akan dibatalkan. Sisa utang siklus ini akan dikembalikan dan arus kas terkait akan direkonsiliasi.`,
      confirmText: 'Ya, Batalkan Angsuran',
      cancelText: 'Batal',
      variant: 'danger',
    });
    if (!confirmed) return;

    setPaymentError(null);
    setCancellingInstallmentNo(inst.installment_number);
    try {
      const res = await cancelStoreCreditInstallment({
        creditId: detailCredit?.id || plan.id,
        installmentNumber: inst.installment_number,
        ref: inst.ref,
      });

      if (res.success) {
        if (res.credit) {
          setDetailCredit(res.credit);
          setCustomAmount(
            res.credit.remaining_balance > 0 ? String(res.credit.remaining_balance) : ''
          );
        } else {
          await fetchLatestDetail(plan.id);
        }
        showToast(
          `Angsuran ke-${inst.installment_number} berhasil dibatalkan.`,
          'success'
        );
        onSuccess();
      } else {
        const errMsg =
          res.errorCode === 'ACTIVE_CYCLE_CONFLICT'
            ? res.error ||
              'Tidak dapat membatalkan angsuran pada siklus LUNAS karena anggota sudah memiliki siklus Bon Toko AKTIF yang lebih baru.'
            : res.error || 'Gagal membatalkan angsuran Bon Toko.';
        setPaymentError(errMsg);
        showToast(errMsg, 'error');
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Terjadi kesalahan sistem saat membatalkan angsuran.';
      setPaymentError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setCancellingInstallmentNo(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      data-testid="store-credit-schedule-modal"
    >
      <div className="bg-slate-900 rounded-2xl max-w-4xl w-full shadow-2xl border border-slate-700/80 max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-700/80 flex items-center justify-between bg-gradient-to-r from-emerald-800 to-teal-900 text-white">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center">
              <Calendar className="w-5 h-5 text-emerald-200" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                Detail Siklus &amp; Angsuran Bon Toko
              </h2>
              <p className="text-xs text-emerald-100">
                Riwayat penambahan nota, batas waktu pelunasan, dan Angsuran ke-n kredit bon toko anggota
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-white/80 hover:text-white hover:bg-white/10 rounded-xl transition-colors"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-6 flex-1 bg-slate-900 text-slate-100 text-sm">
          {/* 1. Ringkasan Identitas Anggota, Akumulasi Siklus & Batas Waktu */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Profil Anggota */}
            <div className="bg-slate-800/80 border border-emerald-700/50 rounded-xl p-4 flex flex-col justify-between">
              <div className="flex items-center gap-2 mb-2 text-emerald-300 font-semibold">
                <User className="w-4 h-4" />
                <span>Identitas Anggota</span>
              </div>
              <div>
                <p className="text-base font-bold text-white">{memberName}</p>
                <p className="text-xs text-slate-300">
                  NRP: <span className="font-semibold text-white">{memberNrp}</span>
                </p>
                {memberSatker && (
                  <p className="text-xs text-slate-300">
                    Satker:{' '}
                    <span className="font-semibold text-emerald-300">
                      {memberSatker.toUpperCase()}
                    </span>
                  </p>
                )}
                {memberDob && (
                  <p className="text-xs text-slate-300">
                    Tgl Lahir:{' '}
                    <span className="font-semibold text-white">
                      {formatTanggalLahirWithAge(memberDob)}
                    </span>
                  </p>
                )}
              </div>
              <div className="mt-3 pt-2 border-t border-slate-700/80 flex items-center justify-between text-xs">
                <span className="text-slate-400">Status Siklus:</span>
                <span
                  className={`font-bold uppercase ${
                    isCyclePaid ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {isCyclePaid ? 'Lunas' : 'Aktif'}
                </span>
              </div>
            </div>

            {/* Ringkasan Saldo Siklus Mesin 3 */}
            <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-2 text-slate-200 font-semibold">
                <Layers className="w-4 h-4 text-emerald-400" />
                <span>Ringkasan Siklus Bon</span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-300">Akumulasi Utang:</span>
                  <span className="font-semibold text-slate-100">
                    {formatCurrency(totalPrincipal)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-300">Total Terbayar:</span>
                  <span className="font-semibold text-emerald-400">
                    - {formatCurrency(totalPaid)}
                  </span>
                </div>
                <div className="pt-1.5 border-t border-slate-700 flex justify-between font-bold text-white">
                  <span>Sisa Utang:</span>
                  <span
                    className={
                      remainingBalance > 0 ? 'text-amber-300' : 'text-emerald-400'
                    }
                  >
                    {formatCurrency(remainingBalance)}
                  </span>
                </div>
              </div>
            </div>

            {/* Progres Angsuran & Batas Waktu */}
            <div className="bg-slate-800/80 border border-teal-700/50 rounded-xl p-4 flex flex-col justify-between">
              <div className="flex items-center gap-2 mb-2 text-teal-300 font-semibold">
                <Coins className="w-4 h-4" />
                <span>Progres &amp; Batas Waktu</span>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Progres Angsuran:</span>
                  <span className="font-bold text-white">
                    {installmentCount > 0
                      ? `Angsuran ke-${installmentCount}`
                      : 'Belum Ada Angsuran'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Riwayat Nota:</span>
                  <span className="font-semibold text-teal-200">
                    {additionCount}x Penambahan
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Batas Waktu:</span>
                  <span className="font-mono font-bold text-white">
                    {dueDate || '-'}
                  </span>
                </div>
              </div>
              <div className="mt-2 pt-2 border-t border-slate-700/80 flex items-center justify-between">
                <span className="text-[11px] text-slate-400">Status Tempo:</span>
                {dueStatus.tone === 'paid' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs bg-emerald-950/90 text-emerald-300 border border-emerald-700/70 font-semibold">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    LUNAS
                  </span>
                ) : dueStatus.tone === 'overdue' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs bg-rose-950/90 text-rose-300 border border-rose-700/70 font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {dueStatus.label}
                  </span>
                ) : dueStatus.tone === 'due_soon' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs bg-amber-950/90 text-amber-300 border border-amber-700/70 font-semibold">
                    <Clock className="w-3.5 h-3.5" />
                    {dueStatus.label}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs bg-slate-800 text-slate-300 border border-slate-600 font-semibold">
                    {dueStatus.label}
                  </span>
                )}
              </div>
            </div>
          </div>

          {isLoadingDetail && (
            <div className="flex items-center gap-2 text-xs text-slate-300 bg-slate-800/70 border border-slate-700 rounded-lg px-3 py-2">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
              <span>Memuat rincian riwayat penambahan &amp; angsuran siklus...</span>
            </div>
          )}

          {/* 2. Formulir Pembayaran Angsuran ke-(n+1) Nominal Bebas */}
          {remainingBalance > 0 && (
            <div className="bg-slate-800/60 border border-slate-700 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-emerald-400" />
                  Pembayaran Cepat — Angsuran ke-{installmentCount + 1}
                </h3>
                <button
                  type="button"
                  onClick={() => handlePayInstallment(remainingBalance, true)}
                  disabled={isSubmitting || cancellingInstallmentNo !== null}
                  className="px-3 py-1.5 bg-teal-600 hover:bg-teal-500 active:bg-teal-700 disabled:opacity-50 text-white rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-colors shadow-sm"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Memproses...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Lunasi Penuh ({formatCurrency(remainingBalance)})</span>
                    </>
                  )}
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                {/* Pilihan Metode Bayar */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Metode Pembayaran
                  </label>
                  <div className="flex rounded-lg border border-slate-600 overflow-hidden text-xs">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('potong_gaji')}
                      className={`flex-1 py-1.5 px-2 font-medium flex items-center justify-center gap-1 transition-colors ${
                        paymentMethod === 'potong_gaji'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      Gaji
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('tunai')}
                      className={`flex-1 py-1.5 px-2 font-medium flex items-center justify-center gap-1 transition-colors border-l border-slate-600 ${
                        paymentMethod === 'tunai'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      <Coins className="w-3.5 h-3.5" />
                      Tunai
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('transfer_bank')}
                      className={`flex-1 py-1.5 px-2 font-medium flex items-center justify-center gap-1 transition-colors border-l border-slate-600 ${
                        paymentMethod === 'transfer_bank'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      <Building2 className="w-3.5 h-3.5" />
                      Transfer
                    </button>
                  </div>
                </div>

                {/* Tanggal Pembayaran */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Tanggal Transaksi
                  </label>
                  <input
                    type="date"
                    value={transactionDate}
                    onChange={(e) => setTransactionDate(e.target.value || getTodayJakartaYmd())}
                    className="w-full text-xs px-3 py-1.5 bg-slate-800 border border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-white font-mono"
                  />
                </div>

                {/* No Kwitansi */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    No. Bukti / Kwitansi
                  </label>
                  <input
                    type="text"
                    value={receiptNo}
                    onChange={(e) => setReceiptNo(e.target.value)}
                    placeholder="Contoh: KB2612-0001"
                    className="w-full text-xs px-3 py-1.5 bg-slate-800 border border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-white placeholder-slate-400 font-mono"
                  />
                </div>

                {/* Nominal Bebas */}
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    Nominal Angsuran (Rp)
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min="1"
                      max={remainingBalance}
                      value={customAmount}
                      onChange={(e) => setCustomAmount(e.target.value)}
                      placeholder="Nominal bebas..."
                      className="w-full text-right bg-slate-800 border border-slate-600 text-white font-semibold rounded-lg px-2.5 py-1.5 text-xs focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handlePayInstallment()}
                      disabled={isSubmitting || cancellingInstallmentNo !== null}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg font-semibold text-xs whitespace-nowrap transition-colors"
                    >
                      Bayar
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Catatan (Opsional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Keterangan angsuran Bon Toko..."
                  className="w-full text-xs px-3 py-1.5 bg-slate-800 border border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500 text-white placeholder-slate-400"
                />
              </div>
            </div>
          )}

          {/* Alert Error Penyimpanan / Pembatalan */}
          {paymentError && (
            <div
              role="alert"
              className="bg-rose-950/80 border border-rose-700/80 text-rose-200 rounded-xl px-4 py-3 text-xs flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="flex-1">
                <p className="font-bold text-rose-300">Operasi Angsuran Ditolak</p>
                <p className="mt-0.5">{paymentError}</p>
              </div>
              <button
                type="button"
                onClick={() => setPaymentError(null)}
                className="text-rose-300 hover:text-white"
                title="Tutup pesan error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 3. Riwayat Penambahan Bon (Additions) */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-rose-400" />
              Riwayat Penambahan Bon ({additions.length} Nota)
            </h3>
            <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900 shadow-sm">
              <table className="w-full text-left border-collapse text-xs bg-slate-900">
                <thead className="bg-slate-800/95 border-b border-slate-700 text-xs font-bold uppercase tracking-wider text-slate-200">
                  <tr>
                    <th className="py-2.5 px-3 text-center w-10">#</th>
                    <th className="py-2.5 px-3">Tanggal</th>
                    <th className="py-2.5 px-3">Nomor Nota / Ref</th>
                    <th className="py-2.5 px-3">Batas Waktu</th>
                    <th className="py-2.5 px-3 text-right">Nominal (+)</th>
                    <th className="py-2.5 px-3 text-right">Saldo Setelah</th>
                    <th className="py-2.5 px-3">Keterangan / Override</th>
                  </tr>
                </thead>
                <tbody className="bg-slate-900 divide-y divide-slate-800">
                  {additions.map((add, idx) => (
                    <tr
                      key={`${add.date}-${add.ref || idx}`}
                      className="bg-slate-900 hover:bg-slate-800/70 transition-colors"
                    >
                      <td className="py-2.5 px-3 text-center font-semibold text-slate-400">
                        {add.seq ?? idx + 1}
                      </td>
                      <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                        {formatYmdIndo(add.date)}
                      </td>
                      <td className="py-2.5 px-3 font-mono font-semibold text-rose-300 whitespace-nowrap">
                        {add.ref || '-'}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-amber-300 whitespace-nowrap">
                        {add.due_date || '-'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-rose-300 whitespace-nowrap">
                        +{formatCurrency(add.amount)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-slate-200 whitespace-nowrap">
                        {add.new_rem !== undefined ? formatCurrency(add.new_rem) : '-'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300 space-y-1">
                        <div>{add.notes || 'Belanja Bon POS'}</div>
                        {add.overdue_override && (
                          <div className="inline-flex flex-col gap-0.5 px-2 py-1 rounded-lg bg-amber-950/90 border border-amber-700/70 text-[11px] text-amber-200">
                            <span className="inline-flex items-center gap-1 font-bold text-amber-300">
                              <ShieldAlert className="w-3 h-3" />
                              Overdue Override
                            </span>
                            <span>
                              Disetujui: <strong>{add.approved_by || 'Admin'}</strong>
                            </span>
                            {add.reason && <span>Alasan: {add.reason}</span>}
                            {(add.prev_due || add.new_due) && (
                              <span className="font-mono text-[10px]">
                                Batas Waktu: {add.prev_due || '-'} →{' '}
                                {add.new_due || add.due_date}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {additions.length === 0 && (
                    <tr className="bg-slate-900">
                      <td colSpan={7} className="py-5 text-center text-slate-400">
                        Belum ada riwayat penambahan nota pada siklus ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* 4. Daftar Angsuran (Angsuran ke-1..ke-n) */}
          <div className="space-y-2.5">
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              Daftar Angsuran ke-1 s/d ke-{installments.length} ({installments.length} Pembayaran)
            </h3>

            <div className="overflow-x-auto rounded-xl border border-slate-700/80 bg-slate-900 shadow-sm">
              <table className="w-full text-left border-collapse text-xs bg-slate-900">
                <thead className="bg-slate-800/95 border-b border-slate-700 text-xs font-bold uppercase tracking-wider text-slate-200">
                  <tr>
                    <th className="py-3 px-3 font-bold">Angsuran</th>
                    <th className="py-3 px-3 font-bold">Tanggal</th>
                    <th className="py-3 px-3 font-bold">Metode</th>
                    <th className="py-3 px-3 font-bold">Referensi</th>
                    <th className="py-3 px-3 font-bold text-right">Nominal (-)</th>
                    <th className="py-3 px-3 font-bold text-right">Sisa Setelah</th>
                    <th className="py-3 px-3 font-bold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="bg-slate-900 divide-y divide-slate-800">
                  {installments.map((inst) => {
                    const isCancelling = cancellingInstallmentNo === inst.installment_number;
                    return (
                      <tr
                        key={`${inst.installment_number}-${inst.ref || inst.date}`}
                        className="bg-slate-900 hover:bg-slate-800/80 transition-colors"
                      >
                        <td className="py-2.5 px-3 font-bold text-white whitespace-nowrap">
                          Angsuran ke-{inst.installment_number}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300 font-medium whitespace-nowrap">
                          {formatYmdIndo(inst.date)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                          {formatStoreCreditPaymentMethodLabel(inst.method)}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-emerald-300 whitespace-nowrap">
                          <div>{inst.ref || '-'}</div>
                          {inst.notes && (
                            <div className="text-[11px] font-sans text-slate-400">
                              {inst.notes}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold text-emerald-400 whitespace-nowrap">
                          -{formatCurrency(inst.amount)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-slate-200 whitespace-nowrap">
                          {formatCurrency(inst.balance_after)}
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleCancelInstallment(inst)}
                            disabled={cancellingInstallmentNo !== null || isSubmitting}
                            className="inline-flex items-center gap-1 px-2.5 py-1 bg-rose-950/90 hover:bg-rose-900 text-rose-300 border border-rose-700/70 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50"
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
                        </td>
                      </tr>
                    );
                  })}
                  {installments.length === 0 && (
                    <tr className="bg-slate-900">
                      <td colSpan={7} className="py-6 text-center text-slate-400">
                        Belum ada angsuran tercatat untuk siklus Bon Toko ini.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3 border-t border-slate-700/80 bg-slate-800/90 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-300">
            Angsuran nominal bebas dicatat berurutan (Angsuran ke-1..ke-n) dan otomatis menutup siklus menjadi LUNAS saat sisa mencapai Rp 0.
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-slate-100 rounded-xl font-medium text-xs transition-colors"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
}
