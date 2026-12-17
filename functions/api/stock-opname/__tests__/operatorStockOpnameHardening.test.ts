import { describe, expect, it } from 'vitest';
import type { AuthUser } from '../../../lib/types';
import { onRequestPost as opnamePost } from '../index';
import { onRequestPost as tasksPost } from '../tasks';

interface ExecutedQuery {
  method: 'first' | 'all' | 'run' | 'batch';
  sql: string;
  bindings: unknown[];
}

function makeOperatorUser(id = 'op-1'): AuthUser {
  return {
    id,
    email: `${id}@siskop.test`,
    full_name: 'Operator Opname',
    role: 'operator',
    can_access_pos: false,
    can_access_opname: true,
    opname_only: true,
    restrictions: [],
    is_active: true,
  };
}

function makeMockDb(handlers?: {
  onFirst?: (sql: string, bindings: unknown[]) => unknown;
  onAll?: (sql: string, bindings: unknown[]) => unknown[];
  onRun?: (sql: string, bindings: unknown[]) => { success: boolean; meta: { changes: number } };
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
      if (handlers?.onRun) {
        return handlers.onRun(sql, bindings);
      }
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

describe('Operator Stock Opname Hardening (Wave 1)', () => {
  it('ensure_daily_tasks forces non-admin operatorId = data.user.id and early-exits before scanning products/categories when quota is filled', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM pos_settings')) {
          return { daily_opname_quota: 15 };
        }
        if (sql.includes('SELECT COUNT(*) AS cnt') && sql.includes('FROM stock_opname_tasks')) {
          return { cnt: 15 };
        }
        if (sql.includes('FROM stock_opname_cycles')) {
          return { id: 'cyc-2', cycle_number: 2 };
        }
        return null;
      },
    });

    const req = new Request('https://example.test/api/stock-opname', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'ensure_daily_tasks',
        today_str: '2026-12-17',
        operator_id: 'other-operator-999',
      }),
    });

    const res = await opnamePost({
      request: req,
      env: { DB: db } as any,
      data: { user: makeOperatorUser('op-self') },
    } as any);

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.skippedReason).toBe('quota_already_filled');
    expect(json.assignedCount).toBe(0);
    expect(json.cycleNumber).toBe(2);

    // Must have bound data.user.id ('op-self'), NEVER 'other-operator-999'
    const countQuery = executed.find((q) => q.sql.includes('SELECT COUNT(*) AS cnt'));
    expect(countQuery).toBeDefined();
    expect(countQuery?.bindings[0]).toBe('op-self');

    // Must NOT scan products or product_categories
    expect(executed.some((q) => q.sql.includes('FROM products'))).toBe(false);
    expect(executed.some((q) => q.sql.includes('FROM product_categories'))).toBe(false);
  });

  it('submit_recount rejects non-admin with 403 when recount_operator_id is NULL or belongs to another operator', async () => {
    for (const recountOpId of [null, 'op-other']) {
      const { db, executed } = makeMockDb({
        onFirst(sql) {
          if (sql.includes('FROM stock_opname_tasks')) {
            return {
              id: 'task-rc-1',
              product_id: 'prod-1',
              assigned_operator_id: 'op-1',
              recount_operator_id: recountOpId,
              status: 'recount_requested',
              observed_qty: 10,
              recount_qty: null,
              notes: null,
            };
          }
          return null;
        },
      });

      const req = new Request('https://example.test/api/stock-opname/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit_recount',
          task_id: 'task-rc-1',
          recount_qty: 12,
        }),
      });

      const res = await tasksPost({
        request: req,
        env: { DB: db } as any,
        data: { user: makeOperatorUser('op-1') },
      } as any);

      expect(res.status).toBe(403);
      expect(executed.some((q) => q.method === 'run')).toBe(false);
    }
  });

  it('submit_recount rejects 400 when task status is not recount_requested', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_tasks')) {
          return {
            id: 'task-rc-2',
            product_id: 'prod-1',
            assigned_operator_id: 'op-1',
            recount_operator_id: 'op-1',
            status: 'counted',
            observed_qty: 10,
            recount_qty: null,
            notes: null,
          };
        }
        return null;
      },
    });

    const req = new Request('https://example.test/api/stock-opname/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit_recount',
        task_id: 'task-rc-2',
        recount_qty: 11,
      }),
    });

    const res = await tasksPost({
      request: req,
      env: { DB: db } as any,
      data: { user: makeOperatorUser('op-1') },
    } as any);

    expect(res.status).toBe(400);
    expect(executed.some((q) => q.method === 'run')).toBe(false);
  });

  it('submit_blind_count dirty-check skips UPDATE (0 rows_written) when qty & notes are unchanged and keeps blind-count fields hidden', async () => {
    const { db, executed } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_tasks')) {
          return {
            id: 'task-bc-1',
            product_id: 'prod-1',
            assigned_operator_id: 'op-1',
            status: 'counted',
            observed_qty: 25,
            system_stock_snapshot: 30,
            unit_cost_snapshot: 12000,
            variance_value: -60000,
            applied_delta: 0,
            notes: 'rak depan',
          };
        }
        return null;
      },
    });

    const req = new Request('https://example.test/api/stock-opname/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit_blind_count',
        task_id: 'task-bc-1',
        observed_qty: 25,
        notes: 'rak depan',
      }),
    });

    const res = await tasksPost({
      request: req,
      env: { DB: db } as any,
      data: { user: makeOperatorUser('op-1') },
    } as any);

    expect(res.status).toBe(200);
    // 0 UPDATE writes and 0 products reads
    expect(executed.some((q) => q.method === 'run')).toBe(false);
    expect(executed.some((q) => q.sql.includes('FROM products'))).toBe(false);

    const json = (await res.json()) as { task: Record<string, unknown> };
    expect(json.task.observed_qty).toBe(25);
    expect(json.task.system_stock_snapshot).toBeNull();
    expect(json.task.unit_cost_snapshot).toBe(0);
    expect(json.task.variance_value).toBe(0);
  });

  it('submit_blind_count & submit_recount return 409 when atomic WHERE status guard yields 0 changes', async () => {
    const { db } = makeMockDb({
      onFirst(sql) {
        if (sql.includes('FROM stock_opname_tasks')) {
          return {
            id: 'task-race-1',
            product_id: 'prod-1',
            assigned_operator_id: 'op-1',
            recount_operator_id: 'op-1',
            status: 'pending',
            observed_qty: null,
            notes: null,
          };
        }
        if (sql.includes('FROM products')) {
          return { id: 'prod-1', name: 'Beras', stock: 20, buy_price: 10000, is_active: 1 };
        }
        return null;
      },
      onRun() {
        return { success: true, meta: { changes: 0 } };
      },
    });

    const req = new Request('https://example.test/api/stock-opname/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit_blind_count',
        task_id: 'task-race-1',
        observed_qty: 19,
      }),
    });

    const res = await tasksPost({
      request: req,
      env: { DB: db } as any,
      data: { user: makeOperatorUser('op-1') },
    } as any);

    expect(res.status).toBe(409);
  });
});
