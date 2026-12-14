import {
  applyFlexibleCreditInstallment,
  normalizeFlexibleCreditType,
  parseFlexibleCreditInstallmentsJson,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditInstallmentEntry,
} from '../../../src/shared/engines/flexibleCreditEngine';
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
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildInsertUnitFlexibleCreditCashFlowStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  findFlexibleCreditById,
  hydrateFlexibleCreditFromRow,
  serializeFlexibleCreditResponse,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';
import { handleFlexibleCreditInstallmentPost } from '../flexible-credits/installments';

const SHU_COMPENSATION_METHODS: ReadonlySet<string> = new Set([
  'KOMPENSASI_SHU',
  'KOMPENSASI_SHU_RAT',
  'KOMPENSASI_POTONG_SHU',
  'POTONG_SHU',
]);

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().slice(0, 10);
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

function extractYearMonthFromDate(
  raw?: string | null
): { year: number; month: number } | null {
  if (!raw || !isValidYmd(raw)) return null;
  const ymd = raw.trim().slice(0, 10);
  return {
    year: Number(ymd.slice(0, 4)),
    month: Number(ymd.slice(5, 7)),
  };
}

function resolveEffectivePeriod(params: {
  periodYear?: unknown;
  periodMonth?: unknown;
  fallbackDate?: unknown;
}): {
  periodYear: number;
  periodMonth: number;
  transactionDate: string;
} {
  const py =
    params.periodYear !== null &&
    params.periodYear !== undefined &&
    params.periodYear !== ''
      ? Math.trunc(Number(params.periodYear))
      : Number.NaN;
  const pm =
    params.periodMonth !== null &&
    params.periodMonth !== undefined &&
    params.periodMonth !== ''
      ? Math.trunc(Number(params.periodMonth))
      : Number.NaN;

  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    return {
      periodYear: py,
      periodMonth: pm,
      transactionDate: getEffectivePeriodDateIso(py, pm),
    };
  }

  const rawFallback =
    typeof params.fallbackDate === 'string' ? params.fallbackDate.trim().slice(0, 10) : '';
  if (isValidYmd(rawFallback)) {
    const ym = extractYearMonthFromDate(rawFallback)!;
    return {
      periodYear: ym.year,
      periodMonth: ym.month,
      transactionDate: rawFallback,
    };
  }

  const today = getTodayJakartaIso();
  const todayYm = extractYearMonthFromDate(today)!;
  return {
    periodYear: todayYm.year,
    periodMonth: todayYm.month,
    transactionDate: today,
  };
}

function isShuCompensationMethod(method: string): boolean {
  const normalized = method.trim().toUpperCase().replace(/[\s-]+/g, '_');
  return SHU_COMPENSATION_METHODS.has(normalized);
}

function formatMemberLabel(
  nrp?: string | null,
  nama?: string | null,
  fallbackMemberId?: string
): string {
  const cleanNrp = String(nrp || '').trim();
  const cleanNama = String(nama || '').trim();
  if (cleanNrp && cleanNama) return `${cleanNrp} - ${cleanNama}`;
  if (cleanNama) return cleanNama;
  if (cleanNrp) return cleanNrp;
  return fallbackMemberId ? `Anggota (${fallbackMemberId.slice(0, 8)})` : 'Anggota';
}

