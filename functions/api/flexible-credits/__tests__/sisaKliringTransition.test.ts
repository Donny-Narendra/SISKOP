import { describe, expect, it } from 'vitest';
import {
  getCurrentPeriodWib,
  getTodayWib,
  recalculateDashboardMetrics,
} from '../../../lib/dashboardMetrics';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import { onRequestGet as auditOrphanScanGet } from '../../audit-orphan/scan';
import {
  onRequestDelete as flexibleCreditByIdInstallmentsDelete,
  onRequestPost as flexibleCreditByIdInstallmentsPost,
} from '../[id]/installments';
import { onRequestPost as flexibleCreditsPost } from '../index';
import {
  onRequestDelete as flexibleCreditInstallmentsDelete,
  onRequestPost as flexibleCreditInstallmentsPost,
} from '../installments';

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
  tgl_keluar_anggota: string | null;
  tanggal_lahir: string | null;
  updated_at: string;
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

interface MemberSettlementRow {
  id: string;
  member_id: string;
  residual_credit_id: string | null;
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
}

interface MemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time?: number;
  last_paid_period: string | null;
  status: string;
  is_terminated: number;
  monthly_summary_json: string;
  created_at: string;
}

interface DepositTxRow {
  id: string;
  member_deposit_id: string;
  reference_no: string | null;
  amount: number;
  transaction_type: string;
  for_month: number;
  for_year: number;
  notes: string | null;
  description: string | null;
  created_at: string;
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
    status: 'nonaktif',
    membership_status: 'RESIGNED_DEBT',
    tgl_keluar_anggota: '2026-03-01',
    tanggal_lahir: '1990-01-15',
    updated_at: '2026-03-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeSisaKliringRow(
  id: string,
  memberId: string,
  initialAmount: number,
  overrides?: Partial<FlexibleCreditRow>
): FlexibleCreditRow {
  return {
    id,
    member_id: memberId,
    credit_type: 'SISA_KLIRING',
    opened_date: '2026-03-01',
    last_addition_date: '2026-03-01',
    due_date: '2026-12-31',
    total_principal_accumulated: initialAmount,
    total_paid: 0,
    remaining_balance: initialAmount,
    addition_count: 1,
    installment_count: 0,
    status: 'ACTIVE',
    closed_at: null,
    additions_json: JSON.stringify([
      {
        seq: 1,
        date: '2026-03-01',
        period: '2026-03',
        amount: initialAmount,
        due_date: '2026-12-31',
        ref: 'KLIR-2026-001',
      },
    ]),
    installments_json: '[]',
    monthly_summary_json: JSON.stringify({
      '2026-03': { added: initialAmount, paid: 0, end_bal: initialAmount },
    }),
    yearly_summary_json: JSON.stringify({
      '2026': { added: initialAmount, paid: 0, end_bal: initialAmount },
    }),
    created_at: '2026-03-01T08:00:00.000Z',
    updated_at: '2026-03-01T08:00:00.000Z',
    ...overrides,
  };
}

