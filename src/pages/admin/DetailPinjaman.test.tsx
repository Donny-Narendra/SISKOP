import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import DetailPinjaman, {
  BulkAuditSettlementModal,
  isLoanJournalEligibleStatus,
  isSchedulePastDueBeforeCurrentMonth,
  selectInstallmentIdsUpToPeriod,
  formatInstallmentPeriodRange,
  getScheduleEffectiveDate,
} from './DetailPinjaman';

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

describe('DetailPinjaman Bulk Audit Settlement Helpers & Modal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const sampleSchedules = [
    { id: 's-1', period_number: 1, due_date: '2026-02-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-2', period_number: 2, due_date: '2026-03-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-3', period_number: 3, due_date: '2026-04-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-4', period_number: 4, due_date: '2026-05-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-5', period_number: 5, due_date: '2026-06-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-6', period_number: 6, due_date: '2026-07-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-7', period_number: 7, due_date: '2026-08-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-8', period_number: 8, due_date: '2026-09-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
    { id: 's-9', period_number: 9, due_date: '2026-10-15', target_amount: 500000, paid_amount: 0, status: 'unpaid' },
  ];

  it('isSchedulePastDueBeforeCurrentMonth detects Feb–Aug 2026 as past-due when reference month is Sep 2026', () => {
    const refDate = new Date(2026, 8, 15); // September 2026
    const pastDueIds = sampleSchedules
      .filter((s) => isSchedulePastDueBeforeCurrentMonth(s, refDate))
      .map((s) => s.id);

    expect(pastDueIds).toEqual(['s-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7']);

    // Sudah lunas tidak dianggap tunggakan lampau
    expect(
      isSchedulePastDueBeforeCurrentMonth(
        { id: 's-paid', period_number: 1, due_date: '2026-02-15', target_amount: 500000, paid_amount: 500000, status: 'paid' },
        refDate
      )
    ).toBe(false);
  });

  it('selectInstallmentIdsUpToPeriod selects unpaid schedules from termin 1 up to N', () => {
    const mixed = [
      { ...sampleSchedules[0], paid_amount: 500000, status: 'paid' },
      ...sampleSchedules.slice(1),
    ];
    expect(selectInstallmentIdsUpToPeriod(mixed, 4)).toEqual(['s-2', 's-3', 's-4']);
  });

  it('formats period range and month-end effective dates accurately', () => {
    expect(formatInstallmentPeriodRange(sampleSchedules.slice(0, 7))).toBe('Feb 2026 – Ags 2026');
    expect(getScheduleEffectiveDate(sampleSchedules[0])).toBe('2026-02-28');
    expect(getScheduleEffectiveDate(sampleSchedules[6])).toBe('2026-08-31');
  });

  it('renders BulkAuditSettlementModal with summary, period effective dates, both modes, and Potong Gaji option', () => {
    const html = renderToStaticMarkup(
      <BulkAuditSettlementModal
        isOpen={true}
        onClose={vi.fn()}
        selectedInstallments={sampleSchedules.slice(0, 7)}
        loanNumber="LN2601-0001"
        memberName="Budi Santoso"
        onConfirm={vi.fn()}
      />
    );

    expect(html).toContain('Pelunasan Massal / Audit Termin Terpilih');
    expect(html).toContain('7 Termin');
    expect(html).toContain('Feb 2026 – Ags 2026');
    expect(html).toContain('3.500.000');
    expect(html).toContain('2026-02-28');
    expect(html).toContain('2026-08-31');
    expect(html).toContain('Catat ke Arus Kas (cash_flow) per Bulan Periode');
    expect(html).toContain('Tandai Lunas Histori / Audit Saja (Tanpa Tambah Kas Brankas)');
    expect(html).toContain('Potong Gaji');
    expect(html).toContain('Tunai');
    expect(html).toContain('Transfer Bank');
  });

  it('shows Buka Bukti Jurnal & Buku Pembantu button only for active/approved/completed loans and hides it for pending/rejected', () => {
    for (const status of ['active', 'approved', 'berjalan', 'disbursed', 'completed', 'paid_off', 'lunas', 'paid']) {
      expect(isLoanJournalEligibleStatus(status)).toBe(true);
    }
    for (const status of ['pending', 'draft', 'rejected', 'ditolak', 'suspended', '', null]) {
      expect(isLoanJournalEligibleStatus(status)).toBe(false);
    }

    const activeHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-active-1',
            loan_number: 'LN2612-0101',
            status: 'active',
            principal_amount: 5000000,
            tenor: 10,
            anggota: { nama: 'Budi Santoso', nrp: '88010001' },
            loan_types: { name: 'Pinjaman Reguler' },
          }}
          initialSchedules={[]}
        />
      </MemoryRouter>
    );
    expect(activeHtml).toContain('data-testid="btn-open-loan-journal"');
    expect(activeHtml).toContain('Buka Bukti Jurnal &amp; Buku Pembantu');

    const paidOffHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-paid-1',
            loan_number: 'LN2612-0102',
            status: 'paid_off',
            principal_amount: 3000000,
            tenor: 6,
            anggota: { nama: 'Siti Aminah', nrp: '88010002' },
            loan_types: { name: 'Pinjaman Reguler' },
          }}
          initialSchedules={[]}
        />
      </MemoryRouter>
    );
    expect(paidOffHtml).toContain('data-testid="btn-open-loan-journal"');
    expect(paidOffHtml).toContain('Buka Bukti Jurnal &amp; Buku Pembantu');

    const pendingHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-pending-1',
            loan_number: 'LN2612-0103',
            status: 'pending',
            principal_amount: 2000000,
            tenor: 4,
            anggota: { nama: 'Agus Setiawan', nrp: '88010003' },
          }}
          initialSchedules={[]}
        />
      </MemoryRouter>
    );
    expect(pendingHtml).not.toContain('data-testid="btn-open-loan-journal"');

    const rejectedHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-rejected-1',
            loan_number: 'LN2612-0104',
            status: 'rejected',
            principal_amount: 2000000,
            tenor: 4,
            anggota: { nama: 'Dedi Kurniawan', nrp: '88010004' },
          }}
          initialSchedules={[]}
        />
      </MemoryRouter>
    );
    expect(rejectedHtml).not.toContain('data-testid="btn-open-loan-journal"');
  });
});
