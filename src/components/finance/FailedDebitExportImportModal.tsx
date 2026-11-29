import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileSpreadsheet,
  Download,
  Upload,
  X,
  Info,
  CheckCircle2,
  AlertCircle,
  Loader2,
  FileCheck2,
  AlertTriangle,
} from 'lucide-react';
import { useFeedback } from '../../context/FeedbackContext';
import type { MemberAutocompleteItem } from '../common/MemberSearchAutocomplete';
import { getStoredLocalProfile } from '../../services/settingsService';
import {
  getAllFailedDebitDataForExport,
  importFailedDebitsBatch,
  type FailedDebitImportBatchResult,
  type FailedDebitImportBatchRow,
} from '../../services/failedDebitService';
import {
  downloadFailedDebitImportTemplate,
  exportFailedDebitsToExcel,
  parseFailedDebitImportFile,
  type FailedDebitMemberLookup,
  type ParsedFailedDebitImportResult,
} from '../../utils/failedDebitExcelHelper';

export interface FailedDebitExportImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
  currentStatusFilter: 'active' | 'paid_off' | 'all';
  members: MemberAutocompleteItem[];
  currentUserId?: string;
}

type ModalTab = 'export' | 'import';
type ExportScopeChoice = 'current' | 'active' | 'all';

const formatRp = (amount: number = 0): string =>
  'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');

function getStatusFilterLabel(filter: 'active' | 'paid_off' | 'all'): string {
  if (filter === 'active') return 'Belum Lunas (Aktif)';
  if (filter === 'paid_off') return 'Sudah Lunas';
  return 'Semua Data (Aktif & Lunas)';
}

function formatDateIdDisplay(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }
  return trimmed;
}

