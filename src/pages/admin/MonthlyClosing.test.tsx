import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MonthlyClosingRecord,
  MonthlyClosingSnapshot,
  MonthlyMemberSummaryRecord,
  MonthlyMemberSummaryRow,
} from '../../services/monthlyClosingService';

const {
  mockGetKoperasiProfile,
  mockExportMonthlyClosingPdf,
  mockExportMonthlyMemberAttachmentsLandscapePdf,
  mockExportMonthlyClosingExcel,
  mockGetMonthlyMemberSummaries,
  mockCalculateMonthlySnapshot,
  mockGetMonthlyClosingsByYear,
  mockSaveMonthlyClosing,
} = vi.hoisted(() => ({
  mockGetKoperasiProfile: vi.fn(),
  mockExportMonthlyClosingPdf: vi.fn(),
  mockExportMonthlyMemberAttachmentsLandscapePdf: vi.fn(),
  mockExportMonthlyClosingExcel: vi.fn(),
  mockGetMonthlyMemberSummaries: vi.fn(),
  mockCalculateMonthlySnapshot: vi.fn(),
  mockGetMonthlyClosingsByYear: vi.fn(),
  mockSaveMonthlyClosing: vi.fn(),
}));

vi.mock('../../components/layout/AdminLayout', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-layout">{children}</div>
  ),
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
    showConfirm: vi.fn().mockResolvedValue(true),
    showAlert: vi.fn(),
  }),
}));

vi.mock('../../services/settingsService', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: mockGetKoperasiProfile,
  };
});

vi.mock('../../utils/monthlyClosingPdfExporter', () => ({
  exportMonthlyClosingPdf: mockExportMonthlyClosingPdf,
  exportMonthlyMemberAttachmentsLandscapePdf: mockExportMonthlyMemberAttachmentsLandscapePdf,
}));

vi.mock('../../utils/monthlyClosingExcelExporter', () => ({
  exportMonthlyClosingExcel: mockExportMonthlyClosingExcel,
}));

vi.mock('../../services/monthlyClosingService', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../services/monthlyClosingService')>();
  return {
    ...actual,
    getMonthlyMemberSummaries: mockGetMonthlyMemberSummaries,
    calculateMonthlySnapshot: mockCalculateMonthlySnapshot,
    getMonthlyClosingsByYear: mockGetMonthlyClosingsByYear,
    saveMonthlyClosing: mockSaveMonthlyClosing,
  };
});

import MonthlyClosing, {
  downloadMonthlyRowPdf,
  filterAndSummarizeMemberRows,
  printCurrentMonthlyPdf,
} from './MonthlyClosing';

