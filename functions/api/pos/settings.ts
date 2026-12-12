import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import { executeChunkedBatch, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildMarkAllFiscalMonthsDirtyStmt } from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

export interface PosSettingsRow {
  id: number;
  max_hold_duration_minutes: number;
  allow_negative_stock: number;
  member_discount_percentage: number;
  receipt_paper_size: string;
  daily_opname_quota: number;
  updated_at: string;
}

export interface PosSettingsDto {
  id: number;
  max_hold_duration_minutes: number;
  allow_negative_stock: boolean;
  member_discount_percentage: number;
  receipt_paper_size: '58mm' | '80mm';
  daily_opname_quota: number;
  updated_at: string;
}

const DEFAULT_POS_SETTINGS: Omit<PosSettingsDto, 'updated_at'> = {
  id: 1,
  max_hold_duration_minutes: 120,
  allow_negative_stock: false,
  member_discount_percentage: 5.0,
  receipt_paper_size: '80mm',
  daily_opname_quota: 15,
};

function normalizeBooleanFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 0) return false;
    if (value === 1) return true;
    return null;
  }
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === '0' || lower === 'false') return false;
    if (lower === '1' || lower === 'true') return true;
  }
  return null;
}

function parseFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'object') {
    return null;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

async function readPosSettings(db: D1Database): Promise<PosSettingsDto> {
  const row = await db
    .prepare(
      `SELECT
         id,
         max_hold_duration_minutes,
         allow_negative_stock,
         member_discount_percentage,
         receipt_paper_size,
         daily_opname_quota,
         updated_at
       FROM pos_settings
       WHERE id = 1
       LIMIT 1`
    )
    .first<PosSettingsRow>();

  if (!row) {
    return {
      ...DEFAULT_POS_SETTINGS,
      updated_at: new Date().toISOString(),
    };
  }

  const rawHold = Number(row.max_hold_duration_minutes);
  const rawDiscount = Number(row.member_discount_percentage);
  const rawQuota = Number(row.daily_opname_quota);

  return {
    id: 1,
    max_hold_duration_minutes:
      Number.isFinite(rawHold) && rawHold >= 1
        ? Math.round(rawHold)
        : DEFAULT_POS_SETTINGS.max_hold_duration_minutes,
    allow_negative_stock: Number(row.allow_negative_stock) === 1,
    member_discount_percentage:
      Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= 100
        ? rawDiscount
        : DEFAULT_POS_SETTINGS.member_discount_percentage,
    receipt_paper_size: row.receipt_paper_size === '58mm' ? '58mm' : '80mm',
    daily_opname_quota:
      Number.isFinite(rawQuota) && rawQuota >= 1 && rawQuota <= 200
        ? Math.round(rawQuota)
        : DEFAULT_POS_SETTINGS.daily_opname_quota,
    updated_at: row.updated_at || new Date().toISOString(),
  };
}

function parseParkedItemsForRestock(
  rawJson: string
): Array<{ product_id: string; qty: number; stock_reserved: boolean }> {
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const productId = String(obj.product_id ?? obj.id ?? '').trim();
        const qty = Math.max(0, toIntRupiah(obj.qty ?? obj.quantity, 0));
        return {
          product_id: productId,
          qty,
          stock_reserved: Boolean(obj.stock_reserved),
        };
      })
      .filter((it) => it.stock_reserved && Boolean(it.product_id) && it.qty > 0);
  } catch {
    return [];
  }
}

async function getExistingTableSet(db: D1Database): Promise<Set<string>> {
  const result = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string }>();
  return new Set((result.results ?? []).map((row) => row.name));
}

