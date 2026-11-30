import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  INITIAL_LOANS_HEADERS,
  buildInitialLoansTemplateWorkbook,
  parseInitialLoansExcel,
} from './initialLoansParser';
import { syncInitialLoanBalances } from '../services/loanService';
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
  },
}));

describe('initialLoansParser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(sheet1!.getColumn('nrp').numFmt).toBe('@');
    expect(row2.getCell(4).dataValidation?.type).toBe('list');

    const sheet2 = workbook.getWorksheet('Referensi Jenis Pinjaman');
    expect(sheet2).toBeDefined();
    expect(sheet2!.rowCount).toBe(3);
    expect(sheet2!.getRow(2).getCell(1).value).toBe('REG');
    expect(sheet2!.getRow(2).getCell(2).value).toBe('Pinjaman Reguler');
    expect(sheet2!.getRow(2).getCell(3).value).toBe(12);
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
});

describe('syncInitialLoanBalances', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('throws an error if a non-empty effectiveDate has an invalid date format', async () => {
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
  });

  it('performs clean overwrite, inserts loans, FIFO loan_schedules from disbursed_at + 1 month, per-period SALDO_AWAL_MIGRASI loan_repayments & cash_flow, and clears cut-off setting', async () => {
    const deletedRepayLoanIds: string[][] = [];
    const deletedSchedLoanIds: string[][] = [];
    const deletedLoanIds: string[][] = [];
    const insertedLoans: any[] = [];
    const insertedSchedules: any[] = [];
    const insertedRepayments: any[] = [];
    const insertedCashFlows: any[] = [];
    const upsertedSettings: any[] = [];
    const deletedSettings: Array<{ col: string; val: string }> = [];
    const insertedAuditLogs: any[] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'anggota') {
        return {
          select: vi.fn().mockResolvedValue({
            data: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
            error: null,
          }),
        };
      }
      if (table === 'loans') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({
              data: [
                {
                  id: 'old-loan-1',
                  loan_number: 'SALDO-AWAL-12345678-REG',
                  loan_type_id: 'lt-1',
                  notes: 'Saldo Awal Pinjaman (Aktif sejak 2026-01-01)',
                },
              ],
              error: null,
            }),
          }),
          delete: vi.fn().mockReturnValue({
            in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
              deletedLoanIds.push(ids);
              return Promise.resolve({ error: null });
            }),
          }),
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedLoans.push(payload);
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { id: 'new-loan-1' },
                  error: null,
                }),
              }),
            };
          }),
        };
      }
      if (table === 'loan_schedules') {
        return {
          select: vi.fn().mockReturnValue({
            in: vi.fn().mockResolvedValue({ data: [{ id: 'old-sched-1' }], error: null }),
          }),
          delete: vi.fn().mockReturnValue({
            in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
              deletedSchedLoanIds.push(ids);
              return Promise.resolve({ error: null });
            }),
          }),
          insert: vi.fn().mockImplementation((payload: any[]) => {
            insertedSchedules.push(payload);
            return {
              select: vi.fn().mockResolvedValue({
                data: payload.map((p, idx) => ({ ...p, id: `new-sched-${idx + 1}` })),
                error: null,
              }),
            };
          }),
        };
      }
      if (table === 'loan_repayments') {
        return {
          delete: vi.fn().mockReturnValue({
            in: vi.fn().mockImplementation((_col: string, ids: string[]) => {
              deletedRepayLoanIds.push(ids);
              return Promise.resolve({ error: null });
            }),
          }),
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedRepayments.push(payload);
            return Promise.resolve({ error: null });
          }),
        };
      }
      if (table === 'cash_flow') {
        return {
          delete: vi.fn().mockReturnValue({
            in: vi.fn().mockResolvedValue({ error: null }),
          }),
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedCashFlows.push(payload);
            return Promise.resolve({ error: null });
          }),
        };
      }
      if (table === 'system_settings') {
        return {
          upsert: vi.fn().mockImplementation((payload: any) => {
            upsertedSettings.push(payload);
            return Promise.resolve({ error: null });
          }),
          delete: vi.fn().mockReturnValue({
            eq: vi.fn().mockImplementation((col: string, val: string) => {
              deletedSettings.push({ col, val });
              return Promise.resolve({ error: null });
            }),
          }),
        };
      }
      if (table === 'audit_logs') {
        return {
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedAuditLogs.push(payload);
            return Promise.resolve({ error: null });
          }),
        };
      }
      return {};
    });

    const result = await syncInitialLoanBalances(
      [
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
      ],
      '2026-03-01'
    );

    expect(result).toEqual({
      insertedCount: 1,
      skippedCount: 0,
      skippedNrps: [],
      effectiveDate: '2026-03-01',
    });

    expect(deletedRepayLoanIds).toEqual([['old-loan-1']]);
    expect(deletedSchedLoanIds).toEqual([['old-loan-1']]);
    expect(deletedLoanIds).toEqual([['old-loan-1']]);

    expect(insertedLoans[0]).toMatchObject({
      loan_number: 'SALDO-AWAL-12345678-REG',
      member_id: 'm-1',
      loan_type_id: 'lt-1',
      principal_amount: 4000000,
      agreed_tenor_months: 4,
      planned_installment_amount: 1000000,
      sisa_pinjaman: 2500000,
      disbursed_at: '2026-01-10',
      transaction_date: '2026-01-10',
      status: 'active',
      notes: 'Saldo Awal Pinjaman',
    });

    // FIFO allocation of 1,500,000 across 4 periods of 1,000,000 starting disbursed_at + 1 month
    expect(insertedSchedules[0]).toHaveLength(4);
    expect(insertedSchedules[0][0]).toMatchObject({ period_number: 1, due_date: '2026-02-10', status: 'paid', paid_amount: 1000000 });
    expect(insertedSchedules[0][1]).toMatchObject({ period_number: 2, due_date: '2026-03-10', status: 'partial', paid_amount: 500000 });
    expect(insertedSchedules[0][2]).toMatchObject({ period_number: 3, due_date: '2026-04-10', status: 'unpaid', paid_amount: 0 });
    expect(insertedSchedules[0][3]).toMatchObject({ period_number: 4, due_date: '2026-05-10', status: 'unpaid', paid_amount: 0 });

    expect(insertedRepayments[0]).toHaveLength(2);
    expect(insertedRepayments[0][0]).toMatchObject({
      loan_id: 'new-loan-1',
      schedule_id: 'new-sched-1',
      payment_method: 'SALDO_AWAL_MIGRASI',
      amount_paid: 1000000,
      receipt_number: 'KW-MIGRASI/SALDO-AWAL-12345678-REG/B1',
      payment_date: '2026-02-10T08:00:00.000Z',
      period_year: 2026,
      period_month: 2,
      transaction_date: '2026-02-28',
    });
    expect(insertedRepayments[0][1]).toMatchObject({
      loan_id: 'new-loan-1',
      schedule_id: 'new-sched-2',
      payment_method: 'SALDO_AWAL_MIGRASI',
      amount_paid: 500000,
      receipt_number: 'KW-MIGRASI/SALDO-AWAL-12345678-REG/B2',
      payment_date: '2026-03-10T08:00:00.000Z',
      period_year: 2026,
      period_month: 3,
      transaction_date: '2026-03-31',
    });

    expect(insertedCashFlows[0]).toHaveLength(2);
    expect(insertedCashFlows[0][0]).toMatchObject({
      direction: 'in',
      amount: 1000000,
      category: 'angsuran_pinjaman',
      reference_id: 'new-sched-1',
      transaction_date: '2026-02-28',
      created_at: '2026-02-10T08:00:00.000Z',
    });
    expect(insertedCashFlows[0][0].description).toContain('KW-MIGRASI/SALDO-AWAL-12345678-REG/B1');
    expect(insertedCashFlows[0][1]).toMatchObject({
      direction: 'in',
      amount: 500000,
      category: 'angsuran_pinjaman',
      reference_id: 'new-sched-2',
      transaction_date: '2026-03-31',
      created_at: '2026-03-10T08:00:00.000Z',
    });

    expect(upsertedSettings).toHaveLength(0);
    expect(deletedSettings).toContainEqual({ col: 'key', val: 'initial_loans_effective_date' });

    expect(insertedAuditLogs[0]).toMatchObject({
      table_name: 'loans',
      action: 'UPLOAD_INITIAL_LOANS',
      record_id: '2026-03-01',
    });
  });

  it('generates schedules from tgl_awal_pinjaman + 1 month through tenor with end-of-month clamping when effectiveDate is omitted', async () => {
    const insertedLoans: any[] = [];
    const insertedSchedules: any[] = [];
    const deletedSettings: Array<{ col: string; val: string }> = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'anggota') {
        return {
          select: vi.fn().mockResolvedValue({
            data: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
            error: null,
          }),
        };
      }
      if (table === 'loans') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedLoans.push(payload);
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { id: 'new-loan-eom' },
                  error: null,
                }),
              }),
            };
          }),
        };
      }
      if (table === 'loan_schedules') {
        return {
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedSchedules.push(payload);
            return Promise.resolve({ error: null });
          }),
        };
      }
      if (table === 'loan_repayments' || table === 'audit_logs') {
        return {
          insert: vi.fn().mockResolvedValue({ error: null }),
        };
      }
      if (table === 'system_settings') {
        return {
          delete: vi.fn().mockReturnValue({
            eq: vi.fn().mockImplementation((col: string, val: string) => {
              deletedSettings.push({ col, val });
              return Promise.resolve({ error: null });
            }),
          }),
        };
      }
      return {};
    });

    const result = await syncInitialLoanBalances([
      {
        nrp: '12345678',
        nama: 'Budi Santoso',
        jenis_pinjaman: 'REG',
        loan_type_id: 'lt-1',
        loan_type_name: 'Pinjaman Reguler',
        jumlah_pinjaman: 12000000,
        tgl_awal_pinjaman: '2025-01-31',
        nilai_angsuran: 1000000,
        tenor: 12,
        total_terangsur: 4000000,
        sisa_pinjaman: 8000000,
        isValid: true,
      },
    ]);

    expect(result.insertedCount).toBe(1);
    expect(result.effectiveDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(deletedSettings).toContainEqual({ col: 'key', val: 'initial_loans_effective_date' });
    expect(insertedLoans[0]).toMatchObject({
      sisa_pinjaman: 8000000,
      notes: 'Saldo Awal Pinjaman',
    });

    const schedules = insertedSchedules[0];
    expect(schedules).toHaveLength(12);
    expect(schedules[0]).toMatchObject({ period_number: 1, due_date: '2025-02-28', status: 'paid', paid_amount: 1000000 });
    expect(schedules[1]).toMatchObject({ period_number: 2, due_date: '2025-03-31', status: 'paid', paid_amount: 1000000 });
    expect(schedules[2]).toMatchObject({ period_number: 3, due_date: '2025-04-30', status: 'paid', paid_amount: 1000000 });
    expect(schedules[3]).toMatchObject({ period_number: 4, due_date: '2025-05-31', status: 'paid', paid_amount: 1000000 });
    for (let i = 4; i < 12; i++) {
      expect(schedules[i]).toMatchObject({
        period_number: i + 1,
        status: 'unpaid',
        paid_amount: 0,
      });
    }
    expect(schedules[11].due_date).toBe('2026-01-31');
  });

  it('throws an error when a row with jumlah_pinjaman > 0 has an unregistered NRP or mismatched Name', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'anggota') {
        return {
          select: vi.fn().mockResolvedValue({
            data: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
            error: null,
          }),
        };
      }
      return {};
    });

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

    await expect(
      syncInitialLoanBalances(
        [
          {
            nrp: '12345678',
            nama: 'Orang Lain',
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
      /Nama tidak cocok! Di Excel tertulis 'Orang Lain', sedangkan di sistem untuk NRP 12345678 terdaftar atas nama 'Budi Santoso'\./
    );
  });

  it('sets status = paid_off only when total_terangsur >= jumlah_pinjaman and all periods are paid, otherwise active with remaining sisa_pinjaman', async () => {
    const insertedLoans: any[] = [];

    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'anggota') {
        return {
          select: vi.fn().mockResolvedValue({
            data: [
              { id: 'm-1', nrp: '75100839', nama: 'HERY SETYO WIBOWO' },
              { id: 'm-2', nrp: '88010203', nama: 'Budi Santoso' },
            ],
            error: null,
          }),
        };
      }
      if (table === 'loans') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ data: [], error: null }),
          }),
          insert: vi.fn().mockImplementation((payload: any) => {
            insertedLoans.push(payload);
            return {
              select: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { id: `new-loan-${insertedLoans.length}` },
                  error: null,
                }),
              }),
            };
          }),
        };
      }
      if (table === 'loan_schedules' || table === 'loan_repayments' || table === 'audit_logs') {
        return {
          insert: vi.fn().mockResolvedValue({ error: null }),
        };
      }
      if (table === 'system_settings') {
        return {
          delete: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ error: null }),
          }),
        };
      }
      return {};
    });

    await syncInitialLoanBalances(
      [
        {
          nrp: '75100839',
          nama: 'HERY SETYO WIBOWO',
          jenis_pinjaman: 'GAJISIPA',
          loan_type_id: 'lt-1',
          loan_type_name: 'Gaji Sipa',
          jumlah_pinjaman: 69000000,
          tgl_awal_pinjaman: '2025-12-01',
          nilai_angsuran: 734043,
          tenor: 94,
          total_terangsur: 8808516,
          sisa_pinjaman: 60191484,
          isValid: true,
        },
        {
          nrp: '88010203',
          nama: 'Budi Santoso',
          jenis_pinjaman: 'GAJISIPA',
          loan_type_id: 'lt-1',
          loan_type_name: 'Gaji Sipa',
          jumlah_pinjaman: 12000000,
          tgl_awal_pinjaman: '2025-01-01',
          nilai_angsuran: 1000000,
          tenor: 12,
          total_terangsur: 12000000,
          sisa_pinjaman: 0,
          isValid: true,
        },
      ],
      '2026-11-24'
    );

    expect(insertedLoans).toHaveLength(2);
    expect(insertedLoans[0]).toMatchObject({
      loan_number: 'SALDO-AWAL-75100839-GAJISIPA',
      status: 'active',
      sisa_pinjaman: 60191484,
    });
    expect(insertedLoans[1]).toMatchObject({
      loan_number: 'SALDO-AWAL-88010203-GAJISIPA',
      status: 'paid_off',
      sisa_pinjaman: 0,
    });
  });

  it('clamps future due_date payment_date and cash_flow created_at to today while keeping loan_schedules due_date and setting paid_off status', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T10:00:00+07:00'));

    try {
      const insertedLoans: any[] = [];
      const insertedSchedules: any[] = [];
      const insertedRepayments: any[] = [];
      const insertedCashFlows: any[] = [];

      (supabase.from as any).mockImplementation((table: string) => {
        if (table === 'anggota') {
          return {
            select: vi.fn().mockResolvedValue({
              data: [{ id: 'm-1', nrp: '12345678', nama: 'Budi Santoso' }],
              error: null,
            }),
          };
        }
        if (table === 'loans') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
            insert: vi.fn().mockImplementation((payload: any) => {
              insertedLoans.push(payload);
              return {
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({
                    data: { id: 'new-loan-clamp' },
                    error: null,
                  }),
                }),
              };
            }),
          };
        }
        if (table === 'loan_schedules') {
          return {
            insert: vi.fn().mockImplementation((payload: any[]) => {
              insertedSchedules.push(payload);
              return {
                select: vi.fn().mockResolvedValue({
                  data: payload.map((p, idx) => ({ ...p, id: `new-sched-${idx + 1}` })),
                  error: null,
                }),
              };
            }),
          };
        }
        if (table === 'loan_repayments') {
          return {
            insert: vi.fn().mockImplementation((payload: any[]) => {
              insertedRepayments.push(payload);
              return Promise.resolve({ error: null });
            }),
          };
        }
        if (table === 'cash_flow') {
          return {
            insert: vi.fn().mockImplementation((payload: any[]) => {
              insertedCashFlows.push(payload);
              return Promise.resolve({ error: null });
            }),
          };
        }
        if (table === 'system_settings') {
          return {
            delete: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: null }),
            }),
          };
        }
        if (table === 'audit_logs') {
          return {
            insert: vi.fn().mockResolvedValue({ error: null }),
          };
        }
        return {};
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

      expect(result.insertedCount).toBe(1);
      expect(insertedLoans[0]).toMatchObject({
        loan_number: 'SALDO-AWAL-12345678-REG',
        status: 'paid_off',
        sisa_pinjaman: 0,
      });

      expect(insertedSchedules[0]).toHaveLength(6);
      expect(insertedSchedules[0][5]).toMatchObject({
        period_number: 6,
        due_date: '2026-12-01',
        paid_amount: 1000000,
        status: 'paid',
      });

      expect(insertedRepayments[0]).toHaveLength(6);
      expect(insertedRepayments[0][4]).toMatchObject({
        payment_method: 'SALDO_AWAL_MIGRASI',
        receipt_number: 'KW-MIGRASI/SALDO-AWAL-12345678-REG/B5',
        payment_date: '2026-11-01T08:00:00.000Z',
      });
      expect(insertedRepayments[0][5]).toMatchObject({
        payment_method: 'SALDO_AWAL_MIGRASI',
        receipt_number: 'KW-MIGRASI/SALDO-AWAL-12345678-REG/B6',
        payment_date: '2026-11-25T08:00:00.000Z',
      });
      expect(
        insertedRepayments[0].some((r: any) => r.payment_method === 'SALDO_AWAL')
      ).toBe(false);

      expect(insertedCashFlows[0]).toHaveLength(6);
      expect(insertedCashFlows[0][4]).toMatchObject({
        created_at: '2026-11-01T08:00:00.000Z',
      });
      expect(insertedCashFlows[0][5]).toMatchObject({
        created_at: '2026-11-25T08:00:00.000Z',
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

