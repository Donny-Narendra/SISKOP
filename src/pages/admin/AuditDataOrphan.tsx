import React, { useState, useMemo, useCallback } from 'react';
import { Link, useInRouterContext, useSearchParams } from 'react-router-dom';
import {
  ShieldCheck,
  ShieldAlert,
  Play,
  Search,
  Eye,
  X,
  ArrowLeft,
  Wrench,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Landmark,
  Wallet,
  CreditCard,
  BookOpen,
} from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import { useFeedback } from '../../context/FeedbackContext';
import {
  CONSISTENCY_CATEGORY_LABELS,
  CONSISTENCY_CATEGORY_ORDER,
  repairEngineSummaryIssues,
  resolveDefaultFiscalYearWib,
  scanEngineConsistency,
  type ConsistencyCategory,
  type ConsistencyIssue,
  type ConsistencyScanResult,
} from '../../services/orphanAuditService';

export interface AuditDataOrphanProps {
  initialResult?: ConsistencyScanResult | null;
  initialYear?: number;
}

const CATEGORY_ICONS: Record<ConsistencyCategory, React.ComponentType<{ className?: string }>> = {
  engine1_loans: CreditCard,
  engine2_deposits: Wallet,
  engine3_flexible_credits: Landmark,
  cash_flow_integrity: BookOpen,
};

const SOURCE_TABLE_LABELS: Record<ConsistencyIssue['sourceTable'], string> = {
  loans: 'loans (Mesin 1)',
  member_deposits: 'member_deposits (Mesin 2)',
  flexible_credits: 'flexible_credits (Mesin 3)',
  anggota: 'anggota (Kliring)',
  sales: 'sales (POS Retail)',
  cash_flow: 'cash_flow (Buku Kas)',
};

function parseFiscalYearParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d{4}$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 2000 && parsed <= 2100 ? parsed : null;
}

function buildFiscalYearOptions(currentWibYear: number, selectedYear: number): number[] {
  const years = new Set<number>([
    currentWibYear + 1,
    currentWibYear,
    currentWibYear - 1,
    currentWibYear - 2,
    currentWibYear - 3,
    selectedYear,
  ]);
  return Array.from(years)
    .filter((yr) => yr >= 2000 && yr <= 2100)
    .sort((a, b) => b - a);
}

function formatRupiahDisplay(amount: number): string {
  const rounded = Math.round(Number(amount) || 0);
  if (rounded < 0) {
    return `-Rp ${Math.abs(rounded).toLocaleString('id-ID')}`;
  }
  return `Rp ${rounded.toLocaleString('id-ID')}`;
}

function formatDiagnosticValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'number') {
    return formatRupiahDisplay(value);
  }
  return String(value);
}

function formatAuditTimestamp(isoString?: string | null): string {
  if (!isoString) return '-';
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return String(isoString).slice(0, 16) || '-';
  }
  return parsed.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatIssueDate(dateStr?: string | null): string {
  if (!dateStr) return '-';
  const trimmed = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsed = new Date(trimmed.slice(0, 10) + 'T00:00:00');
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
  }
  return trimmed.slice(0, 10) || '-';
}

interface AuditDataOrphanContentProps extends AuditDataOrphanProps {
  urlYear?: number | null;
}

