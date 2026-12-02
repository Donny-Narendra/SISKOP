import { describe, it, expect } from 'vitest';
import type ExcelJSType from 'exceljs';
import {
  exportMonthlyClosingExcel,
  MEMBER_SUMMARY_EXCEL_HEADERS,
  MONTHLY_CLOSING_SHEET_MEMBERS,
  MONTHLY_CLOSING_SHEET_SUMMARY,
} from './monthlyClosingExcelExporter';
import type {
  MonthlyClosingRecord,
  MonthlyClosingSnapshot,
  MonthlyMemberSummaryRow,
} from '../services/monthlyClosingService';

function makeMemberRow(
  overrides: Partial<MonthlyMemberSummaryRow>
): MonthlyMemberSummaryRow {
  return {
    memberId: 'mem-1',
    memberNrp: '11223344',
    memberName: 'Budi Santoso',
    memberStatus: 'ACTIVE',
    openingPokok: 100000,
    inPokok: 0,
    outPokok: 0,
    closingPokok: 100000,
    openingWajib: 500000,
    inWajib: 50000,
    outWajib: 0,
    closingWajib: 550000,
    openingBelanja: 200000,
    inBelanja: 25000,
    outBelanja: 0,
    closingBelanja: 225000,
    openingLebaran: 300000,
    inLebaran: 50000,
    outLebaran: 0,
    closingLebaran: 350000,
    closingSavingsTotal: 1225000,
    openingLoan: 2000000,
    newLoan: 0,
    paidLoan: 250000,
    closingLoan: 1750000,
    openingStoreCredit: 150000,
    newStoreCredit: 50000,
    paidStoreCredit: 100000,
    closingStoreCredit: 100000,
    monthlyShopping: 250000,
    ytdShopping: 1850000,
    monthlyLoanMargin: 45000,
    ytdLoanMargin: 420000,
    ...overrides,
  };
}

