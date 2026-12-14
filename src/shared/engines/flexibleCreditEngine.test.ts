import { describe, it, expect } from 'vitest';
import {
  addFlexibleCreditAmount,
  applyFlexibleCreditInstallment,
  cancelFlexibleCreditInstallment,
  cancelFlexibleCreditInstallmentByRefOrNumber,
  createFlexibleCreditCycle,
  hydrateFlexibleCreditStateFromRow,
  isFlexibleCreditOverdue,
  isValidFlexibleCreditType,
  normalizeFlexibleCreditStatus,
  normalizeFlexibleCreditType,
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
  parseFlexibleCreditMonthlySummaryJson,
  parseFlexibleCreditYearlySummaryJson,
} from './flexibleCreditEngine';

describe('Mesin 3 — flexibleCreditEngine', () => {
  it('accumulates BON_TOKO / DANA_TALANGAN / BAYAR_SENDIRI with manual due_date and enforces Admin override when overdue', () => {
    let credit = createFlexibleCreditCycle({
      id: 'fc-bon-1',
      member_id: 'mem-1',
      credit_type: 'BON_TOKO',
      opened_date: '2026-01-10',
      due_date: '2026-02-10',
      initial_amount: 300_000,
      ref: 'POS-BON-1',
    });

    // Penambahan sebelum jatuh tempo -> lolos tanpa override
    credit = addFlexibleCreditAmount(credit, {
      transactionDate: '2026-02-01',
      amount: 200_000,
      dueDate: '2026-02-20',
      ref: 'POS-BON-2',
    });

    expect(credit.remaining_balance).toBe(500_000);
    expect(credit.total_principal_accumulated).toBe(500_000);
    expect(credit.addition_count).toBe(2);
    expect(credit.due_date).toBe('2026-02-20');

    // Penambahan melewati due_date (2026-02-25 > 2026-02-20) TANPA persetujuan Admin -> DITOLAK
    expect(() =>
      addFlexibleCreditAmount(credit, {
        transactionDate: '2026-02-25',
        amount: 150_000,
        dueDate: '2026-03-15',
        ref: 'POS-BON-3',
      })
    ).toThrow(/melewati jatuh tempo/i);

    // Penambahan melewati due_date DENGAN persetujuan eksplisit Admin -> LOLOS & terekam di additions_json
    credit = addFlexibleCreditAmount(credit, {
      transactionDate: '2026-02-25',
      amount: 150_000,
      dueDate: '2026-03-15',
      ref: 'POS-BON-3',
      overdueOverride: {
        approvedBy: 'admin-1',
        reason: 'Kebutuhan mendesak disetujui Ketua Koperasi',
      },
    });

    expect(credit.remaining_balance).toBe(650_000);
    expect(credit.due_date).toBe('2026-03-15');
    expect(credit.additions[2]).toMatchObject({
      overdue_override: true,
      prev_due: '2026-02-20',
      new_due: '2026-03-15',
      approved_by: 'admin-1',
      reason: 'Kebutuhan mendesak disetujui Ketua Koperasi',
    });
  });

  it('records free-amount installments as Angsuran ke-n until PAID, supports cancel, and starts fresh cycle at Angsuran ke-1', () => {
    let talangan = createFlexibleCreditCycle({
      id: 'fc-talangan-1',
      member_id: 'mem-2',
      credit_type: 'DANA_TALANGAN',
      opened_date: '2026-02-01',
      due_date: '2026-03-01',
      initial_amount: 1_000_000,
      notes: 'Gagal Debet (Dana Talangan) Februari',
    });

    // Angsuran ke-1 nominal bebas Rp 350.000
    const p1 = applyFlexibleCreditInstallment(talangan, {
      transactionDate: '2026-02-15',
      amount: 350_000,
      method: 'tunai',
      ref: 'KW-001',
    });
    expect(p1.installmentNumber).toBe(1);
    expect(p1.isCycleClosed).toBe(false);
    expect(p1.nextState.remaining_balance).toBe(650_000);

    // Angsuran ke-2 melunasi sisa Rp 650.000 -> otomatis PAID
    const p2 = applyFlexibleCreditInstallment(p1.nextState, {
      transactionDate: '2026-03-05',
      amount: 650_000,
      method: 'transfer',
      ref: 'KW-002',
    });
    expect(p2.installmentNumber).toBe(2);
    expect(p2.isCycleClosed).toBe(true);
    expect(p2.nextState.status).toBe('PAID');
    expect(p2.nextState.remaining_balance).toBe(0);
    expect(p2.nextState.closed_at).toBe('2026-03-05');
    expect(p2.nextState.monthly_summary['2026-02']).toEqual({
      added: 1_000_000,
      paid: 350_000,
      end_bal: 650_000,
    });
    expect(p2.nextState.monthly_summary['2026-03']).toEqual({
      added: 0,
      paid: 650_000,
      end_bal: 0,
    });

    // Siklus yang sudah PAID tidak boleh ditambah; harus buka siklus baru
    expect(() =>
      addFlexibleCreditAmount(p2.nextState, {
        transactionDate: '2026-03-10',
        amount: 100_000,
        dueDate: '2026-04-10',
      })
    ).toThrow(/sudah berstatus PAID/i);

    // Cancel Angsuran ke-2 -> kembali ACTIVE dengan sisa Rp 650.000
    const cancelled = cancelFlexibleCreditInstallment(p2.nextState, 2);
    expect(cancelled.nextState.status).toBe('ACTIVE');
    expect(cancelled.nextState.remaining_balance).toBe(650_000);
    expect(cancelled.nextState.installment_count).toBe(1);

    // Siklus baru berikutnya mulai lagi dari Angsuran ke-1
    const cycle2 = createFlexibleCreditCycle({
      id: 'fc-talangan-2',
      member_id: 'mem-2',
      credit_type: 'DANA_TALANGAN',
      opened_date: '2026-04-01',
      due_date: '2026-05-01',
      initial_amount: 500_000,
    });
    const cycle2Pay1 = applyFlexibleCreditInstallment(cycle2, {
      transactionDate: '2026-04-15',
      amount: 200_000,
    });
    expect(cycle2Pay1.installmentNumber).toBe(1);
    expect(cycle2Pay1.nextState.remaining_balance).toBe(300_000);
  });

  it('hard-blocks any new addition on SISA_KLIRING while allowing installments until PAID', () => {
    const sisaKliring = createFlexibleCreditCycle({
      id: 'fc-kliring-1',
      member_id: 'mem-resign-debt',
      credit_type: 'SISA_KLIRING',
      opened_date: '2026-03-01',
      due_date: '2026-12-31',
      initial_amount: 4_500_000,
      notes: 'Sisa kewajiban kliring anggota RESIGNED_DEBT',
    });

    expect(() =>
      addFlexibleCreditAmount(sisaKliring, {
        transactionDate: '2026-03-15',
        amount: 100_000,
        dueDate: '2026-12-31',
        overdueOverride: { approvedBy: 'admin-1', reason: 'Attempt override' },
      })
    ).toThrow(/SISA_KLIRING/i);

    // Namun angsuran pelunasan tetap diizinkan hingga PAID (Rp 0)
    const paid = applyFlexibleCreditInstallment(sisaKliring, {
      transactionDate: '2026-06-01',
      amount: 4_500_000,
      ref: 'LUNAS-KLIRING-1',
    });
    expect(paid.isCycleClosed).toBe(true);
    expect(paid.nextState.status).toBe('PAID');
    expect(paid.nextState.remaining_balance).toBe(0);
  });

  it('tracks seq, prev_rem, and new_rem across interleaved additions and installments', () => {
    let credit = createFlexibleCreditCycle({
      id: 'fc-bayar-1',
      member_id: 'mem-3',
      credit_type: 'BAYAR_SENDIRI',
      opened_date: '2026-01-05',
      due_date: '2026-03-05',
      initial_amount: 2_000_000,
      ref: 'BS-001',
    });
    expect(credit.additions[0]).toMatchObject({
      seq: 1,
      prev_rem: 0,
      new_rem: 2_000_000,
    });

    const p1 = applyFlexibleCreditInstallment(credit, {
      transactionDate: '2026-01-20',
      amount: 500_000,
      method: 'tunai',
      ref: 'ANG-BS-1',
    });
    credit = p1.nextState;

    credit = addFlexibleCreditAmount(credit, {
      transactionDate: '2026-02-01',
      amount: 1_000_000,
      dueDate: '2026-04-01',
      ref: 'BS-002',
    });
    expect(credit.remaining_balance).toBe(2_500_000);
    expect(credit.additions[1]).toMatchObject({
      seq: 2,
      prev_rem: 1_500_000,
      new_rem: 2_500_000,
    });
  });

  it('parses JSON columns safely regardless of corrupt strings, nulls, or pre-parsed values', () => {
    expect(parseFlexibleCreditAdditionsJson(null)).toEqual([]);
    expect(parseFlexibleCreditAdditionsJson('')).toEqual([]);
    expect(parseFlexibleCreditAdditionsJson('{bad json')).toEqual([]);
    expect(parseFlexibleCreditAdditionsJson('{"not":"an_array"}')).toEqual([]);

    const additionsJson = JSON.stringify([
      {
        seq: 1,
        date: '2026-01-10',
        amount: 250_000,
        due_date: '2026-02-10',
        prev_rem: 0,
        new_rem: 250_000,
        ref: 'POS-1',
      },
    ]);
    expect(parseFlexibleCreditAdditionsJson(additionsJson)).toEqual([
      {
        seq: 1,
        date: '2026-01-10',
        period: '2026-01',
        amount: 250_000,
        due_date: '2026-02-10',
        prev_rem: 0,
        new_rem: 250_000,
        ref: 'POS-1',
      },
    ]);

    const compactAdditions = [
      { dt: '2026-02-01', amt: '100000', due: '2026-03-01', ref: 'POS-2' },
    ];
    expect(parseFlexibleCreditAdditionsJson(compactAdditions)).toEqual([
      {
        date: '2026-02-01',
        period: '2026-02',
        amount: 100_000,
        due_date: '2026-03-01',
        ref: 'POS-2',
      },
    ]);

    expect(parseFlexibleCreditInstallmentsJson('not-json')).toEqual([]);
    expect(
      parseFlexibleCreditInstallmentsJson([
        { dt: '2026-02-15', amt: 50_000, rem_after: 200_000, m: 'tunai', ref: 'KW-10' },
      ])
    ).toEqual([
      {
        installment_number: 1,
        date: '2026-02-15',
        period: '2026-02',
        amount: 50_000,
        balance_after: 200_000,
        method: 'tunai',
        ref: 'KW-10',
      },
    ]);

    expect(parseFlexibleCreditMonthlySummaryJson('{invalid')).toEqual({});
    expect(
      parseFlexibleCreditMonthlySummaryJson('{"2026-01":{"added":250000,"paid":50000,"end_bal":200000}}')
    ).toEqual({
      '2026-01': { added: 250_000, paid: 50_000, end_bal: 200_000 },
    });

    expect(parseFlexibleCreditYearlySummaryJson(undefined)).toEqual({});
    expect(
      parseFlexibleCreditYearlySummaryJson({ '2026': { added: 250_000, paid: 50_000, end_bal: 200_000 } })
    ).toEqual({
      '2026': { added: 250_000, paid: 50_000, end_bal: 200_000 },
    });
  });

  it('hydrates D1 row and rebuilds summaries when monthly_summary_json is empty', () => {
    expect(isValidFlexibleCreditType('bon_toko')).toBe(true);
    expect(isValidFlexibleCreditType('INVALID')).toBe(false);
    expect(normalizeFlexibleCreditType('dana_talangan')).toBe('DANA_TALANGAN');
    expect(() => normalizeFlexibleCreditType('UNKNOWN')).toThrow(/tidak valid/i);
    expect(normalizeFlexibleCreditType('UNKNOWN', 'BON_TOKO')).toBe('BON_TOKO');
    expect(normalizeFlexibleCreditStatus('paid_off')).toBe('PAID');
    expect(normalizeFlexibleCreditStatus('ACTIVE')).toBe('ACTIVE');

    const hydrated = hydrateFlexibleCreditStateFromRow({
      id: 'fc-hydrate-1',
      member_id: 'mem-10',
      credit_type: 'bon_toko',
      opened_date: '2026-01-10',
      last_addition_date: '2026-02-01',
      due_date: '2026-02-28',
      total_principal_accumulated: 300_000,
      total_paid: 100_000,
      remaining_balance: 200_000,
      addition_count: 2,
      installment_count: 1,
      status: 'ACTIVE',
      additions_json: JSON.stringify([
        { date: '2026-01-10', period: '2026-01', amount: 200_000, due_date: '2026-02-10', ref: 'POS-1' },
        { date: '2026-02-01', period: '2026-02', amount: 100_000, due_date: '2026-02-28', ref: 'POS-2' },
      ]),
      installments_json: JSON.stringify([
        { installment_number: 1, date: '2026-02-10', period: '2026-02', amount: 100_000, balance_after: 200_000, ref: 'KW-1' },
      ]),
      monthly_summary_json: '{}',
      yearly_summary_json: '{}',
    });

    expect(hydrated.credit_type).toBe('BON_TOKO');
    expect(hydrated.remaining_balance).toBe(200_000);
    expect(hydrated.monthly_summary).toEqual({
      '2026-01': { added: 200_000, paid: 0, end_bal: 200_000 },
      '2026-02': { added: 100_000, paid: 100_000, end_bal: 200_000 },
    });
    expect(hydrated.yearly_summary).toEqual({
      '2026': { added: 300_000, paid: 100_000, end_bal: 200_000 },
    });
  });

  it('detects overdue status accurately across dates and balances', () => {
    const activeCredit = {
      due_date: '2026-02-15',
      remaining_balance: 150_000,
      status: 'ACTIVE' as const,
    };
    expect(isFlexibleCreditOverdue(activeCredit, '2026-02-14')).toBe(false);
    expect(isFlexibleCreditOverdue(activeCredit, '2026-02-15')).toBe(false);
    expect(isFlexibleCreditOverdue(activeCredit, '2026-02-16')).toBe(true);
    expect(
      isFlexibleCreditOverdue(
        { due_date: '2026-02-15', remaining_balance: 0, status: 'PAID' },
        '2026-02-16'
      )
    ).toBe(false);
    expect(isFlexibleCreditOverdue('2026-02-15', '2026-02-16', 50_000)).toBe(true);
    expect(isFlexibleCreditOverdue('2026-02-15', '2026-02-16', 0)).toBe(false);
  });

  it('cancels installment by ref or installmentNumber and shifts summaries', () => {
    let credit = createFlexibleCreditCycle({
      id: 'fc-cancel-ref',
      member_id: 'mem-11',
      credit_type: 'DANA_TALANGAN',
      opened_date: '2026-01-05',
      due_date: '2026-02-05',
      initial_amount: 500_000,
    });
    credit = applyFlexibleCreditInstallment(credit, {
      transactionDate: '2026-01-15',
      amount: 200_000,
      ref: 'ANG-REF-1',
    }).nextState;
    credit = applyFlexibleCreditInstallment(credit, {
      transactionDate: '2026-02-01',
      amount: 300_000,
      ref: 'ANG-REF-2',
    }).nextState;

    expect(credit.status).toBe('PAID');

    // Cancel by ref (case-insensitive & whitespace tolerant)
    const afterCancelRef = cancelFlexibleCreditInstallmentByRefOrNumber(credit, {
      ref: '  ang-ref-1  ',
    });
    expect(afterCancelRef.cancelledInstallment.amount).toBe(200_000);
    expect(afterCancelRef.nextState.status).toBe('ACTIVE');
    expect(afterCancelRef.nextState.remaining_balance).toBe(200_000);
    expect(afterCancelRef.nextState.installment_count).toBe(1);
    expect(afterCancelRef.nextState.installments[0]).toMatchObject({
      installment_number: 1,
      ref: 'ANG-REF-2',
      balance_after: 200_000,
    });
    expect(afterCancelRef.nextState.monthly_summary['2026-01']).toEqual({
      added: 500_000,
      paid: 0,
      end_bal: 500_000,
    });
    expect(afterCancelRef.nextState.monthly_summary['2026-02']).toEqual({
      added: 0,
      paid: 300_000,
      end_bal: 200_000,
    });

    // Cancel remaining by installmentNumber
    const afterCancelNum = cancelFlexibleCreditInstallmentByRefOrNumber(
      afterCancelRef.nextState,
      { installmentNumber: 1 }
    );
    expect(afterCancelNum.nextState.remaining_balance).toBe(500_000);
    expect(afterCancelNum.nextState.installment_count).toBe(0);

    expect(() =>
      cancelFlexibleCreditInstallmentByRefOrNumber(credit, { ref: 'TIDAK-ADA' })
    ).toThrow(/tidak ditemukan/i);
    expect(() => cancelFlexibleCreditInstallmentByRefOrNumber(credit, {})).toThrow(
      /wajib diisi/i
    );
  });
});
