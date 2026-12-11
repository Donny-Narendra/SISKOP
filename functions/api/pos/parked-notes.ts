import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import {
  buildParkedNotesDeltaUpdate,
  computeCriticalStockDelta,
  safeRunDashboardStatement,
} from '../../lib/dashboardMetrics';
import type { AppPagesFunction } from '../../lib/types';

interface ParkedNoteRow {
  id: string;
  note_number: string;
  member_id: string | null;
  cashier_id: string | null;
  items_json: string;
  subtotal: number;
  discount: number;
  total_amount: number;
  status: 'parked' | 'resumed' | 'expired' | 'cancelled';
  expires_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  member_nama: string | null;
  member_nrp: string | null;
  member_satker: string | null;
  cashier_name: string | null;
}

interface StoredParkedItem {
  product_id: string;
  product_name: string;
  qty: number;
  quantity: number;
  price: number;
  unit_price: number;
  unit?: string;
  stock_reserved?: boolean;
}

function parseParkedItems(rawJson: string): StoredParkedItem[] {
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      const qty = Math.max(0, toIntRupiah(obj.qty ?? obj.quantity, 0));
      const price = Math.max(0, toIntRupiah(obj.price ?? obj.unit_price, 0));
      return {
        product_id: String(obj.product_id ?? obj.id ?? '').trim(),
        product_name: String(obj.product_name ?? obj.name ?? 'Produk').trim(),
        qty,
        quantity: qty,
        price,
        unit_price: price,
        unit: typeof obj.unit === 'string' ? obj.unit : 'pcs',
        stock_reserved: Boolean(obj.stock_reserved),
      };
    });
  } catch {
    return [];
  }
}

