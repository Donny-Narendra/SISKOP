import {
  addFlexibleCreditAmount,
  createFlexibleCreditCycle,
  isFlexibleCreditOverdue,
  isValidFlexibleCreditType,
  normalizeFlexibleCreditType,
  type FlexibleCreditType,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import { getTodayJakartaIso, parseJsonBody, toIntRupiah } from '../../lib/d1Helpers';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildInsertFlexibleCreditStmt,
  buildInsertUnitFlexibleCreditCashFlowStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  FlexibleCreditHttpError,
  hydrateFlexibleCreditFromRow,
  resolveFlexibleCreditCashFlowCategory,
  serializeFlexibleCreditResponse,
  verifyOverdueAdminOverride,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface MemberLookupRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  tanggal_lahir: string | null;
  status: string | null;
  membership_status: string | null;
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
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

function parsePositiveIntAmount(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null;
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = toIntRupiah(trimmed, 0);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function makeAdditionRef(creditType: Exclude<FlexibleCreditType, 'SISA_KLIRING'>, txDate: string): string {
  const prefix =
    creditType === 'DANA_TALANGAN'
      ? 'TAL'
      : creditType === 'BAYAR_SENDIRI'
        ? 'BS'
        : 'BON';
  const ymdCompact = txDate.replace(/-/g, '').slice(2);
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `${prefix}-${ymdCompact}-${rand}`;
}

function buildAdditionCashFlowDescription(
  creditType: 'DANA_TALANGAN' | 'BAYAR_SENDIRI',
  member: MemberLookupRow,
  ref: string
): string {
  const memberLabel = `${member.nama}${member.nrp ? ` (${member.nrp})` : ''}`;
  if (creditType === 'DANA_TALANGAN') {
    return `Gagal Debet (Dana Talangan) - ${memberLabel} [${ref}]`;
  }
  return `Pencairan Pinjaman Bayar Sendiri - ${memberLabel} [${ref}]`;
}

/**
 * GET /api/flexible-credits
 * Mendukung `?scope=active`, `?member_id=...&realtime=1` (`Cache-Control: no-store`),
 * `?credit_type=...`, `?status=ACTIVE|PAID|ALL`, dan `?search=...`.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const scope = (url.searchParams.get('scope') || '').trim().toLowerCase();
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const realtimeParam = (url.searchParams.get('realtime') || '').trim().toLowerCase();
  const isRealtime = realtimeParam === '1' || realtimeParam === 'true';
  const rawCreditType = (url.searchParams.get('credit_type') || '').trim().toUpperCase();
  const rawStatus = (url.searchParams.get('status') || '').trim().toUpperCase();
  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();

  if (rawCreditType && !isValidFlexibleCreditType(rawCreditType)) {
    return jsonResponse(
      { error: `Jenis piutang bergulir tidak valid: ${rawCreditType}.` },
      400
    );
  }

  if (
    scope !== 'active' &&
    rawStatus &&
    rawStatus !== 'ACTIVE' &&
    rawStatus !== 'PAID' &&
    rawStatus !== 'ALL'
  ) {
    return jsonResponse(
      { error: 'Parameter status harus bernilai ACTIVE, PAID, atau ALL.' },
      400
    );
  }

  const whereClauses: string[] = [];
  const bindParams: unknown[] = [];

  if (scope === 'active') {
    whereClauses.push("fc.status = 'ACTIVE'");
  } else if (rawStatus === 'ACTIVE' || rawStatus === 'PAID') {
    whereClauses.push('fc.status = ?');
    bindParams.push(rawStatus);
  }

  if (memberId) {
    whereClauses.push('fc.member_id = ?');
    bindParams.push(memberId);
  }

  if (rawCreditType) {
    whereClauses.push('fc.credit_type = ?');
    bindParams.push(normalizeFlexibleCreditType(rawCreditType));
  }

  if (rawSearch) {
    const likeTerm = `%${rawSearch}%`;
    whereClauses.push(
      `(LOWER(COALESCE(a.nrp, '')) LIKE ?
        OR LOWER(COALESCE(a.nama, '')) LIKE ?
        OR LOWER(COALESCE(a.satker, '')) LIKE ?
        OR LOWER(fc.id) LIKE ?
        OR LOWER(fc.credit_type) LIKE ?)`
    );
    bindParams.push(likeTerm, likeTerm, likeTerm, likeTerm, likeTerm);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const res = await env.DB.prepare(
    `SELECT fc.*,
            a.nrp AS member_nrp,
            a.nama AS member_nama,
            a.satker AS member_satker,
            a.tanggal_lahir AS member_tanggal_lahir
     FROM flexible_credits fc
     JOIN anggota a ON a.id = fc.member_id
     ${whereSql}
     ORDER BY CASE WHEN fc.status = 'ACTIVE' THEN 0 ELSE 1 END,
              fc.due_date ASC,
              fc.last_addition_date DESC,
              fc.id ASC`
  )
    .bind(...bindParams)
    .all<FlexibleCreditD1Row>();

  const asOfDate = getTodayJakartaIso();
  const credits = (res.results ?? []).map((row) =>
    serializeFlexibleCreditResponse(row, { asOfDate })
  );

  let totalAccumulated = 0;
  let totalPaid = 0;
  let totalRemaining = 0;
  let activeCount = 0;
  let paidCount = 0;
  let overdueCount = 0;

  for (const item of credits) {
    totalAccumulated += item.total_principal_accumulated;
    totalPaid += item.total_paid;
    totalRemaining += item.remaining_balance;
    if (item.status === 'ACTIVE') {
      activeCount += 1;
    } else {
      paidCount += 1;
    }
    if (item.is_overdue) {
      overdueCount += 1;
    }
  }

  const responseHeaders: HeadersInit | undefined = isRealtime
    ? { 'Cache-Control': 'no-store' }
    : undefined;

  return jsonResponse(
    {
      credits,
      flexible_credits: credits,
      summary: {
        totalAccumulated,
        totalPaid,
        totalRemaining,
        activeCount,
        paidCount,
        overdueCount,
      },
      ...(scope === 'active' ? { scope: 'active' } : {}),
    },
    200,
    responseHeaders
  );
};

/**
 * POST /api/flexible-credits
 * Membuka siklus baru atau mengakumulasi saldo piutang bergulir (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`).
 * - Menolak keras `credit_type = 'SISA_KLIRING'` dengan HTTP 400.
 * - Mewajibkan `due_date` manual berformat `YYYY-MM-DD` (HTTP 400 jika kosong/tidak valid).
 * - Menegakkan `verifyOverdueAdminOverride` (409/403) bila melewati `due_date` saat masih memiliki saldo.
 */
export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const memberId = String(body.member_id ?? body.memberId ?? '').trim();
  if (!memberId) {
    return jsonResponse({ error: 'member_id wajib diisi.' }, 400);
  }

  const rawCreditType = String(body.credit_type ?? body.creditType ?? '')
    .trim()
    .toUpperCase();
  if (!rawCreditType) {
    return jsonResponse({ error: 'credit_type wajib diisi.' }, 400);
  }

  if (rawCreditType === 'SISA_KLIRING') {
    return jsonResponse(
      {
        error: 'Penambahan utang baru dilarang untuk SISA_KLIRING.',
        code: 'SISA_KLIRING_ADDITION_FORBIDDEN',
      },
      400
    );
  }

  if (
    rawCreditType !== 'BON_TOKO' &&
    rawCreditType !== 'DANA_TALANGAN' &&
    rawCreditType !== 'BAYAR_SENDIRI'
  ) {
    return jsonResponse(
      {
        error:
          'credit_type harus salah satu dari BON_TOKO, DANA_TALANGAN, atau BAYAR_SENDIRI.',
      },
      400
    );
  }
  const creditType = rawCreditType as Exclude<FlexibleCreditType, 'SISA_KLIRING'>;

  const amount = parsePositiveIntAmount(body.amount ?? body.nominal);
  if (amount === null) {
    return jsonResponse(
      { error: 'Nominal penambahan piutang (amount) harus berupa bilangan bulat > 0.' },
      400
    );
  }

  const rawDueDate = body.due_date ?? body.dueDate;
  if (!isValidYmd(rawDueDate)) {
    return jsonResponse(
      {
        error:
          'Batas waktu pelunasan (due_date) wajib diisi secara manual dengan format YYYY-MM-DD.',
        code: 'DUE_DATE_REQUIRED',
      },
      400
    );
  }
  const dueDate = rawDueDate.trim();

  const rawTxDate = body.transaction_date ?? body.transactionDate;
  let transactionDate: string;
  if (rawTxDate !== undefined && rawTxDate !== null && rawTxDate !== '') {
    if (!isValidYmd(rawTxDate)) {
      return jsonResponse(
        { error: 'Format transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
        400
      );
    }
    transactionDate = rawTxDate.trim();
  } else {
    transactionDate = getTodayJakartaIso();
  }

  const memberRow = await env.DB.prepare(
    'SELECT id, nrp, nama, satker, tanggal_lahir, status, membership_status FROM anggota WHERE id = ? LIMIT 1'
  )
    .bind(memberId)
    .first<MemberLookupRow>();

  if (!memberRow) {
    return jsonResponse({ error: 'Data anggota tidak ditemukan.' }, 404);
  }

  const memberMembershipStatus = String(memberRow.membership_status || 'ACTIVE')
    .trim()
    .toUpperCase();
  const memberLegacyStatus = String(memberRow.status || 'aktif')
    .trim()
    .toLowerCase();
  if (memberMembershipStatus !== 'ACTIVE' || memberLegacyStatus !== 'aktif') {
    const effectiveStatus =
      memberMembershipStatus !== 'ACTIVE' ? memberMembershipStatus : memberLegacyStatus;
    return jsonResponse(
      {
        error: `Anggota berstatus ${effectiveStatus} tidak diizinkan menambah piutang baru.`,
        code: 'MEMBER_NOT_ACTIVE',
      },
      403
    );
  }

  const explicitRef =
    typeof body.ref === 'string' && body.ref.trim()
      ? body.ref.trim()
      : typeof body.reference_id === 'string' && body.reference_id.trim()
        ? body.reference_id.trim()
        : undefined;
  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
  const recordCashFlow = !(
    body.record_cash_flow === false || body.recordCashFlow === false
  );

  const cashFlowCategory = recordCashFlow
    ? resolveFlexibleCreditCashFlowCategory(creditType, 'out')
    : null;
  const additionRef =
    explicitRef ?? (cashFlowCategory ? makeAdditionRef(creditType, transactionDate) : undefined);

  const nowIso = new Date().toISOString();
  const existingActive = await findActiveFlexibleCredit(env.DB, memberId, creditType);

  let nextState;
  let mode: 'created' | 'accumulated';
  let writeCycleStmt: D1PreparedStatement;

  if (!existingActive) {
    mode = 'created';
    nextState = createFlexibleCreditCycle({
      id: crypto.randomUUID(),
      member_id: memberId,
      credit_type: creditType,
      opened_date: transactionDate,
      due_date: dueDate,
      initial_amount: amount,
      ref: additionRef,
      notes,
    });
    writeCycleStmt = buildInsertFlexibleCreditStmt(env.DB, nextState, nowIso);
  } else {
    mode = 'accumulated';
    const prevState = hydrateFlexibleCreditFromRow(existingActive);
    let overdueOverride: { approvedBy: string; reason: string } | undefined;

    if (isFlexibleCreditOverdue(prevState, transactionDate)) {
      try {
        const verified = await verifyOverdueAdminOverride(env.DB, data.user, body, {
          creditType,
          remainingBalance: prevState.remaining_balance,
          dueDate: prevState.due_date,
        });
        overdueOverride = {
          approvedBy: verified.approvedBy,
          reason: verified.reason,
        };
      } catch (err) {
        if (err instanceof FlexibleCreditHttpError) {
          return jsonResponse(
            {
              error: err.message,
              code: err.code,
              ...(err.details ?? {}),
              ...(err.details ? { details: err.details } : {}),
            },
            err.status
          );
        }
        throw err;
      }
    }

    nextState = addFlexibleCreditAmount(prevState, {
      transactionDate,
      amount,
      dueDate,
      ref: additionRef,
      notes,
      overdueOverride,
    });
    writeCycleStmt = buildUpdateFlexibleCreditEngineStmt(
      env.DB,
      existingActive.updated_at ?? null,
      nextState,
      nowIso
    );
  }

  const stmts: D1PreparedStatement[] = [writeCycleStmt];
  let cashFlowRecorded = false;

  if (cashFlowCategory && (creditType === 'DANA_TALANGAN' || creditType === 'BAYAR_SENDIRI')) {
    const cfRef = additionRef || nextState.id;
    const description = buildAdditionCashFlowDescription(creditType, memberRow, cfRef);
    stmts.push(
      buildInsertUnitFlexibleCreditCashFlowStmt(env.DB, {
        direction: 'out',
        amount,
        category: cashFlowCategory,
        referenceId: cfRef,
        description,
        transactionDate,
        createdBy: data.user.id,
        nowIso,
      })
    );
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, transactionDate, nowIso);
    if (dirtyStmt) {
      stmts.push(dirtyStmt);
    }
    cashFlowRecorded = true;
  }

  stmts.push(buildBumpFlexibleCreditsSyncStmt(env.DB));

  try {
    await env.DB.batch(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('uq_flexible_credits_active') || msg.includes('unique constraint')) {
      return jsonResponse(
        {
          error:
            'Konflik siklus aktif: sudah terdapat siklus piutang bergulir aktif untuk anggota dan jenis ini.',
          code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT',
        },
        409
      );
    }
    throw err;
  }

  const serializedState = serializeFlexibleCreditResponse(nextState, {
    member_nrp: memberRow.nrp,
    member_nama: memberRow.nama,
    member_satker: memberRow.satker,
    member_tanggal_lahir: memberRow.tanggal_lahir,
    updated_at: nowIso,
    asOfDate: getTodayJakartaIso(),
  });

  return jsonResponse(
    {
      success: true,
      mode,
      credit: serializedState,
      flexible_credit: serializedState,
      cashFlowRecorded,
      cash_flow_recorded: cashFlowRecorded,
    },
    mode === 'created' ? 201 : 200
  );
};
