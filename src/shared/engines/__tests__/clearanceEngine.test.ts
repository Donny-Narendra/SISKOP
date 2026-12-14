import { describe, expect, it } from 'vitest';
import {
  allocateDeficitWaterfall,
  buildFrozenShuBasisSavings,
  buildFrozenShuBasisUsaha,
  classifySettlementType,
  computeClearancePreview,
  type ClearanceObligationItem,
} from '../clearanceEngine';
import {
  applyDepositClearanceCloseout,
  applyDepositIn,
  applyDepositWithdrawal,
  createDepositEngineState,
} from '../depositSummaryEngine';

describe('Phase 119 — Clearance Engine & Deposit Closeout', () => {
  it('applyDepositClearanceCloseout drains 100% of TIDAK_DITARIK, KHUSUS_BELANJA_POS, and PENCAIRAN_MASSAL while preserving yearly_summary integrity', () => {
    let pokok = createDepositEngineState({
      id: 'dep-pokok',
      member_id: 'mem-1',
      deposit_type_code: 'POKOK',
      usage_mode: 'TIDAK_DITARIK',
    });
    pokok = applyDepositIn(pokok, { amount: 100_000, periodKey: '2025-01', ref: 'INIT-SP' });

    let wajib = createDepositEngineState({
      id: 'dep-wajib',
      member_id: 'mem-1',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    wajib = applyDepositIn(wajib, { amount: 250_000, periodKey: '2025-12', ref: 'SW-2025-12' });
    wajib = applyDepositIn(wajib, { amount: 250_000, periodKey: '2026-01', ref: 'SW-2026-01' });

    let belanja = createDepositEngineState({
      id: 'dep-belanja',
      member_id: 'mem-1',
      deposit_type_code: 'BELANJA',
      usage_mode: 'KHUSUS_BELANJA_POS',
    });
    belanja = applyDepositIn(belanja, { amount: 150_000, periodKey: '2026-02', ref: 'SB-2026-02' });

    let lebaran = createDepositEngineState({
      id: 'dep-lebaran',
      member_id: 'mem-1',
      deposit_type_code: 'LEBARAN',
      usage_mode: 'PENCAIRAN_MASSAL',
    });
    // Lebaran saldo sudah Rp 0 sebelum kliring
    expect(lebaran.balance).toBe(0);

    // Non-clearance regular withdrawal must still stay blocked on TIDAK_DITARIK & KHUSUS_BELANJA_POS
    expect(() => applyDepositWithdrawal(wajib, 50_000, '2026-03', 'WD-1')).toThrow();
    expect(() => applyDepositWithdrawal(belanja, 50_000, '2026-03', 'WD-2')).toThrow();

    // Freeze basis BEFORE closeout
    const frozenBefore = buildFrozenShuBasisSavings([pokok, wajib, belanja, lebaran]);
    expect(frozenBefore).toEqual({
      pokok: 100_000,
      wajib: 500_000,
      belanja: 150_000,
      lebaran: 0,
      other: 0,
      total: 750_000,
      by_code: {
        POKOK: 100_000,
        WAJIB: 500_000,
        BELANJA: 150_000,
        LEBARAN: 0,
      },
    });

    const cPokok = applyDepositClearanceCloseout(pokok, '2026-06-15', 'KLR-001');
    const cWajib = applyDepositClearanceCloseout(wajib, '2026-06-15', 'KLR-001');
    const cBelanja = applyDepositClearanceCloseout(belanja, '2026-06-15', 'KLR-001');
    const cLebaran = applyDepositClearanceCloseout(lebaran, '2026-06-15', 'KLR-001');

    expect(cPokok.closedAmount).toBe(100_000);
    expect(cPokok.nextState.balance).toBe(0);
    expect(cPokok.nextState.status).toBe('CLOSED');
    expect(cPokok.nextState.yearly_summary['2025']).toEqual({
      in: 100_000,
      out: 0,
      end_bal: 100_000,
      paid_months: 1,
    });
    expect(cPokok.nextState.yearly_summary['2026']).toEqual({
      in: 0,
      out: 100_000,
      end_bal: 0,
      paid_months: 0,
    });

    expect(cWajib.closedAmount).toBe(500_000);
    expect(cWajib.nextState.balance).toBe(0);
    expect(cWajib.nextState.status).toBe('CLOSED');
    expect(cWajib.nextState.monthly_summary['2026-06']).toEqual({
      in: 0,
      out: 500_000,
      end_bal: 0,
      paid: false,
      refs: ['KLR-001'],
    });
    expect(cWajib.nextState.yearly_summary['2025']).toEqual({
      in: 250_000,
      out: 0,
      end_bal: 250_000,
      paid_months: 1,
    });
    expect(cWajib.nextState.yearly_summary['2026']).toEqual({
      in: 250_000,
      out: 500_000,
      end_bal: 0,
      paid_months: 1,
    });

    expect(cBelanja.closedAmount).toBe(150_000);
    expect(cBelanja.nextState.balance).toBe(0);
    expect(cBelanja.nextState.status).toBe('CLOSED');

    // Zero-balance deposit closes cleanly without dummy monthly_summary movement
    expect(cLebaran.closedAmount).toBe(0);
    expect(cLebaran.nextState.balance).toBe(0);
    expect(cLebaran.nextState.status).toBe('CLOSED');
    expect(cLebaran.nextState.monthly_summary).toEqual({});

    // Invalid calendar date rejected
    expect(() => applyDepositClearanceCloseout(pokok, '2026-02-30', 'KLR-BAD')).toThrow();
    expect(() => applyDepositClearanceCloseout(pokok, 'invalid', 'KLR-BAD')).toThrow();
  });

  it('buildFrozenShuBasisSavings canonicalizes SP/SW/SB/SL/SHR/THR codes and buildFrozenShuBasisUsaha sanitizes integers', () => {
    const savings = buildFrozenShuBasisSavings([
      { deposit_type_code: 'sp', balance: 100_000 },
      { deposit_type_code: 'SW', balance: 400_000 },
      { deposit_type_code: 'sb', balance: 75_000 },
      { deposit_type_code: 'sl', balance: 120_000 },
      { deposit_type_code: 'SHR', balance: 30_000 },
      { deposit_type_code: 'THR', balance: 50_000 },
      { deposit_type_code: 'SUKARELA', balance: 25_000 },
      { deposit_type_code: 'POKOK', balance: -10_000 }, // clamped to 0
    ]);

    expect(savings).toEqual({
      pokok: 100_000,
      wajib: 400_000,
      belanja: 75_000,
      lebaran: 200_000,
      other: 25_000,
      total: 800_000,
      by_code: {
        POKOK: 100_000,
        WAJIB: 400_000,
        BELANJA: 75_000,
        LEBARAN: 200_000,
        SUKARELA: 25_000,
      },
    });

    const usaha = buildFrozenShuBasisUsaha({
      ytd_shopping: 1_250_000.4,
      ytd_loan_margin: 310_000.6,
      ytd_loan_principal_paid: -500,
    });
    expect(usaha).toEqual({
      ytd_shopping: 1_250_000,
      ytd_loan_margin: 310_001,
      ytd_loan_principal_paid: 0,
    });
  });

  it('allocateDeficitWaterfall strictly follows BON_TOKO -> DANA_TALANGAN -> BAYAR_SENDIRI -> Non-Reguler -> REGULER and preserves exact residual', () => {
    // Deliberately provide obligations in reverse / scrambled order
    const obligations: ClearanceObligationItem[] = [
      {
        id: 'loan-reg-2',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'REGULER',
        approval_date: '2026-02-01',
        remaining_amount: 1_000_000,
      },
      {
        id: 'loan-reg-1',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'REGULER',
        approval_date: '2025-11-01',
        remaining_amount: 800_000,
      },
      {
        id: 'loan-barang-1',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'PEMBIAYAAN_BARANG',
        approval_date: '2026-01-10',
        remaining_amount: 600_000,
      },
      {
        id: 'loan-bssipa-1',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'BSSIPA',
        approval_date: '2026-03-05',
        remaining_amount: 500_000,
      },
      {
        id: 'fc-bs-1',
        source: 'FLEXIBLE_CREDIT',
        credit_type: 'BAYAR_SENDIRI',
        approval_date: '2026-03-01',
        remaining_amount: 400_000,
      },
      {
        id: 'fc-dt-1',
        source: 'FLEXIBLE_CREDIT',
        credit_type: 'DANA_TALANGAN',
        approval_date: '2026-04-01',
        remaining_amount: 300_000,
      },
      {
        id: 'fc-bon-1',
        source: 'FLEXIBLE_CREDIT',
        credit_type: 'BON_TOKO',
        approval_date: '2026-05-01',
        remaining_amount: 200_000,
      },
    ];

    // Total obligations = 200k + 300k + 400k + 600k + 500k + 800k + 1,000k = 3,800,000
    // Savings pool = 1,750,000 -> Deficit = -2,050,000
    // Expected waterfall consumption:
    // 1. BON_TOKO (200k): offset 200k, residual 0 (pool left 1,550k)
    // 2. DANA_TALANGAN (300k): offset 300k, residual 0 (pool left 1,250k)
    // 3. BAYAR_SENDIRI (400k): offset 400k, residual 0 (pool left 850k)
    // 4. PEMBIAYAAN_BARANG 2026-01-10 (600k): offset 600k, residual 0 (pool left 250k)
    // 5. BSSIPA 2026-03-05 (500k): offset 250k, residual 250k (pool left 0)
    // 6. REGULER 2025-11-01 (800k): offset 0, residual 800k
    // 7. REGULER 2026-02-01 (1,000k): offset 0, residual 1,000k
    // Residual sum = 250k + 800k + 1,000k = 2,050,000 == abs(selisih)
    const result = allocateDeficitWaterfall(1_750_000, obligations);

    expect(result.total_savings_pool).toBe(1_750_000);
    expect(result.total_obligations).toBe(3_800_000);
    expect(result.total_allocated).toBe(1_750_000);
    expect(result.total_residual).toBe(2_050_000);
    expect(result.unallocated_savings).toBe(0);

    expect(result.allocations.map((a) => a.id)).toEqual([
      'fc-bon-1',
      'fc-dt-1',
      'fc-bs-1',
      'loan-barang-1',
      'loan-bssipa-1',
      'loan-reg-1',
      'loan-reg-2',
    ]);

    expect(
      result.allocations.map((a) => ({
        id: a.id,
        offset: a.allocated_offset,
        residual: a.residual_uncovered,
      }))
    ).toEqual([
      { id: 'fc-bon-1', offset: 200_000, residual: 0 },
      { id: 'fc-dt-1', offset: 300_000, residual: 0 },
      { id: 'fc-bs-1', offset: 400_000, residual: 0 },
      { id: 'loan-barang-1', offset: 600_000, residual: 0 },
      { id: 'loan-bssipa-1', offset: 250_000, residual: 250_000 },
      { id: 'loan-reg-1', offset: 0, residual: 800_000 },
      { id: 'loan-reg-2', offset: 0, residual: 1_000_000 },
    ]);
  });

  it('classifies all 4 settlement modes and computes integrated 3-engine preview', () => {
    expect(classifySettlementType(500_000)).toBe('SURPLUS');
    expect(classifySettlementType(0)).toBe('IMPAS');
    expect(classifySettlementType(-250_000, 'PAY_NOW')).toBe('DEFICIT_PAID');
    expect(classifySettlementType(-250_000, 'INSTALLMENT')).toBe('DEFICIT_INSTALLMENT');
    expect(() => classifySettlementType(-100_000)).toThrow();

    const preview = computeClearancePreview({
      deposits: [
        { deposit_type_code: 'SP', balance: 100_000 },
        { deposit_type_code: 'SW', balance: 400_000 },
      ],
      loans: [
        {
          id: 'loan-1',
          loan_type_code: 'REGULER',
          approval_date: '2026-01-15',
          remaining_principal: 700_000,
        },
      ],
      flexible_credits: [
        {
          id: 'fc-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-03-10',
          remaining_balance: 150_000,
        },
      ],
      ytd_shopping: 600_000,
      ytd_loan_margin: 45_000,
      ytd_loan_principal_paid: 300_000,
      deficit_mode: 'INSTALLMENT',
    });

    expect(preview.total_savings).toBe(500_000);
    expect(preview.total_loans).toBe(700_000);
    expect(preview.total_flexible_credits).toBe(150_000);
    expect(preview.total_obligations).toBe(850_000);
    expect(preview.selisih).toBe(-350_000);
    expect(preview.abs_selisih).toBe(350_000);
    expect(preview.position).toBe('DEFICIT');
    expect(preview.settlement_type).toBe('DEFICIT_INSTALLMENT');
    expect(preview.shu_basis_savings.total).toBe(500_000);
    expect(preview.shu_basis_usaha).toEqual({
      ytd_shopping: 600_000,
      ytd_loan_margin: 45_000,
      ytd_loan_principal_paid: 300_000,
    });
    expect(preview.waterfall_preview?.total_residual).toBe(350_000);
    expect(preview.waterfall_preview?.allocations).toEqual([
      expect.objectContaining({
        id: 'fc-1',
        credit_type: 'BON_TOKO',
        allocated_offset: 150_000,
        residual_uncovered: 0,
      }),
      expect.objectContaining({
        id: 'loan-1',
        loan_type_code: 'REGULER',
        allocated_offset: 350_000,
        residual_uncovered: 350_000,
      }),
    ]);
  });

  it('treats GAJISIPA (Pinjaman Reguler master code) as rank 5 after Non-Reguler PEMBIAYAAN_BARANG', () => {
    const result = allocateDeficitWaterfall(500_000, [
      {
        id: 'loan-gajisipa',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'GAJISIPA',
        approval_date: '2026-01-01',
        remaining_amount: 600_000,
      },
      {
        id: 'loan-barang',
        source: 'SCHEDULED_LOAN',
        loan_type_code: 'PEMBIAYAAN_BARANG',
        approval_date: '2026-02-01',
        remaining_amount: 400_000,
      },
    ]);

    expect(result.allocations.map((a) => a.id)).toEqual(['loan-barang', 'loan-gajisipa']);
    expect(result.allocations[0]).toMatchObject({
      id: 'loan-barang',
      priority_rank: 4,
      allocated_offset: 400_000,
      residual_uncovered: 0,
    });
    expect(result.allocations[1]).toMatchObject({
      id: 'loan-gajisipa',
      priority_rank: 5,
      allocated_offset: 100_000,
      residual_uncovered: 500_000,
    });
  });
});