function serializeParkedNote(row: ParkedNoteRow, nowIso: string) {
  const items = parseParkedItems(row.items_json);
  const isExpired = Boolean(row.expires_at && row.expires_at < nowIso);
  const memberName = row.member_id
    ? `${row.member_nama || 'Anggota'}${row.member_nrp ? ` (${row.member_nrp})` : ''}`
    : null;

  return {
    id: row.id,
    note_number: row.note_number,
    sale_number: row.note_number,
    member_id: row.member_id ?? null,
    member_name: memberName,
    anggota: row.member_id
      ? {
          id: row.member_id,
          nama: row.member_nama,
          nrp: row.member_nrp,
          satker: row.member_satker,
        }
      : null,
    cashier_id: row.cashier_id ?? null,
    cashier_name: row.cashier_name ?? null,
    subtotal: Number(row.subtotal ?? 0),
    discount: Number(row.discount ?? 0),
    total_amount: Number(row.total_amount ?? 0),
    status: row.status,
    expires_at: row.expires_at ?? null,
    is_expired: isExpired,
    notes: row.notes ?? null,
    customer_note: row.notes ?? null,
    items,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const cleanupExpired = url.searchParams.get('cleanup_expired') === 'true';
  const nowIso = new Date().toISOString();
  let cleanedCount = 0;

  if (cleanupExpired) {
    const expiredRes = await env.DB.prepare(
      `SELECT id, items_json
       FROM parked_notes
       WHERE status = 'parked' AND expires_at IS NOT NULL AND expires_at < ?`
    )
      .bind(nowIso)
      .all<{ id: string; items_json: string }>();

    const expiredRows = expiredRes.results ?? [];
    if (expiredRows.length > 0) {
      const statements: D1PreparedStatement[] = [];
      const restoredByProduct = new Map<string, number>();
      for (const exp of expiredRows) {
        statements.push(
          env.DB.prepare(
            `UPDATE parked_notes
             SET status = 'expired', updated_at = ?
             WHERE id = ? AND status = 'parked'`
          ).bind(nowIso, exp.id)
        );
        const items = parseParkedItems(exp.items_json);
        for (const it of items) {
          if (it.stock_reserved && it.product_id && it.qty > 0) {
            restoredByProduct.set(
              it.product_id,
              (restoredByProduct.get(it.product_id) || 0) + it.qty
            );
            statements.push(
              env.DB.prepare(
                `UPDATE products
                 SET stock = stock + ?, updated_at = ?
                 WHERE id = ?`
              ).bind(it.qty, nowIso, it.product_id)
            );
          }
        }
      }

      let criticalStockDelta = 0;
      if (restoredByProduct.size > 0) {
        const productIds = Array.from(restoredByProduct.keys());
        const CHUNK_SIZE = 80;
        for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
          const slice = productIds.slice(i, i + CHUNK_SIZE);
          const placeholders = slice.map(() => '?').join(', ');
          const prodRes = await env.DB.prepare(
            `SELECT id, stock, min_stock_alert, is_active FROM products WHERE id IN (${placeholders})`
          )
            .bind(...slice)
            .all<{ id: string; stock: number; min_stock_alert: number | null; is_active: number }>();

          for (const p of prodRes.results ?? []) {
            const restoredQty = restoredByProduct.get(p.id) || 0;
            const prevStock = Number(p.stock ?? 0);
            criticalStockDelta += computeCriticalStockDelta(
              { isActive: p.is_active, stock: prevStock, minStockAlert: p.min_stock_alert },
              { isActive: p.is_active, stock: prevStock + restoredQty, minStockAlert: p.min_stock_alert }
            );
          }
        }
      }

      await executeChunkedBatch(env.DB, statements);
      cleanedCount = expiredRows.length;
      await safeRunDashboardStatement(
        buildParkedNotesDeltaUpdate(env.DB, {
          parkedDelta: -cleanedCount,
          criticalStockDelta,
          nowIso,
        })
      );
    }
  }

  const res = await env.DB.prepare(
    `SELECT
       pn.*,
       a.nama AS member_nama,
       a.nrp AS member_nrp,
       a.satker AS member_satker,
       u.full_name AS cashier_name
     FROM parked_notes pn
     LEFT JOIN anggota a ON a.id = pn.member_id
     LEFT JOIN users u ON u.id = pn.cashier_id
     WHERE pn.status = 'parked'
     ORDER BY pn.created_at DESC`
  ).all<ParkedNoteRow>();

  const parkedNotes = (res.results ?? []).map((row) => serializeParkedNote(row, nowIso));
  return jsonResponse({ parkedNotes, cleanedCount, total: parkedNotes.length }, 200);
};

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses kasir POS.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawItems = Array.isArray(body.items)
    ? body.items
    : Array.isArray(body.cart)
    ? body.cart
    : [];

  if (rawItems.length === 0) {
    return jsonResponse({ error: 'Keranjang belanja tidak boleh kosong.' }, 400);
  }

  const reserveStock = body.reserve_stock !== false;
  const normalizedItems: StoredParkedItem[] = [];
  const qtyByProduct = new Map<string, number>();

  for (const raw of rawItems) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const productId = String(obj.product_id ?? obj.id ?? '').trim();
    const qty = toIntRupiah(obj.qty ?? obj.quantity, 0);
    const price = Math.max(0, toIntRupiah(obj.price ?? obj.unit_price, 0));
    const productName = String(obj.product_name ?? obj.name ?? 'Produk').trim();
    const unit = typeof obj.unit === 'string' && obj.unit.trim() ? obj.unit.trim() : 'pcs';

    if (!productId || qty <= 0) {
      return jsonResponse(
        { error: 'Setiap item pada nota pending harus memiliki product_id dan qty > 0.' },
        400
      );
    }

    normalizedItems.push({
      product_id: productId,
      product_name: productName,
      qty,
      quantity: qty,
      price,
      unit_price: price,
      unit,
      stock_reserved: reserveStock,
    });

    qtyByProduct.set(productId, (qtyByProduct.get(productId) || 0) + qty);
  }

  // Validate products and stock availability when reserving stock
  let criticalStockDelta = 0;
  if (reserveStock) {
    const productIds = Array.from(qtyByProduct.keys());
    const prodMap = new Map<
      string,
      { id: string; name: string; stock: number; min_stock_alert: number | null; is_active: number }
    >();
    const CHUNK_SIZE = 80;
    for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
      const slice = productIds.slice(i, i + CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      const prodRes = await env.DB.prepare(
        `SELECT id, name, stock, min_stock_alert, is_active FROM products WHERE id IN (${placeholders})`
      )
        .bind(...slice)
        .all<{
          id: string;
          name: string;
          stock: number;
          min_stock_alert: number | null;
          is_active: number;
        }>();

      for (const p of prodRes.results ?? []) {
        prodMap.set(p.id, p);
      }
    }

    for (const [pid, neededQty] of qtyByProduct.entries()) {
      const prod = prodMap.get(pid);
      if (!prod) {
        return jsonResponse({ error: `Produk dengan ID ${pid} tidak ditemukan.` }, 404);
      }
      const prevStock = Number(prod.stock ?? 0);
      if (prevStock < neededQty) {
        return jsonResponse(
          {
            error: `Stok produk "${prod.name}" tidak mencukupi untuk ditahan. Tersedia: ${prod.stock}, diminta: ${neededQty}.`,
          },
          409
        );
      }
      criticalStockDelta += computeCriticalStockDelta(
        { isActive: prod.is_active, stock: prevStock, minStockAlert: prod.min_stock_alert },
        {
          isActive: prod.is_active,
          stock: prevStock - neededQty,
          minStockAlert: prod.min_stock_alert,
        }
      );
    }
  }

  const posSettings = await env.DB.prepare(
    'SELECT max_hold_duration_minutes, member_discount_percentage FROM pos_settings WHERE id = 1 LIMIT 1'
  ).first<{ max_hold_duration_minutes: number; member_discount_percentage: number }>();

  const holdMinutes = Math.max(1, Number(posSettings?.max_hold_duration_minutes ?? 120));
  const discountPct = Number(posSettings?.member_discount_percentage ?? 5);

  const memberId =
    typeof body.member_id === 'string' && body.member_id.trim()
      ? body.member_id.trim()
      : typeof body.memberId === 'string' && body.memberId.trim()
      ? body.memberId.trim()
      : null;

  let memberRow: { id: string; nama: string; nrp: string; satker: string | null } | null = null;
  if (memberId) {
    memberRow = await env.DB.prepare(
      'SELECT id, nama, nrp, satker FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<{ id: string; nama: string; nrp: string; satker: string | null }>();
    if (!memberRow) {
      return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
    }
  }

  const computedSubtotal = normalizedItems.reduce((sum, it) => sum + it.qty * it.price, 0);
  const subtotal =
    body.subtotal !== undefined ? Math.max(0, toIntRupiah(body.subtotal, computedSubtotal)) : computedSubtotal;
  const defaultDiscount = memberId ? Math.round((subtotal * discountPct) / 100) : 0;
  const discount =
    body.discount !== undefined ? Math.max(0, toIntRupiah(body.discount, defaultDiscount)) : defaultDiscount;
  const totalAmount =
    body.total_amount !== undefined || body.totalAmount !== undefined
      ? Math.max(0, toIntRupiah(body.total_amount ?? body.totalAmount, Math.max(0, subtotal - discount)))
      : Math.max(0, subtotal - discount);

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + holdMinutes * 60 * 1000).toISOString();
  const noteId = crypto.randomUUID();
  const noteNumber = `HOLD-${Date.now().toString().slice(-8)}-${Math.floor(10 + Math.random() * 90)}`;
  const notes =
    typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim()
      : typeof body.customer_note === 'string' && body.customer_note.trim()
      ? body.customer_note.trim()
      : memberRow
      ? `Member: ${memberRow.nama}`
      : 'Pelanggan Umum';

  const statements: D1PreparedStatement[] = [];
  if (reserveStock) {
    for (const [pid, neededQty] of qtyByProduct.entries()) {
      statements.push(
        env.DB.prepare(
          `UPDATE products
           SET stock = CASE WHEN stock >= ? THEN stock - ? ELSE NULL END,
               updated_at = ?
           WHERE id = ?`
        ).bind(neededQty, neededQty, nowIso, pid)
      );
    }
  }

  statements.push(
    env.DB.prepare(
      `INSERT INTO parked_notes (
         id, note_number, member_id, cashier_id, items_json,
         subtotal, discount, total_amount, status, expires_at, notes,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'parked', ?, ?, ?, ?)`
    ).bind(
      noteId,
      noteNumber,
      memberId,
      data.user.id,
      JSON.stringify(normalizedItems),
      subtotal,
      discount,
      totalAmount,
      expiresAt,
      notes,
      nowIso,
      nowIso
    )
  );

  statements.push(
    buildParkedNotesDeltaUpdate(env.DB, {
      parkedDelta: 1,
      criticalStockDelta,
      nowIso,
    })
  );

  try {
    await env.DB.batch(statements);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('NOT NULL constraint failed: products.stock')) {
      return jsonResponse(
        { error: 'Stok salah satu produk tidak mencukupi (konflik transaksi bersamaan).' },
        409
      );
    }
    throw err;
  }

  const parkedNote = serializeParkedNote(
    {
      id: noteId,
      note_number: noteNumber,
      member_id: memberId,
      cashier_id: data.user.id,
      items_json: JSON.stringify(normalizedItems),
      subtotal,
      discount,
      total_amount: totalAmount,
      status: 'parked',
      expires_at: expiresAt,
      notes,
      created_at: nowIso,
      updated_at: nowIso,
      member_nama: memberRow?.nama ?? null,
      member_nrp: memberRow?.nrp ?? null,
      member_satker: memberRow?.satker ?? null,
      cashier_name: data.user.full_name,
    },
    nowIso
  );

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'parked_notes',
    recordId: noteId,
    action: 'PARK_NOTE',
    newData: { note_number: noteNumber, total_amount: totalAmount, reserve_stock: reserveStock, item_count: normalizedItems.length },
    notes: `Tahan transaksi POS ${noteNumber} (${normalizedItems.length} item)`,
  });

  return jsonResponse({ parkedNote }, 201);
};

