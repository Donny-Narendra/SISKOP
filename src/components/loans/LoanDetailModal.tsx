import React, { useState, useEffect, useMemo } from 'react';
import {
  loanService,
  isGoodsMarkupLoan,
  rebalanceGoodsMarkupSchedulePortions,
} from '../../services/loanService';
import {
  formatVirtualLoanScheduleId,
  generateVirtualLoanSchedule,
  hydrateLoanEngineStateFromRow,
  parseLoanMonthlySummaryJson,
  parseLoanPaymentHistoryJson,
  parseLoanYearlySummaryJson,
  type LoanPaymentHistoryEntry,
} from '../../shared/engines/loanScheduleEngine';
import { apiFetch } from '../../lib/apiClient';
import { X, Loader2, DollarSign, BookOpen, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import StatusBadge, { StatusType } from '../ui/StatusBadge';
import { useFeedback } from '../../context/FeedbackContext';

const COMPLETED_CONTRACT_STATUSES = new Set(['completed', 'paid_off', 'lunas', 'paid']);
const PAID_SCHEDULE_STATUSES = new Set(['paid', 'lunas', 'completed', 'settled', 'finished']);

export function mapLoanModalStatus(status?: string | null): StatusType {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'active' || s === 'approved' || s === 'berjalan' || s === 'disbursed') {
    return 'berjalan';
  }
  if (COMPLETED_CONTRACT_STATUSES.has(s)) {
    return 'lunas';
  }
  if (s === 'rejected' || s === 'ditolak') {
    return 'rejected';
  }
  return 'pending';
}

export function isSchedulePeriodPaid(sched: any): boolean {
  if (!sched) return false;
  const rawStatus = String(sched.status || '').trim().toLowerCase();
  const targetAmt = Number(sched.target_amount ?? sched.targetAmount ?? 0);
  const paidAmt = Number(sched.paid_amount ?? sched.paidAmount ?? 0);
  return (
    PAID_SCHEDULE_STATUSES.has(rawStatus) ||
    sched.is_paid === true ||
    (targetAmt > 0 && paidAmt >= targetAmt)
  );
}

export function resolveLoanContractStatus(
  pinjaman: any,
  schedules: any[] = [],
  sisaPinjaman?: number
): StatusType {
  const rawStatus = String(pinjaman?.status || '').trim().toLowerCase();
  if (['pending', 'draft', 'rejected', 'ditolak', 'suspended'].includes(rawStatus)) {
    return mapLoanModalStatus(pinjaman?.status);
  }

  const list = Array.isArray(schedules) ? schedules : [];
  const totalTenor = Number(pinjaman?.tenor || pinjaman?.agreed_tenor_months || list.length || 0);
  const effectiveSisa =
    sisaPinjaman !== undefined
      ? sisaPinjaman
      : pinjaman?.sisa_pinjaman !== null && pinjaman?.sisa_pinjaman !== undefined
        ? Number(pinjaman.sisa_pinjaman)
        : 0;

  if (list.length > 0) {
    const paidPeriodsCount = list.filter(isSchedulePeriodPaid).length;
    const hasUnpaidSchedules = paidPeriodsCount < list.length;

    if (effectiveSisa <= 0 && !hasUnpaidSchedules && (totalTenor <= 0 || paidPeriodsCount >= totalTenor)) {
      return 'lunas';
    }
    if (effectiveSisa > 0 || hasUnpaidSchedules || (totalTenor > 0 && paidPeriodsCount < totalTenor)) {
      return 'berjalan';
    }
  } else if (
    pinjaman?.sisa_pinjaman !== null &&
    pinjaman?.sisa_pinjaman !== undefined &&
    Number(pinjaman.sisa_pinjaman) > 0 &&
    COMPLETED_CONTRACT_STATUSES.has(rawStatus)
  ) {
    return 'berjalan';
  }

  return mapLoanModalStatus(pinjaman?.status);
}

export interface InstallmentPeriodStatusInfo {
  label: 'Terbayar' | 'Terbayar Sebagian' | 'Menunggak' | 'Belum Jatuh Tempo';
  className: string;
  isPaid: boolean;
}

function getTodayLocalYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getInstallmentPeriodStatus(
  item: any,
  todayYmd: string = getTodayLocalYmd()
): InstallmentPeriodStatusInfo {
  const targetAmt = Number(item?.target_amount ?? item?.targetAmount ?? 0);
  const paidAmt = Number(item?.paid_amount ?? item?.paidAmount ?? 0);
  const rawStatus = String(item?.status || '').trim().toLowerCase();

  if (
    PAID_SCHEDULE_STATUSES.has(rawStatus) ||
    item?.is_paid === true ||
    (targetAmt > 0 && paidAmt >= targetAmt)
  ) {
    return {
      label: 'Terbayar',
      className: 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border bg-emerald-50 text-emerald-700 border-emerald-200',
      isPaid: true,
    };
  }

  if ((paidAmt > 0 && (targetAmt <= 0 || paidAmt < targetAmt)) || rawStatus === 'partial') {
    return {
      label: 'Terbayar Sebagian',
      className: 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border bg-amber-50 text-amber-700 border-amber-200',
      isPaid: false,
    };
  }

  const dueDateStr = item?.due_date ? String(item.due_date).trim().slice(0, 10) : '';
  if (dueDateStr && /^\d{4}-\d{2}-\d{2}$/.test(dueDateStr) && dueDateStr < todayYmd) {
    return {
      label: 'Menunggak',
      className: 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border bg-rose-50 text-rose-700 border-rose-200',
      isPaid: false,
    };
  }

  return {
    label: 'Belum Jatuh Tempo',
    className: 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border bg-slate-100 text-slate-600 border-slate-200',
    isPaid: false,
  };
}

