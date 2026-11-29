import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  FAILED_DEBIT_EXCEL_HEADERS,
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
  it('exports 1 clean sheet (Data_Gagal_Debet) with 8 uniform headers and no TOTAL row', async () => {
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
        anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso', pangkat: 'AIPDA' },
        transactions: [],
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

    expect(wb.worksheets.map((ws) => ws.name)).toEqual(['Data_Gagal_Debet']);

    const ws = wb.getWorksheet('Data_Gagal_Debet')!;
    const headerValues = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...FAILED_DEBIT_EXCEL_HEADERS]);
    expect(ws.rowCount).toBe(3); // 1 header + 2 data rows (tanpa kop & tanpa TOTAL)

    const row1 = (ws.getRow(2).values as unknown[]).slice(1);
    expect(row1).toEqual([
      '112233',
      'Budi Santoso',
      'AIPDA',
      750000,
      250000,
      500000,
      'AKTIF',
      'Talangan Simpanan',
    ]);

    const row2 = (ws.getRow(3).values as unknown[]).slice(1);
    expect(row2).toEqual([
      '445566',
      'Siti Aminah',
      '',
      300000,
      300000,
      0,
      'LUNAS',
      'Lunas',
    ]);
  });

  it('generates import template with identical 8-column header in Data_Gagal_Debet sheet', async () => {
    const wb = await downloadFailedDebitImportTemplate(false);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Data_Gagal_Debet',
      'Panduan_Pengisian',
    ]);

    const wsTemplate = wb.getWorksheet('Data_Gagal_Debet')!;
    const headers = (wsTemplate.getRow(1).values as unknown[]).slice(1);
    expect(headers).toEqual([...FAILED_DEBIT_EXCEL_HEADERS]);
    expect(wsTemplate.rowCount).toBe(2); // 1 header + 1 sample row
  });

  it('supports seamless round-trip from exportFailedDebitsToExcel directly into parseFailedDebitImportFile', async () => {
    const memberMap = new Map<string, FailedDebitMemberLookup>([
      ['112233', { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' }],
      ['445566', { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' }],
    ]);

    const records: FailedDebitRecord[] = [
      {
        id: 'fd-1',
        member_id: 'mem-1',
        total_principal: 800000,
        total_paid: 200000,
        remaining_balance: 600000,
        status: 'active',
        notes: 'Talangan Simpanan & Pinjaman',
        created_at: '2026-11-01T08:00:00Z',
        updated_at: '2026-11-10T08:00:00Z',
        anggota: { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso', pangkat: 'AIPDA' },
      },
      {
        id: 'fd-2',
        member_id: 'mem-2',
        total_principal: 300000,
        total_paid: 300000,
        remaining_balance: 0,
        status: 'paid_off',
        notes: 'Pelunasan Potong Gaji',
        created_at: '2026-11-02T08:00:00Z',
        updated_at: '2026-11-15T08:00:00Z',
        anggota: { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' },
      },
    ];

    const wb = await exportFailedDebitsToExcel({
      summaryRows: records,
      autoSave: false,
    });
    const buffer = await wb.xlsx.writeBuffer();

    const parsed = await parseFailedDebitImportFile(buffer, memberMap);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.invalidRows).toHaveLength(0);
    expect(parsed.validRows).toHaveLength(2);

    expect(parsed.validRows[0]).toMatchObject({
      rowNumber: 2,
      nrp: '112233',
      memberId: 'mem-1',
      pangkat: 'AIPDA',
      totalTalangan: 800000,
      sudahDibayar: 200000,
      sisaHutang: 600000,
      debitStatus: 'active',
      catatan: 'Talangan Simpanan & Pinjaman',
      status: 'valid',
    });

    expect(parsed.validRows[1]).toMatchObject({
      rowNumber: 3,
      nrp: '445566',
      memberId: 'mem-2',
      totalTalangan: 300000,
      sudahDibayar: 300000,
      sisaHutang: 0,
      debitStatus: 'paid_off',
      catatan: 'Pelunasan Potong Gaji',
      status: 'valid',
    });
  });

  it('tolerates legacy export headers, skips title & TOTAL rows, preserves Belum Lunas as active, and flags invalid rows', async () => {
    const memberMap = new Map<string, FailedDebitMemberLookup>([
      ['112233', { id: 'mem-1', nrp: '112233', nama: 'Budi Santoso' }],
      ['445566', { id: 'mem-2', nrp: '445566', nama: 'Siti Aminah' }],
    ]);

    const buffer = buildWorkbookBuffer('Rekap_Gagal_Debet', [
      ['LAPORAN GAGAL DEBET KOPERASI'],
      [
        'NO',
        'NRP',
        'NAMA ANGGOTA',
        'TOTAL TALANGAN (RP)',
        'SUDAH DIBAYAR (RP)',
        'SISA HUTANG TALANGAN (RP)',
        'STATUS',
        'CATATAN TERAKHIR',
      ],
      [1, '112233', 'Budi Santoso', 'Rp 500.000', 100000, 400000, 'Belum Lunas (Aktif)', 'Angsuran Nov'],
      [2, '445566', 'Siti Aminah', 300000, 300000, '', 'Sudah Lunas', '-'],
      [3, '999999', 'Tidak Terdaftar', 100000, 0, 100000, 'AKTIF', 'Test'],
      [4, '112233', 'Budi Santoso', -50000, 0, 0, 'AKTIF', 'Nominal negatif'],
      ['TOTAL', '', '', 900000, 400000, 500000, '4 Rekening', ''],
    ]);

    const parsed = await parseFailedDebitImportFile(buffer, memberMap);
    expect(parsed.totalRows).toBe(4);
    expect(parsed.validRows).toHaveLength(2);
    expect(parsed.invalidRows).toHaveLength(2);

    expect(parsed.validRows[0]).toMatchObject({
      nrp: '112233',
      memberId: 'mem-1',
      totalTalangan: 500000,
      sudahDibayar: 100000,
      sisaHutang: 400000,
      debitStatus: 'active',
      catatan: 'Angsuran Nov',
    });

    expect(parsed.validRows[1]).toMatchObject({
      nrp: '445566',
      memberId: 'mem-2',
      totalTalangan: 300000,
      sudahDibayar: 300000,
      sisaHutang: 0,
      debitStatus: 'paid_off',
      catatan: 'Import Data Gagal Debet',
    });

    expect(parsed.invalidRows[0].errorReason).toContain('NRP tidak ditemukan');
    expect(parsed.invalidRows[1].errorReason).toContain('total_talangan harus berupa angka >= 0');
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
