import { describe, expect, it } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import { onRequestGet as auditOrphanScanGet, type ConsistencyScanResult } from '../scan';
import { onRequestPost as auditOrphanSyncPost } from '../sync';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface LoanMockRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  loan_type_code: string | null;
  principal_amount: number;
  amount: number;
  tenor: number;
  agreed_tenor_months: number | null;
  monthly_target: number;
  planned_installment_amount: number;
  monthly_installment: number;
  last_installment_amount: number;
  first_due_period: string | null;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  sisa_pinjaman: number;
  next_unpaid_period: string | null;
  status: string;
  closed_at: string | null;
  closed_reason: string | null;
  payment_history_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
  transaction_date: string | null;
  disbursed_at: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string | null;
}

interface DepositMockRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string;
  is_terminated: number;
  monthly_summary_json: string;
  yearly_summary_json: string;
  created_at: string;
  updated_at: string | null;
}

interface FlexibleCreditMockRow {
  id: string;
  member_id: string;
  credit_type: string;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  status: string;
  closed_at: string | null;
  additions_json: string;
  installments_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
  created_at: string;
  updated_at: string | null;
}

function makeAuthUser(role: 'admin' | 'operator'): AuthUser {
  return {
    id: role === 'admin' ? 'admin-1' : 'op-1',
    email: `${role}@siskop.test`,
    full_name: role === 'admin' ? 'Admin Uji' : 'Operator Uji',
    role,
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function makeSyncContext(
  body: unknown,
  db: D1Database,
  user: AuthUser | null = makeAuthUser('admin')
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request('https://example.com/api/audit-orphan/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env: { DB: db, JWT_SECRET: 'test-secret' },
    params: {},
    data: { user },
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/audit-orphan/sync',
  } as unknown as Parameters<AppPagesFunction>[0];
}

function makeScanContext(
  url: string,
  db: D1Database,
  user: AuthUser | null = makeAuthUser('admin')
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, { method: 'GET' }),
    env: { DB: db, JWT_SECRET: 'test-secret' },
    params: {},
    data: { user },
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/audit-orphan/scan',
  } as unknown as Parameters<AppPagesFunction>[0];
}

interface CashFlowMockRow {
  id: string;
  direction: string;
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by?: string | null;
  created_at: string;
}

interface SaleMockRow {
  id: string;
  sale_number: string | null;
  member_id: string | null;
  shift_id?: string | null;
  notes?: string | null;
  paid_cash: number;
  total_amount: number;
  payment_scheme: string;
  sale_status: string;
  transaction_date: string;
  created_at: string;
}