function AuditDataOrphanContent({
  initialResult,
  initialYear,
  urlYear = null,
}: AuditDataOrphanContentProps) {
  const { showToast } = useFeedback();
  const inRouter = useInRouterContext();
  const currentWibYear = useMemo(() => resolveDefaultFiscalYearWib(), []);

  const defaultSelectedYear =
    initialYear ?? urlYear ?? initialResult?.year ?? currentWibYear;

  const [selectedYear, setSelectedYear] = useState<number>(defaultSelectedYear);
  const [result, setResult] = useState<ConsistencyScanResult | null>(
    initialResult ?? null
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [isRepairing, setIsRepairing] = useState<boolean>(false);

  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ConsistencyCategory>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [detailIssue, setDetailIssue] = useState<ConsistencyIssue | null>(null);
  const [pendingRepairIssues, setPendingRepairIssues] = useState<ConsistencyIssue[] | null>(
    null
  );

  const availableYears = useMemo(
    () => buildFiscalYearOptions(currentWibYear, selectedYear),
    [currentWibYear, selectedYear]
  );

  const handleRunScan = useCallback(
    async (targetYear: number = selectedYear) => {
      if (loading || isRepairing) return;
      setLoading(true);
      try {
        const scanResult = await scanEngineConsistency(targetYear);
        setResult(scanResult);
        setSelectedIds(new Set());
        setCategoryFilter('ALL');
        if (scanResult.totalIssues === 0) {
          showToast(
            `Pemeriksaan Tahun Fiskal ${scanResult.year} selesai: 0 anomali ditemukan.`,
            'success'
          );
        } else {
          showToast(
            `Ditemukan ${scanResult.totalIssues} anomali konsistensi pada Tahun Fiskal ${scanResult.year}.`,
            'warning'
          );
        }
      } catch (err: any) {
        console.error('Gagal memeriksa konsistensi 3 Mesin:', err);
        showToast(
          'Gagal menjalankan pemeriksaan konsistensi: ' +
            (err?.message || 'Terjadi kesalahan sistem'),
          'error'
        );
      } finally {
        setLoading(false);
      }
    },
    [selectedYear, loading, isRepairing, showToast]
  );

  const issues = useMemo(() => result?.issues ?? [], [result]);

  const filteredIssues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return issues.filter((issue) => {
      if (categoryFilter !== 'ALL' && issue.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        issue.referenceCode.toLowerCase().includes(q) ||
        issue.issueCode.toLowerCase().includes(q) ||
        issue.description.toLowerCase().includes(q) ||
        issue.reason.toLowerCase().includes(q) ||
        issue.sourceTable.toLowerCase().includes(q) ||
        (issue.memberName || '').toLowerCase().includes(q) ||
        (issue.memberNrp || '').toLowerCase().includes(q) ||
        issue.recordId.toLowerCase().includes(q)
      );
    });
  }, [issues, categoryFilter, searchQuery]);

  const repairableFilteredIssues = useMemo(
    () => filteredIssues.filter((issue) => issue.repairable),
    [filteredIssues]
  );

  const allRepairableFilteredSelected =
    repairableFilteredIssues.length > 0 &&
    repairableFilteredIssues.every((issue) => selectedIds.has(issue.id));

  const toggleSelectAllRepairable = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allRepairableFilteredSelected) {
        for (const issue of repairableFilteredIssues) {
          next.delete(issue.id);
        }
      } else {
        for (const issue of repairableFilteredIssues) {
          next.add(issue.id);
        }
      }
      return next;
    });
  };

  const toggleSelectIssue = (issue: ConsistencyIssue) => {
    if (!issue.repairable) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(issue.id)) {
        next.delete(issue.id);
      } else {
        next.add(issue.id);
      }
      return next;
    });
  };

  const selectedRepairableIssues = useMemo(
    () => issues.filter((issue) => issue.repairable && selectedIds.has(issue.id)),
    [issues, selectedIds]
  );

  const allRepairableIssues = useMemo(
    () => issues.filter((issue) => issue.repairable),
    [issues]
  );

  const handleConfirmRepair = async () => {
    if (!pendingRepairIssues || pendingRepairIssues.length === 0 || isRepairing) return;
    setIsRepairing(true);
    try {
      const repairRes = await repairEngineSummaryIssues(pendingRepairIssues);
      if (repairRes.errors.length > 0) {
        showToast(
          `Sebagian perbaikan gagal: ${repairRes.errors.join('; ')}`,
          repairRes.repairedCount > 0 ? 'warning' : 'error'
        );
      } else if (repairRes.repairedCount > 0) {
        showToast(
          `Berhasil memperbaiki ${repairRes.repairedCount} ringkasan mesin (${repairRes.updatedTables.join(', ')}).`,
          'success'
        );
      } else {
        showToast(
          `Tidak ada baris yang berubah (${repairRes.skippedCount} dilewati).`,
          'info'
        );
      }
      setPendingRepairIssues(null);
      const refreshed = await scanEngineConsistency(result?.year ?? selectedYear);
      setResult(refreshed);
      setSelectedIds(new Set());
    } catch (err: any) {
      showToast(
        'Gagal memperbaiki ringkasan mesin: ' + (err?.message || 'Kesalahan sistem'),
        'error'
      );
    } finally {
      setIsRepairing(false);
    }
  };

  const totalCount = result?.totalIssues ?? 0;

  return (
    <AdminLayout>
      <DataOriginScope origin="D1_LIVE">
        <div className="space-y-6">
          {/* Header & On-Demand Fiscal Year Controls */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 pb-4 border-b border-outline-variant/30">
            <div className="space-y-1">
              <div
                data-origin-static="true"
                className="flex items-center gap-2 text-xs"
              >
                {inRouter ? (
                  <Link
                    to="/admin/laporan-keuangan"
                    data-origin-static="true"
                    className="inline-flex items-center gap-1.5 font-semibold hover:text-primary transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Laporan Keuangan
                  </Link>
                ) : (
                  <a
                    href="/admin/laporan-keuangan"
                    data-origin-static="true"
                    className="inline-flex items-center gap-1.5 font-semibold hover:text-primary transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Laporan Keuangan
                  </a>
                )}
                <span className="text-slate-300">/</span>
                <span data-origin-static="true" className="font-semibold">
                  Diagnostik Pra-RAT
                </span>
              </div>

              <h1
                data-origin-static="true"
                className="text-2xl font-bold tracking-tight flex items-center gap-2.5"
                style={{ fontFamily: "'IBM Plex Serif', serif" }}
              >
                <ShieldCheck className="w-6 h-6 text-emerald-700 shrink-0" />
                <span>Cek Konsistensi 3 Mesin (Pra-RAT)</span>
              </h1>
              <p data-origin-static="true" className="text-sm">
                Pemeriksaan konsistensi on-demand lintas Mesin 1 (Pinjaman), Mesin 2 (Simpanan), Mesin 3 (Piutang Bergulir &amp; Kliring), dan Buku Kas per tahun fiskal.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 bg-white border border-slate-300 rounded-xl px-3 py-2 shadow-xs">
                <label
                  htmlFor="consistency-year-select"
                  data-origin-static="true"
                  className="text-xs font-semibold whitespace-nowrap"
                >
                  Tahun Fiskal:
                </label>
                <select
                  id="consistency-year-select"
                  data-testid="consistency-year-select"
                  data-origin-static="true"
                  value={selectedYear}
                  disabled={loading || isRepairing}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="text-sm font-bold bg-transparent focus:outline-none cursor-pointer"
                >
                  {availableYears.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                data-testid="run-consistency-check-btn"
                onClick={() => void handleRunScan(selectedYear)}
                disabled={loading || isRepairing}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Play className="w-4 h-4" />
                )}
                <span>{loading ? 'Memeriksa...' : 'Jalankan Pemeriksaan'}</span>
              </button>

              {selectedRepairableIssues.length > 0 && (
                <button
                  type="button"
                  data-testid="repair-selected-btn"
                  onClick={() => setPendingRepairIssues(selectedRepairableIssues)}
                  disabled={loading || isRepairing}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Wrench className="w-4 h-4" />
                  <span>Perbaiki Ringkasan Terpilih ({selectedRepairableIssues.length})</span>
                </button>
              )}

              {result && allRepairableIssues.length > 0 && selectedRepairableIssues.length === 0 && (
                <button
                  type="button"
                  data-testid="repair-all-repairable-btn"
                  onClick={() => setPendingRepairIssues(allRepairableIssues)}
                  disabled={loading || isRepairing}
                  className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-900 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>Perbaiki Semua Ringkasan ({allRepairableIssues.length})</span>
                </button>
              )}

              {result && (
                <span
                  data-testid="consistency-scanned-at"
                  data-origin-static="true"
                  className="text-xs bg-slate-100 px-3 py-2 rounded-xl border border-slate-200"
                >
                  Tahun {result.year} • Diperiksa:{' '}
                  <DataOriginValue origin="D1_LIVE" className="font-semibold">
                    {formatAuditTimestamp(result.scannedAt)}
                  </DataOriginValue>
                </span>
              )}
            </div>
          </div>

          {/* 4 Category Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {CONSISTENCY_CATEGORY_ORDER.map((category) => {
              const Icon = CATEGORY_ICONS[category];
              const label = CONSISTENCY_CATEGORY_LABELS[category];
              const count = result ? result.summaryByCategory[category] ?? 0 : null;
              const isActiveFilter = categoryFilter === category;

              return (
                <button
                  key={category}
                  type="button"
                  data-testid={`summary-card-${category}`}
                  onClick={() => {
                    if (!result) return;
                    setCategoryFilter((prev) => (prev === category ? 'ALL' : category));
                  }}
                  className={`text-left bg-white rounded-2xl border p-5 shadow-xs flex flex-col justify-between gap-3 transition-all ${
                    result ? 'cursor-pointer hover:border-slate-300' : 'cursor-default'
                  } ${
                    isActiveFilter
                      ? 'border-purple-400 ring-2 ring-purple-200'
                      : count === null
                        ? 'border-slate-200'
                        : count === 0
                          ? 'border-emerald-200'
                          : 'border-amber-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span
                      data-origin-static="true"
                      className="text-xs font-bold uppercase tracking-wider"
                    >
                      {label}
                    </span>
                    <span className="p-2 rounded-xl bg-slate-100 text-slate-700 shrink-0">
                      <Icon className="w-4 h-4" />
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 w-full">
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      data-testid={`summary-count-${category}`}
                      className="text-3xl font-extrabold tabular-nums"
                    >
                      {count === null ? '—' : count}
                    </DataOriginValue>
                    <span data-origin-static="true" className="text-xs">
                      {count === null
                        ? 'Siap diperiksa'
                        : count === 0
                          ? 'Konsisten'
                          : 'anomali terdeteksi'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {result && (result.excludedHistoricalImportedSalesCount ?? 0) > 0 && (
            <div
              data-testid="excluded-historical-sales-info"
              data-origin-static="true"
              className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs"
            >
              Info:{' '}
              <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold tabular-nums">
                {(result.excludedHistoricalImportedSalesCount ?? 0).toLocaleString('id-ID')}
              </DataOriginValue>{' '}
              nota impor riwayat penjualan historis dikecualikan dari pemeriksaan kas masuk POS.
            </div>
          )}

          {/* Main Diagnostic Workspace */}
          {loading ? (
            <div
              data-testid="consistency-loading-state"
              className="bg-white rounded-2xl border border-slate-200 py-16 px-6 flex flex-col items-center justify-center gap-3"
            >
              <Loader2 className="w-8 h-8 animate-spin text-emerald-600" />
              <p data-origin-static="true" className="text-sm font-semibold">
                Memeriksa konsistensi 3 Mesin &amp; Buku Kas Tahun Fiskal {selectedYear}...
              </p>
              <p data-origin-static="true" className="text-xs">
                Menggunakan kueri terindeks SARGable tanpa menyentuh tabel arsip legacy.
              </p>
            </div>
          ) : !result ? (
            <div
              data-testid="consistency-ready-state"
              className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-3 shadow-xs"
            >
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <h2 data-origin-static="true" className="text-base font-bold">
                Pemeriksaan Siap Dijalankan (Mode Hemat Kuota D1)
              </h2>
              <p data-origin-static="true" className="text-xs max-w-xl mx-auto leading-relaxed">
                Halaman ini tidak menjalankan pemindaian otomatis saat dibuka. Pilih{' '}
                <strong>Tahun Fiskal</strong> di atas lalu klik tombol{' '}
                <strong>&ldquo;Jalankan Pemeriksaan&rdquo;</strong> untuk mengaudit konsistensi
                Pinjaman, Simpanan, Piutang Bergulir &amp; Kliring, serta Buku Kas.
              </p>
            </div>
          ) : totalCount === 0 ? (
            <div
              data-testid="consistency-clean-banner"
              className="bg-emerald-50/80 rounded-2xl border border-emerald-300 p-8 text-center space-y-3 shadow-xs"
            >
              <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center mx-auto shadow-xs">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h2 data-origin-static="true" className="text-lg font-bold">
                Seluruh 3 Mesin &amp; Buku Kas Konsisten (0 Anomali)
              </h2>
              <p data-origin-static="true" className="text-xs max-w-xl mx-auto leading-relaxed">
                Tidak ditemukan selisih ringkasan Mesin 1, Mesin 2, Mesin 3, maupun integritas arus kas &amp; POS untuk Tahun Fiskal{' '}
                <DataOriginValue origin="D1_LIVE" className="font-bold">
                  {result.year}
                </DataOriginValue>
                . Data siap untuk proses Tutup Buku &amp; SHU RAT.
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              {/* Filter Pills & Search Toolbar */}
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-origin-static="true"
                    onClick={() => setCategoryFilter('ALL')}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                      categoryFilter === 'ALL'
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Semua ({issues.length})
                  </button>
                  {CONSISTENCY_CATEGORY_ORDER.map((cat) => {
                    const catCount = result.summaryByCategory[cat] ?? 0;
                    const active = categoryFilter === cat;
                    return (
                      <button
                        key={cat}
                        type="button"
                        data-origin-static="true"
                        onClick={() => setCategoryFilter(cat)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                          active
                            ? 'bg-purple-700 text-white border-purple-700'
                            : 'bg-white border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {CONSISTENCY_CATEGORY_LABELS[cat]} ({catCount})
                      </button>
                    );
                  })}
                </div>

                <div className="relative w-full lg:w-80">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari kode referensi, NRP, nama, atau deskripsi..."
                    aria-label="Cari anomali konsistensi"
                    className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Hapus pencarian"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {filteredIssues.length === 0 ? (
                <div className="py-12 px-6 text-center space-y-2">
                  <p data-origin-static="true" className="text-sm font-semibold">
                    Tidak ada anomali yang cocok dengan filter atau kata kunci pencarian.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter('ALL');
                      setSearchQuery('');
                    }}
                    className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
                  >
                    Reset Filter
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider">
                        <th data-origin-static="true" className="py-3 px-4 w-10">
                          {repairableFilteredIssues.length > 0 && (
                            <input
                              type="checkbox"
                              checked={allRepairableFilteredSelected}
                              onChange={toggleSelectAllRepairable}
                              aria-label="Pilih semua anomali yang dapat diperbaiki"
                              className="rounded border-slate-300 text-purple-700 focus:ring-purple-500"
                            />
                          )}
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 whitespace-nowrap">
                          Tanggal
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 whitespace-nowrap">
                          Kategori &amp; Kode
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 whitespace-nowrap">
                          Referensi &amp; Anggota
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 text-right whitespace-nowrap">
                          Nilai Seharusnya
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 text-right whitespace-nowrap">
                          Nilai Tercatat (D1)
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 text-right whitespace-nowrap">
                          Selisih
                        </th>
                        <th data-origin-static="true" className="py-3 px-3 min-w-[230px]">
                          Diagnosis
                        </th>
                        <th data-origin-static="true" className="py-3 px-4 text-right whitespace-nowrap">
                          Aksi
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {filteredIssues.map((issue) => {
                        const checked = selectedIds.has(issue.id);
                        return (
                          <tr
                            key={issue.id}
                            data-testid={`consistency-issue-row-${issue.id}`}
                            className={`transition-colors ${
                              checked ? 'bg-purple-50/50 hover:bg-purple-50/70' : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <td data-origin-static="true" className="py-3 px-4 align-top">
                              {issue.repairable ? (
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSelectIssue(issue)}
                                  aria-label={`Pilih ${issue.referenceCode}`}
                                  className="rounded border-slate-300 mt-0.5 text-purple-700 focus:ring-purple-500"
                                />
                              ) : (
                                <span
                                  data-origin-static="true"
                                  title="Anomali ini memerlukan audit manual"
                                  className="inline-block text-[10px] font-semibold"
                                >
                                  —
                                </span>
                              )}
                            </td>

                            <td className="py-3 px-3 align-top whitespace-nowrap">
                              <DataOriginValue origin="D1_LIVE">
                                {formatIssueDate(issue.transactionDate)}
                              </DataOriginValue>
                            </td>

                            <td data-origin-static="true" className="py-3 px-3 align-top whitespace-nowrap">
                              <div data-origin-static="true" className="font-semibold">
                                {CONSISTENCY_CATEGORY_LABELS[issue.category]}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5">
                                <span
                                  data-origin-ignore="true"
                                  className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                    issue.severity === 'HIGH'
                                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                                      : 'bg-amber-50 text-amber-800 border-amber-200'
                                  }`}
                                >
                                  {issue.severity}
                                </span>
                                <DataOriginValue origin="D1_LIVE" className="font-mono text-[11px]">
                                  {issue.sourceTable}
                                </DataOriginValue>
                              </div>
                              <div data-origin-static="true" className="text-[10px] font-mono mt-0.5">
                                {issue.issueCode}
                              </div>
                            </td>

                            <td className="py-3 px-3 align-top">
                              <DataOriginScope origin="D1_LIVE">
                                <div className="font-mono font-bold">
                                  <DataOriginValue origin="D1_LIVE">
                                    {issue.referenceCode}
                                  </DataOriginValue>
                                </div>
                                {(issue.memberName || issue.memberNrp) && (
                                  <div className="text-[11px] mt-0.5">
                                    <DataOriginValue origin="D1_LIVE">
                                      {[issue.memberNrp, issue.memberName].filter(Boolean).join(' — ')}
                                    </DataOriginValue>
                                  </div>
                                )}
                              </DataOriginScope>
                            </td>

                            <td className="py-3 px-3 align-top text-right whitespace-nowrap tabular-nums">
                              <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold">
                                {formatDiagnosticValue(issue.expectedValue)}
                              </DataOriginValue>
                            </td>

                            <td className="py-3 px-3 align-top text-right whitespace-nowrap tabular-nums">
                              <DataOriginValue origin="D1_LIVE" className="font-bold">
                                {formatDiagnosticValue(issue.actualValue)}
                              </DataOriginValue>
                            </td>

                            <td className="py-3 px-3 align-top text-right whitespace-nowrap tabular-nums">
                              <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold">
                                {formatRupiahDisplay(issue.differenceAmount)}
                              </DataOriginValue>
                            </td>

                            <td data-origin-static="true" className="py-3 px-3 align-top">
                              <p data-origin-static="true" className="font-semibold leading-snug">
                                {issue.description}
                              </p>
                              <p data-origin-static="true" className="text-[11px] mt-0.5 leading-relaxed">
                                {issue.reason}
                              </p>
                            </td>

                            <td data-origin-static="true" className="py-3 px-4 align-top text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setDetailIssue(issue)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Detail</span>
                                </button>
                                {issue.repairable ? (
                                  <button
                                    type="button"
                                    data-testid={`repair-issue-btn-${issue.id}`}
                                    onClick={() => setPendingRepairIssues([issue])}
                                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-purple-200 bg-purple-50 hover:bg-purple-100 text-purple-800 text-[11px] font-semibold cursor-pointer"
                                  >
                                    <Wrench className="w-3.5 h-3.5" />
                                    <span>Perbaiki Ringkasan</span>
                                  </button>
                                ) : (
                                  <span
                                    data-origin-static="true"
                                    className="inline-flex items-center px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 text-[11px] font-semibold"
                                  >
                                    Audit Manual
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </DataOriginScope>

      {/* Detail Modal */}
      {detailIssue && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Detail Anomali Konsistensi 3 Mesin"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
        >
          <DataOriginScope
            origin="D1_LIVE"
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <DataOriginValue
                  origin="D1_LIVE"
                  className="px-2 py-0.5 rounded bg-slate-100 font-mono text-xs font-bold"
                >
                  {detailIssue.referenceCode}
                </DataOriginValue>
                <h2 data-origin-static="true" className="text-sm font-bold">
                  Detail Anomali Konsistensi
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailIssue(null)}
                aria-label="Tutup modal detail"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    Kategori
                  </span>
                  <span data-origin-static="true" className="font-bold">
                    {CONSISTENCY_CATEGORY_LABELS[detailIssue.category]}
                  </span>
                </div>
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    Tabel Sumber
                  </span>
                  <DataOriginValue origin="D1_LIVE" className="font-mono font-semibold">
                    {SOURCE_TABLE_LABELS[detailIssue.sourceTable]}
                  </DataOriginValue>
                </div>
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    ID Record D1
                  </span>
                  <DataOriginValue origin="D1_LIVE" className="font-mono font-semibold break-all">
                    {detailIssue.recordId}
                  </DataOriginValue>
                </div>
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    Kode Diagnosis
                  </span>
                  <span data-origin-static="true" className="font-mono font-semibold">
                    {detailIssue.issueCode} ({detailIssue.severity})
                  </span>
                </div>
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    Nilai Seharusnya (Komputasi)
                  </span>
                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold tabular-nums">
                    {formatDiagnosticValue(detailIssue.expectedValue)}
                  </DataOriginValue>
                </div>
                <div>
                  <span data-origin-static="true" className="block font-semibold">
                    Nilai Tercatat (D1 Live)
                  </span>
                  <DataOriginValue origin="D1_LIVE" className="font-bold tabular-nums">
                    {formatDiagnosticValue(detailIssue.actualValue)}
                  </DataOriginValue>
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                <strong data-origin-static="true" className="block mb-1">
                  Diagnosis Sistem:
                </strong>
                <p data-origin-static="true">{detailIssue.reason}</p>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDetailIssue(null)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Tutup
              </button>
              {detailIssue.repairable && (
                <button
                  type="button"
                  onClick={() => {
                    const target = detailIssue;
                    setDetailIssue(null);
                    setPendingRepairIssues([target]);
                  }}
                  className="px-4 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-semibold cursor-pointer"
                >
                  Perbaiki Ringkasan
                </button>
              )}
            </div>
          </DataOriginScope>
        </div>
      )}

      {/* React Confirmation Modal for Deterministic Engine Summary Repair */}
      {pendingRepairIssues && pendingRepairIssues.length > 0 && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Perbaikan Ringkasan Mesin"
          data-testid="repair-confirmation-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
        >
          <div className="bg-white rounded-2xl border border-purple-200 shadow-2xl max-w-xl w-full overflow-hidden">
            <div className="px-5 py-4 bg-purple-50 border-b border-purple-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-purple-900">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h2 className="text-sm font-bold">
                  Konfirmasi Perbaikan Ringkasan ({pendingRepairIssues.length} Anomali)
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPendingRepairIssues(null)}
                disabled={isRepairing}
                aria-label="Tutup modal konfirmasi perbaikan"
                className="p-1 rounded-lg text-purple-700 hover:bg-purple-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p className="leading-relaxed">
                Sistem akan merekonstruksi ulang kolom ringkasan mesin (seperti{' '}
                <code className="font-mono bg-slate-100 px-1 rounded">paid_principal</code>,{' '}
                <code className="font-mono bg-slate-100 px-1 rounded">remaining_principal</code>,{' '}
                <code className="font-mono bg-slate-100 px-1 rounded">balance</code>, atau{' '}
                <code className="font-mono bg-slate-100 px-1 rounded">remaining_balance</code>) secara deterministik berdasarkan log JSON sumber otoritatif.
              </p>
              <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 divide-y divide-slate-100">
                {pendingRepairIssues.map((item) => (
                  <div key={item.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-slate-900 truncate">
                        {item.referenceCode} ({item.sourceTable})
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {item.description}
                      </div>
                    </div>
                    <span className="font-semibold text-purple-800 whitespace-nowrap tabular-nums">
                      {formatRupiahDisplay(item.differenceAmount)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRepairIssues(null)}
                disabled={isRepairing}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="confirm-repair-btn"
                onClick={() => void handleConfirmRepair()}
                disabled={isRepairing}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {isRepairing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isRepairing ? 'Memperbaiki...' : 'Ya, Perbaiki Ringkasan'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}

function AuditDataOrphanWithRouter(props: AuditDataOrphanProps) {
  const [searchParams] = useSearchParams();
  const urlYear = parseFiscalYearParam(searchParams.get('year'));
  return <AuditDataOrphanContent {...props} urlYear={urlYear} />;
}

export default function AuditDataOrphan(props: AuditDataOrphanProps = {}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <AuditDataOrphanWithRouter {...props} />;
  }
  return <AuditDataOrphanContent {...props} />;
}
