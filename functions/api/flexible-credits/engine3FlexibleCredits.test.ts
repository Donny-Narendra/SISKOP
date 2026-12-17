import { describe, expect, it } from 'vitest';
import { hashPassword } from '../../lib/auth';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet as auditOrphanScanGet } from '../audit-orphan/scan';
import { onRequestPost as loansCreatePost } from '../loans/index';
import { onRequestPost as posCheckoutPost } from '../pos/checkout';
import { onRequestGet as flexibleCreditDetailGet } from './[id]';
import {
  onRequestGet as flexibleCreditsListGet,
  onRequestPost as flexibleCreditsCreateOrAddPost,
} from './index';
import {
  onRequestDelete as flexibleCreditInstallmentsDelete,
  onRequestPost as flexibleCreditInstallmentsPost,
} from './installments';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: 'admin' | 'operator';
  is_active: number;
  active_session_id: string | null;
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

interface FlexibleCreditRow {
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
  status: 'ACTIVE' | 'PAID';
  closed_at: string | null;
  additions_json: string;
  installments_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
  created_at: string;
  updated_at: string;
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

interface SaleRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  total_amount: number;
  paid_credit: number;
  sale_status: string;
}

function makeAuthUser(overrides?: Partial<AuthUser>): AuthUser {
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
    ...overrides,
  };
}

function makeOperatorUser(overrides?: Partial<AuthUser>): AuthUser {
  return makeAuthUser({
    id: 'kasir-1',
    email: 'kasir@siskop.test',
    full_name: 'Kasir Koperasi',
    role: 'operator',
    can_access_pos: true,
    can_access_opname: false,
    ...overrides,
  });
}

function makeMember(
  id: string,
  nrp: string,
  nama: string,
  overrides?: Partial<MemberRow>
): MemberRow {
  return {
    id,
    nrp,
    nama,
    satker: 'POLRES',
    status: 'Aktif',
    membership_status: 'ACTIVE',
    tanggal_lahir: '1990-01-15',
    take_home_pay: 6_000_000,
    ...overrides,
  };
}

