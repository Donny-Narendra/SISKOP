import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as productsPost } from '../products/index';
import {
  onRequestPut as productPut,
  onRequestPatch as productPatch,
  onRequestDelete as productDelete,
} from '../products/[id]';
import {
  onRequestPost as categoriesPost,
  onRequestPut as categoriesPut,
  onRequestDelete as categoriesDelete,
} from '../products/categories';
import { onRequestPost as stockMovementsPost } from '../products/stock-movements';
import { onRequestPost as posSettingsPost } from '../pos/settings';
import { onRequestPost as purchaseReturnsPost } from '../purchase-returns/index';
import { onRequestPost as purchaseReturnCompletePost } from '../purchase-returns/[id]/complete';
import { onRequestPost as stockOpnameTasksPost } from '../stock-opname/tasks';
import { onRequestPost as retailImportSalesPost } from '../reports/retail/import-sales';
import { onRequestPost as posCheckoutPost } from '../pos/checkout';
import {
  onRequestGet as parkedNotesGet,
  onRequestPost as parkedNotesPost,
  onRequestDelete as parkedNotesDelete,
} from '../pos/parked-notes';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockProductRow {
  id: string;
  sku: string;
  name: string;
  category_id?: string | null;
  category_name?: string | null;
  unit?: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert?: number;
  is_active?: number;
  created_at?: string;
  updated_at?: string;
}

