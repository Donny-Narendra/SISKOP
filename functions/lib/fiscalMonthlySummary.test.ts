import { describe, it, expect } from 'vitest';
import {
  analyzeFlexibleCreditsForPeriod,
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  ensureFiscalSummariesFresh,
  getMonthDateBounds,
  markFiscalMonthDirtySafe,
  parseFiscalYearMonth,
  pickEarliestDate,
  recalculateFiscalSummariesFrom,
  type FiscalMonthlySummaryRow,
  type FlexibleCreditSummaryQueryRow,
} from './fiscalMonthlySummary';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface MockDataset {
  fiscalMonthlySummaries: FiscalMonthlySummaryRow[];
  monthlyClosings: Array<{
    fiscal_year: number;
    period_month: number;
    closing_cash_balance: number;
  }>;
  cashFlow: Array<{
    id: string;
    direction: string;
    amount: number;
    category: string;
    reference_id: string | null;
    description: string | null;
    transaction_date: string | null;
    created_at: string;
  }>;
  sales: Array<{
    id: string;
    sale_number: string | null;
    member_id: string | null;
    total_amount: number;
    paid_cash: number;
    paid_credit: number;
    sale_status: string;
    transaction_date: string | null;
    created_at: string;
  }>;
  saleItems: Array<{
    sale_id: string;
    qty: number;
    item_buy_price: number;
    master_buy_price: number | null;
    eff_date: string;
  }>;
  loans: Array<{
    id: string;
    loan_number: string | null;
    member_id: string;
    refinanced_loan_id: string | null;
    topup_settlement_amount: number | null;
    amount: number;
    principal_amount: number;
    cost_price?: number | null;
    markup_amount?: number | null;
    sisa_pinjaman: number | null;
    remaining_principal?: number | null;
    paid_principal?: number | null;
    status: string;
    transaction_date: string | null;
    disbursed_at: string | null;
    start_date: string | null;
    approved_at: string | null;
    created_at: string;
    notes: string | null;
    payment_history_json?: string | null;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
  }>;
  loanRepayments: Array<{
    id: string;
    loan_id: string;
    schedule_id: string | null;
    amount_paid: number;
    principal_portion: number;
    margin_portion: number;
    period_year: number | null;
    period_month: number | null;
    transaction_date: string | null;
    payment_date: string | null;
    payment_method: string | null;
    receipt_number: string | null;
    notes: string | null;
    created_at: string;
    sched_target_amount: number | null;
    sched_margin_portion: number | null;
    sched_paid_amount: number | null;
    sched_status: string | null;
    loan_amount: number | null;
    loan_principal_amount: number | null;
    loan_cost_price: number | null;
    loan_markup_amount: number | null;
  }>;
  opnameAdjustments: Array<{
    id: string;
    qty_in: number;
    qty_out: number;
    unit_cost: number;
    created_at: string;
  }>;
  depositTransactions: Array<{
    member_deposit_id: string;
    transaction_type: string;
    amount: number;
    for_year: number | null;
    for_month: number | null;
    transaction_date: string | null;
    created_at: string;
  }>;
  memberDeposits: Array<{
    id: string;
    balance: number;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
    created_at: string;
  }>;
  storeCreditPayments: Array<{
    sale_id: string | null;
    member_id: string | null;
    amount: number;
    sale_member_id: string | null;
    eff_date: string;
    created_at: string;
  }>;
  purchases: Array<{
    total_amount: number;
    payment_status: string;
    eff_date: string;
    created_at: string;
  }>;
  flexibleCredits: FlexibleCreditSummaryQueryRow[];
}

function createEmptyDataset(): MockDataset {
  return {
    fiscalMonthlySummaries: [],
    monthlyClosings: [],
    cashFlow: [],
    sales: [],
    saleItems: [],
    loans: [],
    loanRepayments: [],
    opnameAdjustments: [],
    depositTransactions: [],
    memberDeposits: [],
    storeCreditPayments: [],
    purchases: [],
    flexibleCredits: [],
  };
}