function createStatefulSyncDb(seed?: {
  members?: Array<{ id: string; nrp: string; nama: string; status: string; membership_status: string }>;
  loans?: LoanMockRow[];
  memberDeposits?: DepositMockRow[];
  flexibleCredits?: FlexibleCreditMockRow[];
  cashFlows?: CashFlowMockRow[];
  sales?: SaleMockRow[];
  fiscalSummaries?: Array<{ fiscal_year: number; period_month: number; needs_recalc: number; updated_at: string }>;
}) {
  const members = [...(seed?.members ?? [])];
  const loans = [...(seed?.loans ?? [])];
  const memberDeposits = [...(seed?.memberDeposits ?? [])];
  const flexibleCredits = [...(seed?.flexibleCredits ?? [])];
  const cashFlows = [...(seed?.cashFlows ?? [])];
  const sales = [...(seed?.sales ?? [])];
  const fiscalSummaries = [...(seed?.fiscalSummaries ?? [])];
  const syncVersions = new Map<string, number>();
  const executedSql: RecordedQuery[] = [];

  const executeAll = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = loans.find((l) => l.id === id);
      return { results: found ? [{ ...found, lt_code: found.loan_type_code, loan_type_name: found.loan_type_code }] : [], success: true };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = memberDeposits.find((d) => d.id === id);
      return {
        results: found
          ? [
              {
                ...found,
                md_deposit_type_code: found.deposit_type_code,
                dt_code: found.deposit_type_code,
                dt_usage_mode: found.deposit_type_code === 'BELANJA' ? 'KHUSUS_BELANJA_POS' : 'TIDAK_DITARIK',
              },
            ]
          : [],
        success: true,
      };
    }

    if (norm.includes('FROM flexible_credits WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = flexibleCredits.find((fc) => fc.id === id);
      return { results: found ? [{ ...found }] : [], success: true };
    }

    if (norm.includes('FROM cash_flow WHERE id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: cashFlows.filter((cf) => idSet.has(cf.id)).map((cf) => ({ ...cf })), success: true };
    }

    if (norm.includes('FROM cash_flow WHERE reference_id IN (')) {
      const refSet = new Set(bindings.map((b) => String(b)));
      return {
        results: cashFlows
          .filter((cf) => {
            const ref = String(cf.reference_id ?? '').trim();
            return ref && (refSet.has(ref) || refSet.has(ref.toUpperCase()));
          })
          .map((cf) => ({ ...cf })),
        success: true,
      };
    }

    if (norm.includes('FROM cash_flow WHERE transaction_date >= ?')) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      return {
        results: cashFlows
          .filter((cf) => cf.transaction_date >= start && cf.transaction_date <= end)
          .map((cf) => ({ ...cf })),
        success: true,
      };
    }

    if (norm.includes('FROM sales WHERE id IN (')) {
      const refSet = new Set(bindings.map((b) => String(b)));
      return {
        results: sales
          .filter((s) => {
            const num = String(s.sale_number ?? '').trim().toUpperCase();
            return refSet.has(s.id) || (num && refSet.has(num));
          })
          .map((s) => ({ ...s })),
        success: true,
      };
    }

    if (norm.includes("FROM sales WHERE sale_status = 'completed'")) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      return {
        results: sales
          .filter(
            (s) =>
              s.sale_status === 'completed' &&
              s.transaction_date >= start &&
              s.transaction_date <= end
          )
          .map((s) => ({ ...s })),
        success: true,
      };
    }

    // Read queries for round-trip scan.ts + dashboardMetrics
    if (norm.includes('FROM loans') && !norm.includes('WHERE')) {
      return { results: [...loans], success: true };
    }
    if (norm.includes('FROM member_deposits') && !norm.includes('WHERE')) {
      return { results: [...memberDeposits], success: true };
    }
    if (norm.includes('FROM flexible_credits') && !norm.includes('WHERE')) {
      return { results: [...flexibleCredits], success: true };
    }
    if (norm.includes('FROM anggota') && !norm.includes('WHERE')) {
      return { results: [...members], success: true };
    }

    return { results: [], success: true };
  };

  const executeRun = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('UPDATE loans SET')) {
      const loanId = String(bindings[18] ?? '');
      const prevUpdatedAt = bindings[19] === null ? '' : String(bindings[19] ?? '');
      const row = loans.find((l) => l.id === loanId);
      if (!row || String(row.updated_at ?? '') !== prevUpdatedAt) {
        return { success: true, meta: { changes: 0 } };
      }

      const next = {
        loan_type_code: bindings[0] as string | null,
        first_due_period: bindings[1] as string | null,
        monthly_installment: Number(bindings[2]),
        last_installment_amount: Number(bindings[3]),
        paid_terms_count: Number(bindings[4]),
        paid_principal: Number(bindings[5]),
        remaining_principal: Number(bindings[6]),
        sisa_pinjaman: Number(bindings[7]),
        monthly_target: Number(bindings[8]),
        planned_installment_amount: Number(bindings[9]),
        next_unpaid_period: bindings[10] as string | null,
        status: String(bindings[11]),
        closed_at: bindings[12] as string | null,
        closed_reason: bindings[13] as string | null,
        payment_history_json: String(bindings[14]),
        monthly_summary_json: String(bindings[15]),
        yearly_summary_json: String(bindings[16]),
        updated_at: String(bindings[17]),
      };

      const isDirty =
        String(row.loan_type_code ?? '') !== String(next.loan_type_code ?? '') ||
        String(row.first_due_period ?? '') !== String(next.first_due_period ?? '') ||
        row.monthly_installment !== next.monthly_installment ||
        row.last_installment_amount !== next.last_installment_amount ||
        row.paid_terms_count !== next.paid_terms_count ||
        row.paid_principal !== next.paid_principal ||
        row.remaining_principal !== next.remaining_principal ||
        row.sisa_pinjaman !== next.sisa_pinjaman ||
        row.monthly_target !== next.monthly_target ||
        row.planned_installment_amount !== next.planned_installment_amount ||
        String(row.next_unpaid_period ?? '') !== String(next.next_unpaid_period ?? '') ||
        row.status.toLowerCase() !== next.status.toLowerCase() ||
        String(row.closed_at ?? '') !== String(next.closed_at ?? '') ||
        String(row.closed_reason ?? '') !== String(next.closed_reason ?? '') ||
        (row.payment_history_json || '[]') !== next.payment_history_json ||
        (row.monthly_summary_json || '{}') !== next.monthly_summary_json ||
        (row.yearly_summary_json || '{}') !== next.yearly_summary_json;

      if (!isDirty) {
        return { success: true, meta: { changes: 0 } };
      }
      Object.assign(row, next);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE member_deposits SET')) {
      const id = String(bindings[11] ?? '');
      const row = memberDeposits.find((d) => d.id === id);
      if (!row) return { success: true, meta: { changes: 0 } };

      const next = {
        deposit_type_code: String(bindings[0]),
        balance: Number(bindings[1]),
        total_in_all_time: Number(bindings[2]),
        total_out_all_time: Number(bindings[3]),
        last_paid_period: bindings[4] as string | null,
        custom_monthly_rate: bindings[5] as number | null,
        status: String(bindings[6]),
        is_terminated: Number(bindings[7]),
        monthly_summary_json: String(bindings[8]),
        yearly_summary_json: String(bindings[9]),
        updated_at: String(bindings[10]),
      };

      const isDirty =
        String(row.deposit_type_code ?? '') !== next.deposit_type_code ||
        row.balance !== next.balance ||
        row.total_in_all_time !== next.total_in_all_time ||
        row.total_out_all_time !== next.total_out_all_time ||
        String(row.last_paid_period ?? '') !== String(next.last_paid_period ?? '') ||
        row.custom_monthly_rate !== next.custom_monthly_rate ||
        String(row.status ?? '') !== next.status ||
        Number(row.is_terminated ?? 0) !== next.is_terminated ||
        row.monthly_summary_json !== next.monthly_summary_json ||
        row.yearly_summary_json !== next.yearly_summary_json;

      if (!isDirty) {
        return { success: true, meta: { changes: 0 } };
      }
      Object.assign(row, next);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE flexible_credits SET')) {
      const id = String(bindings[15] ?? '');
      const prevUpdatedAt = bindings[16] === null ? '' : String(bindings[16] ?? '');
      const row = flexibleCredits.find((fc) => fc.id === id);
      if (!row || String(row.updated_at ?? '') !== prevUpdatedAt) {
        return { success: true, meta: { changes: 0 } };
      }

      const next = {
        opened_date: String(bindings[0]),
        last_addition_date: String(bindings[1]),
        due_date: String(bindings[2]),
        total_principal_accumulated: Number(bindings[3]),
        total_paid: Number(bindings[4]),
        remaining_balance: Number(bindings[5]),
        addition_count: Number(bindings[6]),
        installment_count: Number(bindings[7]),
        status: String(bindings[8]),
        closed_at: bindings[9] as string | null,
        additions_json: String(bindings[10]),
        installments_json: String(bindings[11]),
        monthly_summary_json: String(bindings[12]),
        yearly_summary_json: String(bindings[13]),
        updated_at: String(bindings[14]),
      };

      const isDirty =
        row.opened_date !== next.opened_date ||
        row.last_addition_date !== next.last_addition_date ||
        row.due_date !== next.due_date ||
        row.total_principal_accumulated !== next.total_principal_accumulated ||
        row.total_paid !== next.total_paid ||
        row.remaining_balance !== next.remaining_balance ||
        row.addition_count !== next.addition_count ||
        row.installment_count !== next.installment_count ||
        row.status !== next.status ||
        String(row.closed_at ?? '') !== String(next.closed_at ?? '') ||
        (row.additions_json || '[]') !== next.additions_json ||
        (row.installments_json || '[]') !== next.installments_json ||
        (row.monthly_summary_json || '{}') !== next.monthly_summary_json ||
        (row.yearly_summary_json || '{}') !== next.yearly_summary_json;

      if (!isDirty) {
        return { success: true, meta: { changes: 0 } };
      }
      Object.assign(row, next);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM cash_flow WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      const idx = cashFlows.findIndex((cf) => cf.id === id);
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      cashFlows.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow')) {
      cashFlows.push({
        id: String(bindings[0] ?? ''),
        direction: 'in',
        amount: Number(bindings[1] ?? 0),
        category: 'Penjualan POS',
        reference_id: String(bindings[2] ?? ''),
        description: String(bindings[3] ?? ''),
        transaction_date: String(bindings[4] ?? ''),
        created_by: bindings[5] != null ? String(bindings[5]) : null,
        created_at: String(bindings[6] ?? ''),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sync_versions')) {
      const tableName = String(bindings[0] ?? '');
      syncVersions.set(tableName, (syncVersions.get(tableName) ?? 0) + 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE fiscal_monthly_summaries SET needs_recalc = 1')) {
      const now = String(bindings[0] ?? '');
      if (bindings.length >= 4) {
        const yr = Number(bindings[1]);
        const mo = Number(bindings[3]);
        for (const fs of fiscalSummaries) {
          if ((fs.fiscal_year > yr || (fs.fiscal_year === yr && fs.period_month >= mo)) && fs.needs_recalc === 0) {
            fs.needs_recalc = 1;
            fs.updated_at = now;
          }
        }
      } else {
        for (const fs of fiscalSummaries) {
          if (fs.needs_recalc === 0) {
            fs.needs_recalc = 1;
            fs.updated_at = now;
          }
        }
      }
      return { success: true, meta: { changes: 1 } };
    }

    return { success: true, meta: { changes: 1 } };
  };

  const db = {
    prepare(sql: string) {
      let bindings: unknown[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bindings = args;
          return stmt;
        },
        async all() {
          return executeAll(sql, bindings);
        },
        async first() {
          const res = executeAll(sql, bindings);
          return res.results[0] ?? null;
        },
        async run() {
          return executeRun(sql, bindings);
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
  } as unknown as D1Database;

  return {
    db,
    state: { loans, memberDeposits, flexibleCredits, cashFlows, sales, fiscalSummaries, syncVersions },
    executedSql,
  };
}

const FORBIDDEN_SYNC_STRINGS = [
  'loan_schedules',
  'loan_repayments',
  'deposit_transactions',
  'store_credit_payments',
  'store_credit_schedules',
  'failed_debits',
  'failed_debit_transactions',
  'audit_logs',
  'writeAuditLog',
  'delete_orphans',
  'cleanup_saldo_awal',
  'cleanup_topup',
  'sync_installments',
] as const;

describe('POST /api/audit-orphan/sync — Verified 3-Engine & Cash Flow Actions', () => {
  it('contains zero legacy actions, legacy tables, or audit_logs in source, and DELETE is restricted strictly to cash_flow', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const syncSource = fsModule.readFileSync(
      new URL('../sync.ts', (import.meta as unknown as { url: string }).url),
      'utf8'
    );
    for (const forbidden of FORBIDDEN_SYNC_STRINGS) {
      expect(syncSource).not.toContain(forbidden);
    }
    const deleteMatches = syncSource.match(/DELETE FROM\s+\w+/gi) ?? [];
    expect(deleteMatches.length).toBeGreaterThan(0);
    for (const match of deleteMatches) {
      expect(match.toUpperCase()).toBe('DELETE FROM CASH_FLOW');
    }
  });

  it('enforces requireAdmin (403) and rejects removed legacy/unknown actions with HTTP 400 and Cache-Control: no-store', async () => {
    const { db, executedSql } = createStatefulSyncDb();

    const opRes = await auditOrphanSyncPost(
      makeSyncContext({ action: 'repair_engine_summaries', items: [] }, db, makeAuthUser('operator'))
    );
    expect(opRes.status).toBe(403);
    expect(opRes.headers.get('Cache-Control')).toBe('no-store');

    const nullRes = await auditOrphanSyncPost(
      makeSyncContext({ action: 'repair_engine_summaries', items: [] }, db, null)
    );
    expect(nullRes.status).toBe(403);
    expect(nullRes.headers.get('Cache-Control')).toBe('no-store');

    for (const legacyAction of [
      '',
      'delete_orphans',
      'cleanup_saldo_awal',
      'cleanup_topup',
      'sync_installments',
      'unknown_action',
    ]) {
      const badRes = await auditOrphanSyncPost(
        makeSyncContext({ action: legacyAction, items: [] }, db)
      );
      expect(badRes.status).toBe(400);
      expect(badRes.headers.get('Cache-Control')).toBe('no-store');
    }

    expect(executedSql).toHaveLength(0);
  });

  it('repairs drifted 3-Engine summaries deterministically from JSON, passes round-trip scan, bumps selective sync_versions, marks fiscal_monthly_summaries dirty, and skips no-op/unsafe rows', async () => {
    const { db, state, executedSql } = createStatefulSyncDb({
      members: [
        { id: 'mem-1', nrp: '1001', nama: 'Anggota Uji', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      loans: [
        {
          id: 'loan-drifted',
          loan_number: 'LN2601-0001',
          member_id: 'mem-1',
          loan_type_id: 'lt-1',
          loan_type_code: 'REGULER',
          principal_amount: 3_000_000,
          amount: 3_000_000,
          tenor: 3,
          agreed_tenor_months: 3,
          monthly_target: 1_000_000,
          planned_installment_amount: 1_000_000,
          monthly_installment: 1_000_000,
          last_installment_amount: 1_000_000,
          first_due_period: '2026-02',
          paid_terms_count: 0, // drifted
          paid_principal: 500_000, // drifted (history sum is 1_000_000)
          remaining_principal: 2_500_000, // drifted (should be 2_000_000)
          sisa_pinjaman: 2_500_000,
          next_unpaid_period: '2026-02',
          status: 'paid', // drifted (should be active)
          closed_at: '2026-02-15',
          closed_reason: 'LUNAS_NORMAL',
          payment_history_json: JSON.stringify([
            {
              ref: 'PINJ-BATCH-2026-02',
              date: '2026-02-15',
              period: '2026-02',
              kind: 'REGULAR',
              from_term: 1,
              to_term: 1,
              amount: 1_000_000,
            },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T08:00:00Z',
          updated_at: '2026-02-15T08:00:00Z',
        },
        {
          id: 'loan-empty-history',
          loan_number: 'LN2601-0002',
          member_id: 'mem-1',
          loan_type_id: 'lt-1',
          loan_type_code: 'BSSIPA',
          principal_amount: 2_000_000,
          amount: 2_000_000,
          tenor: 2,
          agreed_tenor_months: 2,
          monthly_target: 1_000_000,
          planned_installment_amount: 1_000_000,
          monthly_installment: 1_000_000,
          last_installment_amount: 1_000_000,
          first_due_period: '2026-02',
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 1_000_000,
          sisa_pinjaman: 1_000_000,
          next_unpaid_period: '2026-03',
          status: 'active',
          closed_at: null,
          closed_reason: null,
          payment_history_json: '[]', // empty JSON with paid_principal > 0 -> must skip safely!
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T08:00:00Z',
          updated_at: '2026-01-10T08:00:00Z',
        },
      ],
      memberDeposits: [
        {
          id: 'dep-drifted',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 150_000, // drifted (monthly_summary sums to 300_000)
          total_in_all_time: 150_000,
          total_out_all_time: 0,
          last_paid_period: '2026-01',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 150_000, out: 0, end_bal: 150_000, paid: true },
            '2026-02': { in: 150_000, out: 0, end_bal: 250_000, paid: true },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-02-01T00:00:00Z',
        },
      ],
      flexibleCredits: [
        {
          id: 'fc-drifted',
          member_id: 'mem-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-02-01',
          last_addition_date: '2026-02-01',
          due_date: '2026-03-01',
          total_principal_accumulated: 300_000,
          total_paid: 50_000, // drifted (installment is 100_000)
          remaining_balance: 250_000, // drifted (should be 200_000)
          addition_count: 1,
          installment_count: 0, // drifted (should be 1)
          status: 'PAID', // drifted (should be ACTIVE)
          closed_at: '2026-02-10',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-02-01', period: '2026-02', amount: 300_000, due_date: '2026-03-01' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-02-10', period: '2026-02', amount: 100_000, balance_after: 200_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          created_at: '2026-02-01T08:00:00Z',
          updated_at: '2026-02-10T08:00:00Z',
        },
      ],
      fiscalSummaries: [
        { fiscal_year: 2026, period_month: 1, needs_recalc: 0, updated_at: '2026-01-31T00:00:00Z' },
        { fiscal_year: 2026, period_month: 2, needs_recalc: 0, updated_at: '2026-02-28T00:00:00Z' },
      ],
    });

    // Repair all 3 drifted rows + duplicate entry + unsupported tables + empty history row
    const syncRes = await auditOrphanSyncPost(
      makeSyncContext(
        {
          action: 'repair_engine_summaries',
          items: [
            { sourceTable: 'loans', recordId: 'loan-drifted' },
            { sourceTable: 'loans', recordId: 'loan-drifted' }, // duplicate
            { sourceTable: 'loans', recordId: 'loan-empty-history' }, // unsafe empty JSON
            { sourceTable: 'member_deposits', recordId: 'dep-drifted' },
            { sourceTable: 'flexible_credits', recordId: 'fc-drifted' },
            { sourceTable: 'sales', recordId: 'sale-1' }, // non-deterministic skipped
            { sourceTable: 'cash_flow', recordId: 'cf-1' }, // non-deterministic skipped
          ],
        },
        db
      )
    );
    expect(syncRes.status).toBe(200);
    expect(syncRes.headers.get('Cache-Control')).toBe('no-store');
    const syncBody = (await syncRes.json()) as {
      repairedCount: number;
      skippedCount: number;
      errors: string[];
      updatedTables: string[];
    };

    expect(syncBody.repairedCount).toBe(3);
    expect(syncBody.skippedCount).toBe(3); // loan-empty-history, sales, cash_flow
    expect(syncBody.errors).toEqual([]);
    expect(syncBody.updatedTables).toEqual(['loans', 'member_deposits', 'flexible_credits']);

    // Verify repaired states in D1
    const fixedLoan = state.loans.find((l) => l.id === 'loan-drifted')!;
    expect(fixedLoan.paid_principal).toBe(1_000_000);
    expect(fixedLoan.remaining_principal).toBe(2_000_000);
    expect(fixedLoan.paid_terms_count).toBe(1);
    expect(fixedLoan.status).toBe('active');
    expect(fixedLoan.closed_at).toBeNull();

    const fixedDep = state.memberDeposits.find((d) => d.id === 'dep-drifted')!;
    expect(fixedDep.balance).toBe(300_000);
    expect(fixedDep.total_in_all_time).toBe(300_000);
    expect(fixedDep.total_out_all_time).toBe(0);

    const fixedFc = state.flexibleCredits.find((fc) => fc.id === 'fc-drifted')!;
    expect(fixedFc.total_paid).toBe(100_000);
    expect(fixedFc.remaining_balance).toBe(200_000);
    expect(fixedFc.installment_count).toBe(1);
    expect(fixedFc.status).toBe('ACTIVE');
    expect(fixedFc.closed_at).toBeNull();

    // Verify sync_versions bumped & fiscal_monthly_summaries dirty flag set
    expect(state.syncVersions.get('active_loans')).toBe(1);
    expect(state.syncVersions.get('member_deposits')).toBe(1);
    expect(state.syncVersions.get('flexible_credits')).toBe(1);
    expect(state.fiscalSummaries[0]!.needs_recalc).toBe(1);
    expect(state.fiscalSummaries[1]!.needs_recalc).toBe(1);

    // Round-trip consistency check: removing unsafe loan-empty-history leaves 0 issues in scan.ts!
    const idxUnsafe = state.loans.findIndex((l) => l.id === 'loan-empty-history');
    state.loans.splice(idxUnsafe, 1);

    const rescan = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(rescan.status).toBe(200);
    const rescanBody = (await rescan.json()) as ConsistencyScanResult;
    expect(rescanBody.totalIssues).toBe(0);
    expect(rescanBody.issues).toEqual([]);

    // Dirty-check WHERE verification: re-running repair on already-clean rows does 0 writes & 0 sync bumps
    executedSql.length = 0;
    const noopRes = await auditOrphanSyncPost(
      makeSyncContext(
        {
          action: 'repair_engine_summaries',
          items: [
            { sourceTable: 'loans', recordId: 'loan-drifted' },
            { sourceTable: 'member_deposits', recordId: 'dep-drifted' },
            { sourceTable: 'flexible_credits', recordId: 'fc-drifted' },
          ],
        },
        db
      )
    );
    expect(noopRes.status).toBe(200);
    const noopBody = (await noopRes.json()) as {
      repairedCount: number;
      skippedCount: number;
      updatedTables: string[];
    };
    expect(noopBody.repairedCount).toBe(0);
    expect(noopBody.skippedCount).toBe(3);
    expect(noopBody.updatedTables).toEqual([]);
    expect(state.syncVersions.get('active_loans')).toBe(1);
    expect(state.syncVersions.get('member_deposits')).toBe(1);
    expect(state.syncVersions.get('flexible_credits')).toBe(1);

    // Selective sync_versions bump check: mutate only loans and verify member_deposits is NOT bumped
    fixedLoan.paid_principal = 0;
    executedSql.length = 0;
    const selectiveRes = await auditOrphanSyncPost(
      makeSyncContext(
        {
          action: 'repair_engine_summaries',
          items: [
            { sourceTable: 'loans', recordId: 'loan-drifted' },
            { sourceTable: 'member_deposits', recordId: 'dep-drifted' },
          ],
        },
        db
      )
    );
    expect(selectiveRes.status).toBe(200);
    const selectiveBody = (await selectiveRes.json()) as {
      repairedCount: number;
      updatedTables: string[];
    };
    expect(selectiveBody.repairedCount).toBe(1);
    expect(selectiveBody.updatedTables).toEqual(['loans']);
    expect(state.syncVersions.get('active_loans')).toBe(2);
    expect(state.syncVersions.get('member_deposits')).toBe(1);
    expect(state.syncVersions.get('flexible_credits')).toBe(1);

    // Verify 0 DELETEs, 0 audit_logs, and 0 legacy table touches across ALL executed SQL
    for (const q of executedSql) {
      const upper = q.sql.toUpperCase();
      expect(upper).not.toContain('DELETE FROM');
      expect(upper).not.toContain('AUDIT_LOGS');
      for (const forbidden of FORBIDDEN_SYNC_STRINGS) {
        if (forbidden === 'writeAuditLog') continue;
        expect(q.sql.toLowerCase()).not.toContain(forbidden.toLowerCase());
      }
    }
  });

  it('delete_orphan_cash_flow: deletes verified orphan cash_flow rows, refuses valid referenced rows, sets fiscal_monthly_summaries dirty, and passes round-trip scan', async () => {
    const { db, state, executedSql } = createStatefulSyncDb({
      members: [
        { id: 'mem-1', nrp: '1001', nama: 'Anggota Uji', status: 'aktif', membership_status: 'ACTIVE' },
      ],
      memberDeposits: [
        {
          id: 'dep-valid-1',
          member_id: 'mem-1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-03': { in: 100_000, out: 0, end_bal: 100_000, paid: true, refs: ['DEP-VALID-REF'] },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-03-01T00:00:00Z',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      cashFlows: [
        {
          id: '318a8b9e-0000-0000-0000-000000000001',
          direction: 'in',
          amount: 200_000,
          category: 'SIMPANAN',
          reference_id: 'DEP-MISSING-1',
          description: 'Sisa data uji kas masuk orphan',
          transaction_date: '2026-02-10',
          created_at: '2026-02-10T08:00:00Z',
        },
        {
          id: '38b91702-0000-0000-0000-000000000002',
          direction: 'out',
          amount: 50_000,
          category: 'PENARIKAN_SIMPANAN',
          reference_id: 'DEP-MISSING-2',
          description: 'Sisa data uji kas keluar orphan',
          transaction_date: '2026-03-05',
          created_at: '2026-03-05T08:00:00Z',
        },
        {
          id: 'cf-valid-deposit-row',
          direction: 'in',
          amount: 100_000,
          category: 'SIMPANAN',
          reference_id: 'DEP-VALID-REF',
          description: 'Setoran valid anggota',
          transaction_date: '2026-03-01',
          created_at: '2026-03-01T08:00:00Z',
        },
      ],
      fiscalSummaries: [
        { fiscal_year: 2026, period_month: 1, needs_recalc: 0, updated_at: '2026-01-31T00:00:00Z' },
        { fiscal_year: 2026, period_month: 2, needs_recalc: 0, updated_at: '2026-02-28T00:00:00Z' },
        { fiscal_year: 2026, period_month: 3, needs_recalc: 0, updated_at: '2026-03-31T00:00:00Z' },
      ],
    });

    // Enforce admin only
    const deniedRes = await auditOrphanSyncPost(
      makeSyncContext(
        { action: 'delete_orphan_cash_flow', cashFlowIds: ['318a8b9e-0000-0000-0000-000000000001'] },
        db,
        makeAuthUser('operator')
      )
    );
    expect(deniedRes.status).toBe(403);

    // Attempt to delete both orphan rows + 1 valid referenced row
    const res = await auditOrphanSyncPost(
      makeSyncContext(
        {
          action: 'delete_orphan_cash_flow',
          cashFlowIds: [
            '318a8b9e-0000-0000-0000-000000000001',
            '38b91702-0000-0000-0000-000000000002',
            'cf-valid-deposit-row',
          ],
        },
        db
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      ok: boolean;
      action: string;
      deletedCount: number;
      skippedCount: number;
      netCashImpact: number;
      earliestAffectedDate: string | null;
    };
    expect(body).toEqual({
      ok: true,
      action: 'delete_orphan_cash_flow',
      deletedCount: 2,
      skippedCount: 1,
      netCashImpact: -150_000, // deleting +200k in (-200k) and -50k out (+50k) => -150k
      earliestAffectedDate: '2026-02-10',
    });

    // Valid cash_flow row MUST remain untouched
    expect(state.cashFlows).toHaveLength(1);
    expect(state.cashFlows[0]!.id).toBe('cf-valid-deposit-row');

    // fiscal_monthly_summaries dirty from Feb (month 2) onwards, Jan (month 1) untouched
    expect(state.fiscalSummaries[0]!.needs_recalc).toBe(0);
    expect(state.fiscalSummaries[1]!.needs_recalc).toBe(1);
    expect(state.fiscalSummaries[2]!.needs_recalc).toBe(1);

    // Round-trip scan now reports 0 anomalies
    const rescan = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(rescan.status).toBe(200);
    const rescanBody = (await rescan.json()) as ConsistencyScanResult;
    expect(rescanBody.totalIssues).toBe(0);

    for (const q of executedSql) {
      expect(q.sql.toUpperCase()).not.toContain('AUDIT_LOGS');
    }
  });

  it('backfill_pos_cash_flow: restores missing POS cash_flow for live completed cash sales, skips historical imports & already-covered sales, and marks fiscal_monthly_summaries dirty', async () => {
    const { db, state, executedSql } = createStatefulSyncDb({
      sales: [
        {
          id: 'sale-live-missing',
          sale_number: 'POS-20260410-001',
          member_id: null,
          shift_id: 'shift-1',
          notes: null,
          paid_cash: 125_000,
          total_amount: 125_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-04-10',
          created_at: '2026-04-10T10:00:00Z',
        },
        {
          id: 'sale-historical-import',
          sale_number: '100234',
          member_id: null,
          shift_id: null,
          notes: 'Import riwayat penjualan 2026',
          paid_cash: 75_000,
          total_amount: 75_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-04-11',
          created_at: '2026-04-11T10:00:00Z',
        },
        {
          id: 'sale-already-covered',
          sale_number: 'POS-20260412-002',
          member_id: null,
          shift_id: 'shift-1',
          notes: null,
          paid_cash: 50_000,
          total_amount: 50_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-04-12',
          created_at: '2026-04-12T10:00:00Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-existing-pos',
          direction: 'in',
          amount: 50_000,
          category: 'Penjualan POS',
          reference_id: 'sale-already-covered',
          description: 'Penjualan POS POS-20260412-002',
          transaction_date: '2026-04-12',
          created_at: '2026-04-12T10:00:00Z',
        },
      ],
      fiscalSummaries: [
        { fiscal_year: 2026, period_month: 3, needs_recalc: 0, updated_at: '2026-03-31T00:00:00Z' },
        { fiscal_year: 2026, period_month: 4, needs_recalc: 0, updated_at: '2026-04-30T00:00:00Z' },
      ],
    });

    const res = await auditOrphanSyncPost(
      makeSyncContext(
        {
          action: 'backfill_pos_cash_flow',
          saleIds: ['sale-live-missing', 'sale-historical-import', 'sale-already-covered'],
        },
        db
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = (await res.json()) as {
      ok: boolean;
      action: string;
      insertedCount: number;
      skippedCount: number;
      earliestAffectedDate: string | null;
    };
    expect(body).toEqual({
      ok: true,
      action: 'backfill_pos_cash_flow',
      insertedCount: 1,
      skippedCount: 2,
      earliestAffectedDate: '2026-04-10',
    });

    const inserted = state.cashFlows.find((cf) => cf.reference_id === 'sale-live-missing');
    expect(inserted).toBeDefined();
    expect(inserted?.direction).toBe('in');
    expect(inserted?.amount).toBe(125_000);
    expect(inserted?.category).toBe('Penjualan POS');
    expect(inserted?.transaction_date).toBe('2026-04-10');

    expect(state.fiscalSummaries[0]!.needs_recalc).toBe(0);
    expect(state.fiscalSummaries[1]!.needs_recalc).toBe(1);

    // Round-trip scan now reports 0 anomalies
    const rescan = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(rescan.status).toBe(200);
    const rescanBody = (await rescan.json()) as ConsistencyScanResult;
    expect(rescanBody.totalIssues).toBe(0);

    for (const q of executedSql) {
      expect(q.sql.toUpperCase()).not.toContain('AUDIT_LOGS');
    }
  });
});
