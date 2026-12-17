import { describe, expect, it } from 'vitest';
import { getTodayJakartaIso } from '../../../lib/d1Helpers';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import {
  isHistoricalImportedSale,
  onRequestGet as auditOrphanScanGet,
  type ConsistencyScanResult,
} from '../scan';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface MockScanData {
  cashFlows?: Array<Record<string, unknown>>;
  sales?: Array<Record<string, unknown>>;
  loans?: Array<Record<string, unknown>>;
  memberDeposits?: Array<Record<string, unknown>>;
  flexibleCredits?: Array<Record<string, unknown>>;
  members?: Array<Record<string, unknown>>;
  memberSettlements?: Array<Record<string, unknown>>;
  purchases?: Array<Record<string, unknown>>;
  cashierShifts?: Array<Record<string, unknown>>;
  fiscalYearClosings?: Array<Record<string, unknown>>;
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

function createMockScanDb(data: MockScanData) {
  const executedSql: RecordedQuery[] = [];

  const executeAll = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (
      norm.includes('FROM cash_flow') &&
      norm.includes('WHERE transaction_date >= ? AND transaction_date <= ?')
    ) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      const rows = (data.cashFlows ?? []).filter((cf) => {
        const d = String(cf.transaction_date ?? '');
        return d >= start && d <= end;
      });
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM sales') &&
      norm.includes("WHERE sale_status = 'completed' AND transaction_date >= ? AND transaction_date <= ?")
    ) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      const rows = (data.sales ?? []).filter((s) => {
        const d = String(s.transaction_date ?? '');
        return String(s.sale_status ?? '') === 'completed' && d >= start && d <= end;
      });
      return { results: rows, success: true };
    }

    if (norm.includes('FROM sales') && norm.includes('WHERE id IN (')) {
      const needleSet = new Set(bindings.map((b) => String(b).toUpperCase()));
      const rows = (data.sales ?? []).filter(
        (s) =>
          needleSet.has(String(s.id ?? '').toUpperCase()) ||
          needleSet.has(String(s.sale_number ?? '').toUpperCase())
      );
      return { results: rows, success: true };
    }

    if (norm.includes('FROM loans')) {
      return { results: [...(data.loans ?? [])], success: true };
    }

    if (norm.includes('FROM member_deposits')) {
      return { results: [...(data.memberDeposits ?? [])], success: true };
    }

    if (norm.includes('FROM flexible_credits')) {
      return { results: [...(data.flexibleCredits ?? [])], success: true };
    }

    if (norm.includes('FROM anggota')) {
      return { results: [...(data.members ?? [])], success: true };
    }

    if (norm.includes('FROM member_settlements')) {
      return { results: [...(data.memberSettlements ?? [])], success: true };
    }

    if (norm.includes('FROM purchases')) {
      return { results: [...(data.purchases ?? [])], success: true };
    }

    if (norm.includes('FROM cashier_shifts')) {
      return { results: [...(data.cashierShifts ?? [])], success: true };
    }

    if (norm.includes('FROM fiscal_year_closings')) {
      return { results: [...(data.fiscalYearClosings ?? [])], success: true };
    }

    return { results: [], success: true };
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
          executedSql.push({ sql, bindings });
          return { success: true, meta: { changes: 0 } };
        },
      };
      return stmt;
    },
    async batch(stmts: Array<{ run: () => Promise<unknown> }>) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;

  return { db, executedSql };
}

const FORBIDDEN_LEGACY_AND_AUDIT_TABLES = [
  'loan_schedules',
  'loan_repayments',
  'deposit_transactions',
  'store_credit_payments',
  'store_credit_schedules',
  'failed_debits',
  'failed_debit_transactions',
  'audit_logs',
] as const;

