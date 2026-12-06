import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import { executeYearEndClosingD1, YearEndHttpError } from './index';

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  try {
    const result = await executeYearEndClosingD1(env.DB, data.user, body);
    return jsonResponse({ result }, 200);
  } catch (err) {
    if (err instanceof YearEndHttpError) {
      return jsonResponse({ error: err.message }, err.status);
    }
    throw err;
  }
};
