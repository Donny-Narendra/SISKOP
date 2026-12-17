import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  Calendar,
  User,
  ShieldCheck,
  CreditCard,
  CheckCircle2,
  AlertCircle,
  Square,
  Receipt,
  FileText,
  Loader2,
  AlertTriangle,
  History,
  TrendingUp,
} from 'lucide-react';
import {
  getLoanInteractiveGrid,
  toggleLoanSchedulePaid,
  calculateRemainingInstallmentDeficit,
  parseLoanCutoffDateInfo,
  isScheduleBeforeLoanCutOff,
  LoanInteractiveGridSummary,
  LoanGridPeriod,
  MONTH_NAMES,
} from '../../services/loanMatrixService';
import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  isValidPeriodKey,
  parseVirtualLoanScheduleId,
} from '../../shared/engines/loanScheduleEngine';
import { formatCurrency } from '../../utils/formatCurrency';
import { DataOriginScope, DataOriginValue } from '../common/DataOriginScope';
import { generateLoanReceiptNumber } from '../../utils/receiptGenerator';

export interface LoanScheduleModalProps {
  loanId: string;
  memberNrp: string;
  memberName: string;
  onClose: () => void;
  onSuccess?: () => void;
  initialData?: LoanInteractiveGridSummary | null;
  initialLoading?: boolean;
  initialEvidencePeriod?: LoanGridPeriod | null;
  initialCutoffDate?: string | null;
  initialOpeningPaidBalance?: number;
}

/**
 * Format nominal tarif menjadi label ringkas (misal 277000 -> Rp 277k, 1000000 -> Rp 1jt)
 */
export function formatRateBadge(amount: number): string {
  if (amount >= 1000000) {
    const jt = amount / 1000000;
    return `Rp ${jt % 1 === 0 ? jt : jt.toFixed(1)}jt`;
  }
  if (amount >= 1000) {
    const k = amount / 1000;
    return `Rp ${k % 1 === 0 ? k : k.toFixed(1)}k`;
  }
  return `Rp ${amount.toLocaleString('id-ID')}`;
}

/**
 * Format tanggal Indonesia ringkas
 */
export function formatDateIndo(dateStr?: string | null): string {
  if (!dateStr) return '-';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '-';
  const monthName = MONTH_NAMES[d.getMonth()] || '';
  return `${d.getDate()} ${monthName} ${d.getFullYear()}`;
}

/**
 * Dapatkan saldo terangsur awal / baseline dari data pinjaman (impor Excel)
 */
export const getImportedRepaidBalance = (loan: any): number => {
  if (!loan) return 0;
  if (loan.jumlah_terangsur && Number(loan.jumlah_terangsur) > 0) {
    return Number(loan.jumlah_terangsur);
  }
  const principal = Number(loan.principal_amount || loan.amount || loan.principalAmount || 0);
  let sisa: number | null = null;
  if (loan.sisa_pinjaman !== undefined && loan.sisa_pinjaman !== null) {
    sisa = Number(loan.sisa_pinjaman);
  } else if (loan.sisaPinjaman !== undefined && loan.sisaPinjaman !== null) {
    sisa = Number(loan.sisaPinjaman);
  } else if (loan.notes && typeof loan.notes === 'string') {
    const match = loan.notes.match(/Sisa:\s*Rp\s*([\d\.,]+)/i);
    if (match && match[1]) {
      const parsed = Number(match[1].replace(/\./g, '').replace(',', '.'));
      if (!isNaN(parsed)) {
        sisa = parsed;
      }
    }
  }

  if (sisa !== null && !isNaN(sisa)) {
    return Math.max(0, principal - sisa);
  }

  if (loan.totalPaid && Number(loan.totalPaid) > 0) {
    return Number(loan.totalPaid);
  }

  return 0;
};


type Engine1ExtendedGridSummary = LoanInteractiveGridSummary & {
  loan_type_code?: string | null;
  loanTypeCode?: string | null;
  first_due_period?: string | null;
  monthly_installment?: number | null;
  last_installment_amount?: number | null;
  paid_terms_count?: number | null;
  paid_principal?: number | null;
  remaining_principal?: number | null;
  next_unpaid_period?: string | null;
  status?: string | null;
  closed_at?: string | null;
  closed_reason?: string | null;
  payment_history_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
};

