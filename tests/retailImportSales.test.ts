import { describe, expect, it } from 'vitest';
import { onRequestPost as checkDuplicatesPost } from '../functions/api/reports/retail/import-sales/check-duplicates';
import { onRequestPost as importSalesPost } from '../functions/api/reports/retail/import-sales';
import { getTodayWib } from '../functions/lib/dashboardMetrics';
import type { AuthUser, Env, PagesData } from '../functions/lib/types';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockSaleRecord {
  id: string;
  sale_number: string;
  total_amount: number;
  transaction_date: string;
  period_year: number;
  period_month: number;
  notes: string;
}

interface MockSaleItemRecord {
  id: string;
  sale_id: string;
  product_id: string | null;
  product_name: string;
  qty: number;
  price: number;
  buy_price: number;
  subtotal: number;
}

interface MockProductRecord {
  id: string;
  sku: string;
  name: string;
  buy_price: number;
  sell_price: number;
  stock: number;
}

interface MockCashFlowRecord {
  id: string;
  direction: string;
  amount: number;
  category: string;
  reference_id: string;
  description: string;
  transaction_date: string;
}

function createStatefulMockDb(options?: {
  seedSales?: MockSaleRecord[];
  seedProducts?: MockProductRecord[];
  omitMetaChanges?: boolean;
}) {
  const preparedStatements: RecordedStatement[] = [];
  const selectQueries: RecordedStatement[] = [];
  const batchChunks: RecordedStatement[][] = [];
  const executedStatements: RecordedStatement[] = [];

  const salesByNumber = new Map<string, MockSaleRecord>();
  for (const s of options?.seedSales ?? []) {
    salesByNumber.set(s.sale_number, s);
  }

  const productsBySku = new Map<string, MockProductRecord>();
  for (const p of options?.seedProducts ?? []) {
    productsBySku.set(p.sku, p);
  }

  const saleItems: MockSaleItemRecord[] = [];
  const cashFlowRows: MockCashFlowRecord[] = [];
  const dashboardMetricUpdates: RecordedStatement[] = [];

  function executeMutation(stmt: RecordedStatement): {
    success: boolean;
    meta?: { changes: number };
  } {
    executedStatements.push(stmt);
    const normalizedSql = stmt.sql.replace(/\s+/g, ' ').trim();
    const upperSql = normalizedSql.toUpperCase();

    if (upperSql.startsWith('INSERT INTO PRODUCTS')) {
      const [id, sku, name, buyPrice, sellPrice] = stmt.bindings;
      const skuStr = String(sku);
      if (productsBySku.has(skuStr)) {
        return options?.omitMetaChanges
          ? { success: true }
          : { success: true, meta: { changes: 0 } };
      }
      productsBySku.set(skuStr, {
        id: String(id),
        sku: skuStr,
        name: String(name),
        buy_price: Number(buyPrice),
        sell_price: Number(sellPrice),
        stock: 0,
      });
      return options?.omitMetaChanges
        ? { success: true }
        : { success: true, meta: { changes: 1 } };
    }

    if (upperSql.startsWith('INSERT OR IGNORE INTO SALES')) {
      const [
        id,
        saleNumber,
        _cashierId,
        _subtotal,
        totalAmount,
        _paidCash,
        transactionDate,
        periodYear,
        periodMonth,
        notes,
      ] = stmt.bindings;
      const nota = String(saleNumber);
      if (salesByNumber.has(nota)) {
        return options?.omitMetaChanges
          ? { success: true }
          : { success: true, meta: { changes: 0 } };
      }
      salesByNumber.set(nota, {
        id: String(id),
        sale_number: nota,
        total_amount: Number(totalAmount),
        transaction_date: String(transactionDate),
        period_year: Number(periodYear),
        period_month: Number(periodMonth),
        notes: String(notes ?? ''),
      });
      return options?.omitMetaChanges
        ? { success: true }
        : { success: true, meta: { changes: 1 } };
    }

    if (upperSql.startsWith('INSERT INTO SALE_ITEMS')) {
      const [id, saleId, productId, productName, qty, price, buyPrice, subtotal] =
        stmt.bindings;
      saleItems.push({
        id: String(id),
        sale_id: String(saleId),
        product_id: productId === null ? null : String(productId),
        product_name: String(productName),
        qty: Number(qty),
        price: Number(price),
        buy_price: Number(buyPrice),
        subtotal: Number(subtotal),
      });
      return options?.omitMetaChanges
        ? { success: true }
        : { success: true, meta: { changes: 1 } };
    }

    if (upperSql.startsWith('INSERT INTO CASH_FLOW')) {
      const [id, amount, referenceId, description, transactionDate] =
        stmt.bindings;
      cashFlowRows.push({
        id: String(id),
        direction: 'in',
        amount: Number(amount),
        category: 'Penjualan POS',
        reference_id: String(referenceId),
        description: String(description),
        transaction_date: String(transactionDate),
      });
      return options?.omitMetaChanges
        ? { success: true }
        : { success: true, meta: { changes: 1 } };
    }

    if (upperSql.startsWith('UPDATE DASHBOARD_METRICS')) {
      dashboardMetricUpdates.push(stmt);
      return options?.omitMetaChanges
        ? { success: true }
        : { success: true, meta: { changes: 1 } };
    }

    return options?.omitMetaChanges
      ? { success: true }
      : { success: true, meta: { changes: 1 } };
  }

  const db = {
    prepare(sql: string) {
      const entry: RecordedStatement = { sql, bindings: [] };
      preparedStatements.push(entry);

      const stmt = {
        __entry: entry,
        bind(...args: unknown[]) {
          entry.bindings = args;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          return null;
        },
        async run() {
          return executeMutation({
            sql: entry.sql,
            bindings: [...entry.bindings],
          });
        },
        async all<T = unknown>() {
          const snapshot: RecordedStatement = {
            sql: entry.sql,
            bindings: [...entry.bindings],
          };
          selectQueries.push(snapshot);
          const upperSql = entry.sql.replace(/\s+/g, ' ').trim().toUpperCase();

          if (upperSql.includes('FROM SALES WHERE SALE_NUMBER IN')) {
            const results = snapshot.bindings
              .map((b) => String(b))
              .filter((nota) => salesByNumber.has(nota))
              .map((nota) => ({ sale_number: nota }));
            return { results: results as T[], success: true };
          }

          if (upperSql.includes('FROM PRODUCTS WHERE SKU IN')) {
            const results = snapshot.bindings
              .map((b) => productsBySku.get(String(b)))
              .filter((p): p is MockProductRecord => Boolean(p))
              .map((p) => ({ id: p.id, sku: p.sku }));
            return { results: results as T[], success: true };
          }

          return { results: [] as T[], success: true };
        },
      };

      return stmt;
    },

    async batch(statements: Array<{ __entry?: RecordedStatement }>) {
      const chunkEntries = statements.map((s) => ({
        sql: s.__entry?.sql ?? '',
        bindings: [...(s.__entry?.bindings ?? [])],
      }));
      batchChunks.push(chunkEntries);
      return chunkEntries.map((stmt) => executeMutation(stmt));
    },
  };

  return {
    db: db as unknown as D1Database,
    preparedStatements,
    selectQueries,
    batchChunks,
    executedStatements,
    salesByNumber,
    productsBySku,
    saleItems,
    cashFlowRows,
    dashboardMetricUpdates,
  };
}

