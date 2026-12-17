import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  calculateShuAllocation,
  claimAccruedExMemberShu,
  computeAnnualShuLiquidityFromRows,
  computeYearEndPreview,
  createDefaultRatSettings,
  distributeMemberShuRows,
  executeYearEndClosing,
  getAnnualShuLiquidityBreakdown,
  getFiscalYearClosing,
  getFiscalYearClosingsHistory,
  getOrInitYearEndSettings,
  getPriorYearAdjustments,
  getYearEndPreviewStamps,
  loadSyncedRatPreview,
  recalculatePreviewWithSettings,
  recordPriorYearAdjustment,
  saveYearEndSettings,
  validateRatSettings,
  type YearEndClosingPreview,
} from './yearEndClosingService';
import { saveMonthlyClosing, type MonthlyClosingSnapshot } from './monthlyClosingService';
import { getSyncedMembers } from './memberService';
import {
  clearAllClosingArchiveCache,
  getCachedRatPreview,
  setCachedRatPreview,
} from '../utils/closingArchiveCache';
import { markDataOrigin } from '../utils/dataOrigin';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('./memberService', () => ({
  getSyncedMembers: vi.fn(),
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

describe('yearEndClosingService — D1 API Preview, Settings, Execution & Adjustments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('computeYearEndPreview fetches /api/year-end/preview with settings params and recalculates open previews', async () => {
    const serverPreview: YearEndClosingPreview = {
      fiscalYear: 2026,
      closingDate: '2026-12-31',
      openingNextYearDate: '2027-01-01',
      isClosed: false,
      closingRecord: null,
      closingCashBalance: 38_000_000,
      postShuCashBalance: 38_000_000,
      closingLoanReceivable: 9_000_000,
      closingStoreReceivable: 2_500_000,
      closingMemberSavings: 10_000_000,
      postShuMemberSavings: 10_000_000,
      grossSales: 14_000_000,
      cogs: 7_000_000,
      grossProfit: 7_000_000,
      goodsFinancingMargin: 1_000_000,
      opex: 2_000_000,
      netShuAmount: 6_000_000,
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
      totalAllMembersSavings: 10_000_000,
      totalAllMembersTransactions: 15_000_000,
      memberRows: [
        {
          memberId: 'm-1',
          nrp: '001',
          nama: 'Budi Santoso',
          totalSavingsContribution: 6_000_000,
          totalTransactionContribution: 10_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
        {
          memberId: 'm-2',
          nrp: '002',
          nama: 'Ani Wijaya',
          totalSavingsContribution: 4_000_000,
          totalTransactionContribution: 5_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
      memberSnapshotSource: { source: 'live_recalculation' },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ preview: serverPreview });

    const settings = {
      ...createDefaultRatSettings(2026),
      payout_method: 'CASH_PAYOUT' as const,
      shu_distribution_basis: 'ACCRUAL' as const,
    };
    const preview = await computeYearEndPreview(2026, settings);

    expect(apiFetch).toHaveBeenCalledWith(
      '/api/year-end/preview?year=2026&shu_distribution_basis=ACCRUAL&payout_method=CASH_PAYOUT&target_deposit_type_code=BELANJA&reserve_fund_pct=20&member_borrower_pct=30&member_depositor_pct=25&management_fund_pct=10&employee_fund_pct=5&social_fund_pct=5&education_fund_pct=5'
    );
    expect(preview.reserveFundAmount).toBe(1_200_000);
    expect(preview.memberBorrowerPool).toBe(1_800_000);
    expect(preview.memberDepositorPool).toBe(1_500_000);
    expect(preview.memberShuTotal).toBe(3_300_000);
    expect(preview.postShuCashBalance).toBe(38_000_000 - 3_300_000);
    expect(preview.memberRows).toHaveLength(2);
  });

  it('computeYearEndPreview preserves closed snapshot untouched when isClosed is true', async () => {
    const closedPreview: YearEndClosingPreview = {
      fiscalYear: 2025,
      closingDate: '2025-12-31',
      openingNextYearDate: '2026-01-01',
      isClosed: true,
      closingRecord: {
        id: 'close-2025',
        fiscal_year: 2025,
        closing_date: '2025-12-31',
        opening_next_year_date: '2026-01-01',
        closing_cash_balance: 50_000_000,
        closing_loan_receivable: 0,
        closing_store_receivable: 0,
        closing_member_savings: 40_000_000,
        net_shu_amount: 10_000_000,
        reserve_fund_amount: 2_000_000,
        member_shu_total: 5_500_000,
        other_fund_amount: 2_500_000,
        payout_method: 'CASH_PAYOUT',
        status: 'CLOSED',
        executed_at: '2025-12-31T23:59:00Z',
      },
      closingCashBalance: 50_000_000,
      postShuCashBalance: 44_500_000,
      closingLoanReceivable: 0,
      closingStoreReceivable: 0,
      closingMemberSavings: 40_000_000,
      postShuMemberSavings: 40_000_000,
      grossSales: 0,
      cogs: 0,
      grossProfit: 0,
      goodsFinancingMargin: 0,
      opex: 0,
      netShuAmount: 10_000_000,
      reserveFundAmount: 2_000_000,
      memberBorrowerPool: 3_000_000,
      memberDepositorPool: 2_500_000,
      managementFundAmount: 1_000_000,
      employeeFundAmount: 500_000,
      socialFundAmount: 500_000,
      educationFundAmount: 500_000,
      otherFundAmount: 2_500_000,
      memberShuTotal: 5_500_000,
      jasaUsahaPool: 3_000_000,
      jasaModalPool: 2_500_000,
      totalDistributedToMembers: 5_500_000,
      totalAllMembersSavings: 40_000_000,
      totalAllMembersTransactions: 0,
      memberRows: [],
      memberSnapshotSource: {
        source: 'monthly_member_summaries',
        fiscalYear: 2025,
        periodMonth: 12,
        cutoffDate: '2025-12-31',
      },
    };

    vi.mocked(apiFetch).mockResolvedValueOnce({ preview: closedPreview });

    const preview = await computeYearEndPreview(2025, {
      ...createDefaultRatSettings(2025),
      payout_method: 'CREDIT_SAVINGS',
    });

    expect(preview.isClosed).toBe(true);
    expect(preview.postShuCashBalance).toBe(44_500_000);
  });

  it('executeYearEndClosing validates settings, posts to /api/year-end/close, and maps closingRecord', async () => {
    await expect(
      executeYearEndClosing(2026, { ...createDefaultRatSettings(2026), reserve_fund_pct: 99 })
    ).rejects.toThrow(/harus tepat 100%/i);
    expect(apiFetch).not.toHaveBeenCalled();

    const settings = createDefaultRatSettings(2026);
    vi.mocked(apiFetch).mockResolvedValueOnce({
      result: {
        closingRecord: {
          id: 'closing-2026-uuid',
          fiscal_year: 2026,
          closing_date: '2026-12-31',
          opening_next_year_date: '2027-01-01',
          closing_cash_balance: 20_000_000,
          closing_loan_receivable: 0,
          closing_store_receivable: 0,
          closing_member_savings: 5_000_000,
          net_shu_amount: 10_000_000,
          reserve_fund_amount: 2_000_000,
          member_shu_total: 5_500_000,
          other_fund_amount: 2_500_000,
          payout_method: 'CASH_PAYOUT',
          status: 'CLOSED',
          executed_at: '2026-12-31T23:59:00Z',
        },
        distributionsCount: 1,
        cashFlowInserted: true,
        creditedSavingsCount: 0,
        openingMarkerLogged: true,
        preview: {} as YearEndClosingPreview,
      },
    });

    const result = await executeYearEndClosing(2026, settings, 'Keputusan RAT 2026', {
      offsetUnpaidStoreCredit: true,
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/year-end/close', {
      method: 'POST',
      body: JSON.stringify({
        fiscalYear: 2026,
        settings: {
          ...settings,
          shu_distribution_basis: 'ACCRUAL',
        },
        notes: 'Keputusan RAT 2026',
        options: { offsetUnpaidStoreCredit: true },
      }),
    });
    expect(result.closingRecord.status).toBe('CLOSED');
    expect(result.cashFlowInserted).toBe(true);
    expect(result.distributionsCount).toBe(1);
  });

  it('prevents duplicate year-end execution when API reports year is already CLOSED', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({
        closing: {
          id: 'existing-closing',
          fiscal_year: 2026,
          closing_date: '2026-12-31',
          opening_next_year_date: '2027-01-01',
          status: 'CLOSED',
          payout_method: 'CASH_PAYOUT',
        },
      })
      .mockRejectedValueOnce(new Error('Tahun buku 2026 sudah berstatus CLOSED'));

    const existing = await getFiscalYearClosing(2026);
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/year-end?action=closing&year=2026');
    expect(existing?.status).toBe('CLOSED');

    await expect(
      executeYearEndClosing(2026, createDefaultRatSettings(2026))
    ).rejects.toThrow(/sudah berstatus CLOSED/i);
  });

  it('loads/saves RAT settings, history, and prior year adjustments via /api/year-end', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Not found'));
    const fallbackSettings = await getOrInitYearEndSettings(2026);
    expect(fallbackSettings).toEqual(createDefaultRatSettings(2026));

    vi.mocked(apiFetch).mockResolvedValueOnce({
      settings: {
        fiscal_year: 2026,
        reserve_fund_pct: 25,
        member_borrower_pct: 30,
        member_depositor_pct: 20,
        management_fund_pct: 10,
        employee_fund_pct: 5,
        social_fund_pct: 5,
        education_fund_pct: 5,
        payout_method: 'CREDIT_SAVINGS',
        target_deposit_type_code: 'BELANJA',
        shu_distribution_basis: 'REALIZED_CASH',
      },
    });
    const loaded = await getOrInitYearEndSettings(2026);
    expect(apiFetch).toHaveBeenLastCalledWith('/api/year-end?action=settings&year=2026');
    expect(loaded.member_shu_pct).toBe(50);
    expect(loaded.other_fund_pct).toBe(25);
    expect(loaded.payout_method).toBe('CREDIT_SAVINGS');
    expect(loaded.shu_distribution_basis).toBe('REALIZED_CASH');

    vi.mocked(apiFetch).mockResolvedValueOnce({ settings: loaded });
    const saved = await saveYearEndSettings(loaded);
    expect(apiFetch).toHaveBeenLastCalledWith('/api/year-end', {
      method: 'POST',
      body: JSON.stringify({ action: 'save_settings', settings: loaded }),
    });
    expect(saved.member_business_pct).toBe(60);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      closings: [{ id: 'c-2025', fiscal_year: 2025, status: 'CLOSED', payout_method: 'CASH_PAYOUT' }],
    });
    const history = await getFiscalYearClosingsHistory();
    expect(apiFetch).toHaveBeenLastCalledWith('/api/year-end?action=history');
    expect(history).toHaveLength(1);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      adjustments: [{ id: 'adj-1', closed_fiscal_year: 2025, amount: '150000' }],
    });
    const adjustments = await getPriorYearAdjustments(2025);
    expect(apiFetch).toHaveBeenLastCalledWith('/api/year-end?action=adjustments&year=2025');
    expect(adjustments[0].amount).toBe(150000);

    await expect(
      recordPriorYearAdjustment({
        closedFiscalYear: 2025,
        adjustmentTarget: 'MEMBER_SAVINGS',
        direction: 'INCREASE',
        amount: 50000,
        referenceNo: 'BA-01',
        reason: 'Koreksi',
      })
    ).rejects.toThrow(/Anggota wajib dipilih/i);

    vi.mocked(apiFetch).mockResolvedValueOnce({
      adjustment: { id: 'adj-2', closed_fiscal_year: 2025, amount: 250000 },
    });
    const adj = await recordPriorYearAdjustment({
      closedFiscalYear: 2025,
      adjustmentTarget: 'CASH_VAULT',
      direction: 'INCREASE',
      amount: 250000,
      referenceNo: ' BA-02 ',
      reason: ' Selisih kas ',
    });
    expect(apiFetch).toHaveBeenLastCalledWith('/api/year-end', {
      method: 'POST',
      body: JSON.stringify({
        action: 'prior_adjustment',
        closedFiscalYear: 2025,
        adjustmentTarget: 'CASH_VAULT',
        direction: 'INCREASE',
        amount: 250000,
        referenceNo: 'BA-02',
        reason: 'Selisih kas',
      }),
    });
    expect(adj.amount).toBe(250000);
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

  it('fetches getAnnualShuLiquidityBreakdown from /api/year-end?action=liquidity', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      liquidity: {
        fiscalYear: 2026,
        unpaidStoreCreditBalance: 18_000,
        deferredStoreCreditMargin: 1_950,
        activeStoreCreditCount: 1,
        activeDebtorCount: 1,
      },
    });

    const breakdown = await getAnnualShuLiquidityBreakdown(2026);
    expect(apiFetch).toHaveBeenCalledWith('/api/year-end?action=liquidity&year=2026');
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

  it('preserves ex-member metadata, auto-offsets SISA_KLIRING, and handles ACCRUED_PAYABLE vs CASH_PAYOUT cleanly', () => {
    const basePreview: YearEndClosingPreview = {
      fiscalYear: 2026,
      closingDate: '2026-12-31',
      openingNextYearDate: '2027-01-01',
      isClosed: false,
      closingRecord: null,
      closingCashBalance: 50_000_000,
      postShuCashBalance: 50_000_000,
      closingLoanReceivable: 0,
      closingStoreReceivable: 0,
      closingMemberSavings: 40_000_000,
      postShuMemberSavings: 40_000_000,
      grossSales: 0,
      cogs: 0,
      grossProfit: 0,
      goodsFinancingMargin: 0,
      opex: 0,
      netShuAmount: 10_000_000,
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
          memberId: 'm-active',
          nrp: '001',
          nama: 'Budi Aktif',
          memberStatus: 'ACTIVE',
          isExMember: false,
          totalSavingsContribution: 30_000_000,
          totalTransactionContribution: 6_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
        {
          memberId: 'm-ex-debt',
          nrp: '002',
          nama: 'Candra Keluar',
          memberStatus: 'RESIGNED_DEBT',
          isExMember: true,
          settlementId: 'set-1',
          settlementDate: '2026-10-15',
          activeSisaKliring: 400_000,
          totalSavingsContribution: 10_000_000,
          totalTransactionContribution: 4_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
    };

    const creditWithAccrued = recalculatePreviewWithSettings(
      basePreview,
      {
        ...createDefaultRatSettings(2026),
        payout_method: 'CREDIT_SAVINGS',
      },
      { exMemberUnclaimedShuMode: 'ACCRUED_PAYABLE' }
    );

    const activeRow = creditWithAccrued.memberRows.find((r) => r.memberId === 'm-active')!;
    const exRow = creditWithAccrued.memberRows.find((r) => r.memberId === 'm-ex-debt')!;

    // Pool: Jasa Modal = 2.500.000, Jasa Usaha = 3.000.000
    // Ex-member: (10/40)*2.5M + (4/10)*3.0M = 625.000 + 1.200.000 = 1.825.000
    expect(exRow.totalShuReceived).toBe(1_825_000);
    expect(exRow.sisaKliringDeduction).toBe(400_000);
    expect(exRow.remainingSisaKliringAfterShu).toBe(0);
    expect(exRow.netShuPayable).toBe(1_425_000);
    expect(exRow.exMemberPayoutMode).toBe('ACCRUED_PAYABLE');
    expect(creditWithAccrued.totalSisaKliringOffset).toBe(400_000);
    expect(creditWithAccrued.shuAccruedPayable).toBe(1_425_000);
    // Ex-member net SHU must NOT be credited into member savings
    expect(creditWithAccrued.postShuMemberSavings).toBe(40_000_000 + activeRow.totalShuReceived);
    expect(creditWithAccrued.postShuCashBalance).toBe(50_000_000);

    const creditWithCashEx = recalculatePreviewWithSettings(
      basePreview,
      {
        ...createDefaultRatSettings(2026),
        payout_method: 'CREDIT_SAVINGS',
      },
      { exMemberUnclaimedShuMode: 'CASH_PAYOUT' }
    );
    expect(creditWithCashEx.shuAccruedPayable).toBe(0);
    expect(creditWithCashEx.postShuCashBalance).toBe(50_000_000 - 1_425_000);
  });

  it('claims accrued ex-member SHU via /api/year-end action=claim_accrued_shu', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      claim: {
        fiscal_year: 2026,
        closing_id: 'closing-2026',
        member_id: 'm-ex-1',
        member_nrp: '002',
        member_nama: 'Candra Keluar',
        settlement_id: 'set-1',
        amount_paid: 1_425_000,
        claim_date: '2027-02-01',
        cash_flow_id: 'cf-1',
        payout_status: 'PAID',
        shu_status: 'DISTRIBUTED',
      },
    });

    const claim = await claimAccruedExMemberShu({
      fiscalYear: 2026,
      memberId: 'm-ex-1',
      claimDate: '2027-02-01',
    });

    expect(apiFetch).toHaveBeenCalledWith('/api/year-end', {
      method: 'POST',
      body: JSON.stringify({
        action: 'claim_accrued_shu',
        fiscal_year: 2026,
        member_id: 'm-ex-1',
        claim_date: '2027-02-01',
      }),
    });
    expect(claim.payout_status).toBe('PAID');
    expect(claim.amount_paid).toBe(1_425_000);
  });
});

