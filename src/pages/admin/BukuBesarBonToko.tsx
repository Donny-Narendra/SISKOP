import React, { useState, useEffect, useMemo, useRef } from 'react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import { markDataOrigin, peekDataOrigin } from '../../utils/dataOrigin';
import {
  CreditCard,
  Receipt,
  FileSpreadsheet,
  Printer,
  RotateCw,
  Search,
  Filter,
  ShoppingCart,
  Users,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  X,
  Eye,
  Loader2,
  Calendar,
  AlertCircle,
  AlertTriangle,
  TrendingDown,
  TrendingUp,
  CheckCircle2,
  Clock,
  Layers,
  List,
  Link2,
  Coins,
} from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import { formatTanggalLahirWithAge } from '../../utils/dateUtils';
import { useFeedback } from '../../context/FeedbackContext';
import {
  getStoreCreditLedger,
  exportStoreCreditToExcel,
  exportStoreCreditBillingBySatkerExcel,
  getAllStoreCreditCycles,
  buildStoreCreditSummaryFromCycles,
  buildStoreCreditLedgerFromCycles,
  mapFlexibleCreditToStoreCreditPlan,
  extractParentInvoiceFromNotes,
  extractInstallmentPeriodNumber,
  StoreCreditSummary,
  StoreCreditLedgerItem,
  StoreCreditFilter,
  StoreCreditPlanWithSchedules,
} from '../../services/storeCreditLedgerService';
import { getSyncedMembers } from '../../services/memberService';
import { getServerSyncVersions } from '../../utils/masterSyncCache';
import {
  getFlexibleCreditDetail,
  getSyncedActiveFlexibleCredits,
  type FlexibleCreditRecord,
} from '../../services/flexibleCreditService';
import {
  buildSatkerOptions,
  matchesSatkerFilter,
  SATKER_ALL,
  SATKER_UNASSIGNED,
} from '../../utils/satkerHelper';
import { getSaleReceiptDetail } from '../../services/retail-report.service';
import type { SaleDetail } from '../../services/shoppingSavingsLedgerService';
import StoreCreditScheduleModal from '../../components/pos/StoreCreditScheduleModal';
import BayarBonModal from '../../components/pos/BayarBonModal';

interface MemberOption {
  id: string;
  nama: string;
  nrp: string;
  satker?: string | null;
  nomor_referensi?: string | null;
}

interface LedgerInvoiceGroup {
  groupKey: string;
  parentSale: StoreCreditLedgerItem | null;
  parentInvoiceNo: string;
  member_id: string;
  member_name: string;
  member_nrp: string;
  member_satker?: string | null;
  member_tanggal_lahir?: string | null;
  children: StoreCreditLedgerItem[];
  totalDebit: number;
  totalPaid: number;
  remainingDebt: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID';
  progressLabel: string;
}

