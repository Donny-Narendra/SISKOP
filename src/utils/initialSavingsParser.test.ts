import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  INITIAL_SAVINGS_HEADERS,
  buildInitialSavingsTemplateWorkbook,
  parseInitialSavingsExcel,
  parseInitialSavingsExcelWithAnalysis,
} from './initialSavingsParser';
import { syncInitialSavingsBalances } from '../services/memberService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

describe('initialSavingsParser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('builds a 7-column template workbook populated with active members and 0 defaults', async () => {
    const workbook = await buildInitialSavingsTemplateWorkbook([
      { nomor_referensi: '0042', nrp: '12345678', nama: 'Budi Santoso', status: 'aktif', membership_status: 'ACTIVE' },
      { nomor_referensi: '0099', nrp: '99999999', nama: 'Non Aktif', status: 'resign', membership_status: 'RESIGNED' },
    ]);

    const worksheet = workbook.getWorksheet('Saldo Awal Simpanan');
    expect(worksheet).toBeDefined();

    const headerValues: string[] = [];
    worksheet!.getRow(1).eachCell((cell) => {
      headerValues.push(String(cell.value));
    });
    expect(headerValues).toEqual([...INITIAL_SAVINGS_HEADERS]);

    expect(worksheet!.rowCount).toBe(2);
    const row2 = worksheet!.getRow(2);
    expect(row2.getCell(1).value).toBe('0042');
    expect(row2.getCell(2).value).toBe('12345678');
    expect(row2.getCell(3).value).toBe('Budi Santoso');
    expect(row2.getCell(4).value).toBe(0);
    expect(row2.getCell(5).value).toBe(0);
    expect(row2.getCell(6).value).toBe(0);
    expect(row2.getCell(7).value).toBe(0);
    expect(worksheet!.getColumn('nomor_referensi').numFmt).toBe('@');
    expect(worksheet!.getColumn('nrp').numFmt).toBe('@');
  });

  it('fetches active members from GET /api/members when building template without explicit members', async () => {
    mockedApiFetch.mockResolvedValueOnce({
      members: [
        { nomor_referensi: '0005', nrp: '55556666', nama: 'Sertu D1', status: 'aktif', membership_status: 'ACTIVE' },
        { nomor_referensi: '0006', nrp: '77778888', nama: 'Beku D1', status: 'nonaktif', membership_status: 'SUSPENDED' },
      ],
    });

    const workbook = await buildInitialSavingsTemplateWorkbook();
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
    const ws = workbook.getWorksheet('Saldo Awal Simpanan');
    expect(ws!.rowCount).toBe(2);
    expect(ws!.getRow(2).getCell(2).value).toBe('55556666');
  });

  it('parses uploaded Excel rows with pure as-is numbers (7-column and legacy 6-column)', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Simpanan');
    ws.addRow([...INITIAL_SAVINGS_HEADERS]);
    ws.addRow(['0042', '12345678', 'Budi Santoso', 100000, 1500000, 250000, 300000]);
    ws.addRow(['', '87654321', 'Siti Aminah', null, '750.000', '', 120000]);

    const buffer = await workbook.xlsx.writeBuffer();
    const parsed = await parseInitialSavingsExcel(buffer as ArrayBuffer);

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      nomor_referensi: '0042',
      nrp: '12345678',
      nama: 'Budi Santoso',
      jumlah_simpanan_pokok: 100000,
      jumlah_simpanan_wajib: 1500000,
      jumlah_simpanan_belanja: 250000,
      jumlah_simpanan_lebaran: 300000,
      isValid: true,
      errorMessage: undefined,
    });
    expect(parsed[1]).toEqual({
      nomor_referensi: '',
      nrp: '87654321',
      nama: 'Siti Aminah',
      jumlah_simpanan_pokok: 0,
      jumlah_simpanan_wajib: 750000,
      jumlah_simpanan_belanja: 0,
      jumlah_simpanan_lebaran: 120000,
      isValid: true,
      errorMessage: undefined,
    });

    // Legacy 6-column file without nomor_referensi
    const legacyWb = new ExcelJS.Workbook();
    const legacyWs = legacyWb.addWorksheet('Saldo Awal Simpanan');
    legacyWs.addRow(['nrp', 'nama', 'jumlah_simpanan_pokok', 'jumlah_simpanan_wajib', 'jumlah_simpanan_belanja', 'jumlah_simpanan_lebaran']);
    legacyWs.addRow(['12345678', 'Budi Santoso', 100000, 200000, 0, 0]);
    const legacyBuf = await legacyWb.xlsx.writeBuffer();
    const legacyParsed = await parseInitialSavingsExcel(legacyBuf as ArrayBuffer);
    expect(legacyParsed[0]).toMatchObject({
      nomor_referensi: '',
      nrp: '12345678',
      nama: 'Budi Santoso',
      jumlah_simpanan_pokok: 100000,
      jumlah_simpanan_wajib: 200000,
    });
  });

  it('validates NRP existence and normalized Name against registeredMembers', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Simpanan');
    ws.addRow([...INITIAL_SAVINGS_HEADERS]);
    ws.addRow(['0001', '12345678', '  budi   SANTOSO ', 100000, 500000, 0, 0]);
    ws.addRow(['0002', '99999999', 'Belum Terdaftar', 100000, 0, 0, 0]);
    ws.addRow(['0003', '87654321', 'Nama Berbeda', 0, 200000, 0, 0]);

    const buffer = await workbook.xlsx.writeBuffer();
    const parsed = await parseInitialSavingsExcel(buffer as ArrayBuffer, [
      { nrp: '12345678', nama: 'Budi Santoso' },
      { nrp: '87654321', nama: 'Siti Aminah' },
    ]);

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      nrp: '12345678',
      isValid: true,
      errorMessage: undefined,
    });
    expect(parsed[1]).toMatchObject({
      nrp: '99999999',
      isValid: false,
      errorMessage:
        'NRP 99999999 (Belum Terdaftar) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!',
    });
    expect(parsed[2]).toMatchObject({
      nrp: '87654321',
      isValid: false,
      errorMessage:
        "Nama tidak cocok! Di Excel tertulis 'Nama Berbeda', sedangkan di sistem untuk NRP 87654321 terdaftar atas nama 'Siti Aminah'.",
    });
  });

  it('throws an error when required columns are missing', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Sheet1');
    ws.addRow(['nrp', 'nama', 'jumlah_simpanan_pokok']);
    ws.addRow(['12345678', 'Budi', 100000]);

    const buffer = await workbook.xlsx.writeBuffer();
    await expect(parseInitialSavingsExcel(buffer as ArrayBuffer)).rejects.toThrow(
      /Header kolom tidak sesuai template Saldo Awal Simpanan\. Kolom yang kurang: jumlah_simpanan_wajib, jumlah_simpanan_belanja, jumlah_simpanan_lebaran/
    );
  });

  it('rejects Member Import or Initial Loans templates when uploaded to Initial Savings', async () => {
    const memberWb = new ExcelJS.Workbook();
    const memberWs = memberWb.addWorksheet('Template Import Anggota');
    memberWs.addRow(['nrp', 'nama', 'tanggal_lahir', 'bank_account_number', 'membership_status', 'tgl_awal_anggota']);
    memberWs.addRow(['95168420', 'Budi Santoso', 'Aipda', '367800973556', 'ACTIVE', '2026-11-13']);
    const memberBuf = await memberWb.xlsx.writeBuffer();

    await expect(parseInitialSavingsExcel(memberBuf as ArrayBuffer)).rejects.toThrow(
      /File tidak sesuai! Pastikan Anda mengunggah file dari "Unduh Template Saldo Awal \(\.xlsx\)" pada menu ini\./
    );

    const loanWb = new ExcelJS.Workbook();
    const loanWs = loanWb.addWorksheet('Saldo Awal Pinjaman');
    loanWs.addRow(['nrp', 'nama', 'jenis_pinjaman', 'jumlah_pinjaman', 'tgl_awal_pinjaman', 'nilai_angsuran', 'tenor', 'total_terangsur']);
    loanWs.addRow(['95168420', 'Budi Santoso', 'REG', 5000000, '2026-01-01', 500000, 10, 0]);
    const loanBuf = await loanWb.xlsx.writeBuffer();

    await expect(parseInitialSavingsExcel(loanBuf as ArrayBuffer)).rejects.toThrow(
      /File tidak sesuai! Pastikan Anda mengunggah file dari "Unduh Template Saldo Awal \(\.xlsx\)" pada menu ini\./
    );
  });

  it('parseInitialSavingsExcelWithAnalysis tracks blank NRP, unregistered NRP, name mismatch, duplicate NRP, and valid rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Simpanan');
    ws.addRow([...INITIAL_SAVINGS_HEADERS]);
    // Row 2: Valid (will be superseded by Row 6)
    ws.addRow(['0001', '12345678', 'Budi Santoso', 100000, 200000, 0, 0]);
    // Row 3: Blank NRP non-empty row -> SKIPPED
    ws.addRow(['0002', '', 'Tanpa NRP', 50000, 0, 0, 0]);
    // Row 4: Unregistered NRP -> SKIPPED
    ws.addRow(['0003', '99999999', 'Tidak Terdaftar', 100000, 0, 0, 0]);
    // Row 5: Name mismatch -> SKIPPED
    ws.addRow(['0004', '87654321', 'Nama Keliru', 0, 300000, 0, 0]);
    // Row 6: Duplicate valid NRP 12345678 -> VALID (supersedes Row 2)
    ws.addRow(['0001', '12345678', 'Budi Santoso', 150000, 500000, 25000, 0]);

    const buffer = await workbook.xlsx.writeBuffer();
    const result = await parseInitialSavingsExcelWithAnalysis(buffer as ArrayBuffer, [
      { nrp: '12345678', nama: 'Budi Santoso' },
      { nrp: '87654321', nama: 'Siti Aminah' },
    ]);

    expect(result.totalRawRows).toBe(5);
    expect(result.validRowCount).toBe(1);
    expect(result.skippedRows).toBe(3);
    expect(result.mergedRows).toBe(1);
    expect(result.invalidCount).toBe(2);
    expect(result.totalRawRows).toBe(
      result.validRowCount + result.skippedRows + result.mergedRows
    );

    expect(result.rows).toHaveLength(3);
    expect(result.rows.find((r) => r.nrp === '12345678')).toMatchObject({
      jumlah_simpanan_pokok: 150000,
      jumlah_simpanan_wajib: 500000,
      isValid: true,
    });

    expect(result.analyzedRows[0]).toMatchObject({
      excelRowNumber: 2,
      status: 'MERGED_DUPLICATE',
      reasonLabel: 'NRP duplikat di file Excel — baris terakhir digunakan',
    });
    expect(result.analyzedRows[1]).toMatchObject({
      excelRowNumber: 3,
      status: 'SKIPPED',
      reasonLabel: 'Kolom NRP kosong',
    });
    expect(result.analyzedRows[2]).toMatchObject({
      excelRowNumber: 4,
      status: 'SKIPPED',
    });
    expect(result.analyzedRows[2].reasonLabel).toContain('belum terdaftar');
    expect(result.analyzedRows[3]).toMatchObject({
      excelRowNumber: 5,
      status: 'SKIPPED',
    });
    expect(result.analyzedRows[3].reasonLabel).toContain('Nama tidak cocok');
    expect(result.analyzedRows[4]).toMatchObject({
      excelRowNumber: 6,
      status: 'VALID',
      reasonLabel: 'Cocok & siap impor',
    });
  });
});