async function generateNextKwReceiptNumber(
  db: D1Database,
  dateYmd: string
): Promise<string> {
  const [yyyy, mm] = dateYmd.split('-');
  const prefix = `KW${yyyy.slice(-2)}${mm}-`;

  const res = await db
    .prepare(
      `SELECT installments_json
       FROM flexible_credits
       WHERE credit_type = 'DANA_TALANGAN'
         AND installments_json LIKE ?`
    )
    .bind(`%${prefix}%`)
    .all<{ installments_json: string | null }>();

  let maxSeq = 0;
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

  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

async function resolveTalanganCreditForCancel(
  db: D1Database,
  body: Record<string, unknown>
): Promise<{ creditId: string; error?: Response }> {
  const explicitId = String(
    body.credit_id ??
      body.flexible_credit_id ??
      body.creditId ??
      body.flexibleCreditId ??
      body.failedDebitId ??
      body.failed_debit_id ??
      ''
  ).trim();

  if (explicitId) {
    const row = await findFlexibleCreditById(db, explicitId);
    if (!row) {
      return {
        creditId: '',
        error: jsonResponse(
          { error: 'Siklus Gagal Debet (Dana Talangan) tidak ditemukan.' },
          404
        ),
      };
    }
    if (normalizeFlexibleCreditType(row.credit_type) !== 'DANA_TALANGAN') {
      return {
        creditId: '',
        error: jsonResponse(
          { error: 'Endpoint ini hanya mendukung pembatalan angsuran DANA_TALANGAN.' },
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
        {
          error:
            'credit_id, failedDebitId, atau member_id wajib diisi untuk pembatalan angsuran.',
        },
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
       WHERE member_id = ? AND credit_type = 'DANA_TALANGAN'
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
      error: jsonResponse(
        { error: 'Siklus Gagal Debet (Dana Talangan) anggota tidak ditemukan.' },
        404
      ),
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
 * Compatibility POST endpoint untuk pembayaran & pembatalan Angsuran ke-n
 * Gagal Debet (Dana Talangan) di atas Mesin 3 (`flexible_credits` `credit_type = 'DANA_TALANGAN'`).
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawAction = String(body.action ?? '').trim().toLowerCase();
  if (rawAction === 'cancel_installment') {
    const resolved = await resolveTalanganCreditForCancel(env.DB, body);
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

  const failedDebitId = String(
    body.failedDebitId ??
      body.failed_debit_id ??
      body.credit_id ??
      body.flexible_credit_id ??
      body.creditId ??
      body.flexibleCreditId ??
      ''
  ).trim();
  const memberIdParam = String(body.memberId ?? body.member_id ?? '').trim();

  if (!failedDebitId && !memberIdParam) {
    return jsonResponse(
      { error: 'Rekening Gagal Debet (failedDebitId atau memberId) tidak valid.' },
      400
    );
  }

  let currentRow: FlexibleCreditD1Row | null = null;
  if (failedDebitId) {
    currentRow = await findFlexibleCreditById(env.DB, failedDebitId);
  } else {
    currentRow = await findActiveFlexibleCredit(env.DB, memberIdParam, 'DANA_TALANGAN');
  }

  if (!currentRow) {
    return jsonResponse(
      { error: 'Data Gagal Debet (Dana Talangan) tidak ditemukan.' },
      404
    );
  }
  if (normalizeFlexibleCreditType(currentRow.credit_type) !== 'DANA_TALANGAN') {
    return jsonResponse(
      { error: 'Siklus piutang yang dipilih bukan berjenis DANA_TALANGAN.' },
      400
    );
  }

  const prevState = hydrateFlexibleCreditFromRow(currentRow);
  if (prevState.status !== 'ACTIVE' || prevState.remaining_balance <= 0) {
    return jsonResponse(
      { error: 'Rekening Gagal Debet ini sudah berstatus lunas.' },
      409
    );
  }

  let cleanAmount = toIntRupiah(body.amount ?? body.nominal, 0);
  if (
    (body.settle_full === true || body.settleFull === true) &&
    (body.amount === undefined || body.amount === null || body.amount === '')
  ) {
    cleanAmount = prevState.remaining_balance;
  }
  if (cleanAmount <= 0) {
    return jsonResponse(
      { error: 'Nominal pembayaran harus lebih besar dari Rp 0.' },
      400
    );
  }

  if (cleanAmount > prevState.remaining_balance) {
    return jsonResponse(
      {
        error: `Nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}) melebihi sisa hutang talangan (Rp ${prevState.remaining_balance.toLocaleString('id-ID')}).`,
      },
      400
    );
  }

  const cleanMethod =
    String(body.paymentMethod ?? body.payment_method ?? body.method ?? 'tunai').trim() ||
    'tunai';
  const cleanNotes = String(body.notes ?? '').trim();

  const rawAllocations = Array.isArray(body.periodAllocations)
    ? body.periodAllocations
    : Array.isArray(body.period_allocations)
    ? body.period_allocations
    : [];

  const normalizedAllocations: Array<{
    periodYear: number;
    periodMonth: number;
    transactionDate: string;
    amount: number;
  }> = [];

  if (rawAllocations.length > 0) {
    let allocSum = 0;
    for (const rawAlloc of rawAllocations) {
      const alloc = rawAlloc as Record<string, unknown>;
      const allocAmt = toIntRupiah(alloc?.amount, 0);
      if (allocAmt <= 0) {
        return jsonResponse(
          {
            error:
              'Nominal alokasi pembayaran per periode harus lebih besar dari Rp 0.',
          },
          400
        );
      }

      const py = Math.trunc(Number(alloc?.periodYear ?? alloc?.period_year));
      const pm = Math.trunc(Number(alloc?.periodMonth ?? alloc?.period_month));
      if (
        !Number.isInteger(py) ||
        py < 1900 ||
        py > 2100 ||
        !Number.isInteger(pm) ||
        pm < 1 ||
        pm > 12
      ) {
        return jsonResponse(
          {
            error:
              'Setiap alokasi periode wajib memiliki periodYear dan periodMonth yang valid.',
          },
          400
        );
      }

      allocSum += allocAmt;
      normalizedAllocations.push({
        periodYear: py,
        periodMonth: pm,
        transactionDate: getEffectivePeriodDateIso(py, pm),
        amount: allocAmt,
      });
    }

    if (allocSum !== cleanAmount) {
      return jsonResponse(
        {
          error: `Total alokasi periode (Rp ${allocSum.toLocaleString('id-ID')}) harus sama dengan nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}).`,
        },
        400
      );
    }
  } else {
    const eff = resolveEffectivePeriod({
      periodYear: body.periodYear ?? body.period_year,
      periodMonth: body.periodMonth ?? body.period_month,
      fallbackDate:
        body.transactionDate ??
        body.transaction_date ??
        body.paymentDate ??
        body.payment_date,
    });
    normalizedAllocations.push({
      periodYear: eff.periodYear,
      periodMonth: eff.periodMonth,
      transactionDate: eff.transactionDate,
      amount: cleanAmount,
    });
  }

  const recordCashFlow =
    !(
      body.recordCashFlow === false ||
      body.record_cash_flow === false ||
      body.recordCashIn === false ||
      body.record_cash_in === false ||
      body.audit === true ||
      body.audit_mode === true ||
      body.auditMode === true
    ) && !isShuCompensationMethod(cleanMethod);

  const baseTxDate =
    normalizedAllocations[0]?.transactionDate ?? getTodayJakartaIso();
  const rawReceipt = String(
    body.receiptNumber ?? body.receipt_number ?? body.ref ?? ''
  ).trim();
  const receiptNumber =
    rawReceipt || (await generateNextKwReceiptNumber(env.DB, baseTxDate));

  const nowIso = new Date().toISOString();
  const txDescription = cleanNotes || 'Pembayaran Angsuran Gagal Debet (Dana Talangan)';
  const memberLabel = formatMemberLabel(
    currentRow.member_nrp,
    currentRow.member_nama,
    currentRow.member_id
  );

  let workingState = prevState;
  const statements: D1PreparedStatement[] = [];
  const savedTxs: Array<{
    id: string;
    failed_debit_id: string;
    member_id: string;
    tx_type: 'payment';
    amount: number;
    balance_after: number;
    payment_method: string;
    receipt_number: string;
    installment_number: number;
    tx_date: string;
    transaction_date: string;
    period_year: number;
    period_month: number;
    description: string;
    created_by: string;
    created_at: string;
  }> = [];

  for (let i = 0; i < normalizedAllocations.length; i++) {
    const alloc = normalizedAllocations[i]!;
    const allocRef =
      normalizedAllocations.length === 1
        ? receiptNumber
        : `${receiptNumber}-A${i + 1}`;

    const applied = applyFlexibleCreditInstallment(workingState, {
      transactionDate: alloc.transactionDate,
      amount: alloc.amount,
      method: cleanMethod,
      ref: allocRef,
      notes: txDescription,
    });
    workingState = applied.nextState;

    if (recordCashFlow) {
      statements.push(
        buildInsertUnitFlexibleCreditCashFlowStmt(env.DB, {
          direction: 'in',
          amount: alloc.amount,
          category: 'PELUNASAN_GAGAL_DEBET',
          referenceId: allocRef,
          description: `Pelunasan Gagal Debet (Dana Talangan) ke-${applied.installmentNumber} (${allocRef}) — ${memberLabel} (Sisa: Rp ${workingState.remaining_balance.toLocaleString('id-ID')})`,
          transactionDate: alloc.transactionDate,
          createdBy: data.user.id,
          nowIso,
        })
      );
    }

    savedTxs.push({
      id: `fc-inst-${currentRow.id}-${applied.installmentNumber}`,
      failed_debit_id: currentRow.id,
      member_id: currentRow.member_id,
      tx_type: 'payment',
      amount: alloc.amount,
      balance_after: workingState.remaining_balance,
      payment_method: cleanMethod,
      receipt_number: allocRef,
      installment_number: applied.installmentNumber,
      tx_date: alloc.transactionDate,
      transaction_date: alloc.transactionDate,
      period_year: alloc.periodYear,
      period_month: alloc.periodMonth,
      description: txDescription,
      created_by: data.user.id,
      created_at: nowIso,
    });
  }

  statements.unshift(
    buildUpdateFlexibleCreditEngineStmt(
      env.DB,
      currentRow.updated_at ?? null,
      workingState,
      nowIso
    )
  );

  const minTxDate = pickEarliestDate(
    ...normalizedAllocations.map((a) => a.transactionDate)
  );
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }
  statements.push(buildBumpFlexibleCreditsSyncStmt(env.DB));

  const results =
    statements.length <= 40
      ? await env.DB.batch(statements)
      : await executeChunkedBatch(env.DB, statements, 40);

  if (Number(results[0]?.meta?.changes ?? 0) !== 1) {
    return jsonResponse(
      { error: 'Konflik pelunasan: status atau saldo Gagal Debet telah berubah.' },
      409
    );
  }

  const todayIso = getTodayJakartaIso();
  const serialized = serializeFlexibleCreditResponse(workingState, {
    member_nrp: currentRow.member_nrp,
    member_nama: currentRow.member_nama,
    member_satker: currentRow.member_satker,
    member_tanggal_lahir: currentRow.member_tanggal_lahir,
    updated_at: nowIso,
    asOfDate: todayIso,
  });

  const allTransactions: Array<Record<string, unknown>> = [
    ...serialized.additions.map((add: FlexibleCreditAdditionEntry, idx: number) => {
      const ym = extractYearMonthFromDate(add.date);
      return {
        id: `fc-add-${serialized.id}-${add.seq ?? idx + 1}`,
        failed_debit_id: serialized.id,
        member_id: serialized.member_id,
        tx_type: idx === 0 ? 'disbursement' : 'topup',
        amount: add.amount,
        balance_after: add.new_rem ?? add.amount,
        payment_method: null,
        receipt_number: add.ref ?? null,
        tx_date: add.date,
        transaction_date: add.date,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        description: add.notes || 'Gagal Debet (Dana Talangan)',
        created_by: null,
        created_at: currentRow.created_at ?? add.date,
      };
    }),
    ...serialized.installments.map((inst: FlexibleCreditInstallmentEntry) => {
      const ym = extractYearMonthFromDate(inst.date);
      return {
        id: `fc-inst-${serialized.id}-${inst.installment_number}`,
        failed_debit_id: serialized.id,
        member_id: serialized.member_id,
        tx_type: 'payment',
        amount: inst.amount,
        balance_after: inst.balance_after,
        payment_method: inst.method ?? null,
        receipt_number: inst.ref ?? null,
        installment_number: inst.installment_number,
        tx_date: inst.date,
        transaction_date: inst.date,
        period_year: ym?.year ?? null,
        period_month: ym?.month ?? null,
        description:
          inst.notes ||
          `Angsuran ke-${inst.installment_number} Gagal Debet (Dana Talangan)`,
        created_by: null,
        created_at: nowIso,
      };
    }),
  ];

  const memberObj = currentRow.member_id
    ? {
        id: currentRow.member_id,
        nrp: String(currentRow.member_nrp || ''),
        nama: String(currentRow.member_nama || ''),
        satker: currentRow.member_satker ?? null,
        tanggal_lahir: currentRow.member_tanggal_lahir ?? null,
      }
    : null;

  const openYm = extractYearMonthFromDate(serialized.opened_date);
  const latestAdd = serialized.additions[serialized.additions.length - 1];
  const lastSavedTx = savedTxs[savedTxs.length - 1];
  const record = {
    id: serialized.id,
    member_id: serialized.member_id,
    credit_type: serialized.credit_type,
    total_principal: serialized.total_principal_accumulated,
    total_principal_accumulated: serialized.total_principal_accumulated,
    total_paid: serialized.total_paid,
    remaining_balance: serialized.remaining_balance,
    status: serialized.status === 'PAID' ? 'paid_off' : 'active',
    engine_status: serialized.status,
    opened_date: serialized.opened_date,
    last_addition_date: serialized.last_addition_date,
    due_date: serialized.due_date,
    is_overdue: serialized.is_overdue,
    addition_count: serialized.addition_count,
    installment_count: serialized.installment_count,
    closed_at: serialized.closed_at,
    additions: serialized.additions,
    installments: serialized.installments,
    notes: latestAdd?.notes ?? null,
    transaction_date: serialized.opened_date,
    period_year: openYm?.year ?? null,
    period_month: openYm?.month ?? null,
    created_by: null,
    created_at: currentRow.created_at ?? serialized.opened_date,
    updated_at: nowIso,
    anggota: memberObj,
    transactions: allTransactions,
    latest_transaction: lastSavedTx,
    transaction_count: allTransactions.length,
  };

  return jsonResponse({
    record,
    transaction: lastSavedTx,
    transactions: savedTxs,
    receiptNumber,
    installmentNumber: lastSavedTx?.installment_number ?? serialized.installment_count,
    isPaidOff: serialized.status === 'PAID',
    cashFlowRecorded: recordCashFlow,
    flexible_credit: serialized,
  });
};
