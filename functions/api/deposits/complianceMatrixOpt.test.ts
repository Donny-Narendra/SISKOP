import { describe, expect, it } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet as depositsGet } from './index';
import {
  onRequestDelete as transactionsDelete,
  onRequestPost as transactionsPost,
} from './transactions';
import { onRequestPost as importPost } from './import';

const ADMIN_USER: AuthUser = {
  id: 'admin-1',
  email: 'admin@koperasi.local',
  full_name: 'Admin Koperasi',
  role: 'admin',
  is_active: true,
  can_access_pos: true,
  can_access_opname: true,
  opname_only: false,
  restrictions: [],
};

function makeContext(
  db: D1Database,
  url: string,
  method = 'GET',
  body?: unknown
): Parameters<AppPagesFunction>[0] {
  const init: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return {
    request: new Request(url, init),
    env: { DB: db } as any,
    params: {},
    data: { user: ADMIN_USER },
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response('ok'),
    functionPath: '/api/deposits',
  } as unknown as Parameters<AppPagesFunction>[0];
}

describe('Compliance Matrix Wave 1 Backend Optimizations', () => {
  it('GET /api/deposits?view=accounts&member_id=...&realtime=1 executes 0 deposit_transactions queries and sets Cache-Control: no-store', async () => {
    const executedSql: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        const stmt = {
          bind(..._args: unknown[]) {
            return stmt;
          },
          async all() {
            return {
              results: [
                {
                  id: 'md-1',
                  member_id: 'm-1',
                  deposit_type_id: 'dt-sw',
                  md_deposit_type_code: 'WAJIB',
                  balance: 150000,
                  total_in_all_time: 150000,
                  total_out_all_time: 0,
                  last_paid_period: '2026-04',
                  custom_monthly_rate: null,
                  status: 'ACTIVE',
                  monthly_summary_json: '{"2026-04":{"in":150000,"out":0,"end_bal":150000,"paid":true}}',
                  yearly_summary_json: '{"2026":{"in":150000,"out":0,"end_bal":150000}}',
                  is_terminated: 0,
                  created_at: '2026-01-01T00:00:00Z',
                  updated_at: '2026-04-01T00:00:00Z',
                  deposit_type_code: 'WAJIB',
                  deposit_type_name: 'Simpanan Wajib',
                  frequency_type: 'monthly',
                  default_amount: 150000,
                  can_be_withdrawn: 0,
                  usage_mode: 'TIDAK_DITARIK',
                  member_nrp: '10001',
                  member_nama: 'Budi',
                  member_satker: 'STAF',
                  member_status: 'ACTIVE',
                },
              ],
            };
          },
          async first() {
            return null;
          },
          async run() {
            return { success: true, meta: { changes: 0 } };
          },
        };
        return stmt;
      },
      async batch(stmts: any[]) {
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const res = await depositsGet(
      makeContext(mockDb, 'https://siskop.local/api/deposits?view=accounts&member_id=m-1&realtime=1')
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(executedSql.length).toBe(1);
    expect(executedSql.some((s) => s.toLowerCase().includes('deposit_transactions'))).toBe(false);
    expect(executedSql[0]).toContain('md.member_id = ?');

    const json = (await res.json()) as { accounts?: any[] };
    expect(json.accounts).toHaveLength(1);
    expect(json.accounts?.[0]?.id).toBe('md-1');
  });

  it('GET /api/deposits?view=accounts&scope=active uses SARGable md.status and md.is_terminated predicate without COALESCE', async () => {
    const executedSql: string[] = [];
    const mockDb = {
      prepare(sql: string) {
        executedSql.push(sql);
        const stmt = {
          bind(..._args: unknown[]) {
            return stmt;
          },
          async all() {
            return { results: [] };
          },
        };
        return stmt;
      },
    } as unknown as D1Database;

    const res = await depositsGet(
      makeContext(mockDb, 'https://siskop.local/api/deposits?view=accounts&scope=active')
    );

    expect(res.status).toBe(200);
    expect(executedSql).toHaveLength(1);
    expect(executedSql[0]).toContain("md.status = 'ACTIVE' AND md.is_terminated = 0");
    expect(executedSql[0]).not.toContain('COALESCE(md.status');
    expect(executedSql[0]).not.toContain('COALESCE(md.is_terminated');
  });

  it('POST and DELETE Mode A on /api/deposits/transactions return updated_deposits and sync_version for in-place cache patch', async () => {
    let syncVersion = 7;
    const accountState = {
      id: 'md-1',
      member_id: 'm-1',
      deposit_type_id: 'dt-sw',
      md_deposit_type_code: 'WAJIB',
      balance: 100000,
      total_in_all_time: 100000,
      total_out_all_time: 0,
      last_paid_period: '2026-03',
      custom_monthly_rate: null,
      status: 'ACTIVE',
      is_terminated: 0,
      monthly_summary_json: JSON.stringify({
        '2026-03': { in: 100000, out: 0, end_bal: 100000, paid: true, refs: ['KS2603-0001'] },
      }),
      yearly_summary_json: JSON.stringify({
        '2026': { in: 100000, out: 0, end_bal: 100000 },
      }),
      deposit_type_code: 'WAJIB',
      deposit_type_name: 'Simpanan Wajib',
      dt_usage_mode: 'TIDAK_DITARIK',
      frequency_type: 'monthly',
      default_amount: 100000,
      can_be_withdrawn: 0,
      usage_mode: 'TIDAK_DITARIK',
      member_nrp: '10001',
      member_nama: 'Budi',
      member_satker: 'STAF',
      member_status: 'aktif',
      member_membership_status: 'ACTIVE',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-03-01T00:00:00Z',
    };

    const mockDb = {
      prepare(sql: string) {
        let bindings: unknown[] = [];
        const stmt = {
          sql,
          bind(...args: unknown[]) {
            bindings = args;
            return stmt;
          },
          async all() {
            if (sql.includes('FROM member_deposits md') && sql.includes('WHERE md.id IN')) {
              return { results: [{ ...accountState }] };
            }
            return { results: [] };
          },
          async first() {
            if (sql.includes('FROM member_deposits md') && sql.includes('WHERE md.id = ?')) {
              return { ...accountState };
            }
            if (sql.includes("FROM sync_versions WHERE table_name = 'member_deposits'")) {
              return { version: syncVersion };
            }
            return null;
          },
          async run() {
            if (sql.includes('INSERT INTO sync_versions')) {
              syncVersion += 1;
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch(stmts: any[]) {
        for (const s of stmts) {
          if (typeof s?.sql === 'string' && s.sql.includes('INSERT INTO sync_versions')) {
            syncVersion += 1;
          }
        }
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const postRes = await transactionsPost(
      makeContext(mockDb, 'https://siskop.local/api/deposits/transactions', 'POST', {
        member_deposit_id: 'md-1',
        amount: 100000,
        transaction_type: 'deposit',
        period_year: 2026,
        period_month: 4,
        reference_no: 'KS2604-0001',
        record_cash_flow: false,
      })
    );
    expect(postRes.status).toBe(201);
    const postJson = (await postRes.json()) as {
      updated_deposits?: any[];
      sync_version?: number;
    };
    expect(Array.isArray(postJson.updated_deposits)).toBe(true);
    expect(postJson.updated_deposits?.[0]?.id).toBe('md-1');
    expect(postJson.sync_version).toBe(8);

    const delRes = await transactionsDelete(
      makeContext(mockDb, 'https://siskop.local/api/deposits/transactions', 'DELETE', {
        action: 'cancel_pembayaran',
        member_deposit_id: 'md-1',
        for_year: 2026,
        for_month: 3,
        notes: 'Salah input bulan',
      })
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      updated_deposits?: any[];
      sync_version?: number;
    };
    expect(Array.isArray(delJson.updated_deposits)).toBe(true);
    expect(delJson.updated_deposits?.[0]?.id).toBe('md-1');
    expect(delJson.sync_version).toBe(9);
  });

  it('POST /api/deposits/import bumps sync_versions(member_deposits) exactly once per import', async () => {
    let memberDepositsSyncBumps = 0;

    const mockDb = {
      prepare(sql: string) {
        let bindings: unknown[] = [];
        const stmt = {
          sql,
          bindings,
          bind(...args: unknown[]) {
            bindings = args;
            stmt.bindings = args;
            return stmt;
          },
          async all() {
            if (sql.includes('FROM deposit_types')) {
              return {
                results: [
                  {
                    id: 'dt-sw',
                    code: 'WAJIB',
                    name: 'Simpanan Wajib',
                    usage_mode: 'TIDAK_DITARIK',
                  },
                ],
              };
            }
            if (sql.includes('FROM anggota')) {
              return {
                results: [
                  {
                    id: 'm-1',
                    nrp: '10001',
                    nama: 'Budi',
                    satker: 'STAF',
                  },
                ],
              };
            }
            if (sql.includes('FROM member_deposits')) {
              return {
                results: [
                  {
                    id: 'md-1',
                    member_id: 'm-1',
                    deposit_type_id: 'dt-sw',
                    deposit_type_code: 'WAJIB',
                    balance: 0,
                    total_in_all_time: 0,
                    total_out_all_time: 0,
                    last_paid_period: null,
                    custom_monthly_rate: null,
                    status: 'ACTIVE',
                    is_terminated: 0,
                    monthly_summary_json: '{}',
                    yearly_summary_json: '{}',
                  },
                ],
              };
            }
            return { results: [] };
          },
          async first() {
            return null;
          },
          async run() {
            if (
              sql.includes('INSERT INTO sync_versions') &&
              (sql.includes('member_deposits') || bindings.includes('member_deposits'))
            ) {
              memberDepositsSyncBumps += 1;
            }
            return { success: true, meta: { changes: 1 } };
          },
        };
        return stmt;
      },
      async batch(stmts: any[]) {
        for (const s of stmts) {
          if (
            typeof s?.sql === 'string' &&
            s.sql.includes('INSERT INTO sync_versions') &&
            (s.sql.includes('member_deposits') ||
              (Array.isArray(s.bindings) && s.bindings.includes('member_deposits')))
          ) {
            memberDepositsSyncBumps += 1;
          }
        }
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
      },
    } as unknown as D1Database;

    const res = await importPost(
      makeContext(mockDb, 'https://siskop.local/api/deposits/import', 'POST', {
        mode: 'potong_gaji',
        rows: [
          {
            nrp: '10001',
            deposit_type_code: 'WAJIB',
            amount: 100000,
            period_year: 2026,
            period_month: 5,
            record_cash_flow: false,
          },
        ],
      })
    );

    expect(res.status).toBe(200);
    expect(memberDepositsSyncBumps).toBe(1);
  });
});
