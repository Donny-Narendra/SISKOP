import {
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
  type FlexibleCreditType,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildMarkFiscalMonthDirtyStmt,
  extractValidYmd,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES,
  isFlexibleCreditCashFlowCategory,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';

const DEFAULT_CUTOFF_DATE = '2026-03-01';
const SHORT_MONTH_NAMES_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Ags',
  'Sep',
  'Okt',
  'Nov',
  'Des',
] as const;

const MEMBER_DEPOSIT_TYPE_PRIORITY: Record<string, number> = {
  Pokok: 1,
  Wajib: 2,
  Belanja: 3,
  Lebaran: 4,
  'Angsuran Pinjaman': 6,
};

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuditDatasetTable =
  | 'cash_flow'
  | 'deposit_transactions'
  | 'member_deposits'
  | 'deposit_types'
  | 'anggota'
  | 'loans'
  | 'loan_types'
  | 'loan_schedules'
  | 'loan_repayments'
  | 'failed_debits'
  | 'failed_debit_transactions'
  | 'flexible_credits'
  | 'sales'
  | 'sale_items'
  | 'products'
  | 'store_credit_payments'
  | 'purchases'
  | 'purchase_returns'
  | 'member_clearance_logs'
  | 'system_settings'
  | 'lebaran_disbursement_cycles'
  | 'lebaran_disbursement_items'
  | 'cashier_shifts'
  | 'users'
  | 'audit_logs';

const ALL_AUDIT_TABLES: AuditDatasetTable[] = [
  'cash_flow',
  'deposit_transactions',
  'member_deposits',
  'deposit_types',
  'anggota',
  'loans',
  'loan_types',
  'loan_schedules',
  'loan_repayments',
  'failed_debits',
  'failed_debit_transactions',
  'flexible_credits',
  'sales',
  'sale_items',
  'products',
  'store_credit_payments',
  'purchases',
  'purchase_returns',
  'member_clearance_logs',
  'system_settings',
  'lebaran_disbursement_cycles',
  'lebaran_disbursement_items',
  'cashier_shifts',
  'users',
  'audit_logs',
];

const TRACE_BACK_DEFAULT_TABLES: AuditDatasetTable[] = [
  'cash_flow',
  'deposit_transactions',
  'loan_repayments',
  'member_deposits',
  'loans',
  'loan_types',
  'deposit_types',
  'anggota',
  'flexible_credits',
];

const MESIN3_CASH_FLOW_CATEGORIES: ReadonlySet<string> = new Set<string>([
  'PELUNASAN_BON_TOKO',
  'TALANGAN_GAGAL_DEBET',
  'PELUNASAN_GAGAL_DEBET',
  'PENCAIRAN_BAYAR_SENDIRI',
  'ANGSURAN_BAYAR_SENDIRI',
  'FLEXIBLE_CREDIT_DISBURSEMENT',
  'FLEXIBLE_CREDIT_REPAYMENT',
  'PELUNASAN_SISA_KLIRING',
  ...Object.values(FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES)
    .flatMap((pair): Array<string | null> => [pair.in, pair.out])
    .filter((cat): cat is string => typeof cat === 'string' && cat.trim().length > 0)
    .map((cat) => cat.trim().toUpperCase().replace(/[-\s]+/g, '_')),
]);

function normalizeAuditCategoryKey(category?: string | null): string {
  return String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[-\s]+/g, '_');
}

function isMesin3CashFlowAuditCategory(category?: string | null): boolean {
  const key = normalizeAuditCategoryKey(category);
  if (!key) return false;
  return MESIN3_CASH_FLOW_CATEGORIES.has(key) || isFlexibleCreditCashFlowCategory(category);
}

interface FlexibleCreditAuditRow {
  id: string;
  member_id: string;
  credit_type: FlexibleCreditType | string;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  status: string;
  closed_at: string | null;
  additions_json: string | null;
  installments_json: string | null;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface AuditRowRecord {
  [key: string]: unknown;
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

interface DepositTxRow {
  id: string;
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  for_month: number | null;
  for_year: number | null;
  transaction_date: string | null;
  payment_method: string | null;
  reference_no: string | null;
  description: string | null;
  notes: string | null;
  created_at: string;
}

interface MemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
}

interface MemberBasicRow {
  id: string;
  nrp: string;
  nama: string;
}

interface LoanRepaymentRow {
  id: string;
  loan_id: string;
  schedule_id: string | null;
  amount_paid: number;
  payment_method: string | null;
  payment_date: string | null;
  receipt_number: string | null;
  notes: string | null;
  created_at: string;
}

interface FailedDebitRow {
  id: string;
  member_id: string;
  total_principal: number;
  total_paid: number;
  remaining_balance: number;
  status: string;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface FailedDebitTxRow {
  id: string;
  failed_debit_id: string;
  tx_type: string;
  amount: number;
  receipt_number: string | null;
  tx_date: string | null;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string | null;
  description: string | null;
  created_at: string;
}

interface RepairInsertInput {
  id?: unknown;
  direction?: unknown;
  amount?: unknown;
  category?: unknown;
  reference_id?: unknown;
  description?: unknown;
  transaction_date?: unknown;
  created_at?: unknown;
}

interface RepairUpdateInput {
  id?: unknown;
  amount?: unknown;
  reference_id?: unknown;
  description?: unknown;
  transaction_date?: unknown;
}

interface RepairGroupInput {
  updates?: RepairUpdateInput[];
  deletes?: unknown[];
  inserts?: RepairInsertInput[];
}

function normalizeYmd(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return trimmed;
}

function extractYmdPrefix(value: unknown): string {
  const m = String(value || '').trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function stripResignedNrpPrefix(nrp?: string | null): string {
  return String(nrp || '')
    .replace(/^(?:\(lama\s*\d+\)\s*)+/i, '')
    .trim();
}

function isOpeningOrMigrationDepositDescription(desc?: string | null): boolean {
  const lower = String(desc || '').toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('saldo awal') ||
    lower.includes('cut-off') ||
    lower.includes('migra') ||
    lower.includes('historical') ||
    lower.includes('one-time') ||
    lower.includes('belum teralokasi')
  );
}

function isOpeningDepositTransaction(
  tx: Pick<DepositTxRow, 'transaction_type' | 'description' | 'for_year' | 'for_month'>,
  cutOffDateStr?: string | null
): boolean {
  if (String(tx.transaction_type || '').toLowerCase() !== 'deposit') {
    return false;
  }
  const desc = String(tx.description || '').toLowerCase();
  if (
    desc.includes('saldo awal') ||
    desc.includes('cut-off') ||
    desc.includes('migra') ||
    desc.includes('historical') ||
    desc.includes('one-time')
  ) {
    return true;
  }
  if (
    desc.includes('setoran') ||
    desc.includes('pelunasan') ||
    desc.includes('mandiri') ||
    desc.includes('angsuran')
  ) {
    return false;
  }

  const normalizedCutOff = normalizeYmd(cutOffDateStr) || DEFAULT_CUTOFF_DATE;
  const cutOffYear = Number(normalizedCutOff.slice(0, 4));
  const cutOffMonth = Number(normalizedCutOff.slice(5, 7));

  const fy =
    tx.for_year !== null && tx.for_year !== undefined ? Number(tx.for_year) : Number.NaN;
  const fm =
    tx.for_month !== null && tx.for_month !== undefined ? Number(tx.for_month) : Number.NaN;

  if (
    !Number.isNaN(fy) &&
    (fy < cutOffYear || (fy === cutOffYear && !Number.isNaN(fm) && fm < cutOffMonth))
  ) {
    return true;
  }

  if (Number.isNaN(fy) && Number.isNaN(fm)) {
    return true;
  }

  return false;
}

function formatMatrixDepositPeriodLabel(month?: number | null, year?: number | null): string {
  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y <= 0) {
    return '-';
  }
  return `${SHORT_MONTH_NAMES_ID[m - 1]} ${y}`;
}

function formatMatrixDepositCashFlowDescription(params: {
  depositTypeName?: string | null;
  month?: number | null;
  year?: number | null;
  memberNrp?: string | null;
  memberName?: string | null;
  referenceNo?: string | null;
}): string {
  const depositLabel = String(params.depositTypeName || '').trim() || 'Simpanan Anggota';
  const periodLabel = formatMatrixDepositPeriodLabel(params.month, params.year);
  const periodSegment = periodLabel !== '-' ? ` [${periodLabel}]` : '';

  const nrp = String(params.memberNrp || '').trim();
  const nama = String(params.memberName || '').trim();
  const hasNrp = nrp !== '' && nrp !== '-';
  const hasNama = nama !== '' && nama !== '-';
  const memberSegment =
    hasNrp && hasNama ? `${nrp} - ${nama}` : hasNama ? nama : hasNrp ? nrp : '';

  const refNo = String(params.referenceNo || '').trim();
  const kwitansiSuffix = refNo ? ` (${refNo})` : '';

  if (memberSegment) {
    return `Setoran ${depositLabel}${periodSegment} — ${memberSegment}${kwitansiSuffix}`;
  }
  return `Setoran ${depositLabel}${periodSegment}${kwitansiSuffix}`;
}

function isMemberDepositBatchCategory(category?: string | null): boolean {
  const normalized = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return normalized === 'SETORAN_ANGGOTA';
}

function hasMemberDepositTypeComponents(description?: string | null): boolean {
  return /^Setoran\s+Anggota\s*\([^)]+\)/i.test(String(description || '').trim());
}

