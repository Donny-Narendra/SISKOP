import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  loanService,
  bulkSettleLoanInstallments,
  calculateTHPEligibility,
  MIN_REMAINING_THP,
  getActiveLoanTypes,
  computeRealRemainingPrincipal,
  computeEarliestUnpaidScheduleInfo,
  getActiveSameTypeLoanSummary,
  calculateGoodsMarkupScheduleSplit,
  calculateRepaymentPortions,
  rebalanceGoodsMarkupSchedulePortions,
  getSyncedActiveLoans,
  getRealtimeMemberLoans,
  cancelLoanPayment,
  batchFifoLoanRepayments,
  revertPendingLoan,
  getPrunableLoanSummaryYears,
  pruneArchivedLoanSummaries,
  buildVirtualSchedulesForLoanRow,
  clearApprovalLoansCache,
} from './loanService';
import { apiFetch } from '../lib/apiClient';
import { clearTierCache } from './savingsRateService';
import * as masterSyncCache from '../utils/masterSyncCache';
import { getDataOrigin } from '../utils/dataOrigin';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function mockGetMemberThpApis(options: {
  member: any;
  loans?: any[];
  deposits?: any[];
  tiers?: any[];
  types?: any[];
  memberRates?: any[];
}) {
  vi.mocked(apiFetch).mockImplementation(async (url: string) => {
    if (url.startsWith('/api/members/')) {
      return {
        member: options.member,
        deposits: options.deposits ?? [],
      };
    }
    if (url.startsWith('/api/loans?')) {
      return { loans: options.loans ?? [] };
    }
    if (url.startsWith('/api/deposits/rates')) {
      return { tiers: options.tiers ?? [] };
    }
    if (url.startsWith('/api/deposits/lebaran-rates')) {
      return { memberRates: options.memberRates ?? [] };
    }
    if (url.startsWith('/api/deposits/types')) {
      return { types: options.types ?? [] };
    }
    return {};
  });
}

