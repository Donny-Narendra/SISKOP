import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSnapshotFromClosingRecord,
  calculateMonthlySnapshot,
  computeMonthlyBalanceSheet,
  formatMonthlyMemberStatusLabel,
  getMonthNameId,
  getMonthlyClosingsByYear,
  getMonthlyMemberSummaries,
  isOpeningCashFlowCategory,
  mapMonthlyMemberSummaryRow,
  normalizeMemberSummaryStatus,
  resolveDisplayLoanTypes,
  saveMonthlyClosing,
  toMonthlyMemberSummaryRow,
  type MonthlyClosingRecord,
  type MonthlyClosingSnapshot,
} from './monthlyClosingService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

function makeSnapshot(overrides: Partial<MonthlyClosingSnapshot> = {}): MonthlyClosingSnapshot {
  return {
    fiscalYear: 2026,
    periodMonth: 11,
    cutoffDate: '2026-11-30',
    openingCashBalance: 5300000,
    monthlyCashIn: 1000000,
    monthlyCashOut: 150000,
    closingCashBalance: 6150000,
    totalSavingsBalance: 1000000,
    savingsPokok: 100000,
    savingsWajib: 250000,
    savingsBelanja: 250000,
    savingsLebaran: 400000,
    activeLoanCount: 1,
    totalLoanReceivable: 1400000,
    totalStoreCreditReceivable: 300000,
    totalFailedDebitReceivable: 0,
    inventoryValuation: 1500000,
    unpaidSupplierDebt: 0,
    monthlyRevenue: 1400000,
    monthlyCogs: 750000,
    monthlyGrossProfit: 650000,
    monthlyFinancingMargin: 50000,
    monthlyOpnameImpact: 20000,
    monthlyOpex: 150000,
    monthlyNetShu: 570000,
    ytdRevenue: 1900000,
    ytdCogs: 1050000,
    ytdGrossProfit: 850000,
    ytdFinancingMargin: 90000,
    ytdOpnameImpact: 20000,
    ytdOpex: 350000,
    ytdNetShu: 610000,
    memberSummaries: [],
    ...overrides,
  };
}