function makeFixture(): {
  snapshot: MonthlyClosingSnapshot;
  members: MonthlyMemberSummaryRow[];
  record: MonthlyClosingRecord;
} {
  const m1 = makeMemberRow({
    memberId: 'mem-1',
    memberNrp: '81010001',
    memberName: 'Budi Santoso',
    memberStatus: 'ACTIVE',
    closingPokok: 100000,
    closingWajib: 550000,
    closingBelanja: 225000,
    closingLebaran: 350000,
    closingSavingsTotal: 1225000,
    closingLoan: 1750000,
    closingStoreCredit: 100000,
    ytdShopping: 1850000,
    ytdLoanMargin: 420000,
  });

  const m2 = makeMemberRow({
    memberId: 'mem-2',
    memberNrp: '82020002',
    memberName: 'Siti Aminah',
    memberStatus: 'ACTIVE',
    closingPokok: 100000,
    closingWajib: 700000,
    closingBelanja: 175000,
    closingLebaran: 400000,
    closingSavingsTotal: 1375000,
    closingLoan: 2250000,
    closingStoreCredit: 250000,
    ytdShopping: 950000,
    ytdLoanMargin: 310000,
  });

  const m3Resigned = makeMemberRow({
    memberId: 'mem-3',
    memberNrp: '83030003',
    memberName: 'Andi Purnomo',
    memberStatus: 'RESIGNED',
    closingPokok: 0,
    closingWajib: 0,
    closingBelanja: 0,
    closingLebaran: 0,
    closingSavingsTotal: 0,
    closingLoan: 0,
    closingStoreCredit: 0,
    ytdShopping: 400000,
    ytdLoanMargin: 85000,
  });

  const members = [m1, m2, m3Resigned];

  const snapshot: MonthlyClosingSnapshot = {
    fiscalYear: 2026,
    periodMonth: 11,
    cutoffDate: '2026-11-30',
    openingCashBalance: 12500000,
    monthlyCashIn: 4800000,
    monthlyCashOut: 2100000,
    closingCashBalance: 15200000,
    totalSavingsBalance: 2600000,
    savingsPokok: 200000,
    savingsWajib: 1250000,
    savingsBelanja: 400000,
    savingsLebaran: 750000,
    activeLoanCount: 2,
    totalLoanReceivable: 4000000,
    totalStoreCreditReceivable: 350000,
    inventoryValuation: 8750000,
    monthlyRevenue: 5400000,
    monthlyCogs: 4200000,
    monthlyGrossProfit: 1200000,
    monthlyFinancingMargin: 195000,
    monthlyOpnameImpact: -25000,
    monthlyOpex: 320000,
    monthlyNetShu: 1050000,
    ytdRevenue: 52000000,
    ytdCogs: 40500000,
    ytdGrossProfit: 11500000,
    ytdFinancingMargin: 1850000,
    ytdOpnameImpact: 75000,
    ytdOpex: 3100000,
    ytdNetShu: 10325000,
    memberSummaries: members,
  };

  const record: MonthlyClosingRecord = {
    id: 'mc-2026-11',
    fiscal_year: 2026,
    period_month: 11,
    cutoff_date: '2026-11-30',
    opening_cash_balance: snapshot.openingCashBalance,
    monthly_cash_in: snapshot.monthlyCashIn,
    monthly_cash_out: snapshot.monthlyCashOut,
    closing_cash_balance: snapshot.closingCashBalance,
    total_savings_balance: snapshot.totalSavingsBalance,
    savings_pokok: snapshot.savingsPokok,
    savings_wajib: snapshot.savingsWajib,
    savings_belanja: snapshot.savingsBelanja,
    savings_lebaran: snapshot.savingsLebaran,
    active_loan_count: snapshot.activeLoanCount,
    total_loan_receivable: snapshot.totalLoanReceivable,
    total_store_credit_receivable: snapshot.totalStoreCreditReceivable,
    inventory_valuation: snapshot.inventoryValuation,
    monthly_revenue: snapshot.monthlyRevenue,
    monthly_cogs: snapshot.monthlyCogs,
    monthly_financing_margin: snapshot.monthlyFinancingMargin,
    monthly_opname_impact: snapshot.monthlyOpnameImpact,
    monthly_opex: snapshot.monthlyOpex,
    monthly_net_shu: snapshot.monthlyNetShu,
    ytd_revenue: snapshot.ytdRevenue,
    ytd_cogs: snapshot.ytdCogs,
    ytd_financing_margin: snapshot.ytdFinancingMargin,
    ytd_opname_impact: snapshot.ytdOpnameImpact,
    ytd_opex: snapshot.ytdOpex,
    ytd_net_shu: snapshot.ytdNetShu,
    minutes_number: 'BA/11/2026',
    meeting_date: '2026-11-30',
    attendees: 'Ketua, Bendahara, Pengawas',
    evaluation_notes: 'Saldo kas brankas dan piutang sudah klop 100%.',
    approved_by: 'admin-1',
    approved_at: '2026-11-30T17:00:00Z',
    updated_at: '2026-11-30T17:00:00Z',
  };

  return { snapshot, members, record };
}

function findRowByFirstCell(
  ws: ExcelJSType.Worksheet,
  text: string
): ExcelJSType.Row | undefined {
  let matched: ExcelJSType.Row | undefined;
  ws.eachRow((row) => {
    if (String(row.getCell(1).value ?? '').trim() === text.trim()) {
      matched = row;
    }
  });
  return matched;
}

