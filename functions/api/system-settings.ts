import { requireAdmin, writeAuditLog } from '../lib/audit';
import { jsonResponse } from '../lib/auth';
import { parseJsonBody } from '../lib/d1Helpers';
import type { AppPagesFunction } from '../lib/types';

export interface SystemSettingRow {
  key: string;
  value: string | null;
  updated_at: string;
}

export const onRequestGet: AppPagesFunction = async ({ env, data, request }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const key = (url.searchParams.get('key') || '').trim();

  if (key) {
    const row = await env.DB.prepare(
      'SELECT key, value, updated_at FROM system_settings WHERE key = ? LIMIT 1'
    )
      .bind(key)
      .first<SystemSettingRow>();

    return jsonResponse(
      {
        key,
        value: row ? row.value ?? null : null,
        setting: row ?? null,
      },
      200
    );
  }

  const result = await env.DB.prepare(
    'SELECT key, value, updated_at FROM system_settings ORDER BY key ASC'
  ).all<SystemSettingRow>();

  const rows = result.results ?? [];
  const map: Record<string, string | null> = {};
  for (const row of rows) {
    map[row.key] = row.value ?? null;
  }

  return jsonResponse({ settings: rows, map }, 200);
};

async function handleUpsertSystemSetting(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!key) {
    return jsonResponse({ error: 'Parameter key wajib diisi dan tidak boleh kosong.' }, 400);
  }

  if (
    body.value !== undefined &&
    body.value !== null &&
    typeof body.value !== 'string'
  ) {
    return jsonResponse({ error: 'Nilai value harus berupa string atau null.' }, 400);
  }

  const value = typeof body.value === 'string' ? body.value : null;
  const nowIso = new Date().toISOString();

  const existing = await context.env.DB.prepare(
    'SELECT key, value, updated_at FROM system_settings WHERE key = ? LIMIT 1'
  )
    .bind(key)
    .first<SystemSettingRow>();

  await context.env.DB.prepare(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at
     WHERE system_settings.value IS NOT excluded.value`
  )
    .bind(key, value, nowIso)
    .run();

  await writeAuditLog(context.env.DB, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'system_settings',
    recordId: key,
    entityName: 'system_settings',
    entityId: key,
    action: existing ? 'UPDATE' : 'CREATE',
    oldData: existing ?? null,
    newData: { key, value, updated_at: nowIso },
    notes: `Pembaruan pengaturan sistem: ${key}`,
  });

  return jsonResponse(
    {
      success: true,
      key,
      value,
      updated_at: nowIso,
    },
    200
  );
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpsertSystemSetting(context);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  return handleUpsertSystemSetting(context);
};
