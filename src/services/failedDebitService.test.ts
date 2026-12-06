import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getAllFailedDebits,
  computeFailedDebitSummary,
  resolveFailedDebitEffectivePeriod,
  recordOrTopupFailedDebit,
  recordFailedDebitPayment,
  getFailedDebitHistory,
  getAllFailedDebitDataForExport,
  importFailedDebitsBatch,
  resetAllFailedDebitsData,
  type FailedDebitRecord,
} from './failedDebitService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('failedDebitService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('recordOrTopupFailedDebit posts to /api/failed-debits and normalizes created/topup/note_adjustment responses', async () => {
    const payload = {
      memberId: 'mem-1',
      amount: 500000,
      txDate: '2026-11-29',
      description: 'Talangan Angsuran Simpanan & Pihak Luar',
      userId: 'admin-1',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({
      mode: 'created',
      cashFlowRecorded: true,
      record: {
        id: 'fd-1',
        member_id: 'mem-1',
        total_principal: 500000,
        total_paid: 0,
        remaining_balance: 500000,
        status: 'active',
        created_at: '2026-11-29T08:00:00.000Z',
        updated_at: '2026-11-29T08:00:00.000Z',
        anggota: [{ id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' }],
        transactions: [
          {
            id: 'tx-1',
            failed_debit_id: 'fd-1',
            member_id: 'mem-1',
            tx_type: 'disbursement',
            amount: 500000,
            balance_after: 500000,
            tx_date: '2026-11-29',
            description: 'Talangan Angsuran Simpanan & Pihak Luar',
            created_at: '2026-11-29T08:00:00.000Z',
          },
        ],
      },
      transaction: {
        id: 'tx-1',
        failed_debit_id: 'fd-1',
        member_id: 'mem-1',
        tx_type: 'disbursement',
        amount: 500000,
        balance_after: 500000,
        tx_date: '2026-11-29',
        description: 'Talangan Angsuran Simpanan & Pihak Luar',
        created_at: '2026-11-29T08:00:00.000Z',
      },
    });

    const result = await recordOrTopupFailedDebit(payload);

    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    expect(result.mode).toBe('created');
    expect(result.cashFlowRecorded).toBe(true);
    expect(result.record.total_principal).toBe(500000);
    expect(result.record.remaining_balance).toBe(500000);
    expect(result.record.anggota).toEqual({
      id: 'mem-1',
      nrp: '112233',
      nama: 'Budi Santoso',
      pangkat: null,
      tanggal_lahir: null,
    });
    expect(result.transaction.tx_type).toBe('disbursement');
    expect(result.transaction.balance_after).toBe(500000);
  });

  it('recordOrTopupFailedDebit supports topup and note_adjustment (amount = 0) with period metadata', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        mode: 'topup',
        cashFlowRecorded: true,
        record: {
          id: 'fd-1',
          member_id: 'mem-1',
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

  it('validates client-side inputs and rejects invalid or server-rejected failed debit payloads', async () => {
    await expect(
      recordOrTopupFailedDebit({
        memberId: '',
        amount: 100000,
        description: 'Valid',
      })
    ).rejects.toThrow(/Anggota wajib dipilih/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: 100000,
        description: '   ',
      })
    ).rejects.toThrow(/Keterangan \/ catatan gagal debet wajib diisi/i);

    await expect(
      recordOrTopupFailedDebit({
        memberId: 'mem-1',
        amount: -100,
        description: 'Negatif',
      })
    ).rejects.toThrow(/tidak boleh negatif/i);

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

  it('recordFailedDebitPayment handles single and multi-period split payments via POST /api/failed-debits/payments', async () => {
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
        total_principal: 700000,
        total_paid: 700000,
        remaining_balance: 0,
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
          tx_date: '2026-01-31',
          transaction_date: '2026-01-31',
          period_year: 2026,
          period_month: 1,
          description: 'Pembayaran Jan',
          created_at: '2026-11-29T08:00:00.000Z',
        },
        {
          id: 'tx-p2',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'payment',
          amount: 300000,
          balance_after: 0,
          tx_date: '2026-02-28',
          transaction_date: '2026-02-28',
          period_year: 2026,
          period_month: 2,
          description: 'Pembayaran Feb',
          created_at: '2026-11-29T08:00:01.000Z',
        },
      ],
      receiptNumber: 'KW-GD-000102',
      isPaidOff: true,
      cashFlowRecorded: true,
    });

    const multiPay = await recordFailedDebitPayment(multiPayload);

    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits/payments', {
      method: 'POST',
      body: JSON.stringify(multiPayload),
    });
    expect(multiPay.isPaidOff).toBe(true);
    expect(multiPay.receiptNumber).toBe('KW-GD-000102');
    expect(multiPay.transactions).toHaveLength(2);
    expect(multiPay.transaction).toMatchObject({
      id: 'tx-p2',
      amount: 300000,
      balance_after: 0,
      period_year: 2026,
      period_month: 2,
    });
  });

  it('getAllFailedDebits and getFailedDebitHistory call GET /api/failed-debits and sort transactions chronologically', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      records: [
        {
          id: 'fd-1',
          member_id: 'mem-1',
          total_principal: 750000,
          total_paid: 300000,
          remaining_balance: 450000,
          status: 'active',
          created_at: '2026-11-01T08:00:00.000Z',
          updated_at: '2026-11-12T08:00:00.000Z',
          anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' },
          transactions: [
            {
              id: 'tx-pay',
              failed_debit_id: 'fd-1',
              member_id: 'mem-1',
              tx_type: 'payment',
              amount: 300000,
              balance_after: 450000,
              tx_date: '2026-11-12',
              description: 'Cicilan 1',
              created_at: '2026-11-12T08:00:00.000Z',
            },
            {
              id: 'tx-disb',
              failed_debit_id: 'fd-1',
              member_id: 'mem-1',
              tx_type: 'disbursement',
              amount: 750000,
              balance_after: 750000,
              tx_date: '2026-11-01',
              description: 'Talangan Awal',
              created_at: '2026-11-01T08:00:00.000Z',
            },
          ],
        },
      ],
    });

    const list = await getAllFailedDebits('active');
    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits?status=active', { method: 'GET' });
    expect(list).toHaveLength(1);
    expect(list[0].transactions?.map((t) => t.tx_type)).toEqual(['disbursement', 'payment']);
    expect(list[0].latest_transaction?.id).toBe('tx-pay');
    expect(list[0].transaction_count).toBe(2);

    expect(await getFailedDebitHistory('')).toEqual([]);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      history: [
        {
          id: 'tx-2',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'payment',
          amount: 450000,
          balance_after: 0,
          tx_date: '2026-11-01',
          description: 'Pelunasan di hari sama',
          created_at: '2026-11-01T08:00:00.000Z',
        },
        {
          id: 'tx-1',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'disbursement',
          amount: 450000,
          balance_after: 450000,
          tx_date: '2026-11-01',
          description: 'Talangan',
          created_at: '2026-11-01T08:00:00.000Z',
        },
      ],
    });

    const history = await getFailedDebitHistory('fd-1');
    expect(apiFetch).toHaveBeenLastCalledWith('/api/failed-debits?failed_debit_id=fd-1', {
      method: 'GET',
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

  it('getAllFailedDebitDataForExport builds records and enriched transactions for active and all scopes', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        records: [
          {
            id: 'fd-1',
            member_id: 'mem-1',
            total_principal: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            status: 'active',
            created_at: '2026-11-01',
            updated_at: '2026-11-01',
            anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' },
            transactions: [
              {
                id: 'tx-1',
                failed_debit_id: 'fd-1',
                member_id: 'mem-1',
                tx_type: 'disbursement',
                amount: 400000,
                balance_after: 400000,
                tx_date: '2026-11-01',
                description: 'Talangan 1',
                created_at: '2026-11-01T08:00:00Z',
              },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        records: [
          {
            id: 'fd-1',
            member_id: 'mem-1',
            total_principal: 400000,
            total_paid: 0,
            remaining_balance: 400000,
            status: 'active',
            anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' },
          },
          {
            id: 'fd-2',
            member_id: 'mem-2',
            total_principal: 300000,
            total_paid: 300000,
            remaining_balance: 0,
            status: 'paid_off',
            anggota: { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' },
          },
        ],
        transactions: [
          {
            id: 'tx-1',
            failed_debit_id: 'fd-1',
            member_id: 'mem-1',
            tx_type: 'disbursement',
            amount: 400000,
            balance_after: 400000,
            tx_date: '2026-11-01',
            description: 'Talangan Aktif',
            created_at: '2026-11-01T08:00:00Z',
          },
          {
            id: 'tx-2',
            failed_debit_id: 'fd-2',
            member_id: 'mem-2',
            tx_type: 'disbursement',
            amount: 300000,
            balance_after: 300000,
            tx_date: '2026-11-02',
            description: 'Talangan Lunas',
            created_at: '2026-11-02T08:00:00Z',
          },
          {
            id: 'tx-3',
            failed_debit_id: 'fd-2',
            member_id: 'mem-2',
            tx_type: 'payment',
            amount: 300000,
            balance_after: 0,
            tx_date: '2026-11-10',
            description: 'Pelunasan Penuh',
            created_at: '2026-11-10T08:00:00Z',
          },
        ],
      });

    const activeExport = await getAllFailedDebitDataForExport('active');
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/failed-debits?status=active', { method: 'GET' });
    expect(activeExport.records).toHaveLength(1);
    expect(activeExport.transactions).toHaveLength(1);
    expect(activeExport.transactions[0]).toMatchObject({
      nrp: '112233',
      nama: 'Budi Santoso',
      amount: 400000,
    });

    const allExport = await getAllFailedDebitDataForExport();
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/failed-debits?status=all', { method: 'GET' });
    expect(allExport.records).toHaveLength(2);
    expect(allExport.records.map((r) => r.status).sort()).toEqual(['active', 'paid_off']);
    expect(allExport.transactions).toHaveLength(3);
    expect(allExport.transactions[1]).toMatchObject({ nrp: '445566', nama: 'Siti Aminah' });
  });

  it('importFailedDebitsBatch handles empty rows, posts batch_import payload, and reports progress', async () => {
    const emptyRes = await importFailedDebitsBatch([], {});
    expect(emptyRes).toEqual({ successCount: 0, failedCount: 0, errors: [] });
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
      },
    ];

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
        periodYear: 2026,
        periodMonth: 1,
        transactionDate: '2026-01-31',
        userId: 'admin-1',
      },
      (current, total, label) => {
        progressCalls.push({ current, total, label });
      }
    );

    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits', {
      method: 'POST',
      body: JSON.stringify({
        action: 'batch_import',
        rows: importRows,
        importMode: 'append',
        periodYear: 2026,
        periodMonth: 1,
        transactionDate: '2026-01-31',
      }),
    });
    expect(progressCalls).toEqual([
      { current: 0, total: 2, label: '112233 - Budi Santoso' },
      { current: 2, total: 2, label: '445566 - Siti Aminah' },
    ]);
    expect(result).toEqual({ successCount: 2, failedCount: 0, errors: [] });
  });

  it('resetAllFailedDebitsData sends DELETE /api/failed-debits', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true });

    const res = await resetAllFailedDebitsData();
    expect(apiFetch).toHaveBeenCalledWith('/api/failed-debits', { method: 'DELETE' });
    expect(res).toEqual({ success: true });
  });
});
