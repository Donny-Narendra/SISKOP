import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getStoreCreditSummary,
  getStoreCreditLedger,
  settleStoreCredit,
  payStoreCreditInstallment,
  cancelStoreCreditInstallment,
  getSyncedActiveStoreCreditCycles,
  getAllStoreCreditCycles,
  getMemberActiveDebt,
  getMembersWithDebt,
  sanitizeNumber,
  getMemberUnpaidStoreCreditSummary,
  createOrTakeoverStoreCreditPlan,
  getActiveStoreCreditPlans,
  payStoreCreditSchedule,
  syncUnrecordedStoreCreditPaymentsToCashFlow,
  syncStoreCreditPaymentsToCashFlow,
  getOutstandingStoreCreditSummary,
  formatStoreCreditCashFlowDescription,
  getActiveStoreCreditByMember,
  applyStoreCreditShuOffset,
  isShuOffsetStoreCreditPayment,
  extractParentInvoiceFromNotes,
  extractInstallmentPeriodNumber,
  resolvePaymentEffectiveTimestamp,
} from './storeCreditLedgerService';
import { apiFetch, ApiError } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';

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

describe('storeCreditLedgerService (Mesin 3 BON_TOKO)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockReset();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  describe('sanitizeNumber & Pure Helpers', () => {
    it('mengubah string atau number menjadi format number yang benar', () => {
      expect(sanitizeNumber('50000')).toBe(50000);
      expect(sanitizeNumber(25000)).toBe(25000);
      expect(sanitizeNumber(undefined, 0)).toBe(0);
      expect(sanitizeNumber('invalid', 10)).toBe(10);
    });

    it('mengekstrak parent invoice dan nomor periode angsuran dari notes/receipt', () => {
      expect(extractParentInvoiceFromNotes('[Potong Gaji] Angsuran | Ref: INV-20261101-01')).toBe(
        'INV-20261101-01'
      );
      expect(extractInstallmentPeriodNumber('KWT-ANGS-237087-P2-512', 'Angsuran')).toBe(2);
      expect(extractInstallmentPeriodNumber('KWT-01', 'Angsuran Bon Periode 3')).toBe(3);
    });

    it('menggunakan created_at saat payment_date berupa date-only agar belanja POS tetap terurut sebelum cicilan hari sama', () => {
      const saleCreatedAt = '2026-11-22T04:04:00.000Z';
      const resolved = resolvePaymentEffectiveTimestamp({
        payment_date: '2026-11-22',
        created_at: '2026-11-22T05:10:00.000Z',
      });
      expect(resolved).toBe('2026-11-22T05:10:00.000Z');
      expect(new Date(resolved).getTime()).toBeGreaterThan(new Date(saleCreatedAt).getTime());
    });

    it('mengidentifikasi pembayaran kompensasi potong SHU dari payment_method maupun notes', () => {
      expect(isShuOffsetStoreCreditPayment({ payment_method: 'kompensasi_potong_shu' })).toBe(true);
      expect(
        isShuOffsetStoreCreditPayment({
          payment_method: 'potong_gaji',
          notes: '[Kompensasi Potong SHU] Kompensasi Potong SHU Tahun Buku 2026',
        })
      ).toBe(true);
      expect(isShuOffsetStoreCreditPayment({ payment_method: 'tunai', notes: 'Bayar kasir' })).toBe(
        false
      );
    });
  });

  describe('getStoreCreditSummary', () => {
    it('memuat ringkasan metrik global Piutang Bon Toko dari GET /api/flexible-credits?credit_type=BON_TOKO&status=ALL', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            opened_date: '2026-11-01',
            last_addition_date: '2026-11-10',
            due_date: '2026-12-20',
            total_principal_accumulated: 300000,
            total_paid: 200000,
            remaining_balance: 100000,
            addition_count: 2,
            installment_count: 1,
            status: 'ACTIVE',
            additions: [
              { date: '2026-11-01', period: '2026-11', amount: 150000, due_date: '2026-11-30' },
              { date: '2026-11-10', period: '2026-11', amount: 150000, due_date: '2026-12-20' },
            ],
            installments: [
              { installment_number: 1, date: '2026-11-15', period: '2026-11', amount: 200000, balance_after: 100000 },
            ],
          },
          {
            id: 'fc-bon-2',
            member_id: 'm-2',
            credit_type: 'BON_TOKO',
            opened_date: '2026-10-01',
            last_addition_date: '2026-10-01',
            due_date: '2026-10-31',
            total_principal_accumulated: 150000,
            total_paid: 150000,
            remaining_balance: 0,
            addition_count: 1,
            installment_count: 1,
            status: 'PAID',
            closed_at: '2026-10-20',
            additions: [
              { date: '2026-10-01', period: '2026-10', amount: 150000, due_date: '2026-10-31' },
            ],
            installments: [
              { installment_number: 1, date: '2026-10-20', period: '2026-10', amount: 150000, balance_after: 0 },
            ],
          },
        ],
      });

      const summary = await getStoreCreditSummary();

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/flexible-credits?credit_type=BON_TOKO&status=ALL',
        { method: 'GET', cache: 'no-store' }
      );
      expect(summary.totalCreditSales).toBe(450000);
      expect(summary.totalPaid).toBe(350000);
      expect(summary.outstandingDebt).toBe(100000);
      expect(summary.activeDebtorCount).toBe(1);
      expect(summary.totalTransactions).toBe(5);
    });

    it('mengembalikan summary kosong yang aman jika request gagal', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('D1 timeout'));

      const summary = await getStoreCreditSummary();
      expect(summary).toEqual({
        totalCreditSales: 0,
        totalPaid: 0,
        outstandingDebt: 0,
        activeDebtorCount: 0,
        totalTransactions: 0,
      });
    });
  });

  describe('getStoreCreditLedger', () => {
    it('memuat mutasi buku besar bon toko dengan metadata Mesin 3 (due_date, is_overdue, installment_number) dari /api/store-credit', async () => {
      const mockLedger = [
        {
          id: 'sale-101',
          credit_id: 'fc-bon-1',
          date: '2026-11-01T08:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'INV-20261101-01',
          description: 'Belanja Bon Toko',
          debit: 100000,
          credit: 0,
          running_debt: 100000,
          due_date: '2026-12-01',
          is_overdue: false,
          remaining_balance: 80000,
          addition_count: 2,
          installment_count: 1,
          status: 'PARTIAL',
          cashier_name: 'Kasir Toko Maya',
          source_type: 'sale',
        },
        {
          id: 'pay-201',
          credit_id: 'fc-bon-1',
          date: '2026-11-02T09:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'BYR-001',
          parent_invoice_no: 'INV-20261101-01',
          period_number: 1,
          installment_number: 1,
          description: 'Angsuran ke-1 Bon Toko',
          debit: 0,
          credit: 70000,
          running_debt: 30000,
          status: 'PARTIAL',
          cashier_name: 'Kasir Toko Maya',
          source_type: 'payment',
        },
        {
          id: 'sale-102',
          credit_id: 'fc-bon-1',
          date: '2026-11-03T10:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'INV-20261103-01',
          description: 'Belanja Bon Toko',
          debit: 50000,
          credit: 0,
          running_debt: 80000,
          due_date: '2026-12-15',
          is_overdue: false,
          status: 'UNPAID',
          cashier_name: 'Kasir Toko Maya',
          source_type: 'sale',
        },
      ];

      vi.mocked(apiFetch).mockResolvedValueOnce({
        ledger: mockLedger,
        summary: {
          totalCreditSales: 150000,
          totalPaid: 70000,
          outstandingDebt: 80000,
          activeDebtorCount: 1,
          totalTransactions: 3,
        },
        totalItems: 3,
      });

      const ledger = await getStoreCreditLedger();

      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit', { method: 'GET' });
      expect(ledger.items).toHaveLength(3);
      expect(ledger.items[0].running_debt).toBe(100000);
      expect(ledger.items[0].due_date).toBe('2026-12-01');
      expect(ledger.items[0].addition_count).toBe(2);
      expect(ledger.items[1].running_debt).toBe(30000);
      expect(ledger.items[1].parent_invoice_no).toBe('INV-20261101-01');
      expect(ledger.items[1].installment_number).toBe(1);
      expect(ledger.items[2].running_debt).toBe(80000);
      expect(ledger.totalItems).toBe(3);
    });

    it('mengirim parameter filter status, member_id, tanggal, dan search pada URL query string', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        ledger: [
          {
            id: 's-2',
            date: '2026-11-02',
            member_id: 'm-2',
            member_name: 'Budi',
            member_nrp: '1234',
            reference_no: 'INV-2',
            description: 'Bon',
            debit: 50000,
            credit: 0,
            running_debt: 50000,
            status: 'UNPAID',
            cashier_name: 'Kasir',
            source_type: 'sale',
          },
        ],
        totalItems: 1,
      });

      const resUnpaid = await getStoreCreditLedger({
        memberId: 'm-2',
        statusFilter: 'UNPAID',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        searchQuery: 'INV-2',
      });

      expect(apiFetch).toHaveBeenCalledWith(
        '/api/store-credit?member_id=m-2&status=UNPAID&start_date=2026-11-01&end_date=2026-11-30&search=INV-2',
        { method: 'GET' }
      );
      expect(resUnpaid.items).toHaveLength(1);
      expect(resUnpaid.items[0].reference_no).toBe('INV-2');
    });
  });

  describe('settleStoreCredit, payStoreCreditInstallment & cancelStoreCreditInstallment', () => {
    it('mengirim pembayaran cicilan ke POST /api/store-credit/payments dan menginvalidasi cache flexible_credits', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        paymentId: 'new-pay-uuid',
        installmentNumber: 1,
        isCycleClosed: false,
      });

      const res = await settleStoreCredit({
        memberId: 'm-1',
        saleId: 'sale-1',
        amount: 50000,
        paymentMethod: 'tunai',
        referenceNo: 'KWITANSI-01',
        notes: 'Bayar lunas kasir',
      });

      expect(res.success).toBe(true);
      expect(res.paymentId).toBe('new-pay-uuid');
      expect(res.installmentNumber).toBe(1);
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit/payments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'settle',
          member_id: 'm-1',
          sale_id: 'sale-1',
          amount: 50000,
          payment_method: 'tunai',
          receipt_number: 'KWITANSI-01',
          notes: 'Bayar lunas kasir',
          transaction_date: undefined,
          period_year: undefined,
          period_month: undefined,
        }),
      });
    });

    it('settleStoreCredit dengan creditId langsung memanggil /api/flexible-credits/:id/installments (Angsuran ke-n)', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        installmentNumber: 2,
        isCycleClosed: true,
        cashFlowRecorded: true,
        credit: {
          id: 'fc-bon-1',
          member_id: 'm-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-11-01',
          last_addition_date: '2026-11-01',
          due_date: '2026-12-15',
          total_principal_accumulated: 100000,
          total_paid: 100000,
          remaining_balance: 0,
          addition_count: 1,
          installment_count: 2,
          status: 'PAID',
          closed_at: '2026-11-25',
          installments: [
            { installment_number: 1, date: '2026-11-10', period: '2026-11', amount: 40000, balance_after: 60000, method: 'tunai', ref: 'ANG-1' },
            { installment_number: 2, date: '2026-11-25', period: '2026-11', amount: 60000, balance_after: 0, method: 'tunai', ref: 'ANG-2' },
          ],
        },
      });

      const res = await settleStoreCredit({
        memberId: 'm-1',
        creditId: 'fc-bon-1',
        amount: 60000,
        paymentMethod: 'tunai',
        referenceNo: 'ANG-2',
        transactionDate: '2026-11-25',
      });

      expect(res.success).toBe(true);
      expect(res.installmentNumber).toBe(2);
      expect(res.isCycleClosed).toBe(true);
      expect(res.receiptNumber).toBe('ANG-2');
      expect(res.credit?.status).toBe('PAID');
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits/fc-bon-1/installments', {
        method: 'POST',
        body: JSON.stringify({
          credit_id: 'fc-bon-1',
          amount: 60000,
          transaction_date: '2026-11-25',
          method: 'tunai',
          ref: 'ANG-2',
        }),
      });
    });

    it('mendukung pelunasan global per anggota tanpa saleId untuk alokasi Mesin 3 di D1', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        payment: { id: 'pay-fifo-1' },
      });

      const res = await settleStoreCredit({
        memberId: 'm-1',
        amount: 35000,
        paymentMethod: 'potong_gaji',
        referenceNo: 'BYR-GLOBAL',
        transactionDate: '2026-11-25',
        periodYear: 2026,
        periodMonth: 11,
      });

      expect(res.success).toBe(true);
      expect(res.paymentId).toBe('pay-fifo-1');
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit/payments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'settle',
          member_id: 'm-1',
          sale_id: undefined,
          amount: 35000,
          payment_method: 'potong_gaji',
          receipt_number: 'BYR-GLOBAL',
          notes: undefined,
          transaction_date: '2026-11-25',
          period_year: 2026,
          period_month: 11,
        }),
      });
    });

    it('gagal jika nominal pembayaran nol atau negatif maupun memberId kosong', async () => {
      const resZero = await settleStoreCredit({
        memberId: 'm-1',
        amount: 0,
        paymentMethod: 'potong_gaji',
      });
      expect(resZero.success).toBe(false);
      expect(resZero.error).toContain('lebih dari Rp 0');

      const resNoMember = await settleStoreCredit({
        memberId: '',
        amount: 10000,
        paymentMethod: 'tunai',
      });
      expect(resNoMember.success).toBe(false);
      expect(resNoMember.error).toContain('Pilih anggota');
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('payStoreCreditInstallment mengambil siklus aktif real-time bila creditId tidak diberikan dan menyetor Angsuran ke-n', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          credits: [
            {
              id: 'fc-bon-rt-1',
              member_id: 'm-rt',
              credit_type: 'BON_TOKO',
              opened_date: '2026-12-01',
              last_addition_date: '2026-12-01',
              due_date: '2026-12-30',
              total_principal_accumulated: 120000,
              total_paid: 20000,
              remaining_balance: 100000,
              addition_count: 1,
              installment_count: 1,
              status: 'ACTIVE',
            },
          ],
        })
        .mockResolvedValueOnce({
          success: true,
          installmentNumber: 2,
          isCycleClosed: true,
          cashFlowRecorded: true,
          credit: {
            id: 'fc-bon-rt-1',
            member_id: 'm-rt',
            credit_type: 'BON_TOKO',
            opened_date: '2026-12-01',
            last_addition_date: '2026-12-01',
            due_date: '2026-12-30',
            total_principal_accumulated: 120000,
            total_paid: 120000,
            remaining_balance: 0,
            addition_count: 1,
            installment_count: 2,
            status: 'PAID',
            closed_at: '2026-12-14',
            installments: [
              { installment_number: 1, date: '2026-12-05', period: '2026-12', amount: 20000, balance_after: 100000, method: 'tunai', ref: 'ANG-1' },
              { installment_number: 2, date: '2026-12-14', period: '2026-12', amount: 100000, balance_after: 0, method: 'tunai', ref: 'ANG-2' },
            ],
          },
        });

      const res = await payStoreCreditInstallment({
        memberId: 'm-rt',
        amount: 0,
        settleFull: true,
        paymentMethod: 'tunai',
        receiptNo: 'ANG-2',
        transactionDate: '2026-12-14',
      });

      expect(res.success).toBe(true);
      expect(res.creditId).toBe('fc-bon-rt-1');
      expect(res.installmentNumber).toBe(2);
      expect(res.isCycleClosed).toBe(true);
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenNthCalledWith(
        1,
        '/api/flexible-credits?member_id=m-rt&realtime=1&credit_type=BON_TOKO',
        { method: 'GET', cache: 'no-store' }
      );
      expect(apiFetch).toHaveBeenNthCalledWith(
        2,
        '/api/flexible-credits/fc-bon-rt-1/installments',
        {
          method: 'POST',
          body: JSON.stringify({
            credit_id: 'fc-bon-rt-1',
            amount: 100000,
            transaction_date: '2026-12-14',
            method: 'tunai',
            ref: 'ANG-2',
          }),
        }
      );
    });

    it('cancelStoreCreditInstallment membatalkan Angsuran ke-n, mengembalikan status ACTIVE, dan menginvalidasi cache flexible_credits', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        cashFlowAction: 'decremented',
        cancelledInstallment: {
          installment_number: 2,
          date: '2026-12-14',
          period: '2026-12',
          amount: 60000,
          balance_after: 0,
        },
        credit: {
          id: 'fc-bon-1',
          member_id: 'm-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-11-01',
          last_addition_date: '2026-11-01',
          due_date: '2026-12-15',
          total_principal_accumulated: 100000,
          total_paid: 40000,
          remaining_balance: 60000,
          addition_count: 1,
          installment_count: 1,
          status: 'ACTIVE',
          closed_at: null,
        },
      });

      const res = await cancelStoreCreditInstallment({
        creditId: 'fc-bon-1',
        installmentNumber: 2,
      });

      expect(res.success).toBe(true);
      expect(res.credit?.status).toBe('ACTIVE');
      expect(res.credit?.remaining_balance).toBe(60000);
      expect(res.cancelledInstallment?.installment_number).toBe(2);
      expect(res.cashFlowAction).toBe('decremented');
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits/installments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_installment',
          credit_id: 'fc-bon-1',
          installment_number: 2,
        }),
      });

      // 409 Conflict guard when another ACTIVE cycle exists
      vi.mocked(apiFetch).mockRejectedValueOnce(
        new ApiError(
          409,
          'Sudah ada siklus BON_TOKO ACTIVE yang lebih baru.',
          { code: 'ACTIVE_CYCLE_ALREADY_EXISTS' },
          'ACTIVE_CYCLE_ALREADY_EXISTS'
        )
      );
      const conflictRes = await cancelStoreCreditInstallment({
        creditId: 'fc-bon-1',
        installmentNumber: 1,
      });
      expect(conflictRes).toEqual({
        success: false,
        error: 'Sudah ada siklus BON_TOKO ACTIVE yang lebih baru.',
        errorCode: 'ACTIVE_CYCLE_ALREADY_EXISTS',
      });
    });
  });

  describe('getMemberActiveDebt & getMembersWithDebt', () => {
    it('getMemberActiveDebt membaca sisa utang BON_TOKO aktif secara real-time dari Mesin 3', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            remaining_balance: 40000,
            status: 'ACTIVE',
            due_date: '2026-12-30',
          },
        ],
      });

      const debt = await getMemberActiveDebt('m-1');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/flexible-credits?member_id=m-1&realtime=1&credit_type=BON_TOKO',
        { method: 'GET', cache: 'no-store' }
      );
      expect(debt).toBe(40000);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            remaining_balance: -5000,
            status: 'ACTIVE',
          },
        ],
      });
      expect(await getMemberActiveDebt('m-1')).toBe(0);
    });

    it('getMembersWithDebt membaca cache flexible_credits (BON_TOKO) dan mengurutkan anggota berutang aktif berdasarkan nama', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-2',
            member_id: 'm-2',
            credit_type: 'BON_TOKO',
            member_nama: 'Zainal',
            member_nrp: '222',
            remaining_balance: 100000,
            due_date: '2026-12-31',
            is_overdue: false,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            member_nama: 'Andi',
            member_nrp: '111',
            remaining_balance: 100000,
            due_date: '2026-01-10',
            is_overdue: true,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bon-3',
            member_id: 'm-3',
            credit_type: 'BON_TOKO',
            member_nama: 'Lunas Member',
            member_nrp: '333',
            remaining_balance: 0,
            status: 'PAID',
          },
          {
            id: 'fc-dana-1',
            member_id: 'm-4',
            credit_type: 'DANA_TALANGAN',
            member_nama: 'Bukan Bon Toko',
            member_nrp: '444',
            remaining_balance: 200000,
            status: 'ACTIVE',
          },
        ],
      });

      const debtors = await getMembersWithDebt();
      expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits?scope=active', {
        method: 'GET',
      });
      expect(debtors).toEqual([
        {
          id: 'm-1',
          nama: 'Andi',
          nrp: '111',
          debt: 100000,
          creditId: 'fc-bon-1',
          dueDate: '2026-01-10',
          isOverdue: true,
        },
        {
          id: 'm-2',
          nama: 'Zainal',
          nrp: '222',
          debt: 100000,
          creditId: 'fc-bon-2',
          dueDate: '2026-12-31',
          isOverdue: false,
        },
      ]);
    });
  });

  describe('getMemberUnpaidStoreCreditSummary & createOrTakeoverStoreCreditPlan', () => {
    it('mengambil sisa saldo, due_date, is_overdue, activeCredit, dan activePlan Mesin 3 secara real-time', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            opened_date: '2026-01-05',
            last_addition_date: '2026-01-10',
            due_date: '2026-01-20',
            is_overdue: true,
            total_principal_accumulated: 200000,
            total_paid: 50000,
            remaining_balance: 150000,
            addition_count: 2,
            installment_count: 1,
            status: 'ACTIVE',
            additions: [
              { date: '2026-01-05', period: '2026-01', amount: 100000, due_date: '2026-01-15' },
              { date: '2026-01-10', period: '2026-01', amount: 100000, due_date: '2026-01-20' },
            ],
            installments: [
              { installment_number: 1, date: '2026-01-12', period: '2026-01', amount: 50000, balance_after: 150000 },
            ],
          },
        ],
      });

      const summary = await getMemberUnpaidStoreCreditSummary('m-1');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/flexible-credits?member_id=m-1&realtime=1&credit_type=BON_TOKO',
        { method: 'GET', cache: 'no-store' }
      );
      expect(summary.unpaidBalance).toBe(150000);
      expect(summary.due_date).toBe('2026-01-20');
      expect(summary.is_overdue).toBe(true);
      expect(summary.addition_count).toBe(2);
      expect(summary.installment_count).toBe(1);
      expect(summary.activePlan?.id).toBe('fc-bon-1');
      expect(summary.activePlan?.due_date).toBe('2026-01-20');
      expect(summary.activePlan?.is_overdue).toBe(true);
      expect(summary.activePlan?.schedules).toEqual([]);
      expect(summary.activeCredit?.id).toBe('fc-bon-1');
    });

    it('mengembalikan default aman jika memberId kosong atau API error', async () => {
      const expectedDefault = {
        unpaidBalance: 0,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 0,
        due_date: null,
        is_overdue: false,
        addition_count: 0,
        installment_count: 0,
        activeCredit: null,
      };

      expect(await getMemberUnpaidStoreCreditSummary('')).toEqual(expectedDefault);

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));
      expect(await getMemberUnpaidStoreCreditSummary('m-1')).toEqual(expectedDefault);
    });

    it('createOrTakeoverStoreCreditPlan mengembalikan pesan bahwa akumulasi dijalankan atomik di /api/pos/checkout', async () => {
      const res = await createOrTakeoverStoreCreditPlan({
        memberId: 'm-1',
        saleId: 's-1',
        previousUnpaidBalance: 0,
        newCreditAmount: 100000,
        tenorMonths: 2,
      });

      expect(res.success).toBe(false);
      expect(res.error).toContain('/api/pos/checkout');
    });
  });

  describe('getActiveStoreCreditPlans, getSyncedActiveStoreCreditCycles & payStoreCreditSchedule', () => {
    it('getActiveStoreCreditPlans membaca BON_TOKO dari cache flexible_credits dan mengurutkan berdasarkan due_date', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          versions: { flexible_credits: 7 },
          updatedAt: {},
        }),
      } as Response);

      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-late',
            member_id: 'm-2',
            credit_type: 'BON_TOKO',
            opened_date: '2026-12-01',
            last_addition_date: '2026-12-01',
            due_date: '2026-12-25',
            is_overdue: false,
            total_principal_accumulated: 120000,
            total_paid: 20000,
            remaining_balance: 100000,
            addition_count: 1,
            installment_count: 1,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bon-soon',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            opened_date: '2026-11-15',
            last_addition_date: '2026-11-15',
            due_date: '2026-12-05',
            is_overdue: true,
            total_principal_accumulated: 80000,
            total_paid: 0,
            remaining_balance: 80000,
            addition_count: 1,
            installment_count: 0,
            status: 'ACTIVE',
          },
          {
            id: 'fc-dana-skip',
            member_id: 'm-3',
            credit_type: 'DANA_TALANGAN',
            remaining_balance: 500000,
            status: 'ACTIVE',
          },
        ],
      });

      const plans = await getActiveStoreCreditPlans();
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits?scope=active', {
        method: 'GET',
      });
      expect(plans).toHaveLength(2);
      expect(plans.map((p) => p.id)).toEqual(['fc-bon-soon', 'fc-bon-late']);
      expect(plans[0].is_overdue).toBe(true);
      expect(plans[0].remaining_balance).toBe(80000);
      expect(plans[0].schedules).toEqual([]);

      // Subsequent call hits local 'flexible_credits' cache without calling apiFetch again
      const cachedCycles = await getSyncedActiveStoreCreditCycles();
      expect(cachedCycles).toHaveLength(2);
      expect(apiFetch).toHaveBeenCalledTimes(1);

      vi.mocked(apiFetch).mockResolvedValueOnce({ credits: [] });
      await getAllStoreCreditCycles('PAID');
      expect(apiFetch).toHaveBeenLastCalledWith(
        '/api/flexible-credits?credit_type=BON_TOKO&status=PAID',
        { method: 'GET', cache: 'no-store' }
      );
    });

    it('payStoreCreditSchedule mengirim Angsuran ke-n ke /api/flexible-credits/:id/installments bila creditId disediakan', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        installmentNumber: 1,
        isCycleClosed: false,
        credit: {
          id: 'fc-bon-1',
          member_id: 'm-1',
          credit_type: 'BON_TOKO',
          remaining_balance: 50000,
          status: 'ACTIVE',
        },
      });

      const res = await payStoreCreditSchedule({
        scheduleId: 'fc-bon-1',
        creditId: 'fc-bon-1',
        amount: 50000,
        paymentMethod: 'potong_gaji',
        receiptNo: 'KWT-ANGS-01',
        notes: 'Angsuran ke-1',
      });

      expect(res.success).toBe(true);
      expect(res.paymentId).toBe('fc-bon-1#1');
      expect(res.installmentNumber).toBe(1);
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits/fc-bon-1/installments', {
        method: 'POST',
        body: JSON.stringify({
          credit_id: 'fc-bon-1',
          amount: 50000,
          method: 'potong_gaji',
          ref: 'KWT-ANGS-01',
          notes: 'Angsuran ke-1',
        }),
      });
    });

    it('payStoreCreditSchedule mengirim action pay_schedule + credit_id ke POST /api/store-credit/payments pada jalur kompatibilitas', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        scheduleId: 'fc-bon-legacy',
        paymentId: 'pay-sch-1',
      });

      const res = await payStoreCreditSchedule({
        scheduleId: 'fc-bon-legacy',
        amount: 50000,
        paymentMethod: 'potong_gaji',
        receiptNo: 'KWT-ANGS-01',
        notes: 'Angsuran Januari 2026',
      });

      expect(res).toEqual({
        success: true,
        scheduleId: 'fc-bon-legacy',
        paymentId: 'pay-sch-1',
        installmentNumber: undefined,
        isCycleClosed: undefined,
        credit: undefined,
      });
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit/payments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay_schedule',
          schedule_id: 'fc-bon-legacy',
          credit_id: 'fc-bon-legacy',
          amount: 50000,
          payment_method: 'potong_gaji',
          receipt_number: 'KWT-ANGS-01',
          notes: 'Angsuran Januari 2026',
        }),
      });
    });

    it('payStoreCreditSchedule memvalidasi scheduleId dan nominal > 0 serta mengembalikan error jika API gagal', async () => {
      const noSched = await payStoreCreditSchedule({
        scheduleId: '',
        amount: 50000,
        paymentMethod: 'tunai',
      });
      expect(noSched.success).toBe(false);
      expect(noSched.error).toContain('ID jadwal / siklus angsuran wajib diisi');

      const zeroAmt = await payStoreCreditSchedule({
        scheduleId: 'fc-bon-1',
        amount: 0,
        paymentMethod: 'tunai',
      });
      expect(zeroAmt.success).toBe(false);
      expect(zeroAmt.error).toContain('Nominal pembayaran harus lebih dari 0');

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Siklus sudah lunas'));
      const errRes = await payStoreCreditSchedule({
        scheduleId: 'fc-bon-1',
        amount: 50000,
        paymentMethod: 'tunai',
      });
      expect(errRes).toEqual({
        success: false,
        error: 'Siklus sudah lunas',
      });
    });
  });

  describe('syncUnrecordedStoreCreditPaymentsToCashFlow & formatStoreCreditCashFlowDescription', () => {
    it('syncUnrecordedStoreCreditPaymentsToCashFlow mengembalikan syncedCount = 0 karena D1 menulis cash_flow secara atomik', async () => {
      const res1 = await syncUnrecordedStoreCreditPaymentsToCashFlow();
      const res2 = await syncStoreCreditPaymentsToCashFlow();
      expect(res1).toEqual({ syncedCount: 0 });
      expect(res2).toEqual({ syncedCount: 0 });
      expect(apiFetch).not.toHaveBeenCalled();
    });

    it('formats explicit cash flow descriptions for Potong Gaji, Tunai Kasir, and Transfer Bank', () => {
      expect(
        formatStoreCreditCashFlowDescription({
          paymentMethod: 'PAYROLL_DEDUCTION',
          receiptNumber: 'BYR-001',
          memberNrp: '88010001',
          memberName: 'Budi Santoso',
          paidAmount: 100000,
          remainingDebt: 50000,
        })
      ).toBe(
        'Pelunasan Bon Toko (Potong Gaji • BYR-001) — 88010001 - Budi Santoso | Piutang -Rp 100.000 (Sisa Piutang: Rp 50.000)'
      );

      expect(
        formatStoreCreditCashFlowDescription({
          paymentMethod: 'tunai',
          receiptNumber: 'BYR-002',
          memberNrp: '88010002',
          memberName: 'Siti Aminah',
          paidAmount: 75000,
          remainingDebt: 0,
        })
      ).toBe(
        'Pelunasan Bon Toko (Tunai Kasir • BYR-002) — 88010002 - Siti Aminah | Piutang -Rp 75.000 (Sisa Piutang: Rp 0)'
      );

      expect(
        formatStoreCreditCashFlowDescription({
          paymentMethod: 'TRANSFER',
          paidAmount: 40000,
          remainingDebt: null,
        })
      ).toBe('Pelunasan Bon Toko (Transfer Bank) | Piutang -Rp 40.000');
    });

    it('getOutstandingStoreCreditSummary returns totalOutstandingReceivable and activeDebtorsCount from Mesin 3', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            total_principal_accumulated: 200000,
            total_paid: 50000,
            remaining_balance: 150000,
            status: 'ACTIVE',
          },
          {
            id: 'fc-bon-2',
            member_id: 'm-2',
            credit_type: 'BON_TOKO',
            total_principal_accumulated: 100000,
            total_paid: 0,
            remaining_balance: 100000,
            status: 'ACTIVE',
          },
        ],
      });

      const summary = await getOutstandingStoreCreditSummary();
      expect(summary).toEqual({
        totalOutstandingReceivable: 250000,
        activeDebtorsCount: 2,
        totalCreditSales: 300000,
        totalRepaid: 50000,
      });
    });
  });

  describe('getActiveStoreCreditByMember & applyStoreCreditShuOffset', () => {
    it('mengembalikan sisa piutang bon toko aktif per member_id hingga tanggal asOfDate dari flexible_credits', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-bon-1',
            member_id: 'm-1',
            credit_type: 'BON_TOKO',
            status: 'PAID',
            additions: [
              { date: '2026-11-10', period: '2026-11', amount: 18000, due_date: '2026-12-10' },
            ],
            installments: [
              // Dibayar setelah asOfDate 2026-12-31 sehingga belum terhitung pada posisi 2026-12-31
              { installment_number: 1, date: '2027-01-05', period: '2027-01', amount: 18000, balance_after: 0 },
            ],
          },
          {
            id: 'fc-bon-2',
            member_id: 'm-2',
            credit_type: 'BON_TOKO',
            status: 'PAID',
            additions: [
              { date: '2026-10-01', period: '2026-10', amount: 50000, due_date: '2026-11-01' },
            ],
            installments: [
              { installment_number: 1, date: '2026-11-15', period: '2026-11', amount: 50000, balance_after: 0 },
            ],
          },
        ],
      });

      const activeMap = await getActiveStoreCreditByMember('2026-12-31');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/flexible-credits?credit_type=BON_TOKO&status=ALL',
        {
          method: 'GET',
          cache: 'no-store',
        }
      );
      expect(activeMap).toEqual({ 'm-1': 18000 });
    });

    it('melunasi tagihan bon toko via kompensasi_potong_shu pada /api/store-credit/payments dan menginvalidasi cache flexible_credits', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        payments: [{ id: 'pay-shu-1', amount: 18000 }],
      });

      const res = await applyStoreCreditShuOffset(
        [
          { memberId: 'm-1', amount: 18000 },
          { memberId: 'm-zero', amount: 0 },
        ],
        '2026-12-31',
        2026
      );

      expect(res).toEqual({
        settledMembersCount: 1,
        totalOffsetAmount: 18000,
        settledSchedulesCount: 1,
        errors: [],
      });
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit/payments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'settle',
          member_id: 'm-1',
          amount: 18000,
          payment_method: 'kompensasi_potong_shu',
          notes: 'Kompensasi Potong SHU Tahun Buku 2026',
          transaction_date: '2026-12-31',
          period_year: 2026,
          period_month: 12,
        }),
      });
    });

    it('menangkap kegagalan kompensasi per anggota ke dalam array errors tanpa menghentikan batch berikutnya', async () => {
      vi.mocked(apiFetch)
        .mockRejectedValueOnce(new Error('Saldo bon tidak ditemukan'))
        .mockResolvedValueOnce({ success: true, payments: [{ id: 'pay-shu-2' }] });

      const res = await applyStoreCreditShuOffset(
        [
          { memberId: 'm-fail', amount: 25000 },
          { memberId: 'm-ok', amount: 30000 },
        ],
        '2026-12-31',
        2026
      );

      expect(res.settledMembersCount).toBe(1);
      expect(res.totalOffsetAmount).toBe(30000);
      expect(res.settledSchedulesCount).toBe(1);
      expect(res.errors).toEqual([
        'Gagal memproses kompensasi bon anggota m-fail: Saldo bon tidak ditemukan',
      ]);
    });
  });
});