export const FailedDebitExportImportModal: React.FC<FailedDebitExportImportModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  currentStatusFilter,
  members,
  currentUserId,
}) => {
  const { showToast } = useFeedback();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ModalTab>('export');

  // Export states
  const [exportScope, setExportScope] = useState<ExportScopeChoice>('all');
  const [isExporting, setIsExporting] = useState<boolean>(false);

  // Import states
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState<boolean>(false);
  const [recordCashFlow, setRecordCashFlow] = useState<boolean>(false);
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [isParsingFile, setIsParsingFile] = useState<boolean>(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<ParsedFailedDebitImportResult | null>(null);

  // Batch execution states
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [progressState, setProgressState] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [importResult, setImportResult] = useState<FailedDebitImportBatchResult | null>(null);

  const memberMapByNrp = useMemo(() => {
    const map = new Map<string, FailedDebitMemberLookup>();
    for (const m of members) {
      const cleanNrp = String(m.nrp || '').trim().replace(/\s+/g, '');
      if (cleanNrp && !map.has(cleanNrp)) {
        map.set(cleanNrp, {
          id: m.id,
          nrp: cleanNrp,
          nama: m.nama,
        });
      }
    }
    return map;
  }, [members]);

  useEffect(() => {
    if (!isOpen) return;
    setExportScope('all');
    setSelectedFileName('');
    setParseError(null);
    setParsedResult(null);
    setProgressState(null);
    setImportResult(null);
    setRecordCashFlow(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const isBusy = isExporting || isDownloadingTemplate || isParsingFile || isImporting;

  const handleClose = () => {
    if (isBusy) return;
    onClose();
  };

  const resolvedExportFilter: 'active' | 'paid_off' | 'all' =
    exportScope === 'current' ? currentStatusFilter : exportScope;

  const handleExportExcel = async () => {
    setIsExporting(true);
    try {
      const { records, transactions } = await getAllFailedDebitDataForExport(resolvedExportFilter);
      if (records.length === 0) {
        showToast('Tidak ada data Gagal Debet untuk cakupan yang dipilih.', 'warning');
        return;
      }

      const profile = getStoredLocalProfile();
      await exportFailedDebitsToExcel({
        summaryRows: records,
        transactionRows: transactions,
        statusLabel: getStatusFilterLabel(resolvedExportFilter),
        koperasiName: profile?.nama_koperasi,
        autoSave: true,
      });

      showToast(
        `Berhasil mengekspor ${records.length} rekening dan ${transactions.length} riwayat mutasi ke Excel.`,
        'success'
      );
    } catch (err: any) {
      console.error('Export failed debit error:', err);
      showToast(err?.message || 'Gagal mengekspor data Gagal Debet.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadTemplate = async () => {
    setIsDownloadingTemplate(true);
    try {
      await downloadFailedDebitImportTemplate(true);
      showToast('Template Import Gagal Debet (.xlsx) berhasil diunduh.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh template Excel.', 'error');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setSelectedFileName(file.name);
    setParseError(null);
    setParsedResult(null);
    setImportResult(null);
    setIsParsingFile(true);

    try {
      const result = await parseFailedDebitImportFile(file, memberMapByNrp);
      setParsedResult(result);
    } catch (err: any) {
      setParseError(err?.message || 'Gagal membaca file Excel.');
    } finally {
      setIsParsingFile(false);
    }
  };

  const handleResetImportFile = () => {
    if (isImporting) return;
    setSelectedFileName('');
    setParseError(null);
    setParsedResult(null);
    setImportResult(null);
    setProgressState(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleProcessImport = async () => {
    if (!parsedResult || parsedResult.validRows.length === 0) {
      showToast('Tidak ada baris valid untuk diproses.', 'warning');
      return;
    }

    const batchRows: FailedDebitImportBatchRow[] = parsedResult.validRows
      .filter((row) => row.memberId && row.jenis_transaksi)
      .map((row) => ({
        rowNumber: row.rowNumber,
        memberId: row.memberId as string,
        nrp: row.nrp,
        nama: row.namaAnggota,
        tanggal: row.tanggal,
        jenis_transaksi: row.jenis_transaksi as 'TALANGAN' | 'PEMBAYARAN',
        nominal: row.nominal,
        metode_bayar: row.metode_bayar,
        keterangan: row.keterangan,
      }));

    if (batchRows.length === 0) {
      showToast('Tidak ada baris valid untuk diproses.', 'warning');
      return;
    }

    setIsImporting(true);
    setImportResult(null);
    setProgressState({ current: 0, total: batchRows.length, label: 'Memulai proses impor...' });

    try {
      const result = await importFailedDebitsBatch(
        batchRows,
        {
          recordCashFlow,
          userId: currentUserId,
        },
        (current, total, label) => {
          setProgressState({ current, total, label });
        }
      );

      setImportResult(result);

      if (result.successCount > 0) {
        await onSuccess();
        showToast(
          `Import selesai: ${result.successCount} baris berhasil diproses${
            result.failedCount > 0 ? `, ${result.failedCount} baris gagal.` : '.'
          }`,
          result.failedCount > 0 ? 'warning' : 'success'
        );
      } else {
        showToast('Seluruh baris gagal diproses. Periksa detail error di bawah.', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Terjadi kesalahan saat memproses import data.', 'error');
    } finally {
      setIsImporting(false);
    }
  };

  const progressPercent =
    progressState && progressState.total > 0
      ? Math.min(100, Math.round((progressState.current / progressState.total) * 100))
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-failed-debit-excel-title"
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-300 shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 id="modal-failed-debit-excel-title" className="text-base font-bold">
                Export &amp; Import Data Gagal Debet
              </h2>
              <p className="text-xs text-slate-300">
                Pusat unduh laporan Excel 2 sheet dan unggah massal pencatatan talangan maupun pelunasan.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={isBusy}
            aria-label="Tutup modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 pt-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => setActiveTab('export')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl border-b-2 transition-colors cursor-pointer ${
              activeTab === 'export'
                ? 'border-emerald-600 text-emerald-700 bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
            }`}
          >
            <Download className="w-4 h-4" />
            Export Data (.xlsx)
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => setActiveTab('import')}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold rounded-t-xl border-b-2 transition-colors cursor-pointer ${
              activeTab === 'import'
                ? 'border-emerald-600 text-emerald-700 bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-100/70'
            }`}
          >
            <Upload className="w-4 h-4" />
            Import Data (.xlsx)
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {activeTab === 'export' ? (
            <div className="space-y-5">
              {/* Contextual Info Box */}
              <div className="p-4 rounded-xl bg-sky-50 border border-sky-200 text-sky-950 flex items-start gap-3">
                <Info className="w-5 h-5 text-sky-600 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed space-y-1">
                  <p className="font-bold text-sky-900">Fungsi Export Data (.xlsx)</p>
                  <p>
                    Mengunduh seluruh rekapitulasi tanggungan Gagal Debet anggota beserta seluruh riwayat mutasi penambahan talangan dan pembayarannya ke dalam <strong>2 lembar kerja Excel</strong> (<code>Rekap_Gagal_Debet</code> &amp; <code>Riwayat_Mutasi</code>) lengkap dengan format Rupiah dan baris <code>TOTAL</code> — ideal untuk kebutuhan audit maupun lampiran pemotongan gaji.
                  </p>
                </div>
              </div>

              {/* Scope Selection */}
              <div className="space-y-2.5">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                  Pilih Cakupan Data Ekspor
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: 'all',
                        title: 'Semua Data Gagal Debet (Aktif & Lunas)',
                        desc: 'Seluruh rekening aktif maupun yang sudah lunas penuh',
                      },
                      {
                        id: 'current',
                        title: 'Sesuai Filter Halaman Saat Ini',
                        desc: `Mengikuti tab aktif: ${getStatusFilterLabel(currentStatusFilter)}`,
                      },
                      {
                        id: 'active',
                        title: 'Hanya Belum Lunas (Aktif)',
                        desc: 'Hanya rekening dengan sisa hutang talangan berjalan',
                      },
                    ] as const
                  ).map((opt) => {
                    const selected = exportScope === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`p-3.5 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                          selected
                            ? 'bg-emerald-50/70 border-emerald-500 ring-2 ring-emerald-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="radio"
                          name="failed-debit-export-scope"
                          checked={selected}
                          onChange={() => setExportScope(opt.id)}
                          className="mt-0.5 accent-emerald-600"
                        />
                        <div>
                          <p className="text-xs font-bold text-slate-900">{opt.title}</p>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                            {opt.desc}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Action */}
              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isBusy}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  disabled={isExporting}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 shadow-xs cursor-pointer"
                >
                  {isExporting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  Download File Excel (.xlsx)
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Contextual Info Box */}
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-3">
                <Info className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed space-y-1">
                  <p className="font-bold text-amber-900">Fungsi Import Data (.xlsx)</p>
                  <p>
                    Digunakan untuk mengunggah pencatatan dana talangan Gagal Debet baru, menambahkan <em>top-up</em> saldo ke rekening Gagal Debet anggota yang sudah ada (<code>TALANGAN</code>), atau mencatat pelunasan massal dari potongan gaji sekaligus (<code>PEMBAYARAN</code>) — tanpa tenor, tanpa validasi sisa THP, dan tanpa approval.
                  </p>
                </div>
              </div>

              {/* Column Guide & Download Template */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-1 text-xs">
                  <p className="font-bold text-slate-800">Struktur Kolom Template Wajib:</p>
                  <p className="font-mono text-[11px] text-slate-600 break-all">
                    nrp, nama, tanggal, jenis_transaksi (TALANGAN / PEMBAYARAN), nominal, metode_bayar, keterangan
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  disabled={isDownloadingTemplate || isImporting}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-slate-800 text-xs font-semibold hover:bg-slate-100 shrink-0 disabled:opacity-50 cursor-pointer"
                >
                  {isDownloadingTemplate ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4 text-emerald-600" />
                  )}
                  Download Template Excel (.xlsx)
                </button>
              </div>

              {/* Cash Flow Sync Option */}
              <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-white border border-slate-200 cursor-pointer hover:border-slate-300">
                <input
                  type="checkbox"
                  checked={recordCashFlow}
                  onChange={(e) => setRecordCashFlow(e.target.checked)}
                  disabled={isImporting}
                  className="mt-0.5 accent-emerald-600"
                />
                <div className="text-xs">
                  <span className="font-semibold text-slate-800">
                    Catat mutasi kas masuk/keluar otomatis ke Laporan Keuangan (<code>/admin/laporan-keuangan</code>)
                  </span>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Biarkan tidak tercentang jika Anda mengimpor saldo historis/migrasi lama agar tidak mencemari arus kas periode berjalan. Centang jika impor merupakan transaksi baru hari ini.
                  </p>
                </div>
              </label>

              {/* File Input */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                  Unggah File Excel Gagal Debet (.xlsx / .xls)
                </label>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={handleFileChange}
                    disabled={isImporting || isParsingFile}
                    className="block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-slate-900 file:text-white hover:file:bg-slate-800 cursor-pointer"
                  />
                  {selectedFileName && !isImporting && (
                    <button
                      type="button"
                      onClick={handleResetImportFile}
                      className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 shrink-0 cursor-pointer"
                    >
                      Reset File
                    </button>
                  )}
                </div>
              </div>

              {isParsingFile && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-2 text-xs text-slate-600">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                  Membaca dan memvalidasi struktur kolom Excel...
                </div>
              )}

              {parseError && (
                <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2.5 text-xs">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">File Ditolak</p>
                    <p className="mt-0.5">{parseError}</p>
                  </div>
                </div>
              )}

              {/* Preview Table & Validation Summary */}
              {parsedResult && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                        <FileCheck2 className="w-4 h-4" />
                        {parsedResult.validRows.length} baris valid siap diproses
                      </span>
                      {parsedResult.invalidRows.length > 0 && (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-rose-700">
                          <AlertTriangle className="w-4 h-4" />
                          {parsedResult.invalidRows.length} baris dilewati/error
                        </span>
                      )}
                    </div>
                    <span className="text-slate-500">
                      Total terbaca: {parsedResult.totalRows} baris
                    </span>
                  </div>

                  <div className="border border-slate-200 rounded-xl overflow-hidden max-h-60 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase">
                        <tr>
                          <th className="px-3 py-2">Baris</th>
                          <th className="px-3 py-2">NRP</th>
                          <th className="px-3 py-2">Nama</th>
                          <th className="px-3 py-2">Tanggal</th>
                          <th className="px-3 py-2">Jenis</th>
                          <th className="px-3 py-2 text-right">Nominal</th>
                          <th className="px-3 py-2">Status Validasi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {parsedResult.rows.map((row) => (
                          <tr
                            key={row.rowNumber}
                            className={row.status === 'invalid' ? 'bg-rose-50/50' : 'bg-white'}
                          >
                            <td className="px-3 py-2 font-mono text-slate-500">{row.rowNumber}</td>
                            <td className="px-3 py-2 font-mono text-slate-800">{row.nrp || '-'}</td>
                            <td className="px-3 py-2 text-slate-800 font-medium">
                              {row.namaAnggota}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                              {formatDateIdDisplay(row.tanggal)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              {row.jenis_transaksi ? (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    row.jenis_transaksi === 'TALANGAN'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                  }`}
                                >
                                  {row.jenis_transaksi}
                                </span>
                              ) : (
                                <span className="text-rose-700 font-semibold">
                                  {row.rawJenisTransaksi || '-'}
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-semibold text-slate-800 whitespace-nowrap">
                              {formatRp(row.nominal)}
                            </td>
                            <td className="px-3 py-2">
                              {row.status === 'valid' ? (
                                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  Valid
                                </span>
                              ) : (
                                <span className="inline-flex items-start gap-1 text-rose-700 font-medium">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                  <span>{row.errorReason}</span>
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Progress Bar */}
              {isImporting && progressState && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-emerald-900">
                    <span>
                      Memproses baris {progressState.current} dari {progressState.total}...
                    </span>
                    <span>{progressPercent}%</span>
                  </div>
                  <div className="w-full h-2.5 bg-emerald-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-600 transition-all duration-200"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-emerald-800 truncate">{progressState.label}</p>
                </div>
              )}

              {/* Batch Import Result */}
              {importResult && (
                <div
                  className={`p-4 rounded-xl border text-xs space-y-2 ${
                    importResult.failedCount === 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}
                >
                  <p className="font-bold">
                    Hasil Import: {importResult.successCount} berhasil, {importResult.failedCount} gagal.
                  </p>
                  {importResult.errors.length > 0 && (
                    <ul className="list-disc pl-5 space-y-1 text-[11px] text-rose-700">
                      {importResult.errors.map((errItem, idx) => (
                        <li key={`${errItem.rowNumber}-${idx}`}>
                          Baris {errItem.rowNumber} ({errItem.nrp} - {errItem.nama}): {errItem.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {/* Footer Actions */}
              <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={isBusy}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={handleProcessImport}
                  disabled={
                    isImporting ||
                    isParsingFile ||
                    !parsedResult ||
                    parsedResult.validRows.length === 0
                  }
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs cursor-pointer"
                >
                  {isImporting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  Proses Import Data
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default FailedDebitExportImportModal;
