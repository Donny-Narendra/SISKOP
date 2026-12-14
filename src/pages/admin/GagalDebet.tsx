import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import AdminLayout from '../../components/layout/AdminLayout';
import {
  AlertTriangle,
  Plus,
  Search,
  RefreshCw,
  Users,
  Wallet,
  CheckCircle2,
  Clock,
  BookOpen,
  Banknote,
  PlusCircle,
  X,
  Loader2,
  Info,
  Receipt,
  FileSpreadsheet,
  RotateCcw,
  Calendar,
  ShieldCheck,
} from 'lucide-react';
import { ApiError } from '../../lib/apiClient';
import { getSyncedActiveMembers } from '../../services/koperasiService';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import MemberSearchAutocomplete, {
  type MemberAutocompleteItem,
} from '../../components/common/MemberSearchAutocomplete';
import FailedDebitDetailModal from '../../components/finance/FailedDebitDetailModal';
import FailedDebitExportImportModal from '../../components/finance/FailedDebitExportImportModal';
import {
  getAllFailedDebits,
  getRealtimeMemberFailedDebit,
  mapFlexibleCreditToFailedDebitRecord,
  computeFailedDebitSummary,
  recordOrTopupFailedDebit,
  recordFailedDebitPayment,
  resetAllFailedDebitsData,
  parseFlexibleCreditOverdueError,
  type FailedDebitRecord,
} from '../../services/failedDebitService';
import { getSyncedActiveFlexibleCredits } from '../../services/flexibleCreditService';
import { getEffectivePeriodDateIso } from '../../utils/depositCashFlowFormat';
import { MONTH_NAMES_ID } from '../../services/monthlyClosingService';

const QUICK_DESCRIPTION_TAGS = [
  'Talangan Angsuran Simpanan',
  'Talangan Angsuran Pinjaman',
  'Talangan Angsuran Pihak Luar',
] as const;

const formatRp = (amount: number = 0): string =>
  'Rp ' + Math.round(Number(amount) || 0).toLocaleString('id-ID');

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

function isStrictYmd(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function getDueDateStatus(
  dueDate: string | null | undefined,
  remainingBalance: number,
  status: 'active' | 'paid_off'
): { tone: 'paid' | 'overdue' | 'due_soon' | 'normal'; badgeText: string } {
  if (status === 'paid_off' || remainingBalance <= 0) {
    return { tone: 'paid', badgeText: 'Lunas' };
  }
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!isStrictYmd(cleanDue)) {
    return { tone: 'normal', badgeText: 'Berjalan' };
  }
  const today = getTodayJakartaYmd();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );
  if (diffDays < 0) {
    return { tone: 'overdue', badgeText: `Overdue ${Math.abs(diffDays)} hr` };
  }
  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      badgeText: diffDays === 0 ? 'Jatuh Tempo Hari Ini' : `Sisa ${diffDays} hr`,
    };
  }
  return { tone: 'normal', badgeText: `${diffDays} hr lagi` };
}

function formatDateId(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '-';
  const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) {
    return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  }
  const d = new Date(trimmed);
  if (isNaN(d.getTime())) return trimmed;
  return d.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function parseNumericInput(raw: string): number {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return 0;
  return Math.max(0, Number(digits) || 0);
}

type FailedDebitStatusTab = 'active' | 'paid_off' | 'all';

function parseStatusParam(raw: string | null): FailedDebitStatusTab | null {
  if (raw === 'active' || raw === 'paid_off' || raw === 'all') {
    return raw;
  }
  return null;
}

