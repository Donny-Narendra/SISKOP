import React, { useState, useEffect, useRef } from 'react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope } from '../../components/common/DataOriginScope';
import { getSourceOrigin } from '../../utils/dataOrigin';
import { useFeedback } from '../../context/FeedbackContext';
import {
  getKoperasiProfile,
  updateKoperasiProfile,
  KoperasiProfile,
  DEFAULT_KOPERASI_PROFILE,
  getLoanSettings,
  updateLoanSettings,
  DEFAULT_MIN_REMAINING_THP,
  DEFAULT_MAX_LOAN_AGE_YEARS,
  DEFAULT_RAT_NOTES
} from '../../services/settingsService';
import { uploadLogoToCloudinary } from '../../services/cloudinaryService';
import {
  Store,
  MapPin,
  Phone,
  Monitor,
  FileText,
  Save,
  Sparkles,
  ReceiptText,
  Database,
  AlertTriangle,
  Upload,
  Trash2,
  Image as ImageIcon,
  Layers,
  Plus,
  X,
  Calendar,
  ShieldCheck,
  ShieldAlert,
  ArrowRight,
  FileSpreadsheet,
  CheckCircle2,
  ClipboardCheck,
  Download,
  History,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Palette,
  RotateCcw,
  Globe,
  Pencil
} from 'lucide-react';
import {
  getPosSettings,
  updatePosSettings,
  DEFAULT_POS_SETTINGS
} from '../../services/posSettingsService';
import {
  getRateTiers,
  addRateTier,
  updateRateTier,
  deleteRateTier,
  SavingsRateTier
} from '../../services/savingsRateService';
import {
  PRESERVED_MASTER_TABLES,
  RESET_CONFIRMATION_PHRASE,
  executeSystemTransactionalReset,
  getTransactionalResetPreview,
  type TransactionalResetPreview
} from '../../services/systemResetService';
import {
  CLEAR_AUDIT_CONFIRMATION_PHRASE,
  clearAllAuditLogs,
  fetchAllAuditLogsForExport,
  getAuditLogsOverview,
  toggleAuditLogging,
} from '../../services/auditService';
import {
  exportAuditLogsToCsv,
  exportAuditLogsToExcel,
  formatAuditTimestampWib,
} from '../../utils/auditLogsExcelExporter';
import { useOptionalAuth } from '../../contexts/AuthContext';
import {
  useBranding,
  DEFAULT_APP_BRANDING,
  type AppBranding,
} from '../../contexts/BrandingContext';
import BulkLebaranRateImportModal from '../../components/members/BulkLebaranRateImportModal';

export const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
];

export const formatRupiah = (val: number): string => {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  }).format(val);
};

export const formatPeriod = (tier: SavingsRateTier): string => {
  const startStr = `${MONTH_NAMES[tier.start_month - 1] || tier.start_month} ${tier.start_year}`;
  if (!tier.end_year || !tier.end_month) {
    return `${startStr} - Seterusnya`;
  }
  const endStr = `${MONTH_NAMES[tier.end_month - 1] || tier.end_month} ${tier.end_year}`;
  return `${startStr} - ${endStr}`;
};

export const getDepositTypeBadge = (code: string) => {
  switch ((code || '').toUpperCase()) {
    case 'POKOK':
    case 'SP':
      return {
        label: 'Simpanan Pokok',
        className: 'bg-blue-50 text-blue-700 border-blue-200'
      };
    case 'WAJIB':
      return {
        label: 'Simpanan Wajib',
        className: 'bg-emerald-50 text-emerald-700 border-emerald-200'
      };
    case 'BELANJA':
      return {
        label: 'Simpanan Belanja',
        className: 'bg-amber-50 text-amber-700 border-amber-200'
      };
    case 'LEBARAN':
      return {
        label: 'Simpanan Lebaran',
        className: 'bg-purple-50 text-purple-700 border-purple-200'
      };
    default:
      return {
        label: code,
        className: 'bg-slate-50 text-slate-700 border-slate-200'
      };
  }
};

const MAX_APP_LOGO_RAW_BYTES = 2 * 1024 * 1024;
const MAX_APP_LOGO_SVG_BYTES = 100 * 1024;
const MAX_APP_LOGO_DIMENSION = 256;

async function compressAppLogoToDataUrl(file: File): Promise<string> {
  const allowedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
  if (!allowedTypes.includes(file.type)) {
    throw new Error('Format file logo harus PNG, JPG, WebP, atau SVG.');
  }
  if (file.size > MAX_APP_LOGO_RAW_BYTES) {
    throw new Error('Ukuran file logo maksimal 2MB.');
  }

  if (file.type === 'image/svg+xml') {
    if (file.size > MAX_APP_LOGO_SVG_BYTES) {
      throw new Error('Ukuran file SVG maksimal 100KB.');
    }
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result);
        } else {
          reject(new Error('Gagal membaca file SVG.'));
        }
      };
      reader.onerror = () => reject(new Error('Gagal membaca file SVG.'));
      reader.readAsDataURL(file);
    });
  }

  return new Promise<string>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(
          1,
          MAX_APP_LOGO_DIMENSION / img.width,
          MAX_APP_LOGO_DIMENSION / img.height
        );
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas tidak tersedia di browser ini.'));
          return;
        }
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        let dataUrl = canvas.toDataURL('image/webp', 0.85);
        if (!dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/png');
        }
        resolve(dataUrl);
      } catch (err) {
        reject(err);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Gagal memuat gambar logo.'));
    };
    img.src = objectUrl;
  });
}

export const isTierActive = (tier: SavingsRateTier): boolean => {
  const now = new Date();
  const currentIdx = now.getFullYear() * 12 + (now.getMonth() + 1);
  const startIdx = tier.start_year * 12 + tier.start_month;
  const endIdx = tier.end_year && tier.end_month ? tier.end_year * 12 + tier.end_month : Infinity;
  return currentIdx >= startIdx && currentIdx <= endIdx;
};

export interface PengaturanKoperasiProps {
  initialLoading?: boolean;
  initialRateTiers?: SavingsRateTier[];
  initialAddModalOpen?: boolean;
  initialTierCode?: string;
  initialMinRemainingThp?: number;
  initialMaxLoanAgeYears?: number;
  initialMinThpRatNotes?: string;
  initialConfirmModalOpen?: boolean;
  initialConfirmationInputText?: string;
  initialOriginalMinThp?: number;
  initialResetModalOpen?: boolean;
  initialResetPhraseInput?: string;
  initialResetPreview?: TransactionalResetPreview | null;
  initialAuditLoggingEnabled?: boolean;
  initialAuditLogsCount?: number;
  initialClearAuditModalOpen?: boolean;
  initialClearAuditPhraseInput?: string;
}

