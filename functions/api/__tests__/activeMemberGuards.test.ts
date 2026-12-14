import { describe, expect, it } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestPost as depositsBatchPost } from '../deposits/batch';
import { onRequestPost as flexibleCreditsPost } from '../flexible-credits/index';
import { onRequestPost as loansCreatePost } from '../loans/index';
import { onRequestPost as loansRepaymentsPost } from '../loans/repayments';
import { onRequestPost as posCheckoutPost } from '../pos/checkout';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tanggal_lahir: string | null;
  take_home_pay: number;
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
  usage_mode: string;
}

interface MemberDepositRow {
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

interface LoanTypeRow {
  id: string;
  code: string;
  name: string;
  max_duration_months: number;
  financing_scheme: string;
  default_markup_percent: number;
  is_active: number;
}

interface LoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  loan_type_code: string | null;
  refinanced_loan_id: string | null;
  topup_settlement_amount: number;
  purpose: string | null;
  item_description: string | null;
  amount: number;
  principal_amount: number;
  cost_price: number;
  markup_amount: number;
  tenor: number;
  agreed_tenor_months: number;
  monthly_target: number;
  planned_installment_amount: number;
  sisa_pinjaman: number;
  first_due_period: string | null;
  monthly_installment: number;
  last_installment_amount: number;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  next_unpaid_period: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  payment_history_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
  status: string;
  start_date: string | null;
  transaction_date: string;
  disbursed_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  applied_at: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  buy_price: number;
  sell_price: number;
  stock: number;
  min_stock_alert: number;
  is_active: number;
}

interface CashFlowRow {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by: string | null;
  created_at: string;
}

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-1',
    email: 'admin@siskop.test',
    full_name: 'Admin Koperasi',
    role: 'admin',
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function makeMember(
  id: string,
  nrp: string,
  nama: string,
  membershipStatus: string,
  status?: string
): MemberRow {
  return {
    id,
    nrp,
    nama,
    satker: 'POLRES',
    status: status ?? (membershipStatus === 'ACTIVE' ? 'aktif' : 'nonaktif'),
    membership_status: membershipStatus,
    tanggal_lahir: '1990-01-15',
    take_home_pay: 6_000_000,
  };
}

function makeLoanRow(overrides: Partial<LoanRow> & Pick<LoanRow, 'id' | 'member_id'>): LoanRow {
  const principal = overrides.principal_amount ?? overrides.amount ?? 6_000_000;
  const tenor = overrides.agreed_tenor_months ?? overrides.tenor ?? 6;
  const monthly = overrides.monthly_installment ?? Math.floor(principal / tenor);
  const last = overrides.last_installment_amount ?? principal - monthly * (tenor - 1);
  return {
    loan_number: `LN2601-${overrides.id.slice(-4).toUpperCase()}`,
    loan_type_id: 'lt-reguler',
    loan_type_code: 'REGULER',
    refinanced_loan_id: null,
    topup_settlement_amount: 0,
    purpose: 'Kebutuhan Anggota',
    item_description: null,
    amount: principal,
    principal_amount: principal,
    cost_price: principal,
    markup_amount: 0,
    tenor,
    agreed_tenor_months: tenor,
    monthly_target: monthly,
    planned_installment_amount: monthly,
    sisa_pinjaman: principal,
    first_due_period: '2026-02',
    monthly_installment: monthly,
    last_installment_amount: last,
    paid_terms_count: 0,
    paid_principal: 0,
    remaining_principal: principal,
    next_unpaid_period: '2026-02',
    closed_at: null,
    closed_reason: null,
    payment_history_json: '[]',
    monthly_summary_json: '{}',
    yearly_summary_json: '{}',
    status: 'active',
    start_date: '2026-01-10',
    transaction_date: '2026-01-10',
    disbursed_at: '2026-01-10',
    approved_by: 'admin-1',
    approved_at: '2026-01-10T08:00:00.000Z',
    applied_at: '2026-01-10T08:00:00.000Z',
    notes: null,
    created_at: '2026-01-10T08:00:00.000Z',
    updated_at: '2026-01-10T08:00:00.000Z',
    ...overrides,
  };
}

