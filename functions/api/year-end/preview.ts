import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';
import {
  computeYearEndPreviewD1,
  parseYearEndPreviewOptionsFromUrl,
} from './index';

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawYear = url.searchParams.get('year');
  const today = getTodayJakartaIso();
  const fiscalYear =
    rawYear !== null && rawYear.trim() !== ''
      ? Math.trunc(Number(rawYear))
      : Number(today.slice(0, 4));

  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    return jsonResponse({ error: 'Parameter year tidak valid (wajib 2000-2100).' }, 400);
  }

  const parsed = parseYearEndPreviewOptionsFromUrl(url);
  if (parsed.error) {
    return jsonResponse({ error: parsed.error }, 400);
  }

  const preview = await computeYearEndPreviewD1(
    env.DB,
    fiscalYear,
    parsed.options
  );

  return jsonResponse({ preview }, 200);
};
