import { describe, expect, it } from 'vitest';
import type { DepositType } from '../services/depositManagementService';
import {
  DEPOSIT_TYPE_EXCEL_COLUMNS,
  DEPOSIT_TYPE_GUIDE_SHEET_NAME,
  DEPOSIT_TYPE_SHEET_NAME,
  exportDepositTypesTemplate,
  exportDepositTypesToExcel,
  parseDepositTypesExcel,
} from './depositTypesExcelHelper';

const SAMPLE_EXISTING: DepositType[] = [
  {
    id: 'dt-1',
    code: 'POKOK',
    name: 'Simpanan Pokok',
    frequency_type: 'one_time',
    default_amount: 100000,
    can_be_withdrawn: false,
    is_active: true,
  },
  {
    id: 'dt-2',
    code: 'WAJIB',
    name: 'Simpanan Wajib',
    frequency_type: 'monthly',
    default_amount: 50000,
    can_be_withdrawn: false,
    is_active: true,
  },
  {
    id: 'dt-3',
    code: 'BELANJA',
    name: 'Simpanan Belanja',
    frequency_type: 'voluntary',
    default_amount: 0,
    can_be_withdrawn: true,
    is_active: true,
  },
  {
    id: 'dt-4',
    code: 'LEBARAN',
    name: 'Simpanan Lebaran',
    frequency_type: 'yearly',
    default_amount: 100000,
    can_be_withdrawn: true,
    is_active: false,
  },
];

describe('depositTypesExcelHelper', () => {
  it('generates template workbook with canonical headers and 4 sample rows', async () => {
    const wb = await exportDepositTypesTemplate({ autoSave: false });
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      DEPOSIT_TYPE_SHEET_NAME,
      DEPOSIT_TYPE_GUIDE_SHEET_NAME,
    ]);

    const ws = wb.getWorksheet(DEPOSIT_TYPE_SHEET_NAME)!;
    const headerValues = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...DEPOSIT_TYPE_EXCEL_COLUMNS]);
    expect(ws.rowCount).toBe(5); // 1 header + 4 sample rows

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseDepositTypesExcel(buffer, []);
    expect(parsed.summary).toEqual({
      total: 4,
      newCount: 4,
      updateCount: 0,
      unchangedCount: 0,
      invalidCount: 0,
    });
    expect(parsed.rows.map((r) => r.code)).toEqual(['POKOK', 'WAJIB', 'BELANJA', 'LEBARAN']);
  });

  it('round-trips exported deposit types with 100% UNCHANGED status', async () => {
    const wb = await exportDepositTypesToExcel(SAMPLE_EXISTING, { autoSave: false });
    const ws = wb.getWorksheet(DEPOSIT_TYPE_SHEET_NAME)!;
    const headerValues = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...DEPOSIT_TYPE_EXCEL_COLUMNS]);

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseDepositTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary).toEqual({
      total: 4,
      newCount: 0,
      updateCount: 0,
      unchangedCount: 4,
      invalidCount: 0,
    });
    expect(parsed.validToImportRows).toHaveLength(0);
  });

  it('detects UPDATE when 1 cell is modified in exported file', async () => {
    const wb = await exportDepositTypesToExcel(SAMPLE_EXISTING, { autoSave: false });
    const ws = wb.getWorksheet(DEPOSIT_TYPE_SHEET_NAME)!;
    // Row 3 is WAJIB; column 4 is default_jumlah
    ws.getRow(3).getCell(4).value = 75000;

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseDepositTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary).toEqual({
      total: 4,
      newCount: 0,
      updateCount: 1,
      unchangedCount: 3,
      invalidCount: 0,
    });
    expect(parsed.validToImportRows).toHaveLength(1);
    expect(parsed.validToImportRows[0].code).toBe('WAJIB');
    expect(parsed.validToImportRows[0].default_amount).toBe(75000);
  });

  it('validates invalid fields, normalizes Rupiah strings, and flags duplicate codes', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(DEPOSIT_TYPE_SHEET_NAME);
    ws.addRow([...DEPOSIT_TYPE_EXCEL_COLUMNS]);
    ws.addRow(['SUKARELA', 'Simpanan Sukarela', 'voluntary', 'Rp 25.000', 'YA', 'AKTIF']);
    ws.addRow(['SUKARELA', 'Simpanan Sukarela Baru', 'voluntary', 50000, 'TRUE', '1']);
    ws.addRow(['ERR1', 'Produk Salah', 'mingguan', -100, 'MUNGKIN', 'PENDING']);

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseDepositTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary.total).toBe(3);
    expect(parsed.summary.newCount).toBe(1);
    expect(parsed.summary.invalidCount).toBe(2);

    expect(parsed.rows[0].status).toBe('INVALID');
    expect(parsed.rows[0].errorMessage).toContain('duplikat');
    expect(parsed.rows[0].default_amount).toBe(25000);

    expect(parsed.rows[1].status).toBe('NEW');
    expect(parsed.rows[1].default_amount).toBe(50000);
    expect(parsed.rows[1].can_be_withdrawn).toBe(true);
    expect(parsed.rows[1].is_active).toBe(true);

    expect(parsed.rows[2].status).toBe('INVALID');
    expect(parsed.rows[2].errorMessage).toContain('Frekuensi');
  });

  it('infers usage_mode on 6-column templates and supports optional mode_penggunaan / usage_mode column', async () => {
    const templateWb = await exportDepositTypesTemplate({ autoSave: false });
    const templateBuf = (await templateWb.xlsx.writeBuffer()) as ArrayBuffer;
    const templateParsed = await parseDepositTypesExcel(templateBuf, []);
    expect(templateParsed.rows.map((r) => r.usage_mode)).toEqual([
      'TIDAK_DITARIK',
      'TIDAK_DITARIK',
      'KHUSUS_BELANJA_POS',
      'PENCAIRAN_MASSAL',
    ]);

    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(DEPOSIT_TYPE_SHEET_NAME);
    ws.addRow([...DEPOSIT_TYPE_EXCEL_COLUMNS, 'mode_penggunaan']);
    ws.addRow(['KANTIN', 'Simpanan Kantin', 'voluntary', 0, 'YA', 'AKTIF', 'KHUSUS_BELANJA_POS']);
    ws.addRow(['WAJIB', 'Simpanan Wajib', 'monthly', 50000, 'TIDAK', 'AKTIF', 'TIDAK_DITARIK']);
    ws.addRow(['BELANJA', 'Simpanan Belanja', 'voluntary', 0, 'YA', 'AKTIF', 'PENCAIRAN_MASSAL']);
    ws.addRow(['ERRMODE', 'Simpanan Salah Mode', 'monthly', 10000, 'TIDAK', 'AKTIF', 'BEBAS']);

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseDepositTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.rows[0].status).toBe('NEW');
    expect(parsed.rows[0].usage_mode).toBe('KHUSUS_BELANJA_POS');
    expect(parsed.validToImportRows.map((r) => r.code)).toEqual(['KANTIN', 'BELANJA']);

    expect(parsed.rows[1].status).toBe('UNCHANGED');
    expect(parsed.rows[2].status).toBe('UPDATE');
    expect(parsed.rows[2].usage_mode).toBe('PENCAIRAN_MASSAL');

    expect(parsed.rows[3].status).toBe('INVALID');
    expect(parsed.rows[3].errorMessage).toContain('Mode penggunaan');
  });
});
