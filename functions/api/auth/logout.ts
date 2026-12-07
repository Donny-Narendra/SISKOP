import {
  buildClearSessionCookie,
  getSessionTokenFromRequest,
  jsonResponse,
  verifyJwt,
} from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestPost: AppPagesFunction = async ({ request, env }) => {
  const token = getSessionTokenFromRequest(request);
  if (token && env.JWT_SECRET) {
    try {
      const payload = await verifyJwt(token, env.JWT_SECRET);
      if (payload) {
        await env.DB.prepare(
          'UPDATE users SET active_session_id = NULL WHERE id = ? AND active_session_id = ?'
        )
          .bind(payload.sub, payload.sid)
          .run();
      }
    } catch (err) {
      console.warn('[Logout] Gagal membersihkan active_session_id:', err);
    }
  }

  return jsonResponse({ ok: true }, 200, {
    'Set-Cookie': buildClearSessionCookie(request),
  });
};
