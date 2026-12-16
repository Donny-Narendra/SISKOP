import { useState, useEffect, useCallback, useMemo } from 'react';
import AdminLayout from '../../../components/layout/AdminLayout';
import { DataOriginScope } from '../../../components/common/DataOriginScope';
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
  ChevronLeft
} from 'lucide-react';
import SaleReceiptModal from '../../../components/admin/SaleReceiptModal';
import {
  getEndOfDayReport,
  getFastMovingProducts,
  getStockValuation,
  getShiftReconciliationReport,
  checkDuplicateHistoricalSalesInvoices,
  importHistoricalSalesBatch,
  type EndOfDayReport,
  type FastMovingProduct,
  type StockValuation,
  type CashierShift,
  type HistoricalSalesImportProgress
} from '../../../services/retail-report.service';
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
const getLocalDateString = (d = new Date()) => {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const formatRp = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');
const today = getLocalDateString();
const startOfMonth = getLocalDateString(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
const DETAIL_PAGE_SIZE = 50;

type TabKey = 'tutup-kasir' | 'terlaris' | 'stok';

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
  accentColor = '#0D9488'
) => (
  <div
    className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm flex flex-col justify-between"
    style={{ borderLeftColor: accentColor, borderLeftWidth: 4 }}
  >
    <div className="text-slate-500 text-sm font-medium mb-2">{label}</div>
    <div className="text-2xl font-semibold text-[#0F2942]">{value}</div>
    <div className="text-xs text-slate-500 mt-2">{sub}</div>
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
export default function LaporanRetail() {
  const { showToast } = useFeedback();
  const [activeTab, setActiveTab] = useState<TabKey>('tutup-kasir');

  // Filters
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);

  // Data state
  const [eodData, setEodData] = useState<EndOfDayReport | null>(null);
  const [fastMoving, setFastMoving] = useState<FastMovingProduct[]>([]);
  const [stockData, setStockData] = useState<StockValuation | null>(null);
  const [shiftHistory, setShiftHistory] = useState<CashierShift[]>([]);
  const [selectedShiftForZReport, setSelectedShiftForZReport] = useState<CashierShift | null>(null);
  const [selectedSaleId, setSelectedSaleId] = useState<string | null>(null);
  const [koperasiProfile, setKoperasiProfile] = useState<KoperasiProfile>(DEFAULT_KOPERASI_PROFILE);

  // Loading / error
  const [loading, setLoading] = useState(false);
  const [isExportingSalesExcel, setIsExportingSalesExcel] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  // Fetch Koperasi Profile on mount for Z-Report branding
  useEffect(() => {
    getKoperasiProfile()
      .then(p => {
        if (p) setKoperasiProfile(p);
      })
      .catch(() => {});
  }, []);

  const loadRetailReport = useCallback(async (isManualSync = false) => {
    setLoading(true);
    setError(null);
    try {
      const [eod, fast, stock, shifts] = await Promise.all([
        getEndOfDayReport(startDate, endDate),
        getFastMovingProducts(startDate, endDate),
        getStockValuation(),
        getShiftReconciliationReport(startDate, endDate),
      ]);
      const resolvedShifts = shifts && shifts.length > 0 ? shifts : (eod?.shifts || []);
      setEodData(eod);
      setFastMoving(fast);
      setStockData(stock);
      setShiftHistory(resolvedShifts);
      setOutOfStockPage(1);

      if (isManualSync) {
        const txCount = eod?.transactions?.length ?? 0;
        const shiftCount = resolvedShifts.length;
        showToast(
          `Sinkronisasi POS berhasil: ${txCount} transaksi dan ${shiftCount} sesi shift dimuat.`,
          'success'
        );
      }
    } catch (e: any) {
      const errMsg = e?.message || 'Gagal memuat data laporan retail. Periksa koneksi server.';
      console.error('Error loading retail report:', e);
      setError(errMsg);
      showToast(errMsg, 'error');
    } finally {
      setLoading(false);
    }
  }, [startDate, endDate, showToast]);

  // Auto-load on mount and when dates change
  useEffect(() => {
    loadRetailReport(false);
  }, [loadRetailReport]);

  // Preset buttons
  const applyPreset = (preset: 'today' | 'yesterday' | 'month') => {
    const d = new Date();
    if (preset === 'today') {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === 'yesterday') {
      const y = new Date(d);
      y.setDate(d.getDate() - 1);
      const ys = getLocalDateString(y);
      setStartDate(ys);
      setEndDate(ys);
    } else {
      setStartDate(startOfMonth);
      setEndDate(today);
    }
  };

  const handleExportExcel = () =>
    exportRetailToExcel({ startDate, endDate }, eodData, fastMoving, stockData, shiftHistory);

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
      await loadRetailReport(false);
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
      <DataOriginScope origin="D1_LIVE">
      <div className="p-6 max-w-7xl mx-auto space-y-6 text-[#0F2942] print:p-0">

        {/* ── Page Header ── */}
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <div className="text-sm text-slate-500 mb-1 flex items-center gap-1">
              <span>SIMKOP</span>
              <ChevronRight className="w-3 h-3" />
              <span>Laporan</span>
              <ChevronRight className="w-3 h-3" />
              <span className="font-semibold text-slate-800">Laporan Retail &amp; Inventori</span>
            </div>
            <h1 className="text-3xl font-semibold text-[#0F2942] flex items-center gap-2">
              <Store className="w-8 h-8 text-[#0D9488]" />
              Laporan Retail &amp; Inventori Toko
            </h1>
            <p className="text-slate-600 mt-1 max-w-3xl text-sm">
              Konsolidasi omzet penjualan kasir, rekonsiliasi kas/simpanan anggota,
              analisis margin laba kotor, serta valuasi aset gudang.
            </p>
          </div>
          <div className="flex items-center gap-3 print:hidden">
            <span className="px-3 py-1 bg-[#F8FAFC] border border-[#CBD5E1] rounded-full text-sm font-medium">
              {new Date().toLocaleString('id-ID', { month: 'long', year: 'numeric' })}
            </span>
            <button
              onClick={() => loadRetailReport(true)}
              disabled={loading}
              className="flex items-center gap-2 px-4 py-2 bg-[#0D9488] text-white rounded-lg hover:bg-[#0B7A70] transition shadow-sm font-medium disabled:opacity-60"
            >
              {loading
                ? <Loader2 className="w-4 h-4 animate-spin" />
                : <RefreshCcw className="w-4 h-4" />}
              Sinkronisasi POS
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
            <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Dari Tanggal
            </label>
            <div className="relative">
              <Calendar className="absolute inset-y-0 left-3 m-auto h-4 w-4 text-slate-400" />
              <input
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                className="pl-10 pr-3 py-2 border border-[#CBD5E1] rounded-lg text-sm bg-[#F8FAFC] focus:outline-none focus:border-[#0D9488]"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
              Sampai Tanggal
            </label>
            <div className="relative">
              <Calendar className="absolute inset-y-0 left-3 m-auto h-4 w-4 text-slate-400" />
              <input
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className="pl-10 pr-3 py-2 border border-[#CBD5E1] rounded-lg text-sm bg-[#F8FAFC] focus:outline-none focus:border-[#0D9488]"
              />
            </div>
          </div>

          {/* Presets */}
          <div className="flex gap-2">
            {(['today', 'yesterday', 'month'] as const).map(p => (
              <button
                key={p}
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
              onClick={handleExportExcel}
              className="flex items-center gap-2 px-4 py-2 bg-[#10B981] text-white rounded-lg hover:bg-[#059669] transition font-medium shadow-sm"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Export Excel
            </button>
            <button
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
            <button onClick={() => setActiveTab('tutup-kasir')} className={navLinkClass(activeTab === 'tutup-kasir')}>
              <Wallet className="w-4 h-4" /> Tutup Kasir Harian &amp; Rekonsiliasi
            </button>
            <button onClick={() => setActiveTab('terlaris')} className={navLinkClass(activeTab === 'terlaris')}>
              <TrendingUp className="w-4 h-4" /> Produk Terlaris &amp; Margin Laba
            </button>
            <button onClick={() => setActiveTab('stok')} className={navLinkClass(activeTab === 'stok')}>
              <Package className="w-4 h-4" /> Status Stok &amp; Valuasi Gudang
            </button>
          </nav>
        </div>

        {/* ── Loading overlay ── */}
        {loading && (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="w-8 h-8 text-[#0D9488] animate-spin" />
            <span className="ml-3 text-slate-500">Memuat data laporan...</span>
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
                    <div className="flex items-center gap-2 text-slate-500 text-sm font-medium mb-2">
                      <BarChart2 className="w-4 h-4" /> Total Omzet
                    </div>
                    <div className="text-3xl font-semibold text-[#0F2942]">
                      {formatRp(eodData?.totalOmzet ?? 0)}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {eodData?.transactions.length ?? 0} transaksi
                    </div>
                  </div>
                  {metricCard(
                    'Uang Tunai Kasir',
                    formatRp(eodData?.paidCash ?? 0),
                    'Fisik laci kasir siap setoran',
                    '#0D9488'
                  )}
                  {metricCard(
                    'Potong Simpanan',
                    formatRp(eodData?.paidDeposit ?? 0),
                    'Terdebit otomatis rekening anggota',
                    '#10B981'
                  )}
                  {metricCard(
                    'Bon Toko / Piutang',
                    formatRp(eodData?.paidCredit ?? 0),
                    'Jatuh tempo potong gaji bulan depan',
                    '#F59E0B'
                  )}
                </div>

                {/* ── Section: Riwayat Sesi Shift & Rekonsiliasi Kasir ── */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-[#0F2942] flex items-center gap-2">
                        <Receipt className="w-4 h-4 text-[#0D9488]" />
                        Riwayat Sesi Shift &amp; Rekonsiliasi Kasir
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Audit modal kas kecil awal, penjualan tunai, dan rekonsiliasi selisih kas fisik per kasir.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs bg-slate-100 text-slate-600 px-2.5 py-1 rounded-full font-medium">
                        {shiftHistory.length} sesi shift
                      </span>
                    </div>
                  </div>

                  {shiftHistory.length === 0 ? (
                    <div className="py-12 text-center text-slate-400">
                      <Wallet className="w-10 h-10 mx-auto text-slate-300 mb-2" />
                      <p>Tidak ada riwayat sesi shift kasir pada rentang tanggal ini.</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-[#F8FAFC] text-slate-500 text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                          <tr>
                            <th className="px-4 py-3">No. Shift</th>
                            <th className="px-4 py-3">Waktu Buka / Tutup</th>
                            <th className="px-4 py-3">Kasir</th>
                            <th className="px-4 py-3 text-right">Modal Awal</th>
                            <th className="px-4 py-3 text-right text-[#0D9488]">Penjualan Tunai</th>
                            <th className="px-4 py-3 text-right">Uang Fisik (Actual)</th>
                            <th className="px-4 py-3 text-center">Selisih Kas</th>
                            <th className="px-4 py-3 text-center">Status</th>
                            <th className="px-4 py-3">Catatan</th>
                            <th className="px-4 py-3 text-center">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {shiftHistory.map((s) => (
                            <tr key={s.id} className="hover:bg-slate-50 transition">
                              <td className="px-4 py-3 font-mono text-xs font-semibold text-[#0F2942]">
                                {s.shift_number}
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-600">
                                <div className="font-medium text-slate-700">{formatDateTime(s.opened_at)}</div>
                                <div className="text-[11px] text-slate-400">
                                  {s.closed_at ? `Tutup: ${formatDateTime(s.closed_at)}` : '(Masih Berjalan)'}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-slate-800 font-medium">
                                {s.cashier_name || 'Kasir POS'}
                              </td>
                              <td className="px-4 py-3 text-right font-medium text-slate-700">
                                {formatRp(s.initial_cash)}
                              </td>
                              <td className="px-4 py-3 text-right font-semibold text-[#0D9488]">
                                <div>{formatRp(s.cash_sales)}</div>
                                {(s.status === 'open' || !s.closed_at) && (
                                  <div className="text-[10px] font-medium text-emerald-600">
                                    Real-time (Sesi Aktif)
                                  </div>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right font-semibold text-slate-900">
                                {s.status === 'closed' ? formatRp(s.actual_cash) : <span className="text-slate-400 italic">Belum Tutup</span>}
                              </td>
                              <td className="px-4 py-3 text-center">
                                {s.status === 'closed' ? (
                                  <ShiftDifferenceBadge diff={s.difference} />
                                ) : (
                                  <span className="text-xs text-slate-400">-</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-center">
                                <ShiftStatusBadge status={s.status} />
                              </td>
                              <td className="px-4 py-3 text-xs text-slate-500 max-w-[150px] truncate" title={s.notes || ''}>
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
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Transactions table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
                    <h3 className="font-semibold text-[#0F2942] flex items-center gap-2">
                      <ShoppingCart className="w-4 h-4 text-[#0D9488]" />
                      Log Transaksi Penjualan
                    </h3>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-xs text-slate-500 mr-1">
                        {eodData?.transactions.length ?? 0} record ditemukan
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
                  {eodData && eodData.transactions.length === 0 ? (
                    <div className="py-16 text-center text-slate-400">
                      Tidak ada transaksi pada periode ini.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-white text-slate-500 text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                          <tr>
                            <th className="px-4 py-3">Tgl Pembukuan / Waktu</th>
                            <th className="px-4 py-3">No. Nota</th>
                            <th className="px-4 py-3">Kasir</th>
                            <th className="px-4 py-3">Pembeli</th>
                            <th className="px-4 py-3 text-right">Total</th>
                            <th className="px-4 py-3 text-right text-[#0D9488]">Tunai</th>
                            <th className="px-4 py-3 text-right text-[#10B981]">Simpanan</th>
                            <th className="px-4 py-3 text-right text-[#F59E0B]">Bon Toko</th>
                            <th className="px-4 py-3 text-center">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {(eodData?.transactions ?? []).map((t: any) => {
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
                              <tr key={t.id} className="hover:bg-slate-50">
                                <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                                  <div className="font-medium text-slate-800">{formattedTxDate}</div>
                                  <div className="text-[11px] text-slate-400">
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
                                    className="text-indigo-600 hover:text-indigo-800 hover:underline font-mono text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer group"
                                    title="Lihat rincian item & cetak ulang struk"
                                  >
                                    <Receipt className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                    <span>{t.sale_number}</span>
                                    <Eye className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                                  </button>
                                </td>
                                <td className="px-4 py-3">{t.pengelola?.nama ?? '-'}</td>
                                <td className="px-4 py-3">{t.anggota?.nama ?? 'Non-Anggota'}</td>
                                <td className="px-4 py-3 text-right font-medium">{formatRp(t.total_amount)}</td>
                                <td className="px-4 py-3 text-right text-[#0D9488]">
                                  {t.paid_cash > 0 ? formatRp(t.paid_cash) : <span className="text-slate-300">-</span>}
                                </td>
                                <td className="px-4 py-3 text-right text-[#10B981]">
                                  {t.paid_deposit > 0 ? formatRp(t.paid_deposit) : <span className="text-slate-300">-</span>}
                                </td>
                                <td className="px-4 py-3 text-right text-[#F59E0B]">
                                  {t.paid_credit > 0 ? formatRp(t.paid_credit) : <span className="text-slate-300">-</span>}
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
                              </tr>
                            );
                          })}
                        </tbody>
                        {eodData && eodData.transactions.length > 0 && (
                          <tfoot className="bg-[#F8FAFC] border-t-2 border-[#CBD5E1] font-semibold text-sm">
                            <tr>
                              <td data-origin-static="true" colSpan={4} className="px-4 py-3 text-right text-black">TOTAL REKONSILIASI</td>
                              <td className="px-4 py-3 text-right">{formatRp(eodData.totalOmzet)}</td>
                              <td className="px-4 py-3 text-right text-[#0D9488]">{formatRp(eodData.paidCash)}</td>
                              <td className="px-4 py-3 text-right text-[#10B981]">{formatRp(eodData.paidDeposit)}</td>
                              <td className="px-4 py-3 text-right text-[#F59E0B]">{formatRp(eodData.paidCredit)}</td>
                              <td />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ═══════════════════════════════════════
                TAB 2 – Produk Terlaris & Margin
            ═══════════════════════════════════════ */}
            {activeTab === 'terlaris' && (
              <div className="space-y-6">
                {/* Top 3 fast-mover showcase */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {fastMoving.slice(0, 3).map(item => (
                    <div key={item.sku} className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm relative overflow-hidden">
                      <div className="absolute top-0 right-0 bg-[#0D9488] text-white text-xs font-bold px-3 py-1 rounded-bl-lg">
                        #{item.rank}
                      </div>
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-lg bg-[#F0FDFA] flex items-center justify-center shrink-0">
                          <BadgeDollarSign className="w-5 h-5 text-[#0D9488]" />
                        </div>
                        <div className="flex-1 pr-8">
                          <h4 className="font-semibold text-[#0F2942] leading-tight">{item.name}</h4>
                          <p className="text-xs text-slate-400 mt-0.5">{item.category}</p>
                        </div>
                      </div>
                      <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-3 gap-2 text-center">
                        <div>
                          <div className="text-xs text-slate-400 uppercase font-semibold">Qty</div>
                          <div className="font-bold text-[#0F2942]">{item.qty.toLocaleString('id-ID')}</div>
                        </div>
                        <div>
                          <div className="text-xs text-slate-400 uppercase font-semibold">Omzet</div>
                          <div className="font-semibold text-[#0F2942] text-xs">{formatRp(item.omzet)}</div>
                        </div>
                        <div>
                          <div className="text-xs text-[#10B981] uppercase font-semibold">Margin</div>
                          <div className="font-bold text-[#10B981]">{item.margin.toFixed(1)}%</div>
                        </div>
                      </div>
                    </div>
                  ))}
                  {fastMoving.length === 0 && (
                    <div className="col-span-3 py-12 text-center text-slate-400 bg-white rounded-xl border border-[#E2E8F0]">
                      Tidak ada data penjualan pada periode ini.
                    </div>
                  )}
                </div>

                {/* Ranking table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC]">
                    <h3 className="font-semibold text-[#0F2942]">Peringkat Produk Terlaris &amp; Margin Laba</h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-white text-slate-500 text-xs uppercase font-semibold border-b border-[#CBD5E1]">
                        <tr>
                          <th className="px-4 py-3">#</th>
                          <th className="px-4 py-3">SKU</th>
                          <th className="px-4 py-3">Nama Produk</th>
                          <th className="px-4 py-3">Kategori</th>
                          <th className="px-4 py-3 text-right">Qty</th>
                          <th className="px-4 py-3 text-right">Omzet</th>
                          <th className="px-4 py-3 text-right">HPP Modal</th>
                          <th className="px-4 py-3 text-right text-[#0D9488]">Laba Kotor</th>
                          <th className="px-4 py-3 min-w-[140px]">Margin %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E2E8F0]">
                        {fastMoving.map(p => (
                          <tr key={p.sku} className="hover:bg-slate-50">
                            <td className="px-4 py-3 font-bold text-[#0D9488]">{p.rank}</td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-500">{p.sku}</td>
                            <td className="px-4 py-3 font-medium">{p.name}</td>
                            <td className="px-4 py-3 text-slate-500">{p.category}</td>
                            <td className="px-4 py-3 text-right">{p.qty.toLocaleString('id-ID')}</td>
                            <td className="px-4 py-3 text-right">{formatRp(p.omzet)}</td>
                            <td className="px-4 py-3 text-right text-slate-500">{formatRp(p.hpp)}</td>
                            <td className="px-4 py-3 text-right font-medium text-[#0D9488]">{formatRp(p.labaKotor)}</td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <div className="flex-1 bg-slate-200 rounded-full h-2">
                                  <div
                                    className="bg-[#10B981] h-2 rounded-full transition-all"
                                    style={{ width: `${Math.min(p.margin, 100)}%` }}
                                  />
                                </div>
                                <span className="text-xs font-semibold text-[#10B981] w-12 text-right">
                                  {p.margin.toFixed(1)}%
                                </span>
                              </div>
                            </td>
                          </tr>
                        ))}
                        {fastMoving.length === 0 && (
                          <tr>
                            <td colSpan={9} className="px-4 py-16 text-center text-slate-400">
                              Tidak ada data penjualan pada periode ini.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* ═══════════════════════════════════════
                TAB 3 – Status Stok & Valuasi
            ═══════════════════════════════════════ */}
            {activeTab === 'stok' && (
              <div className="space-y-6">
                {/* Metric Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm">
                    <div className="text-slate-500 text-sm font-medium mb-2">Valuasi Aset Toko (HPP)</div>
                    <div className="text-3xl font-semibold text-[#0F2942]">
                      {formatRp(stockData?.totalValuasiAset ?? 0)}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      {stockData?.items.length ?? 0} SKU aktif
                    </div>
                  </div>
                  <div className="bg-white p-5 rounded-xl border border-[#E2E8F0] shadow-sm border-l-4 border-l-[#0D9488]">
                    <div className="text-slate-500 text-sm font-medium mb-2">Potensi Penjualan (Retail)</div>
                    <div className="text-3xl font-semibold text-[#0D9488]">
                      {formatRp(stockData?.potensiPenjualan ?? 0)}
                    </div>
                    <div className="text-xs text-slate-400 mt-1">
                      Laba bruto: {formatRp(stockData?.labaBruto ?? ((stockData?.potensiPenjualan ?? 0) - (stockData?.totalValuasiAset ?? 0)))}
                    </div>
                  </div>
                  <div className={`p-5 rounded-xl border shadow-sm ${
                    (stockData?.kritisCount ?? 0) > 0
                      ? 'bg-[#FEF2F2] border-[#FECACA]'
                      : 'bg-[#ECFDF5] border-[#BBF7D0]'
                  }`}>
                    <div className={`text-sm font-medium mb-2 flex items-center gap-2 ${
                      (stockData?.kritisCount ?? 0) > 0 ? 'text-[#991B1B]' : 'text-[#047857]'
                    }`}>
                      <AlertTriangle className="w-4 h-4" /> Stok Kritis Butuh Restock
                    </div>
                    <div className={`text-3xl font-semibold ${
                      (stockData?.kritisCount ?? 0) > 0 ? 'text-[#991B1B]' : 'text-[#047857]'
                    }`}>
                      {stockData?.kritisCount ?? 0} Item
                    </div>
                    <div className={`text-xs mt-1 ${
                      (stockData?.kritisCount ?? 0) > 0 ? 'text-[#991B1B]' : 'text-[#047857]'
                    }`}>
                      {(stockData?.kritisCount ?? 0) > 0 ? 'Segera terbitkan Purchase Order' : 'Stok dalam kondisi aman'}
                    </div>
                  </div>
                </div>

                {/* Inventory table */}
                <div className="bg-white rounded-xl border border-[#E2E8F0] overflow-hidden shadow-sm">
                  <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
                    <h3 className="font-semibold text-[#0F2942]">Inventori Produk &amp; Peringatan Stok Buffer</h3>
                    <span className="text-xs text-slate-500">
                      {totalOutOfStock} produk habis
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-white text-slate-500 text-xs uppercase font-semibold border-b border-[#CBD5E1]">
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
                          <tr
                            key={item.id}
                            className="hover:bg-slate-50 bg-[#FEF2F2]/40"
                          >
                            <td className="px-4 py-3 font-mono text-xs text-slate-500">{item.sku || '-'}</td>
                            <td className="px-4 py-3 font-medium">{item.name}</td>
                            <td className="px-4 py-3 text-right text-rose-600 font-bold">
                              0 {item.unit || 'pcs'}
                            </td>
                            <td className="px-4 py-3">
                              <span className="bg-rose-100 text-rose-700 border border-rose-200 px-2.5 py-0.5 rounded-full text-xs font-semibold">
                                Habis
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right text-slate-600">{formatRp(item.buy_price)}</td>
                            <td className="px-4 py-3 text-right">{formatRp(item.sell_price)}</td>
                            <td className="px-4 py-3 text-right font-medium">{formatRp(0)}</td>
                          </tr>
                        ))}
                        {totalOutOfStock === 0 && (
                          <tr>
                            <td colSpan={7} className="px-4 py-16 text-center text-slate-400">
                              Tidak ada produk yang habis saat ini. Seluruh stok barang tersedia di gudang.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  {totalOutOfStock > 0 && (
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-6 py-4 border-t border-slate-100 bg-white rounded-b-xl text-xs sm:text-sm text-slate-600">
                      <div className="flex items-center gap-3">
                        <span>
                          Menampilkan <strong className="font-semibold text-slate-800">{outOfStockStartIndex + 1}-{outOfStockEndIndex}</strong> dari <strong className="font-semibold text-slate-800">{totalOutOfStock}</strong> produk habis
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
                        <span className="px-3 py-1.5 text-xs font-semibold text-slate-800">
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
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto print:p-0 print:bg-white">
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
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 print:hidden">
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
