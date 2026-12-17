import { describe, expect, it } from 'vitest';
import {
  applyDepositClearanceCloseout,
  applyDepositIn,
  createDepositEngineState,
} from '../../../../src/shared/engines/depositSummaryEngine';
import { createFlexibleCreditCycle } from '../../../../src/shared/engines/flexibleCreditEngine';
import {
  applyFifoLoanPayment,
  createLoanEngineState,
} from '../../../../src/shared/engines/loanScheduleEngine';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import {
  onRequestGet as yearEndGet,
  type YearEndClosingPreviewD1,
  type YearEndPreviewStampsD1,
} from '../index';
import { onRequestGet as previewGet } from '../preview';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
  tables: string[];
  isWrite: boolean;
  resultRowsRead: number;
  scannedRows: number;
}

interface MockMemberRow {
  id: string;
  nrp: string;
  nama: string;
  tanggal_lahir: string | null;
  nomor_referensi: string | null;
  satker: string | null;
  status: string;
  membership_status: string;
}

interface MockMonthlyClosingRow {
  fiscal_year: number;
  period_month: number;
  cutoff_date: string;
  updated_at: string;
}

interface MockMonthlyMemberSummaryRow {
  fiscal_year: number;
  period_month: number;
  member_id: string;
  member_nrp: string;
  member_name: string;
  member_status: string;
  closing_savings_total: number;
  ytd_shopping: number;
  ytd_loan_margin: number;
}

interface MockSyncVersionRow {
  table_name: string;
  version: number;
  updated_at: string;
}

interface MockFiscalMonthlySummaryRow {
  fiscal_year: number;
  period_month: number;
  needs_recalc: number;
  updated_at: string;
}

interface MockDataset {
  members: MockMemberRow[];
  memberDeposits: Array<{
    id: string;
    member_id: string;
    deposit_type_id: string;
    deposit_type_code: string;
    status: string;
    balance: number;
    monthly_summary_json: string;
    yearly_summary_json: string;
    created_at: string;
  }>;
  loans: Array<Record<string, unknown>>;
  flexibleCredits: Array<{
    id: string;
    member_id: string;
    credit_type: string;
    total_principal_accumulated: number;
    total_paid: number;
    remaining_balance: number;
    status: string;
    additions_json: string;
    installments_json: string;
    opened_date: string;
    closed_at: string | null;
  }>;
  memberSettlements: Array<{
    id: string;
    member_id: string;
    settlement_date: string;
    settlement_type: string;
    residual_credit_id: string | null;
    shu_eligible_year: number;
    shu_status: string;
    shu_closing_id: string | null;
    shu_distributed_amount: number;
    shu_compensated_amount: number;
    shu_payout_mode: string | null;
    shu_basis_savings_json: string;
    shu_basis_usaha_json: string;
    created_at: string;
    updated_at: string;
  }>;
  sales: Array<{
    id: string;
    member_id: string | null;
    total_amount: number;
    paid_cash: number;
    paid_credit: number;
    sale_status: string;
    transaction_date: string | null;
    period_year: number | null;
    period_month: number | null;
    created_at: string;
  }>;
  saleItems: Array<{
    sale_id: string;
    qty: number;
    item_buy_price: number;
    master_buy_price: number | null;
    eff_date: string;
    paid_credit: number;
  }>;
  cashFlow: Array<{
    id: string;
    direction: 'in' | 'out';
    amount: number;
    category: string;
    reference_id: string | null;
    description: string | null;
    transaction_date: string | null;
    created_at: string;
  }>;
  stockOpnameAdjustments: Array<{
    qty_in: number;
    qty_out: number;
    unit_cost: number;
    created_at: string;
  }>;
  monthlyClosings: MockMonthlyClosingRow[];
  monthlyMemberSummaries: MockMonthlyMemberSummaryRow[];
  ratShuSettings: Array<Record<string, unknown>>;
  fiscalYearClosings: Array<Record<string, unknown>>;
  shuMemberDistributions: Array<Record<string, unknown>>;
  fiscalMonthlySummaries: MockFiscalMonthlySummaryRow[];
  syncVersions: MockSyncVersionRow[];
}

function extractReferencedTables(sql: string): string[] {
  const stripped = sql.replace(/'[^']*'/g, "''");
  const matches = [
    ...stripped.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gi),
  ];
  return Array.from(new Set(matches.map((m) => m[1].toLowerCase())));
}

function createEmptyDataset(): MockDataset {
  return {
    members: [],
    memberDeposits: [],
    loans: [],
    flexibleCredits: [],
    memberSettlements: [],
    sales: [],
    saleItems: [],
    cashFlow: [],
    stockOpnameAdjustments: [],
    monthlyClosings: [],
    monthlyMemberSummaries: [],
    ratShuSettings: [],
    fiscalYearClosings: [],
    shuMemberDistributions: [],
    fiscalMonthlySummaries: [],
    syncVersions: [
      { table_name: 'anggota', version: 1, updated_at: '2026-01-01T00:00:00.000Z' },
      { table_name: 'member_deposits', version: 1, updated_at: '2026-01-01T00:00:00.000Z' },
      { table_name: 'active_loans', version: 1, updated_at: '2026-01-01T00:00:00.000Z' },
      { table_name: 'flexible_credits', version: 1, updated_at: '2026-01-01T00:00:00.000Z' },
      { table_name: 'products', version: 9, updated_at: '2026-01-01T00:00:00.000Z' },
    ],
  };
}

