import { apiFetch, ApiError } from '../lib/apiClient';
import { getMemberFinancials } from './posCreditService';
import { getLocalActiveShift, getActiveShiftId, saveLocalActiveShift } from './cashierShiftService';
import { extractYearMonthFromDate } from '../utils/depositCashFlowFormat';
import { patchCachedMasterData } from '../utils/masterSyncCache';
import { patchRetailCacheAfterCheckout } from '../utils/retailReportCache';
import {
  applyPosBelanjaSpend,
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  type DepositEngineState,
} from '../shared/engines/depositSummaryEngine';
import type { MemberDeposit } from './depositManagementService';
import {
  normalizeFlexibleCreditRecord,
  patchFlexibleCreditCacheAfterPosCheckout,
  type FlexibleCreditAdminOverrideAuth,
  type FlexibleCreditOverdueOverride,
  type FlexibleCreditRecord,
} from './flexibleCreditService';
import type { CheckoutResult } from '../types/pos';

export interface CheckoutPayload {
  memberId: string | null;
  memberNrp?: string | null;
  memberName?: string | null;
  cashierId: string | null;
  cashierName?: string | null;
  shiftId?: string | null;
  cart: any[];
  subtotal: number;
  discount: number;
  totalAmount: number;
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  paymentScheme: string; // 'cash' | 'split' | 'store_credit'
  creditDueDate?: string | null;
  overdueOverride?: FlexibleCreditOverdueOverride | null;
  adminOverrideAuth?: FlexibleCreditAdminOverrideAuth | null;
  /** @deprecated Tidak lagi dikirim sebagai penjadwal; gunakan `creditDueDate` */
  storeCreditTenor?: number;
  transactionDate?: string | null;
}

export interface PosCheckoutOverdueDetails {
  remainingBalance: number;
  dueDate: string;
}

