import React, { useState, useEffect, useRef } from 'react';
import {
  FileDown,
  Download,
  Upload,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle2,
  X,
  RefreshCw,
} from 'lucide-react';
import { getServerSyncVersions, type SyncMetadata } from '../../utils/masterSyncCache';
import { 
  getDepositTypes, 
  addDepositType, 
  updateDepositType, 
  deleteDepositType,
  bulkImportDepositTypes,
  getLoanTypes, 
  addLoanType, 
  updateLoanType, 
  deleteLoanType,
  bulkImportLoanTypes,
  DepositType,
  LoanType
} from '../../services/koperasiService';
import { clearTierCache } from '../../services/savingsRateService';
import { formatCurrency } from '../../utils/formatCurrency';
import {
  exportDepositTypesTemplate,
  exportDepositTypesToExcel,
  parseDepositTypesExcel,
  exportMarkedDepositTypesAnalysisExcel,
  type ParsedDepositTypesResult,
  type DepositTypeImportRowStatus,
} from '../../utils/depositTypesExcelHelper';
import {
  exportLoanTypesTemplate,
  exportLoanTypesToExcel,
  parseLoanTypesExcel,
  exportMarkedLoanTypesAnalysisExcel,
  type ParsedLoanTypesResult,
} from '../../utils/loanTypesExcelHelper';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { getSourceOrigin } from '../../utils/dataOrigin';
import { useFeedback } from '../../context/FeedbackContext';
import {
  inferDepositUsageMode,
  type DepositUsageMode,
} from '../../shared/engines/depositSummaryEngine';

export interface MasterSimpanPinjamLoadResult {
  depositTypes: DepositType[];
  loanTypes: LoanType[];
  depositSyncMeta: SyncMetadata | null;
  loanSyncMeta: SyncMetadata | null;
}

export async function loadMasterSimpanPinjamData(options?: {
  forceRefresh?: boolean;
}): Promise<MasterSimpanPinjamLoadResult> {
  const prefetchedVersions = await getServerSyncVersions([
    'deposit_types',
    'loan_types',
    'savings_rate_tiers',
  ]);
  let depositSyncMeta: SyncMetadata | null = null;
  let loanSyncMeta: SyncMetadata | null = null;

  const [depositTypes, loanTypes] = await Promise.all([
    getDepositTypes({
      forceRefresh: options?.forceRefresh,
      prefetchedVersions,
      onSyncMeta: (m) => {
        depositSyncMeta = m;
      },
    }),
    getLoanTypes({
      forceRefresh: options?.forceRefresh,
      prefetchedVersions,
      onSyncMeta: (m) => {
        loanSyncMeta = m;
      },
    }),
  ]);

  return {
    depositTypes,
    loanTypes,
    depositSyncMeta,
    loanSyncMeta,
  };
}

export interface ManajemenProdukSimpanPinjamProps {
  initialDepositTypes?: DepositType[];
  initialLoanTypes?: LoanType[];
  initialLoading?: boolean;
  initialSyncStatus?: SyncMetadata | null;
}

const getFrequencyLabel = (freq?: string): string => {
  const normalized = String(freq || '').toLowerCase();
  if (normalized === 'voluntary') return 'Ditambah Mandiri';
  if (normalized === 'monthly') return 'Bulanan';
  if (normalized === 'yearly') return 'Tahunan';
  if (normalized === 'one_time' || normalized === 'once') return 'Sekali di Awal';
  return freq || '-';
};

export interface DepositUsageModeMeta {
  mode: DepositUsageMode;
  label: string;
  badgeClass: string;
}

export function getUsageModeMeta(
  usageMode?: DepositUsageMode | string | null,
  code?: string | null
): DepositUsageModeMeta {
  const mode = inferDepositUsageMode(code, usageMode);
  switch (mode) {
    case 'KHUSUS_BELANJA_POS':
      return {
        mode,
        label: 'Khusus Belanja POS',
        badgeClass: 'bg-amber-50 text-amber-800 border border-amber-200',
      };
    case 'PENCAIRAN_MASSAL':
      return {
        mode,
        label: 'Pencairan Massal',
        badgeClass: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      };
    case 'TIDAK_DITARIK':
    default:
      return {
        mode: 'TIDAK_DITARIK',
        label: 'Tidak Ditarik',
        badgeClass: 'bg-slate-100 text-slate-700 border border-slate-200',
      };
  }
}

