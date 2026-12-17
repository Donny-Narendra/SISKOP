import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Building2,
  Calendar,
  CheckCircle2,
  CheckSquare,
  CreditCard,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  Square,
  UserCheck,
  Wallet,
  WalletCards,
} from 'lucide-react';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import SetoranReceiptModal from '../../components/setoran/SetoranReceiptModal';
import { useFeedback } from '../../context/FeedbackContext';
import { useOptionalAuth } from '../../contexts/AuthContext';
import { apiFetch } from '../../lib/apiClient';
import { Anggota, getSyncedSetoranEligibleMembers } from '../../services/koperasiService';
import { formatTanggalLahirWithAge } from '../../utils/dateUtils';
import {
  calculateMemberCumulativeBills,
  FULL_MONTH_NAMES,
  getSetoranPaymentMethodLabel,
  MemberBillingItem,
  MemberBillingSummary,
  processMemberPayment,
  ReceiptPayload,
  SetoranPaymentMethod,
} from '../../services/setoranService';
import { formatCurrency } from '../../utils/formatCurrency';
import {
  filterAndRankMembers,
  formatMemberNoRef,
  formatMemberSatker,
} from '../../utils/memberSearchHelper';

interface FifoPreviewEntry {
  label: string;
  allocated: number;
  isArrears: boolean;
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
    // Fallback ke tanggal lokal bila Intl timezone tidak tersedia
  }
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getFlexibleCreditBadgeMeta(creditType?: string): {
  label: string;
  className: string;
} {
  switch (String(creditType || '').toUpperCase()) {
    case 'DANA_TALANGAN':
      return {
        label: 'Gagal Debet (Dana Talangan)',
        className: 'bg-red-50 text-red-700 border border-red-200',
      };
    case 'BAYAR_SENDIRI':
      return {
        label: 'Piutang Bergulir',
        className: 'bg-teal-50 text-teal-800 border border-teal-200',
      };
    case 'SISA_KLIRING':
      return {
        label: 'Sisa Kliring',
        className: 'bg-purple-50 text-purple-800 border border-purple-200',
      };
    case 'BON_TOKO':
    default:
      return {
        label: 'BON_TOKO',
        className: 'bg-amber-50 text-amber-800 border border-amber-200',
      };
  }
}

function getFlexibleCreditDueMeta(
  dueDate?: string,
  isOverdueFlag?: boolean
): {
  tone: 'overdue' | 'due_soon' | 'normal';
  label: string;
  diffDays: number | null;
} {
  const cleanDue = typeof dueDate === 'string' ? dueDate.trim().slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDue)) {
    return {
      tone: isOverdueFlag ? 'overdue' : 'normal',
      label: cleanDue || '-',
      diffDays: null,
    };
  }

  const today = getTodayJakartaYmd();
  const [ty, tm, td] = today.split('-').map(Number);
  const [dy, dm, dd] = cleanDue.split('-').map(Number);
  const diffDays = Math.round(
    (Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86_400_000
  );

  if (isOverdueFlag || diffDays < 0) {
    const overdueDays = diffDays < 0 ? Math.abs(diffDays) : 0;
    return {
      tone: 'overdue',
      label: overdueDays > 0 ? `${cleanDue} (Lewat ${overdueDays} hr)` : `${cleanDue} (Overdue)`,
      diffDays,
    };
  }

  if (diffDays <= 7) {
    return {
      tone: 'due_soon',
      label: diffDays === 0 ? `${cleanDue} (Hari Ini)` : `${cleanDue} (${diffDays} hr lagi)`,
      diffDays,
    };
  }

  return {
    tone: 'normal',
    label: cleanDue,
    diffDays,
  };
}

function computeFifoPreview(item: MemberBillingItem, payAmount: number): FifoPreviewEntry[] {
  if (item.category === 'flexible_credit' || payAmount <= 0) return [];
  const sorted = [...item.unpaidMonths].sort((a, b) => a.periodIndex - b.periodIndex);
  let remaining = payAmount;
  const result: FifoPreviewEntry[] = [];

  for (const m of sorted) {
    if (remaining <= 0) break;
    const alloc = Math.min(remaining, m.remaining);
    if (alloc > 0) {
      result.push({
        label: m.label,
        allocated: alloc,
        isArrears: m.isArrears,
      });
      remaining -= alloc;
    }
  }
  return result;
}

export async function fetchSyncedActiveSetoranMembers(options?: {
  forceRefresh?: boolean;
}): Promise<Anggota[]> {
  return getSyncedSetoranEligibleMembers({ forceRefresh: options?.forceRefresh });
}

