import { describe, it, expect } from 'vitest';
import {
  consolidateTopupCashFlowTransactions,
  extractTopupRelationsFromLoans,
  type CashFlowTransactionLike,
  type TopupLoanRelationMeta,
} from './topupCashFlowGrouping';

function makeInstallmentRow(
  period: number,
  overrides: Partial<CashFlowTransactionLike> = {}
): CashFlowTransactionLike {
  const id = `cf-inst-${period}-${String(period).padStart(4, '0')}`;
  return {
    id,
    tanggal: '02/12/2026',
    transaction_date: '2026-12-02',
    referensi: `CF-${id.slice(0, 8).toUpperCase()}`,
    deskripsi: `Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 (Bln ke-${period}) — 79060276 - ANWARUL MUSTOFA [KW2612-000${period}]`,
    kategori: 'angsuran_pinjaman',
    unit_usaha: 'Umum',
    kas_masuk: 500000,
    kas_keluar: 0,
    saldo_berjalan: 0,
    reference_id: `rep-${period}`,
    direction: 'in',
    created_at: `2026-12-02T08:00:0${period % 10}.000Z`,
    ...overrides,
  };
}

describe('topupCashFlowGrouping', () => {
  it('consolidates 13 top-up installments (Bln ke-2 s/d ke-14) into 1 summary row with subRows and exact total', () => {
    const disbursementRow: CashFlowTransactionLike = {
      id: 'cf-disb-1',
      tanggal: '02/12/2026',
      transaction_date: '2026-12-02',
      referensi: 'CF-DISB1',
      deskripsi:
        'Pencairan Pinjaman [LN2612-0001] — 79060276 - ANWARUL MUSTOFA (Tenor 20 Bln, Potong Top-Up: Rp 6.500.000)',
      kategori: 'pencairan_pinjaman',
      unit_usaha: 'Umum',
      kas_masuk: 0,
      kas_keluar: 10000000,
      saldo_berjalan: 0,
      reference_id: 'loan-new-1',
      direction: 'out',
      created_at: '2026-12-02T08:01:00.000Z',
    };

    const installmentRows = Array.from({ length: 13 }, (_, i) =>
      makeInstallmentRow(i + 2)
    );

    const relations: TopupLoanRelationMeta[] = [
      {
        oldLoanId: 'loan-old-1',
        oldLoanNumber: 'SALDO-AWAL-79060276-PINJAMANREGULER',
        newLoanId: 'loan-new-1',
        newLoanNumber: 'LN2612-0001',
        topupDate: '2026-12-02',
        settlementAmount: 6500000,
      },
    ];

    const consolidated = consolidateTopupCashFlowTransactions(
      [...installmentRows, disbursementRow],
      relations
    );

    expect(consolidated).toHaveLength(2);

    const groupRow = consolidated.find((r) => r.isTopupGroup);
    expect(groupRow).toBeDefined();
    expect(groupRow?.kategori).toBe('pelunasan_topup');
    expect(groupRow?.kas_masuk).toBe(6500000);
    expect(groupRow?.kas_keluar).toBe(0);
    expect(groupRow?.subRows).toHaveLength(13);
    expect(groupRow?.topupOldLoanNumber).toBe('SALDO-AWAL-79060276-PINJAMANREGULER');
    expect(groupRow?.topupNewLoanNumber).toBe('LN2612-0001');
    expect(groupRow?.deskripsi).toBe(
      'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)'
    );

    const outRow = consolidated.find((r) => r.direction === 'out');
    expect(outRow?.deskripsi).toContain(
      'Potong Pelunasan SALDO-AWAL-79060276-PINJAMANREGULER Rp 6.500.000'
    );

    // Idempotent when called a second time
    const secondPass = consolidateTopupCashFlowTransactions(consolidated, relations);
    expect(secondPass).toHaveLength(2);
    expect(secondPass[0]).toEqual(consolidated[0]);
    expect(secondPass[1]).toEqual(consolidated[1]);
  });

  it('groups legacy KW-MIGRASI top-up rows without swallowing an earlier historical Bln ke-1 payment', () => {
    const preTopupRow: CashFlowTransactionLike = {
      id: 'cf-hist-1',
      tanggal: '02/01/2026',
      transaction_date: '2026-01-02',
      referensi: 'CF-HIST1',
      deskripsi:
        'Angsuran Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Bln ke-1 — 79060276 - ANWARUL MUSTOFA [KW-MIGRASI/SALDO-AWAL-79060276-PINJAMANREGULER/B1]',
      kategori: 'angsuran_pinjaman',
      unit_usaha: 'Umum',
      kas_masuk: 500000,
      kas_keluar: 0,
      saldo_berjalan: 0,
      reference_id: 'sch-1',
      direction: 'in',
      created_at: '2026-01-02T08:00:00.000Z',
    };

    const legacyFutureTopupRows: CashFlowTransactionLike[] = [2, 3, 4].map((p) => ({
      id: `cf-mig-${p}`,
      tanggal: `02/0${p}/2027`,
      transaction_date: `2027-0${p}-02`,
      referensi: `CF-MIG${p}`,
      deskripsi: `Angsuran Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Bln ke-${p} — 79060276 - ANWARUL MUSTOFA [KW-MIGRASI/SALDO-AWAL-79060276-PINJAMANREGULER/B${p}]`,
      kategori: 'angsuran_pinjaman',
      unit_usaha: 'Umum',
      kas_masuk: 500000,
      kas_keluar: 0,
      saldo_berjalan: 0,
      reference_id: `sch-${p}`,
      direction: 'in' as const,
      created_at: '2026-12-02T09:00:00.000Z',
    }));

    const relations = extractTopupRelationsFromLoans([
      {
        id: 'loan-old-1',
        loan_number: 'SALDO-AWAL-79060276-PINJAMANREGULER',
        notes:
          'Saldo Awal Pinjaman | [LUNAS KOMPENSASI] Dilunasi penuh s/d angsuran terakhir sebesar Rp 1.500.000 dari pencairan pinjaman baru LN2612-0001',
      },
      {
        id: 'loan-new-1',
        loan_number: 'LN2612-0001',
        refinanced_loan_id: 'loan-old-1',
        topup_settlement_amount: 1500000,
        transaction_date: '2026-12-02',
      },
    ]);

    const result = consolidateTopupCashFlowTransactions(
      [preTopupRow, ...legacyFutureTopupRows],
      relations
    );

    expect(result).toHaveLength(2);
    const hist = result.find((r) => r.id === 'cf-hist-1');
    expect(hist).toBeDefined();
    expect(hist?.isTopupGroup).toBeUndefined();
    expect(hist?.kas_masuk).toBe(500000);

    const grouped = result.find((r) => r.isTopupGroup);
    expect(grouped).toBeDefined();
    expect(grouped?.transaction_date).toBe('2026-12-02');
    expect(grouped?.kas_masuk).toBe(1500000);
    expect(grouped?.subRows).toHaveLength(3);
    expect(grouped?.deskripsi).toBe(
      'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (3 Termin: Bln ke-2 s/d ke-4)'
    );
  });
});
