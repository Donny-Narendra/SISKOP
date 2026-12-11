import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  INITIAL_LOANS_HEADERS,
  buildInitialLoansTemplateWorkbook,
  parseInitialLoansExcel,
  parseInitialLoansExcelWithAnalysis,
} from './initialLoansParser';
import { syncInitialLoanBalances } from '../services/loanService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

const mockedApiFetch = vi.mocked(apiFetch);

describe('initialLoansParser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  it('builds a 9-column template workbook populated with active members (nomor_referensi leftmost) and reference loan types sheet', async () => {
    const workbook = await buildInitialLoansTemplateWorkbook(
      [
        { nomor_referensi: '0001', nrp: '12345678', nama: 'Budi Santoso', status: 'aktif', membership_status: 'ACTIVE' },
        { nomor_referensi: '0002', nrp: '99999999', nama: 'Non Aktif', status: 'resign', membership_status: 'RESIGNED' },
      ],
      [
        { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12, is_active: true },
        { id: 'lt-2', code: 'DAR', name: 'Pinjaman Darurat', max_duration_months: 6, is_active: true },
      ]
    );

    const sheet1 = workbook.getWorksheet('Saldo Awal Pinjaman');
    expect(sheet1).toBeDefined();

    const headerValues: string[] = [];
    sheet1!.getRow(1).eachCell((cell) => {
      headerValues.push(String(cell.value));
    });
    expect(headerValues).toEqual([...INITIAL_LOANS_HEADERS]);

    expect(sheet1!.rowCount).toBe(2);
    const row2 = sheet1!.getRow(2);
    expect(row2.getCell(1).value).toBe('0001');
    expect(row2.getCell(2).value).toBe('12345678');
    expect(row2.getCell(3).value).toBe('Budi Santoso');
    expect(row2.getCell(4).value).toBe('');
    expect(row2.getCell(5).value).toBe(0);
    expect(sheet1!.getColumn('nomor_referensi').numFmt).toBe('@');
    expect(worksheetSafeNumFmt(sheet1!, 'nrp')).toBe('@');
    expect(row2.getCell(4).dataValidation?.type).toBe('list');

    const sheet2 = workbook.getWorksheet('Referensi Jenis Pinjaman');
    expect(sheet2).toBeDefined();
    expect(sheet2!.rowCount).toBe(3);
    expect(sheet2!.getRow(2).getCell(1).value).toBe('REG');
    expect(sheet2!.getRow(2).getCell(2).value).toBe('Pinjaman Reguler');
    expect(sheet2!.getRow(2).getCell(3).value).toBe(12);
  });

  it('fetches active members and active loan types from D1 APIs when omitted in buildInitialLoansTemplateWorkbook', async () => {
    mockedApiFetch.mockImplementation(async (url) => {
      if (url === '/api/loans/products?active_only=true') {
        return {
          products: [
            { id: 'lt-d1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12, is_active: true },
          ],
        };
      }
      if (url === '/api/members') {
        return {
          members: [
            { nomor_referensi: '0010', nrp: '11223344', nama: 'Anggota D1', status: 'aktif', membership_status: 'ACTIVE' },
          ],
        };
      }
      return {};
    });

    const workbook = await buildInitialLoansTemplateWorkbook();
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/loans/products?active_only=true', { method: 'GET' });
    expect(mockedApiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });

    const sheet1 = workbook.getWorksheet('Saldo Awal Pinjaman');
    expect(sheet1!.rowCount).toBe(2);
    expect(sheet1!.getRow(2).getCell(2).value).toBe('11223344');

    const sheet2 = workbook.getWorksheet('Referensi Jenis Pinjaman');
    expect(sheet2!.rowCount).toBe(2);
    expect(sheet2!.getRow(2).getCell(1).value).toBe('REG');
  });

  it('parses uploaded Excel rows with jumlah_pinjaman > 0, matches loan_types case-insensitively, and computes sisa_pinjaman', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Pinjaman');
    ws.addRow([...INITIAL_LOANS_HEADERS]);
    ws.addRow(['0001', '12345678', 'Budi Santoso', 'reg', 12000000, '2025-10-01', 1000000, 12, 3000000]);
    ws.addRow(['0002', '87654321', 'Siti Aminah', 'Pinjaman Darurat', '6.000.000', '2026-01-15', '1.000.000', 6, 1500000]);
    ws.addRow(['0003', '11112222', 'Tanpa Pinjaman', 'REG', 0, '', 0, 0, 0]);
    ws.addRow(['0004', '33334444', 'Jenis Salah', 'TIDAK_ADA', 5000000, '2026-02-01', 500000, 10, 0]);

    const buffer = await workbook.xlsx.writeBuffer();
    const parsed = await parseInitialLoansExcel(buffer as ArrayBuffer, [
      { id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12 },
      { id: 'lt-2', code: 'DAR', name: 'Pinjaman Darurat', max_duration_months: 6 },
    ]);

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({
      nomor_referensi: '0001',
      nrp: '12345678',
      nama: 'Budi Santoso',
      jenis_pinjaman: 'reg',
      loan_type_id: 'lt-1',
      loan_type_name: 'Pinjaman Reguler',
      jumlah_pinjaman: 12000000,
      tgl_awal_pinjaman: '2025-10-01',
      nilai_angsuran: 1000000,
      tenor: 12,
      total_terangsur: 3000000,
      sisa_pinjaman: 9000000,
      isValid: true,
      errorMessage: undefined,
    });
    expect(parsed[1]).toMatchObject({
      nomor_referensi: '0002',
      nrp: '87654321',
      loan_type_id: 'lt-2',
      loan_type_name: 'Pinjaman Darurat',
      jumlah_pinjaman: 6000000,
      total_terangsur: 1500000,
      sisa_pinjaman: 4500000,
      isValid: true,
    });
    expect(parsed[2]).toMatchObject({
      nomor_referensi: '0004',
      nrp: '33334444',
      loan_type_id: null,
      isValid: false,
    });
    expect(parsed[2].errorMessage).toContain('tidak terdaftar di Master Produk');
  });

  it('validates NRP existence and normalized Name against registeredMembers (and stays backward-compatible with 8-column files)', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Pinjaman');
    ws.addRow(['nrp', 'nama', 'jenis_pinjaman', 'jumlah_pinjaman', 'tgl_awal_pinjaman', 'nilai_angsuran', 'tenor', 'total_terangsur']);
    ws.addRow(['12345678', '  budi   SANTOSO ', 'REG', 5000000, '2026-01-01', 500000, 10, 0]);
    ws.addRow(['99999999', 'Belum Terdaftar', 'REG', 5000000, '2026-01-01', 500000, 10, 0]);
    ws.addRow(['87654321', 'Nama Berbeda', 'REG', 5000000, '2026-01-01', 500000, 10, 0]);

    const buffer = await workbook.xlsx.writeBuffer();
    const parsed = await parseInitialLoansExcel(
      buffer as ArrayBuffer,
      [{ id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12 }],
      [
        { nrp: '12345678', nama: 'Budi Santoso' },
        { nrp: '87654321', nama: 'Siti Aminah' },
      ]
    );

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
    ws.addRow(['nrp', 'nama', 'jumlah_pinjaman']);
    ws.addRow(['12345678', 'Budi', 1000000]);

    const buffer = await workbook.xlsx.writeBuffer();
    await expect(parseInitialLoansExcel(buffer as ArrayBuffer, [])).rejects.toThrow(
      /Header kolom tidak sesuai template Saldo Awal Pinjaman\. Kolom yang kurang: jenis_pinjaman, tgl_awal_pinjaman, nilai_angsuran, tenor, total_terangsur/
    );
  });

  it('rejects Member Import or Initial Savings templates when uploaded to Initial Loans', async () => {
    const memberWb = new ExcelJS.Workbook();
    const memberWs = memberWb.addWorksheet('Template Import Anggota');
    memberWs.addRow(['nrp', 'nama', 'tanggal_lahir', 'bank_account_number', 'membership_status', 'tgl_awal_anggota']);
    memberWs.addRow(['95168420', 'Budi Santoso', 'Aipda', '367800973556', 'ACTIVE', '2026-11-13']);
    const memberBuf = await memberWb.xlsx.writeBuffer();

    await expect(parseInitialLoansExcel(memberBuf as ArrayBuffer, [])).rejects.toThrow(
      /File tidak sesuai! Pastikan Anda mengunggah file dari "Unduh Template Saldo Awal Pinjaman \(\.xlsx\)" pada menu ini\./
    );

    const savingsWb = new ExcelJS.Workbook();
    const savingsWs = savingsWb.addWorksheet('Saldo Awal Simpanan');
    savingsWs.addRow(['nrp', 'nama', 'jumlah_simpanan_pokok', 'jumlah_simpanan_wajib', 'jumlah_simpanan_belanja', 'jumlah_simpanan_lebaran']);
    savingsWs.addRow(['95168420', 'Budi Santoso', 100000, 500000, 0, 0]);
    const savingsBuf = await savingsWb.xlsx.writeBuffer();

    await expect(parseInitialLoansExcel(savingsBuf as ArrayBuffer, [])).rejects.toThrow(
      /File tidak sesuai! Pastikan Anda mengunggah file dari "Unduh Template Saldo Awal Pinjaman \(\.xlsx\)" pada menu ini\./
    );
  });

  it('parseInitialLoansExcelWithAnalysis tracks zero-amount, blank-NRP, unknown loan type, unregistered NRP, name mismatch, and valid rows', async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet('Saldo Awal Pinjaman');
    ws.addRow([...INITIAL_LOANS_HEADERS]);
    // Row 2: Valid row
    ws.addRow(['0001', '12345678', 'Budi Santoso', 'REG', 6000000, '2026-01-01', 1000000, 6, 1000000]);
    // Row 3: jumlah_pinjaman <= 0 -> SKIPPED
    ws.addRow(['0002', '87654321', 'Siti Aminah', 'REG', 0, '', 0, 0, 0]);
    // Row 4: Unknown jenis_pinjaman -> SKIPPED
    ws.addRow(['0003', '87654321', 'Siti Aminah', 'TIDAK_ADA', 3000000, '2026-02-01', 500000, 6, 0]);
    // Row 5: Unregistered NRP -> SKIPPED
    ws.addRow(['0004', '99999999', 'Belum Terdaftar', 'REG', 4000000, '2026-02-01', 500000, 8, 0]);
    // Row 6: Blank NRP non-empty row -> SKIPPED
    ws.addRow(['0005', '', 'Tanpa NRP', 'REG', 2000000, '2026-02-01', 500000, 4, 0]);

    const buffer = await workbook.xlsx.writeBuffer();
    const result = await parseInitialLoansExcelWithAnalysis(
      buffer as ArrayBuffer,
      [{ id: 'lt-1', code: 'REG', name: 'Pinjaman Reguler', max_duration_months: 12 }],
      [
        { nrp: '12345678', nama: 'Budi Santoso' },
        { nrp: '87654321', nama: 'Siti Aminah' },
      ]
    );

    expect(result.totalRawRows).toBe(5);
    expect(result.validRowCount).toBe(1);
    expect(result.skippedRows).toBe(4);
    expect(result.invalidCount).toBe(2);
    expect(result.totalRawRows).toBe(result.validRowCount + result.skippedRows);

    // rows excludes blank-NRP and jumlah_pinjaman <= 0, keeps valid + invalid active loan rows
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toMatchObject({
      nrp: '12345678',
      sisa_pinjaman: 5000000,
      isValid: true,
    });

    expect(result.analyzedRows[0]).toMatchObject({
      excelRowNumber: 2,
      status: 'VALID',
      reasonLabel: 'Cocok & siap impor',
    });
    expect(result.analyzedRows[1]).toMatchObject({
      excelRowNumber: 3,
      status: 'SKIPPED',
      reasonLabel: 'jumlah_pinjaman <= 0 (tidak memiliki saldo pinjaman aktif)',
    });
    expect(result.analyzedRows[2]).toMatchObject({
      excelRowNumber: 4,
      status: 'SKIPPED',
    });
    expect(result.analyzedRows[2].reasonLabel).toContain('tidak terdaftar di Master Produk');
    expect(result.analyzedRows[3]).toMatchObject({
      excelRowNumber: 5,
      status: 'SKIPPED',
    });
    expect(result.analyzedRows[3].reasonLabel).toContain('belum terdaftar');
    expect(result.analyzedRows[4]).toMatchObject({
      excelRowNumber: 6,
      status: 'SKIPPED',
      reasonLabel: 'Kolom NRP kosong',
    });
  });
});

