import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Banknote,
  BookCheck,
  CalendarCheck2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock,
  FileSpreadsheet,
  FileText,
  Landmark,
  Lock,
  PiggyBank,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Unlock,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import {
  DataOriginScope,
  DataOriginValue,
} from '../../components/common/DataOriginScope';
import type { DataOrigin } from '../../utils/dataOrigin';
import {
  buildYearEndArchiveStamp,
  loadYearEndArchiveWithCache,
} from '../../utils/closingArchiveCache';
import InfoTooltip from '../../components/ui/InfoTooltip';
import { useFeedback } from '../../context/FeedbackContext';
import { getAnggota } from '../../services/memberService';
import { getKoperasiProfile, type KoperasiProfile } from '../../services/settingsService';
import { formatTanggalLahirWithAge } from '../../utils/dateUtils';
import {
  buildSatkerOptions,
  matchesSatkerFilter,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../../utils/satkerHelper';
import {
  claimAccruedExMemberShu,
  computeYearEndPreview,
  createDefaultRatSettings,
  executeYearEndClosing,
  getAnnualShuLiquidityBreakdown,
  getFiscalYearClosingsHistory,
  getOrInitYearEndSettings,
  getPriorYearAdjustments,
  loadSyncedRatPreview,
  recalculatePreviewWithSettings,
  recordPriorYearAdjustment,
  saveYearEndSettings,
  validateRatSettings,
  type AnnualShuLiquidityBreakdown,
  type ExMemberUnclaimedShuMode,
  type FiscalYearClosingRecord,
  type MemberShuPreviewRow,
  type PriorYearAdjustmentDirection,
  type PriorYearAdjustmentRecord,
  type PriorYearAdjustmentTarget,
  type RatShuSettings,
  type ShuDistributionBasis,
  type ShuPayoutMethod,
  type YearEndClosingPreview,
} from '../../services/yearEndClosingService';
import { exportYearEndRatBeritaAcaraPdf } from '../../utils/yearEndClosingPdfExporter';
import {
  buildSnapshotFromClosingRecord,
  calculateMonthlySnapshot,
  getMonthNameId,
  getMonthlyClosingsByYear,
  getMonthlyMemberSummaries,
  MONTH_NAMES_ID,
  toMonthlyMemberSummaryRow,
  type MonthlyClosingRecord,
  type MonthlyClosingSnapshot,
} from '../../services/monthlyClosingService';
import { exportMonthlyClosingPdf } from '../../utils/monthlyClosingPdfExporter';
import {
  exportMemberShuExcel,
  exportMemberShuPdf,
} from '../../utils/shuDistributionExporter';
import { getActiveStoreCreditByMember } from '../../services/storeCreditLedgerService';

/**
 * Mengekspor PDF Berita Acara Rekapitulasi Bulanan untuk baris arsip tertentu
 * lengkap dengan lampiran daftar anggota (Halaman 2+) dari monthly_member_summaries.
 */
export async function exportMonthlyArchiveRowPdf(
  rec: MonthlyClosingRecord,
  profileOverride?: Partial<KoperasiProfile>
) {
  const needLiveSnapshot = rec.ytd_revenue === undefined;
  const [profile, archivedRows, liveSnapshot] = await Promise.all([
    profileOverride !== undefined
      ? Promise.resolve(profileOverride)
      : getKoperasiProfile().catch(() => undefined),
    getMonthlyMemberSummaries(rec.fiscal_year, rec.period_month).catch(() => []),
    needLiveSnapshot
      ? calculateMonthlySnapshot(rec.fiscal_year, rec.period_month)
      : Promise.resolve(null),
  ]);

  const archivedMemberSummaries = archivedRows.map(toMonthlyMemberSummaryRow);
  if (archivedMemberSummaries.length > 0 && rec.ytd_revenue !== undefined) {
    const pdfSnapshot = buildSnapshotFromClosingRecord(rec, archivedMemberSummaries);
    return exportMonthlyClosingPdf({
      snapshot: pdfSnapshot,
      record: rec,
      memberSummaries: archivedMemberSummaries,
      profile: profileOverride ?? profile,
      autoSave: true,
    });
  }

  const snapshot =
    liveSnapshot ?? (await calculateMonthlySnapshot(rec.fiscal_year, rec.period_month));
  const memberSummaries =
    archivedMemberSummaries.length > 0
      ? archivedMemberSummaries
      : snapshot.memberSummaries ?? [];

  return exportMonthlyClosingPdf({
    snapshot,
    record: rec,
    memberSummaries,
    profile: profileOverride ?? profile,
    autoSave: true,
  });
}

export interface TutupBukuProps {
  initialFiscalYear?: number;
  initialSettings?: RatShuSettings | null;
  initialPreview?: YearEndClosingPreview | null;
  initialLiquidityBreakdown?: AnnualShuLiquidityBreakdown | null;
  initialClosingsHistory?: FiscalYearClosingRecord[];
  initialMonthlyArchives?: MonthlyClosingRecord[];
  initialActiveStoreCreditByMember?: Record<string, number>;
  initialExMemberUnclaimedShuMode?: ExMemberUnclaimedShuMode;
  initialConfirmModalOpen?: boolean;
  initialNotes?: string;
  initialPreviewOrigin?: DataOrigin;
  initialMembersOrigin?: DataOrigin;
  initialSyncTimestamp?: string | null;
}

type MemberStatusFilter = 'ALL' | 'ACTIVE' | 'EX_MEMBER';

interface EnrichedMemberShuRow extends MemberShuPreviewRow {
  _isExMember: boolean;
}

const SHORT_MONTH_NAMES_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des',
] as const;

function formatExMemberExitBadge(settlementDate?: string | null): string {
  if (!settlementDate) return 'Keluar — Hak SHU Disisihkan';
  const isoMatch = String(settlementDate).trim().match(/^\d{4}-(\d{2})-\d{2}/);
  let monthIdx = -1;
  if (isoMatch) {
    monthIdx = Number(isoMatch[1]) - 1;
  } else {
    const parsed = new Date(settlementDate);
    if (!Number.isNaN(parsed.getTime())) {
      monthIdx = parsed.getMonth();
    }
  }
  const shortMonth =
    monthIdx >= 0 && monthIdx < SHORT_MONTH_NAMES_ID.length
      ? SHORT_MONTH_NAMES_ID[monthIdx]
      : '';
  return shortMonth
    ? `Keluar ${shortMonth} — Hak SHU Disisihkan`
    : 'Keluar — Hak SHU Disisihkan';
}

const formatRp = (n: number): string =>
  'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

