import React, { useState, useEffect, useCallback, useContext } from 'react';
import {
  Receipt,
  Printer,
  X,
  Loader2,
  AlertTriangle,
  User,
  Calendar,
  FileText,
  Eye,
  RefreshCcw,
} from 'lucide-react';
import {
  getSaleReceiptDetail,
  type SaleReceiptDetail,
} from '../../services/retail-report.service';
import {
  getKoperasiProfile,
  DEFAULT_KOPERASI_PROFILE,
  type KoperasiProfile,
} from '../../services/settingsService';
import { getPosSettings } from '../../services/posSettingsService';
import { useOptionalAuth } from '../../contexts/AuthContext';
import FeedbackContext from '../../context/FeedbackContext';
import {
  getPrinterStorageKey,
  loadPrinterConfig,
  type PosPrinterConfig,
} from '../../services/posPrinterService';
import {
  printPosReceipt,
  type PosPrintableReceipt,
} from '../../utils/posReceiptPrinter';
import { DataOriginScope, DataOriginValue } from '../common/DataOriginScope';
import { getDataOrigin } from '../../utils/dataOrigin';

interface SaleReceiptModalProps {
  isOpen: boolean;
  saleId: string | null;
  onClose: () => void;
  profile?: KoperasiProfile | null;
  initialDetail?: SaleReceiptDetail | null;
}

const formatRp = (n: number) => 'Rp ' + Math.round(n || 0).toLocaleString('id-ID');

