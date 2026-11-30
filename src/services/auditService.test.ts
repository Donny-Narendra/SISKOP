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
import { supabase } from '../lib/supabaseClient';

vi.mock('../lib/supabaseClient', () => ({
  supabase: {
    from: vi.fn(),
    rpc: vi.fn(),
  },
}));

describe('auditService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAuditLoggingCache();
  });

  it('should insert audit log with mandatory table_name, action, and record_id non-null', async () => {
    const mockInsert = vi.fn().mockResolvedValue({ data: [{ id: 'audit-1' }], error: null });
    (supabase.from as any).mockReturnValue({ insert: mockInsert });

    const payload = {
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
    };

    const res = await insertAuditLog(payload);

    expect(supabase.from).toHaveBeenCalledWith('audit_logs');
    expect(mockInsert).toHaveBeenCalledWith({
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
    expect(res).toEqual({ data: [{ id: 'audit-1' }], error: null });
  });

  it('should fallback table_name and action to purchases and UPDATE when empty', async () => {
    const mockInsert = vi.fn().mockResolvedValue({ data: null, error: null });
    (supabase.from as any).mockReturnValue({ insert: mockInsert });

    await insertAuditLog({
      table_name: '',
      action: '',
      record_id: 'purchase-999',
    });

    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        table_name: 'purchases',
        action: 'UPDATE',
        record_id: 'purchase-999',
        entity_name: 'purchases',
        entity_id: 'purchase-999',
      })
    );
  });

  it('isAuditLoggingEnabled returns false when koperasi_profile.audit_logging_enabled is false and caches result', async () => {
    const mockMaybeSingle = vi.fn().mockResolvedValue({
      data: { audit_logging_enabled: false },
      error: null,
    });
    const mockEq = vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEq });
    (supabase.from as any).mockReturnValue({ select: mockSelect });

    const first = await isAuditLoggingEnabled();
    const second = await isAuditLoggingEnabled();

    expect(first).toBe(false);
    expect(second).toBe(false);
    expect(supabase.from).toHaveBeenCalledTimes(1);
    expect(supabase.from).toHaveBeenCalledWith('koperasi_profile');
  });

  it('insertAuditLog skips normal audit writes when suspended, but allows audit_logs CLEAR', async () => {
    const mockAuditInsert = vi.fn().mockResolvedValue({ data: [{ id: 'meta-1' }], error: null });
    const mockMaybeSingle = vi.fn().mockResolvedValue({
      data: { audit_logging_enabled: false },
      error: null,
    });
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'koperasi_profile') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({ maybeSingle: mockMaybeSingle }),
          }),
        };
      }
      return { insert: mockAuditInsert };
    });

    const skippedRes = await insertAuditLog({
      table_name: 'loans',
      action: 'INSERT',
      record_id: 'loan-1',
    });

    expect(skippedRes).toEqual({ data: null, error: null });
    expect(mockAuditInsert).not.toHaveBeenCalled();

    const metaRes = await insertAuditLog({
      table_name: 'audit_logs',
      action: 'CLEAR',
      record_id: 'ALL',
    });

    expect(metaRes).toEqual({ data: [{ id: 'meta-1' }], error: null });
    expect(mockAuditInsert).toHaveBeenCalledTimes(1);
  });

  it('fetchAllAuditLogsForExport paginates in 1000-row batches beyond 1000 rows', async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({
      id: `log-${i + 1}`,
      table_name: 'deposit_transactions',
      action: 'INSERT',
      record_id: `rec-${i + 1}`,
      entity_name: 'deposit_transactions',
      entity_id: null,
      old_data: null,
      new_data: { idx: i + 1 },
      performed_by: 'admin-1',
      performer_name: 'Admin',
      notes: 'Batch 1',
      created_at: '2026-11-30T10:00:00.000Z',
    }));
    const page2 = Array.from({ length: 250 }, (_, i) => ({
      id: `log-${1001 + i}`,
      table_name: 'loans',
      action: 'UPDATE',
      record_id: `rec-${1001 + i}`,
      entity_name: 'loans',
      entity_id: null,
      old_data: null,
      new_data: { idx: 1001 + i },
      performed_by: 'admin-1',
      performer_name: 'Admin',
      notes: 'Batch 2',
      created_at: '2026-11-30T09:00:00.000Z',
    }));

    const mockRange = vi
      .fn()
      .mockResolvedValueOnce({ data: page1, error: null })
      .mockResolvedValueOnce({ data: page2, error: null });

    const chain = {
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: mockRange,
    };
    (supabase.from as any).mockReturnValue(chain);

    const progressUpdates: number[] = [];
    const rows = await fetchAllAuditLogsForExport((loaded) => progressUpdates.push(loaded));

    expect(rows).toHaveLength(1250);
    expect(mockRange).toHaveBeenNthCalledWith(1, 0, 999);
    expect(mockRange).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(progressUpdates).toEqual([1000, 1250]);
  });

  it('toggleAuditLogging updates koperasi_profile and updates cache', async () => {
    const mockSingle = vi.fn().mockResolvedValue({
      data: { audit_logging_enabled: false },
      error: null,
    });
    const chain = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      single: mockSingle,
    };
    (supabase.from as any).mockReturnValue(chain);

    const res = await toggleAuditLogging(false);
    expect(res).toEqual({ enabled: false });
    expect(await isAuditLoggingEnabled()).toBe(false);
  });

  it('clearAllAuditLogs validates confirmation phrase and invokes RPC', async () => {
    await expect(clearAllAuditLogs('SALAH', 'user-1')).rejects.toThrow(
      `Ketik tepat: ${CLEAR_AUDIT_CONFIRMATION_PHRASE}`
    );

    (supabase.rpc as any).mockResolvedValue({
      data: { success: true, deleted_count: 500, remaining_count: 1 },
      error: null,
    });

    const res = await clearAllAuditLogs('HAPUS AUDIT', 'user-1', 'Admin Koperasi');
    expect(supabase.rpc).toHaveBeenCalledWith('clear_all_audit_logs', {
      p_performed_by: 'user-1',
      p_performer_name: 'Admin Koperasi',
    });
    expect(res).toEqual({ success: true, deletedCount: 500, remainingCount: 1 });
  });

  it('getAuditLogsOverview returns status, row count, and date bounds', async () => {
    (supabase.from as any).mockImplementation((table: string) => {
      if (table === 'koperasi_profile') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { audit_logging_enabled: false },
                error: null,
              }),
            }),
          }),
        };
      }
      return {
        select: vi.fn((_cols: string, opts?: any) => {
          if (opts?.head) {
            return Promise.resolve({ count: 1450, error: null });
          }
          return {
            order: vi.fn((_col: string, orderOpts: { ascending: boolean }) => ({
              limit: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    created_at: orderOpts.ascending
                      ? '2026-01-01T00:00:00.000Z'
                      : '2026-11-30T12:00:00.000Z',
                  },
                  error: null,
                }),
              }),
            })),
          };
        }),
      };
    });

    const overview = await getAuditLogsOverview();
    expect(overview).toEqual({
      enabled: false,
      totalRows: 1450,
      oldestDate: '2026-01-01T00:00:00.000Z',
      newestDate: '2026-11-30T12:00:00.000Z',
      schemaMigrated: true,
    });
  });
});