export const SetoranPage: React.FC = () => {
  const { showToast } = useFeedback();

  const now = useMemo(() => new Date(), []);
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(now.getMonth() + 1);

  const [members, setMembers] = useState<Anggota[]>([]);
  const [loadingMembers, setLoadingMembers] = useState<boolean>(true);
  const [isRefreshingMembers, setIsRefreshingMembers] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedMember, setSelectedMember] = useState<Anggota | null>(null);
  const [isDropdownOpen, setIsDropdownOpen] = useState<boolean>(false);
  const memberDropdownRef = useRef<HTMLDivElement | null>(null);
  const isMountedRef = useRef<boolean>(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        memberDropdownRef.current &&
        !memberDropdownRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const [billingSummary, setBillingSummary] = useState<MemberBillingSummary | null>(null);
  const [loadingBills, setLoadingBills] = useState<boolean>(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [lastBillsSyncedAt, setLastBillsSyncedAt] = useState<string | null>(null);

  const [checkedIds, setCheckedIds] = useState<Record<string, boolean>>({});
  const [payAmounts, setPayAmounts] = useState<Record<string, number>>({});
  const [paymentMethod, setPaymentMethod] = useState<SetoranPaymentMethod>('potong_gaji');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [cashierInfo, setCashierInfo] = useState<{ id: string | null; name: string }>({
    id: null,
    name: 'Admin SIMKOP',
  });

  const [activeReceipt, setActiveReceipt] = useState<ReceiptPayload | null>(null);
  const [lastReceipt, setLastReceipt] = useState<ReceiptPayload | null>(null);

  const yearOptions = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const startYear = Math.min(2023, currentYear - 2);
    const endYear = currentYear + 2;
    const years: number[] = [];
    for (let y = startYear; y <= endYear; y += 1) {
      years.push(y);
    }
    return years;
  }, []);

  const auth = useOptionalAuth();

  const loadActiveMembers = useCallback(
    async (options?: { forceRefresh?: boolean; showFeedback?: boolean }) => {
      if (options?.forceRefresh) {
        setIsRefreshingMembers(true);
      } else {
        setLoadingMembers(true);
      }

      try {
        const activeMembers = await fetchSyncedActiveSetoranMembers({
          forceRefresh: options?.forceRefresh,
        });
        if (!isMountedRef.current) return;
        setMembers(activeMembers);
        if (options?.showFeedback) {
          showToast(
            `Daftar anggota disegarkan (${activeMembers.length} anggota).`,
            'success'
          );
        }
      } catch (err: any) {
        if (isMountedRef.current) {
          showToast(
            `Gagal memuat daftar anggota: ${err?.message || 'Unknown error'}`,
            'error'
          );
        }
      } finally {
        if (isMountedRef.current) {
          if (options?.forceRefresh) {
            setIsRefreshingMembers(false);
          } else {
            setLoadingMembers(false);
          }
        }
      }
    },
    [showToast]
  );

  // Load current operator profile & members list on mount
  useEffect(() => {
    let active = true;

    const init = async () => {
      const [, meRes] = await Promise.all([
        loadActiveMembers(),
        auth?.user
          ? Promise.resolve({ user: auth.user })
          : apiFetch<{ user?: { id: string; email?: string; full_name?: string } }>(
              '/api/auth/me',
              { method: 'GET' }
            ).catch(() => null),
      ]);

      if (!active) return;

      const user = meRes?.user;
      if (user) {
        setCashierInfo({
          id: user.id,
          name: user.full_name || user.email || 'Admin SIMKOP',
        });
      }
    };

    void init();
    return () => {
      active = false;
    };
  }, [loadActiveMembers]);

  const filteredMembers = useMemo(() => {
    const isShowingSelectedLabel =
      selectedMember !== null &&
      searchQuery === `${selectedMember.nama} (${selectedMember.nrp})`;
    const effectiveQuery = isShowingSelectedLabel ? '' : searchQuery;
    return filterAndRankMembers(members, effectiveQuery, 30);
  }, [members, searchQuery, selectedMember]);

  const loadMemberBills = useCallback(
    async (
      member: Anggota,
      year: number,
      month: number,
      options?: { showFeedback?: boolean }
    ) => {
      setLoadingBills(true);
      setBillingError(null);
      try {
        const summary = await calculateMemberCumulativeBills(member, year, month);
        setBillingSummary(summary);
        setLastBillsSyncedAt(
          new Date().toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        );

        const nextChecked: Record<string, boolean> = {};
        const nextAmounts: Record<string, number> = {};
        for (const item of summary.items) {
          nextChecked[item.id] = item.totalDue > 0;
          nextAmounts[item.id] = item.totalDue;
        }
        setCheckedIds(nextChecked);
        setPayAmounts(nextAmounts);

        if (options?.showFeedback) {
          showToast('Tagihan anggota berhasil disegarkan secara realtime.', 'success');
        }
      } catch (err: any) {
        const message = err?.message || 'Gagal menghitung tagihan anggota.';
        setBillingError(message);
        showToast(message, 'error');
      } finally {
        setLoadingBills(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (selectedMember) {
      loadMemberBills(selectedMember, selectedYear, selectedMonth);
    } else {
      setBillingSummary(null);
      setLastBillsSyncedAt(null);
      setCheckedIds({});
      setPayAmounts({});
    }
  }, [selectedMember, selectedYear, selectedMonth, loadMemberBills]);

  const handleSelectMember = (member: Anggota) => {
    setSelectedMember(member);
    setSearchQuery(`${member.nama} (${member.nrp})`);
    setIsDropdownOpen(false);
  };

  const handleToggleItem = (item: MemberBillingItem) => {
    setCheckedIds((prev) => {
      const nextVal = !prev[item.id];
      if (nextVal && (!payAmounts[item.id] || payAmounts[item.id] <= 0)) {
        setPayAmounts((curr) => ({ ...curr, [item.id]: item.totalDue }));
      }
      return { ...prev, [item.id]: nextVal };
    });
  };

  const handleAmountChange = (item: MemberBillingItem, rawValue: string) => {
    const digitsOnly = rawValue.replace(/[^0-9]/g, '');
    const parsed = digitsOnly ? parseInt(digitsOnly, 10) : 0;
    const clamped = Math.min(Math.max(0, parsed), item.totalDue);
    setPayAmounts((prev) => ({ ...prev, [item.id]: clamped }));
  };

  const handleSelectAll = (checked: boolean) => {
    if (!billingSummary) return;
    const nextChecked: Record<string, boolean> = {};
    const nextAmounts: Record<string, number> = { ...payAmounts };
    for (const item of billingSummary.items) {
      nextChecked[item.id] = checked;
      if (checked && (!nextAmounts[item.id] || nextAmounts[item.id] <= 0)) {
        nextAmounts[item.id] = item.totalDue;
      }
    }
    setCheckedIds(nextChecked);
    setPayAmounts(nextAmounts);
  };

  const selectedPayableEntries = useMemo(() => {
    if (!billingSummary) return [];
    return billingSummary.items
      .filter((item) => checkedIds[item.id])
      .map((item) => ({
        item,
        payAmount: Math.max(0, Number(payAmounts[item.id] ?? 0)),
      }))
      .filter((entry) => entry.payAmount > 0);
  }, [billingSummary, checkedIds, payAmounts]);

  const totalSelectedPay = useMemo(() => {
    return selectedPayableEntries.reduce((sum, entry) => sum + entry.payAmount, 0);
  }, [selectedPayableEntries]);

  const handleProcessPayment = async () => {
    if (!selectedMember) {
      showToast('Pilih anggota terlebih dahulu.', 'error');
      return;
    }
    if (selectedPayableEntries.length === 0 || totalSelectedPay <= 0) {
      showToast('Pilih minimal satu tagihan dengan nominal lebih dari Rp 0.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      const receipt = await processMemberPayment({
        member: {
          id: selectedMember.id,
          nama: selectedMember.nama,
          nrp: selectedMember.nrp,
          tanggal_lahir: selectedMember.tanggal_lahir ?? null,
        },
        items: selectedPayableEntries,
        paymentMethod,
        cashierId: cashierInfo.id,
        cashierName: cashierInfo.name,
        selectedYear,
        selectedMonth,
      });

      setLastReceipt(receipt);
      setActiveReceipt(receipt);
      showToast(
        `Pembayaran ${formatCurrency(receipt.totalPaid)} (${receipt.paymentMethodLabel}) berhasil dicatat!`,
        'success'
      );

      await loadMemberBills(selectedMember, selectedYear, selectedMonth);
      if (
        String(selectedMember.membership_status || '').trim().toUpperCase() === 'RESIGNED_DEBT' &&
        receipt.lines.some((line) => line.code === 'SISA_KLIRING' && line.remainingAfter <= 0)
      ) {
        void loadActiveMembers();
      }
      setPaymentMethod('potong_gaji');
    } catch (err: any) {
      showToast(
        `Gagal memproses pembayaran: ${err?.message || 'Terjadi kesalahan'}`,
        'error'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const selectedPeriodLabel = `${FULL_MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`;

  return (
    <AdminLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Page Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <div className="flex items-start gap-3.5">
            <div className="p-3 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
              <Wallet className="w-6 h-6" />
            </div>
            <div>
              <h1
                data-origin-static="true"
                className="text-xl sm:text-2xl font-extrabold text-black tracking-tight"
              >
                Pusat Pembayaran Anggota
              </h1>
              <p data-origin-static="true" className="text-sm text-black mt-0.5">
                Hitung tagihan tunggakan pasca cut-off hingga bulan terpilih dengan alokasi otomatis{' '}
                <span className="font-semibold text-black">FIFO</span> &amp; cetak kwitansi resmi.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {lastReceipt ? (
              <button
                type="button"
                onClick={() => setActiveReceipt(lastReceipt)}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold transition-colors cursor-pointer"
              >
                <Printer className="w-4 h-4 text-emerald-600" />
                Lihat Kwitansi Terakhir ({lastReceipt.receiptNo})
              </button>
            ) : null}
          </div>
        </div>

        {/* Member Search + Period Filter Bar */}
        <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            {/* Searchable Member Selector */}
            <div ref={memberDropdownRef} className="lg:col-span-7 relative">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label
                  data-origin-static="true"
                  className="block text-xs font-bold uppercase tracking-wider text-black"
                >
                  Cari &amp; Pilih Anggota (No. Ref / NRP / Nama / Satker)
                </label>
                <button
                  type="button"
                  onClick={() => void loadActiveMembers({ forceRefresh: true, showFeedback: true })}
                  disabled={loadingMembers || isRefreshingMembers}
                  title="Segarkan daftar anggota"
                  aria-label="Segarkan daftar anggota"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-300 text-[11px] font-semibold text-slate-600 hover:text-emerald-700 disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isRefreshingMembers ? 'animate-spin' : ''}`} />
                  <span>Segarkan</span>
                </button>
              </div>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onFocus={() => setIsDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setIsDropdownOpen(true);
                    if (selectedMember && e.target.value === '') {
                      setSelectedMember(null);
                    }
                  }}
                  placeholder={
                    loadingMembers
                      ? 'Memuat daftar anggota...'
                      : 'Cari No. Referensi, NRP, Nama, atau Satker Anggota...'
                  }
                  className="w-full pl-10 pr-24 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                />
                {searchQuery ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSelectedMember(null);
                      setIsDropdownOpen(true);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 px-2 py-1 text-xs font-semibold text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100 cursor-pointer"
                  >
                    Ganti
                  </button>
                ) : null}
              </div>

              {isDropdownOpen && !loadingMembers ? (
                <div className="absolute z-30 left-0 right-0 mt-1.5 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-lg divide-y divide-slate-100">
                  {filteredMembers.length === 0 ? (
                    <div className="px-4 py-3 text-sm text-slate-500">
                      Tidak ada anggota yang cocok dengan &ldquo;{searchQuery}&rdquo;.
                    </div>
                  ) : (
                    filteredMembers.map((m) => {
                      const noRefText = formatMemberNoRef(m.nomor_referensi);
                      const satkerText = formatMemberSatker(m.satker);
                      return (
                        <DataOriginScope
                          key={m.id}
                          source={m}
                          fallback="INDEXEDDB_CACHE"
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectMember(m)}
                            className={`w-full text-left px-4 py-2.5 hover:bg-emerald-50 transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                              selectedMember?.id === m.id ? 'bg-emerald-50/80' : ''
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/70 px-1.5 py-0.5 rounded shrink-0">
                                  <span data-origin-static="true">No. Ref: </span>
                                  <DataOriginValue source={m} fallback="INDEXEDDB_CACHE">
                                    {noRefText}
                                  </DataOriginValue>
                                </span>
                                <DataOriginValue
                                  source={m}
                                  fallback="INDEXEDDB_CACHE"
                                  className="text-sm font-bold truncate"
                                >
                                  {m.nama}
                                </DataOriginValue>
                                {String(m.membership_status || '').trim().toUpperCase() === 'RESIGNED_DEBT' && (
                                  <span
                                    data-origin-static="true"
                                    className="text-[11px] font-semibold bg-purple-100 text-black border border-purple-300 px-2 py-0.5 rounded-full shrink-0"
                                  >
                                    Keluar — Sisa Kliring
                                  </span>
                                )}
                                {satkerText && (
                                  <span className="text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70 px-2 py-0.5 rounded-full shrink-0">
                                    <DataOriginValue source={m} fallback="INDEXEDDB_CACHE">
                                      {satkerText}
                                    </DataOriginValue>
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 mt-1 flex-wrap text-xs text-slate-500">
                                <span className="font-mono bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded">
                                  <span data-origin-static="true">NRP: </span>
                                  <DataOriginValue source={m} fallback="INDEXEDDB_CACHE">
                                    {m.nrp || '-'}
                                  </DataOriginValue>
                                </span>
                                {m.tanggal_lahir && (
                                  <span>
                                    <span data-origin-static="true">Tgl Lahir: </span>
                                    <DataOriginValue source={m} fallback="INDEXEDDB_CACHE">
                                      {formatTanggalLahirWithAge(m.tanggal_lahir)}
                                    </DataOriginValue>
                                  </span>
                                )}
                              </div>
                            </div>
                            <span
                              data-origin-static="true"
                              className="text-xs font-semibold text-black shrink-0"
                            >
                              Pilih
                            </span>
                          </button>
                        </DataOriginScope>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>

            {/* Target Billing Month */}
            <div className="lg:col-span-2">
              <label
                data-origin-static="true"
                className="block text-xs font-bold uppercase tracking-wider text-black mb-1.5"
              >
                Sampai Bulan
              </label>
              <div className="relative">
                <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(Number(e.target.value))}
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                >
                  {FULL_MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={idx + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Target Billing Year */}
            <div className="lg:col-span-2">
              <label
                data-origin-static="true"
                className="block text-xs font-bold uppercase tracking-wider text-black mb-1.5"
              >
                Tahun
              </label>
              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>

            {/* Refresh Trigger */}
            <div className="lg:col-span-1">
              <button
                type="button"
                disabled={!selectedMember || loadingBills}
                onClick={() =>
                  selectedMember &&
                  loadMemberBills(selectedMember, selectedYear, selectedMonth, {
                    showFeedback: true,
                  })
                }
                title="Muat ulang tagihan"
                className="w-full inline-flex items-center justify-center py-2.5 px-3 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loadingBills ? 'animate-spin' : ''}`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Empty Selection State */}
        {!selectedMember ? (
          <div className="bg-white border border-dashed border-slate-300 rounded-2xl p-10 text-center">
            <UserCheck className="w-10 h-10 text-slate-400 mx-auto mb-3" />
            <h2 className="text-base font-bold text-slate-800">
              Pilih Anggota Terlebih Dahulu
            </h2>
            <p className="text-sm text-slate-500 max-w-md mx-auto mt-1">
              Gunakan kolom pencarian di atas untuk memilih anggota. Sistem akan otomatis
              mengagregasi tunggakan pasca cut-off sampai periode{' '}
              <span className="font-semibold text-slate-700">{selectedPeriodLabel}</span>.
            </p>
          </div>
        ) : loadingBills ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
            <Loader2 className="w-8 h-8 text-emerald-600 animate-spin mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700">
              Menghitung tagihan kumulatif pasca cut-off untuk {selectedMember.nama}...
            </p>
          </div>
        ) : billingError ? (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-6 flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-rose-900">Gagal Memuat Tagihan</h3>
              <p className="text-sm text-rose-700 mt-1">{billingError}</p>
            </div>
          </div>
        ) : billingSummary ? (
          <DataOriginScope origin="D1_LIVE" className="space-y-6">
            {/* Member & Cumulative Summary KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                <span
                  data-origin-static="true"
                  className="text-xs font-bold uppercase tracking-wider text-black"
                >
                  Anggota Terpilih
                </span>
                <div className="text-base font-extrabold mt-1 truncate">
                  <DataOriginValue origin="D1_LIVE">
                    {billingSummary.member.nama}
                  </DataOriginValue>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                  <span className="font-mono text-[11px] font-semibold bg-indigo-50 border border-indigo-200/70 px-1.5 py-0.5 rounded shrink-0">
                    <span data-origin-static="true">No. Ref: </span>
                    <DataOriginValue origin="D1_LIVE">
                      {formatMemberNoRef(selectedMember.nomor_referensi)}
                    </DataOriginValue>
                  </span>
                  {String(
                    billingSummary.member.membership_status ||
                      selectedMember.membership_status ||
                      ''
                  )
                    .trim()
                    .toUpperCase() === 'RESIGNED_DEBT' && (
                    <span
                      data-origin-static="true"
                      className="text-[11px] font-semibold bg-purple-100 text-black border border-purple-300 px-2 py-0.5 rounded-full shrink-0"
                    >
                      Keluar — Sisa Kliring
                    </span>
                  )}
                  {formatMemberSatker(selectedMember.satker) && (
                    <span className="text-[11px] font-medium bg-emerald-50 border border-emerald-200/70 px-2 py-0.5 rounded-full shrink-0">
                      <DataOriginValue origin="D1_LIVE">
                        {formatMemberSatker(selectedMember.satker)}
                      </DataOriginValue>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 flex-wrap text-xs text-slate-500 mt-1.5">
                  <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                    <span data-origin-static="true">NRP: </span>
                    <DataOriginValue origin="D1_LIVE">
                      {billingSummary.member.nrp || '-'}
                    </DataOriginValue>
                  </span>
                  {billingSummary.member.tanggal_lahir ? (
                    <span>
                      <span data-origin-static="true">Tgl Lahir: </span>
                      <DataOriginValue origin="D1_LIVE">
                        {formatTanggalLahirWithAge(billingSummary.member.tanggal_lahir)}
                      </DataOriginValue>
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                <span
                  data-origin-static="true"
                  className="text-xs font-bold uppercase tracking-wider text-black"
                >
                  Total Tagihan s/d {selectedPeriodLabel}
                </span>
                <div className="text-xl font-extrabold font-mono mt-1">
                  <DataOriginValue origin="VIRTUAL_COMPUTED">
                    {formatCurrency(billingSummary.totalTagihan)}
                  </DataOriginValue>
                </div>
                <div data-origin-static="true" className="text-[11px] text-black mt-0.5">
                  {billingSummary.items.length} pos kewajiban aktif
                </div>
              </div>

              <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 shadow-xs">
                <span
                  data-origin-static="true"
                  className="text-xs font-bold uppercase tracking-wider text-black"
                >
                  Tunggakan Lampau
                </span>
                <div className="text-xl font-extrabold font-mono mt-1">
                  <DataOriginValue origin="VIRTUAL_COMPUTED">
                    {formatCurrency(billingSummary.totalTunggakan)}
                  </DataOriginValue>
                </div>
                <div data-origin-static="true" className="text-[11px] text-black mt-0.5">
                  {billingSummary.savingsCutoffDate
                    ? `Pasca cut-off: ${billingSummary.savingsCutoffDate}`
                    : 'Periode sebelum bulan terpilih'}
                </div>
              </div>

              <div className="bg-sky-50/70 border border-sky-200 rounded-2xl p-4 shadow-xs">
                <span
                  data-origin-static="true"
                  className="text-xs font-bold uppercase tracking-wider text-black"
                >
                  Kewajiban Bulan Ini
                </span>
                <div className="text-xl font-extrabold font-mono mt-1">
                  <DataOriginValue origin="VIRTUAL_COMPUTED">
                    {formatCurrency(billingSummary.totalBulanIni)}
                  </DataOriginValue>
                </div>
                <div data-origin-static="true" className="text-[11px] text-black mt-0.5">
                  Periode {selectedPeriodLabel}
                </div>
              </div>
            </div>

            {/* RESIGNED_DEBT Notice */}
            {String(
              billingSummary.member.membership_status ||
                selectedMember.membership_status ||
                ''
            )
              .trim()
              .toUpperCase() === 'RESIGNED_DEBT' && (
              <div
                data-testid="resigned-debt-setoran-notice"
                className="bg-purple-50 border border-purple-200 rounded-2xl px-4 py-3 flex items-start gap-3 text-purple-900 shadow-xs"
              >
                <AlertCircle className="w-5 h-5 text-purple-600 shrink-0 mt-0.5" />
                <p className="text-sm font-medium">
                  Anggota berstatus Keluar — Sisa Kliring. Hanya pelunasan Sisa Kliring yang aktif.
                </p>
              </div>
            )}

            {/* Main Checkout Split: Left Item Breakdown, Right Payment Summary */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Bill Cards */}
              <div className="lg:col-span-8 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2
                      data-origin-static="true"
                      className="text-sm font-bold uppercase tracking-wider text-black"
                    >
                      Rincian Tagihan Simpanan &amp; Pinjaman
                    </h2>
                    {lastBillsSyncedAt ? (
                      <span
                        data-testid="realtime-bills-badge"
                        data-origin-static="true"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-black border border-emerald-200"
                      >
                        Realtime D1 • {lastBillsSyncedAt}
                      </span>
                    ) : null}
                  </div>
                  {billingSummary.items.length > 0 ? (
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => handleSelectAll(true)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-700 cursor-pointer"
                      >
                        Pilih Semua
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectAll(false)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-semibold text-slate-500 cursor-pointer"
                      >
                        Kosongkan
                      </button>
                    </div>
                  ) : null}
                </div>

                {billingSummary.items.length === 0 ? (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-8 text-center">
                    <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
                    <h3 className="text-base font-bold text-emerald-900">
                      Semua Kewajiban Lunas!
                    </h3>
                    <p className="text-sm text-emerald-700 mt-1">
                      Tidak ada tunggakan atau tagihan belum lunas untuk{' '}
                      <span className="font-semibold">{billingSummary.member.nama}</span> s/d{' '}
                      <span className="font-semibold">{selectedPeriodLabel}</span>.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {billingSummary.items.map((item) => {
                      const isChecked = Boolean(checkedIds[item.id]);
                      const currentPay = Number(payAmounts[item.id] ?? 0);
                      const isFlexibleCredit = item.category === 'flexible_credit';
                      const fcBadge = isFlexibleCredit
                        ? getFlexibleCreditBadgeMeta(item.creditType ?? item.code)
                        : null;
                      const fcDueMeta = isFlexibleCredit
                        ? getFlexibleCreditDueMeta(item.dueDate, item.isOverdue)
                        : null;
                      const nextInstallmentNo = (item.installmentCount || 0) + 1;
                      const fifoPreview =
                        !isFlexibleCredit && isChecked && currentPay > 0 && currentPay < item.totalDue
                          ? computeFifoPreview(item, currentPay)
                          : [];

                      return (
                        <div
                          key={item.id}
                          data-testid={`billing-card-${item.id}`}
                          className={`bg-white rounded-2xl border transition-all p-4 sm:p-5 ${
                            isChecked
                              ? 'border-emerald-500 ring-2 ring-emerald-500/10 shadow-xs'
                              : 'border-slate-200 opacity-85'
                          }`}
                        >
                          {/* Card Top Row */}
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() => handleToggleItem(item)}
                              className="flex items-start gap-3 text-left cursor-pointer"
                            >
                              {isChecked ? (
                                <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                              ) : (
                                <Square className="w-5 h-5 text-slate-400 shrink-0 mt-0.5" />
                              )}
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <DataOriginValue origin="D1_LIVE" className="text-base font-bold">
                                    {item.name}
                                  </DataOriginValue>
                                  <span
                                    data-origin-static="true"
                                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide ${
                                      fcBadge
                                        ? fcBadge.className
                                        : item.category === 'loan'
                                        ? 'bg-indigo-50 text-black border border-indigo-200'
                                        : item.category === 'pokok'
                                        ? 'bg-violet-50 text-black border border-violet-200'
                                        : 'bg-slate-100 text-black border border-slate-200'
                                    }`}
                                  >
                                    {fcBadge
                                      ? fcBadge.label
                                      : item.category === 'loan'
                                      ? 'Pinjaman'
                                      : item.category === 'pokok'
                                      ? 'Simpanan Pokok'
                                      : 'Simpanan Rutin'}
                                  </span>
                                </div>
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {isFlexibleCredit && fcDueMeta ? (
                                    <span
                                      data-origin-static="true"
                                      className={`font-semibold ${
                                        fcDueMeta.tone === 'overdue'
                                          ? 'text-red-700'
                                          : fcDueMeta.tone === 'due_soon'
                                          ? 'text-yellow-700'
                                          : 'text-teal-700'
                                      }`}
                                    >
                                      {fcDueMeta.tone === 'overdue'
                                        ? 'Melewati Batas Waktu Pelunasan'
                                        : fcDueMeta.tone === 'due_soon'
                                        ? 'Mendekati Batas Waktu Pelunasan'
                                        : 'Piutang Bergulir (Nominal Bebas)'}
                                    </span>
                                  ) : (
                                    <>
                                      {item.arrearsAmount > 0 ? (
                                        <span className="font-semibold">
                                          <span data-origin-static="true">Tunggakan: </span>
                                          <DataOriginValue origin="VIRTUAL_COMPUTED">
                                            {formatCurrency(item.arrearsAmount)}
                                          </DataOriginValue>
                                        </span>
                                      ) : null}
                                      {item.arrearsAmount > 0 && item.currentMonthAmount > 0
                                        ? ' • '
                                        : null}
                                      {item.currentMonthAmount > 0 ? (
                                        <span className="font-semibold">
                                          <span data-origin-static="true">Bulan Ini: </span>
                                          <DataOriginValue origin="VIRTUAL_COMPUTED">
                                            {formatCurrency(item.currentMonthAmount)}
                                          </DataOriginValue>
                                        </span>
                                      ) : null}
                                    </>
                                  )}
                                </div>
                              </div>
                            </button>

                            <div className="text-left sm:text-right pl-8 sm:pl-0">
                              <div
                                data-origin-static="true"
                                className="text-[11px] font-semibold uppercase tracking-wider text-black"
                              >
                                Total Sisa Tagihan
                              </div>
                              <div className="text-lg font-extrabold font-mono">
                                <DataOriginValue origin="VIRTUAL_COMPUTED">
                                  {formatCurrency(item.totalDue)}
                                </DataOriginValue>
                              </div>
                            </div>
                          </div>

                          {/* Monthly Breakdown or Mesin 3 Due/Installment Badges */}
                          <div className="mt-3.5 pl-0 sm:pl-8 flex flex-wrap gap-2">
                            {isFlexibleCredit && fcDueMeta ? (
                              <>
                                <span
                                  data-testid={`fc-due-badge-${item.id}`}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                                    fcDueMeta.tone === 'overdue'
                                      ? 'bg-red-50 text-red-800 border-red-300'
                                      : fcDueMeta.tone === 'due_soon'
                                      ? 'bg-yellow-50 text-yellow-800 border-yellow-300'
                                      : 'bg-sky-50 text-sky-800 border-sky-200'
                                  }`}
                                >
                                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                                  <span>Batas Waktu:</span>
                                  <span className="font-mono font-bold">{fcDueMeta.label}</span>
                                </span>
                                <span
                                  data-testid={`fc-installment-badge-${item.id}`}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border bg-indigo-50 text-indigo-800 border-indigo-200"
                                >
                                  Angsuran ke-{nextInstallmentNo}
                                </span>
                                {(item.additionCount ?? 0) > 1 ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border bg-slate-50 text-slate-700 border-slate-200">
                                    {item.additionCount}x Akumulasi
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              item.unpaidMonths.map((m) => (
                                <span
                                  key={`${item.id}-${m.periodIndex}-${m.scheduleId || m.label}`}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                                    m.statusLabel === 'Kewajiban Pokok'
                                      ? 'bg-violet-50 text-violet-800 border-violet-200'
                                      : m.isArrears
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : 'bg-sky-50 text-sky-800 border-sky-200'
                                  }`}
                                >
                                  <span data-origin-static="true">
                                    {m.label} ({m.statusLabel}):
                                  </span>
                                  <DataOriginValue origin="D1_LIVE" className="font-mono font-bold">
                                    {formatCurrency(m.remaining)}
                                  </DataOriginValue>
                                  {m.paidAmount > 0 ? (
                                    <span className="text-[10px] opacity-80">
                                      (Cicil)
                                    </span>
                                  ) : null}
                                </span>
                              ))
                            )}
                          </div>

                          {/* Editable Pay Amount Input (Shown when Checked) */}
                          {isChecked ? (
                            <div className="mt-4 pt-3.5 border-t border-slate-100 pl-0 sm:pl-8 space-y-2.5">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <label
                                  htmlFor={`pay-input-${item.id}`}
                                  data-origin-static="true"
                                  className="text-xs font-bold text-black"
                                >
                                  {isFlexibleCredit
                                    ? `Nominal Angsuran ke-${nextInstallmentNo} (Rp)`
                                    : 'Nominal Dibayar (Rp)'}
                                </label>

                                <div className="flex flex-wrap items-center gap-2">
                                  {!isFlexibleCredit && item.unpaidMonths.length > 1 ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPayAmounts((prev) => ({
                                          ...prev,
                                          [item.id]: item.unpaidMonths[0].remaining,
                                        }))
                                      }
                                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer"
                                    >
                                      1 Bulan Tertua ({formatCurrency(item.unpaidMonths[0].remaining)})
                                    </button>
                                  ) : null}

                                  {isFlexibleCredit ? (
                                    <button
                                      type="button"
                                      disabled={currentPay === item.totalDue}
                                      onClick={() =>
                                        setPayAmounts((prev) => ({
                                          ...prev,
                                          [item.id]: item.totalDue,
                                        }))
                                      }
                                      className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-default text-[11px] font-semibold text-emerald-700 cursor-pointer"
                                    >
                                      Lunasi Penuh
                                    </button>
                                  ) : currentPay !== item.totalDue ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPayAmounts((prev) => ({
                                          ...prev,
                                          [item.id]: item.totalDue,
                                        }))
                                      }
                                      className="px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-[11px] font-semibold text-emerald-700 cursor-pointer"
                                    >
                                      Bayar Penuh
                                    </button>
                                  ) : null}

                                  <div className="relative w-48">
                                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                                      Rp
                                    </span>
                                    <input
                                      id={`pay-input-${item.id}`}
                                      type="text"
                                      inputMode="numeric"
                                      min={1}
                                      max={item.totalDue}
                                      value={currentPay ? currentPay.toLocaleString('id-ID') : '0'}
                                      onChange={(e) => handleAmountChange(item, e.target.value)}
                                      className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-300 text-right font-mono text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500/30 focus:border-emerald-600"
                                    />
                                  </div>
                                </div>
                              </div>

                              {/* Mesin 3 Free-Amount Preview or Partial FIFO Preview */}
                              {isFlexibleCredit ? (
                                currentPay < 1 ? (
                                  <div className="bg-red-50/70 border border-red-200 rounded-xl px-3 py-2 text-xs text-red-800">
                                    Masukkan nominal antara <span className="font-mono font-bold">Rp 1</span> s/d{' '}
                                    <span className="font-mono font-bold">{formatCurrency(item.totalDue)}</span>.
                                  </div>
                                ) : currentPay < item.totalDue ? (
                                  <div className="bg-teal-50/70 border border-teal-200/80 rounded-xl px-3 py-2 text-xs text-teal-900">
                                    <span data-origin-static="true" className="font-bold">
                                      Angsuran ke-{nextInstallmentNo} (Nominal Bebas):{' '}
                                    </span>
                                    <span data-origin-static="true">Bayar </span>
                                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-mono font-bold">
                                      {formatCurrency(currentPay)}
                                    </DataOriginValue>
                                    <span data-origin-static="true"> • Sisa utang setelah bayar </span>
                                    <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-mono font-bold">
                                      {formatCurrency(item.totalDue - currentPay)}
                                    </DataOriginValue>
                                  </div>
                                ) : null
                              ) : fifoPreview.length > 0 ? (
                                <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl px-3 py-2 text-xs text-amber-900">
                                  <span data-origin-static="true" className="font-bold">
                                    Alokasi FIFO Otomatis:{' '}
                                  </span>
                                  <DataOriginValue origin="VIRTUAL_COMPUTED" className="font-semibold">
                                    {fifoPreview
                                      .map(
                                        (entry) =>
                                          `${entry.label} (${formatCurrency(entry.allocated)})`
                                      )
                                      .join(' + ')}
                                  </DataOriginValue>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Settled Obligations Reference */}
                {billingSummary.settledItems.length > 0 ? (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-600 flex flex-wrap items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="font-semibold text-slate-700">
                      Sudah lunas s/d {selectedPeriodLabel}:
                    </span>
                    <span>
                      {billingSummary.settledItems.map((s) => s.name).join(', ')}
                    </span>
                  </div>
                ) : null}
              </div>

              {/* Right Column: Checkout Summary & Payment Method Selector */}
              <div className="lg:col-span-4 lg:sticky lg:top-6">
                <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs space-y-5">
                  <div className="flex items-center gap-2.5 pb-3 border-b border-slate-100">
                    <CreditCard className="w-5 h-5 text-emerald-600" />
                    <h2
                      data-origin-static="true"
                      className="text-base font-extrabold text-black"
                    >
                      Ringkasan Pembayaran
                    </h2>
                  </div>

                  {/* Selected Lines Summary */}
                  <div className="space-y-2 text-xs">
                    {selectedPayableEntries.length === 0 ? (
                      <p data-origin-static="true" className="text-slate-500 italic py-2">
                        Belum ada tagihan yang dicentang untuk dibayar.
                      </p>
                    ) : (
                      selectedPayableEntries.map(({ item, payAmount }) => (
                        <div
                          key={`sum-${item.id}`}
                          className="flex items-center justify-between gap-2 text-slate-700"
                        >
                          <DataOriginValue origin="D1_LIVE" className="truncate font-medium">
                            {item.name}
                          </DataOriginValue>
                          <DataOriginValue
                            origin="VIRTUAL_COMPUTED"
                            className="font-mono font-bold shrink-0"
                          >
                            {formatCurrency(payAmount)}
                          </DataOriginValue>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="pt-3 border-t border-slate-200 flex items-baseline justify-between">
                    <span
                      data-origin-static="true"
                      className="text-xs font-bold uppercase tracking-wider text-black"
                    >
                      Total Pembayaran
                    </span>
                    <DataOriginValue
                      origin="VIRTUAL_COMPUTED"
                      className="text-2xl font-extrabold font-mono"
                    >
                      {formatCurrency(totalSelectedPay)}
                    </DataOriginValue>
                  </div>

                  {/* Explicit Payment Method Selector: Potong Gaji (default), Tunai, Transfer Bank */}
                  <div className="space-y-2">
                    <label
                      data-origin-static="true"
                      className="block text-xs font-bold uppercase tracking-wider text-black"
                    >
                      Metode Pembayaran
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        data-origin-static="true"
                        onClick={() => setPaymentMethod('potong_gaji')}
                        aria-pressed={paymentMethod === 'potong_gaji'}
                        className={`col-span-2 flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-sm font-semibold transition-all cursor-pointer ${
                          paymentMethod === 'potong_gaji'
                            ? 'border-emerald-600 bg-emerald-50 text-black ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-black hover:bg-slate-50'
                        }`}
                      >
                        <WalletCards className="w-4 h-4 shrink-0" />
                        <span>Potong Gaji</span>
                      </button>

                      <button
                        type="button"
                        data-origin-static="true"
                        onClick={() => setPaymentMethod('tunai')}
                        aria-pressed={paymentMethod === 'tunai'}
                        className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-sm font-semibold transition-all cursor-pointer ${
                          paymentMethod === 'tunai'
                            ? 'border-emerald-600 bg-emerald-50 text-black ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-black hover:bg-slate-50'
                        }`}
                      >
                        <Banknote className="w-4 h-4 shrink-0" />
                        <span>Tunai</span>
                      </button>

                      <button
                        type="button"
                        data-origin-static="true"
                        onClick={() => setPaymentMethod('transfer_bank')}
                        aria-pressed={paymentMethod === 'transfer_bank'}
                        className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-sm font-semibold transition-all cursor-pointer ${
                          paymentMethod === 'transfer_bank'
                            ? 'border-blue-600 bg-blue-50 text-black ring-2 ring-blue-500/20'
                            : 'border-slate-200 bg-white text-black hover:bg-slate-50'
                        }`}
                      >
                        <Building2 className="w-4 h-4 shrink-0" />
                        <span>Transfer Bank</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      Dicatat ke riwayat setoran &amp; kwitansi sebagai{' '}
                      <span className="font-bold text-slate-700">
                        {getSetoranPaymentMethodLabel(paymentMethod)}
                      </span>
                      .
                    </p>
                  </div>

                  {/* Submit Action */}
                  <button
                    type="button"
                    disabled={submitting || totalSelectedPay <= 0}
                    onClick={handleProcessPayment}
                    className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-bold text-sm shadow-xs transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Memproses Pembayaran...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        Proses Pembayaran
                      </>
                    )}
                  </button>

                  <p className="text-[11px] text-center text-slate-400">
                    Petugas kasir: <span className="font-semibold text-slate-600">{cashierInfo.name}</span>
                  </p>
                </div>
              </div>
            </div>
          </DataOriginScope>
        ) : null}
      </div>

      {/* Printable & Downloadable Receipt Modal */}
      <SetoranReceiptModal
        receipt={activeReceipt}
        isOpen={Boolean(activeReceipt)}
        onClose={() => setActiveReceipt(null)}
      />
    </AdminLayout>
  );
};

export const TerimaSetoran = SetoranPage;
export default SetoranPage;
