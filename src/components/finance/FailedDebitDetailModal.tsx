import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  X,
  Loader2,
  AlertCircle,
  CheckCircle2,
  Clock,
  PlusCircle,
  Banknote,
  Receipt,
  Printer,
  Download,
} from 'lucide-react';
import {
  getFailedDebitHistory,
  type FailedDebitRecord,
  type FailedDebitTransaction,
  type FailedDebitTxType,
} from '../../services/failedDebitService';
import {
  getKoperasiProfile,
  type KoperasiProfile,
} from '../../services/settingsService';
import { generateFailedDebitReceiptPdf } from '../../utils/failedDebitReceiptPdf';

export interface FailedDebitDetailModalProps {
  isOpen: boolean;
  failedDebit: FailedDebitRecord | null;
  onClose: () => void;
  onOpenTopUp?: (record: FailedDebitRecord) => void;
  onOpenPayment?: (record: FailedDebitRecord) => void;
  koperasiProfile?: Partial<KoperasiProfile> | null;
}

const formatRp = (amount: number = 0): string =>
  'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');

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
  if (!m) return '';
  if (m === 'tunai') return 'Tunai';
  if (m === 'transfer' || m === 'transfer_bank') return 'Transfer Bank';
  if (m === 'potong_gaji') return 'Potong Gaji';
  return method || '';
}

const TX_TYPE_SORT_PRIORITY: Record<FailedDebitTxType, number> = {
  disbursement: 0,
  topup: 1,
  note_adjustment: 2,
  payment: 3,
};

interface TransactionWithRunningBalance {
  tx: FailedDebitTransaction;
  runningBalance: number;
}

function buildChronologicalLedger(
  txs: FailedDebitTransaction[]
): TransactionWithRunningBalance[] {
  const sorted = [...txs].sort((a, b) => {
    const aDate = String(a.transaction_date || a.tx_date || '');
    const bDate = String(b.transaction_date || b.tx_date || '');
    const dateCmp = aDate.localeCompare(bDate);
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    return prioA - prioB;
  });

  let runningBalance = 0;
  return sorted.map((tx) => {
    const amount = Math.round(Number(tx.amount) || 0);
    if (tx.tx_type === 'payment') {
      runningBalance = Math.max(0, runningBalance - amount);
    } else if (tx.tx_type === 'disbursement' || tx.tx_type === 'topup') {
      runningBalance += amount;
    }
    return { tx, runningBalance };
  });
}

