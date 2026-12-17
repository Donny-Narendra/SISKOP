import { requireAdmin, writeAuditLog } from '../../../lib/audit';
import { jsonResponse } from '../../../lib/auth';
import { getTodayJakartaIso, parseJsonBody } from '../../../lib/d1Helpers';
import {
  buildCriticalStockDeltaUpdate,
  computeCriticalStockDelta,
} from '../../../lib/dashboardMetrics';
import { buildMarkFiscalMonthDirtyStmt } from '../../../lib/fiscalMonthlySummary';
import { bumpSyncVersionStmt } from '../../../lib/syncVersion';
import type { AppPagesFunction } from '../../../lib/types';
import {
  fetchPurchaseReturnById,
  fetchSerializedProductsByIds,
  type PurchaseReturnRow,
} from '../index';

interface ReturnItemRow {
  id: string;
  return_id: string;
  product_id: string;
  qty: number;
  cost_per_unit: number;
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { params, request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const adminErr = requireAdmin(context);
  if (adminErr) return adminErr;

  const returnId = typeof params.id === 'string' ? params.id.trim() : '';
  if (!returnId) {
    return jsonResponse({ error: 'ID retur pembelian harus disertakan.' }, 400);
  }

  const body = await parseJsonBody(request);
  const rawNotes =
    typeof body?.notes === 'string'
      ? body.notes.trim()
      : typeof body?.p_notes === 'string'
        ? body.p_notes.trim()
        : '';

  const returnRow = await env.DB.prepare(
    'SELECT * FROM purchase_returns WHERE id = ? LIMIT 1'
  )
    .bind(returnId)
    .first<PurchaseReturnRow>();

  if (!returnRow) {
    return jsonResponse(
      { error: `Data retur pembelian dengan ID ${returnId} tidak ditemukan.` },
      404
    );
  }

  if (returnRow.return_type !== 'PIUTANG_PENGGANTIAN') {
    return jsonResponse(
      {
        error: `Hanya retur bertipe PIUTANG_PENGGANTIAN yang dapat diselesaikan klaim penggantian barangnya (tipe saat ini: ${returnRow.return_type}).`,
      },
      409
    );
  }

  if (returnRow.claim_status !== 'MENUNGGU_PENGGANTIAN') {
    return jsonResponse(
      {
        error: `Status klaim retur bukan MENUNGGU_PENGGANTIAN (status saat ini: ${returnRow.claim_status}). Klaim sudah diproses sebelumnya.`,
      },
      409
    );
  }

  const itemsRes = await env.DB.prepare(
    `SELECT id, return_id, product_id, qty, cost_per_unit
     FROM purchase_return_items
     WHERE return_id = ?
     ORDER BY created_at ASC`
  )
    .bind(returnId)
    .all<ReturnItemRow>();

  const returnItems = itemsRes.results ?? [];
  const restockQtyByProduct = new Map<string, number>();
  for (const item of returnItems) {
    const qty = Number(item.qty ?? 0);
    if (qty > 0) {
      restockQtyByProduct.set(
        item.product_id,
        (restockQtyByProduct.get(item.product_id) ?? 0) + qty
      );
    }
  }

  const uniqueProductIds = Array.from(restockQtyByProduct.keys());
  let criticalStockDelta = 0;
  if (uniqueProductIds.length > 0) {
    const CHUNK = 80;
    for (let i = 0; i < uniqueProductIds.length; i += CHUNK) {
      const slice = uniqueProductIds.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(', ');
      const prodRes = await env.DB.prepare(
        `SELECT id, stock, is_active, min_stock_alert FROM products WHERE id IN (${placeholders})`
      )
        .bind(...slice)
        .all<{ id: string; stock: number; is_active: number | null; min_stock_alert: number | null }>();

      for (const prod of prodRes.results ?? []) {
        const addedQty = restockQtyByProduct.get(prod.id) ?? 0;
        const prevStock = Number(prod.stock ?? 0);
        criticalStockDelta += computeCriticalStockDelta(
          { isActive: prod.is_active, stock: prevStock, minStockAlert: prod.min_stock_alert },
          { isActive: prod.is_active, stock: prevStock + addedQty, minStockAlert: prod.min_stock_alert }
        );
      }
    }
  }

  const nowIso = new Date().toISOString();
  const txDate = getTodayJakartaIso();

  const existingNotes = returnRow.notes || null;
  const updatedNotes = rawNotes
    ? `${existingNotes ? `${existingNotes} | ` : ''}Diterima: ${rawNotes}`
    : existingNotes;

  const statements: D1PreparedStatement[] = [
    // Guard atomik: jika return_type / claim_status berubah secara konkuren, CASE menghasilkan NULL
    // sehingga NOT NULL constraint pada claim_status membatalkan seluruh batch (anti double-restock).
    env.DB.prepare(
      `UPDATE purchase_returns
       SET claim_status = CASE
             WHEN return_type = 'PIUTANG_PENGGANTIAN' AND claim_status = 'MENUNGGU_PENGGANTIAN'
             THEN 'SELESAI_DIGANTI'
             ELSE NULL
           END,
           replacement_received_at = ?,
           notes = ?,
           updated_at = ?
       WHERE id = ?`
    ).bind(nowIso, updatedNotes, nowIso, returnId),
  ];

  let totalRestockedQty = 0;
  for (const item of returnItems) {
    const qty = Number(item.qty ?? 0);
    const unitCost = Number(item.cost_per_unit ?? 0);
    totalRestockedQty += qty;

    statements.push(
      env.DB.prepare(
        `UPDATE products
         SET stock = stock + ?,
             updated_at = ?
         WHERE id = ?`
      ).bind(qty, nowIso, item.product_id)
    );

    const movementNotes = rawNotes
      ? `Penerimaan Pengganti Retur (${returnRow.return_number}): ${rawNotes}`
      : `Penerimaan Pengganti Retur (${returnRow.return_number})`;

    statements.push(
      env.DB.prepare(
        `INSERT INTO stock_movements (
           id, product_id, movement_type, qty_in, qty_out, unit_cost,
           reference_id, reference_no, supplier_invoice_number,
           transaction_date, notes, created_by, created_at
         ) VALUES (?, ?, 'restock', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        crypto.randomUUID(),
        item.product_id,
        qty,
        unitCost,
        returnId,
        returnRow.return_number,
        returnRow.original_invoice_number ?? null,
        txDate,
        movementNotes,
        data.user.id,
        nowIso
      )
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, txDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  if (criticalStockDelta !== 0) {
    statements.push(buildCriticalStockDeltaUpdate(env.DB, criticalStockDelta, nowIso));
  }

  if (returnItems.length > 0 && totalRestockedQty > 0) {
    statements.push(bumpSyncVersionStmt(env.DB, 'products'));
  }

  statements.push(bumpSyncVersionStmt(env.DB, 'purchase_returns'));

  try {
    const batchResults = await env.DB.batch(statements);
    if (Number(batchResults[0]?.meta?.changes ?? 0) === 0) {
      return jsonResponse(
        { error: `Data retur pembelian dengan ID ${returnId} tidak ditemukan.` },
        404
      );
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('NOT NULL constraint failed: purchase_returns.claim_status') ||
      msg.includes('CHECK constraint failed')
    ) {
      return jsonResponse(
        {
          error:
            'Status klaim retur bukan MENUNGGU_PENGGANTIAN. Klaim sudah diproses sebelumnya.',
        },
        409
      );
    }
    throw err;
  }

  const [updatedProducts, updatedReturn] = await Promise.all([
    fetchSerializedProductsByIds(env.DB, uniqueProductIds),
    fetchPurchaseReturnById(env.DB, returnId),
  ]);

  const auditResult = await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'purchase_returns',
    recordId: returnId,
    entityName: 'purchase_returns',
    entityId: returnId,
    action: 'COMPLETE_CLAIM',
    oldData: returnRow,
    newData: {
      claim_status: 'SELESAI_DIGANTI',
      replacement_received_at: nowIso,
      items_restocked: returnItems.length,
      total_restocked_qty: totalRestockedQty,
    },
    notes:
      rawNotes ||
      'Barang pengganti dari supplier telah diterima dan stok ditambahkan kembali ke inventori',
  });

  return jsonResponse(
    {
      success: true,
      return_id: returnId,
      claim_status: 'SELESAI_DIGANTI',
      items_restocked: returnItems.length,
      total_restocked_qty: totalRestockedQty,
      audit_log_id: auditResult.id ?? null,
      completed_at: nowIso,
      purchase_return: updatedReturn,
      updated_products: updatedProducts,
    },
    200
  );
};
