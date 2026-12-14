import { describe, it, expect } from 'vitest';
import type ExcelJSType from 'exceljs';
import {
  exportMonthlyClosingExcel,
  MONTHLY_CLOSING_SHEET_RECEIVABLES,
  MONTHLY_CLOSING_SHEET_SAVINGS,
  MONTHLY_CLOSING_SHEET_SUMMARY,
  RECEIVABLES_SUMMARY_EXCEL_HEADERS,
  SAVINGS_SUMMARY_EXCEL_HEADERS,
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
    satker: 'SATRESKRIM',
    nomorReferensi: 'REF-001',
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
    openingFailedDebit: 0,
    newFailedDebit: 0,
    paidFailedDebit: 0,
    closingFailedDebit: 0,
    closingTotalReceivables: 1850000,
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
  // Member 1: both savings and receivables (with activeLoanTypes + failedDebit)
  const m1 = makeMemberRow({
    memberId: 'mem-1',
    memberNrp: '81010001',
    memberName: 'Budi Santoso',
    satker: 'PITU',
    nomorReferensi: 'REF-001',
    memberStatus: 'ACTIVE',
    closingPokok: 100000,
    closingWajib: 550000,
    closingBelanja: 225000,
    closingLebaran: 350000,
    closingSavingsTotal: 1225000,
    closingLoan: 1750000,
    activeLoanTypes: [
      { typeName: 'Reguler', remaining: 1250000 },
      { typeName: 'Khusus', remaining: 500000 },
    ],
    closingStoreCredit: 100000,
    closingFailedDebit: 50000,
    closingTotalReceivables: 1900000,
    ytdShopping: 1850000,
    ytdLoanMargin: 420000,
  });

  // Member 2: savings only (0 receivables) & null satker/noRef to test '-' fallback
  const m2SavingsOnly = makeMemberRow({
    memberId: 'mem-2',
    memberNrp: '82020002',
    memberName: 'Siti Aminah',
    satker: null,
    nomorReferensi: null,
    memberStatus: 'ACTIVE',
    closingPokok: 100000,
    closingWajib: 700000,
    closingBelanja: 175000,
    closingLebaran: 400000,
    closingSavingsTotal: 1375000,
    closingLoan: 0,
    activeLoanTypes: [],
    closingStoreCredit: 0,
    closingFailedDebit: 0,
    closingTotalReceivables: 0,
    ytdShopping: 950000,
    ytdLoanMargin: 0,
  });

  // Member 3: receivables/failed-debit only (0 savings, RESIGNED status)
  const m3FailedDebitOnly = makeMemberRow({
    memberId: 'mem-3',
    memberNrp: '83030003',
    memberName: 'Joko Susilo',
    satker: 'NGAWI',
    nomorReferensi: 'REF-003',
    memberStatus: 'RESIGNED',
    closingPokok: 0,
    closingWajib: 0,
    closingBelanja: 0,
    closingLebaran: 0,
    closingSavingsTotal: 0,
    closingLoan: 0,
    activeLoanTypes: [],
    closingStoreCredit: 250000,
    closingFailedDebit: 125000,
    closingTotalReceivables: 375000,
    ytdShopping: 500000,
    ytdLoanMargin: 0,
  });

  // Member 4: zero savings & zero receivables (excluded from both Sheet 2 and Sheet 3)
  const m4ZeroResigned = makeMemberRow({
    memberId: 'mem-4',
    memberNrp: '84040004',
    memberName: 'Andi Purnomo',
    satker: 'WALIKUKUN',
    nomorReferensi: 'REF-004',
    memberStatus: 'RESIGNED',
    closingPokok: 0,
    closingWajib: 0,
    closingBelanja: 0,
    closingLebaran: 0,
    closingSavingsTotal: 0,
    closingLoan: 0,
    activeLoanTypes: [],
    closingStoreCredit: 0,
    closingFailedDebit: 0,
    closingTotalReceivables: 0,
    ytdShopping: 400000,
    ytdLoanMargin: 85000,
  });

  const members = [m1, m2SavingsOnly, m3FailedDebitOnly, m4ZeroResigned];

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
    activeLoanCount: 1,
    totalLoanReceivable: 1750000,
    totalStoreCreditReceivable: 350000,
    totalFailedDebitReceivable: 175000,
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
    total_failed_debit_receivable: snapshot.totalFailedDebitReceivable,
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
  it('generates exactly three worksheets with Excel-safe names (<= 31 chars) and valid xlsx buffer', async () => {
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

    const sheetNames = wb.worksheets.map((s) => s.name);
    expect(sheetNames).toEqual([
      MONTHLY_CLOSING_SHEET_SUMMARY,
      MONTHLY_CLOSING_SHEET_SAVINGS,
      MONTHLY_CLOSING_SHEET_RECEIVABLES,
    ]);
    expect(sheetNames).toEqual([
      'Ringkasan Neraca & SHU',
      'Posisi Simpanan Anggota',
      'Pinjaman, Bon & Gagal Debet',
    ]);
    for (const name of sheetNames) {
      expect(name.length).toBeLessThanOrEqual(31);
    }

    const buffer = await wb.xlsx.writeBuffer();
    expect(buffer.byteLength).toBeGreaterThan(1000);
  });

  it('populates Sheet 1 with period metadata, balance sheet items including failed debit, YTD performance, and formatted currency cells', async () => {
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

    const ws1 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SUMMARY)!;
    expect(ws1).toBeDefined();

    const periodeRow = findRowByFirstCell(ws1, 'Periode');
    expect(periodeRow).toBeDefined();
    expect(periodeRow!.getCell(2).value).toBe('November 2026');

    const statusRow = findRowByFirstCell(ws1, 'Status');
    expect(statusRow!.getCell(2).value).toBe('DISAHKAN (SOFT ARCHIVE)');

    const baRow = findRowByFirstCell(ws1, 'Nomor BA');
    expect(baRow!.getCell(2).value).toBe('BA/11/2026');

    const closingCashRow = findRowByFirstCell(ws1, 'Saldo Kas Akhir Brankas');
    expect(closingCashRow!.getCell(3).value).toBe(snapshot.closingCashBalance);
    expect(closingCashRow!.getCell(3).numFmt).toBe('#,##0');

    const totalSavingsRow = findRowByFirstCell(ws1, 'Total Simpanan Anggota');
    expect(totalSavingsRow!.getCell(3).value).toBe(snapshot.totalSavingsBalance);
    expect(totalSavingsRow!.getCell(3).numFmt).toBe('#,##0');

    const loanRow = findRowByFirstCell(
      ws1,
      `Sisa Piutang Pinjaman (${snapshot.activeLoanCount} berkas)`
    );
    expect(loanRow!.getCell(3).value).toBe(snapshot.totalLoanReceivable);

    const storeCreditRow = findRowByFirstCell(ws1, 'Sisa Piutang Bon Toko');
    expect(storeCreditRow!.getCell(3).value).toBe(
      snapshot.totalStoreCreditReceivable
    );

    const failedDebitRow = findRowByFirstCell(
      ws1,
      'Sisa Piutang Gagal Debet (Talangan)'
    );
    expect(failedDebitRow!.getCell(3).value).toBe(
      snapshot.totalFailedDebitReceivable
    );

    const opnameRow = findRowByFirstCell(ws1, 'Koreksi Stock Opname');
    expect(opnameRow!.getCell(2).value).toBe(snapshot.monthlyOpnameImpact);
    expect(opnameRow!.getCell(3).value).toBe(snapshot.ytdOpnameImpact);

    const shuRow = findRowByFirstCell(ws1, 'SHU / Laba Bersih Sementara');
    expect(shuRow!.getCell(2).value).toBe(snapshot.monthlyNetShu);
    expect(shuRow!.getCell(2).numFmt).toBe('#,##0');
    expect(shuRow!.getCell(3).value).toBe(snapshot.ytdNetShu);
    expect(shuRow!.getCell(3).numFmt).toBe('#,##0');

    const totalAssetsRow = findRowByFirstCell(ws1, 'TOTAL AKTIVA (Harta Lancar)');
    const modalAwalRow = findRowByFirstCell(ws1, 'Modal Awal & Cadangan Koperasi');
    const totalPassivaRow = findRowByFirstCell(
      ws1,
      'TOTAL PASSIVA (Kewajiban + Ekuitas)'
    );
    const balanceStatusRow = findRowByFirstCell(ws1, 'Status Neraca Akhir Bulan');
    const expectedAssets =
      snapshot.closingCashBalance +
      snapshot.totalLoanReceivable +
      snapshot.totalStoreCreditReceivable +
      (snapshot.totalFailedDebitReceivable ?? 0) +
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

  it('populates Sheet 2 (Posisi Simpanan Anggota) with frozen header, 11 columns including Satker & No. Ref, Saldo > 0 filter, and SUM formulas reconciling with snapshot', async () => {
    const { snapshot, members } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      memberSummaries: members,
      autoSave: false,
    });

    const ws2 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SAVINGS)!;
    expect(ws2).toBeDefined();

    const frozenView = ws2.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozenView.state).toBe('frozen');
    expect(frozenView.ySplit).toBe(4);
    const headerRowIdx = frozenView.ySplit!;

    const headerValues = (ws2.getRow(headerRowIdx).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...SAVINGS_SUMMARY_EXCEL_HEADERS]);
    expect(headerValues).toHaveLength(11);

    // Only 2 members have closingSavingsTotal > 0 (m1 and m2SavingsOnly; m3 and m4 are excluded)
    const row1 = ws2.getRow(5);
    expect(row1.getCell(1).value).toBe(1);
    expect(row1.getCell(2).value).toBe('REF-001');
    expect(row1.getCell(3).value).toBe('81010001');
    expect(row1.getCell(4).value).toBe('Budi Santoso');
    expect(row1.getCell(5).value).toBe('PITU');
    expect(row1.getCell(6).value).toBe('Aktif');
    expect(row1.getCell(7).value).toBe(100000);
    expect(row1.getCell(11).value).toEqual({
      formula: 'SUM(G5:J5)',
      result: 1225000,
    });
    expect(row1.getCell(11).numFmt).toBe('#,##0');

    const row2 = ws2.getRow(6);
    expect(row2.getCell(2).value).toBe('-');
    expect(row2.getCell(4).value).toBe('Siti Aminah');
    expect(row2.getCell(5).value).toBe('-');
    expect(row2.getCell(11).value).toEqual({
      formula: 'SUM(G6:J6)',
      result: 1375000,
    });

    // Ensure m3 & m4 (0 savings) are NOT in Sheet 2
    expect(findRowByFirstCell(ws2, 'Joko Susilo')).toBeUndefined();
    expect(findRowByFirstCell(ws2, 'Andi Purnomo')).toBeUndefined();

    // TOTAL SIMPANAN row at row 7 with SUM(G5:G6) .. SUM(K5:K6)
    const totalRow = findRowByFirstCell(ws2, 'TOTAL SIMPANAN');
    expect(totalRow).toBeDefined();
    expect(totalRow!.number).toBe(7);
    expect(totalRow!.getCell(6).value).toBe('2 Angg.');
    expect(totalRow!.getCell(7).value).toEqual({
      formula: 'SUM(G5:G6)',
      result: snapshot.savingsPokok,
    });
    expect(totalRow!.getCell(8).value).toEqual({
      formula: 'SUM(H5:H6)',
      result: snapshot.savingsWajib,
    });
    expect(totalRow!.getCell(9).value).toEqual({
      formula: 'SUM(I5:I6)',
      result: snapshot.savingsBelanja,
    });
    expect(totalRow!.getCell(10).value).toEqual({
      formula: 'SUM(J5:J6)',
      result: snapshot.savingsLebaran,
    });
    expect(totalRow!.getCell(11).value).toEqual({
      formula: 'SUM(K5:K6)',
      result: snapshot.totalSavingsBalance,
    });

    for (let col = 7; col <= 11; col++) {
      expect(totalRow!.getCell(col).numFmt).toBe('#,##0');
    }
    expect(totalRow!.font?.bold).toBe(true);
    expect(
      (totalRow!.getCell(1).fill as ExcelJSType.FillPattern)?.fgColor?.argb
    ).toBe('FFECFDF5');
  });

  it('populates Sheet 3 (Pinjaman, Bon & Gagal Debet) with Satker, activeLoanTypes in col K, Saldo > 0 filter, and SUM formulas reconciling with snapshot', async () => {
    const { snapshot, members } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      memberSummaries: members,
      autoSave: false,
    });

    const ws3 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_RECEIVABLES)!;
    expect(ws3).toBeDefined();

    const frozenView = ws3.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozenView.state).toBe('frozen');
    expect(frozenView.ySplit).toBe(4);
    const headerRowIdx = frozenView.ySplit!;

    const headerValues = (ws3.getRow(headerRowIdx).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...RECEIVABLES_SUMMARY_EXCEL_HEADERS]);
    expect(headerValues).toHaveLength(11);

    // Only m1 and m3FailedDebitOnly have obligations > 0 (m2SavingsOnly and m4ZeroResigned excluded)
    const row1 = ws3.getRow(5);
    expect(row1.getCell(1).value).toBe(1);
    expect(row1.getCell(2).value).toBe('REF-001');
    expect(row1.getCell(3).value).toBe('81010001');
    expect(row1.getCell(4).value).toBe('Budi Santoso');
    expect(row1.getCell(5).value).toBe('PITU');
    expect(row1.getCell(6).value).toBe('Aktif');
    expect(row1.getCell(7).value).toBe(1750000);
    expect(row1.getCell(8).value).toBe(100000);
    expect(row1.getCell(9).value).toBe(50000);
    expect(row1.getCell(10).value).toEqual({
      formula: 'SUM(G5:I5)',
      result: 1900000,
    });
    expect(String(row1.getCell(11).value)).toContain('Reguler: Rp 1.250.000');
    expect(String(row1.getCell(11).value)).toContain('Khusus: Rp 500.000');

    const row2 = ws3.getRow(6);
    expect(row2.getCell(4).value).toBe('Joko Susilo');
    expect(row2.getCell(5).value).toBe('NGAWI');
    expect(row2.getCell(6).value).toBe('Keluar (Kliring)');
    expect(row2.getCell(7).value).toBe(0);
    expect(row2.getCell(8).value).toBe(250000);
    expect(row2.getCell(9).value).toBe(125000);
    expect(row2.getCell(10).value).toEqual({
      formula: 'SUM(G6:I6)',
      result: 375000,
    });
    expect(row2.getCell(11).value).toBe('-');

    // TOTAL KEWAJIBAN row at row 7 with SUM(G5:G6) .. SUM(J5:J6)
    const totalRow = findRowByFirstCell(ws3, 'TOTAL KEWAJIBAN');
    expect(totalRow).toBeDefined();
    expect(totalRow!.number).toBe(7);
    expect(totalRow!.getCell(6).value).toBe('2 Angg.');
    expect(totalRow!.getCell(7).value).toEqual({
      formula: 'SUM(G5:G6)',
      result: snapshot.totalLoanReceivable,
    });
    expect(totalRow!.getCell(8).value).toEqual({
      formula: 'SUM(H5:H6)',
      result: snapshot.totalStoreCreditReceivable,
    });
    expect(totalRow!.getCell(9).value).toEqual({
      formula: 'SUM(I5:I6)',
      result: snapshot.totalFailedDebitReceivable,
    });
    expect(totalRow!.getCell(10).value).toEqual({
      formula: 'SUM(J5:J6)',
      result:
        snapshot.totalLoanReceivable +
        snapshot.totalStoreCreditReceivable +
        (snapshot.totalFailedDebitReceivable ?? 0),
    });

    for (let col = 7; col <= 10; col++) {
      expect(totalRow!.getCell(col).numFmt).toBe('#,##0');
    }
    expect(totalRow!.font?.bold).toBe(true);
    expect(
      (totalRow!.getCell(1).fill as ExcelJSType.FillPattern)?.fgColor?.argb
    ).toBe('FFFEF3C7');
  });

  it('handles empty memberSummaries = [] gracefully with headers and zeroed total rows (no invalid SUM range) on Sheet 2 & Sheet 3', async () => {
    const { snapshot } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
      memberSummaries: [],
      autoSave: false,
    });

    const ws2 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SAVINGS)!;
    expect(ws2).toBeDefined();
    const frozen2 = ws2.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozen2.state).toBe('frozen');
    expect(frozen2.ySplit).toBe(4);
    expect((ws2.getRow(4).values as unknown[]).slice(1)).toEqual([
      ...SAVINGS_SUMMARY_EXCEL_HEADERS,
    ]);

    const totalSavingsRow = findRowByFirstCell(ws2, 'TOTAL SIMPANAN');
    expect(totalSavingsRow).toBeDefined();
    expect(totalSavingsRow!.number).toBe(5);
    expect(totalSavingsRow!.getCell(6).value).toBe('0 Angg.');
    for (let col = 7; col <= 11; col++) {
      expect(totalSavingsRow!.getCell(col).value).toBe(0);
      expect(totalSavingsRow!.getCell(col).numFmt).toBe('#,##0');
    }

    const ws3 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_RECEIVABLES)!;
    expect(ws3).toBeDefined();
    const frozen3 = ws3.views[0] as Partial<ExcelJSType.WorksheetViewFrozen>;
    expect(frozen3.state).toBe('frozen');
    expect(frozen3.ySplit).toBe(4);
    expect((ws3.getRow(4).values as unknown[]).slice(1)).toEqual([
      ...RECEIVABLES_SUMMARY_EXCEL_HEADERS,
    ]);

    const totalReceivablesRow = findRowByFirstCell(ws3, 'TOTAL KEWAJIBAN');
    expect(totalReceivablesRow).toBeDefined();
    expect(totalReceivablesRow!.number).toBe(5);
    expect(totalReceivablesRow!.getCell(6).value).toBe('0 Angg.');
    for (let col = 7; col <= 10; col++) {
      expect(totalReceivablesRow!.getCell(col).value).toBe(0);
      expect(totalReceivablesRow!.getCell(col).numFmt).toBe('#,##0');
    }
  });

  it('falls back to snapshot.memberSummaries, marks draft status without record, and safely guards autoSave in non-browser Node runtime', async () => {
    const { snapshot } = makeFixture();

    const wb = await exportMonthlyClosingExcel({
      snapshot,
    });

    const ws1 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SUMMARY)!;
    const statusRow = findRowByFirstCell(ws1, 'Status');
    expect(statusRow!.getCell(2).value).toBe('DRAFT PRATINJAU');

    const ws2 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SAVINGS)!;
    const totalSavingsRow = findRowByFirstCell(ws2, 'TOTAL SIMPANAN');
    expect(totalSavingsRow).toBeDefined();
    expect(totalSavingsRow!.getCell(11).value).toEqual({
      formula: 'SUM(K5:K6)',
      result: snapshot.totalSavingsBalance,
    });

    const ws3 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_RECEIVABLES)!;
    const totalReceivablesRow = findRowByFirstCell(ws3, 'TOTAL KEWAJIBAN');
    expect(totalReceivablesRow).toBeDefined();
    expect(totalReceivablesRow!.getCell(7).value).toEqual({
      formula: 'SUM(G5:G6)',
      result: snapshot.totalLoanReceivable,
    });
  });

  it('exports RESIGNED_DEBT status, Sisa Kliring breakdown in Sheet 3, and Titipan SHU Belum Diambil in Sheet 1 Neraca', async () => {
    const { snapshot, members, record } = makeFixture();
    const debtMember = {
      ...members[3],
      memberId: 'm-debt-99',
      memberNrp: '99990001',
      memberName: 'Hendro Eks Kliring',
      satker: 'PITU',
      memberStatus: 'RESIGNED_DEBT' as const,
      closingSavingsTotal: 0,
      closingLoan: 650000,
      closingSisaKliring: 650000,
      activeLoanTypes: [
        {
          typeId: null,
          typeCode: 'SISA_KLIRING',
          typeName: 'Sisa Kliring Anggota Keluar',
          remaining: 650000,
        },
      ],
      closingTotalReceivables: 650000,
    };

    const updatedMembers = [...members, debtMember];
    const updatedSnapshot = {
      ...snapshot,
      totalLoanReceivable: snapshot.totalLoanReceivable + 650000,
      totalSisaKliringReceivable: 650000,
      shuAccruedPayable: 450000,
      memberSummaries: updatedMembers,
    };

    const wb = await exportMonthlyClosingExcel({
      snapshot: updatedSnapshot,
      record,
      memberSummaries: updatedMembers,
      autoSave: false,
    });

    const ws1 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_SUMMARY)!;
    const titipanRow = findRowByFirstCell(ws1, 'Titipan SHU Belum Diambil');
    expect(titipanRow).toBeDefined();
    expect(titipanRow!.getCell(3).value).toBe(450000);

    const subtotalLiabRow = findRowByFirstCell(ws1, 'Subtotal Kewajiban / Hutang');
    expect(subtotalLiabRow!.getCell(3).value).toBe(
      updatedSnapshot.totalSavingsBalance + 450000
    );

    const ws3 = wb.getWorksheet(MONTHLY_CLOSING_SHEET_RECEIVABLES)!;
    const debtRow = ws3.getRow(7);
    expect(debtRow.getCell(4).value).toBe('Hendro Eks Kliring');
    expect(debtRow.getCell(6).value).toBe('Keluar — Sisa Kliring');
    expect(debtRow.getCell(7).value).toBe(650000);
    expect(String(debtRow.getCell(11).value)).toContain('Sisa Kliring: Rp 650.000');
  });
});
