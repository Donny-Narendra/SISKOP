import {
  buildClearSessionCookie,
  getSessionTokenFromRequest,
  jsonResponse,
  loadUserRestrictions,
  SESSION_REPLACED_CODE,
  SESSION_REPLACED_MESSAGE,
  verifyJwt,
} from '../lib/auth';
import type { AppPagesFunction, UserRole } from '../lib/types';

const PUBLIC_API_PATHS = new Set<string>([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/setup',
  '/api/auth/heartbeat',
]);

function normalizePath(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]' ||
    normalized === '0.0.0.0' ||
    normalized.endsWith('.local')
  ) {
    return true;
  }
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(normalized)) {
    return true;
  }
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(normalized)) {
    return true;
  }
  return false;
}

export function resolveServerDbEnv(
  request: Request,
  env?: Record<string, unknown>
): 'local' | 'remote' {
  const explicit = typeof env?.DB_ENV === 'string' ? env.DB_ENV.trim().toLowerCase() : '';
  if (explicit === 'local' || explicit === 'remote') {
    return explicit;
  }

  let hostname = '';
  try {
    hostname = new URL(request.url).hostname.toLowerCase();
  } catch {
    hostname = '';
  }

  const hasCfRay = Boolean(request.headers.get('cf-ray'));
  const isCfPages = String(env?.CF_PAGES ?? '') === '1';

  if (hostname && isLocalHostname(hostname) && !hasCfRay && !isCfPages) {
    return 'local';
  }

  return 'remote';
}

function withDbEnvHeader(response: Response, dbEnv: 'local' | 'remote'): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Siskop-Db-Env', dbEnv);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const onRequest: AppPagesFunction = async (context) => {
  const { request, env } = context;
  const dbEnv = resolveServerDbEnv(request, env as unknown as Record<string, unknown>);

  try {
    if (request.method === 'OPTIONS') {
      const origin = request.headers.get('Origin');
      const headers = new Headers({
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'X-Siskop-Db-Env': dbEnv,
      });
      if (origin) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
        headers.set('Vary', 'Origin');
      }
      return new Response(null, { status: 204, headers });
    }

    const pathname = normalizePath(new URL(request.url).pathname);
    if (
      PUBLIC_API_PATHS.has(pathname) ||
      (pathname === '/api/settings' && request.method === 'GET')
    ) {
      const response = await context.next();
      return withDbEnvHeader(response, dbEnv);
    }

    if (!env.JWT_SECRET) {
      return jsonResponse(
        { error: 'Konfigurasi server belum lengkap (JWT_SECRET belum disetel).' },
        500
      );
    }

    const token = getSessionTokenFromRequest(request);
    if (!token) {
      return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
    }

    const payload = await verifyJwt(token, env.JWT_SECRET);
    if (!payload) {
      return jsonResponse({ error: 'Unauthorized: Token sesi tidak valid atau kedaluwarsa.' }, 401);
    }

    const userRow = await env.DB.prepare(
      `SELECT id, email, full_name, role, is_active, can_access_pos, can_access_opname, opname_only_login, active_session_id
       FROM users
       WHERE id = ?
       LIMIT 1`
    )
      .bind(payload.sub)
      .first<{
        id: string;
        email: string;
        full_name: string;
        role: UserRole;
        is_active: number;
        can_access_pos: number;
        can_access_opname: number;
        opname_only_login: number;
        active_session_id: string | null;
      }>();

    if (!userRow || userRow.is_active !== 1) {
      return jsonResponse({ error: 'Unauthorized: Akun tidak ditemukan atau nonaktif.' }, 401, {
        'Set-Cookie': buildClearSessionCookie(request),
      });
    }

    if (!userRow.active_session_id || userRow.active_session_id !== payload.sid) {
      return jsonResponse(
        { error: SESSION_REPLACED_MESSAGE, code: SESSION_REPLACED_CODE },
        401,
        {
          'Set-Cookie': buildClearSessionCookie(request),
        }
      );
    }

    const restrictions = await loadUserRestrictions(env.DB, userRow.id);

    context.data.sessionId = payload.sid;
    context.data.user = {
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

    const response = await context.next();
    return withDbEnvHeader(response, dbEnv);
  } catch (err) {
    console.error('[API Middleware Error]', err);
    return withDbEnvHeader(
      jsonResponse({ error: 'Terjadi kesalahan internal pada server.' }, 500),
      dbEnv
    );
  }
};
