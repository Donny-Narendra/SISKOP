import { describe, it, expect } from 'vitest';
import {
  addFlexibleCreditAmount,
  applyFlexibleCreditInstallment,
  cancelFlexibleCreditInstallment,
  createFlexibleCreditCycle,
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
});
