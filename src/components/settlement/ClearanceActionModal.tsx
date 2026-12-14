import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle,
  Info,
  Layers,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { Anggota } from '../../services/koperasiService';
import {
  ClearanceDeficitMode,
  ProcessClearanceSettlementPayload,
  SettlementSummary,
} from '../../services/settlementService';
import { formatCurrency } from '../../utils/formatCurrency';

export function getTodayJakartaYmd(): string {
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
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatFlexibleCreditLabel(creditType?: string | null): string {
  const upper = String(creditType || '').trim().toUpperCase();
  if (upper === 'BON_TOKO') return 'Bon Toko';
  if (upper === 'DANA_TALANGAN') return 'Gagal Debet (Dana Talangan)';
  if (upper === 'BAYAR_SENDIRI') return 'Pinjaman Bayar Sendiri';
  if (upper === 'SISA_KLIRING') return 'Sisa Kliring';
  return upper || 'Piutang Bergulir';
}

export function formatDepositUsageBadge(usageMode?: string | null, canBeWithdrawn?: boolean): string {
  const upper = String(usageMode || '').trim().toUpperCase();
  if (upper === 'KHUSUS_BELANJA_POS') {
    return 'Khusus Belanja POS (Legal Keluar Saat Kliring)';
  }
  if (upper === 'TIDAK_DITARIK') {
    return 'Tidak Ditarik Harian (Hak Keluar)';
  }
  if (upper === 'TUNAI_LEBARAN') {
    return 'Simpanan Lebaran';
  }
  return canBeWithdrawn ? 'Bisa Ditarik Harian' : 'Wajib/Pokok (Saat Keluar)';
}

interface ClearanceActionModalProps {
  isOpen: boolean;
  onClose: () => void;
  summary: SettlementSummary | null;
  member: Anggota | null;
  onConfirmSettlement?: (payload: ProcessClearanceSettlementPayload) => Promise<void>;
  onConfirmInstantPayoff?: (paymentMethod: string, notes: string) => Promise<void>;
  onConfirmDebtorTransition?: (notes: string) => Promise<void>;
}

export const ClearanceActionModal: React.FC<ClearanceActionModalProps> = ({
  isOpen,
  onClose,
  summary,
  member,
  onConfirmSettlement,
  onConfirmInstantPayoff,
  onConfirmDebtorTransition,
}) => {
  const [deficitMode, setDeficitMode] = useState<ClearanceDeficitMode>('PAY_NOW');
  const [paymentMethod, setPaymentMethod] = useState<string>('Transfer Bank');
  const [settlementDate, setSettlementDate] = useState<string>(() => getTodayJakartaYmd());
  const [dueDate, setDueDate] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDeficit = (summary?.net_settlement ?? 0) < 0;
  const isImpas = (summary?.net_settlement ?? 0) === 0;
  const isSurplus = (summary?.net_settlement ?? 0) > 0;

  useEffect(() => {
    if (!isOpen || !summary || !member) return;
    setError(null);
    setNotes('');
    setDueDate(''); // NEVER pre-fill due_date silently for DEFICIT_INSTALLMENT
    setDeficitMode('PAY_NOW');
    setSettlementDate(summary.as_of_date || getTodayJakartaYmd());
    setPaymentMethod(summary.net_settlement < 0 ? 'Tunai Kasir' : 'Transfer Bank');
  }, [isOpen, member?.id, summary?.member_id, summary?.net_settlement, summary?.as_of_date]);

  if (!isOpen || !summary || !member) return null;

  const absSelisih = Math.abs(summary.net_settlement);
  const shuPreview = summary.shu_preview;
  const waterfallAllocations = summary.waterfall_preview?.allocations ?? [];

  const handleProcess = async () => {
    setError(null);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate)) {
      setError('Tanggal kliring wajib diisi dengan format yang valid.');
      return;
    }

    if (isDeficit && deficitMode === 'INSTALLMENT') {
      if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
        setError('Tanggal jatuh tempo (due_date) wajib diisi secara manual untuk opsi Cicilan Sisa Kliring.');
        return;
      }
      if (dueDate < settlementDate) {
        setError('Tanggal jatuh tempo tidak boleh lebih awal dari tanggal kliring.');
        return;
      }
    }

    setIsProcessing(true);
    try {
      const payload: ProcessClearanceSettlementPayload = {
        member_id: member.id,
        settlement_date: settlementDate,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      };

      if (isDeficit) {
        payload.deficit_mode = deficitMode;
        if (deficitMode === 'PAY_NOW') {
          payload.payment_method = paymentMethod;
        } else {
          payload.due_date = dueDate;
          payload.payment_method = 'KOMPENSASI_SIMPANAN_SISA_KLIRING';
        }
      } else if (isSurplus) {
        payload.payment_method = paymentMethod;
      } else {
        payload.payment_method = 'KOMPENSASI_IMPAS';
      }

      if (onConfirmSettlement) {
        await onConfirmSettlement(payload);
      } else if (isDeficit && deficitMode === 'INSTALLMENT' && onConfirmDebtorTransition) {
        await onConfirmDebtorTransition(payload.notes || '');
      } else if (onConfirmInstantPayoff) {
        await onConfirmInstantPayoff(payload.payment_method || 'Tunai Kasir', payload.notes || '');
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Gagal memproses kliring pengunduran diri.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="clearance-modal-title"
        className="bg-white rounded-xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[92vh] border border-gray-200"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-gray-50">
          <div>
            <h2 id="clearance-modal-title" className="text-lg font-bold text-gray-900">
              Konfirmasi Kliring Atomik 3 Mesin
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">
              {member.nrp} — {member.nama} {member.satker ? `(${member.satker})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 disabled:opacity-50"
            aria-label="Tutup"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5">
          {/* 3-Engine Summary Box */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
              <p className="text-[11px] font-medium text-emerald-700">Hak Simpanan (Mesin 2)</p>
              <p className="text-base font-bold text-emerald-800 mt-0.5">
                {formatCurrency(summary.total_savings)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-orange-50 border border-orange-200">
              <p className="text-[11px] font-medium text-orange-700">Pinjaman Berjadwal (Mesin 1)</p>
              <p className="text-base font-bold text-orange-800 mt-0.5">
                {formatCurrency(summary.total_loans)}
              </p>
            </div>
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200">
              <p className="text-[11px] font-medium text-amber-700">Piutang Bergulir (Mesin 3)</p>
              <p className="text-base font-bold text-amber-800 mt-0.5">
                {formatCurrency(summary.total_flexible_credits)}
              </p>
            </div>
            <div
              className={`p-3 rounded-lg border ${
                isDeficit
                  ? 'bg-red-50 border-red-200'
                  : isImpas
                  ? 'bg-slate-50 border-slate-200'
                  : 'bg-blue-50 border-blue-200'
              }`}
            >
              <p
                className={`text-[11px] font-medium ${
                  isDeficit ? 'text-red-700' : isImpas ? 'text-slate-700' : 'text-blue-700'
                }`}
              >
                {isDeficit ? 'Selisih Defisit' : isImpas ? 'Selisih Impas' : 'Selisih Surplus'}
              </p>
              <p
                className={`text-base font-extrabold mt-0.5 ${
                  isDeficit ? 'text-red-800' : isImpas ? 'text-slate-800' : 'text-blue-800'
                }`}
              >
                {formatCurrency(summary.net_settlement)}
              </p>
            </div>
          </div>

          {/* Frozen SHU Preview Box */}
          {shuPreview && (
            <div className="p-3.5 rounded-lg bg-indigo-50/80 border border-indigo-200 text-xs text-indigo-900 flex items-start gap-2.5">
              <Sparkles className="w-4 h-4 shrink-0 mt-0.5 text-indigo-600" />
              <div className="space-y-1 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    Hak SHU Tahun Berjalan Dibekukan (Tahun Buku {shuPreview.shu_eligible_year})
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 font-semibold text-[11px]">
                    {shuPreview.shu_status}
                  </span>
                </div>
                <p className="text-indigo-800">
                  Basis Simpanan: <strong>{formatCurrency(shuPreview.basis_savings.total)}</strong>{' '}
                  (Pokok {formatCurrency(shuPreview.basis_savings.pokok)}, Wajib{' '}
                  {formatCurrency(shuPreview.basis_savings.wajib)}, Belanja{' '}
                  {formatCurrency(shuPreview.basis_savings.belanja)}, Lebaran{' '}
                  {formatCurrency(shuPreview.basis_savings.lebaran)}) | Basis Usaha YTD: Belanja{' '}
                  <strong>{formatCurrency(shuPreview.basis_usaha.ytd_shopping)}</strong>, Jasa Pinjaman{' '}
                  <strong>{formatCurrency(shuPreview.basis_usaha.ytd_loan_margin)}</strong>.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 p-3.5 rounded-lg flex items-start gap-2.5 text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <p>{error}</p>
            </div>
          )}

          {/* Tanggal Kliring */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Tanggal Kliring
              </label>
              <input
                type="date"
                value={settlementDate}
                onChange={(e) => setSettlementDate(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                required
              />
            </div>

            {!isDeficit && isSurplus && (
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Metode Penyerahan Surplus
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="Transfer Bank">Transfer Bank</option>
                  <option value="Tunai Kasir">Tunai Kasir</option>
                </select>
              </div>
            )}
          </div>

          {/* Scenario Details */}
          {isSurplus && (
            <div className="space-y-4">
              <div className="bg-blue-50 border border-blue-200 p-4 rounded-lg flex gap-3 text-blue-900 text-sm">
                <Info className="w-5 h-5 shrink-0 mt-0.5 text-blue-600" />
                <div className="space-y-1">
                  <p className="font-semibold">Mode 1 — Kliring Surplus (Kas Keluar)</p>
                  <p className="text-xs leading-relaxed">
                    Seluruh simpanan (Pokok, Wajib, Belanja, Lebaran) ditutup menjadi Rp 0 (
                    <code>CLOSED</code>), seluruh pinjaman berjadwal &amp; piutang bergulir dilunasi
                    via kompensasi kliring (<code>PAID</code>), status anggota berubah permanen menjadi{' '}
                    <strong>RESIGNED</strong>, dan koperasi menyerahkan surplus bersih{' '}
                    <strong>{formatCurrency(summary.net_settlement)}</strong> kepada anggota.
                  </p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Catatan Penyerahan Dana
                </label>
                <textarea
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Misal: Surplus ditransfer ke rekening terdaftar anggota..."
                />
              </div>
            </div>
          )}

          {isImpas && (
            <div className="space-y-4">
              <div className="bg-slate-50 border border-slate-200 p-4 rounded-lg flex gap-3 text-slate-800 text-sm">
                <Info className="w-5 h-5 shrink-0 mt-0.5 text-slate-600" />
                <div className="space-y-1">
                  <p className="font-semibold">Mode 2 — Kliring Impas (Rp 0 Net Cash)</p>
                  <p className="text-xs leading-relaxed">
                    Total hak simpanan sama persis dengan total kewajiban 3 Mesin. Seluruh rekening
                    simpanan, pinjaman, dan piutang bergulir ditutup atomik ke Rp 0 tanpa mutasi kas
                    masuk/keluar. Status anggota langsung menjadi <strong>RESIGNED</strong> dan Surat
                    Keterangan Lunas otomatis terbuka.
                  </p>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">
                  Catatan Kliring Impas
                </label>
                <textarea
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Catatan tambahan (opsional)..."
                />
              </div>
            </div>
          )}

          {isDeficit && (
            <div className="space-y-4">
              <div className="bg-orange-50 border border-orange-200 p-3.5 rounded-lg text-orange-900 text-xs flex gap-2.5">
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5 text-orange-600" />
                <p className="leading-relaxed">
                  Anggota memiliki <strong>defisit sebesar {formatCurrency(absSelisih)}</strong> (total
                  kewajiban Pinjaman + Piutang Bergulir melebihi total simpanan). Pilih metode
                  penyelesaian defisit:
                </p>
              </div>

              {/* Deficit Mode Tabs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setDeficitMode('PAY_NOW');
                    setError(null);
                  }}
                  className={`p-3 rounded-lg border text-left transition-all ${
                    deficitMode === 'PAY_NOW'
                      ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  }`}
                >
                  <p className="text-sm font-bold text-gray-900">
                    Defisit A (PAY_NOW) — Lunasi Seketika
                  </p>
                  <p className="text-xs text-gray-600 mt-0.5">
                    Setor kekurangan {formatCurrency(absSelisih)} sekarang → langsung{' '}
                    <strong>RESIGNED</strong>.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeficitMode('INSTALLMENT');
                    setError(null);
                  }}
                  className={`p-3 rounded-lg border text-left transition-all ${
                    deficitMode === 'INSTALLMENT'
                      ? 'border-amber-600 bg-amber-50 ring-1 ring-amber-600'
                      : 'border-gray-200 hover:border-gray-300 bg-white'
                  }`}
                >
                  <p className="text-sm font-bold text-gray-900">
                    Defisit B (INSTALLMENT) — Sisa Kliring
                  </p>
                  <p className="text-xs text-gray-600 mt-0.5">
                    Konversi sisa {formatCurrency(absSelisih)} jadi <code>SISA_KLIRING</code> →{' '}
                    <strong>RESIGNED_DEBT</strong>.
                  </p>
                </button>
              </div>

              {deficitMode === 'PAY_NOW' ? (
                <div className="space-y-4 p-4 rounded-lg border border-blue-100 bg-blue-50/40">
                  <p className="text-xs text-gray-700 leading-relaxed">
                    Anggota menyetorkan pelunasan defisit sebesar{' '}
                    <strong>{formatCurrency(absSelisih)}</strong> saat ini. Seluruh 3 Mesin ditutup ke
                    Rp 0, status menjadi <strong>RESIGNED</strong>, dan Surat Keterangan Lunas langsung
                    terbuka.
                  </p>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Metode Pelunasan Defisit
                    </label>
                    <select
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-blue-500 focus:ring-blue-500"
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                    >
                      <option value="Tunai Kasir">Tunai Kasir</option>
                      <option value="Transfer Bank">Transfer Bank</option>
                      <option value="Potong Gaji Terakhir">Potong Gaji Terakhir</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Catatan / Nomor Bukti Setor
                    </label>
                    <textarea
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Misal: Anggota menyetor kekurangan tunai di kasir..."
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4 p-4 rounded-lg border border-amber-200 bg-amber-50/40">
                  <div className="text-xs text-gray-700 space-y-1">
                    <p className="font-semibold text-amber-900">
                      Mekanisme Kliring Defisit Bertahap (RESIGNED_DEBT):
                    </p>
                    <ul className="list-disc pl-5 space-y-0.5">
                      <li>
                        100% simpanan (termasuk Pokok, Wajib, Belanja, Lebaran) dinolkan untuk
                        memotong kewajiban sesuai urutan waterfall deterministik.
                      </li>
                      <li>
                        Seluruh akad pinjaman &amp; piutang bergulir lama ditutup atomik dan sisa
                        kewajiban sebesar <strong>{formatCurrency(absSelisih)}</strong> dipindahkan ke{' '}
                        <strong>1 baris piutang <code>SISA_KLIRING</code></strong>.
                      </li>
                      <li>
                        Status anggota menjadi <strong>RESIGNED_DEBT</strong> (Surat Keterangan Lunas
                        terkunci sampai <code>SISA_KLIRING</code> lunas Rp 0).
                      </li>
                    </ul>
                  </div>

                  {/* Manual Required Due Date */}
                  <div>
                    <label
                      htmlFor="sisa-kliring-due-date"
                      className="flex items-center gap-1.5 text-xs font-bold text-gray-800 mb-1"
                    >
                      <Calendar className="w-3.5 h-3.5 text-amber-700" />
                      Tanggal Jatuh Tempo Sisa Kliring <span className="text-red-600">*</span>
                    </label>
                    <input
                      id="sisa-kliring-due-date"
                      type="date"
                      required
                      min={settlementDate}
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm focus:border-amber-500 focus:ring-amber-500"
                    />
                    <p className="text-[11px] text-amber-800 mt-1">
                      Wajib dipilih manual oleh petugas sesuai kesepakatan pelunasan dengan eks-anggota.
                    </p>
                  </div>

                  {/* Live Waterfall Breakdown Table */}
                  <div className="bg-white rounded-lg border border-amber-200 overflow-hidden">
                    <div className="px-3 py-2 bg-amber-100/70 border-b border-amber-200 flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5" />
                        Rincian Alokasi Waterfall (Urutan Prioritas Deterministik)
                      </span>
                      <span className="text-[11px] font-semibold text-amber-900">
                        Pool Simpanan: {formatCurrency(summary.waterfall_preview?.total_savings_pool ?? summary.total_savings)}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-xs">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-3 py-2 text-left font-semibold text-gray-600">#</th>
                            <th className="px-3 py-2 text-left font-semibold text-gray-600">Pos Kewajiban</th>
                            <th className="px-3 py-2 text-right font-semibold text-gray-600">Sisa Awal</th>
                            <th className="px-3 py-2 text-right font-semibold text-emerald-700">Dipotong Simpanan</th>
                            <th className="px-3 py-2 text-right font-semibold text-red-700">Masuk Sisa Kliring</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {waterfallAllocations.length === 0 ? (
                            <tr>
                              <td colSpan={5} className="px-3 py-3 text-center text-gray-500">
                                Tidak ada pos kewajiban untuk dialokasikan.
                              </td>
                            </tr>
                          ) : (
                            waterfallAllocations.map((item, idx) => (
                              <tr key={item.item_id || idx}>
                                <td className="px-3 py-2 text-gray-500">{item.priority_rank ?? idx + 1}</td>
                                <td className="px-3 py-2 font-medium text-gray-900">
                                  {item.credit_type
                                    ? formatFlexibleCreditLabel(item.credit_type)
                                    : item.label}
                                  <span className="block text-[10px] text-gray-500">
                                    {item.credit_type
                                      ? item.label
                                      : item.loan_type_code || item.category}
                                  </span>
                                </td>
                                <td className="px-3 py-2 text-right text-gray-800">
                                  {formatCurrency(item.original_remaining)}
                                </td>
                                <td className="px-3 py-2 text-right font-medium text-emerald-700">
                                  {formatCurrency(item.allocated_offset)}
                                </td>
                                <td className="px-3 py-2 text-right font-semibold text-red-700">
                                  {formatCurrency(item.residual_uncovered)}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                        {summary.waterfall_preview && (
                          <tfoot className="bg-gray-50 font-bold">
                            <tr>
                              <td colSpan={2} className="px-3 py-2 text-right text-gray-800">
                                Total
                              </td>
                              <td className="px-3 py-2 text-right text-gray-900">
                                {formatCurrency(summary.waterfall_preview.total_obligations)}
                              </td>
                              <td className="px-3 py-2 text-right text-emerald-800">
                                {formatCurrency(summary.waterfall_preview.total_allocated)}
                              </td>
                              <td className="px-3 py-2 text-right text-red-800">
                                {formatCurrency(summary.waterfall_preview.total_residual)}
                              </td>
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-gray-700 mb-1">
                      Catatan Persetujuan Sisa Kliring
                    </label>
                    <textarea
                      className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Misal: Eks-anggota menyepakati pelunasan bertahap hingga jatuh tempo..."
                    />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-100 bg-gray-50 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isProcessing}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            Batal
          </button>
          <button
            type="button"
            onClick={handleProcess}
            disabled={isProcessing}
            className={`px-5 py-2 text-sm font-semibold text-white rounded-lg disabled:opacity-50 flex items-center gap-2 ${
              isDeficit && deficitMode === 'INSTALLMENT'
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            <CheckCircle className="w-4 h-4" />
            {isProcessing
              ? 'Memproses Kliring...'
              : isDeficit && deficitMode === 'INSTALLMENT'
              ? 'Konfirmasi Konversi Sisa Kliring'
              : 'Konfirmasi & Sahkan Kliring'}
          </button>
        </div>
      </div>
    </div>
  );
};
