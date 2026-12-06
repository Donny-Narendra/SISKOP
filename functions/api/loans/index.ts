import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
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

const RUNNING_STATUSES_SQL = "('active', 'approved', 'berjalan', 'disbursed')";

interface LoanJoinedRow {
  id: string;
  loan_number: string | null;
  member_id: string;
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
  membership_status: string;
}

interface ActiveLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  principal_amount: number;
  amount: number;
  monthly_target: number;
  planned_installment_amount: number;
  sisa_pinjaman: number;
  status: string;
}

interface ScheduleRow {
  id: string;
  loan_id: string;
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: string;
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

function extractYearMonth(dueDate: unknown): { year: number; month: number } | null {
  if (typeof dueDate !== 'string') return null;
  const m = dueDate.trim().match(/^(\d{4})-(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

function summarizeSameTypeLoans(
  runningLoans: ActiveLoanRow[],
  schedulesByLoan: Map<string, ScheduleRow[]>
) {
  let remainingBalance = 0;
  let unpaidCount = 0;
  let oldMonthlyInstallment = 0;
  const loanIds: string[] = [];
  const loanCodes: string[] = [];
  const unpaidSchedules: ScheduleRow[] = [];

  for (const loan of runningLoans) {
    const schedules = schedulesByLoan.get(loan.id) ?? [];
    let loanRemaining = 0;
    const loanUnpaid: ScheduleRow[] = [];

    if (schedules.length > 0) {
      for (const sch of schedules) {
        const target = toIntRupiah(sch.target_amount, 0);
        const paid = toIntRupiah(sch.paid_amount, 0);
        const deficit = Math.max(0, target - paid);
        const isPaid = String(sch.status || '').trim().toLowerCase() === 'paid';
        if (!isPaid || deficit > 0) {
          loanUnpaid.push(sch);
          loanRemaining += deficit;
        }
      }
    } else {
      loanRemaining = Math.max(
        0,
        toIntRupiah(loan.sisa_pinjaman ?? loan.principal_amount ?? loan.amount, 0)
      );
    }

    if (loanRemaining <= 0) continue;

    loanIds.push(loan.id);
    loanCodes.push(String(loan.loan_number || loan.id));
    remainingBalance += loanRemaining;
    unpaidCount += loanUnpaid.length;
    unpaidSchedules.push(...loanUnpaid);
    oldMonthlyInstallment +=
      toIntRupiah(loan.monthly_target, 0) ||
      toIntRupiah(loan.planned_installment_amount, 0) ||
      (loanUnpaid[0] ? toIntRupiah(loanUnpaid[0].target_amount, 0) : 0);
  }

  unpaidSchedules.sort((a, b) => {
    const cmp = String(a.due_date || '').localeCompare(String(b.due_date || ''));
    return cmp !== 0 ? cmp : Number(a.period_number ?? 0) - Number(b.period_number ?? 0);
  });

  const earliest = unpaidSchedules[0] ?? null;
  const earliestYm = earliest ? extractYearMonth(earliest.due_date) : null;
  const earliestUnpaidPeriodLabel = earliestYm
    ? `${ID_MONTH_NAMES[earliestYm.month - 1]} ${earliestYm.year}`
    : null;
  const minAllowedDateIso = earliestYm
    ? `${earliestYm.year}-${String(earliestYm.month).padStart(2, '0')}-01`
    : null;

  return {
    loanIds,
    loanCodes,
    remainingBalance,
    unpaidCount,
    oldMonthlyInstallment,
    earliestUnpaidDueDate: earliest?.due_date ?? null,
    earliestUnpaidPeriodLabel,
    minAllowedDateIso,
  };
}

function formatLoanRow(row: LoanJoinedRow) {
  return {
    id: row.id,
    loan_number: row.loan_number,
    member_id: row.member_id,
    loan_type_id: row.loan_type_id,
    refinanced_loan_id: row.refinanced_loan_id,
    topup_settlement_amount: Number(row.topup_settlement_amount ?? 0),
    purpose: row.purpose,
    item_description: row.item_description,
    amount: Number(row.amount ?? 0),
    principal_amount: Number(row.principal_amount ?? 0),
    cost_price: Number(row.cost_price ?? 0),
    markup_amount: Number(row.markup_amount ?? 0),
    tenor: Number(row.tenor ?? 1),
    agreed_tenor_months: Number(row.agreed_tenor_months ?? 1),
    monthly_target: Number(row.monthly_target ?? 0),
    planned_installment_amount: Number(row.planned_installment_amount ?? 0),
    sisa_pinjaman: Number(row.sisa_pinjaman ?? 0),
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
      master_thp: Number(row.member_master_thp ?? 0),
      take_home_pay: Number(row.member_take_home_pay ?? 0),
      angsuran_lain_lain: Number(row.member_angsuran_lain_lain ?? 0),
      bank_account_number: row.member_bank_account_number,
    },
    loan_types: row.loan_type_id
      ? {
          id: row.loan_type_id,
          code: row.lt_code ?? '',
          name: row.lt_name ?? '',
          financing_scheme: row.lt_financing_scheme ?? 'CASH_ZERO_INTEREST',
          default_markup_percent: Number(row.lt_default_markup_percent ?? 0),
          max_duration_months: Number(row.lt_max_duration_months ?? 24),
        }
      : null,
  };
}

async function generateNextLoanNumber(db: D1Database, txDateYmd: string): Promise<string> {
  const [yyyy, mm] = txDateYmd.split('-');
  const prefix = `LN${yyyy.slice(-2)}${mm}-`;
  const res = await db
    .prepare('SELECT loan_number FROM loans WHERE loan_number LIKE ?')
    .bind(`${prefix}%`)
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

/**
 * GET /api/loans
 * Daftar pengajuan & kontrak pinjaman beserta data anggota, jenis pinjaman, dan ringkasan top-up untuk baris pending.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get('status') || '').trim();
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const loanTypeId = (url.searchParams.get('loan_type_id') || '').trim();
  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();

  const whereClauses: string[] = [];
  const bindParams: unknown[] = [];

  if (rawStatus && rawStatus.toUpperCase() !== 'ALL') {
    const upper = rawStatus.toUpperCase();
    if (upper === 'PENDING') {
      whereClauses.push("LOWER(l.status) IN ('pending', 'draft')");
    } else if (upper === 'APPROVED') {
      whereClauses.push(
        "LOWER(l.status) IN ('approved', 'active', 'berjalan', 'disbursed', 'paid', 'paid_off', 'completed')"
      );
    } else if (upper === 'ACTIVE' || upper === 'RUNNING') {
      whereClauses.push(`LOWER(l.status) IN ${RUNNING_STATUSES_SQL}`);
    } else if (upper === 'PAID' || upper === 'PAID_OFF' || upper === 'COMPLETED') {
      whereClauses.push("LOWER(l.status) IN ('paid', 'paid_off', 'completed')");
    } else {
      const tokens = rawStatus
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      if (tokens.length > 0) {
        whereClauses.push(`LOWER(l.status) IN (${tokens.map(() => '?').join(', ')})`);
        bindParams.push(...tokens);
      }
    }
  }

  if (memberId) {
    whereClauses.push('l.member_id = ?');
    bindParams.push(memberId);
  }

  if (loanTypeId) {
    whereClauses.push('l.loan_type_id = ?');
    bindParams.push(loanTypeId);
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
    `SELECT
       l.id, l.loan_number, l.member_id, l.loan_type_id, l.refinanced_loan_id,
       l.topup_settlement_amount, l.purpose, l.item_description,
       l.amount, l.principal_amount, l.cost_price, l.markup_amount,
       l.tenor, l.agreed_tenor_months, l.monthly_target, l.planned_installment_amount,
       l.sisa_pinjaman, l.status, l.start_date, l.transaction_date, l.disbursed_at,
       l.approved_by, l.approved_at, l.applied_at, l.notes, l.created_at, l.updated_at,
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
     LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
     ${whereSql}
     ORDER BY l.created_at DESC`
  )
    .bind(...bindParams)
    .all<LoanJoinedRow>();

  const rows = loansRes.results ?? [];
  const formatted = rows.map(formatLoanRow);

  const hasPendingTopupCandidates = formatted.some(
    (l) => String(l.status || '').toLowerCase() === 'pending' || String(l.status || '').toLowerCase() === 'draft'
  );

  if (hasPendingTopupCandidates) {
    const [activeLoansRes, activeSchedulesRes] = await Promise.all([
      env.DB.prepare(
        `SELECT id, loan_number, member_id, loan_type_id, principal_amount, amount,
                monthly_target, planned_installment_amount, sisa_pinjaman, status
         FROM loans
         WHERE LOWER(status) IN ${RUNNING_STATUSES_SQL}
            OR id IN (SELECT refinanced_loan_id FROM loans WHERE refinanced_loan_id IS NOT NULL AND LOWER(status) IN ('pending', 'draft'))`
      ).all<ActiveLoanRow>(),
      env.DB.prepare(
        `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount, ls.paid_amount, ls.status
         FROM loan_schedules ls
         WHERE ls.loan_id IN (
           SELECT id FROM loans
           WHERE LOWER(status) IN ${RUNNING_STATUSES_SQL}
              OR id IN (SELECT refinanced_loan_id FROM loans WHERE refinanced_loan_id IS NOT NULL AND LOWER(status) IN ('pending', 'draft'))
         )
         ORDER BY ls.due_date ASC, ls.period_number ASC`
      ).all<ScheduleRow>(),
    ]);

    const activeById = new Map<string, ActiveLoanRow>();
    const runningByMemberType = new Map<string, ActiveLoanRow[]>();
    for (const al of activeLoansRes.results ?? []) {
      activeById.set(al.id, al);
      if (['active', 'approved', 'berjalan', 'disbursed'].includes(String(al.status || '').toLowerCase())) {
        const key = `${al.member_id}:${al.loan_type_id ?? ''}`;
        const list = runningByMemberType.get(key) ?? [];
        list.push(al);
        runningByMemberType.set(key, list);
      }
    }

    const schedulesByLoan = new Map<string, ScheduleRow[]>();
    for (const s of activeSchedulesRes.results ?? []) {
      const list = schedulesByLoan.get(s.loan_id) ?? [];
      list.push(s);
      schedulesByLoan.set(s.loan_id, list);
    }

    for (const app of formatted as Array<ReturnType<typeof formatLoanRow> & Record<string, unknown>>) {
      const statusLower = String(app.status || '').toLowerCase();
      if (statusLower !== 'pending' && statusLower !== 'draft') continue;

      const candidateMap = new Map<string, ActiveLoanRow>();
      if (app.loan_type_id) {
        const sameTypeList = runningByMemberType.get(`${app.member_id}:${app.loan_type_id}`) ?? [];
        for (const al of sameTypeList) {
          if (al.id !== app.id) candidateMap.set(al.id, al);
        }
      }
      if (app.refinanced_loan_id && activeById.has(app.refinanced_loan_id)) {
        const refLoan = activeById.get(app.refinanced_loan_id)!;
        if (!['paid', 'paid_off', 'completed', 'rejected'].includes(String(refLoan.status || '').toLowerCase())) {
          candidateMap.set(refLoan.id, refLoan);
        }
      }

      if (candidateMap.size > 0) {
        const summary = summarizeSameTypeLoans(Array.from(candidateMap.values()), schedulesByLoan);
        if (summary.remainingBalance > 0) {
          app.topup_settlement_amount = summary.remainingBalance;
          app.topup_old_loan_numbers = summary.loanCodes;
          app.topup_summary = summary;
        }
      }
    }
  }

  return jsonResponse({ loans: formatted }, 200);
};

/**
 * POST /api/loans
 * Membuat pengajuan pinjaman baru (status 'pending') dengan validasi server-side Top-Up pinjaman sejenis.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const memberId = typeof body.member_id === 'string' ? body.member_id.trim() : '';
  if (!memberId) {
    return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
  }

  const member = await env.DB.prepare(
    'SELECT id, nrp, nama, membership_status FROM anggota WHERE id = ? LIMIT 1'
  )
    .bind(memberId)
    .first<MemberRow>();

  if (!member) {
    return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 404);
  }

  let loanType: LoanTypeRow | null = null;
  const requestedLoanTypeId =
    typeof body.loan_type_id === 'string' ? body.loan_type_id.trim() : '';

  if (requestedLoanTypeId) {
    loanType = await env.DB.prepare(
      'SELECT id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active FROM loan_types WHERE id = ? LIMIT 1'
    )
      .bind(requestedLoanTypeId)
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

  const rawTenor = body.tenor ?? body.agreed_tenor_months;
  const tenor = Math.trunc(Number(rawTenor));
  if (!Number.isFinite(tenor) || tenor < 1) {
    return jsonResponse({ error: 'Tenor pinjaman harus berupa bilangan bulat >= 1 bulan.' }, 400);
  }

  const financingScheme =
    loanType.financing_scheme === 'GOODS_MARKUP' ||
    String(body.financing_scheme || '').trim().toUpperCase() === 'GOODS_MARKUP'
      ? 'GOODS_MARKUP'
      : 'CASH_ZERO_INTEREST';

  let totalAmount = 0;
  let costPrice = 0;
  let markupAmount = 0;
  let itemDescription: string | null =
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

  const monthlyTargetInput = toIntRupiah(
    body.monthly_target ?? body.planned_installment_amount,
    0
  );
  const monthlyTarget =
    monthlyTargetInput > 0 ? monthlyTargetInput : Math.round(totalAmount / tenor);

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

  let refinancedLoanId =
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

  // Validasi server-side Top-Up pinjaman sejenis yang masih berjalan
  const activeSameTypeRes = await env.DB.prepare(
    `SELECT id, loan_number, member_id, loan_type_id, principal_amount, amount,
            monthly_target, planned_installment_amount, sisa_pinjaman, status
     FROM loans
     WHERE member_id = ?
       AND loan_type_id = ?
       AND LOWER(status) IN ${RUNNING_STATUSES_SQL}
     ORDER BY created_at ASC`
  )
    .bind(memberId, loanType.id)
    .all<ActiveLoanRow>();

  const candidateLoansMap = new Map<string, ActiveLoanRow>();
  for (const row of activeSameTypeRes.results ?? []) {
    candidateLoansMap.set(row.id, row);
  }
  if (refinancedLoanId && !candidateLoansMap.has(refinancedLoanId)) {
    const explicitOldLoan = await env.DB.prepare(
      `SELECT id, loan_number, member_id, loan_type_id, principal_amount, amount,
              monthly_target, planned_installment_amount, sisa_pinjaman, status
       FROM loans
       WHERE id = ?
         AND LOWER(status) NOT IN ('paid', 'paid_off', 'completed', 'rejected')
       LIMIT 1`
    )
      .bind(refinancedLoanId)
      .first<ActiveLoanRow>();
    if (explicitOldLoan) {
      candidateLoansMap.set(explicitOldLoan.id, explicitOldLoan);
    }
  }

  let finalTopupSettlementAmount = explicitSettlement;
  if (candidateLoansMap.size > 0) {
    const activeSchedulesRes = await env.DB.prepare(
      `SELECT ls.id, ls.loan_id, ls.period_number, ls.due_date, ls.target_amount, ls.paid_amount, ls.status
       FROM loan_schedules ls
       WHERE ls.loan_id IN (
         SELECT id FROM loans
         WHERE member_id = ?
           AND (loan_type_id = ? OR id = ?)
           AND LOWER(status) NOT IN ('paid', 'paid_off', 'completed', 'rejected')
       )
       ORDER BY ls.due_date ASC, ls.period_number ASC`
    )
      .bind(memberId, loanType.id, refinancedLoanId ?? '')
      .all<ScheduleRow>();

    const schedulesByLoan = new Map<string, ScheduleRow[]>();
    for (const s of activeSchedulesRes.results ?? []) {
      const list = schedulesByLoan.get(s.loan_id) ?? [];
      list.push(s);
      schedulesByLoan.set(s.loan_id, list);
    }

    const summary = summarizeSameTypeLoans(
      Array.from(candidateLoansMap.values()),
      schedulesByLoan
    );

    if (summary.remainingBalance > 0) {
      if (summary.minAllowedDateIso && transactionDate < summary.minAllowedDateIso) {
        return jsonResponse(
          {
            error: `Tanggal pengajuan/pencairan (${transactionDate}) tidak boleh lebih awal dari bulan tunggakan pertama pinjaman sejenis (${summary.earliestUnpaidPeriodLabel || summary.minAllowedDateIso}, batas minimal ${summary.minAllowedDateIso}).`,
          },
          400
        );
      }

      if (totalAmount < summary.remainingBalance) {
        return jsonResponse(
          {
            error: `Plafon pinjaman baru (Rp ${totalAmount.toLocaleString('id-ID')}) tidak boleh lebih kecil dari sisa kewajiban pinjaman sejenis yang harus dilunasi (Rp ${summary.remainingBalance.toLocaleString('id-ID')}).`,
          },
          400
        );
      }

      if (!refinancedLoanId && summary.loanIds[0]) {
        refinancedLoanId = summary.loanIds[0];
      }
      if (!hasExplicitSettlement || finalTopupSettlementAmount <= 0) {
        finalTopupSettlementAmount = summary.remainingBalance;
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

  let inserted = false;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      await env.DB.prepare(
        `INSERT INTO loans (
           id, loan_number, member_id, loan_type_id, refinanced_loan_id, topup_settlement_amount,
           purpose, item_description, amount, principal_amount, cost_price, markup_amount,
           tenor, agreed_tenor_months, monthly_target, planned_installment_amount, sisa_pinjaman,
           status, start_date, transaction_date, disbursed_at, applied_at, notes, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL, ?, ?, ?, ?)`
      )
        .bind(
          id,
          loanNumber,
          memberId,
          loanType.id,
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
          transactionDate,
          nowIso,
          notes,
          nowIso,
          nowIso
        )
        .run();
      inserted = true;
      break;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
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
    `SELECT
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
     LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
     WHERE l.id = ?
     LIMIT 1`
  )
    .bind(id)
    .first<LoanJoinedRow>();

  const formattedLoan = createdRow ? formatLoanRow(createdRow) : null;

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'loans',
    recordId: id,
    action: 'INSERT',
    newData: formattedLoan,
    notes: `Pengajuan pinjaman baru ${loanNumber} (${member.nrp} - ${member.nama}) sebesar Rp ${totalAmount.toLocaleString('id-ID')}`,
  });

  return jsonResponse({ success: true, loan: formattedLoan }, 201);
};
