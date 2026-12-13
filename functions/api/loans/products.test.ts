import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestDelete, onRequestGet, onRequestPost, onRequestPut } from './products';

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

function makeMockDb(options: {
  loanType?: Record<string, unknown> | null;
  existingByCode?: Record<string, unknown> | null;
  usageCount?: number;
  throwForeignKeyOnDelete?: boolean;
}) {
  const executedSql: Array<{ sql: string; bindings: unknown[] }> = [];

  const db = {
    prepare(sql: string) {
      return {
        bind(...bindings: unknown[]) {
          return {
            async first<T = unknown>() {
              executedSql.push({ sql, bindings });
              if (sql.includes('FROM loan_types')) {
                if (sql.includes('UPPER(code)')) {
                  return (options.existingByCode ?? null) as T;
                }
                return (options.loanType ?? null) as T;
              }
              if (sql.includes('FROM loans')) {
                return { cnt: options.usageCount ?? 0 } as T;
              }
              return null as T;
            },
            async all<T = unknown>() {
              executedSql.push({ sql, bindings });
              if (sql.includes('FROM loan_types')) {
                const rows = options.loanType ? [options.loanType] : [];
                return { results: rows as T[], success: true };
              }
              return { results: [] as T[], success: true };
            },
            async run() {
              executedSql.push({ sql, bindings });
              if (sql.includes('DELETE FROM loan_types') && options.throwForeignKeyOnDelete) {
                throw new Error('SQLITE_CONSTRAINT: FOREIGN KEY constraint failed');
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
        async all<T = unknown>() {
          executedSql.push({ sql, bindings: [] });
          if (sql.includes('FROM loan_types')) {
            const rows = options.loanType ? [options.loanType] : [];
            return { results: rows as T[], success: true };
          }
          return { results: [] as T[], success: true };
        },
      };
    },
    executedSql,
  };

  return db;
}

function makeRequestContext(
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
    env: { DB: db as unknown as D1Database } as any,
    data: { user: makeAdminUser() },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/loans/products',
  };
}

function makeDeleteContext(url: string, db: ReturnType<typeof makeMockDb>): Parameters<AppPagesFunction>[0] {
  return makeRequestContext(url, 'DELETE', db);
}

describe('functions/api/loans/products onRequestDelete', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const sampleLoanType = {
    id: 'lt-bssipa',
    code: 'BSSIPA',
    name: 'Pinjaman BSSIPA',
    max_duration_months: 24,
    financing_scheme: 'CASH_ZERO_INTEREST',
    default_markup_percent: 0,
    is_active: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  it('returns 409 LOAN_TYPE_IN_USE when referenced by loans contracts', async () => {
    const db = makeMockDb({ loanType: sampleLoanType, usageCount: 3 });
    const res = await onRequestDelete(
      makeDeleteContext('https://example.com/api/loans/products?id=lt-bssipa', db)
    );

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; code: string; usageCount: number };
    expect(body.code).toBe('LOAN_TYPE_IN_USE');
    expect(body.usageCount).toBe(3);
    expect(body.error).toContain('NONAKTIF');
    expect(db.executedSql.some((q) => q.sql.includes('DELETE FROM loan_types'))).toBe(false);
    expect(db.executedSql.some((q) => q.sql.includes('sync_versions'))).toBe(false);
  });

  it('deletes cleanly with 200 OK when no loans reference the loan type', async () => {
    const db = makeMockDb({ loanType: sampleLoanType, usageCount: 0 });
    const res = await onRequestDelete(
      makeDeleteContext('https://example.com/api/loans/products?id=lt-bssipa', db)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean };
    expect(body.success).toBe(true);
    expect(db.executedSql.some((q) => q.sql.includes('DELETE FROM loan_types'))).toBe(true);
    const syncBumps = db.executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    expect(syncBumps).toHaveLength(1);
    expect(syncBumps[0]?.bindings).toEqual(['loan_types']);
  });

  it('deactivates to is_active = 0 when ?soft=true is passed on referenced loan type', async () => {
    const db = makeMockDb({ loanType: sampleLoanType, usageCount: 2 });
    const res = await onRequestDelete(
      makeDeleteContext('https://example.com/api/loans/products?id=lt-bssipa&soft=true', db)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; deactivated: boolean };
    expect(body.success).toBe(true);
    expect(body.deactivated).toBe(true);
    expect(db.executedSql.some((q) => q.sql.includes('UPDATE loan_types SET is_active = 0'))).toBe(
      true
    );
    const syncBumps = db.executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    expect(syncBumps).toHaveLength(1);
    expect(syncBumps[0]?.bindings).toEqual(['loan_types']);
  });

  it('maps SQLITE_CONSTRAINT_FOREIGNKEY fallback to 409 LOAN_TYPE_IN_USE', async () => {
    const db = makeMockDb({
      loanType: sampleLoanType,
      usageCount: 0,
      throwForeignKeyOnDelete: true,
    });
    const res = await onRequestDelete(
      makeDeleteContext('https://example.com/api/loans/products?id=lt-bssipa', db)
    );

    expect(res.status).toBe(409);
    const body = (await res.json()) as { code: string; error: string };
    expect(body.code).toBe('LOAN_TYPE_IN_USE');
    expect(body.error).toContain('NONAKTIF');
    expect(db.executedSql.some((q) => q.sql.includes('sync_versions'))).toBe(false);
  });
});

describe('functions/api/loans/products POST & PUT sync_versions hooks', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const sampleLoanType = {
    id: 'lt-bssipa',
    code: 'BSSIPA',
    name: 'Pinjaman BSSIPA',
    max_duration_months: 24,
    financing_scheme: 'CASH_ZERO_INTEREST',
    default_markup_percent: 0,
    is_active: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };

  it('bumps loan_types sync_versions once on POST insert and skips on duplicate 409 / alreadyExists', async () => {
    const insertDb = makeMockDb({ loanType: sampleLoanType, existingByCode: null });
    const insertRes = await onRequestPost(
      makeRequestContext('https://example.com/api/loans/products', 'POST', insertDb, {
        code: 'BSSIPA',
        name: 'Pinjaman BSSIPA',
      })
    );
    expect(insertRes.status).toBe(201);
    const insertBumps = insertDb.executedSql.filter((q) =>
      q.sql.includes('INSERT INTO sync_versions')
    );
    expect(insertBumps).toHaveLength(1);
    expect(insertBumps[0]?.bindings).toEqual(['loan_types']);

    const conflictDb = makeMockDb({ existingByCode: sampleLoanType });
    const conflictRes = await onRequestPost(
      makeRequestContext('https://example.com/api/loans/products', 'POST', conflictDb, {
        code: 'BSSIPA',
        name: 'Pinjaman BSSIPA',
      })
    );
    expect(conflictRes.status).toBe(409);
    expect(conflictDb.executedSql.some((q) => q.sql.includes('sync_versions'))).toBe(false);

    const idempotentDb = makeMockDb({ existingByCode: sampleLoanType });
    const idempotentRes = await onRequestPost(
      makeRequestContext('https://example.com/api/loans/products', 'POST', idempotentDb, {
        code: 'BSSIPA',
        name: 'Pinjaman BSSIPA',
        allow_existing: true,
      })
    );
    expect(idempotentRes.status).toBe(200);
    expect(idempotentDb.executedSql.some((q) => q.sql.includes('sync_versions'))).toBe(false);
  });

  it('bumps loan_types sync_versions once on PUT update', async () => {
    const db = makeMockDb({ loanType: sampleLoanType, existingByCode: null });
    const res = await onRequestPut(
      makeRequestContext('https://example.com/api/loans/products', 'PUT', db, {
        id: 'lt-bssipa',
        name: 'Pinjaman BSSIPA Updated',
      })
    );
    expect(res.status).toBe(200);
    const syncBumps = db.executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    expect(syncBumps).toHaveLength(1);
    expect(syncBumps[0]?.bindings).toEqual(['loan_types']);
    expect(db.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(false);
  });

  it('executes zero audit_logs queries/writes across POST/PUT/DELETE and supports BAYAR_SENDIRI loan_type_code', async () => {
    const bayarSendiriRow = {
      id: 'lt-bayar-sendiri',
      code: 'BAYAR_SENDIRI',
      name: 'Pinjaman Bayar Sendiri',
      max_duration_months: 36,
      financing_scheme: 'CASH_ZERO_INTEREST',
      default_markup_percent: 0,
      is_active: 1,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };

    const getDb = makeMockDb({ loanType: bayarSendiriRow });
    const getRes = await onRequestGet(
      makeRequestContext('https://example.com/api/loans/products?active_only=true', 'GET', getDb)
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { products: Array<{ code: string }> };
    expect(getBody.products.map((p) => p.code)).toContain('BAYAR_SENDIRI');
    expect(getDb.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(false);

    const postDb = makeMockDb({ loanType: bayarSendiriRow, existingByCode: null });
    const postRes = await onRequestPost(
      makeRequestContext('https://example.com/api/loans/products', 'POST', postDb, {
        code: 'bayar_sendiri',
        name: 'Pinjaman Bayar Sendiri',
        max_duration_months: 36,
      })
    );
    expect(postRes.status).toBe(201);
    const insertSql = postDb.executedSql.find((q) => q.sql.includes('INSERT INTO loan_types'));
    expect(insertSql?.bindings[1]).toBe('BAYAR_SENDIRI');
    expect(postDb.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(false);

    const putDb = makeMockDb({ loanType: bayarSendiriRow, existingByCode: null });
    const putRes = await onRequestPut(
      makeRequestContext('https://example.com/api/loans/products', 'PUT', putDb, {
        id: 'lt-bayar-sendiri',
        code: 'BAYAR_SENDIRI',
        name: 'Pinjaman Bayar Sendiri Updated',
        max_duration_months: 48,
      })
    );
    expect(putRes.status).toBe(200);
    expect(putDb.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(false);

    const deleteConflictDb = makeMockDb({ loanType: bayarSendiriRow, usageCount: 1 });
    const deleteConflictRes = await onRequestDelete(
      makeDeleteContext('https://example.com/api/loans/products?id=lt-bayar-sendiri', deleteConflictDb)
    );
    expect(deleteConflictRes.status).toBe(409);
    const usageQuery = deleteConflictDb.executedSql.find((q) => q.sql.includes('FROM loans'));
    expect(usageQuery?.sql).toContain('loan_type_code');
    expect(usageQuery?.bindings).toEqual(['lt-bayar-sendiri', 'BAYAR_SENDIRI', 'BAYAR_SENDIRI']);
    expect(deleteConflictDb.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(
      false
    );

    const softDeleteDb = makeMockDb({ loanType: bayarSendiriRow, usageCount: 1 });
    const softDeleteRes = await onRequestDelete(
      makeDeleteContext(
        'https://example.com/api/loans/products?id=lt-bayar-sendiri&soft=true',
        softDeleteDb
      )
    );
    expect(softDeleteRes.status).toBe(200);
    expect(softDeleteDb.executedSql.some((q) => q.sql.toLowerCase().includes('audit_logs'))).toBe(
      false
    );
  });
});
