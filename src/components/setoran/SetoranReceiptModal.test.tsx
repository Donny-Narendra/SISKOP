import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import SetoranReceiptModal, { buildSetoranReceiptPdf } from './SetoranReceiptModal';
import type { ReceiptPayload } from '../../services/setoranService';

const baseProfile = {
  nama_koperasi: 'Koperasi Konsumen Sejahtera',
  alamat: 'Jl. Merdeka No. 10, Jakarta',
  telepon: '021-5551234',
  terminal_name: 'Kasir Utama',
  footer_notes: 'Simpan kwitansi ini sebagai bukti pembayaran yang sah.',
  logo_url: null,
};

const makeReceipt = (
  overrides: Partial<ReceiptPayload> = {}
): ReceiptPayload => ({
  receiptNo: 'KS2612-0001',
  paidAt: '2026-12-01T09:30:00.000Z',
  transactionDate: '2026-12-01',
  memberId: 'mem-1',
  memberName: 'Budi Santoso',
  memberNrp: '88010001',
  memberTanggalLahir: '1985-04-12',
  paymentMethod: 'tunai',
  paymentMethodLabel: 'Tunai',
  cashierId: 'adm-1',
  cashierName: 'Admin Kasir',
  totalPaid: 350000,
  lines: [
    {
      id: 'line-1',
      category: 'savings',
      itemName: 'Simpanan Wajib',
      code: 'WAJIB',
      periodLabel: 'Des 2026',
      isArrears: false,
      allocationTag: 'Bulan Ini',
      year: 2026,
      month: 12,
      amount: 350000,
      remainingAfter: 0,
    },
  ],
  koperasiProfile: baseProfile,
  ...overrides,
});

