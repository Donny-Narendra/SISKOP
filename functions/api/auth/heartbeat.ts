import {
  buildClearSessionCookie,
  getSessionTokenFromRequest,
  jsonResponse,
  SESSION_REPLACED_CODE,
  SESSION_REPLACED_MESSAGE,
  verifyJwt,
} from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestGet: AppPagesFunction = async ({ request, env }) => {
  if (!env.JWT_SECRET) {
    return jsonResponse(
      { error: 'Konfigurasi server belum lengkap (JWT_SECRET belum disetel).' },
      500,
      { 'Cache-Control': 'no-store' }
    );
  }

  const token = getSessionTokenFromRequest(request);
  if (!token) {
    return jsonResponse(
      { error: 'Unauthorized: Sesi tidak ditemukan.', code: 'SESSION_INVALID' },
      401,
      {
        'Set-Cookie': buildClearSessionCookie(request),
        'Cache-Control': 'no-store',
      }
    );
  }

  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload) {
    return jsonResponse(
      { error: 'Unauthorized: Sesi tidak valid.', code: 'SESSION_INVALID' },
      401,
      {
        'Set-Cookie': buildClearSessionCookie(request),
        'Cache-Control': 'no-store',
      }
    );
  }

  const row = await env.DB.prepare(
    'SELECT id, active_session_id, is_active FROM users WHERE id = ? LIMIT 1'
  )
    .bind(payload.sub)
    .first<{
      id: string;
      active_session_id: string | null;
      is_active: number;
    }>();

  if (!row || row.is_active !== 1) {
    return jsonResponse(
      { error: 'Akun tidak ditemukan atau nonaktif.', code: 'ACCOUNT_INACTIVE' },
      401,
      {
        'Set-Cookie': buildClearSessionCookie(request),
        'Cache-Control': 'no-store',
      }
    );
  }

  if (!row.active_session_id || row.active_session_id !== payload.sid) {
    return jsonResponse(
      { error: SESSION_REPLACED_MESSAGE, code: SESSION_REPLACED_CODE },
      401,
      {
        'Set-Cookie': buildClearSessionCookie(request),
        'Cache-Control': 'no-store',
      }
    );
  }

  return jsonResponse({ ok: true, active: true }, 200, {
    'Cache-Control': 'no-store',
  });
};
