import { jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestGet: AppPagesFunction = async ({ data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  return jsonResponse({ user: data.user }, 200);
};
