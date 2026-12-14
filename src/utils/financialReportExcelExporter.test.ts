import { describe, it, expect } from 'vitest';
import {
  exportFinancialReportExcel,
  FINANCIAL_REPORT_SHEET_CASHFLOW,
  FINANCIAL_REPORT_SHEET_NERACA,
  FINANCIAL_REPORT_SHEET_SHU,
  type BalancedNeracaSummary,
  type FinancialReportShuExportData,
} from './financialReportExcelExporter';

function makeBalancedNeraca(
  overrides: Partial<BalancedNeracaSummary> = {}
): BalancedNeracaSummary {
  const netCashBalance = overrides.netCashBalance ?? 125_000_000;
  const totalLoanReceivable = overrides.totalLoanReceivable ?? 85_000_000;
  const totalStoreCreditReceivable = overrides.totalStoreCreditReceivable ?? 12_500_000;
  const totalInventoryValue = overrides.totalInventoryValue ?? 47_500_000;
  const totalAktiva =
    overrides.totalAktiva ??
    netCashBalance + totalLoanReceivable + totalStoreCreditReceivable + totalInventoryValue;

  const totalMemberSavings = overrides.totalMemberSavings ?? 210_000_000;
  const unpaidSupplierDebt = overrides.unpaidSupplierDebt ?? 5_000_000;
  const shuAccruedPayable = overrides.shuAccruedPayable ?? 0;
  const totalLiabilities =
    overrides.totalLiabilities ?? totalMemberSavings + unpaidSupplierDebt + shuAccruedPayable;

  const currentPeriodNetShu = overrides.currentPeriodNetShu ?? 18_500_000;
  const initialCapitalAndReserves =
    overrides.initialCapitalAndReserves ??
    totalAktiva - totalLiabilities - currentPeriodNetShu;
  const totalEquity = overrides.totalEquity ?? initialCapitalAndReserves + currentPeriodNetShu;
  const totalPassiva = overrides.totalPassiva ?? totalLiabilities + totalEquity;

  return {
    netCashBalance,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    totalInventoryValue,
    stockedProductCount: overrides.stockedProductCount ?? 42,
    totalAktiva,
    totalMemberSavings,
    unpaidSupplierDebt,
    ...(overrides.shuAccruedPayable !== undefined ? { shuAccruedPayable } : {}),
    totalLiabilities,
    initialCapitalAndReserves,
    currentPeriodNetShu,
    totalEquity,
    totalPassiva,
    isBalanced: overrides.isBalanced ?? totalAktiva === totalPassiva,
  };
}

