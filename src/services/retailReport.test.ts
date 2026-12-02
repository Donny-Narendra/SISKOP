import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getEndOfDayReport,
  getFastMovingProducts,
  getStockValuation,
  getShiftReconciliationReport,
} from './retail-report.service';
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => {
  return {
    supabase: {
      from: vi.fn(),
    },
  };
});

describe('Retail Report Service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getEndOfDayReport', () => {
    it('should aggregate sales by cash, deposit, credit, and enrich cashiers and members', async () => {
      const mockSales = [
        {
          id: 'sale-1',
          sale_number: 'POS-001',
          total_amount: 100000,
          discount: 5000,
          subtotal: 105000,
          paid_cash: 50000,
          paid_deposit: 30000,
          paid_credit: 20000,
          cashier_id: 'user-1',
          member_id: 'member-1',
          sale_status: 'completed',
          created_at: '2026-09-30T10:00:00.000Z',
        },
        {
          id: 'sale-2',
          sale_number: 'POS-002',
          total_amount: 50000,
          discount: 0,
          subtotal: 50000,
          paid_cash: 50000,
          paid_deposit: 0,
          paid_credit: 0,
          cashier_id: 'user-1',
          member_id: null,
          sale_status: 'completed',
          created_at: '2026-09-30T11:00:00.000Z',
        },
      ];

      const mockPengelola = [{ id: 'user-1', nama: 'Kasir Budi' }];
      const mockAnggota = [{ id: 'member-1', nrp: '12345', nama: 'Siti Aminah' }];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'sales') {
          const chain: any = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            gte: vi.fn().mockReturnThis(),
            lte: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: mockSales, error: null }),
          };
          return chain;
        }
        if (table === 'pengelola') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockPengelola, error: null }),
            }),
          };
        }
        if (table === 'anggota') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockAnggota, error: null }),
            }),
          };
        }
        return {};
      });

      const report = await getEndOfDayReport('2026-09-30', '2026-09-30');

      expect(report.totalOmzet).toBe(150000);
      expect(report.totalDiscount).toBe(5000);
      expect(report.totalSubtotal).toBe(155000);
      expect(report.paidCash).toBe(100000);
      expect(report.paidDeposit).toBe(30000);
      expect(report.paidCredit).toBe(20000);
      expect(report.transactions).toHaveLength(2);
      expect(report.transactions[0].pengelola.nama).toBe('Kasir Budi');
      expect(report.transactions[0].anggota.nama).toBe('Siti Aminah');
      expect(report.transactions[1].anggota).toBeNull();
    });

    it('should return zero totals when no sales are found', async () => {
      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            gte: vi.fn().mockReturnThis(),
            lte: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: [], error: null }),
          };
        }
        return {};
      });

      const report = await getEndOfDayReport('2026-09-30', '2026-09-30');

      expect(report.totalOmzet).toBe(0);
      expect(report.paidCash).toBe(0);
      expect(report.paidDeposit).toBe(0);
      expect(report.paidCredit).toBe(0);
      expect(report.transactions).toHaveLength(0);
    });

    it('should query using transaction_date bounds as primary, filter completed sales, fallback paid_cash for cash scheme, and populate completed_at', async () => {
      const gteMock = vi.fn().mockReturnThis();
      const lteMock = vi.fn().mockReturnThis();
      const eqMock = vi.fn().mockReturnThis();

      const mockSales = [
        {
          id: 'sale-early-wib',
          sale_number: 'INV-WIB-001',
          total_amount: 45000,
          discount: 0,
          subtotal: 45000,
          paid_cash: 0,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          cashier_id: 'user-1',
          member_id: null,
          transaction_date: '2026-11-14',
          created_at: '2026-11-13T23:30:00.000Z', // 2026-11-14T06:30:00+07:00
        },
      ];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'sales') {
          const chain: any = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            gte: gteMock,
            lte: lteMock,
            eq: eqMock,
            then: (resolve: any) => resolve({ data: mockSales, error: null }),
          };
          return chain;
        }
        if (table === 'pengelola') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [{ id: 'user-1', nama: 'Kasir Pagi' }], error: null }),
            }),
          };
        }
        return {};
      });

      const report = await getEndOfDayReport('2026-11-14', '2026-11-14');

      expect(eqMock).toHaveBeenCalledWith('sale_status', 'completed');
      expect(gteMock).toHaveBeenCalledWith('transaction_date', '2026-11-14');
      expect(lteMock).toHaveBeenCalledWith('transaction_date', '2026-11-14');
      expect(report.totalOmzet).toBe(45000);
      expect(report.paidCash).toBe(45000);
      expect(report.transactions[0].paid_cash).toBe(45000);
      expect(report.transactions[0].transaction_date).toBe('2026-11-14');
      expect(report.transactions[0].completed_at).toBe('2026-11-13T23:30:00.000Z');
      expect(report.transactions[0].pengelola?.nama).toBe('Kasir Pagi');
    });

    it('should fall back to WIB (+07:00) created_at bounds when transaction_date column is missing', async () => {
      const gteCalls: any[] = [];
      const lteCalls: any[] = [];
      let callCount = 0;

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'sales') {
          const chain: any = {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            gte: vi.fn((col: string, val: any) => {
              gteCalls.push([col, val]);
              return chain;
            }),
            lte: vi.fn((col: string, val: any) => {
              lteCalls.push([col, val]);
              return chain;
            }),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => {
              callCount += 1;
              if (callCount === 1) {
                return resolve({ data: null, error: { code: '42703', message: 'column sales.transaction_date does not exist' } });
              }
              return resolve({
                data: [
                  {
                    id: 'sale-fb-wib',
                    sale_number: 'INV-FB-001',
                    total_amount: 20000,
                    discount: 0,
                    subtotal: 20000,
                    paid_cash: 20000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-11-14T10:00:00.000Z',
                  },
                ],
                error: null,
              });
            },
          };
          return chain;
        }
        return {};
      });

      const report = await getEndOfDayReport('2026-11-14', '2026-11-14');
      expect(callCount).toBe(2);
      expect(gteCalls[0]).toEqual(['transaction_date', '2026-11-14']);
      expect(gteCalls[1]).toEqual(['created_at', '2026-11-14T00:00:00+07:00']);
      expect(lteCalls[1]).toEqual(['created_at', '2026-11-14T23:59:59.999+07:00']);
      expect(report.totalOmzet).toBe(20000);
    });
  });

  describe('getShiftReconciliationReport', () => {
    it('should query cashier_shifts with WIB (+07:00) opened_at/closed_at filter and map pengelola names', async () => {
      const orMock = vi.fn().mockReturnThis();
      const orderMock = vi.fn().mockResolvedValue({
        data: [
          {
            id: 'shift-wib-1',
            cashier_id: 'cashier-1',
            shift_number: 'SHF-20261114-063000',
            opened_at: '2026-11-13T23:30:00.000Z',
            closed_at: '2026-11-14T00:30:00.000Z',
            initial_cash: 100000,
            cash_sales: 45000,
            expected_cash: 145000,
            actual_cash: 145000,
            difference: 0,
            status: 'closed',
            notes: 'Shift pagi WIB',
          },
        ],
        error: null,
      });

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              or: orMock,
              order: orderMock,
            }),
          };
        }
        if (table === 'pengelola') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [{ id: 'cashier-1', nama: 'Budi Kasir' }], error: null }),
            }),
          };
        }
        return {};
      });

      const shifts = await getShiftReconciliationReport('2026-11-14', '2026-11-14');

      expect(orMock).toHaveBeenCalledWith(
        'and(opened_at.gte.2026-11-14T00:00:00+07:00,opened_at.lte.2026-11-14T23:59:59.999+07:00),and(closed_at.gte.2026-11-14T00:00:00+07:00,closed_at.lte.2026-11-14T23:59:59.999+07:00)'
      );
      expect(shifts).toHaveLength(1);
      expect(shifts[0].cashier_name).toBe('Budi Kasir');
      expect(shifts[0].actual_cash).toBe(145000);
    });

    it('should aggregate real-time paid_cash for an active open shift even when DB snapshot cash_sales is 0', async () => {
      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'shift-open-1',
                    cashier_id: 'cashier-1',
                    shift_number: 'SHF-20261201-080000',
                    opened_at: '2026-12-01T01:00:00.000Z',
                    closed_at: null,
                    initial_cash: 100000,
                    cash_sales: 0,
                    expected_cash: 100000,
                    actual_cash: 0,
                    difference: 0,
                    status: 'open',
                    notes: null,
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'pengelola') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [{ id: 'cashier-1', nama: 'Kasir Aktif' }], error: null }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'sale-live-1',
                    shift_id: 'shift-open-1',
                    cashier_id: 'cashier-1',
                    total_amount: 16000,
                    paid_cash: 16000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-12-01T02:00:00.000Z',
                  },
                  {
                    id: 'sale-live-2',
                    shift_id: 'shift-open-1',
                    cashier_id: 'cashier-1',
                    total_amount: 15000,
                    paid_cash: 20000, // termasuk uang diterima sebelum kembalian Rp 5.000 -> netto 15.000
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-12-01T02:30:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        return {};
      });

      const shifts = await getShiftReconciliationReport('2026-12-01', '2026-12-01');

      expect(shifts).toHaveLength(1);
      expect(shifts[0].cash_sales).toBe(31000);
      expect(shifts[0].expected_cash).toBe(131000);
    });

    it('should aggregate orphan sales with shift_id null within shift time window and exclude cancelled/parked sales', async () => {
      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'shift-open-2',
                    cashier_id: 'cashier-2',
                    shift_number: 'SHF-20261201-090000',
                    opened_at: '2026-12-01T02:00:00.000Z',
                    closed_at: null,
                    initial_cash: 50000,
                    cash_sales: 0,
                    expected_cash: 50000,
                    actual_cash: 0,
                    difference: 0,
                    status: 'open',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'sales') {
          const chain: any = {
            select: vi.fn().mockReturnThis(),
            in: vi.fn().mockResolvedValue({ data: [], error: null }),
            is: vi.fn().mockReturnThis(),
            gte: vi.fn().mockReturnThis(),
            lte: vi.fn().mockReturnThis(),
            then: (resolve: any) =>
              resolve({
                data: [
                  {
                    id: 'orphan-valid',
                    shift_id: null,
                    cashier_id: 'cashier-2',
                    total_amount: 25000,
                    paid_cash: 25000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-12-01T02:15:00.000Z',
                  },
                  {
                    id: 'orphan-cancelled',
                    shift_id: null,
                    cashier_id: 'cashier-2',
                    total_amount: 99000,
                    paid_cash: 99000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'cancelled',
                    created_at: '2026-12-01T02:20:00.000Z',
                  },
                  {
                    id: 'orphan-parked',
                    shift_id: null,
                    cashier_id: 'cashier-2',
                    total_amount: 40000,
                    paid_cash: 40000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'parked',
                    created_at: '2026-12-01T02:25:00.000Z',
                  },
                ],
                error: null,
              }),
          };
          return chain;
        }
        return {};
      });

      const shifts = await getShiftReconciliationReport('2026-12-01', '2026-12-01');

      expect(shifts).toHaveLength(1);
      expect(shifts[0].cash_sales).toBe(25000);
      expect(shifts[0].expected_cash).toBe(75000);
    });

    it('should backfill cash_sales and expected_cash for closed shift when DB snapshot cash_sales is 0', async () => {
      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'shift-closed-0',
                    cashier_id: 'cashier-3',
                    shift_number: 'SHF-20261201-070000',
                    opened_at: '2026-12-01T00:00:00.000Z',
                    closed_at: '2026-12-01T05:00:00.000Z',
                    initial_cash: 100000,
                    cash_sales: 0,
                    expected_cash: 100000,
                    actual_cash: 131000,
                    difference: 31000,
                    status: 'closed',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'sale-closed-1',
                    shift_id: 'shift-closed-0',
                    cashier_id: 'cashier-3',
                    total_amount: 31000,
                    paid_cash: 31000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-12-01T01:00:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        return {};
      });

      const shifts = await getShiftReconciliationReport('2026-12-01', '2026-12-01');

      expect(shifts).toHaveLength(1);
      expect(shifts[0].cash_sales).toBe(31000);
      expect(shifts[0].expected_cash).toBe(131000);
      expect(shifts[0].difference).toBe(0);
    });

    it('should populate deposit_sales, credit_sales, non_cash_sales, total_sales, and transaction_count across Tunai, Potong Simpanan, and Bon Toko', async () => {
      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'cashier_shifts') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockReturnThis(),
              order: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'shift-mixed-1',
                    cashier_id: 'cashier-1',
                    shift_number: 'SHF-20261202-080000',
                    opened_at: '2026-12-02T01:00:00.000Z',
                    closed_at: '2026-12-02T08:00:00.000Z',
                    initial_cash: 100000,
                    cash_sales: 150000,
                    expected_cash: 250000,
                    actual_cash: 250000,
                    difference: 0,
                    status: 'closed',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        if (table === 'pengelola') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [{ id: 'cashier-1', nama: 'Kasir Shift' }], error: null }),
            }),
          };
        }
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'sale-cash',
                    shift_id: 'shift-mixed-1',
                    cashier_id: 'cashier-1',
                    total_amount: 100000,
                    paid_cash: 100000,
                    paid_deposit: 0,
                    paid_credit: 0,
                    payment_scheme: 'cash',
                    sale_status: 'completed',
                    created_at: '2026-12-02T02:00:00.000Z',
                  },
                  {
                    id: 'sale-deposit',
                    shift_id: 'shift-mixed-1',
                    cashier_id: 'cashier-1',
                    total_amount: 75000,
                    paid_cash: 0,
                    paid_deposit: 75000,
                    paid_credit: 0,
                    payment_scheme: 'deposit',
                    sale_status: 'completed',
                    created_at: '2026-12-02T03:00:00.000Z',
                  },
                  {
                    id: 'sale-split-credit',
                    shift_id: 'shift-mixed-1',
                    cashier_id: 'cashier-1',
                    total_amount: 175000,
                    paid_cash: 50000,
                    paid_deposit: 25000,
                    paid_credit: 100000,
                    payment_scheme: 'split',
                    sale_status: 'completed',
                    created_at: '2026-12-02T04:00:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          };
        }
        return {};
      });

      const shifts = await getShiftReconciliationReport('2026-12-02', '2026-12-02');

      expect(shifts).toHaveLength(1);
      expect(shifts[0].cash_sales).toBe(150000);
      expect(shifts[0].deposit_sales).toBe(100000);
      expect(shifts[0].credit_sales).toBe(100000);
      expect(shifts[0].non_cash_sales).toBe(200000);
      expect(shifts[0].total_sales).toBe(350000);
      expect(shifts[0].transaction_count).toBe(3);
      expect(shifts[0].expected_cash).toBe(250000);
    });
  });

  describe('getFastMovingProducts', () => {
    it('should aggregate sale items and calculate omzet, HPP, gross profit, and margin correctly', async () => {
      const mockSales = [{ id: 'sale-1' }, { id: 'sale-2' }];
      const mockSaleItems = [
        { sale_id: 'sale-1', product_id: 'prod-1', product_name: 'Beras 5kg', quantity: 2, unit_price: 65000 },
        { sale_id: 'sale-1', product_id: 'prod-2', product_name: 'Minyak Goreng 2L', quantity: 5, unit_price: 35000 },
        { sale_id: 'sale-2', product_id: 'prod-1', product_name: 'Beras 5kg', qty: 3, price: 65000 },
      ];
      const mockProducts = [
        { id: 'prod-1', sku: 'BRS-01', name: 'Beras 5kg', buy_price: 55000, sell_price: 65000, category_id: 'cat-sembako' },
        { id: 'prod-2', sku: 'MYK-02', name: 'Minyak Goreng 2L', buy_price: 30000, sell_price: 35000, category_id: 'cat-sembako' },
      ];
      const mockCategories = [{ id: 'cat-sembako', name: 'Sembako' }];

      const gteMock = vi.fn().mockReturnThis();
      const lteMock = vi.fn().mockReturnThis();
      const eqMock = vi.fn().mockReturnThis();

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'sales') {
          return {
            select: vi.fn().mockReturnThis(),
            eq: eqMock,
            gte: gteMock,
            lte: lteMock,
            then: (resolve: any) => resolve({ data: mockSales, error: null }),
          };
        }
        if (table === 'sale_items') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockSaleItems, error: null }),
            }),
          };
        }
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockProducts, error: null }),
            }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockCategories, error: null }),
            }),
          };
        }
        return {};
      });

      const fastMoving = await getFastMovingProducts('2026-09-01', '2026-09-30');

      expect(fastMoving).toHaveLength(2);
      expect(gteMock).toHaveBeenCalledWith('transaction_date', '2026-09-01');
      expect(lteMock).toHaveBeenCalledWith('transaction_date', '2026-09-30');
      expect(eqMock).toHaveBeenCalledWith('sale_status', 'completed');
      // Both had qty: prod-1 has 2+3=5, prod-2 has 5.
      // For prod-1: qty = 5, omzet = 5 * 65,000 = 325,000, hpp = 5 * 55,000 = 275,000, labaKotor = 50,000
      // Margin = (50,000 / 325,000) * 100 = 15.38%
      const beras = fastMoving.find(p => p.sku === 'BRS-01');
      expect(beras).toBeDefined();
      expect(beras?.qty).toBe(5);
      expect(beras?.omzet).toBe(325000);
      expect(beras?.hpp).toBe(275000);
      expect(beras?.labaKotor).toBe(50000);
      expect(beras?.margin).toBeCloseTo(15.38, 1);
      expect(beras?.category).toBe('Sembako');

      // For prod-2: qty = 5, omzet = 5 * 35,000 = 175,000, hpp = 5 * 30,000 = 150,000, labaKotor = 25,000
      // Margin = (25,000 / 175,000) * 100 = 14.28%
      const minyak = fastMoving.find(p => p.sku === 'MYK-02');
      expect(minyak).toBeDefined();
      expect(minyak?.qty).toBe(5);
      expect(minyak?.omzet).toBe(175000);
      expect(minyak?.hpp).toBe(150000);
      expect(minyak?.labaKotor).toBe(25000);
      expect(minyak?.margin).toBeCloseTo(14.28, 1);
    });
  });

  describe('getStockValuation', () => {
    it('should calculate total asset valuation (HPP), potential sales, and identify low/out of stock items', async () => {
      const mockProducts = [
        {
          id: 'p1',
          sku: 'SKU-001',
          name: 'Produk Normal',
          stock: 20,
          min_stock_alert: 5,
          buy_price: 10000,
          sell_price: 12000,
          unit: 'pcs',
          category_id: 'cat-1',
        },
        {
          id: 'p2',
          sku: 'SKU-002',
          name: 'Produk Kritis',
          stock: 3,
          min_stock_alert: 5,
          buy_price: 20000,
          sell_price: 25000,
          unit: 'pcs',
          category_id: 'cat-1',
        },
        {
          id: 'p3',
          sku: 'SKU-003',
          name: 'Produk Habis',
          stock: 0,
          min_stock_alert: 2,
          buy_price: 15000,
          sell_price: 18000,
          unit: 'pcs',
          category_id: 'cat-2',
        },
      ];
      const mockCategories = [
        { id: 'cat-1', name: 'Makanan' },
        { id: 'cat-2', name: 'Minuman' },
      ];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: mockProducts, error: null }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: mockCategories, error: null }),
            }),
          };
        }
        return {};
      });

      const stock = await getStockValuation();

      // Total Valuasi Aset = (20*10000) + (3*20000) + (0*15000) = 200,000 + 60,000 + 0 = 260,000
      expect(stock.totalValuasiAset).toBe(260000);
      // Potensi Penjualan = (20*12000) + (3*25000) + (0*18000) = 240,000 + 75,000 + 0 = 315,000
      expect(stock.potensiPenjualan).toBe(315000);
      // Kritis count: p2 is 'kritis', p3 is 'habis' -> total 2
      expect(stock.kritisCount).toBe(2);
      expect(stock.items).toHaveLength(3);
      expect(stock.items[0].status).toBe('aman');
      expect(stock.items[1].status).toBe('kritis');
      expect(stock.items[2].status).toBe('habis');
      expect(stock.labaBruto).toBe(55000);
      expect(stock.totalValuasiHpp).toBe(260000);
    });

    it('should handle abnormal buy_price (e.g. barcode scan or trillion spike) and clamp safely', async () => {
      const mockCorruptedProducts = [
        {
          id: 'p-corrupted',
          sku: '8999999123456',
          name: 'Produk Barcode Nyasar ke Harga',
          stock: 10,
          min_stock_alert: 2,
          buy_price: 45000035978622, // 45 Triliun corrupted price from scanned barcode
          sell_price: 50000,
          unit: 'pcs',
          category_id: 'cat-1',
        },
      ];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: mockCorruptedProducts, error: null }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {};
      });

      const stock = await getStockValuation();

      // Corrupted buy_price (> 100 Juta) with normal sell_price (50,000) should be sanitized to 80% of sell_price = 40,000
      // 10 * 40,000 = 400,000
      expect(stock.totalValuasiAset).toBe(400000);
      expect(stock.potensiPenjualan).toBe(500000);
      expect(stock.labaBruto).toBe(100000);
      expect(stock.items[0].buy_price).toBe(40000);
      expect(stock.totalValuasiAset).toBeLessThan(1000000000);
    });

    it('should sanitize null, undefined, NaN, and negative values cleanly', async () => {
      const mockDirtyProducts = [
        {
          id: 'p-dirty',
          sku: 'DIRTY-01',
          name: 'Produk Dirty Input',
          stock: 'invalid_number' as any,
          min_stock_alert: null as any,
          buy_price: NaN as any,
          sell_price: -5000 as any,
          unit: 'pcs',
          category_id: null,
        },
      ];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: mockDirtyProducts, error: null }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {};
      });

      const stock = await getStockValuation();

      expect(stock.totalValuasiAset).toBe(0);
      expect(stock.potensiPenjualan).toBe(0);
      expect(stock.labaBruto).toBe(0);
      expect(Number.isFinite(stock.totalValuasiAset)).toBe(true);
      expect(Number.isFinite(stock.potensiPenjualan)).toBe(true);
      expect(stock.items[0].stock).toBe(0);
      expect(stock.items[0].buy_price).toBe(0);
      expect(stock.items[0].sell_price).toBe(0);
    });

    it('should cap single item valuation to 1 Miliar upper bound limit', async () => {
      const mockExtremeValuationProduct = [
        {
          id: 'p-extreme',
          sku: 'EXTREME-01',
          name: 'Produk Valuasi Masif',
          stock: 50000,
          min_stock_alert: 10,
          buy_price: 80000000, // 80 Juta per unit * 50.000 unit = 4 Triliun!
          sell_price: 90000000, // 90 Juta per unit * 50.000 unit = 4.5 Triliun!
          unit: 'pcs',
          category_id: null,
        },
      ];

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: any) => resolve({ data: mockExtremeValuationProduct, error: null }),
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {};
      });

      const stock = await getStockValuation();

      // Both valuasi HPP and potensi penjualan should be capped at MAX_SINGLE_ITEM_VALUATION (1,000,000,000)
      expect(stock.totalValuasiAset).toBe(1000000000);
      expect(stock.potensiPenjualan).toBe(1000000000);
      expect(stock.items[0].valuasiAset).toBe(1000000000);
    });

    it('should request paged range(0, 999), exclude inactive products, and fallback when is_active column is absent', async () => {
      const rangeMock = vi.fn().mockReturnThis();
      let callCount = 0;

      const mockFrom = supabase.from as any;
      mockFrom.mockImplementation((table: string) => {
        if (table === 'products') {
          return {
            select: vi.fn().mockReturnThis(),
            order: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            range: rangeMock,
            then: (resolve: any) => {
              callCount += 1;
              if (callCount === 1) {
                return resolve({ data: null, error: { message: 'column products.is_active does not exist' } });
              }
              return resolve({
                data: [
                  { id: 'p-active-zero', sku: 'SKU-0', name: 'Barang Habis', stock: 0, min_stock_alert: 5, buy_price: 5000, sell_price: 7000, unit: 'pcs', category_id: null, is_active: true },
                  { id: 'p-inactive', sku: 'SKU-INACT', name: 'Barang Nonaktif', stock: 0, min_stock_alert: 5, buy_price: 5000, sell_price: 7000, unit: 'pcs', category_id: null, is_active: false },
                ],
                error: null,
              });
            },
          };
        }
        if (table === 'product_categories') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        return {};
      });

      const stock = await getStockValuation();

      expect(rangeMock).toHaveBeenCalledWith(0, 999);
      expect(callCount).toBe(2);
      expect(stock.items).toHaveLength(1);
      expect(stock.items[0].id).toBe('p-active-zero');
    });
  });
});

