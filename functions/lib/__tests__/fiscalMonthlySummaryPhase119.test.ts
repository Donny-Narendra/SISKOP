import { describe, expect, it } from 'vitest';
import { applyDepositClearanceCloseout, createDepositEngineState, applyDepositIn } from '../../../src/shared/engines/depositSummaryEngine';
import { applyFlexibleCreditInstallment, createFlexibleCreditCycle } from '../../../src/shared/engines/flexibleCreditEngine';
import {
  applyFifoLoanPayment,
  applyTopUpOrClearanceSettlement,
  createLoanEngineState,
} from '../../../src/shared/engines/loanScheduleEngine';
import { onRequestGet as getFinancialReport } from '../../api/reports/financial';
import type { AppPagesFunction, AuthUser } from '../types';
import {
  ensureFiscalSummariesFresh,
  recalculateFiscalSummariesFrom,
  type FiscalMonthlySummaryRow,
  type FlexibleCreditSummaryQueryRow,
} from '../fiscalMonthlySummary';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface Phase119MockDataset {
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
    cost_price: number | null;
    markup_amount: number | null;
    sisa_pinjaman: number | null;
    status: string;
    transaction_date: string | null;
    disbursed_at: string | null;
    start_date: string | null;
    approved_at: string | null;
    created_at: string;
    notes: string | null;
    item_description?: string | null;
    remaining_principal?: number | null;
    paid_principal?: number | null;
    closed_at?: string | null;
    closed_reason?: string | null;
    payment_history_json?: string | null;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
    member_nrp?: string | null;
    member_nama?: string | null;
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
    sched_period_number?: number | null;
    sched_target_amount: number | null;
    sched_principal_portion?: number | null;
    sched_margin_portion: number | null;
    sched_paid_amount: number | null;
    sched_status: string | null;
    loan_number?: string | null;
    member_id?: string | null;
    loan_amount: number | null;
    loan_principal_amount: number | null;
    loan_cost_price: number | null;
    loan_markup_amount: number | null;
    loan_item_description?: string | null;
    loan_status?: string | null;
    member_nrp?: string | null;
    member_nama?: string | null;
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
    deposit_type_code?: string | null;
    status?: string | null;
    balance: number;
    monthly_summary_json?: string | null;
    yearly_summary_json?: string | null;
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
    member_id: string | null;
    total_principal: number;
    total_paid: number;
    remaining_balance: number;
    eff_date: string;
  }>;
  flexibleCredits: FlexibleCreditSummaryQueryRow[];
  fiscalYearClosings: Array<{
    id: string;
    fiscal_year: number;
    closing_date: string;
    shu_accrued_payable: number;
    status: string;
  }>;
}

