import React, { useState, useEffect } from 'react';
import {
  X,
  CreditCard,
  Coins,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Loader2,
  Wallet,
  Building2,
  Receipt,
  Calendar,
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { useFeedback } from '../../context/FeedbackContext';
import {
  formatCompactRegister,
  generateNextCompactRegister,
} from '../../utils/receiptGenerator';
import {
  payStoreCreditInstallment,
  getMemberUnpaidStoreCreditSummary,
  getMembersWithDebt,
} from '../../services/storeCreditLedgerService';

interface MemberOption {
  id: string;
  nama: string;
  nrp: string;
  debt: number;
  creditId?: string;
  dueDate?: string;
  isOverdue?: boolean;
}

function getLocalTodayIso(): string {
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
    // Fallback ke tanggal lokal browser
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
    return { tone: 'paid', diffDays: null, label: 'Lunas' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return { tone: 'normal', diffDays: null, label: '-' };
  }
  const today = getLocalTodayIso();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );
  if (diffDays < 0) {
    return {
      tone: 'overdue',
      diffDays,
      label: `Overdue (${Math.abs(diffDays)} hari)`,
    };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      diffDays,
      label: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Jatuh Tempo ${diffDays} Hari`,
    };
  }
  return { tone: 'normal', diffDays, label: 'Aktif' };
}

interface BayarBonModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialMemberId?: string;
  initialCreditId?: string;
  initialSaleId?: string;
  initialDebtAmount?: number;
  initialDueDate?: string | null;
  initialInstallmentCount?: number;
  initialReceiptNo?: string;
  initialMemberName?: string;
}

export default function BayarBonModal({
  isOpen,
  onClose,
  onSuccess,
  initialMemberId,
  initialCreditId,
  initialDebtAmount,
  initialDueDate,
  initialInstallmentCount,
  initialReceiptNo,
  initialMemberName,
}: BayarBonModalProps) {
  const { showToast } = useFeedback();

  const [members, setMembers] = useState<MemberOption[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(initialMemberId || '');
  const [activeCreditId, setActiveCreditId] = useState<string>(initialCreditId || '');
  const [currentDebt, setCurrentDebt] = useState<number>(initialDebtAmount || 0);
  const [dueDate, setDueDate] = useState<string>(initialDueDate || '');
  const [installmentCount, setInstallmentCount] = useState<number>(initialInstallmentCount || 0);
  const [amount, setAmount] = useState<string>(initialDebtAmount ? String(initialDebtAmount) : '');
  const [paymentMethod, setPaymentMethod] = useState<'potong_gaji' | 'tunai' | 'transfer_bank'>('potong_gaji');
  const [transactionDate, setTransactionDate] = useState<string>(getLocalTodayIso);
  const [referenceNo, setReferenceNo] = useState<string>(() => formatCompactRegister('KB', 1));
  const [notes, setNotes] = useState<string>(
    initialReceiptNo ? `Angsuran Bon Struk #${initialReceiptNo}` : 'Angsuran Bon Toko Kasir'
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isLoadingMembers, setIsLoadingMembers] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen) return;
    setTransactionDate(getLocalTodayIso());
    setNotes(
      initialReceiptNo ? `Angsuran Bon Struk #${initialReceiptNo}` : 'Angsuran Bon Toko Kasir'
    );

    if (initialMemberId) {
      setSelectedMemberId(initialMemberId);
      setActiveCreditId(initialCreditId || '');
      if (initialDebtAmount !== undefined) {
        setCurrentDebt(initialDebtAmount);
        setAmount(String(initialDebtAmount));
      }
      if (initialDueDate !== undefined) {
        setDueDate(initialDueDate || '');
      }
      if (initialInstallmentCount !== undefined) {
        setInstallmentCount(initialInstallmentCount);
      }
      loadMemberCreditState(initialMemberId, initialDebtAmount === undefined);
    } else {
      setActiveCreditId('');
      setDueDate('');
      setInstallmentCount(0);
      loadDebtorMembers();
    }

    const syncFallback = formatCompactRegister('KB', 1);
    setReferenceNo(syncFallback);
    generateNextCompactRegister({
      table: 'flexible_credits',
      column: 'installments_json',
      prefix: 'KB',
    })
      .then((nextCode) => {
        setReferenceNo((prev) => (prev === syncFallback ? nextCode : prev));
      })
      .catch(() => {});
  }, [
    isOpen,
    initialMemberId,
    initialCreditId,
    initialDebtAmount,
    initialDueDate,
    initialInstallmentCount,
    initialReceiptNo,
  ]);

  const loadMemberCreditState = async (memberId: string, overwriteAmount = true) => {
    try {
      const summary = await getMemberUnpaidStoreCreditSummary(memberId);
      const activeCredit = summary.activeCredit;
      if (activeCredit) {
        setActiveCreditId(activeCredit.id);
        setDueDate(activeCredit.due_date || '');
        setInstallmentCount(activeCredit.installment_count || 0);
        setCurrentDebt(activeCredit.remaining_balance);
        if (overwriteAmount) {
          setAmount(String(activeCredit.remaining_balance));
        }
      } else {
        setActiveCreditId(summary.activePlan?.id || '');
        setDueDate(summary.due_date || '');
        setInstallmentCount(summary.installment_count || 0);
        setCurrentDebt(summary.unpaidBalance);
        if (overwriteAmount) {
          setAmount(String(summary.unpaidBalance));
        }
      }
    } catch (err) {
      console.warn('Gagal memuat siklus Bon Toko aktif:', err);
    }
  };

  const loadDebtorMembers = async () => {
    setIsLoadingMembers(true);
    try {
      const data = await getMembersWithDebt();
      setMembers(data);
      if (data.length > 0) {
        const target = data.find((m) => m.id === selectedMemberId) || data[0];
        setSelectedMemberId(target.id);
        setActiveCreditId(target.creditId || '');
        setDueDate(target.dueDate || '');
        setCurrentDebt(target.debt);
        setAmount(String(target.debt));
        await loadMemberCreditState(target.id, true);
      } else {
        setSelectedMemberId('');
        setActiveCreditId('');
        setCurrentDebt(0);
        setAmount('');
      }
    } catch (err) {
      console.warn('Gagal memuat daftar anggota berutang:', err);
    } finally {
      setIsLoadingMembers(false);
    }
  };

  const handleMemberChange = async (memberId: string) => {
    setSelectedMemberId(memberId);
    const found = members.find((m) => m.id === memberId);
    if (found) {
      setActiveCreditId(found.creditId || '');
      setDueDate(found.dueDate || '');
      setCurrentDebt(found.debt);
      setAmount(String(found.debt));
    }
    if (memberId) {
      await loadMemberCreditState(memberId, true);
    }
  };

  const handlePayFull = () => {
    setAmount(String(currentDebt));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedMemberId && !activeCreditId) {
      showToast('Pilih anggota yang akan membayar angsuran bon.', 'warning');
      return;
    }

    const numericAmount = Math.round(Number(amount));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast('Nominal angsuran harus lebih dari Rp 0.', 'warning');
      return;
    }

    if (currentDebt > 0 && numericAmount > currentDebt) {
      showToast(
        `Nominal angsuran melebihi sisa utang (${formatCurrency(currentDebt)}).`,
        'warning'
      );
      return;
    }

    setIsLoading(true);
    try {
      const res = await payStoreCreditInstallment({
        creditId: activeCreditId || undefined,
        memberId: selectedMemberId,
        amount: numericAmount,
        paymentMethod,
        receiptNo: referenceNo.trim() || undefined,
        notes: notes.trim() || undefined,
        transactionDate: transactionDate || getLocalTodayIso(),
        settleFull: currentDebt > 0 && numericAmount === currentDebt,
      });

      if (res.success) {
        const angsuranNo = res.installmentNumber ?? installmentCount + 1;
        showToast(
          `Angsuran ke-${angsuranNo} Bon Toko sebesar ${formatCurrency(numericAmount)} berhasil dicatat.`,
          'success'
        );
        onSuccess();
        onClose();
      } else {
        showToast(res.error || 'Gagal menyimpan angsuran bon toko.', 'error');
      }
    } catch (err: any) {
      console.error('Error bayar bon:', err);
      showToast(err?.message || 'Terjadi kesalahan sistem saat memproses angsuran.', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen) return null;

  const dueStatus = getDueDateStatus(dueDate, currentDebt);
  const nextInstallmentNumber = installmentCount + 1;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-200">
        {/* Header */}
        <div className="px-6 py-4 bg-rose-700 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-rose-600/70 rounded-lg">
              <CreditCard className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">Catat Pelunasan Bon Toko</h3>
              <p className="text-xs text-rose-200">
                Pembayaran Angsuran ke-{nextInstallmentNumber} Piutang Belanja Kasir Anggota
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-rose-200 hover:text-white p-1 rounded-lg hover:bg-rose-600/50 transition-colors"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs sm:text-sm max-h-[85vh] overflow-y-auto">
          {/* Member Selection */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Anggota Peminjam (Debitur)
            </label>
            {initialMemberId ? (
              <div className="p-2.5 bg-gray-50 border border-gray-200 rounded-lg font-medium text-gray-800">
                {initialMemberName || 'Anggota Terpilih'}
              </div>
            ) : (
              <select
                value={selectedMemberId}
                onChange={(e) => handleMemberChange(e.target.value)}
                disabled={isLoadingMembers || members.length === 0}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              >
                {members.length === 0 ? (
                  <option value="">Tidak ada anggota dengan utang aktif</option>
                ) : (
                  members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.nama} ({m.nrp}) — Sisa Bon: {formatCurrency(m.debt)}
                    </option>
                  ))
                )}
              </select>
            )}
          </div>

          {/* Sisa Utang Bon Aktif & Batas Waktu Card */}
          <div className="p-3.5 bg-rose-50/70 border border-rose-200 rounded-xl space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <span className="text-xs text-rose-800 font-medium">
                  Total Sisa Bon Tertunggak:
                </span>
                <div className="text-xl font-bold text-rose-900 mt-0.5">
                  {formatCurrency(currentDebt)}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                  Angsuran ke-{nextInstallmentNumber}
                </span>
                {currentDebt > 0 && (
                  <button
                    type="button"
                    onClick={handlePayFull}
                    className="px-3 py-1 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg shadow-sm transition-colors"
                  >
                    Lunasi Penuh
                  </button>
                )}
              </div>
            </div>

            {dueDate && (
              <div
                className={`flex items-center justify-between px-2.5 py-1.5 rounded-lg border text-xs ${
                  dueStatus.tone === 'overdue'
                    ? 'bg-rose-100 border-rose-300 text-rose-900'
                    : dueStatus.tone === 'due_soon'
                      ? 'bg-amber-50 border-amber-300 text-amber-900'
                      : 'bg-white border-rose-200/70 text-gray-700'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Calendar className="w-3.5 h-3.5" />
                  Batas Waktu: <strong className="font-mono">{dueDate}</strong>
                </span>
                {dueStatus.tone === 'overdue' ? (
                  <span className="inline-flex items-center gap-1 font-bold text-rose-800">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {dueStatus.label}
                  </span>
                ) : dueStatus.tone === 'due_soon' ? (
                  <span className="inline-flex items-center gap-1 font-bold text-amber-800">
                    <Clock className="w-3.5 h-3.5" />
                    {dueStatus.label}
                  </span>
                ) : null}
              </div>
            )}
          </div>

          {/* Nominal Pelunasan */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Nominal Pelunasan (Rp) — Bebas (1 s/d {formatCurrency(currentDebt)})
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 font-bold">
                Rp
              </span>
              <input
                type="number"
                min="1"
                max={currentDebt > 0 ? currentDebt : undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0"
                required
                className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg font-semibold text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              />
            </div>
            {/* Quick buttons */}
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              <span className="text-[11px] text-gray-500">Preset:</span>
              {[50000, 100000, 200000].map((val) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setAmount(String(Math.min(currentDebt || val, val)))}
                  className="px-2 py-0.5 text-[11px] bg-gray-100 hover:bg-gray-200 text-gray-700 rounded transition-colors"
                >
                  {formatCurrency(val)}
                </button>
              ))}
            </div>
          </div>

          {/* Metode Pembayaran */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1.5">
              Metode Pembayaran
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label
                className={`flex flex-col items-center justify-center p-2.5 rounded-xl border cursor-pointer text-xs transition-colors ${
                  paymentMethod === 'potong_gaji'
                    ? 'border-rose-600 bg-rose-50/50 text-rose-900 font-semibold'
                    : 'border-gray-200 hover:bg-gray-50 text-gray-600'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="potong_gaji"
                  checked={paymentMethod === 'potong_gaji'}
                  onChange={() => setPaymentMethod('potong_gaji')}
                  className="sr-only"
                />
                <Building2 className="w-4 h-4 mb-1 text-rose-600" />
                <span>Potong Gaji</span>
              </label>

              <label
                className={`flex flex-col items-center justify-center p-2.5 rounded-xl border cursor-pointer text-xs transition-colors ${
                  paymentMethod === 'tunai'
                    ? 'border-emerald-600 bg-emerald-50/50 text-emerald-900 font-semibold'
                    : 'border-gray-200 hover:bg-gray-50 text-gray-600'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="tunai"
                  checked={paymentMethod === 'tunai'}
                  onChange={() => setPaymentMethod('tunai')}
                  className="sr-only"
                />
                <Coins className="w-4 h-4 mb-1 text-emerald-600" />
                <span>Tunai Kasir</span>
              </label>

              <label
                className={`flex flex-col items-center justify-center p-2.5 rounded-xl border cursor-pointer text-xs transition-colors ${
                  paymentMethod === 'transfer_bank'
                    ? 'border-blue-600 bg-blue-50/50 text-blue-900 font-semibold'
                    : 'border-gray-200 hover:bg-gray-50 text-gray-600'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="transfer_bank"
                  checked={paymentMethod === 'transfer_bank'}
                  onChange={() => setPaymentMethod('transfer_bank')}
                  className="sr-only"
                />
                <Wallet className="w-4 h-4 mb-1 text-blue-600" />
                <span>Transfer Bank</span>
              </label>
            </div>
            {paymentMethod === 'tunai' && (
              <p className="text-[11px] text-emerald-700 mt-1.5 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Otomatis dicatat ke buku arus kas (cash flow) kategori Pelunasan Bon Toko.
              </p>
            )}
          </div>

          {/* Tanggal Pembukuan */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Tanggal Pembukuan
            </label>
            <input
              type="date"
              value={transactionDate}
              onChange={(e) => setTransactionDate(e.target.value || getLocalTodayIso())}
              required
              className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500 text-xs font-mono"
            />
          </div>

          {/* No. Kwitansi / Referensi */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Nomor Bukti / Referensi
            </label>
            <div className="relative">
              <Receipt className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                required
                className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500 text-xs font-mono"
              />
            </div>
          </div>

          {/* Catatan Pelunasan */}
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Catatan / Keterangan
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Keterangan tambahan angsuran..."
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500 text-xs"
            />
          </div>

          {/* Footer Actions */}
          <div className="pt-3 border-t border-gray-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="px-4 py-2 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isLoading || currentDebt <= 0}
              className="inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 active:bg-rose-800 rounded-lg shadow-sm transition-colors disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Menyimpan...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Simpan Pelunasan</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