function createMockDb(
  seed?: Partial<MockDataset>,
  options?: { throwOnPrepare?: boolean }
) {
  const data: MockDataset = { ...createEmptyDataset(), ...seed };
  const queries: RecordedQuery[] = [];
  const batchedCalls: RecordedQuery[] = [];
  const runCalls: RecordedQuery[] = [];

  function resolveFirst(sql: string, bindings: unknown[]): unknown {
    if (
      sql.includes('FROM fiscal_monthly_summaries') &&
      sql.includes('WHERE fiscal_year = ? AND period_month = ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return (
        data.fiscalMonthlySummaries.find(
          (r) => r.fiscal_year === fy && r.period_month === pm
        ) ?? null
      );
    }

    if (sql.includes('FROM monthly_closings') && sql.includes('WHERE fiscal_year = ? AND period_month = ?')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return (
        data.monthlyClosings.find(
          (r) => r.fiscal_year === fy && r.period_month === pm
        ) ?? null
      );
    }

    if (sql.includes('SUM(monthly_net_shu)') && sql.includes('FROM fiscal_monthly_summaries')) {
      const fy = Number(bindings[0]);
      const ltMonth = Number(bindings[1]);
      const ytdSum = data.fiscalMonthlySummaries
        .filter((r) => r.fiscal_year === fy && r.period_month < ltMonth)
        .reduce((sum, r) => sum + r.monthly_net_shu, 0);
      return { ytd_sum: ytdSum };
    }

    return null;
  }

  function resolveAll(sql: string, bindings: unknown[]): unknown[] {
    if (sql.includes('FROM fiscal_monthly_summaries') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      return data.fiscalMonthlySummaries
        .filter((r) => r.fiscal_year === fy)
        .sort((a, b) => a.period_month - b.period_month);
    }

    if (
      sql.includes('FROM cash_flow') &&
      (sql.includes('BETWEEN ? AND ?') || (sql.includes('transaction_date >= ?') && sql.includes('transaction_date <= ?')))
    ) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.cashFlow
        .map((r) => ({
          ...r,
          eff_date: r.transaction_date || r.created_at.slice(0, 10),
        }))
        .filter((r) => r.eff_date >= start && r.eff_date <= end);
    }

    if (sql.includes('FROM cash_flow') && sql.includes('< ?')) {
      const cutoff = String(bindings[0]);
      return data.cashFlow.filter((r) => {
        const d = r.transaction_date || r.created_at.slice(0, 10);
        return d < cutoff;
      });
    }

    if (sql.includes('JOIN sale_items si') || sql.includes('FROM sale_items si')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.saleItems.filter((si) => si.eff_date >= start && si.eff_date <= end);
    }

    if (
      sql.includes('FROM sales s') &&
      (sql.includes('BETWEEN ? AND ?') || (sql.includes('s.transaction_date >= ?') && sql.includes('s.transaction_date <= ?')))
    ) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.sales
        .filter((s) => s.sale_status.toLowerCase() === 'completed')
        .map((s) => ({
          ...s,
          eff_date: s.transaction_date || s.created_at.slice(0, 10),
        }))
        .filter((s) => s.eff_date >= start && s.eff_date <= end);
    }

    if (sql.includes('FROM sales') && sql.includes('paid_credit > 0')) {
      const end = String(bindings[0]);
      return data.sales
        .filter((s) => s.sale_status.toLowerCase() === 'completed' && s.paid_credit > 0)
        .map((s) => ({
          ...s,
          eff_date: s.transaction_date || s.created_at.slice(0, 10),
        }))
        .filter((s) => s.eff_date <= end);
    }

    if (sql.includes('FROM sales') && sql.includes('< ?')) {
      const cutoff = String(bindings[0]);
      return data.sales.filter((s) => {
        const d = s.transaction_date || s.created_at.slice(0, 10);
        return s.sale_status.toLowerCase() === 'completed' && s.paid_cash > 0 && d < cutoff;
      });
    }

    if (sql.includes('FROM loans') && !sql.includes('loan_repayments')) {
      return data.loans;
    }

    if (sql.includes('FROM loan_repayments lr')) {
      return data.loanRepayments;
    }

    if (sql.includes('FROM stock_opname_adjustments')) {
      const start = String(bindings[0]).slice(0, 10);
      const end = String(bindings[1]).slice(0, 10);
      return data.opnameAdjustments.filter((adj) => {
        const d = adj.created_at.slice(0, 10);
        return d >= start && d <= end;
      });
    }

    if (sql.includes('FROM deposit_transactions')) {
      return data.depositTransactions;
    }

    if (sql.includes('FROM member_deposits')) {
      return data.memberDeposits;
    }

    if (sql.includes('FROM store_credit_payments scp')) {
      const end = String(bindings[0]);
      return data.storeCreditPayments.filter((p) => p.eff_date <= end);
    }

    if (sql.includes('FROM purchases')) {
      const end = String(bindings[0]);
      return data.purchases.filter(
        (p) => p.payment_status.toLowerCase() !== 'paid' && p.eff_date <= end
      );
    }

    if (sql.includes('FROM flexible_credits')) {
      return data.flexibleCredits;
    }

    return [];
  }

  function applyWrite(sql: string, bindings: unknown[]) {
    if (sql.includes('INSERT INTO fiscal_monthly_summaries')) {
      const row: FiscalMonthlySummaryRow = {
        fiscal_year: Number(bindings[0]),
        period_month: Number(bindings[1]),
        opening_cash: Number(bindings[2]),
        cash_in: Number(bindings[3]),
        cash_out: Number(bindings[4]),
        closing_cash: Number(bindings[5]),
        closing_loan_receivable: Number(bindings[6]),
        closing_bon_receivable: Number(bindings[7]),
        closing_member_savings: Number(bindings[8]),
        closing_supplier_debt: Number(bindings[9]),
        monthly_revenue: Number(bindings[10]),
        monthly_cogs: Number(bindings[11]),
        monthly_loan_margin: Number(bindings[12]),
        monthly_expenses: Number(bindings[13]),
        monthly_net_shu: Number(bindings[14]),
        ytd_net_shu: Number(bindings[15]),
        needs_recalc: 0,
        updated_at: String(bindings[16]),
      };
      const idx = data.fiscalMonthlySummaries.findIndex(
        (r) => r.fiscal_year === row.fiscal_year && r.period_month === row.period_month
      );
      if (idx >= 0) {
        data.fiscalMonthlySummaries[idx] = row;
      } else {
        data.fiscalMonthlySummaries.push(row);
      }
    }
  }

  interface MockPreparedStmt {
    _sql: string;
    _bindings: unknown[];
    bind: (...args: unknown[]) => MockPreparedStmt;
    first: <T = unknown>() => Promise<T | null>;
    run: () => Promise<{ success: boolean; meta: { changes: number } }>;
    all: <T = unknown>() => Promise<{ results: T[]; success: boolean }>;
  }

  const db = {
    prepare(sql: string) {
      if (options?.throwOnPrepare) {
        throw new Error('Simulated D1 failure');
      }

      const entry: RecordedQuery = { sql, bindings: [] };
      queries.push(entry);

      const stmt: MockPreparedStmt = {
        _sql: sql,
        _bindings: entry.bindings,
        bind(...args: unknown[]) {
          entry.bindings = args;
          stmt._bindings = args;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          return resolveFirst(sql, entry.bindings) as T | null;
        },
        async run() {
          runCalls.push({ sql, bindings: [...entry.bindings] });
          applyWrite(sql, entry.bindings);
          return { success: true, meta: { changes: 1 } };
        },
        async all<T = unknown>() {
          return { results: resolveAll(sql, entry.bindings) as T[], success: true };
        },
      };

      return stmt;
    },
    async batch(statements: MockPreparedStmt[]) {
      const results = [];
      for (const s of statements) {
        batchedCalls.push({ sql: s._sql, bindings: [...s._bindings] });
        applyWrite(s._sql, s._bindings);
        results.push({ success: true, meta: { changes: 1 } });
      }
      return results;
    },
  };

  return {
    db: db as unknown as D1Database,
    data,
    queries,
    batchedCalls,
    runCalls,
  };
}

