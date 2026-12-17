import { requireAdmin } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import { parseJsonBody } from '../../../lib/d1Helpers';
import type { AppPagesFunction } from '../../../lib/types';

/**
 * POST /api/loans/:id/reject
 * Menolak pengajuan pinjaman berstatus 'pending' (khusus admin, 0 writes audit_logs).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const id = String(context.params.id || '').trim();
  if (!id) {
    return jsonResponse({ error: 'ID pinjaman tidak valid.' }, 400);
  }

  const existing = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  if (!existing) {
    return jsonResponse({ error: 'Pinjaman tidak ditemukan.' }, 404);
  }

  if (String(existing.status || '').trim().toLowerCase() !== 'pending') {
    return jsonResponse(
      {
        error: `Pengajuan pinjaman berstatus '${String(existing.status)}' tidak dapat ditolak karena tidak berstatus pending.`,
      },
      409
    );
  }

  const body = await parseJsonBody(context.request);
  const reason = String(body?.reason ?? body?.rejection_reason ?? body?.notes ?? '').trim();
  const existingNotes = String(existing.notes || '').trim();
  const nextNotes = reason
    ? existingNotes
      ? `${existingNotes} | [DITOLAK] ${reason}`
      : `[DITOLAK] ${reason}`
    : existingNotes || null;

  const nowIso = new Date().toISOString();

  const updateRes = await context.env.DB.prepare(
    `UPDATE loans
     SET status = 'rejected', notes = ?, updated_at = ?
     WHERE id = ? AND status = 'pending'`
  )
    .bind(nextNotes, nowIso, id)
    .run();

  if (Number(updateRes.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      {
        error: 'Pengajuan pinjaman sudah diproses atau tidak lagi berstatus pending.',
      },
      409
    );
  }

  const updated = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  return jsonResponse({ success: true, loan: updated }, 200);
};
