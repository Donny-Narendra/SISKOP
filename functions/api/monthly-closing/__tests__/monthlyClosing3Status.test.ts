import { describe, expect, it } from 'vitest';
import {
  applyDepositClearanceCloseout,
  applyDepositIn,
  createDepositEngineState,
} from '../../../../src/shared/engines/depositSummaryEngine';
import {
  applyFlexibleCreditInstallment,
  createFlexibleCreditCycle,
} from '../../../../src/shared/engines/flexibleCreditEngine';
import {
  applyFifoLoanPayment,
  applyTopUpOrClearanceSettlement,
  createLoanEngineState,
} from '../../../../src/shared/engines/loanScheduleEngine';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import { onRequestGet as monthlyClosingIndexGet } from '../index';
import { calculateMonthlySnapshotD1, onRequestGet as monthlyClosingPreviewGet } from '../preview';
import { onRequestPost as monthlyClosingSavePost } from '../save';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
}

interface MockMemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  nomor_referensi: string | null;
  status: 'aktif' | 'nonaktif';
  membership_status: 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';
  tgl_keluar_anggota: string | null;
  updated_at: string | null;
}

interface MockMemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string | null;
  balance: number;
  monthly_summary_json: string;
  yearly_summary_json: string;
  status: 'ACTIVE' | 'CLOSED';
  is_terminated: number;
  created_at: string;
}

interface MockLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  loan_type_code: string | null;
  amount: number;
  principal_amount: number;
  sisa_pinjaman: number | null;
  status: string;
  disbursed_at: string | null;
  start_date: string | null;
  approved_at: string | null;
  transaction_date: string | null;
  created_at: string;
  cost_price: number;
  markup_amount: number;
  notes: string | null;
  remaining_principal: number;
  paid_principal: number;
  closed_at: string | null;
  closed_reason: string | null;
  payment_history_json: string;
  monthly_summary_json: string;
  yearly_summary_json: string;
}

interface MockFlexibleCreditRow {
  id: string;
  member_id: string;
  credit_type: 'BON_TOKO' | 'DANA_TALANGAN' | 'BAYAR_SENDIRI' | 'SISA_KLIRING';
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  status: 'ACTIVE' | 'PAID';
  additions_json: string;
  installments_json: string;
  opened_date: string;
  closed_at: string | null;
}

interface MockSettlementRow {
  id: string;
  member_id: string;
  settlement_date: string;
  settlement_type: string;
  residual_credit_id: string | null;
}

interface MockCashFlowRow {
  id: string;
  transaction_date: string | null;
  created_at: string;
  description: string | null;
  category: string;
  direction: 'in' | 'out';
  amount: number;
  reference_id: string | null;
}

interface MockDataset {
  members: MockMemberRow[];
  depositTypes: Array<{ id: string; code: string; name: string }>;
  memberDeposits: MockMemberDepositRow[];
  loanTypes: Array<{ id: string; code: string; name: string }>;
  loans: MockLoanRow[];
  flexibleCredits: MockFlexibleCreditRow[];
  memberSettlements: MockSettlementRow[];
  cashFlow: MockCashFlowRow[];
  fiscalYearClosings: Array<{
    id: string;
    fiscal_year: number;
    closing_date: string;
    shu_accrued_payable: number;
    status: string;
  }>;
  monthlyClosings: Array<Record<string, unknown>>;
  monthlyMemberSummaries: Array<Record<string, unknown>>;
  fiscalMonthlySummaries: Array<{ fiscal_year: number; period_month: number; needs_recalc: number }>;
}

const VALID_MMS_STATUSES = new Set(['ACTIVE', 'RESIGNED', 'RESIGNED_DEBT']);
const VALID_MEMBER_STATUSES = new Set([
  'ACTIVE',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'RESIGNED_DEBT',
  'RESIGNED',
  'BLOCKED',
]);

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

