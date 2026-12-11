import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestDelete } from './products';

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
                return (options.loanType ?? null) as T;
              }
              if (sql.includes('FROM loans')) {
                return { cnt: options.usageCount ?? 0 } as T;
              }
              return null as T;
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
      };
    },
    executedSql,
  };

  return db;
}

function makeDeleteContext(url: string, db: ReturnType<typeof makeMockDb>): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, { method: 'DELETE' }),
    env: { DB: db as unknown as D1Database } as any,
    data: { user: makeAdminUser() },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/loans/products',
  };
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
  });
});