const formatDateId = (raw?: string | null): string => {
  if (!raw) return '-';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatSyncTimeHHmm = (raw?: string | null): string | null => {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
};

function getAvailableFiscalYears(
  selectedYear: number,
  history: FiscalYearClosingRecord[]
): number[] {
  const nowYear = new Date().getFullYear();
  const years = new Set<number>([
    nowYear - 1,
    nowYear,
    nowYear + 1,
    selectedYear,
  ]);
  for (const h of history) {
    if (Number.isFinite(h.fiscal_year)) {
      years.add(h.fiscal_year);
    }
  }
  return Array.from(years).sort((a, b) => b - a);
}

export default function TutupBuku({
  initialFiscalYear,
  initialSettings = null,
  initialPreview = null,
  initialLiquidityBreakdown = null,
  initialClosingsHistory = [],
  initialMonthlyArchives = [],
  initialActiveStoreCreditByMember,
  initialExMemberUnclaimedShuMode = 'CASH_PAYOUT',
  initialConfirmModalOpen = false,
  initialNotes = '',
  initialPreviewOrigin,
  initialMembersOrigin,
  initialSyncTimestamp = null,
}: TutupBukuProps = {}) {
  const { showToast, showConfirm } = useFeedback();
  const inRouter = useInRouterContext();
  const defaultYear = initialFiscalYear ?? new Date().getFullYear();

  const [fiscalYear, setFiscalYear] = useState<number>(defaultYear);
  const [settings, setSettings] = useState<RatShuSettings>(
    initialSettings ?? createDefaultRatSettings(defaultYear)
  );
  const [rawPreview, setRawPreview] = useState<YearEndClosingPreview | null>(
    initialPreview
  );
  const [liquidityBreakdown, setLiquidityBreakdown] =
    useState<AnnualShuLiquidityBreakdown | null>(initialLiquidityBreakdown);
  const [activeBonByMember, setActiveBonByMember] = useState<Record<string, number>>(
    initialActiveStoreCreditByMember ?? {}
  );
  const [offsetBonFromShu, setOffsetBonFromShu] = useState<boolean>(true);
  const [exMemberUnclaimedShuMode, setExMemberUnclaimedShuMode] =
    useState<ExMemberUnclaimedShuMode>(initialExMemberUnclaimedShuMode);
  const [memberStatusFilter, setMemberStatusFilter] = useState<MemberStatusFilter>('ALL');
  const [claimingMemberId, setClaimingMemberId] = useState<string | null>(null);
  const [closingsHistory, setClosingsHistory] = useState<FiscalYearClosingRecord[]>(
    initialClosingsHistory
  );
  const [monthlyArchives, setMonthlyArchives] = useState<MonthlyClosingRecord[]>(
    initialMonthlyArchives
  );
  const [isLoadingArchives, setIsLoadingArchives] = useState<boolean>(false);
  const [printingArchiveMonth, setPrintingArchiveMonth] = useState<number | null>(null);
  const [exportingShuExcel, setExportingShuExcel] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(!initialPreview);
  const [savingSettings, setSavingSettings] = useState<boolean>(false);
  const [executing, setExecuting] = useState<boolean>(false);
  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState<boolean>(
    initialConfirmModalOpen
  );
  const [confirmClosingPhrase, setConfirmClosingPhrase] = useState<string>('');
  const [closingNotes, setClosingNotes] = useState<string>(initialNotes);
  const [memberSearch, setMemberSearch] = useState<string>('');
  const [selectedShuSatker, setSelectedShuSatker] = useState<string>(SATKER_ALL);
  const [shuCurrentPage, setShuCurrentPage] = useState<number>(1);
  const [shuPageSize, setShuPageSize] = useState<number>(25);
  const [koperasiProfile, setKoperasiProfile] = useState<Partial<KoperasiProfile> | undefined>(
    undefined
  );
  const [priorAdjustments, setPriorAdjustments] = useState<PriorYearAdjustmentRecord[]>([]);
  const [adjModalOpen, setAdjModalOpen] = useState<boolean>(false);
  const [adjTarget, setAdjTarget] = useState<PriorYearAdjustmentTarget>('CASH_VAULT');
  const [adjDirection, setAdjDirection] = useState<PriorYearAdjustmentDirection>('INCREASE');
  const [adjMemberId, setAdjMemberId] = useState<string>('');
  const [adjMemberSearch, setAdjMemberSearch] = useState<string>('');
  const [adjDepositTypeCode, setAdjDepositTypeCode] = useState<string>('POKOK');
  const [adjAmount, setAdjAmount] = useState<string>('');
  const [adjReferenceNo, setAdjReferenceNo] = useState<string>('');
  const [adjReason, setAdjReason] = useState<string>('');
  const [savingAdj, setSavingAdj] = useState<boolean>(false);
  const [memberOptions, setMemberOptions] = useState<Array<{ id: string; nrp: string; nama: string }>>([]);

  const [pageDataOrigin, setPageDataOrigin] = useState<DataOrigin>(
    initialPreviewOrigin ?? 'D1_LIVE'
  );
  const [membersDataOrigin, setMembersDataOrigin] = useState<DataOrigin>(
    initialMembersOrigin ?? 'INDEXEDDB_CACHE'
  );
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(
    initialSyncTimestamp ?? null
  );
  const exMemberUnclaimedShuModeRef = useRef<ExMemberUnclaimedShuMode>(exMemberUnclaimedShuMode);
  exMemberUnclaimedShuModeRef.current = exMemberUnclaimedShuMode;

  const loadYearData = useCallback(
    async (targetYear: number, options?: { forceRefresh?: boolean }) => {
      setLoading(true);
      setIsLoadingArchives(true);
      try {
        const forceRefresh = Boolean(options?.forceRefresh);
        const archivesPromise = getMonthlyClosingsByYear(targetYear);
        const profilePromise = getKoperasiProfile().catch(() => undefined);
        const [loadedSettings, history, loadedProfile] = await Promise.all([
          getOrInitYearEndSettings(targetYear),
          getFiscalYearClosingsHistory(),
          profilePromise,
        ]);

        const closedRecord =
          history.find((c) => c.fiscal_year === targetYear && c.status === 'CLOSED') ?? null;

        let preview: YearEndClosingPreview;
        let resolvedOrigin: DataOrigin = 'D1_LIVE';
        let resolvedMembersOrigin: DataOrigin = 'INDEXEDDB_CACHE';
        let resolvedSyncedAt: string = new Date().toISOString();
        let loadedAdjustments: PriorYearAdjustmentRecord[] = [];

        if (closedRecord) {
          // RAT-2: Tahun buku CLOSED -> gunakan stamp-validated IndexedDB archive cache (0 reads shu_member_distributions)
          loadedAdjustments = await getPriorYearAdjustments(targetYear).catch(() => []);
          const expectedStamp = buildYearEndArchiveStamp({
            closing: closedRecord as any,
            adjustmentsCount: loadedAdjustments.length,
            latestAdjustmentAt: loadedAdjustments[0]?.created_at ?? null,
          });
          const cachedRes = await loadYearEndArchiveWithCache<
            YearEndClosingPreview,
            PriorYearAdjustmentRecord
          >({
            fiscalYear: targetYear,
            expectedStamp,
            forceRefresh,
            fetcher: async () => ({
              preview: await computeYearEndPreview(targetYear, loadedSettings),
              adjustments: loadedAdjustments,
            }),
          });
          preview = cachedRes.preview;
          resolvedOrigin = cachedRes.origin;
          resolvedMembersOrigin = cachedRes.origin;
        } else {
          // RAT-1: Tahun berjalan -> 3-stage cache + hidrasi 894 anggota lokal
          const ratRes = await loadSyncedRatPreview(targetYear, {
            settingsInput: loadedSettings,
            exMemberUnclaimedShuMode: exMemberUnclaimedShuModeRef.current,
            forceRefresh,
          });
          preview = ratRes.preview;
          resolvedOrigin = ratRes.previewOrigin;
          resolvedMembersOrigin = ratRes.membersOrigin;
          resolvedSyncedAt = ratRes.syncedAt;
        }

        const [archives, loadedActiveBon] = await Promise.all([
          archivesPromise,
          preview.activeStoreCreditByMember !== undefined
            ? Promise.resolve(preview.activeStoreCreditByMember)
            : getActiveStoreCreditByMember(`${targetYear}-12-31`).catch(() => ({})),
        ]);

        const derivedLiquidity: AnnualShuLiquidityBreakdown = preview.liquidity ?? {
          fiscalYear: targetYear,
          unpaidStoreCreditBalance: preview.unpaidStoreCreditBalance ?? 0,
          deferredStoreCreditMargin: preview.deferredStoreCreditMargin ?? 0,
          activeStoreCreditCount: preview.activeStoreCreditCount ?? 0,
          activeDebtorCount: preview.activeDebtorCount ?? 0,
        };

        if (preview.isClosed && preview.closingRecord) {
          const rec = preview.closingRecord;
          setSettings({
            ...loadedSettings,
            fiscal_year: targetYear,
            reserve_fund_pct: rec.reserve_fund_pct ?? loadedSettings.reserve_fund_pct,
            member_shu_pct: rec.member_shu_pct ?? loadedSettings.member_shu_pct,
            other_fund_pct: rec.other_fund_pct ?? loadedSettings.other_fund_pct,
            member_business_pct: rec.member_business_pct ?? loadedSettings.member_business_pct,
            member_capital_pct: rec.member_capital_pct ?? loadedSettings.member_capital_pct,
            payout_method: rec.payout_method ?? loadedSettings.payout_method,
            target_deposit_type_code:
              rec.target_deposit_type_code ?? loadedSettings.target_deposit_type_code,
          });
          const hasAccrued =
            (preview.shuAccruedPayable ?? rec.shu_accrued_payable ?? 0) > 0 ||
            preview.memberRows.some(
              (r) =>
                String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE' ||
                r.exMemberPayoutMode === 'ACCRUED_PAYABLE'
            );
          setExMemberUnclaimedShuMode(hasAccrued ? 'ACCRUED_PAYABLE' : 'CASH_PAYOUT');
        } else {
          setSettings(loadedSettings);
        }

        if (loadedProfile) {
          setKoperasiProfile(loadedProfile);
        }
        setPageDataOrigin(resolvedOrigin);
        setMembersDataOrigin(resolvedMembersOrigin);
        setLastSyncedAt(resolvedSyncedAt);
        setRawPreview(preview);
        setLiquidityBreakdown(derivedLiquidity);
        setActiveBonByMember(loadedActiveBon || {});
        setClosingsHistory(history);
        setMonthlyArchives(archives);
        setPriorAdjustments(loadedAdjustments);
      } catch (err: any) {
        console.error('Gagal memuat pratinjau tutup buku:', err);
        showToast(err?.message || 'Gagal memuat data tutup buku akhir tahun.', 'error');
      } finally {
        setLoading(false);
        setIsLoadingArchives(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (initialPreview && fiscalYear === defaultYear) {
      return;
    }
    loadYearData(fiscalYear);
  }, [fiscalYear, initialPreview, defaultYear, loadYearData]);

  const effectiveDeferredMargin = useMemo(() => {
    return Math.max(
      0,
      Math.round(
        liquidityBreakdown?.deferredStoreCreditMargin ??
          rawPreview?.deferredStoreCreditMargin ??
          0
      )
    );
  }, [liquidityBreakdown, rawPreview]);

  const effectiveUnpaidStoreCreditBalance = useMemo(() => {
    return Math.max(
      0,
      Math.round(
        liquidityBreakdown?.unpaidStoreCreditBalance ??
          rawPreview?.unpaidStoreCreditBalance ??
          0
      )
    );
  }, [liquidityBreakdown, rawPreview]);

  const effectiveActiveStoreCreditCount =
    liquidityBreakdown?.activeStoreCreditCount ?? rawPreview?.activeStoreCreditCount ?? 0;
  const effectiveActiveDebtorCount =
    liquidityBreakdown?.activeDebtorCount ?? rawPreview?.activeDebtorCount ?? 0;

  const preview = useMemo(() => {
    if (!rawPreview) return null;
    const enrichedPreview: YearEndClosingPreview = {
      ...rawPreview,
      deferredStoreCreditMargin: effectiveDeferredMargin,
      unpaidStoreCreditBalance: effectiveUnpaidStoreCreditBalance,
      activeStoreCreditCount: effectiveActiveStoreCreditCount,
      activeDebtorCount: effectiveActiveDebtorCount,
    };
    if (enrichedPreview.isClosed) return enrichedPreview;
    return recalculatePreviewWithSettings(enrichedPreview, settings, {
      exMemberUnclaimedShuMode,
    });
  }, [
    rawPreview,
    settings,
    exMemberUnclaimedShuMode,
    effectiveDeferredMargin,
    effectiveUnpaidStoreCreditBalance,
    effectiveActiveStoreCreditCount,
    effectiveActiveDebtorCount,
  ]);

  const realizedCashShu = useMemo(() => {
    return Math.max(0, Math.round((preview?.netShuAmount ?? 0) - effectiveDeferredMargin));
  }, [preview?.netShuAmount, effectiveDeferredMargin]);

  const distributionBasis: ShuDistributionBasis =
    settings.shu_distribution_basis === 'REALIZED_CASH' ? 'REALIZED_CASH' : 'ACCRUAL';

  const validation = useMemo(() => validateRatSettings(settings), [settings]);
  const isClosed = Boolean(preview?.isClosed);
  const availableYears = useMemo(
    () => getAvailableFiscalYears(fiscalYear, closingsHistory),
    [fiscalYear, closingsHistory]
  );

  const shuSatkerOptions = useMemo(
    () => buildSatkerOptions(preview?.memberRows ?? []),
    [preview?.memberRows]
  );

  const enrichedMemberRows: EnrichedMemberShuRow[] = useMemo(() => {
    const rows = preview?.memberRows ?? [];
    return rows.map((r) => {
      const grossShu = Math.max(0, Math.round(Number(r.totalShuReceived) || 0));
      const isExMember = Boolean(
        r.isExMember ||
          r.settlementId ||
          r.memberStatus === 'RESIGNED' ||
          r.memberStatus === 'RESIGNED_DEBT'
      );

      if (isExMember) {
        const activeSisaKliring = Math.max(0, Math.round(Number(r.activeSisaKliring ?? 0)));
        const sisaKliringDeduction = Math.max(
          0,
          Math.round(
            Number(
              r.sisaKliringDeduction ??
                (!isClosed && activeSisaKliring > 0 ? Math.min(grossShu, activeSisaKliring) : 0)
            )
          )
        );
        const remainingSisaKliringAfterShu = Math.max(
          0,
          Math.round(
            Number(
              r.remainingSisaKliringAfterShu ??
                Math.max(0, activeSisaKliring - sisaKliringDeduction)
            )
          )
        );
        const netShuPayable = Math.max(
          0,
          Math.round(Number(r.netShuPayable ?? grossShu - sisaKliringDeduction))
        );
        const exMemberPayoutMode = isClosed
          ? r.exMemberPayoutMode ??
            (String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE'
              ? 'ACCRUED_PAYABLE'
              : sisaKliringDeduction > 0 && netShuPayable === 0
                ? 'OFFSET_TO_DEBT'
                : 'CASH_PAYOUT')
          : sisaKliringDeduction > 0 && netShuPayable === 0
            ? 'OFFSET_TO_DEBT'
            : exMemberUnclaimedShuMode;

        return {
          ...r,
          _isExMember: true,
          isExMember: true,
          memberStatus:
            r.memberStatus ?? (activeSisaKliring > 0 ? 'RESIGNED_DEBT' : 'RESIGNED'),
          remainingStoreCredit: 0,
          bonDeduction: 0,
          remainingBonAfterShu: 0,
          activeSisaKliring,
          sisaKliringDeduction,
          remainingSisaKliringAfterShu,
          netShuPayable,
          exMemberPayoutMode,
        };
      }

      if (isClosed && (r.bonDeduction !== undefined || r.netShuPayable !== undefined)) {
        const remainingStoreCredit = Math.max(0, Math.round(Number(r.remainingStoreCredit ?? 0)));
        const bonDeduction = Math.max(0, Math.round(Number(r.bonDeduction ?? 0)));
        const netShuPayable = Math.max(0, Math.round(Number(r.netShuPayable ?? grossShu - bonDeduction)));
        const remainingBonAfterShu = Math.max(
          0,
          Math.round(Number(r.remainingBonAfterShu ?? remainingStoreCredit - bonDeduction))
        );
        return {
          ...r,
          _isExMember: false,
          remainingStoreCredit,
          bonDeduction,
          netShuPayable,
          remainingBonAfterShu,
          sisaKliringDeduction: 0,
          remainingSisaKliringAfterShu: 0,
        };
      }
      const remainingStoreCredit = Math.max(
        0,
        Math.round(Number(activeBonByMember?.[r.memberId] ?? r.remainingStoreCredit ?? 0))
      );
      const bonDeduction = !isClosed && offsetBonFromShu
        ? Math.min(grossShu, remainingStoreCredit)
        : 0;
      const netShuPayable = Math.max(0, grossShu - bonDeduction);
      const remainingBonAfterShu = Math.max(0, remainingStoreCredit - bonDeduction);
      return {
        ...r,
        _isExMember: false,
        remainingStoreCredit,
        bonDeduction,
        netShuPayable,
        remainingBonAfterShu,
        sisaKliringDeduction: 0,
        remainingSisaKliringAfterShu: 0,
      };
    });
  }, [preview?.memberRows, activeBonByMember, offsetBonFromShu, exMemberUnclaimedShuMode, isClosed]);

  const exMemberSummary = useMemo(() => {
    let activeMemberCount = 0;
    let exMemberCount = 0;
    let exMemberResignedDebtCount = 0;
    let exMemberGrossShu = 0;
    let totalSisaKliringOffset = 0;
    let sisaKliringAffectedCount = 0;
    let exMemberNetShuTotal = 0;
    let activeNetShuTotal = 0;
    let closedAccruedCount = 0;
    let closedAccruedAmount = 0;

    for (const r of enrichedMemberRows) {
      const gross = Math.max(0, Math.round(Number(r.totalShuReceived) || 0));
      const net = Math.max(0, Math.round(Number(r.netShuPayable ?? gross) || 0));
      if (!r._isExMember) {
        activeMemberCount += 1;
        activeNetShuTotal += net;
        continue;
      }

      exMemberCount += 1;
      exMemberGrossShu += gross;
      const skDed = Math.max(0, Math.round(Number(r.sisaKliringDeduction ?? 0)));
      const activeSk = Math.max(0, Math.round(Number(r.activeSisaKliring ?? 0)));
      if (r.memberStatus === 'RESIGNED_DEBT' || activeSk > 0 || skDed > 0) {
        exMemberResignedDebtCount += 1;
      }
      if (skDed > 0) {
        sisaKliringAffectedCount += 1;
      }
      totalSisaKliringOffset += skDed;
      exMemberNetShuTotal += net;

      if (String(r.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE') {
        closedAccruedCount += 1;
        closedAccruedAmount += net;
      }
    }

    const exMemberCashOut = isClosed
      ? exMemberRowsTotalCashOut(enrichedMemberRows)
      : exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
        ? 0
        : exMemberNetShuTotal;
    const exMemberAccruedPayable = isClosed
      ? Math.max(
          0,
          Math.round(
            Number(
              preview?.shuAccruedPayable ??
                preview?.closingRecord?.shu_accrued_payable ??
                closedAccruedAmount
            )
          )
        )
      : exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
        ? exMemberNetShuTotal
        : 0;

    return {
      activeMemberCount,
      exMemberCount,
      exMemberResignedDebtCount,
      exMemberGrossShu,
      totalSisaKliringOffset,
      sisaKliringAffectedCount,
      exMemberNetShuTotal,
      activeNetShuTotal,
      exMemberCashOut,
      exMemberAccruedPayable,
      closedAccruedCount,
    };
  }, [enrichedMemberRows, exMemberUnclaimedShuMode, isClosed, preview?.shuAccruedPayable, preview?.closingRecord?.shu_accrued_payable]);

  function exMemberRowsTotalCashOut(rows: EnrichedMemberShuRow[]): number {
    return rows
      .filter(
        (r) =>
          r._isExMember &&
          String(r.payoutStatus || '').toUpperCase() !== 'ACCRUED_PAYABLE' &&
          r.exMemberPayoutMode !== 'ACCRUED_PAYABLE'
      )
      .reduce((s, r) => s + Math.max(0, Math.round(Number(r.netShuPayable ?? r.totalShuReceived))), 0);
  }

  const bonOffsetSummary = useMemo(() => {
    let totalGrossShu = 0;
    let totalBonOffset = 0;
    let totalNetCashShuOut = 0;
    let affectedMemberCount = 0;
    let debtorMemberCount = 0;
    let totalActiveStoreCredit = 0;

    for (const r of enrichedMemberRows) {
      const gross = Math.max(0, Math.round(Number(r.totalShuReceived) || 0));
      const bon = Math.max(0, Math.round(Number(r.bonDeduction) || 0));
      const net = Math.max(0, Math.round(Number(r.netShuPayable ?? gross) || 0));
      const rem = Math.max(0, Math.round(Number(r.remainingStoreCredit) || 0));

      totalGrossShu += gross;
      totalBonOffset += bon;
      totalNetCashShuOut += net;
      totalActiveStoreCredit += rem;
      if (bon > 0) affectedMemberCount += 1;
      if (rem > 0) debtorMemberCount += 1;
    }

    return {
      totalGrossShu,
      totalBonOffset,
      totalNetCashShuOut,
      affectedMemberCount,
      debtorMemberCount,
      totalActiveStoreCredit,
    };
  }, [enrichedMemberRows]);

  const effectiveNetShuCashOut = useMemo(() => {
    if (!preview) return 0;
    if (exMemberSummary.exMemberCount === 0) {
      if (settings.payout_method !== 'CASH_PAYOUT') return 0;
      return Math.max(0, preview.memberShuTotal - bonOffsetSummary.totalBonOffset);
    }
    if (settings.payout_method === 'CASH_PAYOUT') {
      return exMemberSummary.activeNetShuTotal + exMemberSummary.exMemberCashOut;
    }
    return exMemberSummary.exMemberCashOut;
  }, [preview, settings.payout_method, bonOffsetSummary.totalBonOffset, exMemberSummary]);

  const effectivePostShuCashBalance = useMemo(() => {
    if (!preview) return 0;
    if (isClosed) return preview.postShuCashBalance;
    if (exMemberSummary.exMemberCount === 0 && settings.payout_method !== 'CASH_PAYOUT') {
      return preview.closingCashBalance;
    }
    return preview.closingCashBalance - effectiveNetShuCashOut;
  }, [preview, isClosed, settings.payout_method, effectiveNetShuCashOut, exMemberSummary.exMemberCount]);

  const effectivePostShuMemberSavings = useMemo(() => {
    if (!preview) return 0;
    if (isClosed) return preview.postShuMemberSavings;
    if (settings.payout_method !== 'CREDIT_SAVINGS') return preview.closingMemberSavings;
    if (exMemberSummary.exMemberCount === 0) {
      return preview.closingMemberSavings + bonOffsetSummary.totalNetCashShuOut;
    }
    return preview.closingMemberSavings + exMemberSummary.activeNetShuTotal;
  }, [preview, isClosed, settings.payout_method, bonOffsetSummary.totalNetCashShuOut, exMemberSummary]);

  const showBonOffsetColumns =
    (!isClosed && offsetBonFromShu && bonOffsetSummary.debtorMemberCount > 0) ||
    bonOffsetSummary.totalBonOffset > 0;
  const showSisaKliringColumn =
    exMemberSummary.totalSisaKliringOffset > 0 || exMemberSummary.exMemberResignedDebtCount > 0;
  const showExMemberStatusColumn = exMemberSummary.exMemberCount > 0;
  const showGrossAndNetColumns = showBonOffsetColumns || showSisaKliringColumn;

  const filteredMemberRows = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    return enrichedMemberRows.filter((r) => {
      if (memberStatusFilter === 'ACTIVE' && r._isExMember) {
        return false;
      }
      if (memberStatusFilter === 'EX_MEMBER' && !r._isExMember) {
        return false;
      }
      if (!matchesSatkerFilter(r.satker, selectedShuSatker)) {
        return false;
      }
      if (!q) return true;
      return (
        String(r.nomor_referensi || '').toLowerCase().includes(q) ||
        String(r.nrp || '').toLowerCase().includes(q) ||
        String(r.nama || '').toLowerCase().includes(q) ||
        String(r.satker || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedMemberRows, memberSearch, selectedShuSatker, memberStatusFilter]);

  useEffect(() => {
    setShuCurrentPage(1);
  }, [memberSearch, selectedShuSatker, memberStatusFilter, shuPageSize, fiscalYear]);

  const shuTotalPages = Math.max(1, Math.ceil(filteredMemberRows.length / shuPageSize));
  const safeShuPage = Math.min(shuCurrentPage, shuTotalPages);
  const shuStartIdx =
    filteredMemberRows.length === 0 ? 0 : (safeShuPage - 1) * shuPageSize + 1;
  const shuEndIdx = Math.min(filteredMemberRows.length, safeShuPage * shuPageSize);

  const paginatedMemberRows = useMemo(() => {
    const start = (safeShuPage - 1) * shuPageSize;
    return filteredMemberRows.slice(start, start + shuPageSize);
  }, [filteredMemberRows, safeShuPage, shuPageSize]);

  const shuPageNumbers = useMemo(() => {
    const maxButtons = 5;
    if (shuTotalPages <= maxButtons) {
      return Array.from({ length: shuTotalPages }, (_, i) => i + 1);
    }
    const half = Math.floor(maxButtons / 2);
    let startPage = Math.max(1, safeShuPage - half);
    const endPage = Math.min(shuTotalPages, startPage + maxButtons - 1);
    if (endPage - startPage + 1 < maxButtons) {
      startPage = Math.max(1, endPage - maxButtons + 1);
    }
    return Array.from({ length: endPage - startPage + 1 }, (_, i) => startPage + i);
  }, [shuTotalPages, safeShuPage]);

  const filteredTotals = useMemo(() => {
    return filteredMemberRows.reduce(
      (acc, r) => ({
        savings: acc.savings + r.totalSavingsContribution,
        transactions: acc.transactions + r.totalTransactionContribution,
        jasaModal: acc.jasaModal + r.jasaModalAmount,
        jasaUsaha: acc.jasaUsaha + r.jasaUsahaAmount,
        totalShu: acc.totalShu + r.totalShuReceived,
        bonDeduction: acc.bonDeduction + (r.bonDeduction ?? 0),
        sisaKliringDeduction: acc.sisaKliringDeduction + (r.sisaKliringDeduction ?? 0),
        netShuPayable: acc.netShuPayable + (r.netShuPayable ?? r.totalShuReceived),
      }),
      {
        savings: 0,
        transactions: 0,
        jasaModal: 0,
        jasaUsaha: 0,
        totalShu: 0,
        bonDeduction: 0,
        sisaKliringDeduction: 0,
        netShuPayable: 0,
      }
    );
  }, [filteredMemberRows]);

  const monthlyArchiveMap = useMemo(() => {
    const map = new Map<number, MonthlyClosingRecord>();
    for (const item of monthlyArchives) {
      map.set(item.period_month, item);
    }
    return map;
  }, [monthlyArchives]);

  const approvedArchiveCount = monthlyArchiveMap.size;

  const referenceArchive = useMemo(() => {
    const dec = monthlyArchiveMap.get(12);
    if (dec) return dec;
    if (monthlyArchives.length === 0) return null;
    return [...monthlyArchives].sort((a, b) => a.period_month - b.period_month)[
      monthlyArchives.length - 1
    ];
  }, [monthlyArchiveMap, monthlyArchives]);

  const archiveCashDiff = useMemo(() => {
    if (!referenceArchive || !preview) return null;
    return (
      Math.round(preview.closingCashBalance) -
      Math.round(referenceArchive.closing_cash_balance)
    );
  }, [referenceArchive, preview]);

  const handleDownloadMonthlyArchivePdf = async (rec: MonthlyClosingRecord) => {
    setPrintingArchiveMonth(rec.period_month);
    try {
      await exportMonthlyArchiveRowPdf(rec);
      showToast(
        `Berita Acara ${getMonthNameId(rec.period_month)} ${rec.fiscal_year} berhasil diunduh.`,
        'success'
      );
    } catch (err: any) {
      console.error('Monthly archive PDF export error:', err);
      showToast(err?.message || 'Gagal mengunduh PDF Berita Acara bulanan.', 'error');
    } finally {
      setPrintingArchiveMonth(null);
    }
  };

  const handlePctChange = (
    field: keyof Pick<
      RatShuSettings,
      | 'reserve_fund_pct'
      | 'member_borrower_pct'
      | 'member_depositor_pct'
      | 'management_fund_pct'
      | 'employee_fund_pct'
      | 'social_fund_pct'
      | 'education_fund_pct'
    >,
    rawValue: string
  ) => {
    if (isClosed) return;
    const parsed = rawValue === '' ? 0 : Number(rawValue);
    const safeNum = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
    setSettings((prev) => {
      const next = {
        ...prev,
        [field]: safeNum,
      };
      const memberTotal = Math.round((next.member_borrower_pct + next.member_depositor_pct) * 100) / 100;
      const otherTotal =
        Math.round(
          (next.management_fund_pct +
            next.employee_fund_pct +
            next.social_fund_pct +
            next.education_fund_pct) *
            100
        ) / 100;
      const bizPct = memberTotal > 0 ? Math.round((next.member_borrower_pct / memberTotal) * 10000) / 100 : 0;
      return {
        ...next,
        member_shu_pct: memberTotal,
        other_fund_pct: otherTotal,
        member_business_pct: bizPct,
        member_capital_pct: memberTotal > 0 ? Math.round((100 - bizPct) * 100) / 100 : 0,
      };
    });
  };

  const handleResetAdArtDefaults = () => {
    if (isClosed) return;
    const defaults = createDefaultRatSettings(fiscalYear);
    setSettings((prev) => ({
      ...defaults,
      id: prev.id,
      payout_method: prev.payout_method,
      target_deposit_type_code: prev.target_deposit_type_code,
      shu_distribution_basis: prev.shu_distribution_basis,
    }));
  };

  const handlePayoutMethodChange = (method: ShuPayoutMethod) => {
    if (isClosed) return;
    setSettings((prev) => ({
      ...prev,
      payout_method: method,
    }));
  };

  const handleDistributionBasisChange = (basis: ShuDistributionBasis) => {
    if (isClosed) return;
    setSettings((prev) => ({
      ...prev,
      shu_distribution_basis: basis,
    }));
  };

  const handleSaveSettings = async () => {
    if (isClosed || savingSettings) return;
    if (!validation.valid) {
      showToast(validation.errors[0], 'error');
      return;
    }
    setSavingSettings(true);
    try {
      const saved = await saveYearEndSettings({ ...settings, fiscal_year: fiscalYear });
      setSettings(saved);
      showToast(`Pengaturan rasio RAT Tahun Buku ${fiscalYear} berhasil disimpan.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Gagal menyimpan pengaturan RAT.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handlePrintPdf = async () => {
    if (!preview) return;
    try {
      const profile =
        koperasiProfile ?? (await getKoperasiProfile().catch(() => undefined));
      if (profile && !koperasiProfile) {
        setKoperasiProfile(profile);
      }
      exportYearEndRatBeritaAcaraPdf({
        preview: {
          ...preview,
          memberRows: enrichedMemberRows,
          totalSisaKliringOffset: exMemberSummary.totalSisaKliringOffset,
          shuAccruedPayable: exMemberSummary.exMemberAccruedPayable,
          exMemberCount: exMemberSummary.exMemberCount,
          exMemberShuTotal: exMemberSummary.exMemberGrossShu,
        },
        settings,
        monthlyArchives,
        closingNotes: closingNotes || preview.closingRecord?.notes || undefined,
        profile,
        autoSave: true,
      });
      showToast('Berita Acara RAT & Lampiran berhasil diunduh', 'success');
    } catch (err: any) {
      console.error('PDF export error:', err);
      showToast(err?.message || 'Gagal mencetak Berita Acara RAT (PDF).', 'error');
    }
  };

  const shuBasisLabel =
    distributionBasis === 'REALIZED_CASH'
      ? 'Terealisasi Kas (Realized Cash)'
      : 'Akrual (Laba Buku Penuh)';

  const selectedSatkerToastLabel =
    selectedShuSatker === SATKER_ALL
      ? 'Semua Satker'
      : selectedShuSatker === SATKER_UNASSIGNED
        ? 'Belum Diisi Satker'
        : `Satker ${selectedShuSatker}`;

  const handleExportMemberShuExcel = async () => {
    if (filteredMemberRows.length === 0 || exportingShuExcel) return;
    setExportingShuExcel(true);
    try {
      const profile =
        koperasiProfile ?? (await getKoperasiProfile().catch(() => undefined));
      if (profile && !koperasiProfile) {
        setKoperasiProfile(profile);
      }
      await exportMemberShuExcel({
        rows: filteredMemberRows,
        fiscalYear,
        satkerFilter: selectedShuSatker,
        basisLabel: shuBasisLabel,
        depositorPct: settings.member_depositor_pct,
        borrowerPct: settings.member_borrower_pct,
        includeBonOffset: showBonOffsetColumns,
        profile,
        autoSave: true,
      });
      showToast(
        `Daftar pembagian SHU untuk ${selectedSatkerToastLabel} (${filteredMemberRows.length} anggota) berhasil diekspor ke Excel.`,
        'success'
      );
    } catch (err: any) {
      console.error('SHU Excel export error:', err);
      showToast(
        err?.message || 'Gagal mengekspor daftar pembagian SHU ke Excel.',
        'error'
      );
    } finally {
      setExportingShuExcel(false);
    }
  };

  const handleExportMemberShuPdf = async () => {
    if (filteredMemberRows.length === 0) return;
    try {
      const profile =
        koperasiProfile ?? (await getKoperasiProfile().catch(() => undefined));
      if (profile && !koperasiProfile) {
        setKoperasiProfile(profile);
      }
      exportMemberShuPdf({
        rows: filteredMemberRows,
        fiscalYear,
        satkerFilter: selectedShuSatker,
        basisLabel: shuBasisLabel,
        depositorPct: settings.member_depositor_pct,
        borrowerPct: settings.member_borrower_pct,
        includeBonOffset: showBonOffsetColumns,
        profile,
        autoSave: true,
      });
      showToast(
        `Daftar penerima SHU (PDF) untuk ${selectedSatkerToastLabel} (${filteredMemberRows.length} anggota) berhasil diunduh.`,
        'success'
      );
    } catch (err: any) {
      console.error('SHU PDF export error:', err);
      showToast(
        err?.message || 'Gagal mencetak PDF Daftar Penerima SHU.',
        'error'
      );
    }
  };

  const expectedConfirmPhrase = `TUTUP BUKU ${fiscalYear}`;
  const isConfirmPhraseMatched = confirmClosingPhrase.trim() === expectedConfirmPhrase;

  const handleExecuteClosing = async () => {
    if (isClosed || executing || !validation.valid || !isConfirmPhraseMatched) return;
    setExecuting(true);
    try {
      const result = await executeYearEndClosing(fiscalYear, settings, closingNotes, {
        offsetUnpaidStoreCredit: offsetBonFromShu,
        activeStoreCreditByMember: activeBonByMember,
        exMemberUnclaimedShuMode,
      });
      setRawPreview(result.preview);
      setPageDataOrigin('D1_LIVE');
      setMembersDataOrigin('D1_LIVE');
      setLastSyncedAt(new Date().toISOString());
      setIsConfirmModalOpen(false);
      setConfirmClosingPhrase('');
      const [refreshedHistory, refreshedActiveBon] = await Promise.all([
        getFiscalYearClosingsHistory(),
        getActiveStoreCreditByMember(`${fiscalYear}-12-31`).catch(() => ({})),
      ]);
      setClosingsHistory(refreshedHistory);
      setActiveBonByMember(refreshedActiveBon || {});
      const extraMsgs: string[] = [];
      if (result.totalBonOffset && result.totalBonOffset > 0) {
        extraMsgs.push(
          `Pelunasan Bon Toko ${formatRp(result.totalBonOffset)} (${result.settledBonMembersCount || 0} anggota)`
        );
      }
      if (result.totalSisaKliringOffset && result.totalSisaKliringOffset > 0) {
        extraMsgs.push(
          `Kompensasi Sisa Kliring ${formatRp(result.totalSisaKliringOffset)} (${result.settledSisaKliringCount || 0} eks-anggota)`
        );
      }
      if (result.shuAccruedPayable && result.shuAccruedPayable > 0) {
        extraMsgs.push(`Titipan SHU Belum Diambil ${formatRp(result.shuAccruedPayable)}`);
      }
      const offsetMsg = extraMsgs.length > 0 ? ` ${extraMsgs.join(' • ')}.` : '';
      showToast(
        `Tutup Buku Tahun ${fiscalYear} berhasil! Saldo awal ${fiscalYear + 1} resmi dibuka.${offsetMsg}`,
        'success'
      );
    } catch (err: any) {
      console.error('Year-end closing execution error:', err);
      showToast(err?.message || 'Gagal mengeksekusi tutup buku akhir tahun.', 'error');
    } finally {
      setExecuting(false);
    }
  };

  const handleClaimAccruedShu = async (row: EnrichedMemberShuRow) => {
    if (!isClosed || claimingMemberId) return;
    const netAmount = Math.max(0, Math.round(Number(row.netShuPayable ?? row.totalShuReceived)));
    const confirmed = await showConfirm({
      title: 'Serahkan Tunai Titipan SHU Eks-Anggota',
      message: `Konfirmasi penyerahan tunai Titipan SHU Tahun Buku ${fiscalYear} kepada ${row.nama} (${row.nrp || '-'}) sebesar ${formatRp(netAmount)}? Pencairan ini akan mencatat arus kas keluar kategori PEMBAYARAN_TITIPAN_SHU dan melunasi kewajiban Titipan SHU eks-anggota.`,
      confirmText: 'Ya, Serahkan Tunai',
      cancelText: 'Batal',
      variant: 'primary',
    });
    if (!confirmed) return;

    setClaimingMemberId(row.memberId);
    try {
      const claim = await claimAccruedExMemberShu({
        fiscalYear,
        memberId: row.memberId,
      });
      showToast(
        `Titipan SHU ${claim.member_nama} sebesar ${formatRp(claim.amount_paid)} berhasil diserahkan tunai.`,
        'success'
      );
      await loadYearData(fiscalYear);
    } catch (err: any) {
      console.error('Claim accrued ex-member SHU error:', err);
      showToast(err?.message || 'Gagal menyerahkan tunai Titipan SHU.', 'error');
    } finally {
      setClaimingMemberId(null);
    }
  };

  const filteredMemberOptions = useMemo(() => {
    const q = adjMemberSearch.trim().toLowerCase();
    if (!q) return memberOptions.slice(0, 50);
    return memberOptions
      .filter(
        (m) =>
          m.nama.toLowerCase().includes(q) ||
          m.nrp.toLowerCase().includes(q)
      )
      .slice(0, 50);
  }, [memberOptions, adjMemberSearch]);

  const openAdjustmentModal = async () => {
    setAdjTarget('CASH_VAULT');
    setAdjDirection('INCREASE');
    setAdjMemberId('');
    setAdjMemberSearch('');
    setAdjDepositTypeCode('POKOK');
    setAdjAmount('');
    setAdjReferenceNo('');
    setAdjReason('');
    setAdjModalOpen(true);

    if (memberOptions.length === 0) {
      try {
        const members = await getAnggota();
        if (Array.isArray(members) && members.length > 0) {
          setMemberOptions(
            members
              .map((m) => ({
                id: String(m.id),
                nrp: String(m.nrp || ''),
                nama: String(m.nama || ''),
              }))
              .sort((a, b) => a.nama.localeCompare(b.nama, 'id'))
          );
          return;
        }
      } catch {
        // fallback ke preview.memberRows
      }
      if (preview?.memberRows?.length) {
        setMemberOptions(
          preview.memberRows.map((r) => ({
            id: r.memberId,
            nrp: r.nrp,
            nama: r.nama,
          }))
        );
      }
    }
  };

  const handleSaveAdjustment = async () => {
    if (savingAdj) return;
    const numericAmount = Number(String(adjAmount).replace(/[^\d.]/g, ''));
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast('Nominal koreksi harus lebih besar dari Rp 0.', 'error');
      return;
    }
    if (!adjReferenceNo.trim()) {
      showToast('Nomor Dokumen / Berita Acara Koreksi wajib diisi.', 'error');
      return;
    }
    if (!adjReason.trim()) {
      showToast('Uraian alasan penyesuaian wajib diisi.', 'error');
      return;
    }
    if (adjTarget === 'MEMBER_SAVINGS' && !adjMemberId) {
      showToast('Pilih anggota terlebih dahulu untuk koreksi saldo simpanan.', 'error');
      return;
    }

    setSavingAdj(true);
    try {
      await recordPriorYearAdjustment({
        closedFiscalYear: fiscalYear,
        adjustmentTarget: adjTarget,
        direction: adjDirection,
        amount: numericAmount,
        referenceNo: adjReferenceNo.trim(),
        reason: adjReason.trim(),
        memberId: adjTarget === 'MEMBER_SAVINGS' ? adjMemberId : undefined,
        depositTypeCode: adjTarget === 'MEMBER_SAVINGS' ? adjDepositTypeCode : undefined,
      });
      const refreshed = await getPriorYearAdjustments(fiscalYear);
      setPriorAdjustments(refreshed);
      setAdjModalOpen(false);
      showToast(
        `Jurnal Penyesuaian Awal Tahun ${fiscalYear + 1} (1 Jan ${fiscalYear + 1}) berhasil dicatat tanpa mengubah laporan ${fiscalYear}.`,
        'success'
      );
    } catch (err: any) {
      console.error('Gagal menyimpan jurnal penyesuaian pasca-RAT:', err);
      showToast(err?.message || 'Gagal mencatat jurnal penyesuaian pasca-RAT.', 'error');
    } finally {
      setSavingAdj(false);
    }
  };

  return (
    <AdminLayout>
      <DataOriginScope origin={pageDataOrigin}>
      <div className="space-y-6">
        {/* ── PAGE HEADER & YEAR PICKER ── */}
        <div className="flex flex-col gap-2 pb-4 border-b border-outline-variant/30">
          <div
            data-origin-static="true"
            className="flex items-center gap-2 text-[12px]"
          >
            <span data-origin-static="true" className="font-bold">SIMKOP</span>
            <span className="text-outline-variant">/</span>
            <span data-origin-static="true">Laporan &amp; Keuangan</span>
            <span className="text-outline-variant">/</span>
            <span data-origin-static="true" className="font-semibold">Tutup Buku &amp; SHU RAT</span>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h1
                  data-origin-static="true"
                  className="text-2xl font-bold"
                  style={{ fontFamily: "'IBM Plex Serif', serif" }}
                >
                  Tutup Buku Akhir Tahun &amp; Pembagian SHU (RAT)
                </h1>
                {isClosed ? (
                  <span
                    data-origin-static="true"
                    data-testid="fiscal-year-status-badge"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 border border-emerald-300"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    SUDAH TUTUP BUKU (TERKUNCI)
                  </span>
                ) : (
                  <span
                    data-origin-static="true"
                    data-testid="fiscal-year-status-badge"
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 border border-amber-300"
                  >
                    <Unlock className="w-3.5 h-3.5" />
                    TAHUN BUKU AKTIF / TERBUKA
                  </span>
                )}
              </div>
              <p data-origin-static="true" className="text-sm mt-1">
                Konfigurasi rasio RAT, tinjau saldo bawaan ke 1 Januari {fiscalYear + 1} serta hak SHU per anggota, dan eksekusi tutup buku dalam satu klik.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 bg-white border border-outline-variant/40 rounded-xl px-3 py-1.5 shadow-xs">
                <label
                  htmlFor="fiscal-year-select"
                  data-origin-static="true"
                  className="text-xs font-semibold whitespace-nowrap"
                >
                  Tahun Buku:
                </label>
                <select
                  id="fiscal-year-select"
                  data-origin-static="true"
                  value={fiscalYear}
                  onChange={(e) => setFiscalYear(Number(e.target.value))}
                  className="text-sm font-bold bg-transparent focus:outline-none cursor-pointer"
                >
                  {availableYears.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>

              {(lastSyncedAt || pageDataOrigin === 'INDEXEDDB_CACHE') && (() => {
                const syncTimeLabel = formatSyncTimeHHmm(lastSyncedAt);
                const isCachedOrigin = pageDataOrigin === 'INDEXEDDB_CACHE';
                return (
                  <span
                    data-origin-ignore="true"
                    data-testid="year-end-cache-status"
                    title={lastSyncedAt ? `Terakhir sinkron: ${lastSyncedAt}` : undefined}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ${
                      isCachedOrigin
                        ? 'bg-slate-100 text-slate-900 border-slate-300'
                        : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isCachedOrigin ? 'bg-slate-900' : 'bg-emerald-600'
                      }`}
                    />
                    {isCachedOrigin
                      ? syncTimeLabel
                        ? `Cache Lokal • Sinkron ${syncTimeLabel}`
                        : 'Cache Lokal'
                      : syncTimeLabel
                        ? `D1 Live • Sinkron ${syncTimeLabel}`
                        : 'D1 Live'}
                  </span>
                );
              })()}

              <button
                type="button"
                data-origin-ignore="true"
                data-testid="sync-year-end-button"
                onClick={() => void loadYearData(fiscalYear, { forceRefresh: true })}
                disabled={loading}
                title="Sinkronkan ulang seluruh data Tutup Buku langsung dari database D1"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                Sinkronkan
              </button>

              {inRouter ? (
                <Link
                  to={`/admin/audit-orphan?year=${fiscalYear}`}
                  data-origin-ignore="true"
                  data-testid="tutup-buku-consistency-link"
                  title="Buka diagnostik Cek Konsistensi 3 Mesin (Pra-RAT) sebelum eksekusi tutup buku"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Cek Konsistensi 3 Mesin</span>
                </Link>
              ) : (
                <a
                  href={`/admin/audit-orphan?year=${fiscalYear}`}
                  data-origin-ignore="true"
                  data-testid="tutup-buku-consistency-link"
                  title="Buka diagnostik Cek Konsistensi 3 Mesin (Pra-RAT) sebelum eksekusi tutup buku"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Cek Konsistensi 3 Mesin</span>
                </a>
              )}

              <button
                type="button"
                onClick={handlePrintPdf}
                disabled={!preview || loading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-3.5 h-3.5" />
                Cetak Berita Acara RAT (PDF)
              </button>
            </div>
          </div>
        </div>

        {/* ── LOCKED BANNER IF YEAR ALREADY CLOSED ── */}
        {isClosed && preview?.closingRecord && (
          <div
            data-testid="year-closed-lock-banner"
            className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-emerald-900">
                  Tahun Buku {preview.fiscalYear} Telah Resmi Ditutup &amp; Terkunci (CLOSED)
                </p>
                <p className="text-xs text-emerald-800 mt-0.5">
                  Dieksekusi pada {formatDateId(preview.closingRecord.executed_at)} • Saldo awal Tahun Buku{' '}
                  <strong>{preview.fiscalYear + 1}</strong> otomatis dibawa per{' '}
                  <strong>1 Januari {preview.fiscalYear + 1}</strong> sebesar{' '}
                  <strong>{formatRp(preview.postShuCashBalance)}</strong> (Kas Brankas) &amp;{' '}
                  <strong>{formatRp(preview.postShuMemberSavings)}</strong> (Simpanan Anggota).
                </p>
              </div>
            </div>

            {inRouter ? (
              <Link
                to="/admin/laporan-keuangan"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-100/70 transition-colors whitespace-nowrap"
              >
                Buka Laporan Keuangan Terpadu
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : (
              <a
                href="/admin/laporan-keuangan"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-emerald-300 text-emerald-800 text-xs font-bold hover:bg-emerald-100/70 transition-colors whitespace-nowrap"
              >
                Buka Laporan Keuangan Terpadu
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {/* ── POST-RAT PRIOR-PERIOD ADJUSTMENT CARD & HISTORY ── */}
        {isClosed && preview?.closingRecord && (
          <section
            aria-label="Jurnal Penyesuaian Awal Tahun Buku Baru"
            data-testid="prior-year-adjustment-section"
            className="bg-white rounded-2xl border border-purple-200/80 shadow-sm overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-purple-100 bg-purple-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-purple-950 flex items-center gap-2">
                  <FileText className="w-4 h-4 text-purple-700" />
                  Jurnal Penyesuaian Awal Tahun Buku {preview.fiscalYear + 1} (Koreksi Pasca-RAT {preview.fiscalYear})
                </h2>
                <p className="text-xs text-purple-900/80 mt-0.5">
                  Laporan RAT Tahun Buku {preview.fiscalYear} tetap terkunci utuh. Jika ditemukan kesalahan fatal setelah RAT, catat koreksinya di sini sebagai Jurnal Penyesuaian per 1 Januari {preview.fiscalYear + 1}.
                </p>
              </div>
              <button
                type="button"
                data-testid="open-prior-adjustment-modal-btn"
                onClick={openAdjustmentModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Catat Jurnal Penyesuaian (1 Jan {preview.fiscalYear + 1})
              </button>
            </div>

            <div className="p-5">
              {priorAdjustments.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-6 text-center text-xs text-slate-500">
                  Belum ada Jurnal Penyesuaian Pasca-RAT yang dicatat untuk Tahun Buku {preview.fiscalYear}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 uppercase text-[11px]">
                        <th className="py-2.5 px-3 font-semibold">Tgl Efektif</th>
                        <th className="py-2.5 px-3 font-semibold">No. Referensi</th>
                        <th className="py-2.5 px-3 font-semibold">Objek &amp; Anggota</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Arah &amp; Nominal</th>
                        <th className="py-2.5 px-3 font-semibold">Alasan Koreksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {priorAdjustments.map((adj) => {
                        const targetLabel =
                          adj.adjustment_target === 'CASH_VAULT'
                            ? 'Kas Brankas'
                            : adj.adjustment_target === 'MEMBER_SAVINGS'
                            ? `Simpanan Anggota (${adj.deposit_type_code || '-'})`
                            : 'Cadangan Modal (Non-Kas)';
                        const isInc = adj.direction === 'INCREASE';
                        return (
                          <tr key={adj.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 font-mono text-slate-700 whitespace-nowrap">
                              01/01/{adj.effective_year}
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-800 whitespace-nowrap">
                              {adj.reference_no}
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">
                              <div className="font-semibold">{targetLabel}</div>
                              {adj.adjustment_target === 'MEMBER_SAVINGS' && (adj.member_nama || adj.member_nrp) && (
                                <div className="text-[11px] text-slate-500">
                                  {adj.member_nrp ? `${adj.member_nrp} — ` : ''}
                                  {adj.member_nama || '-'}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                  isInc
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {isInc ? '+' : '-'} {formatRp(adj.amount)}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-slate-600 max-w-xs">
                              {adj.reason}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* ── INLINE RAT SETTINGS PANEL ── */}
        <section
          aria-label="Konfigurasi Kebijakan RAT"
          className="bg-white rounded-2xl border border-outline-variant/30 shadow-sm overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-outline-variant/20 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-primary flex items-center gap-2">
                <Landmark className="w-4 h-4 text-emerald-600" />
                Konfigurasi Kebijakan RAT &amp; Metode Penyaluran SHU ({fiscalYear})
              </h2>
              <p className="text-xs text-on-surface-variant mt-0.5">
                {isClosed
                  ? 'Konfigurasi terkunci sesuai hasil eksekusi tutup buku tahun ini.'
                  : 'Ubah persentase alokasi & metode penyaluran langsung di sini — rincian SHU per anggota otomatis menyesuaikan secara real-time.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="main-ratio-total-badge"
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                  Math.abs(validation.mainTotal - 100) <= 0.01
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                    : 'bg-rose-50 text-rose-700 border-rose-300'
                }`}
              >
                Total Alokasi: {validation.mainTotal}%
              </span>
              {!isClosed && (
                <button
                  type="button"
                  onClick={handleResetAdArtDefaults}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 transition-colors cursor-pointer"
                >
                  Reset Default AD/ART (20/30/25/10/5/5/5)
                </button>
              )}
            </div>
          </div>

          <div className="p-5 space-y-5">
            {/* 7 Pos Alokasi SHU Sesuai AD/ART */}
            <div className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  1. ALOKASI SHU SESUAI AD/ART (TOTAL HARUS 100%)
                </span>
                <span className="text-[11px] font-medium text-slate-500">
                  Bagian Anggota:{' '}
                  <strong className="text-slate-700">
                    {Math.round((settings.member_borrower_pct + settings.member_depositor_pct) * 100) / 100}%
                  </strong>{' '}
                  • Dana Pengurus/Karyawan/Sosial/Pendidikan:{' '}
                  <strong className="text-slate-700">
                    {Math.round(
                      (settings.management_fund_pct +
                        settings.employee_fund_pct +
                        settings.social_fund_pct +
                        settings.education_fund_pct) *
                        100
                    ) / 100}
                    %
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  {
                    id: 'reserve-fund-pct',
                    field: 'reserve_fund_pct' as const,
                    label: 'Cadangan Modal (%)',
                    value: settings.reserve_fund_pct,
                    amount: preview?.reserveFundAmount ?? 0,
                  },
                  {
                    id: 'member-borrower-pct',
                    field: 'member_borrower_pct' as const,
                    label: 'Anggota Peminjam (%)',
                    value: settings.member_borrower_pct,
                    amount: preview?.memberBorrowerPool ?? preview?.jasaUsahaPool ?? 0,
                  },
                  {
                    id: 'member-depositor-pct',
                    field: 'member_depositor_pct' as const,
                    label: 'Anggota Penyimpan (%)',
                    value: settings.member_depositor_pct,
                    amount: preview?.memberDepositorPool ?? preview?.jasaModalPool ?? 0,
                  },
                  {
                    id: 'management-fund-pct',
                    field: 'management_fund_pct' as const,
                    label: 'Dana Pengurus (%)',
                    value: settings.management_fund_pct,
                    amount: preview?.managementFundAmount ?? 0,
                  },
                  {
                    id: 'employee-fund-pct',
                    field: 'employee_fund_pct' as const,
                    label: 'Dana Karyawan (%)',
                    value: settings.employee_fund_pct,
                    amount: preview?.employeeFundAmount ?? 0,
                  },
                  {
                    id: 'social-fund-pct',
                    field: 'social_fund_pct' as const,
                    label: 'Dana Sosial (%)',
                    value: settings.social_fund_pct,
                    amount: preview?.socialFundAmount ?? 0,
                  },
                  {
                    id: 'education-fund-pct',
                    field: 'education_fund_pct' as const,
                    label: 'Dana Pendidikan (%)',
                    value: settings.education_fund_pct,
                    amount: preview?.educationFundAmount ?? 0,
                  },
                ].map((pot) => (
                  <div
                    key={pot.id}
                    className="rounded-lg border border-slate-200 bg-white p-2.5 flex flex-col justify-between"
                  >
                    <div>
                      <label
                        htmlFor={pot.id}
                        data-origin-static="true"
                        className="block text-[11px] font-semibold mb-1.5 leading-tight"
                      >
                        {pot.label}
                      </label>
                      <input
                        id={pot.id}
                        type="number"
                        min={0}
                        max={100}
                        step={0.5}
                        disabled={isClosed}
                        value={pot.value}
                        onChange={(e) => handlePctChange(pot.field, e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:bg-slate-100 disabled:text-slate-500"
                      />
                    </div>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      className="text-[11px] font-semibold mt-1.5 tabular-nums truncate"
                    >
                      {formatRp(pot.amount)}
                    </DataOriginValue>
                  </div>
                ))}
              </div>
            </div>

            {/* Metode Penyaluran SHU Anggota */}
            <div className="space-y-2.5">
              <span className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                2. METODE PENYALURAN SHU ANGGOTA
              </span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    settings.payout_method === 'CASH_PAYOUT'
                      ? 'border-emerald-500 bg-emerald-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="payout_method"
                    value="CASH_PAYOUT"
                    disabled={isClosed}
                    checked={settings.payout_method === 'CASH_PAYOUT'}
                    onChange={() => handlePayoutMethodChange('CASH_PAYOUT')}
                    className="mt-1 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Banknote className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span className="text-sm font-bold text-slate-900">
                        Dibayarkan Tunai / Transfer (Kas Keluar)
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Mencatat 1 jurnal kas keluar kategori <code className="font-mono bg-white px-1 rounded border border-slate-200">PEMBAGIAN_SHU_RAT</code> dan mengurangi saldo kas awal tahun baru.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    settings.payout_method === 'CREDIT_SAVINGS'
                      ? 'border-indigo-500 bg-indigo-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="payout_method"
                    value="CREDIT_SAVINGS"
                    disabled={isClosed}
                    checked={settings.payout_method === 'CREDIT_SAVINGS'}
                    onChange={() => handlePayoutMethodChange('CREDIT_SAVINGS')}
                    className="mt-1 text-indigo-600 focus:ring-indigo-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <PiggyBank className="w-4 h-4 text-indigo-700 shrink-0" />
                      <span className="text-sm font-bold text-slate-900">
                        Dikreditkan ke Simpanan Anggota (Non-Tunai)
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Menambahkan hak SHU anggota <strong>AKTIF</strong> langsung ke rekening simpanan (<code className="font-mono bg-white px-1 rounded border border-slate-200">member_deposits</code>) tanpa mengurangi kas brankas.
                    </p>
                    <p className="text-[11px] text-indigo-800/90 mt-1 font-medium">
                      Eks-anggota keluar tidak memakai kredit simpanan — sisa SHU bersih eks-anggota tetap disalurkan via Tunai atau Titipan SHU Belum Diambil.
                    </p>
                    {settings.payout_method === 'CREDIT_SAVINGS' && (
                      <div className="mt-2.5 flex items-center gap-2">
                        <label
                          htmlFor="target-deposit-select"
                          className="text-[11px] font-semibold text-indigo-900"
                        >
                          Rekening Tujuan:
                        </label>
                        <select
                          id="target-deposit-select"
                          disabled={isClosed}
                          value={settings.target_deposit_type_code || 'BELANJA'}
                          onChange={(e) =>
                            setSettings((prev) => ({
                              ...prev,
                              target_deposit_type_code: e.target.value,
                            }))
                          }
                          className="px-2.5 py-1 rounded-lg border border-indigo-200 bg-white text-xs font-semibold text-indigo-900 focus:outline-none"
                        >
                          <option value="BELANJA">Simpanan Belanja (SB)</option>
                          <option value="LEBARAN">Simpanan Lebaran (SL)</option>
                          <option value="WAJIB">Simpanan Wajib (SW)</option>
                        </select>
                      </div>
                    )}
                  </div>
                </label>
              </div>
            </div>

            {/* Basis Nilai SHU yang Dibagikan */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  3. BASIS NILAI SHU YANG DIBAGIKAN
                </span>
                <InfoTooltip
                  title="Basis Pembagian SHU Anggota"
                  content="Pilih apakah pembagian 7 pos RAT serta Jasa Modal & Jasa Usaha anggota dihitung dari SHU Terealisasi Kas (menahan margin bon toko yang belum terbayar) atau dari SHU Buku / Akrual Penuh."
                />
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    distributionBasis === 'REALIZED_CASH'
                      ? 'border-emerald-500 bg-emerald-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="shu_distribution_basis"
                    value="REALIZED_CASH"
                    disabled={isClosed}
                    checked={distributionBasis === 'REALIZED_CASH'}
                    onChange={() => handleDistributionBasisChange('REALIZED_CASH')}
                    className="mt-1 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">
                        Basis SHU Terealisasi Kas (Likuid)
                      </span>
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Direkomendasikan bila masih ada bon belum lunas
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Membagikan hanya SHU yang sudah masuk tunai ({formatRp(realizedCashShu)}) dan menahan margin laba kotor bon toko belum lunas ({formatRp(effectiveDeferredMargin)}).
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    distributionBasis === 'ACCRUAL'
                      ? 'border-purple-500 bg-purple-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="shu_distribution_basis"
                    value="ACCRUAL"
                    disabled={isClosed}
                    checked={distributionBasis === 'ACCRUAL'}
                    onChange={() => handleDistributionBasisChange('ACCRUAL')}
                    className="mt-1 text-purple-600 focus:ring-purple-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">
                        Basis SHU Buku / Akrual Penuh
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Membagikan seluruh SHU Buku ({formatRp(preview?.netShuAmount ?? 0)}), cocok bila seluruh bon akhir tahun dipastikan terpotong gaji sebelum pencairan RAT.
                    </p>
                  </div>
                </label>
              </div>

              {distributionBasis === 'ACCRUAL' && effectiveDeferredMargin > 0 && (
                <div
                  data-testid="accrual-deferred-warning"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 flex items-start gap-2.5"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    Perhatian: Sebesar <strong>{formatRp(effectiveDeferredMargin)}</strong> dari SHU Buku masih tertahan di piutang Bon Toko belum lunas ({formatRp(effectiveUnpaidStoreCreditBalance)}). Pastikan saldo kas brankas mencukupi atau potong kewajiban bon anggota terkait saat pencairan.
                  </span>
                </div>
              )}

              {preview &&
                settings.payout_method === 'CASH_PAYOUT' &&
                effectiveNetShuCashOut > preview.closingCashBalance && (
                  <div
                    data-testid="cash-insufficiency-warning"
                    className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800 flex items-start gap-2.5"
                  >
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>
                      Peringatan Likuiditas Kas: Total SHU bersih yang hendak dicairkan tunai ({formatRp(effectiveNetShuCashOut)}) melebihi Saldo Kas Brankas tersedia ({formatRp(preview.closingCashBalance)}). Pertimbangkan beralih ke Basis SHU Terealisasi Kas atau metode Dikreditkan ke Simpanan Anggota.
                    </span>
                  </div>
                )}
            </div>

            {/* Kompensasi Otomatis Sisa Bon Toko */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center gap-1.5">
                <span className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  4. KOMPENSASI OTOMATIS SISA BON TOKO
                </span>
                <InfoTooltip
                  title="Potong Otomatis Sisa Bon Toko dari Jatah SHU Anggota"
                  content="Apabila masih ada anggota yang memiliki sisa hutang Bon Toko aktif, koperasi dapat langsung memotong jatah SHU anggota tersebut untuk melunasi bonnya dan hanya membayarkan selisih bersihnya."
                />
              </div>

              <label
                className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                  offsetBonFromShu
                    ? 'border-amber-400 bg-amber-50/60 shadow-xs'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
              >
                <input
                  type="checkbox"
                  data-testid="offset-bon-from-shu-toggle"
                  disabled={isClosed}
                  checked={offsetBonFromShu}
                  onChange={(e) => setOffsetBonFromShu(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-900">
                      Potong Otomatis Sisa Bon Toko dari Jatah SHU Anggota
                    </span>
                    {bonOffsetSummary.debtorMemberCount > 0 ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                        {bonOffsetSummary.debtorMemberCount} anggota berutang bon aktif ({formatRp(bonOffsetSummary.totalActiveStoreCredit)})
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Tidak ada piutang bon anggota aktif
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 mt-1">
                    {offsetBonFromShu
                      ? 'Aktif: jatah SHU anggota yang masih memiliki tunggakan Bon Toko akan dipotong terlebih dahulu untuk melunasi bon, sehingga uang kas yang keluar hanya sebesar selisih bersihnya.'
                      : 'Nonaktif: seluruh jatah SHU anggota akan dicairkan penuh tanpa memotong sisa piutang Bon Toko.'}
                  </p>
                </div>
              </label>

              {preview && (
                <div
                  data-testid="bon-offset-impact-summary"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-3"
                >
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                    <p
                      data-origin-static="true"
                      className="text-[11px] font-bold uppercase tracking-wider"
                    >
                      Total SHU Dialokasikan
                    </p>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="bon-offset-gross-shu"
                      className="text-lg font-bold mt-1 tabular-nums"
                    >
                      {formatRp(bonOffsetSummary.totalGrossShu)}
                    </DataOriginValue>
                    <p data-origin-static="true" className="text-[11px] mt-0.5">
                      Total hak kotor anggota ({preview.memberRows.length} anggota)
                    </p>
                  </div>

                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
                    <p
                      data-origin-static="true"
                      className="text-[11px] font-bold uppercase tracking-wider"
                    >
                      Potongan Pelunasan Bon Toko
                    </p>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="bon-offset-total-deduction"
                      className="text-lg font-bold mt-1 tabular-nums"
                    >
                      {bonOffsetSummary.totalBonOffset > 0
                        ? `- ${formatRp(bonOffsetSummary.totalBonOffset)}`
                        : formatRp(0)}
                    </DataOriginValue>
                    <p data-origin-static="true" className="text-[11px] mt-0.5">
                      {bonOffsetSummary.affectedMemberCount} anggota berutang bon terpotong
                    </p>
                  </div>

                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                    <p
                      data-origin-static="true"
                      className="text-[11px] font-bold uppercase tracking-wider"
                    >
                      Total SHU Bersih Dibayarkan
                    </p>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="bon-offset-net-payable"
                      className="text-lg font-bold mt-1 tabular-nums"
                    >
                      {formatRp(bonOffsetSummary.totalNetCashShuOut)}
                    </DataOriginValue>
                    <p data-origin-static="true" className="text-[11px] mt-0.5">
                      {settings.payout_method === 'CASH_PAYOUT'
                        ? 'Kas keluar bersih dari brankas'
                        : 'Netto dikreditkan ke simpanan'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* 5. Mode Sisa SHU Eks-Anggota, Kompensasi Sisa Kliring & Ringkas Arsip Pinjaman */}
            <div className="space-y-3 pt-1" data-testid="ex-member-shu-config-section">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                    5. MODE SISA SHU EKS-ANGGOTA (KELUAR / PENSIUN) &amp; RINGKAS ARSIP PINJAMAN
                  </span>
                  <InfoTooltip
                    title="Hak SHU Anggota Keluar & Titipan SHU Belum Diambil"
                    content="Anggota yang keluar/pensiun tahun berjalan tetap berhak atas SHU proporsional hingga tanggal kliring. Jika memiliki Sisa Kliring (RESIGNED_DEBT), SHU otomatis memotong utang tersebut terlebih dahulu. Sisa bersihnya dapat dibayarkan tunai langsung atau dicatat sebagai Titipan SHU Belum Diambil (Passiva)."
                  />
                </div>
                {exMemberSummary.exMemberCount > 0 ? (
                  <span
                    data-testid="ex-member-summary-pill"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200"
                  >
                    {exMemberSummary.exMemberCount} eks-anggota • Hak SHU {formatRp(exMemberSummary.exMemberGrossShu)}
                    {exMemberSummary.totalSisaKliringOffset > 0
                      ? ` • Potong Sisa Kliring ${formatRp(exMemberSummary.totalSisaKliringOffset)}`
                      : ''}
                  </span>
                ) : (
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                    Belum ada eks-anggota tahun berjalan pada daftar SHU
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    exMemberUnclaimedShuMode === 'CASH_PAYOUT'
                      ? 'border-emerald-500 bg-emerald-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="ex_member_unclaimed_shu_mode"
                    value="CASH_PAYOUT"
                    disabled={isClosed}
                    checked={exMemberUnclaimedShuMode === 'CASH_PAYOUT'}
                    onChange={() => !isClosed && setExMemberUnclaimedShuMode('CASH_PAYOUT')}
                    className="mt-1 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Banknote className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span className="text-sm font-bold text-slate-900">
                        Dibayarkan Tunai Langsung (Cash Out)
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Sisa hak SHU bersih eks-anggota (setelah otomatis memotong Sisa Kliring bila ada) langsung dicatat keluar kas saat Tutup Buku RAT.
                    </p>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-3 p-4 rounded-xl border-2 transition-all ${
                    exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
                      ? 'border-amber-500 bg-amber-50/60 shadow-xs'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  } ${isClosed ? 'opacity-80 cursor-default' : 'cursor-pointer'}`}
                >
                  <input
                    type="radio"
                    name="ex_member_unclaimed_shu_mode"
                    value="ACCRUED_PAYABLE"
                    disabled={isClosed}
                    checked={exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'}
                    onChange={() => !isClosed && setExMemberUnclaimedShuMode('ACCRUED_PAYABLE')}
                    className="mt-1 text-amber-600 focus:ring-amber-500"
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Clock className="w-4 h-4 text-amber-700 shrink-0" />
                      <span className="text-sm font-bold text-slate-900">
                        Titipan SHU Belum Diambil (Catat Kewajiban Passiva)
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">
                      Menahan kas brankas dan membukukan sisa hak SHU eks-anggota ke kewajiban Passiva (<code className="font-mono bg-white px-1 rounded border border-slate-200">shu_accrued_payable</code>) untuk diserahkan tunai saat eks-anggota mengambilnya.
                    </p>
                  </div>
                </label>
              </div>

              {preview && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div
                    data-testid="sisa-kliring-offset-summary-card"
                    className="rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-3 text-xs text-amber-950 flex items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                        Auto-Offset Sisa Kliring Eks-Anggota
                      </p>
                      <p className="mt-0.5 text-amber-900">
                        {exMemberSummary.sisaKliringAffectedCount > 0
                          ? `${exMemberSummary.sisaKliringAffectedCount} eks-anggota terpotong Sisa Kliring otomatis (${formatRp(exMemberSummary.totalSisaKliringOffset)})`
                          : 'Tidak ada saldo Sisa Kliring yang terpotong SHU pada tahun buku ini'}
                      </p>
                      {exMemberSummary.exMemberAccruedPayable > 0 && (
                        <p className="mt-0.5 font-semibold text-amber-900">
                          Titipan SHU Belum Diambil (Passiva): {formatRp(exMemberSummary.exMemberAccruedPayable)}
                        </p>
                      )}
                    </div>
                    <span className="text-sm font-bold tabular-nums text-amber-900 whitespace-nowrap">
                      {formatRp(exMemberSummary.totalSisaKliringOffset)}
                    </span>
                  </div>

                  <div
                    data-testid="pruned-loans-summary-card"
                    className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-xs text-slate-700 flex items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                        Ringkas Arsip Pinjaman Lunas (Engine 1)
                      </p>
                      <p className="mt-0.5 text-slate-700">
                        {isClosed
                          ? `Arsip monthly_summary_json pinjaman lunas yang diringkas: ${preview.prunedLoansCount ?? preview.prunedLoansCandidateCount ?? 0} akad`
                          : `Arsip monthly_summary_json pinjaman lunas yang akan diringkas: ${preview.prunedLoansCandidateCount ?? 0} akad`}
                      </p>
                    </div>
                    <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-bold text-slate-800 whitespace-nowrap">
                      {isClosed
                        ? `${preview.prunedLoansCount ?? preview.prunedLoansCandidateCount ?? 0} akad`
                        : `${preview.prunedLoansCandidateCount ?? 0} akad`}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {!validation.valid && (
              <div
                data-testid="rat-validation-error"
                className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800 flex items-center gap-2"
              >
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{validation.errors[0]}</span>
              </div>
            )}

            {!isClosed && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex-1 max-w-xl">
                  <input
                    type="text"
                    value={closingNotes}
                    onChange={(e) => setClosingNotes(e.target.value)}
                    placeholder="Catatan / Nomor Berita Acara RAT (opsional, misal: Keputusan RAT No. 01/RAT/2026)"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSaveSettings}
                  disabled={!validation.valid || savingSettings}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl border border-primary/30 bg-primary/5 text-primary text-xs font-bold hover:bg-primary/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan RAT'}
                </button>
              </div>
            )}
          </div>
        </section>

        {/* ── LOADING STATE ── */}
        {loading && (
          <div className="bg-white rounded-2xl border border-outline-variant/30 py-14 flex flex-col items-center justify-center gap-3 text-on-surface-variant">
            <RefreshCw className="w-8 h-8 animate-spin text-emerald-600" />
            <span className="text-sm font-medium">
              Menghitung saldo akhir tahun &amp; hak SHU anggota...
            </span>
          </div>
        )}

        {/* ── MAIN PREVIEW & EXECUTION WORKSPACE ── */}
        {!loading && preview && (
          <>
            {/* 4 KARTU AKUN RIIL (CARRY FORWARD KE 1 JAN TAHUN BARU) */}
            <section aria-label="Akun Riil Carry Forward">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-wider text-slate-600">
                    Akun Riil Akhir Tahun (Carry Forward ke 1 Januari {fiscalYear + 1})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Saldo posisi aset, piutang, dan kewajiban simpanan ini otomatis menjadi saldo awal tahun buku baru.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white rounded-2xl border border-indigo-200 p-5 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-indigo-600" />
                  <div className="flex items-start justify-between">
                    <div>
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        Saldo Kas Akhir Brankas
                      </p>
                      <DataOriginValue
                        as="p"
                        origin={pageDataOrigin}
                        data-testid="closing-cash-balance"
                        className="text-2xl font-bold mt-1.5 tabular-nums"
                        style={{ fontFamily: "'IBM Plex Serif', serif" }}
                      >
                        {formatRp(preview.closingCashBalance)}
                      </DataOriginValue>
                      <p data-origin-static="true" className="text-[11px] mt-1">
                        Posisi sebelum pembagian SHU (31 Des {fiscalYear})
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                      <Wallet className="w-4 h-4" />
                    </div>
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-emerald-200 p-5 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500" />
                  <div className="flex items-start justify-between">
                    <div>
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        Saldo Simpanan Anggota
                      </p>
                      <DataOriginValue
                        as="p"
                        origin={pageDataOrigin}
                        data-testid="closing-member-savings"
                        className="text-2xl font-bold mt-1.5 tabular-nums"
                        style={{ fontFamily: "'IBM Plex Serif', serif" }}
                      >
                        {formatRp(preview.closingMemberSavings)}
                      </DataOriginValue>
                      <p data-origin-static="true" className="text-[11px] mt-1">
                        {settings.payout_method === 'CREDIT_SAVINGS' ? (
                          <>
                            Setelah kredit SHU:{' '}
                            <DataOriginValue
                              origin="VIRTUAL_COMPUTED"
                              data-testid="post-shu-member-savings"
                              className="font-semibold tabular-nums"
                            >
                              {formatRp(effectivePostShuMemberSavings)}
                            </DataOriginValue>
                          </>
                        ) : (
                          'Pokok + Wajib + Belanja + Lebaran'
                        )}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                      <PiggyBank className="w-4 h-4" />
                    </div>
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-amber-200 p-5 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-amber-500" />
                  <div className="flex items-start justify-between">
                    <div>
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        Sisa Piutang Pinjaman
                      </p>
                      <DataOriginValue
                        as="p"
                        origin={pageDataOrigin}
                        data-testid="closing-loan-receivable"
                        className="text-2xl font-bold mt-1.5 tabular-nums"
                        style={{ fontFamily: "'IBM Plex Serif', serif" }}
                      >
                        {formatRp(preview.closingLoanReceivable)}
                      </DataOriginValue>
                      <p data-origin-static="true" className="text-[11px] mt-1">
                        Dibawa utuh ke jadwal angsuran {fiscalYear + 1}
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                      <FileText className="w-4 h-4" />
                    </div>
                  </div>
                </div>

                <div className="bg-white rounded-2xl border border-orange-200 p-5 shadow-xs relative overflow-hidden">
                  <div className="absolute top-0 left-0 right-0 h-1 bg-orange-500" />
                  <div className="flex items-start justify-between">
                    <div>
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        Sisa Piutang Bon Toko
                      </p>
                      <DataOriginValue
                        as="p"
                        origin={pageDataOrigin}
                        data-testid="closing-store-receivable"
                        className="text-2xl font-bold mt-1.5 tabular-nums"
                        style={{ fontFamily: "'IBM Plex Serif', serif" }}
                      >
                        {formatRp(preview.closingStoreReceivable)}
                      </DataOriginValue>
                      <p data-origin-static="true" className="text-[11px] mt-1">
                        Tagihan potong gaji belum lunas
                      </p>
                    </div>
                    <div className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 flex items-center justify-center">
                      <BookCheck className="w-4 h-4" />
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* REKAPITULASI AKUN LABA/SHU YANG DITUTUP (DINOLKAN UNTUK TAHUN BARU) */}
            <section
              aria-label="Rekapitulasi SHU Tahun Buku"
              className="bg-white rounded-2xl border border-outline-variant/30 p-5 shadow-xs space-y-4"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                <div>
                  <h2
                    data-origin-static="true"
                    className="text-sm font-bold uppercase tracking-wider"
                  >
                    Akun Laba / SHU Tahun Buku {fiscalYear} (Ditutup &amp; Dinolkan ke Rp 0 untuk {fiscalYear + 1})
                  </h2>
                  <p data-origin-static="true" className="text-xs">
                    Kinerja penjualan retail &amp; pembiayaan barang periode 1 Jan – 31 Des {fiscalYear}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span data-origin-static="true">
                    Omzet POS:{' '}
                    <DataOriginValue origin={pageDataOrigin} className="font-bold tabular-nums">
                      {formatRp(preview.grossSales)}
                    </DataOriginValue>
                  </span>
                  <span>•</span>
                  <span data-origin-static="true">
                    HPP:{' '}
                    <DataOriginValue origin={pageDataOrigin} className="font-bold tabular-nums">
                      {formatRp(preview.cogs)}
                    </DataOriginValue>
                  </span>
                  <span>•</span>
                  <span data-origin-static="true">
                    Margin Barang:{' '}
                    <DataOriginValue origin={pageDataOrigin} className="font-bold tabular-nums">
                      {formatRp(preview.goodsFinancingMargin)}
                    </DataOriginValue>
                  </span>
                  <span>•</span>
                  <span data-origin-static="true">
                    Beban Opex:{' '}
                    <DataOriginValue origin={pageDataOrigin} className="font-bold tabular-nums">
                      {formatRp(preview.opex)}
                    </DataOriginValue>
                  </span>
                </div>
              </div>

              {/* 3 KARTU PERBANDINGAN LIKUIDITAS SHU: AKRUAL VS TERTAHAN BON TOKO VS TEREALISASI KAS */}
              <div
                data-testid="shu-liquidity-breakdown-panel"
                className="grid grid-cols-1 md:grid-cols-3 gap-4"
              >
                {/* Kartu 1: Total SHU Buku (Akrual) */}
                <div className="rounded-xl border border-purple-200 bg-purple-50/60 p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        Total SHU Buku (Akrual)
                      </p>
                      <InfoTooltip
                        title="Total SHU Buku (Akrual)"
                        content="Keseluruhan SHU bersih tahun buku dari transaksi Tunai, Potong Simpanan, dan Bon Toko ditambah realisasi margin pembiayaan barang dikurangi beban operasional."
                      />
                    </div>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="shu-accrual-amount"
                      className="text-2xl font-bold mt-1.5 tabular-nums"
                      style={{ fontFamily: "'IBM Plex Serif', serif" }}
                    >
                      {formatRp(preview.netShuAmount)}
                    </DataOriginValue>
                  </div>
                  <p data-origin-static="true" className="text-[11px] mt-2">
                    Tunai + Potong Simpanan + Bon Toko
                  </p>
                </div>

                {/* Kartu 2: SHU Tertahan di Piutang Bon Toko */}
                <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        SHU Tertahan di Piutang Bon Toko
                      </p>
                      <InfoTooltip
                        title="SHU Tertahan di Piutang Bon Toko"
                        content="Porsi margin laba kotor dari transaksi Bon Toko yang belum terpotong gaji atau belum dilunasi. Nilai ini masih berbentuk piutang anggota, belum menjadi uang tunai."
                      />
                    </div>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="shu-deferred-margin-amount"
                      className="text-2xl font-bold mt-1.5 tabular-nums"
                      style={{ fontFamily: "'IBM Plex Serif', serif" }}
                    >
                      {effectiveDeferredMargin > 0
                        ? `- ${formatRp(effectiveDeferredMargin)}`
                        : formatRp(0)}
                    </DataOriginValue>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <p data-origin-static="true" className="text-[11px]">
                      Dari {formatRp(effectiveUnpaidStoreCreditBalance)} piutang bon belum lunas ({effectiveActiveStoreCreditCount} transaksi{effectiveActiveDebtorCount > 0 ? ` • ${effectiveActiveDebtorCount} anggota` : ''})
                    </p>
                    {inRouter ? (
                      <Link
                        to="/admin/buku-besar-bon-toko"
                        data-origin-static="true"
                        className="inline-flex items-center gap-1 text-[11px] font-bold hover:underline whitespace-nowrap"
                      >
                        Buku Besar Bon Toko →
                      </Link>
                    ) : (
                      <a
                        href="/admin/buku-besar-bon-toko"
                        data-origin-static="true"
                        className="inline-flex items-center gap-1 text-[11px] font-bold hover:underline whitespace-nowrap"
                      >
                        Buku Besar Bon Toko →
                      </a>
                    )}
                  </div>
                </div>

                {/* Kartu 3: SHU Terealisasi Kas (Siap Cair) */}
                <div className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <p
                        data-origin-static="true"
                        className="text-[11px] font-bold uppercase tracking-wider"
                      >
                        SHU Terealisasi Kas (Siap Cair)
                      </p>
                      <InfoTooltip
                        title="SHU Terealisasi Kas (Likuid)"
                        content="Nominal SHU bersih yang sudah masuk menjadi uang tunai di brankas/rekening koperasi (Total SHU Buku dikurangi margin laba kotor yang masih tertahan di piutang Bon Toko)."
                      />
                    </div>
                    <DataOriginValue
                      as="p"
                      origin="VIRTUAL_COMPUTED"
                      data-testid="shu-realized-cash-amount"
                      className="text-2xl font-bold mt-1.5 tabular-nums"
                      style={{ fontFamily: "'IBM Plex Serif', serif" }}
                    >
                      {formatRp(realizedCashShu)}
                    </DataOriginValue>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                    {preview.closingCashBalance >= realizedCashShu ? (
                      <span
                        data-origin-static="true"
                        data-testid="shu-cash-sufficiency-badge"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 border border-emerald-300"
                      >
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        Kas Brankas Mencukupi ({formatRp(preview.closingCashBalance)})
                      </span>
                    ) : (
                      <span
                        data-origin-static="true"
                        data-testid="shu-cash-sufficiency-badge"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 border border-rose-300"
                      >
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        Kas Brankas Kurang ({formatRp(preview.closingCashBalance)})
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="rounded-xl border border-purple-200 bg-purple-50/70 p-4">
                  <p
                    data-origin-static="true"
                    className="text-[11px] font-bold uppercase tracking-wider"
                  >
                    {distributionBasis === 'REALIZED_CASH'
                      ? 'Basis SHU Dibagikan (Kas)'
                      : 'SHU Bersih Tahun Buku'}
                  </p>
                  <DataOriginValue
                    as="p"
                    origin="VIRTUAL_COMPUTED"
                    data-testid="net-shu-amount"
                    className="text-xl font-bold mt-1 tabular-nums"
                    style={{ fontFamily: "'IBM Plex Serif', serif" }}
                  >
                    {formatRp(
                      distributionBasis === 'REALIZED_CASH'
                        ? realizedCashShu
                        : preview.netShuAmount
                    )}
                  </DataOriginValue>
                  <p data-origin-static="true" className="text-[11px] mt-1">
                    {distributionBasis === 'REALIZED_CASH'
                      ? `Dari SHU Buku ${formatRp(preview.netShuAmount)} − Tertahan ${formatRp(effectiveDeferredMargin)}`
                      : 'Laba Kotor + Margin Barang − Opex'}
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                  <p
                    data-origin-static="true"
                    className="text-[11px] font-bold uppercase tracking-wider"
                  >
                    Cadangan Modal ({settings.reserve_fund_pct}%)
                  </p>
                  <DataOriginValue
                    as="p"
                    origin="VIRTUAL_COMPUTED"
                    data-testid="reserve-fund-amount"
                    className="text-xl font-bold mt-1 tabular-nums"
                    style={{ fontFamily: "'IBM Plex Serif', serif" }}
                  >
                    {formatRp(preview.reserveFundAmount)}
                  </DataOriginValue>
                  <p data-origin-static="true" className="text-[11px] mt-1">
                    {settings.other_fund_pct > 0 ? (
                      <>
                        Dana Pengurus/Sosial ({settings.other_fund_pct}%):{' '}
                        <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold tabular-nums">
                          {formatRp(preview.otherFundAmount)}
                        </DataOriginValue>
                      </>
                    ) : (
                      'Penguatan modal internal koperasi'
                    )}
                  </p>
                </div>

                <div className="rounded-xl border border-teal-200 bg-teal-50/70 p-4">
                  <p
                    data-origin-static="true"
                    className="text-[11px] font-bold uppercase tracking-wider"
                  >
                    SHU Dibagikan ke Anggota ({settings.member_shu_pct}%)
                  </p>
                  <DataOriginValue
                    as="p"
                    origin="VIRTUAL_COMPUTED"
                    data-testid="member-shu-total"
                    className="text-xl font-bold mt-1 tabular-nums"
                    style={{ fontFamily: "'IBM Plex Serif', serif" }}
                  >
                    {formatRp(preview.memberShuTotal)}
                  </DataOriginValue>
                  <p data-origin-static="true" className="text-[11px] mt-1">
                    Usaha:{' '}
                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold tabular-nums">
                      {formatRp(preview.jasaUsahaPool)}
                    </DataOriginValue>{' '}
                    • Modal:{' '}
                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold tabular-nums">
                      {formatRp(preview.jasaModalPool)}
                    </DataOriginValue>
                  </p>
                </div>

                <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4">
                  <p
                    data-origin-static="true"
                    className="text-[11px] font-bold uppercase tracking-wider"
                  >
                    Saldo Kas Setelah SHU (1 Jan {fiscalYear + 1})
                  </p>
                  <DataOriginValue
                    as="p"
                    origin="VIRTUAL_COMPUTED"
                    data-testid="post-shu-cash-balance"
                    className="text-xl font-bold mt-1 tabular-nums"
                    style={{ fontFamily: "'IBM Plex Serif', serif" }}
                  >
                    {formatRp(effectivePostShuCashBalance)}
                  </DataOriginValue>
                  <p data-origin-static="true" className="text-[11px] mt-1">
                    {settings.payout_method === 'CASH_PAYOUT'
                      ? bonOffsetSummary.totalBonOffset > 0 ||
                        exMemberSummary.totalSisaKliringOffset > 0 ||
                        exMemberSummary.exMemberAccruedPayable > 0
                        ? `Hemat kas ${formatRp(bonOffsetSummary.totalBonOffset + exMemberSummary.totalSisaKliringOffset + exMemberSummary.exMemberAccruedPayable)} (potong utang/titipan)`
                        : 'Saldo awal kas usai pembayaran SHU tunai'
                      : exMemberSummary.exMemberCashOut > 0
                        ? `Keluar kas ${formatRp(exMemberSummary.exMemberCashOut)} untuk SHU tunai eks-anggota`
                        : 'Tetap utuh (SHU dikreditkan ke simpanan)'}
                  </p>
                </div>
              </div>
            </section>

            {/* REFERENSI & PEMERIKSAAN 12 ARSIP REKAP AKHIR BULAN */}
            <section
              aria-label="Referensi Pemeriksaan Arsip Rekap Akhir Bulan"
              data-testid="monthly-archives-reference-panel"
              className="bg-white rounded-2xl border border-outline-variant/30 shadow-sm overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-outline-variant/20 bg-slate-50/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-primary flex items-center gap-2">
                    <CalendarCheck2 className="w-4 h-4 text-emerald-600" />
                    Referensi Pemeriksaan: Arsip Rekap Akhir Bulan ({fiscalYear})
                  </h2>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    Tinjau catatan evaluasi rapat bulanan pengurus sebelum mengesahkan Tutup Buku &amp; Pembagian SHU RAT.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isLoadingArchives ? (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      Memuat arsip bulanan...
                    </span>
                  ) : approvedArchiveCount === 12 ? (
                    <span
                      data-testid="monthly-archives-completeness-badge"
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-300"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      12 / 12 Bulan Lengkap Disahkan
                    </span>
                  ) : (
                    <>
                      <span
                        data-testid="monthly-archives-completeness-badge"
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        {approvedArchiveCount} / 12 Bulan Disahkan
                      </span>
                      {inRouter ? (
                        <Link
                          to="/admin/tutup-bulan"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 text-xs font-bold hover:bg-amber-50 transition-colors whitespace-nowrap"
                        >
                          Kelola Rekap Bulanan →
                        </Link>
                      ) : (
                        <a
                          href="/admin/tutup-bulan"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-amber-900 text-xs font-bold hover:bg-amber-50 transition-colors whitespace-nowrap"
                        >
                          Kelola Rekap Bulanan →
                        </a>
                      )}
                    </>
                  )}
                </div>
              </div>

              {(referenceArchive !== null || approvedArchiveCount < 12) && (
                <div className="px-5 py-3 border-b border-slate-100 bg-slate-50/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  {referenceArchive !== null && archiveCashDiff !== null ? (
                    archiveCashDiff === 0 ? (
                      <span
                        data-testid="monthly-archive-cash-consistency"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold w-fit"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        Saldo Kas {getMonthNameId(referenceArchive.period_month)} Konsisten dengan Neraca Akhir Tahun (Selisih Rp 0)
                      </span>
                    ) : (
                      <span
                        data-testid="monthly-archive-cash-consistency"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 font-semibold w-fit"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                        Selisih kas vs arsip {getMonthNameId(referenceArchive.period_month)}: {formatRp(archiveCashDiff)}
                      </span>
                    )
                  ) : (
                    <span className="text-slate-500">
                      Belum ada arsip rekap bulanan yang disahkan pada tahun buku {fiscalYear}.
                    </span>
                  )}

                  {approvedArchiveCount < 12 && (
                    <span className="text-slate-500">
                      Pemeriksaan lunak (soft check): tutup buku tahunan tetap dapat dieksekusi bila koperasi mulai aktif di tengah tahun.
                    </span>
                  )}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="text-left px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Bulan
                      </th>
                      <th className="text-left px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Status Rekap
                      </th>
                      <th className="text-left px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        No. Berita Acara &amp; Tgl Rapat
                      </th>
                      <th className="text-right px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Kas Akhir Bulan
                      </th>
                      <th className="text-right px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Simpanan Anggota
                      </th>
                      <th className="text-right px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Piutang Pinjaman
                      </th>
                      <th className="text-right px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        SHU Bulan Ini
                      </th>
                      <th className="text-right px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        SHU Akumulasi (YTD)
                      </th>
                      <th className="text-center px-3.5 py-2.5 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap">
                        Aksi
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {MONTH_NAMES_ID.map((monthName, idx) => {
                      const m = idx + 1;
                      const rec = monthlyArchiveMap.get(m) ?? null;
                      const targetUrl = `/admin/tutup-bulan?year=${fiscalYear}&month=${m}`;
                      return (
                        <tr
                          key={m}
                          className={`hover:bg-slate-50/80 transition-colors ${
                            idx % 2 === 1 ? 'bg-slate-50/30' : ''
                          }`}
                        >
                          <td className="px-3.5 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                            {monthName} {fiscalYear}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {rec ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                Disahkan ✓
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                                Belum Direkap
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-xs text-slate-700 whitespace-nowrap">
                            {rec ? (
                              <div>
                                <div className="font-semibold text-slate-800">
                                  {rec.minutes_number || '-'}
                                </div>
                                {rec.meeting_date && (
                                  <div className="text-[11px] text-slate-500">
                                    Rapat: {formatDateId(rec.meeting_date)}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">-</span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                            {rec ? formatRp(rec.closing_cash_balance) : '-'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                            {rec ? formatRp(rec.total_savings_balance) : '-'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums text-slate-800 font-medium whitespace-nowrap">
                            {rec ? formatRp(rec.total_loan_receivable) : '-'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums font-medium whitespace-nowrap text-slate-800">
                            {rec ? formatRp(rec.monthly_net_shu) : '-'}
                          </td>
                          <td className="px-3.5 py-2.5 text-right tabular-nums font-bold whitespace-nowrap text-emerald-700">
                            {rec ? formatRp(rec.ytd_net_shu) : '-'}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1.5">
                              {rec ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={printingArchiveMonth === m}
                                    onClick={() => handleDownloadMonthlyArchivePdf(rec)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                                  >
                                    <Printer className="w-3 h-3" />
                                    {printingArchiveMonth === m ? '...' : 'PDF'}
                                  </button>
                                  {inRouter ? (
                                    <Link
                                      to={targetUrl}
                                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700"
                                    >
                                      Detail
                                    </Link>
                                  ) : (
                                    <a
                                      href={targetUrl}
                                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700"
                                    >
                                      Detail
                                    </a>
                                  )}
                                </>
                              ) : inRouter ? (
                                <Link
                                  to={targetUrl}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-[11px] font-semibold text-amber-800"
                                >
                                  Rekap Sekarang →
                                </Link>
                              ) : (
                                <a
                                  href={targetUrl}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-200 bg-amber-50/70 hover:bg-amber-100 text-[11px] font-semibold text-amber-800"
                                >
                                  Rekap Sekarang →
                                </a>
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

            {/* TABEL RINCIAN PEMBAGIAN SHU PER ANGGOTA */}
            <section
              aria-label="Rincian Pembagian SHU Anggota"
              className="bg-white rounded-2xl border border-outline-variant/30 shadow-sm overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-outline-variant/20 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      data-origin-static="true"
                      className="text-base font-bold flex items-center gap-2"
                    >
                      <Users className="w-4 h-4 text-teal-600" />
                      Rincian Pembagian SHU Anggota (Aktif &amp; Eks-Anggota Tahun Berjalan)
                    </h2>
                    {exMemberSummary.exMemberCount > 0 && (
                      <span
                        data-origin-static="true"
                        data-testid="shu-ex-member-count-pill"
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 border border-amber-300"
                      >
                        {exMemberSummary.exMemberCount} Eks-Anggota Disisihkan
                      </span>
                    )}
                    {preview.memberSnapshotSource?.source === 'monthly_member_summaries' &&
                      preview.memberSnapshotSource.periodMonth && (
                        <span
                          data-origin-static="true"
                          data-testid="shu-member-snapshot-badge"
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                            preview.memberSnapshotSource.periodMonth === 12
                              ? 'bg-emerald-50 border-emerald-200'
                              : 'bg-amber-50 border-amber-200'
                          }`}
                        >
                          {`Basis SHU: Snapshot ${getMonthNameId(
                            preview.memberSnapshotSource.periodMonth
                          )} ${preview.memberSnapshotSource.fiscalYear ?? fiscalYear}${
                            preview.memberSnapshotSource.periodMonth < 12
                              ? ' (Parsial — Desember belum disahkan)'
                              : ' (Final)'
                          }`}
                        </span>
                      )}
                    {preview.memberSnapshotSource?.source === 'live_recalculation' && (
                      <span
                        data-origin-static="true"
                        data-testid="shu-member-snapshot-badge"
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 border border-slate-200"
                      >
                        Basis SHU: Kalkulasi Live (Belum ada arsip bulanan)
                      </span>
                    )}
                  </div>
                  <p data-origin-static="true" className="text-xs mt-0.5">
                    {exMemberSummary.exMemberCount === 0
                      ? filteredMemberRows.length === 0
                        ? `Menampilkan 0 dari ${preview.memberRows.length} anggota aktif`
                        : `Menampilkan ${shuStartIdx}–${shuEndIdx} dari ${preview.memberRows.length} anggota aktif${
                            filteredMemberRows.length !== preview.memberRows.length
                              ? ` (terfilter: ${filteredMemberRows.length})`
                              : ''
                          }`
                      : filteredMemberRows.length === 0
                        ? `Menampilkan 0 dari ${preview.memberRows.length} anggota (${exMemberSummary.activeMemberCount} aktif • ${exMemberSummary.exMemberCount} eks-anggota)`
                        : `Menampilkan ${shuStartIdx}–${shuEndIdx} dari ${preview.memberRows.length} anggota (${exMemberSummary.activeMemberCount} aktif • ${exMemberSummary.exMemberCount} eks-anggota)${
                            filteredMemberRows.length !== preview.memberRows.length
                              ? ` (terfilter: ${filteredMemberRows.length})`
                              : ''
                          }`}
                  </p>
                  {exMemberSummary.exMemberCount > 0 && (
                    <div
                      data-origin-static="true"
                      data-testid="shu-member-status-filter-pills"
                      className="flex flex-wrap items-center gap-1.5 mt-2"
                    >
                      {(
                        [
                          { key: 'ALL' as const, label: `Semua (${enrichedMemberRows.length})` },
                          { key: 'ACTIVE' as const, label: `Anggota Aktif (${exMemberSummary.activeMemberCount})` },
                          { key: 'EX_MEMBER' as const, label: `Eks-Anggota (${exMemberSummary.exMemberCount})` },
                        ]
                      ).map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          data-origin-static={memberStatusFilter === tab.key ? undefined : 'true'}
                          data-testid={`shu-status-filter-${tab.key.toLowerCase()}`}
                          onClick={() => setMemberStatusFilter(tab.key)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors cursor-pointer ${
                            memberStatusFilter === tab.key
                              ? 'bg-primary text-white border-primary shadow-xs'
                              : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 w-full md:w-auto">
                  <select
                    data-origin-static="true"
                    data-testid="shu-satker-filter"
                    aria-label="Filter Satker SHU"
                    value={selectedShuSatker}
                    onChange={(e) => setSelectedShuSatker(e.target.value)}
                    className="px-3 py-2 rounded-lg border border-slate-200 bg-slate-50/50 focus:bg-white text-xs sm:text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                  >
                    <option value={SATKER_ALL}>
                      Semua Satker ({shuSatkerOptions.totalCount} Anggota)
                    </option>
                    {shuSatkerOptions.options.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                    {shuSatkerOptions.unassignedCount > 0 && (
                      <option value={SATKER_UNASSIGNED}>
                        Belum Diisi Satker ({shuSatkerOptions.unassignedCount})
                      </option>
                    )}
                  </select>

                  <div className="relative w-full sm:w-64 md:w-72">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder="Cari No. Ref, NRP, Nama, atau Satker..."
                      className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-200 bg-slate-50/50 focus:bg-white text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    {memberSearch && (
                      <button
                        type="button"
                        onClick={() => setMemberSearch('')}
                        aria-label="Hapus pencarian anggota"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="export-shu-excel-btn"
                      onClick={handleExportMemberShuExcel}
                      disabled={filteredMemberRows.length === 0 || exportingShuExcel}
                      title="Ekspor seluruh baris hasil filter aktif ke Excel (.xlsx) lengkap dengan kolom tanda tangan & rekap per Satker"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      {exportingShuExcel ? 'Mengekspor...' : 'Ekspor Excel'}
                    </button>

                    <button
                      type="button"
                      data-testid="export-shu-pdf-btn"
                      onClick={handleExportMemberShuPdf}
                      disabled={filteredMemberRows.length === 0}
                      title="Cetak PDF Landscape A4 Lampiran Daftar Pembagian & Tanda Terima SHU Anggota"
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors shadow-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      PDF Penerima SHU
                    </button>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                        No. Ref, NRP, Nama &amp; Satker
                      </th>
                      <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                        Kontribusi Simpanan
                      </th>
                      <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                        Kontribusi Transaksi
                      </th>
                      <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                        Jasa Penyimpan ({settings.member_depositor_pct}%)
                      </th>
                      <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                        Jasa Peminjam ({settings.member_borrower_pct}%)
                      </th>
                      {showGrossAndNetColumns ? (
                        <>
                          <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                            SHU Kotor (Rp)
                          </th>
                          {showBonOffsetColumns && (
                            <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                              Potong Bon Toko (Rp)
                            </th>
                          )}
                          {showSisaKliringColumn && (
                            <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                              Potong Sisa Kliring (Rp)
                            </th>
                          )}
                          <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                            SHU Bersih Diterima (Rp)
                          </th>
                        </>
                      ) : (
                        <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                          Total SHU Diterima (Rp)
                        </th>
                      )}
                      {showExMemberStatusColumn && (
                        <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                          Status &amp; Aksi Penyerahan
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {paginatedMemberRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={
                            5 +
                            (showGrossAndNetColumns
                              ? 2 + (showBonOffsetColumns ? 1 : 0) + (showSisaKliringColumn ? 1 : 0)
                              : 1) +
                            (showExMemberStatusColumn ? 1 : 0)
                          }
                          data-origin-static="true"
                          className="py-10 text-center text-sm"
                        >
                          Tidak ada data anggota yang cocok.
                        </td>
                      </tr>
                    ) : (
                      paginatedMemberRows.map((row, idx) => {
                        const isClosedAccrued =
                          isClosed &&
                          String(row.payoutStatus || '').toUpperCase() === 'ACCRUED_PAYABLE';
                        const isResignedDebt =
                          row._isExMember &&
                          (row.memberStatus === 'RESIGNED_DEBT' ||
                            (row.activeSisaKliring ?? 0) > 0 ||
                            (row.sisaKliringDeduction ?? 0) > 0);
                        return (
                        <tr
                          key={row.memberId}
                          className={`border-b border-slate-100 hover:bg-slate-50/80 transition-colors ${
                            idx % 2 === 1 ? 'bg-slate-50/40' : ''
                          }`}
                        >
                          <DataOriginScope
                            as="td"
                            source={
                              row.memberProfileOrigin ??
                              (isClosed ? pageDataOrigin : membersDataOrigin)
                            }
                            className="px-4 py-3"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              {row.nomor_referensi && String(row.nomor_referensi).trim() && (
                                <span
                                  data-origin-static="true"
                                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-slate-100 border border-slate-200"
                                >
                                  [{String(row.nomor_referensi).trim()}]
                                </span>
                              )}
                              <span className="font-semibold text-xs sm:text-sm">
                                {row.nama}
                              </span>
                              {row.satker && String(row.satker).trim() && (
                                <span
                                  data-origin-static="true"
                                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide bg-amber-50 border border-amber-200"
                                >
                                  {String(row.satker).trim()}
                                </span>
                              )}
                              {row._isExMember && (
                                <span
                                  data-origin-static="true"
                                  data-testid={`ex-member-badge-${row.memberId}`}
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 border border-purple-200"
                                >
                                  {formatExMemberExitBadge(row.settlementDate)}
                                </span>
                              )}
                              {isResignedDebt && (
                                <span
                                  data-origin-static="true"
                                  data-testid={`sisa-kliring-pill-${row.memberId}`}
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 border border-rose-200"
                                >
                                  Sisa Kliring: {formatRp(row.activeSisaKliring ?? row.sisaKliringDeduction ?? 0)}
                                </span>
                              )}
                              {isClosedAccrued && (
                                <span
                                  data-origin-static="true"
                                  data-testid={`titipan-shu-badge-${row.memberId}`}
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 border border-amber-300"
                                >
                                  Titipan SHU Belum Diambil
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono mt-0.5">
                              NRP: {row.nrp || '-'}
                              {row.tanggal_lahir ? ` • Tgl Lahir: ${formatTanggalLahirWithAge(row.tanggal_lahir)}` : ''}
                            </div>
                          </DataOriginScope>
                          <DataOriginScope
                            as="td"
                            source={row.contributionOrigin ?? pageDataOrigin}
                            className="px-4 py-3 text-right tabular-nums font-medium"
                          >
                            {formatRp(row.totalSavingsContribution)}
                          </DataOriginScope>
                          <DataOriginScope
                            as="td"
                            source={row.contributionOrigin ?? pageDataOrigin}
                            className="px-4 py-3 text-right tabular-nums font-medium"
                          >
                            {formatRp(row.totalTransactionContribution)}
                          </DataOriginScope>
                          <td className="px-4 py-3 text-right tabular-nums font-semibold">
                            <DataOriginValue origin="VIRTUAL_COMPUTED">
                              {formatRp(row.jasaModalAmount)}
                            </DataOriginValue>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums font-semibold">
                            <DataOriginValue origin="VIRTUAL_COMPUTED">
                              {formatRp(row.jasaUsahaAmount)}
                            </DataOriginValue>
                          </td>
                          {showGrossAndNetColumns ? (
                            <>
                              <td className="px-4 py-3 text-right tabular-nums font-semibold">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(row.totalShuReceived)}
                                </DataOriginValue>
                              </td>
                              {showBonOffsetColumns && (
                                <td className="px-4 py-3 text-right tabular-nums">
                                  {(row.bonDeduction ?? 0) > 0 ? (
                                    <div className="inline-flex flex-col items-end">
                                      <span
                                        data-origin-static="true"
                                        className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 border border-amber-300"
                                      >
                                        - {formatRp(row.bonDeduction ?? 0)}
                                      </span>
                                      <span
                                        data-origin-static="true"
                                        className="text-[10px] mt-0.5 font-medium"
                                      >
                                        {(row.remainingBonAfterShu ?? 0) > 0
                                          ? `Sisa bon: ${formatRp(row.remainingBonAfterShu ?? 0)}`
                                          : 'Lunas'}
                                      </span>
                                    </div>
                                  ) : (
                                    <span data-origin-static="true">-</span>
                                  )}
                                </td>
                              )}
                              {showSisaKliringColumn && (
                                <td className="px-4 py-3 text-right tabular-nums">
                                  {(row.sisaKliringDeduction ?? 0) > 0 ? (
                                    <div className="inline-flex flex-col items-end">
                                      <span
                                        data-origin-static="true"
                                        className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-rose-100 border border-rose-300"
                                      >
                                        - {formatRp(row.sisaKliringDeduction ?? 0)}
                                      </span>
                                      <span
                                        data-origin-static="true"
                                        className="text-[10px] mt-0.5 font-medium"
                                      >
                                        {(row.remainingSisaKliringAfterShu ?? 0) > 0
                                          ? `Sisa Utang Setelah SHU: ${formatRp(row.remainingSisaKliringAfterShu ?? 0)}`
                                          : 'Sisa Utang Setelah SHU: Rp 0 (Lunas)'}
                                      </span>
                                    </div>
                                  ) : (
                                    <span data-origin-static="true">-</span>
                                  )}
                                </td>
                              )}
                              <td className="px-4 py-3 text-right tabular-nums font-bold">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatRp(row.netShuPayable ?? row.totalShuReceived)}
                                </DataOriginValue>
                              </td>
                            </>
                          ) : (
                            <td className="px-4 py-3 text-right tabular-nums font-bold">
                              <DataOriginValue origin="VIRTUAL_COMPUTED">
                                {formatRp(row.totalShuReceived)}
                              </DataOriginValue>
                            </td>
                          )}
                          {showExMemberStatusColumn && (
                            <td className="px-4 py-3 text-right whitespace-nowrap">
                              {!row._isExMember ? (
                                <span data-origin-static="true" className="text-[11px] font-medium">
                                  {settings.payout_method === 'CREDIT_SAVINGS'
                                    ? `Kredit Simpanan (${settings.target_deposit_type_code || 'BELANJA'})`
                                    : 'Tunai / Transfer'}
                                </span>
                              ) : isClosedAccrued ? (
                                <div className="inline-flex flex-col items-end gap-1.5">
                                  <span
                                    data-origin-static="true"
                                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 border border-amber-300"
                                  >
                                    Titipan SHU Belum Diambil
                                  </span>
                                  <button
                                    type="button"
                                    data-testid={`claim-accrued-shu-btn-${row.memberId}`}
                                    disabled={claimingMemberId === row.memberId}
                                    onClick={() => handleClaimAccruedShu(row)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shadow-xs cursor-pointer disabled:opacity-50"
                                  >
                                    <Banknote className="w-3 h-3" />
                                    {claimingMemberId === row.memberId
                                      ? 'Memproses...'
                                      : 'Serahkan Tunai'}
                                  </button>
                                </div>
                              ) : row.exMemberPayoutMode === 'OFFSET_TO_DEBT' ? (
                                <span
                                  data-origin-static="true"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 border border-rose-200"
                                >
                                  Kompensasi Utang Kliring
                                </span>
                              ) : row.exMemberPayoutMode === 'ACCRUED_PAYABLE' ? (
                                <span
                                  data-origin-static="true"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 border border-amber-200"
                                >
                                  Titipan SHU (Passiva)
                                </span>
                              ) : (
                                <span
                                  data-origin-static="true"
                                  className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 border border-emerald-200"
                                >
                                  {isClosed ? 'Diserahkan Tunai' : 'Cash Out (Non-Simpanan)'}
                                </span>
                              )}
                            </td>
                          )}
                        </tr>
                        );
                      })
                    )}
                  </tbody>
                  {filteredMemberRows.length > 0 && (
                    <tfoot className="bg-primary/5 border-t-2 border-primary/20">
                      <tr>
                        <td data-origin-static="true" className="px-4 py-3 font-bold text-black text-xs sm:text-sm">
                          {filteredMemberRows.length !== preview.memberRows.length
                            ? `TOTAL (SELURUH HASIL FILTER • ${filteredMemberRows.length} Anggota)`
                            : `TOTAL (${filteredMemberRows.length} Anggota)`}
                        </td>
                        <DataOriginScope
                          as="td"
                          origin={pageDataOrigin}
                          className="px-4 py-3 text-right font-bold tabular-nums"
                        >
                          {formatRp(filteredTotals.savings)}
                        </DataOriginScope>
                        <DataOriginScope
                          as="td"
                          origin={pageDataOrigin}
                          className="px-4 py-3 text-right font-bold tabular-nums"
                        >
                          {formatRp(filteredTotals.transactions)}
                        </DataOriginScope>
                        <td className="px-4 py-3 text-right font-bold tabular-nums">
                          <DataOriginValue origin="VIRTUAL_COMPUTED">
                            {formatRp(filteredTotals.jasaModal)}
                          </DataOriginValue>
                        </td>
                        <td className="px-4 py-3 text-right font-bold tabular-nums">
                          <DataOriginValue origin="VIRTUAL_COMPUTED">
                            {formatRp(filteredTotals.jasaUsaha)}
                          </DataOriginValue>
                        </td>
                        {showGrossAndNetColumns ? (
                          <>
                            <td className="px-4 py-3 text-right font-bold tabular-nums">
                              <DataOriginValue origin="VIRTUAL_COMPUTED">
                                {formatRp(filteredTotals.totalShu)}
                              </DataOriginValue>
                            </td>
                            {showBonOffsetColumns && (
                              <td className="px-4 py-3 text-right font-bold tabular-nums">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {filteredTotals.bonDeduction > 0
                                    ? `- ${formatRp(filteredTotals.bonDeduction)}`
                                    : formatRp(0)}
                                </DataOriginValue>
                              </td>
                            )}
                            {showSisaKliringColumn && (
                              <td className="px-4 py-3 text-right font-bold tabular-nums">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {filteredTotals.sisaKliringDeduction > 0
                                    ? `- ${formatRp(filteredTotals.sisaKliringDeduction)}`
                                    : formatRp(0)}
                                </DataOriginValue>
                              </td>
                            )}
                            <td className="px-4 py-3 text-right font-bold tabular-nums">
                              <DataOriginValue origin="VIRTUAL_COMPUTED">
                                {formatRp(filteredTotals.netShuPayable)}
                              </DataOriginValue>
                            </td>
                          </>
                        ) : (
                          <td className="px-4 py-3 text-right font-bold tabular-nums">
                            <DataOriginValue origin="VIRTUAL_COMPUTED">
                              {formatRp(filteredTotals.totalShu)}
                            </DataOriginValue>
                          </td>
                        )}
                        {showExMemberStatusColumn && (
                          <td
                            data-origin-static="true"
                            className="px-4 py-3 text-right text-[11px] font-semibold"
                          >
                            {exMemberSummary.exMemberCount} Eks-Anggota
                          </td>
                        )}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>

              {filteredMemberRows.length > 0 && (
                <div
                  data-testid="shu-pagination-bar"
                  className="px-5 py-3.5 border-t border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600"
                >
                  <div className="flex flex-wrap items-center gap-2.5">
                    <label htmlFor="shu-page-size-select" className="font-medium text-slate-600">
                      Baris/halaman:
                    </label>
                    <select
                      id="shu-page-size-select"
                      data-testid="shu-page-size-select"
                      aria-label="Baris per halaman"
                      value={shuPageSize}
                      onChange={(e) => setShuPageSize(Number(e.target.value))}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                    >
                      <option value={10}>10</option>
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                    <span>
                      Menampilkan <strong>{shuStartIdx}–{shuEndIdx}</strong> dari{' '}
                      <strong>{filteredMemberRows.length}</strong> anggota
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setShuCurrentPage(1)}
                      disabled={safeShuPage <= 1}
                      aria-label="Halaman pertama"
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <ChevronsLeft className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Awal</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShuCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safeShuPage <= 1}
                      aria-label="Halaman sebelumnya"
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Prev</span>
                    </button>

                    {shuPageNumbers.map((pageNum) => (
                      <button
                        key={pageNum}
                        type="button"
                        onClick={() => setShuCurrentPage(pageNum)}
                        aria-current={pageNum === safeShuPage ? 'page' : undefined}
                        className={`min-w-[28px] px-2 py-1.5 rounded-lg border text-xs font-bold transition-colors cursor-pointer ${
                          pageNum === safeShuPage
                            ? 'bg-primary text-white border-primary shadow-xs'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {pageNum}
                      </button>
                    ))}

                    <button
                      type="button"
                      onClick={() => setShuCurrentPage((p) => Math.min(shuTotalPages, p + 1))}
                      disabled={safeShuPage >= shuTotalPages}
                      aria-label="Halaman berikutnya"
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <span className="hidden sm:inline">Next</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShuCurrentPage(shuTotalPages)}
                      disabled={safeShuPage >= shuTotalPages}
                      aria-label="Halaman terakhir"
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <span className="hidden sm:inline">Akhir</span>
                      <ChevronsRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* 1-CLICK EXECUTION PANEL */}
            {!isClosed && (
              <section
                aria-label="Eksekusi Tutup Buku Satu Klik"
                className="rounded-2xl border border-emerald-300 bg-gradient-to-r from-emerald-50 via-white to-teal-50 p-6 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-emerald-950 flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    Eksekusi Tutup Buku &amp; Pembukaan Saldo Awal {fiscalYear + 1}
                  </h3>
                  <p className="text-xs text-slate-600 max-w-2xl">
                    Satu klik akan mengunci laporan tahun {fiscalYear}, membukukan{' '}
                    {settings.payout_method === 'CASH_PAYOUT'
                      ? `kas keluar Pembagian SHU sebesar ${formatRp(effectiveNetShuCashOut)}`
                      : `kredit simpanan SHU untuk ${enrichedMemberRows.filter((r) => !r._isExMember && (r.netShuPayable ?? r.totalShuReceived) > 0).length} anggota aktif`}
                    {offsetBonFromShu && bonOffsetSummary.totalBonOffset > 0
                      ? `, melunasi Bon Toko sebesar ${formatRp(bonOffsetSummary.totalBonOffset)} (${bonOffsetSummary.affectedMemberCount} anggota)`
                      : ''}
                    {exMemberSummary.totalSisaKliringOffset > 0
                      ? `, memotong Sisa Kliring eks-anggota sebesar ${formatRp(exMemberSummary.totalSisaKliringOffset)} (${exMemberSummary.sisaKliringAffectedCount} eks-anggota)`
                      : ''}
                    {exMemberSummary.exMemberAccruedPayable > 0
                      ? `, mencatat Titipan SHU Belum Diambil sebesar ${formatRp(exMemberSummary.exMemberAccruedPayable)}`
                      : ''}
                    , dan membuka saldo awal tahun buku {fiscalYear + 1} per 1 Januari {fiscalYear + 1}.
                  </p>
                </div>

                <button
                  type="button"
                  data-testid="execute-closing-cta-btn"
                  disabled={!validation.valid || executing}
                  onClick={() => {
                    setConfirmClosingPhrase('');
                    setIsConfirmModalOpen(true);
                  }}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold shadow-md shadow-emerald-900/15 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <Lock className="w-4 h-4" />
                  Eksekusi Tutup Buku Tahun {fiscalYear} &amp; Buka Saldo Awal {fiscalYear + 1}
                </button>
              </section>
            )}
          </>
        )}

        {/* ── RIWAYAT TAHUN BUKU YANG TELAH DITUTUP ── */}
        <section
          aria-label="Riwayat Tutup Buku"
          className="bg-white rounded-2xl border border-outline-variant/30 shadow-sm overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-outline-variant/20 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-primary flex items-center gap-2">
                <Archive className="w-4 h-4 text-indigo-600" />
                Riwayat Tahun Buku yang Telah Ditutup
              </h2>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Arsip resmi tahun buku terkunci (CLOSED) beserta saldo bawaan ke tahun berikutnya
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    Tahun Buku
                  </th>
                  <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    Status
                  </th>
                  <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    Metode Penyaluran
                  </th>
                  <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    SHU Bersih
                  </th>
                  <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    SHU Anggota
                  </th>
                  <th className="text-right px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    Saldo Kas Bawaan (1 Jan)
                  </th>
                  <th className="text-left px-4 py-3 text-[11px] font-bold uppercase tracking-wider">
                    Tanggal Eksekusi
                  </th>
                </tr>
              </thead>
              <tbody>
                {closingsHistory.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-slate-500">
                      Belum ada tahun buku yang ditutup secara permanen.
                    </td>
                  </tr>
                ) : (
                  closingsHistory.map((item) => {
                    const carryCash =
                      item.post_shu_cash_balance ??
                      (item.payout_method === 'CASH_PAYOUT'
                        ? item.closing_cash_balance - item.member_shu_total
                        : item.closing_cash_balance);
                    return (
                      <tr
                        key={item.id}
                        className="border-b border-slate-100 hover:bg-slate-50/60"
                      >
                        <td className="px-4 py-3 font-bold text-primary">
                          <button
                            type="button"
                            onClick={() => setFiscalYear(item.fiscal_year)}
                            className="hover:underline cursor-pointer"
                          >
                            Tahun Buku {item.fiscal_year}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            <Lock className="w-3 h-3" />
                            CLOSED
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          {item.payout_method === 'CASH_PAYOUT'
                            ? 'Tunai / Transfer (Kas Keluar)'
                            : 'Kredit Simpanan Anggota'}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold text-purple-800">
                          {formatRp(item.net_shu_amount)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold text-teal-800">
                          {formatRp(item.member_shu_total)}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums font-bold text-indigo-800">
                          {formatRp(carryCash)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {formatDateId(item.executed_at)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ── MODAL KONFIRMASI EKSEKUSI 1-KLIK TUTUP BUKU ── */}
      {isConfirmModalOpen && preview && !isClosed && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-closing-modal-title"
            className="bg-white rounded-2xl w-full max-w-xl overflow-hidden shadow-2xl border border-emerald-200"
          >
            <div className="p-5 border-b border-emerald-100 bg-emerald-50/70 flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="confirm-closing-modal-title"
                    className="text-base font-bold text-emerald-950"
                  >
                    Konfirmasi Tutup Buku Tahun {fiscalYear} &amp; Buka Saldo Awal {fiscalYear + 1}
                  </h3>
                  <p className="text-xs text-emerald-800 mt-0.5">
                    Pastikan hasil keputusan RAT telah sesuai sebelum mengunci tahun buku.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={executing}
                onClick={() => {
                  setIsConfirmModalOpen(false);
                  setConfirmClosingPhrase('');
                }}
                aria-label="Tutup modal konfirmasi"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs sm:text-sm text-slate-700">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                <div className="flex justify-between">
                  <span>SHU Bersih Tahun Buku {fiscalYear}:</span>
                  <strong className="text-purple-900">{formatRp(preview.netShuAmount)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Cadangan Modal ({settings.reserve_fund_pct}%):</span>
                  <strong className="text-emerald-800">{formatRp(preview.reserveFundAmount)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>Bagian SHU Anggota ({settings.member_shu_pct}%):</span>
                  <strong className="text-teal-800">{formatRp(preview.memberShuTotal)}</strong>
                </div>
                {offsetBonFromShu && bonOffsetSummary.totalBonOffset > 0 && (
                  <>
                    <div className="flex justify-between text-amber-800">
                      <span>Potong Pelunasan Bon Toko ({bonOffsetSummary.affectedMemberCount} anggota):</span>
                      <strong>- {formatRp(bonOffsetSummary.totalBonOffset)}</strong>
                    </div>
                    <div className="flex justify-between text-emerald-800">
                      <span>
                        {settings.payout_method === 'CASH_PAYOUT'
                          ? 'SHU Bersih Dibayarkan Tunai (Kas Keluar):'
                          : 'SHU Bersih Dikreditkan ke Simpanan:'}
                      </span>
                      <strong>
                        {formatRp(
                          settings.payout_method === 'CASH_PAYOUT'
                            ? effectiveNetShuCashOut
                            : bonOffsetSummary.totalNetCashShuOut
                        )}
                      </strong>
                    </div>
                  </>
                )}
                {settings.other_fund_pct > 0 && (
                  <div className="flex justify-between">
                    <span>Dana Pengurus/Sosial ({settings.other_fund_pct}%):</span>
                    <strong>{formatRp(preview.otherFundAmount)}</strong>
                  </div>
                )}
                <div className="pt-2 border-t border-slate-200 flex justify-between">
                  <span>Metode Penyaluran SHU (Anggota Aktif):</span>
                  <strong className="text-slate-900">
                    {settings.payout_method === 'CASH_PAYOUT'
                      ? 'Tunai / Transfer (Kas Keluar)'
                      : `Kredit ke Simpanan (${settings.target_deposit_type_code})`}
                  </strong>
                </div>
                {exMemberSummary.totalSisaKliringOffset > 0 && (
                  <div className="flex justify-between text-rose-800">
                    <span>
                      Auto-Offset Sisa Kliring ({exMemberSummary.sisaKliringAffectedCount} eks-anggota):
                    </span>
                    <strong>- {formatRp(exMemberSummary.totalSisaKliringOffset)}</strong>
                  </div>
                )}
                <div className="flex justify-between">
                  <span>Mode Sisa SHU Eks-Anggota:</span>
                  <strong className="text-slate-900">
                    {exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
                      ? 'Titipan SHU Belum Diambil (Catat Kewajiban Passiva)'
                      : 'Dibayarkan Tunai Langsung (Cash Out)'}
                  </strong>
                </div>
                {exMemberSummary.exMemberAccruedPayable > 0 && (
                  <div className="flex justify-between text-amber-800">
                    <span>Titipan SHU Belum Diambil (Passiva):</span>
                    <strong>{formatRp(exMemberSummary.exMemberAccruedPayable)}</strong>
                  </div>
                )}
                <div className="flex justify-between text-slate-600">
                  <span>Arsip monthly_summary_json pinjaman lunas yang akan diringkas:</span>
                  <strong>{preview.prunedLoansCandidateCount ?? 0} akad</strong>
                </div>
              </div>

              <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-1.5 text-xs text-indigo-900">
                <p className="font-bold">Dampak Saldo Awal 1 Januari {fiscalYear + 1}:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    Saldo Kas Awal Tahun Baru: <strong>{formatRp(effectivePostShuCashBalance)}</strong>
                  </li>
                  <li>
                    Saldo Simpanan Anggota Bawaan: <strong>{formatRp(effectivePostShuMemberSavings)}</strong>
                  </li>
                  <li>
                    Piutang Pinjaman &amp; Bon Toko dibawa:{' '}
                    <strong>
                      {formatRp(
                        preview.closingLoanReceivable +
                          Math.max(0, preview.closingStoreReceivable - bonOffsetSummary.totalBonOffset)
                      )}
                    </strong>
                  </li>
                  <li>
                    Akun Pendapatan, HPP, Beban &amp; SHU Tahun {fiscalYear + 1} dimulai dari <strong>Rp 0</strong>.
                  </li>
                </ul>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Setelah dieksekusi, Tahun Buku {fiscalYear} berstatus <strong>CLOSED (terkunci)</strong> dan tidak dapat ditutup ulang.
                </span>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
                <label
                  htmlFor="confirm-closing-phrase-input"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Untuk menghindari ketidaksengajaan, ketik ulang teks berikut untuk melanjutkan:
                </label>
                <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-100 px-3 py-1.5 border border-slate-200">
                  <code className="text-xs font-bold tracking-wide text-slate-900 select-all">
                    {expectedConfirmPhrase}
                  </code>
                  {isConfirmPhraseMatched && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Cocok
                    </span>
                  )}
                </div>
                <input
                  id="confirm-closing-phrase-input"
                  data-testid="confirm-closing-phrase-input"
                  type="text"
                  value={confirmClosingPhrase}
                  onChange={(e) => setConfirmClosingPhrase(e.target.value)}
                  disabled={executing}
                  autoComplete="off"
                  placeholder={`Ketik ${expectedConfirmPhrase}`}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="p-4 px-5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={executing}
                onClick={() => {
                  setIsConfirmModalOpen(false);
                  setConfirmClosingPhrase('');
                }}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="confirm-execute-closing-btn"
                disabled={executing || !isConfirmPhraseMatched}
                onClick={handleExecuteClosing}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold shadow-sm cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Lock className="w-4 h-4" />
                {executing ? 'Memproses Tutup Buku...' : 'Ya, Eksekusi Tutup Buku Sekarang'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MODAL JURNAL PENYESUAIAN AWAL TAHUN BUKU BARU (PASCA-RAT) ── */}
      {adjModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="prior-adj-modal-title"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden">
            <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-purple-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-700 text-white flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="prior-adj-modal-title" className="text-base font-bold text-purple-950">
                    Jurnal Penyesuaian Awal Tahun {fiscalYear + 1}
                  </h3>
                  <p className="text-xs text-purple-800">
                    Tanggal Efektif: <strong>01 Januari {fiscalYear + 1}</strong> (Koreksi Pasca-RAT {fiscalYear})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={savingAdj}
                onClick={() => setAdjModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-sm max-h-[75vh] overflow-y-auto">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Objek Penyesuaian
                </label>
                <select
                  value={adjTarget}
                  onChange={(e) => setAdjTarget(e.target.value as PriorYearAdjustmentTarget)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                >
                  <option value="CASH_VAULT">Koreksi Saldo Kas Brankas</option>
                  <option value="MEMBER_SAVINGS">Koreksi Saldo Simpanan Anggota</option>
                  <option value="RESERVE_EQUITY">Koreksi Cadangan Modal (Non-Kas)</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Arah Koreksi
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setAdjDirection('INCREASE')}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                      adjDirection === 'INCREASE'
                        ? 'bg-emerald-50 border-emerald-500 text-emerald-800'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Penambahan (+)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdjDirection('DECREASE')}
                    className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer transition-colors ${
                      adjDirection === 'DECREASE'
                        ? 'bg-rose-50 border-rose-500 text-rose-800'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Pengurangan (-)
                  </button>
                </div>
              </div>

              {adjTarget === 'MEMBER_SAVINGS' && (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Cari &amp; Pilih Anggota
                    </label>
                    <input
                      type="text"
                      value={adjMemberSearch}
                      onChange={(e) => setAdjMemberSearch(e.target.value)}
                      placeholder="Ketik NRP atau Nama Anggota..."
                      className="w-full px-3 py-1.5 mb-2 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                    />
                    <select
                      value={adjMemberId}
                      onChange={(e) => setAdjMemberId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                    >
                      <option value="">-- Pilih Anggota --</option>
                      {filteredMemberOptions.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.nrp ? `${m.nrp} — ` : ''}{m.nama}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Jenis Simpanan
                    </label>
                    <select
                      value={adjDepositTypeCode}
                      onChange={(e) => setAdjDepositTypeCode(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                    >
                      <option value="POKOK">Simpanan Pokok (POKOK)</option>
                      <option value="WAJIB">Simpanan Wajib (WAJIB)</option>
                      <option value="BELANJA">Simpanan Belanja (BELANJA)</option>
                      <option value="LEBARAN">Simpanan Lebaran (LEBARAN)</option>
                    </select>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Nominal Koreksi (Rp)
                </label>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={adjAmount}
                  onChange={(e) => setAdjAmount(e.target.value)}
                  placeholder="Contoh: 500000"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  No. Berita Acara / Referensi Koreksi
                </label>
                <input
                  type="text"
                  value={adjReferenceNo}
                  onChange={(e) => setAdjReferenceNo(e.target.value)}
                  placeholder={`Contoh: BA-KOR/01/${fiscalYear + 1}`}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Uraian Alasan Penyesuaian
                </label>
                <textarea
                  rows={3}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Jelaskan kesalahan pencatatan yang dikoreksi dan dasar berita acaranya..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500/30"
                />
              </div>
            </div>

            <div className="p-4 px-5 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={savingAdj}
                onClick={() => setAdjModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="save-prior-adjustment-btn"
                disabled={savingAdj}
                onClick={handleSaveAdjustment}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 text-white text-xs sm:text-sm font-bold shadow-sm cursor-pointer disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                {savingAdj ? 'Menyimpan...' : 'Simpan Jurnal Penyesuaian'}
              </button>
            </div>
          </div>
        </div>
      )}
          </DataOriginScope>
    </AdminLayout>
  );
}
