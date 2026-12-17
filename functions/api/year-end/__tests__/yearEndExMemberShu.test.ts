import { describe, expect, it } from 'vitest';
import {
  applyDepositClearanceCloseout,
  applyDepositIn,
  createDepositEngineState,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
} from '../../../../src/shared/engines/depositSummaryEngine';
import { createFlexibleCreditCycle } from '../../../../src/shared/engines/flexibleCreditEngine';
import {
  applyFifoLoanPayment,
  createLoanEngineState,
} from '../../../../src/shared/engines/loanScheduleEngine';
import { computeShuAccruedPayableAsOf } from '../../../lib/fiscalMonthlySummary';
import type { AppPagesFunction, AuthUser } from '../../../lib/types';
import {
  computeYearEndPreviewD1,
  executeYearEndClosingD1,
  onRequestPost as yearEndPost,
} from '../index';

interface RecordedQuery {
  sql: string;
  bindings: unknown[];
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
  updated_at?: string;
}

interface MockDepositTypeRow {
  id: string;
  code: string;
  name: string;
  usage_mode: string;
  can_be_withdrawn: number;
  is_active: number;
}

interface MockMemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: 'ACTIVE' | 'CLOSED';
  is_terminated: number;
  monthly_summary_json: string;
  yearly_summary_json: string;
  created_at: string;
  updated_at: string;
}

interface MockLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  refinanced_loan_id: string | null;
  topup_settlement_amount: number | null;
  amount: number;
  principal_amount: number;
  cost_price: number;
  markup_amount: number;
  sisa_pinjaman: number;
  status: string;
  transaction_date: string | null;
  disbursed_at: string | null;
  start_date: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  notes: string | null;
  item_description: string | null;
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

interface MockSettlementRow {
  id: string;
  member_id: string;
  settlement_date: string;
  settlement_type: string;
  residual_credit_id: string | null;
  shu_eligible_year: number;
  shu_status: string;
  shu_basis_savings_json: string;
  shu_basis_usaha_json: string;
  shu_closing_id: string | null;
  shu_distributed_amount: number;
  shu_compensated_amount: number;
  shu_payout_mode: string | null;
  created_at: string;
  updated_at: string;
}

interface MockSaleRow {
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
}

interface MockSaleItemRow {
  sale_id: string;
  qty: number;
  item_buy_price: number;
  master_buy_price: number | null;
  eff_date: string;
}

interface MockCashFlowRow {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string | null;
  created_by: string | null;
  created_at: string;
}

interface MockFiscalYearClosingRow {
  id: string;
  fiscal_year: number;
  closing_date: string;
  opening_next_year_date: string;
  closing_cash_balance: number;
  closing_loan_receivable: number;
  closing_store_receivable: number;
  closing_member_savings: number;
  net_shu_amount: number;
  reserve_fund_amount: number;
  member_shu_total: number;
  other_fund_amount: number;
  gross_sales: number;
  cogs_amount: number;
  gross_profit_amount: number;
  goods_financing_margin: number;
  opex_amount: number;
  post_shu_cash_balance: number;
  post_shu_member_savings: number;
  reserve_fund_pct: number;
  member_borrower_pct: number;
  member_depositor_pct: number;
  management_fund_pct: number;
  employee_fund_pct: number;
  social_fund_pct: number;
  education_fund_pct: number;
  member_borrower_amount: number;
  member_depositor_amount: number;
  management_fund_amount: number;
  employee_fund_amount: number;
  social_fund_amount: number;
  education_fund_amount: number;
  member_shu_pct: number;
  other_fund_pct: number;
  member_business_pct: number;
  member_capital_pct: number;
  target_deposit_type_code: string | null;
  payout_method: 'CASH_PAYOUT' | 'CREDIT_SAVINGS';
  shu_distribution_basis: 'ACCRUAL' | 'REALIZED_CASH';
  shu_accrued_payable: number;
  status: 'CLOSED';
  notes: string | null;
  executed_at: string;
}

interface MockShuDistributionRow {
  id: string;
  closing_id: string;
  fiscal_year: number;
  member_id: string;
  total_savings_contribution: number;
  total_transaction_contribution: number;
  jasa_modal_amount: number;
  jasa_usaha_amount: number;
  total_shu_received: number;
  payout_status: string;
}

interface MockDataset {
  members: MockMemberRow[];
  depositTypes: MockDepositTypeRow[];
  memberDeposits: MockMemberDepositRow[];
  depositTransactions: Array<Record<string, unknown>>;
  loans: MockLoanRow[];
  loanRepayments: Array<Record<string, unknown>>;
  loanSchedules: Array<Record<string, unknown>>;
  flexibleCredits: MockFlexibleCreditRow[];
  memberSettlements: MockSettlementRow[];
  sales: MockSaleRow[];
  saleItems: MockSaleItemRow[];
  storeCreditPayments: Array<Record<string, unknown>>;
  cashFlow: MockCashFlowRow[];
  stockOpnameAdjustments: Array<{ qty_in: number; qty_out: number; unit_cost: number; created_at: string }>;
  monthlyClosings: Array<{ fiscal_year: number; period_month: number; cutoff_date: string }>;
  monthlyMemberSummaries: Array<{
    fiscal_year: number;
    period_month: number;
    member_id: string;
    member_nrp: string;
    member_name: string;
    member_status: string;
    closing_savings_total: number;
    ytd_shopping: number;
    ytd_loan_margin: number;
  }>;
  ratShuSettings: Array<Record<string, unknown>>;
  fiscalYearClosings: MockFiscalYearClosingRow[];
  shuMemberDistributions: MockShuDistributionRow[];
  priorYearAdjustments: Array<Record<string, unknown>>;
  fiscalMonthlySummaries: Array<{ fiscal_year: number; period_month: number; needs_recalc: number; updated_at: string }>;
  syncVersions: Record<string, number>;
  dashboardMetrics: Record<string, unknown> | null;
}

function createEmptyDataset(): MockDataset {
  return {
    members: [],
    depositTypes: [
      { id: 'dt-pokok', code: 'POKOK', name: 'Simpanan Pokok', usage_mode: 'TIDAK_DITARIK', can_be_withdrawn: 0, is_active: 1 },
      { id: 'dt-wajib', code: 'WAJIB', name: 'Simpanan Wajib', usage_mode: 'TIDAK_DITARIK', can_be_withdrawn: 0, is_active: 1 },
      { id: 'dt-belanja', code: 'BELANJA', name: 'Simpanan Belanja', usage_mode: 'KHUSUS_BELANJA_POS', can_be_withdrawn: 1, is_active: 1 },
      { id: 'dt-lebaran', code: 'LEBARAN', name: 'Simpanan Lebaran', usage_mode: 'PENCAIRAN_MASSAL', can_be_withdrawn: 1, is_active: 1 },
    ],
    memberDeposits: [],
    depositTransactions: [],
    loans: [],
    loanRepayments: [],
    loanSchedules: [],
    flexibleCredits: [],
    memberSettlements: [],
    sales: [],
    saleItems: [],
    storeCreditPayments: [],
    cashFlow: [],
    stockOpnameAdjustments: [],
    monthlyClosings: [],
    monthlyMemberSummaries: [],
    ratShuSettings: [],
    fiscalYearClosings: [],
    shuMemberDistributions: [],
    priorYearAdjustments: [],
    fiscalMonthlySummaries: [],
    syncVersions: {
      anggota: 1,
      member_deposits: 1,
      active_loans: 1,
      flexible_credits: 1,
    },
    dashboardMetrics: null,
  };
}