export default function PengaturanKoperasi({
  initialLoading = false,
  initialRateTiers,
  initialAddModalOpen = false,
  initialTierCode,
  initialMinRemainingThp,
  initialMaxLoanAgeYears,
  initialMinThpRatNotes,
  initialConfirmModalOpen = false,
  initialConfirmationInputText = '',
  initialOriginalMinThp,
  initialResetModalOpen = false,
  initialResetPhraseInput = '',
  initialResetPreview = null,
  initialAuditLoggingEnabled = true,
  initialAuditLogsCount = 0,
  initialClearAuditModalOpen = false,
  initialClearAuditPhraseInput = ''
}: PengaturanKoperasiProps = {}) {
  const { showToast } = useFeedback();
  const auth = useOptionalAuth();
  const { refreshBranding } = useBranding();

  const [form, setForm] = useState<KoperasiProfile>(DEFAULT_KOPERASI_PROFILE);
  const [brandingForm, setBrandingForm] = useState<AppBranding>(DEFAULT_APP_BRANDING);
  const [isSavingBranding, setIsSavingBranding] = useState(false);
  const [isProcessingAppLogo, setIsProcessingAppLogo] = useState(false);
  const appLogoInputRef = useRef<HTMLInputElement>(null);
  const [isLoading, setIsLoading] = useState(initialLoading);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Loan Eligibility Policy (RAT) State
  const [minRemainingThp, setMinRemainingThp] = useState<number>(
    initialMinRemainingThp ?? DEFAULT_MIN_REMAINING_THP
  );
  const [maxLoanAgeYears, setMaxLoanAgeYears] = useState<number>(
    initialMaxLoanAgeYears ?? DEFAULT_MAX_LOAN_AGE_YEARS
  );
  const [initialMinThp, setInitialMinThp] = useState<number>(
    initialOriginalMinThp ?? initialMinRemainingThp ?? DEFAULT_MIN_REMAINING_THP
  );
  const [minThpRatNotes, setMinThpRatNotes] = useState<string>(
    initialMinThpRatNotes ?? DEFAULT_RAT_NOTES
  );
  const [isSavingLoanSettings, setIsSavingLoanSettings] = useState<boolean>(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(initialConfirmModalOpen);
  const [confirmationInputText, setConfirmationInputText] = useState<string>(initialConfirmationInputText);

  // Daily Stock Opname Quota State
  const [dailyOpnameQuota, setDailyOpnameQuota] = useState<number>(
    DEFAULT_POS_SETTINGS.daily_opname_quota ?? 15
  );
  const [isSavingOpnameQuota, setIsSavingOpnameQuota] = useState<boolean>(false);

  // Audit Logs Control State
  const [auditLoggingEnabled, setAuditLoggingEnabled] = useState<boolean>(initialAuditLoggingEnabled);
  const [auditLogsCount, setAuditLogsCount] = useState<number>(initialAuditLogsCount);
  const [auditLogsOldestDate, setAuditLogsOldestDate] = useState<string | null>(null);
  const [auditLogsNewestDate, setAuditLogsNewestDate] = useState<string | null>(null);
  const [isLoadingAuditOverview, setIsLoadingAuditOverview] = useState<boolean>(false);
  const [isTogglingAuditLogging, setIsTogglingAuditLogging] = useState<boolean>(false);
  const [isExportingAuditExcel, setIsExportingAuditExcel] = useState<boolean>(false);
  const [isExportingAuditCsv, setIsExportingAuditCsv] = useState<boolean>(false);
  const [exportAuditProgress, setExportAuditProgress] = useState<number>(0);
  const [isClearAuditModalOpen, setIsClearAuditModalOpen] = useState<boolean>(initialClearAuditModalOpen);
  const [clearAuditPhraseInput, setClearAuditPhraseInput] = useState<string>(initialClearAuditPhraseInput);
  const [downloadBackupBeforeClear, setDownloadBackupBeforeClear] = useState<boolean>(true);
  const [isClearingAuditLogs, setIsClearingAuditLogs] = useState<boolean>(false);

  // Danger Zone: System Transactional Reset State
  const [isResetTransactionsModalOpen, setIsResetTransactionsModalOpen] = useState<boolean>(initialResetModalOpen);
  const [resetPhraseInput, setResetPhraseInput] = useState<string>(initialResetPhraseInput);
  const [isResettingTransactions, setIsResettingTransactions] = useState<boolean>(false);
  const [resetPreview, setResetPreview] = useState<TransactionalResetPreview | null>(initialResetPreview);
  const [isLoadingResetPreview, setIsLoadingResetPreview] = useState<boolean>(false);

  // Savings Rate Tiers State
  const [rateTiers, setRateTiers] = useState<SavingsRateTier[]>(initialRateTiers || []);
  const [isLoadingTiers, setIsLoadingTiers] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(initialAddModalOpen);
  const [isBulkLebaranModalOpen, setIsBulkLebaranModalOpen] = useState(false);
  const [isSubmittingTier, setIsSubmittingTier] = useState(false);
  const [newTierForm, setNewTierForm] = useState({
    deposit_type_code: initialTierCode || 'WAJIB',
    start_year: new Date().getFullYear(),
    start_month: new Date().getMonth() + 1,
    is_forever: true,
    end_year: new Date().getFullYear() + 1,
    end_month: 12,
    monthly_rate: '',
    notes: ''
  });
  const [editingTier, setEditingTier] = useState<SavingsRateTier | null>(null);
  const [isSavingEditTier, setIsSavingEditTier] = useState(false);
  const [editTierForm, setEditTierForm] = useState({
    deposit_type_code: 'WAJIB',
    start_year: new Date().getFullYear(),
    start_month: new Date().getMonth() + 1,
    is_forever: true,
    end_year: '',
    end_month: '',
    monthly_rate: '',
    notes: ''
  });

  useEffect(() => {
    loadProfile();
    loadRateTiers();
    loadLoanSettings();
    loadOpnameQuotaSettings();
  }, []);

  const loadAuditOverview = async () => {
    setIsLoadingAuditOverview(true);
    try {
      const overview = await getAuditLogsOverview();
      setAuditLoggingEnabled(overview.enabled);
      setAuditLogsCount(overview.totalRows);
      setAuditLogsOldestDate(overview.oldestDate);
      setAuditLogsNewestDate(overview.newestDate);
    } catch {
      // Abaikan jika tabel belum tersedia di environment uji
    } finally {
      setIsLoadingAuditOverview(false);
    }
  };

  const handleToggleAuditLogging = async () => {
    if (isTogglingAuditLogging) return;
    const nextEnabled = !auditLoggingEnabled;
    setIsTogglingAuditLogging(true);
    try {
      const res = await toggleAuditLogging(nextEnabled);
      setAuditLoggingEnabled(res.enabled);
      showToast(
        res.enabled
          ? 'Pencatatan Audit Logs DIAKTIFKAN kembali. Seluruh mutasi & transaksi kembali dicatat.'
          : 'Pencatatan Audit Logs DITANGGUHKAN (Suspended). Impor massal akan berjalan lebih cepat tanpa membebani tabel audit_logs.',
        res.enabled ? 'success' : 'warning'
      );
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengubah status pencatatan audit_logs', 'error');
    } finally {
      setIsTogglingAuditLogging(false);
    }
  };

  const handleDownloadAuditLogsExcel = async (): Promise<boolean> => {
    if (isExportingAuditExcel || isExportingAuditCsv) return false;
    setIsExportingAuditExcel(true);
    setExportAuditProgress(0);
    try {
      const rows = await fetchAllAuditLogsForExport((loaded) => {
        setExportAuditProgress(loaded);
      });
      const result = await exportAuditLogsToExcel(rows);
      showToast(
        `Berhasil mengunduh ${result.rowCount.toLocaleString('id-ID')} baris audit logs ke ${result.filename}`,
        'success'
      );
      return true;
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh Audit Logs (.xlsx)', 'error');
      return false;
    } finally {
      setIsExportingAuditExcel(false);
      setExportAuditProgress(0);
    }
  };

  const handleDownloadAuditLogsCsv = async () => {
    if (isExportingAuditExcel || isExportingAuditCsv) return;
    setIsExportingAuditCsv(true);
    setExportAuditProgress(0);
    try {
      const rows = await fetchAllAuditLogsForExport((loaded) => {
        setExportAuditProgress(loaded);
      });
      const result = exportAuditLogsToCsv(rows);
      showToast(
        `Berhasil mengunduh ${result.rowCount.toLocaleString('id-ID')} baris audit logs ke ${result.filename}`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh Audit Logs (.csv)', 'error');
    } finally {
      setIsExportingAuditCsv(false);
      setExportAuditProgress(0);
    }
  };

  const handleOpenClearAuditModal = () => {
    setClearAuditPhraseInput('');
    setDownloadBackupBeforeClear(true);
    setIsClearAuditModalOpen(true);
  };

  const handleCloseClearAuditModal = () => {
    if (isClearingAuditLogs || isExportingAuditExcel) return;
    setIsClearAuditModalOpen(false);
    setClearAuditPhraseInput('');
  };

  const handleConfirmClearAuditLogs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (clearAuditPhraseInput.trim() !== CLEAR_AUDIT_CONFIRMATION_PHRASE || isClearingAuditLogs) {
      return;
    }

    setIsClearingAuditLogs(true);
    try {
      if (downloadBackupBeforeClear) {
        const backupRows = await fetchAllAuditLogsForExport((loaded) => {
          setExportAuditProgress(loaded);
        });
        await exportAuditLogsToExcel(backupRows);
      }

      const authUser = auth?.user;
      const performerName = authUser?.full_name || authUser?.email || null;

      const clearRes = await clearAllAuditLogs(
        clearAuditPhraseInput.trim(),
        authUser?.id || null,
        performerName
      );

      setIsClearAuditModalOpen(false);
      setClearAuditPhraseInput('');
      showToast(
        clearRes.remainingCount > 0
          ? `Berhasil membersihkan ${clearRes.deletedCount.toLocaleString('id-ID')} baris audit logs. ${clearRes.remainingCount} baris penanda tercatat.`
          : `Berhasil membersihkan ${clearRes.deletedCount.toLocaleString('id-ID')} baris audit logs (0 baris tersisa).`,
        'success'
      );
      await loadAuditOverview();
    } catch (err: any) {
      showToast(err?.message || 'Gagal membersihkan tabel audit_logs', 'error');
    } finally {
      setIsClearingAuditLogs(false);
      setExportAuditProgress(0);
    }
  };

  const loadOpnameQuotaSettings = async () => {
    try {
      const posSettings = await getPosSettings(true);
      if (posSettings && typeof posSettings.daily_opname_quota === 'number') {
        setDailyOpnameQuota(posSettings.daily_opname_quota);
      }
    } catch {
      // Fallback to default 15
    }
  };

  const handleSaveOpnameQuota = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Math.round(Number(dailyOpnameQuota));
    if (isNaN(parsed) || parsed < 1 || parsed > 200) {
      showToast('Kuota barang opname harian harus berada di antara 1 hingga 200 SKU/hari', 'warning');
      return;
    }
    setIsSavingOpnameQuota(true);
    try {
      const res = await updatePosSettings({ daily_opname_quota: parsed });
      if (res.success && res.data) {
        setDailyOpnameQuota(res.data.daily_opname_quota ?? parsed);
        if (res.isLocalFallback) {
          showToast('Kuota opname tersimpan di penyimpanan lokal (migrasi 032 belum diterapkan).', 'warning');
        } else {
          showToast(`Kuota opname harian diperbarui menjadi ${parsed} SKU per operator/hari.`, 'success');
        }
      } else {
        showToast(res.error || 'Gagal menyimpan kuota opname harian', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Terjadi kesalahan saat menyimpan kuota opname', 'error');
    } finally {
      setIsSavingOpnameQuota(false);
    }
  };

  const loadLoanSettings = async () => {
    try {
      const data = await getLoanSettings(true);
      if (data) {
        if (initialMinRemainingThp === undefined) {
          setMinRemainingThp(data.minRemainingThp);
        }
        if (initialOriginalMinThp === undefined && initialMinRemainingThp === undefined) {
          setInitialMinThp(data.minRemainingThp);
        }
        if (initialMaxLoanAgeYears === undefined && data.maxLoanAgeYears !== undefined) {
          setMaxLoanAgeYears(data.maxLoanAgeYears);
        }
        if (initialMinThpRatNotes === undefined) {
          setMinThpRatNotes(data.ratNotes ?? DEFAULT_RAT_NOTES);
        }
      }
    } catch (err: any) {
      console.error('Failed to load loan settings:', err);
    }
  };

  const executeSaveLoanSettings = async (val: number, maxAge: number, notes: string) => {
    setIsSavingLoanSettings(true);
    try {
      const res = await updateLoanSettings({
        minRemainingThp: val,
        maxLoanAgeYears: maxAge,
        ratNotes: notes.trim()
      });

      if (res.success && res.data) {
        if (res.data.min_remaining_thp) {
          setMinRemainingThp(res.data.min_remaining_thp);
          setInitialMinThp(res.data.min_remaining_thp);
        }
        if (res.data.max_loan_age_years !== undefined) {
          setMaxLoanAgeYears(res.data.max_loan_age_years);
        }
        if (res.data.min_thp_rat_notes !== undefined) {
          setMinThpRatNotes(res.data.min_thp_rat_notes);
        }
        showToast('Kebijakan kelayakan pinjaman berhasil diperbarui!', 'success');
        setIsConfirmModalOpen(false);
        setConfirmationInputText('');
      } else {
        showToast(res.error || 'Gagal menyimpan kebijakan kelayakan pinjaman', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Terjadi kesalahan sistem saat menyimpan kebijakan', 'error');
    } finally {
      setIsSavingLoanSettings(false);
    }
  };

  const handleSaveLoanSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = Number(minRemainingThp);
    if (isNaN(val) || val <= 0) {
      showToast('Batas minimum sisa THP harus lebih besar dari Rp 0', 'warning');
      return;
    }

    const maxAge = Math.round(Number(maxLoanAgeYears));
    if (isNaN(maxAge) || maxAge < 18 || maxAge > 100) {
      showToast('Batas usia maksimal harus berada di antara 18 hingga 100 tahun', 'warning');
      return;
    }

    if (val === initialMinThp) {
      await executeSaveLoanSettings(val, maxAge, minThpRatNotes);
      return;
    }

    setConfirmationInputText('');
    setIsConfirmModalOpen(true);
  };

  const handleConfirmCriticalThresholdChange = async () => {
    if (confirmationInputText.trim().toUpperCase() !== 'SETUJU') {
      return;
    }
    const val = Number(minRemainingThp);
    const maxAge = Math.round(Number(maxLoanAgeYears)) || DEFAULT_MAX_LOAN_AGE_YEARS;
    await executeSaveLoanSettings(val, maxAge, minThpRatNotes);
  };

  const handleCancelConfirmModal = () => {
    setIsConfirmModalOpen(false);
    setConfirmationInputText('');
  };

  const handleOpenResetTransactionsModal = async () => {
    setResetPhraseInput('');
    setIsResetTransactionsModalOpen(true);
    setIsLoadingResetPreview(true);
    try {
      const preview = await getTransactionalResetPreview();
      setResetPreview(preview);
    } catch {
      // Pratinjau bersifat informatif; abaikan jika gagal menghitung statistik
    } finally {
      setIsLoadingResetPreview(false);
    }
  };

  const handleCloseResetTransactionsModal = () => {
    if (isResettingTransactions) return;
    setIsResetTransactionsModalOpen(false);
    setResetPhraseInput('');
  };

  const handleExecuteTransactionalReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetPhraseInput.trim() !== RESET_CONFIRMATION_PHRASE || isResettingTransactions) {
      return;
    }

    setIsResettingTransactions(true);
    try {
      const result = await executeSystemTransactionalReset(resetPhraseInput.trim());
      setIsResetTransactionsModalOpen(false);
      setResetPhraseInput('');
      setResetPreview(null);
      const restoredNote =
        result.restoredMembersCount > 0
          ? ` ${result.restoredMembersCount} status anggota dipulihkan ke ACTIVE.`
          : '';
      showToast(
        `Reset selesai! ${result.truncatedCount} tabel transaksi berhasil dikosongkan dan 9 tabel master tetap utuh.${restoredNote}`,
        'success'
      );
      await Promise.all([loadProfile(), loadRateTiers(), loadLoanSettings()]);
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengosongkan data transaksional', 'error');
    } finally {
      setIsResettingTransactions(false);
    }
  };

  const loadRateTiers = async () => {
    setIsLoadingTiers(true);
    try {
      const data = await getRateTiers(undefined, true);
      setRateTiers(data);
    } catch (err: any) {
      console.error('Failed to load rate tiers:', err);
    } finally {
      setIsLoadingTiers(false);
    }
  };

  const handleAddTierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rate = Number(newTierForm.monthly_rate);
    if (!rate || rate <= 0) {
      showToast('Nominal tarif iuran harus lebih besar dari 0', 'warning');
      return;
    }
    if (!newTierForm.is_forever) {
      const startIdx = Number(newTierForm.start_year) * 12 + Number(newTierForm.start_month);
      const endIdx = Number(newTierForm.end_year) * 12 + Number(newTierForm.end_month);
      if (endIdx < startIdx) {
        showToast('Periode akhir tidak boleh lebih awal dari periode mulai', 'warning');
        return;
      }
    }

    setIsSubmittingTier(true);
    try {
      await addRateTier({
        deposit_type_code: newTierForm.deposit_type_code,
        start_year: Number(newTierForm.start_year),
        start_month: Number(newTierForm.start_month),
        end_year: newTierForm.is_forever ? null : Number(newTierForm.end_year),
        end_month: newTierForm.is_forever ? null : Number(newTierForm.end_month),
        monthly_rate: rate,
        notes: newTierForm.notes.trim() || undefined
      });
      showToast('Tarif simpanan baru berhasil ditambahkan!', 'success');
      setIsAddModalOpen(false);
      setNewTierForm({
        deposit_type_code: 'WAJIB',
        start_year: new Date().getFullYear(),
        start_month: new Date().getMonth() + 1,
        is_forever: true,
        end_year: new Date().getFullYear() + 1,
        end_month: 12,
        monthly_rate: '',
        notes: ''
      });
      await loadRateTiers();
    } catch (err: any) {
      showToast(err.message || 'Gagal menambahkan tarif simpanan baru', 'error');
    } finally {
      setIsSubmittingTier(false);
    }
  };

  const handleDeleteTier = async (tier: SavingsRateTier) => {
    const badge = getDepositTypeBadge(tier.deposit_type_code);
    const confirmMsg = `Hapus pengaturan tarif ${badge.label} (${formatRupiah(tier.monthly_rate)}) periode ${formatPeriod(tier)}?`;
    if (!window.confirm(confirmMsg)) {
      return;
    }
    try {
      await deleteRateTier(tier.id);
      setRateTiers(prev => prev.filter(t => t.id !== tier.id));
      showToast('Tarif berhasil dihapus', 'success');
      await loadRateTiers();
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus tarif simpanan', 'error');
    }
  };

  const handleOpenEditTier = (tier: SavingsRateTier) => {
    const hasEnd =
      tier.end_year !== null &&
      tier.end_year !== undefined &&
      tier.end_month !== null &&
      tier.end_month !== undefined;
    const normalizedCode = (tier.deposit_type_code || 'WAJIB').toUpperCase();
    setEditingTier(tier);
    setEditTierForm({
      deposit_type_code: normalizedCode === 'SP' ? 'POKOK' : normalizedCode,
      start_year: Number(tier.start_year),
      start_month: Number(tier.start_month),
      is_forever: !hasEnd,
      end_year: hasEnd ? String(tier.end_year) : '',
      end_month: hasEnd ? String(tier.end_month) : '',
      monthly_rate: String(tier.monthly_rate ?? ''),
      notes: tier.notes || ''
    });
  };

  const handleSaveEditTier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTier || isSavingEditTier) {
      return;
    }

    const rate = Number(editTierForm.monthly_rate);
    if (!Number.isFinite(rate) || rate <= 0) {
      showToast('Nominal tarif iuran harus lebih besar dari 0', 'warning');
      return;
    }

    const startYear = Number(editTierForm.start_year);
    const startMonth = Number(editTierForm.start_month);
    if (!Number.isInteger(startYear) || startYear < 1900 || startYear > 2100) {
      showToast('Tahun mulai berlaku tidak valid', 'warning');
      return;
    }
    if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
      showToast('Bulan mulai berlaku harus antara 1 sampai 12', 'warning');
      return;
    }

    let endYear: number | null = null;
    let endMonth: number | null = null;
    if (!editTierForm.is_forever) {
      const rawEndYear = String(editTierForm.end_year ?? '').trim();
      const rawEndMonth = String(editTierForm.end_month ?? '').trim();
      const hasEndYear = rawEndYear !== '';
      const hasEndMonth = rawEndMonth !== '';
      if (hasEndYear !== hasEndMonth) {
        showToast('Bulan dan tahun akhir harus diisi keduanya atau dikosongkan keduanya', 'warning');
        return;
      }
      if (hasEndYear && hasEndMonth) {
        endYear = Number(rawEndYear);
        endMonth = Number(rawEndMonth);
        if (!Number.isInteger(endYear) || endYear < 1900 || endYear > 2100) {
          showToast('Tahun akhir berlaku tidak valid', 'warning');
          return;
        }
        if (!Number.isInteger(endMonth) || endMonth < 1 || endMonth > 12) {
          showToast('Bulan akhir berlaku harus antara 1 sampai 12', 'warning');
          return;
        }
        const startIdx = startYear * 12 + startMonth;
        const endIdx = endYear * 12 + endMonth;
        if (endIdx < startIdx) {
          showToast('Periode akhir tidak boleh lebih awal dari periode mulai', 'warning');
          return;
        }
      }
    }

    setIsSavingEditTier(true);
    try {
      await updateRateTier(editingTier.id, {
        deposit_type_code: editTierForm.deposit_type_code,
        start_year: startYear,
        start_month: startMonth,
        end_year: endYear,
        end_month: endMonth,
        monthly_rate: rate,
        notes: editTierForm.notes.trim() || null
      });
      setEditingTier(null);
      showToast('Tarif simpanan berhasil diperbarui!', 'success');
      await loadRateTiers();
    } catch (err: any) {
      showToast(err?.message || 'Gagal memperbarui tarif simpanan', 'error');
    } finally {
      setIsSavingEditTier(false);
    }
  };

  const loadProfile = async () => {
    setIsLoading(true);
    try {
      const data = await getKoperasiProfile(true);
      setForm(data);
      setBrandingForm({
        app_short_name: data.app_short_name || DEFAULT_APP_BRANDING.app_short_name,
        app_full_name: data.app_full_name || DEFAULT_APP_BRANDING.app_full_name,
        app_subtitle: data.app_subtitle || DEFAULT_APP_BRANDING.app_subtitle,
        app_version_text: data.app_version_text || DEFAULT_APP_BRANDING.app_version_text,
        app_logo_url: data.app_logo_url ?? null,
      });
    } catch (err: any) {
      showToast('Gagal memuat profil koperasi', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const handleBrandingInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setBrandingForm((prev) => ({
      ...prev,
      [name]: name === 'app_logo_url' ? value || null : value,
    }));
  };

  const handleTriggerAppLogoUpload = () => {
    appLogoInputRef.current?.click();
  };

  const handleAppLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsProcessingAppLogo(true);
    try {
      const dataUrl = await compressAppLogoToDataUrl(file);
      setBrandingForm((prev) => ({ ...prev, app_logo_url: dataUrl }));
      showToast('Gambar logo berhasil diproses. Klik "Simpan Branding Aplikasi" untuk menerapkan.', 'info');
    } catch (err: any) {
      showToast(err?.message || 'Gagal memproses gambar logo aplikasi', 'error');
    } finally {
      setIsProcessingAppLogo(false);
      if (appLogoInputRef.current) {
        appLogoInputRef.current.value = '';
      }
    }
  };

  const handleResetAppLogo = () => {
    setBrandingForm((prev) => ({ ...prev, app_logo_url: null }));
    showToast('Logo direset ke default. Klik "Simpan Branding Aplikasi" untuk menyimpan.', 'info');
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    const shortName = brandingForm.app_short_name.trim();
    const fullName = brandingForm.app_full_name.trim();
    const subtitle = brandingForm.app_subtitle.trim();
    const versionText = brandingForm.app_version_text.trim();

    if (!shortName) {
      showToast('Nama singkat aplikasi tidak boleh kosong', 'warning');
      return;
    }
    if (!fullName) {
      showToast('Judul panjang / nama sistem tidak boleh kosong', 'warning');
      return;
    }

    setIsSavingBranding(true);
    try {
      const res = await updateKoperasiProfile({
        ...form,
        app_short_name: shortName,
        app_full_name: fullName,
        app_subtitle: subtitle || DEFAULT_APP_BRANDING.app_subtitle,
        app_version_text: versionText || DEFAULT_APP_BRANDING.app_version_text,
        app_logo_url: brandingForm.app_logo_url ? brandingForm.app_logo_url.trim() : null,
      });

      if (res.success && res.data) {
        setForm(res.data);
        setBrandingForm({
          app_short_name: res.data.app_short_name || shortName,
          app_full_name: res.data.app_full_name || fullName,
          app_subtitle: res.data.app_subtitle || subtitle || DEFAULT_APP_BRANDING.app_subtitle,
          app_version_text:
            res.data.app_version_text || versionText || DEFAULT_APP_BRANDING.app_version_text,
          app_logo_url: res.data.app_logo_url ?? null,
        });
        await refreshBranding();
        showToast('Branding & identitas aplikasi berhasil disimpan dan diterapkan!', 'success');
      } else {
        showToast(res.error || 'Gagal menyimpan branding aplikasi', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Terjadi kesalahan saat menyimpan branding aplikasi', 'error');
    } finally {
      setIsSavingBranding(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  };

  const handleTriggerUpload = () => {
    fileInputRef.current?.click();
  };

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingLogo(true);
    try {
      const uploadedUrl = await uploadLogoToCloudinary(file);
      const updatedForm: KoperasiProfile = { ...form, logo_url: uploadedUrl };
      setForm(updatedForm);

      const res = await updateKoperasiProfile(updatedForm);
      if (res.success && res.data) {
        showToast('Logo koperasi berhasil diunggah dan disimpan!', 'success');
      } else {
        showToast(res.error || 'Gagal menyimpan logo ke database profil', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Gagal mengunggah logo', 'error');
    } finally {
      setIsUploadingLogo(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemoveLogo = async () => {
    if (!form.logo_url) return;

    setIsUploadingLogo(true);
    try {
      const updatedForm: KoperasiProfile = { ...form, logo_url: null };
      setForm(updatedForm);

      const res = await updateKoperasiProfile(updatedForm);
      if (res.success && res.data) {
        showToast('Logo koperasi berhasil dihapus', 'info');
      } else {
        showToast(res.error || 'Gagal menghapus logo dari profil', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Gagal menghapus logo', 'error');
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!form.nama_koperasi.trim()) {
      showToast('Nama koperasi tidak boleh kosong', 'warning');
      return;
    }
    if (!form.alamat.trim()) {
      showToast('Alamat koperasi tidak boleh kosong', 'warning');
      return;
    }

    setIsSaving(true);
    try {
      const res = await updateKoperasiProfile(form);
      if (res.success && res.data) {
        setForm(res.data);

        if (res.isLocalFallback) {
          showToast('Profil tersimpan di penyimpanan lokal browser. Database belum termigrasi.', 'warning');
        } else {
          showToast('Profil koperasi & header struk berhasil diperbarui ke database!', 'success');
        }
      } else {
        showToast(res.error || 'Gagal menyimpan profil koperasi', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Terjadi kesalahan sistem', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <AdminLayout>
      <DataOriginScope origin={getSourceOrigin('savings_rate_tiers', 'INDEXEDDB_CACHE')}>
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Page Title & Breadcrumb */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <h1 className="text-2xl font-bold text-slate-800 tracking-tight flex items-center gap-2.5">
              <Store className="w-7 h-7 text-indigo-600" />
              Pengaturan Profil Koperasi & Header Struk
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Atur identitas resmi koperasi yang akan dicetak pada seluruh struk kasir POS (Thermal, PDF, dan WhatsApp).
            </p>
          </div>
        </div>

        {isLoading ? (
          <div className="bg-white p-12 rounded-xl shadow-xs border border-slate-200 text-center">
            <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-600 mb-3" />
            <p className="text-sm text-slate-500">Memuat profil koperasi...</p>
          </div>
        ) : (
          <>
            {/* Identitas & Branding Aplikasi Card */}
            <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
              <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50/50">
                <div className="flex items-center gap-2.5">
                  <Palette className="w-5 h-5 text-indigo-600" />
                  <div>
                    <h2 className="font-semibold text-slate-800">Identitas &amp; Branding Aplikasi</h2>
                    <p className="text-xs text-slate-500">
                      Ubah nama aplikasi, judul sistem, subjudul sidebar, versi footer, tab browser, dan logo aplikasi secara dinamis.
                    </p>
                  </div>
                </div>
                <span className="text-xs px-2.5 py-1 bg-indigo-50 text-indigo-700 font-medium rounded-full border border-indigo-100 self-start sm:self-auto">
                  Global UI Branding
                </span>
              </div>

              <form onSubmit={handleSaveBranding} className="p-6">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Form Fields */}
                  <div className="lg:col-span-7 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor="app_short_name"
                          className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                        >
                          Nama Singkat Aplikasi <span className="text-rose-500">*</span>
                        </label>
                        <input
                          id="app_short_name"
                          type="text"
                          name="app_short_name"
                          value={brandingForm.app_short_name}
                          onChange={handleBrandingInputChange}
                          required
                          placeholder="Contoh: SISKOP"
                          className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all font-medium text-slate-800"
                        />
                        <p className="text-[11px] text-slate-400 mt-1">
                          Tampil di tab browser, sidebar atas, breadcrumb, &amp; halaman login.
                        </p>
                      </div>

                      <div>
                        <label
                          htmlFor="app_version_text"
                          className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                        >
                          Teks Versi Footer Sidebar
                        </label>
                        <input
                          id="app_version_text"
                          type="text"
                          name="app_version_text"
                          value={brandingForm.app_version_text}
                          onChange={handleBrandingInputChange}
                          placeholder="Contoh: SISKOP v1.0.0"
                          className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                        />
                        <p className="text-[11px] text-slate-400 mt-1">
                          Tampil di pojok kiri bawah sidebar &amp; footer login.
                        </p>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="app_full_name"
                        className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                      >
                        Judul Panjang / Nama Sistem <span className="text-rose-500">*</span>
                      </label>
                      <input
                        id="app_full_name"
                        type="text"
                        name="app_full_name"
                        value={brandingForm.app_full_name}
                        onChange={handleBrandingInputChange}
                        required
                        placeholder="Contoh: Sistem Informasi Manajemen Koperasi"
                        className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all font-medium text-slate-800"
                      />
                      <p className="text-[11px] text-slate-400 mt-1">
                        Tampil pada judul tab browser dan judul utama kartu halaman login.
                      </p>
                    </div>

                    <div>
                      <label
                        htmlFor="app_subtitle"
                        className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5"
                      >
                        Subjudul / Tagline Sidebar
                      </label>
                      <input
                        id="app_subtitle"
                        type="text"
                        name="app_subtitle"
                        value={brandingForm.app_subtitle}
                        onChange={handleBrandingInputChange}
                        placeholder="Contoh: Koperasi Digital Mandiri"
                        className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                      />
                      <p className="text-[11px] text-slate-400 mt-1">
                        Tampil di bawah nama aplikasi pada header sidebar &amp; pojok kiri atas login.
                      </p>
                    </div>

                    {/* App Logo Controls */}
                    <div className="pt-2 border-t border-slate-100 space-y-3">
                      <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider">
                        Logo Aplikasi
                      </label>

                      <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
                        <div className="w-16 h-16 rounded-xl border border-slate-200 bg-[#0F1E36] flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                          {brandingForm.app_logo_url ? (
                            <img
                              src={brandingForm.app_logo_url}
                              alt="Preview Logo Aplikasi"
                              className="w-full h-full object-contain rounded-lg"
                            />
                          ) : (
                            <span className="text-emerald-400 font-extrabold text-lg tracking-tight">
                              {(brandingForm.app_short_name || 'SK')
                                .replace(/[^a-zA-Z0-9]/g, '')
                                .slice(0, 2)
                                .toUpperCase() || 'SK'}
                            </span>
                          )}
                        </div>

                        <div className="flex-1 w-full space-y-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="file"
                              ref={appLogoInputRef}
                              accept="image/png,image/jpeg,image/webp,image/svg+xml"
                              onChange={handleAppLogoFileChange}
                              className="hidden"
                            />
                            <button
                              type="button"
                              onClick={handleTriggerAppLogoUpload}
                              disabled={isProcessingAppLogo}
                              className="px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>
                                {isProcessingAppLogo
                                  ? 'Memproses Logo...'
                                  : 'Unggah Gambar Logo (PNG/JPG/SVG/WebP)'}
                              </span>
                            </button>

                            {brandingForm.app_logo_url && (
                              <button
                                type="button"
                                onClick={handleResetAppLogo}
                                disabled={isProcessingAppLogo}
                                className="px-3 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors border border-slate-200 flex items-center gap-1.5 cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Reset ke Logo Default</span>
                              </button>
                            )}
                          </div>

                          <div>
                            <input
                              type="text"
                              name="app_logo_url"
                              value={
                                brandingForm.app_logo_url?.startsWith('data:')
                                  ? ''
                                  : brandingForm.app_logo_url || ''
                              }
                              onChange={handleBrandingInputChange}
                              placeholder={
                                brandingForm.app_logo_url?.startsWith('data:')
                                  ? 'Logo terunggah (Data URI terkompresi aktif) — tempel URL di sini untuk mengganti'
                                  : 'Atau tempel URL logo opsional (https://...)'
                              }
                              className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-700"
                            />
                          </div>
                          <p className="text-[11px] text-slate-400">
                            Gambar yang diunggah otomatis dikompresi maks 256×256px agar ringan di database. Jika dikosongkan, sistem menampilkan inisial 2 huruf atau ikon gedung default.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Live Preview Column */}
                  <div className="lg:col-span-5 space-y-3">
                    <div className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                      Pratinjau Langsung (Live Preview)
                    </div>

                    {/* Browser Tab Preview */}
                    <div className="rounded-xl border border-slate-200 bg-slate-100 p-2.5 space-y-2">
                      <div className="flex items-center gap-2 bg-white rounded-t-lg px-3 py-2 border border-slate-200 shadow-2xs">
                        {brandingForm.app_logo_url ? (
                          <img
                            src={brandingForm.app_logo_url}
                            alt="Favicon"
                            className="w-4 h-4 object-contain rounded-xs shrink-0"
                          />
                        ) : (
                          <Globe className="w-4 h-4 text-indigo-600 shrink-0" />
                        )}
                        <span className="text-xs font-medium text-slate-700 truncate">
                          {(brandingForm.app_short_name || 'SISKOP').trim()} -{' '}
                          {(brandingForm.app_full_name || 'Sistem Informasi Manajemen Koperasi').trim()}
                        </span>
                      </div>

                      {/* Dark Sidebar Preview */}
                      <div className="rounded-lg bg-[#0F1E36] text-slate-300 overflow-hidden border border-[#1E3252]">
                        <div className="px-4 py-3 border-b border-[#1E3252] flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-400 font-extrabold text-sm shrink-0 overflow-hidden p-1">
                            {brandingForm.app_logo_url ? (
                              <img
                                src={brandingForm.app_logo_url}
                                alt="Preview Sidebar Logo"
                                className="w-full h-full object-contain rounded-lg"
                              />
                            ) : (
                              (brandingForm.app_short_name || 'SK')
                                .replace(/[^a-zA-Z0-9]/g, '')
                                .slice(0, 2)
                                .toUpperCase() || 'SK'
                            )}
                          </div>
                          <div className="flex flex-col leading-tight min-w-0">
                            <span className="text-sm font-bold text-white tracking-tight truncate">
                              {(brandingForm.app_short_name || 'SISKOP').trim()}
                            </span>
                            <span className="text-[11px] font-medium text-emerald-400 tracking-wide truncate">
                              {(brandingForm.app_subtitle || 'Koperasi Digital Mandiri').trim()}
                            </span>
                          </div>
                        </div>

                        <div className="px-4 py-2 bg-[#0C182C] flex items-center justify-between text-[11px] text-slate-300">
                          <span className="truncate">
                            {(brandingForm.app_version_text || 'SISKOP v1.0.0').trim()}
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium shrink-0">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            Online
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end pt-2">
                      <button
                        type="submit"
                        disabled={isSavingBranding || isProcessingAppLogo}
                        className="w-full sm:w-auto px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        <Save className="w-4 h-4" />
                        <span>
                          {isSavingBranding ? 'Menyimpan Branding...' : 'Simpan Branding Aplikasi'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Logo & Form Identitas */}
            <div className="lg:col-span-7 space-y-6">
              {/* Logo Card */}
              <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
                <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                  <div className="flex items-center gap-2">
                    <ImageIcon className="w-5 h-5 text-indigo-600" />
                    <h2 className="font-semibold text-slate-800">Logo Resmi Koperasi</h2>
                  </div>
                  <span className="text-xs px-2.5 py-1 bg-indigo-50 text-indigo-700 font-medium rounded-full border border-indigo-100">
                    Branding
                  </span>
                </div>

                <div className="p-6">
                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5">
                    {/* Box Preview Logo */}
                    <div className="shrink-0">
                      {form.logo_url ? (
                        <div className="relative group">
                          <img
                            src={form.logo_url}
                            alt="Logo Koperasi"
                            className="w-24 h-24 object-contain rounded-xl border border-slate-200 bg-white p-2 shadow-xs"
                          />
                        </div>
                      ) : (
                        <div className="w-24 h-24 rounded-xl border-2 border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center p-2 text-center text-slate-400">
                          <ImageIcon className="w-8 h-8 mb-1 stroke-1" />
                          <span className="text-[10px] font-medium leading-tight">Belum ada logo</span>
                        </div>
                      )}
                    </div>

                    {/* Info & Action Controls */}
                    <div className="flex-1 space-y-3 text-center sm:text-left">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-800">Identitas Visual & Branding</h3>
                        <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
                          Format: PNG, JPG, WEBP, atau SVG (Maksimal 2MB). Logo resmi ini otomatis ditampilkan di portal login dan struk belanja kasir.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-1">
                        <input
                          type="file"
                          ref={fileInputRef}
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          onChange={handleLogoFileChange}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={handleTriggerUpload}
                          disabled={isUploadingLogo}
                          className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          {isUploadingLogo ? (
                            <>
                              <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                              <span>Mengunggah Logo...</span>
                            </>
                          ) : (
                            <>
                              <Upload className="w-3.5 h-3.5" />
                              <span>Unggah Logo Baru</span>
                            </>
                          )}
                        </button>

                        {form.logo_url && (
                          <button
                            type="button"
                            onClick={handleRemoveLogo}
                            disabled={isUploadingLogo}
                            className="px-3 py-2 text-xs font-semibold text-rose-600 bg-rose-50 hover:bg-rose-100 hover:text-rose-700 disabled:opacity-50 rounded-lg transition-colors border border-rose-200/60 flex items-center gap-1.5 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Hapus Logo</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Form Identitas Koperasi */}
              <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
                <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-5 h-5 text-indigo-600" />
                    <h2 className="font-semibold text-slate-800">Form Identitas Koperasi</h2>
                  </div>
                  <span className="text-xs px-2.5 py-1 bg-indigo-50 text-indigo-700 font-medium rounded-full border border-indigo-100">
                    Konfigurasi POS
                  </span>
                </div>

                <form onSubmit={handleSubmit} className="p-6 space-y-5">
                {/* Nama Koperasi */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <Store className="w-4 h-4 text-slate-400" />
                    Nama Resmi Koperasi <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    name="nama_koperasi"
                    value={form.nama_koperasi}
                    onChange={handleChange}
                    required
                    placeholder="Contoh: KOPERASI PRIMKOPPOL"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all font-medium text-slate-800"
                  />
                  <p className="text-xs text-slate-400 mt-1">Ditampilkan tebal pada baris teratas struk transaksi.</p>
                </div>

                {/* Alamat Lengkap */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-slate-400" />
                    Alamat Lengkap Kantor / Toko <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    name="alamat"
                    rows={3}
                    value={form.alamat}
                    onChange={handleChange}
                    required
                    placeholder="Contoh: Jl. Jaksa Agung Suprapto No. 10, Ngawi"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                  />
                  <p className="text-xs text-slate-400 mt-1">Alamat dapat terdiri dari beberapa baris tanpa membuat teks menumpuk.</p>
                </div>

                {/* Telepon & Terminal Row */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                      <Phone className="w-4 h-4 text-slate-400" />
                      Nomor Telepon / WhatsApp
                    </label>
                    <input
                      type="text"
                      name="telepon"
                      value={form.telepon}
                      onChange={handleChange}
                      placeholder="Contoh: (0354)7654321 atau 08123456789"
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                      <Monitor className="w-4 h-4 text-slate-400" />
                      Nama / ID Terminal POS
                    </label>
                    <input
                      type="text"
                      name="terminal_name"
                      value={form.terminal_name}
                      onChange={handleChange}
                      placeholder="Contoh: POS Terminal #01"
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                    />
                  </div>
                </div>

                {/* Catatan Footer Struk */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-slate-400" />
                    Catatan Kaki Struk (Footer Notes)
                  </label>
                  <textarea
                    name="footer_notes"
                    rows={2}
                    value={form.footer_notes}
                    onChange={handleChange}
                    placeholder="Contoh: Barang yang sudah dibeli tidak dapat ditukar/dikembalikan"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all text-slate-800"
                  />
                  <p className="text-xs text-slate-400 mt-1">Dicetak di bagian bawah struk tepat sebelum ucapan terima kasih.</p>
                </div>

                {/* Submit Actions */}
                <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="px-5 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    {isSaving ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                </div>
              </form>
            </div>
            </div>

            {/* Live Preview Column */}
            <div className="lg:col-span-5 space-y-3 sticky top-6">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-500 uppercase tracking-wider px-1">
                <ReceiptText className="w-4 h-4 text-slate-400" />
                Live Preview Mini Struk Thermal (80mm)
              </div>

              {/* Thermal Receipt Paper Card */}
              <div className="bg-white p-5 rounded-2xl border-2 border-dashed border-slate-300 shadow-md font-mono text-[11px] text-slate-800 max-w-sm mx-auto">
                {/* Header */}
                <div className="text-center pb-3 border-b border-dashed border-slate-300 space-y-1">
                  {form.logo_url && (
                    <div className="flex justify-center mb-1.5">
                      <img
                        src={form.logo_url}
                        alt="Logo Koperasi"
                        className="w-10 h-10 object-contain"
                      />
                    </div>
                  )}
                  <div className="font-bold text-[13px] leading-tight text-slate-900 break-words">
                    {form.nama_koperasi || 'NAMA KOPERASI'}
                  </div>
                  <div className="text-[10px] text-slate-600 leading-normal break-words whitespace-pre-line">
                    {form.alamat || 'Alamat Koperasi Belum Diatur'}
                  </div>
                  {(form.telepon || form.terminal_name) && (
                    <div className="text-[9.5px] text-slate-500 pt-0.5 flex flex-wrap items-center justify-center gap-x-2">
                      {form.telepon && <span>Telp: {form.telepon}</span>}
                      {form.telepon && form.terminal_name && <span>|</span>}
                      {form.terminal_name && <span>{form.terminal_name}</span>}
                    </div>
                  )}
                </div>

                {/* Metadata */}
                <div className="py-2.5 border-b border-dashed border-slate-300 text-[10px] text-slate-600 space-y-1">
                  <div className="flex justify-between">
                    <span>No. Trx :</span>
                    <span className="font-bold text-slate-900">INV-PREVIEW-01</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Waktu   :</span>
                    <span>{new Date().toLocaleDateString('id-ID')} 12:30</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Kasir   :</span>
                    <span>Kasir Utama</span>
                  </div>
                </div>

                {/* Items */}
                <div className="py-2.5 border-b border-dashed border-slate-300 space-y-1.5 text-[10.5px]">
                  <div>
                    <div className="font-bold text-slate-900">Minyak Goreng 2L</div>
                    <div className="flex justify-between text-slate-500 text-[9.5px]">
                      <span>1 pch x Rp 34.000</span>
                      <span className="font-semibold text-slate-800">Rp 34.000</span>
                    </div>
                  </div>
                  <div>
                    <div className="font-bold text-slate-900">Beras Rojolele 5kg</div>
                    <div className="flex justify-between text-slate-500 text-[9.5px]">
                      <span>1 sak x Rp 75.000</span>
                      <span className="font-semibold text-slate-800">Rp 75.000</span>
                    </div>
                  </div>
                </div>

                {/* Total */}
                <div className="py-2.5 space-y-1 text-[10.5px]">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal:</span>
                    <span>Rp 109.000</span>
                  </div>
                  <div className="flex justify-between font-bold text-[12px] pt-1 border-t border-slate-200 text-slate-900">
                    <span>TOTAL:</span>
                    <span>Rp 109.000</span>
                  </div>
                </div>

                {/* Footer */}
                <div className="pt-3 border-t border-dashed border-slate-300 text-center space-y-1 text-[9.5px] text-slate-500">
                  {form.footer_notes && (
                    <div className="text-slate-600 italic break-words whitespace-pre-line mb-1">
                      {form.footer_notes}
                    </div>
                  )}
                  <div>Terima kasih atas kunjungan Anda</div>
                  <div className="text-[8.5px] text-slate-400">Simpan struk ini sebagai bukti pembayaran</div>
                </div>
              </div>
            </div>
          </div>

          {/* Rate Tiers Configuration Card */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-xl">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-800 text-base">Konfigurasi Tarif Iuran Simpanan Bertingkat</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Atur penyesuaian nominal iuran bulanan simpanan anggota per rentang periode (misal: penyesuaian tarif Simpanan Wajib pasca RAT).
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsBulkLebaranModalOpen(true)}
                  className="px-3.5 py-2 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>Import Tarif Lebaran per Anggota (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(true)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Tambah Kenaikan Tarif</span>
                </button>
              </div>
            </div>

            <div className="p-6">
              {/* Anti-overlap banner hint */}
              <div className="mb-4 bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-600 flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-slate-700">Proteksi Anti-Overlap Otomatis:</span> Saat Anda menambahkan tarif baru yang berlaku seterusnya, sistem otomatis menutup periode tarif lama sebelumnya tepat satu bulan sebelum periode tarif baru dimulai.
                </div>
              </div>

              {isLoadingTiers ? (
                <div className="py-8 text-center">
                  <div className="inline-block animate-spin rounded-full h-6 w-6 border-b-2 border-indigo-600 mb-2" />
                  <p className="text-xs text-slate-500">Memuat konfigurasi tarif...</p>
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold uppercase tracking-wider">
                        <th className="py-3 px-4">Jenis Simpanan</th>
                        <th className="py-3 px-4">Rentang Periode</th>
                        <th className="py-3 px-4">Nominal Bulanan</th>
                        <th className="py-3 px-4">Catatan / No. SK</th>
                        <th className="py-3 px-4 text-center">Status</th>
                        <th className="py-3 px-4 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rateTiers.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-400">
                            Belum ada data tarif simpanan bertingkat.
                          </td>
                        </tr>
                      ) : (
                        rateTiers.map(tier => {
                          const badge = getDepositTypeBadge(tier.deposit_type_code);
                          const active = isTierActive(tier);
                          return (
                            <tr key={tier.id} className="hover:bg-slate-50/50 transition-colors">
                              <td className="py-3.5 px-4">
                                <span className={`inline-flex items-center px-2.5 py-1 rounded-md text-[11px] font-semibold border ${badge.className}`}>
                                  {badge.label}
                                </span>
                              </td>
                              <td className="py-3.5 px-4 font-medium text-slate-800">
                                <div className="flex items-center gap-1.5">
                                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                                  <span>{formatPeriod(tier)}</span>
                                </div>
                              </td>
                              <td className="py-3.5 px-4 font-bold text-slate-900">
                                {formatRupiah(tier.monthly_rate)}
                                {(tier.deposit_type_code === 'POKOK' || tier.deposit_type_code === 'SP') && (
                                  <span className="text-[10px] text-slate-400 font-normal block">(Sekali Bayar / Awal)</span>
                                )}
                              </td>
                              <td className="py-3.5 px-4 text-slate-500 max-w-xs truncate">
                                {tier.notes || '-'}
                              </td>
                              <td className="py-3.5 px-4 text-center">
                                {active ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                    Aktif
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200">
                                    Riwayat
                                  </span>
                                )}
                              </td>
                              <td className="py-3.5 px-4 text-right">
                                <div className="inline-flex items-center justify-end gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditTier(tier)}
                                    aria-label="Edit tarif"
                                    title="Edit tarif"
                                    disabled={isSavingEditTier}
                                    className="p-1.5 text-indigo-500 hover:text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Pencil className="w-4 h-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteTier(tier)}
                                    title="Hapus tarif ini"
                                    disabled={isSavingEditTier}
                                    className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Kebijakan Kelayakan Pinjaman (Keputusan RAT) */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-emerald-50 text-emerald-600 rounded-xl">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-800 text-base">Kebijakan Kelayakan Pinjaman (Keputusan RAT)</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Atur ambang batas minimum sisa gaji (Take Home Pay) per bulan bagi anggota yang mengajukan pinjaman sesuai ketetapan RAT.
                  </p>
                </div>
              </div>
            </div>

            <form onSubmit={handleSaveLoanSettings} className="p-6 space-y-5">
              <div className="bg-emerald-50/60 border border-emerald-200 rounded-lg p-3.5 text-xs text-emerald-800 flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-emerald-900">Validasi Otomatis Kelayakan:</span> Setiap pengajuan pinjaman baru akan divalidasi secara real-time. Jika sisa gaji anggota (THP dikurangi total angsuran) berada di bawah ambang batas ini, sistem akan menolak pengajuan pinjaman demi menjaga kesehatan finansial anggota.
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Batas Minimum Sisa THP */}
                <div>
                  <label htmlFor="minRemainingThp" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Batas Minimum Sisa THP (Rp) <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-xs font-semibold text-slate-400 pointer-events-none">
                      Rp
                    </span>
                    <input
                      id="minRemainingThp"
                      name="minRemainingThp"
                      type="number"
                      min="0"
                      step="any"
                      required
                      value={minRemainingThp || ''}
                      onChange={(e) => setMinRemainingThp(Number(e.target.value))}
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all font-semibold text-slate-800"
                      placeholder="1500000"
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-xs">
                    <span className="text-slate-500">Preview Nominal:</span>
                    <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                      {formatRupiah(minRemainingThp || 0)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Default standar koperasi adalah Rp 1.500.000 (dapat disesuaikan berdasarkan hasil keputusan RAT).
                  </p>
                </div>

                {/* Batas Usia Maksimal Saat Lunas (Tahun) */}
                <div>
                  <label htmlFor="maxLoanAgeYears" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Batas Usia Maksimal Saat Lunas (Tahun) <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="maxLoanAgeYears"
                      name="maxLoanAgeYears"
                      type="number"
                      min={18}
                      max={100}
                      step={1}
                      required
                      value={maxLoanAgeYears || ''}
                      onChange={(e) => setMaxLoanAgeYears(Number(e.target.value))}
                      className="w-full pl-3.5 pr-16 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all font-semibold text-slate-800"
                      placeholder="58"
                    />
                    <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-xs font-semibold text-slate-400 pointer-events-none">
                      Tahun
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-xs">
                    <span className="text-slate-500">Preview Batas Usia:</span>
                    <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                      Maks. {maxLoanAgeYears || DEFAULT_MAX_LOAN_AGE_YEARS} Tahun
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Validasi otomatis: Usia anggota saat pengajuan + (Tenor ÷ 12 tahun) tidak boleh melebihi batas usia maksimal ini (berlaku untuk Pinjaman &amp; Bon Toko).
                  </p>
                </div>

                {/* Catatan Keputusan / Ketetapan RAT */}
                <div className="md:col-span-2">
                  <label htmlFor="minThpRatNotes" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Catatan Keputusan / Nomor SK RAT
                  </label>
                  <div className="relative">
                    <input
                      id="minThpRatNotes"
                      name="minThpRatNotes"
                      type="text"
                      value={minThpRatNotes}
                      onChange={(e) => setMinThpRatNotes(e.target.value)}
                      className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all text-slate-800"
                      placeholder="Contoh: Keputusan RAT Tahun Buku 2025 No. 04/RAT/2026"
                    />
                  </div>
                  <p className="text-[11px] text-slate-500 mt-2">
                    Keterangan nomor ketetapan atau berita acara RAT sebagai referensi audit kepatuhan.
                  </p>
                </div>
              </div>

              {/* Action Button */}
              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={isSavingLoanSettings}
                  className="px-5 py-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 rounded-lg transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  {isSavingLoanSettings ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Menyimpan Kebijakan...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-4 h-4" />
                      <span>Simpan Kebijakan Kelayakan</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>

          {/* Konfigurasi Stock Opname Bergilir Harian (Blind Cycle Counting) */}
          <div className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden">
            <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/50">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-teal-50 text-teal-600 rounded-xl">
                  <ClipboardCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-800 text-base">
                    Konfigurasi Stock Opname Bergilir Harian (Cycle Counting)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Atur kuota SKU harian per operator kasir untuk audit stok fisik bergilir tanpa menutup toko.
                  </p>
                </div>
              </div>
              <span className="text-xs px-2.5 py-1 bg-teal-50 text-teal-700 font-medium rounded-full border border-teal-100 self-start sm:self-center">
                Blind Cycle Count
              </span>
            </div>

            <form onSubmit={handleSaveOpnameQuota} className="p-6 space-y-4">
              <div className="bg-teal-50/60 border border-teal-200 rounded-lg p-3.5 text-xs text-teal-900 space-y-1">
                <p className="font-semibold">Mekanisme Rotasi Kategori &amp; Pengalihan Otomatis:</p>
                <ul className="list-disc pl-4 space-y-0.5 text-teal-800">
                  <li>Produk aktif disapu berurutan per <strong>Kategori (A → Z)</strong>, dengan produk tanpa kategori di kelompok <strong>Tanpa Kategori</strong> pada urutan akhir.</li>
                  <li>Setiap selesai 1 siklus penuh, penugasan digeser otomatis antar-operator agar seluruh produk teraudit silang.</li>
                  <li>Jika ada operator libur / tidak membuka shift, tugas yang tertunda otomatis dialihkan ke hari kerja berikutnya sesuai batas kuota harian.</li>
                </ul>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-end">
                <div>
                  <label htmlFor="dailyOpnameQuota" className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Kuota Barang Opname Harian per Operator (SKU/Hari) <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      id="dailyOpnameQuota"
                      name="dailyOpnameQuota"
                      type="number"
                      min={0}
                      max={200}
                      step={1}
                      required
                      value={dailyOpnameQuota || ''}
                      onChange={(e) => setDailyOpnameQuota(parseInt(e.target.value, 10) || 0)}
                      className="w-full px-3.5 py-2.5 pr-20 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-600 transition-all font-semibold text-slate-800"
                    />
                    <span className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-xs font-semibold text-slate-400 pointer-events-none">
                      SKU / hari
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {[10, 15, 20, 30, 50].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setDailyOpnameQuota(preset)}
                      className={`px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                        dailyOpnameQuota === preset
                          ? 'bg-teal-600 text-white border-teal-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {preset} SKU
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={isSavingOpnameQuota}
                  className="px-5 py-2.5 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-700 disabled:bg-teal-400 rounded-lg transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSavingOpnameQuota ? 'Menyimpan Kuota...' : 'Simpan Kuota Opname Harian'}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Manajemen & Kontrol Audit Logs */}
          <div
            data-testid="audit-logs-control-card"
            className="bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden"
          >
            <div className="p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/70">
              <div className="flex items-start gap-3">
                <div
                  className={`p-2.5 rounded-xl shrink-0 ${
                    auditLoggingEnabled
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-amber-100 text-amber-700'
                  }`}
                >
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold text-slate-800 text-base">
                      Manajemen &amp; Kontrol Audit Logs
                    </h2>
                    {auditLoggingEnabled ? (
                      <span
                        data-testid="audit-status-badge-active"
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200"
                      >
                        <PlayCircle className="w-3.5 h-3.5" />
                        <span>AKTIF (Mencatat Otomatis)</span>
                      </span>
                    ) : (
                      <span
                        data-testid="audit-status-badge-suspended"
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-300"
                      >
                        <PauseCircle className="w-3.5 h-3.5" />
                        <span>DITANGGUHKAN / SUSPENDED</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                    Tangguhkan sementara sebelum melakukan impor massal saldo awal anggota agar proses impor berjalan jauh lebih cepat dan tabel audit tidak penuh.
                  </p>
                </div>
              </div>

              {/* Saklar Suspend / Aktifkan */}
              <div className="flex items-center gap-3 shrink-0 self-start sm:self-center">
                <span className="text-xs font-semibold text-slate-600">
                  {auditLoggingEnabled ? 'Status: Aktif' : 'Status: Ditangguhkan'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={auditLoggingEnabled}
                  aria-label="Status Pencatatan Audit Logs"
                  data-testid="toggle-audit-logging"
                  disabled={isTogglingAuditLogging}
                  onClick={handleToggleAuditLogging}
                  className={`relative inline-flex h-7 w-13 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-50 disabled:cursor-not-allowed ${
                    auditLoggingEnabled ? 'bg-emerald-600' : 'bg-amber-500'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                      auditLoggingEnabled ? 'translate-x-6' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-5">
              <div
                data-testid="audit-code-bypass-banner"
                className="p-3.5 bg-slate-100 border border-slate-300 rounded-xl text-xs text-slate-800 flex items-start gap-2.5"
              >
                <PauseCircle className="w-4 h-4 text-slate-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <strong className="font-bold">Bypass Level Kode Aktif (0 Query &amp; 0 Row Writes):</strong>{' '}
                  Pencatatan ke tabel <code className="font-mono font-semibold">audit_logs</code> dinonaktifkan langsung di level kode backend (<code className="font-mono font-semibold">writeAuditLog</code> no-op). Klik ikon muat ulang di bawah bila ingin memeriksa sisa data secara manual.
                </div>
              </div>

              {!auditLoggingEnabled && (
                <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5">
                  <PauseCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="leading-relaxed">
                    <strong className="font-bold">Mode Suspend Aktif:</strong> Pencatatan aplikasi ke{' '}
                    <code className="font-mono font-semibold">audit_logs</code> D1 sedang dilewati sementara. Jangan lupa mengaktifkan kembali saklar di atas setelah proses impor massal selesai.
                  </div>
                </div>
              )}

              {/* Statistik & Aksi */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Database className="w-4 h-4 text-slate-500" />
                    <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
                      Total Rekaman Tersimpan
                    </span>
                    <button
                      type="button"
                      onClick={loadAuditOverview}
                      disabled={isLoadingAuditOverview}
                      title="Muat ulang jumlah baris audit_logs"
                      className="p-1 text-slate-400 hover:text-indigo-600 rounded hover:bg-white transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isLoadingAuditOverview ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-2.5">
                    <span
                      data-testid="audit-logs-total-count"
                      className="text-xl font-extrabold text-slate-900"
                    >
                      {auditLogsCount.toLocaleString('id-ID')} baris log
                    </span>
                    {auditLogsOldestDate && auditLogsNewestDate && (
                      <span className="text-[11px] text-slate-500">
                        ({formatAuditTimestampWib(auditLogsOldestDate)} s.d. {formatAuditTimestampWib(auditLogsNewestDate)})
                      </span>
                    )}
                  </div>
                </div>

                {/* Tombol Unduh & Bersihkan */}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="btn-download-audit-xlsx"
                    onClick={handleDownloadAuditLogsExcel}
                    disabled={isExportingAuditExcel || isExportingAuditCsv || isClearingAuditLogs}
                    className="px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {isExportingAuditExcel ? (
                      <>
                        <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        <span>
                          Mengunduh{exportAuditProgress > 0 ? ` (${exportAuditProgress.toLocaleString('id-ID')} baris)` : '...'}
                        </span>
                      </>
                    ) : (
                      <>
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>Download Audit Logs (.xlsx)</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="btn-download-audit-csv"
                    onClick={handleDownloadAuditLogsCsv}
                    disabled={isExportingAuditExcel || isExportingAuditCsv || isClearingAuditLogs}
                    className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 disabled:opacity-50 rounded-lg transition-colors shadow-2xs flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isExportingAuditCsv ? 'Menyiapkan CSV...' : 'Download (.csv)'}</span>
                  </button>

                  <button
                    type="button"
                    data-testid="btn-open-clear-audit-modal"
                    onClick={handleOpenClearAuditModal}
                    disabled={isExportingAuditExcel || isExportingAuditCsv || isClearingAuditLogs}
                    className="px-4 py-2 text-xs font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 disabled:opacity-50 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Clear Audit Logs</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Zona Berbahaya — Reset Data Transaksional */}
          <div
            data-testid="danger-zone-reset-card"
            className="rounded-xl border border-rose-200 bg-rose-50/30 shadow-xs overflow-hidden"
          >
            <div className="p-5 border-b border-rose-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-rose-50/70">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-rose-100 text-rose-700 rounded-xl shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-100 text-rose-700 border border-rose-200 mb-1">
                    Zona Berbahaya — Reset Data Transaksional
                  </span>
                  <h2 className="font-bold text-slate-900 text-base">
                    Reset Seluruh Data Transaksi (Pertahankan Data Master)
                  </h2>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    Mengosongkan seluruh mutasi arus kas, transaksi &amp; rekening simpanan, pinjaman, bon toko, penjualan POS &amp; shift, pembelian/retur, kliring, serta arsip tutup buku/SHU secara atomik — <strong className="text-emerald-700">tanpa menghapus</strong> 9 tabel master inti berikut.
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="btn-open-reset-transactions-modal"
                onClick={handleOpenResetTransactionsModal}
                className="px-4 py-2.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-lg transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer shrink-0"
              >
                <Trash2 className="w-4 h-4" />
                <span>Reset Data Transaksi...</span>
              </button>
            </div>

            <div className="p-5 space-y-3">
              <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>9 Tabel Master Inti yang Dipertahankan (Whitelist 100% Utuh):</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {PRESERVED_MASTER_TABLES.map((table) => (
                  <span
                    key={table.name}
                    title={table.label}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white text-emerald-800 border border-emerald-200 shadow-2xs"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <code className="font-mono font-semibold">{table.name}</code>
                    <span className="text-slate-500 hidden sm:inline">({table.label})</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </>
      )}

      {/* Modal Dialog Form Tambah Kenaikan Tarif Simpanan */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-base">Tambah Kenaikan Tarif Simpanan</h3>
                  <p className="text-xs text-slate-500">Konfigurasi nominal iuran berjenjang untuk periode waktu tertentu</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body Form */}
            <form onSubmit={handleAddTierSubmit} className="p-6 space-y-4 text-sm">
              {/* Jenis Simpanan */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Jenis Simpanan <span className="text-rose-500">*</span>
                </label>
                <select
                  value={newTierForm.deposit_type_code}
                  onChange={e => setNewTierForm({ ...newTierForm, deposit_type_code: e.target.value })}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 font-medium text-slate-800"
                >
                  <option value="POKOK">Simpanan Pokok</option>
                  <option value="WAJIB">Simpanan Wajib</option>
                  <option value="BELANJA">Simpanan Belanja</option>
                  <option value="LEBARAN">Simpanan Hari Raya (Lebaran)</option>
                </select>
              </div>

              {/* Periode Mulai */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Periode Mulai Berlaku <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Bulan Mulai</label>
                    <select
                      value={newTierForm.start_month}
                      onChange={e => setNewTierForm({ ...newTierForm, start_month: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                    >
                      {MONTH_NAMES.map((name, idx) => (
                        <option key={idx + 1} value={idx + 1}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Tahun Mulai</label>
                    <input
                      type="number"
                      min="2000"
                      max="2100"
                      value={newTierForm.start_year}
                      onChange={e => setNewTierForm({ ...newTierForm, start_year: Number(e.target.value) })}
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-medium"
                    />
                  </div>
                </div>
              </div>

              {/* Berlaku Seterusnya Checkbox */}
              <div className="pt-1">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newTierForm.is_forever}
                    onChange={e => setNewTierForm({ ...newTierForm, is_forever: e.target.checked })}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-700">Berlaku Seterusnya (Open-Ended)</span>
                </label>
                <p className="text-[11px] text-slate-400 ml-6.5 mt-0.5">
                  Tarif aktif terus digunakan hingga ada penyesuaian tarif berikutnya di masa depan.
                </p>
              </div>

              {/* Periode Akhir (Hanya jika is_forever == false) */}
              {!newTierForm.is_forever && (
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Periode Akhir Berlaku <span className="text-rose-500">*</span>
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Bulan Akhir</label>
                      <select
                        value={newTierForm.end_month}
                        onChange={e => setNewTierForm({ ...newTierForm, end_month: Number(e.target.value) })}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                      >
                        {MONTH_NAMES.map((name, idx) => (
                          <option key={idx + 1} value={idx + 1}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Tahun Akhir</label>
                      <input
                        type="number"
                        min="2000"
                        max="2100"
                        value={newTierForm.end_year}
                        onChange={e => setNewTierForm({ ...newTierForm, end_year: Number(e.target.value) })}
                        required
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-medium"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Nominal Iuran Baru */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  {newTierForm.deposit_type_code === 'POKOK'
                    ? 'Nominal Simpanan Pokok Baru (Rp) '
                    : 'Nominal Iuran Bulanan Baru (Rp) '}
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-2.5 text-xs font-semibold text-slate-400">Rp</span>
                  <input
                    type="number"
                    min="1000"
                    step="1000"
                    value={newTierForm.monthly_rate}
                    onChange={e => setNewTierForm({ ...newTierForm, monthly_rate: e.target.value })}
                    required
                    placeholder={newTierForm.deposit_type_code === 'POKOK' ? 'Contoh: 100000' : 'Contoh: 200000'}
                    className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-semibold"
                  />
                </div>
              </div>

              {/* Catatan / Dasar Keputusan */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Catatan / Dasar Keputusan (Opsional)
                </label>
                <input
                  type="text"
                  value={newTierForm.notes}
                  onChange={e => setNewTierForm({ ...newTierForm, notes: e.target.value })}
                  placeholder="Contoh: Kenaikan tarif berdasarkan RAT Tahun Buku 2024"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                />
              </div>

              {/* Modal Actions */}
              <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  disabled={isSubmittingTier}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingTier}
                  className="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isSubmittingTier ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Menyimpan...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>Simpan Tarif</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Dialog Form Edit Tarif Simpanan */}
      {editingTier && (
        <div
          data-testid="edit-rate-tier-modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-lg w-full overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
                  <Layers className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-base">Edit Tarif Simpanan</h3>
                  <p className="text-xs text-slate-500">Perbarui nominal iuran atau rentang periode tarif simpanan</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!isSavingEditTier) setEditingTier(null);
                }}
                disabled={isSavingEditTier}
                aria-label="Tutup modal edit tarif"
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body Form */}
            <form onSubmit={handleSaveEditTier} noValidate className="p-6 space-y-4 text-sm">
              {/* Jenis Simpanan */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Jenis Simpanan <span className="text-rose-500">*</span>
                </label>
                <select
                  name="deposit_type_code"
                  aria-label="Jenis Simpanan"
                  value={editTierForm.deposit_type_code}
                  onChange={e => setEditTierForm({ ...editTierForm, deposit_type_code: e.target.value })}
                  disabled={isSavingEditTier}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 font-medium text-slate-800"
                >
                  <option value="POKOK">Simpanan Pokok</option>
                  <option value="WAJIB">Simpanan Wajib</option>
                  <option value="BELANJA">Simpanan Belanja</option>
                  <option value="LEBARAN">Simpanan Hari Raya (Lebaran)</option>
                </select>
              </div>

              {/* Periode Mulai */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Periode Mulai Berlaku <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Bulan Mulai</label>
                    <select
                      name="start_month"
                      aria-label="Bulan Mulai"
                      value={editTierForm.start_month}
                      onChange={e => setEditTierForm({ ...editTierForm, start_month: Number(e.target.value) })}
                      disabled={isSavingEditTier}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                    >
                      {MONTH_NAMES.map((name, idx) => (
                        <option key={idx + 1} value={idx + 1}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Tahun Mulai</label>
                    <input
                      name="start_year"
                      aria-label="Tahun Mulai"
                      type="number"
                      min="1900"
                      max="2100"
                      value={editTierForm.start_year}
                      onChange={e => setEditTierForm({ ...editTierForm, start_year: Number(e.target.value) })}
                      disabled={isSavingEditTier}
                      required
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-medium"
                    />
                  </div>
                </div>
              </div>

              {/* Berlaku Seterusnya Checkbox */}
              <div className="pt-1">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    name="is_forever"
                    aria-label="Berlaku Seterusnya"
                    type="checkbox"
                    checked={editTierForm.is_forever}
                    onChange={e =>
                      setEditTierForm({
                        ...editTierForm,
                        is_forever: e.target.checked,
                        ...(e.target.checked ? { end_year: '', end_month: '' } : {})
                      })
                    }
                    disabled={isSavingEditTier}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-slate-700">Berlaku Seterusnya (Open-Ended)</span>
                </label>
                <p className="text-[11px] text-slate-400 ml-6.5 mt-0.5">
                  Tarif aktif terus digunakan hingga ada penyesuaian tarif berikutnya di masa depan.
                </p>
              </div>

              {/* Periode Akhir (Hanya jika is_forever == false) */}
              {!editTierForm.is_forever && (
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Periode Akhir Berlaku (Opsional)
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Bulan Akhir</label>
                      <select
                        name="end_month"
                        aria-label="Bulan Akhir"
                        value={editTierForm.end_month}
                        onChange={e => setEditTierForm({ ...editTierForm, end_month: e.target.value })}
                        disabled={isSavingEditTier}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                      >
                        <option value="">-- Pilih Bulan --</option>
                        {MONTH_NAMES.map((name, idx) => (
                          <option key={idx + 1} value={String(idx + 1)}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-500 mb-1">Tahun Akhir</label>
                      <input
                        name="end_year"
                        aria-label="Tahun Akhir"
                        type="number"
                        min="1900"
                        max="2100"
                        value={editTierForm.end_year}
                        onChange={e => setEditTierForm({ ...editTierForm, end_year: e.target.value })}
                        disabled={isSavingEditTier}
                        placeholder="Contoh: 2026"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-medium"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Nominal Iuran */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  {editTierForm.deposit_type_code === 'POKOK'
                    ? 'Nominal Simpanan Pokok (Rp) '
                    : 'Nominal Iuran Bulanan (Rp) '}
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <span className="absolute left-3.5 top-2.5 text-xs font-semibold text-slate-400">Rp</span>
                  <input
                    name="monthly_rate"
                    aria-label="Nominal Iuran Bulanan"
                    type="number"
                    min="1"
                    step="any"
                    value={editTierForm.monthly_rate}
                    onChange={e => setEditTierForm({ ...editTierForm, monthly_rate: e.target.value })}
                    disabled={isSavingEditTier}
                    required
                    placeholder={editTierForm.deposit_type_code === 'POKOK' ? 'Contoh: 100000' : 'Contoh: 200000'}
                    className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800 font-semibold"
                  />
                </div>
              </div>

              {/* Catatan / Dasar Keputusan */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Catatan / Dasar Keputusan (Opsional)
                </label>
                <input
                  name="notes"
                  aria-label="Catatan / Dasar Keputusan"
                  type="text"
                  value={editTierForm.notes}
                  onChange={e => setEditTierForm({ ...editTierForm, notes: e.target.value })}
                  disabled={isSavingEditTier}
                  placeholder="Contoh: Kenaikan tarif berdasarkan RAT Tahun Buku 2024"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 text-slate-800"
                />
              </div>

              {/* Modal Actions */}
              <div className="pt-4 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingTier(null)}
                  disabled={isSavingEditTier}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSavingEditTier}
                  className="px-5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingEditTier ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Menyimpan...</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-3.5 h-3.5" />
                      <span>Simpan Perubahan</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Kebijakan Strategis (Keputusan RAT) */}
      {isConfirmModalOpen && (
        <div
          data-testid="critical-confirm-modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-fadeIn"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-amber-50/70">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-amber-100 text-amber-700 rounded-xl">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-800 text-base">Konfirmasi Perubahan Batas Kelayakan Pinjaman</h3>
                  <p className="text-xs text-amber-800 font-medium">Tindakan Kritis • Keputusan RAT</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelConfirmModal}
                disabled={isSavingLoanSettings}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                title="Tutup dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleConfirmCriticalThresholdChange();
              }}
              className="p-6 space-y-5 text-sm"
            >
              {/* Peringatan Dampak */}
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-3">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-bold text-rose-900 block mb-0.5">Peringatan Dampak Kritis:</span>
                  Perubahan ini merupakan keputusan strategis hasil RAT. Angka baru ini akan langsung memengaruhi analisis kelayakan pengajuan pinjaman seluruh anggota selanjutnya.
                </div>
              </div>

              {/* Badging & Diff Nominal */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2.5">
                  Perbandingan Ambang Batas Minimum THP:
                </div>
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 bg-white p-3.5 rounded-lg border border-slate-200/80 shadow-2xs">
                  <div className="w-full sm:w-auto text-center sm:text-left">
                    <span className="block text-[11px] text-slate-400 font-medium">Nominal Lama</span>
                    <span
                      data-testid="diff-old-nominal"
                      className="font-bold text-slate-700 text-sm line-through decoration-rose-500/70"
                    >
                      {formatRupiah(initialMinThp)}
                    </span>
                  </div>
                  <div className="flex items-center justify-center p-1.5 bg-slate-100 rounded-full text-slate-400">
                    <ArrowRight className="w-4 h-4" />
                  </div>
                  <div className="w-full sm:w-auto text-center sm:text-right">
                    <span className="block text-[11px] text-emerald-600 font-semibold">Nominal Baru</span>
                    <span
                      data-testid="diff-new-nominal"
                      className="font-extrabold text-emerald-700 text-base"
                    >
                      {formatRupiah(minRemainingThp)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Type-to-Confirm Input */}
              <div className="space-y-2">
                <label htmlFor="confirmKeywordInput" className="block text-xs font-semibold text-slate-700">
                  Ketik <span className="font-mono font-bold text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">SETUJU</span> untuk mengonfirmasi perubahan kebijakan:
                </label>
                <input
                  id="confirmKeywordInput"
                  data-testid="confirm-keyword-input"
                  type="text"
                  value={confirmationInputText}
                  onChange={(e) => setConfirmationInputText(e.target.value)}
                  placeholder="Ketik SETUJU di sini"
                  className="w-full px-4 py-2.5 font-mono text-center uppercase tracking-widest text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-600 font-bold text-slate-800 transition-all placeholder:font-sans placeholder:normal-case placeholder:tracking-normal placeholder:text-slate-400"
                  autoFocus
                />
                <p className="text-[11px] text-slate-400 text-center">
                  Frasa verifikasi bersifat case-insensitive (huruf besar atau kecil diterima).
                </p>
              </div>

              {/* Modal Actions */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  data-testid="btn-cancel-critical-threshold"
                  onClick={handleCancelConfirmModal}
                  disabled={isSavingLoanSettings}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  data-testid="btn-confirm-critical-threshold"
                  disabled={confirmationInputText.trim().toUpperCase() !== 'SETUJU' || isSavingLoanSettings}
                  className="px-5 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isSavingLoanSettings ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Menerapkan Kebijakan...</span>
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Konfirmasi & Terapkan Kebijakan</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Bersihkan Seluruh Audit Logs */}
      {isClearAuditModalOpen && (
        <div
          data-testid="clear-audit-logs-modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-lg w-full overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-rose-100 flex items-center justify-between bg-rose-50/80">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-rose-100 text-rose-700 rounded-xl">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">
                    Konfirmasi Bersihkan Audit Logs
                  </h3>
                  <p className="text-xs text-rose-700 font-medium">
                    Tindakan Permanen • Tabel audit_logs D1
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseClearAuditModal}
                disabled={isClearingAuditLogs || isExportingAuditExcel}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-rose-100/70 transition-colors cursor-pointer disabled:opacity-50"
                title="Tutup dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleConfirmClearAuditLogs} className="p-6 space-y-4 text-sm">
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-3">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-bold text-rose-900 block mb-0.5">
                    Peringatan Penghapusan Permanen:
                  </span>
                  Sebanyak <strong>{auditLogsCount.toLocaleString('id-ID')} baris log</strong> di{' '}
                  <code className="font-mono font-semibold">audit_logs</code> D1 akan dihapus secara permanen. Setelah dibersihkan, sistem akan menyisakan 1 baris penanda akuntabilitas bahwa riwayat audit telah dibersihkan.
                </div>
              </div>

              {/* Unduh Cadangan Cepat + Opsi Centang */}
              <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    Simpan Arsip Cadangan Sebelum Hapus
                  </span>
                  <button
                    type="button"
                    data-testid="btn-backup-audit-before-clear"
                    onClick={handleDownloadAuditLogsExcel}
                    disabled={isExportingAuditExcel || isClearingAuditLogs}
                    className="px-3 py-1.5 text-xs font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>{isExportingAuditExcel ? 'Mengunduh...' : 'Unduh Cadangan Excel Dulu'}</span>
                  </button>
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={downloadBackupBeforeClear}
                    onChange={(e) => setDownloadBackupBeforeClear(e.target.checked)}
                    disabled={isClearingAuditLogs}
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300 cursor-pointer"
                  />
                  <span className="text-xs text-slate-700 font-medium">
                    Unduh cadangan Excel (.xlsx) terlebih dahulu sebelum menghapus
                  </span>
                </label>
              </div>

              {/* Input Konfirmasi Ketik HAPUS AUDIT */}
              <div className="space-y-2">
                <label htmlFor="clearAuditPhraseInput" className="block text-xs font-semibold text-slate-700">
                  Ketik{' '}
                  <span className="font-mono font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                    {CLEAR_AUDIT_CONFIRMATION_PHRASE}
                  </span>{' '}
                  untuk mengaktifkan tombol penghapusan:
                </label>
                <input
                  id="clearAuditPhraseInput"
                  data-testid="clear-audit-phrase-input"
                  type="text"
                  value={clearAuditPhraseInput}
                  onChange={(e) => setClearAuditPhraseInput(e.target.value)}
                  disabled={isClearingAuditLogs}
                  placeholder={CLEAR_AUDIT_CONFIRMATION_PHRASE}
                  className="w-full px-4 py-2.5 font-mono text-center tracking-wider text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600 font-bold text-slate-800 transition-all placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-400 disabled:bg-slate-100"
                  autoFocus
                />
                <p className="text-[11px] text-slate-500 text-center">
                  Harus diketik persis huruf kapital: <code className="font-mono font-semibold">{CLEAR_AUDIT_CONFIRMATION_PHRASE}</code>
                </p>
              </div>

              {/* Modal Actions */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  data-testid="btn-cancel-clear-audit"
                  onClick={handleCloseClearAuditModal}
                  disabled={isClearingAuditLogs}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  data-testid="btn-confirm-clear-audit"
                  disabled={clearAuditPhraseInput.trim() !== CLEAR_AUDIT_CONFIRMATION_PHRASE || isClearingAuditLogs}
                  className="px-5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isClearingAuditLogs ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Membersihkan Audit Logs...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Ya, Bersihkan Semua Audit Logs</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Konfirmasi Kritis Reset Data Transaksional */}
      {isResetTransactionsModalOpen && (
        <div
          data-testid="reset-transactions-modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 max-w-xl w-full max-h-[90vh] overflow-y-auto">
            {/* Modal Header */}
            <div className="p-5 border-b border-rose-100 flex items-center justify-between bg-rose-50/80 sticky top-0 z-10">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-rose-100 text-rose-700 rounded-xl">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-slate-900 text-base">
                    Konfirmasi Reset Seluruh Data Transaksi
                  </h3>
                  <p className="text-xs text-rose-700 font-medium">
                    Zona Berbahaya • Tindakan Permanen
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseResetTransactionsModal}
                disabled={isResettingTransactions}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-rose-100/70 transition-colors cursor-pointer disabled:opacity-50"
                title="Tutup dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <form onSubmit={handleExecuteTransactionalReset} className="p-6 space-y-5 text-sm">
              {/* Daftar 9 Tabel Master yang Dipertahankan */}
              <div className="space-y-2.5">
                <div className="text-xs font-bold text-emerald-800 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>9 Tabel Master yang Dipertahankan (Aman):</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {PRESERVED_MASTER_TABLES.map((table) => (
                    <div
                      key={table.name}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs"
                    >
                      <span className="font-medium truncate">{table.label}</span>
                      <code className="font-mono font-bold text-[11px] bg-white/80 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                        {table.name}
                      </code>
                    </div>
                  ))}
                </div>
              </div>

              {/* Statistik Data Transaksi Saat Ini */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 flex items-center gap-1.5">
                    <Database className="w-4 h-4 text-slate-500" />
                    <span>Estimasi Data Transaksi yang Akan Dikosongkan</span>
                  </span>
                  {!isLoadingResetPreview && resetPreview && (
                    <span className="font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                      {resetPreview.totalRows.toLocaleString('id-ID')} baris
                    </span>
                  )}
                </div>

                {isLoadingResetPreview ? (
                  <div className="text-xs text-slate-500 flex items-center gap-2 py-1">
                    <div className="w-3.5 h-3.5 border-2 border-slate-300 border-t-rose-600 rounded-full animate-spin" />
                    <span>Menghitung jumlah baris transaksi saat ini...</span>
                  </div>
                ) : resetPreview ? (
                  resetPreview.totalRows > 0 ? (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {resetPreview.tables
                        .filter((item) => item.count > 0)
                        .map((item) => (
                          <span
                            key={item.table}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-white border border-slate-200 text-slate-700"
                          >
                            <span>{item.label}:</span>
                            <strong className="text-rose-700">{item.count.toLocaleString('id-ID')}</strong>
                          </span>
                        ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      Belum ada data transaksi tercatat pada tabel utama.
                    </p>
                  )
                ) : (
                  <p className="text-xs text-slate-500">
                    Seluruh tabel di luar daftar 9 tabel master akan dikosongkan.
                  </p>
                )}
              </div>

              {/* Peringatan Permanen */}
              <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-start gap-3">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-bold text-rose-900 block mb-0.5">
                    Peringatan Penghapusan Permanen:
                  </span>
                  Seluruh riwayat transaksi di skema <code className="font-mono font-semibold">public</code> di luar 9 tabel master di atas akan dikosongkan secara permanen (<code className="font-mono">TRUNCATE ... CASCADE</code>) dan tidak dapat dikembalikan. Status anggota yang sempat <code className="font-mono">RESIGNED</code> atau nonaktif akan dipulihkan ke <code className="font-mono font-semibold">ACTIVE</code>.
                </div>
              </div>

              {/* Input Frasa Verifikasi */}
              <div className="space-y-2">
                <label htmlFor="resetTransactionsPhraseInput" className="block text-xs font-semibold text-slate-700">
                  Ketik <span className="font-mono font-bold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">&quot;{RESET_CONFIRMATION_PHRASE}&quot;</span> untuk membuka tombol eksekusi
                </label>
                <input
                  id="resetTransactionsPhraseInput"
                  data-testid="reset-phrase-input"
                  type="text"
                  value={resetPhraseInput}
                  onChange={(e) => setResetPhraseInput(e.target.value)}
                  disabled={isResettingTransactions}
                  placeholder={RESET_CONFIRMATION_PHRASE}
                  className="w-full px-4 py-2.5 font-mono text-center tracking-wider text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-rose-500/30 focus:border-rose-600 font-bold text-slate-800 transition-all placeholder:font-sans placeholder:font-normal placeholder:tracking-normal placeholder:text-slate-400 disabled:bg-slate-100"
                  autoFocus
                />
                <p className="text-[11px] text-slate-500 text-center">
                  Harus diketik persis huruf kapital: <code className="font-mono font-semibold">{RESET_CONFIRMATION_PHRASE}</code>
                </p>
              </div>

              {/* Modal Actions */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  data-testid="btn-cancel-reset-transactions"
                  onClick={handleCloseResetTransactionsModal}
                  disabled={isResettingTransactions}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  data-testid="btn-confirm-reset-transactions"
                  disabled={resetPhraseInput.trim() !== RESET_CONFIRMATION_PHRASE || isResettingTransactions}
                  className="px-5 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isResettingTransactions ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>Mengosongkan Data Transaksi...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Kosongkan Data Transaksi Sekarang</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BulkLebaranRateImportModal
        isOpen={isBulkLebaranModalOpen}
        onClose={() => setIsBulkLebaranModalOpen(false)}
        onSuccess={() => {
          loadRateTiers();
        }}
      />
    </div>
        </DataOriginScope>
    </AdminLayout>
  );
}

export { PengaturanKoperasi };

