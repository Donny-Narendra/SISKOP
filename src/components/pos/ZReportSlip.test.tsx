import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect } from 'vitest';
import { ZReportSlip } from './ZReportSlip';

describe('ZReportSlip Component', () => {
  it('always renders full payment method recap (Tunai, Potong Simpanan, Bon Toko, Subtotal Non-Tunai, and Total Omzet Shift) even on cash-only shifts', () => {
    const html = renderToStaticMarkup(
      <ZReportSlip
        shiftNumber="SHF-20261202-080000"
        cashierName="Siti Kasir"
        openedAtText="2 Des 2026, 08.00"
        closedAtText="2 Des 2026, 15.00"
        transactionCount={5}
        initialCash={100000}
        cashSales={250000}
        depositSales={0}
        creditSales={0}
        totalSales={250000}
        expectedCash={350000}
        actualCash={350000}
        difference={0}
      />
    );

    expect(html).toContain('STRUK TUTUP KASIR (Z-REPORT)');
    expect(html).toContain('Rekap Metode Bayar &amp; Omzet Shift');
    expect(html).toContain('Tunai:');
    expect(html).toContain('Potong Simpanan:');
    expect(html).toContain('Bon Toko:');
    expect(html).toContain('Subtotal Non-Tunai:');
    expect(html).toContain('TOTAL OMZET SHIFT:');
    expect(html).toContain('Rp 0');
    expect(html).toContain('Rp 250.000');
    expect(html).toContain('Rp 350.000');
    expect(html).toContain('Rp 0 (SEIMBANG)');
  });

  it('renders accurate mixed-payment breakdown while keeping Estimasi Kas Laci strictly equal to initialCash + cashSales', () => {
    const html = renderToStaticMarkup(
      <ZReportSlip
        shiftNumber="SHF-20261202-090000"
        cashierName="Budi Kasir"
        openedAtText="2 Des 2026, 09.00"
        closedAtText="2 Des 2026, 17.00"
        transactionCount={12}
        initialCash={100000}
        cashSales={150000}
        depositSales={80000}
        creditSales={120000}
        totalSales={350000}
        expectedCash={250000}
        actualCash={245000}
        difference={-5000}
        notes="Uang receh kurang Rp 5.000"
      />
    );

    // Physical drawer reconciliation: 100k modal + 150k cash = 250k expected
    expect(html).toContain('Estimasi Kas Laci (Expected):');
    expect(html).toContain('Rp 250.000');
    expect(html).toContain('Rp 245.000');
    expect(html).toContain('-Rp 5.000');

    // Payment method recap: 150k Tunai, 80k Simpanan, 120k Bon Toko, 200k Subtotal Non-Tunai, 350k Omzet
    expect(html).toContain('Rp 150.000');
    expect(html).toContain('Rp 80.000');
    expect(html).toContain('Rp 120.000');
    expect(html).toContain('Rp 200.000');
    expect(html).toContain('Rp 350.000');
    expect(html).toContain('Uang receh kurang Rp 5.000');
  });

  it('renders active/open shift state with Belum Tutup Kasir while still showing complete payment recap and Total Omzet Shift', () => {
    const html = renderToStaticMarkup(
      <ZReportSlip
        shiftNumber="SHF-20261202-100000"
        cashierName="Ani Kasir"
        openedAtText="2 Des 2026, 10.00"
        closedAtText="Masih Berjalan"
        statusText="SESI AKTIF (BERJALAN)"
        isShiftOpen={true}
        initialCash={200000}
        cashSales={90000}
        depositSales={40000}
        creditSales={60000}
        expectedCash={290000}
        actualCash={0}
        difference={0}
      />
    );

    expect(html).toContain('SESI AKTIF (BERJALAN)');
    expect(html).toContain('Penjualan Tunai Berjalan (+):');
    expect(html).toContain('Belum Tutup Kasir');
    expect(html).toContain('- (Sesi Aktif)');
    expect(html).toContain('Rp 90.000');
    expect(html).toContain('Rp 40.000');
    expect(html).toContain('Rp 60.000');
    // Subtotal non-tunai = 40k + 60k = 100k, Total omzet = 90k + 100k = 190k
    expect(html).toContain('Rp 100.000');
    expect(html).toContain('Rp 190.000');
  });
});
