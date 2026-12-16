import { describe, it, expect, vi, afterEach } from 'vitest';
import * as auditLib from '../../lib/audit';
import type {
  FiscalMonthlySummaryRow,
  FlexibleCreditSummaryQueryRow,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction, AuthUser, UserRole } from '../../lib/types';
import { onRequestGet } from './financial';
import { onRequestPost } from './financial/recalculate';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface MockFinancialDataset {
  fiscalMonthlySummaries: FiscalMonthlySummaryRow[];
  monthlyClosings: Array<{
    fiscal_year: number;
    period_month: number;
    cutoff_date: string;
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
    subtotal: number;
    discount: number;
    total_amount: number;
    paid_cash: number;
    paid_deposit: number;
    paid_credit: number;
    payment_scheme: string;
    sale_status: string;
    transaction_date: string | null;
    created_at: string;
    member_nrp?: string | null;
    member_nama?: string | null;
  }>;
  saleItems: Array<{
    sale_id: string;
    product_id: string | null;
    product_name: string;
    qty: number;
    price: number;
    item_buy_price: number;
    product_master_name: string | null;
    master_buy_price: number | null;
    category_name: string;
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
    sisa_pinjaman: number | null;
    status: string;
    transaction_date: string | null;
    disbursed_at: string | null;
    start_date: string | null;
    approved_at: string | null;
    created_at: string;
    notes: string | null;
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
    sched_period_number: number | null;
    sched_target_amount: number | null;
    sched_principal_portion: number | null;
    sched_margin_portion: number | null;
    sched_paid_amount: number | null;
    sched_status: string | null;
    loan_number: string | null;
    member_id: string | null;
    loan_amount: number | null;
    loan_principal_amount: number | null;
    loan_cost_price: number | null;
    loan_markup_amount: number | null;
    loan_item_description: string | null;
    loan_status: string | null;
    member_nrp: string | null;
    member_nama: string | null;
  }>;
  opnameAdjustments: Array<{
    id: string;
    product_id: string;
    reference_no: string;
    qty_in: number;
    qty_out: number;
    unit_cost: number;
    total_value: number;
    notes: string | null;
    created_at: string;
    product_name: string | null;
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
    created_at: string;
  }>;
  products: Array<{
    id: string;
    stock: number;
    buy_price: number;
    is_active: number;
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
  failedDebitTransactions: Array<{
    failed_debit_id: string;
    tx_type: string;
    amount: number;
    eff_date: string;
  }>;
  failedDebits: Array<{
    id: string;
    total_principal: number;
    total_paid: number;
    remaining_balance: number;
    eff_date: string;
  }>;
  flexibleCredits: FlexibleCreditSummaryQueryRow[];
  fiscalYearClosings: Array<Record<string, unknown>>;
}

function createEmptyDataset(): MockFinancialDataset {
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
    products: [],
    storeCreditPayments: [],
    purchases: [],
    failedDebitTransactions: [],
    failedDebits: [],
    flexibleCredits: [],
    fiscalYearClosings: [],
  };
}