function extractReceiptCodeFromCashFlow(
  referenceId?: string | null,
  description?: string | null
): string | null {
  const refTrimmed = String(referenceId || '').trim();
  if (/^(KW-[A-Z0-9/_-]+|(?:KW|KS|KB)\d{4}-\d{4,})$/i.test(refTrimmed)) {
    return refTrimmed.toUpperCase();
  }

  const desc = String(description || '');
  const bracketMatch = desc.match(/\[(KW-[A-Z0-9/_-]+|(?:KW|KS|KB)\d{4}-\d{4,})\]/i);
  if (bracketMatch?.[1]) {
    return bracketMatch[1].toUpperCase();
  }

  const setorMatch = desc.match(/\b(KW-SETOR-[A-Z0-9/_-]+|KS\d{4}-\d{4,})\b/i);
  if (setorMatch?.[1]) {
    return setorMatch[1].toUpperCase();
  }

  const kwMatch = desc.match(/\b(KW-[A-Z0-9/_-]+|(?:KW|KS|KB)\d{4}-\d{4,})\b/i);
  if (kwMatch?.[1]) {
    return kwMatch[1].toUpperCase();
  }

  return null;
}

function extractMemberNrpFromDepositDescription(description?: string | null): string | null {
  const desc = String(description || '');
  const parenMatch = desc.match(/\((\d{5,})\)/);
  if (parenMatch?.[1]) return parenMatch[1];

  const dashMatch = desc.match(/[—–-]\s*(?:\(lama\s*\d+\)\s*)?(\d{5,})\s*-/);
  if (dashMatch?.[1]) return dashMatch[1];

  return null;
}

function depositTxMatchesReceipt(tx: DepositTxRow, receiptCodeUpper: string): boolean {
  if (!receiptCodeUpper) return false;
  const refNo = String(tx.reference_no || '').trim().toUpperCase();
  if (refNo === receiptCodeUpper || refNo.includes(receiptCodeUpper)) return true;

  const notes = String(tx.notes || '').toUpperCase();
  if (notes.includes(receiptCodeUpper)) return true;

  const desc = String(tx.description || '').toUpperCase();
  if (desc.includes(receiptCodeUpper)) return true;

  return false;
}

function loanRepaymentMatchesReceipt(rep: LoanRepaymentRow, receiptCodeUpper: string): boolean {
  if (!receiptCodeUpper) return false;
  const repNo = String(rep.receipt_number || '').trim().toUpperCase();
  if (
    repNo === receiptCodeUpper ||
    repNo.startsWith(`${receiptCodeUpper}-L`) ||
    repNo.includes(receiptCodeUpper)
  ) {
    return true;
  }
  const notes = String(rep.notes || '').toUpperCase();
  return notes.includes(receiptCodeUpper);
}

function getDateCandidates(raw?: string | null): string[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return [];
  const candidates = new Set<string>();
  const prefixMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (prefixMatch) {
    candidates.add(prefixMatch[1]);
  }
  if (trimmed.length > 10) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      candidates.add(parsed.toISOString().slice(0, 10));
      candidates.add(
        new Date(parsed.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10)
      );
    }
  }
  return Array.from(candidates);
}

function hasCommonDate(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  const setB = new Set(b);
  return a.some((d) => setB.has(d));
}

function selectBestMatchedDepositRowsForAmount(
  sameDayRows: DepositTxRow[],
  journalAmount: number,
  journalCreatedAt: string
): DepositTxRow[] {
  if (sameDayRows.length === 0) return [];
  const totalAll = sameDayRows.reduce(
    (s, r) => s + Math.round(Number(r.amount || 0)),
    0
  );
  if (journalAmount <= 0 || totalAll === journalAmount) {
    return sameDayRows;
  }

  const byRef = new Map<string, DepositTxRow[]>();
  for (const row of sameDayRows) {
    const key = String(row.reference_no || '').trim().toUpperCase();
    if (!key) continue;
    const list = byRef.get(key) || [];
    list.push(row);
    byRef.set(key, list);
  }
  for (const group of byRef.values()) {
    const groupSum = group.reduce(
      (s, r) => s + Math.round(Number(r.amount || 0)),
      0
    );
    if (groupSum === journalAmount) {
      return group;
    }
  }

  const journalMs = new Date(journalCreatedAt).getTime();
  if (!Number.isNaN(journalMs)) {
    const withinWindow = sameDayRows.filter((row) => {
      const txMs = new Date(row.created_at || '').getTime();
      return !Number.isNaN(txMs) && Math.abs(txMs - journalMs) <= 60_000;
    });
    const windowSum = withinWindow.reduce(
      (s, r) => s + Math.round(Number(r.amount || 0)),
      0
    );
    if (withinWindow.length > 0 && windowSum === journalAmount) {
      return withinWindow;
    }
  }

  return sameDayRows;
}

