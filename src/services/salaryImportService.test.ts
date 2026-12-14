import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  fetchMembersSalaryAndAccounts,
  fetchMemberSalaryData,
  confirmSalaryReconciliation,
  applySalaryReconciliation,
  parseSalaryReconciliationFile,
  buildSalaryReconciliationWorkbook,
  downloadSalaryReconciliationTemplate,
  exportPayrollBillingBySatkerExcel,
  importFlexibleCreditPayrollDeductions,
  processSalaryDeductionBatch,
  cleanNumber,
  resolveMemberSalary,
  MemberSalaryAccountItem,
  SalaryImportProgress,
} from './salaryImportService';
import { apiFetch } from '../lib/apiClient';
import * as masterSyncCache from '../utils/masterSyncCache';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('salaryImportService - Paged Fetching & Reconciliation Confirmation', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(apiFetch).mockReset();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await masterSyncCache.clearAllMasterSyncCache();
  });

  describe('fetchMembersSalaryAndAccounts & fetchMemberSalaryData', () => {
    it('memuat seluruh anggota (>1.000 anggota) dari GET /api/members tanpa terpotong di 1.000', async () => {
      const members = Array.from({ length: 1300 }, (_, i) => ({
        id: `mem-${i + 1}`,
        nrp: `NRP-${i + 1}`,
        nama: `Anggota ${i + 1}`,
        tanggal_lahir: '1984-04-12',
        bank_account_number: `ACC-${i + 1}`,
        take_home_pay: 5000000 + i * 1000,
        master_thp: 5000000 + i * 1000,
        status: 'aktif',
        membership_status: 'ACTIVE',
      }));

      vi.mocked(apiFetch).mockResolvedValueOnce({ members });

      const result = await fetchMembersSalaryAndAccounts();
      expect(apiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(result).toHaveLength(1300);
      expect(result[0].nrp).toBe('NRP-1');
      expect(result[1299].nrp).toBe('NRP-1300');
    });

    it('memuat data dalam 1 batch jika jumlah data kurang dari 1.000 via fetchMemberSalaryData & fetchMembersSalaryAndAccounts', async () => {
      const sampleData: MemberSalaryAccountItem[] = [
        {
          id: 'mem-1',
          nrp: '111111',
          nama: 'Budi Santoso',
          tanggal_lahir: '1987-01-25',
          bank_account_number: '1234567890',
          take_home_pay: 4500000,
          master_thp: 4500000,
          status: 'aktif',
        },
      ];

      vi.mocked(apiFetch).mockResolvedValue({ members: sampleData });

      const result = await fetchMembersSalaryAndAccounts();
      expect(result).toHaveLength(1);
      expect(result[0].nama).toBe('Budi Santoso');

      const salaryData = await fetchMemberSalaryData();
      expect(salaryData).toHaveLength(1);
      expect(salaryData[0].nrp).toBe('111111');
    });

    it('mengembalikan array kosong jika daftar anggota kosong', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ members: [] });

      const result = await fetchMembersSalaryAndAccounts();
      expect(result).toEqual([]);
    });

    it('menangani fallback error (42P01 / network) dengan mengembalikan array kosong', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce({
        code: '42P01',
        message: 'relation "anggota" does not exist',
      });

      const result = await fetchMembersSalaryAndAccounts();
      expect(result).toEqual([]);
    });

    it('melempar error jika terjadi error fatal non-fallback', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Unique violation'));

      await expect(fetchMembersSalaryAndAccounts()).rejects.toThrow('Unique violation');
    });
  });

  describe('confirmSalaryReconciliation', () => {
    it('memanggil POST /api/members/batch dengan action update_salary dan payload terpetakan', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, updatedCount: 1 });

      const payload = [
        {
          nrp: '123456',
          take_home_pay: 5000000,
          angsuran_lain_lain: 250000,
          final_account_number: '987654321',
        },
      ];

      const success = await confirmSalaryReconciliation(payload);
      expect(success).toBe(true);
      expect(apiFetch).toHaveBeenCalledWith('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_salary',
          items: [
            {
              nrp: '123456',
              master_thp: 5000000,
              take_home_pay: 5000000,
              angsuran_lain_lain: 250000,
              bank_account_number: '987654321',
            },
          ],
        }),
      });
    });

    it('melempar error jika endpoint mengembalikan error', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Batch update failed'));

      await expect(confirmSalaryReconciliation([])).rejects.toThrow('Batch update failed');
    });
  });

  describe('cleanNumber', () => {
    it('mengembalikan angka langsung jika input sudah bertipe number', () => {
      expect(cleanNumber(5000000)).toBe(5000000);
      expect(cleanNumber(0)).toBe(0);
      expect(cleanNumber(NaN)).toBe(0);
    });

    it('membersihkan format rupiah dan karakter non-numerik', () => {
      expect(cleanNumber('Rp 5.000.000')).toBe(5000000);
      expect(cleanNumber('5.000.000')).toBe(5000000);
      expect(cleanNumber('Rp 5.000.000,00')).toBe(5000000);
      expect(cleanNumber('5.000.000.00')).toBe(5000000);
    });

    it('mengembalikan 0 untuk nilai falsy atau kosong', () => {
      expect(cleanNumber(null)).toBe(0);
      expect(cleanNumber(undefined)).toBe(0);
      expect(cleanNumber('')).toBe(0);
      expect(cleanNumber('-')).toBe(0);
    });
  });

  describe('applySalaryReconciliation', () => {
    it('mengirim master_thp, take_home_pay, angsuran_lain_lain, dan bank_account_number via POST /api/members/batch', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, updatedCount: 2 });

      const previewRows = [
        {
          nrp: '12345',
          thp: 'Rp 5.000.000',
          rekening_baru: '987654321',
        },
        {
          nrp: '67890',
          take_home_pay: 4500000,
          angsuran_lain_lain: 'Rp 1.000.000',
          bank_account_number: '123456789',
        },
      ];

      const success = await applySalaryReconciliation(previewRows);
      expect(success).toBe(true);

      expect(apiFetch).toHaveBeenCalledWith('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_salary',
          items: [
            {
              nrp: '12345',
              master_thp: 5000000,
              take_home_pay: 5000000,
              bank_account_number: '987654321',
            },
            {
              nrp: '67890',
              master_thp: 4500000,
              take_home_pay: 4500000,
              angsuran_lain_lain: 1000000,
              bank_account_number: '123456789',
            },
          ],
        }),
      });
    });

    it('melanjutkan proses chunk berikutnya saat salah satu chunk gagal dan melaporkan semua error', async () => {
      vi.mocked(apiFetch)
        .mockRejectedValueOnce(new Error('Chunk 1 failed'))
        .mockResolvedValueOnce({ success: true, updatedCount: 1 });

      const previewRows = [
        ...Array.from({ length: 250 }, (_, i) => ({ nrp: String(10000 + i), thp: 5000000 })),
        { nrp: '22222', thp: 6000000 },
      ];

      await expect(applySalaryReconciliation(previewRows)).rejects.toThrow('Chunk 1 failed');
      expect(apiFetch).toHaveBeenCalledTimes(2);
    });

    it('melempar error jika server mengembalikan errors array dalam payload respons', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        success: false,
        updatedCount: 0,
        errors: ['NRP 11111 tidak ditemukan'],
      });

      await expect(
        applySalaryReconciliation([{ nrp: '11111', thp: 5000000 }])
      ).rejects.toThrow('NRP 11111 tidak ditemukan');
    });

    it('melempar error jika panggilan API gagal (network connection lost)', async () => {
      vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network connection lost'));

      await expect(
        applySalaryReconciliation([{ nrp: '11111', thp: 5000000 }])
      ).rejects.toThrow('Network connection lost');
    });
  });

  describe('buildSalaryReconciliationWorkbook & downloadSalaryReconciliationTemplate', () => {
    it('menghasilkan workbook 6 kolom baku (nomor_referensi, NRP, Nama Lengkap, Nomor Rekening, Gaji Pokok, Angsuran Lain-lain) dengan format sel yang benar', () => {
      const workbook = buildSalaryReconciliationWorkbook([
        {
          id: 'm-1',
          nomor_referensi: '001234',
          nrp: '0095168420',
          nama: 'Agus Susanto',
          bank_account_number: '0011223344',
          master_thp: 6000000,
          take_home_pay: 5500000,
          angsuran_lain_lain: 1000000,
        },
        {
          id: 'm-2',
          nomor_referensi: null,
          nrp: '88776655',
          nama: 'Budi Hartono',
          bank_account_number: null,
          master_thp: null,
          take_home_pay: 4800000,
          angsuran_lain_lain: null,
        },
      ]);

      const ws = workbook.getWorksheet('Template Rekonsiliasi');
      expect(ws).toBeDefined();
      expect(ws!.getRow(1).values).toEqual([
        undefined,
        'nomor_referensi',
        'NRP',
        'Nama Lengkap',
        'Nomor Rekening',
        'Gaji Pokok',
        'Angsuran Lain-lain',
      ]);

      const row2 = ws!.getRow(2);
      expect(row2.getCell(1).value).toBe('001234');
      expect(row2.getCell(2).value).toBe('0095168420');
      expect(row2.getCell(3).value).toBe('Agus Susanto');
      expect(row2.getCell(4).value).toBe('0011223344');
      expect(row2.getCell(5).value).toBe(6000000);
      expect(row2.getCell(6).value).toBe(1000000);
      expect(row2.getCell(1).numFmt).toBe('@');
      expect(row2.getCell(2).numFmt).toBe('@');
      expect(row2.getCell(4).numFmt).toBe('@');
      expect(row2.getCell(5).numFmt).toBe('#,##0');
      expect(row2.getCell(6).numFmt).toBe('#,##0');

      const row3 = ws!.getRow(3);
      expect(row3.getCell(1).value).toBe('');
      expect(row3.getCell(4).value).toBe('');
      expect(row3.getCell(5).value).toBe(4800000);
      expect(row3.getCell(6).value).toBe(0);
    });

    it('mengambil anggota aktif dari GET /api/members?status=aktif dan mengunduh file Template_Rekonsiliasi_YYYY-MM-DD.xlsx', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        members: [
          {
            id: 'm-1',
            nomor_referensi: 'REF-001',
            nrp: '95168420',
            nama: 'Agus Susanto',
            bank_account_number: '1122334455',
            master_thp: 6000000,
            take_home_pay: 6000000,
            angsuran_lain_lain: 500000,
          },
        ],
      });

      const originalWindow = (globalThis as any).window;
      const originalDocument = (globalThis as any).document;

      const setAttributeMock = vi.fn();
      const clickMock = vi.fn();
      const removeChildMock = vi.fn();
      const appendChildMock = vi.fn();
      const mockLink = {
        href: '',
        setAttribute: setAttributeMock,
        click: clickMock,
        parentNode: { removeChild: removeChildMock },
      };

      (globalThis as any).window = {
        URL: {
          createObjectURL: vi.fn().mockReturnValue('blob:mock-url'),
          revokeObjectURL: vi.fn(),
        },
      };
      (globalThis as any).document = {
        createElement: vi.fn().mockReturnValue(mockLink),
        body: { appendChild: appendChildMock },
      };

      try {
        const result = await downloadSalaryReconciliationTemplate();
        expect(result).toBe(true);
        expect(apiFetch).toHaveBeenCalledWith('/api/members?status=aktif', { method: 'GET' });

        const today = new Date().toISOString().split('T')[0];
        expect(setAttributeMock).toHaveBeenCalledWith(
          'download',
          `Template_Rekonsiliasi_${today}.xlsx`
        );
        expect(clickMock).toHaveBeenCalledTimes(1);
      } finally {
        (globalThis as any).window = originalWindow;
        (globalThis as any).document = originalDocument;
      }
    });
  });

  describe('parseSalaryReconciliationFile', () => {
    it('memparsing template 6 kolom dengan nomor_referensi di paling kiri dan mempertahankan kompatibilitas 5 kolom', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        members: [{ nrp: '95168420', nama: 'Agus Susanto', bank_account_number: '123456' }],
      });

      const wb6 = new ExcelJS.Workbook();
      const ws6 = wb6.addWorksheet('Template');
      ws6.addRow(['nomor_referensi', 'NRP', 'Nama Lengkap', 'Nomor Rekening', 'Gaji Pokok', 'Angsuran Lain-lain']);
      ws6.addRow(['009911', '95168420', 'Agus Susanto', '123456', 8000000, 350000]);
      const buf6 = await wb6.xlsx.writeBuffer();
      const file6 = { arrayBuffer: async () => buf6 } as unknown as File;

      const res6 = await parseSalaryReconciliationFile(file6);
      expect(apiFetch).toHaveBeenCalledWith('/api/members', { method: 'GET' });
      expect(res6).toHaveLength(1);
      expect(res6[0]).toMatchObject({
        nomor_referensi: '009911',
        nrp: '95168420',
        nama: 'Agus Susanto',
        gaji_pokok: 8000000,
        angsuran_lain_lain: 350000,
        status: 'MATCH',
      });
    });

    it('memparsing template 5 kolom (Gaji Pokok & Angsuran Lain-lain) dan mendukung fallback header lama Take Home Pay (THP)', async () => {
      vi.mocked(apiFetch).mockResolvedValue({
        members: [{ nrp: '95168420', nama: 'Agus Susanto', bank_account_number: '123456' }],
      });

      // 1. File format 5 kolom baru
      const wbNew = new ExcelJS.Workbook();
      const wsNew = wbNew.addWorksheet('Template Rekonsiliasi');
      wsNew.addRow(['NRP', 'Nama Lengkap', 'Nomor Rekening', 'Gaji Pokok', 'Angsuran Lain-lain']);
      wsNew.addRow(['95168420', 'Agus Susanto', '123456', 6000000, 1000000]);
      const bufNew = await wbNew.xlsx.writeBuffer();
      const fileNew = { arrayBuffer: async () => bufNew } as unknown as File;

      const resNew = await parseSalaryReconciliationFile(fileNew);
      expect(resNew).toHaveLength(1);
      expect(resNew[0]).toMatchObject({
        nrp: '95168420',
        nama: 'Agus Susanto',
        gaji_pokok: 6000000,
        take_home_pay: 6000000,
        angsuran_lain_lain: 1000000,
        status: 'MATCH',
      });

      // 2. File format 4 kolom lama (kompatibilitas mundur)
      const wbOld = new ExcelJS.Workbook();
      const wsOld = wbOld.addWorksheet('Template Rekonsiliasi');
      wsOld.addRow(['NRP', 'Nama Lengkap', 'Nomor Rekening', 'Take Home Pay (THP)']);
      wsOld.addRow(['95168420', 'Agus Susanto', '123456', 'Rp 5.500.000']);
      const bufOld = await wbOld.xlsx.writeBuffer();
      const fileOld = { arrayBuffer: async () => bufOld } as unknown as File;

      const resOld = await parseSalaryReconciliationFile(fileOld);
      expect(resOld).toHaveLength(1);
      expect(resOld[0]).toMatchObject({
        nrp: '95168420',
        gaji_pokok: 5500000,
        take_home_pay: 5500000,
        angsuran_lain_lain: 0,
        status: 'MATCH',
      });

      // 3. Variasi header Angsuran Lain
      const wbAlias = new ExcelJS.Workbook();
      const wsAlias = wbAlias.addWorksheet('Template Rekonsiliasi');
      wsAlias.addRow(['nrp', 'nama', 'no rekening', 'gaji_pokok', 'Angsuran Lain']);
      wsAlias.addRow(['95168420', 'Agus Susanto', '123456', '6.250.000', 'Rp 350.000']);
      const bufAlias = await wbAlias.xlsx.writeBuffer();
      const fileAlias = { arrayBuffer: async () => bufAlias } as unknown as File;

      const resAlias = await parseSalaryReconciliationFile(fileAlias);
      expect(resAlias).toHaveLength(1);
      expect(resAlias[0]).toMatchObject({
        nrp: '95168420',
        gaji_pokok: 6250000,
        angsuran_lain_lain: 350000,
        status: 'MATCH',
      });
    });

    it('mencocokkan NRP numerik 99999999, NRP nol di depan (00050543), serta header Gaji Pokok (Rp) & Angsuran Lain-lain (Rp)', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({
        members: [
          { nrp: '99999999', nama: 'anggota tes 1', bank_account_number: '112233' },
          { nrp: '00050543', nama: 'Anggota Nol Depan', bank_account_number: '445566' },
        ],
      });

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Rekonsiliasi');
      ws.addRow(['NRP', 'Nama Lengkap', 'No. Rekening Bank', 'Gaji Pokok (Rp)', 'Angsuran Lain-lain (Rp)']);
      ws.addRow([99999999, 'anggota tes 1', '112233', 'Rp 4.000.000', '250.000']);
      ws.addRow([50543, 'Anggota Nol Depan', '445566', 5250000, 0]);
      const buf = await wb.xlsx.writeBuffer();
      const file = { arrayBuffer: async () => buf } as unknown as File;

      const res = await parseSalaryReconciliationFile(file);
      expect(res).toHaveLength(2);
      expect(res[0]).toMatchObject({
        nrp: '99999999',
        gaji_pokok: 4000000,
        take_home_pay: 4000000,
        angsuran_lain_lain: 250000,
        status: 'MATCH',
      });
      expect(res[1]).toMatchObject({
        nrp: '00050543',
        gaji_pokok: 5250000,
        take_home_pay: 5250000,
        angsuran_lain_lain: 0,
        status: 'MATCH',
      });
    });
  });

  describe('resolveMemberSalary', () => {
    it('resolveMemberSalary menangani kombinasi master_thp, take_home_pay, string terformat, dan 0', () => {
      expect(resolveMemberSalary({ master_thp: 4000000, take_home_pay: 0 })).toBe(4000000);
      expect(resolveMemberSalary({ master_thp: 0, take_home_pay: 4500000 })).toBe(4500000);
      expect(resolveMemberSalary({ master_thp: 'Rp 4.000.000', take_home_pay: 0 })).toBe(4000000);
      expect(resolveMemberSalary({ master_thp: 0, take_home_pay: 0, salary: 0 })).toBe(0);
      expect(resolveMemberSalary(null)).toBe(0);
    });
  });

  describe('row-by-row & chunked progress callbacks', () => {
    it('parseSalaryReconciliationFile memanggil onProgress secara bertahap per chunk (>20 baris)', async () => {
      const dbMembers = Array.from({ length: 24 }, (_, idx) => ({
        nrp: String(10000 + idx),
        nama: `Anggota ${idx + 1}`,
        bank_account_number: `REK-${idx + 1}`,
      }));

      vi.mocked(apiFetch).mockResolvedValueOnce({ members: dbMembers });

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Template Rekonsiliasi');
      ws.addRow(['NRP', 'Nama Lengkap', 'Nomor Rekening', 'Gaji Pokok', 'Angsuran Lain-lain']);
      for (let i = 0; i < 25; i++) {
        ws.addRow([String(10000 + i), `Anggota ${i + 1}`, `REK-${i + 1}`, 5000000, 100000]);
      }
      const buf = await wb.xlsx.writeBuffer();
      const file = { arrayBuffer: async () => buf } as unknown as File;

      const progressUpdates: SalaryImportProgress[] = [];
      const results = await parseSalaryReconciliationFile(file, (prog) => {
        progressUpdates.push(prog);
      });

      expect(results).toHaveLength(25);
      // 1 initial + chunk 1 (20) + chunk 2 (5)
      expect(progressUpdates.length).toBeGreaterThanOrEqual(3);
      expect(progressUpdates[0].processed).toBe(0);
      expect(progressUpdates[1]).toMatchObject({
        processed: 20,
        total: 25,
        updatedCount: 20,
        skippedCount: 0,
      });
      expect(progressUpdates[progressUpdates.length - 1]).toMatchObject({
        processed: 25,
        total: 25,
        updatedCount: 24,
        skippedCount: 1,
        currentLabel: 'Anggota 25 (NRP: 10024)',
      });
    });

    it('applySalaryReconciliation memanggil onProgress per chunk, melewati NOT_FOUND ke skippedCount, dan mengembalikan true', async () => {
      vi.mocked(apiFetch).mockResolvedValueOnce({ success: true, updatedCount: 1 });

      const progressUpdates: SalaryImportProgress[] = [];
      const ok = await applySalaryReconciliation(
        [
          {
            nrp: '10001',
            nama: 'Budi',
            gaji_pokok: 5500000,
            take_home_pay: 5500000,
            angsuran_lain_lain: 200000,
            excel_account_number: '111222',
            db_account_number: '111222',
            status: 'MATCH',
          },
          {
            nrp: '99999',
            nama: 'Tidak Terdaftar',
            gaji_pokok: 4000000,
            take_home_pay: 4000000,
            angsuran_lain_lain: 0,
            excel_account_number: null,
            db_account_number: null,
            status: 'NOT_FOUND',
          },
        ],
        (prog) => progressUpdates.push(prog)
      );

      expect(ok).toBe(true);
      expect(apiFetch).toHaveBeenCalledTimes(1);
      expect(apiFetch).toHaveBeenCalledWith('/api/members/batch', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_salary',
          items: [
            {
              nrp: '10001',
              master_thp: 5500000,
              take_home_pay: 5500000,
              angsuran_lain_lain: 200000,
              bank_account_number: '111222',
            },
          ],
        }),
      });
      expect(progressUpdates).toHaveLength(2);
      expect(progressUpdates[0]).toMatchObject({
        processed: 0,
        total: 2,
        updatedCount: 0,
        skippedCount: 0,
      });
      expect(progressUpdates[1]).toMatchObject({
        processed: 2,
        total: 2,
        updatedCount: 1,
        skippedCount: 1,
        currentLabel: 'Tidak Terdaftar (NRP: 99999)',
      });
    });
  });

  describe('exportPayrollBillingBySatkerExcel (Engine 2)', () => {
    it('deducts paid savings from Engine 2 monthly_summary_json even when periodDepositTxs archive is empty', async () => {
      const originalWindow = (globalThis as any).window;
      const originalDocument = (globalThis as any).document;
      const mockAnchor = {
        href: '',
        download: '',
        click: vi.fn(),
        parentNode: { removeChild: vi.fn() },
      };
      (globalThis as any).window = {
        URL: {
          createObjectURL: vi.fn(() => 'blob:mock'),
          revokeObjectURL: vi.fn(),
        },
      };
      (globalThis as any).document = {
        createElement: vi.fn(() => mockAnchor),
        body: { appendChild: vi.fn() },
      };

      try {
        vi.mocked(apiFetch).mockImplementation(async (url: string) => {
          if (url === '/api/deposits/types') {
            return {
              types: [
                { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 200000, is_active: true },
                { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', frequency_type: 'monthly', default_amount: 50000, is_active: true },
                { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', frequency_type: 'monthly', default_amount: 100000, is_active: true },
              ],
            };
          }
          if (url === '/api/deposits?view=accounts&scope=active') {
            return {
              accounts: [
                {
                  id: 'md-w',
                  member_id: 'm-1',
                  deposit_type_id: 'dt-wajib',
                  deposit_type_code: 'WAJIB',
                  total_in_all_time: 200000,
                  monthly_summary_json: JSON.stringify({
                    '2026-11': { in: 200000, out: 0, end_bal: 200000, paid: true },
                  }),
                },
                {
                  id: 'md-b',
                  member_id: 'm-1',
                  deposit_type_id: 'dt-belanja',
                  deposit_type_code: 'BELANJA',
                  total_in_all_time: 50000,
                  total_out_all_time: 50000,
                  balance: 0,
                  monthly_summary_json: JSON.stringify({
                    '2026-11': { in: 50000, out: 50000, end_bal: 0, paid: true },
                  }),
                },
              ],
            };
          }
          if (url.startsWith('/api/deposits?view=transactions')) {
            return { transactions: [] };
          }
          if (url.startsWith('/api/deposits/rates')) {
            return { tiers: [], memberRates: [] };
          }
          if (url.startsWith('/api/loans/matrix')) {
            return { loans: [], schedules: [] };
          }
          if (url.startsWith('/api/store-credit')) {
            return { plans: [], schedules: [] };
          }
          if (url.startsWith('/api/failed-debits')) {
            return { records: [] };
          }
          return {};
        });

        const res = await exportPayrollBillingBySatkerExcel({
          year: 2026,
          month: 11,
          selectedSatker: 'ALL',
          members: [
            {
              id: 'm-1',
              nrp: '10001',
              nama: 'Budi Engine2',
              satker: 'IT',
              status: 'aktif',
              membership_status: 'ACTIVE',
            },
          ],
        });

        // WAJIB (200k) and BELANJA (50k, even at balance 0) are paid in Engine 2, leaving only LEBARAN (100k)
        expect(res.exportedCount).toBe(1);
        expect(res.totalBill).toBe(100000);
      } finally {
        if (originalWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = originalWindow;
        }
        if (originalDocument === undefined) {
          delete (globalThis as any).document;
        } else {
          (globalThis as any).document = originalDocument;
        }
      }
    });
  });

  describe('Mesin 3 flexible_credits Payroll Billing & Deduction Batch', () => {
    it('exportPayrollBillingBySatkerExcel sources BON_TOKO & DANA_TALANGAN balances from flexible_credits without hitting legacy endpoints', async () => {
      const originalWindow = (globalThis as any).window;
      const originalDocument = (globalThis as any).document;
      const OriginalBlob = globalThis.Blob;
      let capturedBuffer: ArrayBuffer | Uint8Array | null = null;
      const mockAnchor = {
        href: '',
        download: '',
        click: vi.fn(),
        parentNode: { removeChild: vi.fn() },
      };

      (globalThis as any).window = {
        URL: {
          createObjectURL: vi.fn(() => 'blob:mock-mesin3'),
          revokeObjectURL: vi.fn(),
        },
      };
      (globalThis as any).document = {
        createElement: vi.fn(() => mockAnchor),
        body: { appendChild: vi.fn() },
      };
      (globalThis as any).Blob = class CapturingBlob extends OriginalBlob {
        constructor(parts: BlobPart[], options?: BlobPropertyBag) {
          super(parts, options);
          if (parts[0] instanceof ArrayBuffer || ArrayBuffer.isView(parts[0])) {
            capturedBuffer = parts[0] as ArrayBuffer | Uint8Array;
          }
        }
      };

      try {
        vi.mocked(apiFetch).mockImplementation(async (url: string) => {
          if (url === '/api/deposits/types') {
            return {
              types: [
                { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 200000, is_active: true },
                { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', frequency_type: 'monthly', default_amount: 50000, is_active: true },
                { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', frequency_type: 'monthly', default_amount: 100000, is_active: true },
              ],
            };
          }
          if (url === '/api/deposits?view=accounts&scope=active') {
            return {
              accounts: [
                {
                  id: 'md-w',
                  member_id: 'm-1',
                  deposit_type_id: 'dt-wajib',
                  deposit_type_code: 'WAJIB',
                  total_in_all_time: 200000,
                  monthly_summary_json: JSON.stringify({
                    '2026-11': { in: 200000, out: 0, end_bal: 200000, paid: true },
                  }),
                },
                {
                  id: 'md-b',
                  member_id: 'm-1',
                  deposit_type_id: 'dt-belanja',
                  deposit_type_code: 'BELANJA',
                  total_in_all_time: 50000,
                  monthly_summary_json: JSON.stringify({
                    '2026-11': { in: 50000, out: 0, end_bal: 50000, paid: true },
                  }),
                },
              ],
            };
          }
          if (url.startsWith('/api/deposits?view=transactions')) {
            return { transactions: [] };
          }
          if (url.startsWith('/api/deposits/rates')) {
            return { tiers: [], memberRates: [] };
          }
          if (url.startsWith('/api/loans/matrix')) {
            return { loans: [], schedules: [] };
          }
          if (url === '/api/flexible-credits?scope=active') {
            return {
              credits: [
                {
                  id: 'fc-bon-1',
                  member_id: 'm-1',
                  credit_type: 'BON_TOKO',
                  remaining_balance: 175000,
                  due_date: '2026-12-20',
                  status: 'ACTIVE',
                },
                {
                  id: 'fc-dana-1',
                  member_id: 'm-1',
                  credit_type: 'DANA_TALANGAN',
                  remaining_balance: 325000,
                  due_date: '2026-12-25',
                  status: 'ACTIVE',
                },
                {
                  id: 'fc-bs-1',
                  member_id: 'm-1',
                  credit_type: 'BAYAR_SENDIRI',
                  remaining_balance: 500000,
                  due_date: '2026-12-30',
                  status: 'ACTIVE',
                },
                {
                  id: 'fc-bon-paid',
                  member_id: 'm-1',
                  credit_type: 'BON_TOKO',
                  remaining_balance: 99999,
                  status: 'PAID',
                },
              ],
            };
          }
          if (url.startsWith('/api/store-credit') || url.startsWith('/api/failed-debits')) {
            throw new Error(`Legacy endpoint must not be called when flexible_credits exists: ${url}`);
          }
          return {};
        });

        const res = await exportPayrollBillingBySatkerExcel({
          year: 2026,
          month: 11,
          selectedSatker: 'IT',
          members: [
            {
              id: 'm-1',
              nrp: '10001',
              nama: 'Budi Mesin3',
              satker: 'IT',
              status: 'aktif',
              membership_status: 'ACTIVE',
            },
          ],
        });

        // LEBARAN (100k) + BON_TOKO (175k) + DANA_TALANGAN (325k) = 600k
        expect(res.exportedCount).toBe(1);
        expect(res.totalBill).toBe(600000);
        expect(mockAnchor.download).toBe('Tagihan-Potong-Gaji-IT-2026-11.xlsx');
        expect(capturedBuffer).not.toBeNull();

        const parsedWb = new ExcelJS.Workbook();
        await parsedWb.xlsx.load(capturedBuffer as unknown as ArrayBuffer);
        const ws = parsedWb.worksheets[0];
        const memberRow = ws.getRow(5);
        expect(memberRow.getCell(4).value).toBe('Budi Mesin3');
        expect(memberRow.getCell(8).value).toBe(100000); // Simp. Lebaran
        expect(memberRow.getCell(10).value).toBe(175000); // Tagihan Bon Toko
        expect(memberRow.getCell(11).value).toBe(325000); // Tunggakan Gagal Debet
        expect(memberRow.getCell(12).value).toBe(600000); // Total Tagihan Potong Gaji
      } finally {
        globalThis.Blob = OriginalBlob;
        if (originalWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = originalWindow;
        }
        if (originalDocument === undefined) {
          delete (globalThis as any).document;
        } else {
          (globalThis as any).document = originalDocument;
        }
      }
    });

    it('importFlexibleCreditPayrollDeductions posts Mesin 3 installments batch and invalidates flexible_credits cache', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          members: [
            { id: 'm-2', nrp: '00223344' },
          ],
        })
        .mockResolvedValueOnce({
          success: true,
          processedCount: 2,
          closedCount: 1,
          totalAmount: 500000,
          cashFlowRefs: ['PAYROLL-FC-2026-11'],
        });

      const progressUpdates: SalaryImportProgress[] = [];
      const res = await importFlexibleCreditPayrollDeductions({
        year: 2026,
        month: 11,
        rows: [
          {
            creditId: 'fc-bon-1',
            amount: 175000,
            notes: 'Potong gaji Bon Toko',
          },
          {
            nrp: '223344',
            creditType: 'DANA_TALANGAN',
            settleFull: true,
            notes: 'Potong gaji Gagal Debet (Dana Talangan)',
          },
          {
            creditId: 'fc-invalid-zero',
            amount: 0,
          },
        ],
        onProgress: (p) => progressUpdates.push(p),
      });

      expect(apiFetch).toHaveBeenNthCalledWith(1, '/api/members', { method: 'GET' });
      expect(apiFetch).toHaveBeenNthCalledWith(2, '/api/flexible-credits/installments', {
        method: 'POST',
        body: JSON.stringify({
          batch_ref: 'PAYROLL-FC-2026-11',
          period_year: 2026,
          period_month: 11,
          transaction_date: '2026-11-30',
          method: 'potong_gaji',
          record_cash_flow: true,
          items: [
            {
              credit_id: 'fc-bon-1',
              amount: 175000,
              notes: 'Potong gaji Bon Toko',
            },
            {
              member_id: 'm-2',
              credit_type: 'DANA_TALANGAN',
              settle_full: true,
              notes: 'Potong gaji Gagal Debet (Dana Talangan)',
            },
          ],
        }),
      });
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
      expect(res).toEqual({
        success: true,
        processedCount: 2,
        closedCount: 1,
        totalAmount: 500000,
        cashFlowRefs: ['PAYROLL-FC-2026-11'],
        batchRef: 'PAYROLL-FC-2026-11',
      });
      expect(progressUpdates).toHaveLength(2);
      expect(progressUpdates[1]).toMatchObject({
        processed: 2,
        total: 2,
        updatedCount: 2,
        skippedCount: 1,
      });
    });

    it('processSalaryDeductionBatch executes Mesin 1 loans and Mesin 3 flexible_credits deductions and invalidates both caches', async () => {
      const invalidateSpy = vi.spyOn(masterSyncCache, 'invalidateMasterCache');

      vi.mocked(apiFetch)
        .mockResolvedValueOnce({
          success: true,
          totalInstallmentsPaid: 1,
          totalAmountCollected: 500000,
          cashFlowRefs: ['CF-LOAN-1'],
        })
        .mockResolvedValueOnce({
          success: true,
          processedCount: 2,
          closedCount: 2,
          totalAmount: 425000,
          cashFlowRefs: ['CF-FC-1'],
        });

      const batchRes = await processSalaryDeductionBatch({
        year: 2026,
        month: 12,
        batchRef: 'BATCH-DEC-2026',
        loanRows: [
          {
            loanId: 'loan-1',
            memberId: 'm-1',
            amount: 500000,
            count: 1,
          },
        ],
        flexibleCreditRows: [
          {
            creditId: 'fc-bon-1',
            creditType: 'BON_TOKO',
            amount: 125000,
          },
          {
            creditId: 'fc-dana-1',
            creditType: 'DANA_TALANGAN',
            amount: 300000,
          },
        ],
      });

      expect(batchRes.success).toBe(true);
      expect(batchRes.loanResult?.totalAmountCollected).toBe(500000);
      expect(batchRes.flexibleCreditResult?.totalAmount).toBe(425000);
      expect(batchRes.flexibleCreditResult?.closedCount).toBe(2);
      expect(apiFetch).toHaveBeenNthCalledWith(
        1,
        '/api/loans/repayments',
        expect.objectContaining({ method: 'POST' })
      );
      expect(apiFetch).toHaveBeenNthCalledWith(
        2,
        '/api/flexible-credits/installments',
        expect.objectContaining({ method: 'POST' })
      );
      expect(invalidateSpy).toHaveBeenCalledWith('active_loans');
      expect(invalidateSpy).toHaveBeenCalledWith('flexible_credits');
    });
  });
});