export const onRequestGet: AppPagesFunction = async ({ env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const settings = await readPosSettings(env.DB);
  return jsonResponse({ settings }, 200);
};

async function handleUpdatePosSettings(
  context: Parameters<AppPagesFunction>[0]
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user!;
  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const current = await readPosSettings(context.env.DB);

  let maxHoldDurationMinutes = current.max_hold_duration_minutes;
  if (body.max_hold_duration_minutes !== undefined) {
    const parsed = parseFiniteNumber(body.max_hold_duration_minutes);
    if (parsed === null || Math.round(parsed) < 1 || Math.round(parsed) > 10080) {
      return jsonResponse(
        { error: 'Nilai max_hold_duration_minutes harus antara 1 hingga 10080 menit.' },
        400
      );
    }
    maxHoldDurationMinutes = Math.round(parsed);
  }

  let allowNegativeStock = current.allow_negative_stock;
  if (body.allow_negative_stock !== undefined) {
    const normalized = normalizeBooleanFlag(body.allow_negative_stock);
    if (normalized === null) {
      return jsonResponse(
        { error: 'Nilai allow_negative_stock harus berupa boolean (true/false).' },
        400
      );
    }
    allowNegativeStock = normalized;
  }

  let memberDiscountPercentage = current.member_discount_percentage;
  if (body.member_discount_percentage !== undefined) {
    const parsed = parseFiniteNumber(body.member_discount_percentage);
    if (parsed === null || parsed < 0 || parsed > 100) {
      return jsonResponse(
        { error: 'Nilai member_discount_percentage harus berada di antara 0 hingga 100.' },
        400
      );
    }
    memberDiscountPercentage = parsed;
  }

  let receiptPaperSize: '58mm' | '80mm' = current.receipt_paper_size;
  if (body.receipt_paper_size !== undefined) {
    if (body.receipt_paper_size !== '58mm' && body.receipt_paper_size !== '80mm') {
      return jsonResponse(
        { error: "Nilai receipt_paper_size harus '58mm' atau '80mm'." },
        400
      );
    }
    receiptPaperSize = body.receipt_paper_size;
  }

  let dailyOpnameQuota = current.daily_opname_quota;
  if (body.daily_opname_quota !== undefined) {
    const parsed = parseFiniteNumber(body.daily_opname_quota);
    if (parsed === null || !Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      return jsonResponse(
        { error: 'Nilai daily_opname_quota harus berupa bilangan bulat antara 1 hingga 200.' },
        400
      );
    }
    dailyOpnameQuota = parsed;
  }

  const nowIso = new Date().toISOString();

  await context.env.DB.prepare(
    `INSERT INTO pos_settings (
       id,
       max_hold_duration_minutes,
       allow_negative_stock,
       member_discount_percentage,
       receipt_paper_size,
       daily_opname_quota,
       updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       max_hold_duration_minutes = excluded.max_hold_duration_minutes,
       allow_negative_stock = excluded.allow_negative_stock,
       member_discount_percentage = excluded.member_discount_percentage,
       receipt_paper_size = excluded.receipt_paper_size,
       daily_opname_quota = excluded.daily_opname_quota,
       updated_at = excluded.updated_at
     WHERE pos_settings.max_hold_duration_minutes IS NOT excluded.max_hold_duration_minutes
       OR pos_settings.allow_negative_stock IS NOT excluded.allow_negative_stock
       OR pos_settings.member_discount_percentage IS NOT excluded.member_discount_percentage
       OR pos_settings.receipt_paper_size IS NOT excluded.receipt_paper_size
       OR pos_settings.daily_opname_quota IS NOT excluded.daily_opname_quota`
  )
    .bind(
      maxHoldDurationMinutes,
      allowNegativeStock ? 1 : 0,
      memberDiscountPercentage,
      receiptPaperSize,
      dailyOpnameQuota,
      nowIso
    )
    .run();

  const updated = await readPosSettings(context.env.DB);

  await writeAuditLog(context.env.DB, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'pos_settings',
    recordId: '1',
    action: 'UPDATE',
    oldData: current,
    newData: updated,
    notes: 'Pembaruan pengaturan kasir POS',
  });

  return jsonResponse({ success: true, settings: updated }, 200);
}

export const onRequestPut: AppPagesFunction = async (context) => {
  return handleUpdatePosSettings(context);
};

export const onRequestPatch: AppPagesFunction = async (context) => {
  return handleUpdatePosSettings(context);
};