function getTodayJakartaYmd(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getBonDueDateStatus(
  dueDate: string | null | undefined,
  remainingBalance: number,
  status?: 'ACTIVE' | 'PAID'
): {
  tone: 'paid' | 'overdue' | 'due_soon' | 'normal';
  diffDays: number | null;
  badgeText: string;
} {
  if (status === 'PAID' || remainingBalance <= 0) {
    return { tone: 'paid', diffDays: null, badgeText: 'Lunas' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return { tone: 'normal', diffDays: null, badgeText: 'Berjalan' };
  }
  const today = getTodayJakartaYmd();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );
  if (diffDays < 0) {
    return {
      tone: 'overdue',
      diffDays,
      badgeText: `Overdue ${Math.abs(diffDays)} hr`,
    };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      diffDays,
      badgeText: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Sisa ${diffDays} hr`,
    };
  }
  return { tone: 'normal', diffDays, badgeText: `${diffDays} hr lagi` };
}

const formatEffectiveLedgerDate = (dateStr: string) => {
  const ymd = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/)?.[0];
  if (ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  return new Date(dateStr).toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatLedgerTimeOrInputNote = (item: {
  date: string;
  created_at?: string;
  transaction_date?: string | null;
}) => {
  const effYmd =
    item.transaction_date || String(item.date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/)?.[0];
  const createdRaw = item.created_at || item.date;
  const createdYmd = createdRaw
    ? (() => {
        const d = new Date(createdRaw);
        if (Number.isNaN(d.getTime())) return '';
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })()
    : '';
  if (effYmd && createdYmd && effYmd !== createdYmd) {
    return `Diinput: ${new Date(createdRaw).toLocaleDateString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })}`;
  }
  const hasExplicitTime = !/^\d{4}-\d{2}-\d{2}$/.test(String(item.date || '').trim());
  if (!hasExplicitTime) return 'Tgl Efektif Periode';
  return `${new Date(item.date).toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  })} WIB`;
};

const getInitialMonthRange = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);

  const formatYMD = (d: Date) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  return {
    startDate: formatYMD(firstDay),
    endDate: formatYMD(lastDay),
  };
};

export default function BukuBesarBonToko() {
  const { showToast } = useFeedback();

  // Summary State
  const [summary, setSummary] = useState<StoreCreditSummary>({
    totalCreditSales: 0,
    totalPaid: 0,
    outstandingDebt: 0,
    activeDebtorCount: 0,
    totalTransactions: 0,
  });

  // Master Data & Filter States
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>('all');
  const [selectedSatker, setSelectedSatker] = useState<string>(SATKER_ALL);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'UNPAID' | 'PAID'>('ALL');
  const [cycleScope, setCycleScope] = useState<'ACTIVE' | 'PAID' | 'ALL'>('ACTIVE');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Cycles & Ledger Items States
  const [bonCycles, setBonCycles] = useState<FlexibleCreditRecord[]>([]);
  const [ledgerItems, setLedgerItems] = useState<StoreCreditLedgerItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isExportingSatkerBill, setIsExportingSatkerBill] = useState<boolean>(false);

  const satkerSummary = useMemo(() => buildSatkerOptions(members), [members]);
  const memberLookupById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members]
  );

  // Pagination State
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(25);

  // Modal Detail Struk POS State
  const [selectedSaleDetail, setSelectedSaleDetail] = useState<SaleDetail | null>(null);
  const [isLoadingSaleDetail, setIsLoadingSaleDetail] = useState<boolean>(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState<boolean>(false);

  // Tab & Modals State
  const [activeTab, setActiveTab] = useState<'cycles' | 'ledger'>('cycles');
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState<boolean>(false);
  const [selectedPlanForSchedule, setSelectedPlanForSchedule] =
    useState<StoreCreditPlanWithSchedules | null>(null);

  // BayarBonModal State
  const [isBayarModalOpen, setIsBayarModalOpen] = useState<boolean>(false);
  const [bayarTargetCycle, setBayarTargetCycle] = useState<FlexibleCreditRecord | null>(null);

  // Parent-Child View Mode & Collapse State
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  // Ref untuk Cetak
  const printAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    loadLedgerData();
  }, [selectedMemberId, statusFilter, cycleScope, startDate, endDate]);

  const loadLedgerData = async (forceRefresh = false) => {
    setIsLoading(true);
    try {
      const effectiveCycleMode: 'ACTIVE' | 'PAID' | 'ALL' =
        statusFilter === 'PAID'
          ? 'PAID'
          : statusFilter === 'UNPAID'
            ? 'ACTIVE'
            : cycleScope;

      // Prefetch versi sinkronisasi 'anggota' & 'flexible_credits' dalam 1 request tunggal
      const prefetchedVersions = forceRefresh
        ? undefined
        : await getServerSyncVersions(['anggota', 'flexible_credits']).catch(
            () => undefined
          );

      const filterPayload: StoreCreditFilter = {
        memberId: selectedMemberId !== 'all' ? selectedMemberId : undefined,
        statusFilter,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        searchQuery,
      };

      const membersPromise = getSyncedMembers({
        forceRefresh,
        prefetchedVersions,
      }).catch((err: any) => {
        console.warn('Exception getSyncedMembers:', err?.message || err);
        return [] as any[];
      });

      if (effectiveCycleMode === 'ACTIVE') {
        // Siklus ACTIVE (default): 0 panggilan /api/members & 0 panggilan /api/store-credit saat warm/cooldown!
        const [syncedMembers, activeCycles] = await Promise.all([
          membersPromise,
          getSyncedActiveFlexibleCredits({
            creditType: 'BON_TOKO',
            forceRefresh,
            prefetchedVersions,
          }),
        ]);

        const sortedMembers: MemberOption[] = (syncedMembers || [])
          .map((m: any) => ({
            id: m.id,
            nama: m.nama || 'Tanpa Nama',
            nrp: m.nrp || '-',
            satker: m.satker ?? null,
            nomor_referensi: m.nomor_referensi ?? null,
          }))
          .sort((a, b) => a.nama.localeCompare(b.nama, 'id-ID'));
        setMembers(sortedMembers);

        const freshMemberMap = new Map(
          (syncedMembers || []).map((m: any) => [
            m.id,
            {
              nama: m.nama,
              nrp: m.nrp,
              satker: m.satker ?? null,
              nomor_referensi: m.nomor_referensi ?? null,
              tanggal_lahir: m.tanggal_lahir ?? null,
            },
          ])
        );

        const safeCycles = activeCycles || [];
        setBonCycles(safeCycles);
        setSummary(buildStoreCreditSummaryFromCycles(safeCycles));
        const derivedLedger = buildStoreCreditLedgerFromCycles(
          safeCycles,
          filterPayload,
          freshMemberMap
        );
        setLedgerItems(derivedLedger.items);
      } else {
        // Cakupan riwayat PAID / ALL: baca arsip via cache 15 dtk
        const [syncedMembers, archiveCycles, ledgerResult] = await Promise.all([
          membersPromise,
          getAllStoreCreditCycles(effectiveCycleMode, { forceRefresh }),
          getStoreCreditLedger(filterPayload, { forceRefresh }),
        ]);

        const sortedMembers: MemberOption[] = (syncedMembers || [])
          .map((m: any) => ({
            id: m.id,
            nama: m.nama || 'Tanpa Nama',
            nrp: m.nrp || '-',
            satker: m.satker ?? null,
            nomor_referensi: m.nomor_referensi ?? null,
          }))
          .sort((a, b) => a.nama.localeCompare(b.nama, 'id-ID'));
        setMembers(sortedMembers);

        const safeCycles = archiveCycles || [];
        setBonCycles(safeCycles);
        setSummary(
          safeCycles.length > 0
            ? buildStoreCreditSummaryFromCycles(safeCycles)
            : ledgerResult.summary
        );
        setLedgerItems(ledgerResult.items);
      }

      setCurrentPage(1);
    } catch (err: any) {
      console.error('Gagal memuat buku besar bon toko:', err);
      showToast('Gagal memuat buku besar bon toko', 'error');
    } finally {
      setIsLoading(false);
    }
  };

  const activePlans = useMemo(
    () =>
      bonCycles
        .filter((c) => c.status === 'ACTIVE')
        .map((c) => mapFlexibleCreditToStoreCreditPlan(c)),
    [bonCycles]
  );

  // Lookup active plan by member_id for quick access from ledger rows
  const activePlanByMemberId = useMemo(() => {
    const map = new Map<string, StoreCreditPlanWithSchedules>();
    activePlans.forEach((plan) => {
      if (plan.member_id && !map.has(plan.member_id)) {
        map.set(plan.member_id, plan);
      }
    });
    return map;
  }, [activePlans]);

  // Filtered cycles for Mesin 3 Cycles tab
  const filteredCycles = useMemo(() => {
    const hasSearch = Boolean(searchQuery.trim());
    const q = searchQuery.toLowerCase().trim();
    return bonCycles
      .filter((cycle) => {
        if (selectedMemberId !== 'all' && cycle.member_id !== selectedMemberId) {
          return false;
        }
        if (statusFilter === 'UNPAID' && (cycle.status !== 'ACTIVE' || cycle.remaining_balance <= 0)) {
          return false;
        }
        if (statusFilter === 'PAID' && cycle.status !== 'PAID' && cycle.remaining_balance > 0) {
          return false;
        }
        const memberMeta = cycle.member_id ? memberLookupById.get(cycle.member_id) : undefined;
        const satkerVal = cycle.member_satker ?? memberMeta?.satker ?? null;
        if (!matchesSatkerFilter(satkerVal, selectedSatker)) {
          return false;
        }
        if (startDate && cycle.last_addition_date && cycle.last_addition_date < startDate) {
          return false;
        }
        if (endDate && cycle.opened_date && cycle.opened_date > endDate) {
          return false;
        }
        if (!hasSearch) return true;
        const name = (cycle.member_nama || memberMeta?.nama || '').toLowerCase();
        const nrp = (cycle.member_nrp || memberMeta?.nrp || '').toLowerCase();
        const due = (cycle.due_date || '').toLowerCase();
        const refs = (cycle.additions || [])
          .map((a) => String(a.ref || '').toLowerCase())
          .join(' ');
        return (
          name.includes(q) ||
          nrp.includes(q) ||
          due.includes(q) ||
          refs.includes(q) ||
          (satkerVal && satkerVal.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'ACTIVE' ? -1 : 1;
        return String(a.due_date || '').localeCompare(String(b.due_date || ''));
      });
  }, [
    bonCycles,
    selectedMemberId,
    statusFilter,
    selectedSatker,
    startDate,
    endDate,
    searchQuery,
    memberLookupById,
  ]);

  const enrichedItems = useMemo(() => {
    const saleRefBySaleId = new Map<string, string>();
    const memberSalesMap = new Map<string, StoreCreditLedgerItem[]>();

    ledgerItems.forEach((item) => {
      if (item.source_type === 'sale') {
        if (item.sale_id) {
          saleRefBySaleId.set(item.sale_id, item.reference_no);
        }
        if (item.member_id) {
          const list = memberSalesMap.get(item.member_id) || [];
          list.push(item);
          memberSalesMap.set(item.member_id, list);
        }
      }
    });

    return ledgerItems.map((item) => {
      const origin = peekDataOrigin(item);
      const derivedPeriod =
        item.period_number ?? extractInstallmentPeriodNumber(item.reference_no, item.notes);
      const memberMeta = item.member_id ? memberLookupById.get(item.member_id) : undefined;
      const memberSatker = item.member_satker ?? memberMeta?.satker ?? null;
      const memberRef = item.member_nomor_referensi ?? memberMeta?.nomor_referensi ?? null;

      if (item.source_type === 'sale') {
        const enriched = {
          ...item,
          member_satker: memberSatker,
          member_nomor_referensi: memberRef,
          parent_invoice_no: item.parent_invoice_no || item.reference_no,
          period_number: derivedPeriod,
        };
        return origin ? markDataOrigin(enriched, origin) : enriched;
      }

      let parentInvoice =
        item.parent_invoice_no ||
        extractParentInvoiceFromNotes(item.notes) ||
        (item.sale_id ? saleRefBySaleId.get(item.sale_id) : undefined);

      if (!parentInvoice && item.member_id) {
        const plan = activePlanByMemberId.get(item.member_id);
        if (plan?.latest_sale_id && saleRefBySaleId.has(plan.latest_sale_id)) {
          parentInvoice = saleRefBySaleId.get(plan.latest_sale_id);
        }
      }

      if (!parentInvoice && item.member_id) {
        const memberSales = memberSalesMap.get(item.member_id) || [];
        if (memberSales.length === 1) {
          parentInvoice = memberSales[0].reference_no;
        } else if (memberSales.length > 1) {
          const payTime = new Date(item.date).getTime();
          const priorSales = memberSales.filter((s) => new Date(s.date).getTime() <= payTime);
          parentInvoice =
            priorSales.length > 0
              ? priorSales[priorSales.length - 1].reference_no
              : memberSales[memberSales.length - 1].reference_no;
        }
      }

      const enriched = {
        ...item,
        member_satker: memberSatker,
        member_nomor_referensi: memberRef,
        parent_invoice_no: parentInvoice,
        period_number: derivedPeriod,
      };
      return origin ? markDataOrigin(enriched, origin) : enriched;
    });
  }, [ledgerItems, activePlanByMemberId, memberLookupById]);

  // Client-side Satker & text search filtering for ledger tab
  const filteredItems = useMemo(() => {
    const hasSearch = Boolean(searchQuery.trim());
    const q = searchQuery.toLowerCase().trim();
    return enrichedItems.filter((item) => {
      if (!matchesSatkerFilter(item.member_satker, selectedSatker)) {
        return false;
      }
      if (!hasSearch) return true;
      return (
        item.member_name.toLowerCase().includes(q) ||
        item.member_nrp.toLowerCase().includes(q) ||
        item.reference_no.toLowerCase().includes(q) ||
        (item.member_satker && item.member_satker.toLowerCase().includes(q)) ||
        (item.parent_invoice_no && item.parent_invoice_no.toLowerCase().includes(q)) ||
        (item.notes && item.notes.toLowerCase().includes(q)) ||
        (item.cashier_name && item.cashier_name.toLowerCase().includes(q))
      );
    });
  }, [enrichedItems, searchQuery, selectedSatker]);

  // Filtered active plans for Satker export
  const filteredPlans = useMemo(() => {
    const hasSearch = Boolean(searchQuery.trim());
    const q = searchQuery.toLowerCase().trim();
    return activePlans.filter((p) => {
      const memberMeta = p.member_id ? memberLookupById.get(p.member_id) : undefined;
      const satkerVal = p.anggota?.satker ?? memberMeta?.satker ?? null;
      if (!matchesSatkerFilter(satkerVal, selectedSatker)) {
        return false;
      }
      if (!hasSearch) return true;
      const name = p.anggota?.nama?.toLowerCase() || '';
      const nrp = p.anggota?.nrp?.toLowerCase() || '';
      return name.includes(q) || nrp.includes(q);
    });
  }, [activePlans, searchQuery, selectedSatker, memberLookupById]);

  const displayedSummary = useMemo<StoreCreditSummary>(() => {
    if (selectedSatker === SATKER_ALL) return summary;
    const perMember = new Map<string, { debit: number; credit: number }>();
    let totalCreditSales = 0;
    let totalPaid = 0;
    for (const item of filteredItems) {
      totalCreditSales += Number(item.debit || 0);
      totalPaid += Number(item.credit || 0);
      if (item.member_id) {
        const cur = perMember.get(item.member_id) || { debit: 0, credit: 0 };
        cur.debit += Number(item.debit || 0);
        cur.credit += Number(item.credit || 0);
        perMember.set(item.member_id, cur);
      }
    }
    let outstandingDebt = 0;
    let activeDebtorCount = 0;
    for (const val of perMember.values()) {
      const rem = Math.max(0, val.debit - val.credit);
      if (rem > 0) {
        outstandingDebt += rem;
        activeDebtorCount += 1;
      }
    }
    return {
      totalCreditSales,
      totalPaid,
      outstandingDebt,
      activeDebtorCount,
      totalTransactions: filteredItems.length,
    };
  }, [selectedSatker, summary, filteredItems]);

  // Parent-Child Grouping by Parent Invoice
  const groupedLedger = useMemo<LedgerInvoiceGroup[]>(() => {
    const groupMap = new Map<string, LedgerInvoiceGroup>();
    const orderedGroups: LedgerInvoiceGroup[] = [];

    filteredItems.forEach((item) => {
      if (item.source_type === 'sale') {
        const key = groupMap.has(item.reference_no)
          ? `${item.reference_no}-${item.id}`
          : item.reference_no;
        const group: LedgerInvoiceGroup = {
          groupKey: key,
          parentSale: item,
          parentInvoiceNo: item.reference_no,
          member_id: item.member_id,
          member_name: item.member_name,
          member_nrp: item.member_nrp,
          member_satker: item.member_satker ?? null,
          member_tanggal_lahir: item.member_tanggal_lahir,
          children: [],
          totalDebit: item.debit,
          totalPaid: 0,
          remainingDebt: item.debit,
          status: item.status,
          progressLabel: '',
        };
        groupMap.set(key, group);
        orderedGroups.push(group);
      }
    });

    filteredItems.forEach((item) => {
      if (item.source_type === 'payment') {
        const refInvoice = item.parent_invoice_no;
        let targetGroup = refInvoice ? groupMap.get(refInvoice) : undefined;

        if (!targetGroup) {
          const fallbackKey = refInvoice
            ? `orphan-inv-${refInvoice}`
            : `orphan-member-${item.member_id || 'unknown'}`;
          targetGroup = groupMap.get(fallbackKey);

          if (!targetGroup) {
            targetGroup = {
              groupKey: fallbackKey,
              parentSale: null,
              parentInvoiceNo: refInvoice || 'Pelunasan Historis',
              member_id: item.member_id,
              member_name: item.member_name,
              member_nrp: item.member_nrp,
              member_satker: item.member_satker ?? null,
              member_tanggal_lahir: item.member_tanggal_lahir,
              children: [],
              totalDebit: 0,
              totalPaid: 0,
              remainingDebt: 0,
              status: 'PAID',
              progressLabel: '',
            };
            groupMap.set(fallbackKey, targetGroup);
            orderedGroups.push(targetGroup);
          }
        }

        targetGroup.children.push(item);
      }
    });

    orderedGroups.forEach((group) => {
      group.children.sort((a, b) => {
        const pa = a.period_number ?? 9999;
        const pb = b.period_number ?? 9999;
        if (pa !== pb) return pa - pb;
        return new Date(a.date).getTime() - new Date(b.date).getTime();
      });

      group.totalPaid = group.children.reduce((sum, c) => sum + c.credit, 0);

      if (group.parentSale) {
        group.remainingDebt = Math.max(0, group.totalDebit - group.totalPaid);
        if (group.remainingDebt <= 0 && group.totalDebit > 0) {
          group.status = 'PAID';
        } else if (group.totalPaid > 0) {
          group.status = 'PARTIAL';
        } else {
          group.status = 'UNPAID';
        }
      } else {
        const lastChild = group.children[group.children.length - 1];
        group.remainingDebt = lastChild ? lastChild.running_debt : 0;
        group.status = group.remainingDebt === 0 ? 'PAID' : 'PARTIAL';
      }

      if (group.children.length > 0) {
        group.progressLabel =
          group.remainingDebt === 0
            ? `Lunas (${group.children.length} Angsuran)`
            : `${group.children.length} Angsuran`;
      } else if (group.parentSale) {
        group.progressLabel = group.status === 'PAID' ? 'Lunas' : 'Belum Ada Angsuran';
      }
    });

    return orderedGroups;
  }, [filteredItems]);

  const toggleGroupCollapse = (groupKey: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const handleFilterByInvoice = (invoiceNo: string) => {
    setSearchQuery(invoiceNo);
    setCurrentPage(1);
  };

  // Pagination calculation
  const activeTotalCount =
    activeTab === 'cycles'
      ? filteredCycles.length
      : viewMode === 'grouped'
        ? groupedLedger.length
        : filteredItems.length;
  const totalPages = Math.max(1, Math.ceil(activeTotalCount / pageSize));
  const paginatedCycles = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredCycles.slice(start, start + pageSize);
  }, [filteredCycles, currentPage, pageSize]);
  const paginatedItems = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, currentPage, pageSize]);
  const paginatedGroups = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return groupedLedger.slice(start, start + pageSize);
  }, [groupedLedger, currentPage, pageSize]);

  // Aggregate totals for visible filtered items
  const aggregatedTotals = useMemo(() => {
    let totalDebit = 0;
    let totalCredit = 0;
    filteredItems.forEach((item) => {
      totalDebit += item.debit;
      totalCredit += item.credit;
    });
    return {
      totalDebit,
      totalCredit,
      netOutstanding: Math.max(0, totalDebit - totalCredit),
    };
  }, [filteredItems]);

  // Handle Export Excel
  const handleExportExcel = async () => {
    if (filteredItems.length === 0) {
      showToast('Tidak ada data mutasi piutang untuk diekspor', 'warning');
      return;
    }

    setIsExporting(true);
    try {
      const selectedMember = members.find((m) => m.id === selectedMemberId);
      const memberName = selectedMember
        ? `${selectedMember.nama} (${selectedMember.nrp})`
        : 'Semua Anggota';

      let statusLabel = 'Semua Status';
      if (statusFilter === 'UNPAID') statusLabel = 'Belum Lunas / Sebagian';
      if (statusFilter === 'PAID') statusLabel = 'Hanya Lunas';

      await exportStoreCreditToExcel(filteredItems, {
        memberName,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        statusLabel,
      });

      showToast('Buku besar bon toko berhasil diekspor ke Excel', 'success');
    } catch (err: any) {
      console.error('Gagal ekspor Excel:', err);
      showToast('Terjadi kesalahan saat mengekspor ke Excel', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  // Handle Ekspor Tagihan Bon per Satker (.xlsx)
  const handleExportSatkerBillingExcel = async () => {
    if (filteredItems.length === 0 && filteredPlans.length === 0) {
      showToast('Tidak ada data tagihan bon toko untuk diekspor', 'warning');
      return;
    }

    setIsExportingSatkerBill(true);
    try {
      const periodLabel =
        startDate || endDate
          ? `${startDate || 'Awal'}_sd_${endDate || 'Sekarang'}`
          : new Date().toISOString().slice(0, 7);
      const res = await exportStoreCreditBillingBySatkerExcel({
        items: filteredItems,
        activePlans: filteredPlans,
        selectedSatker,
        periodLabel,
      });
      showToast(
        `Tagihan bon toko Satker berhasil diekspor (${res.exportedCount} anggota)`,
        'success'
      );
    } catch (err: any) {
      console.error('Gagal ekspor tagihan bon per Satker:', err);
      showToast('Terjadi kesalahan saat mengekspor tagihan bon per Satker', 'error');
    } finally {
      setIsExportingSatkerBill(false);
    }
  };

  // Handle Print
  const handlePrint = () => {
    window.print();
  };

  // Handle click on POS Receipt
  const handleOpenReceipt = async (invoiceNo: string) => {
    setIsReceiptModalOpen(true);
    setIsLoadingSaleDetail(true);
    setSelectedSaleDetail(null);
    try {
      const matched = ledgerItems.find(
        (it) => it.sale_id && (it.reference_no === invoiceNo || it.parent_invoice_no === invoiceNo)
      );
      if (!matched?.sale_id) {
        showToast('Data rincian struk tidak ditemukan', 'warning');
        return;
      }

      const receipt = await getSaleReceiptDetail(matched.sale_id);
      if (receipt) {
        setSelectedSaleDetail({
          id: receipt.id,
          sale_number: receipt.sale_number,
          created_at: receipt.created_at || receipt.transaction_date || new Date().toISOString(),
          cashier_name: receipt.cashier_name,
          member_name: receipt.member?.nama || matched.member_name || 'Anggota',
          member_nrp: receipt.member?.nrp || matched.member_nrp || '-',
          subtotal: receipt.subtotal,
          discount: receipt.discount,
          total_amount: receipt.total_amount,
          paid_amount: receipt.total_amount,
          paid_cash: receipt.paid_cash,
          paid_deposit: receipt.paid_deposit,
          paid_credit: receipt.paid_credit,
          payment_scheme: receipt.payment_scheme,
          items: (receipt.items || []).map((it) => ({
            id: it.id,
            product_id: it.product_id ?? undefined,
            product_name: it.product_name,
            quantity: it.qty,
            unit_price: it.unit_price,
            subtotal: it.subtotal,
          })),
        });
      } else {
        showToast('Data rincian struk tidak ditemukan', 'warning');
      }
    } catch (err: any) {
      console.error('Error fetching sale detail:', err);
      showToast('Gagal memuat rincian struk POS', 'error');
    } finally {
      setIsLoadingSaleDetail(false);
    }
  };

  // Open Detail Modal for a cycle or plan
  const handleOpenScheduleForPlan = (plan: StoreCreditPlanWithSchedules) => {
    setSelectedPlanForSchedule(plan);
    setIsScheduleModalOpen(true);
  };

  const handleOpenDetailForCycle = (cycle: FlexibleCreditRecord) => {
    const memberMeta = cycle.member_id ? memberLookupById.get(cycle.member_id) : undefined;
    const enrichedCycle: FlexibleCreditRecord = {
      ...cycle,
      member_nama: cycle.member_nama || memberMeta?.nama || null,
      member_nrp: cycle.member_nrp || memberMeta?.nrp || null,
      member_satker: cycle.member_satker || memberMeta?.satker || null,
    };
    setSelectedPlanForSchedule(mapFlexibleCreditToStoreCreditPlan(enrichedCycle));
    setIsScheduleModalOpen(true);
  };

  const handleOpenBayarModal = (cycle: FlexibleCreditRecord | null = null) => {
    setBayarTargetCycle(cycle);
    setIsBayarModalOpen(true);
  };

  // Quick Date Helpers
  const handleSetToday = () => {
    const today = getTodayJakartaYmd();
    setStartDate(today);
    setEndDate(today);
  };

  const handleSetThisMonth = () => {
    const range = getInitialMonthRange();
    setStartDate(range.startDate);
    setEndDate(range.endDate);
  };

  const handleShowAll = () => {
    setSelectedMemberId('all');
    setSelectedSatker(SATKER_ALL);
    setStatusFilter('ALL');
    setCycleScope('ALL');
    setStartDate('');
    setEndDate('');
    setSearchQuery('');
  };

  const handleResetFilters = () => {
    setSelectedMemberId('all');
    setSelectedSatker(SATKER_ALL);
    setStatusFilter('ALL');
    setCycleScope('ACTIVE');
    setStartDate('');
    setEndDate('');
    setSearchQuery('');
  };

  return (
    <AdminLayout>
      <div className="p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto print:p-0 print:m-0">
        {/* ========================================================
            HEADER HALAMAN
        ======================================================== */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-200 pb-5 print:hidden">
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-rose-100 text-rose-800 rounded-xl shadow-sm">
                <CreditCard className="w-6 h-6" />
              </div>
              <div data-origin-static="true">
                <h1 className="text-2xl font-bold text-black tracking-tight">
                  Buku Besar Bon Toko (Piutang Kasir)
                </h1>
                <p className="text-sm text-gray-600">
                  Monitoring siklus piutang bergulir Bon Toko, batas waktu pelunasan, Angsuran ke-n, dan rekap potong gaji dinas
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => handleOpenBayarModal(null)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg shadow-sm transition-colors"
            >
              <Coins className="w-4 h-4" />
              <span>Bayar Angsuran Bon</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('cycles');
                setCurrentPage(1);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg shadow-sm transition-colors"
            >
              <Calendar className="w-4 h-4 text-emerald-600" />
              <span>Siklus &amp; Angsuran ke-n</span>
            </button>

            <button
              type="button"
              onClick={() => loadLedgerData(true)}
              disabled={isLoading}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg shadow-sm hover:bg-gray-50 transition-colors disabled:opacity-60"
              title="Muat ulang data"
            >
              <RotateCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Segarkan</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              disabled={isLoading || (filteredItems.length === 0 && filteredCycles.length === 0)}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg shadow-sm hover:bg-gray-50 transition-colors disabled:opacity-60"
            >
              <Printer className="w-4 h-4 text-gray-600" />
              <span>Cetak Rekening Bon</span>
            </button>

            <button
              type="button"
              onClick={handleExportSatkerBillingExcel}
              disabled={
                isExportingSatkerBill ||
                isLoading ||
                (filteredItems.length === 0 && filteredPlans.length === 0)
              }
              data-testid="export-bon-satker-btn"
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 active:bg-rose-800 rounded-lg shadow-sm transition-colors disabled:opacity-60"
              title="Ekspor rekap tagihan bon toko kolektif sesuai filter Satker"
            >
              {isExportingSatkerBill ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4" />
              )}
              <span>Ekspor Tagihan Bon (.xlsx)</span>
            </button>

            <button
              type="button"
              onClick={handleExportExcel}
              disabled={isExporting || isLoading || filteredItems.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 rounded-lg shadow-sm transition-colors disabled:opacity-60"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4" />
              )}
              <span>Ekspor Excel (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* ========================================================
            PRINT ONLY HEADER (Hanya muncul saat cetak kertas)
        ======================================================== */}
        <div className="hidden print:block mb-6 border-b-2 border-gray-800 pb-4">
          <div className="text-center space-y-1">
            <h2 className="text-2xl font-bold uppercase tracking-wider text-black">
              Koperasi Pegawai Republik Indonesia (KPRI)
            </h2>
            <h3 className="text-lg font-semibold text-gray-800">
              BUKU BESAR PEMBANTU PIUTANG BON TOKO (STORE CREDIT)
            </h3>
            <p className="text-xs text-gray-600">
              Dicetak pada: {new Date().toLocaleString('id-ID')} | Filter Anggota:{' '}
              {selectedMemberId !== 'all'
                ? members.find((m) => m.id === selectedMemberId)?.nama
                : 'Semua Anggota'}
            </p>
          </div>
        </div>

        {/* ========================================================
            TOP KPI CARDS (Metrik Ringkasan Piutang Bon)
        ======================================================== */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 print:hidden">
          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Sisa Piutang Bon Belum Lunas
              </span>
              <div className="p-2 bg-rose-50 text-rose-600 rounded-lg">
                <TrendingDown className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(displayedSummary.outstandingDebt)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-gray-600 mt-1">
                Total piutang bon yang siap ditagih / potong gaji
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Realisasi Pelunasan Masuk
              </span>
              <div className="p-2 bg-emerald-50 text-emerald-600 rounded-lg">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(displayedSummary.totalPaid)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-gray-600 mt-1">
                Akumulasi angsuran &amp; pelunasan diterima
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Total Belanja Bon Kumulatif
              </span>
              <div className="p-2 bg-amber-50 text-amber-600 rounded-lg">
                <ShoppingCart className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {formatCurrency(displayedSummary.totalCreditSales)}
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-gray-600 mt-1">
                Akumulasi seluruh belanja bon POS kasir
              </p>
            </div>
          </div>

          <div className="bg-white rounded-xl p-5 border border-gray-200 shadow-sm transition hover:shadow-md">
            <div className="flex items-center justify-between">
              <span data-origin-static="true" className="text-xs font-semibold text-black uppercase tracking-wider">
                Anggota Berutang Aktif
              </span>
              <div className="p-2 bg-indigo-50 text-indigo-600 rounded-lg">
                <Users className="w-5 h-5" />
              </div>
            </div>
            <div className="mt-3">
              <DataOriginValue origin="VIRTUAL_COMPUTED" as="div" className="text-2xl font-bold">
                {displayedSummary.activeDebtorCount}{' '}
                <span className="text-sm font-normal">Anggota</span>
              </DataOriginValue>
              <p data-origin-static="true" className="text-xs text-gray-600 mt-1">
                <DataOriginValue origin="VIRTUAL_COMPUTED">
                  {displayedSummary.totalTransactions}
                </DataOriginValue>{' '}
                transaksi penambahan &amp; angsuran
              </p>
            </div>
          </div>
        </div>

        {/* ========================================================
            FILTER & SEARCH BAR (Berbagi untuk Kedua Tab)
        ======================================================== */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 sm:p-5 space-y-4 print:hidden">
          <div data-origin-static="true" className="flex items-center gap-2 text-sm font-semibold text-black">
            <Filter className="w-4 h-4 text-rose-600" />
            <span>Filter Piutang &amp; Mutasi Bon Toko</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {/* Filter 0: Filter Satker */}
            <div>
              <label data-origin-static="true" className="block text-xs font-medium text-black mb-1">
                Filter Satker
              </label>
              <select
                data-testid="bon-toko-satker-filter"
                aria-label="Filter Satker"
                value={selectedSatker}
                onChange={(e) => {
                  setSelectedSatker(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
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

            {/* Filter 1: Pilih Anggota */}
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Pilih Anggota
              </label>
              <select
                value={selectedMemberId}
                onChange={(e) => setSelectedMemberId(e.target.value)}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              >
                <option value="all">Semua Anggota</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nama} ({m.nrp})
                  </option>
                ))}
              </select>
            </div>

            {/* Filter 2: Status Pelunasan */}
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Status Tagihan
              </label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'UNPAID' | 'PAID')}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              >
                <option value="ALL">Semua Status Tagihan</option>
                <option value="UNPAID">Belum Lunas / Tertunggak</option>
                <option value="PAID">Hanya Tagihan Lunas</option>
              </select>
            </div>

            {/* Filter 3: Tanggal Mulai */}
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Tanggal Mulai
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              />
            </div>

            {/* Filter 4: Tanggal Selesai */}
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Tanggal Selesai
              </label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 bg-white text-gray-900 focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              />
            </div>
          </div>

          {/* Quick Date Presets & Text Search */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-gray-100">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-gray-500">Rentang Cepat:</span>
              <button
                type="button"
                onClick={handleSetToday}
                className="px-2.5 py-1 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
              >
                Hari Ini
              </button>
              <button
                type="button"
                onClick={handleSetThisMonth}
                className="px-2.5 py-1 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
              >
                Bulan Ini
              </button>
              <button
                type="button"
                onClick={handleShowAll}
                className="px-2.5 py-1 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-md transition-colors"
              >
                Semua Riwayat
              </button>
              {(selectedMemberId !== 'all' ||
                selectedSatker !== SATKER_ALL ||
                statusFilter !== 'ALL' ||
                cycleScope !== 'ACTIVE' ||
                startDate ||
                endDate ||
                searchQuery) && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2.5 py-1 text-xs font-medium text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-md transition-colors ml-1"
                >
                  Reset Filter
                </button>
              )}
            </div>

            {/* Search Box */}
            <div className="relative sm:w-80">
              <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Cari nama, NRP, no. struk, bukti bayar..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-9 pr-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-rose-500 focus:border-rose-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setCurrentPage(1);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ========================================================
            TAB SELECTOR: Siklus & Angsuran ke-n vs Mutasi Buku Besar Bon
        ======================================================== */}
        <div className="flex border-b border-gray-200 gap-6 print:hidden">
          <button
            type="button"
            onClick={() => {
              setActiveTab('cycles');
              setCurrentPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'cycles'
                ? 'border-emerald-600 text-emerald-600'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <Calendar className="w-4 h-4" />
            <span>Siklus &amp; Angsuran Bon Toko</span>
            {activePlans.length > 0 && (
              <span className="px-2 py-0.5 text-xs font-bold rounded-full bg-emerald-100 text-emerald-800">
                {activePlans.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('ledger');
              setCurrentPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${
              activeTab === 'ledger'
                ? 'border-rose-600 text-rose-600'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>Mutasi Buku Besar Bon</span>
          </button>
        </div>

        {activeTab === 'cycles' ? (
          /* ========================================================
             TAB 1: TABEL SIKLUS BON TOKO MESIN 3 (`BON_TOKO`)
          ======================================================== */
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden" ref={printAreaRef}>
            <div className="px-5 py-4 border-b border-gray-200 bg-gray-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">
                  Daftar Siklus Piutang Bergulir Bon Toko
                </h2>
                <p className="text-xs text-gray-500">
                  Menampilkan {filteredCycles.length} siklus Bon Toko (1 siklus aktif per anggota, angsuran nominal bebas ke-n)
                </p>
              </div>
              <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5 shadow-sm print:hidden">
                {(
                  [
                    { key: 'ACTIVE', label: 'Siklus Aktif' },
                    { key: 'PAID', label: 'Siklus Lunas' },
                    { key: 'ALL', label: 'Semua Siklus' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setCycleScope(opt.key);
                      setCurrentPage(1);
                    }}
                    className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${
                      cycleScope === opt.key
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                <thead>
                  <tr className="bg-gray-100/75 text-black border-b border-gray-200 text-xs uppercase tracking-wider">
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-center w-12">No</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold">Anggota</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-right">Akumulasi Utang</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-right">Total Terbayar</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-right">Sisa Utang</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-center">Progres Angsuran</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-center">Batas Waktu</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-center">Status</th>
                    <th data-origin-static="true" className="py-3 px-4 font-semibold text-center print:hidden">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {isLoading ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-gray-500">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <Loader2 className="w-8 h-8 text-rose-600 animate-spin" />
                          <span className="text-sm font-medium">
                            Memuat siklus buku besar bon toko...
                          </span>
                        </div>
                      </td>
                    </tr>
                  ) : paginatedCycles.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-gray-500">
                        <AlertCircle className="w-8 h-8 text-gray-400 mx-auto mb-2" />
                        <p className="text-sm font-medium text-gray-700">
                          Tidak ada siklus Bon Toko yang cocok dengan filter saat ini.
                        </p>
                        <p className="text-xs text-gray-400 mt-1">
                          Gunakan filter &quot;Semua Siklus&quot; atau lakukan transaksi Bon Toko di kasir POS.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    paginatedCycles.map((cycle, idx) => {
                      const rowNo = (currentPage - 1) * pageSize + idx + 1;
                      const memberMeta = cycle.member_id
                        ? memberLookupById.get(cycle.member_id)
                        : undefined;
                      const memberName = cycle.member_nama || memberMeta?.nama || 'Anggota';
                      const memberNrp = cycle.member_nrp || memberMeta?.nrp || '-';
                      const satkerVal = cycle.member_satker || memberMeta?.satker || null;
                      const dueStatus = getBonDueDateStatus(
                        cycle.due_date,
                        cycle.remaining_balance,
                        cycle.status
                      );

                      return (
                        <DataOriginScope as="tr" source={cycle} fallback="INDEXEDDB_CACHE" key={cycle.id} className="hover:bg-gray-50/75 transition-colors">
                          <td className="py-3 px-4 text-center text-gray-500 font-medium">
                            {rowNo}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-gray-900">{memberName}</span>
                              {satkerVal && satkerVal.trim() !== '' && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                                  {satkerVal.trim().toUpperCase()}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-gray-500">
                              NRP: {memberNrp} • {cycle.addition_count}x Nota Bon
                              {cycle.member_tanggal_lahir
                                ? ` • Tgl Lahir: ${formatTanggalLahirWithAge(cycle.member_tanggal_lahir)}`
                                : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-gray-900 whitespace-nowrap">
                            {formatCurrency(cycle.total_principal_accumulated)}
                          </td>
                          <td className="py-3 px-4 text-right font-semibold text-emerald-700 whitespace-nowrap">
                            {formatCurrency(cycle.total_paid)}
                          </td>
                          <td className="py-3 px-4 text-right font-bold text-rose-700 whitespace-nowrap">
                            {formatCurrency(cycle.remaining_balance)}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 font-semibold text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-800 border border-slate-200">
                              Angsuran ke-{cycle.installment_count}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            <div
                              className={`inline-flex flex-col items-center px-2.5 py-1 rounded-lg border text-xs ${
                                dueStatus.tone === 'overdue'
                                  ? 'bg-rose-50 border-rose-300 text-rose-800'
                                  : dueStatus.tone === 'due_soon'
                                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                                    : dueStatus.tone === 'paid'
                                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                      : 'bg-gray-50 border-gray-200 text-gray-700'
                              }`}
                            >
                              <span className="font-mono font-bold">
                                {cycle.due_date || '-'}
                              </span>
                              <span className="text-[10px] font-semibold">
                                {dueStatus.badgeText}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap">
                            {cycle.status === 'PAID' || cycle.remaining_balance <= 0 ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3" />
                                LUNAS
                              </span>
                            ) : dueStatus.tone === 'overdue' ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-300">
                                <AlertTriangle className="w-3 h-3" />
                                OVERDUE
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                                <Clock className="w-3 h-3" />
                                AKTIF
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-center whitespace-nowrap print:hidden">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenDetailForCycle(cycle)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Detail &amp; Angsuran</span>
                              </button>
                              {cycle.remaining_balance > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenBayarModal(cycle)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-medium shadow-sm transition-colors"
                                >
                                  <Coins className="w-3.5 h-3.5" />
                                  <span>Bayar</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </DataOriginScope>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {activeTotalCount > 0 && (
              <div className="px-5 py-3.5 border-t border-gray-200 bg-gray-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-500 print:hidden">
                <div className="flex items-center gap-2">
                  <span>Tampilkan</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="border border-gray-300 rounded px-2 py-1 bg-white text-gray-900 focus:ring-1 focus:ring-rose-500"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                  <span>siklus per halaman (Total {filteredCycles.length} siklus)</span>
                </div>

                <div className="flex items-center gap-2">
                  <span>
                    Halaman {currentPage} dari {totalPages}
                  </span>
                  <div className="inline-flex rounded-md shadow-sm">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="p-1.5 border border-gray-300 rounded-l-md bg-white hover:bg-gray-50 text-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                      className="p-1.5 border-t border-b border-r border-gray-300 rounded-r-md bg-white hover:bg-gray-50 text-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* ========================================================
             TAB 2: TABEL BUKU BESAR MUTASI PIUTANG
          ======================================================== */
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden" ref={printAreaRef}>
            <div className="px-5 py-4 border-b border-gray-200 bg-gray-50/50 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-gray-900">
                  Mutasi Piutang Bon Retail Toko
                </h2>
                <p className="text-xs text-gray-500">
                  {viewMode === 'grouped'
                    ? `Menampilkan ${groupedLedger.length} nota induk (${filteredItems.length} mutasi bon & pelunasan)`
                    : `Menampilkan ${filteredItems.length} transaksi bon & pelunasan`}
                  {selectedMemberId !== 'all' && (
                    <span className="font-medium text-rose-700 ml-1">
                      (Anggota: {members.find((m) => m.id === selectedMemberId)?.nama})
                    </span>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3">
                <div className="inline-flex rounded-lg border border-gray-300 bg-white p-0.5 shadow-sm print:hidden">
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode('grouped');
                      setCurrentPage(1);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      viewMode === 'grouped'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    <span>Kelompokkan per Nota</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setViewMode('flat');
                      setCurrentPage(1);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                      viewMode === 'flat'
                        ? 'bg-rose-600 text-white shadow-sm'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    <span>Semua Baris Datar</span>
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <span data-origin-static="true" className="text-black">
                    Tambah Utang (+):{' '}
                    <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                      {formatCurrency(aggregatedTotals.totalDebit)}
                    </DataOriginValue>
                  </span>
                  <span className="text-gray-300">|</span>
                  <span data-origin-static="true" className="text-black">
                    Pelunasan (-):{' '}
                    <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong">
                      {formatCurrency(aggregatedTotals.totalCredit)}
                    </DataOriginValue>
                  </span>
                  <span className="text-gray-300">|</span>
                  <span data-origin-static="true" className="text-black">
                    Sisa Piutang:{' '}
                    <DataOriginValue origin="VIRTUAL_COMPUTED" as="strong" className="font-bold">
                      {formatCurrency(aggregatedTotals.netOutstanding)}
                    </DataOriginValue>
                  </span>
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-gray-600 border-collapse">
                <thead className="bg-gray-100/75 text-black font-semibold text-xs uppercase tracking-wider border-b border-gray-200">
                  <tr>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-center w-12">
                      No
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 whitespace-nowrap">
                      Tanggal &amp; Jam
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3">
                      Anggota
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-center">
                      Jenis Mutasi
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3">
                      No. Bukti / Struk
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3">
                      Kasir / Petugas
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-right">
                      Tambah Utang (+)
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-right">
                      Pelunasan (-)
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-right">
                      Sisa Utang Anggota
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-center">
                      Status
                    </th>
                    <th data-origin-static="true" scope="col" className="px-4 py-3 text-center">
                      Aksi
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {isLoading ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-12 text-center text-gray-500">
                        <div className="flex flex-col items-center justify-center gap-2">
                          <Loader2 className="w-8 h-8 text-rose-600 animate-spin" />
                          <span className="text-sm font-medium">
                            Memuat mutasi buku besar bon toko...
                          </span>
                        </div>
                      </td>
                    </tr>
                  ) : filteredItems.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-12 text-center text-gray-500">
                        <div className="flex flex-col items-center justify-center gap-2 max-w-sm mx-auto">
                          <div className="p-3 bg-gray-100 rounded-full text-gray-400">
                            <AlertCircle className="w-8 h-8" />
                          </div>
                          <span className="text-base font-semibold text-gray-800">
                            Tidak Ada Transaksi Bon Ditemukan
                          </span>
                          <p className="text-xs text-gray-500">
                            Tidak ada mutasi belanja bon toko yang sesuai dengan filter atau pencarian Anda.
                          </p>
                          <button
                            type="button"
                            onClick={handleShowAll}
                            className="mt-2 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-lg transition-colors"
                          >
                            Tampilkan Semua Riwayat
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : viewMode === 'grouped' ? (
                    paginatedGroups.map((group, gIdx) => {
                      const groupNumber = (currentPage - 1) * pageSize + gIdx + 1;
                      const isCollapsed = Boolean(collapsedGroups[group.groupKey]);
                      const memberPlan = activePlanByMemberId.get(group.member_id);
                      const parent = group.parentSale;
                      const hasChildren = group.children.length > 0;

                      return (
                        <React.Fragment key={group.groupKey}>
                          <DataOriginScope as="tr" source={parent ?? group.children[0]} fallback="INDEXEDDB_CACHE" className="bg-slate-50/90 hover:bg-rose-50/40 border-t-2 border-gray-200 transition-colors text-xs sm:text-sm">
                            <td className="px-3 py-3.5 text-center text-gray-700 font-semibold whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => toggleGroupCollapse(group.groupKey)}
                                className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md hover:bg-gray-200/80 text-gray-700 transition-colors"
                                title={
                                  isCollapsed
                                    ? 'Bentangkan riwayat pelunasan'
                                    : 'Ciutkan riwayat pelunasan'
                                }
                              >
                                {isCollapsed ? (
                                  <ChevronRight className="w-4 h-4 text-gray-500" />
                                ) : (
                                  <ChevronDown className="w-4 h-4 text-rose-600" />
                                )}
                                <span>{groupNumber}</span>
                              </button>
                            </td>

                            <td className="px-4 py-3.5 whitespace-nowrap text-gray-900">
                              {parent ? (
                                <>
                                  <div className="font-semibold">
                                    {formatEffectiveLedgerDate(parent.transaction_date || parent.date)}
                                  </div>
                                  <div className="text-xs text-gray-500">
                                    {formatLedgerTimeOrInputNote(parent)}
                                  </div>
                                </>
                              ) : (
                                <span className="text-xs text-gray-400 italic">
                                  Periode Sebelumnya
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-gray-900">
                                  {group.member_name}
                                </span>
                                {group.member_satker && group.member_satker.trim() !== '' && (
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                                    {group.member_satker.trim().toUpperCase()}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-gray-500">
                                NRP: {group.member_nrp}{' '}
                                {group.member_tanggal_lahir
                                  ? `| Tgl Lahir: ${formatTanggalLahirWithAge(group.member_tanggal_lahir)}`
                                  : ''}
                              </div>
                              {group.progressLabel && (
                                <div className="mt-1">
                                  <span
                                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                      group.status === 'PAID'
                                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        : group.status === 'PARTIAL'
                                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                                          : 'bg-rose-50 text-rose-700 border-rose-200'
                                    }`}
                                  >
                                    {group.progressLabel}
                                  </span>
                                </div>
                              )}
                            </td>

                            <td className="px-4 py-3.5 text-center whitespace-nowrap">
                              {parent ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                  <ShoppingCart className="w-3 h-3 text-rose-600" />
                                  Belanja Bon POS
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                                  <Layers className="w-3 h-3 text-slate-600" />
                                  Kelompok Pelunasan
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3.5 whitespace-nowrap">
                              <div className="flex flex-col items-start gap-1">
                                {parent ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenReceipt(parent.reference_no)}
                                    className="group inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-50 text-rose-800 hover:bg-rose-100 hover:text-rose-900 border border-rose-200 transition-colors text-xs font-semibold cursor-pointer"
                                    title="Klik untuk melihat rincian barang belanjaan"
                                  >
                                    <Receipt className="w-3.5 h-3.5 text-rose-600 group-hover:scale-110 transition-transform" />
                                    <span className="underline decoration-rose-300 underline-offset-2">
                                      {parent.reference_no}
                                    </span>
                                    <Eye className="w-3 h-3 text-rose-500 opacity-60 group-hover:opacity-100" />
                                  </button>
                                ) : group.parentInvoiceNo.startsWith('INV-') ||
                                  group.parentInvoiceNo.startsWith('POS-') ||
                                  /^POS\d{4}-\d{4,}/i.test(group.parentInvoiceNo) ? (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenReceipt(group.parentInvoiceNo)}
                                    className="group inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-300 transition-colors text-xs font-semibold cursor-pointer"
                                  >
                                    <Receipt className="w-3.5 h-3.5 text-slate-600" />
                                    <span>{group.parentInvoiceNo}</span>
                                  </button>
                                ) : (
                                  <span className="text-xs font-semibold text-slate-700">
                                    {group.parentInvoiceNo}
                                  </span>
                                )}
                                {hasChildren && (
                                  <span className="text-[11px] text-gray-500 font-medium">
                                    {group.children.length} Angsuran Terkait
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-4 py-3.5 whitespace-nowrap text-gray-700 font-medium">
                              {parent?.cashier_name || '-'}
                            </td>

                            <td className="px-4 py-3.5 text-right font-bold text-rose-700 whitespace-nowrap">
                              {group.totalDebit > 0 ? `+${formatCurrency(group.totalDebit)}` : '-'}
                            </td>

                            <td className="px-4 py-3.5 text-right font-semibold text-emerald-700 whitespace-nowrap">
                              {group.totalPaid > 0 ? (
                                <div className="flex flex-col items-end">
                                  <span>-{formatCurrency(group.totalPaid)}</span>
                                  <span className="text-[10px] font-normal text-emerald-600">
                                    Total Terbayar
                                  </span>
                                </div>
                              ) : (
                                '-'
                              )}
                            </td>

                            <td className="px-4 py-3.5 text-right font-bold text-gray-900 whitespace-nowrap bg-gray-100/60">
                              <div>
                                {formatCurrency(parent ? parent.running_debt : group.remainingDebt)}
                              </div>
                              {parent && (
                                <div className="text-[10px] font-medium text-gray-500">
                                  Sisa Nota: {formatCurrency(group.remainingDebt)}
                                </div>
                              )}
                            </td>

                            <td className="px-4 py-3.5 text-center whitespace-nowrap">
                              {group.status === 'PAID' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-50 text-green-700 border border-green-200">
                                  <CheckCircle2 className="w-3 h-3 text-green-600" />
                                  LUNAS
                                </span>
                              ) : group.status === 'PARTIAL' ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                  <Clock className="w-3 h-3 text-amber-600" />
                                  SEBAGIAN
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                  <AlertCircle className="w-3 h-3 text-rose-600" />
                                  BELUM LUNAS
                                </span>
                              )}
                            </td>

                            <td className="px-4 py-3.5 text-center whitespace-nowrap print:hidden">
                              {memberPlan ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenScheduleForPlan(memberPlan)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer"
                                  title="Buka Detail Siklus & Angsuran Bon Toko anggota ini"
                                >
                                  <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                                  <span>Detail Siklus →</span>
                                </button>
                              ) : (
                                <span className="text-xs text-gray-400 font-medium">-</span>
                              )}
                            </td>
                          </DataOriginScope>

                          {!isCollapsed &&
                            group.children.map((child) => {
                              const childParentInv = child.parent_invoice_no;
                              return (
                                <DataOriginScope
                                  as="tr"
                                  source={child}
                                  fallback="INDEXEDDB_CACHE"
                                  key={child.id}
                                  className="bg-white hover:bg-emerald-50/30 transition-colors text-xs sm:text-sm"
                                >
                                  <td className="px-3 py-3 text-center text-gray-400 font-mono font-bold select-none">
                                    └─
                                  </td>

                                  <td className="px-4 py-3 whitespace-nowrap text-gray-800">
                                    <div className="font-medium">
                                      {formatEffectiveLedgerDate(child.transaction_date || child.date)}
                                    </div>
                                    <div className="text-xs text-gray-500">
                                      {formatLedgerTimeOrInputNote(child)}
                                    </div>
                                  </td>

                                  <td className="px-4 py-3">
                                    <div className="pl-3 border-l-2 border-emerald-300">
                                      <div className="font-medium text-gray-800">
                                        {child.period_number
                                          ? `Angsuran ke-${child.period_number}`
                                          : 'Pelunasan Bon'}
                                      </div>
                                      <div className="text-[11px] text-gray-500">
                                        {child.member_name}
                                      </div>
                                    </div>
                                  </td>

                                  <td className="px-4 py-3 text-center whitespace-nowrap">
                                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                      <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                      Pelunasan Bon
                                    </span>
                                  </td>

                                  <td className="px-4 py-3 whitespace-nowrap">
                                    <div className="flex flex-col items-start gap-1">
                                      <span className="text-xs font-semibold text-gray-800 font-mono">
                                        {child.reference_no}
                                      </span>
                                      {childParentInv && (
                                        <button
                                          type="button"
                                          onClick={() => handleFilterByInvoice(childParentInv)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold transition-colors cursor-pointer"
                                          title={`Filter hanya nota ${childParentInv}`}
                                        >
                                          <Link2 className="w-3 h-3 text-indigo-600" />
                                          <span>Ref: {childParentInv}</span>
                                        </button>
                                      )}
                                      {child.notes && (
                                        <span
                                          className="text-[11px] text-gray-500 truncate max-w-[210px]"
                                          title={child.notes}
                                        >
                                          {child.notes}
                                        </span>
                                      )}
                                    </div>
                                  </td>

                                  <td className="px-4 py-3 whitespace-nowrap text-gray-700">
                                    {child.cashier_name || 'Kasir Toko'}
                                  </td>

                                  <td className="px-4 py-3 text-right text-gray-400 whitespace-nowrap">
                                    -
                                  </td>

                                  <td className="px-4 py-3 text-right font-semibold text-emerald-700 whitespace-nowrap">
                                    {child.credit > 0 ? `-${formatCurrency(child.credit)}` : '-'}
                                  </td>

                                  <td className="px-4 py-3 text-right font-bold text-gray-900 whitespace-nowrap bg-gray-50/50">
                                    {formatCurrency(child.running_debt)}
                                  </td>

                                  <td className="px-4 py-3 text-center whitespace-nowrap">
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-50 text-green-700 border border-green-200">
                                      <CheckCircle2 className="w-3 h-3 text-green-600" />
                                      LUNAS
                                    </span>
                                  </td>

                                  <td className="px-4 py-3 text-center whitespace-nowrap print:hidden">
                                    <span className="text-xs text-gray-400 font-medium">-</span>
                                  </td>
                                </DataOriginScope>
                              );
                            })}
                        </React.Fragment>
                      );
                    })
                  ) : (
                    paginatedItems.map((item, idx) => {
                      const rowNumber = (currentPage - 1) * pageSize + idx + 1;
                      const isSale = item.source_type === 'sale';
                      const memberPlan = activePlanByMemberId.get(item.member_id);

                      return (
                        <DataOriginScope
                          as="tr"
                          source={item}
                          fallback="INDEXEDDB_CACHE"
                          key={item.id}
                          className="hover:bg-gray-50/75 transition-colors text-xs sm:text-sm"
                        >
                          <td className="px-4 py-3.5 text-center text-gray-500 font-medium">
                            {rowNumber}
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap text-gray-900">
                            <div className="font-medium">
                              {formatEffectiveLedgerDate(item.transaction_date || item.date)}
                            </div>
                            <div className="text-xs text-gray-500">
                              {formatLedgerTimeOrInputNote(item)}
                            </div>
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-gray-900">
                                {item.member_name}
                              </span>
                              {item.member_satker && item.member_satker.trim() !== '' && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-semibold">
                                  {item.member_satker.trim().toUpperCase()}
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-gray-500">
                              NRP: {item.member_nrp}{' '}
                              {item.member_tanggal_lahir
                                ? `| Tgl Lahir: ${formatTanggalLahirWithAge(item.member_tanggal_lahir)}`
                                : ''}
                            </div>
                          </td>

                          <td className="px-4 py-3.5 text-center whitespace-nowrap">
                            {isSale ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                <ShoppingCart className="w-3 h-3 text-rose-600" />
                                Belanja Bon POS
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                Pelunasan Bon
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {isSale ? (
                              <button
                                type="button"
                                onClick={() => handleOpenReceipt(item.reference_no)}
                                className="group inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-50 text-rose-800 hover:bg-rose-100 hover:text-rose-900 border border-rose-200 transition-colors text-xs font-medium cursor-pointer"
                                title="Klik untuk melihat rincian barang belanjaan"
                              >
                                <Receipt className="w-3.5 h-3.5 text-rose-600 group-hover:scale-110 transition-transform" />
                                <span className="underline decoration-rose-300 underline-offset-2">
                                  {item.reference_no}
                                </span>
                                <Eye className="w-3 h-3 text-rose-500 opacity-60 group-hover:opacity-100" />
                              </button>
                            ) : (
                              <div className="flex flex-col items-start gap-1">
                                <span className="text-xs font-medium text-gray-800 font-mono">
                                  {item.reference_no}
                                </span>
                                {item.parent_invoice_no && (
                                  <button
                                    type="button"
                                    onClick={() => handleFilterByInvoice(item.parent_invoice_no!)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 text-[11px] font-semibold transition-colors cursor-pointer"
                                    title={`Filter hanya nota ${item.parent_invoice_no}`}
                                  >
                                    <Link2 className="w-3 h-3 text-indigo-600" />
                                    <span>Ref: {item.parent_invoice_no}</span>
                                  </button>
                                )}
                                <span
                                  className="text-[11px] text-gray-500 truncate max-w-[180px]"
                                  title={item.notes}
                                >
                                  {item.notes}
                                </span>
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3.5 whitespace-nowrap text-gray-700">
                            {item.cashier_name || 'Kasir Toko'}
                          </td>

                          <td className="px-4 py-3.5 text-right font-semibold text-rose-700 whitespace-nowrap">
                            {item.debit > 0 ? `+${formatCurrency(item.debit)}` : '-'}
                          </td>

                          <td className="px-4 py-3.5 text-right font-semibold text-emerald-700 whitespace-nowrap">
                            {item.credit > 0 ? `-${formatCurrency(item.credit)}` : '-'}
                          </td>

                          <td className="px-4 py-3.5 text-right font-bold text-gray-900 whitespace-nowrap bg-gray-50/50">
                            {formatCurrency(item.running_debt)}
                          </td>

                          <td className="px-4 py-3.5 text-center whitespace-nowrap">
                            {item.status === 'PAID' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-green-50 text-green-700 border border-green-200">
                                <CheckCircle2 className="w-3 h-3 text-green-600" />
                                LUNAS
                              </span>
                            ) : item.status === 'PARTIAL' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                <Clock className="w-3 h-3 text-amber-600" />
                                SEBAGIAN
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                                <AlertCircle className="w-3 h-3 text-rose-600" />
                                BELUM LUNAS
                              </span>
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-center whitespace-nowrap print:hidden">
                            {memberPlan ? (
                              <button
                                type="button"
                                onClick={() => handleOpenScheduleForPlan(memberPlan)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg transition-colors cursor-pointer"
                                title="Buka Detail Siklus & Angsuran Bon Toko anggota ini"
                              >
                                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                                <span>Detail Siklus →</span>
                              </button>
                            ) : (
                              <span className="text-xs text-gray-400 font-medium">-</span>
                            )}
                          </td>
                        </DataOriginScope>
                      );
                    })
                  )}
                </tbody>

                {filteredItems.length > 0 && !isLoading && (
                  <tfoot className="bg-gray-100 font-semibold text-gray-900 border-t-2 border-gray-300">
                    <tr>
                      <td
                        data-origin-static="true"
                        colSpan={6}
                        className="px-4 py-3 text-right uppercase text-xs tracking-wider text-black"
                      >
                        Total Periode Ini:
                      </td>
                      <td className="px-4 py-3 text-right text-sm">
                        <DataOriginValue origin="VIRTUAL_COMPUTED">
                          {formatCurrency(aggregatedTotals.totalDebit)}
                        </DataOriginValue>
                      </td>
                      <td className="px-4 py-3 text-right text-sm">
                        <DataOriginValue origin="VIRTUAL_COMPUTED">
                          {formatCurrency(aggregatedTotals.totalCredit)}
                        </DataOriginValue>
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-bold bg-rose-50/50">
                        <DataOriginValue origin="VIRTUAL_COMPUTED">
                          {formatCurrency(aggregatedTotals.netOutstanding)}
                        </DataOriginValue>
                      </td>
                      <td colSpan={2}></td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {activeTotalCount > 0 && (
              <div className="px-5 py-3.5 border-t border-gray-200 bg-gray-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-gray-500 print:hidden">
                <div className="flex items-center gap-2">
                  <span>Tampilkan</span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="border border-gray-300 rounded px-2 py-1 bg-white text-gray-900 focus:ring-1 focus:ring-rose-500"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                  <span>
                    {viewMode === 'grouped'
                      ? `nota per halaman (Total ${groupedLedger.length} nota, ${filteredItems.length} transaksi)`
                      : `baris per halaman (Total ${filteredItems.length} transaksi)`}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span>
                    Halaman {currentPage} dari {totalPages}
                  </span>
                  <div className="inline-flex rounded-md shadow-sm">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                      className="p-1.5 border border-gray-300 rounded-l-md bg-white hover:bg-gray-50 text-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                      className="p-1.5 border-t border-b border-r border-gray-300 rounded-r-md bg-white hover:bg-gray-50 text-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================
            MODAL RINCIAN STRUK KASIR POS
        ======================================================== */}
        {isReceiptModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150">
            <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-gray-200">
              <div className="px-6 py-4 bg-rose-800 text-white flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="p-1.5 bg-rose-700/60 rounded-lg">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-bold text-base">Rincian Struk Pembelian Bon</h3>
                    <p className="text-xs text-rose-200">Bukti Transaksi Belanja Bon Toko</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsReceiptModalOpen(false)}
                  className="text-rose-200 hover:text-white p-1 rounded-lg hover:bg-rose-700/50 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 max-h-[75vh] overflow-y-auto space-y-5">
                {isLoadingSaleDetail ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2 text-gray-500">
                    <Loader2 className="w-8 h-8 text-rose-600 animate-spin" />
                    <span className="text-sm font-medium">Memuat data struk kasir...</span>
                  </div>
                ) : !selectedSaleDetail ? (
                  <div className="py-8 text-center text-gray-500">
                    <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
                    <p className="text-sm">Rincian struk kasir tidak ditemukan di database.</p>
                  </div>
                ) : (
                  <>
                    <div className="bg-gray-50 p-4 rounded-xl border border-gray-200 text-xs space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-gray-500">No. Struk Kasir:</span>
                        <span className="font-bold text-gray-900">
                          {selectedSaleDetail.sale_number}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Waktu Transaksi:</span>
                        <span className="text-gray-900">
                          {new Date(selectedSaleDetail.created_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Pembeli (Anggota):</span>
                        <span className="font-semibold text-rose-800">
                          {selectedSaleDetail.member_name} ({selectedSaleDetail.member_nrp || '-'})
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-gray-500">Petugas Kasir:</span>
                        <span className="text-gray-900">{selectedSaleDetail.cashier_name}</span>
                      </div>
                    </div>

                    <div>
                      <h4 className="text-xs font-bold text-gray-700 uppercase tracking-wider mb-2">
                        Daftar Barang Belanjaan
                      </h4>
                      <div className="border border-gray-200 rounded-lg overflow-hidden">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-gray-100 text-gray-700 font-semibold border-b border-gray-200">
                            <tr>
                              <th className="px-3 py-2">Nama Barang</th>
                              <th className="px-2 py-2 text-center w-14">Qty</th>
                              <th className="px-3 py-2 text-right">Harga</th>
                              <th className="px-3 py-2 text-right">Subtotal</th>
                            </tr>
                          </thead>
                          <DataOriginScope as="tbody" source={selectedSaleDetail} fallback="D1_LIVE" className="divide-y divide-gray-100">
                            {selectedSaleDetail.items.map((item, idx) => (
                              <tr key={idx} className="hover:bg-gray-50">
                                <td className="px-3 py-2 font-medium text-gray-900">
                                  {item.product_name}
                                </td>
                                <td className="px-2 py-2 text-center text-gray-600">
                                  {item.quantity}
                                </td>
                                <td className="px-3 py-2 text-right text-gray-600">
                                  {formatCurrency(item.unit_price)}
                                </td>
                                <td className="px-3 py-2 text-right font-semibold text-gray-900">
                                  {formatCurrency(item.subtotal)}
                                </td>
                              </tr>
                            ))}
                          </DataOriginScope>
                        </table>
                      </div>
                    </div>

                    <div className="bg-rose-50/60 p-4 rounded-xl border border-rose-200/60 space-y-2 text-xs">
                      <div className="flex justify-between text-gray-600">
                        <span>Total Belanja:</span>
                        <span className="font-semibold">
                          {formatCurrency(selectedSaleDetail.total_amount)}
                        </span>
                      </div>
                      <div className="flex justify-between font-bold text-rose-800 text-sm pt-2 border-t border-rose-200">
                        <span>Dibayar dengan Bon Toko:</span>
                        <span>{formatCurrency(selectedSaleDetail.paid_credit)}</span>
                      </div>
                      {selectedSaleDetail.paid_cash > 0 && (
                        <div className="flex justify-between text-emerald-700 font-medium">
                          <span>Dibayar Tunai Kasir:</span>
                          <span>{formatCurrency(selectedSaleDetail.paid_cash)}</span>
                        </div>
                      )}
                      {selectedSaleDetail.paid_deposit > 0 && (
                        <div className="flex justify-between text-blue-700 font-medium">
                          <span>Potong Simpanan Belanja:</span>
                          <span>{formatCurrency(selectedSaleDetail.paid_deposit)}</span>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ========================================================
            MODAL DETAIL SIKLUS & ANGSURAN BON TOKO (StoreCreditScheduleModal)
        ======================================================== */}
        <StoreCreditScheduleModal
          isOpen={isScheduleModalOpen}
          plan={selectedPlanForSchedule}
          onClose={() => {
            setIsScheduleModalOpen(false);
            setSelectedPlanForSchedule(null);
          }}
          onSuccess={async () => {
            await loadLedgerData(true);
            if (selectedPlanForSchedule?.id) {
              try {
                const fresh = await getFlexibleCreditDetail(selectedPlanForSchedule.id);
                setSelectedPlanForSchedule(mapFlexibleCreditToStoreCreditPlan(fresh));
              } catch {
                // Non-blocking refresh
              }
            }
          }}
        />

        {/* ========================================================
            MODAL PEMBAYARAN ANGSURAN BEBAS (BayarBonModal)
        ======================================================== */}
        <BayarBonModal
          isOpen={isBayarModalOpen}
          onClose={() => {
            setIsBayarModalOpen(false);
            setBayarTargetCycle(null);
          }}
          onSuccess={() => {
            loadLedgerData(true);
          }}
          initialMemberId={bayarTargetCycle?.member_id}
          initialCreditId={bayarTargetCycle?.id}
          initialDebtAmount={bayarTargetCycle?.remaining_balance}
          initialDueDate={bayarTargetCycle?.due_date}
          initialInstallmentCount={bayarTargetCycle?.installment_count}
          initialMemberName={
            bayarTargetCycle
              ? `${bayarTargetCycle.member_nama || memberLookupById.get(bayarTargetCycle.member_id)?.nama || 'Anggota'} (${bayarTargetCycle.member_nrp || memberLookupById.get(bayarTargetCycle.member_id)?.nrp || '-'})`
              : undefined
          }
        />
      </div>
    </AdminLayout>
  );
}