describe('monthlyClosingService — Pure Balance Sheet & Mapping Helpers', () => {
  it('computes Aktiva = Passiva balance sheet including failed debit, supplier debt, and negative initial capital', () => {
    const positiveBalance = computeMonthlyBalanceSheet({
      closingCashBalance: 13_700_000,
      totalLoanReceivable: 5_000_000,
      totalStoreCreditReceivable: 700_000,
      totalFailedDebitReceivable: 300_000,
      inventoryValuation: 6_500_000,
      totalSavingsBalance: 7_750_000,
      unpaidSupplierDebt: 450_000,
      ytdNetShu: 13_000_000,
    });
    expect(positiveBalance.totalAssets).toBe(26_200_000);
    expect(positiveBalance.totalLiabilities).toBe(8_200_000);
    expect(positiveBalance.initialCapitalAndReserves).toBe(5_000_000);
    expect(positiveBalance.totalEquity).toBe(18_000_000);
    expect(positiveBalance.totalPassiva).toBe(26_200_000);
    expect(positiveBalance.isBalanced).toBe(true);

    const negativeEquityBalance = computeMonthlyBalanceSheet({
      closingCashBalance: -300_000,
      totalLoanReceivable: 0,
      totalStoreCreditReceivable: 0,
      totalFailedDebitReceivable: 300_000,
      inventoryValuation: 0,
      totalSavingsBalance: 500_000,
      unpaidSupplierDebt: 0,
      ytdNetShu: 100_000,
    });
    expect(negativeEquityBalance.totalAssets).toBe(0);
    expect(negativeEquityBalance.totalLiabilities).toBe(500_000);
    expect(negativeEquityBalance.initialCapitalAndReserves).toBe(-600_000);
    expect(negativeEquityBalance.totalEquity).toBe(-500_000);
    expect(negativeEquityBalance.totalPassiva).toBe(0);
    expect(negativeEquityBalance.isBalanced).toBe(true);
  });

  it('reconstructs MonthlyClosingSnapshot accurately from legacy MonthlyClosingRecord', () => {
    const legacyRecord: MonthlyClosingRecord = {
      id: 'mc-legacy-1',
      fiscal_year: 2026,
      period_month: 6,
      cutoff_date: '2026-06-30',
      opening_cash_balance: 10_000_000,
      monthly_cash_in: 2_000_000,
      monthly_cash_out: 1_000_000,
      closing_cash_balance: 11_000_000,
      total_savings_balance: 6_000_000,
      savings_pokok: 1_000_000,
      savings_wajib: 3_000_000,
      savings_belanja: 1_000_000,
      savings_lebaran: 1_000_000,
      active_loan_count: 1,
      total_loan_receivable: 4_000_000,
      total_store_credit_receivable: 500_000,
      inventory_valuation: 3_500_000,
      monthly_revenue: 3_000_000,
      monthly_cogs: 2_000_000,
      monthly_financing_margin: 200_000,
      monthly_opex: 300_000,
      monthly_net_shu: 900_000,
      ytd_revenue: 15_000_000,
      ytd_cogs: 10_000_000,
      ytd_net_shu: 4_500_000,
      minutes_number: 'BA/06/2026',
      meeting_date: '2026-06-30',
      attendees: null,
      evaluation_notes: null,
      approved_by: null,
      approved_at: '2026-06-30T10:00:00Z',
      updated_at: '2026-06-30T10:00:00Z',
    };

    const rebuiltSnap = buildSnapshotFromClosingRecord(legacyRecord);
    expect(rebuiltSnap.monthlyGrossProfit).toBe(1_000_000);
    expect(rebuiltSnap.ytdGrossProfit).toBe(5_000_000);
    expect(rebuiltSnap.totalAssets).toBe(19_000_000);
    expect(rebuiltSnap.totalLiabilities).toBe(6_000_000);
    expect(rebuiltSnap.initialCapitalAndReserves).toBe(8_500_000);
    expect(rebuiltSnap.totalEquity).toBe(13_000_000);
    expect(rebuiltSnap.totalPassiva).toBe(19_000_000);
    expect(rebuiltSnap.memberSummaries).toBeUndefined();
  });

  it('maps raw monthly_member_summaries rows and converts to domain camelCase rows', () => {
    const mapped = mapMonthlyMemberSummaryRow({
      id: 'mms-1',
      monthly_closing_id: 'mc-1',
      fiscal_year: 2026,
      period_month: 11,
      member_id: 'm-1',
      member_nrp: '00050543',
      member_name: 'Bagus Budi',
      satker: '  POLRES NGAWI  ',
      nomor_referensi: ' REF-01 ',
      member_status: 'RESIGNED',
      opening_pokok: 100000,
      closing_pokok: 100000,
      closing_wajib: 250000,
      closing_belanja: 50000,
      closing_lebaran: 100000,
      closing_loan: 1400000,
      closing_store_credit: 200000,
      closing_failed_debit: 50000,
      active_loan_types: [{ typeName: 'Reguler', remaining: 1400000 }],
      ytd_shopping: 1900000,
      ytd_loan_margin: 90000,
    });

    expect(mapped.satker).toBe('POLRES NGAWI');
    expect(mapped.nomor_referensi).toBe('REF-01');
    expect(mapped.member_status).toBe('RESIGNED');
    expect(mapped.closing_savings_total).toBe(500000);
    expect(mapped.closing_total_receivables).toBe(1650000);

    const domainRow = toMonthlyMemberSummaryRow(mapped);
    expect(domainRow).toMatchObject({
      memberId: 'm-1',
      memberNrp: '00050543',
      memberName: 'Bagus Budi',
      memberStatus: 'RESIGNED',
      closingSavingsTotal: 500000,
      closingTotalReceivables: 1650000,
      activeLoanTypes: [{ typeName: 'Reguler', remaining: 1400000 }],
      ytdShopping: 1900000,
      ytdLoanMargin: 90000,
    });
  });

  it('resolves Indonesian month names and opening cash flow categories', () => {
    expect(getMonthNameId(1)).toBe('Januari');
    expect(getMonthNameId(12)).toBe('Desember');
    expect(getMonthNameId(13)).toBe('Bulan 13');

    expect(isOpeningCashFlowCategory('SALDO_AWAL_SIMPANAN')).toBe(true);
    expect(isOpeningCashFlowCategory('saldo_awal_kas')).toBe(true);
    expect(isOpeningCashFlowCategory('SETORAN_ANGGOTA')).toBe(false);
    expect(isOpeningCashFlowCategory(null)).toBe(false);
  });

  it('preserves RESIGNED_DEBT status, closingSisaKliring, and shuAccruedPayable across mappers and balance sheet', () => {
    expect(normalizeMemberSummaryStatus('RESIGNED_DEBT')).toBe('RESIGNED_DEBT');
    expect(normalizeMemberSummaryStatus('resigned')).toBe('RESIGNED');
    expect(normalizeMemberSummaryStatus('ACTIVE')).toBe('ACTIVE');

    expect(formatMonthlyMemberStatusLabel('RESIGNED_DEBT')).toBe('Keluar — Sisa Kliring');
    expect(formatMonthlyMemberStatusLabel('RESIGNED', 'ui')).toBe('Keluar (Kliring)');
    expect(formatMonthlyMemberStatusLabel('RESIGNED', 'pdf')).toBe('Keluar');

    const debtRowRec = mapMonthlyMemberSummaryRow({
      id: 'mms-debt-1',
      fiscal_year: 2026,
      period_month: 11,
      member_id: 'm-debt-1',
      member_nrp: '00099901',
      member_name: 'Eks Anggota Hutang',
      member_status: 'RESIGNED_DEBT',
      closing_loan: 750_000,
      closing_sisa_kliring: 750_000,
    });
    expect(debtRowRec.member_status).toBe('RESIGNED_DEBT');
    expect(debtRowRec.closing_sisa_kliring).toBe(750_000);
    expect(debtRowRec.closing_total_receivables).toBe(750_000);

    const domainDebtRow = toMonthlyMemberSummaryRow(debtRowRec);
    expect(domainDebtRow.memberStatus).toBe('RESIGNED_DEBT');
    expect(domainDebtRow.closingSisaKliring).toBe(750_000);
    expect(resolveDisplayLoanTypes(domainDebtRow)).toEqual([
      {
        typeId: null,
        typeCode: 'SISA_KLIRING',
        typeName: 'Sisa Kliring',
        remaining: 750_000,
      },
    ]);

    const balanceWithShuPayable = computeMonthlyBalanceSheet({
      closingCashBalance: 10_000_000,
      totalLoanReceivable: 750_000,
      totalStoreCreditReceivable: 0,
      totalFailedDebitReceivable: 0,
      inventoryValuation: 2_000_000,
      totalSavingsBalance: 5_000_000,
      unpaidSupplierDebt: 250_000,
      shuAccruedPayable: 400_000,
      ytdNetShu: 1_100_000,
    });
    expect(balanceWithShuPayable.shuAccruedPayable).toBe(400_000);
    expect(balanceWithShuPayable.totalLiabilities).toBe(5_650_000);
    expect(balanceWithShuPayable.totalAssets).toBe(12_750_000);
    expect(balanceWithShuPayable.totalPassiva).toBe(12_750_000);
    expect(balanceWithShuPayable.isBalanced).toBe(true);

    const archivedSnap = buildSnapshotFromClosingRecord(
      {
        id: 'mc-2026-11',
        fiscal_year: 2026,
        period_month: 11,
        cutoff_date: '2026-11-30',
        opening_cash_balance: 8_000_000,
        monthly_cash_in: 3_000_000,
        monthly_cash_out: 1_000_000,
        closing_cash_balance: 10_000_000,
        total_savings_balance: 5_000_000,
        savings_pokok: 1_000_000,
        savings_wajib: 2_500_000,
        savings_belanja: 1_000_000,
        savings_lebaran: 500_000,
        active_loan_count: 1,
        total_loan_receivable: 750_000,
        total_store_credit_receivable: 0,
        inventory_valuation: 2_000_000,
        unpaid_supplier_debt: 250_000,
        shu_accrued_payable: 400_000,
        monthly_revenue: 0,
        monthly_cogs: 0,
        monthly_financing_margin: 0,
        monthly_opex: 0,
        monthly_net_shu: 0,
        ytd_net_shu: 1_100_000,
        minutes_number: null,
        meeting_date: null,
        attendees: null,
        evaluation_notes: null,
        approved_by: null,
        approved_at: '2026-11-30T00:00:00Z',
        updated_at: '2026-11-30T00:00:00Z',
      },
      [domainDebtRow]
    );
    expect(archivedSnap.shuAccruedPayable).toBe(400_000);
    expect(archivedSnap.totalSisaKliringReceivable).toBe(750_000);
    expect(archivedSnap.totalLiabilities).toBe(5_650_000);
    expect(archivedSnap.totalPassiva).toBe(archivedSnap.totalAssets);
  });
});

