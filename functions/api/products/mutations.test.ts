import { describe, it, expect } from 'vitest';
import { onRequestGet } from './mutations';

interface ExecutedQuery {
  sql: string;
  bindings: unknown[];
}

function createMockD1(responder: (sql: string, bindings: unknown[]) => unknown[]) {
  const executed: ExecutedQuery[] = [];
  const db = {
    prepare(sql: string) {
      let currentBindings: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          currentBindings = args;
          return stmt;
        },
        async all() {
          executed.push({ sql, bindings: currentBindings });
          return { results: responder(sql, currentBindings) };
        },
        async first() {
          executed.push({ sql, bindings: currentBindings });
          const rows = responder(sql, currentBindings);
          return rows[0] ?? null;
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, executed };
}

describe('GET /api/products/mutations (SARGable per-branch)', () => {
  it('tidak pernah menyentuh view v_inventory_mutations dan menggabungkan mutasi secara kronologis', async () => {
    const { db, executed } = createMockD1((sql) => {
      if (sql.includes('FROM sales s')) {
        return [
          {
            mutation_id: 'si-1',
            mutation_date: '2026-12-16T10:00:00.000Z',
            product_id: 'prod-1',
            mutation_type: 'KELUAR_PENJUALAN',
            type_label: 'Penjualan Kasir',
            reference_number: 'SL-001',
            qty_in: 0,
            qty_out: 4,
            unit_price: 10000,
            notes: 'Penjualan Kasir - SL-001',
            product_name: 'Beras 5kg',
            product_sku: 'BRS-01',
            product_unit: 'karung',
          },
        ];
      }
      if (sql.includes('FROM purchases pu')) {
        return [
          {
            mutation_id: 'pi-1',
            mutation_date: '2026-12-15T08:00:00.000Z',
            product_id: 'prod-1',
            mutation_type: 'MASUK_PEMBELIAN',
            type_label: 'Restock Pembelian',
            reference_number: 'PO-001',
            qty_in: 10,
            qty_out: 0,
            unit_price: 8000,
            notes: 'Restock Pembelian - Faktur: PO-001',
            product_name: 'Beras 5kg',
            product_sku: 'BRS-01',
            product_unit: 'karung',
          },
        ];
      }
      return [];
    });

    const req = new Request(
      'https://example.test/api/products/mutations?mode=mutations&start_date=2026-12-15&end_date=2026-12-17'
    );
    const res = await onRequestGet({
      request: req,
      env: { DB: db } as any,
      data: { user: { id: 'admin-1', role: 'admin' } } as any,
    } as any);

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    expect(executed.length).toBe(5);
    for (const q of executed) {
      expect(q.sql.toLowerCase()).not.toContain('v_inventory_mutations');
    }

    expect(body.mutations).toHaveLength(2);
    expect(body.mutations[0].mutation_id).toBe('pi-1');
    expect(body.mutations[0].balance_after).toBe(10);
    expect(body.mutations[1].mutation_id).toBe('si-1');
    expect(body.mutations[1].balance_after).toBe(6);
    expect(body.kpi).toEqual({
      totalMasuk: 10,
      totalKeluar: 4,
      netPerubahan: 6,
      totalNilaiMasuk: 80000,
      totalNilaiKeluar: 40000,
      totalTransaksi: 2,
    });
  });

  it('menghitung prior_balance dan running balance produk spesifik via indeks product_id tanpa v_inventory_mutations', async () => {
    const { db, executed } = createMockD1((sql) => {
      if (sql.includes('FROM products WHERE id = ?')) {
        return [{ id: 'prod-1', name: 'Beras 5kg', sku: 'BRS-01', unit: 'karung', stock: 12 }];
      }
      if (sql.includes('AS delta') && sql.includes('FROM purchase_items pi')) {
        return [{ mutation_date: '2026-12-01T09:00:00.000Z', delta: 20 }];
      }
      if (sql.includes('AS delta') && sql.includes('FROM sale_items si')) {
        return [{ mutation_date: '2026-12-05 11:30:00', delta: -5 }];
      }
      if (sql.includes('FROM sale_items si') && sql.includes('AS mutation_id')) {
        return [
          {
            mutation_id: 'si-2',
            mutation_date: '2026-12-16T09:00:00.000Z',
            product_id: 'prod-1',
            mutation_type: 'KELUAR_PENJUALAN',
            type_label: 'Penjualan Kasir',
            reference_number: 'SL-002',
            qty_in: 0,
            qty_out: 3,
            unit_price: 10000,
            notes: 'Penjualan Kasir - SL-002',
            product_name: 'Beras 5kg',
            product_sku: 'BRS-01',
            product_unit: 'karung',
          },
        ];
      }
      return [];
    });

    const req = new Request(
      'https://example.test/api/products/mutations?mode=ledger&product_id=prod-1&start_date=2026-12-15&end_date=2026-12-17'
    );
    const res = await onRequestGet({
      request: req,
      env: { DB: db } as any,
      data: { user: { id: 'admin-1', role: 'admin' } } as any,
    } as any);

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;

    for (const q of executed) {
      expect(q.sql.toLowerCase()).not.toContain('v_inventory_mutations');
    }
    expect(body.initialBalance).toBe(15);
    expect(body.finalBalance).toBe(12);
    expect(body.mutations).toHaveLength(1);
    expect(body.mutations[0].balance_after).toBe(12);
  });

  it('hanya menjalankan 1 cabang query saat mutation_type dispesifikasikan', async () => {
    const { db, executed } = createMockD1(() => []);
    const req = new Request(
      'https://example.test/api/products/mutations?mode=mutations&mutation_type=KELUAR_PENJUALAN&start_date=2026-12-15&end_date=2026-12-17'
    );
    const res = await onRequestGet({
      request: req,
      env: { DB: db } as any,
      data: { user: { id: 'admin-1', role: 'admin' } } as any,
    } as any);

    expect(res.status).toBe(200);
    expect(executed).toHaveLength(1);
    expect(executed[0].sql).toContain('FROM sales s');
  });
});
