import { jsonResponse } from '../../lib/auth';
import {
  isAllowedSyncTable,
  parseSyncTablesParam,
  type SyncMasterTable,
} from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface SyncVersionRow {
  table_name: SyncMasterTable;
  version: number;
  updated_at: string;
}

/**
 * Read-only GET /api/sync/versions endpoint.
 * Returns dirty-flag versions and timestamps for requested whitelisted master tables.
 * Protected by `_middleware.ts` + defensive `context.data.user` guard.
 */
export const onRequestGet: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(context.request.url);
  const { tables, hadExplicitInput } = parseSyncTablesParam(url.searchParams.get('tables'));

  if (hadExplicitInput && tables.length === 0) {
    return jsonResponse({ error: 'Parameter tables tidak valid atau tidak diizinkan.' }, 400);
  }

  const placeholders = tables.map(() => '?').join(', ');
  const sql = `SELECT table_name, version, updated_at FROM sync_versions WHERE table_name IN (${placeholders})`;

  const res = await context.env.DB.prepare(sql)
    .bind(...tables)
    .all<SyncVersionRow>();

  const versions: Record<string, number> = {};
  const updatedAt: Record<string, string> = {};
  for (const table of tables) {
    versions[table] = 0;
    updatedAt[table] = '';
  }

  for (const row of res.results ?? []) {
    if (!row || typeof row.table_name !== 'string' || !isAllowedSyncTable(row.table_name)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(versions, row.table_name)) {
      continue;
    }
    const parsedVersion = Number(row.version ?? 0);
    versions[row.table_name] = Number.isFinite(parsedVersion) ? parsedVersion : 0;
    updatedAt[row.table_name] = String(row.updated_at ?? '');
  }

  return jsonResponse({ versions, updatedAt }, 200, { 'Cache-Control': 'no-store' });
};