describe('SetoranReceiptModal Component & Double-Entry Journal', () => {
  it('renders empty output when modal is closed or receipt is null', () => {
    expect(
      renderToStaticMarkup(
        <SetoranReceiptModal receipt={null} isOpen={true} onClose={vi.fn()} />
      )
    ).toBe('');

    expect(
      renderToStaticMarkup(
        <SetoranReceiptModal
          receipt={makeReceipt()}
          isOpen={false}
          onClose={vi.fn()}
        />
      )
    ).toBe('');
  });

  it('renders balanced DEBET Kas Brankas and KREDIT Kewajiban Simpanan Anggota for savings-only receipt', () => {
    const receipt = makeReceipt({
      receiptNo: 'KS2612-0002',
      totalPaid: 450000,
      lines: [
        {
          id: 'l-pokok',
          category: 'pokok',
          itemName: 'Simpanan Pokok',
          code: 'POKOK',
          periodLabel: 'Sekali Bayar',
          isArrears: false,
          allocationTag: 'Kewajiban Pokok',
          year: null,
          month: null,
          amount: 100000,
          remainingAfter: 0,
        },
        {
          id: 'l-wajib',
          category: 'savings',
          itemName: 'Simpanan Wajib',
          code: 'WAJIB',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 350000,
          remainingAfter: 0,
        },
      ],
    });

    const html = renderToStaticMarkup(
      <SetoranReceiptModal receipt={receipt} isOpen={true} onClose={vi.fn()} />
    );

    expect(html).toContain('data-testid="receipt-journal-entry-card"');
    expect(html).toContain('Pasangan Ayat Jurnal (Debet &amp; Kredit)');
    expect(html).toContain('data-testid="receipt-journal-balance-badge"');
    expect(html).toContain('BALANCE');
    expect(html).toContain('Kas Brankas');
    expect(html).toContain('Kewajiban Simpanan Anggota (Hutang Bertambah)');
    expect(html).toContain('↳');
    expect(html).toContain('450.000');
    expect(html).not.toContain('Piutang Pinjaman Anggota (Berkurang)');
  });

  it('renders balanced DEBET Kas Brankas and KREDIT Piutang Pinjaman Anggota for loan-only receipt', () => {
    const receipt = makeReceipt({
      receiptNo: 'KS2612-0003',
      paymentMethod: 'transfer_bank',
      paymentMethodLabel: 'Transfer Bank',
      totalPaid: 750000,
      lines: [
        {
          id: 'l-loan',
          category: 'loan',
          itemName: 'Angsuran Pinjaman Reguler',
          code: 'PINJAMAN',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 750000,
          remainingAfter: 0,
        },
      ],
    });

    const html = renderToStaticMarkup(
      <SetoranReceiptModal receipt={receipt} isOpen={true} onClose={vi.fn()} />
    );

    expect(html).toContain('data-testid="receipt-journal-entry-card"');
    expect(html).toContain('BALANCE');
    expect(html).toContain('Kas Brankas');
    expect(html).toContain('Piutang Pinjaman Anggota (Berkurang)');
    expect(html).toContain('750.000');
    expect(html).not.toContain('Kewajiban Simpanan Anggota (Hutang Bertambah)');
  });

  it('renders 1 DEBET Kas Brankas and 2 KREDIT lines summing to total for combined savings + loan KS receipt', () => {
    const receipt = makeReceipt({
      receiptNo: 'KS2612-0004',
      totalPaid: 1100000,
      lines: [
        {
          id: 'l-wajib',
          category: 'savings',
          itemName: 'Simpanan Wajib',
          code: 'WAJIB',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 350000,
          remainingAfter: 0,
        },
        {
          id: 'l-loan',
          category: 'loan',
          itemName: 'Angsuran Pinjaman',
          code: 'PINJAMAN',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 750000,
          remainingAfter: 0,
        },
      ],
    });

    const html = renderToStaticMarkup(
      <SetoranReceiptModal receipt={receipt} isOpen={true} onClose={vi.fn()} />
    );

    expect(html).toContain('data-testid="receipt-journal-entry-card"');
    expect(html).toContain('BALANCE');
    expect(html).toContain('Kas Brankas');
    expect(html).toContain('Kewajiban Simpanan Anggota (Hutang Bertambah)');
    expect(html).toContain('Piutang Pinjaman Anggota (Berkurang)');
    expect(html).toContain('1.100.000');
    expect(html).toContain('350.000');
    expect(html).toContain('750.000');
  });

  it('generates A5 PDF with double-entry journal autoTable and adds page cleanly when receipt has many lines', () => {
    const compactReceipt = makeReceipt({
      receiptNo: 'KS2612-PDF1',
      totalPaid: 1100000,
      lines: [
        {
          id: 'l-1',
          category: 'savings',
          itemName: 'Simpanan Wajib',
          code: 'WAJIB',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 350000,
          remainingAfter: 0,
        },
        {
          id: 'l-2',
          category: 'loan',
          itemName: 'Angsuran Pinjaman',
          code: 'PINJAMAN',
          periodLabel: 'Des 2026',
          isArrears: false,
          allocationTag: 'Bulan Ini',
          year: 2026,
          month: 12,
          amount: 750000,
          remainingAfter: 0,
        },
      ],
    });

    const singlePageDoc = buildSetoranReceiptPdf(compactReceipt, {
      autoSave: false,
    });
    expect((singlePageDoc as any).lastAutoTable).toBeDefined();
    expect(singlePageDoc.getNumberOfPages()).toBe(1);

    const manyLines = Array.from({ length: 18 }, (_, i) => ({
      id: `many-${i + 1}`,
      category: (i % 2 === 0 ? 'savings' : 'loan') as 'savings' | 'loan',
      itemName: i % 2 === 0 ? 'Simpanan Wajib' : 'Angsuran Pinjaman',
      code: i % 2 === 0 ? 'WAJIB' : 'PINJAMAN',
      periodLabel: `Periode ${i + 1}`,
      isArrears: i < 6,
      allocationTag: (i < 6 ? 'Tunggakan' : 'Bulan Ini') as 'Tunggakan' | 'Bulan Ini',
      year: 2026,
      month: (i % 12) + 1,
      amount: 100000,
      remainingAfter: 0,
    }));

    const multiPageDoc = buildSetoranReceiptPdf(
      makeReceipt({
        receiptNo: 'KS2612-PDF2',
        totalPaid: 1800000,
        lines: manyLines,
      }),
      { autoSave: false }
    );
    expect(multiPageDoc.getNumberOfPages()).toBeGreaterThanOrEqual(2);
  });
});
