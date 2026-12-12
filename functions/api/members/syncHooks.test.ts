import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as membersBatchPost } from './batch';
import { onRequestPut as memberPut } from './[id]';
import { onRequestPost as repaymentsPost } from '../loans/repayments';
import { onRequestPost as systemResetPost } from '../system/reset';

interface MockStatement {
  sql: string;
  bindings: unknown[];
}

interface MockDbOptions {
  batchChangesBySql?: Array<{ match: string; changes: number }>;
  defaultBatchChanges?: number;
  memberRow?: Record<string, unknown> | null;
  loanRow?: Record<string, unknown> | null;
  scheduleRows?: Array<Record<string, unknown>>;
  memberCount?: number;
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
  const executedQueries: Array<{
    method: 'first' | 'all' | 'run' | 'batch';
    sql: string;
    bindings: unknown[];
  }> = [];

  const resolveBatchChanges = (sql: string): number => {
    for (const rule of options.batchChangesBySql ?? []) {
      if (sql.includes(rule.match)) {
        return rule.changes;
      }
    }
    return options.defaultBatchChanges ?? 0;
  };

  const makeBoundStmt = (sql: string, bindings: unknown[]) => {
    const stmt = {
      sql,
      bindings,
      bind(...nextBindings: unknown[]) {
        return makeBoundStmt(sql, nextBindings);
      },
      async first<T = unknown>() {
        executedQueries.push({ method: 'first', sql, bindings });
        if (sql.includes('FROM anggota') && sql.includes('COUNT(*)')) {
          return { cnt: options.memberCount ?? 0 } as T;
        }
        if (sql.includes('FROM anggota')) {
          return (options.memberRow ?? null) as T;
        }
        if (sql.includes('FROM loan_schedules')) {
          return (options.scheduleRows?.[0] ?? null) as T;
        }
        if (sql.includes('FROM loans') && sql.includes('JOIN anggota')) {
          return (options.loanRow ?? null) as T;
        }
        if (sql.includes('FROM loans')) {
          return null as T;
        }
        return null as T;
      },
      async all<T = unknown>() {
        executedQueries.push({ method: 'all', sql, bindings });
        if (sql.includes('sqlite_master')) {
          return {
            results: [
              { name: 'anggota' },
              { name: 'loans' },
              { name: 'cash_flow' },
            ] as unknown as T[],
            success: true,
          };
        }
        if (sql.includes('FROM loan_schedules')) {
          return {
            results: (options.scheduleRows ?? []) as unknown as T[],
            success: true,
          };
        }
        return { results: [] as T[], success: true };
      },
      async run() {
        executedQueries.push({ method: 'run', sql, bindings });
        return { success: true, meta: { changes: 1 } };
      },
    };
    return stmt;
  };

  const db = {
    prepare(sql: string) {
      return makeBoundStmt(sql, []);
    },
    async batch(statements: unknown[]) {
      return (statements as MockStatement[]).map((stmt) => {
        executedQueries.push({
          method: 'batch',
          sql: stmt.sql,
          bindings: stmt.bindings,
        });
        return {
          success: true,
          meta: { changes: resolveBatchChanges(stmt.sql) },
        };
      });
    },
    executedQueries,
  };

  return db;
}

function makePostContext(
  url: string,
  body: Record<string, unknown>,
  db: ReturnType<typeof makeMockDb>,
  params: Record<string, string> = {},
  method: 'POST' | 'PUT' = 'POST'
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: { user: makeAdminUser(), sessionId: 'sess-1' },
    params,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: url,
  };
}

function countSyncBumps(
  queries: ReturnType<typeof makeMockDb>['executedQueries'],
  tableName = 'anggota'
): number {
  return queries.filter(
    (q) => q.sql.includes('sync_versions') && q.bindings.includes(tableName)
  ).length;
}

function countAuditLogWrites(
  queries: ReturnType<typeof makeMockDb>['executedQueries']
): number {
  return queries.filter(
    (q) =>
      q.sql.includes('audit_logs') &&
      (q.sql.toUpperCase().includes('INSERT') || q.sql.toUpperCase().includes('UPDATE'))
  ).length;
}

