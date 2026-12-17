import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet } from './versions';

interface SyncVersionMockRow {
  table_name: string;
  version: number;
  updated_at: string;
}

function makeOperatorUser(): AuthUser {
  return {
    id: 'user-1',
    email: 'operator@siskop.test',
    full_name: 'Operator Koperasi',
    role: 'operator',
    is_active: true,
    can_access_pos: true,
    can_access_opname: false,
    opname_only: false,
    restrictions: [],
  };
}

function makeMockDb(rows: SyncVersionMockRow[]) {
  const executedQueries: Array<{ method: 'all' | 'first' | 'run'; sql: string; bindings: unknown[] }> =
    [];

  const db = {
    prepare(sql: string) {
      return {
        bind(...bindings: unknown[]) {
          return {
            async all<T = unknown>() {
              executedQueries.push({ method: 'all', sql, bindings });
              const filtered = rows.filter((r) => bindings.includes(r.table_name));
              return { results: filtered as unknown as T[], success: true };
            },
            async first<T = unknown>() {
              executedQueries.push({ method: 'first', sql, bindings });
              return null as T;
            },
            async run() {
              executedQueries.push({ method: 'run', sql, bindings });
              return { success: true, meta: { changes: 0 } };
            },
          };
        },
      };
    },
    async batch() {
      throw new Error('batch() must not be called in GET /api/sync/versions');
    },
    executedQueries,
  };

  return db;
}

function makeGetContext(
  url: string,
  db: ReturnType<typeof makeMockDb>,
  user?: AuthUser
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, { method: 'GET' }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: user ? { user, sessionId: 'sess-1' } : {},
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/sync/versions',
  };
}