interface MockDbOptions {
  initialProductsSyncVersion?: number;
  duplicateProductRow?: { id: string } | null;
  productByIdRow?: MockProductRow | null;
  productsList?: MockProductRow[];
  skuLookupSequence?: Array<Array<{ id: string; sku: string }>>;
  upsertProductChanges?: number;
  bulkStockChanges?: number;
  deleteAllChanges?: number;
  deleteAllFkCounts?: { purchase_item_count: number; return_item_count: number };
  productDeleteFkCounts?: { purchase_count: number; return_count: number };
  existingCategories?: Array<{ id: string; name: string; description: string | null }>;
  categoryByIdRow?: {
    id: string;
    name: string;
    description: string | null;
    created_at: string;
    updated_at: string;
  } | null;
  duplicateCategoryRow?: { id: string } | null;
  categoryBatchChanges?: number;
  expiredParkedNotes?: Array<{ id: string; items_json: string }>;
  expiredParkedSales?: Array<{ id: string }>;
  cleanupStatusChanges?: number;
  purchaseReturnRow?: Record<string, unknown> | null;
  purchaseReturnItems?: Array<{
    id: string;
    return_id: string;
    product_id: string;
    qty: number;
    cost_per_unit: number;
  }>;
  opnameTaskRow?: Record<string, unknown> | null;
  opnameTasksList?: Array<Record<string, unknown>>;
  existingSaleNumbers?: string[];
  createdMissingProductChanges?: number;
  parkedNoteRow?: Record<string, unknown> | null;
  openShiftRow?: { id: string } | null;
  posSettingsRow?: { max_hold_duration_minutes: number; member_discount_percentage: number } | null;
}

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-1',
    email: 'admin@siskop.test',
    full_name: 'Admin Koperasi',
    role: 'admin',
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function makeMockDb(options: MockDbOptions = {}) {
  const executedSql: RecordedStatement[] = [];
  const batchCalls: RecordedStatement[][] = [];
  let currentProductsSyncVersion = options.initialProductsSyncVersion ?? 4;
  let skuLookupIdx = 0;
  const productOverrides = new Map<string, Partial<MockProductRow>>();

  const defaultProduct: MockProductRow = {
    id: 'prod-1',
    sku: 'SKU-1',
    name: 'Kopi Tubruk',
    category_id: 'cat-1',
    category_name: 'Minuman',
    unit: 'pcs',
    buy_price: 3000,
    sell_price: 5000,
    stock: 10,
    min_stock_alert: 2,
    is_active: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  const getProductWithOverrides = (base: MockProductRow): MockProductRow => {
    const patch = productOverrides.get(base.id);
    return patch ? { ...base, ...patch } : base;
  };

  const applySyncBumpSideEffect = (sql: string, bindings: unknown[]) => {
    if (sql.includes('INSERT INTO sync_versions') && bindings[0] === 'products') {
      currentProductsSyncVersion += 1;
    }
  };

  const applyProductMutationSideEffect = (sql: string, bindings: unknown[]) => {
    const norm = sql.replace(/\s+/g, ' ').trim();
    if (norm.startsWith('UPDATE products SET sku = ?, name = ?')) {
      const [sku, name, categoryId, unit, buyPrice, sellPrice, stock, minStockAlert, isActive, updatedAt, id] =
        bindings as [string, string, string | null, string, number, number, number, number, number, string, string];
      productOverrides.set(id, {
        ...(productOverrides.get(id) ?? {}),
        sku,
        name,
        category_id: categoryId,
        unit,
        buy_price: buyPrice,
        sell_price: sellPrice,
        stock,
        min_stock_alert: minStockAlert,
        is_active: isActive,
        updated_at: updatedAt,
      });
    } else if (norm.startsWith('UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?')) {
      const [updatedAt, id] = bindings as [string, string];
      productOverrides.set(id, {
        ...(productOverrides.get(id) ?? {}),
        is_active: 0,
        updated_at: updatedAt,
      });
    } else if (norm.includes('UPDATE products SET stock = stock + ?, buy_price = CASE')) {
      const [qty, unitCost, _u2, updatedAt, id] = bindings as [number, number, number, string, string];
      const base = (options.productsList ?? [defaultProduct]).find((p) => p.id === id) ?? defaultProduct;
      const cur = getProductWithOverrides(base);
      productOverrides.set(id, {
        ...(productOverrides.get(id) ?? {}),
        stock: cur.stock + qty,
        buy_price: unitCost > 0 ? unitCost : cur.buy_price,
        updated_at: updatedAt,
      });
    } else if (norm.includes('UPDATE products SET stock = CASE WHEN stock >= ? THEN stock + ? - ?')) {
      const [_c, qtyIn, qtyOut, updatedAt, id] = bindings as [number, number, number, string, string];
      const base =
        options.productByIdRow !== undefined && options.productByIdRow
          ? options.productByIdRow
          : (options.productsList ?? [defaultProduct]).find((p) => p.id === id) ?? defaultProduct;
      const cur = getProductWithOverrides(base);
      productOverrides.set(id, {
        ...(productOverrides.get(id) ?? {}),
        stock: cur.stock + qtyIn - qtyOut,
        updated_at: updatedAt,
      });
    } else if (norm.includes('UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?')) {
      const [qtyIn, updatedAt, id] = bindings as [number, string, string];
      const base =
        options.productByIdRow !== undefined && options.productByIdRow
          ? options.productByIdRow
          : (options.productsList ?? [defaultProduct]).find((p) => p.id === id) ?? defaultProduct;
      const cur = getProductWithOverrides(base);
      productOverrides.set(id, {
        ...(productOverrides.get(id) ?? {}),
        stock: cur.stock + qtyIn,
        updated_at: updatedAt,
      });
    }
  };

  const createStatement = (sql: string, bindings: unknown[]) => {
    const stmt = {
      sql,
      bindings,
      async all<T = unknown>() {
        executedSql.push({ sql, bindings });
        if (sql.includes('FROM sqlite_master')) {
          return {
            results: [
              { name: 'sales' },
              { name: 'sale_items' },
              { name: 'parked_notes' },
              { name: 'purchases' },
              { name: 'purchase_items' },
              { name: 'purchase_returns' },
              { name: 'purchase_return_items' },
              { name: 'stock_movements' },
            ] as unknown as T[],
            success: true,
          };
        }
        if (sql.includes('SELECT id, sku FROM products WHERE sku IN')) {
          if (options.skuLookupSequence) {
            const rows =
              options.skuLookupSequence[
                Math.min(skuLookupIdx, options.skuLookupSequence.length - 1)
              ] ?? [];
            skuLookupIdx += 1;
            return { results: rows as unknown as T[], success: true };
          }
          const rows = (options.productsList ?? [defaultProduct]).map((p) => ({
            id: p.id,
            sku: p.sku,
          }));
          return { results: rows as unknown as T[], success: true };
        }
        if (
          sql.includes('FROM products') &&
          (sql.includes('WHERE id IN') || sql.includes('WHERE p.id IN'))
        ) {
          const requestedIds = new Set(bindings.map((b) => String(b)));
          const allProducts = options.productsList ?? [defaultProduct];
          const matched = allProducts
            .filter((p) => requestedIds.has(p.id))
            .map(getProductWithOverrides);
          return { results: matched as unknown as T[], success: true };
        }
        if (sql.includes('FROM product_categories')) {
          return {
            results: (options.existingCategories ?? []) as unknown as T[],
            success: true,
          };
        }
        if (sql.includes('FROM parked_notes') && sql.includes("status = 'parked'")) {
          if (sql.includes('SELECT id, items_json')) {
            return {
              results: (options.expiredParkedNotes ?? []) as unknown as T[],
              success: true,
            };
          }
          return { results: [] as T[], success: true };
        }
        if (sql.includes('FROM sales') && sql.includes("sale_status = 'parked'")) {
          return {
            results: (options.expiredParkedSales ?? []) as unknown as T[],
            success: true,
          };
        }
        if (sql.includes('SELECT sale_number FROM sales WHERE sale_number IN')) {
          const rows = (options.existingSaleNumbers ?? []).map((n) => ({ sale_number: n }));
          return { results: rows as unknown as T[], success: true };
        }
        if (sql.includes('FROM purchase_return_items') && sql.includes('WHERE return_id = ?')) {
          return {
            results: (options.purchaseReturnItems ?? []) as unknown as T[],
            success: true,
          };
        }
        if (sql.includes('FROM stock_opname_tasks WHERE id IN')) {
          return {
            results: (options.opnameTasksList ?? []) as unknown as T[],
            success: true,
          };
        }
        return { results: [] as T[], success: true };
      },
      async first<T = unknown>() {
        executedSql.push({ sql, bindings });
        if (sql.includes('SELECT version FROM sync_versions')) {
          return { version: currentProductsSyncVersion } as T;
        }
        if (sql.includes('SELECT id FROM products WHERE LOWER(TRIM(sku))')) {
          return (options.duplicateProductRow ?? null) as T;
        }
        if (sql.includes('FROM products p') && sql.includes('WHERE p.id = ?')) {
          const row =
            options.productByIdRow !== undefined ? options.productByIdRow : defaultProduct;
          return (row ? getProductWithOverrides(row) : null) as T;
        }
        if (sql.includes('FROM products WHERE id = ?')) {
          const row =
            options.productByIdRow !== undefined ? options.productByIdRow : defaultProduct;
          return (row ? getProductWithOverrides(row) : null) as T;
        }
        if (sql.includes('AS purchase_item_count') && sql.includes('AS return_item_count')) {
          return (options.deleteAllFkCounts ?? {
            purchase_item_count: 0,
            return_item_count: 0,
          }) as T;
        }
        if (sql.includes('AS purchase_count') && sql.includes('AS return_count')) {
          return (options.productDeleteFkCounts ?? {
            purchase_count: 0,
            return_count: 0,
          }) as T;
        }
        if (sql.includes('FROM product_categories WHERE LOWER(TRIM(name))')) {
          return (options.duplicateCategoryRow ?? null) as T;
        }
        if (sql.includes('FROM product_categories WHERE id = ?')) {
          return (options.categoryByIdRow !== undefined
            ? options.categoryByIdRow
            : {
                id: 'cat-1',
                name: 'Minuman',
                description: null,
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-01T00:00:00.000Z',
              }) as T;
        }
        if (sql.includes('FROM purchase_returns WHERE id = ?')) {
          return (options.purchaseReturnRow ?? null) as T;
        }
        if (sql.includes('FROM stock_opname_tasks WHERE id = ?')) {
          return (options.opnameTaskRow ?? null) as T;
        }
        if (sql.includes('FROM parked_notes WHERE id = ?')) {
          return (options.parkedNoteRow ?? null) as T;
        }
        if (sql.includes('FROM cashier_shifts')) {
          return (options.openShiftRow !== undefined
            ? options.openShiftRow
            : { id: 'shift-1' }) as T;
        }
        if (sql.includes('FROM pos_settings WHERE id = 1')) {
          return (options.posSettingsRow ?? {
            max_hold_duration_minutes: 120,
            member_discount_percentage: 5,
          }) as T;
        }
        return null as T;
      },
      async run() {
        executedSql.push({ sql, bindings });
        applySyncBumpSideEffect(sql, bindings);
        applyProductMutationSideEffect(sql, bindings);
        if (sql.includes('UPDATE products SET stock = ?, updated_at = ? WHERE COALESCE(stock, 0) != ?')) {
          return {
            success: true,
            meta: { changes: options.bulkStockChanges ?? 1 },
          };
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
    return stmt;
  };

  const db = {
    prepare(sql: string) {
      const base = createStatement(sql, []);
      return {
        ...base,
        bind(...bindings: unknown[]) {
          return createStatement(sql, bindings);
        },
      };
    },
    async batch(statements: Array<ReturnType<typeof createStatement>>) {
      const batchEntries = statements.map((s) => ({ sql: s.sql, bindings: s.bindings }));
      batchCalls.push(batchEntries);
      return statements.map((s) => {
        executedSql.push({ sql: s.sql, bindings: s.bindings });
        applySyncBumpSideEffect(s.sql, s.bindings);
        applyProductMutationSideEffect(s.sql, s.bindings);
        if (s.sql.includes('ON CONFLICT(sku) DO UPDATE SET')) {
          return {
            success: true,
            meta: { changes: options.upsertProductChanges ?? 1 },
          };
        }
        if (s.sql.includes('ON CONFLICT(sku) DO NOTHING')) {
          return {
            success: true,
            meta: { changes: options.createdMissingProductChanges ?? 1 },
          };
        }
        if (s.sql.trim() === 'DELETE FROM products') {
          return {
            success: true,
            meta: { changes: options.deleteAllChanges ?? 1 },
          };
        }
        if (s.sql.includes('product_categories')) {
          return {
            success: true,
            meta: { changes: options.categoryBatchChanges ?? 1 },
          };
        }
        if (s.sql.includes('UPDATE parked_notes') && s.sql.includes("SET status = 'expired'")) {
          return {
            success: true,
            meta: { changes: options.cleanupStatusChanges ?? 1 },
          };
        }
        return { success: true, meta: { changes: 1 } };
      });
    },
    executedSql,
    batchCalls,
    getSyncBumps() {
      return executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    },
    getAuditLogWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
  };

  return db;
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof makeMockDb>,
  body?: unknown,
  params: Record<string, string> = {}
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, {
      method,
      ...(body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: { user: makeAdminUser(), sessionId: 'sess-1' },
    params,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/test',
  };
}

describe('Phase 120 structural-vs-routine products sync_versions hooks & delta payloads', () => {
  const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('POST /api/products (single-create, bulk Excel import, bulk_set_stock, delete_all)', () => {
    it('single-create atomically bumps products sync_version once, emits 0 audit_logs writes, and returns { product, sync_version } with ISO updated_at', async () => {
      const db = makeMockDb({ initialProductsSyncVersion: 7 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          sku: 'SKU-NEW-1',
          name: 'Teh Celup',
          sell_price: 8000,
          buy_price: 5000,
          stock: 20,
          unit: 'box',
        })
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        product: { sku: string; name: string; stock: number; updated_at: string };
        sync_version: number;
      };
      expect(body.product.sku).toBe('SKU-NEW-1');
      expect(body.product.stock).toBe(20);
      expect(body.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(typeof body.sync_version).toBe('number');
      expect(body.sync_version).toBe(8);

      expect(db.getSyncBumps()).toHaveLength(1);
      expect(db.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('bulk Excel import (>50 rows spanning 2 chunks) bumps products once when writtenCount > 0 and 0 times when writtenCount === 0, with 0 audit_logs writes', async () => {
      const rows = Array.from({ length: 65 }, (_, i) => ({
        sku: `BULK-${i + 1}`,
        name: `Produk Bulk ${i + 1}`,
        buy_price: 1000,
        sell_price: 1500,
        stock: 10,
      }));

      const changedDb = makeMockDb({ upsertProductChanges: 1 });
      const changedRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', changedDb, { products: rows })
      );
      expect(changedRes.status).toBe(201);
      const changedBody = (await changedRes.json()) as { writtenCount: number };
      expect(changedBody.writtenCount).toBe(65);
      expect(changedDb.batchCalls).toHaveLength(2);
      expect(changedDb.getSyncBumps()).toHaveLength(1);
      expect(changedDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(changedDb.getAuditLogWrites()).toHaveLength(0);

      const unchangedDb = makeMockDb({ upsertProductChanges: 0 });
      const unchangedRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', unchangedDb, { products: rows })
      );
      expect(unchangedRes.status).toBe(201);
      const unchangedBody = (await unchangedRes.json()) as { writtenCount: number };
      expect(unchangedBody.writtenCount).toBe(0);
      expect(unchangedDb.batchCalls).toHaveLength(2);
      expect(unchangedDb.getSyncBumps()).toHaveLength(0);
      expect(unchangedDb.getAuditLogWrites()).toHaveLength(0);
    });

    it('bulk_set_stock and delete_all bump products only when updatedCount > 0 / deletedCount > 0, with 0 audit_logs writes', async () => {
      const bulkChangedDb = makeMockDb({ bulkStockChanges: 4 });
      const bulkChangedRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', bulkChangedDb, {
          action: 'bulk_set_stock',
          target_stock: 0,
        })
      );
      expect(bulkChangedRes.status).toBe(200);
      expect(bulkChangedDb.getSyncBumps()).toHaveLength(1);
      expect(bulkChangedDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(bulkChangedDb.getAuditLogWrites()).toHaveLength(0);

      const bulkNoopDb = makeMockDb({ bulkStockChanges: 0 });
      const bulkNoopRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', bulkNoopDb, {
          action: 'bulk_set_stock',
          target_stock: 0,
        })
      );
      expect(bulkNoopRes.status).toBe(200);
      expect(bulkNoopDb.getSyncBumps()).toHaveLength(0);
      expect(bulkNoopDb.getAuditLogWrites()).toHaveLength(0);

      const deleteChangedDb = makeMockDb({ deleteAllChanges: 5 });
      const deleteChangedRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', deleteChangedDb, {
          action: 'delete_all',
        })
      );
      expect(deleteChangedRes.status).toBe(200);
      expect(deleteChangedDb.getSyncBumps()).toHaveLength(1);
      expect(deleteChangedDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(deleteChangedDb.getAuditLogWrites()).toHaveLength(0);

      const deleteEmptyDb = makeMockDb({ deleteAllChanges: 0 });
      const deleteEmptyRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', deleteEmptyDb, {
          action: 'delete_all',
        })
      );
      expect(deleteEmptyRes.status).toBe(200);
      expect(deleteEmptyDb.getSyncBumps()).toHaveLength(0);
      expect(deleteEmptyDb.getAuditLogWrites()).toHaveLength(0);

      const deleteBlockedDb = makeMockDb({
        deleteAllFkCounts: { purchase_item_count: 2, return_item_count: 0 },
      });
      const deleteBlockedRes = await productsPost(
        makeContext('https://example.com/api/products', 'POST', deleteBlockedDb, {
          action: 'delete_all',
        })
      );
      expect(deleteBlockedRes.status).toBe(409);
      expect(deleteBlockedDb.getSyncBumps()).toHaveLength(0);
      expect(deleteBlockedDb.getAuditLogWrites()).toHaveLength(0);
    });
  });

  describe('PUT, PATCH & DELETE /api/products/:id', () => {
    it('PUT and PATCH emit 0 sync_versions bumps, 0 audit_logs writes, and return { product, sync_version } with ISO updated_at', async () => {
      const okDb = makeMockDb({ initialProductsSyncVersion: 6 });
      const okRes = await productPut(
        makeContext(
          'https://example.com/api/products/prod-1',
          'PUT',
          okDb,
          { name: 'Kopi Tubruk Premium', sell_price: 6000 },
          { id: 'prod-1' }
        )
      );
      expect(okRes.status).toBe(200);
      const okBody = (await okRes.json()) as {
        product: { name: string; sell_price: number; category_name: string | null; updated_at: string };
        sync_version: number;
      };
      expect(okBody.product.name).toBe('Kopi Tubruk Premium');
      expect(okBody.product.sell_price).toBe(6000);
      expect(okBody.product.category_name).toBe('Minuman');
      expect(okBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(okBody.sync_version).toBe(6);

      const patchRes = await productPatch(
        makeContext(
          'https://example.com/api/products/prod-1',
          'PATCH',
          okDb,
          { sell_price: 6500 },
          { id: 'prod-1' }
        )
      );
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        product: { sell_price: number; updated_at: string };
        sync_version: number;
      };
      expect(patchBody.product.sell_price).toBe(6500);
      expect(patchBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(patchBody.sync_version).toBe(6);
      expect(okDb.getSyncBumps()).toHaveLength(0);
      expect(okDb.getAuditLogWrites()).toHaveLength(0);

      const missingDb = makeMockDb({ productByIdRow: null });
      const missingRes = await productPut(
        makeContext(
          'https://example.com/api/products/missing',
          'PUT',
          missingDb,
          { name: 'Nope' },
          { id: 'missing' }
        )
      );
      expect(missingRes.status).toBe(404);
      expect(missingDb.getSyncBumps()).toHaveLength(0);

      const conflictDb = makeMockDb({ duplicateProductRow: { id: 'prod-other' } });
      const conflictRes = await productPut(
        makeContext(
          'https://example.com/api/products/prod-1',
          'PUT',
          conflictDb,
          { sku: 'DUP-SKU' },
          { id: 'prod-1' }
        )
      );
      expect(conflictRes.status).toBe(409);
      expect(conflictDb.getSyncBumps()).toHaveLength(0);
    });

    it('DELETE emits 0 bumps on soft-delete (returns deactivated product) and bumps once on hard-delete, with 0 audit_logs writes', async () => {
      const softDb = makeMockDb({ initialProductsSyncVersion: 6 });
      const softRes = await productDelete(
        makeContext(
          'https://example.com/api/products/prod-1?soft=true',
          'DELETE',
          softDb,
          undefined,
          { id: 'prod-1' }
        )
      );
      expect(softRes.status).toBe(200);
      const softBody = (await softRes.json()) as {
        success: boolean;
        id: string;
        deactivated: boolean;
        product: { id: string; is_active: boolean; category_name: string | null; updated_at: string };
        sync_version: number;
      };
      expect(softBody.success).toBe(true);
      expect(softBody.deactivated).toBe(true);
      expect(softBody.product.id).toBe('prod-1');
      expect(softBody.product.is_active).toBe(false);
      expect(softBody.product.category_name).toBe('Minuman');
      expect(softBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(softBody.sync_version).toBe(6);
      expect(softDb.getSyncBumps()).toHaveLength(0);
      expect(softDb.getAuditLogWrites()).toHaveLength(0);

      const hardDb = makeMockDb({ initialProductsSyncVersion: 6 });
      const hardRes = await productDelete(
        makeContext(
          'https://example.com/api/products/prod-1',
          'DELETE',
          hardDb,
          undefined,
          { id: 'prod-1' }
        )
      );
      expect(hardRes.status).toBe(200);
      const hardBody = (await hardRes.json()) as {
        success: boolean;
        id: string;
        deleted: boolean;
        sync_version: number;
      };
      expect(hardBody.deleted).toBe(true);
      expect(hardBody.sync_version).toBe(7);
      expect(hardDb.getSyncBumps()).toHaveLength(1);
      expect(hardDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(hardDb.getAuditLogWrites()).toHaveLength(0);

      const conflictDb = makeMockDb({
        productDeleteFkCounts: { purchase_count: 1, return_count: 0 },
      });
      const conflictRes = await productDelete(
        makeContext(
          'https://example.com/api/products/prod-1',
          'DELETE',
          conflictDb,
          undefined,
          { id: 'prod-1' }
        )
      );
      expect(conflictRes.status).toBe(409);
      expect(conflictDb.getSyncBumps()).toHaveLength(0);

      const notFoundDb = makeMockDb({ productByIdRow: null });
      const notFoundRes = await productDelete(
        makeContext(
          'https://example.com/api/products/prod-1',
          'DELETE',
          notFoundDb,
          undefined,
          { id: 'prod-1' }
        )
      );
      expect(notFoundRes.status).toBe(404);
      expect(notFoundDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('POST / PUT / DELETE /api/products/categories', () => {
    it('bumps products once on category single-create, bulk-import, update, and delete, with 0 audit_logs writes', async () => {
      const createDb = makeMockDb();
      const createRes = await categoriesPost(
        makeContext('https://example.com/api/products/categories', 'POST', createDb, {
          name: 'Alat Tulis',
        })
      );
      expect(createRes.status).toBe(201);
      expect(createDb.getSyncBumps()).toHaveLength(1);
      expect(createDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(createDb.getAuditLogWrites()).toHaveLength(0);

      const bulkDb = makeMockDb({ existingCategories: [], categoryBatchChanges: 1 });
      const bulkRes = await categoriesPost(
        makeContext('https://example.com/api/products/categories', 'POST', bulkDb, {
          categories: [{ name: 'Snack' }, { name: 'Sembako' }],
        })
      );
      expect(bulkRes.status).toBe(201);
      expect(bulkDb.getSyncBumps()).toHaveLength(1);
      expect(bulkDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(bulkDb.getAuditLogWrites()).toHaveLength(0);

      const bulkNoopDb = makeMockDb({
        existingCategories: [{ id: 'cat-1', name: 'Snack', description: null }],
      });
      const bulkNoopRes = await categoriesPost(
        makeContext('https://example.com/api/products/categories', 'POST', bulkNoopDb, {
          categories: [{ name: 'Snack' }],
        })
      );
      expect(bulkNoopRes.status).toBe(201);
      expect(bulkNoopDb.getSyncBumps()).toHaveLength(0);
      expect(bulkNoopDb.getAuditLogWrites()).toHaveLength(0);

      const putDb = makeMockDb();
      const putRes = await categoriesPut(
        makeContext('https://example.com/api/products/categories', 'PUT', putDb, {
          id: 'cat-1',
          name: 'Minuman Dingin',
        })
      );
      expect(putRes.status).toBe(200);
      expect(putDb.getSyncBumps()).toHaveLength(1);
      expect(putDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(putDb.getAuditLogWrites()).toHaveLength(0);

      const delDb = makeMockDb();
      const delRes = await categoriesDelete(
        makeContext('https://example.com/api/products/categories?id=cat-1', 'DELETE', delDb)
      );
      expect(delRes.status).toBe(200);
      expect(delDb.getSyncBumps()).toHaveLength(1);
      expect(delDb.getSyncBumps()[0]?.bindings).toEqual(['products']);
      expect(delDb.getAuditLogWrites()).toHaveLength(0);

      const delMissingDb = makeMockDb({ categoryByIdRow: null });
      const delMissingRes = await categoriesDelete(
        makeContext('https://example.com/api/products/categories?id=missing', 'DELETE', delMissingDb)
      );
      expect(delMissingRes.status).toBe(404);
      expect(delMissingDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('POST /api/products/stock-movements', () => {
    it('Case 1 (restock) emits 0 sync_versions bumps, 0 audit_logs writes, and returns updated products + sync_version', async () => {
      const db = makeMockDb({
        initialProductsSyncVersion: 8,
        productsList: [
          {
            id: 'prod-1',
            sku: 'SKU-1',
            name: 'Kopi',
            category_id: 'cat-1',
            category_name: 'Minuman',
            unit: 'pcs',
            buy_price: 3000,
            sell_price: 5000,
            stock: 10,
          },
          {
            id: 'prod-2',
            sku: 'SKU-2',
            name: 'Gula',
            category_id: 'cat-2',
            category_name: 'Sembako',
            unit: 'pcs',
            buy_price: 4000,
            sell_price: 6000,
            stock: 5,
          },
        ],
      });
      const res = await stockMovementsPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', db, {
          movement_type: 'restock',
          items: [
            { product_id: 'prod-1', qty: 10, unit_cost: 3000 },
            { product_id: 'prod-2', qty: 5, unit_cost: 4000 },
          ],
        })
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        products: Array<{ id: string; stock: number; category_name: string | null; updated_at: string }>;
        sync_version: number;
      };
      expect(body.sync_version).toBe(8);
      expect(body.products).toHaveLength(2);
      expect(body.products.find((p) => p.id === 'prod-1')?.stock).toBe(20);
      expect(body.products.find((p) => p.id === 'prod-2')?.stock).toBe(10);
      expect(body.products[0]?.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('Case 2 (adjustment & opname) emits 0 sync_versions bumps, 0 audit_logs writes, and returns updated product + sync_version', async () => {
      const adjDb = makeMockDb({ initialProductsSyncVersion: 8 });
      const adjRes = await stockMovementsPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', adjDb, {
          movement_type: 'adjustment',
          product_id: 'prod-1',
          qty_delta: 4,
        })
      );
      expect(adjRes.status).toBe(201);
      const adjBody = (await adjRes.json()) as {
        new_stock: number;
        product: { id: string; stock: number; category_name: string | null; updated_at: string };
        sync_version: number;
      };
      expect(adjBody.new_stock).toBe(14);
      expect(adjBody.product.stock).toBe(14);
      expect(adjBody.product.category_name).toBe('Minuman');
      expect(adjBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(adjBody.sync_version).toBe(8);
      expect(adjDb.batchCalls).toHaveLength(1);
      expect(adjDb.getSyncBumps()).toHaveLength(0);
      expect(adjDb.getAuditLogWrites()).toHaveLength(0);

      const zeroOpnameDb = makeMockDb({ initialProductsSyncVersion: 8 });
      const zeroOpnameRes = await stockMovementsPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', zeroOpnameDb, {
          movement_type: 'opname',
          product_id: 'prod-1',
          actual_stock: 10,
        })
      );
      expect(zeroOpnameRes.status).toBe(201);
      const zeroBody = (await zeroOpnameRes.json()) as {
        product: { id: string; stock: number; updated_at: string };
        sync_version: number;
      };
      expect(zeroBody.product.stock).toBe(10);
      expect(zeroBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(zeroBody.sync_version).toBe(8);
      expect(zeroOpnameDb.getSyncBumps()).toHaveLength(0);
      expect(zeroOpnameDb.getAuditLogWrites()).toHaveLength(0);
    });
  });

  describe('POST /api/pos/settings (cleanup_expired & reset_history)', () => {
    it('bumps products on cleanup_expired only when expired items restore stock, and never on reset_history', async () => {
      const cleanedDb = makeMockDb({
        expiredParkedNotes: [
          {
            id: 'pn-exp-1',
            items_json: JSON.stringify([{ product_id: 'prod-1', qty: 2, stock_reserved: true }]),
          },
        ],
        cleanupStatusChanges: 1,
      });
      const cleanedRes = await posSettingsPost(
        makeContext('https://example.com/api/pos/settings', 'POST', cleanedDb, {
          action: 'cleanup_expired',
        })
      );
      expect(cleanedRes.status).toBe(200);
      expect(cleanedDb.getSyncBumps()).toHaveLength(1);
      expect(cleanedDb.getSyncBumps()[0]?.bindings).toEqual(['products']);

      const noopCleanDb = makeMockDb({ expiredParkedNotes: [], expiredParkedSales: [] });
      const noopCleanRes = await posSettingsPost(
        makeContext('https://example.com/api/pos/settings', 'POST', noopCleanDb, {
          action: 'cleanup_expired',
        })
      );
      expect(noopCleanRes.status).toBe(200);
      expect(noopCleanDb.getSyncBumps()).toHaveLength(0);

      const resetDb = makeMockDb();
      const resetRes = await posSettingsPost(
        makeContext('https://example.com/api/pos/settings', 'POST', resetDb, {
          action: 'reset_history',
        })
      );
      expect(resetRes.status).toBe(200);
      expect(resetDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('POST /api/purchase-returns & POST /api/purchase-returns/:id/complete', () => {
    it('bumps products once inside atomic batch on return create and claim complete', async () => {
      const createDb = makeMockDb();
      const createRes = await purchaseReturnsPost(
        makeContext('https://example.com/api/purchase-returns', 'POST', createDb, {
          supplier_name: 'PT Sumber Jaya',
          return_date: '2026-05-01',
          return_type: 'PIUTANG_PENGGANTIAN',
          items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 3000 }],
        })
      );
      expect(createRes.status).toBe(201);
      expect(createDb.batchCalls).toHaveLength(1);
      expect(createDb.getSyncBumps()).toHaveLength(2);
      expect(createDb.getSyncBumps().map((b) => b.bindings[0])).toEqual([
        'products',
        'purchase_returns',
      ]);

      const completeDb = makeMockDb({
        purchaseReturnRow: {
          id: 'ret-1',
          return_number: 'RB2605-0001',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          notes: null,
          original_invoice_number: 'PB2605-0001',
        },
        purchaseReturnItems: [
          {
            id: 'ri-1',
            return_id: 'ret-1',
            product_id: 'prod-1',
            qty: 2,
            cost_per_unit: 3000,
          },
        ],
      });
      const completeRes = await purchaseReturnCompletePost(
        makeContext(
          'https://example.com/api/purchase-returns/ret-1/complete',
          'POST',
          completeDb,
          { notes: 'Barang pengganti diterima' },
          { id: 'ret-1' }
        )
      );
      expect(completeRes.status).toBe(200);
      expect(completeDb.batchCalls).toHaveLength(1);
      expect(completeDb.getSyncBumps()).toHaveLength(2);
      expect(completeDb.getSyncBumps().map((b) => b.bindings[0])).toEqual([
        'products',
        'purchase_returns',
      ]);

      const emptyCompleteDb = makeMockDb({
        purchaseReturnRow: {
          id: 'ret-empty',
          return_number: 'RB2605-0002',
          return_type: 'PIUTANG_PENGGANTIAN',
          claim_status: 'MENUNGGU_PENGGANTIAN',
          notes: null,
          original_invoice_number: null,
        },
        purchaseReturnItems: [],
      });
      const emptyCompleteRes = await purchaseReturnCompletePost(
        makeContext(
          'https://example.com/api/purchase-returns/ret-empty/complete',
          'POST',
          emptyCompleteDb,
          {},
          { id: 'ret-empty' }
        )
      );
      expect(emptyCompleteRes.status).toBe(200);
      expect(emptyCompleteDb.getSyncBumps()).toHaveLength(1);
      expect(emptyCompleteDb.getSyncBumps()[0]?.bindings).toEqual(['purchase_returns']);
    });
  });

  describe('POST /api/stock-opname/tasks', () => {
    const baseTaskRow = {
      id: 'task-1',
      cycle_id: 'cycle-1',
      cycle_number: 1,
      slot_index: 1,
      product_id: 'prod-1',
      category_group: 'Minuman',
      assigned_operator_id: 'op-1',
      reassigned_from_operator_id: null,
      scheduled_date: '2026-05-01',
      status: 'counted',
      observed_qty: 12,
      system_stock_snapshot: 10,
      counted_at: '2026-05-01T10:00:00.000Z',
      recount_operator_id: null,
      recount_qty: null,
      recount_system_snapshot: null,
      recounted_at: null,
      resolution_choice: null,
      final_approved_qty: null,
      unit_cost_snapshot: 3000,
      notes: null,
    };

    it('bumps products once on resolve_task when appliedDelta !== 0 and emits 0 bumps when appliedDelta === 0 (use_system & resolve_bulk_zero)', async () => {
      const deltaDb = makeMockDb({ opnameTaskRow: baseTaskRow });
      const deltaRes = await stockOpnameTasksPost(
        makeContext('https://example.com/api/stock-opname/tasks', 'POST', deltaDb, {
          action: 'resolve_task',
          task_id: 'task-1',
          choice: 'use_observed',
        })
      );
      expect(deltaRes.status).toBe(200);
      expect(deltaDb.getSyncBumps()).toHaveLength(1);
      expect(deltaDb.getSyncBumps()[0]?.bindings).toEqual(['products']);

      const zeroDb = makeMockDb({ opnameTaskRow: baseTaskRow });
      const zeroRes = await stockOpnameTasksPost(
        makeContext('https://example.com/api/stock-opname/tasks', 'POST', zeroDb, {
          action: 'resolve_task',
          task_id: 'task-1',
          choice: 'use_system',
        })
      );
      expect(zeroRes.status).toBe(200);
      expect(zeroDb.getSyncBumps()).toHaveLength(0);

      const bulkZeroDb = makeMockDb({ opnameTasksList: [baseTaskRow] });
      const bulkZeroRes = await stockOpnameTasksPost(
        makeContext('https://example.com/api/stock-opname/tasks', 'POST', bulkZeroDb, {
          action: 'resolve_bulk_zero',
          task_ids: ['task-1'],
        })
      );
      expect(bulkZeroRes.status).toBe(200);
      expect(bulkZeroDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('POST /api/reports/retail/import-sales', () => {
    it('bumps products once when createdProducts > 0 and emits 0 bumps when all SKUs already exist', async () => {
      const createdDb = makeMockDb({
        existingSaleNumbers: [],
        skuLookupSequence: [[], [{ id: 'prod-auto-1', sku: 'SKU-NEW' }]],
        createdMissingProductChanges: 1,
      });
      const createdRes = await retailImportSalesPost(
        makeContext('https://example.com/api/reports/retail/import-sales', 'POST', createdDb, {
          invoices: [
            {
              notaNo: 'INV-HIST-1',
              saleDate: '2026-04-01',
              items: [
                {
                  sku: 'SKU-NEW',
                  name: 'Produk Baru Historis',
                  quantity: 2,
                  salePrice: 5000,
                  buyPrice: 3000,
                },
              ],
            },
          ],
        })
      );
      expect(createdRes.status).toBe(200);
      const createdBody = (await createdRes.json()) as { createdProducts: number };
      expect(createdBody.createdProducts).toBe(1);
      expect(createdDb.getSyncBumps()).toHaveLength(1);
      expect(createdDb.getSyncBumps()[0]?.bindings).toEqual(['products']);

      const existingDb = makeMockDb({
        existingSaleNumbers: [],
        skuLookupSequence: [[{ id: 'prod-1', sku: 'SKU-1' }]],
      });
      const existingRes = await retailImportSalesPost(
        makeContext('https://example.com/api/reports/retail/import-sales', 'POST', existingDb, {
          invoices: [
            {
              notaNo: 'INV-HIST-2',
              saleDate: '2026-04-01',
              items: [
                {
                  sku: 'SKU-1',
                  name: 'Kopi Tubruk',
                  quantity: 1,
                  salePrice: 5000,
                  buyPrice: 3000,
                },
              ],
            },
          ],
        })
      );
      expect(existingRes.status).toBe(200);
      const existingBody = (await existingRes.json()) as { createdProducts: number };
      expect(existingBody.createdProducts).toBe(0);
      expect(existingDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('POS routine exclusions: checkout & parked-notes NEVER bump sync_versions', () => {
    it('POST /api/pos/checkout emits 0 sync_versions bumps, 0 audit_logs writes, and returns updated_products with ISO updated_at', async () => {
      const db = makeMockDb();
      const res = await posCheckoutPost(
        makeContext('https://example.com/api/pos/checkout', 'POST', db, {
          items: [{ product_id: 'prod-1', product_name: 'Kopi Tubruk', qty: 2, price: 5000 }],
          subtotal: 10000,
          discount: 0,
          total_amount: 10000,
          paid_cash: 10000,
          paid_deposit: 0,
          paid_credit: 0,
        })
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        updated_products: Array<{ id: string; stock: number; updated_at: string }>;
      };
      expect(body.updated_products).toHaveLength(1);
      expect(body.updated_products[0]?.id).toBe('prod-1');
      expect(body.updated_products[0]?.stock).toBe(8);
      expect(body.updated_products[0]?.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('GET, POST, and DELETE /api/pos/parked-notes emit 0 sync_versions bumps and 0 audit_logs writes', async () => {
      const getDb = makeMockDb({
        expiredParkedNotes: [
          {
            id: 'pn-exp-1',
            items_json: JSON.stringify([{ product_id: 'prod-1', qty: 2, stock_reserved: true }]),
          },
        ],
      });
      const getRes = await parkedNotesGet(
        makeContext('https://example.com/api/pos/parked-notes?cleanup_expired=true', 'GET', getDb)
      );
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as { cleanedCount: number };
      expect(getBody.cleanedCount).toBe(1);
      expect(getDb.getSyncBumps()).toHaveLength(0);
      expect(getDb.getAuditLogWrites()).toHaveLength(0);

      const postDb = makeMockDb();
      const postRes = await parkedNotesPost(
        makeContext('https://example.com/api/pos/parked-notes', 'POST', postDb, {
          items: [{ product_id: 'prod-1', product_name: 'Kopi Tubruk', qty: 2, price: 5000 }],
          reserve_stock: true,
        })
      );
      expect(postRes.status).toBe(201);
      expect(postDb.getSyncBumps()).toHaveLength(0);
      expect(postDb.getAuditLogWrites()).toHaveLength(0);

      const delDb = makeMockDb({
        parkedNoteRow: {
          id: 'pn-1',
          note_number: 'HOLD-0001',
          member_id: null,
          status: 'parked',
          items_json: JSON.stringify([
            {
              product_id: 'prod-1',
              product_name: 'Kopi Tubruk',
              qty: 2,
              price: 5000,
              stock_reserved: true,
            },
          ]),
        },
      });
      const delRes = await parkedNotesDelete(
        makeContext(
          'https://example.com/api/pos/parked-notes?id=pn-1&action=cancel',
          'DELETE',
          delDb
        )
      );
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { restoredCount: number };
      expect(delBody.restoredCount).toBe(2);
      expect(delDb.getSyncBumps()).toHaveLength(0);
      expect(delDb.getAuditLogWrites()).toHaveLength(0);
    });
  });
});