describe('syncInitialSavingsBalances', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('throws an error if effectiveDate is missing or invalid without calling apiFetch', async () => {
    await expect(
      syncInitialSavingsBalances(
        [
          {
            nrp: '12345678',
            nama: 'Budi',
            jumlah_simpanan_pokok: 100000,
            jumlah_simpanan_wajib: 500000,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
          },
        ],
        ''
      )
    ).rejects.toThrow(/Tanggal aktif saldo awal wajib diisi/);

    expect(mockedApiFetch).not.toHaveBeenCalled();
  });

  it('validates against GET /api/members, calls POST /api/deposits/import (opening_balance_sync), and syncs cash_flow', async () => {
    const importPayloads: any[] = [];
    const cashFlowPayloads: any[] = [];

    mockedApiFetch.mockImplementation(async (url, init) => {
      if (url === '/api/members') {
        return {
          members: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
        };
      }
      if (url === '/api/deposits/import') {
        const body = JSON.parse(String(init?.body || '{}'));
        importPayloads.push(body);
        return {
          success: true,
          mode: 'opening_balance_sync',
          updatedCount: 1,
          skippedNrps: [],
          effectiveDate: '2026-01-01',
          importedCount: 3,
          totalAmount: 800000,
        };
      }
      if (url === '/api/cash-flow') {
        const body = JSON.parse(String(init?.body || '{}'));
        cashFlowPayloads.push(body);
        return { synced: true, totalOpening: 800000, diff: 800000 };
      }
      return {};
    });

    const rows = [
      {
        nrp: '12345678',
        nama: 'Budi Santoso',
        jumlah_simpanan_pokok: 100000,
        jumlah_simpanan_wajib: 500000,
        jumlah_simpanan_belanja: 0,
        jumlah_simpanan_lebaran: 200000,
      },
    ];

    const result = await syncInitialSavingsBalances(rows, '2026-01-01');

    expect(result).toEqual({
      updatedCount: 1,
      skippedNrps: [],
      effectiveDate: '2026-01-01',
    });

    expect(importPayloads).toHaveLength(1);
    expect(importPayloads[0]).toEqual({
      mode: 'opening_balance_sync',
      effective_date: '2026-01-01',
      rows,
    });

    expect(cashFlowPayloads).toHaveLength(1);
    expect(cashFlowPayloads[0]).toEqual({
      action: 'sync_opening_savings',
      cutOffDateStr: '2026-01-01',
      overrideTotalOpening: 800000,
    });
  });

  it('throws an error when a row with balance > 0 has an unregistered NRP or mismatched Name without calling /api/deposits/import', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url === '/api/members') {
        return {
          members: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
        };
      }
      return {};
    });

    await expect(
      syncInitialSavingsBalances(
        [
          {
            nrp: '00000000',
            nama: 'Tidak Ada',
            jumlah_simpanan_pokok: 100000,
            jumlah_simpanan_wajib: 0,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
          },
        ],
        '2026-01-01'
      )
    ).rejects.toThrow(
      /NRP 00000000 \(Tidak Ada\) belum terdaftar di sistem\. Silakan isi\/impor data anggotanya terlebih dahulu!/
    );

    await expect(
      syncInitialSavingsBalances(
        [
          {
            nrp: '12345678',
            nama: 'Orang Lain',
            jumlah_simpanan_pokok: 100000,
            jumlah_simpanan_wajib: 0,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
          },
        ],
        '2026-01-01'
      )
    ).rejects.toThrow(
      /Nama tidak cocok! Di Excel tertulis 'Orang Lain', sedangkan di sistem untuk NRP 12345678 terdaftar atas nama 'Budi Santoso'\./
    );

    expect(
      mockedApiFetch.mock.calls.some(([url]) => url === '/api/deposits/import')
    ).toBe(false);
  });

  it('invokes onProgress callback sequentially from 1 to total with member name', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url === '/api/members') {
        return {
          members: [
            { id: 'mem-1', nrp: '111', nama: 'Anggota Satu' },
            { id: 'mem-2', nrp: '222', nama: 'Anggota Dua' },
          ],
        };
      }
      if (url === '/api/deposits/import') {
        return {
          success: true,
          updatedCount: 2,
          skippedNrps: [],
          effectiveDate: '2026-03-01',
          totalAmount: 200000,
        };
      }
      if (url === '/api/cash-flow') {
        return { synced: true, totalOpening: 200000, diff: 200000 };
      }
      return {};
    });

    const progressUpdates: Array<{ current: number; total: number; memberName?: string }> = [];
    await syncInitialSavingsBalances(
      [
        {
          nrp: '111',
          nama: 'Anggota Satu',
          jumlah_simpanan_pokok: 100000,
          jumlah_simpanan_wajib: 0,
          jumlah_simpanan_belanja: 0,
          jumlah_simpanan_lebaran: 0,
        },
        {
          nrp: '222',
          nama: 'Anggota Dua',
          jumlah_simpanan_pokok: 100000,
          jumlah_simpanan_wajib: 0,
          jumlah_simpanan_belanja: 0,
          jumlah_simpanan_lebaran: 0,
        },
      ],
      '2026-03-01',
      (current, total, memberName) => {
        progressUpdates.push({ current, total, memberName });
      }
    );

    expect(progressUpdates[0]).toEqual({ current: 1, total: 2, memberName: 'Anggota Satu' });
    expect(progressUpdates[1]).toEqual({ current: 2, total: 2, memberName: 'Anggota Dua' });
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({
      current: 2,
      total: 2,
      memberName: 'Anggota Dua',
    });
  });
});
