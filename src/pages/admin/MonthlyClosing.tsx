import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Archive,
  CalendarCheck2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Package,
  PiggyBank,
  Printer,
  RefreshCw,
  Save,
  Scale,
  Search,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import type { DataOrigin } from '../../utils/dataOrigin';
import {
  loadMonthlyArchiveWithCache,
  mergeLocalInventoryIntoMonthlySnapshot,
} from '../../utils/closingArchiveCache';
import { loadSyncedProductsCatalog } from '../../services/productService';
import InfoTooltip from '../../components/ui/InfoTooltip';
import { useFeedback } from '../../context/FeedbackContext';
import { getKoperasiProfile } from '../../services/settingsService';
import {
  buildSnapshotFromClosingRecord,
  calculateMonthlySnapshot,
  computeMonthlyBalanceSheet,
  formatMonthlyMemberStatusLabel,
  getMonthNameId,
  getMonthlyClosingsByYear,
  getMonthlyMemberSummaries,
  MONTH_NAMES_ID,
  resolveDisplayLoanTypes,
  resolveEffectiveClosingLoan,
  saveMonthlyClosing,
  toMonthlyMemberSummaryRow,
  type MonthlyClosingRecord,
  type MonthlyClosingSnapshot,
  type MonthlyMemberSummaryRow,
  type MonthlyMemberSummaryStatus,
} from '../../services/monthlyClosingService';
import { exportMonthlyClosingExcel } from '../../utils/monthlyClosingExcelExporter';
import {
  exportMonthlyClosingPdf,
  exportMonthlyMemberAttachmentsLandscapePdf,
  type MonthlyAttachmentPdfMode,
} from '../../utils/monthlyClosingPdfExporter';
import {
  buildSatkerOptions,
  matchesSatkerFilter,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../../utils/satkerHelper';

export type MemberBreakdownStatusFilter = 'ALL' | 'ACTIVE' | 'RESIGNED_DEBT' | 'RESIGNED';

function renderMemberStatusBadge(status: MonthlyMemberSummaryStatus | string) {
  const label = formatMonthlyMemberStatusLabel(status, 'ui');
  if (status === 'RESIGNED_DEBT') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-purple-50 text-purple-700 border border-purple-200">
        {label}
      </span>
    );
  }
  if (status === 'RESIGNED') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
      {label}
    </span>
  );
}

export interface MemberBreakdownTotals {
  count: number;
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
  savingsTotal: number;
  loan: number;
  storeCredit: number;
  failedDebit: number;
  totalReceivables: number;
}

export interface FilteredMemberSummaryResult {
  filteredRows: MonthlyMemberSummaryRow[];
  allTotals: MemberBreakdownTotals;
  filteredTotals: MemberBreakdownTotals;
}

export interface MonthlyClosingProps {
  initialFiscalYear?: number;
  initialPeriodMonth?: number;
  initialSnapshot?: MonthlyClosingSnapshot | null;
  initialClosings?: MonthlyClosingRecord[];
  initialMemberSummaries?: MonthlyMemberSummaryRow[];
}

interface MonthlyClosingInternalProps extends MonthlyClosingProps {
  searchParams?: URLSearchParams;
  setSearchParams?: ReturnType<typeof useSearchParams>[1];
}

function summarizeMemberBreakdown(
  rows: MonthlyMemberSummaryRow[]
): MemberBreakdownTotals {
  return rows.reduce<MemberBreakdownTotals>(
    (acc, row) => {
      const loan = resolveEffectiveClosingLoan(row);
      const storeCredit = Number(row.closingStoreCredit) || 0;
      const failedDebit = Number(row.closingFailedDebit) || 0;
      return {
        count: acc.count + 1,
        pokok: acc.pokok + (Number(row.closingPokok) || 0),
        wajib: acc.wajib + (Number(row.closingWajib) || 0),
        belanja: acc.belanja + (Number(row.closingBelanja) || 0),
        lebaran: acc.lebaran + (Number(row.closingLebaran) || 0),
        savingsTotal: acc.savingsTotal + (Number(row.closingSavingsTotal) || 0),
        loan: acc.loan + loan,
        storeCredit: acc.storeCredit + storeCredit,
        failedDebit: acc.failedDebit + failedDebit,
        totalReceivables: acc.totalReceivables + loan + storeCredit + failedDebit,
      };
    },
    {
      count: 0,
      pokok: 0,
      wajib: 0,
      belanja: 0,
      lebaran: 0,
      savingsTotal: 0,
      loan: 0,
      storeCredit: 0,
      failedDebit: 0,
      totalReceivables: 0,
    }
  );
}

/**
 * Memfilter baris posisi keuangan per anggota berdasarkan No. Ref/NRP/Nama/Satker,
 * filter Satker, dan status keanggotaan, sekaligus menghitung agregat total seluruh
 * anggota maupun total hasil filter.
 */
export function filterAndSummarizeMemberRows(
  rows: MonthlyMemberSummaryRow[],
  searchQuery = '',
  statusFilter: MemberBreakdownStatusFilter = 'ALL',
  satkerFilter: string = SATKER_ALL
): FilteredMemberSummaryResult {
  const safeRows = Array.isArray(rows) ? rows : [];
  const q = searchQuery.trim().toLowerCase();

  const filteredRows = safeRows.filter((row) => {
    if (statusFilter !== 'ALL' && row.memberStatus !== statusFilter) {
      return false;
    }
    if (!matchesSatkerFilter(row.satker, satkerFilter)) {
      return false;
    }
    if (!q) return true;
    const nrp = String(row.memberNrp || '').toLowerCase();
    const name = String(row.memberName || '').toLowerCase();
    const satker = String(row.satker || '').toLowerCase();
    const refNo = String(row.nomorReferensi || '').toLowerCase();
    return nrp.includes(q) || name.includes(q) || satker.includes(q) || refNo.includes(q);
  });

  return {
    filteredRows,
    allTotals: summarizeMemberBreakdown(safeRows),
    filteredTotals: summarizeMemberBreakdown(filteredRows),
  };
}

export interface PrintCurrentMonthlyPdfParams {
  snapshot: MonthlyClosingSnapshot;
  record?: MonthlyClosingRecord | null;
  memberSummaries?: MonthlyMemberSummaryRow[];
  minutesNumber?: string;
  meetingDate?: string;
  attendees?: string;
  evaluationNotes?: string;
}

/**
 * Mengekspor PDF Berita Acara bulan terpilih beserta lampiran posisi per anggota
 * dari snapshot identik agar Halaman 1 dan Halaman 2+ tetap konsisten.
 */
export async function printCurrentMonthlyPdf({
  snapshot,
  record,
  memberSummaries,
  minutesNumber,
  meetingDate,
  attendees,
  evaluationNotes,
}: PrintCurrentMonthlyPdfParams): Promise<void> {
  const profile = await getKoperasiProfile().catch(() => undefined);
  const resolvedSummaries = snapshot.memberSummaries ?? memberSummaries ?? [];
  exportMonthlyClosingPdf({
    snapshot,
    record,
    memberSummaries: resolvedSummaries,
    profile,
    minutesNumber,
    meetingDate,
    attendees,
    evaluationNotes,
    autoSave: true,
  });
}

export interface DownloadMonthlyRowPdfParams {
  rec: MonthlyClosingRecord;
  currentPeriodMonth?: number;
  currentSnapshot?: MonthlyClosingSnapshot | null;
}

/**
 * Memuat arsip member summaries (atau fallback ke snapshot perhitungan ulang) untuk
 * baris arsip bulanan tertentu lalu mengekspor PDF Berita Acara beserta lampiran anggota.
 */
export async function downloadMonthlyRowPdf({
  rec,
  currentPeriodMonth,
  currentSnapshot,
}: DownloadMonthlyRowPdfParams): Promise<void> {
  const useCurrentSnapshot =
    Boolean(currentSnapshot) &&
    currentPeriodMonth === rec.period_month &&
    currentSnapshot?.fiscalYear === rec.fiscal_year;

  const [profile, rowSnapshot, archivedMembers] = await Promise.all([
    getKoperasiProfile().catch(() => undefined),
    useCurrentSnapshot && currentSnapshot
      ? Promise.resolve(currentSnapshot)
      : calculateMonthlySnapshot(rec.fiscal_year, rec.period_month),
    getMonthlyMemberSummaries(rec.fiscal_year, rec.period_month).catch(() => []),
  ]);

  let pdfSnapshot: MonthlyClosingSnapshot;
  let memberSummaries: MonthlyMemberSummaryRow[];

  if (archivedMembers.length > 0 && rec.ytd_revenue !== undefined) {
    memberSummaries = archivedMembers.map(toMonthlyMemberSummaryRow);
    pdfSnapshot = buildSnapshotFromClosingRecord(rec, memberSummaries);
  } else {
    pdfSnapshot = rowSnapshot;
    memberSummaries =
      archivedMembers.length > 0
        ? archivedMembers.map(toMonthlyMemberSummaryRow)
        : rowSnapshot.memberSummaries ?? [];
  }

  exportMonthlyClosingPdf({
    snapshot: pdfSnapshot,
    record: rec,
    memberSummaries,
    profile,
    autoSave: true,
  });
}

const formatRp = (n: number): string =>
  'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

