import { requireAdmin } from '../lib/audit';
import { jsonResponse } from '../lib/auth';
import type { AppPagesFunction } from '../lib/types';

interface AuditLogRow {
  id: string;
  user_id: string | null;
  user_email: string | null;
  table_name: string;
  record_id: string | null;
  entity_name: string | null;
  entity_id: string | null;
  action: string;
  old_data: string | null;
  new_data: string | null;
  performer_name: string | null;
  notes: string | null;
  created_at: string;
}

interface OverviewAggregateRow {
  total_rows: number;
  oldest_date: string | null;
  newest_date: string | null;
}

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, request } = context;
  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();

  if (mode === 'overview') {
    const [settingRow, aggRow] = await Promise.all([
      env.DB.prepare('SELECT audit_logging_enabled FROM cooperative_settings WHERE id = 1 LIMIT 1').first<{
        audit_logging_enabled: number;
      }>(),
      env.DB.prepare(
        `SELECT
           COUNT(*) AS total_rows,
           MIN(created_at) AS oldest_date,
           MAX(created_at) AS newest_date
         FROM audit_logs`
      ).first<OverviewAggregateRow>(),
    ]);

    const auditLoggingEnabled = settingRow ? (Number(settingRow.audit_logging_enabled) === 0 ? 0 : 1) : 1;

    return jsonResponse(
      {
        enabled: auditLoggingEnabled === 1,
        audit_logging_enabled: auditLoggingEnabled,
        totalRows: Number(aggRow?.total_rows ?? 0),
        oldestDate: aggRow?.oldest_date ?? null,
        newestDate: aggRow?.newest_date ?? null,
      },
      200
    );
  }

  const isExport = url.searchParams.get('export') === 'true';
  const tableNameFilter = (url.searchParams.get('table_name') || '').trim();
  const actionFilter = (url.searchParams.get('action') || '').trim();
  const entityIdFilter = (url.searchParams.get('entity_id') || '').trim();
  const recordIdFilter = (url.searchParams.get('record_id') || '').trim();

  const whereClauses: string[] = [];
  const bindValues: unknown[] = [];

  if (tableNameFilter) {
    whereClauses.push('table_name = ?');
    bindValues.push(tableNameFilter);
  }
  if (actionFilter) {
    whereClauses.push('action = ?');
    bindValues.push(actionFilter);
  }
  if (entityIdFilter) {
    whereClauses.push('entity_id = ?');
    bindValues.push(entityIdFilter);
  }
  if (recordIdFilter) {
    whereClauses.push('record_id = ?');
    bindValues.push(recordIdFilter);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const countRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM audit_logs ${whereSql}`)
    .bind(...bindValues)
    .first<{ total: number }>();
  const total = Number(countRow?.total ?? 0);

  if (isExport) {
    const exportRes = await env.DB.prepare(
      `SELECT
         id, user_id, user_email, table_name, record_id,
         entity_name, entity_id, action, old_data, new_data,
         performer_name, notes, created_at
       FROM audit_logs
       ${whereSql}
       ORDER BY created_at DESC, id DESC`
    )
      .bind(...bindValues)
      .all<AuditLogRow>();

    return jsonResponse(
      {
        logs: exportRes.results ?? [],
        total,
        export: true,
      },
      200
    );
  }

  const requestedLimit = parseNonNegativeInt(url.searchParams.get('limit'), 50);
  const limit = Math.min(Math.max(requestedLimit || 50, 1), 1000);
  const offset = parseNonNegativeInt(url.searchParams.get('offset'), 0);

  const listRes = await env.DB.prepare(
    `SELECT
       id, user_id, user_email, table_name, record_id,
       entity_name, entity_id, action, old_data, new_data,
       performer_name, notes, created_at
     FROM audit_logs
     ${whereSql}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`
  )
    .bind(...bindValues, limit, offset)
    .all<AuditLogRow>();

  return jsonResponse(
    {
      logs: listRes.results ?? [],
      total,
      limit,
      offset,
    },
    200
  );
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const { env } = context;

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS total FROM audit_logs').first<{
    total: number;
  }>();
  const deletedCount = Number(countRow?.total ?? 0);

  const markerId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare('DELETE FROM audit_logs'),
    env.DB.prepare(
      `INSERT INTO audit_logs (
         id,
         user_id,
         user_email,
         table_name,
         record_id,
         entity_name,
         entity_id,
         action,
         old_data,
         new_data,
         performer_name,
         notes,
         created_at
       ) VALUES (?, ?, ?, 'audit_logs', ?, 'audit_logs', ?, 'CLEAR', ?, ?, ?, ?, ?)`
    ).bind(
      markerId,
      actor.id,
      actor.email,
      markerId,
      markerId,
      JSON.stringify({ deleted_count: deletedCount }),
      JSON.stringify({ remaining_count: 1 }),
      actor.full_name,
      'Pembersihan seluruh riwayat audit_logs oleh admin',
      nowIso
    ),
  ]);

  return jsonResponse(
    {
      success: true,
      deletedCount,
      remainingCount: 1,
      markerId,
    },
    200
  );
};
