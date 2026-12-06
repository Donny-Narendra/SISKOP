import { requireAdmin, writeAuditLog } from '../lib/audit';
import { hashPassword, jsonResponse } from '../lib/auth';
import type { AppPagesFunction, AuthUser, UserRole } from '../lib/types';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;

const USER_PUBLIC_COLUMNS = `
  id,
  email,
  full_name,
  role,
  is_active,
  can_access_pos,
  can_access_opname,
  opname_only_login,
  deactivated_at,
  deactivation_reason,
  last_login_at,
  created_at,
  updated_at
`;

interface SafeUserRow {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: number;
  can_access_pos: number;
  can_access_opname: number;
  opname_only_login: number;
  deactivated_at: string | null;
  deactivation_reason: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

interface RestrictionRow {
  user_id: string;
  feature_key: string;
  is_allowed: number;
}

interface NormalizedRestrictionInput {
  feature_key: string;
  is_allowed: 0 | 1;
}

interface PublicUserResponse {
  id: string;
  email: string;
  full_name: string;
  nama: string;
  role: UserRole;
  is_active: boolean;
  can_access_pos: boolean;
  can_access_opname: boolean;
  opname_only_login: boolean;
  opname_only: boolean;
  deactivated_at: string | null;
  deactivation_reason: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  restrictions: string[];
}

function toIntFlag(value: unknown, fallback: 0 | 1): 0 | 1 {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value === 0 ? 0 : 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === '0' || normalized === 'false') return 0;
    if (normalized === '1' || normalized === 'true') return 1;
  }
  return fallback;
}

function parseRole(value: unknown): UserRole | null {
  if (value === 'admin' || value === 'operator') {
    return value;
  }
  return null;
}

function normalizeRestrictionsInput(raw: unknown): NormalizedRestrictionInput[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }

  const deduped = new Map<string, 0 | 1>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const key = item.trim();
      if (key) {
        deduped.set(key, 0);
      }
      continue;
    }

    if (item && typeof item === 'object') {
      const record = item as { feature_key?: unknown; is_allowed?: unknown };
      if (typeof record.feature_key === 'string') {
        const key = record.feature_key.trim();
        if (key) {
          const isAllowed: 0 | 1 =
            record.is_allowed === undefined ? 0 : toIntFlag(record.is_allowed, 0);
          deduped.set(key, isAllowed);
        }
      }
    }
  }

  return Array.from(deduped.entries()).map(([feature_key, is_allowed]) => ({
    feature_key,
    is_allowed,
  }));
}

function formatPublicUser(row: SafeUserRow, restrictions: string[]): PublicUserResponse {
  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    nama: row.full_name,
    role: row.role,
    is_active: row.is_active === 1,
    can_access_pos: row.can_access_pos === 1,
    can_access_opname: row.can_access_opname === 1,
    opname_only_login: row.opname_only_login === 1,
    opname_only: row.opname_only_login === 1,
    deactivated_at: row.deactivated_at,
    deactivation_reason: row.deactivation_reason,
    last_login_at: row.last_login_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    restrictions,
  };
}

async function fetchAllUsers(db: D1Database): Promise<PublicUserResponse[]> {
  const [usersRes, restrictionsRes] = await Promise.all([
    db
      .prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users ORDER BY created_at ASC, full_name ASC`)
      .all<SafeUserRow>(),
    db
      .prepare(
        'SELECT user_id, feature_key, is_allowed FROM user_restrictions ORDER BY feature_key ASC'
      )
      .all<RestrictionRow>(),
  ]);

  const restrictionsByUser = new Map<string, string[]>();
  for (const row of restrictionsRes.results ?? []) {
    if (Number(row.is_allowed) === 0) {
      const existing = restrictionsByUser.get(row.user_id) ?? [];
      existing.push(row.feature_key);
      restrictionsByUser.set(row.user_id, existing);
    }
  }

  return (usersRes.results ?? []).map((userRow) =>
    formatPublicUser(userRow, restrictionsByUser.get(userRow.id) ?? [])
  );
}

async function fetchUserById(db: D1Database, userId: string): Promise<PublicUserResponse | null> {
  const [userRow, restrictionsRes] = await Promise.all([
    db
      .prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ? LIMIT 1`)
      .bind(userId)
      .first<SafeUserRow>(),
    db
      .prepare(
        'SELECT feature_key FROM user_restrictions WHERE user_id = ? AND is_allowed = 0 ORDER BY feature_key ASC'
      )
      .bind(userId)
      .all<{ feature_key: string }>(),
  ]);

  if (!userRow) {
    return null;
  }

  const restrictions = (restrictionsRes.results ?? []).map((r) => r.feature_key);
  return formatPublicUser(userRow, restrictions);
}