const sampleMembers: MonthlyMemberSummaryRow[] = [
  {
    memberId: 'm-1',
    memberNrp: '000101',
    memberName: 'Budi Santoso',
    satker: 'PITU',
    nomorReferensi: 'REF-001',
    memberStatus: 'ACTIVE',
    openingPokok: 500_000,
    inPokok: 0,
    outPokok: 0,
    closingPokok: 500_000,
    openingWajib: 2_300_000,
    inWajib: 200_000,
    outWajib: 0,
    closingWajib: 2_500_000,
    openingBelanja: 900_000,
    inBelanja: 100_000,
    outBelanja: 0,
    closingBelanja: 1_000_000,
    openingLebaran: 500_000,
    inLebaran: 100_000,
    outLebaran: 0,
    closingLebaran: 600_000,
    closingSavingsTotal: 4_600_000,
    openingLoan: 3_500_000,
    newLoan: 0,
    paidLoan: 300_000,
    closingLoan: 3_200_000,
    openingStoreCredit: 300_000,
    newStoreCredit: 250_000,
    paidStoreCredit: 100_000,
    closingStoreCredit: 450_000,
    monthlyShopping: 650_000,
    ytdShopping: 4_200_000,
    monthlyLoanMargin: 75_000,
    ytdLoanMargin: 600_000,
  },
  {
    memberId: 'm-2',
    memberNrp: '000102',
    memberName: 'Siti Rahayu',
    satker: 'NGAWI',
    nomorReferensi: 'REF-002',
    memberStatus: 'ACTIVE',
    openingPokok: 500_000,
    inPokok: 0,
    outPokok: 0,
    closingPokok: 500_000,
    openingWajib: 1_300_000,
    inWajib: 200_000,
    outWajib: 0,
    closingWajib: 1_500_000,
    openingBelanja: 650_000,
    inBelanja: 100_000,
    outBelanja: 0,
    closingBelanja: 750_000,
    openingLebaran: 300_000,
    inLebaran: 100_000,
    outLebaran: 0,
    closingLebaran: 400_000,
    closingSavingsTotal: 3_150_000,
    openingLoan: 2_000_000,
    newLoan: 0,
    paidLoan: 200_000,
    closingLoan: 1_800_000,
    openingStoreCredit: 200_000,
    newStoreCredit: 150_000,
    paidStoreCredit: 100_000,
    closingStoreCredit: 250_000,
    monthlyShopping: 400_000,
    ytdShopping: 2_800_000,
    monthlyLoanMargin: 50_000,
    ytdLoanMargin: 450_000,
  },
  {
    memberId: 'm-3',
    memberNrp: '000103',
    memberName: 'Andi Wijaya',
    memberStatus: 'RESIGNED',
    openingPokok: 500_000,
    inPokok: 0,
    outPokok: 500_000,
    closingPokok: 0,
    openingWajib: 1_200_000,
    inWajib: 0,
    outWajib: 1_200_000,
    closingWajib: 0,
    openingBelanja: 0,
    inBelanja: 0,
    outBelanja: 0,
    closingBelanja: 0,
    openingLebaran: 0,
    inLebaran: 0,
    outLebaran: 0,
    closingLebaran: 0,
    closingSavingsTotal: 0,
    openingLoan: 500_000,
    newLoan: 0,
    paidLoan: 500_000,
    closingLoan: 0,
    openingStoreCredit: 100_000,
    newStoreCredit: 0,
    paidStoreCredit: 100_000,
    closingStoreCredit: 0,
    monthlyShopping: 0,
    ytdShopping: 1_100_000,
    monthlyLoanMargin: 25_000,
    ytdLoanMargin: 150_000,
  },
];

const sampleSnapshot: MonthlyClosingSnapshot = {
  fiscalYear: 2026,
  periodMonth: 11,
  cutoffDate: '2026-11-30',
  openingCashBalance: 12_000_000,
  monthlyCashIn: 4_500_000,
  monthlyCashOut: 2_800_000,
  closingCashBalance: 13_700_000,
  totalSavingsBalance: 7_750_000,
  savingsPokok: 1_000_000,
  savingsWajib: 4_000_000,
  savingsBelanja: 1_750_000,
  savingsLebaran: 1_000_000,
  activeLoanCount: 2,
  totalLoanReceivable: 5_000_000,
  totalStoreCreditReceivable: 700_000,
  inventoryValuation: 6_500_000,
  monthlyRevenue: 9_000_000,
  monthlyCogs: 7_200_000,
  monthlyGrossProfit: 1_800_000,
  monthlyFinancingMargin: 150_000,
  monthlyOpnameImpact: 0,
  monthlyOpex: 600_000,
  monthlyNetShu: 1_350_000,
  ytdRevenue: 85_000_000,
  ytdCogs: 68_000_000,
  ytdGrossProfit: 17_000_000,
  ytdFinancingMargin: 1_200_000,
  ytdOpnameImpact: 0,
  ytdOpex: 5_200_000,
  ytdNetShu: 13_000_000,
  memberSummaries: sampleMembers,
  rollForwardSource: {
    fiscalYear: 2026,
    periodMonth: 10,
    mode: 'roll_forward',
  },
};

