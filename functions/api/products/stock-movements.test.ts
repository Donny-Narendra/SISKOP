import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet, onRequestPost } from './stock-movements';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockPurchaseRow {
  id: string;
  invoice_number: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  purchase_date: string;
  total_amount: number;
  payment_status: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface MockPurchaseItemRow {
  id: string;
  purchase_id: string;
  product_id: string | null;
  product_sku: string | null;
  product_name: string | null;
  product_unit: string | null;
  qty: number;
  buy_price: number;
  subtotal: number;
  created_at: string;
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

function makeStockMovementsMockDb(options?: {
  purchases?: MockPurchaseRow[];
  purchaseItems?: MockPurchaseItemRow[];
  products?: MockProductRecord[];
  productsSyncVersion?: number | null;
  purchasesSyncVersion?: number | null;
  syncVersionUpdatedAt?: string;
}) {
  const executedSql: RecordedStatement[] = [];
  const batchCalls: RecordedStatement[][] = [];

  const purchaseMap = new Map<string, MockPurchaseRow>();
  for (const row of options?.purchases ?? []) {
    purchaseMap.set(row.id, { ...row });
  }

  const purchaseItemsList: MockPurchaseItemRow[] = (options?.purchaseItems ?? []).map((item) => ({
    ...item,
  }));

  const productMap = new Map<string, MockProductRecord>();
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
      name: 'Gula Pasir',
      category_id: 'cat-2',
      category_name: 'SEMBAKO',
      unit: 'kg',
      buy_price: 12000,
      sell_price: 15000,
      stock: 5,
      min_stock_alert: 2,
      is_active: 1,
      created_at: '2026-01-02T00:00:00.000Z',
      updated_at: '2026-05-02T08:00:00.000Z',
    },
  ]) {
    productMap.set(row.id, { ...row });
  }

  const productsSyncVersion =
    options?.productsSyncVersion === undefined ? 7 : options.productsSyncVersion;
  const purchasesSyncVersion =
    options?.purchasesSyncVersion === undefined ? 3 : options.purchasesSyncVersion;
  const syncVersionUpdatedAt = options?.syncVersionUpdatedAt ?? '2099-12-31 23:59:59';

  const filterPurchases = (sql: string, bindings: unknown[]): MockPurchaseRow[] => {
    let rows = Array.from(purchaseMap.values());
    let idx = 0;

    if (sql.includes('pu.updated_at > ?')) {
      const updatedAfter = String(bindings[idx++] ?? '');
      rows = rows.filter((r) => r.updated_at > updatedAfter);
    }
    if (sql.includes('pu.purchase_date >= ?')) {
      const startDate = String(bindings[idx++] ?? '');
      rows = rows.filter((r) => r.purchase_date >= startDate);
    }
    if (sql.includes('pu.purchase_date <= ?')) {
      const endDate = String(bindings[idx++] ?? '');
      rows = rows.filter((r) => r.purchase_date <= endDate);
    }
    if (sql.includes("LOWER(COALESCE(pu.invoice_number, '')) LIKE ?")) {
      const pat = String(bindings[idx++] ?? '').replace(/%/g, '').toLowerCase();
      rows = rows.filter((r) => (r.invoice_number ?? '').toLowerCase().includes(pat));
    }

    if (sql.includes('ORDER BY pu.updated_at ASC, pu.id ASC')) {
      rows.sort((a, b) =>
        a.updated_at !== b.updated_at
          ? a.updated_at.localeCompare(b.updated_at)
          : a.id.localeCompare(b.id)
      );
    } else {
      rows.sort((a, b) =>
        a.purchase_date !== b.purchase_date
          ? b.purchase_date.localeCompare(a.purchase_date)
          : b.created_at.localeCompare(a.created_at)
      );
    }

    return rows.map((r) => ({ ...r }));
  };

  const applyMutation = (sql: string, bindings: unknown[]) => {
    const normalizedSql = sql.replace(/\s+/g, ' ').trim();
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

    if (normalizedSql.startsWith('INSERT INTO purchases (')) {
      const [
        id,
        invoice_number,
        supplier_id,
        supplier_name,
        purchase_date,
        total_amount,
        payment_status,
        notes,
        created_by,
        created_at,
        updated_at,
      ] = bindings as [
        string,
        string | null,
        string | null,
        string | null,
        string,
        number,
        string,
        string | null,
        string | null,
        string,
        string,
      ];
      purchaseMap.set(id, {
        id,
        invoice_number,
        supplier_id,
        supplier_name,
        purchase_date,
        total_amount,
        payment_status,
        notes,
        created_by,
        created_at,
        updated_at,
      });
      return 1;
    }

    return 1;
  };

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async all<T = unknown>() {
      executedSql.push({ sql, bindings });

      if (sql.includes('FROM purchases pu')) {
        return { results: filterPurchases(sql, bindings) as unknown as T[], success: true };
      }

      if (sql.includes('FROM purchase_items pi')) {
        let rows = purchaseItemsList;
        if (sql.includes('WHERE pi.purchase_id IN')) {
          const ids = new Set(bindings.map((b) => String(b)));
          rows = rows.filter((item) => ids.has(item.purchase_id));
        }
        rows = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
        return { results: rows.map((r) => ({ ...r })) as unknown as T[], success: true };
      }

      if (sql.includes('SELECT invoice_number FROM purchases WHERE invoice_number LIKE ?')) {
        const prefix = String(bindings[0] ?? '').replace(/%/g, '');
        const rows = Array.from(purchaseMap.values())
          .filter((p) => (p.invoice_number ?? '').startsWith(prefix))
          .map((p) => ({ invoice_number: p.invoice_number }));
        return { results: rows as unknown as T[], success: true };
      }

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

      return { results: [] as T[], success: true };
    },
    async first<T = unknown>() {
      executedSql.push({ sql, bindings });
      if (sql.includes('FROM sync_versions')) {
        const tableName = String(bindings[0] ?? '');
        const version = tableName === 'purchases' ? purchasesSyncVersion : productsSyncVersion;
        return (
          version !== null
            ? { version, updated_at: syncVersionUpdatedAt }
            : null
        ) as T;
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
      batchCalls.push(statements.map((s) => ({ sql: s.sql, bindings: s.bindings })));
      return statements.map((s) => {
        executedSql.push({ sql: s.sql, bindings: s.bindings });
        const changes = applyMutation(s.sql, s.bindings);
        return { success: true, meta: { changes } };
      });
    },
    executedSql,
    batchCalls,
    purchaseMap,
    getPurchaseItemQueries() {
      return executedSql.filter((q) => q.sql.includes('FROM purchase_items'));
    },
    getSyncBumps() {
      return executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    },
    getAuditLogWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof makeStockMovementsMockDb>,
  options?: {
    body?: unknown;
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
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/products/stock-movements',
  };
}

