import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildMarkFiscalMonthDirtyStmt,
  isValidYmd,
} from '../../lib/fiscalMonthlySummary';
import { getTodayWib } from '../../lib/dashboardMetrics';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface PurchaseRow {
  id: string;
  invoice_number: string | null;
  supplier_name: string | null;
  purchase_date: string;
  total_amount: number;
  payment_status: string;
  notes: string | null;
}

/**
 * PATCH /api/purchases/:id
 * Pelunasan hutang faktur pembelian kredit secara atomik (env.DB.batch()):
 * - Dirty-check `WHERE id = ? AND LOWER(payment_status) != 'paid'` agar idempoten & bebas double cash_flow.
 * - Mencatat arus kas keluar ('out', 'Pembelian Stok') sesuai `payment_date` / `transaction_date`.
 * - Menandai fiscal month dirty dan mem-bump sync_versions('purchases').
 * - 0 penulisan ke audit_logs.
 */
export const onRequestPatch: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, params, request, data } = context;
  const purchaseId = typeof params?.id === 'string' ? params.id.trim() : '';
  if (!purchaseId) {
    return jsonResponse({ error: 'ID faktur pembelian wajib diisi.' }, 400);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Body JSON tidak valid.' }, 400);
  }

  const nextStatus =
    typeof body.payment_status === 'string' && body.payment_status.trim()
      ? body.payment_status.trim().toLowerCase()
      : 'paid';
  if (nextStatus !== 'paid') {
    return jsonResponse(
      { error: 'Hanya pelunasan ke status paid yang didukung oleh endpoint ini.' },
      400
    );
  }

  const existing = await env.DB.prepare(
    `SELECT id, invoice_number, supplier_name, purchase_date, total_amount, payment_status, notes
     FROM purchases
     WHERE id = ?
     LIMIT 1`
  )
    .bind(purchaseId)
    .first<PurchaseRow>();

  if (!existing) {
    return jsonResponse({ error: 'Faktur pembelian tidak ditemukan.' }, 404);
  }

  if (String(existing.payment_status || '').toLowerCase() === 'paid') {
    return jsonResponse(
      { error: `Faktur ${existing.invoice_number || existing.id} sudah berstatus lunas.` },
      409
    );
  }

  const rawDate = body.payment_date ?? body.transaction_date;
  const txDate = isValidYmd(rawDate) ? String(rawDate).trim() : getTodayWib();
  const requestedAmount =
    body.paid_amount !== undefined ? toIntRupiah(body.paid_amount, 0) : 0;
  const settlementAmount =
    requestedAmount > 0 ? requestedAmount : Math.max(0, toIntRupiah(existing.total_amount, 0));
  const recordCashFlow = body.record_cash_flow !== false;
  const nowIso = new Date().toISOString();

  const updatedNote =
    typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim()
      : existing.notes;

  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE purchases
       SET payment_status = 'paid',
           notes = ?,
           updated_at = ?
       WHERE id = ? AND LOWER(payment_status) != 'paid'`
    ).bind(updatedNote, nowIso, purchaseId),
  ];

  let cashFlowId: string | null = null;
  if (recordCashFlow && settlementAmount > 0) {
    cashFlowId = crypto.randomUUID();
    const invLabel = existing.invoice_number || existing.id;
    const supLabel = existing.supplier_name ? ` - ${existing.supplier_name}` : '';
    stmts.push(
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'out', ?, 'Pembelian Stok', ?, ?, ?, ?, ?)`
      ).bind(
        cashFlowId,
        settlementAmount,
        purchaseId,
        `Pelunasan Hutang Pembelian ${invLabel}${supLabel}`,
        txDate,
        data.user!.id,
        nowIso
      )
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso);
  if (dirtyStmt) stmts.push(dirtyStmt);
  stmts.push(bumpSyncVersionStmt(env.DB, 'purchases'));

  await env.DB.batch(stmts);

  return jsonResponse(
    {
      success: true,
      purchase: {
        ...existing,
        payment_status: 'paid',
        notes: updatedNote,
        updated_at: nowIso,
      },
      settled_amount: settlementAmount,
      payment_date: txDate,
      cash_flow_id: cashFlowId,
    },
    200
  );
};