const formatRpSigned = (n: number): string => {
  const rounded = Math.round(Number(n) || 0);
  if (rounded < 0) {
    return `- Rp ${Math.abs(rounded).toLocaleString('id-ID')}`;
  }
  return `Rp ${rounded.toLocaleString('id-ID')}`;
};

const formatDateTimeId = (raw?: string | null): string => {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

function getAvailableYears(selectedYear: number): number[] {
  const nowYear = new Date().getFullYear();
  const years = new Set<number>([nowYear - 1, nowYear, nowYear + 1, selectedYear]);
  return Array.from(years).sort((a, b) => b - a);
}

function getMonthEndIsoDate(year: number, month: number): string {
  const lastDay = new Date(year, month, 0).getDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function parseQueryPeriod(params: URLSearchParams): {
  year: number | null;
  month: number | null;
} {
  const rawYear = Number(params.get('year'));
  const rawMonth = Number(params.get('month'));
  const year =
    Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100 ? rawYear : null;
  const month =
    Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12 ? rawMonth : null;
  return { year, month };
}

function MonthlyClosingContent({
  initialFiscalYear,
  initialPeriodMonth,
  initialSnapshot = null,
  initialClosings = [],
  initialMemberSummaries,
  searchParams,
  setSearchParams,
}: MonthlyClosingInternalProps) {
  const { showToast } = useFeedback();
  const now = new Date();
  const initialQuery = searchParams
    ? parseQueryPeriod(searchParams)
    : { year: null, month: null };
  const defaultYear = initialFiscalYear ?? initialQuery.year ?? now.getFullYear();
  const defaultMonth = initialPeriodMonth ?? initialQuery.month ?? now.getMonth() + 1;

  const initialRecord =
    initialClosings.find((c) => c.period_month === defaultMonth) ?? null;

  const [fiscalYear, setFiscalYear] = useState<number>(defaultYear);
  const [periodMonth, setPeriodMonth] = useState<number>(defaultMonth);
  const [snapshot, setSnapshot] = useState<MonthlyClosingSnapshot | null>(initialSnapshot);
  const [yearlyClosings, setYearlyClosings] = useState<MonthlyClosingRecord[]>(initialClosings);
  const [archivedMemberRows, setArchivedMemberRows] = useState<MonthlyMemberSummaryRow[]>(
    initialMemberSummaries ?? initialSnapshot?.memberSummaries ?? []
  );
  const [hasClientLoaded, setHasClientLoaded] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(!initialSnapshot);
  const [saving, setSaving] = useState<boolean>(false);
  const [exportingExcel, setExportingExcel] = useState<boolean>(false);
  const [printingRowMonth, setPrintingRowMonth] = useState<number | null>(null);

  // State toolbar panel Rincian Posisi Keuangan per Anggota
  const [memberSearch, setMemberSearch] = useState<string>('');
  const [memberStatusFilter, setMemberStatusFilter] =
    useState<MemberBreakdownStatusFilter>('ALL');
  const [memberSatkerFilter, setMemberSatkerFilter] = useState<string>(SATKER_ALL);
  const [savingsPage, setSavingsPage] = useState<number>(1);
  const [savingsPageSize, setSavingsPageSize] = useState<number>(10);
  const [receivablesPage, setReceivablesPage] = useState<number>(1);
  const [receivablesPageSize, setReceivablesPageSize] = useState<number>(10);

  // Form notulensi rapat evaluasi bulanan
  const [minutesNumber, setMinutesNumber] = useState<string>(
    initialRecord?.minutes_number ||
      `BA-EVAL/${defaultYear}/${String(defaultMonth).padStart(2, '0')}`
  );
  const [meetingDate, setMeetingDate] = useState<string>(
    initialRecord?.meeting_date || getMonthEndIsoDate(defaultYear, defaultMonth)
  );
  const [attendees, setAttendees] = useState<string>(initialRecord?.attendees ?? '');
  const [evaluationNotes, setEvaluationNotes] = useState<string>(
    initialRecord?.evaluation_notes ?? ''
  );

  const skipInitialFetchRef = useRef<boolean>(Boolean(initialSnapshot));

  const availableYears = useMemo(() => getAvailableYears(fiscalYear), [fiscalYear]);

  const currentRecord = useMemo(
    () => yearlyClosings.find((c) => c.period_month === periodMonth) ?? null,
    [yearlyClosings, periodMonth]
  );

  const closingByMonthMap = useMemo(() => {
    const map = new Map<number, MonthlyClosingRecord>();
    for (const c of yearlyClosings) {
      map.set(c.period_month, c);
    }
    return map;
  }, [yearlyClosings]);

  const activeMemberSummaries = useMemo<MonthlyMemberSummaryRow[]>(() => {
    if (!hasClientLoaded && initialMemberSummaries !== undefined) {
      return initialMemberSummaries;
    }
    if (snapshot?.memberSummaries && snapshot.memberSummaries.length > 0) {
      return snapshot.memberSummaries;
    }
    return archivedMemberRows;
  }, [hasClientLoaded, initialMemberSummaries, snapshot, archivedMemberRows]);

  const memberSatkerMeta = useMemo(
    () => buildSatkerOptions(activeMemberSummaries),
    [activeMemberSummaries]
  );

  const memberSummaryView = useMemo(
    () =>
      filterAndSummarizeMemberRows(
        activeMemberSummaries,
        memberSearch,
        memberStatusFilter,
        memberSatkerFilter
      ),
    [activeMemberSummaries, memberSearch, memberStatusFilter, memberSatkerFilter]
  );

  // Tabel 3A: Anggota dengan Total Simpanan > 0
  const allSavingsRows = useMemo(
    () => activeMemberSummaries.filter((r) => (Number(r.closingSavingsTotal) || 0) > 0),
    [activeMemberSummaries]
  );
  const filteredSavingsRows = useMemo(
    () => memberSummaryView.filteredRows.filter((r) => (Number(r.closingSavingsTotal) || 0) > 0),
    [memberSummaryView.filteredRows]
  );
  const allSavingsTotals = useMemo(
    () => summarizeMemberBreakdown(allSavingsRows),
    [allSavingsRows]
  );
  const filteredSavingsTotals = useMemo(
    () => summarizeMemberBreakdown(filteredSavingsRows),
    [filteredSavingsRows]
  );
  const savingsTotalPages = useMemo(
    () => Math.max(1, Math.ceil(filteredSavingsRows.length / savingsPageSize)),
    [filteredSavingsRows.length, savingsPageSize]
  );
  const safeSavingsPage = Math.min(savingsPage, savingsTotalPages);
  const savingsStartIdx = (safeSavingsPage - 1) * savingsPageSize;
  const paginatedSavingsRows = useMemo(
    () =>
      filteredSavingsRows.slice(
        savingsStartIdx,
        savingsStartIdx + savingsPageSize
      ),
    [filteredSavingsRows, savingsStartIdx, savingsPageSize]
  );

  // Tabel 3B: Anggota dengan Kewajiban Pinjaman / Sisa Kliring / Bon Toko / Talangan Gagal Debet > 0
  const allReceivablesRows = useMemo(
    () =>
      activeMemberSummaries.filter((r) => {
        const total =
          resolveEffectiveClosingLoan(r) +
          (Number(r.closingStoreCredit) || 0) +
          (Number(r.closingFailedDebit) || 0);
        return total > 0;
      }),
    [activeMemberSummaries]
  );
  const filteredReceivablesRows = useMemo(
    () =>
      memberSummaryView.filteredRows.filter((r) => {
        const total =
          resolveEffectiveClosingLoan(r) +
          (Number(r.closingStoreCredit) || 0) +
          (Number(r.closingFailedDebit) || 0);
        return total > 0;
      }),
    [memberSummaryView.filteredRows]
  );
  const allReceivablesTotals = useMemo(
    () => summarizeMemberBreakdown(allReceivablesRows),
    [allReceivablesRows]
  );
  const filteredReceivablesTotals = useMemo(
    () => summarizeMemberBreakdown(filteredReceivablesRows),
    [filteredReceivablesRows]
  );
  const receivablesTotalPages = useMemo(
    () => Math.max(1, Math.ceil(filteredReceivablesRows.length / receivablesPageSize)),
    [filteredReceivablesRows.length, receivablesPageSize]
  );
  const safeReceivablesPage = Math.min(receivablesPage, receivablesTotalPages);
  const receivablesStartIdx = (safeReceivablesPage - 1) * receivablesPageSize;
  const paginatedReceivablesRows = useMemo(
    () =>
      filteredReceivablesRows.slice(
        receivablesStartIdx,
        receivablesStartIdx + receivablesPageSize
      ),
    [filteredReceivablesRows, receivablesStartIdx, receivablesPageSize]
  );

  const syncFormFromRecord = useCallback(
    (rec: MonthlyClosingRecord | null, targetYear: number, targetMonth: number) => {
      const mm = String(targetMonth).padStart(2, '0');
      const defaultMinutesNumber = `BA-EVAL/${targetYear}/${mm}`;
      const defaultMeetingDate = getMonthEndIsoDate(targetYear, targetMonth);
      if (rec) {
        setMinutesNumber(rec.minutes_number || defaultMinutesNumber);
        setMeetingDate(rec.meeting_date || defaultMeetingDate);
        setAttendees(rec.attendees ?? '');
        setEvaluationNotes(rec.evaluation_notes ?? '');
      } else {
        setMinutesNumber(defaultMinutesNumber);
        setMeetingDate(defaultMeetingDate);
        setAttendees('');
        setEvaluationNotes('');
      }
    },
    []
  );

  const [pageDataOrigin, setPageDataOrigin] = useState<DataOrigin>('D1_LIVE');
  const [inventoryFromLocalCache, setInventoryFromLocalCache] = useState<boolean>(false);

  const loadMonthData = useCallback(
    async (targetYear: number, targetMonth: number, forceRefresh = false) => {
      setLoading(true);
      try {
        const closings = await getMonthlyClosingsByYear(targetYear);
        const rec = closings.find((c) => c.period_month === targetMonth) ?? null;

        if (rec && !forceRefresh) {
          // TB-2: Bulan sudah disahkan -> gunakan stamp-validated IndexedDB archive cache (0 preview scan!)
          const archiveRes = await loadMonthlyArchiveWithCache({
            fiscalYear: targetYear,
            periodMonth: targetMonth,
            closingId: rec.id ?? null,
            expectedUpdatedAt: rec.updated_at ?? null,
            forceRefresh: false,
            fetcher: () => getMonthlyMemberSummaries(targetYear, targetMonth).catch(() => []),
          });

          const mappedArchived = archiveRes.memberSummaries.map(toMonthlyMemberSummaryRow);
          const totalAssets = Math.round(
            Number(rec.closing_cash_balance || 0) +
              Number(rec.total_loan_receivable || 0) +
              Number(rec.total_store_credit_receivable || 0) +
              Number(rec.total_failed_debit_receivable || 0) +
              Number(rec.inventory_valuation || 0)
          );
          const totalLiabilities = Math.round(
            Number(rec.total_savings_balance || 0) +
              Number(rec.unpaid_supplier_debt || 0) +
              Number(rec.shu_accrued_payable || 0)
          );
          const ytdNetShu = Math.round(Number(rec.ytd_net_shu || 0));
          const initialCapitalAndReserves = totalAssets - totalLiabilities - ytdNetShu;
          const totalEquity = initialCapitalAndReserves + ytdNetShu;

          const monthlyRevenue = Math.round(Number(rec.monthly_revenue || 0));
          const monthlyCogs = Math.round(Number(rec.monthly_cogs || 0));
          const ytdRevenue = Math.round(Number(rec.ytd_revenue || 0));
          const ytdCogs = Math.round(Number(rec.ytd_cogs || 0));
          const savingsPokok = mappedArchived.reduce(
            (sum, m) => sum + Math.round(Number(m.closingPokok || 0)),
            0
          );
          const savingsWajib = mappedArchived.reduce(
            (sum, m) => sum + Math.round(Number(m.closingWajib || 0)),
            0
          );
          const savingsBelanja = mappedArchived.reduce(
            (sum, m) => sum + Math.round(Number(m.closingBelanja || 0)),
            0
          );
          const savingsLebaran = mappedArchived.reduce(
            (sum, m) => sum + Math.round(Number(m.closingLebaran || 0)),
            0
          );
          const activeLoanCount = mappedArchived.filter(
            (m) => Math.round(Number(m.closingLoan || 0)) > 0
          ).length;

          const archivedSnapshot: MonthlyClosingSnapshot = {
            fiscalYear: targetYear,
            periodMonth: targetMonth,
            cutoffDate: rec.cutoff_date,
            openingCashBalance: Math.round(Number(rec.opening_cash_balance || 0)),
            monthlyCashIn: Math.round(Number(rec.monthly_cash_in || 0)),
            monthlyCashOut: Math.round(Number(rec.monthly_cash_out || 0)),
            closingCashBalance: Math.round(Number(rec.closing_cash_balance || 0)),
            totalSavingsBalance: Math.round(Number(rec.total_savings_balance || 0)),
            savingsPokok,
            savingsWajib,
            savingsBelanja,
            savingsLebaran,
            totalLoanReceivable: Math.round(Number(rec.total_loan_receivable || 0)),
            activeLoanCount,
            totalStoreCreditReceivable: Math.round(Number(rec.total_store_credit_receivable || 0)),
            totalFailedDebitReceivable: Math.round(Number(rec.total_failed_debit_receivable || 0)),
            inventoryValuation: Math.round(Number(rec.inventory_valuation || 0)),
            unpaidSupplierDebt: Math.round(Number(rec.unpaid_supplier_debt || 0)),
            shuAccruedPayable: Math.round(Number(rec.shu_accrued_payable || 0)),
            totalAssets,
            totalLiabilities,
            initialCapitalAndReserves,
            totalEquity,
            totalPassiva: totalLiabilities + totalEquity,
            monthlyRevenue,
            monthlyCogs,
            monthlyGrossProfit: monthlyRevenue - monthlyCogs,
            monthlyFinancingMargin: Math.round(Number(rec.monthly_financing_margin || 0)),
            monthlyOpnameImpact: Math.round(Number(rec.monthly_opname_impact || 0)),
            monthlyOpex: Math.round(Number(rec.monthly_opex || 0)),
            monthlyNetShu: Math.round(Number(rec.monthly_net_shu || 0)),
            ytdRevenue,
            ytdCogs,
            ytdGrossProfit: ytdRevenue - ytdCogs,
            ytdFinancingMargin: Math.round(Number(rec.ytd_financing_margin || 0)),
            ytdOpnameImpact: Math.round(Number(rec.ytd_opname_impact || 0)),
            ytdOpex: Math.round(Number(rec.ytd_opex || 0)),
            ytdNetShu,
            memberSummaries: mappedArchived,
          };

          setSnapshot(archivedSnapshot);
          setYearlyClosings(closings);
          setArchivedMemberRows(mappedArchived);
          setPageDataOrigin(archiveRes.origin);
          setInventoryFromLocalCache(false);
          setHasClientLoaded(true);
          setSavingsPage(1);
          setReceivablesPage(1);
          syncFormFromRecord(rec, targetYear, targetMonth);
          return;
        }

        // TB-3: Pratinjau bulan belum disahkan (atau Sinkronkan Ulang) -> ?skip_inventory=1 + shared products cache
        const productsResult = await loadSyncedProductsCatalog({
          forceDeltaCheck: forceRefresh,
        }).catch(() => null);
        const localProducts = Array.isArray(productsResult?.data) ? productsResult.data : null;
        const skipInventory = Boolean(localProducts);

        const rawSnapshot = await calculateMonthlySnapshot(targetYear, targetMonth, {
          skipInventory,
        });
        const finalSnapshot = localProducts
          ? mergeLocalInventoryIntoMonthlySnapshot(rawSnapshot, localProducts)
          : rawSnapshot;

        setSnapshot(finalSnapshot);
        setYearlyClosings(closings);
        setArchivedMemberRows(finalSnapshot.memberSummaries ?? []);
        setPageDataOrigin('D1_LIVE');
        setInventoryFromLocalCache(skipInventory);
        setHasClientLoaded(true);
        setSavingsPage(1);
        setReceivablesPage(1);
        syncFormFromRecord(rec, targetYear, targetMonth);
      } catch (err: any) {
        console.error('Gagal memuat data rekap akhir bulan:', err);
        showToast(err?.message || 'Gagal menghitung snapshot rekap akhir bulan.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [showToast, syncFormFromRecord]
  );

  useEffect(() => {
    if (!searchParams) return;
    const { year, month } = parseQueryPeriod(searchParams);
    if (year !== null && year !== fiscalYear) {
      setFiscalYear(year);
    }
    if (month !== null && month !== periodMonth) {
      setPeriodMonth(month);
    }
  }, [searchParams, fiscalYear, periodMonth]);

  const handleSelectMonth = useCallback(
    (nextMonth: number) => {
      setPeriodMonth(nextMonth);
      setSavingsPage(1);
      setReceivablesPage(1);
      if (searchParams && setSearchParams) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('year', String(fiscalYear));
        nextParams.set('month', String(nextMonth));
        setSearchParams(nextParams, { replace: true });
      }
    },
    [fiscalYear, searchParams, setSearchParams]
  );

  const handleSelectYear = useCallback(
    (nextYear: number) => {
      setFiscalYear(nextYear);
      setSavingsPage(1);
      setReceivablesPage(1);
      if (searchParams && setSearchParams) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('year', String(nextYear));
        nextParams.set('month', String(periodMonth));
        setSearchParams(nextParams, { replace: true });
      }
    },
    [periodMonth, searchParams, setSearchParams]
  );

  useEffect(() => {
    if (skipInitialFetchRef.current) {
      skipInitialFetchRef.current = false;
      return;
    }
    loadMonthData(fiscalYear, periodMonth);
  }, [fiscalYear, periodMonth, loadMonthData]);

  const [showCascadeConfirmModal, setShowCascadeConfirmModal] = useState(false);

  const subsequentClosedMonths = useMemo(
    () =>
      yearlyClosings
        .filter((c) => c.period_month > periodMonth)
        .sort((a, b) => a.period_month - b.period_month),
    [yearlyClosings, periodMonth]
  );

  const executeSaveMonthlyClosing = async () => {
    if (!snapshot) return;

    setSaving(true);
    try {
      await saveMonthlyClosing({
        snapshot,
        minutesNumber,
        meetingDate,
        attendees,
        evaluationNotes,
      });

      const [refreshedClosings, refreshedMemberRecs] = await Promise.all([
        getMonthlyClosingsByYear(fiscalYear),
        getMonthlyMemberSummaries(fiscalYear, periodMonth).catch(() => []),
      ]);
      setYearlyClosings(refreshedClosings);
      if (refreshedMemberRecs.length > 0) {
        setArchivedMemberRows(refreshedMemberRecs.map(toMonthlyMemberSummaryRow));
      } else if (snapshot.memberSummaries) {
        setArchivedMemberRows(snapshot.memberSummaries);
      }

      showToast(
        `Rekap Akhir Bulan ${getMonthNameId(periodMonth)} ${fiscalYear} berhasil ${
          currentRecord ? 'diperbarui' : 'disahkan & diarsipkan'
        }.`,
        'success'
      );
    } catch (err: any) {
      console.error('Gagal menyimpan rekap bulanan:', err);
      showToast(err?.message || 'Gagal menyimpan pengesahan rekap akhir bulan.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMonthlyClosing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot) return;
    if (subsequentClosedMonths.length > 0) {
      setShowCascadeConfirmModal(true);
      return;
    }
    await executeSaveMonthlyClosing();
  };

  const handleExportExcel = async () => {
    if (!snapshot || exportingExcel) return;
    setExportingExcel(true);
    try {
      const profile = await getKoperasiProfile().catch(() => undefined);
      await exportMonthlyClosingExcel({
        snapshot,
        record: currentRecord,
        memberSummaries: activeMemberSummaries,
        profile,
        minutesNumber,
        meetingDate,
        attendees,
        evaluationNotes,
        autoSave: true,
      });
      showToast(
        `Rekap Akhir Bulan ${getMonthNameId(periodMonth)} ${fiscalYear} (.xlsx) berhasil diunduh.`,
        'success'
      );
    } catch (err: any) {
      console.error('Gagal mengekspor Excel rekap bulanan:', err);
      showToast(err?.message || 'Gagal mengekspor Rekap Akhir Bulan ke Excel.', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const handlePrintCurrentPdf = async () => {
    if (!snapshot) return;
    try {
      await printCurrentMonthlyPdf({
        snapshot,
        record: currentRecord,
        memberSummaries: activeMemberSummaries,
        minutesNumber,
        meetingDate,
        attendees,
        evaluationNotes,
      });
      showToast('Berita Acara Rekap Bulanan (PDF) berhasil diunduh.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mencetak PDF Berita Acara.', 'error');
    }
  };

  const handleExportLandscapePdf = async (mode: MonthlyAttachmentPdfMode) => {
    if (!snapshot) return;
    try {
      const profile = await getKoperasiProfile().catch(() => undefined);
      const filterParts: string[] = [];
      if (memberSearch.trim()) {
        filterParts.push(`Pencarian: "${memberSearch.trim()}"`);
      }
      if (memberSatkerFilter !== SATKER_ALL) {
        filterParts.push(
          `Satker: ${
            memberSatkerFilter === SATKER_UNASSIGNED ? 'Belum Diisi' : memberSatkerFilter
          }`
        );
      }
      if (memberStatusFilter !== 'ALL') {
        filterParts.push(
          `Status: ${formatMonthlyMemberStatusLabel(memberStatusFilter, 'ui')}`
        );
      }
      const activeFilterLabel = filterParts.length > 0 ? filterParts.join(' | ') : undefined;

      exportMonthlyMemberAttachmentsLandscapePdf({
        snapshot,
        record: currentRecord,
        memberSummaries: memberSummaryView.filteredRows,
        profile,
        minutesNumber,
        meetingDate,
        mode,
        activeFilterLabel,
        autoSave: true,
      });
      const modeLabel =
        mode === 'SAVINGS_ONLY'
          ? 'Lampiran Simpanan Anggota (PDF Landscape)'
          : mode === 'RECEIVABLES_ONLY'
            ? 'Lampiran Kewajiban Pinjaman/Bon/Gagal Debet (PDF Landscape)'
            : 'Lampiran Posisi Keuangan Anggota (PDF Landscape)';
      showToast(`${modeLabel} berhasil diunduh.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengekspor PDF Landscape lampiran anggota.', 'error');
    }
  };

  const handleDownloadRowPdf = async (rec: MonthlyClosingRecord) => {
    setPrintingRowMonth(rec.period_month);
    try {
      await downloadMonthlyRowPdf({
        rec,
        currentPeriodMonth: periodMonth,
        currentSnapshot: snapshot,
      });
      showToast(
        `Berita Acara ${getMonthNameId(rec.period_month)} ${rec.fiscal_year} berhasil diunduh.`,
        'success'
      );
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengunduh PDF arsip bulan.', 'error');
    } finally {
      setPrintingRowMonth(null);
    }
  };

  const selectedMonthName = getMonthNameId(periodMonth);
  const balanceSheet = useMemo(
    () => (snapshot ? computeMonthlyBalanceSheet(snapshot) : null),
    [snapshot]
  );

  return (
    <AdminLayout>
      <DataOriginScope origin={pageDataOrigin}>
      <div className="space-y-6 pb-12">
        {/* Header & Period Selectors */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold tracking-wide bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <CalendarCheck2 className="w-3.5 h-3.5" />
                  SOFT ARCHIVE • TANPA PEMBAGIAN SHU
                </span>
                {currentRecord ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Sudah Disahkan
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    <Clock className="w-3.5 h-3.5" />
                    Belum Direkap
                  </span>
                )}
                {snapshot?.rollForwardSource?.mode === 'roll_forward' && (
                  <span
                    data-testid="roll-forward-badge"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200"
                  >
                    Estafet dari {getMonthNameId(snapshot.rollForwardSource.periodMonth)}{' '}
                    {snapshot.rollForwardSource.fiscalYear}
                  </span>
                )}
              </div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">
                Rekap Akhir Bulan & Berita Acara Rapat Pengurus
              </h1>
              <p className="text-xs sm:text-sm text-slate-500">
                Potret neraca bulanan, arus kas brankas, kewajiban simpanan, piutang, dan evaluasi SHU
                tanpa membagi SHU dan tanpa menolkan laba tahun berjalan.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label="Pilih Bulan"
                value={periodMonth}
                onChange={(e) => handleSelectMonth(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {MONTH_NAMES_ID.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Pilih Tahun Buku"
                value={fiscalYear}
                onChange={(e) => handleSelectYear(Number(e.target.value))}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => loadMonthData(fiscalYear, periodMonth)}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                Sinkronkan Ulang
              </button>

              <button
                type="button"
                onClick={handleExportExcel}
                disabled={loading || !snapshot || exportingExcel}
                data-testid="export-monthly-excel-btn"
                title="Ekspor Excel 3 sheet: Ringkasan Neraca & SHU, Posisi Simpanan Anggota, dan Pinjaman, Bon & Gagal Debet"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                <FileSpreadsheet className="w-4 h-4" />
                {exportingExcel ? 'Menyiapkan Excel...' : 'Ekspor Excel (.xlsx)'}
              </button>

              <button
                type="button"
                onClick={handlePrintCurrentPdf}
                disabled={loading || !snapshot}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-4 h-4" />
                Cetak Berita Acara (PDF)
              </button>
            </div>
          </div>
        </div>

        {loading || !snapshot ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center">
            <RefreshCw className="w-7 h-7 text-emerald-600 animate-spin mx-auto mb-3" />
            <p className="text-sm font-medium text-slate-600">
              Menghitung posisi neraca dan kinerja {selectedMonthName} {fiscalYear}...
            </p>
          </div>
        ) : (
          <>
            {/* Bagian 1: Ringkasan Kas & Posisi Neraca Akhir Bulan */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600">
                  1. Ringkasan Kas & Posisi Neraca Akhir Bulan ({snapshot.cutoffDate})
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
                {/* Saldo Kas Akhir Brankas */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">
                      Saldo Kas Akhir Brankas
                    </span>
                    <span className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
                      <Wallet className="w-4 h-4" />
                    </span>
                  </div>
                  <p className="text-xl font-bold text-slate-900">
                    {formatRp(snapshot.closingCashBalance)}
                  </p>
                  <div className="pt-2 border-t border-slate-100 space-y-1 text-xs text-slate-600">
                    <div className="flex justify-between">
                      <span>Saldo Awal Bulan</span>
                      <span className="font-medium">{formatRp(snapshot.openingCashBalance)}</span>
                    </div>
                    <div className="flex justify-between text-emerald-700">
                      <span>Kas Masuk Bulan Ini</span>
                      <span className="font-medium">+{formatRp(snapshot.monthlyCashIn)}</span>
                    </div>
                    <div className="flex justify-between text-rose-700">
                      <span>Kas Keluar Bulan Ini</span>
                      <span className="font-medium">-{formatRp(snapshot.monthlyCashOut)}</span>
                    </div>
                  </div>
                </div>

                {/* Kewajiban Simpanan Anggota */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">
                      Kewajiban Simpanan Anggota
                    </span>
                    <span className="p-2 rounded-xl bg-blue-50 text-blue-600">
                      <PiggyBank className="w-4 h-4" />
                    </span>
                  </div>
                  <p className="text-xl font-bold text-slate-900">
                    {formatRp(snapshot.totalSavingsBalance)}
                  </p>
                  <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600">
                    <div className="flex justify-between">
                      <span>Pokok:</span>
                      <span className="font-medium">{formatRp(snapshot.savingsPokok)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Wajib:</span>
                      <span className="font-medium">{formatRp(snapshot.savingsWajib)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Belanja:</span>
                      <span className="font-medium">{formatRp(snapshot.savingsBelanja)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Lebaran:</span>
                      <span className="font-medium">{formatRp(snapshot.savingsLebaran)}</span>
                    </div>
                  </div>
                </div>

                {/* Sisa Piutang Pinjaman & Bon Toko */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">
                      Sisa Piutang Pinjaman & Bon Toko
                    </span>
                    <span className="p-2 rounded-xl bg-amber-50 text-amber-600">
                      <FileText className="w-4 h-4" />
                    </span>
                  </div>
                  <p className="text-xl font-bold text-slate-900">
                    {formatRp(
                      snapshot.totalLoanReceivable +
                        snapshot.totalStoreCreditReceivable +
                        (snapshot.totalFailedDebitReceivable ?? 0)
                    )}
                  </p>
                  <div className="pt-2 border-t border-slate-100 space-y-1 text-xs text-slate-600">
                    <div className="flex justify-between">
                      <span>Pinjaman ({snapshot.activeLoanCount} berkas)</span>
                      <span className="font-medium">{formatRp(snapshot.totalLoanReceivable)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Piutang Bon Toko</span>
                      <span className="font-medium">
                        {formatRp(snapshot.totalStoreCreditReceivable)}
                      </span>
                    </div>
                    {(snapshot.totalFailedDebitReceivable ?? 0) > 0 && (
                      <div className="flex justify-between">
                        <span>Piutang Gagal Debet (Talangan)</span>
                        <span className="font-medium">
                          {formatRp(snapshot.totalFailedDebitReceivable ?? 0)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Valuasi Persediaan Barang Gudang */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-500">
                      Valuasi Persediaan Barang
                    </span>
                    <span className="p-2 rounded-xl bg-purple-50 text-purple-600">
                      <Package className="w-4 h-4" />
                    </span>
                  </div>
                  <p className="text-xl font-bold text-slate-900">
                    <DataOriginValue origin={inventoryFromLocalCache ? 'VIRTUAL_COMPUTED' : pageDataOrigin}>
                      {formatRp(snapshot.inventoryValuation)}
                    </DataOriginValue>
                  </p>
                  <div className="pt-2 border-t border-slate-100 text-xs text-slate-500">
                    Total nilai aset persediaan aktif dihitung dari{' '}
                    <span className="font-semibold text-slate-700">SUM(stok × harga beli)</span>.
                  </div>
                </div>
              </div>

              {/* Keseimbangan Neraca Akhir Bulan (Aktiva = Passiva) */}
              {balanceSheet && (
                <div
                  data-testid="monthly-balance-sheet-panel"
                  className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden"
                >
                  <div className="bg-slate-50/80 border-b border-slate-100 px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Scale className="w-4 h-4 text-emerald-700" />
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Keseimbangan Neraca Akhir Bulan (Aktiva = Passiva)
                      </h3>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-white border border-slate-200 text-slate-600">
                        per {snapshot.cutoffDate}
                      </span>
                    </div>
                    <span
                      data-testid="monthly-balance-status-badge"
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                        balanceSheet.isBalanced
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-rose-50 text-rose-700 border-rose-200'
                      }`}
                    >
                      {balanceSheet.isBalanced ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5" />
                      )}
                      {balanceSheet.isBalanced
                        ? 'BALANCE 100% • Aktiva = Passiva'
                        : 'TIDAK SEIMBANG'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80">
                    {/* Kolom Kiri: SISI AKTIVA (Harta Lancar) */}
                    <div
                      data-testid="monthly-balance-aktiva-column"
                      className="flex flex-col justify-between"
                    >
                      <div className="p-4 sm:p-5 space-y-3">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            SISI AKTIVA (Harta Lancar)
                          </p>
                          <span className="text-[10.5px] font-semibold text-slate-400">
                            Harta &amp; Tagihan
                          </span>
                        </div>

                        <div className="space-y-2.5 text-xs sm:text-[13px] text-slate-700 tabular-nums">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-slate-600">Kas Bersih Brankas</span>
                            <span className="font-semibold text-slate-900">
                              {formatRpSigned(balanceSheet.closingCashBalance)}
                            </span>
                          </div>

                          <div className="flex items-start justify-between gap-3">
                            <div className="flex flex-col">
                              <span className="text-slate-600">
                                Piutang Pinjaman Anggota ({snapshot.activeLoanCount} berkas)
                              </span>
                              {(snapshot.totalSisaKliringReceivable ?? 0) > 0 && (
                                <span className="text-[11px] text-purple-700">
                                  Termasuk Sisa Kliring Eks-Anggota:{' '}
                                  {formatRp(snapshot.totalSisaKliringReceivable ?? 0)}
                                </span>
                              )}
                            </div>
                            <span className="font-semibold text-slate-900 whitespace-nowrap">
                              {formatRp(balanceSheet.totalLoanReceivable)}
                            </span>
                          </div>

                          <div className="flex items-center justify-between gap-3">
                            <span className="text-slate-600">Piutang Bon Toko</span>
                            <span className="font-semibold text-slate-900">
                              {formatRp(balanceSheet.totalStoreCreditReceivable)}
                            </span>
                          </div>

                          {balanceSheet.totalFailedDebitReceivable > 0 && (
                            <div className="flex items-center justify-between gap-3">
                              <span className="text-slate-600">
                                Piutang Gagal Debet (Talangan)
                              </span>
                              <span className="font-semibold text-slate-900">
                                {formatRp(balanceSheet.totalFailedDebitReceivable)}
                              </span>
                            </div>
                          )}

                          <div className="flex items-start justify-between gap-3">
                            <div className="flex flex-col">
                              <span className="text-slate-600">Persediaan Stok Barang</span>
                              <span className="text-[11px] text-slate-400">
                                Stok × Harga Beli
                              </span>
                            </div>
                            <span className="font-semibold text-slate-900 whitespace-nowrap">
                              <DataOriginValue origin={inventoryFromLocalCache ? 'VIRTUAL_COMPUTED' : pageDataOrigin}>
                                {formatRp(balanceSheet.inventoryValuation)}
                              </DataOriginValue>
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="bg-slate-50/90 border-t border-slate-200/80 px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3">
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          TOTAL AKTIVA
                        </span>
                        <span
                          data-testid="monthly-balance-total-assets"
                          className="text-lg sm:text-xl font-extrabold text-slate-900 tabular-nums"
                        >
                          <DataOriginValue origin={inventoryFromLocalCache ? 'VIRTUAL_COMPUTED' : pageDataOrigin}>
                            {formatRpSigned(balanceSheet.totalAssets)}
                          </DataOriginValue>
                        </span>
                      </div>
                    </div>

                    {/* Kolom Kanan: SISI PASSIVA (Kewajiban & Ekuitas Modal) */}
                    <div
                      data-testid="monthly-balance-passiva-column"
                      className="flex flex-col justify-between"
                    >
                      <div className="p-4 sm:p-5 space-y-3.5">
                        <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            SISI PASSIVA (Kewajiban &amp; Ekuitas Modal)
                          </p>
                          <InfoTooltip
                            title="Keseimbangan Neraca (Aktiva = Passiva)"
                            content="Sisi Passiva menguraikan sumber pendanaan harta koperasi: Kewajiban Simpanan Anggota, Hutang Supplier, & Titipan SHU Belum Diambil (hutang), ditambah Modal Awal/Cadangan Koperasi (saldo cut-off kas & stok awal) serta SHU Tahun Berjalan (YTD) yang terakumulasi hingga bulan terpilih."
                            align="right"
                            iconClassName="text-emerald-600/80 hover:text-emerald-800"
                            testId="info-tooltip-monthly-neraca"
                          />
                        </div>

                        {/* A. Kewajiban / Hutang */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[11.5px] font-bold text-indigo-800 bg-indigo-50/60 px-2.5 py-1 rounded-md">
                            <span>A. Kewajiban / Hutang</span>
                            <span className="tabular-nums">
                              {formatRp(balanceSheet.totalLiabilities)}
                            </span>
                          </div>
                          <div className="space-y-2 pl-2 text-xs sm:text-[13px] tabular-nums">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-slate-700 font-medium">
                                  Kewajiban Simpanan Anggota
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  Pokok, Wajib, Belanja &amp; Lebaran
                                </p>
                              </div>
                              <span
                                data-testid="monthly-balance-total-savings"
                                className="font-semibold text-indigo-800 whitespace-nowrap"
                              >
                                {formatRp(balanceSheet.totalSavingsBalance)}
                              </span>
                            </div>

                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-slate-700 font-medium">
                                  Hutang Dagang Supplier
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  Pembelian stok tempo / belum lunas
                                </p>
                              </div>
                              <span
                                data-testid="monthly-balance-unpaid-supplier-debt"
                                className="font-semibold text-slate-800 whitespace-nowrap"
                              >
                                {formatRp(balanceSheet.unpaidSupplierDebt)}
                              </span>
                            </div>

                            {balanceSheet.shuAccruedPayable > 0 && (
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="text-slate-700 font-medium">
                                    Titipan SHU Belum Diambil
                                  </p>
                                  <p className="text-[11px] text-slate-400">
                                    Hak SHU eks-anggota belum dicairkan dari tutup buku RAT
                                  </p>
                                </div>
                                <span
                                  data-testid="monthly-balance-shu-accrued-payable"
                                  className="font-semibold text-purple-800 whitespace-nowrap"
                                >
                                  {formatRp(balanceSheet.shuAccruedPayable)}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* B. Modal & Ekuitas Koperasi */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-[11.5px] font-bold text-emerald-800 bg-emerald-50/70 px-2.5 py-1 rounded-md">
                            <span>B. Modal &amp; Ekuitas Koperasi</span>
                            <span className="tabular-nums">
                              {formatRpSigned(balanceSheet.totalEquity)}
                            </span>
                          </div>
                          <div className="space-y-2 pl-2 text-xs sm:text-[13px] tabular-nums">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-slate-700 font-medium">
                                  Modal Awal &amp; Cadangan Koperasi
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  Cut-off kas &amp; stok awal + cadangan
                                </p>
                              </div>
                              <span
                                data-testid="monthly-balance-initial-capital-reserves"
                                className={`font-semibold whitespace-nowrap ${
                                  balanceSheet.initialCapitalAndReserves < 0
                                    ? 'text-rose-700'
                                    : 'text-slate-800'
                                }`}
                              >
                                {formatRpSigned(balanceSheet.initialCapitalAndReserves)}
                              </span>
                            </div>

                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-slate-700 font-medium">
                                  SHU Tahun Berjalan (YTD)
                                </p>
                                <p className="text-[11px] text-slate-400">
                                  Akumulasi Jan s/d {selectedMonthName} {fiscalYear} • belum dibagi
                                </p>
                              </div>
                              <span
                                data-testid="monthly-balance-ytd-shu"
                                className={`font-semibold whitespace-nowrap ${
                                  balanceSheet.ytdNetShu > 0
                                    ? 'text-emerald-700'
                                    : balanceSheet.ytdNetShu < 0
                                      ? 'text-rose-700'
                                      : 'text-slate-700'
                                }`}
                              >
                                {formatRpSigned(balanceSheet.ytdNetShu)}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="bg-emerald-50/70 border-t border-emerald-200/80 px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3">
                        <span className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                          TOTAL PASSIVA
                        </span>
                        <span
                          data-testid="monthly-balance-total-passiva"
                          className="text-lg sm:text-xl font-extrabold text-emerald-800 tabular-nums"
                        >
                          <DataOriginValue origin={inventoryFromLocalCache ? 'VIRTUAL_COMPUTED' : pageDataOrigin}>
                            {formatRpSigned(balanceSheet.totalPassiva)}
                          </DataOriginValue>
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Bagian 2: Kinerja Usaha & Akumulasi SHU Sementara */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600">
                  2. Kinerja Usaha & Akumulasi SHU Sementara
                </h2>
                <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-full">
                  <Info className="w-3.5 h-3.5" />
                  SHU tetap terakumulasi & tidak dinolkan hingga disahkan di RAT akhir tahun
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Bulan Terpilih */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <p className="text-xs font-semibold text-slate-500 uppercase">
                        Kinerja Bulan Terpilih
                      </p>
                      <h3 className="text-base font-bold text-slate-900">
                        {selectedMonthName} {fiscalYear}
                      </h3>
                    </div>
                    <span className="p-2 rounded-xl bg-emerald-50 text-emerald-600">
                      <TrendingUp className="w-5 h-5" />
                    </span>
                  </div>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between text-slate-600">
                      <span>Omzet Penjualan POS</span>
                      <span className="font-medium text-slate-900">
                        {formatRp(snapshot.monthlyRevenue)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>HPP / Harga Modal Barang</span>
                      <span className="font-medium text-rose-700">
                        -{formatRp(snapshot.monthlyCogs)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-700 font-medium pt-1 border-t border-slate-100">
                      <span>Laba Kotor Toko Retail</span>
                      <span>{formatRp(snapshot.monthlyGrossProfit)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Realisasi Margin Pembiayaan</span>
                      <span className="font-medium text-emerald-700">
                        +{formatRp(snapshot.monthlyFinancingMargin)}
                      </span>
                    </div>
                    {snapshot.monthlyOpnameImpact !== 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Koreksi Stock Opname</span>
                        <span className="font-medium">
                          {formatRp(snapshot.monthlyOpnameImpact)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-600">
                      <span>Beban Operasional</span>
                      <span className="font-medium text-rose-700">
                        -{formatRp(snapshot.monthlyOpex)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-3 border-t border-slate-200">
                      <span className="font-bold text-slate-900">
                        SHU / Laba Bulan {selectedMonthName}
                      </span>
                      <span
                        className={`text-lg font-bold ${
                          snapshot.monthlyNetShu >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatRp(snapshot.monthlyNetShu)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Year-to-Date */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <p className="text-xs font-semibold text-slate-500 uppercase">
                        Akumulasi Tahun Berjalan (YTD)
                      </p>
                      <h3 className="text-base font-bold text-slate-900">
                        Januari s/d {selectedMonthName} {fiscalYear}
                      </h3>
                    </div>
                    <span className="p-2 rounded-xl bg-slate-900 text-white">
                      <Archive className="w-5 h-5" />
                    </span>
                  </div>
                  <div className="space-y-2 text-sm">
                    <div className="flex justify-between text-slate-600">
                      <span>Akumulasi Omzet POS (YTD)</span>
                      <span className="font-medium text-slate-900">
                        {formatRp(snapshot.ytdRevenue)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Akumulasi HPP Barang (YTD)</span>
                      <span className="font-medium text-rose-700">
                        -{formatRp(snapshot.ytdCogs)}
                      </span>
                    </div>
                    <div className="flex justify-between text-slate-700 font-medium pt-1 border-t border-slate-100">
                      <span>Akumulasi Laba Kotor (YTD)</span>
                      <span>{formatRp(snapshot.ytdGrossProfit)}</span>
                    </div>
                    <div className="flex justify-between text-slate-600">
                      <span>Akumulasi Margin Pembiayaan (YTD)</span>
                      <span className="font-medium text-emerald-700">
                        +{formatRp(snapshot.ytdFinancingMargin)}
                      </span>
                    </div>
                    {snapshot.ytdOpnameImpact !== 0 && (
                      <div className="flex justify-between text-slate-600">
                        <span>Akumulasi Koreksi Opname (YTD)</span>
                        <span className="font-medium">{formatRp(snapshot.ytdOpnameImpact)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-slate-600">
                      <span>Akumulasi Beban Operasional (YTD)</span>
                      <span className="font-medium text-rose-700">
                        -{formatRp(snapshot.ytdOpex)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center pt-3 border-t border-slate-200">
                      <span className="font-bold text-slate-900">
                        Akumulasi SHU Tahun Berjalan (YTD)
                      </span>
                      <span
                        className={`text-lg font-bold ${
                          snapshot.ytdNetShu >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatRp(snapshot.ytdNetShu)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Bagian 3: Rincian Posisi Keuangan per Anggota Akhir Bulan */}
            <section
              data-testid="member-breakdown-panel"
              className="space-y-4"
            >
              {/* Toolbar Bersama Bagian 3 */}
              <div className="bg-white rounded-2xl border border-slate-200 px-5 py-4 shadow-xs flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <span className="p-2 rounded-xl bg-slate-100 text-slate-700 mt-0.5">
                    <Users className="w-4 h-4" />
                  </span>
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      3. Rincian Posisi Keuangan per Anggota Akhir Bulan ({snapshot.cutoffDate})
                    </h2>
                    <p className="text-xs text-slate-500">
                      Dipisah menjadi Tabel Simpanan (Saldo &gt; 0) dan Tabel Kewajiban Pinjaman,
                      Bon Toko, &amp; Talangan Gagal Debet (Tagihan &gt; 0) agar ringkas dan klop
                      100% dengan Neraca Bagian 1.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      aria-label="Cari No. Ref, NRP, Nama, atau Satker"
                      value={memberSearch}
                      onChange={(e) => {
                        setMemberSearch(e.target.value);
                        setSavingsPage(1);
                        setReceivablesPage(1);
                      }}
                      placeholder="Cari No. Ref, NRP, Nama, atau Satker..."
                      className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs sm:text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500 w-56 sm:w-64"
                    />
                  </div>

                  <select
                    aria-label="Filter Satker"
                    value={memberSatkerFilter}
                    onChange={(e) => {
                      setMemberSatkerFilter(e.target.value);
                      setSavingsPage(1);
                      setReceivablesPage(1);
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs sm:text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 max-w-52"
                  >
                    <option value={SATKER_ALL}>
                      Semua Satker ({memberSatkerMeta.totalCount})
                    </option>
                    {memberSatkerMeta.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                    {memberSatkerMeta.unassignedCount > 0 && (
                      <option value={SATKER_UNASSIGNED}>
                        Belum Diisi ({memberSatkerMeta.unassignedCount})
                      </option>
                    )}
                  </select>

                  <select
                    aria-label="Filter Status Anggota"
                    value={memberStatusFilter}
                    onChange={(e) => {
                      setMemberStatusFilter(e.target.value as MemberBreakdownStatusFilter);
                      setSavingsPage(1);
                      setReceivablesPage(1);
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs sm:text-sm font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    <option value="ALL">Semua</option>
                    <option value="ACTIVE">Aktif</option>
                    <option value="RESIGNED_DEBT">Keluar — Sisa Kliring</option>
                    <option value="RESIGNED">Keluar (Kliring)</option>
                  </select>

                  <button
                    type="button"
                    data-testid="export-landscape-all-pdf-btn"
                    onClick={() => handleExportLandscapePdf('ALL')}
                    disabled={loading || !snapshot}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Unduh PDF Lampiran (Landscape)
                  </button>
                </div>
              </div>

              {/* Kartu 3A: Rincian Posisi Simpanan Anggota (Saldo > 0) */}
              <div
                data-testid="member-savings-table-card"
                className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs"
              >
                <div className="px-5 py-3.5 border-b border-slate-100 bg-emerald-50/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <PiggyBank className="w-4 h-4 text-emerald-700" />
                    <h3 className="text-sm font-bold text-slate-900">
                      3A. Rincian Posisi Simpanan Anggota (Saldo &gt; 0)
                    </h3>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                      {filteredSavingsRows.length} Anggota
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Jumlah Baris Simpanan per Halaman"
                      value={savingsPageSize}
                      onChange={(e) => {
                        setSavingsPageSize(Number(e.target.value));
                        setSavingsPage(1);
                      }}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    >
                      {[10, 25, 50, 100].map((size) => (
                        <option key={size} value={size}>
                          {size} / hal
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      data-testid="export-landscape-savings-pdf-btn"
                      onClick={() => handleExportLandscapePdf('SAVINGS_ONLY')}
                      disabled={loading || !snapshot}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Unduh PDF Simpanan (Landscape)
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm text-left">
                    <thead className="bg-slate-50 text-slate-600 text-[11px] uppercase border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-3 font-semibold text-center w-12">No</th>
                        <th className="px-3 py-3 font-semibold">No. Ref &amp; NRP</th>
                        <th className="px-3 py-3 font-semibold">Nama Anggota &amp; Satker</th>
                        <th className="px-3 py-3 font-semibold text-center">Status</th>
                        <th className="px-3 py-3 font-semibold text-right">Simp. Pokok</th>
                        <th className="px-3 py-3 font-semibold text-right">Simp. Wajib</th>
                        <th className="px-3 py-3 font-semibold text-right">Simp. Belanja</th>
                        <th className="px-3 py-3 font-semibold text-right">Simp. Lebaran</th>
                        <th className="px-3 py-3 font-semibold text-right">Total Simpanan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedSavingsRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={9}
                            className="px-4 py-8 text-center text-xs sm:text-sm text-slate-500 italic"
                          >
                            {allSavingsRows.length === 0
                              ? 'Tidak ada anggota dengan saldo simpanan > 0 pada periode ini.'
                              : 'Tidak ada data simpanan anggota yang cocok dengan filter saat ini.'}
                          </td>
                        </tr>
                      ) : (
                        paginatedSavingsRows.map((row, idx) => {
                          const rowNumber = savingsStartIdx + idx + 1;
                          const satkerLabel = row.satker?.trim();
                          const refLabel = row.nomorReferensi?.trim();
                          return (
                            <tr
                              key={row.memberId || `${row.memberNrp}-${rowNumber}`}
                              className="hover:bg-slate-50/70"
                            >
                              <td className="px-3 py-2.5 text-center text-slate-500">
                                {rowNumber}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-xs font-semibold text-slate-800">
                                    {row.memberNrp || '-'}
                                  </span>
                                  {refLabel && (
                                    <span className="inline-flex w-fit items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-slate-100 text-slate-600 border border-slate-200">
                                      Ref: {refLabel}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 font-medium text-slate-900">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>{row.memberName || '-'}</span>
                                  {satkerLabel && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                      {satkerLabel}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                {renderMemberStatusBadge(row.memberStatus)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(row.closingPokok)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(row.closingWajib)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(row.closingBelanja)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(row.closingLebaran)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold text-emerald-800 whitespace-nowrap">
                                {formatRp(row.closingSavingsTotal)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot>
                      {filteredSavingsRows.length !== allSavingsRows.length && (
                        <tr className="bg-slate-50 text-xs font-semibold text-slate-700 border-t border-slate-200">
                          <td data-origin-static="true" colSpan={3} className="px-3 py-2 text-right text-black">
                            SUBTOTAL HASIL FILTER
                          </td>
                          <td className="px-3 py-2 text-center whitespace-nowrap">
                            {filteredSavingsTotals.count} Angg.
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredSavingsTotals.pokok)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredSavingsTotals.wajib)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredSavingsTotals.belanja)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredSavingsTotals.lebaran)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredSavingsTotals.savingsTotal)}
                          </td>
                        </tr>
                      )}
                      <tr className="bg-emerald-50/70 font-bold text-emerald-950 border-t-2 border-emerald-200">
                        <td colSpan={3} className="px-3 py-3 text-right">
                          TOTAL SIMPANAN
                        </td>
                        <td className="px-3 py-3 text-center whitespace-nowrap">
                          {allSavingsTotals.count} Angg.
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allSavingsTotals.pokok)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allSavingsTotals.wajib)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allSavingsTotals.belanja)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allSavingsTotals.lebaran)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allSavingsTotals.savingsTotal)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600">
                  <span>
                    Menampilkan{' '}
                    {filteredSavingsRows.length === 0 ? 0 : savingsStartIdx + 1}–
                    {Math.min(
                      savingsStartIdx + savingsPageSize,
                      filteredSavingsRows.length
                    )}{' '}
                    dari {filteredSavingsRows.length} anggota
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeSavingsPage <= 1}
                      onClick={() => setSavingsPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Prev
                    </button>
                    <span className="font-semibold text-slate-700">
                      Hal {safeSavingsPage} / {savingsTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeSavingsPage >= savingsTotalPages}
                      onClick={() =>
                        setSavingsPage((p) => Math.min(savingsTotalPages, p + 1))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Kartu 3B: Rincian Kewajiban Pinjaman, Bon Toko, & Talangan Gagal Debet Anggota (Tagihan > 0) */}
              <div
                data-testid="member-receivables-table-card"
                className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs"
              >
                <div className="px-5 py-3.5 border-b border-slate-100 bg-amber-50/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <FileText className="w-4 h-4 text-amber-700" />
                    <h3 className="text-sm font-bold text-slate-900">
                      3B. Rincian Kewajiban Pinjaman, Bon Toko, &amp; Talangan Gagal Debet (Tagihan &gt; 0)
                    </h3>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800">
                      {filteredReceivablesRows.length} Anggota
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Jumlah Baris Kewajiban per Halaman"
                      value={receivablesPageSize}
                      onChange={(e) => {
                        setReceivablesPageSize(Number(e.target.value));
                        setReceivablesPage(1);
                      }}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      {[10, 25, 50, 100].map((size) => (
                        <option key={size} value={size}>
                          {size} / hal
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      data-testid="export-landscape-receivables-pdf-btn"
                      onClick={() => handleExportLandscapePdf('RECEIVABLES_ONLY')}
                      disabled={loading || !snapshot}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Unduh PDF Kewajiban (Landscape)
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm text-left">
                    <thead className="bg-slate-50 text-slate-600 text-[11px] uppercase border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-3 font-semibold text-center w-12">No</th>
                        <th className="px-3 py-3 font-semibold">No. Ref &amp; NRP</th>
                        <th className="px-3 py-3 font-semibold">Nama Anggota &amp; Satker</th>
                        <th className="px-3 py-3 font-semibold text-center">Status</th>
                        <th className="px-3 py-3 font-semibold text-right">Sisa Pinjaman</th>
                        <th className="px-3 py-3 font-semibold text-right">Sisa Bon Toko</th>
                        <th className="px-3 py-3 font-semibold text-right">Talangan Gagal Debet</th>
                        <th className="px-3 py-3 font-semibold text-right">Total Kewajiban</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedReceivablesRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={8}
                            className="px-4 py-8 text-center text-xs sm:text-sm text-slate-500 italic"
                          >
                            {allReceivablesRows.length === 0
                              ? 'Tidak ada anggota dengan tagihan pinjaman, bon toko, atau gagal debet > 0 pada periode ini.'
                              : 'Tidak ada data kewajiban anggota yang cocok dengan filter saat ini.'}
                          </td>
                        </tr>
                      ) : (
                        paginatedReceivablesRows.map((row, idx) => {
                          const rowNumber = receivablesStartIdx + idx + 1;
                          const satkerLabel = row.satker?.trim();
                          const refLabel = row.nomorReferensi?.trim();
                          const loanVal = resolveEffectiveClosingLoan(row);
                          const storeCreditVal = Number(row.closingStoreCredit) || 0;
                          const failedDebitVal = Number(row.closingFailedDebit) || 0;
                          const totalObligation = loanVal + storeCreditVal + failedDebitVal;
                          const activeTypes = resolveDisplayLoanTypes(row);

                          return (
                            <tr
                              key={row.memberId || `${row.memberNrp}-${rowNumber}`}
                              className="hover:bg-slate-50/70"
                            >
                              <td className="px-3 py-2.5 text-center text-slate-500">
                                {rowNumber}
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <div className="flex flex-col gap-0.5">
                                  <span className="font-mono text-xs font-semibold text-slate-800">
                                    {row.memberNrp || '-'}
                                  </span>
                                  {refLabel && (
                                    <span className="inline-flex w-fit items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-slate-100 text-slate-600 border border-slate-200">
                                      Ref: {refLabel}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 font-medium text-slate-900">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span>{row.memberName || '-'}</span>
                                  {satkerLabel && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                      {satkerLabel}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-center whitespace-nowrap">
                                {renderMemberStatusBadge(row.memberStatus)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                <div className="flex flex-col items-end gap-1">
                                  <span className="font-medium text-slate-800">
                                    {formatRp(loanVal)}
                                  </span>
                                  {activeTypes.length > 0 && (
                                    <div className="flex flex-wrap justify-end gap-1">
                                      {activeTypes.map((lt) => {
                                        const isKliring = lt.typeCode === 'SISA_KLIRING';
                                        return (
                                          <span
                                            key={`${lt.typeCode || lt.typeId || lt.typeName}-${lt.remaining}`}
                                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                                              isKliring
                                                ? 'bg-purple-50 text-purple-700 border-purple-200'
                                                : 'bg-blue-50 text-blue-700 border-blue-200'
                                            }`}
                                          >
                                            {lt.typeName}: {formatRp(lt.remaining)}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(storeCreditVal)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                                {formatRp(failedDebitVal)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-semibold text-amber-900 whitespace-nowrap">
                                {formatRp(totalObligation)}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot>
                      {filteredReceivablesRows.length !== allReceivablesRows.length && (
                        <tr className="bg-slate-50 text-xs font-semibold text-slate-700 border-t border-slate-200">
                          <td data-origin-static="true" colSpan={3} className="px-3 py-2 text-right text-black">
                            SUBTOTAL HASIL FILTER
                          </td>
                          <td className="px-3 py-2 text-center whitespace-nowrap">
                            {filteredReceivablesTotals.count} Angg.
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredReceivablesTotals.loan)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredReceivablesTotals.storeCredit)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredReceivablesTotals.failedDebit)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatRp(filteredReceivablesTotals.totalReceivables)}
                          </td>
                        </tr>
                      )}
                      <tr className="bg-amber-50/80 font-bold text-amber-950 border-t-2 border-amber-200">
                        <td colSpan={3} className="px-3 py-3 text-right">
                          TOTAL KEWAJIBAN
                        </td>
                        <td className="px-3 py-3 text-center whitespace-nowrap">
                          {allReceivablesTotals.count} Angg.
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allReceivablesTotals.loan)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allReceivablesTotals.storeCredit)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allReceivablesTotals.failedDebit)}
                        </td>
                        <td className="px-3 py-3 text-right whitespace-nowrap">
                          {formatRp(allReceivablesTotals.totalReceivables)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="px-5 py-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-600">
                  <span>
                    Menampilkan{' '}
                    {filteredReceivablesRows.length === 0 ? 0 : receivablesStartIdx + 1}–
                    {Math.min(
                      receivablesStartIdx + receivablesPageSize,
                      filteredReceivablesRows.length
                    )}{' '}
                    dari {filteredReceivablesRows.length} anggota
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safeReceivablesPage <= 1}
                      onClick={() => setReceivablesPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Prev
                    </button>
                    <span className="font-semibold text-slate-700">
                      Hal {safeReceivablesPage} / {receivablesTotalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safeReceivablesPage >= receivablesTotalPages}
                      onClick={() =>
                        setReceivablesPage((p) =>
                          Math.min(receivablesTotalPages, p + 1)
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            {/* Bagian 4: Form Pengesahan & Notulensi Rapat Evaluasi Bulanan */}
            <section className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    4. Pengesahan & Notulensi Rapat Evaluasi Bulanan
                  </h2>
                  <p className="text-xs text-slate-500">
                    Menyimpan snapshot neraca dan berita acara rapat sebagai Soft Archive (transaksi
                    bulan terpilih tetap dapat dikoreksi bila ada jurnal penyesuaian).
                  </p>
                </div>
                {currentRecord && (
                  <span className="text-xs text-slate-500">
                    Terakhir diperbarui: {formatDateTimeId(currentRecord.updated_at)}
                  </span>
                )}
              </div>

              <form onSubmit={handleSaveMonthlyClosing} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nomor Berita Acara
                    </label>
                    <input
                      type="text"
                      value={minutesNumber}
                      onChange={(e) => setMinutesNumber(e.target.value)}
                      placeholder={`BA-EVAL/${fiscalYear}/${String(periodMonth).padStart(2, '0')}`}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Tanggal Rapat Evaluasi
                    </label>
                    <input
                      type="date"
                      value={meetingDate}
                      onChange={(e) => setMeetingDate(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Pengurus & Pengawas yang Hadir
                    </label>
                    <input
                      type="text"
                      value={attendees}
                      onChange={(e) => setAttendees(e.target.value)}
                      placeholder="Ketua, Bendahara, Sekretaris, Pengawas..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Catatan Evaluasi / Keputusan Rapat
                  </label>
                  <textarea
                    rows={3}
                    value={evaluationNotes}
                    onChange={(e) => setEvaluationNotes(e.target.value)}
                    placeholder="Catat hasil evaluasi kas, stok opname, penagihan piutang, atau tindak lanjut pengurus bulan ini..."
                    className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handlePrintCurrentPdf}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-700 transition-colors cursor-pointer"
                  >
                    <Printer className="w-4 h-4" />
                    Cetak Berita Acara (PDF)
                  </button>

                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-4 h-4" />
                    {saving
                      ? 'Menyimpan...'
                      : currentRecord
                        ? 'Perbarui Snapshot & Berita Acara'
                        : 'Sahkan & Simpan Rekap Bulan Ini'}
                  </button>
                </div>
              </form>
            </section>

            {/* Modal Konfirmasi Soft Archive Cascade Refresh */}
            {showCascadeConfirmModal && (
              <div
                data-testid="cascade-confirm-modal"
                className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
              >
                <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-md w-full p-5 space-y-4">
                  <h3 className="text-base font-bold text-slate-900">
                    Konfirmasi Revisi &amp; Penyegaran Berantai (Cascade Refresh)
                  </h3>
                  <p className="text-sm text-slate-700 leading-relaxed">
                    Menyimpan ulang arsip{' '}
                    <strong>
                      {getMonthNameId(periodMonth)} {fiscalYear}
                    </strong>{' '}
                    akan otomatis menyegarkan{' '}
                    <strong>{subsequentClosedMonths.length} bulan arsip berikutnya</strong> (
                    {subsequentClosedMonths
                      .map((c) => getMonthNameId(c.period_month))
                      .join(', ')}
                    ) agar saldo roll-forward tetap konsisten. Notulensi rapat masing-masing bulan tetap dipertahankan.
                  </p>
                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowCascadeConfirmModal(false)}
                      className="px-4 py-2 rounded-xl border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      data-testid="cascade-confirm-proceed-btn"
                      disabled={saving}
                      onClick={async () => {
                        setShowCascadeConfirmModal(false);
                        await executeSaveMonthlyClosing();
                      }}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold cursor-pointer disabled:opacity-50"
                    >
                      Lanjutkan &amp; Segarkan ({subsequentClosedMonths.length} Bulan)
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Bagian 5: Tabel Arsip 12 Bulan Tahun Buku */}
            <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
              <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    5. Arsip Rekap Bulanan Tahun Buku {fiscalYear}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Status pengesahan evaluasi bulanan Januari – Desember {fiscalYear}
                  </p>
                </div>
                <span className="text-xs font-semibold text-slate-600">
                  {yearlyClosings.length} / 12 Bulan Disahkan
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Bulan</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                      <th className="px-4 py-3 font-semibold">No. Berita Acara</th>
                      <th className="px-4 py-3 font-semibold text-right">Saldo Kas Akhir</th>
                      <th className="px-4 py-3 font-semibold text-right">SHU Bulan Ini</th>
                      <th className="px-4 py-3 font-semibold text-right">SHU Akumulasi (YTD)</th>
                      <th className="px-4 py-3 font-semibold text-center">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {MONTH_NAMES_ID.map((monthName, idx) => {
                      const m = idx + 1;
                      const rec = closingByMonthMap.get(m) ?? null;
                      const isSelected = m === periodMonth;
                      return (
                        <tr
                          key={m}
                          className={
                            isSelected ? 'bg-emerald-50/40' : 'hover:bg-slate-50/70'
                          }
                        >
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {monthName} {fiscalYear}
                          </td>
                          <td className="px-4 py-3">
                            {rec ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Sudah Disahkan
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-600">
                                Belum Direkap
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {rec?.minutes_number || '-'}
                          </td>
                          <td className="px-4 py-3 text-right font-medium text-slate-800">
                            {rec ? formatRp(rec.closing_cash_balance) : '-'}
                          </td>
                          <td className="px-4 py-3 text-right font-medium text-slate-800">
                            {rec ? formatRp(rec.monthly_net_shu) : '-'}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-emerald-700">
                            {rec ? formatRp(rec.ytd_net_shu) : '-'}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={() => handleSelectMonth(m)}
                                className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
                              >
                                Lihat / Edit
                              </button>
                              {rec && (
                                <button
                                  type="button"
                                  disabled={printingRowMonth === m}
                                  onClick={() => handleDownloadRowPdf(rec)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                                >
                                  <Printer className="w-3 h-3" />
                                  {printingRowMonth === m ? 'Menyiapkan...' : 'Unduh PDF'}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
          </DataOriginScope>
    </AdminLayout>
  );
}

function MonthlyClosingWithRouter(props: MonthlyClosingProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  return (
    <MonthlyClosingContent
      {...props}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
    />
  );
}

export default function MonthlyClosing(props: MonthlyClosingProps = {}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <MonthlyClosingWithRouter {...props} />;
  }
  return <MonthlyClosingContent {...props} />;
}