export default function GagalDebet() {
  const { showToast } = useFeedback();
  const [searchParams] = useSearchParams();
  const auth = useOptionalAuth();
  const currentUserId = auth?.user?.id;
  const isCallerAdmin = auth?.user?.role === 'admin';

  // Core data states
  const [allRecords, setAllRecords] = useState<FailedDebitRecord[]>([]);
  const [members, setMembers] = useState<MemberAutocompleteItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState<FailedDebitStatusTab>(
    () => parseStatusParam(searchParams.get('status')) ?? 'active'
  );
  const [searchQuery, setSearchQuery] = useState<string>(
    () => searchParams.get('search') || ''
  );

  useEffect(() => {
    if (searchParams.has('search')) {
      setSearchQuery(searchParams.get('search') || '');
    }
    const urlStatus = parseStatusParam(searchParams.get('status'));
    if (urlStatus) {
      setStatusFilter(urlStatus);
    }
  }, [searchParams]);

  // Modal 1: Catat / Tambah Gagal Debet (Dana Talangan)
  const [isFormModalOpen, setIsFormModalOpen] = useState<boolean>(false);
  const [isMemberLocked, setIsMemberLocked] = useState<boolean>(false);
  const [selectedMember, setSelectedMember] = useState<MemberAutocompleteItem | null>(null);
  const [memberSearchText, setMemberSearchText] = useState<string>('');
  const [realtimeActiveMemberCycle, setRealtimeActiveMemberCycle] =
    useState<FailedDebitRecord | null>(null);
  const [isLoadingMemberCycle, setIsLoadingMemberCycle] = useState<boolean>(false);
  const [periodMonth, setPeriodMonth] = useState<number>(() => new Date().getMonth() + 1);
  const [periodYear, setPeriodYear] = useState<number>(() => new Date().getFullYear());
  const [txDate, setTxDate] = useState<string>(() => getTodayJakartaYmd());
  const [dueDateInput, setDueDateInput] = useState<string>(''); // Manual wajib, TANPA silent default!
  const [amountInput, setAmountInput] = useState<string>('');
  const [descriptionInput, setDescriptionInput] = useState<string>('');
  const [overdueReason, setOverdueReason] = useState<string>('');
  const [adminOverrideEmail, setAdminOverrideEmail] = useState<string>('');
  const [adminOverridePassword, setAdminOverridePassword] = useState<string>('');
  const [overdueServerError, setOverdueServerError] = useState<string | null>(null);
  const [isSubmittingForm, setIsSubmittingForm] = useState<boolean>(false);

  // Modal 2: Terima Pembayaran
  const [paymentTarget, setPaymentTarget] = useState<FailedDebitRecord | null>(null);
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>('');
  const [paymentPeriodMonth, setPaymentPeriodMonth] = useState<number>(
    () => new Date().getMonth() + 1
  );
  const [paymentPeriodYear, setPaymentPeriodYear] = useState<number>(
    () => new Date().getFullYear()
  );
  const [paymentDate, setPaymentDate] = useState<string>(() => getTodayJakartaYmd());
  const [paymentMethod, setPaymentMethod] = useState<string>('tunai');
  const [paymentNotes, setPaymentNotes] = useState<string>('');
  const [isSubmittingPayment, setIsSubmittingPayment] = useState<boolean>(false);

  // Modal 3: Buku Bantu Riwayat Mutasi
  const [detailTarget, setDetailTarget] = useState<FailedDebitRecord | null>(null);

  // Modal 4: Export & Import Data Excel
  const [isExportImportModalOpen, setIsExportImportModalOpen] = useState<boolean>(false);

  // Modal 5: Konfirmasi Reset Data Gagal Debet
  const [isResetModalOpen, setIsResetModalOpen] = useState<boolean>(false);
  const [resetConfirmText, setResetConfirmText] = useState<string>('');
  const [isResettingData, setIsResettingData] = useState<boolean>(false);

  const loadData = useCallback(
    async (silent = false, forceRefresh = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const recordsPromise =
          statusFilter === 'active'
            ? getSyncedActiveFlexibleCredits({
                creditType: 'DANA_TALANGAN',
                forceRefresh,
              }).then((credits) => credits.map(mapFlexibleCreditToFailedDebitRecord))
            : getAllFailedDebits(statusFilter);

        const [recordsRes, membersList] = await Promise.all([
          recordsPromise,
          getSyncedActiveMembers({ forceRefresh }).catch((err) => {
            console.warn('Gagal memuat daftar anggota aktif:', err);
            return [];
          }),
        ]);

        setAllRecords(recordsRes);

        const mappedMembers: MemberAutocompleteItem[] = (membersList || []).map(
          (m: any) => ({
            id: String(m.id),
            nrp: String(m.nrp || ''),
            nama: String(m.nama || ''),
            tanggal_lahir: m.tanggal_lahir ?? null,
          })
        );
        setMembers(mappedMembers);
      } catch (err: any) {
        console.error('Error loading Gagal Debet (Dana Talangan) data:', err);
        showToast(
          err?.message || 'Gagal memuat data Gagal Debet (Dana Talangan).',
          'error'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [statusFilter, showToast]
  );

  useEffect(() => {
    loadData(false, false);
  }, [loadData]);

  // Derived KPI summary across loaded records
  const summary = useMemo(() => computeFailedDebitSummary(allRecords), [allRecords]);

  // Counts per filter tab
  const statusCounts = useMemo(() => {
    const active = allRecords.filter((r) => r.status === 'active').length;
    const paidOff = allRecords.filter((r) => r.status === 'paid_off').length;
    return {
      active,
      paid_off: paidOff,
      all: allRecords.length,
    };
  }, [allRecords]);

  // Map memberId -> active FailedDebitRecord for instant detection
  const activeRecordByMemberId = useMemo(() => {
    const map = new Map<string, FailedDebitRecord>();
    for (const rec of allRecords) {
      if (rec.status === 'active') {
        map.set(rec.member_id, rec);
      }
    }
    return map;
  }, [allRecords]);

  // Filtered table rows
  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRecords.filter((rec) => {
      if (statusFilter !== 'all' && rec.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const nrp = (rec.anggota?.nrp || '').toLowerCase();
      const nama = (rec.anggota?.nama || '').toLowerCase();
      const notes = (rec.notes || '').toLowerCase();
      const due = (rec.due_date || '').toLowerCase();
      const latestDesc = (rec.latest_transaction?.description || '').toLowerCase();
      return (
        nrp.includes(q) ||
        nama.includes(q) ||
        notes.includes(q) ||
        due.includes(q) ||
        latestDesc.includes(q)
      );
    });
  }, [allRecords, statusFilter, searchQuery]);

  // Currently selected member's active failed debit record (prefer realtime fetch)
  const existingActiveForSelectedMember = useMemo(() => {
    if (!selectedMember?.id) return null;
    if (
      realtimeActiveMemberCycle &&
      realtimeActiveMemberCycle.member_id === selectedMember.id
    ) {
      return realtimeActiveMemberCycle;
    }
    return activeRecordByMemberId.get(selectedMember.id) ?? null;
  }, [selectedMember, realtimeActiveMemberCycle, activeRecordByMemberId]);

  const numericFormAmount = useMemo(() => parseNumericInput(amountInput), [amountInput]);
  const numericPaymentAmount = useMemo(
    () => parseNumericInput(paymentAmountInput),
    [paymentAmountInput]
  );

  // Sync realtime member DANA_TALANGAN cycle when selecting member inside modal
  useEffect(() => {
    if (!isFormModalOpen || !selectedMember?.id) {
      setRealtimeActiveMemberCycle(null);
      return;
    }
    let cancelled = false;
    setIsLoadingMemberCycle(true);
    getRealtimeMemberFailedDebit(selectedMember.id)
      .then((rec) => {
        if (!cancelled) {
          setRealtimeActiveMemberCycle(rec);
        }
      })
      .catch(() => {
        // Fallback ke activeRecordByMemberId dari cache lokal
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingMemberCycle(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isFormModalOpen, selectedMember?.id]);

  const effectiveTxDate = useMemo(
    () => txDate || getEffectivePeriodDateIso(periodYear, periodMonth),
    [txDate, periodYear, periodMonth]
  );

  const isExistingCycleOverdue = useMemo(() => {
    if (!existingActiveForSelectedMember) return false;
    if (existingActiveForSelectedMember.remaining_balance <= 0) return false;
    const due = String(existingActiveForSelectedMember.due_date || '').trim().slice(0, 10);
    if (!isStrictYmd(due)) return false;
    return effectiveTxDate > due;
  }, [existingActiveForSelectedMember, effectiveTxDate]);

  const needsOverdueOverride = useMemo(() => {
    if (overdueServerError) return true;
    return isExistingCycleOverdue && numericFormAmount > 0;
  }, [overdueServerError, isExistingCycleOverdue, numericFormAmount]);

  // Handlers to open modals
  const openCreateModal = (preselectedRecord?: FailedDebitRecord) => {
    if (preselectedRecord) {
      const m: MemberAutocompleteItem = {
        id: preselectedRecord.member_id,
        nrp: preselectedRecord.anggota?.nrp || '',
        nama: preselectedRecord.anggota?.nama || '',
        tanggal_lahir: preselectedRecord.anggota?.tanggal_lahir ?? null,
      };
      setSelectedMember(m);
      setMemberSearchText(m.nama);
      setRealtimeActiveMemberCycle(preselectedRecord);
      setIsMemberLocked(true);
    } else {
      setSelectedMember(null);
      setMemberSearchText('');
      setRealtimeActiveMemberCycle(null);
      setIsMemberLocked(false);
    }
    const today = getTodayJakartaYmd();
    const [y, m] = today.split('-').map(Number);
    setPeriodYear(y);
    setPeriodMonth(m);
    setTxDate(today);
    setDueDateInput(''); // Wajib manual, tanpa silent default!
    setAmountInput('');
    setDescriptionInput('');
    setOverdueReason('');
    setAdminOverrideEmail('');
    setAdminOverridePassword('');
    setOverdueServerError(null);
    setIsFormModalOpen(true);
  };

  const closeFormModal = () => {
    if (isSubmittingForm) return;
    setIsFormModalOpen(false);
  };

  const handleAppendQuickTag = (tag: string) => {
    setDescriptionInput((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return tag;
      if (trimmed.toLowerCase().includes(tag.toLowerCase())) return prev;
      return `${trimmed}; ${tag}`;
    });
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember?.id) {
      showToast('Pilih anggota terlebih dahulu.', 'warning');
      return;
    }
    const cleanDesc = descriptionInput.trim();
    if (!cleanDesc) {
      showToast(
        'Keterangan / catatan Gagal Debet (Dana Talangan) wajib diisi.',
        'warning'
      );
      return;
    }
    if (!existingActiveForSelectedMember && numericFormAmount <= 0) {
      showToast('Nominal talangan baru harus lebih besar dari Rp 0.', 'warning');
      return;
    }

    const cleanDue = dueDateInput.trim().slice(0, 10);
    if ((numericFormAmount > 0 || !existingActiveForSelectedMember) && !isStrictYmd(cleanDue)) {
      showToast(
        'Batas waktu pelunasan (due_date) wajib diisi secara manual dengan format YYYY-MM-DD.',
        'warning'
      );
      return;
    }

    if (needsOverdueOverride) {
      if (!overdueReason.trim()) {
        showToast(
          'Alasan persetujuan overdue wajib diisi karena siklus aktif sudah melewati batas waktu.',
          'warning'
        );
        return;
      }
      if (!isCallerAdmin) {
        if (!adminOverrideEmail.trim() || !adminOverridePassword) {
          showToast(
            'Email Admin dan Password Admin wajib diisi untuk otorisasi overdue.',
            'warning'
          );
          return;
        }
      }
    }

    setOverdueServerError(null);
    setIsSubmittingForm(true);
    try {
      const res = await recordOrTopupFailedDebit({
        memberId: selectedMember.id,
        amount: numericFormAmount,
        dueDate: cleanDue || undefined,
        periodYear,
        periodMonth,
        txDate: effectiveTxDate,
        transactionDate: effectiveTxDate,
        description: cleanDesc,
        userId: currentUserId,
        ...(needsOverdueOverride
          ? isCallerAdmin
            ? { overdueOverride: { approved: true, reason: overdueReason.trim() } }
            : {
                adminOverrideAuth: {
                  email: adminOverrideEmail.trim(),
                  password: adminOverridePassword,
                  reason: overdueReason.trim(),
                },
              }
          : {}),
      });

      if (res.mode === 'created') {
        showToast(
          `Berhasil mencatat Gagal Debet (Dana Talangan) baru sebesar ${formatRp(
            numericFormAmount
          )} untuk ${selectedMember.nama}.`,
          'success'
        );
      } else if (res.mode === 'topup') {
        showToast(
          `Top-Up Dana Talangan ${formatRp(numericFormAmount)} ditambahkan ke siklus aktif ${
            selectedMember.nama
          }. Sisa utang kini ${formatRp(res.record.remaining_balance)}.`,
          'success'
        );
      } else {
        showToast(
          `Catatan tambahan berhasil disimpan ke siklus aktif ${selectedMember.nama}.`,
          'success'
        );
      }

      if (res.cashFlowWarning) {
        showToast(res.cashFlowWarning, 'warning', 6000);
      }

      setIsFormModalOpen(false);
      await loadData(true, true);
    } catch (err: any) {
      const overdueErr = parseFlexibleCreditOverdueError(err);
      if (overdueErr) {
        setOverdueServerError(overdueErr.message);
        showToast(overdueErr.message, 'warning', 6000);
        return;
      }
      if (err instanceof ApiError && err.status === 403) {
        setOverdueServerError(err.message);
        showToast(err.message, 'error', 6000);
        return;
      }
      showToast(
        err?.message || 'Gagal menyimpan pencatatan Gagal Debet (Dana Talangan).',
        'error'
      );
    } finally {
      setIsSubmittingForm(false);
    }
  };

  const openPaymentModal = (record: FailedDebitRecord) => {
    const today = getTodayJakartaYmd();
    const [y, m] = today.split('-').map(Number);
    setPaymentTarget(record);
    setPaymentAmountInput('');
    setPaymentPeriodYear(y);
    setPaymentPeriodMonth(m);
    setPaymentDate(today);
    setPaymentMethod('tunai');
    setPaymentNotes('');
  };

  const closePaymentModal = () => {
    if (isSubmittingPayment) return;
    setPaymentTarget(null);
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentTarget) return;

    if (numericPaymentAmount <= 0) {
      showToast('Nominal pembayaran harus lebih besar dari Rp 0.', 'warning');
      return;
    }
    if (numericPaymentAmount > paymentTarget.remaining_balance) {
      showToast(
        `Nominal pembayaran tidak boleh melebihi sisa utang (${formatRp(
          paymentTarget.remaining_balance
        )}).`,
        'warning'
      );
      return;
    }

    setIsSubmittingPayment(true);
    try {
      const res = await recordFailedDebitPayment({
        failedDebitId: paymentTarget.id,
        amount: numericPaymentAmount,
        settleFull: numericPaymentAmount === paymentTarget.remaining_balance,
        periodYear: paymentPeriodYear,
        periodMonth: paymentPeriodMonth,
        paymentDate,
        transactionDate: paymentDate,
        paymentMethod,
        notes: paymentNotes.trim() || undefined,
        userId: currentUserId,
      });

      const angsuranNo =
        res.installmentNumber ?? (paymentTarget.installment_count ?? 0) + 1;

      if (res.isPaidOff) {
        showToast(
          `Angsuran ke-${angsuranNo} Gagal Debet (Dana Talangan) ${
            paymentTarget.anggota?.nama || ''
          } (${res.receiptNumber}) berhasil. Status siklus kini LUNAS!`,
          'success'
        );
      } else {
        showToast(
          `Angsuran ke-${angsuranNo} sebesar ${formatRp(numericPaymentAmount)} (${
            res.receiptNumber
          }) tercatat. Sisa utang: ${formatRp(res.record.remaining_balance)}.`,
          'success'
        );
      }

      if (res.cashFlowWarning) {
        showToast(res.cashFlowWarning, 'warning', 6000);
      }

      setPaymentTarget(null);
      await loadData(true, true);
    } catch (err: any) {
      showToast(
        err?.message || 'Gagal memproses pembayaran Gagal Debet (Dana Talangan).',
        'error'
      );
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const remainingAfterPaymentPreview = paymentTarget
    ? Math.max(0, paymentTarget.remaining_balance - numericPaymentAmount)
    : 0;

  const openResetModal = () => {
    setResetConfirmText('');
    setIsResetModalOpen(true);
  };

  const closeResetModal = () => {
    if (isResettingData) return;
    setIsResetModalOpen(false);
    setResetConfirmText('');
  };

  const handleConfirmResetData = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetConfirmText.trim() !== 'RESET GAGAL DEBET') {
      showToast('Ketik RESET GAGAL DEBET persis untuk melanjutkan.', 'warning');
      return;
    }

    setIsResettingData(true);
    try {
      await resetAllFailedDebitsData();
      showToast(
        'Seluruh data Gagal Debet (Dana Talangan) dan jurnal kas terkait berhasil dikosongkan.',
        'success'
      );
      setIsResetModalOpen(false);
      setResetConfirmText('');
      await loadData(true, true);
    } catch (err: any) {
      showToast(
        err?.message || 'Gagal mereset data Gagal Debet (Dana Talangan).',
        'error'
      );
    } finally {
      setIsResettingData(false);
    }
  };

  return (
    <AdminLayout>
      <div className="space-y-6">
        {/* Page Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                  Gagal Debet (Dana Talangan)
                </h1>
                <p className="text-xs sm:text-sm text-slate-500">
                  Pencatatan Gagal Debet (Dana Talangan) tanpa tenor dengan batas waktu pelunasan manual (<code>due_date</code>), akumulasi siklus aktif, persetujuan overdue Admin, dan Angsuran ke-n nominal bebas hingga lunas.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => loadData(true, true)}
              disabled={refreshing || loading}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50 transition-colors cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              Muat Ulang
            </button>
            <button
              type="button"
              onClick={() => setIsExportImportModalOpen(true)}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs sm:text-sm font-semibold hover:bg-slate-50 shadow-2xs transition-colors cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              Export &amp; Import Data
            </button>
            <button
              type="button"
              onClick={openResetModal}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs sm:text-sm font-semibold shadow-2xs transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reset Data
            </button>
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs sm:text-sm font-semibold hover:bg-emerald-700 shadow-sm transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Catat / Tambah Gagal Debet (Dana Talangan)
            </button>
          </div>
        </div>

        {/* 3 KPI Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Total Dana Talangan Aktif Beredar
              </p>
              <p className="text-2xl font-extrabold text-rose-700 mt-1.5">
                {formatRp(summary.totalActiveBalance)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Akumulasi sisa utang Gagal Debet (Dana Talangan) yang belum lunas
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
              <Wallet className="w-5 h-5" />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Jumlah Anggota Gagal Debet (Dana Talangan) Aktif
              </p>
              <p className="text-2xl font-extrabold text-amber-700 mt-1.5">
                {summary.activeMemberCount}{' '}
                <span className="text-sm font-semibold text-slate-500">Anggota</span>
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Siklus aktif dengan tanggungan talangan berjalan
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
              <Users className="w-5 h-5" />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Total Angsuran Masuk ({statusFilter === 'active' ? 'Siklus Aktif' : 'Tampil'})
              </p>
              <p className="text-2xl font-extrabold text-emerald-700 mt-1.5">
                {formatRp(summary.totalPaidAmount)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Akumulasi pembayaran masuk ({summary.paidOffCount} siklus lunas pada tampilan)
              </p>
            </div>
            <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* Toolbar & Filter */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            {/* Status Filter Pills */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: 'active', label: 'Belum Lunas (Aktif)' },
                  { id: 'paid_off', label: 'Sudah Lunas' },
                  { id: 'all', label: 'Semua Siklus' },
                ] as const
              ).map((tab) => {
                const isActiveTab = statusFilter === tab.id;
                const count =
                  statusFilter === tab.id ? statusCounts[tab.id] : null;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                      isActiveTab
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {count !== null && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                          isActiveTab
                            ? 'bg-white/20 text-white'
                            : 'bg-white text-slate-700 border border-slate-200'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Search Input */}
            <div className="relative w-full lg:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari NRP, nama anggota, batas waktu, catatan..."
                className="w-full pl-9 pr-8 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Bersihkan pencarian"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Table */}
          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center text-slate-500 gap-2">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-600" />
              <span className="text-sm">Memuat daftar Gagal Debet (Dana Talangan)...</span>
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="py-16 px-4 text-center">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="w-6 h-6" />
              </div>
              <p className="text-sm font-semibold text-slate-800">
                {searchQuery.trim()
                  ? 'Tidak ada data Gagal Debet (Dana Talangan) yang cocok dengan pencarian.'
                  : statusFilter === 'active'
                    ? 'Belum ada siklus Gagal Debet (Dana Talangan) aktif saat ini.'
                    : statusFilter === 'paid_off'
                      ? 'Belum ada siklus Gagal Debet (Dana Talangan) yang sudah lunas.'
                      : 'Belum ada data pencatatan Gagal Debet (Dana Talangan).'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Klik tombol &ldquo;+ Catat / Tambah Gagal Debet (Dana Talangan)&rdquo; untuk mencatat dana talangan anggota.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600 uppercase tracking-wider">
                    <th className="px-4 py-3.5">NRP &amp; Nama Anggota</th>
                    <th className="px-4 py-3.5 text-right whitespace-nowrap">
                      Akumulasi Utang
                    </th>
                    <th className="px-4 py-3.5 text-right whitespace-nowrap">
                      Total Terbayar
                    </th>
                    <th className="px-4 py-3.5 text-right whitespace-nowrap">
                      Sisa Utang
                    </th>
                    <th className="px-4 py-3.5 text-center whitespace-nowrap">
                      Progres Angsuran
                    </th>
                    <th className="px-4 py-3.5 text-center whitespace-nowrap">
                      Batas Waktu
                    </th>
                    <th className="px-4 py-3.5">Catatan Terakhir</th>
                    <th className="px-4 py-3.5 text-center whitespace-nowrap">Status</th>
                    <th className="px-4 py-3.5 text-right whitespace-nowrap">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredRecords.map((rec) => {
                    const isActive = rec.status === 'active';
                    const lastTx = rec.latest_transaction;
                    const displayNote = lastTx?.description || rec.notes || '-';
                    const lastDate =
                      lastTx?.transaction_date ||
                      lastTx?.tx_date ||
                      rec.last_addition_date ||
                      rec.transaction_date ||
                      rec.updated_at ||
                      rec.created_at;
                    const installmentCount =
                      rec.installment_count ?? rec.installments?.length ?? 0;
                    const additionCount =
                      rec.addition_count ?? rec.additions?.length ?? 1;
                    const dueStatus = getDueDateStatus(
                      rec.due_date,
                      rec.remaining_balance,
                      rec.status
                    );

                    return (
                      <tr key={rec.id} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3.5 align-top">
                          <div className="font-semibold text-slate-900">
                            {rec.anggota?.nama || 'Anggota'}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="font-mono text-[11px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded border border-slate-200">
                              {rec.anggota?.nrp || '-'}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {additionCount}x Talangan
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5 text-right font-mono text-xs font-semibold text-slate-800 whitespace-nowrap align-top">
                          {formatRp(rec.total_principal_accumulated ?? rec.total_principal)}
                        </td>

                        <td className="px-4 py-3.5 text-right font-mono text-xs font-semibold text-emerald-700 whitespace-nowrap align-top">
                          {formatRp(rec.total_paid)}
                        </td>

                        <td className="px-4 py-3.5 text-right font-mono text-xs font-extrabold whitespace-nowrap align-top">
                          <span className={isActive ? 'text-rose-700' : 'text-slate-500'}>
                            {formatRp(rec.remaining_balance)}
                          </span>
                        </td>

                        <td className="px-4 py-3.5 text-center whitespace-nowrap align-top">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-800 border border-slate-200">
                            Angsuran ke-{installmentCount}
                          </span>
                        </td>

                        <td className="px-4 py-3.5 text-center whitespace-nowrap align-top">
                          <div
                            className={`inline-flex flex-col items-center px-2.5 py-1 rounded-lg border text-xs ${
                              dueStatus.tone === 'overdue'
                                ? 'bg-rose-50 border-rose-300 text-rose-800'
                                : dueStatus.tone === 'due_soon'
                                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                                  : dueStatus.tone === 'paid'
                                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    : 'bg-slate-50 border-slate-200 text-slate-700'
                            }`}
                          >
                            <span className="font-mono font-bold">
                              {rec.due_date || '-'}
                            </span>
                            <span className="text-[10px] font-semibold">
                              {dueStatus.badgeText}
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5 max-w-xs align-top">
                          <div className="text-xs text-slate-700 line-clamp-2">
                            {displayNote}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            Update: {formatDateId(lastDate)}
                          </div>
                        </td>

                        <td className="px-4 py-3.5 text-center whitespace-nowrap align-top">
                          {!isActive ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" />
                              Lunas
                            </span>
                          ) : dueStatus.tone === 'overdue' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-800 border border-rose-300">
                              <AlertTriangle className="w-3 h-3" />
                              Overdue
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                              <Clock className="w-3 h-3" />
                              Aktif / Belum Lunas
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-3.5 text-right whitespace-nowrap align-top">
                          <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                            {isActive && (
                              <button
                                type="button"
                                onClick={() => openCreateModal(rec)}
                                title="Tambah nominal talangan atau catatan ke siklus aktif ini"
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors cursor-pointer"
                              >
                                <PlusCircle className="w-3.5 h-3.5" />
                                + Tambah Talangan
                              </button>
                            )}
                            {isActive && rec.remaining_balance > 0 && (
                              <button
                                type="button"
                                onClick={() => openPaymentModal(rec)}
                                title="Terima pembayaran angsuran / pelunasan"
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
                              >
                                <Banknote className="w-3.5 h-3.5" />
                                Terima Bayar
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setDetailTarget(rec)}
                              title="Lihat detail siklus, riwayat penambahan, & Angsuran ke-n"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                            >
                              <BookOpen className="w-3.5 h-3.5" />
                              Detail &amp; Mutasi
                            </button>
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
      </div>

      {/* Modal 1: Catat / Tambah Gagal Debet (Dana Talangan) */}
      {isFormModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-create-gagal-debet-title"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-400" />
                <h2 id="modal-create-gagal-debet-title" className="text-base font-bold">
                  {existingActiveForSelectedMember
                    ? 'Tambah Gagal Debet (Dana Talangan)'
                    : 'Catat Gagal Debet (Dana Talangan) Baru'}
                </h2>
              </div>
              <button
                type="button"
                onClick={closeFormModal}
                disabled={isSubmittingForm}
                aria-label="Tutup modal"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="flex-1 overflow-y-auto p-6 space-y-4">
              {/* Member Search */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Pilih Anggota <span className="text-rose-500">*</span>
                  </label>
                  {isMemberLocked && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMemberLocked(false);
                        setSelectedMember(null);
                        setRealtimeActiveMemberCycle(null);
                        setMemberSearchText('');
                      }}
                      className="text-[11px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                    >
                      Ganti Anggota
                    </button>
                  )}
                </div>
                <MemberSearchAutocomplete
                  members={members}
                  value={memberSearchText}
                  onChange={(val) => {
                    setMemberSearchText(val);
                    if (!val.trim()) {
                      setSelectedMember(null);
                      setRealtimeActiveMemberCycle(null);
                    }
                  }}
                  onSelectMember={(m) => {
                    setSelectedMember(m);
                    setOverdueServerError(null);
                  }}
                  disabled={isMemberLocked}
                  placeholder="Ketik NRP atau Nama Anggota..."
                />
                {selectedMember && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Terpilih:{' '}
                    <span className="font-semibold text-slate-700">
                      {selectedMember.nama}
                    </span>{' '}
                    (NRP: <span className="font-mono">{selectedMember.nrp}</span>)
                    {isLoadingMemberCycle && ' — memeriksa siklus aktif...'}
                  </p>
                )}
              </div>

              {/* Preview Akumulasi (Sisa Lama + Tambahan Baru = Total Baru) */}
              {existingActiveForSelectedMember && (
                <div
                  className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                    isExistingCycleOverdue
                      ? 'bg-rose-50 border-rose-300 text-rose-950'
                      : 'bg-amber-50 border-amber-200 text-amber-950'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <Info className="w-4 h-4 shrink-0" />
                      Preview Akumulasi Siklus Gagal Debet (Dana Talangan) Aktif
                    </span>
                    {isExistingCycleOverdue && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white uppercase">
                        OVERDUE
                      </span>
                    )}
                  </div>
                  <div className="space-y-1 bg-white/70 rounded-lg p-2.5 border border-black/5">
                    <div className="flex justify-between">
                      <span>Batas Waktu Lama:</span>
                      <span className="font-mono font-bold">
                        {existingActiveForSelectedMember.due_date || '-'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>Sisa Lama:</span>
                      <span className="font-mono font-bold">
                        {formatRp(existingActiveForSelectedMember.remaining_balance)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>Tambahan Baru:</span>
                      <span className="font-mono font-bold text-rose-700">
                        + {formatRp(numericFormAmount)}
                      </span>
                    </div>
                    <div className="pt-1 border-t border-black/10 flex justify-between font-extrabold text-sm">
                      <span>Total Baru:</span>
                      <span className="font-mono">
                        {formatRp(
                          existingActiveForSelectedMember.remaining_balance +
                            numericFormAmount
                        )}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] opacity-90">
                    Nominal baru akan diakumulasikan ke siklus aktif anggota ini. Isi nominal Rp 0 bila hanya ingin memperbarui catatan.
                  </p>
                </div>
              )}

              {/* Periode Pembukuan */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-semibold text-slate-700">
                    Periode Pembukuan Gagal Debet (Dana Talangan){' '}
                    <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Tanggal Efektif:{' '}
                    <span className="font-mono font-semibold text-slate-800">
                      {formatDateId(effectiveTxDate)}
                    </span>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={periodMonth}
                    onChange={(e) => {
                      const nextMonth = Number(e.target.value);
                      setPeriodMonth(nextMonth);
                      setTxDate(getEffectivePeriodDateIso(periodYear, nextMonth));
                      setOverdueServerError(null);
                    }}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    {MONTH_NAMES_ID.map((mName, idx) => (
                      <option key={mName} value={idx + 1}>
                        {mName}
                      </option>
                    ))}
                  </select>
                  <select
                    value={periodYear}
                    onChange={(e) => {
                      const nextYear = Number(e.target.value);
                      setPeriodYear(nextYear);
                      setTxDate(getEffectivePeriodDateIso(nextYear, periodMonth));
                      setOverdueServerError(null);
                    }}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    {Array.from(
                      { length: 7 },
                      (_, idx) => new Date().getFullYear() - 3 + idx
                    ).map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Tanggal Efektif Transaksi <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={txDate}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setTxDate(nextDate);
                      setOverdueServerError(null);
                      const m = nextDate.match(/^(\d{4})-(\d{2})-\d{2}$/);
                      if (m) {
                        setPeriodYear(Number(m[1]));
                        setPeriodMonth(Number(m[2]));
                      }
                    }}
                    required
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label
                    htmlFor="gagal-debet-due-date"
                    className="block text-xs font-semibold text-slate-700 mb-1.5"
                  >
                    Batas Waktu Pelunasan (due_date){' '}
                    {(numericFormAmount > 0 || !existingActiveForSelectedMember) && (
                      <span className="text-rose-500">*</span>
                    )}
                  </label>
                  <input
                    id="gagal-debet-due-date"
                    type="date"
                    value={dueDateInput}
                    onChange={(e) => {
                      setDueDateInput(e.target.value);
                      setOverdueServerError(null);
                    }}
                    required={numericFormAmount > 0 || !existingActiveForSelectedMember}
                    className={`w-full px-3 py-2 bg-white border rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 ${
                      dueDateInput && !isStrictYmd(dueDateInput)
                        ? 'border-rose-400 focus:ring-rose-500/20'
                        : 'border-slate-300 focus:ring-emerald-500/20 focus:border-emerald-500'
                    }`}
                  />
                  {!dueDateInput && (
                    <p className="text-[10px] text-amber-700 mt-1">
                      Wajib dipilih manual (tanpa tanggal bawaan).
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Nominal Talangan (Rp){' '}
                    {existingActiveForSelectedMember ? (
                      <span className="text-[10px] font-normal text-slate-500">
                        (0 = catatan)
                      </span>
                    ) : (
                      <span className="text-rose-500">*</span>
                    )}
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={amountInput}
                    onChange={(e) => {
                      const num = parseNumericInput(e.target.value);
                      setAmountInput(
                        e.target.value === '' ? '' : num.toLocaleString('id-ID')
                      );
                    }}
                    placeholder={existingActiveForSelectedMember ? '0' : 'Contoh: 500.000'}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-mono font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                </div>
              </div>

              {/* Panel React Persetujuan Overdue Admin (tanpa native prompt) */}
              {needsOverdueOverride && (
                <div className="p-4 rounded-xl bg-rose-50 border-2 border-rose-400 space-y-3 text-rose-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="text-xs font-extrabold uppercase tracking-wide text-rose-800">
                        Persetujuan Overdue Admin Diperlukan
                      </p>
                      <p className="text-xs text-rose-900 leading-relaxed">
                        Siklus Gagal Debet (Dana Talangan) aktif anggota telah melewati batas waktu{' '}
                        <strong className="font-mono">
                          {existingActiveForSelectedMember?.due_date || '-'}
                        </strong>
                        . Penambahan talangan baru wajib disertai alasan dan otorisasi Admin.
                      </p>
                    </div>
                  </div>

                  {overdueServerError && (
                    <div className="p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-xs font-semibold text-rose-900">
                      {overdueServerError}
                    </div>
                  )}

                  {isCallerAdmin ? (
                    <div className="space-y-2 pt-2 border-t border-rose-200">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                        <ShieldCheck className="w-4 h-4 text-rose-600" />
                        <span>Persetujuan Admin Aktif (tanpa ganti sesi)</span>
                      </div>
                      <div>
                        <label
                          htmlFor="gd-overdue-reason"
                          className="block text-xs font-semibold text-rose-950 mb-1"
                        >
                          Alasan Persetujuan Overdue <span className="text-rose-600">*</span>
                        </label>
                        <input
                          id="gd-overdue-reason"
                          type="text"
                          required
                          value={overdueReason}
                          onChange={(e) => {
                            setOverdueReason(e.target.value);
                            setOverdueServerError(null);
                          }}
                          placeholder="Contoh: Disetujui Admin karena gagal debet gaji bulan berjalan"
                          className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5 pt-2 border-t border-rose-200">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                        <ShieldCheck className="w-4 h-4 text-rose-600" />
                        <span>Otorisasi Admin di Tempat (sesi operator tetap aktif)</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor="gd-admin-override-email"
                            className="block text-xs font-semibold text-rose-950 mb-1"
                          >
                            Email Admin <span className="text-rose-600">*</span>
                          </label>
                          <input
                            id="gd-admin-override-email"
                            type="email"
                            required
                            autoComplete="off"
                            value={adminOverrideEmail}
                            onChange={(e) => {
                              setAdminOverrideEmail(e.target.value);
                              setOverdueServerError(null);
                            }}
                            placeholder="admin@koperasi.id"
                            className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="gd-admin-override-password"
                            className="block text-xs font-semibold text-rose-950 mb-1"
                          >
                            Password Admin <span className="text-rose-600">*</span>
                          </label>
                          <input
                            id="gd-admin-override-password"
                            type="password"
                            required
                            autoComplete="new-password"
                            value={adminOverridePassword}
                            onChange={(e) => {
                              setAdminOverridePassword(e.target.value);
                              setOverdueServerError(null);
                            }}
                            placeholder="Password Admin"
                            className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor="gd-overdue-reason"
                          className="block text-xs font-semibold text-rose-950 mb-1"
                        >
                          Alasan Persetujuan Overdue <span className="text-rose-600">*</span>
                        </label>
                        <input
                          id="gd-overdue-reason"
                          type="text"
                          required
                          value={overdueReason}
                          onChange={(e) => {
                            setOverdueReason(e.target.value);
                            setOverdueServerError(null);
                          }}
                          placeholder="Contoh: Disetujui Admin untuk penambahan talangan baru"
                          className="w-full px-3 py-2 bg-white border border-rose-300 rounded-lg text-xs text-slate-900 focus:ring-2 focus:ring-rose-500"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Quick Tags */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Pilihan Cepat Keterangan Peruntukan
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_DESCRIPTION_TAGS.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleAppendQuickTag(tag)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 hover:bg-emerald-50 hover:text-emerald-800 hover:border-emerald-200 transition-colors cursor-pointer"
                    >
                      + {tag}
                    </button>
                  ))}
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Catatan / Keterangan Rinci <span className="text-rose-500">*</span>
                </label>
                <textarea
                  rows={3}
                  value={descriptionInput}
                  onChange={(e) => setDescriptionInput(e.target.value)}
                  required
                  placeholder="Contoh: Talangan Angsuran Simpanan & Pihak Luar bulan ini karena potongan gaji tidak mencukupi..."
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
              </div>

              {/* Mandatory Cash Flow Notice */}
              <div className="p-3.5 rounded-xl bg-blue-50/80 border border-blue-200 flex items-start gap-3">
                <Info className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-blue-950">
                    Otomatis Tercatat di Laporan Keuangan (/admin/laporan-keuangan)
                  </p>
                  <p className="text-xs text-blue-800 mt-0.5 leading-relaxed">
                    Setiap pengeluaran Gagal Debet (Dana Talangan) otomatis dicatat sebagai{' '}
                    <strong>Kas Keluar</strong> (hanya sebesar tambahan baru), dan setiap pembayaran Angsuran ke-n dicatat sebagai{' '}
                    <strong>Kas Masuk</strong>.
                  </p>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={closeFormModal}
                  disabled={isSubmittingForm}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingForm}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                >
                  {isSubmittingForm && <Loader2 className="w-4 h-4 animate-spin" />}
                  {existingActiveForSelectedMember
                    ? 'Simpan Tambahan'
                    : 'Simpan Gagal Debet (Dana Talangan)'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Terima Pembayaran Angsuran ke-n */}
      {paymentTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-payment-gagal-debet-title"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Banknote className="w-5 h-5 text-emerald-400" />
                <div>
                  <h2 id="modal-payment-gagal-debet-title" className="text-base font-bold">
                    Terima Pembayaran Gagal Debet (Dana Talangan)
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    Angsuran ke-{(paymentTarget.installment_count ?? 0) + 1} (Nominal Bebas)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePaymentModal}
                disabled={isSubmittingPayment}
                aria-label="Tutup modal pembayaran"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitPayment} className="p-6 space-y-4">
              {/* Target Info */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 truncate">
                    {paymentTarget.anggota?.nama || 'Anggota'}
                  </div>
                  <div className="text-xs font-mono text-slate-500">
                    NRP: {paymentTarget.anggota?.nrp || '-'}
                  </div>
                  {paymentTarget.due_date && (
                    <div className="inline-flex items-center gap-1 text-[11px] text-slate-600 mt-1">
                      <Calendar className="w-3 h-3" />
                      Batas Waktu: <span className="font-mono font-semibold">{paymentTarget.due_date}</span>
                    </div>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <div className="text-[11px] text-slate-500">Sisa Utang</div>
                  <div className="text-base font-extrabold font-mono text-rose-700">
                    {formatRp(paymentTarget.remaining_balance)}
                  </div>
                </div>
              </div>

              {/* Payment Amount */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="text-xs font-semibold text-slate-700">
                    Nominal Pembayaran Bebas (Rp) <span className="text-rose-500">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setPaymentAmountInput(
                        paymentTarget.remaining_balance.toLocaleString('id-ID')
                      )
                    }
                    className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer"
                  >
                    Lunasi Penuh ({formatRp(paymentTarget.remaining_balance)})
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  value={paymentAmountInput}
                  onChange={(e) => {
                    const num = parseNumericInput(e.target.value);
                    setPaymentAmountInput(
                      e.target.value === '' ? '' : num.toLocaleString('id-ID')
                    );
                  }}
                  required
                  placeholder="Masukkan nominal pembayaran..."
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
                {numericPaymentAmount > 0 && (
                  <div className="mt-1.5 flex items-center justify-between text-xs">
                    <span className="text-slate-500">
                      Sisa setelah bayar:{' '}
                      <span className="font-mono font-bold text-slate-800">
                        {formatRp(remainingAfterPaymentPreview)}
                      </span>
                    </span>
                    {numericPaymentAmount <= paymentTarget.remaining_balance &&
                      remainingAfterPaymentPreview === 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="w-3 h-3" />
                          Status akan menjadi LUNAS
                        </span>
                      )}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="text-xs font-semibold text-slate-700">
                    Periode Terbayar Pembukuan <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Tanggal Efektif:{' '}
                    <span className="font-mono font-semibold text-slate-800">
                      {formatDateId(
                        getEffectivePeriodDateIso(paymentPeriodYear, paymentPeriodMonth)
                      )}
                    </span>
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <select
                    value={paymentPeriodMonth}
                    onChange={(e) => {
                      const nextMonth = Number(e.target.value);
                      setPaymentPeriodMonth(nextMonth);
                      setPaymentDate(getEffectivePeriodDateIso(paymentPeriodYear, nextMonth));
                    }}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    {MONTH_NAMES_ID.map((mName, idx) => (
                      <option key={mName} value={idx + 1}>
                        {mName}
                      </option>
                    ))}
                  </select>
                  <select
                    value={paymentPeriodYear}
                    onChange={(e) => {
                      const nextYear = Number(e.target.value);
                      setPaymentPeriodYear(nextYear);
                      setPaymentDate(getEffectivePeriodDateIso(nextYear, paymentPeriodMonth));
                    }}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    {Array.from(
                      { length: 7 },
                      (_, idx) => new Date().getFullYear() - 3 + idx
                    ).map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Tanggal Efektif Bayar <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="date"
                    value={paymentDate}
                    onChange={(e) => {
                      const nextDate = e.target.value;
                      setPaymentDate(nextDate);
                      const m = nextDate.match(/^(\d{4})-(\d{2})-\d{2}$/);
                      if (m) {
                        setPaymentPeriodYear(Number(m[1]));
                        setPaymentPeriodMonth(Number(m[2]));
                      }
                    }}
                    required
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Metode Pembayaran <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  >
                    <option value="tunai">Tunai</option>
                    <option value="transfer_bank">Transfer Bank</option>
                    <option value="potong_gaji">Potong Gaji</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Catatan Pembayaran (Opsional)
                </label>
                <input
                  type="text"
                  value={paymentNotes}
                  onChange={(e) => setPaymentNotes(e.target.value)}
                  placeholder="Contoh: Angsuran tahap 1 / Pelunasan tunai"
                  className="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                />
              </div>

              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-[11px] text-emerald-800 flex items-center gap-2">
                <Receipt className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>
                  Pembayaran otomatis mencatat Kas Masuk (<code>PELUNASAN_GAGAL_DEBET</code>) di Laporan Keuangan dengan nomor kwitansi otomatis.
                </span>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={closePaymentModal}
                  disabled={isSubmittingPayment}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPayment}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                >
                  {isSubmittingPayment && <Loader2 className="w-4 h-4 animate-spin" />}
                  Simpan Pembayaran
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3: Detail Siklus & Mutasi Gagal Debet (Dana Talangan) */}
      <FailedDebitDetailModal
        isOpen={Boolean(detailTarget)}
        failedDebit={detailTarget}
        onClose={() => setDetailTarget(null)}
        onSuccess={() => loadData(true, true)}
        onOpenTopUp={(rec) => openCreateModal(rec)}
        onOpenPayment={(rec) => openPaymentModal(rec)}
      />

      {/* Modal 4: Export & Import Data Excel (.xlsx) */}
      <FailedDebitExportImportModal
        isOpen={isExportImportModalOpen}
        onClose={() => setIsExportImportModalOpen(false)}
        onSuccess={() => loadData(true, true)}
        currentStatusFilter={statusFilter}
        members={members}
        currentUserId={currentUserId}
      />

      {/* Modal 5: Konfirmasi Reset Data Gagal Debet (Dana Talangan) */}
      {isResetModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-reset-gagal-debet-title"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-6 py-4 bg-rose-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-100" />
                <h2 id="modal-reset-gagal-debet-title" className="text-base font-bold">
                  Reset Data Gagal Debet (Dana Talangan)
                </h2>
              </div>
              <button
                type="button"
                onClick={closeResetModal}
                disabled={isResettingData}
                aria-label="Tutup modal reset data"
                className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmResetData} className="p-6 space-y-4">
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1.5 leading-relaxed">
                <p className="font-bold">
                  Tindakan ini akan mengosongkan seluruh data Gagal Debet (Dana Talangan) secara permanen!
                </p>
                <p>
                  Seluruh siklus Gagal Debet (Dana Talangan), riwayat mutasi penambahan/angsuran, serta catatan jurnal kas (<code>TALANGAN_GAGAL_DEBET</code> &amp; <code>PELUNASAN_GAGAL_DEBET</code>) di Laporan Keuangan akan dihapus.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Ketik{' '}
                  <span className="font-mono font-bold text-rose-700">RESET GAGAL DEBET</span>{' '}
                  untuk konfirmasi:
                </label>
                <input
                  type="text"
                  value={resetConfirmText}
                  onChange={(e) => setResetConfirmText(e.target.value)}
                  placeholder="RESET GAGAL DEBET"
                  autoComplete="off"
                  disabled={isResettingData}
                  className="w-full px-3 py-2.5 bg-white border border-slate-300 rounded-xl text-sm font-mono font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={closeResetModal}
                  disabled={isResettingData}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={
                    isResettingData || resetConfirmText.trim() !== 'RESET GAGAL DEBET'
                  }
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isResettingData && <Loader2 className="w-4 h-4 animate-spin" />}
                  Ya, Kosongkan Sekarang
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
