import { describe, expect, it, vi } from 'vitest';
import {
  computePrefixUpperBound,
  onRequestGet,
  onRequestPost,
} from '../index';
import { onRequestPost as completeOnRequestPost } from '../[id]/complete';
import { onRequestPost as suppliersOnRequestPost } from '../../suppliers';

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

function createMockD1(handlers: {
  first?: (sql: string, params: unknown[]) => unknown;
  all?: (sql: string, params: unknown[]) => { results: unknown[] };
  batch?: (stmts: RecordedQuery[]) => Array<{ success: boolean; meta: { changes: number } }>;
}) {
  const executed: RecordedQuery[] = [];
  const batched: RecordedQuery[][] = [];

  const db = {
    prepare(sql: string) {
      let boundParams: unknown[] = [];
      const stmt = {
        __sql: sql,
        __params: boundParams,
        bind(...params: unknown[]) {
          boundParams = params;
          stmt.__params = params;
          return stmt;
        },
        async first() {
          executed.push({ sql, params: boundParams });
          return handlers.first ? handlers.first(sql, boundParams) : null;
        },
        async all() {
          executed.push({ sql, params: boundParams });
          return handlers.all ? handlers.all(sql, boundParams) : { results: [] };
        },
        async run() {
          executed.push({ sql, params: boundParams });
          return { success: true, meta: { changes: 1 } };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ __sql: string; __params: unknown[] }>) {
      const batchQueries = stmts.map((s) => ({ sql: s.__sql, params: s.__params }));
      batched.push(batchQueries);
      if (handlers.batch) {
        return handlers.batch(batchQueries);
      }
      return batchQueries.map(() => ({ success: true, meta: { changes: 1 } }));
    },
  };

  return { db: db as unknown as D1Database, executed, batched };
}

const ADMIN_USER = {
  id: 'admin-1',
  email: 'admin@koperasi.test',
  full_name: 'Admin Koperasi',
  role: 'admin' as const,
};

describe('Purchase Returns & Suppliers Backend Optimization', () => {
  it('computes SARGable prefix upper bound accurately', () => {
    expect(computePrefixUpperBound('RB2612-')).toBe('RB2612.');
    expect(computePrefixUpperBound('RB2601-')).toBe('RB2601.');
  });

  it('uses SARGable return_number range query for generate_next_number (no UPPER/LIKE)', async () => {
    const { db, executed } = createMockD1({
      first: (sql) => {
        if (sql.includes('FROM purchase_returns')) {
          return { return_number: 'RB2612-0007' };
        }
        return null;
      },
    });

    const req = new Request(
      'https://example.test/api/purchase-returns?generate_next_number=1&date=2026-12-17'
    );
    const res = await onRequestGet({
      request: req,
      env: { DB: db } as any,
      data: { user: ADMIN_USER } as any,
      params: {},
    } as any);

    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.next_number).toBe('RB2612-0008');
    expect(json.sequence).toBe(8);

    const query = executed.find((q) => q.sql.includes('FROM purchase_returns'));
    expect(query).toBeDefined();
    expect(query!.sql).toContain('return_number >= ? AND return_number < ?');
    expect(query!.sql).toContain('ORDER BY return_number DESC');
    expect(query!.sql).not.toContain('UPPER(');
    expect(query!.sql).not.toContain('LIKE');
    expect(query!.params).toEqual(['RB2612-', 'RB2612.']);
  });

  it('supports delta sync ?updated_after=<ISO> using pr.updated_at > ?', async () => {
    const { db, executed } = createMockD1({
      all: (sql) => {
        if (sql.includes('FROM purchase_returns pr')) {
          return {
            results: [
              {
                id: 'ret-1',
                return_number: 'RB2612-0001',
                return_date: '2026-12-17',
                supplier_id: 'sup-1',
                supplier_name: 'PT Sumber Jaya',
                original_invoice_number: 'INV-001',
                return_type: 'PIUTANG_PENGGANTIAN',
                claim_status: 'MENUNGGU_PENGGANTIAN',
                total_amount: 100000,
                replacement_received_at: null,
                notes: null,
                created_by: 'admin-1',
                created_at: '2026-12-17T08:00:00.000Z',
                updated_at: '2026-12-17T09:30:00.000Z',
              },
            ],
          };
        }
        return { results: [] };
      },
    });

    const req = new Request(
      'https://example.test/api/purchase-returns?updated_after=2026-12-17T00:00:00.000Z'
    );
    const res = await onRequestGet({
      request: req,
      env: { DB: db } as any,
      data: { user: ADMIN_USER } as any,
      params: {},
    } as any);

    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.delta).toBe(true);
    expect(json.server_max_timestamp).toBe('2026-12-17T09:30:00.000Z');
    expect(json.items).toHaveLength(1);
    expect(json.returns).toHaveLength(1);

    const listQuery = executed.find((q) => q.sql.includes('FROM purchase_returns pr'));
    expect(listQuery!.sql).toContain('pr.updated_at > ?');
    expect(listQuery!.params).toContain('2026-12-17T00:00:00.000Z');
  });

  it('POST /api/purchase-returns uses incremental critical_stock_count delta, bumps purchase_returns sync_version, and returns updated_products', async () => {
    const { db, batched } = createMockD1({
      first: () => null,
      all: (sql) => {
        if (sql.includes('SELECT id, sku, name, stock, is_active, min_stock_alert FROM products')) {
          // Stock drops from 6 -> 4 (crosses min_stock_alert=5 => +1 critical stock delta)
          return {
            results: [
              {
                id: 'prod-1',
                sku: 'SKU-01',
                name: 'Beras 5kg',
                stock: 6,
                is_active: 1,
                min_stock_alert: 5,
              },
            ],
          };
        }
        if (sql.includes('FROM products p')) {
          return {
            results: [
              {
                id: 'prod-1',
                sku: 'SKU-01',
                name: 'Beras 5kg',
                category_id: null,
                category_name: null,
                unit: 'pcs',
                buy_price: 50000,
                sell_price: 60000,
                stock: 4,
                min_stock_alert: 5,
                is_active: 1,
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-12-17T10:00:00.000Z',
              },
            ],
          };
        }
        return { results: [] };
      },
    });

    const req = new Request('https://example.test/api/purchase-returns', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        return_number: 'RB2612-0010',
        return_date: '2026-12-17',
        supplier_name: 'PT Sumber Jaya',
        return_type: 'PIUTANG_PENGGANTIAN',
        items: [{ product_id: 'prod-1', qty: 2, cost_per_unit: 50000 }],
      }),
    });

    const res = await onRequestPost({
      request: req,
      env: { DB: db } as any,
      data: { user: ADMIN_USER } as any,
      params: {},
    } as any);

    expect(res.status).toBe(201);
    const json = (await res.json()) as any;
    expect(json.success).toBe(true);
    expect(json.purchase_return?.return_number).toBe('RB2612-0010');
    expect(json.updated_products).toHaveLength(1);
    expect(json.updated_products[0].stock).toBe(4);

    expect(batched).toHaveLength(1);
    const batchSqls = batched[0].map((s) => s.sql);
    expect(batchSqls.some((s) => s.includes('UPDATE dashboard_metrics'))).toBe(true);
    expect(
      batched[0].some(
        (s) => s.sql.includes('INTO sync_versions') && s.params.includes('purchase_returns')
      )
    ).toBe(true);
    expect(
      batched[0].some(
        (s) => s.sql.includes('INTO sync_versions') && s.params.includes('products')
      )
    ).toBe(true);
  });

  it('POST /api/purchase-returns/:id/complete updates critical_stock_count incrementally, bumps purchase_returns sync_version, and returns updated_products + purchase_return', async () => {
    const { db, batched } = createMockD1({
      first: (sql) => {
        if (sql.includes('FROM purchase_returns WHERE id = ?')) {
          return {
            id: 'ret-1',
            return_number: 'RB2612-0010',
            return_date: '2026-12-17',
            supplier_id: null,
            supplier_name: 'PT Sumber Jaya',
            original_invoice_number: null,
            return_type: 'PIUTANG_PENGGANTIAN',
            claim_status: 'MENUNGGU_PENGGANTIAN',
            total_amount: 100000,
            replacement_received_at: null,
            notes: null,
            created_by: 'admin-1',
            created_at: '2026-12-17T08:00:00.000Z',
            updated_at: '2026-12-17T08:00:00.000Z',
          };
        }
        return null;
      },
      all: (sql) => {
        if (sql.includes('FROM purchase_return_items') && !sql.includes('LEFT JOIN products')) {
          return {
            results: [
              { id: 'item-1', return_id: 'ret-1', product_id: 'prod-1', qty: 3, cost_per_unit: 50000 },
            ],
          };
        }
        if (sql.includes('SELECT id, stock, is_active, min_stock_alert FROM products')) {
          // Stock rises from 4 -> 7 (leaves critical threshold=5 => -1 critical stock delta)
          return {
            results: [{ id: 'prod-1', stock: 4, is_active: 1, min_stock_alert: 5 }],
          };
        }
        if (sql.includes('FROM products p')) {
          return {
            results: [
              {
                id: 'prod-1',
                sku: 'SKU-01',
                name: 'Beras 5kg',
                category_id: null,
                category_name: null,
                unit: 'pcs',
                buy_price: 50000,
                sell_price: 60000,
                stock: 7,
                min_stock_alert: 5,
                is_active: 1,
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-12-17T10:05:00.000Z',
              },
            ],
          };
        }
        return { results: [] };
      },
    });

    const req = new Request('https://example.test/api/purchase-returns/ret-1/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: 'Barang pengganti lengkap' }),
    });

    const res = await completeOnRequestPost({
      request: req,
      env: { DB: db } as any,
      data: { user: ADMIN_USER } as any,
      params: { id: 'ret-1' },
    } as any);

    expect(res.status).toBe(200);
    const json = (await res.json()) as any;
    expect(json.success).toBe(true);
    expect(json.claim_status).toBe('SELESAI_DIGANTI');
    expect(json.updated_products).toHaveLength(1);
    expect(json.updated_products[0].stock).toBe(7);
    expect(json.purchase_return).toBeTruthy();

    expect(batched).toHaveLength(1);
    const dmStmt = batched[0].find((s) => s.sql.includes('UPDATE dashboard_metrics'));
    expect(dmStmt).toBeDefined();
    expect(dmStmt!.params[0]).toBe(-1);
    expect(
      batched[0].some(
        (s) => s.sql.includes('INTO sync_versions') && s.params.includes('purchase_returns')
      )
    ).toBe(true);
  });

  it('POST /api/suppliers bumps suppliers sync_versions atomically in batch', async () => {
    const { db, batched } = createMockD1({});

    const req = new Request('https://example.test/api/suppliers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'CV Mitra Baru', phone: '08123456789' }),
    });

    const res = await suppliersOnRequestPost({
      request: req,
      env: { DB: db } as any,
      data: { user: ADMIN_USER } as any,
      params: {},
    } as any);

    expect(res.status).toBe(201);
    expect(batched).toHaveLength(1);
    expect(
      batched[0].some(
        (s) => s.sql.includes('INTO sync_versions') && s.params.includes('suppliers')
      )
    ).toBe(true);
  });
});