describe('loanService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearTierCache();
    clearApprovalLoansCache();
  });

  describe('calculateTHPEligibility helper', () => {
    it('should return eligible with 0 shortfall when final remaining THP exceeds threshold', () => {
      const result = calculateTHPEligibility(5000000, 2000000);
      expect(result.finalRemainingThp).toBe(3000000);
      expect(result.isEligible).toBe(true);
      expect(result.shortfall).toBe(0);
    });

    it('should return eligible with 0 shortfall when final remaining THP exactly equals threshold', () => {
      const result = calculateTHPEligibility(3500000, 2000000);
      expect(result.finalRemainingThp).toBe(1500000);
      expect(result.isEligible).toBe(true);
      expect(result.shortfall).toBe(0);
    });

    it('should return ineligible with accurate positive shortfall when final remaining THP is below threshold', () => {
      const result = calculateTHPEligibility(3000000, 2000000);
      expect(result.finalRemainingThp).toBe(1000000);
      expect(result.isEligible).toBe(false);
      expect(result.shortfall).toBe(500000);
    });

    it('should handle negative remaining THP and calculate full shortfall including negative balance', () => {
      const result = calculateTHPEligibility(1000000, 2000000);
      expect(result.finalRemainingThp).toBe(-1000000);
      expect(result.isEligible).toBe(false);
      expect(result.shortfall).toBe(2500000);
    });

    it('should respect custom minThreshold parameter', () => {
      const result = calculateTHPEligibility(2000000, 1000000, 2000000);
      expect(result.finalRemainingThp).toBe(1000000);
      expect(result.isEligible).toBe(false);
      expect(result.shortfall).toBe(1000000);
    });
  });

  describe('getMemberTHP - resilient multi-column binding', () => {
    it('should read master_thp directly if present and deduct active savings', async () => {
      mockGetMemberThpApis({
        member: { id: 'm-1', master_thp: 6000000, take_home_pay: 0 },
        loans: [{ monthly_target: 1000000 }],
      });

      const res = await loanService.getMemberTHP('m-1');
      expect(res.master_thp).toBe(6000000);
      expect(res.active_installments).toBe(1000000);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(4800000);
    });

    it('should fallback to take_home_pay if master_thp is null or missing', async () => {
      mockGetMemberThpApis({
        member: { id: 'm-2', master_thp: null, take_home_pay: 4500000 },
        loans: [],
      });

      const res = await loanService.getMemberTHP('m-2');
      expect(res.master_thp).toBe(4500000);
      expect(res.active_installments).toBe(0);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(4300000);
    });

    it('should prioritize take_home_pay if master_thp is 0 (imported THP case)', async () => {
      mockGetMemberThpApis({
        member: {
          id: 'm-wawan',
          nrp: '123456',
          nama: 'Wawan Gunawan',
          master_thp: 0,
          take_home_pay: 5000000,
          salary: null,
        },
        loans: [],
      });

      const res = await loanService.getMemberTHP('m-wawan');
      expect(res.master_thp).toBe(5000000);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(4800000);
    });

    it('should sanitize formatted currency string in take_home_pay', async () => {
      mockGetMemberThpApis({
        member: {
          id: 'm-wawan-str',
          master_thp: 0,
          take_home_pay: 'Rp 5.250.000',
        },
        loans: [],
      });

      const res = await loanService.getMemberTHP('m-wawan-str');
      expect(res.master_thp).toBe(5250000);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(5050000);
    });

    it('should fallback to salary if master_thp and take_home_pay are absent', async () => {
      mockGetMemberThpApis({
        member: { id: 'm-3', salary: 4000000 },
        loans: [],
      });

      const res = await loanService.getMemberTHP('m-3');
      expect(res.master_thp).toBe(4000000);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(3800000);
    });

    it('should fallback to 0 when no salary or thp columns are present', async () => {
      mockGetMemberThpApis({
        member: { id: 'm-4' },
        loans: [],
      });

      const res = await loanService.getMemberTHP('m-4');
      expect(res.master_thp).toBe(0);
      expect(res.savings_deduction).toBe(200000);
      expect(res.remaining_thp).toBe(-200000);
    });

    it('should aggregate all active member_deposits (WAJIB, BELANJA, LEBARAN) accurately', async () => {
      mockGetMemberThpApis({
        member: { id: 'm-multi-deposits', master_thp: 5000000 },
        loans: [{ monthly_target: 500000 }],
        deposits: [
          { deposit_types: { code: 'WAJIB', default_amount: 200000 } },
          { deposit_types: { code: 'BELANJA', default_amount: 25000 } },
          { deposit_types: { code: 'LEBARAN', default_amount: 50000 } },
        ],
      });

      const res = await loanService.getMemberTHP('m-multi-deposits');
      expect(res.master_thp).toBe(5000000);
      expect(res.active_installments).toBe(500000);
      // WAJIB (200k) + BELANJA (25k) + LEBARAN (50k) = 275k
      expect(res.savings_deduction).toBe(275000);
      // 5,000,000 - 500,000 - 275,000 = 4,225,000
      expect(res.remaining_thp).toBe(4225000);
    });

    it('should deduct angsuran_lain_lain when computing remaining_thp', async () => {
      mockGetMemberThpApis({
        member: {
          id: 'm-agus',
          master_thp: 6000000,
          take_home_pay: 6000000,
          angsuran_lain_lain: 1000000,
        },
        loans: [],
        deposits: [
          { deposit_types: { code: 'WAJIB', default_amount: 200000 } },
          { deposit_types: { code: 'LEBARAN', default_amount: 260000 } },
        ],
      });

      const res = await loanService.getMemberTHP('m-agus');
      expect(res.master_thp).toBe(6000000);
      expect(res.active_installments).toBe(0);
      expect(res.angsuran_lain_lain).toBe(1000000);
      expect(res.savings_deduction).toBe(460000);
      expect(res.remaining_thp).toBe(4540000);
    });

    it('should throw when member is not found', async () => {
      mockGetMemberThpApis({ member: null, loans: [] });
      await expect(loanService.getMemberTHP('m-missing')).rejects.toThrow('Anggota tidak ditemukan.');
    });
  });

  describe('applyLoan - THP Validation', () => {
    it('should reject loan if remaining THP after deduction is below 1,500,000', async () => {
      mockGetMemberThpApis({
        member: { id: 'member-1', master_thp: 5000000 },
        loans: [{ monthly_target: 2000000 }],
      });

      // Sisa THP saat ini: 5,000,000 - 2,000,000 - 200,000 (Wajib) = 2,800,000
      // Ajukan pinjaman Rp 20,000,000 tenor 10 bulan -> cicilan 2,000,000
      // Sisa THP setelah pengajuan = 800,000 (Kurang dari 1,500,000, shortfall 700,000)
      await expect(loanService.applyLoan('member-1', 'Beli Motor', 20000000, 10))
        .rejects
        .toThrow(/Sisa THP setelah pemotongan \(Rp 800\.000\) kurang Rp 700\.000 dari batas minimal Rp 1\.500\.000/);
    });

    it('should reject loan when savings deduction triggers shortfall below 1,500,000', async () => {
      mockGetMemberThpApis({
        member: { id: 'member-borderline', master_thp: 3500000 },
        loans: [],
      });

      // Without savings: 3,500,000 - 1,900,000 = 1,600,000 (>= 1,500,000 -> would pass)
      // With savings: 3,500,000 - 200,000 = 3,300,000 - 1,900,000 = 1,400,000 (< 1,500,000, shortfall 100,000)
      await expect(loanService.applyLoan('member-borderline', 'Renovasi', 19000000, 10))
        .rejects
        .toThrow(/Sisa THP setelah pemotongan \(Rp 1\.400\.000\) kurang Rp 100\.000 dari batas minimal Rp 1\.500\.000/);
    });

    it('should approve/create draft loan via POST /api/loans if remaining THP is sufficient', async () => {
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url.startsWith('/api/members/')) {
          return { member: { id: 'member-1', master_thp: 5000000 }, deposits: [] };
        }
        if (url.startsWith('/api/loans?')) {
          return { loans: [{ monthly_target: 1000000 }] };
        }
        if (url === '/api/loans/products?active_only=true') {
          return { products: [{ id: 'type-1', code: 'REGULER' }] };
        }
        if (url === '/api/loans' && opts?.method === 'POST') {
          return { success: true, loan: { id: 'loan-1', status: 'draft' } };
        }
        return {};
      });

      const res = await loanService.applyLoan('member-1', 'Beli Laptop', 12000000, 12);
      expect(res.status).toBe('draft');
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/products?active_only=true', { method: 'GET' });
      expect(apiFetch).toHaveBeenCalledWith('/api/loans', {
        method: 'POST',
        body: expect.any(String),
      });
    });

    it('should apply loan with explicit loanTypeId and bind it to POST /api/loans payload without fetching fallback type', async () => {
      let postedBody: any = null;
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url.startsWith('/api/members/')) {
          return { member: { id: 'member-1', master_thp: 5000000 }, deposits: [] };
        }
        if (url.startsWith('/api/loans?')) {
          return { loans: [] };
        }
        if (url === '/api/loans' && opts?.method === 'POST') {
          postedBody = JSON.parse(opts.body as string);
          return {
            success: true,
            loan: { id: 'loan-custom', status: 'draft', loan_type_id: 'lt-darurat-99' },
          };
        }
        return {};
      });

      const res = await loanService.applyLoan('member-1', 'Beli Kebutuhan Darurat', 6000000, 6, 'lt-darurat-99');
      expect(res.status).toBe('draft');
      expect(apiFetch).not.toHaveBeenCalledWith('/api/loans/products?active_only=true', expect.anything());
      expect(postedBody.loan_type_id).toBe('lt-darurat-99');
      expect(postedBody.principal_amount).toBe(6000000);
      expect(postedBody.agreed_tenor_months).toBe(6);
      expect(postedBody.notes).toBe('Beli Kebutuhan Darurat');
    });
  });

  describe('makePayment - FIFO & Overpayment', () => {
    it('should call POST /api/loans/repayments without schedule_id for FIFO allocation', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        excess_amount: 0,
        sisaPinjaman: 500000,
        isAllPaid: false,
      });

      const res = await loanService.makePayment('loan-1', 2000000, 'cash');
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay',
          loan_id: 'loan-1',
          amount_paid: 2000000,
          payment_method: 'cash',
          notes: 'Pembayaran angsuran pinjaman (FIFO)',
          receipt_number: undefined,
        }),
      });
      expect(res.success).toBe(true);
      expect(res.excess_amount).toBe(0);
      expect(res.sisaPinjaman).toBe(500000);
      expect(res.isAllPaid).toBe(false);
    });

    it('should delegate to paySchedule when scheduleId is passed to makePayment', async () => {
      const spy = vi.spyOn(loanService, 'paySchedule').mockResolvedValueOnce({
        success: true,
        newStatus: 'paid',
        newPaidTotal: 555556,
        sisaPinjaman: 2222222,
        isAllPaid: false,
      });

      const res = await loanService.makePayment('loan-1', 6222, 'CASH', 'Pelunasan parsial', 'sch-14');
      expect(spy).toHaveBeenCalledWith('loan-1', 'sch-14', 6222, 'CASH', 'Pelunasan parsial');
      expect(res.success).toBe(true);
      spy.mockRestore();
    });
  });

  describe('paySchedule - Isolated Single Schedule & Atomic API', () => {
    it('should send isolated schedule_id to POST /api/loans/repayments and return structured result', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        newStatus: 'paid',
        newPaidTotal: 555556,
        sisaPinjaman: 10000000 - (555556 + 555556),
        isAllPaid: false,
        repaymentId: 'repay-1',
        receiptNumber: 'KW-PINJ/loan-asep/B14/20261111-ABC',
      });

      const result = await loanService.paySchedule(
        'loan-asep',
        'sch-14',
        222,
        'CASH',
        'Pelunasan parsial jadwal periode terkait',
        'KW-PINJ/loan-asep/B14/20261111-ABC'
      );

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay',
          loan_id: 'loan-asep',
          schedule_id: 'sch-14',
          amount_paid: 222,
          payment_method: 'CASH',
          notes: 'Pelunasan parsial jadwal periode terkait',
          receipt_number: 'KW-PINJ/loan-asep/B14/20261111-ABC',
        }),
      });
      expect(result).toEqual({
        success: true,
        newStatus: 'paid',
        newPaidTotal: 555556,
        sisaPinjaman: 8888888,
        isAllPaid: false,
        repaymentId: 'repay-1',
        receiptNumber: 'KW-PINJ/loan-asep/B14/20261111-ABC',
      });
    });

    it('should propagate business error when /api/loans/repayments fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new Error('Jadwal angsuran tidak ditemukan untuk pinjaman ini')
      );

      await expect(loanService.paySchedule('loan-1', 'sch-invalid', 100000)).rejects.toThrow(
        'Jadwal angsuran tidak ditemukan untuk pinjaman ini'
      );
    });

    it('should handle paid_off response when last unpaid schedule is paid', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        newStatus: 'paid',
        newPaidTotal: 500000,
        sisaPinjaman: 0,
        isAllPaid: true,
      });

      const res = await loanService.paySchedule('loan-1', 'sch-final', 100000, 'CASH');
      expect(res.isAllPaid).toBe(true);
      expect(res.sisaPinjaman).toBe(0);
    });
  });

  describe('makePayment - Atomic API', () => {
    it('should call POST /api/loans/repayments with excess_amount and isAllPaid response', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        excess_amount: 50000,
        sisaPinjaman: 0,
        isAllPaid: true,
      });

      const result = await loanService.makePayment('loan-1', 1050000, 'CASH', 'Pelunasan FIFO');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay',
          loan_id: 'loan-1',
          amount_paid: 1050000,
          payment_method: 'CASH',
          notes: 'Pelunasan FIFO',
          receipt_number: undefined,
        }),
      });
      expect(result.success).toBe(true);
      expect(result.excess_amount).toBe(50000);
      expect(result.sisaPinjaman).toBe(0);
      expect(result.isAllPaid).toBe(true);
    });

    it('should throw error when /api/loans/repayments rejects for makePayment', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Jumlah pembayaran harus lebih besar dari 0'));

      await expect(loanService.makePayment('loan-1', 0, 'CASH')).rejects.toThrow(
        'Jumlah pembayaran harus lebih besar dari 0'
      );
    });
  });

  describe('fullPayoff', () => {
    it('should calculate total remaining from schedules and pay it all off', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        schedules: [
          { id: 'sch-1', target_amount: 1000000, paid_amount: 200000, status: 'partial' },
          { id: 'sch-2', target_amount: 1000000, paid_amount: 0, status: 'unpaid' },
        ],
      });

      const spy = vi.spyOn(loanService, 'makePayment').mockResolvedValueOnce({
        success: true,
        excess_amount: 0,
      });

      const res = await loanService.fullPayoff('loan-1', 'transfer');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/loan-1', { method: 'GET' });
      expect(spy).toHaveBeenCalledWith('loan-1', 1800000, 'transfer', 'Pelunasan Penuh');
      expect(res).toEqual({ success: true });
      spy.mockRestore();
    });
  });

  describe('getLoanApplications', () => {
    it('should query pending loans via GET /api/loans?status=PENDING', async () => {
      const mockPendingData = [
        { id: 'loan-p1', status: 'draft', amount: 5000000 },
        { id: 'loan-p2', status: 'draft', amount: 3000000 },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ loans: mockPendingData });

      const result = await loanService.getLoanApplications('PENDING');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans?status=PENDING', { method: 'GET' });
      expect(result).toEqual(mockPendingData);
    });

    it('should query approved history loans via GET /api/loans?status=APPROVED', async () => {
      const mockApprovedData = [
        { id: 'loan-a1', status: 'approved', amount: 10000000 },
        { id: 'loan-a2', status: 'active', amount: 7500000 },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ loans: mockApprovedData });

      const result = await loanService.getLoanApplications('APPROVED');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans?status=APPROVED', { method: 'GET' });
      expect(result).toEqual(mockApprovedData);
    });

    it('should query all loans via GET /api/loans?status=ALL', async () => {
      const mockAllData = [
        { id: 'loan-1', status: 'draft' },
        { id: 'loan-2', status: 'approved' },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ loans: mockAllData });

      const result = await loanService.getLoanApplications('ALL');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans?status=ALL', { method: 'GET' });
      expect(result).toEqual(mockAllData);
    });

    it('should throw error when API request fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Database query failed'));

      await expect(loanService.getLoanApplications('PENDING')).rejects.toThrow('Database query failed');
    });

    it('should delegate getPendingLoans to getLoanApplications with PENDING filter', async () => {
      const spy = vi.spyOn(loanService, 'getLoanApplications').mockResolvedValueOnce([
        { id: 'pending-legacy', status: 'draft' } as any,
      ]);

      const result = await loanService.getPendingLoans();
      expect(spy).toHaveBeenCalledWith('PENDING');
      expect(result).toEqual([{ id: 'pending-legacy', status: 'draft' }]);
      spy.mockRestore();
    });
  });

  describe('getActiveLoanTypes', () => {
    it('should query active loan types via GET /api/loans/products?active_only=true', async () => {
      const mockTypes = [
        { id: 'lt-1', code: 'DARURAT', name: 'Pinjaman Darurat', max_duration_months: 6, is_active: true },
        { id: 'lt-2', code: 'REGULER', name: 'Pinjaman Reguler', max_duration_months: 12, is_active: true },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ products: mockTypes });

      const result = await loanService.getActiveLoanTypes();

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/products?active_only=true', { method: 'GET' });
      expect(result).toEqual(mockTypes);
    });

    it('should query via standalone getActiveLoanTypes exported function identically', async () => {
      const mockTypes = [
        { id: 'lt-1', code: 'DARURAT', name: 'Pinjaman Darurat', max_duration_months: 6, is_active: true },
      ];
      vi.mocked(apiFetch).mockResolvedValueOnce({ loan_types: mockTypes });

      const result = await getActiveLoanTypes();
      expect(result).toEqual(mockTypes);
    });

    it('should throw error when API query fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Database query failed'));

      await expect(loanService.getActiveLoanTypes()).rejects.toThrow('Database query failed');
    });
  });

  describe('approveLoan & rejectLoan - D1 Endpoint Contracts', () => {
    it('approveLoan sends POST /api/loans/:id/approve with disbursed_date and transaction_date', async () => {
      const updatedLoan = {
        id: 'loan-123',
        member_id: 'member-456',
        principal_amount: 1500000,
        status: 'active',
        disbursed_at: '2026-11-16',
        sisa_pinjaman: 1500000,
      };
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, loan: updatedLoan });

      const result = await loanService.approveLoan('loan-123', '2026-11-16');

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/loan-123/approve', {
        method: 'POST',
        body: JSON.stringify({ disbursed_date: '2026-11-16', transaction_date: '2026-11-16' }),
      });
      expect(result).toEqual(updatedLoan);
    });

    it('approveLoan sends empty object when disbursedDate is omitted so server anchors to stored transaction_date', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        loan: { id: 'loan-bd-approve', status: 'active', disbursed_at: '2026-01-20' },
      });

      const res = await loanService.approveLoan('loan-bd-approve');
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/loan-bd-approve/approve', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      expect(res.disbursed_at).toBe('2026-01-20');
    });

    it('approveLoan propagates error when endpoint fails', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Update loans failed'));

      await expect(loanService.approveLoan('loan-err', '2026-11-16')).rejects.toThrow('Update loans failed');
    });
  });

  describe('Top-Up Same-Type Loan Settlement & computeRealRemainingPrincipal', () => {
    it('applyLoan rejects top-up when plafon is <= remaining principal of old same-type loan', async () => {
      await expect(
        loanService.applyLoan('member-1', 'Top-Up', 500000, 4, 'lt-bon', 1500000, {
          refinancedLoanId: 'loan-old-1',
          topupSettlementAmount: 625000,
          replacedMonthlyInstallment: 250000,
        })
      ).rejects.toThrow(/harus lebih besar dari sisa pinjaman lama/);
    });

    it('applyLoan adds replacedMonthlyInstallment back into THP eligibility check and submits topup fields', async () => {
      let postedBody: any = null;
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url.startsWith('/api/members/')) {
          // master_thp 3,000,000 - savings 200,000 - old installment 500,000 = 2,300,000 remaining
          return { member: { id: 'member-1', master_thp: 3000000 }, deposits: [] };
        }
        if (url.startsWith('/api/loans?')) {
          return { loans: [{ monthly_target: 500000 }] };
        }
        if (url === '/api/loans' && opts?.method === 'POST') {
          postedBody = JSON.parse(opts.body as string);
          return { success: true, loan: { id: 'loan-topup-new', ...postedBody, status: 'draft' } };
        }
        return {};
      });

      // Replaced installment 500,000 -> effective THP = 2,800,000; new installment 1,000,000 -> final 1,800,000 >= 1,500,000
      const created = await loanService.applyLoan('member-1', 'Top-Up', 4000000, 4, 'lt-bon', 1500000, {
        refinancedLoanId: 'loan-old-1',
        topupSettlementAmount: 625000,
        replacedMonthlyInstallment: 500000,
      });

      expect(created.id).toBe('loan-topup-new');
      expect(postedBody.refinanced_loan_id).toBe('loan-old-1');
      expect(postedBody.topup_settlement_amount).toBe(625000);
    });

    it('computeRealRemainingPrincipal computes remaining balance from loan_schedules instead of stale sisa_pinjaman', () => {
      expect(
        computeRealRemainingPrincipal({
          principal_amount: 1500000,
          sisa_pinjaman: 1500000,
          loan_schedules: [
            { paid_amount: 125000, status: 'paid' },
            { paid_amount: 125000, status: 'paid' },
            { paid_amount: 125000, status: 'paid' },
            { paid_amount: 0, status: 'unpaid' },
          ],
        })
      ).toBe(1125000);
    });

    it('applyLoan rejects GOODS_MARKUP top-up when costPrice is <= remaining balance of old loan', async () => {
      await expect(
        loanService.applyLoan(
          'mem-brg',
          'Top-Up Barang',
          2300000,
          5,
          'lt-barang',
          1500000,
          { refinancedLoanId: 'loan-old-brg', topupSettlementAmount: 2000000 },
          {
            financingScheme: 'GOODS_MARKUP',
            itemDescription: 'Kulkas',
            costPrice: 2000000,
            markupAmount: 300000,
          }
        )
      ).rejects.toThrow(/Harga modal \/ nilai pencairan baru.*harus lebih besar/);
    });
  });

  describe('Goods Markup Financing (Murabahah) - Zero Interest Cash vs Goods Markup', () => {
    it('calculateGoodsMarkupScheduleSplit splits cost price and margin accurately across even and odd tenors', () => {
      const evenSplit = calculateGoodsMarkupScheduleSplit(2000000, 300000, 5);
      expect(evenSplit).toHaveLength(5);
      expect(evenSplit[0]).toEqual({
        period_number: 1,
        principal_portion: 400000,
        margin_portion: 60000,
        target_amount: 460000,
      });
      expect(evenSplit.reduce((s, r) => s + r.principal_portion, 0)).toBe(2000000);
      expect(evenSplit.reduce((s, r) => s + r.margin_portion, 0)).toBe(300000);

      const oddSplit = calculateGoodsMarkupScheduleSplit(1000000, 100000, 3);
      expect(oddSplit).toHaveLength(3);
      expect(oddSplit.reduce((s, r) => s + r.principal_portion, 0)).toBe(1000000);
      expect(oddSplit.reduce((s, r) => s + r.margin_portion, 0)).toBe(100000);
      expect(oddSplit.reduce((s, r) => s + r.target_amount, 0)).toBe(1100000);

      const cashPortions = calculateRepaymentPortions({
        amountPaid: 500000,
        targetAmount: 500000,
        scheduleMarginPortion: 0,
      });
      expect(cashPortions).toEqual({ principalPortion: 500000, marginPortion: 0 });
    });

    it('createLoanApplication validates goods inputs, computes Harga Jual Kredit (cost + margin), and posts payload', async () => {
      await expect(
        loanService.createLoanApplication({
          memberId: 'm-1',
          purpose: 'Kredit Kulkas',
          amount: 2300000,
          tenor: 5,
          loanTypeId: 'lt-barang',
          financingScheme: 'GOODS_MARKUP',
          itemDescription: '   ',
          costPrice: 2000000,
          markupAmount: 300000,
        })
      ).rejects.toThrow(/Nama \/ spesifikasi barang wajib diisi/);

      await expect(
        loanService.createLoanApplication({
          memberId: 'm-1',
          purpose: 'Kredit Kulkas',
          amount: 2300000,
          tenor: 5,
          loanTypeId: 'lt-barang',
          financingScheme: 'GOODS_MARKUP',
          itemDescription: 'Kulkas 2 Pintu',
          costPrice: 0,
          markupAmount: 300000,
        })
      ).rejects.toThrow(/Harga beli \/ modal supplier harus lebih besar dari Rp 0/);

      let postedPayload: any = null;
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url.startsWith('/api/members/')) {
          return { member: { id: 'm-1', master_thp: 5000000 }, deposits: [] };
        }
        if (url.startsWith('/api/loans?')) {
          return { loans: [] };
        }
        if (url === '/api/loans' && opts?.method === 'POST') {
          postedPayload = JSON.parse(opts.body as string);
          return { success: true, loan: { id: 'loan-barang-1', ...postedPayload } };
        }
        return {};
      });

      const res = await loanService.createLoanApplication({
        memberId: 'm-1',
        purpose: '',
        amount: 2300000,
        tenor: 5,
        loanTypeId: 'lt-barang',
        financingScheme: 'GOODS_MARKUP',
        itemDescription: 'Kulkas 2 Pintu',
        costPrice: 2000000,
        markupAmount: 300000,
      });

      expect(res.id).toBe('loan-barang-1');
      expect(postedPayload.financing_scheme).toBe('GOODS_MARKUP');
      expect(postedPayload.item_description).toBe('Kulkas 2 Pintu');
      expect(postedPayload.cost_price).toBe(2000000);
      expect(postedPayload.markup_amount).toBe(300000);
      expect(postedPayload.principal_amount).toBe(2300000);
      expect(postedPayload.amount).toBe(2300000);
      expect(postedPayload.monthly_target).toBe(460000);
      expect(postedPayload.notes).toBe('Pembiayaan Barang: Kulkas 2 Pintu');
    });

    it('recordLoanRepayment routes schedule payment through POST /api/loans/repayments', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        newStatus: 'paid',
        newPaidTotal: 460000,
        sisaPinjaman: 1840000,
        isAllPaid: false,
      });

      const res = await loanService.recordLoanRepayment({
        loanId: 'loan-barang-2',
        scheduleId: 'sch-brg-1',
        amountPaid: 460000,
        paymentMethod: 'POTONG_GAJI',
      });

      expect(res.success).toBe(true);
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay',
          loan_id: 'loan-barang-2',
          schedule_id: 'sch-brg-1',
          amount_paid: 460000,
          payment_method: 'POTONG_GAJI',
          notes: 'Pelunasan parsial jadwal periode terkait',
          receipt_number: undefined,
        }),
      });
    });
  });

  describe('Proportional Goods Markup Margin & Rebalancing (LN2611-0002)', () => {
    it('calculateRepaymentPortions calculates proportional margin on overpayment instead of capping at schedule margin', () => {
      const result = calculateRepaymentPortions({
        amountPaid: 1000000,
        targetAmount: 673334,
        schedulePrincipalPortion: 666667,
        scheduleMarginPortion: 6667,
        loanCostPrice: 2000000,
        loanMarkupAmount: 20000,
        loanTotalAmount: 2020000,
      });

      expect(result).toEqual({
        principalPortion: 990099,
        marginPortion: 9901,
      });
    });

    it('rebalanceGoodsMarkupSchedulePortions keeps total margin exact at 100% across overpaid and adjusted schedules', () => {
      const afterFirstOverpay = rebalanceGoodsMarkupSchedulePortions(
        [
          { period_number: 1, target_amount: 673334, paid_amount: 1000000 },
          { period_number: 2, target_amount: 673334, paid_amount: 0 },
          { period_number: 3, target_amount: 346666, paid_amount: 0 },
        ],
        2020000,
        20000
      );

      expect(afterFirstOverpay.map((s) => ({ p: s.principal_portion, m: s.margin_portion }))).toEqual([
        { p: 990099, m: 9901 },
        { p: 666667, m: 6667 },
        { p: 343234, m: 3432 },
      ]);
      expect(afterFirstOverpay.reduce((sum, s) => sum + s.margin_portion, 0)).toBe(20000);

      const afterAllPaid = rebalanceGoodsMarkupSchedulePortions(
        [
          { period_number: 1, target_amount: 673334, paid_amount: 1000000 },
          { period_number: 2, target_amount: 673334, paid_amount: 900000 },
          { period_number: 3, target_amount: 120000, paid_amount: 120000 },
        ],
        2020000,
        20000
      );

      expect(afterAllPaid.map((s) => ({ p: s.principal_portion, m: s.margin_portion }))).toEqual([
        { p: 990099, m: 9901 },
        { p: 891089, m: 8911 },
        { p: 118812, m: 1188 },
      ]);
      expect(afterAllPaid.reduce((sum, s) => sum + s.margin_portion, 0)).toBe(20000);
    });

    it('reconcileOverpaidSchedules repairs stale schedule margin_portion in-memory for LN2611-0002', async () => {
      const res = await loanService.reconcileOverpaidSchedules(
        'loan-ln2611-0002',
        {
          id: 'loan-ln2611-0002',
          loan_number: 'LN2611-0002',
          principal_amount: 2020000,
          amount: 2020000,
          cost_price: 2000000,
          markup_amount: 20000,
        },
        [
          { id: 'sch-1', period_number: 1, target_amount: 673334, paid_amount: 1000000, principal_portion: 666667, margin_portion: 6667, status: 'paid' },
          { id: 'sch-2', period_number: 2, target_amount: 673334, paid_amount: 900000, principal_portion: 666667, margin_portion: 6667, status: 'paid' },
          { id: 'sch-3', period_number: 3, target_amount: 120000, paid_amount: 120000, principal_portion: 118812, margin_portion: 1188, status: 'paid' },
        ]
      );

      expect(res.repaired).toBe(true);
      expect(res.sisaPinjaman).toBe(0);
      expect(res.schedules.map((s) => s.margin_portion)).toEqual([9901, 8911, 1188]);
      expect(res.schedules.map((s) => s.principal_portion)).toEqual([990099, 891089, 118812]);
      expect(res.schedules.reduce((sum, s) => sum + s.margin_portion, 0)).toBe(20000);
    });
  });

  describe('Backdated transaction_date persistence', () => {
    it('applyLoan persists provided backdate transaction_date in POST /api/loans payload', async () => {
      let postedBody: any = null;
      vi.mocked(apiFetch).mockImplementation(async (url: string, opts?: RequestInit) => {
        if (url.startsWith('/api/members/')) {
          return {
            member: { id: 'm-1', take_home_pay: 8000000, master_thp: 8000000, angsuran_lain_lain: 0 },
            deposits: [],
          };
        }
        if (url.startsWith('/api/loans?')) {
          return { loans: [] };
        }
        if (url === '/api/loans' && opts?.method === 'POST') {
          postedBody = JSON.parse(opts.body as string);
          return { success: true, loan: { id: 'loan-bd-1', ...postedBody } };
        }
        return {};
      });

      const created = await loanService.applyLoan(
        'm-1',
        'Pendataan Audit Barang',
        5500000,
        10,
        'lt-1',
        MIN_REMAINING_THP,
        undefined,
        {
          financingScheme: 'GOODS_MARKUP',
          itemDescription: 'Mesin Cuci',
          costPrice: 5000000,
          markupAmount: 500000,
        },
        '2026-01-20'
      );

      expect(postedBody.transaction_date).toBe('2026-01-20');
      expect(created.transaction_date).toBe('2026-01-20');
    });
  });

  describe('bulkSettleLoanInstallments', () => {
    it('Mode 1 (recordCashFlow=true): sends bulk_settle payload and returns settled summary', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        settledCount: 7,
        totalAmount: 3500000,
        isLoanFullyPaid: false,
        sisaPinjaman: 2000000,
        details: [
          {
            scheduleId: 'sched-1',
            periodNumber: 1,
            dueDate: '2026-02-15',
            periodYear: 2026,
            periodMonth: 2,
            effectiveDate: '2026-02-28',
            settledAmount: 500000,
            repaymentId: 'rep-1',
          },
        ],
      });

      const selectedIds = ['sched-7', 'sched-1', 'sched-3', 'sched-2', 'sched-5', 'sched-4', 'sched-6'];
      const result = await bulkSettleLoanInstallments({
        loanId: 'loan-audit-1',
        installmentIds: selectedIds,
        paymentMethod: 'Potong Gaji',
        recordCashFlow: true,
        notes: 'Pelunasan Audit Termin Lampau',
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'bulk_settle',
          loan_id: 'loan-audit-1',
          schedule_ids: selectedIds,
          payment_method: 'Potong Gaji',
          record_cash_flow: true,
          notes: 'Pelunasan Audit Termin Lampau',
        }),
      });
      expect(result.settledCount).toBe(7);
      expect(result.totalAmount).toBe(3500000);
      expect(result.isLoanFullyPaid).toBe(false);
      expect(result.sisaPinjaman).toBe(2000000);
    });

    it('Mode 2 (recordCashFlow=false): defaults notes to Pelunasan Histori / Audit', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        settledCount: 3,
        totalAmount: 1500000,
        isLoanFullyPaid: false,
        sisaPinjaman: 4000000,
        details: [],
      });

      const result = await loanService.bulkSettleLoanInstallments({
        loanId: 'loan-audit-1',
        installmentIds: ['sched-1', 'sched-2', 'sched-3'],
        paymentMethod: 'Potong Gaji',
        recordCashFlow: false,
      });

      expect(apiFetch).toHaveBeenCalledWith('/api/loans/repayments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'bulk_settle',
          loan_id: 'loan-audit-1',
          schedule_ids: ['sched-1', 'sched-2', 'sched-3'],
          payment_method: 'Potong Gaji',
          record_cash_flow: false,
          notes: 'Pelunasan Histori / Audit',
        }),
      });
      expect(result.settledCount).toBe(3);
      expect(result.totalAmount).toBe(1500000);
      expect(result.sisaPinjaman).toBe(4000000);
    });

    it('updates parent loan status when all remaining installments are settled', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        settledCount: 2,
        totalAmount: 800000,
        isLoanFullyPaid: true,
        sisaPinjaman: 0,
        details: [],
      });

      const result = await bulkSettleLoanInstallments({
        loanId: 'loan-audit-1',
        installmentIds: ['sched-1', 'sched-2', 'sched-3'],
        paymentMethod: 'Tunai',
        recordCashFlow: true,
      });

      expect(result.settledCount).toBe(2);
      expect(result.totalAmount).toBe(800000);
      expect(result.isLoanFullyPaid).toBe(true);
      expect(result.sisaPinjaman).toBe(0);
    });

    it('rejects when installmentIds is empty', async () => {
      await expect(
        bulkSettleLoanInstallments({
          loanId: 'loan-audit-1',
          installmentIds: [],
          paymentMethod: 'Potong Gaji',
          recordCashFlow: true,
        })
      ).rejects.toThrow('Pilih minimal satu termin angsuran yang akan dilunasi.');
      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  describe('Top-Up Date Floor (computeEarliestUnpaidScheduleInfo & getActiveSameTypeLoanSummary)', () => {
    it('computeEarliestUnpaidScheduleInfo returns minAllowedDateIso 2026-10-01 when installments are paid through Sep 2026 and unpaid Oct-Dec 2026', () => {
      const info = computeEarliestUnpaidScheduleInfo({
        loan_schedules: [
          { id: 's-8', period_number: 8, due_date: '2026-08-15', target_amount: 500000, paid_amount: 500000, status: 'paid' },
          { id: 's-9', period_number: 9, due_date: '2026-09-15', target_amount: 500000, paid_amount: 500000, status: 'paid' },
          { id: 's-10', period_number: 10, due_date: '2026-10-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
          { id: 's-11', period_number: 11, due_date: '2026-11-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
          { id: 's-12', period_number: 12, due_date: '2026-12-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
        ],
      });

      expect(info).toEqual({
        unpaidCount: 3,
        minAllowedDateIso: '2026-10-01',
        earliestUnpaidPeriodLabel: 'Oktober 2026',
        minAllowedDateLabel: '01 Oktober 2026',
      });
    });

    it('getActiveSameTypeLoanSummary returns active same-type loan details and minAllowedDateIso', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        summary: {
          hasActiveLoan: true,
          loanId: 'loan-reg-1',
          loanCode: 'LN2601-0010',
          loanIds: ['loan-reg-1'],
          loanCodes: ['LN2601-0010'],
          remainingBalance: 5500000,
          unpaidCount: 3,
          oldMonthlyInstallment: 500000,
          earliestUnpaidPeriodLabel: 'Oktober 2026',
          minAllowedDateIso: '2026-10-01',
          minAllowedDateLabel: '01 Oktober 2026',
        },
      });

      const summary = await getActiveSameTypeLoanSummary('member-1', 'lt-reg');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/loans/active-same-type?member_id=member-1&loan_type_id=lt-reg',
        { method: 'GET' }
      );
      expect(summary.hasActiveLoan).toBe(true);
      expect(summary.loanId).toBe('loan-reg-1');
      expect(summary.loanCode).toBe('LN2601-0010');
      expect(summary.unpaidCount).toBe(3);
      expect(summary.oldMonthlyInstallment).toBe(500000);
      expect(summary.minAllowedDateIso).toBe('2026-10-01');
      expect(summary.earliestUnpaidPeriodLabel).toBe('Oktober 2026');
      expect(summary.minAllowedDateLabel).toBe('01 Oktober 2026');
      expect(summary.remainingBalance).toBe(5500000);
    });

    it('getActiveSameTypeLoanSummary returns hasActiveLoan false when no active same-type loan exists', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ summary: null });

      const summary = await getActiveSameTypeLoanSummary('member-1', 'lt-reg');
      expect(summary.hasActiveLoan).toBe(false);
      expect(summary.minAllowedDateIso).toBeNull();
      expect(summary.remainingBalance).toBe(0);
    });

    it('applyLoan rejects when transactionDate is earlier than topUpOptions.minAllowedDateIso', async () => {
      const spyThp = vi.spyOn(loanService, 'getMemberTHP').mockResolvedValueOnce({
        master_thp: 8000000,
        active_installments: 500000,
        angsuran_lain_lain: 0,
        savings_deduction: 200000,
        remaining_thp: 7300000,
      });

      await expect(
        loanService.applyLoan(
          'member-1',
          'Top-Up Reguler',
          5000000,
          10,
          'lt-reg',
          MIN_REMAINING_THP,
          {
            refinancedLoanId: 'loan-reg-1',
            topupSettlementAmount: 1500000,
            replacedMonthlyInstallment: 500000,
            minAllowedDateIso: '2026-10-01',
          },
          undefined,
          '2026-09-15'
        )
      ).rejects.toThrow(
        /tidak boleh lebih awal dari batas periode tunggakan pertama pinjaman sejenis \(2026-10-01\)/
      );

      spyThp.mockRestore();
    });
  });

  describe('Engine 1 Active Loans Sync, Realtime Lookup, Virtual Schedules & Cache Invalidation', () => {
    beforeEach(async () => {
      vi.clearAllMocks();
      await masterSyncCache.clearAllMasterSyncCache();
    });

    it('getSyncedActiveLoans fetches /api/loans?scope=active via active_loans cache and hits cache on subsequent call', async () => {
      const loadSpy = vi.spyOn(masterSyncCache, 'loadSyncedMasterData');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        loans: [
          {
            id: 'loan-e1-sync',
            loan_number: 'LN-E1-001',
            member_id: 'mem-1',
            principal_amount: 20000000,
            agreed_tenor_months: 200,
            first_due_period: '2026-02',
            monthly_installment: 100000,
            last_installment_amount: 100000,
            paid_terms_count: 1,
            paid_principal: 100000,
            remaining_principal: 19900000,
            next_unpaid_period: '2026-03',
            status: 'active',
            payment_history_json: JSON.stringify([
              {
                ref: 'PAY-1',
                date: '2026-02-25',
                period: '2026-02',
                kind: 'REGULAR',
                from_term: 1,
                to_term: 1,
                amount: 100000,
              },
            ]),
            loan_types: { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler' },
          },
        ],
      });

      const versions = { versions: { active_loans: 7 }, updatedAt: {} };
      const first = await getSyncedActiveLoans({ prefetchedVersions: versions });
      expect(loadSpy).toHaveBeenCalledWith(
        expect.objectContaining({ tableName: 'active_loans' })
      );
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/loans?scope=active', { method: 'GET' });
      expect(first).toHaveLength(1);
      expect(first[0].loan_type_code).toBe('REGULER');
      expect(first[0].remaining_principal).toBe(19900000);
      expect(first[0].payment_history).toHaveLength(1);

      const second = await getSyncedActiveLoans({ prefetchedVersions: versions });
      expect(second).toHaveLength(1);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      loadSpy.mockRestore();
    });

    it('getRealtimeMemberLoans always bypasses active_loans cache and calls GET /api/loans?member_id=...&realtime=1', async () => {
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          loans: [
            {
              id: 'loan-cached-1',
              member_id: 'mem-rt-1',
              principal_amount: 5000000,
              agreed_tenor_months: 10,
              first_due_period: '2026-01',
              status: 'active',
              remaining_principal: 5000000,
            },
          ],
        })
        .mockResolvedValueOnce({
          loans: [
            {
              id: 'loan-cached-1',
              member_id: 'mem-rt-1',
              principal_amount: 5000000,
              agreed_tenor_months: 10,
              first_due_period: '2026-01',
              status: 'active',
              remaining_principal: 4500000,
              paid_terms_count: 1,
              paid_principal: 500000,
              payment_history_json: JSON.stringify([
                {
                  ref: 'RT-1',
                  date: '2026-01-25',
                  period: '2026-01',
                  kind: 'REGULAR',
                  from_term: 1,
                  to_term: 1,
                  amount: 500000,
                },
              ]),
            },
          ],
        });

      await getSyncedActiveLoans({
        prefetchedVersions: { versions: { active_loans: 10 }, updatedAt: {} },
      });

      const rtLoans = await getRealtimeMemberLoans('mem-rt-1');
      expect(apiFetch).toHaveBeenLastCalledWith(
        '/api/loans?member_id=mem-rt-1&realtime=1',
        { method: 'GET', cache: 'no-store' }
      );
      expect(rtLoans).toHaveLength(1);
      expect(rtLoans[0].remaining_principal).toBe(4500000);
      expect(rtLoans[0].paid_terms_count).toBe(1);
    });

    it('buildVirtualSchedulesForLoanRow generates 200 virtual schedules without physical loan_schedules', () => {
      const schedules = buildVirtualSchedulesForLoanRow({
        id: 'loan-200m',
        member_id: 'mem-200',
        principal_amount: 20000000,
        agreed_tenor_months: 200,
        first_due_period: '2026-01',
        status: 'active',
        payment_history_json: JSON.stringify([
          {
            ref: 'PAY-1',
            date: '2026-01-25',
            period: '2026-01',
            kind: 'REGULAR',
            from_term: 1,
            to_term: 2,
            amount: 200000,
          },
        ]),
      });

      expect(schedules).toHaveLength(200);
      expect(schedules[0]).toMatchObject({
        id: 'virt:loan-200m:1',
        period_number: 1,
        status: 'paid',
        paid_amount: 100000,
      });
      expect(schedules[1]).toMatchObject({
        id: 'virt:loan-200m:2',
        period_number: 2,
        status: 'paid',
        paid_amount: 100000,
      });
      expect(schedules[199]).toMatchObject({
        id: 'virt:loan-200m:200',
        period_number: 200,
        status: 'unpaid',
        paid_amount: 0,
      });
    });

    it('invalidates active_loans cache across loan mutations (createLoan, approveLoan, revertPendingLoan, pruneArchivedLoanSummaries, cancelLoanPayment, batchFifoLoanRepayments)', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      vi.mocked(apiFetch)
        .mockResolvedValueOnce({ success: true, loan: { id: 'l-new', status: 'pending' } }) // createLoan
        .mockResolvedValueOnce({ success: true, loan: { id: 'l-new', status: 'active' } }) // approveLoan
        .mockResolvedValueOnce({ success: true, revertedCount: 1, deletedCashFlow: 1 }) // revertPendingLoan
        .mockResolvedValueOnce({
          success: true,
          action: 'batch_fifo',
          totalLoans: 1,
          totalSuccess: 1,
          totalFailed: 0,
          totalInstallmentsPaid: 1,
          totalAmountCollected: 500000,
          cutoffDate: '2026-11-30',
          auditMode: false,
          cashFlowRefs: ['BATCH-1'],
          errors: [],
        }) // batchFifoLoanRepayments
        .mockResolvedValueOnce({
          success: true,
          action: 'cancel_pembayaran',
          cancelledCount: 1,
          reversedAmount: 500000,
          totalCancelledAmount: 500000,
          auditMode: false,
        }) // cancelLoanPayment
        .mockResolvedValueOnce({ years: [{ year: 2024, active_count: 0, paid_count: 3, prunable_count: 3, eligible: true }] }) // getPrunableLoanSummaryYears
        .mockResolvedValueOnce({ success: true, year: 2024, prunedLoansCount: 3 }); // pruneArchivedLoanSummaries

      await loanService.createLoan({
        member_id: 'mem-1',
        principal_amount: 3000000,
        agreed_tenor_months: 6,
      });
      expect(invalidateSpy).toHaveBeenLastCalledWith('active_loans');

      const patchSpy = vi
        .spyOn(masterSyncCache, 'patchCachedMasterData')
        .mockResolvedValue([] as any);

      await loanService.approveLoan('l-new', '2026-11-15');
      expect(patchSpy).toHaveBeenCalledWith(
        'active_loans',
        expect.any(Function),
        undefined
      );
      patchSpy.mockRestore();

      const revertRes = await revertPendingLoan({
        loanId: 'l-new',
        confirmationPhrase: 'KEMBALIKAN PENDING',
      });
      expect(revertRes.revertedCount).toBe(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/loans/revert-pending', {
        method: 'POST',
        body: JSON.stringify({
          loan_id: 'l-new',
          confirmation_phrase: 'KEMBALIKAN PENDING',
        }),
      });
      expect(invalidateSpy).toHaveBeenLastCalledWith('active_loans');

      const batchRes = await batchFifoLoanRepayments({
        loanIds: ['l-new'],
        year: 2026,
        month: 11,
        paymentMethod: 'POTONG_GAJI',
      });
      expect(batchRes.totalInstallmentsPaid).toBe(1);
      expect(invalidateSpy).toHaveBeenLastCalledWith('active_loans');

      const cancelRes = await cancelLoanPayment({
        loanId: 'l-new',
        termNumber: 1,
        scheduleId: 'virt:l-new:1',
      });
      expect(cancelRes.action).toBe('cancel_pembayaran');
      const cancelCallBody = JSON.parse(
        String(vi.mocked(apiFetch).mock.calls[4]?.[1]?.body ?? '{}')
      );
      expect(cancelCallBody.action).toBe('cancel_pembayaran');
      expect(JSON.stringify(cancelCallBody)).not.toMatch(/gagal\s*debet/i);
      expect(invalidateSpy).toHaveBeenLastCalledWith('active_loans');

      const prunableYears = await getPrunableLoanSummaryYears();
      expect(prunableYears).toHaveLength(1);
      const pruneRes = await pruneArchivedLoanSummaries(2024);
      expect(pruneRes.prunedLoansCount).toBe(3);
      expect(apiFetch).toHaveBeenLastCalledWith('/api/loans/prune-summaries', {
        method: 'POST',
        body: JSON.stringify({ year: 2024 }),
      });
      // pruneArchivedLoanSummaries only mutates paid loans, so it does NOT invalidate active_loans
      expect(invalidateSpy).toHaveBeenCalledTimes(4);

      invalidateSpy.mockRestore();
    });

    it('approveLoan patches active_loans in-place (with Top-Up settled_loan_id removal) and rejectLoan does not invalidate active_loans', async () => {
      const invalidateSpy = vi
        .spyOn(masterSyncCache, 'invalidateMasterCache')
        .mockResolvedValue(undefined);
      let capturedUpdater: ((current: any[]) => any[]) | null = null;
      const patchSpy = vi
        .spyOn(masterSyncCache, 'patchCachedMasterData')
        .mockImplementation(async (_key, updater) => {
          capturedUpdater = updater as any;
          return [] as any;
        });

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        loan: { id: 'loan-new', status: 'active' },
        updated_loan: {
          id: 'loan-new',
          member_id: 'm-1',
          principal_amount: 10000000,
          status: 'active',
        },
        settled_loan_id: 'loan-old',
        sync_version: 42,
      });

      await loanService.approveLoan('loan-new', '2026-04-01');
      expect(patchSpy).toHaveBeenCalledWith('active_loans', expect.any(Function), 42);
      expect(invalidateSpy).not.toHaveBeenCalled();

      const patchedList = capturedUpdater!([
        { id: 'loan-old', member_id: 'm-1', status: 'active' },
        { id: 'loan-keep', member_id: 'm-2', status: 'active' },
      ]);
      expect(patchedList.map((x: any) => x.id)).toEqual(['loan-new', 'loan-keep']);
      expect(getDataOrigin(patchedList[0])).toBe('D1_LIVE');

      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });
      await loanService.rejectLoan('loan-pending', 'Tidak memenuhi syarat');
      expect(invalidateSpy).not.toHaveBeenCalled();

      patchSpy.mockRestore();
      invalidateSpy.mockRestore();
    });

    it('caches getLoanApplications for 15s (D1_LIVE -> INDEXEDDB_CACHE), bypasses on forceRefresh, and clears on clearAllMasterSyncCache (logout)', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        loans: [{ id: 'p-1', status: 'pending', amount: 5000000 }],
      });

      const first = await loanService.getLoanApplications('PENDING');
      expect(first).toHaveLength(1);
      expect(getDataOrigin(first[0])).toBe('D1_LIVE');
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // Within 15s cooldown -> 0 HTTP requests, tagged INDEXEDDB_CACHE
      const second = await loanService.getLoanApplications('PENDING');
      expect(second).toHaveLength(1);
      expect(getDataOrigin(second[0])).toBe('INDEXEDDB_CACHE');
      expect(apiFetch).toHaveBeenCalledTimes(1);

      // forceRefresh bypasses cooldown
      vi.mocked(apiFetch).mockResolvedValueOnce({
        loans: [{ id: 'p-1', status: 'pending', amount: 5000000 }],
      });
      const forced = await loanService.getLoanApplications('PENDING', { forceRefresh: true });
      expect(getDataOrigin(forced[0])).toBe('D1_LIVE');
      expect(apiFetch).toHaveBeenCalledTimes(2);

      // Logout purge via clearAllMasterSyncCache()
      await masterSyncCache.clearAllMasterSyncCache();
      vi.mocked(apiFetch).mockResolvedValueOnce({
        loans: [{ id: 'p-2', status: 'pending', amount: 3000000 }],
      });
      const afterLogout = await loanService.getLoanApplications('PENDING');
      expect(afterLogout[0].id).toBe('p-2');
      expect(getDataOrigin(afterLogout[0])).toBe('D1_LIVE');
      expect(apiFetch).toHaveBeenCalledTimes(3);
    });

    it('applyLoan skips redundant getMemberTHP when prevalidatedRemainingThp is passed and does not invalidate active_loans for pending status', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      const thpSpy = vi.spyOn(loanService, 'getMemberTHP');

      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        loan: {
          id: 'loan-pending-new',
          member_id: 'm-1',
          loan_type_id: 'lt-reg',
          status: 'pending',
          amount: 6_000_000,
          tenor: 6,
        },
      });

      const created = await loanService.applyLoan(
        'm-1',
        'Renovasi',
        6_000_000,
        6,
        'lt-reg',
        1_000_000,
        { prevalidatedRemainingThp: 5_000_000 },
        undefined,
        '2026-12-10',
        'REGULER'
      );

      expect(created.id).toBe('loan-pending-new');
      expect(thpSpy).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalledWith('active_loans');

      thpSpy.mockRestore();
      invalidateSpy.mockRestore();
    });
  });
});
