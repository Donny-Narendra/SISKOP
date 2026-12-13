import { describe, it, expect } from 'vitest';
import {
  addMonthsToPeriod,
  applyFifoLoanPayment,
  applyTopUpOrClearanceSettlement,
  cancelLoanPayment,
  computeLoanInstallmentAmounts,
  createLoanEngineState,
  generateVirtualLoanSchedule,
  pruneArchivedLoanMonthlySummary,
} from './loanScheduleEngine';

describe('Mesin 1 — loanScheduleEngine', () => {
  it('generates virtual 200-month schedule with exact integer rounding on term 200 (0% interest)', () => {
    // 100,000,000 / 200 = 500,000; test uneven division: 100,000,050 / 200 = 500,000 * 199 + 500,050
    const { monthlyInstallment, lastInstallmentAmount } = computeLoanInstallmentAmounts(
      100_000_050,
      200
    );
    expect(monthlyInstallment).toBe(500_000);
    expect(lastInstallmentAmount).toBe(500_050);

    const loan = createLoanEngineState({
      id: 'loan-200',
      member_id: 'mem-1',
      loan_type_code: 'REGULER',
      principal_amount: 100_000_050,
      tenor_months: 200,
      approval_date: '2026-01-10',
      first_due_period: '2026-02',
    });

    const schedule = generateVirtualLoanSchedule(loan);
    expect(schedule).toHaveLength(200);
    expect(schedule[0]).toMatchObject({
      term_number: 1,
      due_period: '2026-02',
      target_amount: 500_000,
      status: 'UNPAID',
    });
    expect(schedule[199]).toMatchObject({
      term_number: 200,
      due_period: addMonthsToPeriod('2026-02', 199),
      target_amount: 500_050,
      status: 'UNPAID',
    });

    const sumTargets = schedule.reduce((acc, row) => acc + row.target_amount, 0);
    expect(sumTargets).toBe(100_000_050);
  });

  it('supports parallel loans of different loan_type_code for the same member independently', () => {
    const reguler = createLoanEngineState({
      id: 'loan-reg',
      member_id: 'mem-1',
      loan_type_code: 'REGULER',
      principal_amount: 12_000_000,
      tenor_months: 12,
      approval_date: '2026-01-05',
      first_due_period: '2026-02',
    });
    const barang = createLoanEngineState({
      id: 'loan-brg',
      member_id: 'mem-1',
      loan_type_code: 'BARANG',
      principal_amount: 6_000_000,
      tenor_months: 6,
      approval_date: '2026-01-15',
      first_due_period: '2026-02',
    });

    const regAfter = applyFifoLoanPayment(reguler, {
      ref: 'BATCH-2026-02-REG',
      paymentDate: '2026-02-25',
    }).nextState;
    const brgAfter = applyFifoLoanPayment(barang, {
      ref: 'BATCH-2026-02-BRG',
      paymentDate: '2026-02-25',
    }).nextState;

    expect(regAfter.remaining_principal).toBe(11_000_000);
    expect(brgAfter.remaining_principal).toBe(5_000_000);
    expect(regAfter.loan_type_code).toBe('REGULER');
    expect(brgAfter.loan_type_code).toBe('BARANG');
  });

  it('allocates FIFO from oldest unpaid term (2-month arrears) and reverses cleanly on cancel pembayaran', () => {
    let loan = createLoanEngineState({
      id: 'loan-fifo',
      member_id: 'mem-2',
      loan_type_code: 'REGULER',
      principal_amount: 3_000_000,
      tenor_months: 3,
      approval_date: '2026-01-10',
      first_due_period: '2026-02',
    });

    // Tunggakan 2 bulan (Feb & Mar), baru dibayar di April -> FIFO harus kena termin 1 (2026-02) dulu
    const pay1 = applyFifoLoanPayment(loan, {
      ref: 'BATCH-2026-04-A',
      paymentDate: '2026-04-25',
    });
    expect(pay1.paidTerm).toBe(1);
    expect(pay1.duePeriod).toBe('2026-02');
    expect(pay1.nextState.next_unpaid_period).toBe('2026-03');
    expect(pay1.nextState.remaining_principal).toBe(2_000_000);

    // Bayar termin 2 (2026-03) di bulan April juga
    const pay2 = applyFifoLoanPayment(pay1.nextState, {
      ref: 'BATCH-2026-04-B',
      paymentDate: '2026-04-26',
    });
    expect(pay2.paidTerm).toBe(2);
    expect(pay2.duePeriod).toBe('2026-03');
    expect(pay2.nextState.monthly_summary['2026-04']).toEqual({
      paid: 2_000_000,
      remaining: 1_000_000,
      terms_paid: 2,
    });

    // Bayar termin terakhir (termin 3 -> PAID)
    const pay3 = applyFifoLoanPayment(pay2.nextState, {
      ref: 'BATCH-2026-05-C',
      paymentDate: '2026-05-25',
    });
    expect(pay3.nextState.status).toBe('PAID');
    expect(pay3.nextState.remaining_principal).toBe(0);
    expect(pay3.nextState.next_unpaid_period).toBeNull();
    expect(pay3.nextState.closed_reason).toBe('LUNAS_NORMAL');

    // Cancel pembayaran termin 3 -> kembali ACTIVE dengan estafet utuh
    const cancelled = cancelLoanPayment(pay3.nextState, 'BATCH-2026-05-C');
    expect(cancelled.cancelledEntry.from_term).toBe(3);
    expect(cancelled.nextState.status).toBe('ACTIVE');
    expect(cancelled.nextState.remaining_principal).toBe(1_000_000);
    expect(cancelled.nextState.next_unpaid_period).toBe('2026-04');
    expect(cancelled.nextState.closed_at).toBeNull();
    expect(cancelled.nextState.yearly_summary['2026']).toEqual({
      disbursed: 3_000_000,
      paid: 2_000_000,
      end_remaining: 1_000_000,
      terms_paid: 2,
    });
  });

  it('settles 176 remaining terms in a single Top-Up range entry (payment_history_json)', () => {
    let loan = createLoanEngineState({
      id: 'loan-topup-200',
      member_id: 'mem-3',
      loan_type_code: 'REGULER',
      principal_amount: 100_000_000,
      tenor_months: 200,
      approval_date: '2024-01-10',
      first_due_period: '2024-02',
    });

    // Bayar 24 termin reguler terlebih dahulu
    for (let i = 0; i < 24; i += 1) {
      const period = addMonthsToPeriod('2024-02', i);
      loan = applyFifoLoanPayment(loan, {
        ref: `BATCH-${period}`,
        paymentDate: `${period}-25`,
      }).nextState;
    }

    expect(loan.paid_terms_count).toBe(24);
    expect(loan.remaining_principal).toBe(88_000_000);

    // Top-Up kompensasi menutup 176 termin tersisa (termin 25..200) dalam 1 entri rentang
    const settled = applyTopUpOrClearanceSettlement(loan, {
      ref: 'TOPUP-2026-02-001',
      settlementDate: '2026-02-15',
      kind: 'KOMPENSASI_TOPUP',
      notes: 'Kompensasi Top-Up akad baru',
    });

    expect(settled.settledEntry).toMatchObject({
      ref: 'TOPUP-2026-02-001',
      kind: 'KOMPENSASI_TOPUP',
      from_term: 25,
      to_term: 200,
      amount: 88_000_000,
    });
    expect(settled.nextState.payment_history).toHaveLength(25); // 24 regular + 1 range entry
    expect(settled.nextState.paid_terms_count).toBe(200);
    expect(settled.nextState.remaining_principal).toBe(0);
    expect(settled.nextState.status).toBe('PAID');

    // Jadwal virtual menampilkan seluruh 200 termin sebagai PAID
    const virtual = generateVirtualLoanSchedule(settled.nextState);
    expect(virtual.every((row) => row.status === 'PAID')).toBe(true);
    expect(virtual[24]?.payment_kind).toBe('KOMPENSASI_TOPUP');
    expect(virtual[199]?.payment_kind).toBe('KOMPENSASI_TOPUP');
  });

  it('prunes monthly_summary only for PAID loans whose approval year has 0 ACTIVE loans, preserving yearly_summary', () => {
    const activeLoan = createLoanEngineState({
      id: 'loan-active-2025',
      member_id: 'mem-4',
      loan_type_code: 'REGULER',
      principal_amount: 2_000_000,
      tenor_months: 2,
      approval_date: '2025-01-10',
      first_due_period: '2025-02',
    });

    // Loan masih ACTIVE -> tidak boleh di-prune meski set aktif kosong
    const untouchedActive = pruneArchivedLoanMonthlySummary(activeLoan, new Set());
    expect(Object.keys(untouchedActive.monthly_summary).length).toBeGreaterThan(0);

    // Lunasi loan
    const paidLoan = applyTopUpOrClearanceSettlement(activeLoan, {
      ref: 'CL-2025',
      settlementDate: '2025-03-10',
      kind: 'KOMPENSASI_KLIRING',
    }).nextState;

    // Tahun approval 2025 masih punya akad ACTIVE lain -> jangan di-prune
    const keptBecauseYearActive = pruneArchivedLoanMonthlySummary(paidLoan, new Set([2025, 2026]));
    expect(Object.keys(keptBecauseYearActive.monthly_summary).length).toBeGreaterThan(0);

    // Tahun approval 2025 sudah 0 akad ACTIVE -> monthly_summary dikosongkan, yearly_summary utuh
    const pruned = pruneArchivedLoanMonthlySummary(paidLoan, new Set([2026]));
    expect(pruned.monthly_summary).toEqual({});
    expect(pruned.yearly_summary['2025']).toEqual({
      disbursed: 2_000_000,
      paid: 2_000_000,
      end_remaining: 0,
      terms_paid: 2,
    });
  });
});
