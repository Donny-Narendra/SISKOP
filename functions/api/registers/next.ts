import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

type RegisterPrefix = 'LN' | 'KW' | 'KS' | 'POS' | 'PB' | 'KB' | 'RB';

const ALLOWED_PREFIXES = new Set<RegisterPrefix>([
  'LN',
  'KW',
  'KS',
  'POS',
  'PB',
  'KB',
  'RB',
]);

interface RegisterTarget {
  table: string;
  column: string;
}

const ALLOWED_REGISTER_TARGETS = new Map<string, RegisterTarget>([
  ['loans.loan_number', { table: 'loans', column: 'loan_number' }],
  ['loan_repayments.receipt_number', { table: 'loan_repayments', column: 'receipt_number' }],
  ['deposit_transactions.reference_no', { table: 'deposit_transactions', column: 'reference_no' }],
  ['sales.sale_number', { table: 'sales', column: 'sale_number' }],
  ['purchases.invoice_number', { table: 'purchases', column: 'invoice_number' }],
  ['purchase_returns.return_number', { table: 'purchase_returns', column: 'return_number' }],
  ['store_credit_payments.receipt_number', { table: 'store_credit_payments', column: 'receipt_number' }],
  ['store_credit_schedules.receipt_number', { table: 'store_credit_schedules', column: 'receipt_number' }],
]);

function resolvePeriodPrefix(prefix: RegisterPrefix, rawDate: string | null): string {
  let ymd = getTodayJakartaIso();

  if (rawDate) {
    const trimmed = rawDate.trim();
    const ymdOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymdOnly) {
      ymd = `${ymdOnly[1]}-${ymdOnly[2]}-${ymdOnly[3]}`;
    } else {
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) {
        ymd = getTodayJakartaIso(parsed);
      }
    }
  }

  const yy = ymd.slice(2, 4);
  const mm = ymd.slice(5, 7);
  return `${prefix}${yy}${mm}-`;
}

export const onRequestGet: AppPagesFunction = async ({ env, data, request }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawTable = (url.searchParams.get('table') || '').trim();
  const rawColumn = (url.searchParams.get('column') || '').trim();
  const rawPrefix = (url.searchParams.get('prefix') || '').trim().toUpperCase();

  const target = ALLOWED_REGISTER_TARGETS.get(`${rawTable}.${rawColumn}`);
  if (!target) {
    return jsonResponse(
      { error: 'Parameter table/column tidak diizinkan atau tidak valid.' },
      400
    );
  }

  if (!ALLOWED_PREFIXES.has(rawPrefix as RegisterPrefix)) {
    return jsonResponse(
      { error: 'Parameter prefix register harus salah satu dari LN, KW, KS, POS, PB, KB, RB.' },
      400
    );
  }

  const prefix = rawPrefix as RegisterPrefix;
  const periodPrefix = resolvePeriodPrefix(prefix, url.searchParams.get('date'));

  const extraCodes: string[] = [];
  for (const chunk of url.searchParams.getAll('extra_codes')) {
    for (const item of chunk.split(',')) {
      const trimmed = item.trim();
      if (trimmed) extraCodes.push(trimmed);
    }
  }

  const querySql = `SELECT ${target.column} AS code FROM ${target.table} WHERE UPPER(${target.column}) LIKE ?`;
  const rowsRes = await env.DB.prepare(querySql)
    .bind(`${periodPrefix}%`)
    .all<{ code: string | null }>();

  let maxSeq = 0;
  const considerCode = (rawCode: string | null | undefined) => {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean.startsWith(periodPrefix)) return;
    const tail = clean.slice(periodPrefix.length);
    if (!/^\d+$/.test(tail)) return;
    const parsed = Number.parseInt(tail, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  };

  for (const row of rowsRes.results ?? []) {
    considerCode(row.code);
  }
  for (const extra of extraCodes) {
    considerCode(extra);
  }

  const nextSeq = maxSeq + 1;
  const nextCode = `${periodPrefix}${String(nextSeq).padStart(4, '0')}`;

  return jsonResponse(
    {
      code: nextCode,
      prefix: periodPrefix,
      sequence: nextSeq,
    },
    200
  );
};
