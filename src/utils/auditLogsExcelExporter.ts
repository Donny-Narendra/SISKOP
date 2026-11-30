import type ExcelJSType from 'exceljs';
import type { AuditLogRecord } from '../services/auditService';

export const AUDIT_LOG_EXCEL_HEADERS = [
  'No',
  'Waktu (WIB)',
  'Tabel / Entitas',
  'Aksi',
  'ID Record',
  'Pelaksana (User ID / Nama)',
  'Catatan / Alasan',
  'Data Lama (JSON)',
  'Data Baru (JSON)',
] as const;

const MAX_EXCEL_CELL_LENGTH = 32000;

const HEADER_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF0F172A' },
};

const ZEBRA_ROW_FILL: ExcelJSType.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFF8FAFC' },
};

const HEADER_BORDER: Partial<ExcelJSType.Borders> = {
  top: { style: 'thin', color: { argb: 'FF334155' } },
  left: { style: 'thin', color: { argb: 'FF334155' } },
  bottom: { style: 'thin', color: { argb: 'FF334155' } },
  right: { style: 'thin', color: { argb: 'FF334155' } },
};

const DATA_BORDER: Partial<ExcelJSType.Borders> = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
};

/**
 * Memformat timestamp ISO ke format DD/MM/YYYY HH:mm:ss WIB (Asia/Jakarta).
 */
export function formatAuditTimestampWib(iso: string | null | undefined): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return String(iso);
  }

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';

  return `${getPart('day')}/${getPart('month')}/${getPart('year')} ${getPart('hour')}:${getPart('minute')}:${getPart('second')} WIB`;
}

/**
 * Mengubah objek JSONB menjadi string rapi dan aman terhadap batas panjang sel Excel (32.767 karakter).
 */
export function stringifyAuditJson(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '-';
  }

  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }

  if (text.length > MAX_EXCEL_CELL_LENGTH) {
    return `${text.slice(0, MAX_EXCEL_CELL_LENGTH - 18)}... [TRUNCATED]`;
  }
  return text;
}

function formatPerformerLabel(row: AuditLogRecord): string {
  const name = (row.performer_name || '').trim();
  const uid = (row.performed_by || '').trim();
  if (name && uid) return `${name} (${uid})`;
  if (name) return name;
  if (uid) return uid;
  return 'Sistem / Otomatis';
}

function formatEntityLabel(row: AuditLogRecord): string {
  const table = (row.table_name || '').trim();
  const entity = (row.entity_name || '').trim();
  if (table && entity && table !== entity) {
    return `${table} (${entity})`;
  }
  return table || entity || '-';
}

function getExportDateSuffix(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const getPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${getPart('year')}-${getPart('month')}-${getPart('day')}`;
}

function buildRowValues(row: AuditLogRecord, index: number): (string | number)[] {
  return [
    index + 1,
    formatAuditTimestampWib(row.created_at),
    formatEntityLabel(row),
    row.action || '-',
    row.record_id || row.entity_id || '-',
    formatPerformerLabel(row),
    row.notes || '-',
    stringifyAuditJson(row.old_data),
    stringifyAuditJson(row.new_data),
  ];
}

/**
 * Membangun workbook Excel (.xlsx) berisi seluruh rekaman audit_logs menggunakan ExcelJS.
 */
export async function buildAuditLogsWorkbook(
  rows: AuditLogRecord[]
): Promise<ExcelJSType.Workbook> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SIMKOP Primkoppol';
  wb.created = new Date();

  const sheet = wb.addWorksheet('Audit Logs', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });

  // Baris 1-2: Judul & Metadata Ekspor
  sheet.mergeCells('A1:I1');
  const titleCell = sheet.getCell('A1');
  titleCell.value = 'RIWAYAT AUDIT LOGS SISTEM SIMKOP';
  titleCell.font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(1).height = 24;

  sheet.mergeCells('A2:I2');
  const metaCell = sheet.getCell('A2');
  metaCell.value = `Diekspor pada: ${formatAuditTimestampWib(new Date().toISOString())} | Total Baris: ${rows.length.toLocaleString('id-ID')}`;
  metaCell.font = { name: 'Calibri', size: 10, italic: true, color: { argb: 'FF475569' } };
  metaCell.alignment = { vertical: 'middle', horizontal: 'left' };
  sheet.getRow(2).height = 18;

  // Baris 3: Spasi
  sheet.getRow(3).height = 8;

  // Baris 4: Header Tabel
  const headerRow = sheet.getRow(4);
  headerRow.values = [...AUDIT_LOG_EXCEL_HEADERS];
  headerRow.height = 26;
  headerRow.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  for (let col = 1; col <= AUDIT_LOG_EXCEL_HEADERS.length; col++) {
    const cell = headerRow.getCell(col);
    cell.fill = HEADER_FILL;
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = HEADER_BORDER;
  }

  sheet.autoFilter = {
    from: { row: 4, column: 1 },
    to: { row: 4, column: AUDIT_LOG_EXCEL_HEADERS.length },
  };

  // Lebar kolom
  sheet.columns = [
    { width: 7 },   // No
    { width: 24 },  // Waktu (WIB)
    { width: 24 },  // Tabel / Entitas
    { width: 20 },  // Aksi
    { width: 28 },  // ID Record
    { width: 32 },  // Pelaksana
    { width: 40 },  // Catatan / Alasan
    { width: 48 },  // Data Lama (JSON)
    { width: 48 },  // Data Baru (JSON)
  ];

  // Isi baris data
  rows.forEach((row, index) => {
    const excelRow = sheet.addRow(buildRowValues(row, index));
    excelRow.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
    excelRow.alignment = { vertical: 'top', wrapText: true };

    for (let col = 1; col <= AUDIT_LOG_EXCEL_HEADERS.length; col++) {
      const cell = excelRow.getCell(col);
      cell.border = DATA_BORDER;
      if (index % 2 === 1) {
        cell.fill = ZEBRA_ROW_FILL;
      }
      if (col === 1 || col === 4) {
        cell.alignment = { horizontal: 'center', vertical: 'top', wrapText: true };
      }
    }
  });

  return wb;
}

/**
 * Mengekspor daftar audit_logs ke file Excel (.xlsx) dan memicu unduhan di browser.
 */
export async function exportAuditLogsToExcel(
  rows: AuditLogRecord[],
  options: { autoSave?: boolean } = {}
): Promise<{ filename: string; rowCount: number }> {
  const filename = `Audit-Logs-SIMKOP-${getExportDateSuffix()}.xlsx`;
  const wb = await buildAuditLogsWorkbook(rows);

  if (options.autoSave !== false && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return { filename, rowCount: rows.length };
}

function escapeCsvField(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Mengekspor daftar audit_logs ke file CSV (UTF-8 BOM) dan memicu unduhan di browser.
 */
export function exportAuditLogsToCsv(
  rows: AuditLogRecord[],
  options: { autoSave?: boolean } = {}
): { filename: string; rowCount: number; csvContent: string } {
  const filename = `Audit-Logs-SIMKOP-${getExportDateSuffix()}.csv`;
  const headerLine = AUDIT_LOG_EXCEL_HEADERS.map(escapeCsvField).join(',');
  const dataLines = rows.map((row, idx) =>
    buildRowValues(row, idx).map(escapeCsvField).join(',')
  );
  const csvContent = `\uFEFF${[headerLine, ...dataLines].join('\r\n')}`;

  if (options.autoSave !== false && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return { filename, rowCount: rows.length, csvContent };
}