function createMonthlyClosingTestDb(seed?: Partial<MockDataset>) {
  const data: MockDataset = {
    members: [],
    depositTypes: [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok' },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib' },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja' },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran' },
    ],
    memberDeposits: [],
    loanTypes: [{ id: 'lt-reg', code: 'REGULER', name: 'Reguler' }],
    loans: [],
    flexibleCredits: [],
    memberSettlements: [],
    cashFlow: [],
    fiscalYearClosings: [],
    monthlyClosings: [],
    monthlyMemberSummaries: [],
    fiscalMonthlySummaries: [],
    ...seed,
  };

  const auditLogTouches: RecordedQuery[] = [];
  const legacyWriteTouches: RecordedQuery[] = [];

  const trackTouch = (sql: string, bindings: unknown[]) => {
    const upper = sql.toUpperCase();
    if (upper.includes('AUDIT_LOGS')) {
      auditLogTouches.push({ sql, bindings: [...bindings] });
    }
    if (
      /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:DEPOSIT_TRANSACTIONS|LOAN_REPAYMENTS|LOAN_SCHEDULES|LOAN_INSTALLMENTS|STORE_CREDIT_INSTALLMENT_PLANS|STORE_CREDIT_SCHEDULES|STORE_CREDIT_PAYMENTS|FAILED_DEBITS|FAILED_DEBIT_TRANSACTIONS)\b/.test(
        upper
      )
    ) {
      legacyWriteTouches.push({ sql, bindings: [...bindings] });
    }
  };

  const resolveFirst = (sql: string, bindings: unknown[]): unknown => {
    const norm = sql.replace(/\s+/g, ' ').trim();
    if (
      norm.includes('FROM monthly_closings') &&
      norm.includes('WHERE fiscal_year = ? AND period_month = ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return (
        data.monthlyClosings.find(
          (r) => Number(r.fiscal_year) === fy && Number(r.period_month) === pm
        ) ?? null
      );
    }
    if (norm.includes('FROM purchases') && norm.includes('SUM(total_amount)')) {
      return { unpaid_debt: 0 };
    }
    return null;
  };

  const resolveAll = (sql: string, bindings: unknown[]): unknown[] => {
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.includes('SELECT period_month FROM monthly_closings WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      return data.monthlyClosings
        .filter((r) => Number(r.fiscal_year) === fy)
        .map((r) => ({ period_month: Number(r.period_month) }));
    }

    if (norm.includes('FROM monthly_closings WHERE fiscal_year = ? ORDER BY period_month ASC')) {
      const fy = Number(bindings[0]);
      return data.monthlyClosings
        .filter((r) => Number(r.fiscal_year) === fy)
        .sort((a, b) => Number(a.period_month) - Number(b.period_month));
    }

    if (
      norm.includes('SELECT period_month, minutes_number') &&
      norm.includes('FROM monthly_closings') &&
      norm.includes('period_month > ?')
    ) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return data.monthlyClosings
        .filter((r) => Number(r.fiscal_year) === fy && Number(r.period_month) > pm)
        .sort((a, b) => Number(a.period_month) - Number(b.period_month));
    }

    if (norm.includes('SELECT member_id FROM monthly_member_summaries')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return data.monthlyMemberSummaries
        .filter((r) => Number(r.fiscal_year) === fy && Number(r.period_month) === pm)
        .map((r) => ({ member_id: String(r.member_id) }));
    }

    if (norm.includes('FROM monthly_member_summaries mms')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return data.monthlyMemberSummaries
        .filter((r) => Number(r.fiscal_year) === fy && Number(r.period_month) === pm)
        .map((r) => {
          const mem = data.members.find((m) => m.id === String(r.member_id));
          return {
            ...r,
            satker: mem?.satker ?? null,
            nomor_referensi: mem?.nomor_referensi ?? null,
          };
        });
    }

    if (norm.includes('FROM cash_flow')) {
      if (norm.includes('PEMBAYARAN_TITIPAN_SHU')) {
        const end = String(bindings[0]);
        return data.cashFlow
          .map((r) => ({
            ...r,
            eff_date: r.transaction_date || r.created_at.slice(0, 10),
          }))
          .filter(
            (r) =>
              r.direction.toLowerCase() === 'out' &&
              r.category.trim().toUpperCase().replace(/[\s-]+/g, '_') ===
                'PEMBAYARAN_TITIPAN_SHU' &&
              r.eff_date <= end
          );
      }
      if (norm.includes("KLIRING_ANGGOTA_KELUAR")) {
        return data.cashFlow.filter(
          (r) => r.category.trim().toUpperCase().replace(/\s+/g, '_') === 'KLIRING_ANGGOTA_KELUAR'
        );
      }
      if (norm.includes('BETWEEN ? AND ?') || (norm.includes('transaction_date >= ?') && norm.includes('transaction_date <= ?'))) {
        const start = String(bindings[0]);
        const end = String(bindings[1]);
        return data.cashFlow.filter((r) => {
          const d = r.transaction_date || r.created_at.slice(0, 10);
          return d >= start && d <= end;
        });
      }
      if (norm.includes('<= ?')) {
        const end = String(bindings[0]);
        return data.cashFlow.filter((r) => {
          const d = r.transaction_date || r.created_at.slice(0, 10);
          return d <= end;
        });
      }
      return data.cashFlow;
    }

    if (norm.includes('FROM anggota')) {
      for (const m of data.members) {
        if (!VALID_MEMBER_STATUSES.has(m.membership_status)) {
          throw new Error(`CHECK constraint failed: anggota.membership_status (${m.membership_status})`);
        }
      }
      return data.members;
    }

    if (norm.includes('FROM member_settlements')) {
      return data.memberSettlements;
    }

    if (norm.includes('FROM deposit_types')) {
      return data.depositTypes;
    }

    if (norm.includes('FROM member_deposits')) {
      return data.memberDeposits;
    }

    if (norm.includes('FROM loan_types')) {
      return data.loanTypes;
    }

    if (norm.includes('FROM loans')) {
      return data.loans;
    }

    if (norm.includes('FROM flexible_credits')) {
      return data.flexibleCredits;
    }

    if (norm.includes('FROM fiscal_year_closings')) {
      return data.fiscalYearClosings.filter((f) => f.status.toUpperCase() === 'CLOSED');
    }

    return [];
  };

  const applyWrite = (sql: string, bindings: unknown[]) => {
    trackTouch(sql, bindings);
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('INSERT INTO monthly_closings')) {
      const row: Record<string, unknown> = {
        id: bindings[0],
        fiscal_year: Number(bindings[1]),
        period_month: Number(bindings[2]),
        cutoff_date: bindings[3],
        opening_cash_balance: Number(bindings[4]),
        monthly_cash_in: Number(bindings[5]),
        monthly_cash_out: Number(bindings[6]),
        closing_cash_balance: Number(bindings[7]),
        total_savings_balance: Number(bindings[8]),
        savings_pokok: Number(bindings[9]),
        savings_wajib: Number(bindings[10]),
        savings_belanja: Number(bindings[11]),
        savings_lebaran: Number(bindings[12]),
        active_loan_count: Number(bindings[13]),
        total_loan_receivable: Number(bindings[14]),
        total_store_credit_receivable: Number(bindings[15]),
        total_failed_debit_receivable: Number(bindings[16]),
        inventory_valuation: Number(bindings[17]),
        unpaid_supplier_debt: Number(bindings[18]),
        shu_accrued_payable: Number(bindings[19]),
        total_assets: Number(bindings[20]),
        total_liabilities: Number(bindings[21]),
        initial_capital_and_reserves: Number(bindings[22]),
        total_equity: Number(bindings[23]),
        total_passiva: Number(bindings[24]),
        monthly_revenue: Number(bindings[25]),
        monthly_cogs: Number(bindings[26]),
        monthly_financing_margin: Number(bindings[27]),
        monthly_opname_impact: Number(bindings[28]),
        monthly_opex: Number(bindings[29]),
        monthly_net_shu: Number(bindings[30]),
        ytd_revenue: Number(bindings[31]),
        ytd_cogs: Number(bindings[32]),
        ytd_financing_margin: Number(bindings[33]),
        ytd_opname_impact: Number(bindings[34]),
        ytd_opex: Number(bindings[35]),
        ytd_net_shu: Number(bindings[36]),
        minutes_number: bindings[37],
        meeting_date: bindings[38],
        attendees: bindings[39],
        evaluation_notes: bindings[40],
        approved_by: bindings[41],
        approved_at: bindings[42],
        updated_at: bindings[43],
      };

      const existingIdx = data.monthlyClosings.findIndex(
        (r) =>
          Number(r.fiscal_year) === Number(row.fiscal_year) &&
          Number(r.period_month) === Number(row.period_month)
      );
      if (existingIdx >= 0) {
        row.id = data.monthlyClosings[existingIdx]!.id;
        data.monthlyClosings[existingIdx] = row;
      } else {
        data.monthlyClosings.push(row);
      }
      return { changes: 1 };
    }

    if (norm.startsWith('DELETE FROM monthly_member_summaries')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      if (bindings.length >= 3) {
        const mId = String(bindings[2]);
        const before = data.monthlyMemberSummaries.length;
        data.monthlyMemberSummaries = data.monthlyMemberSummaries.filter(
          (r) =>
            !(
              Number(r.fiscal_year) === fy &&
              Number(r.period_month) === pm &&
              String(r.member_id) === mId
            )
        );
        return { changes: before - data.monthlyMemberSummaries.length };
      }
      const before = data.monthlyMemberSummaries.length;
      data.monthlyMemberSummaries = data.monthlyMemberSummaries.filter(
        (r) => !(Number(r.fiscal_year) === fy && Number(r.period_month) === pm)
      );
      return { changes: before - data.monthlyMemberSummaries.length };
    }

    if (norm.startsWith('INSERT INTO monthly_member_summaries')) {
      const memberStatus = String(bindings[7] || '');
      if (!VALID_MMS_STATUSES.has(memberStatus)) {
        throw new Error(`CHECK constraint failed: monthly_member_summaries.member_status (${memberStatus})`);
      }

      const row: Record<string, unknown> = {
        id: bindings[0],
        monthly_closing_id: bindings[1],
        fiscal_year: Number(bindings[2]),
        period_month: Number(bindings[3]),
        member_id: String(bindings[4]),
        member_nrp: String(bindings[5]),
        member_name: String(bindings[6]),
        member_status: memberStatus,
        member_status_snapshot: String(bindings[8]),
        opening_pokok: Number(bindings[9]),
        in_pokok: Number(bindings[10]),
        out_pokok: Number(bindings[11]),
        closing_pokok: Number(bindings[12]),
        opening_wajib: Number(bindings[13]),
        in_wajib: Number(bindings[14]),
        out_wajib: Number(bindings[15]),
        closing_wajib: Number(bindings[16]),
        opening_belanja: Number(bindings[17]),
        in_belanja: Number(bindings[18]),
        out_belanja: Number(bindings[19]),
        closing_belanja: Number(bindings[20]),
        opening_lebaran: Number(bindings[21]),
        in_lebaran: Number(bindings[22]),
        out_lebaran: Number(bindings[23]),
        closing_lebaran: Number(bindings[24]),
        closing_savings_total: Number(bindings[25]),
        opening_loan: Number(bindings[26]),
        new_loan: Number(bindings[27]),
        paid_loan: Number(bindings[28]),
        closing_loan: Number(bindings[29]),
        opening_store_credit: Number(bindings[30]),
        new_store_credit: Number(bindings[31]),
        paid_store_credit: Number(bindings[32]),
        closing_store_credit: Number(bindings[33]),
        opening_failed_debit: Number(bindings[34]),
        new_failed_debit: Number(bindings[35]),
        paid_failed_debit: Number(bindings[36]),
        closing_failed_debit: Number(bindings[37]),
        closing_sisa_kliring: Number(bindings[38]),
        monthly_shopping: Number(bindings[39]),
        ytd_shopping: Number(bindings[40]),
        monthly_loan_margin: Number(bindings[41]),
        ytd_loan_margin: Number(bindings[42]),
        created_at: bindings[43],
        updated_at: bindings[44],
      };

      const existingIdx = data.monthlyMemberSummaries.findIndex(
        (r) =>
          Number(r.fiscal_year) === Number(row.fiscal_year) &&
          Number(r.period_month) === Number(row.period_month) &&
          String(r.member_id) === String(row.member_id)
      );
      if (existingIdx >= 0) {
        row.id = data.monthlyMemberSummaries[existingIdx]!.id;
        row.created_at = data.monthlyMemberSummaries[existingIdx]!.created_at;
        data.monthlyMemberSummaries[existingIdx] = row;
      } else {
        data.monthlyMemberSummaries.push(row);
      }
      return { changes: 1 };
    }

    if (norm.includes('fiscal_monthly_summaries')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      const found = data.fiscalMonthlySummaries.find(
        (r) => r.fiscal_year === fy && r.period_month === pm
      );
      if (found) found.needs_recalc = 1;
      else data.fiscalMonthlySummaries.push({ fiscal_year: fy, period_month: pm, needs_recalc: 1 });
      return { changes: 1 };
    }

    return { changes: 0 };
  };

  const makeStmt = (sql: string, bindings: unknown[] = []) => {
    const stmt = {
      sql,
      bindings,
      bind: (...args: unknown[]) => makeStmt(sql, args),
      first: async () => {
        trackTouch(sql, bindings);
        return resolveFirst(sql, bindings);
      },
      all: async () => {
        trackTouch(sql, bindings);
        return { results: resolveAll(sql, bindings), success: true };
      },
      run: async () => {
        const meta = applyWrite(sql, bindings);
        return { success: true, meta };
      },
    };
    return stmt;
  };

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: Array<ReturnType<typeof makeStmt>>) => {
      const results = [];
      for (const s of stmts) {
        const meta = applyWrite(s.sql, s.bindings);
        results.push({ success: true, meta });
      }
      return results;
    },
  } as unknown as D1Database;

  return { db, data, auditLogTouches, legacyWriteTouches };
}

