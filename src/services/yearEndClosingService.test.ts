import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  calculateShuAllocation,
  computeAnnualShuLiquidityFromRows,
  computeYearEndPreview,
  createDefaultRatSettings,
  distributeMemberShuRows,
  executeYearEndClosing,
  getAnnualShuLiquidityBreakdown,
  getFiscalYearClosing,
  recalculatePreviewWithSettings,
  validateRatSettings,
  type YearEndClosingPreview,
} from './yearEndClosingService';
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

describe('yearEndClosingService — Pure RAT Validation & SHU Allocation', () => {
  it('validates default RAT settings as 100% compliant', () => {
    const defaults = createDefaultRatSettings(2026);
    const res = validateRatSettings(defaults);

    expect(res.valid).toBe(true);
    expect(res.mainTotal).toBe(100);
    expect(res.memberSubTotal).toBe(55);
    expect(res.errors).toEqual([]);
  });

  it('rejects RAT settings when 7 AD/ART allocations do not total 100%', () => {
    const invalidMain = {
      ...createDefaultRatSettings(2026),
      reserve_fund_pct: 30, // 30+30+25+10+5+5+5 = 110%
    };
    const resMain = validateRatSettings(invalidMain);
    expect(resMain.valid).toBe(false);
    expect(resMain.mainTotal).toBe(110);

    const invalidUnder = {
      ...createDefaultRatSettings(2026),
      member_borrower_pct: 20, // 20+20+25+10+5+5+5 = 90%
    };
    const resUnder = validateRatSettings(invalidUnder);
    expect(resUnder.valid).toBe(false);
    expect(resUnder.mainTotal).toBe(90);
  });

  it('splits net SHU accurately across 7 AD/ART pots', () => {
    const settings = {
      ...createDefaultRatSettings(2026),
      reserve_fund_pct: 20,
      member_borrower_pct: 30,
      member_depositor_pct: 25,
      management_fund_pct: 10,
      employee_fund_pct: 5,
      social_fund_pct: 5,
      education_fund_pct: 5,
    };

    const alloc = calculateShuAllocation(10_000_000, settings);
    expect(alloc.reserveFundAmount).toBe(2_000_000);
    expect(alloc.memberBorrowerPool).toBe(3_000_000);
    expect(alloc.memberDepositorPool).toBe(2_500_000);
    expect(alloc.managementFundAmount).toBe(1_000_000);
    expect(alloc.employeeFundAmount).toBe(500_000);
    expect(alloc.socialFundAmount).toBe(500_000);
    expect(alloc.educationFundAmount).toBe(500_000);
    expect(alloc.otherFundAmount).toBe(2_500_000);
    expect(alloc.memberShuTotal).toBe(5_500_000);
    expect(alloc.jasaUsahaPool).toBe(3_000_000);
    expect(alloc.jasaModalPool).toBe(2_500_000);
  });

  it('handles negative net SHU safely without distributing negative pools', () => {
    const settings = createDefaultRatSettings(2026);
    const alloc = calculateShuAllocation(-500_000, settings);

    expect(alloc.distributableShu).toBe(0);
    expect(alloc.reserveFundAmount).toBe(0);
    expect(alloc.memberShuTotal).toBe(0);
    expect(alloc.jasaUsahaPool).toBe(0);
    expect(alloc.jasaModalPool).toBe(0);
  });

  it('distributes SHU proportionally per member and handles zero total savings/transactions', () => {
    const distributed = distributeMemberShuRows(
      [
        {
          memberId: 'm-1',
          nrp: '001',
          nama: 'Budi',
          totalSavingsContribution: 3_000_000,
          totalTransactionContribution: 4_000_000,
        },
        {
          memberId: 'm-2',
          nrp: '002',
          nama: 'Ani',
          totalSavingsContribution: 1_000_000,
          totalTransactionContribution: 0,
        },
      ],
      1_800_000,
      4_200_000
    );

    expect(distributed.totalAllMembersSavings).toBe(4_000_000);
    expect(distributed.totalAllMembersTransactions).toBe(4_000_000);
    const budi = distributed.memberRows.find((r) => r.memberId === 'm-1')!;
    const ani = distributed.memberRows.find((r) => r.memberId === 'm-2')!;
    expect(budi.jasaModalAmount).toBe(1_350_000);
    expect(budi.jasaUsahaAmount).toBe(4_200_000);
    expect(budi.totalShuReceived).toBe(5_550_000);
    expect(ani.jasaModalAmount).toBe(450_000);
    expect(ani.jasaUsahaAmount).toBe(0);
    expect(ani.totalShuReceived).toBe(450_000);

    // Zero denominator edge case
    const zeroDist = distributeMemberShuRows(
      [
        {
          memberId: 'm-1',
          nrp: '001',
          nama: 'Budi',
          totalSavingsContribution: 0,
          totalTransactionContribution: 0,
        },
      ],
      1_000_000,
      2_000_000
    );
    expect(zeroDist.memberRows[0].totalShuReceived).toBe(0);
  });

  it('recalculates post-SHU carry-forward cash and savings balances when switching payout method', () => {
    const basePreview: YearEndClosingPreview = {
      fiscalYear: 2026,
      closingDate: '2026-12-31',
      openingNextYearDate: '2027-01-01',
      isClosed: false,
      closingRecord: null,
      closingCashBalance: 50_000_000,
      postShuCashBalance: 50_000_000,
      closingLoanReceivable: 20_000_000,
      closingStoreReceivable: 5_000_000,
      closingMemberSavings: 40_000_000,
      postShuMemberSavings: 40_000_000,
      grossSales: 100_000_000,
      cogs: 75_000_000,
      grossProfit: 25_000_000,
      goodsFinancingMargin: 5_000_000,
      opex: 10_000_000,
      netShuAmount: 20_000_000,
      reserveFundAmount: 0,
      memberBorrowerPool: 0,
      memberDepositorPool: 0,
      managementFundAmount: 0,
      employeeFundAmount: 0,
      socialFundAmount: 0,
      educationFundAmount: 0,
      otherFundAmount: 0,
      memberShuTotal: 0,
      jasaUsahaPool: 0,
      jasaModalPool: 0,
      totalDistributedToMembers: 0,
      totalAllMembersSavings: 0,
      totalAllMembersTransactions: 0,
      memberRows: [
        {
          memberId: 'm-1',
          nrp: '001',
          nama: 'Budi',
          totalSavingsContribution: 40_000_000,
          totalTransactionContribution: 10_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
    };

    const cashMode = recalculatePreviewWithSettings(basePreview, {
      ...createDefaultRatSettings(2026),
      payout_method: 'CASH_PAYOUT',
    });
    expect(cashMode.memberShuTotal).toBe(11_000_000);
    expect(cashMode.postShuCashBalance).toBe(39_000_000);
    expect(cashMode.postShuMemberSavings).toBe(40_000_000);

    const creditMode = recalculatePreviewWithSettings(basePreview, {
      ...createDefaultRatSettings(2026),
      payout_method: 'CREDIT_SAVINGS',
    });
    expect(creditMode.postShuCashBalance).toBe(50_000_000);
    expect(creditMode.postShuMemberSavings).toBe(51_000_000);
  });
});

function createChain(result: { data: any; error: any }) {
  const chain: any = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    in: vi.fn(() => chain),
    gte: vi.fn(() => chain),
    lte: vi.fn(() => chain),
    order: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
    single: vi.fn(async () => result),
    then: (resolve: any, reject?: any) => Promise.resolve(result).then(resolve, reject),
  };
  return chain;
}

describe('yearEndClosingService — Preview & 1-Click Execution Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('computes real accounts, net SHU (POS + goods financing margin - opex), and member rows', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'rat_shu_settings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'cash_flow') {
        return createChain({
          data: [
            { id: 'cf-1', direction: 'in', amount: 30_000_000, category: 'SALDO_AWAL_SIMPANAN', created_at: '2026-01-05T00:00:00Z' },
            { id: 'cf-2', direction: 'in', amount: 10_000_000, category: 'penjualan_tunai', reference_id: 'sale-1', created_at: '2026-06-10T00:00:00Z' },
            { id: 'cf-3', direction: 'out', amount: 2_000_000, category: 'beban_operasional', created_at: '2026-08-12T00:00:00Z' },
          ],
          error: null,
        });
      }
      if (table === 'sales') {
        return createChain({
          data: [
            {
              id: 'sale-1',
              member_id: 'm-1',
              total_amount: 10_000_000,
              paid_cash: 10_000_000,
              paid_credit: 0,
              sale_status: 'completed',
              created_at: '2026-06-10T00:00:00Z',
            },
            {
              id: 'sale-2',
              member_id: 'm-2',
              total_amount: 4_000_000,
              paid_cash: 0,
              paid_credit: 4_000_000,
              sale_status: 'completed',
              created_at: '2026-07-15T00:00:00Z',
            },
          ],
          error: null,
        });
      }
      if (table === 'sale_items') {
        return createChain({
          data: [
            { sale_id: 'sale-1', product_id: 'p-1', quantity: 10 },
            { sale_id: 'sale-2', product_id: 'p-1', quantity: 4 },
          ],
          error: null,
        });
      }
      if (table === 'products') {
        return createChain({
          data: [{ id: 'p-1', buy_price: 500_000 }], // HPP = 14 * 500k = 7,000,000
          error: null,
        });
      }
      if (table === 'loans') {
        return createChain({
          data: [
            {
              id: 'loan-1',
              member_id: 'm-2',
              principal_amount: 12_000_000,
              sisa_pinjaman: 9_000_000,
              status: 'active',
              disbursed_at: '2026-04-01',
              cost_price: 10_000_000,
              markup_amount: 2_000_000,
            },
          ],
          error: null,
        });
      }
      if (table === 'loan_repayments') {
        return createChain({
          data: [
            {
              id: 'rep-1',
              loan_id: 'loan-1',
              amount_paid: 3_000_000,
              principal_portion: 2_000_000,
              margin_portion: 1_000_000,
              payment_date: '2026-09-01',
              payment_method: 'CASH',
            },
          ],
          error: null,
        });
      }
      if (table === 'store_credit_payments') {
        return createChain({
          data: [{ id: 'scp-1', sale_id: 'sale-2', amount: 1_500_000, payment_date: '2026-09-20' }],
          error: null,
        });
      }
      if (table === 'anggota') {
        return createChain({
          data: [
            { id: 'm-1', nrp: '001', nama: 'Budi Santoso', status: 'aktif', membership_status: 'ACTIVE' },
            { id: 'm-2', nrp: '002', nama: 'Ani Wijaya', status: 'aktif', membership_status: 'ACTIVE' },
            { id: 'm-3', nrp: '003', nama: 'Mantan Anggota', status: 'nonaktif', membership_status: 'RESIGNED' },
          ],
          error: null,
        });
      }
      if (table === 'member_deposits') {
        return createChain({
          data: [
            { id: 'md-1', member_id: 'm-1', deposit_type_id: 'dt-1', balance: 6_000_000 },
            { id: 'md-2', member_id: 'm-2', deposit_type_id: 'dt-1', balance: 4_000_000 },
            { id: 'md-3', member_id: 'm-3', deposit_type_id: 'dt-1', balance: 5_000_000 },
          ],
          error: null,
        });
      }
      if (table === 'deposit_transactions') {
        return createChain({
          data: [
            { id: 'tx-1', member_deposit_id: 'md-1', transaction_type: 'deposit', amount: 6_000_000, created_at: '2026-02-01T00:00:00Z' },
            { id: 'tx-2', member_deposit_id: 'md-2', transaction_type: 'deposit', amount: 4_000_000, created_at: '2026-02-01T00:00:00Z' },
          ],
          error: null,
        });
      }
      return createChain({ data: [], error: null });
    });

    const preview = await computeYearEndPreview(2026);

    expect(preview.isClosed).toBe(false);
    expect(preview.closingCashBalance).toBe(38_000_000);
    expect(preview.closingLoanReceivable).toBe(9_000_000);
    expect(preview.closingStoreReceivable).toBe(2_500_000);
    expect(preview.closingMemberSavings).toBe(10_000_000);

    // Omzet 14M - HPP 7M = Laba Kotor 7M + Margin Pembiayaan 1M - Opex 2M = Net SHU 6M
    expect(preview.grossSales).toBe(14_000_000);
    expect(preview.cogs).toBe(7_000_000);
    expect(preview.grossProfit).toBe(7_000_000);
    expect(preview.goodsFinancingMargin).toBe(1_000_000);
    expect(preview.opex).toBe(2_000_000);
    expect(preview.netShuAmount).toBe(6_000_000);

    // 20% cadangan = 1.2M, 55% anggota (30% peminjam = 1.8M, 25% penyimpan = 1.5M) = 3.3M
    expect(preview.reserveFundAmount).toBe(1_200_000);
    expect(preview.memberBorrowerPool).toBe(1_800_000);
    expect(preview.memberDepositorPool).toBe(1_500_000);
    expect(preview.memberShuTotal).toBe(3_300_000);
    expect(preview.memberRows).toHaveLength(2);
    expect(preview.memberSnapshotSource).toEqual({ source: 'live_recalculation' });
    expect(preview.postShuCashBalance).toBe(38_000_000 - 3_300_000);
  });

  it('executes 1-click closing with CASH_PAYOUT: inserts PEMBAGIAN_SHU_RAT with direction="out" & audit marker', async () => {
    const insertedClosings: any[] = [];
    const insertedDistributions: any[] = [];
    const insertedCashFlows: any[] = [];
    const insertedAudits: any[] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        const c = createChain({ data: null, error: null });
        c.insert = vi.fn((payload: any) => {
          insertedClosings.push(payload);
          const row = { id: 'closing-2026-uuid', ...payload, executed_at: '2026-12-31T23:59:00Z' };
          return {
            select: vi.fn(() => ({
              single: vi.fn(async () => ({ data: row, error: null })),
            })),
          };
        });
        return c;
      }
      if (table === 'rat_shu_settings') {
        const c = createChain({ data: null, error: null });
        c.upsert = vi.fn((payload: any) => ({
          select: vi.fn(() => ({
            single: vi.fn(async () => ({ data: payload, error: null })),
          })),
        }));
        return c;
      }
      if (table === 'shu_member_distributions') {
        return {
          insert: vi.fn(async (rows: any[]) => {
            insertedDistributions.push(...rows);
            return { data: rows, error: null };
          }),
        };
      }
      if (table === 'cash_flow') {
        const c = createChain({
          data: [
            { id: 'cf-1', direction: 'in', amount: 20_000_000, category: 'penjualan_tunai', reference_id: 's-1', created_at: '2026-05-01T00:00:00Z' },
          ],
          error: null,
        });
        c.insert = vi.fn(async (payload: any) => {
          insertedCashFlows.push(payload);
          return { data: payload, error: null };
        });
        return c;
      }
      if (table === 'sales') {
        return createChain({
          data: [{ id: 's-1', member_id: 'm-1', total_amount: 20_000_000, paid_cash: 20_000_000, paid_credit: 0, sale_status: 'completed', created_at: '2026-05-01T00:00:00Z' }],
          error: null,
        });
      }
      if (table === 'sale_items') {
        return createChain({ data: [{ sale_id: 's-1', product_id: 'p-1', quantity: 10 }], error: null });
      }
      if (table === 'products') {
        return createChain({ data: [{ id: 'p-1', buy_price: 1_000_000 }], error: null }); // COGS 10M -> Net SHU 10M
      }
      if (table === 'anggota') {
        return createChain({
          data: [{ id: 'm-1', nrp: '001', nama: 'Budi', status: 'aktif', membership_status: 'ACTIVE' }],
          error: null,
        });
      }
      if (table === 'member_deposits') {
        return createChain({ data: [{ id: 'md-1', member_id: 'm-1', balance: 5_000_000 }], error: null });
      }
      if (table === 'audit_logs') {
        return {
          insert: vi.fn(async (payload: any) => {
            insertedAudits.push(payload);
            return { data: payload, error: null };
          }),
        };
      }
      return createChain({ data: [], error: null });
    });

    const settings = createDefaultRatSettings(2026);
    const result = await executeYearEndClosing(2026, settings, 'Keputusan RAT 2026');

    expect(result.closingRecord.status).toBe('CLOSED');
    expect(result.closingRecord.fiscal_year).toBe(2026);
    expect(result.distributionsCount).toBe(1);
    expect(result.cashFlowInserted).toBe(true);
    expect(result.creditedSavingsCount).toBe(0);
    expect(result.openingMarkerLogged).toBe(true);

    expect(insertedClosings).toHaveLength(1);
    expect(insertedDistributions).toHaveLength(1);
    expect(insertedDistributions[0].total_shu_received).toBe(5_500_000);

    // Must use direction: 'out' (never type: 'out')
    expect(insertedCashFlows).toHaveLength(1);
    expect(insertedCashFlows[0].direction).toBe('out');
    expect(insertedCashFlows[0].type).toBeUndefined();
    expect(insertedCashFlows[0].category).toBe('PEMBAGIAN_SHU_RAT');
    expect(insertedCashFlows[0].amount).toBe(5_500_000);
    expect(insertedCashFlows[0].created_at).toBe('2026-12-31T23:59:00.000Z');

    expect(insertedAudits).toHaveLength(1);
    expect(insertedAudits[0].action).toBe('OPENING_BALANCE_NEW_YEAR');
    expect(insertedAudits[0].new_data.opening_shu_amount).toBe(0);
    expect(insertedAudits[0].new_data.opening_cash_balance).toBe(14_500_000);
  });

  it('executes 1-click closing with CREDIT_SAVINGS: inserts deposit_transactions without touching cash_flow', async () => {
    const insertedCashFlows: any[] = [];
    const insertedDepositTxs: any[] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        const c = createChain({ data: null, error: null });
        c.insert = vi.fn((payload: any) => ({
          select: vi.fn(() => ({
            single: vi.fn(async () => ({ data: { id: 'close-2026', ...payload }, error: null })),
          })),
        }));
        return c;
      }
      if (table === 'rat_shu_settings') {
        const c = createChain({ data: null, error: null });
        c.upsert = vi.fn((payload: any) => ({
          select: vi.fn(() => ({
            single: vi.fn(async () => ({ data: payload, error: null })),
          })),
        }));
        return c;
      }
      if (table === 'shu_member_distributions') {
        return { insert: vi.fn(async () => ({ data: [], error: null })) };
      }
      if (table === 'cash_flow') {
        const c = createChain({
          data: [{ id: 'cf-1', direction: 'in', amount: 15_000_000, category: 'penjualan_tunai', reference_id: 's-1', created_at: '2026-05-01T00:00:00Z' }],
          error: null,
        });
        c.insert = vi.fn(async (payload: any) => {
          insertedCashFlows.push(payload);
          return { data: payload, error: null };
        });
        return c;
      }
      if (table === 'sales') {
        return createChain({
          data: [{ id: 's-1', member_id: 'm-1', total_amount: 15_000_000, paid_cash: 15_000_000, paid_credit: 0, sale_status: 'completed', created_at: '2026-05-01T00:00:00Z' }],
          error: null,
        });
      }
      if (table === 'sale_items') {
        return createChain({ data: [{ sale_id: 's-1', product_id: 'p-1', quantity: 5 }], error: null });
      }
      if (table === 'products') {
        return createChain({ data: [{ id: 'p-1', buy_price: 1_000_000 }], error: null }); // Net SHU 10M
      }
      if (table === 'anggota') {
        return createChain({
          data: [{ id: 'm-1', nrp: '001', nama: 'Budi', status: 'aktif', membership_status: 'ACTIVE' }],
          error: null,
        });
      }
      if (table === 'deposit_types') {
        return createChain({
          data: [{ id: 'dt-sb', code: 'SB', name: 'Simpanan Belanja', can_be_withdrawn: true, is_active: true }],
          error: null,
        });
      }
      if (table === 'member_deposits') {
        const c = createChain({
          data: [{ id: 'md-sb-1', member_id: 'm-1', deposit_type_id: 'dt-sb', balance: 2_000_000 }],
          error: null,
        });
        c.update = vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }));
        return c;
      }
      if (table === 'deposit_transactions') {
        const c = createChain({ data: [], error: null });
        c.insert = vi.fn(async (rows: any[]) => {
          insertedDepositTxs.push(...rows);
          return { data: rows, error: null };
        });
        return c;
      }
      if (table === 'audit_logs') {
        return { insert: vi.fn(async () => ({ error: null })) };
      }
      return createChain({ data: [], error: null });
    });

    const settings = {
      ...createDefaultRatSettings(2026),
      payout_method: 'CREDIT_SAVINGS' as const,
      target_deposit_type_code: 'BELANJA',
    };
    const result = await executeYearEndClosing(2026, settings);

    expect(result.cashFlowInserted).toBe(false);
    expect(insertedCashFlows).toHaveLength(0);
    expect(result.creditedSavingsCount).toBe(1);
    expect(insertedDepositTxs).toHaveLength(1);
    expect(insertedDepositTxs[0].member_deposit_id).toBe('md-sb-1');
    expect(insertedDepositTxs[0].transaction_type).toBe('deposit');
    expect(insertedDepositTxs[0].amount).toBe(5_500_000);
    expect(insertedDepositTxs[0].for_year).toBe(2026);
    expect(insertedDepositTxs[0].for_month).toBe(12);
  });

  it('prevents duplicate year-end execution if fiscal year is already CLOSED', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        return createChain({
          data: {
            id: 'existing-closing',
            fiscal_year: 2026,
            closing_date: '2026-12-31',
            opening_next_year_date: '2027-01-01',
            status: 'CLOSED',
            payout_method: 'CASH_PAYOUT',
          },
          error: null,
        });
      }
      return createChain({ data: null, error: null });
    });

    const existing = await getFiscalYearClosing(2026);
    expect(existing?.status).toBe('CLOSED');

    await expect(
      executeYearEndClosing(2026, createDefaultRatSettings(2026))
    ).rejects.toThrow(/sudah berstatus CLOSED/i);
  });

  it('prefers December monthly_member_summaries over partial months, excludes RESIGNED, and maps Jasa Modal + Jasa Usaha (ytd_shopping + ytd_loan_margin)', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'rat_shu_settings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'cash_flow') {
        return createChain({
          data: [
            { id: 'cf-1', direction: 'in', amount: 50_000_000, category: 'SALDO_AWAL_SIMPANAN', created_at: '2026-01-01T00:00:00Z' },
          ],
          error: null,
        });
      }
      if (table === 'sales') {
        return createChain({
          data: [
            { id: 's-1', member_id: 'm-1', total_amount: 20_000_000, paid_cash: 20_000_000, paid_credit: 0, sale_status: 'completed', created_at: '2026-05-01T00:00:00Z' },
          ],
          error: null,
        });
      }
      if (table === 'sale_items') {
        return createChain({ data: [{ sale_id: 's-1', product_id: 'p-1', quantity: 10 }], error: null });
      }
      if (table === 'products') {
        return createChain({ data: [{ id: 'p-1', buy_price: 1_000_000 }], error: null }); // Net SHU 10M
      }
      if (table === 'anggota') {
        return createChain({
          data: [
            { id: 'm-1', nrp: '001', nama: 'Budi Santoso', tanggal_lahir: '1985-04-12', status: 'aktif', membership_status: 'ACTIVE' },
            { id: 'm-2', nrp: '002', nama: 'Ani Wijaya', tanggal_lahir: '1990-08-20', status: 'aktif', membership_status: 'ACTIVE' },
            { id: 'm-3', nrp: '003', nama: 'Mantan Anggota', status: 'nonaktif', membership_status: 'RESIGNED' },
          ],
          error: null,
        });
      }
      if (table === 'monthly_closings') {
        return createChain({
          data: [
            { id: 'mc-10', fiscal_year: 2026, period_month: 10, cutoff_date: '2026-10-31', closing_cash_balance: 40_000_000 },
            { id: 'mc-12', fiscal_year: 2026, period_month: 12, cutoff_date: '2026-12-31', closing_cash_balance: 50_000_000 },
          ],
          error: null,
        });
      }
      if (table === 'monthly_member_summaries') {
        return createChain({
          data: [
            {
              id: 'mms-10-1',
              fiscal_year: 2026,
              period_month: 10,
              member_id: 'm-1',
              member_nrp: '001',
              member_name: 'Budi Santoso',
              member_status: 'ACTIVE',
              closing_savings_total: 10_000_000,
              ytd_shopping: 1_000_000,
              ytd_loan_margin: 500_000,
            },
            {
              id: 'mms-12-1',
              fiscal_year: 2026,
              period_month: 12,
              member_id: 'm-1',
              member_nrp: '001',
              member_name: 'Budi Santoso',
              member_status: 'ACTIVE',
              closing_savings_total: 30_000_000,
              ytd_shopping: 6_000_000,
              ytd_loan_margin: 2_000_000,
            },
            {
              id: 'mms-12-2',
              fiscal_year: 2026,
              period_month: 12,
              member_id: 'm-2',
              member_nrp: '002',
              member_name: 'Ani Wijaya',
              member_status: 'ACTIVE',
              closing_savings_total: 10_000_000,
              ytd_shopping: 1_500_000,
              ytd_loan_margin: 500_000,
            },
            {
              id: 'mms-12-3',
              fiscal_year: 2026,
              period_month: 12,
              member_id: 'm-3',
              member_nrp: '003',
              member_name: 'Mantan Anggota',
              member_status: 'RESIGNED',
              closing_savings_total: 5_000_000,
              ytd_shopping: 4_000_000,
              ytd_loan_margin: 1_000_000,
            },
          ],
          error: null,
        });
      }
      return createChain({ data: [], error: null });
    });

    const preview = await computeYearEndPreview(2026);

    expect(preview.memberSnapshotSource).toEqual({
      source: 'monthly_member_summaries',
      fiscalYear: 2026,
      periodMonth: 12,
      cutoffDate: '2026-12-31',
    });
    expect(preview.memberRows).toHaveLength(2);
    expect(preview.memberRows.find((r) => r.memberId === 'm-3')).toBeUndefined();

    const budi = preview.memberRows.find((r) => r.memberId === 'm-1')!;
    const ani = preview.memberRows.find((r) => r.memberId === 'm-2')!;
    expect(budi.tanggal_lahir).toBe('1985-04-12');
    expect(budi.totalSavingsContribution).toBe(30_000_000);
    expect(budi.totalTransactionContribution).toBe(8_000_000); // 6M + 2M
    expect(ani.totalSavingsContribution).toBe(10_000_000);
    expect(ani.totalTransactionContribution).toBe(2_000_000); // 1.5M + 0.5M
    expect(preview.totalAllMembersSavings).toBe(40_000_000);
    expect(preview.totalAllMembersTransactions).toBe(10_000_000);
  });

  it('uses latest partial-year monthly_member_summaries (e.g. October) when December is not yet approved', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'fiscal_year_closings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'rat_shu_settings') {
        return createChain({ data: null, error: null });
      }
      if (table === 'anggota') {
        return createChain({
          data: [
            { id: 'm-1', nrp: '001', nama: 'Budi Santoso', status: 'aktif', membership_status: 'ACTIVE' },
            { id: 'm-2', nrp: '002', nama: 'Ani Wijaya', status: 'aktif', membership_status: 'ACTIVE' },
          ],
          error: null,
        });
      }
      if (table === 'monthly_closings') {
        return createChain({
          data: [
            { id: 'mc-8', fiscal_year: 2026, period_month: 8, cutoff_date: '2026-08-31' },
            { id: 'mc-10', fiscal_year: 2026, period_month: 10, cutoff_date: '2026-10-31' },
          ],
          error: null,
        });
      }
      if (table === 'monthly_member_summaries') {
        return createChain({
          data: [
            {
              id: 'mms-8-1',
              fiscal_year: 2026,
              period_month: 8,
              member_id: 'm-1',
              member_nrp: '001',
              member_name: 'Budi Santoso',
              member_status: 'ACTIVE',
              closing_savings_total: 12_000_000,
              ytd_shopping: 2_000_000,
              ytd_loan_margin: 300_000,
            },
            {
              id: 'mms-10-1',
              fiscal_year: 2026,
              period_month: 10,
              member_id: 'm-1',
              member_nrp: '001',
              member_name: 'Budi Santoso',
              member_status: 'ACTIVE',
              closing_savings_total: 22_000_000,
              ytd_shopping: 4_500_000,
              ytd_loan_margin: 750_000,
            },
            {
              id: 'mms-10-2',
              fiscal_year: 2026,
              period_month: 10,
              member_id: 'm-2',
              member_nrp: '002',
              member_name: 'Ani Wijaya',
              member_status: 'ACTIVE',
              closing_savings_total: 18_000_000,
              ytd_shopping: 3_000_000,
              ytd_loan_margin: 250_000,
            },
          ],
          error: null,
        });
      }
      return createChain({ data: [], error: null });
    });

    const preview = await computeYearEndPreview(2026);

    expect(preview.memberSnapshotSource).toEqual({
      source: 'monthly_member_summaries',
      fiscalYear: 2026,
      periodMonth: 10,
      cutoffDate: '2026-10-31',
    });
    expect(preview.memberRows).toHaveLength(2);
    const budi = preview.memberRows.find((r) => r.memberId === 'm-1')!;
    const ani = preview.memberRows.find((r) => r.memberId === 'm-2')!;
    expect(budi.totalSavingsContribution).toBe(22_000_000);
    expect(budi.totalTransactionContribution).toBe(5_250_000);
    expect(ani.totalSavingsContribution).toBe(18_000_000);
    expect(ani.totalTransactionContribution).toBe(3_250_000);
  });
});

