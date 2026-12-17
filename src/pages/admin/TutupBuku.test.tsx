import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import TutupBuku, { exportMonthlyArchiveRowPdf } from './TutupBuku';
import {
  createDefaultRatSettings,
  type YearEndClosingPreview,
} from '../../services/yearEndClosingService';
import {
  calculateMonthlySnapshot,
  getMonthlyMemberSummaries,
  MONTH_NAMES_ID,
  type MonthlyClosingRecord,
  type MonthlyMemberSummaryRecord,
} from '../../services/monthlyClosingService';
import { exportMonthlyClosingPdf } from '../../utils/monthlyClosingPdfExporter';
import { getKoperasiProfile } from '../../services/settingsService';
import { hydrateRatPreviewWithCachedMembers } from '../../utils/closingArchiveCache';
import { markDataOrigin } from '../../utils/dataOrigin';
import {
  SHU_SHEET_RECIPIENTS,
  exportMemberShuExcel,
  exportMemberShuPdf,
} from '../../utils/shuDistributionExporter';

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
  const actual = await importOriginal<typeof import('../../services/settingsService')>();
  return {
    ...actual,
    getKoperasiProfile: vi.fn().mockResolvedValue(actual.DEFAULT_KOPERASI_PROFILE),
  };
});

vi.mock('../../services/monthlyClosingService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/monthlyClosingService')>();
  return {
    ...actual,
    getMonthlyMemberSummaries: vi.fn(actual.getMonthlyMemberSummaries),
    calculateMonthlySnapshot: vi.fn(actual.calculateMonthlySnapshot),
  };
});

vi.mock('../../utils/monthlyClosingPdfExporter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/monthlyClosingPdfExporter')>();
  return {
    ...actual,
    exportMonthlyClosingPdf: vi.fn((params) =>
      actual.exportMonthlyClosingPdf({ ...params, autoSave: false })
    ),
  };
});

const samplePreview: YearEndClosingPreview = {
  fiscalYear: 2026,
  closingDate: '2026-12-31',
  openingNextYearDate: '2027-01-01',
  isClosed: false,
  closingRecord: null,
  closingCashBalance: 75_000_000,
  postShuCashBalance: 69_000_000,
  closingLoanReceivable: 18_000_000,
  closingStoreReceivable: 4_500_000,
  closingMemberSavings: 60_000_000,
  postShuMemberSavings: 60_000_000,
  grossSales: 90_000_000,
  cogs: 70_000_000,
  grossProfit: 20_000_000,
  goodsFinancingMargin: 3_000_000,
  opex: 13_000_000,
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
  totalDistributedToMembers: 6_000_000,
  totalAllMembersSavings: 60_000_000,
  totalAllMembersTransactions: 20_000_000,
  memberRows: [
    {
      memberId: 'm-1',
      nrp: '000101',
      nama: 'Budi Santoso',
      totalSavingsContribution: 40_000_000,
      totalTransactionContribution: 15_000_000,
      jasaModalAmount: 1_200_000,
      jasaUsahaAmount: 3_150_000,
      totalShuReceived: 4_350_000,
    },
    {
      memberId: 'm-2',
      nrp: '000102',
      nama: 'Ani Wijaya',
      totalSavingsContribution: 20_000_000,
      totalTransactionContribution: 5_000_000,
      jasaModalAmount: 600_000,
      jasaUsahaAmount: 1_050_000,
      totalShuReceived: 1_650_000,
    },
  ],
};

