import { describe, it, expect, vi, beforeEach } from 'vitest';
import type jsPDF from 'jspdf';
import type { BalancedNeracaSummary, FinancialReportShuExportData } from './financialReportExcelExporter';

interface RecordedTextCall {
  page: number;
  text: string;
  x: number;
  y: number;
}

const { autoTableCalls, recordedTexts, saveSpyCalls } = vi.hoisted(() => ({
  autoTableCalls: [] as Array<{ options: Record<string, any> }>,
  recordedTexts: [] as RecordedTextCall[],
  saveSpyCalls: [] as string[],
}));

vi.mock('jspdf', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jspdf')>();
  const RealJsPDF = actual.default;

  const SpyJsPDF = function (...args: any[]) {
    const instance = new (RealJsPDF as any)(...args);
    let activePage = 1;

    const origAddPage = instance.addPage.bind(instance);
    instance.addPage = (...addArgs: any[]) => {
      const res = origAddPage(...addArgs);
      activePage = instance.getNumberOfPages();
      return res;
    };

    const origSetPage = instance.setPage.bind(instance);
    instance.setPage = (pageNumber: number) => {
      activePage = pageNumber;
      return origSetPage(pageNumber);
    };

    const origText = instance.text.bind(instance);
    instance.text = (
      textArg: any,
      x: number,
      y: number,
      options?: any,
      transform?: any
    ) => {
      const joinedText = Array.isArray(textArg)
        ? textArg.join(' ')
        : String(textArg ?? '');
      recordedTexts.push({
        page: activePage,
        text: joinedText,
        x,
        y,
      });
      return origText(textArg, x, y, options, transform);
    };

    const origSave = instance.save.bind(instance);
    instance.save = (filename: string, ...saveRest: any[]) => {
      saveSpyCalls.push(filename);
      return origSave(filename, ...saveRest);
    };

    return instance;
  } as unknown as typeof RealJsPDF;

  SpyJsPDF.prototype = RealJsPDF.prototype;
  Object.assign(SpyJsPDF, RealJsPDF);

  return {
    ...actual,
    default: SpyJsPDF,
    jsPDF: SpyJsPDF,
  };
});

vi.mock('jspdf-autotable', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jspdf-autotable')>();
  const realAutoTable = actual.default;
  return {
    ...actual,
    default: vi.fn((doc: jsPDF, options: Record<string, any>) => {
      autoTableCalls.push({ options });
      return realAutoTable(doc, options as any);
    }),
  };
});

import { exportFinancialReportPdf } from './financialReportPdfExporter';

function makeBalancedNeraca(
  overrides: Partial<BalancedNeracaSummary> = {}
): BalancedNeracaSummary {
  return {
    netCashBalance: 125_000_000,
    totalLoanReceivable: 85_000_000,
    totalStoreCreditReceivable: 12_500_000,
    totalInventoryValue: 47_500_000,
    stockedProductCount: 42,
    totalAktiva: 270_000_000,
    totalMemberSavings: 210_000_000,
    unpaidSupplierDebt: 5_000_000,
    totalLiabilities: 215_000_000,
    initialCapitalAndReserves: 36_500_000,
    currentPeriodNetShu: 18_500_000,
    totalEquity: 55_000_000,
    totalPassiva: 270_000_000,
    isBalanced: true,
    ...overrides,
  };
}

