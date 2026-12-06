import { apiFetch } from '../lib/apiClient';
import { getMemberFinancials } from './posCreditService';
import { getLocalActiveShift, getActiveShiftId, saveLocalActiveShift } from './cashierShiftService';
import { extractYearMonthFromDate } from '../utils/depositCashFlowFormat';
import { CheckoutResult } from '../types/pos';

export interface CheckoutPayload {
  memberId: string | null;
  memberNrp?: string | null;
  memberName?: string | null;
  cashierId: string | null;
  shiftId?: string | null;
  cart: any[];
  subtotal: number;
  discount: number;
  totalAmount: number;
  paidCash: number;
  paidDeposit: number;
  paidCredit: number;
  paymentScheme: string; // 'cash' | 'split' | 'store_credit'
  storeCreditTenor?: number;
  transactionDate?: string | null;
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

export const processCheckout = async (payload: CheckoutPayload): Promise<CheckoutResult> => {
  try {
    // Non-member cash-only validation
    if (!payload.memberId && (payload.paidDeposit > 0 || payload.paidCredit > 0)) {
      return {
        success: false,
        error: 'Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.',
      };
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

    const res = await apiFetch<{
      success: boolean;
      sale_id?: string;
      saleId?: string;
      sale_number?: string;
      saleNumber?: string;
      paid_cash?: number;
      shift_id?: string | null;
    }>('/api/pos/checkout', {
      method: 'POST',
      body: JSON.stringify({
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
        store_credit_tenor: payload.storeCreditTenor,
        transaction_date: effectiveTxDate,
        items: (payload.cart || []).map((item) => ({
          product_id: item.id ?? item.product_id,
          product_name: item.name || item.product_name || 'Produk',
          qty: item.qty ?? item.quantity,
          price: item.price ?? item.unit_price,
        })),
      }),
    });

    const resolvedSaleId = res.sale_id || res.saleId || '';
    const resolvedSaleNumber = res.sale_number || res.saleNumber || '';
    const settledShiftId = res.shift_id ?? effectiveShiftId;
    const settledCash = Number(res.paid_cash ?? effectivePaidCash);

    if (settledCash > 0 && settledShiftId && resolvedSaleId) {
      syncLocalActiveShiftCashSales(settledShiftId, settledCash);
    }

    return {
      success: true,
      saleId: resolvedSaleId,
      saleNumber: resolvedSaleNumber,
    };
  } catch (error: any) {
    console.error('Checkout error:', error);
    return { success: false, error: error?.message || 'Gagal memproses transaksi kasir.' };
  }
};