describe('TutupBuku Page Component (SSR)', () => {
  it('renders inline RAT settings panel, validation badges, 4 real-account cards, and member SHU rows', () => {
    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
      />
    );

    expect(html).toContain('Tutup Buku Akhir Tahun &amp; Pembagian SHU (RAT)');
    expect(html).toContain('TAHUN BUKU AKTIF / TERBUKA');
    expect(html).toContain('1. ALOKASI SHU SESUAI AD/ART (TOTAL HARUS 100%)');
    expect(html).toContain('Total Alokasi: 100%');
    expect(html).toContain('Cadangan Modal (%)');
    expect(html).toContain('Anggota Peminjam (%)');
    expect(html).toContain('Anggota Penyimpan (%)');
    expect(html).toContain('Dana Pengurus (%)');
    expect(html).toContain('Dana Karyawan (%)');
    expect(html).toContain('Dana Sosial (%)');
    expect(html).toContain('Dana Pendidikan (%)');
    expect(html).toContain('Dibayarkan Tunai / Transfer (Kas Keluar)');
    expect(html).toContain('Dikreditkan ke Simpanan Anggota (Non-Tunai)');

    expect(html).toContain('Saldo Kas Akhir Brankas');
    expect(html).toContain('Saldo Simpanan Anggota');
    expect(html).toContain('Sisa Piutang Pinjaman');
    expect(html).toContain('Sisa Piutang Bon Toko');
    expect(html).toContain('75.000.000');
    expect(html).toContain('60.000.000');

    expect(html).toContain('Budi Santoso');
    expect(html).toContain('Ani Wijaya');
    expect(html).toContain('Eksekusi Tutup Buku Tahun 2026 &amp; Buka Saldo Awal 2027');
  });

  it('displays red validation alert and disables execution when RAT percentages do not total 100%', () => {
    const invalidSettings = {
      ...createDefaultRatSettings(2026),
      reserve_fund_pct: 35, // 35+30+25+10+5+5+5 = 115%
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={invalidSettings}
        initialPreview={samplePreview}
      />
    );

    expect(html).toContain('Total Alokasi: 115%');
    expect(html).toContain('data-testid="rat-validation-error"');
    expect(html).toMatch(/data-testid="execute-closing-cta-btn"[^>]*disabled=""/);
  });

  it('renders confirmation modal when initialConfirmModalOpen is true', () => {
    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
        initialConfirmModalOpen={true}
      />
    );

    expect(html).toContain('Konfirmasi Tutup Buku Tahun 2026 &amp; Buka Saldo Awal 2027');
    expect(html).toContain('Ya, Eksekusi Tutup Buku Sekarang');
    expect(html).toContain('69.500.000');
  });

  it('renders CLOSED locked banner and history table when fiscal year is already closed', () => {
    const closedRecord = {
      id: 'closing-2026',
      fiscal_year: 2026,
      closing_date: '2026-12-31',
      opening_next_year_date: '2027-01-01',
      closing_cash_balance: 75_000_000,
      closing_loan_receivable: 18_000_000,
      closing_store_receivable: 4_500_000,
      closing_member_savings: 60_000_000,
      net_shu_amount: 10_000_000,
      reserve_fund_amount: 4_000_000,
      member_shu_total: 6_000_000,
      other_fund_amount: 0,
      payout_method: 'CASH_PAYOUT' as const,
      status: 'CLOSED' as const,
      post_shu_cash_balance: 69_000_000,
      executed_at: '2026-12-31T23:59:00Z',
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={{ ...samplePreview, isClosed: true, closingRecord: closedRecord }}
        initialClosingsHistory={[closedRecord]}
      />
    );

    expect(html).toContain('SUDAH TUTUP BUKU (TERKUNCI)');
    expect(html).toContain('data-testid="year-closed-lock-banner"');
    expect(html).toContain('Tahun Buku 2026');
    expect(html).not.toContain('data-testid="execute-closing-cta-btn"');
  });

  it('renders 12-month Rekap Akhir Bulan reference table with partial archive soft-check and full 12/12 completeness badge', () => {
    const buildArchive = (month: number, overrides: Partial<MonthlyClosingRecord> = {}): MonthlyClosingRecord => ({
      id: `mc-${month}`,
      fiscal_year: 2026,
      period_month: month,
      cutoff_date: `2026-${String(month).padStart(2, '0')}-28`,
      opening_cash_balance: 50_000_000,
      monthly_cash_in: 10_000_000,
      monthly_cash_out: 5_000_000,
      closing_cash_balance: 75_000_000,
      total_savings_balance: 60_000_000,
      savings_pokok: 10_000_000,
      savings_wajib: 30_000_000,
      savings_belanja: 15_000_000,
      savings_lebaran: 5_000_000,
      active_loan_count: 5,
      total_loan_receivable: 18_000_000,
      total_store_credit_receivable: 4_500_000,
      inventory_valuation: 20_000_000,
      monthly_revenue: 8_000_000,
      monthly_cogs: 6_000_000,
      monthly_financing_margin: 300_000,
      monthly_opex: 1_100_000,
      monthly_net_shu: 1_200_000,
      ytd_net_shu: month * 1_200_000,
      minutes_number: `BA-EVAL/2026/${String(month).padStart(2, '0')}`,
      meeting_date: `2026-${String(month).padStart(2, '0')}-28`,
      attendees: 'Ketua, Bendahara',
      evaluation_notes: 'Evaluasi rutin',
      approved_by: 'admin-1',
      approved_at: '2026-12-31T10:00:00Z',
      updated_at: '2026-12-31T10:00:00Z',
      ...overrides,
    });

    const partialHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
        initialMonthlyArchives={[buildArchive(1), buildArchive(12)]}
      />
    );

    expect(partialHtml).toContain('Referensi Pemeriksaan: Arsip Rekap Akhir Bulan (2026)');
    expect(partialHtml).toContain('2 / 12 Bulan Disahkan');
    expect(partialHtml).toContain('Kelola Rekap Bulanan');
    expect(partialHtml).toContain('BA-EVAL/2026/01');
    expect(partialHtml).toContain('BA-EVAL/2026/12');
    expect(partialHtml).toContain('Disahkan ✓');
    expect(partialHtml).toContain('Belum Direkap');
    expect(partialHtml).toContain('/admin/tutup-bulan?year=2026&amp;month=2');
    expect(partialHtml).toContain('Saldo Kas Desember Konsisten dengan Neraca Akhir Tahun (Selisih Rp 0)');
    expect(partialHtml).not.toMatch(/data-testid="execute-closing-cta-btn"[^>]*disabled=""/);
    for (const monthName of MONTH_NAMES_ID) {
      expect(partialHtml).toContain(`${monthName} 2026`);
    }

    const all12 = Array.from({ length: 12 }, (_, i) => buildArchive(i + 1));
    const fullHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
        initialMonthlyArchives={all12}
      />
    );

    expect(fullHtml).toContain('12 / 12 Bulan Lengkap Disahkan');
    expect(fullHtml).not.toContain('Belum Direkap');
  });

  it('renders memberSnapshotSource badges for Final (December), Partial (October), and Live fallback', () => {
    const finalHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={{
          ...samplePreview,
          memberSnapshotSource: {
            source: 'monthly_member_summaries',
            fiscalYear: 2026,
            periodMonth: 12,
            cutoffDate: '2026-12-31',
          },
        }}
      />
    );
    expect(finalHtml).toContain('data-testid="shu-member-snapshot-badge"');
    expect(finalHtml).toContain('Basis SHU: Snapshot Desember 2026 (Final)');
    expect(finalHtml).toContain('bg-emerald-50');

    const partialHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={{
          ...samplePreview,
          memberSnapshotSource: {
            source: 'monthly_member_summaries',
            fiscalYear: 2026,
            periodMonth: 10,
            cutoffDate: '2026-10-31',
          },
        }}
      />
    );
    expect(partialHtml).toContain('data-testid="shu-member-snapshot-badge"');
    expect(partialHtml).toContain(
      'Basis SHU: Snapshot Oktober 2026 (Parsial — Desember belum disahkan)'
    );
    expect(partialHtml).toContain('bg-amber-50');

    const liveHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={{
          ...samplePreview,
          memberSnapshotSource: {
            source: 'live_recalculation',
          },
        }}
      />
    );
    expect(liveHtml).toContain('data-testid="shu-member-snapshot-badge"');
    expect(liveHtml).toContain('Basis SHU: Kalkulasi Live (Belum ada arsip bulanan)');
    expect(liveHtml).toContain('bg-slate-100');
  });

  it('renders nomor_referensi, satker badge, Satker filter dropdown, multi-field search, and pagination for >25 member rows', () => {
    const manyMemberRows = Array.from({ length: 30 }, (_, idx) => {
      const num = idx + 1;
      const satker = num <= 18 ? 'PITU' : num <= 28 ? 'NGAWI' : null;
      return {
        memberId: `member-${num}`,
        nrp: `NRP-${String(num).padStart(4, '0')}`,
        nama: `Anggota Ke-${String(num).padStart(2, '0')}`,
        nomor_referensi: String(250 + num),
        satker,
        totalSavingsContribution: 1_000_000,
        totalTransactionContribution: 500_000,
        jasaModalAmount: 100_000,
        jasaUsahaAmount: 50_000,
        totalShuReceived: 150_000,
      };
    });

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={{
          ...samplePreview,
          memberRows: manyMemberRows,
        }}
      />
    );

    expect(html).toContain('[251]');
    expect(html).toContain('PITU');
    expect(html).toContain('data-testid="shu-satker-filter"');
    expect(html).toContain('Semua Satker (30 Anggota)');
    expect(html).toContain('PITU (18 Anggota)');
    expect(html).toContain('NGAWI (10 Anggota)');
    expect(html).toContain('Belum Diisi Satker (2)');
    expect(html).toContain('placeholder="Cari No. Ref, NRP, Nama, atau Satker..."');

    // Default page size is 25: rows 1..25 rendered, row 26..30 not rendered on page 1
    expect(html).toContain('Anggota Ke-01');
    expect(html).toContain('Anggota Ke-25');
    expect(html).not.toContain('Anggota Ke-26');
    expect(html).not.toContain('Anggota Ke-30');

    // Pagination bar & full-filter total across all 30 members
    expect(html).toContain('data-testid="shu-pagination-bar"');
    expect(html).toContain('Menampilkan 1–25 dari 30 anggota aktif');
    expect(html).toContain('TOTAL (30 Anggota)');
  });
});

