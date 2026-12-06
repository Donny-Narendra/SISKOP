import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  listCashFlowEntries,
  createManualCashFlowEntry,
  updateManualCashFlowEntry,
  deleteManualCashFlowEntry,
  resetFinancialTransactions,
  syncOpeningSavingsBalanceToCashFlow,
  syncInitialSavingsOpeningCashFlow,
  isOpeningDepositTransaction,
} from './cashFlowService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('cashFlowService - CRUD & list endpoints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('listCashFlowEntries calls GET /api/cash-flow with serialized query params', async () => {
    const mockResult = {
      openingBalance: 1000000,
      saldoAwalTotal: 1000000,
      priorOperationalNet: 0,
      inflowTotal: 500000,
      outflowTotal: 200000,
      netCashflow: 300000,
      closingBalance: 1300000,
      transactions: [],
      summary: {
        openingBalance: 1000000,
        saldoAwalTotal: 1000000,
        priorOperationalNet: 0,
        inflowTotal: 500000,
        outflowTotal: 200000,
        netCashflow: 300000,
        closingBalance: 1300000,
      },
    };
    vi.mocked(apiFetch).mockResolvedValueOnce(mockResult);

    const res = await listCashFlowEntries({
      period_year: 2026,
      period_month: 11,
      direction: 'in',
      category: 'SETORAN_ANGGOTA',
      search: 'Budi',
      sort: 'desc',
    });

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/cash-flow?period_year=2026&period_month=11&direction=in&category=SETORAN_ANGGOTA&search=Budi&sort=desc',
      { method: 'GET' }
    );
    expect(res).toEqual(mockResult);

    vi.mocked(apiFetch).mockResolvedValueOnce(mockResult);
    await listCashFlowEntries();
    expect(apiFetch).toHaveBeenLastCalledWith('/api/cash-flow', { method: 'GET' });
  });

  it('createManualCashFlowEntry, updateManualCashFlowEntry, and deleteManualCashFlowEntry call D1 /api/cash-flow routes', async () => {
    const sampleEntry = {
      id: 'cf/manual 1',
      direction: 'out' as const,
      amount: 150000,
      category: 'BEBAN_OPERASIONAL',
      reference_id: null,
      description: 'ATK Kantor',
      transaction_date: '2026-11-20',
      created_by: 'admin-1',
      created_at: '2026-11-20T08:00:00.000Z',
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, entry: sampleEntry });
    const created = await createManualCashFlowEntry({
      direction: 'out',
      amount: 150000,
      category: 'BEBAN_OPERASIONAL',
      description: 'ATK Kantor',
      transaction_date: '2026-11-20',
    });
    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'create',
        direction: 'out',
        amount: 150000,
        category: 'BEBAN_OPERASIONAL',
        description: 'ATK Kantor',
        transaction_date: '2026-11-20',
      }),
    });
    expect(created.entry).toEqual(sampleEntry);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      entry: { ...sampleEntry, amount: 175000 },
    });
    const updated = await updateManualCashFlowEntry('cf/manual 1', { amount: 175000 });
    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow/cf%2Fmanual%201', {
      method: 'PUT',
      body: JSON.stringify({ amount: 175000 }),
    });
    expect(updated.entry.amount).toBe(175000);

    vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, deletedId: 'cf/manual 1' });
    const deleted = await deleteManualCashFlowEntry('cf/manual 1');
    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow/cf%2Fmanual%201', {
      method: 'DELETE',
    });
    expect(deleted).toEqual({ success: true, deletedId: 'cf/manual 1' });
  });
});

