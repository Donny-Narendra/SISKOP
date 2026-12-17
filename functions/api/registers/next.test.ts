import { describe, expect, it, vi } from 'vitest';
import { onRequestGet } from './next';

function createMockDb(rowsByQuery: (sql: string, bindings: unknown[]) => unknown[]) {
  const executedQueries: Array<{ sql: string; bindings: unknown[] }> = [];

  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn((...bindings: unknown[]) => ({
        all: vi.fn(async () => {
          executedQueries.push({ sql, bindings });
          return { results: rowsByQuery(sql, bindings) };
        }),
      })),
    })),
  };

  return { db: db as unknown as D1Database, executedQueries };
}

describe('GET /api/registers/next — SARGable & Zero Legacy deposit_transactions Scan', () => {
  it('queries cash_flow.reference_id using SARGable >= ? AND < ? ORDER BY DESC LIMIT 1 with 0 deposit_transactions reads', async () => {
    const { db, executedQueries } = createMockDb(() => [{ code: 'KS2612-0014' }]);

    const res = await onRequestGet({
      env: { DB: db } as any,
      data: { user: { id: 'admin-1', role: 'admin' } } as any,
      request: new Request(
        'https://siskop.test/api/registers/next?table=cash_flow&column=reference_id&prefix=KS&date=2026-12-17'
      ),
      params: {},
      functionPath: '/api/registers/next',
      next: vi.fn(),
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    } as any);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: string; prefix: string; sequence: number };
    expect(body).toEqual({
      code: 'KS2612-0015',
      prefix: 'KS2612-',
      sequence: 15,
    });

    expect(executedQueries).toHaveLength(1);
    const [{ sql, bindings }] = executedQueries;
    expect(sql).toContain('FROM cash_flow');
    expect(sql).toContain('WHERE reference_id >= ? AND reference_id < ?');
    expect(sql).toContain('ORDER BY reference_id DESC LIMIT 1');
    expect(sql.toLowerCase()).not.toContain('deposit_transactions');
    expect(sql.toUpperCase()).not.toContain('UPPER(');
    expect(bindings).toEqual(['KS2612-0', 'KS2612-:']);
  });

  it('redirects legacy column=reference_no with prefix KS/KW to cash_flow.reference_id without touching deposit_transactions', async () => {
    const { db, executedQueries } = createMockDb(() => [{ code: 'KS2612-0007-FC1' }]);

    const res = await onRequestGet({
      env: { DB: db } as any,
      data: { user: { id: 'admin-1', role: 'admin' } } as any,
      request: new Request(
        'https://siskop.test/api/registers/next?table=deposit_transactions&column=reference_no&prefix=KS&date=2026-12-17'
      ),
      params: {},
      functionPath: '/api/registers/next',
      next: vi.fn(),
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    } as any);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: string; prefix: string; sequence: number };
    expect(body).toEqual({
      code: 'KS2612-0008',
      prefix: 'KS2612-',
      sequence: 8,
    });

    expect(executedQueries).toHaveLength(1);
    expect(executedQueries[0]!.sql).toContain('FROM cash_flow');
    expect(executedQueries[0]!.sql.toLowerCase()).not.toContain('deposit_transactions');
  });
});
