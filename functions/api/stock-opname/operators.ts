import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import {
  fetchOpnameOperatorsInDb,
  reassignPendingTasksFromOperatorInDb,
} from './index';

export interface OperatorAccessPayload {
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
}

interface RawUserAccessRow {
  id: string;
  full_name: string;
  email: string | null;
  role: string;
  created_at: string;
  is_active: number;
  can_access_pos: number;
  can_access_opname: number;
  opname_only_login: number;
}

const MIN_FEATURE_ACCESS_ERROR =
  'Minimal satu izin fitur (Kasir POS atau Cek Fisik Inventory) harus aktif untuk akun operator.';

function toBoolFlag(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const clean = value.trim().toLowerCase();
    if (clean === '0' || clean === 'false') return false;
    if (clean === '1' || clean === 'true') return true;
  }
  return fallback;
}

function normalizeOperatorAccess(
  current: OperatorAccessPayload,
  patch: Partial<OperatorAccessPayload>
): OperatorAccessPayload {
  const next: OperatorAccessPayload = {
    can_access_pos: current.can_access_pos,
    can_access_opname: current.can_access_opname,
    opname_only_login: current.opname_only_login,
    ...patch,
  };

  if (patch.opname_only_login === true) {
    next.can_access_opname = true;
  }

  if (patch.can_access_opname === false) {
    if (!next.can_access_pos) {
      throw new Error(MIN_FEATURE_ACCESS_ERROR);
    }
    next.opname_only_login = false;
  }

  if (patch.can_access_pos === false) {
    if (!next.can_access_opname) {
      throw new Error(MIN_FEATURE_ACCESS_ERROR);
    }
    next.opname_only_login = true;
  }

  if (!next.can_access_pos && !next.can_access_opname) {
    throw new Error(MIN_FEATURE_ACCESS_ERROR);
  }

  if (!next.can_access_pos && next.can_access_opname) {
    next.opname_only_login = true;
  }

  if (next.opname_only_login) {
    next.can_access_opname = true;
  }

  return {
    can_access_pos: Boolean(next.can_access_pos),
    can_access_opname: Boolean(next.can_access_opname),
    opname_only_login: Boolean(next.opname_only_login),
  };
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || 'operators').trim().toLowerCase();

  if (mode === 'operators') {
    const includeDisabled =
      url.searchParams.get('include_disabled') === 'true' ||
      url.searchParams.get('include_disabled') === '1';
    const includeInactive =
      url.searchParams.get('include_inactive') === 'true' ||
      url.searchParams.get('include_inactive') === '1';

    const operators = await fetchOpnameOperatorsInDb(env.DB, {
      includeDisabled,
      includeInactive,
    });

    return jsonResponse({ operators }, 200);
  }

  if (mode === 'access_configs') {
    const adminErr = requireAdmin(context);
    if (adminErr) return adminErr;

    const res = await env.DB.prepare(
      `SELECT
         id,
         full_name,
         email,
         role,
         created_at,
         is_active,
         can_access_pos,
         can_access_opname,
         opname_only_login
       FROM users
       WHERE role IN ('operator', 'kasir')
         AND is_active = 1
       ORDER BY full_name ASC, id ASC`
    ).all<RawUserAccessRow>();

    const configs = (res.results ?? []).map((r) => ({
      id: String(r.id),
      nama: String(r.full_name || 'Operator'),
      email: r.email ? String(r.email) : null,
      role: String(r.role || 'operator'),
      created_at: String(r.created_at || ''),
      is_active: Number(r.is_active) === 1,
      can_access_pos: Number(r.can_access_pos) === 1,
      can_access_opname: Number(r.can_access_opname) === 1,
      opname_only_login: Number(r.opname_only_login) === 1,
    }));

    return jsonResponse({ configs }, 200);
  }

  if (mode === 'current_access') {
    return jsonResponse(
      {
        access: {
          id: data.user.id,
          nama: data.user.full_name,
          role: data.user.role,
          is_active: data.user.is_active,
          can_access_pos: data.user.can_access_pos,
          can_access_opname: data.user.can_access_opname,
          opname_only_login: data.user.opname_only,
        },
      },
      200
    );
  }

  return jsonResponse({ error: `Mode '${mode}' tidak dikenal.` }, 400);
};

const handleUpdateAccess: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const operatorId = String(
    body.operator_id ?? body.operatorId ?? body.id ?? ''
  ).trim();
  if (!operatorId) {
    return jsonResponse({ error: 'operator_id wajib diisi.' }, 400);
  }

  const existing = await env.DB.prepare(
    `SELECT
       id, full_name, email, role, created_at, is_active,
       can_access_pos, can_access_opname, opname_only_login
     FROM users
     WHERE id = ? AND role IN ('operator', 'kasir') AND is_active = 1
     LIMIT 1`
  )
    .bind(operatorId)
    .first<RawUserAccessRow>();

  if (!existing) {
    return jsonResponse(
      {
        error:
          'Akun operator tidak ditemukan, bukan role operator, atau sudah dinonaktifkan.',
      },
      404
    );
  }

  const currentPayload: OperatorAccessPayload = {
    can_access_pos: Number(existing.can_access_pos) === 1,
    can_access_opname: Number(existing.can_access_opname) === 1,
    opname_only_login: Number(existing.opname_only_login) === 1,
  };

  const patch: Partial<OperatorAccessPayload> = {};
  if (body.can_access_pos !== undefined) {
    patch.can_access_pos = toBoolFlag(body.can_access_pos, currentPayload.can_access_pos);
  }
  if (body.can_access_opname !== undefined) {
    patch.can_access_opname = toBoolFlag(
      body.can_access_opname,
      currentPayload.can_access_opname
    );
  }
  const rawOpnameOnly = body.opname_only_login ?? body.opname_only;
  if (rawOpnameOnly !== undefined) {
    patch.opname_only_login = toBoolFlag(
      rawOpnameOnly,
      currentPayload.opname_only_login
    );
  }

  let normalized: OperatorAccessPayload;
  try {
    normalized = normalizeOperatorAccess(currentPayload, patch);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Kombinasi hak akses operator tidak valid.';
    return jsonResponse({ error: message }, 400);
  }

  const nowIso = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE users
     SET can_access_pos = ?,
         can_access_opname = ?,
         opname_only_login = ?,
         updated_at = ?
     WHERE id = ?`
  )
    .bind(
      normalized.can_access_pos ? 1 : 0,
      normalized.can_access_opname ? 1 : 0,
      normalized.opname_only_login ? 1 : 0,
      nowIso,
      operatorId
    )
    .run();

  let reassignedCount = 0;
  if (!normalized.can_access_opname) {
    reassignedCount = await reassignPendingTasksFromOperatorInDb(
      env.DB,
      operatorId,
      getTodayJakartaIso()
    );
  }

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'users',
    recordId: operatorId,
    action: 'UPDATE_OPERATOR_ACCESS',
    oldData: currentPayload,
    newData: { ...normalized, reassignedCount },
    notes: `Memperbarui hak akses opname/POS untuk ${existing.full_name}`,
  });

  return jsonResponse(
    {
      operator: {
        id: existing.id,
        nama: existing.full_name,
        email: existing.email,
        role: existing.role,
        is_active: true,
        ...normalized,
      },
      config: normalized,
      reassignedCount,
    },
    200
  );
};

export const onRequestPut: AppPagesFunction = handleUpdateAccess;
export const onRequestPatch: AppPagesFunction = handleUpdateAccess;
export const onRequestPost: AppPagesFunction = handleUpdateAccess;