export interface PosCheckoutResult extends CheckoutResult {
  requiresOverdueOverride?: boolean;
  errorCode?: string;
  overdueDetails?: PosCheckoutOverdueDetails;
  flexibleCredit?: FlexibleCreditRecord;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeValidYmd(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

function getLocalTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolvePosTransactionDate(raw?: string | null): {
  txDate: string;
  periodYear: number;
  periodMonth: number;
} {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  const txDate = match ? match[1] : getLocalTodayYmd();
  const ym = extractYearMonthFromDate(txDate);
  const now = new Date();
  return {
    txDate,
    periodYear: ym?.year ?? now.getFullYear(),
    periodMonth: ym?.month ?? (now.getMonth() + 1),
  };
}

function syncLocalActiveShiftCashSales(shiftId: string, addedCash: number): void {
  if (!shiftId || !Number.isFinite(addedCash) || addedCash <= 0) return;

  try {
    const localShift = getLocalActiveShift();
    if (localShift && localShift.id === shiftId && String(localShift.status || '').toLowerCase() === 'open') {
      const nextCashSales = Number(localShift.cash_sales || 0) + addedCash;
      saveLocalActiveShift({
        ...localShift,
        cash_sales: nextCashSales,
        expected_cash: Number(localShift.initial_cash || 0) + nextCashSales,
      });
    }
  } catch {
    // ignore local cache update failures
  }
}

function buildUpdatedBelanjaAccount(
  acc: MemberDeposit,
  spentAmount: number,
  periodKey: string,
  yearKey: string,
  saleRef?: string
): MemberDeposit {
  const resolvedCode = String(acc.deposit_type_code || acc.deposit_types?.code || '')
    .trim()
    .toUpperCase();
  const currentBalance = Math.max(0, Math.trunc(Number(acc.balance ?? 0)) || 0);
  const currentTotalIn = Math.max(0, Math.trunc(Number(acc.total_in_all_time ?? 0)) || 0);
  const currentTotalOut = Math.max(0, Math.trunc(Number(acc.total_out_all_time ?? 0)) || 0);
  const parsedMonthly =
    acc.monthly_summary && Object.keys(acc.monthly_summary).length > 0
      ? parseDepositSummaryJson(acc.monthly_summary)
      : parseDepositSummaryJson(acc.monthly_summary_json);
  const parsedYearly =
    acc.yearly_summary && Object.keys(acc.yearly_summary).length > 0
      ? parseDepositYearlySummaryJson(acc.yearly_summary)
      : parseDepositYearlySummaryJson(acc.yearly_summary_json);

  const expectedBalance = Math.max(0, currentBalance - spentAmount);
  const expectedTotalOut = currentTotalOut + spentAmount;

  if (currentBalance >= spentAmount) {
    try {
      const engineState: DepositEngineState = {
        id: acc.id,
        member_id: acc.member_id,
        deposit_type_code: resolvedCode || 'BELANJA',
        usage_mode: 'KHUSUS_BELANJA_POS',
        balance: currentBalance,
        total_in_all_time: currentTotalIn,
        total_out_all_time: currentTotalOut,
        last_paid_period: acc.last_paid_period ?? null,
        custom_monthly_rate:
          acc.custom_monthly_rate === null || acc.custom_monthly_rate === undefined
            ? null
            : Math.trunc(Number(acc.custom_monthly_rate)) || 0,
        status: 'ACTIVE',
        monthly_summary: parsedMonthly,
        yearly_summary: parsedYearly,
      };

      const nextState = applyPosBelanjaSpend(engineState, spentAmount, periodKey, saleRef);

      // Reconcile balance & yearly end_bal when local cache held partial/empty monthly_summary
      if (nextState.balance !== expectedBalance) {
        const nextMonthly = { ...nextState.monthly_summary };
        const curMonthBucket = nextMonthly[periodKey];
        if (curMonthBucket) {
          nextMonthly[periodKey] = {
            ...curMonthBucket,
            end_bal: expectedBalance,
          };
        }
        const prevYearBucket = parsedYearly[yearKey] ?? {
          in: 0,
          out: 0,
          end_bal: currentBalance,
          paid_months: 0,
        };
        const nextYearly = {
          ...parsedYearly,
          [yearKey]: {
            ...prevYearBucket,
            out: prevYearBucket.out + spentAmount,
            end_bal: expectedBalance,
            paid_months:
              nextState.yearly_summary[yearKey]?.paid_months ?? prevYearBucket.paid_months,
          },
        };

        return {
          ...acc,
          balance: expectedBalance,
          total_out_all_time: expectedTotalOut,
          monthly_summary: nextMonthly,
          yearly_summary: nextYearly,
          monthly_summary_json: JSON.stringify(nextMonthly),
          yearly_summary_json: JSON.stringify(nextYearly),
        };
      }

      return {
        ...acc,
        balance: nextState.balance,
        total_in_all_time: nextState.total_in_all_time,
        total_out_all_time: Math.max(nextState.total_out_all_time, expectedTotalOut),
        last_paid_period: nextState.last_paid_period,
        monthly_summary: nextState.monthly_summary,
        yearly_summary: nextState.yearly_summary,
        monthly_summary_json: JSON.stringify(nextState.monthly_summary),
        yearly_summary_json: JSON.stringify(nextState.yearly_summary),
      };
    } catch {
      // Fallback to direct decrement below
    }
  }

  const prevMonthBucket = parsedMonthly[periodKey] ?? {
    in: 0,
    out: 0,
    end_bal: currentBalance,
    paid: false,
  };
  const nextRefs = prevMonthBucket.refs ? [...prevMonthBucket.refs] : [];
  if (saleRef) {
    nextRefs.push(saleRef);
  }
  const nextMonthly = {
    ...parsedMonthly,
    [periodKey]: {
      in: prevMonthBucket.in,
      out: prevMonthBucket.out + spentAmount,
      end_bal: expectedBalance,
      paid: prevMonthBucket.paid,
      ...(nextRefs.length > 0 ? { refs: nextRefs } : {}),
    },
  };
  const prevYearBucket = parsedYearly[yearKey] ?? {
    in: 0,
    out: 0,
    end_bal: currentBalance,
    paid_months: 0,
  };
  const nextYearly = {
    ...parsedYearly,
    [yearKey]: {
      ...prevYearBucket,
      out: prevYearBucket.out + spentAmount,
      end_bal: expectedBalance,
    },
  };

  return {
    ...acc,
    balance: expectedBalance,
    total_out_all_time: expectedTotalOut,
    monthly_summary: nextMonthly,
    yearly_summary: nextYearly,
    monthly_summary_json: JSON.stringify(nextMonthly),
    yearly_summary_json: JSON.stringify(nextYearly),
  };
}

async function patchMemberBelanjaCacheAfterCheckout(params: {
  memberId: string;
  paidDeposit: number;
  transactionDate?: string | null;
  saleRef?: string;
}): Promise<void> {
  const spentAmount = Math.trunc(Number(params.paidDeposit || 0));
  if (!params.memberId || spentAmount <= 0) return;

  const { periodYear, periodMonth } = resolvePosTransactionDate(params.transactionDate);
  const periodKey = `${periodYear}-${String(periodMonth).padStart(2, '0')}`;
  const yearKey = String(periodYear);

  try {
    // Preserve cached sync version (POS checkout does not bump server sync_versions)
    await patchCachedMasterData<MemberDeposit[]>('member_deposits', (cachedAccounts) => {
      if (!Array.isArray(cachedAccounts) || cachedAccounts.length === 0) {
        return cachedAccounts;
      }

      let patchedAny = false;
      const nextAccounts = cachedAccounts.map((acc) => {
        if (!acc || acc.member_id !== params.memberId) {
          return acc;
        }
        if (acc.is_terminated || String(acc.status || 'ACTIVE').toUpperCase() === 'CLOSED') {
          return acc;
        }

        const resolvedCode = String(acc.deposit_type_code || acc.deposit_types?.code || '')
          .trim()
          .toUpperCase();
        const resolvedUsageMode = inferDepositUsageMode(
          resolvedCode,
          acc.usage_mode ?? acc.deposit_types?.usage_mode ?? null
        );
        if (resolvedUsageMode !== 'KHUSUS_BELANJA_POS') {
          return acc;
        }

        patchedAny = true;
        return buildUpdatedBelanjaAccount(acc, spentAmount, periodKey, yearKey, params.saleRef);
      });

      return patchedAny ? nextAccounts : cachedAccounts;
    });
  } catch {
    // Non-throwing local cache patch after confirmed checkout
  }
}

export const processCheckout = async (
  payload: CheckoutPayload
): Promise<PosCheckoutResult> => {
  try {
    // Non-member cash-only validation
    if (!payload.memberId && (payload.paidDeposit > 0 || payload.paidCredit > 0)) {
      return {
        success: false,
        error: 'Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.',
      };
    }

    let normalizedCreditDueDate: string | null = null;
    if (payload.paidCredit > 0) {
      normalizedCreditDueDate = normalizeValidYmd(payload.creditDueDate);
      if (!normalizedCreditDueDate) {
        return {
          success: false,
          error: 'Batas waktu pelunasan (due_date) wajib diisi untuk pembayaran Bon Toko.',
        };
      }
    }

    // Client-side fast validation for deposit & credit scheme
    if ((payload.paidCredit > 0 || payload.paidDeposit > 0) && payload.memberId) {
      const financials = await getMemberFinancials(payload.memberId);
      if (payload.paidCredit > financials.remainingCreditLimit) {
        return { success: false, error: 'Credit amount exceeds remaining safe THP limit.' };
      }
      if (payload.paidDeposit > financials.belanjaBalance) {
        return { success: false, error: 'Deposit amount exceeds available Belanja balance.' };
      }
    } else if (payload.paidCredit > 0 && !payload.memberId) {
      return { success: false, error: 'Member is required for store credit.' };
    }

    let effectiveShiftId = payload.shiftId || null;
    if (!effectiveShiftId) {
      const activeShift = getLocalActiveShift();
      effectiveShiftId = activeShift?.id || null;
    }
    if (!effectiveShiftId) {
      effectiveShiftId = getActiveShiftId();
    }

    const nonCash = (payload.paidDeposit || 0) + (payload.paidCredit || 0);
    const change = Math.max(0, (payload.paidCash || 0) + nonCash - payload.totalAmount);
    const effectivePaidCash = Math.max(0, (payload.paidCash || 0) - change);

    const { txDate: effectiveTxDate } = resolvePosTransactionDate(payload.transactionDate);

    const requestBody: Record<string, unknown> = {
      member_id: payload.memberId,
      cashier_id: payload.cashierId,
      shift_id: effectiveShiftId,
      subtotal: payload.subtotal,
      discount: payload.discount,
      total_amount: payload.totalAmount,
      paid_cash: payload.paidCash || 0,
      paid_deposit: payload.paidDeposit || 0,
      paid_credit: payload.paidCredit || 0,
      payment_scheme: payload.paymentScheme,
      transaction_date: effectiveTxDate,
      items: (payload.cart || []).map((item) => ({
        product_id: item.id ?? item.product_id,
        product_name: item.name || item.product_name || 'Produk',
        qty: item.qty ?? item.quantity,
        price: item.price ?? item.unit_price,
      })),
    };

    if (payload.paidCredit > 0 && normalizedCreditDueDate) {
      requestBody.credit_due_date = normalizedCreditDueDate;
    }
    if (payload.overdueOverride) {
      requestBody.overdue_override = {
        approved: payload.overdueOverride.approved,
        reason: String(payload.overdueOverride.reason ?? '').trim(),
      };
    }
    if (payload.adminOverrideAuth) {
      requestBody.admin_override_auth = {
        email: String(payload.adminOverrideAuth.email ?? '').trim(),
        password: String(payload.adminOverrideAuth.password ?? ''),
        reason: String(payload.adminOverrideAuth.reason ?? '').trim(),
      };
    }

    const res = await apiFetch<{
      success: boolean;
      sale_id?: string;
      saleId?: string;
      sale_number?: string;
      saleNumber?: string;
      paid_cash?: number;
      shift_id?: string | null;
      created_at?: string | null;
      flexible_credit?: Record<string, unknown> | null;
    }>('/api/pos/checkout', {
      method: 'POST',
      body: JSON.stringify(requestBody),
    });

    const resolvedSaleId = res.sale_id || res.saleId || '';
    const resolvedSaleNumber = res.sale_number || res.saleNumber || '';
    const settledShiftId = res.shift_id ?? effectiveShiftId;
    const settledCash = Number(res.paid_cash ?? effectivePaidCash);

    if (settledCash > 0 && settledShiftId && resolvedSaleId) {
      syncLocalActiveShiftCashSales(settledShiftId, settledCash);
    }

    if (payload.paidDeposit > 0 && payload.memberId) {
      await patchMemberBelanjaCacheAfterCheckout({
        memberId: payload.memberId,
        paidDeposit: payload.paidDeposit,
        transactionDate: effectiveTxDate,
        saleRef: resolvedSaleNumber || resolvedSaleId || undefined,
      });
    }

    let patchedFlexibleCredit: FlexibleCreditRecord | undefined;
    if (payload.paidCredit > 0 && res.flexible_credit) {
      await patchFlexibleCreditCacheAfterPosCheckout(res.flexible_credit);
      patchedFlexibleCredit = normalizeFlexibleCreditRecord(res.flexible_credit);
    }

    if (resolvedSaleId) {
      const computedTotalCogs = (payload.cart || []).reduce((sum, item) => {
        const qty = Math.max(0, Number(item?.qty ?? item?.quantity ?? 0) || 0);
        const buyPrice = Math.max(0, Number(item?.buy_price ?? item?.buyPrice ?? 0) || 0);
        return sum + qty * buyPrice;
      }, 0);

      try {
        await patchRetailCacheAfterCheckout({
          saleId: resolvedSaleId,
          saleNumber: resolvedSaleNumber || resolvedSaleId,
          transactionDate: effectiveTxDate,
          cashierId: payload.cashierId,
          cashierName:
            payload.cashierName ??
            getLocalActiveShift()?.cashier_name ??
            'Kasir POS',
          memberId: payload.memberId,
          memberName: payload.memberName,
          memberNrp: payload.memberNrp,
          shiftId: settledShiftId,
          subtotal: payload.subtotal,
          discount: payload.discount,
          totalAmount: payload.totalAmount,
          paidCash: settledCash,
          paidDeposit: payload.paidDeposit || 0,
          paidCredit: payload.paidCredit || 0,
          paymentScheme: payload.paymentScheme,
          createdAt: res.created_at ?? new Date().toISOString(),
          totalCogs: computedTotalCogs,
          grossProfit: payload.totalAmount - computedTotalCogs,
        });
      } catch {
        // Non-throwing local retail report cache patch after confirmed checkout
      }
    }

    return {
      success: true,
      saleId: resolvedSaleId,
      saleNumber: resolvedSaleNumber,
      ...(patchedFlexibleCredit ? { flexibleCredit: patchedFlexibleCredit } : {}),
    };
  } catch (error: unknown) {
    console.error('Checkout error:', error);
    const errRecord = asPlainObject(error);
    const status =
      error instanceof ApiError
        ? error.status
        : typeof errRecord?.status === 'number'
          ? errRecord.status
          : 0;
    const data = asPlainObject(error instanceof ApiError ? error.data : errRecord?.data);
    const details = asPlainObject(data?.details) ?? data;
    const errorCode =
      (typeof data?.code === 'string' && data.code.trim()) ||
      (error instanceof ApiError && typeof error.code === 'string' && error.code.trim()) ||
      (typeof errRecord?.code === 'string' && errRecord.code.trim()) ||
      '';
    const message =
      (error instanceof Error && error.message) ||
      (typeof data?.error === 'string' && data.error.trim()) ||
      (typeof data?.message === 'string' && data.message.trim()) ||
      'Gagal memproses transaksi kasir.';

    if (
      (status === 409 || status === 403) &&
      errorCode === 'OVERDUE_ADMIN_APPROVAL_REQUIRED'
    ) {
      return {
        success: false,
        error: message,
        requiresOverdueOverride: true,
        errorCode: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
        overdueDetails: {
          remainingBalance: Math.max(
            0,
            Math.round(
              Number(
                details?.remaining_balance ??
                  details?.remainingBalance ??
                  data?.remaining_balance ??
                  0
              ) || 0
            )
          ),
          dueDate: String(details?.due_date ?? details?.dueDate ?? data?.due_date ?? ''),
        },
      };
    }

    if (status === 403 && errorCode === 'INVALID_ADMIN_OVERRIDE_CREDENTIALS') {
      const hasOverdueDetails =
        details?.due_date !== undefined ||
        details?.dueDate !== undefined ||
        details?.remaining_balance !== undefined ||
        details?.remainingBalance !== undefined;
      return {
        success: false,
        error: message,
        requiresOverdueOverride: true,
        errorCode: 'INVALID_ADMIN_OVERRIDE_CREDENTIALS',
        ...(hasOverdueDetails
          ? {
              overdueDetails: {
                remainingBalance: Math.max(
                  0,
                  Math.round(
                    Number(
                      details?.remaining_balance ??
                        details?.remainingBalance ??
                        data?.remaining_balance ??
                        0
                    ) || 0
                  )
                ),
                dueDate: String(
                  details?.due_date ?? details?.dueDate ?? data?.due_date ?? ''
                ),
              },
            }
          : {}),
      };
    }

    return { success: false, error: message };
  }
};
