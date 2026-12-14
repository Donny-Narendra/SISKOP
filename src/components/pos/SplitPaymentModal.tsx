import React, { useState, useEffect, useRef, useCallback } from 'react';
import { UserCheck, User, AlertTriangle, ShieldCheck } from 'lucide-react';
import { formatCurrency } from '../../utils/formatCurrency';
import MemberCreditBadge from './MemberCreditBadge';
import type { StoreCreditInstallmentPlan } from '../../services/storeCreditLedgerService';
import type { MemberFinancials } from '../../services/posCreditService';
import type {
  FlexibleCreditAdminOverrideAuth,
  FlexibleCreditOverdueOverride,
} from '../../services/flexibleCreditService';

export type PrimaryPaymentMode = 'cash' | 'deposit' | 'store_credit' | 'split';

export interface SplitAmounts {
  depositAmount: number;
  bonAmount: number;
  cashAmount: number;
}

export interface MemberInfo {
  id: string;
  nama?: string;
  name?: string;
  nrp?: string;
  member_number?: string;
  tanggal_lahir?: string | null;
}

export interface SplitPaymentOverdueServerError {
  code?: string;
  message?: string;
  remainingBalance?: number;
  dueDate?: string;
}

export interface SplitPaymentConfirmPayload {
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  scheme: string;
  creditDueDate?: string;
  overdueOverride?: FlexibleCreditOverdueOverride;
  adminOverrideAuth?: FlexibleCreditAdminOverrideAuth;
  transactionDate?: string;
}

export function resolvePrimaryPaymentMode(
  isNonMember: boolean,
  primaryMode?: PrimaryPaymentMode,
  initialMethod?: string
): PrimaryPaymentMode {
  if (isNonMember) return 'cash';
  if (primaryMode) return primaryMode;
  if (initialMethod === 'Potong Simpanan') return 'deposit';
  if (initialMethod === 'Bon Toko') return 'store_credit';
  if (initialMethod === 'Split' || initialMethod === 'split') return 'split';
  return 'cash';
}

export function getInitialSplitAmounts({
  totalTagihan,
  isNonMember,
  primaryMode,
  financials,
}: {
  totalTagihan: number;
  isNonMember: boolean;
  primaryMode: PrimaryPaymentMode;
  financials?: { belanjaBalance?: number | null; remainingCreditLimit?: number | null } | null;
}): SplitAmounts {
  const safeTotal = Math.max(0, totalTagihan || 0);

  if (isNonMember || primaryMode === 'cash' || primaryMode === 'split') {
    return {
      depositAmount: 0,
      bonAmount: 0,
      cashAmount: safeTotal,
    };
  }

  if (primaryMode === 'deposit') {
    if (financials && financials.belanjaBalance !== undefined && financials.belanjaBalance !== null) {
      const availableShoppingBalance = Math.max(0, Math.round(Number(financials.belanjaBalance) || 0));
      const depositAmount = Math.min(availableShoppingBalance, safeTotal);
      return {
        depositAmount,
        bonAmount: 0,
        cashAmount: Math.max(0, safeTotal - depositAmount),
      };
    }
    return {
      depositAmount: safeTotal,
      bonAmount: 0,
      cashAmount: 0,
    };
  }

  // primaryMode === 'store_credit'
  if (financials && financials.remainingCreditLimit !== undefined && financials.remainingCreditLimit !== null) {
    const maxSafeCreditLimit = Math.max(0, Math.round(Number(financials.remainingCreditLimit) || 0));
    const bonAmount = Math.min(maxSafeCreditLimit, safeTotal);
    return {
      depositAmount: 0,
      bonAmount,
      cashAmount: Math.max(0, safeTotal - bonAmount),
    };
  }
  return {
    depositAmount: 0,
    bonAmount: safeTotal,
    cashAmount: 0,
  };
}

export function applyDepositChange({
  rawVal,
  totalTagihan,
  availableShoppingBalance,
  maxSafeCreditLimit,
  currentBon,
  currentCash,
  primaryMode,
}: {
  rawVal: number;
  totalTagihan: number;
  availableShoppingBalance: number;
  maxSafeCreditLimit: number;
  currentBon: number;
  currentCash: number;
  primaryMode: PrimaryPaymentMode;
}): SplitAmounts {
  const maxDepositAllowed = Math.max(0, Math.min(availableShoppingBalance, totalTagihan));
  const nextDeposit = Math.max(0, Math.min(Math.round(rawVal || 0), maxDepositAllowed));
  const remainingAfterDeposit = Math.max(0, totalTagihan - nextDeposit);

  let nextBon = currentBon;
  let nextCash = currentCash;

  if (primaryMode === 'store_credit' || currentBon > 0) {
    const effectiveCash = Math.min(nextCash, remainingAfterDeposit);
    nextBon = Math.max(0, Math.min(maxSafeCreditLimit, remainingAfterDeposit - effectiveCash));
  } else if (nextCash > 0 || primaryMode === 'deposit' || primaryMode === 'cash') {
    nextCash = Math.max(0, remainingAfterDeposit);
  }

  return {
    depositAmount: nextDeposit,
    bonAmount: nextBon,
    cashAmount: nextCash,
  };
}

