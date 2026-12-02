import { describe, expect, it } from 'vitest';
import {
  buildCashFlowJournalEntry,
  buildLoanVoucherJournal,
  buildReceiptVoucherJournal,
  getJournalCounterpartInfo,
  resolveCounterpartAccount,
  resolveDoubleEntryJournal,
} from './journalAccountMapper';
import * as legacyAlias from './cashFlowJournalMapping';

describe('journalAccountMapper', () => {
  it('re-exports all mapper symbols cleanly through cashFlowJournalMapping.ts', () => {
    expect(legacyAlias.resolveCounterpartAccount).toBe(resolveCounterpartAccount);
    expect(legacyAlias.getJournalCounterpartInfo).toBe(getJournalCounterpartInfo);
    expect(legacyAlias.resolveDoubleEntryJournal).toBe(resolveDoubleEntryJournal);
    expect(legacyAlias.buildCashFlowJournalEntry).toBe(buildCashFlowJournalEntry);
    expect(legacyAlias.buildLoanVoucherJournal).toBe(buildLoanVoucherJournal);
    expect(legacyAlias.buildReceiptVoucherJournal).toBe(buildReceiptVoucherJournal);
  });

  describe('resolveDoubleEntryJournal & buildCashFlowJournalEntry', () => {
    it('maps setoran simpanan to DEBET Kas Brankas and KREDIT Kewajiban Simpanan Anggota', () => {
      const voucher = resolveDoubleEntryJournal({
        type: 'in',
        category: 'SETORAN_SIMPANAN',
        kas_masuk: 350000,
        kas_keluar: 0,
        description: 'Setoran Simpanan Wajib Anggota',
      });

      expect(voucher).not.toBeNull();
      expect(voucher?.isBalanced).toBe(true);
      expect(voucher?.totalDebit).toBe(350000);
      expect(voucher?.totalCredit).toBe(350000);
      expect(voucher?.lines).toEqual([
        {
          accountName: 'Kas Brankas',
          side: 'DEBET',
          debit: 350000,
          credit: 0,
        },
        {
          accountName: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
          side: 'KREDIT',
          debit: 0,
          credit: 350000,
        },
      ]);
      expect(
        buildCashFlowJournalEntry({
          type: 'in',
          category: 'SETORAN_SIMPANAN',
          kas_masuk: 350000,
          kas_keluar: 0,
          description: 'Setoran Simpanan Wajib Anggota',
        })
      ).toEqual(voucher);
    });

    it('maps regular loan installment to DEBET Kas Brankas and KREDIT Piutang Pinjaman Anggota (Berkurang)', () => {
      const voucher = buildCashFlowJournalEntry({
        direction: 'in',
        category: 'angsuran_pinjaman',
        amount: 750000,
        description: 'Angsuran Pinjaman [LOAN-001] Bln ke-3 — 88010001 - Budi',
      });

      expect(voucher).not.toBeNull();
      expect(voucher?.isBalanced).toBe(true);
      expect(voucher?.totalDebit).toBe(750000);
      expect(voucher?.totalCredit).toBe(750000);
      expect(voucher?.lines).toEqual([
        {
          accountName: 'Kas Brankas',
          side: 'DEBET',
          debit: 750000,
          credit: 0,
        },
        {
          accountName: 'Piutang Pinjaman Anggota (Berkurang)',
          side: 'KREDIT',
          debit: 0,
          credit: 750000,
        },
      ]);
    });

    it('maps top-up compensation with extracted old and new loan numbers without touching Kas Brankas', () => {
      const voucher = resolveDoubleEntryJournal({
        kategori: 'angsuran_pinjaman',
        kas_masuk: 6500000,
        kas_keluar: 0,
        deskripsi:
          'Pelunasan Pinjaman (SALDO-AWAL-79060276-PINJAMANREGULER) Potong Hutang Terbaru LN2612-0001 • 79060276 - ANWARUL MUSTOFA (13 Termin: Bln ke-2 s/d ke-14)',
      });

      expect(voucher).not.toBeNull();
      expect(voucher?.isBalanced).toBe(true);
      expect(voucher?.totalDebit).toBe(6500000);
      expect(voucher?.totalCredit).toBe(6500000);
      expect(voucher?.lines).toEqual([
        {
          accountName: 'Piutang Pinjaman Baru (LN2612-0001)',
          side: 'DEBET',
          debit: 6500000,
          credit: 0,
        },
        {
          accountName:
            'Piutang Pinjaman Lama (SALDO-AWAL-79060276-PINJAMANREGULER) — Lunas Kompensasi',
          side: 'KREDIT',
          debit: 0,
          credit: 6500000,
        },
      ]);
    });

    it('maps PELUNASAN_TOPUP and [KW-TOPUP/...] markers with fallback when loan numbers are omitted', () => {
      const genericTopup = resolveDoubleEntryJournal({
        type: 'in',
        category: 'PELUNASAN_TOPUP',
        amount: 2000000,
        description: 'Pelunasan Top-Up Pinjaman',
      });

      expect(genericTopup?.isBalanced).toBe(true);
      expect(genericTopup?.lines).toEqual([
        {
          accountName: 'Potongan Pencairan Pinjaman Baru',
          side: 'DEBET',
          debit: 2000000,
          credit: 0,
        },
        {
          accountName: 'Piutang Pinjaman Anggota (Berkurang)',
          side: 'KREDIT',
          debit: 0,
          credit: 2000000,
        },
      ]);

      const kwTopup = resolveDoubleEntryJournal({
        type: 'in',
        category: 'angsuran_pinjaman',
        amount: 500000,
        description: 'Angsuran ke-2 [KW-TOPUP/LN2610-0002/B2] Kompensasi Top-Up',
      });

      expect(kwTopup?.isBalanced).toBe(true);
      expect(kwTopup?.lines[0].accountName).toBe('Potongan Pencairan Pinjaman Baru');
      expect(kwTopup?.lines[1].accountName).toBe(
        'Piutang Pinjaman Lama (LN2610-0002) — Lunas Kompensasi'
      );

      const lunasKompensasi = resolveDoubleEntryJournal({
        type: 'in',
        category: 'angsuran_pinjaman',
        amount: 2000000,
        description:
          '[LUNAS KOMPENSASI] Pinjaman LOAN-OLD-100 dilunasi penuh dari pencairan pinjaman baru LOAN-NEW-200',
      });

      expect(lunasKompensasi?.isBalanced).toBe(true);
      expect(lunasKompensasi?.lines[0].accountName).toBe(
        'Piutang Pinjaman Baru (LOAN-NEW-200)'
      );
      expect(lunasKompensasi?.lines[1].accountName).toBe(
        'Piutang Pinjaman Lama (LOAN-OLD-100) — Lunas Kompensasi'
      );
    });

    it('maps full loan disbursement and goods financing to DEBET Piutang Pembiayaan / Pinjaman and KREDIT Kas Brankas', () => {
      const cashLoan = resolveDoubleEntryJournal({
        type: 'out',
        category: 'pencairan_pinjaman',
        amount: 10000000,
        description: 'Pencairan Pinjaman [LN2612-0005] — 88010001 - Budi',
      });

      expect(cashLoan?.isBalanced).toBe(true);
      expect(cashLoan?.totalDebit).toBe(10000000);
      expect(cashLoan?.totalCredit).toBe(10000000);
      expect(cashLoan?.lines).toEqual([
        {
          accountName: 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)',
          side: 'DEBET',
          debit: 10000000,
          credit: 0,
        },
        {
          accountName: 'Kas Brankas',
          side: 'KREDIT',
          debit: 0,
          credit: 10000000,
        },
      ]);

      const goodsLoan = resolveDoubleEntryJournal({
        type: 'out',
        category: 'pembiayaan_barang',
        kas_keluar: 50000000,
        kas_masuk: 0,
        deskripsi: 'Pembiayaan Barang (Laptop Kantor) — 88010001 - Budi',
      });

      expect(goodsLoan?.isBalanced).toBe(true);
      expect(goodsLoan?.lines[0]).toEqual({
        accountName: 'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)',
        side: 'DEBET',
        debit: 50000000,
        credit: 0,
      });
      expect(goodsLoan?.lines[1]).toEqual({
        accountName: 'Kas Brankas',
        side: 'KREDIT',
        debit: 0,
        credit: 50000000,
      });
    });

    it('maps top-up disbursement cash_flow rows into 3 balanced lines when Potong Pelunasan or Potong Top-Up is present', () => {
      const topupDisb = resolveDoubleEntryJournal({
        type: 'out',
        category: 'pencairan_pinjaman',
        kas_keluar: 13500000,
        kas_masuk: 0,
        deskripsi:
          'Pencairan Pinjaman [LN2612-0001] — 79060276 - ANWARUL MUSTOFA (Tenor 20 Bln, Potong Pelunasan SALDO-AWAL-79060276-PINJAMANREGULER Rp 6.500.000)',
      });

      expect(topupDisb?.isBalanced).toBe(true);
      expect(topupDisb?.totalDebit).toBe(20000000);
      expect(topupDisb?.totalCredit).toBe(20000000);
      expect(topupDisb?.lines).toEqual([
        {
          accountName: 'Piutang Pinjaman Baru (LN2612-0001)',
          side: 'DEBET',
          debit: 20000000,
          credit: 0,
        },
        {
          accountName: 'Piutang Pinjaman Lama (SALDO-AWAL-79060276-PINJAMANREGULER)',
          side: 'KREDIT',
          debit: 0,
          credit: 6500000,
        },
        {
          accountName: 'Kas Brankas (Pencairan Bersih)',
          side: 'KREDIT',
          debit: 0,
          credit: 13500000,
        },
      ]);

      const topupCutOnlyAmt = resolveDoubleEntryJournal({
        type: 'out',
        category: 'pencairan_pinjaman',
        amount: 3000000,
        description: 'Pencairan Pinjaman [LN2612-0009] — Potong Top-Up: Rp 2.000.000',
      });

      expect(topupCutOnlyAmt?.isBalanced).toBe(true);
      expect(topupCutOnlyAmt?.totalDebit).toBe(5000000);
      expect(topupCutOnlyAmt?.totalCredit).toBe(5000000);
      expect(topupCutOnlyAmt?.lines[1].accountName).toBe(
        'Piutang Pinjaman Lama — Lunas Kompensasi'
      );
    });

    it('orders DEBET before KREDIT for other categories and handles unknown category fallbacks', () => {
      const withdrawal = resolveDoubleEntryJournal({
        type: 'out',
        category: 'penarikan_simpanan',
        kas_keluar: 1000000,
        description: 'Penarikan Simpanan Sukarela',
      });
      expect(withdrawal?.isBalanced).toBe(true);
      expect(withdrawal?.lines[0].side).toBe('DEBET');
      expect(withdrawal?.lines[0].accountName).toBe(
        'Kewajiban Simpanan Anggota (Hutang Berkurang)'
      );
      expect(withdrawal?.lines[1].side).toBe('KREDIT');
      expect(withdrawal?.lines[1].accountName).toBe('Kas Brankas');

      const posCash = resolveDoubleEntryJournal({
        type: 'in',
        category: 'penjualan_tunai',
        kas_masuk: 450000,
        description: 'Penjualan Tunai INV-001',
      });
      expect(posCash?.isBalanced).toBe(true);
      expect(posCash?.lines[0].accountName).toBe('Kas Brankas');
      expect(posCash?.lines[1].accountName).toBe('Pendapatan Penjualan Retail (Bertambah)');

      const unknownIn = resolveDoubleEntryJournal({
        type: 'in',
        category: 'KATEGORI_TIDAK_DIKENAL',
        categoryLabel: 'Penerimaan Khusus',
        amount: 250000,
        description: 'Lainnya',
      });
      expect(unknownIn?.isBalanced).toBe(true);
      expect(unknownIn?.lines[0].side).toBe('DEBET');
      expect(unknownIn?.lines[1]).toEqual({
        accountName: 'Akun Lawan Penerimaan Khusus (Kredit)',
        side: 'KREDIT',
        debit: 0,
        credit: 250000,
      });

      const unknownOut = resolveDoubleEntryJournal({
        type: 'out',
        category: 'KATEGORI_OUT_KHUSUS',
        categoryLabel: 'Biaya Lain',
        amount: 125000,
        description: 'Pengeluaran Khusus',
      });
      expect(unknownOut?.isBalanced).toBe(true);
      expect(unknownOut?.lines[0]).toEqual({
        accountName: 'Akun Lawan Biaya Lain (Debet)',
        side: 'DEBET',
        debit: 125000,
        credit: 0,
      });
      expect(unknownOut?.lines[1].side).toBe('KREDIT');
    });

    it('returns null for opening balance rows and zero or negative amounts', () => {
      expect(
        resolveDoubleEntryJournal({
          isOpeningRow: true,
          kas_masuk: 5000000,
          kategori: 'SALDO_AWAL_SIMPANAN',
        })
      ).toBeNull();

      expect(
        resolveDoubleEntryJournal({
          type: 'in',
          category: 'setoran_simpanan',
          kas_masuk: 0,
          kas_keluar: 0,
          amount: 0,
        })
      ).toBeNull();

      expect(
        resolveDoubleEntryJournal({
          type: 'out',
          category: 'beban_operasional',
          amount: -10000,
        })
      ).toBeNull();
    });
  });

  describe('buildLoanVoucherJournal', () => {
    it('uses costPrice for full goods financing and amount when costPrice is zero or omitted', () => {
      const goods = buildLoanVoucherJournal({
        kind: 'disbursement',
        amount: 70000000,
        costPrice: 50000000,
        isGoodsFinancing: true,
        loanNumber: 'LOAN-BRG-01',
      });

      expect(goods.isBalanced).toBe(true);
      expect(goods.totalDebit).toBe(50000000);
      expect(goods.totalCredit).toBe(50000000);
      expect(goods.lines[0].accountName).toBe(
        'Piutang Pembiayaan / Pinjaman Anggota (Bertambah)'
      );
      expect(goods.lines[1].accountName).toBe('Kas Brankas');

      const cashZeroCost = buildLoanVoucherJournal({
        kind: 'disbursement',
        amount: 12000000,
        costPrice: 0,
        loanNumber: 'LOAN-REG-01',
      });

      expect(cashZeroCost.isBalanced).toBe(true);
      expect(cashZeroCost.totalDebit).toBe(12000000);
    });

    it('handles top-up disbursement with zero net cash disbursed (full old-loan settlement) cleanly', () => {
      const fullSettlementTopup = buildLoanVoucherJournal({
        kind: 'disbursement',
        amount: 4000000,
        principalAmount: 4000000,
        settledOldLoanAmount: 4000000,
        netCashDisbursed: 0,
        newLoanNumber: 'LN2612-0099',
        oldLoanNumber: 'LN2610-0010',
      });

      expect(fullSettlementTopup.isBalanced).toBe(true);
      expect(fullSettlementTopup.totalDebit).toBe(4000000);
      expect(fullSettlementTopup.totalCredit).toBe(4000000);
      expect(fullSettlementTopup.lines).toEqual([
        {
          accountName: 'Piutang Pinjaman Baru (LN2612-0099)',
          side: 'DEBET',
          debit: 4000000,
          credit: 0,
        },
        {
          accountName: 'Piutang Pinjaman Lama (LN2610-0010)',
          side: 'KREDIT',
          debit: 0,
          credit: 4000000,
        },
      ]);
    });

    it('builds regular installment and topup_compensation vouchers accurately', () => {
      const regularInst = buildLoanVoucherJournal({
        kind: 'installment',
        amount: 850000,
        loanNumber: 'LN2612-0012',
      });
      expect(regularInst.isBalanced).toBe(true);
      expect(regularInst.lines).toEqual([
        { accountName: 'Kas Brankas', side: 'DEBET', debit: 850000, credit: 0 },
        {
          accountName: 'Piutang Pinjaman Anggota (Berkurang)',
          side: 'KREDIT',
          debit: 0,
          credit: 850000,
        },
      ]);

      const compInst = buildLoanVoucherJournal({
        kind: 'installment',
        isTopupCompensation: true,
        amount: 1500000,
        loanNumber: 'LOAN-OLD-99',
        newLoanNumber: 'LOAN-NEW-100',
      });
      expect(compInst.isBalanced).toBe(true);
      expect(compInst.lines).toEqual([
        {
          accountName: 'Piutang Pinjaman Baru (LOAN-NEW-100)',
          side: 'DEBET',
          debit: 1500000,
          credit: 0,
        },
        {
          accountName: 'Piutang Pinjaman Lama (LOAN-OLD-99) — Lunas Kompensasi',
          side: 'KREDIT',
          debit: 0,
          credit: 1500000,
        },
      ]);
    });
  });

  describe('buildReceiptVoucherJournal', () => {
    it('maps savings-only receipt into balanced DEBET Kas Brankas and KREDIT Kewajiban Simpanan', () => {
      const voucher = buildReceiptVoucherJournal({
        totalPaid: 450000,
        paymentMethodLabel: 'Tunai',
        lines: [
          {
            id: '1',
            category: 'pokok',
            itemName: 'Simpanan Pokok',
            code: 'POKOK',
            periodLabel: 'Sekali Bayar',
            isArrears: false,
            allocationTag: 'Kewajiban Pokok',
            year: null,
            month: null,
            amount: 250000,
            remainingAfter: 0,
          },
          {
            id: '2',
            category: 'savings',
            itemName: 'Simpanan Wajib',
            code: 'WAJIB',
            periodLabel: 'Des 2026',
            isArrears: false,
            allocationTag: 'Bulan Ini',
            year: 2026,
            month: 12,
            amount: 200000,
            remainingAfter: 0,
          },
        ],
      });

      expect(voucher.isBalanced).toBe(true);
      expect(voucher.totalDebit).toBe(450000);
      expect(voucher.totalCredit).toBe(450000);
      expect(voucher.lines).toEqual([
        {
          accountName: 'Kas Brankas',
          side: 'DEBET',
          debit: 450000,
          credit: 0,
          note: 'Via Tunai',
        },
        {
          accountName: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
          side: 'KREDIT',
          debit: 0,
          credit: 450000,
          note: 'Simpanan Pokok, Simpanan Wajib',
        },
      ]);
    });

    it('maps loan-only receipt into balanced DEBET Kas Brankas and KREDIT Piutang Pinjaman', () => {
      const voucher = buildReceiptVoucherJournal({
        totalPaid: 1250000,
        paymentMethodLabel: 'Transfer Bank',
        lines: [
          {
            id: 'l-1',
            category: 'loan',
            itemName: 'Angsuran Pinjaman Reguler',
            code: 'PINJAMAN',
            periodLabel: 'Des 2026',
            isArrears: false,
            allocationTag: 'Bulan Ini',
            year: 2026,
            month: 12,
            amount: 1250000,
            remainingAfter: 5000000,
          },
        ],
      });

      expect(voucher.isBalanced).toBe(true);
      expect(voucher.totalDebit).toBe(1250000);
      expect(voucher.totalCredit).toBe(1250000);
      expect(voucher.lines).toEqual([
        {
          accountName: 'Kas Brankas',
          side: 'DEBET',
          debit: 1250000,
          credit: 0,
          note: 'Via Transfer Bank',
        },
        {
          accountName: 'Piutang Pinjaman Anggota (Berkurang)',
          side: 'KREDIT',
          debit: 0,
          credit: 1250000,
          note: 'Angsuran Pinjaman Reguler',
        },
      ]);
    });

    it('maps combined savings and loan allocations in one KS receipt into 3 balanced lines', () => {
      const voucher = buildReceiptVoucherJournal({
        totalPaid: 1700000,
        paymentMethodLabel: 'Potong Gaji',
        lines: [
          {
            id: 's-1',
            category: 'savings',
            itemName: 'Simpanan Wajib',
            code: 'WAJIB',
            periodLabel: 'Des 2026',
            isArrears: false,
            allocationTag: 'Bulan Ini',
            year: 2026,
            month: 12,
            amount: 200000,
            remainingAfter: 0,
          },
          {
            id: 's-2',
            category: 'savings',
            itemName: 'Simpanan Belanja',
            code: 'BELANJA',
            periodLabel: 'Des 2026',
            isArrears: false,
            allocationTag: 'Bulan Ini',
            year: 2026,
            month: 12,
            amount: 250000,
            remainingAfter: 0,
          },
          {
            id: 'l-1',
            category: 'loan',
            itemName: 'Angsuran Pinjaman',
            code: 'PINJAMAN',
            periodLabel: 'Des 2026',
            isArrears: false,
            allocationTag: 'Bulan Ini',
            year: 2026,
            month: 12,
            amount: 1250000,
            remainingAfter: 3750000,
          },
        ],
      });

      expect(voucher.isBalanced).toBe(true);
      expect(voucher.totalDebit).toBe(1700000);
      expect(voucher.totalCredit).toBe(1700000);
      expect(voucher.lines).toEqual([
        {
          accountName: 'Kas Brankas',
          side: 'DEBET',
          debit: 1700000,
          credit: 0,
          note: 'Via Potong Gaji',
        },
        {
          accountName: 'Kewajiban Simpanan Anggota (Hutang Bertambah)',
          side: 'KREDIT',
          debit: 0,
          credit: 450000,
          note: 'Simpanan Wajib, Simpanan Belanja',
        },
        {
          accountName: 'Piutang Pinjaman Anggota (Berkurang)',
          side: 'KREDIT',
          debit: 0,
          credit: 1250000,
          note: 'Angsuran Pinjaman',
        },
      ]);
    });

    it('guards empty lines when totalPaid > 0 and returns unbalanced empty lines when totalPaid <= 0', () => {
      const emptyLinesPositive = buildReceiptVoucherJournal({
        totalPaid: 300000,
        paymentMethodLabel: 'Tunai',
        lines: [],
      });

      expect(emptyLinesPositive.isBalanced).toBe(true);
      expect(emptyLinesPositive.totalDebit).toBe(300000);
      expect(emptyLinesPositive.totalCredit).toBe(300000);
      expect(emptyLinesPositive.lines).toHaveLength(2);

      const zeroVoucher = buildReceiptVoucherJournal({
        totalPaid: 0,
        paymentMethodLabel: 'Tunai',
        lines: [],
      });

      expect(zeroVoucher.isBalanced).toBe(false);
      expect(zeroVoucher.totalDebit).toBe(0);
      expect(zeroVoucher.totalCredit).toBe(0);
      expect(zeroVoucher.lines).toEqual([]);
    });
  });
});
