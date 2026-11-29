import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { saveSpy, autoPrintSpy, outputSpy, textSpy } = vi.hoisted(() => ({
  saveSpy: vi.fn((..._args: any[]) => {}),
  autoPrintSpy: vi.fn((..._args: any[]) => {}),
  outputSpy: vi.fn((..._args: any[]) => 'blob:http://localhost/mock-receipt-pdf'),
  textSpy: vi.fn((..._args: any[]) => {}),
}));

vi.mock('jspdf', async () => {
  const actual = await vi.importActual<typeof import('jspdf')>('jspdf');
  const ActualJsPDF = actual.default || (actual as any).jsPDF;

  function WrappedJsPDF(...args: any[]) {
    const instance = new ActualJsPDF(...args);
    const originalText = instance.text.bind(instance);
    vi.spyOn(instance, 'text').mockImplementation((...textArgs: any[]) => {
      textSpy(...textArgs);
      return originalText(...textArgs);
    });
    vi.spyOn(instance, 'save').mockImplementation((...saveArgs: any[]) => {
      saveSpy(...saveArgs);
      return instance;
    });
    vi.spyOn(instance, 'autoPrint').mockImplementation((...apArgs: any[]) => {
      autoPrintSpy(...apArgs);
      return instance;
    });
    vi.spyOn(instance, 'output').mockImplementation((...outArgs: any[]) => {
      return outputSpy(...outArgs);
    });
    return instance;
  }

  WrappedJsPDF.API = ActualJsPDF.API;

  return {
    ...actual,
    default: WrappedJsPDF,
    jsPDF: WrappedJsPDF,
  };
});

import type { FailedDebitTransaction } from '../services/failedDebitService';
import {
  terbilangRupiah,
  formatReceiptDateId,
  formatReceiptPaymentMethod,
  resolveReceiptNumber,
  sanitizeReceiptFilename,
  generateFailedDebitReceiptPdf,
} from './failedDebitReceiptPdf';

const basePaymentTx: FailedDebitTransaction = {
  id: 'abcdef12-3456-7890-abcd-ef1234567890',
  failed_debit_id: 'fd-001',
  member_id: 'mem-001',
  tx_type: 'payment',
  amount: 300_000,
  balance_after: 450_000,
  payment_method: 'transfer_bank',
  receipt_number: 'KW/GD/2026/001',
  tx_date: '2026-11-29',
  description: 'Pembayaran angsuran talangan gagal debet bulan November 2026',
  created_at: '2026-11-29T08:30:00Z',
};

