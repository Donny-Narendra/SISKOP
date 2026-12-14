import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  getAllFailedDebits,
  getRealtimeMemberFailedDebit,
  computeFailedDebitSummary,
  resolveFailedDebitEffectivePeriod,
  recordOrTopupFailedDebit,
  recordFailedDebitPayment,
  cancelFailedDebitInstallment,
  getFailedDebitHistory,
  getAllFailedDebitDataForExport,
  importFailedDebitsBatch,
  resetAllFailedDebitsData,
  FlexibleCreditOverdueError,
  type FailedDebitRecord,
} from './failedDebitService';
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

describe('failedDebitService (Mesin 3 DANA_TALANGAN)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockReset();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  it('recordOrTopupFailedDebit posts with manual dueDate to /api/failed-debits, invalidates flexible_credits cache, and normalizes response', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    const payload = {
      memberId: 'mem-1',
      amount: 500000,
      dueDate: '2026-12-30',
      txDate: '2026-11-29',
      description: 'Talangan Angsuran Simpanan & Pihak Luar',
      userId: 'admin-1',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      mode: 'created',
      cashFlowRecorded: true,
      record: {
        id: 'fc-dana-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        opened_date: '2026-11-29',
        last_addition_date: '2026-11-29',
        due_date: '2026-12-30',
        total_principal: 500000,
        total_principal_accumulated: 500000,
        total_paid: 0,
        remaining_balance: 500000,
        addition_count: 1,
        installment_count: 0,
        status: 'active',
        created_at: '2026-11-29T08:00:00.000Z',
        updated_at: '2026-11-29T08:00:00.000Z',
        anggota: [{ id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' }],
        transactions: [
          {
            id: 'tx-1',
            failed_debit_id: 'fc-dana-1',
            member_id: 'mem-1',
            tx_type: 'disbursement',
            amount: 500000,
            balance_after: 500000,
            due_date: '2026-12-30',
            tx_date: '2026-11-29',
            description: 'Talangan Angsuran Simpanan & Pihak Luar',
            created_at: '2026-11-29T08:00:00.000Z',
          },
        ],
      },
      transaction: {
        id: 'tx-1',
        failed_debit_id: 'fc-dana-1',
        member_id: 'mem-1',
        tx_type: 'disbursement',
        amount: 500000,
        balance_after: 500000,
        due_date: '2026-12-30',
        tx_date: '2026-11-29',
        description: 'Talangan Angsuran Simpanan & Pihak Luar',
        created_at: '2026-11-29T08:00:00.000Z',
      },
      flexible_credit: {
        id: 'fc-dana-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        opened_date: '2026-11-29',
        last_addition_date: '2026-11-29',
        due_date: '2026-12-30',
        total_principal_accumulated: 500000,
        total_paid: 0,
        remaining_balance: 500000,
        addition_count: 1,
        installment_count: 0,
        status: 'ACTIVE',
      },
    });

    const result = await recordOrTopupFailedDebit(payload);

    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify({
        memberId: 'mem-1',
        amount: 500000,
        description: 'Talangan Angsuran Simpanan & Pihak Luar',
        txDate: '2026-11-29',
        userId: 'admin-1',
        dueDate: '2026-12-30',
        due_date: '2026-12-30',
      }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(result.mode).toBe('created');
    expect(result.cashFlowRecorded).toBe(true);
    expect(result.record.due_date).toBe('2026-12-30');
    expect(result.record.total_principal).toBe(500000);
    expect(result.record.remaining_balance).toBe(500000);
    expect(result.flexible_credit?.due_date).toBe('2026-12-30');
    expect(result.record.anggota).toEqual({
      id: 'mem-1',
      nrp: '112233',
      nama: 'Budi Santoso',
      pangkat: null,
      satker: null,
      tanggal_lahir: null,
    });
    expect(result.transaction.tx_type).toBe('disbursement');
    expect(result.transaction.balance_after).toBe(500000);
  });

  it('recordOrTopupFailedDebit handles 409 OVERDUE_ADMIN_APPROVAL_REQUIRED on overdue topup and retries with overdueOverride / adminOverrideAuth', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(
      new ApiError(
        409,
        'Siklus DANA_TALANGAN sudah lewat jatuh tempo.',
        {
          code: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
          details: {
            remaining_balance: 500000,
            due_date: '2026-01-10',
            credit_type: 'DANA_TALANGAN',
          },
        },
        'OVERDUE_ADMIN_APPROVAL_REQUIRED'
      )
    );

    let caughtErr: unknown;
    try {
      await recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 250000,
        dueDate: '2026-12-25',
        txDate: '2026-12-14',
        description: 'Talangan tambahan',
      });
    } catch (err) {
      caughtErr = err;
    }

    expect(caughtErr).toBeInstanceOf(FlexibleCreditOverdueError);
    expect(caughtErr).toMatchObject({
      status: 409,
      code: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
      remainingBalance: 500000,
      dueDate: '2026-01-10',
      creditType: 'DANA_TALANGAN',
    });

    vi.mocked(apiFetch).mockResolvedValueOnce({
      mode: 'topup',
      cashFlowRecorded: true,
      record: {
        id: 'fc-dana-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        due_date: '2026-12-25',
        total_principal: 750000,
        total_principal_accumulated: 750000,
        total_paid: 0,
        remaining_balance: 750000,
        addition_count: 2,
        status: 'active',
        created_at: '2026-01-01T08:00:00.000Z',
        updated_at: '2026-12-14T08:00:00.000Z',
      },
      transaction: {
        id: 'tx-2',
        failed_debit_id: 'fc-dana-1',
        member_id: 'mem-1',
        tx_type: 'topup',
        amount: 250000,
        balance_after: 750000,
        due_date: '2026-12-25',
        overdue_override: true,
        prev_due: '2026-01-10',
        new_due: '2026-12-25',
        approved_by: 'Admin Koperasi',
        reason: 'Sudah koordinasi bendahara',
        tx_date: '2026-12-14',
        description: 'Talangan tambahan',
        created_at: '2026-12-14T08:00:00.000Z',
      },
    });

    const retryRes = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 250000,
      dueDate: '2026-12-25',
      txDate: '2026-12-14',
      description: 'Talangan tambahan',
      adminOverrideAuth: {
        email: 'admin@koperasi.id',
        password: 'admin-password',
        reason: 'Sudah koordinasi bendahara',
      },
    });

    expect(retryRes.mode).toBe('topup');
    expect(retryRes.record.due_date).toBe('2026-12-25');
    expect(retryRes.transaction.overdue_override).toBe(true);
    expect(retryRes.transaction.approved_by).toBe('Admin Koperasi');
    const [, options] = vi.mocked(apiFetch).mock.calls[1];
    expect(JSON.parse(String(options?.body))).toMatchObject({
      due_date: '2026-12-25',
      admin_override_auth: {
        email: 'admin@koperasi.id',
        password: 'admin-password',
        reason: 'Sudah koordinasi bendahara',
      },
    });
  });

  it('recordOrTopupFailedDebit supports topup and note_adjustment (amount = 0) with period metadata', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        mode: 'topup',
        cashFlowRecorded: true,
        record: {
          id: 'fd-1',
          member_id: 'mem-1',
          due_date: '2026-02-28',
          total_principal: 750000,
          total_paid: 0,
          remaining_balance: 750000,
          status: 'active',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          created_at: '2026-11-15T08:00:00.000Z',
          updated_at: '2026-11-15T08:00:00.000Z',
        },
        transaction: {
          id: 'tx-2',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'topup',
          amount: 250000,
          balance_after: 750000,
          tx_date: '2026-01-31',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          description: 'Tambahan Talangan',
          created_at: '2026-11-15T08:00:00.000Z',
        },
      })
      .mockResolvedValueOnce({
        mode: 'note_adjustment',
        cashFlowRecorded: false,
        record: {
          id: 'fd-1',
          member_id: 'mem-1',
          total_principal: 750000,
          total_paid: 0,
          remaining_balance: 750000,
          status: 'active',
          created_at: '2026-11-15T08:00:00.000Z',
          updated_at: '2026-11-16T08:00:00.000Z',
        },
        transaction: {
          id: 'tx-3',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'note_adjustment',
          amount: 0,
          balance_after: 750000,
          tx_date: '2026-11-16',
          description: 'Catatan penjadwalan ulang',
          created_at: '2026-11-16T08:00:00.000Z',
        },
      });

    const topupRes = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 250000,
      dueDate: '2026-02-28',
      periodYear: 2026,
      periodMonth: 1,
      description: 'Tambahan Talangan',
    });
    expect(topupRes.mode).toBe('topup');
    expect(topupRes.record.transaction_date).toBe('2026-01-31');
    expect(topupRes.transaction.period_year).toBe(2026);
    expect(topupRes.transaction.period_month).toBe(1);

    const noteRes = await recordOrTopupFailedDebit({
      memberId: 'mem-1',
      amount: 0,
      txDate: '2026-11-16',
      description: 'Catatan penjadwalan ulang',
    });
    expect(noteRes.mode).toBe('note_adjustment');
    expect(noteRes.cashFlowRecorded).toBe(false);
    expect(noteRes.transaction.amount).toBe(0);
  });

  it('validates client-side inputs including required dueDate and rejects invalid payloads', async () => {
    await expect(
      recordOrTopupFailedDebit({
        memberId: '',
        amount: 100000,
        dueDate: '2026-12-30',
        description: 'Valid',
      })
    ).rejects.toThrow(/Anggota wajib dipilih/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 100000,
        dueDate: '2026-12-30',
        description: '   ',
      })
    ).rejects.toThrow(/Keterangan \/ catatan gagal debet wajib diisi/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: -100,
        dueDate: '2026-12-30',
        description: 'Negatif',
      })
    ).rejects.toThrow(/tidak boleh negatif/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 100000,
        dueDate: '',
        description: 'Tanpa jatuh tempo',
      })
    ).rejects.toThrow(/Batas waktu pelunasan \(due_date\) wajib diisi/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 100000,
        dueDate: '2026-02-30',
        description: 'Tanggal invalid',
      })
    ).rejects.toThrow(/Batas waktu pelunasan \(due_date\) wajib diisi/i);

    await expect(
      recordFailedDebitPayment({
        failedDebitId: '',
        amount: 100000,
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/Rekening Gagal Debet tidak valid/i);

    await expect(
      recordFailedDebitPayment({
        failedDebitId: 'fd-1',
        amount: 0,
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/lebih besar dari Rp 0/i);

    await expect(
      recordFailedDebitPayment({
        failedDebitId: 'fd-1',
        amount: 500000,
        paymentMethod: 'tunai',
        periodAllocations: [
          { periodYear: 2026, periodMonth: 1, amount: 0 },
        ],
      })
    ).rejects.toThrow(/alokasi pembayaran per periode harus lebih besar dari Rp 0/i);

    await expect(
      recordFailedDebitPayment({
        failedDebitId: 'fd-1',
        amount: 500000,
        paymentMethod: 'tunai',
        periodAllocations: [
          { periodYear: 2026, periodMonth: 1, amount: 200000 },
          { periodYear: 2026, periodMonth: 2, amount: 250000 },
        ],
      })
    ).rejects.toThrow(/Total alokasi periode/i);

    expect(apiFetch).not.toHaveBeenCalled();

    // Server overpayment / already paid_off error propagation
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Nominal pembayaran melebihi sisa hutang'));
    await expect(
      recordFailedDebitPayment({
        failedDebitId: 'fd-1',
        amount: 250000,
        paymentDate: '2026-11-29',
        paymentMethod: 'tunai',
      })
    ).rejects.toThrow(/melebihi sisa hutang/i);
  });

  it('recordFailedDebitPayment handles Angsuran ke-n & split payments via POST /api/failed-debits/payments and invalidates flexible_credits', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    const multiPayload = {
      failedDebitId: 'fd-1',
      amount: 500000,
      paymentMethod: 'potong_gaji',
      notes: 'Pelunasan 2 periode',
      periodAllocations: [
        { periodYear: 2026, periodMonth: 1, amount: 200000 },
        { periodYear: 2026, periodMonth: 2, amount: 300000 },
      ],
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      record: {
        id: 'fd-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        due_date: '2026-03-15',
        total_principal: 700000,
        total_principal_accumulated: 700000,
        total_paid: 700000,
        remaining_balance: 0,
        installment_count: 2,
        status: 'paid_off',
        created_at: '2026-01-31T08:00:00.000Z',
        updated_at: '2026-02-28T08:00:00.000Z',
      },
      transactions: [
        {
          id: 'tx-p1',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'payment',
          amount: 200000,
          balance_after: 300000,
          installment_number: 1,
          tx_date: '2026-01-31',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          description: 'Angsuran ke-1 Jan',
          created_at: '2026-11-29T08:00:00.000Z',
        },
        {
          id: 'tx-p2',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'payment',
          amount: 300000,
          balance_after: 0,
          installment_number: 2,
          tx_date: '2026-02-28',
          transaction_date: '2026-02-28',
          period_year: 2026,
          period_month: 2,
          description: 'Angsuran ke-2 Feb',
          created_at: '2026-11-29T08:00:01.000Z',
        },
      ],
      receiptNumber: 'KW-GD-000102',
      installmentNumber: 2,
      isPaidOff: true,
      cashFlowRecorded: true,
      flexible_credit: {
        id: 'fd-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        total_principal_accumulated: 700000,
        total_paid: 700000,
        remaining_balance: 0,
        installment_count: 2,
        status: 'PAID',
      },
    });

    const multiPay = await recordFailedDebitPayment(multiPayload);

    const [url, options] = vi.mocked(apiFetch).mock.calls[0];
    expect(url).toBe('/api/failed-debits/payments');
    expect(options?.method).toBe('POST');
    expect(JSON.parse(String(options?.body))).toEqual(multiPayload);
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(multiPay.isPaidOff).toBe(true);
    expect(multiPay.installmentNumber).toBe(2);
    expect(multiPay.receiptNumber).toBe('KW-GD-000102');
    expect(multiPay.flexible_credit?.status).toBe('PAID');
    expect(multiPay.transactions).toHaveLength(2);
    expect(multiPay.transaction).toMatchObject({
      id: 'tx-p2',
      amount: 300000,
      balance_after: 0,
      installment_number: 2,
      period_year: 2026,
      period_month: 2,
    });
  });

  it('cancelFailedDebitInstallment cancels Angsuran ke-n via /api/flexible-credits/installments and invalidates flexible_credits', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      cashFlowAction: 'deleted',
      cancelledInstallment: {
        installment_number: 2,
        date: '2026-12-10',
        period: '2026-12',
        amount: 200000,
        balance_after: 0,
        method: 'tunai',
        ref: 'ANG-DT-2',
      },
      credit: {
        id: 'fc-dana-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        opened_date: '2026-11-01',
        last_addition_date: '2026-11-01',
        due_date: '2026-12-30',
        total_principal_accumulated: 500000,
        total_paid: 300000,
        remaining_balance: 200000,
        addition_count: 1,
        installment_count: 1,
        status: 'ACTIVE',
        closed_at: null,
        additions: [
          { date: '2026-11-01', period: '2026-11', amount: 500000, due_date: '2026-12-30', notes: 'Talangan awal' },
        ],
        installments: [
          { installment_number: 1, date: '2026-11-20', period: '2026-11', amount: 300000, balance_after: 200000, method: 'tunai', ref: 'ANG-DT-1' },
        ],
      },
    });

    const cancelRes = await cancelFailedDebitInstallment('fc-dana-1', {
      installmentNumber: 2,
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits/installments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'cancel_installment',
        credit_id: 'fc-dana-1',
        installment_number: 2,
      }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(cancelRes.credit.status).toBe('ACTIVE');
    expect(cancelRes.credit.remaining_balance).toBe(200000);
    expect(cancelRes.record.status).toBe('active');
    expect(cancelRes.record.remaining_balance).toBe(200000);
    expect(cancelRes.cancelledInstallment?.installment_number).toBe(2);
    expect(cancelRes.cashFlowAction).toBe('deleted');
  });

  it('getAllFailedDebits, getRealtimeMemberFailedDebit, and getFailedDebitHistory read Mesin 3 DANA_TALANGAN and map chronological transactions', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      credits: [
        {
          id: 'fc-dana-1',
          member_id: 'mem-1',
          credit_type: 'DANA_TALANGAN',
          member_nrp: '112233',
          member_nama: 'Budi Santoso',
          opened_date: '2026-11-01',
          last_addition_date: '2026-11-01',
          due_date: '2026-12-30',
          total_principal_accumulated: 750000,
          total_paid: 300000,
          remaining_balance: 450000,
          addition_count: 1,
          installment_count: 1,
          status: 'ACTIVE',
          created_at: '2026-11-01T08:00:00.000Z',
          updated_at: '2026-11-12T08:00:00.000Z',
          additions: [
            { date: '2026-11-01', period: '2026-11', amount: 750000, due_date: '2026-12-30', notes: 'Talangan Awal' },
          ],
          installments: [
            { installment_number: 1, date: '2026-11-12', period: '2026-11', amount: 300000, balance_after: 450000, method: 'tunai', ref: 'ANG-1' },
          ],
        },
        {
          id: 'fc-bon-skip',
          member_id: 'mem-2',
          credit_type: 'BON_TOKO',
          remaining_balance: 100000,
          status: 'ACTIVE',
        },
      ],
    });

    const list = await getAllFailedDebits('active');
    expect(apiFetch).toHaveBeenCalledWith('/api/flexible-credits?scope=active', { method: 'GET' });
    expect(list).toHaveLength(1);
    expect(list[0].due_date).toBe('2026-12-30');
    expect(list[0].transactions?.map((t) => t.tx_type)).toEqual(['disbursement', 'payment']);
    expect(list[0].transactions?.[1].description).toContain('Angsuran ke-1');
    expect(list[0].latest_transaction?.tx_type).toBe('payment');
    expect(list[0].transaction_count).toBe(2);

    // Real-time member fetch
    vi.mocked(apiFetch).mockResolvedValueOnce({
      credits: [
        {
          id: 'fc-dana-1',
          member_id: 'mem-1',
          credit_type: 'DANA_TALANGAN',
          due_date: '2026-12-30',
          remaining_balance: 450000,
          status: 'ACTIVE',
        },
      ],
    });
    const rt = await getRealtimeMemberFailedDebit('mem-1');
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/flexible-credits?member_id=mem-1&realtime=1&credit_type=DANA_TALANGAN',
      { method: 'GET', cache: 'no-store' }
    );
    expect(rt?.id).toBe('fc-dana-1');

    expect(await getFailedDebitHistory('')).toEqual([]);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      credit: {
        id: 'fc-dana-1',
        member_id: 'mem-1',
        credit_type: 'DANA_TALANGAN',
        opened_date: '2026-11-01',
        last_addition_date: '2026-11-01',
        due_date: '2026-12-01',
        total_principal_accumulated: 450000,
        total_paid: 450000,
        remaining_balance: 0,
        status: 'PAID',
        additions: [
          { date: '2026-11-01', period: '2026-11', amount: 450000, due_date: '2026-12-01', notes: 'Talangan' },
        ],
        installments: [
          { installment_number: 1, date: '2026-11-01', period: '2026-11', amount: 450000, balance_after: 0, method: 'tunai', ref: 'ANG-1' },
        ],
      },
    });

    const history = await getFailedDebitHistory('fc-dana-1');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/flexible-credits/fc-dana-1', {
      method: 'GET',
      cache: 'no-store',
    });
    expect(history.map((h) => h.tx_type)).toEqual(['disbursement', 'payment']);
  });

  it('computes KPI summary and effective period helpers accurately', () => {
    const sample: FailedDebitRecord[] = [
      {
        id: '1',
        member_id: 'm1',
        total_principal: 750000,
        total_paid: 300000,
        remaining_balance: 450000,
        status: 'active',
        created_at: '',
        updated_at: '',
      },
      {
        id: '2',
        member_id: 'm2',
        total_principal: 500000,
        total_paid: 500000,
        remaining_balance: 0,
        status: 'paid_off',
        created_at: '',
        updated_at: '',
      },
    ];

    expect(computeFailedDebitSummary(sample)).toEqual({
      totalActiveBalance: 450000,
      activeMemberCount: 1,
      totalPaidAmount: 800000,
      paidOffCount: 1,
    });

    expect(resolveFailedDebitEffectivePeriod({ periodYear: 2026, periodMonth: 1 })).toEqual({
      periodYear: 2026,
      periodMonth: 1,
      transactionDate: '2026-01-31',
    });
    expect(resolveFailedDebitEffectivePeriod({ fallbackDate: '2026-02-14' })).toEqual({
      periodYear: 2026,
      periodMonth: 2,
      transactionDate: '2026-02-14',
    });
  });

  it('getAllFailedDebitDataForExport builds records and enriched transactions for active and all scopes from Mesin 3', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-dana-1',
            member_id: 'mem-1',
            credit_type: 'DANA_TALANGAN',
            member_nrp: '112233',
            member_nama: 'Budi Santoso',
            opened_date: '2026-11-01',
            last_addition_date: '2026-11-01',
            due_date: '2026-12-01',
            total_principal_accumulated: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            status: 'ACTIVE',
            created_at: '2026-11-01',
            updated_at: '2026-11-01',
            additions: [
              { date: '2026-11-01', period: '2026-11', amount: 400000, due_date: '2026-12-01', notes: 'Talangan 1' },
            ],
            installments: [],
          },
        ],
      })
      .mockResolvedValueOnce({
        credits: [
          {
            id: 'fc-dana-1',
            member_id: 'mem-1',
            credit_type: 'DANA_TALANGAN',
            member_nrp: '112233',
            member_nama: 'Budi Santoso',
            opened_date: '2026-11-01',
            last_addition_date: '2026-11-01',
            due_date: '2026-12-01',
            total_principal_accumulated: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            status: 'ACTIVE',
            additions: [
              { date: '2026-11-01', period: '2026-11', amount: 400000, due_date: '2026-12-01', notes: 'Talangan Aktif' },
            ],
            installments: [],
          },
          {
            id: 'fc-dana-2',
            member_id: 'mem-2',
            credit_type: 'DANA_TALANGAN',
            member_nrp: '445566',
            member_nama: 'Siti Aminah',
            opened_date: '2026-11-02',
            last_addition_date: '2026-11-02',
            due_date: '2026-12-02',
            total_principal_accumulated: 300000,
            total_paid: 300000,
            remaining_balance: 0,
            status: 'PAID',
            closed_at: '2026-11-10',
            additions: [
              { date: '2026-11-02', period: '2026-11', amount: 300000, due_date: '2026-12-02', notes: 'Talangan Lunas' },
            ],
            installments: [
              { installment_number: 1, date: '2026-11-10', period: '2026-11', amount: 300000, balance_after: 0, method: 'tunai', notes: 'Pelunasan Penuh' },
            ],
          },
        ],
      });

    const activeExport = await getAllFailedDebitDataForExport('active');
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/flexible-credits?scope=active', { method: 'GET' });
    expect(activeExport.records).toHaveLength(1);
    expect(activeExport.transactions).toHaveLength(1);
    expect(activeExport.transactions[0]).toMatchObject({
      nrp: '112233',
      nama: 'Budi Santoso',
      amount: 400000,
    });

    const allExport = await getAllFailedDebitDataForExport();
    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      '/api/flexible-credits?credit_type=DANA_TALANGAN&status=ALL',
      { method: 'GET', cache: 'no-store' }
    );
    expect(allExport.records).toHaveLength(2);
    expect(allExport.records.map((r) => r.status).sort()).toEqual(['active', 'paid_off']);
    expect(allExport.transactions).toHaveLength(3);
    expect(allExport.transactions[1]).toMatchObject({ nrp: '445566', nama: 'Siti Aminah' });
  });

  it('importFailedDebitsBatch requires dueDate, handles 409 overdue override, posts batch_import, and invalidates flexible_credits', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    const emptyRes = await importFailedDebitsBatch([], {});
    expect(emptyRes).toEqual({ successCount: 0, failedCount: 0, errors: [] });
    expect(apiFetch).not.toHaveBeenCalled();

    const rowsWithoutDue = [
      {
        rowNumber: 2,
        memberId: 'mem-1',
        nrp: '112233',
        nama: 'Budi Santoso',
        totalTalangan: 500000,
        sudahDibayar: 0,
        sisaHutang: 500000,
        status: 'active' as const,
        catatan: 'Tanpa due date',
      },
    ];
    await expect(
      importFailedDebitsBatch(rowsWithoutDue, { importMode: 'append' })
    ).rejects.toThrow(/batas waktu pelunasan \(due_date\) wajib/i);
    expect(apiFetch).not.toHaveBeenCalled();

    const importRows = [
      {
        rowNumber: 2,
        memberId: 'mem-1',
        nrp: '112233',
        nama: 'Budi Santoso',
        pangkat: 'AIPDA',
        totalTalangan: 500000,
        sudahDibayar: 150000,
        sisaHutang: 350000,
        status: 'active' as const,
        catatan: 'Hasil Rekonsiliasi Export',
      },
      {
        rowNumber: 3,
        memberId: 'mem-2',
        nrp: '445566',
        nama: 'Siti Aminah',
        totalTalangan: 400000,
        sudahDibayar: 0,
        sisaHutang: 400000,
        status: 'active' as const,
        catatan: 'Talangan Baru',
        dueDate: '2026-03-15',
      },
    ];

    // Simulate 409 OVERDUE_ADMIN_APPROVAL_REQUIRED before override
    vi.mocked(apiFetch).mockRejectedValueOnce(
      new ApiError(
        409,
        'Ada anggota yang masih memiliki tagihan DANA_TALANGAN lewat jatuh tempo.',
        {
          code: 'OVERDUE_ADMIN_APPROVAL_REQUIRED',
          details: { remaining_balance: 350000, due_date: '2026-01-10' },
        },
        'OVERDUE_ADMIN_APPROVAL_REQUIRED'
      )
    );
    await expect(
      importFailedDebitsBatch(importRows, {
        importMode: 'append',
        dueDate: '2026-02-28',
        periodYear: 2026,
        periodMonth: 1,
        transactionDate: '2026-01-31',
      })
    ).rejects.toBeInstanceOf(FlexibleCreditOverdueError);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      successCount: 2,
      failedCount: 0,
      errors: [],
    });

    const progressCalls: Array<{ current: number; total: number; label: string }> = [];
    const result = await importFailedDebitsBatch(
      importRows,
      {
        importMode: 'append',
        dueDate: '2026-02-28',
        periodYear: 2026,
        periodMonth: 1,
        transactionDate: '2026-01-31',
        userId: 'admin-1',
        overdueOverride: { approved: true, reason: 'Rekonsiliasi gaji disetujui' },
      },
      (current, total, label) => {
        progressCalls.push({ current, total, label });
      }
    );

    expect(apiFetch).toHaveBeenLastCalledWith('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify({
        action: 'batch_import',
        rows: [
          { ...importRows[0], dueDate: '2026-02-28', due_date: '2026-02-28' },
          { ...importRows[1], dueDate: '2026-03-15', due_date: '2026-03-15' },
        ],
        importMode: 'append',
        periodYear: 2026,
        periodMonth: 1,
        transactionDate: '2026-01-31',
        dueDate: '2026-02-28',
        due_date: '2026-02-28',
        overdue_override: { approved: true, reason: 'Rekonsiliasi gaji disetujui' },
      }),
    });
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(progressCalls).toEqual([
      { current: 0, total: 2, label: '112233 - Budi Santoso' },
      { current: 2, total: 2, label: '445566 - Siti Aminah' },
    ]);
    expect(result).toEqual({ successCount: 2, failedCount: 0, errors: [] });
  });

  it('resetAllFailedDebitsData sends DELETE /api/failed-debits and invalidates flexible_credits', async () => {
    const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    const res = await resetAllFailedDebitsData();
    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits', { method: 'DELETE' });
    expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    expect(res).toEqual({ success: true });
  });
});