const TEST_USER: AuthUser = {
  id: 'user-admin-1',
  email: 'admin@koperasi.test',
  full_name: 'Admin Koperasi',
  role: 'admin',
  is_active: true,
  can_access_pos: true,
  can_access_opname: true,
  opname_only: false,
  restrictions: [],
};

function createPagesContext(params: {
  url: string;
  body: unknown;
  db: D1Database;
  user?: AuthUser;
}) {
  const request = new Request(params.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof params.body === 'string' ? params.body : JSON.stringify(params.body),
  });

  const env: Env = {
    DB: params.db,
    JWT_SECRET: 'test-secret',
  };

  const data: PagesData = params.user ? { user: params.user, sessionId: 'sess-1' } : {};

  return {
    request,
    env,
    params: {},
    data,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<typeof checkDuplicatesPost>[0];
}

describe('POST /api/reports/retail/import-sales/check-duplicates', () => {
  it('mengembalikan 401 ketika sesi user tidak ada', async () => {
    const mock = createStatefulMockDb();
    const res = await checkDuplicatesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales/check-duplicates',
        body: { invoiceNumbers: ['NOTA-1'] },
        db: mock.db,
      })
    );

    expect(res.status).toBe(401);
    expect(mock.selectQueries).toHaveLength(0);
    expect(mock.batchChunks).toHaveLength(0);
  });

  it('mengembalikan 400 ketika payload invoiceNumbers tidak valid', async () => {
    const mock = createStatefulMockDb();
    const res = await checkDuplicatesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales/check-duplicates',
        body: { invoiceNumbers: 'NOTA-1' },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(400);
    expect(mock.selectQueries).toHaveLength(0);
  });

  it('mengembalikan array kosong tanpa query D1 jika invoiceNumbers kosong', async () => {
    const mock = createStatefulMockDb();
    const res = await checkDuplicatesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales/check-duplicates',
        body: { invoiceNumbers: ['   ', ''] },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { existingInvoices: string[]; existingCount: number };
    expect(json).toEqual({ existingInvoices: [], existingCount: 0 });
    expect(mock.selectQueries).toHaveLength(0);
    expect(mock.batchChunks).toHaveLength(0);
  });

  it('melakukan sub-batch SELECT <= 80 parameter untuk 170 nota unik tanpa write query', async () => {
    const existingSeed: MockSaleRecord[] = [
      {
        id: 'sale-1',
        sale_number: 'INV-0001',
        total_amount: 10000,
        transaction_date: '2026-01-10',
        period_year: 2026,
        period_month: 1,
        notes: 'Existing',
      },
      {
        id: 'sale-85',
        sale_number: 'INV-0085',
        total_amount: 25000,
        transaction_date: '2026-01-12',
        period_year: 2026,
        period_month: 1,
        notes: 'Existing',
      },
      {
        id: 'sale-170',
        sale_number: 'INV-0170',
        total_amount: 30000,
        transaction_date: '2026-01-15',
        period_year: 2026,
        period_month: 1,
        notes: 'Existing',
      },
    ];

    const mock = createStatefulMockDb({ seedSales: existingSeed });
    const unique170 = Array.from({ length: 170 }, (_, idx) =>
      `INV-${String(idx + 1).padStart(4, '0')}`
    );
    // Include duplicates & whitespace to verify in-memory deduplication
    const requestList = [...unique170, ' INV-0001 ', 'INV-0085', '   '];

    const res = await checkDuplicatesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales/check-duplicates',
        body: { minDate: '2026-01-01', maxDate: '2026-01-31', invoiceNumbers: requestList },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { existingInvoices: string[]; existingCount: number };
    expect(json).toEqual({
      existingInvoices: ['INV-0001', 'INV-0085', 'INV-0170'],
      existingCount: 3,
    });

    // Must split 170 unique invoice numbers into [80, 80, 10] sub-batches
    expect(mock.selectQueries).toHaveLength(3);
    expect(mock.selectQueries.map((q) => q.bindings.length)).toEqual([80, 80, 10]);
    for (const q of mock.selectQueries) {
      expect(q.sql).toContain('SELECT sale_number FROM sales WHERE sale_number IN');
      expect(q.bindings.length).toBeLessThanOrEqual(80);
    }

    // Read-only guarantee: 0 mutations
    expect(mock.batchChunks).toHaveLength(0);
    expect(mock.executedStatements).toHaveLength(0);
  });
});

