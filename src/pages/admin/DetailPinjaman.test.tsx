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

  it('expands 200-month Engine 1 virtual schedule with viewport pagination, summary section, and Lunas Kompensasi Top-Up vs Lunas Reguler badges', () => {
    const loan200 = {
      id: 'loan-200',
      member_id: 'm-1',
      loan_number: 'LN-200-001',
      loan_type_code: 'REGULER',
      status: 'active',
      principal_amount: 200000000,
      tenor: 200,
      agreed_tenor_months: 200,
      first_due_period: '2026-02',
      monthly_installment: 1000000,
      last_installment_amount: 1000000,
      paid_terms_count: 1,
      paid_principal: 1000000,
      remaining_principal: 199000000,
      payment_history_json: JSON.stringify([
        {
          ref: 'PAY-2026-001',
          date: '2026-02-28',
          period: '2026-02',
          kind: 'REGULAR',
          from_term: 1,
          to_term: 1,
          amount: 1000000,
        },
      ]),
      monthly_summary_json: JSON.stringify({
        '2026-02': { paid: 1000000, remaining: 199000000, terms_paid: 1 },
      }),
      yearly_summary_json: JSON.stringify({
        '2026': { disbursed: 200000000, paid: 1000000, end_remaining: 199000000, terms_paid: 1 },
      }),
      anggota: { nama: 'Sertu Tenor Panjang', nrp: '200100' },
    };

    const html200 = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman initialPinjaman={loan200} initialSchedules={[]} />
      </MemoryRouter>
    );

    expect(html200).toContain('data-testid="schedule-large-tenor-controls"');
    expect(html200).toContain('Tenor Panjang (200 Bulan)');
    expect(html200).toContain('data-testid="schedule-year-filter"');
    expect(html200).toContain('data-testid="btn-toggle-show-all-schedules"');
    expect(html200).toContain('Hal 1/9');
    expect(html200).toContain('data-testid="loan-yearly-monthly-summary-section"');
    expect(html200).toContain('Ringkasan Tahunan &amp; Bulanan');
    expect(html200).toContain('2026-02');
    expect(html200).toContain('200.000.000');
    expect(html200).toContain('199.000.000');
    expect(html200).toContain('200 Bulan');
    expect(html200).toContain('199 Bulan tersisa');
    expect(html200).toContain('2028-01-31');
    expect(html200).toContain('Pilih Termin Ke-24');
    expect(html200).toContain('data-testid="btn-cancel-payment-PAY-2026-001"');
    expect(html200).toContain('Cancel Pembayaran');
    expect(html200).not.toContain('Gagal Debet');

    const topupPaidLoan = {
      id: 'loan-topup-paid',
      member_id: 'm-1',
      loan_number: 'LN-OLD-TOPUP',
      loan_type_code: 'REGULER',
      status: 'paid',
      closed_at: '2026-04-10',
      closed_reason: 'TOPUP_SETTLED',
      principal_amount: 6000000,
      tenor: 6,
      first_due_period: '2026-02',
      monthly_installment: 1000000,
      last_installment_amount: 1000000,
      payment_history_json: JSON.stringify([
        {
          ref: 'PAY-1',
          date: '2026-02-28',
          period: '2026-02',
          kind: 'REGULAR',
          from_term: 1,
          to_term: 1,
          amount: 1000000,
        },
        {
          ref: 'TOPUP-2026-001',
          date: '2026-04-10',
          period: '2026-04',
          kind: 'KOMPENSASI_TOPUP',
          from_term: 2,
          to_term: 6,
          amount: 5000000,
          notes: 'Kompensasi Top-Up Pinjaman Baru',
        },
      ]),
      monthly_summary_json: '{}',
      yearly_summary_json: JSON.stringify({
        '2026': { disbursed: 6000000, paid: 6000000, end_remaining: 0, terms_paid: 6 },
      }),
    };

    const topupPaidHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman initialPinjaman={topupPaidLoan} initialSchedules={[]} />
      </MemoryRouter>
    );

    expect(topupPaidHtml).toContain('data-testid="badge-paid-kind"');
    expect(topupPaidHtml).toContain('Lunas Kompensasi Top-Up');
    expect(topupPaidHtml).toContain('data-testid="topup-settlement-range-info"');
    expect(topupPaidHtml).toContain('Ke-2 s/d 6');
    expect(topupPaidHtml).toContain('data-testid="monthly-summary-pruned-note"');
    expect(topupPaidHtml).not.toContain('btn-cancel-payment-TOPUP-2026-001');

    const regularPaidHtml = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-reg-paid',
            member_id: 'm-1',
            loan_type_code: 'REGULER',
            status: 'paid',
            closed_reason: 'LUNAS_NORMAL',
            principal_amount: 2000000,
            tenor: 2,
            first_due_period: '2026-02',
            monthly_installment: 1000000,
            last_installment_amount: 1000000,
            payment_history_json: JSON.stringify([
              {
                ref: 'PAY-1',
                date: '2026-02-28',
                period: '2026-02',
                kind: 'REGULAR',
                from_term: 1,
                to_term: 2,
                amount: 2000000,
              },
            ]),
            monthly_summary_json: JSON.stringify({
              '2026-02': { paid: 2000000, remaining: 0, terms_paid: 2 },
            }),
            yearly_summary_json: JSON.stringify({
              '2026': { disbursed: 2000000, paid: 2000000, end_remaining: 0, terms_paid: 2 },
            }),
          }}
          initialSchedules={[]}
        />
      </MemoryRouter>
    );

    expect(regularPaidHtml).toContain('Lunas Reguler');
    expect(regularPaidHtml).not.toContain('Gagal Debet');
  });

  it('renders cleanly when initialSchedules is omitted (uses stable EMPTY_SCHEDULES default)', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DetailPinjaman
          initialPinjaman={{
            id: 'loan-default-schedules',
            member_id: 'm-1',
            loan_type_code: 'REGULER',
            status: 'active',
            principal_amount: 1000000,
            tenor: 10,
            first_due_period: '2026-02',
            monthly_installment: 100000,
            last_installment_amount: 100000,
          }}
        />
      </MemoryRouter>
    );
    expect(html).toContain('1.000.000');
    expect(DetailPinjaman.toString()).not.toContain('initialSchedules = []');
  });
});