export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  const nowIso = new Date().toISOString();

  if (action === 'cleanup_expired') {
    const [expiredNotesRes, expiredSalesRes] = await Promise.all([
      context.env.DB.prepare(
        `SELECT id, items_json
         FROM parked_notes
         WHERE status = 'parked' AND expires_at IS NOT NULL AND expires_at < ?`
      )
        .bind(nowIso)
        .all<{ id: string; items_json: string }>(),
      context.env.DB.prepare(
        `SELECT id
         FROM sales
         WHERE sale_status = 'parked' AND expires_at IS NOT NULL AND expires_at < ?`
      )
        .bind(nowIso)
        .all<{ id: string }>(),
    ]);

    const expiredNotes = expiredNotesRes.results ?? [];
    const expiredSales = expiredSalesRes.results ?? [];

    const saleItemsBySaleId = new Map<string, Array<{ product_id: string; qty: number }>>();
    if (expiredSales.length > 0) {
      const saleIds = expiredSales.map((s) => s.id);
      const CHUNK_SIZE = 80;
      for (let i = 0; i < saleIds.length; i += CHUNK_SIZE) {
        const slice = saleIds.slice(i, i + CHUNK_SIZE);
        const placeholders = slice.map(() => '?').join(', ');
        const itemsRes = await context.env.DB.prepare(
          `SELECT sale_id, product_id, qty
           FROM sale_items
           WHERE sale_id IN (${placeholders})`
        )
          .bind(...slice)
          .all<{ sale_id: string; product_id: string | null; qty: number }>();

        for (const item of itemsRes.results ?? []) {
          const productId = String(item.product_id || '').trim();
          const qty = Math.max(0, toIntRupiah(item.qty, 0));
          if (!productId || qty <= 0) continue;
          const list = saleItemsBySaleId.get(item.sale_id) || [];
          list.push({ product_id: productId, qty });
          saleItemsBySaleId.set(item.sale_id, list);
        }
      }
    }

    const statements: D1PreparedStatement[] = [];
    const statusUpdateIndices: number[] = [];
    const restockByProduct = new Map<string, number>();

    for (const note of expiredNotes) {
      statusUpdateIndices.push(statements.length);
      statements.push(
        context.env.DB.prepare(
          `UPDATE parked_notes
           SET status = 'expired', updated_at = ?
           WHERE id = ? AND status = 'parked'`
        ).bind(nowIso, note.id)
      );

      for (const item of parseParkedItemsForRestock(note.items_json)) {
        restockByProduct.set(
          item.product_id,
          (restockByProduct.get(item.product_id) || 0) + item.qty
        );
      }
    }

    for (const sale of expiredSales) {
      statusUpdateIndices.push(statements.length);
      statements.push(
        context.env.DB.prepare(
          `UPDATE sales
           SET sale_status = 'cancelled'
           WHERE id = ? AND sale_status = 'parked'`
        ).bind(sale.id)
      );

      for (const item of saleItemsBySaleId.get(sale.id) || []) {
        restockByProduct.set(
          item.product_id,
          (restockByProduct.get(item.product_id) || 0) + item.qty
        );
      }
    }

    for (const [productId, qty] of restockByProduct.entries()) {
      if (qty <= 0) continue;
      statements.push(
        context.env.DB.prepare(
          `UPDATE products
           SET stock = stock + ?, updated_at = ?
           WHERE id = ?`
        ).bind(qty, nowIso, productId)
      );
    }

    let cleanedCount = 0;
    if (statements.length > 0) {
      const results = await executeChunkedBatch(context.env.DB, statements);
      for (const idx of statusUpdateIndices) {
        const changes = results[idx]?.meta?.changes;
        cleanedCount += typeof changes === 'number' ? changes : 0;
      }
    }

    if (cleanedCount > 0) {
      await safeRecalculateDashboardMetrics(context.env.DB);
      if (restockByProduct.size > 0) {
        await bumpSyncVersion(context.env.DB, 'products');
      }
    }

    return jsonResponse({ success: true, cleaned_count: cleanedCount }, 200);
  }

  if (action === 'reset_history') {
    const denied = requireAdmin(context);
    if (denied) return denied;

    const actor = context.data.user!;
    const existingTables = await getExistingTableSet(context.env.DB);

    const [salesCountRow, purchasesCountRow, returnsCountRow, depositPosCountRow] =
      await Promise.all([
        existingTables.has('sales')
          ? context.env.DB.prepare('SELECT COUNT(*) AS cnt FROM sales').first<{ cnt: number }>()
          : Promise.resolve({ cnt: 0 }),
        existingTables.has('purchases')
          ? context.env.DB.prepare('SELECT COUNT(*) AS cnt FROM purchases').first<{ cnt: number }>()
          : Promise.resolve({ cnt: 0 }),
        existingTables.has('purchase_returns')
          ? context.env.DB
              .prepare('SELECT COUNT(*) AS cnt FROM purchase_returns')
              .first<{ cnt: number }>()
          : Promise.resolve({ cnt: 0 }),
        existingTables.has('deposit_transactions')
          ? context.env.DB
              .prepare(
                "SELECT COUNT(*) AS cnt FROM deposit_transactions WHERE payment_method = 'potong_simpanan_belanja'"
              )
              .first<{ cnt: number }>()
          : Promise.resolve({ cnt: 0 }),
      ]);

    const deletedSales = Number(salesCountRow?.cnt ?? 0);
    const deletedPurchases = Number(purchasesCountRow?.cnt ?? 0);
    const deletedReturns = Number(returnsCountRow?.cnt ?? 0);
    const depositPosCount = Number(depositPosCountRow?.cnt ?? 0);

    const statements: D1PreparedStatement[] = [];

    if (existingTables.has('store_credit_payments')) {
      statements.push(context.env.DB.prepare('DELETE FROM store_credit_payments'));
    }
    if (existingTables.has('store_credit_schedules')) {
      statements.push(context.env.DB.prepare('DELETE FROM store_credit_schedules'));
    }
    if (existingTables.has('store_credit_installment_plans')) {
      statements.push(context.env.DB.prepare('DELETE FROM store_credit_installment_plans'));
    }
    if (existingTables.has('deposit_transactions')) {
      if (depositPosCount > 0 && existingTables.has('member_deposits')) {
        statements.push(
          context.env.DB.prepare(
            `UPDATE member_deposits
             SET balance = MAX(
               0,
               balance + COALESCE(
                 (SELECT SUM(
                    CASE WHEN LOWER(dt.transaction_type) = 'withdrawal' THEN dt.amount ELSE -dt.amount END
                  )
                  FROM deposit_transactions dt
                  WHERE dt.member_deposit_id = member_deposits.id
                    AND dt.payment_method = 'potong_simpanan_belanja'),
                 0
               )
             ),
             updated_at = ?
             WHERE id IN (
               SELECT DISTINCT member_deposit_id
               FROM deposit_transactions
               WHERE payment_method = 'potong_simpanan_belanja'
             )`
          ).bind(nowIso)
        );
      }
      statements.push(
        context.env.DB.prepare(
          "DELETE FROM deposit_transactions WHERE payment_method = 'potong_simpanan_belanja'"
        )
      );
    }
    if (existingTables.has('sale_items')) {
      statements.push(context.env.DB.prepare('DELETE FROM sale_items'));
    }
    if (existingTables.has('sales')) {
      statements.push(context.env.DB.prepare('DELETE FROM sales'));
    }
    if (existingTables.has('parked_notes')) {
      statements.push(context.env.DB.prepare('DELETE FROM parked_notes'));
    }
    if (existingTables.has('cashier_shifts')) {
      statements.push(context.env.DB.prepare('DELETE FROM cashier_shifts'));
    }
    if (existingTables.has('purchase_return_items')) {
      statements.push(context.env.DB.prepare('DELETE FROM purchase_return_items'));
    }
    if (existingTables.has('purchase_returns')) {
      statements.push(context.env.DB.prepare('DELETE FROM purchase_returns'));
    }
    if (existingTables.has('purchase_items')) {
      statements.push(context.env.DB.prepare('DELETE FROM purchase_items'));
    }
    if (existingTables.has('purchases')) {
      statements.push(context.env.DB.prepare('DELETE FROM purchases'));
    }
    if (existingTables.has('stock_movements')) {
      statements.push(context.env.DB.prepare('DELETE FROM stock_movements'));
    }

    if (statements.length > 0) {
      if (existingTables.has('fiscal_monthly_summaries')) {
        const dirtyStmt = buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso);
        if (dirtyStmt) {
          statements.push(dirtyStmt);
        }
      }
      await context.env.DB.batch(statements);
      await safeRecalculateDashboardMetrics(context.env.DB);
    }

    await writeAuditLog(context.env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'sales',
      recordId: 'POS_RESET_HISTORY',
      action: 'RESET_POS_HISTORY',
      newData: {
        deleted_sales: deletedSales,
        deleted_purchases: deletedPurchases,
        deleted_returns: deletedReturns,
        restored_deposit_tx_count: depositPosCount,
      },
      notes: `Admin mereset riwayat POS & pengadaan (${deletedSales} penjualan, ${deletedPurchases} pembelian, ${deletedReturns} retur). Katalog & stok produk tetap utuh.`,
    });

    return jsonResponse(
      {
        success: true,
        deleted_sales: deletedSales,
        deleted_purchases: deletedPurchases,
        deleted_returns: deletedReturns,
        message:
          'Seluruh riwayat transaksi kasir, pembelian, dan retur berhasil dikosongkan. Stok produk tetap utuh.',
      },
      200
    );
  }

  return jsonResponse({ error: `Aksi tidak valid: ${action || '(kosong)'}` }, 400);
};
