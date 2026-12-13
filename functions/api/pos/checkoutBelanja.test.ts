import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as checkoutPost } from './checkout';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface ProductState {
  id: string;
  sku: string;
  name: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
}

interface MemberState {
  id: string;
  nrp: string;
  nama: string;
  status: string;
  take_home_pay: number;
  membership_status: string;
}

interface BelanjaDepositState {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string;
  is_terminated: number;
  monthly_summary_json: string;
  yearly_summary_json: string;
}

function makeCashierUser(): AuthUser {
  return {
    id: 'kasir-1',
    email: 'kasir@siskop.test',
    full_name: 'Kasir Koperasi',
    role: 'operator',
    can_access_pos: true,
    can_access_opname: false,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function createPosCheckoutDb(options?: {
  initialBalance?: number;
  initialMonthlySummary?: Record<string, unknown>;
  initialYearlySummary?: Record<string, unknown>;
  simulateConcurrentBalanceDrain?: boolean;
  simulateProductStockRaceError?: boolean;
}) {
  const initialBalance = options?.initialBalance ?? 150_000;
  const initialMonthly = options?.initialMonthlySummary ?? {
    '2026-03': {
      in: initialBalance,
      out: 0,
      end_bal: initialBalance,
      paid: true,
      refs: ['BATCH-BLJ-202603'],
    },
  };
  const initialYearly = options?.initialYearlySummary ?? {
    '2026': {
      in: initialBalance,
      out: 0,
      end_bal: initialBalance,
      paid_months: 1,
    },
  };

  const products: ProductState[] = [
    {
      id: 'prod-1',
      sku: 'SKU-001',
      name: 'Beras Premium 5kg',
      buy_price: 60_000,
      sell_price: 75_000,
      stock: 20,
      min_stock_alert: 5,
      is_active: 1,
    },
  ];
  const members: MemberState[] = [
    {
      id: 'mem-1',
      nrp: '88010001',
      nama: 'Budi Santoso',
      status: 'Aktif',
      take_home_pay: 5_000_000,
      membership_status: 'ACTIVE',
    },
  ];
  const belanjaType = {
    id: 'dt-belanja',
    code: 'BELANJA',
    usage_mode: 'KHUSUS_BELANJA_POS',
  };
  const depositAccount: BelanjaDepositState = {
    id: 'md-belanja-1',
    member_id: 'mem-1',
    deposit_type_id: 'dt-belanja',
    deposit_type_code: 'BELANJA',
    balance: initialBalance,
    total_in_all_time: initialBalance,
    total_out_all_time: 0,
    last_paid_period: '2026-03',
    custom_monthly_rate: null,
    status: 'ACTIVE',
    is_terminated: 0,
    monthly_summary_json: JSON.stringify(initialMonthly),
    yearly_summary_json: JSON.stringify(initialYearly),
  };

  const salesRows: Array<Record<string, unknown>> = [];
  const saleItemsRows: Array<Record<string, unknown>> = [];
  const cashFlowRows: Array<Record<string, unknown>> = [];
  const executedSql: RecordedStatement[] = [];

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM anggota WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return members.find((m) => m.id === id) ?? null;
    }
    if (norm.includes('FROM deposit_types') && norm.includes('KHUSUS_BELANJA_POS')) {
      return belanjaType;
    }
    if (
      norm.includes('FROM member_deposits') &&
      norm.includes('WHERE member_id = ? AND deposit_type_id = ?')
    ) {
      const mId = String(bindings[0] ?? '');
      const dtId = String(bindings[1] ?? '');
      return depositAccount.member_id === mId && depositAccount.deposit_type_id === dtId
        ? { ...depositAccount }
        : null;
    }
    if (norm.includes('FROM cashier_shifts') && norm.includes("status = 'open'")) {
      return { id: 'shift-open-1' };
    }
    return null;
  };

  const executeAll = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM products WHERE id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: products.filter((p) => idSet.has(p.id)), success: true };
    }
    if (norm.includes('SELECT sale_number FROM sales WHERE sale_number LIKE ?')) {
      return { results: [], success: true };
    }
    return { results: [], success: true };
  };

  const executeRun = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    // Atomic POS Belanja debit: WHERE id = ? AND balance >= ?
    if (
      norm.startsWith('UPDATE member_deposits SET balance = balance - ?') &&
      norm.includes('WHERE id = ? AND balance >= ?')
    ) {
      const [paidDeposit, nextTotalOut, monthlyJson, yearlyJson, _updatedAt, id, minBalance] =
        bindings;
      if (options?.simulateConcurrentBalanceDrain) {
        // Simulates another concurrent POS request draining the balance right before this UPDATE
        depositAccount.balance = 0;
        return { success: true, meta: { changes: 0 } };
      }
      if (depositAccount.id !== String(id) || depositAccount.balance < Number(minBalance)) {
        return { success: true, meta: { changes: 0 } };
      }
      depositAccount.balance -= Number(paidDeposit);
      depositAccount.total_out_all_time = Number(nextTotalOut);
      depositAccount.monthly_summary_json = String(monthlyJson);
      depositAccount.yearly_summary_json = String(yearlyJson);
      return { success: true, meta: { changes: 1 } };
    }

    // Rollback snapshot restore
    if (
      norm.startsWith('UPDATE member_deposits SET balance = ?, total_out_all_time = ?') &&
      norm.includes('WHERE id = ?')
    ) {
      const [balance, totalOut, monthlyJson, yearlyJson, _updatedAt, id] = bindings;
      if (depositAccount.id !== String(id)) return { success: true, meta: { changes: 0 } };
      depositAccount.balance = Number(balance);
      depositAccount.total_out_all_time = Number(totalOut);
      depositAccount.monthly_summary_json = String(monthlyJson);
      depositAccount.yearly_summary_json = String(yearlyJson);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE products SET stock = CASE WHEN stock >= ?')) {
      if (options?.simulateProductStockRaceError) {
        throw new Error('NOT NULL constraint failed: products.stock');
      }
      const [neededQty, _subQty, _updatedAt, prodId] = bindings;
      const prod = products.find((p) => p.id === String(prodId));
      if (!prod) return { success: true, meta: { changes: 0 } };
      prod.stock -= Number(neededQty);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sales')) {
      salesRows.push({
        id: bindings[0],
        sale_number: bindings[1],
        member_id: bindings[2],
        total_amount: bindings[7],
        paid_cash: bindings[8],
        paid_deposit: bindings[9],
        paid_credit: bindings[10],
        payment_scheme: bindings[11],
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sale_items')) {
      saleItemsRows.push({ id: bindings[0], sale_id: bindings[1], product_id: bindings[2] });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow')) {
      cashFlowRows.push({
        id: bindings[0],
        amount: bindings[1],
        reference_id: bindings[2],
        description: bindings[3],
        transaction_date: bindings[4],
      });
      return { success: true, meta: { changes: 1 } };
    }

    return { success: true, meta: { changes: 1 } };
  };

  const createStatement = (sql: string, bindings: unknown[]) => ({
    sql,
    bindings,
    async all<T = unknown>() {
      return executeAll(sql, bindings) as { results: T[]; success: true };
    },
    async first<T = unknown>() {
      return executeFirst(sql, bindings) as T;
    },
    async run() {
      return executeRun(sql, bindings);
    },
  });

  return {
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
      return statements.map((s) => executeRun(s.sql, s.bindings));
    },
    state: {
      products,
      depositAccount,
      salesRows,
      saleItemsRows,
      cashFlowRows,
    },
    executedSql,
    getAtomicDepositDebits() {
      return executedSql.filter(
        (q) =>
          q.sql.includes('UPDATE member_deposits') &&
          q.sql.includes('WHERE id = ? AND balance >= ?')
      );
    },
    getSyncBumps() {
      return executedSql.filter((q) => q.sql.includes('sync_versions'));
    },
    getAuditLogQueriesOrWrites() {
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
}

function makePosContext(
  db: ReturnType<typeof createPosCheckoutDb>,
  body: unknown
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request('https://example.com/api/pos/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: { user: makeCashierUser(), sessionId: 'sess-pos-1' },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/pos/checkout',
  };
}

describe('POST /api/pos/checkout — Simpanan BELANJA (Engine 2)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('executes atomic WHERE id = ? AND balance >= ?, preserves paid: true at Rp 0, writes 0 cash_flow rows, 0 deposit_transactions, 0 audit_logs, and does NOT bump sync_versions', async () => {
    const db = createPosCheckoutDb({ initialBalance: 150_000 });

    const res = await checkoutPost(
      makePosContext(db, {
        member_id: 'mem-1',
        transaction_date: '2026-03-15',
        items: [{ product_id: 'prod-1', product_name: 'Beras Premium 5kg', qty: 2, price: 75_000 }],
        subtotal: 150_000,
        discount: 0,
        total_amount: 150_000,
        paid_cash: 0,
        paid_deposit: 150_000,
        paid_credit: 0,
      })
    );

    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      success: boolean;
      sale_number: string;
      paid_cash: number;
      paid_deposit: number;
    };
    expect(json).toMatchObject({
      success: true,
      paid_cash: 0,
      paid_deposit: 150_000,
    });

    // Atomic SQL guard executed
    const atomicDebits = db.getAtomicDepositDebits();
    expect(atomicDebits).toHaveLength(1);
    expect(atomicDebits[0]?.bindings[0]).toBe(150_000);
    expect(atomicDebits[0]?.bindings[5]).toBe('md-belanja-1');
    expect(atomicDebits[0]?.bindings[6]).toBe(150_000);

    // Balance drops to Rp 0, total_out_all_time incremented, monthly_summary_json preserves paid: true
    expect(db.state.depositAccount.balance).toBe(0);
    expect(db.state.depositAccount.total_out_all_time).toBe(150_000);
    const monthly = JSON.parse(db.state.depositAccount.monthly_summary_json);
    expect(monthly['2026-03']).toEqual({
      in: 150_000,
      out: 150_000,
      end_bal: 0,
      paid: true,
      refs: ['BATCH-BLJ-202603', json.sale_number],
    });

    // Critical Engine 2 invariants for POS Belanja
    expect(db.state.salesRows).toHaveLength(1);
    expect(db.state.cashFlowRows).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
  });

  it('returns 409 when balance is insufficient at pre-check without mutating member_deposits, cash_flow, sales, or sync_versions', async () => {
    const db = createPosCheckoutDb({ initialBalance: 50_000 });

    const res = await checkoutPost(
      makePosContext(db, {
        member_id: 'mem-1',
        transaction_date: '2026-03-15',
        items: [{ product_id: 'prod-1', qty: 1, price: 75_000 }],
        total_amount: 75_000,
        paid_cash: 0,
        paid_deposit: 75_000,
        paid_credit: 0,
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/tidak mencukupi/i);

    expect(db.getAtomicDepositDebits()).toHaveLength(0);
    expect(db.state.depositAccount.balance).toBe(50_000);
    expect(db.state.salesRows).toHaveLength(0);
    expect(db.state.cashFlowRows).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
  });

  it('returns 409 when atomic WHERE id = ? AND balance >= ? returns changes === 0 (concurrent race condition)', async () => {
    const db = createPosCheckoutDb({
      initialBalance: 150_000,
      simulateConcurrentBalanceDrain: true,
    });

    const res = await checkoutPost(
      makePosContext(db, {
        member_id: 'mem-1',
        transaction_date: '2026-03-15',
        items: [{ product_id: 'prod-1', qty: 2, price: 75_000 }],
        total_amount: 150_000,
        paid_cash: 0,
        paid_deposit: 150_000,
        paid_credit: 0,
      })
    );

    expect(res.status).toBe(409);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/konflik transaksi bersamaan|tidak mencukupi/i);

    expect(db.getAtomicDepositDebits()).toHaveLength(1);
    expect(db.state.salesRows).toHaveLength(0);
    expect(db.state.cashFlowRows).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
  });

  it('records only paid_cash in cash_flow on split payment (paid_deposit + paid_cash) with 0 deposit_transactions, 0 audit_logs, and 0 sync_versions bumps', async () => {
    const db = createPosCheckoutDb({ initialBalance: 100_000 });

    const res = await checkoutPost(
      makePosContext(db, {
        member_id: 'mem-1',
        transaction_date: '2026-03-15',
        items: [{ product_id: 'prod-1', qty: 2, price: 75_000 }],
        total_amount: 150_000,
        paid_cash: 50_000,
        paid_deposit: 100_000,
        paid_credit: 0,
      })
    );

    expect(res.status).toBe(201);
    expect(db.state.depositAccount.balance).toBe(0);
    expect(db.state.cashFlowRows).toHaveLength(1);
    expect(db.state.cashFlowRows[0]?.amount).toBe(50_000);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
  });

  it('rolls back member_deposits snapshot and returns 409 when product stock race occurs after deposit debit', async () => {
    const db = createPosCheckoutDb({
      initialBalance: 150_000,
      simulateProductStockRaceError: true,
    });

    const res = await checkoutPost(
      makePosContext(db, {
        member_id: 'mem-1',
        transaction_date: '2026-03-15',
        items: [{ product_id: 'prod-1', qty: 1, price: 75_000 }],
        total_amount: 75_000,
        paid_cash: 0,
        paid_deposit: 75_000,
        paid_credit: 0,
      })
    );

    expect(res.status).toBe(409);
    expect(db.state.depositAccount.balance).toBe(150_000);
    expect(db.state.depositAccount.total_out_all_time).toBe(0);
    expect(JSON.parse(db.state.depositAccount.monthly_summary_json)['2026-03']).toEqual({
      in: 150_000,
      out: 0,
      end_bal: 150_000,
      paid: true,
      refs: ['BATCH-BLJ-202603'],
    });
    expect(db.state.salesRows).toHaveLength(0);
    expect(db.state.cashFlowRows).toHaveLength(0);
    expect(db.getDepositTransactionWrites()).toHaveLength(0);
    expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
    expect(db.getSyncBumps()).toHaveLength(0);
  });
});