const formatDateOnly = (dateStr?: string | null) => {
  if (!dateStr) return '-';
  const ymd = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    const [, y, m, d] = ymd;
    return new Date(Number(y), Number(m) - 1, Number(d)).toLocaleDateString('id-ID', {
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
};

const formatDateTimeFull = (dateStr?: string | null) => {
  if (!dateStr) return '-';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

function ThermalReceiptPaper({
  detail,
  koperasiProfile,
  paperSize,
}: {
  detail: SaleReceiptDetail;
  koperasiProfile: KoperasiProfile;
  paperSize: '58mm' | '80mm';
}) {
  const is58 = paperSize === '58mm';
  const effectiveDiscountPct =
    detail.subtotal > 0 && detail.discount > 0
      ? Math.round((detail.discount / detail.subtotal) * 100)
      : 5;

  const waktuSource = detail.completed_at || detail.created_at;
  const txDateLabel = detail.transaction_date
    ? formatDateOnly(detail.transaction_date)
    : formatDateOnly(waktuSource);
  const waktuLabel = formatDateTimeFull(waktuSource);

  const memberLabel = detail.member
    ? `${detail.member.nrp ? `${detail.member.nrp} - ` : ''}${detail.member.nama}`
    : 'Non-Anggota';

  const hasPaymentDetails =
    detail.paid_cash > 0 || detail.paid_deposit > 0 || detail.paid_credit > 0;

  return (
    <div
      className={`bg-white rounded-lg border border-slate-200 shadow-xs font-mono text-slate-900 print:shadow-none print:border-none w-full mx-auto transition-all ${
        is58 ? 'max-w-[260px] p-3 text-[10px]' : 'max-w-[340px] p-5 text-[12px]'
      }`}
    >
      {/* Header Koperasi */}
      <div data-origin-static="true" className="text-center pb-3 border-b border-dashed border-slate-400 space-y-1">
        <div
          className={`font-bold leading-tight break-words ${
            is58 ? 'text-[12px]' : 'text-[14px]'
          }`}
        >
          {koperasiProfile.nama_koperasi}
        </div>
        <div
          className={`${
            is58 ? 'text-[9.5px]' : 'text-[11px]'
          } leading-normal break-words whitespace-pre-line`}
        >
          {koperasiProfile.alamat}
        </div>
        {(koperasiProfile.telepon || koperasiProfile.terminal_name) && (
          <div
            className={`${
              is58 ? 'text-[9px]' : 'text-[10px]'
            } pt-0.5 flex flex-wrap items-center justify-center gap-x-2`}
          >
            {koperasiProfile.telepon && <span>Telp: {koperasiProfile.telepon}</span>}
            {koperasiProfile.telepon && koperasiProfile.terminal_name && <span>|</span>}
            {koperasiProfile.terminal_name && <span>{koperasiProfile.terminal_name}</span>}
          </div>
        )}
      </div>

      {/* Metadata Transaksi */}
      <div
        className={`py-2 border-b border-dashed border-slate-400 ${
          is58 ? 'text-[9.5px]' : 'text-[11px]'
        } space-y-1`}
      >
        <div className="flex justify-between gap-2">
          <span data-origin-static="true">No. Nota:</span>
          <DataOriginValue className="font-mono font-bold">{detail.sale_number}</DataOriginValue>
        </div>
        <div className="flex justify-between gap-2">
          <span data-origin-static="true">Tgl Transaksi:</span>
          <DataOriginValue>{txDateLabel}</DataOriginValue>
        </div>
        <div className="flex justify-between gap-2">
          <span data-origin-static="true">Waktu Input:</span>
          <DataOriginValue className="text-right">{waktuLabel}</DataOriginValue>
        </div>
        <div className="flex justify-between gap-2">
          <span data-origin-static="true">Kasir:</span>
          <DataOriginValue className="text-right">{detail.cashier_name}</DataOriginValue>
        </div>
        <div className="flex justify-between gap-2">
          <span data-origin-static="true">Pembeli:</span>
          <DataOriginValue className="font-medium text-right">{memberLabel}</DataOriginValue>
        </div>
        {detail.member?.satker && (
          <div className="flex justify-between gap-2">
            <span data-origin-static="true">Satker:</span>
            <DataOriginValue className="font-medium text-right">{detail.member.satker}</DataOriginValue>
          </div>
        )}
      </div>

      {/* Daftar Item */}
      <div className="py-2.5 border-b border-dashed border-slate-400 space-y-2">
        {detail.items.length === 0 ? (
          <div data-origin-static="true" className="text-center py-2 italic">
            Tidak ada rincian item.
          </div>
        ) : (
          detail.items.map((item) => (
            <DataOriginScope
              key={item.id}
              source={detail}
              fallback="INDEXEDDB_CACHE"
              className="space-y-0.5"
            >
              <DataOriginValue
                as="div"
                className={`font-bold leading-tight break-words ${
                  is58 ? 'text-[10px]' : 'text-[12px]'
                }`}
              >
                {item.product_name}
              </DataOriginValue>
              <div
                className={`flex justify-between items-center ${
                  is58 ? 'text-[9.5px]' : 'text-[11px]'
                }`}
              >
                <DataOriginValue>
                  {item.qty} {item.unit || ''} x {formatRp(item.unit_price)}
                </DataOriginValue>
                <DataOriginValue className="font-bold">{formatRp(item.subtotal)}</DataOriginValue>
              </div>
            </DataOriginScope>
          ))
        )}
      </div>

      {/* Totals */}
      <div className={`py-2.5 space-y-1 ${is58 ? 'text-[10px]' : 'text-[11px]'}`}>
        <div className="flex justify-between">
          <span data-origin-static="true">Subtotal Kotor:</span>
          <DataOriginValue>{formatRp(detail.subtotal)}</DataOriginValue>
        </div>
        {detail.discount > 0 && (
          <div className="flex justify-between">
            <span data-origin-static="true">Diskon Anggota ({effectiveDiscountPct}%):</span>
            <DataOriginValue>- {formatRp(detail.discount)}</DataOriginValue>
          </div>
        )}
        <div
          className={`flex justify-between font-extrabold ${
            is58 ? 'text-[11.5px]' : 'text-[13px]'
          } pt-1 border-t border-slate-300`}
        >
          <span data-origin-static="true">TOTAL AKHIR:</span>
          <DataOriginValue>{formatRp(detail.total_amount)}</DataOriginValue>
        </div>
      </div>

      {/* Payment Details */}
      {hasPaymentDetails && (
        <div
          className={`py-2.5 space-y-1 ${
            is58 ? 'text-[9.5px]' : 'text-[11px]'
          } border-t border-dashed border-slate-400`}
        >
          <div data-origin-static="true" className="font-bold mb-1">Metode Pembayaran</div>
          {detail.paid_cash > 0 && (
            <div className="flex justify-between">
              <span data-origin-static="true">Tunai:</span>
              <DataOriginValue>{formatRp(detail.cash_received > detail.paid_cash ? detail.cash_received : detail.paid_cash)}</DataOriginValue>
            </div>
          )}
          {detail.paid_deposit > 0 && (
            <div className="flex justify-between">
              <span data-origin-static="true">Simpanan Belanja:</span>
              <DataOriginValue>{formatRp(detail.paid_deposit)}</DataOriginValue>
            </div>
          )}
          {detail.paid_credit > 0 && (
            <div className="flex justify-between">
              <span data-origin-static="true">Bon Toko (Gaji):</span>
              <DataOriginValue>{formatRp(detail.paid_credit)}</DataOriginValue>
            </div>
          )}
          {(detail.change_amount > 0 || detail.paid_cash > 0) && (
            <div className="flex justify-between font-bold pt-1 border-t border-slate-300 mt-1">
              <span data-origin-static="true">Kembalian:</span>
              <DataOriginValue>{formatRp(detail.change_amount)}</DataOriginValue>
            </div>
          )}
        </div>
      )}

      {/* Footer Notes */}
      {koperasiProfile.footer_notes && (
        <div
          data-origin-static="true"
          className={`text-center pt-2.5 border-t border-dashed border-slate-400 ${
            is58 ? 'text-[9px]' : 'text-[10px]'
          } italic break-words whitespace-pre-line`}
        >
          {koperasiProfile.footer_notes}
        </div>
      )}

      {/* Reprint Marker */}
      <div
        data-origin-static="true"
        className={`text-center pt-2.5 mt-2 border-t border-dashed border-slate-400 ${
          is58 ? 'text-[8.5px]' : 'text-[9.5px]'
        } space-y-0.5`}
      >
        <div className="font-bold tracking-wide">
          *** SALINAN / CETAK ULANG STRUK ***
        </div>
        <div>Dicetak ulang: {new Date().toLocaleString('id-ID')}</div>
      </div>
    </div>
  );
}

export default function SaleReceiptModal({
  isOpen,
  saleId,
  onClose,
  profile,
  initialDetail,
}: SaleReceiptModalProps) {
  const auth = useOptionalAuth();
  const feedback = useContext(FeedbackContext);
  const [detail, setDetail] = useState<SaleReceiptDetail | null>(initialDetail ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'detail' | 'preview'>('detail');
  const [localPrinterConfig, setLocalPrinterConfig] = useState<PosPrinterConfig>(() =>
    loadPrinterConfig(auth?.user?.id)
  );
  const [paperSize, setPaperSize] = useState<'58mm' | '80mm'>(
    () => loadPrinterConfig(auth?.user?.id).paperWidth
  );
  const [isPrinting, setIsPrinting] = useState(false);
  const [koperasiProfile, setKoperasiProfile] = useState<KoperasiProfile>(
    profile || DEFAULT_KOPERASI_PROFILE
  );

  const loadDetail = useCallback(async () => {
    if (!saleId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getSaleReceiptDetail(saleId);
      setDetail(data);
    } catch (err: any) {
      setError(err?.message || 'Gagal memuat rincian transaksi nota.');
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [saleId]);

  useEffect(() => {
    if (!isOpen) return;
    setViewMode('detail');
    if (initialDetail !== undefined) {
      setDetail(initialDetail);
      return;
    }
    if (saleId) {
      loadDetail();
    } else {
      setDetail(null);
    }
  }, [isOpen, saleId, initialDetail, loadDetail]);

  useEffect(() => {
    if (!isOpen) return;
    const loaded = loadPrinterConfig(auth?.user?.id);
    setLocalPrinterConfig(loaded);

    let hasSavedLocalConfig = false;
    try {
      if (typeof localStorage !== 'undefined') {
        hasSavedLocalConfig = Boolean(localStorage.getItem(getPrinterStorageKey(auth?.user?.id)));
      }
    } catch {
      // ignore storage errors
    }

    setPaperSize(loaded.paperWidth);
    if (hasSavedLocalConfig) {
      return;
    }

    getPosSettings()
      .then((settings) => {
        if (settings?.receipt_paper_size) {
          setPaperSize(settings.receipt_paper_size);
        }
      })
      .catch(() => {});
  }, [isOpen, auth?.user?.id]);

  useEffect(() => {
    if (profile) {
      setKoperasiProfile(profile);
    } else if (isOpen) {
      getKoperasiProfile()
        .then((p) => {
          if (p) setKoperasiProfile(p);
        })
        .catch(() => {});
    }
  }, [isOpen, profile]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const waktuSource = detail?.completed_at || detail?.created_at || null;
  const txDateYmd =
    String(detail?.transaction_date || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || '';
  const createdLocalYmd = waktuSource
    ? (() => {
        const d = new Date(waktuSource);
        if (Number.isNaN(d.getTime())) return '';
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
          d.getDate()
        ).padStart(2, '0')}`;
      })()
    : '';
  const isBackdated = Boolean(txDateYmd && createdLocalYmd && txDateYmd !== createdLocalYmd);

  const handlePrintThermal = async () => {
    if (!detail || isPrinting) return;
    setIsPrinting(true);
    try {
      const activeConfig: PosPrinterConfig = {
        ...localPrinterConfig,
        paperWidth: paperSize,
      };
      const effectiveDiscountPct =
        detail.subtotal > 0 && detail.discount > 0
          ? Math.round((detail.discount / detail.subtotal) * 100)
          : 0;

      const printableReceipt: PosPrintableReceipt = {
        saleNumber: detail.sale_number,
        transactionDate:
          detail.transaction_date || detail.completed_at || detail.created_at || undefined,
        createdAt: isBackdated
          ? undefined
          : detail.completed_at || detail.created_at || undefined,
        cashierName: detail.cashier_name || 'Kasir Utama',
        memberName: detail.member?.nama || null,
        memberNrp: detail.member?.nrp || null,
        memberSatker: detail.member?.satker || null,
        items: detail.items.map((item) => ({
          id: item.id,
          name: item.product_name,
          qty: item.qty,
          unit: item.unit || undefined,
          price: item.unit_price,
          subtotal: item.subtotal,
        })),
        subtotal: detail.subtotal,
        discount: detail.discount,
        discountPercentage: effectiveDiscountPct,
        total: detail.total_amount,
        paidCash: detail.paid_cash,
        paidDeposit: detail.paid_deposit,
        paidCredit: detail.paid_credit,
        changeAmount: detail.change_amount,
        profile: koperasiProfile,
      };

      const res = await printPosReceipt(printableReceipt, activeConfig, {
        fallbackToBrowser: activeConfig.mode === 'bluetooth',
      });

      if (!res.ok) {
        feedback?.showToast(
          res.message || 'Gagal mencetak via printer lokal, beralih ke dialog cetak browser.',
          'warning'
        );
        window.print();
      } else if (res.fallbackUsed) {
        feedback?.showToast(res.message, 'warning');
      } else if (activeConfig.mode !== 'browser') {
        feedback?.showToast(res.message, 'success');
      }
    } catch {
      window.print();
    } finally {
      setIsPrinting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh] print:shadow-none print:border-none print:max-h-none print:bg-transparent">
        {/* Modal Header */}
        <div className="px-5 py-4 bg-[#0F2942] text-white flex items-center justify-between gap-3 shrink-0 print:hidden">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
              <Receipt className="w-5 h-5 text-[#5EEAD4]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-semibold text-base truncate">
                  Rincian Nota &amp; Cetak Ulang Struk
                </h3>
                {detail && (
                  <span className="px-2 py-0.5 rounded-md bg-[#0D9488]/30 border border-[#5EEAD4]/40 font-mono text-xs font-bold text-[#99F6E4]">
                    {detail.sale_number}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300 truncate">
                {detail
                  ? `${formatDateOnly(detail.transaction_date || waktuSource)} • Kasir: ${detail.cashier_name}`
                  : 'Memuat rincian transaksi POS...'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition cursor-pointer"
            title="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* View & Paper Controls */}
        {detail && !loading && !error && (
          <div className="px-5 py-2.5 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0 print:hidden">
            <div className="inline-flex rounded-lg bg-slate-200/70 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('detail')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  viewMode === 'detail'
                    ? 'bg-white text-[#0F2942] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Detail Nota</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('preview')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                  viewMode === 'preview'
                    ? 'bg-white text-[#0F2942] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Pratinjau Struk Thermal</span>
              </button>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {(() => {
                const detailOrigin = getDataOrigin(detail, 'D1_LIVE');
                const isCachedOrigin = detailOrigin === 'INDEXEDDB_CACHE';
                return (
                  <span
                    data-origin-ignore="true"
                    data-testid="receipt-cache-badge"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                      isCachedOrigin
                        ? 'bg-slate-100 text-slate-800 border-slate-300'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isCachedOrigin ? 'bg-slate-800' : 'bg-emerald-600'
                      }`}
                    />
                    <span>{isCachedOrigin ? 'Cache Lokal' : 'D1 Live'}</span>
                  </span>
                );
              })()}
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-slate-500 font-medium">Kertas:</span>
                {(['58mm', '80mm'] as const).map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setPaperSize(size)}
                    className={`px-2.5 py-1 rounded-md border font-mono font-semibold transition cursor-pointer ${
                      paperSize === size
                        ? 'bg-[#0D9488] text-white border-[#0D9488]'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {size}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Modal Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-5 bg-white print:hidden">
          {loading && (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-500">
              <Loader2 className="w-8 h-8 text-[#0D9488] animate-spin" />
              <span className="text-sm font-medium">Memuat rincian item transaksi...</span>
            </div>
          )}

          {!loading && error && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-red-600" />
                <div>
                  <div className="font-semibold">Gagal Memuat Detail Nota</div>
                  <div className="text-xs text-red-600 mt-0.5">{error}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={loadDetail}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-red-200 hover:bg-red-100 text-red-700 text-xs font-semibold shrink-0 cursor-pointer"
              >
                <RefreshCcw className="w-3.5 h-3.5" />
                <span>Coba Lagi</span>
              </button>
            </div>
          )}

          {!loading && !error && detail && viewMode === 'detail' && (
            <DataOriginScope source={detail} fallback="INDEXEDDB_CACHE" className="space-y-5">
              {/* Metadata Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3.5 space-y-1.5">
                  <div data-origin-static="true" className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider">
                    <Calendar className="w-3.5 h-3.5 text-[#0D9488]" />
                    <span>Informasi Transaksi</span>
                  </div>
                  <div className="text-sm font-semibold flex items-center gap-2">
                    <DataOriginValue className="font-mono">{detail.sale_number}</DataOriginValue>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {detail.sale_status === 'completed' ? 'Selesai' : detail.sale_status}
                    </span>
                  </div>
                  <div className="text-xs space-y-0.5">
                    <div>
                      <span data-origin-static="true">Tgl Pembukuan:</span>{' '}
                      <DataOriginValue className="font-medium">
                        {formatDateOnly(detail.transaction_date || waktuSource)}
                      </DataOriginValue>
                    </div>
                    <div>
                      <span data-origin-static="true">Waktu Input:</span>{' '}
                      <DataOriginValue className="font-medium">
                        {formatDateTimeFull(waktuSource)}
                      </DataOriginValue>
                      {isBackdated && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          Backdated
                        </span>
                      )}
                    </div>
                    <div>
                      <span data-origin-static="true">Kasir:</span>{' '}
                      <DataOriginValue className="font-medium">{detail.cashier_name}</DataOriginValue>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-3.5 space-y-1.5">
                  <div data-origin-static="true" className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider">
                    <User className="w-3.5 h-3.5 text-[#0D9488]" />
                    <span>Identitas Pembeli</span>
                  </div>
                  {detail.member ? (
                    <div className="space-y-1.5">
                      <DataOriginValue as="div" className="text-sm font-semibold">
                        {detail.member.nrp ? `${detail.member.nrp} - ` : ''}
                        {detail.member.nama}
                      </DataOriginValue>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {detail.member.satker && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                            Satker: {detail.member.satker}
                          </span>
                        )}
                        {detail.member.nomor_referensi && (
                          <DataOriginValue className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-mono bg-slate-100 border border-slate-200">
                            Ref: {detail.member.nomor_referensi}
                          </DataOriginValue>
                        )}
                      </div>
                    </div>
                  ) : (
                    <DataOriginValue as="div" className="text-sm font-semibold">Non-Anggota (Umum)</DataOriginValue>
                  )}
                </div>
              </div>

              {/* Items Table */}
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-4 py-2.5 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between">
                  <span data-origin-static="true" className="text-xs font-semibold uppercase tracking-wider">
                    Daftar Barang Dibeli
                  </span>
                  <DataOriginValue className="text-xs font-medium">
                    {detail.items.length} item
                  </DataOriginValue>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs uppercase font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 w-10 text-center">No</th>
                        <th className="px-3 py-2.5">Produk</th>
                        <th className="px-3 py-2.5 text-center">Qty</th>
                        <th className="px-3 py-2.5 text-right">Harga Satuan</th>
                        <th className="px-3 py-2.5 text-right">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detail.items.length === 0 ? (
                        <tr>
                          <td data-origin-static="true" colSpan={5} className="px-4 py-8 text-center text-xs">
                            Tidak ada item barang tercatat pada transaksi ini.
                          </td>
                        </tr>
                      ) : (
                        detail.items.map((item, idx) => (
                          <DataOriginScope
                            as="tr"
                            key={item.id}
                            source={detail}
                            fallback="INDEXEDDB_CACHE"
                            className="hover:bg-slate-50/70"
                          >
                            <td className="px-3 py-2.5 text-center text-xs font-medium">
                              {idx + 1}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-medium">{item.product_name}</div>
                              {item.barcode && (
                                <div className="text-[11px] font-mono">
                                  SKU: {item.barcode}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-center whitespace-nowrap font-medium">
                              {item.qty} {item.unit || ''}
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              {formatRp(item.unit_price)}
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold">
                              {formatRp(item.subtotal)}
                            </td>
                          </DataOriginScope>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Payment Breakdown */}
              <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-4 space-y-2 text-sm">
                {detail.discount > 0 && (
                  <>
                    <div className="flex justify-between text-xs">
                      <span data-origin-static="true">Subtotal</span>
                      <DataOriginValue>{formatRp(detail.subtotal)}</DataOriginValue>
                    </div>
                    <div className="flex justify-between text-xs">
                      <span data-origin-static="true">Diskon Anggota</span>
                      <DataOriginValue>- {formatRp(detail.discount)}</DataOriginValue>
                    </div>
                  </>
                )}
                <div className="flex justify-between items-center font-bold text-base pb-2 border-b border-slate-200">
                  <span data-origin-static="true">Total Belanja</span>
                  <DataOriginValue>{formatRp(detail.total_amount)}</DataOriginValue>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-xs">
                  <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 flex justify-between sm:block">
                    <div data-origin-static="true">Tunai</div>
                    <DataOriginValue as="div" className="font-semibold sm:mt-0.5">
                      {detail.paid_cash > 0 ? formatRp(detail.paid_cash) : '-'}
                    </DataOriginValue>
                  </div>
                  <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 flex justify-between sm:block">
                    <div data-origin-static="true">Potong Simpanan</div>
                    <DataOriginValue as="div" className="font-semibold sm:mt-0.5">
                      {detail.paid_deposit > 0 ? formatRp(detail.paid_deposit) : '-'}
                    </DataOriginValue>
                  </div>
                  <div className="bg-white rounded-lg border border-slate-200 px-3 py-2 flex justify-between sm:block">
                    <div data-origin-static="true">Bon Toko</div>
                    <DataOriginValue as="div" className="font-semibold sm:mt-0.5">
                      {detail.paid_credit > 0 ? formatRp(detail.paid_credit) : '-'}
                    </DataOriginValue>
                  </div>
                </div>
                {(detail.change_amount > 0 || detail.paid_cash > 0) && (
                  <div className="flex justify-between text-xs pt-1">
                    <span data-origin-static="true">Kembalian</span>
                    <DataOriginValue className="font-semibold">
                      {formatRp(detail.change_amount)}
                    </DataOriginValue>
                  </div>
                )}
              </div>
            </DataOriginScope>
          )}

          {!loading && !error && detail && viewMode === 'preview' && (
            <DataOriginScope
              source={detail}
              fallback="INDEXEDDB_CACHE"
              className="py-2 bg-slate-100 rounded-xl border border-slate-200 p-4 flex justify-center"
            >
              <ThermalReceiptPaper
                detail={detail}
                koperasiProfile={koperasiProfile}
                paperSize={paperSize}
              />
            </DataOriginScope>
          )}
        </div>

        {/* Dedicated Print Target (hidden on screen, shown on @media print) */}
        {detail && (
          <div id="printable-sale-receipt-modal" className="hidden print:block">
            <DataOriginScope source={detail} fallback="INDEXEDDB_CACHE">
              <ThermalReceiptPaper
                detail={detail}
                koperasiProfile={koperasiProfile}
                paperSize={paperSize}
              />
            </DataOriginScope>
          </div>
        )}

        {/* Modal Footer */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5 shrink-0 print:hidden">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-medium transition cursor-pointer"
          >
            Tutup
          </button>
          <button
            type="button"
            onClick={handlePrintThermal}
            disabled={loading || Boolean(error) || !detail || isPrinting}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0D9488] hover:bg-[#0B7A70] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition shadow-sm cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>
              {isPrinting ? 'Mencetak...' : `Cetak Ulang Struk Thermal (${paperSize})`}
            </span>
          </button>
        </div>
      </div>

      {/* Print stylesheet matching ReceiptModal */}
      <style
        dangerouslySetInnerHTML={{
          __html: `
            @media print {
              @page {
                size: ${paperSize} auto;
                margin: 0;
              }
              html, body {
                margin: 0 !important;
                padding: 0 !important;
                background: #fff !important;
              }
              body * {
                visibility: hidden !important;
              }
              #printable-sale-receipt-modal,
              #printable-sale-receipt-modal * {
                visibility: visible !important;
              }
              #printable-sale-receipt-modal {
                display: block !important;
                position: absolute !important;
                left: 0 !important;
                top: 0 !important;
                width: ${paperSize} !important;
                max-width: ${paperSize} !important;
                margin: 0 auto !important;
                padding: ${paperSize === '58mm' ? '2mm 3mm' : '3mm 4mm'} !important;
                background: #fff !important;
                color: #000 !important;
              }
              #printable-sale-receipt-modal,
              #printable-sale-receipt-modal [data-origin],
              #printable-sale-receipt-modal [data-origin] *,
              #printable-sale-receipt-modal [data-origin-value="true"] {
                --data-origin-color: #000000 !important;
                color: #000000 !important;
              }
            }
          `,
        }}
      />
    </div>
  );
}