function getLastDayOfMonthIsoFromPeriodKey(periodKey: string): string {
  const year = Number(periodKey.slice(0, 4));
  const month = Number(periodKey.slice(5, 7));
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return `${periodKey}-01`;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function buildEngine1PeriodsForModal(
  rawData: Engine1ExtendedGridSummary | null,
  fallbackLoanId: string
): LoanGridPeriod[] {
  if (!rawData) return [];
  const existingPeriods = Array.isArray(rawData.periods) ? rawData.periods : [];
  const expectedTenor = Math.max(0, Math.trunc(Number(rawData.tenor || 0)));

  const hasEngine1Metadata =
    (typeof rawData.first_due_period === 'string' &&
      isValidPeriodKey(rawData.first_due_period.trim())) ||
    Number(rawData.monthly_installment || 0) > 0 ||
    (typeof rawData.payment_history_json === 'string' &&
      rawData.payment_history_json.trim().length > 0 &&
      rawData.payment_history_json.trim() !== '[]');

  const needsVirtualReconstruction =
    hasEngine1Metadata &&
    expectedTenor > 0 &&
    existingPeriods.length < expectedTenor;

  if (!needsVirtualReconstruction) {
    return existingPeriods;
  }

  const resolvedLoanId = String(rawData.loanId || fallbackLoanId || '').trim();
  const state = hydrateLoanEngineStateFromRow({
    id: resolvedLoanId,
    member_id: String(rawData.memberId || ''),
    loan_type_code: rawData.loan_type_code ?? rawData.loanTypeCode ?? 'REGULER',
    principal_amount: Math.max(0, Math.round(Number(rawData.principalAmount || 0))),
    tenor_months: expectedTenor,
    first_due_period: rawData.first_due_period ?? null,
    disbursed_at: rawData.disbursedAt ?? null,
    monthly_installment: rawData.monthly_installment ?? rawData.monthlyTarget,
    last_installment_amount: rawData.last_installment_amount ?? null,
    paid_terms_count: rawData.paid_terms_count ?? null,
    paid_principal: rawData.paid_principal ?? rawData.totalPaid ?? null,
    remaining_principal: rawData.remaining_principal ?? rawData.sisaPinjaman ?? null,
    next_unpaid_period: rawData.next_unpaid_period ?? null,
    status: rawData.status ?? (rawData.sisaPinjaman === 0 ? 'PAID' : 'ACTIVE'),
    closed_at: rawData.closed_at ?? null,
    closed_reason: rawData.closed_reason ?? null,
    payment_history_json: rawData.payment_history_json ?? null,
    monthly_summary_json: rawData.monthly_summary_json ?? null,
    yearly_summary_json: rawData.yearly_summary_json ?? null,
  });

  const virtualRows = generateVirtualLoanSchedule(state);
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const todayStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const historyByRef = new Map(state.payment_history.map((entry) => [entry.ref, entry]));

  return virtualRows.map((v) => {
    const dueDate = getLastDayOfMonthIsoFromPeriodKey(v.due_period);
    const dueYear = Number(v.due_period.slice(0, 4));
    const dueMonth = Number(v.due_period.slice(5, 7));
    const monthName = MONTH_NAMES[dueMonth - 1] || 'Bln';
    const yearShort = String(dueYear).slice(-2);
    const matchedEntry = v.payment_ref ? historyByRef.get(v.payment_ref) : undefined;
    const isPaid = v.status === 'PAID';
    const status: LoanGridPeriod['status'] = isPaid
      ? 'PAID'
      : dueDate > todayStr
        ? 'PROJECTED'
        : 'UNPAID';

    return {
      id: formatVirtualLoanScheduleId(resolvedLoanId, v.term_number),
      loanId: resolvedLoanId,
      periodNumber: v.term_number,
      dueDate,
      targetAmount: v.target_amount,
      paidAmount: v.paid_amount,
      status,
      label: `Bulan ${v.term_number} [${monthName}-${yearShort}]`,
      isCurrentMonth: dueYear === currentYear && dueMonth === currentMonth,
      repayments:
        isPaid && (matchedEntry || v.payment_ref)
          ? [
              {
                id: v.payment_ref || `${resolvedLoanId}-t${v.term_number}`,
                amountPaid: v.paid_amount,
                paymentDate: matchedEntry?.date || v.payment_date || dueDate,
                paymentMethod: matchedEntry?.method || 'potong_gaji',
                notes:
                  matchedEntry?.notes ||
                  (v.payment_kind && v.payment_kind !== 'REGULAR'
                    ? `${v.payment_kind} (${v.payment_ref || ''})`
                    : null),
                receiptNumber: v.payment_ref || null,
              },
            ]
          : [],
    };
  });
}

export default function LoanScheduleModal({
  loanId,
  memberNrp,
  memberName,
  onClose,
  onSuccess,
  initialData = null,
  initialLoading,
  initialEvidencePeriod = null,
  initialCutoffDate,
  initialOpeningPaidBalance,
}: LoanScheduleModalProps) {
  const [data, setData] = useState<LoanInteractiveGridSummary | null>(initialData);
  const [loading, setLoading] = useState(initialLoading ?? (initialData ? false : true));

  // Saldo referensi permanen / baseline saldo terangsur hasil impor yang tidak boleh di-nol-kan
  const baselineRepaidBalanceRef = useRef<number>(
    initialData ? getImportedRepaidBalance(initialData) : 0
  );

  const initialTarget = Number(initialEvidencePeriod?.targetAmount || 0);
  const initialPaid = Number(initialEvidencePeriod?.paidAmount || 0);
  const initialRoundedRemaining = Math.max(0, Math.round(initialTarget - initialPaid));
  const initialDeficit = initialEvidencePeriod
    ? (initialRoundedRemaining > 0 ? initialRoundedRemaining : Math.round(initialTarget))
    : 0;

  // Sub-modal state: Input Bukti Pelunasan / Setoran Angsuran
  const [evidenceModalOpen, setEvidenceModalOpen] = useState(Boolean(initialEvidencePeriod));
  const [selectedPeriodForEvidence, setSelectedPeriodForEvidence] = useState<LoanGridPeriod | null>(
    initialEvidencePeriod || null
  );
  const [evidenceAmount, setEvidenceAmount] = useState<number | string>(
    initialEvidencePeriod ? initialDeficit : 0
  );
  const [evidenceReceiptNo, setEvidenceReceiptNo] = useState(
    initialEvidencePeriod
      ? generateLoanReceiptNumber(initialData?.loanNumber || data?.loanNumber, initialEvidencePeriod.periodNumber)
      : ''
  );
  const [evidencePaymentMethod, setEvidencePaymentMethod] = useState('potong_gaji');
  const [evidenceNotes, setEvidenceNotes] = useState(
    initialEvidencePeriod && initialRoundedRemaining > 0 && initialPaid > 0
      ? `Pelunasan selisih/kekurangan pembulatan angsuran bulan ke-${initialEvidencePeriod.periodNumber}`
      : ''
  );
  const [evidenceAuditMode, setEvidenceAuditMode] = useState(false);
  const [evidenceErrorMessage, setEvidenceErrorMessage] = useState<string | null>(null);
  const [savingEvidence, setSavingEvidence] = useState(false);

  // Sub-modal state: Konfirmasi Cancel Pembayaran (Uncheck)
  const [uncheckModalOpen, setUncheckModalOpen] = useState(false);
  const [selectedPeriodForUncheck, setSelectedPeriodForUncheck] = useState<LoanGridPeriod | null>(null);
  const [uncheckReason, setUncheckReason] = useState('');
  const [uncheckAuditMode, setUncheckAuditMode] = useState(false);
  const [uncheckErrorMessage, setUncheckErrorMessage] = useState<string | null>(null);
  const [unchecking, setUnchecking] = useState(false);

  // Pagination & Filter Tahun ringan untuk jadwal virtual panjang (> 24 termin, mis. 200 bulan)
  const [selectedScheduleYear, setSelectedScheduleYear] = useState<string>('ALL');
  const [schedulePage, setSchedulePage] = useState<number>(1);
  const [showAllSchedulePeriods, setShowAllSchedulePeriods] = useState<boolean>(false);
  const [gridErrorMessage, setGridErrorMessage] = useState<string | null>(null);

  // Sub-modal state: Riwayat Pembayaran / Bukti Kwitansi
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [selectedPeriodForHistory, setSelectedPeriodForHistory] = useState<LoanGridPeriod | null>(null);

  // Reference React untuk kontainer scroll tabel dan kolom bulan berjalan
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const currentMonthColRef = useRef<HTMLTableHeaderCellElement | null>(null);

  // Inisialisasi baseline balance jika initialData tersedia
  useEffect(() => {
    if (initialData && baselineRepaidBalanceRef.current === 0) {
      const initialBaseline = getImportedRepaidBalance(initialData);
      if (initialBaseline > 0) {
        baselineRepaidBalanceRef.current = initialBaseline;
      }
    }
  }, [initialData]);

  // Fetch full data for the loan grid
  const fetchGridData = async () => {
    setGridErrorMessage(null);
    try {
      const summary = await getLoanInteractiveGrid(loanId);
      setData(summary);
      if (baselineRepaidBalanceRef.current === 0) {
        const computedBaseline = getImportedRepaidBalance(summary);
        if (computedBaseline > 0) {
          baselineRepaidBalanceRef.current = computedBaseline;
        }
      }
    } catch (err: any) {
      console.error('Error fetching loan interactive grid:', err);
      setGridErrorMessage(err?.message || 'Gagal memuat data buku bantu angsuran pinjaman.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!initialData) {
      fetchGridData();
    } else if (baselineRepaidBalanceRef.current === 0) {
      const computedBaseline = getImportedRepaidBalance(initialData);
      if (computedBaseline > 0) {
        baselineRepaidBalanceRef.current = computedBaseline;
      }
    }
  }, [loanId]);

  // Auto-scroll ke bulan berjalan saat modal selesai dimuat
  useEffect(() => {
    if (!loading && data) {
      const timer = setTimeout(() => {
        if (currentMonthColRef.current) {
          currentMonthColRef.current.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
            inline: 'center',
          });
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [loading, data]);

  // Toggle single period checkbox (satu arah: hanya izinkan Cancel Pembayaran pada periode yang sudah lunas)
  const handleTogglePeriod = (period: LoanGridPeriod) => {
    if (period.status !== 'PAID') return;
    setSelectedPeriodForUncheck(period);
    setUncheckReason('');
    setUncheckAuditMode(false);
    setUncheckErrorMessage(null);
    setUncheckModalOpen(true);
  };

  // Submit Evidence (pembayaran FIFO / periode terpilih + invalidasi cache active_loans)
  const handleSubmitEvidence = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!selectedPeriodForEvidence) return;

    setSavingEvidence(true);
    setEvidenceErrorMessage(null);
    try {
      const paymentAmount = Math.round(Number(evidenceAmount));
      const parsedVirt = parseVirtualLoanScheduleId(selectedPeriodForEvidence.id);
      const resolvedLoanId = selectedPeriodForEvidence.loanId || parsedVirt?.loanId || loanId;
      const resolvedPeriod =
        selectedPeriodForEvidence.dueDate && selectedPeriodForEvidence.dueDate.length >= 7
          ? selectedPeriodForEvidence.dueDate.slice(0, 7)
          : undefined;

      await toggleLoanSchedulePaid(selectedPeriodForEvidence.id, true, {
        loanId: resolvedLoanId,
        termNumber: selectedPeriodForEvidence.periodNumber ?? parsedVirt?.termNumber,
        period: resolvedPeriod,
        amount: paymentAmount > 0 ? paymentAmount : Math.round(Number(selectedPeriodForEvidence.targetAmount || 0)),
        receiptNo: evidenceReceiptNo.trim() || undefined,
        paymentMethod: evidencePaymentMethod,
        notes: evidenceNotes.trim() || undefined,
        recordCashFlow: !evidenceAuditMode,
        auditMode: evidenceAuditMode,
      });

      setEvidenceModalOpen(false);
      setSelectedPeriodForEvidence(null);
      await fetchGridData();
      onSuccess?.();
    } catch (err: any) {
      console.error('Gagal menyimpan bukti pelunasan angsuran:', err);
      setEvidenceErrorMessage(err?.message || 'Gagal menyimpan bukti pelunasan angsuran.');
    } finally {
      setSavingEvidence(false);
    }
  };

  // Confirm Cancel Pembayaran (action: 'cancel_pembayaran' + 409 Conflict guard)
  const handleConfirmUncheck = async () => {
    if (!selectedPeriodForUncheck) return;
    if (!uncheckReason.trim()) return;

    const targetPeriodId = selectedPeriodForUncheck.id;
    const parsedVirt = parseVirtualLoanScheduleId(targetPeriodId);
    const resolvedLoanId = selectedPeriodForUncheck.loanId || parsedVirt?.loanId || loanId;
    const resolvedTermNumber =
      selectedPeriodForUncheck.periodNumber ?? parsedVirt?.termNumber;
    const resolvedPeriod =
      selectedPeriodForUncheck.dueDate && selectedPeriodForUncheck.dueDate.length >= 7
        ? selectedPeriodForUncheck.dueDate.slice(0, 7)
        : undefined;

    setUnchecking(true);
    setUncheckErrorMessage(null);
    try {
      await toggleLoanSchedulePaid(targetPeriodId, false, {
        loanId: resolvedLoanId,
        termNumber: resolvedTermNumber,
        period: resolvedPeriod,
        notes: uncheckReason.trim(),
        recordCashFlow: !uncheckAuditMode,
        auditMode: uncheckAuditMode,
      });

      setData(prev => {
        if (!prev) return null;
        const targetPeriod = prev.periods.find(p => p.id === targetPeriodId);
        const removedPaid = Number(targetPeriod?.paidAmount || 0);
        const nextTotalPaid = Math.max(0, Number(prev.totalPaid || 0) - removedPaid);
        const nextPeriods = prev.periods.map(p =>
          p.id === targetPeriodId
            ? {
                ...p,
                paidAmount: 0,
                status: 'UNPAID' as const,
                repayments: [],
              }
            : p
        );
        return {
          ...prev,
          totalPaid: nextTotalPaid,
          sisaPinjaman: Math.max(0, prev.principalAmount - nextTotalPaid),
          isBalanced: nextTotalPaid >= prev.principalAmount,
          periods: nextPeriods,
        };
      });
      setUncheckModalOpen(false);
      setSelectedPeriodForUncheck(null);
      setUncheckReason('');
      await fetchGridData();
      onSuccess?.();
    } catch (err: any) {
      console.error('Gagal memproses Cancel Pembayaran angsuran:', err);
      const status = err?.status;
      const rawMessage =
        err?.message || 'Gagal memproses Cancel Pembayaran angsuran.';
      const isConflict =
        status === 409 ||
        String(rawMessage).includes('409') ||
        String(rawMessage).toLowerCase().includes('konflik') ||
        String(rawMessage).toLowerCase().includes('pinjaman aktif jenis');
      setUncheckErrorMessage(
        isConflict
          ? rawMessage.includes('409')
            ? rawMessage
            : `409 Conflict: ${rawMessage}`
          : rawMessage
      );
    } finally {
      setUnchecking(false);
    }
  };

  // Open History Modal
  const handleOpenHistoryModal = (period: LoanGridPeriod) => {
    setSelectedPeriodForHistory(period);
    setHistoryModalOpen(true);
  };

  const principal = data?.principalAmount || 0;
  const totalPaid = data?.totalPaid || 0;
  const sisa = data?.sisaPinjaman || 0;
  const isBalanced = data?.isBalanced || totalPaid >= principal;

  const effectiveCutoffDate =
    initialCutoffDate ??
    data?.cutoffDate ??
    null;
  const cutoffInfo = useMemo(
    () => parseLoanCutoffDateInfo(effectiveCutoffDate),
    [effectiveCutoffDate]
  );
  const formattedCutoffDate =
    data?.formattedCutoffDate ??
    cutoffInfo?.formattedDate ??
    'Awal';

  const { visiblePeriods, openingPaidBalance, openingPaidPeriodsCount } = useMemo(() => {
    const allPeriods = buildEngine1PeriodsForModal(
      data as Engine1ExtendedGridSummary | null,
      loanId
    );
    if (!effectiveCutoffDate) {
      const explicitOpening =
        initialOpeningPaidBalance ?? data?.openingPaidBalance ?? 0;
      const explicitCount = data?.openingPaidPeriodsCount ?? 0;
      return {
        visiblePeriods: allPeriods,
        openingPaidBalance: explicitOpening,
        openingPaidPeriodsCount: explicitCount,
      };
    }

    const preCutoff = allPeriods.filter(p =>
      isScheduleBeforeLoanCutOff(p.dueDate, effectiveCutoffDate)
    );
    const forward = allPeriods.filter(
      p => !isScheduleBeforeLoanCutOff(p.dueDate, effectiveCutoffDate)
    );
    const preCutoffPaid = preCutoff.reduce(
      (sum, p) => sum + Number(p.paidAmount || 0),
      0
    );
    const computedOpening =
      initialOpeningPaidBalance ??
      (data?.openingPaidBalance !== undefined
        ? Math.max(data.openingPaidBalance, preCutoffPaid)
        : preCutoffPaid);
    const computedCount =
      data?.openingPaidPeriodsCount !== undefined
        ? Math.max(data.openingPaidPeriodsCount, preCutoff.length)
        : preCutoff.length;

    return {
      visiblePeriods: forward,
      openingPaidBalance: computedOpening,
      openingPaidPeriodsCount: computedCount,
    };
  }, [data, loanId, effectiveCutoffDate, initialOpeningPaidBalance]);

  const availableScheduleYears = useMemo(() => {
    const yearSet = new Set<string>();
    for (const p of visiblePeriods) {
      const y = String(p.dueDate || '').slice(0, 4);
      if (/^\d{4}$/.test(y)) {
        yearSet.add(y);
      }
    }
    return Array.from(yearSet).sort();
  }, [visiblePeriods]);

  const yearFilteredPeriods = useMemo(() => {
    if (selectedScheduleYear === 'ALL') return visiblePeriods;
    return visiblePeriods.filter((p) => String(p.dueDate || '').startsWith(selectedScheduleYear));
  }, [visiblePeriods, selectedScheduleYear]);

  const isLongSchedule = visiblePeriods.length > 24;
  const SCHEDULE_PAGE_SIZE = 24;
  const totalSchedulePages = Math.max(
    1,
    Math.ceil(yearFilteredPeriods.length / SCHEDULE_PAGE_SIZE)
  );
  const safeSchedulePage = Math.min(schedulePage, totalSchedulePages);

  const displayedPeriods = useMemo(() => {
    if (!isLongSchedule || showAllSchedulePeriods) {
      return yearFilteredPeriods;
    }
    const startIdx = (safeSchedulePage - 1) * SCHEDULE_PAGE_SIZE;
    return yearFilteredPeriods.slice(startIdx, startIdx + SCHEDULE_PAGE_SIZE);
  }, [isLongSchedule, showAllSchedulePeriods, yearFilteredPeriods, safeSchedulePage]);

  const showOpeningBalanceCol = Boolean(
    initialCutoffDate ||
      (initialOpeningPaidBalance !== undefined && initialOpeningPaidBalance > 0) ||
      data?.cutoffDate ||
      (data?.openingPaidBalance !== undefined && data.openingPaidBalance > 0)
  );

  const openingRemainingBalance = useMemo(() => {
    if (data?.openingRemainingBalance !== undefined && initialOpeningPaidBalance === undefined) {
      return data.openingRemainingBalance;
    }
    return Math.max(0, (data?.principalAmount || 0) - openingPaidBalance);
  }, [data, openingPaidBalance, initialOpeningPaidBalance]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
        {/* Header Modal */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-emerald-600 text-white rounded-xl shadow-sm">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 data-origin-static="true" className="text-lg font-bold text-slate-800">
                  Buku Bantu Angsuran Pinjaman (Interactive Grid)
                </h2>
                <span data-origin-static="true" className="text-xs bg-emerald-100 text-emerald-800 font-semibold px-2 py-0.5 rounded-full border border-emerald-300">
                  Real-time
                </span>
              </div>
              <p data-origin-static="true" className="text-xs text-slate-500 mt-0.5">
                Monitoring dan pencocokan pelunasan jadwal angsuran pinjaman per periode tenor secara interaktif.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 rounded-xl transition-colors"
            title="Tutup Modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Member Profile Bar */}
        <DataOriginScope
          source={data}
          fallback="INDEXEDDB_CACHE"
          className="px-6 py-3.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 text-xs"
        >
          <div className="flex flex-wrap items-center gap-6">
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-slate-400" />
              <div>
                <span data-origin-static="true" className="text-slate-500">Anggota: </span>
                <span className="font-bold text-slate-800">{memberName || data?.memberName || '-'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-slate-400" />
              <div>
                <span data-origin-static="true" className="text-slate-500">NRP: </span>
                <span className="font-mono font-semibold text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded">
                  {memberNrp || data?.memberNrp || '-'}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-slate-400" />
              <div>
                <span data-origin-static="true" className="text-slate-500">No. Pinjaman: </span>
                <span className="font-semibold text-slate-700">{data?.loanNumber || '-'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-slate-400" />
              <div>
                <span data-origin-static="true" className="text-slate-500">Tenor: </span>
                <span className="font-semibold text-slate-700">{data ? `${data.tenor} Bulan` : '-'}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-400" />
              <div>
                <span data-origin-static="true" className="text-slate-500">Tgl Pencairan: </span>
                <span className="font-semibold text-slate-700">{formatDateIndo(data?.disbursedAt)}</span>
              </div>
            </div>
          </div>

          {/* Saldo Comparison Header Bar */}
          <div className="flex items-center gap-3 bg-slate-50 px-3.5 py-1.5 rounded-xl border border-slate-200">
            <div>
              <span data-origin-static="true" className="text-[11px] text-slate-500">Total Terbayar: </span>
              <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-bold text-slate-800 font-mono text-xs">{formatCurrency(totalPaid)}</DataOriginValue>
            </div>
            <span data-origin-static="true" className="text-slate-300">vs</span>
            <div>
              <span data-origin-static="true" className="text-[11px] text-slate-500">Total Pinjaman: </span>
              <span className="font-bold text-slate-800 font-mono text-xs">{formatCurrency(principal)}</span>
            </div>
            <div className="ml-1">
              {isBalanced ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  Sesuai / Seimbang
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-800 border border-rose-300">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600" />
                  Sisa Pinjaman: <DataOriginValue origin="VIRTUAL_COMPUTED">{formatCurrency(sisa)}</DataOriginValue>
                </span>
              )}
            </div>
          </div>
        </DataOriginScope>

        {/* Keterangan Status */}
        <div className="px-6 py-2.5 bg-slate-100/60 border-b border-slate-200 flex flex-wrap items-center justify-end gap-3">
          {/* Status Legend */}
          <div className="flex items-center gap-2 text-[11px] text-slate-600">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-300 font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600"></span> Lunas
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-300 font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-600"></span> Parsial
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-300 font-semibold">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-600"></span> Menunggak
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-50 text-slate-500 border border-dashed border-slate-300">
              <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span> Proyeksi
            </span>
          </div>
        </div>

        {/* Modal Main Content: Horizontal Checkbox Grid */}
        <div className="flex-1 overflow-auto p-6 bg-slate-50/40">
          {gridErrorMessage && (
            <div
              data-testid="loan-schedule-modal-error"
              role="alert"
              className="mb-4 p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-800 flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                <span className="font-medium">{gridErrorMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setGridErrorMessage(null)}
                className="p-1 text-rose-500 hover:text-rose-700 rounded-lg hover:bg-rose-100"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {loading ? (
            <div className="flex flex-col items-center justify-center py-20 space-y-3">
              <Loader2 className="w-8 h-8 text-emerald-600 animate-spin" />
              <p className="text-sm text-slate-500 font-medium">Memuat data buku bantu angsuran pinjaman...</p>
            </div>
          ) : !data || (visiblePeriods.length === 0 && !effectiveCutoffDate && openingPaidBalance === 0) ? (
            <div className="text-center py-16 bg-white rounded-xl border border-slate-200 text-slate-500">
              <AlertCircle className="w-8 h-8 text-slate-400 mx-auto mb-2" />
              <p className="font-semibold text-slate-700">Tidak ada jadwal angsuran ditemukan</p>
              <p className="text-xs text-slate-400 mt-1">Jadwal angsuran untuk pinjaman ini belum digenerate.</p>
            </div>
          ) : (
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
              {/* Header Grid Summary */}
              <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-600 gap-2">
                <span className="font-medium">
                  {showOpeningBalanceCol
                    ? visiblePeriods.length > 0
                      ? `Grid Jadwal Angsuran (Saldo Awal + Periode ${visiblePeriods[0].periodNumber} s/d ${visiblePeriods[visiblePeriods.length - 1].periodNumber})`
                      : 'Grid Jadwal Angsuran (Saldo Awal Utuh)'
                    : `Grid Jadwal Angsuran (Periode 1 s/d ${data.tenor})`}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  {isLongSchedule && (
                    <div
                      data-testid="virtual-schedule-pagination"
                      className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1"
                    >
                      <select
                        data-testid="schedule-year-filter"
                        aria-label="Filter Tahun Jadwal"
                        value={selectedScheduleYear}
                        onChange={(e) => {
                          setSelectedScheduleYear(e.target.value);
                          setSchedulePage(1);
                        }}
                        className="text-[11px] font-semibold text-slate-700 bg-transparent outline-none cursor-pointer"
                      >
                        <option value="ALL">Semua Tahun ({visiblePeriods.length} Bln)</option>
                        {availableScheduleYears.map((yr) => (
                          <option key={yr} value={yr}>
                            Tahun {yr}
                          </option>
                        ))}
                      </select>
                      {!showAllSchedulePeriods && totalSchedulePages > 1 && (
                        <>
                          <span className="text-slate-300">|</span>
                          <button
                            type="button"
                            data-testid="schedule-prev-page-btn"
                            disabled={safeSchedulePage <= 1}
                            onClick={() => setSchedulePage((p) => Math.max(1, p - 1))}
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Prev
                          </button>
                          <span className="text-[11px] font-mono text-slate-600">
                            {safeSchedulePage}/{totalSchedulePages}
                          </span>
                          <button
                            type="button"
                            data-testid="schedule-next-page-btn"
                            disabled={safeSchedulePage >= totalSchedulePages}
                            onClick={() =>
                              setSchedulePage((p) => Math.min(totalSchedulePages, p + 1))
                            }
                            className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Next
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        data-testid="schedule-toggle-all-btn"
                        onClick={() => setShowAllSchedulePeriods((v) => !v)}
                        className="px-1.5 py-0.5 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[10px] font-semibold cursor-pointer"
                      >
                        {showAllSchedulePeriods ? '24/Hal' : `Semua (${yearFilteredPeriods.length})`}
                      </button>
                    </div>
                  )}
                  <div className="text-[11px] text-slate-500">
                    Target Angsuran per Bulan: <strong className="font-mono text-slate-800">{formatCurrency(data.monthlyTarget)}</strong>
                  </div>
                </div>
              </div>

              {/* Table Grid Horizontal */}
              <div ref={scrollContainerRef} className="overflow-x-auto">
                <table className="w-full text-xs text-center border-collapse">
                  <thead data-origin-static="true">
                    <tr className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                      <th data-origin-static="true" className="sticky left-0 bg-slate-100 z-10 py-2.5 px-3 text-left border-r border-slate-200 min-w-[140px]">
                        Periode &amp; Item
                      </th>
                      {showOpeningBalanceCol && (
                        <th
                          data-origin-static="true"
                          data-testid="opening-balance-col-header"
                          className="py-2.5 px-3 text-center border-r border-amber-200 bg-amber-50/70 min-w-[165px] whitespace-nowrap"
                        >
                          <div data-origin-static="true" className="text-slate-800 font-bold">Saldo Awal Terangsur</div>
                          <div data-origin-static="true" className="text-[10px] font-medium text-amber-700">
                            Sah per {formattedCutoffDate}
                          </div>
                        </th>
                      )}
                      {displayedPeriods.map(period => (
                        <th
                          key={period.id}
                          data-origin-static="true"
                          ref={period.isCurrentMonth ? currentMonthColRef : null}
                          data-testid={period.isCurrentMonth ? 'current-month-col' : undefined}
                          className={`py-2.5 px-2 border-r border-slate-200 min-w-[84px] whitespace-nowrap transition-colors ${
                            period.isCurrentMonth
                              ? 'bg-emerald-50/80 ring-2 ring-inset ring-emerald-500 font-extrabold text-emerald-950'
                              : ''
                          }`}
                        >
                          <div className="flex flex-col items-center justify-center gap-0.5">
                            <div>{period.label}</div>
                            {period.isCurrentMonth && (
                              <span className="inline-block px-1 py-0.2 text-[9px] font-bold rounded bg-emerald-600 text-white uppercase tracking-wider">
                                BULAN INI
                              </span>
                            )}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="hover:bg-slate-50/60 transition-colors">
                      <td className="sticky left-0 bg-white z-10 py-4 px-3 text-left font-semibold text-slate-800 border-r border-b border-slate-200 shadow-[2px_0_4px_-2px_rgba(0,0,0,0.05)]">
                        <div>
                          <span>Angsuran Pokok</span>
                          <div className="text-[10px] text-slate-400 font-normal">Klik centang untuk batal bayar</div>
                        </div>
                      </td>

                      {showOpeningBalanceCol && (
                        <td
                          data-testid="opening-balance-col-cell"
                          className="py-3 px-3 border-r border-b border-amber-200 bg-amber-50/40 align-middle"
                        >
                          <div className="flex flex-col items-center justify-center gap-1">
                            <span className="font-mono font-bold text-xs text-emerald-700 whitespace-nowrap">
                              {formatCurrency(openingPaidBalance)}
                            </span>
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-semibold whitespace-nowrap">
                              {openingPaidPeriodsCount > 0
                                ? `Akumulasi ${openingPaidPeriodsCount} Periode`
                                : 'Saldo Awal Sah'}
                            </span>
                            <span className="text-[10px] text-slate-500 font-mono whitespace-nowrap">
                              Sisa Awal: {formatCurrency(openingRemainingBalance)}
                            </span>
                          </div>
                        </td>
                      )}

                      {displayedPeriods.map(period => {
                        const isPaid = period.status === 'PAID';
                        const isPartial = period.status === 'PARTIAL';
                        const isUnpaid = period.status === 'UNPAID';
                        const isProjected = period.status === 'PROJECTED';

                        let cellBg = 'bg-white';
                        let badgeClass = 'bg-slate-100 text-slate-600 border-slate-300 font-semibold';
                        let badgeLabel = formatRateBadge(period.targetAmount);

                        if (isPaid) {
                          cellBg = 'bg-emerald-50/60 ring-1 ring-inset ring-emerald-500/40';
                          badgeClass = 'bg-emerald-100 text-emerald-800 border-emerald-300 font-bold';
                        } else if (isPartial) {
                          cellBg = 'bg-amber-50/60 ring-1 ring-inset ring-amber-500/40';
                          badgeClass = 'bg-amber-100 text-amber-900 border-amber-300 font-bold';
                          badgeLabel = `${formatRateBadge(period.paidAmount)} / ${formatRateBadge(period.targetAmount)}`;
                        } else if (isUnpaid) {
                          cellBg = 'bg-rose-50/40 ring-1 ring-inset ring-rose-400/40';
                          badgeClass = 'bg-rose-100 text-rose-800 border-rose-300 font-bold';
                        } else if (isProjected) {
                          cellBg = 'bg-slate-50/40 border-dashed';
                          badgeClass = 'bg-slate-100 text-slate-400 border-dashed border-slate-300 font-medium';
                        }

                        if (period.isCurrentMonth && !isPaid && !isPartial) {
                          cellBg = 'bg-emerald-50/20 ring-1 ring-inset ring-emerald-400/30';
                        }

                        return (
                          <td
                            key={period.id}
                            className={`py-3 px-1 border-r border-b border-slate-100 align-middle transition-colors ${cellBg}`}
                          >
                            <div className="flex flex-col items-center justify-center gap-1.5">
                              <div className="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={isPaid}
                                  disabled={!isPaid || unchecking}
                                  onChange={() => handleTogglePeriod(period)}
                                  className={`w-4 h-4 rounded ${
                                    isPaid && !unchecking
                                      ? 'cursor-pointer transition-transform hover:scale-110 text-emerald-600 accent-emerald-600 border-emerald-400 focus:ring-emerald-500'
                                      : `cursor-not-allowed opacity-50 ${
                                          isPartial
                                            ? 'text-amber-600 accent-amber-600 border-amber-400'
                                            : 'text-slate-400 accent-slate-400 border-slate-300'
                                        }`
                                  }`}
                                  aria-label={`Checkbox ${period.label}`}
                                  title={
                                    isPaid
                                      ? `Lunas (${period.label}). Klik untuk membatalkan pelunasan.`
                                      : "Penambahan pembayaran hanya dapat dilakukan melalui tombol 'Centang Semua s/d Bulan Tertentu' di halaman Matriks Pinjaman."
                                  }
                                  data-testid={`checkbox-period-${period.periodNumber}`}
                                />
                                <button
                                  type="button"
                                  onClick={() => handleOpenHistoryModal(period)}
                                  className="p-0.5 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded transition-colors"
                                  title={`Riwayat Pembayaran & Bukti (${period.label})`}
                                  data-testid={`history-btn-period-${period.periodNumber}`}
                                  aria-label={`Riwayat Pembayaran ${period.label}`}
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <DataOriginValue
                                origin="VIRTUAL_COMPUTED"
                                className={`text-[10px] px-1.5 py-0.5 rounded border leading-none font-mono ${badgeClass}`}
                                title={`Target Angsuran: ${formatCurrency(period.targetAmount)} (Terbayar: ${formatCurrency(period.paidAmount)})`}
                                data-testid={`badge-period-${period.periodNumber}`}
                              >
                                {badgeLabel}
                              </DataOriginValue>
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-4 text-xs">
          <div className="text-slate-500">
            Checkbox hanya digunakan untuk membatalkan status lunas yang sudah tercatat. Untuk menambah pelunasan angsuran baru, gunakan tombol &apos;Centang Semua s/d Bulan Tertentu&apos; di halaman utama Matriks Pinjaman.
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-medium rounded-xl transition-colors shadow-sm"
          >
            Tutup
          </button>
        </div>
      </div>

      {/* Sub-Modal 1: Form Bukti Pelunasan / Setoran Angsuran */}
      {evidenceModalOpen && selectedPeriodForEvidence && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div data-testid="loan-evidence-modal" className="bg-white rounded-2xl shadow-2xl w-full max-w-lg border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-600 text-white rounded-lg shadow-xs">
                  <Receipt className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-800">Dokumentasi Bukti Pelunasan Angsuran</h3>
                  <p className="text-xs text-slate-500">
                    {data?.loanNumber} • {selectedPeriodForEvidence.label}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEvidenceModalOpen(false);
                  setSelectedPeriodForEvidence(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitEvidence} className="p-6 space-y-4 text-xs">
              {evidenceErrorMessage && (
                <div
                  data-testid="evidence-error-banner"
                  role="alert"
                  className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-rose-800 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{evidenceErrorMessage}</span>
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nominal Pembayaran (Rp) <span className="text-rose-500">*</span>
                </label>
                <input
                  type="number"
                  step="any"
                  min={1}
                  value={evidenceAmount}
                  onChange={(e) => setEvidenceAmount(e.target.value ? Math.round(Number(e.target.value)) : '')}
                  required
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-semibold font-mono focus:ring-2 focus:ring-emerald-500 outline-none"
                  data-testid="evidence-amount-input"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Target angsuran periode ini: {formatCurrency(Math.round(selectedPeriodForEvidence.targetAmount))}
                </p>
                {selectedPeriodForEvidence.paidAmount > 0 && (
                  <p
                    data-testid="evidence-deficit-info"
                    className="text-[11px] font-medium text-amber-700 bg-amber-50 border border-amber-200/60 rounded px-2.5 py-1.5 mt-1.5 flex items-center justify-between"
                  >
                    <span>
                      Sudah terbayar: {formatCurrency(Math.round(selectedPeriodForEvidence.paidAmount))}
                    </span>
                    <span className="text-amber-400">|</span>
                    <span>
                      Sisa kekurangan: {formatCurrency(calculateRemainingInstallmentDeficit(selectedPeriodForEvidence.targetAmount, selectedPeriodForEvidence.paidAmount))}
                    </span>
                  </p>
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Nomor Kwitansi / Referensi
                </label>
                <input
                  type="text"
                  value={evidenceReceiptNo}
                  onChange={e => setEvidenceReceiptNo(e.target.value)}
                  placeholder="Contoh: KW2611-0001"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono focus:ring-2 focus:ring-emerald-500 outline-none"
                  data-testid="evidence-receipt-input"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Metode Pembayaran <span className="text-rose-500">*</span>
                </label>
                <select
                  value={evidencePaymentMethod}
                  onChange={e => setEvidencePaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white focus:ring-2 focus:ring-emerald-500 outline-none"
                  data-testid="evidence-method-select"
                >
                  <option value="potong_gaji">Potong Gaji</option>
                  <option value="tunai">Tunai Kasir</option>
                  <option value="transfer">Transfer Bank</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Catatan / Keterangan Tambahan
                </label>
                <textarea
                  value={evidenceNotes}
                  onChange={e => setEvidenceNotes(e.target.value)}
                  placeholder="Catatan kwitansi atau bukti transaksi..."
                  rows={2}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-emerald-500 outline-none resize-none"
                  data-testid="evidence-notes-input"
                />
              </div>

              <label className="flex items-start gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={evidenceAuditMode}
                  onChange={e => setEvidenceAuditMode(e.target.checked)}
                  data-testid="evidence-audit-mode-checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 accent-amber-600"
                />
                <span className="text-[11px] text-slate-700">
                  <strong>Mode Audit / Histori Saja</strong> (catat pelunasan jadwal tanpa menambah mutasi kas masuk ke brankas)
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setEvidenceModalOpen(false);
                    setSelectedPeriodForEvidence(null);
                  }}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-lg hover:bg-slate-50 font-medium"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingEvidence || !evidenceAmount || Number(evidenceAmount) <= 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 font-semibold shadow-xs disabled:opacity-50"
                  data-testid="submit-evidence-btn"
                >
                  {savingEvidence ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Menyimpan...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Simpan &amp; Lunas
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Sub-Modal 2: Konfirmasi Cancel Pembayaran (Uncheck) */}
      {uncheckModalOpen && selectedPeriodForUncheck && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div data-testid="loan-uncheck-modal" className="bg-white rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-rose-50/70">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-rose-600 text-white rounded-lg shadow-xs">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-800">Konfirmasi Cancel Pembayaran</h3>
                  <p className="text-xs text-slate-500">{selectedPeriodForUncheck.label}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setUncheckModalOpen(false);
                  setSelectedPeriodForUncheck(null);
                  setUncheckErrorMessage(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800">
                <p className="font-semibold">Perhatian (Cancel Pembayaran Mesin 1):</p>
                <p className="text-[11px] mt-0.5">
                  Tindakan ini akan memproses <strong>Cancel Pembayaran</strong> pada periode ini,
                  mengembalikan status termin ke belum lunas, dan menyesuaikan kas konsolidasi terkait.
                  Pembatalan pada akad lunas ditolak (409 Conflict) apabila masih ada pinjaman aktif jenis yang sama.
                </p>
              </div>

              {uncheckErrorMessage && (
                <div
                  data-testid="uncheck-error-banner"
                  role="alert"
                  className="p-3 bg-rose-50 border border-rose-300 rounded-xl text-rose-800 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{uncheckErrorMessage}</span>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Alasan Cancel Pembayaran <span className="text-rose-500">*</span>
                </label>
                <textarea
                  value={uncheckReason}
                  onChange={e => setUncheckReason(e.target.value)}
                  placeholder="Contoh: Koreksi kekeliruan centang angsuran / pembayaran batal..."
                  rows={3}
                  required
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs focus:ring-2 focus:ring-rose-500 outline-none resize-none"
                  data-testid="uncheck-reason-input"
                />
              </div>

              <label className="flex items-start gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={uncheckAuditMode}
                  onChange={e => setUncheckAuditMode(e.target.checked)}
                  data-testid="uncheck-audit-mode-checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-amber-600 accent-amber-600"
                />
                <span className="text-[11px] text-slate-700">
                  <strong>Mode Audit / Histori Saja</strong> (batalkan riwayat termin tanpa mengurangi mutasi kas brankas)
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setUncheckModalOpen(false);
                    setSelectedPeriodForUncheck(null);
                    setUncheckErrorMessage(null);
                  }}
                  className="px-4 py-2 border border-slate-200 text-slate-600 rounded-lg hover:bg-slate-50 font-medium"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleConfirmUncheck}
                  disabled={unchecking || !uncheckReason.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-rose-600 text-white rounded-lg hover:bg-rose-700 font-semibold shadow-xs disabled:opacity-50"
                  data-testid="confirm-uncheck-btn"
                >
                  {unchecking ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Memproses Cancel Pembayaran...
                    </>
                  ) : (
                    <>
                      <Square className="w-3.5 h-3.5" />
                      Proses Cancel Pembayaran
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sub-Modal 3: Riwayat Pembayaran & Kwitansi */}
      {historyModalOpen && selectedPeriodForHistory && (
        <div className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div data-testid="loan-history-modal" className="bg-white rounded-2xl shadow-2xl w-full max-w-lg border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-600 text-white rounded-lg shadow-xs">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-800">Riwayat Pembayaran Angsuran</h3>
                  <p className="text-xs text-slate-500">{selectedPeriodForHistory.label}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setHistoryModalOpen(false);
                  setSelectedPeriodForHistory(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-3 text-xs max-h-[60vh] overflow-y-auto">
              <div className="flex justify-between items-center pb-2 border-b border-slate-100 text-slate-500">
                <span>Target: <strong className="text-slate-800 font-mono">{formatCurrency(selectedPeriodForHistory.targetAmount)}</strong></span>
                <span>Terbayar: <strong className="text-emerald-700 font-mono">{formatCurrency(selectedPeriodForHistory.paidAmount)}</strong></span>
              </div>

              {selectedPeriodForHistory.repayments.length === 0 ? (
                <div className="py-8 text-center text-slate-400">
                  <Receipt className="w-6 h-6 mx-auto mb-1 text-slate-300" />
                  Belum ada catatan mutasi pembayaran untuk periode ini.
                </div>
              ) : (
                <div className="space-y-2">
                  {selectedPeriodForHistory.repayments.map((rep, idx) => (
                    <div
                      key={rep.id || idx}
                      className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1"
                    >
                      <div className="flex justify-between items-center">
                        <span className="font-bold text-emerald-700 font-mono text-sm">
                          {formatCurrency(rep.amountPaid)}
                        </span>
                        <span className="text-[11px] text-slate-400 font-medium">
                          {new Date(rep.paymentDate).toLocaleDateString('id-ID', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-slate-600 flex-wrap">
                        <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] uppercase font-semibold">
                          {rep.paymentMethod || 'transfer'}
                        </span>
                        {((rep as any).receiptNumber) && (
                          <span className="font-mono text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 rounded flex items-center gap-1">
                            <Receipt className="w-3 h-3 text-indigo-500 shrink-0" />
                            {(rep as any).receiptNumber}
                          </span>
                        )}
                        {rep.notes && <span className="text-slate-500 truncate">{rep.notes}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setHistoryModalOpen(false);
                  setSelectedPeriodForHistory(null);
                }}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-medium"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
