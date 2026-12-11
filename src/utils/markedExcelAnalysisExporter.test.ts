import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ExcelJS from 'exceljs';
import {
  exportMarkedImportAnalysisExcel,
  type MarkedExcelColumnDef,
  type MarkedImportRow,
} from './markedExcelAnalysisExporter';

interface SampleRow extends Record<string, unknown> {
  sku: string;
  notaNo: string;
  nama: string;
  qty: number;
}

describe('markedExcelAnalysisExporter', () => {
  const fetchSpy = vi.fn();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sampleColumns: Array<MarkedExcelColumnDef<SampleRow>> = [
    { key: 'sku', header: 'sku', width: 20, isText: true },
    { key: 'notaNo', header: 'no. nota', width: 22, isText: true },
    { key: 'nama', header: 'name', width: 28 },
    { key: 'qty', header: 'Sale Quantity', width: 14, numFmt: '#,##0' },
  ];

  it('exports 2 sheets with exact colors, frozen header, autoFilter, @ text formatting, and 0 network queries', async () => {
    const rows: Array<MarkedImportRow<SampleRow>> = [
      {
        excelRowNumber: 2,
        data: { sku: '00123', notaNo: '000456', nama: 'Beras 5Kg', qty: 2 },
        status: 'VALID',
        reasonCode: 'OK',
        reasonLabel: 'Siap diimpor',
      },
      {
        excelRowNumber: 3,
        data: { sku: '', notaNo: 'INV-002', nama: '', qty: 0 },
        status: 'SKIPPED',
        reasonCode: 'MISSING_NAME_AND_SKU',
        reasonLabel: 'SKU dan nama produk kosong',
      },
      {
        excelRowNumber: 4,
        data: { sku: '00789', notaNo: 'INV-003', nama: 'Gula Pasir', qty: 3 },
        status: 'MERGED_DUPLICATE',
        reasonCode: 'DUPLICATE_IN_FILE',
        reasonLabel: 'Digabung dengan item sama pada nota INV-003',
      },
      {
        excelRowNumber: 5,
        data: { sku: '00999', notaNo: 'INV-000', nama: 'Minyak Goreng', qty: 1 },
        status: 'ALREADY_IMPORTED',
        reasonCode: 'INVOICE_EXISTS_IN_DB',
        reasonLabel: 'No. nota sudah tercatat di database',
      },
    ];

    const wb = await exportMarkedImportAnalysisExcel({
      fileName: 'analisa_penjualan.xlsx',
      columns: sampleColumns,
      rows,
      autoSave: false,
    });

    // Zero D1 / API network queries
    expect(fetchSpy).not.toHaveBeenCalled();

    // Two worksheets with expected names
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Semua_Baris_Bertanda',
      'Khusus_Baris_Bermasalah',
    ]);

    const sheetAll = wb.getWorksheet('Semua_Baris_Bertanda')!;
    const sheetProblem = wb.getWorksheet('Khusus_Baris_Bermasalah')!;

    // Frozen header & autoFilter spanning all 7 columns (Baris_Excel + 4 cols + Status_Import + Alasan_Analisa)
    const totalCols = 7;
    for (const ws of [sheetAll, sheetProblem]) {
      expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect(ws.autoFilter).toEqual({
        from: { row: 1, column: 1 },
        to: { row: 1, column: totalCols },
      });

      const headerRow = ws.getRow(1);
      expect(headerRow.getCell(1).value).toBe('Baris_Excel');
      expect(headerRow.getCell(2).value).toBe('sku');
      expect(headerRow.getCell(3).value).toBe('no. nota');
      expect(headerRow.getCell(4).value).toBe('name');
      expect(headerRow.getCell(5).value).toBe('Sale Quantity');
      expect(headerRow.getCell(6).value).toBe('Status_Import');
      expect(headerRow.getCell(7).value).toBe('Alasan_Analisa');
    }

    // Sheet 1 has header + all 4 rows; Sheet 2 has header + 3 non-VALID rows
    expect(sheetAll.rowCount).toBe(5);
    expect(sheetProblem.rowCount).toBe(4);

    // Text columns preserve '@' numFmt & leading zeros
    expect(sheetAll.getColumn(2).numFmt).toBe('@');
    expect(sheetAll.getColumn(3).numFmt).toBe('@');

    // Row 2: VALID (no fill highlight, SIAP IMPOR, leading zeros preserved)
    const validRow = sheetAll.getRow(2);
    expect(validRow.getCell(1).value).toBe(2);
    expect(validRow.getCell(2).value).toBe('00123');
    expect(validRow.getCell(2).numFmt).toBe('@');
    expect(validRow.getCell(3).value).toBe('000456');
    expect(validRow.getCell(3).numFmt).toBe('@');
    expect(validRow.getCell(6).value).toBe('SIAP IMPOR');
    expect(validRow.getCell(1).fill).toBeUndefined();

    // Row 3: SKIPPED (#FEE2E2 / #991B1B)
    const skippedRow = sheetAll.getRow(3);
    expect(skippedRow.getCell(6).value).toBe('DILEWATI');
    expect(skippedRow.getCell(2).fill).toMatchObject({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEE2E2' },
    });
    expect(skippedRow.getCell(2).font).toMatchObject({
      color: { argb: 'FF991B1B' },
    });

    // Row 4: MERGED_DUPLICATE (#FEF3C7 / #92400E)
    const mergedRow = sheetAll.getRow(4);
    expect(mergedRow.getCell(6).value).toBe('DUPLIKAT / DIGABUNG');
    expect(mergedRow.getCell(6).fill).toMatchObject({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    });
    expect(mergedRow.getCell(6).font).toMatchObject({
      color: { argb: 'FF92400E' },
    });

    // Row 5: ALREADY_IMPORTED (#FEF3C7 / #92400E)
    const existingRow = sheetAll.getRow(5);
    expect(existingRow.getCell(6).value).toBe('SUDAH DIIMPOR');
    expect(existingRow.getCell(7).fill).toMatchObject({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    });
    expect(existingRow.getCell(7).font).toMatchObject({
      color: { argb: 'FF92400E' },
    });

    // Verify Sheet 2 contains only problem rows in order
    expect(sheetProblem.getRow(2).getCell(1).value).toBe(3);
    expect(sheetProblem.getRow(3).getCell(1).value).toBe(4);
    expect(sheetProblem.getRow(4).getCell(1).value).toBe(5);

    // Round-trip XLSX buffer check to ensure leading zeros and styles survive serialization
    const buf = await wb.xlsx.writeBuffer();
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(buf as ArrayBuffer);
    const reloadedAll = reloaded.getWorksheet('Semua_Baris_Bertanda')!;
    expect(reloadedAll.getRow(2).getCell(2).value).toBe('00123');
    expect(reloadedAll.getRow(2).getCell(3).value).toBe('000456');
  });

  it('renders a clean empty-state notice row in Sheet 2 when there are 0 problem rows', async () => {
    const rows: Array<MarkedImportRow<SampleRow>> = [
      {
        excelRowNumber: 2,
        data: { sku: '00123', notaNo: 'INV-100', nama: 'Produk Bagus', qty: 1 },
        status: 'VALID',
        reasonLabel: 'Siap diimpor',
      },
    ];

    const wb = await exportMarkedImportAnalysisExcel({
      fileName: 'analisa_bersih',
      columns: sampleColumns,
      rows,
      autoSave: false,
    });

    expect(fetchSpy).not.toHaveBeenCalled();

    const sheetProblem = wb.getWorksheet('Khusus_Baris_Bermasalah')!;
    expect(sheetProblem.rowCount).toBe(2);
    expect(sheetProblem.getRow(2).getCell(1).value).toBe('-');
    expect(sheetProblem.getRow(2).getCell(6).value).toBe('BERSIH');
    expect(sheetProblem.getRow(2).getCell(7).value).toBe('Tidak ada baris bermasalah');
  });
});
