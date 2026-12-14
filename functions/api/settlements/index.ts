import { isFlexibleCreditOverdue } from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

const VALID_SETTLEMENT_TYPES: ReadonlySet<string> = new Set([
  'SURPLUS',
  'IMPAS',
  'DEFICIT_PAID',
  'DEFICIT_INSTALLMENT',
  'INSTANT_PAYOFF',
  'TRANSFERRED_TO_DEBTOR',
  'SURPLUS_PAYOUT',
]);

const VALID_RESIDUAL_STATUSES: ReadonlySet<string> = new Set([
  'ACTIVE',
  'PAID',
  'ALL',
]);

interface ResidualDebtJoinRow {
  credit_id: string;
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
  credit_status: string;
  closed_at: string | null;
  additions_json: string | null;
  installments_json: string | null;
  nrp: string | null;
  nama: string | null;
  satker: string | null;
  member_status: string | null;
  membership_status: string | null;
  tgl_keluar_anggota: string | null;
  settlement_id: string | null;
  settlement_date: string | null;
  settlement_type: string | null;
  total_savings: number | null;
  total_loans: number | null;
  total_flexible_credits: number | null;
  net_amount: number | null;
  shu_eligible_year: number | null;
  shu_status: string | null;
  settlement_notes: string | null;
}