function createEmptyDataset(): Phase119MockDataset {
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

function createMockDb(seed?: Partial<Phase119MockDataset>) {
  const data: Phase119MockDataset = { ...createEmptyDataset(), ...seed };
  const queries: RecordedQuery[] = [];
  const batchedCalls: RecordedQuery[] = [];
  const auditLogTouches: RecordedQuery[] = [];
  const legacyWriteTouches: RecordedQuery[] = [];

  function trackTouch(sql: string, bindings: unknown[]) {
    const upper = sql.toUpperCase();
    if (upper.includes('AUDIT_LOGS')) {
      auditLogTouches.push({ sql, bindings: [...bindings] });
    }
    if (
      (upper.includes('INSERT') || upper.includes('UPDATE') || upper.includes('DELETE')) &&
      (upper.includes('DEPOSIT_TRANSACTIONS') ||
        upper.includes('LOAN_REPAYMENTS') ||
        upper.includes('LOAN_SCHEDULES') ||
        upper.includes('STORE_CREDIT_') ||
        upper.includes('FAILED_DEBITS'))
    ) {
      legacyWriteTouches.push({ sql, bindings: [...bindings] });
    }
  }

  function resolveFirst(sql: string, bindings: unknown[]): unknown {
    if (
      sql.includes('FROM monthly_closings') &&
      sql.includes('WHERE fiscal_year = ? AND period_month = ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return data.monthlyClosings.find((r) => r.fiscal_year === fy && r.period_month === pm) ?? null;
    }

    if (
      sql.includes('FROM fiscal_monthly_summaries') &&
      sql.includes('WHERE fiscal_year = ? AND period_month = ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return (
        data.fiscalMonthlySummaries.find((r) => r.fiscal_year === fy && r.period_month === pm) ?? null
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
        data.fiscalYearClosings.find((c) => c.fiscal_year === fy && c.status === 'CLOSED') ?? null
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

    if (sql.includes('FROM cash_flow') && sql.includes("PEMBAYARAN_TITIPAN_SHU")) {
      const end = String(bindings[0]);
      return data.cashFlow
        .map((r) => ({
          ...r,
          eff_date: r.transaction_date || r.created_at.slice(0, 10),
        }))
        .filter(
          (r) =>
            r.direction.toLowerCase() === 'out' &&
            r.category.trim().toUpperCase().replace(/[\s-]+/g, '_') === 'PEMBAYARAN_TITIPAN_SHU' &&
            r.eff_date <= end
        );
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

    if (sql.includes('FROM sale_items si')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.saleItems.filter((si) => si.eff_date >= start && si.eff_date <= end);
    }

    if (sql.includes('FROM loans') && !sql.includes('loan_repayments')) {
      return data.loans;
    }

    if (sql.includes('FROM loan_repayments lr')) {
      return data.loanRepayments;
    }

    if (sql.includes('FROM stock_opname_adjustments')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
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

    if (sql.includes('FROM fiscal_year_closings')) {
      return data.fiscalYearClosings.filter((f) => f.status.toUpperCase() === 'CLOSED');
    }

    return [];
  }

  function applyWrite(sql: string, bindings: unknown[]) {
    trackTouch(sql, bindings);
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
        closing_shu_accrued_payable: Number(bindings[17] ?? 0),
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
          trackTouch(sql, entry.bindings);
          return resolveFirst(sql, entry.bindings) as T | null;
        },
        async run() {
          applyWrite(sql, entry.bindings);
          return { success: true, meta: { changes: 1 } };
        },
        async all<T = unknown>() {
          trackTouch(sql, entry.bindings);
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
    auditLogTouches,
    legacyWriteTouches,
  };
}

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-119',
    email: 'admin@koperasi.test',
    full_name: 'Admin Phase 119',
    role: 'admin',
    is_active: true,
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
  };
}

function makeFinancialContext(url: string, db: D1Database): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url),
    env: { DB: db, JWT_SECRET: 'test-secret' },
    data: { user: makeAdminUser(), sessionId: 'sess-119' },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

describe('Phase 119 3-Engine Reporting & shu_accrued_payable', () => {
  it('computes post-cutover atomic clearance (member_deposits monthly_summary_json = 0, KOMPENSASI_KLIRING loan = 0, SISA_KLIRING active) with 0 legacy writes and preserves pre-cutover fallback', async () => {
    // 1. Engine 2: Member A deposits in Feb 2026 (Rp 1.000.000), closed by applyDepositClearanceCloseout on 2026-03-15 (NO deposit_transactions row for closeout)
    let depA = createDepositEngineState({
      id: 'dep-a-wajib',
      member_id: 'mem-a',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    depA = applyDepositIn(depA, { amount: 1_000_000, periodKey: '2026-02', ref: 'SET-202602' });
    const depAClosed = applyDepositClearanceCloseout(depA, '2026-03-15', 'KLR-20260315-AAA').nextState;

    // 2. Engine 1: Member A loan disbursed Jan 2026 Rp 3.000.000 (3x1jt), 1 FIFO paid Feb, rest settled KOMPENSASI_KLIRING on 2026-03-15 (NO loan_repayments row)
    let loanA = createLoanEngineState({
      id: 'loan-a-reg',
      member_id: 'mem-a',
      loan_type_code: 'REGULER',
      principal_amount: 3_000_000,
      tenor_months: 3,
      approval_date: '2026-01-10',
      first_due_period: '2026-02',
    });
    loanA = applyFifoLoanPayment(loanA, {
      ref: 'ANG-202602',
      paymentDate: '2026-02-20',
      accountingPeriod: '2026-02',
      method: 'POTONG_GAJI',
    }).nextState;
    const loanAClosed = applyTopUpOrClearanceSettlement(loanA, {
      ref: 'KLR-20260315-AAA',
      settlementDate: '2026-03-15',
      accountingPeriod: '2026-03',
      kind: 'KOMPENSASI_KLIRING',
      closedReason: 'CONVERTED_TO_SETTLEMENT_DEBT',
      method: 'KOMPENSASI_KLIRING',
    }).nextState;

    // 3. Engine 3: SISA_KLIRING Rp 1.000.000 created on 2026-03-15, Rp 250.000 paid on 2026-04-10
    const skInitial = createFlexibleCreditCycle({
      id: 'fc-sk-mem-a',
      member_id: 'mem-a',
      credit_type: 'SISA_KLIRING',
      opened_date: '2026-03-15',
      due_date: '2026-09-15',
      initial_amount: 1_000_000,
      ref: 'KLR-20260315-AAA',
    });
    const skAfterAprilPay = applyFlexibleCreditInstallment(skInitial, {
      transactionDate: '2026-04-10',
      amount: 250_000,
      method: 'TUNAI',
      ref: 'ANG-SK-20260410',
    }).nextState;

    // 4. Pre-cutover legacy member B (empty Engine JSON -> must still fall back read-only)
    const { db, batchedCalls, auditLogTouches, legacyWriteTouches } = createMockDb({
      cashFlow: [
        {
          id: 'cf-open-jan',
          direction: 'in',
          amount: 20_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal 2026',
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-sk-apr',
          direction: 'in',
          amount: 250_000,
          category: 'Pembayaran Angsuran Sisa Kliring',
          reference_id: 'fc-sk-mem-a',
          description: 'Angsuran Sisa Kliring Mem A',
          transaction_date: '2026-04-10',
          created_at: '2026-04-10T08:00:00.000Z',
        },
      ],
      memberDeposits: [
        {
          id: depAClosed.id,
          deposit_type_code: depAClosed.deposit_type_code,
          status: depAClosed.status,
          balance: depAClosed.balance,
          monthly_summary_json: JSON.stringify(depAClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(depAClosed.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'dep-b-legacy',
          deposit_type_code: 'WAJIB',
          status: 'ACTIVE',
          balance: 400_000,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      depositTransactions: [
        // Stale pre-cutover row on Engine 2 account dep-a-wajib -> MUST be ignored because monthly_summary_json is non-empty!
        {
          member_deposit_id: depAClosed.id,
          transaction_type: 'deposit',
          amount: 1_000_000,
          for_year: 2026,
          for_month: 2,
          transaction_date: '2026-02-05',
          created_at: '2026-02-05T00:00:00.000Z',
        },
        // Genuinely pre-cutover account dep-b-legacy -> MUST use read-only fallback
        {
          member_deposit_id: 'dep-b-legacy',
          transaction_type: 'deposit',
          amount: 400_000,
          for_year: 2026,
          for_month: 2,
          transaction_date: '2026-02-06',
          created_at: '2026-02-06T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: loanAClosed.id,
          loan_number: 'LN-2026-001',
          member_id: 'mem-a',
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: loanAClosed.principal_amount,
          principal_amount: loanAClosed.principal_amount,
          cost_price: 3_000_000,
          markup_amount: 0,
          sisa_pinjaman: 0,
          status: 'paid',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          start_date: '2026-02-01',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          notes: null,
          remaining_principal: loanAClosed.remaining_principal,
          paid_principal: loanAClosed.paid_principal,
          closed_at: loanAClosed.closed_at,
          closed_reason: loanAClosed.closed_reason,
          payment_history_json: JSON.stringify(loanAClosed.payment_history),
          monthly_summary_json: JSON.stringify(loanAClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(loanAClosed.yearly_summary),
          member_nrp: '90119001',
          member_nama: 'Andi Keluar',
        },
        {
          id: 'loan-b-legacy',
          loan_number: 'LN-2026-002',
          member_id: 'mem-b',
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: 1_200_000,
          principal_amount: 1_200_000,
          cost_price: 1_200_000,
          markup_amount: 0,
          sisa_pinjaman: 800_000,
          status: 'active',
          transaction_date: '2026-01-15',
          disbursed_at: '2026-01-15',
          start_date: '2026-02-01',
          approved_at: '2026-01-15',
          created_at: '2026-01-15T00:00:00.000Z',
          notes: null,
          remaining_principal: 800_000,
          paid_principal: 400_000,
          payment_history_json: JSON.stringify([
            {
              ref: 'KW-B-1',
              date: '2026-03-20',
              period: '2026-03',
              kind: 'REGULAR',
              from_term: 1,
              to_term: 1,
              amount: 400_000,
              method: 'POTONG_GAJI',
            },
          ]),
          monthly_summary_json: JSON.stringify({
            '2026-03': { paid: 400_000, remaining: 800_000, terms_paid: 1 },
          }),
          yearly_summary_json: '{}',
        },
      ],
      loanRepayments: [
        // Stale pre-cutover row on Engine 1 loan-a-reg -> MUST be ignored
        {
          id: 'rep-stale-a',
          loan_id: loanAClosed.id,
          schedule_id: 'sch-a-1',
          amount_paid: 1_000_000,
          principal_portion: 1_000_000,
          margin_portion: 0,
          period_year: 2026,
          period_month: 2,
          transaction_date: '2026-02-20',
          payment_date: '2026-02-20',
          payment_method: 'POTONG_GAJI',
          receipt_number: 'KW-A-1',
          notes: null,
          created_at: '2026-02-20T00:00:00.000Z',
          sched_target_amount: 1_000_000,
          sched_margin_portion: 0,
          sched_paid_amount: 1_000_000,
          sched_status: 'paid',
          loan_amount: 3_000_000,
          loan_principal_amount: 3_000_000,
          loan_cost_price: 3_000_000,
          loan_markup_amount: 0,
        },
        // Legacy loan-b-legacy repayment -> MUST be read via fallback
        {
          id: 'rep-leg-b',
          loan_id: 'loan-b-legacy',
          schedule_id: 'sch-b-1',
          amount_paid: 400_000,
          principal_portion: 400_000,
          margin_portion: 0,
          period_year: 2026,
          period_month: 3,
          transaction_date: '2026-03-20',
          payment_date: '2026-03-20',
          payment_method: 'POTONG_GAJI',
          receipt_number: 'KW-B-1',
          notes: null,
          created_at: '2026-03-20T00:00:00.000Z',
          sched_target_amount: 400_000,
          sched_margin_portion: 0,
          sched_paid_amount: 400_000,
          sched_status: 'paid',
          loan_amount: 1_200_000,
          loan_principal_amount: 1_200_000,
          loan_cost_price: 1_200_000,
          loan_markup_amount: 0,
        },
      ],
      flexibleCredits: [
        {
          id: skAfterAprilPay.id,
          member_id: skAfterAprilPay.member_id,
          credit_type: skAfterAprilPay.credit_type,
          total_principal_accumulated: skAfterAprilPay.total_principal_accumulated,
          total_paid: skAfterAprilPay.total_paid,
          remaining_balance: skAfterAprilPay.remaining_balance,
          status: skAfterAprilPay.status,
          opened_date: skAfterAprilPay.opened_date,
          closed_at: skAfterAprilPay.closed_at,
          additions_json: JSON.stringify(skAfterAprilPay.additions),
          installments_json: JSON.stringify(skAfterAprilPay.installments),
        },
      ],
    });

    const rows = await recalculateFiscalSummariesFrom(db, 2026, 1, 4);
    expect(rows).toHaveLength(4);

    // Month 2 (Feb 2026, pre-clearance): Mem A savings = 1jt + Mem B legacy = 400rb = 1.4jt; Loans = 2jt (A) + 1.2jt (B) = 3.2jt; SISA_KLIRING = 0
    expect(rows[1]!.closing_member_savings).toBe(1_400_000);
    expect(rows[1]!.closing_loan_receivable).toBe(3_200_000);

    // Month 3 (Mar 2026, post-clearance on 2026-03-15): Mem A savings = 0, Mem B legacy = 400rb; Loan A = 0, Loan B = 800rb, SISA_KLIRING = 1jt => 1.8jt
    expect(rows[2]!.closing_member_savings).toBe(400_000);
    expect(rows[2]!.closing_loan_receivable).toBe(1_800_000);

    // Month 4 (Apr 2026, after Rp 250rb SISA_KLIRING installment): SISA_KLIRING = 750rb + Loan B = 800rb => 1.55jt
    expect(rows[3]!.closing_member_savings).toBe(400_000);
    expect(rows[3]!.closing_loan_receivable).toBe(1_550_000);

    // Also verify pure 3-engine case (no legacy rows): closing_member_savings = 0 and closing_loan_receivable = SISA_KLIRING
    const pureEngineOnlyDb = createMockDb({
      memberDeposits: [
        {
          id: depAClosed.id,
          deposit_type_code: depAClosed.deposit_type_code,
          status: depAClosed.status,
          balance: depAClosed.balance,
          monthly_summary_json: JSON.stringify(depAClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(depAClosed.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: loanAClosed.id,
          loan_number: 'LN-2026-001',
          member_id: 'mem-a',
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: loanAClosed.principal_amount,
          principal_amount: loanAClosed.principal_amount,
          cost_price: 3_000_000,
          markup_amount: 0,
          sisa_pinjaman: 0,
          status: 'paid',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          start_date: '2026-02-01',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          notes: null,
          remaining_principal: loanAClosed.remaining_principal,
          paid_principal: loanAClosed.paid_principal,
          closed_at: loanAClosed.closed_at,
          closed_reason: loanAClosed.closed_reason,
          payment_history_json: JSON.stringify(loanAClosed.payment_history),
          monthly_summary_json: JSON.stringify(loanAClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(loanAClosed.yearly_summary),
          member_nrp: '90119001',
          member_nama: 'Andi Keluar',
        },
      ],
      flexibleCredits: [
        {
          id: skAfterAprilPay.id,
          member_id: skAfterAprilPay.member_id,
          credit_type: skAfterAprilPay.credit_type,
          total_principal_accumulated: skAfterAprilPay.total_principal_accumulated,
          total_paid: skAfterAprilPay.total_paid,
          remaining_balance: skAfterAprilPay.remaining_balance,
          status: skAfterAprilPay.status,
          opened_date: skAfterAprilPay.opened_date,
          closed_at: skAfterAprilPay.closed_at,
          additions_json: JSON.stringify(skAfterAprilPay.additions),
          installments_json: JSON.stringify(skAfterAprilPay.installments),
        },
      ],
    });

    const pureRows = await ensureFiscalSummariesFresh(pureEngineOnlyDb.db, 2026, 3);
    const marPure = pureRows.summariesByMonth.get(3)!;
    expect(marPure.closing_member_savings).toBe(0);
    expect(marPure.closing_loan_receivable).toBe(1_000_000); // exact SISA_KLIRING

    // Verify reports/financial.ts in both FISCAL_MONTHLY_SUMMARY and LIVE_SCAN modes
    const resMonth = await getFinancialReport(
      makeFinancialContext(
        'https://siskop.test/api/reports/financial?mode=month&year=2026&month=3',
        pureEngineOnlyDb.db
      )
    );
    expect(resMonth.status).toBe(200);
    const bodyMonth = (await resMonth.json()) as {
      balanceSource: string;
      memberSavingsSummary: { totalMemberSavings: number };
      loanReceivableSummary: { totalLoanReceivable: number; activeLoanCount: number };
      flexibleCreditSummary: { sisaKliringReceivable: number };
      balanceSheet: {
        totalMemberSavings: number;
        totalLoanReceivable: number;
        totalCurrentAssets: number;
        totalPassiva: number;
        isBalanced: boolean;
      };
    };
    expect(bodyMonth.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(bodyMonth.memberSavingsSummary.totalMemberSavings).toBe(0);
    expect(bodyMonth.loanReceivableSummary.totalLoanReceivable).toBe(1_000_000);
    expect(bodyMonth.loanReceivableSummary.activeLoanCount).toBe(1);
    expect(bodyMonth.flexibleCreditSummary.sisaKliringReceivable).toBe(1_000_000);
    expect(bodyMonth.balanceSheet.isBalanced).toBe(true);
    expect(bodyMonth.balanceSheet.totalCurrentAssets).toBe(bodyMonth.balanceSheet.totalPassiva);

    // Mid-month LIVE_SCAN on 2026-03-02..2026-03-10 (BEFORE clearance on 2026-03-15) -> Engine 1 loan is still Rp 2.000.000, SISA_KLIRING is Rp 0
    const resLiveBefore = await getFinancialReport(
      makeFinancialContext(
        'https://siskop.test/api/reports/financial?startDate=2026-03-02&endDate=2026-03-10',
        pureEngineOnlyDb.db
      )
    );
    expect(resLiveBefore.status).toBe(200);
    const bodyLiveBefore = (await resLiveBefore.json()) as typeof bodyMonth;
    expect(bodyLiveBefore.balanceSource).toBe('LIVE_SCAN');
    expect(bodyLiveBefore.loanReceivableSummary.totalLoanReceivable).toBe(2_000_000);
    expect(bodyLiveBefore.flexibleCreditSummary.sisaKliringReceivable).toBe(0);
    expect(bodyLiveBefore.balanceSheet.isBalanced).toBe(true);

    // Mid-month LIVE_SCAN on 2026-03-02..2026-03-20 (AFTER clearance on 2026-03-15) -> Engine 1 loan is Rp 0, SISA_KLIRING is Rp 1.000.000
    const resLiveAfter = await getFinancialReport(
      makeFinancialContext(
        'https://siskop.test/api/reports/financial?startDate=2026-03-02&endDate=2026-03-20',
        pureEngineOnlyDb.db
      )
    );
    expect(resLiveAfter.status).toBe(200);
    const bodyLiveAfter = (await resLiveAfter.json()) as typeof bodyMonth;
    expect(bodyLiveAfter.balanceSource).toBe('LIVE_SCAN');
    expect(bodyLiveAfter.memberSavingsSummary.totalMemberSavings).toBe(0);
    expect(bodyLiveAfter.loanReceivableSummary.totalLoanReceivable).toBe(1_000_000);
    expect(bodyLiveAfter.flexibleCreditSummary.sisaKliringReceivable).toBe(1_000_000);
    expect(bodyLiveAfter.balanceSheet.isBalanced).toBe(true);

    // Confirm zero audit_logs touches, zero legacy writes, and zero INSERT OR REPLACE
    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
    expect(pureEngineOnlyDb.auditLogTouches).toHaveLength(0);
    expect(pureEngineOnlyDb.legacyWriteTouches).toHaveLength(0);
    for (const call of batchedCalls) {
      expect(call.sql.toUpperCase()).not.toContain('INSERT OR REPLACE');
    }
  });

  it('calculates goods financing margin (Engine 1 payment_history_json REGULAR + KOMPENSASI_KLIRING, skipping KOMPENSASI_TOPUP) without loan_repayments', async () => {
    let barangLoan = createLoanEngineState({
      id: 'loan-barang-1',
      member_id: 'mem-brg',
      loan_type_code: 'BARANG',
      principal_amount: 5_500_000, // cost 5jt + markup 500rb
      tenor_months: 5,
      approval_date: '2026-01-05',
      first_due_period: '2026-02',
    });
    barangLoan = applyFifoLoanPayment(barangLoan, {
      ref: 'ANG-BRG-02',
      paymentDate: '2026-02-15',
      accountingPeriod: '2026-02',
      method: 'POTONG_GAJI',
    }).nextState;
    barangLoan = applyTopUpOrClearanceSettlement(barangLoan, {
      ref: 'KLR-BRG-03',
      settlementDate: '2026-03-18',
      accountingPeriod: '2026-03',
      kind: 'KOMPENSASI_KLIRING',
      closedReason: 'RESIGNATION_SETTLED',
      method: 'KOMPENSASI_KLIRING',
    }).nextState;

    // Top-up loan settled by KOMPENSASI_TOPUP must realize 0 margin
    const topupBase = createLoanEngineState({
      id: 'loan-topup-old',
      member_id: 'mem-top',
      loan_type_code: 'BARANG',
      principal_amount: 2_200_000,
      tenor_months: 2,
      approval_date: '2026-01-05',
      first_due_period: '2026-02',
    });
    const topupSettled = applyTopUpOrClearanceSettlement(topupBase, {
      ref: 'PINJ-TOPUP-03',
      settlementDate: '2026-03-10',
      accountingPeriod: '2026-03',
      kind: 'KOMPENSASI_TOPUP',
      closedReason: 'TOPUP_SETTLED',
      method: 'Kompensasi Top-Up',
    }).nextState;

    const { db } = createMockDb({
      loans: [
        {
          id: barangLoan.id,
          loan_number: 'PB-2026-001',
          member_id: barangLoan.member_id,
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: 5_500_000,
          principal_amount: 5_500_000,
          cost_price: 5_000_000,
          markup_amount: 500_000,
          sisa_pinjaman: 0,
          status: 'paid',
          transaction_date: '2026-01-05',
          disbursed_at: '2026-01-05',
          start_date: '2026-02-01',
          approved_at: '2026-01-05',
          created_at: '2026-01-05T00:00:00.000Z',
          notes: null,
          item_description: 'Laptop Kerja',
          remaining_principal: barangLoan.remaining_principal,
          paid_principal: barangLoan.paid_principal,
          closed_at: barangLoan.closed_at,
          closed_reason: barangLoan.closed_reason,
          payment_history_json: JSON.stringify(barangLoan.payment_history),
          monthly_summary_json: JSON.stringify(barangLoan.monthly_summary),
          yearly_summary_json: JSON.stringify(barangLoan.yearly_summary),
          member_nrp: '90119002',
          member_nama: 'Budi Pembiayaan',
        },
        {
          id: topupSettled.id,
          loan_number: 'PB-2026-002',
          member_id: topupSettled.member_id,
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: 2_200_000,
          principal_amount: 2_200_000,
          cost_price: 2_000_000,
          markup_amount: 200_000,
          sisa_pinjaman: 0,
          status: 'paid',
          transaction_date: '2026-01-05',
          disbursed_at: '2026-01-05',
          start_date: '2026-02-01',
          approved_at: '2026-01-05',
          created_at: '2026-01-05T00:00:00.000Z',
          notes: null,
          item_description: 'HP Kantor',
          remaining_principal: topupSettled.remaining_principal,
          paid_principal: topupSettled.paid_principal,
          closed_at: topupSettled.closed_at,
          closed_reason: topupSettled.closed_reason,
          payment_history_json: JSON.stringify(topupSettled.payment_history),
          monthly_summary_json: JSON.stringify(topupSettled.monthly_summary),
          yearly_summary_json: JSON.stringify(topupSettled.yearly_summary),
          member_nrp: '90119003',
          member_nama: 'Citra Topup',
        },
      ],
    });

    const summaryRows = await recalculateFiscalSummariesFrom(db, 2026, 2, 3);
    // Feb: 1.1jt of 5.5jt -> margin = 100.000
    expect(summaryRows[0]!.monthly_loan_margin).toBe(100_000);
    // Mar: 4.4jt KOMPENSASI_KLIRING of 5.5jt -> margin = 400.000; KOMPENSASI_TOPUP skipped
    expect(summaryRows[1]!.monthly_loan_margin).toBe(400_000);
    expect(summaryRows[1]!.closing_loan_receivable).toBe(0);

    const marRes = await getFinancialReport(
      makeFinancialContext('https://siskop.test/api/reports/financial?mode=month&year=2026&month=3', db)
    );
    expect(marRes.status).toBe(200);
    const marJson = (await marRes.json()) as {
      shu: {
        goodsFinancingMargin: number;
        estimatedShu: number;
        shuReferenceRows: Array<{ sourceType: string; referenceNumber: string; omzet: number }>;
      };
      balanceSheet: { isBalanced: boolean; totalCurrentAssets: number; totalPassiva: number };
    };
    expect(marJson.shu.goodsFinancingMargin).toBe(400_000);
    expect(marJson.shu.estimatedShu).toBe(400_000);
    const loanRef = marJson.shu.shuReferenceRows.find((r) => r.sourceType === 'LOAN_CONTRACT');
    expect(loanRef).toBeDefined();
    expect(loanRef?.referenceNumber).toBe('PB-2026-001');
    expect(loanRef?.omzet).toBe(400_000);
    expect(marJson.balanceSheet.isBalanced).toBe(true);
  });

  it('tracks closing_shu_accrued_payable (Titipan SHU Belum Diambil minus PEMBAYARAN_TITIPAN_SHU) and balances Aktiva = Passiva to Rp 0 across cached and live paths', async () => {
    const { db, batchedCalls, auditLogTouches } = createMockDb({
      fiscalYearClosings: [
        {
          id: 'fyc-2025',
          fiscal_year: 2025,
          closing_date: '2026-01-15',
          shu_accrued_payable: 500_000,
          status: 'CLOSED',
        },
        {
          id: 'fyc-2026',
          fiscal_year: 2026,
          closing_date: '2026-12-31',
          shu_accrued_payable: 250_000,
          status: 'CLOSED',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init-cash',
          direction: 'in',
          amount: 10_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal 2026',
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        // Two different surplus members on the same day without NRP must NOT collide
        {
          id: 'cf-klir-1',
          direction: 'out',
          amount: 1_000_000,
          category: 'KLIRING_ANGGOTA_KELUAR',
          reference_id: 'settle-m1',
          description: 'Kliring Pengunduran Diri (KLR-20260310-AAA11111) — 90119011 - Member Satu',
          transaction_date: '2026-03-10',
          created_at: '2026-03-10T08:00:00.000Z',
        },
        {
          id: 'cf-klir-2',
          direction: 'out',
          amount: 500_000,
          category: 'KLIRING_ANGGOTA_KELUAR',
          reference_id: 'settle-m2',
          description: 'Kliring Pengunduran Diri (KLR-20260310-BBB22222) — 90119012 - Member Dua',
          transaction_date: '2026-03-10',
          created_at: '2026-03-10T09:00:00.000Z',
        },
        {
          id: 'cf-def-paid',
          direction: 'in',
          amount: 300_000,
          category: 'Pelunasan Defisit Kliring',
          reference_id: 'settle-m3',
          description: 'Pelunasan Defisit Kliring (KLR-20260312-CCC33333)',
          transaction_date: '2026-03-12',
          created_at: '2026-03-12T08:00:00.000Z',
        },
        {
          id: 'cf-ang-sk',
          direction: 'in',
          amount: 100_000,
          category: 'Pembayaran Angsuran Sisa Kliring',
          reference_id: 'fc-sk-m4',
          description: 'Pembayaran Angsuran Sisa Kliring',
          transaction_date: '2026-03-18',
          created_at: '2026-03-18T08:00:00.000Z',
        },
        {
          id: 'cf-titipan-mar',
          direction: 'out',
          amount: 150_000,
          category: 'PEMBAYARAN_TITIPAN_SHU',
          reference_id: 'settle-m1',
          description: 'Pembayaran Titipan SHU Ex-Anggota 1',
          transaction_date: '2026-03-20',
          created_at: '2026-03-20T08:00:00.000Z',
        },
        {
          id: 'cf-titipan-apr',
          direction: 'out',
          amount: 200_000,
          category: 'PEMBAYARAN_TITIPAN_SHU',
          reference_id: 'settle-m2',
          description: 'Pembayaran Titipan SHU Ex-Anggota 2',
          transaction_date: '2026-04-10',
          created_at: '2026-04-10T08:00:00.000Z',
        },
      ],
    });

    const rows = await recalculateFiscalSummariesFrom(db, 2026, 1, 12);
    expect(rows).toHaveLength(12);
    expect(rows[0]!.closing_shu_accrued_payable).toBe(500_000); // Jan 2026
    expect(rows[1]!.closing_shu_accrued_payable).toBe(500_000); // Feb 2026
    expect(rows[2]!.closing_shu_accrued_payable).toBe(350_000); // Mar 2026 (500k - 150k)
    expect(rows[3]!.closing_shu_accrued_payable).toBe(150_000); // Apr 2026 (350k - 200k)
    expect(rows[11]!.closing_shu_accrued_payable).toBe(400_000); // Dec 2026 (150k + 250k RAT 2026)

    // Verify dirty-check & upsert SQL includes closing_shu_accrued_payable
    const marUpsert = batchedCalls[2]!;
    expect(marUpsert.sql).toContain('closing_shu_accrued_payable');
    expect(marUpsert.sql).toContain(
      'OR fiscal_monthly_summaries.closing_shu_accrued_payable IS NOT excluded.closing_shu_accrued_payable'
    );
    expect(marUpsert.bindings[17]).toBe(350_000);

    // Month 3 summary check: all 4 clearance categories counted cleanly with 0 OPEX distortion
    expect(rows[2]!.cash_in).toBe(400_000); // 300k + 100k
    expect(rows[2]!.cash_out).toBe(1_650_000); // 1jt + 500k + 150k
    expect(rows[2]!.monthly_expenses).toBe(0);
    expect(rows[2]!.closing_cash).toBe(8_750_000); // 10jt + 400k - 1.65jt

    // Cached path: GET /api/reports/financial?mode=month&year=2026&month=3
    const cachedRes = await getFinancialReport(
      makeFinancialContext('https://siskop.test/api/reports/financial?mode=month&year=2026&month=3', db)
    );
    expect(cachedRes.status).toBe(200);
    const cachedJson = (await cachedRes.json()) as {
      balanceSource: string;
      inflowTotal: number;
      outflowTotal: number;
      closingBalance: number;
      shuAccruedPayable: number;
      shu: { opex: number; estimatedShu: number };
      balanceSheet: {
        totalCurrentAssets: number;
        totalMemberSavings: number;
        unpaidSupplierDebt: number;
        shuAccruedPayable: number;
        totalLiabilities: number;
        totalPassiva: number;
        isBalanced: boolean;
      };
    };
    expect(cachedJson.balanceSource).toBe('FISCAL_MONTHLY_SUMMARY');
    expect(cachedJson.inflowTotal).toBe(400_000);
    expect(cachedJson.outflowTotal).toBe(1_650_000);
    expect(cachedJson.closingBalance).toBe(8_750_000);
    expect(cachedJson.shu.opex).toBe(0);
    expect(cachedJson.shuAccruedPayable).toBe(350_000);
    expect(cachedJson.balanceSheet.shuAccruedPayable).toBe(350_000);
    expect(cachedJson.balanceSheet.totalLiabilities).toBe(350_000);
    expect(cachedJson.balanceSheet.totalCurrentAssets).toBe(cachedJson.balanceSheet.totalPassiva);
    expect(cachedJson.balanceSheet.isBalanced).toBe(true);

    // LIVE_SCAN path mid-month before Mar 20 payout (2026-03-02..2026-03-19) -> shuAccruedPayable still 500_000
    const liveBeforePayoutRes = await getFinancialReport(
      makeFinancialContext(
        'https://siskop.test/api/reports/financial?startDate=2026-03-02&endDate=2026-03-19',
        db
      )
    );
    expect(liveBeforePayoutRes.status).toBe(200);
    const liveBeforeJson = (await liveBeforePayoutRes.json()) as typeof cachedJson;
    expect(liveBeforeJson.balanceSource).toBe('LIVE_SCAN');
    expect(liveBeforeJson.shuAccruedPayable).toBe(500_000);
    expect(liveBeforeJson.balanceSheet.shuAccruedPayable).toBe(500_000);
    expect(liveBeforeJson.balanceSheet.totalCurrentAssets).toBe(
      liveBeforeJson.balanceSheet.totalPassiva
    );
    expect(liveBeforeJson.balanceSheet.isBalanced).toBe(true);

    // LIVE_SCAN path after Mar 20 payout (2026-03-02..2026-03-25) -> shuAccruedPayable is 350_000
    const liveAfterPayoutRes = await getFinancialReport(
      makeFinancialContext(
        'https://siskop.test/api/reports/financial?startDate=2026-03-02&endDate=2026-03-25',
        db
      )
    );
    expect(liveAfterPayoutRes.status).toBe(200);
    const liveAfterJson = (await liveAfterPayoutRes.json()) as typeof cachedJson;
    expect(liveAfterJson.balanceSource).toBe('LIVE_SCAN');
    expect(liveAfterJson.shuAccruedPayable).toBe(350_000);
    expect(liveAfterJson.balanceSheet.shuAccruedPayable).toBe(350_000);
    expect(liveAfterJson.balanceSheet.totalCurrentAssets).toBe(
      liveAfterJson.balanceSheet.totalPassiva
    );
    expect(liveAfterJson.balanceSheet.isBalanced).toBe(true);

    expect(auditLogTouches).toHaveLength(0);
  });
});