export function applyBonChange({
  rawVal,
  totalTagihan,
  maxSafeCreditLimit,
  currentDeposit,
  currentCash,
}: {
  rawVal: number;
  totalTagihan: number;
  maxSafeCreditLimit: number;
  currentDeposit: number;
  currentCash: number;
}): SplitAmounts {
  const maxBonForTagihan = Math.max(0, totalTagihan - currentDeposit);
  const maxBonAllowed = Math.min(maxSafeCreditLimit, maxBonForTagihan);
  const nextBon = Math.max(0, Math.min(Math.round(rawVal || 0), maxBonAllowed));
  const remainingAfterDepositAndBon = Math.max(0, totalTagihan - currentDeposit - nextBon);

  const nextCash = currentCash > 0 ? remainingAfterDepositAndBon : 0;

  return {
    depositAmount: currentDeposit,
    bonAmount: nextBon,
    cashAmount: nextCash,
  };
}

export function applyCashChange({
  rawVal,
  totalTagihan,
  maxSafeCreditLimit,
  currentDeposit,
  currentBon,
  primaryMode,
}: {
  rawVal: number;
  totalTagihan: number;
  maxSafeCreditLimit: number;
  currentDeposit: number;
  currentBon: number;
  primaryMode: PrimaryPaymentMode;
}): SplitAmounts {
  const nextCash = Math.max(0, Math.round(rawVal || 0));
  const remainingAfterDeposit = Math.max(0, totalTagihan - currentDeposit);
  const effectiveCashForBill = Math.min(nextCash, remainingAfterDeposit);

  let nextBon = currentBon;
  if (primaryMode === 'store_credit' || currentBon > 0) {
    nextBon = Math.max(0, Math.min(maxSafeCreditLimit, remainingAfterDeposit - effectiveCashForBill));
  }

  return {
    depositAmount: currentDeposit,
    bonAmount: nextBon,
    cashAmount: nextCash,
  };
}

export function clampDepositInput(
  inputValue: string | number,
  total: number,
  belanjaBalance?: number | null,
  isNonMember?: boolean
): string {
  if (isNonMember) return '0';
  const numericVal = Number(inputValue) || 0;
  if (numericVal <= 0) return '';
  const maxAllowed = belanjaBalance !== undefined && belanjaBalance !== null
    ? Math.min(total, Math.max(0, belanjaBalance))
    : total;
  const clamped = Math.min(numericVal, maxAllowed);
  return clamped > 0 ? clamped.toString() : '';
}

export interface FlexibleCreditAccumulationPreview {
  previousDebt: number;
  newCredit: number;
  consolidatedTotal: number;
}

export function calculateFlexibleCreditAccumulationPreview(
  previousUnpaidBalance: number,
  newBonAmount: number
): FlexibleCreditAccumulationPreview {
  const previousDebt = Math.round(Math.max(0, previousUnpaidBalance || 0));
  const newCredit = Math.round(Math.max(0, newBonAmount || 0));
  return {
    previousDebt,
    newCredit,
    consolidatedTotal: previousDebt + newCredit,
  };
}

export interface StoreCreditSimulationResult extends FlexibleCreditAccumulationPreview {
  /** @deprecated Mesin 3 tidak lagi menjadwalkan tenor bulanan */
  safeTenor: number;
  /** @deprecated Mesin 3 tidak lagi menjadwalkan angsuran bulanan */
  monthlyInstallment: number;
}

export function calculateStoreCreditSimulation(
  previousUnpaidBalance: number,
  newBonAmount: number,
  tenorMonths: number = 1
): StoreCreditSimulationResult {
  const preview = calculateFlexibleCreditAccumulationPreview(previousUnpaidBalance, newBonAmount);
  const safeTenor = Math.max(1, Math.round(tenorMonths || 1));
  const monthlyInstallment = Math.round(preview.consolidatedTotal / safeTenor);

  return {
    ...preview,
    safeTenor,
    monthlyInstallment,
  };
}

