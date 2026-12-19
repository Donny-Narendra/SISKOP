import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import AdminLayout from '../../components/layout/AdminLayout';
import { DataOriginScope, DataOriginValue } from '../../components/common/DataOriginScope';
import { loanService } from '../../services/loanService';
import {
  type LoanPaymentHistoryEntry,
} from '../../shared/engines/loanScheduleEngine';
import {
  extractScheduleYear,
  getLoanPaidBadgeInfo,
  LoanEngineSummarySection,
  LoanScheduleViewportBar,
  resolveEngine1DisplaySchedules,
} from '../../components/loans/LoanDetailModal';
import {
  ArrowLeft,
  Loader2,
  DollarSign,
  CheckSquare,
  CalendarClock,
  X,
  AlertCircle,
  Wallet,
  Archive,
  BookOpen,
} from 'lucide-react';
import StatusBadge from '../../components/ui/StatusBadge';
import { useFeedback } from '../../context/FeedbackContext';
import CashFlowReferenceModal, {
  type CashFlowReferenceModalItem,
} from '../../components/finance/CashFlowReferenceModal';
import { findAllCashFlowsByLoan } from '../../services/cashFlowAuditService';
import {
  extractYearMonthFromDate,
  getEffectivePeriodDateIso,
  formatMatrixDepositPeriodLabel,
} from '../../utils/depositCashFlowFormat';

const DEFAULT_CASHFLOW_AUDIT_NOTE = 'Pelunasan Audit Termin Lampau';
const DEFAULT_HISTORY_AUDIT_NOTE = 'Pelunasan Histori / Audit';
const JOURNAL_ELIGIBLE_LOAN_STATUSES = new Set([
  'active',
  'approved',
  'berjalan',
  'disbursed',
  'completed',
  'paid_off',
  'lunas',
  'paid',
]);

export function isLoanJournalEligibleStatus(status?: string | null): boolean {
  const normalized = String(status || '').trim().toLowerCase();
  return JOURNAL_ELIGIBLE_LOAN_STATUSES.has(normalized);
}

export function getScheduleRemainingAmount(item: any): number {
  return Math.max(
    0,
    Math.round(Number(item?.target_amount || 0) - Number(item?.paid_amount || 0))
  );
}

export function isScheduleUnpaid(item: any): boolean {
  const statusLower = String(item?.status || '').trim().toLowerCase();
  return statusLower !== 'paid' && getScheduleRemainingAmount(item) > 0;
}

export function isSchedulePastDueBeforeCurrentMonth(
  item: any,
  referenceDate: Date = new Date()
): boolean {
  if (!isScheduleUnpaid(item)) return false;
  const ym = extractYearMonthFromDate(item?.due_date);
  if (!ym) return false;
  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth() + 1;
  return ym.year < refYear || (ym.year === refYear && ym.month < refMonth);
}

export function getScheduleEffectiveDate(item: any): string {
  const ym = extractYearMonthFromDate(item?.due_date);
  if (ym) {
    return getEffectivePeriodDateIso(ym.year, ym.month, item?.due_date);
  }
  return String(item?.due_date || '-');
}

export function formatSchedulePeriodLabel(item: any): string {
  const ym = extractYearMonthFromDate(item?.due_date);
  if (ym) {
    return formatMatrixDepositPeriodLabel(ym.month, ym.year);
  }
  return String(item?.due_date || '-');
}

export function formatInstallmentPeriodRange(items: any[]): string {
  if (!Array.isArray(items) || items.length === 0) return '-';
  const sorted = [...items].sort(
    (a, b) => Number(a?.period_number || 0) - Number(b?.period_number || 0)
  );
  const firstLabel = formatSchedulePeriodLabel(sorted[0]);
  if (sorted.length === 1) return firstLabel;
  const lastLabel = formatSchedulePeriodLabel(sorted[sorted.length - 1]);
  return firstLabel === lastLabel ? firstLabel : `${firstLabel} – ${lastLabel}`;
}

export function selectInstallmentIdsUpToPeriod(
  schedules: any[],
  maxPeriodNumber: number
): string[] {
  if (!Array.isArray(schedules) || !Number.isFinite(maxPeriodNumber) || maxPeriodNumber <= 0) {
    return [];
  }
  return schedules
    .filter(
      (s) => isScheduleUnpaid(s) && Number(s?.period_number || 0) <= maxPeriodNumber
    )
    .sort((a, b) => Number(a?.period_number || 0) - Number(b?.period_number || 0))
    .map((s) => String(s.id));
}

