import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  ALLOWED_SYNC_TABLES,
  bumpSyncVersion,
  bumpSyncVersionStmt,
  isAllowedSyncTable,
  parseSyncTablesParam,
  type SyncMasterTable,
} from './syncVersion';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

function makeMockDb(options?: { rejectRun?: boolean; throwPrepare?: boolean }) {
  const executed: RecordedStatement[] = [];
  let runCalls = 0;

  const db = {
    prepare(sql: string) {
      if (options?.throwPrepare) {
        throw new Error('no such table: sync_versions');
      }
      return {
        bind(...bindings: unknown[]) {
          const stmt = {
            sql,
            bindings,
            async run() {
              runCalls += 1;
              executed.push({ sql, bindings });
              if (options?.rejectRun) {
                throw new Error('D1_ERROR: no such table: sync_versions');
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
          return stmt;
        },
      };
    },
    executed,
    getRunCalls: () => runCalls,
  };

  return db;
}

describe('functions/lib/syncVersion', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes the 11 allowed sync tables (5 master + 3 engines + purchases + purchase_returns + suppliers) and validates them strictly', () => {
    expect(ALLOWED_SYNC_TABLES).toEqual([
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

    expect(isAllowedSyncTable('anggota')).toBe(true);
    expect(isAllowedSyncTable('deposit_types')).toBe(true);
    expect(isAllowedSyncTable('loan_types')).toBe(true);
    expect(isAllowedSyncTable('products')).toBe(true);
    expect(isAllowedSyncTable('savings_rate_tiers')).toBe(true);
    expect(isAllowedSyncTable('active_loans')).toBe(true);
    expect(isAllowedSyncTable('member_deposits')).toBe(true);
    expect(isAllowedSyncTable('flexible_credits')).toBe(true);
    expect(isAllowedSyncTable('purchases')).toBe(true);
    expect(isAllowedSyncTable('purchase_returns')).toBe(true);
    expect(isAllowedSyncTable('suppliers')).toBe(true);

    expect(isAllowedSyncTable('savings_rate_tier')).toBe(false);
    expect(isAllowedSyncTable('users')).toBe(false);
    expect(isAllowedSyncTable('anggota ')).toBe(false);
    expect(isAllowedSyncTable('products ')).toBe(false);
    expect(isAllowedSyncTable('purchases ')).toBe(false);
    expect(isAllowedSyncTable('')).toBe(false);
    expect(isAllowedSyncTable('toString')).toBe(false);
  });

  it('parseSyncTablesParam defaults to all tables when null or blank', () => {
    const allTables = [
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
    ];
    expect(parseSyncTablesParam(null)).toEqual({
      tables: allTables,
      hadExplicitInput: false,
    });
    expect(parseSyncTablesParam('')).toEqual({
      tables: allTables,
      hadExplicitInput: false,
    });
    expect(parseSyncTablesParam('   ')).toEqual({
      tables: allTables,
      hadExplicitInput: false,
    });
  });

  it('parseSyncTablesParam trims, filters unknown tables, and deduplicates preserving order', () => {
    expect(
      parseSyncTablesParam(' loan_types , users , deposit_types , loan_types , anggota ')
    ).toEqual({
      tables: ['loan_types', 'deposit_types', 'anggota'],
      hadExplicitInput: true,
    });

    expect(parseSyncTablesParam('users,loans')).toEqual({
      tables: [],
      hadExplicitInput: true,
    });

    expect(parseSyncTablesParam(', ,')).toEqual({
      tables: [],
      hadExplicitInput: true,
    });

    expect(parseSyncTablesParam('anggota,products')).toEqual({
      tables: ['anggota', 'products'],
      hadExplicitInput: true,
    });

    expect(parseSyncTablesParam('savings_rate_tiers')).toEqual({
      tables: ['savings_rate_tiers'],
      hadExplicitInput: true,
    });
  });

  it('bumpSyncVersionStmt supports products and savings_rate_tiers alongside existing master tables', async () => {
    const db = makeMockDb();
    const productsStmt = bumpSyncVersionStmt(db as unknown as D1Database, 'products');
    const tiersStmt = bumpSyncVersionStmt(db as unknown as D1Database, 'savings_rate_tiers');

    await productsStmt.run();
    await tiersStmt.run();

    expect(db.executed).toHaveLength(2);
    expect(db.executed[0]?.sql).toContain('INSERT INTO sync_versions');
    expect(db.executed[0]?.sql).toContain('ON CONFLICT(table_name) DO UPDATE SET');
    expect(db.executed[0]?.bindings).toEqual(['products']);
    expect(db.executed[1]?.sql).toContain('INSERT INTO sync_versions');
    expect(db.executed[1]?.sql).toContain('ON CONFLICT(table_name) DO UPDATE SET');
    expect(db.executed[1]?.bindings).toEqual(['savings_rate_tiers']);
  });

  it('bumpSyncVersionStmt uses ON CONFLICT(table_name) DO UPDATE without INSERT OR REPLACE or audit_logs', async () => {
    const db = makeMockDb();
    const stmt = bumpSyncVersionStmt(db as unknown as D1Database, 'deposit_types');

    await stmt.run();

    expect(db.executed).toHaveLength(1);
    const [{ sql, bindings }] = db.executed;
    expect(sql).toContain('INSERT INTO sync_versions');
    expect(sql).toContain('ON CONFLICT(table_name) DO UPDATE SET');
    expect(sql).toContain('version = sync_versions.version + 1');
    expect(sql).toContain("updated_at = datetime('now')");
    expect(sql).not.toContain('INSERT OR REPLACE');
    expect(sql).not.toContain('audit_logs');
    expect(bindings).toEqual(['deposit_types']);
  });

  it('bumpSyncVersionStmt rejects non-whitelisted tables at runtime', () => {
    const db = makeMockDb();
    expect(() =>
      bumpSyncVersionStmt(db as unknown as D1Database, 'users' as SyncMasterTable)
    ).toThrow();
  });

  it('bumpSyncVersion executes .run() once and handles rejections without throwing', async () => {
    const okDb = makeMockDb();
    await expect(
      bumpSyncVersion(okDb as unknown as D1Database, 'anggota')
    ).resolves.toBeUndefined();
    expect(okDb.getRunCalls()).toBe(1);
    expect(okDb.executed[0]?.bindings).toEqual(['anggota']);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failingRunDb = makeMockDb({ rejectRun: true });
    await expect(
      bumpSyncVersion(failingRunDb as unknown as D1Database, 'loan_types')
    ).resolves.toBeUndefined();
    expect(failingRunDb.getRunCalls()).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const throwingPrepareDb = makeMockDb({ throwPrepare: true });
    await expect(
      bumpSyncVersion(throwingPrepareDb as unknown as D1Database, 'anggota')
    ).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