function isValidYmd(value: string): boolean {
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

function normalizeValidYmd(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  return isValidYmd(trimmed) ? trimmed : null;
}

function computeDiffDays(fromYmd: string, toYmd: string): number | null {
  if (!isValidYmd(fromYmd) || !isValidYmd(toYmd)) return null;
  const [fy, fm, fd] = fromYmd.split('-').map(Number);
  const [ty, tm, td] = toYmd.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

function getLocalTodayIso(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (isValidYmd(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export type SplitPaymentFinancials = Omit<MemberFinancials, 'thpSafetyThreshold'> & {
  thpSafetyThreshold?: number;
};

function normalizeFinancialsInput(
  raw?: SplitPaymentFinancials | null
): MemberFinancials | null {
  if (!raw) return null;
  return {
    ...raw,
    thpSafetyThreshold: raw.thpSafetyThreshold ?? 1500000,
  };
}

export interface SplitPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  cart: any[];
  total: number;
  memberId?: string | null;
  selectedMember?: MemberInfo | null;
  isNonMember?: boolean;
  initialMethod?: string;
  primaryMode?: PrimaryPaymentMode;
  initialFinancials?: SplitPaymentFinancials | null;
  initialStoreCreditSummary?: {
    unpaidBalance?: number;
    due_date?: string | null;
    is_overdue?: boolean;
    activePlan?: StoreCreditInstallmentPlan | null;
  } | null;
  /** @deprecated Mesin 3 tidak lagi memakai pilihan tenor bulanan */
  initialStoreCreditTenor?: number;
  initialTransactionDate?: string;
  /** @deprecated Mesin 3 memakai batas waktu pelunasan manual (due_date) */
  maxLoanAgeYears?: number;
  currentUserRole?: string | null;
  overdueServerError?: SplitPaymentOverdueServerError | null;
  isSubmitting?: boolean;
  onClearOverdueServerError?: () => void;
  onConfirm: (payload: SplitPaymentConfirmPayload) => void;
}

export default function SplitPaymentModal({
  isOpen,
  onClose,
  cart: _cart,
  total,
  memberId,
  selectedMember,
  isNonMember: propIsNonMember,
  initialMethod = 'Tunai',
  primaryMode,
  initialFinancials = null,
  initialStoreCreditSummary = null,
  initialTransactionDate,
  currentUserRole = 'operator',
  overdueServerError = null,
  isSubmitting = false,
  onClearOverdueServerError,
  onConfirm,
}: SplitPaymentModalProps) {
  const effectiveMemberId = selectedMember?.id || memberId || null;
  const isNonMember = propIsNonMember ?? !effectiveMemberId;
  const effectivePrimaryMode = resolvePrimaryPaymentMode(isNonMember, primaryMode, initialMethod);

  const initialAmounts = isOpen
    ? getInitialSplitAmounts({
        totalTagihan: total,
        isNonMember,
        primaryMode: effectivePrimaryMode,
        financials: isNonMember ? null : initialFinancials,
      })
    : { depositAmount: 0, bonAmount: 0, cashAmount: 0 };

  const [paidCash, setPaidCash] = useState<string>(
    initialAmounts.cashAmount > 0 ? initialAmounts.cashAmount.toString() : ''
  );
  const [paidDeposit, setPaidDeposit] = useState<string>(
    initialAmounts.depositAmount > 0 ? initialAmounts.depositAmount.toString() : ''
  );
  const [paidCredit, setPaidCredit] = useState<string>(
    initialAmounts.bonAmount > 0 ? initialAmounts.bonAmount.toString() : ''
  );
  const [activeCreditMode, setActiveCreditMode] = useState<boolean>(
    effectivePrimaryMode === 'store_credit'
  );

  const [financials, setFinancials] = useState<MemberFinancials | null>(
    isNonMember ? null : normalizeFinancialsInput(initialFinancials)
  );

  // Mesin 3 Bon Toko: manual due_date WAJIB tanpa nilai default otomatis
  const [creditDueDate, setCreditDueDate] = useState<string>('');
  const [adminOverrideEmail, setAdminOverrideEmail] = useState<string>('');
  const [adminOverridePassword, setAdminOverridePassword] = useState<string>('');
  const [overrideReason, setOverrideReason] = useState<string>('');

  const todayIso = getLocalTodayIso();
  const [transactionDate, setTransactionDate] = useState<string>(
    initialTransactionDate || todayIso
  );

  const cashInputRef = useRef<HTMLInputElement>(null);
  const hasUserEditedRef = useRef<boolean>(false);

  const applyInitialAmounts = useCallback(
    (loadedFinancials: MemberFinancials | null) => {
      const initial = getInitialSplitAmounts({
        totalTagihan: total,
        isNonMember,
        primaryMode: effectivePrimaryMode,
        financials: isNonMember ? null : loadedFinancials,
      });
      setPaidDeposit(initial.depositAmount > 0 ? initial.depositAmount.toString() : '');
      setPaidCredit(initial.bonAmount > 0 ? initial.bonAmount.toString() : '');
      setPaidCash(initial.cashAmount > 0 ? initial.cashAmount.toString() : '');
    },
    [total, isNonMember, effectivePrimaryMode]
  );

  const handleFinancialsLoaded = useCallback(
    (loadedFinancials: MemberFinancials) => {
      setFinancials(loadedFinancials);
      if (!hasUserEditedRef.current) {
        applyInitialAmounts(loadedFinancials);
      }
    },
    [applyInitialAmounts]
  );

  useEffect(() => {
    if (!isOpen) return;
    hasUserEditedRef.current = false;
    setActiveCreditMode(effectivePrimaryMode === 'store_credit');
    setTransactionDate(initialTransactionDate || getLocalTodayIso());
    setCreditDueDate('');
    setAdminOverrideEmail('');
    setAdminOverridePassword('');
    setOverrideReason('');

    const startingFinancials = isNonMember ? null : normalizeFinancialsInput(initialFinancials);
    setFinancials(startingFinancials);
    applyInitialAmounts(startingFinancials);

    // Auto-focus and select cash input
    const timer = setTimeout(() => {
      if (cashInputRef.current) {
        cashInputRef.current.focus();
        cashInputRef.current.select();
      }
    }, 50);

    return () => {
      clearTimeout(timer);
    };
  }, [
    isOpen,
    effectiveMemberId,
    isNonMember,
    total,
    effectivePrimaryMode,
    initialTransactionDate,
    applyInitialAmounts,
  ]);

  useEffect(() => {
    if (isOpen && !isNonMember && initialFinancials) {
      const normalized = normalizeFinancialsInput(initialFinancials);
      if (normalized) {
        handleFinancialsLoaded(normalized);
      }
    }
  }, [isOpen, isNonMember, initialFinancials, handleFinancialsLoaded]);

  if (!isOpen) return null;

  const cashAmount = Number(paidCash) || 0;
  const depositAmount = isNonMember ? 0 : (Number(paidDeposit) || 0);
  const creditAmount = isNonMember ? 0 : (Number(paidCredit) || 0);

  const availableShoppingBalance = isNonMember
    ? 0
    : Math.max(0, Number(financials?.belanjaBalance || 0));
  const maxSafeCreditLimit = isNonMember
    ? 0
    : financials && financials.remainingCreditLimit !== undefined && financials.remainingCreditLimit !== null
      ? Math.max(0, Number(financials.remainingCreditLimit || 0))
      : total;

  const totalPaid = cashAmount + depositAmount + creditAmount;
  const remaining = Math.max(0, total - totalPaid);
  const change = Math.max(0, totalPaid - total);

  const effectiveTxDate = normalizeValidYmd(transactionDate) || todayIso;
  const resolvedPreviousBon = Math.max(
    0,
    Math.round(
      Number(
        overdueServerError?.remainingBalance ??
          financials?.bonBerjalan ??
          financials?.activeFlexibleCredit?.remaining_balance ??
          initialStoreCreditSummary?.unpaidBalance ??
          0
      ) || 0
    )
  );
  const resolvedPreviousDueDate = normalizeValidYmd(
    overdueServerError?.dueDate ||
      financials?.bonDueDate ||
      financials?.activeFlexibleCredit?.due_date ||
      initialStoreCreditSummary?.due_date ||
      initialStoreCreditSummary?.activePlan?.due_date ||
      null
  );
  const previousDueDaysRemaining = resolvedPreviousDueDate
    ? computeDiffDays(effectiveTxDate, resolvedPreviousDueDate)
    : null;
  const isExistingBonOverdue =
    resolvedPreviousBon > 0 &&
    (resolvedPreviousDueDate
      ? effectiveTxDate > resolvedPreviousDueDate
      : Boolean(
          financials?.isBonOverdue ??
            initialStoreCreditSummary?.is_overdue ??
            initialStoreCreditSummary?.activePlan?.is_overdue ??
            false
        ));
  const isPreviousBonDueSoon =
    resolvedPreviousBon > 0 &&
    !isExistingBonOverdue &&
    previousDueDaysRemaining !== null &&
    previousDueDaysRemaining >= 0 &&
    previousDueDaysRemaining <= 7;

  const hasOverdueServerError = Boolean(overdueServerError);
  const needsOverdueOverride =
    !isNonMember && creditAmount > 0 && (isExistingBonOverdue || hasOverdueServerError);
  const isCallerAdmin = String(currentUserRole || '').trim().toLowerCase() === 'admin';
  const normalizedCreditDueDate = normalizeValidYmd(creditDueDate);
  const isCreditDueDateValid = Boolean(normalizedCreditDueDate);

  const accumulation = calculateFlexibleCreditAccumulationPreview(
    resolvedPreviousBon,
    creditAmount
  );

  // Validations
  let error = '';
  if (isNonMember && (depositAmount > 0 || creditAmount > 0 || Number(paidDeposit) > 0 || Number(paidCredit) > 0)) {
    error = 'Pembeli Non-Anggota hanya diperbolehkan menggunakan metode Tunai.';
  } else if (totalPaid < total) {
    error = 'Total pembayaran belum mencukupi.';
  } else if (financials) {
    if (depositAmount > financials.belanjaBalance) {
      error = 'Saldo Simpanan Belanja tidak mencukupi.';
    } else if (creditAmount > financials.remainingCreditLimit) {
      error = 'Nominal Bon Toko melebihi Sisa Limit Bon Aman (THP).';
    }
  } else if (!effectiveMemberId && (depositAmount > 0 || creditAmount > 0)) {
    error = 'Pilih anggota terlebih dahulu untuk menggunakan Simpanan / Bon.';
  }

  if (!error && !isNonMember && creditAmount > 0) {
    if (!isCreditDueDateValid) {
      error = creditDueDate.trim()
        ? 'Format batas waktu pelunasan (due_date) harus YYYY-MM-DD yang valid.'
        : 'Batas waktu pelunasan (due_date) wajib diisi secara manual untuk Bon Toko.';
    } else if (needsOverdueOverride) {
      if (isCallerAdmin && !overrideReason.trim()) {
        error = 'Bon Toko anggota melewati batas waktu. Isi alasan persetujuan overdue terlebih dahulu.';
      } else if (
        !isCallerAdmin &&
        (!adminOverrideEmail.trim() || !adminOverridePassword || !overrideReason.trim())
      ) {
        error = 'Bon Toko anggota melewati batas waktu. Lengkapi Email Admin, Password Admin, dan Alasan Persetujuan.';
      }
    }
  }

  const syncAmounts = (next: SplitAmounts) => {
    setPaidDeposit(next.depositAmount > 0 ? next.depositAmount.toString() : '');
    setPaidCredit(next.bonAmount > 0 ? next.bonAmount.toString() : '');
    setPaidCash(next.cashAmount > 0 ? next.cashAmount.toString() : '');
  };

  const effectiveBalancingMode: PrimaryPaymentMode = activeCreditMode
    ? 'store_credit'
    : effectivePrimaryMode;

  const handleDepositChange = (rawVal: number) => {
    if (isNonMember) return;
    hasUserEditedRef.current = true;
    const next = applyDepositChange({
      rawVal,
      totalTagihan: total,
      availableShoppingBalance,
      maxSafeCreditLimit,
      currentBon: creditAmount,
      currentCash: cashAmount,
      primaryMode: effectiveBalancingMode,
    });
    syncAmounts(next);
  };

  const handleBonChange = (rawVal: number) => {
    if (isNonMember) return;
    hasUserEditedRef.current = true;
    const next = applyBonChange({
      rawVal,
      totalTagihan: total,
      maxSafeCreditLimit,
      currentDeposit: depositAmount,
      currentCash: cashAmount,
    });
    setActiveCreditMode(next.bonAmount > 0);
    syncAmounts(next);
  };

  const handleCashChange = (rawVal: number) => {
    hasUserEditedRef.current = true;
    const next = applyCashChange({
      rawVal,
      totalTagihan: total,
      maxSafeCreditLimit,
      currentDeposit: depositAmount,
      currentBon: creditAmount,
      primaryMode: isNonMember ? 'cash' : effectiveBalancingMode,
    });
    syncAmounts(next);
  };

  const handleQuickCash = (amount: number) => {
    handleCashChange(amount);
  };

  const handleConfirm = () => {
    if (isSubmitting) return;
    if (isNonMember && (depositAmount > 0 || creditAmount > 0 || Number(paidDeposit) > 0 || Number(paidCredit) > 0)) {
      return;
    }
    if (error || remaining > 0) return;

    let scheme = 'cash';
    if (isNonMember) {
      scheme = 'cash';
    } else if (creditAmount > 0 && (cashAmount > 0 || depositAmount > 0)) {
      scheme = 'split';
    } else if (creditAmount > 0) {
      scheme = 'store_credit';
    } else if (depositAmount > 0 && cashAmount > 0) {
      scheme = 'split';
    } else if (depositAmount > 0) {
      scheme = 'split';
    } else {
      scheme = 'cash';
    }

    onConfirm({
      paidCash: cashAmount,
      paidDeposit: isNonMember ? 0 : depositAmount,
      paidCredit: isNonMember ? 0 : creditAmount,
      scheme,
      ...(!isNonMember && creditAmount > 0 && normalizedCreditDueDate
        ? { creditDueDate: normalizedCreditDueDate }
        : {}),
      ...(!isNonMember && creditAmount > 0 && needsOverdueOverride && isCallerAdmin
        ? {
            overdueOverride: {
              approved: true as const,
              reason: overrideReason.trim(),
            },
          }
        : {}),
      ...(!isNonMember && creditAmount > 0 && needsOverdueOverride && !isCallerAdmin
        ? {
            adminOverrideAuth: {
              email: adminOverrideEmail.trim(),
              password: adminOverridePassword,
              reason: overrideReason.trim(),
            },
          }
        : {}),
      transactionDate: effectiveTxDate,
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      if (!error && remaining === 0 && !isSubmitting) {
        handleConfirm();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-primary/70 backdrop-blur-sm flex items-center justify-center p-3 lg:p-4">
      <div className="bg-surface-container-lowest rounded-2xl border border-outline-variant/60 shadow-2xl max-w-lg w-full overflow-hidden flex flex-col max-h-[95vh] animate-in fade-in zoom-in duration-150">
        <div className="bg-primary-container text-surface-container-lowest px-4 py-3 flex justify-between items-center shrink-0">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-secondary-fixed text-[20px]">payments</span>
            <span className="font-title-md text-title-md">Pembayaran (Split Payment)</span>
          </div>
          <button
            type="button"
            className="text-surface-container-lowest/80 hover:text-surface-container-lowest"
            onClick={onClose}
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="p-5 flex-1 overflow-y-auto" onKeyDown={handleKeyDown}>
          <div className="text-center mb-4">
            <p className="text-label-lg text-on-surface-variant">Total Tagihan</p>
            <p className="text-[32px] font-black text-primary tracking-tight leading-none mt-1">
              {formatCurrency(total)}
            </p>
          </div>

          <div className="mb-4 p-3 rounded-xl bg-surface-container-low border border-outline-variant/40 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label
                htmlFor="pos-checkout-transaction-date"
                className="text-xs font-semibold text-on-surface"
              >
                Tanggal Pembukuan Nota
              </label>
              {transactionDate !== todayIso && (
                <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                  Nota Susulan
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id="pos-checkout-transaction-date"
                type="date"
                value={transactionDate}
                onChange={(e) => setTransactionDate(e.target.value || todayIso)}
                className="border border-outline-variant rounded-lg px-2.5 py-1 text-xs font-mono bg-surface text-on-surface focus:ring-2 focus:ring-primary"
              />
              {transactionDate !== todayIso && (
                <button
                  type="button"
                  onClick={() => setTransactionDate(todayIso)}
                  className="px-2 py-1 text-[11px] font-medium rounded-lg border border-outline-variant/60 bg-surface hover:bg-surface-container text-on-surface-variant"
                >
                  Hari Ini
                </button>
              )}
            </div>
          </div>

          {!isNonMember && (selectedMember || effectiveMemberId) ? (
            <div className="bg-blue-50/80 border-2 border-blue-200 rounded-xl p-3.5 mb-4 flex items-center justify-between shadow-xs">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-full bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold uppercase tracking-wider text-blue-700">
                    Transaksi Atas Nama Anggota:
                  </div>
                  <div className="text-base sm:text-lg font-bold text-slate-900 leading-tight truncate">
                    {selectedMember?.nama || selectedMember?.name || 'Anggota Koperasi'}
                  </div>
                  <div className="text-xs font-medium text-slate-600 font-mono">
                    NRP / ID: {selectedMember?.nrp || selectedMember?.member_number || selectedMember?.id || effectiveMemberId}
                  </div>
                </div>
              </div>
              <span className="shrink-0 ml-2 px-3 py-1 text-xs font-semibold rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-xs">
                Anggota Koperasi
              </span>
            </div>
          ) : isNonMember ? (
            <div className="bg-slate-100 border-2 border-slate-300 text-slate-800 rounded-xl p-3.5 mb-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-full bg-slate-500 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <User className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Identitas Pembeli:
                  </div>
                  <div className="text-base sm:text-lg font-bold text-slate-900 leading-tight">
                    Transaksi Non-Anggota (Pelanggan Umum)
                  </div>
                </div>
              </div>
              <span className="shrink-0 ml-2 px-3 py-1 text-xs font-semibold rounded-full bg-slate-200 text-slate-700 border border-slate-300 shadow-xs">
                Umum
              </span>
            </div>
          ) : null}

          {!isNonMember && effectiveMemberId ? (
            <MemberCreditBadge
              memberId={effectiveMemberId}
              initialFinancials={financials}
              referenceDate={effectiveTxDate}
              onFinancialsLoaded={handleFinancialsLoaded}
            />
          ) : (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3.5 flex items-start gap-3 mt-2">
              <span className="material-symbols-outlined text-amber-500 text-[22px] shrink-0 mt-0.5">info</span>
              <div className="text-left">
                <div className="flex items-center gap-2 mb-1">
                  <span className="font-bold text-on-surface text-sm">Pembeli Non-Anggota / Umum</span>
                  <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30 uppercase tracking-wider">
                    Khusus Tunai
                  </span>
                </div>
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  Non-anggota tidak memiliki saldo simpanan belanja atau fasilitas bon toko koperasi. Semua transaksi diselesaikan secara tunai.
                </p>
              </div>
            </div>
          )}

          <div className="space-y-4 mt-6">
            {/* Input Simpanan */}
            <div className={isNonMember ? 'opacity-60' : ''}>
              <div className="flex justify-between items-center text-sm font-semibold text-on-surface mb-1.5">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span>Potong Simpanan Belanja</span>
                  {isNonMember && (
                    <span className="text-[10px] bg-surface-variant text-on-surface-variant px-1.5 py-0.5 rounded font-medium border border-outline-variant/40">
                      Khusus Anggota
                    </span>
                  )}
                  {financials && !isNonMember && (
                    <span className="text-xs font-mono font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      Saldo Tersedia: Rp {Number(financials.belanjaBalance || 0).toLocaleString('id-ID')}
                    </span>
                  )}
                </div>
                {!isNonMember && financials && financials.belanjaBalance > 0 && (
                  <button
                    type="button"
                    onClick={() => handleDepositChange(Math.min(availableShoppingBalance, total))}
                    className="text-primary hover:underline text-xs"
                  >
                    Gunakan Maksimal
                  </button>
                )}
              </div>
              <input
                type="number"
                disabled={isNonMember || !financials || financials.belanjaBalance <= 0}
                readOnly={isNonMember}
                value={isNonMember ? 0 : paidDeposit}
                onChange={(e) => {
                  if (isNonMember) return;
                  handleDepositChange(Number(e.target.value));
                }}
                placeholder="Rp 0"
                className={`w-full border rounded-lg p-2.5 text-lg font-mono focus:ring-2 focus:ring-primary ${
                  isNonMember || !financials || financials.belanjaBalance <= 0
                    ? 'bg-surface-container-high/50 border-outline-variant/40 text-on-surface-variant/60 cursor-not-allowed select-none'
                    : 'border-outline-variant bg-surface'
                }`}
              />
              {isNonMember ? (
                <p className="text-[11px] text-on-surface-variant/70 mt-1 italic">
                  * Tidak tersedia untuk Non-Anggota
                </p>
              ) : !financials || financials.belanjaBalance <= 0 ? (
                <p className="text-[11px] text-on-surface-variant/70 mt-1 italic">
                  * Saldo simpanan belanja Rp 0 atau belum tersedia
                </p>
              ) : null}
            </div>

            {/* Input Bon */}
            <div className={isNonMember ? 'opacity-60' : ''}>
              <div className="flex justify-between items-center text-sm font-semibold text-on-surface mb-1.5">
                <div className="flex items-center gap-1.5">
                  <span>Catat Bon Toko (Potong Gaji)</span>
                  {isNonMember && (
                    <span className="text-[10px] bg-surface-variant text-on-surface-variant px-1.5 py-0.5 rounded font-medium border border-outline-variant/40">
                      Khusus Anggota
                    </span>
                  )}
                </div>
              </div>
              <input
                type="number"
                disabled={isNonMember}
                readOnly={isNonMember}
                value={isNonMember ? 0 : paidCredit}
                onChange={(e) => !isNonMember && handleBonChange(Number(e.target.value))}
                placeholder="Rp 0"
                className={`w-full border rounded-lg p-2.5 text-lg font-mono focus:ring-2 focus:ring-primary ${
                  isNonMember
                    ? 'bg-surface-container-high/50 border-outline-variant/40 text-on-surface-variant/60 cursor-not-allowed select-none'
                    : financials && creditAmount > financials.remainingCreditLimit
                      ? 'border-error text-error bg-error/10'
                      : 'border-outline-variant bg-surface'
                }`}
              />
              {isNonMember && (
                <p className="text-[11px] text-on-surface-variant/70 mt-1 italic">
                  * Tidak tersedia untuk Non-Anggota
                </p>
              )}

              {/* Kartu Ringkasan Piutang Bon Toko (Mesin 3) + Input Manual due_date */}
              {!isNonMember && creditAmount > 0 && (
                <div className="mt-3 p-3.5 bg-amber-50/80 border border-amber-200 rounded-xl space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wide text-amber-950">
                      Ringkasan Piutang Bon Toko (Mesin 3)
                    </span>
                    {isExistingBonOverdue ? (
                      <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-600 text-white uppercase tracking-wider">
                        TERLAMBAT / OVERDUE
                      </span>
                    ) : isPreviousBonDueSoon ? (
                      <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-500 text-white uppercase tracking-wider">
                        {previousDueDaysRemaining === 0
                          ? 'Jatuh Tempo Hari Ini'
                          : `Jatuh Tempo ${previousDueDaysRemaining} Hari`}
                      </span>
                    ) : null}
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between items-center text-amber-900">
                      <span>Sisa Bon Sebelumnya:</span>
                      <span className="font-bold font-mono text-amber-950">
                        {formatCurrency(accumulation.previousDebt)}
                      </span>
                    </div>

                    {(accumulation.previousDebt > 0 || resolvedPreviousDueDate) && (
                      <div className="flex justify-between items-center text-amber-900">
                        <span>Batas Waktu Sebelumnya:</span>
                        <span
                          className={`font-bold font-mono ${
                            isExistingBonOverdue ? 'text-rose-700' : 'text-amber-950'
                          }`}
                        >
                          {resolvedPreviousDueDate || '-'}
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between items-center text-amber-900">
                      <span>Tambahan Bon Nota Ini:</span>
                      <span className="font-bold font-mono text-amber-950">
                        {formatCurrency(accumulation.newCredit)}
                      </span>
                    </div>

                    <div className="pt-1.5 border-t border-amber-300/70 flex justify-between items-center text-amber-950 font-bold">
                      <span>Total Akumulasi Bon Baru:</span>
                      <span className="font-mono text-sm">
                        {formatCurrency(accumulation.consolidatedTotal)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-amber-200/80 space-y-1.5">
                    <label
                      htmlFor="pos-credit-due-date"
                      className="block text-xs font-semibold text-amber-950"
                    >
                      Batas Waktu Pelunasan (due_date) <span className="text-rose-600">*</span>
                    </label>
                    <input
                      id="pos-credit-due-date"
                      type="date"
                      required
                      value={creditDueDate}
                      onChange={(e) => {
                        setCreditDueDate(e.target.value);
                        onClearOverdueServerError?.();
                      }}
                      className={`w-full px-2.5 py-1.5 text-sm font-mono rounded-lg border bg-white text-slate-900 focus:ring-2 ${
                        isCreditDueDateValid
                          ? 'border-amber-300 focus:ring-amber-500'
                          : 'border-rose-400 focus:ring-rose-500'
                      }`}
                    />
                    {!isCreditDueDateValid ? (
                      <p className="text-[11px] font-medium text-rose-700">
                        {creditDueDate.trim()
                          ? 'Format batas waktu pelunasan tidak valid (gunakan YYYY-MM-DD).'
                          : 'Wajib diisi manual oleh kasir (tidak ada tanggal bawaan otomatis).'}
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-800">
                        Janji pelunasan baru akan memperbarui batas waktu siklus Bon Toko aktif.
                      </p>
                    )}
                  </div>

                  {/* Banner Merah Overdue & Form Persetujuan Admin (React Murni) */}
                  {needsOverdueOverride && (
                    <div className="mt-2 p-3.5 bg-rose-50 border-2 border-rose-400 rounded-xl space-y-3 text-rose-950">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <div className="text-xs font-extrabold uppercase tracking-wide text-rose-800">
                            Peringatan Overdue — Diperlukan Persetujuan Admin
                          </div>
                          <p className="text-xs text-rose-900 leading-relaxed">
                            Bon Toko aktif sebesar{' '}
                            <strong className="font-mono">
                              {formatCurrency(accumulation.previousDebt)}
                            </strong>{' '}
                            telah melewati batas waktu{' '}
                            <strong className="font-mono">
                              {resolvedPreviousDueDate || '-'}
                            </strong>
                            . Penambahan bon baru wajib disertai alasan dan otorisasi Admin.
                          </p>
                        </div>
                      </div>

                      {overdueServerError?.message && (
                        <div className="p-2.5 rounded-lg bg-rose-100 border border-rose-300 text-xs font-semibold text-rose-900">
                          {overdueServerError.message}
                        </div>
                      )}

                      {isCallerAdmin ? (
                        <div className="space-y-2 pt-1 border-t border-rose-200">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                            <ShieldCheck className="w-4 h-4 text-rose-600" />
                            <span>Persetujuan Admin Aktif (tanpa ganti sesi)</span>
                          </div>
                          <div>
                            <label
                              htmlFor="pos-overdue-reason"
                              className="block text-xs font-semibold text-rose-950 mb-1"
                            >
                              Alasan Persetujuan Overdue (wajib){' '}
                              <span className="text-rose-600">*</span>
                            </label>
                            <input
                              id="pos-overdue-reason"
                              type="text"
                              required
                              value={overrideReason}
                              onChange={(e) => {
                                setOverrideReason(e.target.value);
                                onClearOverdueServerError?.();
                              }}
                              placeholder="Contoh: Disetujui Admin, dipotong gaji periode berikutnya"
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-rose-300 bg-white text-slate-900 focus:ring-2 focus:ring-rose-500"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-2.5 pt-1 border-t border-rose-200">
                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-800">
                            <ShieldCheck className="w-4 h-4 text-rose-600" />
                            <span>
                              Otorisasi Admin di Tempat (sesi kasir tetap aktif)
                            </span>
                          </div>
                          <div>
                            <label
                              htmlFor="pos-admin-override-email"
                              className="block text-xs font-semibold text-rose-950 mb-1"
                            >
                              Email Admin <span className="text-rose-600">*</span>
                            </label>
                            <input
                              id="pos-admin-override-email"
                              type="email"
                              required
                              autoComplete="off"
                              value={adminOverrideEmail}
                              onChange={(e) => {
                                setAdminOverrideEmail(e.target.value);
                                onClearOverdueServerError?.();
                              }}
                              placeholder="admin@koperasi.id"
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-rose-300 bg-white text-slate-900 focus:ring-2 focus:ring-rose-500"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="pos-admin-override-password"
                              className="block text-xs font-semibold text-rose-950 mb-1"
                            >
                              Password Admin <span className="text-rose-600">*</span>
                            </label>
                            <input
                              id="pos-admin-override-password"
                              type="password"
                              required
                              autoComplete="new-password"
                              value={adminOverridePassword}
                              onChange={(e) => {
                                setAdminOverridePassword(e.target.value);
                                onClearOverdueServerError?.();
                              }}
                              placeholder="Masukkan password Admin"
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-rose-300 bg-white text-slate-900 focus:ring-2 focus:ring-rose-500"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="pos-overdue-reason"
                              className="block text-xs font-semibold text-rose-950 mb-1"
                            >
                              Alasan Persetujuan Overdue <span className="text-rose-600">*</span>
                            </label>
                            <input
                              id="pos-overdue-reason"
                              type="text"
                              required
                              value={overrideReason}
                              onChange={(e) => {
                                setOverrideReason(e.target.value);
                                onClearOverdueServerError?.();
                              }}
                              placeholder="Contoh: Disetujui Admin karena kebutuhan mendesak"
                              className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-rose-300 bg-white text-slate-900 focus:ring-2 focus:ring-rose-500"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Input Tunai */}
            <div>
              <div className="flex justify-between items-center text-sm font-semibold text-on-surface mb-1.5">
                <span>Tunai Diterima</span>
                {isNonMember && (
                  <span className="text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 rounded font-bold border border-emerald-500/20">
                    Wajib Tunai
                  </span>
                )}
              </div>
              <input
                ref={cashInputRef}
                type="number"
                value={paidCash}
                onChange={(e) => handleCashChange(Number(e.target.value))}
                placeholder="Rp 0"
                className="w-full border border-outline-variant rounded-lg p-2.5 text-lg font-mono focus:ring-2 focus:ring-primary bg-surface"
              />
              <div className="flex gap-2 mt-2 overflow-x-auto pb-1 custom-scrollbar">
                {[total, 50000, 100000, 200000]
                  .filter((amt, idx, arr) => arr.indexOf(amt) === idx)
                  .map((amt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleQuickCash(amt)}
                      className={`whitespace-nowrap px-3 py-1.5 rounded text-sm font-medium transition-colors border ${
                        amt === total
                          ? 'bg-primary/10 text-primary border-primary/30 font-bold hover:bg-primary/20'
                          : 'bg-surface-container border-outline-variant/30 text-on-surface hover:bg-surface-container-high'
                      }`}
                    >
                      {amt === total ? `Uang Pas (${formatCurrency(amt)})` : formatCurrency(amt)}
                    </button>
                  ))}
              </div>
            </div>
          </div>

          <div className="mt-6 p-4 rounded-xl bg-surface-container-low border border-outline-variant/30">
            <div className="flex justify-between items-center text-sm mb-1 text-on-surface-variant">
              <span>Total Dibayar:</span>
              <span className="font-semibold text-on-surface">{formatCurrency(totalPaid)}</span>
            </div>
            {remaining > 0 ? (
              <div className="flex justify-between items-center mt-2 pt-2 border-t border-outline-variant/30 text-error">
                <span className="font-bold">Kurang:</span>
                <span className="font-bold text-lg">{formatCurrency(remaining)}</span>
              </div>
            ) : (
              <div className="flex justify-between items-center mt-2 pt-2 border-t border-outline-variant/30 text-emerald-600">
                <span className="font-bold">Kembalian:</span>
                <span className="font-bold text-lg">{formatCurrency(change)}</span>
              </div>
            )}
          </div>

          {error && (
            <div className="mt-4 p-3 bg-error-container text-on-error-container rounded-lg text-sm flex items-start gap-2">
              <span className="material-symbols-outlined text-[18px]">error</span>
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="p-4 bg-surface border-t border-outline-variant/30 flex gap-3 shrink-0">
          <button
            type="button"
            className="flex-1 py-3 bg-surface-container hover:bg-surface-container-high text-on-surface rounded-xl font-label-lg transition-colors border border-outline-variant/50"
            onClick={onClose}
          >
            Batal
          </button>
          <button
            type="button"
            disabled={!!error || remaining > 0 || isSubmitting}
            className="flex-[2] py-3 bg-primary text-on-primary rounded-xl font-label-lg flex items-center justify-center gap-2 hover:bg-primary/90 transition-colors disabled:opacity-50 shadow-sm"
            onClick={handleConfirm}
          >
            <span className="material-symbols-outlined text-[20px]">check_circle</span>
            <span>{isSubmitting ? 'Memproses...' : 'Konfirmasi & Cetak Struk'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