describe('functions/api/sync/versions onRequestGet', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 401 when context.data.user is absent and executes zero DB queries', async () => {
    const db = makeMockDb([
      { table_name: 'anggota', version: 3, updated_at: '2026-12-12 01:00:00' },
    ]);

    const res = await onRequestGet(makeGetContext('https://example.com/api/sync/versions', db));
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('Unauthorized');
    expect(db.executedQueries).toHaveLength(0);
  });

  it('returns 400 when ?tables= contains only non-whitelisted tables', async () => {
    const db = makeMockDb([]);
    const res = await onRequestGet(
      makeGetContext(
        'https://example.com/api/sync/versions?tables=users,loans',
        db,
        makeOperatorUser()
      )
    );

    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('tidak valid');
    expect(db.executedQueries).toHaveLength(0);
  });

  it('returns all 9 whitelisted tables with Cache-Control: no-store by default', async () => {
    const db = makeMockDb([
      { table_name: 'anggota', version: 5, updated_at: '2026-12-12 01:00:00' },
      { table_name: 'deposit_types', version: 2, updated_at: '2026-12-12 01:05:00' },
      { table_name: 'loan_types', version: 4, updated_at: '2026-12-12 01:10:00' },
      { table_name: 'products', version: 3, updated_at: '2026-12-12 01:15:00' },
      { table_name: 'savings_rate_tiers', version: 8, updated_at: '2026-12-12 01:20:00' },
      { table_name: 'active_loans', version: 1, updated_at: '2026-12-14 00:00:00' },
      { table_name: 'member_deposits', version: 1, updated_at: '2026-12-14 00:00:00' },
      { table_name: 'flexible_credits', version: 1, updated_at: '2026-12-14 00:00:00' },
      { table_name: 'purchases', version: 1, updated_at: '2026-12-16 00:00:00' },
      { table_name: 'purchase_returns', version: 1, updated_at: '2026-12-17 00:00:00' },
      { table_name: 'suppliers', version: 1, updated_at: '2026-12-17 00:00:00' },
    ]);

    const res = await onRequestGet(
      makeGetContext('https://example.com/api/sync/versions', db, makeOperatorUser())
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      versions: Record<string, number>;
      updatedAt: Record<string, string>;
    };

    expect(body).toEqual({
      versions: {
        anggota: 5,
        deposit_types: 2,
        loan_types: 4,
        products: 3,
        savings_rate_tiers: 8,
        active_loans: 1,
        member_deposits: 1,
        flexible_credits: 1,
        purchases: 1,
        purchase_returns: 1,
        suppliers: 1,
      },
      updatedAt: {
        anggota: '2026-12-12 01:00:00',
        deposit_types: '2026-12-12 01:05:00',
        loan_types: '2026-12-12 01:10:00',
        products: '2026-12-12 01:15:00',
        savings_rate_tiers: '2026-12-12 01:20:00',
        active_loans: '2026-12-14 00:00:00',
        member_deposits: '2026-12-14 00:00:00',
        flexible_credits: '2026-12-14 00:00:00',
        purchases: '2026-12-16 00:00:00',
        purchase_returns: '2026-12-17 00:00:00',
        suppliers: '2026-12-17 00:00:00',
      },
    });
    expect(db.executedQueries).toHaveLength(1);
    expect(db.executedQueries[0]?.bindings).toEqual([
      'anggota',
      'deposit_types',
      'loan_types',
      'products',
      'savings_rate_tiers',
      'active_loans',
      'member_deposits',
      'flexible_credits',
      'purchases',
      'purchase_returns',
      'suppliers',
    ]);
  });

  it('filters subset ?tables=deposit_types,loan_types,unknown_table and defaults missing rows to 0', async () => {
    const db = makeMockDb([
      { table_name: 'anggota', version: 9, updated_at: '2026-12-12 01:00:00' },
      { table_name: 'deposit_types', version: 7, updated_at: '2026-12-12 01:20:00' },
      // loan_types intentionally missing from DB
    ]);

    const res = await onRequestGet(
      makeGetContext(
        'https://example.com/api/sync/versions?tables=deposit_types,loan_types,unknown_table',
        db,
        makeOperatorUser()
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      versions: Record<string, number>;
      updatedAt: Record<string, string>;
    };

    expect(body).toEqual({
      versions: {
        deposit_types: 7,
        loan_types: 0,
      },
      updatedAt: {
        deposit_types: '2026-12-12 01:20:00',
        loan_types: '',
      },
    });
    expect(db.executedQueries).toHaveLength(1);
    expect(db.executedQueries[0]?.bindings).toEqual(['deposit_types', 'loan_types']);
  });

  it('executes strictly one read-only SELECT query with zero write statements', async () => {
    const db = makeMockDb([
      { table_name: 'anggota', version: 1, updated_at: '2026-12-12 00:00:00' },
    ]);

    const res = await onRequestGet(
      makeGetContext('https://example.com/api/sync/versions?tables=anggota', db, makeOperatorUser())
    );

    expect(res.status).toBe(200);
    expect(db.executedQueries).toHaveLength(1);
    const query = db.executedQueries[0]!;
    expect(query.method).toBe('all');
    const normalizedSql = query.sql.trim().toUpperCase();
    expect(normalizedSql.startsWith('SELECT ')).toBe(true);
    expect(normalizedSql).not.toMatch(/\bINSERT\b/);
    expect(normalizedSql).not.toMatch(/\bUPDATE\b/);
    expect(normalizedSql).not.toMatch(/\bDELETE\b/);
    expect(normalizedSql).not.toMatch(/\bREPLACE\b/);
    expect(normalizedSql).not.toContain('AUDIT_LOGS');
  });

  it('supports combined ?tables=anggota,products in a single read-only SELECT query', async () => {
    const db = makeMockDb([
      { table_name: 'anggota', version: 9, updated_at: '2026-12-12 02:00:00' },
      { table_name: 'deposit_types', version: 2, updated_at: '2026-12-12 01:05:00' },
      { table_name: 'products', version: 6, updated_at: '2026-12-12 02:05:00' },
    ]);

    const res = await onRequestGet(
      makeGetContext(
        'https://example.com/api/sync/versions?tables=anggota,products',
        db,
        makeOperatorUser()
      )
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      versions: Record<string, number>;
      updatedAt: Record<string, string>;
    };
    expect(body).toEqual({
      versions: {
        anggota: 9,
        products: 6,
      },
      updatedAt: {
        anggota: '2026-12-12 02:00:00',
        products: '2026-12-12 02:05:00',
      },
    });
    expect(db.executedQueries).toHaveLength(1);
    const query = db.executedQueries[0]!;
    expect(query.method).toBe('all');
    expect(query.bindings).toEqual(['anggota', 'products']);
    const normalizedSql = query.sql.trim().toUpperCase();
    expect(normalizedSql.startsWith('SELECT ')).toBe(true);
    expect(normalizedSql).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE)\b/);
  });

  it('supports ?tables=savings_rate_tiers and rejects typo ?tables=savings_rate_tier with 400', async () => {
    const db = makeMockDb([
      { table_name: 'savings_rate_tiers', version: 1, updated_at: '2026-12-12 03:00:00' },
    ]);

    const okRes = await onRequestGet(
      makeGetContext(
        'https://example.com/api/sync/versions?tables=savings_rate_tiers',
        db,
        makeOperatorUser()
      )
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      versions: Record<string, number>;
      updatedAt: Record<string, string>;
    };
    expect(okBody).toEqual({
      versions: { savings_rate_tiers: 1 },
      updatedAt: { savings_rate_tiers: '2026-12-12 03:00:00' },
    });
    expect(db.executedQueries).toHaveLength(1);
    expect(db.executedQueries[0]?.bindings).toEqual(['savings_rate_tiers']);

    const badRes = await onRequestGet(
      makeGetContext(
        'https://example.com/api/sync/versions?tables=savings_rate_tier',
        db,
        makeOperatorUser()
      )
    );
    expect(badRes.status).toBe(400);
    expect(db.executedQueries).toHaveLength(1);
  });
});