function createMockDb(seed?: Partial<MockDataset>) {
  const data: MockDataset = {
    ...createEmptyDataset(),
    ...seed,
    syncVersions: {
      ...createEmptyDataset().syncVersions,
      ...(seed?.syncVersions ?? {}),
    },
  };
  const queries: RecordedQuery[] = [];
  const auditLogTouches: RecordedQuery[] = [];
  const legacyWriteTouches: RecordedQuery[] = [];

  function normSql(sql: string): string {
    return sql.replace(/\s+/g, ' ').trim();
  }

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

  function resolveFirst(rawSql: string, bindings: unknown[]): unknown {
    const sql = normSql(rawSql);

    if (sql.includes('FROM fiscal_year_closings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      return data.fiscalYearClosings.find((c) => c.fiscal_year === fy && c.status === 'CLOSED') ?? null;
    }
    if (sql.includes('FROM fiscal_year_closings') && sql.includes('WHERE id = ?')) {
      const id = String(bindings[0]);
      return data.fiscalYearClosings.find((c) => c.id === id) ?? null;
    }
    if (sql.includes('FROM rat_shu_settings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      return data.ratShuSettings.find((r) => Number(r.fiscal_year) === fy) ?? null;
    }
    if (sql.includes('FROM monthly_closings') && sql.includes('WHERE fiscal_year = ?')) {
      const fy = Number(bindings[0]);
      const matches = data.monthlyClosings
        .filter((c) => c.fiscal_year === fy)
        .sort((a, b) => (a.period_month === 12 ? -1 : b.period_month === 12 ? 1 : b.period_month - a.period_month));
      return matches[0] ?? null;
    }
    if (sql.includes('FROM shu_member_distributions smd') && sql.includes('WHERE smd.closing_id = ? AND smd.member_id = ?')) {
      const closingId = String(bindings[0]);
      const memberId = String(bindings[1]);
      const d = data.shuMemberDistributions.find(
        (row) => row.closing_id === closingId && row.member_id === memberId
      );
      if (!d) return null;
      const m = data.members.find((mem) => mem.id === d.member_id);
      return {
        ...d,
        member_nrp: m?.nrp ?? null,
        member_nama: m?.nama ?? null,
      };
    }
    if (sql.includes('FROM member_settlements') && sql.includes('WHERE member_id = ?')) {
      const memberId = String(bindings[0]);
      const closingId = String(bindings[1]);
      const fy = Number(bindings[2]);
      const matches = data.memberSettlements
        .filter(
          (ms) =>
            ms.member_id === memberId &&
            (ms.shu_closing_id === closingId || ms.shu_eligible_year === fy)
        )
        .sort((a, b) => {
          const aPri = a.shu_closing_id === closingId ? 0 : 1;
          const bPri = b.shu_closing_id === closingId ? 0 : 1;
          if (aPri !== bPri) return aPri - bPri;
          return b.created_at.localeCompare(a.created_at);
        });
      return matches[0] ?? null;
    }
    if (sql.includes('FROM anggota') && sql.includes('WHERE id = ?')) {
      const id = String(bindings[0]);
      return data.members.find((m) => m.id === id) ?? null;
    }
    if (sql.includes('FROM member_deposits md') && sql.includes('WHERE md.member_id = ? AND md.deposit_type_id = ?')) {
      const mId = String(bindings[0]);
      const dtId = String(bindings[1]);
      const md = data.memberDeposits.find((d) => d.member_id === mId && d.deposit_type_id === dtId);
      if (!md) return null;
      const dt = data.depositTypes.find((t) => t.id === md.deposit_type_id);
      return {
        ...md,
        deposit_type_code: md.deposit_type_code || dt?.code || '',
        dt_usage_mode: dt?.usage_mode ?? null,
      };
    }
    if (sql.includes('SELECT COUNT(*) AS cnt FROM loans')) {
      const yrStr = String(bindings[0]);
      const cnt = data.loans.filter((l) => {
        const st = l.status.toLowerCase();
        if (!['active', 'approved', 'berjalan', 'disbursed'].includes(st)) return false;
        const yr = (l.disbursed_at || l.approved_at || l.transaction_date || l.created_at || '').slice(0, 4);
        return yr === yrStr;
      }).length;
      return { cnt };
    }
    if (sql.includes('FROM prior_year_adjustments pya') && sql.includes('WHERE pya.id = ?')) {
      const adjId = String(bindings[0]);
      const adj = data.priorYearAdjustments.find((p) => p.id === adjId);
      if (!adj) return null;
      const m = data.members.find((mem) => mem.id === adj.member_id);
      return {
        ...adj,
        member_nrp: m?.nrp ?? null,
        member_nama: m?.nama ?? null,
      };
    }

    return null;
  }

  function resolveAll(rawSql: string, bindings: unknown[]): unknown[] {
    const sql = normSql(rawSql);

    if (sql.includes('FROM shu_member_distributions smd') && sql.includes('WHERE smd.closing_id = ?')) {
      const closingId = String(bindings[0]);
      return data.shuMemberDistributions
        .filter((d) => d.closing_id === closingId)
        .map((d) => {
          const m = data.members.find((mem) => mem.id === d.member_id);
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
    }
    if (sql.includes('FROM member_settlements') && sql.includes('WHERE shu_closing_id = ? OR shu_eligible_year = ?')) {
      const closingId = String(bindings[0]);
      const fy = Number(bindings[1]);
      return data.memberSettlements.filter(
        (ms) => ms.shu_closing_id === closingId || ms.shu_eligible_year === fy
      );
    }
    if (sql.includes('FROM member_settlements ms') && sql.includes("UPPER(COALESCE(ms.shu_status, '')) = 'PENDING_RAT'")) {
      const fy = Number(bindings[0]);
      return data.memberSettlements
        .filter((ms) => ms.shu_eligible_year === fy && ms.shu_status.toUpperCase() === 'PENDING_RAT')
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
    }
    if (sql.includes('FROM cash_flow')) {
      const endDate = String(bindings[0] ?? '9999-12-31');
      return data.cashFlow
        .map((cf) => ({
          ...cf,
          eff_date: cf.transaction_date || cf.created_at.slice(0, 10),
        }))
        .filter((cf) => cf.eff_date <= endDate)
        .sort((a, b) => a.eff_date.localeCompare(b.eff_date));
    }
    if (sql.includes('JOIN sale_items si') || sql.includes('FROM sale_items si')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.saleItems.filter((si) => si.eff_date >= start && si.eff_date <= end);
    }
    if (sql.includes('FROM sales') && sql.includes('paid_credit > 0')) {
      return data.sales.filter((s) => s.sale_status.toLowerCase() === 'completed' && s.paid_credit > 0);
    }
    if (sql.includes('FROM sales')) {
      const endDate = String(bindings[0] ?? '9999-12-31');
      return data.sales.filter((s) => {
        const eff = s.transaction_date || s.created_at.slice(0, 10);
        return s.sale_status.toLowerCase() === 'completed' && eff <= endDate;
      });
    }
    if (sql.includes('FROM store_credit_payments')) {
      return data.storeCreditPayments;
    }
    if (sql.includes('FROM loans') && sql.includes("LOWER(status) IN ('paid'")) {
      const yrStr = String(bindings[0]);
      return data.loans.filter((l) => {
        if (!['paid', 'paid_off', 'completed'].includes(l.status.toLowerCase())) return false;
        const yr = (l.disbursed_at || l.approved_at || l.transaction_date || l.created_at || '').slice(0, 4);
        return yr === yrStr && (l.monthly_summary_json || '{}') !== '{}';
      });
    }
    if (sql.includes('SELECT DISTINCT substr') && sql.includes('FROM loans')) {
      const yrs = new Set<string>();
      for (const l of data.loans) {
        if (['active', 'approved', 'berjalan', 'disbursed'].includes(l.status.toLowerCase())) {
          const yr = (l.approved_at || l.disbursed_at || l.transaction_date || l.created_at || '').slice(0, 4);
          if (yr) yrs.add(yr);
        }
      }
      return Array.from(yrs).map((yr) => ({ yr }));
    }
    if (sql.includes('FROM loans')) {
      return data.loans;
    }
    if (sql.includes('FROM loan_repayments')) {
      return data.loanRepayments;
    }
    if (sql.includes('FROM loan_schedules')) {
      return data.loanSchedules;
    }
    if (sql.includes('FROM anggota')) {
      return data.members;
    }
    if (sql.includes('FROM deposit_types')) {
      return data.depositTypes;
    }
    if (sql.includes('FROM member_deposits md') && sql.includes('WHERE md.deposit_type_id = ?')) {
      const dtId = String(bindings[0]);
      return data.memberDeposits
        .filter((md) => md.deposit_type_id === dtId)
        .map((md) => {
          const dt = data.depositTypes.find((t) => t.id === md.deposit_type_id);
          return {
            ...md,
            dt_usage_mode: dt?.usage_mode ?? null,
          };
        });
    }
    if (sql.includes('FROM member_deposits')) {
      return data.memberDeposits;
    }
    if (sql.includes('FROM deposit_transactions')) {
      return data.depositTransactions;
    }
    if (sql.includes('FROM stock_opname_adjustments')) {
      const start = String(bindings[0]);
      const end = String(bindings[1]);
      return data.stockOpnameAdjustments.filter((adj) => {
        const d = adj.created_at.slice(0, 10);
        return d >= start && d <= end;
      });
    }
    if (sql.includes('FROM flexible_credits') && sql.includes("credit_type = 'BON_TOKO'") && sql.includes("status = 'ACTIVE'")) {
      return data.flexibleCredits.filter(
        (fc) => fc.credit_type === 'BON_TOKO' && fc.status === 'ACTIVE' && fc.remaining_balance > 0
      );
    }
    if (sql.includes('FROM flexible_credits') && sql.includes("credit_type = 'SISA_KLIRING'") && sql.includes("status = 'ACTIVE'")) {
      return data.flexibleCredits.filter(
        (fc) => fc.credit_type === 'SISA_KLIRING' && fc.status === 'ACTIVE' && fc.remaining_balance > 0
      );
    }
    if (sql.includes('FROM flexible_credits') && sql.includes("credit_type = 'BON_TOKO'")) {
      return data.flexibleCredits.filter((fc) => fc.credit_type === 'BON_TOKO');
    }
    if (sql.includes('FROM flexible_credits')) {
      return data.flexibleCredits;
    }
    if (sql.includes('FROM monthly_member_summaries mms')) {
      const fy = Number(bindings[0]);
      const pm = Number(bindings[1]);
      return data.monthlyMemberSummaries
        .filter((r) => r.fiscal_year === fy && r.period_month === pm)
        .map((r) => {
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
    }

    return [];
  }

  function applyWrite(rawSql: string, bindings: unknown[]): number {
    trackTouch(rawSql, bindings);
    const sql = normSql(rawSql);

    if (sql.startsWith('INSERT INTO rat_shu_settings')) {
      const fy = Number(bindings[1]);
      const record = {
        id: String(bindings[0]),
        fiscal_year: fy,
        reserve_fund_pct: Number(bindings[2]),
        member_shu_pct: Number(bindings[3]),
        other_fund_pct: Number(bindings[4]),
        member_business_pct: Number(bindings[5]),
        member_capital_pct: Number(bindings[6]),
        payout_method: String(bindings[7]),
        target_deposit_type_code: String(bindings[8]),
        member_borrower_pct: Number(bindings[9]),
        member_depositor_pct: Number(bindings[10]),
        management_fund_pct: Number(bindings[11]),
        employee_fund_pct: Number(bindings[12]),
        social_fund_pct: Number(bindings[13]),
        education_fund_pct: Number(bindings[14]),
        shu_distribution_basis: String(bindings[15]),
        updated_at: String(bindings[16]),
      };
      const idx = data.ratShuSettings.findIndex((r) => Number(r.fiscal_year) === fy);
      if (idx >= 0) data.ratShuSettings[idx] = record;
      else data.ratShuSettings.push(record);
      return 1;
    }

    if (sql.startsWith('INSERT INTO fiscal_year_closings')) {
      data.fiscalYearClosings.push({
        id: String(bindings[0]),
        fiscal_year: Number(bindings[1]),
        closing_date: String(bindings[2]),
        opening_next_year_date: String(bindings[3]),
        closing_cash_balance: Number(bindings[4]),
        closing_loan_receivable: Number(bindings[5]),
        closing_store_receivable: Number(bindings[6]),
        closing_member_savings: Number(bindings[7]),
        net_shu_amount: Number(bindings[8]),
        reserve_fund_amount: Number(bindings[9]),
        member_shu_total: Number(bindings[10]),
        other_fund_amount: Number(bindings[11]),
        gross_sales: Number(bindings[12]),
        cogs_amount: Number(bindings[13]),
        gross_profit_amount: Number(bindings[14]),
        goods_financing_margin: Number(bindings[15]),
        opex_amount: Number(bindings[16]),
        post_shu_cash_balance: Number(bindings[17]),
        post_shu_member_savings: Number(bindings[18]),
        reserve_fund_pct: Number(bindings[19]),
        member_borrower_pct: Number(bindings[20]),
        member_depositor_pct: Number(bindings[21]),
        management_fund_pct: Number(bindings[22]),
        employee_fund_pct: Number(bindings[23]),
        social_fund_pct: Number(bindings[24]),
        education_fund_pct: Number(bindings[25]),
        member_borrower_amount: Number(bindings[26]),
        member_depositor_amount: Number(bindings[27]),
        management_fund_amount: Number(bindings[28]),
        employee_fund_amount: Number(bindings[29]),
        social_fund_amount: Number(bindings[30]),
        education_fund_amount: Number(bindings[31]),
        member_shu_pct: Number(bindings[32]),
        other_fund_pct: Number(bindings[33]),
        member_business_pct: Number(bindings[34]),
        member_capital_pct: Number(bindings[35]),
        target_deposit_type_code: bindings[36] ? String(bindings[36]) : null,
        payout_method: String(bindings[37]) as 'CASH_PAYOUT' | 'CREDIT_SAVINGS',
        shu_distribution_basis: String(bindings[38]) as 'ACCRUAL' | 'REALIZED_CASH',
        shu_accrued_payable: Number(bindings[39]),
        status: 'CLOSED',
        notes: bindings[40] ? String(bindings[40]) : null,
        executed_at: String(bindings[41]),
      });
      return 1;
    }

    if (sql.startsWith('INSERT INTO shu_member_distributions')) {
      data.shuMemberDistributions.push({
        id: String(bindings[0]),
        closing_id: String(bindings[1]),
        fiscal_year: Number(bindings[2]),
        member_id: String(bindings[3]),
        total_savings_contribution: Number(bindings[4]),
        total_transaction_contribution: Number(bindings[5]),
        jasa_modal_amount: Number(bindings[6]),
        jasa_usaha_amount: Number(bindings[7]),
        total_shu_received: Number(bindings[8]),
        payout_status: String(bindings[9]),
      });
      return 1;
    }

    if (sql.startsWith('UPDATE shu_member_distributions SET payout_status')) {
      const nextStatus = 'PAID';
      const distId = String(bindings[0]);
      const row = data.shuMemberDistributions.find(
        (d) => d.id === distId && d.payout_status.toUpperCase() === 'ACCRUED_PAYABLE'
      );
      if (!row) return 0;
      row.payout_status = nextStatus;
      return 1;
    }

    if (sql.startsWith('UPDATE flexible_credits SET')) {
      const id = String(bindings[15]);
      const prevUpdatedAt = bindings[16];
      const fc = data.flexibleCredits.find((c) => c.id === id);
      if (!fc || (fc.updated_at ?? null) !== (prevUpdatedAt ?? null)) return 0;
      fc.opened_date = String(bindings[0]);
      fc.last_addition_date = String(bindings[1]);
      fc.due_date = String(bindings[2]);
      fc.total_principal_accumulated = Number(bindings[3]);
      fc.total_paid = Number(bindings[4]);
      fc.remaining_balance = Number(bindings[5]);
      fc.addition_count = Number(bindings[6]);
      fc.installment_count = Number(bindings[7]);
      fc.status = String(bindings[8]) as 'ACTIVE' | 'PAID';
      fc.closed_at = bindings[9] ? String(bindings[9]) : null;
      fc.additions_json = String(bindings[10]);
      fc.installments_json = String(bindings[11]);
      fc.monthly_summary_json = String(bindings[12]);
      fc.yearly_summary_json = String(bindings[13]);
      fc.updated_at = String(bindings[14]);
      return 1;
    }

    if (sql.startsWith('UPDATE anggota SET membership_status =')) {
      const updatedAt = String(bindings[0]);
      const memberId = String(bindings[1]);
      const m = data.members.find(
        (mem) => mem.id === memberId && mem.membership_status === 'RESIGNED_DEBT'
      );
      if (!m) return 0;
      m.membership_status = 'RESIGNED';
      m.status = 'nonaktif';
      m.updated_at = updatedAt;
      return 1;
    }

    if (sql.startsWith('UPDATE member_settlements SET shu_status = ?, shu_closing_id = ?')) {
      const settlementId = String(bindings[6]);
      const ms = data.memberSettlements.find((s) => s.id === settlementId);
      if (!ms) return 0;
      ms.shu_status = String(bindings[0]);
      ms.shu_closing_id = String(bindings[1]);
      ms.shu_distributed_amount = Number(bindings[2]);
      ms.shu_compensated_amount = Number(bindings[3]);
      ms.shu_payout_mode = String(bindings[4]);
      ms.updated_at = String(bindings[5]);
      return 1;
    }

    if (sql.startsWith('UPDATE member_settlements SET shu_status = \'DISTRIBUTED\'')) {
      const updatedAt = String(bindings[0]);
      const settlementId = String(bindings[1]);
      const ms = data.memberSettlements.find((s) => s.id === settlementId);
      if (!ms) return 0;
      ms.shu_status = 'DISTRIBUTED';
      ms.shu_payout_mode = 'CASH_PAYOUT';
      ms.updated_at = updatedAt;
      return 1;
    }

    if (sql.startsWith('INSERT INTO cash_flow')) {
      const isOutConst = sql.includes("VALUES (?, 'out', ?, 'PEMBAGIAN_SHU_RAT'");
      const isTitipanOutConst = sql.includes("VALUES (?, 'out', ?, 'PEMBAYARAN_TITIPAN_SHU'");
      if (isOutConst) {
        data.cashFlow.push({
          id: String(bindings[0]),
          direction: 'out',
          amount: Number(bindings[1]),
          category: 'PEMBAGIAN_SHU_RAT',
          reference_id: bindings[2] ? String(bindings[2]) : null,
          description: bindings[3] ? String(bindings[3]) : null,
          transaction_date: bindings[4] ? String(bindings[4]) : null,
          created_by: bindings[5] ? String(bindings[5]) : null,
          created_at: String(bindings[6]),
        });
      } else if (isTitipanOutConst) {
        data.cashFlow.push({
          id: String(bindings[0]),
          direction: 'out',
          amount: Number(bindings[1]),
          category: 'PEMBAYARAN_TITIPAN_SHU',
          reference_id: bindings[2] ? String(bindings[2]) : null,
          description: bindings[3] ? String(bindings[3]) : null,
          transaction_date: bindings[4] ? String(bindings[4]) : null,
          created_by: bindings[5] ? String(bindings[5]) : null,
          created_at: String(bindings[6]),
        });
      } else {
        data.cashFlow.push({
          id: String(bindings[0]),
          direction: String(bindings[1]) as 'in' | 'out',
          amount: Number(bindings[2]),
          category: 'KOREKSI_TAHUN_LALU',
          reference_id: bindings[3] ? String(bindings[3]) : null,
          description: bindings[4] ? String(bindings[4]) : null,
          transaction_date: bindings[5] ? String(bindings[5]) : null,
          created_by: bindings[6] ? String(bindings[6]) : null,
          created_at: String(bindings[7]),
        });
      }
      return 1;
    }

    if (sql.startsWith('INSERT INTO member_deposits')) {
      data.memberDeposits.push({
        id: String(bindings[0]),
        member_id: String(bindings[1]),
        deposit_type_id: String(bindings[2]),
        deposit_type_code: String(bindings[3]),
        balance: 0,
        total_in_all_time: 0,
        total_out_all_time: 0,
        last_paid_period: null,
        custom_monthly_rate: null,
        status: 'ACTIVE',
        is_terminated: 0,
        monthly_summary_json: '{}',
        yearly_summary_json: '{}',
        created_at: String(bindings[4]),
        updated_at: String(bindings[5]),
      });
      return 1;
    }

    if (sql.startsWith('UPDATE member_deposits SET deposit_type_code')) {
      const id = String(bindings[11]);
      const md = data.memberDeposits.find((d) => d.id === id);
      if (!md) return 0;
      md.deposit_type_code = String(bindings[0]);
      md.balance = Number(bindings[1]);
      md.total_in_all_time = Number(bindings[2]);
      md.total_out_all_time = Number(bindings[3]);
      md.last_paid_period = bindings[4] ? String(bindings[4]) : null;
      md.custom_monthly_rate = bindings[5] !== null && bindings[5] !== undefined ? Number(bindings[5]) : null;
      md.status = String(bindings[6]) as 'ACTIVE' | 'CLOSED';
      md.is_terminated = Number(bindings[7]);
      md.monthly_summary_json = String(bindings[8]);
      md.yearly_summary_json = String(bindings[9]);
      md.updated_at = String(bindings[10]);
      return 1;
    }

    if (sql.startsWith('UPDATE loans SET monthly_summary_json = \'{}\'')) {
      const updatedAt = String(bindings[0]);
      const loanId = String(bindings[1]);
      const loan = data.loans.find((l) => l.id === loanId);
      if (!loan || (loan.monthly_summary_json || '{}') === '{}') return 0;
      loan.monthly_summary_json = '{}';
      loan.updated_at = updatedAt;
      return 1;
    }

    if (sql.startsWith('INSERT INTO prior_year_adjustments')) {
      data.priorYearAdjustments.push({
        id: bindings[0],
        closed_fiscal_year: bindings[1],
        effective_year: bindings[2],
        effective_date: bindings[3],
        adjustment_target: bindings[4],
        direction: bindings[5],
        amount: bindings[6],
        member_id: bindings[7],
        deposit_type_code: bindings[8],
        reference_no: bindings[9],
        reason: bindings[10],
        cash_flow_id: bindings[11],
        deposit_transaction_id: bindings[12],
        created_by: bindings[13],
      });
      return 1;
    }

    if (sql.includes('UPDATE fiscal_monthly_summaries SET needs_recalc = 1')) {
      const updatedAt = String(bindings[0]);
      const fromYear = Number(bindings[1]);
      const fromMonth = Number(bindings[3]);
      for (const row of data.fiscalMonthlySummaries) {
        if (row.fiscal_year > fromYear || (row.fiscal_year === fromYear && row.period_month >= fromMonth)) {
          row.needs_recalc = 1;
          row.updated_at = updatedAt;
        }
      }
      return 1;
    }

    if (sql.includes('INTO sync_versions') || sql.includes('UPDATE sync_versions')) {
      const tableKey = String(bindings[0]);
      data.syncVersions[tableKey] = (data.syncVersions[tableKey] ?? 0) + 1;
      return 1;
    }

    return 1;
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
          const changes = applyWrite(sql, entry.bindings);
          return { success: true, meta: { changes } };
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
        const changes = applyWrite(s._sql, s._bindings);
        results.push({ success: true, meta: { changes } });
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
    id: 'admin-119',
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

function makePostContext(db: D1Database, payload: Record<string, unknown>): Parameters<AppPagesFunction>[0] {
  return {
    request: new Request('https://siskop.test/api/year-end', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
    env: { DB: db, JWT_SECRET: 'test-secret' },
    data: { user: makeAdminUser(), sessionId: 'sess-119' },
    params: {},
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '',
  } as unknown as Parameters<AppPagesFunction>[0];
}

function buildSeedDataset() {
  // Engine 2: active member deposit (Rp 2.000.000, zero deposit_transactions rows)
  let depActive = createDepositEngineState({
    id: 'dep-active-wajib',
    member_id: 'mem-active',
    deposit_type_code: 'WAJIB',
    usage_mode: 'TIDAK_DITARIK',
  });
  depActive = applyDepositIn(depActive, {
    amount: 2_000_000,
    periodKey: '2026-12',
    ref: 'SET-202612',
  });

  // Closed deposit for resigned member
  let depResigned = createDepositEngineState({
    id: 'dep-resigned-belanja',
    member_id: 'mem-resigned',
    deposit_type_code: 'BELANJA',
    usage_mode: 'KHUSUS_BELANJA_POS',
  });
  depResigned = applyDepositIn(depResigned, {
    amount: 1_000_000,
    periodKey: '2026-06',
    ref: 'SET-202606',
  });
  const depResignedClosed = applyDepositClearanceCloseout(
    depResigned,
    '2026-10-15',
    'KLR-20261015-RES'
  ).nextState;

  // Engine 1: active BARANG loan (2.2jt principal = 2jt cost + 200rb markup, 1/2 paid -> margin 100rb, rem 1.1jt)
  let loanActive = createLoanEngineState({
    id: 'loan-active-barang',
    member_id: 'mem-active',
    loan_type_code: 'BARANG',
    principal_amount: 2_200_000,
    tenor_months: 2,
    approval_date: '2026-01-10',
    first_due_period: '2026-02',
  });
  loanActive = applyFifoLoanPayment(loanActive, {
    ref: 'ANG-202602',
    paymentDate: '2026-02-20',
    accountingPeriod: '2026-02',
    method: 'POTONG_GAJI',
  }).nextState;

  // Engine 3: SISA_KLIRING for mem-debt (Rp 100.000) & mem-debt-heavy (Rp 5.000.000)
  const skLight = createFlexibleCreditCycle({
    id: 'fc-sk-light',
    member_id: 'mem-debt',
    credit_type: 'SISA_KLIRING',
    opened_date: '2026-09-10',
    due_date: '2027-03-10',
    initial_amount: 100_000,
    ref: 'KLR-20260910-DEBT',
  });

  return { depActive, depResignedClosed, loanActive, skLight };
}

describe('Phase 119 Plan 8: Year-End RAT Ex-Member SHU, KOMPENSASI_SHU, ACCRUED_PAYABLE, Engine 2 CREDIT_SAVINGS & Loan Pruning', () => {
  it('merges ACTIVE members with PENDING_RAT ex-members (RESIGNED & RESIGNED_DEBT) using frozen JSON & 3-engine balances without duplicates', async () => {
    const { depActive, depResignedClosed, loanActive, skLight } = buildSeedDataset();

    const { db, auditLogTouches, legacyWriteTouches } = createMockDb({
      members: [
        {
          id: 'mem-active',
          nrp: '90001',
          nama: 'Andi Aktif',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
        {
          id: 'mem-resigned',
          nrp: '90002',
          nama: 'Budi Pensiun',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
        },
        {
          id: 'mem-debt',
          nrp: '90003',
          nama: 'Citra Sisa Kliring',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED_DEBT',
        },
        {
          id: 'mem-already-dist',
          nrp: '90004',
          nama: 'Dedi Sudah Terima',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
        },
      ],
      memberDeposits: [
        {
          id: depActive.id,
          member_id: 'mem-active',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: depActive.balance,
          total_in_all_time: depActive.total_in_all_time,
          total_out_all_time: 0,
          last_paid_period: depActive.last_paid_period,
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify(depActive.monthly_summary),
          yearly_summary_json: JSON.stringify(depActive.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
        {
          id: depResignedClosed.id,
          member_id: 'mem-resigned',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 0,
          total_in_all_time: depResignedClosed.total_in_all_time,
          total_out_all_time: depResignedClosed.total_out_all_time,
          last_paid_period: depResignedClosed.last_paid_period,
          custom_monthly_rate: null,
          status: 'CLOSED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify(depResignedClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(depResignedClosed.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-10-15T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: loanActive.id,
          loan_number: 'PB-2026-01',
          member_id: 'mem-active',
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: 2_200_000,
          principal_amount: 2_200_000,
          cost_price: 2_000_000,
          markup_amount: 200_000,
          sisa_pinjaman: loanActive.remaining_principal,
          status: 'active',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          start_date: '2026-02-01',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          updated_at: '2026-02-20T00:00:00.000Z',
          notes: null,
          item_description: 'Laptop',
          remaining_principal: loanActive.remaining_principal,
          paid_principal: loanActive.paid_principal,
          closed_at: null,
          closed_reason: null,
          payment_history_json: JSON.stringify(loanActive.payment_history),
          monthly_summary_json: JSON.stringify(loanActive.monthly_summary),
          yearly_summary_json: JSON.stringify(loanActive.yearly_summary),
        },
      ],
      flexibleCredits: [
        {
          id: skLight.id,
          member_id: skLight.member_id,
          credit_type: skLight.credit_type,
          opened_date: skLight.opened_date,
          last_addition_date: skLight.last_addition_date,
          due_date: skLight.due_date,
          total_principal_accumulated: skLight.total_principal_accumulated,
          total_paid: skLight.total_paid,
          remaining_balance: skLight.remaining_balance,
          addition_count: skLight.addition_count,
          installment_count: skLight.installment_count,
          status: skLight.status,
          closed_at: skLight.closed_at,
          additions_json: JSON.stringify(skLight.additions),
          installments_json: JSON.stringify(skLight.installments),
          monthly_summary_json: JSON.stringify(skLight.monthly_summary),
          yearly_summary_json: JSON.stringify(skLight.yearly_summary),
          created_at: '2026-09-10T00:00:00.000Z',
          updated_at: '2026-09-10T00:00:00.000Z',
        },
      ],
      sales: [
        {
          id: 'sale-pos-1',
          member_id: 'mem-active',
          total_amount: 1_000_000,
          paid_cash: 1_000_000,
          paid_credit: 0,
          sale_status: 'completed',
          transaction_date: '2026-05-01',
          period_year: 2026,
          period_month: 5,
          created_at: '2026-05-01T10:00:00.000Z',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-pos-1',
          qty: 1,
          item_buy_price: 400_000,
          master_buy_price: 400_000,
          eff_date: '2026-05-01',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init',
          direction: 'in',
          amount: 10_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal',
          transaction_date: '2026-01-01',
          created_by: 'admin-119',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-pos-1',
          direction: 'in',
          amount: 1_000_000,
          category: 'PENJUALAN_TUNAI',
          reference_id: 'sale-pos-1',
          description: 'POS Tunai',
          transaction_date: '2026-05-01',
          created_by: 'admin-119',
          created_at: '2026-05-01T10:00:00.000Z',
        },
      ],
      monthlyClosings: [{ fiscal_year: 2026, period_month: 10, cutoff_date: '2026-10-31' }],
      monthlyMemberSummaries: [
        {
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'mem-active',
          member_nrp: '90001',
          member_name: 'Andi Aktif',
          member_status: 'ACTIVE',
          closing_savings_total: 2_000_000,
          ytd_shopping: 1_000_000,
          ytd_loan_margin: 100_000,
        },
        {
          // Even if exit month snapshot exists, must NOT duplicate mem-resigned or override frozen basis
          fiscal_year: 2026,
          period_month: 10,
          member_id: 'mem-resigned',
          member_nrp: '90002',
          member_name: 'Budi Pensiun',
          member_status: 'RESIGNED',
          closing_savings_total: 0,
          ytd_shopping: 0,
          ytd_loan_margin: 0,
        },
      ],
      memberSettlements: [
        {
          id: 'set-resigned',
          member_id: 'mem-resigned',
          settlement_date: '2026-10-15',
          settlement_type: 'SURPLUS',
          residual_credit_id: null,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({
            pokok: 100_000,
            wajib: 500_000,
            belanja: 400_000,
            lebaran: 0,
            other: 0,
            total: 1_000_000,
          }),
          shu_basis_usaha_json: JSON.stringify({
            ytd_shopping: 500_000,
            ytd_loan_margin: 100_000,
            ytd_loan_principal_paid: 1_000_000,
          }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-10-15T10:00:00.000Z',
          updated_at: '2026-10-15T10:00:00.000Z',
        },
        {
          id: 'set-debt',
          member_id: 'mem-debt',
          settlement_date: '2026-09-10',
          settlement_type: 'DEFICIT_INSTALLMENT',
          residual_credit_id: skLight.id,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({
            pokok: 200_000,
            wajib: 800_000,
            belanja: 0,
            lebaran: 0,
            other: 0,
            total: 1_000_000,
          }),
          shu_basis_usaha_json: JSON.stringify({
            ytd_shopping: 400_000,
            ytd_loan_margin: 0,
            ytd_loan_principal_paid: 0,
          }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-09-10T10:00:00.000Z',
          updated_at: '2026-09-10T10:00:00.000Z',
        },
        {
          id: 'set-already-dist',
          member_id: 'mem-already-dist',
          settlement_date: '2026-04-01',
          settlement_type: 'SURPLUS',
          residual_credit_id: null,
          shu_eligible_year: 2026,
          shu_status: 'DISTRIBUTED',
          shu_basis_savings_json: JSON.stringify({ total: 9_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 9_000_000, ytd_loan_margin: 0 }),
          shu_closing_id: 'other-closing',
          shu_distributed_amount: 500_000,
          shu_compensated_amount: 0,
          shu_payout_mode: 'CASH_PAYOUT',
          created_at: '2026-04-01T10:00:00.000Z',
          updated_at: '2026-04-01T10:00:00.000Z',
        },
      ],
    });

    const preview = await computeYearEndPreviewD1(db, 2026);

    expect(preview.closingMemberSavings).toBe(2_000_000);
    expect(preview.closingLoanReceivable).toBe(1_200_000); // 1.1jt Engine 1 loan + 100rb SISA_KLIRING
    expect(preview.goodsFinancingMargin).toBe(100_000);
    expect(preview.netShuAmount).toBe(700_000); // grossProfit 600k + margin 100k
    expect(preview.totalAllMembersSavings).toBe(4_000_000); // 2jt + 1jt + 1jt
    expect(preview.totalAllMembersTransactions).toBe(2_100_000); // 1.1jt + 600k + 400k
    expect(preview.exMemberCount).toBe(2);
    expect(preview.memberRows).toHaveLength(3);
    expect(preview.memberRows.find((r) => r.memberId === 'mem-already-dist')).toBeUndefined();

    const resignedRow = preview.memberRows.find((r) => r.memberId === 'mem-resigned')!;
    expect(resignedRow.isExMember).toBe(true);
    expect(resignedRow.memberStatus).toBe('RESIGNED');
    expect(resignedRow.settlementId).toBe('set-resigned');
    expect(resignedRow.totalSavingsContribution).toBe(1_000_000);
    expect(resignedRow.totalTransactionContribution).toBe(600_000);
    expect(resignedRow.sisaKliringDeduction).toBe(0);

    const debtRow = preview.memberRows.find((r) => r.memberId === 'mem-debt')!;
    expect(debtRow.isExMember).toBe(true);
    expect(debtRow.memberStatus).toBe('RESIGNED_DEBT');
    expect(debtRow.activeSisaKliring).toBe(100_000);
    expect(debtRow.sisaKliringDeduction).toBe(Math.min(debtRow.totalShuReceived, 100_000));
    expect(debtRow.remainingSisaKliringAfterShu).toBe(
      Math.max(0, 100_000 - (debtRow.sisaKliringDeduction ?? 0))
    );
    expect(debtRow.netShuPayable).toBe(
      Math.max(0, debtRow.totalShuReceived - (debtRow.sisaKliringDeduction ?? 0))
    );

    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });

  it('executes KOMPENSASI_SHU on SISA_KLIRING (0 cash_flow for offset), upgrades RESIGNED_DEBT -> RESIGNED when cleared, updates member_settlements, and excludes in Y+1', async () => {
    const { depActive, loanActive, skLight } = buildSeedDataset();
    const skHeavy = createFlexibleCreditCycle({
      id: 'fc-sk-heavy',
      member_id: 'mem-debt-heavy',
      credit_type: 'SISA_KLIRING',
      opened_date: '2026-08-01',
      due_date: '2027-02-01',
      initial_amount: 5_000_000,
      ref: 'KLR-20260801-HVY',
    });

    const { db, data, auditLogTouches, legacyWriteTouches } = createMockDb({
      members: [
        {
          id: 'mem-active',
          nrp: '90001',
          nama: 'Andi Aktif',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
        {
          id: 'mem-debt',
          nrp: '90003',
          nama: 'Citra Lunas SHU',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED_DEBT',
        },
        {
          id: 'mem-debt-heavy',
          nrp: '90005',
          nama: 'Eko Masih Cicil',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED_DEBT',
        },
      ],
      memberDeposits: [
        {
          id: depActive.id,
          member_id: 'mem-active',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: depActive.balance,
          total_in_all_time: depActive.total_in_all_time,
          total_out_all_time: 0,
          last_paid_period: depActive.last_paid_period,
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify(depActive.monthly_summary),
          yearly_summary_json: JSON.stringify(depActive.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      loans: [
        {
          id: loanActive.id,
          loan_number: 'PB-2026-01',
          member_id: 'mem-active',
          refinanced_loan_id: null,
          topup_settlement_amount: null,
          amount: 2_200_000,
          principal_amount: 2_200_000,
          cost_price: 2_000_000,
          markup_amount: 200_000,
          sisa_pinjaman: loanActive.remaining_principal,
          status: 'active',
          transaction_date: '2026-01-10',
          disbursed_at: '2026-01-10',
          start_date: '2026-02-01',
          approved_at: '2026-01-10',
          created_at: '2026-01-10T00:00:00.000Z',
          updated_at: '2026-02-20T00:00:00.000Z',
          notes: null,
          item_description: 'Laptop',
          remaining_principal: loanActive.remaining_principal,
          paid_principal: loanActive.paid_principal,
          closed_at: null,
          closed_reason: null,
          payment_history_json: JSON.stringify(loanActive.payment_history),
          monthly_summary_json: JSON.stringify(loanActive.monthly_summary),
          yearly_summary_json: JSON.stringify(loanActive.yearly_summary),
        },
      ],
      flexibleCredits: [
        {
          id: skLight.id,
          member_id: skLight.member_id,
          credit_type: 'SISA_KLIRING',
          opened_date: skLight.opened_date,
          last_addition_date: skLight.last_addition_date,
          due_date: skLight.due_date,
          total_principal_accumulated: skLight.total_principal_accumulated,
          total_paid: 0,
          remaining_balance: 100_000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify(skLight.additions),
          installments_json: '[]',
          monthly_summary_json: JSON.stringify(skLight.monthly_summary),
          yearly_summary_json: JSON.stringify(skLight.yearly_summary),
          created_at: '2026-09-10T00:00:00.000Z',
          updated_at: '2026-09-10T00:00:00.000Z',
        },
        {
          id: skHeavy.id,
          member_id: skHeavy.member_id,
          credit_type: 'SISA_KLIRING',
          opened_date: skHeavy.opened_date,
          last_addition_date: skHeavy.last_addition_date,
          due_date: skHeavy.due_date,
          total_principal_accumulated: skHeavy.total_principal_accumulated,
          total_paid: 0,
          remaining_balance: 5_000_000,
          addition_count: 1,
          installment_count: 0,
          status: 'ACTIVE',
          closed_at: null,
          additions_json: JSON.stringify(skHeavy.additions),
          installments_json: '[]',
          monthly_summary_json: JSON.stringify(skHeavy.monthly_summary),
          yearly_summary_json: JSON.stringify(skHeavy.yearly_summary),
          created_at: '2026-08-01T00:00:00.000Z',
          updated_at: '2026-08-01T00:00:00.000Z',
        },
      ],
      sales: [
        {
          id: 'sale-big',
          member_id: 'mem-active',
          total_amount: 10_000_000,
          paid_cash: 10_000_000,
          paid_credit: 0,
          sale_status: 'completed',
          transaction_date: '2026-05-01',
          period_year: 2026,
          period_month: 5,
          created_at: '2026-05-01T10:00:00.000Z',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-big',
          qty: 1,
          item_buy_price: 5_100_000,
          master_buy_price: 5_100_000,
          eff_date: '2026-05-01',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init',
          direction: 'in',
          amount: 20_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal',
          transaction_date: '2026-01-01',
          created_by: 'admin-119',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-pos-big',
          direction: 'in',
          amount: 10_000_000,
          category: 'PENJUALAN_TUNAI',
          reference_id: 'sale-big',
          description: 'POS Tunai',
          transaction_date: '2026-05-01',
          created_by: 'admin-119',
          created_at: '2026-05-01T10:00:00.000Z',
        },
      ],
      memberSettlements: [
        {
          id: 'set-debt-light',
          member_id: 'mem-debt',
          settlement_date: '2026-09-10',
          settlement_type: 'DEFICIT_INSTALLMENT',
          residual_credit_id: skLight.id,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({ total: 1_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 1_000_000, ytd_loan_margin: 0 }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-09-10T10:00:00.000Z',
          updated_at: '2026-09-10T10:00:00.000Z',
        },
        {
          id: 'set-debt-heavy',
          member_id: 'mem-debt-heavy',
          settlement_date: '2026-08-01',
          settlement_type: 'DEFICIT_INSTALLMENT',
          residual_credit_id: skHeavy.id,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({ total: 1_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 0, ytd_loan_margin: 0 }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-08-01T10:00:00.000Z',
          updated_at: '2026-08-01T10:00:00.000Z',
        },
      ],
    });

    // Net SHU = (10jt - 5.1jt) + 100k = 5jt; memberShuTotal = 55% * 5jt = 2.75jt
    const result = await executeYearEndClosingD1(db, makeAdminUser(), {
      fiscalYear: 2026,
      payout_method: 'CASH_PAYOUT',
    });

    const lightRow = result.preview.memberRows.find((r) => r.memberId === 'mem-debt')!;
    const heavyRow = result.preview.memberRows.find((r) => r.memberId === 'mem-debt-heavy')!;
    expect(lightRow.totalShuReceived).toBeGreaterThan(100_000);
    expect(lightRow.sisaKliringDeduction).toBe(100_000);
    expect(lightRow.netShuPayable).toBe(lightRow.totalShuReceived - 100_000);

    expect(heavyRow.totalShuReceived).toBeGreaterThan(0);
    expect(heavyRow.totalShuReceived).toBeLessThan(5_000_000);
    expect(heavyRow.sisaKliringDeduction).toBe(heavyRow.totalShuReceived);
    expect(heavyRow.netShuPayable).toBe(0);

    // Light SISA_KLIRING closed to PAID -> member atomically upgraded RESIGNED_DEBT -> RESIGNED + sync_versions bumped
    const fcLightAfter = data.flexibleCredits.find((c) => c.id === skLight.id)!;
    expect(fcLightAfter.status).toBe('PAID');
    expect(fcLightAfter.remaining_balance).toBe(0);
    const lightInst = JSON.parse(fcLightAfter.installments_json) as Array<{ method: string; amount: number; ref: string }>;
    expect(lightInst[0]?.method).toBe('KOMPENSASI_SHU');
    expect(lightInst[0]?.amount).toBe(100_000);
    expect(lightInst[0]?.ref).toMatch(/^SHU-SK-2026-/);

    const memLightAfter = data.members.find((m) => m.id === 'mem-debt')!;
    expect(memLightAfter.membership_status).toBe('RESIGNED');
    expect(memLightAfter.status).toBe('nonaktif');
    expect(data.syncVersions.anggota).toBe(2);
    expect(data.syncVersions.flexible_credits).toBe(2);

    // Heavy SISA_KLIRING partially offset -> stays RESIGNED_DEBT
    const fcHeavyAfter = data.flexibleCredits.find((c) => c.id === skHeavy.id)!;
    expect(fcHeavyAfter.status).toBe('ACTIVE');
    expect(fcHeavyAfter.remaining_balance).toBe(5_000_000 - heavyRow.totalShuReceived);
    const memHeavyAfter = data.members.find((m) => m.id === 'mem-debt-heavy')!;
    expect(memHeavyAfter.membership_status).toBe('RESIGNED_DEBT');

    // member_settlements updated cleanly
    const setLightAfter = data.memberSettlements.find((s) => s.id === 'set-debt-light')!;
    expect(setLightAfter.shu_status).toBe('DISTRIBUTED');
    expect(setLightAfter.shu_compensated_amount).toBe(100_000);
    expect(setLightAfter.shu_distributed_amount).toBe(lightRow.netShuPayable);

    const setHeavyAfter = data.memberSettlements.find((s) => s.id === 'set-debt-heavy')!;
    expect(setHeavyAfter.shu_status).toBe('COMPENSATED_TO_DEBT');
    expect(setHeavyAfter.shu_payout_mode).toBe('OFFSET_TO_DEBT');
    expect(setHeavyAfter.shu_compensated_amount).toBe(heavyRow.totalShuReceived);
    expect(setHeavyAfter.shu_distributed_amount).toBe(0);

    // 0 cash_flow rows written for SISA_KLIRING offsets; single PEMBAGIAN_SHU_RAT row for net cash out
    const ratCf = data.cashFlow.filter((c) => c.category === 'PEMBAGIAN_SHU_RAT');
    expect(ratCf).toHaveLength(1);
    const expectedOffset = 100_000 + heavyRow.totalShuReceived;
    expect(result.totalSisaKliringOffset).toBe(expectedOffset);
    expect(ratCf[0]!.amount).toBe(result.netCashShuOut);
    expect(ratCf[0]!.amount).toBe(result.preview.totalDistributedToMembers - expectedOffset);

    // Year Y+1 RAT preview MUST NOT re-include 2026 ex-members
    const preview2027 = await computeYearEndPreviewD1(db, 2027);
    expect(preview2027.exMemberCount).toBe(0);
    expect(preview2027.memberRows.find((r) => r.memberId === 'mem-debt')).toBeUndefined();
    expect(preview2027.memberRows.find((r) => r.memberId === 'mem-debt-heavy')).toBeUndefined();

    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });

  it('tracks Titipan SHU Belum Diambil (ACCRUED_PAYABLE) in fiscal_year_closings with 0 cash_flow, and settles later via claim_accrued_shu', async () => {
    const { depActive } = buildSeedDataset();

    const { db, data, auditLogTouches, legacyWriteTouches } = createMockDb({
      members: [
        {
          id: 'mem-active',
          nrp: '90001',
          nama: 'Andi Aktif',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
        {
          id: 'mem-resigned',
          nrp: '90002',
          nama: 'Budi Pensiun',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
        },
      ],
      memberDeposits: [
        {
          id: depActive.id,
          member_id: 'mem-active',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: depActive.balance,
          total_in_all_time: depActive.total_in_all_time,
          total_out_all_time: 0,
          last_paid_period: depActive.last_paid_period,
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify(depActive.monthly_summary),
          yearly_summary_json: JSON.stringify(depActive.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
      ],
      sales: [
        {
          id: 'sale-1',
          member_id: 'mem-active',
          total_amount: 4_000_000,
          paid_cash: 4_000_000,
          paid_credit: 0,
          sale_status: 'completed',
          transaction_date: '2026-04-01',
          period_year: 2026,
          period_month: 4,
          created_at: '2026-04-01T10:00:00.000Z',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-1',
          qty: 1,
          item_buy_price: 2_000_000,
          master_buy_price: 2_000_000,
          eff_date: '2026-04-01',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init',
          direction: 'in',
          amount: 10_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal',
          transaction_date: '2026-01-01',
          created_by: 'admin-119',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'cf-sale-1',
          direction: 'in',
          amount: 4_000_000,
          category: 'PENJUALAN_TUNAI',
          reference_id: 'sale-1',
          description: 'POS Tunai',
          transaction_date: '2026-04-01',
          created_by: 'admin-119',
          created_at: '2026-04-01T10:00:00.000Z',
        },
      ],
      memberSettlements: [
        {
          id: 'set-resigned',
          member_id: 'mem-resigned',
          settlement_date: '2026-09-01',
          settlement_type: 'SURPLUS',
          residual_credit_id: null,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({ total: 2_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 0, ytd_loan_margin: 0 }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-09-01T10:00:00.000Z',
          updated_at: '2026-09-01T10:00:00.000Z',
        },
      ],
      fiscalMonthlySummaries: [
        { fiscal_year: 2026, period_month: 12, needs_recalc: 0, updated_at: '2026-12-31T00:00:00.000Z' },
        { fiscal_year: 2027, period_month: 2, needs_recalc: 0, updated_at: '2027-02-01T00:00:00.000Z' },
      ],
    });

    const closeRes = await executeYearEndClosingD1(db, makeAdminUser(), {
      fiscalYear: 2026,
      payout_method: 'CASH_PAYOUT',
      options: { exMemberUnclaimedShuMode: 'ACCRUED_PAYABLE' },
    });

    const activeRow = closeRes.preview.memberRows.find((r) => r.memberId === 'mem-active')!;
    const resignedRow = closeRes.preview.memberRows.find((r) => r.memberId === 'mem-resigned')!;
    expect(activeRow.payoutStatus).toBe('PAID');
    expect(resignedRow.payoutStatus).toBe('ACCRUED_PAYABLE');
    expect(closeRes.shuAccruedPayable).toBe(resignedRow.totalShuReceived);
    expect(closeRes.closingRecord?.shu_accrued_payable).toBe(resignedRow.totalShuReceived);

    const setResigned = data.memberSettlements.find((s) => s.id === 'set-resigned')!;
    expect(setResigned.shu_status).toBe('ACCRUED_PAYABLE');
    expect(setResigned.shu_payout_mode).toBe('ACCRUED_PAYABLE');
    expect(setResigned.shu_distributed_amount).toBe(resignedRow.totalShuReceived);

    // Cash outflow at closing ONLY pays active member, NOT accrued ex-member SHU
    const ratCf = data.cashFlow.filter((c) => c.category === 'PEMBAGIAN_SHU_RAT');
    expect(ratCf).toHaveLength(1);
    expect(ratCf[0]!.amount).toBe(activeRow.totalShuReceived);

    // Passiva liability before claim
    const accruedDec2026 = computeShuAccruedPayableAsOf({
      closedYearClosings: data.fiscalYearClosings,
      titipanShuCashFlows: data.cashFlow,
      endDate: '2026-12-31',
    });
    expect(accruedDec2026).toBe(resignedRow.totalShuReceived);

    // Closed preview before claim shows ACCRUED_PAYABLE & shuAccruedPayable
    const closedPreviewBeforeClaim = await computeYearEndPreviewD1(db, 2026);
    expect(closedPreviewBeforeClaim.isClosed).toBe(true);
    expect(closedPreviewBeforeClaim.shuAccruedPayable).toBe(resignedRow.totalShuReceived);
    expect(
      closedPreviewBeforeClaim.memberRows.find((r) => r.memberId === 'mem-resigned')?.payoutStatus
    ).toBe('ACCRUED_PAYABLE');

    // Claim accrued SHU later via POST claim_accrued_shu
    const claimHttpRes = await yearEndPost(
      makePostContext(db, {
        action: 'claim_accrued_shu',
        fiscal_year: 2026,
        member_id: 'mem-resigned',
        claim_date: '2027-02-15',
      })
    );
    expect(claimHttpRes.status).toBe(200);
    const claimBody = (await claimHttpRes.json()) as {
      success: boolean;
      claim: { amount_paid: number; payout_status: string; shu_status: string; claim_date: string };
    };
    expect(claimBody.success).toBe(true);
    expect(claimBody.claim.amount_paid).toBe(resignedRow.totalShuReceived);
    expect(claimBody.claim.payout_status).toBe('PAID');
    expect(claimBody.claim.shu_status).toBe('DISTRIBUTED');

    // Verify PEMBAYARAN_TITIPAN_SHU cash_flow, distribution status, settlement status, dirty flag, & Passiva balance
    const claimCf = data.cashFlow.filter((c) => c.category === 'PEMBAYARAN_TITIPAN_SHU');
    expect(claimCf).toHaveLength(1);
    expect(claimCf[0]!.direction).toBe('out');
    expect(claimCf[0]!.amount).toBe(resignedRow.totalShuReceived);
    expect(claimCf[0]!.reference_id).toBe('set-resigned');
    expect(claimCf[0]!.transaction_date).toBe('2027-02-15');

    expect(
      data.shuMemberDistributions.find((d) => d.member_id === 'mem-resigned')?.payout_status
    ).toBe('PAID');
    expect(setResigned.shu_status).toBe('DISTRIBUTED');
    expect(data.fiscalMonthlySummaries.find((f) => f.fiscal_year === 2027 && f.period_month === 2)?.needs_recalc).toBe(1);

    // Historical Dec 2026 remains accurate, Feb 2027 drops to 0 (no double subtraction)
    expect(
      computeShuAccruedPayableAsOf({
        closedYearClosings: data.fiscalYearClosings,
        titipanShuCashFlows: data.cashFlow,
        endDate: '2026-12-31',
      })
    ).toBe(resignedRow.totalShuReceived);
    expect(
      computeShuAccruedPayableAsOf({
        closedYearClosings: data.fiscalYearClosings,
        titipanShuCashFlows: data.cashFlow,
        endDate: '2027-02-28',
      })
    ).toBe(0);

    // Duplicate claim rejected with 409
    const dupRes = await yearEndPost(
      makePostContext(db, {
        action: 'claim_accrued_shu',
        fiscal_year: 2026,
        member_id: 'mem-resigned',
        claim_date: '2027-02-20',
      })
    );
    expect(dupRes.status).toBe(409);

    // Closed preview after claim shows PAID & 0 remaining shuAccruedPayable (while closingRecord keeps snapshot)
    const closedPreviewAfterClaim = await computeYearEndPreviewD1(db, 2026);
    expect(closedPreviewAfterClaim.shuAccruedPayable).toBe(0);
    expect(closedPreviewAfterClaim.closingRecord?.shu_accrued_payable).toBe(
      resignedRow.totalShuReceived
    );
    expect(
      closedPreviewAfterClaim.memberRows.find((r) => r.memberId === 'mem-resigned')?.payoutStatus
    ).toBe('PAID');

    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });

  it('credits ACTIVE members via Engine 2 member_deposits for CREDIT_SAVINGS and prior_adjustment with 0 deposit_transactions writes, without crediting closed ex-member accounts', async () => {
    const { depActive, depResignedClosed } = buildSeedDataset();

    const { db, data, auditLogTouches, legacyWriteTouches } = createMockDb({
      members: [
        {
          id: 'mem-active',
          nrp: '90001',
          nama: 'Andi Aktif',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
        {
          id: 'mem-resigned',
          nrp: '90002',
          nama: 'Budi Pensiun',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'nonaktif',
          membership_status: 'RESIGNED',
        },
      ],
      memberDeposits: [
        {
          id: depActive.id,
          member_id: 'mem-active',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: depActive.balance,
          total_in_all_time: depActive.total_in_all_time,
          total_out_all_time: 0,
          last_paid_period: depActive.last_paid_period,
          custom_monthly_rate: null,
          status: 'ACTIVE',
          is_terminated: 0,
          monthly_summary_json: JSON.stringify(depActive.monthly_summary),
          yearly_summary_json: JSON.stringify(depActive.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
        {
          id: depResignedClosed.id,
          member_id: 'mem-resigned',
          deposit_type_id: 'dt-belanja',
          deposit_type_code: 'BELANJA',
          balance: 0,
          total_in_all_time: depResignedClosed.total_in_all_time,
          total_out_all_time: depResignedClosed.total_out_all_time,
          last_paid_period: depResignedClosed.last_paid_period,
          custom_monthly_rate: null,
          status: 'CLOSED',
          is_terminated: 1,
          monthly_summary_json: JSON.stringify(depResignedClosed.monthly_summary),
          yearly_summary_json: JSON.stringify(depResignedClosed.yearly_summary),
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-10-15T00:00:00.000Z',
        },
      ],
      sales: [
        {
          id: 'sale-1',
          member_id: 'mem-active',
          total_amount: 4_000_000,
          paid_cash: 4_000_000,
          paid_credit: 0,
          sale_status: 'completed',
          transaction_date: '2026-04-01',
          period_year: 2026,
          period_month: 4,
          created_at: '2026-04-01T10:00:00.000Z',
        },
      ],
      saleItems: [
        {
          sale_id: 'sale-1',
          qty: 1,
          item_buy_price: 2_000_000,
          master_buy_price: 2_000_000,
          eff_date: '2026-04-01',
        },
      ],
      cashFlow: [
        {
          id: 'cf-init',
          direction: 'in',
          amount: 10_000_000,
          category: 'SALDO_AWAL_SIMPANAN',
          reference_id: null,
          description: 'Saldo Awal',
          transaction_date: '2026-01-01',
          created_by: 'admin-119',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      memberSettlements: [
        {
          id: 'set-resigned',
          member_id: 'mem-resigned',
          settlement_date: '2026-09-01',
          settlement_type: 'SURPLUS',
          residual_credit_id: null,
          shu_eligible_year: 2026,
          shu_status: 'PENDING_RAT',
          shu_basis_savings_json: JSON.stringify({ total: 2_000_000 }),
          shu_basis_usaha_json: JSON.stringify({ ytd_shopping: 0, ytd_loan_margin: 0 }),
          shu_closing_id: null,
          shu_distributed_amount: 0,
          shu_compensated_amount: 0,
          shu_payout_mode: null,
          created_at: '2026-09-01T10:00:00.000Z',
          updated_at: '2026-09-01T10:00:00.000Z',
        },
      ],
    });

    const closeRes = await executeYearEndClosingD1(db, makeAdminUser(), {
      fiscalYear: 2026,
      payout_method: 'CREDIT_SAVINGS',
      target_deposit_type_code: 'BELANJA',
      options: { exMemberUnclaimedShuMode: 'CASH_PAYOUT' },
    });

    const activeRow = closeRes.preview.memberRows.find((r) => r.memberId === 'mem-active')!;
    const resignedRow = closeRes.preview.memberRows.find((r) => r.memberId === 'mem-resigned')!;

    expect(closeRes.creditedSavingsCount).toBe(1);
    expect(data.depositTransactions).toHaveLength(0);
    expect(data.syncVersions.member_deposits).toBe(2);

    // Active member BELANJA row created and credited via Engine 2 JSON
    const activeBelanja = data.memberDeposits.find(
      (d) => d.member_id === 'mem-active' && d.deposit_type_code === 'BELANJA'
    )!;
    expect(activeBelanja).toBeDefined();
    expect(activeBelanja.status).toBe('ACTIVE');
    expect(activeBelanja.balance).toBe(activeRow.totalShuReceived);
    const activeMonthly = parseDepositSummaryJson(activeBelanja.monthly_summary_json);
    expect(activeMonthly['2026-12']?.in).toBe(activeRow.totalShuReceived);
    expect(activeMonthly['2026-12']?.end_bal).toBe(activeRow.totalShuReceived);
    expect(activeMonthly['2026-12']?.paid).toBe(false);
    const activeYearly = parseDepositYearlySummaryJson(activeBelanja.yearly_summary_json);
    expect(activeYearly['2026']?.in).toBe(activeRow.totalShuReceived);

    // Ex-member closed BELANJA account untouched (stays 0 & CLOSED), paid cash instead
    const resignedBelanja = data.memberDeposits.find((d) => d.id === depResignedClosed.id)!;
    expect(resignedBelanja.status).toBe('CLOSED');
    expect(resignedBelanja.balance).toBe(0);
    const exCashCf = data.cashFlow.filter((c) => c.category === 'PEMBAGIAN_SHU_RAT');
    expect(exCashCf).toHaveLength(1);
    expect(exCashCf[0]!.amount).toBe(resignedRow.totalShuReceived);

    // Prior-year adjustment MEMBER_SAVINGS also uses Engine 2 without writing deposit_transactions
    const adjRes = await yearEndPost(
      makePostContext(db, {
        action: 'prior_adjustment',
        closedFiscalYear: 2026,
        adjustmentTarget: 'MEMBER_SAVINGS',
        direction: 'INCREASE',
        memberId: 'mem-active',
        depositTypeCode: 'BELANJA',
        amount: 50_000,
        referenceNo: 'BA-KOREKSI-01',
        reason: 'Penyesuaian awal tahun 2027',
      })
    );
    expect(adjRes.status).toBe(201);
    expect(data.depositTransactions).toHaveLength(0);
    expect(activeBelanja.balance).toBe(activeRow.totalShuReceived + 50_000);
    const adjMonthly = parseDepositSummaryJson(activeBelanja.monthly_summary_json);
    expect(adjMonthly['2027-01']?.in).toBe(50_000);
    expect(adjMonthly['2027-01']?.end_bal).toBe(activeRow.totalShuReceived + 50_000);

    // Prior-year adjustment DECREASE also updates Engine 2 without deposit_transactions
    const adjDecRes = await yearEndPost(
      makePostContext(db, {
        action: 'prior_adjustment',
        closedFiscalYear: 2026,
        adjustmentTarget: 'MEMBER_SAVINGS',
        direction: 'DECREASE',
        memberId: 'mem-active',
        depositTypeCode: 'BELANJA',
        amount: 20_000,
        referenceNo: 'BA-KOREKSI-02',
        reason: 'Koreksi pengurangan awal tahun 2027',
      })
    );
    expect(adjDecRes.status).toBe(201);
    expect(data.depositTransactions).toHaveLength(0);
    expect(activeBelanja.balance).toBe(activeRow.totalShuReceived + 30_000);
    const adjDecMonthly = parseDepositSummaryJson(activeBelanja.monthly_summary_json);
    expect(adjDecMonthly['2027-01']?.out).toBe(20_000);
    expect(adjDecMonthly['2027-01']?.end_bal).toBe(activeRow.totalShuReceived + 30_000);

    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });

  it('prunes monthly_summary_json on paid loans in approval years with 0 active loans while keeping yearly_summary_json intact', async () => {
    // 2025 paid loan (no active loans in 2025 -> candidate)
    let loan2025 = createLoanEngineState({
      id: 'loan-2025-paid',
      member_id: 'mem-active',
      loan_type_code: 'REGULER',
      principal_amount: 1_000_000,
      tenor_months: 1,
      approval_date: '2025-02-10',
      first_due_period: '2025-03',
    });
    loan2025 = applyFifoLoanPayment(loan2025, {
      ref: 'ANG-202503',
      paymentDate: '2025-03-15',
      accountingPeriod: '2025-03',
      method: 'POTONG_GAJI',
    }).nextState;

    // 2026 paid loan (no active loans in 2026 -> candidate)
    let loan2026 = createLoanEngineState({
      id: 'loan-2026-paid',
      member_id: 'mem-active',
      loan_type_code: 'REGULER',
      principal_amount: 1_200_000,
      tenor_months: 1,
      approval_date: '2026-03-10',
      first_due_period: '2026-04',
    });
    loan2026 = applyFifoLoanPayment(loan2026, {
      ref: 'ANG-202604',
      paymentDate: '2026-04-15',
      accountingPeriod: '2026-04',
      method: 'POTONG_GAJI',
    }).nextState;

    // 2024 paid loan + 2024 active loan (blocked because 2024 still has 1 active loan)
    let loan2024Paid = createLoanEngineState({
      id: 'loan-2024-paid',
      member_id: 'mem-active',
      loan_type_code: 'REGULER',
      principal_amount: 800_000,
      tenor_months: 1,
      approval_date: '2024-02-01',
      first_due_period: '2024-03',
    });
    loan2024Paid = applyFifoLoanPayment(loan2024Paid, {
      ref: 'ANG-202403',
      paymentDate: '2024-03-10',
      accountingPeriod: '2024-03',
      method: 'POTONG_GAJI',
    }).nextState;
    const loan2024Active = createLoanEngineState({
      id: 'loan-2024-active',
      member_id: 'mem-active',
      loan_type_code: 'REGULER',
      principal_amount: 2_400_000,
      tenor_months: 12,
      approval_date: '2024-05-01',
      first_due_period: '2024-06',
    });

    const toMockLoan = (st: typeof loan2025, num: string): MockLoanRow => ({
      id: st.id,
      loan_number: num,
      member_id: st.member_id,
      refinanced_loan_id: null,
      topup_settlement_amount: null,
      amount: st.principal_amount,
      principal_amount: st.principal_amount,
      cost_price: st.principal_amount,
      markup_amount: 0,
      sisa_pinjaman: st.remaining_principal,
      status: st.status === 'PAID' ? 'paid' : 'active',
      transaction_date: st.approval_date,
      disbursed_at: st.approval_date,
      start_date: st.approval_date,
      approved_at: st.approval_date,
      created_at: `${st.approval_date}T00:00:00.000Z`,
      updated_at: `${st.approval_date}T00:00:00.000Z`,
      notes: null,
      item_description: null,
      remaining_principal: st.remaining_principal,
      paid_principal: st.paid_principal,
      closed_at: st.closed_at,
      closed_reason: st.closed_reason,
      payment_history_json: JSON.stringify(st.payment_history),
      monthly_summary_json: JSON.stringify(st.monthly_summary),
      yearly_summary_json: JSON.stringify(st.yearly_summary),
    });

    const { db, data, auditLogTouches, legacyWriteTouches } = createMockDb({
      members: [
        {
          id: 'mem-active',
          nrp: '90001',
          nama: 'Andi Aktif',
          tanggal_lahir: null,
          nomor_referensi: null,
          satker: 'POLRES',
          status: 'aktif',
          membership_status: 'ACTIVE',
        },
      ],
      loans: [
        toMockLoan(loan2025, 'LN-2025-01'),
        toMockLoan(loan2026, 'LN-2026-01'),
        toMockLoan(loan2024Paid, 'LN-2024-01'),
        toMockLoan(loan2024Active, 'LN-2024-02'),
      ],
    });

    const preview = await computeYearEndPreviewD1(db, 2026);
    expect(preview.prunedLoansCandidateCount).toBe(2);

    const closeRes = await executeYearEndClosingD1(db, makeAdminUser(), {
      fiscalYear: 2026,
      payout_method: 'CASH_PAYOUT',
    });
    expect(closeRes.prunedLoansCount).toBe(2);
    expect(data.syncVersions.active_loans).toBeGreaterThan(1);

    const p2025 = data.loans.find((l) => l.id === 'loan-2025-paid')!;
    const p2026 = data.loans.find((l) => l.id === 'loan-2026-paid')!;
    const p2024 = data.loans.find((l) => l.id === 'loan-2024-paid')!;

    expect(p2025.monthly_summary_json).toBe('{}');
    expect(JSON.parse(p2025.yearly_summary_json)['2025']).toBeDefined();

    expect(p2026.monthly_summary_json).toBe('{}');
    expect(JSON.parse(p2026.yearly_summary_json)['2026']).toBeDefined();

    // 2024 blocked because loan-2024-active is still active
    expect(p2024.monthly_summary_json).not.toBe('{}');

    expect(auditLogTouches).toHaveLength(0);
    expect(legacyWriteTouches).toHaveLength(0);
  });
});