describe('cashFlowService - resetFinancialTransactions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls POST /api/cash-flow with reset_financial_transactions and adminId when provided', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      message: 'Seluruh transaksi kas keuangan, penjualan kasir, dan penarikan simpanan berhasil direset.',
      sales_deleted: 15,
      withdrawals_deleted: 4,
      cash_flow_deleted: 28,
      shifts_deleted: 2,
    });

    const result = await resetFinancialTransactions('admin-uuid-123');

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reset_financial_transactions',
        adminId: 'admin-uuid-123',
      }),
    });
    expect(result.success).toBe(true);
    expect(result.sales_deleted).toBe(15);
    expect(result.withdrawals_deleted).toBe(4);
    expect(result.cash_flow_deleted).toBe(28);
    expect(result.shifts_deleted).toBe(2);
  });

  it('sends adminId: null when omitted and normalizes deleted_* field aliases', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      message: 'Reset berhasil',
      deleted_sales: 3,
      deleted_withdrawals: 1,
      deleted_cash_flows: 9,
    });

    const result = await resetFinancialTransactions();

    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'reset_financial_transactions',
        adminId: null,
      }),
    });
    expect(result).toMatchObject({
      success: true,
      sales_deleted: 3,
      withdrawals_deleted: 1,
      cash_flow_deleted: 9,
      deleted_sales: 3,
      deleted_withdrawals: 1,
      deleted_cash_flows: 9,
    });
  });

  it('handles API rejection gracefully and returns error message', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Permission denied for reset'));

    const result = await resetFinancialTransactions('admin-uuid-456');

    expect(result.success).toBe(false);
    expect(result.message).toContain('Permission denied for reset');
  });
});

describe('cashFlowService - syncOpeningSavingsBalanceToCashFlow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('posts sync_opening_savings to /api/cash-flow and rounds numeric totals', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      synced: true,
      totalOpening: 1000000.4,
      diff: 349999.8,
    });

    const res = await syncOpeningSavingsBalanceToCashFlow('2026-03-01', 1000000);

    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'sync_opening_savings',
        cutOffDateStr: '2026-03-01',
        overrideTotalOpening: 1000000,
      }),
    });
    expect(res).toEqual({ synced: true, totalOpening: 1000000, diff: 350000 });
  });

  it('syncInitialSavingsOpeningCashFlow forwards arguments in (effectiveDateStr, overrideTotalOpening) order', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      synced: true,
      totalOpening: 500000,
      diff: 0,
    });

    const res = await syncInitialSavingsOpeningCashFlow(500000, '2026-04-01');

    expect(apiFetch).toHaveBeenCalledWith('/api/cash-flow', {
      method: 'POST',
      body: JSON.stringify({
        action: 'sync_opening_savings',
        cutOffDateStr: '2026-04-01',
        overrideTotalOpening: 500000,
      }),
    });
    expect(res).toEqual({ synced: true, totalOpening: 500000, diff: 0 });
  });

  it('returns defensive non-blocking fallback when sync_opening_savings fails', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('D1 temporarily unavailable'));

    const res = await syncOpeningSavingsBalanceToCashFlow('2026-03-01');
    expect(res).toEqual({ synced: false, totalOpening: 0, diff: 0 });
  });

  it('isOpeningDepositTransaction excludes post-cutoff Setoran Simpanan Pokok and post-cutoff monthly deposits while including opening/pre-cutoff txs', () => {
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'withdrawal', amount: 100000, description: 'Saldo Awal' },
        '2026-03-01'
      )
    ).toBe(false);

    // Included: cut-off keyword
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 400000, for_year: 2026, for_month: 2, description: 'Saldo Awal Cut-Off (s/d Feb 2026)' },
        '2026-03-01'
      )
    ).toBe(true);

    // Included: for_year < 2026
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 100000, for_year: 2025, for_month: 12, description: 'Import Matriks Buku Besar' },
        '2026-03-01'
      )
    ).toBe(true);

    // Included: for_year === 2026 && for_month < 3
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 50000, for_year: 2026, for_month: 1, description: 'Import Matriks Buku Besar' },
        '2026-03-01'
      )
    ).toBe(true);

    // Included: null for_year & for_month without operational keywords
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 100000, for_year: null, for_month: null, description: 'Migrasi Data' },
        '2026-03-01'
      )
    ).toBe(true);

    // Excluded: post-cutoff Setoran Simpanan Pokok
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 100000, for_year: null, for_month: null, description: 'Setoran Simpanan Pokok' },
        '2026-03-01'
      )
    ).toBe(false);

    // Excluded: post-cutoff Pelunasan Simpanan Pokok
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 100000, for_year: null, for_month: null, description: 'Pelunasan Simpanan Pokok Anggota' },
        '2026-03-01'
      )
    ).toBe(false);

    // Excluded: post-cutoff monthly deposit (March 2026)
    expect(
      isOpeningDepositTransaction(
        { transaction_type: 'deposit', amount: 75000, for_year: 2026, for_month: 3, description: 'Setoran Rutin Bulanan' },
        '2026-03-01'
      )
    ).toBe(false);
  });
});