describe('monthlyClosingExcelExporter', () => {
  it('generates exactly two worksheets with expected names and valid xlsx buffer', async () => {
    const { snapshot, members, record } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      record,
      memberSummaries: members,
      profile: {
        nama_koperasi: 'KOPERASI PRIMKOPPOL TEST',
        alamat: 'Jl. Merdeka No. 1',
        telepon: '0354-112233',
      },
      autoSave: false,
    });

    expect(wb.worksheets.map((s) => s.name)).toEqual([
      MONTHLY_CLOSING_SHEET_SUMMARY,
      MONTHLY_CLOSING_SHEET_MEMBERS,
    ]);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      'Ringkasan Neraca & SHU',
      'Rincian Per Anggota',
    ]);

    const buffer = await wb.xlsx.writeBuffer();
    expect(buffer.byteLength).toBeGreaterThan(1000);
  });

  it('populates Sheet 1 with period metadata, balance sheet items, YTD performance, and formatted currency cells', async () => {
    const { snapshot, members, record } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      record,
      memberSummaries: members,
      profile: {
        nama_koperasi: 'PRIMKOPPOL RESORT NGAWI',
      },
      autoSave: false,
    });

    const ws1 = wb.getWorksheet('Ringkasan Neraca & SHU')!;
    expect(ws1).toBeDefined();

    const periodeRow = findRowByFirstCell(ws1, 'Periode');
    expect(periodeRow).toBeDefined();
    expect(periodeRow!.getCell(2).value).toBe('November 2026');

    const statusRow = findRowByFirstCell(ws1, 'Status');
    expect(statusRow!.getCell(2).value).toBe('DISAHKAN (SOFT ARCHIVE)');

    const baRow = findRowByFirstCell(ws1, 'Nomor BA');
    expect(baRow!.getCell(2).value).toBe('BA/11/2026');

    const closingCashRow = findRowByFirstCell(ws1, 'Saldo Kas Akhir Brankas');
    expect(closingCashRow).toBeDefined();
    expect(closingCashRow!.getCell(3).value).toBe(snapshot.closingCashBalance);
    expect(closingCashRow!.getCell(3).numFmt).toBe('#,##0');

    const totalSavingsRow = findRowByFirstCell(ws1, 'Total Simpanan Anggota');
    expect(totalSavingsRow).toBeDefined();
    expect(totalSavingsRow!.getCell(3).value).toBe(snapshot.totalSavingsBalance);
    expect(totalSavingsRow!.getCell(3).numFmt).toBe('#,##0');

    const loanRow = findRowByFirstCell(
      ws1,
      `Sisa Piutang Pinjaman (${snapshot.activeLoanCount} berkas)`
    );
    expect(loanRow).toBeDefined();
    expect(loanRow!.getCell(3).value).toBe(snapshot.totalLoanReceivable);

    const storeCreditRow = findRowByFirstCell(ws1, 'Sisa Piutang Bon Toko');
    expect(storeCreditRow!.getCell(3).value).toBe(
      snapshot.totalStoreCreditReceivable
    );

    const opnameRow = findRowByFirstCell(ws1, 'Koreksi Stock Opname');
    expect(opnameRow).toBeDefined();
    expect(opnameRow!.getCell(2).value).toBe(snapshot.monthlyOpnameImpact);
    expect(opnameRow!.getCell(3).value).toBe(snapshot.ytdOpnameImpact);

    const shuRow = findRowByFirstCell(ws1, 'SHU / Laba Bersih Sementara');
    expect(shuRow).toBeDefined();
    expect(shuRow!.getCell(2).value).toBe(snapshot.monthlyNetShu);
    expect(shuRow!.getCell(2).numFmt).toBe('#,##0');
    expect(shuRow!.getCell(3).value).toBe(snapshot.ytdNetShu);
    expect(shuRow!.getCell(3).numFmt).toBe('#,##0');

    const totalAssetsRow = findRowByFirstCell(ws1, 'TOTAL AKTIVA (Harta Lancar)');
    const modalAwalRow = findRowByFirstCell(ws1, 'Modal Awal & Cadangan Koperasi');
    const totalPassivaRow = findRowByFirstCell(ws1, 'TOTAL PASSIVA (Kewajiban + Ekuitas)');
    const balanceStatusRow = findRowByFirstCell(ws1, 'Status Neraca Akhir Bulan');
    const expectedAssets =
      snapshot.closingCashBalance +
      snapshot.totalLoanReceivable +
      snapshot.totalStoreCreditReceivable +
      snapshot.inventoryValuation;
    expect(totalAssetsRow?.getCell(3).value).toBe(expectedAssets);
    expect(modalAwalRow?.getCell(3).value).toBe(
      expectedAssets - snapshot.totalSavingsBalance - snapshot.ytdNetShu
    );
    expect(totalPassivaRow?.getCell(3).value).toBe(expectedAssets);
    expect(balanceStatusRow?.getCell(3).value).toBe('BALANCE 100%');

    const notesRow = findRowByFirstCell(
      ws1,
      'Saldo kas brankas dan piutang sudah klop 100%.'
    );
    expect(notesRow).toBeDefined();
  });

  it('populates Sheet 2 with frozen header, 13 columns, status labels, currency numFmt, and exact TOTAL SELURUH ANGGOTA reconciliation', async () => {
    const { snapshot, members } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      memberSummaries: members,
      autoSave: false,
    });

    const ws2 = wb.getWorksheet('Rincian Per Anggota')!;
    expect(ws2).toBeDefined();

    // Freeze pane check
    expect(ws2.views.length).toBeGreaterThanOrEqual(1);
    const frozenView = ws2.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozenView.state).toBe('frozen');
    expect(frozenView.ySplit).toBeGreaterThanOrEqual(1);
    const headerRowIdx = frozenView.ySplit!;

    // 13 header columns check
    const headerValues = (ws2.getRow(headerRowIdx).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...MEMBER_SUMMARY_EXCEL_HEADERS]);
    expect(headerValues).toHaveLength(13);

    // Member rows: ACTIVE vs RESIGNED
    const rowBudi = ws2.getRow(headerRowIdx + 1);
    expect(rowBudi.getCell(1).value).toBe(1);
    expect(rowBudi.getCell(2).value).toBe('81010001');
    expect(rowBudi.getCell(3).value).toBe('Budi Santoso');
    expect(rowBudi.getCell(4).value).toBe('Aktif');
    expect(rowBudi.getCell(5).numFmt).toBe('#,##0');
    expect(rowBudi.getCell(9).numFmt).toBe('#,##0');
    expect(rowBudi.getCell(13).numFmt).toBe('#,##0');

    const rowAndi = ws2.getRow(headerRowIdx + 3);
    expect(rowAndi.getCell(3).value).toBe('Andi Purnomo');
    expect(rowAndi.getCell(4).value).toBe('Keluar / Kliring');
    expect(rowAndi.getCell(9).value).toBe(0);

    // TOTAL SELURUH ANGGOTA reconciliation with Sheet 1 / snapshot
    const totalRow = findRowByFirstCell(ws2, 'TOTAL SELURUH ANGGOTA');
    expect(totalRow).toBeDefined();
    expect(totalRow!.getCell(5).value).toBe(snapshot.savingsPokok);
    expect(totalRow!.getCell(6).value).toBe(snapshot.savingsWajib);
    expect(totalRow!.getCell(7).value).toBe(snapshot.savingsBelanja);
    expect(totalRow!.getCell(8).value).toBe(snapshot.savingsLebaran);
    expect(totalRow!.getCell(9).value).toBe(snapshot.totalSavingsBalance);
    expect(totalRow!.getCell(10).value).toBe(snapshot.totalLoanReceivable);
    expect(totalRow!.getCell(11).value).toBe(
      snapshot.totalStoreCreditReceivable
    );
    expect(totalRow!.getCell(12).value).toBe(1850000 + 950000 + 400000);
    expect(totalRow!.getCell(13).value).toBe(420000 + 310000 + 85000);

    for (let col = 5; col <= 13; col++) {
      expect(totalRow!.getCell(col).numFmt).toBe('#,##0');
    }
    expect(totalRow!.font?.bold).toBe(true);
    expect(
      (totalRow!.getCell(1).fill as ExcelJSType.FillPattern)?.fgColor?.argb
    ).toBe('FFF1F5F9');
  });

  it('handles empty memberSummaries = [] gracefully with header and zeroed TOTAL SELURUH ANGGOTA row', async () => {
    const { snapshot } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      memberSummaries: [],
      autoSave: false,
    });

    const ws2 = wb.getWorksheet('Rincian Per Anggota')!;
    expect(ws2).toBeDefined();
    const frozenView = ws2.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozenView.state).toBe('frozen');

    const headerRowIdx = frozenView.ySplit!;
    const headerValues = (ws2.getRow(headerRowIdx).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...MEMBER_SUMMARY_EXCEL_HEADERS]);

    const totalRow = findRowByFirstCell(ws2, 'TOTAL SELURUH ANGGOTA');
    expect(totalRow).toBeDefined();
    expect(totalRow!.number).toBe(headerRowIdx + 1);

    for (let col = 5; col <= 13; col++) {
      expect(totalRow!.getCell(col).value).toBe(0);
      expect(totalRow!.getCell(col).numFmt).toBe('#,##0');
    }
  });

  it('falls back to snapshot.memberSummaries, marks draft status without record, and safely guards autoSave in non-browser Node runtime', async () => {
    const { snapshot } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
    });

    const ws1 = wb.getWorksheet('Ringkasan Neraca & SHU')!;
    const statusRow = findRowByFirstCell(ws1, 'Status');
    expect(statusRow!.getCell(2).value).toBe('DRAFT PRATINJAU');

    const ws2 = wb.getWorksheet('Rincian Per Anggota')!;
    const totalRow = findRowByFirstCell(ws2, 'TOTAL SELURUH ANGGOTA');
    expect(totalRow).toBeDefined();
    expect(totalRow!.getCell(9).value).toBe(snapshot.totalSavingsBalance);
  });
});