export function computeScheduleDisplayPortions(
  item: any,
  pinjaman?: any
): { principalPortion: number; marginPortion: number } {
  const targetAmt = Math.max(0, Math.round(Number(item?.target_amount ?? item?.targetAmount ?? 0)));
  const paidAmt = Math.max(0, Math.round(Number(item?.paid_amount ?? item?.paidAmount ?? 0)));
  const effectiveAmt = Math.max(targetAmt, paidAmt);
  const rawPrincipal = Math.max(0, Math.round(Number(item?.principal_portion ?? 0)));
  const rawMargin = Math.max(0, Math.round(Number(item?.margin_portion ?? 0)));
  const rawSum = rawPrincipal + rawMargin;

  if (rawMargin > 0 && rawSum > 0 && Math.abs(rawSum - effectiveAmt) <= 1) {
    return { principalPortion: rawPrincipal, marginPortion: rawMargin };
  }

  const loanMarkup = Math.max(0, Math.round(Number(pinjaman?.markup_amount || 0)));
  if (isGoodsMarkupLoan(pinjaman) && loanMarkup > 0 && effectiveAmt > 0) {
    const totalAkad = Math.round(Number(pinjaman?.principal_amount || pinjaman?.amount || 0));
    if (totalAkad > 0) {
      const marginPortion = Math.min(effectiveAmt, Math.round((effectiveAmt * loanMarkup) / totalAkad));
      return {
        principalPortion: Math.max(0, effectiveAmt - marginPortion),
        marginPortion,
      };
    }
  }

  if (rawMargin > 0 && rawSum > 0 && effectiveAmt > 0) {
    const marginPortion = Math.min(effectiveAmt, Math.round((effectiveAmt * rawMargin) / rawSum));
    return {
      principalPortion: Math.max(0, effectiveAmt - marginPortion),
      marginPortion,
    };
  }

  return { principalPortion: effectiveAmt, marginPortion: 0 };
}

export function hasEngine1LoanPayload(loan: any): boolean {
  if (!loan || typeof loan !== 'object') return false;
  return Boolean(
    (typeof loan.first_due_period === 'string' && loan.first_due_period.trim()) ||
      Number(loan.monthly_installment ?? 0) > 0 ||
      Number(loan.last_installment_amount ?? 0) > 0 ||
      typeof loan.payment_history_json === 'string' ||
      typeof loan.monthly_summary_json === 'string' ||
      typeof loan.yearly_summary_json === 'string' ||
      Array.isArray(loan.payment_history) ||
      (typeof loan.loan_type_code === 'string' && loan.loan_type_code.trim()) ||
      (loan.remaining_principal !== undefined && loan.remaining_principal !== null)
  );
}

export function resolveEngine1DisplaySchedules(pinjaman: any, rawSchedules: any[]): any[] {
  const existing = Array.isArray(rawSchedules) ? rawSchedules : [];
  if (!pinjaman || typeof pinjaman !== 'object') {
    return existing;
  }

  const rawStatus = String(pinjaman.status || '').trim().toLowerCase();
  const isUnapproved = ['pending', 'draft', 'rejected', 'ditolak', 'cancelled'].includes(rawStatus);
  if (isUnapproved && existing.length === 0) {
    return existing;
  }

  const expectedTenor = Math.max(
    0,
    Math.trunc(Number(pinjaman.agreed_tenor_months ?? pinjaman.tenor ?? 0) || 0)
  );
  const hasEngine1 = hasEngine1LoanPayload(pinjaman);

  if (hasEngine1 && (existing.length === 0 || (expectedTenor > 0 && existing.length < expectedTenor))) {
    const principal = Math.round(Number(pinjaman.principal_amount ?? pinjaman.amount ?? 0) || 0);
    const loanId = String(pinjaman.id ?? '').trim();
    if (!loanId || principal <= 0) {
      return existing;
    }

    const state = hydrateLoanEngineStateFromRow({
      ...pinjaman,
      id: loanId,
      member_id: String(pinjaman.member_id ?? ''),
      principal_amount: principal,
    });
    const virtualRows = generateVirtualLoanSchedule(state);
    const baseRows = virtualRows.map((v) => {
      const yr = Number(v.due_period.slice(0, 4));
      const mo = Number(v.due_period.slice(5, 7));
      const lastDay =
        Number.isInteger(yr) && Number.isInteger(mo) && mo >= 1 && mo <= 12
          ? new Date(Date.UTC(yr, mo, 0)).getUTCDate()
          : 1;
      const dueDateIso = `${v.due_period}-${String(lastDay).padStart(2, '0')}`;
      return {
        id: formatVirtualLoanScheduleId(loanId, v.term_number),
        loan_id: loanId,
        period_number: v.term_number,
        term_number: v.term_number,
        due_date: dueDateIso,
        due_period: v.due_period,
        target_amount: v.target_amount,
        principal_portion: v.target_amount,
        margin_portion: 0,
        paid_amount: v.paid_amount,
        status: v.status === 'PAID' ? 'paid' : 'unpaid',
        paid_at: v.payment_date,
        payment_ref: v.payment_ref,
        payment_kind: v.payment_kind,
      };
    });

    const totalMargin = Math.round(Number(pinjaman.markup_amount ?? 0) || 0);
    if (isGoodsMarkupLoan(pinjaman) && totalMargin > 0 && baseRows.length > 0) {
      return rebalanceGoodsMarkupSchedulePortions(baseRows, principal, totalMargin);
    }
    return baseRows;
  }

  return existing;
}

export interface LoanPaidBadgeInfo {
  kind: 'TOPUP_SETTLED' | 'KLIRING_SETTLED' | 'REGULAR_PAID';
  label: 'Lunas Kompensasi Top-Up' | 'Lunas Kompensasi Kliring' | 'Lunas Reguler';
  className: string;
  settlementEntry: LoanPaymentHistoryEntry | null;
}

