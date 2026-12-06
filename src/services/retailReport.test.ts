import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getEndOfDayReport,
  getFastMovingProducts,
  getStockValuation,
  getShiftReconciliationReport,
  enrichShiftsWithLiveCashSales,
  getSaleReceiptDetail,
  sanitizeNumber,
  MAX_SINGLE_ITEM_VALUATION,
} from './retail-report.service';
import { apiFetch, ApiError } from '../lib/apiClient';
import * as cashierShiftService from './cashierShiftService';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    data?: unknown;
    constructor(status: number, message: string, data?: unknown) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.data = data;
    }
  },
}));

describe('Retail Report Service (Cloudflare D1 /api/reports/retail)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getEndOfDayReport', () => {
    it('should aggregate sales by cash, deposit, credit, and enrich cashiers and members from /api/reports/retail?section=eod', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        totalOmzet: 150000,
        totalDiscount: 5000,
        totalSubtotal: 155000,
        paidCash: 100000,
        paidDeposit: 30000,
        paidCredit: 20000,
        transactions: [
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
            pengelola: { id: 'user-1', nama: 'Kasir Budi' },
            anggota: { id: 'member-1', nrp: '12345', nama: 'Siti Aminah' },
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
            pengelola: { id: 'user-1', nama: 'Kasir Budi' },
            anggota: null,
          },
        ],
        shifts: [],
      });

      const report = await getEndOfDayReport('2026-09-30', '2026-09-30');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=eod&start_date=2026-09-30&end_date=2026-09-30',
        { method: 'GET' }
      );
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

    it('should return sanitized zero totals when no sales are found or payload fields are missing', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({});

      const report = await getEndOfDayReport('2026-09-30', '2026-09-30', 'all');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=eod&start_date=2026-09-30&end_date=2026-09-30',
        { method: 'GET' }
      );
      expect(report.totalOmzet).toBe(0);
      expect(report.totalDiscount).toBe(0);
      expect(report.totalSubtotal).toBe(0);
      expect(report.paidCash).toBe(0);
      expect(report.paidDeposit).toBe(0);
      expect(report.paidCredit).toBe(0);
      expect(report.transactions).toEqual([]);
      expect(report.shifts).toEqual([]);
    });

    it('should forward cashier_id query parameter and preserve transaction_date and completed_at fields', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        totalOmzet: 45000,
        totalDiscount: 0,
        totalSubtotal: 45000,
        paidCash: 45000,
        paidDeposit: 0,
        paidCredit: 0,
        transactions: [
          {
            id: 'sale-early-wib',
            sale_number: 'INV-WIB-001',
            total_amount: 45000,
            discount: 0,
            subtotal: 45000,
            paid_cash: 45000,
            paid_deposit: 0,
            paid_credit: 0,
            payment_scheme: 'cash',
            sale_status: 'completed',
            cashier_id: 'user-1',
            member_id: null,
            transaction_date: '2026-11-14',
            created_at: '2026-11-13T23:30:00.000Z',
            completed_at: '2026-11-13T23:30:00.000Z',
            pengelola: { id: 'user-1', nama: 'Kasir Pagi' },
          },
        ],
      });

      const report = await getEndOfDayReport('2026-11-14', '2026-11-14', 'user-1');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=eod&start_date=2026-11-14&end_date=2026-11-14&cashier_id=user-1',
        { method: 'GET' }
      );
      expect(report.totalOmzet).toBe(45000);
      expect(report.paidCash).toBe(45000);
      expect(report.transactions[0].paid_cash).toBe(45000);
      expect(report.transactions[0].transaction_date).toBe('2026-11-14');
      expect(report.transactions[0].completed_at).toBe('2026-11-13T23:30:00.000Z');
      expect(report.transactions[0].pengelola?.nama).toBe('Kasir Pagi');
    });
  });

  describe('getShiftReconciliationReport', () => {
    it('should query /api/reports/retail?section=shifts and return mapped cashier shifts', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shifts: [
          {
            id: 'shift-wib-1',
            cashier_id: 'cashier-1',
            cashier_name: 'Budi Kasir',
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
      });

      const shifts = await getShiftReconciliationReport('2026-11-14', '2026-11-14');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=shifts&start_date=2026-11-14&end_date=2026-11-14',
        { method: 'GET' }
      );
      expect(shifts).toHaveLength(1);
      expect(shifts[0].cashier_name).toBe('Budi Kasir');
      expect(shifts[0].actual_cash).toBe(145000);
    });

    it('should return aggregated live open shift and closed shift reconciliation totals including non-cash sales', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shifts: [
          {
            id: 'shift-open-1',
            cashier_id: 'cashier-1',
            cashier_name: 'Kasir Aktif',
            shift_number: 'SHF-20261201-080000',
            opened_at: '2026-12-01T01:00:00.000Z',
            closed_at: null,
            initial_cash: 100000,
            cash_sales: 31000,
            expected_cash: 131000,
            actual_cash: 0,
            difference: 0,
            status: 'open',
          },
          {
            id: 'shift-mixed-1',
            cashier_id: 'cashier-1',
            cashier_name: 'Kasir Shift',
            shift_number: 'SHF-20261202-080000',
            opened_at: '2026-12-02T01:00:00.000Z',
            closed_at: '2026-12-02T08:00:00.000Z',
            initial_cash: 100000,
            cash_sales: 150000,
            deposit_sales: 100000,
            credit_sales: 100000,
            non_cash_sales: 200000,
            total_sales: 350000,
            transaction_count: 3,
            expected_cash: 250000,
            actual_cash: 250000,
            difference: 0,
            status: 'closed',
          },
        ],
      });

      const shifts = await getShiftReconciliationReport('2026-12-01', '2026-12-02', 'cashier-1');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=shifts&start_date=2026-12-01&end_date=2026-12-02&cashier_id=cashier-1',
        { method: 'GET' }
      );
      expect(shifts).toHaveLength(2);
      expect(shifts[0].cash_sales).toBe(31000);
      expect(shifts[0].expected_cash).toBe(131000);
      expect(shifts[1].cash_sales).toBe(150000);
      expect(shifts[1].deposit_sales).toBe(100000);
      expect(shifts[1].credit_sales).toBe(100000);
      expect(shifts[1].non_cash_sales).toBe(200000);
      expect(shifts[1].total_sales).toBe(350000);
      expect(shifts[1].transaction_count).toBe(3);
      expect(shifts[1].expected_cash).toBe(250000);
    });

    it('should fallback to getShiftHistory filtered by cashierId if /api/reports/retail fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Retail API unavailable'));
      const historySpy = vi.spyOn(cashierShiftService, 'getShiftHistory').mockResolvedValueOnce([
        {
          id: 's-1',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-1',
          opened_at: '2026-12-01T01:00:00.000Z',
          initial_cash: 100000,
          cash_sales: 50000,
          expected_cash: 150000,
          actual_cash: 150000,
          difference: 0,
          status: 'closed',
        },
        {
          id: 's-2',
          cashier_id: 'cashier-2',
          shift_number: 'SHF-2',
          opened_at: '2026-12-01T02:00:00.000Z',
          initial_cash: 100000,
          cash_sales: 0,
          expected_cash: 100000,
          actual_cash: 100000,
          difference: 0,
          status: 'closed',
        },
      ]);

      const shifts = await getShiftReconciliationReport('2026-12-01', '2026-12-01', 'cashier-1');

      expect(historySpy).toHaveBeenCalledWith('2026-12-01', '2026-12-01');
      expect(shifts).toHaveLength(1);
      expect(shifts[0].id).toBe('s-1');
    });

    it('enrichShiftsWithLiveCashSales merges live D1 data and falls back gracefully on API error', async () => {
      const baseShifts: cashierShiftService.CashierShift[] = [
        {
          id: 'shift-1',
          cashier_id: 'c-1',
          shift_number: 'SHF-1',
          opened_at: '2026-12-01T01:00:00.000Z',
          closed_at: null,
          initial_cash: 100000,
          cash_sales: 0,
          expected_cash: 100000,
          actual_cash: 0,
          difference: 0,
          status: 'open',
        },
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({
        shifts: [
          {
            ...baseShifts[0],
            cash_sales: 40000,
            expected_cash: 140000,
          },
        ],
      });

      const enriched = await enrichShiftsWithLiveCashSales(baseShifts);
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=shifts&start_date=2026-12-01&end_date=2026-12-01',
        { method: 'GET' }
      );
      expect(enriched[0].cash_sales).toBe(40000);
      expect(enriched[0].expected_cash).toBe(140000);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));
      const unchanged = await enrichShiftsWithLiveCashSales(baseShifts);
      expect(unchanged).toEqual(baseShifts);
    });
  });

  describe('getFastMovingProducts', () => {
    it('should fetch aggregated fast-moving products with omzet, HPP, gross profit, and margin from /api/reports/retail', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        fast_moving: [
          {
            rank: 1,
            sku: 'BRS-01',
            name: 'Beras 5kg',
            category: 'Sembako',
            qty: 5,
            omzet: 325000,
            hpp: 275000,
            labaKotor: 50000,
            margin: 15.38,
          },
          {
            rank: 2,
            sku: 'MYK-02',
            name: 'Minyak Goreng 2L',
            category: 'Sembako',
            qty: 5,
            omzet: 175000,
            hpp: 150000,
            labaKotor: 25000,
            margin: 14.29,
          },
        ],
      });

      const fastMoving = await getFastMovingProducts('2026-09-01', '2026-09-30');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=fast_moving&start_date=2026-09-01&end_date=2026-09-30',
        { method: 'GET' }
      );
      expect(fastMoving).toHaveLength(2);
      const beras = fastMoving.find((p) => p.sku === 'BRS-01');
      expect(beras).toBeDefined();
      expect(beras?.qty).toBe(5);
      expect(beras?.omzet).toBe(325000);
      expect(beras?.hpp).toBe(275000);
      expect(beras?.labaKotor).toBe(50000);
      expect(beras?.margin).toBeCloseTo(15.38, 1);
      expect(beras?.category).toBe('Sembako');

      const minyak = fastMoving.find((p) => p.sku === 'MYK-02');
      expect(minyak).toBeDefined();
      expect(minyak?.qty).toBe(5);
      expect(minyak?.omzet).toBe(175000);
      expect(minyak?.hpp).toBe(150000);
      expect(minyak?.labaKotor).toBe(25000);
      expect(minyak?.margin).toBeCloseTo(14.29, 1);
    });

    it('should forward category_id when provided and fallback to res.items', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        items: [
          {
            sku: 'MIN-01',
            name: 'Air Mineral',
            category: 'Minuman',
            qty: 10,
            omzet: 50000,
            hpp: 30000,
            labaKotor: 20000,
            margin: 40,
          },
        ],
      });

      const result = await getFastMovingProducts('2026-09-01', '2026-09-30', 'cat-minuman');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=fast_moving&start_date=2026-09-01&end_date=2026-09-30&category_id=cat-minuman',
        { method: 'GET' }
      );
      expect(result).toHaveLength(1);
      expect(result[0].sku).toBe('MIN-01');
    });
  });

  describe('getStockValuation', () => {
    it('should return asset valuation (HPP), potential sales, and low/out of stock items from /api/reports/retail', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        totalValuasiAset: 260000,
        totalValuasiHpp: 260000,
        potensiPenjualan: 315000,
        labaBruto: 55000,
        kritisCount: 2,
        items: [
          { id: 'p1', sku: 'SKU-001', name: 'Produk Normal', stock: 20, status: 'aman' },
          { id: 'p2', sku: 'SKU-002', name: 'Produk Kritis', stock: 3, status: 'kritis' },
          { id: 'p3', sku: 'SKU-003', name: 'Produk Habis', stock: 0, status: 'habis' },
        ],
      });

      const stock = await getStockValuation();

      expect(apiFetch).toHaveBeenCalledWith('/api/reports/retail?section=stock_valuation', {
        method: 'GET',
      });
      expect(stock.totalValuasiAset).toBe(260000);
      expect(stock.totalValuasiHpp).toBe(260000);
      expect(stock.potensiPenjualan).toBe(315000);
      expect(stock.labaBruto).toBe(55000);
      expect(stock.kritisCount).toBe(2);
      expect(stock.items).toHaveLength(3);
      expect(stock.items[0].status).toBe('aman');
      expect(stock.items[1].status).toBe('kritis');
      expect(stock.items[2].status).toBe('habis');
    });

    it('should sanitize null, undefined, NaN, and missing numeric fields via sanitizeNumber', async () => {
      expect(sanitizeNumber('invalid_number')).toBe(0);
      expect(sanitizeNumber(null)).toBe(0);
      expect(sanitizeNumber(undefined)).toBe(0);
      expect(sanitizeNumber(NaN)).toBe(0);
      expect(sanitizeNumber('125000')).toBe(125000);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        totalValuasiAset: NaN,
        potensiPenjualan: undefined,
        labaBruto: null as any,
        kritisCount: '' as any,
      });

      const stock = await getStockValuation('cat-1', 'low');

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/reports/retail?section=stock_valuation&category_id=cat-1&stock_status=low',
        { method: 'GET' }
      );
      expect(stock.totalValuasiAset).toBe(0);
      expect(stock.totalValuasiHpp).toBe(0);
      expect(stock.potensiPenjualan).toBe(0);
      expect(stock.labaBruto).toBe(0);
      expect(stock.kritisCount).toBe(0);
      expect(stock.items).toEqual([]);
    });

    it('should preserve clamped single-item valuation bounded by MAX_SINGLE_ITEM_VALUATION', async () => {
      expect(MAX_SINGLE_ITEM_VALUATION).toBe(1000000000);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        totalValuasiAset: MAX_SINGLE_ITEM_VALUATION,
        totalValuasiHpp: MAX_SINGLE_ITEM_VALUATION,
        potensiPenjualan: MAX_SINGLE_ITEM_VALUATION,
        labaBruto: 0,
        kritisCount: 0,
        items: [{ id: 'p-extreme', valuasiAset: MAX_SINGLE_ITEM_VALUATION }],
      });

      const stock = await getStockValuation();
      expect(stock.totalValuasiAset).toBe(1000000000);
      expect(stock.potensiPenjualan).toBe(1000000000);
      expect(stock.items[0].valuasiAset).toBe(1000000000);
    });
  });

  describe('getSaleReceiptDetail', () => {
    it('should fetch receipt detail from /api/pos/sales/:id and reject blank IDs', async () => {
      await expect(getSaleReceiptDetail('   ')).rejects.toThrow('ID transaksi tidak valid.');

      const mockReceipt = {
        id: 'sale-99',
        sale_number: 'POS2612-0099',
        invoice_number: 'POS2612-0099',
        transaction_date: '2026-12-01',
        created_at: '2026-12-01T08:00:00.000Z',
        completed_at: '2026-12-01T08:00:00.000Z',
        cashier_name: 'Kasir Budi',
        member: null,
        subtotal: 50000,
        discount: 0,
        total_amount: 50000,
        paid_cash: 50000,
        paid_deposit: 0,
        paid_credit: 0,
        cash_received: 50000,
        change_amount: 0,
        payment_scheme: 'cash',
        sale_status: 'completed',
        items: [],
      };

      vi.mocked(apiFetch).mockResolvedValueOnce({ receipt: mockReceipt });

      const receipt = await getSaleReceiptDetail('sale-99');
      expect(apiFetch).toHaveBeenCalledWith('/api/pos/sales/sale-99', { method: 'GET' });
      expect(receipt).toEqual(mockReceipt);
    });
  });
});
