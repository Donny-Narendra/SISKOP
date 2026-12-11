import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { normalizeCategoryName, parseCategoryUpload } from './categoryExcelService';

describe('categoryExcelService', () => {
  it('normalizes category names with TRIM, collapsed spaces, and UPPERCASE', () => {
    expect(normalizeCategoryName('  atk/bolpoin  ')).toBe('ATK/BOLPOIN');
    expect(normalizeCategoryName('Makanan   Ringan')).toBe('MAKANAN RINGAN');
    expect(normalizeCategoryName('   ')).toBe('');
    expect(normalizeCategoryName(null)).toBe('');
  });

  it('parses Excel categories, normalizes to UPPERCASE, and separates new vs duplicate categories', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Template Kategori');
    sheet.addRow(['nama_kategori']);
    sheet.addRow(['  atk/bolpoin  ']);
    sheet.addRow(['ATK/BOLPOIN']);
    sheet.addRow(['Minuman Dingin']);
    sheet.addRow(['']);
    sheet.addRow(['  alat   tulis  ']);

    const buffer = await workbook.xlsx.writeBuffer();
    const file = {
      arrayBuffer: async () => buffer,
    } as unknown as File;

    const result = await parseCategoryUpload(file, [
      { name: 'ATK/BOLPOIN' },
      { name: 'SEMBAKO' },
    ]);

    expect(result.totalRows).toBe(4);
    expect(result.newCategories).toEqual(['MINUMAN DINGIN', 'ALAT TULIS']);
    expect(result.duplicateCategories).toEqual(['ATK/BOLPOIN', 'ATK/BOLPOIN']);
  });
});