describe('yearEndClosingService — SHU Liquidity Breakdown (Store Credit Deferred Margin)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('computes unpaid store credit balance and deferred gross margin for unpaid bon toko (Rp 18.000 nota, HPP Rp 16.050 => margin Rp 1.950)', () => {
    const result = computeAnnualShuLiquidityFromRows({
      fiscalYear: 2026,
      sales: [
        {
          id: 'sale-bon-1',
          member_id: 'm-1',
          total_amount: 18_000,
          paid_credit: 18_000,
          sale_status: 'completed',
          transaction_date: '2026-06-15',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-bon-1',
          product_id: 'prod-1',
          quantity: 1,
          buy_price: 16_050,
        },
      ],
      products: [{ id: 'prod-1', buy_price: 16_050 }],
      storeCreditPayments: [],
    });

    expect(result.unpaidStoreCreditBalance).toBe(18_000);
    expect(result.deferredStoreCreditMargin).toBe(1_950);
    expect(result.activeStoreCreditCount).toBe(1);
    expect(result.activeDebtorCount).toBe(1);
  });

  it('scales deferred margin proportionally for partial payments and returns 0 when fully paid', () => {
    const baseInput = {
      fiscalYear: 2026,
      sales: [
        {
          id: 'sale-bon-1',
          member_id: 'm-1',
          total_amount: 20_000,
          paid_credit: 20_000,
          sale_status: 'completed',
          created_at: '2026-05-10T10:00:00Z',
        },
      ],
      saleItems: [{ sale_id: 'sale-bon-1', product_id: 'prod-1', qty: 2 }],
      products: [{ id: 'prod-1', buy_price: 8_000 }], // HPP 16.000, gross margin 4.000
    };

    const partial = computeAnnualShuLiquidityFromRows({
      ...baseInput,
      storeCreditPayments: [
        { id: 'pay-1', sale_id: 'sale-bon-1', amount: 10_000, payment_date: '2026-06-01' },
      ],
    });
    expect(partial.unpaidStoreCreditBalance).toBe(10_000);
    expect(partial.deferredStoreCreditMargin).toBe(2_000);
    expect(partial.activeStoreCreditCount).toBe(1);

    const paidOff = computeAnnualShuLiquidityFromRows({
      ...baseInput,
      storeCreditPayments: [
        { id: 'pay-1', sale_id: 'sale-bon-1', amount: 20_000, payment_date: '2026-06-01' },
      ],
    });
    expect(paidOff.unpaidStoreCreditBalance).toBe(0);
    expect(paidOff.deferredStoreCreditMargin).toBe(0);
    expect(paidOff.activeStoreCreditCount).toBe(0);
    expect(paidOff.activeDebtorCount).toBe(0);
  });

  it('fetches and calculates getAnnualShuLiquidityBreakdown from Supabase tables', async () => {
    const fromMock = supabase.from as unknown as ReturnType<typeof vi.fn>;
    fromMock.mockImplementation((table: string) => {
      if (table === 'sales') {
        return createChain({
          data: [
            {
              id: 's-1',
              member_id: 'm-1',
              total_amount: 18_000,
              paid_credit: 18_000,
              sale_status: 'completed',
              transaction_date: '2026-08-12',
            },
          ],
          error: null,
        });
      }
      if (table === 'sale_items') {
        return createChain({
          data: [{ sale_id: 's-1', product_id: 'p-1', quantity: 1 }],
          error: null,
        });
      }
      if (table === 'products') {
        return createChain({
          data: [{ id: 'p-1', buy_price: 16_050 }],
          error: null,
        });
      }
      if (table === 'store_credit_payments') {
        return createChain({ data: [], error: null });
      }
      return createChain({ data: [], error: null });
    });

    const breakdown = await getAnnualShuLiquidityBreakdown(2026);
    expect(breakdown).toEqual({
      fiscalYear: 2026,
      unpaidStoreCreditBalance: 18_000,
      deferredStoreCreditMargin: 1_950,
      activeStoreCreditCount: 1,
      activeDebtorCount: 1,
    });
  });

  it('recalculates member SHU pools using realizedCashShu when shu_distribution_basis is REALIZED_CASH', () => {
    const basePreview: YearEndClosingPreview = {
      fiscalYear: 2026,
      closingDate: '2026-12-31',
      openingNextYearDate: '2027-01-01',
      isClosed: false,
      closingRecord: null,
      closingCashBalance: 50_000,
      postShuCashBalance: 50_000,
      closingLoanReceivable: 0,
      closingStoreReceivable: 18_000,
      closingMemberSavings: 100_000,
      postShuMemberSavings: 100_000,
      grossSales: 50_000,
      cogs: 40_266,
      grossProfit: 9_734,
      goodsFinancingMargin: 0,
      opex: 0,
      netShuAmount: 9_734,
      deferredStoreCreditMargin: 1_950,
      unpaidStoreCreditBalance: 18_000,
      activeStoreCreditCount: 1,
      activeDebtorCount: 1,
      reserveFundAmount: 0,
      memberBorrowerPool: 0,
      memberDepositorPool: 0,
      managementFundAmount: 0,
      employeeFundAmount: 0,
      socialFundAmount: 0,
      educationFundAmount: 0,
      otherFundAmount: 0,
      memberShuTotal: 0,
      jasaUsahaPool: 0,
      jasaModalPool: 0,
      totalDistributedToMembers: 0,
      totalAllMembersSavings: 100_000,
      totalAllMembersTransactions: 50_000,
      memberRows: [
        {
          memberId: 'm-1',
          nrp: '001',
          nama: 'Budi',
          totalSavingsContribution: 100_000,
          totalTransactionContribution: 50_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
    };

    const accrualRecalc = recalculatePreviewWithSettings(basePreview, {
      ...createDefaultRatSettings(2026),
      shu_distribution_basis: 'ACCRUAL',
    });
    expect(accrualRecalc.realizedCashShu).toBe(7_784);
    expect(accrualRecalc.distributableShuBase).toBe(9_734);
    expect(accrualRecalc.shuDistributionBasis).toBe('ACCRUAL');

    const cashRecalc = recalculatePreviewWithSettings(basePreview, {
      ...createDefaultRatSettings(2026),
      shu_distribution_basis: 'REALIZED_CASH',
    });
    expect(cashRecalc.realizedCashShu).toBe(7_784);
    expect(cashRecalc.distributableShuBase).toBe(7_784);
    expect(cashRecalc.shuDistributionBasis).toBe('REALIZED_CASH');
    expect(cashRecalc.memberBorrowerPool).toBe(Math.round(7_784 * 0.3));
    expect(cashRecalc.memberDepositorPool).toBe(Math.round(7_784 * 0.25));
    expect(cashRecalc.memberRows[0].jasaUsahaAmount).toBe(Math.round(7_784 * 0.3));
    expect(cashRecalc.memberRows[0].jasaModalAmount).toBe(Math.round(7_784 * 0.25));
  });
});
