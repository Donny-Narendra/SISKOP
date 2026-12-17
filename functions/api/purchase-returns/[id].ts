import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody } from '../../lib/d1Helpers';
import { buildMarkFiscalMonthDirtyStmt, pickEarliestDate } from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import { fetchPurchaseReturnById, isValidYmd } from './index';

function extractReturnId(params: Record<string, string | string[]>): string {
  const raw = params.id;
  return typeof raw === 'string' ? raw.trim() : '';
}

export const onRequestGet: AppPagesFunction = async ({ params, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const returnId = extractReturnId(params);
  if (!returnId) {
    return jsonResponse({ error: 'ID retur pembelian harus disertakan.' }, 400);
  }

  const detail = await fetchPurchaseReturnById(env.DB, returnId);
  if (!detail) {
    return jsonResponse(
      { error: `Data retur pembelian dengan ID ${returnId} tidak ditemukan.` },
      404
    );
  }

  return jsonResponse({ data: detail }, 200);
};

export const onRequestPut: AppPagesFunction = async (context) => {
  const { params, request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const returnId = extractReturnId(params);
  if (!returnId) {
    return jsonResponse({ error: 'ID retur pembelian harus disertakan.' }, 400);
  }

  const existing = await fetchPurchaseReturnById(env.DB, returnId);
  if (!existing) {
    return jsonResponse(
      { error: `Data retur pembelian dengan ID ${returnId} tidak ditemukan.` },
      404
    );
  }

  if (existing.claim_status === 'SELESAI_DIGANTI') {
    return jsonResponse(
      { error: 'Retur pembelian yang klaimnya sudah selesai tidak dapat diubah.' },
      409
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawReason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
  if (rawReason !== undefined && rawReason.length > 0 && rawReason.length < 10) {
    return jsonResponse({ error: 'Alasan perubahan minimal 10 karakter.' }, 400);
  }

  let nextReturnNumber = existing.return_number;
  if (body.return_number !== undefined) {
    const trimmed = typeof body.return_number === 'string' ? body.return_number.trim() : '';
    if (!trimmed) {
      return jsonResponse({ error: 'Nomor retur tidak boleh kosong.' }, 400);
    }
    if (trimmed !== existing.return_number) {
      const duplicate = await env.DB.prepare(
        'SELECT id FROM purchase_returns WHERE return_number = ? AND id != ? LIMIT 1'
      )
        .bind(trimmed, returnId)
        .first<{ id: string }>();
      if (duplicate) {
        return jsonResponse(
          { error: `Nomor retur "${trimmed}" sudah digunakan.` },
          409
        );
      }
    }
    nextReturnNumber = trimmed;
  }

  let nextReturnDate = existing.return_date;
  if (body.return_date !== undefined) {
    const trimmedDate = typeof body.return_date === 'string' ? body.return_date.trim() : '';
    if (!trimmedDate || !isValidYmd(trimmedDate)) {
      return jsonResponse(
        { error: 'Format tanggal retur tidak valid. Gunakan format YYYY-MM-DD.' },
        400
      );
    }
    nextReturnDate = trimmedDate;
  }

  let nextSupplierName = existing.supplier_name;
  if (body.supplier_name !== undefined) {
    const trimmedSup = typeof body.supplier_name === 'string' ? body.supplier_name.trim() : '';
    if (!trimmedSup) {
      return jsonResponse({ error: 'Nama supplier tidak boleh kosong.' }, 400);
    }
    nextSupplierName = trimmedSup;
  }

  let nextSupplierId: string | null = existing.supplier_id ?? null;
  if (body.supplier_id !== undefined) {
    if (body.supplier_id === null || String(body.supplier_id).trim() === '') {
      nextSupplierId = null;
    } else {
      const candidateId = String(body.supplier_id).trim();
      const supRow = await env.DB.prepare('SELECT id FROM suppliers WHERE id = ? LIMIT 1')
        .bind(candidateId)
        .first<{ id: string }>();
      nextSupplierId = supRow ? supRow.id : null;
    }
  }

  const nextOriginalInvoice =
    body.original_invoice_number !== undefined
      ? typeof body.original_invoice_number === 'string' &&
        body.original_invoice_number.trim()
        ? body.original_invoice_number.trim()
        : null
      : (existing.original_invoice_number ?? null);

  const nextNotes =
    body.notes !== undefined
      ? typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : null
      : (existing.notes ?? null);

  const nowIso = new Date().toISOString();

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE purchase_returns
       SET return_number = ?,
           return_date = ?,
           supplier_id = ?,
           supplier_name = ?,
           original_invoice_number = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ? AND claim_status != 'SELESAI_DIGANTI'`
    ).bind(
      nextReturnNumber,
      nextReturnDate,
      nextSupplierId,
      nextSupplierName,
      nextOriginalInvoice,
      nextNotes,
      nowIso,
      returnId
    ),
  ];

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
    env.DB,
    pickEarliestDate(existing.return_date, nextReturnDate),
    nowIso
  );
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  statements.push(bumpSyncVersionStmt(env.DB, 'purchase_returns'));

  const batchResults = await env.DB.batch(statements);
  if (Number(batchResults[0]?.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      { error: 'Retur pembelian yang klaimnya sudah selesai tidak dapat diubah.' },
      409
    );
  }

  const updatedReturn = await fetchPurchaseReturnById(env.DB, returnId);

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'purchase_returns',
    recordId: returnId,
    entityName: 'purchase_returns',
    entityId: returnId,
    action: 'UPDATE_RETURN',
    oldData: existing,
    newData: updatedReturn,
    notes: rawReason || 'Perubahan informasi retur pembelian',
  });

  return jsonResponse({ success: true, data: updatedReturn, purchase_return: updatedReturn }, 200);
};

export const onRequestPatch = onRequestPut;