describe('monthlyClosingService — Cloudflare D1 API Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calculateMonthlySnapshot fetches preview snapshot from /api/monthly-closing/preview', async () => {
    const expectedSnapshot = makeSnapshot({
      rollForwardSource: { fiscalYear: 2026, periodMonth: 10, mode: 'roll_forward' },
      memberSummaries: [
        {
          memberId: 'm-1',
          memberNrp: '001',
          memberName: 'Anggota Satu',
          memberStatus: 'ACTIVE',
          openingPokok: 100000,
          inPokok: 0,
          outPokok: 0,
          closingPokok: 100000,
          openingWajib: 200000,
          inWajib: 50000,
          outWajib: 0,
          closingWajib: 250000,
          openingBelanja: 0,
          inBelanja: 250000,
          outBelanja: 0,
          closingBelanja: 250000,
          openingLebaran: 0,
          inLebaran: 400000,
          outLebaran: 0,
          closingLebaran: 400000,
          closingSavingsTotal: 1000000,
          openingLoan: 1700000,
          newLoan: 0,
          paidLoan: 300000,
          closingLoan: 1400000,
          openingStoreCredit: 0,
          newStoreCredit: 400000,
          paidStoreCredit: 100000,
          closingStoreCredit: 300000,
          monthlyShopping: 1400000,
          ytdShopping: 1900000,
          monthlyLoanMargin: 50000,
          ytdLoanMargin: 90000,
        },
      ],
    });

    vi.mocked(apiFetch).mockResolvedValueOnce({ snapshot: expectedSnapshot });

    const snap = await calculateMonthlySnapshot(2026, 11);

    expect(apiFetch).toHaveBeenCalledWith('/api/monthly-closing/preview?year=2026&month=11');
    expect(snap).toEqual(expectedSnapshot);
    expect(snap.rollForwardSource?.mode).toBe('roll_forward');
  });

  it('saveMonthlyClosing posts to /api/monthly-closing/save, maps stored/fallback balance fields, and forwards options', async () => {
    const snapshot = makeSnapshot();
    vi.mocked(apiFetch).mockResolvedValueOnce({
      closing: {
        id: 'mc-2026-11',
        fiscal_year: 2026,
        period_month: 11,
        cutoff_date: '2026-11-30',
        opening_cash_balance: 5300000,
        monthly_cash_in: 1000000,
        monthly_cash_out: 150000,
        closing_cash_balance: 6150000,
        total_savings_balance: 1000000,
        savings_pokok: 100000,
        savings_wajib: 250000,
        savings_belanja: 250000,
        savings_lebaran: 400000,
        active_loan_count: 1,
        total_loan_receivable: 1400000,
        total_store_credit_receivable: 300000,
        total_failed_debit_receivable: 0,
        inventory_valuation: 1500000,
        unpaid_supplier_debt: 0,
        monthly_revenue: 1400000,
        monthly_cogs: 750000,
        monthly_financing_margin: 50000,
        monthly_opname_impact: 20000,
        monthly_opex: 150000,
        monthly_net_shu: 570000,
        ytd_revenue: 1900000,
        ytd_cogs: 1050000,
        ytd_financing_margin: 90000,
        ytd_opname_impact: 20000,
        ytd_opex: 350000,
        ytd_net_shu: 610000,
        minutes_number: 'BA-EVAL/2026/11',
        meeting_date: '2026-11-30',
        attendees: 'Ketua, Bendahara, Pengawas',
        evaluation_notes: 'Kas brankas sesuai fisik.',
      },
    });

    const saved = await saveMonthlyClosing(
      {
        snapshot,
        minutesNumber: 'BA-EVAL/2026/11',
        meetingDate: '2026-11-30',
        attendees: 'Ketua, Bendahara, Pengawas',
        evaluationNotes: 'Kas brankas sesuai fisik.',
      },
      { skipCascade: true }
    );

    expect(apiFetch).toHaveBeenCalledWith('/api/monthly-closing/save', {
      method: 'POST',
      body: JSON.stringify({
        year: 2026,
        month: 11,
        fiscalYear: 2026,
        periodMonth: 11,
        snapshot,
        minutesNumber: 'BA-EVAL/2026/11',
        meetingDate: '2026-11-30',
        attendees: 'Ketua, Bendahara, Pengawas',
        evaluationNotes: 'Kas brankas sesuai fisik.',
        skipCascade: true,
      }),
    });
    expect(saved.id).toBe('mc-2026-11');
    expect(saved.minutes_number).toBe('BA-EVAL/2026/11');
    // Fallback balance computed cleanly when response omits stored balance totals
    expect(saved.total_assets).toBe(9350000);
    expect(saved.total_liabilities).toBe(1000000);
    expect(saved.total_passiva).toBe(9350000);
  });

  it('saveMonthlyClosing surfaces exact Indonesian validation errors from D1 endpoint', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(
      new Error('Harap sahkan Rekap Akhir Bulan Februari terlebih dahulu agar estafet saldo awal berurutan.')
    );

    await expect(
      saveMonthlyClosing({ snapshot: makeSnapshot({ periodMonth: 3 }) })
    ).rejects.toThrow(
      'Harap sahkan Rekap Akhir Bulan Februari terlebih dahulu agar estafet saldo awal berurutan.'
    );
  });

  it('getMonthlyClosingsByYear fetches and sorts closings ascending by period_month with defensive error fallback', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      closings: [
        { id: 'c-11', fiscal_year: 2026, period_month: 11, closing_cash_balance: 6150000 },
        { id: 'c-10', fiscal_year: 2026, period_month: 10, closing_cash_balance: 5300000 },
      ],
    });

    const rows = await getMonthlyClosingsByYear(2026);
    expect(apiFetch).toHaveBeenCalledWith('/api/monthly-closing?year=2026');
    expect(rows.map((r) => r.period_month)).toEqual([10, 11]);

    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Server error'));
    expect(await getMonthlyClosingsByYear(2026)).toEqual([]);
  });

  it('getMonthlyMemberSummaries fetches member summaries, sorts numerically by member_nrp, and falls back to [] on failure', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      memberSummaries: [
        { id: 'mms-2', fiscal_year: 2026, period_month: 12, member_id: 'm-2', member_nrp: '10', member_name: 'Sepuluh', member_status: 'ACTIVE' },
        { id: 'mms-1', fiscal_year: 2026, period_month: 12, member_id: 'm-1', member_nrp: '2', member_name: 'Dua', member_status: 'ACTIVE' },
      ],
    });

    const list = await getMonthlyMemberSummaries(2026, 12);
    expect(apiFetch).toHaveBeenCalledWith('/api/monthly-closing?year=2026&month=12');
    expect(list.map((m) => m.member_nrp)).toEqual(['2', '10']);

    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));
    expect(await getMonthlyMemberSummaries(2026, 12)).toEqual([]);
  });
});
