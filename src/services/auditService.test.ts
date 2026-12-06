import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  insertAuditLog,
  isAuditLoggingEnabled,
  clearAuditLoggingCache,
  fetchAllAuditLogsForExport,
  toggleAuditLogging,
  clearAllAuditLogs,
  getAuditLogsOverview,
  CLEAR_AUDIT_CONFIRMATION_PHRASE,
} from './auditService';
import { apiFetch } from '../lib/apiClient';

vi.mock('../lib/apiClient', () => ({
  apiFetch: vi.fn(),
}));

describe('auditService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAuditLoggingCache();
  });

  it('insertAuditLog acts as backward-compatible server-side stub returning null error', async () => {
    const res = await insertAuditLog({
      table_name: 'purchases',
      action: 'UPDATE',
      record_id: 'purchase-123',
      old_data: { noFaktur: 'INV-001' },
      new_data: { noFaktur: 'INV-001-REV' },
      performed_by: 'user-uuid-1',
      performer_name: 'Budi Santoso',
      notes: 'Koreksi faktur pembelian',
      entity_name: 'purchases',
      entity_id: 'purchase-123',
    });

    expect(apiFetch).not.toHaveBeenCalled();
    expect(res).toEqual({ data: null, error: null });
  });

  it('isAuditLoggingEnabled reads /api/settings, caches result, and respects forceRefresh', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce({ settings: { audit_logging_enabled: 0 } })
      .mockResolvedValueOnce({ settings: { audit_logging_enabled: 1 } });

    const first = await isAuditLoggingEnabled();
    const second = await isAuditLoggingEnabled();

    expect(first).toBe(false);
    expect(second).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/settings', { method: 'GET' });

    const refreshed = await isAuditLoggingEnabled(true);
    expect(refreshed).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('isAuditLoggingEnabled defaults to true when field is missing or request fails', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ settings: {} });
    expect(await isAuditLoggingEnabled()).toBe(true);

    clearAuditLoggingCache();
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Network error'));
    expect(await isAuditLoggingEnabled()).toBe(true);
  });

  it('fetchAllAuditLogsForExport calls /api/audit-logs?export=true, parses JSON payloads, and reports progress', async () => {
    const rows = Array.from({ length: 1250 }, (_, i) => ({
      id: `log-${i + 1}`,
      table_name: i < 1000 ? 'deposit_transactions' : 'loans',
      action: i < 1000 ? 'INSERT' : 'UPDATE',
      record_id: `rec-${i + 1}`,
      entity_name: null,
      entity_id: null,
      old_data: i === 0 ? '{"amount":1000}' : null,
      new_data: JSON.stringify({ idx: i + 1 }),
      user_id: 'admin-1',
      user_email: 'admin@koperasi.local',
      performer_name: null,
      notes: i < 1000 ? 'Batch 1' : 'Batch 2',
      created_at: '2026-11-30T10:00:00.000Z',
    }));

    vi.mocked(apiFetch).mockResolvedValueOnce({ logs: rows, total: rows.length });

    const progressUpdates: number[] = [];
    const result = await fetchAllAuditLogsForExport((loaded) => progressUpdates.push(loaded));

    expect(apiFetch).toHaveBeenCalledWith('/api/audit-logs?export=true', { method: 'GET' });
    expect(result).toHaveLength(1250);
    expect(result[0]).toMatchObject({
      id: 'log-1',
      entity_name: 'deposit_transactions',
      entity_id: 'rec-1',
      old_data: { amount: 1000 },
      new_data: { idx: 1 },
      performed_by: 'admin-1',
      performer_name: 'admin@koperasi.local',
    });
    expect(progressUpdates).toEqual([1250]);
  });

  it('toggleAuditLogging sends PUT /api/settings and updates in-memory cache', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      settings: { audit_logging_enabled: 0 },
    });

    const res = await toggleAuditLogging(false);

    expect(apiFetch).toHaveBeenCalledWith('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ audit_logging_enabled: 0 }),
    });
    expect(res).toEqual({ enabled: false });
    expect(await isAuditLoggingEnabled()).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('clearAllAuditLogs validates confirmation phrase and invokes DELETE /api/audit-logs', async () => {
    await expect(clearAllAuditLogs('SALAH', 'user-1')).rejects.toThrow(
      `Ketik tepat: ${CLEAR_AUDIT_CONFIRMATION_PHRASE}`
    );
    expect(apiFetch).not.toHaveBeenCalled();

    vi.mocked(apiFetch).mockResolvedValueOnce({
      success: true,
      deletedCount: 500,
      remainingCount: 1,
    });

    const res = await clearAllAuditLogs('  HAPUS AUDIT  ', 'user-1', 'Admin Koperasi');
    expect(apiFetch).toHaveBeenCalledWith('/api/audit-logs', { method: 'DELETE' });
    expect(res).toEqual({ success: true, deletedCount: 500, remainingCount: 1 });
  });

  it('getAuditLogsOverview calls /api/audit-logs?mode=overview and caches enabled state', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({
      audit_logging_enabled: 0,
      totalRows: 1450,
      oldestDate: '2026-01-01T00:00:00.000Z',
      newestDate: '2026-11-30T12:00:00.000Z',
    });

    const overview = await getAuditLogsOverview();

    expect(apiFetch).toHaveBeenCalledWith('/api/audit-logs?mode=overview', { method: 'GET' });
    expect(overview).toEqual({
      enabled: false,
      totalRows: 1450,
      oldestDate: '2026-01-01T00:00:00.000Z',
      newestDate: '2026-11-30T12:00:00.000Z',
      schemaMigrated: true,
    });
    expect(await isAuditLoggingEnabled()).toBe(false);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
