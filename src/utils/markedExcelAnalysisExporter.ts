import type ExcelJSType from 'exceljs';

export type MarkedImportRowStatus =
  | 'VALID'
  | 'SKIPPED'
  | 'MERGED_DUPLICATE'
  | 'ALREADY_IMPORTED';

export interface MarkedExcelColumnDef<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  key: Extract<keyof T, string> | string;
  header: string;
  width?: number;
  isText?: boolean;
  numFmt?: string;
}

export interface MarkedImportRow<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  excelRowNumber: number;
  data: T;
  status: MarkedImportRowStatus;
  statusLabel?: string;
  reasonCode?: string;
  reasonLabel: string;
}

export interface ExportMarkedImportAnalysisOptions<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  fileName: string;
  columns: Array<MarkedExcelColumnDef<T>>;
  rows: Array<MarkedImportRow<T>>;
  sheet1Name?: string;
  sheet2Name?: string;
  autoSave?: boolean;
}

const DEFAULT_STATUS_LABELS: Record<MarkedImportRowStatus, string> = {
  VALID: 'SIAP IMPOR',
  SKIPPED: 'DILEWATI',
  MERGED_DUPLICATE: 'DUPLIKAT / DIGABUNG',
  ALREADY_IMPORTED: 'SUDAH DIIMPOR',
};

interface RowVisualStyle {
  fill: ExcelJSType.Fill;
  font: Partial<ExcelJSType.Font>;
}

const STATUS_ROW_STYLES: Partial<Record<MarkedImportRowStatus, RowVisualStyle>> = {
  SKIPPED: {
    fill: {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEE2E2' },
    },
    font: {
      color: { argb: 'FF991B1B' },
    },
  },
  MERGED_DUPLICATE: {
    fill: {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    },
    font: {
      color: { argb: 'FF92400E' },
    },
  },
  ALREADY_IMPORTED: {
    fill: {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFFEF3C7' },
    },
    font: {
      color: { argb: 'FF92400E' },
    },
  },
};

function sanitizeWorksheetName(name: string, fallback: string): string {
  const cleaned = String(name || '')
    .replace(/[\\/*?:[\]]/g, '_')
    .trim()
    .slice(0, 31);
  return cleaned || fallback;
}

function formatCellValue<T extends Record<string, unknown>>(
  value: unknown,
  col: MarkedExcelColumnDef<T>
): ExcelJSType.CellValue {
  if (value === null || value === undefined) {
    return '';
  }
  if (col.isText) {
    return String(value);
  }
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  return String(value);
}

function populateMarkedSheet<T extends Record<string, unknown>>(
  wb: ExcelJSType.Workbook,
  sheetName: string,
  sheetRows: Array<MarkedImportRow<T>>,
  columns: Array<MarkedExcelColumnDef<T>>,
  isProblemSheet: boolean
): void {
  const sheet = wb.addWorksheet(sheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  const totalCols = 1 + columns.length + 2;

  sheet.columns = [
    { header: 'Baris_Excel', key: '__excelRowNumber', width: 12 },
    ...columns.map((col, idx) => ({
      header: col.header,
      key: `__col_${idx}`,
      width: col.width ?? Math.max(14, Math.min(40, col.header.length + 6)),
      ...(col.isText
        ? { style: { numFmt: '@' } }
        : col.numFmt
          ? { style: { numFmt: col.numFmt } }
          : {}),
    })),
    { header: 'Status_Import', key: '__statusImport', width: 22 },
    { header: 'Alasan_Analisa', key: '__alasanAnalisa', width: 45 },
  ];

  // Ensure column-level numFmt is explicitly set for text & custom numeric columns
  columns.forEach((col, idx) => {
    const excelCol = sheet.getColumn(idx + 2);
    if (col.isText) {
      excelCol.numFmt = '@';
    } else if (col.numFmt) {
      excelCol.numFmt = col.numFmt;
    }
  });

  // Style frozen header row
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  for (let c = 1; c <= totalCols; c += 1) {
    const cell = headerRow.getCell(c);
    cell.font = { bold: true };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
  }

  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: totalCols },
  };

  if (isProblemSheet && sheetRows.length === 0) {
    const emptyNoticeValues: ExcelJSType.CellValue[] = [
      '-',
      ...columns.map(() => ''),
      'BERSIH',
      'Tidak ada baris bermasalah',
    ];
    sheet.addRow(emptyNoticeValues);
    return;
  }

  for (const item of sheetRows) {
    const resolvedStatusLabel =
      item.statusLabel ?? DEFAULT_STATUS_LABELS[item.status];
    const rowValues: ExcelJSType.CellValue[] = [
      item.excelRowNumber,
      ...columns.map((col) => formatCellValue(item.data?.[col.key], col)),
      resolvedStatusLabel,
      item.reasonLabel ?? '',
    ];

    const addedRow = sheet.addRow(rowValues);

    // Explicitly stamp '@' or numFmt on data cells so leading zeros are never stripped
    columns.forEach((col, idx) => {
      const cell = addedRow.getCell(idx + 2);
      if (col.isText) {
        cell.numFmt = '@';
      } else if (col.numFmt) {
        cell.numFmt = col.numFmt;
      }
    });

    const rowStyle = STATUS_ROW_STYLES[item.status];
    if (rowStyle) {
      for (let c = 1; c <= totalCols; c += 1) {
        const cell = addedRow.getCell(c);
        cell.fill = rowStyle.fill;
        cell.font = { ...cell.font, ...rowStyle.font };
      }
    }
  }
}

/**
 * Mengekspor hasil analisa pra-impor dalam format Excel 2-sheet bertanda warna
 * 100% di sisi klien (0 query D1 / API) menggunakan dynamic import('exceljs').
 */
export async function exportMarkedImportAnalysisExcel<
  T extends Record<string, unknown> = Record<string, unknown>,
>(options: ExportMarkedImportAnalysisOptions<T>): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb: ExcelJSType.Workbook = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Enterprise';
  wb.created = new Date();

  const sheet1Name = sanitizeWorksheetName(
    options.sheet1Name ?? 'Semua_Baris_Bertanda',
    'Semua_Baris_Bertanda'
  );
  let sheet2Name = sanitizeWorksheetName(
    options.sheet2Name ?? 'Khusus_Baris_Bermasalah',
    'Khusus_Baris_Bermasalah'
  );
  if (sheet2Name === sheet1Name) {
    sheet2Name = sanitizeWorksheetName(
      `${sheet2Name}_2`,
      'Khusus_Baris_Bermasalah'
    );
  }

  const problemRows = options.rows.filter((row) => row.status !== 'VALID');

  populateMarkedSheet(wb, sheet1Name, options.rows, options.columns, false);
  populateMarkedSheet(wb, sheet2Name, problemRows, options.columns, true);

  if (options.autoSave !== false && typeof document !== 'undefined') {
    const normalizedFileName = options.fileName.toLowerCase().endsWith('.xlsx')
      ? options.fileName
      : `${options.fileName}.xlsx`;
    const buf = await wb.xlsx.writeBuffer();
    const blob = new Blob([buf], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = normalizedFileName;
    document.body?.appendChild?.(a);
    a.click();
    document.body?.removeChild?.(a);
    URL.revokeObjectURL(url);
  }

  return wb;
}
