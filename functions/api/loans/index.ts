import {
  addMonthsToPeriod,
  computeLoanInstallmentAmounts,
  createLoanEngineState,
  isValidPeriodKey,
  periodToEffectiveDueDateIso,
} from '../../../src/shared/engines/loanScheduleEngine';
import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildBumpActiveLoansSyncStmt,
  buildVirtualSchedulesForLoan,
  checkActiveSameTypeLoan,
  hydrateLoanEngineState,
  type LoanD1Row,
  type VirtualLoanScheduleApiRow,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

const ID_MONTH_NAMES = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
] as const;

const RUNNING_STATUSES_SQL =
  "('active', 'ACTIVE', 'approved', 'APPROVED', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED')";
const RUNNING_STATUS_SET = new Set(['active', 'approved', 'berjalan', 'disbursed']);
const CLOSED_STATUS_SET = new Set(['paid', 'paid_off', 'completed', 'rejected']);

interface LoanJoinedRow extends LoanD1Row {
  loan_number: string | null;
  loan_type_id: string | null;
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
  member_nomor_referensi: string | null;
  member_nrp: string;
  member_nama: string;
  member_satker: string | null;
  member_membership_status: string;
  member_tanggal_lahir: string | null;
  member_master_thp: number;
  member_take_home_pay: number;
  member_angsuran_lain_lain: number;
  member_bank_account_number: string | null;
  lt_code: string | null;
  lt_name: string | null;
  lt_financing_scheme: string | null;
  lt_default_markup_percent: number | null;
  lt_max_duration_months: number | null;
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

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  status?: string | null;
  membership_status: string;
}