const sampleClosingRecord: MonthlyClosingRecord = {
  id: 'mc-2026-11',
  fiscal_year: 2026,
  period_month: 11,
  cutoff_date: '2026-11-30',
  opening_cash_balance: 12_000_000,
  monthly_cash_in: 4_500_000,
  monthly_cash_out: 2_800_000,
  closing_cash_balance: 13_700_000,
  total_savings_balance: 7_750_000,
  savings_pokok: 1_000_000,
  savings_wajib: 4_000_000,
  savings_belanja: 1_750_000,
  savings_lebaran: 1_000_000,
  active_loan_count: 2,
  total_loan_receivable: 5_000_000,
  total_store_credit_receivable: 700_000,
  inventory_valuation: 6_500_000,
  monthly_revenue: 9_000_000,
  monthly_cogs: 7_200_000,
  monthly_financing_margin: 150_000,
  monthly_opname_impact: 0,
  monthly_opex: 600_000,
  monthly_net_shu: 1_350_000,
  ytd_revenue: 85_000_000,
  ytd_cogs: 68_000_000,
  ytd_financing_margin: 1_200_000,
  ytd_opname_impact: 0,
  ytd_opex: 5_200_000,
  ytd_net_shu: 13_000_000,
  minutes_number: 'BA-EVAL/2026/11',
  meeting_date: '2026-11-30',
  attendees: 'Ketua, Bendahara, Sekretaris',
  evaluation_notes: 'Rekap estafet berjalan lancar.',
  approved_by: 'admin-1',
  approved_at: '2026-11-30T16:00:00Z',
  updated_at: '2026-11-30T16:00:00Z',
};

const toMemberSummaryRecord = (
  row: MonthlyMemberSummaryRow,
  index: number
): MonthlyMemberSummaryRecord => ({
  id: `mms-${index + 1}`,
  monthly_closing_id: 'mc-2026-11',
  fiscal_year: 2026,
  period_month: 11,
  member_id: row.memberId,
  member_nrp: row.memberNrp,
  member_name: row.memberName,
  member_status: row.memberStatus,
  opening_pokok: row.openingPokok,
  in_pokok: row.inPokok,
  out_pokok: row.outPokok,
  closing_pokok: row.closingPokok,
  opening_wajib: row.openingWajib,
  in_wajib: row.inWajib,
  out_wajib: row.outWajib,
  closing_wajib: row.closingWajib,
  opening_belanja: row.openingBelanja,
  in_belanja: row.inBelanja,
  out_belanja: row.outBelanja,
  closing_belanja: row.closingBelanja,
  opening_lebaran: row.openingLebaran,
  in_lebaran: row.inLebaran,
  out_lebaran: row.outLebaran,
  closing_lebaran: row.closingLebaran,
  closing_savings_total: row.closingSavingsTotal,
  opening_loan: row.openingLoan,
  new_loan: row.newLoan,
  paid_loan: row.paidLoan,
  closing_loan: row.closingLoan,
  opening_store_credit: row.openingStoreCredit,
  new_store_credit: row.newStoreCredit,
  paid_store_credit: row.paidStoreCredit,
  closing_store_credit: row.closingStoreCredit,
  monthly_shopping: row.monthlyShopping,
  ytd_shopping: row.ytdShopping,
  monthly_loan_margin: row.monthlyLoanMargin,
  ytd_loan_margin: row.ytdLoanMargin,
  created_at: '2026-11-30T16:00:00Z',
  updated_at: '2026-11-30T16:00:00Z',
});