export const onRequestDelete: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses kasir POS.' },
      403
    );
  }

  const url = new URL(request.url);
  let id = (url.searchParams.get('id') || '').trim();
  let actionParam = (url.searchParams.get('action') || '').trim().toLowerCase();

  if (!id || !actionParam) {
    const body = await parseJsonBody(request);
    if (body) {
      if (!id && typeof body.id === 'string') id = body.id.trim();
      if (!actionParam && typeof body.action === 'string') {
        actionParam = body.action.trim().toLowerCase();
      }
    }
  }

  if (!id) {
    return jsonResponse({ error: 'ID nota pending wajib diisi.' }, 400);
  }

  const action: 'resume' | 'cancel' = actionParam === 'resume' ? 'resume' : 'cancel';
  const nextStatus: 'resumed' | 'cancelled' = action === 'resume' ? 'resumed' : 'cancelled';

  const existing = await env.DB.prepare(
    'SELECT * FROM parked_notes WHERE id = ? LIMIT 1'
  )
    .bind(id)
    .first<ParkedNoteRow>();

  if (!existing) {
    return jsonResponse({ error: 'Nota pending tidak ditemukan.' }, 404);
  }

  if (existing.status !== 'parked') {
    return jsonResponse(
      { error: `Nota pending ${existing.note_number} sudah berstatus ${existing.status}.` },
      409
    );
  }

  const items = parseParkedItems(existing.items_json);
  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE parked_notes
       SET status = ?, updated_at = ?
       WHERE id = ? AND status = 'parked'`
    ).bind(nextStatus, nowIso, id),
  ];

  let restoredCount = 0;
  const restoredByProduct = new Map<string, number>();
  for (const item of items) {
    if (item.stock_reserved && item.product_id && item.qty > 0) {
      restoredCount += item.qty;
      restoredByProduct.set(
        item.product_id,
        (restoredByProduct.get(item.product_id) || 0) + item.qty
      );
      statements.push(
        env.DB.prepare(
          `UPDATE products
           SET stock = stock + ?, updated_at = ?
           WHERE id = ?`
        ).bind(item.qty, nowIso, item.product_id)
      );
    }
  }

  let criticalStockDelta = 0;
  if (restoredByProduct.size > 0) {
    const productIds = Array.from(restoredByProduct.keys());
    const CHUNK_SIZE = 80;
    for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
      const slice = productIds.slice(i, i + CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      const prodRes = await env.DB.prepare(
        `SELECT id, stock, min_stock_alert, is_active FROM products WHERE id IN (${placeholders})`
      )
        .bind(...slice)
        .all<{ id: string; stock: number; min_stock_alert: number | null; is_active: number }>();

      for (const p of prodRes.results ?? []) {
        const restoredQty = restoredByProduct.get(p.id) || 0;
        const prevStock = Number(p.stock ?? 0);
        criticalStockDelta += computeCriticalStockDelta(
          { isActive: p.is_active, stock: prevStock, minStockAlert: p.min_stock_alert },
          { isActive: p.is_active, stock: prevStock + restoredQty, minStockAlert: p.min_stock_alert }
        );
      }
    }
  }

  const results = await executeChunkedBatch(env.DB, statements);
  if (Number(results[0]?.meta?.changes ?? 0) === 0) {
    return jsonResponse(
      { error: 'Nota pending sudah diproses oleh transaksi lain.' },
      409
    );
  }

  await safeRunDashboardStatement(
    buildParkedNotesDeltaUpdate(env.DB, {
      parkedDelta: -1,
      criticalStockDelta,
      nowIso,
    })
  );

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'parked_notes',
    recordId: id,
    action: action === 'resume' ? 'RESUME_PARKED_NOTE' : 'CANCEL_PARKED_NOTE',
    oldData: { status: 'parked' },
    newData: { status: nextStatus, restored_stock_qty: restoredCount },
    notes: `${action === 'resume' ? 'Muat kembali' : 'Batalkan'} nota pending ${existing.note_number}`,
  });

  return jsonResponse(
    {
      success: true,
      id,
      note_number: existing.note_number,
      action,
      status: nextStatus,
      restoredCount,
      member_id: existing.member_id ?? null,
      items,
    },
    200
  );
};