describe('Phase 121 /api/products/stock-movements purchases delta sync & restock payload', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('GET /api/products/stock-movements?mode=purchases', () => {
    it('returns 401 when unauthenticated and executes zero DB queries', async () => {
      const db = makeStockMovementsMockDb();
      const res = await onRequestGet(
        makeContext('https://example.com/api/products/stock-movements?mode=purchases', 'GET', db, {
          user: null,
        })
      );

      expect(res.status).toBe(401);
      expect(db.executedSql).toHaveLength(0);
    });

    it('full mode returns { purchases, total, sync_version, server_max_updated_at } and scopes purchase_items via IN (...)', async () => {
      const db = makeStockMovementsMockDb({
        purchasesSyncVersion: 5,
        syncVersionUpdatedAt: '2099-12-31 23:59:59',
        purchases: [
          {
            id: 'pur-1',
            invoice_number: 'PB2612-0001',
            supplier_id: null,
            supplier_name: 'Supplier A',
            purchase_date: '2026-12-10',
            total_amount: 30000,
            payment_status: 'paid',
            notes: null,
            created_by: 'admin-1',
            created_at: '2026-12-10T08:00:00.000Z',
            updated_at: '2026-12-10T08:00:00.000Z',
          },
          {
            id: 'pur-2',
            invoice_number: 'PB2612-0002',
            supplier_id: null,
            supplier_name: 'Supplier B',
            purchase_date: '2026-12-12',
            total_amount: 24000,
            payment_status: 'paid',
            notes: 'Catatan faktur',
            created_by: 'admin-1',
            created_at: '2026-12-12T09:30:00.000Z',
            updated_at: '2026-12-15T14:22:10.500Z',
          },
        ],
        purchaseItems: [
          {
            id: 'pi-1',
            purchase_id: 'pur-1',
            product_id: 'prod-1',
            product_sku: 'SKU-1',
            product_name: 'Kopi Tubruk',
            product_unit: 'pcs',
            qty: 10,
            buy_price: 3000,
            subtotal: 30000,
            created_at: '2026-12-10T08:00:00.000Z',
          },
          {
            id: 'pi-2',
            purchase_id: 'pur-2',
            product_id: 'prod-2',
            product_sku: 'SKU-2',
            product_name: 'Gula Pasir',
            product_unit: 'kg',
            qty: 2,
            buy_price: 12000,
            subtotal: 24000,
            created_at: '2026-12-12T09:30:00.000Z',
          },
        ],
      });

      const res = await onRequestGet(
        makeContext('https://example.com/api/products/stock-movements?mode=purchases', 'GET', db)
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        purchases: Array<MockPurchaseRow & { items: MockPurchaseItemRow[] }>;
        total: number;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };

      expect(body.total).toBe(2);
      expect(body.purchases).toHaveLength(2);
      expect(body.sync_version).toBe(5);
      expect(body.server_max_updated_at).toBe('2026-12-15T14:22:10.500Z');
      expect(body.server_max_updated_at).not.toBe('2099-12-31 23:59:59');
      expect(body.purchases[0]?.id).toBe('pur-2');
      expect(body.purchases[0]?.items).toHaveLength(1);
      expect(body.purchases[1]?.items).toHaveLength(1);

      const itemQueries = db.getPurchaseItemQueries();
      expect(itemQueries).toHaveLength(1);
      expect(itemQueries[0]?.sql).toContain('WHERE pi.purchase_id IN (?, ?)');
      expect(itemQueries[0]?.bindings).toEqual(['pur-2', 'pur-1']);
    });

    it('chunks purchase_items queries into <= 80 params when > 80 purchases match (85 -> 80 + 5)', async () => {
      const purchases: MockPurchaseRow[] = [];
      const purchaseItems: MockPurchaseItemRow[] = [];

      for (let i = 1; i <= 85; i += 1) {
        const id = `pur-${String(i).padStart(3, '0')}`;
        const ts = `2026-12-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(
          i % 60
        ).padStart(2, '0')}.000Z`;
        purchases.push({
          id,
          invoice_number: `PB2612-${String(i).padStart(4, '0')}`,
          supplier_id: null,
          supplier_name: null,
          purchase_date: '2026-12-01',
          total_amount: 3000,
          payment_status: 'paid',
          notes: null,
          created_by: 'admin-1',
          created_at: ts,
          updated_at: ts,
        });
        purchaseItems.push({
          id: `pi-${i}`,
          purchase_id: id,
          product_id: 'prod-1',
          product_sku: 'SKU-1',
          product_name: 'Kopi Tubruk',
          product_unit: 'pcs',
          qty: 1,
          buy_price: 3000,
          subtotal: 3000,
          created_at: ts,
        });
      }

      const db = makeStockMovementsMockDb({ purchases, purchaseItems, purchasesSyncVersion: 2 });
      const res = await onRequestGet(
        makeContext('https://example.com/api/products/stock-movements?mode=purchases', 'GET', db)
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        purchases: Array<MockPurchaseRow & { items: MockPurchaseItemRow[] }>;
        total: number;
      };
      expect(body.total).toBe(85);
      expect(body.purchases.every((p) => p.items.length === 1)).toBe(true);

      const itemQueries = db.getPurchaseItemQueries();
      expect(itemQueries).toHaveLength(2);
      expect(itemQueries[0]?.bindings).toHaveLength(80);
      expect(itemQueries[1]?.bindings).toHaveLength(5);
      for (const query of itemQueries) {
        expect(query.sql).toContain('WHERE pi.purchase_id IN (');
        expect(query.bindings.length).toBeLessThanOrEqual(80);
      }
    });

    it('returns 400 when updated_after is malformed or numeric-only', async () => {
      const db = makeStockMovementsMockDb();

      const badRes = await onRequestGet(
        makeContext(
          'https://example.com/api/products/stock-movements?mode=purchases&updated_after=not-a-timestamp',
          'GET',
          db
        )
      );
      expect(badRes.status).toBe(400);
      expect(db.executedSql).toHaveLength(0);

      const numericRes = await onRequestGet(
        makeContext(
          'https://example.com/api/products/stock-movements?mode=purchases&updated_after=1734000000',
          'GET',
          db
        )
      );
      expect(numericRes.status).toBe(400);
      expect(db.executedSql).toHaveLength(0);
    });

    it('delta mode executes unwrapped pu.updated_at > ? and scopes purchase_items strictly to changed IDs', async () => {
      const db = makeStockMovementsMockDb({
        purchasesSyncVersion: 9,
        syncVersionUpdatedAt: '2099-12-31 23:59:59',
        purchases: [
          {
            id: 'pur-old',
            invoice_number: 'PB2612-0001',
            supplier_id: null,
            supplier_name: null,
            purchase_date: '2026-12-01',
            total_amount: 3000,
            payment_status: 'paid',
            notes: null,
            created_by: 'admin-1',
            created_at: '2026-12-01T08:00:00.000Z',
            updated_at: '2026-12-01T08:00:00.000Z',
          },
          {
            id: 'pur-new',
            invoice_number: 'PB2612-0002',
            supplier_id: null,
            supplier_name: null,
            purchase_date: '2026-12-16',
            total_amount: 24000,
            payment_status: 'paid',
            notes: null,
            created_by: 'admin-1',
            created_at: '2026-12-16T10:00:00.000Z',
            updated_at: '2026-12-16T10:00:00.000Z',
          },
        ],
        purchaseItems: [
          {
            id: 'pi-old',
            purchase_id: 'pur-old',
            product_id: 'prod-1',
            product_sku: 'SKU-1',
            product_name: 'Kopi Tubruk',
            product_unit: 'pcs',
            qty: 1,
            buy_price: 3000,
            subtotal: 3000,
            created_at: '2026-12-01T08:00:00.000Z',
          },
          {
            id: 'pi-new',
            purchase_id: 'pur-new',
            product_id: 'prod-2',
            product_sku: 'SKU-2',
            product_name: 'Gula Pasir',
            product_unit: 'kg',
            qty: 2,
            buy_price: 12000,
            subtotal: 24000,
            created_at: '2026-12-16T10:00:00.000Z',
          },
        ],
      });

      const updatedAfter = '2026-12-10T00:00:00.000Z';
      const res = await onRequestGet(
        makeContext(
          `https://example.com/api/products/stock-movements?mode=purchases&updated_after=${encodeURIComponent(
            updatedAfter
          )}`,
          'GET',
          db
        )
      );
      expect(res.status).toBe(200);

      const body = (await res.json()) as {
        items: Array<MockPurchaseRow & { items: MockPurchaseItemRow[] }>;
        delta: boolean;
        sync_version: number | null;
        server_max_updated_at: string | null;
      };

      expect(body.delta).toBe(true);
      expect(body.sync_version).toBe(9);
      expect(body.server_max_updated_at).toBe('2026-12-16T10:00:00.000Z');
      expect(body.server_max_updated_at).not.toBe('2099-12-31 23:59:59');
      expect(body.items).toHaveLength(1);
      expect(body.items[0]?.id).toBe('pur-new');
      expect(body.items[0]?.items).toHaveLength(1);
      expect(body.items[0]?.items[0]?.id).toBe('pi-new');

      const purchaseSelect = db.executedSql.find((q) => q.sql.includes('FROM purchases pu'));
      expect(purchaseSelect).toBeDefined();
      expect(purchaseSelect?.sql).toContain('WHERE pu.updated_at > ?');
      expect(purchaseSelect?.sql).toContain('ORDER BY pu.updated_at ASC, pu.id ASC');
      expect(purchaseSelect?.sql).not.toMatch(/COALESCE\s*\(\s*pu\.updated_at/i);
      expect(purchaseSelect?.sql).not.toMatch(/DATETIME\s*\(\s*pu\.updated_at/i);
      expect(purchaseSelect?.bindings[0]).toBe(updatedAfter);

      const itemQueries = db.getPurchaseItemQueries();
      expect(itemQueries).toHaveLength(1);
      expect(itemQueries[0]?.sql).toContain('WHERE pi.purchase_id IN (?)');
      expect(itemQueries[0]?.bindings).toEqual(['pur-new']);
    });

    it('delta mode with 0 changed purchases returns empty items, server_max_updated_at === updatedAfter, and 0 purchase_items queries', async () => {
      const db = makeStockMovementsMockDb({
        purchasesSyncVersion: 9,
        purchases: [
          {
            id: 'pur-old',
            invoice_number: 'PB2612-0001',
            supplier_id: null,
            supplier_name: null,
            purchase_date: '2026-12-01',
            total_amount: 3000,
            payment_status: 'paid',
            notes: null,
            created_by: 'admin-1',
            created_at: '2026-12-01T08:00:00.000Z',
            updated_at: '2026-12-01T08:00:00.000Z',
          },
        ],
        purchaseItems: [
          {
            id: 'pi-old',
            purchase_id: 'pur-old',
            product_id: 'prod-1',
            product_sku: 'SKU-1',
            product_name: 'Kopi Tubruk',
            product_unit: 'pcs',
            qty: 1,
            buy_price: 3000,
            subtotal: 3000,
            created_at: '2026-12-01T08:00:00.000Z',
          },
        ],
      });

      const updatedAfter = '2026-12-20T00:00:00.000Z';
      const res = await onRequestGet(
        makeContext(
          `https://example.com/api/products/stock-movements?mode=purchases&updated_after=${encodeURIComponent(
            updatedAfter
          )}`,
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
      expect(db.getPurchaseItemQueries()).toHaveLength(0);
    });
  });

  describe('POST /api/products/stock-movements (Case 1 purchase / restock)', () => {
    it('returns updated_products, products, purchase with items, uniform ISO updated_at, 0 audit_logs writes, and 0 sync_versions bumps', async () => {
      const db = makeStockMovementsMockDb({
        productsSyncVersion: 11,
        purchasesSyncVersion: 4,
      });

      const res = await onRequestPost(
        makeContext('https://example.com/api/products/stock-movements', 'POST', db, {
          body: {
            movement_type: 'purchase',
            create_purchase: true,
            transaction_date: '2026-12-16',
            supplier_invoice_number: 'PB2612-0077',
            supplier_name: 'PT Kopi Nusantara',
            payment_status: 'paid',
            notes: 'Restock mingguan',
            items: [
              { product_id: 'prod-1', qty: 5, unit_cost: 3500 },
              { product_id: 'prod-2', qty: 2, unit_cost: 0 },
            ],
          },
        })
      );

      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        success: boolean;
        purchase_id: string;
        invoice_number: string;
        total_cost: number;
        products: Array<{
          id: string;
          stock: number;
          buy_price: number;
          category_name: string | null;
          updated_at: string;
        }>;
        updated_products: Array<{
          id: string;
          stock: number;
          buy_price: number;
          category_name: string | null;
          updated_at: string;
        }>;
        purchase: MockPurchaseRow & { items: MockPurchaseItemRow[] };
        sync_version: number | null;
        purchases_sync_version: number | null;
      };

      expect(body.success).toBe(true);
      expect(body.invoice_number).toBe('PB2612-0077');
      expect(body.total_cost).toBe(5 * 3500 + 2 * 12000);
      expect(body.sync_version).toBe(11);
      expect(body.purchases_sync_version).toBe(4);

      expect(body.updated_products).toEqual(body.products);
      expect(body.updated_products).toHaveLength(2);
      const prod1 = body.updated_products.find((p) => p.id === 'prod-1');
      const prod2 = body.updated_products.find((p) => p.id === 'prod-2');
      expect(prod1?.stock).toBe(15);
      expect(prod1?.buy_price).toBe(3500);
      expect(prod1?.category_name).toBe('MINUMAN');
      expect(prod2?.stock).toBe(7);
      expect(prod2?.buy_price).toBe(12000);
      expect(prod2?.category_name).toBe('SEMBAKO');

      expect(body.purchase).toBeTruthy();
      expect(body.purchase.id).toBe(body.purchase_id);
      expect(body.purchase.invoice_number).toBe('PB2612-0077');
      expect(body.purchase.purchase_date).toBe('2026-12-16');
      expect(body.purchase.total_amount).toBe(41500);
      expect(body.purchase.payment_status).toBe('paid');
      expect(body.purchase.supplier_name).toBe('PT Kopi Nusantara');
      expect(body.purchase.notes).toBe('Restock mingguan');
      expect(body.purchase.created_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(body.purchase.updated_at).toMatch(ISO_TIMESTAMP_REGEX);
      expect(body.purchase.created_at).toBe(body.purchase.updated_at);
      expect(prod1?.updated_at).toBe(body.purchase.updated_at);
      expect(prod2?.updated_at).toBe(body.purchase.updated_at);

      expect(body.purchase.items).toHaveLength(2);
      expect(body.purchase.items[0]).toMatchObject({
        purchase_id: body.purchase_id,
        product_id: 'prod-1',
        product_sku: 'SKU-1',
        product_name: 'Kopi Tubruk',
        product_unit: 'pcs',
        qty: 5,
        buy_price: 3500,
        subtotal: 17500,
        created_at: body.purchase.updated_at,
      });
      expect(body.purchase.items[1]).toMatchObject({
        purchase_id: body.purchase_id,
        product_id: 'prod-2',
        product_sku: 'SKU-2',
        product_name: 'Gula Pasir',
        product_unit: 'kg',
        qty: 2,
        buy_price: 12000,
        subtotal: 24000,
        created_at: body.purchase.updated_at,
      });

      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });
  });
});
