import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getEndOfDayReport,
  getFastMovingProducts,
  getStockValuation,
  getShiftReconciliationReport,
  enrichShiftsWithLiveCashSales,
  getSaleReceiptDetail,
  loadSyncedRetailEod,
  loadSyncedFastMovingProducts,
  getSyncedStockValuation,
  computeStockValuationFromProducts,
  computeEodTotalsFromTransactions,
  filterRetailTransactions,
  paginateRetailTransactions,
  importHistoricalSalesBatch,
  sanitizeNumber,
  MAX_SINGLE_ITEM_VALUATION,
  MAX_REASONABLE_STOCK,
  MAX_REASONABLE_UNIT_PRICE,
} from './retail-report.service';
import { apiFetch, ApiError } from '../lib/apiClient';
import * as cashierShiftService from './cashierShiftService';
import { getDataOrigin, markDataOrigin } from '../utils/dataOrigin';
import * as masterSyncCache from '../utils/masterSyncCache';
import {
  buildRetailPeriodKey,
  getTodayJakartaYmd,
  readCachedReceiptDetail,
  readCachedRetailPeriod,
  RETAIL_REPORT_COOLDOWN_MS,
  writeCachedRetailPeriod,
} from '../utils/retailReportCache';
import { loadSyncedProductsCatalog } from './productService';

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
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockReset();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    await masterSyncCache.clearAllMasterSyncCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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

    it('caches receipt lazily in sale_receipt:${saleId} with 0 D1 reads on repeat open and supports forceRefresh', async () => {
      const mockReceipt = {
        id: 'sale-lazy-1',
        sale_number: 'POS2612-0101',
        invoice_number: 'POS2612-0101',
        transaction_date: '2026-12-10',
        created_at: '2026-12-10T08:00:00.000Z',
        completed_at: '2026-12-10T08:00:00.000Z',
        cashier_name: 'Kasir Ani',
        member: {
          id: 'm-1',
          nomor_referensi: 'REF-1',
          nrp: '880011',
          nama: 'Siti',
          satker: 'Logistik',
        },
        subtotal: 75000,
        discount: 0,
        total_amount: 75000,
        paid_cash: 75000,
        paid_deposit: 0,
        paid_credit: 0,
        cash_received: 100000,
        change_amount: 25000,
        payment_scheme: 'cash',
        sale_status: 'completed',
        items: [
          {
            id: 'item-1',
            product_id: 'prod-1',
            product_name: 'Beras 5kg',
            barcode: '899001',
            unit: 'zak',
            qty: 1,
            unit_price: 75000,
            subtotal: 75000,
          },
        ],
      };

      vi.mocked(apiFetch).mockResolvedValueOnce({ receipt: mockReceipt });

      const first = await getSaleReceiptDetail('sale-lazy-1');
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(getDataOrigin(first)).toBe('D1_LIVE');
      expect(first).toEqual(mockReceipt);

      const second = await getSaleReceiptDetail('sale-lazy-1');
      expect(apiFetch).toHaveBeenCalledTimes(1); // 0 extra D1 calls!
      expect(getDataOrigin(second)).toBe('INDEXEDDB_CACHE');
      expect(second).toEqual(mockReceipt);

      const cachedRaw = await readCachedReceiptDetail('sale-lazy-1');
      expect(cachedRaw?.id).toBe('sale-lazy-1');

      // forceRefresh bypasses cache
      vi.mocked(apiFetch).mockResolvedValueOnce({ receipt: { ...mockReceipt, cashier_name: 'Kasir Ani (Sync)' } });
      const refreshed = await getSaleReceiptDetail('sale-lazy-1', { forceRefresh: true });
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(getDataOrigin(refreshed)).toBe('D1_LIVE');
      expect(refreshed.cashier_name).toBe('Kasir Ani (Sync)');
    });
  });

  describe('Phase 122 Period-Scoped Cache, Delta Sync, Stock Valuation, & Targeted Invalidation', () => {
    it('loadSyncedRetailEod serves historical periods from cache with 0 D1 reads across loads', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        sync_mode: 'full',
        server_max_created_at: '2025-11-15T12:00:00.000Z',
        transactions: [
          {
            id: 'hist-1',
            sale_number: 'POS2511-001',
            transaction_date: '2025-11-15',
            created_at: '2025-11-15T12:00:00.000Z',
            total_amount: 120000,
            discount: 10000,
            subtotal: 130000,
            paid_cash: 70000,
            paid_deposit: 30000,
            paid_credit: 20000,
            payment_scheme: 'split',
            total_cogs: 90000,
            gross_profit: 30000,
          },
        ],
        shifts: [
          {
            id: 'shift-hist-1',
            cashier_id: 'c-1',
            shift_number: 'SHF-HIST',
            opened_at: '2025-11-15T01:00:00.000Z',
            closed_at: '2025-11-15T13:00:00.000Z',
            initial_cash: 100000,
            cash_sales: 70000,
            expected_cash: 170000,
            actual_cash: 170000,
            difference: 0,
            status: 'closed',
          },
        ],
      });

      const first = await loadSyncedRetailEod('2025-11-15', '2025-11-15');
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(first.syncMeta.isHistorical).toBe(true);
      expect(first.syncMeta.source).toBe('network');
      expect(first.syncMeta.syncMode).toBe('full');
      expect(getDataOrigin(first.report.transactions[0])).toBe('D1_LIVE');
      expect(first.report.totalOmzet).toBe(120000);
      expect(first.report.totalHpp).toBe(90000);
      expect(first.report.labaKotor).toBe(30000);

      const second = await loadSyncedRetailEod('2025-11-15', '2025-11-15');
      expect(apiFetch).toHaveBeenCalledTimes(1); // 0 D1 reads!
      expect(second.syncMeta.source).toBe('cache');
      expect(second.syncMeta.syncMode).toBe('cache');
      expect(second.syncMeta.deltaCount).toBe(0);
      expect(getDataOrigin(second.report.transactions[0])).toBe('INDEXEDDB_CACHE');
      expect(getDataOrigin(second.shifts[0])).toBe('INDEXEDDB_CACHE');
      expect(second.report.totalOmzet).toBe(120000);
    });

    it('loadSyncedRetailEod honors 15s cooldown on active periods and delta-syncs via created_after when expired', async () => {
      let nowMs = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

      const today = getTodayJakartaYmd(new Date(nowMs));
      const initialCursor = `${today}T03:00:00.000Z`;

      vi.mocked(apiFetch).mockResolvedValueOnce({
        sync_mode: 'full',
        server_max_created_at: initialCursor,
        transactions: [
          {
            id: 'tx-active-1',
            sale_number: 'POS-TODAY-1',
            shift_id: 'shift-active-1',
            transaction_date: today,
            created_at: initialCursor,
            subtotal: 50000,
            discount: 0,
            total_amount: 50000,
            paid_cash: 50000,
            paid_deposit: 0,
            paid_credit: 0,
            payment_scheme: 'cash',
            total_cogs: 35000,
            gross_profit: 15000,
          },
        ],
        shifts: [
          {
            id: 'shift-active-1',
            cashier_id: 'c-1',
            shift_number: 'SHF-TODAY-1',
            opened_at: `${today}T01:00:00.000Z`,
            closed_at: null,
            initial_cash: 100000,
            cash_sales: 50000,
            deposit_sales: 0,
            credit_sales: 0,
            non_cash_sales: 0,
            total_sales: 50000,
            transaction_count: 1,
            expected_cash: 150000,
            actual_cash: 0,
            difference: 0,
            status: 'open',
          },
        ],
      });

      const first = await loadSyncedRetailEod(today, today);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(first.syncMeta.isHistorical).toBe(false);
      expect(first.syncMeta.source).toBe('network');

      // Within 15s cooldown -> 0 D1 reads
      nowMs += 5_000;
      const cooldownHit = await loadSyncedRetailEod(today, today);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(cooldownHit.syncMeta.source).toBe('cache');
      expect(getDataOrigin(cooldownHit.report.transactions[0])).toBe('INDEXEDDB_CACHE');

      // After 15s cooldown -> delta sync via ?created_after=
      nowMs += RETAIL_REPORT_COOLDOWN_MS + 1_000;
      const nextCursor = `${today}T06:00:00.000Z`;
      vi.mocked(apiFetch).mockResolvedValueOnce({
        sync_mode: 'delta',
        delta: true,
        server_max_created_at: nextCursor,
        transactions: [
          {
            id: 'tx-active-2',
            sale_number: 'POS-TODAY-2',
            shift_id: 'shift-active-1',
            transaction_date: today,
            created_at: nextCursor,
            subtotal: 30000,
            discount: 0,
            total_amount: 30000,
            paid_cash: 20000,
            paid_deposit: 10000,
            paid_credit: 0,
            payment_scheme: 'split',
            total_cogs: 21000,
            gross_profit: 9000,
          },
        ],
        shifts: [],
      });

      const deltaRes = await loadSyncedRetailEod(today, today);
      expect(apiFetch).toHaveBeenCalledTimes(2);
      const secondUrl = String(vi.mocked(apiFetch).mock.calls[1]?.[0]);
      expect(secondUrl).toContain(`created_after=${encodeURIComponent(initialCursor)}`);
      expect(deltaRes.syncMeta.syncMode).toBe('delta');
      expect(deltaRes.syncMeta.source).toBe('network');
      expect(deltaRes.report.transactions.map((t) => t.id)).toEqual([
        'tx-active-2',
        'tx-active-1',
      ]);
      expect(getDataOrigin(deltaRes.report.transactions.find((t) => t.id === 'tx-active-2'))).toBe(
        'D1_LIVE'
      );
      expect(getDataOrigin(deltaRes.report.transactions.find((t) => t.id === 'tx-active-1'))).toBe(
        'INDEXEDDB_CACHE'
      );
      // KPI totals recomputed in memory
      expect(deltaRes.report.totalOmzet).toBe(80000);
      expect(deltaRes.report.paidCash).toBe(70000);
      expect(deltaRes.report.paidDeposit).toBe(10000);
      expect(deltaRes.report.totalHpp).toBe(56000);
      expect(deltaRes.report.labaKotor).toBe(24000);
      // Open shift recomputed in memory
      expect(deltaRes.shifts[0].cash_sales).toBe(70000);
      expect(deltaRes.shifts[0].expected_cash).toBe(170000);
      expect(deltaRes.shifts[0].transaction_count).toBe(2);
      expect(getDataOrigin(deltaRes.shifts[0])).toBe('D1_LIVE');
    });

    it('loadSyncedFastMovingProducts caches per period and invalidates after EOD delta sales arrive', async () => {
      let nowMs = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
      const today = getTodayJakartaYmd(new Date(nowMs));

      // Seed EOD first
      vi.mocked(apiFetch).mockResolvedValueOnce({
        server_max_created_at: `${today}T02:00:00.000Z`,
        transactions: [],
        shifts: [],
      });
      await loadSyncedRetailEod(today, today);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        fast_moving: [
          {
            rank: 1,
            sku: 'BRS-1',
            name: 'Beras',
            category: 'Sembako',
            qty: 4,
            omzet: 260000,
            hpp: 220000,
            labaKotor: 40000,
            margin: 15.38,
          },
        ],
      });

      const first = await loadSyncedFastMovingProducts(today, today);
      expect(first.source).toBe('network');
      expect(getDataOrigin(first.items[0])).toBe('D1_LIVE');
      expect(apiFetch).toHaveBeenCalledTimes(2);

      // Repeat view within cooldown hits cache (0 D1 reads)
      nowMs += 3_000;
      const second = await loadSyncedFastMovingProducts(today, today);
      expect(second.source).toBe('cache');
      expect(getDataOrigin(second.items[0])).toBe('INDEXEDDB_CACHE');
      expect(apiFetch).toHaveBeenCalledTimes(2);

      // EOD delta brings 1 new transaction -> fastMoving cache invalidated
      nowMs += RETAIL_REPORT_COOLDOWN_MS + 1_000;
      vi.mocked(apiFetch).mockResolvedValueOnce({
        server_max_created_at: `${today}T05:00:00.000Z`,
        transactions: [
          {
            id: 'tx-fm-delta',
            transaction_date: today,
            created_at: `${today}T05:00:00.000Z`,
            total_amount: 65000,
            paid_cash: 65000,
            payment_scheme: 'cash',
          },
        ],
        shifts: [],
      });
      await loadSyncedRetailEod(today, today);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        fast_moving: [
          {
            rank: 1,
            sku: 'BRS-1',
            name: 'Beras',
            category: 'Sembako',
            qty: 5,
            omzet: 325000,
            hpp: 275000,
            labaKotor: 50000,
            margin: 15.38,
          },
        ],
      });
      const third = await loadSyncedFastMovingProducts(today, today);
      expect(third.source).toBe('network');
      expect(third.items[0].qty).toBe(5);
      expect(apiFetch).toHaveBeenCalledTimes(4);
    });

    it('getSyncedStockValuation computes StockValuation in-memory from warm products catalog with 0 stock_valuation D1 calls and preserves per-row DataOrigin', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(
            JSON.stringify({
              versions: { products: 3 },
              updatedAt: { products: '2026-12-16T01:00:00.000Z' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );

      vi.mocked(apiFetch).mockResolvedValueOnce({
        sync_version: 3,
        server_max_updated_at: '2026-12-16T01:00:00.000Z',
        products: [
          {
            id: 'prod-aman',
            sku: 'SKU-A',
            name: 'Gula Pasir',
            category_id: 'cat-1',
            category_name: 'Sembako',
            unit: 'kg',
            buy_price: 15000,
            sell_price: 18000,
            stock: 20,
            min_stock_alert: 5,
            is_active: true,
            updated_at: '2026-12-16T01:00:00.000Z',
          },
          {
            id: 'prod-kritis',
            sku: 'SKU-B',
            name: 'Minyak',
            category_id: 'cat-1',
            category_name: 'Sembako',
            unit: 'ltr',
            buy_price: 14000,
            sell_price: 17000,
            stock: 3,
            min_stock_alert: 5,
            is_active: true,
            updated_at: '2026-12-16T01:00:00.000Z',
          },
          {
            id: 'prod-habis',
            sku: 'SKU-C',
            name: 'Teh',
            category_id: 'cat-2',
            category_name: 'Minuman',
            unit: 'box',
            buy_price: 5000,
            sell_price: 7000,
            stock: 0,
            min_stock_alert: 2,
            is_active: true,
            updated_at: '2026-12-16T01:00:00.000Z',
          },
          {
            id: 'prod-inactive',
            sku: 'SKU-OFF',
            name: 'Nonaktif',
            category_id: 'cat-1',
            unit: 'pcs',
            buy_price: 10000,
            sell_price: 12000,
            stock: 50,
            min_stock_alert: 5,
            is_active: false,
            updated_at: '2026-12-16T01:00:00.000Z',
          },
        ],
      });

      // Warm 'products' cache
      await loadSyncedProductsCatalog({ activeOnly: true });
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // 1. Warm cache hit -> 0 D1 calls, computes accurate StockValuation in-memory
      const { valuation: warmVal, syncMeta: warmMeta } = await getSyncedStockValuation();
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(warmMeta.source).toBe('cache');
      expect(warmVal.items).toHaveLength(3); // inactive excluded
      expect(warmVal.kritisCount).toBe(2); // prod-kritis + prod-habis
      expect(warmVal.totalValuasiAset).toBe(342000); // 20*15000 + 3*14000
      expect(warmVal.potensiPenjualan).toBe(411000); // 20*18000 + 3*17000
      expect(warmVal.labaBruto).toBe(69000);

      // 2. Delta sync on products (version unchanged -> ?updated_after= returns 1 updated product)
      vi.mocked(apiFetch).mockResolvedValueOnce({
        delta: true,
        sync_version: 3,
        server_max_updated_at: '2026-12-16T02:00:00.000Z',
        items: [
          {
            id: 'prod-aman',
            sku: 'SKU-A',
            name: 'Gula Pasir',
            category_id: 'cat-1',
            category_name: 'Sembako',
            unit: 'kg',
            buy_price: 15000,
            sell_price: 18000,
            stock: 25,
            min_stock_alert: 5,
            is_active: true,
            updated_at: '2026-12-16T02:00:00.000Z',
          },
        ],
      });

      const { valuation, syncMeta } = await getSyncedStockValuation({ forceDeltaCheck: true });
      expect(apiFetch).toHaveBeenCalledTimes(2);
      expect(String(vi.mocked(apiFetch).mock.calls[1]?.[0])).toContain('/api/products?updated_after=');
      expect(vi.mocked(apiFetch).mock.calls.every((c) => !String(c[0]).includes('stock_valuation'))).toBe(true);
      expect(syncMeta.syncMode).toBe('delta');
      expect(valuation.items).toHaveLength(3);
      expect(valuation.kritisCount).toBe(2);
      // 25*15000 + 3*14000 + 0 = 375000 + 42000 = 417000
      expect(valuation.totalValuasiAset).toBe(417000);
      expect(valuation.totalValuasiHpp).toBe(417000);
      // 25*18000 + 3*17000 + 0 = 450000 + 51000 = 501000
      expect(valuation.potensiPenjualan).toBe(501000);
      expect(valuation.labaBruto).toBe(84000);

      const amanItem = valuation.items.find((i) => i.id === 'prod-aman');
      const kritisItem = valuation.items.find((i) => i.id === 'prod-kritis');
      const habisItem = valuation.items.find((i) => i.id === 'prod-habis');
      expect(amanItem.status).toBe('aman');
      expect(kritisItem.status).toBe('kritis');
      expect(habisItem.status).toBe('habis');
      expect(getDataOrigin(amanItem)).toBe('D1_LIVE');
      expect(getDataOrigin(kritisItem)).toBe('INDEXEDDB_CACHE');

      // Filter by stockStatus='out' & guardrail bounds check
      const outOnly = computeStockValuationFromProducts(
        [
          {
            id: 'extreme',
            sku: 'EXT',
            name: 'Extreme',
            unit: 'pcs',
            buy_price: MAX_REASONABLE_UNIT_PRICE * 2,
            sell_price: MAX_REASONABLE_UNIT_PRICE * 2,
            stock: MAX_REASONABLE_STOCK * 2,
            min_stock_alert: 1,
            is_active: true,
          },
          {
            id: 'out-1',
            sku: 'OUT',
            name: 'Habis',
            unit: 'pcs',
            buy_price: 1000,
            sell_price: 2000,
            stock: 0,
            min_stock_alert: 1,
            is_active: true,
          },
        ],
        { stockStatus: 'out' }
      );
      expect(outOnly.items.map((i) => i.id)).toEqual(['out-1']);
      const fullGuard = computeStockValuationFromProducts([
        {
          id: 'extreme',
          sku: 'EXT',
          name: 'Extreme',
          unit: 'pcs',
          buy_price: MAX_REASONABLE_UNIT_PRICE * 2,
          sell_price: MAX_REASONABLE_UNIT_PRICE * 2,
          stock: MAX_REASONABLE_STOCK * 2,
          min_stock_alert: 1,
          is_active: true,
        },
      ]);
      expect(fullGuard.items[0].valuasiAset).toBe(MAX_SINGLE_ITEM_VALUATION);
    });

    it('importHistoricalSalesBatch invalidates only overlapping retail periods without touching anggota or products when createdProducts === 0', async () => {
      await writeCachedRetailPeriod({
        periodKey: buildRetailPeriodKey('2026-08-01', '2026-08-31'),
        startDate: '2026-08-01',
        endDate: '2026-08-31',
        cashierId: 'all',
        transactions: [{ id: 'aug-tx' }],
        shifts: [],
        lastSalesCreatedAt: '2026-08-31T10:00:00.000Z',
        syncedAt: '2026-08-31T10:00:00.000Z',
        lastCheckedAt: 1000,
      });
      await writeCachedRetailPeriod({
        periodKey: buildRetailPeriodKey('2026-09-01', '2026-09-30'),
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        cashierId: 'all',
        transactions: [{ id: 'sep-tx' }],
        shifts: [],
        lastSalesCreatedAt: '2026-09-30T10:00:00.000Z',
        syncedAt: '2026-09-30T10:00:00.000Z',
        lastCheckedAt: 1000,
      });

      const invalidateMasterSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        importedInvoices: 1,
        skippedExistingInvoices: 0,
        importedItems: 1,
        createdProducts: 0,
        replacedInvoices: 0,
        syncedCashFlowCount: 0,
      });

      await importHistoricalSalesBatch([
        {
          notaNo: 'HIST-0815',
          saleDate: '2026-08-15',
          totalAmount: 50000,
          totalQty: 1,
          items: [
            {
              sku: 'SKU-1',
              name: 'Beras',
              quantity: 1,
              salePrice: 50000,
              buyPrice: 40000,
              subtotal: 50000,
            },
          ],
        },
      ]);

      expect(invalidateMasterSpy).not.toHaveBeenCalledWith('products');
      expect(invalidateMasterSpy).not.toHaveBeenCalledWith('anggota');
      expect(await readCachedRetailPeriod(buildRetailPeriodKey('2026-08-01', '2026-08-31'))).toBeNull();
      expect(
        await readCachedRetailPeriod(buildRetailPeriodKey('2026-09-01', '2026-09-30'))
      ).not.toBeNull();
    });

    it('pure helpers filterRetailTransactions, paginateRetailTransactions, and computeEodTotalsFromTransactions preserve DataOrigin and aggregate accurately', () => {
      const tx1 = markDataOrigin(
        {
          id: 't1',
          sale_number: 'POS-001',
          cashier_name: 'Andi',
          anggota: { nama: 'Siti Aminah', nrp: '112233', satker: 'Koperasi' },
          total_amount: 100000,
          discount: 5000,
          subtotal: 105000,
          paid_cash: 60000,
          paid_deposit: 25000,
          paid_credit: 15000,
          payment_scheme: 'split',
          total_cogs: 75000,
        },
        'INDEXEDDB_CACHE'
      );
      const tx2 = markDataOrigin(
        {
          id: 't2',
          sale_number: 'POS-002',
          cashier_name: 'Budi',
          anggota: null,
          total_amount: 40000,
          discount: 0,
          subtotal: 40000,
          paid_cash: 40000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          total_cogs: 30000,
        },
        'D1_LIVE'
      );

      const filtered = filterRetailTransactions([tx1, tx2], 'siti');
      expect(filtered.map((t) => t.id)).toEqual(['t1']);
      expect(getDataOrigin(filtered[0])).toBe('INDEXEDDB_CACHE');

      const paged = paginateRetailTransactions([tx1, tx2], 2, 1);
      expect(paged).toMatchObject({
        totalItems: 2,
        totalPages: 2,
        safePage: 2,
        startIndex: 1,
        endIndex: 2,
      });
      expect(paged.items.map((t) => t.id)).toEqual(['t2']);
      expect(getDataOrigin(paged.items[0])).toBe('D1_LIVE');

      expect(computeEodTotalsFromTransactions([tx1, tx2])).toEqual({
        totalOmzet: 140000,
        totalDiscount: 5000,
        totalSubtotal: 145000,
        paidCash: 100000,
        paidDeposit: 25000,
        paidCredit: 15000,
        totalHpp: 105000,
        labaKotor: 35000,
      });
    });
  });
});
