import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet as productsGet, onRequestPost as productsPost } from './index';
import {
  onRequestPut as productPut,
  onRequestPatch as productPatch,
  onRequestDelete as productDelete,
} from './[id]';
import { onRequestPost as stockMovementsPost } from './stock-movements';
import { onRequestPost as posCheckoutPost } from '../pos/checkout';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockProductRecord {
  id: string;
  sku: string;
  name: string;
  category_id: string | null;
  category_name: string | null;
  unit: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

const ISO_TIMESTAMP_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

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

function makeProductsMockDb(options?: {
  products?: MockProductRecord[];
  categories?: Array<{ id: string; name: string }>;
  syncVersion?: number | null;
  syncVersionUpdatedAt?: string;
}) {
  const executedSql: RecordedStatement[] = [];
  const productMap = new Map<string, MockProductRecord>();
  const categoryMap = new Map<string, string>();

  for (const cat of options?.categories ?? [
    { id: 'cat-1', name: 'MINUMAN' },
    { id: 'cat-2', name: 'SNACK' },
  ]) {
    categoryMap.set(cat.id, cat.name);
  }

  for (const row of options?.products ?? [
    {
      id: 'prod-1',
      sku: 'SKU-1',
      name: 'Kopi Tubruk',
      category_id: 'cat-1',
      category_name: 'MINUMAN',
      unit: 'pcs',
      buy_price: 3000,
      sell_price: 5000,
      stock: 10,
      min_stock_alert: 2,
      is_active: 1,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-05-01T08:00:00.000Z',
    },
    {
      id: 'prod-2',
      sku: 'SKU-2',
      name: 'Keripik Singkong',
      category_id: 'cat-2',
      category_name: 'SNACK',
      unit: 'pcs',
      buy_price: 4000,
      sell_price: 7000,
      stock: 5,
      min_stock_alert: 5,
      is_active: 1,
      created_at: '2026-01-02T00:00:00.000Z',
      updated_at: '2026-05-10T12:30:45.123Z',
    },
  ]) {
    productMap.set(row.id, { ...row });
  }

  let syncVersion =
    options?.syncVersion === undefined ? 7 : options.syncVersion;
  const batchedStatements: RecordedStatement[][] = [];
  // Intentionally distinct datetime('now') string (space separator, future timestamp)
  // to prove server_max_updated_at never leaks sync_versions.updated_at.
  const syncVersionUpdatedAt =
    options?.syncVersionUpdatedAt ?? '2099-12-31 23:59:59';

  const applyMutation = (sql: string, bindings: unknown[]) => {
    const normalizedSql = sql.replace(/\s+/g, ' ').trim();

    if (normalizedSql.startsWith('INSERT INTO sync_versions')) {
      syncVersion = syncVersion === null ? 1 : syncVersion + 1;
      return 1;
    }

    if (normalizedSql.startsWith('INSERT INTO products (')) {
      const [
        id,
        sku,
        name,
        categoryId,
        unit,
        buyPrice,
        sellPrice,
        stock,
        minStockAlert,
        isActive,
        createdAt,
        updatedAt,
      ] = bindings as [
        string,
        string,
        string,
        string | null,
        string,
        number,
        number,
        number,
        number,
        number,
        string,
        string,
      ];
      productMap.set(id, {
        id,
        sku,
        name,
        category_id: categoryId,
        category_name: categoryId ? categoryMap.get(categoryId) ?? null : null,
        unit,
        buy_price: buyPrice,
        sell_price: sellPrice,
        stock,
        min_stock_alert: minStockAlert,
        is_active: isActive,
        created_at: createdAt,
        updated_at: updatedAt,
      });
      return 1;
    }

    if (
      normalizedSql.startsWith('UPDATE products SET sku = ?, name = ?, category_id = ?, unit = ?')
    ) {
      const [
        sku,
        name,
        categoryId,
        unit,
        buyPrice,
        sellPrice,
        stock,
        minStockAlert,
        isActive,
        updatedAt,
        id,
      ] = bindings as [
        string,
        string,
        string | null,
        string,
        number,
        number,
        number,
        number,
        number,
        string,
        string,
      ];
      const existing = productMap.get(id);
      if (existing) {
        existing.sku = sku;
        existing.name = name;
        existing.category_id = categoryId;
        existing.category_name = categoryId ? categoryMap.get(categoryId) ?? null : null;
        existing.unit = unit;
        existing.buy_price = buyPrice;
        existing.sell_price = sellPrice;
        existing.stock = stock;
        existing.min_stock_alert = minStockAlert;
        existing.is_active = isActive;
        existing.updated_at = updatedAt;
      }
      return 1;
    }

    if (normalizedSql.startsWith('UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?')) {
      const [updatedAt, id] = bindings as [string, string];
      const existing = productMap.get(id);
      if (existing) {
        existing.is_active = 0;
        existing.updated_at = updatedAt;
      }
      return existing ? 1 : 0;
    }

    if (normalizedSql.includes('UPDATE products SET stock = stock + ?, buy_price = CASE')) {
      const [qty, unitCost, _unitCost2, updatedAt, id] = bindings as [
        number,
        number,
        number,
        string,
        string,
      ];
      const existing = productMap.get(id);
      if (existing) {
        existing.stock += qty;
        if (unitCost > 0) existing.buy_price = unitCost;
        existing.updated_at = updatedAt;
      }
      return existing ? 1 : 0;
    }

    if (normalizedSql.includes('UPDATE products SET stock = CASE WHEN stock >= ? THEN stock + ? - ?')) {
      const [_qtyOutCheck, qtyIn, qtyOut, updatedAt, id] = bindings as [
        number,
        number,
        number,
        string,
        string,
      ];
      const existing = productMap.get(id);
      if (existing) {
        existing.stock = existing.stock + qtyIn - qtyOut;
        existing.updated_at = updatedAt;
      }
      return existing ? 1 : 0;
    }

    if (normalizedSql.includes('UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?')) {
      const [qtyIn, updatedAt, id] = bindings as [number, string, string];
      const existing = productMap.get(id);
      if (existing) {
        existing.stock += qtyIn;
        existing.updated_at = updatedAt;
      }
      return existing ? 1 : 0;
    }

    if (normalizedSql.includes('UPDATE products SET stock = CASE WHEN stock >= ? THEN stock - ?')) {
      const [_neededCheck, neededQty, updatedAt, id] = bindings as [
        number,
        number,
        string,
        string,
      ];
      const existing = productMap.get(id);
      if (existing) {
        existing.stock -= neededQty;
        existing.updated_at = updatedAt;
      }
      return existing ? 1 : 0;
    }

    return 1;
  };

  const filterProducts = (sql: string, bindings: unknown[]): MockProductRecord[] => {
    let rows = Array.from(productMap.values());
    let idx = 0;

    if (sql.includes('p.updated_at > ?')) {
      const updatedAfter = String(bindings[idx++] ?? '');
      rows = rows.filter((r) => r.updated_at > updatedAfter);
    }
    if (sql.includes('LOWER(p.sku) LIKE ?')) {
      const pat = String(bindings[idx++] ?? '').replace(/%/g, '').toLowerCase();
      idx++;
      rows = rows.filter(
        (r) => r.sku.toLowerCase().includes(pat) || r.name.toLowerCase().includes(pat)
      );
    }
    if (sql.includes('p.category_id = ?')) {
      const catId = String(bindings[idx++] ?? '');
      rows = rows.filter((r) => r.category_id === catId);
    }
    if (sql.includes('p.is_active = 1')) {
      rows = rows.filter((r) => r.is_active === 1);
    }
    if (sql.includes('p.stock > 0')) {
      rows = rows.filter((r) => r.stock > 0);
    }
    if (sql.includes('p.stock <= p.min_stock_alert')) {
      rows = rows.filter((r) => r.stock <= r.min_stock_alert);
    }
    if (sql.includes('COALESCE(p.buy_price, 0) <= 0')) {
      rows = rows.filter((r) => (r.buy_price ?? 0) <= 0);
    }

    if (sql.includes('ORDER BY p.updated_at ASC, p.id ASC')) {
      rows.sort((a, b) =>
        a.updated_at !== b.updated_at
          ? a.updated_at.localeCompare(b.updated_at)
          : a.id.localeCompare(b.id)
      );
    } else {
      rows.sort((a, b) => a.name.localeCompare(b.name));
    }

    if (sql.includes('LIMIT ? OFFSET ?')) {
      const limit = Number(bindings[bindings.length - 2] ?? 10);
      const offset = Number(bindings[bindings.length - 1] ?? 0);
      rows = rows.slice(offset, offset + limit);
    }

    return rows.map((r) => ({ ...r }));
  };

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async all<T = unknown>() {
      executedSql.push({ sql, bindings });
      if (sql.includes('FROM products p') && sql.includes('WHERE p.id IN')) {
        const ids = new Set(bindings.map((b) => String(b)));
        const rows = Array.from(productMap.values())
          .filter((p) => ids.has(p.id))
          .map((p) => ({ ...p }));
        return { results: rows as unknown as T[], success: true };
      }
      if (sql.includes('FROM products') && sql.includes('WHERE id IN')) {
        const ids = new Set(bindings.map((b) => String(b)));
        const rows = Array.from(productMap.values())
          .filter((p) => ids.has(p.id))
          .map((p) => ({ ...p }));
        return { results: rows as unknown as T[], success: true };
      }
      if (sql.includes('FROM products p') && sql.includes('LEFT JOIN product_categories pc')) {
        return { results: filterProducts(sql, bindings) as unknown as T[], success: true };
      }
      return { results: [] as T[], success: true };
    },
    async first<T = unknown>() {
      executedSql.push({ sql, bindings });
      if (sql.includes('FROM sync_versions')) {
        return (
          syncVersion !== null
            ? { version: syncVersion, updated_at: syncVersionUpdatedAt }
            : null
        ) as T;
      }
      if (sql.includes('SELECT COUNT(*) AS total FROM products p')) {
        return { total: filterProducts(sql, bindings).length } as T;
      }
      if (sql.includes('AS low_stock_count')) {
        const count = Array.from(productMap.values()).filter(
          (p) => p.stock <= p.min_stock_alert
        ).length;
        return { low_stock_count: count } as T;
      }
      if (sql.includes('COALESCE(buy_price, 0) <= 0')) {
        const count = Array.from(productMap.values()).filter(
          (p) => p.is_active === 1 && p.buy_price <= 0
        ).length;
        return { count } as T;
      }
      if (sql.includes('SELECT id, name FROM product_categories WHERE id = ?')) {
        const id = String(bindings[0] ?? '');
        const name = categoryMap.get(id);
        return (name ? { id, name } : null) as T;
      }
      if (sql.includes('SELECT id FROM product_categories WHERE id = ?')) {
        const id = String(bindings[0] ?? '');
        return (categoryMap.has(id) ? { id } : null) as T;
      }
      if (sql.includes('LOWER(TRIM(p.sku)) = LOWER(?)')) {
        const needle = String(bindings[0] ?? '').trim().toLowerCase();
        const found = Array.from(productMap.values()).find(
          (p) => p.sku.trim().toLowerCase() === needle
        );
        return (found ? { ...found } : null) as T;
      }
      if (sql.includes('FROM products p') && sql.includes('WHERE p.id = ?')) {
        const id = String(bindings[0] ?? '');
        const found = productMap.get(id);
        return (found ? { ...found } : null) as T;
      }
      if (sql.includes('FROM products WHERE id = ?')) {
        const id = String(bindings[0] ?? '');
        const found = productMap.get(id);
        return (found ? { ...found } : null) as T;
      }
      if (sql.includes('FROM cashier_shifts')) {
        return { id: 'shift-1' } as T;
      }
      return null as T;
    },
    async run() {
      executedSql.push({ sql, bindings });
      const changes = applyMutation(sql, bindings);
      return { success: true, meta: { changes } };
    },
  });

  return {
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
      batchedStatements.push(
        statements.map((s) => ({ sql: s.sql, bindings: s.bindings }))
      );
      return statements.map((s) => {
        executedSql.push({ sql: s.sql, bindings: s.bindings });
        const changes = applyMutation(s.sql, s.bindings);
        return { success: true, meta: { changes } };
      });
    },
    executedSql,
    batchedStatements,
    getSyncBumps() {
      return executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    },
    getAuditLogWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getStockMovementWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('stock_movements'));
    },
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof makeProductsMockDb>,
  options?: {
    body?: unknown;
    params?: Record<string, string>;
    user?: AuthUser | null;
  }
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, {
      method,
      ...(options?.body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(options.body),
          }
        : {}),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: {
      user: options?.user === null ? undefined : (options?.user ?? makeAdminUser()),
      sessionId: options?.user === null ? undefined : 'sess-1',
    },
    params: options?.params ?? {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/products',
  };
}

