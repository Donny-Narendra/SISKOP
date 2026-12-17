import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import {
  loanService,
  getRealtimeMemberLoans,
  isRunningLoanStatus,
  computeRealRemainingPrincipal,
  LoanApplicationStatusTab,
  LoanType,
  isGoodsMarkupLoan,
} from '../../services/loanService';
import { Loader2, CheckCircle, XCircle, Download, FileText, Eye, Search, ChevronLeft, ChevronRight, RotateCcw, AlertTriangle, X, BookOpen, RefreshCw } from 'lucide-react';
import StatusBadge, { StatusType } from '../../components/ui/StatusBadge';
import { exportToExcel, exportToPDF } from '../../lib/exportUtils';
import { useFeedback } from '../../context/FeedbackContext';
import LoanDetailModal from '../../components/loans/LoanDetailModal';
import CashFlowReferenceModal, {
  type CashFlowReferenceModalItem,
} from '../../components/finance/CashFlowReferenceModal';
import { findAllCashFlowsByLoan } from '../../services/cashFlowAuditService';
import { apiFetch } from '../../lib/apiClient';

const defaultFormatRupiah = (amount: number) =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0
  }).format(amount);

const normalizeLoanDateYmd = (dateStr?: string | null): string => {
  if (!dateStr) return '';
  const trimmed = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return '';
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, '0');
  const day = String(parsed.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export function isBackdatedLoanDate(
  dateStr?: string | null,
  referenceDate: Date = new Date()
): boolean {
  const ymd = normalizeLoanDateYmd(dateStr);
  if (!ymd) return false;
  const [yStr, mStr] = ymd.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return false;
  const refY = referenceDate.getFullYear();
  const refM = referenceDate.getMonth() + 1;
  return y < refY || (y === refY && m < refM);
}

export function buildApprovalConfirmMessage(
  loan: any,
  action: 'approved' | 'rejected',
  formatRupiahFn: (n: number) => string = defaultFormatRupiah
): string {
  const isApprove = action === 'approved';
  const backdateSuffix =
    isApprove && isBackdatedLoanDate(loan?.transaction_date)
      ? ` Tanggal Pencairan Efektif (Backdate / Audit): ${normalizeLoanDateYmd(loan?.transaction_date)}.`
      : '';
  const settlementAmt = Number(loan?.topup_settlement_amount || 0);
  const oldLoanNumbers =
    Array.isArray(loan?.topup_old_loan_numbers) && loan.topup_old_loan_numbers.length > 0
      ? loan.topup_old_loan_numbers.join(', ')
      : '';

  if (isApprove && isGoodsMarkupLoan(loan)) {
    const totalAkad = Number(loan?.amount || loan?.principal_amount || 0);
    const markupAmt = Number(loan?.markup_amount || 0);
    const costPrice = Number(loan?.cost_price || Math.max(0, totalAkad - markupAmt));
    const itemDesc = String(loan?.item_description || loan?.notes || 'Barang').trim();
    const netDisbursedAmt = Math.max(0, costPrice - settlementAmt);
    const goodsTopupDetail =
      settlementAmt > 0
        ? ` Potong pelunasan pinjaman lama${oldLoanNumbers ? ` (${oldLoanNumbers})` : ''} sebesar ${formatRupiahFn(settlementAmt)} • Sisa uang diterima peminjam / kas keluar bersih: ${formatRupiahFn(netDisbursedAmt)}.`
        : ` Kas keluar koperasi akan dicatat sebesar Harga Modal Supplier (${formatRupiahFn(costPrice)}).`;
    return `Apakah Anda yakin ingin MENYETUJUI pembiayaan barang ini? Barang: ${itemDesc} | Harga Modal Supplier: ${formatRupiahFn(costPrice)} | Margin Markup: ${formatRupiahFn(markupAmt)} | Harga Jual Akad: ${formatRupiahFn(totalAkad)}.${goodsTopupDetail}${backdateSuffix}`;
  }

  const principalAmt = Number(loan?.amount || loan?.principal_amount || 0);
  const netDisbursedAmt = Math.max(0, principalAmt - settlementAmt);
  const topupConfirmDetail =
    isApprove && settlementAmt > 0
      ? ` Nilai Pencairan: ${formatRupiahFn(principalAmt)} | Potong Pelunasan${oldLoanNumbers ? ` ${oldLoanNumbers}` : ' pinjaman lama'}: ${formatRupiahFn(settlementAmt)} | Sisa Uang Diterima Peminjam / Cair Bersih: ${formatRupiahFn(netDisbursedAmt)}.`
      : '';

  return `Apakah Anda yakin ingin ${isApprove ? 'MENYETUJUI' : 'MENOLAK'} pinjaman ini?${topupConfirmDetail}${backdateSuffix}`;
}

interface ApprovalPinjamanProps {
  initialTab?: LoanApplicationStatusTab;
  initialPinjamanList?: any[];
  initialCounts?: { pending: number; approved: number };
  initialReviewLoan?: any;
  initialReviewRealtimeLoans?: any[];
}

interface ApprovalPinjamanContentProps extends ApprovalPinjamanProps {
  urlTab?: LoanApplicationStatusTab | null;
  urlLoanNo?: string;
  urlOpenDetail?: boolean;
  onClearOpenDetail?: () => void;
}

function ApprovalPinjamanContent({
  initialTab = 'PENDING',
  initialPinjamanList,
  initialCounts,
  initialReviewLoan,
  initialReviewRealtimeLoans,
  urlTab = null,
  urlLoanNo = '',
  urlOpenDetail = false,
  onClearOpenDetail,
}: ApprovalPinjamanContentProps = {}) {
  const { showToast, showConfirm } = useFeedback();
  const [pinjamanList, setPinjamanList] = useState<any[]>(initialPinjamanList || []);
  const [loading, setLoading] = useState(initialPinjamanList === undefined);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<LoanApplicationStatusTab>(urlTab ?? initialTab);
  const [counts, setCounts] = useState<{ pending: number; approved: number }>(
    initialCounts || { pending: 0, approved: 0 }
  );
  const [selectedLoanIdForModal, setSelectedLoanIdForModal] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>(urlLoanNo || '');
  const [selectedLoanTypeFilter, setSelectedLoanTypeFilter] = useState<string>('ALL');
  const [startDateFilter, setStartDateFilter] = useState<string>('');
  const [endDateFilter, setEndDateFilter] = useState<string>('');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [activeLoanTypes, setActiveLoanTypes] = useState<LoanType[]>([]);
  const [isResetModalOpen, setIsResetModalOpen] = useState<boolean>(false);
  const [resetConfirmText, setResetConfirmText] = useState<string>('');
  const [resettingLoans, setResettingLoans] = useState<boolean>(false);
  const [journalModalItem, setJournalModalItem] = useState<CashFlowReferenceModalItem | null>(null);
  const [journalRelatedItems, setJournalRelatedItems] = useState<CashFlowReferenceModalItem[]>([]);
  const [journalContractLabel, setJournalContractLabel] = useState<string>('');
  const [loadingJournalLoanId, setLoadingJournalLoanId] = useState<string | null>(null);
  const [reviewModalLoan, setReviewModalLoan] = useState<any | null>(initialReviewLoan ?? null);
  const [reviewRealtimeLoans, setReviewRealtimeLoans] = useState<any[]>(
    initialReviewRealtimeLoans ?? []
  );
  const [reviewRealtimeLoading, setReviewRealtimeLoading] = useState<boolean>(false);

  const isApprovedOrCompletedLoan = (loan: any): boolean => {
    const s = String(loan?.status || '').trim().toLowerCase();
    return ['active', 'approved', 'berjalan', 'disbursed', 'completed', 'paid_off', 'lunas', 'paid'].includes(s);
  };

  const handleOpenLoanJournal = async (loan: any) => {
    const loanId = String(loan?.id || '');
    const loanNumber = String(loan?.loan_number || '');
    const memberNrp = String(loan?.anggota?.nrp || '');
    if ((!loanId && !loanNumber) || loadingJournalLoanId) return;

    setLoadingJournalLoanId(loanId || loanNumber);
    try {
      const rows = await findAllCashFlowsByLoan({
        loanId: loanId || undefined,
        loanNumber: loanNumber || undefined,
        memberNrp: memberNrp || undefined,
      });
      if (rows.length > 0) {
        setJournalRelatedItems(rows);
        setJournalContractLabel(loanNumber);
        setJournalModalItem(rows[0]);
      } else {
        showToast(
          'Belum ada bukti jurnal kas tercatat untuk kontrak pinjaman ini (kemungkinan saldo migrasi pra-sistem).',
          'info'
        );
      }
    } catch (err: any) {
      showToast(err?.message || 'Gagal memuat bukti jurnal kas pinjaman.', 'error');
    } finally {
      setLoadingJournalLoanId(null);
    }
  };

  const urlDeepLinkKey = `${urlTab ?? ''}|${urlLoanNo}|${urlOpenDetail ? '1' : '0'}`;
  const appliedUrlKeyRef = useRef<string>(urlDeepLinkKey);
  const lastAutoOpenedLoanKeyRef = useRef<string>('');

  useEffect(() => {
    if (urlDeepLinkKey === appliedUrlKeyRef.current) return;
    appliedUrlKeyRef.current = urlDeepLinkKey;
    lastAutoOpenedLoanKeyRef.current = '';

    if (urlTab) {
      setActiveTab(urlTab);
    }
    if (urlLoanNo) {
      setSearchQuery(urlLoanNo);
    }
  }, [urlDeepLinkKey, urlTab, urlLoanNo]);

  useEffect(() => {
    if (!urlOpenDetail || !urlLoanNo || loading) return;
    if (urlTab && activeTab !== urlTab) return;

    const normalizedTarget = urlLoanNo.trim().toLowerCase();
    const openKey = `${activeTab}|${normalizedTarget}`;
    if (lastAutoOpenedLoanKeyRef.current === openKey) return;

    const matchedLoan = pinjamanList.find(
      (item) => String(item?.loan_number || '').trim().toLowerCase() === normalizedTarget
    );
    if (matchedLoan?.id) {
      lastAutoOpenedLoanKeyRef.current = openKey;
      setSelectedLoanIdForModal(String(matchedLoan.id));
    }
  }, [urlOpenDetail, urlLoanNo, loading, pinjamanList, activeTab, urlTab]);

  useEffect(() => {
    if (initialPinjamanList === undefined) {
      loadData(activeTab);
    }
  }, [activeTab]);

  useEffect(() => {
    if (initialCounts === undefined && initialPinjamanList === undefined) {
      if (typeof loanService.getApprovalCounts === 'function') {
        loanService
          .getApprovalCounts()
          .then((res) => {
            if (res) {
              setCounts((prev) => ({
                pending: typeof res.pending === 'number' ? res.pending : prev.pending,
                approved: typeof res.approved === 'number' ? res.approved : prev.approved,
              }));
            }
          })
          .catch(() => {});
      }
    }
    if (initialPinjamanList === undefined && typeof loanService.getActiveLoanTypes === 'function') {
      loanService.getActiveLoanTypes()
        .then(types => {
          if (Array.isArray(types)) setActiveLoanTypes(types);
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchQuery, selectedLoanTypeFilter, startDateFilter, endDateFilter, pageSize]);

  async function loadData(
    tab: LoanApplicationStatusTab = activeTab,
    options?: { forceRefresh?: boolean }
  ) {
    try {
      setLoading(true);
      setError(null);
      const data = await loanService.getLoanApplications(tab, options);
      setPinjamanList(data || []);
      setError(null);

      if (tab === 'PENDING') {
        setCounts(prev => ({ ...prev, pending: (data || []).length }));
      } else if (tab === 'APPROVED') {
        setCounts(prev => ({ ...prev, approved: (data || []).length }));
      }
    } catch (err: any) {
      setError(err.message || 'Gagal memuat data persetujuan');
    } finally {
      setLoading(false);
    }
  }

  const handleManualSync = async () => {
    await Promise.all([
      loadData(activeTab, { forceRefresh: true }),
      typeof loanService.getApprovalCounts === 'function'
        ? loanService
            .getApprovalCounts({ forceRefresh: true })
            .then((res) => {
              if (res) {
                setCounts({
                  pending: res.pending,
                  approved: res.approved,
                });
              }
            })
            .catch(() => {})
        : Promise.resolve(),
    ]);
  };

  const applyDecisionInPlace = (loanId: string, action: 'approved' | 'rejected') => {
    setPinjamanList((prev) => {
      if (activeTab === 'PENDING') {
        return prev.filter((item) => String(item.id) !== String(loanId));
      }
      if (activeTab === 'ALL') {
        return prev.map((item) =>
          String(item.id) === String(loanId)
            ? { ...item, status: action === 'approved' ? 'active' : 'rejected' }
            : item
        );
      }
      return prev;
    });

    setCounts((prev) => ({
      pending: Math.max(0, prev.pending - 1),
      approved: action === 'approved' ? prev.approved + 1 : prev.approved,
    }));
  };

  const openApprovalReviewModal = async (targetLoan: any) => {
    setReviewModalLoan(targetLoan);
    setReviewRealtimeLoans([]);
    const memberId = String(targetLoan?.member_id || targetLoan?.anggota?.id || '').trim();
    if (!memberId) return;

    setReviewRealtimeLoading(true);
    try {
      let liveLoans: any[] = [];
      if (typeof getRealtimeMemberLoans === 'function') {
        liveLoans = await getRealtimeMemberLoans(memberId);
      } else if (typeof loanService.getActiveLoansWithSchedulesByMember === 'function') {
        liveLoans = await loanService.getActiveLoansWithSchedulesByMember(memberId);
      }
      const activeOnly = (Array.isArray(liveLoans) ? liveLoans : []).filter((item: any) => {
        if (!item || String(item.id) === String(targetLoan?.id)) return false;
        if (item.status && !isRunningLoanStatus(item.status)) return false;
        const rem =
          typeof computeRealRemainingPrincipal === 'function'
            ? computeRealRemainingPrincipal(item)
            : Number(item.remaining_principal ?? item.sisa_pinjaman ?? item.amount ?? 0);
        return rem > 0;
      });
      setReviewRealtimeLoans(activeOnly);
    } catch (err) {
      console.warn('Gagal memuat pinjaman aktif paralel secara real-time, menggunakan data pengajuan:', err);
      setReviewRealtimeLoans([]);
    } finally {
      setReviewRealtimeLoading(false);
    }
  };

  const executeApproveLoan = async (targetLoan: any) => {
    const id = String(targetLoan?.id || '');
    if (!id) return;
    try {
      setActionLoading(id);
      const effectiveTxDate = toDateInputValue(targetLoan?.transaction_date);
      await loanService.approveLoan(id, effectiveTxDate || undefined);
      setReviewModalLoan(null);
      setReviewRealtimeLoans([]);
      showToast('Pengajuan pinjaman berhasil disetujui dan diaktifkan.', 'success');
      applyDecisionInPlace(id, 'approved');
    } catch (err: any) {
      showToast(err.message || 'Terjadi kesalahan', 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleAction = async (id: string, action: 'approved' | 'rejected') => {
    const isApprove = action === 'approved';
    const targetLoan = pinjamanList.find((item) => String(item.id) === String(id));
    if (isApprove && targetLoan) {
      await openApprovalReviewModal(targetLoan);
      return;
    }

    const confirmMessage = buildApprovalConfirmMessage(targetLoan, action, formatRupiah);

    const confirmed = await showConfirm({
      title: isApprove ? 'Setujui Pinjaman' : 'Tolak Pinjaman',
      message: confirmMessage,
      confirmText: isApprove ? 'Setujui' : 'Tolak',
      variant: isApprove ? 'primary' : 'danger',
    });
    if (!confirmed) {
      return;
    }

    try {
      setActionLoading(id);
      if (action === 'approved') {
        const effectiveTxDate = toDateInputValue(targetLoan?.transaction_date);
        await loanService.approveLoan(id, effectiveTxDate || undefined);
        showToast('Pengajuan pinjaman berhasil disetujui dan diaktifkan.', 'success');
      } else {
        await loanService.rejectLoan(id);
        showToast('Pinjaman berhasil ditolak', 'success');
      }
      applyDecisionInPlace(id, action);
    } catch (err: any) {
      showToast(err.message || 'Terjadi kesalahan', 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleResetActiveLoansToPending = async () => {
    if (resetConfirmText.trim() !== 'RESET PINJAMAN' || resettingLoans) {
      return;
    }

    try {
      setResettingLoans(true);
      const data =
        typeof loanService.revertPendingLoan === 'function'
          ? await loanService.revertPendingLoan({
              confirmationPhrase: resetConfirmText.trim(),
            })
          : await apiFetch<{ success: boolean; message?: string }>(
              '/api/loans/revert-pending',
              {
                method: 'POST',
                body: JSON.stringify({ confirmation_phrase: resetConfirmText.trim() }),
              }
            );
      if (data && data.success === false) {
        throw new Error(data.message || 'Gagal mengembalikan pinjaman ke status Pending.');
      }

      setIsResetModalOpen(false);
      setResetConfirmText('');
      showToast(
        (data as any)?.message ||
          'Pinjaman berhasil dikembalikan ke status Menunggu Persetujuan (Pending).',
        'success'
      );

      await handleManualSync();
    } catch (err: any) {
      showToast(err?.message || 'Gagal mengembalikan pinjaman ke status Pending.', 'error');
    } finally {
      setResettingLoans(false);
    }
  };

  const formatRupiah = (amount: number) => {
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      minimumFractionDigits: 0
    }).format(amount);
  };

  const formatDate = (dateStr?: string | null) => {
    if (!dateStr) return '-';
    try {
      const trimmed = dateStr.trim();
      const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00` : trimmed;
      const parsed = new Date(normalized);
      if (isNaN(parsed.getTime())) return dateStr;
      return parsed.toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      });
    } catch {
      return dateStr;
    }
  };

  const getMappedStatus = (status?: string, sisaPinjaman?: number | null): StatusType => {
    const s = (status || 'draft').trim().toLowerCase();
    if (s === 'active' || s === 'approved' || s === 'berjalan' || s === 'disbursed') return 'approved';
    if (s === 'completed' || s === 'paid_off' || s === 'lunas' || s === 'paid') {
      if (sisaPinjaman !== null && sisaPinjaman !== undefined && Number(sisaPinjaman) > 0) {
        return 'approved';
      }
      return 'lunas';
    }
    if (s === 'rejected' || s === 'ditolak') return 'rejected';
    return 'pending';
  };

  const toDateInputValue = (dateStr?: string | null): string => {
    if (!dateStr) return '';
    const trimmed = dateStr.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    if (isNaN(parsed.getTime())) return '';
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, '0');
    const day = String(parsed.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const loanTypeOptions = useMemo(() => {
    const map = new Map<string, { id: string; code?: string; name: string }>();
    for (const lt of activeLoanTypes) {
      if (lt?.id && lt?.name) {
        map.set(String(lt.id), { id: String(lt.id), code: lt.code, name: lt.name });
      }
    }
    for (const item of pinjamanList) {
      const lt = item?.loan_types;
      const ltId = lt?.id || item?.loan_type_id;
      if (ltId && lt?.name && !map.has(String(ltId))) {
        map.set(String(ltId), { id: String(ltId), code: lt.code, name: lt.name });
      }
    }
    return Array.from(map.values());
  }, [activeLoanTypes, pinjamanList]);

  const filteredApplications = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return pinjamanList.filter((item) => {
      if (q) {
        const nrp = String(item.anggota?.nrp || '').toLowerCase();
        const noAnggota = String(item.anggota?.no_anggota || '').toLowerCase();
        const nama = String(item.anggota?.nama || '').toLowerCase();
        const loanNumber = String(item.loan_number || '').toLowerCase();
        if (!nrp.includes(q) && !noAnggota.includes(q) && !nama.includes(q) && !loanNumber.includes(q)) {
          return false;
        }
      }

      if (selectedLoanTypeFilter !== 'ALL') {
        const matchId = String(item.loan_type_id || '') === selectedLoanTypeFilter;
        const matchRelId = String(item.loan_types?.id || '') === selectedLoanTypeFilter;
        const matchCode = String(item.loan_types?.code || '') === selectedLoanTypeFilter;
        if (!matchId && !matchRelId && !matchCode) {
          return false;
        }
      }

      if (startDateFilter || endDateFilter) {
        const rawDate =
          activeTab === 'APPROVED'
            ? item.approved_at || item.disbursed_at || item.transaction_date || item.created_at
            : item.transaction_date || item.created_at;
        const dateKey = toDateInputValue(rawDate);
        if (!dateKey) return false;
        if (startDateFilter && dateKey < startDateFilter) return false;
        if (endDateFilter && dateKey > endDateFilter) return false;
      }

      return true;
    });
  }, [pinjamanList, searchQuery, selectedLoanTypeFilter, startDateFilter, endDateFilter, activeTab]);

  const totalFilteredItems = filteredApplications.length;
  const totalPages = Math.max(1, Math.ceil(totalFilteredItems / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const startIndex = (safeCurrentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalFilteredItems);
  const paginatedApplications = filteredApplications.slice(startIndex, endIndex);

  const hasActiveFilters = Boolean(
    searchQuery || selectedLoanTypeFilter !== 'ALL' || startDateFilter || endDateFilter
  );

  const activeApprovedLoansCount = useMemo(() => {
    if (activeTab !== 'APPROVED') return 0;
    return pinjamanList.filter((item) => {
      const s = String(item?.status || '').trim().toLowerCase();
      return s === 'berjalan' || s === 'active' || s === 'approved' || s === 'disbursed';
    }).length;
  }, [activeTab, pinjamanList]);

  const handleExportExcel = () => {
    const data = filteredApplications.map(p => ({
      'No. Anggota': p.anggota?.no_anggota || p.anggota?.nrp || '-',
      'Nama Anggota': p.anggota?.nama || '-',
      'Tanggal Pengajuan': formatDate(p.transaction_date || p.created_at),
      'Tanggal Disetujui': formatDate(p.disbursed_at),
      'Jumlah Pinjaman': p.amount || p.principal_amount || 0,
      'Tenor (Bulan)': p.tenor || p.agreed_tenor_months || 0,
      'Status': p.status || 'draft'
    }));
    const tabSuffix = activeTab === 'PENDING' ? 'Menunggu' : activeTab === 'APPROVED' ? 'Disetujui' : 'Semua';
    exportToExcel(data, `Data_Pinjaman_${tabSuffix}`);
  };

  const handleExportPDF = () => {
    const headers = ['No. Anggota', 'Nama Anggota', 'Tgl Pengajuan', 'Tgl Disetujui', 'Jumlah', 'Tenor', 'Status'];
    const data = filteredApplications.map(p => [
      p.anggota?.no_anggota || p.anggota?.nrp || '-',
      p.anggota?.nama || '-',
      formatDate(p.transaction_date || p.created_at),
      formatDate(p.disbursed_at),
      formatRupiah(p.amount || p.principal_amount || 0),
      `${p.tenor || p.agreed_tenor_months || 0} Bulan`,
      p.status || 'draft'
    ]);
    const tabTitle = activeTab === 'PENDING' ? 'Menunggu Persetujuan' : activeTab === 'APPROVED' ? 'Sudah Disetujui' : 'Semua Riwayat';
    exportToPDF(headers, data, `Data_Pinjaman_${activeTab}`, `Laporan Persetujuan Pinjaman (${tabTitle})`);
  };

  const getEmptyMessage = () => {
    switch (activeTab) {
      case 'APPROVED':
        return 'Belum ada riwayat permohonan pinjaman yang disetujui.';
      case 'ALL':
        return 'Tidak ada riwayat permohonan pinjaman.';
      case 'PENDING':
      default:
        return 'Tidak ada pengajuan pinjaman yang menunggu persetujuan.';
    }
  };

  return (
    <AdminLayout>
      <div className="mb-6 flex justify-between items-end">
        <div>
          <h1 data-origin-static="true" className="text-2xl font-bold text-[#000000]">Persetujuan Pinjaman</h1>
          <p data-origin-static="true" className="text-[#000000]">Kelola persetujuan pinjaman anggota (Khusus Admin)</p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="btn-sync-approval"
            data-origin-static="true"
            onClick={handleManualSync}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2 bg-white text-[#000000] border border-slate-300 rounded-md hover:bg-slate-50 font-medium text-sm transition-colors disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Sinkronkan
          </button>
          {activeTab === 'APPROVED' && (
            <button
              type="button"
              data-testid="btn-reset-to-pending"
              data-origin-static="true"
              onClick={() => {
                setResetConfirmText('');
                setIsResetModalOpen(true);
              }}
              disabled={activeApprovedLoansCount === 0 || loading || resettingLoans}
              className="flex items-center gap-2 px-4 py-2 bg-amber-50 text-amber-800 border border-amber-300 rounded-md hover:bg-amber-100 font-medium text-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reset ke Pending
            </button>
          )}
          <button 
            data-origin-static="true"
            onClick={handleExportExcel}
            className="flex items-center gap-2 px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 font-medium text-sm transition-colors"
          >
            <Download className="w-4 h-4" />
            Export Excel
          </button>
          <button 
            data-origin-static="true"
            onClick={handleExportPDF}
            className="flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded-md hover:bg-red-700 font-medium text-sm transition-colors"
          >
            <FileText className="w-4 h-4" />
            Export PDF
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden">
        {/* Navigation Tabs */}
        <div className="flex border-b border-gray-200 bg-gray-50 px-4 pt-3 gap-2">
          <button
            type="button"
            data-testid="tab-pending"
            data-origin-static="true"
            onClick={() => {
              onClearOpenDetail?.();
              setActiveTab('PENDING');
            }}
            className={`flex items-center gap-2 pb-3 px-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'PENDING'
                ? 'border-[var(--color-primary)] text-[#000000] font-semibold'
                : 'border-transparent text-[#000000] hover:border-gray-300'
            }`}
          >
            Menunggu Persetujuan
            {counts.pending > 0 && (
              <DataOriginValue
                origin="VIRTUAL_COMPUTED"
                data-testid="badge-count-pending"
                className="px-2 py-0.5 text-xs font-semibold rounded-full bg-purple-50 text-[#6d28d9]"
              >
                {counts.pending}
              </DataOriginValue>
            )}
          </button>
          <button
            type="button"
            data-testid="tab-approved"
            data-origin-static="true"
            onClick={() => {
              onClearOpenDetail?.();
              setActiveTab('APPROVED');
            }}
            className={`flex items-center gap-2 pb-3 px-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'APPROVED'
                ? 'border-[var(--color-primary)] text-[#000000] font-semibold'
                : 'border-transparent text-[#000000] hover:border-gray-300'
            }`}
          >
            Sudah Disetujui
            {counts.approved > 0 && (
              <DataOriginValue
                origin="VIRTUAL_COMPUTED"
                data-testid="badge-count-approved"
                className="px-2 py-0.5 text-xs font-semibold rounded-full bg-purple-50 text-[#6d28d9]"
              >
                {counts.approved}
              </DataOriginValue>
            )}
          </button>
          <button
            type="button"
            data-testid="tab-all"
            data-origin-static="true"
            onClick={() => {
              onClearOpenDetail?.();
              setActiveTab('ALL');
            }}
            className={`flex items-center gap-2 pb-3 px-3 text-sm font-medium border-b-2 transition-colors ${
              activeTab === 'ALL'
                ? 'border-[var(--color-primary)] text-[#000000] font-semibold'
                : 'border-transparent text-[#000000] hover:border-gray-300'
            }`}
          >
            Semua Riwayat
          </button>
        </div>

        {/* Filter Toolbar */}
        <div className="p-4 bg-slate-50/70 border-b border-slate-200/80 flex flex-col lg:flex-row items-stretch lg:items-end justify-between gap-3">
          {/* Pencarian NRP / Nama / No Pinjaman */}
          <div className="flex-1 min-w-[220px]">
            <label
              htmlFor="approval-search-input"
              data-origin-static="true"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[#000000] mb-1"
            >
              Cari Anggota / Kontrak
            </label>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="approval-search-input"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari NRP, Nama Anggota, atau No. Pinjaman..."
                className="w-full h-9 pl-9 pr-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {/* Filter Jenis Pinjaman */}
          <div className="min-w-[190px]">
            <label
              htmlFor="approval-loan-type-filter"
              data-origin-static="true"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[#000000] mb-1"
            >
              Jenis Pinjaman
            </label>
            <select
              id="approval-loan-type-filter"
              value={selectedLoanTypeFilter}
              onChange={(e) => setSelectedLoanTypeFilter(e.target.value)}
              className="w-full h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="ALL">Semua Jenis Pinjaman</option>
              {loanTypeOptions.map((lt) => (
                <option key={lt.id} value={lt.id}>
                  {lt.name}
                </option>
              ))}
            </select>
          </div>

          {/* Filter Rentang Tanggal */}
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label
                htmlFor="approval-start-date-filter"
                data-origin-static="true"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[#000000] mb-1"
              >
                {activeTab === 'APPROVED' ? 'Tgl Disetujui (Dari)' : 'Dari Tanggal'}
              </label>
              <input
                id="approval-start-date-filter"
                type="date"
                value={startDateFilter}
                onChange={(e) => setStartDateFilter(e.target.value)}
                className="h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label
                htmlFor="approval-end-date-filter"
                data-origin-static="true"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[#000000] mb-1"
              >
                {activeTab === 'APPROVED' ? 'Tgl Disetujui (Sampai)' : 'Sampai Tanggal'}
              </label>
              <input
                id="approval-end-date-filter"
                type="date"
                value={endDateFilter}
                onChange={(e) => setEndDateFilter(e.target.value)}
                className="h-9 px-3 bg-white border border-slate-200 rounded-xl text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                data-origin-static="true"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedLoanTypeFilter('ALL');
                  setStartDateFilter('');
                  setEndDateFilter('');
                }}
                className="h-9 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-semibold transition-colors cursor-pointer"
              >
                Reset Filter
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-100 text-[#000000] text-sm">
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-[#000000]">No. Anggota</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-[#000000]">Nama Anggota</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-[#000000]">Tgl Pengajuan / Pencairan</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-[#000000]">Tgl Disetujui</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-right text-[#000000]">Jumlah Pinjaman</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-center text-[#000000]">Tenor</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-center text-[#000000]">Status</th>
                <th data-origin-static="true" className="py-3 px-4 font-medium border-b border-gray-200 text-center text-[#000000]">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-gray-500">
                    <Loader2 className="w-8 h-8 animate-spin mx-auto mb-2 text-[var(--color-primary)]" />
                    <p>Memuat data...</p>
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-red-500">
                    {error}
                  </td>
                </tr>
              ) : filteredApplications.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-gray-500">
                    {pinjamanList.length > 0 && hasActiveFilters
                      ? 'Tidak ada data pinjaman yang sesuai dengan filter pencarian.'
                      : getEmptyMessage()}
                  </td>
                </tr>
              ) : (
                paginatedApplications.map((p) => {
                  const isPending = !p.status || p.status === 'draft' || p.status === 'pending';
                  return (
                    <DataOriginScope
                      as="tr"
                      key={p.id}
                      source={p}
                      className="border-b border-gray-100 hover:bg-gray-50"
                    >
                      <td className="py-3 px-4 text-sm text-gray-900">
                        <div>{p.anggota?.no_anggota || p.anggota?.nrp || '-'}</div>
                        {p.loan_number && (
                          (activeTab === 'APPROVED' || activeTab === 'ALL') && isApprovedOrCompletedLoan(p) ? (
                            <button
                              type="button"
                              onClick={() => handleOpenLoanJournal(p)}
                              disabled={Boolean(loadingJournalLoanId)}
                              data-testid={`approval-loan-journal-btn-${p.loan_number}`}
                              title={`Buka Bukti Jurnal & Buku Pembantu Referensi ${p.loan_number}`}
                              className="mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-mono font-semibold transition-colors cursor-pointer disabled:opacity-60"
                            >
                              {loadingJournalLoanId === String(p.id) ? (
                                <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                              ) : (
                                <BookOpen className="w-3 h-3 shrink-0" />
                              )}
                              <span>{p.loan_number}</span>
                            </button>
                          ) : (
                            <div className="text-[11px] font-mono text-slate-400">{p.loan_number}</div>
                          )
                        )}
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-700">
                        <div className="font-medium text-gray-900">{p.anggota?.nama || '-'}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {p.loan_types?.name && (
                            <span className="inline-block rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                              {p.loan_types.name}
                            </span>
                          )}
                          {isGoodsMarkupLoan(p) && (
                            <span className="inline-block rounded-md bg-teal-50 border border-teal-200 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
                              Pembiayaan Barang (Markup)
                            </span>
                          )}
                        </div>
                        {isGoodsMarkupLoan(p) && p.item_description && (
                          <div className="mt-1 text-xs font-medium text-teal-800">
                            Barang: {p.item_description}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-600">
                        <div>{formatDate(p.transaction_date || p.created_at)}</div>
                        {isBackdatedLoanDate(p.transaction_date) && (
                          <span
                            data-testid={`badge-approval-backdate-${p.id}`}
                            className="mt-1 inline-block rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800"
                          >
                            Backdate / Audit
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-600">{formatDate(p.disbursed_at)}</td>
                      <td className="py-3 px-4 text-sm font-medium text-gray-900 text-right">
                        <div>{formatRupiah(p.amount || p.principal_amount || 0)}</div>
                        {isGoodsMarkupLoan(p) && (
                          <div className="mt-1 inline-block rounded-md bg-teal-50 border border-teal-200 px-2 py-0.5 text-[11px] font-medium text-teal-800 text-right">
                            Modal Supplier: {formatRupiah(Number(p.cost_price || 0))} • Margin:{' '}
                            {formatRupiah(Number(p.markup_amount || 0))} • Harga Jual Akad:{' '}
                            {formatRupiah(Number(p.amount || p.principal_amount || 0))}
                          </div>
                        )}
                        {Number(p.topup_settlement_amount || 0) > 0 && (() => {
                          const settlementVal = Number(p.topup_settlement_amount || 0);
                          const grossBase = isGoodsMarkupLoan(p)
                            ? Number(p.cost_price || 0)
                            : Number(p.amount || p.principal_amount || 0);
                          const netCash = Math.max(0, grossBase - settlementVal);
                          const oldNums =
                            Array.isArray(p.topup_old_loan_numbers) && p.topup_old_loan_numbers.length > 0
                              ? p.topup_old_loan_numbers.join(', ')
                              : 'Lama';
                          return (
                            <div className="mt-1 inline-block rounded-md bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[11px] font-medium text-indigo-800 text-right">
                              Top-Up • Potong Pelunasan {oldNums}: {formatRupiah(settlementVal)} • Sisa Diterima:{' '}
                              {formatRupiah(netCash)}
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-4 text-sm text-gray-700 text-center">
                        {p.tenor || p.agreed_tenor_months || 0} Bulan
                      </td>
                      <td className="py-3 px-4 text-sm text-center">
                        <StatusBadge status={getMappedStatus(p.status, p.sisa_pinjaman)} />
                      </td>
                      <td className="py-3 px-4 text-sm text-center">
                        <div className="flex justify-center gap-2">
                          {isPending && (
                            <>
                              <button 
                                onClick={() => handleAction(p.id, 'approved')}
                                disabled={actionLoading === p.id}
                                className="flex items-center gap-1 px-3 py-1.5 bg-green-100 text-green-700 hover:bg-green-200 rounded-md text-xs font-medium disabled:opacity-50"
                              >
                                {actionLoading === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle className="w-3 h-3" />}
                                Setujui
                              </button>
                              <button 
                                onClick={() => handleAction(p.id, 'rejected')}
                                disabled={actionLoading === p.id}
                                className="flex items-center gap-1 px-3 py-1.5 bg-red-100 text-red-700 hover:bg-red-200 rounded-md text-xs font-medium disabled:opacity-50"
                              >
                                {actionLoading === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <XCircle className="w-3 h-3" />}
                                Tolak
                              </button>
                            </>
                          )}
                          <a 
                            href={`/admin/pinjaman/${p.id}`}
                            onClick={(e) => {
                              if (!e.ctrlKey && !e.metaKey && e.button === 0) {
                                e.preventDefault();
                                setSelectedLoanIdForModal(p.id);
                              }
                            }}
                            className="flex items-center gap-1 px-3 py-1.5 bg-blue-100 text-blue-700 hover:bg-blue-200 rounded-md text-xs font-medium"
                          >
                            <Eye className="w-3 h-3" />
                            Detail
                          </a>
                        </div>
                      </td>
                    </DataOriginScope>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 bg-slate-50/70 border-t border-slate-200/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <span>Tampilkan</span>
            <select
              aria-label="Baris per halaman"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="h-8 px-2 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value={10}>10</option>
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
            <span>/ halaman</span>
            <span className="ml-2 text-slate-500">
              Menampilkan{' '}
              <span className="font-semibold text-slate-700">
                {totalFilteredItems === 0 ? 0 : startIndex + 1}-{endIndex}
              </span>{' '}
              dari <span className="font-semibold text-slate-700">{totalFilteredItems}</span> data
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCurrentPage((prev) => Math.max(1, prev - 1))}
              disabled={safeCurrentPage <= 1}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-white border border-slate-200 text-slate-700 font-medium hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <span className="px-2 font-medium text-slate-700">
              Halaman {safeCurrentPage} / {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setCurrentPage((prev) => Math.min(totalPages, prev + 1))}
              disabled={safeCurrentPage >= totalPages}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg bg-white border border-slate-200 text-slate-700 font-medium hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      <LoanDetailModal
        isOpen={selectedLoanIdForModal !== null}
        loanId={selectedLoanIdForModal}
        onClose={() => {
          setSelectedLoanIdForModal(null);
          onClearOpenDetail?.();
        }}
        onSuccess={() => loadData(activeTab)}
        onOpenCashFlowJournal={
          activeTab === 'APPROVED' || activeTab === 'ALL' ? handleOpenLoanJournal : undefined
        }
        loadingJournal={loadingJournalLoanId !== null && loadingJournalLoanId === String(selectedLoanIdForModal)}
      />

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

      {reviewModalLoan && (() => {
        const targetTypeCode = String(
          reviewModalLoan?.loan_type_code || reviewModalLoan?.loan_types?.code || ''
        )
          .trim()
          .toUpperCase();
        const targetTypeId = String(
          reviewModalLoan?.loan_type_id || reviewModalLoan?.loan_types?.id || ''
        ).trim();
        const targetRefId = String(reviewModalLoan?.refinanced_loan_id || '').trim();

        const liveSameTypeLoans = reviewRealtimeLoans.filter((item: any) => {
          if (targetRefId && String(item.id) === targetRefId) return true;
          const itemCode = String(
            item?.loan_type_code || item?.loan_types?.code || item?.lt_code || ''
          )
            .trim()
            .toUpperCase();
          if (targetTypeCode && itemCode) return itemCode === targetTypeCode;
          const itemTypeId = String(item?.loan_type_id || item?.loan_types?.id || '').trim();
          return Boolean(targetTypeId && itemTypeId && itemTypeId === targetTypeId);
        });
        const liveParallelLoans = reviewRealtimeLoans.filter(
          (item: any) => !liveSameTypeLoans.some((s: any) => String(s.id) === String(item.id))
        );

        const isGoods = isGoodsMarkupLoan(reviewModalLoan);
        const principalAmt = Number(
          reviewModalLoan?.principal_amount ?? reviewModalLoan?.amount ?? 0
        );
        const grossDisbursement = isGoods
          ? Number(
              reviewModalLoan?.cost_price ??
                Math.max(0, principalAmt - Number(reviewModalLoan?.markup_amount || 0))
            )
          : principalAmt;

        const liveSameTypeRemaining = liveSameTypeLoans.reduce(
          (sum: number, item: any) =>
            sum +
            (typeof computeRealRemainingPrincipal === 'function'
              ? computeRealRemainingPrincipal(item)
              : Number(item?.remaining_principal ?? item?.sisa_pinjaman ?? 0)),
          0
        );
        const fallbackSettlement = Number(reviewModalLoan?.topup_settlement_amount || 0);
        const effectiveSettlement =
          liveSameTypeRemaining > 0 ? liveSameTypeRemaining : fallbackSettlement;
        const netDisbursement = Math.max(0, grossDisbursement - effectiveSettlement);

        const oldLoanNumbers =
          liveSameTypeLoans.length > 0
            ? liveSameTypeLoans
                .map((item: any) => String(item.loan_number || item.id))
                .join(', ')
            : Array.isArray(reviewModalLoan?.topup_old_loan_numbers) &&
                reviewModalLoan.topup_old_loan_numbers.length > 0
              ? reviewModalLoan.topup_old_loan_numbers.join(', ')
              : targetRefId || '-';

        const hasTopUpCompensation =
          Boolean(targetRefId) ||
          effectiveSettlement > 0 ||
          liveSameTypeLoans.length > 0;
        const isApprovingThisLoan = actionLoading === String(reviewModalLoan.id);

        return (
          <div
            data-testid="approval-review-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-review-modal-title"
          >
            <div className="w-full max-w-xl rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-slate-50">
                <div>
                  <h2 id="approval-review-modal-title" className="text-base font-bold text-slate-900">
                    Tinjauan Persetujuan Pinjaman
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {reviewModalLoan?.anggota?.nama || reviewModalLoan?.member_nama || '-'} •{' '}
                    <span className="font-mono">{reviewModalLoan?.loan_number || reviewModalLoan?.id}</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!isApprovingThisLoan) {
                      setReviewModalLoan(null);
                      setReviewRealtimeLoans([]);
                    }
                  }}
                  disabled={isApprovingThisLoan}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50"
                  aria-label="Tutup modal tinjauan approval"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4 overflow-y-auto text-sm">
                <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                  <div>
                    <div className="text-slate-500">Jenis Pinjaman</div>
                    <div className="font-semibold text-slate-900 mt-0.5">
                      {reviewModalLoan?.loan_types?.name ||
                        reviewModalLoan?.loan_type_name ||
                        targetTypeCode ||
                        'Pinjaman Koperasi'}
                      {targetTypeCode ? (
                        <span className="ml-1.5 font-mono text-[11px] px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600">
                          {targetTypeCode}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Plafon / Nilai Akad</div>
                    <div className="font-bold text-slate-900 mt-0.5 tabular-nums">
                      {formatRupiah(principalAmt)} ({reviewModalLoan?.tenor || reviewModalLoan?.agreed_tenor_months || 0} Bln)
                    </div>
                  </div>
                </div>

                <div
                  data-testid="approval-parallel-loans-panel"
                  className="p-3.5 rounded-xl bg-sky-50/70 border border-sky-200 text-xs space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sky-900">
                      Ringkasan Pinjaman Aktif Paralel Anggota (Real-Time)
                    </span>
                    {reviewRealtimeLoading && (
                      <span className="inline-flex items-center gap-1 text-sky-700">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Memuat...
                      </span>
                    )}
                  </div>

                  {!reviewRealtimeLoading && reviewRealtimeLoans.length === 0 ? (
                    <p className="text-sky-800">
                      Anggota tidak memiliki pinjaman aktif lain saat ini.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {reviewRealtimeLoans.map((item: any) => {
                        const isSame = liveSameTypeLoans.some(
                          (s: any) => String(s.id) === String(item.id)
                        );
                        const rem =
                          typeof computeRealRemainingPrincipal === 'function'
                            ? computeRealRemainingPrincipal(item)
                            : Number(item?.remaining_principal ?? item?.sisa_pinjaman ?? 0);
                        const itemTypeCode = String(
                          item?.loan_type_code || item?.loan_types?.code || item?.lt_code || 'REGULER'
                        )
                          .trim()
                          .toUpperCase();
                        return (
                          <div
                            key={item.id}
                            className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border ${
                              isSame
                                ? 'bg-indigo-50 border-indigo-200 text-indigo-900'
                                : 'bg-white border-sky-200 text-slate-700'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px]">
                                {itemTypeCode}
                              </span>
                              <span className="font-semibold text-slate-900">
                                {item.loan_number || item.id}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  isSame
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {isSame ? 'Jenis Sama (Top-Up)' : 'Paralel Tetap Berjalan'}
                              </span>
                            </div>
                            <span className="font-semibold tabular-nums">
                              Sisa Pokok: {formatRupiah(rem)}
                            </span>
                          </div>
                        );
                      })}
                      {liveParallelLoans.length > 0 && (
                        <p className="text-[11px] text-sky-800 pt-0.5">
                          Pinjaman paralel dengan kode jenis berbeda tetap berjalan beriringan setelah akad ini disetujui.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {hasTopUpCompensation && (
                  <div
                    data-testid="approval-topup-compensation-panel"
                    className="p-4 rounded-xl bg-indigo-50 border border-indigo-200 text-xs space-y-2"
                  >
                    <div className="font-bold text-indigo-950">
                      Panel Kompensasi Top-Up Pinjaman Sejenis
                    </div>
                    <div className="space-y-1 text-indigo-900">
                      <div className="flex justify-between gap-2">
                        <span>Nomor Akad Lama:</span>
                        <span className="font-mono font-bold">{oldLoanNumbers}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Nilai Pencairan Pinjaman Baru:</span>
                        <DataOriginValue
                          origin="VIRTUAL_COMPUTED"
                          data-testid="modal-gross-disbursement"
                          className="font-semibold tabular-nums text-[#6d28d9]"
                        >
                          {formatRupiah(grossDisbursement)}
                        </DataOriginValue>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span>Sisa Pokok Kompensasi:</span>
                        <DataOriginValue
                          origin="VIRTUAL_COMPUTED"
                          data-testid="modal-effective-settlement"
                          className="font-bold tabular-nums text-[#6d28d9]"
                        >
                          - {formatRupiah(effectiveSettlement)}
                        </DataOriginValue>
                      </div>
                      <div className="flex justify-between gap-2 pt-1.5 border-t border-indigo-200 font-bold text-sm">
                        <span>Pencairan Bersih Diterima:</span>
                        <DataOriginValue
                          origin="VIRTUAL_COMPUTED"
                          data-testid="modal-net-disbursement"
                          className="tabular-nums text-[#6d28d9]"
                        >
                          {formatRupiah(netDisbursement)}
                        </DataOriginValue>
                      </div>
                    </div>
                    <p className="text-[11px] text-indigo-800 bg-white/80 rounded-lg p-2 border border-indigo-200/80 leading-relaxed">
                      <strong>Konfirmasi Otomatis:</strong> Akad lama ({oldLoanNumbers}) akan otomatis dilunasi kompensasi sebelum akad baru ini diaktifkan.
                    </p>
                  </div>
                )}

                <p className="text-xs text-slate-600 leading-relaxed bg-amber-50/70 border border-amber-200 rounded-xl p-3">
                  {buildApprovalConfirmMessage(reviewModalLoan, 'approved', formatRupiah)}
                </p>
              </div>

              <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  data-testid="btn-cancel-approve-modal"
                  onClick={() => {
                    setReviewModalLoan(null);
                    setReviewRealtimeLoans([]);
                  }}
                  disabled={isApprovingThisLoan}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 transition-colors disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  data-testid="btn-confirm-approve-loan"
                  onClick={() => void executeApproveLoan(reviewModalLoan)}
                  disabled={isApprovingThisLoan}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 transition-colors disabled:opacity-50"
                >
                  {isApprovingThisLoan ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle className="w-3.5 h-3.5" />
                  )}
                  Setujui &amp; Aktifkan
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {isResetModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-loans-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white shadow-xl border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 bg-amber-50/70">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <h2 id="reset-loans-modal-title" className="text-base font-bold text-slate-900">
                  Reset Pinjaman Berjalan ke Pending
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!resettingLoans) {
                    setIsResetModalOpen(false);
                    setResetConfirmText('');
                  }
                }}
                disabled={resettingLoans}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50"
                aria-label="Tutup modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-sm text-slate-600">
              <ul className="space-y-2 list-disc pl-5 text-xs leading-relaxed text-slate-700">
                <li>
                  Sebanyak{' '}
                  <span className="font-bold text-slate-900">
                    {activeApprovedLoansCount} kontrak pinjaman berstatus Berjalan
                  </span>{' '}
                  akan dikembalikan ke tab{' '}
                  <span className="font-semibold text-slate-900">
                    Menunggu Persetujuan (Pending)
                  </span>
                  .
                </li>
                <li>
                  Jadwal angsuran di Matriks Pinjaman dan catatan Kas Keluar pencairan di Laporan
                  Keuangan terkait kontrak tersebut akan dibersihkan otomatis. Data pengajuan awal
                  anggota tetap aman.
                </li>
              </ul>

              <div>
                <label
                  htmlFor="reset-loans-confirm-input"
                  className="block text-xs font-semibold text-slate-700 mb-1.5"
                >
                  Ketik <span className="font-mono font-bold text-rose-600">RESET PINJAMAN</span>{' '}
                  untuk konfirmasi:
                </label>
                <input
                  id="reset-loans-confirm-input"
                  type="text"
                  value={resetConfirmText}
                  onChange={(e) => setResetConfirmText(e.target.value)}
                  disabled={resettingLoans}
                  placeholder="Ketik RESET PINJAMAN"
                  autoFocus
                  className="w-full h-10 px-3 bg-white border border-slate-300 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:bg-slate-100"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setIsResetModalOpen(false);
                  setResetConfirmText('');
                }}
                disabled={resettingLoans}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                data-testid="btn-confirm-reset-to-pending"
                onClick={handleResetActiveLoansToPending}
                disabled={resetConfirmText.trim() !== 'RESET PINJAMAN' || resettingLoans}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {resettingLoans && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Kembalikan ke Pending
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}

function ApprovalPinjamanWithRouter(props: ApprovalPinjamanProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = (searchParams.get('tab') || '').trim().toLowerCase();
  const urlTab: LoanApplicationStatusTab | null =
    rawTab === 'history' || rawTab === 'all'
      ? 'ALL'
      : rawTab === 'approved'
        ? 'APPROVED'
        : rawTab === 'pending'
          ? 'PENDING'
          : null;
  const urlLoanNo = (searchParams.get('loanNo') || '').trim();
  const rawOpenDetail = (searchParams.get('openDetail') || '').trim().toLowerCase();
  const urlOpenDetail = rawOpenDetail === '1' || rawOpenDetail === 'true';

  const handleClearOpenDetail = useCallback(() => {
    if (!searchParams.has('openDetail')) return;
    const next = new URLSearchParams(searchParams);
    next.delete('openDetail');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  return (
    <ApprovalPinjamanContent
      {...props}
      urlTab={urlTab}
      urlLoanNo={urlLoanNo}
      urlOpenDetail={urlOpenDetail}
      onClearOpenDetail={handleClearOpenDetail}
    />
  );
}

export default function ApprovalPinjaman(props: ApprovalPinjamanProps = {}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <ApprovalPinjamanWithRouter {...props} />;
  }
  return <ApprovalPinjamanContent {...props} />;
}
