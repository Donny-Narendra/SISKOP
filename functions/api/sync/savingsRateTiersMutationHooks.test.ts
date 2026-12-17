import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import {
  onRequestPost as ratesPost,
  onRequestPut as ratesPut,
  onRequestPatch as ratesPatch,
  onRequestDelete as ratesDelete,
} from '../deposits/rates';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockRateTierRow {
  id: string;
  deposit_type_code: string;
  start_year: number;
  start_month: number;
  end_year: number | null;
  end_month: number | null;
  monthly_rate: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface MockMemberLebaranRateRow {
  id: string;
  member_id: string;
  effective_year: number;
  effective_month: number;
  monthly_rate: number;
  cycle_label: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface MockDbOptions {
  tierByIdRow?: MockRateTierRow | null;
  memberRow?: { id: string } | null;
  memberLebaranRow?: MockMemberLebaranRateRow | null;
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

  const defaultTier: MockRateTierRow = {
    id: 'tier-1',
    deposit_type_code: 'WAJIB',
    start_year: 2026,
    start_month: 1,
    end_year: null,
    end_month: null,
    monthly_rate: 100000,
    notes: 'Tarif standar 2026',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  const defaultMemberLebaran: MockMemberLebaranRateRow = {
    id: 'mlr-1',
    member_id: 'mem-1',
    effective_year: 2026,
    effective_month: 4,
    monthly_rate: 250000,
    cycle_label: 'Lebaran 2026',
    notes: null,
    created_by: 'admin-1',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  const createStatement = (sql: string, bindings: unknown[]) => {
    return {
      sql,
      bindings,
      async all<T = unknown>() {
        executedSql.push({ sql, bindings });
        return { results: [] as T[], success: true };
      },
      async first<T = unknown>() {
        executedSql.push({ sql, bindings });
        if (sql.includes('FROM savings_rate_tiers WHERE id = ?')) {
          return (options.tierByIdRow !== undefined ? options.tierByIdRow : defaultTier) as T;
        }
        if (sql.includes('FROM anggota WHERE id = ?')) {
          return (options.memberRow !== undefined ? options.memberRow : { id: 'mem-1' }) as T;
        }
        if (sql.includes('FROM member_lebaran_rates WHERE id = ?')) {
          return (
            options.memberLebaranRow !== undefined ? options.memberLebaranRow : defaultMemberLebaran
          ) as T;
        }
        if (sql.includes('FROM member_lebaran_rates WHERE member_id = ?')) {
          return (options.memberLebaranRow !== undefined ? options.memberLebaranRow : null) as T;
        }
        if (sql.includes('SELECT id FROM member_lebaran_rates')) {
          return null as T;
        }
        return null as T;
      },
      async run() {
        executedSql.push({ sql, bindings });
        return { success: true, meta: { changes: 1 } };
      },
    };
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
        return { success: true, meta: { changes: 1 } };
      });
    },
    executedSql,
    batchCalls,
    getSyncBumps() {
      return executedSql.filter(
        (q) =>
          q.sql.includes('sync_versions') &&
          q.bindings.some((b) => b === 'savings_rate_tiers')
      );
    },
    getAnySyncBumps() {
      return executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    },
  };

  return db;
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof makeMockDb>,
  body?: unknown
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
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/deposits/rates',
  };
}

function expectAtomicTierSyncBump(batchCall: RecordedStatement[] | undefined, expectedSqlFragment: string) {
  expect(batchCall).toBeDefined();
  expect(batchCall).toHaveLength(2);
  expect(batchCall![0]?.sql).toContain(expectedSqlFragment);
  expect(batchCall![1]?.sql).toContain('INSERT INTO sync_versions');
  expect(batchCall![1]?.sql).toContain('ON CONFLICT(table_name) DO UPDATE SET');
  expect(batchCall![1]?.sql).toContain('version = sync_versions.version + 1');
  expect(batchCall![1]?.bindings).toEqual(['savings_rate_tiers']);
}