async function handleCreateUser(
  db: D1Database,
  actor: AuthUser,
  body: Record<string, unknown>
): Promise<Response> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const rawName = typeof body.full_name === 'string' ? body.full_name : body.nama;
  const fullName = typeof rawName === 'string' ? rawName.trim() : '';
  const role: UserRole = body.role === undefined ? 'operator' : (parseRole(body.role) ?? 'operator');

  if (body.role !== undefined && !parseRole(body.role)) {
    return jsonResponse({ error: "Role tidak valid. Gunakan 'admin' atau 'operator'." }, 400);
  }
  if (!email || !EMAIL_REGEX.test(email)) {
    return jsonResponse({ error: 'Alamat email tidak valid.' }, 400);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return jsonResponse(
      { error: `Password minimal harus ${MIN_PASSWORD_LENGTH} karakter.` },
      400
    );
  }
  if (!fullName) {
    return jsonResponse({ error: 'Nama lengkap wajib diisi.' }, 400);
  }

  const existing = await db
    .prepare('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1')
    .bind(email)
    .first<{ id: string }>();

  if (existing) {
    return jsonResponse({ error: 'Email sudah terdaftar di sistem.' }, 409);
  }

  const isActive = toIntFlag(body.is_active, 1);
  const canAccessPos = toIntFlag(body.can_access_pos, 1);
  const canAccessOpname = toIntFlag(body.can_access_opname, 1);
  const rawOpnameOnly = body.opname_only_login ?? body.opname_only;
  const opnameOnlyLogin = toIntFlag(rawOpnameOnly, 0);
  const restrictionsInput = normalizeRestrictionsInput(body.restrictions) ?? [];

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const nowIso = new Date().toISOString();

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO users (
           id, email, password_hash, full_name, role,
           is_active, can_access_pos, can_access_opname, opname_only_login,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        email,
        passwordHash,
        fullName,
        role,
        isActive,
        canAccessPos,
        canAccessOpname,
        opnameOnlyLogin,
        nowIso,
        nowIso
      ),
  ];

  for (const item of restrictionsInput) {
    statements.push(
      db
        .prepare(
          `INSERT INTO user_restrictions (id, user_id, feature_key, is_allowed, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(crypto.randomUUID(), id, item.feature_key, item.is_allowed, nowIso)
    );
  }

  await db.batch(statements);

  const createdUser = await fetchUserById(db, id);

  await writeAuditLog(db, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'users',
    recordId: id,
    action: 'INSERT',
    newData: createdUser,
    notes: `Pembuatan akun pengguna ${email} (${role})`,
  });

  return jsonResponse({ success: true, user: createdUser }, 201);
}

async function handleUpdateUser(
  db: D1Database,
  actor: AuthUser,
  body: Record<string, unknown>,
  queryId?: string | null
): Promise<Response> {
  const rawTargetId = body.userId ?? body.id ?? queryId;
  const targetId = typeof rawTargetId === 'string' ? rawTargetId.trim() : '';

  if (!targetId) {
    return jsonResponse({ error: 'Parameter userId wajib diisi.' }, 400);
  }

  const existingUser = await fetchUserById(db, targetId);
  if (!existingUser) {
    return jsonResponse({ error: 'Pengguna tidak ditemukan.' }, 404);
  }

  const nextRoleInput = body.newRole ?? body.role;
  let nextRole: UserRole = existingUser.role;
  if (nextRoleInput !== undefined) {
    const parsed = parseRole(nextRoleInput);
    if (!parsed) {
      return jsonResponse({ error: "Role tidak valid. Gunakan 'admin' atau 'operator'." }, 400);
    }
    nextRole = parsed;
  }

  const nextIsActive: 0 | 1 =
    body.is_active !== undefined
      ? toIntFlag(body.is_active, existingUser.is_active ? 1 : 0)
      : existingUser.is_active
        ? 1
        : 0;

  // Prevent admin from demoting or deactivating their own active account
  if (targetId === actor.id) {
    if (nextRole !== 'admin') {
      return jsonResponse(
        { error: 'Tidak dapat menurunkan role akun admin yang sedang aktif.' },
        400
      );
    }
    if (nextIsActive === 0) {
      return jsonResponse(
        { error: 'Tidak dapat menonaktifkan akun admin yang sedang aktif.' },
        400
      );
    }
  }

  const rawName = body.full_name !== undefined ? body.full_name : body.nama;
  const nextFullName =
    typeof rawName === 'string' && rawName.trim() ? rawName.trim() : existingUser.full_name;

  const isDeactivating = existingUser.is_active && nextIsActive === 0;
  const isReactivating = !existingUser.is_active && nextIsActive === 1;

  const nextCanAccessPos: 0 | 1 =
    body.can_access_pos !== undefined
      ? toIntFlag(body.can_access_pos, existingUser.can_access_pos ? 1 : 0)
      : isDeactivating
        ? 0
        : isReactivating
          ? 1
          : existingUser.can_access_pos
            ? 1
            : 0;

  const nextCanAccessOpname: 0 | 1 =
    body.can_access_opname !== undefined
      ? toIntFlag(body.can_access_opname, existingUser.can_access_opname ? 1 : 0)
      : isDeactivating
        ? 0
        : isReactivating
          ? 1
          : existingUser.can_access_opname
            ? 1
            : 0;

  const rawOpnameOnly =
    body.opname_only_login !== undefined ? body.opname_only_login : body.opname_only;
  const nextOpnameOnlyLogin: 0 | 1 =
    rawOpnameOnly !== undefined
      ? toIntFlag(rawOpnameOnly, existingUser.opname_only_login ? 1 : 0)
      : isDeactivating || isReactivating
        ? 0
        : existingUser.opname_only_login
          ? 1
          : 0;

  const nowIso = new Date().toISOString();

  let nextDeactivatedAt = existingUser.deactivated_at;
  let nextDeactivationReason = existingUser.deactivation_reason;
  if (isDeactivating) {
    nextDeactivatedAt = nowIso;
    const rawReason = body.deactivation_reason ?? body.reason;
    nextDeactivationReason =
      typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  } else if (nextIsActive === 1) {
    nextDeactivatedAt = null;
    nextDeactivationReason = null;
  } else if (body.deactivation_reason !== undefined || body.reason !== undefined) {
    const rawReason = body.deactivation_reason ?? body.reason;
    nextDeactivationReason =
      typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  }

  const rawNewPassword = body.password ?? body.newPassword;
  let nextPasswordHash: string | null = null;
  if (rawNewPassword !== undefined && rawNewPassword !== null && rawNewPassword !== '') {
    if (typeof rawNewPassword !== 'string' || rawNewPassword.length < MIN_PASSWORD_LENGTH) {
      return jsonResponse(
        { error: `Password baru minimal harus ${MIN_PASSWORD_LENGTH} karakter.` },
        400
      );
    }
    nextPasswordHash = await hashPassword(rawNewPassword);
  }

  const statements: D1PreparedStatement[] = [];

  if (nextPasswordHash) {
    statements.push(
      db
        .prepare(
          `UPDATE users
           SET full_name = ?,
               role = ?,
               is_active = ?,
               can_access_pos = ?,
               can_access_opname = ?,
               opname_only_login = ?,
               deactivated_at = ?,
               deactivation_reason = ?,
               password_hash = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(
          nextFullName,
          nextRole,
          nextIsActive,
          nextCanAccessPos,
          nextCanAccessOpname,
          nextOpnameOnlyLogin,
          nextDeactivatedAt,
          nextDeactivationReason,
          nextPasswordHash,
          nowIso,
          targetId
        )
    );
  } else {
    statements.push(
      db
        .prepare(
          `UPDATE users
           SET full_name = ?,
               role = ?,
               is_active = ?,
               can_access_pos = ?,
               can_access_opname = ?,
               opname_only_login = ?,
               deactivated_at = ?,
               deactivation_reason = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .bind(
          nextFullName,
          nextRole,
          nextIsActive,
          nextCanAccessPos,
          nextCanAccessOpname,
          nextOpnameOnlyLogin,
          nextDeactivatedAt,
          nextDeactivationReason,
          nowIso,
          targetId
        )
    );
  }

  if (body.restrictions !== undefined) {
    const normalizedRestrictions = normalizeRestrictionsInput(body.restrictions);
    if (normalizedRestrictions === null) {
      return jsonResponse({ error: 'Format restrictions harus berupa array.' }, 400);
    }

    statements.push(
      db.prepare('DELETE FROM user_restrictions WHERE user_id = ?').bind(targetId)
    );

    for (const item of normalizedRestrictions) {
      statements.push(
        db
          .prepare(
            `INSERT INTO user_restrictions (id, user_id, feature_key, is_allowed, created_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .bind(crypto.randomUUID(), targetId, item.feature_key, item.is_allowed, nowIso)
      );
    }
  }

  await db.batch(statements);

  const updatedUser = await fetchUserById(db, targetId);

  await writeAuditLog(db, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'users',
    recordId: targetId,
    action: 'UPDATE',
    oldData: existingUser,
    newData: updatedUser,
    notes: nextPasswordHash
      ? `Pembaruan profil & reset password pengguna ${existingUser.email}`
      : `Pembaruan profil/hak akses pengguna ${existingUser.email}`,
  });

  return jsonResponse({ success: true, user: updatedUser }, 200);
}

