import { describe, expect, it } from 'vitest';
import type { AuthUser } from '../../../lib/types';
import { onRequestGet as opnameGet, onRequestPost as opnamePost } from '../index';
import { onRequestPost as tasksPost } from '../tasks';
import { onRequestPut as operatorsPut } from '../operators';

interface ExecutedQuery {
  method: 'first' | 'all' | 'run' | 'batch';
  sql: string;
  bindings: unknown[];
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

function makeMockDb(handlers?: {
  onFirst?: (sql: string, bindings: unknown[]) => unknown;
  onAll?: (sql: string, bindings: unknown[]) => unknown[];
}) {
  const executed: ExecutedQuery[] = [];

  const makeStmt = (sql: string, bindings: unknown[] = []) => ({
    sql,
    bindings,
    bind(...next: unknown[]) {
      return makeStmt(sql, next);
    },
    async first<T = unknown>() {
      executed.push({ method: 'first', sql, bindings });
      return (handlers?.onFirst?.(sql, bindings) ?? null) as T;
    },
    async all<T = unknown>() {
      executed.push({ method: 'all', sql, bindings });
      return {
        results: (handlers?.onAll?.(sql, bindings) ?? []) as T[],
        success: true,
      };
    },
    async run() {
      executed.push({ method: 'run', sql, bindings });
      return { success: true, meta: { changes: 1 } };
    },
  });

  const db = {
    prepare(sql: string) {
      return makeStmt(sql, []);
    },
    async batch(statements: Array<{ sql: string; bindings: unknown[] }>) {
      return statements.map((stmt) => {
        executed.push({ method: 'batch', sql: stmt.sql, bindings: stmt.bindings });
        return { success: true, meta: { changes: 1 } };
      });
    },
  } as unknown as D1Database;

  return { db, executed };
}

describe('Stock Opname Backend Optimizations (Wave 1)', () => {
  it('comparison_list queries 5 SARGable branches by product_id IN (...) with 0 v_inventory_mutations and filters adjustments by task_id IN (...)', async () => {
    const { db, executed } = makeMockDb({
      onAll(sql) {
        if (sql.includes('FROM stock_opname_tasks t')) {
          return [
            {
              id: 'task-1',
              cycle_id: 'cyc-1',
              cycle_number: 1,
              slot_index: 0,
              product_id: 'prod-1',
              category_group: 'Sembako',
              assigned_operator_id: 'op-1',
              reassigned_from_operator_id: null,
              scheduled_date: '2026-11-25',
              status: 'counted',
              observed_qty: 18,
              system_stock_snapshot: 20,
              counted_at: '2026-11-25T10:00:00.000Z',
              recount_operator_id: null,
              recount_qty: null,
              recount_system_snapshot: null,
              recounted_at: null,
              resolution_choice: null,
              final_approved_qty: null,
              applied_delta: 0,
              unit_cost_snapshot: 10000,
              variance_value: 0,
              resolved_by: null,
              resolved_at: null,
              notes: null,
              created_at: '2026-11-25T08:00:00.000Z',
              sku: 'SKU-1',
              product_name: 'Beras 5kg',
              unit: 'sak',
              current_system_stock: 23,
              current_buy_price: 10000,
              assigned_operator_name: 'Kasir A',
              assigned_operator_is_active: 1,
            },
          ];
        }
        if (sql.includes('FROM stock_opname_adjustments') && sql.includes('WHERE task_id IN')) {
          return [];
        }
        if (sql.includes('FROM sale_items si')) {
          return [
            {
              mutation_id: 's1',
              mutation_date: '2026-11-25T11:00:00.000Z',
              product_id: 'prod-1',
              mutation_type: 'KELUAR_PENJUALAN',
              reference_number: 'TRX-001',
              qty_in: 0,
              qty_out: 2,
            },
          ];
        }
        if (sql.includes('FROM purchase_items pi')) {
          return [
            {
              mutation_id: 'p1',
              mutation_date: '2026-11-25 12:00:00',
              product_id: 'prod-1',
              mutation_type: 'MASUK_PEMBELIAN',
              reference_number: 'INV-001',
              qty_in: 5,
              qty_out: 0,
            },
          ];
        }
        return [];
      },
    });

    const req = new Request(
      'https://example.test/api/stock-opname?action=comparison_list&mode=active_30d'
    );
    const res = await opnameGet({
      request: req,
      env: { DB: db } as any,
      data: { user: makeAdminUser() },
    } as any);

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { rows: any[] };
    expect(payload.rows).toHaveLength(1);
    expect(payload.rows[0].mutations_since_count).toEqual({
      pembelian: 5,
      pengganti_retur: 0,
      penjualan: 2,
      retur_supplier: 0,
      other_opname: 0,
      netDeltaSinceCount: 3,
    });

    // Zero v_inventory_mutations queries
    expect(executed.some((q) => q.sql.includes('v_inventory_mutations'))).toBe(false);
    // Adjustments filtered by task_id IN (...)
    expect(
      executed.some(
        (q) => q.sql.includes('FROM stock_opname_adjustments') && q.sql.includes('WHERE task_id IN')
      )
    ).toBe(true);
    // Sale items filtered by product_id IN (...)
    expect(
      executed.some((q) => q.sql.includes('FROM sale_items si') && q.sql.includes('si.product_id IN'))
    ).toBe(true);
  });

  it('action=progress&skip_product_count=1 skips SELECT COUNT(*) FROM products', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_cycles')) {
          return {
            id: 'cyc-1',
            cycle_number: 2,
            status: 'active',
            started_at: '2026-11-01T00:00:00Z',
            completed_at: null,
          };
        }
        return null;
      },
      onAll(sql) {
        if (sql.includes('FROM stock_opname_tasks')) {
          return [{ status: 'pending' }, { status: 'counted' }, { status: 'resolved' }];
        }
        return [];
      },
    });

    const req = new Request(
      'https://example.test/api/stock-opname?action=progress&skip_product_count=1'
    );
    const res = await opnameGet({
      request: req,
      env: { DB: db } as any,
      data: { user: makeAdminUser() },
    } as any);

    expect(res.status).toBe(200);
    const payload = (await res.json()) as any;
    expect(payload.product_count_skipped).toBe(true);
    expect(payload.progress.totalActiveProducts).toBeNull();
    expect(payload.progress.assignedInCycle).toBe(3);
    expect(executed.some((q) => q.sql.includes('FROM products'))).toBe(false);
  });

  it('resolve_task uses incremental dashboard_metrics update, returns updated_product, and writes 0 audit_logs', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_tasks WHERE id = ?')) {
          return {
            id: 'task-1',
            cycle_id: 'cyc-1',
            cycle_number: 1,
            slot_index: 0,
            product_id: 'prod-1',
            category_group: 'Sembako',
            assigned_operator_id: 'op-1',
            scheduled_date: '2026-11-25',
            status: 'counted',
            observed_qty: 3,
            system_stock_snapshot: 10,
            counted_at: '2026-11-25T10:00:00Z',
            unit_cost_snapshot: 5000,
            notes: null,
          };
        }
        if (sql.includes('SELECT id, name, stock, buy_price, min_stock_alert, is_active FROM products')) {
          return {
            id: 'prod-1',
            name: 'Beras 5kg',
            stock: 10,
            buy_price: 5000,
            min_stock_alert: 5,
            is_active: 1,
          };
        }
        if (sql.includes('FROM products p')) {
          return {
            id: 'prod-1',
            sku: 'SKU-1',
            name: 'Beras 5kg',
            stock: 3,
            buy_price: 5000,
            category_name: 'Sembako',
          };
        }
        return null;
      },
    });

    const req = new Request('https://example.test/api/stock-opname/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'resolve_task',
        task_id: 'task-1',
        choice: 'use_observed',
      }),
    });

    const res = await tasksPost({
      request: req,
      env: { DB: db } as any,
      data: { user: makeAdminUser() },
    } as any);

    expect(res.status).toBe(200);
    const payload = (await res.json()) as any;
    expect(payload.updated_product).toMatchObject({ id: 'prod-1', stock: 3 });

    // Incremental critical_stock_count update inside batch (from stock 10 -> 3, min_stock_alert 5 => delta +1)
    expect(
      executed.some(
        (q) =>
          q.method === 'batch' &&
          q.sql.includes('UPDATE dashboard_metrics') &&
          q.sql.includes('critical_stock_count = MAX(0, critical_stock_count + ?)') &&
          q.bindings[0] === 1
      )
    ).toBe(true);
    // Zero audit_logs writes
    expect(executed.some((q) => q.sql.includes('audit_logs'))).toBe(false);
  });

  it('complete_cycle and operators PUT write 0 audit_logs', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_cycles')) {
          return {
            id: 'cyc-1',
            cycle_number: 1,
            status: 'active',
            started_at: '2026-11-01T00:00:00Z',
            completed_at: null,
          };
        }
        if (sql.includes('FROM users')) {
          return {
            id: 'op-1',
            full_name: 'Kasir A',
            email: 'a@siskop.test',
            role: 'operator',
            created_at: '2026-01-01',
            is_active: 1,
            can_access_pos: 1,
            can_access_opname: 1,
            opname_only_login: 0,
          };
        }
        return null;
      },
    });

    const cycleRes = await opnamePost({
      request: new Request('https://example.test/api/stock-opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'complete_cycle' }),
      }),
      env: { DB: db } as any,
      data: { user: makeAdminUser() },
    } as any);
    expect(cycleRes.status).toBe(200);

    const opRes = await operatorsPut({
      request: new Request('https://example.test/api/stock-opname/operators', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator_id: 'op-1',
          can_access_pos: true,
          can_access_opname: true,
          opname_only_login: true,
        }),
      }),
      env: { DB: db } as any,
      data: { user: makeAdminUser() },
    } as any);
    expect(opRes.status).toBe(200);
    expect(executed.some((q) => q.sql.includes('audit_logs'))).toBe(false);
  });
});