function normalizeDepositTypeShortName(
  codeOrName?: string | null,
  fallbackName?: string | null
): string | null {
  const code = String(codeOrName || '').trim().toUpperCase();
  const combined = `${codeOrName || ''} ${fallbackName || ''}`.trim().toLowerCase();

  if (!combined) return null;

  if (code === 'POKOK' || code === 'SP' || combined.includes('pokok')) {
    return 'Pokok';
  }
  if (code === 'WAJIB' || code === 'SW' || combined.includes('wajib')) {
    return 'Wajib';
  }
  if (
    code === 'BELANJA' ||
    code === 'SB' ||
    combined.includes('belanja') ||
    combined.includes('toko')
  ) {
    return 'Belanja';
  }
  if (
    code === 'LEBARAN' ||
    code === 'SL' ||
    code === 'SHR' ||
    code === 'HARI_RAYA' ||
    code === 'THR' ||
    combined.includes('lebaran') ||
    combined.includes('hari raya')
  ) {
    return 'Lebaran';
  }
  if (
    code === 'PINJAMAN' ||
    combined.includes('pinjaman') ||
    combined.includes('angsuran')
  ) {
    return 'Angsuran Pinjaman';
  }

  const fbTrimmed = String(fallbackName || '').trim();
  const rawCandidate =
    fbTrimmed && fbTrimmed !== '-' ? fbTrimmed : String(codeOrName || '').trim();
  if (!rawCandidate || rawCandidate === '-') return null;

  const cleaned = rawCandidate
    .replace(/^setoran\s+/i, '')
    .replace(/^simpanan\s+/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();

  if (!cleaned || cleaned === '-') return null;
  return cleaned;
}

function buildMemberDepositTypeSummary(
  inputs: Array<{ code?: string | null; name?: string | null; category?: string | null }>
): string {
  const uniqueByLower = new Map<string, string>();
  for (const item of inputs) {
    const shortName =
      item.category === 'loan'
        ? 'Angsuran Pinjaman'
        : normalizeDepositTypeShortName(item.code, item.name);
    if (!shortName) continue;
    const key = shortName.toLowerCase();
    if (!uniqueByLower.has(key)) {
      uniqueByLower.set(key, shortName);
    }
  }

  return Array.from(uniqueByLower.values())
    .sort((a, b) => {
      const prioA = MEMBER_DEPOSIT_TYPE_PRIORITY[a] ?? 5;
      const prioB = MEMBER_DEPOSIT_TYPE_PRIORITY[b] ?? 5;
      if (prioA !== prioB) return prioA - prioB;
      return a.localeCompare(b, 'id');
    })
    .join(', ');
}

function formatMemberDepositCashFlowDescription(params: {
  typeSummary?: string | null;
  memberName?: string | null;
  memberNrp?: string | null;
  paymentMethodLabel?: string | null;
  receiptNo?: string | null;
}): string {
  const nama = String(params.memberName || '').trim() || 'Anggota';
  const nrp = String(params.memberNrp || '').trim();
  const nrpSeg = nrp && nrp !== '-' ? ` (${nrp})` : '';
  const method = String(params.paymentMethodLabel || '').trim();
  const methodSeg = method ? ` - ${method}` : '';
  const receipt = String(params.receiptNo || '').trim();
  const receiptSeg = receipt ? ` [${receipt}]` : '';
  const tail = `${nama}${nrpSeg}${methodSeg}${receiptSeg}`;

  const summary = String(params.typeSummary || '').trim();
  if (summary) {
    return `Setoran Anggota (${summary}) — ${tail}`;
  }
  return `Setoran Anggota ${tail}`;
}

function injectDepositTypesIntoMemberDepositDescription(
  originalDescription: string | null | undefined,
  typeSummary: string,
  fallbackMeta?: {
    memberName?: string | null;
    memberNrp?: string | null;
    paymentMethodLabel?: string | null;
    receiptNo?: string | null;
  }
): string {
  const summary = String(typeSummary || '').trim();
  const orig = String(originalDescription || '').trim();

  if (!summary) return orig;
  if (hasMemberDepositTypeComponents(orig)) return orig;

  if (!orig || orig === '-') {
    return formatMemberDepositCashFlowDescription({
      typeSummary: summary,
      ...fallbackMeta,
    });
  }

  if (/^Setoran\s+Anggota\b/i.test(orig)) {
    const rest = orig.replace(/^Setoran\s+Anggota(?:\s*[—–-]\s*|\s+)/i, '').trim();
    if (rest) {
      return `Setoran Anggota (${summary}) — ${rest}`;
    }
    return formatMemberDepositCashFlowDescription({
      typeSummary: summary,
      ...fallbackMeta,
    });
  }

  return `Setoran Anggota (${summary}) — ${orig}`;
}

async function queryAuditTable(
  db: D1Database,
  table: AuditDatasetTable
): Promise<AuditRowRecord[]> {
  switch (table) {
    case 'cash_flow': {
      const res = await db
        .prepare(
          `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
           FROM cash_flow
           ORDER BY created_at ASC, id ASC`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'deposit_transactions': {
      const res = await db
        .prepare(
          `SELECT id, member_deposit_id, amount, transaction_type, for_month, for_year,
                  period_month, period_year, transaction_date, payment_method, reference_no,
                  reference_id, description, notes, created_by, created_at
           FROM deposit_transactions`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'member_deposits': {
      const res = await db
        .prepare(
          `SELECT id, member_id, deposit_type_id, is_terminated, balance, created_at, updated_at
           FROM member_deposits`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'deposit_types': {
      const res = await db
        .prepare(
          `SELECT id, code, name, frequency_type, default_amount, can_be_withdrawn, is_active
           FROM deposit_types`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'anggota': {
      const res = await db
        .prepare(
          `SELECT id, nomor_referensi, nrp, nama, satker, tanggal_lahir, status, membership_status,
                  bank_name, bank_account_number, created_at, updated_at
           FROM anggota`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'loans': {
      const res = await db
        .prepare(
          `SELECT l.id, l.loan_number, l.member_id, l.loan_type_id,
                  lt.name AS loan_type_name, lt.code AS loan_type_code, lt.financing_scheme,
                  l.refinanced_loan_id, l.topup_settlement_amount, l.purpose, l.item_description,
                  l.amount, l.principal_amount, l.cost_price, l.markup_amount, l.tenor,
                  l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
                  l.sisa_pinjaman, l.status, l.start_date, l.transaction_date, l.disbursed_at,
                  l.approved_by, l.approved_at, l.applied_at, l.notes, l.created_at, l.updated_at
           FROM loans l
           LEFT JOIN loan_types lt ON lt.id = l.loan_type_id`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'loan_types': {
      const res = await db
        .prepare(
          `SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active
           FROM loan_types`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'loan_schedules': {
      const res = await db
        .prepare(
          `SELECT id, loan_id, period_number, due_date, target_amount, principal_portion,
                  margin_portion, paid_amount, status, created_at, updated_at
           FROM loan_schedules`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'loan_repayments': {
      const res = await db
        .prepare(
          `SELECT id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
                  period_year, period_month, transaction_date, payment_date, payment_method,
                  receipt_number, notes, created_by, created_at
           FROM loan_repayments`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'failed_debits': {
      const res = await db
        .prepare(
          `SELECT id, member_id, total_principal, total_paid, remaining_balance, status,
                  period_year, period_month, transaction_date, notes, created_by, created_at, updated_at
           FROM failed_debits`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'failed_debit_transactions': {
      const res = await db
        .prepare(
          `SELECT id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method,
                  receipt_number, tx_date, period_year, period_month, transaction_date,
                  description, created_by, created_at
           FROM failed_debit_transactions`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'sales': {
      const res = await db
        .prepare(
          `SELECT id, sale_number, member_id, cashier_id, shift_id, subtotal, discount,
                  total_amount, paid_cash, paid_deposit, paid_credit, payment_scheme, sale_status,
                  expires_at, transaction_date, period_year, period_month, notes, created_at
           FROM sales`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'sale_items': {
      const res = await db
        .prepare(
          `SELECT id, sale_id, product_id, product_name, qty, price, buy_price, subtotal, created_at
           FROM sale_items`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'products': {
      const res = await db
        .prepare(
          `SELECT id, sku, name, category_id, unit, buy_price, sell_price, stock, is_active
           FROM products`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'store_credit_payments': {
      const res = await db
        .prepare(
          `SELECT id, sale_id, member_id, amount, payment_date, transaction_date, period_year,
                  period_month, payment_method, receipt_number, notes, created_by, created_at
           FROM store_credit_payments`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'purchases': {
      const res = await db
        .prepare(
          `SELECT id, invoice_number, supplier_id, supplier_name, purchase_date, total_amount,
                  payment_status, notes, created_by, created_at, updated_at
           FROM purchases`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'purchase_returns': {
      const res = await db
        .prepare(
          `SELECT id, return_number, return_date, supplier_id, supplier_name, original_invoice_number,
                  return_type, claim_status, total_amount, replacement_received_at, notes,
                  created_by, created_at, updated_at
           FROM purchase_returns`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'member_clearance_logs': {
      const res = await db
        .prepare(
          `SELECT id, anggota_id, settlement_type, total_savings, total_loans, net_amount,
                  payment_method, notes, processed_by, created_at
           FROM member_clearance_logs`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'system_settings': {
      const res = await db
        .prepare('SELECT key, value, updated_at FROM system_settings')
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'lebaran_disbursement_cycles': {
      const res = await db
        .prepare(
          `SELECT id, cycle_name, disbursement_date, cut_off_date, source_type, total_members,
                  total_amount, status, notes, created_by, approved_by, approved_at, created_at, updated_at
           FROM lebaran_disbursement_cycles`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'lebaran_disbursement_items': {
      const res = await db
        .prepare(
          `SELECT id, cycle_id, member_id, nrp, member_name, bank_account, amount_disbursed, created_at
           FROM lebaran_disbursement_items`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'cashier_shifts': {
      const res = await db
        .prepare(
          `SELECT id, cashier_id, shift_number, opened_at, closed_at, initial_cash, cash_sales,
                  expected_cash, actual_cash, difference, status, notes, created_at
           FROM cashier_shifts`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'users': {
      const res = await db
        .prepare(
          `SELECT id, email, full_name, full_name AS nama, role, is_active
           FROM users`
        )
        .all<AuditRowRecord>();
      return res.results ?? [];
    }
    case 'flexible_credits': {
      const res = await db
        .prepare(
          `SELECT id, member_id, credit_type, opened_date, last_addition_date, due_date,
                  total_principal_accumulated, total_paid, remaining_balance,
                  addition_count, installment_count, status, closed_at,
                  additions_json, installments_json, monthly_summary_json, yearly_summary_json,
                  created_at, updated_at
           FROM flexible_credits`
        )
        .all<AuditRowRecord>();
      return (res.results ?? []).map((row) => ({
        ...row,
        additions: parseFlexibleCreditAdditionsJson(row.additions_json),
        installments: parseFlexibleCreditInstallmentsJson(row.installments_json),
      }));
    }
    case 'audit_logs': {
      // Kebijakan D1 Mesin 1/2/3: 0 pembacaan dan 0 penulisan pada log audit lama.
      return [];
    }
  }
}

async function handleLoanCashFlowsGet(
  db: D1Database,
  url: URL
): Promise<Response> {
  let loanId = (url.searchParams.get('loan_id') || '').trim();
  let loanNumber = (url.searchParams.get('loan_number') || '').trim();
  const scheduleId = (url.searchParams.get('schedule_id') || '').trim();
  const memberNrp = (url.searchParams.get('member_nrp') || '').trim();

  if (!loanId && scheduleId) {
    const foundSched = await db
      .prepare('SELECT loan_id FROM loan_schedules WHERE id = ? LIMIT 1')
      .bind(scheduleId)
      .first<{ loan_id: string | null }>();
    if (foundSched?.loan_id) {
      loanId = foundSched.loan_id;
    }
  }

  if (!loanId && loanNumber) {
    const foundLoan = await db
      .prepare(
        `SELECT id, loan_number FROM loans
         WHERE UPPER(TRIM(loan_number)) = UPPER(TRIM(?))
         LIMIT 1`
      )
      .bind(loanNumber)
      .first<{ id: string; loan_number: string | null }>();
    if (foundLoan?.id) {
      loanId = foundLoan.id;
    }
  } else if (loanId && !loanNumber) {
    const foundLoan = await db
      .prepare('SELECT id, loan_number FROM loans WHERE id = ? LIMIT 1')
      .bind(loanId)
      .first<{ id: string; loan_number: string | null }>();
    if (foundLoan?.loan_number) {
      loanNumber = foundLoan.loan_number;
    }
  }

  const loanNumberUpper = loanNumber.toUpperCase();
  const schedulesPromise = loanId
    ? db
        .prepare(
          `SELECT id, loan_id, period_number, due_date, target_amount,
                  principal_portion, margin_portion, paid_amount, status
           FROM loan_schedules
           WHERE loan_id = ?
           ORDER BY period_number ASC`
        )
        .bind(loanId)
        .all<AuditRowRecord>()
    : Promise.resolve({ results: [] as AuditRowRecord[] });

  const repaymentsPromise = loanId
    ? db
        .prepare(
          `SELECT id, loan_id, schedule_id, amount_paid, principal_portion,
                  margin_portion, payment_method, payment_date, receipt_number, notes, created_at
           FROM loan_repayments
           WHERE loan_id = ?
           ORDER BY created_at ASC`
        )
        .bind(loanId)
        .all<AuditRowRecord>()
    : Promise.resolve({ results: [] as AuditRowRecord[] });

  const cfWhereClauses: string[] = [];
  const cfParams: unknown[] = [];

  if (loanId) {
    cfWhereClauses.push(
      'reference_id = ?',
      'reference_id IN (SELECT id FROM loan_schedules WHERE loan_id = ?)',
      'reference_id IN (SELECT id FROM loan_repayments WHERE loan_id = ?)'
    );
    cfParams.push(loanId, loanId, loanId);
  }
  if (scheduleId) {
    cfWhereClauses.push('reference_id = ?');
    cfParams.push(scheduleId);
  }
  if (loanNumberUpper) {
    cfWhereClauses.push("UPPER(COALESCE(description, '')) LIKE ?");
    cfParams.push(`%${loanNumberUpper}%`);
  }
  if (!loanNumberUpper && memberNrp) {
    cfWhereClauses.push("COALESCE(description, '') LIKE ?");
    cfParams.push(`%${memberNrp}%`);
  }

  const cfSql =
    cfWhereClauses.length > 0
      ? `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
         FROM cash_flow
         WHERE ${cfWhereClauses.join(' OR ')}
         ORDER BY created_at ASC, id ASC`
      : `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
         FROM cash_flow
         ORDER BY created_at ASC, id ASC`;

  const cfPromise = db
    .prepare(cfSql)
    .bind(...cfParams)
    .all<CashFlowRow>();

  const [cfRes, schedRes, repayRes] = await Promise.all([
    cfPromise,
    schedulesPromise,
    repaymentsPromise,
  ]);

  return jsonResponse({
    mode: 'loan_cash_flows',
    loan_id: loanId || null,
    loan_number: loanNumber || null,
    cash_flow: cfRes.results ?? [],
    loan_schedules: schedRes.results ?? [],
    loan_repayments: repayRes.results ?? [],
  });
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawMode = (url.searchParams.get('mode') || 'raw_audit_dataset').trim().toLowerCase();

  if (rawMode === 'loan_cash_flows') {
    return handleLoanCashFlowsGet(env.DB, url);
  }

  if (rawMode !== 'raw_audit_dataset' && rawMode !== 'trace_back') {
    return jsonResponse({ error: `Mode audit '${rawMode}' tidak dikenali.` }, 400);
  }

  const validTableSet = new Set<string>(ALL_AUDIT_TABLES);
  const rawTablesParam = (url.searchParams.get('tables') || '').trim();
  let targetTables: AuditDatasetTable[];

  if (rawTablesParam) {
    const requested = rawTablesParam
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const invalid = requested.filter((t) => !validTableSet.has(t));
    if (invalid.length > 0) {
      return jsonResponse(
        { error: `Nama tabel audit tidak dikenali: ${invalid.join(', ')}` },
        400
      );
    }
    targetTables = Array.from(new Set(requested)) as AuditDatasetTable[];
  } else {
    targetTables = rawMode === 'trace_back' ? TRACE_BACK_DEFAULT_TABLES : ALL_AUDIT_TABLES;
  }

  const results = await Promise.all(
    targetTables.map(async (table) => ({
      table,
      rows: await queryAuditTable(env.DB, table),
    }))
  );

  const payload: Record<string, unknown> = { mode: rawMode };
  for (const item of results) {
    payload[item.table] = item.rows;
  }

  return jsonResponse(payload);
};

async function handleSyncMatrixDeposits(
  env: { DB: D1Database },
  userId: string,
  rawCutOffOverride: unknown
): Promise<Response> {
  const [settingRow, txRes, cfRes, mdRes, anggotaRes, dtRes] = await Promise.all([
    env.DB.prepare(
      "SELECT value FROM system_settings WHERE key = 'initial_savings_effective_date' LIMIT 1"
    ).first<{ value: string | null }>(),
    env.DB.prepare(
      `SELECT id, member_deposit_id, transaction_type, amount, for_month, for_year,
              transaction_date, description, reference_no, payment_method, notes, created_at
       FROM deposit_transactions`
    ).all<DepositTxRow>(),
    env.DB.prepare(
      'SELECT id, category, direction, reference_id, description FROM cash_flow'
    ).all<Pick<CashFlowRow, 'id' | 'category' | 'direction' | 'reference_id' | 'description'>>(),
    env.DB.prepare(
      'SELECT id, member_id, deposit_type_id FROM member_deposits'
    ).all<MemberDepositRow>(),
    env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberBasicRow>(),
    env.DB.prepare('SELECT id, code, name FROM deposit_types').all<DepositTypeRow>(),
  ]);

  const actualCutOffDate =
    normalizeYmd(settingRow?.value) ||
    normalizeYmd(rawCutOffOverride) ||
    DEFAULT_CUTOFF_DATE;

  const candidateTxs = (txRes.results ?? []).filter((tx) => {
    if (!tx.id) return false;
    if (String(tx.transaction_type || '').toLowerCase() !== 'deposit') return false;
    if (toIntRupiah(tx.amount, 0) <= 0) return false;

    const fy =
      tx.for_year !== null && tx.for_year !== undefined ? Number(tx.for_year) : Number.NaN;
    const fm =
      tx.for_month !== null && tx.for_month !== undefined ? Number(tx.for_month) : Number.NaN;
    if (!Number.isInteger(fy) || fy <= 0 || !Number.isInteger(fm) || fm < 1 || fm > 12) {
      return false;
    }
    if (isOpeningOrMigrationDepositDescription(tx.description)) {
      return false;
    }
    if (isOpeningDepositTransaction(tx, actualCutOffDate)) {
      return false;
    }

    const refNoUpper = String(tx.reference_no || '').trim().toUpperCase();
    const notesUpper = String(tx.notes || '').toUpperCase();
    const descUpper = String(tx.description || '').toUpperCase();
    if (
      refNoUpper.startsWith('KW-SETOR-') ||
      notesUpper.includes('KW-SETOR-') ||
      descUpper.includes('KW-SETOR-')
    ) {
      return false;
    }
    return true;
  });

  if (candidateTxs.length === 0) {
    return jsonResponse({ syncedCount: 0, skippedCount: 0 });
  }

  const existingRefIds = new Set<string>();
  const existingBatchSetoranReceipts = new Set<string>();
  for (const cf of cfRes.results ?? []) {
    if (cf.reference_id) {
      existingRefIds.add(String(cf.reference_id));
    }
    const catNorm = String(cf.category || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (catNorm === 'SETORAN_ANGGOTA' && typeof cf.description === 'string') {
      const matches =
        cf.description.match(/\b(?:KW-SETOR-[A-Z0-9/-]+|KS\d{4}-\d{4,})\b/gi) || [];
      for (const code of matches) {
        existingBatchSetoranReceipts.add(code.toUpperCase());
      }
    }
  }

  const missingTxs = candidateTxs.filter((tx) => {
    if (existingRefIds.has(String(tx.id))) return false;
    const refNoUpper = String(tx.reference_no || '').trim().toUpperCase();
    if (refNoUpper && existingBatchSetoranReceipts.has(refNoUpper)) return false;
    return true;
  });

  const skippedCount = candidateTxs.length - missingTxs.length;
  if (missingTxs.length === 0) {
    return jsonResponse({ syncedCount: 0, skippedCount });
  }

  const mdMap = new Map<string, MemberDepositRow>();
  for (const md of mdRes.results ?? []) {
    if (md.id) mdMap.set(String(md.id), md);
  }
  const memberMap = new Map<string, MemberBasicRow>();
  for (const m of anggotaRes.results ?? []) {
    if (m.id) memberMap.set(String(m.id), m);
  }
  const dtMap = new Map<string, DepositTypeRow>();
  for (const dt of dtRes.results ?? []) {
    if (dt.id) dtMap.set(String(dt.id), dt);
  }

  const statements: D1PreparedStatement[] = [];
  let minTxDate: string | null = null;
  for (const tx of missingTxs) {
    const md = tx.member_deposit_id ? mdMap.get(String(tx.member_deposit_id)) : undefined;
    const member = md?.member_id ? memberMap.get(String(md.member_id)) : undefined;
    const dt = md?.deposit_type_id ? dtMap.get(String(md.deposit_type_id)) : undefined;

    const description = formatMatrixDepositCashFlowDescription({
      depositTypeName: dt?.name || null,
      month: Number(tx.for_month),
      year: Number(tx.for_year),
      memberNrp: member?.nrp || null,
      memberName: member?.nama || null,
      referenceNo: tx.reference_no || null,
    });

    const txDateFromRow = normalizeYmd(tx.transaction_date);
    const transactionDate =
      txDateFromRow ||
      getEffectivePeriodDateIso(Number(tx.for_year), Number(tx.for_month));
    minTxDate = pickEarliestDate(minTxDate, transactionDate);
    const createdAt = tx.created_at || new Date().toISOString();
    const cfId = crypto.randomUUID();

    statements.push(
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'in', ?, 'Setoran Simpanan', ?, ?, ?, ?, ?)`
      ).bind(
        cfId,
        toIntRupiah(tx.amount, 0),
        tx.id,
        description,
        transactionDate,
        userId,
        createdAt
      )
    );
  }

  const syncedCount = statements.length;
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  await executeChunkedBatch(env.DB, statements, 40);

  return jsonResponse({ syncedCount, skippedCount });
}

async function handleEnrichMemberDepositDescriptions(
  env: { DB: D1Database }
): Promise<Response> {
  const cfRes = await env.DB.prepare(
    'SELECT id, created_at, description, category, direction, amount, reference_id FROM cash_flow'
  ).all<Pick<CashFlowRow, 'id' | 'created_at' | 'description' | 'category' | 'direction' | 'amount' | 'reference_id'>>();

  const memberDepositRows = (cfRes.results ?? []).filter((r) =>
    isMemberDepositBatchCategory(r.category)
  );
  const targetRows = memberDepositRows.filter(
    (r) => r.id && !hasMemberDepositTypeComponents(r.description)
  );
  let skippedCount = memberDepositRows.length - targetRows.length;

  if (targetRows.length === 0) {
    return jsonResponse({ updatedCount: 0, skippedCount, resolvedDescriptions: {} });
  }

  const [txRes, repayRes, mdRes, dtRes, anggotaRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, member_deposit_id, transaction_type, amount, for_month, for_year,
              transaction_date, description, reference_no, payment_method, notes, created_at
       FROM deposit_transactions`
    ).all<DepositTxRow>(),
    env.DB.prepare(
      `SELECT id, loan_id, schedule_id, amount_paid, payment_method, payment_date,
              receipt_number, notes, created_at
       FROM loan_repayments`
    ).all<LoanRepaymentRow>(),
    env.DB.prepare(
      'SELECT id, member_id, deposit_type_id FROM member_deposits'
    ).all<MemberDepositRow>(),
    env.DB.prepare('SELECT id, code, name FROM deposit_types').all<DepositTypeRow>(),
    env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberBasicRow>(),
  ]);

  const depositTxsAll = (txRes.results ?? []).filter(
    (tx) => !tx.transaction_type || String(tx.transaction_type).toLowerCase() === 'deposit'
  );
  const allRepayments = repayRes.results ?? [];
  const allMds = mdRes.results ?? [];
  const allMembers = anggotaRes.results ?? [];

  const mdMap = new Map<string, MemberDepositRow>();
  for (const md of allMds) {
    if (md.id) mdMap.set(String(md.id), md);
  }
  const dtMap = new Map<string, DepositTypeRow>();
  for (const dt of dtRes.results ?? []) {
    if (dt.id) dtMap.set(String(dt.id), dt);
  }
  const memberMap = new Map<string, MemberBasicRow>();
  for (const m of allMembers) {
    if (m.id) memberMap.set(String(m.id), m);
  }

  const updateStatements: D1PreparedStatement[] = [];
  const resolvedDescriptions: Record<string, string> = {};

  for (const cfRow of targetRows) {
    const cfId = String(cfRow.id);
    const receiptCode = extractReceiptCodeFromCashFlow(cfRow.reference_id, cfRow.description);
    const rawRefId = String(cfRow.reference_id || '').trim();
    const memberNrpHint = extractMemberNrpFromDepositDescription(cfRow.description);
    const cfAmount = toIntRupiah(cfRow.amount, 0);

    let matchedTxs: DepositTxRow[] = [];
    let resolvedMember: MemberBasicRow | null = null;

    if (receiptCode) {
      matchedTxs = depositTxsAll.filter((tx) => depositTxMatchesReceipt(tx, receiptCode));
    }

    if (matchedTxs.length === 0 && rawRefId && UUID_REGEX.test(rawRefId)) {
      const txById = depositTxsAll.find((tx) => String(tx.id) === rawRefId);
      if (txById) {
        const txRef = String(txById.reference_no || '').trim().toUpperCase();
        if (txRef) {
          const batchMatches = depositTxsAll.filter((row) =>
            depositTxMatchesReceipt(row, txRef)
          );
          matchedTxs = batchMatches.length > 0 ? batchMatches : [txById];
        } else {
          matchedTxs = [txById];
        }
      }
    }

    if (
      matchedTxs.length === 0 &&
      (Boolean(memberNrpHint) || (Boolean(rawRefId) && UUID_REGEX.test(rawRefId)))
    ) {
      if (rawRefId && UUID_REGEX.test(rawRefId)) {
        resolvedMember = memberMap.get(rawRefId) ?? null;
      }
      if (!resolvedMember && memberNrpHint) {
        const cleanHint = stripResignedNrpPrefix(memberNrpHint);
        resolvedMember =
          allMembers.find((m) => stripResignedNrpPrefix(m.nrp) === cleanHint) ?? null;
      }

      if (resolvedMember?.id) {
        const memberMdIds = new Set(
          allMds
            .filter((md) => String(md.member_id) === String(resolvedMember?.id))
            .map((md) => String(md.id))
            .filter(Boolean)
        );
        if (memberMdIds.size > 0) {
          const cfDateCandidates = getDateCandidates(cfRow.created_at);
          const sameDayMemberTxs = depositTxsAll.filter((row) => {
            if (!memberMdIds.has(String(row.member_deposit_id || ''))) return false;
            if (isOpeningDepositTransaction(row)) return false;
            if (String(row.description || '').toLowerCase().includes('saldo awal')) {
              return false;
            }
            if (cfDateCandidates.length === 0) return true;
            const txDateCandidates = getDateCandidates(row.transaction_date || row.created_at);
            return hasCommonDate(cfDateCandidates, txDateCandidates);
          });
          matchedTxs = selectBestMatchedDepositRowsForAmount(
            sameDayMemberTxs,
            cfAmount,
            String(cfRow.created_at || '')
          );
        }
      }
    }

    const matchedTxSum = matchedTxs.reduce(
      (s, t) => s + toIntRupiah(t.amount, 0),
      0
    );
    const matchedLoanRepayments =
      receiptCode && (matchedTxs.length === 0 || (cfAmount > 0 && matchedTxSum < cfAmount))
        ? allRepayments.filter((rep) => loanRepaymentMatchesReceipt(rep, receiptCode))
        : [];

    const componentSources: Array<{
      code?: string | null;
      name?: string | null;
      category?: string | null;
    }> = [];

    for (const tx of matchedTxs) {
      const md = tx.member_deposit_id ? mdMap.get(String(tx.member_deposit_id)) : undefined;
      const dt = md?.deposit_type_id ? dtMap.get(String(md.deposit_type_id)) : undefined;
      componentSources.push({
        code: dt?.code ?? null,
        name:
          dt?.name ??
          (tx.description && String(tx.description).trim() !== '-'
            ? String(tx.description)
            : null),
      });
    }

    if (matchedLoanRepayments.length > 0) {
      componentSources.push({
        code: 'PINJAMAN',
        name: 'Angsuran Pinjaman',
        category: 'loan',
      });
    }

    const typeSummary = buildMemberDepositTypeSummary(componentSources);
    if (!typeSummary) {
      skippedCount += 1;
      continue;
    }

    let fallbackMeta:
      | {
          memberName?: string | null;
          memberNrp?: string | null;
          paymentMethodLabel?: string | null;
          receiptNo?: string | null;
        }
      | undefined;

    const rawDesc = String(cfRow.description || '').trim();
    if (!rawDesc || rawDesc === '-') {
      const firstTx = matchedTxs[0];
      const firstMd = firstTx?.member_deposit_id
        ? mdMap.get(String(firstTx.member_deposit_id))
        : undefined;
      const memberObj =
        resolvedMember ||
        (firstMd?.member_id ? memberMap.get(String(firstMd.member_id)) : undefined);
      const rawPayMethod = String(
        firstTx?.payment_method || matchedLoanRepayments[0]?.payment_method || ''
      )
        .trim()
        .toLowerCase();

      fallbackMeta = {
        memberName: memberObj?.nama ?? null,
        memberNrp: memberObj?.nrp ? stripResignedNrpPrefix(memberObj.nrp) : null,
        paymentMethodLabel:
          rawPayMethod === 'transfer_bank'
            ? 'Transfer Bank'
            : rawPayMethod === 'tunai'
            ? 'Tunai'
            : null,
        receiptNo: receiptCode,
      };
    }

    const newDescription = injectDepositTypesIntoMemberDepositDescription(
      cfRow.description,
      typeSummary,
      fallbackMeta
    );
    if (!newDescription || newDescription === rawDesc) {
      skippedCount += 1;
      continue;
    }

    resolvedDescriptions[cfId] = newDescription;
    updateStatements.push(
      env.DB.prepare(
        "UPDATE cash_flow SET description = ? WHERE id = ? AND COALESCE(description, '') != COALESCE(?, '')"
      ).bind(newDescription, cfId, newDescription)
    );
  }

  if (updateStatements.length > 0) {
    await executeChunkedBatch(env.DB, updateStatements, 40);
  }

  return jsonResponse({
    updatedCount: updateStatements.length,
    skippedCount,
    resolvedDescriptions,
  });
}

async function handleSyncFailedDebits(
  env: { DB: D1Database },
  userId: string
): Promise<Response> {
  const [fcRes, fdRes, cfRes, txRes, anggotaRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, member_id, credit_type, opened_date, last_addition_date, due_date,
              total_principal_accumulated, total_paid, remaining_balance,
              addition_count, installment_count, status, closed_at,
              additions_json, installments_json, monthly_summary_json, yearly_summary_json,
              created_at, updated_at
       FROM flexible_credits`
    ).all<FlexibleCreditAuditRow>(),
    env.DB.prepare(
      `SELECT id, member_id, total_principal, total_paid, remaining_balance, status,
              period_year, period_month, transaction_date, notes, created_at, updated_at
       FROM failed_debits`
    ).all<FailedDebitRow>(),
    env.DB.prepare(
      `SELECT id, direction, category, amount, reference_id, description, transaction_date, created_at
       FROM cash_flow`
    ).all<Pick<CashFlowRow, 'id' | 'direction' | 'category' | 'amount' | 'reference_id' | 'description' | 'transaction_date' | 'created_at'>>(),
    env.DB.prepare(
      `SELECT id, failed_debit_id, tx_type, amount, receipt_number, tx_date,
              period_year, period_month, transaction_date, description, created_at
       FROM failed_debit_transactions`
    ).all<FailedDebitTxRow>(),
    env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberBasicRow>(),
  ]);

  const allFlexibleCredits = fcRes.results ?? [];
  const flexibleCreditOwnedRefIds = new Set<string>();
  const migratedLegacyFdIds = new Set<string>();
  const flexibleTalanganMemberIds = new Set<string>();
  const flexibleTalanganRows: FlexibleCreditAuditRow[] = [];

  for (const fc of allFlexibleCredits) {
    const fcId = String(fc.id || '').trim();
    if (fcId) {
      flexibleCreditOwnedRefIds.add(fcId);
      flexibleCreditOwnedRefIds.add(fcId.toUpperCase());
      if (fcId.startsWith('fc-fd-')) {
        migratedLegacyFdIds.add(fcId.slice('fc-fd-'.length));
      }
    }
    const creditType = String(fc.credit_type || '').trim().toUpperCase();
    if (creditType === 'DANA_TALANGAN') {
      flexibleTalanganRows.push(fc);
      const mid = String(fc.member_id || '').trim();
      if (mid) flexibleTalanganMemberIds.add(mid);
    }
    for (const add of parseFlexibleCreditAdditionsJson(fc.additions_json)) {
      const ref = String(add.ref || '').trim();
      if (ref) {
        flexibleCreditOwnedRefIds.add(ref);
        flexibleCreditOwnedRefIds.add(ref.toUpperCase());
      }
    }
    for (const inst of parseFlexibleCreditInstallmentsJson(fc.installments_json)) {
      const ref = String(inst.ref || '').trim();
      if (ref) {
        flexibleCreditOwnedRefIds.add(ref);
        flexibleCreditOwnedRefIds.add(ref.toUpperCase());
      }
    }
  }

  const allFailedDebits = fdRes.results ?? [];
  const candidateFailedDebits = allFailedDebits.filter(
    (fd) =>
      fd.id &&
      (toIntRupiah(fd.total_principal, 0) > 0 || toIntRupiah(fd.total_paid, 0) > 0)
  );
  if (candidateFailedDebits.length === 0 && flexibleTalanganRows.length === 0) {
    return jsonResponse({ syncedCount: 0, skippedCount: 0 });
  }

  const resolveEffectiveYmd = (
    tx: FailedDebitTxRow | undefined,
    fd: FailedDebitRow,
    fallbackTimestamp?: string
  ): string => {
    const txDirect = extractYmdPrefix(tx?.transaction_date);
    if (txDirect) return txDirect;

    const py = Number(tx?.period_year);
    const pm = Number(tx?.period_month);
    if (
      Number.isInteger(py) &&
      py >= 1900 &&
      py <= 2100 &&
      Number.isInteger(pm) &&
      pm >= 1 &&
      pm <= 12
    ) {
      return getEffectivePeriodDateIso(py, pm);
    }

    const txLegacy = extractYmdPrefix(tx?.tx_date);
    if (txLegacy) return txLegacy;

    const fdDirect = extractYmdPrefix(fd.transaction_date);
    if (fdDirect) return fdDirect;

    const fdy = Number(fd.period_year);
    const fdm = Number(fd.period_month);
    if (
      Number.isInteger(fdy) &&
      fdy >= 1900 &&
      fdy <= 2100 &&
      Number.isInteger(fdm) &&
      fdm >= 1 &&
      fdm <= 12
    ) {
      return getEffectivePeriodDateIso(fdy, fdm);
    }

    const fb = extractYmdPrefix(fallbackTimestamp);
    if (fb) return fb;
    return getTodayJakartaIso();
  };

  const outflowTxByFdId = new Map<string, FailedDebitTxRow[]>();
  const paymentTxByFdId = new Map<string, FailedDebitTxRow[]>();
  const sortByTxDateAsc = (a: FailedDebitTxRow, b: FailedDebitTxRow) => {
    const da = String(a.transaction_date || a.tx_date || '');
    const db = String(b.transaction_date || b.tx_date || '');
    if (da !== db) return da.localeCompare(db);
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  };

  for (const tx of txRes.results ?? []) {
    const txType = String(tx.tx_type || '').trim().toLowerCase();
    const fdId = String(tx.failed_debit_id || '').trim();
    if (!fdId) continue;
    if (txType === 'disbursement' || txType === 'topup') {
      const list = outflowTxByFdId.get(fdId) || [];
      list.push(tx);
      outflowTxByFdId.set(fdId, list);
    } else if (txType === 'payment') {
      const list = paymentTxByFdId.get(fdId) || [];
      list.push(tx);
      paymentTxByFdId.set(fdId, list);
    }
  }
  for (const list of outflowTxByFdId.values()) list.sort(sortByTxDateAsc);
  for (const list of paymentTxByFdId.values()) list.sort(sortByTxDateAsc);

  const cfRows = cfRes.results ?? [];
  const isOwnedByFlexibleCredit = (row: Pick<CashFlowRow, 'reference_id' | 'category'>): boolean => {
    const refId = String(row.reference_id || '').trim();
    if (
      refId &&
      (flexibleCreditOwnedRefIds.has(refId) ||
        flexibleCreditOwnedRefIds.has(refId.toUpperCase()))
    ) {
      return true;
    }
    const catKey = normalizeAuditCategoryKey(row.category);
    if (
      catKey &&
      isMesin3CashFlowAuditCategory(catKey) &&
      catKey !== 'TALANGAN_GAGAL_DEBET' &&
      catKey !== 'PELUNASAN_GAGAL_DEBET'
    ) {
      return true;
    }
    return false;
  };
  const talanganRows = cfRows.filter(
    (row) =>
      normalizeAuditCategoryKey(row.category) === 'TALANGAN_GAGAL_DEBET' &&
      String(row.direction || 'out').trim().toLowerCase() === 'out' &&
      !isOwnedByFlexibleCredit(row)
  );
  const pelunasanRows = cfRows.filter(
    (row) =>
      normalizeAuditCategoryKey(row.category) === 'PELUNASAN_GAGAL_DEBET' &&
      String(row.direction || 'in').trim().toLowerCase() === 'in' &&
      !isOwnedByFlexibleCredit(row)
  );

  const memberMap = new Map<string, MemberBasicRow>();
  for (const m of anggotaRes.results ?? []) {
    if (m.id) memberMap.set(String(m.id), m);
  }
  const allFailedDebitIdSet = new Set(
    allFailedDebits.map((r) => String(r.id || '')).filter(Boolean)
  );

  interface FailedDebitPayload {
    direction: 'in' | 'out';
    category: string;
    amount: number;
    reference_id: string;
    description: string;
    transaction_date: string;
    created_at: string;
  }

  const inserts: FailedDebitPayload[] = [];
  const deleteIds: string[] = [];
  const txDateUpdates: Array<{ id: string; transaction_date: string }> = [];
  let minAffectedDate: string | null = null;
  let deletedOnlySyncs = 0;
  let skippedCount = flexibleTalanganRows.length;

  for (const fd of candidateFailedDebits) {
    const fdId = String(fd.id);
    const fdMemberId = String(fd.member_id || '').trim();
    if (migratedLegacyFdIds.has(fdId) || (fdMemberId && flexibleTalanganMemberIds.has(fdMemberId))) {
      // Baris arsip ini sudah dikelola oleh Mesin 3 (`flexible_credits`), jangan disinkronkan ganda.
      skippedCount += 1;
      continue;
    }
    const totalPrincipal = toIntRupiah(fd.total_principal, 0);
    const expectedPaid = Math.max(0, toIntRupiah(fd.total_paid, 0));
    const member = fd.member_id ? memberMap.get(String(fd.member_id)) : undefined;
    const nrpStr = String(member?.nrp || '').trim();
    const namaStr = String(member?.nama || '').trim();
    const memberLabel =
      [nrpStr, namaStr].filter(Boolean).join(' - ') ||
      (fd.member_id ? `Anggota (${String(fd.member_id).slice(0, 8)})` : 'Anggota');

    const matchesFdRow = (row: Pick<CashFlowRow, 'reference_id' | 'description'>): boolean => {
      const refId = String(row.reference_id || '').trim();
      const matchesByRef = refId === fdId;
      const matchesByNrpFallback =
        (!refId || !allFailedDebitIdSet.has(refId)) &&
        Boolean(nrpStr) &&
        String(row.description || '').includes(nrpStr);
      return matchesByRef || matchesByNrpFallback;
    };

    const outflowTxs = outflowTxByFdId.get(fdId) || [];
    const paymentTxs = paymentTxByFdId.get(fdId) || [];
    const matchedOutflows = talanganRows.filter(matchesFdRow);

    const recordedOutflowSum = matchedOutflows.reduce(
      (sum, row) => sum + Math.abs(toIntRupiah(row.amount, 0)),
      0
    );
    const missingOutflow = totalPrincipal - recordedOutflowSum;
    const needsOutflowSync = missingOutflow > 0;

    if (needsOutflowSync) {
      const txNote =
        outflowTxs.map((t) => String(t.description || '').trim()).find(Boolean) || '';
      const noteText = String(fd.notes || '').trim() || txNote || 'Talangan Angsuran';
      const description = `Dana Talangan Gagal Debet — ${memberLabel} (${noteText})`;

      const createdAt =
        String(fd.created_at || '').trim() ||
        (outflowTxs[0]?.tx_date
          ? `${String(outflowTxs[0].tx_date).trim()}T12:00:00.000Z`
          : new Date().toISOString());
      const targetOutflowTx = outflowTxs[outflowTxs.length - 1] ?? outflowTxs[0];
      const effectiveTxDate = resolveEffectiveYmd(targetOutflowTx, fd, createdAt);
      minAffectedDate = pickEarliestDate(minAffectedDate, effectiveTxDate);

      inserts.push({
        direction: 'out',
        category: 'TALANGAN_GAGAL_DEBET',
        amount: missingOutflow,
        reference_id: fdId,
        description,
        transaction_date: effectiveTxDate,
        created_at: createdAt,
      });
    } else if (matchedOutflows.length === 1 && outflowTxs.length <= 1) {
      const cfOutRow = matchedOutflows[0];
      const targetTxDate = resolveEffectiveYmd(outflowTxs[0], fd, cfOutRow.created_at);
      const existingTxDate = extractYmdPrefix(cfOutRow.transaction_date);
      if (cfOutRow.id && targetTxDate && existingTxDate !== targetTxDate) {
        txDateUpdates.push({ id: String(cfOutRow.id), transaction_date: targetTxDate });
        minAffectedDate = pickEarliestDate(
          minAffectedDate,
          existingTxDate || extractValidYmd(cfOutRow.created_at),
          targetTxDate
        );
      }
    }

    const matchedInflows = pelunasanRows.filter(matchesFdRow);
    const recordedInflowSum = matchedInflows.reduce(
      (sum, row) => sum + Math.abs(toIntRupiah(row.amount, 0)),
      0
    );
    const needsInflowReconcile = recordedInflowSum !== expectedPaid;

    if (needsInflowReconcile) {
      const idsForDeletion = matchedInflows
        .map((r) => String(r.id || '').trim())
        .filter(Boolean);
      deleteIds.push(...idsForDeletion);
      for (const row of matchedInflows) {
        minAffectedDate = pickEarliestDate(
          minAffectedDate,
          extractValidYmd(row.transaction_date) || extractValidYmd(row.created_at)
        );
      }

      if (expectedPaid > 0) {
        const latestPaymentTx =
          paymentTxs.length > 0 ? paymentTxs[paymentTxs.length - 1] : undefined;
        let receiptNo = 'KW-GD-SYNC';
        for (let i = paymentTxs.length - 1; i >= 0; i -= 1) {
          const candidateReceipt = String(paymentTxs[i]?.receipt_number || '').trim();
          if (candidateReceipt) {
            receiptNo = candidateReceipt;
            break;
          }
        }
        const remainingBalance = Math.max(
          0,
          toIntRupiah(fd.remaining_balance, Math.max(0, totalPrincipal - expectedPaid))
        );
        const inflowCreatedAt =
          String(fd.updated_at || '').trim() ||
          String(latestPaymentTx?.created_at || '').trim() ||
          (latestPaymentTx?.tx_date
            ? `${String(latestPaymentTx.tx_date).trim()}T12:00:00.000Z`
            : '') ||
          String(fd.created_at || '').trim() ||
          new Date().toISOString();
        const effectiveInflowDate = resolveEffectiveYmd(
          latestPaymentTx,
          fd,
          inflowCreatedAt
        );
        minAffectedDate = pickEarliestDate(minAffectedDate, effectiveInflowDate);

        inserts.push({
          direction: 'in',
          category: 'PELUNASAN_GAGAL_DEBET',
          amount: expectedPaid,
          reference_id: fdId,
          description: `Pelunasan Gagal Debet (${receiptNo}) — ${memberLabel} (Sisa: Rp ${remainingBalance.toLocaleString('id-ID')})`,
          transaction_date: effectiveInflowDate,
          created_at: inflowCreatedAt,
        });
      } else if (idsForDeletion.length > 0) {
        deletedOnlySyncs += 1;
      }
    } else if (matchedInflows.length === 1 && paymentTxs.length <= 1) {
      const cfInRow = matchedInflows[0];
      const targetTxDate = resolveEffectiveYmd(paymentTxs[0], fd, cfInRow.created_at);
      const existingTxDate = extractYmdPrefix(cfInRow.transaction_date);
      if (cfInRow.id && targetTxDate && existingTxDate !== targetTxDate) {
        txDateUpdates.push({ id: String(cfInRow.id), transaction_date: targetTxDate });
        minAffectedDate = pickEarliestDate(
          minAffectedDate,
          existingTxDate || extractValidYmd(cfInRow.created_at),
          targetTxDate
        );
      }
    }

    if (!needsOutflowSync && !needsInflowReconcile) {
      skippedCount += 1;
    }
  }

  let syncedCount = 0;

  const updStmts = txDateUpdates.map((upd) =>
    env.DB.prepare(
      "UPDATE cash_flow SET transaction_date = ? WHERE id = ? AND COALESCE(transaction_date, '') != COALESCE(?, '')"
    ).bind(upd.transaction_date, upd.id, upd.transaction_date)
  );
  const delStmts = Array.from(new Set(deleteIds)).map((id) =>
    env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(id)
  );
  const insStmts = inserts.map((item) =>
    env.DB.prepare(
      `INSERT INTO cash_flow (
         id, direction, amount, category, reference_id, description,
         transaction_date, created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(),
      item.direction,
      item.amount,
      item.category,
      item.reference_id,
      item.description,
      item.transaction_date,
      userId,
      item.created_at
    )
  );

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate);
  if (updStmts.length > 0) {
    syncedCount += updStmts.length;
    if (dirtyStmt && delStmts.length === 0 && insStmts.length === 0) {
      updStmts.push(dirtyStmt);
    }
    await executeChunkedBatch(env.DB, updStmts, 40);
  }

  if (delStmts.length > 0) {
    if (dirtyStmt && insStmts.length === 0) {
      delStmts.push(dirtyStmt);
    }
    await executeChunkedBatch(env.DB, delStmts, 40);
    syncedCount += deletedOnlySyncs;
  }

  if (insStmts.length > 0) {
    syncedCount += insStmts.length;
    if (dirtyStmt) {
      insStmts.push(dirtyStmt);
    }
    await executeChunkedBatch(env.DB, insStmts, 40);
  }

  return jsonResponse({ syncedCount, skippedCount });
}

function buildUpdateCashFlowStatement(
  db: D1Database,
  upd: RepairUpdateInput
): { stmt: D1PreparedStatement; id: string; transactionDate: string | null } | { error: string } {
  const id = typeof upd.id === 'string' ? upd.id.trim() : '';
  if (!id) {
    return { error: 'Setiap item updates wajib memiliki id valid.' };
  }

  const setClauses: string[] = [];
  const params: unknown[] = [];
  let nextTxDate: string | null = null;

  if (upd.amount !== undefined) {
    const amt = toIntRupiah(upd.amount, 0);
    if (amt <= 0) {
      return { error: `Nominal update untuk cash_flow ${id} harus > 0.` };
    }
    setClauses.push('amount = ?');
    params.push(amt);
  }
  if (upd.reference_id !== undefined) {
    const refId =
      typeof upd.reference_id === 'string' && upd.reference_id.trim()
        ? upd.reference_id.trim()
        : null;
    setClauses.push('reference_id = ?');
    params.push(refId);
  }
  if (upd.description !== undefined) {
    const desc =
      typeof upd.description === 'string' && upd.description.trim()
        ? upd.description.trim()
        : null;
    setClauses.push('description = ?');
    params.push(desc);
  }
  if (upd.transaction_date !== undefined) {
    const ymd = normalizeYmd(upd.transaction_date);
    if (!ymd) {
      return { error: `Format transaction_date untuk cash_flow ${id} wajib YYYY-MM-DD.` };
    }
    setClauses.push('transaction_date = ?');
    params.push(ymd);
    nextTxDate = ymd;
  }

  if (setClauses.length === 0) {
    return { error: `Update cash_flow ${id} tidak memiliki field yang diubah.` };
  }

  params.push(id);
  return {
    id,
    transactionDate: nextTxDate,
    stmt: db
      .prepare(`UPDATE cash_flow SET ${setClauses.join(', ')} WHERE id = ?`)
      .bind(...params),
  };
}

function buildInsertCashFlowStatement(
  db: D1Database,
  ins: RepairInsertInput,
  userId: string
): { stmt: D1PreparedStatement; id: string; transactionDate: string } | { error: string } {
  const direction =
    typeof ins.direction === 'string' ? ins.direction.trim().toLowerCase() : '';
  if (direction !== 'in' && direction !== 'out') {
    return { error: 'Setiap item inserts wajib memiliki direction "in" atau "out".' };
  }

  const amount = toIntRupiah(ins.amount, 0);
  if (amount <= 0) {
    return { error: 'Setiap item inserts wajib memiliki amount > 0.' };
  }

  const category = typeof ins.category === 'string' ? ins.category.trim() : '';
  if (!category) {
    return { error: 'Setiap item inserts wajib memiliki category non-kosong.' };
  }

  const id =
    typeof ins.id === 'string' && ins.id.trim() ? ins.id.trim() : crypto.randomUUID();
  const referenceId =
    typeof ins.reference_id === 'string' && ins.reference_id.trim()
      ? ins.reference_id.trim()
      : null;
  const description =
    typeof ins.description === 'string' && ins.description.trim()
      ? ins.description.trim()
      : null;
  const createdAt =
    typeof ins.created_at === 'string' && ins.created_at.trim()
      ? ins.created_at.trim()
      : new Date().toISOString();

  let transactionDate = normalizeYmd(ins.transaction_date);
  if (!transactionDate) {
    transactionDate = normalizeYmd(createdAt) || getTodayJakartaIso();
  }

  return {
    id,
    transactionDate,
    stmt: db
      .prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        id,
        direction,
        amount,
        category,
        referenceId,
        description,
        transactionDate,
        userId,
        createdAt
      ),
  };
}

async function fetchEarliestCashFlowDateByIds(
  db: D1Database,
  ids: string[]
): Promise<string | null> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return null;

  let earliest: string | null = null;
  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT transaction_date, created_at FROM cash_flow WHERE id IN (${placeholders})`
      )
      .bind(...chunk)
      .all<{ transaction_date: string | null; created_at: string | null }>();
    for (const row of res.results ?? []) {
      earliest = pickEarliestDate(
        earliest,
        extractValidYmd(row.transaction_date) || extractValidYmd(row.created_at)
      );
    }
  }
  return earliest;
}

async function handleApplyCashFlowRepairs(
  context: Parameters<AppPagesFunction>[0],
  body: Record<string, unknown>
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, data } = context;
  const actor = data.user!;

  const groupsRaw = Array.isArray(body.groups)
    ? (body.groups as RepairGroupInput[])
    : null;

  if (groupsRaw) {
    interface BuiltRepairGroup {
      stmts: D1PreparedStatement[];
      insertedIds: string[];
      updatedIds: string[];
      deletedIds: string[];
    }
    const builtGroups: BuiltRepairGroup[] = [];
    const targetExistingIds: string[] = [];
    let minRepairDate: string | null = null;

    for (const grp of groupsRaw) {
      const groupStmts: D1PreparedStatement[] = [];
      const grpInserted: string[] = [];
      const grpUpdated: string[] = [];
      const grpDeleted: string[] = [];

      for (const upd of Array.isArray(grp.updates) ? grp.updates : []) {
        const built = buildUpdateCashFlowStatement(env.DB, upd);
        if ('error' in built) return jsonResponse({ error: built.error }, 400);
        groupStmts.push(built.stmt);
        grpUpdated.push(built.id);
        targetExistingIds.push(built.id);
        minRepairDate = pickEarliestDate(minRepairDate, built.transactionDate);
      }
      for (const rawDel of Array.isArray(grp.deletes) ? grp.deletes : []) {
        const delId = typeof rawDel === 'string' ? rawDel.trim() : '';
        if (!delId) {
          return jsonResponse({ error: 'ID delete tidak valid.' }, 400);
        }
        groupStmts.push(env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(delId));
        grpDeleted.push(delId);
        targetExistingIds.push(delId);
      }
      for (const ins of Array.isArray(grp.inserts) ? grp.inserts : []) {
        const built = buildInsertCashFlowStatement(env.DB, ins, actor.id);
        if ('error' in built) return jsonResponse({ error: built.error }, 400);
        groupStmts.push(built.stmt);
        grpInserted.push(built.id);
        minRepairDate = pickEarliestDate(minRepairDate, built.transactionDate);
      }

      if (groupStmts.length > 0) {
        builtGroups.push({
          stmts: groupStmts,
          insertedIds: grpInserted,
          updatedIds: grpUpdated,
          deletedIds: grpDeleted,
        });
      }
    }

    if (builtGroups.length > 0) {
      const existingMinDate = await fetchEarliestCashFlowDateByIds(
        env.DB,
        targetExistingIds
      );
      minRepairDate = pickEarliestDate(minRepairDate, existingMinDate);
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minRepairDate);
      if (dirtyStmt) {
        builtGroups[builtGroups.length - 1].stmts.push(dirtyStmt);
      }
    }

    let insertedCount = 0;
    let updatedCount = 0;
    let deletedCount = 0;
    const insertedIds: string[] = [];
    const updatedIds: string[] = [];
    const deletedIds: string[] = [];

    for (const grp of builtGroups) {
      // Group statements execute in a single atomic D1 batch transaction
      await executeChunkedBatch(env.DB, grp.stmts, Math.max(40, grp.stmts.length));
      updatedCount += grp.updatedIds.length;
      deletedCount += grp.deletedIds.length;
      insertedCount += grp.insertedIds.length;
      updatedIds.push(...grp.updatedIds);
      deletedIds.push(...grp.deletedIds);
      insertedIds.push(...grp.insertedIds);
    }

    return jsonResponse({
      success: true,
      insertedCount,
      updatedCount,
      deletedCount,
      insertedIds,
      updatedIds,
      deletedIds,
    });
  }

  const rawUpdates = Array.isArray(body.updates)
    ? (body.updates as RepairUpdateInput[])
    : [];
  const rawDeletes = Array.isArray(body.deletes) ? body.deletes : [];
  const rawInserts = Array.isArray(body.inserts)
    ? (body.inserts as RepairInsertInput[])
    : [];

  let minRepairDate: string | null = null;
  const updateStmts: D1PreparedStatement[] = [];
  const updatedIds: string[] = [];
  for (const upd of rawUpdates) {
    const built = buildUpdateCashFlowStatement(env.DB, upd);
    if ('error' in built) return jsonResponse({ error: built.error }, 400);
    updateStmts.push(built.stmt);
    updatedIds.push(built.id);
    minRepairDate = pickEarliestDate(minRepairDate, built.transactionDate);
  }

  const uniqueDeleteIds = Array.from(
    new Set(
      rawDeletes
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean)
    )
  );
  if (uniqueDeleteIds.length !== rawDeletes.length) {
    return jsonResponse({ error: 'Semua ID dalam deletes harus berupa string non-kosong.' }, 400);
  }
  const deleteStmts = uniqueDeleteIds.map((id) =>
    env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(id)
  );

  const insertStmts: D1PreparedStatement[] = [];
  const insertedIds: string[] = [];
  for (const ins of rawInserts) {
    const built = buildInsertCashFlowStatement(env.DB, ins, actor.id);
    if ('error' in built) return jsonResponse({ error: built.error }, 400);
    insertStmts.push(built.stmt);
    insertedIds.push(built.id);
    minRepairDate = pickEarliestDate(minRepairDate, built.transactionDate);
  }

  const insertedCount = insertStmts.length;
  const updatedCount = updateStmts.length;
  const deletedCount = deleteStmts.length;

  if (insertedCount + updatedCount + deletedCount > 0) {
    const existingMinDate = await fetchEarliestCashFlowDateByIds(env.DB, [
      ...updatedIds,
      ...uniqueDeleteIds,
    ]);
    minRepairDate = pickEarliestDate(minRepairDate, existingMinDate);
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minRepairDate);
    if (dirtyStmt) {
      if (insertedCount > 0) {
        insertStmts.push(dirtyStmt);
      } else if (updatedCount > 0) {
        updateStmts.push(dirtyStmt);
      } else {
        deleteStmts.push(dirtyStmt);
      }
    }
  }

  if (deleteStmts.length > 0) {
    await executeChunkedBatch(env.DB, deleteStmts, 40);
  }
  if (updateStmts.length > 0) {
    await executeChunkedBatch(env.DB, updateStmts, 40);
  }
  if (insertStmts.length > 0) {
    await executeChunkedBatch(env.DB, insertStmts, 40);
  }

  return jsonResponse({
    success: true,
    insertedCount,
    updatedCount,
    deletedCount,
    insertedIds,
    updatedIds,
    deletedIds: uniqueDeleteIds,
  });
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const action =
    typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

  if (action === 'sync_matrix_deposits') {
    return handleSyncMatrixDeposits(
      env,
      data.user.id,
      body.cutOffDateStr ?? body.cut_off_date
    );
  }

  if (action === 'enrich_member_deposit_descriptions') {
    return handleEnrichMemberDepositDescriptions(env);
  }

  if (action === 'sync_failed_debits') {
    return handleSyncFailedDebits(env, data.user.id);
  }

  if (action === 'apply_cash_flow_repairs') {
    return handleApplyCashFlowRepairs(context, body);
  }

  return jsonResponse({ error: `Aksi audit arus kas '${action}' tidak dikenali.` }, 400);
};
