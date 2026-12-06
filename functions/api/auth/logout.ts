import { buildClearSessionCookie, jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestPost: AppPagesFunction = async ({ request }) => {
  return jsonResponse({ ok: true }, 200, {
    'Set-Cookie': buildClearSessionCookie(request),
  });
};
