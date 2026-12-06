import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getStoreCreditSummary,
  getStoreCreditLedger,
  settleStoreCredit,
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
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('storeCreditLedgerService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    it('memuat ringkasan metrik global Piutang Bon Toko dari GET /api/store-credit', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        summary: {
          totalCreditSales: 450000,
          totalPaid: 350000,
          outstandingDebt: 100000,
          activeDebtorCount: 1,
          totalTransactions: 5,
        },
      });

      const summary = await getStoreCreditSummary();

      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit', { method: 'GET' });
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
    it('memuat mutasi buku besar bon toko dengan running_debt dan parent_invoice_no dari /api/store-credit', async () => {
      const mockLedger = [
        {
          id: 'sale-101',
          date: '2026-11-01T08:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'INV-20261101-01',
          description: 'Belanja Bon Toko',
          debit: 100000,
          credit: 0,
          running_debt: 100000,
          status: 'PARTIAL',
          cashier_name: 'Kasir Toko Maya',
          source_type: 'sale',
        },
        {
          id: 'pay-201',
          date: '2026-11-02T09:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'BYR-001',
          parent_invoice_no: 'INV-20261101-01',
          period_number: 1,
          description: 'Cicilan gaji Nov',
          debit: 0,
          credit: 70000,
          running_debt: 30000,
          status: 'PARTIAL',
          cashier_name: 'Kasir Toko Maya',
          source_type: 'payment',
        },
        {
          id: 'sale-102',
          date: '2026-11-03T10:00:00Z',
          member_id: 'm-1',
          member_name: 'Serma Agus',
          member_nrp: '778899',
          reference_no: 'INV-20261103-01',
          description: 'Belanja Bon Toko',
          debit: 50000,
          credit: 0,
          running_debt: 80000,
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
      expect(ledger.items[1].running_debt).toBe(30000);
      expect(ledger.items[1].parent_invoice_no).toBe('INV-20261101-01');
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

  describe('settleStoreCredit', () => {
    it('mengirim pembayaran cicilan ke POST /api/store-credit/payments dan mengembalikan paymentId', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        paymentId: 'new-pay-uuid',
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

    it('mendukung pelunasan global per anggota tanpa saleId untuk alokasi FIFO di D1', async () => {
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
  });

  describe('getMemberActiveDebt & getMembersWithDebt', () => {
    it('getMemberActiveDebt mengembalikan sisa utang bon anggota dengan tepat dan clamping >= 0', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ unpaidBalance: 40000 });

      const debt = await getMemberActiveDebt('m-1');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/store-credit?mode=member-summary&member_id=m-1',
        { method: 'GET' }
      );
      expect(debt).toBe(40000);

      vi.mocked(apiFetch).mockResolvedValueOnce({ unpaidBalance: -5000 });
      expect(await getMemberActiveDebt('m-1')).toBe(0);
    });

    it('getMembersWithDebt mengembalikan daftar anggota yang masih memiliki sisa utang > 0 terurut nama', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        ledger: [
          { member_id: 'm-2', member_name: 'Zainal', member_nrp: '222', debit: 100000, credit: 0 },
          { member_id: 'm-1', member_name: 'Andi', member_nrp: '111', debit: 150000, credit: 50000 },
          { member_id: 'm-3', member_name: 'Lunas Member', member_nrp: '333', debit: 80000, credit: 80000 },
        ],
      });

      const debtors = await getMembersWithDebt();
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit', { method: 'GET' });
      expect(debtors).toEqual([
        { id: 'm-1', nama: 'Andi', nrp: '111', debt: 100000 },
        { id: 'm-2', nama: 'Zainal', nrp: '222', debt: 100000 },
      ]);
    });
  });

  describe('getMemberUnpaidStoreCreditSummary & createOrTakeoverStoreCreditPlan', () => {
    it('mengambil sisa saldo, activePlan, existingTenor, dan existingMonthlyInstallment dari member-summary', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        unpaidBalance: 150000,
        activePlan: {
          id: 'plan-1',
          member_id: 'm-1',
          total_amount: 150000,
          tenor_months: 3,
          monthly_installment: 50000,
          status: 'active',
        },
        existingTenor: 3,
        existingMonthlyInstallment: 50000,
      });

      const summary = await getMemberUnpaidStoreCreditSummary('m-1');
      expect(apiFetch).toHaveBeenCalledWith(
        '/api/store-credit?mode=member-summary&member_id=m-1',
        { method: 'GET' }
      );
      expect(summary.unpaidBalance).toBe(150000);
      expect(summary.activePlan?.id).toBe('plan-1');
      expect(summary.existingTenor).toBe(3);
      expect(summary.existingMonthlyInstallment).toBe(50000);
    });

    it('mengembalikan default aman jika memberId kosong atau API error', async () => {
      expect(await getMemberUnpaidStoreCreditSummary('')).toEqual({
        unpaidBalance: 0,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 0,
      });

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));
      expect(await getMemberUnpaidStoreCreditSummary('m-1')).toEqual({
        unpaidBalance: 0,
        activePlan: null,
        existingTenor: 1,
        existingMonthlyInstallment: 0,
      });
    });

    it('createOrTakeoverStoreCreditPlan mengembalikan pesan bahwa takeover dijalankan atomik di /api/pos/checkout', async () => {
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

  describe('getActiveStoreCreditPlans & payStoreCreditSchedule', () => {
    it('getActiveStoreCreditPlans mengambil rencana aktif dan mengurutkan schedules berdasarkan period_number', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        plans: [
          {
            id: 'plan-1',
            member_id: 'm-1',
            status: 'active',
            schedules: [
              { id: 'sch-2', period_number: 2, target_amount: 50000 },
              { id: 'sch-1', period_number: 1, target_amount: 50000 },
            ],
          },
        ],
      });

      const plans = await getActiveStoreCreditPlans();
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit?plan_status=active', {
        method: 'GET',
      });
      expect(plans).toHaveLength(1);
      expect(plans[0].schedules.map((s) => s.period_number)).toEqual([1, 2]);
    });

    it('payStoreCreditSchedule mengirim action pay_schedule ke POST /api/store-credit/payments', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: true,
        scheduleId: 'sch-1',
        paymentId: 'pay-sch-1',
      });

      const res = await payStoreCreditSchedule({
        scheduleId: 'sch-1',
        amount: 50000,
        paymentMethod: 'potong_gaji',
        receiptNo: 'KWT-ANGS-01',
        notes: 'Angsuran Januari 2026',
      });

      expect(res).toEqual({
        success: true,
        scheduleId: 'sch-1',
        paymentId: 'pay-sch-1',
      });
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit/payments', {
        method: 'POST',
        body: JSON.stringify({
          action: 'pay_schedule',
          schedule_id: 'sch-1',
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
      expect(noSched.error).toContain('ID jadwal angsuran');

      const zeroAmt = await payStoreCreditSchedule({
        scheduleId: 'sch-1',
        amount: 0,
        paymentMethod: 'tunai',
      });
      expect(zeroAmt.success).toBe(false);
      expect(zeroAmt.error).toContain('Nominal pembayaran harus lebih dari 0');

      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Schedule sudah lunas'));
      const errRes = await payStoreCreditSchedule({
        scheduleId: 'sch-1',
        amount: 50000,
        paymentMethod: 'tunai',
      });
      expect(errRes).toEqual({
        success: false,
        error: 'Schedule sudah lunas',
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

    it('getOutstandingStoreCreditSummary returns totalOutstandingReceivable and activeDebtorsCount', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        summary: {
          totalCreditSales: 300000,
          totalPaid: 50000,
          outstandingDebt: 250000,
          activeDebtorCount: 2,
          totalTransactions: 3,
        },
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
    it('mengembalikan sisa piutang bon toko aktif per member_id hingga tanggal asOfDate', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        ledger: [
          { member_id: 'm-1', debit: 18000, credit: 0 },
          { member_id: 'm-2', debit: 50000, credit: 0 },
          { member_id: 'm-2', debit: 0, credit: 50000 },
        ],
      });

      const activeMap = await getActiveStoreCreditByMember('2026-12-31');
      expect(apiFetch).toHaveBeenCalledWith('/api/store-credit?end_date=2026-12-31', {
        method: 'GET',
      });
      expect(activeMap).toEqual({ 'm-1': 18000 });
    });

    it('melunasi tagihan bon toko via kompensasi_potong_shu pada /api/store-credit/payments dan mengembalikan agregat sukses', async () => {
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