function createMockDb(seed?: Partial<MockFinancialDataset>) {
  const data: MockFinancialDataset = { ...createEmptyDataset(), ...seed };
  const queries: RecordedQuery[] = [];
  const batchedCalls: RecordedQuery[] = [];

  function resolveFirst(sql: string, bindings: unknown[]): unknown {
    if (
      sql.includes('FROM monthly_closings') &&
      sql.includes('WHERE fiscal_year = ? AND period_month = ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return (
        data.monthlyClosings.find(
          (r) => r.fiscal_year === fy && r.period_month === pm
        ) ?? null
      );
    }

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

    if (sql.includes('SUM(monthly_net_shu)') && sql.includes('FROM fiscal_monthly_summaries')) {
      const fy = Number(bindings[0]);
      const ltMonth = Number(bindings[1]);
      const ytdSum = data.fiscalMonthlySummaries
        .filter((r) => r.fiscal_year === fy && r.period_month < ltMonth)
        .reduce((sum, r) => sum + r.monthly_net_shu, 0);
      return { ytd_sum: ytdSum };
    }

    if (sql.includes('FROM purchases') && sql.includes('SUM(total_amount)')) {
      const end = String(bindings[0]);
      const unpaidDebt = data.purchases
        .filter((p) => p.payment_status.toLowerCase() !== 'paid' && p.eff_date <= end)
        .reduce((sum, p) => sum + p.total_amount, 0);
      return { unpaid_debt: unpaidDebt };
    }

    if (sql.includes('FROM fiscal_year_closings')) {
      const fy = Number(bindings[0]);
      return (
        data.fiscalYearClosings.find(
          (c) => Number(c.fiscal_year) === fy && String(c.status) === 'CLOSED'
        ) ?? null
      );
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

    if (sql.includes('FROM cash_flow') && sql.includes('PEMBAYARAN_TITIPAN_SHU')) {
      const end = String(bindings[0]);
      return data.cashFlow
        .filter((r) => {
          const d = r.transaction_date || r.created_at.slice(0, 10);
          return (
            String(r.direction || '').toLowerCase() === 'out' &&
            String(r.category || '').toUpperCase().trim() === 'PEMBAYARAN_TITIPAN_SHU' &&
            d <= end
          );
        })
        .map((r) => ({
          ...r,
          eff_date: r.transaction_date || r.created_at.slice(0, 10),
        }));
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
          member_nrp: s.member_nrp ?? null,
          member_nama: s.member_nama ?? null,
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

    if (sql.includes('FROM products')) {
      return data.products.filter((p) => p.is_active === 1 && p.stock > 0);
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

    if (sql.includes('FROM failed_debit_transactions')) {
      const end = String(bindings[0]);
      return data.failedDebitTransactions.filter((t) => t.eff_date <= end);
    }

    if (sql.includes('FROM failed_debits')) {
      const end = String(bindings[0]);
      return data.failedDebits.filter((fd) => fd.eff_date <= end);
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
    updated_at: '2026-10-31T00:00:00.000Z',
    ...overrides,
  };
}

function makeUser(role: UserRole | string = 'admin'): AuthUser {
  return {
    id: 'user-1',
    email: 'admin@koperasi.test',
    full_name: 'Admin Koperasi',
    role: role as UserRole,
    is_active: true,
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
  };
}

function makeContext(
  request: Request,
  db: D1Database,
  user?: AuthUser
): Parameters<AppPagesFunction>[0] {
  return {
    request,
    env: { DB: db, JWT_SECRET: 'test-secret' },
    data: user ? { user, sessionId: 'sess-1' } : {},
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('functions/api/reports/financial', () => {
  it('mode=month (2026, 10) dengan cache bersih membaca saldo awal M-1, melewati scan pre-period < startDate, dan menjaga kompatibilitas Neraca', async () => {
    const summaries: FiscalMonthlySummaryRow[] = [];
    let runningCash = 10_000_000;
    for (let m = 1; m <= 9; m++) {
      const nextCash = runningCash + 2_000_000;
      summaries.push(
        makeSummaryRow(2026, m, {
          opening_cash: runningCash,
          cash_in: 2_000_000,
          cash_out: 0,
          closing_cash: nextCash,
          monthly_net_shu: 250_000,
          ytd_net_shu: m * 250_000,
          needs_recalc: 0,
        })
      );
      runningCash = nextCash;
    }
    // Bulan 9 closing_cash = 28_000_000
    summaries.push(
      makeSummaryRow(2026, 10, {
        opening_cash: 28_000_000,
        cash_in: 1_500_000,
        cash_out: 300_000,
        closing_cash: 29_200_000,
        closing_loan_receivable: 12_000_000,
        closing_bon_receivable: 750_000,
        closing_member_savings: 35_000_000,
        closing_supplier_debt: 1_250_000,
        monthly_revenue: 1_500_000,
        monthly_cogs: 900_000,
        monthly_loan_margin: 0,
        monthly_expenses: 300_000,
        monthly_net_shu: 300_000,
        ytd_net_shu: 2_550_000,
        needs_recalc: 0,
      })
    );

    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: summaries,
      cashFlow: [
        {
          id: 'cf-oct-opex',
          direction: 'out',
          amount: 300_000,
          category: 'beban_operasional',
          reference_id: null,
          description: 'Listrik Oktober',
          transaction_date: '2026-10-12',
          created_at: '2026-10-12T04:00:00.000Z',
        },
      ],
      sales: [
        {
          id: 'sale-oct-1',
          sale_number: 'POS-1001',
          member_id: 'm-1',
          subtotal: 1_500_000,
          discount: 0,
          total_amount: 1_500_000,
          paid_cash: 1_500_000,
          paid_deposit: 0,
          paid_credit: 0,
          payment_scheme: 'cash',
          sale_status: 'completed',
          transaction_date: '2026-10-15',
          created_at: '2026-10-15T05:00:00.000Z',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-oct-1',
          product_id: 'p-1',
          product_name: 'Beras 5kg',
          qty: 10,
          price: 150_000,
          item_buy_price: 90_000,
          product_master_name: 'Beras 5kg',
          master_buy_price: 90_000,
          category_name: 'Sembako',
          eff_date: '2026-10-15',
        },
      ],
      products: [{ id: 'p-1', stock: 20, buy_price: 90_000, is_active: 1 }],
    });

    const req = new Request('https://siskop.test/api/reports/financial?mode=month&year=2026&month=10');
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as Record<string, unknown> & {
      cashFlow: Record<string, unknown>;
      balanceSheet: Record<string, unknown>;
      loanReceivableSummary: Record<string, unknown>;
      memberSavingsSummary: Record<string, unknown>;
      storeCreditSummary: Record<string, unknown>;
      shu: Record<string, unknown>;
      monthlySummaries: FiscalMonthlySummaryRow[];
    };

    // Pastikan tidak ada full scan < startDate pada cash_flow atau sales
    const hasPrePeriodCfScan = queries.some(
      (q) =>
        q.sql.includes('FROM cash_flow') &&
        q.sql.includes("COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?")
    );
    const hasPrePeriodSalesScan = queries.some(
      (q) =>
        q.sql.includes('FROM sales') &&
        q.sql.includes("COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?")
    );
    expect(hasPrePeriodCfScan).toBe(false);
    expect(hasPrePeriodSalesScan).toBe(false);

    expect(payload.startDate).toBe('2026-10-01');
    expect(payload.endDate).toBe('2026-10-31');
    expect(payload.openingBalance).toBe(28_000_000);
    expect(payload.prePeriodOpeningBalance).toBe(28_000_000);
    expect(payload.inflowTotal).toBe(1_500_000);
    expect(payload.outflowTotal).toBe(300_000);
    expect(payload.closingBalance).toBe(29_200_000);

    expect(payload.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(payload.openingBalanceSourceLabel).toBe('Saldo Akhir Bulan September 2026');
    expect(payload.recalculatedFromMonth).toBeNull();
    expect(payload.monthlySummaries).toHaveLength(10);

    expect(payload.cashFlow.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(payload.cashFlow.openingBalanceSourceLabel).toBe('Saldo Akhir Bulan September 2026');
    expect(payload.cashFlow.recalculatedFromMonth).toBeNull();
    expect(payload.openingBalanceSource).toBe('live_scan');
    expect(payload.openingBalanceArchive).toBeNull();

    // Rekonsiliasi Neraca terhadap ringkasan bulan 10 & Aktiva === Passiva
    expect(payload.loanReceivableSummary.totalLoanReceivable).toBe(12_000_000);
    expect(payload.storeCreditSummary.totalOutstandingReceivable).toBe(750_000);
    expect(payload.memberSavingsSummary.totalMemberSavings).toBe(35_000_000);
    expect(payload.unpaidSupplierDebt).toBe(1_250_000);
    expect(payload.shu.estimatedShu).toBe(300_000);
    expect(payload.balanceSheet.isBalanced).toBe(true);
    expect(payload.balanceSheet.totalCurrentAssets).toBe(payload.balanceSheet.totalPassiva);
  });

  it('startDate=2026-10-01&endDate=2026-10-31 dengan arsip monthly_closings (2026, 9) menjaga openingBalanceSource=monthly_closing dan openingBalanceArchive sembari balanceSource=FISCAL_MONTHLY_SUMMARY', async () => {
    const summaries: FiscalMonthlySummaryRow[] = [];
    for (let m = 1; m <= 10; m++) {
      summaries.push(
        makeSummaryRow(2026, m, {
          opening_cash: 45_000_000,
          closing_cash: 45_000_000,
          needs_recalc: 0,
        })
      );
    }

    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: summaries,
      monthlyClosings: [
        {
          fiscal_year: 2026,
          period_month: 9,
          cutoff_date: '2026-09-30',
          closing_cash_balance: 45_000_000,
        },
      ],
    });

    const req = new Request(
      'https://siskop.test/api/reports/financial?startDate=2026-10-01&endDate=2026-10-31'
    );
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as Record<string, unknown> & {
      cashFlow: Record<string, unknown>;
    };

    expect(
      queries.some(
        (q) =>
          q.sql.includes('FROM cash_flow') &&
          q.sql.includes("COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?")
      )
    ).toBe(false);

    expect(payload.openingBalance).toBe(45_000_000);
    expect(payload.prePeriodOpeningBalance).toBe(45_000_000);
    expect(payload.openingBalanceSource).toBe('monthly_closing');
    expect(payload.openingBalanceArchive).toEqual({
      fiscalYear: 2026,
      periodMonth: 9,
      cutoffDate: '2026-09-30',
    });
    expect(payload.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(payload.openingBalanceSourceLabel).toBe('Saldo Akhir Bulan September 2026');
    expect(payload.cashFlow.openingBalanceSource).toBe('monthly_closing');
    expect(payload.cashFlow.openingBalanceArchive).toEqual({
      fiscalYear: 2026,
      periodMonth: 9,
      cutoffDate: '2026-09-30',
    });
    expect(payload.cashFlow.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
  });

  it('Januari (2026-01-01..2026-01-31) tanpa arsip tahun lalu tidak menggandakan SALDO_AWAL dan memakai label Saldo Awal Tahun Fiskal 2026', async () => {
    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: [
        makeSummaryRow(2026, 1, {
          opening_cash: 15_000_000, // 5jt pra-2026 + 10jt SALDO_AWAL pada 2026-01-01
          cash_in: 2_000_000,
          cash_out: 0,
          closing_cash: 17_000_000,
          needs_recalc: 0,
        }),
      ],
      cashFlow: [
        {
          id: 'cf-saldo-awal-jan',
          direction: 'in',
          amount: 10_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal 2026',
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-jan-in',
          direction: 'in',
          amount: 2_000_000,
          category: 'setoran_simpanan',
          reference_id: null,
          description: 'Setoran Januari',
          transaction_date: '2026-01-10',
          created_at: '2026-01-10T03:00:00.000Z',
        },
      ],
    });

    const req = new Request(
      'https://siskop.test/api/reports/financial?startDate=2026-01-01&endDate=2026-01-31'
    );
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as Record<string, unknown>;
    expect(
      queries.some(
        (q) =>
          q.sql.includes('FROM cash_flow') &&
          q.sql.includes("COALESCE(NULLIF(transaction_date, ''), substr(created_at, 1, 10)) < ?")
      )
    ).toBe(false);
    expect(payload.prePeriodOpeningBalance).toBe(5_000_000);
    expect(payload.openingBalance).toBe(15_000_000);
    expect(payload.inflowTotal).toBe(2_000_000);
    expect(payload.closingBalance).toBe(17_000_000);
    expect(payload.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(payload.openingBalanceSourceLabel).toBe('Saldo Awal Tahun Fiskal 2026');
  });

  it('rentang tengah bulan (2026-10-05..2026-10-20) memakai LIVE_SCAN dan null openingBalanceSourceLabel', async () => {
    const summaries: FiscalMonthlySummaryRow[] = [];
    for (let m = 1; m <= 10; m++) {
      summaries.push(makeSummaryRow(2026, m, { needs_recalc: 0 }));
    }

    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: summaries,
      cashFlow: [
        {
          id: 'cf-pre',
          direction: 'in',
          amount: 4_000_000,
          category: 'setoran_simpanan',
          reference_id: null,
          description: 'Setoran awal Okt',
          transaction_date: '2026-10-02',
          created_at: '2026-10-02T03:00:00.000Z',
        },
        {
          id: 'cf-in-range',
          direction: 'in',
          amount: 1_000_000,
          category: 'setoran_simpanan',
          reference_id: null,
          description: 'Setoran tengah Okt',
          transaction_date: '2026-10-10',
          created_at: '2026-10-10T03:00:00.000Z',
        },
      ],
    });

    const req = new Request(
      'https://siskop.test/api/reports/financial?startDate=2026-10-05&endDate=2026-10-20'
    );
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as Record<string, unknown>;
    expect(
      queries.some(
        (q) =>
          q.sql.includes('FROM cash_flow') &&
          q.sql.includes('transaction_date < ?')
      )
    ).toBe(true);
    expect(payload.openingBalance).toBe(4_000_000);
    expect(payload.closingBalance).toBe(5_000_000);
    expect(payload.balanceSource).toBe('LIVE_SCAN');
    expect(payload.openingBalanceSourceLabel).toBeNull();
  });

  it('mengembalikan 401 tanpa sesi dan 400 untuk mode=month dengan parameter invalid', async () => {
    const { db } = createMockDb();

    const unauthRes = await onRequestGet(
      makeContext(new Request('https://siskop.test/api/reports/financial'), db, undefined)
    );
    expect(unauthRes.status).toBe(401);

    const badMonthRes = await onRequestGet(
      makeContext(
        new Request('https://siskop.test/api/reports/financial?mode=month&year=2026&month=13'),
        db,
        makeUser('admin')
      )
    );
    expect(badMonthRes.status).toBe(400);
  });

  it('menghitung saldo flexible_credits (BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI, SISA_KLIRING) as-of endDate tanpa double-counting tabel legacy', async () => {
    const { db } = createMockDb({
      sales: [
        {
          id: 'sale-bon-flex',
          sale_number: 'POS2603-0001',
          member_id: 'mem-1',
          subtotal: 800_000,
          discount: 0,
          total_amount: 800_000,
          paid_cash: 0,
          paid_deposit: 0,
          paid_credit: 800_000,
          payment_scheme: 'store_credit',
          sale_status: 'completed',
          transaction_date: '2026-03-05',
          created_at: '2026-03-05T03:00:00.000Z',
        },
      ],
      flexibleCredits: [
        {
          id: 'fc-bon-native-1',
          member_id: 'mem-1',
          credit_type: 'BON_TOKO',
          opened_date: '2026-03-05',
          closed_at: null,
          total_principal_accumulated: 800_000,
          total_paid: 300_000,
          remaining_balance: 500_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-03-05', period: '2026-03', amount: 800_000, due_date: '2026-04-05', ref: 'sale-bon-flex' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-18', period: '2026-03', amount: 300_000, balance_after: 500_000, ref: 'ANG-BON-01' },
          ]),
        },
        {
          id: 'fc-fd-leg-1',
          member_id: 'mem-2',
          credit_type: 'DANA_TALANGAN',
          opened_date: '2026-03-08',
          closed_at: null,
          total_principal_accumulated: 400_000,
          total_paid: 150_000,
          remaining_balance: 250_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-03-08', period: '2026-03', amount: 400_000, due_date: '2026-03-31', ref: 'TAL-01' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-19', period: '2026-03', amount: 150_000, balance_after: 250_000, ref: 'ANG-TAL-01' },
          ]),
        },
        {
          id: 'fc-bs-1',
          member_id: 'mem-3',
          credit_type: 'BAYAR_SENDIRI',
          opened_date: '2026-03-10',
          closed_at: null,
          total_principal_accumulated: 600_000,
          total_paid: 100_000,
          remaining_balance: 500_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-03-10', period: '2026-03', amount: 600_000, due_date: '2026-04-30', ref: 'BS-01' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-22', period: '2026-03', amount: 100_000, balance_after: 500_000, ref: 'ANG-BS-01' },
          ]),
        },
        {
          id: 'fc-sk-1',
          member_id: 'mem-4',
          credit_type: 'SISA_KLIRING',
          opened_date: '2026-03-02',
          closed_at: null,
          total_principal_accumulated: 200_000,
          total_paid: 50_000,
          remaining_balance: 150_000,
          status: 'ACTIVE',
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-03-02', period: '2026-03', amount: 200_000, due_date: '2026-12-31', ref: 'SK-01' },
          ]),
          installments_json: JSON.stringify([
            { installment_number: 1, date: '2026-03-25', period: '2026-03', amount: 50_000, balance_after: 150_000, ref: 'ANG-SK-01' },
          ]),
        },
      ],
      failedDebits: [
        {
          id: 'leg-1',
          total_principal: 400_000,
          total_paid: 150_000,
          remaining_balance: 250_000,
          eff_date: '2026-03-08',
        },
      ],
    });

    const req = new Request('https://siskop.test/api/reports/financial?mode=month&year=2026&month=3');
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      storeCreditSummary: {
        totalOutstandingReceivable: number;
        activeDebtorsCount: number;
        totalCreditSales: number;
        totalRepaid: number;
      };
      totalFailedDebitReceivable: number;
      flexibleCreditSummary: {
        bonTokoReceivable: number;
        danaTalanganReceivable: number;
        bayarSendiriReceivable: number;
        sisaKliringReceivable: number;
        totalFlexibleReceivable: number;
      };
      balanceSheet: {
        isBalanced: boolean;
        totalStoreCreditReceivable: number;
        totalFailedDebitReceivable: number;
      };
    };

    expect(payload.storeCreditSummary).toEqual({
      totalOutstandingReceivable: 500_000,
      activeDebtorsCount: 1,
      totalCreditSales: 800_000,
      totalRepaid: 300_000,
    });
    expect(payload.totalFailedDebitReceivable).toBe(250_000);
    expect(payload.flexibleCreditSummary).toEqual({
      bonTokoReceivable: 500_000,
      danaTalanganReceivable: 250_000,
      bayarSendiriReceivable: 500_000,
      sisaKliringReceivable: 150_000,
      totalFlexibleReceivable: 1_400_000,
    });
    expect(payload.balanceSheet.isBalanced).toBe(true);
    expect(payload.balanceSheet.totalStoreCreditReceivable).toBe(500_000);
    expect(payload.balanceSheet.totalFailedDebitReceivable).toBe(250_000);
  });
});