describe('failedDebitReceiptPdf', () => {
  beforeEach(() => {
    saveSpy.mockClear();
    autoPrintSpy.mockClear();
    outputSpy.mockClear();
    textSpy.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts Rupiah amounts into Indonesian terbilang words', () => {
    expect(terbilangRupiah(0)).toBe('Nol Rupiah');
    expect(terbilangRupiah(100)).toBe('Seratus Rupiah');
    expect(terbilangRupiah(1000)).toBe('Seribu Rupiah');
    expect(terbilangRupiah(300_000)).toBe('Tiga Ratus Ribu Rupiah');
    expect(terbilangRupiah(1_150_000)).toBe(
      'Satu Juta Seratus Lima Puluh Ribu Rupiah'
    );
    expect(terbilangRupiah(-50_000)).toBe('Minus Lima Puluh Ribu Rupiah');
  });

  it('formats YYYY-MM-DD dates to Indonesian long date without timezone drift', () => {
    expect(formatReceiptDateId('2026-11-29')).toBe('29 November 2026');
    expect(formatReceiptDateId('2026-01-05')).toBe('5 Januari 2026');
    expect(formatReceiptDateId('')).toBe('-');
  });

  it('formats payment method codes into readable Indonesian labels', () => {
    expect(formatReceiptPaymentMethod('tunai')).toBe('Tunai');
    expect(formatReceiptPaymentMethod('transfer')).toBe('Transfer Bank');
    expect(formatReceiptPaymentMethod('transfer_bank')).toBe('Transfer Bank');
    expect(formatReceiptPaymentMethod('potong_gaji')).toBe('Potong Gaji');
    expect(formatReceiptPaymentMethod(null)).toBe('Tunai');
  });

  it('resolves explicit receipt number or falls back to KW-GD-<8-char-uppercase-id>', () => {
    expect(resolveReceiptNumber(basePaymentTx)).toBe('KW/GD/2026/001');
    expect(
      resolveReceiptNumber({
        id: 'a1b2c3d4-9999-0000-1111-222233334444',
        receipt_number: null,
      })
    ).toBe('KW-GD-A1B2C3D4');
  });

  it('sanitizes receipt filenames safely', () => {
    expect(sanitizeReceiptFilename('KW/GD/2026/001', '88010203')).toBe(
      'Kwitansi_Gagal_Debet_KW-GD-2026-001_88010203.pdf'
    );
    expect(sanitizeReceiptFilename('  KW:01*02  ', 'NRP 123')).toBe(
      'Kwitansi_Gagal_Debet_KW-01-02_NRP-123.pdf'
    );
  });

  it('generates a 1-page A5 landscape PDF in print mode for partial payment without throwing', () => {
    const doc = generateFailedDebitReceiptPdf({
      transaction: basePaymentTx,
      member: {
        nrp: '88010203',
        nama: 'Budi Santoso',
        pangkat: 'AIPDA',
      },
      koperasiProfile: {
        nama_koperasi: 'PRIMKOPPOL RESOR NGAWI',
        alamat: 'Jl. Jaksa Agung Suprapto No. 10, Ngawi',
        telepon: '(0351) 745678',
      },
      mode: 'print',
    });

    expect(doc.getNumberOfPages()).toBe(1);
    expect(doc.internal.pageSize.getWidth()).toBeCloseTo(210, 0);
    expect(doc.internal.pageSize.getHeight()).toBeCloseTo(148, 0);
    expect(autoPrintSpy).toHaveBeenCalledTimes(1);
    expect(saveSpy).not.toHaveBeenCalled();
  });

  it('generates a 1-page A5 landscape PDF for full payoff (balance_after === 0) and handles download mode', () => {
    const windowOpenSpy = vi.fn();
    vi.stubGlobal('window', { open: windowOpenSpy });

    const paidOffTx: FailedDebitTransaction = {
      ...basePaymentTx,
      id: 'ff001122-3344-5566-7788-99aabbccddeeff',
      receipt_number: null,
      amount: 450_000,
      balance_after: 0,
      payment_method: 'tunai',
      description: 'Pelunasan penuh sisa dana talangan gagal debet',
    };

    const printDoc = generateFailedDebitReceiptPdf({
      transaction: paidOffTx,
      member: {
        nrp: '88010203',
        nama: 'Budi Santoso',
      },
      mode: 'print',
    });

    expect(printDoc.getNumberOfPages()).toBe(1);
    expect(autoPrintSpy).toHaveBeenCalledTimes(1);
    expect(outputSpy).toHaveBeenCalledWith('bloburl');
    expect(windowOpenSpy).toHaveBeenCalledWith(
      'blob:http://localhost/mock-receipt-pdf',
      '_blank',
      'noopener,noreferrer'
    );

    const downloadDoc = generateFailedDebitReceiptPdf({
      transaction: paidOffTx,
      member: {
        nrp: '88010203',
        nama: 'Budi Santoso',
      },
      mode: 'download',
    });

    expect(downloadDoc.getNumberOfPages()).toBe(1);
    expect(saveSpy).toHaveBeenCalledWith(
      'Kwitansi_Gagal_Debet_KW-GD-FF001122_88010203.pdf'
    );
  });

  it('does not render auto-printed footer text in the receipt PDF', () => {
    generateFailedDebitReceiptPdf({
      transaction: basePaymentTx,
      member: {
        nrp: '88010203',
        nama: 'Budi Santoso',
        pangkat: 'AIPDA',
      },
      mode: 'download',
    });

    const renderedStrings = textSpy.mock.calls.flatMap((args) => {
      const first = args[0];
      return Array.isArray(first) ? first.map(String) : [String(first ?? '')];
    });

    expect(renderedStrings.length).toBeGreaterThan(0);
    for (const line of renderedStrings) {
      expect(line).not.toContain('Dicetak otomatis oleh SIMKOP');
      expect(line).not.toContain('Bukti Pembayaran Gagal Debet');
    }
  });
});