function createStatefulEngine3Db(seed?: {
  users?: UserRow[];
  members?: MemberRow[];
  products?: ProductRow[];
  flexibleCredits?: FlexibleCreditRow[];
  cashFlows?: CashFlowRow[];
  sales?: SaleRow[];
  shifts?: Array<{ id: string; cashier_id: string; status: string; opened_at: string }>;
}) {
  const users: UserRow[] = [...(seed?.users ?? [])];
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const products: ProductRow[] = [...(seed?.products ?? [])];
  const flexibleCredits: FlexibleCreditRow[] = [...(seed?.flexibleCredits ?? [])];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const sales: SaleRow[] = [...(seed?.sales ?? [])];
  const saleItems: Array<Record<string, unknown>> = [];
  const stockMovements: Array<Record<string, unknown>> = [];
  const shifts = [...(seed?.shifts ?? [{ id: 'shift-1', cashier_id: 'kasir-1', status: 'open', opened_at: '2026-01-01T07:00:00Z' }])];
  const syncVersions = new Map<string, number>([['flexible_credits', 1]]);
  const dashboardMetrics: Record<string, unknown> = {
    id: 'default',
    today_date: '2026-03-01',
    today_pos_revenue: 0,
    critical_stock_count: 0,
    savings_belanja_total: 0,
  };
  const fiscalMonthlySummaries: Array<{ fiscal_year: number; period_month: number; needs_recalc: number }> = [
    { fiscal_year: 2026, period_month: 1, needs_recalc: 0 },
    { fiscal_year: 2026, period_month: 3, needs_recalc: 0 },
  ];

  const executedSql: RecordedStatement[] = [];
  const batchCalls: RecordedStatement[][] = [];

  const joinFlexibleCredit = (fc: FlexibleCreditRow) => {
    const m = members.find((mem) => mem.id === fc.member_id);
    return {
      ...fc,
      member_nrp: m?.nrp ?? null,
      member_nama: m?.nama ?? null,
      member_satker: m?.satker ?? null,
      member_tanggal_lahir: m?.tanggal_lahir ?? null,
    };
  };

  const assertActiveUniqueIndex = (candidate: FlexibleCreditRow) => {
    if (candidate.status !== 'ACTIVE') return;
    const conflict = flexibleCredits.find(
      (other) =>
        other.id !== candidate.id &&
        other.member_id === candidate.member_id &&
        other.credit_type === candidate.credit_type &&
        other.status === 'ACTIVE'
    );
    if (conflict) {
      throw new Error(
        `UNIQUE constraint failed: uq_flexible_credits_active (${candidate.member_id}, ${candidate.credit_type})`
      );
    }
  };

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM anggota WHERE id = ?')) {
      const m = members.find((mem) => mem.id === String(bindings[0] ?? ''));
      return m ?? null;
    }

    if (norm.includes('FROM users WHERE LOWER(email) = LOWER(?) AND is_active = 1')) {
      const email = String(bindings[0] ?? '').toLowerCase();
      const found = users.find((u) => u.email.toLowerCase() === email && u.is_active === 1);
      return found
        ? {
            id: found.id,
            email: found.email,
            full_name: found.full_name,
            password_hash: found.password_hash,
            role: found.role,
            is_active: found.is_active,
          }
        : null;
    }

    if (
      norm.includes('FROM flexible_credits fc') &&
      norm.includes("WHERE fc.member_id = ? AND fc.credit_type = ? AND fc.status = 'ACTIVE'")
    ) {
      const memberId = String(bindings[0] ?? '');
      const creditType = String(bindings[1] ?? '').toUpperCase();
      const found = flexibleCredits.find(
        (fc) =>
          fc.member_id === memberId &&
          fc.credit_type.toUpperCase() === creditType &&
          fc.status === 'ACTIVE'
      );
      return found ? joinFlexibleCredit(found) : null;
    }

    if (norm.includes('FROM flexible_credits fc') && norm.includes('WHERE fc.id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = flexibleCredits.find((fc) => fc.id === id);
      return found ? joinFlexibleCredit(found) : null;
    }

    if (norm.includes('FROM cash_flow WHERE reference_id = ? AND direction = ?')) {
      const refId = String(bindings[0] ?? '');
      const dir = String(bindings[1] ?? '');
      return cashFlows.find((cf) => cf.reference_id === refId && cf.direction === dir) ?? null;
    }

    if (norm.includes('COALESCE(SUM(dt.default_amount), 0) AS total_rutin')) {
      return { total_rutin: 0 };
    }

    if (norm.includes('FROM cashier_shifts WHERE id = ?')) {
      const shiftId = String(bindings[0] ?? '');
      return shifts.find((s) => s.id === shiftId) ?? null;
    }

    if (norm.includes("FROM cashier_shifts WHERE cashier_id = ? AND status = 'open'")) {
      const cashierId = String(bindings[0] ?? '');
      const found = shifts.find((s) => s.cashier_id === cashierId && s.status === 'open');
      return found ? { id: found.id } : null;
    }

    if (norm.includes('FROM loan_types')) {
      return null;
    }

    return null;
  };

  const executeAll = (sql: string, bindings: unknown[]): { results: unknown[]; success: true } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM flexible_credits fc') && norm.includes('JOIN anggota a')) {
      let rows = flexibleCredits.map(joinFlexibleCredit);
      let idx = 0;

      if (norm.includes("fc.status = 'ACTIVE'")) {
        rows = rows.filter((r) => r.status === 'ACTIVE');
      } else if (norm.includes('fc.status = ?')) {
        const statusFilter = String(bindings[idx++] ?? '');
        rows = rows.filter((r) => r.status === statusFilter);
      }

      if (norm.includes('fc.member_id = ?')) {
        const memberIdFilter = String(bindings[idx++] ?? '');
        rows = rows.filter((r) => r.member_id === memberIdFilter);
      }

      if (norm.includes('fc.credit_type = ?')) {
        const typeFilter = String(bindings[idx++] ?? '');
        rows = rows.filter((r) => r.credit_type === typeFilter);
      }

      if (norm.includes('LOWER(COALESCE(a.nrp')) {
        const term = String(bindings[idx] ?? '')
          .replace(/^%|%$/g, '')
          .toLowerCase();
        rows = rows.filter(
          (r) =>
            (r.member_nrp ?? '').toLowerCase().includes(term) ||
            (r.member_nama ?? '').toLowerCase().includes(term) ||
            (r.member_satker ?? '').toLowerCase().includes(term) ||
            r.id.toLowerCase().includes(term) ||
            r.credit_type.toLowerCase().includes(term)
        );
      }

      return { results: rows, success: true };
    }

    if (norm.includes('FROM flexible_credits fc WHERE fc.id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: flexibleCredits.filter((fc) => idSet.has(fc.id)).map(joinFlexibleCredit),
        success: true,
      };
    }

    if (norm.includes("FROM flexible_credits fc WHERE fc.member_id IN (") && norm.includes("fc.status = 'ACTIVE'")) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: flexibleCredits
          .filter((fc) => idSet.has(fc.member_id) && fc.status === 'ACTIVE')
          .map(joinFlexibleCredit),
        success: true,
      };
    }

    if (norm.includes('FROM products WHERE id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: products.filter((p) => idSet.has(p.id)), success: true };
    }

    if (norm.startsWith('SELECT sale_number FROM sales WHERE sale_number LIKE ?')) {
      const prefix = String(bindings[0] ?? '').replace(/%$/, '');
      return {
        results: sales
          .filter((s) => s.sale_number.startsWith(prefix))
          .map((s) => ({ sale_number: s.sale_number })),
        success: true,
      };
    }

    if (norm.includes('FROM loans l') && norm.includes('WHERE l.member_id = ?')) {
      return { results: [], success: true };
    }

    // audit-orphan/scan.ts selectors
    if (norm.includes('FROM cash_flow') && norm.includes('WHERE transaction_date >= ? AND transaction_date <= ?')) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      return {
        results: cashFlows.filter((cf) => cf.transaction_date >= start && cf.transaction_date <= end),
        success: true,
      };
    }
    if (norm.includes('FROM cash_flow') && !norm.includes('WHERE')) {
      return { results: [...cashFlows], success: true };
    }
    if (norm.includes('FROM loans') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM loan_schedules')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM loan_repayments')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM anggota') && !norm.includes('WHERE')) {
      return { results: [...members], success: true };
    }
    if (norm.includes('FROM member_deposits') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM deposit_transactions') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }
    if (
      norm.includes('FROM sales') &&
      norm.includes("sale_status = 'completed' AND transaction_date >= ? AND transaction_date <= ?")
    ) {
      const start = String(bindings[0] ?? '');
      const end = String(bindings[1] ?? '');
      return {
        results: sales.filter(
          (s) =>
            s.sale_status === 'completed' &&
            String((s as unknown as { transaction_date?: string }).transaction_date || '2026-03-11') >= start &&
            String((s as unknown as { transaction_date?: string }).transaction_date || '2026-03-11') <= end
        ),
        success: true,
      };
    }
    if (norm.includes('FROM sales') && !norm.includes('WHERE')) {
      return { results: [...sales], success: true };
    }
    if (norm.includes('FROM store_credit_payments') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM flexible_credits') && !norm.includes('WHERE')) {
      return { results: [...flexibleCredits], success: true };
    }
    if (norm.includes('FROM failed_debits') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM failed_debit_transactions') && !norm.includes('WHERE')) {
      return { results: [], success: true };
    }

    return { results: [], success: true };
  };

  const executeRun = (
    sql: string,
    bindings: unknown[]
  ): { success: true; meta: { changes: number } } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    // 1. INSERT INTO flexible_credits
    if (norm.startsWith('INSERT INTO flexible_credits')) {
      const row: FlexibleCreditRow = {
        id: String(bindings[0]),
        member_id: String(bindings[1]),
        credit_type: String(bindings[2]),
        opened_date: String(bindings[3]),
        last_addition_date: String(bindings[4]),
        due_date: String(bindings[5]),
        total_principal_accumulated: Number(bindings[6]),
        total_paid: Number(bindings[7]),
        remaining_balance: Number(bindings[8]),
        addition_count: Number(bindings[9]),
        installment_count: Number(bindings[10]),
        status: String(bindings[11]) as 'ACTIVE' | 'PAID',
        closed_at: bindings[12] === null ? null : String(bindings[12]),
        additions_json: String(bindings[13]),
        installments_json: String(bindings[14]),
        monthly_summary_json: String(bindings[15]),
        yearly_summary_json: String(bindings[16]),
        created_at: String(bindings[17]),
        updated_at: String(bindings[18]),
      };
      assertActiveUniqueIndex(row);
      flexibleCredits.push(row);
      return { success: true, meta: { changes: 1 } };
    }

    // 2. UPDATE flexible_credits (dirty-check + optimistic lock)
    if (norm.startsWith('UPDATE flexible_credits SET opened_date = ?')) {
      const nextValues = {
        opened_date: String(bindings[0]),
        last_addition_date: String(bindings[1]),
        due_date: String(bindings[2]),
        total_principal_accumulated: Number(bindings[3]),
        total_paid: Number(bindings[4]),
        remaining_balance: Number(bindings[5]),
        addition_count: Number(bindings[6]),
        installment_count: Number(bindings[7]),
        status: String(bindings[8]) as 'ACTIVE' | 'PAID',
        closed_at: bindings[9] === null ? null : String(bindings[9]),
        additions_json: String(bindings[10]),
        installments_json: String(bindings[11]),
        monthly_summary_json: String(bindings[12]),
        yearly_summary_json: String(bindings[13]),
        updated_at: String(bindings[14]),
      };
      const id = String(bindings[15] ?? '');
      const prevUpdatedAt = bindings[16] === null || bindings[16] === undefined ? '' : String(bindings[16]);
      const target = flexibleCredits.find((fc) => fc.id === id);
      if (!target || (target.updated_at ?? '') !== prevUpdatedAt) {
        return { success: true, meta: { changes: 0 } };
      }

      const isDirty =
        target.opened_date !== nextValues.opened_date ||
        target.last_addition_date !== nextValues.last_addition_date ||
        target.due_date !== nextValues.due_date ||
        target.total_principal_accumulated !== nextValues.total_principal_accumulated ||
        target.total_paid !== nextValues.total_paid ||
        target.remaining_balance !== nextValues.remaining_balance ||
        target.addition_count !== nextValues.addition_count ||
        target.installment_count !== nextValues.installment_count ||
        target.status !== nextValues.status ||
        (target.closed_at ?? '') !== (nextValues.closed_at ?? '') ||
        target.additions_json !== nextValues.additions_json ||
        target.installments_json !== nextValues.installments_json ||
        target.monthly_summary_json !== nextValues.monthly_summary_json ||
        target.yearly_summary_json !== nextValues.yearly_summary_json;

      if (!isDirty) {
        return { success: true, meta: { changes: 0 } };
      }

      const nextRow: FlexibleCreditRow = { ...target, ...nextValues };
      assertActiveUniqueIndex(nextRow);
      Object.assign(target, nextRow);
      return { success: true, meta: { changes: 1 } };
    }

    // 3. cash_flow mutations
    if (norm.startsWith('INSERT INTO cash_flow')) {
      if (norm.includes("VALUES (?, 'in', ?, 'Penjualan POS'")) {
        const [id, amount, referenceId, description, txDate, createdBy, createdAt] = bindings;
        cashFlows.push({
          id: String(id),
          direction: 'in',
          amount: Number(amount),
          category: 'Penjualan POS',
          reference_id: referenceId === null ? null : String(referenceId),
          description: description === null ? null : String(description),
          transaction_date: String(txDate),
          created_by: createdBy === null ? null : String(createdBy),
          created_at: String(createdAt),
        });
      } else {
        const [id, direction, amount, category, referenceId, description, txDate, createdBy, createdAt] =
          bindings;
        cashFlows.push({
          id: String(id),
          direction: String(direction) as 'in' | 'out',
          amount: Number(amount),
          category: String(category),
          reference_id: referenceId === null ? null : String(referenceId),
          description: description === null ? null : String(description),
          transaction_date: String(txDate),
          created_by: createdBy === null ? null : String(createdBy),
          created_at: String(createdAt),
        });
      }
      return { success: true, meta: { changes: 1 } };
    }

    if (
      norm.startsWith(
        'UPDATE cash_flow SET amount = ?, description = ?, category = ?, transaction_date = ? WHERE id = ?'
      )
    ) {
      const [amount, description, category, txDate, id] = bindings;
      const target = cashFlows.find((cf) => cf.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.amount = Number(amount);
      target.description = description === null ? null : String(description);
      target.category = String(category);
      target.transaction_date = String(txDate);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE cash_flow SET amount = ?, description = ? WHERE id = ?')) {
      const [amount, description, id] = bindings;
      const target = cashFlows.find((cf) => cf.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      target.amount = Number(amount);
      target.description = description === null ? null : String(description);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('DELETE FROM cash_flow WHERE id = ?')) {
      const idx = cashFlows.findIndex((cf) => cf.id === String(bindings[0] ?? ''));
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      cashFlows.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }

    // 4. POS checkout mutations
    if (norm.startsWith('UPDATE products SET stock = CASE WHEN stock >= ?')) {
      const [neededQty, _deduct, _updatedAt, prodId] = bindings;
      const prod = products.find((p) => p.id === String(prodId));
      if (!prod) return { success: true, meta: { changes: 0 } };
      if (prod.stock < Number(neededQty)) {
        throw new Error('NOT NULL constraint failed: products.stock');
      }
      prod.stock -= Number(neededQty);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sales')) {
      sales.push({
        id: String(bindings[0]),
        sale_number: String(bindings[1]),
        member_id: bindings[2] === null ? null : String(bindings[2]),
        total_amount: Number(bindings[7] ?? 0),
        paid_credit: Number(bindings[10] ?? 0),
        sale_status: 'completed',
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sale_items')) {
      saleItems.push({ id: bindings[0], sale_id: bindings[1] });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO stock_movements')) {
      stockMovements.push({ id: bindings[0], product_id: bindings[1] });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE dashboard_metrics')) {
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE fiscal_monthly_summaries')) {
      const [_nowIso, fy, eqFy, pm] = bindings;
      for (const row of fiscalMonthlySummaries) {
        if (
          row.needs_recalc === 0 &&
          (row.fiscal_year > Number(fy) ||
            (row.fiscal_year === Number(eqFy) && row.period_month >= Number(pm)))
        ) {
          row.needs_recalc = 1;
        }
      }
      return { success: true, meta: { changes: 1 } };
    }

    // 5. sync_versions
    if (norm.startsWith('INSERT INTO sync_versions')) {
      const tableName = String(bindings[0] ?? '');
      syncVersions.set(tableName, (syncVersions.get(tableName) ?? 0) + 1);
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
      batchCalls.push(statements.map((s) => ({ sql: s.sql, bindings: s.bindings })));
      return statements.map((s) => executeRun(s.sql, s.bindings));
    },
    state: {
      users,
      members,
      products,
      flexibleCredits,
      cashFlows,
      sales,
      saleItems,
      stockMovements,
      syncVersions,
      dashboardMetrics,
      fiscalMonthlySummaries,
    },
    executedSql,
    batchCalls,
    getAuditLogTouches() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getLegacyTableWrites() {
      const legacyNames = [
        'store_credit_installment_plans',
        'store_credit_schedules',
        'store_credit_payments',
        'failed_debits',
        'failed_debit_transactions',
      ];
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        const isWrite =
          lower.includes('insert') || lower.includes('update') || lower.includes('delete');
        return isWrite && legacyNames.some((tbl) => lower.includes(tbl));
      });
    },
    getLegacyTableQueries() {
      const legacyNames = [
        'store_credit_installment_plans',
        'store_credit_schedules',
        'store_credit_payments',
        'failed_debits',
        'failed_debit_transactions',
      ];
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        return legacyNames.some((tbl) => lower.includes(tbl));
      });
    },
    getSyncBumps(tableName?: string) {
      return executedSql.filter(
        (q) =>
          q.sql.includes('INSERT INTO sync_versions') &&
          (!tableName || q.bindings[0] === tableName)
      );
    },
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof createStatefulEngine3Db>,
  body?: unknown,
  options?: {
    user?: AuthUser;
    params?: Record<string, string>;
  }
): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request(url, {
      method,
      ...(body !== undefined
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    }),
    env: {
      DB: db as unknown as D1Database,
      JWT_SECRET: 'test-secret',
      ASSETS: { fetch: async () => new Response() },
    },
    data: {
      user: options?.user ?? makeAuthUser(),
      sessionId: 'sess-engine3',
    },
    params: options?.params ?? {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/flexible-credits/test',
  };
}