describe('financialReportExcelExporter', () => {
  it('creates Neraca Seimbang sheet first with side-by-side Aktiva vs Passiva, formulas, and SKU count', async () => {
    const neraca = makeBalancedNeraca();
    const wb = await exportFinancialReportExcel({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      balancedNeraca: neraca,
      autoSave: false,
    });

    expect(wb.worksheets[0]?.name).toBe(FINANCIAL_REPORT_SHEET_NERACA);
    const ws = wb.getWorksheet(FINANCIAL_REPORT_SHEET_NERACA)!;
    expect(ws).toBeDefined();

    // Title & Subtitle
    expect(ws.getCell('A1').value).toBe('NERACA POSISI KEUANGAN LANCAR (AKTIVA = PASSIVA)');
    expect(String(ws.getCell('A2').value)).toContain('31/12/2026');
    expect(String(ws.getCell('A2').value)).toContain('2026-01-01 s/d 2026-12-31');

    // Table headers
    expect(ws.getCell('A4').value).toBe('SISI AKTIVA (HARTA LANCAR)');
    expect(ws.getCell('B4').value).toBe('NOMINAL (RP)');
    expect(ws.getCell('D4').value).toBe('SISI PASSIVA (KEWAJIBAN & MODAL)');
    expect(ws.getCell('E4').value).toBe('NOMINAL (RP)');

    // Sisi Aktiva rows
    expect(ws.getCell('A5').value).toBe('Kas Bersih Brankas');
    expect(ws.getCell('B5').value).toBe(neraca.netCashBalance);
    expect(ws.getCell('A6').value).toBe('Piutang Pinjaman Anggota');
    expect(ws.getCell('B6').value).toBe(neraca.totalLoanReceivable);
    expect(ws.getCell('A7').value).toBe('Piutang Bon Toko');
    expect(ws.getCell('B7').value).toBe(neraca.totalStoreCreditReceivable);
    expect(ws.getCell('A8').value).toBe('Persediaan Stok Barang (42 SKU)');
    expect(ws.getCell('B8').value).toBe(neraca.totalInventoryValue);

    // Sisi Passiva rows
    expect(ws.getCell('D5').value).toBe('A. Kewajiban / Hutang');
    expect(ws.getCell('D6').value).toBe('  • Kewajiban Simpanan Anggota');
    expect(ws.getCell('E6').value).toBe(neraca.totalMemberSavings);
    expect(ws.getCell('D7').value).toBe('  • Hutang Dagang Supplier');
    expect(ws.getCell('E7').value).toBe(neraca.unpaidSupplierDebt);
    expect(ws.getCell('D8').value).toBe('B. Modal & Ekuitas Koperasi');
    expect(ws.getCell('D9').value).toBe('  • Modal Awal & Cadangan Koperasi');
    expect(ws.getCell('E9').value).toBe(neraca.initialCapitalAndReserves);
    expect(ws.getCell('D10').value).toBe('  • SHU Tahun Berjalan');
    expect(ws.getCell('E10').value).toBe(neraca.currentPeriodNetShu);

    // Total formulas
    expect(ws.getCell('A11').value).toBe('TOTAL AKTIVA');
    expect(ws.getCell('B11').value).toEqual({
      formula: 'SUM(B5:B8)',
      result: neraca.totalAktiva,
    });
    expect(ws.getCell('D11').value).toBe('TOTAL PASSIVA');
    expect(ws.getCell('E11').value).toEqual({
      formula: 'SUM(E6:E7,E9:E10)',
      result: neraca.totalPassiva,
    });

    // Balance check formula
    expect(ws.getCell('A13').value).toBe('Status Keseimbangan Neraca');
    expect(ws.getCell('B13').value).toEqual({
      formula: 'IF(ROUND(B11,0)=ROUND(E11,0),"BALANCE (AKTIVA = PASSIVA)","SELISIH")',
      result: 'BALANCE (AKTIVA = PASSIVA)',
    });
  });

  it('preserves negative initialCapitalAndReserves while maintaining balanced totals', async () => {
    const neraca = makeBalancedNeraca({
      netCashBalance: 20_000_000,
      totalLoanReceivable: 10_000_000,
      totalStoreCreditReceivable: 5_000_000,
      totalInventoryValue: 15_000_000, // totalAktiva = 50_000_000
      totalMemberSavings: 60_000_000,
      unpaidSupplierDebt: 0,
      currentPeriodNetShu: 5_000_000,
      // initialCapitalAndReserves = 50M - 60M - 5M = -15M
    });

    expect(neraca.initialCapitalAndReserves).toBe(-15_000_000);
    expect(neraca.totalAktiva).toBe(50_000_000);
    expect(neraca.totalPassiva).toBe(50_000_000);

    const wb = await exportFinancialReportExcel({
      startDate: '2026-01-01',
      endDate: '2026-06-30',
      balancedNeraca: neraca,
      autoSave: false,
    });

    const ws = wb.getWorksheet(FINANCIAL_REPORT_SHEET_NERACA)!;
    expect(ws.getCell('E9').value).toBe(-15_000_000);
    expect(ws.getCell('B11').value).toEqual({ formula: 'SUM(B5:B8)', result: 50_000_000 });
    expect(ws.getCell('E11').value).toEqual({ formula: 'SUM(E6:E7,E9:E10)', result: 50_000_000 });
    expect(ws.getCell('B13').value).toEqual({
      formula: 'IF(ROUND(B11,0)=ROUND(E11,0),"BALANCE (AKTIVA = PASSIVA)","SELISIH")',
      result: 'BALANCE (AKTIVA = PASSIVA)',
    });
  });

  it('includes Arus Kas and Estimasi SHU sheets when cashFlowRows and shuData are provided', async () => {
    const neraca = makeBalancedNeraca();
    const cashFlowRows: Array<Array<string | number>> = [
      ['LAPORAN ARUS KAS SIMKOP'],
      ['Periode: 2026-01-01 s/d 2026-12-31'],
      ['Tanggal', 'Referensi', 'Deskripsi', 'Kategori', 'Unit', 'Kas Masuk', 'Kas Keluar', 'Saldo Berjalan'],
      ['01/01/2026', 'TRX-001', 'Setoran Simpanan', 'Setoran Simpanan', 'Simpan Pinjam', 500000, 0, 500000],
    ];
    const shuData: FinancialReportShuExportData = {
      grossSales: 100_000_000,
      cogs: 75_000_000,
      grossProfit: 25_000_000,
      goodsFinancingMargin: 3_500_000,
      opnameNetImpact: -500_000,
      opex: 9_500_000,
      estimatedShu: 18_500_000,
      marginPerKategori: [
        {
          kategori: 'Sembako',
          omzet: 100_000_000,
          hpp: 75_000_000,
          laba_kotor: 25_000_000,
          gross_margin_pct: 25,
        },
      ],
    };

    const wb = await exportFinancialReportExcel({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      balancedNeraca: neraca,
      cashFlowRows,
      shuData,
      autoSave: false,
    });

    expect(wb.worksheets.map((w) => w.name)).toEqual([
      FINANCIAL_REPORT_SHEET_NERACA,
      FINANCIAL_REPORT_SHEET_CASHFLOW,
      FINANCIAL_REPORT_SHEET_SHU,
    ]);

    const wsCf = wb.getWorksheet(FINANCIAL_REPORT_SHEET_CASHFLOW)!;
    expect(wsCf.getCell('A1').value).toBe('LAPORAN ARUS KAS SIMKOP');
    expect(wsCf.getCell('B4').value).toBe('TRX-001');

    const wsShu = wb.getWorksheet(FINANCIAL_REPORT_SHEET_SHU)!;
    expect(wsShu.getCell('A1').value).toBe('LAPORAN ESTIMASI SHU SIMKOP');
    expect(wsShu.getCell('B11').value).toBe(18_500_000);
  });

  it('renders Titipan SHU Belum Diambil row in Neraca Seimbang Passiva when shuAccruedPayable > 0 and keeps SUM formulas reconciled', async () => {
    const neraca = makeBalancedNeraca({
      shuAccruedPayable: 2_500_000,
    });
    const wb = await exportFinancialReportExcel({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      balancedNeraca: neraca,
      autoSave: false,
    });

    const ws = wb.getWorksheet(FINANCIAL_REPORT_SHEET_NERACA)!;
    expect(ws.getCell('D8').value).toBe('  • Titipan SHU Belum Diambil');
    expect(ws.getCell('E8').value).toBe(2_500_000);
    expect(ws.getCell('D9').value).toBe('B. Modal & Ekuitas Koperasi');
    expect(ws.getCell('D10').value).toBe('  • Modal Awal & Cadangan Koperasi');
    expect(ws.getCell('E10').value).toBe(neraca.initialCapitalAndReserves);
    expect(ws.getCell('D11').value).toBe('  • SHU Tahun Berjalan');
    expect(ws.getCell('E11').value).toBe(neraca.currentPeriodNetShu);

    expect(ws.getCell('A12').value).toBe('TOTAL AKTIVA');
    expect(ws.getCell('B12').value).toEqual({
      formula: 'SUM(B5:B8)',
      result: neraca.totalAktiva,
    });
    expect(ws.getCell('D12').value).toBe('TOTAL PASSIVA');
    expect(ws.getCell('E12').value).toEqual({
      formula: 'SUM(E6:E8,E10:E11)',
      result: neraca.totalPassiva,
    });
    expect(ws.getCell('B14').value).toEqual({
      formula: 'IF(ROUND(B12,0)=ROUND(E12,0),"BALANCE (AKTIVA = PASSIVA)","SELISIH")',
      result: 'BALANCE (AKTIVA = PASSIVA)',
    });
  });
});
