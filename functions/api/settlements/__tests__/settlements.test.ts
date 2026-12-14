import { describe, expect, it } from 'vitest';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import { onRequestGet as settlementsIndexGet } from '../index';
import { onRequestGet as settlementsPreviewGet } from '../preview';
import { onRequestPost as settlementsProcessPost } from '../process';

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
  tgl_awal_anggota: string | null;
  tgl_keluar_anggota: string | null;
  updated_at: string;
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
  usage_mode: string;
  can_be_withdrawn: number;
  is_active: number;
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
  updated_at: string;
}

interface LoanTypeRow {
  id: string;
  code: string;
  name: string;
}

interface LoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  loan_type_code: string | null;
  purpose: string | null;
  notes: string | null;
  amount: number;
  principal_amount: number;
  markup_amount: number;
  tenor: number;
  agreed_tenor_months: number;
  first_due_period: string | null;
  monthly_installment: number;
  last_installment_amount: number;
  monthly_target: number;
  planned_installment_amount: number;
  paid_terms_count: number;
  paid_principal: number;
  remaining_principal: number;
  sisa_pinjaman: number;
  next_unpaid_period: string | null;
  closed_at: string | null;
  closed_reason: string | null;
  payment_history_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
  status: string;
  disbursed_at: string | null;
  approved_at: string | null;
  transaction_date: string;
  start_date: string | null;
  created_at: string;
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

interface SaleRow {
  id: string;
  member_id: string | null;
  total_amount: number;
  sale_status: string;
  transaction_date: string | null;
  period_year: number | null;
  period_month: number | null;
  created_at: string;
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
  settlement_date: string;
  settlement_type: string;
  total_savings: number;
  total_loans: number;
  total_flexible_credits: number;
  net_amount: number;
  residual_credit_id: string | null;
  shu_eligible_year: number;
  shu_status: string;
  shu_basis_savings_json: string;
  shu_basis_usaha_json: string;
  shu_closing_id: string | null;
  shu_distributed_amount: number;
  shu_compensated_amount: number;
  shu_payout_mode: string | null;
  payment_method: string | null;
  notes: string | null;
  processed_by: string | null;
  created_at: string;
  updated_at: string;
}