describe('Phase 120 GET /api/products (?updated_after= delta sync & full catalog) + mutation payloads', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /api/products?updated_after=<ISO>', () => {
    it('returns 401 when unauthenticated', async () => {
      const db = makeProductsMockDb();
      const res = await productsGet(
        makeContext(
          'https://example.com/api/products?updated_after=2026-05-01T00:00:00.000Z',
          'GET',
          db,
          { user: null }
        )
      );
      expect(res.status).toBe(401);
      expect(db.executedSql).toHaveLength(0);
    });

    it('returns 400 when updated_after is malformed', async () => {
      const db = makeProductsMockDb();
      const malformedRes = await productsGet(
        makeContext('https://example.com/api/products?updated_after=not-a-date', 'GET', db)
      );
      expect(malformedRes.status).toBe(400);
      expect(db.executedSql).toHaveLength(0);

      const numericRes = await productsGet(
        makeContext('https://example.com/api/products?updated_after=123456', 'GET', db)
      );
      expect(numericRes.status).toBe(400);
      expect(db.executedSql).toHaveLength(0);
    });

    it('queries unwrapped WHERE p.updated_at > ? and returns delta items with server_max_updated_at derived strictly from products.updated_at', async () => {
      const db = makeProductsMockDb({
        syncVersion: 12,
        syncVersionUpdatedAt: '2099-12-31 23:59:59',
      });
      const updatedAfter = '2026-05-05T00:00:00.000Z';

      const res = await productsGet(
        makeContext(
          `https://example.com/api/products?updated_after=${encodeURIComponent(updatedAfter)}`,
          'GET',
          db
        )
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        items: Array<{ id: string; sku: string; category_name: string | null; updated_at: string }>;
        delta: boolean;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };

      expect(body.delta).toBe(true);
      expect(body.sync_version).toBe(12);
      expect(body.items).toHaveLength(1);
      expect(body.items[0]?.id).toBe('prod-2');
      expect(body.items[0]?.category_name).toBe('SNACK');
      expect(body.server_max_updated_at).toBe('2026-05-10T12:30:45.123Z');
      expect(body.server_max_updated_at).not.toBe('2099-12-31 23:59:59');

      const deltaSelect = db.executedSql.find((q) =>
        q.sql.includes('FROM products p') && q.sql.includes('ORDER BY p.updated_at ASC, p.id ASC')
      );
      expect(deltaSelect).toBeDefined();
      expect(deltaSelect?.sql).toContain('WHERE p.updated_at > ?');
      expect(deltaSelect?.sql).not.toMatch(/COALESCE\s*\(\s*p\.updated_at/i);
      expect(deltaSelect?.sql).not.toMatch(/DATETIME\s*\(\s*p\.updated_at/i);
      expect(deltaSelect?.bindings[0]).toBe(updatedAfter);
    });

    it('returns empty items and server_max_updated_at === updated_after when 0 rows changed', async () => {
      const db = makeProductsMockDb({ syncVersion: 9 });
      const updatedAfter = '2026-06-01T00:00:00.000Z';

      const res = await productsGet(
        makeContext(
          `https://example.com/api/products?updated_after=${encodeURIComponent(updatedAfter)}`,
          'GET',
          db
        )
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        items: unknown[];
        delta: boolean;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };
      expect(body).toEqual({
        items: [],
        delta: true,
        sync_version: 9,
        server_max_updated_at: updatedAfter,
      });
    });
  });

  describe('GET /api/products full-catalog & paginated backward compatibility', () => {
    it('full-catalog mode returns { products, total, sync_version, server_max_updated_at } from products.updated_at', async () => {
      const db = makeProductsMockDb({
        syncVersion: 15,
        syncVersionUpdatedAt: '2099-12-31 23:59:59',
      });
      const res = await productsGet(
        makeContext('https://example.com/api/products', 'GET', db)
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        products: Array<{ id: string }>;
        total: number;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };
      expect(body.total).toBe(2);
      expect(body.products).toHaveLength(2);
      expect(body.sync_version).toBe(15);
      expect(body.server_max_updated_at).toBe('2026-05-10T12:30:45.123Z');

      const emptyDb = makeProductsMockDb({ products: [], syncVersion: 15 });
      const emptyRes = await productsGet(
        makeContext('https://example.com/api/products', 'GET', emptyDb)
      );
      expect(emptyRes.status).toBe(200);
      const emptyBody = (await emptyRes.json()) as {
        products: unknown[];
        total: number;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };
      expect(emptyBody.total).toBe(0);
      expect(emptyBody.sync_version).toBe(15);
      expect(emptyBody.server_max_updated_at).toBeNull();
    });

    it('paginated mode preserves { products, total, low_stock_count, missing_buy_price_count, page, limit }', async () => {
      const db = makeProductsMockDb();
      const res = await productsGet(
        makeContext('https://example.com/api/products?page=1&limit=10', 'GET', db)
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        products: unknown[];
        total: number;
        low_stock_count: number;
        missing_buy_price_count: number;
        page: number;
        limit: number;
      };
      expect(body.products).toHaveLength(2);
      expect(body.total).toBe(2);
      expect(body.low_stock_count).toBe(1);
      expect(body.missing_buy_price_count).toBe(0);
      expect(body.page).toBe(1);
      expect(body.limit).toBe(10);
    });
  });

  describe('Routine product/stock mutations return updated payloads with atomic sync_versions on single POST and 0 audit_logs writes', () => {
    it('POST /api/products (single) batches product insert + atomic sync_versions bump with 0 audit_logs and 0 stock_movements', async () => {
      const db = makeProductsMockDb({ syncVersion: 11 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          body: {
            sku: 'SKU-NEW',
            name: 'Air Mineral',
            category_id: 'cat-1',
            buy_price: 2000,
            sell_price: 3500,
            stock: 24,
            unit: 'botol',
          },
        })
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        product: {
          sku: string;
          stock: number;
          category_name: string | null;
          updated_at: string;
        };
        sync_version: number | null;
      };
      expect(body.product.sku).toBe('SKU-NEW');
      expect(body.product.stock).toBe(24);
      expect(body.product.category_name).toBe('MINUMAN');
      expect(body.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(body.sync_version).toBe(12);
      expect(db.batchedStatements).toHaveLength(1);
      expect(db.batchedStatements[0]).toHaveLength(2);
      expect(db.batchedStatements[0]?.[0]?.sql).toContain('INSERT INTO products');
      expect(db.batchedStatements[0]?.[1]?.sql).toContain('INSERT INTO sync_versions');
      expect(db.batchedStatements[0]?.[1]?.bindings).toEqual(['products']);
      expect(db.getSyncBumps()).toHaveLength(1);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getStockMovementWrites()).toHaveLength(0);
    });

    it('operator POS POST /api/products returns 201, bumps sync_versions + critical_stock delta atomically, with 0 audit_logs and 0 stock_movements', async () => {
      const operatorUser: AuthUser = {
        ...makeAdminUser(),
        id: 'op-1',
        email: 'kasir@siskop.test',
        full_name: 'Kasir Toko',
        role: 'operator',
        can_access_pos: true,
        restrictions: [],
      };
      const db = makeProductsMockDb({ syncVersion: 20 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          user: operatorUser,
          body: {
            sku: 'SKU-OP-1',
            name: 'Teh Botol',
            buy_price: 0,
            sell_price: 4500,
            stock: 1,
            min_stock_alert: 5,
            unit: 'botol',
          },
        })
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        product: { id: string; sku: string; buy_price: number; sell_price: number };
        sync_version: number | null;
      };
      expect(body.product.sku).toBe('SKU-OP-1');
      expect(body.product.buy_price).toBe(0);
      expect(body.product.sell_price).toBe(4500);
      expect(body.sync_version).toBe(21);
      expect(db.batchedStatements).toHaveLength(1);
      expect(db.batchedStatements[0]).toHaveLength(3);
      expect(db.batchedStatements[0]?.[0]?.sql).toContain('INSERT INTO products');
      expect(db.batchedStatements[0]?.[1]?.sql).toContain('INSERT INTO sync_versions');
      expect(db.batchedStatements[0]?.[1]?.bindings).toEqual(['products']);
      expect(db.batchedStatements[0]?.[2]?.sql).toContain('UPDATE dashboard_metrics');
      expect(db.getSyncBumps()).toHaveLength(1);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getStockMovementWrites()).toHaveLength(0);
    });

    it('POST /api/products rejects restricted operator with 403 and performs 0 writes', async () => {
      const restrictedOp: AuthUser = {
        ...makeAdminUser(),
        id: 'op-2',
        email: 'restricted@siskop.test',
        full_name: 'Operator Terbatas',
        role: 'operator',
        can_access_pos: true,
        restrictions: ['quick_add_product'],
      };
      const db = makeProductsMockDb({ syncVersion: 20 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          user: restrictedOp,
          body: {
            sku: 'SKU-BLOCK',
            name: 'Produk Terlarang',
            sell_price: 5000,
          },
        })
      );
      expect(res.status).toBe(403);
      expect(db.batchedStatements).toHaveLength(0);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getStockMovementWrites()).toHaveLength(0);
    });

    it('POST /api/products rejects operator with pos restriction with 403 and performs 0 writes', async () => {
      const posRestrictedOp: AuthUser = {
        ...makeAdminUser(),
        id: 'op-3',
        email: 'nopos@siskop.test',
        full_name: 'Operator Non-POS',
        role: 'operator',
        can_access_pos: true,
        restrictions: ['pos'],
      };
      const db = makeProductsMockDb({ syncVersion: 20 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          user: posRestrictedOp,
          body: {
            sku: 'SKU-BLOCK-POS',
            name: 'Produk Terlarang POS',
            sell_price: 5000,
          },
        })
      );
      expect(res.status).toBe(403);
      expect(db.batchedStatements).toHaveLength(0);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getStockMovementWrites()).toHaveLength(0);
    });

    it('POST /api/products returns 409 with existing_product metadata on duplicate SKU', async () => {
      const db = makeProductsMockDb({ syncVersion: 7 });
      const res = await productsPost(
        makeContext('https://example.com/api/products', 'POST', db, {
          body: {
            sku: 'sku-1',
            name: 'Kopi Duplikat',
            sell_price: 9000,
          },
        })
      );
      expect(res.status).toBe(409);
      const body = (await res.json()) as {
        error: string;
        existing_product?: {
          id: string;
          sku: string;
          name: string;
          category_id: string | null;
          category_name: string | null;
          sell_price: number;
          buy_price: number;
          stock: number;
          unit: string;
          is_active: boolean;
        };
      };
      expect(body.error).toContain('sku-1');
      expect(body.existing_product).toMatchObject({
        id: 'prod-1',
        sku: 'SKU-1',
        name: 'Kopi Tubruk',
        category_id: 'cat-1',
        category_name: 'MINUMAN',
        sell_price: 5000,
        buy_price: 3000,
        stock: 10,
        unit: 'pcs',
        is_active: true,
      });
      expect(db.batchedStatements).toHaveLength(0);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getStockMovementWrites()).toHaveLength(0);
    });

    it('GET /api/products?need_cost_check=1 aliases missing_buy_price=1 and filters buy_price <= 0', async () => {
      const db = makeProductsMockDb({
        products: [
          {
            id: 'prod-priced',
            sku: 'SKU-P1',
            name: 'Kopi Hitam',
            category_id: 'cat-1',
            category_name: 'MINUMAN',
            unit: 'pcs',
            buy_price: 3000,
            sell_price: 5000,
            stock: 10,
            min_stock_alert: 2,
            is_active: 1,
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-05-01T08:00:00.000Z',
          },
          {
            id: 'prod-zero',
            sku: 'SKU-Z1',
            name: 'Roti Cepat',
            category_id: 'cat-2',
            category_name: 'SNACK',
            unit: 'pcs',
            buy_price: 0,
            sell_price: 4000,
            stock: 1,
            min_stock_alert: 0,
            is_active: 1,
            created_at: '2026-01-02T00:00:00.000Z',
            updated_at: '2026-05-02T08:00:00.000Z',
          },
        ],
      });

      const res = await productsGet(
        makeContext('https://example.com/api/products?page=1&limit=10&need_cost_check=1', 'GET', db)
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        products: Array<{ id: string; buy_price: number }>;
        total: number;
        missing_buy_price_count: number;
      };
      expect(body.total).toBe(1);
      expect(body.missing_buy_price_count).toBe(1);
      expect(body.products.map((p) => p.id)).toEqual(['prod-zero']);

      const resTrue = await productsGet(
        makeContext('https://example.com/api/products?need_cost_check=true', 'GET', db)
      );
      expect(resTrue.status).toBe(200);
      const bodyTrue = (await resTrue.json()) as {
        products: Array<{ id: string; buy_price: number }>;
        total: number;
      };
      expect(bodyTrue.total).toBe(1);
      expect(bodyTrue.products.map((p) => p.id)).toEqual(['prod-zero']);

      const resMissing = await productsGet(
        makeContext('https://example.com/api/products?missing_buy_price=1', 'GET', db)
      );
      expect(resMissing.status).toBe(200);
      const bodyMissing = (await resMissing.json()) as {
        products: Array<{ id: string }>;
        total: number;
      };
      expect(bodyMissing.total).toBe(1);
      expect(bodyMissing.products.map((p) => p.id)).toEqual(['prod-zero']);
    });

    it('PUT and PATCH /api/products/:id return { product, sync_version } with 0 sync bumps and 0 audit_logs writes', async () => {
      const db = makeProductsMockDb({ syncVersion: 11 });
      const putRes = await productPut(
        makeContext('https://example.com/api/products/prod-1', 'PUT', db, {
          params: { id: 'prod-1' },
          body: { name: 'Kopi Tubruk Spesial', sell_price: 6000, stock: 18 },
        })
      );
      expect(putRes.status).toBe(200);
      const putBody = (await putRes.json()) as {
        product: { name: string; sell_price: number; stock: number; category_name: string | null; updated_at: string };
        sync_version: number | null;
      };
      expect(putBody.product.name).toBe('Kopi Tubruk Spesial');
      expect(putBody.product.sell_price).toBe(6000);
      expect(putBody.product.stock).toBe(18);
      expect(putBody.product.category_name).toBe('MINUMAN');
      expect(putBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(putBody.sync_version).toBe(11);

      const patchRes = await productPatch(
        makeContext('https://example.com/api/products/prod-1', 'PATCH', db, {
          params: { id: 'prod-1' },
          body: { sell_price: 6500 },
        })
      );
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        product: { sell_price: number; updated_at: string };
        sync_version: number | null;
      };
      expect(patchBody.product.sell_price).toBe(6500);
      expect(patchBody.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(patchBody.sync_version).toBe(11);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('DELETE /api/products/:id?soft=true returns deactivated product + sync_version with 0 sync bumps and 0 audit_logs writes', async () => {
      const db = makeProductsMockDb({ syncVersion: 11 });
      const res = await productDelete(
        makeContext('https://example.com/api/products/prod-1?soft=true', 'DELETE', db, {
          params: { id: 'prod-1' },
        })
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        success: boolean;
        id: string;
        deactivated: boolean;
        product: { id: string; is_active: boolean; category_name: string | null; updated_at: string };
        sync_version: number | null;
      };
      expect(body.success).toBe(true);
      expect(body.deactivated).toBe(true);
      expect(body.product.id).toBe('prod-1');
      expect(body.product.is_active).toBe(false);
      expect(body.product.category_name).toBe('MINUMAN');
      expect(body.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(body.sync_version).toBe(11);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('POST /api/products/stock-movements Case 1 & Case 2 return updated products/product + sync_version with 0 sync bumps and 0 audit_logs', async () => {
      const db = makeProductsMockDb({ syncVersion: 14 });
      const case1Res = await stockMovementsPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', db, {
          body: {
            movement_type: 'restock',
            items: [
              { product_id: 'prod-1', qty: 5, unit_cost: 3200 },
              { product_id: 'prod-2', qty: 3, unit_cost: 4100 },
            ],
          },
        })
      );
      expect(case1Res.status).toBe(201);
      const case1Body = (await case1Res.json()) as {
        products: Array<{
          id: string;
          stock: number;
          buy_price: number;
          category_name: string | null;
          updated_at: string;
        }>;
        sync_version: number | null;
      };
      expect(case1Body.sync_version).toBe(14);
      expect(case1Body.products).toHaveLength(2);
      const p1 = case1Body.products.find((p) => p.id === 'prod-1');
      expect(p1?.stock).toBe(15);
      expect(p1?.buy_price).toBe(3200);
      expect(p1?.category_name).toBe('MINUMAN');
      expect(p1?.updated_at).toMatch(ISO_TIMESTAMP_REGEX);

      const case2Res = await stockMovementsPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', db, {
          body: {
            movement_type: 'adjustment',
            product_id: 'prod-1',
            qty_delta: -2,
          },
        })
      );
      expect(case2Res.status).toBe(201);
      const case2Body = (await case2Res.json()) as {
        new_stock: number;
        product: { id: string; stock: number; category_name: string | null; updated_at: string };
        sync_version: number | null;
      };
      expect(case2Body.new_stock).toBe(13);
      expect(case2Body.product.id).toBe('prod-1');
      expect(case2Body.product.stock).toBe(13);
      expect(case2Body.product.category_name).toBe('MINUMAN');
      expect(case2Body.product.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(case2Body.sync_version).toBe(14);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('POST /api/pos/checkout returns updated_products with ISO updated_at, 0 sync bumps, and 0 audit_logs writes', async () => {
      const db = makeProductsMockDb({ syncVersion: 14 });
      const res = await posCheckoutPost(
        makeContext('https://example.com/api/pos/checkout', 'POST', db, {
          body: {
            items: [{ product_id: 'prod-1', product_name: 'Kopi Tubruk', qty: 3, price: 5000 }],
            subtotal: 15000,
            discount: 0,
            total_amount: 15000,
            paid_cash: 15000,
            paid_deposit: 0,
            paid_credit: 0,
          },
        })
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        success: boolean;
        updated_products: Array<{ id: string; stock: number; updated_at: string }>;
      };
      expect(body.success).toBe(true);
      expect(body.updated_products).toHaveLength(1);
      expect(body.updated_products[0]?.id).toBe('prod-1');
      expect(body.updated_products[0]?.stock).toBe(7);
      expect(body.updated_products[0]?.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });
  });
});
