import React, { useState } from 'react';
import { 
    downloadBatchTemplate, 
    parseBatchUpdateFile, 
    executeBatchUpdate,
    BatchPreviewRow
} from '../../services/batchUpdateService';
import AdminLayout from '../../components/layout/AdminLayout';
import { useFeedback } from '../../context/FeedbackContext';
import { exportMarkedImportAnalysisExcel, type MarkedImportRowStatus } from '../../utils/markedExcelAnalysisExporter';

export default function BatchUpdater() {
  const { showConfirm } = useFeedback();
  const [updateType, setUpdateType] = useState<'savings' | 'loans'>('savings');
  const [month, setMonth] = useState<number>(new Date().getMonth() + 1);
  const [year, setYear] = useState<number>(new Date().getFullYear());
  
  const [file, setFile] = useState<File | null>(null);
  const [results, setResults] = useState<BatchPreviewRow[]>([]);
  const [isParsing, setIsParsing] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isExportingAnalysis, setIsExportingAnalysis] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ processed: number; total: number } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  
  const handleDownloadTemplate = async () => {
    try {
      await downloadBatchTemplate(updateType, month, year);
    } catch (err: any) {
      setErrorMsg('Gagal mengunduh template: ' + err.message);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setFile(e.target.files[0]);
      setResults([]);
      setErrorMsg(null);
      setSuccessMsg(null);
      setCurrentPage(1);
    }
  };

  const handleParse = async () => {
    if (!file) return;
    setIsParsing(true);
    setErrorMsg(null);
    try {
      const data = await parseBatchUpdateFile(file, updateType, month, year);
      setResults(data);
      setCurrentPage(1);
    } catch (err: any) {
      setErrorMsg('Gagal memproses file: ' + err.message);
    } finally {
      setIsParsing(false);
    }
  };

  const handleConfirm = async () => {
    if (results.length === 0) return;
    setIsConfirming(true);
    setSaveProgress(null);
    setErrorMsg(null);
    try {
      const res = await executeBatchUpdate(results, updateType, month, year, (processed, total) => {
        setSaveProgress({ processed, total });
      });
      setSuccessMsg(res?.message || 'Update massal berhasil dieksekusi!');
      setResults([]);
      setFile(null);
    } catch (err: any) {
      setErrorMsg('Gagal mengeksekusi update: ' + err.message);
    } finally {
      setIsConfirming(false);
      setSaveProgress(null);
    }
  };

  const handleExportMarkedAnalysis = async () => {
    if (results.length === 0) return;
    setIsExportingAnalysis(true);
    try {
      const baseName = (file?.name || `batch_${updateType}`).replace(/\.[^.]+$/, '') || 'batch_update';
      await exportMarkedImportAnalysisExcel({
        fileName: `Analisa_Batch_Update_${updateType}_${baseName}.xlsx`,
        columns: [
          { key: 'nrp', header: 'nrp', width: 18, isText: true },
          { key: 'nama', header: 'nama', width: 30 },
          { key: 'nomor_rekening', header: 'nomor_rekening', width: 22, isText: true },
          { key: 'periode', header: 'periode', width: 14, isText: true },
          { key: 'jenis_tagihan', header: 'jenis_tagihan', width: 22 },
          { key: 'nominal_lama', header: 'nominal_lama', width: 18, numFmt: '#,##0' },
          { key: 'nominal_baru', header: 'nominal_baru', width: 18, numFmt: '#,##0' },
        ],
        rows: results.map((r, idx) => {
          let status: MarkedImportRowStatus = 'VALID';
          let reasonLabel = 'Siap diperbarui';
          if (r.status === 'MISMATCH') {
            status = 'MERGED_DUPLICATE';
            reasonLabel = 'Selisih nominal / status tidak sesuai';
          } else if (r.status === 'ERROR') {
            status = 'SKIPPED';
            reasonLabel = 'Data error / kontrak atau anggota tidak ditemukan';
          }
          return {
            excelRowNumber: idx + 2,
            data: {
              nrp: r.nrp || '',
              nama: r.nama || '',
              nomor_rekening: r.nomor_rekening || '',
              periode: r.periode || '',
              jenis_tagihan: r.jenis_tagihan || '',
              nominal_lama: r.nominal_lama,
              nominal_baru: r.nominal_baru,
            },
            status,
            reasonCode: r.status,
            reasonLabel,
          };
        }),
      });
    } catch (err: any) {
      setErrorMsg('Gagal mengekspor Excel bertanda: ' + (err?.message || 'Terjadi kesalahan'));
    } finally {
      setIsExportingAnalysis(false);
    }
  };

  const isPokokTagihan = (tag: string) => {
    const t = (tag || '').trim().toUpperCase();
    return t === 'POKOK' || t === 'SP';
  };

  const totalCollected = results.reduce((sum, r) => sum + r.nominal_baru, 0);
  const validRows = results.filter(r => r.status === 'READY').length;
  const pokokRowsCount = results.filter(r => r.status === 'READY' && isPokokTagihan(r.jenis_tagihan)).length;

  const totalPages = Math.ceil(results.length / itemsPerPage);
  const paginatedResults = results.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  return (
    <AdminLayout>
      <div className="max-w-6xl mx-auto space-y-6">
        <div>
          <div className="flex items-center gap-2 text-label-md font-label-md text-on-surface-variant mb-2">
              <span className="font-title-sm text-primary">SIMKOP</span>
              <span className="text-outline-variant">/</span>
              <span>Simpan Pinjam</span>
              <span className="text-outline-variant">/</span>
              <span className="text-on-surface font-title-sm">Update Massal Bulanan</span>
          </div>
          <h1 className="text-title-lg font-title-lg text-primary">Update Massal Bulanan</h1>
          <p className="text-body-md text-on-surface-variant">
            Gunakan fitur ini untuk memutakhirkan pembayaran simpanan atau angsuran pinjaman anggota secara massal via Excel (.xlsx).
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

        <div className="p-6 rounded-2xl bg-surface-container-lowest border border-outline-variant/30 space-y-6 shadow-sm">
          <div className="flex flex-wrap gap-4 items-end">
            <div className="space-y-1">
              <label className="text-label-sm font-label-sm text-on-surface-variant">Jenis Update</label>
              <select 
                value={updateType} 
                onChange={(e) => setUpdateType(e.target.value as 'savings' | 'loans')}
                className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-4 py-2 text-on-surface"
              >
                <option value="savings">Update Simpanan Bulanan</option>
                <option value="loans">Update Angsuran Pinjaman</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-label-sm font-label-sm text-on-surface-variant">Bulan</label>
              <select 
                value={month} 
                onChange={(e) => setMonth(parseInt(e.target.value))}
                className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-4 py-2 text-on-surface"
              >
                {Array.from({ length: 12 }).map((_, i) => (
                  <option key={i+1} value={i+1}>{new Date(0, i).toLocaleString('id-ID', { month: 'long' })}</option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-label-sm font-label-sm text-on-surface-variant">Tahun</label>
              <input 
                type="number"
                value={year}
                onChange={(e) => setYear(parseInt(e.target.value))}
                className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-4 py-2 text-on-surface"
              />
            </div>
            
            <button
              onClick={handleDownloadTemplate}
              className="px-6 py-2 rounded-lg bg-emerald-600 text-white font-label-lg transition-colors hover:bg-emerald-700 flex items-center gap-2"
            >
              <span className="material-symbols-outlined">download</span>
              Unduh Template Terisi
            </button>
          </div>

          <div className="border-t border-outline-variant/30 pt-6 space-y-4">
            <h3 className="text-title-md font-title-md text-on-surface">Unggah File Pemutakhiran (.xlsx)</h3>
            <div className="flex gap-4 items-center">
              <input
                type="file"
                accept=".xlsx"
                onChange={handleFileChange}
                className="block w-full text-sm text-on-surface-variant
                  file:mr-4 file:py-2 file:px-4
                  file:rounded-lg file:border-0
                  file:text-sm file:font-semibold
                  file:bg-secondary-container file:text-on-secondary-container
                  hover:file:bg-secondary-container/80"
              />
              <button
                onClick={handleParse}
                disabled={!file || isParsing}
                className="px-6 py-2 rounded-lg bg-secondary text-on-secondary font-label-lg transition-colors hover:bg-secondary/90 disabled:opacity-50 whitespace-nowrap"
              >
                {isParsing ? 'Memproses...' : 'Review & Konfirmasi'}
              </button>
            </div>
          </div>
        </div>

        {results.length > 0 && (
          <div className="p-6 rounded-2xl bg-surface-container-lowest border border-outline-variant/30 space-y-6 shadow-sm">
            <div className="flex flex-wrap justify-between items-start gap-4">
              <div>
                <h3 className="text-title-md font-title-md text-on-surface">Modal Konfirmasi Pratinjau</h3>
                <div className="flex flex-wrap gap-4 sm:gap-6 mt-2 text-sm text-on-surface-variant">
                    <div>Total Baris: <span className="font-semibold text-on-surface">{results.length}</span></div>
                    <div>Baris Valid: <span className="font-semibold text-success">{validRows}</span></div>
                    {pokokRowsCount > 0 && (
                        <div className="flex items-center gap-1.5">
                            <span>Simpanan Pokok:</span>
                            <span className="font-semibold text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded text-xs border border-indigo-200 dark:border-indigo-800/50">
                                {pokokRowsCount} baris
                            </span>
                        </div>
                    )}
                    <div>Baris Error/Konflik: <span className="font-semibold text-error">{results.length - validRows}</span></div>
                    <div>Total Nominal: <span className="font-semibold text-primary">Rp {totalCollected.toLocaleString('id-ID')}</span></div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleExportMarkedAnalysis}
                  disabled={isConfirming || isExportingAnalysis}
                  data-testid="export-marked-batch-btn"
                  className={`px-4 py-2 rounded-lg border font-label-lg transition-colors inline-flex items-center gap-2 disabled:opacity-50 ${
                    results.length - validRows > 0
                      ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                      : 'bg-surface-container-low border-outline-variant text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px]">
                    {isExportingAnalysis ? 'refresh' : 'download'}
                  </span>
                  Export Excel Bertanda (.xlsx)
                </button>
                <button
                  onClick={async () => {
                    const confirmed = await showConfirm({
                      title: 'Batal Pemutakhiran',
                      message: 'Batal melakukan pemutakhiran?',
                      confirmText: 'Ya, Batalkan',
                      variant: 'danger',
                    });
                    if (confirmed) {
                      setResults([]);
                      setFile(null);
                    }
                  }}
                  disabled={isConfirming}
                  className="px-6 py-2 rounded-lg border border-outline-variant text-on-surface-variant font-label-lg transition-colors hover:bg-surface-container-high hover:text-on-surface disabled:opacity-50"
                >
                  Batal Konfirmasi
                </button>
                <button
                  onClick={handleConfirm}
                  disabled={isConfirming || validRows === 0}
                  className="px-6 py-2 rounded-lg bg-primary text-on-primary font-label-lg transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {isConfirming ? 'Mengeksekusi...' : 'Eksekusi Update Database'}
                </button>
              </div>
            </div>

            {isConfirming && saveProgress && saveProgress.total > 0 && (
              <div className="bg-primary/5 border border-primary/20 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-medium text-primary">
                  <span>
                    Mengimpor {saveProgress.processed.toLocaleString('id-ID')} / {saveProgress.total.toLocaleString('id-ID')} data ({Math.min(100, Math.round((saveProgress.processed / Math.max(1, saveProgress.total)) * 100))}%)...
                  </span>
                  <span>
                    {Math.min(100, Math.round((saveProgress.processed / Math.max(1, saveProgress.total)) * 100))}%
                  </span>
                </div>
                <div className="w-full h-2 bg-surface-container-highest rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-200"
                    style={{
                      width: `${Math.min(100, Math.round((saveProgress.processed / Math.max(1, saveProgress.total)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-outline-variant/30 max-h-[60vh]">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-container-low text-on-surface-variant sticky top-0">
                  <tr>
                    <th className="px-4 py-3 font-medium">NRP</th>
                    <th className="px-4 py-3 font-medium">Nama</th>
                    <th className="px-4 py-3 font-medium">Periode</th>
                    <th className="px-4 py-3 font-medium">Jenis/Kontrak</th>
                    <th className="px-4 py-3 font-medium text-right">Nilai Lama</th>
                    <th className="px-4 py-3 font-medium text-right">Nilai Baru</th>
                    <th className="px-4 py-3 font-medium text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/20">
                  {paginatedResults.map((r, idx) => {
                    const isPokok = isPokokTagihan(r.jenis_tagihan);
                    return (
                      <tr
                        key={idx}
                        className={isPokok
                          ? "bg-indigo-50/40 hover:bg-indigo-50/70 dark:bg-indigo-950/20 dark:hover:bg-indigo-950/30 transition-colors"
                          : "hover:bg-surface-container-lowest/50 transition-colors"
                        }
                      >
                        <td className="px-4 py-3">{r.nrp}</td>
                        <td className="px-4 py-3">{r.nama}</td>
                        <td className="px-4 py-3">{r.periode}</td>
                        <td className="px-4 py-3">
                          {isPokok ? (
                            <div className="inline-flex items-center gap-1.5">
                              <span className="font-semibold text-indigo-700 dark:text-indigo-300">POKOK</span>
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-900/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-700">
                                Simpanan Pokok
                              </span>
                            </div>
                          ) : (
                            <span>{r.jenis_tagihan}</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">Rp {r.nominal_lama.toLocaleString('id-ID')}</td>
                        <td className="px-4 py-3 text-right font-medium text-primary">Rp {r.nominal_baru.toLocaleString('id-ID')}</td>
                        <td className="px-4 py-3 text-center">
                          <span className={`px-2 py-1 rounded-full text-[10px] font-bold tracking-wider ${
                              r.status === 'READY' ? 'bg-success/20 text-success' :
                              r.status === 'MISMATCH' ? 'bg-error/20 text-error' :
                              'bg-error text-on-error'
                          }`}>
                              {r.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-sm mt-4">
              <div className="flex items-center gap-2 text-on-surface-variant">
                <span>
                  Menampilkan {results.length === 0 ? 0 : (currentPage - 1) * itemsPerPage + 1}-
                  {Math.min(currentPage * itemsPerPage, results.length)} dari {results.length} baris
                </span>
                <select 
                  value={itemsPerPage}
                  onChange={(e) => {
                    setItemsPerPage(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="ml-2 bg-transparent border-none font-medium text-on-surface outline-none cursor-pointer focus:ring-0"
                >
                  <option value={10}>10 / halaman</option>
                  <option value={25}>25 / halaman</option>
                  <option value={50}>50 / halaman</option>
                  <option value={100}>100 / halaman</option>
                </select>
              </div>

              <div className="flex items-center gap-1">
                <button 
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  disabled={currentPage === 1}
                  className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Prev
                </button>
                <span className="text-sm font-medium px-2 text-on-surface">
                  {currentPage} / {totalPages || 1}
                </span>
                <button 
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  disabled={currentPage === totalPages || totalPages === 0}
                  className="px-3 py-1 text-sm bg-surface-container hover:bg-surface-container-high text-on-surface rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
