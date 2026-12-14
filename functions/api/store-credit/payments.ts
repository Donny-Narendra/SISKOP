import {
  applyFlexibleCreditInstallment,
  normalizeFlexibleCreditType,
  parseFlexibleCreditInstallmentsJson,
  type FlexibleCreditEngineState,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildInsertUnitFlexibleCreditCashFlowStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  findFlexibleCreditById,
  hydrateFlexibleCreditFromRow,
  prepareUpsertFlexibleCreditBatchCashFlowStmt,
  serializeFlexibleCreditResponse,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';
import { handleFlexibleCreditInstallmentPost } from '../flexible-credits/installments';

interface MemberMini {
  id: string;
  nrp: string;
  nama: string;
}

const SHU_COMPENSATION_METHODS: ReadonlySet<string> = new Set([
  'KOMPENSASI_SHU',
  'KOMPENSASI_SHU_RAT',
  'KOMPENSASI_POTONG_SHU',
  'POTONG_SHU',
]);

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

function isValidPeriod(year: number | null, month: number | null): year is number {
  return (
    year !== null &&
    month !== null &&
    Number.isInteger(year) &&
    year >= 1900 &&
    year <= 2100 &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12
  );
}

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
}

function isShuCompensationMethod(method: string): boolean {
  const normalized = method.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return SHU_COMPENSATION_METHODS.has(normalized);
}

function formatMethodLabel(method: string): string {
  const norm = method.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (norm === 'KOMPENSASI_POTONG_SHU' || norm === 'POTONG_SHU' || norm === 'KOMPENSASI_SHU') {
    return 'Kompensasi Potong SHU';
  }
  if (norm === 'PAYROLL_DEDUCTION' || norm === 'POTONG_GAJI') return 'Potong Gaji';
  if (norm === 'TRANSFER' || norm === 'TRANSFER_BANK') return 'Transfer Bank';
  if (norm === 'TUNAI' || norm === 'CASH' || norm === 'TUNAI_KASIR') return 'Tunai Kasir';
  return method || 'Potong Gaji';
}

function formatCashFlowDescription(params: {
  paymentMethod: string;
  receiptNumber: string;
  memberNrp?: string | null;
  memberName?: string | null;
  paidAmount: number;
  remainingDebt?: number | null;
}): string {
  const fmtPaid = Math.round(params.paidAmount).toLocaleString('id-ID');
  const methodLabel = formatMethodLabel(params.paymentMethod);
  const receiptTag = params.receiptNumber ? ` • ${params.receiptNumber}` : '';
  const nrp = String(params.memberNrp || '').trim();
  const nama = String(params.memberName || '').trim();
  const hasNrp = nrp !== '' && nrp !== '-';
  const hasNama = nama !== '' && nama !== '-';
  const memberSegment =
    hasNrp && hasNama
      ? ` — ${nrp} - ${nama}`
      : hasNama
      ? ` — ${nama}`
      : hasNrp
      ? ` — ${nrp}`
      : '';
  const remSegment =
    typeof params.remainingDebt === 'number' && Number.isFinite(params.remainingDebt)
      ? ` (Sisa Piutang: Rp ${Math.max(0, Math.round(params.remainingDebt)).toLocaleString('id-ID')})`
      : '';
  return `Pelunasan Bon Toko (${methodLabel}${receiptTag})${memberSegment} | Piutang -Rp ${fmtPaid}${remSegment}`;
}

class CompactBonReceiptSequence {
  private prefixMax = new Map<string, number>();

