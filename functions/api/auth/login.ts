import {
  buildSessionCookie,
  jsonResponse,
  loadUserRestrictions,
  signJwt,
  verifyPassword,
} from '../../lib/auth';
import type { AppPagesFunction, AuthUser, UserRole } from '../../lib/types';

interface LoginBody {
  email?: unknown;
  password?: unknown;
}

interface LoginUserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  role: UserRole;
  is_active: number;
  can_access_pos: number;
  can_access_opname: number;
  opname_only_login: number;
}

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  if (!env.JWT_SECRET) {
    return jsonResponse(
      { error: 'Konfigurasi server belum lengkap (JWT_SECRET belum disetel).' },
      500
    );
  }

  let body: LoginBody;
  try {
    body = (await request.json()) as LoginBody;
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !password) {
    return jsonResponse({ error: 'Email dan password wajib diisi.' }, 400);
  }

  const userRow = await env.DB.prepare(
    `SELECT id, email, password_hash, full_name, role, is_active, can_access_pos, can_access_opname, opname_only_login
     FROM users
     WHERE LOWER(email) = ?
     LIMIT 1`
  )
    .bind(email)
    .first<LoginUserRow>();

  if (!userRow || userRow.is_active !== 1) {
    return jsonResponse({ error: 'Email atau password salah, atau akun tidak aktif.' }, 401);
  }

  const validPassword = await verifyPassword(password, userRow.password_hash);
  if (!validPassword) {
    return jsonResponse({ error: 'Email atau password salah, atau akun tidak aktif.' }, 401);
  }

  const nowIso = new Date().toISOString();
  const sessionId = crypto.randomUUID();
  await env.DB.prepare(
    'UPDATE users SET active_session_id = ?, last_login_at = ?, updated_at = ? WHERE id = ?'
  )
    .bind(sessionId, nowIso, nowIso, userRow.id)
    .run();

  const restrictions = await loadUserRestrictions(env.DB, userRow.id);

  const user: AuthUser = {
    id: userRow.id,
    email: userRow.email,
    full_name: userRow.full_name,
    role: userRow.role,
    is_active: userRow.is_active === 1,
    can_access_pos: userRow.can_access_pos === 1,
    can_access_opname: userRow.can_access_opname === 1,
    opname_only: userRow.opname_only_login === 1,
    restrictions,
  };

  const token = await signJwt(
    { sub: user.id, email: user.email, role: user.role, sid: sessionId },
    env.JWT_SECRET
  );

  return jsonResponse({ user }, 200, {
    'Set-Cookie': buildSessionCookie(token, request),
  });
};