describe('functions/api/reports/financial/recalculate', () => {
  it('mengembalikan 401 bila belum login dan 403 bila bukan admin (kasir/operator)', async () => {
    const { db } = createMockDb();

    const unauthReq = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
      body: JSON.stringify({ fiscalYear: 2026, fromMonth: 1, toMonth: 3 }),
    });
    const unauthRes = await onRequestPost(makeContext(unauthReq, db, undefined));
    expect(unauthRes.status).toBe(401);

    const kasirReq = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
      body: JSON.stringify({ fiscalYear: 2026, fromMonth: 1, toMonth: 3 }),
    });
    const kasirRes = await onRequestPost(makeContext(kasirReq, db, makeUser('kasir')));
    expect(kasirRes.status).toBe(403);
  });

  it('mengembalikan 400 bila fromMonth > toMonth atau parameter tidak valid', async () => {
    const { db } = createMockDb();

    const rangeErrReq = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
      body: JSON.stringify({ fiscalYear: 2026, fromMonth: 8, toMonth: 5 }),
    });
    const rangeErrRes = await onRequestPost(makeContext(rangeErrReq, db, makeUser('admin')));
    expect(rangeErrRes.status).toBe(400);

    const yearErrReq = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
      body: JSON.stringify({ fiscalYear: 1990, fromMonth: 1, toMonth: 3 }),
    });
    const yearErrRes = await onRequestPost(makeContext(yearErrReq, db, makeUser('admin')));
    expect(yearErrRes.status).toBe(400);
  });

  it('menghitung ulang bulan 3..5 untuk admin, menulis audit log, dan mengembalikan 200 dengan summaries', async () => {
    const auditSpy = vi.spyOn(auditLib, 'writeAuditLog').mockResolvedValue({ written: false });

    const { db, batchedCalls } = createMockDb({
      fiscalMonthlySummaries: [
        makeSummaryRow(2026, 2, {
          opening_cash: 20_000_000,
          closing_cash: 25_000_000,
          ytd_net_shu: 1_000_000,
          needs_recalc: 0,
        }),
      ],
      cashFlow: [
        {
          id: 'cf-m3',
          direction: 'in',
          amount: 4_000_000,
          category: 'setoran_simpanan',
          reference_id: null,
          description: 'Setoran Maret',
          transaction_date: '2026-03-10',
          created_at: '2026-03-10T03:00:00.000Z',
        },
        {
          id: 'cf-m4-opex',
          direction: 'out',
          amount: 500_000,
          category: 'beban_operasional',
          reference_id: null,
          description: 'Listrik April',
          transaction_date: '2026-04-15',
          created_at: '2026-04-15T03:00:00.000Z',
        },
        {
          id: 'cf-m5',
          direction: 'in',
          amount: 1_200_000,
          category: 'setoran_simpanan',
          reference_id: null,
          description: 'Setoran Mei',
          transaction_date: '2026-05-05',
          created_at: '2026-05-05T03:00:00.000Z',
        },
      ],
    });

    const req = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fiscalYear: 2026, fromMonth: 3, toMonth: 5 }),
    });
    const res = await onRequestPost(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      success: boolean;
      fiscalYear: number;
      fromMonth: number;
      toMonth: number;
      summaries: FiscalMonthlySummaryRow[];
    };

    expect(payload.success).toBe(true);
    expect(payload.fiscalYear).toBe(2026);
    expect(payload.fromMonth).toBe(3);
    expect(payload.toMonth).toBe(5);
    expect(payload.summaries).toHaveLength(3);

    expect(payload.summaries[0].period_month).toBe(3);
    expect(payload.summaries[0].opening_cash).toBe(25_000_000);
    expect(payload.summaries[0].cash_in).toBe(4_000_000);
    expect(payload.summaries[0].closing_cash).toBe(29_000_000);

    expect(payload.summaries[1].period_month).toBe(4);
    expect(payload.summaries[1].opening_cash).toBe(29_000_000);
    expect(payload.summaries[1].cash_out).toBe(500_000);
    expect(payload.summaries[1].closing_cash).toBe(28_500_000);
    expect(payload.summaries[1].monthly_net_shu).toBe(-500_000);

    expect(payload.summaries[2].period_month).toBe(5);
    expect(payload.summaries[2].opening_cash).toBe(28_500_000);
    expect(payload.summaries[2].cash_in).toBe(1_200_000);
    expect(payload.summaries[2].closing_cash).toBe(29_700_000);
    expect(payload.summaries[2].ytd_net_shu).toBe(500_000);

    expect(batchedCalls).toHaveLength(3);
    for (const call of batchedCalls) {
      expect(call.sql).toContain('ON CONFLICT(fiscal_year, period_month) DO UPDATE SET');
      expect(call.sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
    }

    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(auditSpy).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        tableName: 'fiscal_monthly_summaries',
        recordId: '2026-3..5',
        action: 'RECALCULATE_FISCAL_SUMMARIES',
      })
    );
  });

  it('menerima POST tanpa payload (empty body) dengan default tahun dan bulan WIB berjalan', async () => {
    const { db } = createMockDb();

    const emptyReq = new Request('https://siskop.test/api/reports/financial/recalculate', {
      method: 'POST',
    });
    const res = await onRequestPost(makeContext(emptyReq, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      success: boolean;
      fromMonth: number;
      toMonth: number;
      summaries: FiscalMonthlySummaryRow[];
    };
    expect(payload.success).toBe(true);
    expect(payload.fromMonth).toBe(1);
    expect(payload.toMonth).toBeGreaterThanOrEqual(1);
    expect(payload.toMonth).toBeLessThanOrEqual(12);
    expect(payload.summaries).toHaveLength(payload.toMonth);
  });
});

