import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import { parseJsonBody } from '../../../lib/d1Helpers';
import type { AppPagesFunction } from '../../../lib/types';

/**
 * POST /api/loans/:id/reject
 * Menolak pengajuan pinjaman berstatus 'pending' (khusus admin).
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
  const reason = String(body?.reason ?? body?.notes ?? '').trim();
  const existingNotes = String(existing.notes || '').trim();
  const nextNotes = reason
    ? existingNotes
      ? `${existingNotes} | [DITOLAK] ${reason}`
      : `[DITOLAK] ${reason}`
    : existingNotes || null;

  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `UPDATE loans
     SET status = 'rejected', notes = ?, updated_at = ?
     WHERE id = ?`
  )
    .bind(nextNotes, nowIso, id)
    .run();

  const updated = await context.env.DB.prepare('SELECT * FROM loans WHERE id = ? LIMIT 1')
    .bind(id)
    .first<Record<string, unknown>>();

  await writeAuditLog(context.env.DB, {
    userId: context.data.user!.id,
    userEmail: context.data.user!.email,
    performerName: context.data.user!.full_name,
    tableName: 'loans',
    recordId: id,
    action: 'REJECT',
    oldData: existing,
    newData: updated,
    notes: reason || `Penolakan pengajuan pinjaman ${String(existing.loan_number || id)}`,
  });

  return jsonResponse({ success: true, loan: updated }, 200);
};