async function handleDeleteUser(
  db: D1Database,
  actor: AuthUser,
  targetId: string
): Promise<Response> {
  if (!targetId) {
    return jsonResponse({ error: 'Parameter userId wajib diisi.' }, 400);
  }

  if (targetId === actor.id) {
    return jsonResponse(
      { error: 'Tidak dapat menghapus akun admin yang sedang aktif.' },
      400
    );
  }

  const existingUser = await fetchUserById(db, targetId);
  if (!existingUser) {
    return jsonResponse({ error: 'Pengguna tidak ditemukan.' }, 404);
  }

  await db.batch([
    db.prepare('DELETE FROM user_restrictions WHERE user_id = ?').bind(targetId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(targetId),
  ]);

  await writeAuditLog(db, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'users',
    recordId: targetId,
    action: 'DELETE',
    oldData: existingUser,
    notes: `Penghapusan akun pengguna ${existingUser.email}`,
  });

  return jsonResponse({ success: true }, 200);
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const users = await fetchAllUsers(context.env.DB);
  return jsonResponse({ users }, 200);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action : undefined;

  if (!action || action === 'createUser') {
    return handleCreateUser(context.env.DB, actor, body);
  }

  if (action === 'listUsers') {
    const users = await fetchAllUsers(context.env.DB);
    return jsonResponse({ success: true, users }, 200);
  }

  if (action === 'updateUser' || action === 'updateRole' || action === 'resetPassword') {
    return handleUpdateUser(context.env.DB, actor, body);
  }

  if (action === 'deactivateUser') {
    return handleUpdateUser(context.env.DB, actor, { ...body, is_active: 0 });
  }

  if (action === 'reactivateUser') {
    return handleUpdateUser(context.env.DB, actor, { ...body, is_active: 1 });
  }

  if (action === 'deleteUser') {
    const targetId = typeof (body.userId ?? body.id) === 'string' ? String(body.userId ?? body.id).trim() : '';
    return handleDeleteUser(context.env.DB, actor, targetId);
  }

  return jsonResponse({ error: `Action '${action}' tidak dikenal.` }, 400);
};

export const onRequestPut: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const url = new URL(context.request.url);
  return handleUpdateUser(context.env.DB, actor, body, url.searchParams.get('id'));
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return onRequestPut(context);
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const url = new URL(context.request.url);
  let targetId = (url.searchParams.get('id') || url.searchParams.get('userId') || '').trim();

  if (!targetId) {
    const body = await parseJsonBody(context.request);
    if (body && typeof (body.userId ?? body.id) === 'string') {
      targetId = String(body.userId ?? body.id).trim();
    }
  }

  return handleDeleteUser(context.env.DB, actor, targetId);
};
