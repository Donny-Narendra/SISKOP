import { describe, it, expect, vi, beforeEach } from 'vitest';
import type jsPDF from 'jspdf';
import type {
  MonthlyClosingRecord,
  MonthlyClosingSnapshot,
  MonthlyMemberSummaryRow,
} from '../services/monthlyClosingService';

interface RecordedTextCall {
  page: number;
  text: string;
  x: number;
  y: number;
  pageWidth: number;
  pageHeight: number;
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
        pageWidth: instance.internal.pageSize.getWidth(),
        pageHeight: instance.internal.pageSize.getHeight(),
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

import {
  exportMonthlyClosingPdf,
  exportMonthlyMemberAttachmentsLandscapePdf,
} from './monthlyClosingPdfExporter';

const formatRp = (n: number): string =>
  'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

function getPageStream(doc: jsPDF, page: number): string {
  const pages = doc.internal.pages as unknown as Array<string[] | undefined>;
  return (pages[page] ?? []).join('\n');
}

function buildMemberSummaries(count: number): MonthlyMemberSummaryRow[] {
  return Array.from({ length: count }, (_, idx) => {
    const i = idx + 1;
    const isResigned = i % 10 === 0;
    const closingPokok = isResigned ? 0 : 100_000;
    const closingWajib = isResigned ? 0 : 250_000 + i * 10_000;
    const closingBelanja = isResigned ? 0 : 50_000 + i * 5_000;
    const closingLebaran = isResigned ? 0 : 75_000;
    const closingSavingsTotal =
      closingPokok + closingWajib + closingBelanja + closingLebaran;
    const closingLoan = isResigned ? 0 : i % 3 === 0 ? 500_000 + i * 1_000 : 0;
    const closingStoreCredit = isResigned ? 0 : i % 4 === 0 ? 125_000 : 0;

    return {
      memberId: `member-${i}`,
      memberNrp: String(1000 + i),
      memberName: `Anggota Uji ${String(i).padStart(2, '0')}`,
      memberStatus: isResigned ? 'RESIGNED' : 'ACTIVE',
      openingPokok: closingPokok,
      inPokok: 0,
      outPokok: isResigned ? 100_000 : 0,
      closingPokok,
      openingWajib: closingWajib,
      inWajib: 0,
      outWajib: isResigned ? 250_000 : 0,
      closingWajib,
      openingBelanja: closingBelanja,
      inBelanja: 0,
      outBelanja: 0,
      closingBelanja,
      openingLebaran: closingLebaran,
      inLebaran: 0,
      outLebaran: 0,
      closingLebaran,
      closingSavingsTotal,
      openingLoan: closingLoan,
      newLoan: 0,
      paidLoan: 0,
      closingLoan,
      openingStoreCredit: closingStoreCredit,
      newStoreCredit: 0,
      paidStoreCredit: 0,
      closingStoreCredit,
      monthlyShopping: 150_000,
      ytdShopping: 900_000,
      monthlyLoanMargin: 25_000,
      ytdLoanMargin: 150_000,
    };
  });
}

function buildSnapshot(
  members: MonthlyMemberSummaryRow[],
  overrides: Partial<MonthlyClosingSnapshot> = {}
): MonthlyClosingSnapshot {
  const savingsPokok = members.reduce((s, m) => s + m.closingPokok, 0);
  const savingsWajib = members.reduce((s, m) => s + m.closingWajib, 0);
  const savingsBelanja = members.reduce((s, m) => s + m.closingBelanja, 0);
  const savingsLebaran = members.reduce((s, m) => s + m.closingLebaran, 0);
  const totalSavingsBalance = members.reduce(
    (s, m) => s + m.closingSavingsTotal,
    0
  );
  const totalLoanReceivable = members.reduce((s, m) => s + m.closingLoan, 0);
  const totalStoreCreditReceivable = members.reduce(
    (s, m) => s + m.closingStoreCredit,
    0
  );

  return {
    fiscalYear: 2026,
    periodMonth: 6,
    cutoffDate: '2026-06-30',
    openingCashBalance: 25_000_000,
    monthlyCashIn: 12_500_000,
    monthlyCashOut: 7_500_000,
    closingCashBalance: 30_000_000,
    totalSavingsBalance,
    savingsPokok,
    savingsWajib,
    savingsBelanja,
    savingsLebaran,
    activeLoanCount: members.filter((m) => m.closingLoan > 0).length,
    totalLoanReceivable,
    totalStoreCreditReceivable,
    inventoryValuation: 14_250_000,
    monthlyRevenue: 18_000_000,
    monthlyCogs: 13_500_000,
    monthlyGrossProfit: 4_500_000,
    monthlyFinancingMargin: 650_000,
    monthlyOpnameImpact: 0,
    monthlyOpex: 1_200_000,
    monthlyNetShu: 3_950_000,
    ytdRevenue: 98_000_000,
    ytdCogs: 73_000_000,
    ytdGrossProfit: 25_000_000,
    ytdFinancingMargin: 3_400_000,
    ytdOpnameImpact: 0,
    ytdOpex: 6_800_000,
    ytdNetShu: 21_600_000,
    memberSummaries: members,
    ...overrides,
  };
}

function buildRecord(snapshot: MonthlyClosingSnapshot): MonthlyClosingRecord {
  return {
    id: 'mc-2026-06',
    fiscal_year: snapshot.fiscalYear,
    period_month: snapshot.periodMonth,
    cutoff_date: snapshot.cutoffDate,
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
    minutes_number: 'BA/06/2026',
    meeting_date: '2026-06-30',
    attendees: 'Ketua, Sekretaris, Bendahara, Pengawas',
    evaluation_notes: 'Rekapitulasi Juni 2026 berjalan lancar dan seimbang.',
    approved_by: 'admin-1',
    approved_at: '2026-06-30T17:00:00Z',
    updated_at: '2026-06-30T17:00:00Z',
  };
}

describe('monthlyClosingPdfExporter', () => {
  beforeEach(() => {
    autoTableCalls.length = 0;
    recordedTexts.length = 0;
    saveSpyCalls.length = 0;
  });

  it('keeps Page 1 Portrait F4 and adds multi-page Landscape F4 11-column Appendix with reconciled TOTAL and per-page dynamic footers', () => {
    const members = buildMemberSummaries(45);
    const snapshot = buildSnapshot(members);
    const record = buildRecord(snapshot);

    const doc = exportMonthlyClosingPdf({
      snapshot,
      record,
      memberSummaries: members,
      profile: {
        nama_koperasi: 'Koperasi Tes Mandiri',
        alamat: 'Jl. Koperasi No. 1',
        telepon: '021-123456',
      },
      autoSave: false,
    });

    const totalPages = doc.getNumberOfPages();
    expect(totalPages).toBeGreaterThanOrEqual(3);

    // 1. Verifikasi orientasi & ukuran F4: Halaman 1 Portrait (215x330), Halaman 2+ Landscape (330x215)
    const p1Box = doc.getPageInfo(1).pageContext.mediaBox;
    expect(p1Box.topRightX).toBeLessThan(p1Box.topRightY);
    doc.setPage(1);
    expect(doc.internal.pageSize.getWidth()).toBeLessThan(
      doc.internal.pageSize.getHeight()
    );
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(215, 0);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(330, 0);

    for (let p = 2; p <= totalPages; p += 1) {
      const box = doc.getPageInfo(p).pageContext.mediaBox;
      expect(box.topRightX).toBeGreaterThan(box.topRightY);
      doc.setPage(p);
      expect(doc.internal.pageSize.getWidth()).toBeGreaterThan(
        doc.internal.pageSize.getHeight()
      );
      expect(doc.internal.pageSize.getWidth()).toBeCloseTo(330, 0);
      expect(doc.internal.pageSize.getHeight()).toBeCloseTo(215, 0);
    }

    // 2. Verifikasi Tabel I Neraca Aktiva = Passiva + Lampiran 11 kolom
    expect(autoTableCalls).toHaveLength(3);
    const neracaBodyText = JSON.stringify(autoTableCalls[0].options.body);
    expect(neracaBodyText).toContain('A. SISI AKTIVA (Harta Lancar)');
    expect(neracaBodyText).toContain('B. SISI PASSIVA (Kewajiban & Ekuitas Modal)');
    expect(neracaBodyText).toContain('Modal Awal & Cadangan Koperasi');
    expect(neracaBodyText).toContain('SHU Tahun Berjalan (YTD)');
    expect(neracaBodyText).toContain('TOTAL AKTIVA');
    expect(neracaBodyText).toContain('TOTAL PASSIVA');
    expect(neracaBodyText).toContain('BALANCE 100%');
    const expectedTotalAssets =
      snapshot.closingCashBalance +
      snapshot.totalLoanReceivable +
      snapshot.totalStoreCreditReceivable +
      snapshot.inventoryValuation;
    expect(neracaBodyText).toContain(formatRp(expectedTotalAssets));

    const appendixOptions = autoTableCalls[2].options;
    expect(appendixOptions.head).toEqual([
      [
        'No',
        'NRP',
        'Nama Anggota',
        'Status',
        'Simp. Pokok',
        'Simp. Wajib',
        'Simp. Belanja',
        'Simp. Lebaran',
        'Total Simpanan',
        'Sisa Pinjaman',
        'Sisa Bon Toko',
      ],
    ]);
    expect(appendixOptions.head[0]).toHaveLength(11);
    expect(appendixOptions.showHead).toBe('everyPage');
    expect(appendixOptions.showFoot).toBe('lastPage');
    expect(appendixOptions.body).toHaveLength(45);
    expect(appendixOptions.body[0][3]).toBe('Aktif');
    expect(appendixOptions.body[9][3]).toBe('Keluar');

    expect(appendixOptions.foot).toEqual([
      [
        '',
        '',
        'TOTAL',
        '45 Angg.',
        formatRp(snapshot.savingsPokok),
        formatRp(snapshot.savingsWajib),
        formatRp(snapshot.savingsBelanja),
        formatRp(snapshot.savingsLebaran),
        formatRp(snapshot.totalSavingsBalance),
        formatRp(snapshot.totalLoanReceivable),
        formatRp(snapshot.totalStoreCreditReceivable),
      ],
    ]);

    // 3. Verifikasi isi stream PDF aktual: header terulang di setiap halaman Landscape & TOTAL di halaman akhir
    const page1Stream = getPageStream(doc, 1);
    expect(page1Stream).toContain('BERITA ACARA REKAPITULASI KEUANGAN');
    expect(page1Stream).toContain(`Halaman 1 dari ${totalPages}`);

    for (let p = 2; p <= totalPages; p += 1) {
      const pageStream = getPageStream(doc, p);
      expect(pageStream).toContain('Simp. Pokok');
      expect(pageStream).toContain('Total Simpanan');
      expect(pageStream).toContain('Sisa Bon Toko');
      expect(pageStream).toContain(`Halaman ${p} dari ${totalPages}`);
    }

    const page2Stream = getPageStream(doc, 2);
    const lastPageStream = getPageStream(doc, totalPages);
    expect(page2Stream).not.toContain('45 Angg.');
    expect(lastPageStream).toContain('45 Angg.');
    expect(lastPageStream).toContain(formatRp(snapshot.totalSavingsBalance));

    // 4. Verifikasi koordinat footer Halaman X dari Y tidak keluar batas pada Portrait maupun Landscape
    for (let p = 1; p <= totalPages; p += 1) {
      const footerMatch = recordedTexts.find(
        (entry) =>
          entry.page === p && entry.text === `Halaman ${p} dari ${totalPages}`
      );
      expect(footerMatch).toBeDefined();
      expect(footerMatch!.y).toBeGreaterThan(0);
      expect(footerMatch!.y).toBeLessThanOrEqual(footerMatch!.pageHeight);
      if (p === 1) {
        expect(footerMatch!.pageHeight).toBeCloseTo(330, 0);
        expect(footerMatch!.y).toBeCloseTo(323, 0);
        expect(footerMatch!.x).toBeCloseTo(215 - 14, 0);
      } else {
        expect(footerMatch!.pageHeight).toBeCloseTo(215, 0);
        expect(footerMatch!.y).toBeLessThan(215);
        expect(footerMatch!.y).toBeCloseTo(208, 0);
        expect(footerMatch!.x).toBeCloseTo(330 - 12, 0);
      }
    }

    expect(doc.output().startsWith('%PDF-')).toBe(true);
  });

  it('uses snapshot.memberSummaries when memberSummaries param is omitted and skips doc.save when autoSave is false', () => {
    const members = buildMemberSummaries(5);
    const snapshot = buildSnapshot(members);

    const doc = exportMonthlyClosingPdf({
      snapshot,
      record: null,
      autoSave: false,
    });

    expect(saveSpyCalls).toHaveLength(0);
    expect(doc.getNumberOfPages()).toBe(2);
    expect(autoTableCalls).toHaveLength(3);
    expect(autoTableCalls[2].options.body).toHaveLength(5);
    expect(autoTableCalls[2].options.foot[0][3]).toBe('5 Angg.');

    const page1Stream = getPageStream(doc, 1);
    expect(page1Stream).toContain('DRAFT PRATINJAU');
  });

  it('handles empty memberSummaries ([]) cleanly without crashing and keeps valid footers on both orientations', () => {
    const emptySnapshot = buildSnapshot([]);

    const doc = exportMonthlyClosingPdf({
      snapshot: emptySnapshot,
      record: null,
      memberSummaries: [],
      autoSave: false,
    });

    const totalPages = doc.getNumberOfPages();
    expect(totalPages).toBe(2);

    const p1Box = doc.getPageInfo(1).pageContext.mediaBox;
    const p2Box = doc.getPageInfo(2).pageContext.mediaBox;
    expect(p1Box.topRightX).toBeLessThan(p1Box.topRightY);
    expect(p2Box.topRightX).toBeGreaterThan(p2Box.topRightY);

    const appendixOptions = autoTableCalls[2].options;
    expect(appendixOptions.body).toEqual([
      [
        {
          content: 'Belum ada rincian per anggota pada periode ini.',
          colSpan: 11,
          styles: { halign: 'center', fontStyle: 'italic' },
        },
      ],
    ]);
    expect(appendixOptions.foot[0]).toEqual([
      '',
      '',
      'TOTAL',
      '0 Angg.',
      'Rp 0',
      'Rp 0',
      'Rp 0',
      'Rp 0',
      'Rp 0',
      'Rp 0',
      'Rp 0',
    ]);

    const p2Stream = getPageStream(doc, 2);
    expect(p2Stream).toContain('Belum ada rincian per anggota pada periode ini.');
    expect(p2Stream).toContain('Halaman 2 dari 2');

    for (let p = 1; p <= totalPages; p += 1) {
      const footerMatch = recordedTexts.find(
        (entry) =>
          entry.page === p && entry.text === `Halaman ${p} dari ${totalPages}`
      );
      expect(footerMatch).toBeDefined();
      expect(footerMatch!.y).toBeLessThanOrEqual(footerMatch!.pageHeight);
    }

    expect(doc.output().startsWith('%PDF-')).toBe(true);
  });

  it('exports Landscape F4 combined attachments (3A Savings > 0 & 3B Receivables > 0) with reconciled totals, signatures, and footers', () => {
    const members: MonthlyMemberSummaryRow[] = [
      {
        ...buildMemberSummaries(1)[0],
        memberId: 'm-1',
        memberNrp: '1001',
        memberName: 'Budi Santoso',
        satker: 'PITU',
        nomorReferensi: 'REF-001',
        closingPokok: 500_000,
        closingWajib: 1_000_000,
        closingBelanja: 250_000,
        closingLebaran: 150_000,
        closingSavingsTotal: 1_900_000,
        closingLoan: 2_500_000,
        activeLoanTypes: [
          { typeName: 'Reguler', remaining: 1_800_000 },
          { typeName: 'Pembiayaan Barang', remaining: 700_000 },
        ],
        closingStoreCredit: 300_000,
        closingFailedDebit: 100_000,
      },
      {
        ...buildMemberSummaries(1)[0],
        memberId: 'm-2',
        memberNrp: '1002',
        memberName: 'Siti Rahayu',
        satker: 'NGAWI',
        nomorReferensi: 'REF-002',
        closingPokok: 500_000,
        closingWajib: 500_000,
        closingBelanja: 0,
        closingLebaran: 0,
        closingSavingsTotal: 1_000_000,
        closingLoan: 0,
        closingStoreCredit: 0,
        closingFailedDebit: 0,
      },
      {
        ...buildMemberSummaries(1)[0],
        memberId: 'm-3',
        memberNrp: '1003',
        memberName: 'Andi Wijaya',
        memberStatus: 'RESIGNED',
        closingPokok: 0,
        closingWajib: 0,
        closingBelanja: 0,
        closingLebaran: 0,
        closingSavingsTotal: 0,
        closingLoan: 0,
        closingStoreCredit: 0,
        closingFailedDebit: 0,
      },
    ];
    const snapshot = buildSnapshot(members, { totalFailedDebitReceivable: 100_000 });
    const record = buildRecord(snapshot);

    const doc = exportMonthlyMemberAttachmentsLandscapePdf({
      snapshot,
      record,
      memberSummaries: members,
      profile: { nama_koperasi: 'Koperasi Tes Mandiri' },
      mode: 'ALL',
      activeFilterLabel: 'Satker: PITU',
      autoSave: false,
    });

    const totalPages = doc.getNumberOfPages();
    expect(totalPages).toBeGreaterThanOrEqual(2);
    for (let p = 1; p <= totalPages; p += 1) {
      doc.setPage(p);
      expect(doc.internal.pageSize.getWidth()).toBeCloseTo(330, 0);
      expect(doc.internal.pageSize.getHeight()).toBeCloseTo(215, 0);
    }

    expect(autoTableCalls).toHaveLength(2);
    const table3A = autoTableCalls[0].options;
    const table3B = autoTableCalls[1].options;

    // 3A: only m-1 and m-2 (savings > 0); m-3 (0 savings) excluded
    expect(table3A.body).toHaveLength(2);
    expect(table3A.foot[0][3]).toBe('TOTAL SIMPANAN');
    expect(table3A.foot[0][5]).toBe('2 Angg.');
    expect(table3A.foot[0][10]).toBe(formatRp(2_900_000));

    // 3B: only m-1 (receivables > 0); m-2 and m-3 excluded
    expect(table3B.body).toHaveLength(1);
    expect(table3B.body[0][6]).toContain('Reguler: Rp 1.800.000');
    expect(table3B.body[0][6]).toContain('Pembiayaan Barang: Rp 700.000');
    expect(table3B.foot[0][3]).toBe('TOTAL KEWAJIBAN');
    expect(table3B.foot[0][5]).toBe('1 Angg.');
    expect(table3B.foot[0][6]).toBe(formatRp(2_500_000));
    expect(table3B.foot[0][7]).toBe(formatRp(300_000));
    expect(table3B.foot[0][8]).toBe(formatRp(100_000));
    expect(table3B.foot[0][9]).toBe(formatRp(2_900_000));

    const p1Stream = getPageStream(doc, 1);
    const p2Stream = getPageStream(doc, 2);
    expect(p1Stream).toContain('LAMPIRAN 3A');
    expect(p1Stream).toContain('Filter Aktif: Satker: PITU');
    expect(p2Stream).toContain('LAMPIRAN 3B');
    expect(p2Stream).toContain('Ketua Koperasi');
    expect(p2Stream).toContain('Bendahara');
    expect(p2Stream).toContain(`Halaman 2 dari ${totalPages}`);
  });

  it('supports SAVINGS_ONLY and RECEIVABLES_ONLY modes with distinct filenames', () => {
    const members = buildMemberSummaries(4);
    const snapshot = buildSnapshot(members);

    exportMonthlyMemberAttachmentsLandscapePdf({
      snapshot,
      memberSummaries: members,
      mode: 'SAVINGS_ONLY',
      autoSave: true,
    });
    expect(autoTableCalls).toHaveLength(1);
    expect(saveSpyCalls[0]).toBe('Lampiran-Simpanan-Anggota-2026-06.pdf');

    autoTableCalls.length = 0;
    exportMonthlyMemberAttachmentsLandscapePdf({
      snapshot,
      memberSummaries: members,
      mode: 'RECEIVABLES_ONLY',
      autoSave: true,
    });
    expect(autoTableCalls).toHaveLength(1);
    expect(saveSpyCalls[1]).toBe('Lampiran-Kewajiban-Anggota-2026-06.pdf');
  });

  it('renders RESIGNED_DEBT status, Sisa Kliring breakdown, and Titipan SHU Belum Diambil across Berita Acara and Landscape 3B PDF', () => {
    const members = buildMemberSummaries(2);
    const debtMember = {
      ...members[1],
      memberId: 'm-debt-pdf',
      memberNrp: '99990002',
      memberName: 'Eks Anggota Kliring PDF',
      memberStatus: 'RESIGNED_DEBT' as const,
      closingPokok: 0,
      closingWajib: 0,
      closingBelanja: 0,
      closingLebaran: 0,
      closingSavingsTotal: 0,
      closingLoan: 850_000,
      closingSisaKliring: 850_000,
      activeLoanTypes: [
        {
          typeId: null,
          typeCode: 'SISA_KLIRING',
          typeName: 'Sisa Kliring Anggota Keluar',
          remaining: 850_000,
        },
      ],
      closingStoreCredit: 0,
      closingFailedDebit: 0,
      closingTotalReceivables: 850_000,
    };

    const allMembers = [...members, debtMember];
    const baseSnapshot = buildSnapshot(allMembers);
    const snapshot = {
      ...baseSnapshot,
      totalSisaKliringReceivable: 850_000,
      shuAccruedPayable: 550_000,
    };

    exportMonthlyClosingPdf({
      snapshot,
      memberSummaries: allMembers,
      autoSave: false,
    });

    const neracaBodyText = JSON.stringify(autoTableCalls[0].options.body);
    expect(neracaBodyText).toContain('Titipan SHU Belum Diambil');
    expect(neracaBodyText).toContain('Rp 550.000');
    expect(neracaBodyText).toContain('BALANCE 100%');

    const appendixRows = autoTableCalls[2].options.body as string[][];
    const debtAppendixRow = appendixRows.find((r) => r[2] === 'Eks Anggota Kliring PDF');
    expect(debtAppendixRow).toBeDefined();
    expect(debtAppendixRow![3]).toBe('Keluar — Sisa Kliring');
    expect(debtAppendixRow![9]).toContain('Sisa Kliring: Rp 850.000');

    autoTableCalls.length = 0;
    exportMonthlyMemberAttachmentsLandscapePdf({
      snapshot,
      memberSummaries: allMembers,
      mode: 'ALL',
      autoSave: false,
    });

    expect(autoTableCalls).toHaveLength(2);
    const table3ARows = autoTableCalls[0].options.body as string[][];
    expect(table3ARows.find((r) => r[3] === 'Eks Anggota Kliring PDF')).toBeUndefined();

    const table3BRows = autoTableCalls[1].options.body as string[][];
    const debt3BRow = table3BRows.find((r) => r[3] === 'Eks Anggota Kliring PDF');
    expect(debt3BRow).toBeDefined();
    expect(debt3BRow![5]).toBe('Keluar — Sisa Kliring');
    expect(debt3BRow![6]).toContain('Sisa Kliring: Rp 850.000');
  });
});