export function getLoanPaidBadgeInfo(pinjaman: any): LoanPaidBadgeInfo {
  const paymentHistory = parseLoanPaymentHistoryJson(
    pinjaman?.payment_history_json ?? pinjaman?.payment_history
  );
  const closedReason = String(pinjaman?.closed_reason || '').trim().toUpperCase();
  const topUpEntry = paymentHistory.find((e) => e.kind === 'KOMPENSASI_TOPUP') ?? null;
  const kliringEntry = paymentHistory.find((e) => e.kind === 'KOMPENSASI_KLIRING') ?? null;

  if (closedReason === 'TOPUP_SETTLED' || topUpEntry) {
    return {
      kind: 'TOPUP_SETTLED',
      label: 'Lunas Kompensasi Top-Up',
      className:
        'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200',
      settlementEntry: topUpEntry,
    };
  }
  if (closedReason.includes('KLIRING') || kliringEntry) {
    return {
      kind: 'KLIRING_SETTLED',
      label: 'Lunas Kompensasi Kliring',
      className:
        'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200',
      settlementEntry: kliringEntry,
    };
  }
  return {
    kind: 'REGULAR_PAID',
    label: 'Lunas Reguler',
    className:
      'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200',
    settlementEntry: null,
  };
}

export function extractScheduleYear(item: any): string {
  const period = typeof item?.due_period === 'string' ? item.due_period.trim() : '';
  if (/^\d{4}/.test(period)) return period.slice(0, 4);
  const dueDate = typeof item?.due_date === 'string' ? item.due_date.trim() : '';
  if (/^\d{4}/.test(dueDate)) return dueDate.slice(0, 4);
  return '';
}

export interface LoanScheduleViewportBarProps {
  totalSchedules: number;
  filteredCount: number;
  years: string[];
  selectedYear: string;
  onSelectYear: (year: string) => void;
  showAll: boolean;
  onToggleShowAll: () => void;
  currentPage: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
  onPageChange: (nextPage: number) => void;
}

