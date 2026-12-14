import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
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
  Calendar,
  ShieldCheck,
} from 'lucide-react';
import { ApiError } from '../../lib/apiClient';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import type { MemberAutocompleteItem } from '../common/MemberSearchAutocomplete';
import { getStoredLocalProfile } from '../../services/settingsService';
import {
  getAllFailedDebitDataForExport,
  importFailedDebitsBatch,
  parseFlexibleCreditOverdueError,
  type FailedDebitImportBatchResult,
  type FailedDebitImportBatchRow,
  type FailedDebitImportMode,
} from '../../services/failedDebitService';
import { getEffectivePeriodDateIso } from '../../utils/depositCashFlowFormat';
import { MONTH_NAMES_ID } from '../../services/monthlyClosingService';
import {
  FAILED_DEBIT_EXCEL_HEADERS,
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
  currentStatusFilter?: 'active' | 'paid_off' | 'all';
  members: MemberAutocompleteItem[];
  currentUserId?: string;
}

type ModalTab = 'export' | 'import';

const formatRp = (amount: number = 0): string =>
  'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');

function isStrictYmd(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function normalizeExcelDueDateCell(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const m = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    const candidate = `${y}-${m}-${d}`;
    return isStrictYmd(candidate) ? candidate : null;
  }
  const str = String(raw).trim();
  if (!str) return null;
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const candidate = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    return isStrictYmd(candidate) ? candidate : null;
  }
  const dmyMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmyMatch) {
    const candidate = `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    return isStrictYmd(candidate) ? candidate : null;
  }
  return null;
}

async function extractOptionalDueDatesFromExcel(
  file: File
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  try {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) return result;
    const ws = wb.Sheets[firstSheetName];
    const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: '',
      raw: true,
    });
    if (!Array.isArray(rawMatrix) || rawMatrix.length === 0) return result;

    let headerRowIdx = 0;
    const maxScan = Math.min(rawMatrix.length, 20);
    for (let i = 0; i < maxScan; i++) {
      const row = rawMatrix[i];
      if (!Array.isArray(row)) continue;
      const normalized = row.map((cell) =>
        String(cell ?? '')
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, '_')
          .replace(/[^a-z0-9_]/g, '')
      );
      if (normalized.includes('nrp')) {
        headerRowIdx = i;
        break;
      }
    }

    const headerRow = Array.isArray(rawMatrix[headerRowIdx])
      ? rawMatrix[headerRowIdx]
      : [];
    const normalizedHeaders = headerRow.map((cell) =>
      String(cell ?? '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
        .replace(/[^a-z0-9_]/g, '')
    );

    const DUE_ALIASES = new Set([
      'due_date',
      'duedate',
      'batas_waktu',
      'batas_waktu_pelunasan',
      'jatuh_tempo',
      'tgl_jatuh_tempo',
    ]);
    const dueColIdx = normalizedHeaders.findIndex((h) => DUE_ALIASES.has(h));
    if (dueColIdx === -1) return result;

    for (let i = headerRowIdx + 1; i < rawMatrix.length; i++) {
      const row = rawMatrix[i];
      if (!Array.isArray(row)) continue;
      const parsedDue = normalizeExcelDueDateCell(row[dueColIdx]);
      if (parsedDue) {
        result.set(i + 1, parsedDue);
      }
    }
  } catch {
    // Non-blocking: jika kolom due_date opsional tidak ada atau gagal dipindai, gunakan input manual Batch
  }
  return result;
}

export const FailedDebitExportImportModal: React.FC<FailedDebitExportImportModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  members,
  currentUserId,
}) => {
  const { showToast } = useFeedback();
  const auth = useOptionalAuth();
  const isCallerAdmin = auth?.user?.role === 'admin';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ModalTab>('export');

  // Export states
  const [isExporting, setIsExporting] = useState<boolean>(false);

  // Import states
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState<boolean>(false);
  const [importMode, setImportMode] = useState<FailedDebitImportMode>('overwrite');
  const [importPeriodMonth, setImportPeriodMonth] = useState<number>(
    () => new Date().getMonth() + 1
  );
  const [importPeriodYear, setImportPeriodYear] = useState<number>(
    () => new Date().getFullYear()
  );
  const [batchDueDate, setBatchDueDate] = useState<string>(''); // Wajib manual, tanpa default diam-diam
  const [rowDueDatesByRowNumber, setRowDueDatesByRowNumber] = useState<
    Map<number, string>
  >(() => new Map());
  const [selectedFileName, setSelectedFileName] = useState<string>('');
  const [isParsingFile, setIsParsingFile] = useState<boolean>(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<ParsedFailedDebitImportResult | null>(
    null
  );

  // Overdue Admin Override states (React UI)
  const [overdueOverrideRequired, setOverdueOverrideRequired] = useState<boolean>(false);
  const [overduePromptMessage, setOverduePromptMessage] = useState<string | null>(null);
  const [overdueReason, setOverdueReason] = useState<string>('');
  const [adminOverrideEmail, setAdminOverrideEmail] = useState<string>('');
  const [adminOverridePassword, setAdminOverridePassword] = useState<string>('');

  // Batch execution states
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [progressState, setProgressState] = useState<{
    current: number;
    total: number;
    label: string;
  } | null>(null);
  const [importResult, setImportResult] = useState<FailedDebitImportBatchResult | null>(
    null
  );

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
    const now = new Date();
    setImportMode('overwrite');
    setImportPeriodMonth(now.getMonth() + 1);
    setImportPeriodYear(now.getFullYear());
    setBatchDueDate('');
    setRowDueDatesByRowNumber(new Map());
    setSelectedFileName('');
    setParseError(null);
    setParsedResult(null);
    setProgressState(null);
    setImportResult(null);
    setOverdueOverrideRequired(false);
    setOverduePromptMessage(null);
    setOverdueReason('');
    setAdminOverrideEmail('');
    setAdminOverridePassword('');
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

  const handleExportExcel = async () => {
    setIsExporting(true);
    try {
      const { records, transactions } = await getAllFailedDebitDataForExport('all');
      if (records.length === 0) {
        showToast('Tidak ada data Gagal Debet (Dana Talangan) untuk diekspor.', 'warning');
        return;
      }

      const profile = getStoredLocalProfile();
      await exportFailedDebitsToExcel({
        summaryRows: records,
        transactionRows: transactions,
        statusLabel: 'Semua Data (Aktif & Lunas)',
        koperasiName: profile?.nama_koperasi,
        autoSave: true,
      });

      showToast(
        `Berhasil mengekspor ${records.length} data Gagal Debet (Dana Talangan) ke Excel.`,
        'success'
      );
    } catch (err: any) {
      console.error('Export failed debit error:', err);
      showToast(
        err?.message || 'Gagal mengekspor data Gagal Debet (Dana Talangan).',
        'error'
      );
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
    setRowDueDatesByRowNumber(new Map());
    setOverdueOverrideRequired(false);
    setOverduePromptMessage(null);
    setIsParsingFile(true);

    try {
      const [result, extractedDueDates] = await Promise.all([
        parseFailedDebitImportFile(file, memberMapByNrp),
        extractOptionalDueDatesFromExcel(file),
      ]);
      setParsedResult(result);
      setRowDueDatesByRowNumber(extractedDueDates);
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
    setRowDueDatesByRowNumber(new Map());
    setOverdueOverrideRequired(false);
    setOverduePromptMessage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const cleanBatchDueDate = batchDueDate.trim().slice(0, 10);
  const isBatchDueDateValid = isStrictYmd(cleanBatchDueDate);

  const validRowsMissingDueDate = parsedResult
    ? parsedResult.validRows.some(
        (row) => !rowDueDatesByRowNumber.has(row.rowNumber) && !isBatchDueDateValid
      )
    : !isBatchDueDateValid;

  const handleProcessImport = async () => {
    if (!parsedResult || parsedResult.validRows.length === 0) {
      showToast('Tidak ada baris valid untuk diproses.', 'warning');
      return;
    }

    if (batchDueDate.trim() && !isBatchDueDateValid) {
      showToast(
        'Format Batas Waktu Pelunasan (due_date) Batch tidak valid. Gunakan YYYY-MM-DD.',
        'warning'
      );
      return;
    }

    if (validRowsMissingDueDate) {
      showToast(
        'Batas Waktu Pelunasan (due_date) Batch wajib dipilih secara manual sebelum memproses import.',
        'warning'
      );
      return;
    }

    if (overdueOverrideRequired) {
      if (!overdueReason.trim()) {
        showToast(
          'Alasan persetujuan overdue wajib diisi untuk melanjutkan import batch.',
          'warning'
        );
        return;
      }
      if (!isCallerAdmin && (!adminOverrideEmail.trim() || !adminOverridePassword)) {
        showToast(
          'Email Admin dan Password Admin wajib diisi untuk otorisasi overdue batch.',
          'warning'
        );
        return;
      }
    }

    const batchRows: FailedDebitImportBatchRow[] = parsedResult.validRows
      .filter((row) => row.memberId)
      .map((row) => {
        const effectiveRowDue =
          rowDueDatesByRowNumber.get(row.rowNumber) ?? cleanBatchDueDate;
        return {
          rowNumber: row.rowNumber,
          memberId: row.memberId as string,
          nrp: row.nrp,
          nama: row.namaAnggota,
          pangkat: row.pangkat,
          totalTalangan: row.totalTalangan,
          sudahDibayar: row.sudahDibayar,
          sisaHutang: row.sisaHutang,
          status: row.debitStatus,
          catatan: row.catatan,
          dueDate: effectiveRowDue,
          due_date: effectiveRowDue,
        };
      });

    if (batchRows.length === 0) {
      showToast('Tidak ada baris valid untuk diproses.', 'warning');
      return;
    }

    setIsImporting(true);
    setImportResult(null);
    setOverduePromptMessage(null);
    setProgressState({
      current: 0,
      total: batchRows.length,
      label: 'Memulai proses impor...',
    });

    try {
      const effectiveImportDate = getEffectivePeriodDateIso(
        importPeriodYear,
        importPeriodMonth
      );
      const result = await importFailedDebitsBatch(
        batchRows,
        {
          importMode,
          recordCashFlow: true,
          userId: currentUserId,
          dueDate: isBatchDueDateValid ? cleanBatchDueDate : undefined,
          due_date: isBatchDueDateValid ? cleanBatchDueDate : undefined,
          periodYear: importPeriodYear,
          periodMonth: importPeriodMonth,
          transactionDate: effectiveImportDate,
          ...(overdueOverrideRequired
            ? isCallerAdmin
              ? {
                  overdueOverride: {
                    approved: true,
                    reason: overdueReason.trim(),
                  },
                }
              : {
                  adminOverrideAuth: {
                    email: adminOverrideEmail.trim(),
                    password: adminOverridePassword,
                    reason: overdueReason.trim(),
                  },
                }
            : {}),
        },
        (current, total, label) => {
          setProgressState({ current, total, label });
        }
      );

      setImportResult(result);

      if (result.successCount > 0) {
        setOverdueOverrideRequired(false);
        setOverduePromptMessage(null);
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
      const overdueErr = parseFlexibleCreditOverdueError(err);
      if (overdueErr) {
        setOverdueOverrideRequired(true);
        setOverduePromptMessage(overdueErr.message);
        showToast(
          'Terdapat anggota dengan siklus Gagal Debet (Dana Talangan) overdue. Lengkapi persetujuan Admin lalu kirim ulang batch.',
          'warning',
          6000
        );
        return;
      }
      if (err instanceof ApiError && err.status === 403) {
        setOverdueOverrideRequired(true);
        setOverduePromptMessage(err.message);
        showToast(err.message, 'error', 6000);
        return;
      }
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
                Export &amp; Import Data Gagal Debet (Dana Talangan)
              </h2>
              <p className="text-xs text-slate-300">
                Unduh dan unggah massal data Gagal Debet (Dana Talangan) dengan struktur 8 kolom seragam (round-trip Excel).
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
                    Mengunduh data tanggungan Gagal Debet (Dana Talangan) ke dalam{' '}
                    <strong>1 sheet bersih</strong> (<code>Data_Gagal_Debet</code>) dengan 8 kolom seragam (
                    <code>{FAILED_DEBIT_EXCEL_HEADERS.join(', ')}</code>) mulai baris ke-1 tanpa kop laporan dan tanpa baris <code>TOTAL</code>, sehingga file hasil ekspor dapat langsung diedit dan diunggah kembali (round-trip).
                  </p>
                </div>
              </div>

              {/* Full Export Scope Notice */}
              <div className="p-4 rounded-xl bg-emerald-50/80 border border-emerald-200 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-emerald-950">
                    Cakupan Ekspor: Semua Data Gagal Debet (Aktif &amp; Lunas)
                  </p>
                  <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                    Sistem akan mengekspor{' '}
                    <strong>Semua Data Gagal Debet (Aktif &amp; Lunas)</strong> — mencakup seluruh siklus dana talangan yang masih aktif maupun yang sudah lunas penuh ke dalam berkas Excel.
                  </p>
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
                    Mendukung unggah langsung dari file hasil{' '}
                    <strong>Export Data (.xlsx)</strong> maupun{' '}
                    <strong>Template Import (.xlsx)</strong> dengan 8 kolom baku seragam (plus kolom opsional <code>due_date</code> bila tersedia di Excel) untuk mencatat atau mengakumulasi Gagal Debet (Dana Talangan) secara massal.
                  </p>
                </div>
              </div>

              {/* Column Guide & Download Template */}
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="space-y-1 text-xs">
                  <p className="font-bold text-slate-800">
                    Struktur Kolom Baku Wajib (8 Kolom Seragam):
                  </p>
                  <p className="font-mono text-[11px] text-slate-600 break-all">
                    {FAILED_DEBIT_EXCEL_HEADERS.join(', ')}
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

              {/* Effective Period & Manual Batch due_date */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label className="text-xs font-bold text-slate-700 uppercase tracking-wide">
                      Periode Pembukuan Impor
                    </label>
                    <span className="text-[11px] text-slate-600">
                      Tgl Efektif:{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        {getEffectivePeriodDateIso(importPeriodYear, importPeriodMonth)
                          .split('-')
                          .reverse()
                          .join('/')}
                      </span>
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={importPeriodMonth}
                      disabled={isImporting}
                      onChange={(e) => setImportPeriodMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                    >
                      {MONTH_NAMES_ID.map((mName, idx) => (
                        <option key={mName} value={idx + 1}>
                          {mName}
                        </option>
                      ))}
                    </select>
                    <select
                      value={importPeriodYear}
                      disabled={isImporting}
                      onChange={(e) => setImportPeriodYear(Number(e.target.value))}
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                    >
                      {Array.from(
                        { length: 7 },
                        (_, idx) => new Date().getFullYear() - 3 + idx
                      ).map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Mandatory Manual due_date Batch */}
                <div className="p-3.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2">
                  <label
                    htmlFor="batch-import-due-date"
                    className="flex items-center gap-1.5 text-xs font-bold text-amber-950 uppercase tracking-wide"
                  >
                    <Calendar className="w-4 h-4 text-amber-700" />
                    <span>
                      Batas Waktu Pelunasan (<code>due_date</code>) Batch{' '}
                      <span className="text-rose-600">*</span>
                    </span>
                  </label>
                  <input
                    id="batch-import-due-date"
                    type="date"
                    required={validRowsMissingDueDate}
                    disabled={isImporting}
                    value={batchDueDate}
                    onChange={(e) => setBatchDueDate(e.target.value)}
                    className={`w-full px-3 py-2 bg-white border rounded-xl text-xs sm:text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 ${
                      !isBatchDueDateValid && validRowsMissingDueDate
                        ? 'border-rose-400 focus:ring-rose-500/20'
                        : 'border-amber-300 focus:ring-amber-500/20 focus:border-amber-500'
                    }`}
                  />
                  <p className="text-[11px] text-amber-900 leading-snug">
                    Wajib dipilih manual (tanpa default otomatis). Diterapkan ke seluruh baris kecuali baris Excel menyertakan kolom <code>due_date</code> sendiri.
                  </p>
                </div>
              </div>

              {/* Import Mode Selection */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wide">
                  Mode Import Data
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(
                    [
                      {
                        id: 'overwrite',
                        title: 'Timpa Saldo Lama (Overwrite)',
                        desc: 'Direkomendasikan saat mengimpor ulang file hasil Export agar saldo tidak terjumlahkan dua kali.',
                      },
                      {
                        id: 'append',
                        title: 'Tambah Saldo (Append)',
                        desc: 'Menambahkan nilai total_talangan dan sudah_dibayar ke siklus aktif anggota.',
                      },
                    ] as const
                  ).map((modeOpt) => {
                    const selected = importMode === modeOpt.id;
                    return (
                      <label
                        key={modeOpt.id}
                        className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                          selected
                            ? 'bg-emerald-50/70 border-emerald-500 ring-2 ring-emerald-500/20'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <input
                          type="radio"
                          name="failed-debit-import-mode"
                          checked={selected}
                          disabled={isImporting}
                          onChange={() => setImportMode(modeOpt.id)}
                          className="mt-0.5 accent-emerald-600"
                        />
                        <div>
                          <p className="text-xs font-bold text-slate-900">{modeOpt.title}</p>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                            {modeOpt.desc}
                          </p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Mandatory Cash Flow Sync Notice */}
              <div className="p-3.5 rounded-xl bg-blue-50/80 border border-blue-200 flex items-start gap-3">
                <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-blue-950">
                    Otomatis Tercatat di Laporan Keuangan (/admin/laporan-keuangan)
                  </p>
                  <p className="text-xs text-blue-800 mt-0.5 leading-relaxed">
                    Seluruh transaksi hasil import data Gagal Debet (Dana Talangan) otomatis dicatat sebagai{' '}
                    <strong>Kas Keluar</strong> (untuk total dana talangan baru) dan{' '}
                    <strong>Kas Masuk</strong> (untuk jumlah yang sudah dibayar).
                  </p>
                </div>
              </div>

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

                  <div className="border border-slate-200 rounded-xl overflow-x-auto max-h-60 overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase">
                        <tr>
                          <th className="px-3 py-2">Baris</th>
                          <th className="px-3 py-2">NRP</th>
                          <th className="px-3 py-2">Nama</th>
                          <th className="px-3 py-2 text-right whitespace-nowrap">
                            Total Talangan
                          </th>
                          <th className="px-3 py-2 text-right whitespace-nowrap">
                            Sudah Dibayar
                          </th>
                          <th className="px-3 py-2 text-right whitespace-nowrap">
                            Sisa Hutang
                          </th>
                          <th className="px-3 py-2 text-center whitespace-nowrap">
                            Batas Waktu
                          </th>
                          <th className="px-3 py-2 text-center">Status</th>
                          <th className="px-3 py-2">Catatan</th>
                          <th className="px-3 py-2">Validasi</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {parsedResult.rows.map((row) => {
                          const effectiveRowDue =
                            rowDueDatesByRowNumber.get(row.rowNumber) ??
                            (isBatchDueDateValid ? cleanBatchDueDate : '');
                          return (
                            <tr
                              key={row.rowNumber}
                              className={
                                row.status === 'invalid' ? 'bg-rose-50/50' : 'bg-white'
                              }
                            >
                              <td className="px-3 py-2 font-mono text-slate-500">
                                {row.rowNumber}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-800 whitespace-nowrap">
                                {row.nrp || '-'}
                              </td>
                              <td className="px-3 py-2 text-slate-800 font-medium whitespace-nowrap">
                                {row.namaAnggota}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-700 whitespace-nowrap">
                                {formatRp(row.totalTalangan)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-emerald-700 whitespace-nowrap">
                                {formatRp(row.sudahDibayar)}
                              </td>
                              <td className="px-3 py-2 text-right font-mono font-semibold text-slate-800 whitespace-nowrap">
                                {formatRp(row.sisaHutang)}
                              </td>
                              <td className="px-3 py-2 text-center font-mono whitespace-nowrap">
                                {effectiveRowDue ? (
                                  <span className="text-slate-800 font-semibold">
                                    {effectiveRowDue}
                                  </span>
                                ) : (
                                  <span className="text-rose-600 font-semibold">
                                    Belum diisi
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-center whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    row.debitStatus === 'paid_off'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {row.debitStatus === 'paid_off' ? 'LUNAS' : 'AKTIF'}
                                </span>
                              </td>
                              <td
                                className="px-3 py-2 text-slate-600 max-w-[180px] truncate"
                                title={row.catatan}
                              >
                                {row.catatan}
                              </td>
                              <td className="px-3 py-2">
                                {row.status === 'valid' ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold whitespace-nowrap">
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
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* React Panel Persetujuan Overdue Admin saat 409 OVERDUE_ADMIN_APPROVAL_REQUIRED */}
              {overdueOverrideRequired && (
                <div className="p-4 rounded-xl bg-rose-50 border-2 border-rose-400 space-y-3 text-rose-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-xs font-extrabold uppercase tracking-wide text-rose-800">
                        Persetujuan Overdue Admin Diperlukan (Batch Import)
                      </p>
                      <p className="text-xs text-rose-900 leading-relaxed">
                        {overduePromptMessage ||
                          'Salah satu atau lebih anggota dalam file impor memiliki siklus Gagal Debet (Dana Talangan) aktif yang sudah melewati batas waktu. Lengkapi persetujuan Admin di bawah lalu klik Proses Import Data kembali.'}
                      </p>
                    </div>
                  </div>

                  {isCallerAdmin ? (
                    <div className="space-y-2 pt-2 border-t border-rose-200">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                        <ShieldCheck className="w-4 h-4 text-rose-600" />
                        <span>Persetujuan Admin Aktif (tanpa ganti sesi)</span>
                      </div>
                      <div>
                        <label
                          htmlFor="batch-overdue-reason"
                          className="block text-xs font-semibold text-rose-950 mb-1"
                        >
                          Alasan Persetujuan Overdue Batch{' '}
                          <span className="text-rose-600">*</span>
                        </label>
                        <input
                          id="batch-overdue-reason"
                          type="text"
                          value={overdueReason}
                          onChange={(e) => setOverdueReason(e.target.value)}
                          placeholder="Contoh: Disetujui Admin untuk rekonsiliasi import massal"
                          className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5 pt-2 border-t border-rose-200">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                        <ShieldCheck className="w-4 h-4 text-rose-600" />
                        <span>
                          Otorisasi Admin di Tempat (sesi operator tetap aktif)
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor="batch-admin-override-email"
                            className="block text-xs font-semibold text-rose-950 mb-1"
                          >
                            Email Admin <span className="text-rose-600">*</span>
                          </label>
                          <input
                            id="batch-admin-override-email"
                            type="email"
                            autoComplete="off"
                            value={adminOverrideEmail}
                            onChange={(e) => setAdminOverrideEmail(e.target.value)}
                            placeholder="admin@koperasi.id"
                            className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="batch-admin-override-password"
                            className="block text-xs font-semibold text-rose-950 mb-1"
                          >
                            Password Admin <span className="text-rose-600">*</span>
                          </label>
                          <input
                            id="batch-admin-override-password"
                            type="password"
                            autoComplete="new-password"
                            value={adminOverridePassword}
                            onChange={(e) => setAdminOverridePassword(e.target.value)}
                            placeholder="Password Admin"
                            className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor="batch-overdue-reason"
                          className="block text-xs font-semibold text-rose-950 mb-1"
                        >
                          Alasan Persetujuan Overdue Batch{' '}
                          <span className="text-rose-600">*</span>
                        </label>
                        <input
                          id="batch-overdue-reason"
                          type="text"
                          value={overdueReason}
                          onChange={(e) => setOverdueReason(e.target.value)}
                          placeholder="Contoh: Disetujui Admin untuk import massal bulan berjalan"
                          className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                        />
                      </div>
                    </div>
                  )}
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
                  <p className="text-[11px] text-emerald-800 truncate">
                    {progressState.label}
                  </p>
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
                    Hasil Import: {importResult.successCount} berhasil,{' '}
                    {importResult.failedCount} gagal.
                  </p>
                  {importResult.errors.length > 0 && (
                    <ul className="list-disc pl-5 space-y-1 text-[11px] text-rose-700">
                      {importResult.errors.map((errItem, idx) => (
                        <li key={`${errItem.rowNumber}-${idx}`}>
                          Baris {errItem.rowNumber} ({errItem.nrp} - {errItem.nama}):{' '}
                          {errItem.reason}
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
                  {overdueOverrideRequired
                    ? 'Ulangi Import dengan Persetujuan Admin'
                    : 'Proses Import Data'}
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
