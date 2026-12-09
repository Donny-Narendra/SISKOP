import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  calculateExcelDatedifMonths,
  parseMemberUpload,
  executeMigration,
  syncMigratedMembers,
  MemberParseResult,
  parseAmount,
  parseNumber,
  buildMemberTemplateWorkbook,
  exportMemberTemplate,
} from './memberExcelService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('calculateExcelDatedifMonths (Excel DATEDIF "m")', () => {
  it('should return 10 months for 2025-12-08 to 2026-11-01 (day has not reached 8)', () => {
    const start = new Date('2025-12-08');
    const end = new Date('2026-11-01');
    expect(calculateExcelDatedifMonths(start, end)).toBe(10);
  });

  it('should return 11 months for 2025-12-08 to 2026-11-08 (day has reached 8)', () => {
    const start = new Date('2025-12-08');
    const end = new Date('2026-11-08');
    expect(calculateExcelDatedifMonths(start, end)).toBe(11);
  });

  it('should return 11 months for 2025-12-08 to 2026-11-20 (day past 8)', () => {
    const start = new Date('2025-12-08');
    const end = new Date('2026-11-20');
    expect(calculateExcelDatedifMonths(start, end)).toBe(11);
  });

  it('should support string date inputs', () => {
    expect(calculateExcelDatedifMonths('2025-12-08', '2026-11-01')).toBe(10);
  });

  it('should fallback to 1 month if start date is in the future or invalid', () => {
    expect(calculateExcelDatedifMonths('invalid-date', '2026-11-01')).toBe(1);
    expect(calculateExcelDatedifMonths('2027-01-01', '2026-11-01')).toBe(1);
  });

  it('should return 1 month when difference is 0 months', () => {
    expect(calculateExcelDatedifMonths('2026-11-01', '2026-11-05')).toBe(1);
  });
});

describe('parseAmount & parseNumber', () => {
  it('should handle pure numbers correctly', () => {
    expect(parseAmount(1000000)).toBe(1000000);
    expect(parseAmount(0)).toBe(0);
    expect(parseAmount(-500)).toBe(0); // non-negative
    expect(parseAmount(NaN)).toBe(0);
  });

  it('should handle Indonesian thousand dot format', () => {
    expect(parseAmount('2.000.000')).toBe(2000000);
    expect(parseAmount('50.000')).toBe(50000);
    expect(parseAmount('Rp 2.000.000')).toBe(2000000);
    expect(parseAmount('Rp. 50.000')).toBe(50000);
  });

  it('should handle Indonesian decimal comma and combined format', () => {
    expect(parseAmount('2.000.000,00')).toBe(2000000);
    expect(parseAmount('50000,50')).toBe(50000.5);
    expect(parseAmount('Rp 1.500.000,75')).toBe(1500000.75);
  });

  it('should handle US thousand comma format', () => {
    expect(parseAmount('2,000,000')).toBe(2000000);
    expect(parseAmount('1,500,000.00')).toBe(1500000);
  });

  it('should handle null, undefined, empty, and non-numeric strings', () => {
    expect(parseAmount(null)).toBe(0);
    expect(parseAmount(undefined)).toBe(0);
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('   ')).toBe(0);
    expect(parseAmount('invalid')).toBe(0);
  });

  it('should handle varied inputs including pure numbers, dots, Rp prefix "Rp 6.600.000", commas, and empty/null/undefined/spaces', () => {
    // Pure numbers
    expect(parseAmount(2000000)).toBe(2000000);
    expect(parseAmount(6600000)).toBe(6600000);
    expect(parseAmount(0)).toBe(0);

    // String with Indonesian dot thousands
    expect(parseAmount('2.000.000')).toBe(2000000);
    expect(parseAmount('6.600.000')).toBe(6600000);

    // String with Rp prefix
    expect(parseAmount('Rp 6.600.000')).toBe(6600000);
    expect(parseAmount('Rp 2.000.000')).toBe(2000000);
    expect(parseAmount('Rp. 6.600.000')).toBe(6600000);

    // String with comma
    expect(parseAmount('6.600.000,00')).toBe(6600000);
    expect(parseAmount('2,000,000')).toBe(2000000);
    expect(parseAmount('50000,50')).toBe(50000.5);

    // Null, undefined, spaces, empty string
    expect(parseAmount(null)).toBe(0);
    expect(parseAmount(undefined)).toBe(0);
    expect(parseAmount('')).toBe(0);
    expect(parseAmount('   ')).toBe(0);
  });

  it('parseNumber should behave identically to parseAmount', () => {
    expect(parseNumber('2.500.000')).toBe(2500000);
    expect(parseNumber(1200000)).toBe(1200000);
    expect(parseNumber('Rp 6.600.000')).toBe(6600000);
  });
});