function worksheetSafeNumFmt(ws: ExcelJS.Worksheet, colKey: string) {
  return ws.getColumn(colKey).numFmt;
}

describe('syncInitialLoanBalances', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApiFetch.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('throws an error if a non-empty effectiveDate has an invalid date format without calling apiFetch', async () => {
    await expect(
      syncInitialLoanBalances(
        [
          {
            nrp: '12345678',
            nama: 'Budi',
            jenis_pinjaman: 'REG',
            loan_type_id: 'lt-1',
            loan_type_name: 'Pinjaman Reguler',
            jumlah_pinjaman: 6000000,
            tgl_awal_pinjaman: '2026-01-01',
            nilai_angsuran: 1000000,
            tenor: 6,
            total_terangsur: 2000000,
            sisa_pinjaman: 4000000,
            isValid: true,
          },
        ],
        'bukan-tanggal'
      )
    ).rejects.toThrow(/Tanggal aktif saldo awal pinjaman wajib diisi/);

    expect(mockedApiFetch).not.toHaveBeenCalled();
  });

  it('returns zero counts immediately when rows array is empty', async () => {
    const result = await syncInitialLoanBalances([], '2026-03-01');
    expect(result).toEqual({
      insertedCount: 0,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: '2026-03-01',
    });
    expect(mockedApiFetch).not.toHaveBeenCalled();
  });

  it('posts rows to /api/loans/import with record_cash_flow=true and returns normalized sync summary', async () => {
    const sampleRows = [
      {
        nrp: '12345678',
        nama: 'Budi Santoso',
        jenis_pinjaman: 'REG',
        loan_type_id: 'lt-1',
        loan_type_name: 'Pinjaman Reguler',
        jumlah_pinjaman: 4000000,
        tgl_awal_pinjaman: '2026-01-10',
        nilai_angsuran: 1000000,
        tenor: 4,
        total_terangsur: 1500000,
        sisa_pinjaman: 2500000,
        isValid: true,
      },
    ];

    mockedApiFetch.mockResolvedValueOnce({
      success: true,
      insertedCount: 1,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: '2026-03-01',
    });

    const result = await syncInitialLoanBalances(sampleRows, '2026-03-01');

    expect(mockedApiFetch).toHaveBeenCalledWith('/api/loans/import', {
      method: 'POST',
      body: JSON.stringify({
        rows: sampleRows,
        effective_date: '2026-03-01',
        record_cash_flow: true,
      }),
    });
    expect(result).toEqual({
      insertedCount: 1,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: '2026-03-01',
    });
  });

  it('defaults effectiveDate to today YYYY-MM-DD when omitted', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T10:00:00+07:00'));

    mockedApiFetch.mockResolvedValueOnce({
      success: true,
      insertedCount: 1,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: '2026-11-25',
    });

    const result = await syncInitialLoanBalances([
      {
        nrp: '12345678',
        nama: 'Budi Santoso',
        jenis_pinjaman: 'REG',
        loan_type_id: 'lt-1',
        loan_type_name: 'Pinjaman Reguler',
        jumlah_pinjaman: 6000000,
        tgl_awal_pinjaman: '2026-06-01',
        nilai_angsuran: 1000000,
        tenor: 6,
        total_terangsur: 6000000,
        sisa_pinjaman: 0,
        isValid: true,
      },
    ]);

    expect(mockedApiFetch).toHaveBeenCalledWith('/api/loans/import', {
      method: 'POST',
      body: expect.stringContaining('"effective_date":"2026-11-25"'),
    });
    expect(result.effectiveDate).toBe('2026-11-25');
  });

  it('propagates server validation error when /api/loans/import rejects unregistered NRP or mismatched Name', async () => {
    mockedApiFetch.mockRejectedValueOnce(
      new Error(
        'NRP 00000000 (Tidak Ada) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!'
      )
    );

    await expect(
      syncInitialLoanBalances(
        [
          {
            nrp: '00000000',
            nama: 'Tidak Ada',
            jenis_pinjaman: 'REG',
            loan_type_id: 'lt-1',
            loan_type_name: 'Pinjaman Reguler',
            jumlah_pinjaman: 1000000,
            tgl_awal_pinjaman: '2026-01-10',
            nilai_angsuran: 500000,
            tenor: 2,
            total_terangsur: 0,
            sisa_pinjaman: 1000000,
            isValid: true,
          },
        ],
        '2026-03-01'
      )
    ).rejects.toThrow(
      /NRP 00000000 \(Tidak Ada\) belum terdaftar di sistem\. Silakan isi\/impor data anggotanya terlebih dahulu!/
    );
  });
});
