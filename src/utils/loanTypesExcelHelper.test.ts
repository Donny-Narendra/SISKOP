import { describe, expect, it } from 'vitest';
import type { LoanType } from '../services/koperasiService';
import {
  LOAN_TYPE_EXCEL_COLUMNS,
  LOAN_TYPE_GUIDE_SHEET_NAME,
  LOAN_TYPE_SHEET_NAME,
  exportLoanTypesTemplate,
  exportLoanTypesToExcel,
  parseLoanTypesExcel,
} from './loanTypesExcelHelper';

const SAMPLE_EXISTING: LoanType[] = [
  {
    id: 'lt-1',
    code: 'REGULER',
    name: 'Pinjaman Reguler',
    financing_scheme: 'CASH_ZERO_INTEREST',
    max_duration_months: 24,
    default_markup_percent: 0,
    is_active: true,
  },
  {
    id: 'lt-2',
    code: 'BARANG',
    name: 'Pembiayaan Barang',
    financing_scheme: 'GOODS_MARKUP',
    max_duration_months: 12,
    default_markup_percent: 5,
    is_active: true,
  },
  {
    id: 'lt-3',
    code: 'DARURAT',
    name: 'Pinjaman Darurat',
    financing_scheme: 'CASH_ZERO_INTEREST',
    max_duration_months: 6,
    default_markup_percent: 0,
    is_active: false,
  },
];

describe('loanTypesExcelHelper', () => {
  it('generates template workbook with canonical headers and 3 sample rows', async () => {
    const wb = await exportLoanTypesTemplate({ autoSave: false });
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      LOAN_TYPE_SHEET_NAME,
      LOAN_TYPE_GUIDE_SHEET_NAME,
    ]);

    const ws = wb.getWorksheet(LOAN_TYPE_SHEET_NAME)!;
    const headerValues = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...LOAN_TYPE_EXCEL_COLUMNS]);
    expect(ws.rowCount).toBe(4); // 1 header + 3 sample rows

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseLoanTypesExcel(buffer, []);
    expect(parsed.summary).toEqual({
      total: 3,
      newCount: 3,
      updateCount: 0,
      unchangedCount: 0,
      invalidCount: 0,
    });
    expect(parsed.rows.map((r) => r.code)).toEqual(['REGULER', 'BARANG', 'DARURAT']);
  });

  it('round-trips exported loan types with 100% UNCHANGED status', async () => {
    const wb = await exportLoanTypesToExcel(SAMPLE_EXISTING, { autoSave: false });
    const ws = wb.getWorksheet(LOAN_TYPE_SHEET_NAME)!;
    const headerValues = (ws.getRow(1).values as unknown[]).slice(1);
    expect(headerValues).toEqual([...LOAN_TYPE_EXCEL_COLUMNS]);

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseLoanTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary).toEqual({
      total: 3,
      newCount: 0,
      updateCount: 0,
      unchangedCount: 3,
      invalidCount: 0,
    });
    expect(parsed.validToImportRows).toHaveLength(0);
  });

  it('detects UPDATE when 1 cell is modified in exported file', async () => {
    const wb = await exportLoanTypesToExcel(SAMPLE_EXISTING, { autoSave: false });
    const ws = wb.getWorksheet(LOAN_TYPE_SHEET_NAME)!;
    // Row 2 is REGULER; column 4 is tenor_maksimal
    ws.getRow(2).getCell(4).value = 36;

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseLoanTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary).toEqual({
      total: 3,
      newCount: 0,
      updateCount: 1,
      unchangedCount: 2,
      invalidCount: 0,
    });
    expect(parsed.validToImportRows).toHaveLength(1);
    expect(parsed.validToImportRows[0].code).toBe('REGULER');
    expect(parsed.validToImportRows[0].max_duration_months).toBe(36);
  });

  it('validates invalid fields, normalizes aliases, and flags duplicate codes', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(LOAN_TYPE_SHEET_NAME);
    ws.addRow([...LOAN_TYPE_EXCEL_COLUMNS]);
    ws.addRow(['KHUSUS', 'Pinjaman Khusus', 'TUNAI', '18 Bulan', '5%', 'AKTIF']);
    ws.addRow(['KHUSUS', 'Pinjaman Khusus Baru', 'GOODS_MARKUP', 24, '2,5%', '1']);
    ws.addRow(['ERR1', 'Produk Salah', 'BUNGA_TINGGI', 0, -3, 'PENDING']);

    const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
    const parsed = await parseLoanTypesExcel(buffer, SAMPLE_EXISTING);

    expect(parsed.summary.total).toBe(3);
    expect(parsed.summary.newCount).toBe(1);
    expect(parsed.summary.invalidCount).toBe(2);

    expect(parsed.rows[0].status).toBe('INVALID');
    expect(parsed.rows[0].errorMessage).toContain('duplikat');
    // CASH_ZERO_INTEREST forces margin to 0
    expect(parsed.rows[0].default_markup_percent).toBe(0);

    expect(parsed.rows[1].status).toBe('NEW');
    expect(parsed.rows[1].financing_scheme).toBe('GOODS_MARKUP');
    expect(parsed.rows[1].max_duration_months).toBe(24);
    expect(parsed.rows[1].default_markup_percent).toBe(2.5);
    expect(parsed.rows[1].is_active).toBe(true);

    expect(parsed.rows[2].status).toBe('INVALID');
    expect(parsed.rows[2].errorMessage).toContain('Skema');
  });
});
