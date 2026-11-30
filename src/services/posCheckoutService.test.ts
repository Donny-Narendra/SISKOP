import { describe, it, expect, vi, beforeEach } from 'vitest';
import { processCheckout } from './posCheckoutService';
import { supabase } from '../lib/supabaseClient';
import * as cashierShiftService from './cashierShiftService';
import * as posCreditService from './posCreditService';
import * as storeCreditLedgerService from './storeCreditLedgerService';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn()
  }
}));

describe('posCheckoutService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should call atomic RPC process_pos_checkout successfully with full payload on cash checkout', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: true,
            sale_id: 'sale-uuid-atomic-1',
            sale_number: params.p_sale_number,
            message: 'Checkout berhasil diproses secara atomik.'
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      status: 'open'
    });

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
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-atomic-1');
    expect(res.saleNumber).toMatch(/^POS\d{4}-\d{4}$/);

    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_pos_checkout',
      expect.objectContaining({
        p_cashier_id: 'cashier-1',
        p_shift_id: 'active-shift-123',
        p_member_id: null,
        p_total_amount: 40000,
        p_paid_cash: 40000,
        p_paid_deposit: 0,
        p_paid_credit: 0,
        p_payment_scheme: 'cash',
        p_items: [
          expect.objectContaining({
            product_id: 'prod-1',
            product_name: 'Minyak Goreng',
            quantity: 2,
            unit_price: 20000,
            subtotal: 40000
          })
        ]
      })
    );
  });

  it('should call atomic RPC process_pos_checkout for split payment (cash + deposit)', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: true,
            sale_id: 'sale-uuid-split-1',
            sale_number: params.p_sale_number
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      paymentScheme: 'split'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-split-1');
    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_pos_checkout',
      expect.objectContaining({
        p_member_id: 'member-uuid-1',
        p_shift_id: 'shift-99',
        p_total_amount: 65000,
        p_paid_cash: 15000,
        p_paid_deposit: 50000,
        p_paid_credit: 0,
        p_payment_scheme: 'split'
      })
    );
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
      paymentScheme: 'split'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.');
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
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
      paymentScheme: 'store_credit'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Non-anggota hanya diperbolehkan menggunakan metode pembayaran tunai.');
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('should fail checkout if member credit exceeds remaining safe THP limit', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValue({
      belanjaBalance: 100000,
      remainingCreditLimit: 20000, // limit hanya 20.000
      thpSafetyThreshold: 1500000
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
      paymentScheme: 'store_credit'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Credit amount exceeds remaining safe THP limit.');
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('should fail checkout and propagate error if atomic RPC returns database error (e.g. insufficient stock)', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: null,
          error: {
            code: 'P0001',
            message: 'Stok produk "Beras 5kg" tidak mencukupi (Tersedia: 2, Dibutuhkan: 5).'
          }
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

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
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Stok produk "Beras 5kg" tidak mencukupi (Tersedia: 2, Dibutuhkan: 5).');
  });

  it('should fail checkout if atomic RPC returns success: false with message', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: false,
            message: 'Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp 10.000, Dibutuhkan: Rp 50.000).'
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      paymentScheme: 'split'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(false);
    expect(res.error).toBe('Saldo Simpanan Belanja tidak mencukupi (Saldo: Rp 10.000, Dibutuhkan: Rp 50.000).');
  });

  it('should gracefully fallback to sequential client mutations if process_pos_checkout RPC is missing (PGRST202)', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: null,
          error: {
            code: 'PGRST202',
            message: 'Could not find the function public.process_pos_checkout in the schema cache'
          }
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const mockInsertSale = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({
          data: { id: 'sale-uuid-fallback-pgrst' },
          error: null
        })
      })
    });
    const mockInsertItems = vi.fn().mockResolvedValue({ error: null });
    const mockProductSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({ data: { stock: 10 }, error: null })
      })
    });
    const mockProductUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null })
    });
    const mockCashFlowInsert = vi.fn().mockResolvedValue({ error: null });

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'sales') return { insert: mockInsertSale };
      if (table === 'sale_items') return { insert: mockInsertItems };
      if (table === 'products') return { select: mockProductSelect, update: mockProductUpdate };
      if (table === 'cash_flow') return { insert: mockCashFlowInsert };
      return {};
    });

    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      shiftId: 'shift-fallback',
      cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 15000 }],
      subtotal: 15000,
      discount: 0,
      totalAmount: 15000,
      paidCash: 15000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-fallback-pgrst');
    expect(mockInsertSale).toHaveBeenCalled();
    expect(mockInsertItems).toHaveBeenCalled();
    expect(mockProductUpdate).toHaveBeenCalled();
  });

  it('should gracefully fallback to sequential client mutations if process_pos_checkout RPC fails with 42703 column "status" of relation "sales" does not exist', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: null,
          error: {
            code: '42703',
            message: 'column "status" of relation "sales" does not exist'
          }
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const mockInsertSale = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({
          data: { id: 'sale-uuid-fallback-42703' },
          error: null
        })
      })
    });
    const mockInsertItems = vi.fn().mockResolvedValue({ error: null });
    const mockProductSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({ data: { stock: 10 }, error: null })
      })
    });
    const mockProductUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null })
    });
    const mockCashFlowInsert = vi.fn().mockResolvedValue({ error: null });

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'sales') return { insert: mockInsertSale };
      if (table === 'sale_items') return { insert: mockInsertItems };
      if (table === 'products') return { select: mockProductSelect, update: mockProductUpdate };
      if (table === 'cash_flow') return { insert: mockCashFlowInsert };
      return {};
    });

    const payload = {
      memberId: null,
      cashierId: 'cashier-1',
      shiftId: 'shift-fallback',
      cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 15000 }],
      subtotal: 15000,
      discount: 0,
      totalAmount: 15000,
      paidCash: 15000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-fallback-42703');
    expect(mockInsertSale).toHaveBeenCalledWith(
      expect.objectContaining({
        sale_status: 'completed'
      })
    );
    const insertedPayload = mockInsertSale.mock.calls[0][0];
    expect(insertedPayload).not.toHaveProperty('status');
    expect(mockInsertItems).toHaveBeenCalled();
    expect(mockProductUpdate).toHaveBeenCalled();
  });

  it('should gracefully fallback to sequential client mutations if process_pos_checkout RPC fails with 42804 enum type mismatch on payment_scheme', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: null,
          error: {
            code: '42804',
            message: 'column "payment_scheme" is of type payment_scheme but expression is of type text'
          }
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const mockInsertSale = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({
          data: { id: 'sale-uuid-fallback-42804' },
          error: null
        })
      })
    });
    const mockInsertItems = vi.fn().mockResolvedValue({ error: null });
    const mockProductSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({ data: { stock: 10 }, error: null })
      })
    });
    const mockProductUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockResolvedValue({ error: null })
    });
    const mockCashFlowInsert = vi.fn().mockResolvedValue({ error: null });

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'sales') return { insert: mockInsertSale };
      if (table === 'sale_items') return { insert: mockInsertItems };
      if (table === 'products') return { select: mockProductSelect, update: mockProductUpdate };
      if (table === 'cash_flow') return { insert: mockCashFlowInsert };
      return {};
    });

    const payload = {
      memberId: 'member-1',
      cashierId: 'cashier-1',
      shiftId: 'shift-fallback',
      cart: [{ id: 'prod-1', name: 'Gula', qty: 1, price: 15000 }],
      subtotal: 15000,
      discount: 0,
      totalAmount: 15000,
      paidCash: 15000,
      paidDeposit: 0,
      paidCredit: 0,
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-fallback-42804');
    expect(mockInsertSale).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_scheme: 'cash',
        sale_status: 'completed'
      })
    );
    expect(mockInsertItems).toHaveBeenCalled();
    expect(mockProductUpdate).toHaveBeenCalled();
  });

  it('should fallback to getActiveShiftId() when shiftId is not passed in payload', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: true,
            sale_id: 'sale-uuid-shift-storage',
            sale_number: params.p_sale_number
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      paymentScheme: 'cash'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(res.saleId).toBe('sale-uuid-shift-storage');
    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_pos_checkout',
      expect.objectContaining({
        p_shift_id: 'shift-from-storage-id'
      })
    );
  });

  it('should persist exact 3-way split payment (deposit 2000 + credit 2000 + cash 2000) with payment_scheme split', async () => {
    vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValue({
      belanjaBalance: 10000,
      remainingCreditLimit: 50000,
      thpSafetyThreshold: 1500000
    });

    (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: true,
            sale_id: 'sale-uuid-3way-split',
            sale_number: params.p_sale_number
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      paymentScheme: 'split'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_pos_checkout',
      expect.objectContaining({
        p_total_amount: 6000,
        p_paid_deposit: 2000,
        p_paid_credit: 2000,
        p_paid_cash: 2000,
        p_payment_scheme: 'split'
      })
    );
  });

  it('should deduct cash change before storing paid_cash in split payment (deposit 2000 + cash 50000 on 6000 bill)', async () => {
    (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
      if (funcName === 'process_pos_checkout') {
        return Promise.resolve({
          data: {
            success: true,
            sale_id: 'sale-uuid-split-change',
            sale_number: params.p_sale_number
          },
          error: null
        });
      }
      return Promise.resolve({ data: null, error: null });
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
      paymentScheme: 'split'
    };

    const res = await processCheckout(payload);

    expect(res.success).toBe(true);
    expect(supabase.rpc).toHaveBeenCalledWith(
      'process_pos_checkout',
      expect.objectContaining({
        p_total_amount: 6000,
        p_paid_deposit: 2000,
        p_paid_credit: 0,
        p_paid_cash: 4000,
        p_payment_scheme: 'split'
      })
    );
  });

  describe('Store Credit Installment Plan Integration', () => {
    it('should create store credit plan on RPC path with pre-checkout unpaidBalance and specified storeCreditTenor', async () => {
      const preSummarySpy = vi.spyOn(storeCreditLedgerService, 'getMemberUnpaidStoreCreditSummary').mockResolvedValue({
        unpaidBalance: 120000,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 120000
      });

      const planSpy = vi.spyOn(storeCreditLedgerService, 'createOrTakeoverStoreCreditPlan').mockResolvedValue({
        success: true,
        planId: 'plan-atomic-1'
      });

      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValue({
        belanjaBalance: 0,
        remainingCreditLimit: 1000000,
        thpSafetyThreshold: 1500000
      });

      (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
        if (funcName === 'process_pos_checkout') {
          return Promise.resolve({
            data: {
              success: true,
              sale_id: 'sale-uuid-atomic-credit',
              sale_number: params.p_sale_number
            },
            error: null
          });
        }
        return Promise.resolve({ data: null, error: null });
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
        paymentScheme: 'store_credit',
        storeCreditTenor: 3
      };

      const res = await processCheckout(payload);

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-uuid-atomic-credit');

      // Memastikan getMemberUnpaidStoreCreditSummary dipanggil untuk member
      expect(preSummarySpy).toHaveBeenCalledWith('member-atomic-credit');

      // Memastikan createOrTakeoverStoreCreditPlan dipanggil dengan parameter yang tepat
      expect(planSpy).toHaveBeenCalledWith({
        memberId: 'member-atomic-credit',
        saleId: 'sale-uuid-atomic-credit',
        previousUnpaidBalance: 120000,
        newCreditAmount: 80000,
        tenorMonths: 3,
        userId: 'cashier-10'
      });
    });

    it('should create store credit plan on fallback path with preCheckoutSummary fallback tenor when storeCreditTenor is omitted', async () => {
      const preSummarySpy = vi.spyOn(storeCreditLedgerService, 'getMemberUnpaidStoreCreditSummary').mockResolvedValue({
        unpaidBalance: 50000,
        activePlan: null,
        existingTenor: 2,
        existingMonthlyInstallment: 25000
      });

      const planSpy = vi.spyOn(storeCreditLedgerService, 'createOrTakeoverStoreCreditPlan').mockResolvedValue({
        success: true,
        planId: 'plan-fallback-1'
      });

      vi.spyOn(posCreditService, 'getMemberFinancials').mockResolvedValue({
        belanjaBalance: 0,
        remainingCreditLimit: 500000,
        thpSafetyThreshold: 1500000
      });

      // Simulate missing RPC -> fallback to sequential client mutations
      (supabase.rpc as any).mockResolvedValue({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function' }
      });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            insert: vi.fn().mockReturnValue({
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { id: 'sale-fallback-credit-id' },
                  error: null
                })
              })
            })
          };
        }
        if (table === 'sale_items') {
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        }
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: { stock: 10 }, error: null })
              })
            }),
            update: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: null })
            })
          };
        }
        return {};
      });

      const payload = {
        memberId: 'member-fallback-credit',
        cashierId: 'cashier-fallback',
        cart: [{ id: 'prod-1', name: 'Barang Fallback', qty: 1, price: 60000 }],
        subtotal: 60000,
        discount: 0,
        totalAmount: 60000,
        paidCash: 0,
        paidDeposit: 0,
        paidCredit: 60000,
        paymentScheme: 'store_credit'
        // storeCreditTenor dihilangkan -> fallback ke preCheckoutSummary.existingTenor = 2
      };

      const res = await processCheckout(payload);

      expect(res.success).toBe(true);
      expect(res.saleId).toBe('sale-fallback-credit-id');

      expect(preSummarySpy).toHaveBeenCalledWith('member-fallback-credit');
      expect(planSpy).toHaveBeenCalledWith({
        memberId: 'member-fallback-credit',
        saleId: 'sale-fallback-credit-id',
        previousUnpaidBalance: 50000,
        newCreditAmount: 60000,
        tenorMonths: 2, // fallback dari existingTenor
        userId: 'cashier-fallback'
      });
    });

    it('should NOT call createOrTakeoverStoreCreditPlan on cash checkout (paidCredit === 0)', async () => {
      const preSummarySpy = vi.spyOn(storeCreditLedgerService, 'getMemberUnpaidStoreCreditSummary');
      const planSpy = vi.spyOn(storeCreditLedgerService, 'createOrTakeoverStoreCreditPlan');

      (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
        if (funcName === 'process_pos_checkout') {
          return Promise.resolve({
            data: {
              success: true,
              sale_id: 'sale-cash-only',
              sale_number: params.p_sale_number
            },
            error: null
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const payload = {
        memberId: 'member-cash-only',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Barang Tunai', qty: 1, price: 20000 }],
        subtotal: 20000,
        discount: 0,
        totalAmount: 20000,
        paidCash: 20000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash'
      };

      const res = await processCheckout(payload);

      expect(res.success).toBe(true);
      expect(preSummarySpy).not.toHaveBeenCalled();
      expect(planSpy).not.toHaveBeenCalled();
    });

    it('should write formatted "Penjualan Tunai (INV-...)" description on fallback client cash_flow insert for member and non-member', async () => {
      (supabase.rpc as any).mockResolvedValue({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function' },
      });

      const mockCashFlowInsert = vi.fn().mockResolvedValue({ error: null });
      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            insert: vi.fn().mockReturnValue({
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: { id: 'sale-fb-desc-1' }, error: null }),
              }),
            }),
          };
        }
        if (table === 'sale_items') return { insert: vi.fn().mockResolvedValue({ error: null }) };
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: { stock: 10 }, error: null }),
              }),
            }),
            update: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) }),
          };
        }
        if (table === 'cash_flow') return { insert: mockCashFlowInsert };
        return {};
      });

      const memberRes = await processCheckout({
        memberId: 'mem-alif',
        memberNrp: '00010062',
        memberName: 'MOCH. ALIF NURSYARIFUDDIN',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Barang A', qty: 1, price: 100000 }],
        subtotal: 100000,
        discount: 0,
        totalAmount: 100000,
        paidCash: 100000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
      });

      expect(memberRes.success).toBe(true);
      expect(mockCashFlowInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          direction: 'in',
          amount: 100000,
          category: 'penjualan_tunai',
          reference_id: 'sale-fb-desc-1',
          description: expect.stringMatching(
            /^Penjualan Tunai \(POS\d{4}-\d{4}\) — 00010062 - MOCH\. ALIF NURSYARIFUDDIN \(Rp 100\.000\)$/
          ),
        })
      );

      mockCashFlowInsert.mockClear();
      const guestRes = await processCheckout({
        memberId: null,
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Barang B', qty: 1, price: 35000 }],
        subtotal: 35000,
        discount: 0,
        totalAmount: 35000,
        paidCash: 35000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
      });

      expect(guestRes.success).toBe(true);
      expect(mockCashFlowInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          direction: 'in',
          amount: 35000,
          category: 'penjualan_tunai',
          description: expect.stringMatching(
            /^Penjualan Tunai \(POS\d{4}-\d{4}\) — Pelanggan Umum \(Rp 35\.000\)$/
          ),
        })
      );
    });

    it('should defensively update cash_flow description after RPC success when member lookup is resolved', async () => {
      (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
        if (funcName === 'process_pos_checkout') {
          return Promise.resolve({
            data: {
              success: true,
              sale_id: 'sale-rpc-desc-1',
              sale_number: params.p_sale_number,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const eqCategoryMock = vi.fn().mockResolvedValue({ error: null });
      const eqRefMock = vi.fn().mockReturnValue({ eq: eqCategoryMock });
      const cfUpdateMock = vi.fn().mockReturnValue({ eq: eqRefMock });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: { nrp: '00010062', nama: 'MOCH. ALIF NURSYARIFUDDIN' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'cash_flow') {
          return { update: cfUpdateMock };
        }
        return {};
      });

      const res = await processCheckout({
        memberId: 'mem-alif',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Barang A', qty: 1, price: 100000 }],
        subtotal: 100000,
        discount: 0,
        totalAmount: 100000,
        paidCash: 100000,
        paidDeposit: 0,
        paidCredit: 0,
        paymentScheme: 'cash',
      });

      expect(res.success).toBe(true);
      expect(cfUpdateMock).toHaveBeenCalledWith({
        description: `Penjualan Tunai (${res.saleNumber}) — 00010062 - MOCH. ALIF NURSYARIFUDDIN (Rp 100.000)`,
        transaction_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      expect(eqRefMock).toHaveBeenCalledWith('reference_id', 'sale-rpc-desc-1');
      expect(eqCategoryMock).toHaveBeenCalledWith('category', 'penjualan_tunai');
    });

    it('propagates backdated transactionDate (2026-01-31) to RPC and cash_flow update', async () => {
      (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
        if (funcName === 'process_pos_checkout') {
          return Promise.resolve({
            data: {
              success: true,
              sale_id: 'sale-backdate-rpc',
              sale_number: params.p_sale_number,
              transaction_date: params.p_transaction_date,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const eqCatMock = vi.fn().mockResolvedValue({ error: null });
      const eqRefMock = vi.fn().mockReturnValue({ eq: eqCatMock });
      const cfUpdateMock = vi.fn().mockReturnValue({ eq: eqRefMock });

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'cash_flow') return { update: cfUpdateMock };
        return {};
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
      expect(supabase.rpc).toHaveBeenCalledWith(
        'process_pos_checkout',
        expect.objectContaining({
          p_transaction_date: '2026-01-31',
        })
      );
      expect(cfUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          transaction_date: '2026-01-31',
        })
      );
    });

    it('propagates backdated transactionDate (2026-01-31) to sales, deposit_transactions, and cash_flow in fallback path', async () => {
      (supabase.rpc as any).mockResolvedValue({
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function' },
      });

      const insertedSales: any[] = [];
      const insertedDepositTxs: any[] = [];
      const insertedCashFlows: any[] = [];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            insert: vi.fn().mockImplementation((p: any) => {
              insertedSales.push(p);
              return {
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({ data: { id: 'sale-fb-jan' }, error: null }),
                }),
              };
            }),
          };
        }
        if (table === 'sale_items') {
          return { insert: vi.fn().mockResolvedValue({ error: null }) };
        }
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: { stock: 20 }, error: null }),
              }),
            }),
            update: vi.fn().mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) }),
          };
        }
        if (table === 'deposit_types') {
          return {
            select: vi.fn().mockReturnValue({
              ilike: vi.fn().mockResolvedValue({ data: [{ id: 'dt-belanja' }], error: null }),
            }),
          };
        }
        if (table === 'member_deposits') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'md-belanja-1' }, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === 'deposit_transactions') {
          return {
            insert: vi.fn().mockImplementation((p: any) => {
              insertedDepositTxs.push(p);
              return Promise.resolve({ error: null });
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            insert: vi.fn().mockImplementation((p: any) => {
              insertedCashFlows.push(p);
              return Promise.resolve({ error: null });
            }),
          };
        }
        return {};
      });

      const res = await processCheckout({
        memberId: 'mem-1',
        memberNrp: '12345',
        memberName: 'Budi',
        cashierId: 'cashier-1',
        cart: [{ id: 'prod-1', name: 'Beras', qty: 1, price: 70000 }],
        subtotal: 70000,
        discount: 0,
        totalAmount: 70000,
        paidCash: 20000,
        paidDeposit: 50000,
        paidCredit: 0,
        paymentScheme: 'split',
        transactionDate: '2026-01-31',
      });

      expect(res.success).toBe(true);
      expect(insertedSales[0]).toMatchObject({
        transaction_date: '2026-01-31',
        period_year: 2026,
        period_month: 1,
      });
      expect(insertedDepositTxs[0]).toMatchObject({
        transaction_date: '2026-01-31',
        for_year: 2026,
        for_month: 1,
        transaction_type: 'withdrawal',
        amount: 50000,
      });
      expect(insertedCashFlows[0]).toMatchObject({
        transaction_date: '2026-01-31',
        category: 'penjualan_tunai',
        amount: 20000,
      });
    });

    it('generates sequential compact POSYYMM-XXXX sale number and retries on unique constraint collision', async () => {
      const now = new Date();
      const yy = String(now.getFullYear()).slice(-2);
      const mm = String(now.getMonth() + 1).padStart(2, '0');
      const existingSale = `POS${yy}${mm}-0001`;
      const expectedNext = `POS${yy}${mm}-0002`;
      const expectedRetry = `POS${yy}${mm}-0003`;

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              ilike: vi.fn().mockResolvedValue({
                data: [{ sale_number: existingSale }],
                error: null,
              }),
            }),
          };
        }
        return {};
      });

      const attemptedNumbers: string[] = [];
      (supabase.rpc as any).mockImplementation((funcName: string, params: any) => {
        if (funcName === 'process_pos_checkout') {
          attemptedNumbers.push(params.p_sale_number);
          if (attemptedNumbers.length === 1) {
            return Promise.resolve({
              data: null,
              error: { code: '23505', message: 'duplicate key value violates unique constraint' },
            });
          }
          return Promise.resolve({
            data: {
              success: true,
              sale_id: 'sale-uuid-retry-1',
              sale_number: params.p_sale_number,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const res = await processCheckout({
        memberId: null,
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
      expect(attemptedNumbers).toEqual([expectedNext, expectedRetry]);
      expect(res.saleNumber).toBe(expectedRetry);
    });
  });
});
