import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  openShift,
  getActiveShift,
  getShiftSalesSummary,
  closeShift,
  getShiftHistory,
  generateShiftNumber,
  resetLocalShiftState,
  ACTIVE_SHIFT_STORAGE_KEY,
  SHIFT_HISTORY_STORAGE_KEY,
} from './cashierShiftService';
import { apiFetch, ApiError } from '../lib/apiClient';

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

// Mock localStorage
const mockStorage: Record<string, string> = {};
const localStorageMock = {
  getItem: vi.fn((key: string) => mockStorage[key] || null),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = value.toString();
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    for (const key in mockStorage) {
      delete mockStorage[key];
    }
  }),
};

Object.defineProperty(globalThis, 'localStorage', {
  value: localStorageMock,
  writable: true,
});

describe('cashierShiftService (Cloudflare D1 /api/pos/shifts)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    resetLocalShiftState();
  });

  describe('generateShiftNumber', () => {
    it('should generate shift number matching pattern SHF-YYYYMMDD-HHMMSS', () => {
      const fixedDate = new Date(2026, 9, 28, 8, 30, 0); // Oct 28, 2026 08:30:00
      const shiftNum = generateShiftNumber(fixedDate);
      expect(shiftNum).toBe('SHF-20261028-083000');
    });
  });

  describe('openShift & getActiveShift', () => {
    it('should open shift via POST /api/pos/shifts and persist active shift to localStorage', async () => {
      const openedAt = '2026-10-28T01:00:00.000Z';
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          id: 'shift-uuid-1',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-20261028-080000',
          opened_at: openedAt,
          initial_cash: 200000,
          cash_sales: 0,
          expected_cash: 200000,
          actual_cash: 0,
          difference: 0,
          status: 'open',
          notes: 'Shift Pagi',
          created_at: openedAt,
        },
      });

      const shift = await openShift({
        cashierId: 'cashier-1',
        initialCash: 200000,
        notes: 'Shift Pagi',
        cashierName: 'Budi Santoso',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/pos/shifts', {
        method: 'POST',
        body: JSON.stringify({
          cashier_id: 'cashier-1',
          initial_cash: 200000,
          notes: 'Shift Pagi',
        }),
      });
      expect(shift.initial_cash).toBe(200000);
      expect(shift.status).toBe('open');
      expect(shift.cashier_name).toBe('Budi Santoso');
      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        ACTIVE_SHIFT_STORAGE_KEY,
        expect.stringContaining('shift-uuid-1')
      );
    });

    it('should throw error when opening a shift if cashier already has an active open shift', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(409, 'Kasir masih memiliki shift aktif yang belum ditutup.')
      );

      await expect(
        openShift({
          cashierId: 'cashier-1',
          initialCash: 150000,
        })
      ).rejects.toThrow(/masih memiliki shift aktif/);
      expect(mockStorage[ACTIVE_SHIFT_STORAGE_KEY]).toBeUndefined();
    });

    it('should fetch active shift from GET /api/pos/shifts and clear local cache when server returns null', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          id: 'shift-remote-1',
          cashier_id: 'cashier-99',
          shift_number: 'SHF-REMOTE-01',
          status: 'open',
          initial_cash: 250000,
          cash_sales: 50000,
          opened_at: '2026-10-28T01:00:00.000Z',
        },
      });

      const active = await getActiveShift('cashier-99');
      expect(apiFetch).toHaveBeenCalledWith('/api/pos/shifts?active=true&cashier_id=cashier-99', {
        method: 'GET',
      });
      expect(active?.shift_number).toBe('SHF-REMOTE-01');
      expect(active?.expected_cash).toBe(300000);

      vi.mocked(apiFetch).mockResolvedValueOnce({ shift: null });
      const none = await getActiveShift();
      expect(apiFetch).toHaveBeenLastCalledWith('/api/pos/shifts?active=true', { method: 'GET' });
      expect(none).toBeNull();
      expect(mockStorage[ACTIVE_SHIFT_STORAGE_KEY]).toBeUndefined();
    });

    it('should gracefully fallback to localStorage active shift if /api/pos/shifts fails', async () => {
      const mockActive = {
        id: 'local-shift-1',
        cashier_id: 'cashier-99',
        shift_number: 'SHF-LOCAL-01',
        status: 'open',
        initial_cash: 300000,
        opened_at: new Date().toISOString(),
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(mockActive);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network offline'));

      const active = await getActiveShift('cashier-99');
      expect(active).not.toBeNull();
      expect(active?.shift_number).toBe('SHF-LOCAL-01');
      expect(active?.initial_cash).toBe(300000);
    });

    it('should propagate error without creating bogus local shift when /api/pos/shifts POST fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'D1 connection error'));

      await expect(
        openShift({
          cashierId: 'cashier-offline',
          initialCash: 120000,
          notes: 'Shift Darurat Offline',
        })
      ).rejects.toThrow('D1 connection error');
      expect(mockStorage[ACTIVE_SHIFT_STORAGE_KEY]).toBeUndefined();
    });
  });

  describe('getShiftSalesSummary', () => {
    it('should return summary metrics from /api/pos/shifts?shift_id=... accurately', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          id: 'shift-10',
          initial_cash: 100000,
          status: 'open',
        },
        summary: {
          shiftId: 'shift-10',
          initialCash: 100000,
          cashSales: 80000, // 50k + 30k
          depositSales: 20000,
          creditSales: 75000,
          nonCashSales: 95000,
          totalSales: 175000,
          expectedCash: 180000, // 100k + 80k
          actualCash: 0,
          difference: 0,
          transactionCount: 3,
        },
      });

      const summary = await getShiftSalesSummary('shift-10');

      expect(apiFetch).toHaveBeenCalledWith('/api/pos/shifts?shift_id=shift-10', {
        method: 'GET',
      });
      expect(summary.initialCash).toBe(100000);
      expect(summary.cashSales).toBe(80000);
      expect(summary.depositSales).toBe(20000);
      expect(summary.creditSales).toBe(75000);
      expect(summary.nonCashSales).toBe(95000);
      expect(summary.totalSales).toBe(175000);
      expect(summary.expectedCash).toBe(180000);
      expect(summary.transactionCount).toBe(3);
    });

    it('should map summary from res.shift when res.summary is omitted', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          id: 'shift-11',
          cashier_id: 'cashier-1',
          shift_number: 'SHF-11',
          initial_cash: 100000,
          cash_sales: 20900,
          non_cash_sales: 0,
          total_sales: 20900,
          transaction_count: 1,
          status: 'open',
        },
      });

      const summary = await getShiftSalesSummary('shift-11');

      expect(summary.initialCash).toBe(100000);
      expect(summary.cashSales).toBe(20900);
      expect(summary.expectedCash).toBe(120900);
      expect(summary.transactionCount).toBe(1);
    });

    it('should protect cash drawer: pure paid_deposit transactions must not inflate cashSales or expectedCash', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: { id: 'shift-deposit-guard', initial_cash: 150000, status: 'open' },
        summary: {
          shiftId: 'shift-deposit-guard',
          initialCash: 150000,
          cashSales: 0,
          depositSales: 85000,
          creditSales: 0,
          nonCashSales: 85000,
          totalSales: 85000,
          expectedCash: 150000, // physical drawer remains identical to initialCash
          actualCash: 0,
          difference: 0,
          transactionCount: 1,
        },
      });

      const summary = await getShiftSalesSummary('shift-deposit-guard');

      expect(summary.initialCash).toBe(150000);
      expect(summary.cashSales).toBe(0);
      expect(summary.depositSales).toBe(85000);
      expect(summary.nonCashSales).toBe(85000);
      expect(summary.totalSales).toBe(85000);
      expect(summary.expectedCash).toBe(150000);
      expect(summary.transactionCount).toBe(1);
    });

    it('should isolate deposit from cash on split payment: only actual cash portion enters drawer', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: { id: 'shift-split-guard', initial_cash: 200000, status: 'open' },
        summary: {
          shiftId: 'shift-split-guard',
          initialCash: 200000,
          cashSales: 35000,
          depositSales: 65000,
          creditSales: 0,
          nonCashSales: 65000,
          totalSales: 100000,
          expectedCash: 235000, // 200k + 35k
          actualCash: 0,
          difference: 0,
          transactionCount: 1,
        },
      });

      const summary = await getShiftSalesSummary('shift-split-guard');

      expect(summary.initialCash).toBe(200000);
      expect(summary.cashSales).toBe(35000);
      expect(summary.depositSales).toBe(65000);
      expect(summary.nonCashSales).toBe(65000);
      expect(summary.totalSales).toBe(100000);
      expect(summary.expectedCash).toBe(235000);
      expect(summary.transactionCount).toBe(1);
    });

    it('should fallback to local active shift cache when API D1 fails', async () => {
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify({
        id: 'shift-local-fallback',
        cashier_id: 'cashier-1',
        shift_number: 'SHF-LOC-1',
        opened_at: '2026-10-28T08:00:00Z',
        initial_cash: 50000,
        cash_sales: 19000,
        expected_cash: 69000,
        actual_cash: 0,
        difference: 0,
        transaction_count: 1,
        status: 'open',
      });

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network offline'));

      const summary = await getShiftSalesSummary('shift-local-fallback');
      expect(summary.initialCash).toBe(50000);
      expect(summary.cashSales).toBe(19000);
      expect(summary.expectedCash).toBe(69000);
      expect(summary.transactionCount).toBe(1);
    });
  });

  describe('closeShift', () => {
    it('should close shift via PATCH /api/pos/shifts, reconcile surplus variance, and update localStorage', async () => {
      const activeShift = {
        id: 'shift-close-1',
        cashier_id: 'cashier-1',
        shift_number: 'SHF-20261028-120000',
        opened_at: '2026-10-28T08:00:00Z',
        initial_cash: 100000,
        status: 'open',
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(activeShift);

      // expectedCash = initialCash(100k) + cashSales(150k) = 250k.
      // actualCash = 255k -> surplus 5k.
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          ...activeShift,
          closed_at: '2026-10-28T16:00:00Z',
          cash_sales: 150000,
          expected_cash: 250000,
          actual_cash: 255000,
          difference: 5000,
          status: 'closed',
          notes: 'Shift ditutup seimbang lebih 5rb',
        },
      });

      const closed = await closeShift({
        shiftId: 'shift-close-1',
        actualCash: 255000,
        notes: 'Shift ditutup seimbang lebih 5rb',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/pos/shifts', {
        method: 'PATCH',
        body: JSON.stringify({
          shift_id: 'shift-close-1',
          actual_cash: 255000,
          notes: 'Shift ditutup seimbang lebih 5rb',
        }),
      });
      expect(closed.status).toBe('closed');
      expect(closed.expected_cash).toBe(250000);
      expect(closed.actual_cash).toBe(255000);
      expect(closed.difference).toBe(5000);

      // Active shift cleared from storage, and history updated
      expect(mockStorage[ACTIVE_SHIFT_STORAGE_KEY]).toBeUndefined();
      expect(mockStorage[SHIFT_HISTORY_STORAGE_KEY]).toContain('shift-close-1');
    });

    it('should preserve negative cash variance when actualCash < expectedCash', async () => {
      const activeShift = {
        id: 'shift-deficit-1',
        cashier_id: 'cashier-1',
        shift_number: 'SHF-DEF-01',
        opened_at: '2026-10-28T08:00:00Z',
        initial_cash: 50000,
        status: 'open',
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(activeShift);

      // expectedCash = 50k + 100k = 150k. actualCash = 140k -> defisit -10k.
      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          ...activeShift,
          closed_at: '2026-10-28T16:00:00Z',
          cash_sales: 100000,
          expected_cash: 150000,
          actual_cash: 140000,
          difference: -10000,
          status: 'closed',
        },
      });

      const closed = await closeShift({
        shiftId: 'shift-deficit-1',
        actualCash: 140000,
      });

      expect(closed.difference).toBe(-10000);
      expect(closed.expected_cash).toBe(150000);
      expect(closed.actual_cash).toBe(140000);
    });

    it('should handle perfectly balanced cash (actualCash === expectedCash, difference = 0)', async () => {
      const activeShift = {
        id: 'shift-balanced-1',
        cashier_id: 'cashier-1',
        shift_number: 'SHF-BAL-01',
        opened_at: '2026-10-28T08:00:00Z',
        initial_cash: 100000,
        status: 'open',
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(activeShift);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          ...activeShift,
          closed_at: '2026-10-28T16:00:00Z',
          cash_sales: 200000,
          expected_cash: 300000,
          actual_cash: 300000,
          difference: 0,
          status: 'closed',
        },
      });

      const closed = await closeShift({
        shiftId: 'shift-balanced-1',
        actualCash: 300000,
      });

      expect(closed.status).toBe('closed');
      expect(closed.expected_cash).toBe(300000);
      expect(closed.actual_cash).toBe(300000);
      expect(closed.difference).toBe(0);
    });

    it('should propagate API error when PATCH /api/pos/shifts fails', async () => {
      const activeShift = {
        id: 'shift-offline-close',
        cashier_id: 'cashier-offline',
        shift_number: 'SHF-OFFLINE-01',
        opened_at: '2026-10-28T08:00:00Z',
        initial_cash: 100000,
        status: 'open',
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(activeShift);

      vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(500, 'Database disconnected'));

      await expect(
        closeShift({
          shiftId: 'shift-offline-close',
          actualCash: 100000,
        })
      ).rejects.toThrow('Database disconnected');
      expect(mockStorage[ACTIVE_SHIFT_STORAGE_KEY]).toBeDefined();
    });

    it('should keep drawer cash segregated from deposit sales and only send shift_id, actual_cash, notes on PATCH', async () => {
      const activeShift = {
        id: 'shift-breakdown-close',
        cashier_id: 'cashier-1',
        shift_number: 'SHF-BRK-01',
        opened_at: '2026-12-02T01:00:00Z',
        initial_cash: 100000,
        status: 'open',
      };
      mockStorage[ACTIVE_SHIFT_STORAGE_KEY] = JSON.stringify(activeShift);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        shift: {
          ...activeShift,
          closed_at: '2026-12-02T09:00:00Z',
          cash_sales: 50000,
          deposit_sales: 80000,
          credit_sales: 70000,
          non_cash_sales: 150000,
          total_sales: 200000,
          transaction_count: 3,
          expected_cash: 150000,
          actual_cash: 150000,
          difference: 0,
          status: 'closed',
        },
      });

      const closed = await closeShift({
        shiftId: 'shift-breakdown-close',
        actualCash: 150000,
      });

      expect(closed.cash_sales).toBe(50000);
      expect(closed.deposit_sales).toBe(80000);
      expect(closed.credit_sales).toBe(70000);
      expect(closed.non_cash_sales).toBe(150000);
      expect(closed.total_sales).toBe(200000);
      expect(closed.transaction_count).toBe(3);
      expect(closed.expected_cash).toBe(150000);

      const [, options] = vi.mocked(apiFetch).mock.calls[0];
      const patchPayload = JSON.parse(String(options?.body));
      expect(patchPayload).toEqual({
        shift_id: 'shift-breakdown-close',
        actual_cash: 150000,
      });
      expect(patchPayload).not.toHaveProperty('deposit_sales');
      expect(patchPayload).not.toHaveProperty('credit_sales');
      expect(patchPayload).not.toHaveProperty('non_cash_sales');
      expect(patchPayload).not.toHaveProperty('total_sales');
      expect(patchPayload).not.toHaveProperty('transaction_count');
    });
  });

  describe('getShiftHistory', () => {
    it('should retrieve closed shift list from GET /api/pos/shifts with date params', async () => {
      const mockHistory = [
        {
          id: 'shift-h1',
          cashier_id: 'cashier-1',
          cashier_name: 'Kasir Satu',
          shift_number: 'SHF-20261028-100000',
          opened_at: '2026-10-28T02:00:00.000Z',
          closed_at: '2026-10-28T06:00:00.000Z',
          initial_cash: 100000,
          cash_sales: 500000,
          expected_cash: 600000,
          actual_cash: 600000,
          difference: 0,
          status: 'closed',
        },
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({ shifts: mockHistory });

      const list = await getShiftHistory('2026-10-28', '2026-10-28');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/pos/shifts?start_date=2026-10-28&end_date=2026-10-28',
        { method: 'GET' }
      );
      expect(list.length).toBe(1);
      expect(list[0].cashier_name).toBe('Kasir Satu');
      expect(list[0].shift_number).toBe('SHF-20261028-100000');
    });

    it('should include early morning WIB (+07:00) shifts in local fallback when /api/pos/shifts fails', async () => {
      const wibShift = {
        id: 'shift-wib',
        cashier_id: 'cashier-1',
        cashier_name: 'Kasir Pagi',
        shift_number: 'SHF-20261114-063000',
        opened_at: '2026-11-13T23:30:00.000Z', // 06:30 WIB on 2026-11-14
        closed_at: '2026-11-13T23:45:00.000Z',
        initial_cash: 50000,
        cash_sales: 20000,
        expected_cash: 70000,
        actual_cash: 70000,
        difference: 0,
        status: 'closed',
      };

      vi.mocked(apiFetch).mockResolvedValueOnce({ shifts: [wibShift] });

      const list = await getShiftHistory('2026-11-14', '2026-11-14');
      expect(list).toHaveLength(1);
      expect(list[0].cashier_name).toBe('Kasir Pagi');

      // Also verify local fallback when API returns an error
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Offline'));

      const fallbackList = await getShiftHistory('2026-11-14', '2026-11-14');
      expect(fallbackList).toHaveLength(1);
      expect(fallbackList[0].id).toBe('shift-wib');
    });
  });
});
