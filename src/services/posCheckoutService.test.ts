import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { processCheckout, resolvePosTransactionDate } from './posCheckoutService';
import { apiFetch, ApiError } from '../lib/apiClient';
import * as cashierShiftService from './cashierShiftService';
import * as posCreditService from './posCreditService';
import * as masterSyncCache from '../utils/masterSyncCache';
import * as retailReportCache from '../utils/retailReportCache';
import { getDataOrigin } from '../utils/dataOrigin';
import type { MemberDeposit } from './depositManagementService';
import type { FlexibleCreditRecord } from './flexibleCreditService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    code?: string;
    data?: unknown;
    constructor(status: number, message: string, data?: unknown, code?: string) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code;
      this.data = data;
    }
  },
}));

describe('posCheckoutService (Cloudflare D1 /api/pos/checkout)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockReset();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  it('should call POST /api/pos/checkout with full payload on cash checkout and update local active shift cash sales', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      sale_id: 'sale-uuid-atomic-1',
      sale_number: 'POS2612-0001',
      paid_cash: 40000,
      shift_id: 'active-shift-123',
    });

    vi.spyOn(cashierShiftService, 'getLocalActiveShift').mockReturnValue({
      id: 'active-shift-123',
      cashier_id: 'cashier-1',
      shift_number: 'SHF-TEST',
      opened_at: new Date().toISOString(),
      initial_cash: 100000,
      cash_sales: 0,
      expected_cash: 100000,
      actual_cash: 0,
      difference: 0,
      status: 'open',
    });
    const saveShiftSpy = vi.spyOn(cashierShiftService, 'saveLocalActiveShift').mockImplementation(() => {});

    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Minyak Goreng', qty: 2, price: 20000, subtotal: 40000, buyPrice: 16000 }],
      subtotal: 40000,
      discount: 0,
      totalAmount: 40000,
      paidCash: 50000, // kembalian Rp 10.000, porsi kas riil = 40.000
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-atomic-1');
    expect(res.saleNumber).toBe('POS2612-0001');

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [url, options] = vi.mocked(apiFetch).mock.calls[0];
    expect(url).toBe('/api/pos/checkout');
    expect(options?.method).toBe('POST');
    const parsedBody = JSON.parse(String(options?.body));
    expect(parsedBody).toMatchObject({
      cashier_id: 'cashier-1',
      shift_id: 'active-shift-123',
      member_id: null,
      subtotal: 40000,
      discount: 0,
      total_amount: 40000,
      paid_cash: 50000,
      paid_deposit: 0,
      paid_credit: 0,
      payment_scheme: 'cash',
      items: [
        {
          product_id: 'prod-1',
          product_name: 'Minyak Goreng',
          qty: 2,
          price: 20000,
        },
      ],
    });
    expect(parsedBody.transaction_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    expect(saveShiftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'active-shift-123',
        cash_sales: 40000,
        expected_cash: 140000,
      })
    );
  });

  it('should call POST /api/pos/checkout for split payment (cash + deposit)', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 100000,
      remainingCreditLimit: 500000,
      thpSafetyThreshold: 1500000,
    });

    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      sale_id: 'sale-uuid-split-1',
      sale_number: 'POS2612-0002',
    });

    const payload = {
      memberId: 'member-uuid-1',
      cashierId: 'cashier-1',
      shiftId: 'shift-99',
      cart: [{ id: 'prod-1', name: 'Beras 5kg', qty: 1, price: 65000, subtotal: 65000 }],
      subtotal: 65000,
      discount: 0,
      totalAmount: 65000,
      paidCash: 15000,
      paidDeposit: 50000,
      paidCredit: 0,
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-split-1');
    expect(res.saleNumber).toBe('POS2612-0002');
    const [url, options] = vi.mocked(apiFetch).mock.calls[0];
    expect(url).toBe('/api/pos/checkout');
    expect(options?.method).toBe('POST');
    expect(JSON.parse(String(options?.body))).toMatchObject({
      member_id: 'member-uuid-1',
      shift_id: 'shift-99',
      total_amount: 65000,
      paid_cash: 15000,
      paid_deposit: 50000,
      paid_credit: 0,
      payment_scheme: 'split',
    });
  });

  it('should reject checkout if non-member attempts to pay with deposit', async () => {
    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Barang 1', qty: 1, price: 10000 }],
      subtotal: 10000,
      discount: 0,
      totalAmount: 10000,
      paidCash: 5000,
      paidDeposit: 5000,
      paidCredit: 0,
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('should reject checkout if non-member attempts to pay with credit/bon', async () => {
    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Barang 1', qty: 1, price: 10000 }],
      subtotal: 10000,
      discount: 0,
      totalAmount: 10000,
      paidCash: 0,
      paidDeposit: 0,
      paidCredit: 10000,
      paymentScheme: 'store_credit',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('should fail checkout if member credit exceeds remaining safe THP limit', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 100000,
      remainingCreditLimit: 20000, // limit hanya 20.000
      thpSafetyThreshold: 1500000,
    });

    const payload = {
      memberId: 'member-1',
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Barang Mahal', qty: 1, price: 50000 }],
      subtotal: 50000,
      discount: 0,
      totalAmount: 50000,
      paidCash: 0,
      paidDeposit: 0,
      paidCredit: 50000, // butuh kredit 50.000 > 20.000
      creditDueDate: '2026-12-31',
      paymentScheme: 'store_credit',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Credit amount exceeds remaining safe THP limit.');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('should fail checkout if member deposit exceeds available Belanja balance', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 10000,
      remainingCreditLimit: 500000,
      thpSafetyThreshold: 1500000,
    });

    const payload = {
      memberId: 'member-1',
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Barang 1', qty: 1, price: 50000 }],
      subtotal: 50000,
      discount: 0,
      totalAmount: 50000,
      paidCash: 0,
      paidDeposit: 50000,
      paidCredit: 0,
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Deposit amount exceeds available Belanja balance.');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('should fail checkout and propagate error if /api/pos/checkout returns HTTP error (e.g. insufficient stock)', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(
      new ApiError(400, 'Stok produk "Beras 5kg" tidak mencukupi (Tersedia: 2, Dibutuhkan: 5).')
    );

    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Beras 5kg', qty: 5, price: 65000 }],
      subtotal: 325000,
      discount: 0,
      totalAmount: 325000,
      paidCash: 325000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Stok produk "Beras 5kg" tidak mencukupi (Tersedia: 2, Dibutuhkan: 5).');
  });

  it('should propagate insufficient Belanja balance error returned by /api/pos/checkout', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 60000,
      remainingCreditLimit: 500000,
      thpSafetyThreshold: 1500000,
    });

    vi.mocked(apiFetch).mockRejectedValueOnce(
      new ApiError(400, 'Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp 10.000, Dibutuhkan: Rp 50.000).')
    );

    const payload = {
      memberId: 'member-1',
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-1', name: 'Barang 1', qty: 1, price: 50000 }],
      subtotal: 50000,
      discount: 0,
      totalAmount: 50000,
      paidCash: 0,
      paidDeposit: 50000,
      paidCredit: 0,
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp 10.000, Dibutuhkan: Rp 50.000).');
  });

  it('should fallback to getActiveShiftId() when shiftId is not passed in payload', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      saleId: 'sale-uuid-shift-storage',
      saleNumber: 'POS2612-0003',
    });

    vi.spyOn(cashierShiftService, 'getLocalActiveShift').mockReturnValue(null);
    vi.spyOn(cashierShiftService, 'getActiveShiftId').mockReturnValue('shift-from-storage-id');

    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      cart: [{ id: 'prod-2', name: 'Gula Pasir', qty: 1, price: 19000 }],
      subtotal: 19000,
      discount: 0,
      totalAmount: 19000,
      paidCash: 19000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-shift-storage');
    expect(res.saleNumber).toBe('POS2612-0003');
    const [, options] = vi.mocked(apiFetch).mock.calls[0];
    expect(JSON.parse(String(options?.body))).toMatchObject({
      shift_id: 'shift-from-storage-id',
    });
  });

  it('should persist exact 3-way split payment (deposit 2000 + credit 2000 + cash 2000) with payment_scheme split', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 10000,
      remainingCreditLimit: 50000,
      thpSafetyThreshold: 1500000,
    });

    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      sale_id: 'sale-uuid-3way-split',
      sale_number: 'POS2612-0004',
    });

    const payload = {
      memberId: 'member-uuid-1',
      cashierId: 'cashier-1',
      shiftId: 'shift-99',
      cart: [{ id: 'prod-1', name: 'Snack', qty: 1, price: 6000, subtotal: 6000 }],
      subtotal: 6000,
      discount: 0,
      totalAmount: 6000,
      paidCash: 2000,
      paidDeposit: 2000,
      paidCredit: 2000,
      creditDueDate: '2026-12-31',
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    const [, options] = vi.mocked(apiFetch).mock.calls[0];
    expect(JSON.parse(String(options?.body))).toMatchObject({
      total_amount: 6000,
      paid_deposit: 2000,
      paid_credit: 2000,
      paid_cash: 2000,
      credit_due_date: '2026-12-31',
      payment_scheme: 'split',
    });
  });

  it('should deduct cash change before updating local shift cash_sales in split payment (deposit 2000 + cash 50000 on 6000 bill)', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
      belanjaBalance: 10000,
      remainingCreditLimit: 50000,
      thpSafetyThreshold: 1500000,
    });

    vi.spyOn(cashierShiftService, 'getLocalActiveShift').mockReturnValue({
      id: 'shift-99',
      cashier_id: 'cashier-1',
      shift_number: 'SHF-99',
      opened_at: new Date().toISOString(),
      initial_cash: 100000,
      cash_sales: 10000,
      expected_cash: 110000,
      actual_cash: 0,
      difference: 0,
      status: 'open',
    });
    const saveShiftSpy = vi.spyOn(cashierShiftService, 'saveLocalActiveShift').mockImplementation(() => {});

    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      sale_id: 'sale-uuid-split-change',
      sale_number: 'POS2612-0005',
    });

    const payload = {
      memberId: 'member-uuid-1',
      cashierId: 'cashier-1',
      shiftId: 'shift-99',
      cart: [{ id: 'prod-1', name: 'Snack', qty: 1, price: 6000, subtotal: 6000 }],
      subtotal: 6000,
      discount: 0,
      totalAmount: 6000,
      paidCash: 50000,
      paidDeposit: 2000,
      paidCredit: 0,
      paymentScheme: 'split',
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    // Kembalian = (50000 + 2000) - 6000 = 46000 -> effectivePaidCash = 4000
    expect(saveShiftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'shift-99',
        cash_sales: 14000,
        expected_cash: 114000,
      })
    );
  });

  describe('Store Credit (Mesin 3 BON_TOKO) & Transaction Date Integration', () => {
    it('rejects checkout client-side when paidCredit > 0 and creditDueDate is missing or invalid', async () => {
      const financialsSpy = vi.spyOn(posCreditService, 'getMemberFinancials');

      const missingRes = await processCheckout({
        memberId: 'member-atomic-credit',
        cashierId: 'cashier-10',
        cart: [{ id: 'prod-1', name: 'Barang Bon', qty: 1, price: 80000 }],
        subtotal: 80000,
        discount: 0,
        totalAmount: 80000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 80000,
        paymentScheme: 'store_credit',
        creditDueDate: '',
      });

      expect(missingRes.success).toBe(false);
      expect(missingRes.error).toContain('Batas waktu pelunasan (due_date) wajib diisi');

      const invalidDateRes = await processCheckout({
        memberId: 'member-atomic-credit',
        cashierId: 'cashier-10',
        cart: [{ id: 'prod-1', name: 'Barang Bon', qty: 1, price: 80000 }],
        subtotal: 80000,
        discount: 0,
        totalAmount: 80000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 80000,
        paymentScheme: 'store_credit',
        creditDueDate: '2026-02-30',
      });

      expect(invalidDateRes.success).toBe(false);
      expect(invalidDateRes.error).toContain('Batas waktu pelunasan (due_date) wajib diisi');
      expect(financialsSpy).not.toHaveBeenCalled();
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('forwards credit_due_date (and omits store_credit_tenor) to /api/pos/checkout for store_credit scheme', async () => {
      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 0,
        remainingCreditLimit: 1000000,
        thpSafetyThreshold: 1500000,
      });

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-uuid-atomic-credit',
        sale_number: 'POS2612-0006',
        flexible_credit: {
          id: 'fc-bon-1',
          member_id: 'member-atomic-credit',
          credit_type: 'BON_TOKO',
          opened_date: '2026-12-14',
          last_addition_date: '2026-12-14',
          due_date: '2027-01-15',
          total_principal_accumulated: 80000,
          total_paid: 0,
          remaining_balance: 80000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { date: '2026-12-14', period: '2026-12', amount: 80000, due_date: '2027-01-15', ref: 'POS2612-0006' },
          ]),
          installments_json: '[]',
        },
      });

      const payload = {
        memberId: 'member-atomic-credit',
        cashierId: 'cashier-10',
        cart: [{ id: 'prod-1', name: 'Barang Bon', qty: 1, price: 80000 }],
        subtotal: 80000,
        discount: 0,
        totalAmount: 80000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 80000,
        creditDueDate: '2027-01-15',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
      };

      const res = await processCheckout(payload);

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-uuid-atomic-credit');
      expect(res.flexibleCredit).toMatchObject({
        id: 'fc-bon-1',
        credit_type: 'BON_TOKO',
        due_date: '2027-01-15',
        remaining_balance: 80000,
      });
      const [url, options] = vi.mocked(apiFetch).mock.calls[0];
      expect(url).toBe('/api/pos/checkout');
      const sentBody = JSON.parse(String(options?.body));
      expect(sentBody).toMatchObject({
        member_id: 'member-atomic-credit',
        cashier_id: 'cashier-10',
        total_amount: 80000,
        paid_credit: 80000,
        credit_due_date: '2027-01-15',
        payment_scheme: 'store_credit',
      });
      expect(sentBody.store_credit_tenor).toBeUndefined();
    });

    it('returns requiresOverdueOverride and overdueDetails on 409 OVERDUE_ADMIN_APPROVAL_REQUIRED, then succeeds on retry with adminOverrideAuth', async () => {
      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValue({
        belanjaBalance: 0,
        remainingCreditLimit: 1000000,
        thpSafetyThreshold: 1500000,
      });

      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(
          409,
          'Bon Toko anggota sudah jatuh tempo. Memerlukan otorisasi Admin.',
          {
            code: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
            details: {
              remaining_balance: 150000,
              due_date: '2026-01-10',
            },
          },
          'OVERDUE_ADMIN_APPROVAL_REQUIRED'
        )
      );

      const firstAttempt = await processCheckout({
        memberId: 'member-overdue-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 50000 }],
        subtotal: 50000,
        discount: 0,
        totalAmount: 50000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 50000,
        creditDueDate: '2026-12-30',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
      });

      expect(firstAttempt).toEqual({
        success: false,
        error: 'Bon Toko anggota sudah jatuh tempo. Memerlukan otorisasi Admin.',
        requiresOverdueOverride: true,
        errorCode: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
        overdueDetails: {
          remainingBalance: 150000,
          dueDate: '2026-01-10',
        },
      });

      // Simulate wrong admin credentials (403)
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(
          403,
          'Kredensial Admin tidak valid.',
          {
            code: 'INVALID_ADMIN_OVERRIDE_CREDENTIALS',
            details: {
              remaining_balance: 150000,
              due_date: '2026-01-10',
            },
          },
          'INVALID_ADMIN_OVERRIDE_CREDENTIALS'
        )
      );

      const badAuthAttempt = await processCheckout({
        memberId: 'member-overdue-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 50000 }],
        subtotal: 50000,
        discount: 0,
        totalAmount: 50000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 50000,
        creditDueDate: '2026-12-30',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
        adminOverrideAuth: {
          email: 'admin@koperasi.id',
          password: 'wrong',
          reason: 'Kebutuhan mendesak',
        },
      });

      expect(badAuthAttempt).toEqual({
        success: false,
        error: 'Kredensial Admin tidak valid.',
        requiresOverdueOverride: true,
        errorCode: 'INVALID_ADMIN_OVERRIDE_CREDENTIALS',
        overdueDetails: {
          remainingBalance: 150000,
          dueDate: '2026-01-10',
        },
      });

      // Retry with valid adminOverrideAuth
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-overdue-ok',
        sale_number: 'POS2612-0099',
        flexible_credit: {
          id: 'fc-bon-overdue-1',
          member_id: 'member-overdue-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-01-01',
          last_addition_date: '2026-12-14',
          due_date: '2026-12-30',
          total_principal_accumulated: 200000,
          total_paid: 0,
          remaining_balance: 200000,
          addition_count: 2,
          installment_count: 0,
          status: 'ACTIVE',
        },
      });

      const retryRes = await processCheckout({
        memberId: 'member-overdue-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 50000 }],
        subtotal: 50000,
        discount: 0,
        totalAmount: 50000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 50000,
        creditDueDate: '2026-12-30',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
        adminOverrideAuth: {
          email: ' admin@koperasi.id ',
          password: 'secret-admin-pass',
          reason: ' Disetujui oleh pengurus ',
        },
      });

      expect(retryRes.success).toBe(true);
      expect(retryRes.saleNumber).toBe('POS2612-0099');
      expect(retryRes.flexibleCredit?.remaining_balance).toBe(200000);
      expect(retryRes.flexibleCredit?.due_date).toBe('2026-12-30');

      const [, retryOptions] = vi.mocked(apiFetch).mock.calls[2];
      expect(JSON.parse(String(retryOptions?.body))).toMatchObject({
        credit_due_date: '2026-12-30',
        admin_override_auth: {
          email: 'admin@koperasi.id',
          password: 'secret-admin-pass',
          reason: 'Disetujui oleh pengurus',
        },
      });
    });

    it('propagates backdated transactionDate (2026-01-31) to POST /api/pos/checkout', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-backdate-d1',
        sale_number: 'POS2601-0001',
      });

      const res = await processCheckout({
        memberId: null,
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Minyak', qty: 1, price: 25000 }],
        subtotal: 25000,
        discount: 0,
        totalAmount: 25000,
        paidCash: 25000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
        transactionDate: '2026-01-31',
      });

      expect(res.success).toBe(true);
      expect(res.saleNumber).toBe('POS2601-0001');
      const [, options] = vi.mocked(apiFetch).mock.calls[0];
      expect(JSON.parse(String(options?.body))).toMatchObject({
        transaction_date: '2026-01-31',
      });
    });

    it('resolvePosTransactionDate extracts YYYY-MM-DD and period year/month cleanly', () => {
      expect(resolvePosTransactionDate('2026-01-31T10:15:00.000Z')).toEqual({
        txDate: '2026-01-31',
        periodYear: 2026,
        periodMonth: 1,
      });

      const fallback = resolvePosTransactionDate(null);
      expect(fallback.txDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(fallback.periodYear).toBeGreaterThanOrEqual(2024);
      expect(fallback.periodMonth).toBeGreaterThanOrEqual(1);
      expect(fallback.periodMonth).toBeLessThanOrEqual(12);
    });
  });

  describe('In-place local member_deposits cache patch on paidDeposit > 0', () => {
    it('patches BELANJA account in place via patchCachedMasterData without version bump, network reload, or breaking paid: true when balance hits 0', async () => {
      const initialAccounts: MemberDeposit[] = [
        {
          id: 'md-wajib-1',
          member_id: 'member-belanja-1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          usage_mode: 'TIDAK_DITARIK',
          balance: 500000,
          total_in_all_time: 500000,
          total_out_all_time: 0,
          last_paid_period: '2026-12',
          status: 'ACTIVE',
          monthly_summary_json: JSON.stringify({
            '2026-12': { in: 500000, out: 0, end_bal: 500000, paid: true },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 500000, out: 0, end_bal: 500000, paid_months: 1 },
          }),
        },
        {
          id: 'md-belanja-1',
          member_id: 'member-belanja-1',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          usage_mode: 'KHUSUS_BELANJA_POS',
          balance: 100000,
          total_in_all_time: 100000,
          total_out_all_time: 0,
          last_paid_period: '2026-12',
          status: 'ACTIVE',
          monthly_summary_json: JSON.stringify({
            '2026-12': { in: 100000, out: 0, end_bal: 100000, paid: true },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 100000, out: 0, end_bal: 100000, paid_months: 1 },
          }),
        },
        {
          id: 'md-belanja-other',
          member_id: 'member-other',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          usage_mode: 'KHUSUS_BELANJA_POS',
          balance: 200000,
          total_in_all_time: 200000,
          total_out_all_time: 0,
          last_paid_period: '2026-12',
          status: 'ACTIVE',
          monthly_summary_json: JSON.stringify({
            '2026-12': { in: 200000, out: 0, end_bal: 200000, paid: true },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 200000, out: 0, end_bal: 200000, paid_months: 1 },
          }),
        },
      ];

      await masterSyncCache.loadSyncedMasterData<MemberDeposit[]>({
        tableName: 'member_deposits',
        prefetchedVersions: { versions: { member_deposits: 7 }, updatedAt: {} },
        fetcher: async () => initialAccounts,
      });

      const patchSpy = vi.spyOn(masterSyncCache, 'patchCachedMasterData');
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 100000,
        remainingCreditLimit: 500000,
        thpSafetyThreshold: 1500000,
      });

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-pos-belanja-full',
        sale_number: 'POS2612-0088',
      });

      const res = await processCheckout({
        memberId: 'member-belanja-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Beras', qty: 2, price: 50000 }],
        subtotal: 100000,
        discount: 0,
        totalAmount: 100000,
        paidCash: 0,
        paidDeposit: 100000,
        paidCredit: 0,
        paymentScheme: 'split',
        transactionDate: '2026-12-13',
      });

      expect(res.success).toBe(true);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(patchSpy).toHaveBeenCalledTimes(1);
      // Must NOT pass overrideVersion (3rd argument)
      expect(patchSpy.mock.calls[0]?.[0]).toBe('member_deposits');
      expect(patchSpy.mock.calls[0]?.[2]).toBeUndefined();

      const cachedAfter = await masterSyncCache.getCachedMasterWithinCooldown<MemberDeposit[]>(
        'member_deposits'
      );
      expect(cachedAfter?.version).toBe(7);
      const updatedBelanja = cachedAfter?.data.find((d) => d.id === 'md-belanja-1');
      expect(updatedBelanja?.balance).toBe(0);
      expect(updatedBelanja?.total_out_all_time).toBe(100000);
      expect(updatedBelanja?.monthly_summary?.['2026-12']).toEqual({
        in: 100000,
        out: 100000,
        end_bal: 0,
        paid: true,
        refs: ['POS2612-0088'],
      });
      expect(JSON.parse(String(updatedBelanja?.monthly_summary_json))['2026-12'].paid).toBe(true);
      expect(JSON.parse(String(updatedBelanja?.yearly_summary_json))['2026']).toEqual({
        in: 100000,
        out: 100000,
        end_bal: 0,
        paid_months: 1,
      });

      // Other accounts untouched
      expect(cachedAfter?.data.find((d) => d.id === 'md-wajib-1')?.balance).toBe(500000);
      expect(cachedAfter?.data.find((d) => d.id === 'md-belanja-other')?.balance).toBe(200000);
    });

    it('does not patch member_deposits cache on cash-only checkout (paidDeposit === 0)', async () => {
      const patchSpy = vi.spyOn(masterSyncCache, 'patchCachedMasterData');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-cash-only',
        sale_number: 'POS2612-0089',
      });

      const res = await processCheckout({
        memberId: 'member-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 15000 }],
        subtotal: 15000,
        discount: 0,
        totalAmount: 15000,
        paidCash: 15000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
      });

      expect(res.success).toBe(true);
      expect(patchSpy).not.toHaveBeenCalled();
    });

    it('keeps checkout successful when patchCachedMasterData rejects or cache is empty', async () => {
      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 80000,
        remainingCreditLimit: 500000,
        thpSafetyThreshold: 1500000,
      });
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-safe-patch',
        sale_number: 'POS2612-0090',
      });
      vi.spyOn(masterSyncCache, 'patchCachedMasterData').mockRejectedValueOnce(
        new Error('IDB readwrite error')
      );

      const res = await processCheckout({
        memberId: 'member-belanja-2',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Sabun', qty: 1, price: 20000 }],
        subtotal: 20000,
        discount: 0,
        totalAmount: 20000,
        paidCash: 0,
        paidDeposit: 20000,
        paidCredit: 0,
        paymentScheme: 'split',
      });

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-safe-patch');
    });

    it('patches BELANJA cache for partial spend on a new month without calling /api/sync/versions or bumping version', async () => {
      await masterSyncCache.loadSyncedMasterData<MemberDeposit[]>({
        tableName: 'member_deposits',
        prefetchedVersions: { versions: { member_deposits: 12 }, updatedAt: {} },
        fetcher: async () => [
          {
            id: 'md-belanja-partial',
            member_id: 'member-belanja-partial',
            deposit_type_id: 'dt-belanja',
            deposit_type_code: 'BELANJA',
            usage_mode: 'KHUSUS_BELANJA_POS',
            balance: 150000,
            total_in_all_time: 150000,
            total_out_all_time: 0,
            status: 'ACTIVE',
            monthly_summary_json: JSON.stringify({
              '2026-11': { in: 150000, out: 0, end_bal: 150000, paid: true },
            }),
          },
        ],
      });

      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 150000,
        remainingCreditLimit: 500000,
        thpSafetyThreshold: 1500000,
      });
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-partial-1',
        sale_number: 'POS2612-0091',
      });

      const res = await processCheckout({
        memberId: 'member-belanja-partial',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Minyak', qty: 1, price: 40000 }],
        subtotal: 40000,
        discount: 0,
        totalAmount: 40000,
        paidCash: 0,
        paidDeposit: 40000,
        paidCredit: 0,
        paymentScheme: 'split',
        transactionDate: '2026-12-14',
      });

      expect(res.success).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();

      const cachedAfter = await masterSyncCache.getCachedMasterWithinCooldown<MemberDeposit[]>(
        'member_deposits'
      );
      expect(cachedAfter?.version).toBe(12);
      const patched = cachedAfter?.data.find((d) => d.id === 'md-belanja-partial');
      expect(patched?.balance).toBe(110000);
      expect(patched?.total_out_all_time).toBe(40000);
      expect(patched?.monthly_summary?.['2026-12']).toMatchObject({
        out: 40000,
        end_bal: 110000,
        refs: ['POS2612-0091'],
      });
    });
  });

  describe('In-place local flexible_credits cache patch on paidCredit > 0', () => {
    it('patches flexible_credits cache in place via patchCachedMasterData on 201 checkout without calling /api/sync/versions or GET /api/flexible-credits', async () => {
      const initialFlexibleCredits: FlexibleCreditRecord[] = [
        {
          id: 'fc-bon-1',
          member_id: 'member-bon-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-12-01',
          last_addition_date: '2026-12-01',
          due_date: '2026-12-15',
          total_principal_accumulated: 100000,
          total_paid: 0,
          remaining_balance: 100000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions: [
            { date: '2026-12-01', period: '2026-12', amount: 100000, due_date: '2026-12-15', ref: 'POS2612-0010' },
          ],
          installments: [],
          monthly_summary: { '2026-12': { added: 100000, paid: 0, end_bal: 100000 } },
          yearly_summary: { '2026': { added: 100000, paid: 0, end_bal: 100000 } },
        },
        {
          id: 'fc-dana-other',
          member_id: 'member-bon-1',
          credit_type: 'DANA_TALANGAN',
          opened_date: '2026-11-20',
          last_addition_date: '2026-11-20',
          due_date: '2026-12-20',
          total_principal_accumulated: 250000,
          total_paid: 0,
          remaining_balance: 250000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions: [],
          installments: [],
          monthly_summary: {},
          yearly_summary: {},
        },
      ];

      await masterSyncCache.loadSyncedMasterData<FlexibleCreditRecord[]>({
        tableName: 'flexible_credits',
        prefetchedVersions: { versions: { flexible_credits: 15 }, updatedAt: {} },
        fetcher: async () => initialFlexibleCredits,
      });

      const patchSpy = vi.spyOn(masterSyncCache, 'patchCachedMasterData');
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 0,
        remainingCreditLimit: 900000,
        thpSafetyThreshold: 1500000,
      });

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-bon-201',
        sale_number: 'POS2612-0101',
        flexible_credit: {
          id: 'fc-bon-1',
          member_id: 'member-bon-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-12-01',
          last_addition_date: '2026-12-14',
          due_date: '2026-12-30',
          total_principal_accumulated: 175000,
          total_paid: 0,
          remaining_balance: 175000,
          addition_count: 2,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify([
            { date: '2026-12-01', period: '2026-12', amount: 100000, due_date: '2026-12-15', ref: 'POS2612-0010' },
            { date: '2026-12-14', period: '2026-12', amount: 75000, due_date: '2026-12-30', ref: 'POS2612-0101' },
          ]),
          installments_json: '[]',
          monthly_summary_json: JSON.stringify({
            '2026-12': { added: 175000, paid: 0, end_bal: 175000 },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { added: 175000, paid: 0, end_bal: 175000 },
          }),
        },
      });

      const res = await processCheckout({
        memberId: 'member-bon-1',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Sembako', qty: 1, price: 75000 }],
        subtotal: 75000,
        discount: 0,
        totalAmount: 75000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 75000,
        creditDueDate: '2026-12-30',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
      });

      expect(res.success).toBe(true);
      expect(res.saleNumber).toBe('POS2612-0101');
      expect(res.flexibleCredit?.remaining_balance).toBe(175000);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/pos/checkout', expect.objectContaining({ method: 'POST' }));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
      expect(patchSpy).toHaveBeenCalledTimes(1);
      expect(patchSpy.mock.calls[0]?.[0]).toBe('flexible_credits');
      expect(patchSpy.mock.calls[0]?.[2]).toBeUndefined();

      const cachedAfter = await masterSyncCache.getCachedMasterWithinCooldown<FlexibleCreditRecord[]>(
        'flexible_credits'
      );
      expect(cachedAfter?.version).toBe(15);
      expect(cachedAfter?.data).toHaveLength(2);
      const patchedBon = cachedAfter?.data.find((item) => item.id === 'fc-bon-1');
      expect(patchedBon).toMatchObject({
        id: 'fc-bon-1',
        credit_type: 'BON_TOKO',
        due_date: '2026-12-30',
        total_principal_accumulated: 175000,
        remaining_balance: 175000,
        addition_count: 2,
      });
      // Same member's DANA_TALANGAN stays untouched
      expect(cachedAfter?.data.find((item) => item.id === 'fc-dana-other')?.remaining_balance).toBe(250000);
    });

    it('keeps checkout successful even if flexible_credits cache is empty or patchCachedMasterData rejects', async () => {
      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValueOnce({
        belanjaBalance: 0,
        remainingCreditLimit: 900000,
        thpSafetyThreshold: 1500000,
      });
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-bon-empty-cache',
        sale_number: 'POS2612-0102',
        flexible_credit: {
          id: 'fc-bon-new',
          member_id: 'member-bon-new',
          credit_type: 'BON_TOKO',
          opened_date: '2026-12-14',
          last_addition_date: '2026-12-14',
          due_date: '2026-12-28',
          total_principal_accumulated: 60000,
          total_paid: 0,
          remaining_balance: 60000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
        },
      });
      vi.spyOn(masterSyncCache, 'patchCachedMasterData').mockRejectedValueOnce(
        new Error('IDB error')
      );

      const res = await processCheckout({
        memberId: 'member-bon-new',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Sabun', qty: 1, price: 60000 }],
        subtotal: 60000,
        discount: 0,
        totalAmount: 60000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 60000,
        creditDueDate: '2026-12-28',
        paymentScheme: 'store_credit',
        transactionDate: '2026-12-14',
      });

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-bon-empty-cache');
      expect(res.flexibleCredit?.id).toBe('fc-bon-new');
    });
  });

  describe('In-place retailReportCache patching on checkout (preserving lastSalesCreatedAt)', () => {
    it('patches matching cached period and open shift in place with D1_LIVE while strictly preserving lastSalesCreatedAt for concurrent terminal delta sync', async () => {
      const txDate = '2026-12-16';
      const anchorCursor = '2026-12-16T03:00:00.000Z';
      const periodKey = retailReportCache.buildRetailPeriodKey(txDate, txDate);

      await retailReportCache.writeCachedRetailPeriod({
        periodKey,
        startDate: txDate,
        endDate: txDate,
        cashierId: 'all',
        transactions: [
          {
            id: 'sale-earlier-1',
            sale_number: 'POS2612-0010',
            shift_id: 'shift-pos-open',
            transaction_date: txDate,
            created_at: anchorCursor,
            total_amount: 40000,
            paid_cash: 40000,
            paid_deposit: 0,
            paid_credit: 0,
            payment_scheme: 'cash',
            sale_status: 'completed',
          },
        ],
        shifts: [
          {
            id: 'shift-pos-open',
            cashier_id: 'cashier-1',
            shift_number: 'SHF-POS-1',
            opened_at: '2026-12-16T01:00:00.000Z',
            closed_at: null,
            initial_cash: 100000,
            cash_sales: 40000,
            deposit_sales: 0,
            credit_sales: 0,
            non_cash_sales: 0,
            total_sales: 40000,
            transaction_count: 1,
            expected_cash: 140000,
            actual_cash: 0,
            difference: 0,
            status: 'open',
          },
        ],
        lastSalesCreatedAt: anchorCursor,
        syncedAt: '2026-12-16T03:05:00.000Z',
        lastCheckedAt: Date.now(),
        fastMoving: [{ sku: 'SKU-1', qty: 1 }],
        fastMovingSyncedAt: '2026-12-16T03:05:00.000Z',
      });

      vi.spyOn(cashierShiftService, 'getLocalActiveShift').mockReturnValue({
        id: 'shift-pos-open',
        cashier_id: 'cashier-1',
        cashier_name: 'Kasir Budi',
        shift_number: 'SHF-POS-1',
        opened_at: '2026-12-16T01:00:00.000Z',
        initial_cash: 100000,
        cash_sales: 40000,
        expected_cash: 140000,
        actual_cash: 0,
        difference: 0,
        status: 'open',
      });
      vi.spyOn(cashierShiftService, 'saveLocalActiveShift').mockImplementation(() => {});

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-pos-new-99',
        sale_number: 'POS2612-0011',
        paid_cash: 60000,
        shift_id: 'shift-pos-open',
        created_at: '2026-12-16T05:30:00.000Z',
      });

      const checkoutRes = await processCheckout({
        memberId: null,
        cashierId: 'cashier-1',
        cashierName: 'Kasir Budi',
        shiftId: 'shift-pos-open',
        transactionDate: txDate,
        cart: [
          {
            id: 'prod-1',
            name: 'Beras 5kg',
            qty: 1,
            price: 60000,
            buyPrice: 48000,
          },
        ],
        subtotal: 60000,
        discount: 0,
        totalAmount: 60000,
        paidCash: 100000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
      });

      expect(checkoutRes.success).toBe(true);
      expect(checkoutRes.saleId).toBe('sale-pos-new-99');

      const cachedAfter = await retailReportCache.readCachedRetailPeriod(periodKey);
      expect(cachedAfter).not.toBeNull();
      // Cursor MUST NOT advance past anchorCursor (other terminals may have earlier un-synced sales)
      expect(cachedAfter?.lastSalesCreatedAt).toBe(anchorCursor);
      expect(cachedAfter?.fastMoving).toBeNull();

      expect(cachedAfter?.transactions.map((t) => t.id)).toEqual([
        'sale-pos-new-99',
        'sale-earlier-1',
      ]);
      const patchedTx = cachedAfter?.transactions.find((t) => t.id === 'sale-pos-new-99');
      const untouchedTx = cachedAfter?.transactions.find((t) => t.id === 'sale-earlier-1');
      expect(patchedTx).toMatchObject({
        id: 'sale-pos-new-99',
        sale_number: 'POS2612-0011',
        paid_cash: 60000,
        total_amount: 60000,
        total_cogs: 48000,
        gross_profit: 12000,
        cashier_name: 'Kasir Budi',
      });
      expect(getDataOrigin(patchedTx)).toBe('D1_LIVE');
      expect(getDataOrigin(untouchedTx)).toBe('INDEXEDDB_CACHE');

      const patchedShift = cachedAfter?.shifts.find((s) => s.id === 'shift-pos-open');
      expect(patchedShift).toMatchObject({
        id: 'shift-pos-open',
        cash_sales: 100000,
        expected_cash: 200000,
        transaction_count: 2,
      });
      expect(getDataOrigin(patchedShift)).toBe('D1_LIVE');
    });

    it('keeps checkout successful even if patchRetailCacheAfterCheckout throws', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        sale_id: 'sale-patch-err',
        sale_number: 'POS2612-0012',
        paid_cash: 20000,
      });
      vi.spyOn(retailReportCache, 'patchRetailCacheAfterCheckout').mockRejectedValueOnce(
        new Error('Retail IDB error')
      );

      const res = await processCheckout({
        memberId: null,
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 20000 }],
        subtotal: 20000,
        discount: 0,
        totalAmount: 20000,
        paidCash: 20000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
        transactionDate: '2026-12-16',
      });

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-patch-err');
    });
  });
});
