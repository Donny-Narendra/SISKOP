import { afterEach, describe, expect, it, vi } from 'vitest';
import { getEffectivePeriodDateIso, getTodayJakartaIso } from '../../lib/d1Helpers';
import type { AppPagesFunction, AuthUser } from '../../lib/types';
import { onRequestGet as auditOrphanScanGet } from '../audit-orphan/scan';
import { onRequestPost as posCheckoutPost } from '../pos/checkout';
import { onRequestGet as storeCreditGet } from '../store-credit/index';
import { onRequestDelete as loanDelete, onRequestGet as loanDetailGet } from './[id]';
import { onRequestPost as loanApprovePost } from './[id]/approve';
import { onRequestPost as loanRejectPost } from './[id]/reject';
import { onRequestPost as loansImportPost } from './import';
import { onRequestGet as loansListGet, onRequestPost as loansCreatePost } from './index';
import {
  onRequestGet as pruneSummariesGet,
  onRequestPost as pruneSummariesPost,
} from './prune-summaries';
import {
  onRequestDelete as repaymentsDelete,
  onRequestGet as repaymentsGet,
  onRequestPost as repaymentsPost,
} from './repayments';
import { onRequestPost as revertPendingPost } from './revert-pending';

interface RecordedStatement {
  sql: string;
  bindings: unknown[];
}

interface MemberRow {
  id: string;
  nomor_referensi: string | null;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tanggal_lahir: string | null;
  master_thp: number;
  take_home_pay: number;
  angsuran_lain_lain: number;
  bank_account_number: string | null;
  updated_at: string;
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

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
  default_amount: number;
  usage_mode: string;
  is_active: number;
}

interface MemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code: string;
  balance: number;
  status: string;
  is_terminated: number;
}

interface SaleRow {
  id: string;
  sale_number: string;
  member_id: string | null;
  total_amount: number;
  paid_credit: number;
  sale_status: string;
}

const RUNNING_STATUSES = new Set(['active', 'approved', 'berjalan', 'disbursed']);
const PAID_STATUSES = new Set(['paid', 'paid_off', 'completed']);
const UNAPPROVED_STATUSES = new Set(['pending', 'draft', 'rejected']);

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

function makeStandardLoanTypes(): LoanTypeRow[] {
  return [
    {
      id: 'lt-reguler',
      code: 'REGULER',
      name: 'Pinjaman Reguler',
      max_duration_months: 240,
      financing_scheme: 'CASH_ZERO_INTEREST',
      default_markup_percent: 0,
      is_active: 1,
    },
    {
      id: 'lt-barang',
      code: 'PEMBIAYAAN_BARANG',
      name: 'Pembiayaan Barang',
      max_duration_months: 60,
      financing_scheme: 'GOODS_MARKUP',
      default_markup_percent: 10,
      is_active: 1,
    },
    {
      id: 'lt-bayar-sendiri',
      code: 'BAYAR_SENDIRI',
      name: 'Pinjaman Bayar Sendiri',
      max_duration_months: 60,
      financing_scheme: 'CASH_ZERO_INTEREST',
      default_markup_percent: 0,
      is_active: 1,
    },
    {
      id: 'lt-bssipa',
      code: 'BSSIPA',
      name: 'Bayar Sendiri (Berjadwal/Markup)',
      max_duration_months: 100,
      financing_scheme: 'GOODS_MARKUP',
      default_markup_percent: 0,
      is_active: 1,
    },
  ];
}