describe('financialReportPdfExporter', () => {
  beforeEach(() => {
    autoTableCalls.length = 0;
    recordedTexts.length = 0;
    saveSpyCalls.length = 0;
  });

  it('renders 4-column balanced Neraca table, Modal Awal & Cadangan, SHU Tahun Berjalan, and saves expected filename', () => {
    const neraca = makeBalancedNeraca();
    const doc = exportFinancialReportPdf({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      unitLabel: 'Semua Unit',
      balancedNeraca: neraca,
      autoSave: true,
    });

    expect(doc).toBeDefined();
    expect(saveSpyCalls).toEqual(['Laporan-Keuangan-SIMKOP-2026-12-31.pdf']);

    const allTexts = recordedTexts.map((t) => t.text).join('\n');
    expect(allTexts).toContain('LAPORAN KEUANGAN TERPADU KOPERASI');
    expect(allTexts).toContain('Periode: 01/01/2026 s/d 31/12/2026 | Unit Usaha: Semua Unit');
    expect(allTexts).toContain('POSISI NERACA LANCAR SEIMBANG (PER 31/12/2026)');
    expect(allTexts).toContain('Status Keseimbangan: BALANCE (Aktiva = Passiva)');
    expect(allTexts).toContain('Dicetak melalui SIMKOP • Halaman 1 dari 1');

    expect(autoTableCalls.length).toBe(1);
    const neracaTable = autoTableCalls[0].options;
    expect(neracaTable.head).toEqual([
      [
        'SISI AKTIVA (HARTA LANCAR)',
        'NOMINAL (RP)',
        'SISI PASSIVA (KEWAJIBAN & MODAL)',
        'NOMINAL (RP)',
      ],
    ]);

    const body = neracaTable.body as any[];
    expect(body).toHaveLength(7);

    // Row 1: Kas Bersih Brankas | A. Kewajiban / Hutang
    expect(body[0][0]).toBe('Kas Bersih Brankas');
    expect(body[0][1]).toBe('Rp 125.000.000');
    expect(body[0][2].content).toBe('A. Kewajiban / Hutang');

    // Row 2: Piutang Pinjaman | Kewajiban Simpanan
    expect(body[1][0]).toBe('Piutang Pinjaman Anggota');
    expect(body[1][1]).toBe('Rp 85.000.000');
    expect(body[1][2]).toBe('• Kewajiban Simpanan Anggota');
    expect(body[1][3]).toBe('Rp 210.000.000');

    // Row 3: Piutang Bon Toko | Hutang Dagang Supplier
    expect(body[2][0]).toBe('Piutang Bon Toko');
    expect(body[2][1]).toBe('Rp 12.500.000');
    expect(body[2][2]).toBe('• Hutang Dagang Supplier');
    expect(body[2][3]).toBe('Rp 5.000.000');

    // Row 4: Persediaan Stok Barang | B. Modal & Ekuitas Koperasi
    expect(body[3][0]).toBe('Persediaan Stok Barang (42 SKU)');
    expect(body[3][1]).toBe('Rp 47.500.000');
    expect(body[3][2].content).toBe('B. Modal & Ekuitas Koperasi');

    // Row 5: Modal Awal & Cadangan Koperasi
    expect(body[4][2]).toBe('• Modal Awal & Cadangan Koperasi');
    expect(body[4][3]).toBe('Rp 36.500.000');

    // Row 6: SHU Tahun Berjalan
    expect(body[5][2]).toBe('• SHU Tahun Berjalan');
    expect(body[5][3]).toBe('Rp 18.500.000');

    // Row 7: TOTAL AKTIVA vs TOTAL PASSIVA
    expect(body[6][0].content).toBe('TOTAL AKTIVA');
    expect(body[6][1].content).toBe('Rp 270.000.000');
    expect(body[6][2].content).toBe('TOTAL PASSIVA');
    expect(body[6][3].content).toBe('Rp 270.000.000');
  });

  it('formats negative initialCapitalAndReserves and renders optional Cash Flow and SHU summary tables', () => {
    const neraca = makeBalancedNeraca({
      initialCapitalAndReserves: -12_000_000,
      currentPeriodNetShu: -3_000_000,
    });
    const shuData: FinancialReportShuExportData = {
      grossSales: 50_000_000,
      cogs: 40_000_000,
      grossProfit: 10_000_000,
      goodsFinancingMargin: 1_500_000,
      opnameNetImpact: -250_000,
      opex: 14_250_000,
      estimatedShu: -3_000_000,
      marginPerKategori: [],
    };

    exportFinancialReportPdf({
      startDate: '2026-01-01',
      endDate: '2026-06-30',
      unitLabel: 'Retail Toko',
      balancedNeraca: neraca,
      cashFlowSummary: {
        openingBalance: 10_000_000,
        inflowTotal: 55_000_000,
        outflowTotal: 40_000_000,
        closingBalance: 25_000_000,
      },
      shuData,
      autoSave: false,
    });

    expect(saveSpyCalls).toHaveLength(0);
    expect(autoTableCalls).toHaveLength(3);

    const neracaBody = autoTableCalls[0].options.body as any[];
    expect(neracaBody[4][3]).toBe('- Rp 12.000.000');
    expect(neracaBody[5][3]).toBe('- Rp 3.000.000');

    expect(autoTableCalls[1].options.head).toEqual([['Komponen Arus Kas', 'Nominal (Rp)']]);
    expect(autoTableCalls[2].options.head).toEqual([['Komponen Estimasi SHU', 'Nominal (Rp)']]);

    const allTexts = recordedTexts.map((t) => t.text).join('\n');
    expect(allTexts).toContain('RINGKASAN ARUS KAS PERIODE');
    expect(allTexts).toContain('RINGKASAN ESTIMASI SHU BERJALAN');
  });

  it('renders Mutasi Arus Kas Terperinci table with consolidated top-up rows when cashFlowTransactions is passed', () => {
    const neraca = makeBalancedNeraca();
    exportFinancialReportPdf({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      unitLabel: 'Semua Unit',
      balancedNeraca: neraca,
      cashFlowSummary: {
        openingBalance: 0,
        inflowTotal: 6_500_000,
        outflowTotal: 10_000_000,
        closingBalance: -3_500_000,
      },
      cashFlowTransactions: [
        {
          tanggal: '02/12/2026',
          referensi: 'CF-TOPUP1',
          deskripsi:
            'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)',
          kategori: 'Pelunasan Top-Up',
          kas_masuk: 6_500_000,
          kas_keluar: 0,
          saldo_berjalan: 6_500_000,
        },
        {
          tanggal: '02/12/2026',
          referensi: 'CF-DISB1',
          deskripsi:
            'Pencairan Pinjaman [LN2612-0001] — 79060276 - ANWARUL MUSTOFA (Tenor 20 Bln, Potong Pelunasan SALDO-AWAL-79060276-PINJAMANREGULER Rp 6.500.000)',
          kategori: 'Pencairan Pinjaman',
          kas_masuk: 0,
          kas_keluar: 10_000_000,
          saldo_berjalan: -3_500_000,
        },
      ],
      autoSave: false,
    });

    const allTexts = recordedTexts.map((t) => t.text).join('\n');
    expect(allTexts).toContain('MUTASI ARUS KAS TERPERINCI');
    const detailTable = autoTableCalls.find(
      (c) => Array.isArray(c.options.head) && c.options.head[0]?.[2] === 'Deskripsi'
    );
    expect(detailTable).toBeDefined();
    expect(detailTable!.options.body).toHaveLength(2);
    expect(detailTable!.options.body[0][2]).toContain(
      'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001'
    );
    expect(detailTable!.options.body[0][3]).toBe('Pelunasan Top-Up');
  });

  it('renders General Journal counterpart rows with Debet/Kredit headers and "-" Saldo when showJournalPairs is true', () => {
    const neraca = makeBalancedNeraca();
    exportFinancialReportPdf({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      unitLabel: 'Semua Unit',
      balancedNeraca: neraca,
      showJournalPairs: true,
      cashFlowSummary: {
        openingBalance: 0,
        inflowTotal: 200_000,
        outflowTotal: 0,
        closingBalance: 200_000,
      },
      cashFlowTransactions: [
        {
          tanggal: '02/12/2026',
          referensi: 'CF-A7B0BCF7',
          deskripsi: 'Setoran Simpanan Wajib [Debet: Kas Brankas]',
          kategori: 'Setoran Simpanan',
          kas_masuk: 200_000,
          kas_keluar: 0,
          saldo_berjalan: 200_000,
        },
        {
          tanggal: '',
          referensi: '',
          deskripsi: '-> Kewajiban Simpanan Anggota (Hutang Bertambah) [KREDIT]',
          kategori: 'Jurnal Lawan (KREDIT)',
          kas_masuk: 0,
          kas_keluar: 200_000,
          saldo_berjalan: 0,
          isCounterpart: true,
          counterpartSide: 'KREDIT',
        },
      ],
      autoSave: false,
    });

    const detailTable = autoTableCalls.find(
      (c) => Array.isArray(c.options.head) && c.options.head[0]?.[2] === 'Deskripsi'
    );
    expect(detailTable).toBeDefined();
    expect(detailTable!.options.head).toEqual([
      ['Tanggal', 'Referensi', 'Deskripsi', 'Kategori', 'Masuk / Debet', 'Keluar / Kredit', 'Saldo'],
    ]);
    expect(detailTable!.options.body).toHaveLength(2);
    const counterpartRow = detailTable!.options.body[1];
    expect(counterpartRow[2].content).toBe(
      '-> Kewajiban Simpanan Anggota (Hutang Bertambah) [KREDIT]'
    );
    expect(counterpartRow[5].content).toBe('Rp 200.000');
    expect(counterpartRow[6].content).toBe('-');

    const summaryTable = autoTableCalls[1];
    expect(summaryTable.options.body[1][1]).toBe('Rp 200.000');
    expect(summaryTable.options.body[2][1]).toBe('Rp 0');
  });

  it('renders Titipan SHU Belum Diambil row in Passiva when shuAccruedPayable > 0 and keeps TOTAL PASSIVA balanced', () => {
    const neraca = makeBalancedNeraca({
      shuAccruedPayable: 2_500_000,
      totalLiabilities: 217_500_000,
      initialCapitalAndReserves: 34_000_000,
      totalEquity: 52_500_000,
      totalPassiva: 270_000_000,
    });

    exportFinancialReportPdf({
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      unitLabel: 'Semua Unit',
      balancedNeraca: neraca,
      autoSave: false,
    });

    const neracaBody = autoTableCalls[0].options.body as any[];
    expect(neracaBody).toHaveLength(8);
    expect(neracaBody[3][0]).toBe('Persediaan Stok Barang (42 SKU)');
    expect(neracaBody[3][1]).toBe('Rp 47.500.000');
    expect(neracaBody[3][2]).toBe('• Titipan SHU Belum Diambil');
    expect(neracaBody[3][3]).toBe('Rp 2.500.000');
    expect(neracaBody[4][2].content).toBe('B. Modal & Ekuitas Koperasi');
    expect(neracaBody[5][2]).toBe('• Modal Awal & Cadangan Koperasi');
    expect(neracaBody[5][3]).toBe('Rp 34.000.000');
    expect(neracaBody[6][2]).toBe('• SHU Tahun Berjalan');
    expect(neracaBody[6][3]).toBe('Rp 18.500.000');
    expect(neracaBody[7][0].content).toBe('TOTAL AKTIVA');
    expect(neracaBody[7][1].content).toBe('Rp 270.000.000');
    expect(neracaBody[7][2].content).toBe('TOTAL PASSIVA');
    expect(neracaBody[7][3].content).toBe('Rp 270.000.000');
  });
});
