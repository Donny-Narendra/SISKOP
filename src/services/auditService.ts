import { supabase } from '../lib/supabaseClient';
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

function isMissingAuditColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('audit_logging_enabled') ||
    msg.includes('schema cache')
  );
}

/**
 * Membersihkan cache status pencatatan audit (berguna untuk pengujian unit dan setelah toggle).
 */
export function clearAuditLoggingCache(): void {
  cachedAuditLoggingEnabled = null;
}

/**
 * Mengecek apakah pencatatan ke public.audit_logs sedang aktif (true) atau ditangguhkan (false).
 * Menggunakan cache singkat 5 detik dan aman terhadap fallback saat kolom belum dimigrasi.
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
    const profileTable: any = supabase?.from?.('koperasi_profile');
    if (!profileTable || typeof profileTable.select !== 'function') {
      return true;
    }

    const selectChain: any = profileTable.select('audit_logging_enabled');
    if (!selectChain || typeof selectChain.eq !== 'function') {
      return true;
    }

    const eqChain: any = selectChain.eq('id', 1);
    if (!eqChain || typeof eqChain.maybeSingle !== 'function') {
      return true;
    }

    const { data, error } = await eqChain.maybeSingle();
    if (error) {
      return true;
    }

    const enabled = Boolean(data?.audit_logging_enabled ?? true);
    cachedAuditLoggingEnabled = { value: enabled, fetchedAt: now };
    return enabled;
  } catch {
    return true;
  }
}

/**
 * Menyisipkan entri ke public.audit_logs dengan memastikan seluruh kolom wajib
 * (table_name, action, record_id) tidak pernah bernilai null.
 * Melewatkan penulisan jika mode suspend audit aktif (kecuali meta-log audit_logs CLEAR/SUSPEND_TOGGLE).
 */
export async function insertAuditLog(payload: AuditLogInsertPayload) {
  const finalTableName = payload.table_name || 'purchases';
  const finalAction = payload.action || 'UPDATE';
  const finalRecordId = String(payload.record_id || '');

  const isMetaAuditAction =
    finalTableName === 'audit_logs' &&
    (finalAction === 'CLEAR' || finalAction === 'SUSPEND_TOGGLE');

  if (!isMetaAuditAction) {
    const enabled = await isAuditLoggingEnabled();
    if (!enabled) {
      return { data: null, error: null };
    }
  }

  return await supabase.from('audit_logs').insert({
    table_name: finalTableName, // WAJIB: kolom NOT NULL
    action: finalAction,         // WAJIB: kolom NOT NULL
    record_id: finalRecordId,    // WAJIB: kolom NOT NULL (text)
    old_data: payload.old_data ?? null,
    new_data: payload.new_data ?? null,
    performed_by: payload.performed_by || null,
    performer_name: payload.performer_name || null,
    notes: payload.notes || null,
    entity_name: payload.entity_name || finalTableName,
    entity_id: payload.entity_id || finalRecordId,
  });
}

/**
 * Mengambil ringkasan status audit_logging_enabled, total baris, serta rentang tanggal pada public.audit_logs.
 */