export interface BulkAuditSettlementModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedInstallments: any[];
  loanNumber?: string;
  memberName?: string;
  onConfirm: (payload: {
    paymentMethod: string;
    recordCashFlow: boolean;
    notes: string;
  }) => Promise<void>;
}

export function BulkAuditSettlementModal({
  isOpen,
  onClose,
  selectedInstallments,
  loanNumber,
  memberName,
  onConfirm,
}: BulkAuditSettlementModalProps) {
  const { showToast } = useFeedback();
  const [recordCashFlow, setRecordCashFlow] = useState<boolean>(true);
  const [paymentMethod, setPaymentMethod] = useState<string>('Potong Gaji');
  const [notes, setNotes] = useState<string>(DEFAULT_CASHFLOW_AUDIT_NOTE);
  const [submitting, setSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setRecordCashFlow(true);
      setPaymentMethod('Potong Gaji');
      setNotes(DEFAULT_CASHFLOW_AUDIT_NOTE);
      setSubmitting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const sortedInstallments = [...selectedInstallments].sort(
    (a, b) => Number(a?.period_number || 0) - Number(b?.period_number || 0)
  );
  const totalAmount = sortedInstallments.reduce(
    (sum, item) => sum + getScheduleRemainingAmount(item),
    0
  );
  const periodRange = formatInstallmentPeriodRange(sortedInstallments);

  const handleModeChange = (nextRecordCashFlow: boolean) => {
    setRecordCashFlow(nextRecordCashFlow);
    setNotes((prev) => {
      const trimmed = prev.trim();
      if (
        trimmed === '' ||
        trimmed === DEFAULT_CASHFLOW_AUDIT_NOTE ||
        trimmed === DEFAULT_HISTORY_AUDIT_NOTE
      ) {
        return nextRecordCashFlow
          ? DEFAULT_CASHFLOW_AUDIT_NOTE
          : DEFAULT_HISTORY_AUDIT_NOTE;
      }
      return prev;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sortedInstallments.length === 0) {
      showToast('Tidak ada termin yang dipilih.', 'warning');
      return;
    }
    setSubmitting(true);
    try {
      await onConfirm({
        paymentMethod,
        recordCashFlow,
        notes:
          notes.trim() ||
          (recordCashFlow ? DEFAULT_CASHFLOW_AUDIT_NOTE : DEFAULT_HISTORY_AUDIT_NOTE),
      });
      onClose();
    } catch (err: any) {
      showToast(err?.message || 'Gagal memproses pelunasan massal.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between bg-gray-50">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">
              Pelunasan Massal / Audit Termin Terpilih
            </h2>
            {(loanNumber || memberName) && (
              <p className="text-xs text-gray-500 mt-0.5">
                {[memberName, loanNumber].filter(Boolean).join(' • ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors disabled:opacity-50"
            aria-label="Tutup modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          {/* Ringkasan */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-blue-50/70 border border-blue-100 rounded-xl p-4">
            <div>
              <p className="text-xs font-medium text-blue-700">Jumlah Termin</p>
              <p className="text-lg font-bold text-gray-900 mt-0.5">
                {sortedInstallments.length} Termin
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-blue-700">Periode Bulan</p>
              <p className="text-base font-semibold text-gray-900 mt-0.5">{periodRange}</p>
            </div>
            <div>
              <p className="text-xs font-medium text-blue-700">Total Nominal Pelunasan</p>
              <p className="text-lg font-bold text-blue-800 mt-0.5">
                Rp {totalAmount.toLocaleString('id-ID')}
              </p>
              <p className="text-[11px] text-gray-500">Pokok angsuran (0% bunga)</p>
            </div>
          </div>

          {/* Daftar Ringkas Termin */}
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">
              Rincian Termin &amp; Tanggal Pembukuan Efektif
            </p>
            <div className="border border-gray-200 rounded-lg overflow-hidden max-h-48 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 text-gray-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-medium">Termin</th>
                    <th className="px-3 py-2 font-medium">Periode</th>
                    <th className="px-3 py-2 font-medium">Tgl Pembukuan Efektif</th>
                    <th className="px-3 py-2 font-medium text-right">Nominal</th>
                  </tr>
                </thead>
                <DataOriginScope as="tbody" source={sortedInstallments} fallback="VIRTUAL_COMPUTED" className="divide-y divide-gray-100">
                  {sortedInstallments.map((item) => (
                    <tr key={item.id} className="bg-white">
                      <td className="px-3 py-2 font-medium text-gray-900">
                        Ke-{item.period_number}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {formatSchedulePeriodLabel(item)}
                      </td>
                      <td className="px-3 py-2 font-mono text-gray-600">
                        {getScheduleEffectiveDate(item)}
                      </td>
                      <td className="px-3 py-2 text-right font-semibold text-gray-900">
                        Rp {getScheduleRemainingAmount(item).toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
                </DataOriginScope>
              </table>
            </div>
          </div>

          {/* Mode Pencatatan */}
          <div className="space-y-2.5">
            <label className="block text-sm font-medium text-gray-800">
              Mode Pencatatan Pembukuan
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                recordCashFlow
                  ? 'border-blue-500 bg-blue-50/50'
                  : 'border-gray-200 hover:bg-gray-50'
              }`}
            >
              <input
                type="radio"
                name="bulkAuditMode"
                checked={recordCashFlow === true}
                onChange={() => handleModeChange(true)}
                className="mt-1 h-4 w-4 text-blue-600"
              />
              <div className="flex-1">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                  <Wallet className="w-4 h-4 text-blue-600" />
                  Catat ke Arus Kas (cash_flow) per Bulan Periode
                </div>
                <p className="text-xs text-gray-600 mt-0.5">
                  Melunasi setiap termin dan mencatat mutasi kas masuk ke{' '}
                  <code>cash_flow</code> menggunakan tanggal akhir bulan masing-masing periode.
                </p>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                !recordCashFlow
                  ? 'border-amber-500 bg-amber-50/50'
                  : 'border-gray-200 hover:bg-gray-50'
              }`}
            >
              <input
                type="radio"
                name="bulkAuditMode"
                checked={recordCashFlow === false}
                onChange={() => handleModeChange(false)}
                className="mt-1 h-4 w-4 text-amber-600"
              />
              <div className="flex-1">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-gray-900">
                  <Archive className="w-4 h-4 text-amber-600" />
                  Tandai Lunas Histori / Audit Saja (Tanpa Tambah Kas Brankas)
                </div>
                <p className="text-xs text-gray-600 mt-0.5">
                  Menandai termin terpilih sebagai Lunas dengan tanggal akhir bulan periode tanpa
                  menambah entri baru ke <code>cash_flow</code> (bila kas periode lampau sudah masuk
                  Saldo Awal Cut-Off).
                </p>
              </div>
            </label>
          </div>

          {/* Metode Pembayaran & Catatan Audit */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="bulk-payment-method"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Metode Pembayaran
              </label>
              <select
                id="bulk-payment-method"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)] bg-white"
              >
                <option value="Potong Gaji">Potong Gaji</option>
                <option value="Tunai">Tunai</option>
                <option value="Transfer Bank">Transfer Bank</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="bulk-audit-notes"
                className="block text-sm font-medium text-gray-700 mb-1"
              >
                Catatan Audit
              </label>
              <input
                id="bulk-audit-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Pelunasan Audit Termin Lampau"
                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
              />
            </div>
          </div>

          {!recordCashFlow && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Mode Histori / Audit tidak akan menambahkan kas masuk ke brankas. Sisa piutang
                pinjaman tetap berkurang sesuai total nominal termin terpilih.
              </span>
            </div>
          )}

          <div className="pt-2 flex justify-end gap-3 border-t border-gray-100">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 border border-gray-300 rounded-lg text-sm text-gray-700 hover:bg-gray-50 font-medium disabled:opacity-50"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submitting || sortedInstallments.length === 0}
              className="px-4 py-2 bg-[var(--color-primary)] text-white rounded-lg text-sm hover:bg-opacity-90 font-medium flex items-center disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
              ) : (
                <CheckSquare className="w-4 h-4 mr-2" />
              )}
              {recordCashFlow
                ? `Konfirmasi & Lunasi (${sortedInstallments.length} Termin)`
                : `Tandai Lunas Histori (${sortedInstallments.length} Termin)`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Helper modal for partial payments
function PaymentModal({ 
  isOpen, 
  onClose, 
  onSubmit, 
  defaultAmount, 
  title, 
  description,
  scheduleId
}: { 
  isOpen: boolean, 
  onClose: () => void, 
  onSubmit: (amount: number, scheduleId?: string) => Promise<void>, 
  defaultAmount: number,
  title: string,
  description: string,
  scheduleId?: string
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
      showToast("Jumlah tidak valid", 'warning');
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
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden">
        <div className="p-4 border-b border-gray-100 flex justify-between items-center bg-gray-50">
          <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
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

const EMPTY_SCHEDULES: any[] = [];

export interface DetailPinjamanProps {
  /** Optional preloaded loan for deterministic SSR unit testing */
  initialPinjaman?: any;
  /** Optional preloaded schedules for deterministic SSR unit testing */
  initialSchedules?: any[];
}

export default function DetailPinjaman({
  initialPinjaman = null,
  initialSchedules = EMPTY_SCHEDULES,
}: DetailPinjamanProps = {}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { showToast, showConfirm } = useFeedback();

  const [pinjaman, setPinjaman] = useState<any>(initialPinjaman);
  const [rawSchedules, setRawSchedules] = useState<any[]>(initialSchedules);
  const [loading, setLoading] = useState(!initialPinjaman);
  const [error, setError] = useState<string | null>(null);

  const [activePayment, setActivePayment] = useState<any | null>(null);
  const [selectedInstallmentIds, setSelectedInstallmentIds] = useState<string[]>([]);
  const [isBulkSettleModalOpen, setIsBulkSettleModalOpen] = useState<boolean>(false);
  const [rangeSelectValue, setRangeSelectValue] = useState<string>('');
  const [journalModalItem, setJournalModalItem] = useState<CashFlowReferenceModalItem | null>(null);
  const [journalRelatedItems, setJournalRelatedItems] = useState<CashFlowReferenceModalItem[]>([]);
  const [journalContractLabel, setJournalContractLabel] = useState<string>('');
  const [loadingJournal, setLoadingJournal] = useState<boolean>(false);
  const [cancellingRef, setCancellingRef] = useState<string | null>(null);
  const [scheduleYearFilter, setScheduleYearFilter] = useState<string>('ALL');
  const [scheduleShowAll, setScheduleShowAll] = useState<boolean>(false);
  const [schedulePage, setSchedulePage] = useState<number>(1);

  useEffect(() => {
    if (initialPinjaman) {
      setPinjaman(initialPinjaman);
      setRawSchedules(initialSchedules);
      setLoading(false);
      return;
    }
    if (id) {
      loadData(id);
    }
  }, [id, initialPinjaman, initialSchedules]);

  const loadData = async (loanId: string) => {
    try {
      setLoading(true);
      setError(null);
      setSelectedInstallmentIds([]);
      setRangeSelectValue('');
      setScheduleYearFilter('ALL');
      setScheduleShowAll(false);
      setSchedulePage(1);

      const pinjamanData = await loanService.getLoanById(loanId);
      setPinjaman(pinjamanData);

      const schedulesData =
        Array.isArray(pinjamanData?.loan_schedules) && pinjamanData.loan_schedules.length > 0
          ? pinjamanData.loan_schedules
          : await loanService.getLoanSchedules(loanId);
      setRawSchedules(schedulesData || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const schedules = useMemo(
    () => resolveEngine1DisplaySchedules(pinjaman, rawSchedules),
    [pinjaman, rawSchedules]
  );

  const scheduleYears = useMemo(() => {
    const set = new Set<string>();
    for (const item of schedules) {
      const y = extractScheduleYear(item);
      if (y) set.add(y);
    }
    return Array.from(set).sort();
  }, [schedules]);

  const filteredSchedules = useMemo(() => {
    if (scheduleYearFilter === 'ALL') return schedules;
    return schedules.filter((item) => extractScheduleYear(item) === scheduleYearFilter);
  }, [schedules, scheduleYearFilter]);

  const SCHEDULE_PAGE_SIZE = 24;
  const totalSchedulePages = Math.max(
    1,
    Math.ceil(filteredSchedules.length / SCHEDULE_PAGE_SIZE)
  );
  const safeSchedulePage = Math.min(schedulePage, totalSchedulePages);
  const scheduleStartIdx =
    schedules.length > 24 && !scheduleShowAll
      ? (safeSchedulePage - 1) * SCHEDULE_PAGE_SIZE
      : 0;
  const scheduleEndIdx =
    schedules.length > 24 && !scheduleShowAll
      ? Math.min(scheduleStartIdx + SCHEDULE_PAGE_SIZE, filteredSchedules.length)
      : filteredSchedules.length;
  const visibleSchedules = filteredSchedules.slice(scheduleStartIdx, scheduleEndIdx);

  const unpaidInstallments = useMemo(
    () => schedules.filter((s) => isScheduleUnpaid(s)),
    [schedules]
  );

  const pastDueInstallments = useMemo(
    () => schedules.filter((s) => isSchedulePastDueBeforeCurrentMonth(s)),
    [schedules]
  );

  const selectedIdSet = useMemo(
    () => new Set(selectedInstallmentIds),
    [selectedInstallmentIds]
  );

  const selectedInstallments = useMemo(
    () => unpaidInstallments.filter((s) => selectedIdSet.has(String(s.id))),
    [unpaidInstallments, selectedIdSet]
  );

  const allUnpaidSelected =
    unpaidInstallments.length > 0 &&
    unpaidInstallments.every((s) => selectedIdSet.has(String(s.id)));

  const totalSelectedAmount = useMemo(
    () =>
      selectedInstallments.reduce(
        (sum, s) => sum + getScheduleRemainingAmount(s),
        0
      ),
    [selectedInstallments]
  );

  const toggleInstallment = (scheduleId: string) => {
    setRangeSelectValue('');
    setSelectedInstallmentIds((prev) =>
      prev.includes(scheduleId)
        ? prev.filter((item) => item !== scheduleId)
        : [...prev, scheduleId]
    );
  };

  const toggleSelectAllUnpaid = () => {
    setRangeSelectValue('');
    if (allUnpaidSelected) {
      setSelectedInstallmentIds([]);
    } else {
      setSelectedInstallmentIds(unpaidInstallments.map((s) => String(s.id)));
    }
  };

  const handleSelectPastDue = () => {
    setRangeSelectValue('');
    setSelectedInstallmentIds(pastDueInstallments.map((s) => String(s.id)));
  };

  const handleSelectRangeUpTo = (periodNumberStr: string) => {
    setRangeSelectValue(periodNumberStr);
    const maxPeriod = parseInt(periodNumberStr, 10);
    if (isNaN(maxPeriod) || maxPeriod <= 0) {
      setSelectedInstallmentIds([]);
      return;
    }
    setSelectedInstallmentIds(selectInstallmentIdsUpToPeriod(schedules, maxPeriod));
  };

  const handleProcessPayment = async (amount: number, scheduleId?: string) => {
    if (!id) return;

    const targetScheduleId = scheduleId || activePayment?.schedule_id;
    if (targetScheduleId) {
      await loanService.paySchedule(
        id,
        targetScheduleId,
        amount,
        'CASH',
        'Pelunasan parsial jadwal periode terkait'
      );
    } else {
      await loanService.makePayment(
        id,
        amount,
        'CASH',
        'Pembayaran cicilan pinjaman (Admin)'
      );
    }

    // Reload latest state from API
    await loadData(id);
  };

  const handleBulkSettleConfirm = async (payload: {
    paymentMethod: string;
    recordCashFlow: boolean;
    notes: string;
  }) => {
    if (!id || selectedInstallments.length === 0) return;

    const res = await loanService.bulkSettleLoanInstallments({
      loanId: id,
      installmentIds: selectedInstallments.map((s) => String(s.id)),
      paymentMethod: payload.paymentMethod,
      recordCashFlow: payload.recordCashFlow,
      notes: payload.notes,
    });

    showToast(
      `${res.settledCount} termin (Rp ${res.totalAmount.toLocaleString('id-ID')}) berhasil dilunasi${
        res.isLoanFullyPaid ? ' — Pinjaman kini LUNAS' : ''
      }.`,
      'success'
    );
    setSelectedInstallmentIds([]);
    setRangeSelectValue('');
    setIsBulkSettleModalOpen(false);
    await loadData(id);
  };

  const handleCancelRegularPayment = async (entry: LoanPaymentHistoryEntry) => {
    const loanId = String(pinjaman?.id || id || '');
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
    } catch (err: any) {
      showToast(err?.message || 'Gagal memproses Cancel Pembayaran.', 'error');
    } finally {
      setCancellingRef(null);
    }
  };

  const handleOpenLoanJournal = async () => {
    const loanId = String(pinjaman?.id || id || '');
    const loanNumber = String(pinjaman?.loan_number || '');
    const memberNrp = String(pinjaman?.anggota?.nrp || pinjaman?.anggota?.no_anggota || '');
    if ((!loanId && !loanNumber) || loadingJournal) return;

    setLoadingJournal(true);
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
      setLoadingJournal(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center items-center h-64">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--color-primary)]" />
      </div>
    );
  }

  if (error || !pinjaman) {
    return (
      <AdminLayout>
        <div className="bg-red-50 border border-red-200 text-red-600 p-4 rounded-lg">
          {error || 'Data pinjaman tidak ditemukan'}
        </div>
      </AdminLayout>
    );
  }

  const schedule = visibleSchedules;
  const lunasCount = schedules.filter(s => s.status === 'paid').length;
  const sisaCicilan = Math.max(0, (pinjaman.tenor || 0) - lunasCount);
  const totalPaid = schedules.reduce((sum, s) => sum + Number(s.paid_amount || 0), 0);
  const totalTarget = schedules.reduce((sum, s) => sum + Number(s.target_amount || 0), 0);
  const principalAmount = Number(pinjaman.principal_amount || pinjaman.amount || totalTarget);
  const sisaPinjaman = Math.max(0, principalAmount - totalPaid);
  const rawStatusLower = String(pinjaman.status || '').trim().toLowerCase();
  const isPaidContract =
    ['paid', 'paid_off', 'completed', 'lunas'].includes(rawStatusLower) && sisaPinjaman <= 0;
  const paidBadgeInfo = isPaidContract ? getLoanPaidBadgeInfo(pinjaman) : null;
  const isTopUpOrKliringClosed =
    paidBadgeInfo?.kind === 'TOPUP_SETTLED' || paidBadgeInfo?.kind === 'KLIRING_SETTLED';

  return (
    <AdminLayout>
      <DataOriginScope source={pinjaman} className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              onClick={() => navigate(-1)}
              className="p-2 hover:bg-gray-100 rounded-full transition-colors"
              title="Kembali"
            >
              <ArrowLeft className="w-5 h-5 text-gray-600" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-bold text-black">Detail Pinjaman</h1>
                {pinjaman.loan_number && (
                  <DataOriginValue className="px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 font-mono text-xs font-semibold">
                    {pinjaman.loan_number}
                  </DataOriginValue>
                )}
              </div>
              <p className="text-black">
                <DataOriginValue>{pinjaman.anggota?.nama}</DataOriginValue> (<DataOriginValue>{pinjaman.anggota?.no_anggota || pinjaman.anggota?.nrp}</DataOriginValue>)
              </p>
            </div>
          </div>

          {isLoanJournalEligibleStatus(pinjaman.status) && (
            <button
              type="button"
              data-testid="btn-open-loan-journal"
              onClick={handleOpenLoanJournal}
              disabled={loadingJournal}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              {loadingJournal ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <BookOpen className="w-4 h-4" />
              )}
              <span>Buka Bukti Jurnal &amp; Buku Pembantu</span>
            </button>
          )}
        </div>

        {/* Ringkasan Card */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-6">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-6">
            <div>
              <p className="text-sm text-black mb-1">Status Pinjaman</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={pinjaman.status} />
                {paidBadgeInfo && (
                  <span data-testid="badge-paid-kind" className={paidBadgeInfo.className}>
                    {paidBadgeInfo.label}
                  </span>
                )}
              </div>
            </div>
            <div>
              <p className="text-sm text-black mb-1">Jenis Pinjaman</p>
              <DataOriginValue as="p" className="text-base font-medium">
                {pinjaman.loan_types?.name || 'Reguler'}
              </DataOriginValue>
            </div>
            <div>
              <p className="text-sm text-black mb-1">Total Pinjaman</p>
              <DataOriginValue as="p" className="text-xl font-bold">
                Rp {principalAmount.toLocaleString('id-ID')}
              </DataOriginValue>
            </div>
            <div>
              <p className="text-sm text-black mb-1">Tenor</p>
              <DataOriginValue as="p" className="text-xl font-bold">
                {pinjaman.tenor} Bulan
              </DataOriginValue>
            </div>
            <div>
              <p className="text-sm text-black mb-1">Sisa Cicilan</p>
              <DataOriginValue as="p" className="text-xl font-bold">
                Rp {sisaPinjaman.toLocaleString('id-ID')}
              </DataOriginValue>
              <DataOriginValue as="p" className="text-xs mt-0.5">
                {sisaCicilan} Bulan tersisa
              </DataOriginValue>
            </div>
          </div>
        </div>

        {/* Info Kompensasi Top-Up 1 Entri Rentang jika Lunas Kompensasi Top-Up */}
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

        {/* Ringkasan Tahunan & Bulanan Engine 1 */}
        <LoanEngineSummarySection
          pinjaman={pinjaman}
          isTopUpOrKliringClosed={isTopUpOrKliringClosed}
          onCancelRegularPayment={handleCancelRegularPayment}
          cancellingRef={cancellingRef}
        />

        {/* Jadwal Angsuran Table */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-100 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Jadwal Angsuran</h2>
                {unpaidInstallments.length > 0 && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    Centang beberapa termin untuk pelunasan sekaligus atau audit periode lampau.
                  </p>
                )}
              </div>

              {unpaidInstallments.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSelectPastDue}
                    disabled={pastDueInstallments.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold hover:bg-amber-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <CalendarClock className="w-3.5 h-3.5" />
                    Pilih Tunggakan Lampau ({pastDueInstallments.length})
                  </button>

                  <select
                    aria-label="Pilih Termin 1 s/d N"
                    value={rangeSelectValue}
                    onChange={(e) => handleSelectRangeUpTo(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-gray-200 bg-white text-xs font-medium text-gray-700 focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
                  >
                    <option value="">Pilih Termin 1 s/d N...</option>
                    {unpaidInstallments.map((item) => (
                      <option key={item.id} value={String(item.period_number)}>
                        Termin 1 s/d {item.period_number} ({formatSchedulePeriodLabel(item)})
                      </option>
                    ))}
                  </select>

                  {selectedInstallments.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedInstallmentIds([]);
                        setRangeSelectValue('');
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-gray-200 text-xs font-medium text-gray-600 hover:bg-gray-50 transition-colors"
                    >
                      Bersihkan
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsBulkSettleModalOpen(true)}
                    disabled={selectedInstallments.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--color-primary)] text-white text-xs font-semibold hover:bg-opacity-90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-sm"
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    Lunasi ({selectedInstallments.length}) Termin Terpilih
                  </button>
                </div>
              )}
            </div>

            {selectedInstallments.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-lg bg-blue-50 border border-blue-100 text-xs text-blue-900">
                <span>
                  Terpilih <strong>{selectedInstallments.length} termin</strong> (
                  {formatInstallmentPeriodRange(selectedInstallments)})
                </span>
                <span className="font-bold">
                  Total Tagihan Terpilih: Rp {totalSelectedAmount.toLocaleString('id-ID')}
                </span>
              </div>
            )}
          </div>

          <LoanScheduleViewportBar
            totalSchedules={schedules.length}
            filteredCount={filteredSchedules.length}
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
            <table className="w-full text-left">
              <thead className="bg-gray-50 text-gray-600 text-sm">
                <tr>
                  {unpaidInstallments.length > 0 && (
                    <th className="pl-6 pr-2 py-4 w-10">
                      <input
                        type="checkbox"
                        aria-label="Pilih Semua Belum Lunas"
                        title="Pilih Semua Belum Lunas"
                        checked={allUnpaidSelected}
                        onChange={toggleSelectAllUnpaid}
                        className="h-4 w-4 rounded border-gray-300 text-[var(--color-primary)] focus:ring-[var(--color-primary)] cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="px-6 py-4 font-medium">Bulan Ke</th>
                  <th className="px-6 py-4 font-medium">Periode</th>
                  <th className="px-6 py-4 font-medium">Tagihan</th>
                  <th className="px-6 py-4 font-medium">Total Dibayar</th>
                  <th className="px-6 py-4 font-medium">Sisa Tagihan</th>
                  <th className="px-6 py-4 font-medium">Status</th>
                  <th className="px-6 py-4 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <DataOriginScope as="tbody" source={schedule} fallback="VIRTUAL_COMPUTED" className="divide-y divide-gray-100">
                {schedule.map((item) => {
                  const rowUnpaid = isScheduleUnpaid(item);
                  const isChecked = rowUnpaid && selectedIdSet.has(String(item.id));
                  const isPastDue = isSchedulePastDueBeforeCurrentMonth(item);

                  return (
                    <tr
                      key={item.id}
                      className={
                        isChecked
                          ? 'bg-blue-50/40 hover:bg-blue-50/60 transition-colors'
                          : 'hover:bg-gray-50/50'
                      }
                    >
                      {unpaidInstallments.length > 0 && (
                        <td className="pl-6 pr-2 py-4">
                          {rowUnpaid ? (
                            <input
                              type="checkbox"
                              aria-label={`Pilih Termin Ke-${item.period_number}`}
                              checked={isChecked}
                              onChange={() => toggleInstallment(String(item.id))}
                              className="h-4 w-4 rounded border-gray-300 text-[var(--color-primary)] focus:ring-[var(--color-primary)] cursor-pointer"
                            />
                          ) : (
                            <span className="text-gray-300 select-none">—</span>
                          )}
                        </td>
                      )}
                      <td className="px-6 py-4 text-gray-900 font-medium text-center">
                        {item.period_number}
                      </td>
                      <td className="px-6 py-4 text-gray-900">
                        <div className="flex items-center gap-2">
                          <span>{item.due_date}</span>
                          {isPastDue && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-800">
                              Lampau
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-6 py-4 text-gray-600">
                        Rp {Number(item.target_amount).toLocaleString('id-ID')}
                      </td>
                      <td className="px-6 py-4 text-green-600 font-medium">
                        Rp {Number(item.paid_amount).toLocaleString('id-ID')}
                      </td>
                      <td className="px-6 py-4 text-red-500 font-medium">
                        Rp{' '}
                        {getScheduleRemainingAmount(item).toLocaleString('id-ID')}
                      </td>
                      <td className="px-6 py-4">
                        {item.status === 'paid' ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                            Lunas
                          </span>
                        ) : item.status === 'partial' ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                            Parsial
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">
                            Belum Lunas
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right">
                        {item.status !== 'paid' && (
                          <button
                            onClick={() =>
                              setActivePayment({
                                schedule_id: item.id,
                                remaining: getScheduleRemainingAmount(item),
                              })
                            }
                            className="inline-flex items-center px-3 py-1.5 bg-blue-50 text-blue-700 text-sm font-medium rounded-lg hover:bg-blue-100 transition-colors"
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
                    <td
                      colSpan={unpaidInstallments.length > 0 ? 8 : 7}
                      className="px-6 py-8 text-center text-gray-500"
                    >
                      Jadwal angsuran tidak tersedia.
                    </td>
                  </tr>
                )}
              </DataOriginScope>
            </table>
          </div>
        </div>
      </DataOriginScope>

      <PaymentModal
        isOpen={activePayment !== null}
        onClose={() => setActivePayment(null)}
        onSubmit={handleProcessPayment}
        defaultAmount={activePayment ? activePayment.remaining : 0}
        scheduleId={activePayment?.schedule_id}
        title="Pembayaran Cicilan Pinjaman"
        description={
          activePayment
            ? `Pembayaran cicilan untuk tagihan Rp ${activePayment.remaining.toLocaleString('id-ID')}`
            : ''
        }
      />

      <BulkAuditSettlementModal
        isOpen={isBulkSettleModalOpen}
        onClose={() => setIsBulkSettleModalOpen(false)}
        selectedInstallments={selectedInstallments}
        loanNumber={pinjaman.loan_number}
        memberName={pinjaman.anggota?.nama}
        onConfirm={handleBulkSettleConfirm}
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
    </AdminLayout>
  );
}