  async next(db: D1Database, dateYmd: string): Promise<string> {
    const [yyyy, mm] = dateYmd.split('-');
    const prefix = `KB${yyyy.slice(-2)}${mm}-`;

    let maxSeq = this.prefixMax.get(prefix);
    if (maxSeq === undefined) {
      const res = await db
        .prepare(
          `SELECT installments_json
           FROM flexible_credits
           WHERE credit_type = 'BON_TOKO'
             AND installments_json LIKE ?`
        )
        .bind(`%${prefix}%`)
        .all<{ installments_json: string | null }>();

      maxSeq = 0;
      for (const row of res.results ?? []) {
        const entries = parseFlexibleCreditInstallmentsJson(row.installments_json);
        for (const inst of entries) {
          const clean = String(inst.ref || '').trim().toUpperCase();
          if (clean.startsWith(prefix)) {
            const tail = clean.slice(prefix.length);
            if (/^\d+$/.test(tail)) {
              const num = Number.parseInt(tail, 10);
              if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
            }
          }
        }
      }
    }

    const nextSeq = maxSeq + 1;
    this.prefixMax.set(prefix, nextSeq);
    return `${prefix}${String(nextSeq).padStart(4, '0')}`;
  }
}

async function fetchMembersForBatch(
  db: D1Database,
  memberIds: string[],
  nrps: string[]
): Promise<{
  byId: Map<string, MemberMini>;
  byNrp: Map<string, MemberMini>;
}> {
  const byId = new Map<string, MemberMini>();
  const byNrp = new Map<string, MemberMini>();
  const CHUNK = 40;

  const uniqueIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT id, nrp, nama FROM anggota WHERE id IN (${placeholders})`)
      .bind(...slice)
      .all<MemberMini>();
    for (const m of res.results ?? []) {
      byId.set(m.id, m);
      if (m.nrp) byNrp.set(m.nrp.trim().toUpperCase(), m);
    }
  }

  const uniqueNrps = Array.from(
    new Set(
      nrps
        .map((n) => n.trim().toUpperCase())
        .filter((n) => n.length > 0 && !byNrp.has(n))
    )
  );
  for (let i = 0; i < uniqueNrps.length; i += CHUNK) {
    const slice = uniqueNrps.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(`SELECT id, nrp, nama FROM anggota WHERE UPPER(TRIM(nrp)) IN (${placeholders})`)
      .bind(...slice)
      .all<MemberMini>();
    for (const m of res.results ?? []) {
      byId.set(m.id, m);
      if (m.nrp) byNrp.set(m.nrp.trim().toUpperCase(), m);
    }
  }

  return { byId, byNrp };
}

async function fetchActiveBonTokoByMemberIds(
  db: D1Database,
  memberIds: string[]
): Promise<Map<string, FlexibleCreditD1Row>> {
  const result = new Map<string, FlexibleCreditD1Row>();
  const uniqueIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
  const CHUNK = 40;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `SELECT fc.*,
                a.nrp AS member_nrp,
                a.nama AS member_nama,
                a.satker AS member_satker,
                a.tanggal_lahir AS member_tanggal_lahir
         FROM flexible_credits fc
         LEFT JOIN anggota a ON a.id = fc.member_id
         WHERE fc.member_id IN (${placeholders})
           AND fc.credit_type = 'BON_TOKO'
           AND fc.status = 'ACTIVE'`
      )
      .bind(...slice)
      .all<FlexibleCreditD1Row>();
    for (const row of res.results ?? []) {
      result.set(row.member_id, row);
    }
  }
  return result;
}

async function resolveBonCreditForCancel(
  db: D1Database,
  body: Record<string, unknown>
): Promise<{ creditId: string; error?: Response }> {
  const explicitId = String(
    body.credit_id ??
      body.flexible_credit_id ??
      body.creditId ??
      body.flexibleCreditId ??
      ''
  ).trim();
  if (explicitId) {
    const row = await findFlexibleCreditById(db, explicitId);
    if (!row) {
      return {
        creditId: '',
        error: jsonResponse({ error: 'Siklus Bon Toko tidak ditemukan.' }, 404),
      };
    }
    if (normalizeFlexibleCreditType(row.credit_type) !== 'BON_TOKO') {
      return {
        creditId: '',
        error: jsonResponse(
          { error: 'Endpoint ini hanya mendukung pembatalan angsuran BON_TOKO.' },
          400
        ),
      };
    }
    return { creditId: row.id };
  }

  const memberId = String(body.member_id ?? body.memberId ?? '').trim();
  if (!memberId) {
    return {
      creditId: '',
      error: jsonResponse(
        { error: 'credit_id atau member_id wajib diisi untuk pembatalan angsuran.' },
        400
      ),
    };
  }

  const refCandidate = String(
    body.ref ?? body.receipt_number ?? body.receiptNumber ?? ''
  ).trim();
  const candidatesRes = await db
    .prepare(
      `SELECT id, credit_type, status, installments_json, updated_at
       FROM flexible_credits
       WHERE member_id = ? AND credit_type = 'BON_TOKO'
       ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END,
                updated_at DESC,
                created_at DESC`
    )
    .bind(memberId)
    .all<{
      id: string;
      credit_type: string;
      status: string;
      installments_json: string | null;
      updated_at: string | null;
    }>();

  const rows = candidatesRes.results ?? [];
  if (rows.length === 0) {
    return {
      creditId: '',
      error: jsonResponse({ error: 'Siklus Bon Toko anggota tidak ditemukan.' }, 404),
    };
  }

  if (refCandidate) {
    const matched = rows.find((r) =>
      parseFlexibleCreditInstallmentsJson(r.installments_json).some(
        (inst) =>
          typeof inst.ref === 'string' &&
          inst.ref.trim().toLowerCase() === refCandidate.toLowerCase()
      )
    );
    if (matched) {
      return { creditId: matched.id };
    }
  }

  return { creditId: rows[0]!.id };
}

/**
 * Compatibility POST endpoint untuk pembayaran / batch potong gaji / pembatalan angsuran Bon Toko
 * di atas Mesin 3 (`flexible_credits` `credit_type = 'BON_TOKO'`).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin' && !data.user.can_access_pos) {
    return jsonResponse(
      { error: 'Forbidden: Anda tidak memiliki akses pelunasan bon toko.' },
      403
    );
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawAction =
    typeof body.action === 'string' && body.action.trim()
      ? body.action.trim().toLowerCase()
      : body.schedule_id || body.scheduleId
      ? 'pay_schedule'
      : 'settle';

  // ============================================================================
  // ACTION 0: CANCEL INSTALLMENT (Delegasi ke Mesin 3 + guard 409)
  // ============================================================================
  if (rawAction === 'cancel_installment') {
    const resolved = await resolveBonCreditForCancel(env.DB, body);
    if (resolved.error) return resolved.error;

    const forwardedBody: Record<string, unknown> = {
      ...body,
      action: 'cancel_installment',
      credit_id: resolved.creditId,
    };
    const forwardedRequest = new Request(request.url, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(forwardedBody),
    }) as unknown as typeof request;
    return handleFlexibleCreditInstallmentPost({
      ...context,
      request: forwardedRequest,
    });
  }

  const receiptSeq = new CompactBonReceiptSequence();
  const nowIso = new Date().toISOString();

  // ============================================================================
  // ACTION 1 & 2: PAY_SCHEDULE / SETTLE / SETTLE_FULL (Angsuran ke-n BON_TOKO)
  // ============================================================================
  if (
    rawAction === 'pay_schedule' ||
    rawAction === 'settle' ||
    rawAction === 'settle_full'
  ) {
    const creditIdParam = String(
      body.credit_id ??
        body.flexible_credit_id ??
        body.creditId ??
        body.flexibleCreditId ??
        ''
    ).trim();
    const memberIdParam = String(body.member_id ?? body.memberId ?? '').trim();
    const scheduleIdParam = String(body.schedule_id ?? body.scheduleId ?? '').trim();

    let targetRow: FlexibleCreditD1Row | null = null;
    if (creditIdParam) {
      targetRow = await findFlexibleCreditById(env.DB, creditIdParam);
    } else if (memberIdParam) {
      targetRow = await findActiveFlexibleCredit(env.DB, memberIdParam, 'BON_TOKO');
    } else if (scheduleIdParam) {
      targetRow = await findFlexibleCreditById(env.DB, scheduleIdParam);
    } else {
      return jsonResponse(
        { error: 'member_id atau credit_id wajib diisi.' },
        400
      );
    }

    if (!targetRow) {
      return jsonResponse(
        { error: 'Siklus Bon Toko aktif untuk anggota ini tidak ditemukan.' },
        404
      );
    }
    if (normalizeFlexibleCreditType(targetRow.credit_type) !== 'BON_TOKO') {
      return jsonResponse(
        { error: 'Siklus piutang yang dipilih bukan berjenis BON_TOKO.' },
        400
      );
    }

    const prevState = hydrateFlexibleCreditFromRow(targetRow);
    if (prevState.status !== 'ACTIVE' || prevState.remaining_balance <= 0) {
      return jsonResponse(
        { error: 'Siklus Bon Toko ini sudah lunas (PAID).' },
        409
      );
    }

    let amount = toIntRupiah(body.amount ?? body.nominal, 0);
    if (
      (rawAction === 'settle_full' || body.settle_full === true || body.settleFull === true) &&
      amount <= 0
    ) {
      amount = prevState.remaining_balance;
    }
    if (amount <= 0) {
      return jsonResponse(
        { error: 'Nominal pembayaran harus lebih dari Rp 0.' },
        400
      );
    }
    if (amount > prevState.remaining_balance) {
      return jsonResponse(
        {
          error: `Nominal pembayaran (${amount}) melebihi sisa Bon Toko (${prevState.remaining_balance}).`,
        },
        400
      );
    }

    const reqPeriodYear = parseOptionalInt(body.period_year ?? body.periodYear);
    const reqPeriodMonth = parseOptionalInt(body.period_month ?? body.periodMonth);
    const hasPeriod = isValidPeriod(reqPeriodYear, reqPeriodMonth);
    const rawTxDate =
      body.transaction_date ??
      body.transactionDate ??
      body.payment_date ??
      body.paymentDate;

    const effectiveTxDate = hasPeriod
      ? isValidYmd(rawTxDate)
        ? String(rawTxDate).trim()
        : getEffectivePeriodDateIso(reqPeriodYear!, reqPeriodMonth!)
      : isValidYmd(rawTxDate)
      ? String(rawTxDate).trim()
      : getTodayJakartaIso();

    const [effYear, effMonth] = effectiveTxDate.split('-').map(Number);
    const finalPeriodYear = hasPeriod ? reqPeriodYear! : effYear;
    const finalPeriodMonth = hasPeriod ? reqPeriodMonth! : effMonth;

    const paymentMethod =
      typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim()
        : typeof body.paymentMethod === 'string' && body.paymentMethod.trim()
        ? body.paymentMethod.trim()
        : typeof body.method === 'string' && body.method.trim()
        ? body.method.trim()
        : 'potong_gaji';

    const recordCashFlow = !(
      body.record_cash_flow === false ||
      body.recordCashFlow === false ||
      body.audit === true ||
      body.audit_mode === true ||
      body.auditMode === true
    );
    const shouldWriteCashFlow = recordCashFlow && !isShuCompensationMethod(paymentMethod);

    const rawReceipt = String(
      body.receipt_number ?? body.referenceNo ?? body.receiptNo ?? body.ref ?? ''
    ).trim();
    const receiptNumber =
      rawReceipt || (await receiptSeq.next(env.DB, effectiveTxDate));

    const notes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : undefined;

    const { nextState, installmentNumber, isCycleClosed } =
      applyFlexibleCreditInstallment(prevState, {
        transactionDate: effectiveTxDate,
        amount,
        method: paymentMethod,
        ref: receiptNumber,
        notes,
      });

    const cashFlowId = crypto.randomUUID();
    const paymentId = `${nextState.id}#${installmentNumber}`;
    const cfDesc = formatCashFlowDescription({
      paymentMethod,
      receiptNumber,
      memberNrp: targetRow.member_nrp ?? null,
      memberName: targetRow.member_nama ?? null,
      paidAmount: amount,
      remainingDebt: nextState.remaining_balance,
    });

    const statements: D1PreparedStatement[] = [
      buildUpdateFlexibleCreditEngineStmt(
        env.DB,
        targetRow.updated_at ?? null,
        nextState,
        nowIso
      ),
    ];

    if (shouldWriteCashFlow) {
      statements.push(
        buildInsertUnitFlexibleCreditCashFlowStmt(env.DB, {
          id: cashFlowId,
          direction: 'in',
          amount,
          category: 'Pelunasan Bon Toko',
          referenceId: receiptNumber,
          description: cfDesc,
          transactionDate: effectiveTxDate,
          createdBy: data.user.id,
          nowIso,
        })
      );
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    statements.push(buildBumpFlexibleCreditsSyncStmt(env.DB));

    await env.DB.batch(statements);

    const serialized = serializeFlexibleCreditResponse(nextState, {
      member_nrp: targetRow.member_nrp,
      member_nama: targetRow.member_nama,
      member_satker: targetRow.member_satker,
      member_tanggal_lahir: targetRow.member_tanggal_lahir,
      updated_at: nowIso,
      asOfDate: getTodayJakartaIso(),
    });

    const paymentObj = {
      id: paymentId,
      credit_id: nextState.id,
      sale_id: null,
      member_id: nextState.member_id,
      amount,
      transaction_date: effectiveTxDate,
      period_year: finalPeriodYear,
      period_month: finalPeriodMonth,
      payment_method: paymentMethod,
      receipt_number: receiptNumber,
      installment_number: installmentNumber,
      cash_flow_id: shouldWriteCashFlow ? cashFlowId : null,
    };

    return jsonResponse(
      {
        success: true,
        payment: paymentObj,
        payments: [paymentObj],
        paymentId,
        receiptNumber,
        scheduleId: scheduleIdParam || nextState.id,
        planPaidOff: isCycleClosed,
        installmentNumber,
        installment_number: installmentNumber,
        isCycleClosed,
        is_cycle_closed: isCycleClosed,
        cashFlowId: shouldWriteCashFlow ? cashFlowId : null,
        cashFlowRecorded: shouldWriteCashFlow,
        effectiveTransactionDate: effectiveTxDate,
        credit: serialized,
        flexible_credit: serialized,
      },
      201
    );
  }

  // ============================================================================
  // ACTION 3: BATCH SALARY IMPORT (Potong Gaji Kolektif Bon Toko -> Mesin 3)
  // ============================================================================
  if (rawAction === 'batch_salary_import') {
    if (data.user.role !== 'admin') {
      return jsonResponse(
        { error: 'Forbidden: Hanya Admin yang dapat menjalankan impor potong gaji.' },
        403
      );
    }

    const periodYear = parseOptionalInt(
      body.period_year ?? body.periodYear ?? body.year
    );
    const periodMonth = parseOptionalInt(
      body.period_month ?? body.periodMonth ?? body.month
    );

    if (!isValidPeriod(periodYear, periodMonth)) {
      return jsonResponse(
        { error: 'period_year dan period_month yang valid wajib diisi.' },
        400
      );
    }

    const rawItems = Array.isArray(body.items) ? (body.items as unknown[]) : [];
    if (rawItems.length === 0) {
      return jsonResponse(
        { error: 'Daftar items potong gaji bon toko tidak boleh kosong.' },
        400
      );
    }

    const effectiveTxDate = getEffectivePeriodDateIso(periodYear!, periodMonth!);
    const recordCashFlow = !(
      body.record_cash_flow === false ||
      body.recordCashFlow === false ||
      body.audit === true ||
      body.audit_mode === true ||
      body.auditMode === true
    );

    const requestedMemberIds: string[] = [];
    const requestedNrps: string[] = [];
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const obj = raw as Record<string, unknown>;
      const mId = String(obj.member_id ?? obj.memberId ?? '').trim();
      const nrp = String(obj.nrp ?? '').trim();
      if (mId) requestedMemberIds.push(mId);
      if (nrp) requestedNrps.push(nrp);
    }

    const { byId: memberById, byNrp: memberByNrp } = await fetchMembersForBatch(
      env.DB,
      requestedMemberIds,
      requestedNrps
    );
    const activeBonByMemberId = await fetchActiveBonTokoByMemberIds(
      env.DB,
      Array.from(memberById.keys())
    );

    const yymm = `${String(periodYear).slice(-2)}${String(periodMonth).padStart(2, '0')}`;
    const defaultBatchRef =
      String(body.batch_ref ?? body.batchRef ?? body.receipt_number ?? '').trim() ||
      `BON-BATCH-${yymm}-${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`;

    const workingStates = new Map<string, FlexibleCreditEngineState>();
    const rowMetaById = new Map<string, FlexibleCreditD1Row>();
    const createdPayments: Array<Record<string, unknown>> = [];
    const errors: string[] = [];
    const cashFlowBuckets = new Map<
      string,
      { ref: string; amount: number; count: number; memberIds: Set<string> }
    >();

    let processedCount = 0;
    let skippedCount = 0;
    let totalAmount = 0;

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') {
        skippedCount += 1;
        continue;
      }
      const obj = raw as Record<string, unknown>;
      const mId = String(obj.member_id ?? obj.memberId ?? '').trim();
      const nrp = String(obj.nrp ?? '').trim().toUpperCase();
      const member =
        (mId && memberById.get(mId)) || (nrp && memberByNrp.get(nrp)) || null;

      if (!member) {
        skippedCount += 1;
        errors.push(`Anggota tidak ditemukan (${mId || nrp || 'tanpa identitas'}).`);
        continue;
      }

      const activeRow = activeBonByMemberId.get(member.id);
      if (!activeRow) {
        skippedCount += 1;
        errors.push(
          `Anggota ${member.nama} (${member.nrp}) tidak memiliki siklus BON_TOKO aktif.`
        );
        continue;
      }

      const currentState =
        workingStates.get(activeRow.id) ?? hydrateFlexibleCreditFromRow(activeRow);
      rowMetaById.set(activeRow.id, activeRow);

      if (currentState.status !== 'ACTIVE' || currentState.remaining_balance <= 0) {
        skippedCount += 1;
        errors.push(`Siklus BON_TOKO anggota ${member.nama} sudah lunas.`);
        continue;
      }

      const amount = toIntRupiah(obj.amount, 0);
      if (amount <= 0) {
        skippedCount += 1;
        continue;
      }
      if (amount > currentState.remaining_balance) {
        skippedCount += 1;
        errors.push(
          `Nominal potong gaji ${member.nama} (${amount}) melebihi sisa Bon Toko (${currentState.remaining_balance}).`
        );
        continue;
      }

      const paymentMethod =
        typeof obj.payment_method === 'string' && obj.payment_method.trim()
          ? obj.payment_method.trim()
          : 'potong_gaji';
      const writeCashFlow = recordCashFlow && !isShuCompensationMethod(paymentMethod);
      const explicitItemRef =
        typeof obj.receipt_number === 'string' && obj.receipt_number.trim()
          ? obj.receipt_number.trim()
          : typeof obj.ref === 'string' && obj.ref.trim()
          ? obj.ref.trim()
          : undefined;
      const itemRef = writeCashFlow
        ? explicitItemRef || defaultBatchRef
        : explicitItemRef || (await receiptSeq.next(env.DB, effectiveTxDate));

      const rawNote =
        typeof obj.notes === 'string' && obj.notes.trim()
          ? obj.notes.trim()
          : `Potong Gaji Bon Toko Periode ${String(periodMonth).padStart(2, '0')}/${periodYear}`;

      const applied = applyFlexibleCreditInstallment(currentState, {
        transactionDate: effectiveTxDate,
        amount,
        method: paymentMethod,
        ref: itemRef,
        notes: rawNote,
      });

      workingStates.set(activeRow.id, applied.nextState);
      processedCount += 1;
      totalAmount += amount;

      if (writeCashFlow) {
        const bucket = cashFlowBuckets.get(itemRef) ?? {
          ref: itemRef,
          amount: 0,
          count: 0,
          memberIds: new Set<string>(),
        };
        bucket.amount += amount;
        bucket.count += 1;
        bucket.memberIds.add(member.id);
        cashFlowBuckets.set(itemRef, bucket);
      }

      createdPayments.push({
        id: `${activeRow.id}#${applied.installmentNumber}`,
        credit_id: activeRow.id,
        member_id: member.id,
        sale_id: null,
        amount,
        receipt_number: itemRef,
        installment_number: applied.installmentNumber,
        transaction_date: effectiveTxDate,
        remaining_balance: applied.nextState.remaining_balance,
      });
    }

    const statements: D1PreparedStatement[] = [];
    for (const [creditId, nextState] of workingStates.entries()) {
      const metaRow = rowMetaById.get(creditId)!;
      statements.push(
        buildUpdateFlexibleCreditEngineStmt(
          env.DB,
          metaRow.updated_at ?? null,
          nextState,
          nowIso
        )
      );
    }

    let firstCashFlowId: string | null = null;
    if (recordCashFlow) {
      for (const bucket of cashFlowBuckets.values()) {
        if (bucket.amount <= 0) continue;
        const buildDesc = (amt: number) =>
          `Pelunasan Bon Toko Potong Gaji Batch [${bucket.ref}] (${bucket.memberIds.size} anggota, ${bucket.count} angsuran — Rp ${Math.round(amt).toLocaleString('id-ID')})`;

        const prepared = await prepareUpsertFlexibleCreditBatchCashFlowStmt(env.DB, {
          creditType: 'BON_TOKO',
          direction: 'in',
          referenceId: bucket.ref,
          amount: bucket.amount,
          category: 'Pelunasan Bon Toko',
          description: buildDesc(bucket.amount),
          periodYear,
          periodMonth,
          transactionDate: effectiveTxDate,
          createdBy: data.user.id,
          nowIso,
          mergeDescription: (_prevDesc, nextAmt) => buildDesc(nextAmt),
        });
        if (prepared.stmt) {
          statements.push(prepared.stmt);
          if (!firstCashFlowId) firstCashFlowId = prepared.cashFlowId;
        }
      }
    }

    if (statements.length > 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveTxDate, nowIso);
      if (dirtyStmt) {
        statements.push(dirtyStmt);
      }
      statements.push(buildBumpFlexibleCreditsSyncStmt(env.DB));
      await executeChunkedBatch(env.DB, statements, 40);
    }

    return jsonResponse(
      {
        success: true,
        processedCount,
        skippedCount,
        totalAmount,
        errors,
        effectiveTransactionDate: effectiveTxDate,
        batchRef: defaultBatchRef,
        payment: createdPayments[0] ?? null,
        payments: createdPayments,
        cashFlowId: firstCashFlowId,
        cashFlowRecorded: Boolean(firstCashFlowId),
      },
      201
    );
  }

  return jsonResponse(
    {
      error:
        "action tidak valid. Gunakan 'pay_schedule', 'settle_full', 'settle', 'batch_salary_import', atau 'cancel_installment'.",
    },
    400
  );
};