function getTxTypeBadge(txType: FailedDebitTxType): {
  label: string;
  className: string;
} {
  switch (txType) {
    case 'disbursement':
      return {
        label: 'Talangan Awal',
        className: 'bg-rose-50 text-rose-700 border-rose-200',
      };
    case 'topup':
      return {
        label: 'Top-Up Talangan',
        className: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'note_adjustment':
      return {
        label: 'Catatan Tambahan',
        className: 'bg-sky-50 text-sky-700 border-sky-200',
      };
    case 'payment':
      return {
        label: 'Pembayaran',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200',
      };
    default:
      return {
        label: String(txType),
        className: 'bg-slate-50 text-slate-700 border-slate-200',
      };
  }
}

export const FailedDebitDetailModal: React.FC<FailedDebitDetailModalProps> = ({
  isOpen,
  failedDebit,
  onClose,
  onOpenTopUp,
  onOpenPayment,
  koperasiProfile,
}) => {
  const [transactions, setTransactions] = useState<FailedDebitTransaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedProfile, setResolvedProfile] =
    useState<Partial<KoperasiProfile> | null>(koperasiProfile ?? null);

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
      .catch(() => {
        // Fallback default profil koperasi ditangani oleh generator PDF
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, koperasiProfile]);

  useEffect(() => {
    if (!isOpen || !failedDebit?.id) {
      setTransactions([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    getFailedDebitHistory(failedDebit.id)
      .then((rows) => {
        if (!cancelled) {
          setTransactions(rows);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError(err?.message || 'Gagal memuat riwayat mutasi gagal debet.');
          if (failedDebit.transactions && failedDebit.transactions.length > 0) {
            setTransactions(failedDebit.transactions);
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, failedDebit]);

  const ledgerRows = useMemo(
    () => buildChronologicalLedger(transactions),
    [transactions]
  );

  if (!isOpen || !failedDebit) return null;

  const isActive = failedDebit.status === 'active';
  const memberName = failedDebit.anggota?.nama || 'Anggota';
  const memberNrp = failedDebit.anggota?.nrp || '-';
  const memberPangkat = (failedDebit.anggota as { pangkat?: string | null } | null | undefined)?.pangkat ?? null;

  const paymentRows = ledgerRows.filter((row) => row.tx.tx_type === 'payment');
  const latestPaymentRow =
    paymentRows.length > 0 ? paymentRows[paymentRows.length - 1] : null;
  const latestPaymentTx = latestPaymentRow
    ? { ...latestPaymentRow.tx, balance_after: latestPaymentRow.runningBalance }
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="failed-debit-detail-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-300 shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 id="failed-debit-detail-title" className="text-base font-bold text-white truncate">
                  Buku Bantu Riwayat Mutasi Gagal Debet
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
        <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3 shrink-0">
          <div className="bg-white p-3.5 rounded-xl border border-slate-200">
            <div className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
              Total Talangan
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {formatRp(failedDebit.total_principal)}
            </div>
          </div>
          <div className="bg-white p-3.5 rounded-xl border border-emerald-200">
            <div className="text-[11px] font-medium text-emerald-700 uppercase tracking-wide">
              Sudah Dibayar
            </div>
            <div className="text-lg font-bold text-emerald-700 mt-0.5">
              {formatRp(failedDebit.total_paid)}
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
              Sisa Hutang Talangan
            </div>
            <div
              className={`text-lg font-bold mt-0.5 ${
                isActive ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {formatRp(failedDebit.remaining_balance)}
            </div>
          </div>
        </div>

        {/* Body Table */}
        <div className="flex-1 overflow-y-auto p-6">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
              <span className="text-sm">Memuat riwayat mutasi gagal debet...</span>
            </div>
          ) : error && transactions.length === 0 ? (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center gap-2.5 text-sm">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
          ) : transactions.length === 0 ? (
            <div className="text-center py-10 text-slate-500 text-sm">
              Belum ada catatan mutasi transaksi pada rekening gagal debet ini.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                      <th className="px-4 py-3 whitespace-nowrap">Tanggal</th>
                      <th className="px-4 py-3 whitespace-nowrap">Jenis Mutasi</th>
                      <th className="px-4 py-3">Keterangan &amp; No. Kwitansi / Metode</th>
                      <th className="px-4 py-3 text-right whitespace-nowrap">Mutasi (+ / -)</th>
                      <th className="px-4 py-3 text-right whitespace-nowrap">Saldo Berjalan</th>
                      <th className="px-4 py-3 text-center whitespace-nowrap">Bukti / Kwitansi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {ledgerRows.map(({ tx, runningBalance }) => {
                      const badge = getTxTypeBadge(tx.tx_type);
                      const isPayment = tx.tx_type === 'payment';
                      const isNoteOnly = tx.tx_type === 'note_adjustment' || tx.amount === 0;
                      const methodLabel = formatPaymentMethodLabel(tx.payment_method);
                      const txWithRunningBalance: FailedDebitTransaction = {
                        ...tx,
                        balance_after: runningBalance,
                      };

                      return (
                        <tr key={tx.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-3 text-xs font-medium text-slate-700 whitespace-nowrap align-top">
                            {formatDateId(tx.transaction_date || tx.tx_date || tx.created_at)}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap align-top">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 align-top">
                            <div className="text-xs text-slate-800 font-medium leading-relaxed">
                              {tx.description || '-'}
                            </div>
                            {(tx.receipt_number || methodLabel) && (
                              <div className="flex items-center gap-2 mt-1 flex-wrap">
                                {tx.receipt_number && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200">
                                    <Receipt className="w-3 h-3 text-slate-500" />
                                    {tx.receipt_number}
                                  </span>
                                )}
                                {methodLabel && (
                                  <span className="text-[11px] text-slate-500">
                                    Metode: <span className="font-semibold text-slate-700">{methodLabel}</span>
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs font-bold whitespace-nowrap align-top">
                            {isNoteOnly ? (
                              <span className="text-slate-400">Rp 0</span>
                            ) : isPayment ? (
                              <span className="text-emerald-700">- {formatRp(tx.amount)}</span>
                            ) : (
                              <span className="text-rose-700">+ {formatRp(tx.amount)}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono text-xs font-bold text-slate-900 whitespace-nowrap align-top">
                            {formatRp(runningBalance)}
                          </td>
                          <td className="px-4 py-3 text-center whitespace-nowrap align-top">
                            {isPayment ? (
                              <div className="inline-flex items-center justify-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleReceiptAction(txWithRunningBalance, 'print')}
                                  title="Cetak Bukti / Kwitansi Pembayaran"
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold transition-colors cursor-pointer"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>Kwitansi</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReceiptAction(txWithRunningBalance, 'download')}
                                  title="Unduh PDF Kwitansi"
                                  aria-label="Unduh PDF Kwitansi"
                                  className="inline-flex items-center justify-center p-1.5 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-600 border border-slate-200 transition-colors cursor-pointer"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-300">-</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            {isActive && onOpenTopUp && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenTopUp(failedDebit);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors cursor-pointer"
              >
                <PlusCircle className="w-4 h-4" />
                + Tambah Talangan / Catatan
              </button>
            )}
            {isActive && failedDebit.remaining_balance > 0 && onOpenPayment && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPayment(failedDebit);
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
