import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso } from '../../lib/d1Helpers';
import {
  findFlexibleCreditById,
  serializeFlexibleCreditResponse,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';

/**
 * GET /api/flexible-credits/:id
 * Mengembalikan detail lengkap 1 siklus piutang bergulir beserta array `additions`,
 * `installments` (Angsuran ke-n), `monthly_summary`, `yearly_summary`, dan flag `is_overdue`.
 */
export const onRequestGet: AppPagesFunction = async ({ params, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const creditId = typeof params?.id === 'string' ? params.id.trim() : '';
  if (!creditId) {
    return jsonResponse({ error: 'ID siklus piutang bergulir wajib diisi.' }, 400);
  }

  const row = await findFlexibleCreditById(env.DB, creditId);
  if (!row) {
    return jsonResponse({ error: 'Siklus piutang bergulir tidak ditemukan.' }, 404);
  }

  const serialized = serializeFlexibleCreditResponse(row, {
    asOfDate: getTodayJakartaIso(),
  });

  return jsonResponse(
    {
      credit: serialized,
      flexible_credit: serialized,
    },
    200,
    { 'Cache-Control': 'no-store' }
  );
};
