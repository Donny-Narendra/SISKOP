import {
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
} from '../../../src/shared/engines/flexibleCreditEngine';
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

type FlexibleCreditJsonScanMode = 'installments' | 'additions' | 'both';

interface RegisterTarget {
  table: string;
  column: string;
  flexibleJsonMode?: FlexibleCreditJsonScanMode;
  alsoScanFlexibleCredits?: FlexibleCreditJsonScanMode;
}

const ALLOWED_REGISTER_TARGETS = new Map<string, RegisterTarget>([
  ['loans.loan_number', { table: 'loans', column: 'loan_number' }],
  ['loan_repayments.receipt_number', { table: 'loan_repayments', column: 'receipt_number', alsoScanFlexibleCredits: 'both' }],
  ['cash_flow.reference_id', { table: 'cash_flow', column: 'reference_id' }],
  ['sales.sale_number', { table: 'sales', column: 'sale_number' }],
  ['purchases.invoice_number', { table: 'purchases', column: 'invoice_number' }],
  ['purchase_returns.return_number', { table: 'purchase_returns', column: 'return_number' }],
  [
    'store_credit_payments.receipt_number',
    {
      table: 'store_credit_payments',
      column: 'receipt_number',
      alsoScanFlexibleCredits: 'both',
    },
  ],
  [
    'store_credit_schedules.receipt_number',
    {
      table: 'store_credit_schedules',
      column: 'receipt_number',
      alsoScanFlexibleCredits: 'both',
    },
  ],
  [
    'failed_debit_transactions.receipt_number',
    {
      table: 'failed_debit_transactions',
      column: 'receipt_number',
      alsoScanFlexibleCredits: 'both',
    },
  ],
  [
    'flexible_credits.installments_json',
    {
      table: 'flexible_credits',
      column: 'installments_json',
      flexibleJsonMode: 'installments',
    },
  ],
  [
    'flexible_credits.additions_json',
    {
      table: 'flexible_credits',
      column: 'additions_json',
      flexibleJsonMode: 'additions',
    },
  ],
  [
    'flexible_credits.ref',
    {
      table: 'flexible_credits',
      column: 'installments_json',
      flexibleJsonMode: 'both',
    },
  ],
  [
    'flexible_credits.receipt_number',
    {
      table: 'flexible_credits',
      column: 'installments_json',
      flexibleJsonMode: 'both',
    },
  ],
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

async function fetchFlexibleCreditJsonCodes(
  db: D1Database,
  periodPrefix: string,
  mode: FlexibleCreditJsonScanMode
): Promise<string[]> {
  const likePattern = `%${periodPrefix}%`;
  const codes: string[] = [];

  if (mode === 'installments') {
    const res = await db
      .prepare(
        `SELECT installments_json
         FROM flexible_credits
         WHERE UPPER(installments_json) LIKE ?`
      )
      .bind(likePattern)
      .all<{ installments_json: string | null }>();
    for (const row of res.results ?? []) {
      for (const inst of parseFlexibleCreditInstallmentsJson(row.installments_json)) {
        if (inst.ref) codes.push(inst.ref);
      }
    }
    return codes;
  }

  if (mode === 'additions') {
    const res = await db
      .prepare(
        `SELECT additions_json
         FROM flexible_credits
         WHERE UPPER(additions_json) LIKE ?`
      )
      .bind(likePattern)
      .all<{ additions_json: string | null }>();
    for (const row of res.results ?? []) {
      for (const add of parseFlexibleCreditAdditionsJson(row.additions_json)) {
        if (add.ref) codes.push(add.ref);
      }
    }
    return codes;
  }

  const res = await db
    .prepare(
      `SELECT additions_json, installments_json
       FROM flexible_credits
       WHERE UPPER(additions_json) LIKE ?
          OR UPPER(installments_json) LIKE ?`
    )
    .bind(likePattern, likePattern)
    .all<{ additions_json: string | null; installments_json: string | null }>();
  for (const row of res.results ?? []) {
    for (const add of parseFlexibleCreditAdditionsJson(row.additions_json)) {
      if (add.ref) codes.push(add.ref);
    }
    for (const inst of parseFlexibleCreditInstallmentsJson(row.installments_json)) {
      if (inst.ref) codes.push(inst.ref);
    }
  }
  return codes;
}

export const onRequestGet: AppPagesFunction = async ({ env, data, request }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawTable = (url.searchParams.get('table') || '').trim();
  const rawColumn = (url.searchParams.get('column') || '').trim();
  const rawPrefix = (url.searchParams.get('prefix') || '').trim().toUpperCase();

  let target = ALLOWED_REGISTER_TARGETS.get(`${rawTable}.${rawColumn}`);
  if (!target && rawColumn === 'reference_no' && (rawPrefix === 'KW' || rawPrefix === 'KS')) {
    target = { table: 'cash_flow', column: 'reference_id' };
  }
  if (!target) {
    return jsonResponse(
      { error: 'Parameter table/column tidak diizinkan atau tidak valid.' },
      400
    );
  }

  if (!ALLOWED_PREFIXES.has(rawPrefix as RegisterPrefix)) {
    return jsonResponse(
      {
        error:
          'Parameter prefix register harus salah satu dari LN, KW, KS, POS, PB, KB, RB.',
      },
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

  let maxSeq = 0;
  const considerCode = (rawCode: string | null | undefined) => {
    const clean = String(rawCode || '').trim().toUpperCase();
    if (!clean.startsWith(periodPrefix)) return;
    const tail = clean.slice(periodPrefix.length);
    const seqMatch = tail.match(/^(\d+)/);
    if (!seqMatch) return;
    const parsed = Number.parseInt(seqMatch[1]!, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  };

  if (target.flexibleJsonMode) {
    const flexCodes = await fetchFlexibleCreditJsonCodes(
      env.DB,
      periodPrefix,
      target.flexibleJsonMode
    );
    for (const code of flexCodes) {
      considerCode(code);
    }
  } else {
    // SARGable numeric-tail range scan: '0' (ASCII 48) .. '9' (ASCII 57), upper bound ':' (ASCII 58)
    const lowerBound = `${periodPrefix}0`;
    const upperBound = `${periodPrefix}:`;
    const querySql = `SELECT ${target.column} AS code FROM ${target.table} WHERE ${target.column} >= ? AND ${target.column} < ? ORDER BY ${target.column} DESC LIMIT 1`;
    const [rowsRes, flexCodes] = await Promise.all([
      env.DB.prepare(querySql)
        .bind(lowerBound, upperBound)
        .all<{ code: string | null }>(),
      target.alsoScanFlexibleCredits
        ? fetchFlexibleCreditJsonCodes(
            env.DB,
            periodPrefix,
            target.alsoScanFlexibleCredits
          )
        : Promise.resolve<string[]>([]),
    ]);

    for (const row of rowsRes.results ?? []) {
      considerCode(row.code);
    }
    for (const code of flexCodes) {
      considerCode(code);
    }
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
