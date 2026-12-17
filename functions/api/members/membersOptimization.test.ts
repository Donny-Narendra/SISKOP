import { describe, expect, it, vi } from 'vitest';
import { onRequestPost as migratePost } from './migrate';
import { onRequestGet as membersGet, onRequestPost as membersPost } from './index';
import { onRequestPut as memberPut, onRequestDelete as memberDelete } from './[id]';
import { onRequestPost as batchPost } from './batch';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

function createMockDb(options?: {
  existingMember?: Record<string, unknown> | null;
  syncVersion?: number;
  batchChanges?: number;
}) {
  const executedQueries: RecordedQuery[] = [];
  const batchCalls: RecordedQuery[][] = [];
  const syncVersion = options?.syncVersion ?? 7;
  const batchChanges = options?.batchChanges ?? 1;

  const prepare = (sql: string) => {
    let bindings: unknown[] = [];
    const stmt = {
      sql,
      bindings,
      bind(...args: unknown[]) {
        bindings = args;
        stmt.bindings = args;
        return stmt;
      },
      async first<T>() {
        executedQueries.push({ sql, bindings });
        if (sql.includes('FROM sync_versions')) {
          return { version: syncVersion } as unknown as T;
        }
        if (sql.includes('SELECT id FROM anggota WHERE nrp = ?')) {
          return null as unknown as T;
        }
        if (sql.includes('SELECT * FROM anggota WHERE id = ?')) {
          return (options?.existingMember ?? null) as unknown as T;
        }
        return null as unknown as T;
      },
      async all<T>() {
        executedQueries.push({ sql, bindings });
        if (sql.includes('FROM deposit_types')) {
          return {
            results: [
              { id: 'dt-sp', code: 'SP', name: 'Simpanan Pokok' },
              { id: 'dt-sw', code: 'SW', name: 'Simpanan Wajib' },
              { id: 'dt-sb', code: 'SB', name: 'Simpanan Belanja' },
              { id: 'dt-sl', code: 'SL', name: 'Simpanan Lebaran' },
            ] as unknown as T[],
          };
        }
        if (sql.includes('FROM loan_types')) {
          return {
            results: [{ id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler', is_active: 1 }] as unknown as T[],
          };
        }
        return { results: [] as T[] };
      },
      async run() {
        executedQueries.push({ sql, bindings });
        return { success: true, meta: { changes: batchChanges } };
      },
    };
    return stmt;
  };

  const batch = vi.fn(async (stmts: Array<{ sql: string; bindings: unknown[] }>) => {
    const batchEntries = stmts.map((s) => ({ sql: s.sql, bindings: s.bindings }));
    batchCalls.push(batchEntries);
    executedQueries.push(...batchEntries);
    return stmts.map(() => ({ success: true, meta: { changes: batchChanges } }));
  });

  return {
    prepare,
    batch,
    executedQueries,
    batchCalls,
  } as unknown as D1Database & {
    executedQueries: RecordedQuery[];
    batchCalls: RecordedQuery[][];
    batch: ReturnType<typeof vi.fn>;
  };
}

function makeCtx(
  url: string,
  method: string,
  db: D1Database,
  body?: unknown,
  params: Record<string, string> = {}
) {
  const init: RequestInit = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return {
    request: new Request(url, init),
    env: { DB: db },
    params,
    data: {
      user: {
        id: 'admin-1',
        email: 'admin@koperasi.test',
        full_name: 'Admin',
        role: 'admin',
      },
    },
  } as any;
}

describe('Wave 1 Members Backend Optimizations', () => {
  it('migrate.ts writes 100% to 3-engine tables (member_deposits & loans) with ZERO legacy table writes/queries', async () => {
    const db = createMockDb({ batchChanges: 1 });

    const res = await migratePost(
      makeCtx('https://example.com/api/members/migrate', 'POST', db, {
        rows: [
          {
            nrp: '123456',
            nama: 'Budi Santoso',
            satker: 'pitu',
            tgl_awal_anggota: '2025-01-15',
            jumlah_simpanan_pokok: 100000,
            jumlah_simpanan_wajib: 500000,
            jumlah_pinjaman: 6000000,
            tgl_awal_pinjaman: '2025-02-01',
            tenor: 12,
            sisa_pinjaman: 4000000,
          },
        ],
      })
    );

    expect(res.status).toBe(200);

    const allSql = db.executedQueries.map((q) => q.sql).join('\n');
    expect(allSql).not.toMatch(/deposit_transactions/i);
    expect(allSql).not.toMatch(/loan_schedules/i);
    expect(allSql).not.toMatch(/loan_repayments/i);
    expect(allSql).not.toMatch(/audit_logs/i);

    expect(allSql).toMatch(/INSERT OR IGNORE INTO member_deposits/i);
    expect(allSql).toMatch(/monthly_summary_json/i);
    expect(allSql).toMatch(/INSERT INTO loans/i);
    expect(allSql).toMatch(/payment_history_json/i);

    const syncBumps = db.executedQueries
      .filter((q) => q.sql.includes('INSERT INTO sync_versions'))
      .map((q) => q.bindings[0]);
    expect(syncBumps).toContain('anggota');
    expect(syncBumps).toContain('member_deposits');
    expect(syncBumps).toContain('active_loans');
  });

  it('GET /api/members?satker=pitu uses SARGable satker = ? filter', async () => {
    const db = createMockDb();
    const res = await membersGet(
      makeCtx('https://example.com/api/members?satker=%20pitu%20', 'GET', db)
    );
    expect(res.status).toBe(200);
    const selectQuery = db.executedQueries.find((q) => q.sql.includes('FROM anggota'));
    expect(selectQuery?.sql).toContain('satker = ?');
    expect(selectQuery?.sql).not.toContain('UPPER(TRIM(satker))');
    expect(selectQuery?.bindings).toContain('PITU');
  });

  it('POST /api/members runs atomic DB.batch with sync_versions bump and returns sync_version', async () => {
    const db = createMockDb({
      existingMember: { id: 'm-new', nrp: '999001', nama: 'Anggota Baru', status: 'aktif', membership_status: 'ACTIVE' },
      syncVersion: 12,
    });
    const res = await membersPost(
      makeCtx('https://example.com/api/members', 'POST', db, {
        nrp: '999001',
        nama: 'Anggota Baru',
        satker: 'geneng',
      })
    );

    expect(res.status).toBe(201);
    const payload = (await res.json()) as { success: boolean; sync_version?: number };
    expect(payload.success).toBe(true);
    expect(payload.sync_version).toBe(12);
    expect(db.batch).toHaveBeenCalledTimes(1);
    const batchedSql = db.batchCalls[0].map((q) => q.sql).join('\n');
    expect(batchedSql).toMatch(/INSERT INTO anggota/i);
    expect(batchedSql).toMatch(/INSERT INTO sync_versions/i);
  });

  it('PUT /api/members/[id] skips UPDATE (0 writes) on identical payload and bumps atomically on change', async () => {
    const existing = {
      id: 'm-1',
      nomor_referensi: '0001',
      nrp: '111222',
      nama: 'Kopda Uji',
      satker: 'PITU',
      tanggal_lahir: '1990-01-01',
      status: 'aktif',
      membership_status: 'ACTIVE',
      tgl_awal_anggota: '2024-01-01',
      tgl_keluar_anggota: null,
      joined_at: '2024-01-01',
      suspended_at: null,
      suspension_reason: null,
      master_thp: 5000000,
      take_home_pay: 5000000,
      angsuran_lain_lain: 0,
      bank_account_number: '123456',
      bank_name: null,
      user_id: null,
      created_at: '2024-01-01',
      updated_at: '2024-01-01',
    };

    const dbNoop = createMockDb({ existingMember: existing, syncVersion: 5 });
    const noopRes = await memberPut(
      makeCtx(
        'https://example.com/api/members/m-1',
        'PUT',
        dbNoop,
        { nama: 'Kopda Uji', satker: 'pitu', master_thp: 5000000 },
        { id: 'm-1' }
      )
    );
    expect(noopRes.status).toBe(200);
    const noopBody = (await noopRes.json()) as { unchanged?: boolean; sync_version?: number };
    expect(noopBody.unchanged).toBe(true);
    expect(noopBody.sync_version).toBe(5);
    expect(dbNoop.batch).not.toHaveBeenCalled();
    expect(dbNoop.executedQueries.some((q) => q.sql.includes('UPDATE anggota'))).toBe(false);

    const dbChanged = createMockDb({ existingMember: existing, syncVersion: 6 });
    const changedRes = await memberPut(
      makeCtx(
        'https://example.com/api/members/m-1',
        'PUT',
        dbChanged,
        { nama: 'Kopda Uji Baru' },
        { id: 'm-1' }
      )
    );
    expect(changedRes.status).toBe(200);
    const changedBody = (await changedRes.json()) as { sync_version?: number };
    expect(changedBody.sync_version).toBe(6);
    expect(dbChanged.batch).toHaveBeenCalledTimes(1);
  });

  it('DELETE /api/members/[id] runs atomic DB.batch and returns deletedId + sync_version', async () => {
    const db = createMockDb({
      existingMember: { id: 'm-del', status: 'nonaktif', membership_status: 'RESIGNED' },
      syncVersion: 9,
    });
    const res = await memberDelete(
      makeCtx('https://example.com/api/members/m-del', 'DELETE', db, undefined, { id: 'm-del' })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deletedId?: string; sync_version?: number };
    expect(body.deletedId).toBe('m-del');
    expect(body.sync_version).toBe(9);
    expect(db.batch).toHaveBeenCalledTimes(1);
  });

  it('batch.ts update_lebaran_rate bumps savings_rate_tiers sync_version when updatedCount > 0', async () => {
    const db = createMockDb({ batchChanges: 1 });
    const res = await batchPost(
      makeCtx('https://example.com/api/members/batch', 'POST', db, {
        action: 'update_lebaran_rate',
        items: [
          {
            member_id: 'm-1',
            effective_year: 2026,
            effective_month: 4,
            monthly_rate: 250000,
          },
        ],
      })
    );
    expect(res.status).toBe(200);
    const syncBumps = db.executedQueries
      .filter((q) => q.sql.includes('INSERT INTO sync_versions'))
      .map((q) => q.bindings[0]);
    expect(syncBumps).toContain('savings_rate_tiers');
  });
});