function createMockDb(seed?: Partial<MockDataset>) {
  const data: MockDataset = {
    ...createEmptyDataset(),
    ...seed,
  };
  const queries: RecordedQuery[] = [];
  const auditLogTouches: RecordedQuery[] = [];
  const legacyWriteTouches: RecordedQuery[] = [];

  function normSql(sql: string): string {
    return sql.replace(/\s+/g, ' ').trim();
  }

  function recordQuery(
    rawSql: string,
    bindings: unknown[],
    resultRowsRead: number,
    scannedRows: number
  ) {
    const upper = rawSql.toUpperCase();
    const isWrite = /\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(upper);
    const tables = extractReferencedTables(rawSql);
    const entry: RecordedQuery = {
      sql: normSql(rawSql),
      bindings: [...bindings],
      tables,
      isWrite,
      resultRowsRead,
      scannedRows,
    };
    queries.push(entry);
    if (tables.includes('audit_logs') || upper.includes('AUDIT_LOGS')) {
      auditLogTouches.push(entry);
    }
    if (
      isWrite &&
      tables.some((t) =>
        [
          'deposit_transactions',
          'loan_repayments',
          'loan_schedules',
          'store_credit_payments',
          'failed_debits',
        ].includes(t)
      )
    ) {
      legacyWriteTouches.push(entry);
    }
  }

  function resolveFirst(
    rawSql: string,
    bindings: unknown[]
  ): { row: unknown; scannedRows: number } {
    const sql = normSql(rawSql);

    if (sql.includes('FROM rat_shu_settings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      const match = data.ratShuSettings.find((r) => Number(r.fiscal_year) === fy) ?? null;
      return { row: match, scannedRows: match ? 1 : 0 };
    }

    if (sql.includes('FROM fiscal_year_closings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      const requireClosed = sql.includes("status = 'CLOSED'");
      const match =
        data.fiscalYearClosings.find(
          (c) => Number(c.fiscal_year) === fy && (!requireClosed || c.status === 'CLOSED')
        ) ?? null;
      return { row: match, scannedRows: match ? 1 : 0 };
    }

    if (
      sql.includes('FROM monthly_closings') &&
      sql.includes('COUNT(*) AS cnt') &&
      sql.includes('WHERE fiscal_year = ?')
    ) {
      const fy = Number(bindings[0]);
      const matches = data.monthlyClosings.filter((c) => c.fiscal_year === fy);
      let maxPeriodMonth = 0;
      let maxUpdatedAt: string | null = null;
      for (const c of matches) {
        if (c.period_month > maxPeriodMonth) maxPeriodMonth = c.period_month;
        if (c.updated_at && (maxUpdatedAt === null || c.updated_at > maxUpdatedAt)) {
          maxUpdatedAt = c.updated_at;
        }
      }
      return {
        row: {
          cnt: matches.length,
          max_period_month: maxPeriodMonth,
          max_updated_at: maxUpdatedAt,
        },
        scannedRows: Math.max(1, matches.length),
      };
    }

    if (sql.includes('FROM monthly_closings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      const matches = data.monthlyClosings
        .filter((c) => c.fiscal_year === fy)
        .sort((a, b) =>
          a.period_month === 12 ? -1 : b.period_month === 12 ? 1 : b.period_month - a.period_month
        );
      return { row: matches[0] ?? null, scannedRows: Math.max(1, matches.length) };
    }

    if (
      sql.includes('FROM member_settlements') &&
      sql.includes('COUNT(*) AS cnt') &&
      sql.includes("UPPER(COALESCE(shu_status, '')) = 'PENDING_RAT'")
    ) {
      const fy = Number(bindings[0]);
      const matches = data.memberSettlements.filter(
        (ms) => ms.shu_eligible_year === fy && ms.shu_status.toUpperCase() === 'PENDING_RAT'
      );
      let maxUpdatedAt: string | null = null;
      for (const ms of matches) {
        if (ms.updated_at && (maxUpdatedAt === null || ms.updated_at > maxUpdatedAt)) {
          maxUpdatedAt = ms.updated_at;
        }
      }
      return {
        row: {
          cnt: matches.length,
          max_updated_at: maxUpdatedAt,
        },
        scannedRows: Math.max(1, matches.length),
      };
    }

    return { row: null, scannedRows: 0 };
  }

  function resolveAll(
    rawSql: string,
    bindings: unknown[]
  ): { rows: unknown[]; scannedRows: number } {
    const sql = normSql(rawSql);

    if (sql.includes('FROM fiscal_monthly_summaries') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      const rows = data.fiscalMonthlySummaries
        .filter((r) => r.fiscal_year === fy)
        .sort((a, b) => a.period_month - b.period_month);
      return { rows, scannedRows: rows.length };
    }

    if (sql.includes('FROM sync_versions')) {
      const allowed = new Set(['anggota', 'member_deposits', 'active_loans', 'flexible_credits']);
      const rows = data.syncVersions.filter((sv) => allowed.has(sv.table_name));
      return { rows, scannedRows: rows.length };
    }

    if (sql.includes('FROM shu_member_distributions smd') && sql.includes('WHERE smd.closing_id = ?')) {
      const closingId = String(bindings[0]);
      const rows = data.shuMemberDistributions
        .filter((d) => String(d.closing_id) === closingId)
        .map((d) => {
          const m = data.members.find((mem) => mem.id === String(d.member_id));
          return {
            ...d,
            nrp: m?.nrp ?? '',
            nama: m?.nama ?? 'Anggota',
            satker: m?.satker ?? null,
            nomor_referensi: m?.nomor_referensi ?? null,
            tanggal_lahir: m?.tanggal_lahir ?? null,
            membership_status: m?.membership_status ?? 'ACTIVE',
          };
        });
      return { rows, scannedRows: rows.length };
    }

    if (
      sql.includes('FROM member_settlements') &&
      sql.includes('WHERE shu_closing_id = ? OR shu_eligible_year = ?')
    ) {
      const closingId = String(bindings[0]);
      const fy = Number(bindings[1]);
      const rows = data.memberSettlements.filter(
        (ms) => ms.shu_closing_id === closingId || ms.shu_eligible_year === fy
      );
      return { rows, scannedRows: rows.length };
    }

    if (
      sql.includes('FROM member_settlements ms') &&
      sql.includes("UPPER(COALESCE(ms.shu_status, '')) = 'PENDING_RAT'")
    ) {
      const fy = Number(bindings[0]);
      const rows = data.memberSettlements
        .filter(
          (ms) => ms.shu_eligible_year === fy && ms.shu_status.toUpperCase() === 'PENDING_RAT'
        )
        .sort((a, b) => a.settlement_date.localeCompare(b.settlement_date))
        .map((ms) => {
          const m = data.members.find((mem) => mem.id === ms.member_id);
          return {
            ...ms,
            a_nrp: m?.nrp ?? null,
            a_nama: m?.nama ?? null,
            a_nomor_referensi: m?.nomor_referensi ?? null,
            a_satker: m?.satker ?? null,
            a_tanggal_lahir: m?.tanggal_lahir ?? null,
            a_status: m?.status ?? null,
            a_membership_status: m?.membership_status ?? null,
          };
        });
      return { rows, scannedRows: rows.length };
    }

    if (sql.includes('FROM cash_flow')) {
      const endDate = String(bindings[0] ?? '9999-12-31');
      const rows = data.cashFlow
        .map((cf) => ({
          ...cf,
          eff_date: cf.transaction_date || cf.created_at.slice(0, 10),
        }))
        .filter((cf) => cf.eff_date <= endDate)
        .sort((a, b) => a.eff_date.localeCompare(b.eff_date));
      return { rows, scannedRows: data.cashFlow.length };
    }

    if (sql.includes('JOIN sale_items si') || sql.includes('FROM sale_items si')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      const filterCredit = sql.includes('s.paid_credit > 0');
      const rows = data.saleItems.filter(
        (si) => si.eff_date >= start && si.eff_date <= end && (!filterCredit || si.paid_credit > 0)
      );
      return { rows, scannedRows: rows.length };
    }

    if (sql.includes('FROM sales') && sql.includes('paid_credit > 0')) {
      const rows = data.sales.filter(
        (s) => s.sale_status.toLowerCase() === 'completed' && s.paid_credit > 0
      );
      return { rows, scannedRows: data.sales.length };
    }

    if (sql.includes('FROM sales')) {
      const endDate = String(bindings[0] ?? '9999-12-31');
      const rows = data.sales.filter((s) => {
        const eff = s.transaction_date || s.created_at.slice(0, 10);
        return s.sale_status.toLowerCase() === 'completed' && eff <= endDate;
      });
      return { rows, scannedRows: data.sales.length };
    }

    if (sql.includes('FROM loans')) {
      return { rows: data.loans, scannedRows: data.loans.length };
    }

    if (sql.includes('FROM anggota')) {
      return { rows: data.members, scannedRows: data.members.length };
    }

    if (sql.includes('FROM member_deposits')) {
      return { rows: data.memberDeposits, scannedRows: data.memberDeposits.length };
    }

    if (sql.includes('FROM stock_opname_adjustments')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      const rows = data.stockOpnameAdjustments.filter((adj) => {
        const d = adj.created_at.slice(0, 10);
        return d >= start && d <= end;
      });
      return { rows, scannedRows: data.stockOpnameAdjustments.length };
    }

    if (sql.includes('FROM flexible_credits') && sql.includes("credit_type = 'BON_TOKO'")) {
      const rows = data.flexibleCredits.filter((fc) => fc.credit_type === 'BON_TOKO');
      return { rows, scannedRows: rows.length };
    }

    if (sql.includes('FROM flexible_credits')) {
      return { rows: data.flexibleCredits, scannedRows: data.flexibleCredits.length };
    }

    if (sql.includes('FROM monthly_member_summaries')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      const hasAnggotaJoin = sql.includes('JOIN anggota');
      const rows = data.monthlyMemberSummaries
        .filter((r) => r.fiscal_year === fy && r.period_month === pm)
        .map((r) => {
          if (!hasAnggotaJoin) {
            return {
              member_id: r.member_id,
              member_status: r.member_status,
              closing_savings_total: r.closing_savings_total,
              ytd_shopping: r.ytd_shopping,
              ytd_loan_margin: r.ytd_loan_margin,
            };
          }
          const m = data.members.find((mem) => mem.id === r.member_id);
          return {
            ...r,
            a_nrp: m?.nrp ?? r.member_nrp,
            a_nama: m?.nama ?? r.member_name,
            nomor_referensi: m?.nomor_referensi ?? null,
            satker: m?.satker ?? null,
            tanggal_lahir: m?.tanggal_lahir ?? null,
          };
        });
      return { rows, scannedRows: rows.length };
    }

    return { rows: [], scannedRows: 0 };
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
      let currentBindings: unknown[] = [];
      const stmt: MockPreparedStmt = {
        _sql: sql,
        _bindings: currentBindings,
        bind(...args: unknown[]) {
          currentBindings = args;
          stmt._bindings = args;
          return stmt;
        },
        async first<T = unknown>(): Promise<T | null> {
          const { row, scannedRows } = resolveFirst(sql, currentBindings);
          recordQuery(sql, currentBindings, row ? 1 : 0, scannedRows);
          return row as T | null;
        },
        async run() {
          recordQuery(sql, currentBindings, 0, 0);
          return { success: true, meta: { changes: 0 } };
        },
        async all<T = unknown>() {
          const { rows, scannedRows } = resolveAll(sql, currentBindings);
          recordQuery(sql, currentBindings, rows.length, scannedRows);
          return { results: rows as T[], success: true };
        },
      };
      return stmt;
    },
    async batch(statements: MockPreparedStmt[]) {
      const results = [];
      for (const s of statements) {
        recordQuery(s._sql, s._bindings, 0, 0);
        results.push({ success: true, meta: { changes: 0 } });
      }
      return results;
    },
  };

  return {
    db: db as unknown as D1Database,
    data,
    queries,
    auditLogTouches,
    legacyWriteTouches,
  };
}

function makeAdminUser(): AuthUser {
  return {
    id: 'admin-123',
    email: 'admin@koperasi.test',
    full_name: 'Admin RAT',
    role: 'admin',
    can_access_pos: true,
    can_access_opname: true,
    opname_only: false,
    restrictions: [],
    is_active: true,
  };
}

function makeGetContext(
  db: D1Database,
  urlStr: string,
  user: AuthUser | null = makeAdminUser()
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(urlStr, { method: 'GET' }),
    env: { DB: db, JWT_SECRET: 'test-secret' },
    data: { user, sessionId: user ? 'sess-123' : null },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

function buildRealisticOpenYearDataset(options?: {
  includeMonthlySnapshot?: boolean;
  extraZeroMembers?: number;
}): Partial<MockDataset> {
  const members: MockMemberRow[] = [
    {
      id: 'mem-active-1',
      nrp: '880101',
      nama: 'Budi Santoso',
      tanggal_lahir: '1988-01-15',
      nomor_referensi: 'REF-001',
      satker: 'POLRES A',
      status: 'aktif',
      membership_status: 'ACTIVE',
    },
    {
      id: 'mem-active-2',
      nrp: '890202',
      nama: 'Siti Rahayu',
      tanggal_lahir: '1989-02-20',
      nomor_referensi: 'REF-002',
      satker: 'POLRES B',
      status: 'aktif',
      membership_status: 'ACTIVE',
    },
    {
      id: 'mem-zero-1',
      nrp: '900303',
      nama: 'Anggota Nol',
      tanggal_lahir: '1990-03-10',
      nomor_referensi: null,
      satker: 'POLRES C',
      status: 'aktif',
      membership_status: 'ACTIVE',
    },
    {
      id: 'mem-resigned',
      nrp: '850404',
      nama: 'Eks Anggota Lunas',
      tanggal_lahir: '1985-04-04',
      nomor_referensi: 'REF-RES-1',
      satker: 'POLRES D',
      status: 'nonaktif',
      membership_status: 'RESIGNED',
    },
    {
      id: 'mem-resigned-debt',
      nrp: '860505',
      nama: 'Eks Anggota Kliring',
      tanggal_lahir: '1986-05-05',
      nomor_referensi: 'REF-RES-2',
      satker: 'POLRES E',
      status: 'nonaktif',
      membership_status: 'RESIGNED_DEBT',
    },
  ];

  const extraCount = options?.extraZeroMembers ?? 15;
  for (let i = 1; i <= extraCount; i++) {
    members.push({
      id: `mem-zero-extra-${i}`,
      nrp: `99${String(i).padStart(4, '0')}`,
      nama: `Anggota Pasif ${i}`,
      tanggal_lahir: '1995-01-01',
      nomor_referensi: null,
      satker: 'POLRES Z',
      status: 'aktif',
      membership_status: 'ACTIVE',
    });
  }

  let dep1 = createDepositEngineState({
    id: 'dep-m1-wajib',
    member_id: 'mem-active-1',
    deposit_type_code: 'WAJIB',
    usage_mode: 'TIDAK_DITARIK',
  });
  dep1 = applyDepositIn(dep1, {
    amount: 3_000_000,
    periodKey: '2026-11',
    ref: 'SET-202611-1',
  });

  let dep2 = createDepositEngineState({
    id: 'dep-m2-wajib',
    member_id: 'mem-active-2',
    deposit_type_code: 'WAJIB',
    usage_mode: 'TIDAK_DITARIK',
  });
  dep2 = applyDepositIn(dep2, {
    amount: 2_000_000,
    periodKey: '2026-11',
    ref: 'SET-202611-2',
  });

  let depResigned = createDepositEngineState({
    id: 'dep-resigned',
    member_id: 'mem-resigned',
    deposit_type_code: 'BELANJA',
    usage_mode: 'KHUSUS_BELANJA_POS',
  });
  depResigned = applyDepositIn(depResigned, {
    amount: 1_500_000,
    periodKey: '2026-06',
    ref: 'SET-202606-RES',
  });
  const depResignedClosed = applyDepositClearanceCloseout(
    depResigned,
    '2026-08-15',
    'KLR-20260815-1'
  ).nextState;

  let loan1 = createLoanEngineState({
    id: 'loan-m1-barang',
    member_id: 'mem-active-1',
    loan_type_code: 'BARANG',
    principal_amount: 4_400_000,
    tenor_months: 4,
    approval_date: '2026-02-05',
    first_due_period: '2026-03',
  });
  loan1 = applyFifoLoanPayment(loan1, {
    ref: 'ANG-202603',
    paymentDate: '2026-03-20',
    accountingPeriod: '2026-03',
    method: 'POTONG_GAJI',
  }).nextState;

  const bon2 = createFlexibleCreditCycle({
    id: 'fc-bon-2',
    member_id: 'mem-active-2',
    credit_type: 'BON_TOKO',
    opened_date: '2026-05-10',
    due_date: '2026-12-31',
    initial_amount: 500_000,
    ref: 'sale-bon-2',
  });

  const sisaKliringDebt = createFlexibleCreditCycle({
    id: 'fc-sk-debt',
    member_id: 'mem-resigned-debt',
    credit_type: 'SISA_KLIRING',
    opened_date: '2026-09-01',
    due_date: '2027-03-01',
    initial_amount: 150_000,
    ref: 'KLR-20260901-DEBT',
  });

  const fiscalMonthlySummaries: MockFiscalMonthlySummaryRow[] = Array.from(
    { length: 12 },
    (_, idx) => ({
      fiscal_year: 2026,
      period_month: idx + 1,
      needs_recalc: 0,
      updated_at: `2026-${String(idx + 1).padStart(2, '0')}-28T10:00:00.000Z`,
    })
  );
  // Prior year rows should not leak into 2026 stamp row counts
  fiscalMonthlySummaries.push({
    fiscal_year: 2025,
    period_month: 12,
    needs_recalc: 1,
    updated_at: '2025-12-31T23:59:59.000Z',
  });

  const monthlyClosings: MockMonthlyClosingRow[] = options?.includeMonthlySnapshot
    ? [
        {
          fiscal_year: 2026,
          period_month: 10,
          cutoff_date: '2026-10-31',
          updated_at: '2026-11-01T08:00:00.000Z',
        },
        {
          fiscal_year: 2026,
          period_month: 11,
          cutoff_date: '2026-11-30',
          updated_at: '2026-12-01T08:00:00.000Z',
        },
      ]
    : [];

  const monthlyMemberSummaries: MockMonthlyMemberSummaryRow[] = options?.includeMonthlySnapshot
    ? [
        {
          fiscal_year: 2026,
          period_month: 11,
          member_id: 'mem-active-1',
          member_nrp: '880101',
          member_name: 'Budi Santoso',
          member_status: 'ACTIVE',
          closing_savings_total: 3_000_000,
          ytd_shopping: 1_200_000,
          ytd_loan_margin: 100_000,
        },
        {
          fiscal_year: 2026,
          period_month: 11,
          member_id: 'mem-active-2',
          member_nrp: '890202',
          member_name: 'Siti Rahayu',
          member_status: 'ACTIVE',
          closing_savings_total: 2_000_000,
          ytd_shopping: 500_000,
          ytd_loan_margin: 0,
        },
        {
          fiscal_year: 2026,
          period_month: 11,
          member_id: 'mem-zero-1',
          member_nrp: '900303',
          member_name: 'Anggota Nol',
          member_status: 'ACTIVE',
          closing_savings_total: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
        ...Array.from({ length: extraCount }, (_, idx) => ({
          fiscal_year: 2026,
          period_month: 11,
          member_id: `mem-zero-extra-${idx + 1}`,
          member_nrp: `99${String(idx + 1).padStart(4, '0')}`,
          member_name: `Anggota Pasif ${idx + 1}`,
          member_status: 'ACTIVE',
          closing_savings_total: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        })),
      ]
    : [];

  return {
    members,
    memberDeposits: [
      {
        id: dep1.id,
        member_id: dep1.member_id,
        deposit_type_id: 'dt-wajib',
        deposit_type_code: 'WAJIB',
        status: 'ACTIVE',
        balance: dep1.balance,
        monthly_summary_json: JSON.stringify(dep1.monthly_summary),
        yearly_summary_json: JSON.stringify(dep1.yearly_summary),
        created_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: dep2.id,
        member_id: dep2.member_id,
        deposit_type_id: 'dt-wajib',
        deposit_type_code: 'WAJIB',
        status: 'ACTIVE',
        balance: dep2.balance,
        monthly_summary_json: JSON.stringify(dep2.monthly_summary),
        yearly_summary_json: JSON.stringify(dep2.yearly_summary),
        created_at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: depResignedClosed.id,
        member_id: depResignedClosed.member_id,
        deposit_type_id: 'dt-belanja',
        deposit_type_code: 'BELANJA',
        status: 'CLOSED',
        balance: depResignedClosed.balance,
        monthly_summary_json: JSON.stringify(depResignedClosed.monthly_summary),
        yearly_summary_json: JSON.stringify(depResignedClosed.yearly_summary),
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    loans: [
      {
        id: loan1.id,
        loan_number: 'LN-2026-001',
        member_id: loan1.member_id,
        refinanced_loan_id: null,
        topup_settlement_amount: 0,
        amount: loan1.principal_amount,
        principal_amount: loan1.principal_amount,
        cost_price: 4_000_000,
        markup_amount: 400_000,
        sisa_pinjaman: loan1.remaining_principal,
        status: loan1.status,
        transaction_date: '2026-02-05',
        disbursed_at: '2026-02-05',
        start_date: '2026-03-01',
        approved_at: '2026-02-05',
        created_at: '2026-02-05T08:00:00.000Z',
        notes: null,
        item_description: 'Laptop Dinas',
        remaining_principal: loan1.remaining_principal,
        paid_principal: loan1.paid_principal,
        closed_at: null,
        closed_reason: null,
        payment_history_json: JSON.stringify(loan1.payment_history),
        monthly_summary_json: JSON.stringify(loan1.monthly_summary),
        yearly_summary_json: JSON.stringify(loan1.yearly_summary),
      },
    ],
    flexibleCredits: [
      {
        id: bon2.id,
        member_id: bon2.member_id,
        credit_type: 'BON_TOKO',
        total_principal_accumulated: bon2.total_principal_accumulated,
        total_paid: bon2.total_paid,
        remaining_balance: bon2.remaining_balance,
        status: bon2.status,
        additions_json: JSON.stringify(bon2.additions),
        installments_json: JSON.stringify(bon2.installments),
        opened_date: bon2.opened_date,
        closed_at: null,
      },
      {
        id: sisaKliringDebt.id,
        member_id: sisaKliringDebt.member_id,
        credit_type: 'SISA_KLIRING',
        total_principal_accumulated: sisaKliringDebt.total_principal_accumulated,
        total_paid: sisaKliringDebt.total_paid,
        remaining_balance: sisaKliringDebt.remaining_balance,
        status: sisaKliringDebt.status,
        additions_json: JSON.stringify(sisaKliringDebt.additions),
        installments_json: JSON.stringify(sisaKliringDebt.installments),
        opened_date: sisaKliringDebt.opened_date,
        closed_at: null,
      },
    ],
    memberSettlements: [
      {
        id: 'set-resigned-1',
        member_id: 'mem-resigned',
        settlement_date: '2026-08-15',
        settlement_type: 'RESIGN_CLEAR',
        residual_credit_id: null,
        shu_eligible_year: 2026,
        shu_status: 'PENDING_RAT',
        shu_closing_id: null,
        shu_distributed_amount: 0,
        shu_compensated_amount: 0,
        shu_payout_mode: null,
        shu_basis_savings_json: JSON.stringify({ total: 1_500_000 }),
        shu_basis_usaha_json: JSON.stringify({ total: 600_000 }),
        created_at: '2026-08-15T10:00:00.000Z',
        updated_at: '2026-08-15T10:00:00.000Z',
      },
      {
        id: 'set-resigned-2',
        member_id: 'mem-resigned-debt',
        settlement_date: '2026-09-01',
        settlement_type: 'RESIGN_DEBT',
        residual_credit_id: 'fc-sk-debt',
        shu_eligible_year: 2026,
        shu_status: 'PENDING_RAT',
        shu_closing_id: null,
        shu_distributed_amount: 0,
        shu_compensated_amount: 0,
        shu_payout_mode: null,
        shu_basis_savings_json: JSON.stringify({ total: 1_000_000 }),
        shu_basis_usaha_json: JSON.stringify({ total: 800_000 }),
        created_at: '2026-09-01T10:00:00.000Z',
        updated_at: '2026-09-01T10:00:00.000Z',
      },
    ],
    sales: [
      {
        id: 'sale-cash-1',
        member_id: 'mem-active-1',
        total_amount: 1_200_000,
        paid_cash: 1_200_000,
        paid_credit: 0,
        sale_status: 'completed',
        transaction_date: '2026-04-12',
        period_year: 2026,
        period_month: 4,
        created_at: '2026-04-12T09:00:00.000Z',
      },
      {
        id: 'sale-bon-2',
        member_id: 'mem-active-2',
        total_amount: 500_000,
        paid_cash: 0,
        paid_credit: 500_000,
        sale_status: 'completed',
        transaction_date: '2026-05-10',
        period_year: 2026,
        period_month: 5,
        created_at: '2026-05-10T09:00:00.000Z',
      },
    ],
    saleItems: [
      {
        sale_id: 'sale-cash-1',
        qty: 10,
        item_buy_price: 90_000,
        master_buy_price: 90_000,
        eff_date: '2026-04-12',
        paid_credit: 0,
      },
      {
        sale_id: 'sale-bon-2',
        qty: 5,
        item_buy_price: 80_000,
        master_buy_price: 80_000,
        eff_date: '2026-05-10',
        paid_credit: 500_000,
      },
    ],
    cashFlow: [
      {
        id: 'cf-modal-awal',
        direction: 'in',
        amount: 25_000_000,
        category: 'modal_awal',
        reference_id: null,
        description: 'Saldo kas awal',
        transaction_date: '2026-01-02',
        created_at: '2026-01-02T08:00:00.000Z',
      },
      {
        id: 'cf-pos-1',
        direction: 'in',
        amount: 1_200_000,
        category: 'penjualan_tunai',
        reference_id: 'sale-cash-1',
        description: 'POS Tunai',
        transaction_date: '2026-04-12',
        created_at: '2026-04-12T09:00:00.000Z',
      },
      {
        id: 'cf-opex-1',
        direction: 'out',
        amount: 150_000,
        category: 'beban_operasional',
        reference_id: null,
        description: 'ATK Koperasi',
        transaction_date: '2026-06-15',
        created_at: '2026-06-15T10:00:00.000Z',
      },
    ],
    stockOpnameAdjustments: [],
    monthlyClosings,
    monthlyMemberSummaries,
    ratShuSettings: [
      {
        id: 'rat-2026',
        fiscal_year: 2026,
        reserve_fund_pct: 20,
        member_borrower_pct: 30,
        member_depositor_pct: 25,
        management_fund_pct: 10,
        employee_fund_pct: 5,
        social_fund_pct: 5,
        education_fund_pct: 5,
        member_shu_pct: 55,
        other_fund_pct: 25,
        member_business_pct: 54.55,
        member_capital_pct: 45.45,
        payout_method: 'CASH_PAYOUT',
        target_deposit_type_code: 'BELANJA',
        shu_distribution_basis: 'ACCRUAL',
        updated_at: '2026-10-01T12:00:00.000Z',
      },
    ],
    fiscalYearClosings: [],
    shuMemberDistributions: [],
    fiscalMonthlySummaries,
  };
}

function assertPreviewParity(
  fullPreview: YearEndClosingPreviewD1,
  compactPreview: YearEndClosingPreviewD1
) {
  const aggregateKeys: Array<keyof YearEndClosingPreviewD1> = [
    'fiscalYear',
    'closingDate',
    'openingNextYearDate',
    'isClosed',
    'closingCashBalance',
    'postShuCashBalance',
    'closingLoanReceivable',
    'closingStoreReceivable',
    'closingMemberSavings',
    'postShuMemberSavings',
    'grossSales',
    'cogs',
    'grossProfit',
    'goodsFinancingMargin',
    'opnameNetImpact',
    'opex',
    'netShuAmount',
    'reserveFundAmount',
    'memberBorrowerPool',
    'memberDepositorPool',
    'managementFundAmount',
    'employeeFundAmount',
    'socialFundAmount',
    'educationFundAmount',
    'otherFundAmount',
    'memberShuTotal',
    'jasaUsahaPool',
    'jasaModalPool',
    'totalDistributedToMembers',
    'totalAllMembersSavings',
    'totalAllMembersTransactions',
    'unpaidStoreCreditBalance',
    'deferredStoreCreditMargin',
    'activeStoreCreditCount',
    'activeDebtorCount',
    'realizedCashShu',
    'shuDistributionBasis',
    'distributableShuBase',
    'shuAccruedPayable',
    'totalSisaKliringOffset',
    'exMemberCount',
    'exMemberShuTotal',
    'prunedLoansCandidateCount',
  ];

  for (const key of aggregateKeys) {
    expect(compactPreview[key], `Aggregate mismatch on ${String(key)}`).toEqual(fullPreview[key]);
  }
  expect(compactPreview.liquidity).toEqual(fullPreview.liquidity);
  expect(compactPreview.memberSnapshotSource).toEqual(fullPreview.memberSnapshotSource);

  const fullByMemberId = new Map(fullPreview.memberRows.map((r) => [r.memberId, r]));
  const compactByMemberId = new Map(compactPreview.memberRows.map((r) => [r.memberId, r]));

  for (const compactRow of compactPreview.memberRows) {
    const fullRow = fullByMemberId.get(compactRow.memberId);
    expect(fullRow, `Missing memberId ${compactRow.memberId} in full preview`).toBeDefined();
    expect(compactRow.totalSavingsContribution).toBe(fullRow!.totalSavingsContribution);
    expect(compactRow.totalTransactionContribution).toBe(fullRow!.totalTransactionContribution);
    expect(compactRow.jasaModalAmount).toBe(fullRow!.jasaModalAmount);
    expect(compactRow.jasaUsahaAmount).toBe(fullRow!.jasaUsahaAmount);
    expect(compactRow.totalShuReceived).toBe(fullRow!.totalShuReceived);
    expect(compactRow.netShuPayable).toBe(fullRow!.netShuPayable);
    expect(compactRow.sisaKliringDeduction).toBe(fullRow!.sisaKliringDeduction);
    expect(compactRow.remainingSisaKliringAfterShu).toBe(fullRow!.remainingSisaKliringAfterShu);
  }

  for (const fullRow of fullPreview.memberRows) {
    if (!fullRow.isExMember && fullRow.totalSavingsContribution === 0 && fullRow.totalTransactionContribution === 0) {
      expect(compactByMemberId.has(fullRow.memberId)).toBe(false);
    } else {
      expect(compactByMemberId.has(fullRow.memberId)).toBe(true);
    }
  }
}

describe('Phase 123.1: preview-stamps & skip_member_profiles=1 backend contract', () => {
  it('enforces auth (401) and year validation (400) on ?action=preview-stamps and preview endpoints', async () => {
    const { db } = createMockDb(buildRealisticOpenYearDataset());

    const unauthRes = await yearEndGet(
      makeGetContext(db, 'https://siskop.test/api/year-end?action=preview-stamps&year=2026', null)
    );
    expect(unauthRes.status).toBe(401);

    const badYearRes = await yearEndGet(
      makeGetContext(db, 'https://siskop.test/api/year-end?action=preview-stamps&year=1999')
    );
    expect(badYearRes.status).toBe(400);

    const badBasisPreviewRes = await previewGet(
      makeGetContext(db, 'https://siskop.test/api/year-end/preview?year=2026&basis=INVALID')
    );
    expect(badBasisPreviewRes.status).toBe(400);

    const badBasisActionRes = await yearEndGet(
      makeGetContext(db, 'https://siskop.test/api/year-end?action=preview&year=2026&basis=INVALID')
    );
    expect(badBasisActionRes.status).toBe(400);
  });

  it('GET /api/year-end?action=preview-stamps&year=2026 is strictly read-only, <=25 rows_read, and never queries heavy tables', async () => {
    const mock = createMockDb(buildRealisticOpenYearDataset({ includeMonthlySnapshot: true }));

    const res = await yearEndGet(
      makeGetContext(mock.db, 'https://siskop.test/api/year-end?action=preview-stamps&year=2026')
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const body = (await res.json()) as YearEndPreviewStampsD1;
    expect(body.year).toBe(2026);
    expect(body.hasDirtyFiscalMonth).toBe(false);
    expect(body.monthlyArchiveCount).toBe(2);
    expect(body.monthlyMaxPeriodMonth).toBe(11);
    expect(body.monthlyMaxUpdatedAt).toBe('2026-12-01T08:00:00.000Z');
    expect(body.pendingSettlementCount).toBe(2);
    expect(body.pendingSettlementMaxUpdatedAt).toBe('2026-09-01T10:00:00.000Z');
    expect(body.settingsUpdatedAt).toBe('2026-10-01T12:00:00.000Z');
    expect(body.closing).toBeNull();
    expect(body.closingStatus).toBeNull();

    expect(mock.auditLogTouches).toHaveLength(0);
    expect(mock.legacyWriteTouches).toHaveLength(0);
    expect(mock.queries.some((q) => q.isWrite)).toBe(false);
    expect(mock.queries).toHaveLength(6);

    const totalResultRowsRead = mock.queries.reduce((sum, q) => sum + q.resultRowsRead, 0);
    expect(totalResultRowsRead).toBeLessThanOrEqual(25);

    const forbiddenTables = [
      'sales',
      'sale_items',
      'anggota',
      'loans',
      'cash_flow',
      'member_deposits',
      'flexible_credits',
      'monthly_member_summaries',
    ];
    for (const q of mock.queries) {
      for (const table of forbiddenTables) {
        expect(q.tables, `Unexpected query to ${table}: ${q.sql}`).not.toContain(table);
      }
    }
    // Specifically verify fiscal_year_closings query never selects updated_at (column does not exist in schema)
    const closingQuery = mock.queries.find((q) => q.tables.includes('fiscal_year_closings'));
    expect(closingQuery).toBeDefined();
    expect(closingQuery!.sql.toLowerCase()).not.toContain('updated_at');
  });

  it('produces deterministic previewStamp sensitive to all 6 stamp sources', async () => {
    const fetchStamp = async (dataset: MockDataset) => {
      const mock = createMockDb(dataset);
      const res = await yearEndGet(
        makeGetContext(mock.db, 'https://siskop.test/api/year-end?action=preview-stamps&year=2026')
      );
      expect(res.status).toBe(200);
      return (await res.json()) as YearEndPreviewStampsD1;
    };

    const baseSeed = createMockDb(
      buildRealisticOpenYearDataset({ includeMonthlySnapshot: true })
    ).data;
    const s1 = await fetchStamp(structuredClone(baseSeed));
    const s2 = await fetchStamp(structuredClone(baseSeed));
    expect(s1.previewStamp).toBe(s2.previewStamp);

    // 1a) fiscal_monthly_summaries.needs_recalc flips to 1
    const fmsDirty = structuredClone(baseSeed);
    fmsDirty.fiscalMonthlySummaries[4].needs_recalc = 1;
    const rFmsDirty = await fetchStamp(fmsDirty);
    expect(rFmsDirty.hasDirtyFiscalMonth).toBe(true);
    expect(rFmsDirty.previewStamp).not.toBe(s1.previewStamp);

    // 1b) fiscal_monthly_summaries.updated_at changes
    const fmsUpdated = structuredClone(baseSeed);
    fmsUpdated.fiscalMonthlySummaries[4].updated_at = '2026-12-05T09:00:00.000Z';
    expect((await fetchStamp(fmsUpdated)).previewStamp).not.toBe(s1.previewStamp);

    // 2) sync_versions changes for each of the 4 tracked tables
    for (const tableName of ['anggota', 'member_deposits', 'active_loans', 'flexible_credits']) {
      const syncMut = structuredClone(baseSeed);
      const row = syncMut.syncVersions.find((sv) => sv.table_name === tableName)!;
      row.version += 1;
      row.updated_at = '2026-12-10T10:00:00.000Z';
      expect((await fetchStamp(syncMut)).previewStamp).not.toBe(s1.previewStamp);
    }

    // 3a) rat_shu_settings.updated_at changes
    const ratTimeMut = structuredClone(baseSeed);
    ratTimeMut.ratShuSettings[0].updated_at = '2026-12-11T10:00:00.000Z';
    expect((await fetchStamp(ratTimeMut)).previewStamp).not.toBe(s1.previewStamp);

    // 3b) rat_shu_settings percentage/payout changes
    const ratPctMut = structuredClone(baseSeed);
    ratPctMut.ratShuSettings[0].payout_method = 'CREDIT_SAVINGS';
    expect((await fetchStamp(ratPctMut)).previewStamp).not.toBe(s1.previewStamp);

    // 4) fiscal_year_closings status / executed_at changes
    const closingMut = structuredClone(baseSeed);
    closingMut.fiscalYearClosings.push({
      id: 'fyc-2026',
      fiscal_year: 2026,
      closing_date: '2026-12-31',
      opening_next_year_date: '2027-01-01',
      status: 'CLOSED',
      executed_at: '2026-12-31T20:00:00.000Z',
    });
    const rClosed = await fetchStamp(closingMut);
    expect(rClosed.closingStatus).toBe('CLOSED');
    expect(rClosed.closingUpdatedAt).toBe('2026-12-31T20:00:00.000Z');
    expect(rClosed.previewStamp).not.toBe(s1.previewStamp);

    const closingExecMut = structuredClone(closingMut);
    closingExecMut.fiscalYearClosings[0].executed_at = '2026-12-31T21:00:00.000Z';
    expect((await fetchStamp(closingExecMut)).previewStamp).not.toBe(rClosed.previewStamp);

    // 5a) monthly_closings count / max_period_month changes
    const mcMut = structuredClone(baseSeed);
    mcMut.monthlyClosings.push({
      fiscal_year: 2026,
      period_month: 12,
      cutoff_date: '2026-12-31',
      updated_at: '2027-01-01T08:00:00.000Z',
    });
    expect((await fetchStamp(mcMut)).previewStamp).not.toBe(s1.previewStamp);

    // 5b) monthly_closings max_updated_at changes without changing count
    const mcUpdatedMut = structuredClone(baseSeed);
    mcUpdatedMut.monthlyClosings[1].updated_at = '2026-12-02T09:00:00.000Z';
    expect((await fetchStamp(mcUpdatedMut)).previewStamp).not.toBe(s1.previewStamp);

    // 6a) member_settlements PENDING_RAT count changes
    const msCountMut = structuredClone(baseSeed);
    msCountMut.memberSettlements[0].shu_status = 'DISTRIBUTED';
    expect((await fetchStamp(msCountMut)).previewStamp).not.toBe(s1.previewStamp);

    // 6b) member_settlements PENDING_RAT max_updated_at changes
    const msTimeMut = structuredClone(baseSeed);
    msTimeMut.memberSettlements[1].updated_at = '2026-12-12T10:00:00.000Z';
    expect((await fetchStamp(msTimeMut)).previewStamp).not.toBe(s1.previewStamp);
  });

  it('skip_member_profiles=1 skips SCAN anggota and mms LEFT JOIN anggota, matches previewStamp, omits zero contributors, keeps PENDING_RAT profiles, and maintains Rp 0 parity (monthly_member_summaries path)', async () => {
    const seed = buildRealisticOpenYearDataset({
      includeMonthlySnapshot: true,
      extraZeroMembers: 889,
    });

    const stampsMock = createMockDb(seed);
    const stampsRes = await yearEndGet(
      makeGetContext(
        stampsMock.db,
        'https://siskop.test/api/year-end?action=preview-stamps&year=2026'
      )
    );
    const stamps = (await stampsRes.json()) as YearEndPreviewStampsD1;

    const fullMock = createMockDb(seed);
    const fullRes = await previewGet(
      makeGetContext(fullMock.db, 'https://siskop.test/api/year-end/preview?year=2026')
    );
    expect(fullRes.status).toBe(200);
    const { preview: fullPreview } = (await fullRes.json()) as {
      preview: YearEndClosingPreviewD1;
    };

    const skipMock = createMockDb(seed);
    const skipRes = await previewGet(
      makeGetContext(
        skipMock.db,
        'https://siskop.test/api/year-end/preview?year=2026&skip_member_profiles=1'
      )
    );
    expect(skipRes.status).toBe(200);
    const { preview: skipPreview } = (await skipRes.json()) as {
      preview: YearEndClosingPreviewD1;
    };

    // Also verify ?action=preview&skip_member_profiles=1 returns identical result
    const actionSkipMock = createMockDb(seed);
    const actionSkipRes = await yearEndGet(
      makeGetContext(
        actionSkipMock.db,
        'https://siskop.test/api/year-end?action=preview&year=2026&skip_member_profiles=1'
      )
    );
    expect(actionSkipRes.status).toBe(200);
    const { preview: actionSkipPreview } = (await actionSkipRes.json()) as {
      preview: YearEndClosingPreviewD1;
    };
    expect(actionSkipPreview).toEqual(skipPreview);

    // Full mode scans all anggota rows; skip mode has 0 FROM anggota queries and 0 mms JOIN anggota
    expect(fullMock.queries.some((q) => q.sql.includes('FROM anggota'))).toBe(true);
    expect(skipMock.queries.some((q) => q.sql.includes('FROM anggota'))).toBe(false);

    const skipMmsQuery = skipMock.queries.find((q) =>
      q.tables.includes('monthly_member_summaries')
    );
    expect(skipMmsQuery).toBeDefined();
    expect(skipMmsQuery!.sql.toUpperCase()).not.toContain('JOIN ANGGOTA');

    // Full mode scanned 894 anggota rows; skip mode saved all 894 anggota rows_read
    const fullAnggotaScanned = fullMock.queries
      .filter((q) => q.sql.includes('FROM anggota'))
      .reduce((s, q) => s + q.scannedRows, 0);
    const skipAnggotaScanned = skipMock.queries
      .filter((q) => q.sql.includes('FROM anggota'))
      .reduce((s, q) => s + q.scannedRows, 0);
    expect(fullAnggotaScanned).toBe(894);
    expect(skipAnggotaScanned).toBe(0);

    expect(skipPreview.memberProfilesSkipped).toBe(true);
    expect(fullPreview.memberProfilesSkipped).toBe(false);
    expect(skipPreview.previewStamp).toBe(stamps.previewStamp);
    expect(fullPreview.previewStamp).toBe(stamps.previewStamp);
    expect(skipPreview.activeStoreCreditByMember).toEqual({ 'mem-active-2': 500_000 });

    // Compact rows: 2 non-zero active (blank profile) + 2 PENDING_RAT ex-members (full profile)
    expect(fullPreview.memberRows).toHaveLength(894);
    expect(skipPreview.memberRows).toHaveLength(4);

    const activeSkipRows = skipPreview.memberRows.filter((r) => !r.isExMember);
    expect(activeSkipRows).toHaveLength(2);
    for (const row of activeSkipRows) {
      expect(row.nrp).toBe('');
      expect(row.nama).toBe('');
      expect(row.nomor_referensi).toBeNull();
      expect(row.satker).toBeNull();
      expect(row.tanggal_lahir).toBeNull();
    }

    const exSkipRows = skipPreview.memberRows.filter((r) => r.isExMember);
    expect(exSkipRows).toHaveLength(2);
    const exDebtRow = exSkipRows.find((r) => r.memberId === 'mem-resigned-debt')!;
    expect(exDebtRow.nrp).toBe('860505');
    expect(exDebtRow.nama).toBe('Eks Anggota Kliring');
    expect(exDebtRow.memberStatus).toBe('RESIGNED_DEBT');
    expect(exDebtRow.activeSisaKliring).toBe(150_000);
    expect(exDebtRow.settlementId).toBe('set-resigned-2');

    assertPreviewParity(fullPreview, skipPreview);
    expect(skipMock.auditLogTouches).toHaveLength(0);
    expect(skipMock.legacyWriteTouches).toHaveLength(0);
  });

  it('maintains Rp 0 discrepancy in live_recalculation fallback, CREDIT_SAVINGS, and REALIZED_CASH modes', async () => {
    const seed = buildRealisticOpenYearDataset({
      includeMonthlySnapshot: false,
      extraZeroMembers: 20,
    });

    const combos = [
      'payout_method=CASH_PAYOUT&basis=ACCRUAL',
      'payout_method=CREDIT_SAVINGS&basis=REALIZED_CASH',
    ];

    for (const qs of combos) {
      const fullMock = createMockDb(seed);
      const fullRes = await previewGet(
        makeGetContext(fullMock.db, `https://siskop.test/api/year-end/preview?year=2026&${qs}`)
      );
      expect(fullRes.status).toBe(200);
      const { preview: fullPreview } = (await fullRes.json()) as {
        preview: YearEndClosingPreviewD1;
      };

      const skipMock = createMockDb(seed);
      const skipRes = await previewGet(
        makeGetContext(
          skipMock.db,
          `https://siskop.test/api/year-end/preview?year=2026&${qs}&skip_member_profiles=1`
        )
      );
      expect(skipRes.status).toBe(200);
      const { preview: skipPreview } = (await skipRes.json()) as {
        preview: YearEndClosingPreviewD1;
      };

      expect(fullPreview.memberSnapshotSource.source).toBe('live_recalculation');
      expect(skipPreview.memberSnapshotSource.source).toBe('live_recalculation');
      expect(skipMock.queries.some((q) => q.sql.includes('FROM anggota'))).toBe(false);
      expect(skipPreview.memberProfilesSkipped).toBe(true);
      expect(skipPreview.memberRows).toHaveLength(4);

      assertPreviewParity(fullPreview, skipPreview);
    }
  });

  it('attaches matching previewStamp on closed fiscal year preview', async () => {
    const seed = buildRealisticOpenYearDataset({ includeMonthlySnapshot: true });
    seed.fiscalYearClosings = [
      {
        id: 'fyc-2026',
        fiscal_year: 2026,
        closing_date: '2026-12-31',
        opening_next_year_date: '2027-01-01',
        closing_cash_balance: 26_050_000,
        closing_loan_receivable: 3_300_000,
        closing_store_receivable: 500_000,
        closing_member_savings: 5_000_000,
        net_shu_amount: 350_000,
        reserve_fund_amount: 70_000,
        member_shu_total: 192_500,
        other_fund_amount: 87_500,
        gross_sales: 1_700_000,
        cogs_amount: 1_300_000,
        gross_profit_amount: 400_000,
        goods_financing_margin: 100_000,
        opex_amount: 150_000,
        post_shu_cash_balance: 25_857_500,
        post_shu_member_savings: 5_000_000,
        reserve_fund_pct: 20,
        member_borrower_pct: 30,
        member_depositor_pct: 25,
        management_fund_pct: 10,
        employee_fund_pct: 5,
        social_fund_pct: 5,
        education_fund_pct: 5,
        member_borrower_amount: 105_000,
        member_depositor_amount: 87_500,
        management_fund_amount: 35_000,
        employee_fund_amount: 17_500,
        social_fund_amount: 17_500,
        education_fund_amount: 17_500,
        member_shu_pct: 55,
        other_fund_pct: 25,
        member_business_pct: 54.55,
        member_capital_pct: 45.45,
        target_deposit_type_code: 'BELANJA',
        payout_method: 'CASH_PAYOUT',
        shu_distribution_basis: 'ACCRUAL',
        shu_accrued_payable: 0,
        status: 'CLOSED',
        notes: 'RAT 2026',
        executed_at: '2026-12-31T22:00:00.000Z',
      },
    ];

    const stampsMock = createMockDb(seed);
    const stampsRes = await yearEndGet(
      makeGetContext(
        stampsMock.db,
        'https://siskop.test/api/year-end?action=preview-stamps&year=2026'
      )
    );
    const stamps = (await stampsRes.json()) as YearEndPreviewStampsD1;

    const closedMock = createMockDb(seed);
    const closedRes = await previewGet(
      makeGetContext(
        closedMock.db,
        'https://siskop.test/api/year-end/preview?year=2026&skip_member_profiles=1'
      )
    );
    expect(closedRes.status).toBe(200);
    const { preview } = (await closedRes.json()) as { preview: YearEndClosingPreviewD1 };
    expect(preview.isClosed).toBe(true);
    expect(preview.previewStamp).toBe(stamps.previewStamp);
    expect(preview.memberProfilesSkipped).toBe(true);
  });
});