function makeAdminUser(overrides?: Partial<AuthUser>): AuthUser {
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
  return makeAdminUser({
    id: 'operator-1',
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
    status: 'aktif',
    membership_status: 'ACTIVE',
    tgl_awal_anggota: '2023-01-01',
    tgl_keluar_anggota: null,
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeLoan(overrides: Partial<LoanRow> & Pick<LoanRow, 'id' | 'member_id'>): LoanRow {
  const principal = overrides.principal_amount ?? overrides.amount ?? 5_000_000;
  const remaining = overrides.remaining_principal ?? principal;
  return {
    loan_number: `PJ-${overrides.id}`,
    loan_type_id: 'lt-reg',
    loan_type_code: 'REGULER',
    purpose: 'Pinjaman Reguler',
    notes: null,
    amount: principal,
    principal_amount: principal,
    markup_amount: 0,
    tenor: 10,
    agreed_tenor_months: 10,
    first_due_period: '2026-01',
    monthly_installment: Math.round(principal / 10),
    last_installment_amount: Math.round(principal / 10),
    monthly_target: Math.round(principal / 10),
    planned_installment_amount: Math.round(principal / 10),
    paid_terms_count: 0,
    paid_principal: principal - remaining,
    remaining_principal: remaining,
    sisa_pinjaman: remaining,
    next_unpaid_period: remaining > 0 ? '2026-04' : null,
    closed_at: null,
    closed_reason: null,
    payment_history_json: '[]',
    monthly_summary_json: '{}',
    yearly_summary_json: '{}',
    status: remaining > 0 ? 'active' : 'paid',
    disbursed_at: '2026-01-10',
    approved_at: '2026-01-10',
    transaction_date: '2026-01-10',
    start_date: '2026-01-10',
    created_at: '2026-01-10T00:00:00.000Z',
    updated_at: '2026-01-10T00:00:00.000Z',
    ...overrides,
  };
}

function makeFlexibleCredit(
  overrides: Partial<FlexibleCreditRow> &
    Pick<FlexibleCreditRow, 'id' | 'member_id' | 'credit_type'>
): FlexibleCreditRow {
  const principal = overrides.total_principal_accumulated ?? 1_000_000;
  const paid = overrides.total_paid ?? 0;
  const remaining = overrides.remaining_balance ?? Math.max(0, principal - paid);
  return {
    opened_date: '2026-02-01',
    last_addition_date: '2026-02-01',
    due_date: '2026-05-01',
    total_principal_accumulated: principal,
    total_paid: paid,
    remaining_balance: remaining,
    addition_count: 1,
    installment_count: 0,
    status: remaining > 0 ? 'ACTIVE' : 'PAID',
    closed_at: remaining > 0 ? null : '2026-03-01',
    additions_json: JSON.stringify([
      {
        seq: 1,
        date: overrides.opened_date ?? '2026-02-01',
        period: (overrides.opened_date ?? '2026-02-01').slice(0, 7),
        amount: principal,
        due_date: overrides.due_date ?? '2026-05-01',
      },
    ]),
    installments_json: '[]',
    monthly_summary_json: '{}',
    yearly_summary_json: '{}',
    created_at: '2026-02-01T00:00:00.000Z',
    updated_at: '2026-02-01T00:00:00.000Z',
    ...overrides,
  };
}

function createSettlementsMockDb(seed?: {
  members?: MemberRow[];
  depositTypes?: DepositTypeRow[];
  memberDeposits?: MemberDepositRow[];
  loanTypes?: LoanTypeRow[];
  loans?: LoanRow[];
  flexibleCredits?: FlexibleCreditRow[];
  sales?: SaleRow[];
  cashFlows?: CashFlowRow[];
  memberSettlements?: MemberSettlementRow[];
  fiscalMonthlySummaries?: Array<{
    fiscal_year: number;
    period_month: number;
    needs_recalc: number;
    updated_at: string;
  }>;
}) {
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const depositTypes: DepositTypeRow[] = [
    ...(seed?.depositTypes ?? [
      {
        id: 'dt-pokok',
        code: 'POKOK',
        name: 'Simpanan Pokok',
        usage_mode: 'LOCKED_EQUITY',
        can_be_withdrawn: 0,
        is_active: 1,
      },
      {
        id: 'dt-wajib',
        code: 'WAJIB',
        name: 'Simpanan Wajib',
        usage_mode: 'LOCKED_EQUITY',
        can_be_withdrawn: 0,
        is_active: 1,
      },
      {
        id: 'dt-belanja',
        code: 'BELANJA',
        name: 'Simpanan Belanja',
        usage_mode: 'POS_ONLY',
        can_be_withdrawn: 1,
        is_active: 1,
      },
      {
        id: 'dt-lebaran',
        code: 'LEBARAN',
        name: 'Simpanan Lebaran',
        usage_mode: 'CYCLE_ANNUAL',
        can_be_withdrawn: 1,
        is_active: 1,
      },
    ]),
  ];
  const memberDeposits: MemberDepositRow[] = [...(seed?.memberDeposits ?? [])];
  const loanTypes: LoanTypeRow[] = [
    ...(seed?.loanTypes ?? [
      { id: 'lt-reg', code: 'REGULER', name: 'Pinjaman Reguler' },
      { id: 'lt-khs', code: 'KHUSUS', name: 'Pinjaman Khusus' },
    ]),
  ];
  const loans: LoanRow[] = [...(seed?.loans ?? [])];
  const flexibleCredits: FlexibleCreditRow[] = [...(seed?.flexibleCredits ?? [])];
  const sales: SaleRow[] = [...(seed?.sales ?? [])];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const memberSettlements: MemberSettlementRow[] = [...(seed?.memberSettlements ?? [])];
  const syncVersions = new Map<string, number>([
    ['anggota', 1],
    ['member_deposits', 1],
    ['active_loans', 1],
    ['flexible_credits', 1],
  ]);
  const fiscalMonthlySummaries = [
    ...(seed?.fiscalMonthlySummaries ?? [
      { fiscal_year: 2026, period_month: 3, needs_recalc: 0, updated_at: '2026-03-01T00:00:00Z' },
      { fiscal_year: 2026, period_month: 4, needs_recalc: 0, updated_at: '2026-03-01T00:00:00Z' },
    ]),
  ];
  const dashboardMetrics = new Map<string, Record<string, unknown>>();

  const executedSql: RecordedStatement[] = [];
  const batchCalls: RecordedStatement[][] = [];

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM anggota WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return members.find((m) => m.id === id) ?? null;
    }

    // dashboardMetrics queries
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
    if (norm.includes('WHEN EXISTS ( SELECT 1 FROM deposit_types dep')) {
      return { cnt: 0 };
    }
    if (norm.includes('WITH deposit_tx_agg AS')) {
      return {
        savings_pokok_total: 0,
        savings_wajib_total: 0,
        savings_belanja_total: 0,
        savings_lebaran_total: 0,
      };
    }

    return null;
  };

  const executeAll = (
    sql: string,
    bindings: unknown[]
  ): { results: unknown[]; success: true } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('FROM member_deposits md JOIN deposit_types dt')) {
      const memberId = String(bindings[0] ?? '');
      const rows = memberDeposits
        .filter((md) => md.member_id === memberId)
        .map((md) => {
          const dt = depositTypes.find((t) => t.id === md.deposit_type_id);
          return {
            ...md,
            md_deposit_type_code: md.deposit_type_code,
            dt_code: dt?.code ?? md.deposit_type_code,
            deposit_type_name: dt?.name ?? md.deposit_type_code,
            dt_usage_mode: dt?.usage_mode ?? 'LOCKED_EQUITY',
            can_be_withdrawn: dt?.can_be_withdrawn ?? 0,
            dt_is_active: dt?.is_active ?? 1,
          };
        })
        .sort((a, b) => a.deposit_type_name.localeCompare(b.deposit_type_name));
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM loans l LEFT JOIN loan_types lt') &&
      norm.includes('WHERE l.member_id = ?')
    ) {
      const memberId = String(bindings[0] ?? '');
      const rows = loans
        .filter((l) => l.member_id === memberId)
        .map((l) => {
          const lt = loanTypes.find((t) => t.id === l.loan_type_id);
          return {
            ...l,
            lt_code: lt?.code ?? l.loan_type_code,
            loan_type_name: lt?.name ?? l.loan_type_code,
          };
        })
        .sort((a, b) => {
          const dA = a.disbursed_at || a.approved_at || a.transaction_date || a.created_at;
          const dB = b.disbursed_at || b.approved_at || b.transaction_date || b.created_at;
          if (dA !== dB) return dA.localeCompare(dB);
          return a.id.localeCompare(b.id);
        });
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM flexible_credits fc LEFT JOIN anggota a') &&
      norm.includes("WHERE fc.member_id = ? AND fc.status = 'ACTIVE'")
    ) {
      const memberId = String(bindings[0] ?? '');
      const rows = flexibleCredits
        .filter((fc) => fc.member_id === memberId && fc.status === 'ACTIVE')
        .map((fc) => {
          const m = members.find((mem) => mem.id === fc.member_id);
          return {
            ...fc,
            member_nrp: m?.nrp ?? null,
            member_nama: m?.nama ?? null,
            member_satker: m?.satker ?? null,
            member_tanggal_lahir: null,
          };
        })
        .sort((a, b) => {
          if (a.due_date !== b.due_date) return a.due_date.localeCompare(b.due_date);
          if (a.opened_date !== b.opened_date) return a.opened_date.localeCompare(b.opened_date);
          return a.id.localeCompare(b.id);
        });
      return { results: rows, success: true };
    }

    if (norm.includes('FROM sales WHERE member_id = ?')) {
      const memberId = String(bindings[0] ?? '');
      const rows = sales.filter(
        (s) => s.member_id === memberId && s.sale_status.toLowerCase() === 'completed'
      );
      return { results: rows, success: true };
    }

    if (
      norm.includes('FROM flexible_credits fc INNER JOIN anggota a') &&
      norm.includes("fc.credit_type = 'SISA_KLIRING'")
    ) {
      let idx = 0;
      let statusFilter: string | null = null;
      let memberIdFilter: string | null = null;
      if (norm.includes('fc.status = ?')) {
        statusFilter = String(bindings[idx++] ?? '').toUpperCase();
      }
      if (norm.includes('fc.member_id = ?')) {
        memberIdFilter = String(bindings[idx++] ?? '');
      }

      const rows = flexibleCredits
        .filter((fc) => fc.credit_type === 'SISA_KLIRING')
        .filter((fc) => (!statusFilter ? true : fc.status === statusFilter))
        .filter((fc) => (!memberIdFilter ? true : fc.member_id === memberIdFilter))
        .map((fc) => {
          const m = members.find((mem) => mem.id === fc.member_id);
          const ms = memberSettlements.find((s) => s.residual_credit_id === fc.id);
          return {
            credit_id: fc.id,
            member_id: fc.member_id,
            credit_type: fc.credit_type,
            opened_date: fc.opened_date,
            last_addition_date: fc.last_addition_date,
            due_date: fc.due_date,
            total_principal_accumulated: fc.total_principal_accumulated,
            total_paid: fc.total_paid,
            remaining_balance: fc.remaining_balance,
            addition_count: fc.addition_count,
            installment_count: fc.installment_count,
            credit_status: fc.status,
            closed_at: fc.closed_at,
            additions_json: fc.additions_json,
            installments_json: fc.installments_json,
            nrp: m?.nrp ?? null,
            nama: m?.nama ?? null,
            satker: m?.satker ?? null,
            member_status: m?.status ?? null,
            membership_status: m?.membership_status ?? null,
            tgl_keluar_anggota: m?.tgl_keluar_anggota ?? null,
            settlement_id: ms?.id ?? null,
            settlement_date: ms?.settlement_date ?? null,
            settlement_type: ms?.settlement_type ?? null,
            total_savings: ms?.total_savings ?? null,
            total_loans: ms?.total_loans ?? null,
            total_flexible_credits: ms?.total_flexible_credits ?? null,
            net_amount: ms?.net_amount ?? null,
            shu_eligible_year: ms?.shu_eligible_year ?? null,
            shu_status: ms?.shu_status ?? null,
            settlement_notes: ms?.notes ?? null,
          };
        })
        .sort((a, b) => {
          const rankA = a.credit_status === 'ACTIVE' ? 0 : 1;
          const rankB = b.credit_status === 'ACTIVE' ? 0 : 1;
          if (rankA !== rankB) return rankA - rankB;
          if (a.due_date !== b.due_date) return a.due_date.localeCompare(b.due_date);
          return String(a.nama ?? '').localeCompare(String(b.nama ?? ''));
        });

      return { results: rows, success: true };
    }

    if (norm.includes('FROM member_settlements ms LEFT JOIN anggota a')) {
      let idx = 0;
      let memberIdFilter: string | null = null;
      let settlementTypeFilter: string | null = null;
      let shuStatusFilter: string | null = null;

      if (norm.includes('ms.member_id = ?')) {
        memberIdFilter = String(bindings[idx++] ?? '');
      }
      if (norm.includes("UPPER(COALESCE(ms.settlement_type, '')) = ?")) {
        settlementTypeFilter = String(bindings[idx++] ?? '').toUpperCase();
      }
      if (norm.includes("UPPER(COALESCE(ms.shu_status, '')) = ?")) {
        shuStatusFilter = String(bindings[idx++] ?? '').toUpperCase();
      }

      const rows = memberSettlements
        .filter((ms) => (!memberIdFilter ? true : ms.member_id === memberIdFilter))
        .filter((ms) =>
          !settlementTypeFilter
            ? true
            : String(ms.settlement_type ?? '').toUpperCase() === settlementTypeFilter
        )
        .filter((ms) =>
          !shuStatusFilter
            ? true
            : String(ms.shu_status ?? '').toUpperCase() === shuStatusFilter
        )
        .map((ms) => {
          const m = members.find((mem) => mem.id === ms.member_id);
          const fc = ms.residual_credit_id
            ? flexibleCredits.find((c) => c.id === ms.residual_credit_id)
            : undefined;
          return {
            ...ms,
            member_nrp: m?.nrp ?? null,
            member_nama: m?.nama ?? null,
            member_satker: m?.satker ?? null,
            member_status: m?.status ?? null,
            member_membership_status: m?.membership_status ?? null,
            member_tgl_keluar_anggota: m?.tgl_keluar_anggota ?? null,
            residual_due_date: fc?.due_date ?? null,
            residual_remaining_balance: fc?.remaining_balance ?? null,
            residual_total_principal_accumulated: fc?.total_principal_accumulated ?? null,
            residual_total_paid: fc?.total_paid ?? null,
            residual_installment_count: fc?.installment_count ?? null,
            residual_status: fc?.status ?? null,
          };
        })
        .sort((a, b) => {
          if (a.settlement_date !== b.settlement_date) {
            return b.settlement_date.localeCompare(a.settlement_date);
          }
          return b.created_at.localeCompare(a.created_at);
        });

      return { results: rows, success: true };
    }

    // dashboardMetrics queries
    if (norm.includes('FROM loans l JOIN anggota a ON a.id = l.member_id')) {
      const activeSet = new Set(['active', 'approved', 'berjalan', 'disbursed']);
      const rows = loans
        .filter((l) => {
          const m = members.find((mem) => mem.id === l.member_id);
          return (
            activeSet.has(l.status.toLowerCase()) &&
            m?.status.toLowerCase() === 'aktif'
          );
        })
        .map((l) => {
          const m = members.find((mem) => mem.id === l.member_id);
          return {
            ...l,
            member_membership_status: m?.membership_status ?? 'ACTIVE',
            lt_code: l.loan_type_code,
          };
        });
      return { results: rows, success: true };
    }

    if (norm.includes('FROM loans WHERE LOWER(COALESCE(status')) {
      const paidSet = new Set(['completed', 'paid_off', 'paid']);
      const rows = loans.filter((l) => paidSet.has(l.status.toLowerCase()));
      return { results: rows, success: true };
    }

    return { results: [], success: true };
  };

  const executeRun = (
    sql: string,
    bindings: unknown[]
  ): { success: true; meta: { changes: number } } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith("UPDATE anggota SET status = 'nonaktif'")) {
      const nextStatus = String(bindings[0] ?? '');
      const tglKeluar = String(bindings[1] ?? '');
      const updatedAt = String(bindings[2] ?? '');
      const memberId = String(bindings[3] ?? '');
      const m = members.find(
        (mem) =>
          mem.id === memberId &&
          !['RESIGNED', 'RESIGNED_DEBT'].includes(mem.membership_status.toUpperCase())
      );
      if (!m) return { success: true, meta: { changes: 0 } };
      m.status = 'nonaktif';
      m.membership_status = nextStatus;
      m.tgl_keluar_anggota = tglKeluar;
      m.updated_at = updatedAt;
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE member_deposits SET')) {
      const id = String(bindings[11] ?? '');
      const row = memberDeposits.find((md) => md.id === id);
      if (!row) return { success: true, meta: { changes: 0 } };
      row.deposit_type_code = String(bindings[0] ?? row.deposit_type_code);
      row.balance = Number(bindings[1] ?? 0);
      row.total_in_all_time = Number(bindings[2] ?? 0);
      row.total_out_all_time = Number(bindings[3] ?? 0);
      row.last_paid_period = (bindings[4] as string | null) ?? null;
      row.custom_monthly_rate =
        bindings[5] === null || bindings[5] === undefined ? null : Number(bindings[5]);
      row.status = String(bindings[6] ?? 'CLOSED');
      row.is_terminated = Number(bindings[7] ?? 1);
      row.monthly_summary_json = String(bindings[8] ?? '{}');
      row.yearly_summary_json = String(bindings[9] ?? '{}');
      row.updated_at = String(bindings[10] ?? row.updated_at);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE loans SET')) {
      const loanId = String(bindings[18] ?? '');
      const prevUpdatedAt = (bindings[19] as string | null) ?? '';
      const row = loans.find(
        (l) => l.id === loanId && (l.updated_at ?? '') === (prevUpdatedAt ?? '')
      );
      if (!row) return { success: true, meta: { changes: 0 } };
      row.loan_type_code = (bindings[0] as string | null) ?? null;
      row.first_due_period = (bindings[1] as string | null) ?? null;
      row.monthly_installment = Number(bindings[2] ?? 0);
      row.last_installment_amount = Number(bindings[3] ?? 0);
      row.paid_terms_count = Number(bindings[4] ?? 0);
      row.paid_principal = Number(bindings[5] ?? 0);
      row.remaining_principal = Number(bindings[6] ?? 0);
      row.sisa_pinjaman = Number(bindings[7] ?? 0);
      row.monthly_target = Number(bindings[8] ?? 0);
      row.planned_installment_amount = Number(bindings[9] ?? 0);
      row.next_unpaid_period = (bindings[10] as string | null) ?? null;
      row.status = String(bindings[11] ?? 'paid');
      row.closed_at = (bindings[12] as string | null) ?? null;
      row.closed_reason = (bindings[13] as string | null) ?? null;
      row.payment_history_json = String(bindings[14] ?? '[]');
      row.monthly_summary_json = String(bindings[15] ?? '{}');
      row.yearly_summary_json = String(bindings[16] ?? '{}');
      row.updated_at = String(bindings[17] ?? row.updated_at);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE flexible_credits SET')) {
      const id = String(bindings[15] ?? '');
      const prevUpdatedAt = (bindings[16] as string | null) ?? '';
      const row = flexibleCredits.find(
        (fc) => fc.id === id && (fc.updated_at ?? '') === (prevUpdatedAt ?? '')
      );
      if (!row) return { success: true, meta: { changes: 0 } };
      row.opened_date = String(bindings[0] ?? row.opened_date);
      row.last_addition_date = String(bindings[1] ?? row.last_addition_date);
      row.due_date = String(bindings[2] ?? row.due_date);
      row.total_principal_accumulated = Number(bindings[3] ?? 0);
      row.total_paid = Number(bindings[4] ?? 0);
      row.remaining_balance = Number(bindings[5] ?? 0);
      row.addition_count = Number(bindings[6] ?? 0);
      row.installment_count = Number(bindings[7] ?? 0);
      row.status = String(bindings[8] ?? 'PAID') === 'PAID' ? 'PAID' : 'ACTIVE';
      row.closed_at = (bindings[9] as string | null) ?? null;
      row.additions_json = String(bindings[10] ?? '[]');
      row.installments_json = String(bindings[11] ?? '[]');
      row.monthly_summary_json = String(bindings[12] ?? '{}');
      row.yearly_summary_json = String(bindings[13] ?? '{}');
      row.updated_at = String(bindings[14] ?? row.updated_at);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO flexible_credits (')) {
      flexibleCredits.push({
        id: String(bindings[0]),
        member_id: String(bindings[1]),
        credit_type: String(bindings[2]),
        opened_date: String(bindings[3]),
        last_addition_date: String(bindings[4]),
        due_date: String(bindings[5]),
        total_principal_accumulated: Number(bindings[6] ?? 0),
        total_paid: Number(bindings[7] ?? 0),
        remaining_balance: Number(bindings[8] ?? 0),
        addition_count: Number(bindings[9] ?? 1),
        installment_count: Number(bindings[10] ?? 0),
        status: String(bindings[11]) === 'PAID' ? 'PAID' : 'ACTIVE',
        closed_at: (bindings[12] as string | null) ?? null,
        additions_json: String(bindings[13] ?? '[]'),
        installments_json: String(bindings[14] ?? '[]'),
        monthly_summary_json: String(bindings[15] ?? '{}'),
        yearly_summary_json: String(bindings[16] ?? '{}'),
        created_at: String(bindings[17]),
        updated_at: String(bindings[18]),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO cash_flow (')) {
      cashFlows.push({
        id: String(bindings[0]),
        direction: bindings[1] === 'out' ? 'out' : 'in',
        amount: Number(bindings[2] ?? 0),
        category: String(bindings[3] ?? ''),
        reference_id: (bindings[4] as string | null) ?? null,
        description: (bindings[5] as string | null) ?? null,
        transaction_date: String(bindings[6] ?? ''),
        created_by: (bindings[7] as string | null) ?? null,
        created_at: String(bindings[8] ?? ''),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO member_settlements (')) {
      memberSettlements.push({
        id: String(bindings[0]),
        member_id: String(bindings[1]),
        settlement_date: String(bindings[2]),
        settlement_type: String(bindings[3]),
        total_savings: Number(bindings[4] ?? 0),
        total_loans: Number(bindings[5] ?? 0),
        total_flexible_credits: Number(bindings[6] ?? 0),
        net_amount: Number(bindings[7] ?? 0),
        residual_credit_id: (bindings[8] as string | null) ?? null,
        shu_eligible_year: Number(bindings[9] ?? 0),
        shu_status: 'PENDING_RAT',
        shu_basis_savings_json: String(bindings[10] ?? '{}'),
        shu_basis_usaha_json: String(bindings[11] ?? '{}'),
        shu_closing_id: null,
        shu_distributed_amount: 0,
        shu_compensated_amount: 0,
        shu_payout_mode: null,
        payment_method: (bindings[12] as string | null) ?? null,
        notes: (bindings[13] as string | null) ?? null,
        processed_by: (bindings[14] as string | null) ?? null,
        created_at: String(bindings[15]),
        updated_at: String(bindings[16]),
      });
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('INSERT INTO sync_versions')) {
      const tableName = String(bindings[0] ?? '');
      syncVersions.set(tableName, (syncVersions.get(tableName) ?? 0) + 1);
      return { success: true, meta: { changes: 1 } };
    }

    if (norm.startsWith('UPDATE fiscal_monthly_summaries SET needs_recalc = 1')) {
      const updatedAt = String(bindings[0] ?? '');
      const y = Number(bindings[1] ?? 0);
      const m = Number(bindings[3] ?? 0);
      let changes = 0;
      for (const row of fiscalMonthlySummaries) {
        if (
          row.needs_recalc === 0 &&
          (row.fiscal_year > y || (row.fiscal_year === y && row.period_month >= m))
        ) {
          row.needs_recalc = 1;
          row.updated_at = updatedAt;
          changes += 1;
        }
      }
      return { success: true, meta: { changes } };
    }

    if (norm.startsWith('INSERT INTO dashboard_metrics (')) {
      dashboardMetrics.set(String(bindings[0] ?? 'default'), {
        id: bindings[0],
        today_date: bindings[1],
        active_loans_count: bindings[3],
        active_loans_balance: bindings[4],
        updated_at: bindings[18],
      });
      return { success: true, meta: { changes: 1 } };
    }

    return { success: true, meta: { changes: 0 } };
  };

  const makeStmt = (sql: string, bindings: unknown[] = []) => ({
    sql,
    bindings,
    bind: (...nextBindings: unknown[]) => makeStmt(sql, nextBindings),
    first: async <T = unknown>() => executeFirst(sql, bindings) as T | null,
    all: async <T = unknown>() =>
      executeAll(sql, bindings) as unknown as { results: T[]; success: boolean },
    run: async () => executeRun(sql, bindings),
    raw: async () => [],
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql, []),
    batch: async (stmts: Array<{ sql: string; bindings: unknown[] }>) => {
      batchCalls.push(stmts.map((s) => ({ sql: s.sql, bindings: s.bindings })));
      const results = [];
      for (const s of stmts) {
        results.push(executeRun(s.sql, s.bindings));
      }
      return results;
    },
    dump: async () => new ArrayBuffer(0),
    exec: async () => ({ count: 0, duration: 0 }),
  } as unknown as D1Database;

  return {
    db,
    members,
    memberDeposits,
    loans,
    flexibleCredits,
    sales,
    cashFlows,
    memberSettlements,
    syncVersions,
    fiscalMonthlySummaries,
    dashboardMetrics,
    executedSql,
    batchCalls,
  };
}

function makeContext(
  url: string,
  db: D1Database,
  options?: {
    method?: string;
    body?: unknown;
    user?: AuthUser | null;
  }
): Parameters<AppPagesFunction>[0] {
  const method = options?.method ?? 'GET';
  const reqInit: RequestInit = { method };
  if (options?.body !== undefined) {
    reqInit.body = JSON.stringify(options.body);
    reqInit.headers = { 'Content-Type': 'application/json' };
  }
  const request = new Request(url, reqInit);
  const user = options && 'user' in options ? options.user : makeAdminUser();
  return {
    request,
    env: { DB: db, JWT_SECRET: 'test-secret' },
    params: {},
    data: user ? { user } : {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response('ok'),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

function assertZeroLegacyWritesAndAuditLogs(
  executedSql: RecordedStatement[],
  options?: { allowDashboardLegacyRead?: boolean }
) {
  const forbiddenWriteRegex =
    /\b(INSERT|UPDATE|DELETE)\b[\s\S]*\b(audit_logs|member_clearance_logs|deposit_transactions|loan_schedules|loan_repayments|store_credit_installment_plans|store_credit_schedules|failed_debits|failed_debit_transactions)\b/i;

  for (const stmt of executedSql) {
    expect(stmt.sql).not.toMatch(/\baudit_logs\b/i);
    expect(stmt.sql).not.toMatch(/\bmember_clearance_logs\b/i);
    expect(stmt.sql).not.toMatch(/\bloan_schedules\b/i);
    expect(stmt.sql).not.toMatch(/\bloan_repayments\b/i);
    expect(stmt.sql).not.toMatch(forbiddenWriteRegex);
    if (!options?.allowDashboardLegacyRead) {
      expect(stmt.sql).not.toMatch(/\bdeposit_transactions\b/i);
    }
  }
}

describe('/api/settlements/* 3-Engine Integration', () => {
  it('GET /api/settlements/preview memvalidasi auth, member_id, dan 404 anggota tidak ada', async () => {
    const harness = createSettlementsMockDb();

    const unauthRes = await settlementsPreviewGet(
      makeContext('http://localhost/api/settlements/preview?member_id=m1', harness.db, {
        user: null,
      })
    );
    expect(unauthRes.status).toBe(401);

    const missingIdRes = await settlementsPreviewGet(
      makeContext('http://localhost/api/settlements/preview', harness.db)
    );
    expect(missingIdRes.status).toBe(400);

    const notFoundRes = await settlementsPreviewGet(
      makeContext('http://localhost/api/settlements/preview?member_id=missing', harness.db)
    );
    expect(notFoundRes.status).toBe(404);
  });

  it('GET /api/settlements/preview menghitung live 3-engine + SHU basis + waterfall tanpa tabel legacy', async () => {
    const harness = createSettlementsMockDb({
      members: [makeMember('m-prev', '10001', 'Budi Santoso')],
      memberDeposits: [
        {
          id: 'md-1',
          member_id: 'm-prev',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: 100_000,
          total_in_all_time: 100_000,
          total_out_all_time: 0,
          last_paid_period: '2023-01',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'md-2',
          member_id: 'm-prev',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 1_900_000,
          total_in_all_time: 1_900_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
        {
          id: 'md-3',
          member_id: 'm-prev',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 500_000,
          total_in_all_time: 500_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      loans: [
        makeLoan({
          id: 'loan-1',
          member_id: 'm-prev',
          loan_type_id: 'lt-reg',
          loan_type_code: 'REGULER',
          principal_amount: 5_000_000,
          amount: 5_000_000,
          markup_amount: 500_000,
          remaining_principal: 4_000_000,
          paid_principal: 1_000_000,
          payment_history_json: JSON.stringify([
            {
              date: '2026-02-15',
              period: '2026-02',
              amount: 1_000_000,
              kind: 'REGULAR',
              method: 'POTONG_GAJI',
            },
          ]),
        }),
      ],
      flexibleCredits: [
        makeFlexibleCredit({
          id: 'fc-bon',
          member_id: 'm-prev',
          credit_type: 'BON_TOKO',
          total_principal_accumulated: 600_000,
          remaining_balance: 600_000,
        }),
      ],
      sales: [
        {
          id: 'sale-1',
          member_id: 'm-prev',
          total_amount: 850_000,
          sale_status: 'completed',
          transaction_date: '2026-02-20',
          period_year: 2026,
          period_month: 2,
          created_at: '2026-02-20T09:00:00Z',
        },
      ],
    });

    const res = await settlementsPreviewGet(
      makeContext(
        'http://localhost/api/settlements/preview?member_id=m-prev&as_of_date=2026-03-15',
        harness.db
      )
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;

    expect(data.member_id).toBe('m-prev');
    expect(data.total_savings).toBe(2_500_000);
    expect(data.total_hak).toBe(2_500_000);
    expect(data.total_loans).toBe(4_000_000);
    expect(data.total_flexible_credits).toBe(600_000);
    expect(data.total_obligations).toBe(4_600_000);
    expect(data.total_kewajiban).toBe(4_600_000);
    expect(data.net_settlement).toBe(-2_100_000);
    expect(data.selisih).toBe(-2_100_000);
    expect(data.position).toBe('DEFICIT');

    expect(data.deposit_details).toHaveLength(3);
    expect(data.deposit_details[0]).toMatchObject({
      deposit_type_id: expect.any(String),
      deposit_code: expect.any(String),
      usage_mode: expect.any(String),
      deposit_name: expect.any(String),
      can_be_withdrawn: expect.any(Boolean),
      total_amount: expect.any(Number),
    });

    expect(data.loan_details).toHaveLength(1);
    expect(data.flexible_credit_details).toHaveLength(1);
    expect(data.shu_preview.shu_eligible_year).toBe(2026);
    expect(data.shu_preview.basis_savings).toMatchObject({
      pokok: 100_000,
      wajib: 1_900_000,
      belanja: 500_000,
      total: 2_500_000,
    });
    expect(data.shu_preview.basis_usaha).toEqual({
      ytd_shopping: 850_000,
      ytd_loan_margin: 100_000,
      ytd_loan_principal_paid: 900_000,
    });
    expect(data.waterfall_preview.total_residual).toBe(2_100_000);
    expect(data.waterfall_preview.allocations[0].credit_type).toBe('BON_TOKO');
    expect(data.waterfall_preview.allocations[0].allocated_offset).toBe(600_000);
    expect(data.waterfall_preview.allocations[1].residual_uncovered).toBe(2_100_000);

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql, {
      allowDashboardLegacyRead: false,
    });
  });

  it('POST /api/settlements/process Mode SURPLUS menutup 3 mesin atomik, mencatat 1 cash_flow out, membekukan SHU, dan membump 4 sync_versions', async () => {
    const harness = createSettlementsMockDb({
      members: [makeMember('m-surplus', '20001', 'Siti Aminah')],
      memberDeposits: [
        {
          id: 'md-s1',
          member_id: 'm-surplus',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: 1_000_000,
          total_in_all_time: 1_000_000,
          total_out_all_time: 0,
          last_paid_period: '2025-01',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'md-s2',
          member_id: 'm-surplus',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 9_000_000,
          total_in_all_time: 9_000_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      loans: [
        makeLoan({
          id: 'loan-s1',
          member_id: 'm-surplus',
          principal_amount: 3_000_000,
          remaining_principal: 3_000_000,
        }),
      ],
      flexibleCredits: [
        makeFlexibleCredit({
          id: 'fc-s1',
          member_id: 'm-surplus',
          credit_type: 'BON_TOKO',
          total_principal_accumulated: 1_000_000,
          remaining_balance: 1_000_000,
        }),
      ],
      sales: [
        {
          id: 'sale-s1',
          member_id: 'm-surplus',
          total_amount: 1_200_000,
          sale_status: 'completed',
          transaction_date: '2026-03-05',
          period_year: 2026,
          period_month: 3,
          created_at: '2026-03-05T10:00:00Z',
        },
      ],
    });

    // Non-admin rejected 403
    const forbiddenRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        user: makeOperatorUser(),
        body: { member_id: 'm-surplus', settlement_date: '2026-03-20' },
      })
    );
    expect(forbiddenRes.status).toBe(403);

    // INSTALLMENT on SURPLUS rejected 400
    const badModeRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-surplus',
          settlement_date: '2026-03-20',
          deficit_mode: 'INSTALLMENT',
          due_date: '2026-06-20',
        },
      })
    );
    expect(badModeRes.status).toBe(400);

    const res = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-surplus',
          settlement_date: '2026-03-20',
          payment_method: 'Transfer Bank',
          notes: 'Pengunduran diri normal',
        },
      })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;

    expect(data.success).toBe(true);
    expect(data.settlement_type).toBe('SURPLUS');
    expect(data.membership_status).toBe('RESIGNED');
    expect(data.residual_credit_id).toBeNull();
    expect(data.shu_frozen.shu_status).toBe('PENDING_RAT');
    expect(data.shu_frozen.shu_basis_savings).toMatchObject({
      pokok: 1_000_000,
      wajib: 9_000_000,
      total: 10_000_000,
    });
    expect(data.shu_frozen.shu_basis_usaha.ytd_shopping).toBe(1_200_000);

    expect(harness.batchCalls).toHaveLength(1);
    expect(harness.members[0].membership_status).toBe('RESIGNED');
    expect(harness.members[0].status).toBe('nonaktif');
    expect(harness.memberDeposits.every((d) => d.status === 'CLOSED' && d.balance === 0 && d.is_terminated === 1)).toBe(true);
    expect(harness.loans[0].status).toBe('paid');
    expect(harness.loans[0].remaining_principal).toBe(0);
    expect(harness.flexibleCredits[0].status).toBe('PAID');
    expect(harness.flexibleCredits[0].remaining_balance).toBe(0);

    expect(harness.cashFlows).toHaveLength(1);
    expect(harness.cashFlows[0]).toMatchObject({
      direction: 'out',
      amount: 6_000_000,
      category: 'KLIRING_ANGGOTA_KELUAR',
      transaction_date: '2026-03-20',
    });

    expect(harness.memberSettlements).toHaveLength(1);
    expect(harness.memberSettlements[0].settlement_type).toBe('SURPLUS');
    expect(harness.memberSettlements[0].net_amount).toBe(6_000_000);

    expect(harness.syncVersions.get('anggota')).toBe(2);
    expect(harness.syncVersions.get('member_deposits')).toBe(2);
    expect(harness.syncVersions.get('active_loans')).toBe(2);
    expect(harness.syncVersions.get('flexible_credits')).toBe(2);
    expect(harness.fiscalMonthlySummaries[0].needs_recalc).toBe(1);
    expect(harness.fiscalMonthlySummaries[1].needs_recalc).toBe(1);
    expect(harness.dashboardMetrics.size).toBe(1);

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql, {
      allowDashboardLegacyRead: true,
    });
  });

  it('POST /api/settlements/process Mode IMPAS menghasilkan 0 baris cash_flow dan status RESIGNED', async () => {
    const harness = createSettlementsMockDb({
      members: [makeMember('m-impas', '30001', 'Agus Salim')],
      memberDeposits: [
        {
          id: 'md-i1',
          member_id: 'm-impas',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 5_000_000,
          total_in_all_time: 5_000_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      loans: [
        makeLoan({
          id: 'loan-i1',
          member_id: 'm-impas',
          principal_amount: 5_000_000,
          remaining_principal: 5_000_000,
        }),
      ],
    });

    const res = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-impas',
          settlement_date: '2026-03-21',
          mode: 'instant_payoff',
        },
      })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;

    expect(data.settlement_type).toBe('IMPAS');
    expect(data.membership_status).toBe('RESIGNED');
    expect(data.cash_flow_recorded).toBe(false);
    expect(harness.cashFlows).toHaveLength(0);
    expect(harness.memberSettlements[0].net_amount).toBe(0);
    expect(harness.batchCalls).toHaveLength(1);

    // Duplicate clearance rejected 409
    const dupRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: { member_id: 'm-impas', settlement_date: '2026-03-22' },
      })
    );
    expect(dupRes.status).toBe(409);

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql, {
      allowDashboardLegacyRead: true,
    });
  });

  it('POST /api/settlements/process Mode DEFICIT_PAID mencatat 1 cash_flow in dan status RESIGNED', async () => {
    const harness = createSettlementsMockDb({
      members: [makeMember('m-defpaid', '40001', 'Rina Hartati')],
      memberDeposits: [
        {
          id: 'md-dp1',
          member_id: 'm-defpaid',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 2_000_000,
          total_in_all_time: 2_000_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      loans: [
        makeLoan({
          id: 'loan-dp1',
          member_id: 'm-defpaid',
          principal_amount: 7_000_000,
          remaining_principal: 7_000_000,
        }),
      ],
    });

    const res = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-defpaid',
          settlement_date: '2026-03-25',
          deficit_mode: 'PAY_NOW',
          payment_method: 'TUNAI',
        },
      })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;

    expect(data.settlement_type).toBe('DEFICIT_PAID');
    expect(data.membership_status).toBe('RESIGNED');
    expect(data.residual_credit_id).toBeNull();
    expect(harness.cashFlows).toHaveLength(1);
    expect(harness.cashFlows[0]).toMatchObject({
      direction: 'in',
      amount: 5_000_000,
      category: 'Pelunasan Defisit Kliring',
    });
    expect(harness.flexibleCredits.filter((c) => c.credit_type === 'SISA_KLIRING')).toHaveLength(0);

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql, {
      allowDashboardLegacyRead: true,
    });
  });

  it('POST /api/settlements/process Mode DEFICIT_INSTALLMENT memvalidasi due_date, menerapkan waterfall deterministik, membuat SISA_KLIRING, RESIGNED_DEBT, 0 cash_flow, dan tampil di ?view=residual_debts', async () => {
    const harness = createSettlementsMockDb({
      members: [makeMember('m-definst', '50001', 'Dedi Kurniawan', { satker: 'RESKRIM' })],
      memberDeposits: [
        {
          id: 'md-di1',
          member_id: 'm-definst',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: 500_000,
          total_in_all_time: 500_000,
          total_out_all_time: 0,
          last_paid_period: '2025-01',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'md-di2',
          member_id: 'm-definst',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 4_000_000,
          total_in_all_time: 4_000_000,
          total_out_all_time: 0,
          last_paid_period: '2026-03',
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: '{}',
          yearly_summary_json: '{}',
          updated_at: '2026-03-01T00:00:00Z',
        },
      ],
      flexibleCredits: [
        makeFlexibleCredit({
          id: 'fc-bayar',
          member_id: 'm-definst',
          credit_type: 'BAYAR_SENDIRI',
          total_principal_accumulated: 1_000_000,
          remaining_balance: 1_000_000,
        }),
        makeFlexibleCredit({
          id: 'fc-bon',
          member_id: 'm-definst',
          credit_type: 'BON_TOKO',
          total_principal_accumulated: 2_000_000,
          remaining_balance: 2_000_000,
        }),
        makeFlexibleCredit({
          id: 'fc-talangan',
          member_id: 'm-definst',
          credit_type: 'DANA_TALANGAN',
          total_principal_accumulated: 1_500_000,
          remaining_balance: 1_500_000,
        }),
      ],
      loans: [
        makeLoan({
          id: 'loan-reg',
          member_id: 'm-definst',
          loan_type_id: 'lt-reg',
          loan_type_code: 'REGULER',
          principal_amount: 3_000_000,
          remaining_principal: 3_000_000,
        }),
        makeLoan({
          id: 'loan-khs',
          member_id: 'm-definst',
          loan_type_id: 'lt-khs',
          loan_type_code: 'KHUSUS',
          principal_amount: 2_500_000,
          remaining_principal: 2_500_000,
        }),
      ],
    });

    // Missing due_date -> 400 DUE_DATE_REQUIRED
    const missingDueRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-definst',
          settlement_date: '2026-03-25',
          deficit_mode: 'INSTALLMENT',
        },
      })
    );
    expect(missingDueRes.status).toBe(400);
    const missingDueJson = (await missingDueRes.json()) as { code?: string };
    expect(missingDueJson.code).toBe('DUE_DATE_REQUIRED');

    // Invalid calendar due_date -> 400 DUE_DATE_REQUIRED
    const badDueRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-definst',
          settlement_date: '2026-03-25',
          mode: 'debtor_transition',
          due_date: '2026-02-30',
        },
      })
    );
    expect(badDueRes.status).toBe(400);

    // Execute DEFICIT_INSTALLMENT via backward-compat mode: 'debtor_transition'
    const res = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-definst',
          settlement_date: '2026-03-25',
          mode: 'debtor_transition',
          due_date: '2026-06-30',
          notes: 'Cicilan sisa 3 bulan',
        },
      })
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;

    expect(data.settlement_type).toBe('DEFICIT_INSTALLMENT');
    expect(data.membership_status).toBe('RESIGNED_DEBT');
    expect(data.residual_credit_id).toBeTruthy();
    expect(data.cash_flow_recorded).toBe(false);
    expect(harness.cashFlows).toHaveLength(0);
    expect(harness.batchCalls).toHaveLength(1);

    // Deterministic waterfall order check: BON_TOKO -> DANA_TALANGAN -> BAYAR_SENDIRI -> KHUSUS -> REGULER
    const allocs = data.waterfall.allocations as Array<Record<string, any>>;
    expect(allocs.map((a) => a.credit_type || a.loan_type_code)).toEqual([
      'BON_TOKO',
      'DANA_TALANGAN',
      'BAYAR_SENDIRI',
      'KHUSUS',
      'REGULER',
    ]);
    expect(allocs[0].allocated_offset).toBe(2_000_000);
    expect(allocs[1].allocated_offset).toBe(1_500_000);
    expect(allocs[2].allocated_offset).toBe(1_000_000);
    expect(allocs[3].residual_uncovered).toBe(2_500_000);
    expect(allocs[4].residual_uncovered).toBe(3_000_000);
    expect(data.waterfall.total_residual).toBe(5_500_000);

    const sisaRow = harness.flexibleCredits.find(
      (c) => c.id === data.residual_credit_id
    );
    expect(sisaRow).toBeDefined();
    expect(sisaRow?.credit_type).toBe('SISA_KLIRING');
    expect(sisaRow?.status).toBe('ACTIVE');
    expect(sisaRow?.due_date).toBe('2026-06-30');
    expect(sisaRow?.total_principal_accumulated).toBe(5_500_000);
    expect(sisaRow?.remaining_balance).toBe(5_500_000);

    // Duplicate clearance on RESIGNED_DEBT member rejected 409
    const dupRes = await settlementsProcessPost(
      makeContext('http://localhost/api/settlements/process', harness.db, {
        method: 'POST',
        body: {
          member_id: 'm-definst',
          settlement_date: '2026-03-26',
          deficit_mode: 'PAY_NOW',
        },
      })
    );
    expect(dupRes.status).toBe(409);

    // GET /api/settlements?view=residual_debts (default ACTIVE, not yet overdue at 2026-04-01, overdue at 2026-07-05)
    const residualRes = await settlementsIndexGet(
      makeContext(
        'http://localhost/api/settlements?view=residual_debts&as_of_date=2026-07-05',
        harness.db
      )
    );
    expect(residualRes.status).toBe(200);
    const residualJson = (await residualRes.json()) as Record<string, any>;
    expect(residualJson.summary).toEqual({
      count: 1,
      total_remaining: 5_500_000,
      overdue_count: 1,
    });
    expect(residualJson.residual_debts).toHaveLength(1);
    expect(residualJson.residual_debts[0]).toMatchObject({
      credit_id: data.residual_credit_id,
      member_id: 'm-definst',
      nrp: '50001',
      nama: 'Dedi Kurniawan',
      satker: 'RESKRIM',
      due_date: '2026-06-30',
      is_overdue: true,
      remaining_balance: 5_500_000,
      total_principal_accumulated: 5_500_000,
      total_paid: 0,
      installment_count: 0,
      settlement_id: data.settlement.id,
      settlement_date: '2026-03-25',
      shu_status: 'PENDING_RAT',
      surat_lunas_unlocked: false,
    });
    expect(typeof residualJson.residual_debts[0].installments_json).toBe('string');
    expect(typeof residualJson.residual_debts[0].additions_json).toBe('string');
    expect(residualJson.residual_debts[0].waterfall_notes).toContain('Sisa Kliring');

    // Default GET /api/settlements history with filters & backward-compat keys
    const historyRes = await settlementsIndexGet(
      makeContext(
        'http://localhost/api/settlements?member_id=m-definst&settlement_type=DEFICIT_INSTALLMENT&shu_status=PENDING_RAT',
        harness.db
      )
    );
    expect(historyRes.status).toBe(200);
    const historyJson = (await historyRes.json()) as Record<string, any>;
    expect(historyJson.settlements).toHaveLength(1);
    expect(historyJson.logs).toHaveLength(1);
    expect(historyJson.settlements[0]).toMatchObject({
      id: data.settlement.id,
      member_id: 'm-definst',
      settlement_type: 'DEFICIT_INSTALLMENT',
      shu_status: 'PENDING_RAT',
      surat_lunas_unlocked: false,
    });
    expect(historyJson.settlements[0].shu_basis_savings).toMatchObject({
      pokok: 500_000,
      wajib: 4_000_000,
      total: 4_500_000,
    });

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql, {
      allowDashboardLegacyRead: true,
    });
  });

  it('GET /api/settlements memfilter status=PAID dan status=ALL pada ?view=residual_debts serta surat_lunas_unlocked=true untuk RESIGNED', async () => {
    const harness = createSettlementsMockDb({
      members: [
        makeMember('m-paid', '60001', 'Hendra Wijaya', {
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          tgl_keluar_anggota: '2026-03-10',
        }),
      ],
      flexibleCredits: [
        makeFlexibleCredit({
          id: 'fc-sisa-paid',
          member_id: 'm-paid',
          credit_type: 'SISA_KLIRING',
          opened_date: '2026-03-10',
          due_date: '2026-05-10',
          total_principal_accumulated: 2_000_000,
          total_paid: 2_000_000,
          remaining_balance: 0,
          installment_count: 1,
          status: 'PAID',
          closed_at: '2026-04-01',
        }),
      ],
      memberSettlements: [
        {
          id: 'ms-paid',
          member_id: 'm-paid',
          settlement_date: '2026-03-10',
          settlement_type: 'DEFICIT_INSTALLMENT',
          total_savings: 1_000_000,
          total_loans: 3_000_000,
          total_flexible_credits: 0,
          net_amount: -2_000_000,
          residual_credit_id: 'fc-sisa-paid',
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({ total: 1_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 0 }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          payment_method: 'KONVERSI_SISA_KLIRING',
          notes: JSON.stringify({ settlement_ref: 'KLR-20260310-TEST', admin_notes: 'Lunas bertahap' }),
          processed_by: 'admin-1',
          created_at: '2026-03-10T09:00:00Z',
          updated_at: '2026-03-10T09:00:00Z',
        },
      ],
    });

    const activeRes = await settlementsIndexGet(
      makeContext('http://localhost/api/settlements?view=residual_debts&status=ACTIVE', harness.db)
    );
    expect(((await activeRes.json()) as { residual_debts: unknown[] }).residual_debts).toHaveLength(0);

    const paidRes = await settlementsIndexGet(
      makeContext('http://localhost/api/settlements?view=residual_debts&status=PAID', harness.db)
    );
    const paidJson = (await paidRes.json()) as Record<string, any>;
    expect(paidJson.residual_debts).toHaveLength(1);
    expect(paidJson.residual_debts[0].is_overdue).toBe(false);
    expect(paidJson.residual_debts[0].surat_lunas_unlocked).toBe(true);
    expect(paidJson.summary).toEqual({
      count: 1,
      total_remaining: 0,
      overdue_count: 0,
    });

    const historyRes = await settlementsIndexGet(
      makeContext('http://localhost/api/settlements', harness.db)
    );
    const historyJson = (await historyRes.json()) as Record<string, any>;
    expect(historyJson.settlements[0].surat_lunas_unlocked).toBe(true);
    expect(historyJson.settlements[0].residual_credit).toMatchObject({
      id: 'fc-sisa-paid',
      remaining_balance: 0,
      status: 'PAID',
    });

    assertZeroLegacyWritesAndAuditLogs(harness.executedSql);
  });
});