describe('Phase 114 savings_rate_tiers sync_versions mutation hooks (/api/deposits/rates)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST target=tier executes DB.batch once with INSERT + atomic savings_rate_tiers sync_versions bump', async () => {
    const db = makeMockDb();
    const res = await ratesPost(
      makeContext('https://example.com/api/deposits/rates', 'POST', db, {
        target: 'tier',
        deposit_type_code: 'WAJIB',
        start_year: 2026,
        start_month: 1,
        monthly_rate: 150000,
        notes: 'Tier baru',
      })
    );

    expect(res.status).toBe(201);
    expect(db.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(db.batchCalls[0], 'INSERT INTO savings_rate_tiers');
    expect(db.getSyncBumps()).toHaveLength(1);
  });

  it('PUT target=tier executes DB.batch once with UPDATE + atomic savings_rate_tiers sync_versions bump', async () => {
    const db = makeMockDb();
    const res = await ratesPut(
      makeContext('https://example.com/api/deposits/rates', 'PUT', db, {
        target: 'tier',
        id: 'tier-1',
        deposit_type_code: 'WAJIB',
        start_year: 2026,
        start_month: 2,
        monthly_rate: 175000,
      })
    );

    expect(res.status).toBe(200);
    expect(db.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(db.batchCalls[0], 'UPDATE savings_rate_tiers');
    expect(db.getSyncBumps()).toHaveLength(1);
  });

  it('PATCH target=tier executes DB.batch once with UPDATE + atomic savings_rate_tiers sync_versions bump', async () => {
    const db = makeMockDb();
    const res = await ratesPatch(
      makeContext('https://example.com/api/deposits/rates', 'PATCH', db, {
        target: 'tier',
        id: 'tier-1',
        monthly_rate: 200000,
      })
    );

    expect(res.status).toBe(200);
    expect(db.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(db.batchCalls[0], 'UPDATE savings_rate_tiers');
    expect(db.getSyncBumps()).toHaveLength(1);
  });

  it('DELETE target=tier executes DB.batch once with DELETE + atomic savings_rate_tiers sync_versions bump', async () => {
    const db = makeMockDb();
    const res = await ratesDelete(
      makeContext('https://example.com/api/deposits/rates?id=tier-1&target=tier', 'DELETE', db)
    );

    expect(res.status).toBe(200);
    expect(db.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(db.batchCalls[0], 'DELETE FROM savings_rate_tiers');
    expect(db.getSyncBumps()).toHaveLength(1);
  });

  it('POST target=member_lebaran atomically bumps savings_rate_tiers in sync_versions (0 new migrations)', async () => {
    const db = makeMockDb();
    const res = await ratesPost(
      makeContext('https://example.com/api/deposits/rates', 'POST', db, {
        target: 'member_lebaran',
        member_id: 'mem-1',
        effective_year: 2026,
        effective_month: 4,
        monthly_rate: 250000,
        cycle_label: 'Lebaran 2026',
      })
    );

    expect(res.status).toBe(201);
    expect(db.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(db.batchCalls[0], 'INSERT INTO member_lebaran_rates');
    expect(db.getSyncBumps()).toHaveLength(1);
  });

  it('PUT and DELETE target=member_lebaran atomically bump savings_rate_tiers in sync_versions', async () => {
    const putDb = makeMockDb();
    const putRes = await ratesPut(
      makeContext('https://example.com/api/deposits/rates', 'PUT', putDb, {
        target: 'member_lebaran',
        id: 'mlr-1',
        monthly_rate: 300000,
      })
    );
    expect(putRes.status).toBe(200);
    expect(putDb.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(putDb.batchCalls[0], 'UPDATE member_lebaran_rates');
    expect(putDb.getSyncBumps()).toHaveLength(1);

    const delDb = makeMockDb();
    const delRes = await ratesDelete(
      makeContext(
        'https://example.com/api/deposits/rates?id=mlr-1&target=member_lebaran',
        'DELETE',
        delDb
      )
    );
    expect(delRes.status).toBe(200);
    expect(delDb.batchCalls).toHaveLength(1);
    expectAtomicTierSyncBump(delDb.batchCalls[0], 'DELETE FROM member_lebaran_rates');
    expect(delDb.getSyncBumps()).toHaveLength(1);
  });

  it('POST tier with monthly_rate: 0 returns 400 with zero batch calls and zero sync_versions bumps', async () => {
    const db = makeMockDb();
    const res = await ratesPost(
      makeContext('https://example.com/api/deposits/rates', 'POST', db, {
        target: 'tier',
        deposit_type_code: 'WAJIB',
        start_year: 2026,
        start_month: 1,
        monthly_rate: 0,
      })
    );

    expect(res.status).toBe(400);
    expect(db.batchCalls).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
    expect(db.getAnySyncBumps()).toHaveLength(0);
  });

  it('DELETE tier with unknown id returns 404 with zero batch calls and zero sync_versions bumps', async () => {
    const db = makeMockDb({ tierByIdRow: null });
    const res = await ratesDelete(
      makeContext('https://example.com/api/deposits/rates?id=unknown-id&target=tier', 'DELETE', db)
    );

    expect(res.status).toBe(404);
    expect(db.batchCalls).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
    expect(db.getAnySyncBumps()).toHaveLength(0);
  });

  it('PUT and PATCH tier with unknown id return 404 with zero batch calls and zero sync_versions bumps', async () => {
    const putDb = makeMockDb({ tierByIdRow: null });
    const putRes = await ratesPut(
      makeContext('https://example.com/api/deposits/rates', 'PUT', putDb, {
        target: 'tier',
        id: 'unknown-id',
        monthly_rate: 150000,
      })
    );
    expect(putRes.status).toBe(404);
    expect(putDb.batchCalls).toHaveLength(0);
    expect(putDb.getSyncBumps()).toHaveLength(0);

    const patchDb = makeMockDb({ tierByIdRow: null });
    const patchRes = await ratesPatch(
      makeContext('https://example.com/api/deposits/rates', 'PATCH', patchDb, {
        target: 'tier',
        id: 'unknown-id',
        monthly_rate: 150000,
      })
    );
    expect(patchRes.status).toBe(404);
    expect(patchDb.batchCalls).toHaveLength(0);
    expect(patchDb.getSyncBumps()).toHaveLength(0);
  });
});