describe('exportMonthlyArchiveRowPdf helper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetches monthly_member_summaries and forwards memberSummaries to exportMonthlyClosingPdf', async () => {
    const rec: MonthlyClosingRecord = {
      id: 'mc-2026-12',
      fiscal_year: 2026,
      period_month: 12,
      cutoff_date: '2026-12-31',
      opening_cash_balance: 50_000_000,
      monthly_cash_in: 12_000_000,
      monthly_cash_out: 4_000_000,
      closing_cash_balance: 58_000_000,
      total_savings_balance: 40_000_000,
      savings_pokok: 10_000_000,
      savings_wajib: 20_000_000,
      savings_belanja: 7_000_000,
      savings_lebaran: 3_000_000,
      active_loan_count: 2,
      total_loan_receivable: 15_000_000,
      total_store_credit_receivable: 2_000_000,
      inventory_valuation: 18_000_000,
      monthly_revenue: 9_000_000,
      monthly_cogs: 6_000_000,
      monthly_financing_margin: 500_000,
      monthly_opname_impact: 0,
      monthly_opex: 1_000_000,
      monthly_net_shu: 2_500_000,
      ytd_revenue: 90_000_000,
      ytd_cogs: 60_000_000,
      ytd_financing_margin: 5_000_000,
      ytd_opname_impact: 0,
      ytd_opex: 10_000_000,
      ytd_net_shu: 25_000_000,
      minutes_number: 'BA-EVAL/2026/12',
      meeting_date: '2026-12-31',
      attendees: 'Ketua, Bendahara',
      evaluation_notes: 'Tutup buku Desember',
      approved_by: 'admin-1',
      approved_at: '2026-12-31T15:00:00Z',
      updated_at: '2026-12-31T15:00:00Z',
    };

    const archivedSummary: MonthlyMemberSummaryRecord = {
      id: 'mms-1',
      monthly_closing_id: 'mc-2026-12',
      fiscal_year: 2026,
      period_month: 12,
      member_id: 'm-1',
      member_nrp: '000101',
      member_name: 'Budi Santoso',
      member_status: 'ACTIVE',
      opening_pokok: 10_000_000,
      in_pokok: 0,
      out_pokok: 0,
      closing_pokok: 10_000_000,
      opening_wajib: 19_000_000,
      in_wajib: 1_000_000,
      out_wajib: 0,
      closing_wajib: 20_000_000,
      opening_belanja: 7_000_000,
      in_belanja: 0,
      out_belanja: 0,
      closing_belanja: 7_000_000,
      opening_lebaran: 3_000_000,
      in_lebaran: 0,
      out_lebaran: 0,
      closing_lebaran: 3_000_000,
      closing_savings_total: 40_000_000,
      opening_loan: 16_000_000,
      new_loan: 0,
      paid_loan: 1_000_000,
      closing_loan: 15_000_000,
      opening_store_credit: 2_000_000,
      new_store_credit: 0,
      paid_store_credit: 0,
      closing_store_credit: 2_000_000,
      monthly_shopping: 500_000,
      ytd_shopping: 6_000_000,
      monthly_loan_margin: 100_000,
      ytd_loan_margin: 1_200_000,
      created_at: '2026-12-31T15:00:00Z',
      updated_at: '2026-12-31T15:00:00Z',
    };

    vi.mocked(getMonthlyMemberSummaries).mockResolvedValueOnce([archivedSummary]);

    const pdf = await exportMonthlyArchiveRowPdf(rec);

    expect(getKoperasiProfile).toHaveBeenCalledTimes(1);
    expect(getMonthlyMemberSummaries).toHaveBeenCalledWith(2026, 12);
    expect(calculateMonthlySnapshot).not.toHaveBeenCalled();
    expect(exportMonthlyClosingPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        record: rec,
        autoSave: true,
        memberSummaries: [
          expect.objectContaining({
            memberId: 'm-1',
            memberNrp: '000101',
            memberName: 'Budi Santoso',
            closingSavingsTotal: 40_000_000,
            closingLoan: 15_000_000,
            closingStoreCredit: 2_000_000,
          }),
        ],
        snapshot: expect.objectContaining({
          fiscalYear: 2026,
          periodMonth: 12,
          ytdRevenue: 90_000_000,
          ytdNetShu: 25_000_000,
        }),
      })
    );
    // Page 1 (Portrait) + Page 2+ (Landscape member attachment)
    expect(pdf.getNumberOfPages()).toBeGreaterThanOrEqual(2);
  });

  it('falls back to calculateMonthlySnapshot when archive is legacy or monthly_member_summaries is empty', async () => {
    const legacyRec: MonthlyClosingRecord = {
      id: 'mc-legacy-05',
      fiscal_year: 2026,
      period_month: 5,
      cutoff_date: '2026-05-31',
      opening_cash_balance: 30_000_000,
      monthly_cash_in: 5_000_000,
      monthly_cash_out: 2_000_000,
      closing_cash_balance: 33_000_000,
      total_savings_balance: 25_000_000,
      savings_pokok: 5_000_000,
      savings_wajib: 15_000_000,
      savings_belanja: 3_000_000,
      savings_lebaran: 2_000_000,
      active_loan_count: 1,
      total_loan_receivable: 10_000_000,
      total_store_credit_receivable: 1_000_000,
      inventory_valuation: 12_000_000,
      monthly_revenue: 4_000_000,
      monthly_cogs: 2_500_000,
      monthly_financing_margin: 200_000,
      monthly_opex: 500_000,
      monthly_net_shu: 1_200_000,
      ytd_net_shu: 6_000_000,
      minutes_number: 'BA-EVAL/2026/05',
      meeting_date: '2026-05-31',
      attendees: 'Ketua',
      evaluation_notes: 'Legacy record',
      approved_by: 'admin-1',
      approved_at: '2026-05-31T15:00:00Z',
      updated_at: '2026-05-31T15:00:00Z',
    };

    const fallbackMemberRows = [
      {
        memberId: 'm-2',
        memberNrp: '000202',
        memberName: 'Ani Wijaya',
        memberStatus: 'ACTIVE' as const,
        openingPokok: 5_000_000,
        inPokok: 0,
        outPokok: 0,
        closingPokok: 5_000_000,
        openingWajib: 15_000_000,
        inWajib: 0,
        outWajib: 0,
        closingWajib: 15_000_000,
        openingBelanja: 3_000_000,
        inBelanja: 0,
        outBelanja: 0,
        closingBelanja: 3_000_000,
        openingLebaran: 2_000_000,
        inLebaran: 0,
        outLebaran: 0,
        closingLebaran: 2_000_000,
        closingSavingsTotal: 25_000_000,
        openingLoan: 10_000_000,
        newLoan: 0,
        paidLoan: 0,
        closingLoan: 10_000_000,
        openingStoreCredit: 1_000_000,
        newStoreCredit: 0,
        paidStoreCredit: 0,
        closingStoreCredit: 1_000_000,
        monthlyShopping: 400_000,
        ytdShopping: 2_000_000,
        monthlyLoanMargin: 50_000,
        ytdLoanMargin: 250_000,
      },
    ];

    vi.mocked(getMonthlyMemberSummaries).mockResolvedValueOnce([]);
    vi.mocked(calculateMonthlySnapshot).mockResolvedValueOnce({
      fiscalYear: 2026,
      periodMonth: 5,
      cutoffDate: '2026-05-31',
      openingCashBalance: 30_000_000,
      monthlyCashIn: 5_000_000,
      monthlyCashOut: 2_000_000,
      closingCashBalance: 33_000_000,
      totalSavingsBalance: 25_000_000,
      savingsPokok: 5_000_000,
      savingsWajib: 15_000_000,
      savingsBelanja: 3_000_000,
      savingsLebaran: 2_000_000,
      activeLoanCount: 1,
      totalLoanReceivable: 10_000_000,
      totalStoreCreditReceivable: 1_000_000,
      inventoryValuation: 12_000_000,
      monthlyRevenue: 4_000_000,
      monthlyCogs: 2_500_000,
      monthlyGrossProfit: 1_500_000,
      monthlyFinancingMargin: 200_000,
      monthlyOpnameImpact: 0,
      monthlyOpex: 500_000,
      monthlyNetShu: 1_200_000,
      ytdRevenue: 20_000_000,
      ytdCogs: 12_500_000,
      ytdGrossProfit: 7_500_000,
      ytdFinancingMargin: 1_000_000,
      ytdOpnameImpact: 0,
      ytdOpex: 2_500_000,
      ytdNetShu: 6_000_000,
      memberSummaries: fallbackMemberRows,
    });

    await exportMonthlyArchiveRowPdf(legacyRec, { nama_koperasi: 'KOP TEST' });

    expect(getKoperasiProfile).not.toHaveBeenCalled();
    expect(getMonthlyMemberSummaries).toHaveBeenCalledWith(2026, 5);
    expect(calculateMonthlySnapshot).toHaveBeenCalledWith(2026, 5);
    expect(exportMonthlyClosingPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        record: legacyRec,
        profile: { nama_koperasi: 'KOP TEST' },
        memberSummaries: fallbackMemberRows,
        autoSave: true,
      })
    );
  });

  it('renders 3-card SHU liquidity breakdown (Accrual vs Deferred Store Credit Margin vs Realized Cash) and distribution basis selector', () => {
    const liquidityPreview: YearEndClosingPreview = {
      ...samplePreview,
      closingCashBalance: 50_000,
      netShuAmount: 9_734,
      deferredStoreCreditMargin: 1_950,
      unpaidStoreCreditBalance: 18_000,
      activeStoreCreditCount: 1,
      activeDebtorCount: 1,
      realizedCashShu: 7_784,
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={{
          ...createDefaultRatSettings(2026),
          shu_distribution_basis: 'REALIZED_CASH',
        }}
        initialPreview={liquidityPreview}
      />
    );

    expect(html).toContain('Total SHU Buku (Akrual)');
    expect(html).toContain('SHU Tertahan di Piutang Bon Toko');
    expect(html).toContain('SHU Terealisasi Kas (Siap Cair)');
    expect(html).toContain('9.734');
    expect(html).toContain('- Rp 1.950');
    expect(html).toContain('7.784');
    expect(html).toContain('18.000');
    expect(html).toContain('/admin/buku-besar-bon-toko');
    expect(html).toContain('3. BASIS NILAI SHU YANG DIBAGIKAN');
    expect(html).toContain('Basis SHU Terealisasi Kas (Likuid)');
    expect(html).toContain('Basis SHU Buku / Akrual Penuh');
    expect(html).toContain('Kas Brankas Mencukupi');
  });

  it('shows cash insufficiency warning and accrual deferred warning when distributing full accrual SHU exceeding cash balance', () => {
    const lowCashPreview: YearEndClosingPreview = {
      ...samplePreview,
      closingCashBalance: 1_000,
      netShuAmount: 9_734,
      deferredStoreCreditMargin: 1_950,
      unpaidStoreCreditBalance: 18_000,
      activeStoreCreditCount: 1,
      activeDebtorCount: 1,
      realizedCashShu: 7_784,
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={{
          ...createDefaultRatSettings(2026),
          payout_method: 'CASH_PAYOUT',
          shu_distribution_basis: 'ACCRUAL',
        }}
        initialPreview={lowCashPreview}
      />
    );

    expect(html).toContain('data-testid="accrual-deferred-warning"');
    expect(html).toContain('data-testid="cash-insufficiency-warning"');
    expect(html).toContain('Kas Brankas Kurang');
  });

  it('renders Ekspor Excel and PDF Penerima SHU buttons next to Satker filter', () => {
    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
      />
    );

    expect(html).toContain('data-testid="shu-satker-filter"');
    expect(html).toContain('data-testid="export-shu-excel-btn"');
    expect(html).toContain('Ekspor Excel');
    expect(html).toContain('data-testid="export-shu-pdf-btn"');
    expect(html).toContain('PDF Penerima SHU');
  });

  it('renders store credit SHU offset toggle, impact summary, and SHU Kotor / Potong Bon Toko / SHU Bersih Diterima columns when members have unpaid store credit', () => {
    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
        initialActiveStoreCreditByMember={{ 'm-1': 18_000 }}
      />
    );

    expect(html).toContain('data-testid="offset-bon-from-shu-toggle"');
    expect(html).toContain('Potong Otomatis Sisa Bon Toko dari Jatah SHU Anggota');
    expect(html).toContain('data-testid="bon-offset-impact-summary"');
    expect(html).toContain('SHU Kotor (Rp)');
    expect(html).toContain('Potong Bon Toko (Rp)');
    expect(html).toContain('SHU Bersih Diterima (Rp)');
    expect(html).toContain('3.916.667');
    expect(html).toContain('3.898.667');
    expect(html).toContain('- Rp 18.000');
    expect(html).toContain('5.482.000');
  });

  it('renders ex-member badges, SISA_KLIRING auto-offset, Titipan SHU mode, and prunedLoansCandidateCount in RAT UI & confirm modal', () => {
    const exMemberPreview: YearEndClosingPreview = {
      ...samplePreview,
      prunedLoansCandidateCount: 7,
      memberRows: [
        ...samplePreview.memberRows,
        {
          memberId: 'm-ex-1',
          nrp: '000999',
          nama: 'Dedi Pensiun',
          satker: 'PITU',
          memberStatus: 'RESIGNED_DEBT',
          isExMember: true,
          settlementId: 'set-999',
          settlementDate: '2026-10-15',
          activeSisaKliring: 400_000,
          totalSavingsContribution: 20_000_000,
          totalTransactionContribution: 5_000_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={{
          ...createDefaultRatSettings(2026),
          payout_method: 'CREDIT_SAVINGS',
        }}
        initialPreview={exMemberPreview}
        initialExMemberUnclaimedShuMode="ACCRUED_PAYABLE"
        initialConfirmModalOpen={true}
      />
    );

    expect(html).toContain('Rincian Pembagian SHU Anggota (Aktif &amp; Eks-Anggota Tahun Berjalan)');
    expect(html).toContain('data-testid="shu-ex-member-count-pill"');
    expect(html).toContain('data-testid="shu-member-status-filter-pills"');
    expect(html).toContain('Keluar Okt — Hak SHU Disisihkan');
    expect(html).toContain('Sisa Kliring: Rp 400.000');
    expect(html).toContain('Potong Sisa Kliring (Rp)');
    expect(html).toContain('Sisa Utang Setelah SHU: Rp 0 (Lunas)');
    expect(html).toContain('Dibayarkan Tunai Langsung (Cash Out)');
    expect(html).toContain('Titipan SHU Belum Diambil (Catat Kewajiban Passiva)');
    expect(html).toContain('Arsip monthly_summary_json pinjaman lunas yang akan diringkas: 7 akad');
    expect(html).toContain('Arsip monthly_summary_json pinjaman lunas yang akan diringkas:');
    expect(html).toContain('7 akad');
    expect(html).toContain('Eks-anggota keluar tidak memakai kredit simpanan');
  });

  it('renders Titipan SHU Belum Diambil badge and Serahkan Tunai button for closed ACCRUED_PAYABLE ex-members', () => {
    const closedRecord = {
      id: 'closing-2026',
      fiscal_year: 2026,
      closing_date: '2026-12-31',
      opening_next_year_date: '2027-01-01',
      closing_cash_balance: 75_000_000,
      closing_loan_receivable: 18_000_000,
      closing_store_receivable: 0,
      closing_member_savings: 60_000_000,
      net_shu_amount: 10_000_000,
      reserve_fund_amount: 2_000_000,
      member_shu_total: 5_500_000,
      other_fund_amount: 2_500_000,
      payout_method: 'CASH_PAYOUT' as const,
      status: 'CLOSED' as const,
      shu_accrued_payable: 1_200_000,
      executed_at: '2026-12-31T23:59:00Z',
    };

    const closedExPreview: YearEndClosingPreview = {
      ...samplePreview,
      isClosed: true,
      closingRecord: closedRecord,
      shuAccruedPayable: 1_200_000,
      totalSisaKliringOffset: 300_000,
      prunedLoansCandidateCount: 0,
      prunedLoansCount: 4,
      memberRows: [
        ...samplePreview.memberRows,
        {
          memberId: 'm-ex-accrued',
          nrp: '000888',
          nama: 'Eko Pensiun',
          memberStatus: 'RESIGNED_DEBT',
          isExMember: true,
          settlementId: 'set-888',
          settlementDate: '2026-08-20',
          totalSavingsContribution: 10_000_000,
          totalTransactionContribution: 2_000_000,
          jasaModalAmount: 700_000,
          jasaUsahaAmount: 800_000,
          totalShuReceived: 1_500_000,
          sisaKliringDeduction: 300_000,
          netShuPayable: 1_200_000,
          payoutStatus: 'ACCRUED_PAYABLE',
          exMemberPayoutMode: 'ACCRUED_PAYABLE',
        },
      ],
    };

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={closedExPreview}
        initialClosingsHistory={[closedRecord]}
      />
    );

    expect(html).toContain('Keluar Agt — Hak SHU Disisihkan');
    expect(html).toContain('Titipan SHU Belum Diambil');
    expect(html).toContain('data-testid="claim-accrued-shu-btn-m-ex-accrued"');
    expect(html).toContain('Serahkan Tunai');
    expect(html).toContain('Arsip monthly_summary_json pinjaman lunas yang diringkas: 4 akad');
  });

  it('RAT-1 UI: renders Sinkronkan button, cache status badge, and Option B 3-layer DataOrigin coloring (Black cached/static, Green live, Dark Purple VIRTUAL_COMPUTED)', () => {
    const layeredPreview: YearEndClosingPreview = {
      ...samplePreview,
      deferredStoreCreditMargin: 1_950,
      unpaidStoreCreditBalance: 18_000,
      activeStoreCreditCount: 1,
      activeDebtorCount: 1,
      realizedCashShu: 8_050_000,
      memberSnapshotSource: {
        source: 'monthly_member_summaries',
        fiscalYear: 2026,
        periodMonth: 12,
        cutoffDate: '2026-12-31',
      },
      memberRows: [
        {
          ...samplePreview.memberRows[0],
          nomor_referensi: '101',
          satker: 'PITU',
          memberProfileOrigin: 'INDEXEDDB_CACHE',
          contributionOrigin: 'INDEXEDDB_CACHE',
        },
        {
          memberId: 'm-ex-1',
          nrp: '000999',
          nama: 'Dedi Keluar',
          satker: 'NGAWI',
          memberStatus: 'RESIGNED_DEBT',
          isExMember: true,
          settlementId: 'set-1',
          settlementDate: '2026-10-15',
          activeSisaKliring: 100_000,
          totalSavingsContribution: 10_000_000,
          totalTransactionContribution: 5_000_000,
          jasaModalAmount: 350_000,
          jasaUsahaAmount: 600_000,
          totalShuReceived: 950_000,
          memberProfileOrigin: 'D1_LIVE',
          contributionOrigin: 'INDEXEDDB_CACHE',
        },
      ],
    };

    const cachedHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={{
          ...createDefaultRatSettings(2026),
          payout_method: 'CREDIT_SAVINGS',
        }}
        initialPreview={layeredPreview}
        initialActiveStoreCreditByMember={{ 'm-1': 18_000 }}
        initialPreviewOrigin="INDEXEDDB_CACHE"
        initialMembersOrigin="INDEXEDDB_CACHE"
        initialSyncTimestamp="2026-12-16T08:30:00.000Z"
      />
    );

    // Outer scope & header controls
    expect(cachedHtml).toMatch(/<div data-origin="INDEXEDDB_CACHE"/);
    expect(cachedHtml).toContain('data-testid="sync-year-end-button"');
    expect(cachedHtml).toContain('Sinkronkan');
    expect(cachedHtml).toContain('data-testid="year-end-cache-status"');
    expect(cachedHtml).toContain('Cache Lokal • Sinkron');

    // Layer 1 (Black #000000) static controls, badges, headers, Satker, TOTAL
    expect(cachedHtml).toMatch(/<h1[^>]*data-origin-static="true"/);
    expect(cachedHtml).toMatch(/data-origin-static="true"[^>]*data-testid="fiscal-year-status-badge"/);
    expect(cachedHtml).toMatch(/data-origin-static="true"[^>]*data-testid="shu-ex-member-count-pill"/);
    expect(cachedHtml).toMatch(/data-origin-static="true"[^>]*data-testid="shu-member-snapshot-badge"/);
    expect(cachedHtml).toMatch(/data-origin-static="true"[^>]*data-testid="shu-satker-filter"/);
    expect(cachedHtml).toMatch(/data-origin-static="true"[^>]*data-testid="shu-member-status-filter-pills"/);
    expect(cachedHtml).toMatch(/<td data-origin-static="true"[^>]*>TOTAL \(2 Anggota\)<\/td>/);
    expect(cachedHtml).toMatch(/<span data-origin-static="true"[^>]*>PITU<\/span>/);

    // Ensure SHU table thead th has no text-slate-500 / text-amber-700 / text-rose-700 / text-emerald-700 override
    const shuTableMatch = cachedHtml.match(/aria-label="Rincian Pembagian SHU Anggota"[\s\S]*?<thead[^>]*>([\s\S]*?)<\/thead>/);
    expect(shuTableMatch?.[1]).toBeDefined();
    expect(shuTableMatch?.[1]).not.toMatch(/text-(slate|amber|rose|emerald)-\d+/);

    // Layer 2: Member identity cells & contribution cells
    expect(cachedHtml).toMatch(/<td data-origin="INDEXEDDB_CACHE" class="px-4 py-3">[\s\S]*?Budi Santoso/);
    expect(cachedHtml).toMatch(/<td data-origin="D1_LIVE" class="px-4 py-3">[\s\S]*?Dedi Keluar/);
    expect(cachedHtml).toMatch(/<td data-origin="INDEXEDDB_CACHE" class="px-4 py-3 text-right tabular-nums font-medium">/);

    // Layer 3: Browser-computed summary cards & SHU formula cells are VIRTUAL_COMPUTED without overriding color classes
    for (const testId of [
      'shu-accrual-amount',
      'shu-deferred-margin-amount',
      'shu-realized-cash-amount',
      'net-shu-amount',
      'reserve-fund-amount',
      'member-shu-total',
      'post-shu-cash-balance',
      'bon-offset-gross-shu',
      'bon-offset-total-deduction',
      'bon-offset-net-payable',
      'post-shu-member-savings',
    ]) {
      const nodeRegex = new RegExp(`<[^>]*data-origin-value="true"[^>]*data-origin="VIRTUAL_COMPUTED"[^>]*data-testid="${testId}"[^>]*>`);
      expect(cachedHtml).toMatch(nodeRegex);
    }
    expect(cachedHtml).not.toMatch(/class="[^"]*(text-indigo-700|text-teal-700|text-emerald-800|text-purple-950)[^"]*"[^>]*data-origin="VIRTUAL_COMPUTED"/);
    expect(cachedHtml).toMatch(/<td class="px-4 py-3 text-right tabular-nums font-semibold"><span data-origin-value="true" data-origin="VIRTUAL_COMPUTED">/);

    // Live origin check: D1_LIVE contribution cells & D1 Live cache status badge
    const livePreview: YearEndClosingPreview = {
      ...layeredPreview,
      memberRows: layeredPreview.memberRows.map((r) => ({
        ...r,
        contributionOrigin: 'D1_LIVE',
      })),
    };
    const liveHtml = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={livePreview}
        initialPreviewOrigin="D1_LIVE"
        initialMembersOrigin="INDEXEDDB_CACHE"
        initialSyncTimestamp="2026-12-16T08:31:00.000Z"
      />
    );
    expect(liveHtml).toMatch(/<div data-origin="D1_LIVE"/);
    expect(liveHtml).toContain('D1 Live • Sinkron');
    expect(liveHtml).toMatch(/<td data-origin="D1_LIVE" class="px-4 py-3 text-right tabular-nums font-medium">/);
    expect(liveHtml).toMatch(/<td data-origin="INDEXEDDB_CACHE" class="px-4 py-3">[\s\S]*?Budi Santoso/);
  });

  it('RAT-1 Exports: renders page 1 (25 rows) of 894 hydrated members while Excel and PDF exports include all 894 members', async () => {
    const cachedActive = Array.from({ length: 892 }, (_, idx) => {
      const n = idx + 1;
      return {
        id: `m-${n}`,
        nrp: `NRP-${String(n).padStart(4, '0')}`,
        nama: `Anggota ${String(n).padStart(3, '0')}`,
        nomor_referensi: String(1000 + n),
        satker: n % 2 === 0 ? 'PITU' : 'NGAWI',
        tanggal_lahir: '1988-01-01',
        status: 'aktif',
        membership_status: 'ACTIVE',
      };
    });
    markDataOrigin(cachedActive, 'INDEXEDDB_CACHE', { deep: true });

    const compactPreview: YearEndClosingPreview = {
      ...samplePreview,
      memberRows: [
        // 400 non-zero active contributors + 2 PENDING_RAT ex-members (492 zero-contrib hydrated locally)
        ...Array.from({ length: 400 }, (_, idx) => ({
          memberId: `m-${idx + 1}`,
          nrp: '',
          nama: '',
          totalSavingsContribution: 100_000,
          totalTransactionContribution: 50_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        })),
        {
          memberId: 'm-ex-1',
          nrp: '9001',
          nama: 'Eks Anggota Satu',
          satker: 'PITU',
          memberStatus: 'RESIGNED',
          isExMember: true,
          settlementId: 'set-1',
          settlementDate: '2026-08-01',
          activeSisaKliring: 0,
          totalSavingsContribution: 200_000,
          totalTransactionContribution: 100_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
        {
          memberId: 'm-ex-2',
          nrp: '9002',
          nama: 'Eks Anggota Dua',
          satker: 'NGAWI',
          memberStatus: 'RESIGNED_DEBT',
          isExMember: true,
          settlementId: 'set-2',
          settlementDate: '2026-09-01',
          activeSisaKliring: 50_000,
          totalSavingsContribution: 300_000,
          totalTransactionContribution: 150_000,
          jasaModalAmount: 0,
          jasaUsahaAmount: 0,
          totalShuReceived: 0,
        },
      ],
    };

    const hydrated894 = hydrateRatPreviewWithCachedMembers(compactPreview, cachedActive, {
      previewOrigin: 'INDEXEDDB_CACHE',
      membersOrigin: 'INDEXEDDB_CACHE',
      settings: createDefaultRatSettings(2026),
    });
    expect(hydrated894.memberRows).toHaveLength(894);

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={hydrated894}
        initialPreviewOrigin="INDEXEDDB_CACHE"
        initialMembersOrigin="INDEXEDDB_CACHE"
      />
    );
    expect(html).toContain('Menampilkan 1–25 dari 894 anggota (892 aktif • 2 eks-anggota)');
    expect(html).toContain('TOTAL (894 Anggota)');

    // Export full 894 rows to Excel (autoSave: false)
    const wb = await exportMemberShuExcel({
      rows: hydrated894.memberRows,
      fiscalYear: 2026,
      basisLabel: 'Akrual (Laba Buku Penuh)',
      depositorPct: 25,
      borrowerPct: 30,
      autoSave: false,
    });
    const sheet = wb.getWorksheet(SHU_SHEET_RECIPIENTS)!;
    expect(sheet).toBeDefined();
    let exportedCount = 0;
    sheet.eachRow((row) => {
      const nrpCell = String(row.getCell(3).value ?? '');
      if (nrpCell.startsWith('NRP-') || nrpCell === '9001' || nrpCell === '9002') {
        exportedCount += 1;
      }
    });
    expect(exportedCount).toBe(894);

    // Export full 894 rows to PDF (autoSave: false)
    const pdf = exportMemberShuPdf({
      rows: hydrated894.memberRows,
      fiscalYear: 2026,
      basisLabel: 'Akrual (Laba Buku Penuh)',
      depositorPct: 25,
      borrowerPct: 30,
      autoSave: false,
    });
    expect(pdf.getNumberOfPages()).toBeGreaterThanOrEqual(20);
  });

  it('renders Pre-RAT "Cek Konsistensi 3 Mesin" shortcut linking to /admin/audit-orphan?year=2026 with 0 scan calls on mount', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const html = renderToStaticMarkup(
      <TutupBuku
        initialFiscalYear={2026}
        initialSettings={createDefaultRatSettings(2026)}
        initialPreview={samplePreview}
      />
    );

    expect(html).toContain('data-testid="tutup-buku-consistency-link"');
    expect(html).toContain('Cek Konsistensi 3 Mesin');
    expect(html).toContain('/admin/audit-orphan?year=2026');
    expect(
      fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/audit-orphan/scan'))
    ).toHaveLength(0);

    vi.unstubAllGlobals();
  });
});
