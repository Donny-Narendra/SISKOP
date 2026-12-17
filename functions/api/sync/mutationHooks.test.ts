import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as depositTypesBulkImportPost } from '../deposit-types/bulk-import';
import { onRequestPost as loanTypesBulkImportPost } from '../loan-types/bulk-import';
import {
  onRequestPost as depositTypesPost,
  onRequestPut as depositTypesPut,
  onRequestDelete as depositTypesDelete,
} from '../deposits/types';
import { onRequestPost as depositsImportPost } from '../deposits/import';
import { onRequestPost as membersMigratePost } from '../members/migrate';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MockDbOptions {
  existingDepositCodes?: string[];
  existingLoanCodes?: string[];
  depositTypeRow?: Record<string, unknown> | null;
  depositTypeByCode?: Record<string, unknown> | null;
  depositTxCount?: number;
  activeBalanceCount?: number;
  membersList?: Array<{ id: string; nrp: string; nama?: string; satker?: string | null }>;
  depositTypesList?: Array<{ id: string; code: string; name: string; usage_mode?: string | null }>;
  loanTypesList?: Array<{ id: string; code: string; name: string; is_active: number }>;
  memberDepositsList?: Array<Record<string, unknown>>;
  upsertChanges?: number;
  seedDepositChanges?: number;
  seedLoanChanges?: number;
  memberUpsertChanges?: number;
  memberDepositChanges?: number;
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

  const createStatement = (sql: string, bindings: unknown[]) => {
    const stmt = {
      sql,
      bindings,
      async all<T = unknown>() {
        executedSql.push({ sql, bindings });
        if (sql.includes('FROM deposit_types') && sql.includes('UPPER(code) IN')) {
          const rows = (options.existingDepositCodes ?? []).map((code) => ({ code }));
          return { results: rows as unknown as T[], success: true };
        }
        if (sql.includes('FROM loan_types') && sql.includes('UPPER(code) IN')) {
          const rows = (options.existingLoanCodes ?? []).map((code) => ({ code }));
          return { results: rows as unknown as T[], success: true };
        }
        if (
          sql.includes('SELECT id, nrp, nama, satker FROM anggota') ||
          sql.includes('SELECT id, nrp, nama FROM anggota') ||
          sql.includes('SELECT id, nrp FROM anggota')
        ) {
          return { results: (options.membersList ?? []) as unknown as T[], success: true };
        }
        if (
          sql.includes('SELECT id, code, name, usage_mode FROM deposit_types') ||
          sql.includes('SELECT id, code, name FROM deposit_types')
        ) {
          return { results: (options.depositTypesList ?? []) as unknown as T[], success: true };
        }
        if (sql.includes('FROM member_deposits')) {
          return { results: (options.memberDepositsList ?? []) as unknown as T[], success: true };
        }
        if (sql.includes('FROM loan_types')) {
          return { results: (options.loanTypesList ?? []) as unknown as T[], success: true };
        }
        return { results: [] as T[], success: true };
      },
      async first<T = unknown>() {
        executedSql.push({ sql, bindings });
        if (sql.includes('FROM deposit_types')) {
          if (sql.includes('UPPER(code)')) {
            return (options.depositTypeByCode ?? null) as T;
          }
          return (options.depositTypeRow ?? null) as T;
        }
        if (sql.includes('FROM deposit_transactions')) {
          return { cnt: options.depositTxCount ?? 0 } as T;
        }
        if (sql.includes('FROM member_deposits')) {
          return { cnt: options.activeBalanceCount ?? 0 } as T;
        }
        return null as T;
      },
      async run() {
        executedSql.push({ sql, bindings });
        return { success: true, meta: { changes: 1 } };
      },
    };
    return stmt;
  };

  const db = {
    prepare(sql: string) {
      const base = createStatement(sql, []);
      return {
        bind(...bindings: unknown[]) {
          return createStatement(sql, bindings);
        },
        all: base.all,
        first: base.first,
        run: base.run,
      };
    },
    async batch(statements: Array<ReturnType<typeof createStatement>>) {
      const batchEntries = statements.map((s) => ({ sql: s.sql, bindings: s.bindings }));
      batchCalls.push(batchEntries);
      return statements.map((s) => {
        executedSql.push({ sql: s.sql, bindings: s.bindings });
        if (s.sql.includes('INSERT OR IGNORE INTO deposit_types')) {
          return { success: true, meta: { changes: options.seedDepositChanges ?? 1 } };
        }
        if (s.sql.includes('INSERT OR IGNORE INTO loan_types')) {
          return { success: true, meta: { changes: options.seedLoanChanges ?? 1 } };
        }
        if (s.sql.includes('INSERT INTO anggota')) {
          const changes = options.memberUpsertChanges ?? options.upsertChanges ?? 1;
          return { success: true, meta: { changes } };
        }
        if (
          s.sql.includes('INSERT OR IGNORE INTO member_deposits') ||
          s.sql.includes('UPDATE member_deposits')
        ) {
          return { success: true, meta: { changes: options.memberDepositChanges ?? 1 } };
        }
        if (s.sql.includes('INSERT INTO loans') || s.sql.includes('DELETE FROM loans')) {
          return { success: true, meta: { changes: options.memberDepositChanges ?? 1 } };
        }
        if (
          s.sql.includes('INSERT INTO deposit_types') ||
          s.sql.includes('INSERT INTO loan_types')
        ) {
          return { success: true, meta: { changes: options.upsertChanges ?? 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      });
    },
    executedSql,
    batchCalls,
    getSyncBumps() {
      return executedSql.filter((q) => q.sql.includes('INSERT INTO sync_versions'));
    },
    getAuditLogWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getDepositTransactionWrites() {
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        return (
          lower.includes('deposit_transactions') &&
          (lower.includes('insert') || lower.includes('update') || lower.includes('delete'))
        );
      });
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
    functionPath: '/api/test',
  };
}

describe('Phase 111.3 backend sync_versions mutation hooks', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('functions/api/deposit-types/bulk-import.ts', () => {
    it('does not bump sync_versions when all rows are unchanged (imported + updated === 0)', async () => {
      const db = makeMockDb({ existingDepositCodes: ['SP', 'SW'], upsertChanges: 0 });
      const res = await depositTypesBulkImportPost(
        makeContext('https://example.com/api/deposit-types/bulk-import', 'POST', db, {
          items: [
            { code: 'SP', name: 'Simpanan Pokok', frequency_type: 'one_time', default_amount: 100000 },
            { code: 'SW', name: 'Simpanan Wajib', frequency_type: 'monthly', default_amount: 50000 },
          ],
        })
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { imported: number; updated: number; skipped: number };
      expect(body).toMatchObject({ imported: 0, updated: 0, skipped: 2 });
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('bumps deposit_types exactly once after the chunk loop when imported + updated > 0', async () => {
      const items = Array.from({ length: 65 }, (_, i) => ({
        code: `DT_${i + 1}`,
        name: `Simpanan ${i + 1}`,
        frequency_type: 'monthly',
        default_amount: 10000,
      }));
      const db = makeMockDb({ existingDepositCodes: ['DT_1'], upsertChanges: 1 });

      const res = await depositTypesBulkImportPost(
        makeContext('https://example.com/api/deposit-types/bulk-import', 'POST', db, { items })
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { imported: number; updated: number; total: number };
      expect(body.total).toBe(65);
      expect(body.imported + body.updated).toBe(65);
      expect(db.batchCalls).toHaveLength(2);

      const syncBumps = db.getSyncBumps();
      expect(syncBumps).toHaveLength(1);
      expect(syncBumps[0]?.bindings).toEqual(['deposit_types']);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });
  });

  describe('functions/api/loan-types/bulk-import.ts', () => {
    it('does not bump sync_versions when all rows are unchanged (imported + updated === 0)', async () => {
      const db = makeMockDb({ existingLoanCodes: ['REG', 'BNS'], upsertChanges: 0 });
      const res = await loanTypesBulkImportPost(
        makeContext('https://example.com/api/loan-types/bulk-import', 'POST', db, {
          items: [
            { code: 'REG', name: 'Reguler', max_duration_months: 24 },
            { code: 'BNS', name: 'Barang', financing_scheme: 'GOODS_MARKUP', max_duration_months: 12 },
          ],
        })
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { imported: number; updated: number; skipped: number };
      expect(body).toMatchObject({ imported: 0, updated: 0, skipped: 2 });
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('bumps loan_types exactly once after the chunk loop when imported + updated > 0', async () => {
      const items = Array.from({ length: 65 }, (_, i) => ({
        code: `LT_${i + 1}`,
        name: `Pinjaman ${i + 1}`,
        max_duration_months: 12,
      }));
      const db = makeMockDb({ existingLoanCodes: ['LT_1'], upsertChanges: 1 });

      const res = await loanTypesBulkImportPost(
        makeContext('https://example.com/api/loan-types/bulk-import', 'POST', db, { items })
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { imported: number; updated: number; total: number };
      expect(body.total).toBe(65);
      expect(body.imported + body.updated).toBe(65);
      expect(db.batchCalls).toHaveLength(2);

      const syncBumps = db.getSyncBumps();
      expect(syncBumps).toHaveLength(1);
      expect(syncBumps[0]?.bindings).toEqual(['loan_types']);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });
  });

  describe('functions/api/deposits/types.ts', () => {
    const sampleDepositType = {
      id: 'dt-1',
      code: 'SUKARELA',
      name: 'Simpanan Sukarela',
      frequency_type: 'voluntary',
      default_amount: 50000,
      can_be_withdrawn: 1,
      is_active: 1,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };

    it('does not bump sync_versions on POST when alreadyExists is true', async () => {
      const db = makeMockDb({ depositTypeByCode: sampleDepositType });
      const res = await depositTypesPost(
        makeContext('https://example.com/api/deposits/types', 'POST', db, {
          code: 'SUKARELA',
          name: 'Simpanan Sukarela',
          frequency_type: 'voluntary',
        })
      );

      expect(res.status).toBe(200);
      const body = (await res.json()) as { alreadyExists: boolean };
      expect(body.alreadyExists).toBe(true);
      expect(db.getSyncBumps()).toHaveLength(0);
    });

    it('bumps deposit_types once on POST insert and PUT update', async () => {
      const postDb = makeMockDb({ depositTypeByCode: null, depositTypeRow: sampleDepositType });
      const postRes = await depositTypesPost(
        makeContext('https://example.com/api/deposits/types', 'POST', postDb, {
          code: 'SUKARELA',
          name: 'Simpanan Sukarela',
          frequency_type: 'voluntary',
        })
      );

      expect(postRes.status).toBe(201);
      expect(postDb.getSyncBumps()).toHaveLength(1);
      expect(postDb.getSyncBumps()[0]?.bindings).toEqual(['deposit_types']);

      const putDb = makeMockDb({ depositTypeRow: sampleDepositType });
      const putRes = await depositTypesPut(
        makeContext('https://example.com/api/deposits/types', 'PUT', putDb, {
          id: 'dt-1',
          name: 'Simpanan Sukarela Baru',
        })
      );

      expect(putRes.status).toBe(200);
      expect(putDb.getSyncBumps()).toHaveLength(1);
      expect(putDb.getSyncBumps()[0]?.bindings).toEqual(['deposit_types']);
    });

    it('includes sync_versions bump for deposit_types in the atomic DELETE batch and skips on 409 conflict', async () => {
      const deleteDb = makeMockDb({
        depositTypeRow: sampleDepositType,
        depositTxCount: 0,
        activeBalanceCount: 0,
      });
      const res = await depositTypesDelete(
        makeContext('https://example.com/api/deposits/types?id=dt-1', 'DELETE', deleteDb)
      );

      expect(res.status).toBe(200);
      expect(deleteDb.batchCalls).toHaveLength(1);
      expect(deleteDb.batchCalls[0]).toHaveLength(3);
      expect(deleteDb.batchCalls[0][2]?.sql).toContain('INSERT INTO sync_versions');
      expect(deleteDb.batchCalls[0][2]?.bindings).toEqual(['deposit_types']);

      const conflictDb = makeMockDb({
        depositTypeRow: sampleDepositType,
        depositTxCount: 2,
        activeBalanceCount: 0,
      });
      const conflictRes = await depositTypesDelete(
        makeContext('https://example.com/api/deposits/types?id=dt-1', 'DELETE', conflictDb)
      );

      expect(conflictRes.status).toBe(409);
      expect(conflictDb.batchCalls).toHaveLength(0);
      expect(conflictDb.getSyncBumps()).toHaveLength(0);
    });
  });

  describe('functions/api/deposits/import.ts', () => {
    it('bumps deposit_types and member_deposits when opening_balance_sync auto-seeds types and updates member_deposits with 0 audit_logs and 0 deposit_transactions writes', async () => {
      const seededDb = makeMockDb({
        membersList: [{ id: 'm-1', nrp: '1001', nama: 'Budi', satker: 'POLRES' }],
        depositTypesList: [],
        seedDepositChanges: 1,
        memberDepositChanges: 1,
      });
      const seededRes = await depositsImportPost(
        makeContext('https://example.com/api/deposits/import', 'POST', seededDb, {
          mode: 'opening_balance_sync',
          effective_date: '2026-01-01',
          rows: [{ nrp: '1001', nama: 'Budi', jumlah_simpanan_pokok: 100000 }],
        })
      );

      expect(seededRes.status).toBe(200);
      expect(seededDb.getSyncBumps().map((q) => q.bindings[0])).toEqual([
        'deposit_types',
        'member_deposits',
      ]);
      expect(seededDb.getAuditLogWrites()).toHaveLength(0);
      expect(seededDb.getDepositTransactionWrites()).toHaveLength(0);

      const existingTypesDb = makeMockDb({
        membersList: [{ id: 'm-1', nrp: '1001', nama: 'Budi', satker: 'POLRES' }],
        depositTypesList: [
          { id: 'dt-sp', code: 'SP', name: 'Simpanan Pokok', usage_mode: 'TIDAK_DITARIK' },
          { id: 'dt-sw', code: 'SW', name: 'Simpanan Wajib', usage_mode: 'TIDAK_DITARIK' },
          { id: 'dt-sb', code: 'SB', name: 'Simpanan Belanja', usage_mode: 'KHUSUS_BELANJA_POS' },
          { id: 'dt-sl', code: 'SL', name: 'Simpanan Lebaran', usage_mode: 'PENCAIRAN_MASSAL' },
        ],
        memberDepositsList: [],
        seedDepositChanges: 0,
        memberDepositChanges: 1,
      });
      const existingTypesRes = await depositsImportPost(
        makeContext('https://example.com/api/deposits/import', 'POST', existingTypesDb, {
          mode: 'opening_balance_sync',
          effective_date: '2026-01-01',
          rows: [{ nrp: '1001', nama: 'Budi', jumlah_simpanan_pokok: 100000 }],
        })
      );

      expect(existingTypesRes.status).toBe(200);
      expect(existingTypesDb.getSyncBumps().map((q) => q.bindings[0])).toEqual(['member_deposits']);
      expect(existingTypesDb.getAuditLogWrites()).toHaveLength(0);
      expect(existingTypesDb.getDepositTransactionWrites()).toHaveLength(0);

      const unchangedDb = makeMockDb({
        membersList: [{ id: 'm-1', nrp: '1001', nama: 'Budi', satker: 'POLRES' }],
        depositTypesList: [],
        seedDepositChanges: 0,
        memberDepositChanges: 0,
      });
      const unchangedRes = await depositsImportPost(
        makeContext('https://example.com/api/deposits/import', 'POST', unchangedDb, {
          mode: 'opening_balance_sync',
          effective_date: '2026-01-01',
          rows: [{ nrp: '1001', nama: 'Budi', jumlah_simpanan_pokok: 100000 }],
        })
      );

      expect(unchangedRes.status).toBe(200);
      expect(unchangedDb.getSyncBumps()).toHaveLength(0);
      expect(unchangedDb.getAuditLogWrites()).toHaveLength(0);
      expect(unchangedDb.getDepositTransactionWrites()).toHaveLength(0);
    });
  });

  describe('functions/api/members/migrate.ts', () => {
    it('fast path: skips sync_versions bump when memberUpsertChanges === 0', async () => {
      const db = makeMockDb({ memberUpsertChanges: 0 });
      const res = await membersMigratePost(
        makeContext('https://example.com/api/members/migrate', 'POST', db, {
          rows: [
            { nrp: '1001', nama: 'Anggota Satu', satker: 'POLRES' },
            { nrp: '1002', nama: 'Anggota Dua', satker: 'POLRES' },
          ],
        })
      );

      expect(res.status).toBe(200);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('fast path: bumps anggota exactly once (even across chunks) and never bumps deposit_types/loan_types', async () => {
      const rows = Array.from({ length: 65 }, (_, i) => ({
        nrp: `NRP-${i + 1}`,
        nama: `Anggota ${i + 1}`,
        satker: 'POLRES',
      }));
      const db = makeMockDb({ memberUpsertChanges: 1 });
      const res = await membersMigratePost(
        makeContext('https://example.com/api/members/migrate', 'POST', db, { rows })
      );

      expect(res.status).toBe(200);
      expect(db.batchCalls).toHaveLength(2);
      const syncBumps = db.getSyncBumps();
      expect(syncBumps).toHaveLength(1);
      expect(syncBumps[0]?.bindings).toEqual(['anggota']);
      expect(db.getAuditLogWrites()).toHaveLength(0);
    });

    it('full path: bumps deposit_types, loan_types, anggota, member_deposits, and active_loans once each when newly seeded and updated', async () => {
      const db = makeMockDb({
        membersList: [],
        depositTypesList: [],
        loanTypesList: [],
        seedDepositChanges: 1,
        seedLoanChanges: 1,
        memberUpsertChanges: 1,
        memberDepositChanges: 1,
      });

      const res = await membersMigratePost(
        makeContext('https://example.com/api/members/migrate', 'POST', db, {
          rows: [
            {
              nrp: '2001',
              nama: 'Migrasi Penuh',
              jumlah_simpanan_pokok: 100000,
              jumlah_simpanan_wajib: 50000,
              jumlah_pinjaman: 1200000,
              tenor: 12,
              sisa_pinjaman: 600000,
            },
          ],
        })
      );

      expect(res.status).toBe(200);
      const bumpedTables = db.getSyncBumps().map((q) => q.bindings[0]);
      expect(bumpedTables).toEqual([
        'deposit_types',
        'loan_types',
        'anggota',
        'member_deposits',
        'active_loans',
      ]);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getDepositTransactionWrites()).toHaveLength(0);
    });

    it('full path: skips all sync bumps when seed, member, deposit, and loan statements yield 0 changes', async () => {
      const db = makeMockDb({
        membersList: [{ id: 'm-1', nrp: '2001' }],
        depositTypesList: [],
        loanTypesList: [],
        seedDepositChanges: 0,
        seedLoanChanges: 0,
        memberUpsertChanges: 0,
        memberDepositChanges: 0,
      });

      const res = await membersMigratePost(
        makeContext('https://example.com/api/members/migrate', 'POST', db, {
          rows: [
            {
              nrp: '2001',
              nama: 'Migrasi Sama',
              jumlah_simpanan_pokok: 100000,
              jumlah_pinjaman: 1200000,
              tenor: 12,
              sisa_pinjaman: 600000,
            },
          ],
        })
      );

      expect(res.status).toBe(200);
      expect(db.getSyncBumps()).toHaveLength(0);
      expect(db.getAuditLogWrites()).toHaveLength(0);
      expect(db.getDepositTransactionWrites()).toHaveLength(0);
    });
  });
});
