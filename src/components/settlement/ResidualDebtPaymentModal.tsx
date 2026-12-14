import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Calendar,
  CheckCircle2,
  History,
  Lock,
  RotateCcw,
  Unlock,
  X,
} from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import {
  ResidualDebtInstallmentItem,
  ResidualDebtItem,
  settlementService,
} from '../../services/settlementService';
import { formatCurrency } from '../../utils/formatCurrency';
import { getTodayJakartaYmd } from './ClearanceActionModal';

interface ResidualDebtPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  debt: ResidualDebtItem | null;
  onSuccess?: (result: {
    action: 'pay' | 'cancel';
    membershipStatusUpdated?: string;
    message: string;
  }) => void | Promise<void>;
}

function formatPaymentMethodLabel(method?: string | null): string {
  const lower = String(method || '').trim().toLowerCase();
  if (lower === 'tunai') return 'Tunai Kasir';
  if (lower === 'transfer_bank') return 'Transfer Bank';
  if (lower === 'kompensasi_shu' || lower === 'kompensasi_shu_rat') return 'Kompensasi SHU RAT';
  return method || '-';
}

export const ResidualDebtPaymentModal: React.FC<ResidualDebtPaymentModalProps> = ({
  isOpen,
  onClose,
  debt,
  onSuccess,
}) => {
  const { showConfirm, showToast } = useFeedback();

  const [currentDebt, setCurrentDebt] = useState<ResidualDebtItem | null>(debt);
  const [amountInput, setAmountInput] = useState<string>('');
  const [transactionDate, setTransactionDate] = useState<string>(() => getTodayJakartaYmd());
  const [method, setMethod] = useState<'tunai' | 'transfer_bank'>('tunai');
  const [notes, setNotes] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [cancellingKey, setCancellingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<{
    type: 'upgraded' | 'reverted' | 'info';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen || !debt) return;
    setCurrentDebt(debt);
    setAmountInput(debt.remaining_balance > 0 ? String(debt.remaining_balance) : '');
    setTransactionDate(getTodayJakartaYmd());
    setMethod('tunai');
    setNotes('');
    setError(null);
    setStatusNotice(null);
    setCancellingKey(null);
  }, [isOpen, debt]);

  if (!isOpen || !currentDebt) return null;

  const isPaidOff =
    currentDebt.credit_status === 'PAID' || currentDebt.remaining_balance <= 0;
  const nextInstallmentNumber = (currentDebt.installment_count || 0) + 1;

  const applyCreditUpdate = (
    creditPayload: Record<string, unknown> | undefined,
    membershipStatusUpdated?: 'RESIGNED' | 'RESIGNED_DEBT'
  ) => {
    if (!creditPayload) return;
    setCurrentDebt((prev) => {
      if (!prev) return prev;
      const nextRemaining = Math.max(
        0,
        Math.round(Number(creditPayload.remaining_balance ?? prev.remaining_balance))
      );
      const nextStatus: 'ACTIVE' | 'PAID' =
        String(creditPayload.status ?? prev.credit_status).toUpperCase() === 'PAID'
          ? 'PAID'
          : 'ACTIVE';
      const nextMembership =
        membershipStatusUpdated ?? prev.membership_status;
      return {
        ...prev,
        remaining_balance: nextRemaining,
        total_paid: Math.max(
          0,
          Math.round(Number(creditPayload.total_paid ?? prev.total_paid))
        ),
        total_principal_accumulated: Math.max(
          0,
          Math.round(
            Number(
              creditPayload.total_principal_accumulated ?? prev.total_principal_accumulated
            )
          )
        ),
        installment_count: Math.trunc(
          Number(creditPayload.installment_count ?? prev.installment_count)
        ),
        credit_status: nextStatus,
        closed_at: (creditPayload.closed_at as string | null | undefined) ?? prev.closed_at,
        is_overdue: Boolean(creditPayload.is_overdue ?? false),
        installments: Array.isArray(creditPayload.installments)
          ? (creditPayload.installments as ResidualDebtInstallmentItem[])
          : prev.installments,
        membership_status: nextMembership,
        surat_lunas_unlocked:
          String(nextMembership || '').toUpperCase() === 'RESIGNED',
      };
    });
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || cancellingKey) return;

    setError(null);
    setStatusNotice(null);

    const cleanDigits = amountInput.replace(/[^\d]/g, '');
    const parsedAmount = cleanDigits ? Math.round(Number(cleanDigits)) : 0;

    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Nominal angsuran harus lebih besar dari Rp 0.');
      return;
    }

    if (parsedAmount > currentDebt.remaining_balance) {
      setError(
        `Nominal angsuran melebihi sisa Sisa Kliring (${formatCurrency(
          currentDebt.remaining_balance
        )}).`
      );
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) {
      setError('Tanggal transaksi wajib diisi dengan format YYYY-MM-DD.');
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await settlementService.paySisaKliringInstallment({
        credit_id: currentDebt.credit_id,
        amount: parsedAmount,
        transaction_date: transactionDate,
        method,
        notes: notes.trim() || undefined,
      });

      applyCreditUpdate(res.credit, res.membershipStatusUpdated);
      const updatedRemaining = Math.max(
        0,
        Math.round(
          Number(
            (res.credit as Record<string, unknown> | undefined)?.remaining_balance ??
              currentDebt.remaining_balance - parsedAmount
          )
        )
      );
      setAmountInput(updatedRemaining > 0 ? String(updatedRemaining) : '');
      setNotes('');

      const upgradedToResigned =
        res.membershipStatusUpdated === 'RESIGNED' || res.is_cycle_closed;

      const msg = upgradedToResigned
        ? `Angsuran ke-${res.installment_number} lunas penuh! Status ${currentDebt.nama} otomatis berubah dari RESIGNED_DEBT menjadi RESIGNED (Surat Keterangan Lunas terbuka).`
        : `Angsuran ke-${res.installment_number} sebesar ${formatCurrency(
            parsedAmount
          )} berhasil dicatat. Sisa Sisa Kliring: ${formatCurrency(updatedRemaining)}.`;

      setStatusNotice({
        type: upgradedToResigned ? 'upgraded' : 'info',
        text: msg,
      });
      showToast(msg, 'success');

      if (onSuccess) {
        await onSuccess({
          action: 'pay',
          membershipStatusUpdated: res.membershipStatusUpdated,
          message: msg,
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Gagal mencatat angsuran Sisa Kliring.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelInstallment = async (inst: ResidualDebtInstallmentItem) => {
    if (isSubmitting || cancellingKey) return;

    const confirmed = await showConfirm({
      title: `Batalkan Angsuran ke-${inst.installment_number}?`,
      message: `Anda akan membatalkan Angsuran ke-${inst.installment_number} sebesar ${formatCurrency(
        inst.amount
      )} (Ref: ${inst.ref || '-'}) untuk ${currentDebt.nama}.\n\nSaldo Sisa Kliring akan bertambah kembali. Jika anggota sudah berstatus RESIGNED, status keanggotaan akan otomatis kembali menjadi RESIGNED_DEBT dan Surat Keterangan Lunas terkunci kembali.`,
      confirmText: 'Ya, Batalkan Angsuran',
      cancelText: 'Kembali',
      variant: 'danger',
    });

    if (!confirmed) return;

    const key = `${inst.installment_number}-${inst.ref || ''}`;
    setCancellingKey(key);
    setError(null);
    setStatusNotice(null);

    try {
      const res = await settlementService.cancelSisaKliringInstallment({
        credit_id: currentDebt.credit_id,
        installment_number: inst.installment_number,
        ...(inst.ref ? { ref: inst.ref } : {}),
      });

      applyCreditUpdate(res.credit, res.membershipStatusUpdated);
      const nextRemaining = Math.max(
        0,
        Math.round(
          Number(
            (res.credit as Record<string, unknown> | undefined)?.remaining_balance ??
              currentDebt.remaining_balance + inst.amount
          )
        )
      );
      setAmountInput(nextRemaining > 0 ? String(nextRemaining) : '');

      const reverted = res.membershipStatusUpdated === 'RESIGNED_DEBT';
      const msg = reverted
        ? `Angsuran ke-${inst.installment_number} dibatalkan. Status ${currentDebt.nama} otomatis kembali menjadi RESIGNED_DEBT dan Surat Keterangan Lunas terkunci.`
        : `Angsuran ke-${inst.installment_number} sebesar ${formatCurrency(
            inst.amount
          )} berhasil dibatalkan. Sisa Sisa Kliring: ${formatCurrency(nextRemaining)}.`;

      setStatusNotice({
        type: reverted ? 'reverted' : 'info',
        text: msg,
      });
      showToast(msg, reverted ? 'warning' : 'success');

      if (onSuccess) {
        await onSuccess({
          action: 'cancel',
          membershipStatusUpdated: res.membershipStatusUpdated,
          message: msg,
        });
      }
    } catch (err: any) {
      setError(err?.message || 'Gagal membatalkan angsuran Sisa Kliring.');
    } finally {
      setCancellingKey(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="residual-debt-modal-title"
        className="bg-white rounded-xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[92vh] border border-gray-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-gray-50">
          <div>
            <h2 id="residual-debt-modal-title" className="text-lg font-bold text-gray-900">
              Penagihan &amp; Riwayat Angsuran Sisa Kliring
            </h2>
            <p className="text-xs text-gray-600 mt-0.5">
              {currentDebt.nrp} — {currentDebt.nama}
              {currentDebt.satker ? ` (${currentDebt.satker})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || Boolean(cancellingKey)}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 disabled:opacity-50"
            aria-label="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Summary Strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-[11px] font-medium text-slate-600">Pokok Sisa Kliring Awal</p>
              <p className="text-sm font-bold text-slate-900 mt-0.5">
                {formatCurrency(currentDebt.total_principal_accumulated)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
              <p className="text-[11px] font-medium text-emerald-700">Sudah Diangsur</p>
              <p className="text-sm font-bold text-emerald-800 mt-0.5">
                {formatCurrency(currentDebt.total_paid)}
              </p>
            </div>
            <div
              className={`p-3 rounded-lg border ${
                isPaidOff
                  ? 'bg-green-50 border-green-200'
                  : currentDebt.is_overdue
                  ? 'bg-red-50 border-red-200'
                  : 'bg-amber-50 border-amber-200'
              }`}
            >
              <p className="text-[11px] font-medium text-gray-700">Sisa Tagihan</p>
              <p
                className={`text-sm font-extrabold mt-0.5 ${
                  isPaidOff
                    ? 'text-green-700'
                    : currentDebt.is_overdue
                    ? 'text-red-700'
                    : 'text-amber-800'
                }`}
              >
                {formatCurrency(currentDebt.remaining_balance)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200">
              <p className="text-[11px] font-medium text-gray-600">Jatuh Tempo &amp; Status</p>
              <p className="text-xs font-bold text-gray-900 mt-0.5">{currentDebt.due_date || '-'}</p>
              <span
                className={`inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                  isPaidOff
                    ? 'bg-green-100 text-green-800'
                    : currentDebt.is_overdue
                    ? 'bg-red-100 text-red-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {isPaidOff ? (
                  <>
                    <Unlock className="w-3 h-3" /> RESIGNED (Lunas)
                  </>
                ) : (
                  <>
                    <Lock className="w-3 h-3" />{' '}
                    {currentDebt.is_overdue ? 'RESIGNED_DEBT • Jatuh Tempo' : 'RESIGNED_DEBT'}
                  </>
                )}
              </span>
            </div>
          </div>

          {currentDebt.waterfall_notes && (
            <div className="p-3 rounded-lg bg-gray-50 border border-gray-200 text-xs text-gray-700">
              <span className="font-semibold text-gray-900">Catatan Kliring: </span>
              {currentDebt.waterfall_notes}
            </div>
          )}

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 p-3.5 rounded-lg flex items-start gap-2.5 text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p>{error}</p>
            </div>
          )}

          {statusNotice && (
            <div
              className={`p-3.5 rounded-lg border flex items-start gap-2.5 text-sm ${
                statusNotice.type === 'reverted'
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-green-50 border-green-200 text-green-800'
              }`}
            >
              <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
              <p>{statusNotice.text}</p>
            </div>
          )}

          {/* Installment Form */}
          {!isPaidOff ? (
            <form
              onSubmit={handlePaySubmit}
              className="p-4 rounded-xl border border-blue-200 bg-blue-50/40 space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-blue-950 flex items-center gap-2">
                  <Banknote className="w-4 h-4 text-blue-600" />
                  Catat Angsuran ke-{nextInstallmentNumber}
                </h3>
                <button
                  type="button"
                  onClick={() => setAmountInput(String(currentDebt.remaining_balance))}
                  className="text-xs font-semibold text-blue-700 hover:text-blue-900 underline"
                >
                  Isi Lunas ({formatCurrency(currentDebt.remaining_balance)})
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    Nominal Angsuran (Rp)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={currentDebt.remaining_balance}
                    step={1}
                    required
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold focus:border-blue-500 focus:ring-blue-500"
                    placeholder="Nominal Rupiah"
                  />
                </div>
                <div>
                  <label className="flex items-center gap-1 text-xs font-semibold text-gray-700 mb-1">
                    <Calendar className="w-3.5 h-3.5 text-gray-500" />
                    Tanggal Bayar
                  </label>
                  <input
                    type="date"
                    required
                    value={transactionDate}
                    onChange={(e) => setTransactionDate(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    Metode Pembayaran
                  </label>
                  <select
                    value={method}
                    onChange={(e) => setMethod(e.target.value as 'tunai' | 'transfer_bank')}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  >
                    <option value="tunai">Tunai Kasir</option>
                    <option value="transfer_bank">Transfer Bank</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
                <div className="flex-1">
                  <label className="block text-xs font-semibold text-gray-700 mb-1">
                    Catatan Pembayaran (Opsional)
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    placeholder="Misal: Transfer BRI / setor tunai ke bendahara..."
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmitting || Boolean(cancellingKey)}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {isSubmitting ? 'Menyimpan...' : `Simpan Angsuran ke-${nextInstallmentNumber}`}
                </button>
              </div>
            </form>
          ) : (
            <div className="p-4 rounded-xl border border-green-200 bg-green-50 text-green-900 text-xs flex items-center gap-3">
              <Unlock className="w-5 h-5 shrink-0 text-green-600" />
              <div>
                <p className="font-bold text-sm">Sisa Kliring Sudah Lunas (Rp 0)</p>
                <p className="mt-0.5">
                  Status keanggotaan adalah <strong>RESIGNED</strong> dan Surat Keterangan Lunas &amp;
                  Bebas Tanggungan sudah terbuka di Tab Riwayat Kliring.
                </p>
              </div>
            </div>
          )}

          {/* Installment History */}
          <div className="border border-gray-200 rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
              <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wide flex items-center gap-1.5">
                <History className="w-4 h-4 text-gray-500" />
                Riwayat Angsuran Sisa Kliring ({currentDebt.installments.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 text-xs">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Angsuran</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Tanggal</th>
                    <th className="px-3 py-2 text-left font-semibold text-gray-600">Metode &amp; Ref</th>
                    <th className="px-3 py-2 text-right font-semibold text-gray-600">Nominal</th>
                    <th className="px-3 py-2 text-right font-semibold text-gray-600">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 bg-white">
                  {currentDebt.installments.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-gray-500">
                        Belum ada angsuran yang tercatat.
                      </td>
                    </tr>
                  ) : (
                    currentDebt.installments.map((inst) => {
                      const rowKey = `${inst.installment_number}-${inst.ref || ''}`;
                      const isCancellingThis = cancellingKey === rowKey;
                      return (
                        <tr key={rowKey}>
                          <td className="px-3 py-2.5 font-semibold text-gray-900">
                            Angsuran ke-{inst.installment_number}
                            {inst.notes && (
                              <span className="block font-normal text-[11px] text-gray-500">
                                {inst.notes}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-gray-700">{inst.date}</td>
                          <td className="px-3 py-2.5 text-gray-700">
                            {formatPaymentMethodLabel(inst.method)}
                            {inst.ref && (
                              <span className="block text-[10px] font-mono text-gray-500">
                                {inst.ref}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-emerald-700">
                            {formatCurrency(inst.amount)}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              disabled={isSubmitting || Boolean(cancellingKey)}
                              onClick={() => handleCancelInstallment(inst)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50 font-medium"
                            >
                              <RotateCcw className="w-3 h-3" />
                              {isCancellingThis ? 'Membatalkan...' : 'Batalkan'}
                            </button>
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

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-gray-100 bg-gray-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting || Boolean(cancellingKey)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-100 disabled:opacity-50"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>
  );
};
