import { describe, it, expect, vi } from 'vitest';
import { onRequestGet as getPaidOffLoansHandler } from './paid-off-loans';
import { pruneArchivedLoanMonthlySummaryInD1 } from '../../lib/loanEngineD1';

function createMockD1(options: {
  loansRows?: Record<string, unknown>[];
  loanTypesRows?: Record<string, unknown>[];
}) {
  const executedSqls: string[] = [];
  const batchCalls: Array<Array<{ sql: string; bindings: unknown[] }>> = [];

  const db = {
    prepare: vi.fn((sql: string) => {
      const stmt = {
        sql,
        bindings: [] as unknown[],
        bind(...args: unknown[]) {
          this.bindings = args;
          return this;
        },
        async all<T = Record<string, unknown>>() {
          executedSqls.push(sql);
          if (/FROM\s+loan_types\b/i.test(sql) && !/FROM\s+loans\b/i.test(sql)) {
            return { results: (options.loanTypesRows ?? []) as T[] };
          }
          return { results: (options.loansRows ?? []) as T[] };
        },
        async first<T = Record<string, unknown>>() {
          executedSqls.push(sql);
          return ((options.loansRows ?? [])[0] ?? null) as T | null;
        },
        async run() {
          executedSqls.push(sql);
          return { success: true };
        },
      };
      return stmt;
    }),
    batch: vi.fn(async (stmts: Array<{ sql: string; bindings: unknown[] }>) => {
      batchCalls.push(stmts.map((s) => ({ sql: s.sql, bindings: s.bindings })));
      return stmts.map(() => ({ success: true }));
    }),
  };

  return { db: db as unknown as D1Database, executedSqls, batchCalls };
}

describe('GET /api/reports/paid-off-loans backend optimization', () => {
  it('runs exactly 1 query against loans when ?skip_loan_types=1, with 0 pruneAggRes, 0 LOWER(l.status), and 0 legacy tables', async () => {
    const { db, executedSqls } = createMockD1({
      loansRows: [
        {
          id: 'loan-1',
          loan_number: 'LN-2026-001',
          member_id: 'mem-1',
          loan_type_id: 'lt-1',
          loan_type_code: 'REGULER',
          amount: 12000000,
          principal_amount: 12000000,
          tenor: 12,
          agreed_tenor_months: 12,
          monthly_installment: 1000000,
          last_installment_amount: 1000000,
          paid_terms_count: 12,
          paid_principal: 12000000,
          remaining_principal: 0,
          sisa_pinjaman: 0,
          status: 'paid',
          transaction_date: '2025-01-10',
          disbursed_at: '2025-01-10',
          closed_at: '2026-01-10',
          closed_reason: 'NORMAL_PAID',
          created_at: '2025-01-10T00:00:00.000Z',
          updated_at: '2026-01-10T00:00:00.000Z',
          payment_history_json: '[]',
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          member_nrp: '123456',
          member_nama: 'Budi',
          lt_code: 'REGULER',
          lt_name: 'Pinjaman Reguler',
          lt_financing_scheme: 'CASH_ZERO_INTEREST',
        },
      ],
    });

    const response = await getPaidOffLoansHandler({
      request: new Request('https://example.test/api/reports/paid-off-loans?skip_loan_types=1'),
      env: { DB: db } as never,
      data: { user: { id: 'admin-1', role: 'admin' } } as never,
    } as never);

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      loans: unknown[];
      loanTypes: unknown[];
      eligiblePruneYears: unknown[];
      pruneYearSummaries: unknown[];
    };

    expect(body.loans).toHaveLength(1);
    expect(body.loanTypes).toEqual([]);
    expect(body.eligiblePruneYears).toEqual([]);
    expect(body.pruneYearSummaries).toEqual([]);

    // Exactly 1 query executed (no loan_types scan, no pruneAggRes GROUP BY scan)
    expect(executedSqls).toHaveLength(1);
    const sql = executedSqls[0];
    expect(sql).not.toMatch(/GROUP\s+BY/i);
    expect(sql).not.toMatch(/LOWER\s*\(\s*l\.status\s*\)/i);
    expect(sql).not.toMatch(/\bloan_schedules\b|\bloan_repayments\b|\baudit_logs\b/i);
    expect(sql).toMatch(/l\.status\s+IN\s*\(/i);
  });
});

describe('pruneArchivedLoanMonthlySummaryInD1 single-pass read optimization', () => {
  it('consolidates reads into 1 single SELECT on loans before executing chunked batch updates', async () => {
    const { db, executedSqls, batchCalls } = createMockD1({
      loansRows: [
        {
          id: 'loan-paid-2024',
          member_id: 'mem-1',
          loan_type_code: 'REGULER',
          status: 'paid',
          amount: 6000000,
          principal_amount: 6000000,
          tenor: 6,
          agreed_tenor_months: 6,
          disbursed_at: '2024-01-10',
          approved_at: '2024-01-10',
          transaction_date: '2024-01-10',
          created_at: '2024-01-10T00:00:00.000Z',
          first_due_period: '2024-02',
          monthly_installment: 1000000,
          last_installment_amount: 1000000,
          paid_terms_count: 6,
          paid_principal: 6000000,
          remaining_principal: 0,
          closed_at: '2024-07-10',
          payment_history_json: '[]',
          monthly_summary_json: JSON.stringify({ '2024-02': 1000000 }),
          yearly_summary_json: JSON.stringify({ '2024': 6000000 }),
        },
        {
          id: 'loan-active-2026',
          member_id: 'mem-2',
          loan_type_code: 'REGULER',
          status: 'active',
          amount: 12000000,
          principal_amount: 12000000,
          tenor: 12,
          agreed_tenor_months: 12,
          disbursed_at: '2026-01-10',
          approved_at: '2026-01-10',
          transaction_date: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
        },
      ],
    });

    const result = await pruneArchivedLoanMonthlySummaryInD1(db, 2024);

    expect(result).toEqual({
      year: 2024,
      activeLoansInYear: 0,
      prunedLoansCount: 1,
      blocked: false,
    });
    expect(executedSqls).toHaveLength(1);
    expect(executedSqls[0]).not.toMatch(/LOWER\s*\(\s*status\s*\)/i);
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0][0].sql).toMatch(/SET\s+monthly_summary_json\s*=\s*'\{\}'/i);
  });

  it('blocks pruning in 1 read pass when an active loan exists in target year', async () => {
    const { db, executedSqls, batchCalls } = createMockD1({
      loansRows: [
        {
          id: 'loan-active-2025',
          member_id: 'mem-1',
          status: 'ACTIVE',
          disbursed_at: '2025-03-10',
          monthly_summary_json: '{}',
        },
      ],
    });

    const result = await pruneArchivedLoanMonthlySummaryInD1(db, 2025);

    expect(result).toEqual({
      year: 2025,
      activeLoansInYear: 1,
      prunedLoansCount: 0,
      blocked: true,
    });
    expect(executedSqls).toHaveLength(1);
    expect(batchCalls).toHaveLength(0);
  });
});