function assertCleanEngine3D1Invariants(
  db: ReturnType<typeof createStatefulEngine3Db>,
  opts?: { allowAuditScanLegacyReads?: boolean }
) {
  expect(db.getAuditLogTouches()).toHaveLength(0);
  expect(db.getLegacyTableWrites()).toHaveLength(0);
  if (!opts?.allowAuditScanLegacyReads) {
    expect(db.getLegacyTableQueries()).toHaveLength(0);
  }
}

describe('Engine 3 Backend D1 Contract — flexible_credits (Piutang Bergulir)', () => {
  it('handles BAYAR_SENDIRI lifecycle: create, partial Angsuran ke-1, accumulate (out cash_flow new amount only), full Angsuran ke-2 PAID, and new cycle ke-1', async () => {
    const db = createStatefulEngine3Db({
      members: [makeMember('mem-bs', '90010001', 'Budi Santoso')],
    });

    // 1. POST /api/flexible-credits -> BAYAR_SENDIRI Rp 2.000.000
    const createRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-bs',
        credit_type: 'BAYAR_SENDIRI',
        amount: 2_000_000,
        transaction_date: '2026-03-05',
        due_date: '2026-04-30',
        notes: 'Pinjaman Bayar Sendiri awal',
      })
    );
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as {
      mode: string;
      cashFlowRecorded: boolean;
      flexible_credit: {
        id: string;
        credit_type: string;
        status: string;
        addition_count: number;
        installment_count: number;
        total_principal_accumulated: number;
        remaining_balance: number;
        due_date: string;
      };
    };
    expect(createBody.mode).toBe('created');
    expect(createBody.cashFlowRecorded).toBe(true);
    expect(createBody.flexible_credit.credit_type).toBe('BAYAR_SENDIRI');
    expect(createBody.flexible_credit.status).toBe('ACTIVE');
    expect(createBody.flexible_credit.addition_count).toBe(1);
    expect(createBody.flexible_credit.installment_count).toBe(0);
    expect(createBody.flexible_credit.remaining_balance).toBe(2_000_000);
    expect(createBody.flexible_credit.due_date).toBe('2026-04-30');

    const firstCycleId = createBody.flexible_credit.id;
    expect(db.state.flexibleCredits).toHaveLength(1);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'out',
      amount: 2_000_000,
      category: 'PENCAIRAN_BAYAR_SENDIRI',
    });
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(1);

    // 2. Angsuran ke-1 Rp 500.000 -> remaining 1.500.000, cash_flow in 500.000
    const pay1Res = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: firstCycleId,
        amount: 500_000,
        transaction_date: '2026-03-20',
        method: 'Transfer Bank',
      })
    );
    expect(pay1Res.status).toBe(200);
    const pay1Body = (await pay1Res.json()) as {
      installmentNumber: number;
      isCycleClosed: boolean;
      flexible_credit: {
        remaining_balance: number;
        total_paid: number;
        installment_count: number;
        status: string;
      };
    };
    expect(pay1Body.installmentNumber).toBe(1);
    expect(pay1Body.isCycleClosed).toBe(false);
    expect(pay1Body.flexible_credit.remaining_balance).toBe(1_500_000);
    expect(pay1Body.flexible_credit.total_paid).toBe(500_000);
    expect(pay1Body.flexible_credit.installment_count).toBe(1);
    expect(pay1Body.flexible_credit.status).toBe('ACTIVE');

    const pay1Cf = db.state.cashFlows.find((cf) => cf.category === 'ANGSURAN_BAYAR_SENDIRI');
    expect(pay1Cf).toMatchObject({ direction: 'in', amount: 500_000 });
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(2);

    // 3. Tambah Rp 1.000.000 dengan due_date baru -> tetap 1 baris ACTIVE, cash_flow out HANYA 1.000.000
    const addRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-bs',
        credit_type: 'BAYAR_SENDIRI',
        amount: 1_000_000,
        transaction_date: '2026-04-05',
        due_date: '2026-05-31',
        notes: 'Tambahan pinjaman sebelum lunas',
      })
    );
    expect(addRes.status).toBe(200);
    const addBody = (await addRes.json()) as {
      mode: string;
      flexible_credit: {
        id: string;
        addition_count: number;
        total_principal_accumulated: number;
        remaining_balance: number;
        due_date: string;
        status: string;
      };
    };
    expect(addBody.mode).toBe('accumulated');
    expect(addBody.flexible_credit.id).toBe(firstCycleId);
    expect(addBody.flexible_credit.addition_count).toBe(2);
    expect(addBody.flexible_credit.total_principal_accumulated).toBe(3_000_000);
    expect(addBody.flexible_credit.remaining_balance).toBe(2_500_000);
    expect(addBody.flexible_credit.due_date).toBe('2026-05-31');
    expect(addBody.flexible_credit.status).toBe('ACTIVE');
    expect(db.state.flexibleCredits).toHaveLength(1);

    const outCashFlows = db.state.cashFlows.filter(
      (cf) => cf.category === 'PENCAIRAN_BAYAR_SENDIRI' && cf.direction === 'out'
    );
    expect(outCashFlows).toHaveLength(2);
    expect(outCashFlows.map((cf) => cf.amount)).toEqual([2_000_000, 1_000_000]);
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(3);

    // 4. Bayar ke-2 Rp 2.500.000 -> status PAID, closed_at terisi, hilang dari ?scope=active
    const pay2Res = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: firstCycleId,
        amount: 2_500_000,
        transaction_date: '2026-05-15',
        method: 'tunai',
      })
    );
    expect(pay2Res.status).toBe(200);
    const pay2Body = (await pay2Res.json()) as {
      installmentNumber: number;
      isCycleClosed: boolean;
      flexible_credit: {
        status: string;
        closed_at: string | null;
        remaining_balance: number;
        installment_count: number;
      };
    };
    expect(pay2Body.installmentNumber).toBe(2);
    expect(pay2Body.isCycleClosed).toBe(true);
    expect(pay2Body.flexible_credit.status).toBe('PAID');
    expect(pay2Body.flexible_credit.closed_at).toBe('2026-05-15');
    expect(pay2Body.flexible_credit.remaining_balance).toBe(0);
    expect(pay2Body.flexible_credit.installment_count).toBe(2);

    const activeScopeRes = await flexibleCreditsListGet(
      makeContext('https://example.com/api/flexible-credits?scope=active', 'GET', db)
    );
    expect(activeScopeRes.status).toBe(200);
    const activeScopeBody = (await activeScopeRes.json()) as { credits: unknown[] };
    expect(activeScopeBody.credits).toHaveLength(0);

    const realtimeRes = await flexibleCreditsListGet(
      makeContext(
        'https://example.com/api/flexible-credits?member_id=mem-bs&realtime=1',
        'GET',
        db
      )
    );
    expect(realtimeRes.status).toBe(200);
    expect(realtimeRes.headers.get('Cache-Control')).toBe('no-store');

    const detailRes = await flexibleCreditDetailGet(
      makeContext(`https://example.com/api/flexible-credits/${firstCycleId}`, 'GET', db, undefined, {
        params: { id: firstCycleId },
      })
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      credit: { additions: unknown[]; installments: Array<{ installment_number: number }> };
    };
    expect(detailBody.credit.additions).toHaveLength(2);
    expect(detailBody.credit.installments.map((i) => i.installment_number)).toEqual([1, 2]);

    // 5. Tambah pinjaman baru sesudahnya -> terbuka baris siklus BARU (addition_count = 1, installment_count = 0)
    const cycle2Res = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-bs',
        credit_type: 'BAYAR_SENDIRI',
        amount: 1_200_000,
        transaction_date: '2026-06-01',
        due_date: '2026-07-01',
      })
    );
    expect(cycle2Res.status).toBe(201);
    const cycle2Body = (await cycle2Res.json()) as {
      mode: string;
      flexible_credit: {
        id: string;
        addition_count: number;
        installment_count: number;
        remaining_balance: number;
        status: string;
      };
    };
    expect(cycle2Body.mode).toBe('created');
    expect(cycle2Body.flexible_credit.id).not.toBe(firstCycleId);
    expect(cycle2Body.flexible_credit.addition_count).toBe(1);
    expect(cycle2Body.flexible_credit.installment_count).toBe(0);
    expect(cycle2Body.flexible_credit.remaining_balance).toBe(1_200_000);
    expect(cycle2Body.flexible_credit.status).toBe('ACTIVE');
    expect(db.state.flexibleCredits).toHaveLength(2);

    assertCleanEngine3D1Invariants(db);
  });

  it('enforces POS BON_TOKO manual due_date, 0 cash_flow, 0 sync bump, 409/403/200 overdue Admin override via real PBKDF2 without touching active_session_id', async () => {
    const adminHash = await hashPassword('AdminRahasia#2026');
    const operatorHash = await hashPassword('KasirBiasa#2026');
    const adminUserRow: UserRow = {
      id: 'admin-override-1',
      email: 'admin.override@siskop.test',
      full_name: 'Admin Pengawas POS',
      password_hash: adminHash,
      role: 'admin',
      is_active: 1,
      active_session_id: 'sess-admin-locked-xyz',
    };
    const operatorUserRow: UserRow = {
      id: 'kasir-1',
      email: 'kasir@siskop.test',
      full_name: 'Kasir Koperasi',
      password_hash: operatorHash,
      role: 'operator',
      is_active: 1,
      active_session_id: 'sess-kasir-locked-abc',
    };

    const db = createStatefulEngine3Db({
      users: [adminUserRow, operatorUserRow],
      members: [makeMember('mem-pos', '90020001', 'Dewi Lestari', { take_home_pay: 6_000_000 })],
      products: [
        {
          id: 'prod-beras',
          sku: 'BRS-5KG',
          name: 'Beras Premium 5Kg',
          buy_price: 45_000,
          sell_price: 50_000,
          stock: 100,
          min_stock_alert: 5,
          is_active: 1,
        },
      ],
    });
    const kasirAuth = makeOperatorUser();

    // 1. Checkout paid_credit > 0 tanpa credit_due_date -> 400 DUE_DATE_REQUIRED
    const missingDueRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 3, price: 50_000 }],
          paid_credit: 150_000,
        },
        { user: kasirAuth }
      )
    );
    expect(missingDueRes.status).toBe(400);
    const missingDueBody = (await missingDueRes.json()) as { code?: string };
    expect(missingDueBody.code).toBe('DUE_DATE_REQUIRED');
    expect(db.state.flexibleCredits).toHaveLength(0);

    // 2. Checkout pertama dengan credit_due_date lampau (2026-01-10) -> 201, ACTIVE BON_TOKO,
    //    0 baris cash_flow untuk bon, 0 bump sync_versions('flexible_credits'), return flexible_credit snapshot
    const checkout1Res = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 3, price: 50_000 }],
          paid_credit: 150_000,
          credit_due_date: '2026-01-10',
        },
        { user: kasirAuth }
      )
    );
    expect(checkout1Res.status).toBe(201);
    const checkout1Body = (await checkout1Res.json()) as {
      sale_number: string;
      credit_due_date: string;
      flexible_credit: {
        id: string;
        credit_type: string;
        status: string;
        remaining_balance: number;
        due_date: string;
        addition_count: number;
      };
    };
    expect(checkout1Body.credit_due_date).toBe('2026-01-10');
    expect(checkout1Body.flexible_credit).toMatchObject({
      credit_type: 'BON_TOKO',
      status: 'ACTIVE',
      remaining_balance: 150_000,
      due_date: '2026-01-10',
      addition_count: 1,
    });
    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(0);
    expect(db.state.syncVersions.get('flexible_credits')).toBe(1);

    // 3. Checkout berikutnya saat overdue (2026-03-01 > 2026-01-10) tanpa approval -> 409 OVERDUE_ADMIN_APPROVAL_REQUIRED
    const overdueNoAuthRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 1, price: 50_000 }],
          paid_credit: 50_000,
          credit_due_date: '2026-04-15',
        },
        { user: kasirAuth }
      )
    );
    expect(overdueNoAuthRes.status).toBe(409);
    const overdueNoAuthBody = (await overdueNoAuthRes.json()) as {
      code: string;
      remaining_balance: number;
      due_date: string;
    };
    expect(overdueNoAuthBody.code).toBe('OVERDUE_ADMIN_APPROVAL_REQUIRED');
    expect(overdueNoAuthBody.remaining_balance).toBe(150_000);
    expect(overdueNoAuthBody.due_date).toBe('2026-01-10');

    // 4. Retry dengan admin_override_auth invalid (password salah, non-admin, email tidak ada) -> 403 & active_session_id utuh
    const wrongPassRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 1, price: 50_000 }],
          paid_credit: 50_000,
          credit_due_date: '2026-04-15',
          admin_override_auth: {
            email: 'admin.override@siskop.test',
            password: 'PasswordSalah123',
            reason: 'Coba password salah',
          },
        },
        { user: kasirAuth }
      )
    );
    expect(wrongPassRes.status).toBe(403);

    const nonAdminOverrideRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 1, price: 50_000 }],
          paid_credit: 50_000,
          credit_due_date: '2026-04-15',
          admin_override_auth: {
            email: 'kasir@siskop.test',
            password: 'KasirBiasa#2026',
            reason: 'Operator tidak boleh override',
          },
        },
        { user: kasirAuth }
      )
    );
    expect(nonAdminOverrideRes.status).toBe(403);

    const unknownEmailRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 1, price: 50_000 }],
          paid_credit: 50_000,
          credit_due_date: '2026-04-15',
          admin_override_auth: {
            email: 'hantu@siskop.test',
            password: 'AdminRahasia#2026',
            reason: 'Email salah',
          },
        },
        { user: kasirAuth }
      )
    );
    expect(unknownEmailRes.status).toBe(403);
    expect(adminUserRow.active_session_id).toBe('sess-admin-locked-xyz');
    expect(operatorUserRow.active_session_id).toBe('sess-kasir-locked-abc');

    // 5. Retry dengan admin_override_auth valid (LOWER(email) mixed-case) -> 201, terakumulasi, metadata override lengkap,
    //    0 sync bump, 0 cash_flow bon, active_session_id tidak berubah
    const validOverrideRes = await posCheckoutPost(
      makeContext(
        'https://example.com/api/pos/checkout',
        'POST',
        db,
        {
          member_id: 'mem-pos',
          transaction_date: '2026-03-01',
          items: [{ product_id: 'prod-beras', product_name: 'Beras Premium 5Kg', qty: 1, price: 50_000 }],
          paid_credit: 50_000,
          credit_due_date: '2026-04-15',
          admin_override_auth: {
            email: 'ADMIN.OVERRIDE@SISKOP.TEST',
            password: 'AdminRahasia#2026',
            reason: 'Disetujui Kaunit untuk kebutuhan dinas',
          },
        },
        { user: kasirAuth }
      )
    );
    expect(validOverrideRes.status).toBe(201);
    const validOverrideBody = (await validOverrideRes.json()) as {
      flexible_credit: {
        id: string;
        remaining_balance: number;
        total_principal_accumulated: number;
        due_date: string;
        addition_count: number;
        additions: Array<{
          amount: number;
          overdue_override?: boolean;
          prev_due?: string;
          new_due?: string;
          approved_by?: string;
          reason?: string;
        }>;
      };
    };
    expect(validOverrideBody.flexible_credit.id).toBe(checkout1Body.flexible_credit.id);
    expect(validOverrideBody.flexible_credit.remaining_balance).toBe(200_000);
    expect(validOverrideBody.flexible_credit.total_principal_accumulated).toBe(200_000);
    expect(validOverrideBody.flexible_credit.due_date).toBe('2026-04-15');
    expect(validOverrideBody.flexible_credit.addition_count).toBe(2);
    expect(validOverrideBody.flexible_credit.additions[1]).toMatchObject({
      amount: 50_000,
      overdue_override: true,
      prev_due: '2026-01-10',
      new_due: '2026-04-15',
      approved_by: 'Admin Pengawas POS',
      reason: 'Disetujui Kaunit untuk kebutuhan dinas',
    });

    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(0);
    expect(db.state.syncVersions.get('flexible_credits')).toBe(1);
    expect(adminUserRow.active_session_id).toBe('sess-admin-locked-xyz');
    expect(operatorUserRow.active_session_id).toBe('sess-kasir-locked-abc');

    // 6. Pembayaran angsuran BON_TOKO ke-1 -> cash_flow 'Pelunasan Bon Toko' & bump sync_versions('flexible_credits')
    const bonPayRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: checkout1Body.flexible_credit.id,
        amount: 200_000,
        transaction_date: '2026-03-25',
        method: 'tunai',
      })
    );
    expect(bonPayRes.status).toBe(200);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'in',
      amount: 200_000,
      category: 'Pelunasan Bon Toko',
    });
    expect(db.getSyncBumps('flexible_credits')).toHaveLength(1);

    assertCleanEngine3D1Invariants(db);
  });

  it('handles DANA_TALANGAN creation, Angsuran ke-1 PAID, cancel_installment shifting summary + deleting cash_flow, and 409 reopen conflict guard', async () => {
    const db = createStatefulEngine3Db({
      members: [
        makeMember('mem-tal', '90030001', 'Eko Prasetyo'),
        makeMember('mem-batch', '90030002', 'Fitri Handayani'),
      ],
    });

    // 1. POST /api/flexible-credits (DANA_TALANGAN, 500.000) -> cash_flow TALANGAN_GAGAL_DEBET
    const createRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-tal',
        credit_type: 'DANA_TALANGAN',
        amount: 500_000,
        transaction_date: '2026-03-05',
        due_date: '2026-03-31',
      })
    );
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as {
      flexible_credit: { id: string; remaining_balance: number; status: string };
    };
    const cycle1Id = createBody.flexible_credit.id;
    expect(db.state.cashFlows.find((cf) => cf.category === 'TALANGAN_GAGAL_DEBET')).toMatchObject({
      direction: 'out',
      amount: 500_000,
    });

    // 2. Bayar ke-1 500.000 pada bulan berbeda (2026-04-10) -> PAID + PELUNASAN_GAGAL_DEBET
    const payRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: cycle1Id,
        amount: 500_000,
        transaction_date: '2026-04-10',
        method: 'Potong Gaji',
      })
    );
    expect(payRes.status).toBe(200);
    const payBody = (await payRes.json()) as {
      flexible_credit: {
        status: string;
        remaining_balance: number;
        monthly_summary: Record<string, { added: number; paid: number; end_bal: number }>;
        yearly_summary: Record<string, { added: number; paid: number; end_bal: number }>;
      };
    };
    expect(payBody.flexible_credit.status).toBe('PAID');
    expect(payBody.flexible_credit.remaining_balance).toBe(0);
    expect(payBody.flexible_credit.monthly_summary['2026-04']).toEqual({
      added: 0,
      paid: 500_000,
      end_bal: 0,
    });
    expect(payBody.flexible_credit.yearly_summary['2026']).toEqual({
      added: 500_000,
      paid: 500_000,
      end_bal: 0,
    });
    expect(db.state.cashFlows.some((cf) => cf.category === 'PELUNASAN_GAGAL_DEBET')).toBe(true);

    // 3. cancel_installment -> kembali ACTIVE, remaining 500.000, summary bergeser, cash_flow in terhapus
    const cancelRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        action: 'cancel_installment',
        credit_id: cycle1Id,
        installment_number: 1,
      })
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      cashFlowReversalAction: string;
      flexible_credit: {
        status: string;
        closed_at: string | null;
        remaining_balance: number;
        installment_count: number;
        monthly_summary: Record<string, { added: number; paid: number; end_bal: number }>;
        yearly_summary: Record<string, { added: number; paid: number; end_bal: number }>;
      };
    };
    expect(cancelBody.cashFlowReversalAction).toBe('deleted');
    expect(cancelBody.flexible_credit.status).toBe('ACTIVE');
    expect(cancelBody.flexible_credit.closed_at).toBeNull();
    expect(cancelBody.flexible_credit.remaining_balance).toBe(500_000);
    expect(cancelBody.flexible_credit.installment_count).toBe(0);
    expect(cancelBody.flexible_credit.monthly_summary['2026-04']).toBeUndefined();
    expect(cancelBody.flexible_credit.monthly_summary['2026-03']).toEqual({
      added: 500_000,
      paid: 0,
      end_bal: 500_000,
    });
    expect(cancelBody.flexible_credit.yearly_summary['2026']).toEqual({
      added: 500_000,
      paid: 0,
      end_bal: 500_000,
    });
    expect(db.state.cashFlows.some((cf) => cf.category === 'PELUNASAN_GAGAL_DEBET')).toBe(false);

    // 4. Uji decrement parsial pada cash_flow batch konsolidasi saat 1 item dibatalkan
    const batchMember2Create = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-batch',
        credit_type: 'DANA_TALANGAN',
        amount: 300_000,
        transaction_date: '2026-04-01',
        due_date: '2026-04-30',
      })
    );
    expect(batchMember2Create.status).toBe(201);
    const batchMember2Id = ((await batchMember2Create.json()) as { flexible_credit: { id: string } })
      .flexible_credit.id;

    const batchPayRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        batch_ref: 'BATCH-TAL-202604',
        transaction_date: '2026-04-20',
        method: 'Potong Gaji',
        items: [
          { credit_id: cycle1Id, amount: 500_000 },
          { credit_id: batchMember2Id, amount: 300_000 },
        ],
      })
    );
    expect(batchPayRes.status).toBe(200);
    const consolidatedCf = db.state.cashFlows.find((cf) => cf.reference_id === 'BATCH-TAL-202604');
    expect(consolidatedCf).toMatchObject({ direction: 'in', amount: 800_000 });

    const cancelBatchItemRes = await flexibleCreditInstallmentsDelete(
      makeContext('https://example.com/api/flexible-credits/installments', 'DELETE', db, {
        credit_id: batchMember2Id,
        installment_number: 1,
      })
    );
    expect(cancelBatchItemRes.status).toBe(200);
    const cancelBatchBody = (await cancelBatchItemRes.json()) as { cashFlowReversalAction: string };
    expect(cancelBatchBody.cashFlowReversalAction).toBe('decremented');
    expect(
      db.state.cashFlows.find((cf) => cf.reference_id === 'BATCH-TAL-202604')?.amount
    ).toBe(500_000);

    // 5. Siklus lama cycle1Id kini PAID; buka siklus ACTIVE baru untuk (mem-tal, DANA_TALANGAN),
    //    lalu cancel_installment pada cycle1Id yang PAID wajib ditolak 409 Conflict!
    const cycle2Res = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-tal',
        credit_type: 'DANA_TALANGAN',
        amount: 250_000,
        transaction_date: '2026-05-01',
        due_date: '2026-05-31',
      })
    );
    expect(cycle2Res.status).toBe(201);

    const conflictCancelRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        action: 'cancel_installment',
        credit_id: cycle1Id,
        installment_number: 1,
      })
    );
    expect(conflictCancelRes.status).toBe(409);
    const conflictBody = (await conflictCancelRes.json()) as { code: string };
    expect(conflictBody.code).toBe('ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT');
    expect(db.state.flexibleCredits.find((fc) => fc.id === cycle1Id)?.status).toBe('PAID');

    assertCleanEngine3D1Invariants(db);
  });

  it('rejects SISA_KLIRING additions (400) and BAYAR_SENDIRI on POST /api/loans (400), and produces 0 audit-orphan false positives across all Engine 3 flows', async () => {
    const db = createStatefulEngine3Db({
      members: [
        makeMember('mem-klir', '90040001', 'Gita Lestari'),
        makeMember('mem-e3', '90040002', 'Hendra Wijaya'),
      ],
      flexibleCredits: [
        {
          id: 'fc-sk-1',
          member_id: 'mem-klir',
          credit_type: 'SISA_KLIRING',
          opened_date: '2026-02-01',
          last_addition_date: '2026-02-01',
          due_date: '2026-12-31',
          total_principal_accumulated: 750_000,
          total_paid: 0,
          remaining_balance: 750_000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify([
            { seq: 1, date: '2026-02-01', period: '2026-02', amount: 750_000, due_date: '2026-12-31', ref: 'KLIR-01' },
          ]),
          installments_json: '[]',
          monthly_summary_json: JSON.stringify({ '2026-02': { added: 750_000, paid: 0, end_bal: 750_000 } }),
          yearly_summary_json: JSON.stringify({ '2026': { added: 750_000, paid: 0, end_bal: 750_000 } }),
          created_at: '2026-02-01T08:00:00.000Z',
          updated_at: '2026-02-01T08:00:00.000Z',
        },
      ],
    });

    // 1. SISA_KLIRING addition -> 400 SISA_KLIRING_ADDITION_FORBIDDEN
    const sisaKliringAddRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-klir',
        credit_type: 'SISA_KLIRING',
        amount: 100_000,
        due_date: '2026-06-30',
      })
    );
    expect(sisaKliringAddRes.status).toBe(400);
    const sisaKliringBody = (await sisaKliringAddRes.json()) as { code: string };
    expect(sisaKliringBody.code).toBe('SISA_KLIRING_ADDITION_FORBIDDEN');

    // 2. BAYAR_SENDIRI di POST /api/loans -> 400 USE_FLEXIBLE_CREDITS_ENGINE
    const loanBsRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-e3',
        loan_type_code: 'BAYAR_SENDIRI',
        principal_amount: 1_500_000,
        tenor: 3,
      })
    );
    expect(loanBsRes.status).toBe(400);
    const loanBsBody = (await loanBsRes.json()) as {
      code: string;
      redirect_endpoint: string;
    };
    expect(loanBsBody.code).toBe('USE_FLEXIBLE_CREDITS_ENGINE');
    expect(loanBsBody.redirect_endpoint).toBe('/api/flexible-credits');

    // 3. Isi transaksi Mesin 3 lengkap (BAYAR_SENDIRI, DANA_TALANGAN, BON_TOKO POS + Pelunasan + KOMPENSASI_SHU + SISA_KLIRING)
    db.state.products.push({
      id: 'prod-scan-1',
      sku: 'SKU-SCAN',
      name: 'Kopi Sachet',
      buy_price: 8_000,
      sell_price: 10_000,
      stock: 50,
      min_stock_alert: 5,
      is_active: 1,
    });
    const bonPosRes = await posCheckoutPost(
      makeContext('https://example.com/api/pos/checkout', 'POST', db, {
        member_id: 'mem-e3',
        transaction_date: '2026-03-11',
        items: [{ product_id: 'prod-scan-1', product_name: 'Kopi Sachet', qty: 10, price: 10_000 }],
        paid_credit: 100_000,
        credit_due_date: '2026-04-11',
      })
    );
    expect(bonPosRes.status).toBe(201);
    const bonId = ((await bonPosRes.json()) as { flexible_credit: { id: string } }).flexible_credit.id;

    const bonPayCashRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: bonId,
        amount: 60_000,
        transaction_date: '2026-03-19',
        method: 'tunai',
      })
    );
    expect(bonPayCashRes.status).toBe(200);

    const bonPayShuRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: bonId,
        amount: 40_000,
        transaction_date: '2026-03-22',
        method: 'KOMPENSASI_SHU',
      })
    );
    expect(bonPayShuRes.status).toBe(200);
    const bonPayShuBody = (await bonPayShuRes.json()) as {
      cashFlowRecorded: boolean;
      flexible_credit: { status: string; remaining_balance: number };
    };
    expect(bonPayShuBody.cashFlowRecorded).toBe(false);
    expect(bonPayShuBody.flexible_credit.status).toBe('PAID');
    expect(bonPayShuBody.flexible_credit.remaining_balance).toBe(0);

    const bsRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-e3',
        credit_type: 'BAYAR_SENDIRI',
        amount: 1_000_000,
        transaction_date: '2026-03-10',
        due_date: '2026-04-30',
      })
    );
    expect(bsRes.status).toBe(201);
    const bsId = ((await bsRes.json()) as { flexible_credit: { id: string } }).flexible_credit.id;

    const talRes = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-e3',
        credit_type: 'DANA_TALANGAN',
        amount: 400_000,
        transaction_date: '2026-03-12',
        due_date: '2026-03-31',
      })
    );
    expect(talRes.status).toBe(201);

    const bsPayRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: bsId,
        amount: 250_000,
        transaction_date: '2026-03-20',
        method: 'tunai',
      })
    );
    expect(bsPayRes.status).toBe(200);

    const skPayRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: 'fc-sk-1',
        amount: 250_000,
        transaction_date: '2026-03-21',
        method: 'Transfer Bank',
      })
    );
    expect(skPayRes.status).toBe(200);
    expect(
      db.state.cashFlows.some((cf) => cf.category === 'PELUNASAN_SISA_KLIRING' && cf.direction === 'in')
    ).toBe(true);

    // Pastikan belum ada query legacy sama sekali sebelum audit-orphan/scan
    assertCleanEngine3D1Invariants(db);

    // 4. GET /api/audit-orphan/scan?year=2026 -> 0 false-positive & 0 legacy reads
    const scanRes = await auditOrphanScanGet(
      makeContext('https://example.com/api/audit-orphan/scan?year=2026', 'GET', db)
    );
    expect(scanRes.status).toBe(200);
    const scanBody = (await scanRes.json()) as {
      year: number;
      totalIssues: number;
      summaryByCategory: Record<string, number>;
      issues: unknown[];
      summary: { totalCount: number };
    };
    expect(scanBody.year).toBe(2026);
    expect(scanBody.issues).toHaveLength(0);
    expect(scanBody.totalIssues).toBe(0);
    expect(scanBody.summary.totalCount).toBe(0);
    expect(scanBody.summaryByCategory).toEqual({
      engine1_loans: 0,
      engine2_deposits: 0,
      engine3_flexible_credits: 0,
      cash_flow_integrity: 0,
    });

    assertCleanEngine3D1Invariants(db);
  });

  it('requires manual due_date, supports parallel active cycles per credit_type, enforces Admin overdue_override and rejects inactive admin credentials (403)', async () => {
    const inactiveAdminHash = await hashPassword('InactiveAdmin#2026');
    const db = createStatefulEngine3Db({
      users: [
        {
          id: 'admin-inactive',
          email: 'nonaktif.admin@siskop.test',
          full_name: 'Eks Admin',
          password_hash: inactiveAdminHash,
          role: 'admin',
          is_active: 0,
          active_session_id: 'sess-inactive-kept',
        },
      ],
      members: [makeMember('mem-par-e3', '90050001', 'Indra Permana')],
    });

    // 1. Missing manual due_date -> 400 DUE_DATE_REQUIRED
    for (const ct of ['BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI'] as const) {
      const noDueRes = await flexibleCreditsCreateOrAddPost(
        makeContext('https://example.com/api/flexible-credits', 'POST', db, {
          member_id: 'mem-par-e3',
          credit_type: ct,
          amount: 100_000,
        })
      );
      expect(noDueRes.status).toBe(400);
      expect(((await noDueRes.json()) as { code: string }).code).toBe('DUE_DATE_REQUIRED');
    }

    // 2. Parallel active cycles across BON_TOKO, DANA_TALANGAN, BAYAR_SENDIRI for same member
    for (const ct of ['BON_TOKO', 'DANA_TALANGAN', 'BAYAR_SENDIRI'] as const) {
      const res = await flexibleCreditsCreateOrAddPost(
        makeContext('https://example.com/api/flexible-credits', 'POST', db, {
          member_id: 'mem-par-e3',
          credit_type: ct,
          amount: 200_000,
          transaction_date: '2026-03-01',
          due_date: '2026-03-10',
        })
      );
      expect(res.status).toBe(201);
    }
    expect(db.state.flexibleCredits).toHaveLength(3);

    // 3. Overdue DANA_TALANGAN addition by admin without overdue_override -> 409
    const overdueNoOverride = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-par-e3',
        credit_type: 'DANA_TALANGAN',
        amount: 150_000,
        transaction_date: '2026-03-20',
        due_date: '2026-04-10',
      })
    );
    expect(overdueNoOverride.status).toBe(409);
    expect(((await overdueNoOverride.json()) as { code: string }).code).toBe(
      'OVERDUE_ADMIN_APPROVAL_REQUIRED'
    );

    // 4. Non-admin with inactive admin credentials -> 403 & active_session_id untouched
    const inactiveCredsRes = await flexibleCreditsCreateOrAddPost(
      makeContext(
        'https://example.com/api/flexible-credits',
        'POST',
        db,
        {
          member_id: 'mem-par-e3',
          credit_type: 'DANA_TALANGAN',
          amount: 150_000,
          transaction_date: '2026-03-20',
          due_date: '2026-04-10',
          admin_override_auth: {
            email: 'nonaktif.admin@siskop.test',
            password: 'InactiveAdmin#2026',
            reason: 'Admin sudah nonaktif',
          },
        },
        { user: makeOperatorUser() }
      )
    );
    expect(inactiveCredsRes.status).toBe(403);
    expect(db.state.users[0]!.active_session_id).toBe('sess-inactive-kept');

    // 5. Direct Admin overdue_override -> 200 with override metadata
    const overdueApproved = await flexibleCreditsCreateOrAddPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-par-e3',
        credit_type: 'DANA_TALANGAN',
        amount: 150_000,
        transaction_date: '2026-03-20',
        due_date: '2026-04-10',
        overdue_override: {
          approved: true,
          reason: 'Keterlambatan potongan bank cabang',
        },
      })
    );
    expect(overdueApproved.status).toBe(200);
    const overdueBody = (await overdueApproved.json()) as {
      flexible_credit: {
        remaining_balance: number;
        due_date: string;
        additions: Array<{
          overdue_override?: boolean;
          prev_due?: string;
          new_due?: string;
          approved_by?: string;
          reason?: string;
        }>;
      };
    };
    expect(overdueBody.flexible_credit.remaining_balance).toBe(350_000);
    expect(overdueBody.flexible_credit.due_date).toBe('2026-04-10');
    expect(overdueBody.flexible_credit.additions[1]).toMatchObject({
      overdue_override: true,
      prev_due: '2026-03-10',
      new_due: '2026-04-10',
      approved_by: 'Admin Koperasi',
      reason: 'Keterlambatan potongan bank cabang',
    });

    assertCleanEngine3D1Invariants(db);
  });
});