function makeMember(id: string, nrp: string, nama: string, overrides?: Partial<MemberRow>): MemberRow {
  return {
    id,
    nomor_referensi: `REF-${nrp}`,
    nrp,
    nama,
    satker: 'POLRES',
    status: 'Aktif',
    membership_status: 'ACTIVE',
    tanggal_lahir: '1990-01-01',
    master_thp: 6_000_000,
    take_home_pay: 6_000_000,
    angsuran_lain_lain: 0,
    bank_account_number: '1234567890',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeLoanRow(overrides: Partial<LoanRow> & Pick<LoanRow, 'id' | 'member_id'>): LoanRow {
  const principal = overrides.principal_amount ?? overrides.amount ?? 12_000_000;
  const tenor = overrides.agreed_tenor_months ?? overrides.tenor ?? 12;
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

function extractSetAssignments(setSql: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inSingleQuote = false;
  for (let i = 0; i < setSql.length; i += 1) {
    const ch = setSql[i]!;
    if (ch === "'" && setSql[i - 1] !== '\\') {
      inSingleQuote = !inSingleQuote;
      current += ch;
      continue;
    }
    if (!inSingleQuote) {
      if (ch === '(') depth += 1;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function createStatefulEngine1Db(seed?: {
  members?: MemberRow[];
  loanTypes?: LoanTypeRow[];
  loans?: LoanRow[];
  cashFlows?: CashFlowRow[];
  products?: ProductRow[];
  depositTypes?: DepositTypeRow[];
  memberDeposits?: MemberDepositRow[];
  sales?: SaleRow[];
}) {
  const members: MemberRow[] = [...(seed?.members ?? [])];
  const loanTypes: LoanTypeRow[] = [...(seed?.loanTypes ?? makeStandardLoanTypes())];
  const loans: LoanRow[] = [...(seed?.loans ?? [])];
  const cashFlows: CashFlowRow[] = [...(seed?.cashFlows ?? [])];
  const products: ProductRow[] = [...(seed?.products ?? [])];
  const depositTypes: DepositTypeRow[] = [...(seed?.depositTypes ?? [])];
  const memberDeposits: MemberDepositRow[] = [...(seed?.memberDeposits ?? [])];
  const sales: SaleRow[] = [...(seed?.sales ?? [])];
  const saleItems: Array<Record<string, unknown>> = [];
  const stockMovements: Array<Record<string, unknown>> = [];
  const storeCreditPlans: Array<Record<string, unknown>> = [];
  const storeCreditSchedules: Array<Record<string, unknown>> = [];
  const storeCreditPayments: Array<Record<string, unknown>> = [];
  const flexibleCredits: Array<Record<string, unknown>> = [];
  const syncVersions = new Map<string, number>();

  const executedSql: RecordedStatement[] = [];
  const batchCalls: RecordedStatement[][] = [];

  const resolveLoanTypeCode = (loan: LoanRow): string => {
    const lt = loanTypes.find((t) => t.id === loan.loan_type_id);
    return String(loan.loan_type_code || lt?.code || 'REGULER').trim().toUpperCase();
  };

  const assertActiveUniqueIndex = (candidate: LoanRow) => {
    if (String(candidate.status || '').trim().toLowerCase() !== 'active') return;
    const targetType = resolveLoanTypeCode(candidate);
    const conflict = loans.find(
      (other) =>
        other.id !== candidate.id &&
        other.member_id === candidate.member_id &&
        String(other.status || '').trim().toLowerCase() === 'active' &&
        resolveLoanTypeCode(other) === targetType
    );
    if (conflict) {
      throw new Error(
        `UNIQUE constraint failed: uq_loans_active_member_type (${candidate.member_id}, ${targetType})`
      );
    }
  };

  const joinLoanRow = (l: LoanRow) => {
    const m = members.find((mem) => mem.id === l.member_id);
    const lt = loanTypes.find((t) => t.id === l.loan_type_id);
    return {
      ...l,
      member_nomor_referensi: m?.nomor_referensi ?? null,
      member_nrp: m?.nrp ?? '',
      member_nama: m?.nama ?? '',
      member_satker: m?.satker ?? null,
      member_status_legacy: m?.status ?? 'Aktif',
      member_membership_status: m?.membership_status ?? 'ACTIVE',
      member_tanggal_lahir: m?.tanggal_lahir ?? null,
      member_master_thp: m?.master_thp ?? 0,
      member_take_home_pay: m?.take_home_pay ?? 0,
      member_angsuran_lain_lain: m?.angsuran_lain_lain ?? 0,
      member_bank_account_number: m?.bank_account_number ?? null,
      lt_code: lt?.code ?? null,
      lt_name: lt?.name ?? null,
      loan_type_name: lt?.name ?? null,
      lt_financing_scheme: lt?.financing_scheme ?? null,
      lt_default_markup_percent: lt?.default_markup_percent ?? 0,
      lt_max_duration_months: lt?.max_duration_months ?? 24,
    };
  };

  const resolveLoanYear = (l: LoanRow): string => {
    const src = l.disbursed_at ?? l.approved_at ?? l.transaction_date ?? l.created_at ?? '';
    return String(src).slice(0, 4);
  };

  const unescapeLike = (raw: unknown): string =>
    String(raw ?? '')
      .replace(/^%|%$/g, '')
      .replace(/\\([%_\\])/g, '$1');

  const executeFirst = (sql: string, bindings: unknown[]): unknown => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, nrp, nama, membership_status FROM anggota WHERE id = ?')) {
      const m = members.find((mem) => mem.id === String(bindings[0] ?? ''));
      return m ? { id: m.id, nrp: m.nrp, nama: m.nama, membership_status: m.membership_status } : null;
    }
    if (norm.startsWith('SELECT id, take_home_pay FROM anggota WHERE id = ?')) {
      const m = members.find((mem) => mem.id === String(bindings[0] ?? ''));
      return m ? { id: m.id, take_home_pay: m.take_home_pay } : null;
    }
    if (norm.includes('FROM anggota WHERE id = ?')) {
      return members.find((mem) => mem.id === String(bindings[0] ?? '')) ?? null;
    }

    if (norm.includes('FROM loan_types WHERE id = ?')) {
      return loanTypes.find((t) => t.id === String(bindings[0] ?? '')) ?? null;
    }
    if (norm.includes('FROM loan_types WHERE UPPER(code) = ?')) {
      const code = String(bindings[0] ?? '').toUpperCase();
      return loanTypes.find((t) => t.code.toUpperCase() === code) ?? null;
    }
    if (norm.includes('FROM loan_types WHERE is_active = 1')) {
      const sorted = loanTypes.filter((t) => t.is_active === 1).sort((a, b) => a.code.localeCompare(b.code));
      return sorted[0] ?? null;
    }

    // checkActiveSameTypeLoan
    if (
      norm.includes('FROM loans l') &&
      (norm.includes("LOWER(l.status) = 'active'") || norm.includes("l.status IN ('active', 'ACTIVE')")) &&
      norm.includes("UPPER(COALESCE(NULLIF(l.loan_type_code, ''), lt.code, '')) = ?")
    ) {
      const memberId = String(bindings[0] ?? '');
      const typeCode = String(bindings[1] ?? '').toUpperCase();
      const excludeId = norm.includes('AND l.id != ?') ? String(bindings[2] ?? '') : '';
      const matched = loans.find(
        (l) =>
          l.member_id === memberId &&
          l.id !== excludeId &&
          l.status.toLowerCase() === 'active' &&
          resolveLoanTypeCode(l) === typeCode
      );
      return matched ? joinLoanRow(matched) : null;
    }

    // activeReplacement check during cancel_pembayaran
    if (norm.includes('FROM loans WHERE refinanced_loan_id = ? AND id != ?')) {
      const refId = String(bindings[0] ?? '');
      const excludeId = String(bindings[1] ?? '');
      const found = loans.find(
        (l) =>
          l.refinanced_loan_id === refId &&
          l.id !== excludeId &&
          RUNNING_STATUSES.has(l.status.toLowerCase())
      );
      return found ? { id: found.id, loan_number: found.loan_number } : null;
    }

    // appendSingleResignCheckStatement
    if (norm.includes('SELECT id FROM loans WHERE member_id = ? AND id != ?')) {
      const memberId = String(bindings[0] ?? '');
      const excludeId = String(bindings[1] ?? '');
      const found = loans.find(
        (l) =>
          l.member_id === memberId &&
          l.id !== excludeId &&
          RUNNING_STATUSES.has(l.status.toLowerCase())
      );
      return found ? { id: found.id } : null;
    }

    // prune-summaries active count
    if (norm.includes('SELECT COUNT(*) AS cnt FROM loans WHERE LOWER(status) IN')) {
      const yr = String(bindings[0] ?? '');
      const cnt = loans.filter(
        (l) => RUNNING_STATUSES.has(l.status.toLowerCase()) && resolveLoanYear(l) === yr
      ).length;
      return { cnt };
    }

    // Single loan lookup (joined or plain)
    if (norm.includes('FROM loans l') && norm.includes('WHERE l.id = ?')) {
      const id = String(bindings[0] ?? '');
      const found = loans.find((l) => l.id === id);
      return found ? joinLoanRow(found) : null;
    }
    if (norm.includes('FROM loans WHERE id = ?')) {
      const id = String(bindings[0] ?? '');
      return loans.find((l) => l.id === id) ?? null;
    }

    if (norm.includes('FROM cash_flow WHERE reference_id = ? AND direction = ?')) {
      const refId = String(bindings[0] ?? '');
      const dir = String(bindings[1] ?? '');
      return cashFlows.find((cf) => cf.reference_id === refId && cf.direction === dir) ?? null;
    }

    // POS & store-credit support
    if (norm.includes('FROM member_deposits md') && norm.includes('KHUSUS_BELANJA_POS')) {
      const memberId = String(bindings[0] ?? '');
      const acc = memberDeposits.find((d) => {
        const dt = depositTypes.find((t) => t.id === d.deposit_type_id);
        return (
          d.member_id === memberId &&
          d.is_terminated === 0 &&
          d.status.toUpperCase() === 'ACTIVE' &&
          (dt?.usage_mode === 'KHUSUS_BELANJA_POS' || d.deposit_type_code === 'BELANJA')
        );
      });
      return acc ? { balance: acc.balance } : null;
    }
    if (norm.includes('COALESCE(SUM(dt.default_amount), 0) AS total_rutin')) {
      const memberId = String(bindings[0] ?? '');
      const total = memberDeposits
        .filter((d) => d.member_id === memberId && d.is_terminated === 0)
        .reduce((sum, d) => {
          const dt = depositTypes.find((t) => t.id === d.deposit_type_id && t.is_active === 1);
          return sum + (dt?.default_amount ?? 0);
        }, 0);
      return { total_rutin: total };
    }
    if (norm.includes('FROM store_credit_installment_plans')) {
      return null;
    }
    if (
      norm.includes('FROM flexible_credits fc') &&
      norm.includes("WHERE fc.member_id = ? AND fc.credit_type = ? AND fc.status = 'ACTIVE'")
    ) {
      const memberId = String(bindings[0] ?? '');
      const creditType = String(bindings[1] ?? '').toUpperCase();
      return (
        flexibleCredits.find(
          (fc) =>
            fc.member_id === memberId &&
            String(fc.credit_type || '').toUpperCase() === creditType &&
            fc.status === 'ACTIVE'
        ) ?? null
      );
    }
    if (norm.includes('COALESCE(SUM(paid_credit), 0) AS total_credit FROM sales')) {
      const memberId = String(bindings[0] ?? '');
      const total = sales
        .filter((s) => s.member_id === memberId && s.paid_credit > 0 && s.sale_status === 'completed')
        .reduce((sum, s) => sum + s.paid_credit, 0);
      return { total_credit: total };
    }
    if (norm.includes('FROM store_credit_payments scp')) {
      return { total_paid: 0 };
    }
    if (norm.includes('FROM cashier_shifts') && norm.includes("status = 'open'")) {
      return { id: 'shift-1' };
    }
    if (norm.includes("SELECT version FROM sync_versions WHERE table_name = 'active_loans'")) {
      return { version: syncVersions.get('active_loans') ?? 0 };
    }
    if (norm.startsWith("SELECT id, loan_number FROM loans WHERE member_id = ? AND status = 'pending' AND loan_type_code = ?")) {
      const targetMemberId = String(bindings[0] ?? '');
      const targetCode = String(bindings[1] ?? '').trim().toUpperCase();
      const found = loans.find(
        (l) =>
          l.member_id === targetMemberId &&
          String(l.status || '').toLowerCase() === 'pending' &&
          String(l.loan_type_code || '').trim().toUpperCase() === targetCode
      );
      return found ? { id: found.id, loan_number: found.loan_number } : null;
    }
    if (norm.includes('FROM fiscal_monthly_summaries')) {
      return null;
    }
    if (norm.includes('AS cnt')) {
      return { cnt: 0 };
    }
    if (norm.includes('AS total_today')) {
      return { total_today: 0 };
    }

    return null;
  };

  const executeAll = (sql: string, bindings: unknown[]): { results: unknown[]; success: true } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    if (norm === 'SELECT status, COUNT(*) AS cnt FROM loans GROUP BY status') {
      const countsMap = new Map<string, number>();
      for (const l of loans) {
        const key = String(l.status ?? '');
        countsMap.set(key, (countsMap.get(key) ?? 0) + 1);
      }
      return {
        results: Array.from(countsMap.entries()).map(([status, cnt]) => ({ status, cnt })),
        success: true,
      };
    }
    if (norm.startsWith('SELECT id, nrp, nama, satker FROM anggota')) {
      return {
        results: members.map((m) => ({ id: m.id, nrp: m.nrp, nama: m.nama, satker: m.satker })),
        success: true,
      };
    }
    if (
      norm.startsWith('SELECT id, nrp, nama, status FROM anggota') ||
      norm.startsWith('SELECT id, nrp, nama, status, membership_status FROM anggota')
    ) {
      return {
        results: members.map((m) => ({
          id: m.id,
          nrp: m.nrp,
          nama: m.nama,
          status: m.status,
          membership_status: m.membership_status,
        })),
        success: true,
      };
    }
    if (norm.startsWith('SELECT id, code, name, financing_scheme FROM loan_types')) {
      return { results: [...loanTypes], success: true };
    }
    if (norm.startsWith('SELECT loan_number FROM loans WHERE loan_number >= ? AND loan_number < ?')) {
      const lower = String(bindings[0] ?? '');
      const upper = String(bindings[1] ?? '');
      const matched = loans
        .filter((l) => {
          const num = String(l.loan_number ?? '');
          return num >= lower && num < upper;
        })
        .sort((a, b) => String(b.loan_number ?? '').localeCompare(String(a.loan_number ?? '')))
        .slice(0, 1)
        .map((l) => ({ loan_number: l.loan_number }));
      return { results: matched, success: true };
    }
    if (norm.startsWith("SELECT id, loan_number FROM loans WHERE member_id = ? AND status = 'pending' AND loan_type_code = ?")) {
      const targetMemberId = String(bindings[0] ?? '');
      const targetCode = String(bindings[1] ?? '').trim().toUpperCase();
      const matched = loans
        .filter(
          (l) =>
            l.member_id === targetMemberId &&
            String(l.status || '').toLowerCase() === 'pending' &&
            String(l.loan_type_code || '').trim().toUpperCase() === targetCode
        )
        .slice(0, 1)
        .map((l) => ({ id: l.id, loan_number: l.loan_number }));
      return { results: matched, success: true };
    }
    if (norm.startsWith('SELECT loan_number FROM loans WHERE loan_number LIKE ?')) {
      const prefix = String(bindings[0] ?? '').replace(/%$/, '');
      return {
        results: loans
          .filter((l) => (l.loan_number ?? '').startsWith(prefix))
          .map((l) => ({ loan_number: l.loan_number })),
        success: true,
      };
    }

    // prune-summaries GET aggregate
    if (norm.includes('AS active_count') && norm.includes('AS prunable_count') && norm.includes('GROUP BY yr')) {
      const byYear = new Map<string, { active: number; paid: number; prunable: number }>();
      for (const l of loans) {
        const yr = resolveLoanYear(l);
        if (!/^\d{4}$/.test(yr)) continue;
        const bucket = byYear.get(yr) ?? { active: 0, paid: 0, prunable: 0 };
        const st = l.status.toLowerCase();
        if (RUNNING_STATUSES.has(st)) bucket.active += 1;
        if (PAID_STATUSES.has(st)) {
          bucket.paid += 1;
          if ((l.monthly_summary_json || '{}') !== '{}') bucket.prunable += 1;
        }
        byYear.set(yr, bucket);
      }
      const results = Array.from(byYear.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .map(([yr, b]) => ({
          yr,
          active_count: b.active,
          paid_count: b.paid,
          prunable_count: b.prunable,
        }));
      return { results, success: true };
    }

    // prune-summaries active years check
    if (norm.includes('SELECT DISTINCT substr') && norm.includes('FROM loans WHERE LOWER(status) IN')) {
      const years = new Set<string>();
      for (const l of loans) {
        if (RUNNING_STATUSES.has(l.status.toLowerCase())) {
          const yr = resolveLoanYear(l);
          if (/^\d{4}$/.test(yr)) years.add(yr);
        }
      }
      return { results: Array.from(years).map((yr) => ({ yr })), success: true };
    }

    // prune-summaries consolidated 1-pass read (active + paid)
    if (
      norm.includes('FROM loans WHERE status IN (') &&
      norm.includes("'active', 'ACTIVE'") &&
      norm.includes("'paid', 'PAID'") &&
      norm.includes('monthly_summary_json')
    ) {
      const matched = loans.filter((l) => {
        const st = l.status.toLowerCase();
        return RUNNING_STATUSES.has(st) || PAID_STATUSES.has(st);
      });
      return { results: matched, success: true };
    }

    // prune-summaries paid rows selector
    if (norm.includes("WHERE LOWER(status) IN ('paid', 'paid_off', 'completed')") && norm.includes("COALESCE(monthly_summary_json, '{}') != '{}'")) {
      const yr = String(bindings[0] ?? '');
      const matched = loans.filter(
        (l) =>
          PAID_STATUSES.has(l.status.toLowerCase()) &&
          resolveLoanYear(l) === yr &&
          (l.monthly_summary_json || '{}') !== '{}'
      );
      return { results: matched, success: true };
    }

    // import.ts existing loans lookup
    if (norm.includes("l.loan_number LIKE 'SALDO-AWAL-%'")) {
      const matched = loans
        .filter(
          (l) =>
            l.status.toLowerCase() === 'active' ||
            (l.loan_number ?? '').startsWith('SALDO-AWAL-') ||
            (l.notes ?? '').includes('Saldo Awal Pinjaman')
        )
        .map(joinLoanRow);
      return { results: matched, success: true };
    }

    // revert-pending.ts target loans lookup
    if (norm.includes("WHERE LOWER(COALESCE(status, '')) NOT IN ('pending', 'draft', 'rejected')")) {
      return {
        results: loans.filter((l) => !UNAPPROVED_STATUSES.has(l.status.toLowerCase())),
        success: true,
      };
    }

    // POS checkout & store-credit active member loans query
    if (
      norm.includes('FROM loans l') &&
      norm.includes('WHERE l.member_id = ?') &&
      norm.includes("LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')")
    ) {
      const memberId = String(bindings[0] ?? '');
      const matched = loans
        .filter((l) => l.member_id === memberId && RUNNING_STATUSES.has(l.status.toLowerCase()))
        .map(joinLoanRow);
      return { results: matched, success: true };
    }

    // Batch repayments: l.id IN (...)
    if (norm.includes('FROM loans l') && norm.includes('WHERE l.id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: loans.filter((l) => idSet.has(l.id)).map(joinLoanRow), success: true };
    }

    // Batch repayments: l.member_id IN (...)
    if (norm.includes('FROM loans l') && norm.includes('WHERE l.member_id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: loans
          .filter((l) => idSet.has(l.member_id) && RUNNING_STATUSES.has(l.status.toLowerCase()))
          .map(joinLoanRow),
        success: true,
      };
    }

    // appendBatchResignCheckStatements
    if (norm.includes('SELECT id, member_id FROM loans WHERE member_id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return {
        results: loans
          .filter((l) => idSet.has(l.member_id) && RUNNING_STATUSES.has(l.status.toLowerCase()))
          .map((l) => ({ id: l.id, member_id: l.member_id })),
        success: true,
      };
    }

    // cancel_pembayaran / GET /api/loans/repayments lookup by LIKE ? ESCAPE '\'
    if (norm.includes('FROM loans l') && norm.includes('l.payment_history_json LIKE ?')) {
      const needle = unescapeLike(bindings[0]);
      return {
        results: loans.filter((l) => l.payment_history_json.includes(needle)).map(joinLoanRow),
        success: true,
      };
    }

    // GET /api/loans (index.ts)
    if (norm.includes('FROM loans l') && norm.includes('JOIN anggota a')) {
      let rows = loans.map(joinLoanRow);
      if (norm.includes("LOWER(l.status) = 'active'")) {
        rows = rows.filter((r) => r.status.toLowerCase() === 'active');
      } else if (norm.includes("LOWER(l.status) IN ('active', 'approved', 'berjalan', 'disbursed')")) {
        rows = rows.filter((r) => RUNNING_STATUSES.has(r.status.toLowerCase()));
      }
      if (norm.includes("LOWER(COALESCE(a.status, '')) = 'aktif'")) {
        rows = rows.filter((r) => r.member_status_legacy.toLowerCase() === 'aktif');
      }
      if (norm.includes('l.member_id = ?')) {
        const idx = norm.indexOf('l.member_id = ?');
        // Handle single filter or check bindings
        const memberId = String(bindings.find((b) => members.some((m) => m.id === b)) ?? '');
        if (idx !== -1 && memberId) {
          rows = rows.filter((r) => r.member_id === memberId);
        }
      }
      return { results: rows, success: true };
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
    if (norm.startsWith('SELECT id, direction, amount, category, reference_id, description, transaction_date, created_at FROM cash_flow')) {
      return { results: [...cashFlows], success: true };
    }
    if (norm.includes('FROM loans') && !norm.includes('WHERE')) {
      return { results: [...loans], success: true };
    }
    if (norm.includes('FROM loan_schedules')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM loan_repayments')) {
      return { results: [], success: true };
    }
    if (norm.includes('FROM member_deposits')) {
      return { results: [...memberDeposits], success: true };
    }
    if (norm.includes('FROM deposit_transactions')) {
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
            String((s as unknown as { sale_status?: string }).sale_status || 'completed') === 'completed' &&
            String((s as unknown as { transaction_date?: string }).transaction_date || '2026-01-15') >= start &&
            String((s as unknown as { transaction_date?: string }).transaction_date || '2026-01-15') <= end
        ),
        success: true,
      };
    }
    if (norm.includes('FROM sales') && !norm.includes('WHERE')) {
      return { results: [...sales], success: true };
    }
    if (norm.includes('FROM store_credit_payments') && !norm.includes('WHERE')) {
      return { results: [...storeCreditPayments], success: true };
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

    // POS checkout products IN (...)
    if (norm.includes('FROM products WHERE id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      return { results: products.filter((p) => idSet.has(p.id)), success: true };
    }
    if (norm.startsWith('SELECT sale_number FROM sales WHERE sale_number LIKE ?')) {
      const prefix = String(bindings[0] ?? '').replace(/%$/, '');
      return {
        results: sales.filter((s) => s.sale_number.startsWith(prefix)).map((s) => ({ sale_number: s.sale_number })),
        success: true,
      };
    }

    return { results: [], success: true };
  };

  const executeRun = (
    sql: string,
    bindings: unknown[]
  ): { success: true; meta: { changes: number } } => {
    executedSql.push({ sql, bindings });
    const norm = sql.replace(/\s+/g, ' ').trim();

    // 1. INSERT INTO loans (POST /api/loans)
    if (norm.startsWith('INSERT INTO loans') && norm.includes("NULL, NULL, '[]'")) {
      const row: LoanRow = {
        id: String(bindings[0]),
        loan_number: bindings[1] === null ? null : String(bindings[1]),
        member_id: String(bindings[2]),
        loan_type_id: bindings[3] === null ? null : String(bindings[3]),
        loan_type_code: bindings[4] === null ? null : String(bindings[4]),
        refinanced_loan_id: bindings[5] === null ? null : String(bindings[5]),
        topup_settlement_amount: Number(bindings[6] ?? 0),
        purpose: bindings[7] === null ? null : String(bindings[7]),
        item_description: bindings[8] === null ? null : String(bindings[8]),
        amount: Number(bindings[9] ?? 0),
        principal_amount: Number(bindings[10] ?? 0),
        cost_price: Number(bindings[11] ?? 0),
        markup_amount: Number(bindings[12] ?? 0),
        tenor: Number(bindings[13] ?? 1),
        agreed_tenor_months: Number(bindings[14] ?? 1),
        monthly_target: Number(bindings[15] ?? 0),
        planned_installment_amount: Number(bindings[16] ?? 0),
        sisa_pinjaman: Number(bindings[17] ?? 0),
        first_due_period: bindings[18] === null ? null : String(bindings[18]),
        monthly_installment: Number(bindings[19] ?? 0),
        last_installment_amount: Number(bindings[20] ?? 0),
        paid_terms_count: 0,
        paid_principal: 0,
        remaining_principal: Number(bindings[21] ?? 0),
        next_unpaid_period: bindings[22] === null ? null : String(bindings[22]),
        closed_at: null,
        closed_reason: null,
        payment_history_json: '[]',
        monthly_summary_json: String(bindings[23] ?? '{}'),
        yearly_summary_json: String(bindings[24] ?? '{}'),
        status: String(bindings[25] ?? 'pending'),
        start_date: bindings[26] === null ? null : String(bindings[26]),
        transaction_date: String(bindings[27]),
        disbursed_at: bindings[28] === null ? null : String(bindings[28]),
        approved_by: bindings[29] === null ? null : String(bindings[29]),
        approved_at: bindings[30] === null ? null : String(bindings[30]),
        applied_at: String(bindings[31]),
        notes: bindings[32] === null ? null : String(bindings[32]),
        created_at: String(bindings[33]),
        updated_at: String(bindings[34]),
      };
      assertActiveUniqueIndex(row);
      loans.push(row);
      return { success: true, meta: { changes: 1 } };
    }

    // 2. INSERT INTO loans (POST /api/loans/import)
    if (norm.startsWith('INSERT INTO loans') && norm.includes('NULL, 0, NULL, NULL')) {
      const row: LoanRow = {
        id: String(bindings[0]),
        loan_number: bindings[1] === null ? null : String(bindings[1]),
        member_id: String(bindings[2]),
        loan_type_id: bindings[3] === null ? null : String(bindings[3]),
        loan_type_code: bindings[4] === null ? null : String(bindings[4]),
        refinanced_loan_id: null,
        topup_settlement_amount: 0,
        purpose: null,
        item_description: null,
        amount: Number(bindings[5] ?? 0),
        principal_amount: Number(bindings[6] ?? 0),
        cost_price: Number(bindings[7] ?? 0),
        markup_amount: 0,
        tenor: Number(bindings[8] ?? 1),
        agreed_tenor_months: Number(bindings[9] ?? 1),
        monthly_target: Number(bindings[10] ?? 0),
        planned_installment_amount: Number(bindings[11] ?? 0),
        sisa_pinjaman: Number(bindings[12] ?? 0),
        first_due_period: bindings[13] === null ? null : String(bindings[13]),
        monthly_installment: Number(bindings[14] ?? 0),
        last_installment_amount: Number(bindings[15] ?? 0),
        paid_terms_count: Number(bindings[16] ?? 0),
        paid_principal: Number(bindings[17] ?? 0),
        remaining_principal: Number(bindings[18] ?? 0),
        next_unpaid_period: bindings[19] === null ? null : String(bindings[19]),
        closed_at: bindings[20] === null ? null : String(bindings[20]),
        closed_reason: bindings[21] === null ? null : String(bindings[21]),
        payment_history_json: String(bindings[22] ?? '[]'),
        monthly_summary_json: String(bindings[23] ?? '{}'),
        yearly_summary_json: String(bindings[24] ?? '{}'),
        status: String(bindings[25] ?? 'active'),
        start_date: bindings[26] === null ? null : String(bindings[26]),
        transaction_date: String(bindings[27]),
        disbursed_at: bindings[28] === null ? null : String(bindings[28]),
        approved_by: bindings[29] === null ? null : String(bindings[29]),
        approved_at: bindings[30] === null ? null : String(bindings[30]),
        applied_at: String(bindings[31]),
        notes: bindings[32] === null ? null : String(bindings[32]),
        created_at: String(bindings[33]),
        updated_at: String(bindings[34]),
      };
      assertActiveUniqueIndex(row);
      loans.push(row);
      return { success: true, meta: { changes: 1 } };
    }

    // 3. buildUpdateLoanEngineStmt
    if (norm.startsWith('UPDATE loans SET loan_type_code = ?, first_due_period = ?')) {
      const setMatch = norm.match(
        /^UPDATE loans SET (.+?) WHERE id = \? (AND status = \? )?AND COALESCE\(updated_at, ''\) = COALESCE\(\?, ''\)/
      );
      if (setMatch) {
        const assignments = extractSetAssignments(setMatch[1]!);
        const hasStatusGuard = Boolean(setMatch[2]);
        let bindIdx = 0;
        const patch: Record<string, unknown> = {};
        for (const assign of assignments) {
          const eqIdx = assign.indexOf('=');
          const col = assign.slice(0, eqIdx).trim();
          const valExpr = assign.slice(eqIdx + 1).trim();
          if (valExpr === '?') {
            patch[col] = bindings[bindIdx];
            bindIdx += 1;
          }
        }
        const targetId = String(bindings[bindIdx] ?? '');
        const expectedStatus = hasStatusGuard ? String(bindings[bindIdx + 1] ?? '') : null;
        const prevUpdatedAt = hasStatusGuard ? bindings[bindIdx + 2] ?? null : bindings[bindIdx + 1] ?? null;
        const target = loans.find((l) => l.id === targetId);
        if (!target || (target.updated_at ?? '') !== String(prevUpdatedAt ?? '')) {
          return { success: true, meta: { changes: 0 } };
        }
        if (expectedStatus !== null && target.status !== expectedStatus) {
          return { success: true, meta: { changes: 0 } };
        }
        const nextRow: LoanRow = {
          ...target,
          ...(patch as Partial<LoanRow>),
        };
        assertActiveUniqueIndex(nextRow);
        Object.assign(target, nextRow);
        return { success: true, meta: { changes: 1 } };
      }
    }

    // 4. reject.ts
    if (norm.startsWith("UPDATE loans SET status = 'rejected', notes = ?, updated_at = ? WHERE id = ?")) {
      const [notes, updatedAt, id] = bindings;
      const target = loans.find((l) => l.id === String(id));
      if (!target) return { success: true, meta: { changes: 0 } };
      if (norm.includes("AND status = 'pending'") && target.status !== 'pending') {
        return { success: true, meta: { changes: 0 } };
      }
      target.status = 'rejected';
      target.notes = notes === null ? null : String(notes);
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    // 5. revert-pending.ts
    if (norm.startsWith("UPDATE loans SET status = 'pending'")) {
      const resetRow = (target: LoanRow, updatedAt: string) => {
        const principal = target.principal_amount || target.amount || 0;
        target.status = 'pending';
        target.sisa_pinjaman = principal;
        target.remaining_principal = principal;
        target.paid_terms_count = 0;
        target.paid_principal = 0;
        target.payment_history_json = '[]';
        target.monthly_summary_json = '{}';
        target.yearly_summary_json = '{}';
        target.closed_at = null;
        target.closed_reason = null;
        target.next_unpaid_period = null;
        target.start_date = null;
        target.approved_by = null;
        target.approved_at = null;
        target.disbursed_at = null;
        target.updated_at = updatedAt;
      };
      const updatedAt = String(bindings[0]);
      if (norm.includes('WHERE id = ?')) {
        const target = loans.find((l) => l.id === String(bindings[1]));
        if (!target) return { success: true, meta: { changes: 0 } };
        resetRow(target, updatedAt);
        return { success: true, meta: { changes: 1 } };
      }
      let changes = 0;
      for (const l of loans) {
        if (!UNAPPROVED_STATUSES.has(l.status.toLowerCase())) {
          resetRow(l, updatedAt);
          changes += 1;
        }
      }
      return { success: true, meta: { changes } };
    }

    // 6. prune-summaries.ts
    if (norm.startsWith("UPDATE loans SET monthly_summary_json = '{}', updated_at = ? WHERE id = ?")) {
      const [updatedAt, id] = bindings;
      const target = loans.find((l) => l.id === String(id));
      if (!target || (target.monthly_summary_json || '{}') === '{}') {
        return { success: true, meta: { changes: 0 } };
      }
      target.monthly_summary_json = '{}';
      target.updated_at = String(updatedAt);
      return { success: true, meta: { changes: 1 } };
    }

    // 7. DELETE loans
    if (norm.startsWith('DELETE FROM loans WHERE id = ?')) {
      const idx = loans.findIndex((l) => l.id === String(bindings[0] ?? ''));
      if (idx === -1) return { success: true, meta: { changes: 0 } };
      loans.splice(idx, 1);
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith('DELETE FROM loans WHERE id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      let removed = 0;
      for (let i = loans.length - 1; i >= 0; i -= 1) {
        if (idSet.has(loans[i]!.id)) {
          loans.splice(i, 1);
          removed += 1;
        }
      }
      return { success: true, meta: { changes: removed } };
    }

    // 8. cash_flow mutations
    if (norm.startsWith('INSERT INTO cash_flow')) {
      const isFixedIn = norm.includes("VALUES (?, 'in', ?, 'Penjualan POS'");
      if (isFixedIn) {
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
        if (norm.includes("WHERE EXISTS (SELECT 1 FROM loans WHERE id = ? AND status = 'active' AND updated_at = ?)")) {
          const guardLoanId = String(bindings[9] ?? '');
          const guardUpdatedAt = String(bindings[10] ?? '');
          const matchedLoan = loans.find(
            (l) => l.id === guardLoanId && l.status === 'active' && l.updated_at === guardUpdatedAt
          );
          if (!matchedLoan) {
            return { success: true, meta: { changes: 0 } };
          }
        }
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
    if (norm.startsWith('UPDATE cash_flow SET amount = ?, description = ?, category = ?, transaction_date = ? WHERE id = ?')) {
      const [amount, description, category, txDate, id] = bindings;
      if (norm.includes("AND EXISTS (SELECT 1 FROM loans WHERE id = ? AND status = 'active' AND updated_at = ?)")) {
        const guardLoanId = String(bindings[5] ?? '');
        const guardUpdatedAt = String(bindings[6] ?? '');
        const matchedLoan = loans.find(
          (l) => l.id === guardLoanId && l.status === 'active' && l.updated_at === guardUpdatedAt
        );
        if (!matchedLoan) {
          return { success: true, meta: { changes: 0 } };
        }
      }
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
    if (norm.startsWith('DELETE FROM cash_flow WHERE reference_id = ?')) {
      const refId = String(bindings[0] ?? '');
      let removed = 0;
      for (let i = cashFlows.length - 1; i >= 0; i -= 1) {
        if (cashFlows[i]!.reference_id === refId) {
          cashFlows.splice(i, 1);
          removed += 1;
        }
      }
      return { success: true, meta: { changes: removed } };
    }
    if (norm.startsWith('DELETE FROM cash_flow WHERE reference_id IN (')) {
      const idSet = new Set(bindings.map((b) => String(b)));
      let removed = 0;
      for (let i = cashFlows.length - 1; i >= 0; i -= 1) {
        if (cashFlows[i]!.reference_id && idSet.has(cashFlows[i]!.reference_id!)) {
          cashFlows.splice(i, 1);
          removed += 1;
        }
      }
      return { success: true, meta: { changes: removed } };
    }

    // 9. POS checkout tables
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
    if (norm.startsWith('INSERT INTO store_credit_installment_plans')) {
      storeCreditPlans.push({ id: bindings[0], member_id: bindings[1] });
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith('INSERT INTO store_credit_schedules')) {
      storeCreditSchedules.push({ id: bindings[0], plan_id: bindings[1] });
      return { success: true, meta: { changes: 1 } };
    }
    if (norm.startsWith('INSERT INTO flexible_credits')) {
      flexibleCredits.push({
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
        status: String(bindings[11]),
        closed_at: bindings[12] === null ? null : String(bindings[12]),
        additions_json: String(bindings[13]),
        installments_json: String(bindings[14]),
        monthly_summary_json: String(bindings[15]),
        yearly_summary_json: String(bindings[16]),
        created_at: String(bindings[17]),
        updated_at: String(bindings[18]),
      });
      return { success: true, meta: { changes: 1 } };
    }

    // 10. sync_versions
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
      members,
      loanTypes,
      loans,
      cashFlows,
      products,
      depositTypes,
      memberDeposits,
      sales,
      storeCreditPlans,
      storeCreditSchedules,
      flexibleCredits,
      syncVersions,
    },
    executedSql,
    batchCalls,
    getAuditLogQueriesOrWrites() {
      return executedSql.filter((q) => q.sql.toLowerCase().includes('audit_logs'));
    },
    getLegacyLoanTableWrites() {
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        const touchesLegacy =
          lower.includes('loan_schedules') ||
          lower.includes('loan_repayments') ||
          lower.includes('loan_installments');
        const isWrite =
          lower.includes('insert') || lower.includes('update') || lower.includes('delete');
        return touchesLegacy && isWrite;
      });
    },
    getLegacyLoanTableQueries() {
      return executedSql.filter((q) => {
        const lower = q.sql.toLowerCase();
        return (
          lower.includes('loan_schedules') ||
          lower.includes('loan_repayments') ||
          lower.includes('loan_installments')
        );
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
  db: ReturnType<typeof createStatefulEngine1Db>,
  body?: unknown,
  params: Record<string, string> = {}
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
    data: { user: makeAdminUser(), sessionId: 'sess-engine1' },
    params,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
    functionPath: '/api/loans/test',
  };
}

function assertCleanEngine1Invariants(
  db: ReturnType<typeof createStatefulEngine1Db>,
  responses: unknown[],
  options?: { allowLegacyReadOnlySelects?: boolean }
) {
  expect(db.getAuditLogQueriesOrWrites()).toHaveLength(0);
  expect(db.getLegacyLoanTableWrites()).toHaveLength(0);
  if (!options?.allowLegacyReadOnlySelects) {
    expect(db.getLegacyLoanTableQueries()).toHaveLength(0);
  }
  for (const payload of responses) {
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
    expect(serialized.toLowerCase()).not.toContain('gagal debet');
  }
}

describe('Engine 1 Backend D1 Integration Contract — 1 Baris + Virtual Schedule 200 Bln', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('supports 200-month tenor O(1) approval, virtual schedules on GET, reject, revert-pending, and 0 audit_logs/legacy writes', async () => {
    const db = createStatefulEngine1Db({
      members: [makeMember('mem-200', '90010001', 'Andi Pratama')],
    });
    const bodies: unknown[] = [];

    // 1. Create 200-month loan (pending)
    const createRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-200',
        loan_type_code: 'REGULER',
        principal_amount: 100_000_199,
        tenor: 200,
        transaction_date: '2026-01-10',
        purpose: 'KPR Anggota',
      })
    );
    expect(createRes.status).toBe(201);
    const createBody = (await createRes.json()) as { loan: { id: string; status: string } };
    bodies.push(createBody);
    const loanId = createBody.loan.id;
    expect(createBody.loan.status).toBe('pending');

    // 2. Approve 200-month loan -> O(1) single UPDATE loans + sync_versions('active_loans')
    const approveRes = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${loanId}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-01-15', first_due_period: '2026-02' },
        { id: loanId }
      )
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      success: boolean;
      schedulesCount: number;
      virtualSchedulesCount: number;
      loan: LoanRow;
    };
    bodies.push(approveBody);
    expect(approveBody.schedulesCount).toBe(0);
    expect(approveBody.virtualSchedulesCount).toBe(200);
    expect(approveBody.loan.status).toBe('active');
    expect(approveBody.loan.monthly_installment).toBe(500_000);
    expect(approveBody.loan.last_installment_amount).toBe(500_199);
    expect(approveBody.loan.remaining_principal).toBe(100_000_199);
    expect(approveBody.loan.next_unpaid_period).toBe('2026-02');
    expect(db.state.syncVersions.get('active_loans')).toBe(1);
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'out',
      amount: 100_000_199,
      reference_id: loanId,
    });

    // 3. GET /api/loans/[id] & GET /api/loans?scope=active&view=schedules return 200 virtual schedules
    const detailRes = await loanDetailGet(
      makeContext(`https://example.com/api/loans/${loanId}`, 'GET', db, undefined, { id: loanId })
    );
    expect(detailRes.status).toBe(200);
    const detailBody = (await detailRes.json()) as {
      loan: LoanRow;
      schedules: Array<{ id: string; term_number: number; target_amount: number; status: string }>;
    };
    bodies.push(detailBody);
    expect(detailBody.schedules).toHaveLength(200);
    expect(detailBody.schedules[0]?.id).toBe(`virt:${loanId}:1`);
    expect(detailBody.schedules[199]?.id).toBe(`virt:${loanId}:200`);
    expect(detailBody.schedules[199]?.target_amount).toBe(500_199);
    expect(detailBody.schedules.reduce((s, r) => s + r.target_amount, 0)).toBe(100_000_199);

    const activeScopeRes = await loansListGet(
      makeContext('https://example.com/api/loans?scope=active&view=schedules', 'GET', db)
    );
    expect(activeScopeRes.status).toBe(200);
    const activeScopeBody = (await activeScopeRes.json()) as {
      scope: string;
      loans: Array<LoanRow & { loan_schedules: Array<{ id: string }> }>;
      schedules: Array<{ id: string }>;
    };
    bodies.push(activeScopeBody);
    expect(activeScopeBody.scope).toBe('active');
    expect(activeScopeBody.loans).toHaveLength(1);
    expect(activeScopeBody.loans[0]?.loan_schedules).toHaveLength(200);
    expect(activeScopeBody.schedules).toHaveLength(200);

    // 4. Revert-pending resets Engine 1 columns & removes disbursement cash_flow
    const revertRes = await revertPendingPost(
      makeContext('https://example.com/api/loans/revert-pending', 'POST', db, {
        loan_id: loanId,
        confirmation_phrase: 'RESET PINJAMAN',
      })
    );
    expect(revertRes.status).toBe(200);
    const revertBody = (await revertRes.json()) as {
      deletedSchedules: number;
      deletedRepayments: number;
      deletedCashFlow: number;
    };
    bodies.push(revertBody);
    expect(revertBody.deletedSchedules).toBe(0);
    expect(revertBody.deletedRepayments).toBe(0);
    expect(revertBody.deletedCashFlow).toBe(1);
    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.state.loans[0]?.status).toBe('pending');
    expect(db.state.syncVersions.get('active_loans')).toBe(2);

    // 5. Reject pending loan cleanly without audit_logs
    const rejectRes = await loanRejectPost(
      makeContext(
        `https://example.com/api/loans/${loanId}/reject`,
        'POST',
        db,
        { reason: 'Berkas belum lengkap' },
        { id: loanId }
      )
    );
    expect(rejectRes.status).toBe(200);
    const rejectBody = await rejectRes.json();
    bodies.push(rejectBody);
    expect(db.state.loans[0]?.status).toBe('rejected');

    // 6. Delete rejected loan
    const delRes = await loanDelete(
      makeContext(`https://example.com/api/loans/${loanId}`, 'DELETE', db, undefined, { id: loanId })
    );
    expect(delRes.status).toBe(200);
    bodies.push(await delRes.json());
    expect(db.state.loans).toHaveLength(0);

    assertCleanEngine1Invariants(db, bodies);
  });

  it('rejects BAYAR_SENDIRI toward /api/flexible-credits (400), allows parallel loans across different loan_type_code (REGULER + PEMBIAYAAN_BARANG + BSSIPA), and blocks duplicate same-type with 409', async () => {
    const db = createStatefulEngine1Db({
      members: [makeMember('mem-par', '90010002', 'Budi Santoso')],
      loans: [
        makeLoanRow({
          id: 'loan-reg-active',
          member_id: 'mem-par',
          loan_type_id: 'lt-reguler',
          loan_type_code: 'REGULER',
          principal_amount: 12_000_000,
          tenor: 12,
        }),
      ],
    });
    const bodies: unknown[] = [];

    // Same-type REGULER without refinanced_loan_id -> 409 on POST /api/loans
    const sameTypePost = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-par',
        loan_type_code: 'REGULER',
        principal_amount: 6_000_000,
        tenor: 6,
      })
    );
    expect(sameTypePost.status).toBe(409);
    bodies.push(await sameTypePost.json());

    // Even if a second REGULER pending row exists, approve without refinanced_loan_id -> 409
    db.state.loans.push(
      makeLoanRow({
        id: 'loan-reg-pending',
        member_id: 'mem-par',
        loan_type_id: 'lt-reguler',
        loan_type_code: 'REGULER',
        status: 'pending',
        principal_amount: 6_000_000,
        tenor: 6,
      })
    );
    const sameTypeApprove = await loanApprovePost(
      makeContext(
        'https://example.com/api/loans/loan-reg-pending/approve',
        'POST',
        db,
        { disbursed_date: '2026-02-10' },
        { id: 'loan-reg-pending' }
      )
    );
    expect(sameTypeApprove.status).toBe(409);
    bodies.push(await sameTypeApprove.json());

    // Different type PEMBIAYAAN_BARANG -> allowed in parallel!
    const barangCreate = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-par',
        loan_type_code: 'PEMBIAYAAN_BARANG',
        item_description: 'Laptop Kerja',
        cost_price: 5_000_000,
        markup_amount: 1_000_000,
        tenor: 6,
        transaction_date: '2026-02-10',
      })
    );
    expect(barangCreate.status).toBe(201);
    const barangBody = (await barangCreate.json()) as { loan: { id: string; principal_amount: number } };
    bodies.push(barangBody);
    expect(barangBody.loan.principal_amount).toBe(6_000_000);

    const barangApprove = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${barangBody.loan.id}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-02-10', first_due_period: '2026-03' },
        { id: barangBody.loan.id }
      )
    );
    expect(barangApprove.status).toBe(200);
    bodies.push(await barangApprove.json());

    // BAYAR_SENDIRI -> ditolak 400 di Mesin 1 dan diarahkan ke /api/flexible-credits (Mesin 3)
    const bsRejected = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-par',
        loan_type_code: 'BAYAR_SENDIRI',
        principal_amount: 3_000_000,
        tenor: 3,
        transaction_date: '2026-02-12',
      })
    );
    expect(bsRejected.status).toBe(400);
    const bsRejectedBody = (await bsRejected.json()) as {
      code: string;
      redirect_endpoint: string;
    };
    bodies.push(bsRejectedBody);
    expect(bsRejectedBody.code).toBe('USE_FLEXIBLE_CREDITS_ENGINE');
    expect(bsRejectedBody.redirect_endpoint).toBe('/api/flexible-credits');

    // BSSIPA (Bayar Sendiri Berjadwal/Markup) tetap berjalan penuh paralel di Mesin 1!
    const bssipaCreate = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-par',
        loan_type_code: 'BSSIPA',
        item_description: 'Paket Barang Bayar Sendiri',
        cost_price: 3_000_000,
        markup_amount: 0,
        tenor: 3,
        transaction_date: '2026-02-12',
      })
    );
    expect(bssipaCreate.status).toBe(201);
    const bssipaBody = (await bssipaCreate.json()) as {
      loan: { id: string; loan_type_code: string };
    };
    bodies.push(bssipaBody);
    expect(bssipaBody.loan.loan_type_code).toBe('BSSIPA');

    const bssipaApprove = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${bssipaBody.loan.id}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-02-12', first_due_period: '2026-03' },
        { id: bssipaBody.loan.id }
      )
    );
    expect(bssipaApprove.status).toBe(200);
    bodies.push(await bssipaApprove.json());

    const activeParallelLoans = db.state.loans.filter((l) => l.status === 'active');
    expect(activeParallelLoans.map((l) => l.loan_type_code).sort()).toEqual([
      'BSSIPA',
      'PEMBIAYAAN_BARANG',
      'REGULER',
    ]);

    const bssipaPay = await repaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'pay',
        loan_id: bssipaBody.loan.id,
        effective_date: '2026-03-10',
        payment_method: 'Transfer Mandiri',
      })
    );
    expect(bssipaPay.status).toBe(200);
    const bssipaPayBody = (await bssipaPay.json()) as {
      remainingPrincipal: number;
      totalPaid: number;
    };
    bodies.push(bssipaPayBody);
    expect(bssipaPayBody.totalPaid).toBe(1_000_000);
    expect(bssipaPayBody.remainingPrincipal).toBe(2_000_000);

    assertCleanEngine1Invariants(db, bodies);
  });

  it('executes Top-Up approval in strict SQL order (old loan -> PAID TOPUP_SETTLED before new loan -> ACTIVE)', async () => {
    const oldLoanId = 'loan-old-topup';
    const oldLoan = makeLoanRow({
      id: oldLoanId,
      loan_number: 'LN2601-0001',
      member_id: 'mem-topup',
      loan_type_id: 'lt-reguler',
      loan_type_code: 'REGULER',
      principal_amount: 12_000_000,
      tenor: 12,
      paid_terms_count: 2,
      paid_principal: 2_000_000,
      remaining_principal: 10_000_000,
      sisa_pinjaman: 10_000_000,
      next_unpaid_period: '2026-04',
      payment_history_json: JSON.stringify([
        {
          ref: 'KW-01',
          date: '2026-02-25',
          period: '2026-02',
          kind: 'REGULAR',
          from_term: 1,
          to_term: 1,
          amount: 1_000_000,
        },
        {
          ref: 'KW-02',
          date: '2026-03-25',
          period: '2026-03',
          kind: 'REGULAR',
          from_term: 2,
          to_term: 2,
          amount: 1_000_000,
        },
      ]),
      monthly_summary_json: JSON.stringify({
        '2026-01': { paid: 0, remaining: 12_000_000, terms_paid: 0 },
        '2026-02': { paid: 1_000_000, remaining: 11_000_000, terms_paid: 1 },
        '2026-03': { paid: 1_000_000, remaining: 10_000_000, terms_paid: 1 },
      }),
    });

    const db = createStatefulEngine1Db({
      members: [makeMember('mem-topup', '90010003', 'Citra Dewi')],
      loans: [oldLoan],
    });
    const bodies: unknown[] = [];

    const createNewRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'mem-topup',
        loan_type_code: 'REGULER',
        principal_amount: 20_000_000,
        tenor: 20,
        refinanced_loan_id: oldLoanId,
        transaction_date: '2026-04-10',
      })
    );
    expect(createNewRes.status).toBe(201);
    const createNewBody = (await createNewRes.json()) as {
      loan: { id: string; topup_settlement_amount: number };
    };
    bodies.push(createNewBody);
    expect(createNewBody.loan.topup_settlement_amount).toBe(10_000_000);
    const newLoanId = createNewBody.loan.id;

    // Approve Top-Up -> uq_loans_active_member_type enforcement in mock guarantees old PAID before new ACTIVE
    const approveRes = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${newLoanId}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-04-10', first_due_period: '2026-05' },
        { id: newLoanId }
      )
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      refinancedSettlement: { totalAmount: number; settledLoanIds: string[] };
    };
    bodies.push(approveBody);
    expect(approveBody.refinancedSettlement.totalAmount).toBe(10_000_000);
    expect(approveBody.refinancedSettlement.settledLoanIds).toEqual([oldLoanId]);

    // Explicitly verify db.batch() statement order
    const approveBatch = db.batchCalls.find((stmts) =>
      stmts.some((s) => s.sql.includes('UPDATE loans') && s.bindings.includes(newLoanId))
    );
    expect(approveBatch).toBeDefined();
    const oldUpdateIdx = approveBatch!.findIndex(
      (s) => s.sql.includes('UPDATE loans') && s.bindings.includes(oldLoanId)
    );
    const newUpdateIdx = approveBatch!.findIndex(
      (s) => s.sql.includes('UPDATE loans') && s.bindings.includes(newLoanId)
    );
    expect(oldUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(newUpdateIdx).toBeGreaterThan(oldUpdateIdx);
    expect(approveBatch![oldUpdateIdx]!.bindings).toContain('paid');
    expect(approveBatch![oldUpdateIdx]!.bindings).toContain('TOPUP_SETTLED');
    expect(approveBatch![newUpdateIdx]!.bindings).toContain('active');

    const oldRow = db.state.loans.find((l) => l.id === oldLoanId)!;
    const newRow = db.state.loans.find((l) => l.id === newLoanId)!;
    expect(oldRow.status).toBe('paid');
    expect(oldRow.closed_reason).toBe('TOPUP_SETTLED');
    expect(oldRow.remaining_principal).toBe(0);
    expect(oldRow.next_unpaid_period).toBeNull();
    const oldHistory = JSON.parse(oldRow.payment_history_json) as Array<{
      kind: string;
      from_term: number;
      to_term: number;
      amount: number;
    }>;
    expect(oldHistory).toHaveLength(3);
    expect(oldHistory[2]).toMatchObject({
      kind: 'KOMPENSASI_TOPUP',
      from_term: 3,
      to_term: 12,
      amount: 10_000_000,
    });

    expect(newRow.status).toBe('active');
    expect(newRow.refinanced_loan_id).toBe(oldLoanId);
    expect(newRow.topup_settlement_amount).toBe(10_000_000);

    assertCleanEngine1Invariants(db, bodies);
  });

  it('processes 6-member batch FIFO into 1 safe consolidated cash_flow, decrements/deletes on cancel_pembayaran, enforces 409 reopen conflict, and supports audit mode', async () => {
    const members: MemberRow[] = [];
    const loans: LoanRow[] = [];
    for (let i = 1; i <= 6; i += 1) {
      const mId = `mem-b${i}`;
      members.push(makeMember(mId, `9002000${i}`, `Anggota Batch ${i}`, { satker: 'POLRES' }));
      loans.push(
        makeLoanRow({
          id: `loan-b${i}`,
          loan_number: `LN2601-100${i}`,
          member_id: mId,
          principal_amount: 12_000_000,
          tenor: 12,
          first_due_period: '2026-02',
          next_unpaid_period: '2026-02',
        })
      );
    }

    const db = createStatefulEngine1Db({ members, loans });
    const bodies: unknown[] = [];

    // 1. Batch FIFO 6 members -> 1 consolidated cash_flow row with effective transaction_date & prefix-safe ref
    const batchRes = await repaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'batch_fifo',
        cutoff_year: 2026,
        cutoff_month: 2,
        effective_date: '2026-02-28',
        satker: 'POLRES',
        items: loans.map((l) => ({ loan_id: l.id })),
      })
    );
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as {
      totalSuccess: number;
      totalAmountCollected: number;
      cashFlowRefs: string[];
    };
    bodies.push(batchBody);
    expect(batchBody.totalSuccess).toBe(6);
    expect(batchBody.totalAmountCollected).toBe(6_000_000);
    expect(batchBody.cashFlowRefs).toHaveLength(1);
    const batchRef = batchBody.cashFlowRefs[0]!;
    expect(batchRef.toUpperCase().startsWith('LOAN-')).toBe(false);
    expect(batchRef.toUpperCase().startsWith('PJ-')).toBe(false);
    expect(batchRef.toUpperCase().startsWith('LN')).toBe(false);

    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]).toMatchObject({
      direction: 'in',
      amount: 6_000_000,
      reference_id: batchRef,
      transaction_date: '2026-02-28',
    });

    // Verify GET /api/loans/repayments returns virtual repayments without touching loan_repayments
    const repGetRes = await repaymentsGet(
      makeContext(`https://example.com/api/loans/repayments?batch_ref=${encodeURIComponent(batchRef)}`, 'GET', db)
    );
    expect(repGetRes.status).toBe(200);
    const repGetBody = (await repGetRes.json()) as { repayments: Array<unknown>; totalAmount: number };
    bodies.push(repGetBody);
    expect(repGetBody.repayments).toHaveLength(6);
    expect(repGetBody.totalAmount).toBe(6_000_000);

    // 2. Cancel pembayaran 1 member -> decrements consolidated cash_flow by 1 installment
    const cancelSingleRes = await repaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'cancel_pembayaran',
        schedule_id: 'virt:loan-b1:1',
      })
    );
    expect(cancelSingleRes.status).toBe(200);
    const cancelSingleBody = (await cancelSingleRes.json()) as {
      reversedAmount: number;
      remainingPrincipal: number;
      updated_loan?: { id: string; paid_terms_count: number; remaining_principal: number };
      sync_version?: number;
    };
    bodies.push(cancelSingleBody);
    expect(cancelSingleBody.reversedAmount).toBe(1_000_000);
    expect(cancelSingleBody.remainingPrincipal).toBe(12_000_000);
    expect(cancelSingleBody.updated_loan?.id).toBe('loan-b1');
    expect(cancelSingleBody.updated_loan?.paid_terms_count).toBe(0);
    expect(cancelSingleBody.updated_loan?.remaining_principal).toBe(12_000_000);
    expect(db.state.loans.find((l) => l.id === 'loan-b1')?.paid_terms_count).toBe(0);
    expect(db.state.loans.find((l) => l.id === 'loan-b1')?.next_unpaid_period).toBe('2026-02');
    expect(db.state.cashFlows).toHaveLength(1);
    expect(db.state.cashFlows[0]?.amount).toBe(5_000_000);

    // 3. Cancel remaining 5 members by batch_ref via DELETE -> deletes consolidated cash_flow row cleanly
    const cancelRestRes = await repaymentsDelete(
      makeContext(
        `https://example.com/api/loans/repayments?batch_ref=${encodeURIComponent(batchRef)}`,
        'DELETE',
        db
      )
    );
    expect(cancelRestRes.status).toBe(200);
    const cancelRestBody = (await cancelRestRes.json()) as {
      cancelledCount: number;
      reversedAmount: number;
    };
    bodies.push(cancelRestBody);
    expect(cancelRestBody.cancelledCount).toBe(5);
    expect(cancelRestBody.reversedAmount).toBe(5_000_000);
    expect(db.state.cashFlows).toHaveLength(0);

    // 4. Audit Mode (record_cash_flow: false) updates loan without writing cash_flow
    const auditPayRes = await repaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'pay',
        loan_id: 'loan-b1',
        effective_date: '2026-02-28',
        record_cash_flow: false,
      })
    );
    expect(auditPayRes.status).toBe(200);
    const auditPayBody = (await auditPayRes.json()) as { auditMode: boolean; totalPaid: number };
    bodies.push(auditPayBody);
    expect(auditPayBody.auditMode).toBe(true);
    expect(auditPayBody.totalPaid).toBe(1_000_000);
    expect(db.state.cashFlows).toHaveLength(0);
    expect(db.state.loans.find((l) => l.id === 'loan-b1')?.remaining_principal).toBe(11_000_000);

    // 5. 409 Conflict guard when cancelling a PAID loan while another ACTIVE loan of same type exists
    db.state.loans.push(
      makeLoanRow({
        id: 'loan-b2-paid-old',
        loan_number: 'LN2501-0001',
        member_id: 'mem-b2',
        loan_type_code: 'REGULER',
        principal_amount: 2_000_000,
        tenor: 2,
        status: 'paid',
        paid_terms_count: 2,
        paid_principal: 2_000_000,
        remaining_principal: 0,
        next_unpaid_period: null,
        closed_at: '2025-12-15',
        closed_reason: 'TOPUP_SETTLED',
        payment_history_json: JSON.stringify([
          {
            ref: 'PINJ-TOPUP-2025-12',
            date: '2025-12-15',
            period: '2025-12',
            kind: 'KOMPENSASI_TOPUP',
            from_term: 1,
            to_term: 2,
            amount: 2_000_000,
          },
        ]),
      })
    );
    const conflictCancelRes = await repaymentsPost(
      makeContext('https://example.com/api/loans/repayments', 'POST', db, {
        action: 'cancel_pembayaran',
        loan_id: 'loan-b2-paid-old',
        ref: 'PINJ-TOPUP-2025-12',
      })
    );
    expect(conflictCancelRes.status).toBe(409);
    const conflictBody = (await conflictCancelRes.json()) as { code: string; error: string };
    bodies.push(conflictBody);
    expect(conflictBody.code).toBe('ACTIVE_LOAN_TYPE_CONFLICT');
    expect(db.state.loans.find((l) => l.id === 'loan-b2-paid-old')?.status).toBe('paid');

    assertCleanEngine1Invariants(db, bodies);
  });

  it('handles bulk /api/loans/import with zero N+1 queries, consolidated cash_flow, and 409 same-type conflict protection', async () => {
    const db = createStatefulEngine1Db({
      members: [
        makeMember('mem-imp-1', '90030001', 'Dedi Kurniawan'),
        makeMember('mem-imp-2', '90030002', 'Eka Putri'),
        makeMember('mem-imp-3', '90030003', 'Fajar Nugroho'),
      ],
    });
    const bodies: unknown[] = [];

    const importRes = await loansImportPost(
      makeContext('https://example.com/api/loans/import', 'POST', db, {
        effective_date: '2026-03-15',
        rows: [
          {
            nrp: '90030001',
            nama: 'Dedi Kurniawan',
            loan_type_code: 'REGULER',
            jumlah_pinjaman: 12_000_000,
            tenor: 12,
            initial_paid_terms: 2,
            tgl_awal_pinjaman: '2026-01-10',
            first_due_period: '2026-02',
          },
          {
            nrp: '90030002',
            nama: 'Eka Putri',
            loan_type_code: 'REGULER',
            jumlah_pinjaman: 6_000_000,
            tenor: 6,
            total_terangsur: 1_000_000,
            tgl_awal_pinjaman: '2026-01-15',
            first_due_period: '2026-02',
          },
          {
            nrp: '90030003',
            nama: 'Fajar Nugroho',
            loan_type_code: 'PEMBIAYAAN_BARANG',
            jumlah_pinjaman: 5_000_000,
            tenor: 5,
            initial_paid_terms: 0,
            tgl_awal_pinjaman: '2026-03-01',
            first_due_period: '2026-04',
          },
        ],
      })
    );
    expect(importRes.status).toBe(200);
    const importBody = (await importRes.json()) as {
      insertedCount: number;
      totalPaidImported: number;
    };
    bodies.push(importBody);
    expect(importBody.insertedCount).toBe(3);
    expect(importBody.totalPaidImported).toBe(3_000_000);
    expect(db.state.loans).toHaveLength(3);
    expect(db.state.syncVersions.get('active_loans')).toBe(1);

    // Anti N+1 check: only 1 full pre-load query to anggota & loan_types, and 0 per-row WHERE N+1 queries
    expect(
      db.executedSql.filter((q) => q.sql.includes('SELECT id, nrp, nama, satker FROM anggota'))
    ).toHaveLength(1);
    expect(
      db.executedSql.filter((q) => q.sql.includes('FROM anggota WHERE'))
    ).toHaveLength(0);
    expect(
      db.executedSql.filter((q) =>
        q.sql.includes('SELECT id, code, name, financing_scheme FROM loan_types')
      )
    ).toHaveLength(1);
    expect(
      db.executedSql.filter((q) => q.sql.includes('FROM loan_types WHERE'))
    ).toHaveLength(0);

    // Duplicate same-type active import (strict mode) -> 409 conflict
    const conflictImportRes = await loansImportPost(
      makeContext('https://example.com/api/loans/import', 'POST', db, {
        mode: 'strict',
        effective_date: '2026-03-20',
        rows: [
          {
            nrp: '90030001',
            nama: 'Dedi Kurniawan',
            loan_type_code: 'REGULER',
            loan_number: 'LN-EXTRA-01',
            jumlah_pinjaman: 5_000_000,
            tenor: 5,
          },
        ],
      })
    );
    expect(conflictImportRes.status).toBe(409);
    bodies.push(await conflictImportRes.json());

    assertCleanEngine1Invariants(db, bodies);
  });

  it('verifies secondary consumers: prune-summaries guard, POS/store-credit Engine 1 due checker, and audit-orphan 0 false-positives', async () => {
    const todayIso = getTodayJakartaIso();
    const curYear = Number(todayIso.slice(0, 4));
    const curMonth = Number(todayIso.slice(5, 7));
    const curPeriod = `${String(curYear).padStart(4, '0')}-${String(curMonth).padStart(2, '0')}`;
    const curEffectiveDate = getEffectivePeriodDateIso(curYear, curMonth);

    const db = createStatefulEngine1Db({
      members: [
        makeMember('mem-sec', '90040001', 'Gita Lestari', {
          take_home_pay: 4_000_000,
          master_thp: 4_000_000,
        }),
      ],
      products: [
        {
          id: 'prod-1',
          sku: 'SKU-01',
          name: 'Minyak Goreng 2L',
          buy_price: 30_000,
          sell_price: 40_000,
          stock: 100,
          min_stock_alert: 5,
          is_active: 1,
        },
      ],
      depositTypes: [
        {
          id: 'dt-wajib',
          code: 'WAJIB',
          name: 'Simpanan Wajib',
          default_amount: 200_000,
          usage_mode: 'TIDAK_DITARIK',
          is_active: 1,
        },
      ],
      memberDeposits: [
        {
          id: 'md-wajib-sec',
          member_id: 'mem-sec',
          deposit_type_id: 'dt-wajib',
          deposit_type_code: 'WAJIB',
          balance: 1_000_000,
          status: 'ACTIVE',
          is_terminated: 0,
        },
      ],
      loans: [
        // 2024 Paid loan eligible after 2024 active closes
        makeLoanRow({
          id: 'loan-2024-paid',
          loan_number: 'LN2401-0001',
          member_id: 'mem-sec',
          loan_type_code: 'REGULER',
          principal_amount: 2_000_000,
          tenor: 2,
          status: 'paid',
          paid_terms_count: 2,
          paid_principal: 2_000_000,
          remaining_principal: 0,
          next_unpaid_period: null,
          first_due_period: '2024-02',
          start_date: '2024-01-10',
          transaction_date: '2024-01-10',
          disbursed_at: '2024-01-10',
          approved_at: '2024-01-10T08:00:00.000Z',
          closed_at: '2024-03-10',
          closed_reason: 'LUNAS_NORMAL',
          payment_history_json: JSON.stringify([
            {
              ref: 'PINJ-BATCH-2024-02-POLRES',
              date: '2024-02-25',
              period: '2024-02',
              kind: 'REGULAR',
              from_term: 1,
              to_term: 1,
              amount: 1_000_000,
            },
            {
              ref: 'PINJ-BATCH-2024-03-POLRES',
              date: '2024-03-10',
              period: '2024-03',
              kind: 'REGULAR',
              from_term: 2,
              to_term: 2,
              amount: 1_000_000,
            },
          ]),
          monthly_summary_json: JSON.stringify({
            '2024-01': { paid: 0, remaining: 2_000_000, terms_paid: 0 },
            '2024-02': { paid: 1_000_000, remaining: 1_000_000, terms_paid: 1 },
            '2024-03': { paid: 1_000_000, remaining: 0, terms_paid: 1 },
          }),
          yearly_summary_json: JSON.stringify({
            '2024': { disbursed: 2_000_000, paid: 2_000_000, end_remaining: 0, terms_paid: 2 },
          }),
        }),
        // 2024 Active loan blocking prune
        makeLoanRow({
          id: 'loan-2024-active-blk',
          loan_number: 'LN2406-0002',
          member_id: 'mem-sec',
          loan_type_code: 'PEMBIAYAAN_BARANG',
          loan_type_id: 'lt-barang',
          principal_amount: 1_000_000,
          tenor: 1,
          status: 'active',
          first_due_period: '2024-07',
          next_unpaid_period: '2024-07',
          start_date: '2024-06-10',
          transaction_date: '2024-06-10',
          disbursed_at: '2024-06-10',
          approved_at: '2024-06-10T08:00:00.000Z',
          monthly_summary_json: JSON.stringify({
            '2024-06': { paid: 0, remaining: 1_000_000, terms_paid: 0 },
          }),
          yearly_summary_json: JSON.stringify({
            '2024': { disbursed: 1_000_000, paid: 0, end_remaining: 1_000_000, terms_paid: 0 },
          }),
        }),
        // Current month active loan for POS/store-credit due calculation (1,800,000 / mo)
        makeLoanRow({
          id: 'loan-cur-due',
          loan_number: 'LN2601-9999',
          member_id: 'mem-sec',
          loan_type_code: 'REGULER',
          principal_amount: 18_000_000,
          tenor: 10,
          monthly_installment: 1_800_000,
          last_installment_amount: 1_800_000,
          remaining_principal: 18_000_000,
          sisa_pinjaman: 18_000_000,
          first_due_period: curPeriod,
          next_unpaid_period: curPeriod,
          status: 'active',
          start_date: curEffectiveDate,
          transaction_date: curEffectiveDate,
          disbursed_at: curEffectiveDate,
          approved_at: `${curEffectiveDate}T08:00:00.000Z`,
          payment_history_json: '[]',
        }),
      ],
      cashFlows: [
        {
          id: 'cf-disb-1',
          direction: 'out',
          amount: 2_000_000,
          category: 'loan_disbursement',
          reference_id: 'loan-2024-paid',
          description: 'Pencairan Pinjaman [LN2401-0001] — 90040001 - Gita Lestari',
          transaction_date: '2024-01-10',
          created_by: 'admin-1',
          created_at: '2024-01-10T08:00:00.000Z',
        },
        {
          id: 'cf-rep-1',
          direction: 'in',
          amount: 1_000_000,
          category: 'loan_repayment',
          reference_id: 'PINJ-BATCH-2024-02-POLRES',
          description: 'Angsuran Pinjaman Batch 2024-02 [PINJ-BATCH-2024-02-POLRES]',
          transaction_date: '2024-02-25',
          created_by: 'admin-1',
          created_at: '2024-02-25T08:00:00.000Z',
        },
        {
          id: 'cf-rep-2',
          direction: 'in',
          amount: 1_000_000,
          category: 'loan_repayment',
          reference_id: 'PINJ-BATCH-2024-03-POLRES',
          description: 'Angsuran Pinjaman Batch 2024-03 [PINJ-BATCH-2024-03-POLRES]',
          transaction_date: '2024-03-10',
          created_by: 'admin-1',
          created_at: '2024-03-10T08:00:00.000Z',
        },
        {
          id: 'cf-disb-2',
          direction: 'out',
          amount: 1_000_000,
          category: 'loan_disbursement',
          reference_id: 'loan-2024-active-blk',
          description: 'Pencairan Pinjaman [LN2406-0002] — 90040001 - Gita Lestari',
          transaction_date: '2024-06-10',
          created_by: 'admin-1',
          created_at: '2024-06-10T08:00:00.000Z',
        },
        {
          id: 'cf-disb-3',
          direction: 'out',
          amount: 18_000_000,
          category: 'loan_disbursement',
          reference_id: 'loan-cur-due',
          description: 'Pencairan Pinjaman [LN2601-9999] — 90040001 - Gita Lestari',
          transaction_date: curEffectiveDate,
          created_by: 'admin-1',
          created_at: `${curEffectiveDate}T08:00:00.000Z`,
        },
      ],
    });
    const bodies: unknown[] = [];

    // 1. prune-summaries blocked 409 while 2024 active loan exists
    const pruneGetBefore = await pruneSummariesGet(
      makeContext('https://example.com/api/loans/prune-summaries', 'GET', db)
    );
    expect(pruneGetBefore.status).toBe(200);
    const pruneGetBeforeBody = (await pruneGetBefore.json()) as {
      years: Array<{ year: number; eligible: boolean; active_count: number }>;
    };
    bodies.push(pruneGetBeforeBody);
    expect(pruneGetBeforeBody.years.find((y) => y.year === 2024)).toMatchObject({
      eligible: false,
      active_count: 1,
    });

    const pruneBlocked = await pruneSummariesPost(
      makeContext('https://example.com/api/loans/prune-summaries', 'POST', db, { year: 2024 })
    );
    expect(pruneBlocked.status).toBe(409);
    const pruneBlockedBody = (await pruneBlocked.json()) as { blocked: boolean };
    bodies.push(pruneBlockedBody);
    expect(pruneBlockedBody.blocked).toBe(true);

    // Close the 2024 active loan, then prune succeeds
    const blkLoan = db.state.loans.find((l) => l.id === 'loan-2024-active-blk')!;
    blkLoan.status = 'paid';
    blkLoan.remaining_principal = 0;
    blkLoan.paid_principal = 1_000_000;
    blkLoan.paid_terms_count = 1;
    blkLoan.next_unpaid_period = null;
    blkLoan.payment_history_json = JSON.stringify([
      {
        ref: 'PINJ-BATCH-2024-07-POLRES',
        date: '2024-07-10',
        period: '2024-07',
        kind: 'REGULAR',
        from_term: 1,
        to_term: 1,
        amount: 1_000_000,
      },
    ]);

    const pruneSuccess = await pruneSummariesPost(
      makeContext('https://example.com/api/loans/prune-summaries', 'POST', db, { year: 2024 })
    );
    expect(pruneSuccess.status).toBe(200);
    const pruneSuccessBody = (await pruneSuccess.json()) as { prunedLoansCount: number };
    bodies.push(pruneSuccessBody);
    expect(pruneSuccessBody.prunedLoansCount).toBe(2);
    const pruned2024 = db.state.loans.find((l) => l.id === 'loan-2024-paid')!;
    expect(pruned2024.monthly_summary_json).toBe('{}');
    expect(JSON.parse(pruned2024.yearly_summary_json)['2024']).toBeDefined();

    // 2. store-credit due calculation reads Engine 1 loans (1,800,000 due) -> limit = 4M - (1.8M + 0.2M) - 1.5M = 500k
    const scRes = await storeCreditGet(
      makeContext(
        'https://example.com/api/store-credit?mode=member-financials&member_id=mem-sec',
        'GET',
        db
      )
    );
    expect(scRes.status).toBe(200);
    const scBody = (await scRes.json()) as {
      cicilanBulanIni: number;
      simpananRutin: number;
      remainingCreditLimit: number;
    };
    bodies.push(scBody);
    expect(scBody.cicilanBulanIni).toBe(1_800_000);
    expect(scBody.simpananRutin).toBe(200_000);
    expect(scBody.remainingCreditLimit).toBe(500_000);

    // 3. POS checkout enforces Engine 1 credit limit (600k rejected 400; 400k approved 201 -> Mesin 3 BON_TOKO)
    const creditDueDate = `${Number(todayIso.slice(0, 4)) + 1}-01-15`;
    const posOverRes = await posCheckoutPost(
      makeContext('https://example.com/api/pos/checkout', 'POST', db, {
        member_id: 'mem-sec',
        transaction_date: todayIso,
        items: [{ product_id: 'prod-1', product_name: 'Minyak Goreng 2L', qty: 15, price: 40_000 }],
        paid_credit: 600_000,
        credit_due_date: creditDueDate,
      })
    );
    expect(posOverRes.status).toBe(400);
    bodies.push(await posOverRes.json());

    const posOkRes = await posCheckoutPost(
      makeContext('https://example.com/api/pos/checkout', 'POST', db, {
        member_id: 'mem-sec',
        transaction_date: todayIso,
        items: [{ product_id: 'prod-1', product_name: 'Minyak Goreng 2L', qty: 10, price: 40_000 }],
        paid_credit: 400_000,
        credit_due_date: creditDueDate,
      })
    );
    expect(posOkRes.status).toBe(201);
    const posOkBody = (await posOkRes.json()) as {
      flexible_credit?: { credit_type: string; remaining_balance: number; due_date: string };
    };
    bodies.push(posOkBody);
    expect(posOkBody.flexible_credit).toMatchObject({
      credit_type: 'BON_TOKO',
      remaining_balance: 400_000,
      due_date: creditDueDate,
    });
    expect(db.state.flexibleCredits).toHaveLength(1);
    expect(db.state.storeCreditPlans).toHaveLength(0);

    // Assert zero queries to loan_schedules / loan_repayments before running audit-orphan/scan.ts
    assertCleanEngine1Invariants(db, bodies);

    // 4. audit-orphan/scan.ts returns 0 false-positives for Engine 1 loans (including TOPUP_SETTLED) & payment_history_json refs
    db.state.loans.push(
      makeLoanRow({
        id: 'loan-topup-old-scan',
        loan_number: 'LN2501-0010',
        member_id: 'mem-sec',
        loan_type_code: 'BAYAR_SENDIRI',
        loan_type_id: 'lt-bayar-sendiri',
        principal_amount: 4_000_000,
        tenor: 4,
        status: 'paid',
        paid_terms_count: 4,
        paid_principal: 4_000_000,
        remaining_principal: 0,
        next_unpaid_period: null,
        closed_at: '2025-06-15',
        closed_reason: 'TOPUP_SETTLED',
        payment_history_json: JSON.stringify([
          {
            ref: 'PINJ-TOPUP-2025-06-LN2506-0011-LN2501-0010',
            date: '2025-06-15',
            period: '2025-06',
            kind: 'KOMPENSASI_TOPUP',
            from_term: 1,
            to_term: 4,
            amount: 4_000_000,
          },
        ]),
      }),
      makeLoanRow({
        id: 'loan-topup-new-scan',
        loan_number: 'LN2506-0011',
        member_id: 'mem-sec',
        loan_type_code: 'BAYAR_SENDIRI',
        loan_type_id: 'lt-bayar-sendiri',
        refinanced_loan_id: 'loan-topup-old-scan',
        topup_settlement_amount: 4_000_000,
        principal_amount: 8_000_000,
        tenor: 8,
        status: 'paid',
        paid_terms_count: 8,
        paid_principal: 8_000_000,
        remaining_principal: 0,
        next_unpaid_period: null,
        closed_at: '2026-01-15',
        closed_reason: 'LUNAS_NORMAL',
        payment_history_json: JSON.stringify([
          {
            ref: 'PINJ-BATCH-2026-01-POLRES',
            date: '2026-01-15',
            period: '2026-01',
            kind: 'REGULAR',
            from_term: 1,
            to_term: 8,
            amount: 8_000_000,
          },
        ]),
      })
    );
    db.state.cashFlows.push(
      {
        id: 'cf-topup-old-disb',
        direction: 'out',
        amount: 4_000_000,
        category: 'loan_disbursement',
        reference_id: 'loan-topup-old-scan',
        description: 'Pencairan Pinjaman [LN2501-0010] — 90040001 - Gita Lestari',
        transaction_date: '2025-01-10',
        created_by: 'admin-1',
        created_at: '2025-01-10T08:00:00.000Z',
      },
      {
        id: 'cf-topup-in',
        direction: 'in',
        amount: 4_000_000,
        category: 'loan_repayment',
        reference_id: 'loan-topup-old-scan',
        description:
          'Pelunasan Kompensasi Top-Up Pinjaman (LN2501-0010) dari Pencairan LN2506-0011 — 90040001 - Gita Lestari',
        transaction_date: '2025-06-15',
        created_by: 'admin-1',
        created_at: '2025-06-15T08:00:00.000Z',
      },
      {
        id: 'cf-topup-new-disb',
        direction: 'out',
        amount: 8_000_000,
        category: 'loan_disbursement',
        reference_id: 'loan-topup-new-scan',
        description: 'Pencairan Pinjaman [LN2506-0011] — 90040001 - Gita Lestari',
        transaction_date: '2025-06-15',
        created_by: 'admin-1',
        created_at: '2025-06-15T08:00:00.000Z',
      },
      {
        id: 'cf-topup-new-repay',
        direction: 'in',
        amount: 8_000_000,
        category: 'loan_repayment',
        reference_id: 'PINJ-BATCH-2026-01-POLRES',
        description: 'Angsuran Pinjaman Batch 2026-01 [PINJ-BATCH-2026-01-POLRES]',
        transaction_date: '2026-01-15',
        created_by: 'admin-1',
        created_at: '2026-01-15T08:00:00.000Z',
      }
    );

    const scanRes = await auditOrphanScanGet(
      makeContext('https://example.com/api/audit-orphan/scan?year=2026', 'GET', db)
    );
    expect(scanRes.status).toBe(200);
    const scanBody = (await scanRes.json()) as {
      year: number;
      totalIssues: number;
      summaryByCategory: Record<string, number>;
      issues: Array<unknown>;
      summary: { totalCount: number };
    };
    bodies.push(scanBody);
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

    assertCleanEngine1Invariants(db, bodies);
  });

  it('hardens approve.ts & reject.ts against race conditions (409 Conflict + 0 duplicate cash_flow), uses incremental dashboard_metrics, returns patch payload, and serves lightweight approval_counts', async () => {
    const db = createStatefulEngine1Db({
      members: [
        makeMember('m-1', '90090001', 'Budi Santoso'),
        makeMember('m-2', '90090002', 'Siti Aminah'),
        makeMember('m-3', '90090003', 'Agus Wijaya'),
      ],
    });
    const pendingRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-1',
        loan_type_code: 'REGULER',
        principal_amount: 12_000_000,
        tenor: 12,
        transaction_date: '2026-04-01',
      })
    );
    expect(pendingRes.status).toBe(201);
    const pendingLoan = ((await pendingRes.json()) as { loan: { id: string } }).loan;

    // 1. Lightweight ?mode=approval_counts (0 JOIN anggota/loan_types)
    const beforeCountsSqlLen = db.executedSql.length;
    const countsRes = await loansListGet(
      makeContext('https://example.com/api/loans?mode=approval_counts', 'GET', db)
    );
    expect(countsRes.status).toBe(200);
    const countsBody = (await countsRes.json()) as {
      pending: number;
      approved: number;
      rejected: number;
      paid: number;
      total: number;
    };
    expect(countsBody).toEqual({ pending: 1, approved: 0, rejected: 0, paid: 0, total: 1 });
    const countsQueries = db.executedSql.slice(beforeCountsSqlLen).map((q) => q.sql);
    expect(countsQueries.some((s) => s.includes('GROUP BY status'))).toBe(true);
    expect(countsQueries.some((s) => s.includes('JOIN anggota'))).toBe(false);

    // 2. Normal approve: incremental dashboard_metrics + updated_loan + sync_version
    const beforeApproveSqlLen = db.executedSql.length;
    const approveRes = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${pendingLoan.id}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-04-01' },
        { id: pendingLoan.id }
      )
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as {
      success: boolean;
      updated_loan?: Record<string, unknown>;
      settled_loan_id?: string | null;
      sync_version?: number;
    };
    expect(approveBody.success).toBe(true);
    expect(approveBody.updated_loan?.id).toBe(pendingLoan.id);
    expect(approveBody.updated_loan?.status).toBe('active');
    expect(approveBody.settled_loan_id).toBeNull();
    expect(typeof approveBody.sync_version).toBe('number');

    const approveQueries = db.executedSql.slice(beforeApproveSqlLen);
    expect(
      approveQueries.some((q) => q.sql.includes('UPDATE dashboard_metrics') && q.sql.includes('active_loans_count + ?'))
    ).toBe(true);
    // 0 full table scan recalculation queries (INSERT OR REPLACE INTO dashboard_metrics)
    expect(approveQueries.some((q) => q.sql.includes('INSERT OR REPLACE INTO dashboard_metrics'))).toBe(false);
    expect(approveQueries.some((q) => q.sql.includes("AND status = 'pending'"))).toBe(false);
    expect(approveQueries.some((q) => q.sql.includes('AND status = ?'))).toBe(true);
    expect(approveQueries.some((q) => q.sql.includes("WHERE EXISTS (SELECT 1 FROM loans WHERE id = ? AND status = 'active' AND updated_at = ?)"))).toBe(true);

    // 3. Simulate race condition on approve.ts where UPDATE loans returns meta.changes = 0 -> 409 Conflict + 0 duplicate cash_flow
    const raceLoanRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-2',
        loan_type_code: 'REGULER',
        principal_amount: 6_000_000,
        tenor: 6,
        transaction_date: '2026-04-02',
      })
    );
    const raceLoan = ((await raceLoanRes.json()) as { loan: { id: string } }).loan;
    const cashFlowCountBeforeRace = db.state.cashFlows.length;

    const origBatch = db.batch.bind(db);
    db.batch = async (stmts: Parameters<typeof origBatch>[0]) => {
      // Simulate concurrent winner already transitioning loan to 'active' with a different updated_at before batch runs
      const row = db.state.loans.find((l) => l.id === raceLoan.id);
      if (row) {
        row.status = 'active';
        row.updated_at = '2026-04-02T00:00:00.001Z';
      }
      return origBatch(stmts);
    };

    const raceApproveRes = await loanApprovePost(
      makeContext(
        `https://example.com/api/loans/${raceLoan.id}/approve`,
        'POST',
        db,
        { disbursed_date: '2026-04-02' },
        { id: raceLoan.id }
      )
    );
    db.batch = origBatch;
    expect(raceApproveRes.status).toBe(409);
    expect(db.state.cashFlows.length).toBe(cashFlowCountBeforeRace);

    // 4. Simulate race condition on reject.ts where status changed before UPDATE -> 409 Conflict
    const rejectRaceLoanRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-3',
        loan_type_code: 'REGULER',
        principal_amount: 5_000_000,
        tenor: 5,
        transaction_date: '2026-04-03',
      })
    );
    const rejectRaceLoan = ((await rejectRaceLoanRes.json()) as { loan: { id: string } }).loan;

    const origPrepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const stmt = origPrepare(sql);
      if (sql.includes("SET status = 'rejected'") && sql.includes("AND status = 'pending'")) {
        const origBind = stmt.bind.bind(stmt);
        stmt.bind = (...args: unknown[]) => {
          const bound = origBind(...args);
          const target = db.state.loans.find((l) => l.id === rejectRaceLoan.id);
          if (target) target.status = 'rejected';
          return bound;
        };
      }
      return stmt;
    }) as typeof db.prepare;

    const rejectRaceRes = await loanRejectPost(
      makeContext(
        `https://example.com/api/loans/${rejectRaceLoan.id}/reject`,
        'POST',
        db,
        { reason: 'Double reject race' },
        { id: rejectRaceLoan.id }
      )
    );
    db.prepare = origPrepare;
    expect(rejectRaceRes.status).toBe(409);
  });

  it('uses SARGable range for generateNextLoanNumber, pushes down member_id on pending GET /api/loans, and blocks duplicate pending loans with 409', async () => {
    const db = createStatefulEngine1Db({
      members: [
        makeMember('m-dup', '555555', 'Serda Guard', { master_thp: 9_000_000 }),
      ],
      loanTypes: [
        {
          id: 'lt-reg',
          code: 'REGULER',
          name: 'Pinjaman Reguler',
          max_duration_months: 24,
          financing_scheme: 'CASH_ZERO_INTEREST',
          default_markup_percent: 0,
          is_active: 1,
        },
        {
          id: 'lt-khs',
          code: 'KHUSUS',
          name: 'Pinjaman Khusus',
          max_duration_months: 12,
          financing_scheme: 'CASH_ZERO_INTEREST',
          default_markup_percent: 0,
          is_active: 1,
        },
      ],
      loans: [
        makeLoanRow({
          id: 'loan-seed-01',
          loan_number: 'LN2612-0005',
          member_id: 'm-other',
          loan_type_id: 'lt-reg',
          loan_type_code: 'REGULER',
          status: 'active',
        }),
      ],
    });

    // 1. First pending submission succeeds and uses SARGable >= ? AND < ? (not LIKE)
    const firstRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-dup',
        loan_type_code: 'REGULER',
        principal_amount: 6_000_000,
        tenor: 6,
        transaction_date: '2026-12-10',
      })
    );
    expect(firstRes.status).toBe(201);
    const firstJson = (await firstRes.json()) as { loan: { loan_number: string; status: string } };
    expect(firstJson.loan.loan_number).toBe('LN2612-0006');
    expect(firstJson.loan.status).toBe('pending');

    const genQueries = db.executedSql.filter((q) => q.sql.includes('SELECT loan_number FROM loans'));
    expect(genQueries.length).toBeGreaterThan(0);
    expect(genQueries.every((q) => q.sql.includes('loan_number >= ? AND loan_number < ?'))).toBe(true);
    expect(genQueries.some((q) => q.sql.includes('LIKE'))).toBe(false);

    // 2. Duplicate pending submission for same (member_id, loan_type_code) -> 409 Conflict
    const dupRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-dup',
        loan_type_code: 'REGULER',
        principal_amount: 4_000_000,
        tenor: 4,
        transaction_date: '2026-12-11',
      })
    );
    expect(dupRes.status).toBe(409);
    const dupJson = (await dupRes.json()) as { error: string };
    expect(dupJson.error).toContain('LN2612-0006');

    // 3. Different loan_type_code is still allowed
    const diffTypeRes = await loansCreatePost(
      makeContext('https://example.com/api/loans', 'POST', db, {
        member_id: 'm-dup',
        loan_type_code: 'KHUSUS',
        principal_amount: 3_000_000,
        tenor: 3,
        transaction_date: '2026-12-11',
      })
    );
    expect(diffTypeRes.status).toBe(201);

    // 4. GET /api/loans?member_id=m-dup with pending rows pushes down l.member_id = ? and avoids LOWER(l.status)
    const beforeGetCount = db.executedSql.length;
    const listRes = await loansListGet(
      makeContext('https://example.com/api/loans?member_id=m-dup&realtime=1', 'GET', db)
    );
    expect(listRes.status).toBe(200);
    const getQueries = db.executedSql.slice(beforeGetCount);
    const pendingLookupQuery = getQueries.find((q) => q.sql.includes('SELECT refinanced_loan_id'));
    expect(pendingLookupQuery).toBeDefined();
    expect(pendingLookupQuery!.sql).toContain('WHERE l.member_id = ?');
    expect(pendingLookupQuery!.sql).not.toContain('LOWER(l.status)');
    expect(pendingLookupQuery!.sql).not.toContain('LOWER(status)');
  });
});