function makeContext(db: D1Database, request: Request, user: AuthUser = makeAdminUser()) {
  return {
    request,
    env: { DB: db },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response('ok'),
    data: { user },
  } as unknown as Parameters<AppPagesFunction>[0];
}

describe('Monthly Closing 3-Status Lifecycle (M, M+1, M+2, M+3) & 3-Engine Integration', () => {
  it('handles Deficit B clearance (RESIGNED_DEBT) in M, partial SISA_KLIRING in M+1, payoff -> RESIGNED in M+2, and auto-drop in M+3 with Aktiva = Passiva diff Rp 0', async () => {
    // Active member (mem-active) deposits & loan
    let activeWajib = createDepositEngineState({
      id: 'dep-active-wajib',
      member_id: 'mem-active',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    activeWajib = applyDepositIn(activeWajib, {
      amount: 2_000_000,
      periodKey: '2026-02',
      ref: 'SET-202602-ACT',
    });

    let activeLoan = createLoanEngineState({
      id: 'loan-active-1',
      member_id: 'mem-active',
      loan_type_code: 'REGULER',
      principal_amount: 1_200_000,
      tenor_months: 6,
      approval_date: '2026-01-10',
      first_due_period: '2026-02',
    });
    activeLoan = applyFifoLoanPayment(activeLoan, {
      paymentDate: '2026-02-20',
      accountingPeriod: '2026-02',
      ref: 'ANG-202602-ACT',
    }).nextState;

    // Exiting member (mem-debt): 1,000,000 savings vs 2,500,000 obligations (2,000,000 loan + 500,000 bon) => 1,500,000 SISA_KLIRING
    let debtPokok = createDepositEngineState({
      id: 'dep-debt-pokok',
      member_id: 'mem-debt',
      deposit_type_code: 'POKOK',
      usage_mode: 'TIDAK_DITARIK',
    });
    debtPokok = applyDepositIn(debtPokok, {
      amount: 500_000,
      periodKey: '2026-02',
      ref: 'SET-202602-PK',
    });

    let debtWajib = createDepositEngineState({
      id: 'dep-debt-wajib',
      member_id: 'mem-debt',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    debtWajib = applyDepositIn(debtWajib, {
      amount: 500_000,
      periodKey: '2026-02',
      ref: 'SET-202602-WJ',
    });

    let debtLoan = createLoanEngineState({
      id: 'loan-debt-1',
      member_id: 'mem-debt',
      loan_type_code: 'REGULER',
      principal_amount: 3_000_000,
      tenor_months: 3,
      approval_date: '2026-01-10',
      first_due_period: '2026-02',
    });
    debtLoan = applyFifoLoanPayment(debtLoan, {
      paymentDate: '2026-02-20',
      accountingPeriod: '2026-02',
      ref: 'ANG-202602-DEB',
    }).nextState;

    const debtBon = createFlexibleCreditCycle({
      id: 'fc-debt-bon',
      member_id: 'mem-debt',
      credit_type: 'BON_TOKO',
      opened_date: '2026-02-05',
      due_date: '2026-03-05',
      initial_amount: 500_000,
      ref: 'POS-202602-DEB',
    });

    const { db, data, auditLogTouches, legacyWriteTouches } = createMonthlyClosingTestDb({
      members: [
        {
          id: 'mem-active',
          nrp: '001',
          nama: 'Budi Aktif',
          satker: 'POLRES',
          nomor_referensi: 'REF-001',
          status: 'aktif',
          membership_status: 'ACTIVE',
          tgl_keluar_anggota: null,
          updated_at: '2026-02-20T00:00:00.000Z',
        },
        {
          id: 'mem-debt',
          nrp: '002',
          nama: 'Andi Defisit',
          satker: 'POLRES',
          nomor_referensi: 'REF-002',
          status: 'aktif',
          membership_status: 'ACTIVE',
          tgl_keluar_anggota: null,
          updated_at: '2026-02-20T00:00:00.000Z',
        },
      ],
      memberDeposits: [
        {
          id: activeWajib.id,
          member_id: 'mem-active',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: activeWajib.balance,
          monthly_summary_json: JSON.stringify(activeWajib.monthly_summary),
          yearly_summary_json: JSON.stringify(activeWajib.yearly_summary),
          status: activeWajib.status,
          is_terminated: 0,
          created_at: '2026-02-01T00:00:00.000Z',
        },
        {
          id: debtPokok.id,
          member_id: 'mem-debt',
          deposit_type_id: 'dt-pokok',
          deposit_type_code: 'POKOK',
          balance: debtPokok.balance,
          monthly_summary_json: JSON.stringify(debtPokok.monthly_summary),
          yearly_summary_json: JSON.stringify(debtPokok.yearly_summary),
          status: debtPokok.status,
          is_terminated: 0,
          created_at: '2026-02-01T00:00:00.000Z',
        },
        {
          id: debtWajib.id,
          member_id: 'mem-debt',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: debtWajib.balance,
          monthly_summary_json: JSON.stringify(debtWajib.monthly_summary),
          yearly_summary_json: JSON.stringify(debtWajib.yearly_summary),
          status: debtWajib.status,
          is_terminated: 0,
          created_at: '2026-02-01T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: activeLoan.id,
          loan_number: 'LN-ACT-001',
          member_id: 'mem-active',
          loan_type_id: 'lt-reg',
          loan_type_code: 'REGULER',
          amount: 1_200_000,
          principal_amount: 1_200_000,
          sisa_pinjaman: activeLoan.remaining_principal,
          status: 'active',
          disbursed_at: '2026-01-10',
          start_date: '2026-01-10',
          approved_at: '2026-01-10',
          transaction_date: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          cost_price: 1_200_000,
          markup_amount: 0,
          notes: null,
          remaining_principal: activeLoan.remaining_principal,
          paid_principal: activeLoan.paid_principal,
          closed_at: null,
          closed_reason: null,
          payment_history_json: JSON.stringify(activeLoan.payment_history),
          monthly_summary_json: JSON.stringify(activeLoan.monthly_summary),
          yearly_summary_json: JSON.stringify(activeLoan.yearly_summary),
        },
        {
          id: debtLoan.id,
          loan_number: 'LN-DEB-002',
          member_id: 'mem-debt',
          loan_type_id: 'lt-reg',
          loan_type_code: 'REGULER',
          amount: 3_000_000,
          principal_amount: 3_000_000,
          sisa_pinjaman: debtLoan.remaining_principal,
          status: 'active',
          disbursed_at: '2026-01-10',
          start_date: '2026-01-10',
          approved_at: '2026-01-10',
          transaction_date: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          cost_price: 2_700_000,
          markup_amount: 300_000,
          notes: null,
          remaining_principal: debtLoan.remaining_principal,
          paid_principal: debtLoan.paid_principal,
          closed_at: null,
          closed_reason: null,
          payment_history_json: JSON.stringify(debtLoan.payment_history),
          monthly_summary_json: JSON.stringify(debtLoan.monthly_summary),
          yearly_summary_json: JSON.stringify(debtLoan.yearly_summary),
        },
      ],
      flexibleCredits: [
        {
          id: debtBon.id,
          member_id: debtBon.member_id,
          credit_type: debtBon.credit_type,
          total_principal_accumulated: debtBon.total_principal_accumulated,
          total_paid: debtBon.total_paid,
          remaining_balance: debtBon.remaining_balance,
          status: debtBon.status,
          additions_json: JSON.stringify(debtBon.additions),
          installments_json: JSON.stringify(debtBon.installments),
          opened_date: debtBon.opened_date,
          closed_at: debtBon.closed_at,
        },
      ],
      fiscalYearClosings: [
        {
          id: 'fyc-2025',
          fiscal_year: 2025,
          closing_date: '2025-12-31',
          shu_accrued_payable: 300_000,
          status: 'CLOSED',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init',
          transaction_date: '2026-01-01',
          created_at: '2026-01-01T00:00:00.000Z',
          description: 'Saldo Awal Kas',
          category: 'SALDO_AWAL',
          direction: 'in',
          amount: 10_000_000,
          reference_id: null,
        },
      ],
    });

    // Save baseline M-2 (Jan 2026) and M-1 (Feb 2026) sequentially (matching real save.ts M-1 -> M validation)
    const janSaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 1 }),
        })
      )
    );
    expect(janSaveRes.status).toBe(200);

    const febSaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 2 }),
        })
      )
    );
    expect(febSaveRes.status).toBe(200);
    const febSaveJson = (await febSaveRes.json()) as {
      snapshot: Awaited<ReturnType<typeof calculateMonthlySnapshotD1>>;
    };
    const baselineEquity = febSaveJson.snapshot.totalEquity;
    expect(febSaveJson.snapshot.totalSavingsBalance).toBe(3_000_000);
    expect(febSaveJson.snapshot.monthlyFinancingMargin).toBe(100_000);
    expect(febSaveJson.snapshot.shuAccruedPayable).toBe(300_000);
    expect(febSaveJson.snapshot.totalAssets - febSaveJson.snapshot.totalPassiva).toBe(0);

    // ── 1. Month M (March 2026): Atomic Clearance Deficit B -> RESIGNED_DEBT ──
    const closedPokok = applyDepositClearanceCloseout(debtPokok, '2026-03-15', 'KLR-20260315-01').nextState;
    const closedWajib = applyDepositClearanceCloseout(debtWajib, '2026-03-15', 'KLR-20260315-01').nextState;
    data.memberDeposits[1]!.balance = 0;
    data.memberDeposits[1]!.status = 'CLOSED';
    data.memberDeposits[1]!.is_terminated = 1;
    data.memberDeposits[1]!.monthly_summary_json = JSON.stringify(closedPokok.monthly_summary);
    data.memberDeposits[2]!.balance = 0;
    data.memberDeposits[2]!.status = 'CLOSED';
    data.memberDeposits[2]!.is_terminated = 1;
    data.memberDeposits[2]!.monthly_summary_json = JSON.stringify(closedWajib.monthly_summary);

    const settledLoan = applyTopUpOrClearanceSettlement(debtLoan, {
      ref: 'KLR-20260315-01',
      settlementDate: '2026-03-15',
      accountingPeriod: '2026-03',
      kind: 'KOMPENSASI_KLIRING',
      closedReason: 'CONVERTED_TO_SETTLEMENT_DEBT',
      method: 'KOMPENSASI_KLIRING',
    }).nextState;
    data.loans[1]!.status = 'paid';
    data.loans[1]!.sisa_pinjaman = 0;
    data.loans[1]!.remaining_principal = 0;
    data.loans[1]!.paid_principal = settledLoan.paid_principal;
    data.loans[1]!.closed_at = '2026-03-15';
    data.loans[1]!.closed_reason = 'CONVERTED_TO_SETTLEMENT_DEBT';
    data.loans[1]!.payment_history_json = JSON.stringify(settledLoan.payment_history);
    data.loans[1]!.monthly_summary_json = JSON.stringify(settledLoan.monthly_summary);

    const settledBon = applyFlexibleCreditInstallment(debtBon, {
      transactionDate: '2026-03-15',
      amount: 500_000,
      method: 'KOMPENSASI_KLIRING',
      ref: 'KLR-20260315-01',
    }).nextState;
    data.flexibleCredits[0]!.total_paid = settledBon.total_paid;
    data.flexibleCredits[0]!.remaining_balance = 0;
    data.flexibleCredits[0]!.status = 'PAID';
    data.flexibleCredits[0]!.closed_at = '2026-03-15';
    data.flexibleCredits[0]!.installments_json = JSON.stringify(settledBon.installments);

    let sisaKliring = createFlexibleCreditCycle({
      id: 'fc-debt-kliring',
      member_id: 'mem-debt',
      credit_type: 'SISA_KLIRING',
      opened_date: '2026-03-15',
      due_date: '2026-09-15',
      initial_amount: 1_500_000,
      ref: 'KLR-20260315-01',
      notes: 'Defisit kliring dialihkan ke SISA_KLIRING',
    });
    data.flexibleCredits.push({
      id: sisaKliring.id,
      member_id: sisaKliring.member_id,
      credit_type: sisaKliring.credit_type,
      total_principal_accumulated: sisaKliring.total_principal_accumulated,
      total_paid: sisaKliring.total_paid,
      remaining_balance: sisaKliring.remaining_balance,
      status: sisaKliring.status,
      additions_json: JSON.stringify(sisaKliring.additions),
      installments_json: JSON.stringify(sisaKliring.installments),
      opened_date: sisaKliring.opened_date,
      closed_at: sisaKliring.closed_at,
    });

    data.members[1]!.status = 'nonaktif';
    data.members[1]!.membership_status = 'RESIGNED_DEBT';
    data.members[1]!.tgl_keluar_anggota = '2026-03-15';
    data.members[1]!.updated_at = '2026-03-15T10:00:00.000Z';

    data.memberSettlements.push({
      id: 'set-debt-1',
      member_id: 'mem-debt',
      settlement_date: '2026-03-15',
      settlement_type: 'DEFICIT_INSTALLMENT',
      residual_credit_id: 'fc-debt-kliring',
    });

    // Preview & Save Month M (March 2026)
    const marPreviewRes = await monthlyClosingPreviewGet(
      makeContext(db, new Request('http://localhost/api/monthly-closing/preview?year=2026&month=3'))
    );
    expect(marPreviewRes.status).toBe(200);

    const marSaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 3 }),
        })
      )
    );
    expect(marSaveRes.status).toBe(200);
    const marSaveJson = (await marSaveRes.json()) as {
      snapshot: Awaited<ReturnType<typeof calculateMonthlySnapshotD1>>;
    };
    const marSnap = marSaveJson.snapshot;
    const marDebtRow = marSnap.memberSummaries.find((m) => m.memberId === 'mem-debt');
    expect(marDebtRow).toBeDefined();
    expect(marDebtRow?.memberStatus).toBe('RESIGNED_DEBT');
    expect(marDebtRow?.closingSavingsTotal).toBe(0);
    expect(marDebtRow?.closingPokok).toBe(0);
    expect(marDebtRow?.closingWajib).toBe(0);
    expect(marDebtRow?.closingStoreCredit).toBe(0);
    expect(marDebtRow?.closingSisaKliring).toBe(1_500_000);
    expect(marDebtRow?.closingLoan).toBe(1_500_000);
    expect(marDebtRow?.activeLoanTypes).toEqual([
      {
        typeId: null,
        typeCode: 'SISA_KLIRING',
        typeName: 'Sisa Kliring Anggota Keluar',
        remaining: 1_500_000,
      },
    ]);
    expect(marSnap.totalSisaKliringReceivable).toBe(1_500_000);
    expect(marSnap.totalLoanReceivable).toBe(2_500_000); // 1,000,000 active + 1,500,000 SISA_KLIRING
    expect(marSnap.activeLoanCount).toBe(2);
    expect(marSnap.totalSavingsBalance).toBe(2_000_000);
    expect(marSnap.monthlyFinancingMargin).toBe(200_000);
    expect(marSnap.shuAccruedPayable).toBe(300_000);
    expect(marSnap.totalAssets - marSnap.totalPassiva).toBe(0);
    expect(marSnap.totalEquity).toBe(baselineEquity);
    const marReserves = marSnap.initialCapitalAndReserves;

    const marIndexRes = await monthlyClosingIndexGet(
      makeContext(db, new Request('http://localhost/api/monthly-closing?year=2026&month=3'))
    );
    expect(marIndexRes.status).toBe(200);
    const marIndexJson = (await marIndexRes.json()) as {
      closings: Array<{ period_month: number; shu_accrued_payable: number }>;
      memberSummaries: Array<{
        member_id: string;
        member_status: string;
        closing_sisa_kliring: number;
      }>;
    };
    expect(marIndexJson.closings.find((c) => c.period_month === 3)?.shu_accrued_payable).toBe(
      300_000
    );
    const marIndexDebt = marIndexJson.memberSummaries.find((m) => m.member_id === 'mem-debt');
    expect(marIndexDebt?.member_status).toBe('RESIGNED_DEBT');
    expect(marIndexDebt?.closing_sisa_kliring).toBe(1_500_000);

    // ── 2. Month M+1 (April 2026): Partial SISA_KLIRING payment + Titipan SHU payout ──
    sisaKliring = applyFlexibleCreditInstallment(sisaKliring, {
      transactionDate: '2026-04-10',
      amount: 600_000,
      method: 'TRANSFER',
      ref: 'ANG-SK-202604-01',
    }).nextState;
    data.flexibleCredits[1]!.total_paid = sisaKliring.total_paid;
    data.flexibleCredits[1]!.remaining_balance = sisaKliring.remaining_balance;
    data.flexibleCredits[1]!.installments_json = JSON.stringify(sisaKliring.installments);
    data.cashFlow.push(
      {
        id: 'cf-sk-apr',
        transaction_date: '2026-04-10',
        created_at: '2026-04-10T08:00:00.000Z',
        description: 'Angsuran Sisa Kliring Andi Defisit',
        category: 'PEMBAYARAN_ANGSURAN_SISA_KLIRING',
        direction: 'in',
        amount: 600_000,
        reference_id: 'fc-debt-kliring',
      },
      {
        id: 'cf-shu-apr',
        transaction_date: '2026-04-18',
        created_at: '2026-04-18T08:00:00.000Z',
        description: 'Pembayaran Titipan SHU Eks-Anggota',
        category: 'PEMBAYARAN_TITIPAN_SHU',
        direction: 'out',
        amount: 100_000,
        reference_id: 'fyc-2025',
      }
    );

    const aprSaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 4 }),
        })
      )
    );
    expect(aprSaveRes.status).toBe(200);
    const aprSaveJson = (await aprSaveRes.json()) as {
      snapshot: Awaited<ReturnType<typeof calculateMonthlySnapshotD1>>;
    };
    const aprSnap = aprSaveJson.snapshot;
    const aprDebtRow = aprSnap.memberSummaries.find((m) => m.memberId === 'mem-debt');
    expect(aprDebtRow).toBeDefined();
    expect(aprDebtRow?.memberStatus).toBe('RESIGNED_DEBT');
    expect(aprDebtRow?.closingSavingsTotal).toBe(0);
    expect(aprDebtRow?.openingLoan).toBe(1_500_000);
    expect(aprDebtRow?.paidLoan).toBe(600_000);
    expect(aprDebtRow?.closingSisaKliring).toBe(900_000);
    expect(aprDebtRow?.closingLoan).toBe(900_000);
    expect(aprSnap.totalSisaKliringReceivable).toBe(900_000);
    expect(aprSnap.shuAccruedPayable).toBe(200_000);
    expect(aprSnap.totalLiabilities).toBe(aprSnap.totalSavingsBalance + aprSnap.unpaidSupplierDebt + 200_000);
    expect(aprSnap.totalAssets - aprSnap.totalPassiva).toBe(0);
    expect(aprSnap.totalEquity).toBe(baselineEquity);
    expect(aprSnap.initialCapitalAndReserves).toBe(marReserves);

    // ── 3. Month M+2 (May 2026): Final SISA_KLIRING payoff -> RESIGNED ──
    sisaKliring = applyFlexibleCreditInstallment(sisaKliring, {
      transactionDate: '2026-05-12',
      amount: 900_000,
      method: 'TRANSFER',
      ref: 'ANG-SK-202605-02',
    }).nextState;
    data.flexibleCredits[1]!.total_paid = sisaKliring.total_paid;
    data.flexibleCredits[1]!.remaining_balance = 0;
    data.flexibleCredits[1]!.status = 'PAID';
    data.flexibleCredits[1]!.closed_at = '2026-05-12';
    data.flexibleCredits[1]!.installments_json = JSON.stringify(sisaKliring.installments);
    data.cashFlow.push({
      id: 'cf-sk-may',
      transaction_date: '2026-05-12',
      created_at: '2026-05-12T09:00:00.000Z',
      description: 'Pelunasan Sisa Kliring Andi Defisit',
      category: 'PEMBAYARAN_ANGSURAN_SISA_KLIRING',
      direction: 'in',
      amount: 900_000,
      reference_id: 'fc-debt-kliring',
    });
    // Payoff auto-transitions anggota to RESIGNED while preserving tgl_keluar_anggota = 2026-03-15
    data.members[1]!.membership_status = 'RESIGNED';
    data.members[1]!.updated_at = '2026-05-12T09:00:00.000Z';

    const maySaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 5 }),
        })
      )
    );
    expect(maySaveRes.status).toBe(200);
    const maySaveJson = (await maySaveRes.json()) as {
      snapshot: Awaited<ReturnType<typeof calculateMonthlySnapshotD1>>;
    };
    const maySnap = maySaveJson.snapshot;
    const mayDebtRow = maySnap.memberSummaries.find((m) => m.memberId === 'mem-debt');
    expect(mayDebtRow).toBeDefined();
    expect(mayDebtRow?.memberStatus).toBe('RESIGNED');
    expect(mayDebtRow?.closingSavingsTotal).toBe(0);
    expect(mayDebtRow?.openingLoan).toBe(900_000);
    expect(mayDebtRow?.paidLoan).toBe(900_000);
    expect(mayDebtRow?.closingLoan).toBe(0);
    expect(mayDebtRow?.closingSisaKliring).toBe(0);
    expect(mayDebtRow?.activeLoanTypes).toEqual([]);
    expect(maySnap.totalSisaKliringReceivable).toBe(0);
    expect(maySnap.activeLoanCount).toBe(1);
    expect(maySnap.totalAssets - maySnap.totalPassiva).toBe(0);
    expect(maySnap.totalEquity).toBe(baselineEquity);
    expect(maySnap.initialCapitalAndReserves).toBe(marReserves);

    const mayIndexRes = await monthlyClosingIndexGet(
      makeContext(db, new Request('http://localhost/api/monthly-closing?year=2026&month=5'))
    );
    const mayIndexJson = (await mayIndexRes.json()) as {
      memberSummaries: Array<{ member_id: string; member_status: string; closing_sisa_kliring: number }>;
    };
    expect(mayIndexJson.memberSummaries.find((m) => m.member_id === 'mem-debt')?.member_status).toBe(
      'RESIGNED'
    );

    // ── 4. Month M+3 (June 2026): RESIGNED member auto-dropped ──
    const junSaveRes = await monthlyClosingSavePost(
      makeContext(
        db,
        new Request('http://localhost/api/monthly-closing/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fiscalYear: 2026, periodMonth: 6 }),
        })
      )
    );
    expect(junSaveRes.status).toBe(200);
    const junSaveJson = (await junSaveRes.json()) as {
      snapshot: Awaited<ReturnType<typeof calculateMonthlySnapshotD1>>;
    };
    const junSnap = junSaveJson.snapshot;
    expect(junSnap.memberSummaries.find((m) => m.memberId === 'mem-debt')).toBeUndefined();
    expect(junSnap.memberSummaries.find((m) => m.memberId === 'mem-active')?.memberStatus).toBe(
      'ACTIVE'
    );
    expect(junSnap.totalAssets - junSnap.totalPassiva).toBe(0);
    expect(junSnap.totalEquity).toBe(baselineEquity);
    expect(junSnap.initialCapitalAndReserves).toBe(marReserves);

    const junIndexRes = await monthlyClosingIndexGet(
      makeContext(db, new Request('http://localhost/api/monthly-closing?year=2026&month=6'))
    );
    const junIndexJson = (await junIndexRes.json()) as {
      memberSummaries: Array<{ member_id: string }>;
    };
    expect(junIndexJson.memberSummaries.find((m) => m.member_id === 'mem-debt')).toBeUndefined();

    // Strict Zero Audit Log & Zero Legacy Write guard
    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });

  it('reconstructs historical months accurately in bootstrap mode after payoff and drops non-debt RESIGNED members in M+1', async () => {
    let depSurplus = createDepositEngineState({
      id: 'dep-surplus-wajib',
      member_id: 'mem-surplus',
      deposit_type_code: 'WAJIB',
      usage_mode: 'TIDAK_DITARIK',
    });
    depSurplus = applyDepositIn(depSurplus, {
      amount: 800_000,
      periodKey: '2026-02',
      ref: 'SET-SURPLUS',
    });
    const depSurplusClosed = applyDepositClearanceCloseout(
      depSurplus,
      '2026-03-20',
      'KLR-20260320-SUR'
    ).nextState;

    let sisa = createFlexibleCreditCycle({
      id: 'fc-kliring-boot',
      member_id: 'mem-boot-debt',
      credit_type: 'SISA_KLIRING',
      opened_date: '2026-03-10',
      due_date: '2026-08-10',
      initial_amount: 1_200_000,
      ref: 'KLR-20260310-BT',
    });
    sisa = applyFlexibleCreditInstallment(sisa, {
      transactionDate: '2026-04-05',
      amount: 400_000,
      method: 'TRANSFER',
      ref: 'ANG-BT-1',
    }).nextState;
    sisa = applyFlexibleCreditInstallment(sisa, {
      transactionDate: '2026-05-15',
      amount: 800_000,
      method: 'TRANSFER',
      ref: 'ANG-BT-2',
    }).nextState;

    const { db, auditLogTouches } = createMonthlyClosingTestDb({
      members: [
        {
          id: 'mem-surplus',
          nrp: '010',
          nama: 'Citra Surplus',
          satker: 'POLRES',
          nomor_referensi: null,
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          tgl_keluar_anggota: '2026-03-20',
          updated_at: '2026-03-20T00:00:00.000Z',
        },
        {
          id: 'mem-boot-debt',
          nrp: '011',
          nama: 'Dedi Lunas Belakangan',
          satker: 'POLRES',
          nomor_referensi: null,
          status: 'nonaktif',
          membership_status: 'RESIGNED',
          tgl_keluar_anggota: '2026-03-10',
          updated_at: '2026-05-15T00:00:00.000Z',
        },
      ],
      memberDeposits: [
        {
          id: depSurplusClosed.id,
          member_id: 'mem-surplus',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 0,
          monthly_summary_json: JSON.stringify(depSurplusClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(depSurplusClosed.yearly_summary),
          status: 'CLOSED',
          is_terminated: 1,
          created_at: '2026-02-01T00:00:00.000Z',
        },
      ],
      flexibleCredits: [
        {
          id: sisa.id,
          member_id: sisa.member_id,
          credit_type: 'SISA_KLIRING',
          total_principal_accumulated: sisa.total_principal_accumulated,
          total_paid: sisa.total_paid,
          remaining_balance: 0,
          status: 'PAID',
          additions_json: JSON.stringify(sisa.additions),
          installments_json: JSON.stringify(sisa.installments),
          opened_date: sisa.opened_date,
          closed_at: '2026-05-15',
        },
      ],
      memberSettlements: [
        {
          id: 'set-sur',
          member_id: 'mem-surplus',
          settlement_date: '2026-03-20',
          settlement_type: 'SURPLUS',
          residual_credit_id: null,
        },
        {
          id: 'set-boot-debt',
          member_id: 'mem-boot-debt',
          settlement_date: '2026-03-10',
          settlement_type: 'DEFICIT_INSTALLMENT',
          residual_credit_id: 'fc-kliring-boot',
        },
      ],
      cashFlow: [
        {
          id: 'cf-sur-out',
          transaction_date: '2026-03-20',
          created_at: '2026-03-20T00:00:00.000Z',
          description: 'Kliring Pengunduran Diri (KLR-20260320-SUR) — 010 - Citra Surplus',
          category: 'KLIRING_ANGGOTA_KELUAR',
          direction: 'out',
          amount: 800_000,
          reference_id: 'set-sur',
        },
      ],
    });

    // Feb (before clearance): mem-surplus is still ACTIVE with 800,000 savings
    const febBoot = await calculateMonthlySnapshotD1(db, 2026, 2);
    const febSurplus = febBoot.memberSummaries.find((m) => m.memberId === 'mem-surplus');
    expect(febSurplus?.memberStatus).toBe('ACTIVE');
    expect(febSurplus?.closingSavingsTotal).toBe(800_000);

    // Mar (clearance month): mem-surplus appears once as RESIGNED with Rp 0; mem-boot-debt is RESIGNED_DEBT 1,200,000
    const marBoot = await calculateMonthlySnapshotD1(db, 2026, 3);
    const marSurplus = marBoot.memberSummaries.find((m) => m.memberId === 'mem-surplus');
    expect(marSurplus?.memberStatus).toBe('RESIGNED');
    expect(marSurplus?.closingSavingsTotal).toBe(0);
    expect(marSurplus?.closingLoan).toBe(0);
    const marDebt = marBoot.memberSummaries.find((m) => m.memberId === 'mem-boot-debt');
    expect(marDebt?.memberStatus).toBe('RESIGNED_DEBT');
    expect(marDebt?.closingSisaKliring).toBe(1_200_000);

    // Apr (M+1): mem-surplus auto-dropped; mem-boot-debt still RESIGNED_DEBT with 800,000
    const aprBoot = await calculateMonthlySnapshotD1(db, 2026, 4);
    expect(aprBoot.memberSummaries.find((m) => m.memberId === 'mem-surplus')).toBeUndefined();
    const aprDebt = aprBoot.memberSummaries.find((m) => m.memberId === 'mem-boot-debt');
    expect(aprDebt?.memberStatus).toBe('RESIGNED_DEBT');
    expect(aprDebt?.closingSisaKliring).toBe(800_000);
    expect(aprDebt?.closingLoan).toBe(800_000);

    // May (M+2): mem-boot-debt final payoff -> RESIGNED with Rp 0
    const mayBoot = await calculateMonthlySnapshotD1(db, 2026, 5);
    const mayDebt = mayBoot.memberSummaries.find((m) => m.memberId === 'mem-boot-debt');
    expect(mayDebt?.memberStatus).toBe('RESIGNED');
    expect(mayDebt?.closingLoan).toBe(0);
    expect(mayDebt?.closingSisaKliring).toBe(0);

    // Jun (M+3): mem-boot-debt auto-dropped
    const junBoot = await calculateMonthlySnapshotD1(db, 2026, 6);
    expect(junBoot.memberSummaries.find((m) => m.memberId === 'mem-boot-debt')).toBeUndefined();
    expect(auditLogTouches).toHaveLength(0);
  });
});
