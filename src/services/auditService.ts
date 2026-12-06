import { apiFetch } from '../lib/apiClient';
import { clearProfileCache } from './settingsService';

export const CLEAR_AUDIT_CONFIRMATION_PHRASE = 'HAPUS AUDIT' as const;

const AUDIT_STATUS_CACHE_TTL_MS = 5000;

let cachedAuditLoggingEnabled: { value: boolean; fetchedAt: number } | null = null;

export interface AuditLogInsertPayload {
  table_name: string;
  action: string;
  record_id: string;
  old_data?: any;
  new_data?: any;
  performed_by?: string | null;
  performer_name?: string | null;
  notes?: string | null;
  entity_name?: string;
  entity_id?: string;
}

export interface AuditLogRecord {
  id: string;
  table_name: string;
  action: string;
  record_id: string | null;
  entity_name: string | null;
  entity_id: string | null;
  old_data: unknown;
  new_data: unknown;
  performed_by: string | null;
  performer_name: string | null;
  notes: string | null;
  created_at: string;
}

export interface AuditLogsOverview {
  enabled: boolean;
  totalRows: number;
  oldestDate: string | null;
  newestDate: string | null;
  schemaMigrated: boolean;
}

export interface ClearAuditLogsResult {
  success: boolean;
  deletedCount: number;
  remainingCount: number;
}

interface RawAuditLogApiRow {
  id: string;
  user_id?: string | null;
  user_email?: string | null;
  performed_by?: string | null;
  table_name: string;
  record_id: string | null;
  entity_name: string | null;
  entity_id: string | null;
  action: string;
  old_data: unknown;
  new_data: unknown;
  performer_name: string | null;
  notes: string | null;
  created_at: string;
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Membersihkan cache status pencatatan audit (berguna untuk pengujian unit dan setelah toggle).
 */
export function clearAuditLoggingCache(): void {
  cachedAuditLoggingEnabled = null;
}

/**
 * Mengecek apakah pencatatan ke audit_logs sedang aktif (true) atau ditangguhkan (false).
 * Menggunakan cache singkat 5 detik dari GET /api/settings.
 */
export async function isAuditLoggingEnabled(forceRefresh: boolean = false): Promise<boolean> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedAuditLoggingEnabled &&
    now - cachedAuditLoggingEnabled.fetchedAt < AUDIT_STATUS_CACHE_TTL_MS
  ) {
    return cachedAuditLoggingEnabled.value;
  }

  try {
    const res = await apiFetch<{
      settings?: { audit_logging_enabled?: number | boolean };
    }>('/api/settings', { method: 'GET' });

    const rawFlag = res?.settings?.audit_logging_enabled;
    const enabled = rawFlag === undefined || rawFlag === null ? true : Number(rawFlag) !== 0;
    cachedAuditLoggingEnabled = { value: enabled, fetchedAt: now };
    return enabled;
  } catch {
    return true;
  }
}

/**
 * Kompatibilitas mundur bagi modul frontend yang masih memanggil insertAuditLog.
 * Pada arsitektur Cloudflare Pages Functions + D1, pencatatan audit dilakukan di sisi server.
 */
export async function insertAuditLog(_payload: AuditLogInsertPayload) {
  return { data: null, error: null };
}

/**
 * Mengambil ringkasan status audit_logging_enabled, total baris, serta rentang tanggal dari `/api/audit-logs?mode=overview`.
 */
export async function getAuditLogsOverview(): Promise<AuditLogsOverview> {
  const res = await apiFetch<{
    enabled?: boolean;
    audit_logging_enabled?: number;
    totalRows?: number;
    oldestDate?: string | null;
    newestDate?: string | null;
  }>('/api/audit-logs?mode=overview', { method: 'GET' });

  const enabled =
    typeof res.enabled === 'boolean'
      ? res.enabled
      : res.audit_logging_enabled !== undefined
        ? Number(res.audit_logging_enabled) !== 0
        : true;

  cachedAuditLoggingEnabled = { value: enabled, fetchedAt: Date.now() };

  return {
    enabled,
    totalRows: Number(res.totalRows ?? 0),
    oldestDate: res.oldestDate ?? null,
    newestDate: res.newestDate ?? null,
    schemaMigrated: true,
  };
}

/**
 * Mengubah status pencatatan audit_logs (Aktif vs Ditangguhkan/Suspended) melalui `PUT /api/settings`.
 */
export async function toggleAuditLogging(
  enabled: boolean
): Promise<{ enabled: boolean; error?: string }> {
  const res = await apiFetch<{
    success?: boolean;
    settings?: { audit_logging_enabled?: number | boolean };
  }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      audit_logging_enabled: enabled ? 1 : 0,
    }),
  });

  const rawFlag = res?.settings?.audit_logging_enabled;
  const resolvedEnabled =
    rawFlag === undefined || rawFlag === null ? enabled : Number(rawFlag) !== 0;

  cachedAuditLoggingEnabled = { value: resolvedEnabled, fetchedAt: Date.now() };
  clearProfileCache();

  return { enabled: resolvedEnabled };
}

/**
 * Mengambil seluruh baris audit_logs untuk keperluan ekspor dari `GET /api/audit-logs?export=true`.
 */
export async function fetchAllAuditLogsForExport(
  onProgress?: (loaded: number) => void
): Promise<AuditLogRecord[]> {
  const res = await apiFetch<{
    logs?: RawAuditLogApiRow[];
    total?: number;
  }>('/api/audit-logs?export=true', { method: 'GET' });

  const rows: AuditLogRecord[] = (res?.logs ?? []).map((row) => ({
    id: row.id,
    table_name: row.table_name,
    action: row.action,
    record_id: row.record_id ?? null,
    entity_name: row.entity_name ?? row.table_name,
    entity_id: row.entity_id ?? row.record_id ?? null,
    old_data: tryParseJson(row.old_data),
    new_data: tryParseJson(row.new_data),
    performed_by: row.performed_by ?? row.user_id ?? null,
    performer_name: row.performer_name ?? row.user_email ?? null,
    notes: row.notes ?? null,
    created_at: row.created_at,
  }));

  if (onProgress) {
    onProgress(rows.length);
  }

  return rows;
}

/**
 * Menghapus seluruh isi audit_logs melalui `DELETE /api/audit-logs`
 * dan menyisakan 1 baris log penanda akuntabilitas.
 */
export async function clearAllAuditLogs(
  confirmationPhrase: string,
  _userId?: string | null,
  _performerName?: string | null
): Promise<ClearAuditLogsResult> {
  const trimmedPhrase = (confirmationPhrase ?? '').trim();
  if (trimmedPhrase !== CLEAR_AUDIT_CONFIRMATION_PHRASE) {
    throw new Error(`Frasa konfirmasi tidak valid. Ketik tepat: ${CLEAR_AUDIT_CONFIRMATION_PHRASE}`);
  }

  const res = await apiFetch<{
    success?: boolean;
    deletedCount?: number;
    remainingCount?: number;
  }>('/api/audit-logs', { method: 'DELETE' });

  return {
    success: typeof res.success === 'boolean' ? res.success : true,
    deletedCount: Number(res.deletedCount ?? 0),
    remainingCount: Number(res.remainingCount ?? 1),
  };
}

export const clearAuditLogs = clearAllAuditLogs;
