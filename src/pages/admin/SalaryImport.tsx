import React, { useState, useEffect, useMemo } from 'react';
import { Loader2, FileSpreadsheet, Download } from 'lucide-react';
import { downloadSalaryTemplate } from '../../services/salaryTemplateService';
import {
  parseSalaryReconciliationFile,
  ReconciliationResult,
  SalaryImportProgress,
  confirmSalaryReconciliation,
  applySalaryReconciliation,
  fetchMembersSalaryAndAccounts,
  resolveMemberSalary,
  exportPayrollBillingBySatkerExcel,
  MemberSalaryAccountItem
} from '../../services/salaryImportService';
import {
  buildSatkerOptions,
  matchesSatkerFilter,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../../utils/satkerHelper';
import { MemberSearchAutocomplete } from '../../components/common/MemberSearchAutocomplete';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { getSourceOrigin } from '../../utils/dataOrigin';
import { useFeedback } from '../../context/FeedbackContext';
import { formatTanggalLahirWithAge } from '../../utils/dateUtils';
import { exportMarkedImportAnalysisExcel, type MarkedImportRowStatus } from '../../utils/markedExcelAnalysisExporter';

export interface SalaryImportProps {
  initialMembers?: MemberSalaryAccountItem[];
}

export function SalaryImport({ initialMembers }: SalaryImportProps = {}) {
  const feedback = useFeedback();
  const showConfirm = feedback?.showConfirm;

  const toast = useMemo(() => ({
    success: (msg: string) => (feedback?.showToast ? feedback.showToast(msg, 'success') : console.log(msg)),
    error: (msg: string) => (feedback?.showToast ? feedback.showToast(msg, 'error') : console.error(msg)),
    warning: (msg: string) => (feedback?.showToast ? feedback.showToast(msg, 'warning') : console.warn(msg)),
    info: (msg: string) => (feedback?.showToast ? feedback.showToast(msg, 'info') : console.info(msg)),
  }), [feedback]);

  const [file, setFile] = useState<File | null>(null);
  const selectedFile = file;
  const setSelectedFile = setFile;

  const [results, setResults] = useState<ReconciliationResult[]>([]);
  const previewRows = results;
  const setPreviewRows = setResults;

  const [isParsing, setIsParsing] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<{
    active: boolean;
    phase: 'parse' | 'save';
    processed: number;
    total: number;
    currentLabel: string;
    updatedCount: number;
    skippedCount: number;
  }>({
    active: false,
    phase: 'parse',
    processed: 0,
    total: 0,
    currentLabel: '',
    updatedCount: 0,
    skippedCount: 0,
  });
  const [importSummary, setImportSummary] = useState<{
    updatedCount: number;
    skippedCount: number;
    total: number;
  } | null>(null);

  const [editingRowIdx, setEditingRowIdx] = useState<number | null>(null);
  const [tempAccountNumber, setTempAccountNumber] = useState<string>('');

  // Pagination untuk hasil pengecekan file rekonsiliasi
  const [reconCurrentPage, setReconCurrentPage] = useState(1);
  const [reconItemsPerPage, setReconItemsPerPage] = useState(10);

  // State master data gaji & rekening anggota
  const [memberList, setMemberList] = useState<MemberSalaryAccountItem[]>(initialMembers || []);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMember, setSelectedMember] = useState<MemberSalaryAccountItem | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);

  // Filter Satker & Periode Tagihan Kolektif Potong Gaji
  const nowDate = new Date();
  const [selectedSatker, setSelectedSatker] = useState<string>(SATKER_ALL);
  const [billingMonth, setBillingMonth] = useState<number>(nowDate.getMonth() + 1);
  const [billingYear, setBillingYear] = useState<number>(nowDate.getFullYear());
  const [isExportingBilling, setIsExportingBilling] = useState<boolean>(false);
  const [isExportingAnalysis, setIsExportingAnalysis] = useState<boolean>(false);

  const satkerSummary = useMemo(() => buildSatkerOptions(memberList), [memberList]);
  const memberSatkerByNrp = useMemo(
    () => new Map(memberList.map((m) => [String(m.nrp || '').trim(), m.satker || null])),
    [memberList]
  );

  /**
   * Fungsi pemanggil data master anggota beserta gaji & rekening yang konsisten
   */
  const fetchMemberSalaryData = async () => {
    setIsLoadingMembers(true);
    try {
      const data = await fetchMembersSalaryAndAccounts();
      setMemberList(data || []);
    } catch (err: any) {
      console.error('Error loading member salary data:', err);
      toast.error('Gagal memuat data anggota');
    } finally {
      setIsLoadingMembers(false);
    }
  };

  useEffect(() => {
    if (!initialMembers) {
      fetchMemberSalaryData();
    }
  }, [initialMembers]);

  useEffect(() => {
    setCurrentPage(1);
    setReconCurrentPage(1);
  }, [searchQuery, pageSize, selectedSatker]);

  const normalizeAccount = (acc: string | null) => (acc || '').replace(/[\s-]/g, '');

  const handleSaveInlineEdit = (idx: number) => {
    const newData = [...results];
    const row = newData[idx];

    // Update account number
    row.excel_account_number = tempAccountNumber;
    row.rekening_baru = tempAccountNumber;

    // Evaluate status
    const normExcel = normalizeAccount(row.excel_account_number);
    const normDb = normalizeAccount(row.db_account_number);

    if (normDb && normExcel === normDb) {
      row.status = 'MATCH';
    } else if (row.status !== 'NOT_FOUND') {
      row.status = 'CONFLICT';
    }

    setResults(newData);
    setEditingRowIdx(null);
  };

  const handleDownloadTemplate = async () => {
    try {
      await downloadSalaryTemplate(selectedSatker !== SATKER_ALL ? selectedSatker : undefined);
    } catch (err: any) {
      setErrorMsg('Gagal mengunduh template: ' + err.message);
    }
  };

  const handleExportBillingBySatker = async () => {
    setIsExportingBilling(true);
    setErrorMsg(null);
    try {
      const res = await exportPayrollBillingBySatkerExcel({
        year: billingYear,
        month: billingMonth,
        selectedSatker,
        members: memberList,
      });
      toast.success(`Daftar tagihan potong gaji berhasil diekspor (${res.exportedCount} anggota)`);
    } catch (err: any) {
      console.error('Gagal ekspor tagihan potong gaji per Satker:', err);
      toast.error('Gagal mengekspor daftar tagihan potong gaji');
      setErrorMsg('Gagal mengekspor daftar tagihan potong gaji: ' + (err?.message || 'Terjadi kesalahan'));
    } finally {
      setIsExportingBilling(false);
    }
  };

  const handleExportMarkedAnalysis = async () => {
    if (results.length === 0) return;
    setIsExportingAnalysis(true);
    try {
      const baseName = (file?.name || 'rekonsiliasi_gaji').replace(/\.[^.]+$/, '') || 'rekonsiliasi_gaji';
      await exportMarkedImportAnalysisExcel({
        fileName: `Analisa_Rekonsiliasi_Gaji_${baseName}.xlsx`,
        columns: [
          { key: 'nomor_referensi', header: 'nomor_referensi', width: 22, isText: true },
          { key: 'nrp', header: 'nrp', width: 18, isText: true },
          { key: 'nama', header: 'nama', width: 28 },
          { key: 'satker', header: 'satker', width: 18 },
          { key: 'gaji_pokok', header: 'gaji_pokok', width: 18, numFmt: '#,##0' },
          { key: 'angsuran_lain_lain', header: 'angsuran_lain_lain', width: 20, numFmt: '#,##0' },
          { key: 'db_account_number', header: 'db_account_number', width: 22, isText: true },
          { key: 'excel_account_number', header: 'excel_account_number', width: 22, isText: true },
        ],
        rows: results.map((r, idx) => {
          let status: MarkedImportRowStatus = 'VALID';
          let reasonLabel = 'Data cocok & siap sinkronisasi';
          if (r.status === 'CONFLICT') {
            status = 'MERGED_DUPLICATE';
            reasonLabel = 'Nomor rekening di Excel berbeda dengan database';
          } else if (r.status === 'NOT_FOUND') {
            status = 'SKIPPED';
            reasonLabel = 'NRP tidak terdaftar di master anggota';
          }
          return {
            excelRowNumber: idx + 2,
            data: {
              nomor_referensi: r.nomor_referensi || '',
              nrp: r.nrp || '',
              nama: r.nama || '',
              satker: r.satker ?? memberSatkerByNrp.get(String(r.nrp || '').trim()) ?? '',
              gaji_pokok: r.gaji_pokok ?? r.take_home_pay ?? r.thp ?? 0,
              angsuran_lain_lain: Number(r.angsuran_lain_lain ?? 0),
              db_account_number: r.db_account_number || '',
              excel_account_number: r.excel_account_number || r.rekening_baru || '',
            },
            status,
            reasonCode: r.status,
            reasonLabel,
          };
        }),
      });
    } catch (err: any) {
      toast.error(err?.message || 'Gagal mengekspor Excel bertanda');
    } finally {
      setIsExportingAnalysis(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setFile(e.target.files[0]);
      setResults([]);
      setErrorMsg(null);
      setSuccessMsg(null);
      setImportSummary(null);
    }
  };

  const handleParse = async () => {
    if (!file) return;
    setIsParsing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setImportSummary(null);
    setImportProgress({
      active: true,
      phase: 'parse',
      processed: 0,
      total: 0,
      currentLabel: 'Membaca file Excel...',
      updatedCount: 0,
      skippedCount: 0,
    });
    try {
      const data = await parseSalaryReconciliationFile(file, (prog) => {
        setImportProgress({
          active: true,
          phase: 'parse',
          ...prog,
        });
      });
      setResults(data);
      setReconCurrentPage(1);
    } catch (err: any) {
      setErrorMsg('Gagal memproses file: ' + err.message);
    } finally {
      setIsParsing(false);
      setImportProgress((prev) => ({ ...prev, active: false }));
    }
  };

  /**
   * Eksekusi simpan konfirmasi pembaruan gaji, angsuran lain-lain, dan nomor rekening anggota
   */
  const handleSaveConfirm = async () => {
    if (previewRows.length === 0) return;
    setIsConfirming(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setImportSummary(null);
    let latestProgress: SalaryImportProgress = {
      processed: 0,
      total: previewRows.length,
      currentLabel: 'Memulai sinkronisasi data...',
      updatedCount: 0,
      skippedCount: 0,
    };
    setImportProgress({
      active: true,
      phase: 'save',
      ...latestProgress,
    });
    try {
      await applySalaryReconciliation(previewRows, (prog) => {
        latestProgress = prog;
        setImportProgress({
          active: true,
          phase: 'save',
          ...prog,
        });
      });
      setImportSummary({
        updatedCount: latestProgress.updatedCount,
        skippedCount: latestProgress.skippedCount,
        total: latestProgress.total || previewRows.length,
      });
      toast.success('Data gaji dan rekening berhasil diperbarui!');
      setSuccessMsg('Data gaji dan rekening berhasil diperbarui!');
      setPreviewRows([]); // Tutup tabel preview
      setSelectedFile(null);
      await fetchMemberSalaryData(); // Segarkan tabel master di bawah
    } catch (err: any) {
      console.error('Error saving reconciliation:', err);
      toast.error(`Gagal menyimpan konfirmasi: ${err.message}`);
      setErrorMsg('Gagal menyimpan konfirmasi: ' + err.message);
      try {
        await fetchMemberSalaryData();
      } catch {
        // Abaikan kegagalan refresh tabel master
      }
    } finally {
      setIsConfirming(false);
      setImportProgress((prev) => ({ ...prev, active: false }));
    }
  };

  const handleConfirm = handleSaveConfirm;

  // Master anggota pagination, Satker & search filtering
  const filteredData = memberList.filter((m) => {
    if (!matchesSatkerFilter(m.satker, selectedSatker)) {
      return false;
    }
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      (m.nama && m.nama.toLowerCase().includes(q)) ||
      (m.nrp && m.nrp.toLowerCase().includes(q)) ||
      (m.nomor_referensi && m.nomor_referensi.toLowerCase().includes(q)) ||
      (m.satker && m.satker.toLowerCase().includes(q))
    );
  });

  const totalItems = filteredData.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalItems);
  const paginatedData = filteredData.slice(startIndex, endIndex);

  // File reconciliation preview Satker filtering & pagination
  const filteredResults = useMemo(() => {
    return results.filter((r) => {
      const satkerVal = r.satker ?? memberSatkerByNrp.get(String(r.nrp || '').trim()) ?? null;
      return matchesSatkerFilter(satkerVal, selectedSatker);
    });
  }, [results, selectedSatker, memberSatkerByNrp]);

  const totalReconItems = filteredResults.length;
  const totalReconPages = Math.ceil(totalReconItems / reconItemsPerPage);
  const paginatedResults = filteredResults.slice(
    (reconCurrentPage - 1) * reconItemsPerPage,
    reconCurrentPage * reconItemsPerPage
  );

  const isBusy = isParsing || isConfirming || importProgress.active;
  const progressPercentage =
    importProgress.total > 0
      ? Math.min(100, Math.round((importProgress.processed / importProgress.total) * 100))
      : 0;

  const renderProgressCard = () => (
    <div className="mt-4 p-4 rounded-xl bg-surface-container-low border border-outline-variant/40 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-on-surface">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
          <span>
            {importProgress.total > 0
              ? `Memproses Baris ${importProgress.processed} dari ${importProgress.total} (${progressPercentage}%)`
              : 'Memproses file rekonsiliasi...'}
          </span>
        </div>
        {importProgress.total > 0 && (
          <div className="flex items-center gap-2 text-xs text-on-surface-variant tabular-nums">
            <span>{importProgress.updatedCount} cocok/diperbarui</span>
            {importProgress.skippedCount > 0 && (
              <span className="text-amber-700">• {importProgress.skippedCount} dilewati</span>
            )}
          </div>
        )}
      </div>

      <div
        role="progressbar"
        aria-valuenow={progressPercentage}
        aria-valuemin={0}
        aria-valuemax={100}
        className="w-full h-2.5 rounded-full bg-surface-container-high overflow-hidden"
      >
        <div
          className="h-full bg-emerald-600 transition-all duration-150 rounded-full"
          style={{ width: `${progressPercentage}%` }}
        />
      </div>

      {importProgress.currentLabel && (
        <p className="text-xs text-on-surface-variant truncate">
          Sedang menyinkronkan:{' '}
          <span className="font-medium text-on-surface">{importProgress.currentLabel}</span>
        </p>
      )}
    </div>
  );

  return (
    <AdminLayout>
      <DataOriginScope origin={getSourceOrigin('anggota', 'INDEXEDDB_CACHE')}>
      <div className="max-w-6xl mx-auto space-y-6">
        <div>
          <h1 className="text-title-lg font-title-lg text-primary">Import Gaji &amp; Rekening</h1>
          <p className="text-body-md text-on-surface-variant">
            Unduh template 6 kolom baku (<span className="font-medium text-on-surface">nomor_referensi, NRP, Nama Lengkap, Nomor Rekening, Gaji Pokok, Angsuran Lain-lain</span>), isi nominal Gaji Pokok dan Angsuran Lain-lain setiap bulan, lalu unggah kembali untuk melakukan sinkronisasi data rekening dan gaji anggota.
          </p>
        </div>

        {errorMsg && (
          <div className="p-4 rounded-lg bg-error-container text-on-error-container">
            {errorMsg}
          </div>
        )}

        {successMsg && (
          <div className="p-4 rounded-lg bg-success-container text-on-success-container">
            {successMsg}
          </div>
        )}

        {importSummary && (
          <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
            Ringkasan Sinkronisasi: <strong>{importSummary.updatedCount}</strong> data anggota berhasil diperbarui
            {importSummary.skippedCount > 0 && (
              <>
                , <strong>{importSummary.skippedCount}</strong> baris NRP tidak cocok / dilewati
              </>
            )}{' '}
            (dari total {importSummary.total} baris).
          </div>
        )}

        <div className="p-6 rounded-2xl bg-surface-container-lowest border border-outline-variant/30 space-y-6 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs font-medium text-on-surface-variant mb-1">
                  Filter Satker
                </label>
                <select
                  data-testid="salary-satker-filter"
                  aria-label="Filter Satker"
                  value={selectedSatker}
                  onChange={(e) => setSelectedSatker(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-outline-variant bg-surface-container-lowest text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  <option value={SATKER_ALL}>Semua Satker ({satkerSummary.totalCount})</option>
                  {satkerSummary.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                  {satkerSummary.unassignedCount > 0 && (
                    <option value={SATKER_UNASSIGNED}>
                      Belum Diisi Satker ({satkerSummary.unassignedCount})
                    </option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-on-surface-variant mb-1">
                  Bulan Tagihan
                </label>
                <select
                  data-testid="salary-billing-month"
                  aria-label="Bulan Tagihan"
                  value={billingMonth}
                  onChange={(e) => setBillingMonth(Number(e.target.value))}
                  className="px-3 py-2 rounded-lg border border-outline-variant bg-surface-container-lowest text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {[
                    'Januari',
                    'Februari',
                    'Maret',
                    'April',
                    'Mei',
                    'Juni',
                    'Juli',
                    'Agustus',
                    'September',
                    'Oktober',
                    'November',
                    'Desember',
                  ].map((mLabel, mIdx) => (
                    <option key={mIdx + 1} value={mIdx + 1}>
                      {mLabel}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-on-surface-variant mb-1">
                  Tahun
                </label>
                <select
                  data-testid="salary-billing-year"
                  aria-label="Tahun Tagihan"
                  value={billingYear}
                  onChange={(e) => setBillingYear(Number(e.target.value))}
                  className="px-3 py-2 rounded-lg border border-outline-variant bg-surface-container-lowest text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {[nowDate.getFullYear() - 1, nowDate.getFullYear(), nowDate.getFullYear() + 1].map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleExportBillingBySatker}
                disabled={isExportingBilling || isBusy}
                data-testid="export-payroll-billing-btn"
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white font-label-lg text-sm transition-colors hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
              >
                {isExportingBilling ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4" />
                )}
                <span>Ekspor Tagihan Potong Gaji (.xlsx)</span>
              </button>

              <button
                onClick={handleDownloadTemplate}
                className="px-6 py-2 rounded-lg bg-primary text-on-primary font-label-lg transition-colors hover:bg-primary/90 flex items-center gap-2"
              >
                <span className="material-symbols-outlined">download</span>
                Unduh Template
              </button>
            </div>
          </div>

          <div className="border-t border-outline-variant/30 pt-6 space-y-4">
            <h3 className="text-title-md font-title-md text-on-surface">Unggah File Rekonsiliasi</h3>
            <div className="flex gap-4 items-center">
              <input
                type="file"
                accept=".xlsx"
                onChange={handleFileChange}
                disabled={isBusy}
                className="block w-full text-sm text-on-surface-variant
                  file:mr-4 file:py-2 file:px-4
                  file:rounded-lg file:border-0
                  file:text-sm file:font-semibold
                  file:bg-secondary-container file:text-on-secondary-container
                  hover:file:bg-secondary-container/80
                  disabled:opacity-50 disabled:cursor-not-allowed"
              />
              <button
                onClick={handleParse}
                disabled={!file || isBusy}
                className="px-6 py-2 rounded-lg bg-secondary text-on-secondary font-label-lg transition-colors hover:bg-secondary/90 disabled:opacity-50 whitespace-nowrap inline-flex items-center gap-2"
              >
                {isParsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Memproses...</span>
                  </>
                ) : (
                  'Proses File'
                )}
              </button>
            </div>
            {importProgress.active && importProgress.phase === 'parse' && renderProgressCard()}
          </div>
        </div>

        {results.length > 0 && (() => {
          const matchCount = results.filter((r) => r.status === 'MATCH').length;
          const conflictCount = results.filter((r) => r.status === 'CONFLICT').length;
          const notFoundCount = results.filter((r) => r.status === 'NOT_FOUND').length;
          const hasDiscrepancies = conflictCount > 0 || notFoundCount > 0;
          return (
          <div className="p-6 rounded-2xl bg-surface-container-lowest border border-outline-variant/30 space-y-6 shadow-sm">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <div className="space-y-1">
                <h3 className="text-title-md font-title-md text-on-surface">
                  Hasil Pengecekan ({filteredResults.length}
                  {selectedSatker !== SATKER_ALL ? ` dari ${results.length}` : ''} baris)
                </h3>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                    {matchCount.toLocaleString('id-ID')} Cocok
                  </span>
                  {conflictCount > 0 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-medium">
                      {conflictCount.toLocaleString('id-ID')} Konflik Rekening
                    </span>
                  )}
                  {notFoundCount > 0 && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded bg-red-100 text-red-900 border border-red-200 font-medium">
                      {notFoundCount.toLocaleString('id-ID')} NRP Tidak Terdaftar
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleExportMarkedAnalysis}
                  disabled={isBusy || isExportingAnalysis}
                  data-testid="export-marked-salary-btn"
                  className={`px-4 py-2 rounded-lg border text-sm font-medium transition-colors inline-flex items-center gap-2 disabled:opacity-50 ${
                    hasDiscrepancies
                      ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                      : 'bg-surface-container-low border-outline-variant text-on-surface hover:bg-surface-container'
                  }`}
                >
                  {isExportingAnalysis ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>Export Excel Bertanda (.xlsx)</span>
                </button>
                <button
                  onClick={async () => {
                    const confirmed = showConfirm ? await showConfirm({
                      title: 'Batal Konfirmasi Impor',
                      message: 'Apakah Anda yakin ingin membatalkan? Data hasil pengecekan yang belum disimpan akan hilang.',
                      confirmText: 'Ya, Batalkan',
                      variant: 'danger',
                    }) : true;
                    if (confirmed) {
                      setResults([]);
                      setFile(null);
                      setErrorMsg(null);
                      setSuccessMsg(null);
                      setImportSummary(null);
                    }
                  }}
                  disabled={isBusy}
                  className="px-6 py-2 rounded-lg border border-outline-variant text-on-surface-variant font-label-lg transition-colors hover:bg-surface-container-high hover:text-on-surface disabled:opacity-50"
                >
                  Batal Konfirmasi
                </button>
                <button
                  onClick={handleSaveConfirm}
                  disabled={isBusy}
                  className="px-6 py-2 rounded-lg bg-primary text-on-primary font-label-lg transition-colors hover:bg-primary/90 disabled:opacity-50 inline-flex items-center gap-2"
                >
                  {isConfirming ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Menyimpan...</span>
                    </>
                  ) : (
                    'Simpan Konfirmasi'
                  )}
                </button>
              </div>
            </div>

            {importProgress.active && importProgress.phase === 'save' && renderProgressCard()}

            <div className="overflow-x-auto rounded-lg border border-outline-variant/30">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-container-low text-on-surface-variant">
                  <tr>
                    <th className="px-4 py-3 font-medium">No. Referensi</th>
                    <th className="px-4 py-3 font-medium">NRP</th>
                    <th className="px-4 py-3 font-medium">Nama</th>
                    <th className="px-4 py-3 font-medium">Satker</th>
                    <th className="px-4 py-3 font-medium text-right">Gaji Pokok</th>
                    <th className="px-4 py-3 font-medium text-right">Angsuran Lain-lain</th>
                    <th className="px-4 py-3 font-medium">Rekening Lama</th>
                    <th className="px-4 py-3 font-medium">Rekening Baru</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/20">
                  {paginatedResults.map((r, idx) => {
                    const actualIdx = results.indexOf(r);
                    const rowKey = `${r.nrp}-${actualIdx >= 0 ? actualIdx : idx}`;
                    const satkerBadge = r.satker ?? memberSatkerByNrp.get(String(r.nrp || '').trim()) ?? null;
                    const previewSalary = r.gaji_pokok ?? r.take_home_pay ?? r.thp;
                    const previewExternalInstallment = Number(r.angsuran_lain_lain ?? 0);
                    return (
                      <tr key={rowKey} className="hover:bg-surface-container-lowest/50">
                        <td className="px-4 py-3 font-mono text-xs text-on-surface">{r.nomor_referensi || '-'}</td>
                        <td className="px-4 py-3">{r.nrp}</td>
                        <td className="px-4 py-3">{r.nama}</td>
                        <td className="px-4 py-3">
                          {satkerBadge && satkerBadge.trim() !== '' ? (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                              {satkerBadge.trim().toUpperCase()}
                            </span>
                          ) : (
                            <span className="text-xs text-on-surface-variant">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {previewSalary !== null && previewSalary !== undefined
                            ? `Rp ${previewSalary.toLocaleString('id-ID')}`
                            : '-'}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">
                          {`Rp ${previewExternalInstallment.toLocaleString('id-ID')}`}
                        </td>
                        <td className="px-4 py-3">{r.db_account_number || '-'}</td>
                        <td className="px-4 py-3 font-medium text-primary">
                          {editingRowIdx === actualIdx ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={tempAccountNumber}
                                onChange={(e) => setTempAccountNumber(e.target.value.replace(/[^0-9-\s]/g, ''))}
                                className="border border-outline-variant rounded px-2 py-1 text-sm w-36 bg-surface-container-lowest"
                                autoFocus
                              />
                              <button onClick={() => handleSaveInlineEdit(actualIdx)} className="text-success hover:text-success/80 flex items-center" title="Simpan">
                                <span className="material-symbols-outlined text-[18px]">check_circle</span>
                              </button>
                              <button onClick={() => setEditingRowIdx(null)} className="text-error hover:text-error/80 flex items-center" title="Batal">
                                <span className="material-symbols-outlined text-[18px]">cancel</span>
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span>{r.excel_account_number || r.rekening_baru || '-'}</span>
                              {r.status === 'CONFLICT' && (
                                <button
                                  onClick={() => { setEditingRowIdx(actualIdx); setTempAccountNumber(r.excel_account_number || r.rekening_baru || ''); }}
                                  className="text-on-surface-variant hover:text-primary transition-colors flex items-center"
                                  title="Edit Rekening Baru"
                                >
                                  <span className="material-symbols-outlined text-[16px]">edit</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="p-4 border-t border-outline-variant/30 flex flex-col md:flex-row justify-between items-center gap-4 text-sm bg-surface-container-low/50">
              <div className="flex items-center gap-2 text-on-surface-variant">
                <span>
                  Menampilkan {totalReconItems === 0 ? 0 : (reconCurrentPage - 1) * reconItemsPerPage + 1}-
                  {Math.min(reconCurrentPage * reconItemsPerPage, totalReconItems)} dari {totalReconItems} data
                </span>
                <select
                  value={reconItemsPerPage}
                  onChange={(e) => {
                    setReconItemsPerPage(Number(e.target.value));
                    setReconCurrentPage(1);
                  }}
                  className="ml-2 border border-outline-variant rounded-md py-1 px-2 focus:outline-none focus:ring-1 focus:ring-primary bg-surface-container-lowest"
                >
                  <option value={10}>10 / halaman</option>
                  <option value={25}>25 / halaman</option>
                  <option value={50}>50 / halaman</option>
                  <option value={100}>100 / halaman</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                <button
                  onClick={() => setReconCurrentPage(p => Math.max(1, p - 1))}
                  disabled={reconCurrentPage === 1}
                  className="px-3 py-1 bg-surface-container-lowest border border-outline-variant hover:bg-surface-container-low rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Prev
                </button>
                <span className="font-medium px-2 text-on-surface">
                  {reconCurrentPage} / {totalReconPages || 1}
                </span>
                <button
                  onClick={() => setReconCurrentPage(p => Math.min(totalReconPages, p + 1))}
                  disabled={reconCurrentPage === totalReconPages || totalReconPages === 0}
                  className="px-3 py-1 bg-surface-container-lowest border border-outline-variant hover:bg-surface-container-low rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
          );
        })()}

        {/* Daftar Data Gaji & Rekening Anggota Master Table */}
        <div className="p-6 rounded-2xl bg-surface-container-lowest border border-outline-variant/30 space-y-6 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h2 className="text-title-md font-title-md text-on-surface">
                Daftar Data Gaji &amp; Rekening Anggota
              </h2>
              <p className="text-body-sm text-on-surface-variant">
                Master data nominal Gaji Pokok, Angsuran Lain-lain, dan nomor rekening bank aktif untuk seluruh anggota.
              </p>
            </div>
            <div className="w-full md:w-80">
              <MemberSearchAutocomplete
                members={memberList}
                value={searchQuery}
                onChange={(val) => {
                  setSearchQuery(val);
                  if (!val) setSelectedMember(null);
                }}
                onSelectMember={(item) => {
                  setSelectedMember(item);
                  if (item) {
                    setSearchQuery(item.nama);
                  }
                }}
                placeholder="Cari nama atau NRP anggota..."
              />
            </div>
          </div>

          {isLoadingMembers ? (
            <div className="py-12 flex flex-col items-center justify-center gap-3 text-on-surface-variant">
              <div className="w-8 h-8 border-3 border-primary/30 border-t-primary rounded-full animate-spin" />
              <p className="text-body-sm">Memuat data gaji dan rekening anggota...</p>
            </div>
          ) : paginatedData.length === 0 ? (
            <div className="py-12 text-center text-on-surface-variant border border-dashed border-outline-variant/40 rounded-xl">
              <p className="font-medium text-body-md">Tidak ada data anggota yang ditemukan.</p>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedMember(null);
                  }}
                  className="mt-2 text-sm text-primary hover:underline font-medium cursor-pointer"
                >
                  Reset kata kunci pencarian
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-outline-variant/30">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-container-low text-on-surface-variant">
                  <tr>
                    <th className="px-4 py-3 font-medium">No. Referensi</th>
                    <th className="px-4 py-3 font-medium">NRP</th>
                    <th className="px-4 py-3 font-medium">Nama Anggota</th>
                    <th className="px-4 py-3 font-medium">Satker</th>
                    <th className="px-4 py-3 font-medium">Tanggal Lahir</th>
                    <th className="px-4 py-3 font-medium">No. Rekening Bank</th>
                    <th className="px-4 py-3 font-medium text-right">Gaji Pokok (Rp)</th>
                    <th className="px-4 py-3 font-medium text-right">Angsuran Lain-lain (Rp)</th>
                    <th className="px-4 py-3 font-medium">Status Rekening</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/20">
                  {paginatedData.map((m) => {
                    const row = m;
                    const hasAccount = Boolean(row.bank_account_number && row.bank_account_number.trim() !== '');
                    const salaryVal = resolveMemberSalary(row);
                    const externalInstallmentVal = Number(row.angsuran_lain_lain ?? 0);

                    return (
                      <tr key={row.id || row.nrp} className="hover:bg-surface-container-lowest/50 transition-colors">
                        <td className="px-4 py-3 font-mono text-xs text-on-surface">{row.nomor_referensi || '-'}</td>
                        <td className="px-4 py-3 font-mono text-xs text-on-surface">{row.nrp}</td>
                        <td className="px-4 py-3 font-medium text-on-surface">{row.nama}</td>
                        <td className="px-4 py-3">
                          {row.satker && row.satker.trim() !== '' ? (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                              {row.satker.trim().toUpperCase()}
                            </span>
                          ) : (
                            <span className="text-xs text-on-surface-variant">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-on-surface-variant">{formatTanggalLahirWithAge(row.tanggal_lahir)}</td>
                        <td className="px-4 py-3 font-mono text-xs text-on-surface">
                          {row.bank_account_number || '-'}
                        </td>
                        <td className="px-4 py-3 font-medium text-on-surface text-right tabular-nums">
                          {salaryVal > 0
                            ? `Rp ${salaryVal.toLocaleString('id-ID')}`
                            : '-'}
                        </td>
                        <td className="px-4 py-3 font-medium text-on-surface text-right tabular-nums">
                          {`Rp ${externalInstallmentVal.toLocaleString('id-ID')}`}
                        </td>
                        <td className="px-4 py-3">
                          {hasAccount ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                              Lengkap
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
                              Belum Ada Rekening
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Master Member Table Pagination */}
          {totalItems > 0 && (
            <div className="p-4 border-t border-outline-variant/30 flex flex-col md:flex-row justify-between items-center gap-4 text-sm bg-surface-container-low/50 rounded-b-xl">
              <div className="flex items-center gap-2 text-on-surface-variant">
                <span>
                  Menampilkan {startIndex + 1}-{endIndex} dari {totalItems} data
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  className="ml-2 border border-outline-variant rounded-md py-1 px-2 focus:outline-none focus:ring-1 focus:ring-primary bg-surface-container-lowest text-xs"
                >
                  <option value={10}>10 / halaman</option>
                  <option value={25}>25 / halaman</option>
                  <option value={50}>50 / halaman</option>
                  <option value={100}>100 / halaman</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-3 py-1 bg-surface-container-lowest border border-outline-variant hover:bg-surface-container-low rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-xs"
                >
                  Prev
                </button>
                <span className="font-medium px-2 text-on-surface text-xs">
                  {currentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages}
                  className="px-3 py-1 bg-surface-container-lowest border border-outline-variant hover:bg-surface-container-low rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-xs"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
          </DataOriginScope>
    </AdminLayout>
  );
}

export const ImportGajiRekening = SalaryImport;
export default SalaryImport;