describe('Phase 111 anggota sync_versions dirty-flag hooks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('functions/api/members/batch.ts', () => {
    it('update_satker with changes=0 performs zero sync_versions bumps and zero audit_logs writes', async () => {
      const db = makeMockDb({ defaultBatchChanges: 0 });
      const res = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'update_satker',
            items: [
              { id: 'mem-1', satker: 'POLDA' },
              { id: 'mem-2', satker: 'POLRES' },
            ],
          },
          db
        )
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { success: boolean; updatedCount: number };
      expect(body.success).toBe(true);
      expect(body.updatedCount).toBe(0);
      expect(db.executedQueries.some((q) => q.sql.includes('sync_versions'))).toBe(false);
      expect(countAuditLogWrites(db.executedQueries)).toBe(0);
    });

    it('update_satker with 2 changed rows emits exactly 1 anggota sync_versions bump and zero audit_logs writes', async () => {
      const db = makeMockDb({ defaultBatchChanges: 1 });
      const res = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'update_satker',
            items: [
              { id: 'mem-1', satker: 'POLDA' },
              { id: 'mem-2', satker: 'POLRES' },
            ],
          },
          db
        )
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { success: boolean; updatedCount: number };
      expect(body.updatedCount).toBe(2);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(1);
      expect(countAuditLogWrites(db.executedQueries)).toBe(0);
    });

    it('update_salary bumps anggota once only when updatedCount > 0', async () => {
      const dbZero = makeMockDb({ defaultBatchChanges: 0 });
      const resZero = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'update_salary',
            items: [{ id: 'mem-1', master_thp: 5000000 }],
          },
          dbZero
        )
      );
      expect(resZero.status).toBe(200);
      expect(countSyncBumps(dbZero.executedQueries, 'anggota')).toBe(0);

      const dbChanged = makeMockDb({ defaultBatchChanges: 1 });
      const resChanged = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'update_salary',
            items: [
              { id: 'mem-1', master_thp: 5000000 },
              { id: 'mem-2', master_thp: 6000000 },
            ],
          },
          dbChanged
        )
      );
      expect(resChanged.status).toBe(200);
      expect(countSyncBumps(dbChanged.executedQueries, 'anggota')).toBe(1);
      expect(countAuditLogWrites(dbChanged.executedQueries)).toBe(0);
    });

    it('import_members skips bump when changes=0 and bumps once when changes>0 with zero audit_logs writes', async () => {
      const dbNoop = makeMockDb({ defaultBatchChanges: 0 });
      const resNoop = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'import_members',
            members: [
              { nrp: '11111', nama: 'Anggota Satu', satker: 'POLDA' },
              { nrp: '22222', nama: 'Anggota Dua', satker: 'POLRES' },
            ],
          },
          dbNoop
        )
      );
      expect(resNoop.status).toBe(200);
      expect(countSyncBumps(dbNoop.executedQueries, 'anggota')).toBe(0);
      expect(countAuditLogWrites(dbNoop.executedQueries)).toBe(0);

      const dbChanged = makeMockDb({ defaultBatchChanges: 1 });
      const resChanged = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'import_members',
            members: [
              { nrp: '11111', nama: 'Anggota Satu', satker: 'POLDA' },
              { nrp: '22222', nama: 'Anggota Dua', satker: 'POLRES' },
            ],
          },
          dbChanged
        )
      );
      expect(resChanged.status).toBe(200);
      expect(countSyncBumps(dbChanged.executedQueries, 'anggota')).toBe(1);
      expect(countAuditLogWrites(dbChanged.executedQueries)).toBe(0);
    });

    it('update_lebaran_rate never bumps anggota sync_versions', async () => {
      const db = makeMockDb({ defaultBatchChanges: 1 });
      const res = await membersBatchPost(
        makePostContext(
          'https://example.com/api/members/batch',
          {
            action: 'update_lebaran_rate',
            items: [
              {
                member_id: 'mem-1',
                effective_year: 2026,
                effective_month: 3,
                monthly_rate: 100000,
              },
            ],
          },
          db
        )
      );

      expect(res.status).toBe(200);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(0);
    });
  });

  describe('functions/api/members/[id].ts', () => {
    it('PUT with no changed fields returns early without bumping anggota', async () => {
      const db = makeMockDb({
        memberRow: {
          id: 'mem-1',
          nrp: '12345',
          nama: 'Budi',
          status: 'aktif',
          membership_status: 'ACTIVE',
          master_thp: 4000000,
          take_home_pay: 4000000,
          angsuran_lain_lain: 0,
        },
      });
      const res = await memberPut(
        makePostContext(
          'https://example.com/api/members/mem-1',
          {},
          db,
          { id: 'mem-1' },
          'PUT'
        )
      );

      expect(res.status).toBe(200);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(0);
    });
  });

  describe('functions/api/loans/repayments.ts', () => {
    const sampleSchedule = {
      id: 'sch-1',
      loan_id: 'loan-1',
      period_number: 1,
      due_date: '2026-12-01',
      target_amount: 500000,
      principal_portion: 450000,
      margin_portion: 50000,
      paid_amount: 0,
      status: 'unpaid',
    };

    const sampleLoan = {
      id: 'loan-1',
      loan_number: 'LN-001',
      member_id: 'mem-1',
      amount: 500000,
      principal_amount: 500000,
      cost_price: 450000,
      markup_amount: 50000,
      item_description: null,
      sisa_pinjaman: 500000,
      status: 'active',
      member_nrp: '12345',
      member_nama: 'Budi',
    };

    it('normal pay repayment where UPDATE anggota PENDING_RESIGNED has changes=0 performs zero sync_versions bumps', async () => {
      const db = makeMockDb({
        loanRow: sampleLoan,
        scheduleRows: [sampleSchedule],
        batchChangesBySql: [{ match: 'UPDATE anggota', changes: 0 }],
        defaultBatchChanges: 1,
      });

      const res = await repaymentsPost(
        makePostContext('https://example.com/api/loans/repayments', {
          action: 'pay',
          loan_id: 'loan-1',
          schedule_id: 'sch-1',
          amount_paid: 500000,
          receipt_number: 'KW2612-0001',
        }, db)
      );

      expect(res.status).toBe(200);
      expect(
        db.executedQueries.some(
          (q) => q.method === 'batch' && q.sql.includes('UPDATE anggota')
        )
      ).toBe(true);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(0);
    });

    it('pay repayment that transitions PENDING_RESIGNED -> READY_TO_RESIGN (changes=1) bumps anggota exactly once', async () => {
      const db = makeMockDb({
        loanRow: sampleLoan,
        scheduleRows: [sampleSchedule],
        batchChangesBySql: [{ match: 'UPDATE anggota', changes: 1 }],
        defaultBatchChanges: 1,
      });

      const res = await repaymentsPost(
        makePostContext('https://example.com/api/loans/repayments', {
          action: 'pay',
          loan_id: 'loan-1',
          schedule_id: 'sch-1',
          amount_paid: 500000,
          receipt_number: 'KW2612-0002',
        }, db)
      );

      expect(res.status).toBe(200);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(1);
    });
  });

  describe('functions/api/system/reset.ts', () => {
    it('reset_transactional with restoredMembersCount=0 performs zero sync_versions bumps', async () => {
      const db = makeMockDb({
        batchChangesBySql: [{ match: 'UPDATE anggota', changes: 0 }],
        defaultBatchChanges: 5,
      });

      const res = await systemResetPost(
        makePostContext('https://example.com/api/system/reset', {
          action: 'reset_transactional',
          confirmation_phrase: 'RESET DATA TRANSAKSI',
        }, db)
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { restored_members_count: number };
      expect(body.restored_members_count).toBe(0);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(0);
    });

    it('reset_transactional with restoredMembersCount=2 bumps anggota exactly once', async () => {
      const db = makeMockDb({
        batchChangesBySql: [{ match: 'UPDATE anggota', changes: 2 }],
        defaultBatchChanges: 5,
      });

      const res = await systemResetPost(
        makePostContext('https://example.com/api/system/reset', {
          action: 'reset_transactional',
          confirmation_phrase: 'RESET DATA TRANSAKSI',
        }, db)
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { restored_members_count: number };
      expect(body.restored_members_count).toBe(2);
      expect(countSyncBumps(db.executedQueries, 'anggota')).toBe(1);
    });

    it('reset_all_members bumps anggota once only when anggota rows were deleted', async () => {
      const dbZero = makeMockDb({
        memberCount: 0,
        batchChangesBySql: [{ match: 'DELETE FROM anggota', changes: 0 }],
      });
      const resZero = await systemResetPost(
        makePostContext('https://example.com/api/system/reset', {
          action: 'reset_all_members',
          confirmation_phrase: 'RESET ANGGOTA',
        }, dbZero)
      );
      expect(resZero.status).toBe(200);
      expect(countSyncBumps(dbZero.executedQueries, 'anggota')).toBe(0);

      const dbDeleted = makeMockDb({
        memberCount: 4,
        batchChangesBySql: [{ match: 'DELETE FROM anggota', changes: 4 }],
      });
      const resDeleted = await systemResetPost(
        makePostContext('https://example.com/api/system/reset', {
          action: 'reset_all_members',
          confirmation_phrase: 'RESET ANGGOTA',
        }, dbDeleted)
      );
      expect(resDeleted.status).toBe(200);
      expect(countSyncBumps(dbDeleted.executedQueries, 'anggota')).toBe(1);
    });
  });
});