describe('MonthlyClosing Page Component & Helpers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetKoperasiProfile.mockResolvedValue({
      nama_koperasi: 'KOPERASI PRIMKOPPOL',
      alamat: 'Jl. Test No. 1',
      telepon: '0354-123456',
    });
  });

  it('renders Member Breakdown Panel, badges, 4 savings columns, totals footer, roll-forward badge, and Excel export button', () => {
    const html = renderToStaticMarkup(
      <MonthlyClosing
        initialFiscalYear={2026}
        initialPeriodMonth={11}
        initialSnapshot={sampleSnapshot}
        initialClosings={[sampleClosingRecord]}
        initialMemberSummaries={sampleMembers}
      />
    );

    // Header & Roll-forward indicator + Excel Export button
    expect(html).toContain('Estafet dari Oktober 2026');
    expect(html).toContain('Ekspor Excel (.xlsx)');
    expect(html).toContain('Cetak Berita Acara (PDF)');

    // Panel 3 title, toolbar & split cards 3A & 3B
    expect(html).toContain('Rincian Posisi Keuangan per Anggota Akhir Bulan (2026-11-30)');
    expect(html).toContain('data-testid="member-savings-table-card"');
    expect(html).toContain('data-testid="member-receivables-table-card"');
    expect(html).toContain('3A. Rincian Posisi Simpanan Anggota (Saldo &gt; 0)');
    expect(html).toContain(
      '3B. Rincian Kewajiban Pinjaman, Bon Toko, &amp; Talangan Gagal Debet (Tagihan &gt; 0)'
    );
    expect(html).toContain('Unduh PDF Lampiran (Landscape)');
    expect(html).toContain('Unduh PDF Simpanan (Landscape)');
    expect(html).toContain('Unduh PDF Kewajiban (Landscape)');
    expect(html).toContain('Simp. Pokok');
    expect(html).toContain('Simp. Wajib');
    expect(html).toContain('Simp. Belanja');
    expect(html).toContain('Simp. Lebaran');
    expect(html).toContain('Total Simpanan');
    expect(html).toContain('Sisa Pinjaman');
    expect(html).toContain('Sisa Bon Toko');
    expect(html).toContain('Talangan Gagal Debet');
    expect(html).toContain('Total Kewajiban');

    // Member rows, NRP, Names, Satker badges, and Status badges (Andi Wijaya with 0 savings & 0 receivables is filtered out)
    expect(html).toContain('Cari No. Ref, NRP, Nama, atau Satker...');
    expect(html).toContain('aria-label="Filter Satker"');
    expect(html).toContain('Semua Satker (3)');
    expect(html).toContain('000101');
    expect(html).toContain('Budi Santoso');
    expect(html).toContain('>PITU<');
    expect(html).toContain('Ref: REF-001');
    expect(html).toContain('000102');
    expect(html).toContain('Siti Rahayu');
    expect(html).toContain('>NGAWI<');
    expect(html).not.toContain('Andi Wijaya');
    expect(html).toContain('>Aktif<');

    // Savings, Loan, Store Credit figures & TOTAL SIMPANAN / TOTAL KEWAJIBAN footers
    expect(html).toContain('4.600.000');
    expect(html).toContain('3.150.000');
    expect(html).toContain('3.200.000');
    expect(html).toContain('450.000');
    expect(html).toContain('3.650.000');
    expect(html).toContain('2.050.000');
    expect(html).toContain('TOTAL SIMPANAN');
    expect(html).toContain('TOTAL KEWAJIBAN');
    expect(html).toContain('7.750.000');
    expect(html).toContain('5.000.000');
    expect(html).toContain('700.000');
    expect(html).toContain('5.700.000');

    // Pagination & page size options (10/25/50/100) for non-zero filtered tables
    expect(html).toContain('10 / hal');
    expect(html).toContain('25 / hal');
    expect(html).toContain('50 / hal');
    expect(html).toContain('100 / hal');
    expect(html).toContain('Menampilkan 1–2 dari 2 anggota');

    // Section 1 Balanced Neraca Panel (Aktiva = Passiva)
    expect(html).toContain('data-testid="monthly-balance-sheet-panel"');
    expect(html).toContain('data-testid="monthly-balance-status-badge"');
    expect(html).toContain('BALANCE 100% • Aktiva = Passiva');
    expect(html).toContain('SISI AKTIVA (Harta Lancar)');
    expect(html).toContain('SISI PASSIVA (Kewajiban &amp; Ekuitas Modal)');
    expect(html).toContain('Modal Awal &amp; Cadangan Koperasi');
    expect(html).toContain('SHU Tahun Berjalan (YTD)');
    expect(html).toContain('Hutang Dagang Supplier');
    expect(html).toContain('TOTAL AKTIVA');
    expect(html).toContain('TOTAL PASSIVA');
    expect(html).toContain('Rp 25.900.000');
    expect(html).toContain('Rp 5.150.000');

    // Section numbering 4 (Form) and 5 (Archive Table)
    expect(html).toContain('4. Pengesahan &amp; Notulensi Rapat Evaluasi Bulanan');
    expect(html).toContain('5. Arsip Rekap Bulanan Tahun Buku 2026');
  });

  it('renders negative Modal Awal & Cadangan Koperasi cleanly while preserving BALANCE 100% Aktiva = Passiva', () => {
    const deficitEquitySnapshot: MonthlyClosingSnapshot = {
      ...sampleSnapshot,
      closingCashBalance: 1_000_000,
      totalLoanReceivable: 1_000_000,
      totalStoreCreditReceivable: 200_000,
      inventoryValuation: 800_000,
      totalSavingsBalance: 4_000_000,
      ytdNetShu: 500_000,
    };

    const html = renderToStaticMarkup(
      <MonthlyClosing
        initialFiscalYear={2026}
        initialPeriodMonth={11}
        initialSnapshot={deficitEquitySnapshot}
        initialClosings={[sampleClosingRecord]}
        initialMemberSummaries={sampleMembers}
      />
    );

    expect(html).toContain('BALANCE 100% • Aktiva = Passiva');
    expect(html).toContain('Rp 3.000.000');
    expect(html).toContain('- Rp 1.500.000');
  });

  it('filters member rows by NRP/Name and status while preserving allTotals consistent with snapshot', () => {
    const allRes = filterAndSummarizeMemberRows(sampleMembers, '', 'ALL');
    expect(allRes.filteredRows).toHaveLength(3);
    expect(allRes.allTotals).toEqual({
      count: 3,
      pokok: sampleSnapshot.savingsPokok,
      wajib: sampleSnapshot.savingsWajib,
      belanja: sampleSnapshot.savingsBelanja,
      lebaran: sampleSnapshot.savingsLebaran,
      savingsTotal: sampleSnapshot.totalSavingsBalance,
      loan: sampleSnapshot.totalLoanReceivable,
      storeCredit: sampleSnapshot.totalStoreCreditReceivable,
      failedDebit: 0,
      totalReceivables:
        sampleSnapshot.totalLoanReceivable + sampleSnapshot.totalStoreCreditReceivable,
    });

    const nrpSearchRes = filterAndSummarizeMemberRows(sampleMembers, '000102', 'ALL');
    expect(nrpSearchRes.filteredRows.map((r) => r.memberId)).toEqual(['m-2']);
    expect(nrpSearchRes.filteredTotals.savingsTotal).toBe(3_150_000);
    expect(nrpSearchRes.allTotals.savingsTotal).toBe(sampleSnapshot.totalSavingsBalance);

    const nameSearchRes = filterAndSummarizeMemberRows(sampleMembers, 'budi', 'ACTIVE');
    expect(nameSearchRes.filteredRows.map((r) => r.memberId)).toEqual(['m-1']);
    expect(nameSearchRes.filteredTotals.loan).toBe(3_200_000);
    expect(nameSearchRes.allTotals.loan).toBe(sampleSnapshot.totalLoanReceivable);

    const resignedRes = filterAndSummarizeMemberRows(sampleMembers, '', 'RESIGNED');
    expect(resignedRes.filteredRows.map((r) => r.memberId)).toEqual(['m-3']);
    expect(resignedRes.filteredTotals.savingsTotal).toBe(0);
    expect(resignedRes.allTotals.savingsTotal).toBe(sampleSnapshot.totalSavingsBalance);

    const satkerSearchRes = filterAndSummarizeMemberRows(sampleMembers, 'pitu', 'ALL');
    expect(satkerSearchRes.filteredRows.map((r) => r.memberId)).toEqual(['m-1']);
    expect(satkerSearchRes.filteredTotals.savingsTotal).toBe(4_600_000);
    expect(satkerSearchRes.allTotals.savingsTotal).toBe(sampleSnapshot.totalSavingsBalance);

    const refSearchRes = filterAndSummarizeMemberRows(sampleMembers, 'REF-002', 'ALL');
    expect(refSearchRes.filteredRows.map((r) => r.memberId)).toEqual(['m-2']);
    expect(refSearchRes.filteredTotals.loan).toBe(1_800_000);

    const satkerDropdownRes = filterAndSummarizeMemberRows(sampleMembers, '', 'ALL', 'NGAWI');
    expect(satkerDropdownRes.filteredRows.map((r) => r.memberId)).toEqual(['m-2']);
    expect(satkerDropdownRes.filteredTotals.storeCredit).toBe(250_000);

    const unassignedSatkerRes = filterAndSummarizeMemberRows(sampleMembers, '', 'ALL', 'UNASSIGNED');
    expect(unassignedSatkerRes.filteredRows.map((r) => r.memberId)).toEqual(['m-3']);
  });

  it('forwards memberSummaries in printCurrentMonthlyPdf from active snapshot', async () => {
    await printCurrentMonthlyPdf({
      snapshot: sampleSnapshot,
      record: sampleClosingRecord,
      minutesNumber: 'BA-EVAL/2026/11',
      meetingDate: '2026-11-30',
      attendees: 'Ketua, Bendahara',
      evaluationNotes: 'Catatan rapat',
    });

    expect(mockExportMonthlyClosingPdf).toHaveBeenCalledTimes(1);
    const arg = mockExportMonthlyClosingPdf.mock.calls[0][0];
    expect(arg.snapshot).toBe(sampleSnapshot);
    expect(arg.memberSummaries).toEqual(sampleMembers);
    expect(arg.autoSave).toBe(true);
  });

  it('downloadMonthlyRowPdf loads archived member summaries and builds reconciled snapshot for Phase-98 archive', async () => {
    const archivedRecords = sampleMembers.map(toMemberSummaryRecord);
    mockGetMonthlyMemberSummaries.mockResolvedValueOnce(archivedRecords);

    await downloadMonthlyRowPdf({
      rec: sampleClosingRecord,
      currentPeriodMonth: 12,
      currentSnapshot: null,
    });

    expect(mockGetMonthlyMemberSummaries).toHaveBeenCalledWith(2026, 11);
    expect(mockCalculateMonthlySnapshot).toHaveBeenCalledWith(2026, 11);
    expect(mockExportMonthlyClosingPdf).toHaveBeenCalledTimes(1);

    const arg = mockExportMonthlyClosingPdf.mock.calls[0][0];
    expect(arg.record).toBe(sampleClosingRecord);
    expect(arg.memberSummaries).toHaveLength(3);
    expect(arg.memberSummaries[0].memberNrp).toBe('000101');
    expect(arg.snapshot.ytdRevenue).toBe(85_000_000);
    expect(arg.snapshot.ytdGrossProfit).toBe(17_000_000);
    expect(arg.snapshot.memberSummaries).toEqual(arg.memberSummaries);
    expect(arg.autoSave).toBe(true);
  });

  it('downloadMonthlyRowPdf falls back to rowSnapshot.memberSummaries when archived member rows are empty or record is pre-Phase-98', async () => {
    // Case 1: Empty archived member summaries -> fallback to calculated rowSnapshot.memberSummaries
    mockGetMonthlyMemberSummaries.mockResolvedValueOnce([]);
    mockCalculateMonthlySnapshot.mockResolvedValueOnce(sampleSnapshot);

    await downloadMonthlyRowPdf({
      rec: sampleClosingRecord,
      currentPeriodMonth: 10,
      currentSnapshot: null,
    });

    expect(mockExportMonthlyClosingPdf).toHaveBeenCalledTimes(1);
    const call1 = mockExportMonthlyClosingPdf.mock.calls[0][0];
    expect(call1.snapshot).toBe(sampleSnapshot);
    expect(call1.memberSummaries).toEqual(sampleMembers);

    // Case 2: Pre-Phase-98 record (ytd_revenue === undefined) with matching currentSnapshot -> reuses currentSnapshot
    mockCalculateMonthlySnapshot.mockClear();
    const legacyRecord: MonthlyClosingRecord = {
      ...sampleClosingRecord,
      ytd_revenue: undefined,
      ytd_cogs: undefined,
      ytd_financing_margin: undefined,
      ytd_opname_impact: undefined,
      ytd_opex: undefined,
    };
    mockGetMonthlyMemberSummaries.mockResolvedValueOnce([]);

    await downloadMonthlyRowPdf({
      rec: legacyRecord,
      currentPeriodMonth: 11,
      currentSnapshot: sampleSnapshot,
    });

    expect(mockCalculateMonthlySnapshot).not.toHaveBeenCalled();
    expect(mockExportMonthlyClosingPdf).toHaveBeenCalledTimes(2);
    const call2 = mockExportMonthlyClosingPdf.mock.calls[1][0];
    expect(call2.snapshot).toBe(sampleSnapshot);
    expect(call2.memberSummaries).toEqual(sampleMembers);
    expect(call2.autoSave).toBe(true);
  });

  it('renders empty state and hides roll-forward badge in bootstrap mode', () => {
    const bootstrapSnapshot: MonthlyClosingSnapshot = {
      ...sampleSnapshot,
      memberSummaries: [],
      rollForwardSource: {
        fiscalYear: 2026,
        periodMonth: 11,
        mode: 'bootstrap',
      },
    };

    const html = renderToStaticMarkup(
      <MonthlyClosing
        initialFiscalYear={2026}
        initialPeriodMonth={11}
        initialSnapshot={bootstrapSnapshot}
        initialClosings={[]}
        initialMemberSummaries={[]}
      />
    );

    expect(html).toContain('Belum Direkap');
    expect(html).not.toContain('data-testid="roll-forward-badge"');
    expect(html).toContain('Tidak ada anggota dengan saldo simpanan &gt; 0 pada periode ini.');
    expect(html).toContain(
      'Tidak ada anggota dengan tagihan pinjaman, bon toko, atau gagal debet &gt; 0 pada periode ini.'
    );
    expect(html).toContain('Menampilkan 0–0 dari 0 anggota');
  });

  it('renders Talangan Gagal Debet, activeLoanTypes sub-badges, and separates savings-only vs receivables-only members', () => {
    const richMembers: MonthlyMemberSummaryRow[] = [
      {
        ...sampleMembers[0],
        closingLoan: 2_200_000,
        activeLoanTypes: [
          { typeName: 'Reguler', remaining: 1_500_000 },
          { typeName: 'Pembiayaan Barang', remaining: 700_000 },
        ],
        closingStoreCredit: 300_000,
        closingFailedDebit: 250_000,
        closingTotalReceivables: 2_750_000,
      },
      {
        ...sampleMembers[1],
        closingLoan: 0,
        closingStoreCredit: 0,
        closingFailedDebit: 0,
      },
      {
        ...sampleMembers[2],
        memberStatus: 'RESIGNED',
        closingSavingsTotal: 0,
        closingPokok: 0,
        closingWajib: 0,
        closingBelanja: 0,
        closingLebaran: 0,
        closingLoan: 0,
        closingStoreCredit: 0,
        closingFailedDebit: 150_000,
        closingTotalReceivables: 150_000,
      },
    ];

    const richSnapshot: MonthlyClosingSnapshot = {
      ...sampleSnapshot,
      totalLoanReceivable: 2_200_000,
      totalStoreCreditReceivable: 300_000,
      totalFailedDebitReceivable: 400_000,
      memberSummaries: richMembers,
    };

    const html = renderToStaticMarkup(
      <MonthlyClosing
        initialFiscalYear={2026}
        initialPeriodMonth={11}
        initialSnapshot={richSnapshot}
        initialClosings={[sampleClosingRecord]}
        initialMemberSummaries={richMembers}
      />
    );

    expect(html).toContain('Reguler: Rp 1.500.000');
    expect(html).toContain('Pembiayaan Barang: Rp 700.000');
    expect(html).toContain('Rp 250.000');
    expect(html).toContain('Rp 2.750.000');
    expect(html).toContain('Rp 150.000');
    expect(html).toContain('Rp 400.000');
    expect(html).toContain('Rp 2.900.000');
    // Andi Wijaya has 0 savings so appears only in 3B (2 anggota in 3A, 2 anggota in 3B)
    expect(html).toContain('Andi Wijaya');
  });

  it('renders 3-status filter/badges, RESIGNED_DEBT Sisa Kliring in Tabel 3B, and Titipan SHU Belum Diambil in Neraca Passiva', () => {
    const resignedDebtMember: MonthlyMemberSummaryRow = {
      ...sampleMembers[2],
      memberId: 'm-debt-1',
      memberNrp: '000999',
      memberName: 'Darmawan Eks',
      satker: 'NGAWI',
      memberStatus: 'RESIGNED_DEBT',
      closingPokok: 0,
      closingWajib: 0,
      closingBelanja: 0,
      closingLebaran: 0,
      closingSavingsTotal: 0,
      closingLoan: 750_000,
      closingSisaKliring: 750_000,
      activeLoanTypes: [
        {
          typeId: null,
          typeCode: 'SISA_KLIRING',
          typeName: 'Sisa Kliring Anggota Keluar',
          remaining: 750_000,
        },
      ],
      closingStoreCredit: 0,
      closingFailedDebit: 0,
      closingTotalReceivables: 750_000,
    };

    const threeStatusMembers: MonthlyMemberSummaryRow[] = [
      sampleMembers[0],
      {
        ...sampleMembers[1],
        closingLoan: 0,
        closingStoreCredit: 0,
        closingFailedDebit: 0,
        closingTotalReceivables: 0,
      },
      resignedDebtMember,
    ];

    const filterRes = filterAndSummarizeMemberRows(threeStatusMembers, '', 'RESIGNED_DEBT');
    expect(filterRes.filteredRows.map((r) => r.memberId)).toEqual(['m-debt-1']);
    expect(filterRes.filteredTotals.loan).toBe(750_000);

    const balancedSnapshot: MonthlyClosingSnapshot = {
      ...sampleSnapshot,
      totalLoanReceivable: 3_950_000,
      totalSisaKliringReceivable: 750_000,
      totalStoreCreditReceivable: 450_000,
      shuAccruedPayable: 600_000,
      memberSummaries: threeStatusMembers,
    };

    const html = renderToStaticMarkup(
      <MonthlyClosing
        initialFiscalYear={2026}
        initialPeriodMonth={11}
        initialSnapshot={balancedSnapshot}
        initialClosings={[sampleClosingRecord]}
        initialMemberSummaries={threeStatusMembers}
      />
    );

    expect(html).toContain('<option value="RESIGNED_DEBT">Keluar — Sisa Kliring</option>');
    expect(html).toContain('<option value="RESIGNED">Keluar (Kliring)</option>');
    expect(html).toContain('>Keluar — Sisa Kliring<');
    expect(html).toContain('Sisa Kliring: Rp 750.000');
    expect(html).toContain('Termasuk Sisa Kliring Eks-Anggota: Rp 750.000');
    expect(html).toContain('Titipan SHU Belum Diambil');
    expect(html).toContain('data-testid="monthly-balance-shu-accrued-payable"');
    expect(html).toContain('Rp 600.000');
    expect(html).toContain('BALANCE 100% • Aktiva = Passiva');
  });
});
