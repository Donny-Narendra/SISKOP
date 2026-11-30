import { describe, it, expect } from 'vitest';
import {
  AUDIT_LOG_EXCEL_HEADERS,
  buildAuditLogsWorkbook,
  exportAuditLogsToCsv,
  formatAuditTimestampWib,
  stringifyAuditJson,
} from './auditLogsExcelExporter';
import type { AuditLogRecord } from '../services/auditService';

const SAMPLE_LOGS: AuditLogRecord[] = [
  {
    id: 'audit-1',
    table_name: 'deposit_transactions',
    action: 'INSERT',
    record_id: 'tx-100',
    entity_name: 'deposit_transactions',
    entity_id: 'md-1',
    old_data: null,
    new_data: { amount: 150000, note: 'Simpanan Wajib' },
    performed_by: 'user-1',
    performer_name: 'Admin Utama',
    notes: 'Setoran bulanan',
    created_at: '2026-11-30T08:15:30.000Z',
  },
  {
    id: 'audit-2',
    table_name: 'loans',
    action: 'UPDATE',
    record_id: 'loan-200',
    entity_name: 'member_loans',
    entity_id: 'loan-200',
    old_data: { status: 'pending' },
    new_data: { status: 'active' },
    performed_by: null,
    performer_name: null,
    notes: 'Disetujui dengan, koma dan "kutip"',
    created_at: '2026-11-30T09:00:00.000Z',
  },
];

describe('auditLogsExcelExporter', () => {
  it('formats ISO timestamps into WIB (Asia/Jakarta)', () => {
    expect(formatAuditTimestampWib('2026-11-30T08:15:30.000Z')).toBe('30/11/2026 15:15:30 WIB');
    expect(formatAuditTimestampWib(null)).toBe('-');
  });

  it('stringifies JSON safely and truncates oversized payloads', () => {
    expect(stringifyAuditJson(null)).toBe('-');
    expect(stringifyAuditJson({ a: 1 })).toBe('{"a":1}');

    const oversized = { text: 'x'.repeat(35000) };
    const result = stringifyAuditJson(oversized);
    expect(result.length).toBeLessThanOrEqual(32000);
    expect(result.endsWith('... [TRUNCATED]')).toBe(true);
  });

  it('builds ExcelJS workbook with expected headers and formatted rows', async () => {
    const wb = await buildAuditLogsWorkbook(SAMPLE_LOGS);
    const sheet = wb.getWorksheet('Audit Logs');
    expect(sheet).toBeDefined();

    const headerValues = sheet!.getRow(4).values as any[];
    expect(headerValues.slice(1)).toEqual([...AUDIT_LOG_EXCEL_HEADERS]);

    const row1 = sheet!.getRow(5).values as any[];
    expect(row1[1]).toBe(1);
    expect(row1[2]).toBe('30/11/2026 15:15:30 WIB');
    expect(row1[3]).toBe('deposit_transactions');
    expect(row1[4]).toBe('INSERT');
    expect(row1[5]).toBe('tx-100');
    expect(row1[6]).toBe('Admin Utama (user-1)');
    expect(row1[7]).toBe('Setoran bulanan');
    expect(row1[8]).toBe('-');
    expect(row1[9]).toBe('{"amount":150000,"note":"Simpanan Wajib"}');

    const row2 = sheet!.getRow(6).values as any[];
    expect(row2[3]).toBe('loans (member_loans)');
    expect(row2[6]).toBe('Sistem / Otomatis');
  });

  it('exports CSV with UTF-8 BOM and proper RFC4180 escaping', () => {
    const res = exportAuditLogsToCsv(SAMPLE_LOGS, { autoSave: false });
    expect(res.filename).toMatch(/^Audit-Logs-SIMKOP-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(res.rowCount).toBe(2);
    expect(res.csvContent.startsWith('\uFEFFNo,Waktu (WIB),Tabel / Entitas')).toBe(true);
    expect(res.csvContent).toContain('"Disetujui dengan, koma dan ""kutip"""');
  });
});