describe('functions/api/reports/financial D1 Read Optimization (stamps, skip_inventory, 0 legacy, 0 double-read)', () => {
  it('action=stamps&year=2026 hanya menjalankan 2 query ringan (fiscal_monthly_summaries & fiscal_year_closings)', async () => {
    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: [
        makeSummaryRow(2026, 10, { needs_recalc: 0, updated_at: '2026-11-01T00:00:00.000Z' }),
        makeSummaryRow(2026, 11, { needs_recalc: 0, updated_at: '2026-12-01T00:00:00.000Z' }),
      ],
      fiscalYearClosings: [
        {
          fiscal_year: 2026,
          status: 'CLOSED',
          closing_date: '2026-12-31',
          executed_at: '2026-12-31T15:00:00.000Z',
        },
      ],
    });

    const req = new Request('https://siskop.test/api/reports/financial?action=stamps&year=2026');
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      year: number;
      months: Array<{ period_month: number; needs_recalc: number; updated_at: string }>;
      yearClosing: { fiscal_year: number; status: string; updated_at: string } | null;
    };

    expect(payload.year).toBe(2026);
    expect(payload.months).toHaveLength(2);
    expect(payload.yearClosing?.status).toBe('CLOSED');
    expect(payload.yearClosing?.updated_at).toBe('2026-12-31T15:00:00.000Z');
    expect(queries).toHaveLength(2);
    expect(queries.every((q) => !q.sql.includes('FROM cash_flow') && !q.sql.includes('FROM sales'))).toBe(true);
  });

  it('skip_inventory=1 melewati scan tabel products dan 0 scan ke 5 tabel legacy', async () => {
    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: Array.from({ length: 11 }, (_, i) =>
        makeSummaryRow(2026, i + 1, { needs_recalc: 0 })
      ),
      products: [{ id: 'p-1', stock: 10, buy_price: 50_000, is_active: 1 }],
    });

    const req = new Request(
      'https://siskop.test/api/reports/financial?startDate=2026-11-01&endDate=2026-11-30&skip_inventory=1'
    );
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      inventorySkipped: boolean;
      inventoryAssetSummary: { totalInventoryAssetValue: number };
    };
    expect(payload.inventorySkipped).toBe(true);
    expect(payload.inventoryAssetSummary.totalInventoryAssetValue).toBe(0);
    expect(queries.some((q) => q.sql.includes('FROM products'))).toBe(false);

    const legacyTables = [
      'loan_repayments',
      'deposit_transactions',
      'store_credit_payments',
      'failed_debits',
      'failed_debit_transactions',
    ];
    for (const tbl of legacyTables) {
      expect(queries.some((q) => q.sql.includes(tbl))).toBe(false);
    }
  });

  it('Skenario B (needs_recalc = 1) menghilangkan double-read cash_flow, sales, sale_items, loans, dan flexible_credits', async () => {
    const { db, queries } = createMockDb({
      fiscalMonthlySummaries: [
        makeSummaryRow(2026, 1, { needs_recalc: 0, closing_cash: 10_000_000 }),
        makeSummaryRow(2026, 2, { needs_recalc: 1 }),
      ],
      cashFlow: [
        {
          id: 'cf-feb-1',
          direction: 'in',
          amount: 500_000,
          category: 'simpanan_wajib',
          reference_id: null,
          description: 'Setoran Feb',
          transaction_date: '2026-02-10',
          created_at: '2026-02-10T08:00:00.000Z',
        },
      ],
    });

    const req = new Request(
      'https://siskop.test/api/reports/financial?startDate=2026-02-01&endDate=2026-02-28&skip_inventory=1'
    );
    const res = await onRequestGet(makeContext(req, db, makeUser('admin')));
    expect(res.status).toBe(200);

    const payload = (await res.json()) as {
      recalculatedFromMonth: number | null;
      inflowTotal: number;
      closingBalance: number;
    };
    expect(payload.recalculatedFromMonth).toBe(2);
    expect(payload.inflowTotal).toBe(500_000);
    expect(payload.closingBalance).toBe(10_500_000);

    // Each transactional table must be read AT MOST ONCE (0 double-read!)
    const cfRangeQueries = queries.filter(
      (q) => q.sql.includes('FROM cash_flow') && q.sql.includes('transaction_date >= ?')
    );
    const salesRangeQueries = queries.filter(
      (q) => q.sql.includes('FROM sales s') && !q.sql.includes('JOIN sale_items')
    );
    const saleItemsQueries = queries.filter((q) => q.sql.includes('JOIN sale_items si'));
    const loansQueries = queries.filter((q) => q.sql.includes('FROM loans'));
    const flexQueries = queries.filter((q) => q.sql.includes('FROM flexible_credits'));

    expect(cfRangeQueries).toHaveLength(1);
    expect(salesRangeQueries).toHaveLength(1);
    expect(saleItemsQueries).toHaveLength(1);
    expect(loansQueries).toHaveLength(1);
    expect(flexQueries).toHaveLength(1);
  });
});
