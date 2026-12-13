import { describe, it, expect } from 'vitest';
import {
  applyDepositIn,
  applyDepositWithdrawal,
  applyLebaranMassPayout,
  applyPosBelanjaSpend,
  cancelDepositPayment,
  cancelLebaranPayout,
  createDepositEngineState,
  inferDepositUsageMode,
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

  it('infers usage_mode accurately from deposit type code and explicit mode', () => {
    expect(inferDepositUsageMode('BELANJA')).toBe('KHUSUS_BELANJA_POS');
    expect(inferDepositUsageMode('sb')).toBe('KHUSUS_BELANJA_POS');
    expect(inferDepositUsageMode('LEBARAN')).toBe('PENCAIRAN_MASSAL');
    expect(inferDepositUsageMode('SL')).toBe('PENCAIRAN_MASSAL');
    expect(inferDepositUsageMode('SHR')).toBe('PENCAIRAN_MASSAL');
    expect(inferDepositUsageMode('WAJIB')).toBe('TIDAK_DITARIK');
    expect(inferDepositUsageMode('SW')).toBe('TIDAK_DITARIK');
    expect(inferDepositUsageMode('POKOK')).toBe('TIDAK_DITARIK');
    expect(inferDepositUsageMode('SP')).toBe('TIDAK_DITARIK');
    expect(inferDepositUsageMode('CUSTOM', 'KHUSUS_BELANJA_POS')).toBe('KHUSUS_BELANJA_POS');
    expect(inferDepositUsageMode('BELANJA', 'INVALID_MODE')).toBe('KHUSUS_BELANJA_POS');
  });

  it('handles applyDepositWithdrawal rules: allows valid PENCAIRAN_MASSAL withdrawal preserving paid: true, and blocks KHUSUS_BELANJA_POS, TIDAK_DITARIK, and insufficient balance', () => {
    let lebaran = createDepositEngineState({
      id: 'dep-lbr-wd',
      member_id: 'mem-1',
      deposit_type_code: 'LEBARAN',
      usage_mode: 'PENCAIRAN_MASSAL',
    });
    lebaran = applyDepositIn(lebaran, { amount: 300_000, periodKey: '2026-02', ref: 'SETOR-1' });
    lebaran = applyDepositWithdrawal(lebaran, 120_000, '2026-02', 'WD-001');

    expect(lebaran.balance).toBe(180_000);
    expect(lebaran.total_out_all_time).toBe(120_000);
    expect(lebaran.monthly_summary['2026-02']).toEqual({
      in: 300_000,
      out: 120_000,
      end_bal: 180_000,
      paid: true,
      refs: ['SETOR-1', 'WD-001'],
    });

    expect(() => applyDepositWithdrawal(lebaran, 200_000, '2026-02', 'WD-002')).toThrow(
      /tidak mencukupi/i
    );

    let belanja = createDepositEngineState({
      id: 'dep-blj-wd',
      member_id: 'mem-1',
      deposit_type_code: 'BELANJA',
      usage_mode: 'KHUSUS_BELANJA_POS',
    });
    belanja = applyDepositIn(belanja, { amount: 100_000, periodKey: '2026-02', ref: 'SETOR-BLJ' });
    expect(() => applyDepositWithdrawal(belanja, 50_000, '2026-02', 'WD-BLJ')).toThrow(
      /Kasir POS|dilarang tarik tunai/i
    );

    let wajib = createDepositEngineState({
      id: 'dep-wjb-wd',
      member_id: 'mem-1',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    wajib = applyDepositIn(wajib, { amount: 100_000, periodKey: '2026-02', ref: 'SETOR-WJB' });
    expect(() => applyDepositWithdrawal(wajib, 50_000, '2026-02', 'WD-WJB')).toThrow(
      /tidak dapat ditarik secara reguler/i
    );
  });

  it('relays multi-year chronological end_bal accurately and supports partial cancel pembayaran', () => {
    let state = createDepositEngineState({
      id: 'dep-multi-year',
      member_id: 'mem-2',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });

    state = applyDepositIn(state, { amount: 100_000, periodKey: '2024-12', ref: 'BATCH-2024-12' });
    state = applyDepositIn(state, { amount: 100_000, periodKey: '2025-01', ref: 'BATCH-2025-01-A' });
    state = applyDepositIn(state, { amount: 50_000, periodKey: '2025-01', ref: 'BATCH-2025-01-B' });
    state = applyDepositIn(state, { amount: 100_000, periodKey: '2025-12', ref: 'BATCH-2025-12' });
    state = applyDepositIn(state, { amount: 100_000, periodKey: '2026-01', ref: 'BATCH-2026-01' });

    expect(state.balance).toBe(450_000);
    expect(state.yearly_summary['2024']).toEqual({
      in: 100_000,
      out: 0,
      end_bal: 100_000,
      paid_months: 1,
    });
    expect(state.yearly_summary['2025']).toEqual({
      in: 250_000,
      out: 0,
      end_bal: 350_000,
      paid_months: 2,
    });
    expect(state.yearly_summary['2026']).toEqual({
      in: 100_000,
      out: 0,
      end_bal: 450_000,
      paid_months: 1,
    });

    // Partial cancel pembayaran pada 2025-01: batalkan 50.000 (BATCH-2025-01-B)
    state = cancelDepositPayment(state, {
      periodKey: '2025-01',
      amount: 50_000,
      ref: 'BATCH-2025-01-B',
    });

    expect(state.balance).toBe(400_000);
    expect(state.monthly_summary['2025-01']).toEqual({
      in: 100_000,
      out: 0,
      end_bal: 200_000,
      paid: true, // masih ada setoran 100.000 -> tetap paid: true
      refs: ['BATCH-2025-01-A'],
    });
    expect(state.monthly_summary['2025-12']?.end_bal).toBe(300_000);
    expect(state.monthly_summary['2026-01']?.end_bal).toBe(400_000);
    expect(state.yearly_summary['2025']).toEqual({
      in: 200_000,
      out: 0,
      end_bal: 300_000,
      paid_months: 2,
    });
    expect(state.yearly_summary['2026']).toEqual({
      in: 100_000,
      out: 0,
      end_bal: 400_000,
      paid_months: 1,
    });
  });
});