describe('yearEndClosingService — RAT-1 3-Stage Cache Loader & Mutation Invalidations', () => {
  const buildCachedMembers = () => {
    const rows = [
      {
        id: 'm-1',
        nrp: '001',
        nama: 'Budi Santoso',
        nomor_referensi: '101',
        satker: 'PITU',
        tanggal_lahir: '1988-01-01',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
      {
        id: 'm-2',
        nrp: '002',
        nama: 'Ani Wijaya',
        nomor_referensi: '102',
        satker: 'NGAWI',
        tanggal_lahir: '1990-05-05',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
      {
        id: 'm-3',
        nrp: '003',
        nama: 'Candra Nol',
        nomor_referensi: '103',
        satker: 'PITU',
        tanggal_lahir: '1992-07-07',
        status: 'aktif',
        membership_status: 'ACTIVE',
      },
    ];
    return markDataOrigin(rows, 'INDEXEDDB_CACHE', { deep: true });
  };

  const buildCompactPreview = (previewStamp = 'stamp-v1'): YearEndClosingPreview => ({
    fiscalYear: 2026,
    closingDate: '2026-12-31',
    openingNextYearDate: '2027-01-01',
    isClosed: false,
    closingRecord: null,
    closingCashBalance: 50_000_000,
    postShuCashBalance: 44_500_000,
    closingLoanReceivable: 10_000_000,
    closingStoreReceivable: 2_000_000,
    closingMemberSavings: 30_000_000,
    postShuMemberSavings: 30_000_000,
    grossSales: 80_000_000,
    cogs: 60_000_000,
    grossProfit: 20_000_000,
    goodsFinancingMargin: 2_000_000,
    opex: 12_000_000,
    netShuAmount: 10_000_000,
    reserveFundAmount: 2_000_000,
    memberBorrowerPool: 3_000_000,
    memberDepositorPool: 2_500_000,
    managementFundAmount: 1_000_000,
    employeeFundAmount: 500_000,
    socialFundAmount: 500_000,
    educationFundAmount: 500_000,
    otherFundAmount: 2_500_000,
    memberShuTotal: 5_500_000,
    jasaUsahaPool: 3_000_000,
    jasaModalPool: 2_500_000,
    totalDistributedToMembers: 5_500_000,
    totalAllMembersSavings: 30_000_000,
    totalAllMembersTransactions: 10_000_000,
    memberRows: [
      {
        memberId: 'm-1',
        nrp: '',
        nama: '',
        totalSavingsContribution: 20_000_000,
        totalTransactionContribution: 6_000_000,
        jasaModalAmount: 1_666_667,
        jasaUsahaAmount: 1_800_000,
        totalShuReceived: 3_466_667,
      },
      {
        memberId: 'm-2',
        nrp: '',
        nama: '',
        totalSavingsContribution: 10_000_000,
        totalTransactionContribution: 4_000_000,
        jasaModalAmount: 833_333,
        jasaUsahaAmount: 1_200_000,
        totalShuReceived: 2_033_333,
      },
    ],
    previewStamp,
    memberProfilesSkipped: true,
    activeStoreCreditByMember: { 'm-1': 250_000 },
  });

  const buildStampsResponse = (overrides?: Partial<{ previewStamp: string; hasDirtyFiscalMonth: boolean }>) => ({
    year: 2026,
    previewStamp: overrides?.previewStamp ?? 'stamp-v1',
    hasDirtyFiscalMonth: overrides?.hasDirtyFiscalMonth ?? false,
    settingsUpdatedAt: '2026-12-01T00:00:00Z',
    closingStatus: null,
    closingUpdatedAt: null,
    monthlyArchiveCount: 11,
    monthlyMaxPeriodMonth: 11,
    monthlyMaxUpdatedAt: '2026-12-01T00:00:00Z',
    pendingSettlementCount: 0,
    pendingSettlementMaxUpdatedAt: null,
    settings: createDefaultRatSettings(2026),
    closing: null,
    syncVersions: {
      versions: { anggota: 5, member_deposits: 3, active_loans: 2, flexible_credits: 4 },
      updatedAt: { anggota: '2026-12-01T00:00:00Z' },
    },
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await clearAllClosingArchiveCache();
    vi.mocked(getSyncedMembers).mockResolvedValue(buildCachedMembers() as any);
  });

  it('implements 3-stage RAT-1 loading: Stage 3 miss -> Stage 1 15s cooldown (0 D1 calls) -> Stage 2 stamp hit (preview-stamps only)', async () => {
    const t0 = 1_760_000_000_000;
    vi.mocked(apiFetch).mockResolvedValueOnce({ preview: buildCompactPreview('stamp-v1') });

    // Cold miss -> Stage 3 (?skip_member_profiles=1)
    const stage3 = await loadSyncedRatPreview(2026, { nowMs: t0 });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenNthCalledWith(
      1,
      '/api/year-end/preview?year=2026&skip_member_profiles=1'
    );
    expect(stage3.origin).toBe('D1_LIVE');
    expect(stage3.previewOrigin).toBe('D1_LIVE');
    expect(stage3.membersOrigin).toBe('INDEXEDDB_CACHE');
    expect(stage3.fromCache).toBe(false);
    expect(stage3.stampsChecked).toBe(false);
    expect(stage3.preview.memberRows).toHaveLength(3); // includes 0-contribution m-3!
    expect(stage3.preview.memberRows.find((r) => r.memberId === 'm-3')?.nama).toBe('Candra Nol');
    expect(stage3.preview.memberRows.find((r) => r.memberId === 'm-1')?.memberProfileOrigin).toBe(
      'INDEXEDDB_CACHE'
    );
    expect(stage3.preview.memberRows.find((r) => r.memberId === 'm-1')?.contributionOrigin).toBe(
      'D1_LIVE'
    );

    // Stage 1: within 15s cooldown -> 0 apiFetch calls, INDEXEDDB_CACHE
    const stage1 = await loadSyncedRatPreview(2026, { nowMs: t0 + 5_000 });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(stage1.origin).toBe('INDEXEDDB_CACHE');
    expect(stage1.previewOrigin).toBe('INDEXEDDB_CACHE');
    expect(stage1.membersOrigin).toBe('INDEXEDDB_CACHE');
    expect(stage1.fromCache).toBe(true);
    expect(stage1.stampsChecked).toBe(false);
    expect(stage1.preview.memberRows).toHaveLength(3);
    expect(stage1.preview.memberRows.find((r) => r.memberId === 'm-1')?.contributionOrigin).toBe(
      'INDEXEDDB_CACHE'
    );

    // Stage 2: past 15s cooldown -> calls ONLY ?action=preview-stamps (0 /api/year-end/preview calls!)
    const stampsRes = buildStampsResponse({ previewStamp: 'stamp-v1', hasDirtyFiscalMonth: false });
    vi.mocked(apiFetch).mockResolvedValueOnce(stampsRes);
    const stage2 = await loadSyncedRatPreview(2026, { nowMs: t0 + 20_000 });
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/year-end?action=preview-stamps&year=2026');
    expect(getSyncedMembers).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prefetchedVersions: stampsRes.syncVersions,
      })
    );
    expect(stage2.origin).toBe('INDEXEDDB_CACHE');
    expect(stage2.fromCache).toBe(true);
    expect(stage2.stampsChecked).toBe(true);
  });

  it('auto-refreshes via ?skip_member_profiles=1 when previewStamp changes, hasDirtyFiscalMonth=true, or forceRefresh=true', async () => {
    const t0 = 1_760_000_000_000;
    await setCachedRatPreview(2026, {
      payload: buildCompactPreview('stamp-v1'),
      previewStamp: 'stamp-v1',
      syncedAt: new Date(t0).toISOString(),
      lastCheckedAt: t0,
    });

    // Case A: previewStamp changed past cooldown
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildStampsResponse({ previewStamp: 'stamp-v2', hasDirtyFiscalMonth: false }))
      .mockResolvedValueOnce({ preview: buildCompactPreview('stamp-v2') });

    const onStampChange = await loadSyncedRatPreview(2026, { nowMs: t0 + 20_000 });
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/year-end?action=preview-stamps&year=2026');
    expect(apiFetch).toHaveBeenNthCalledWith(
      2,
      '/api/year-end/preview?year=2026&skip_member_profiles=1'
    );
    expect(onStampChange.origin).toBe('D1_LIVE');
    expect(onStampChange.fromCache).toBe(false);
    expect(onStampChange.stampsChecked).toBe(true);

    // Case B: hasDirtyFiscalMonth=true triggers refresh even if stamp matches
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(buildStampsResponse({ previewStamp: 'stamp-v2', hasDirtyFiscalMonth: true }))
      .mockResolvedValueOnce({ preview: buildCompactPreview('stamp-v2') });

    const onDirtyMonth = await loadSyncedRatPreview(2026, { nowMs: t0 + 40_000 });
    expect(onDirtyMonth.origin).toBe('D1_LIVE');
    expect(onDirtyMonth.fromCache).toBe(false);
    expect(onDirtyMonth.stampsChecked).toBe(true);

    // Case C: forceRefresh=true bypasses cooldown and preview-stamps directly
    vi.mocked(apiFetch).mockResolvedValueOnce({ preview: buildCompactPreview('stamp-v3') });
    const forced = await loadSyncedRatPreview(2026, { forceRefresh: true, nowMs: t0 + 41_000 });
    expect(apiFetch).toHaveBeenLastCalledWith(
      '/api/year-end/preview?year=2026&skip_member_profiles=1'
    );
    expect(getSyncedMembers).toHaveBeenLastCalledWith(
      expect.objectContaining({ forceRefresh: true })
    );
    expect(forced.origin).toBe('D1_LIVE');
    expect(forced.stampsChecked).toBe(false);
  });

  it('getYearEndPreviewStamps fetches /api/year-end?action=preview-stamps&year=YYYY cleanly', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(buildStampsResponse({ previewStamp: 'stamp-direct' }));
    const res = await getYearEndPreviewStamps(2026);
    expect(apiFetch).toHaveBeenCalledWith('/api/year-end?action=preview-stamps&year=2026');
    expect(res.previewStamp).toBe('stamp-direct');
  });

  it('invalidates rat_preview:${year} on saveYearEndSettings, executeYearEndClosing, claimAccruedExMemberShu, recordPriorYearAdjustment, and saveMonthlyClosing', async () => {
    const seed = async () => {
      await setCachedRatPreview(2026, {
        payload: buildCompactPreview('stamp-v1'),
        previewStamp: 'stamp-v1',
        syncedAt: '2026-12-01T00:00:00.000Z',
        lastCheckedAt: 1_760_000_000_000,
      });
      expect(await getCachedRatPreview(2026)).not.toBeNull();
    };

    // 1. saveYearEndSettings
    await seed();
    const settings = createDefaultRatSettings(2026);
    vi.mocked(apiFetch).mockResolvedValueOnce({ settings });
    await saveYearEndSettings(settings);
    expect(await getCachedRatPreview(2026)).toBeNull();

    // 2. executeYearEndClosing
    await seed();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      result: {
        closingRecord: {
          id: 'closing-2026',
          fiscal_year: 2026,
          status: 'CLOSED',
          payout_method: 'CASH_PAYOUT',
        },
        distributionsCount: 2,
        cashFlowInserted: true,
        creditedSavingsCount: 0,
        openingMarkerLogged: true,
        preview: buildCompactPreview('stamp-v2'),
      },
    });
    await executeYearEndClosing(2026, settings);
    expect(await getCachedRatPreview(2026)).toBeNull();

    // 3. claimAccruedExMemberShu
    await seed();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      claim: {
        fiscal_year: 2026,
        closing_id: 'closing-2026',
        member_id: 'm-ex-1',
        member_nrp: '9001',
        member_nama: 'Eks',
        settlement_id: 'set-1',
        amount_paid: 500_000,
        claim_date: '2027-02-01',
        cash_flow_id: 'cf-1',
        payout_status: 'PAID',
        shu_status: 'DISTRIBUTED',
      },
    });
    await claimAccruedExMemberShu({ fiscalYear: 2026, memberId: 'm-ex-1' });
    expect(await getCachedRatPreview(2026)).toBeNull();

    // 4. recordPriorYearAdjustment
    await seed();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      adjustment: { id: 'adj-1', closed_fiscal_year: 2026, amount: 100_000 },
    });
    await recordPriorYearAdjustment({
      closedFiscalYear: 2026,
      adjustmentTarget: 'CASH_VAULT',
      direction: 'INCREASE',
      amount: 100_000,
      referenceNo: 'BA-01',
      reason: 'Koreksi pasca-RAT',
    });
    expect(await getCachedRatPreview(2026)).toBeNull();

    // 5. saveMonthlyClosing
    await seed();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      closing: {
        id: 'mc-2026-12',
        fiscal_year: 2026,
        period_month: 12,
        cutoff_date: '2026-12-31',
      },
    });
    await saveMonthlyClosing({
      snapshot: {
        fiscalYear: 2026,
        periodMonth: 12,
        cutoffDate: '2026-12-31',
        openingCashBalance: 0,
        monthlyCashIn: 0,
        monthlyCashOut: 0,
        closingCashBalance: 0,
        totalSavingsBalance: 0,
        savingsPokok: 0,
        savingsWajib: 0,
        savingsBelanja: 0,
        savingsLebaran: 0,
        activeLoanCount: 0,
        totalLoanReceivable: 0,
        totalStoreCreditReceivable: 0,
        inventoryValuation: 0,
        monthlyRevenue: 0,
        monthlyCogs: 0,
        monthlyGrossProfit: 0,
        monthlyFinancingMargin: 0,
        monthlyOpnameImpact: 0,
        monthlyOpex: 0,
        monthlyNetShu: 0,
        ytdRevenue: 0,
        ytdCogs: 0,
        ytdGrossProfit: 0,
        ytdFinancingMargin: 0,
        ytdOpnameImpact: 0,
        ytdOpex: 0,
        ytdNetShu: 0,
      } as MonthlyClosingSnapshot,
    });
    expect(await getCachedRatPreview(2026)).toBeNull();

    // Verify next loadSyncedRatPreview fetches fresh from D1 after invalidation
    vi.mocked(apiFetch).mockResolvedValueOnce({ preview: buildCompactPreview('stamp-after-mut') });
    const afterMut = await loadSyncedRatPreview(2026);
    expect(afterMut.origin).toBe('D1_LIVE');
    expect(afterMut.fromCache).toBe(false);
  });
});