function makeSummaryRow(
  fiscalYear: number,
  periodMonth: number,
  overrides?: Partial<FiscalMonthlySummaryRow>
): FiscalMonthlySummaryRow {
  return {
    fiscal_year: fiscalYear,
    period_month: periodMonth,
    opening_cash: 0,
    cash_in: 0,
    cash_out: 0,
    closing_cash: 0,
    closing_loan_receivable: 0,
    closing_bon_receivable: 0,
    closing_member_savings: 0,
    closing_supplier_debt: 0,
    monthly_revenue: 0,
    monthly_cogs: 0,
    monthly_loan_margin: 0,
    monthly_expenses: 0,
    monthly_net_shu: 0,
    ytd_net_shu: 0,
    needs_recalc: 0,
    updated_at: '2026-04-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('functions/lib/fiscalMonthlySummary', () => {
  describe('pure date helpers', () => {
    it('pickEarliestDate mengabaikan null/undefined/invalid, menangani ISO timestamp, dan memilih tanggal terawal', () => {
      expect(
        pickEarliestDate(
          null,
          undefined,
          '',
          'invalid-date',
          '2026-02-31',
          '2026-13-01',
          '2026-05-12',
          '2026-04-02T10:00:00.000Z',
          '2026-04-05'
        )
      ).toBe('2026-04-02');

      expect(pickEarliestDate(null, undefined, 'bukan-tanggal')).toBeNull();
    });

    it('parseFiscalYearMonth dan getMonthDateBounds memvalidasi batas tahun fiskal dan akhir bulan', () => {
      expect(parseFiscalYearMonth('2026-04-02T10:00:00.000Z')).toEqual({
        fiscalYear: 2026,
        periodMonth: 4,
      });
      expect(parseFiscalYearMonth('1999-12-31')).toBeNull();
      expect(parseFiscalYearMonth('2026-02-30')).toBeNull();
      expect(parseFiscalYearMonth(null)).toBeNull();

      expect(getMonthDateBounds(2024, 2)).toEqual({
        startDate: '2024-02-01',
        endDate: '2024-02-29',
      });
      expect(getMonthDateBounds(2026, 2)).toEqual({
        startDate: '2026-02-01',
        endDate: '2026-02-28',
      });
    });
  });

  describe('dirty-flag SQL builders', () => {
    it('buildMarkFiscalMonthDirtyStmt menghasilkan UPDATE dengan AND needs_recalc = 0 dan binding yang benar', () => {
      const { db, queries } = createMockDb();
      const fixedNow = '2026-12-11T06:00:00.000Z';

      const stmt = buildMarkFiscalMonthDirtyStmt(db, '2026-04-18T14:30:00.000Z', fixedNow);
      expect(stmt).not.toBeNull();
      expect(queries).toHaveLength(1);
      expect(queries[0].sql).toContain('UPDATE fiscal_monthly_summaries SET needs_recalc = 1');
      expect(queries[0].sql).toContain('AND needs_recalc = 0');
      expect(queries[0].sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
      expect(queries[0].bindings).toEqual([fixedNow, 2026, 2026, 4]);

      expect(buildMarkFiscalMonthDirtyStmt(db, null)).toBeNull();
      expect(buildMarkFiscalMonthDirtyStmt(db, 'invalid-date')).toBeNull();
      expect(buildMarkFiscalMonthDirtyStmt(db, '1995-05-01')).toBeNull();
      expect(queries).toHaveLength(1);
    });

    it('buildMarkAllFiscalMonthsDirtyStmt & markFiscalMonthDirtySafe bekerja aman tanpa melempar error', async () => {
      const { db, queries } = createMockDb();
      const fixedNow = '2026-12-11T06:10:00.000Z';

      buildMarkAllFiscalMonthsDirtyStmt(db, fixedNow);
      expect(queries[0].sql).toContain('UPDATE fiscal_monthly_summaries SET needs_recalc = 1');
      expect(queries[0].sql).toContain('WHERE needs_recalc = 0');
      expect(queries[0].bindings).toEqual([fixedNow]);

      const failingMock = createMockDb(undefined, { throwOnPrepare: true });
      await expect(markFiscalMonthDirtySafe(failingMock.db, '2026-04-10')).resolves.toBeUndefined();
    });
  });

  describe('ensureFiscalSummariesFresh cache-hit path', () => {
    it('mengembalikan recalculatedFromMonth = null dan ZERO scan transaksi saat bulan 1..4 bersih', async () => {
      const { db, queries, batchedCalls } = createMockDb({
        fiscalMonthlySummaries: [
          makeSummaryRow(2026, 1, { closing_cash: 10_000_000, monthly_net_shu: 100_000, ytd_net_shu: 100_000 }),
          makeSummaryRow(2026, 2, { opening_cash: 10_000_000, closing_cash: 12_000_000, monthly_net_shu: 200_000, ytd_net_shu: 300_000 }),
          makeSummaryRow(2026, 3, { opening_cash: 12_000_000, closing_cash: 15_000_000, monthly_net_shu: 300_000, ytd_net_shu: 600_000 }),
          makeSummaryRow(2026, 4, { opening_cash: 15_000_000, closing_cash: 18_000_000, monthly_net_shu: 400_000, ytd_net_shu: 1_000_000 }),
        ],
      });

      const res = await ensureFiscalSummariesFresh(db, 2026, 4);

      expect(res.recalculatedFromMonth).toBeNull();
      expect(res.summariesByMonth.size).toBe(4);
      expect(res.summariesByMonth.get(4)?.closing_cash).toBe(18_000_000);
      expect(res.summariesByMonth.get(4)?.ytd_net_shu).toBe(1_000_000);

      expect(queries).toHaveLength(1);
      expect(queries[0].sql).toContain('FROM fiscal_monthly_summaries WHERE fiscal_year = ?');
      expect(queries.some((q) => q.sql.includes('cash_flow'))).toBe(false);
      expect(queries.some((q) => q.sql.includes('sales'))).toBe(false);
      expect(queries.some((q) => q.sql.includes('loans'))).toBe(false);
      expect(queries.some((q) => q.sql.includes('deposit_transactions'))).toBe(false);
      expect(batchedCalls).toHaveLength(0);
    });
  });

  describe('ensureFiscalSummariesFresh cascade recalculate path', () => {
    it('menjalankan cascade dari bulan kotor (bulan 2..3), roll-forward kas, akumulasi YTD SHU, neraca, dan ON CONFLICT DO UPDATE', async () => {
      const { db, batchedCalls } = createMockDb({
        fiscalMonthlySummaries: [
          makeSummaryRow(2026, 1, {
            opening_cash: 50_000_000,
            cash_in: 5_000_000,
            cash_out: 2_000_000,
            closing_cash: 53_000_000,
            monthly_net_shu: 1_200_000,
            ytd_net_shu: 1_200_000,
            needs_recalc: 0,
          }),
          makeSummaryRow(2026, 2, {
            opening_cash: 0,
            closing_cash: 0,
            needs_recalc: 1,
          }),
        ],
        cashFlow: [
          {
            id: 'cf-m2-in',
            direction: 'in',
            amount: 3_000_000,
            category: 'setoran_simpanan',
            reference_id: null,
            description: 'Setoran Februari',
            transaction_date: '2026-02-10',
            created_at: '2026-02-10T03:00:00.000Z',
          },
          {
            id: 'cf-m2-opex',
            direction: 'out',
            amount: 500_000,
            category: 'beban_operasional',
            reference_id: null,
            description: 'Listrik Feb',
            transaction_date: '2026-02-15',
            created_at: '2026-02-15T03:00:00.000Z',
          },
          {
            id: 'cf-m3-out',
            direction: 'out',
            amount: 1_000_000,
            category: 'beban_operasional',
            reference_id: null,
            description: 'ATK Mar',
            transaction_date: '2026-03-05',
            created_at: '2026-03-05T03:00:00.000Z',
          },
        ],
        sales: [
          {
            id: 'sale-m2',
            sale_number: 'POS-0201',
            member_id: 'mem-1',
            total_amount: 2_000_000,
            paid_cash: 1_200_000,
            paid_credit: 800_000,
            sale_status: 'completed',
            transaction_date: '2026-02-20',
            created_at: '2026-02-20T04:00:00.000Z',
          },
          {
            id: 'sale-m3',
            sale_number: 'POS-0301',
            member_id: 'mem-1',
            total_amount: 3_000_000,
            paid_cash: 3_000_000,
            paid_credit: 0,
            sale_status: 'completed',
            transaction_date: '2026-03-10',
            created_at: '2026-03-10T04:00:00.000Z',
          },
        ],
        saleItems: [
          {
            sale_id: 'sale-m2',
            qty: 10,
            item_buy_price: 120_000,
            master_buy_price: 120_000,
            eff_date: '2026-02-20',
          },
          {
            sale_id: 'sale-m3',
            qty: 15,
            item_buy_price: 140_000,
            master_buy_price: 140_000,
            eff_date: '2026-03-10',
          },
        ],
        loans: [
          {
            id: 'loan-1',
            loan_number: 'PJ-001',
            member_id: 'mem-1',
            refinanced_loan_id: null,
            topup_settlement_amount: null,
            amount: 5_500_000,
            principal_amount: 5_500_000,
            cost_price: 5_000_000,
            markup_amount: 500_000,
            sisa_pinjaman: 4_400_000,
            remaining_principal: 4_400_000,
            paid_principal: 1_100_000,
            status: 'active',
            transaction_date: '2026-02-01',
            disbursed_at: '2026-02-01',
            start_date: '2026-02-01',
            approved_at: '2026-02-01',
            created_at: '2026-02-01T00:00:00.000Z',
            notes: null,
            payment_history_json: JSON.stringify([
              {
                ref: 'KW/1',
                date: '2026-03-25',
                period: '2026-03',
                kind: 'REGULAR',
                from_term: 1,
                to_term: 1,
                amount: 1_100_000,
                method: 'potong_gaji',
              },
            ]),
            monthly_summary_json: JSON.stringify({
              '2026-03': { paid: 1_100_000, remaining: 4_400_000, terms_paid: 1 },
            }),
            yearly_summary_json: '{}',
          },
        ],
        loanRepayments: [
          {
            id: 'rep-m3',
            loan_id: 'loan-1',
            schedule_id: 'sch-1',
            amount_paid: 1_100_000,
            principal_portion: 1_000_000,
            margin_portion: 100_000,
            period_year: 2026,
            period_month: 3,
            transaction_date: '2026-03-25',
            payment_date: '2026-03-25',
            payment_method: 'potong_gaji',
            receipt_number: 'KW/1',
            notes: null,
            created_at: '2026-03-25T00:00:00.000Z',
            sched_target_amount: 1_100_000,
            sched_margin_portion: 100_000,
            sched_paid_amount: 1_100_000,
            sched_status: 'paid',
            loan_amount: 5_500_000,
            loan_principal_amount: 5_500_000,
            loan_cost_price: 5_000_000,
            loan_markup_amount: 500_000,
          },
        ],
        opnameAdjustments: [
          {
            id: 'opn-m2',
            qty_in: 2,
            qty_out: 1,
            unit_cost: 50_000,
            created_at: '2026-02-28T05:00:00.000Z',
          },
        ],
        depositTransactions: [
          {
            member_deposit_id: 'md-1',
            transaction_type: 'deposit',
            amount: 3_000_000,
            for_year: 2026,
            for_month: 2,
            transaction_date: '2026-02-10',
            created_at: '2026-02-10T03:00:00.000Z',
          },
        ],
        memberDeposits: [
          {
            id: 'md-1',
            balance: 3_000_000,
            monthly_summary_json: JSON.stringify({
              '2026-02': { in: 3_000_000, out: 0, end_bal: 3_000_000, paid: true },
            }),
            created_at: '2026-01-01T00:00:00.000Z',
          },
        ],
        flexibleCredits: [
          {
            id: 'fc-bon-mem-1',
            member_id: 'mem-1',
            credit_type: 'BON_TOKO',
            total_principal_accumulated: 800_000,
            total_paid: 300_000,
            remaining_balance: 500_000,
            status: 'ACTIVE',
            opened_date: '2026-02-15',
            additions_json: JSON.stringify([
              { date: '2026-02-15', period: '2026-02', amount: 800_000, due_date: '2026-03-15', ref: 'sale-m2' },
            ]),
            installments_json: JSON.stringify([
              { installment_number: 1, date: '2026-03-15', period: '2026-03', amount: 300_000, balance_after: 500_000 },
            ]),
          },
        ],
        storeCreditPayments: [
          {
            sale_id: 'sale-m2',
            member_id: 'mem-1',
            amount: 300_000,
            sale_member_id: 'mem-1',
            eff_date: '2026-03-15',
            created_at: '2026-03-15T00:00:00.000Z',
          },
        ],
        purchases: [
          {
            total_amount: 1_500_000,
            payment_status: 'unpaid',
            eff_date: '2026-02-12',
            created_at: '2026-02-12T00:00:00.000Z',
          },
        ],
      });

      const res = await ensureFiscalSummariesFresh(db, 2026, 3);

      expect(res.recalculatedFromMonth).toBe(2);

      const m2 = res.summariesByMonth.get(2);
      const m3 = res.summariesByMonth.get(3);
      expect(m2).toBeDefined();
      expect(m3).toBeDefined();

      // Month 2: opening = 53,000,000 (from month 1), cash_in = 3,000,000 + 1,200,000 (POS), cash_out = 500,000
      expect(m2?.opening_cash).toBe(53_000_000);
      expect(m2?.cash_in).toBe(4_200_000);
      expect(m2?.cash_out).toBe(500_000);
      expect(m2?.closing_cash).toBe(56_700_000);
      // Month 2 SHU: rev 2,000,000 - cogs 1,200,000 + opname +50,000 - opex 500,000 = 350,000
      expect(m2?.monthly_revenue).toBe(2_000_000);
      expect(m2?.monthly_cogs).toBe(1_200_000);
      expect(m2?.monthly_expenses).toBe(500_000);
      expect(m2?.monthly_net_shu).toBe(350_000);
      expect(m2?.ytd_net_shu).toBe(1_550_000); // 1,200,000 (M1) + 350,000 (M2)
      // Month 2 Neraca positions as-of 2026-02-28: loan 5,500,000 (rep-m3 is after M2), bon 800,000, savings 3,000,000, supplier 1,500,000
      expect(m2?.closing_loan_receivable).toBe(5_500_000);
      expect(m2?.closing_bon_receivable).toBe(800_000);
      expect(m2?.closing_member_savings).toBe(3_000_000);
      expect(m2?.closing_supplier_debt).toBe(1_500_000);
      expect(m2?.needs_recalc).toBe(0);

      // Month 3: opening = 56,700,000 (from month 2), cash_in = 3,000,000 (POS), cash_out = 1,000,000
      expect(m3?.opening_cash).toBe(56_700_000);
      expect(m3?.cash_in).toBe(3_000_000);
      expect(m3?.cash_out).toBe(1_000_000);
      expect(m3?.closing_cash).toBe(58_700_000);
      // Month 3 SHU: rev 3,000,000 - cogs 2,100,000 + loan_margin 100,000 - opex 1,000,000 = 0
      expect(m3?.monthly_revenue).toBe(3_000_000);
      expect(m3?.monthly_cogs).toBe(2_100_000);
      expect(m3?.monthly_loan_margin).toBe(100_000);
      expect(m3?.monthly_expenses).toBe(1_000_000);
      expect(m3?.monthly_net_shu).toBe(0);
      expect(m3?.ytd_net_shu).toBe(1_550_000);
      // Month 3 Neraca positions as-of 2026-03-31: loan 4,400,000, bon 500,000 (800k - 300k paid)
      expect(m3?.closing_loan_receivable).toBe(4_400_000);
      expect(m3?.closing_bon_receivable).toBe(500_000);
      expect(m3?.needs_recalc).toBe(0);

      // Persisted statements check
      expect(batchedCalls).toHaveLength(2);
      for (const call of batchedCalls) {
        expect(call.sql).toContain('ON CONFLICT(fiscal_year, period_month) DO UPDATE SET');
        expect(call.sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
      }
    });
  });

  describe('cross-year Jan/Dec boundary anchor', () => {
    it('recalculateFiscalSummariesFrom(db, 2027, 1, 1) meneruskan closing_cash dari fiscal_monthly_summaries (2026, 12) dan mereset YTD SHU', async () => {
      const { db } = createMockDb({
        fiscalMonthlySummaries: [
          makeSummaryRow(2026, 12, {
            closing_cash: 120_000_000,
            ytd_net_shu: 24_000_000,
          }),
        ],
        cashFlow: [
          {
            id: 'cf-2027-01',
            direction: 'in',
            amount: 5_000_000,
            category: 'setoran_simpanan',
            reference_id: null,
            description: 'Setoran Jan 2027',
            transaction_date: '2027-01-05',
            created_at: '2027-01-05T02:00:00.000Z',
          },
          {
            id: 'cf-2027-01-opex',
            direction: 'out',
            amount: 750_000,
            category: 'beban_operasional',
            reference_id: null,
            description: 'Beban Jan 2027',
            transaction_date: '2027-01-12',
            created_at: '2027-01-12T02:00:00.000Z',
          },
        ],
      });

      const rows = await recalculateFiscalSummariesFrom(db, 2027, 1, 1);

      expect(rows).toHaveLength(1);
      expect(rows[0].fiscal_year).toBe(2027);
      expect(rows[0].period_month).toBe(1);
      expect(rows[0].opening_cash).toBe(120_000_000);
      expect(rows[0].cash_in).toBe(5_000_000);
      expect(rows[0].cash_out).toBe(750_000);
      expect(rows[0].closing_cash).toBe(124_250_000);
      expect(rows[0].monthly_net_shu).toBe(-750_000);
      expect(rows[0].ytd_net_shu).toBe(-750_000);
    });

    it('recalculateFiscalSummariesFrom(db, 2027, 1, 1) jatuh ke monthly_closings (2026, 12) dan melipat SALDO_AWAL pada 2027-01-01 ke opening_cash', async () => {
      const { db } = createMockDb({
        monthlyClosings: [
          {
            fiscal_year: 2026,
            period_month: 12,
            closing_cash_balance: 85_000_000,
          },
        ],
        cashFlow: [
          {
            id: 'cf-saldo-awal',
            direction: 'in',
            amount: 15_000_000,
            category: 'SALDO_AWAL_SIMPANAN',
            reference_id: null,
            description: 'Saldo Awal 2027',
            transaction_date: '2027-01-01',
            created_at: '2027-01-01T00:00:00.000Z',
          },
          {
            id: 'cf-jan-in',
            direction: 'in',
            amount: 2_500_000,
            category: 'setoran_simpanan',
            reference_id: null,
            description: 'Setoran Rutin',
            transaction_date: '2027-01-10',
            created_at: '2027-01-10T00:00:00.000Z',
          },
        ],
      });

      const rows = await recalculateFiscalSummariesFrom(db, 2027, 1, 1);

      expect(rows).toHaveLength(1);
      expect(rows[0].opening_cash).toBe(100_000_000);
      expect(rows[0].cash_in).toBe(2_500_000);
      expect(rows[0].cash_out).toBe(0);
      expect(rows[0].closing_cash).toBe(102_500_000);
    });

    it('menghitung closing_bon_receivable lintas bulan dari flexible_credits tanpa double-counting sales/store_credit_payments', async () => {
      const fcRows: FlexibleCreditSummaryQueryRow[] = [
        {
          id: 'fc-bon-m2-1',
          member_id: 'mem-fc-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-02-10',
          closed_at: null,
          total_principal_accumulated: 1_100_000,
          total_paid: 400_000,
          remaining_balance: 700_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-02-10', period: '2026-02', amount: 800_000, due_date: '2026-03-10', ref: 'sale-fc-m2' },
            { seq: 2, date: '2026-03-05', period: '2026-03', amount: 300_000, due_date: '2026-04-05', ref: 'sale-fc-m3' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-20', period: '2026-03', amount: 400_000, balance_after: 700_000, ref: 'ANG-BON-M3' },
          ]),
        },
        {
          id: 'fc-bs-m2-1',
          member_id: 'mem-fc-2',
          credit_type: 'BAYAR_SENDIRI',
          opened_date: '2026-02-12',
          closed_at: null,
          total_principal_accumulated: 1_000_000,
          total_paid: 250_000,
          remaining_balance: 750_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-02-12', period: '2026-02', amount: 1_000_000, due_date: '2026-04-12', ref: 'BS-01' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-12', period: '2026-03', amount: 250_000, balance_after: 750_000, ref: 'ANG-BS-01' },
          ]),
        },
      ];

      const { db } = createMockDb({
        fiscalMonthlySummaries: [
          makeSummaryRow(2026, 1, { closing_cash: 10_000_000, needs_recalc: 0 }),
        ],
        sales: [
          {
            id: 'sale-fc-m2',
            sale_number: 'POS-FC-M2',
            member_id: 'mem-fc-1',
            total_amount: 800_000,
            paid_cash: 0,
            paid_credit: 800_000,
            sale_status: 'completed',
            transaction_date: '2026-02-10',
            created_at: '2026-02-10T03:00:00.000Z',
          },
        ],
        flexibleCredits: fcRows,
      });

      const rows = await recalculateFiscalSummariesFrom(db, 2026, 2, 3);
      expect(rows).toHaveLength(2);
      // Bulan 2 (per 2026-02-28): baru penambahan 800k
      expect(rows[0].period_month).toBe(2);
      expect(rows[0].closing_bon_receivable).toBe(800_000);
      // Bulan 3 (per 2026-03-31): 800k + 300k - 400k = 700k (tidak terdobel dengan sales.paid_credit)
      expect(rows[1].period_month).toBe(3);
      expect(rows[1].closing_bon_receivable).toBe(700_000);

      const m3Analysis = analyzeFlexibleCreditsForPeriod(fcRows, '2026-03-31', '2026-03-01');
      expect(m3Analysis.byType.BON_TOKO.totalRemainingAsOf).toBe(700_000);
      expect(m3Analysis.byType.BAYAR_SENDIRI.totalRemainingAsOf).toBe(750_000);
    });
  });
});
