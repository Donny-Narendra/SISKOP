import {
  buildSessionCookie,
  hashPassword,
  jsonResponse,
  signJwt,
} from '../../lib/auth';
import type { AppPagesFunction, AuthUser } from '../../lib/types';

interface SetupBody {
  email?: unknown;
  password?: unknown;
  full_name?: unknown;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const onRequestGet: AppPagesFunction = async ({ env }) => {
  const row = await env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{
    count: number;
  }>();
  const count = Number(row?.count ?? 0);
  return jsonResponse({ needsSetup: count === 0 }, 200);
};

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  if (!env.JWT_SECRET) {
    return jsonResponse(
      { error: 'Konfigurasi server belum lengkap (JWT_SECRET belum disetel).' },
      500
    );
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{
    count: number;
  }>();
  if (Number(countRow?.count ?? 0) > 0) {
    return jsonResponse(
      { error: 'Setup awal sudah selesai. Akun admin sudah terdaftar.' },
      403
    );
  }

  let body: SetupBody;
  try {
    body = (await request.json()) as SetupBody;
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';

  if (!email || !EMAIL_REGEX.test(email)) {
    return jsonResponse({ error: 'Alamat email tidak valid.' }, 400);
  }
  if (password.length < 8) {
    return jsonResponse({ error: 'Password minimal harus 8 karakter.' }, 400);
  }
  if (!fullName) {
    return jsonResponse({ error: 'Nama lengkap wajib diisi.' }, 400);
  }

  const id = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const nowIso = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO users (id, email, password_hash, full_name, role, is_active, active_session_id, last_login_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', 1, ?, ?, ?, ?)`
  )
    .bind(id, email, passwordHash, fullName, sessionId, nowIso, nowIso, nowIso)
    .run();

  const user: AuthUser = {
    id,
    email,
    full_name: fullName,
    role: 'admin',
    is_active: true,
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
  };

  const token = await signJwt(
    { sub: user.id, email: user.email, role: user.role, sid: sessionId },
    env.JWT_SECRET
  );

  return jsonResponse({ user }, 201, {
    'Set-Cookie': buildSessionCookie(token, request),
  });
};