describe('POST /api/reports/retail/import-sales', () => {
  it('mengembalikan 401 tanpa sesi user dan 400 untuk payload invalid', async () => {
    const mock = createStatefulMockDb();
    const unauthRes = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: { invoices: [] },
        db: mock.db,
      })
    );
    expect(unauthRes.status).toBe(401);

    const badBodyRes = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: { invoices: 'not-an-array' },
        db: mock.db,
        user: TEST_USER,
      })
    );
    expect(badBodyRes.status).toBe(400);
  });

  it('bersifat idempoten (anti-double omzet): nota existing dilewati dan re-upload menghasilkan 0 insert', async () => {
    const mock = createStatefulMockDb({
      seedSales: [
        {
          id: 'existing-sale-1',
          sale_number: 'NOTA-001',
          total_amount: 50000,
          transaction_date: '2026-01-10',
          period_year: 2026,
          period_month: 1,
          notes: 'Existing POS',
        },
      ],
      seedProducts: [
        {
          id: 'prod-exist-1',
          sku: 'SKU-EXIST',
          name: 'Produk Lama',
          buy_price: 5000,
          sell_price: 10000,
          stock: 15,
        },
      ],
    });

    const payload = {
      syncToCashFlow: true,
      invoices: [
        {
          notaNo: 'NOTA-001',
          saleDate: '2026-01-10',
          items: [
            { sku: 'SKU-EXIST', name: 'Produk Lama', quantity: 5, salePrice: 10000, buyPrice: 5000 },
          ],
        },
        {
          notaNo: 'NOTA-002',
          saleDate: '2026-01-11',
          items: [
            { sku: 'SKU-EXIST', name: 'Produk Lama', quantity: 2, salePrice: 10000, buyPrice: 5000 },
          ],
        },
        // Intra-batch duplicate of NOTA-002 must be deduplicated cleanly
        {
          notaNo: 'NOTA-002',
          saleDate: '2026-01-11',
          items: [
            { sku: 'SKU-EXIST', name: 'Produk Lama', quantity: 9, salePrice: 10000, buyPrice: 5000 },
          ],
        },
      ],
    };

    const firstRes = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: payload,
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(firstRes.status).toBe(200);
    const firstJson = await firstRes.json();
    expect(firstJson).toEqual({
      importedInvoices: 1,
      skippedExistingInvoices: 1,
      skippedInvoiceNumbers: ['NOTA-001'],
      importedItems: 1,
      createdProducts: 0,
      syncedCashFlowCount: 1,
    });

    expect(mock.salesByNumber.size).toBe(2);
    expect(mock.saleItems).toHaveLength(1);
    expect(mock.saleItems[0].qty).toBe(2);
    expect(mock.cashFlowRows).toHaveLength(1);
    expect(mock.cashFlowRows[0].amount).toBe(20000);
    // Existing product stock must never be touched
    expect(mock.productsBySku.get('SKU-EXIST')?.stock).toBe(15);

    // Re-uploading exact same payload must skip ALL invoices with 0 writes
    const batchCountBefore = mock.batchChunks.length;
    const secondRes = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: payload,
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(secondRes.status).toBe(200);
    const secondJson = await secondRes.json();
    expect(secondJson).toEqual({
      importedInvoices: 0,
      skippedExistingInvoices: 2,
      skippedInvoiceNumbers: ['NOTA-001', 'NOTA-002'],
      importedItems: 0,
      createdProducts: 0,
      syncedCashFlowCount: 0,
    });
    expect(mock.batchChunks).toHaveLength(batchCountBefore);
    expect(mock.saleItems).toHaveLength(1);
    expect(mock.cashFlowRows).toHaveLength(1);
  });

  it('auto-create SKU baru dengan stock=0, ON CONFLICT DO NOTHING, chunked <=50, tanpa audit_logs/stock_movements/INSERT OR REPLACE', async () => {
    const mock = createStatefulMockDb({
      seedProducts: [
        {
          id: 'prod-1',
          sku: 'SKU-KNOWN',
          name: 'Produk Terdaftar',
          buy_price: 2000,
          sell_price: 3000,
          stock: 40,
        },
      ],
    });

    // 30 invoices x (1 sale + 2 items + 1 cash_flow) = 120 write statements -> splits [50, 50, 20]
    const invoices = Array.from({ length: 30 }, (_, idx) => ({
      notaNo: `HIST-${String(idx + 1).padStart(3, '0')}`,
      saleDate: '2026-01-15',
      items: [
        {
          sku: 'SKU-KNOWN',
          name: 'Produk Terdaftar',
          quantity: 1,
          salePrice: 3000,
          buyPrice: 2000,
        },
        {
          sku: idx % 2 === 0 ? 'AUTO-NEW-A' : 'AUTO-NEW-B',
          name: idx % 2 === 0 ? 'Barang Baru A' : 'Barang Baru B',
          quantity: 2,
          salePrice: 5000,
          buyPrice: 3500,
        },
      ],
    }));

    const res = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: { syncToCashFlow: true, invoices },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      importedInvoices: 30,
      skippedExistingInvoices: 0,
      skippedInvoiceNumbers: [],
      importedItems: 60,
      createdProducts: 2,
      syncedCashFlowCount: 30,
    });

    // Missing SKUs created with stock = 0
    expect(mock.productsBySku.get('AUTO-NEW-A')?.stock).toBe(0);
    expect(mock.productsBySku.get('AUTO-NEW-B')?.stock).toBe(0);
    expect(mock.productsBySku.get('SKU-KNOWN')?.stock).toBe(40);

    // Every sale_item resolved a non-null product_id
    expect(mock.saleItems.every((item) => Boolean(item.product_id))).toBe(true);

    // Every D1 batch chunk is <= 50 statements and every SELECT IN is <= 80 params
    expect(mock.batchChunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of mock.batchChunks) {
      expect(chunk.length).toBeLessThanOrEqual(50);
    }
    for (const q of mock.selectQueries) {
      expect(q.bindings.length).toBeLessThanOrEqual(80);
    }

    // Strict D1 & bulk-import safety invariants
    for (const stmt of mock.preparedStatements) {
      const upper = stmt.sql.toUpperCase();
      expect(upper).not.toContain('INSERT OR REPLACE');
      expect(upper).not.toContain('AUDIT_LOGS');
      expect(upper).not.toContain('STOCK_MOVEMENTS');
      expect(upper).not.toContain('UPDATE PRODUCTS');
    }

    const productInserts = mock.executedStatements.filter((s) =>
      s.sql.toUpperCase().includes('INSERT INTO PRODUCTS')
    );
    expect(productInserts).toHaveLength(2);
    for (const pStmt of productInserts) {
      expect(pStmt.sql.toUpperCase()).toContain('ON CONFLICT(SKU) DO NOTHING');
    }

    // Historical dates only -> 0 dashboard_metrics updates
    expect(mock.dashboardMetricUpdates).toHaveLength(0);
  });

  it('memperbarui dashboard_metrics.today_pos_revenue HANYA jika ada nota baru bertanggal hari ini WIB', async () => {
    const todayWib = getTodayWib();
    const mock = createStatefulMockDb();

    const res = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: {
          syncToCashFlow: false,
          invoices: [
            {
              notaNo: 'PAST-001',
              saleDate: '2025-12-01',
              items: [
                { sku: 'SKU-PAST', name: 'Item Lama', quantity: 2, salePrice: 10000, buyPrice: 7000 },
              ],
            },
            {
              notaNo: 'TODAY-001',
              saleDate: todayWib,
              items: [
                { sku: 'SKU-TODAY', name: 'Item Hari Ini', quantity: 3, salePrice: 15000, buyPrice: 10000 },
              ],
            },
          ],
        },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      importedInvoices: 2,
      skippedExistingInvoices: 0,
      skippedInvoiceNumbers: [],
      importedItems: 2,
      createdProducts: 2,
      syncedCashFlowCount: 0,
    });

    expect(mock.cashFlowRows).toHaveLength(0);
    expect(mock.dashboardMetricUpdates).toHaveLength(1);
    // buildPosSaleMetricUpdate binds: [effectiveTodayWib, todayRevenueDelta, todayRevenueDelta, effectiveTodayWib, ...]
    expect(mock.dashboardMetricUpdates[0].bindings[0]).toBe(todayWib);
    expect(mock.dashboardMetricUpdates[0].bindings[1]).toBe(45000);
    expect(mock.dashboardMetricUpdates[0].bindings[2]).toBe(45000);
  });

  it('menghitung fallback createdProducts jika mock D1 tidak menyertakan meta.changes dan menolak item invalid', async () => {
    const mock = createStatefulMockDb({ omitMetaChanges: true });

    const res = await importSalesPost(
      createPagesContext({
        url: 'https://simkop.test/api/reports/retail/import-sales',
        body: {
          invoices: [
            {
              notaNo: 'BAD-DATE',
              saleDate: '2026-02-31',
              items: [{ sku: 'SKU-X', name: 'Bad Date', quantity: 1, salePrice: 1000, buyPrice: 500 }],
            },
            {
              notaNo: 'BAD-QTY',
              saleDate: '2026-01-20',
              items: [{ sku: 'SKU-Y', name: 'Zero Qty', quantity: 0, salePrice: 1000, buyPrice: 500 }],
            },
            {
              notaNo: 'VALID-1',
              saleDate: '2026-01-20',
              items: [{ sku: 'SKU-OK', name: 'Valid Item', quantity: 2, salePrice: 4000, buyPrice: 2500 }],
            },
          ],
        },
        db: mock.db,
        user: TEST_USER,
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      importedInvoices: 1,
      skippedExistingInvoices: 0,
      skippedInvoiceNumbers: [],
      importedItems: 1,
      createdProducts: 1,
      syncedCashFlowCount: 0,
    });
  });
});
