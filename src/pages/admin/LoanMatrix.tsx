import React, { useState, useEffect, useMemo, useContext } from 'react';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import FeedbackContext from '../../context/FeedbackContext';
import {
  Search,
  Download,
  Filter,
  CheckCircle2,
  XCircle,
  CalendarDays,
  TrendingUp,
  Eye,
  CheckSquare,
  X,
  Loader2,
  AlertTriangle,
  RotateCcw,
  BookOpen,
  Wallet,
  Archive,
} from 'lucide-react';
import { getEffectivePeriodDateIso } from '../../utils/depositCashFlowFormat';
import LoanLedgerModal from '../../components/members/LoanLedgerModal';
import CashFlowReferenceModal, {
  type CashFlowReferenceModalItem,
} from '../../components/finance/CashFlowReferenceModal';
import {
  findAllCashFlowsByLoan,
  findCashFlowByLoanInstallment,
} from '../../services/cashFlowAuditService';
import {
  getLoanMatrix,
  getLoanMatrixAvailableYears,
  getCumulativePaidUpToMonth,
  bulkCheckAllLoansUpToMonth,
  batchCancelLoanPayments,
  GetLoanMatrixOptions,
  LoanMatrixMember,
  LoanMatrixSummary,
  MonthLoanCell,
} from '../../services/loanMatrixService';
import { ApiError } from '../../lib/apiClient';
import { invalidateMasterCache } from '../../utils/masterSyncCache';
import { formatCurrency } from '../../utils/formatCurrency';
import {
  buildSatkerOptions,
  matchesSatkerFilter,
  getSatkerFileSlug,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../../utils/satkerHelper';
import * as ExcelJS from 'exceljs';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'];
const FULL_MONTH_NAMES = [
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
];

const getTodayLocalYmd = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export interface BulkPreviewUnpaidItem {
  loanId?: string;
  memberId: string;
  nrp: string;
  nama: string;
  month: number;
  periodNumber: number;
  remainingAmount: number;
}

export interface BulkPreviewMonthlyBreakdownItem {
  month: number;
  label: string;
  effectiveDate: string;
  count: number;
  amount: number;
}

export interface BulkPreviewSummary {
  unpaidItems: BulkPreviewUnpaidItem[];
  affectedMemberCount: number;
  affectedLoanIds: string[];
  totalCollectibleAmount: number;
  monthlyBreakdown: BulkPreviewMonthlyBreakdownItem[];
}

export interface BulkMonthUnpaidStat {
  month: number;
  unpaidCount: number;
  unpaidAmount: number;
  paidCount: number;
  hasAnyInstallment: boolean;
}

export interface BulkUnpaidStatsByYear {
  byMonth: Record<number, BulkMonthUnpaidStat>;
  firstUnpaidMonth: number | null;
}

const INACTIVE_LOAN_MEMBER_STATUSES = new Set([
  'SUSPENDED',
  'RESIGNED',
  'RESIGNED_DEBT',
  'BLOCKED',
]);

const isEligibleBulkRow = (row: LoanMatrixMember, year: number): boolean => {
  const { isLoanCompleted } = getRowComplianceInfo(row, year);
  const memberStatus = String(
    row.anggota?.membership_status || row.membershipStatus || ''
  )
    .trim()
    .toUpperCase();
  return !isLoanCompleted && !INACTIVE_LOAN_MEMBER_STATUSES.has(memberStatus);
};

const ELIGIBLE_BULK_CELL_STATUSES = new Set(['UNPAID', 'PARTIAL', 'PROJECTED', 'PROJECTION']);

export const computeBulkUnpaidStatsByMonth = (
  rows: LoanMatrixMember[],
  year: number
): BulkUnpaidStatsByYear => {
  const byMonth: Record<number, BulkMonthUnpaidStat> = {};
  for (let m = 1; m <= 12; m++) {
    byMonth[m] = {
      month: m,
      unpaidCount: 0,
      unpaidAmount: 0,
      paidCount: 0,
      hasAnyInstallment: false,
    };
  }

  for (const row of rows) {
    if (!isEligibleBulkRow(row, year)) continue;

    for (let m = 1; m <= 12; m++) {
      const cell = row.months[m];
      if (!cell) continue;
      const st = evaluateInstallmentStatus(cell).effectiveStatus;
      if (ELIGIBLE_BULK_CELL_STATUSES.has(st)) {
        const remaining = Math.max(0, Number(cell.targetAmount || 0) - Number(cell.paidAmount || 0));
        if (remaining > 0) {
          byMonth[m].unpaidCount += 1;
          byMonth[m].unpaidAmount += remaining;
          byMonth[m].hasAnyInstallment = true;
        }
      } else if (st === 'PAID' || st === 'FINISHED') {
        byMonth[m].paidCount += 1;
        byMonth[m].hasAnyInstallment = true;
      }
    }
  }

  let firstUnpaidMonth: number | null = null;
  for (let m = 1; m <= 12; m++) {
    if (byMonth[m].unpaidCount > 0) {
      firstUnpaidMonth = m;
      break;
    }
  }

  return { byMonth, firstUnpaidMonth };
};

export const computeBulkPreviewSummary = (
  rows: LoanMatrixMember[],
  targetEndMonth: number,
  year: number
): BulkPreviewSummary => {
  const unpaidItems: BulkPreviewUnpaidItem[] = [];
  const monthStatsMap = new Map<number, { count: number; amount: number }>();
  const clampedTargetMonth = Math.min(12, Math.max(1, targetEndMonth));

  for (const row of rows) {
    if (!isEligibleBulkRow(row, year)) continue;

    const loanId = row.loanId || row.id || Object.values(row.months).find(c => c?.loanId)?.loanId;
    const memberId = row.memberId || row.nrp;
    const nrp = row.anggota?.nrp || row.nrp || '';
    const nama = row.anggota?.nama || row.nama || '';

    for (let m = 1; m <= clampedTargetMonth; m++) {
      const cell = row.months[m];
      if (!cell) continue;
      const st = evaluateInstallmentStatus(cell).effectiveStatus;
      if (!ELIGIBLE_BULK_CELL_STATUSES.has(st)) continue;

      const remaining = Math.max(0, Number(cell.targetAmount || 0) - Number(cell.paidAmount || 0));
      if (remaining > 0) {
        unpaidItems.push({
          loanId,
          memberId,
          nrp,
          nama,
          month: m,
          periodNumber: cell.periodNumber ?? m,
          remainingAmount: remaining,
        });
        const prevStats = monthStatsMap.get(m) || { count: 0, amount: 0 };
        monthStatsMap.set(m, {
          count: prevStats.count + 1,
          amount: prevStats.amount + remaining,
        });
      }
    }
  }

  unpaidItems.sort(
    (a, b) =>
      a.nrp.localeCompare(b.nrp) ||
      a.month - b.month ||
      a.periodNumber - b.periodNumber
  );

  const affectedMemberCount = new Set(unpaidItems.map(item => item.memberId)).size;
  const affectedLoanIds = Array.from(
    new Set(unpaidItems.map(item => item.loanId).filter((id): id is string => Boolean(id)))
  );
  const totalCollectibleAmount = unpaidItems.reduce((sum, item) => sum + item.remainingAmount, 0);
  const monthlyBreakdown: BulkPreviewMonthlyBreakdownItem[] = Array.from(monthStatsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([monthNum, stats]) => ({
      month: monthNum,
      label: `${MONTHS[monthNum - 1]} ${year}`,
      effectiveDate: getEffectivePeriodDateIso(year, monthNum),
      count: stats.count,
      amount: stats.amount,
    }));

  return {
    unpaidItems,
    affectedMemberCount,
    affectedLoanIds,
    totalCollectibleAmount,
    monthlyBreakdown,
  };
};

export const getSmartDefaultBulkTargetMonth = (
  rows: LoanMatrixMember[],
  activeYear: number
): number => {
  const currentYearNow = new Date().getFullYear();
  const currentMonthNow = new Date().getMonth() + 1;
  const preferred = activeYear === currentYearNow ? currentMonthNow : 12;

  const { byMonth, firstUnpaidMonth } = computeBulkUnpaidStatsByMonth(rows, activeYear);
  if (firstUnpaidMonth === null) {
    return preferred;
  }

  if ((byMonth[preferred]?.unpaidCount ?? 0) > 0) {
    return preferred;
  }

  if (activeYear === currentYearNow) {
    for (let m = preferred - 1; m >= 1; m--) {
      if ((byMonth[m]?.unpaidCount ?? 0) > 0) {
        return m;
      }
    }
    return firstUnpaidMonth;
  }

  for (let m = 12; m >= 1; m--) {
    if ((byMonth[m]?.unpaidCount ?? 0) > 0) {
      return m;
    }
  }
  return firstUnpaidMonth;
};

export const formatAmount = (num?: number | null): string => {
  if (!num || num === 0) return '-';
  return Number(num).toLocaleString('id-ID');
};

export interface CellBadgeInfo {
  text: string;
  className: string;
  statusLabel: string;
}

export interface EvaluatedInstallmentStatus {
  targetAmt: number;
  paidAmt: number;
  isExplicitPaid: boolean;
  isPaid: boolean;
  isPartial: boolean;
  effectiveStatus: 'PAID' | 'FINISHED' | 'PARTIAL' | 'UNPAID' | 'PROJECTED' | 'FROZEN' | 'NONE';
}

export const evaluateInstallmentStatus = (inst: any): EvaluatedInstallmentStatus => {
  if (!inst) {
    return {
      targetAmt: 0,
      paidAmt: 0,
      isExplicitPaid: false,
      isPaid: false,
      isPartial: false,
      effectiveStatus: 'NONE',
    };
  }
  const targetAmt = Number(
    inst.targetAmount ?? inst.total_amount ?? inst.installment_amount ?? inst.target_amount ?? inst.amount ?? 0
  );
  const rawStatus = String(inst.status ?? '').trim().toLowerCase();
  const isExplicitPaid =
    ['lunas', 'paid', 'completed', 'settled', 'finished'].includes(rawStatus) ||
    inst.is_paid === true;
  const rawPaidAmt = Number(
    inst.paidAmount ?? inst.paid_amount ?? inst.amount_paid ?? (isExplicitPaid ? targetAmt : 0)
  );
  const paidAmt = isExplicitPaid && rawPaidAmt <= 0 && targetAmt > 0 ? targetAmt : rawPaidAmt;
  const isPaid =
    isExplicitPaid ||
    (targetAmt > 0 && (paidAmt >= targetAmt || Math.abs(targetAmt - paidAmt) <= 5));
  const isPartial = !isPaid && paidAmt > 0;

  let effectiveStatus: EvaluatedInstallmentStatus['effectiveStatus'];
  if (rawStatus === 'finished') {
    effectiveStatus = 'FINISHED';
  } else if (isPaid) {
    effectiveStatus = 'PAID';
  } else if (isPartial || rawStatus === 'partial') {
    effectiveStatus = 'PARTIAL';
  } else if (rawStatus === 'unpaid') {
    effectiveStatus = 'UNPAID';
  } else if (rawStatus === 'projected' || rawStatus === 'projection') {
    effectiveStatus = 'PROJECTED';
  } else if (rawStatus === 'frozen') {
    effectiveStatus = 'FROZEN';
  } else {
    effectiveStatus = 'NONE';
  }

  return {
    targetAmt,
    paidAmt,
    isExplicitPaid,
    isPaid,
    isPartial,
    effectiveStatus,
  };
};

export const getRowPaidInstallmentsCount = (row: LoanMatrixMember): number => {
  const paidCellsCount = Object.values(row.months || {}).filter(
    cell => evaluateInstallmentStatus(cell).isPaid
  ).length;
  return Math.max(Number(row.paidInstallmentsCount || 0), paidCellsCount);
};

export const getCellBadge = (cell: MonthLoanCell): CellBadgeInfo => {
  const { targetAmt, paidAmt, effectiveStatus } = evaluateInstallmentStatus(cell);
  switch (effectiveStatus) {
    case 'PAID':
    case 'FINISHED':
      return {
        text: formatAmount(paidAmt || targetAmt),
        className: 'text-emerald-700 bg-emerald-50 border border-emerald-200 font-semibold',
        statusLabel: 'Lunas',
      };
    case 'PARTIAL':
      return {
        text: formatAmount(paidAmt),
        className: 'text-amber-700 bg-amber-50 border border-amber-200 font-semibold',
        statusLabel: 'Parsial',
      };
    case 'UNPAID':
      return {
        text: formatAmount(targetAmt),
        className: 'text-rose-700 bg-rose-50 border border-rose-200 font-bold',
        statusLabel: 'Menunggak',
      };
    case 'PROJECTED':
      return {
        text: formatAmount(targetAmt),
        className: 'text-slate-400 bg-slate-50 border border-dashed border-slate-200 font-normal',
        statusLabel: 'Proyeksi',
      };
    case 'FROZEN':
      return {
        text: 'BEKU',
        className: 'text-slate-600 bg-slate-100 border border-dashed border-slate-300 font-semibold',
        statusLabel: 'Dibekukan',
      };
    case 'NONE':
    default:
      return {
        text: '-',
        className: 'text-slate-300 font-normal',
        statusLabel: 'Di Luar Masa Tenor',
      };
  }
};

const hasRowRemainingPrincipal = (row: LoanMatrixMember): boolean => {
  return (
    row.remainingPrincipalAllTime !== undefined &&
    row.remainingPrincipalAllTime !== null &&
    Number(row.remainingPrincipalAllTime) > 0
  );
};

const hasRowUnpaidInstallment = (row: LoanMatrixMember): boolean => {
  if (hasRowRemainingPrincipal(row)) return true;
  return Object.values(row.months || {}).some((cell) => {
    const st = evaluateInstallmentStatus(cell).effectiveStatus;
    return st === 'UNPAID' || st === 'PARTIAL';
  });
};

const getRowComplianceInfo = (row: LoanMatrixMember, fallbackYear: number) => {
  const rowStatusLower = String((row as any).status || '').trim().toLowerCase();
  const isLoanCompleted =
    !hasRowUnpaidInstallment(row) &&
    (!row.isLoanActive ||
      rowStatusLower === 'completed' ||
      rowStatusLower === 'paid_off' ||
      rowStatusLower === 'lunas' ||
      rowStatusLower === 'paid');
  const monthCells = Object.values(row.months || {});
  const todayYmd = getTodayLocalYmd();
  const evaluatedCells = monthCells.map(cell => ({
    cell,
    evalInfo: evaluateInstallmentStatus(cell),
  }));
  const ytdRelevantCells = evaluatedCells.filter(({ cell, evalInfo }) => {
    const st = evalInfo.effectiveStatus;
    if (st === 'PAID' || st === 'FINISHED' || st === 'PARTIAL' || st === 'UNPAID') {
      return true;
    }
    return st === 'PROJECTED' && Boolean(cell?.dueDate) && String(cell.dueDate) <= todayYmd;
  });
  const hasDueFromMonths = ytdRelevantCells.length > 0;
  const hasDueSchedulesYTD = isLoanCompleted
    ? true
    : hasDueFromMonths
      ? true
      : Boolean(row.hasDueSchedulesYTD);
  const computedCompliance =
    ytdRelevantCells.length > 0
      ? Math.min(
          100,
          Math.round(
            (ytdRelevantCells.reduce((sum, { evalInfo }) => {
              if (evalInfo.isPaid) return sum + 1;
              if (evalInfo.targetAmt > 0) {
                return sum + Math.min(1, evalInfo.paidAmt / evalInfo.targetAmt);
              }
              return sum;
            }, 0) /
              ytdRelevantCells.length) *
              100
          )
        )
      : 0;
  const rowCompliance = isLoanCompleted
    ? 100
    : !hasDueSchedulesYTD
      ? 0
      : ytdRelevantCells.length > 0
        ? computedCompliance
        : (row.complianceYTD ?? 0);
  const firstProjectedCell = evaluatedCells
    .filter(({ evalInfo }) => evalInfo.effectiveStatus === 'PROJECTED')
    .map(({ cell }) => cell)
    .sort((a, b) => (a.month || 0) - (b.month || 0))[0];
  const firstInstallmentLabel =
    row.firstInstallmentLabel ||
    (firstProjectedCell
      ? `${MONTHS[(firstProjectedCell.month || 1) - 1]} ${firstProjectedCell.year || fallbackYear}`
      : `Des ${fallbackYear}`);

  return {
    isLoanCompleted,
    hasDueSchedulesYTD,
    rowCompliance,
    firstInstallmentLabel,
  };
};

export interface LoanMatrixKpiSummary {
  complianceYTD: number;
  totalCollectedYTD: number;
  projectedNextMonth: number;
  unpaidMembersCount: number;
}

export const computeLoanMatrixKpi = (
  rows: LoanMatrixMember[],
  year: number,
  fallbackSummary?: Pick<
    LoanMatrixSummary,
    'complianceYTD' | 'totalCollectedYTD' | 'projectedNextMonth' | 'unpaidMembersCount'
  > | null,
  isUnfiltered = false
): LoanMatrixKpiSummary => {
  if (!fallbackSummary) {
    return {
      complianceYTD: 0,
      totalCollectedYTD: 0,
      projectedNextMonth: 0,
      unpaidMembersCount: 0,
    };
  }

  if (isUnfiltered) {
    return {
      complianceYTD: fallbackSummary.complianceYTD ?? 0,
      totalCollectedYTD: fallbackSummary.totalCollectedYTD ?? 0,
      projectedNextMonth: fallbackSummary.projectedNextMonth ?? 0,
      unpaidMembersCount: fallbackSummary.unpaidMembersCount ?? 0,
    };
  }

  const now = new Date();
  const currentMonth = now.getMonth() + 1;
  const currentYear = now.getFullYear();

  let totalTargetYTD = 0;
  let totalCollectedYTD = 0;
  let projectedNextMonth = 0;
  const unpaidMembersSet = new Set<string>();

  for (const row of rows) {
    const { isLoanCompleted } = getRowComplianceInfo(row, year);
    for (let m = 1; m <= 12; m++) {
      const cell = row.months?.[m];
      if (!cell) continue;
      const evalInfo = evaluateInstallmentStatus(cell);
      const st = evalInfo.effectiveStatus;
      const cellYear = cell.year ?? year;

      if (st === 'PAID' || st === 'PARTIAL' || st === 'UNPAID' || st === 'FINISHED') {
        totalTargetYTD += evalInfo.targetAmt;
        totalCollectedYTD += evalInfo.paidAmt;
        if (st === 'UNPAID' && !isLoanCompleted && m === currentMonth && cellYear === currentYear) {
          unpaidMembersSet.add(row.memberId || row.nrp);
        }
      } else if (
        st === 'PROJECTED' &&
        !isLoanCompleted &&
        m === currentMonth + 1 &&
        cellYear === currentYear
      ) {
        projectedNextMonth += evalInfo.targetAmt;
      }
    }
  }

  const complianceYTD = totalTargetYTD > 0 ? (totalCollectedYTD / totalTargetYTD) * 100 : 0;

  return {
    complianceYTD,
    totalCollectedYTD,
    projectedNextMonth,
    unpaidMembersCount: unpaidMembersSet.size,
  };
};

export interface LoanMatrixProps {
  initialYear?: number;
  initialAvailableYears?: number[];
  initialData?: LoanMatrixSummary | null;
  initialSelectedLoan?: { loanId: string; nrp: string; nama: string } | null;
  initialCutoffDate?: string | null;
  initialSearch?: string;
  initialSatker?: string;
  onYearChange?: (year: number) => void;
}

export const loadAvailableYearsData = async (
  setAvailableYears: (years: number[]) => void,
  setYear: (updater: (prev: number) => number) => void
): Promise<number[]> => {
  try {
    const years = await getLoanMatrixAvailableYears();
    if (years.length > 0) {
      setAvailableYears(years);
      setYear(prev => (years.includes(prev) ? prev : years[0]));
    }
    return years;
  } catch (err) {
    console.error('Error fetching available years:', err);
    return [];
  }
};

export const fetchLoanMatrixData = async (
  targetYear: number,
  setLoading: (l: boolean) => void,
  setData: (d: LoanMatrixSummary | null) => void,
  options?: GetLoanMatrixOptions
): Promise<LoanMatrixSummary | null> => {
  setLoading(true);
  try {
    const hasOptions = Boolean(
      options?.includeLoanSearch?.trim() || options?.includePaidOff || options?.forceServer
    );
    const result = hasOptions
      ? await getLoanMatrix(targetYear, options)
      : await getLoanMatrix(targetYear);
    setData(result);
    return result;
  } catch (error) {
    console.error('Error fetching loan matrix', error);
    return null;
  } finally {
    setLoading(false);
  }
};

interface LoanMatrixInternalProps extends LoanMatrixProps {
  urlSearchQuery?: string;
  urlTraceRef?: string;
  urlLoanNo?: string;
  urlNrp?: string;
  urlTraceMonth?: number | null;
  urlTraceYear?: number | null;
  urlInstallmentNo?: number | null;
  urlTraceAmount?: number | null;
  urlTraceDate?: string;
  urlTraceDesc?: string;
  urlTraceLoanType?: string;
  urlTraceMemberName?: string;
  urlTraceKind?: string;
  onClearUrlSearch?: () => void;
}

const LoanMatrixContent: React.FC<LoanMatrixInternalProps> = ({
  initialYear,
  initialAvailableYears,
  initialData,
  initialSelectedLoan,
  initialCutoffDate,
  initialSearch,
  initialSatker,
  onYearChange,
  urlSearchQuery = '',
  urlTraceRef = '',
  urlLoanNo = '',
  urlNrp = '',
  urlTraceMonth = null,
  urlTraceYear = null,
  urlInstallmentNo = null,
  urlTraceAmount = null,
  urlTraceDate = '',
  urlTraceDesc = '',
  urlTraceLoanType = '',
  urlTraceMemberName = '',
  urlTraceKind = '',
  onClearUrlSearch,
}) => {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState<number>(initialYear ?? urlTraceYear ?? currentYear);
  const [availableYears, setAvailableYears] = useState<number[]>(() => {
    if (initialAvailableYears && initialAvailableYears.length > 0) {
      return urlTraceYear && !initialAvailableYears.includes(urlTraceYear)
        ? [urlTraceYear, ...initialAvailableYears].sort((a, b) => b - a)
        : initialAvailableYears;
    }
    if (urlTraceYear && urlTraceYear !== currentYear) {
      return [urlTraceYear, currentYear].sort((a, b) => b - a);
    }
    return [currentYear];
  });
  const [search, setSearch] = useState(initialSearch ?? urlSearchQuery ?? '');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'UNPAID' | 'FROZEN' | 'PAID'>('ALL');
  const [loanTypeFilter, setLoanTypeFilter] = useState<string>('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(10);
  const [inlineErrorMessage, setInlineErrorMessage] = useState<string | null>(null);
  const [inlineSuccessMessage, setInlineSuccessMessage] = useState<string | null>(null);
  
  const [loading, setLoading] = useState(initialData !== undefined ? false : true);
  const [data, setData] = useState<LoanMatrixSummary | null>(initialData ?? null);
  const satkerSummary = useMemo(
    () =>
      buildSatkerOptions(
        (data?.members || []).map((m) => ({
          satker: m.satker ?? m.anggota?.satker ?? null,
        }))
      ),
    [data?.members]
  );
  const [selectedSatker, setSelectedSatker] = useState<string>(() => {
    if (urlSearchQuery || urlTraceRef) {
      return SATKER_ALL;
    }
    return (
      initialSatker ||
      buildSatkerOptions(
        (initialData?.members || []).map((m) => ({
          satker: m.satker ?? m.anggota?.satker ?? null,
        }))
      ).defaultSatker
    );
  });
  const hasInitializedSatkerRef = React.useRef<boolean>(
    Boolean(initialSatker) ||
      Boolean(urlSearchQuery || urlTraceRef) ||
      (initialData !== undefined && (initialData?.members?.length ?? 0) > 0)
  );
  const [selectedLoan, setSelectedLoan] = useState<{loanId: string, nrp: string, nama: string} | null>(initialSelectedLoan ?? null);
  const [journalModalItem, setJournalModalItem] = useState<CashFlowReferenceModalItem | null>(null);
  const [journalRelatedItems, setJournalRelatedItems] = useState<CashFlowReferenceModalItem[]>([]);
  const [journalContractLabel, setJournalContractLabel] = useState<string>('');
  const [loadingJournalKey, setLoadingJournalKey] = useState<string | null>(null);
  const feedback = useContext(FeedbackContext);

  const handleOpenContractJournal = async (row: LoanMatrixMember) => {
    const targetLoanId =
      row.loanId || row.id || Object.values(row.months || {}).find((m) => m?.loanId)?.loanId || '';
    const loanNumber = row.loan_number || row.loanNumber || '';
    const memberNrp = String(row.anggota?.nrp || row.nrp || '');
    const key = `contract-${targetLoanId || loanNumber || memberNrp}`;

    if (loadingJournalKey) return;
    setLoadingJournalKey(key);
    try {
      const rows = await findAllCashFlowsByLoan({
        loanId: targetLoanId || undefined,
        loanNumber: loanNumber || undefined,
        memberNrp: memberNrp || undefined,
      });
      if (rows.length > 0) {
        setJournalRelatedItems(rows);
        setJournalContractLabel(loanNumber);
        setJournalModalItem(rows[0]);
      } else {
        feedback?.showToast?.(
          'Belum ada bukti jurnal kas tercatat untuk kontrak pinjaman ini (kemungkinan saldo migrasi pra-sistem).',
          'info'
        );
      }
    } catch (err: any) {
      feedback?.showToast?.(
        err?.message || 'Gagal memuat bukti jurnal kas kontrak pinjaman.',
        'error'
      );
    } finally {
      setLoadingJournalKey(null);
    }
  };

  const handleOpenInstallmentJournal = async (row: LoanMatrixMember, cell: MonthLoanCell) => {
    const targetLoanId =
      cell.loanId || row.loanId || row.id || Object.values(row.months || {}).find((m) => m?.loanId)?.loanId || '';
    const loanNumber = cell.loanNumber || row.loan_number || row.loanNumber || '';
    const memberNrp = String(row.anggota?.nrp || row.nrp || '');
    const key = `cell-${targetLoanId || loanNumber}-${cell.month}-${cell.periodNumber ?? ''}`;

    if (loadingJournalKey) return;
    setLoadingJournalKey(key);
    try {
      const found = await findCashFlowByLoanInstallment({
        loanId: targetLoanId || undefined,
        loanNumber: loanNumber || undefined,
        installmentNo: cell.periodNumber ?? null,
        memberNrp: memberNrp || undefined,
      });
      if (found) {
        setJournalRelatedItems([]);
        setJournalContractLabel(loanNumber);
        setJournalModalItem(found);
      } else {
        feedback?.showToast?.(
          'Bukti jurnal kas untuk angsuran periode ini belum ditemukan di Laporan Keuangan (kemungkinan angsuran migrasi/pra-sistem).',
          'info'
        );
      }
    } catch (err: any) {
      feedback?.showToast?.(
        err?.message || 'Gagal memuat bukti jurnal kas angsuran.',
        'error'
      );
    } finally {
      setLoadingJournalKey(null);
    }
  };

  // Bulk Actions State: Centang Semua s/d Bulan Tertentu
  const [showCheckAllConfirmModal, setShowCheckAllConfirmModal] = useState(false);
  const [targetEndMonth, setTargetEndMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [bulkPaymentDate, setBulkPaymentDate] = useState<string>(() => getTodayLocalYmd());
  const [bulkDateMode, setBulkDateMode] = useState<'effective_period' | 'custom'>('effective_period');
  const [bulkRecordCashFlow, setBulkRecordCashFlow] = useState<boolean>(true);
  const [isBulkChecking, setIsBulkChecking] = useState(false);
  const [isProcessingBulk, setIsProcessingBulk] = useState(false);
  const [bulkCheckProgress, setBulkCheckProgress] = useState<{ current: number; total: number; currentMemberName?: string }>({
    current: 0,
    total: 0,
  });
  const [bulkCheckSummary, setBulkCheckSummary] = useState<{
    totalSuccess: number;
    totalFailed: number;
    totalInstallmentsPaid?: number;
    totalAmountCollected?: number;
  } | null>(null);

  // Batch Cancel Pembayaran State (Engine 1)
  const [selectedLoanIdsForCancel, setSelectedLoanIdsForCancel] = useState<string[]>([]);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelMode, setCancelMode] = useState<'latest' | 'period'>('latest');
  const [cancelTargetMonth, setCancelTargetMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [cancelAuditMode, setCancelAuditMode] = useState<boolean>(false);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [isCancellingBatch, setIsCancellingBatch] = useState(false);
  const [cancelErrorMessage, setCancelErrorMessage] = useState<string | null>(null);
  const [cancelBatchSummary, setCancelBatchSummary] = useState<{
    cancelledCount: number;
    totalCancelledAmount: number;
    auditMode: boolean;
  } | null>(null);

  const formattedCutoffDate = `Jan-${String(year).slice(-2)}`;

  const visibleMonths = useMemo(() => {
    return MONTHS.map((label, idx) => ({ label, monthNum: idx + 1 }));
  }, []);

  const matrixFetchOptions = useMemo<GetLoanMatrixOptions | undefined>(() => {
    const trimmedUrlSearch = (urlSearchQuery || '').trim();
    const includePaidOff = statusFilter === 'PAID';
    if (!trimmedUrlSearch && !includePaidOff) return undefined;
    return {
      includeLoanSearch: trimmedUrlSearch || undefined,
      includePaidOff: includePaidOff || undefined,
    };
  }, [urlSearchQuery, statusFilter]);

  useEffect(() => {
    if (!hasInitializedSatkerRef.current && (data?.members?.length ?? 0) > 0) {
      setSelectedSatker(satkerSummary.defaultSatker);
      hasInitializedSatkerRef.current = true;
    }
  }, [data?.members?.length, satkerSummary.defaultSatker]);

  useEffect(() => {
    if (urlSearchQuery || urlTraceRef) {
      if (urlSearchQuery) {
        setSearch(urlSearchQuery);
        setStatusFilter('ALL');
      }
      setSelectedSatker(SATKER_ALL);
      hasInitializedSatkerRef.current = true;
    }
  }, [urlSearchQuery, urlTraceRef]);

  useEffect(() => {
    if (urlTraceYear && urlTraceYear >= 2000 && urlTraceYear <= 2100) {
      setYear(urlTraceYear);
      setAvailableYears((prev) =>
        prev.includes(urlTraceYear)
          ? prev
          : [urlTraceYear, ...prev].sort((a, b) => b - a)
      );
    }
  }, [urlTraceYear]);

  useEffect(() => {
    if (initialData !== undefined) return;
    loadAvailableYearsData(
      (years) => {
        if (urlTraceYear && !years.includes(urlTraceYear)) {
          setAvailableYears([urlTraceYear, ...years].sort((a, b) => b - a));
        } else {
          setAvailableYears(years);
        }
      },
      (updater) => {
        if (urlTraceYear && urlTraceYear >= 2000 && urlTraceYear <= 2100) {
          setYear(urlTraceYear);
        } else {
          setYear(updater);
        }
      }
    );
  }, []);

  const skipInitialFetch = React.useRef(initialData !== undefined);
  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      return;
    }
    fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
  }, [year, matrixFetchOptions]);

  const handleYearChange = (newYear: number) => {
    setYear(newYear);
    onYearChange?.(newYear);
  };

  const availableLoanTypes = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of data?.members || []) {
      const code = String(row.loanTypeCode || row.loan_types?.code || '').trim().toUpperCase();
      if (!code) continue;
      const name = String(row.loanTypeName || row.loan_types?.name || code).trim();
      if (!map.has(code)) {
        map.set(code, name);
      }
    }
    return Array.from(map.entries()).map(([code, name]) => ({ code, name }));
  }, [data?.members]);

  const filteredMembers = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.members.filter(m => {
      const rowSatker = m.satker ?? m.anggota?.satker ?? null;
      const rowNoRef = m.nomor_referensi ?? m.anggota?.nomor_referensi ?? '';
      const rowNrp = String(m.anggota?.nrp || m.nrp || '');
      const rowNama = String(m.anggota?.nama || m.nama || '');
      const rowTypeCode = String(m.loanTypeCode || m.loan_types?.code || '').trim().toUpperCase();

      const matchSatker = Boolean(urlTraceRef) ? true : matchesSatkerFilter(rowSatker, selectedSatker);
      const matchLoanType = loanTypeFilter === 'ALL' || rowTypeCode === loanTypeFilter;
      const matchSearch =
        !q ||
        rowNoRef.toLowerCase().includes(q) ||
        rowNrp.toLowerCase().includes(q) ||
        rowNama.toLowerCase().includes(q) ||
        String(rowSatker || '').toLowerCase().includes(q) ||
        (m.loanNumber || '').toLowerCase().includes(q) ||
        (m.loan_number || '').toLowerCase().includes(q) ||
        (m.loanTypeName || m.loan_types?.name || '').toLowerCase().includes(q) ||
        (m.loanTypeCode || m.loan_types?.code || '').toLowerCase().includes(q);
      const rowStatusLower = String(m.status || '').trim().toLowerCase();
      const hasUnpaid = hasRowUnpaidInstallment(m);
      const isRowCompleted =
        !hasUnpaid &&
        (!m.isLoanActive ||
          rowStatusLower === 'completed' ||
          rowStatusLower === 'paid_off' ||
          rowStatusLower === 'lunas' ||
          rowStatusLower === 'paid');
      const matchStatus = 
        statusFilter === 'ALL' ? true :
        statusFilter === 'ACTIVE' ? ((m.isLoanActive || hasUnpaid) && !isRowCompleted && rowStatusLower !== 'rejected') :
        statusFilter === 'PAID' ? isRowCompleted :
        statusFilter === 'UNPAID' ? Object.values(m.months).some(mo => mo.status === 'UNPAID') :
        statusFilter === 'FROZEN' ? (
          (m.membershipStatus || '').toUpperCase() === 'SUSPENDED' ||
          Object.values(m.months).some(mo => (mo.status || '').toUpperCase() === 'FROZEN')
        ) : true;
      
      return matchSatker && matchLoanType && matchSearch && matchStatus;
    });
  }, [data, search, statusFilter, selectedSatker, loanTypeFilter, urlTraceRef]);

  const isUnfilteredView =
    Boolean(data) &&
    selectedSatker === SATKER_ALL &&
    loanTypeFilter === 'ALL' &&
    statusFilter === 'ALL' &&
    !search.trim() &&
    filteredMembers.length === (data?.members.length ?? 0);

  const kpiSummary = useMemo(
    () => computeLoanMatrixKpi(filteredMembers, year, data, isUnfilteredView),
    [filteredMembers, year, data, isUnfilteredView]
  );

  const bulkUnpaidStats = useMemo(
    () => computeBulkUnpaidStatsByMonth(filteredMembers, year),
    [filteredMembers, year]
  );

  const bulkPreviewSummary = useMemo(
    () => computeBulkPreviewSummary(filteredMembers, targetEndMonth, year),
    [filteredMembers, targetEndMonth, year]
  );

  const effectiveStartMonth =
    bulkPreviewSummary.monthlyBreakdown[0]?.month ??
    bulkUnpaidStats.firstUnpaidMonth ??
    1;

  const handleBulkCheckAll = async () => {
    if (bulkPreviewSummary.unpaidItems.length === 0) return;

    setIsProcessingBulk(true);
    setIsBulkChecking(true);
    setBulkCheckSummary(null);
    setInlineErrorMessage(null);
    setInlineSuccessMessage(null);
    try {
      const res = await bulkCheckAllLoansUpToMonth(
        {
          targetYear: year,
          targetMonth: targetEndMonth,
          paymentDate: bulkDateMode === 'custom' ? bulkPaymentDate : undefined,
          loanIds: bulkPreviewSummary.affectedLoanIds,
          restrictToTargetYear: true,
          useEffectivePeriodDate: bulkDateMode === 'effective_period',
          recordCashFlow: bulkRecordCashFlow,
        },
        (progress) => {
          setBulkCheckProgress({
            current: progress.processed,
            total: progress.total,
            currentMemberName: progress.currentMemberName,
          });
        }
      );

      const successCount = res.successCount ?? res.totalSuccess ?? 0;
      const failCount = res.failCount ?? res.totalFailed ?? 0;
      const targetMonthName = FULL_MONTH_NAMES[targetEndMonth - 1];

      setBulkCheckSummary({
        totalSuccess: successCount,
        totalFailed: failCount,
        totalInstallmentsPaid: res.totalInstallmentsPaid,
        totalAmountCollected: res.totalAmountCollected,
      });

      if (failCount === 0) {
        if (feedback?.showToast) {
          feedback.showToast(
            `Seluruh angsuran pinjaman s/d ${targetMonthName} ${year} berhasil dicentang lunas.`,
            'success'
          );
        }
      } else {
        console.warn('Rincian pinjaman yang gagal dicentang massal:', res.errors);
        if (feedback?.showToast) {
          feedback.showToast(
            `Centang massal s/d ${targetMonthName} ${year} selesai: ${successCount} berhasil, ${failCount} gagal. Periksa konsol untuk rincian.`,
            'warning'
          );
        }
      }

      await fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
    } catch (err: any) {
      console.error('Error during bulk check all loans:', err);
      const errMsg =
        'Terjadi kesalahan saat memproses centang massal pinjaman: ' +
        (err?.message || 'Kesalahan sistem');
      if (feedback?.showToast) {
        feedback.showToast(errMsg, 'error');
      } else {
        setInlineErrorMessage(errMsg);
      }
      setShowCheckAllConfirmModal(false);
    } finally {
      setIsProcessingBulk(false);
      setIsBulkChecking(false);
    }
  };

  const eligibleCancelRows = useMemo(() => {
    const source = filteredMembers.length > 0 ? filteredMembers : data?.members || [];
    return source.filter((row) => {
      const lid = row.loanId || row.id || Object.values(row.months || {}).find((m) => m?.loanId)?.loanId;
      if (!lid) return false;
      return getRowPaidInstallmentsCount(row) > 0 || Number(row.totalPaidAllTime || 0) > 0;
    });
  }, [filteredMembers, data?.members]);

  const toggleSelectLoanForCancel = (loanId: string) => {
    setSelectedLoanIdsForCancel((prev) =>
      prev.includes(loanId) ? prev.filter((id) => id !== loanId) : [...prev, loanId]
    );
  };

  const openCancelPembayaranModal = (preselectedLoanId?: string) => {
    setCancelErrorMessage(null);
    setCancelBatchSummary(null);
    setCancelReason('');
    setCancelAuditMode(false);
    if (preselectedLoanId) {
      setSelectedLoanIdsForCancel([preselectedLoanId]);
      setCancelMode('latest');
    } else if (selectedLoanIdsForCancel.length === 0) {
      const defaultSelected = eligibleCancelRows
        .slice(0, 20)
        .map((r) => r.loanId || r.id || '')
        .filter(Boolean);
      if (defaultSelected.length > 0) {
        setSelectedLoanIdsForCancel(defaultSelected);
      }
    }
    setShowCancelModal(true);
  };

  const resolveCancelTargetForRow = (row: LoanMatrixMember, targetLoanId: string) => {
    if (cancelMode === 'period') {
      const periodStr = `${year}-${String(cancelTargetMonth).padStart(2, '0')}`;
      const cell = row.months?.[cancelTargetMonth];
      return {
        loanId: targetLoanId,
        ...(cell?.scheduleId ? { scheduleId: cell.scheduleId } : {}),
        ...(cell?.periodNumber ? { termNumber: cell.periodNumber } : {}),
        period: periodStr,
      };
    }

    const paidCells = Object.values(row.months || {})
      .filter((c) => evaluateInstallmentStatus(c).isPaid)
      .sort((a, b) => {
        const ymDiff =
          ((b.year ?? year) * 100 + b.month) - ((a.year ?? year) * 100 + a.month);
        if (ymDiff !== 0) return ymDiff;
        return Number(b.periodNumber || 0) - Number(a.periodNumber || 0);
      });

    const latestCell = paidCells[0];
    if (latestCell) {
      const cellYear = latestCell.year ?? year;
      const cellPeriod = `${cellYear}-${String(latestCell.month).padStart(2, '0')}`;
      const fallbackTerm = latestCell.periodNumber ?? Math.max(1, getRowPaidInstallmentsCount(row));
      return {
        loanId: targetLoanId,
        ...(latestCell.scheduleId ? { scheduleId: latestCell.scheduleId } : {}),
        termNumber: fallbackTerm,
        period: cellPeriod,
      };
    }

    const paidCount = getRowPaidInstallmentsCount(row);
    if (paidCount > 0) {
      return {
        loanId: targetLoanId,
        termNumber: paidCount,
      };
    }

    return {
      loanId: targetLoanId,
      period: `${year}-${String(cancelTargetMonth).padStart(2, '0')}`,
    };
  };

  const handleExecuteCancelPembayaran = async () => {
    const selectedIds = Array.from(new Set(selectedLoanIdsForCancel)).filter(Boolean);
    if (selectedIds.length === 0) {
      setCancelErrorMessage('Pilih minimal satu akad pinjaman yang memiliki angsuran lunas.');
      return;
    }

    const allRowsByLoanId = new Map<string, LoanMatrixMember>();
    for (const row of data?.members || []) {
      const lid = row.loanId || row.id || Object.values(row.months || {}).find((m) => m?.loanId)?.loanId;
      if (lid) allRowsByLoanId.set(lid, row);
    }

    const items = selectedIds.map((lid) => {
      const row = allRowsByLoanId.get(lid);
      if (!row) {
        return {
          loanId: lid,
          period: `${year}-${String(cancelTargetMonth).padStart(2, '0')}`,
        };
      }
      return resolveCancelTargetForRow(row, lid);
    });

    setIsCancellingBatch(true);
    setCancelErrorMessage(null);
    setInlineErrorMessage(null);
    setInlineSuccessMessage(null);

    try {
      const res = await batchCancelLoanPayments({
        items,
        auditMode: cancelAuditMode,
        recordCashFlow: !cancelAuditMode,
      });

      const summary = {
        cancelledCount: Number(res.cancelledCount || items.length),
        totalCancelledAmount: Number(res.totalCancelledAmount || res.reversedAmount || 0),
        auditMode: Boolean(res.auditMode ?? cancelAuditMode),
      };
      setCancelBatchSummary(summary);
      setSelectedLoanIdsForCancel([]);

      const successMsg = `Cancel Pembayaran berhasil untuk ${summary.cancelledCount} entri (Rp ${summary.totalCancelledAmount.toLocaleString('id-ID')})${summary.auditMode ? ' [Mode Audit]' : ''}.`;
      if (feedback?.showToast) {
        feedback.showToast(successMsg, 'success');
      } else {
        setInlineSuccessMessage(successMsg);
      }

      await fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
    } catch (err: any) {
      const status = err instanceof ApiError ? err.status : err?.status;
      const rawMessage =
        err?.message || 'Gagal memproses Cancel Pembayaran angsuran.';
      const isConflict =
        status === 409 ||
        String(rawMessage).includes('409') ||
        String(rawMessage).toLowerCase().includes('konflik') ||
        String(rawMessage).toLowerCase().includes('pinjaman aktif jenis');
      const finalMsg = isConflict
        ? rawMessage.includes('409')
          ? rawMessage
          : `409 Conflict: ${rawMessage}`
        : rawMessage;
      setCancelErrorMessage(finalMsg);
      if (feedback?.showToast) {
        feedback.showToast(finalMsg, 'error');
      }
    } finally {
      setIsCancellingBatch(false);
    }
  };

  const handleManualRefreshMatrix = async () => {
    setInlineErrorMessage(null);
    await invalidateMasterCache('active_loans');
    await fetchLoanMatrixData(year, setLoading, setData, {
      ...matrixFetchOptions,
      forceServer: true,
    });
  };

  // Unique members count for accurate pagination display
  const uniqueMembersCount = useMemo(() => {
    const ids = new Set(filteredMembers.map(m => m.memberId || m.nrp));
    return ids.size;
  }, [filteredMembers]);

  // Reset page when search or filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [search, statusFilter, selectedSatker, loanTypeFilter]);

  const totalFiltered = filteredMembers.length;
  const totalPages = Math.ceil(totalFiltered / itemsPerPage);
  const paginatedMembers = filteredMembers.slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage);

  const cellRefs = React.useRef<Record<string, HTMLTableCellElement | null>>({});
  const lastScrolledKeyRef = React.useRef<string>('');

  const isRowMatchedByTrace = React.useCallback(
    (row: LoanMatrixMember): boolean => {
      const rowLoanNumber = (row.loan_number || row.loanNumber || '').trim().toLowerCase();
      const rowNrp = String(row.anggota?.nrp || row.nrp || '').trim().toLowerCase();
      const loanTarget = urlLoanNo.trim().toLowerCase();
      const nrpTarget = urlNrp.trim().toLowerCase();
      const searchTarget = urlSearchQuery.trim().toLowerCase();

      if (loanTarget) {
        return rowLoanNumber === loanTarget || rowLoanNumber.includes(loanTarget);
      }
      if (nrpTarget) {
        return rowNrp === nrpTarget;
      }
      if (searchTarget) {
        return rowLoanNumber.includes(searchTarget) || rowNrp.includes(searchTarget);
      }
      return false;
    },
    [urlLoanNo, urlNrp, urlSearchQuery]
  );

  const traceMatchedRow = useMemo(() => {
    const candidates = filteredMembers.length > 0 ? filteredMembers : data?.members || [];
    const loanTarget = urlLoanNo.trim().toLowerCase();
    if (loanTarget) {
      const exact = candidates.find(
        (r) => (r.loan_number || r.loanNumber || '').trim().toLowerCase() === loanTarget
      );
      if (exact) return exact;
    }
    return candidates.find((r) => isRowMatchedByTrace(r)) ?? null;
  }, [filteredMembers, data, urlLoanNo, isRowMatchedByTrace]);

  const resolvedTraceMonth = useMemo<number | null>(() => {
    if (urlTraceMonth && urlTraceMonth >= 1 && urlTraceMonth <= 12) {
      return urlTraceMonth;
    }
    if (urlInstallmentNo && traceMatchedRow) {
      const matchedCell = Object.values(traceMatchedRow.months || {}).find(
        (c) =>
          Number(c?.periodNumber) === urlInstallmentNo &&
          Number(c?.month) >= 1 &&
          Number(c?.month) <= 12
      );
      if (matchedCell?.month) {
        return matchedCell.month;
      }
    }
    return null;
  }, [urlTraceMonth, urlInstallmentNo, traceMatchedRow]);

  const resolvedTraceYear = urlTraceYear ?? year;

  const resolvedTraceCell = useMemo(() => {
    if (!traceMatchedRow || !resolvedTraceMonth) return null;
    return traceMatchedRow.months?.[resolvedTraceMonth] ?? null;
  }, [traceMatchedRow, resolvedTraceMonth]);

  const resolvedTraceAmount = useMemo(() => {
    if (urlTraceAmount !== null && Number.isFinite(urlTraceAmount)) {
      return urlTraceAmount;
    }
    return Number(resolvedTraceCell?.paidAmount || resolvedTraceCell?.targetAmount || 0);
  }, [urlTraceAmount, resolvedTraceCell]);

  const tracePeriodBadgeLabel = useMemo<string | null>(() => {
    const shortMonth = resolvedTraceMonth ? MONTHS[resolvedTraceMonth - 1] : null;
    const yy = String(resolvedTraceYear).slice(-2);
    if (shortMonth && urlInstallmentNo) {
      return `${shortMonth}-${yy} (Bln ke-${urlInstallmentNo})`;
    }
    if (shortMonth) {
      return `${shortMonth}-${yy}`;
    }
    if (urlInstallmentNo) {
      return `Bln ke-${urlInstallmentNo}`;
    }
    if (urlTraceKind === 'disbursement') {
      return `Pencairan ${resolvedTraceYear}`;
    }
    return null;
  }, [resolvedTraceMonth, resolvedTraceYear, urlInstallmentNo, urlTraceKind]);

  const traceTablePeriodLabel = useMemo<string>(() => {
    const fullMonth = resolvedTraceMonth ? FULL_MONTH_NAMES[resolvedTraceMonth - 1] : null;
    if (fullMonth && urlInstallmentNo) {
      return `${fullMonth} ${resolvedTraceYear} (Angsuran Ke-${urlInstallmentNo})`;
    }
    if (fullMonth) {
      return `${fullMonth} ${resolvedTraceYear}`;
    }
    if (urlInstallmentNo) {
      return `Angsuran Ke-${urlInstallmentNo}`;
    }
    if (urlTraceKind === 'disbursement') {
      return `Pencairan Pinjaman (${resolvedTraceYear})`;
    }
    return '-';
  }, [resolvedTraceMonth, resolvedTraceYear, urlInstallmentNo, urlTraceKind]);

  const traceDateDisplay = useMemo(() => {
    const trimmed = urlTraceDate.trim();
    if (!trimmed) return '-';
    const ymdMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (ymdMatch) return ymdMatch[1];
    return trimmed;
  }, [urlTraceDate]);

  const resolvedTraceMemberName =
    traceMatchedRow?.anggota?.nama || traceMatchedRow?.nama || urlTraceMemberName || '';
  const resolvedTraceMemberNrp =
    traceMatchedRow?.anggota?.nrp || traceMatchedRow?.nrp || urlNrp || '';
  const resolvedTraceLoanNo =
    urlLoanNo || traceMatchedRow?.loan_number || traceMatchedRow?.loanNumber || '';
  const resolvedTraceLoanType =
    urlTraceLoanType ||
    traceMatchedRow?.loanTypeName ||
    traceMatchedRow?.loan_types?.name ||
    'Pinjaman Anggota';

  const handleResetTraceBack = React.useCallback(() => {
    setSearch('');
    setStatusFilter('ALL');
    setSelectedSatker(satkerSummary.defaultSatker);
    setCurrentPage(1);
    lastScrolledKeyRef.current = '';
    onClearUrlSearch?.();
  }, [onClearUrlSearch, satkerSummary.defaultSatker]);

  useEffect(() => {
    if (!urlTraceRef) {
      lastScrolledKeyRef.current = '';
      return;
    }
    if (loading || !resolvedTraceMonth || !traceMatchedRow) return;

    const targetRowLoanNumber = traceMatchedRow.loan_number || traceMatchedRow.loanNumber || '';
    const targetRowKey =
      traceMatchedRow.id ||
      traceMatchedRow.loanId ||
      `${traceMatchedRow.memberId}-${targetRowLoanNumber}`;
    const targetCellKey = `${targetRowLoanNumber || targetRowKey}_${resolvedTraceMonth}`;
    const scrollToken = `${urlTraceRef}|${targetCellKey}|${year}`;
    if (lastScrolledKeyRef.current === scrollToken) return;

    const timer = window.setTimeout(() => {
      const el = cellRefs.current[targetCellKey];
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        lastScrolledKeyRef.current = scrollToken;
      }
    }, 60);

    return () => window.clearTimeout(timer);
  }, [loading, urlTraceRef, resolvedTraceMonth, traceMatchedRow, year, paginatedMembers]);

  const handleExportExcel = async () => {
    if (!data) return;
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(`Matriks Pinjaman ${year}`);

    worksheet.columns = [
      { header: 'No. Ref', key: 'nomorReferensi', width: 16 },
      { header: 'NRP', key: 'nrp', width: 15 },
      { header: 'Nama', key: 'nama', width: 25 },
      { header: 'Satker', key: 'satker', width: 18 },
      { header: 'No. Pinjaman', key: 'loanNumber', width: 20 },
      { header: 'Jenis Pinjaman', key: 'loanType', width: 20 },
      { header: 'Tenor (Bulan)', key: 'tenor', width: 15 },
      { header: 'Total Terbayar (Rp)', key: 'totalPaidAllTime', width: 20 },
      { header: 'Angsuran Lunas (Bln)', key: 'paidInstallments', width: 20 },
      { header: 'Status Pinjaman', key: 'status', width: 15 },
      ...visibleMonths.map(m => ({ header: m.label, key: `m${m.monthNum}`, width: 15 })),
      { header: 'Kepatuhan YTD (%)', key: 'compliance', width: 20 },
    ];

    filteredMembers.forEach(m => {
      const { isLoanCompleted: isMemberCompleted, rowCompliance: memberCompliance } = getRowComplianceInfo(m, year);
      const tenorVal = m.totalInstallmentsCount || m.agreedTenorMonths || m.agreed_tenor_months || m.tenor || 0;
      const row: any = {
        nomorReferensi: m.nomor_referensi || m.anggota?.nomor_referensi || '-',
        nrp: m.anggota?.nrp || m.nrp,
        nama: m.anggota?.nama || m.nama,
        satker: m.satker || m.anggota?.satker || '-',
        loanNumber: m.loan_number || m.loanNumber || '-',
        loanType: m.loan_types?.name || m.loanTypeName || 'Pinjaman Reguler',
        tenor: m.agreedTenorMonths || m.agreed_tenor_months || m.tenor || '-',
        totalPaidAllTime: Number(m.totalPaidAllTime || 0),
        paidInstallments: `${getRowPaidInstallmentsCount(m)} / ${tenorVal} Bln`,
        status: !isMemberCompleted ? 'Aktif' : 'Selesai',
        compliance: memberCompliance.toFixed(1) + '%'
      };
      
      visibleMonths.forEach(vm => {
        row[`m${vm.monthNum}`] = m.months[vm.monthNum]?.status || 'NONE';
      });
      worksheet.addRow(row);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `Matriks_Pinjaman_${getSatkerFileSlug(selectedSatker)}_${year}.xlsx`;
    link.click();
  };

  return (
    <AdminLayout>
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div data-origin-static="true">
          <h1 data-origin-static="true" className="text-2xl font-bold text-slate-800">Matriks Proyeksi & Kepatuhan Pinjaman</h1>
          <p data-origin-static="true" className="text-slate-500 mt-1">SIMKOP / Simpan Pinjam / Matriks Pinjaman</p>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm flex flex-col">
          <div data-origin-static="true" className="flex items-center gap-3 text-slate-600 mb-2">
            <TrendingUp className="w-5 h-5 text-emerald-600" />
            <h3 data-origin-static="true" className="font-semibold text-sm">Kepatuhan YTD</h3>
          </div>
          <p className="text-3xl font-bold text-slate-800">
            <DataOriginValue origin="VIRTUAL_COMPUTED">{kpiSummary.complianceYTD.toFixed(1)}%</DataOriginValue>
          </p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm flex flex-col">
          <div data-origin-static="true" className="flex items-center gap-3 text-slate-600 mb-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            <h3 data-origin-static="true" className="font-semibold text-sm">Realisasi YTD</h3>
          </div>
          <p className="text-2xl font-bold text-slate-800">
            <DataOriginValue origin="VIRTUAL_COMPUTED">{formatCurrency(kpiSummary.totalCollectedYTD)}</DataOriginValue>
          </p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm flex flex-col">
          <div data-origin-static="true" className="flex items-center gap-3 text-slate-600 mb-2">
            <CalendarDays className="w-5 h-5 text-blue-600" />
            <h3 data-origin-static="true" className="font-semibold text-sm">Proyeksi Bulan Depan</h3>
          </div>
          <p className="text-2xl font-bold text-slate-800">
            <DataOriginValue origin="VIRTUAL_COMPUTED">{formatCurrency(kpiSummary.projectedNextMonth)}</DataOriginValue>
          </p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm flex flex-col">
          <div data-origin-static="true" className="flex items-center gap-3 text-slate-600 mb-2">
            <XCircle className="w-5 h-5 text-rose-600" />
            <h3 data-origin-static="true" className="font-semibold text-sm">Anggota Menunggak</h3>
          </div>
          <p className="text-3xl font-bold text-slate-800">
            <DataOriginValue origin="VIRTUAL_COMPUTED">{kpiSummary.unpaidMembersCount}</DataOriginValue>
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col lg:flex-row gap-4 justify-between items-stretch lg:items-center">
        <div className="flex flex-wrap gap-4 items-center">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-4 h-4" />
            <input 
              type="text" 
              placeholder="Cari No. Ref, NRP, Nama, atau Satker..."
              title="Cari No. Ref, NRP, Nama, Satker, atau No. Pinjaman (LOAN-...)"
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-9 pr-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
            />
          </div>
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-slate-500" />
            <select 
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as any)}
              className="border border-slate-300 rounded-lg py-2 px-3 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
            >
              <option value="ALL">Semua Status</option>
              <option value="ACTIVE">Pinjaman Aktif</option>
              <option value="PAID">Lunas / Selesai</option>
              <option value="UNPAID">Ada Tunggakan</option>
              <option value="FROZEN">Dibekukan Sementara</option>
            </select>
          </div>
          <select
            data-testid="satker-filter-select"
            aria-label="Filter Satker"
            value={selectedSatker}
            onChange={(e) => setSelectedSatker(e.target.value)}
            className="border border-slate-300 rounded-lg py-2 px-3 bg-slate-50 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
          >
            {satkerSummary.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.value} ({opt.count} Pinjaman)
              </option>
            ))}
            <option value={SATKER_ALL}>
              Semua Satker ({satkerSummary.totalCount} Pinjaman)
            </option>
            {satkerSummary.unassignedCount > 0 && (
              <option value={SATKER_UNASSIGNED}>
                Belum Diisi Satker ({satkerSummary.unassignedCount})
              </option>
            )}
          </select>
          {availableLoanTypes.length > 0 && (
            <select
              data-testid="loan-type-filter-select"
              aria-label="Filter Jenis Pinjaman"
              value={loanTypeFilter}
              onChange={(e) => setLoanTypeFilter(e.target.value)}
              className="border border-slate-300 rounded-lg py-2 px-3 bg-slate-50 text-sm font-medium text-slate-800 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
            >
              <option value="ALL">Semua Jenis Pinjaman</option>
              {availableLoanTypes.map((lt) => (
                <option key={lt.code} value={lt.code}>
                  {lt.name} ({lt.code})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => {
              setTargetEndMonth(getSmartDefaultBulkTargetMonth(filteredMembers, year));
              setBulkPaymentDate(getTodayLocalYmd());
              setBulkDateMode('effective_period');
              setBulkRecordCashFlow(true);
              setBulkCheckSummary(null);
              setShowCheckAllConfirmModal(true);
            }}
            disabled={isProcessingBulk || isBulkChecking}
            title="Centang lunas seluruh pinjaman anggota s/d bulan tertentu"
            className="flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-300 rounded-lg font-semibold text-sm shadow-xs transition-colors cursor-pointer disabled:opacity-50"
            data-testid="bulk-check-all-btn"
          >
            {isProcessingBulk || isBulkChecking ? (
              <>
                <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />
                <span>Memproses centang massal...</span>
              </>
            ) : (
              <>
                <CheckSquare className="w-4 h-4 text-emerald-600" />
                <span>Centang Semua s/d Bulan Tertentu</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => openCancelPembayaranModal()}
            disabled={isProcessingBulk || isBulkChecking || isCancellingBatch}
            title="Cancel Pembayaran angsuran untuk satu atau beberapa pinjaman terpilih"
            className="flex items-center gap-2 px-3.5 py-2 bg-white hover:bg-rose-50 text-rose-700 border border-rose-300 rounded-lg font-semibold text-sm shadow-xs transition-colors cursor-pointer disabled:opacity-50"
            data-testid="open-cancel-pembayaran-modal-btn"
          >
            <RotateCcw className="w-4 h-4 text-rose-600" />
            <span>
              Cancel Pembayaran
              {selectedLoanIdsForCancel.length > 0 ? ` (${selectedLoanIdsForCancel.length})` : ''}
            </span>
          </button>

          <button 
            onClick={handleExportExcel}
            className="flex items-center gap-2 px-4 py-2 bg-slate-700 hover:bg-slate-800 text-white rounded-lg transition-colors shadow-xs"
            data-testid="export-excel-btn"
          >
            <Download className="w-4 h-4" />
            Export Excel
          </button>

          <button
            type="button"
            onClick={handleManualRefreshMatrix}
            disabled={loading}
            title="Muat ulang data pinjaman aktif terbaru dari server"
            className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-sm font-medium transition-colors shadow-xs cursor-pointer disabled:opacity-50"
            data-testid="refresh-loan-matrix-btn"
          >
            <RotateCcw className={`w-4 h-4 text-slate-600 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden xl:inline">Refresh</span>
          </button>

          <a
            href="/admin/laporan-pinjaman-lunas"
            className="flex items-center gap-2 px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg font-semibold text-sm transition-colors shadow-xs"
            data-testid="paid-off-loans-shortcut"
            title="Lihat daftar anggota yang telah melunasi pinjaman"
          >
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Daftar Pinjaman Lunas</span>
          </a>

          <div className="h-6 w-px bg-slate-200 hidden sm:block mx-1" />

          <div className="flex items-center gap-2">
            <span className="text-sm text-slate-600">Tahun:</span>
            <select 
              value={year}
              onChange={e => handleYearChange(Number(e.target.value))}
              className="border border-slate-300 rounded-lg py-2 px-3 font-semibold focus:ring-2 focus:ring-emerald-500"
            >
              {availableYears.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Status Legend */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-wrap items-center gap-4 text-xs">
        <span className="font-semibold text-slate-700">Keterangan Status:</span>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-emerald-700 bg-emerald-50 border border-emerald-200 font-mono font-semibold">100.000</span>
          <span className="text-slate-600">Lunas</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-amber-700 bg-amber-50 border border-amber-200 font-mono font-semibold">50.000</span>
          <span className="text-slate-600">Parsial</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-rose-700 bg-rose-50 border border-rose-200 font-mono font-bold">100.000</span>
          <span className="text-slate-600">Menunggak</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-slate-400 bg-slate-50 border border-dashed border-slate-200 font-mono font-normal">100.000</span>
          <span className="text-slate-600">Proyeksi</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-slate-600 bg-slate-100 border border-dashed border-slate-300 font-mono font-semibold">BEKU</span>
          <span className="text-slate-600">Dibekukan</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-block px-2 py-0.5 rounded text-slate-300 font-mono font-normal">-</span>
          <span className="text-slate-600">Di Luar Masa Tenor</span>
        </div>
      </div>

      {/* Inline React Feedback Banners (Pengganti alert/confirm native) */}
      {inlineErrorMessage && (
        <div
          data-testid="loan-matrix-inline-error"
          role="alert"
          className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-800 shadow-xs"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="font-medium">{inlineErrorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setInlineErrorMessage(null)}
            className="p-1 text-rose-500 hover:text-rose-700 rounded-lg hover:bg-rose-100 transition-colors cursor-pointer"
            aria-label="Tutup pesan error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {inlineSuccessMessage && (
        <div
          data-testid="loan-matrix-inline-success"
          className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-800 shadow-xs"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="font-medium">{inlineSuccessMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setInlineSuccessMessage(null)}
            className="p-1 text-emerald-500 hover:text-emerald-700 rounded-lg hover:bg-emerald-100 transition-colors cursor-pointer"
            aria-label="Tutup pesan sukses"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Active Trace-Back Panel or Plain URL Query Filter Banner */}
      {urlTraceRef ? (
        <div
          data-testid="loan-traceback-filter-panel"
          className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-4 space-y-3 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-600 text-white font-semibold">
                Kode Trace-Back: <code className="font-mono font-bold">{urlTraceRef}</code>
              </span>
              {tracePeriodBadgeLabel && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-white text-indigo-800 border border-indigo-200 font-mono font-semibold">
                  Periode: {tracePeriodBadgeLabel}
                </span>
              )}
              {(resolvedTraceMemberName || resolvedTraceMemberNrp) && (
                <span className="font-semibold text-slate-800">
                  {resolvedTraceMemberName || '-'} — NRP{' '}
                  <span className="font-mono">{resolvedTraceMemberNrp || '-'}</span>
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="btn-reset-loan-traceback-filter"
              onClick={handleResetTraceBack}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-semibold transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filter Trace-Back</span>
            </button>
          </div>

          <div className="bg-white rounded-xl border border-indigo-200/80 overflow-x-auto shadow-2xs">
            <table className="w-full text-xs text-left border-collapse">
              <thead data-origin-static="true" className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold">Tanggal</th>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold">Jenis Pinjaman</th>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold">Periode / Angsuran</th>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold">No. Kontrak &amp; Ref</th>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold">Keterangan</th>
                  <th data-origin-static="true" className="px-3 py-2 font-semibold text-right">Nominal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr className="hover:bg-slate-50/70">
                  <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                    {traceDateDisplay}
                  </td>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    {resolvedTraceLoanType}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-slate-700">
                    {traceTablePeriodLabel}
                  </td>
                  <td className="px-3 py-2 font-mono text-indigo-700 whitespace-nowrap">
                    {resolvedTraceLoanNo
                      ? `${resolvedTraceLoanNo} • ${urlTraceRef}`
                      : urlTraceRef}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {urlTraceDesc || '-'}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-700 whitespace-nowrap">
                    {formatCurrency(resolvedTraceAmount)}
                  </td>
                </tr>
              </tbody>
              <tfoot className="bg-emerald-50/70 border-t border-emerald-200 font-bold text-slate-900">
                <tr>
                  <td data-origin-static="true" colSpan={5} className="px-3 py-2 text-xs uppercase tracking-wider text-black">
                    TOTAL MUTASI TRACE-BACK (1 KOMPONEN)
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-emerald-700 whitespace-nowrap">
                    {formatCurrency(resolvedTraceAmount)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : urlSearchQuery ? (
        <div
          data-testid="loan-matrix-url-filter-banner"
          className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-indigo-900"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Search className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>Filter aktif dari referensi pinjaman:</span>
            <span className="px-2 py-0.5 rounded-md bg-white border border-indigo-200 font-mono font-bold text-indigo-700">
              {urlSearchQuery}
            </span>
            <span className="text-indigo-700/90">
              (termasuk kontrak berstatus Lunas / Selesai)
            </span>
          </div>
          <button
            type="button"
            onClick={handleResetTraceBack}
            data-testid="reset-loan-matrix-url-filter-btn"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-semibold transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Filter</span>
          </button>
        </div>
      ) : null}

      {/* Matrix Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto max-h-[600px]">
          <table className="w-full text-sm text-left relative">
            <thead data-origin-static="true" className="text-xs text-slate-700 uppercase bg-slate-50 sticky top-0 z-20 shadow-sm">
              <tr>
                <th data-origin-static="true" className="px-3 py-3 sticky left-0 bg-slate-50 z-30 min-w-[185px] max-w-[205px] w-[195px] shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)]">Anggota</th>
                <th data-origin-static="true" className="px-2.5 py-2.5 text-left font-bold text-slate-700 bg-slate-50 border-r border-slate-200 min-w-[145px] max-w-[160px] w-[150px]">
                  <div data-origin-static="true" className="text-[11px] leading-tight">Saldo Awal Pinjaman</div>
                  <div data-origin-static="true" className="text-[9px] font-medium text-amber-700 leading-tight mt-0.5">
                    Sah per {formattedCutoffDate}
                  </div>
                </th>
                {visibleMonths.map(m => {
                  const isTraceTargetCol = Boolean(urlTraceRef) && resolvedTraceMonth === m.monthNum;
                  return (
                    <th
                      key={m.monthNum}
                      data-origin-static="true"
                      className={`px-3 py-3 text-center min-w-[110px] border-l border-slate-200 ${
                        isTraceTargetCol ? 'bg-indigo-100/80 text-indigo-800' : ''
                      }`}
                    >
                      {m.label}
                    </th>
                  );
                })}
                <th data-origin-static="true" className="px-4 py-3 text-center border-l border-slate-200">Kepatuhan YTD</th>
                <th data-origin-static="true" className="px-4 py-3 text-center sticky right-0 bg-slate-50 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.1)] z-30">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={visibleMonths.length === 12 ? 15 : visibleMonths.length + 4} className="text-center py-8 text-slate-500">Memuat data matriks...</td>
                </tr>
              ) : paginatedMembers.length === 0 ? (
                <tr>
                  <td colSpan={visibleMonths.length === 12 ? 15 : visibleMonths.length + 4} className="text-center py-8 text-slate-500">
                    <div>Tidak ada data untuk tahun {year}</div>
                    <div className="text-xs text-slate-400 mt-1">
                      Pinjaman yang sudah lunas dapat dilihat pada{' '}
                      <a href="/admin/laporan-pinjaman-lunas" className="text-emerald-600 hover:underline font-medium">
                        Daftar Pinjaman Lunas
                      </a>.
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedMembers.map(row => {
                  const rowKey = row.id || row.loanId || `${row.memberId}-${row.loanNumber || row.loan_number || ''}`;
                  const targetLoanId = row.loanId || row.id || Object.values(row.months).find(m => m.loanId)?.loanId;
                  const tenorDisplay = row.agreedTenorMonths || row.agreed_tenor_months || row.tenor || 0;
                  const rowLoanNumber = row.loan_number || row.loanNumber || '';
                  const rowNrp = String(row.anggota?.nrp || row.nrp || '');
                  const urlQ = urlSearchQuery.toLowerCase();
                  const isUrlMatchedRow = urlTraceRef
                    ? isRowMatchedByTrace(row)
                    : Boolean(urlSearchQuery) &&
                      (rowLoanNumber.toLowerCase().includes(urlQ) ||
                        rowNrp.toLowerCase().includes(urlQ));
                  const {
                    isLoanCompleted,
                    hasDueSchedulesYTD,
                    rowCompliance,
                    firstInstallmentLabel,
                  } = getRowComplianceInfo(row, year);

                  const rowLoanTypeCode = String(row.loanTypeCode || row.loan_types?.code || '')
                    .trim()
                    .toUpperCase();
                  const paidInstallmentsForRow = getRowPaidInstallmentsCount(row);
                  const hasPaidInstallments =
                    paidInstallmentsForRow > 0 || Number(row.totalPaidAllTime || 0) > 0;
                  const isSelectedForCancel = Boolean(
                    targetLoanId && selectedLoanIdsForCancel.includes(targetLoanId)
                  );
                  const rowRemainingPrincipal =
                    row.remainingPrincipalAllTime !== undefined &&
                    row.remainingPrincipalAllTime !== null
                      ? Math.max(0, Number(row.remainingPrincipalAllTime))
                      : row.principalAmount !== undefined
                        ? Math.max(0, Number(row.principalAmount || 0) - Number(row.totalPaidAllTime || 0))
                        : null;

                  return (
                    <DataOriginScope
                      as="tr"
                      source={row}
                      fallback="INDEXEDDB_CACHE"
                      key={rowKey}
                      className={`border-b border-slate-100 transition-colors ${
                        isUrlMatchedRow ? 'bg-indigo-50/40 hover:bg-indigo-50/60' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td
                        className={`px-3 py-3 sticky left-0 z-10 min-w-[185px] max-w-[205px] w-[195px] shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)] ${
                          isUrlMatchedRow ? 'bg-indigo-50' : 'bg-white group-hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          {targetLoanId && (
                            <input
                              type="checkbox"
                              checked={isSelectedForCancel}
                              disabled={!hasPaidInstallments || isCancellingBatch}
                              onChange={() => toggleSelectLoanForCancel(targetLoanId)}
                              data-testid={`select-loan-cancel-${targetLoanId}`}
                              aria-label={`Pilih ${row.anggota?.nama || row.nama} untuk Cancel Pembayaran`}
                              title={
                                hasPaidInstallments
                                  ? 'Pilih untuk Cancel Pembayaran massal'
                                  : 'Belum ada angsuran lunas untuk dibatalkan'
                              }
                              className="mt-1 h-3.5 w-3.5 rounded border-slate-300 text-rose-600 accent-rose-600 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed shrink-0"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold text-slate-800 truncate" title={row.anggota?.nama || row.nama}>
                              {row.anggota?.nama || row.nama}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                          <span>NRP: {row.anggota?.nrp || row.nrp}</span>
                          {(row.nomor_referensi || row.anggota?.nomor_referensi) && (
                            <span
                              data-testid="loan-member-noref-badge"
                              className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 border border-slate-200 font-mono text-[10px] font-semibold"
                            >
                              Ref: {row.nomor_referensi || row.anggota?.nomor_referensi}
                            </span>
                          )}
                          {String(row.satker ?? row.anggota?.satker ?? '').trim() !== '' && (
                            <span
                              data-testid="loan-member-satker-badge"
                              className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold"
                            >
                              {String(row.satker ?? row.anggota?.satker ?? '').trim().toUpperCase()}
                            </span>
                          )}
                          <span>•</span>
                          <span className="font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200/70 px-1.5 py-0.2 rounded">
                            ({tenorDisplay} Bln)
                          </span>
                          {!isLoanCompleted ? (
                            <span className="px-1.5 py-0.2 bg-emerald-100 text-emerald-700 rounded-full text-[10px] font-medium">Aktif</span>
                          ) : (
                            <span className="px-1.5 py-0.2 bg-slate-100 text-slate-600 rounded-full text-[10px] font-medium">Selesai</span>
                          )}
                          {(row.anggota?.membership_status || row.membershipStatus || '').toUpperCase() === 'SUSPENDED' && (
                            <span
                              title={row.anggota?.suspension_reason || row.suspensionReason || 'Angsuran dibekukan sementara'}
                              className="px-1.5 py-0.2 bg-amber-100 text-amber-800 border border-amber-300 rounded-full text-[10px] font-semibold"
                            >
                              Angsuran Dibekukan
                            </span>
                          )}
                          {(row.anggota?.membership_status || row.membershipStatus || '').toUpperCase() === 'RESIGNED_DEBT' && (
                            <span
                              title="Eks-anggota berstatus Keluar (Sisa Kliring) — tidak ikut centang massal pinjaman"
                              className="px-1.5 py-0.2 bg-purple-100 text-purple-800 border border-purple-300 rounded-full text-[10px] font-semibold"
                            >
                              Keluar (Sisa Kliring)
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                            {row.loanTypeName || row.loan_types?.name || 'Pinjaman Reguler'}
                          </span>
                          {rowLoanTypeCode && (
                            <span
                              data-testid={`loan-type-code-badge-${targetLoanId || rowKey}`}
                              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold border ${
                                rowLoanTypeCode === 'PEMBIAYAAN_BARANG' || rowLoanTypeCode === 'GOODS_MARKUP'
                                  ? 'bg-violet-50 text-violet-700 border-violet-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                              title={`Kode Jenis Pinjaman: ${rowLoanTypeCode}`}
                            >
                              {rowLoanTypeCode}
                            </span>
                          )}
                          {rowLoanNumber && (() => {
                            const contractLoadingKey = `contract-${targetLoanId || rowLoanNumber || rowNrp}`;
                            const isLoadingContract = loadingJournalKey === contractLoadingKey;
                            return (
                              <button
                                type="button"
                                onClick={() => handleOpenContractJournal(row)}
                                disabled={Boolean(loadingJournalKey)}
                                data-testid={`contract-journal-btn-${rowLoanNumber}`}
                                title={`Buka Bukti Jurnal & Buku Pembantu Referensi Kontrak ${rowLoanNumber}`}
                                className={`inline-flex items-center gap-1 max-w-full text-[10px] font-mono px-1.5 py-0.5 rounded border transition-colors cursor-pointer disabled:opacity-60 ${
                                  isUrlMatchedRow
                                    ? 'bg-indigo-100 text-indigo-800 border-indigo-300 font-bold hover:bg-indigo-200'
                                    : 'bg-slate-50 text-indigo-700 border-slate-200 hover:bg-indigo-50 hover:border-indigo-300 font-semibold'
                                }`}
                              >
                                {isLoadingContract ? (
                                  <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                                ) : (
                                  <BookOpen className="w-2.5 h-2.5 shrink-0" />
                                )}
                                <span className="truncate">{rowLoanNumber}</span>
                              </button>
                            );
                          })()}
                          {Number(row.topupSettlementAmount || 0) > 0 && (
                            <span
                              title={row.notes || undefined}
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200/80"
                            >
                              Kompensasi Top-Up (-Rp {Number(row.topupSettlementAmount).toLocaleString('id-ID')})
                            </span>
                          )}
                        </div>
                        <div className="mt-2 pt-2 border-t border-slate-100 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] gap-2">
                            <span className="text-slate-500">Terbayar:</span>
                            <span className="font-bold text-emerald-700">
                              Rp {Number(row.totalPaidAllTime || 0).toLocaleString('id-ID')}
                            </span>
                          </div>
                          {rowRemainingPrincipal !== null && (
                            <div className="flex items-center justify-between text-[11px] gap-2">
                              <span className="text-slate-500">Sisa Pokok:</span>
                              <span
                                data-testid={`row-remaining-principal-${targetLoanId || rowKey}`}
                                className="font-semibold text-slate-700 font-mono"
                              >
                                Rp {rowRemainingPrincipal.toLocaleString('id-ID')}
                              </span>
                            </div>
                          )}
                          <div className="flex items-center justify-between text-[11px] gap-2">
                            <span className="text-slate-500">Angsuran Lunas:</span>
                            {(() => {
                              const paidInstallments = paidInstallmentsForRow;
                              return (
                                <span
                                  className={`font-bold px-1.5 py-0.5 rounded ${
                                    paidInstallments > 0
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {paidInstallments} / {row.totalInstallmentsCount || tenorDisplay} Bln
                                </span>
                              );
                            })()}
                          </div>
                          {!isLoanCompleted && row.nextUnpaidPeriod && (
                            <div className="flex items-center justify-between text-[11px] gap-2">
                              <span className="text-slate-500">Periode FIFO:</span>
                              <span
                                data-testid={`row-next-unpaid-${targetLoanId || rowKey}`}
                                className="font-mono font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/80 px-1.5 py-0.5 rounded"
                              >
                                {row.nextUnpaidPeriod}
                              </span>
                            </div>
                          )}
                          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-emerald-500 rounded-full transition-all duration-300"
                              style={{ width: `${row.repaymentProgressPct || 0}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      
                      <td className="px-2.5 py-2.5 border-r border-slate-200 bg-slate-50/40 min-w-[145px] max-w-[160px] w-[150px] text-[11px] tabular-nums whitespace-nowrap select-none font-mono" data-testid={`prior-summary-${row.memberId}`}>
                        <div className="space-y-0.5">
                          <div className="text-slate-500 flex items-center justify-between gap-1 whitespace-nowrap">
                            <span className="font-sans text-[10px] text-slate-400">P:</span>
                            <span className="font-semibold text-slate-700 whitespace-nowrap tabular-nums">
                              Rp {Number(row.principalAmount ?? (row as any).principal_amount ?? 0).toLocaleString('id-ID')}
                            </span>
                          </div>
                          <div className="text-emerald-700 flex items-center justify-between gap-1 whitespace-nowrap">
                            <span data-origin-static="true" className="font-sans text-[10px] text-emerald-600">Terbayar:</span>
                            <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold text-emerald-700 whitespace-nowrap tabular-nums">
                              Rp {Number(row.openingPaid ?? row.priorYearPaid ?? 0).toLocaleString('id-ID')}
                            </DataOriginValue>
                          </div>
                          <div className="text-amber-700 flex items-center justify-between gap-1 border-t border-slate-200 pt-0.5 whitespace-nowrap">
                            <span data-origin-static="true" className="font-sans text-[10px] text-amber-600">Sisa:</span>
                            <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold text-amber-800 whitespace-nowrap tabular-nums">
                              Rp {Number(row.openingRemaining ?? row.priorYearRemaining ?? 0).toLocaleString('id-ID')}
                            </DataOriginValue>
                          </div>
                        </div>
                      </td>
                      
                      {visibleMonths.map(({ monthNum: m }) => {
                        const cell = row.months[m];
                        const cellRefKey = `${rowLoanNumber || rowKey}_${m}`;
                        const isTraceTargetRow = Boolean(urlTraceRef) && isRowMatchedByTrace(row);
                        const isTraceTargetCell = isTraceTargetRow && resolvedTraceMonth === m;
                        return (
                          <td
                            key={m}
                            ref={(el) => {
                              if (el) {
                                cellRefs.current[cellRefKey] = el;
                              } else {
                                delete cellRefs.current[cellRefKey];
                              }
                            }}
                            data-trace-target-cell={isTraceTargetCell ? 'true' : undefined}
                            className={`px-2 py-2 border-l border-slate-100 text-center${
                              isTraceTargetCell ? ' bg-indigo-50/40' : ''
                            }`}
                          >
                            {(() => {
                              const { effectiveStatus } = evaluateInstallmentStatus(cell);
                              const badge = getCellBadge(cell);
                              if (effectiveStatus === 'NONE' || !cell) {
                                return (
                                  <div
                                    className={`relative w-full py-1.5 text-center text-slate-300 font-normal select-none${
                                      isTraceTargetCell
                                        ? ' rounded-lg ring-2 ring-indigo-600 ring-offset-2 bg-indigo-50 shadow-md scale-[1.03] transition-all'
                                        : ''
                                    }`}
                                  >
                                    -
                                    {isTraceTargetCell && (
                                      <span
                                        data-testid="trace-target-indicator"
                                        className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-indigo-600 ring-2 ring-white animate-pulse"
                                        aria-hidden="true"
                                      />
                                    )}
                                  </div>
                                );
                              }
                              const canOpenInstallmentJournal =
                                effectiveStatus === 'PAID' ||
                                effectiveStatus === 'FINISHED' ||
                                effectiveStatus === 'PARTIAL';
                              const cellLoadingKey = `cell-${cell.loanId || targetLoanId || rowLoanNumber}-${cell.month}-${cell.periodNumber ?? ''}`;
                              const isCellLoading = loadingJournalKey === cellLoadingKey;

                              return (
                                <div className={`relative group ${canOpenInstallmentJournal ? '' : 'cursor-help'}`}>
                                  {canOpenInstallmentJournal ? (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenInstallmentJournal(row, cell)}
                                      disabled={Boolean(loadingJournalKey)}
                                      data-testid={`installment-journal-btn-${rowLoanNumber || rowKey}-${m}`}
                                      title={`Buka Bukti Jurnal Kas Angsuran${cell.periodNumber ? ` Bln ke-${cell.periodNumber}` : ''}`}
                                      className={`w-full inline-flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg text-xs font-mono text-center select-none transition-all cursor-pointer hover:ring-2 hover:ring-indigo-400/70 disabled:opacity-60 ${badge.className}${
                                        isTraceTargetCell
                                          ? ' ring-2 ring-indigo-600 ring-offset-2 bg-emerald-50 shadow-md scale-[1.03]'
                                          : ''
                                      }`}
                                    ><DataOriginValue origin="VIRTUAL_COMPUTED">{badge.text}</DataOriginValue>{isCellLoading ? (
                                        <Loader2 className="w-3 h-3 animate-spin shrink-0 opacity-70" />
                                      ) : (
                                        <BookOpen className="w-3 h-3 opacity-60 shrink-0" />
                                      )}</button>
                                  ) : (
                                    <div
                                      className={`px-2 py-1.5 rounded-lg text-xs font-mono text-center select-none transition-all ${badge.className}${
                                        isTraceTargetCell
                                          ? ' ring-2 ring-indigo-600 ring-offset-2 bg-emerald-50 shadow-md scale-[1.03]'
                                          : ''
                                      }`}
                                    >
                                      <DataOriginValue origin="VIRTUAL_COMPUTED">{badge.text}</DataOriginValue>
                                    </div>
                                  )}
                                  {isTraceTargetCell && (
                                    <span
                                      data-testid="trace-target-indicator"
                                      className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-indigo-600 ring-2 ring-white animate-pulse"
                                      aria-hidden="true"
                                    />
                                  )}
                                  {/* Rich Tooltip */}
                                  <div className="opacity-0 invisible group-hover:opacity-100 group-hover:visible absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-52 bg-slate-800 text-white text-xs rounded-lg p-3 shadow-xl z-50 transition-all pointer-events-none">
                                    <div className="font-semibold mb-1 border-b border-slate-600 pb-1">
                                      No: {cell.loanNumber || '-'}
                                    </div>
                                    <div className="flex justify-between mt-1">
                                      <span className="text-slate-300">Status:</span>
                                      <span
                                        className={
                                          effectiveStatus === 'PAID' || effectiveStatus === 'FINISHED'
                                            ? 'text-emerald-400 font-semibold'
                                            : effectiveStatus === 'PARTIAL'
                                              ? 'text-amber-400 font-semibold'
                                              : effectiveStatus === 'UNPAID'
                                                ? 'text-rose-400 font-semibold'
                                                : 'font-medium'
                                        }
                                      >
                                        {badge.statusLabel}
                                      </span>
                                    </div>
                                    <div className="flex justify-between mt-1">
                                      <span className="text-slate-300">Tenor:</span>
                                      <span>{cell.periodNumber ? `${cell.periodNumber} / ${cell.tenor}` : '-'}</span>
                                    </div>
                                    {cell.dueDate && (
                                      <div className="flex justify-between mt-1 text-slate-300">
                                        <span>Jatuh Tempo:</span>
                                        <span>{cell.dueDate}</span>
                                      </div>
                                    )}
                                    <div className="flex justify-between mt-1">
                                      <span className="text-slate-300">Target:</span>
                                      <span>Rp {formatAmount(cell.targetAmount)}</span>
                                    </div>
                                    {(() => {
                                      const cumulativePaid = cell.cumulativePaidAmount !== undefined
                                        ? cell.cumulativePaidAmount
                                        : getCumulativePaidUpToMonth(row, m, year);
                                      return (
                                        <div className="flex justify-between mt-1 text-emerald-400">
                                          <span>Terbayar:</span>
                                          <span>Rp {formatAmount(cumulativePaid)}</span>
                                        </div>
                                      );
                                    })()}
                                    {(() => {
                                      const remainingInstallment = isLoanCompleted 
                                        ? 0 
                                        : Math.max(0, Number(cell?.remainingBalance !== undefined ? cell.remainingBalance : (Number(cell?.targetAmount || 0) - Number(cell?.paidAmount || 0))));

                                      if (isLoanCompleted || remainingInstallment === 0) {
                                        return (
                                          <div className="flex justify-between mt-1 pt-1 border-t border-slate-600 text-emerald-400">
                                            <span>Sisa Angsuran:</span>
                                            <span>Rp 0 (Lunas)</span>
                                          </div>
                                        );
                                      }

                                      return (
                                        <div className="flex justify-between mt-1 pt-1 border-t border-slate-600 text-amber-400">
                                          <span>Sisa Angsuran:</span>
                                          <span>Rp {formatAmount(remainingInstallment)}</span>
                                        </div>
                                      );
                                    })()}
                                    {canOpenInstallmentJournal && (
                                      <div className="mt-1.5 pt-1 border-t border-slate-600 text-[10px] text-indigo-300 font-medium text-center">
                                        Klik untuk buka Bukti Jurnal Kas
                                      </div>
                                    )}
                                    <div className="absolute top-full left-1/2 -translate-x-1/2 w-0 h-0 border-l-[6px] border-r-[6px] border-t-[6px] border-l-transparent border-r-transparent border-t-slate-800"></div>
                                  </div>
                                </div>
                              );
                            })()}
                          </td>
                        );
                      })}

                      <td className="px-4 py-3 border-l border-slate-100 bg-white group-hover:bg-slate-50 text-center">
                        <div
                          title={
                            !hasDueSchedulesYTD
                              ? `Belum ada angsuran jatuh tempo (Angsuran pertama mulai ${firstInstallmentLabel})`
                              : undefined
                          }
                          className={`inline-flex items-center justify-center px-3 py-1 rounded-full text-xs font-bold ${
                            !hasDueSchedulesYTD
                              ? 'bg-slate-100 text-slate-500 border border-slate-200'
                              : rowCompliance >= 100
                                ? 'bg-emerald-100 text-emerald-700'
                                : rowCompliance >= 50
                                  ? 'bg-amber-100 text-amber-700'
                                  : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          <DataOriginValue origin="VIRTUAL_COMPUTED">{rowCompliance.toFixed(0)}%</DataOriginValue>
                        </div>
                      </td>
                      <td className="px-4 py-3 sticky right-0 bg-white group-hover:bg-slate-50 z-10 shadow-[-2px_0_5px_-2px_rgba(0,0,0,0.1)] text-center">
                        {targetLoanId ? (
                          <div className="inline-flex items-center justify-center gap-1">
                            <button 
                              onClick={() => setSelectedLoan({ loanId: targetLoanId, nrp: row.anggota?.nrp || row.nrp, nama: row.anggota?.nama || row.nama })}
                              className="inline-flex p-1.5 text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                              title="Lihat Buku Bantu Angsuran"
                              data-testid={`view-ledger-${targetLoanId}`}
                            >
                              <Eye className="w-5 h-5" />
                            </button>
                            {hasPaidInstallments && (
                              <button
                                type="button"
                                onClick={() => openCancelPembayaranModal(targetLoanId)}
                                className="inline-flex p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                title="Cancel Pembayaran Angsuran"
                                data-testid={`cancel-pembayaran-row-btn-${targetLoanId}`}
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-300">-</span>
                        )}
                      </td>
                    </DataOriginScope>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination Footer */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-col md:flex-row justify-between items-center gap-4 text-sm mt-4">
        <div className="flex items-center gap-2 text-slate-500">
          <span>
            Menampilkan {totalFiltered === 0 ? 0 : (currentPage - 1) * itemsPerPage + 1}-
            {Math.min(currentPage * itemsPerPage, totalFiltered)} dari {totalFiltered} pinjaman ({uniqueMembersCount} anggota)
          </span>
          <select 
            value={itemsPerPage}
            onChange={(e) => {
              setItemsPerPage(Number(e.target.value));
              setCurrentPage(1);
            }}
            className="ml-2 bg-transparent border-none font-medium text-slate-700 outline-none cursor-pointer focus:ring-0"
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
            className="px-3 py-1 text-sm bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Prev
          </button>
          <span className="text-sm font-medium px-2 text-slate-700">
            {currentPage} / {totalPages || 1}
          </span>
          <button 
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            disabled={currentPage === totalPages || totalPages === 0}
            className="px-3 py-1 text-sm bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Next
          </button>
        </div>
      </div>

      {selectedLoan && (
        <LoanLedgerModal
          loanId={selectedLoan.loanId}
          memberNrp={selectedLoan.nrp}
          memberName={selectedLoan.nama}
          onClose={() => {
            setSelectedLoan(null);
            fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
          }}
          onSuccess={() => fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions)}
        />
      )}

      <CashFlowReferenceModal
        cashFlowItem={journalModalItem}
        relatedCashFlows={journalRelatedItems}
        contractLabel={journalContractLabel}
        onClose={() => {
          setJournalModalItem(null);
          setJournalRelatedItems([]);
          setJournalContractLabel('');
        }}
      />

      {/* Modal React Khusus: Cancel Pembayaran Angsuran (Batch / Satuan Mesin 1) */}
      {showCancelModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          data-testid="cancel-pembayaran-modal"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-rose-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-600 text-white flex items-center justify-center shadow-xs">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Cancel Pembayaran Angsuran
                  </h3>
                  <p className="text-xs text-slate-600">
                    Pembatalan pembayaran angsuran Mesin 1 (satuan atau batch multi-anggota)
                  </p>
                </div>
              </div>
              {!isCancellingBatch && (
                <button
                  type="button"
                  onClick={() => {
                    setShowCancelModal(false);
                    setCancelErrorMessage(null);
                    setCancelBatchSummary(null);
                  }}
                  data-testid="close-cancel-pembayaran-modal-btn"
                  className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-rose-100/60 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            <div className="p-6 space-y-4 overflow-y-auto text-xs">
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <p className="font-semibold">Penjelasan Aksi Cancel Pembayaran:</p>
                  <p>
                    Tindakan ini melakukan <strong>Cancel Pembayaran</strong> dengan mengembalikan
                    entri <code>payment_history_json</code> terakhir atau target periode yang dipilih
                    menjadi belum lunas serta mengurangi nominal kas konsolidasi terkait.
                  </p>
                  <p className="text-[11px] text-amber-800">
                    Catatan: Sistem menolak pembatalan (409 Conflict) apabila akad berstatus lunas
                    memiliki pinjaman pengganti aktif dengan jenis yang sama.
                  </p>
                </div>
              </div>

              {cancelErrorMessage && (
                <div
                  data-testid="cancel-pembayaran-error"
                  role="alert"
                  className="bg-rose-50 border border-rose-300 rounded-xl p-3 text-rose-800 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div className="flex-1 font-medium">{cancelErrorMessage}</div>
                </div>
              )}

              {cancelBatchSummary ? (
                <div className="py-3 text-center space-y-4" data-testid="cancel-pembayaran-result">
                  <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <div>
                    <h4 className="text-base font-bold text-slate-900">
                      Cancel Pembayaran Berhasil Diproses
                    </h4>
                    <p className="text-xs text-slate-600 mt-1">
                      {cancelBatchSummary.cancelledCount} entri pembayaran dikembalikan ke status belum lunas
                      {cancelBatchSummary.auditMode
                        ? ' (Mode Audit tanpa mutasi kas).'
                        : ` dengan penyesuaian kas sebesar Rp ${cancelBatchSummary.totalCancelledAmount.toLocaleString('id-ID')}.`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setShowCancelModal(false);
                      setCancelBatchSummary(null);
                    }}
                    data-testid="finish-cancel-pembayaran-btn"
                    className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-semibold rounded-xl transition-colors cursor-pointer"
                  >
                    Tutup
                  </button>
                </div>
              ) : (
                <>
                  {/* Target Mode & Audit Mode */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block font-semibold text-slate-700">
                        Target Pembatalan
                      </label>
                      <select
                        value={cancelMode}
                        onChange={(e) => setCancelMode(e.target.value as 'latest' | 'period')}
                        data-testid="cancel-mode-select"
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs font-medium"
                      >
                        <option value="latest">Entri Terakhir / LIFO per Akad</option>
                        <option value="period">Target Bulan Tertentu ({year})</option>
                      </select>
                    </div>

                    {cancelMode === 'period' && (
                      <div className="space-y-1.5">
                        <label className="block font-semibold text-slate-700">
                          Pilih Bulan Periode ({year})
                        </label>
                        <select
                          value={cancelTargetMonth}
                          onChange={(e) => setCancelTargetMonth(Number(e.target.value))}
                          data-testid="cancel-target-month-select"
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs font-medium"
                        >
                          {FULL_MONTH_NAMES.map((mName, idx) => (
                            <option key={mName} value={idx + 1}>
                              {mName} {year}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Daftar Pilihan Akad Pinjaman */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-700">
                        Akad Pinjaman Terpilih ({selectedLoanIdsForCancel.length} akad)
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedLoanIdsForCancel(
                              eligibleCancelRows
                                .slice(0, 20)
                                .map(
                                  (r) =>
                                    r.loanId ||
                                    r.id ||
                                    Object.values(r.months || {}).find((m) => m?.loanId)?.loanId ||
                                    ''
                                )
                                .filter(Boolean)
                            )
                          }
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                        >
                          Pilih Maks 20 Lunas
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedLoanIdsForCancel([])}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 font-medium cursor-pointer"
                        >
                          Kosongkan
                        </button>
                      </div>
                    </div>

                    {selectedLoanIdsForCancel.length > 20 && (
                      <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px]">
                        Terpilih {selectedLoanIdsForCancel.length} akad. Disarankan maksimal ~20 akad per batch Cancel Pembayaran.
                      </div>
                    )}

                    <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100 bg-slate-50/40">
                      {eligibleCancelRows.length === 0 ? (
                        <div className="p-4 text-center text-slate-500">
                          Tidak ada akad pinjaman dengan angsuran lunas pada tampilan saat ini.
                        </div>
                      ) : (
                        eligibleCancelRows.map((row) => {
                          const lid =
                            row.loanId ||
                            row.id ||
                            Object.values(row.months || {}).find((m) => m?.loanId)?.loanId ||
                            '';
                          if (!lid) return null;
                          const checked = selectedLoanIdsForCancel.includes(lid);
                          const typeCode = String(
                            row.loanTypeCode || row.loan_types?.code || 'REGULER'
                          )
                            .trim()
                            .toUpperCase();
                          return (
                            <label
                              key={lid}
                              className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-white cursor-pointer"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleSelectLoanForCancel(lid)}
                                  className="h-4 w-4 rounded border-slate-300 text-rose-600 accent-rose-600"
                                />
                                <div className="min-w-0">
                                  <div className="font-semibold text-slate-800 truncate">
                                    {row.anggota?.nama || row.nama}{' '}
                                    <span className="font-mono text-slate-500 font-normal">
                                      ({row.anggota?.nrp || row.nrp})
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                                    <span className="font-mono text-indigo-700">
                                      {row.loanNumber || row.loan_number || lid}
                                    </span>
                                    <span>•</span>
                                    <span className="font-mono">{typeCode}</span>
                                    <span>•</span>
                                    <span>
                                      {getRowPaidInstallmentsCount(row)} /{' '}
                                      {row.totalInstallmentsCount || row.tenor || 0} Bln
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <span className="font-mono font-semibold text-emerald-700 whitespace-nowrap">
                                Rp {Number(row.totalPaidAllTime || 0).toLocaleString('id-ID')}
                              </span>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Mode Audit & Alasan */}
                  <div className="space-y-3">
                    <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50/70 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cancelAuditMode}
                        onChange={(e) => setCancelAuditMode(e.target.checked)}
                        data-testid="cancel-audit-mode-checkbox"
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 accent-amber-600"
                      />
                      <div className="text-xs">
                        <div className="font-semibold text-slate-900">
                          Mode Audit / Histori Saja (Tanpa Kurangi Kas Brankas)
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          Aktifkan bila pembayaran awal dicatat tanpa mutasi arus kas atau hanya mengoreksi riwayat angsuran.
                        </p>
                      </div>
                    </label>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Catatan / Alasan Cancel Pembayaran (Opsional)
                      </label>
                      <input
                        type="text"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        placeholder="Contoh: Koreksi pemotongan gaji / salah input periode..."
                        data-testid="cancel-pembayaran-reason-input"
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-rose-500 outline-none"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => {
                        setShowCancelModal(false);
                        setCancelErrorMessage(null);
                      }}
                      className="px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={handleExecuteCancelPembayaran}
                      disabled={isCancellingBatch || selectedLoanIdsForCancel.length === 0}
                      data-testid="confirm-cancel-pembayaran-btn"
                      className="px-5 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isCancellingBatch ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Memproses Cancel Pembayaran...</span>
                        </>
                      ) : (
                        <>
                          <RotateCcw className="w-4 h-4" />
                          <span>Proses Cancel Pembayaran ({selectedLoanIdsForCancel.length})</span>
                        </>
                      )}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal Dialog Konfirmasi & Progress Pelunasan Massal s/d Bulan Tertentu */}
      {showCheckAllConfirmModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          data-testid="bulk-check-all-modal"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg max-h-[90vh] overflow-hidden flex flex-col">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <CheckSquare className={`w-5 h-5 ${isBulkChecking || isProcessingBulk ? 'animate-pulse' : ''}`} />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-900">
                      Pelunasan Massal Angsuran s/d Bulan Tertentu
                    </h3>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Tahun Fiskal {year}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Pilih bulan batas akhir pelunasan dan tinjau total nominal sebelum eksekusi
                  </p>
                </div>
              </div>
              {!(isBulkChecking || isProcessingBulk) && (
                <button
                  onClick={() => {
                    const hadSummary = bulkCheckSummary !== null;
                    setShowCheckAllConfirmModal(false);
                    setBulkCheckSummary(null);
                    if (hadSummary) {
                      fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
                    }
                  }}
                  data-testid="close-check-all-modal-btn"
                  className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Modal Body */}
            <div className="p-6 space-y-5 overflow-y-auto">
              {/* State 1: In Progress */}
              {(isBulkChecking || isProcessingBulk) && (
                <div className="space-y-4 py-2" data-testid="bulk-check-all-in-progress">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
                      <span>
                        Memproses {bulkCheckProgress.current} dari {bulkCheckProgress.total || 0} pinjaman...
                      </span>
                    </span>
                    <span className="text-emerald-700 font-bold">
                      {bulkCheckProgress.total > 0
                        ? Math.round((bulkCheckProgress.current / bulkCheckProgress.total) * 100)
                        : 0}
                      %
                    </span>
                  </div>

                  {/* Progress Bar Track */}
                  <div className="w-full bg-slate-100 rounded-full h-3.5 overflow-hidden p-0.5 border border-slate-200">
                    <div
                      className="bg-emerald-600 h-full rounded-full transition-all duration-300 ease-out"
                      style={{
                        width: `${
                          bulkCheckProgress.total > 0
                            ? Math.min(100, Math.round((bulkCheckProgress.current / bulkCheckProgress.total) * 100))
                            : 0
                        }%`,
                      }}
                    />
                  </div>

                  <div className="bg-slate-50 rounded-xl p-3 border border-slate-200/80 text-xs text-slate-600 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-500">Pinjaman Sedang Diproses:</span>
                      <span className="font-semibold text-slate-800" data-testid="bulk-check-all-current-member">
                        {bulkCheckProgress.currentMemberName || 'Menginisialisasi antrean...'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 italic text-center pt-1">
                      Mohon tidak menutup jendela atau merefresh halaman saat pemrosesan sedang berlangsung.
                    </p>
                  </div>
                </div>
              )}

              {/* State 2: Completed Result */}
              {!(isBulkChecking || isProcessingBulk) && bulkCheckSummary !== null && (
                <div className="py-2 text-center space-y-4" data-testid="bulk-check-all-result">
                  <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto shadow-inner">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-base font-bold text-slate-900">
                      Centang Massal Berhasil Diselesaikan!
                    </h4>
                    <p className="text-xs text-slate-500 mt-1">
                      Seluruh jadwal angsuran pinjaman s/d {FULL_MONTH_NAMES[targetEndMonth - 1]} {year} berhasil ditandai lunas.
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3 max-w-xs mx-auto text-left">
                    <div className="bg-emerald-50 rounded-xl p-3 border border-emerald-100 text-center">
                      <div className="text-[11px] text-emerald-600 font-semibold uppercase tracking-wider">
                        Berhasil
                      </div>
                      <div className="text-xl font-bold text-emerald-700 mt-0.5">
                        {bulkCheckSummary.totalSuccess}
                      </div>
                    </div>
                    <div className="bg-slate-50 rounded-xl p-3 border border-slate-200 text-center">
                      <div className="text-[11px] text-slate-500 font-semibold uppercase tracking-wider">
                        Gagal
                      </div>
                      <div className="text-xl font-bold text-slate-700 mt-0.5">
                        {bulkCheckSummary.totalFailed}
                      </div>
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      onClick={async () => {
                        setShowCheckAllConfirmModal(false);
                        setBulkCheckSummary(null);
                        await fetchLoanMatrixData(year, setLoading, setData, matrixFetchOptions);
                      }}
                      className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm rounded-xl shadow-xs transition-colors cursor-pointer"
                      data-testid="finish-check-all-btn"
                    >
                      Tutup &amp; Muat Ulang
                    </button>
                  </div>
                </div>
              )}

              {/* State 3: Confirmation Dialog with Month Grid & Dynamic Preview */}
              {!(isBulkChecking || isProcessingBulk) && bulkCheckSummary === null && (
                <div className="space-y-4">
                  {/* Grid 12 Bulan */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-2">
                      Pilih Bulan Batas Akhir Pelunasan (Tahun {year})
                    </label>
                    <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                      {MONTHS.map((mLabel, idx) => {
                        const monthNum = idx + 1;
                        const monthStat = bulkUnpaidStats.byMonth[monthNum];
                        const unpaidCount = monthStat?.unpaidCount ?? 0;
                        const paidCount = monthStat?.paidCount ?? 0;
                        const isMonthFullyPaid = unpaidCount === 0;
                        const isSelected = !isMonthFullyPaid && monthNum === targetEndMonth;
                        const isInRange =
                          !isMonthFullyPaid &&
                          monthNum < targetEndMonth &&
                          bulkUnpaidStats.firstUnpaidMonth !== null &&
                          monthNum >= bulkUnpaidStats.firstUnpaidMonth;

                        return (
                          <button
                            key={mLabel}
                            type="button"
                            disabled={isMonthFullyPaid}
                            onClick={() => {
                              if (!isMonthFullyPaid) setTargetEndMonth(monthNum);
                            }}
                            title={
                              isMonthFullyPaid
                                ? `Seluruh angsuran bulan ${FULL_MONTH_NAMES[monthNum - 1]} sudah lunas / tidak ada tagihan`
                                : `${FULL_MONTH_NAMES[monthNum - 1]} ${year}: ${unpaidCount} pos tagihan belum lunas`
                            }
                            data-testid={`bulk-month-btn-${monthNum}`}
                            className={`flex flex-col items-center justify-center py-1.5 px-1.5 rounded-lg text-xs border transition-colors ${
                              isMonthFullyPaid
                                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed opacity-75'
                                : isSelected
                                  ? 'bg-emerald-600 text-white border-emerald-600 font-bold shadow-xs cursor-pointer'
                                  : isInRange
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 font-semibold hover:bg-emerald-100/70 cursor-pointer'
                                    : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50 font-medium cursor-pointer'
                            }`}
                          >
                            <span>{mLabel}</span>
                            <span
                              className={`text-[10px] leading-tight mt-0.5 font-normal ${
                                isMonthFullyPaid
                                  ? 'text-slate-400'
                                  : isSelected
                                    ? 'text-emerald-100'
                                    : 'text-emerald-600/80'
                              }`}
                            >
                              {isMonthFullyPaid
                                ? paidCount > 0
                                  ? '✓ Lunas'
                                  : '0 pos'
                                : `${unpaidCount} pos`}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Ringkasan Pratinjau Dinamis */}
                  <div
                    className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs"
                    data-testid="bulk-preview-summary"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Rentang Periode</span>
                      <span className="font-semibold text-slate-800 text-right">
                        {FULL_MONTH_NAMES[effectiveStartMonth - 1]} {year} s/d {FULL_MONTH_NAMES[targetEndMonth - 1]} {year}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Anggota / Pos Angsuran</span>
                      <span className="font-semibold text-slate-800 text-right">
                        {bulkPreviewSummary.affectedMemberCount} Anggota ({bulkPreviewSummary.unpaidItems.length} Pos Angsuran)
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
                      <span className="font-semibold text-slate-700">
                        {bulkRecordCashFlow
                          ? 'Total Kas Masuk Akan Dicatat'
                          : 'Total Piutang Dilunasi (Histori / Audit)'}
                      </span>
                      <span className="text-sm font-bold text-emerald-700 tabular-nums">
                        Rp {bulkPreviewSummary.totalCollectibleAmount.toLocaleString('id-ID')}
                      </span>
                    </div>
                    {bulkDateMode === 'effective_period' && bulkPreviewSummary.monthlyBreakdown.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 space-y-1.5" data-testid="bulk-monthly-breakdown">
                        <div className="text-[11px] font-semibold text-slate-600">
                          Rincian Tanggal Efektif Pembukuan per Periode:
                        </div>
                        <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                          {bulkPreviewSummary.monthlyBreakdown.map(item => (
                            <div
                              key={item.month}
                              className="flex items-center justify-between gap-2 text-[11px] bg-white border border-slate-200/80 rounded-lg px-2.5 py-1"
                            >
                              <span className="text-slate-700 font-medium">
                                {item.label}{' '}
                                <span className="font-mono text-slate-500">({item.effectiveDate})</span>
                                {' • '}
                                {item.count} pos
                              </span>
                              <span className="font-semibold text-slate-800 tabular-nums">
                                Rp {item.amount.toLocaleString('id-ID')}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {bulkPreviewSummary.unpaidItems.length === 0 && (
                      <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1">
                        Tidak ada pos angsuran belum lunas pada rentang {FULL_MONTH_NAMES[effectiveStartMonth - 1]} {year} s/d {FULL_MONTH_NAMES[targetEndMonth - 1]} {year}.
                      </p>
                    )}
                  </div>

                  {/* Tanggal Efektif Pembukuan */}
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Tanggal Efektif Pembukuan
                    </label>
                    <label
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        bulkDateMode === 'effective_period'
                          ? 'border-emerald-500 bg-emerald-50/50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="bulkDateMode"
                        checked={bulkDateMode === 'effective_period'}
                        onChange={() => setBulkDateMode('effective_period')}
                        data-testid="bulk-date-mode-effective"
                        className="mt-0.5 h-4 w-4 text-emerald-600"
                      />
                      <div className="flex-1 text-xs">
                        <div className="font-semibold text-slate-900">
                          Sesuai Akhir Bulan Masing-Masing Periode (Disarankan)
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          Setiap angsuran dicatat menggunakan tanggal efektif akhir bulannya masing-masing (mis. {MONTHS[effectiveStartMonth - 1]}–{MONTHS[targetEndMonth - 1]} {year}:{' '}
                          <span className="font-mono">{getEffectivePeriodDateIso(year, effectiveStartMonth)}</span> s/d{' '}
                          <span className="font-mono">{getEffectivePeriodDateIso(year, targetEndMonth)}</span>).
                        </p>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        bulkDateMode === 'custom'
                          ? 'border-emerald-500 bg-emerald-50/50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="bulkDateMode"
                        checked={bulkDateMode === 'custom'}
                        onChange={() => setBulkDateMode('custom')}
                        data-testid="bulk-date-mode-custom"
                        className="mt-0.5 h-4 w-4 text-emerald-600"
                      />
                      <div className="flex-1 text-xs">
                        <div className="font-semibold text-slate-900">
                          Tanggal Tunggal Kustom
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          Seluruh angsuran terpilih dicatat pada satu tanggal pembukuan yang sama.
                        </p>
                      </div>
                    </label>

                    {bulkDateMode === 'custom' && (
                      <div className="pt-1">
                        <label
                          htmlFor="bulk-payment-date-input"
                          className="block text-xs font-semibold text-slate-700 mb-1.5"
                        >
                          Tanggal Pencatatan Mutasi Kas
                        </label>
                        <input
                          id="bulk-payment-date-input"
                          type="date"
                          value={bulkPaymentDate}
                          onChange={e => setBulkPaymentDate(e.target.value)}
                          data-testid="bulk-payment-date-input"
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
                        />
                      </div>
                    )}
                  </div>

                  {/* Mode Pencatatan Arus Kas */}
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-slate-700">
                      Mode Pencatatan Arus Kas
                    </label>
                    <label
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        bulkRecordCashFlow
                          ? 'border-emerald-500 bg-emerald-50/50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="bulkCashFlowMode"
                        checked={bulkRecordCashFlow === true}
                        onChange={() => setBulkRecordCashFlow(true)}
                        data-testid="bulk-cashflow-mode-record"
                        className="mt-0.5 h-4 w-4 text-emerald-600"
                      />
                      <div className="flex-1 text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <Wallet className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Catat ke Arus Kas (cash_flow) per Bulan Periode</span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          Melunasi angsuran dan menambahkan mutasi kas masuk ke laporan keuangan sesuai tanggal efektif masing-masing periode.
                        </p>
                      </div>
                    </label>

                    <label
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-colors ${
                        !bulkRecordCashFlow
                          ? 'border-amber-500 bg-amber-50/50'
                          : 'border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="radio"
                        name="bulkCashFlowMode"
                        checked={bulkRecordCashFlow === false}
                        onChange={() => setBulkRecordCashFlow(false)}
                        data-testid="bulk-cashflow-mode-audit"
                        className="mt-0.5 h-4 w-4 text-amber-600"
                      />
                      <div className="flex-1 text-xs">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          <Archive className="w-3.5 h-3.5 text-amber-600" />
                          <span>Tandai Lunas Histori / Audit Saja (Tanpa Tambah Kas Brankas)</span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          Menandai angsuran lunas dengan tanggal efektif periodenya tanpa menambah entri kas baru (bila kas periode lampau sudah masuk Saldo Awal Cut-Off).
                        </p>
                      </div>
                    </label>
                  </div>

                  <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <p className="leading-relaxed">
                      {bulkRecordCashFlow ? (
                        <>
                          Aksi ini akan melunasi pos angsuran terpilih, mencatat mutasi <strong>Kas Masuk</strong> secara otomatis ke laporan keuangan, dan menandai kontrak sebagai selesai apabila seluruh angsurannya telah lunas.
                        </>
                      ) : (
                        <>
                          Mode Histori / Audit hanya melunasi jadwal &amp; mutasi angsuran pinjaman tanpa menambahkan kas masuk baru ke brankas, dan menandai kontrak sebagai selesai apabila seluruh angsurannya telah lunas.
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setShowCheckAllConfirmModal(false)}
                      className="px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={handleBulkCheckAll}
                      disabled={bulkPreviewSummary.unpaidItems.length === 0 || isProcessingBulk || isBulkChecking}
                      className="px-5 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs transition-colors cursor-pointer flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                      data-testid="confirm-check-all-btn"
                    >
                      {isProcessingBulk || isBulkChecking ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Memproses centang massal...</span>
                        </>
                      ) : (
                        <>
                          <CheckSquare className="w-4 h-4" />
                          <span>
                            {bulkRecordCashFlow
                              ? `Eksekusi Pelunasan s/d ${FULL_MONTH_NAMES[targetEndMonth - 1]}`
                              : `Tandai Lunas Histori s/d ${FULL_MONTH_NAMES[targetEndMonth - 1]}`}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
    </AdminLayout>
  );
};

const LoanMatrixWithRouter: React.FC<LoanMatrixProps> = (props) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearchQuery = (
    searchParams.get('search') ||
    searchParams.get('loan') ||
    searchParams.get('loanNo') ||
    searchParams.get('nrp') ||
    ''
  ).trim();
  const urlTraceRef = (
    searchParams.get('traceRef') ||
    searchParams.get('ref') ||
    ''
  ).trim();
  const urlLoanNo = (searchParams.get('loanNo') || '').trim();
  const urlNrp = (searchParams.get('nrp') || '').trim();

  const rawTraceMonth = Number(searchParams.get('traceMonth'));
  const urlTraceMonth =
    Number.isInteger(rawTraceMonth) && rawTraceMonth >= 1 && rawTraceMonth <= 12
      ? rawTraceMonth
      : null;

  const rawTraceYear = Number(searchParams.get('traceYear'));
  const urlTraceYear =
    Number.isInteger(rawTraceYear) && rawTraceYear >= 2000 && rawTraceYear <= 2100
      ? rawTraceYear
      : null;

  const rawInstallmentNo = Number(searchParams.get('installmentNo'));
  const urlInstallmentNo =
    Number.isInteger(rawInstallmentNo) && rawInstallmentNo >= 1
      ? rawInstallmentNo
      : null;

  const rawTraceAmountStr = searchParams.get('traceAmount');
  const rawTraceAmount =
    rawTraceAmountStr !== null && rawTraceAmountStr.trim() !== ''
      ? Number(rawTraceAmountStr)
      : NaN;
  const urlTraceAmount =
    Number.isFinite(rawTraceAmount) && rawTraceAmount >= 0 ? rawTraceAmount : null;

  const urlTraceDate = (searchParams.get('traceDate') || '').trim();
  const urlTraceDesc = (searchParams.get('traceDesc') || '').trim();
  const urlTraceLoanType = (searchParams.get('traceLoanType') || '').trim();
  const urlTraceMemberName = (searchParams.get('traceMemberName') || '').trim();
  const urlTraceKind = (searchParams.get('traceKind') || '').trim();

  const handleClearUrlSearch = () => {
    const next = new URLSearchParams(searchParams);
    [
      'search',
      'loan',
      'traceRef',
      'ref',
      'loanNo',
      'nrp',
      'traceMonth',
      'traceYear',
      'installmentNo',
      'traceAmount',
      'traceDate',
      'traceDesc',
      'traceLoanType',
      'traceMemberName',
      'traceKind',
    ].forEach((key) => next.delete(key));
    setSearchParams(next, { replace: true });
  };

  return (
    <LoanMatrixContent
      {...props}
      urlSearchQuery={urlSearchQuery}
      urlTraceRef={urlTraceRef}
      urlLoanNo={urlLoanNo}
      urlNrp={urlNrp}
      urlTraceMonth={urlTraceMonth}
      urlTraceYear={urlTraceYear}
      urlInstallmentNo={urlInstallmentNo}
      urlTraceAmount={urlTraceAmount}
      urlTraceDate={urlTraceDate}
      urlTraceDesc={urlTraceDesc}
      urlTraceLoanType={urlTraceLoanType}
      urlTraceMemberName={urlTraceMemberName}
      urlTraceKind={urlTraceKind}
      onClearUrlSearch={handleClearUrlSearch}
    />
  );
};

export const LoanMatrix: React.FC<LoanMatrixProps> = (props) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <LoanMatrixWithRouter {...props} />;
  }
  return <LoanMatrixContent {...props} />;
};