function isValidYmd(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function summarizeSameTypeLoansEngine1(runningLoans: LoanD1Row[]) {
  let remainingBalance = 0;
  let unpaidCount = 0;
  let oldMonthlyInstallment = 0;
  const loanIds: string[] = [];
  const loanCodes: string[] = [];
  const unpaidPeriods: Array<{ period: string; dueDate: string }> = [];

  for (const loan of runningLoans) {
    const state = hydrateLoanEngineState(loan);
    const loanRemaining = Math.max(0, state.remaining_principal);
    if (loanRemaining <= 0) continue;

    loanIds.push(loan.id);
    loanCodes.push(String(loan.loan_number || loan.id));
    remainingBalance += loanRemaining;
    unpaidCount += Math.max(0, state.tenor_months - state.paid_terms_count);

    if (state.next_unpaid_period && isValidPeriodKey(state.next_unpaid_period)) {
      const y = Number(state.next_unpaid_period.slice(0, 4));
      const m = Number(state.next_unpaid_period.slice(5, 7));
      unpaidPeriods.push({
        period: state.next_unpaid_period,
        dueDate: getEffectivePeriodDateIso(y, m),
      });
    }

    oldMonthlyInstallment +=
      toIntRupiah(loan.monthly_target, 0) ||
      toIntRupiah(loan.planned_installment_amount, 0) ||
      state.monthly_installment;
  }

  unpaidPeriods.sort((a, b) => a.period.localeCompare(b.period));

  const earliest = unpaidPeriods[0] ?? null;
  const earliestYear = earliest ? Number(earliest.period.slice(0, 4)) : null;
  const earliestMonth = earliest ? Number(earliest.period.slice(5, 7)) : null;
  const earliestUnpaidPeriodLabel =
    earliestYear && earliestMonth
      ? `${ID_MONTH_NAMES[earliestMonth - 1]} ${earliestYear}`
      : null;
  const minAllowedDateIso = earliest ? periodToEffectiveDueDateIso(earliest.period) : null;

  return {
    loanIds,
    loanCodes,
    remainingBalance,
    unpaidCount,
    oldMonthlyInstallment,
    earliestUnpaidDueDate: earliest?.dueDate ?? null,
    earliestUnpaidPeriodLabel,
    minAllowedDateIso,
  };
}

function formatLoanRow(row: LoanJoinedRow) {
  const state = hydrateLoanEngineState(row);
  const statusLower = String(row.status || '').trim().toLowerCase();
  const isPendingOrRejected =
    statusLower === 'pending' ||
    statusLower === 'draft' ||
    statusLower === 'rejected' ||
    statusLower === 'ditolak' ||
    statusLower === 'cancelled';

  const resolvedTypeCode =
    String(row.loan_type_code ?? row.lt_code ?? state.loan_type_code ?? 'REGULER')
      .trim()
      .toUpperCase() || 'REGULER';

  const resolvedFirstDuePeriod =
    typeof row.first_due_period === 'string' && row.first_due_period.trim()
      ? row.first_due_period.trim()
      : isPendingOrRejected
        ? null
        : state.first_due_period;

  const resolvedRemainingPrincipal = isPendingOrRejected
    ? Math.max(
        0,
        toIntRupiah(row.remaining_principal ?? row.sisa_pinjaman ?? row.principal_amount ?? row.amount, 0)
      )
    : state.remaining_principal;

  const resolvedNextUnpaidPeriod = isPendingOrRejected
    ? (typeof row.next_unpaid_period === 'string' && row.next_unpaid_period.trim()
        ? row.next_unpaid_period.trim()
        : resolvedFirstDuePeriod)
    : state.next_unpaid_period;

  const paymentHistoryJson =
    typeof row.payment_history_json === 'string' && row.payment_history_json.trim()
      ? row.payment_history_json
      : JSON.stringify(state.payment_history);
  const monthlySummaryJson =
    typeof row.monthly_summary_json === 'string' && row.monthly_summary_json.trim()
      ? row.monthly_summary_json
      : JSON.stringify(state.monthly_summary);
  const yearlySummaryJson =
    typeof row.yearly_summary_json === 'string' && row.yearly_summary_json.trim()
      ? row.yearly_summary_json
      : JSON.stringify(state.yearly_summary);

  return {
    id: row.id,
    loan_number: row.loan_number,
    member_id: row.member_id,
    member_name: row.member_nama,
    member_nama: row.member_nama,
    member_nrp: row.member_nrp,
    member_satker: row.member_satker,
    loan_type_id: row.loan_type_id,
    loan_type_name: row.lt_name ?? null,
    loan_type_code: resolvedTypeCode,
    refinanced_loan_id: row.refinanced_loan_id,
    topup_settlement_amount: toIntRupiah(row.topup_settlement_amount, 0),
    purpose: row.purpose,
    item_description: row.item_description,
    amount: toIntRupiah(row.amount, 0),
    principal_amount: toIntRupiah(row.principal_amount, 0),
    cost_price: toIntRupiah(row.cost_price, 0),
    markup_amount: toIntRupiah(row.markup_amount, 0),
    tenor: Number(row.tenor ?? 1),
    agreed_tenor_months: Number(row.agreed_tenor_months ?? 1),
    monthly_target: toIntRupiah(row.monthly_target, 0),
    planned_installment_amount: toIntRupiah(row.planned_installment_amount, 0),
    sisa_pinjaman: resolvedRemainingPrincipal,
    first_due_period: resolvedFirstDuePeriod,
    monthly_installment:
      toIntRupiah(row.monthly_installment, 0) > 0
        ? toIntRupiah(row.monthly_installment, 0)
        : state.monthly_installment,
    last_installment_amount:
      toIntRupiah(row.last_installment_amount, 0) > 0
        ? toIntRupiah(row.last_installment_amount, 0)
        : state.last_installment_amount,
    paid_terms_count: isPendingOrRejected ? 0 : state.paid_terms_count,
    paid_principal: isPendingOrRejected ? 0 : state.paid_principal,
    remaining_principal: resolvedRemainingPrincipal,
    next_unpaid_period: resolvedNextUnpaidPeriod,
    closed_at: row.closed_at ?? state.closed_at,
    closed_reason: row.closed_reason ?? state.closed_reason,
    payment_history_json: paymentHistoryJson,
    monthly_summary_json: monthlySummaryJson,
    yearly_summary_json: yearlySummaryJson,
    payment_history: state.payment_history,
    monthly_summary: state.monthly_summary,
    yearly_summary: state.yearly_summary,
    status: row.status,
    start_date: row.start_date,
    transaction_date: row.transaction_date,
    disbursed_at: row.disbursed_at,
    approved_by: row.approved_by,
    approved_at: row.approved_at,
    applied_at: row.applied_at,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
    anggota: {
      id: row.member_id,
      nomor_referensi: row.member_nomor_referensi,
      nrp: row.member_nrp,
      nama: row.member_nama,
      satker: row.member_satker,
      membership_status: row.member_membership_status,
      tanggal_lahir: row.member_tanggal_lahir,
      master_thp: toIntRupiah(row.member_master_thp, 0),
      take_home_pay: toIntRupiah(row.member_take_home_pay, 0),
      angsuran_lain_lain: toIntRupiah(row.member_angsuran_lain_lain, 0),
      bank_account_number: row.member_bank_account_number,
    },
    loan_types: row.loan_type_id
      ? {
          id: row.loan_type_id,
          code: row.lt_code ?? resolvedTypeCode,
          name: row.lt_name ?? '',
          financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          default_markup_percent: Number(row.lt_default_markup_percent ?? 0),
          max_duration_months: Number(row.lt_max_duration_months ?? 24),
        }
      : {
          id: '',
          code: resolvedTypeCode,
          name: resolvedTypeCode,
          financing_scheme: 'CASH_ZERO_INTEREST',
          default_markup_percent: 0,
          max_duration_months: 24,
        },
  };
}

async function generateNextLoanNumber(db: D1Database, txDateYmd: string): Promise<string> {
  const [yyyy, mm] = txDateYmd.split('-');
  const prefix = `LN${yyyy.slice(-2)}${mm}-`;
  // SARGable numeric-tail range scan: '0' (ASCII 48) .. '9' (ASCII 57), upper bound ':' (ASCII 58)
  const lowerBound = `${prefix}0`;
  const upperBound = `${prefix}:`;
  const res = await db
    .prepare(
      'SELECT loan_number FROM loans WHERE loan_number >= ? AND loan_number < ? ORDER BY loan_number DESC LIMIT 1'
    )
    .bind(lowerBound, upperBound)
    .all<{ loan_number: string | null }>();

  let maxSeq = 0;
  for (const r of res.results ?? []) {
    const clean = String(r.loan_number || '').trim().toUpperCase();
    if (clean.startsWith(prefix)) {
      const tail = clean.slice(prefix.length);
      if (/^\d+$/.test(tail)) {
        const parsed = Number.parseInt(tail, 10);
        if (Number.isFinite(parsed) && parsed > maxSeq) {
          maxSeq = parsed;
        }
      }
    }
  }

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

function incrementLoanNumber(code: string): string {
  const match = code.match(/^(LN\d{4}-)(\d+)$/i);
  if (!match) return `${code}-1`;
  const nextSeq = Number.parseInt(match[2], 10) + 1;
  return `${match[1].toUpperCase()}${String(nextSeq).padStart(Math.max(4, match[2].length), '0')}`;
}

const LOAN_SELECT_SQL = `SELECT
   l.*,
   a.nomor_referensi AS member_nomor_referensi,
   a.nrp AS member_nrp,
   a.nama AS member_nama,
   a.satker AS member_satker,
   a.membership_status AS member_membership_status,
   a.tanggal_lahir AS member_tanggal_lahir,
   a.master_thp AS member_master_thp,
   a.take_home_pay AS member_take_home_pay,
   a.angsuran_lain_lain AS member_angsuran_lain_lain,
   a.bank_account_number AS member_bank_account_number,
   lt.code AS lt_code,
   lt.name AS lt_name,
   lt.financing_scheme AS lt_financing_scheme,
   lt.default_markup_percent AS lt_default_markup_percent,
   lt.max_duration_months AS lt_max_duration_months
 FROM loans l
 JOIN anggota a ON a.id = l.member_id
 LEFT JOIN loan_types lt ON lt.id = l.loan_type_id`;

/**
 * GET /api/loans
 * Mendukung ?scope=active (cache IndexedDB Engine 1), ?member_id=...&realtime=1 (no-store),
 * dan ?view=schedules (jadwal virtual generateVirtualLoanSchedule) tanpa query tabel jadwal fisik.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const mode = (url.searchParams.get('mode') || '').trim().toLowerCase();

  // Mode ringan khusus badge tab /admin/approval: 1 query agregasi tanpa JOIN anggota/loan_types
  if (mode === 'approval_counts') {
    const res = await env.DB.prepare(
      'SELECT status, COUNT(*) AS cnt FROM loans GROUP BY status'
    ).all<{ status: string | null; cnt: number | string }>();

    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let paid = 0;
    let total = 0;

    for (const row of res.results ?? []) {
      const cnt = Math.max(0, Math.trunc(Number(row.cnt) || 0));
      const normalized = String(row.status || '').trim().toLowerCase();
      total += cnt;
      if (normalized === 'pending') {
        pending += cnt;
      } else if (RUNNING_STATUS_SET.has(normalized)) {
        approved += cnt;
      } else if (normalized === 'rejected') {
        rejected += cnt;
      } else if (CLOSED_STATUS_SET.has(normalized)) {
        paid += cnt;
      }
    }

    return jsonResponse({ pending, approved, rejected, paid, total }, 200);
  }

  const scope = (url.searchParams.get('scope') || '').trim().toLowerCase();
  const realtimeParam = (url.searchParams.get('realtime') || '').trim().toLowerCase();
  const isRealtime = realtimeParam === '1' || realtimeParam === 'true';
  const view = (url.searchParams.get('view') || '').trim().toLowerCase();
  const includeSchedulesParam = (url.searchParams.get('include_schedules') || '').trim().toLowerCase();
  const wantSchedules =
    view === 'schedules' || includeSchedulesParam === '1' || includeSchedulesParam === 'true';

  const rawStatus = (url.searchParams.get('status') || '').trim();
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const loanId = (url.searchParams.get('loan_id') || '').trim();
  const loanTypeId = (url.searchParams.get('loan_type_id') || '').trim();
  const loanTypeCode = (url.searchParams.get('loan_type_code') || '').trim().toUpperCase();
  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();

  const responseHeaders: HeadersInit | undefined = isRealtime
    ? { 'Cache-Control': 'no-store' }
    : undefined;

  const whereClauses: string[] = [];
  const bindParams: unknown[] = [];

  if (scope === 'active') {
    whereClauses.push("l.status IN ('active', 'ACTIVE')");
  } else if (rawStatus && rawStatus.toUpperCase() !== 'ALL') {
    const upper = rawStatus.toUpperCase();
    if (upper === 'PENDING') {
      whereClauses.push("l.status IN ('pending', 'PENDING', 'draft', 'DRAFT')");
    } else if (upper === 'APPROVED') {
      whereClauses.push(
        "l.status IN ('approved', 'APPROVED', 'active', 'ACTIVE', 'berjalan', 'BERJALAN', 'disbursed', 'DISBURSED', 'paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED')"
      );
    } else if (upper === 'ACTIVE' || upper === 'RUNNING') {
      whereClauses.push(`l.status IN ${RUNNING_STATUSES_SQL}`);
    } else if (upper === 'PAID' || upper === 'PAID_OFF' || upper === 'COMPLETED') {
      whereClauses.push("l.status IN ('paid', 'PAID', 'paid_off', 'PAID_OFF', 'completed', 'COMPLETED')");
    } else {
      const tokens = Array.from(
        new Set(
          rawStatus
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
            .flatMap((t) => [t.toLowerCase(), t.toUpperCase()])
        )
      );
      if (tokens.length > 0) {
        whereClauses.push(`l.status IN (${tokens.map(() => '?').join(', ')})`);
        bindParams.push(...tokens);
      }
    }
  }

  if (loanId) {
    whereClauses.push('l.id = ?');
    bindParams.push(loanId);
  }

  if (memberId) {
    whereClauses.push('l.member_id = ?');
    bindParams.push(memberId);
  }

  if (loanTypeId) {
    whereClauses.push('l.loan_type_id = ?');
    bindParams.push(loanTypeId);
  }

  if (loanTypeCode) {
    whereClauses.push("UPPER(COALESCE(NULLIF(l.loan_type_code, ''), lt.code, '')) = ?");
    bindParams.push(loanTypeCode);
  }

  if (rawSearch) {
    const likeTerm = `%${rawSearch}%`;
    whereClauses.push(
      `(LOWER(COALESCE(l.loan_number, '')) LIKE ?
        OR LOWER(COALESCE(a.nomor_referensi, '')) LIKE ?
        OR LOWER(COALESCE(a.nrp, '')) LIKE ?
        OR LOWER(COALESCE(a.nama, '')) LIKE ?
        OR LOWER(COALESCE(a.satker, '')) LIKE ?)`
    );
    bindParams.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const loansRes = await env.DB.prepare(
    `${LOAN_SELECT_SQL}
     ${whereSql}
     ORDER BY l.created_at DESC`
  )
    .bind(...bindParams)
    .all<LoanJoinedRow>();

  const rows = loansRes.results ?? [];

  if (wantSchedules) {
    const allVirtualSchedules: VirtualLoanScheduleApiRow[] = [];
    const formattedWithSchedules = rows.map((row) => {
      const base = formatLoanRow(row);
      const virtualSchedules = buildVirtualSchedulesForLoan(row);
      allVirtualSchedules.push(...virtualSchedules);
      return {
        ...base,
        loan_schedules: virtualSchedules,
      };
    });

    return jsonResponse(
      {
        loans: formattedWithSchedules,
        schedules: allVirtualSchedules,
        ...(scope === 'active' ? { scope: 'active' } : {}),
      },
      200,
      responseHeaders
    );
  }

  const formatted = rows.map(formatLoanRow);

  if (scope === 'active') {
    return jsonResponse({ loans: formatted, scope: 'active' }, 200, responseHeaders);
  }

  const hasPendingTopupCandidates = formatted.some((l) => {
    const st = String(l.status || '').toLowerCase();
    return st === 'pending' || st === 'draft';
  });

  if (hasPendingTopupCandidates) {
    const activeLoansSql = memberId
      ? `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
         FROM loans l
         LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
         WHERE l.member_id = ?
           AND (
             l.status IN ${RUNNING_STATUSES_SQL}
             OR l.id IN (
               SELECT refinanced_loan_id
               FROM loans
               WHERE member_id = ?
                 AND status IN ('pending', 'PENDING', 'draft', 'DRAFT')
                 AND refinanced_loan_id IS NOT NULL
             )
           )`
      : `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
         FROM loans l
         LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
         WHERE l.status IN ${RUNNING_STATUSES_SQL}
            OR l.id IN (
              SELECT refinanced_loan_id
              FROM loans
              WHERE status IN ('pending', 'PENDING', 'draft', 'DRAFT')
                AND refinanced_loan_id IS NOT NULL
            )`;
    const activeLoansStmt = env.DB.prepare(activeLoansSql);
    const activeLoansRes = memberId
      ? await activeLoansStmt.bind(memberId, memberId).all<LoanD1Row>()
      : await activeLoansStmt.all<LoanD1Row>();

    const activeById = new Map<string, LoanD1Row>();
    const runningByMemberType = new Map<string, LoanD1Row[]>();
    for (const al of activeLoansRes.results ?? []) {
      activeById.set(al.id, al);
      const alStatusLower = String(al.status || '').toLowerCase();
      if (RUNNING_STATUS_SET.has(alStatusLower)) {
        const typeKey =
          String(al.loan_type_code ?? al.lt_code ?? '')
            .trim()
            .toUpperCase() || String(al.loan_type_id ?? '');
        const key = `${al.member_id}:${typeKey}`;
        const list = runningByMemberType.get(key) ?? [];
        list.push(al);
        runningByMemberType.set(key, list);

        if (al.loan_type_id && al.loan_type_id !== typeKey) {
          const idKey = `${al.member_id}:${al.loan_type_id}`;
          const idList = runningByMemberType.get(idKey) ?? [];
          idList.push(al);
          runningByMemberType.set(idKey, idList);
        }
      }
    }

    for (const app of formatted as Array<ReturnType<typeof formatLoanRow> & Record<string, unknown>>) {
      const statusLower = String(app.status || '').toLowerCase();
      if (statusLower !== 'pending' && statusLower !== 'draft') continue;

      const candidateMap = new Map<string, LoanD1Row>();
      const appTypeCode = String(app.loan_type_code || '').trim().toUpperCase();
      if (appTypeCode) {
        for (const al of runningByMemberType.get(`${app.member_id}:${appTypeCode}`) ?? []) {
          if (al.id !== app.id) candidateMap.set(al.id, al);
        }
      }
      if (app.loan_type_id) {
        for (const al of runningByMemberType.get(`${app.member_id}:${app.loan_type_id}`) ?? []) {
          if (al.id !== app.id) candidateMap.set(al.id, al);
        }
      }
      if (app.refinanced_loan_id && activeById.has(app.refinanced_loan_id)) {
        const refLoan = activeById.get(app.refinanced_loan_id)!;
        if (!CLOSED_STATUS_SET.has(String(refLoan.status || '').toLowerCase())) {
          candidateMap.set(refLoan.id, refLoan);
        }
      }

      if (candidateMap.size > 0) {
        const summary = summarizeSameTypeLoansEngine1(Array.from(candidateMap.values()));
        if (summary.remainingBalance > 0) {
          app.topup_settlement_amount = summary.remainingBalance;
          app.topup_old_loan_numbers = summary.loanCodes;
          app.topup_summary = summary;
        }
      }
    }
  }

  return jsonResponse({ loans: formatted }, 200, responseHeaders);
};

/**
 * POST /api/loans
 * Pengajuan pinjaman baru / Top-Up Mesin 1: mengizinkan pinjaman paralel berbeda loan_type_code,
 * menolak 409 jika terdapat pinjaman ACTIVE sejenis tanpa Top-Up (refinanced_loan_id),
 * dan memvalidasi tanggal pencairan terhadap next_unpaid_period tanpa menyentuh tabel jadwal fisik.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawLoanTypeInput =
    typeof body.loan_type === 'string' ? body.loan_type.trim().toUpperCase() : '';
  const requestedLoanTypeId =
    typeof body.loan_type_id === 'string' ? body.loan_type_id.trim() : '';
  const requestedLoanTypeCode =
    typeof body.loan_type_code === 'string'
      ? body.loan_type_code.trim().toUpperCase()
      : '';

  if (
    rawLoanTypeInput === 'BAYAR_SENDIRI' ||
    requestedLoanTypeCode === 'BAYAR_SENDIRI' ||
    requestedLoanTypeId.toUpperCase() === 'BAYAR_SENDIRI'
  ) {
    return jsonResponse(
      {
        error:
          'Pinjaman BAYAR_SENDIRI dikelola oleh Mesin 3 (Piutang Bergulir). Gunakan endpoint /api/flexible-credits.',
        code: 'USE_FLEXIBLE_CREDITS_ENGINE',
        redirect_endpoint: '/api/flexible-credits',
      },
      400
    );
  }

  const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
  if (!memberId) {
    return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
  }

  const member = await env.DB.prepare(
    'SELECT id, nrp, nama, status, membership_status FROM anggota WHERE id = ? LIMIT 1'
  )
    .bind(memberId)
    .first<MemberRow>();

  if (!member) {
    return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
  }

  const memberMembershipStatus = String(member.membership_status || 'ACTIVE')
    .trim()
    .toUpperCase();
  const memberLegacyStatus = String(member.status || 'aktif')
    .trim()
    .toLowerCase();
  if (memberMembershipStatus !== 'ACTIVE' || memberLegacyStatus !== 'aktif') {
    const effectiveStatus =
      memberMembershipStatus !== 'ACTIVE' ? memberMembershipStatus : memberLegacyStatus;
    return jsonResponse(
      {
        error: `Anggota ${member.nama} (${member.nrp}) berstatus ${effectiveStatus} tidak diizinkan mengajukan pinjaman baru.`,
        code: 'MEMBER_NOT_ACTIVE',
      },
      403
    );
  }

  let loanType: LoanTypeRow | null = null;

  if (requestedLoanTypeId) {
    loanType = await env.DB.prepare(
      'SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active FROM loan_types WHERE id = ? LIMIT 1'
    )
      .bind(requestedLoanTypeId)
      .first<LoanTypeRow>();
    if (!loanType) {
      return jsonResponse({ error: 'Jenis pinjaman tidak ditemukan.' }, 404);
    }
  } else if (requestedLoanTypeCode) {
    loanType = await env.DB.prepare(
      'SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active FROM loan_types WHERE UPPER(code) = ? LIMIT 1'
    )
      .bind(requestedLoanTypeCode)
      .first<LoanTypeRow>();
    if (!loanType) {
      return jsonResponse({ error: 'Jenis pinjaman tidak ditemukan.' }, 404);
    }
  } else {
    loanType = await env.DB.prepare(
      'SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active FROM loan_types WHERE is_active = 1 ORDER BY code ASC LIMIT 1'
    ).first<LoanTypeRow>();
    if (!loanType) {
      return jsonResponse({ error: 'Tidak ada jenis pinjaman yang aktif di sistem.' }, 400);
    }
  }

  if (String(loanType.code || '').trim().toUpperCase() === 'BAYAR_SENDIRI') {
    return jsonResponse(
      {
        error:
          'Pinjaman BAYAR_SENDIRI dikelola oleh Mesin 3 (Piutang Bergulir). Gunakan endpoint /api/flexible-credits.',
        code: 'USE_FLEXIBLE_CREDITS_ENGINE',
        redirect_endpoint: '/api/flexible-credits',
      },
      400
    );
  }

  const resolvedLoanTypeCode =
    (requestedLoanTypeCode || loanType?.code || 'REGULER').trim().toUpperCase() || 'REGULER';

  const rawTenor = body.tenor ?? body.agreed_tenor_months;
  const tenor = Math.trunc(Number(rawTenor));
  if (!Number.isFinite(tenor) || tenor < 1) {
    return jsonResponse({ error: 'Tenor pinjaman harus berupa bilangan bulat >= 1 bulan.' }, 400);
  }

  const financingScheme =
    loanType?.financing_scheme === 'GOODS_MARKUP' ||
    String(body.financing_scheme || '').trim().toUpperCase() === 'GOODS_MARKUP'
      ? 'GOODS_MARKUP'
      : 'CASH_ZERO_INTEREST';

  let totalAmount = 0;
  let costPrice = 0;
  let markupAmount = 0;
  const itemDescription: string | null =
    typeof body.item_description === 'string' && body.item_description.trim()
      ? body.item_description.trim()
      : null;

  if (financingScheme === 'GOODS_MARKUP') {
    if (!itemDescription) {
      return jsonResponse(
        { error: 'Nama / spesifikasi barang wajib diisi untuk skema pembiayaan barang.' },
        400
      );
    }
    costPrice = toIntRupiah(body.cost_price ?? body.amount ?? body.principal_amount, 0);
    if (costPrice <= 0) {
      return jsonResponse(
        { error: 'Harga beli / modal supplier harus lebih besar dari Rp 0.' },
        400
      );
    }
    markupAmount = toIntRupiah(body.markup_amount, 0);
    if (markupAmount < 0) {
      return jsonResponse(
        { error: 'Margin keuntungan koperasi tidak boleh bernilai negatif.' },
        400
      );
    }
    totalAmount = costPrice + markupAmount;
  } else {
    totalAmount = toIntRupiah(body.amount ?? body.principal_amount, 0);
    if (totalAmount <= 0) {
      return jsonResponse(
        { error: 'Nominal plafon pinjaman harus lebih besar dari Rp 0.' },
        400
      );
    }
    costPrice = totalAmount;
    markupAmount = 0;
  }

  const { monthlyInstallment, lastInstallmentAmount } = computeLoanInstallmentAmounts(
    totalAmount,
    tenor
  );
  const monthlyTargetInput = toIntRupiah(
    body.monthly_target ?? body.planned_installment_amount,
    0
  );
  const monthlyTarget = monthlyTargetInput > 0 ? monthlyTargetInput : monthlyInstallment;

  let transactionDate = getTodayJakartaIso();
  if (body.transaction_date !== undefined && body.transaction_date !== null && body.transaction_date !== '') {
    if (!isValidYmd(body.transaction_date)) {
      return jsonResponse(
        { error: 'Format transaction_date tidak valid. Gunakan format YYYY-MM-DD.' },
        400
      );
    }
    transactionDate = body.transaction_date.trim();
  }

  let explicitDisbursementDate: string | null = null;
  if (body.disbursement_date !== undefined && body.disbursement_date !== null && body.disbursement_date !== '') {
    if (!isValidYmd(body.disbursement_date)) {
      return jsonResponse(
        { error: 'Format disbursement_date tidak valid. Gunakan format YYYY-MM-DD.' },
        400
      );
    }
    explicitDisbursementDate = body.disbursement_date.trim();
    if (
      body.transaction_date === undefined ||
      body.transaction_date === null ||
      body.transaction_date === ''
    ) {
      transactionDate = explicitDisbursementDate;
    }
  }

  const effectiveDisbursementDate = explicitDisbursementDate ?? transactionDate;

  const rawFirstDuePeriod =
    typeof body.first_due_period === 'string' ? body.first_due_period.trim() : '';
  if (rawFirstDuePeriod && !isValidPeriodKey(rawFirstDuePeriod)) {
    return jsonResponse(
      { error: 'Format first_due_period tidak valid. Gunakan format YYYY-MM.' },
      400
    );
  }
  const firstDuePeriod =
    rawFirstDuePeriod && isValidPeriodKey(rawFirstDuePeriod)
      ? rawFirstDuePeriod
      : addMonthsToPeriod(effectiveDisbursementDate.slice(0, 7), 1);

  const requestedStatusRaw =
    typeof body.status === 'string' ? body.status.trim().toLowerCase() : 'pending';
  const initialStatus: 'pending' | 'active' | 'draft' =
    requestedStatusRaw === 'active'
      ? 'active'
      : requestedStatusRaw === 'draft'
        ? 'draft'
        : 'pending';

  const refinancedLoanId =
    typeof body.refinanced_loan_id === 'string' && body.refinanced_loan_id.trim()
      ? body.refinanced_loan_id.trim()
      : null;

  if (refinancedLoanId) {
    const refRow = await env.DB.prepare(
      'SELECT id, member_id FROM loans WHERE id = ? LIMIT 1'
    )
      .bind(refinancedLoanId)
      .first<{ id: string; member_id: string }>();
    if (!refRow) {
      return jsonResponse({ error: 'Pinjaman lama (refinanced_loan_id) tidak ditemukan.' }, 404);
    }
    if (refRow.member_id !== memberId) {
      return jsonResponse(
        { error: 'refinanced_loan_id bukan milik anggota yang mengajukan.' },
        400
      );
    }
  }

  const hasExplicitSettlement =
    body.topup_settlement_amount !== undefined || body.refinance_deduction !== undefined;
  const explicitSettlement = toIntRupiah(
    body.topup_settlement_amount ?? body.refinance_deduction,
    0
  );

  // Guard duplikasi pengajuan pending kembar per-(member_id, loan_type_code)
  const existingPending = await env.DB.prepare(
    `SELECT id, loan_number FROM loans WHERE member_id = ? AND status = 'pending' AND loan_type_code = ? LIMIT 1`
  )
    .bind(memberId, resolvedLoanTypeCode)
    .first<{ id: string; loan_number: string | null }>();

  if (existingPending) {
    return jsonResponse(
      {
        error: `Anggota masih memiliki pengajuan berstatus menunggu persetujuan untuk jenis pinjaman ${resolvedLoanTypeCode} (${existingPending.loan_number || existingPending.id}). Selesaikan atau batalkan pengajuan tersebut terlebih dahulu.`,
      },
      409
    );
  }

  // Validasi per-(member_id, loan_type_code): pinjaman paralel beda jenis diizinkan;
  // jika jenis yang sama masih ACTIVE, wajib melalui Top-Up (refinanced_loan_id).
  const activeSameType = await checkActiveSameTypeLoan(
    env.DB,
    memberId,
    resolvedLoanTypeCode
  );

  let finalTopupSettlementAmount = explicitSettlement;
  if (activeSameType) {
    if (initialStatus === 'active') {
      return jsonResponse(
        {
          error: `Anggota sudah memiliki pinjaman aktif jenis ${resolvedLoanTypeCode} (${activeSameType.loan_number || activeSameType.id}). Gunakan alur Top-Up atau pelunasan pinjaman lama terlebih dahulu.`,
        },
        409
      );
    }

    if (!refinancedLoanId) {
      return jsonResponse(
        {
          error: `Anggota sudah memiliki pinjaman aktif jenis ${resolvedLoanTypeCode} (${activeSameType.loan_number || activeSameType.id}). Pengajuan pada jenis yang sama wajib menggunakan Top-Up (refinanced_loan_id).`,
        },
        409
      );
    }

    if (refinancedLoanId !== activeSameType.id) {
      return jsonResponse(
        {
          error: `refinanced_loan_id harus merujuk ke pinjaman aktif sejenis yang sedang berjalan (${activeSameType.loan_number || activeSameType.id}).`,
        },
        409
      );
    }

    const activeState = hydrateLoanEngineState(activeSameType);
    const remainingBalance = activeState.remaining_principal;

    if (remainingBalance > 0) {
      if (activeState.next_unpaid_period && isValidPeriodKey(activeState.next_unpaid_period)) {
        const minAllowedDateIso = periodToEffectiveDueDateIso(activeState.next_unpaid_period);
        const minYear = Number(activeState.next_unpaid_period.slice(0, 4));
        const minMonth = Number(activeState.next_unpaid_period.slice(5, 7));
        const earliestLabel = `${ID_MONTH_NAMES[minMonth - 1]} ${minYear}`;
        const effectiveDueDateIso = getEffectivePeriodDateIso(minYear, minMonth);

        if (effectiveDisbursementDate < minAllowedDateIso) {
          return jsonResponse(
            {
              error: `Tanggal pengajuan/pencairan (${effectiveDisbursementDate}) tidak boleh lebih awal dari periode tunggakan pertama pinjaman sejenis (${earliestLabel}, batas minimal ${minAllowedDateIso}, jatuh tempo ${effectiveDueDateIso}).`,
            },
            400
          );
        }
      }

      if (totalAmount < remainingBalance) {
        return jsonResponse(
          {
            error: `Plafon pinjaman baru (Rp ${totalAmount.toLocaleString('id-ID')}) tidak boleh lebih kecil dari sisa kewajiban pinjaman sejenis yang harus dilunasi (Rp ${remainingBalance.toLocaleString('id-ID')}).`,
          },
          400
        );
      }

      if (!hasExplicitSettlement || finalTopupSettlementAmount <= 0) {
        finalTopupSettlementAmount = remainingBalance;
      }
    }
  } else if (refinancedLoanId) {
    const refDetail = await env.DB.prepare(
      `SELECT l.*, lt.code AS lt_code, lt.name AS loan_type_name
       FROM loans l
       LEFT JOIN loan_types lt ON l.loan_type_id = lt.id
       WHERE l.id = ?
       LIMIT 1`
    )
      .bind(refinancedLoanId)
      .first<LoanD1Row>();
    if (refDetail && !CLOSED_STATUS_SET.has(String(refDetail.status || '').toLowerCase())) {
      const refState = hydrateLoanEngineState(refDetail);
      if (refState.remaining_principal > 0) {
        if (refState.next_unpaid_period && isValidPeriodKey(refState.next_unpaid_period)) {
          const minAllowedDateIso = periodToEffectiveDueDateIso(refState.next_unpaid_period);
          if (effectiveDisbursementDate < minAllowedDateIso) {
            return jsonResponse(
              {
                error: `Tanggal pengajuan/pencairan (${effectiveDisbursementDate}) tidak boleh lebih awal dari periode tunggakan pertama pinjaman yang dilunasi (${minAllowedDateIso}).`,
              },
              400
            );
          }
        }
        if (totalAmount < refState.remaining_principal) {
          return jsonResponse(
            {
              error: `Plafon pinjaman baru (Rp ${totalAmount.toLocaleString('id-ID')}) tidak boleh lebih kecil dari sisa kewajiban pinjaman yang dilunasi (Rp ${refState.remaining_principal.toLocaleString('id-ID')}).`,
            },
            400
          );
        }
        if (!hasExplicitSettlement || finalTopupSettlementAmount <= 0) {
          finalTopupSettlementAmount = refState.remaining_principal;
        }
      }
    }
  }

  const purpose =
    typeof body.purpose === 'string' && body.purpose.trim() ? body.purpose.trim() : null;
  const notes =
    typeof body.notes === 'string' && body.notes.trim()
      ? body.notes.trim()
      : purpose || (itemDescription ? `Pembiayaan Barang: ${itemDescription}` : null);

  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  let loanNumber = await generateNextLoanNumber(env.DB, transactionDate);

  let monthlySummaryJson = '{}';
  let yearlySummaryJson = '{}';
  let startDateVal: string | null = null;
  let disbursedAtVal: string | null = null;
  let approvedByVal: string | null = null;
  let approvedAtVal: string | null = null;

  if (initialStatus === 'active') {
    const initialState = createLoanEngineState({
      id,
      member_id: memberId,
      loan_type_code: resolvedLoanTypeCode,
      principal_amount: totalAmount,
      tenor_months: tenor,
      approval_date: effectiveDisbursementDate,
      first_due_period: firstDuePeriod,
    });
    monthlySummaryJson = JSON.stringify(initialState.monthly_summary);
    yearlySummaryJson = JSON.stringify(initialState.yearly_summary);
    startDateVal = effectiveDisbursementDate;
    disbursedAtVal = effectiveDisbursementDate;
    approvedByVal = data.user.id;
    approvedAtVal = nowIso;
  }

  let inserted = false;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const insertStmt = env.DB.prepare(
        `INSERT INTO loans (
           id, loan_number, member_id, loan_type_id, loan_type_code, refinanced_loan_id, topup_settlement_amount,
           purpose, item_description, amount, principal_amount, cost_price, markup_amount,
           tenor, agreed_tenor_months, monthly_target, planned_installment_amount, sisa_pinjaman,
           first_due_period, monthly_installment, last_installment_amount,
           paid_terms_count, paid_principal, remaining_principal, next_unpaid_period,
           closed_at, closed_reason, payment_history_json, monthly_summary_json, yearly_summary_json,
           status, start_date, transaction_date, disbursed_at, approved_by, approved_at, applied_at,
           notes, created_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?,
           ?, ?, ?,
           0, 0, ?, ?,
           NULL, NULL, '[]', ?, ?,
           ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?
         )`
      ).bind(
        id,
        loanNumber,
        memberId,
        loanType?.id ?? null,
        resolvedLoanTypeCode,
        refinancedLoanId,
        finalTopupSettlementAmount,
        purpose,
        itemDescription,
        totalAmount,
        totalAmount,
        costPrice,
        markupAmount,
        tenor,
        tenor,
        monthlyTarget,
        monthlyTarget,
        totalAmount,
        firstDuePeriod,
        monthlyInstallment,
        lastInstallmentAmount,
        totalAmount,
        firstDuePeriod,
        monthlySummaryJson,
        yearlySummaryJson,
        initialStatus,
        startDateVal,
        transactionDate,
        disbursedAtVal,
        approvedByVal,
        approvedAtVal,
        nowIso,
        notes,
        nowIso,
        nowIso
      );

      if (initialStatus === 'active') {
        await env.DB.batch([insertStmt, buildBumpActiveLoansSyncStmt(env.DB)]);
      } else {
        await insertStmt.run();
      }
      inserted = true;
      break;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('uq_loans_active_member_type')) {
        return jsonResponse(
          {
            error: `Anggota sudah memiliki pinjaman aktif jenis ${resolvedLoanTypeCode}. Tidak dapat mengaktifkan dua pinjaman pada jenis yang sama tanpa Top-Up.`,
          },
          409
        );
      }
      if (msg.includes('unique') && attempt < 5) {
        loanNumber = incrementLoanNumber(loanNumber);
        continue;
      }
      throw err;
    }
  }

  if (!inserted) {
    throw lastError instanceof Error ? lastError : new Error('Gagal menyimpan pengajuan pinjaman.');
  }

  const createdRow = await env.DB.prepare(
    `${LOAN_SELECT_SQL}
     WHERE l.id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<LoanJoinedRow>();

  const formattedLoan = createdRow ? formatLoanRow(createdRow) : null;

  return jsonResponse({ success: true, loan: formattedLoan }, 201);
};