describe('memberExcelService - As-Is Pure Mapping', () => {
  async function createMockExcelFile(headers: string[], rows: any[][]): Promise<File> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Template Migrasi Anggota');

    sheet.addRow(headers);
    for (const row of rows) {
      sheet.addRow(row);
    }

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    return new File([blob], 'template_migrasi_anggota_v2.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }

  const standardHeaders = [
    'nrp',
    'nama',
    'tanggal_lahir',
    'bank_account_number',
    'membership_status',
    'tgl_awal_anggota',
    'jumlah_simpanan_pokok',
    'jumlah_simpanan_wajib',
    'jumlah_simpanan_belanja',
    'jumlah_simpanan_lebaran',
    'jumlah_pinjaman',
    'tgl_awal_pinjaman',
    'tenor',
    'sisa_pinjaman',
  ];

  it('should parse raw as-is data: preserving full amounts without division and raw tgl_awal_pinjaman', async () => {
    const dataRows = [
      // Joko Ramadhan: raw integer 10 in tgl_awal_pinjaman
      ['11111', 'Joko Ramadhan', 'Bripka', '111222', 'ACTIVE', '2023-01-01', 100000, 2000000, 0, 0, 10000000, 10, 20, 5000000],
      // Asep Saputra: raw string '33' in tgl_awal_pinjaman
      ['22222', 'Asep Saputra', 'Aiptu', '333444', 'ACTIVE', '2022-06-01', 100000, 6600000, 500000, 250000, 20000000, '33', 36, 8000000],
      // Putut Ardian: standard date
      ['33333', 'Putut Ardian', 'Briptu', '555666', 'ACTIVE', '2023-01-01', 100000, 1200000, 600000, 300000, 5000000, '2023-06-01', 12, 2000000],
    ];

    const file = await createMockExcelFile(standardHeaders, dataRows);
    const result = await parseMemberUpload(file);

    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(3);

    // Joko Ramadhan verification
    const joko = result.rows.find((r) => r.nama === 'Joko Ramadhan')!;
    expect(joko).toBeDefined();
    expect(joko.jumlah_simpanan_wajib).toBe(2000000);
    expect(joko.wajib_per_bulan).toBe(2000000); // Murni as-is tanpa pembagian
    expect(joko.n_bulan_simpanan).toBe(1);
    expect(joko.tgl_awal_pinjaman).toBe('10'); // Nilai murni Excel tidak null

    // Asep Saputra verification
    const asep = result.rows.find((r) => r.nama === 'Asep Saputra')!;
    expect(asep).toBeDefined();
    expect(asep.jumlah_simpanan_wajib).toBe(6600000);
    expect(asep.wajib_per_bulan).toBe(6600000); // Murni as-is tanpa pembagian
    expect(asep.n_bulan_simpanan).toBe(1);
    expect(asep.tgl_awal_pinjaman).toBe('33'); // Nilai murni Excel tidak null

    // Putut Ardian verification
    const putut = result.rows.find((r) => r.nama === 'Putut Ardian')!;
    expect(putut).toBeDefined();
    expect(putut.jumlah_simpanan_wajib).toBe(1200000);
    expect(putut.wajib_per_bulan).toBe(1200000);
    expect(putut.n_bulan_simpanan).toBe(1);
    expect(putut.tgl_awal_pinjaman).toBe('2023-06-01');
  });

  it('should guarantee n_bulan_simpanan is always 1 and wajib_per_bulan matches jumlah_simpanan_wajib intact even with long tenure', async () => {
    const dataRows = [
      // Member joined in 2015 (11+ years ago) with large wajib balance
      ['99999', 'Veteran Anggota', 'AKP', '999888', 'ACTIVE', '2015-01-01', 500000, 24000000, 1200000, 3000000, 0, null, 0, 0],
    ];

    const file = await createMockExcelFile(standardHeaders, dataRows);
    const result = await parseMemberUpload(file);

    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(1);

    const veteran = result.rows[0];
    // Pastikan tidak ada pembagian dengan puluhan bulan tenure: saldo wajib utuh 24jt
    expect(veteran.jumlah_simpanan_wajib).toBe(24000000);
    expect(veteran.wajib_per_bulan).toBe(24000000);
    expect(veteran.jumlah_simpanan_belanja).toBe(1200000);
    expect(veteran.belanja_per_bulan).toBe(1200000);
    expect(veteran.jumlah_simpanan_lebaran).toBe(3000000);
    expect(veteran.lebaran_per_bulan).toBe(3000000);
    expect(veteran.n_bulan_simpanan).toBe(1); // Murni saldo awal 1 mutasi
  });

  it('should preserve non-date string or numeric loan date representations ("10", "33", 42) without cancelling to null', async () => {
    const dataRows = [
      ['44444', 'Samsul Arifin', 'Bripka', '444111', 'ACTIVE', '2023-01-01', 100000, 1000000, 0, 0, 5000000, 42, 10, 2000000],
      ['55555', 'Budi Santoso', 'Bripda', '555222', 'ACTIVE', '2023-01-01', 100000, 1000000, 0, 0, 5000000, ' 15 ', 10, 2000000],
      ['66666', 'Candra Wijaya', 'Briptu', '666333', 'ACTIVE', '2023-01-01', 100000, 1000000, 0, 0, 5000000, '', 10, 2000000],
    ];

    const file = await createMockExcelFile(standardHeaders, dataRows);
    const result = await parseMemberUpload(file);

    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(3);

    // Number 42 converted to string '42'
    expect(result.rows[0].tgl_awal_pinjaman).toBe('42');
    // Trimmed string ' 15 ' preserved as '15'
    expect(result.rows[1].tgl_awal_pinjaman).toBe('15');
    // Empty string converted to null
    expect(result.rows[2].tgl_awal_pinjaman).toBeNull();
  });

  it('should parse string formatted currency and tenor in excel cells gracefully', async () => {
    const dataRows = [
      ['88888', 'Bambang Format', 'Aipda', '888777', 'ACTIVE', '2023-01-01', 'Rp 100.000', '2.500.000', '1.000.000', '500.000', 'Rp 15.000.000', '2023-05-01', '24 bulan', '5.000.000'],
    ];

    const file = await createMockExcelFile(standardHeaders, dataRows);
    const result = await parseMemberUpload(file);

    expect(result.errors).toHaveLength(0);
    expect(result.rows).toHaveLength(1);

    const row = result.rows[0];
    expect(row.jumlah_simpanan_pokok).toBe(100000);
    expect(row.jumlah_simpanan_wajib).toBe(2500000);
    expect(row.wajib_per_bulan).toBe(2500000);
    expect(row.jumlah_simpanan_belanja).toBe(1000000);
    expect(row.jumlah_simpanan_lebaran).toBe(500000);
    expect(row.jumlah_pinjaman).toBe(15000000);
    expect(row.tenor).toBe(24);
    expect(row.sisa_pinjaman).toBe(5000000);
  });

  describe('executeMigration', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(apiFetch).mockResolvedValue({ success: true, processedCount: 1, errors: [] });
    });

    it('should send as-is routine deposits and raw non-date loan tgl cleanly to POST /api/members/migrate', async () => {
      const progressEvents: Array<[number, number]> = [];
      const parseResult: MemberParseResult = {
        rows: [
          {
            nrp: '11111',
            nama: 'Joko Ramadhan',
            tanggal_lahir: '1985-05-20',
            bank_account_number: '111222',
            membership_status: 'ACTIVE',
            tgl_awal_anggota: '2023-01-01',
            jumlah_simpanan_pokok: 0,
            jumlah_simpanan_wajib: 2000000,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
            jumlah_pinjaman: 10000000,
            tgl_awal_pinjaman: '10',
            tenor: 20,
            sisa_pinjaman: 5000000,
            n_bulan_simpanan: 1,
            wajib_per_bulan: 2000000,
            belanja_per_bulan: 0,
            lebaran_per_bulan: 0,
            n_bulan_pinjaman: 1,
            sudah_diangsur: 5000000,
            angsuran_lampau_per_bulan: 5000000,
          },
        ],
        errors: [],
      };

      await executeMigration(parseResult, (cur, total) => progressEvents.push([cur, total]));

      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/members/migrate', {
        method: 'POST',
        body: expect.any(String),
      });

      const payload = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(payload.rows).toHaveLength(1);
      expect(payload.rows[0]).toMatchObject({
        nrp: '11111',
        nama: 'Joko Ramadhan',
        jumlah_simpanan_wajib: 2000000,
        jumlah_pinjaman: 10000000,
        tgl_awal_pinjaman: '10',
        tenor: 20,
        sisa_pinjaman: 5000000,
      });
      expect(progressEvents).toEqual([
        [0, 1],
        [1, 1],
      ]);
    });

    it('should forward all four positive deposit amounts and standard loan date to POST /api/members/migrate', async () => {
      const parseResult: MemberParseResult = {
        rows: [
          {
            nrp: '77777',
            nama: 'Agus Salim',
            tanggal_lahir: '1982-04-10',
            bank_account_number: '777888',
            membership_status: 'ACTIVE',
            tgl_awal_anggota: '2022-01-01',
            jumlah_simpanan_pokok: 100000,
            jumlah_simpanan_wajib: 5000000,
            jumlah_simpanan_belanja: 1500000,
            jumlah_simpanan_lebaran: 800000,
            jumlah_pinjaman: 12000000,
            tgl_awal_pinjaman: '2023-01-15',
            tenor: 24,
            sisa_pinjaman: 6000000,
            n_bulan_simpanan: 1,
            wajib_per_bulan: 5000000,
            belanja_per_bulan: 1500000,
            lebaran_per_bulan: 800000,
            n_bulan_pinjaman: 1,
            sudah_diangsur: 6000000,
            angsuran_lampau_per_bulan: 6000000,
          },
        ],
        errors: [],
      };

      await syncMigratedMembers(parseResult);

      expect(apiFetch).toHaveBeenCalledTimes(1);
      const payload = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(payload.rows[0]).toMatchObject({
        nrp: '77777',
        jumlah_simpanan_pokok: 100000,
        jumlah_simpanan_wajib: 5000000,
        jumlah_simpanan_belanja: 1500000,
        jumlah_simpanan_lebaran: 800000,
        jumlah_pinjaman: 12000000,
        tgl_awal_pinjaman: '2023-01-15',
        sisa_pinjaman: 6000000,
      });
    });

    it('should chunk large member migrations (>250 rows) into sequential POST /api/members/migrate calls and update progress', async () => {
      const rows = Array.from({ length: 260 }, (_, i) => ({
        nrp: String(10000 + i),
        nama: `Anggota ${i + 1}`,
        tanggal_lahir: '1985-05-20',
        bank_account_number: `99900${i}`,
        membership_status: 'ACTIVE',
        tgl_awal_anggota: '2023-01-01',
        jumlah_simpanan_pokok: 100000,
        jumlah_simpanan_wajib: 2000000,
        jumlah_simpanan_belanja: 0,
        jumlah_simpanan_lebaran: 0,
        jumlah_pinjaman: 0,
        tgl_awal_pinjaman: null,
        tenor: 0,
        sisa_pinjaman: 0,
        n_bulan_simpanan: 1,
        wajib_per_bulan: 2000000,
        belanja_per_bulan: 0,
        lebaran_per_bulan: 0,
        n_bulan_pinjaman: 1,
        sudah_diangsur: 0,
        angsuran_lampau_per_bulan: 0,
      }));

      const progressSteps: Array<[number, number]> = [];
      await executeMigration({ rows, errors: [] }, (cur, total) => progressSteps.push([cur, total]));

      expect(apiFetch).toHaveBeenCalledTimes(2);
      const chunk1 = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      const chunk2 = JSON.parse((vi.mocked(apiFetch).mock.calls[1][1] as RequestInit).body as string);
      expect(chunk1.rows).toHaveLength(250);
      expect(chunk2.rows).toHaveLength(10);
      expect(progressSteps).toEqual([
        [0, 260],
        [250, 260],
        [260, 260],
      ]);
    });

    it('should preserve bank_account_number and loan balance metadata (including fully paid sisa_pinjaman = 0) in migration payload', async () => {
      const parseResult: MemberParseResult = {
        rows: [
          {
            nrp: '12345678',
            nama: 'Budi Santoso',
            tanggal_lahir: '1983-08-15',
            bank_account_number: '0123456789',
            membership_status: 'ACTIVE',
            tgl_awal_anggota: '2023-01-01',
            jumlah_simpanan_pokok: 0,
            jumlah_simpanan_wajib: 0,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
            jumlah_pinjaman: 12000000,
            tgl_awal_pinjaman: '2023-06-15',
            tenor: 12,
            sisa_pinjaman: 4000000,
            n_bulan_simpanan: 1,
            wajib_per_bulan: 0,
            belanja_per_bulan: 0,
            lebaran_per_bulan: 0,
            n_bulan_pinjaman: 1,
            sudah_diangsur: 8000000,
            angsuran_lampau_per_bulan: 1000000,
          },
          {
            nrp: '87654321',
            nama: 'Siti Aminah',
            tanggal_lahir: '1994-03-12',
            bank_account_number: '9876543210',
            membership_status: 'ACTIVE',
            tgl_awal_anggota: '2023-01-01',
            jumlah_simpanan_pokok: 0,
            jumlah_simpanan_wajib: 0,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
            jumlah_pinjaman: 6000000,
            tgl_awal_pinjaman: '2023-01-10',
            tenor: 6,
            sisa_pinjaman: 0,
            n_bulan_simpanan: 1,
            wajib_per_bulan: 0,
            belanja_per_bulan: 0,
            lebaran_per_bulan: 0,
            n_bulan_pinjaman: 1,
            sudah_diangsur: 6000000,
            angsuran_lampau_per_bulan: 1000000,
          },
        ],
        errors: [],
      };

      await executeMigration(parseResult);

      expect(apiFetch).toHaveBeenCalledTimes(1);
      const payload = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(payload.rows[0]).toMatchObject({
        nrp: '12345678',
        bank_account_number: '0123456789',
        jumlah_pinjaman: 12000000,
        tenor: 12,
        sisa_pinjaman: 4000000,
      });
      expect(payload.rows[1]).toMatchObject({
        nrp: '87654321',
        bank_account_number: '9876543210',
        jumlah_pinjaman: 6000000,
        tenor: 6,
        sisa_pinjaman: 0,
      });
    });

    it('should skip API call cleanly when rows array is empty', async () => {
      await executeMigration({ rows: [], errors: [] });
      expect(apiFetch).not.toHaveBeenCalled();
    });
  });

  describe('6-Column Member Import Template & Zero-Fallback Backward Compatibility', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('buildMemberTemplateWorkbook generates strictly 6 basic profile columns with sample row', async () => {
      const workbook = await buildMemberTemplateWorkbook();
      const sheet = workbook.worksheets[0];
      expect(sheet).toBeDefined();

      const headerValues: string[] = [];
      sheet.getRow(1).eachCell((cell) => {
        if (cell.value) headerValues.push(String(cell.value));
      });

      expect(headerValues).toEqual([
        'nrp',
        'nama',
        'tanggal_lahir',
        'bank_account_number',
        'membership_status',
        'tgl_awal_anggota',
      ]);

      const sampleRow = sheet.getRow(2);
      expect(sampleRow.getCell(1).value).toBe('95168420');
      expect(sampleRow.getCell(2).value).toBe('Budi Santoso');
      expect(sampleRow.getCell(3).value).toBe('1985-05-20');
      expect(sampleRow.getCell(4).value).toBe('367800973556');
      expect(sampleRow.getCell(5).value).toBe('ACTIVE');
      expect(sampleRow.getCell(6).value).toBe('2026-11-13');
    });

    it('exportMemberTemplate downloads file named template_import_anggota.xlsx', async () => {
      const mockLink = {
        href: '',
        download: '',
        click: vi.fn(),
      };
      const origDoc = globalThis.document;
      const origWindow = globalThis.window;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

      globalThis.document = {
        createElement: vi.fn().mockReturnValue(mockLink),
      } as any;
      globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:mock-url');
      globalThis.URL.revokeObjectURL = vi.fn();
      globalThis.window = { URL: globalThis.URL } as any;

      try {
        await exportMemberTemplate();
        expect(mockLink.download).toBe('template_import_anggota.xlsx');
        expect(mockLink.click).toHaveBeenCalledTimes(1);
      } finally {
        globalThis.document = origDoc;
        globalThis.window = origWindow;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
      }
    });

    it('parseMemberUpload parses 6-column Excel file and defaults missing savings/loan columns to 0/null', async () => {
      const sixColHeaders = [
        'nrp',
        'nama',
        'tanggal_lahir',
        'bank_account_number',
        'membership_status',
        'tgl_awal_anggota',
      ];
      const sixColRows = [
        ['95168420', 'Budi Santoso', '1983-08-15', '367800973556', 'ACTIVE', '2026-11-13'],
        ['95168421', 'Andi Wijaya', '20/05/1985', '', '', ''],
        ['95168422', 'Citra Dewi', 31187, '', '', ''],
      ];

      const file = await createMockExcelFile(sixColHeaders, sixColRows);
      const result = await parseMemberUpload(file);

      expect(result.errors).toHaveLength(0);
      expect(result.rows).toHaveLength(3);

      const r1 = result.rows[0];
      expect(r1.nrp).toBe('95168420');
      expect(r1.nama).toBe('Budi Santoso');
      expect(r1.tanggal_lahir).toBe('1983-08-15');
      expect(result.rows[1].tanggal_lahir).toBe('1985-05-20');
      expect(result.rows[2].tanggal_lahir).toBe('1985-05-20');
      expect(r1.bank_account_number).toBe('367800973556');
      expect(r1.membership_status).toBe('ACTIVE');
      expect(r1.tgl_awal_anggota).toBe('2026-11-13');
      expect(r1.jumlah_simpanan_pokok).toBe(0);
      expect(r1.jumlah_simpanan_wajib).toBe(0);
      expect(r1.jumlah_simpanan_belanja).toBe(0);
      expect(r1.jumlah_simpanan_lebaran).toBe(0);
      expect(r1.jumlah_pinjaman).toBe(0);
      expect(r1.tgl_awal_pinjaman).toBeNull();
      expect(r1.tenor).toBe(0);
      expect(r1.sisa_pinjaman).toBe(0);

      const r2 = result.rows[1];
      expect(r2.nrp).toBe('95168421');
      expect(r2.membership_status).toBe('ACTIVE');
      expect(r2.tgl_awal_anggota).toBeNull();
      expect(r2.jumlah_simpanan_pokok).toBe(0);
      expect(r2.jumlah_pinjaman).toBe(0);
    });

    it('executeMigration with 6-column zero savings/loans forwards zeroed payload to /api/members/migrate', async () => {
      vi.mocked(apiFetch).mockResolvedValue({ success: true, processedCount: 1, errors: [] });

      const parseResult: MemberParseResult = {
        rows: [
          {
            nrp: '95168420',
            nama: 'Budi Santoso',
            tanggal_lahir: '1983-08-15',
            bank_account_number: '367800973556',
            membership_status: 'ACTIVE',
            tgl_awal_anggota: '2026-11-13',
            jumlah_simpanan_pokok: 0,
            jumlah_simpanan_wajib: 0,
            jumlah_simpanan_belanja: 0,
            jumlah_simpanan_lebaran: 0,
            jumlah_pinjaman: 0,
            tgl_awal_pinjaman: null,
            tenor: 0,
            sisa_pinjaman: 0,
            n_bulan_simpanan: 1,
            wajib_per_bulan: 0,
            belanja_per_bulan: 0,
            lebaran_per_bulan: 0,
            n_bulan_pinjaman: 1,
            sudah_diangsur: 0,
            angsuran_lampau_per_bulan: 0,
          },
        ],
        errors: [],
      };

      await executeMigration(parseResult);

      expect(apiFetch).toHaveBeenCalledTimes(1);
      const payload = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(payload.rows).toHaveLength(1);
      expect(payload.rows[0]).toMatchObject({
        nrp: '95168420',
        jumlah_simpanan_pokok: 0,
        jumlah_simpanan_wajib: 0,
        jumlah_simpanan_belanja: 0,
        jumlah_simpanan_lebaran: 0,
        jumlah_pinjaman: 0,
        sisa_pinjaman: 0,
      });
    });

    it('parseMemberUpload extracts and uppercases satker, and executeMigration includes satker only when non-empty', async () => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('AnggotaSatker');
      sheet.addRow([
        'nomor_referensi',
        'nrp',
        'nama',
        'satker',
        'tanggal_lahir',
        'bank_account_number',
        'membership_status',
        'tgl_awal_anggota',
      ]);
      sheet.addRow(['REF-101', '10101010', 'Agus Purwanto', ' pitu ', '1985-05-20', '123456', 'ACTIVE', '2026-01-01']);
      sheet.addRow(['REF-102', '20202020', 'Agus Purwanto', '  ', '1986-06-15', '654321', 'ACTIVE', '2026-01-01']);

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const file = new File([blob], 'anggota_satker.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      const parsed = await parseMemberUpload(file);
      expect(parsed.rows).toHaveLength(2);
      expect(parsed.rows[0].satker).toBe('PITU');
      expect(parsed.rows[1].satker).toBeNull();

      vi.mocked(apiFetch).mockResolvedValue({ success: true, processedCount: 2, errors: [] });

      await executeMigration(parsed);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      const payload = JSON.parse((vi.mocked(apiFetch).mock.calls[0][1] as RequestInit).body as string);
      expect(payload.rows).toHaveLength(2);
      expect(payload.rows[0]).toMatchObject({ nrp: '10101010', satker: 'PITU' });
      expect(payload.rows[1]).toMatchObject({ nrp: '20202020' });
      expect(payload.rows[1]).not.toHaveProperty('satker');
    });
  });
});


