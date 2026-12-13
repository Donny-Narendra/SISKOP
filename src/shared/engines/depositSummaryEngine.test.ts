import { describe, it, expect } from 'vitest';
import {
  applyDepositIn,
  applyLebaranMassPayout,
  applyPosBelanjaSpend,
  cancelDepositPayment,
  cancelLebaranPayout,
  createDepositEngineState,
} from './depositSummaryEngine';

describe('Mesin 2 — depositSummaryEngine', () => {
  it('handles Simpanan WAJIB batch deposits and cancel pembayaran with cascading end_bal', () => {
    let wajib = createDepositEngineState({
      id: 'dep-wajib-1',
      member_id: 'mem-1',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });

    wajib = applyDepositIn(wajib, { amount: 100_000, periodKey: '2026-01', ref: 'BATCH-2026-01' });
    wajib = applyDepositIn(wajib, { amount: 100_000, periodKey: '2026-02', ref: 'BATCH-2026-02' });
    wajib = applyDepositIn(wajib, { amount: 100_000, periodKey: '2026-03', ref: 'BATCH-2026-03' });

    expect(wajib.balance).toBe(300_000);
    expect(wajib.total_in_all_time).toBe(300_000);
    expect(wajib.last_paid_period).toBe('2026-03');
    expect(wajib.yearly_summary['2026']).toEqual({
      in: 300_000,
      out: 0,
      end_bal: 300_000,
      paid_months: 3,
    });

    // Cancel pembayaran untuk bulan 2026-02 -> end_bal 2026-02 & 2026-03 ikut terkoreksi
    wajib = cancelDepositPayment(wajib, {
      periodKey: '2026-02',
      amount: 100_000,
      ref: 'BATCH-2026-02',
    });

    expect(wajib.balance).toBe(200_000);
    expect(wajib.monthly_summary['2026-02']).toEqual({
      in: 0,
      out: 0,
      end_bal: 100_000,
      paid: false,
    });
    expect(wajib.monthly_summary['2026-03']?.end_bal).toBe(200_000);
    expect(wajib.yearly_summary['2026']).toEqual({
      in: 200_000,
      out: 0,
      end_bal: 200_000,
      paid_months: 2,
    });
  });

  it('spends Simpanan BELANJA at POS down to Rp 0 while preserving paid: true compliance status', () => {
    let belanja = createDepositEngineState({
      id: 'dep-belanja-1',
      member_id: 'mem-1',
      deposit_type_code: 'BELANJA',
      usage_mode: 'KHUSUS_BELANJA_POS',
    });

    belanja = applyDepositIn(belanja, {
      amount: 250_000,
      periodKey: '2026-03',
      ref: 'BATCH-BLJ-2026-03',
    });
    expect(belanja.balance).toBe(250_000);
    expect(belanja.monthly_summary['2026-03']?.paid).toBe(true);

    // Dibelanjakan penuh 100% di POS sampai saldo Rp 0
    belanja = applyPosBelanjaSpend(belanja, 150_000, '2026-03', 'POS-001');
    belanja = applyPosBelanjaSpend(belanja, 100_000, '2026-03', 'POS-002');

    expect(belanja.balance).toBe(0);
    expect(belanja.total_in_all_time).toBe(250_000);
    expect(belanja.total_out_all_time).toBe(250_000);
    expect(belanja.monthly_summary['2026-03']).toEqual({
      in: 250_000,
      out: 250_000,
      end_bal: 0,
      paid: true, // tetap Lunas kepatuhan meski saldo Rp 0
      refs: ['BATCH-BLJ-2026-03', 'POS-001', 'POS-002'],
    });
    expect(belanja.last_paid_period).toBe('2026-03');

    // Guard: pemakaian melebihi saldo ditolak keras
    expect(() => applyPosBelanjaSpend(belanja, 1_000, '2026-03', 'POS-003')).toThrow(
      /tidak mencukupi/i
    );
  });

  it('executes 100% Lebaran mass payout to Rp 0 and restores exact balance on cancel pencairan', () => {
    let lebaran = createDepositEngineState({
      id: 'dep-lebaran-1',
      member_id: 'mem-1',
      deposit_type_code: 'LEBARAN',
      usage_mode: 'PENCAIRAN_MASSAL',
      custom_monthly_rate: 200_000,
    });

    lebaran = applyDepositIn(lebaran, { amount: 200_000, periodKey: '2025-11', ref: 'LBR-1' });
    lebaran = applyDepositIn(lebaran, { amount: 200_000, periodKey: '2025-12', ref: 'LBR-2' });
    lebaran = applyDepositIn(lebaran, { amount: 200_000, periodKey: '2026-01', ref: 'LBR-3' });

    expect(lebaran.balance).toBe(600_000);

    // Pencairan massal 100% -> balance kembali tepat ke Rp 0
    const payout = applyLebaranMassPayout(lebaran, '2026-03', '2026-03-20', 'CYCLE-LBR-2026');
    expect(payout.payoutAmount).toBe(600_000);
    expect(payout.nextState.balance).toBe(0);
    expect(payout.nextState.total_out_all_time).toBe(600_000);
    expect(payout.nextState.monthly_summary['2026-03']).toEqual({
      in: 0,
      out: 600_000,
      end_bal: 0,
      paid: false,
      refs: ['CYCLE-LBR-2026'],
    });

    // Cancel pencairan -> saldo pulih persis ke Rp 600.000
    const restored = cancelLebaranPayout(
      payout.nextState,
      '2026-03',
      payout.payoutAmount,
      'CYCLE-LBR-2026'
    );
    expect(restored.balance).toBe(600_000);
    expect(restored.total_out_all_time).toBe(0);
    expect(restored.yearly_summary['2026']?.end_bal).toBe(600_000);
  });
});