export function LoanScheduleViewportBar({
  totalSchedules,
  filteredCount,
  years,
  selectedYear,
  onSelectYear,
  showAll,
  onToggleShowAll,
  currentPage,
  totalPages,
  startIndex,
  endIndex,
  onPageChange,
}: LoanScheduleViewportBarProps) {
  if (totalSchedules <= 24) return null;
  return (
    <div
      data-testid="schedule-large-tenor-controls"
      className="px-5 py-2.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-slate-700">
          Tenor Panjang ({totalSchedules} Bulan):
        </span>
        <select
          data-testid="schedule-year-filter"
          aria-label="Filter Tahun Jadwal Angsuran"
          value={selectedYear}
          onChange={(e) => onSelectYear(e.target.value)}
          className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="ALL">Semua Tahun ({totalSchedules} termin)</option>
          {years.map((yr) => (
            <option key={yr} value={yr}>
              Tahun {yr}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="btn-toggle-show-all-schedules"
          onClick={onToggleShowAll}
          className="h-8 px-2.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
        >
          {showAll ? 'Mode Halaman (24/hal)' : `Tampilkan Semua (${filteredCount})`}
        </button>
      </div>

      <div className="flex items-center gap-2 text-slate-600">
        <span>
          Menampilkan{' '}
          <strong className="text-slate-900">
            {filteredCount === 0 ? 0 : startIndex + 1}–{endIndex}
          </strong>{' '}
          dari <strong className="text-slate-900">{filteredCount}</strong> termin
        </span>
        {!showAll && totalPages > 1 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onPageChange(Math.max(1, currentPage - 1))}
              disabled={currentPage <= 1}
              className="inline-flex items-center gap-0.5 h-7 px-2 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <span className="px-1.5 font-semibold text-slate-700">
              Hal {currentPage}/{totalPages}
            </span>
            <button
              type="button"
              onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
              disabled={currentPage >= totalPages}
              className="inline-flex items-center gap-0.5 h-7 px-2 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export interface LoanEngineSummarySectionProps {
  pinjaman: any;
  isTopUpOrKliringClosed?: boolean;
  onCancelRegularPayment?: (entry: LoanPaymentHistoryEntry) => Promise<void> | void;
  cancellingRef?: string | null;
}

export function LoanEngineSummarySection({
  pinjaman,
  isTopUpOrKliringClosed = false,
  onCancelRegularPayment,
  cancellingRef = null,
}: LoanEngineSummarySectionProps) {
  const [activeSubView, setActiveSubView] = useState<'ALL' | 'YEARLY' | 'MONTHLY' | 'HISTORY'>('ALL');

  const yearlySummary = useMemo(
    () => parseLoanYearlySummaryJson(pinjaman?.yearly_summary_json ?? pinjaman?.yearly_summary),
    [pinjaman?.yearly_summary_json, pinjaman?.yearly_summary]
  );
  const monthlySummary = useMemo(
    () => parseLoanMonthlySummaryJson(pinjaman?.monthly_summary_json ?? pinjaman?.monthly_summary),
    [pinjaman?.monthly_summary_json, pinjaman?.monthly_summary]
  );
  const paymentHistory = useMemo(
    () => parseLoanPaymentHistoryJson(pinjaman?.payment_history_json ?? pinjaman?.payment_history),
    [pinjaman?.payment_history_json, pinjaman?.payment_history]
  );

  const yearlyEntries = useMemo(
    () => Object.entries(yearlySummary).sort((a, b) => a[0].localeCompare(b[0])),
    [yearlySummary]
  );
  const monthlyEntries = useMemo(
    () => Object.entries(monthlySummary).sort((a, b) => a[0].localeCompare(b[0])),
    [monthlySummary]
  );

  const txCountByYear = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of paymentHistory) {
      const yr =
        (typeof entry.period === 'string' && entry.period.length >= 4 ? entry.period.slice(0, 4) : '') ||
        (typeof entry.date === 'string' && entry.date.length >= 4 ? entry.date.slice(0, 4) : '');
      if (yr) {
        map.set(yr, (map.get(yr) ?? 0) + 1);
      }
    }
    return map;
  }, [paymentHistory]);

  const yearsWithPrunedMonthly = useMemo(
    () =>
      yearlyEntries
        .filter(([yr, bucket]) => {
          const hasMonthlyForYear = monthlyEntries.some(([mKey]) => mKey.startsWith(`${yr}-`));
          return (
            !hasMonthlyForYear &&
            (bucket.paid > 0 || bucket.terms_paid > 0 || bucket.disbursed > 0)
          );
        })
        .map(([yr]) => yr),
    [yearlyEntries, monthlyEntries]
  );

  if (
    !hasEngine1LoanPayload(pinjaman) &&
    yearlyEntries.length === 0 &&
    monthlyEntries.length === 0 &&
    paymentHistory.length === 0
  ) {
    return null;
  }

  return (
    <section
      data-testid="loan-yearly-monthly-summary-section"
      className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-gray-100 bg-gray-50 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-gray-900">
            Ringkasan Tahunan &amp; Bulanan
          </h3>
          <p className="text-xs text-gray-500">
            Agregat tahunan permanen, rincian bulanan, dan riwayat pembayaran Engine 1.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold">
          {(
            [
              ['ALL', 'Semua'],
              ['YEARLY', `Tahunan (${yearlyEntries.length})`],
              ['MONTHLY', `Bulanan (${monthlyEntries.length})`],
              ['HISTORY', `Riwayat (${paymentHistory.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveSubView(key)}
              className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                activeSubView === key
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-5 space-y-5 text-xs sm:text-sm">
        {(activeSubView === 'ALL' || activeSubView === 'YEARLY') && (
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Ringkasan Tahunan (Permanen)
            </h4>
            {yearlyEntries.length === 0 ? (
              <p className="text-xs text-slate-500 italic">
                Belum ada ringkasan tahunan tercatat.
              </p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Tahun</th>
                      <th className="px-3 py-2 font-semibold text-right">Dicairkan</th>
                      <th className="px-3 py-2 font-semibold text-right">Total Dibayar</th>
                      <th className="px-3 py-2 font-semibold text-center">Termin Lunas</th>
                      <th className="px-3 py-2 font-semibold text-center">Jml Transaksi</th>
                      <th className="px-3 py-2 font-semibold text-right">Sisa Akhir Tahun</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {yearlyEntries.map(([yr, bucket]) => (
                      <tr key={yr} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono font-bold text-slate-900">{yr}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                          Rp {bucket.disbursed.toLocaleString('id-ID')}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-emerald-700">
                          Rp {bucket.paid.toLocaleString('id-ID')}
                        </td>
                        <td className="px-3 py-2 text-center font-medium text-slate-800">
                          {bucket.terms_paid}
                        </td>
                        <td className="px-3 py-2 text-center font-medium text-slate-700">
                          {txCountByYear.get(yr) ?? 0}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums font-semibold text-slate-900">
                          Rp {bucket.end_remaining.toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {(activeSubView === 'ALL' || activeSubView === 'MONTHLY') && (
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Ringkasan Bulanan
            </h4>
            {yearsWithPrunedMonthly.length > 0 && (
              <div
                data-testid="monthly-summary-pruned-note"
                className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed"
              >
                Catatan Arsip: Sebagian rincian bulanan tahun lampau ({yearsWithPrunedMonthly.join(', ')}) telah diringkas ke arsip permanen tahunan agar data tetap ringan.
              </div>
            )}
            {monthlyEntries.length === 0 ? (
              yearsWithPrunedMonthly.length === 0 ? (
                <p className="text-xs text-slate-500 italic">
                  Belum ada mutasi ringkasan bulanan.
                </p>
              ) : null
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-56 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Periode</th>
                      <th className="px-3 py-2 font-semibold text-right">Dibayar</th>
                      <th className="px-3 py-2 font-semibold text-center">Termin Dibayar</th>
                      <th className="px-3 py-2 font-semibold text-right">Sisa Pokok</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthlyEntries.map(([periodKey, bucket]) => (
                      <tr key={periodKey} className="hover:bg-slate-50/70">
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                          {periodKey}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700 font-semibold">
                          Rp {bucket.paid.toLocaleString('id-ID')}
                        </td>
                        <td className="px-3 py-2 text-center text-slate-700">
                          {bucket.terms_paid}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-900">
                          Rp {bucket.remaining.toLocaleString('id-ID')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {(activeSubView === 'ALL' || activeSubView === 'HISTORY') && (
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Riwayat Transaksi Pembayaran ({paymentHistory.length})
            </h4>
            {paymentHistory.length === 0 ? (
              <p className="text-xs text-slate-500 italic">
                Belum ada transaksi pembayaran tercatat.
              </p>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-64 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Referensi</th>
                      <th className="px-3 py-2 font-semibold">Tanggal / Periode</th>
                      <th className="px-3 py-2 font-semibold">Jenis</th>
                      <th className="px-3 py-2 font-semibold">Termin</th>
                      <th className="px-3 py-2 font-semibold text-right">Nominal</th>
                      {onCancelRegularPayment && (
                        <th className="px-3 py-2 font-semibold text-right">Aksi</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paymentHistory.map((entry, idx) => {
                      const rangeLabel =
                        entry.from_term === entry.to_term
                          ? `Ke-${entry.from_term}`
                          : `Ke-${entry.from_term} s/d ${entry.to_term}`;
                      const kindLabel =
                        entry.kind === 'KOMPENSASI_TOPUP'
                          ? 'Kompensasi Top-Up'
                          : entry.kind === 'KOMPENSASI_KLIRING'
                            ? 'Kompensasi Kliring'
                            : 'Reguler';
                      const canCancelEntry =
                        Boolean(onCancelRegularPayment) &&
                        entry.kind === 'REGULAR' &&
                        !isTopUpOrKliringClosed;
                      return (
                        <tr key={`${entry.ref}-${idx}`} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2">
                            <div className="font-mono font-semibold text-slate-900">
                              {entry.ref || '-'}
                            </div>
                            {entry.notes && (
                              <div className="text-[11px] text-slate-500 truncate max-w-[220px]">
                                {entry.notes}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-700">
                            <div>{entry.date || '-'}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {entry.period || '-'}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                                entry.kind === 'KOMPENSASI_TOPUP'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : entry.kind === 'KOMPENSASI_KLIRING'
                                    ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                    : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {kindLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2 font-medium text-slate-800">{rangeLabel}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-700">
                            Rp {entry.amount.toLocaleString('id-ID')}
                          </td>
                          {onCancelRegularPayment && (
                            <td className="px-3 py-2 text-right">
                              {canCancelEntry ? (
                                <button
                                  type="button"
                                  data-testid={`btn-cancel-payment-${entry.ref}`}
                                  onClick={() => void onCancelRegularPayment(entry)}
                                  disabled={cancellingRef === entry.ref}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                                >
                                  {cancellingRef === entry.ref ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <RotateCcw className="w-3 h-3" />
                                  )}
                                  Cancel Pembayaran
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
                              )}
                            </td>
                          )}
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
    </section>
  );
}

// Helper modal for partial payments
function PartialPaymentModal({ 
  isOpen, 
  onClose, 
  onSubmit, 
  defaultAmount, 
  title, 
  description,
  scheduleId
}: { 
  isOpen: boolean; 
  onClose: () => void; 
  onSubmit: (amount: number, scheduleId?: string) => Promise<void>; 
  defaultAmount: number;
  title: string;
  description: string;
  scheduleId?: string;
}) {
  const { showToast } = useFeedback();
  const [amountStr, setAmountStr] = useState(defaultAmount.toString());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setAmountStr(defaultAmount.toString());
    }
  }, [isOpen, defaultAmount]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseInt(amountStr.replace(/[^0-9]/g, ''), 10);
    if (isNaN(val) || val <= 0) {
      showToast('Jumlah tidak valid', 'warning');
      return;
    }
    setLoading(true);
    try {
      await onSubmit(val, scheduleId);
      showToast('Pembayaran berhasil disimpan', 'success');
      onClose();
    } catch (err: any) {
      showToast(err.message || 'Gagal menyimpan pembayaran', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value.replace(/[^0-9]/g, '');
    setAmountStr(val);
  };

  const formatRupiah = (val: string) => {
    const num = parseInt(val, 10);
    if (isNaN(num)) return '';
    return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(num).replace('Rp', '').trim();
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[60] p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
          <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-200 rounded-md text-gray-500">
            <X className="w-5 h-5" />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <p className="text-sm text-gray-600">{description}</p>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Jumlah Bayar (Rp)</label>
            <input
              type="text"
              required
              value={formatRupiah(amountStr)}
              onChange={handleAmountChange}
              className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
            />
          </div>
          <div className="pt-2 flex justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 font-medium disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={loading || !amountStr || parseInt(amountStr, 10) <= 0}
              className="px-4 py-2 bg-[var(--color-primary)] text-white rounded-md hover:bg-opacity-90 font-medium flex items-center disabled:opacity-50"
            >
              {loading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <DollarSign className="w-4 h-4 mr-2" />}
              Proses Bayar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export interface LoanDetailModalProps {
  isOpen: boolean;
  loanId: string | null;
  onClose: () => void;
  onSuccess?: () => void;
  initialPinjaman?: any;
  initialSchedules?: any[];
  onOpenCashFlowJournal?: (loan: any) => void;
  loadingJournal?: boolean;
}

export default function LoanDetailModal({
  isOpen,
  loanId,
  onClose,
  onSuccess,
  initialPinjaman = null,
  initialSchedules = [],
  onOpenCashFlowJournal,
  loadingJournal = false,
}: LoanDetailModalProps) {
  const { showToast, showConfirm } = useFeedback();
  const [pinjaman, setPinjaman] = useState<any>(initialPinjaman);
  const [schedules, setSchedules] = useState<any[]>(initialSchedules);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activePayment, setActivePayment] = useState<any | null>(null);
  const [cancellingRef, setCancellingRef] = useState<string | null>(null);
  const [scheduleYearFilter, setScheduleYearFilter] = useState<string>('ALL');
  const [scheduleShowAll, setScheduleShowAll] = useState<boolean>(false);
  const [schedulePage, setSchedulePage] = useState<number>(1);

  useEffect(() => {
    if (isOpen && loanId) {
      setScheduleYearFilter('ALL');
      setScheduleShowAll(false);
      setSchedulePage(1);
      loadData(loanId);
    } else {
      setPinjaman(null);
      setSchedules([]);
      setError(null);
      setActivePayment(null);
    }
  }, [isOpen, loanId]);

  const loadData = async (targetId: string) => {
    try {
      setLoading(true);
      setError(null);
      const pinjamanData = await loanService.getLoanById(targetId);
      const schedulesData =
        Array.isArray(pinjamanData?.loan_schedules) && pinjamanData.loan_schedules.length > 0
          ? pinjamanData.loan_schedules
          : await loanService.getLoanSchedules(targetId);
      const safeSchedules = schedulesData || [];
      let finalSchedules = safeSchedules;
      let normalizedPinjaman = pinjamanData;

      if (
        pinjamanData &&
        finalSchedules.length > 0 &&
        typeof loanService.reconcileOverpaidSchedules === 'function'
      ) {
        try {
          const reconciled = await loanService.reconcileOverpaidSchedules(
            targetId,
            pinjamanData,
            finalSchedules
          );
          if (reconciled?.repaired) {
            finalSchedules = reconciled.schedules;
            if (reconciled.sisaPinjaman !== undefined) {
              normalizedPinjaman = {
                ...pinjamanData,
                sisa_pinjaman: reconciled.sisaPinjaman,
              };
            }
          }
        } catch {
          // Non-blocking reconciliation fallback
        }
      }

      if (normalizedPinjaman && finalSchedules.length > 0) {
        const rawStatus = String(normalizedPinjaman.status || '').trim().toLowerCase();
        const totalPaidAmt = finalSchedules.reduce((sum: number, s: any) => sum + Number(s.paid_amount || 0), 0);
        const totalTargetAmt = finalSchedules.reduce((sum: number, s: any) => sum + Number(s.target_amount || 0), 0);
        const principalAmt = Number(normalizedPinjaman.principal_amount || normalizedPinjaman.amount || totalTargetAmt);
        const computedSisa = Math.max(0, principalAmt - totalPaidAmt);

        if (
          COMPLETED_CONTRACT_STATUSES.has(rawStatus) &&
          resolveLoanContractStatus(normalizedPinjaman, finalSchedules, computedSisa) === 'berjalan'
        ) {
          normalizedPinjaman = {
            ...normalizedPinjaman,
            status: 'active',
            sisa_pinjaman: computedSisa,
          };
          try {
            await apiFetch(`/api/loans/${encodeURIComponent(targetId)}`, {
              method: 'PATCH',
              body: JSON.stringify({ status: 'active', sisa_pinjaman: computedSisa }),
            });
          } catch {
            // Non-blocking auto-repair fallback
          }
        }
      }

      setPinjaman(normalizedPinjaman);
      setSchedules(finalSchedules);
    } catch (err: any) {
      setError(err.message || 'Gagal memuat detail pinjaman');
    } finally {
      setLoading(false);
    }
  };

  const handleProcessPayment = async (amount: number, scheduleId?: string) => {
    if (!loanId) return;
    const targetScheduleId = scheduleId || activePayment?.schedule_id;
    if (targetScheduleId) {
      await loanService.paySchedule(loanId, targetScheduleId, amount, 'CASH', 'Pelunasan parsial jadwal periode terkait');
    } else {
      await loanService.makePayment(loanId, amount, 'CASH', 'Pembayaran cicilan pinjaman (Admin)');
    }

    // Refresh UI & Parent
    await loadData(loanId);
    onSuccess?.();
  };

  const handleCancelRegularPayment = async (entry: LoanPaymentHistoryEntry) => {
    if (!loanId || !entry?.ref || cancellingRef) return;
    const confirmed = await showConfirm({
      title: 'Konfirmasi Cancel Pembayaran',
      message: `Apakah Anda yakin ingin melakukan Cancel Pembayaran untuk referensi ${entry.ref} (Termin ke-${entry.from_term}${entry.to_term > entry.from_term ? ` s/d ${entry.to_term}` : ''}, Rp ${entry.amount.toLocaleString('id-ID')})?`,
      confirmText: 'Ya, Cancel Pembayaran',
      variant: 'danger',
    });
    if (!confirmed) return;

    setCancellingRef(entry.ref);
    try {
      await loanService.cancelLoanPayment({
        loanId,
        ref: entry.ref,
      });
      showToast('Cancel Pembayaran berhasil diproses.', 'success');
      await loadData(loanId);
      onSuccess?.();
    } catch (err: any) {
      showToast(err?.message || 'Gagal memproses Cancel Pembayaran.', 'error');
    } finally {
      setCancellingRef(null);
    }
  };

  const schedule = useMemo(
    () => resolveEngine1DisplaySchedules(pinjaman, schedules),
    [pinjaman, schedules]
  );

  const scheduleYears = useMemo(() => {
    const set = new Set<string>();
    for (const item of schedule) {
      const y = extractScheduleYear(item);
      if (y) set.add(y);
    }
    return Array.from(set).sort();
  }, [schedule]);

  const filteredSchedule = useMemo(() => {
    if (scheduleYearFilter === 'ALL') return schedule;
    return schedule.filter((item) => extractScheduleYear(item) === scheduleYearFilter);
  }, [schedule, scheduleYearFilter]);

  const SCHEDULE_PAGE_SIZE = 24;
  const totalSchedulePages = Math.max(
    1,
    Math.ceil(filteredSchedule.length / SCHEDULE_PAGE_SIZE)
  );
  const safeSchedulePage = Math.min(schedulePage, totalSchedulePages);
  const scheduleStartIdx =
    schedule.length > 24 && !scheduleShowAll
      ? (safeSchedulePage - 1) * SCHEDULE_PAGE_SIZE
      : 0;
  const scheduleEndIdx =
    schedule.length > 24 && !scheduleShowAll
      ? Math.min(scheduleStartIdx + SCHEDULE_PAGE_SIZE, filteredSchedule.length)
      : filteredSchedule.length;
  const visibleSchedule = filteredSchedule.slice(scheduleStartIdx, scheduleEndIdx);

  if (!isOpen) return null;

  const lunasCount = schedule.filter(s => getInstallmentPeriodStatus(s).isPaid).length;
  const sisaCicilan = Math.max(0, (pinjaman?.tenor || 0) - lunasCount);
  const totalPaid = schedule.reduce((sum, s) => sum + Number(s.paid_amount || 0), 0);
  const totalTarget = schedule.reduce((sum, s) => sum + Number(s.target_amount || 0), 0);
  const principalAmount = Number(pinjaman?.principal_amount || pinjaman?.amount || totalTarget);
  const sisaPinjaman = Math.max(0, principalAmount - totalPaid);
  const contractStatus = resolveLoanContractStatus(pinjaman, schedule, sisaPinjaman);
  const paidBadgeInfo = contractStatus === 'lunas' ? getLoanPaidBadgeInfo(pinjaman) : null;
  const isTopUpOrKliringClosed =
    paidBadgeInfo?.kind === 'TOPUP_SETTLED' || paidBadgeInfo?.kind === 'KLIRING_SETTLED';

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="p-5 border-b border-gray-100 flex justify-between items-center gap-3 bg-gray-50">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-bold text-gray-900">Detail Pinjaman</h2>
              {pinjaman?.loan_number && (
                <span className="px-2 py-0.5 rounded-md bg-slate-200/80 text-slate-700 font-mono text-xs font-semibold">
                  {pinjaman.loan_number}
                </span>
              )}
            </div>
            {pinjaman?.anggota && (
              <p className="text-sm text-gray-500">
                {pinjaman.anggota?.nama} ({pinjaman.anggota?.no_anggota || pinjaman.anggota?.nrp})
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {pinjaman &&
              (contractStatus === 'berjalan' || contractStatus === 'lunas') &&
              onOpenCashFlowJournal && (
                <button
                  type="button"
                  data-testid="btn-open-loan-journal"
                  onClick={() => onOpenCashFlowJournal(pinjaman)}
                  disabled={loadingJournal}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  {loadingJournal ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <BookOpen className="w-3.5 h-3.5" />
                  )}
                  <span>Buka Bukti Jurnal &amp; Buku Pembantu</span>
                </button>
              )}
            <button 
              onClick={onClose} 
              className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500 transition-colors"
              title="Tutup"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Content */}
        <div className="p-6 overflow-y-auto flex-1 space-y-6">
          {loading ? (
            <div className="flex justify-center items-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-[var(--color-primary)]" />
            </div>
          ) : error || !pinjaman ? (
            <div className="bg-red-50 border border-red-200 text-red-600 p-4 rounded-lg">
              {error || 'Data pinjaman tidak ditemukan'}
            </div>
          ) : (
            <>
              {/* Ringkasan Card */}
              <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5">
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
                  <div>
                    <p className="text-xs text-gray-500 mb-1">Status Pinjaman</p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={contractStatus} />
                      {paidBadgeInfo && (
                        <span data-testid="badge-paid-kind" className={paidBadgeInfo.className}>
                          {paidBadgeInfo.label}
                        </span>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 mb-1">Jenis Pinjaman</p>
                    <p className="text-sm font-semibold text-gray-900">
                      {pinjaman.loan_types?.name || 'Reguler'}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 mb-1">Total Pinjaman</p>
                    <p className="text-base font-bold text-gray-900">
                      Rp {principalAmount.toLocaleString('id-ID')}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 mb-1">Tenor</p>
                    <p className="text-base font-bold text-gray-900">
                      {pinjaman.tenor} Bulan
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500 mb-1">Sisa Cicilan</p>
                    <p className="text-base font-bold text-gray-900">
                      Rp {sisaPinjaman.toLocaleString('id-ID')}
                    </p>
                    <p className="text-xs text-gray-500 mt-0.5">
                      {sisaCicilan} Bulan tersisa
                    </p>
                  </div>
                </div>
              </div>

              {paidBadgeInfo?.kind === 'TOPUP_SETTLED' && paidBadgeInfo.settlementEntry && (
                <div
                  data-testid="topup-settlement-range-info"
                  className="bg-amber-50/80 rounded-xl border border-amber-200 p-4 text-xs sm:text-sm text-amber-950 space-y-1"
                >
                  <div className="font-bold text-amber-900">
                    Pelunasan Kompensasi Top-Up (1 Entri Rentang)
                  </div>
                  <p>
                    Termin{' '}
                    <strong>
                      Ke-{paidBadgeInfo.settlementEntry.from_term} s/d {paidBadgeInfo.settlementEntry.to_term}
                    </strong>{' '}
                    • Nominal{' '}
                    <strong>
                      Rp {paidBadgeInfo.settlementEntry.amount.toLocaleString('id-ID')}
                    </strong>{' '}
                    • Tanggal {paidBadgeInfo.settlementEntry.date} • Ref{' '}
                    <span className="font-mono">{paidBadgeInfo.settlementEntry.ref}</span>
                  </p>
                  {paidBadgeInfo.settlementEntry.notes && (
                    <p className="text-xs text-amber-800">{paidBadgeInfo.settlementEntry.notes}</p>
                  )}
                </div>
              )}

              {/* Ringkasan Pembiayaan Barang (Murabahah) jika berlaku */}
              {isGoodsMarkupLoan(pinjaman) && (
                <div className="bg-teal-50/70 rounded-xl border border-teal-200 p-4 space-y-2 text-xs sm:text-sm">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-teal-900">
                      Rincian Pembiayaan Barang (Markup Margin — 0% Bunga)
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 text-[11px] font-semibold border border-teal-200">
                      Murabahah
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                    <div>
                      <p className="text-teal-700 text-xs">Nama Barang</p>
                      <p className="font-semibold text-teal-950">{pinjaman.item_description || '-'}</p>
                    </div>
                    <div>
                      <p className="text-teal-700 text-xs">Harga Modal Supplier</p>
                      <p className="font-semibold text-teal-950">
                        Rp {Number(pinjaman.cost_price || 0).toLocaleString('id-ID')}
                      </p>
                    </div>
                    <div>
                      <p className="text-teal-700 text-xs">Margin Markup</p>
                      <p className="font-semibold text-teal-950">
                        Rp {Number(pinjaman.markup_amount || 0).toLocaleString('id-ID')}
                      </p>
                    </div>
                    <div>
                      <p className="text-teal-700 text-xs">Harga Jual Akad</p>
                      <p className="font-bold text-teal-950">
                        Rp {principalAmount.toLocaleString('id-ID')}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Ringkasan Kompensasi Pelunasan Pinjaman Lama Sejenis jika berlaku */}
              {Number(pinjaman.topup_settlement_amount || 0) > 0 && (() => {
                const settlementAmt = Number(pinjaman.topup_settlement_amount || 0);
                const grossBase = isGoodsMarkupLoan(pinjaman)
                  ? Number(
                      pinjaman.cost_price ??
                        Math.max(0, principalAmount - Number(pinjaman.markup_amount || 0))
                    )
                  : principalAmount;
                const netCash = Math.max(0, grossBase - settlementAmt);
                return (
                  <div className="bg-indigo-50/70 rounded-xl border border-indigo-200 p-4 space-y-2 text-xs sm:text-sm">
                    <div className="font-bold text-indigo-900">
                      Rincian Kompensasi Pelunasan Pinjaman Lama Sejenis
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                      <div>
                        <p className="text-indigo-700 text-xs">Nilai Pencairan</p>
                        <p className="font-semibold text-indigo-950">
                          Rp {grossBase.toLocaleString('id-ID')}
                        </p>
                      </div>
                      <div>
                        <p className="text-rose-700 text-xs">Potongan Pelunasan Pinjaman Lama</p>
                        <p className="font-semibold text-rose-800">
                          - Rp {settlementAmt.toLocaleString('id-ID')}
                        </p>
                      </div>
                      <div>
                        <p className="text-emerald-700 text-xs">Sisa Uang Diterima Peminjam</p>
                        <p className="font-bold text-emerald-900">
                          Rp {netCash.toLocaleString('id-ID')}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Catatan / Keterangan Kontrak */}
              {pinjaman.notes && String(pinjaman.notes).trim().length > 0 && (
                <div className="bg-slate-50 rounded-xl border border-slate-200 p-4 text-xs sm:text-sm">
                  <p className="text-xs font-semibold text-slate-600 mb-1">
                    Catatan / Keterangan Kontrak
                  </p>
                  <p className="text-slate-800 leading-relaxed">{pinjaman.notes}</p>
                </div>
              )}

              {/* Ringkasan Tahunan & Bulanan Engine 1 */}
              <LoanEngineSummarySection
                pinjaman={pinjaman}
                isTopUpOrKliringClosed={isTopUpOrKliringClosed}
                onCancelRegularPayment={handleCancelRegularPayment}
                cancellingRef={cancellingRef}
              />

              {/* Jadwal Angsuran Table */}
              <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100 flex justify-between items-center bg-gray-50">
                  <h3 className="text-base font-semibold text-gray-900">Jadwal Angsuran</h3>
                  <span className="text-xs text-gray-500">
                    {lunasCount} dari {schedule.length} periode terbayar
                  </span>
                </div>
                <LoanScheduleViewportBar
                  totalSchedules={schedule.length}
                  filteredCount={filteredSchedule.length}
                  years={scheduleYears}
                  selectedYear={scheduleYearFilter}
                  onSelectYear={(yr) => {
                    setScheduleYearFilter(yr);
                    setSchedulePage(1);
                  }}
                  showAll={scheduleShowAll}
                  onToggleShowAll={() => {
                    setScheduleShowAll((prev) => !prev);
                    setSchedulePage(1);
                  }}
                  currentPage={safeSchedulePage}
                  totalPages={totalSchedulePages}
                  startIndex={scheduleStartIdx}
                  endIndex={scheduleEndIdx}
                  onPageChange={setSchedulePage}
                />
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-gray-50 text-gray-600">
                      <tr>
                        <th className="px-4 py-3 font-medium text-center">Bulan Ke</th>
                        <th className="px-4 py-3 font-medium">Periode</th>
                        <th className="px-4 py-3 font-medium">Tagihan</th>
                        <th className="px-4 py-3 font-medium">Total Dibayar</th>
                        <th className="px-4 py-3 font-medium">Sisa Tagihan</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {visibleSchedule.map((item) => {
                        const statusInfo = getInstallmentPeriodStatus(item);
                        const { principalPortion, marginPortion } = computeScheduleDisplayPortions(item, pinjaman);
                        return (
                        <tr key={item.id} className="hover:bg-gray-50/50">
                          <td className="px-4 py-3 text-gray-900 font-medium text-center">
                            {item.period_number}
                          </td>
                          <td className="px-4 py-3 text-gray-900">
                            {item.due_date}
                          </td>
                          <td className="px-4 py-3 text-gray-600">
                            <div>Rp {Number(item.target_amount).toLocaleString('id-ID')}</div>
                            {marginPortion > 0 && (
                              <div className="text-[11px] text-teal-700">
                                Pokok Rp {principalPortion.toLocaleString('id-ID')} + Margin Rp {marginPortion.toLocaleString('id-ID')}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-green-600 font-medium">
                            Rp {Number(item.paid_amount).toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-3 text-red-500 font-medium">
                            Rp {Math.max(0, Math.round(Number(item.target_amount) - Number(item.paid_amount))).toLocaleString('id-ID')}
                          </td>
                          <td className="px-4 py-3">
                            <span className={statusInfo.className}>
                              {statusInfo.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {!statusInfo.isPaid && (
                              <button
                                onClick={() => setActivePayment({ 
                                  schedule_id: item.id, 
                                  remaining: Math.max(0, Math.round(Number(item.target_amount) - Number(item.paid_amount))) 
                                })}
                                className="inline-flex items-center px-2.5 py-1 bg-blue-50 text-blue-700 text-xs font-medium rounded-lg hover:bg-blue-100 transition-colors"
                              >
                                Bayar Parsial
                              </button>
                            )}
                          </td>
                        </tr>
                        );
                      })}
                      {schedule.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-4 py-8 text-center text-gray-500">
                            Jadwal angsuran tidak tersedia.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <PartialPaymentModal 
        isOpen={activePayment !== null}
        onClose={() => setActivePayment(null)}
        onSubmit={handleProcessPayment}
        defaultAmount={activePayment ? activePayment.remaining : 0}
        scheduleId={activePayment?.schedule_id}
        title="Pembayaran Cicilan Pinjaman"
        description={activePayment ? `Pembayaran cicilan untuk tagihan Rp ${activePayment.remaining.toLocaleString('id-ID')}` : ''}
      />
    </div>
  );
}