describe('GET /api/audit-orphan/scan — On-Demand SARGable 3-Engine Consistency Diagnostics', () => {
  it('contains zero code references or SQL strings targeting legacy tables or audit_logs', async () => {
    const fsSpecifier = 'node:fs';
    const fsModule = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (path: URL, encoding: string) => string;
    };
    const scanSource = fsModule.readFileSync(
      new URL('../scan.ts', (import.meta as unknown as { url: string }).url),
      'utf8'
    );
    for (const forbidden of [...FORBIDDEN_LEGACY_AND_AUDIT_TABLES, 'writeAuditLog']) {
      expect(scanSource).not.toContain(forbidden);
    }
  });

  it('enforces requireAdmin (403 for operator and null user) with Cache-Control: no-store and 0 D1 queries', async () => {
    const { db, executedSql } = createMockScanDb({});

    const opRes = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db, makeAuthUser('operator'))
    );
    expect(opRes.status).toBe(403);
    expect(opRes.headers.get('Cache-Control')).toBe('no-store');

    const nullRes = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db, null)
    );
    expect(nullRes.status).toBe(403);
    expect(nullRes.headers.get('Cache-Control')).toBe('no-store');
    expect(executedSql).toHaveLength(0);
  });

  it('validates ?year=YYYY (defaults to current WIB year, rejects invalid inputs with 400) and uses SARGable range predicates', async () => {
    const { db, executedSql } = createMockScanDb({});
    const expectedDefaultYear = Number(getTodayJakartaIso().slice(0, 4));

    const defaultRes = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan', db)
    );
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.headers.get('Cache-Control')).toBe('no-store');
    const defaultBody = (await defaultRes.json()) as ConsistencyScanResult;
    expect(defaultBody.year).toBe(expectedDefaultYear);

    for (const badUrl of [
      'https://example.com/api/audit-orphan/scan?year=abc',
      'https://example.com/api/audit-orphan/scan?year=1800',
      'https://example.com/api/audit-orphan/scan?year=2101',
      'https://example.com/api/audit-orphan/scan?year=2026abc',
    ]) {
      const badRes = await auditOrphanScanGet(makeScanContext(badUrl, db));
      expect(badRes.status).toBe(400);
      expect(badRes.headers.get('Cache-Control')).toBe('no-store');
    }

    executedSql.length = 0;
    const res2026 = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(res2026.status).toBe(200);
    expect(res2026.headers.get('Cache-Control')).toBe('no-store');

    const cfQuery = executedSql.find((q) => q.sql.includes('FROM cash_flow'));
    expect(cfQuery).toBeDefined();
    expect(cfQuery!.sql.replace(/\s+/g, ' ')).toContain(
      'WHERE transaction_date >= ? AND transaction_date <= ?'
    );
    expect(cfQuery!.bindings).toEqual(['2026-01-01', '2026-12-31']);

    const salesQuery = executedSql.find((q) => q.sql.includes('FROM sales'));
    expect(salesQuery).toBeDefined();
    expect(salesQuery!.sql.replace(/\s+/g, ' ')).toContain(
      "WHERE sale_status = 'completed' AND transaction_date >= ? AND transaction_date <= ?"
    );
    expect(salesQuery!.bindings).toEqual(['2026-01-01', '2026-12-31']);

    for (const q of executedSql) {
      const lower = q.sql.toLowerCase();
      expect(lower).not.toMatch(/\b(insert|update|delete|replace|create|drop|alter)\b/);
      for (const forbidden of FORBIDDEN_LEGACY_AND_AUDIT_TABLES) {
        expect(lower).not.toContain(forbidden);
      }
    }
  });

  it('detects anomalies across all 4 categories (Engine 1, Engine 2, Engine 3 & Clearance, Cash Flow Integrity)', async () => {
    const { db } = createMockScanDb({
      members: [
        { id: 'mem-1', nrp: '9001', nama: 'Anggota Satu', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'mem-rd', nrp: '9002', nama: 'Eks Debt Tanpa Kliring', status: 'nonaktif', membership_status: 'RESIGNED_DEBT' },
        { id: 'mem-res', nrp: '9003', nama: 'Eks Resign Masih Hutang', status: 'nonaktif', membership_status: 'RESIGNED' },
      ],
      loans: [
        // 1a + 1b: arithmetic mismatch (paid 1M + rem 3M != 5M) & payment_history sum mismatch
        {
          id: 'loan-arith',
          loan_number: 'LN2601-0001',
          member_id: 'mem-1',
          loan_type_code: 'REGULER',
          principal_amount: 5_000_000,
          amount: 5_000_000,
          tenor: 5,
          agreed_tenor_months: 5,
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 3_000_000,
          status: 'active',
          closed_at: null,
          payment_history_json: JSON.stringify([
            { ref: 'REF-L1', date: '2026-02-01', period: '2026-02', kind: 'REGULAR', from_term: 1, to_term: 2, amount: 2_000_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00Z',
        },
        // 1c: status PAID with remaining > 0
        {
          id: 'loan-paid-rem',
          loan_number: 'LN2601-0002',
          member_id: 'mem-1',
          loan_type_code: 'REGULER',
          principal_amount: 2_000_000,
          amount: 2_000_000,
          tenor: 2,
          agreed_tenor_months: 2,
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 1_000_000,
          status: 'paid',
          closed_at: '2026-02-01',
          payment_history_json: JSON.stringify([
            { ref: 'REF-L2', date: '2026-02-01', period: '2026-02', kind: 'REGULAR', from_term: 1, to_term: 1, amount: 1_000_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00Z',
        },
        // 1c: status ACTIVE with remaining === 0 (also belongs to RESIGNED mem-res)
        {
          id: 'loan-active-zero',
          loan_number: 'LN2601-0003',
          member_id: 'mem-res',
          loan_type_code: 'REGULER',
          principal_amount: 1_000_000,
          amount: 1_000_000,
          tenor: 1,
          agreed_tenor_months: 1,
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 0,
          status: 'active',
          closed_at: null,
          payment_history_json: JSON.stringify([
            { ref: 'REF-L3', date: '2026-02-01', period: '2026-02', kind: 'REGULAR', from_term: 1, to_term: 1, amount: 1_000_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00Z',
        },
        // 1d: dangling member + ignored pending loan
        {
          id: 'loan-dangling',
          loan_number: 'LN2601-0004',
          member_id: 'mem-missing',
          loan_type_code: 'REGULER',
          principal_amount: 1_000_000,
          amount: 1_000_000,
          tenor: 1,
          agreed_tenor_months: 1,
          paid_terms_count: 0,
          paid_principal: 0,
          remaining_principal: 1_000_000,
          status: 'active',
          closed_at: null,
          payment_history_json: '[]',
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00Z',
        },
        {
          id: 'loan-pending-ignored',
          loan_number: 'LN2601-0099',
          member_id: 'mem-1',
          loan_type_code: 'REGULER',
          principal_amount: 1_000_000,
          amount: 1_000_000,
          tenor: 1,
          agreed_tenor_months: 1,
          paid_terms_count: 0,
          paid_principal: 0,
          remaining_principal: 0,
          status: 'pending',
          closed_at: null,
          payment_history_json: '[]',
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: null,
          created_at: '2026-01-10T00:00:00Z',
        },
      ],
      memberDeposits: [
        // 2a: negative balance
        {
          id: 'dep-neg',
          member_id: 'mem-1',
          deposit_type_id: 'dt-1',
          deposit_type_code: 'BELANJA',
          balance: -25_000,
          total_in_all_time: 100_000,
          total_out_all_time: 125_000,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
        // 2b + 2c: all-time mismatch & latest monthly end_bal mismatch
        {
          id: 'dep-drift',
          member_id: 'mem-1',
          deposit_type_id: 'dt-2',
          deposit_type_code: 'WAJIB',
          balance: 400_000,
          total_in_all_time: 500_000,
          total_out_all_time: 0,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 300_000, out: 0, end_bal: 300_000, paid: true },
            '2026-02': { in: 200_000, out: 0, end_bal: 500_000, paid: true },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
        // 2d: dangling member + positive balance on RESIGNED member check
        {
          id: 'dep-res',
          member_id: 'mem-res',
          deposit_type_id: 'dt-3',
          deposit_type_code: 'POKOK',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 100_000, out: 0, end_bal: 100_000, paid: true },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'dep-dangling',
          member_id: 'mem-unknown',
          deposit_type_id: 'dt-2',
          deposit_type_code: 'WAJIB',
          balance: 50_000,
          total_in_all_time: 50_000,
          total_out_all_time: 0,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 50_000, out: 0, end_bal: 50_000, paid: true },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      flexibleCredits: [
        // 3a + 3b + 3c: arithmetic, json, and PAID status with remaining > 0
        {
          id: 'fc-drift',
          member_id: 'mem-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-01-10',
          last_addition_date: '2026-01-10',
          due_date: '2026-02-10',
          total_principal_accumulated: 300_000,
          total_paid: 50_000,
          remaining_balance: 200_000,
          addition_count: 1,
          installment_count: 1,
          status: 'PAID',
          closed_at: '2026-01-20',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-01-10', period: '2026-01', amount: 300_000, due_date: '2026-02-10', ref: 'BON-1' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-01-20', period: '2026-01', amount: 100_000, balance_after: 200_000, ref: 'PAY-1' },
          ]),
          monthly_summary_json: '{}',
        },
        // 3e: dangling member
        {
          id: 'fc-dangling',
          member_id: 'mem-ghost',
          credit_type: 'DANA_TALANGAN',
          opened_date: '2026-01-15',
          last_addition_date: '2026-01-15',
          due_date: '2026-02-15',
          total_principal_accumulated: 100_000,
          total_paid: 0,
          remaining_balance: 100_000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-01-15', period: '2026-01', amount: 100_000, due_date: '2026-02-15' },
          ]),
          installments_json: '[]',
          monthly_summary_json: '{}',
        },
      ],
      sales: [
        // 4a: missing cash_flow
        {
          id: 'sale-missing-cf',
          sale_number: 'POS2603-0001',
          member_id: null,
          paid_cash: 75_000,
          total_amount: 75_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-03-01',
          created_at: '2026-03-01T10:00:00Z',
        },
        // 4a: amount mismatch
        {
          id: 'sale-mismatch-cf',
          sale_number: 'POS2603-0002',
          member_id: null,
          paid_cash: 120_000,
          total_amount: 120_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-03-02',
          created_at: '2026-03-02T10:00:00Z',
        },
        // 2025 sale referenced by 2026 cash_flow (must NOT false-positive thanks to bounded IN lookup)
        {
          id: 'sale-prev-year',
          sale_number: 'POS2512-0099',
          member_id: null,
          paid_cash: 50_000,
          total_amount: 50_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2025-12-31',
          created_at: '2025-12-31T10:00:00Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-pos-mismatch',
          direction: 'in',
          amount: 100_000,
          category: 'Penjualan POS',
          reference_id: 'sale-mismatch-cf',
          description: 'Penjualan POS2603-0002',
          transaction_date: '2026-03-02',
          created_at: '2026-03-02T10:00:00Z',
        },
        {
          id: 'cf-pos-crossyear',
          direction: 'in',
          amount: 50_000,
          category: 'Penjualan POS',
          reference_id: 'sale-prev-year',
          description: 'Setor POS2512-0099',
          transaction_date: '2026-01-02',
          created_at: '2026-01-02T09:00:00Z',
        },
        // 4b: orphan reference_id in 2026
        {
          id: 'cf-orphan-loan',
          direction: 'in',
          amount: 500_000,
          category: 'loan_repayment',
          reference_id: 'nonexistent-loan-id',
          description: 'Angsuran Yatim',
          transaction_date: '2026-04-01',
          created_at: '2026-04-01T09:00:00Z',
        },
        // 2025 orphan must NOT appear when scanning ?year=2026
        {
          id: 'cf-orphan-2025',
          direction: 'in',
          amount: 999_000,
          category: 'loan_repayment',
          reference_id: 'nonexistent-2025',
          description: 'Tahun Lain',
          transaction_date: '2025-05-01',
          created_at: '2025-05-01T09:00:00Z',
        },
      ],
    });

    const res = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ConsistencyScanResult;

    const codes = body.issues.map((i) => i.issueCode);
    expect(codes).toContain('LOAN_ARITHMETIC_MISMATCH');
    expect(codes).toContain('LOAN_HISTORY_MISMATCH');
    expect(codes).toContain('LOAN_STATUS_MISMATCH');
    expect(codes).toContain('LOAN_DANGLING_MEMBER');
    expect(codes).toContain('DEPOSIT_NEGATIVE_BALANCE');
    expect(codes).toContain('DEPOSIT_ALL_TIME_MISMATCH');
    expect(codes).toContain('DEPOSIT_MONTHLY_END_BAL_MISMATCH');
    expect(codes).toContain('DEPOSIT_DANGLING_MEMBER');
    expect(codes).toContain('FLEXIBLE_ARITHMETIC_MISMATCH');
    expect(codes).toContain('FLEXIBLE_JSON_MISMATCH');
    expect(codes).toContain('FLEXIBLE_STATUS_MISMATCH');
    expect(codes).toContain('FLEXIBLE_DANGLING_MEMBER');
    expect(codes).toContain('RESIGNED_DEBT_MISSING_SISA_KLIRING');
    expect(codes).toContain('RESIGNED_STILL_HAS_ENGINE_BALANCE');
    expect(codes).toContain('POS_CASH_MISSING_CASH_FLOW');
    expect(codes).toContain('POS_CASH_AMOUNT_MISMATCH');
    expect(codes).toContain('CASH_FLOW_ORPHAN_REFERENCE');

    expect(body.issues.some((i) => i.recordId === 'loan-pending-ignored')).toBe(false);
    expect(body.issues.some((i) => i.recordId === 'cf-pos-crossyear')).toBe(false);
    expect(body.issues.some((i) => i.recordId === 'cf-orphan-2025')).toBe(false);

    expect(body.summaryByCategory.engine1_loans).toBeGreaterThanOrEqual(5);
    expect(body.summaryByCategory.engine2_deposits).toBeGreaterThanOrEqual(4);
    expect(body.summaryByCategory.engine3_flexible_credits).toBeGreaterThanOrEqual(6);
    expect(body.summaryByCategory.cash_flow_integrity).toBe(3);
    expect(body.totalIssues).toBe(body.issues.length);
  });

  it('returns totalIssues: 0 and 0 false positives on a complete healthy 3-Engine dataset', async () => {
    const { db } = createMockScanDb({
      members: [
        { id: 'mem-a', nrp: '1001', nama: 'Anggota Aktif', status: 'aktif', membership_status: 'ACTIVE' },
        { id: 'mem-rd', nrp: '1002', nama: 'Anggota Resign Debt', status: 'nonaktif', membership_status: 'RESIGNED_DEBT' },
        { id: 'mem-res', nrp: '1003', nama: 'Anggota Resign Lunas', status: 'nonaktif', membership_status: 'RESIGNED' },
      ],
      loans: [
        {
          id: 'loan-ok-1',
          loan_number: 'LN2601-0010',
          member_id: 'mem-a',
          loan_type_code: 'REGULER',
          principal_amount: 3_000_000,
          amount: 3_000_000,
          tenor: 3,
          agreed_tenor_months: 3,
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 2_000_000,
          status: 'active',
          closed_at: null,
          payment_history_json: JSON.stringify([
            { ref: 'PINJ-BATCH-2026-02-POLRES', date: '2026-02-20', period: '2026-02', kind: 'REGULAR', from_term: 1, to_term: 1, amount: 1_000_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00Z',
        },
        {
          id: 'loan-res-paid',
          loan_number: 'LN2501-0001',
          member_id: 'mem-res',
          loan_type_code: 'REGULER',
          principal_amount: 1_000_000,
          amount: 1_000_000,
          tenor: 1,
          agreed_tenor_months: 1,
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 0,
          status: 'paid',
          closed_at: '2026-01-15',
          payment_history_json: JSON.stringify([
            { ref: 'KLIR-RES-1', date: '2026-01-15', period: '2026-01', kind: 'KOMPENSASI_KLIRING', from_term: 1, to_term: 1, amount: 1_000_000 },
          ]),
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          transaction_date: '2025-01-10',
          disbursed_at: '2025-01-10',
          created_at: '2025-01-10T00:00:00Z',
        },
      ],
      memberDeposits: [
        {
          id: 'dep-ok-1',
          member_id: 'mem-a',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 400_000,
          total_in_all_time: 400_000,
          total_out_all_time: 0,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 200_000, out: 0, end_bal: 200_000, paid: true, refs: ['DEP-BATCH-2026-01'] },
            '2026-02': { in: 200_000, out: 0, end_bal: 400_000, paid: true, refs: ['DEP-BATCH-2026-02'] },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'dep-res-closed',
          member_id: 'mem-res',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 0,
          total_in_all_time: 200_000,
          total_out_all_time: 200_000,
          status: 'CLOSED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify({
            '2026-01': { in: 200_000, out: 200_000, end_bal: 0, paid: true, refs: ['KLIR-RES-1'] },
          }),
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
      flexibleCredits: [
        {
          id: 'fc-rd-sk',
          member_id: 'mem-rd',
          credit_type: 'SISA_KLIRING',
          opened_date: '2026-02-01',
          last_addition_date: '2026-02-01',
          due_date: '2026-12-31',
          total_principal_accumulated: 500_000,
          total_paid: 100_000,
          remaining_balance: 400_000,
          addition_count: 1,
          installment_count: 1,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-02-01', period: '2026-02', amount: 500_000, due_date: '2026-12-31', ref: 'KLR-001' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-01', period: '2026-03', amount: 100_000, balance_after: 400_000, ref: 'SK-PAY-1' },
          ]),
          monthly_summary_json: JSON.stringify({
            '2026-02': { added: 500_000, paid: 0, end_bal: 500_000 },
            '2026-03': { added: 0, paid: 100_000, end_bal: 400_000 },
          }),
        },
        {
          id: 'fc-res-paid',
          member_id: 'mem-res',
          credit_type: 'BON_TOKO',
          opened_date: '2026-01-05',
          last_addition_date: '2026-01-05',
          due_date: '2026-01-31',
          total_principal_accumulated: 50_000,
          total_paid: 50_000,
          remaining_balance: 0,
          addition_count: 1,
          installment_count: 1,
          status: 'PAID',
          closed_at: '2026-01-15',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-01-05', period: '2026-01', amount: 50_000, due_date: '2026-01-31', ref: 'POS-BON-1' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-01-15', period: '2026-01', amount: 50_000, balance_after: 0, ref: 'KLIR-RES-1' },
          ]),
          monthly_summary_json: JSON.stringify({
            '2026-01': { added: 50_000, paid: 50_000, end_bal: 0 },
          }),
        },
      ],
      memberSettlements: [
        { id: 'settle-rd', member_id: 'mem-rd', residual_credit_id: 'fc-rd-sk', settlement_date: '2026-02-01', shu_status: 'PENDING_RAT' },
        { id: 'settle-res', member_id: 'mem-res', residual_credit_id: null, settlement_date: '2026-01-15', shu_status: 'DISTRIBUTED' },
      ],
      purchases: [{ id: 'pur-1', invoice_number: 'PB2602-0001' }],
      cashierShifts: [{ id: 'shift-1' }],
      fiscalYearClosings: [{ id: 'closing-2025' }],
      sales: [
        {
          id: 'sale-ok-1',
          sale_number: 'POS2603-0010',
          member_id: 'mem-a',
          paid_cash: 85_000,
          total_amount: 85_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-03-10',
          created_at: '2026-03-10T11:00:00Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-pos-ok',
          direction: 'in',
          amount: 85_000,
          category: 'Penjualan POS',
          reference_id: 'sale-ok-1',
          description: 'Penjualan Tunai POS2603-0010',
          transaction_date: '2026-03-10',
          created_at: '2026-03-10T11:00:00Z',
        },
        {
          id: 'cf-loan-batch',
          direction: 'in',
          amount: 1_000_000,
          category: 'loan_repayment',
          reference_id: 'PINJ-BATCH-2026-02-POLRES',
          description: 'Angsuran Pinjaman Batch',
          transaction_date: '2026-02-20',
          created_at: '2026-02-20T09:00:00Z',
        },
        {
          id: 'cf-dep-batch',
          direction: 'in',
          amount: 200_000,
          category: 'SIMPANAN',
          reference_id: 'DEP-BATCH-2026-01-POLRES',
          description: 'Setoran Batch Simpanan',
          transaction_date: '2026-01-31',
          created_at: '2026-01-31T09:00:00Z',
        },
        {
          id: 'cf-sk-pay',
          direction: 'in',
          amount: 100_000,
          category: 'PELUNASAN_SISA_KLIRING',
          reference_id: 'SK-PAY-1',
          description: 'Angsuran Sisa Kliring',
          transaction_date: '2026-03-01',
          created_at: '2026-03-01T09:00:00Z',
        },
        {
          id: 'cf-ops',
          direction: 'out',
          amount: 150_000,
          category: 'BEBAN_OPERASIONAL',
          reference_id: null,
          description: 'Biaya Listrik Koperasi',
          transaction_date: '2026-03-05',
          created_at: '2026-03-05T09:00:00Z',
        },
        {
          id: 'cf-pb',
          direction: 'out',
          amount: 500_000,
          category: 'PEMBELIAN_BARANG',
          reference_id: null,
          description: 'Pembelian Barang Operasional',
          transaction_date: '2026-03-06',
          created_at: '2026-03-06T09:00:00Z',
        },
        {
          id: 'cf-shift',
          direction: 'out',
          amount: 250_000,
          category: 'MODAL_KASIR_AWAL',
          reference_id: null,
          description: 'Modal Kasir Awal',
          transaction_date: '2026-03-07',
          created_at: '2026-03-07T08:00:00Z',
        },
        {
          id: 'cf-pur',
          direction: 'out',
          amount: 1_200_000,
          category: 'Pembelian Stok',
          reference_id: 'pur-1',
          description: 'Pembelian Stok PB2602-0001',
          transaction_date: '2026-02-15',
          created_at: '2026-02-15T10:00:00Z',
        },
        {
          id: 'cf-shu',
          direction: 'out',
          amount: 3_000_000,
          category: 'PEMBAGIAN_SHU_RAT',
          reference_id: 'closing-2025',
          description: 'Pembagian SHU RAT 2025',
          transaction_date: '2026-02-10',
          created_at: '2026-02-10T10:00:00Z',
        },
      ],
    });

    const res = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ConsistencyScanResult;
    expect(body.totalIssues).toBe(0);
    expect(body.summary.totalCount).toBe(0);
    expect(body.issues).toEqual([]);
    expect(body.summaryByCategory).toEqual({
      engine1_loans: 0,
      engine2_deposits: 0,
      engine3_flexible_credits: 0,
      cash_flow_integrity: 0,
    });
  });

  it('excludes historical imported sales from POS_CASH_MISSING_CASH_FLOW while still detecting live POS missing cash_flow and CASH_FLOW_ORPHAN_REFERENCE', async () => {
    expect(
      isHistoricalImportedSale({
        sale_number: '2213',
        shift_id: null,
        notes: 'Import Riwayat Penjualan Historis',
      })
    ).toBe(true);

    expect(
      isHistoricalImportedSale({
        sale_number: '2214',
        shift_id: null,
        notes: null,
      })
    ).toBe(true);

    expect(
      isHistoricalImportedSale({
        sale_number: 'POS2612-0004',
        shift_id: 'shift-1',
        notes: null,
      })
    ).toBe(false);

    const { db } = createMockScanDb({
      sales: [
        // Historical imported sale without cash_flow -> MUST be excluded
        {
          id: 'sale-hist-2213',
          sale_number: '2213',
          member_id: null,
          shift_id: null,
          notes: 'Import Riwayat Penjualan Historis',
          paid_cash: 150_000,
          total_amount: 150_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-05-04',
          created_at: '2026-12-11T04:43:56.819Z',
        },
        // Live POS checkout sale without cash_flow -> MUST still trigger POS_CASH_MISSING_CASH_FLOW
        {
          id: 'sale-live-pos',
          sale_number: 'POS2612-0004',
          member_id: null,
          shift_id: 'shift-1',
          notes: null,
          paid_cash: 40_000,
          total_amount: 40_000,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-12-17',
          created_at: '2026-12-16T23:00:18.013Z',
        },
      ],
      cashFlows: [
        // Real orphan cash_flow (CF-318A8B9E style) -> MUST still be detected
        {
          id: '318a8b9e-0000-0000-0000-000000000001',
          direction: 'in',
          amount: 25_000,
          category: 'Penjualan POS',
          reference_id: 'nonexistent-sale-test',
          description: 'Data uji kas masuk orphan',
          transaction_date: '2026-12-10',
          created_at: '2026-12-10T10:00:00Z',
        },
      ],
    });

    const res = await auditOrphanScanGet(
      makeScanContext('https://example.com/api/audit-orphan/scan?year=2026', db)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ConsistencyScanResult;

    expect(body.excludedHistoricalImportedSalesCount).toBe(1);
    expect(body.issues.some((i) => i.recordId === 'sale-hist-2213')).toBe(false);

    const missingPosIssue = body.issues.find(
      (i) => i.issueCode === 'POS_CASH_MISSING_CASH_FLOW' && i.recordId === 'sale-live-pos'
    );
    expect(missingPosIssue).toBeDefined();

    const orphanCfIssue = body.issues.find(
      (i) =>
        i.issueCode === 'CASH_FLOW_ORPHAN_REFERENCE' &&
        i.recordId === '318a8b9e-0000-0000-0000-000000000001'
    );
    expect(orphanCfIssue).toBeDefined();
    expect(orphanCfIssue?.referenceCode).toBe('CF-318A8B9E');

    expect(body.summaryByCategory.cash_flow_integrity).toBe(2);
    expect(body.totalIssues).toBe(2);
  });
});
