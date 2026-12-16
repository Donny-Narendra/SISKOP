import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import AdminLayout from '../../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../../components/common/DataOriginScope';
import {
  FileSpreadsheet,
  Printer,
  RefreshCcw,
  Calendar,
  Wallet,
  TrendingUp,
  Package,
  AlertTriangle,
  Store,
  Loader2,
  ChevronRight,
  ShoppingCart,
  BadgeDollarSign,
  BarChart2,
  Clock,
  CheckCircle2,
  Receipt,
  Eye,
  X,
  Upload,
  Download,
  ChevronLeft,
  Search
} from 'lucide-react';
import SaleReceiptModal from '../../../components/admin/SaleReceiptModal';
import {
  loadSyncedRetailEod,
  loadSyncedFastMovingProducts,
  getSyncedStockValuation,
  computeEodTotalsFromTransactions,
  filterRetailTransactions,
  paginateRetailTransactions,
  checkDuplicateHistoricalSalesInvoices,
  importHistoricalSalesBatch,
  type RetailSyncMetadata,
  type EndOfDayReport,
  type FastMovingProduct,
  type StockValuation,
  type CashierShift,
  type HistoricalSalesImportProgress
} from '../../../services/retail-report.service';
import { getTodayJakartaYmd } from '../../../utils/retailReportCache';
import { exportRetailToExcel, exportRetailReportToPdf, exportSalesLogToExcel } from '../../../utils/retailExporter';
import {
  parseHistoricalSalesExcel,
  applyExistingInvoicesToSalesAnalysis,
  downloadHistoricalSalesTemplate,
  type ParsedHistoricalSalesResult,
  type AnalyzedSalesRow
} from '../../../utils/retailImporter';
import {
  exportMarkedImportAnalysisExcel,
  type MarkedImportRowStatus
} from '../../../utils/markedExcelAnalysisExporter';
import { getKoperasiProfile, KoperasiProfile, DEFAULT_KOPERASI_PROFILE } from '../../../services/settingsService';
import { useFeedback } from '../../../context/FeedbackContext';
import { ZReportSlip } from '../../../components/pos/ZReportSlip';

// ─── Helpers ─────────────────────────────────────────────────────────────────
const formatRp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');
const today = getTodayJakartaYmd();
const startOfMonth = `${today.slice(0, 8)}01`;
const DETAIL_PAGE_SIZE = 50;

type TabKey = 'tutup-kasir' | 'terlaris' | 'stok';

export type RetailPeriodSyncMeta = RetailSyncMetadata;

export interface LaporanRetailProps {
  initialEodData?: EndOfDayReport | null;
  initialShifts?: CashierShift[];
  initialFastMoving?: FastMovingProduct[];
  initialStockData?: StockValuation | null;
  initialSyncMeta?: RetailSyncMetadata | null;
  initialActiveTab?: TabKey;
  initialLoading?: boolean;
  initialSearchQuery?: string;
  initialSalesPage?: number;
  initialSalesPageSize?: number;
  initialStartDate?: string;
  initialEndDate?: string;
}

export function formatRetailSyncBadgeLabel(syncMeta: RetailSyncMetadata): string {
  const parsed = syncMeta?.syncedAt ? new Date(syncMeta.syncedAt) : null;
  const hhmm =
    parsed && !Number.isNaN(parsed.getTime())
      ? `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`
      : '--:--';
  return `Cache Periode • Sinkron ${hhmm}`;
}

const navLinkClass = (isActive: boolean) =>
  `whitespace-nowrap py-4 px-1 border-b-2 font-medium text-sm flex items-center gap-2 transition-colors ${
    isActive
      ? 'border-[#0D9488] text-[#0D9488]'
      : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
  }`;

const metricCard = (
  label: string,
  value: string,
  sub: string,
  accentColor = '#0D9488',
  testId?: string
) => (
  <div
    className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm flex flex-col justify-between"
    style={{ borderLeftColor: accentColor, borderLeftWidth: 4 }}
  >
    <div data-origin-static="true" className="text-sm font-medium mb-2">{label}</div>
    <DataOriginValue
      origin="VIRTUAL_COMPUTED"
      as="div"
      {...(testId ? { 'data-testid': testId } : {})}
      className="text-2xl font-semibold"
    >
      {value}
    </DataOriginValue>
    <div data-origin-static="true" className="text-xs mt-2">{sub}</div>
  </div>
);

// ─── Badge helpers ────────────────────────────────────────────────────────────
function StockBadge({ status }: { status: string }) {
  const map: Record<string, { bg: string; text: string; label: string }> = {
    aman:   { bg: 'bg-[#ECFDF5]', text: 'text-[#047857]', label: 'Aman' },
    kritis: { bg: 'bg-[#FEE2E2]', text: 'text-[#991B1B]', label: 'Kritis' },
    habis:  { bg: 'bg-[#FEE2E2]', text: 'text-[#991B1B]', label: 'Habis' },
  };
  const s = map[status] ?? { bg: 'bg-slate-100', text: 'text-slate-600', label: status };
  return (
    <span className={`px-2 py-1 rounded text-xs font-semibold ${s.bg} ${s.text}`}>
      {s.label}
    </span>
  );
}

const formatDateTime = (dateStr?: string | null) => {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    return d.toLocaleString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return dateStr;
  }
};

function ShiftDifferenceBadge({ diff }: { diff: number }) {
  if (diff === 0) {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
        Seimbang (Rp 0)
      </span>
    );
  }
  if (diff > 0) {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
        <TrendingUp className="w-3.5 h-3.5 text-blue-600" />
        Surplus (+{formatRp(diff)})
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
      Defisit (-{formatRp(Math.abs(diff))})
    </span>
  );
}