function createSisaKliringTestDb(seed?: {
  members?: MemberRow[];
  flexibleCredits?: FlexibleCreditRow[];
  cashFlows?: CashFlowRow[];
  memberSettlements?: MemberSettlementRow[];
  depositTypes?: DepositTypeRow[];
  memberDeposits?: MemberDepositRow[];
  depositTransactions?: DepositTxRow[];
}) {
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const flexibleCredits: FlexibleCreditRow[] = [...(seed?.flexibleCredits ?? [])];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const memberSettlements: MemberSettlementRow[] = [...(seed?.memberSettlements ?? [])];
  const depositTypes: DepositTypeRow[] = [...(seed?.depositTypes ?? [])];
  const memberDeposits: MemberDepositRow[] = [...(seed?.memberDeposits ?? [])];
  const depositTransactions: DepositTxRow[] = [...(seed?.depositTransactions ?? [])];

  const syncVersions = new Map<string, number>([
    ['anggota', 1],
    ['flexible_credits', 1],
  ]);
  const dashboardMetrics = new Map<string, Record<string, unknown>>();
  const fiscalMonthlySummaries = [
    { fiscal_year: 2026, period_month: 3, needs_recalc: 0 },
    { fiscal_year: 2026, period_month: 4, needs_recalc: 0 },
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

    if (norm.includes('SELECT COUNT(*) AS cnt FROM anggota')) {
      const cnt = members.filter(
        (m) =>
          m.status.toLowerCase() === 'aktif' &&
          m.membership_status.toUpperCase() === 'ACTIVE'
      ).length;
      return { cnt };
    }

    if (norm.includes('AS total_today FROM sales')) {
      return { total_today: 0 };
    }
    if (norm.includes('AS cnt FROM products')) {
      return { cnt: 0 };
    }
    if (norm.includes('AS cnt FROM parked_notes')) {
      return { cnt: 0 };
    }

    return null;
  };

  const executeAll = (
    sql: string,
    bindings: unknown[]
  ): { results: unknown[]; success: true } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM flexible_credits fc') && norm.includes('WHERE fc.id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: flexibleCredits.filter((fc) => idSet.has(fc.id)).map(joinFlexibleCredit),
        success: true,
      };
    }

    if (
      norm.includes('FROM flexible_credits fc') &&
      norm.includes('WHERE fc.member_id IN (') &&
      norm.includes("fc.status = 'ACTIVE'")
    ) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: flexibleCredits
          .filter((fc) => idSet.has(fc.member_id) && fc.status === 'ACTIVE')
          .map(joinFlexibleCredit),
        success: true,
      };
    }

    // dashboardMetrics Engine 2 member_deposits query
    if (
      norm.includes('FROM member_deposits md') &&
      norm.includes('JOIN anggota a ON a.id = md.member_id') &&
      norm.includes('JOIN deposit_types dt ON dt.id = md.deposit_type_id')
    ) {
      const rows = memberDeposits
        .filter((md) => {
          const m = members.find((mem) => mem.id === md.member_id);
          return (
            m?.status.toLowerCase() === 'aktif' &&
            m?.membership_status.toUpperCase() === 'ACTIVE' &&
            md.status.toUpperCase() === 'ACTIVE' &&
            md.is_terminated === 0
          );
        })
        .map((md) => {
          const dt = depositTypes.find((t) => t.id === md.deposit_type_id);
          return {
            id: md.id,
            member_id: md.member_id,
            md_deposit_type_code: md.deposit_type_code,
            dt_code: dt?.code ?? null,
            dt_name: dt?.name ?? null,
            balance: md.balance,
            total_in_all_time: md.total_in_all_time,
            last_paid_period: md.last_paid_period,
            status: md.status,
            is_terminated: md.is_terminated,
            monthly_summary_json: md.monthly_summary_json,
          };
        });
      return { results: rows, success: true };
    }

    // dashboardMetrics legacy fallback query on deposit_transactions
    if (
      norm.includes('FROM deposit_transactions') &&
      norm.includes('WHERE member_deposit_id IN (')
    ) {
      const month = Number(bindings[0] ?? 0);
      const year = Number(bindings[1] ?? 0);
      const idSet = new Set(bindings.slice(2).map((b) => String(b)));
      const grouped = new Map<
        string,
        { member_deposit_id: string; tx_count: number; net_amount: number; paid_current_wajib: number }
      >();

      for (const tx of depositTransactions) {
        if (!idSet.has(tx.member_deposit_id)) continue;
        const curr = grouped.get(tx.member_deposit_id) ?? {
          member_deposit_id: tx.member_deposit_id,
          tx_count: 0,
          net_amount: 0,
          paid_current_wajib: 0,
        };
        curr.tx_count += 1;
        const txType = tx.transaction_type.toLowerCase();
        curr.net_amount +=
          txType === 'withdrawal' || txType === 'termination' ? -tx.amount : tx.amount;
        if (
          tx.for_month === month &&
          tx.for_year === year &&
          txType === 'deposit' &&
          tx.amount > 0
        ) {
          curr.paid_current_wajib = 1;
        }
        grouped.set(tx.member_deposit_id, curr);
      }

      return { results: Array.from(grouped.values()), success: true };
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
    if (norm.includes('FROM anggota') && !norm.includes('WHERE')) {
      return { results: [...members], success: true };
    }
    if (norm.includes('FROM member_deposits') && !norm.includes('WHERE')) {
      return { results: [...memberDeposits], success: true };
    }
    if (norm.includes('FROM deposit_transactions') && !norm.includes('WHERE')) {
      return { results: [...depositTransactions], success: true };
    }
    if (norm.includes('FROM flexible_credits') && !norm.includes('WHERE')) {
      return { results: [...flexibleCredits], success: true };
    }
    if (norm.includes('FROM member_settlements') && !norm.includes('WHERE')) {
      return { results: [...memberSettlements], success: true };
    }

    return { results: [], success: true };
  };

  const executeRun = (
    sql: string,
    bindings: unknown[]
  ): { success: true; meta: { changes: number } } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('UPDATE flexible_credits SET')) {
      const id = String(bindings[15] ?? '');
      const prevUpdatedAt = bindings[16] === null ? null : String(bindings[16]);
      const target = flexibleCredits.find((fc) => fc.id === id);
      if (!target || (prevUpdatedAt !== null && target.updated_at !== prevUpdatedAt)) {
        return { success: true, meta: { changes: 0 } };
      }

      const candidate: FlexibleCreditRow = {
        ...target,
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

      const changed =
        target.opened_date !== candidate.opened_date ||
        target.last_addition_date !== candidate.last_addition_date ||
        target.due_date !== candidate.due_date ||
        target.total_principal_accumulated !== candidate.total_principal_accumulated ||
        target.total_paid !== candidate.total_paid ||
        target.remaining_balance !== candidate.remaining_balance ||
        target.addition_count !== candidate.addition_count ||
        target.installment_count !== candidate.installment_count ||
        target.status !== candidate.status ||
        (target.closed_at ?? '') !== (candidate.closed_at ?? '') ||
        target.additions_json !== candidate.additions_json ||
        target.installments_json !== candidate.installments_json ||
        target.monthly_summary_json !== candidate.monthly_summary_json ||
        target.yearly_summary_json !== candidate.yearly_summary_json;

      if (!changed) return { success: true, meta: { changes: 0 } };

      assertActiveUniqueIndex(candidate);
      Object.assign(target, candidate);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith("UPDATE anggota SET membership_status = 'RESIGNED'")) {
      const [settledDate, updatedAt, memberId] = bindings;
      const m = members.find(
        (mem) =>
          mem.id === String(memberId) &&
          mem.membership_status.toUpperCase() === 'RESIGNED_DEBT'
      );
      if (!m) return { success: true, meta: { changes: 0 } };
      m.membership_status = 'RESIGNED';
      m.status = 'nonaktif';
      m.tgl_keluar_anggota = m.tgl_keluar_anggota ?? String(settledDate);
      m.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith("UPDATE anggota SET membership_status = 'RESIGNED_DEBT'")) {
      const [updatedAt, memberId] = bindings;
      const m = members.find(
        (mem) =>
          mem.id === String(memberId) &&
          mem.membership_status.toUpperCase() === 'RESIGNED'
      );
      if (!m) return { success: true, meta: { changes: 0 } };
      m.membership_status = 'RESIGNED_DEBT';
      m.status = 'nonaktif';
      m.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow')) {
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

    if (norm.startsWith('INSERT INTO sync_versions')) {
      const tableName = String(bindings[0] ?? '');
      syncVersions.set(tableName, (syncVersions.get(tableName) ?? 0) + 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO dashboard_metrics')) {
      dashboardMetrics.set(String(bindings[0] ?? 'default'), {
        id: bindings[0],
        today_date: bindings[1],
        wajib_paid_count: bindings[10],
        wajib_unpaid_count: bindings[11],
        savings_pokok_total: bindings[14],
        savings_wajib_total: bindings[15],
        savings_belanja_total: bindings[16],
        savings_lebaran_total: bindings[17],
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
      batchCalls.push(statements.map((s) => ({ sql: s.sql, bindings: s.bindings })));
      return statements.map((s) => executeRun(s.sql, s.bindings));
    },
    state: {
      members,
      flexibleCredits,
      cashFlows,
      memberSettlements,
      depositTypes,
      memberDeposits,
      depositTransactions,
      syncVersions,
      dashboardMetrics,
    },
    executedSql,
    batchCalls,
    getAuditLogTouches() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getLegacyTableWrites() {
      const legacyNames = [
        'deposit_transactions',
        'loan_schedules',
        'loan_repayments',
        'loan_installments',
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
  };
}

function makeContext(
  url: string,
  method: string,
  db: ReturnType<typeof createSisaKliringTestDb>,
  body?: unknown,
  options?: { user?: AuthUser; params?: Record<string, string> }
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
      sessionId: 'sess-phase119-4',
    },
    params: options?.params ?? {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

describe('Phase 119.4 SISA_KLIRING Auto-Transitions, Orphan Audit & Dashboard Metrics', () => {
  it('keeps RESIGNED_DEBT on partial installment, upgrades to RESIGNED on full payoff in same batch, and reverts on cancel_installment', async () => {
    const db = createSisaKliringTestDb({
      members: [
        makeMember('mem-sk-1', '90119001', 'Budi Santoso', {
          tgl_keluar_anggota: null,
        }),
      ],
      flexibleCredits: [makeSisaKliringRow('fc-sk-1', 'mem-sk-1', 1_000_000)],
    });

    // 1. Partial SISA_KLIRING payment -> stays RESIGNED_DEBT, no anggota sync bump
    const partialRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        credit_id: 'fc-sk-1',
        amount: 400_000,
        transaction_date: '2026-03-10',
        method: 'Transfer Bank',
      })
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as {
      isCycleClosed: boolean;
      membershipStatusUpdated?: string;
      credit: { remaining_balance: number; status: string };
    };
    expect(partialBody.isCycleClosed).toBe(false);
    expect(partialBody.credit.remaining_balance).toBe(600_000);
    expect(partialBody.credit.status).toBe('ACTIVE');
    expect(partialBody.membershipStatusUpdated).toBeUndefined();
    expect(db.state.members[0]!.membership_status).toBe('RESIGNED_DEBT');
    expect(db.state.syncVersions.get('anggota')).toBe(1);
    expect(db.state.syncVersions.get('flexible_credits')).toBe(2);

    // 2. Final SISA_KLIRING payoff via /api/flexible-credits/:id/installments -> atomic RESIGNED + sync_versions('anggota')
    const finalRes = await flexibleCreditByIdInstallmentsPost(
      makeContext(
        'https://example.com/api/flexible-credits/fc-sk-1/installments',
        'POST',
        db,
        {
          amount: 600_000,
          transaction_date: '2026-03-20',
          method: 'tunai',
          ref: 'ANG-SK-FINAL-1',
        },
        { params: { id: 'fc-sk-1' } }
      )
    );
    expect(finalRes.status).toBe(200);
    const finalBody = (await finalRes.json()) as {
      isCycleClosed: boolean;
      membershipStatusUpdated?: string;
      credit: { remaining_balance: number; status: string };
    };
    expect(finalBody.isCycleClosed).toBe(true);
    expect(finalBody.credit.remaining_balance).toBe(0);
    expect(finalBody.credit.status).toBe('PAID');
    expect(finalBody.membershipStatusUpdated).toBe('RESIGNED');
    expect(db.state.members[0]!.membership_status).toBe('RESIGNED');
    expect(db.state.members[0]!.status).toBe('nonaktif');
    expect(db.state.members[0]!.tgl_keluar_anggota).toBe('2026-03-20');
    expect(db.state.syncVersions.get('anggota')).toBe(2);
    expect(db.state.syncVersions.get('flexible_credits')).toBe(3);

    // Assert atomicity: UPDATE anggota & sync_versions('anggota') & sync_versions('flexible_credits') are in the same db.batch()
    const payoffBatch = db.batchCalls[db.batchCalls.length - 1]!;
    expect(
      payoffBatch.some((s) => s.sql.includes("UPDATE anggota") && s.sql.includes("'RESIGNED'"))
    ).toBe(true);
    expect(
      payoffBatch.some(
        (s) => s.sql.includes('INSERT INTO sync_versions') && s.bindings[0] === 'anggota'
      )
    ).toBe(true);
    expect(
      payoffBatch.some(
        (s) => s.sql.includes('INSERT INTO sync_versions') && s.bindings[0] === 'flexible_credits'
      )
    ).toBe(true);

    // 3. Cancel final installment via POST action='cancel_installment' -> reverts RESIGNED -> RESIGNED_DEBT in same batch
    const cancelRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        action: 'cancel_installment',
        credit_id: 'fc-sk-1',
        ref: 'ANG-SK-FINAL-1',
      })
    );
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as {
      membershipStatusUpdated?: string;
      credit: { status: string; remaining_balance: number };
    };
    expect(cancelBody.credit.status).toBe('ACTIVE');
    expect(cancelBody.credit.remaining_balance).toBe(600_000);
    expect(cancelBody.membershipStatusUpdated).toBe('RESIGNED_DEBT');
    expect(db.state.members[0]!.membership_status).toBe('RESIGNED_DEBT');
    expect(db.state.members[0]!.status).toBe('nonaktif');
    expect(db.state.syncVersions.get('anggota')).toBe(3);
    expect(db.state.syncVersions.get('flexible_credits')).toBe(4);

    const cancelBatch = db.batchCalls[db.batchCalls.length - 1]!;
    expect(
      cancelBatch.some(
        (s) => s.sql.includes('UPDATE anggota') && s.sql.includes("'RESIGNED_DEBT'")
      )
    ).toBe(true);
    expect(
      cancelBatch.some(
        (s) => s.sql.includes('INSERT INTO sync_versions') && s.bindings[0] === 'anggota'
      )
    ).toBe(true);

    expect(db.getAuditLogTouches()).toHaveLength(0);
    expect(db.getLegacyTableWrites()).toHaveLength(0);
  });

  it('supports atomic SISA_KLIRING payoff in batch installments and DELETE /:id/installments cancellation', async () => {
    const db = createSisaKliringTestDb({
      members: [
        makeMember('mem-sk-b1', '90119011', 'Agus Pratama'),
        makeMember('mem-sk-b2', '90119012', 'Dewi Anggraini'),
        makeMember('mem-act-1', '90119013', 'Siti Rahma', {
          status: 'aktif',
          membership_status: 'ACTIVE',
          tgl_keluar_anggota: null,
        }),
      ],
      flexibleCredits: [
        makeSisaKliringRow('fc-sk-b1', 'mem-sk-b1', 500_000),
        makeSisaKliringRow('fc-sk-b2', 'mem-sk-b2', 800_000),
        {
          ...makeSisaKliringRow('fc-bon-1', 'mem-act-1', 200_000),
          credit_type: 'BON_TOKO',
        },
      ],
    });

    // Batch pays off fc-sk-b1 (full) + fc-sk-b2 (partial) + fc-bon-1 (full, non-SISA_KLIRING)
    const batchRes = await flexibleCreditInstallmentsPost(
      makeContext('https://example.com/api/flexible-credits/installments', 'POST', db, {
        transaction_date: '2026-04-05',
        method: 'Potong Gaji',
        items: [
          { credit_id: 'fc-sk-b1', settle_full: true },
          { credit_id: 'fc-sk-b2', amount: 300_000 },
          { credit_id: 'fc-bon-1', settle_full: true },
        ],
      })
    );
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as {
      closedCount: number;
      membershipStatusUpdated?: string;
    };
    expect(batchBody.closedCount).toBe(2);
    expect(batchBody.membershipStatusUpdated).toBe('RESIGNED');

    // Only mem-sk-b1 upgrades to RESIGNED; mem-sk-b2 stays RESIGNED_DEBT; mem-act-1 stays ACTIVE
    expect(db.state.members.find((m) => m.id === 'mem-sk-b1')?.membership_status).toBe('RESIGNED');
    expect(db.state.members.find((m) => m.id === 'mem-sk-b2')?.membership_status).toBe('RESIGNED_DEBT');
    expect(db.state.members.find((m) => m.id === 'mem-act-1')?.membership_status).toBe('ACTIVE');
    expect(db.state.syncVersions.get('anggota')).toBe(2);

    // DELETE /api/flexible-credits/:id/installments reverts fc-sk-b1 & mem-sk-b1 to RESIGNED_DEBT
    const delRes = await flexibleCreditByIdInstallmentsDelete(
      makeContext(
        'https://example.com/api/flexible-credits/fc-sk-b1/installments',
        'DELETE',
        db,
        { installment_number: 1 },
        { params: { id: 'fc-sk-b1' } }
      )
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { membershipStatusUpdated?: string };
    expect(delBody.membershipStatusUpdated).toBe('RESIGNED_DEBT');
    expect(db.state.members.find((m) => m.id === 'mem-sk-b1')?.membership_status).toBe('RESIGNED_DEBT');
    expect(db.state.syncVersions.get('anggota')).toBe(3);

    // Also test DELETE /api/flexible-credits/installments directly on non-SISA_KLIRING does not touch anggota
    const delBonRes = await flexibleCreditInstallmentsDelete(
      makeContext('https://example.com/api/flexible-credits/installments', 'DELETE', db, {
        credit_id: 'fc-bon-1',
        installment_number: 1,
      })
    );
    expect(delBonRes.status).toBe(200);
    const delBonBody = (await delBonRes.json()) as { membershipStatusUpdated?: string };
    expect(delBonBody.membershipStatusUpdated).toBeUndefined();
    expect(db.state.members.find((m) => m.id === 'mem-act-1')?.membership_status).toBe('ACTIVE');
    expect(db.state.syncVersions.get('anggota')).toBe(3);

    expect(db.getAuditLogTouches()).toHaveLength(0);
    expect(db.getLegacyTableWrites()).toHaveLength(0);
  });

  it('rejects SISA_KLIRING additions with 400 SISA_KLIRING_ADDITION_FORBIDDEN and zero audit_logs touches', async () => {
    const db = createSisaKliringTestDb({
      members: [makeMember('mem-sk-forbid', '90119020', 'Rudi Hartono')],
      flexibleCredits: [makeSisaKliringRow('fc-sk-forbid', 'mem-sk-forbid', 350_000)],
    });

    const addRes = await flexibleCreditsPost(
      makeContext('https://example.com/api/flexible-credits', 'POST', db, {
        member_id: 'mem-sk-forbid',
        credit_type: 'SISA_KLIRING',
        amount: 100_000,
        due_date: '2026-12-31',
      })
    );

    expect(addRes.status).toBe(400);
    const body = (await addRes.json()) as { code: string };
    expect(body.code).toBe('SISA_KLIRING_ADDITION_FORBIDDEN');
    expect(db.getAuditLogTouches()).toHaveLength(0);
    expect(db.getLegacyTableWrites()).toHaveLength(0);
  });

  it('audit-orphan/scan recognizes member_settlements references and RESIGNED_DEBT + SISA_KLIRING with 0 false positives', async () => {
    const db = createSisaKliringTestDb({
      members: [
        makeMember('mem-resigned', '90119031', 'Eka Putri', {
          membership_status: 'RESIGNED',
        }),
        makeMember('mem-resigned-debt', '90119032', 'Fajar Nugroho', {
          membership_status: 'RESIGNED_DEBT',
        }),
      ],
      memberSettlements: [
        { id: 'settle-surplus-1', member_id: 'mem-resigned', residual_credit_id: null },
        { id: 'settle-deficit-1', member_id: 'mem-resigned-debt', residual_credit_id: 'fc-sk-scan' },
      ],
      flexibleCredits: [makeSisaKliringRow('fc-sk-scan', 'mem-resigned-debt', 450_000)],
      memberDeposits: [
        {
          id: 'md-closed-1',
          member_id: 'mem-resigned-debt',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 0,
          total_in_all_time: 500_000,
          total_out_all_time: 500_000,
          last_paid_period: '2026-02',
          status: 'CLOSED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify({
            '2026-02': { in: 500_000, out: 0, end_bal: 500_000, paid: true },
            '2026-03': { in: 0, out: 500_000, end_bal: 0, paid: true },
          }),
          created_at: '2025-01-01T00:00:00Z',
        },
      ],
      cashFlows: [
        {
          id: 'cf-klir-surplus',
          direction: 'out',
          amount: 1_200_000,
          category: 'KLIRING_ANGGOTA_KELUAR',
          reference_id: 'settle-surplus-1',
          description: 'Kliring Anggota Keluar (KLIR-001) — Eka Putri (90119031)',
          transaction_date: '2026-03-15',
          created_by: 'admin-1',
          created_at: '2026-03-15T08:00:00Z',
        },
        {
          id: 'cf-klir-def-paid',
          direction: 'in',
          amount: 250_000,
          category: 'Pelunasan Defisit Kliring',
          reference_id: 'settle-deficit-1',
          description: 'Pelunasan Defisit Kliring (KLIR-002)',
          transaction_date: '2026-03-16',
          created_by: 'admin-1',
          created_at: '2026-03-16T08:00:00Z',
        },
        {
          id: 'cf-klir-angsuran',
          direction: 'in',
          amount: 100_000,
          category: 'Pembayaran Angsuran Sisa Kliring',
          reference_id: 'fc-sk-scan',
          description: 'Pembayaran Angsuran Sisa Kliring',
          transaction_date: '2026-03-20',
          created_by: 'admin-1',
          created_at: '2026-03-20T08:00:00Z',
        },
        {
          id: 'cf-titipan-shu',
          direction: 'out',
          amount: 150_000,
          category: 'PEMBAYARAN_TITIPAN_SHU',
          reference_id: 'settle-surplus-1',
          description: 'Pembayaran Titipan SHU Eks-Anggota',
          transaction_date: '2026-04-01',
          created_by: 'admin-1',
          created_at: '2026-04-01T08:00:00Z',
        },
      ],
    });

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
    expect(db.getAuditLogTouches()).toHaveLength(0);
  });

  it('dashboardMetrics excludes RESIGNED_DEBT from active_members & wajibUnpaidCount and reads Engine 2 member_deposits without querying deposit_transactions', async () => {
    const currentPeriod = getCurrentPeriodWib();
    const todayWib = getTodayWib();
    const currentYear = Number(todayWib.slice(0, 4));
    const currentMonth = Number(todayWib.slice(5, 7));

    const db = createSisaKliringTestDb({
      members: [
        makeMember('mem-a1', '90119041', 'Aktif Satu', {
          status: 'aktif',
          membership_status: 'ACTIVE',
          tgl_keluar_anggota: null,
        }),
        makeMember('mem-a2', '90119042', 'Aktif Dua', {
          status: 'aktif',
          membership_status: 'ACTIVE',
          tgl_keluar_anggota: null,
        }),
        makeMember('mem-rd1', '90119043', 'Resigned Debt', {
          status: 'nonaktif',
          membership_status: 'RESIGNED_DEBT',
        }),
      ],
      depositTypes: [
        { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' },
        { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' },
        { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja' },
        { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran' },
      ],
      memberDeposits: [
        {
          id: 'md-a1-pokok',
          member_id: 'mem-a1',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: 100_000,
          total_in_all_time: 100_000,
          last_paid_period: currentPeriod,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriod]: { in: 100_000, out: 0, end_bal: 100_000, paid: true },
          }),
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'md-a1-wajib',
          member_id: 'mem-a1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 300_000,
          total_in_all_time: 300_000,
          last_paid_period: currentPeriod,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriod]: { in: 100_000, out: 0, end_bal: 300_000, paid: true },
          }),
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'md-a2-wajib',
          member_id: 'mem-a2',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 200_000,
          total_in_all_time: 200_000,
          last_paid_period: '2025-01',
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            '2025-01': { in: 200_000, out: 0, end_bal: 200_000, paid: true },
          }),
          created_at: '2025-01-01T00:00:00Z',
        },
        {
          id: 'md-a1-belanja',
          member_id: 'mem-a1',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 75_000,
          total_in_all_time: 75_000,
          last_paid_period: currentPeriod,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify({
            [currentPeriod]: { in: 75_000, out: 0, end_bal: 75_000, paid: true },
          }),
          created_at: '2026-01-01T00:00:00Z',
        },
        // CLOSED / RESIGNED_DEBT account must be excluded even if stale balance > 0
        {
          id: 'md-rd1-wajib',
          member_id: 'mem-rd1',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 999_000,
          total_in_all_time: 999_000,
          last_paid_period: currentPeriod,
          status: 'CLOSED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify({
            [currentPeriod]: { in: 999_000, out: 0, end_bal: 999_000, paid: true },
          }),
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });

    const metrics = await recalculateDashboardMetrics(db as unknown as D1Database);
    expect(metrics.wajib_paid_count).toBe(1);
    // Only 2 ACTIVE members; RESIGNED_DEBT excluded -> 2 - 1 = 1 unpaid
    expect(metrics.wajib_unpaid_count).toBe(1);
    expect(metrics.savings_pokok_total).toBe(100_000);
    expect(metrics.savings_wajib_total).toBe(500_000);
    expect(metrics.savings_belanja_total).toBe(75_000);
    expect(metrics.savings_lebaran_total).toBe(0);

    // Zero deposit_transactions queries when all active accounts have Engine 2 monthly_summary_json
    const legacyDepositQueries = db.executedSql.filter((q) =>
      q.sql.toLowerCase().includes('deposit_transactions')
    );
    expect(legacyDepositQueries).toHaveLength(0);

    // Fallback check when an active member_deposits row still has monthly_summary_json = '{}'
    db.state.memberDeposits.push({
      id: 'md-a2-lebaran',
      member_id: 'mem-a2',
      deposit_type_id: 'dt-lebaran',
      deposit_type_code: 'LEBARAN',
      balance: 0,
      total_in_all_time: 0,
      last_paid_period: null,
      status: 'ACTIVE',
      is_terminated: 0,
      monthly_summary_json: '{}',
      created_at: '2026-01-01T00:00:00Z',
    });
    db.state.depositTransactions.push({
      id: 'dtx-leg-1',
      member_deposit_id: 'md-a2-lebaran',
      reference_no: 'KW-LEG-1',
      amount: 120_000,
      transaction_type: 'deposit',
      for_month: currentMonth,
      for_year: currentYear,
      notes: null,
      description: null,
      created_at: '2026-01-15T00:00:00Z',
    });

    const metricsWithFallback = await recalculateDashboardMetrics(db as unknown as D1Database);
    expect(metricsWithFallback.savings_lebaran_total).toBe(120_000);
    expect(db.getAuditLogTouches()).toHaveLength(0);
    expect(db.getLegacyTableWrites()).toHaveLength(0);
  });
});