interface MemberSettlementJoinRow {
  id: string;
  member_id: string;
  settlement_date: string;
  settlement_type: string | null;
  total_savings: number;
  total_loans: number;
  total_flexible_credits: number;
  net_amount: number;
  residual_credit_id: string | null;
  shu_eligible_year: number | null;
  shu_status: string | null;
  shu_basis_savings_json: string | null;
  shu_basis_usaha_json: string | null;
  shu_closing_id: string | null;
  shu_distributed_amount: number | null;
  shu_compensated_amount: number | null;
  shu_payout_mode: string | null;
  payment_method: string | null;
  notes: string | null;
  processed_by: string | null;
  created_at: string;
  updated_at: string | null;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_status: string | null;
  member_membership_status: string | null;
  member_tgl_keluar_anggota: string | null;
  residual_due_date: string | null;
  residual_remaining_balance: number | null;
  residual_total_principal_accumulated: number | null;
  residual_total_paid: number | null;
  residual_installment_count: number | null;
  residual_status: string | null;
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function safeParseJsonArray(raw: unknown): unknown[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function extractSettlementNotesMeta(
  rawNotes: string | null | undefined,
  additions?: unknown[]
): {
  settlement_ref: string | null;
  admin_notes: string | null;
  waterfall: Record<string, unknown> | null;
  waterfall_notes: string | null;
} {
  let settlementRef: string | null = null;
  let adminNotes: string | null = null;
  let waterfall: Record<string, unknown> | null = null;

  if (typeof rawNotes === 'string' && rawNotes.trim()) {
    const trimmed = rawNotes.trim();
    if (trimmed.startsWith('{')) {
      const parsed = safeParseJsonObject(trimmed);
      if (typeof parsed.settlement_ref === 'string' && parsed.settlement_ref.trim()) {
        settlementRef = parsed.settlement_ref.trim();
      }
      if (typeof parsed.admin_notes === 'string' && parsed.admin_notes.trim()) {
        adminNotes = parsed.admin_notes.trim();
      }
      if (
        parsed.waterfall &&
        typeof parsed.waterfall === 'object' &&
        !Array.isArray(parsed.waterfall)
      ) {
        waterfall = parsed.waterfall as Record<string, unknown>;
      }
    } else {
      adminNotes = trimmed;
    }
  }

  let additionNote: string | null = null;
  if (Array.isArray(additions) && additions.length > 0) {
    const first = additions[0];
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const noteCandidate = (first as Record<string, unknown>).notes;
      if (typeof noteCandidate === 'string' && noteCandidate.trim()) {
        additionNote = noteCandidate.trim();
      }
    }
  }

  let waterfallNotes: string | null = additionNote;
  if (!waterfallNotes && waterfall) {
    const allocs = Array.isArray(waterfall.allocations) ? waterfall.allocations : [];
    const residualList = allocs
      .filter(
        (a): a is Record<string, unknown> =>
          Boolean(a) && typeof a === 'object' && Number((a as Record<string, unknown>).residual_uncovered ?? 0) > 0
      )
      .map((a) => {
        const tag = String(a.credit_type || a.loan_type_code || a.source || 'KEWAJIBAN');
        const rem = new Intl.NumberFormat('id-ID').format(
          toIntRupiah(a.residual_uncovered, 0)
        );
        return `${tag}: sisa Rp ${rem}`;
      });
    if (residualList.length > 0) {
      waterfallNotes = `Alokasi Waterfall (${settlementRef ?? '-'}): ${residualList.join('; ')}`;
    }
  }
  if (!waterfallNotes) {
    waterfallNotes = adminNotes;
  }

  return {
    settlement_ref: settlementRef,
    admin_notes: adminNotes,
    waterfall,
    waterfall_notes: waterfallNotes,
  };
}

async function handleResidualDebtsView(
  db: D1Database,
  url: URL
): Promise<Response> {
  const statusFilter = (url.searchParams.get('status') || 'ACTIVE')
    .trim()
    .toUpperCase();
  if (!VALID_RESIDUAL_STATUSES.has(statusFilter)) {
    return jsonResponse(
      { error: 'Parameter status tidak valid. Gunakan ACTIVE, PAID, atau ALL.' },
      400
    );
  }

  const memberId = (
    url.searchParams.get('member_id') ||
    url.searchParams.get('memberId') ||
    ''
  ).trim();

  const asOfDateParam = (url.searchParams.get('as_of_date') || '').trim();
  const referenceDate = /^\d{4}-\d{2}-\d{2}$/.test(asOfDateParam)
    ? asOfDateParam
    : getTodayJakartaIso();

  const whereClauses: string[] = ["fc.credit_type = 'SISA_KLIRING'"];
  const params: unknown[] = [];

  if (statusFilter === 'ACTIVE' || statusFilter === 'PAID') {
    whereClauses.push('fc.status = ?');
    params.push(statusFilter);
  }
  if (memberId) {
    whereClauses.push('fc.member_id = ?');
    params.push(memberId);
  }

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
  const sql = `SELECT
      fc.id AS credit_id,
      fc.member_id,
      fc.credit_type,
      fc.opened_date,
      fc.last_addition_date,
      fc.due_date,
      fc.total_principal_accumulated,
      fc.total_paid,
      fc.remaining_balance,
      fc.addition_count,
      fc.installment_count,
      fc.status AS credit_status,
      fc.closed_at,
      fc.additions_json,
      fc.installments_json,
      a.nrp,
      a.nama,
      a.satker,
      a.status AS member_status,
      a.membership_status,
      a.tgl_keluar_anggota,
      ms.id AS settlement_id,
      ms.settlement_date,
      ms.settlement_type,
      ms.total_savings,
      ms.total_loans,
      ms.total_flexible_credits,
      ms.net_amount,
      ms.shu_eligible_year,
      ms.shu_status,
      ms.notes AS settlement_notes
    FROM flexible_credits fc
    INNER JOIN anggota a ON a.id = fc.member_id
    LEFT JOIN member_settlements ms ON ms.residual_credit_id = fc.id
    ${whereSql}
    ORDER BY
      CASE WHEN fc.status = 'ACTIVE' THEN 0 ELSE 1 END ASC,
      fc.due_date ASC,
      ms.settlement_date DESC,
      a.nama ASC`;

  const res = await db
    .prepare(sql)
    .bind(...params)
    .all<ResidualDebtJoinRow>();

  const residual_debts = (res.results ?? []).map((row) => {
    const remainingBalance = toIntRupiah(row.remaining_balance, 0);
    const totalPrincipal = toIntRupiah(row.total_principal_accumulated, 0);
    const totalPaid = toIntRupiah(row.total_paid, 0);
    const creditStatus: 'ACTIVE' | 'PAID' =
      String(row.credit_status ?? '').trim().toUpperCase() === 'PAID'
        ? 'PAID'
        : 'ACTIVE';
    const isOverdue = isFlexibleCreditOverdue(
      {
        due_date: row.due_date,
        remaining_balance: remainingBalance,
        status: creditStatus,
      },
      referenceDate
    );
    const additions = safeParseJsonArray(row.additions_json);
    const installments = safeParseJsonArray(row.installments_json);
    const notesMeta = extractSettlementNotesMeta(row.settlement_notes, additions);
    const membershipUpper = String(row.membership_status ?? '')
      .trim()
      .toUpperCase();

    return {
      credit_id: row.credit_id,
      member_id: row.member_id,
      nrp: row.nrp ?? '',
      nama: row.nama ?? '',
      satker: row.satker ?? null,
      membership_status: row.membership_status ?? null,
      credit_type: 'SISA_KLIRING' as const,
      credit_status: creditStatus,
      opened_date: row.opened_date,
      due_date: row.due_date,
      is_overdue: isOverdue,
      remaining_balance: remainingBalance,
      total_principal_accumulated: totalPrincipal,
      total_paid: totalPaid,
      addition_count: Math.trunc(Number(row.addition_count) || 0),
      installment_count: Math.trunc(Number(row.installment_count) || 0),
      closed_at: row.closed_at ?? null,
      installments_json: row.installments_json ?? '[]',
      additions_json: row.additions_json ?? '[]',
      installments,
      additions,
      settlement_id: row.settlement_id ?? null,
      settlement_date: row.settlement_date ?? null,
      settlement_type: row.settlement_type ?? null,
      shu_eligible_year:
        row.shu_eligible_year !== null && row.shu_eligible_year !== undefined
          ? Number(row.shu_eligible_year)
          : null,
      shu_status: row.shu_status ?? null,
      settlement_ref: notesMeta.settlement_ref,
      admin_notes: notesMeta.admin_notes,
      waterfall: notesMeta.waterfall,
      waterfall_notes: notesMeta.waterfall_notes,
      surat_lunas_unlocked: membershipUpper === 'RESIGNED',
    };
  });

  const summary = {
    count: residual_debts.length,
    total_remaining: residual_debts.reduce(
      (sum, item) => sum + item.remaining_balance,
      0
    ),
    overdue_count: residual_debts.filter((item) => item.is_overdue).length,
  };

  return jsonResponse({
    residual_debts,
    summary,
  });
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const view = (url.searchParams.get('view') || '').trim().toLowerCase();

  if (view === 'residual_debts') {
    return handleResidualDebtsView(env.DB, url);
  }

  const memberId = (
    url.searchParams.get('member_id') ||
    url.searchParams.get('memberId') ||
    ''
  ).trim();
  const settlementType = (url.searchParams.get('settlement_type') || '')
    .trim()
    .toUpperCase();
  const shuStatus = (url.searchParams.get('shu_status') || '')
    .trim()
    .toUpperCase();

  if (settlementType && !VALID_SETTLEMENT_TYPES.has(settlementType)) {
    return jsonResponse({ error: 'Parameter settlement_type tidak valid.' }, 400);
  }

  const whereClauses: string[] = [];
  const params: unknown[] = [];

  if (memberId) {
    whereClauses.push('ms.member_id = ?');
    params.push(memberId);
  }
  if (settlementType) {
    whereClauses.push('UPPER(COALESCE(ms.settlement_type, \'\')) = ?');
    params.push(settlementType);
  }
  if (shuStatus) {
    whereClauses.push('UPPER(COALESCE(ms.shu_status, \'\')) = ?');
    params.push(shuStatus);
  }

  const whereSql =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sql = `SELECT
      ms.id,
      ms.member_id,
      ms.settlement_date,
      ms.settlement_type,
      ms.total_savings,
      ms.total_loans,
      ms.total_flexible_credits,
      ms.net_amount,
      ms.residual_credit_id,
      ms.shu_eligible_year,
      ms.shu_status,
      ms.shu_basis_savings_json,
      ms.shu_basis_usaha_json,
      ms.shu_closing_id,
      ms.shu_distributed_amount,
      ms.shu_compensated_amount,
      ms.shu_payout_mode,
      ms.payment_method,
      ms.notes,
      ms.processed_by,
      ms.created_at,
      ms.updated_at,
      a.nrp AS member_nrp,
      a.nama AS member_nama,
      a.satker AS member_satker,
      a.status AS member_status,
      a.membership_status AS member_membership_status,
      a.tgl_keluar_anggota AS member_tgl_keluar_anggota,
      fc.due_date AS residual_due_date,
      fc.remaining_balance AS residual_remaining_balance,
      fc.total_principal_accumulated AS residual_total_principal_accumulated,
      fc.total_paid AS residual_total_paid,
      fc.installment_count AS residual_installment_count,
      fc.status AS residual_status
    FROM member_settlements ms
    LEFT JOIN anggota a ON a.id = ms.member_id
    LEFT JOIN flexible_credits fc ON fc.id = ms.residual_credit_id
    ${whereSql}
    ORDER BY ms.settlement_date DESC, ms.created_at DESC`;

  const res = await env.DB.prepare(sql)
    .bind(...params)
    .all<MemberSettlementJoinRow>();

  const settlements = (res.results ?? []).map((row) => {
    const totalSavings = toIntRupiah(row.total_savings, 0);
    const totalLoans = toIntRupiah(row.total_loans, 0);
    const totalFlexibleCredits = toIntRupiah(row.total_flexible_credits, 0);
    const shuBasisSavings = safeParseJsonObject(row.shu_basis_savings_json);
    const shuBasisUsaha = safeParseJsonObject(row.shu_basis_usaha_json);
    const notesMeta = extractSettlementNotesMeta(row.notes);
    const membershipUpper = String(row.member_membership_status ?? '')
      .trim()
      .toUpperCase();

    return {
      id: row.id,
      member_id: row.member_id,
      anggota_id: row.member_id,
      settlement_date: row.settlement_date,
      settlement_type: row.settlement_type ?? null,
      total_savings: totalSavings,
      total_loans: totalLoans,
      total_flexible_credits: totalFlexibleCredits,
      total_obligations: totalLoans + totalFlexibleCredits,
      net_amount: toIntRupiah(row.net_amount, 0),
      residual_credit_id: row.residual_credit_id ?? null,
      shu_eligible_year:
        row.shu_eligible_year !== null && row.shu_eligible_year !== undefined
          ? Number(row.shu_eligible_year)
          : null,
      shu_status: row.shu_status ?? 'PENDING_RAT',
      shu_basis_savings_json: row.shu_basis_savings_json ?? '{}',
      shu_basis_usaha_json: row.shu_basis_usaha_json ?? '{}',
      shu_basis_savings: shuBasisSavings,
      shu_basis_usaha: shuBasisUsaha,
      shu_closing_id: row.shu_closing_id ?? null,
      shu_distributed_amount: toIntRupiah(row.shu_distributed_amount, 0),
      shu_compensated_amount: toIntRupiah(row.shu_compensated_amount, 0),
      shu_payout_mode: row.shu_payout_mode ?? null,
      payment_method: row.payment_method ?? null,
      notes: row.notes ?? null,
      settlement_ref: notesMeta.settlement_ref,
      admin_notes: notesMeta.admin_notes,
      waterfall: notesMeta.waterfall,
      waterfall_notes: notesMeta.waterfall_notes,
      processed_by: row.processed_by ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at ?? null,
      surat_lunas_unlocked: membershipUpper === 'RESIGNED',
      nrp: row.member_nrp ?? null,
      nama: row.member_nama ?? null,
      satker: row.member_satker ?? null,
      membership_status: row.member_membership_status ?? null,
      residual_credit: row.residual_credit_id
        ? {
            id: row.residual_credit_id,
            due_date: row.residual_due_date ?? null,
            remaining_balance: toIntRupiah(row.residual_remaining_balance, 0),
            total_principal_accumulated: toIntRupiah(
              row.residual_total_principal_accumulated,
              0
            ),
            total_paid: toIntRupiah(row.residual_total_paid, 0),
            installment_count: Math.trunc(
              Number(row.residual_installment_count) || 0
            ),
            status: row.residual_status ?? null,
          }
        : null,
      anggota: row.member_nama
        ? {
            id: row.member_id,
            nrp: row.member_nrp ?? '',
            nama: row.member_nama,
            satker: row.member_satker ?? null,
            status: row.member_status ?? null,
            membership_status: row.member_membership_status ?? null,
            tgl_keluar_anggota: row.member_tgl_keluar_anggota ?? null,
          }
        : null,
    };
  });

  return jsonResponse({ settlements, logs: settlements });
};