function ShiftStatusBadge({ status }: { status: 'open' | 'closed' }) {
  if (status === 'open') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-amber-100 text-amber-800">
        <Clock className="w-3 h-3 text-amber-700 animate-pulse" />
        Sesi Aktif
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-emerald-100 text-emerald-800">
      <CheckCircle2 className="w-3 h-3 text-emerald-700" />
      Ditutup
    </span>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function LaporanRetail(props: LaporanRetailProps = {}) {
  const {
    initialEodData,
    initialShifts,
    initialFastMoving,
    initialStockData,
    initialSyncMeta = null,
    initialActiveTab = 'tutup-kasir',
    initialLoading,
    initialSearchQuery = '',
    initialSalesPage = 1,
    initialSalesPageSize = 25,
    initialStartDate = today,
    initialEndDate = today,
  } = props;

  const { showToast } = useFeedback();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const [activeTab, setActiveTab] = useState<TabKey>(initialActiveTab);
  const activeTabRef = useRef<TabKey>(activeTab);
  activeTabRef.current = activeTab;

  // Filters
  const [startDate, setStartDate] = useState(initialStartDate);
  const [endDate, setEndDate] = useState(initialEndDate);
  const currentPeriodKey = `${startDate}__${endDate}`;

  // Data state
  const [eodData, setEodData] = useState<EndOfDayReport | null>(initialEodData ?? null);
  const [fastMoving, setFastMoving] = useState<FastMovingProduct[]>(initialFastMoving ?? []);
  const [fastMovingLoadedKey, setFastMovingLoadedKey] = useState<string | null>(
    initialFastMoving !== undefined ? `${initialStartDate}__${initialEndDate}` : null
  );
  const [stockData, setStockData] = useState<StockValuation | null>(initialStockData ?? null);
  const stockDataRef = useRef<StockValuation | null>(stockData);
  stockDataRef.current = stockData;
  const [shiftHistory, setShiftHistory] = useState<CashierShift[]>(
    initialShifts ?? initialEodData?.shifts ?? []
  );
  const [syncMeta, setSyncMeta] = useState<RetailSyncMetadata | null>(initialSyncMeta ?? null);
  const [selectedShiftForZReport, setSelectedShiftForZReport] = useState<CashierShift | null>(null);
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [koperasiProfile, setKoperasiProfile] = useState<KoperasiProfile>(DEFAULT_KOPERASI_PROFILE);

  // In-memory search & pagination for Log Transaksi Penjualan
  const [salesSearchQuery, setSalesSearchQuery] = useState(initialSearchQuery);
  const [salesPage, setSalesPage] = useState<number>(initialSalesPage);
  const [salesPageSize, setSalesPageSize] = useState<number>(initialSalesPageSize);

  // Loading / error
  const [loading, setLoading] = useState(initialLoading ?? false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [fastMovingLoading, setFastMovingLoading] = useState(false);
  const [stockLoading, setStockLoading] = useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isExportingSalesExcel, setIsExportingSalesExcel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const skipInitialLoad = initialEodData !== undefined || initialLoading === false;

  // Import Excel Riwayat Penjualan state
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importFileObj, setImportFileObj] = useState<File | null>(null);
  const [autoSkuWhenEmpty, setAutoSkuWhenEmpty] = useState(true);
  const [parsedImportData, setParsedImportData] = useState<ParsedHistoricalSalesResult | null>(null);
  const [importFileName, setImportFileName] = useState('');
  const [isParsingImport, setIsParsingImport] = useState(false);
  const [isCheckingDuplicates, setIsCheckingDuplicates] = useState(false);
  const [duplicateCheckWarning, setDuplicateCheckWarning] = useState<string | null>(null);
  const [duplicateCheckResult, setDuplicateCheckResult] = useState<{
    existingInvoices: string[];
    existingCount: number;
  } | null>(null);
  const [isImportingSales, setIsImportingSales] = useState(false);
  const [syncImportToCashFlow, setSyncImportToCashFlow] = useState(false);
  const [importProgress, setImportProgress] = useState<HistoricalSalesImportProgress | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [isExportingAnalysis, setIsExportingAnalysis] = useState(false);
  const [isDetailViewerOpen, setIsDetailViewerOpen] = useState(false);
  const [detailFilterStatus, setDetailFilterStatus] = useState<'ALL' | MarkedImportRowStatus>('ALL');
  const [detailPage, setDetailPage] = useState(1);

  // Pagination for out-of-stock products table
  const [outOfStockPage, setOutOfStockPage] = useState<number>(1);
  const [outOfStockPageSize, setOutOfStockPageSize] = useState<number>(10);

  const inventoryProducts = stockData?.items ?? [];

  const outOfStockProducts = useMemo(() => {
    return (inventoryProducts || [])
      .filter((item: any) => Number(item.stock ?? 0) <= 0)
      .sort((a: any, b: any) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [inventoryProducts]);

  const totalOutOfStock = outOfStockProducts.length;
  const totalOutOfStockPages = Math.max(1, Math.ceil(totalOutOfStock / outOfStockPageSize));
  const outOfStockStartIndex = (outOfStockPage - 1) * outOfStockPageSize;
  const outOfStockEndIndex = Math.min(outOfStockStartIndex + outOfStockPageSize, totalOutOfStock);
  const paginatedOutOfStockProducts = useMemo(
    () => outOfStockProducts.slice(outOfStockStartIndex, outOfStockEndIndex),
    [outOfStockProducts, outOfStockStartIndex, outOfStockEndIndex]
  );

  const computedEodTotals = useMemo(() => {
    const txs = eodData?.transactions ?? [];
    if (txs.length > 0) {
      return computeEodTotalsFromTransactions(txs);
    }
    return {
      totalOmzet: eodData?.totalOmzet ?? 0,
      totalDiscount: eodData?.totalDiscount ?? 0,
      totalSubtotal: eodData?.totalSubtotal ?? 0,
      paidCash: eodData?.paidCash ?? 0,
      paidDeposit: eodData?.paidDeposit ?? 0,
      paidCredit: eodData?.paidCredit ?? 0,
      totalHpp: eodData?.totalHpp ?? 0,
      labaKotor: eodData?.labaKotor ?? 0,
    };
  }, [eodData]);

  const filteredTransactions = useMemo(
    () => filterRetailTransactions(eodData?.transactions ?? [], salesSearchQuery),
    [eodData?.transactions, salesSearchQuery]
  );

  const paginatedSales = useMemo(
    () => paginateRetailTransactions(filteredTransactions, salesPage, salesPageSize),
    [filteredTransactions, salesPage, salesPageSize]
  );

  // Fetch Koperasi Profile on mount for Z-Report branding
  useEffect(() => {
    if (skipInitialLoad) return;
    getKoperasiProfile()
      .then(p => {
        if (p) setKoperasiProfile(p);
      })
      .catch(() => {});
  }, [skipInitialLoad]);

  const loadEodSection = useCallback(
    async (options?: {
      forceDeltaCheck?: boolean;
      forceFullRefresh?: boolean;
      showFeedback?: boolean;
    }) => {
      const isManualSync = Boolean(options?.forceDeltaCheck || options?.forceFullRefresh);
      if (isManualSync) {
        setIsSyncing(true);
      } else {
        setLoading(true);
      }
      setError(null);
      try {
        const res = await loadSyncedRetailEod(startDate, endDate, {
          forceDeltaCheck: options?.forceDeltaCheck,
          forceFullRefresh: options?.forceFullRefresh,
        });
        setEodData(res.report);
        setShiftHistory(res.shifts);
        setSyncMeta(res.syncMeta);
        setSalesPage(1);

        if (options?.forceFullRefresh || res.syncMeta.deltaCount > 0) {
          setFastMovingLoadedKey(null);
        }

        if (options?.showFeedback) {
          if (res.syncMeta.deltaCount > 0) {
            showToastRef.current(
              `Sinkronisasi POS berhasil: ${res.syncMeta.deltaCount} transaksi baru/diperbarui.`,
              'success'
            );
          } else {
            showToastRef.current('Data periode sudah terbaru (0 perubahan).', 'info');
          }
        }
        return res;
      } catch (e: any) {
        const errMsg = e?.message || 'Gagal memuat data laporan retail. Periksa koneksi server.';
        console.error('Error loading retail report:', e);
        setError(errMsg);
        showToastRef.current(errMsg, 'error');
        return null;
      } finally {
        if (isManualSync) {
          setIsSyncing(false);
        } else {
          setLoading(false);
        }
      }
    },
    [startDate, endDate]
  );

  const loadFastMovingSection = useCallback(
    async (options?: { forceRefresh?: boolean }) => {
      setFastMovingLoading(true);
      try {
        const res = await loadSyncedFastMovingProducts(startDate, endDate, {
          forceRefresh: options?.forceRefresh,
        });
        setFastMoving(res.items);
        setFastMovingLoadedKey(`${startDate}__${endDate}`);
        return res.items;
      } catch (e: any) {
        const errMsg = e?.message || 'Gagal memuat daftar produk terlaris.';
        console.error('Error loading fast moving products:', e);
        showToastRef.current(errMsg, 'error');
        return null;
      } finally {
        setFastMovingLoading(false);
      }
    },
    [startDate, endDate]
  );

  const loadStockSection = useCallback(
    async (options?: { forceDeltaCheck?: boolean; forceFullRefresh?: boolean }) => {
      setStockLoading(true);
      try {
        const res = await getSyncedStockValuation({
          forceDeltaCheck: options?.forceDeltaCheck,
          forceFullRefresh: options?.forceFullRefresh,
        });
        setStockData(res.valuation);
        setOutOfStockPage(1);
        return res.valuation;
      } catch (e: any) {
        const errMsg = e?.message || 'Gagal memuat valuasi stok produk.';
        console.error('Error loading stock valuation:', e);
        showToastRef.current(errMsg, 'error');
        return null;
      } finally {
        setStockLoading(false);
      }
    },
    []
  );

  // Auto-load EOD on mount and when dates change (lazy-loading Tab 2/Tab 3 only if currently active)
  useEffect(() => {
    if (skipInitialLoad) return;
    setFastMovingLoadedKey(null);
    void loadEodSection();
    if (activeTabRef.current === 'terlaris') {
      void loadFastMovingSection();
    } else if (activeTabRef.current === 'stok' && !stockDataRef.current) {
      void loadStockSection();
    }
  }, [skipInitialLoad, startDate, endDate, loadEodSection, loadFastMovingSection, loadStockSection]);

  const handleTabChange = (nextTab: TabKey) => {
    setActiveTab(nextTab);
    if (nextTab === 'terlaris' && fastMovingLoadedKey !== currentPeriodKey) {
      void loadFastMovingSection();
    } else if (nextTab === 'stok') {
      void loadStockSection();
    }
  };

  const handleSyncRetail = async (options: {
    forceDeltaCheck?: boolean;
    forceFullRefresh?: boolean;
  }) => {
    const eodRes = await loadEodSection({
      forceDeltaCheck: options.forceDeltaCheck,
      forceFullRefresh: options.forceFullRefresh,
      showFeedback: true,
    });

    if (activeTabRef.current === 'terlaris') {
      await loadFastMovingSection({
        forceRefresh: Boolean(options.forceFullRefresh || (eodRes && eodRes.syncMeta.deltaCount > 0)),
      });
    } else if (activeTabRef.current === 'stok') {
      await loadStockSection({
        forceDeltaCheck: options.forceDeltaCheck,
        forceFullRefresh: options.forceFullRefresh,
      });
    }
  };

  // Preset buttons
  const applyPreset = (preset: 'today' | 'yesterday' | 'month') => {
    const latestToday = getTodayJakartaYmd();
    const currentMonthStart = `${latestToday.slice(0, 8)}01`;
    setSalesPage(1);
    if (preset === 'today') {
      setStartDate(latestToday);
      setEndDate(latestToday);
    } else if (preset === 'yesterday') {
      const noonUtc = new Date(`${latestToday}T12:00:00Z`);
      const yesterdayYmd = new Date(noonUtc.getTime() - 86_400_000).toISOString().slice(0, 10);
      setStartDate(yesterdayYmd);
      setEndDate(yesterdayYmd);
    } else {
      setStartDate(currentMonthStart);
      setEndDate(latestToday);
    }
  };

  const handleExportExcel = async () => {
    setIsExportingExcel(true);
    try {
      let resolvedFast = fastMoving;
      if (fastMovingLoadedKey !== currentPeriodKey) {
        const fastRes = await loadSyncedFastMovingProducts(startDate, endDate);
        resolvedFast = fastRes.items;
        setFastMoving(fastRes.items);
        setFastMovingLoadedKey(currentPeriodKey);
      }

      let resolvedStock = stockData;
      if (!resolvedStock) {
        const stockRes = await getSyncedStockValuation();
        resolvedStock = stockRes.valuation;
        setStockData(stockRes.valuation);
      }

      await exportRetailToExcel({ startDate, endDate }, eodData, resolvedFast, resolvedStock, shiftHistory);
      showToastRef.current('Laporan retail berhasil diekspor ke Excel.', 'success');
    } catch (err: any) {
      console.error('Error exporting retail Excel:', err);
      showToastRef.current(err?.message || 'Gagal mengekspor laporan retail ke Excel.', 'error');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleExportSalesLogExcel = async () => {
    const salesLog = eodData?.transactions ?? [];
    if (salesLog.length === 0) {
      showToast('Tidak ada transaksi pada periode yang dipilih.', 'info');
      return;
    }

    setIsExportingSalesExcel(true);
    try {
      await exportSalesLogToExcel(salesLog, { startDate, endDate }, koperasiProfile);
      showToast('Log transaksi penjualan berhasil diekspor ke Excel.', 'success');
    } catch (err: any) {
      console.error('Error exporting sales log to Excel:', err);
      showToast(err?.message || 'Gagal mengekspor log transaksi ke Excel.', 'error');
    } finally {
      setIsExportingSalesExcel(false);
    }
  };

  const existingInvoiceSet = useMemo(
    () =>
      new Set(
        duplicateCheckResult?.existingInvoices ??
          parsedImportData?.existingInvoiceNumbers ??
          []
      ),
    [duplicateCheckResult, parsedImportData]
  );

  const invoicesToImport = useMemo(
    () =>
      (parsedImportData?.invoices ?? []).filter(
        (inv) => !existingInvoiceSet.has(inv.notaNo)
      ),
    [parsedImportData, existingInvoiceSet]
  );

  const importableItemRowsCount = useMemo(
    () => invoicesToImport.reduce((sum, inv) => sum + inv.items.length, 0),
    [invoicesToImport]
  );

  const importableOmzet = useMemo(
    () => invoicesToImport.reduce((sum, inv) => sum + inv.totalAmount, 0),
    [invoicesToImport]
  );

  const existingInvoiceCount =
    duplicateCheckResult?.existingCount ??
    parsedImportData?.existingInvoiceNumbers?.length ??
    0;

  const hasImportDiscrepancies = Boolean(
    parsedImportData &&
      (parsedImportData.validRowCount !== parsedImportData.totalRawRows ||
        existingInvoiceCount > 0)
  );

  const importStatusCounts = useMemo(() => {
    const rows = parsedImportData?.analyzedRows ?? [];
    const counts: Record<'ALL' | MarkedImportRowStatus, number> = {
      ALL: rows.length,
      SKIPPED: 0,
      MERGED_DUPLICATE: 0,
      ALREADY_IMPORTED: 0,
      VALID: 0,
    };
    for (const r of rows) {
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    }
    return counts;
  }, [parsedImportData]);

  const filteredAnalyzedRows = useMemo(() => {
    const rows = parsedImportData?.analyzedRows ?? [];
    if (detailFilterStatus === 'ALL') return rows;
    return rows.filter((r) => r.status === detailFilterStatus);
  }, [parsedImportData, detailFilterStatus]);

  const totalDetailPages = Math.max(
    1,
    Math.ceil(filteredAnalyzedRows.length / DETAIL_PAGE_SIZE)
  );

  const paginatedAnalyzedRows = useMemo(() => {
    const safePage = Math.min(detailPage, totalDetailPages);
    const startIdx = (safePage - 1) * DETAIL_PAGE_SIZE;
    return filteredAnalyzedRows.slice(startIdx, startIdx + DETAIL_PAGE_SIZE);
  }, [filteredAnalyzedRows, detailPage, totalDetailPages]);

  const handleOpenImportModal = () => {
    setImportFileObj(null);
    setAutoSkuWhenEmpty(true);
    setParsedImportData(null);
    setImportFileName('');
    setImportError(null);
    setImportProgress(null);
    setSyncImportToCashFlow(false);
    setIsCheckingDuplicates(false);
    setDuplicateCheckWarning(null);
    setDuplicateCheckResult(null);
    setIsDetailViewerOpen(false);
    setDetailFilterStatus('ALL');
    setDetailPage(1);
    setIsImportModalOpen(true);
  };

  const handleCloseImportModal = () => {
    if (isImportingSales) return;
    setIsImportModalOpen(false);
    setImportFileObj(null);
    setAutoSkuWhenEmpty(true);
    setParsedImportData(null);
    setImportFileName('');
    setImportError(null);
    setImportProgress(null);
    setIsCheckingDuplicates(false);
    setDuplicateCheckWarning(null);
    setDuplicateCheckResult(null);
    setIsDetailViewerOpen(false);
    setDetailFilterStatus('ALL');
    setDetailPage(1);
  };

  const parseAndCheckImportFile = async (file: File, useAutoSku: boolean) => {
    setIsParsingImport(true);
    setIsCheckingDuplicates(false);
    setImportError(null);
    setDuplicateCheckWarning(null);
    setDuplicateCheckResult(null);
    setParsedImportData(null);
    setIsDetailViewerOpen(false);
    setDetailFilterStatus('ALL');
    setDetailPage(1);

    try {
      const parsed = await parseHistoricalSalesExcel(file, {
        autoSkuWhenEmpty: useAutoSku,
      });
      setParsedImportData(parsed);
      setIsParsingImport(false);

      if (parsed.invoices.length > 0) {
        setIsCheckingDuplicates(true);
        try {
          const dupRes = await checkDuplicateHistoricalSalesInvoices({
            minDate: parsed.minDate,
            maxDate: parsed.maxDate,
            invoiceNumbers: parsed.invoices.map((inv) => inv.notaNo),
          });
          setDuplicateCheckResult(dupRes);
          setParsedImportData(
            applyExistingInvoicesToSalesAnalysis(parsed, dupRes.existingInvoices)
          );
        } catch (dupErr: any) {
          console.warn('Gagal memeriksa duplikasi nomor nota:', dupErr);
          setDuplicateCheckWarning(
            dupErr?.message
              ? `Peringatan cek duplikasi nota: ${dupErr.message}. Server tetap akan menjaga anti-duplikasi saat impor.`
              : 'Tidak dapat memeriksa duplikasi nomor nota sebelum impor. Server tetap akan menjaga anti-duplikasi saat impor.'
          );
          setDuplicateCheckResult({ existingInvoices: [], existingCount: 0 });
        } finally {
          setIsCheckingDuplicates(false);
        }
      } else {
        setDuplicateCheckResult({ existingInvoices: [], existingCount: 0 });
      }
    } catch (err: any) {
      setIsParsingImport(false);
      setImportError(
        err?.message || 'Gagal membaca file Excel. Pastikan format sesuai template.'
      );
    }
  };

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportFileObj(file);
    setImportFileName(file.name);
    await parseAndCheckImportFile(file, autoSkuWhenEmpty);
  };

  const handleToggleAutoSku = async (nextVal: boolean) => {
    setAutoSkuWhenEmpty(nextVal);
    if (importFileObj) {
      await parseAndCheckImportFile(importFileObj, nextVal);
    }
  };

  const handleExportAnalysisExcel = async () => {
    if (!parsedImportData || parsedImportData.analyzedRows.length === 0) return;
    setIsExportingAnalysis(true);
    try {
      const baseName = importFileName.replace(/\.[^.]+$/, '') || 'hasil';
      await exportMarkedImportAnalysisExcel({
        fileName: `Analisa_Import_Penjualan_${baseName}.xlsx`,
        columns: [
          { key: 'sku', header: 'sku', width: 22, isText: true },
          { key: 'name', header: 'name', width: 32 },
          { key: 'notaNo', header: 'no. nota', width: 22, isText: true },
          { key: 'saleDate', header: 'sale date', width: 15 },
          { key: 'quantity', header: 'Sale Quantity', width: 15 },
          { key: 'salePrice', header: 'sale price', width: 16 },
          { key: 'buyPrice', header: 'buy price', width: 16 },
        ],
        rows: parsedImportData.analyzedRows.map((r: AnalyzedSalesRow) => ({
          excelRowNumber: r.excelRowNumber,
          data: {
            sku: r.resolvedSku || r.sku,
            name: r.name,
            notaNo: r.notaNo,
            saleDate: r.resolvedSaleDate || r.saleDateRaw,
            quantity:
              r.quantityRaw !== '' && r.quantityRaw !== undefined
                ? r.quantityRaw
                : r.resolvedQuantity,
            salePrice:
              r.salePriceRaw !== '' && r.salePriceRaw !== undefined
                ? r.salePriceRaw
                : r.resolvedSalePrice,
            buyPrice:
              r.buyPriceRaw !== '' && r.buyPriceRaw !== undefined
                ? r.buyPriceRaw
                : r.resolvedBuyPrice,
          },
          status: r.status,
          reasonCode: r.reasonCode,
          reasonLabel:
            r.isAutoSku && r.status === 'VALID'
              ? `${r.reasonLabel} (Auto-SKU: ${r.resolvedSku})`
              : r.reasonLabel,
        })),
      });
      showToast('File Excel analisa bertanda berhasil diunduh.', 'success');
    } catch (err: any) {
      console.error('Error exporting marked analysis Excel:', err);
      showToast(err?.message || 'Gagal mengekspor Excel analisa.', 'error');
    } finally {
      setIsExportingAnalysis(false);
    }
  };

  const handleConfirmImportSales = async () => {
    if (
      !parsedImportData ||
      invoicesToImport.length === 0 ||
      isImportingSales ||
      isParsingImport ||
      isCheckingDuplicates
    ) {
      return;
    }

    setIsImportingSales(true);
    setImportError(null);
    setImportProgress({
      stage: 'products',
      stageLabel: 'Memulai proses impor...',
      processedRows: 0,
      totalRows: importableItemRowsCount,
      currentBatch: 0,
      totalBatches: Math.max(1, Math.ceil(importableItemRowsCount / 250)),
    });

    try {
      const result = await importHistoricalSalesBatch(
        invoicesToImport,
        { syncToCashFlow: syncImportToCashFlow },
        (prog) => setImportProgress(prog)
      );

      const skippedNotes: string[] = [];
      if (result.skippedExistingInvoices > 0) {
        skippedNotes.push(
          `${result.skippedExistingInvoices.toLocaleString('id-ID')} nota duplikat di database dilewati`
        );
      } else if (existingInvoiceCount > 0) {
        skippedNotes.push(
          `${existingInvoiceCount.toLocaleString('id-ID')} nota sudah pernah diimpor dilewati`
        );
      }
      if (result.createdProducts > 0) {
        skippedNotes.push(
          `${result.createdProducts.toLocaleString('id-ID')} SKU produk baru dibuat`
        );
      }
      const suffix = skippedNotes.length > 0 ? ` (${skippedNotes.join(', ')})` : '';

      showToast(
        `Impor berhasil: ${result.importedInvoices.toLocaleString('id-ID')} nota (${result.importedItems.toLocaleString('id-ID')} baris item) disimpan${suffix}.`,
        'success'
      );
      setIsImportModalOpen(false);
      setImportFileObj(null);
      setParsedImportData(null);
      setDuplicateCheckResult(null);
      setIsDetailViewerOpen(false);
      setFastMovingLoadedKey(null);
      await loadEodSection({ forceFullRefresh: true });
      if (activeTabRef.current === 'terlaris') {
        await loadFastMovingSection({ forceRefresh: true });
      }
      if (result.createdProducts > 0) {
        await loadStockSection({ forceDeltaCheck: true });
      } else if (activeTabRef.current === 'stok') {
        await loadStockSection();
      }
    } catch (err: any) {
      console.error('Error importing historical sales:', err);
      const msg = err?.message || 'Gagal mengimpor riwayat penjualan.';
      setImportError(msg);
      showToast(msg, 'error');
    } finally {
      setIsImportingSales(false);
    }
  };
  const handlePrintPDF = async () => {
    if (!eodData || !eodData.transactions || eodData.transactions.length === 0) {
      showToast('Tidak ada transaksi pada periode yang dipilih.', 'info');
      return;
    }

    try {
      await exportRetailReportToPdf(eodData, { startDate, endDate }, koperasiProfile);
      showToast('Laporan penjualan retail berhasil diunduh dalam format PDF.', 'success');
    } catch (err: any) {
      console.error('Error generating retail PDF:', err);
      showToast(err?.message || 'Gagal membuat file PDF laporan retail.', 'error');
    }
  };

  return (
    <AdminLayout>
      <DataOriginScope origin="INDEXEDDB_CACHE">
      <div className="p-6 max-w-7xl mx-auto space-y-6 print:p-0">

        {/* ── Page Header ── */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div data-origin-static="true" className="text-sm mb-1 flex items-center gap-1">
              <span>SIMKOP</span>
              <ChevronRight className="w-3 h-3" />
              <span>Laporan</span>
              <ChevronRight className="w-3 h-3" />
              <span className="font-semibold">Laporan Retail &amp; Inventori</span>
            </div>
            <h1 data-origin-static="true" className="text-3xl font-semibold flex items-center gap-2">
              <Store className="w-8 h-8 text-[#0D9488]" />
              Laporan Retail &amp; Inventori Toko
            </h1>
            <p data-origin-static="true" className="mt-1 max-w-3xl text-sm">
              Konsolidasi omzet penjualan kasir, rekonsiliasi kas/simpanan anggota,
              analisis margin laba kotor, serta valuasi aset gudang.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 print:hidden" data-origin-ignore="true">
            {syncMeta && (
              <span
                data-origin-ignore="true"
                data-testid="retail-cache-status"
                title={`Periode: ${syncMeta.periodKey} • Mode: ${syncMeta.syncMode} • Terakhir sinkron: ${syncMeta.syncedAt}`}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${
                  syncMeta.source === 'cache'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-sky-50 text-sky-700 border-sky-200'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    syncMeta.source === 'cache' ? 'bg-emerald-500' : 'bg-sky-500'
                  }`}
                />
                <span>{formatRetailSyncBadgeLabel(syncMeta)}</span>
              </span>
            )}
            <button
              type="button"
              data-testid="sync-retail-button"
              onClick={(e) => {
                if (e?.shiftKey) {
                  void handleSyncRetail({ forceFullRefresh: true });
                } else {
                  void handleSyncRetail({ forceDeltaCheck: true });
                }
              }}
              disabled={loading || isSyncing}
              title="Klik untuk sinkron delta terbaru • Shift+Klik untuk muat ulang penuh"
              className="flex items-center gap-2 px-4 py-2 bg-[#0D9488] text-white rounded-lg hover:bg-[#0B7A70] transition shadow-sm font-medium text-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
            >
              {isSyncing
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RefreshCcw className="w-4 h-4" />}
              <span>{isSyncing ? 'Menyinkronkan...' : 'Sinkronkan'}</span>
            </button>
            <button
              type="button"
              data-testid="force-full-sync-retail-button"
              onClick={() => void handleSyncRetail({ forceFullRefresh: true })}
              disabled={loading || isSyncing}
              title="Muat Ulang Penuh dari server (abaikan cache lokal)"
              className="px-3 py-2 rounded-lg border border-[#CBD5E1] bg-white hover:bg-slate-50 text-[#0F2942] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
            >
              Muat Ulang Penuh
            </button>
          </div>
        </div>

        {/* ── Error banner ── */}
        {error && (
          <div className="bg-[#FEF2F2] border border-[#FECACA] text-[#991B1B] px-4 py-3 rounded-xl flex items-center gap-3 text-sm">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* ── Toolbar ── */}
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-wrap gap-4 items-end shadow-sm print:hidden">
          {/* Date range */}
          <div>
            <label data-origin-static="true" className="block text-xs font-semibold uppercase tracking-wider mb-1">
              Dari Tanggal
            </label>
            <div className="relative">
              <Calendar className="absolute inset-y-0 left-3 m-auto h-4 w-4 text-slate-400" />
              <input
                type="date"
                value={startDate}
                onChange={e => {
                  setStartDate(e.target.value);
                  setSalesPage(1);
                }}
                className="pl-10 pr-3 py-2 border border-[#CBD5E1] rounded-lg text-sm bg-[#F8FAFC] focus:outline-none focus:border-[#0D9488]"
              />
            </div>
          </div>
          <div>
            <label data-origin-static="true" className="block text-xs font-semibold uppercase tracking-wider mb-1">
              Sampai Tanggal
            </label>
            <div className="relative">
              <Calendar className="absolute inset-y-0 left-3 m-auto h-4 w-4 text-slate-400" />
              <input
                type="date"
                value={endDate}
                onChange={e => {
                  setEndDate(e.target.value);
                  setSalesPage(1);
                }}
                className="pl-10 pr-3 py-2 border border-[#CBD5E1] rounded-lg text-sm bg-[#F8FAFC] focus:outline-none focus:border-[#0D9488]"
              />
            </div>
          </div>

          {/* Presets */}
          <div className="flex gap-2">
            {(['today', 'yesterday', 'month'] as const).map(p => (
              <button
                key={p}
                type="button"
                onClick={() => applyPreset(p)}
                className="px-3 py-2 text-sm rounded-lg border border-[#CBD5E1] text-[#0F2942] bg-white hover:bg-slate-50 font-medium"
              >
                {p === 'today' ? 'Hari Ini' : p === 'yesterday' ? 'Kemarin' : 'Bulan Ini'}
              </button>
            ))}
          </div>

          {/* Actions */}
          <div className="flex gap-2 ml-auto">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={isExportingExcel}
              className="flex items-center gap-2 px-4 py-2 bg-[#10B981] text-white rounded-lg hover:bg-[#059669] transition font-medium shadow-sm disabled:opacity-60"
            >
              {isExportingExcel ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
              {isExportingExcel ? 'Mengekspor...' : 'Export Excel'}
            </button>
            <button
              type="button"
              onClick={handlePrintPDF}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-[#CBD5E1] text-[#0F2942] rounded-lg hover:bg-slate-50 transition font-medium"
            >
              <Printer className="w-4 h-4" />
              Cetak PDF
            </button>
          </div>
        </div>

        {/* ── Tab Switcher ── */}
        <div className="border-b border-[#CBD5E1] print:hidden">
          <nav className="-mb-px flex gap-8">
            <button type="button" data-testid="tab-tutup-kasir" onClick={() => handleTabChange('tutup-kasir')} className={navLinkClass(activeTab === 'tutup-kasir')}>
              <Wallet className="w-4 h-4" /> Tutup Kasir Harian &amp; Rekonsiliasi
            </button>
            <button type="button" data-testid="tab-terlaris" onClick={() => handleTabChange('terlaris')} className={navLinkClass(activeTab === 'terlaris')}>
              <TrendingUp className="w-4 h-4" /> Produk Terlaris &amp; Margin Laba
            </button>
            <button type="button" data-testid="tab-stok" onClick={() => handleTabChange('stok')} className={navLinkClass(activeTab === 'stok')}>
              <Package className="w-4 h-4" /> Status Stok &amp; Valuasi Gudang
            </button>
          </nav>
        </div>

        {/* ── Loading overlay ── */}
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#0D9488] animate-spin" />
            <span data-origin-static="true" className="ml-3">Memuat data laporan...</span>
          </div>
        )}

        {/* ── Tab Content ── */}
        {!loading && (

          <div className="space-y-6">

            {/* ═══════════════════════════════════════
                TAB 1 – Tutup Kasir Harian
            ═══════════════════════════════════════ */}
            {activeTab === 'tutup-kasir' && (
              <div className="space-y-6">
                {/* Metric Cards */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm">
                    <div data-origin-static="true" className="flex items-center gap-2 text-sm font-medium mb-2">
                      <BarChart2 className="w-4 h-4" /> Total Omzet
                    </div>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-total-omzet"
                      className="text-3xl font-semibold"
                    >
                      {formatRp(computedEodTotals.totalOmzet)}
                    </DataOriginValue>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-total-tx-count"
                      className="text-xs mt-1"
                    >
                      {eodData?.transactions.length ?? 0} transaksi
                    </DataOriginValue>
                  </div>
                  {metricCard(
                    'Uang Tunai Kasir',
                    formatRp(computedEodTotals.paidCash),
                    'Fisik laci kasir siap setoran',
                    '#0D9488',
                    'kpi-paid-cash'
                  )}
                  {metricCard(
                    'Potong Simpanan',
                    formatRp(computedEodTotals.paidDeposit),
                    'Terdebit otomatis rekening anggota',
                    '#10B981',
                    'kpi-paid-deposit'
                  )}
                  {metricCard(
                    'Bon Toko / Piutang',
                    formatRp(computedEodTotals.paidCredit),
                    'Jatuh tempo potong gaji bulan depan',
                    '#F59E0B',
                    'kpi-paid-credit'
                  )}
                </div>

                {/* ── Section: Riwayat Sesi Shift & Rekonsiliasi Kasir ── */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 data-origin-static="true" className="font-semibold flex items-center gap-2">
                        <Receipt className="w-4 h-4 text-[#0D9488]" />
                        Riwayat Sesi Shift &amp; Rekonsiliasi Kasir
                      </h3>
                      <p data-origin-static="true" className="text-xs mt-0.5">
                        Audit modal kas kecil awal, penjualan tunai, dan rekonsiliasi selisih kas fisik per kasir.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span data-origin-static="true" className="text-xs bg-slate-100 px-2.5 py-1 rounded-full font-medium">
                        {shiftHistory.length} sesi shift
                      </span>
                    </div>
                  </div>

                  {shiftHistory.length === 0 ? (
                    <div data-origin-static="true" className="py-12 text-center">
                      <Wallet className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                      <p>Tidak ada riwayat sesi shift kasir pada rentang tanggal ini.</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-[#F8FAFC] text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                          <tr>
                            <th className="px-4 py-3">No. Shift</th>
                            <th className="px-4 py-3">Waktu Buka / Tutup</th>
                            <th className="px-4 py-3">Kasir</th>
                            <th className="px-4 py-3 text-right">Modal Awal</th>
                            <th className="px-4 py-3 text-right">Penjualan Tunai</th>
                            <th className="px-4 py-3 text-right">Uang Fisik (Actual)</th>
                            <th className="px-4 py-3 text-center">Selisih Kas</th>
                            <th className="px-4 py-3 text-center">Status</th>
                            <th className="px-4 py-3">Catatan</th>
                            <th className="px-4 py-3 text-center">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {shiftHistory.map((s) => (
                            <DataOriginScope
                              as="tr"
                              key={s.id}
                              source={s}
                              fallback="INDEXEDDB_CACHE"
                              className="hover:bg-slate-50 transition"
                            >
                              <td className="px-4 py-3 font-mono text-xs font-semibold">
                                {s.shift_number}
                              </td>
                              <td className="px-4 py-3 text-xs">
                                <div className="font-medium">{formatDateTime(s.opened_at)}</div>
                                <div className="text-[11px]">
                                  {s.closed_at ? `Tutup: ${formatDateTime(s.closed_at)}` : '(Masih Berjalan)'}
                                </div>
                              </td>
                              <td className="px-4 py-3 font-medium">
                                {s.cashier_name || 'Kasir POS'}
                              </td>
                              <td className="px-4 py-3 text-right font-medium">
                                {formatRp(s.initial_cash)}
                              </td>
                              <td className="px-4 py-3 text-right font-semibold">
                                <div>{formatRp(s.cash_sales)}</div>
                                {(s.status === 'open' || !s.closed_at) && (
                                  <div className="text-[10px] font-medium text-emerald-600">
                                    Real-time (Sesi Aktif)
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-semibold">
                                {s.status === 'closed' ? formatRp(s.actual_cash) : <span data-origin-static="true" className="italic">Belum Tutup</span>}
                              </td>
                              <td className="px-4 py-3 text-center">
                                {s.status === 'closed' ? (
                                  <ShiftDifferenceBadge diff={s.difference} />
                                ) : (
                                  <span className="text-xs">-</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-center">
                                <ShiftStatusBadge status={s.status} />
                              </td>
                              <td className="px-4 py-3 text-xs max-w-[150px] truncate" title={s.notes || ''}>
                                {s.notes || '-'}
                              </td>
                              <td className="px-4 py-3 text-center">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedSaleId(null);
                                    setSelectedShiftForZReport(s);
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-[#0D9488]/10 text-slate-700 hover:text-[#0D9488] border border-slate-200 hover:border-[#0D9488]/30 rounded-lg text-xs font-medium transition shadow-2xs"
                                  title="Lihat Detail & Cetak Ulang Z-Report"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>Z-Report</span>
                                </button>
                              </td>
                            </DataOriginScope>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Transactions table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
                    <h3 data-origin-static="true" className="font-semibold flex items-center gap-2">
                      <ShoppingCart className="w-4 h-4 text-[#0D9488]" />
                      Log Transaksi Penjualan
                    </h3>
                    <div className="flex flex-wrap items-center gap-2.5 flex-1 justify-end">
                      <div className="relative min-w-[220px] max-w-xs flex-1" data-origin-ignore="true">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          data-testid="retail-sales-search-input"
                          value={salesSearchQuery}
                          onChange={(e) => {
                            setSalesSearchQuery(e.target.value);
                            setSalesPage(1);
                          }}
                          placeholder="Cari no. nota, kasir, pembeli, NRP..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#0D9488]"
                        />
                      </div>
                      <span data-origin-static="true" className="text-xs mr-1 whitespace-nowrap">
                        {paginatedSales.totalItems} record ditemukan
                      </span>
                      <button
                        type="button"
                        onClick={handleOpenImportModal}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0D9488] hover:bg-[#0B7A70] text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Import Excel (.xlsx)</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleExportSalesLogExcel}
                        disabled={!eodData?.transactions || eodData.transactions.length === 0 || isExportingSalesExcel}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>{isExportingSalesExcel ? 'Mengekspor...' : 'Export Excel (.xlsx)'}</span>
                      </button>
                    </div>
                  </div>
                  {(eodData?.transactions?.length ?? 0) === 0 ? (
                    <div data-origin-static="true" className="py-16 text-center">
                      Tidak ada transaksi pada periode ini.
                    </div>
                  ) : paginatedSales.totalItems === 0 ? (
                    <div data-origin-static="true" className="py-16 text-center">
                      Tidak ada transaksi yang cocok dengan pencarian &ldquo;{salesSearchQuery}&rdquo;.
                    </div>
                  ) : (
                    <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-white text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                          <tr>
                            <th className="px-4 py-3">Tgl Pembukuan / Waktu</th>
                            <th className="px-4 py-3">No. Nota</th>
                            <th className="px-4 py-3">Kasir</th>
                            <th className="px-4 py-3">Pembeli</th>
                            <th className="px-4 py-3 text-right">Total</th>
                            <th className="px-4 py-3 text-right">Tunai</th>
                            <th className="px-4 py-3 text-right">Simpanan</th>
                            <th className="px-4 py-3 text-right">Bon Toko</th>
                            <th className="px-4 py-3 text-center">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {paginatedSales.items.map((t: any) => {
                            const waktuSource = t.completed_at || t.created_at;
                            const waktu = waktuSource
                              ? new Date(waktuSource).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                              : '-';
                            const txDateYmd = String(t.transaction_date || '').match(/^(\d{4}-\d{2}-\d{2})/)?.[1] || '';
                            const createdLocalYmd = waktuSource
                              ? (() => {
                                  const d = new Date(waktuSource);
                                  if (Number.isNaN(d.getTime())) return '';
                                  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                                })()
                              : '';
                            const formattedTxDate = txDateYmd
                              ? (() => {
                                  const [y, m, d] = txDateYmd.split('-').map(Number);
                                  return new Date(y, m - 1, d).toLocaleDateString('id-ID', {
                                    day: '2-digit',
                                    month: 'short',
                                    year: 'numeric',
                                  });
                                })()
                              : waktuSource
                                ? new Date(waktuSource).toLocaleDateString('id-ID', {
                                    day: '2-digit',
                                    month: 'short',
                                    year: 'numeric',
                                  })
                                : '-';
                            const isBackdated = Boolean(txDateYmd && createdLocalYmd && txDateYmd !== createdLocalYmd);
                            return (
                              <DataOriginScope
                                as="tr"
                                key={t.id}
                                source={t}
                                fallback="INDEXEDDB_CACHE"
                                className="hover:bg-slate-50"
                              >
                                <td className="px-4 py-3 whitespace-nowrap">
                                  <div className="font-medium">{formattedTxDate}</div>
                                  <div className="text-[11px]">
                                    {isBackdated ? `Diinput: ${formatDateTime(waktuSource)}` : `${waktu} WIB`}
                                  </div>
                                </td>
                                <td className="px-4 py-3">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedShiftForZReport(null);
                                      setSelectedSaleId(t.id);
                                    }}
                                    className="hover:underline font-mono text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer group"
                                    title="Lihat rincian item & cetak ulang struk"
                                  >
                                    <Receipt className="w-3.5 h-3.5 shrink-0" />
                                    <DataOriginValue as="span">{t.sale_number}</DataOriginValue>
                                    <Eye className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                                  </button>
                                </td>
                                <td className="px-4 py-3">{t.pengelola?.nama ?? t.cashier_name ?? '-'}</td>
                                <td className="px-4 py-3">{t.anggota?.nama ?? 'Non-Anggota'}</td>
                                <td className="px-4 py-3 text-right font-medium">{formatRp(t.total_amount)}</td>
                                <td className="px-4 py-3 text-right">
                                  {t.paid_cash > 0 ? formatRp(t.paid_cash) : <span>-</span>}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  {t.paid_deposit > 0 ? formatRp(t.paid_deposit) : <span>-</span>}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  {t.paid_credit > 0 ? formatRp(t.paid_credit) : <span>-</span>}
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedShiftForZReport(null);
                                      setSelectedSaleId(t.id);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-50 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 border border-slate-200 hover:border-indigo-200 rounded-lg text-xs font-medium transition shadow-2xs cursor-pointer"
                                    title="Lihat Detail Item & Cetak Ulang Struk Thermal"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                    <span>Detail / Struk</span>
                                  </button>
                                </td>
                              </DataOriginScope>
                            );
                          })}
                        </tbody>
                        {eodData && eodData.transactions.length > 0 && (
                          <tfoot className="bg-[#F8FAFC] border-t-2 border-[#CBD5E1] font-semibold text-sm">
                            <tr>
                              <td data-origin-static="true" colSpan={4} className="px-4 py-3 text-right">TOTAL REKONSILIASI</td>
                              <td className="px-4 py-3 text-right">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(computedEodTotals.totalOmzet)}
                                </DataOriginValue>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(computedEodTotals.paidCash)}
                                </DataOriginValue>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(computedEodTotals.paidDeposit)}
                                </DataOriginValue>
                              </td>
                              <td className="px-4 py-3 text-right">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(computedEodTotals.paidCredit)}
                                </DataOriginValue>
                              </td>
                              <td />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 border-t border-slate-100 bg-white rounded-b-xl text-xs sm:text-sm print:hidden">
                      <div className="flex items-center gap-3">
                        <span data-origin-static="true">
                          Menampilkan{' '}
                          {paginatedSales.totalItems === 0 ? 0 : paginatedSales.startIndex + 1}-
                          {paginatedSales.endIndex} dari {paginatedSales.totalItems} transaksi
                        </span>
                        <select
                          value={salesPageSize}
                          onChange={(e) => {
                            setSalesPageSize(Number(e.target.value));
                            setSalesPage(1);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        >
                          <option value={10}>10 / halaman</option>
                          <option value={25}>25 / halaman</option>
                          <option value={50}>50 / halaman</option>
                          <option value={100}>100 / halaman</option>
                        </select>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSalesPage((prev) => Math.max(prev - 1, 1))}
                          disabled={paginatedSales.safePage <= 1}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          Prev
                        </button>
                        <span data-origin-static="true" className="px-3 py-1.5 text-xs font-semibold">
                          {paginatedSales.safePage} / {paginatedSales.totalPages}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSalesPage((prev) => Math.min(prev + 1, paginatedSales.totalPages))}
                          disabled={paginatedSales.safePage >= paginatedSales.totalPages}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* ═══════════════════════════════════════
                TAB 2 – Produk Terlaris & Margin
            ═══════════════════════════════════════ */}
            {activeTab === 'terlaris' && (
              <div className="space-y-6">
                {fastMovingLoading && (
                  <div className="flex items-center justify-center py-12 bg-white rounded-xl border border-[#E2E8F0]">
                    <Loader2 className="w-6 h-6 text-[#0D9488] animate-spin" />
                    <span data-origin-static="true" className="ml-2 text-sm">Memuat produk terlaris...</span>
                  </div>
                )}
                {!fastMovingLoading && (
                <>
                {/* Top 3 fast-mover showcase */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {fastMoving.slice(0, 3).map(item => (
                    <DataOriginScope
                      key={item.sku}
                      source={item}
                      fallback="INDEXEDDB_CACHE"
                      className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm relative overflow-hidden"
                    >
                      <div className="absolute top-0 right-0 bg-[#0D9488] text-white text-xs font-bold px-3 py-1 rounded-bl-lg">
                        #{item.rank}
                      </div>
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-lg bg-[#F0FDFA] flex items-center justify-center shrink-0">
                          <BadgeDollarSign className="w-5 h-5 text-[#0D9488]" />
                        </div>
                        <div className="flex-1 pr-8">
                          <h4 className="font-semibold leading-tight">
                            <DataOriginValue>{item.name}</DataOriginValue>
                          </h4>
                          <DataOriginValue as="p" className="text-xs mt-0.5">{item.category}</DataOriginValue>
                        </div>
                      </div>
                      <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-3 gap-2 text-center">
                        <div>
                          <div data-origin-static="true" className="text-xs uppercase font-semibold">Qty</div>
                          <DataOriginValue as="div" className="font-bold">{item.qty.toLocaleString('id-ID')}</DataOriginValue>
                        </div>
                        <div>
                          <div data-origin-static="true" className="text-xs uppercase font-semibold">Omzet</div>
                          <DataOriginValue as="div" className="font-semibold text-xs">{formatRp(item.omzet)}</DataOriginValue>
                        </div>
                        <div>
                          <div data-origin-static="true" className="text-xs uppercase font-semibold">Margin</div>
                          <DataOriginValue as="div" className="font-bold">{item.margin.toFixed(1)}%</DataOriginValue>
                        </div>
                      </div>
                    </DataOriginScope>
                  ))}
                  {fastMoving.length === 0 && (
                    <div data-origin-static="true" className="col-span-3 py-12 text-center bg-white rounded-xl border border-[#E2E8F0]">
                      Tidak ada data penjualan pada periode ini.
                    </div>
                  )}
                </div>

                {/* Ranking table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC]">
                    <h3 data-origin-static="true" className="font-semibold">Peringkat Produk Terlaris &amp; Margin Laba</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-white text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                        <tr>
                          <th className="px-4 py-3">#</th>
                          <th className="px-4 py-3">SKU</th>
                          <th className="px-4 py-3">Nama Produk</th>
                          <th className="px-4 py-3">Kategori</th>
                          <th className="px-4 py-3 text-right">Qty</th>
                          <th className="px-4 py-3 text-right">Omzet</th>
                          <th className="px-4 py-3 text-right">HPP Modal</th>
                          <th className="px-4 py-3 text-right">Laba Kotor</th>
                          <th className="px-4 py-3 min-w-[140px]">Margin %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {fastMoving.map(p => (
                          <DataOriginScope
                            as="tr"
                            key={p.sku}
                            source={p}
                            fallback="INDEXEDDB_CACHE"
                            className="hover:bg-slate-50"
                          >
                            <td className="px-4 py-3 font-bold">{p.rank}</td>
                            <td className="px-4 py-3 font-mono text-xs">{p.sku}</td>
                            <td className="px-4 py-3 font-medium">{p.name}</td>
                            <td className="px-4 py-3">{p.category}</td>
                            <td className="px-4 py-3 text-right">{p.qty.toLocaleString('id-ID')}</td>
                            <td className="px-4 py-3 text-right">{formatRp(p.omzet)}</td>
                            <td className="px-4 py-3 text-right">{formatRp(p.hpp)}</td>
                            <td className="px-4 py-3 text-right font-medium">{formatRp(p.labaKotor)}</td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 bg-slate-200 rounded-full h-2">
                                  <div
                                    className="bg-[#10B981] h-2 rounded-full transition-all"
                                    style={{ width: `${Math.min(p.margin, 100)}%` }}
                                  />
                                </div>
                                <span className="text-xs font-semibold w-12 text-right">
                                  {p.margin.toFixed(1)}%
                                </span>
                              </div>
                            </td>
                          </DataOriginScope>
                        ))}
                        {fastMoving.length === 0 && (
                          <tr>
                            <td data-origin-static="true" colSpan={9} className="px-4 py-16 text-center">
                              Tidak ada data penjualan pada periode ini.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
                </>
                )}
              </div>
            )}

            {/* ═══════════════════════════════════════
                TAB 3 – Status Stok & Valuasi
            ═══════════════════════════════════════ */}
            {activeTab === 'stok' && (
              <div className="space-y-6">
                {stockLoading && !stockData && (
                  <div className="flex items-center justify-center py-12 bg-white rounded-xl border border-[#E2E8F0]">
                    <Loader2 className="w-6 h-6 text-[#0D9488] animate-spin" />
                    <span data-origin-static="true" className="ml-2 text-sm">Menghitung valuasi stok...</span>
                  </div>
                )}
                {/* Metric Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm">
                    <div data-origin-static="true" className="text-sm font-medium mb-2">Valuasi Aset Toko (HPP)</div>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-stock-valuasi"
                      className="text-3xl font-semibold"
                    >
                      {formatRp(stockData?.totalValuasiAset ?? 0)}
                    </DataOriginValue>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-stock-sku-count"
                      className="text-xs mt-1"
                    >
                      {stockData?.items.length ?? 0} SKU aktif
                    </DataOriginValue>
                  </div>
                  <div className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm border-l-4 border-l-[#0D9488]">
                    <div data-origin-static="true" className="text-sm font-medium mb-2">Potensi Penjualan (Retail)</div>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-stock-potensi"
                      className="text-3xl font-semibold"
                    >
                      {formatRp(stockData?.potensiPenjualan ?? 0)}
                    </DataOriginValue>
                    <div className="text-xs mt-1">
                      <span data-origin-static="true">Laba bruto: </span>
                      <DataOriginValue origin="VIRTUAL_COMPUTED" data-testid="kpi-stock-laba-bruto">
                        {formatRp(stockData?.labaBruto ?? ((stockData?.potensiPenjualan ?? 0) - (stockData?.totalValuasiAset ?? 0)))}
                      </DataOriginValue>
                    </div>
                  </div>
                  <div className={`p-5 rounded-xl border shadow-sm ${
                    (stockData?.kritisCount ?? 0) > 0
                      ? 'bg-[#FEF2F2] border-[#FECACA]'
                      : 'bg-[#ECFDF5] border-[#BBF7D0]'
                  }`}>
                    <div data-origin-static="true" className="text-sm font-medium mb-2 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4" /> Stok Kritis Butuh Restock
                    </div>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      as="div"
                      data-testid="kpi-stock-kritis"
                      className="text-3xl font-semibold"
                    >
                      {stockData?.kritisCount ?? 0} Item
                    </DataOriginValue>
                    <div data-origin-static="true" className="text-xs mt-1">
                      {(stockData?.kritisCount ?? 0) > 0 ? 'Segera terbitkan Purchase Order' : 'Stok dalam kondisi aman'}
                    </div>
                  </div>
                </div>

                {/* Inventory table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
                    <h3 data-origin-static="true" className="font-semibold">Inventori Produk &amp; Peringatan Stok Buffer</h3>
                    <span data-origin-static="true" className="text-xs">
                      {totalOutOfStock} produk habis
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-white text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                        <tr>
                          <th className="px-4 py-3">SKU</th>
                          <th className="px-4 py-3">Nama Produk</th>
                          <th className="px-4 py-3 text-right">Stok Fisik</th>
                          <th className="px-4 py-3">Status</th>
                          <th className="px-4 py-3 text-right">Harga Beli</th>
                          <th className="px-4 py-3 text-right">Harga Jual</th>
                          <th className="px-4 py-3 text-right">Valuasi Aset</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {paginatedOutOfStockProducts.map((item: any) => (
                          <DataOriginScope
                            as="tr"
                            key={item.id}
                            source={item}
                            fallback="INDEXEDDB_CACHE"
                            className="hover:bg-slate-50 bg-[#FEF2F2]/40"
                          >
                            <td className="px-4 py-3 font-mono text-xs">{item.sku || '-'}</td>
                            <td className="px-4 py-3 font-medium">{item.name}</td>
                            <td className="px-4 py-3 text-right font-bold">
                              <span className="text-rose-600">0 {item.unit || 'pcs'}</span>
                            </td>
                            <td className="px-4 py-3">
                              <span className="bg-rose-100 text-rose-700 border border-rose-200 px-2.5 py-0.5 rounded-full text-xs font-semibold">
                                Habis
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">{formatRp(item.buy_price)}</td>
                            <td className="px-4 py-3 text-right">{formatRp(item.sell_price)}</td>
                            <td className="px-4 py-3 text-right font-medium">{formatRp(0)}</td>
                          </DataOriginScope>
                        ))}
                        {totalOutOfStock === 0 && (
                          <tr>
                            <td data-origin-static="true" colSpan={7} className="px-4 py-16 text-center">
                              Tidak ada produk yang habis saat ini. Seluruh stok barang tersedia di gudang.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {totalOutOfStock > 0 && (
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 border-t border-slate-100 bg-white rounded-b-xl text-xs sm:text-sm">
                      <div className="flex items-center gap-3">
                        <span data-origin-static="true">
                          Menampilkan <strong>{outOfStockStartIndex + 1}-{outOfStockEndIndex}</strong> dari <strong>{totalOutOfStock}</strong> produk habis
                        </span>
                        <select
                          value={outOfStockPageSize}
                          onChange={(e) => {
                            setOutOfStockPageSize(Number(e.target.value));
                            setOutOfStockPage(1);
                          }}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                        >
                          <option value={10}>10 / halaman</option>
                          <option value={25}>25 / halaman</option>
                          <option value={50}>50 / halaman</option>
                          <option value={100}>100 / halaman</option>
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setOutOfStockPage((prev) => Math.max(prev - 1, 1))}
                          disabled={outOfStockPage === 1}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          Prev
                        </button>
                        <span data-origin-static="true" className="px-3 py-1.5 text-xs font-semibold">
                          {outOfStockPage} / {totalOutOfStockPages}
                        </span>
                        <button
                          type="button"
                          onClick={() => setOutOfStockPage((prev) => Math.min(prev + 1, totalOutOfStockPages))}
                          disabled={outOfStockPage >= totalOutOfStockPages}
                          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-medium hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

          </div>
        )}

        {/* ── Modal Cetak Ulang Z-Report ── */}
        {selectedShiftForZReport && (
          <div data-origin-ignore="true" className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white">
            <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full overflow-hidden border border-slate-200 my-8 flex flex-col max-h-[90vh] print:max-w-none print:shadow-none print:border-none print:my-0">
              
              {/* Modal Header */}
              <div className="p-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between shrink-0 print:hidden">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-[#F0FDFA] rounded-lg text-[#0D9488]">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-[#0F2942] text-sm">
                      Struk Tutup Kasir (Z-Report)
                    </h3>
                    <p className="text-xs text-slate-500 font-mono">
                      {selectedShiftForZReport.shift_number}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedShiftForZReport(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Modal Body / Printable Receipt Preview */}
              <div className="p-6 overflow-y-auto bg-slate-100 flex justify-center print:bg-white print:p-0">
                {(() => {
                  const isShiftOpen =
                    selectedShiftForZReport.status === 'open' || !selectedShiftForZReport.closed_at;
                  const zCashSales = selectedShiftForZReport.cash_sales ?? 0;
                  const zDepositSales = selectedShiftForZReport.deposit_sales ?? 0;
                  const zCreditSales = selectedShiftForZReport.credit_sales ?? 0;
                  const zTotalSales =
                    selectedShiftForZReport.total_sales ?? (zCashSales + zDepositSales + zCreditSales);
                  const zExpectedCash =
                    selectedShiftForZReport.expected_cash ||
                    selectedShiftForZReport.initial_cash + zCashSales;

                  return (
                    <ZReportSlip
                      id="printable-zreport-modal"
                      className="bg-white p-5 border border-slate-200 shadow-sm text-black font-mono text-xs w-full max-w-[320px] print:border-none print:shadow-none print:p-0 print:max-w-[80mm]"
                      shiftNumber={selectedShiftForZReport.shift_number}
                      cashierName={selectedShiftForZReport.cashier_name}
                      openedAtText={formatDateTime(selectedShiftForZReport.opened_at)}
                      closedAtText={isShiftOpen ? 'Masih Berjalan' : formatDateTime(selectedShiftForZReport.closed_at)}
                      statusText={isShiftOpen ? 'SESI AKTIF (BERJALAN)' : 'DITUTUP'}
                      isShiftOpen={isShiftOpen}
                      transactionCount={selectedShiftForZReport.transaction_count}
                      initialCash={selectedShiftForZReport.initial_cash}
                      cashSales={zCashSales}
                      depositSales={zDepositSales}
                      creditSales={zCreditSales}
                      totalSales={zTotalSales}
                      expectedCash={zExpectedCash}
                      actualCash={selectedShiftForZReport.actual_cash}
                      difference={selectedShiftForZReport.difference}
                      notes={selectedShiftForZReport.notes}
                      koperasiProfile={koperasiProfile}
                      footerNote="Dicetak ulang dari Sistem SIMKOP"
                    />
                  );
                })()}
              </div>

              {/* Modal Actions */}
              <div className="p-4 bg-white border-t border-slate-200 flex items-center justify-end gap-2 shrink-0 print:hidden">
                <button
                  type="button"
                  onClick={() => setSelectedShiftForZReport(null)}
                  className="py-2 px-4 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50 font-medium text-xs transition"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="py-2 px-4 rounded-xl bg-[#0D9488] hover:bg-[#0f766e] text-white font-medium text-xs flex items-center gap-1.5 transition shadow-sm"
                >
                  <Printer className="w-4 h-4" />
                  <span>Cetak Struk Z-Report</span>
                </button>
              </div>

            </div>

            {/* Print stylesheet for modal Z-Report */}
            <style dangerouslySetInnerHTML={{__html: `
              @media print {
                body * { visibility: hidden !important; }
                #printable-zreport-modal, #printable-zreport-modal * { visibility: visible !important; }
                #printable-zreport-modal {
                  display: block !important;
                  position: absolute !important;
                  left: 0 !important;
                  top: 0 !important;
                  width: 100% !important;
                  max-width: 80mm !important;
                  margin: 0 auto !important;
                  background: white !important;
                  color: black !important;
                  padding: 4mm !important;
                }
              }
            `}} />
          </div>
        )}

        {/* ═══════════════════════════════════════
            MODAL: IMPORT RIWAYAT PENJUALAN (.XLSX)
        ═══════════════════════════════════════ */}
        {isImportModalOpen && (
          <div data-origin-ignore="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 print:hidden">
            <div
              className={`bg-white rounded-2xl shadow-2xl border border-slate-200 w-full ${
                isDetailViewerOpen ? 'max-w-5xl' : 'max-w-2xl'
              } overflow-hidden flex flex-col max-h-[92vh] transition-all`}
            >
              {/* Header */}
              <div className="px-6 py-4 border-b border-slate-200 bg-[#F8FAFC] flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#0D9488]/10 text-[#0D9488] flex items-center justify-center">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-[#0F2942] text-base">
                      Import Riwayat Penjualan (.xlsx)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Mendukung skala 5.000+ baris transaksi, Auto-SKU, anti-dobel nota & analisa Excel bertanda
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCloseImportModal}
                  disabled={isImportingSales}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  title="Tutup"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Body */}
              <div className="p-6 space-y-4 overflow-y-auto text-sm">
                {/* Template info & download */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700">
                      Format 7 Kolom Wajib / Pendukung
                    </span>
                    <button
                      type="button"
                      onClick={() => downloadHistoricalSalesTemplate()}
                      disabled={isImportingSales}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-medium transition disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 text-[#0D9488]" />
                      <span>Download Template (.xlsx)</span>
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed font-mono bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
                    sku, name, no. nota, sale date, Sale Quantity, sale price, buy price
                  </p>
                </div>

                {/* Auto-SKU Checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSkuWhenEmpty}
                    onChange={(e) => handleToggleAutoSku(e.target.checked)}
                    disabled={isParsingImport || isCheckingDuplicates || isImportingSales}
                    className="mt-0.5 rounded border-slate-300 text-[#0D9488] focus:ring-[#0D9488] disabled:opacity-50"
                  />
                  <div className="text-xs">
                    <div className="font-medium text-slate-800">
                      Buat Auto-SKU otomatis (AUTO-...) bila kolom sku kosong
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Menggunakan rumus deterministik yang sama persis dengan katalog produk (/admin/produk) agar nama produk identik memakai SKU yang sama.
                    </div>
                  </div>
                </label>

                {/* File input */}
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
                    Pilih File Excel (.xlsx)
                  </label>
                  <label
                    className={`flex flex-col items-center justify-center border-2 border-dashed rounded-xl p-5 transition ${
                      isImportingSales || isParsingImport || isCheckingDuplicates
                        ? 'border-slate-200 bg-slate-50 cursor-not-allowed opacity-60'
                        : 'border-slate-300 hover:border-[#0D9488] bg-white cursor-pointer'
                    }`}
                  >
                    <Upload className="w-6 h-6 text-[#0D9488] mb-1.5" />
                    <span className="text-xs font-medium text-slate-700">
                      {isParsingImport
                        ? 'Membaca & mengaudit baris Excel...'
                        : importFileName || 'Klik untuk memilih file .xlsx / .xls / .csv'}
                    </span>
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handleImportFileChange}
                      disabled={isImportingSales || isParsingImport || isCheckingDuplicates}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Duplicate Checking Spinner */}
                {isCheckingDuplicates && (
                  <div className="bg-sky-50 border border-sky-200 text-sky-800 rounded-xl p-3 text-xs flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0 text-sky-600" />
                    <span>Memeriksa duplikasi nomor nota di database...</span>
                  </div>
                )}

                {/* Non-blocking Duplicate Check Warning */}
                {duplicateCheckWarning && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-3 text-xs flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <span>{duplicateCheckWarning}</span>
                  </div>
                )}

                {/* Error */}
                {importError && (
                  <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-3 text-xs flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{importError}</span>
                  </div>
                )}

                {/* Prominent Duplicate Invoice Warning Banner */}
                {parsedImportData && !isCheckingDuplicates && existingInvoiceCount > 0 && (
                  <div
                    className={`rounded-xl p-3.5 text-xs flex items-start gap-2.5 border ${
                      invoicesToImport.length === 0
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : 'bg-amber-50 border-amber-300 text-amber-900'
                    }`}
                  >
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        invoicesToImport.length === 0 ? 'text-red-600' : 'text-amber-600'
                      }`}
                    />
                    <div className="space-y-1">
                      <div className="font-semibold">
                        {existingInvoiceCount.toLocaleString('id-ID')} dari{' '}
                        {parsedImportData.totalInvoices.toLocaleString('id-ID')} nomor nota sudah pernah diimpor sebelumnya dan akan otomatis dilewati agar omzet tidak ganda.
                      </div>
                      {invoicesToImport.length === 0 && (
                        <div className="text-[11px]">
                          Seluruh nota valid pada file ini sudah tercatat di database sehingga tidak ada nota baru yang perlu diimpor.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Parsed summary */}
                {parsedImportData && (
                  <div className="bg-emerald-50/60 border border-emerald-200 rounded-xl p-4 space-y-2">
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600">Total Baris Data Excel</span>
                      <span className="font-bold text-[#0F2942]">
                        {parsedImportData.totalRawRows.toLocaleString('id-ID')} baris
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600">Total Baris Item Siap Impor</span>
                      <span className="font-bold text-[#0F2942]">
                        {importableItemRowsCount.toLocaleString('id-ID')} baris
                      </span>
                    </div>
                    {parsedImportData.autoSkuCount > 0 && (
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-slate-600">Auto-SKU Dibuat</span>
                        <span className="font-semibold text-[#0D9488]">
                          {parsedImportData.autoSkuCount.toLocaleString('id-ID')} baris
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600">Total Nomor Nota</span>
                      <span className="font-bold text-[#0F2942]">
                        {parsedImportData.totalInvoices.toLocaleString('id-ID')} nota
                        {existingInvoiceCount > 0 && (
                          <span className="font-normal text-slate-500">
                            {' '}
                            ({invoicesToImport.length.toLocaleString('id-ID')} baru)
                          </span>
                        )}
                      </span>
                    </div>
                    {existingInvoiceCount > 0 && (
                      <div className="flex justify-between items-center text-xs">
                        <span className="text-amber-800">Nota Sudah Ada / Akan Dilewati</span>
                        <span className="font-bold text-amber-700">
                          {existingInvoiceCount.toLocaleString('id-ID')} nota
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-600">Rentang Tanggal</span>
                      <span className="font-semibold text-slate-800">
                        {parsedImportData.minDate
                          ? `${parsedImportData.minDate} s/d ${parsedImportData.maxDate}`
                          : '-'}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-xs border-t border-emerald-200/80 pt-2">
                      <span className="text-slate-700 font-medium">Total Nilai Penjualan</span>
                      <div className="text-right">
                        <span className="font-bold text-[#0D9488] text-sm">
                          {formatRp(
                            existingInvoiceCount > 0
                              ? importableOmzet
                              : parsedImportData.totalOmzet
                          )}
                        </span>
                        {existingInvoiceCount > 0 && (
                          <div className="text-[11px] text-slate-500">
                            Total file mentah: {formatRp(parsedImportData.totalOmzet)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Discrepancy / Mismatch Analysis Card */}
                {parsedImportData && hasImportDiscrepancies && (
                  <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <div className="text-xs font-semibold text-amber-900">
                            Analisa Selisih & Peringatan Data Excel
                          </div>
                          <div className="text-[11px] text-amber-800 mt-0.5">
                            Ditemukan perbedaan antara total baris Excel ({parsedImportData.totalRawRows.toLocaleString('id-ID')}) dan baris siap impor bersih, atau nomor nota yang sudah ada di database.
                          </div>
                        </div>
                      </div>
                    </div>

                    {Object.keys(parsedImportData.skipSummaryByReason).length > 0 && (
                      <ul className="space-y-1 bg-white/80 border border-amber-200/80 rounded-lg p-2.5 text-xs">
                        {Object.entries(parsedImportData.skipSummaryByReason).map(
                          ([code, info]) => (
                            <li
                              key={code}
                              className="flex items-center justify-between gap-2 text-slate-700"
                            >
                              <span>{info.label}</span>
                              <span className="font-semibold text-amber-900 shrink-0">
                                {info.count.toLocaleString('id-ID')} baris
                              </span>
                            </li>
                          )
                        )}
                      </ul>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={handleExportAnalysisExcel}
                        disabled={isExportingAnalysis || isImportingSales}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer"
                      >
                        {isExportingAnalysis ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Download className="w-3.5 h-3.5" />
                        )}
                        <span>Export Excel Bertanda untuk Analisa (.xlsx)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setIsDetailViewerOpen((prev) => !prev)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 hover:bg-amber-100/70 text-amber-900 text-xs font-medium transition cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>
                          {isDetailViewerOpen
                            ? 'Tutup Rincian di Layar'
                            : 'Lihat Rincian di Layar'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                {/* Paginated On-Screen Detail Viewer (50 rows/page) */}
                {parsedImportData && isDetailViewerOpen && (
                  <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                    <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            { key: 'ALL', label: 'Semua' },
                            { key: 'SKIPPED', label: 'Dilewati' },
                            { key: 'MERGED_DUPLICATE', label: 'Duplikat/Digabung' },
                            { key: 'ALREADY_IMPORTED', label: 'Sudah Diimpor' },
                            { key: 'VALID', label: 'Siap Impor' },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.key}
                            type="button"
                            onClick={() => {
                              setDetailFilterStatus(tab.key);
                              setDetailPage(1);
                            }}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                              detailFilterStatus === tab.key
                                ? 'bg-[#0F2942] text-white'
                                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {tab.label} ({importStatusCounts[tab.key].toLocaleString('id-ID')})
                          </button>
                        ))}
                      </div>
                      <span className="text-[11px] text-slate-500">
                        Halaman {Math.min(detailPage, totalDetailPages)} / {totalDetailPages}
                      </span>
                    </div>

                    <div className="max-h-72 overflow-auto">
                      <table className="w-full text-left border-collapse text-[11px]">
                        <thead className="sticky top-0 bg-slate-100 text-slate-600 z-10">
                          <tr>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">Baris</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">SKU</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">Nama</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">No. Nota</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">Tanggal</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold text-right">Qty</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold text-right">Harga</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">Status</th>
                            <th className="px-2.5 py-2 border-b border-slate-200 font-semibold">Alasan / Analisa</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {paginatedAnalyzedRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={9}
                                className="px-3 py-6 text-center text-slate-400"
                              >
                                Tidak ada baris dengan status ini.
                              </td>
                            </tr>
                          ) : (
                            paginatedAnalyzedRows.map((row) => (
                              <tr
                                key={`${row.excelRowNumber}-${row.notaNo}-${row.resolvedSku}`}
                                className={
                                  row.status === 'SKIPPED'
                                    ? 'bg-red-50/70'
                                    : row.status === 'MERGED_DUPLICATE' ||
                                        row.status === 'ALREADY_IMPORTED'
                                      ? 'bg-amber-50/70'
                                      : 'hover:bg-slate-50'
                                }
                              >
                                <td className="px-2.5 py-1.5 font-mono text-slate-600">
                                  {row.excelRowNumber}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-800 whitespace-nowrap">
                                  <span>{row.resolvedSku || row.sku || '-'}</span>
                                  {row.isAutoSku && (
                                    <span className="ml-1 px-1 py-0.5 rounded bg-teal-100 text-teal-800 text-[9px] font-semibold">
                                      AUTO
                                    </span>
                                  )}
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-800 max-w-[160px] truncate">
                                  {row.name || '-'}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono text-slate-700 whitespace-nowrap">
                                  {row.notaNo || '-'}
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-700 whitespace-nowrap">
                                  {row.resolvedSaleDate || row.saleDateRaw || '-'}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono">
                                  {String(row.quantityRaw ?? row.resolvedQuantity)}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono">
                                  {String(row.salePriceRaw ?? row.resolvedSalePrice)}
                                </td>
                                <td className="px-2.5 py-1.5 whitespace-nowrap">
                                  <span
                                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                      row.status === 'SKIPPED'
                                        ? 'bg-red-100 text-red-800'
                                        : row.status === 'MERGED_DUPLICATE' ||
                                            row.status === 'ALREADY_IMPORTED'
                                          ? 'bg-amber-100 text-amber-800'
                                          : 'bg-emerald-100 text-emerald-800'
                                    }`}
                                  >
                                    {row.status === 'SKIPPED'
                                      ? 'DILEWATI'
                                      : row.status === 'MERGED_DUPLICATE'
                                        ? 'DIGABUNG'
                                        : row.status === 'ALREADY_IMPORTED'
                                          ? 'SUDAH DIIMPOR'
                                          : 'SIAP IMPOR'}
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5 text-slate-700">
                                  {row.reasonLabel}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>

                    {filteredAnalyzedRows.length > DETAIL_PAGE_SIZE && (
                      <div className="px-3.5 py-2 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-600">
                        <span>
                          Menampilkan{' '}
                          {((Math.min(detailPage, totalDetailPages) - 1) * DETAIL_PAGE_SIZE + 1).toLocaleString('id-ID')}
                          –
                          {Math.min(
                            Math.min(detailPage, totalDetailPages) * DETAIL_PAGE_SIZE,
                            filteredAnalyzedRows.length
                          ).toLocaleString('id-ID')}{' '}
                          dari {filteredAnalyzedRows.length.toLocaleString('id-ID')} baris
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailPage((p) => Math.max(1, p - 1))}
                            disabled={detailPage <= 1}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                            <span>Prev</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDetailPage((p) => Math.min(totalDetailPages, p + 1))
                            }
                            disabled={detailPage >= totalDetailPages}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                          >
                            <span>Next</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Cash flow checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncImportToCashFlow}
                    onChange={(e) => setSyncImportToCashFlow(e.target.checked)}
                    disabled={isImportingSales}
                    className="mt-0.5 rounded border-slate-300 text-[#0D9488] focus:ring-[#0D9488]"
                  />
                  <div className="text-xs">
                    <div className="font-medium text-slate-800">
                      Catat juga sebagai Kas Masuk di Arus Kas Keuangan (Cash Flow)
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Catatan: Stok fisik gudang saat ini tidak akan dipotong karena data merupakan penjualan historis.
                    </div>
                  </div>
                </label>

                {/* Live Progress Bar */}
                {isImportingSales && importProgress && (
                  <div className="bg-[#0D9488]/5 border border-[#0D9488]/25 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs font-semibold text-[#0D9488]">
                      <span className="truncate pr-2">{importProgress.stageLabel}</span>
                      <span>
                        {Math.min(
                          100,
                          Math.round(
                            (importProgress.processedRows / Math.max(1, importProgress.totalRows)) * 100
                          )
                        )}%
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#0D9488] transition-all duration-150"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (importProgress.processedRows / Math.max(1, importProgress.totalRows)) * 100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={handleCloseImportModal}
                  disabled={isImportingSales}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-100 text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmImportSales}
                  disabled={
                    !parsedImportData ||
                    invoicesToImport.length === 0 ||
                    isImportingSales ||
                    isParsingImport ||
                    isCheckingDuplicates
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0D9488] hover:bg-[#0B7A70] disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold transition shadow-sm cursor-pointer"
                >
                  {isImportingSales ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Mengimpor...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5" />
                      <span>Mulai Import Data</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Detail Nota & Cetak Ulang Struk Thermal */}
        <SaleReceiptModal
          isOpen={Boolean(selectedSaleId)}
          saleId={selectedSaleId}
          onClose={() => setSelectedSaleId(null)}
          profile={koperasiProfile}
        />

      </div>
          </DataOriginScope>
    </AdminLayout>
  );
}
