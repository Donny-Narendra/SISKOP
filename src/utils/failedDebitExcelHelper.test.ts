import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  exportFailedDebitsToExcel,
  downloadFailedDebitImportTemplate,
  parseFailedDebitImportFile,
  type FailedDebitMemberLookup,
} from './failedDebitExcelHelper';
import type { FailedDebitRecord } from '../services/failedDebitService';

function buildWorkbookBuffer(sheetName: string, rows: unknown[][]): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return out;
}

describe('failedDebitExcelHelper', () => {
  it('exports 2 sheets (Rekap_Gagal_Debet and Riwayat_Mutasi) with TOTAL row', async () => {
    const records: FailedDebitRecord[] = [
      {
        id: 'fd-1',
        member_id: 'mem-1',
        total_principal: 750000,
        total_paid: 250000,
        remaining_balance: 500000,
        status: 'active',
        notes: 'Talangan Simpanan',
        created_at: '2026-11-01T08:00:00Z',
        updated_at: '2026-11-10T08:00:00Z',
        anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' },
        latest_transaction: {
          id: 'tx-2',
          failed_debit_id: 'fd-1',
          member_id: 'mem-1',
          tx_type: 'payment',
          amount: 250000,
          balance_after: 500000,
          payment_method: 'potong_gaji',
          receipt_number: 'KW-GD-100001',
          tx_date: '2026-11-10',
          description: 'Cicilan Potong Gaji',
          created_at: '2026-11-10T08:00:00Z',
        },
        transactions: [
          {
            id: 'tx-1',
            failed_debit_id: 'fd-1',
            member_id: 'mem-1',
            tx_type: 'disbursement',
            amount: 750000,
            balance_after: 750000,
            tx_date: '2026-11-01',
            description: 'Talangan Simpanan',
            created_at: '2026-11-01T08:00:00Z',
          },
          {
            id: 'tx-2',
            failed_debit_id: 'fd-1',
            member_id: 'mem-1',
            tx_type: 'payment',
            amount: 250000,
            balance_after: 500000,
            payment_method: 'potong_gaji',
            receipt_number: 'KW-GD-100001',
            tx_date: '2026-11-10',
            description: 'Cicilan Potong Gaji',
            created_at: '2026-11-10T08:00:00Z',
          },
        ],
      },
      {
        id: 'fd-2',
        member_id: 'mem-2',
        total_principal: 300000,
        total_paid: 300000,
        remaining_balance: 0,
        status: 'paid_off',
        notes: 'Lunas',
        created_at: '2026-11-02T08:00:00Z',
        updated_at: '2026-11-15T08:00:00Z',
        anggota: { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' },
        transactions: [],
      },
    ];

    const wb = await exportFailedDebitsToExcel({
      summaryRows: records,
      statusLabel: 'Semua Data',
      koperasiName: 'KOPERASI TEST',
      autoSave: false,
    });

    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Rekap_Gagal_Debet',
      'Riwayat_Mutasi',
    ]);

    const wsSummary = wb.getWorksheet('Rekap_Gagal_Debet')!;
    const headerValues = wsSummary.getRow(1).values as unknown[];
    expect(headerValues.slice(1)).toEqual([
      'NO',
      'NRP',
      'NAMA ANGGOTA',
      'TOTAL TALANGAN (RP)',
      'SUDAH DIBAYAR (RP)',
      'SISA HUTANG TALANGAN (RP)',
      'STATUS',
      'CATATAN TERAKHIR',
    ]);

    // Row 2 & 3 = data, Row 4 = TOTAL
    const totalRowValues = wsSummary.getRow(4).values as unknown[];
    expect(totalRowValues[1]).toBe('TOTAL');
    expect(totalRowValues[4]).toBe(1050000);
    expect(totalRowValues[5]).toBe(550000);
    expect(totalRowValues[6]).toBe(500000);

    const wsHistory = wb.getWorksheet('Riwayat_Mutasi')!;
    const historyHeaderValues = wsHistory.getRow(1).values as unknown[];
    expect(historyHeaderValues.slice(1)).toEqual([
      'NO',
      'TANGGAL',
      'NRP',
      'NAMA ANGGOTA',
      'JENIS MUTASI',
      'NOMINAL (RP)',
      'SALDO SESUDAH (RP)',
      'METODE BAYAR',
      'NO. KWITANSI',
      'KETERANGAN',
    ]);
    expect(wsHistory.rowCount).toBe(3); // header + 2 tx
    const histRow2 = wsHistory.getRow(3).values as unknown[];
    expect(histRow2[5]).toBe('Pembayaran');
    expect(histRow2[6]).toBe(250000);
    expect(histRow2[8]).toBe('Potong Gaji');
  });

  it('generates import template with Template_Gagal_Debet and Panduan_Pengisian sheets', async () => {
    const wb = await downloadFailedDebitImportTemplate(false);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Template_Gagal_Debet',
      'Panduan_Pengisian',
    ]);

    const wsTemplate = wb.getWorksheet('Template_Gagal_Debet')!;
    const headers = (wsTemplate.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual([
      'nrp',
      'nama',
      'tanggal',
      'jenis_transaksi',
      'nominal',
      'metode_bayar',
      'keterangan',
    ]);
    expect(wsTemplate.rowCount).toBe(3);
  });

  it('parses valid TALANGAN and PEMBAYARAN rows and flags invalid rows', async () => {
    const memberMap = new Map<string, FailedDebitMemberLookup>([
      ['112233', { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' }],
      ['445566', { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' }],
    ]);

    const buffer = buildWorkbookBuffer('Template_Gagal_Debet', [
      ['nrp', 'nama', 'tanggal', 'jenis_transaksi', 'nominal', 'metode_bayar', 'keterangan'],
      ['112233', 'Budi Santoso', '2026-11-29', 'TALANGAN', 500000, '', 'Talangan Simpanan'],
      ['445566', 'Siti Aminah', '29/11/2026', 'PEMBAYARAN', 'Rp 250.000', 'potong gaji', 'Potong gaji Nov'],
      ['999999', 'Tidak Terdaftar', '2026-11-29', 'TALANGAN', 100000, '', 'Test'],
      ['112233', 'Budi Santoso', '2026-11-29', 'PINJAMAN', 100000, '', 'Salah jenis'],
    ]);

    const parsed = await parseFailedDebitImportFile(buffer, memberMap);
    expect(parsed.totalRows).toBe(4);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(2);

    expect(parsed.validRows[0]).toMatchObject({
      rowNumber: 2,
      memberId: 'mem-1',
      jenis_transaksi: 'TALANGAN',
      nominal: 500000,
      tanggal: '2026-11-29',
    });

    expect(parsed.validRows[1]).toMatchObject({
      rowNumber: 3,
      memberId: 'mem-2',
      jenis_transaksi: 'PEMBAYARAN',
      nominal: 250000,
      metode_bayar: 'potong_gaji',
      tanggal: '2026-11-29',
    });

    expect(parsed.invalidRows[0].errorReason).toContain('NRP tidak ditemukan');
    expect(parsed.invalidRows[1].errorReason).toContain('TALANGAN atau PEMBAYARAN');
  });

  it('rejects savings, loan, and product templates with clear error messages', async () => {
    const memberMap = new Map<string, FailedDebitMemberLookup>();

    const savingsBuf = buildWorkbookBuffer('Sheet1', [
      ['nrp', 'nama', 'simpanan_pokok', 'simpanan_wajib'],
      ['112233', 'Budi', 100000, 50000],
    ]);
    await expect(parseFailedDebitImportFile(savingsBuf, memberMap)).rejects.toThrow(/Simpanan/i);

    const loanBuf = buildWorkbookBuffer('Sheet1', [
      ['nrp', 'nama', 'tenor', 'pokok_pinjaman'],
      ['112233', 'Budi', 12, 1000000],
    ]);
    await expect(parseFailedDebitImportFile(loanBuf, memberMap)).rejects.toThrow(/Pinjaman/i);

    const productBuf = buildWorkbookBuffer('Sheet1', [
      ['sku', 'name', 'harga_jual', 'stok'],
      ['SKU-1', 'Kopi', 5000, 10],
    ]);
    await expect(parseFailedDebitImportFile(productBuf, memberMap)).rejects.toThrow(/Produk/i);
  });
});