function createGuardsTestDb(seed?: {
  members?: MemberRow[];
  depositTypes?: DepositTypeRow[];
  memberDeposits?: MemberDepositRow[];
  loanTypes?: LoanTypeRow[];
  loans?: LoanRow[];
  products?: ProductRow[];
  cashFlows?: CashFlowRow[];
}) {
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const depositTypes: DepositTypeRow[] = [
    ...(seed?.depositTypes ?? [
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', usage_mode: 'RUTIN' },
      {
        id: 'dt-belanja',
        code: 'BELANJA',
        name: 'Simpanan Belanja',
        usage_mode: 'KHUSUS_BELANJA_POS',
      },
    ]),
  ];
  const memberDeposits: MemberDepositRow[] = [...(seed?.memberDeposits ?? [])];
  const loanTypes: LoanTypeRow[] = [
    ...(seed?.loanTypes ?? [
      {
        id: 'lt-reguler',
        code: 'REGULER',
        name: 'Pinjaman Reguler',
        max_duration_months: 60,
        financing_scheme: 'CASH_ZERO_INTEREST',
        default_markup_percent: 0,
        is_active: 1,
      },
    ]),
  ];
  const loans: LoanRow[] = [...(seed?.loans ?? [])];
  const products: ProductRow[] = [
    ...(seed?.products ?? [
      {
        id: 'prod-1',
        sku: 'SKU-001',
        name: 'Beras 5kg',
        buy_price: 55_000,
        sell_price: 70_000,
        stock: 20,
        min_stock_alert: 5,
        is_active: 1,
      },
    ]),
  ];
  const flexibleCredits: Array<Record<string, unknown>> = [];
  const sales: Array<Record<string, unknown>> = [];
  const saleItems: Array<Record<string, unknown>> = [];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const executedSql: RecordedStatement[] = [];

  const joinDepositRows = () =>
    memberDeposits
      .map((md) => {
        const dt = depositTypes.find((t) => t.id === md.deposit_type_id);
        const m = members.find((mem) => mem.id === md.member_id);
        if (!dt || !m) return null;
        return {
          ...md,
          md_deposit_type_code: md.deposit_type_code,
          deposit_type_code: dt.code,
          deposit_type_name: dt.name,
          dt_usage_mode: dt.usage_mode,
          member_nrp: m.nrp,
          member_nama: m.nama,
          member_satker: m.satker,
          member_status: m.status,
          member_membership_status: m.membership_status,
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

  const joinLoanRow = (l: LoanRow) => {
    const m = members.find((mem) => mem.id === l.member_id);
    const lt = loanTypes.find((t) => t.id === l.loan_type_id);
    return {
      ...l,
      member_nrp: m?.nrp ?? '',
      member_nama: m?.nama ?? '',
      member_satker: m?.satker ?? null,
      member_status_legacy: m?.status ?? 'aktif',
      member_membership_status: m?.membership_status ?? 'ACTIVE',
      lt_code: lt?.code ?? l.loan_type_code ?? 'REGULER',
      loan_type_name: lt?.name ?? 'Pinjaman Reguler',
    };
  };

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM anggota WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return members.find((m) => m.id === id) ?? null;
    }

    if (norm.includes('FROM deposit_types') && norm.includes('KHUSUS_BELANJA_POS')) {
      return depositTypes.find((d) => d.usage_mode === 'KHUSUS_BELANJA_POS') ?? null;
    }

    if (norm.includes('FROM member_deposits') && norm.includes('WHERE member_id = ? AND deposit_type_id = ?')) {
      const mId = String(bindings[0] ?? '');
      const dtId = String(bindings[1] ?? '');
      return memberDeposits.find((md) => md.member_id === mId && md.deposit_type_id === dtId) ?? null;
    }

    if (norm.includes('FROM loan_types WHERE id = ?')) {
      return loanTypes.find((t) => t.id === String(bindings[0] ?? '')) ?? null;
    }
    if (norm.includes('FROM loan_types WHERE UPPER(code) = ?')) {
      const code = String(bindings[0] ?? '').toUpperCase();
      return loanTypes.find((t) => t.code.toUpperCase() === code) ?? null;
    }
    if (norm.includes('FROM loan_types WHERE is_active = 1')) {
      return loanTypes.find((t) => t.is_active === 1) ?? null;
    }

    if (norm.includes('FROM loans l') && norm.includes("LOWER(l.status) = 'active'")) {
      const memberId = String(bindings[0] ?? '');
      const typeCode = String(bindings[1] ?? '').toUpperCase();
      const matched = loans.find(
        (l) =>
          l.member_id === memberId &&
          l.status.toLowerCase() === 'active' &&
          String(l.loan_type_code || 'REGULER').toUpperCase() === typeCode
      );
      return matched ? joinLoanRow(matched) : null;
    }

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = loans.find((l) => l.id === id);
      return found ? joinLoanRow(found) : null;
    }

    if (norm.includes('FROM loans WHERE refinanced_loan_id = ?')) {
      return null;
    }

    if (norm.includes('FROM flexible_credits fc') && norm.includes("fc.status = 'ACTIVE'")) {
      const memberId = String(bindings[0] ?? '');
      const creditType = String(bindings[1] ?? '').toUpperCase();
      return (
        flexibleCredits.find(
          (fc) =>
            fc.member_id === memberId &&
            String(fc.credit_type).toUpperCase() === creditType &&
            fc.status === 'ACTIVE'
        ) ?? null
      );
    }

    if (norm.includes('COALESCE(SUM(dt.default_amount), 0) AS total_rutin')) {
      return { total_rutin: 0 };
    }

    if (norm.includes("FROM cashier_shifts WHERE cashier_id = ? AND status = 'open'")) {
      return { id: 'shift-open-1' };
    }

    if (norm.includes('FROM cash_flow') && norm.includes('WHERE reference_id = ? AND direction = ?')) {
      const refId = String(bindings[0] ?? '');
      const dir = String(bindings[1] ?? '');
      return cashFlows.find((cf) => cf.reference_id === refId && cf.direction === dir) ?? null;
    }

    return null;
  };

  const executeAll = (sql: string, bindings: unknown[]) => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, code, name, usage_mode FROM deposit_types')) {
      return { results: [...depositTypes], success: true };
    }

    if (norm.includes('FROM anggota WHERE id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: members.filter((m) => idSet.has(m.id)), success: true };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: joinDepositRows().filter((r) => idSet.has(r.id)), success: true };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.member_id IN')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: joinDepositRows().filter((r) => idSet.has(r.member_id)), success: true };
    }

    if (norm.includes('FROM member_deposits md') && norm.includes('WHERE md.monthly_summary_json LIKE ?')) {
      const rawLike = String(bindings[0] ?? '').replace(/^%|%$/g, '').replace(/\\([%_\\])/g, '$1');
      return {
        results: joinDepositRows().filter((r) => r.monthly_summary_json.includes(rawLike)),
        success: true,
      };
    }

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: loans.filter((l) => idSet.has(l.id)).map(joinLoanRow), success: true };
    }

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.member_id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: loans
          .filter((l) => idSet.has(l.member_id) && ['active', 'approved', 'berjalan', 'disbursed'].includes(l.status.toLowerCase()))
          .map(joinLoanRow),
        success: true,
      };
    }

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.member_id = ?')) {
      const memberId = String(bindings[0] ?? '');
      return {
        results: loans
          .filter((l) => l.member_id === memberId && ['active', 'approved', 'berjalan', 'disbursed'].includes(l.status.toLowerCase()))
          .map(joinLoanRow),
        success: true,
      };
    }

    if (norm.includes('FROM loans l') && norm.includes('l.payment_history_json LIKE ?')) {
      const needle = String(bindings[0] ?? '').replace(/^%|%$/g, '').replace(/\\([%_\\])/g, '$1');
      return {
        results: loans.filter((l) => l.payment_history_json.includes(needle)).map(joinLoanRow),
        success: true,
      };
    }

    if (norm.startsWith('SELECT loan_number FROM loans WHERE loan_number LIKE ?')) {
      return { results: [], success: true };
    }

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

    if (norm.startsWith('INSERT OR IGNORE INTO member_deposits')) {
      const [id, memberId, depositTypeId, depositTypeCode, nowIso] = bindings;
      memberDeposits.push({
        id: String(id),
        member_id: String(memberId),
        deposit_type_id: String(depositTypeId),
        deposit_type_code: String(depositTypeCode),
        balance: 0,
        total_in_all_time: 0,
        total_out_all_time: 0,
        last_paid_period: null,
        custom_monthly_rate: null,
        status: 'ACTIVE',
        is_terminated: 0,
        monthly_summary_json: '{}',
        yearly_summary_json: '{}',
      });
      void nowIso;
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE member_deposits SET balance = ?')) {
      const [
        balance,
        totalIn,
        totalOut,
        lastPaidPeriod,
        status,
        monthlyJson,
        yearlyJson,
        isTerminated,
        _updatedAt,
        id,
      ] = bindings;
      const target = memberDeposits.find((d) => d.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.balance = Number(balance);
      target.total_in_all_time = Number(totalIn);
      target.total_out_all_time = Number(totalOut);
      target.last_paid_period = lastPaidPeriod === null ? null : String(lastPaidPeriod);
      target.status = String(status);
      target.monthly_summary_json = String(monthlyJson);
      target.yearly_summary_json = String(yearlyJson);
      target.is_terminated = Number(isTerminated);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO loans')) {
      loans.push(
        makeLoanRow({
          id: String(bindings[0]),
          loan_number: String(bindings[1]),
          member_id: String(bindings[2]),
          loan_type_id: String(bindings[3]),
          loan_type_code: String(bindings[4]),
          principal_amount: Number(bindings[9]),
          amount: Number(bindings[8]),
          tenor: Number(bindings[12]),
          agreed_tenor_months: Number(bindings[13]),
          status: String(bindings[30]),
        })
      );
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE loans SET ')) {
      const loanId = String(bindings[bindings.length - 1] ?? '');
      const target = loans.find((l) => l.id === loanId);
      if (!target) return { success: true, meta: { changes: 0 } };
      target.paid_terms_count = Number(bindings[5]);
      target.paid_principal = Number(bindings[6]);
      target.remaining_principal = Number(bindings[7]);
      target.sisa_pinjaman = Number(bindings[8]);
      target.next_unpaid_period = bindings[9] === null ? null : String(bindings[9]);
      target.payment_history_json = String(bindings[10]);
      target.monthly_summary_json = String(bindings[11]);
      target.yearly_summary_json = String(bindings[12]);
      target.status = String(bindings[13]);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO flexible_credits')) {
      flexibleCredits.push({
        id: bindings[0],
        member_id: bindings[1],
        credit_type: bindings[2],
        remaining_balance: bindings[8],
        status: bindings[11],
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE products SET stock = CASE WHEN stock >= ?')) {
      const [neededQty, _subQty, _updatedAt, prodId] = bindings;
      const prod = products.find((p) => p.id === String(prodId));
      if (!prod) return { success: true, meta: { changes: 0 } };
      prod.stock -= Number(neededQty);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sales')) {
      sales.push({
        id: bindings[0],
        sale_number: bindings[1],
        member_id: bindings[2],
        total_amount: bindings[7],
        paid_cash: bindings[8],
        paid_deposit: bindings[9],
        paid_credit: bindings[10],
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sale_items')) {
      saleItems.push({ id: bindings[0], sale_id: bindings[1], product_id: bindings[2] });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow')) {
      cashFlows.push({
        id: String(bindings[0]),
        direction: 'in',
        amount: Number(bindings[1]),
        category: String(bindings[4] ?? 'general'),
        reference_id: bindings[2] === null ? null : String(bindings[2]),
        description: bindings[3] === null ? null : String(bindings[3]),
        transaction_date: String(bindings[5] ?? '2026-03-20'),
        created_by: bindings[6] === null ? null : String(bindings[6]),
        created_at: String(bindings[7] ?? '2026-03-20T00:00:00Z'),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM cash_flow WHERE id = ?')) {
      const idx = cashFlows.findIndex((cf) => cf.id === String(bindings[0] ?? ''));
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      cashFlows.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }

    return { success: true, meta: { changes: 1 } };
  };

  const makeStmt = (sql: string, bindings: unknown[] = []) => ({
    bind: (...nextBindings: unknown[]) => makeStmt(sql, nextBindings),
    first: async <T = unknown>() => executeFirst(sql, bindings) as T,
    all: async <T = unknown>() => executeAll(sql, bindings) as { results: T[]; success: true },
    run: async () => executeRun(sql, bindings),
    raw: async () => [],
  });

  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const results = [];
      for (const s of stmts) {
        results.push(await s.run());
      }
      return results;
    },
    exec: async () => ({ count: 0, duration: 0 }),
    dump: async () => new ArrayBuffer(0),
    executedSql,
    state: {
      members,
      memberDeposits,
      loans,
      products,
      flexibleCredits,
      sales,
      cashFlows,
    },
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof createGuardsTestDb>,
  body?: unknown,
  user?: AuthUser
) {
  return {
    request: new Request(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: {
      user: user ?? makeAdminUser(),
      sessionId: 'sess-active-guards',
    },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

function assertCleanAuditAndLegacyInvariants(db: ReturnType<typeof createGuardsTestDb>) {
  const auditHits = db.executedSql.filter((s) => /\baudit_logs\b/i.test(s.sql));
  expect(auditHits).toHaveLength(0);

  const legacyWriteHits = db.executedSql.filter((s) => {
    const isWrite = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(s.sql);
    if (!isWrite) return false;
    return /\b(deposit_transactions|loan_schedules|loan_repayments|loan_installments|store_credit_installment_plans|store_credit_schedules|store_credit_payments|failed_debits|failed_debit_payments)\b/i.test(
      s.sql
    );
  });
  expect(legacyWriteHits).toHaveLength(0);

  const resignHits = db.executedSql.filter((s) =>
    /\b(PENDING_RESIGNED|READY_TO_RESIGN)\b/i.test(s.sql)
  );
  expect(resignHits).toHaveLength(0);
}

describe('Phase 119.5 Active-Member (ACTIVE-Only) Guards Across Transaction Endpoints', () => {
  it('POST /api/deposits/batch rejects RESIGNED_DEBT, RESIGNED, SUSPENDED, and nonaktif members with 403 MEMBER_NOT_ACTIVE while allowing ACTIVE and historical cancel_pembayaran', async () => {
    const db = createGuardsTestDb({
      members: [
        makeMember('mem-active', '90001', 'Anggota Aktif', 'ACTIVE', 'aktif'),
        makeMember('mem-rdebt', '90002', 'Eks Anggota Hutang', 'RESIGNED_DEBT', 'nonaktif'),
        makeMember('mem-resigned', '90003', 'Eks Anggota Lunas', 'RESIGNED', 'nonaktif'),
        makeMember('mem-susp', '90004', 'Anggota Ditangguhkan', 'SUSPENDED', 'nonaktif'),
        makeMember('mem-leg-non', '90005', 'Status Nonaktif', 'ACTIVE', 'nonaktif'),
      ],
      memberDeposits: [
        {
          id: 'md-rdebt',
          member_id: 'mem-rdebt',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 0,
          total_in_all_time: 100_000,
          total_out_all_time: 100_000,
          last_paid_period: '2026-02',
          custom_monthly_rate: null,
          status: 'TERMINATED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify({
            '2026-02': { in: 100_000, out: 0, end_bal: 100_000, paid: true, refs: ['BATCH-HIST-01'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 100_000, out: 0, end_bal: 100_000, paid_months: 1 },
          }),
        },
        {
          id: 'md-susp',
          member_id: 'mem-susp',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          last_paid_period: '2026-02',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2026-02': { in: 100_000, out: 0, end_bal: 100_000, paid: true, refs: ['BATCH-HIST-01'] },
          }),
          yearly_summary_json: JSON.stringify({
            '2026': { in: 100_000, out: 0, end_bal: 100_000, paid_months: 1 },
          }),
        },
      ],
    });

    // Reject by member_id for RESIGNED_DEBT, RESIGNED, SUSPENDED, legacy nonaktif
    for (const badId of ['mem-rdebt', 'mem-resigned', 'mem-susp', 'mem-leg-non']) {
      const res = await depositsBatchPost(
        makeContext('https://example.com/api/deposits/batch', 'POST', db, {
          period_year: 2026,
          period_month: 3,
          items: [{ member_id: badId, deposit_type_code: 'WAJIB', amount: 100_000 }],
        })
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe('MEMBER_NOT_ACTIVE');
    }

    // Reject by explicit member_deposit_id for RESIGNED_DEBT
    const explicitAccRes = await depositsBatchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        period_year: 2026,
        period_month: 3,
        items: [{ member_deposit_id: 'md-rdebt', amount: 100_000 }],
      })
    );
    expect(explicitAccRes.status).toBe(403);
    expect(((await explicitAccRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // Allow ACTIVE member
    const okRes = await depositsBatchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        period_year: 2026,
        period_month: 3,
        items: [{ member_id: 'mem-active', deposit_type_code: 'WAJIB', amount: 100_000 }],
      })
    );
    expect(okRes.status).toBe(201);

    // Do NOT break cancel_pembayaran on historical batch if member later became non-ACTIVE
    const cancelRes = await depositsBatchPost(
      makeContext('https://example.com/api/deposits/batch', 'POST', db, {
        action: 'cancel_pembayaran',
        period_year: 2026,
        period_month: 2,
        batch_ref: 'BATCH-HIST-01',
        record_cash_flow: false,
        items: [{ member_deposit_id: 'md-susp', amount: 100_000 }],
      })
    );
    expect(cancelRes.status).toBe(200);
    assertCleanAuditAndLegacyInvariants(db);
  });

  it('POST /api/loans rejects RESIGNED_DEBT, RESIGNED, SUSPENDED, and BLOCKED members with 403 MEMBER_NOT_ACTIVE while allowing ACTIVE', async () => {
    const db = createGuardsTestDb({
      members: [
        makeMember('mem-active', '90001', 'Anggota Aktif', 'ACTIVE', 'aktif'),
        makeMember('mem-rdebt', '90002', 'Eks Anggota Hutang', 'RESIGNED_DEBT', 'nonaktif'),
        makeMember('mem-resigned', '90003', 'Eks Anggota Lunas', 'RESIGNED', 'nonaktif'),
        makeMember('mem-susp', '90004', 'Anggota Ditangguhkan', 'SUSPENDED', 'nonaktif'),
        makeMember('mem-blk', '90005', 'Anggota Diblokir', 'BLOCKED', 'nonaktif'),
      ],
    });

    for (const badId of ['mem-rdebt', 'mem-resigned', 'mem-susp', 'mem-blk']) {
      const res = await loansCreatePost(
        makeContext('https://example.com/api/loans', 'POST', db, {
          member_id: badId,
          loan_type_code: 'REGULER',
          principal_amount: 3_000_000,
          tenor: 6,
        })
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe('MEMBER_NOT_ACTIVE');
    }
    expect(db.state.loans).toHaveLength(0);

    const okRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-active',
        loan_type_code: 'REGULER',
        principal_amount: 3_000_000,
        tenor: 6,
      })
    );
    expect(okRes.status).toBe(201);
    expect(db.state.loans).toHaveLength(1);
    assertCleanAuditAndLegacyInvariants(db);
  });

  it('POST /api/loans/repayments rejects scheduled payments for RESIGNED_DEBT and RESIGNED across pay/bulk_settle/pelunasan/batch_fifo/matrix_bulk_settle, keeps cancel_pembayaran working, and emits zero PENDING_RESIGNED -> READY_TO_RESIGN mutations', async () => {
    const paidHistEntry = JSON.stringify([
      {
        ref: 'KW-HIST-2026-02',
        date: '2026-02-25',
        period: '2026-02',
        kind: 'REGULAR',
        from_term: 1,
        to_term: 1,
        amount: 1_000_000,
      },
    ]);
    const db = createGuardsTestDb({
      members: [
        makeMember('mem-active', '90001', 'Anggota Aktif', 'ACTIVE', 'aktif'),
        makeMember('mem-rdebt', '90002', 'Eks Anggota Hutang', 'RESIGNED_DEBT', 'nonaktif'),
        makeMember('mem-resigned', '90003', 'Eks Anggota Lunas', 'RESIGNED', 'nonaktif'),
      ],
      loans: [
        makeLoanRow({
          id: 'loan-rdebt',
          member_id: 'mem-rdebt',
          status: 'active',
        }),
        makeLoanRow({
          id: 'loan-resigned',
          member_id: 'mem-resigned',
          status: 'active',
          paid_terms_count: 1,
          paid_principal: 1_000_000,
          remaining_principal: 5_000_000,
          sisa_pinjaman: 5_000_000,
          next_unpaid_period: '2026-03',
          payment_history_json: paidHistEntry,
        }),
        makeLoanRow({
          id: 'loan-active-last',
          member_id: 'mem-active',
          principal_amount: 1_000_000,
          amount: 1_000_000,
          tenor: 1,
          agreed_tenor_months: 1,
          monthly_installment: 1_000_000,
          last_installment_amount: 1_000_000,
          remaining_principal: 1_000_000,
          sisa_pinjaman: 1_000_000,
        }),
      ],
    });

    // Single pay
    for (const loanId of ['loan-rdebt', 'loan-resigned']) {
      const res = await loansRepaymentsPost(
        makeContext('https://example.com/api/loans/repayments', 'POST', db, {
          action: 'pay',
          loan_id: loanId,
          amount: 1_000_000,
        })
      );
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');
    }

    // bulk_settle
    const bulkSettleRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'bulk_settle',
        loan_id: 'loan-rdebt',
        schedule_ids: ['virt:loan-rdebt:1'],
      })
    );
    expect(bulkSettleRes.status).toBe(403);
    expect(((await bulkSettleRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // pelunasan
    const pelunasanRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'pelunasan',
        loan_id: 'loan-resigned',
      })
    );
    expect(pelunasanRes.status).toBe(403);
    expect(((await pelunasanRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // batch_fifo via items (loan_id)
    const batchItemsRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'batch_fifo',
        cutoff_year: 2026,
        cutoff_month: 3,
        items: [{ loan_id: 'loan-rdebt', amount: 1_000_000 }],
      })
    );
    expect(batchItemsRes.status).toBe(403);
    expect(((await batchItemsRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // matrix_bulk_settle via loan_ids
    const matrixRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'matrix_bulk_settle',
        cutoff_year: 2026,
        cutoff_month: 3,
        loan_ids: ['loan-resigned'],
      })
    );
    expect(matrixRes.status).toBe(403);
    expect(((await matrixRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // batch_fifo via member_id when member has 0 active loans (already closed at clearance)
    db.state.loans.splice(0, 1);
    const batchMemberRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'batch_fifo',
        cutoff_year: 2026,
        cutoff_month: 3,
        items: [{ member_id: 'mem-rdebt', amount: 1_000_000 }],
      })
    );
    expect(batchMemberRes.status).toBe(403);
    expect(((await batchMemberRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

    // Historical cancel_pembayaran remains allowed even if member is RESIGNED
    const cancelRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'cancel_pembayaran',
        schedule_id: 'virt:loan-resigned:1',
        record_cash_flow: false,
      })
    );
    expect(cancelRes.status).toBe(200);

    // ACTIVE member payoff succeeds without legacy PENDING_RESIGNED -> READY_TO_RESIGN SQL
    const activePayoffRes = await loansRepaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'pay',
        loan_id: 'loan-active-last',
        amount: 1_000_000,
      })
    );
    expect(activePayoffRes.status).toBe(200);
    assertCleanAuditAndLegacyInvariants(db);
  });

  it('POST /api/flexible-credits rejects BON_TOKO, DANA_TALANGAN, and BAYAR_SENDIRI for RESIGNED_DEBT and RESIGNED with 403 MEMBER_NOT_ACTIVE while allowing ACTIVE', async () => {
    const db = createGuardsTestDb({
      members: [
        makeMember('mem-active', '90001', 'Anggota Aktif', 'ACTIVE', 'aktif'),
        makeMember('mem-rdebt', '90002', 'Eks Anggota Hutang', 'RESIGNED_DEBT', 'nonaktif'),
        makeMember('mem-resigned', '90003', 'Eks Anggota Lunas', 'RESIGNED', 'nonaktif'),
      ],
    });

    for (const [memberId, expectedStatus] of [
      ['mem-rdebt', 'RESIGNED_DEBT'],
      ['mem-resigned', 'RESIGNED'],
    ] as const) {
      for (const creditType of ['BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI'] as const) {
        const res = await flexibleCreditsPost(
          makeContext('https://example.com/api/flexible-credits', 'POST', db, {
            member_id: memberId,
            credit_type: creditType,
            amount: 250_000,
            due_date: '2026-04-30',
            transaction_date: '2026-03-20',
          })
        );
        expect(res.status).toBe(403);
        const body = (await res.json()) as { code: string; error: string };
        expect(body.code).toBe('MEMBER_NOT_ACTIVE');
        expect(body.error).toBe(
          `Anggota berstatus ${expectedStatus} tidak diizinkan menambah piutang baru.`
        );
      }
    }
    expect(db.state.flexibleCredits).toHaveLength(0);

    const okRes = await flexibleCreditsPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-active',
        credit_type: 'DANA_TALANGAN',
        amount: 250_000,
        due_date: '2026-04-30',
        transaction_date: '2026-03-20',
      })
    );
    expect(okRes.status).toBe(201);
    expect(db.state.flexibleCredits).toHaveLength(1);
    assertCleanAuditAndLegacyInvariants(db);
  });

  it('POST /api/pos/checkout rejects paid_deposit > 0 or paid_credit > 0 for RESIGNED_DEBT and RESIGNED (403 MEMBER_NOT_ACTIVE), while allowing paid_cash-only checkouts', async () => {
    const db = createGuardsTestDb({
      members: [
        makeMember('mem-rdebt', '90002', 'Eks Anggota Hutang', 'RESIGNED_DEBT', 'nonaktif'),
        makeMember('mem-resigned', '90003', 'Eks Anggota Lunas', 'RESIGNED', 'nonaktif'),
      ],
      memberDeposits: [
        {
          id: 'md-blj-rdebt',
          member_id: 'mem-rdebt',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 500_000,
          total_in_all_time: 500_000,
          total_out_all_time: 0,
          last_paid_period: '2026-02',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
        },
      ],
    });

    for (const memberId of ['mem-rdebt', 'mem-resigned']) {
      // paid_deposit > 0 rejected
      const depRes = await posCheckoutPost(
        makeContext('https://example.com/api/pos/checkout', 'POST', db, {
          member_id: memberId,
          items: [{ product_id: 'prod-1', product_name: 'Beras 5kg', qty: 1, price: 70_000 }],
          total_amount: 70_000,
          paid_cash: 0,
          paid_deposit: 70_000,
          paid_credit: 0,
          transaction_date: '2026-03-20',
        })
      );
      expect(depRes.status).toBe(403);
      expect(((await depRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');

      // paid_credit > 0 rejected
      const creditRes = await posCheckoutPost(
        makeContext('https://example.com/api/pos/checkout', 'POST', db, {
          member_id: memberId,
          items: [{ product_id: 'prod-1', product_name: 'Beras 5kg', qty: 1, price: 70_000 }],
          total_amount: 70_000,
          paid_cash: 0,
          paid_deposit: 0,
          paid_credit: 70_000,
          credit_due_date: '2026-04-30',
          transaction_date: '2026-03-20',
        })
      );
      expect(creditRes.status).toBe(403);
      expect(((await creditRes.json()) as { code: string }).code).toBe('MEMBER_NOT_ACTIVE');
    }

    expect(db.state.sales).toHaveLength(0);
    expect(db.state.products[0]!.stock).toBe(20);

    // Cash-only purchase by non-member (member_id: null) succeeds
    const guestCashRes = await posCheckoutPost(
      makeContext('https://example.com/api/pos/checkout', 'POST', db, {
        member_id: null,
        items: [{ product_id: 'prod-1', product_name: 'Beras 5kg', qty: 1, price: 70_000 }],
        total_amount: 70_000,
        paid_cash: 70_000,
        paid_deposit: 0,
        paid_credit: 0,
        transaction_date: '2026-03-20',
      })
    );
    expect(guestCashRes.status).toBe(201);

    // Cash-only purchase even when member_id points to RESIGNED_DEBT succeeds
    const exMemberCashRes = await posCheckoutPost(
      makeContext('https://example.com/api/pos/checkout', 'POST', db, {
        member_id: 'mem-rdebt',
        items: [{ product_id: 'prod-1', product_name: 'Beras 5kg', qty: 1, price: 70_000 }],
        total_amount: 70_000,
        paid_cash: 70_000,
        paid_deposit: 0,
        paid_credit: 0,
        transaction_date: '2026-03-20',
      })
    );
    expect(exMemberCashRes.status).toBe(201);
    expect(db.state.sales).toHaveLength(2);
    expect(db.state.products[0]!.stock).toBe(18);
    assertCleanAuditAndLegacyInvariants(db);
  });
});