export async function getAuditLogsOverview(): Promise<AuditLogsOverview> {
  const [settingRes, countRes, oldestRes, newestRes] = await Promise.all([
    supabase
      .from('koperasi_profile')
      .select('audit_logging_enabled')
      .eq('id', 1)
      .maybeSingle(),
    supabase
      .from('audit_logs')
      .select('id', { count: 'exact', head: true }),
    supabase
      .from('audit_logs')
      .select('created_at')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('audit_logs')
      .select('created_at')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  let schemaMigrated = true;
  let enabled = true;

  if (settingRes.error) {
    if (isMissingAuditColumnError(settingRes.error)) {
      schemaMigrated = false;
    }
  } else if (settingRes.data) {
    enabled = Boolean(settingRes.data.audit_logging_enabled ?? true);
  }

  cachedAuditLoggingEnabled = { value: enabled, fetchedAt: Date.now() };

  const totalRows =
    !countRes.error && typeof countRes.count === 'number' ? countRes.count : 0;

  return {
    enabled,
    totalRows,
    oldestDate: !oldestRes.error && oldestRes.data?.created_at ? String(oldestRes.data.created_at) : null,
    newestDate: !newestRes.error && newestRes.data?.created_at ? String(newestRes.data.created_at) : null,
    schemaMigrated,
  };
}

/**
 * Mengubah status pencatatan audit_logs (Aktif vs Ditangguhkan/Suspended) pada koperasi_profile.
 */
export async function toggleAuditLogging(
  enabled: boolean
): Promise<{ enabled: boolean; error?: string }> {
  const { data, error } = await supabase
    .from('koperasi_profile')
    .update({
      audit_logging_enabled: enabled,
      updated_at: new Date().toISOString(),
    })
    .eq('id', 1)
    .select('audit_logging_enabled')
    .single();

  if (error) {
    if (isMissingAuditColumnError(error)) {
      throw new Error(
        'Kolom audit_logging_enabled belum tersedia di database. Jalankan migrasi supabase/migrations/20261201_audit_logs_controls.sql di SQL Editor Supabase terlebih dahulu.'
      );
    }
    throw new Error(error.message || 'Gagal memperbarui status pencatatan audit_logs.');
  }

  const resolvedEnabled = Boolean(data?.audit_logging_enabled ?? enabled);
  cachedAuditLoggingEnabled = { value: resolvedEnabled, fetchedAt: Date.now() };
  clearProfileCache();

  return { enabled: resolvedEnabled };
}

/**
 * Mengambil seluruh baris public.audit_logs secara bertahap (batch 1.000 baris)
 * agar tidak terpotong batas default 1.000 baris Supabase/PostgREST.
 */
export async function fetchAllAuditLogsForExport(
  onProgress?: (loaded: number) => void
): Promise<AuditLogRecord[]> {
  const pageSize = 1000;
  const allRows: AuditLogRecord[] = [];
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to);

    if (error) {
      throw new Error(error.message || 'Gagal mengambil data audit_logs untuk diekspor.');
    }

    const batch = Array.isArray(data) ? (data as AuditLogRecord[]) : [];
    if (batch.length === 0) {
      break;
    }

    allRows.push(...batch);
    if (onProgress) {
      onProgress(allRows.length);
    }

    if (batch.length < pageSize) {
      break;
    }

    from += pageSize;
  }

  return allRows;
}

/**
 * Menghapus seluruh isi public.audit_logs melalui RPC aman clear_all_audit_logs
 * dan menyisakan 1 baris log penanda akuntabilitas.
 */
export async function clearAllAuditLogs(
  confirmationPhrase: string,
  userId?: string | null,
  performerName?: string | null
): Promise<ClearAuditLogsResult> {
  const trimmedPhrase = (confirmationPhrase ?? '').trim();
  if (trimmedPhrase !== CLEAR_AUDIT_CONFIRMATION_PHRASE) {
    throw new Error(`Frasa konfirmasi tidak valid. Ketik tepat: ${CLEAR_AUDIT_CONFIRMATION_PHRASE}`);
  }

  const { data, error } = await supabase.rpc('clear_all_audit_logs', {
    p_performed_by: userId || null,
    p_performer_name: performerName || null,
  });

  if (error) {
    const rawMsg = String(error.message || '');
    if (
      error.code === 'PGRST202' ||
      rawMsg.includes('schema cache') ||
      rawMsg.includes('Could not find the function')
    ) {
      throw new Error(
        'Fungsi database clear_all_audit_logs belum terpasang di Supabase. Jalankan migrasi supabase/migrations/20261201_audit_logs_controls.sql di SQL Editor Supabase terlebih dahulu.'
      );
    }
    throw new Error(rawMsg || 'Gagal membersihkan data audit_logs.');
  }

  const payload = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const deletedCount =
    typeof payload.deleted_count === 'number' ? payload.deleted_count : 0;
  const remainingCount =
    typeof payload.remaining_count === 'number' ? payload.remaining_count : 1;

  return {
    success: typeof payload.success === 'boolean' ? payload.success : true,
    deletedCount,
    remainingCount,
  };
}