export default function ManajemenProdukSimpanPinjam({
  initialDepositTypes,
  initialLoanTypes,
  initialLoading,
  initialSyncStatus = null,
}: ManajemenProdukSimpanPinjamProps = {}) {
  const { showToast, showConfirm } = useFeedback();
  const [activeTab, setActiveTab] = useState<'simpanan' | 'pinjaman'>('simpanan');
  
  // Data States
  const [depositTypes, setDepositTypes] = useState<DepositType[]>(initialDepositTypes || []);
  const [loanTypes, setLoanTypes] = useState<LoanType[]>(initialLoanTypes || []);
  const [loading, setLoading] = useState(initialLoading ?? (initialDepositTypes === undefined));
  const [error, setError] = useState('');
  const [syncMetaByTab, setSyncMetaByTab] = useState<{
    deposit: SyncMetadata | null;
    loan: SyncMetadata | null;
  }>({
    deposit: initialSyncStatus ?? null,
    loan: initialSyncStatus ?? null,
  });
  const [isManualSyncing, setIsManualSyncing] = useState(false);
  
  // Modal States
  const [isDepositModalOpen, setDepositModalOpen] = useState(false);
  const [isLoanModalOpen, setLoanModalOpen] = useState(false);
  const [isImportDepositModalOpen, setImportDepositModalOpen] = useState(false);
  const [isImportLoanModalOpen, setImportLoanModalOpen] = useState(false);

  // Import Excel States (Simpanan)
  const [importFileName, setImportFileName] = useState('');
  const [importParseResult, setImportParseResult] = useState<ParsedDepositTypesResult | null>(null);
  const [importParsing, setImportParsing] = useState(false);
  const [importSubmitting, setImportSubmitting] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  // Import Excel States (Pinjaman)
  const [importLoanFileName, setImportLoanFileName] = useState('');
  const [importLoanParseResult, setImportLoanParseResult] = useState<ParsedLoanTypesResult | null>(null);
  const [importLoanParsing, setImportLoanParsing] = useState(false);
  const [importLoanSubmitting, setImportLoanSubmitting] = useState(false);
  const importLoanFileInputRef = useRef<HTMLInputElement | null>(null);
  
  // Form States
  const [depositForm, setDepositForm] = useState<Partial<DepositType>>({});
  const [usageModeTouched, setUsageModeTouched] = useState(false);
  const [loanForm, setLoanForm] = useState<Partial<LoanType>>({});

  useEffect(() => {
    if (initialDepositTypes === undefined && initialLoanTypes === undefined) {
      fetchData();
    }
  }, []);

  const fetchData = async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsManualSyncing(true);
    } else if (depositTypes.length === 0 && loanTypes.length === 0) {
      setLoading(true);
    }
    setError('');
    try {
      const res = await loadMasterSimpanPinjamData({ forceRefresh });
      setDepositTypes(res.depositTypes);
      setLoanTypes(res.loanTypes);
      setSyncMetaByTab({
        deposit: res.depositSyncMeta,
        loan: res.loanSyncMeta,
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
      setIsManualSyncing(false);
    }
  };

  const activeSyncMeta =
    activeTab === 'pinjaman'
      ? (syncMetaByTab.loan ?? syncMetaByTab.deposit)
      : (syncMetaByTab.deposit ?? syncMetaByTab.loan);

  // Deposit Handlers
  const openDepositModal = (type?: DepositType) => {
    setUsageModeTouched(false);
    if (type) {
      const resolvedMode = inferDepositUsageMode(type.code, type.usage_mode);
      setDepositForm({
        ...type,
        usage_mode: resolvedMode,
      });
    } else {
      const defaultMode = inferDepositUsageMode('');
      setDepositForm({
        frequency_type: 'monthly',
        default_amount: 0,
        usage_mode: defaultMode,
        can_be_withdrawn: defaultMode === 'PENCAIRAN_MASSAL',
        is_active: true,
      });
    }
    setDepositModalOpen(true);
  };

  const handleSaveDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const trimmedCode = String(depositForm.code || '').trim();
      const resolvedUsageMode = inferDepositUsageMode(trimmedCode, depositForm.usage_mode);
      const payload: Omit<DepositType, 'id'> = {
        code: trimmedCode,
        name: String(depositForm.name || '').trim(),
        frequency_type: depositForm.frequency_type || 'monthly',
        default_amount: Number(depositForm.default_amount || 0),
        usage_mode: resolvedUsageMode,
        can_be_withdrawn:
          resolvedUsageMode === 'KHUSUS_BELANJA_POS'
            ? false
            : Boolean(depositForm.can_be_withdrawn),
        is_active: depositForm.is_active !== false,
      };
      if (depositForm.id) {
        await updateDepositType(depositForm.id, payload);
        showToast('Jenis simpanan berhasil diperbarui', 'success');
      } else {
        await addDepositType(payload);
        showToast('Jenis simpanan berhasil ditambahkan', 'success');
      }
      clearTierCache();
      setDepositModalOpen(false);
      await fetchData(true);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan jenis simpanan', 'error');
    }
  };

  const handleDeleteDeposit = async (id: string) => {
    const confirmed = await showConfirm({
      title: 'Hapus Jenis Simpanan',
      message: 'Yakin ingin menghapus jenis simpanan ini?',
      confirmText: 'Hapus',
      variant: 'danger',
    });
    if (confirmed) {
      try {
        await deleteDepositType(id);
        showToast('Jenis simpanan berhasil dihapus', 'success');
        await fetchData(true);
      } catch (err: any) {
        showToast(err.message || 'Gagal menghapus jenis simpanan', 'error');
      }
    }
  };

  // Excel Template, Export & Import Handlers
  const handleDownloadDepositTemplate = async () => {
    try {
      await exportDepositTypesTemplate();
      showToast('Template Jenis Simpanan (.xlsx) berhasil diunduh', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh template Excel', 'error');
    }
  };

  const handleExportDepositExcel = async () => {
    if (depositTypes.length === 0) return;
    try {
      await exportDepositTypesToExcel(depositTypes);
      showToast('Data Jenis Simpanan (.xlsx) berhasil diekspor', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengekspor data ke Excel', 'error');
    }
  };

  const openImportDepositModal = () => {
    setImportFileName('');
    setImportParseResult(null);
    setImportParsing(false);
    setImportSubmitting(false);
    setImportDepositModalOpen(true);
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportParsing(true);
    try {
      const parsed = await parseDepositTypesExcel(file, depositTypes);
      setImportFileName(file.name);
      setImportParseResult(parsed);
    } catch (err: any) {
      setImportFileName('');
      setImportParseResult(null);
      showToast(err?.message || 'Gagal membaca file Excel Jenis Simpanan', 'error');
    } finally {
      setImportParsing(false);
    }
  };

  const handleExecuteDepositImport = async () => {
    if (!importParseResult || importParseResult.validToImportRows.length === 0) return;

    setImportSubmitting(true);
    try {
      const payload = importParseResult.validToImportRows.map((row) => ({
        code: row.code,
        name: row.name,
        frequency_type: row.frequency_type,
        default_amount: row.default_amount,
        can_be_withdrawn: row.can_be_withdrawn,
        usage_mode: row.usage_mode,
        is_active: row.is_active,
      }));
      const res = await bulkImportDepositTypes(payload);
      showToast(
        `Impor selesai: ${res.imported} baru, ${res.updated} diperbarui, ${res.skipped} dilewati.`,
        'success'
      );
      setImportDepositModalOpen(false);
      setImportParseResult(null);
      setImportFileName('');
      await fetchData(true);
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengimpor data Jenis Simpanan', 'error');
    } finally {
      setImportSubmitting(false);
    }
  };

  const renderImportStatusBadge = (status: DepositTypeImportRowStatus) => {
    if (status === 'NEW') {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
          Baru
        </span>
      );
    }
    if (status === 'UPDATE') {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-50 text-blue-700 border border-blue-200">
          Perbarui
        </span>
      );
    }
    if (status === 'UNCHANGED') {
      return (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
          Tidak Berubah
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200">
        Error
      </span>
    );
  };

  // Loan Handlers
  const openLoanModal = (type?: LoanType) => {
    if (type) {
      setLoanForm({
        ...type,
        financing_scheme: type.financing_scheme || 'CASH_ZERO_INTEREST',
        default_markup_percent: type.default_markup_percent ?? 0,
      });
    } else {
      setLoanForm({
        max_duration_months: 12,
        is_active: true,
        financing_scheme: 'CASH_ZERO_INTEREST',
        default_markup_percent: 0,
      });
    }
    setLoanModalOpen(true);
  };

  const handleSaveLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const scheme = loanForm.financing_scheme || 'CASH_ZERO_INTEREST';
      const payload: Omit<LoanType, 'id'> = {
        code: String(loanForm.code || '').trim(),
        name: String(loanForm.name || '').trim(),
        max_duration_months: Number(loanForm.max_duration_months || 12),
        is_active: loanForm.is_active !== false,
        financing_scheme: scheme,
        default_markup_percent:
          scheme === 'GOODS_MARKUP' ? Math.max(0, Number(loanForm.default_markup_percent || 0)) : 0,
        interest_rate: 0,
      };
      if (loanForm.id) {
        await updateLoanType(loanForm.id, payload);
        showToast('Jenis pinjaman berhasil diperbarui', 'success');
      } else {
        await addLoanType(payload);
        showToast('Jenis pinjaman berhasil ditambahkan', 'success');
      }
      setLoanModalOpen(false);
      await fetchData(true);
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan jenis pinjaman', 'error');
    }
  };

  const handleDeleteLoan = async (id: string) => {
    const targetLoanType = loanTypes.find((t) => t.id === id);
    const confirmed = await showConfirm({
      title: 'Hapus Jenis Pinjaman',
      message: targetLoanType
        ? `Yakin ingin menghapus jenis pinjaman "${targetLoanType.name} (${targetLoanType.code})"?`
        : 'Yakin ingin menghapus jenis pinjaman ini?',
      confirmText: 'Hapus',
      variant: 'danger',
    });
    if (!confirmed) return;

    try {
      await deleteLoanType(id);
      showToast('Jenis pinjaman berhasil dihapus', 'success');
      await fetchData(true);
    } catch (err: any) {
      const errMessage = err?.message || 'Gagal menghapus jenis pinjaman';
      const isInUseConflict =
        err?.code === 'LOAN_TYPE_IN_USE' ||
        err?.status === 409 ||
        /NONAKTIF|LOAN_TYPE_IN_USE/i.test(String(errMessage));

      if (!isInUseConflict) {
        showToast(errMessage, 'error');
        return;
      }

      showToast(errMessage, 'warning', 6000);

      if (targetLoanType && targetLoanType.is_active !== false) {
        const shouldDeactivate = await showConfirm({
          title: 'Jenis Pinjaman Sudah Dipakai Kontrak',
          message: `${errMessage}\n\nUbah status "${targetLoanType.name} (${targetLoanType.code})" menjadi NONAKTIF sekarang?`,
          confirmText: 'Ubah ke Nonaktif',
          cancelText: 'Tutup',
          variant: 'primary',
        });

        if (shouldDeactivate) {
          try {
            await updateLoanType(targetLoanType.id, { is_active: false });
            showToast(
              `Status jenis pinjaman "${targetLoanType.name}" berhasil diubah menjadi Nonaktif.`,
              'success'
            );
            await fetchData(true);
          } catch (deactivateErr: any) {
            showToast(
              deactivateErr?.message || 'Gagal mengubah status jenis pinjaman menjadi Nonaktif',
              'error'
            );
          }
        }
      }
    }
  };

  // Loan Excel Template, Export & Import Handlers
  const handleDownloadLoanTemplate = async () => {
    try {
      await exportLoanTypesTemplate();
      showToast('Template Jenis Pinjaman (.xlsx) berhasil diunduh', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh template Excel', 'error');
    }
  };

  const handleExportLoanExcel = async () => {
    if (loanTypes.length === 0) return;
    try {
      await exportLoanTypesToExcel(loanTypes);
      showToast('Data Jenis Pinjaman (.xlsx) berhasil diekspor', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengekspor data ke Excel', 'error');
    }
  };

  const openImportLoanModal = () => {
    setImportLoanFileName('');
    setImportLoanParseResult(null);
    setImportLoanParsing(false);
    setImportLoanSubmitting(false);
    setImportLoanModalOpen(true);
  };

  const handleImportLoanFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportLoanParsing(true);
    try {
      const parsed = await parseLoanTypesExcel(file, loanTypes);
      setImportLoanFileName(file.name);
      setImportLoanParseResult(parsed);
    } catch (err: any) {
      setImportLoanFileName('');
      setImportLoanParseResult(null);
      showToast(err?.message || 'Gagal membaca file Excel Jenis Pinjaman', 'error');
    } finally {
      setImportLoanParsing(false);
    }
  };

  const handleExecuteLoanImport = async () => {
    if (!importLoanParseResult || importLoanParseResult.validToImportRows.length === 0) return;

    setImportLoanSubmitting(true);
    try {
      const payload = importLoanParseResult.validToImportRows.map((row) => ({
        code: row.code,
        name: row.name,
        financing_scheme: row.financing_scheme,
        max_duration_months: row.max_duration_months,
        default_markup_percent: row.default_markup_percent,
        is_active: row.is_active,
      }));
      const res = await bulkImportLoanTypes(payload);
      showToast(
        `Impor selesai: ${res.imported} baru, ${res.updated} diperbarui, ${res.skipped} dilewati.`,
        'success'
      );
      setImportLoanModalOpen(false);
      setImportLoanParseResult(null);
      setImportLoanFileName('');
      await fetchData(true);
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengimpor data Jenis Pinjaman', 'error');
    } finally {
      setImportLoanSubmitting(false);
    }
  };

  if (loading) {
    return <div className="flex justify-center items-center h-64"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div></div>;
  }

  return (
    <AdminLayout>
      <DataOriginScope origin={getSourceOrigin('deposit_types', 'INDEXEDDB_CACHE')}>
      <div className="space-y-6 max-w-6xl mx-auto">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-display-sm font-display-sm text-primary">Master Produk Simpan Pinjam</h1>
            <p className="text-body-lg text-on-surface-variant">Konfigurasi jenis simpanan dan pinjaman dinamis untuk anggota koperasi.</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeSyncMeta && (
              <span
                data-testid="sync-status-badge"
                title={`Terakhir sinkron: ${activeSyncMeta.syncedAt}`}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border ${
                  activeSyncMeta.source === 'cache'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-sky-50 text-sky-700 border-sky-200'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    activeSyncMeta.source === 'cache' ? 'bg-emerald-500' : 'bg-sky-500'
                  }`}
                />
                {activeSyncMeta.source === 'cache'
                  ? `Cache Lokal v${activeSyncMeta.version}`
                  : `Tersinkron Online v${activeSyncMeta.version}`}
              </span>
            )}

            <button
              type="button"
              data-testid="manual-resync-button"
              onClick={() => void fetchData(true)}
              disabled={loading || isManualSyncing}
              title="Sinkronkan ulang jenis simpanan dan pinjaman dari server"
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-outline-variant/40 bg-surface-container-low text-on-surface hover:bg-surface-container text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 shrink-0 ${isManualSyncing ? 'animate-spin' : ''}`}
              />
              <span>Sinkronkan Ulang</span>
            </button>
          </div>
        </div>

      {error && (
        <div className="bg-error-container text-on-error-container p-4 rounded-xl text-body-md font-medium">
          {error}
        </div>
      )}

      {/* TABS */}
      <div className="flex gap-4 border-b border-outline-variant/30 pb-2">
        <button 
          onClick={() => setActiveTab('simpanan')}
          className={`flex items-center gap-2 px-6 py-3 rounded-t-lg font-title-sm transition-colors relative ${activeTab === 'simpanan' ? 'text-primary' : 'text-on-surface-variant hover:bg-surface-container-low'}`}
        >
          <span className="material-symbols-outlined">account_balance_wallet</span>
          Jenis Simpanan
          {activeTab === 'simpanan' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-t-full"></div>}
        </button>
        <button 
          onClick={() => setActiveTab('pinjaman')}
          className={`flex items-center gap-2 px-6 py-3 rounded-t-lg font-title-sm transition-colors relative ${activeTab === 'pinjaman' ? 'text-primary' : 'text-on-surface-variant hover:bg-surface-container-low'}`}
        >
          <span className="material-symbols-outlined">credit_card</span>
          Jenis Pinjaman
          {activeTab === 'pinjaman' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-t-full"></div>}
        </button>
      </div>

      {/* TAB CONTENT: SIMPANAN */}
      {activeTab === 'simpanan' && (
        <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm border border-outline-variant/20">
          <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-6">
            <h2 className="text-title-lg font-title-lg text-on-surface">Daftar Jenis Simpanan</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportDepositExcel}
                disabled={depositTypes.length === 0}
                title={
                  depositTypes.length === 0
                    ? 'Belum ada data jenis simpanan untuk diekspor'
                    : 'Ekspor data jenis simpanan ke Excel (.xlsx)'
                }
                className="px-4 py-2.5 rounded-xl font-label-lg flex items-center gap-2 border border-outline-variant/40 bg-surface-container-low text-on-surface hover:bg-surface-container disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Download className="w-4 h-4" />
                Ekspor Excel
              </button>
              <button
                type="button"
                onClick={openImportDepositModal}
                className="px-4 py-2.5 rounded-xl font-label-lg flex items-center gap-2 border border-primary/30 bg-primary-container/40 text-primary hover:bg-primary-container/70 transition-colors"
              >
                <Upload className="w-4 h-4" />
                Import Excel
              </button>
              <button
                type="button"
                onClick={() => openDepositModal()}
                className="bg-primary text-on-primary hover:bg-primary/90 px-5 py-2.5 rounded-xl font-label-lg flex items-center gap-2 transition-colors shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">add</span>
                Tambah Simpanan
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-outline-variant/20">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-low text-on-surface font-title-sm">
                  <th className="p-4 border-b border-outline-variant/20">Kode</th>
                  <th className="p-4 border-b border-outline-variant/20">Nama</th>
                  <th className="p-4 border-b border-outline-variant/20">Frekuensi</th>
                  <th className="p-4 border-b border-outline-variant/20">Default Jumlah</th>
                  <th className="p-4 border-b border-outline-variant/20">Mode Penggunaan</th>
                  <th className="p-4 border-b border-outline-variant/20">Bisa Ditarik?</th>
                  <th className="p-4 border-b border-outline-variant/20">Status</th>
                  <th className="p-4 border-b border-outline-variant/20 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {depositTypes.map(type => {
                  const displayAmount = type.effective_amount ?? type.default_amount ?? 0;
                  const isTierSynced = Boolean(
                    type.rate_source === 'tier' ||
                    (type.effective_amount !== undefined && type.effective_amount !== type.default_amount)
                  );
                  const usageMeta = getUsageModeMeta(type.usage_mode, type.code);

                  return (
                    <tr key={type.id} className="hover:bg-surface-container-lowest transition-colors border-b border-outline-variant/10">
                      <td className="p-4 text-body-md font-medium">{type.code}</td>
                      <td className="p-4 text-body-md">{type.name}</td>
                      <td className="p-4 text-body-md">
                        {String(type.frequency_type || '').toLowerCase() === 'voluntary' ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200">
                            Ditambah Mandiri
                          </span>
                        ) : (
                          <span>{getFrequencyLabel(type.frequency_type)}</span>
                        )}
                      </td>
                      <td className="p-4 text-body-md">
                        <div>{formatCurrency(displayAmount)}</div>
                        {isTierSynced ? (
                          <span className="text-[10px] text-emerald-600 font-medium flex items-center gap-1 mt-0.5">
                            * Sinkron Tarif Bertingkat Aktif
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500 font-medium flex items-center gap-1 mt-0.5">
                            Default Master Produk
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-body-md">
                        <span
                          data-testid={`usage-mode-badge-${type.code}`}
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${usageMeta.badgeClass}`}
                        >
                          {usageMeta.label}
                        </span>
                      </td>
                      <td className="p-4 text-body-md">
                        {type.can_be_withdrawn ? <span className="text-primary font-medium">Ya</span> : <span className="text-error font-medium">Tidak</span>}
                      </td>
                      <td className="p-4 text-body-md">
                        {type.is_active ? <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-label-sm">Aktif</span> : <span className="px-2.5 py-1 rounded-full bg-surface-variant text-on-surface-variant text-label-sm">Non-Aktif</span>}
                      </td>
                      <td className="p-4 text-right space-x-2">
                        <button onClick={() => openDepositModal(type)} className="p-2 text-primary hover:bg-primary-container rounded-lg transition-colors">
                          <span className="material-symbols-outlined text-[20px]">edit</span>
                        </button>
                        <button onClick={() => handleDeleteDeposit(type.id)} className="p-2 text-error hover:bg-error-container rounded-lg transition-colors">
                          <span className="material-symbols-outlined text-[20px]">delete</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {depositTypes.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-on-surface-variant text-body-md">Belum ada data jenis simpanan.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB CONTENT: PINJAMAN */}
      {activeTab === 'pinjaman' && (
        <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm border border-outline-variant/20">
          <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-6">
            <h2 className="text-title-lg font-title-lg text-on-surface">Daftar Jenis Pinjaman</h2>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportLoanExcel}
                disabled={loanTypes.length === 0}
                title={
                  loanTypes.length === 0
                    ? 'Belum ada data jenis pinjaman untuk diekspor'
                    : 'Ekspor data jenis pinjaman ke Excel (.xlsx)'
                }
                className="px-4 py-2.5 rounded-xl font-label-lg flex items-center gap-2 border border-outline-variant/40 bg-surface-container-low text-on-surface hover:bg-surface-container disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <Download className="w-4 h-4" />
                Ekspor Excel
              </button>
              <button
                type="button"
                onClick={openImportLoanModal}
                className="px-4 py-2.5 rounded-xl font-label-lg flex items-center gap-2 border border-primary/30 bg-primary-container/40 text-primary hover:bg-primary-container/70 transition-colors"
              >
                <Upload className="w-4 h-4" />
                Import Excel
              </button>
              <button
                type="button"
                onClick={() => openLoanModal()}
                className="bg-primary text-on-primary hover:bg-primary/90 px-5 py-2.5 rounded-xl font-label-lg flex items-center gap-2 transition-colors shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">add</span>
                Tambah Pinjaman
              </button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-outline-variant/20">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-container-low text-on-surface font-title-sm">
                  <th className="p-4 border-b border-outline-variant/20">Kode</th>
                  <th className="p-4 border-b border-outline-variant/20">Nama</th>
                  <th className="p-4 border-b border-outline-variant/20">Skema</th>
                  <th className="p-4 border-b border-outline-variant/20">Max Tenor (Bulan)</th>
                  <th className="p-4 border-b border-outline-variant/20">Status</th>
                  <th className="p-4 border-b border-outline-variant/20 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody>
                {loanTypes.map(type => {
                  const isGoods =
                    type.financing_scheme === 'GOODS_MARKUP' ||
                    String(type.code || '').toUpperCase() === 'PEMBIAYAAN_BARANG';
                  return (
                  <tr key={type.id} className="hover:bg-surface-container-lowest transition-colors border-b border-outline-variant/10">
                    <td className="p-4 text-body-md font-medium">{type.code}</td>
                    <td className="p-4 text-body-md">{type.name}</td>
                    <td className="p-4 text-body-md">
                      {isGoods ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-xs font-semibold">
                          Pembiayaan Barang (Markup{Number(type.default_markup_percent || 0) > 0 ? ` ${type.default_markup_percent}%` : ''})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-semibold">
                          Tunai 0% Bunga
                        </span>
                      )}
                    </td>
                    <td className="p-4 text-body-md">{type.max_duration_months} Bulan</td>
                    <td className="p-4 text-body-md">
                      {type.is_active ? <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-label-sm">Aktif</span> : <span className="px-2.5 py-1 rounded-full bg-surface-variant text-on-surface-variant text-label-sm">Non-Aktif</span>}
                    </td>
                    <td className="p-4 text-right space-x-2">
                      <button onClick={() => openLoanModal(type)} className="p-2 text-primary hover:bg-primary-container rounded-lg transition-colors">
                        <span className="material-symbols-outlined text-[20px]">edit</span>
                      </button>
                      <button onClick={() => handleDeleteLoan(type.id)} className="p-2 text-error hover:bg-error-container rounded-lg transition-colors">
                        <span className="material-symbols-outlined text-[20px]">delete</span>
                      </button>
                    </td>
                  </tr>
                  );
                })}
                {loanTypes.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-on-surface-variant text-body-md">Belum ada data jenis pinjaman.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* IMPORT DEPOSIT TYPES MODAL */}
      {isImportDepositModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest rounded-2xl w-full max-w-5xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/20 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary-container/60 text-primary flex items-center justify-center">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-title-lg font-title-lg text-on-surface">
                    Import Jenis Simpanan (.xlsx)
                  </h3>
                  <p className="text-body-sm text-on-surface-variant">
                    Unggah file template atau file hasil ekspor Excel untuk menambah/memperbarui master jenis simpanan.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportDepositModalOpen(false)}
                className="text-on-surface-variant hover:bg-surface-container-low p-2 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-5">
              <input
                ref={importFileInputRef}
                type="file"
                accept=".xlsx,.xls"
                onChange={handleImportFileChange}
                className="hidden"
              />

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl border border-dashed border-outline-variant bg-surface-container-low/50">
                <div className="space-y-1">
                  <p className="text-label-lg font-medium text-on-surface">
                    {importFileName ? `File terpilih: ${importFileName}` : 'Pilih file Excel (.xlsx)'}
                  </p>
                  <p className="text-body-sm text-on-surface-variant">
                    Kolom wajib: <code className="text-xs bg-surface-container px-1.5 py-0.5 rounded">kode, nama, frekuensi, default_jumlah, bisa_ditarik, status</code>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadDepositTemplate}
                    className="px-3.5 py-2 rounded-xl text-label-md border border-outline-variant/40 bg-surface-container-lowest text-on-surface hover:bg-surface-container flex items-center gap-1.5 transition-colors"
                  >
                    <FileDown className="w-4 h-4" />
                    Unduh Template (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => importFileInputRef.current?.click()}
                    disabled={importParsing}
                    className="px-4 py-2 rounded-xl text-label-md bg-primary text-on-primary hover:bg-primary/90 flex items-center gap-1.5 transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    {importParsing
                      ? 'Membaca...'
                      : importFileName
                        ? 'Ganti File'
                        : 'Pilih File Excel'}
                  </button>
                </div>
              </div>

              {importParseResult && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div className="p-3 rounded-xl border border-outline-variant/20 bg-surface-container-low/40">
                      <p className="text-xs text-on-surface-variant">Total Baris</p>
                      <p className="text-title-md font-bold text-on-surface">{importParseResult.summary.total}</p>
                    </div>
                    <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/60">
                      <p className="text-xs text-emerald-700">Baru</p>
                      <p className="text-title-md font-bold text-emerald-800">{importParseResult.summary.newCount}</p>
                    </div>
                    <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/60">
                      <p className="text-xs text-blue-700">Diperbarui</p>
                      <p className="text-title-md font-bold text-blue-800">{importParseResult.summary.updateCount}</p>
                    </div>
                    <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
                      <p className="text-xs text-slate-600">Tidak Berubah</p>
                      <p className="text-title-md font-bold text-slate-700">{importParseResult.summary.unchangedCount}</p>
                    </div>
                    <div className="p-3 rounded-xl border border-rose-200 bg-rose-50/60">
                      <p className="text-xs text-rose-700">Error / Dilewati</p>
                      <p className="text-title-md font-bold text-rose-800">{importParseResult.summary.invalidCount}</p>
                    </div>
                  </div>

                  {importParseResult.summary.invalidCount > 0 && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                      <div className="flex items-center gap-2 text-body-sm">
                        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                        <span>
                          Terdapat {importParseResult.summary.invalidCount} baris tidak valid yang akan dilewati saat impor.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => exportMarkedDepositTypesAnalysisExcel(importParseResult.rows)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 flex items-center gap-1.5 shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export Excel Bertanda (.xlsx)
                      </button>
                    </div>
                  )}

                  {importParseResult.summary.newCount + importParseResult.summary.updateCount === 0 &&
                    importParseResult.summary.unchangedCount > 0 &&
                    importParseResult.summary.invalidCount === 0 && (
                      <div className="flex items-center gap-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-body-sm">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                        <span>
                          Semua baris identik dengan data saat ini (0 perubahan, 0 penulisan D1).
                        </span>
                      </div>
                    )}

                  <div className="overflow-x-auto rounded-xl border border-outline-variant/20 max-h-80">
                    <table className="w-full text-left border-collapse text-body-sm">
                      <thead className="sticky top-0 bg-surface-container-low text-on-surface font-title-sm z-10">
                        <tr>
                          <th className="p-3 border-b border-outline-variant/20">Baris</th>
                          <th className="p-3 border-b border-outline-variant/20">Kode</th>
                          <th className="p-3 border-b border-outline-variant/20">Nama</th>
                          <th className="p-3 border-b border-outline-variant/20">Frekuensi</th>
                          <th className="p-3 border-b border-outline-variant/20 text-right">Default Jumlah</th>
                          <th className="p-3 border-b border-outline-variant/20">Bisa Ditarik?</th>
                          <th className="p-3 border-b border-outline-variant/20">Status</th>
                          <th className="p-3 border-b border-outline-variant/20">Status Impor</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importParseResult.rows.map((row) => (
                          <tr
                            key={`${row.excelRowNumber}-${row.code}`}
                            className={`border-b border-outline-variant/10 ${
                              row.status === 'INVALID' ? 'bg-rose-50/40' : ''
                            }`}
                          >
                            <td className="p-3 text-on-surface-variant">{row.excelRowNumber}</td>
                            <td className="p-3 font-medium">{row.code || '-'}</td>
                            <td className="p-3">{row.name || '-'}</td>
                            <td className="p-3">{getFrequencyLabel(row.frequency_type)}</td>
                            <td className="p-3 text-right">{formatCurrency(row.default_amount)}</td>
                            <td className="p-3">{row.can_be_withdrawn ? 'Ya' : 'Tidak'}</td>
                            <td className="p-3">{row.is_active ? 'Aktif' : 'Non-Aktif'}</td>
                            <td className="p-3">
                              <div className="flex flex-col gap-1">
                                <div>{renderImportStatusBadge(row.status)}</div>
                                {row.errorMessage && (
                                  <span className="text-xs text-rose-700">{row.errorMessage}</span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {importParseResult.rows.length === 0 && (
                          <tr>
                            <td colSpan={8} className="p-6 text-center text-on-surface-variant">
                              Tidak ada baris data yang ditemukan pada file Excel.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="p-6 border-t border-outline-variant/20 flex justify-between items-center gap-3">
              <span className="text-body-sm text-on-surface-variant">
                {importParseResult
                  ? `${importParseResult.validToImportRows.length} baris siap disimpan (${importParseResult.summary.unchangedCount} tidak berubah dilewati).`
                  : 'Unggah file Excel untuk melihat pratinjau.'}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setImportDepositModalOpen(false)}
                  className="px-5 py-2.5 text-on-surface hover:bg-surface-container-low rounded-xl font-label-lg transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleExecuteDepositImport}
                  disabled={
                    importSubmitting ||
                    !importParseResult ||
                    importParseResult.validToImportRows.length === 0
                  }
                  className="bg-primary text-on-primary hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed px-6 py-2.5 rounded-xl font-label-lg transition-colors shadow-sm"
                >
                  {importSubmitting
                    ? 'Menyimpan...'
                    : `Simpan & Impor (${importParseResult?.validToImportRows.length ?? 0} Baris)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* IMPORT LOAN TYPES MODAL */}
      {isImportLoanModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest rounded-2xl w-full max-w-5xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/20 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary-container/60 text-primary flex items-center justify-center">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-title-lg font-title-lg text-on-surface">
                    Import Jenis Pinjaman (.xlsx)
                  </h3>
                  <p className="text-body-sm text-on-surface-variant">
                    Unggah file template atau file hasil ekspor Excel untuk menambah/memperbarui master jenis pinjaman.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportLoanModalOpen(false)}
                className="text-on-surface-variant hover:bg-surface-container-low p-2 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-5">
              <input
                ref={importLoanFileInputRef}
                type="file"
                accept=".xlsx,.xls"
                onChange={handleImportLoanFileChange}
                className="hidden"
              />

              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 p-4 rounded-xl border border-dashed border-outline-variant bg-surface-container-low/50">
                <div className="space-y-1">
                  <p className="text-label-lg font-medium text-on-surface">
                    {importLoanFileName
                      ? `File terpilih: ${importLoanFileName}`
                      : 'Pilih file Excel (.xlsx)'}
                  </p>
                  <p className="text-body-sm text-on-surface-variant">
                    Kolom wajib:{' '}
                    <code className="text-xs bg-surface-container px-1.5 py-0.5 rounded">
                      kode, nama, skema_pembiayaan, tenor_maksimal, margin_persen, status
                    </code>
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadLoanTemplate}
                    className="px-3.5 py-2 rounded-xl text-label-md border border-outline-variant/40 bg-surface-container-lowest text-on-surface hover:bg-surface-container flex items-center gap-1.5 transition-colors"
                  >
                    <FileDown className="w-4 h-4" />
                    Unduh Template (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={() => importLoanFileInputRef.current?.click()}
                    disabled={importLoanParsing}
                    className="px-4 py-2 rounded-xl text-label-md bg-primary text-on-primary hover:bg-primary/90 flex items-center gap-1.5 transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    {importLoanParsing
                      ? 'Membaca...'
                      : importLoanFileName
                        ? 'Ganti File'
                        : 'Pilih File Excel'}
                  </button>
                </div>
              </div>

              {importLoanParseResult && (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div className="p-3 rounded-xl border border-outline-variant/20 bg-surface-container-low/40">
                      <p className="text-xs text-on-surface-variant">Total Baris</p>
                      <p className="text-title-md font-bold text-on-surface">
                        {importLoanParseResult.summary.total}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/60">
                      <p className="text-xs text-emerald-700">Baru</p>
                      <p className="text-title-md font-bold text-emerald-800">
                        {importLoanParseResult.summary.newCount}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/60">
                      <p className="text-xs text-blue-700">Diperbarui</p>
                      <p className="text-title-md font-bold text-blue-800">
                        {importLoanParseResult.summary.updateCount}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl border border-slate-200 bg-slate-50">
                      <p className="text-xs text-slate-600">Tidak Berubah</p>
                      <p className="text-title-md font-bold text-slate-700">
                        {importLoanParseResult.summary.unchangedCount}
                      </p>
                    </div>
                    <div className="p-3 rounded-xl border border-rose-200 bg-rose-50/60">
                      <p className="text-xs text-rose-700">Error / Dilewati</p>
                      <p className="text-title-md font-bold text-rose-800">
                        {importLoanParseResult.summary.invalidCount}
                      </p>
                    </div>
                  </div>

                  {importLoanParseResult.summary.invalidCount > 0 && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                      <div className="flex items-center gap-2 text-body-sm">
                        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
                        <span>
                          Terdapat {importLoanParseResult.summary.invalidCount} baris tidak valid yang akan dilewati saat impor.
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => exportMarkedLoanTypesAnalysisExcel(importLoanParseResult.rows)}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 flex items-center gap-1.5 shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export Excel Bertanda (.xlsx)
                      </button>
                    </div>
                  )}

                  {importLoanParseResult.summary.newCount + importLoanParseResult.summary.updateCount === 0 &&
                    importLoanParseResult.summary.unchangedCount > 0 &&
                    importLoanParseResult.summary.invalidCount === 0 && (
                      <div className="flex items-center gap-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-body-sm">
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                        <span>
                          Semua baris identik dengan data saat ini (0 perubahan, 0 penulisan D1).
                        </span>
                      </div>
                    )}

                  <div className="overflow-x-auto rounded-xl border border-outline-variant/20 max-h-80">
                    <table className="w-full text-left border-collapse text-body-sm">
                      <thead className="sticky top-0 bg-surface-container-low text-on-surface font-title-sm z-10">
                        <tr>
                          <th className="p-3 border-b border-outline-variant/20">Baris</th>
                          <th className="p-3 border-b border-outline-variant/20">Kode</th>
                          <th className="p-3 border-b border-outline-variant/20">Nama</th>
                          <th className="p-3 border-b border-outline-variant/20">Skema</th>
                          <th className="p-3 border-b border-outline-variant/20 text-right">Tenor Maks.</th>
                          <th className="p-3 border-b border-outline-variant/20 text-right">Margin</th>
                          <th className="p-3 border-b border-outline-variant/20">Status</th>
                          <th className="p-3 border-b border-outline-variant/20">Status Impor</th>
                        </tr>
                      </thead>
                      <tbody>
                        {importLoanParseResult.rows.map((row) => (
                          <tr
                            key={`${row.excelRowNumber}-${row.code}`}
                            className={`border-b border-outline-variant/10 ${
                              row.status === 'INVALID' ? 'bg-rose-50/40' : ''
                            }`}
                          >
                            <td className="p-3 text-on-surface-variant">{row.excelRowNumber}</td>
                            <td className="p-3 font-medium">{row.code || '-'}</td>
                            <td className="p-3">{row.name || '-'}</td>
                            <td className="p-3">
                              {row.financing_scheme === 'GOODS_MARKUP'
                                ? 'Pembiayaan Barang'
                                : 'Tunai 0% Bunga'}
                            </td>
                            <td className="p-3 text-right">{row.max_duration_months} Bulan</td>
                            <td className="p-3 text-right">{row.default_markup_percent}%</td>
                            <td className="p-3">{row.is_active ? 'Aktif' : 'Non-Aktif'}</td>
                            <td className="p-3">
                              <div className="flex flex-col gap-1">
                                <div>{renderImportStatusBadge(row.status)}</div>
                                {row.errorMessage && (
                                  <span className="text-xs text-rose-700">{row.errorMessage}</span>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                        {importLoanParseResult.rows.length === 0 && (
                          <tr>
                            <td colSpan={8} className="p-6 text-center text-on-surface-variant">
                              Tidak ada baris data yang ditemukan pada file Excel.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            <div className="p-6 border-t border-outline-variant/20 flex justify-between items-center gap-3">
              <span className="text-body-sm text-on-surface-variant">
                {importLoanParseResult
                  ? `${importLoanParseResult.validToImportRows.length} baris siap disimpan (${importLoanParseResult.summary.unchangedCount} tidak berubah dilewati).`
                  : 'Unggah file Excel untuk melihat pratinjau.'}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setImportLoanModalOpen(false)}
                  className="px-5 py-2.5 text-on-surface hover:bg-surface-container-low rounded-xl font-label-lg transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleExecuteLoanImport}
                  disabled={
                    importLoanSubmitting ||
                    !importLoanParseResult ||
                    importLoanParseResult.validToImportRows.length === 0
                  }
                  className="bg-primary text-on-primary hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed px-6 py-2.5 rounded-xl font-label-lg transition-colors shadow-sm"
                >
                  {importLoanSubmitting
                    ? 'Menyimpan...'
                    : `Simpan & Impor (${importLoanParseResult?.validToImportRows.length ?? 0} Baris)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* DEPOSIT MODAL */}
      {isDepositModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest rounded-2xl w-full max-w-md shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/20 flex justify-between items-center">
              <h3 className="text-title-lg font-title-lg text-on-surface">{depositForm.id ? 'Edit' : 'Tambah'} Jenis Simpanan</h3>
              <button onClick={() => setDepositModalOpen(false)} className="text-on-surface-variant hover:bg-surface-container-low p-2 rounded-full transition-colors">
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>
            <form onSubmit={handleSaveDeposit} className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Kode</label>
                <input
                  required
                  type="text"
                  value={depositForm.code || ''}
                  onChange={e => {
                    const nextCode = e.target.value;
                    if (!depositForm.id && !usageModeTouched) {
                      const inferredMode = inferDepositUsageMode(nextCode);
                      setDepositForm({
                        ...depositForm,
                        code: nextCode,
                        usage_mode: inferredMode,
                        can_be_withdrawn: inferredMode === 'PENCAIRAN_MASSAL',
                      });
                    } else {
                      setDepositForm({ ...depositForm, code: nextCode });
                    }
                  }}
                  className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                  placeholder="Misal: SP, SW, BELANJA, LEBARAN"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Nama Simpanan</label>
                <input required type="text" value={depositForm.name || ''} onChange={e => setDepositForm({...depositForm, name: e.target.value})} className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all" placeholder="Misal: Simpanan Pokok" />
              </div>
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Frekuensi</label>
                <select value={depositForm.frequency_type || 'monthly'} onChange={e => setDepositForm({...depositForm, frequency_type: e.target.value as any})} className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all">
                  <option value="monthly">Bulanan (Monthly)</option>
                  <option value="yearly">Tahunan (Yearly)</option>
                  <option value="one_time">Sekali di Awal (One_time)</option>
                  <option value="voluntary">Ditambah Mandiri (Tanpa Ditagih)</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">
                  Default Jumlah (Rp) {String(depositForm.frequency_type || '').toLowerCase() === 'voluntary' && <span className="text-xs text-slate-500 font-normal">(Opsional)</span>}
                </label>
                <input
                  required={String(depositForm.frequency_type || '').toLowerCase() !== 'voluntary'}
                  type="number"
                  min="0"
                  value={depositForm.default_amount ?? 0}
                  onChange={e => setDepositForm({...depositForm, default_amount: Number(e.target.value)})}
                  className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                />
                {String(depositForm.frequency_type || '').toLowerCase() === 'voluntary' && (
                  <p className="text-xs text-indigo-600 font-medium">
                    Produk Ditambah Mandiri tidak ditagihkan berkala; default jumlah dapat diisi 0.
                  </p>
                )}
                {depositForm.effective_amount !== undefined && depositForm.effective_amount !== depositForm.default_amount && (
                  <p className="text-xs text-emerald-600 font-medium">
                    * Tarif efektif aktif: {formatCurrency(depositForm.effective_amount)} (Sinkron Tarif Bertingkat)
                  </p>
                )}
              </div>
              <div className="space-y-1.5">
                <label htmlFor="deposit-usage-mode" className="text-label-md font-label-md text-on-surface">Mode Penggunaan</label>
                <select
                  id="deposit-usage-mode"
                  value={inferDepositUsageMode(depositForm.code, depositForm.usage_mode)}
                  onChange={e => {
                    const nextMode = e.target.value as DepositUsageMode;
                    setUsageModeTouched(true);
                    setDepositForm({
                      ...depositForm,
                      usage_mode: nextMode,
                      can_be_withdrawn: nextMode === 'PENCAIRAN_MASSAL',
                    });
                  }}
                  className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                >
                  <option value="TIDAK_DITARIK">Tidak Ditarik (Simpanan Pokok / Wajib)</option>
                  <option value="KHUSUS_BELANJA_POS">Khusus Belanja POS</option>
                  <option value="PENCAIRAN_MASSAL">Pencairan Massal (Simpanan Lebaran)</option>
                </select>
                {inferDepositUsageMode(depositForm.code, depositForm.usage_mode) === 'KHUSUS_BELANJA_POS' && (
                  <p className="text-xs text-amber-700 font-medium">
                    Saldo hanya dapat dibelanjakan di kasir POS dan tidak bisa ditarik tunai reguler.
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3 pt-2">
                <input
                  type="checkbox"
                  id="can_be_withdrawn"
                  checked={
                    inferDepositUsageMode(depositForm.code, depositForm.usage_mode) === 'KHUSUS_BELANJA_POS'
                      ? false
                      : Boolean(depositForm.can_be_withdrawn)
                  }
                  disabled={inferDepositUsageMode(depositForm.code, depositForm.usage_mode) === 'KHUSUS_BELANJA_POS'}
                  onChange={e => setDepositForm({ ...depositForm, can_be_withdrawn: e.target.checked })}
                  className="w-5 h-5 rounded border-outline-variant text-primary focus:ring-primary disabled:opacity-50"
                />
                <label htmlFor="can_be_withdrawn" className="text-body-md text-on-surface cursor-pointer">Bisa Ditarik sewaktu-waktu?</label>
              </div>
              <div className="flex items-center gap-3">
                <input type="checkbox" id="is_active_dep" checked={depositForm.is_active !== false} onChange={e => setDepositForm({...depositForm, is_active: e.target.checked})} className="w-5 h-5 rounded border-outline-variant text-primary focus:ring-primary" />
                <label htmlFor="is_active_dep" className="text-body-md text-on-surface cursor-pointer">Aktif?</label>
              </div>
              
              <div className="pt-6 flex justify-end gap-3">
                <button type="button" onClick={() => setDepositModalOpen(false)} className="px-5 py-2.5 text-on-surface hover:bg-surface-container-low rounded-xl font-label-lg transition-colors">Batal</button>
                <button type="submit" className="bg-primary text-on-primary hover:bg-primary/90 px-6 py-2.5 rounded-xl font-label-lg transition-colors shadow-sm">Simpan</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LOAN MODAL */}
      {isLoanModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-surface-container-lowest rounded-2xl w-full max-w-md shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-6 border-b border-outline-variant/20 flex justify-between items-center">
              <h3 className="text-title-lg font-title-lg text-on-surface">{loanForm.id ? 'Edit' : 'Tambah'} Jenis Pinjaman</h3>
              <button onClick={() => setLoanModalOpen(false)} className="text-on-surface-variant hover:bg-surface-container-low p-2 rounded-full transition-colors">
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>
            <form onSubmit={handleSaveLoan} className="p-6 overflow-y-auto flex-1 space-y-4">
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Kode</label>
                <input required type="text" value={loanForm.code || ''} onChange={e => setLoanForm({...loanForm, code: e.target.value})} className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all" placeholder="Misal: PN, PB" />
              </div>
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Nama Pinjaman</label>
                <input required type="text" value={loanForm.name || ''} onChange={e => setLoanForm({...loanForm, name: e.target.value})} className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all" placeholder="Misal: Pinjaman Normal" />
              </div>
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Skema Pembiayaan</label>
                <select
                  value={loanForm.financing_scheme || 'CASH_ZERO_INTEREST'}
                  onChange={e => setLoanForm({ ...loanForm, financing_scheme: e.target.value as any })}
                  className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                >
                  <option value="CASH_ZERO_INTEREST">Pinjaman Tunai (0% Bunga)</option>
                  <option value="GOODS_MARKUP">Pembiayaan Barang (Markup Margin)</option>
                </select>
              </div>
              {loanForm.financing_scheme === 'GOODS_MARKUP' && (
                <div className="space-y-1.5">
                  <label className="text-label-md font-label-md text-on-surface">Default Margin Markup (%)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={loanForm.default_markup_percent ?? 0}
                    onChange={e => setLoanForm({ ...loanForm, default_markup_percent: Number(e.target.value) })}
                    className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-label-md font-label-md text-on-surface">Maksimal Tenor (Bulan)</label>
                <input required type="number" min="1" value={loanForm.max_duration_months || 12} onChange={e => setLoanForm({...loanForm, max_duration_months: Number(e.target.value)})} className="w-full px-4 py-2.5 rounded-xl border border-outline-variant bg-surface-container-lowest text-body-lg focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all" />
              </div>
              <div className="flex items-center gap-3 pt-2">
                <input type="checkbox" id="is_active_loan" checked={loanForm.is_active !== false} onChange={e => setLoanForm({...loanForm, is_active: e.target.checked})} className="w-5 h-5 rounded border-outline-variant text-primary focus:ring-primary" />
                <label htmlFor="is_active_loan" className="text-body-md text-on-surface cursor-pointer">Aktif?</label>
              </div>
              
              <div className="pt-6 flex justify-end gap-3">
                <button type="button" onClick={() => setLoanModalOpen(false)} className="px-5 py-2.5 text-on-surface hover:bg-surface-container-low rounded-xl font-label-lg transition-colors">Batal</button>
                <button type="submit" className="bg-primary text-on-primary hover:bg-primary/90 px-6 py-2.5 rounded-xl font-label-lg transition-colors shadow-sm">Simpan</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
          </DataOriginScope>
    </AdminLayout>
  );
}
