import {
  addFlexibleCreditAmount,
  applyFlexibleCreditInstallment,
  createFlexibleCreditCycle,
  isFlexibleCreditOverdue,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditEngineState,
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
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildInsertFlexibleCreditStmt,
  buildInsertUnitFlexibleCreditCashFlowStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  FlexibleCreditHttpError,
  hydrateFlexibleCreditFromRow,
  prepareUpsertFlexibleCreditBatchCashFlowStmt,
  serializeFlexibleCreditResponse,
  verifyOverdueAdminOverride,
  type FlexibleCreditD1Row,
  type SerializedFlexibleCreditResponse,
} from '../../lib/flexibleCreditEngineD1';
import type { AppPagesFunction } from '../../lib/types';

type FailedDebitStatus = 'active' | 'paid_off';
type FailedDebitTxType = 'disbursement' | 'topup' | 'note_adjustment' | 'payment';

interface FailedDebitMemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir: string | null;
}

const TX_TYPE_SORT_PRIORITY: Record<FailedDebitTxType, number> = {
  disbursement: 0,
  topup: 1,
  note_adjustment: 2,
  payment: 3,
};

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

function formatMemberLabel(
  member?: Pick<FailedDebitMemberRow, 'nrp' | 'nama'> | null,
  fallbackMemberId?: string
): string {
  if (member) {
    const nrp = String(member.nrp || '').trim();
    const nama = String(member.nama || '').trim();
    if (nrp && nama) return `${nrp} - ${nama}`;
    if (nama) return nama;
    if (nrp) return nrp;
  }
  return fallbackMemberId ? `Anggota (${fallbackMemberId.slice(0, 8)})` : 'Anggota';
}

function makeTalanganRef(txDate: string): string {
  const ymdCompact = txDate.replace(/-/g, '').slice(2);
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `TAL-${ymdCompact}-${rand}`;
}

function mapSerializedCycleToLegacy(
  serialized: SerializedFlexibleCreditResponse,
  rawRow?: Pick<FlexibleCreditD1Row, 'created_at' | 'updated_at'> | null
) {
  const transactions: Array<{
    id: string;
    failed_debit_id: string;
    member_id: string;
    tx_type: FailedDebitTxType;
    amount: number;
    balance_after: number;
    payment_method: string | null;
    receipt_number: string | null;
    installment_number?: number;
    due_date?: string;
    overdue_override?: boolean;
    prev_due?: string | null;
    new_due?: string | null;
    approved_by?: string | null;
    reason?: string | null;
    tx_date: string;
    transaction_date: string;
    period_year: number | null;
    period_month: number | null;
    description: string;
    created_by: string | null;
    created_at: string;
  }> = [];

  serialized.additions.forEach((add: FlexibleCreditAdditionEntry, idx: number) => {
    const seq = add.seq ?? idx + 1;
    const ym = extractYearMonthFromDate(add.date);
    const txType: FailedDebitTxType = idx === 0 ? 'disbursement' : 'topup';
    transactions.push({
      id: `fc-add-${serialized.id}-${seq}`,
      failed_debit_id: serialized.id,
      member_id: serialized.member_id,
      tx_type: txType,
      amount: add.amount,
      balance_after: add.new_rem ?? add.amount,
      payment_method: null,
      receipt_number: add.ref ?? null,
      due_date: add.due_date,
      overdue_override: add.overdue_override ?? false,
      prev_due: add.prev_due ?? null,
      new_due: add.new_due ?? null,
      approved_by: add.approved_by ?? null,
      reason: add.reason ?? null,
      tx_date: add.date,
      transaction_date: add.date,
      period_year: ym?.year ?? null,
      period_month: ym?.month ?? null,
      description: add.notes || 'Gagal Debet (Dana Talangan)',
      created_by: null,
      created_at: rawRow?.created_at ?? add.date,
    });
  });

  serialized.installments.forEach((inst: FlexibleCreditInstallmentEntry) => {
    const ym = extractYearMonthFromDate(inst.date);
    transactions.push({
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
      created_at: rawRow?.updated_at ?? inst.date,
    });
  });

  transactions.sort((a, b) => {
    const dateCmp = a.transaction_date.localeCompare(b.transaction_date);
    if (dateCmp !== 0) return dateCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    if (prioA !== prioB) return prioA - prioB;
    if (a.tx_type === 'payment' && b.tx_type === 'payment') {
      return (a.installment_number ?? 0) - (b.installment_number ?? 0);
    }
    return a.id.localeCompare(b.id);
  });

  const openYm = extractYearMonthFromDate(serialized.opened_date);
  const latestAddition = serialized.additions[serialized.additions.length - 1];
  const member: FailedDebitMemberRow | null = serialized.member_id
    ? {
        id: serialized.member_id,
        nrp: String(serialized.member_nrp || ''),
        nama: String(serialized.member_nama || ''),
        satker: serialized.member_satker ?? null,
        tanggal_lahir: serialized.member_tanggal_lahir ?? null,
      }
    : null;

  const record = {
    id: serialized.id,
    member_id: serialized.member_id,
    credit_type: serialized.credit_type,
    total_principal: serialized.total_principal_accumulated,
    total_principal_accumulated: serialized.total_principal_accumulated,
    total_paid: serialized.total_paid,
    remaining_balance: serialized.remaining_balance,
    status: (serialized.status === 'PAID' ? 'paid_off' : 'active') as FailedDebitStatus,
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
    monthly_summary: serialized.monthly_summary,
    yearly_summary: serialized.yearly_summary,
    notes: latestAddition?.notes ?? null,
    transaction_date: serialized.opened_date,
    period_year: openYm?.year ?? null,
    period_month: openYm?.month ?? null,
    created_by: null,
    created_at: String(rawRow?.created_at || serialized.opened_date),
    updated_at: String(serialized.updated_at || rawRow?.updated_at || serialized.opened_date),
    anggota: member,
    transactions,
    latest_transaction:
      transactions.length > 0 ? transactions[transactions.length - 1] : null,
    transaction_count: transactions.length,
  };

  return { record, transactions };
}

/**
 * Compatibility GET endpoint untuk Gagal Debet (Dana Talangan) di atas Mesin 3
 * (`flexible_credits` `credit_type = 'DANA_TALANGAN'`).
 */
export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get('status') || 'all').trim().toLowerCase();
  if (
    rawStatus !== 'all' &&
    rawStatus !== 'active' &&
    rawStatus !== 'paid_off' &&
    rawStatus !== 'paid'
  ) {
    return jsonResponse(
      { error: 'Parameter status harus bernilai "active", "paid_off", atau "all".' },
      400
    );
  }

  const failedDebitIdParam = (
    url.searchParams.get('failed_debit_id') ||
    url.searchParams.get('credit_id') ||
    ''
  ).trim();
  const memberIdParam = (url.searchParams.get('member_id') || '').trim();
  const rawSearch = (url.searchParams.get('search') || '').trim().toLowerCase();

  const whereClauses: string[] = ["fc.credit_type = 'DANA_TALANGAN'"];
  const params: unknown[] = [];

  if (rawStatus === 'active') {
    whereClauses.push("fc.status = 'ACTIVE'");
  } else if (rawStatus === 'paid_off' || rawStatus === 'paid') {
    whereClauses.push("fc.status = 'PAID'");
  }
  if (failedDebitIdParam) {
    whereClauses.push('fc.id = ?');
    params.push(failedDebitIdParam);
  }
  if (memberIdParam) {
    whereClauses.push('fc.member_id = ?');
    params.push(memberIdParam);
  }
  if (rawSearch) {
    const like = `%${rawSearch}%`;
    whereClauses.push(
      `(LOWER(COALESCE(a.nrp, '')) LIKE ?
        OR LOWER(COALESCE(a.nama, '')) LIKE ?
        OR LOWER(COALESCE(a.satker, '')) LIKE ?
        OR LOWER(fc.id) LIKE ?)`
    );
    params.push(like, like, like, like);
  }

  const res = await env.DB.prepare(
    `SELECT fc.*,
            a.nrp AS member_nrp,
            a.nama AS member_nama,
            a.satker AS member_satker,
            a.tanggal_lahir AS member_tanggal_lahir
     FROM flexible_credits fc
     JOIN anggota a ON a.id = fc.member_id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY CASE WHEN fc.status = 'ACTIVE' THEN 0 ELSE 1 END,
              fc.due_date ASC,
              fc.updated_at DESC,
              fc.id ASC`
  )
    .bind(...params)
    .all<FlexibleCreditD1Row>();

  const todayIso = getTodayJakartaIso();
  const records: Array<ReturnType<typeof mapSerializedCycleToLegacy>['record']> = [];
  const allNormalizedTxs: Array<
    ReturnType<typeof mapSerializedCycleToLegacy>['transactions'][number]
  > = [];

  let totalActiveBalance = 0;
  let activeMemberCount = 0;
  let totalPaidAmount = 0;
  let paidOffCount = 0;

  for (const row of res.results ?? []) {
    const serialized = serializeFlexibleCreditResponse(row, { asOfDate: todayIso });
    const mapped = mapSerializedCycleToLegacy(serialized, row);
    records.push(mapped.record);
    allNormalizedTxs.push(...mapped.transactions);

    totalPaidAmount += mapped.record.total_paid;
    if (mapped.record.status === 'active') {
      activeMemberCount += 1;
      totalActiveBalance += mapped.record.remaining_balance;
    } else {
      paidOffCount += 1;
    }
  }

  allNormalizedTxs.sort((a, b) => {
    const dateCmp = a.transaction_date.localeCompare(b.transaction_date);
    if (dateCmp !== 0) return dateCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    if (prioA !== prioB) return prioA - prioB;
    return a.id.localeCompare(b.id);
  });

  const history = failedDebitIdParam
    ? records.find((r) => r.id === failedDebitIdParam)?.transactions ?? []
    : [];

  return jsonResponse({
    records,
    transactions: allNormalizedTxs,
    history,
    summary: {
      totalActiveBalance,
      activeMemberCount,
      totalPaidAmount,
      paidOffCount,
    },
  });
};

/**
 * Compatibility POST endpoint untuk Gagal Debet (`DANA_TALANGAN` pada `flexible_credits`):
 * - `action='record'` (default): tambah/akumulasi DANA_TALANGAN dengan manual `due_date` & `verifyOverdueAdminOverride`.
 * - `action='batch_import'`: impor batch DANA_TALANGAN dengan preload 1 batch query, konsolidasi cash_flow, & bump 1x.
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

  const action =
    typeof body.action === 'string' && body.action.trim()
      ? body.action.trim().toLowerCase()
      : 'record';

  // ---------------------------------------------------------------------------
  // MODE A: BATCH IMPORT DANA_TALANGAN -> Mesin 3 (cloudflare-d1-bulk-import)
  // ---------------------------------------------------------------------------
  if (action === 'batch_import') {
    if (data.user.role !== 'admin') {
      return jsonResponse(
        { error: 'Forbidden: Hanya Admin yang dapat mengimpor data Gagal Debet.' },
        403
      );
    }

    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      return jsonResponse(
        { error: 'Data rows impor Gagal Debet wajib diisi.' },
        400
      );
    }

    const importMode =
      body.importMode === 'append' || body.import_mode === 'append'
        ? 'append'
        : 'overwrite';
    const defaultPeriodYear = body.periodYear ?? body.period_year ?? null;
    const defaultPeriodMonth = body.periodMonth ?? body.period_month ?? null;
    const defaultTransactionDate = body.transactionDate ?? body.transaction_date ?? null;
    const defaultDueDate = body.due_date ?? body.dueDate ?? null;

    if (
      defaultDueDate !== null &&
      defaultDueDate !== undefined &&
      defaultDueDate !== '' &&
      !isValidYmd(defaultDueDate)
    ) {
      return jsonResponse(
        {
          error:
            'Format batch due_date tidak valid. Gunakan format YYYY-MM-DD.',
          code: 'DUE_DATE_REQUIRED',
        },
        400
      );
    }

    const recordCashFlow = !(
      body.recordCashFlow === false ||
      body.record_cash_flow === false ||
      body.recordCashOut === false ||
      body.record_cash_out === false
    );

    // Preload anggota & existing DANA_TALANGAN rows dalam 1 env.DB.batch()
    const [membersRes, existingTalanganRes] = await env.DB.batch([
      env.DB.prepare(
        'SELECT id, nrp, nama, satker, tanggal_lahir FROM anggota'
      ),
      env.DB.prepare(
        `SELECT fc.*,
                a.nrp AS member_nrp,
                a.nama AS member_nama,
                a.satker AS member_satker,
                a.tanggal_lahir AS member_tanggal_lahir
         FROM flexible_credits fc
         LEFT JOIN anggota a ON a.id = fc.member_id
         WHERE fc.credit_type = 'DANA_TALANGAN'`
      ),
    ]);

    const memberById = new Map<string, FailedDebitMemberRow>();
    const memberByNrp = new Map<string, FailedDebitMemberRow>();
    for (const m of (membersRes?.results ?? []) as FailedDebitMemberRow[]) {
      memberById.set(m.id, m);
      if (m.nrp) memberByNrp.set(m.nrp.trim().toUpperCase(), m);
    }

    const existingRowsByMember = new Map<string, FlexibleCreditD1Row[]>();
    const activeRowByMember = new Map<string, FlexibleCreditD1Row>();
    for (const fc of (existingTalanganRes?.results ?? []) as FlexibleCreditD1Row[]) {
      const list = existingRowsByMember.get(fc.member_id) ?? [];
      list.push(fc);
      existingRowsByMember.set(fc.member_id, list);
      if (fc.status === 'ACTIVE') {
        activeRowByMember.set(fc.member_id, fc);
      }
    }

    const nowIso = new Date().toISOString();
    const ymdTag = getTodayJakartaIso().replace(/-/g, '').slice(2);
    const batchRand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
    const batchOutRef = `TAL-BATCH-${ymdTag}-${batchRand}`;
    const batchInRef = `ANG-TAL-BATCH-${ymdTag}-${batchRand}`;

    // Pass 1: cek terlebih dahulu apakah ada target row append yang overdue (butuh Admin override)
    let verifiedBatchOverdueOverride: { approvedBy: string; reason: string } | undefined;
    if (importMode === 'append') {
      for (const rawItem of body.rows as unknown[]) {
        const rawRow = (rawItem ?? {}) as Record<string, unknown>;
        const rawMemberId = String(rawRow.memberId ?? rawRow.member_id ?? '').trim();
        const rawNrp = String(rawRow.nrp ?? '').trim().toUpperCase();
        const member =
          (rawMemberId ? memberById.get(rawMemberId) : undefined) ??
          (rawNrp ? memberByNrp.get(rawNrp) : undefined);
        if (!member) continue;

        const existingActive = activeRowByMember.get(member.id);
        if (!existingActive) continue;

        const totalTalangan = Math.max(
          0,
          toIntRupiah(rawRow.totalTalangan ?? rawRow.total_principal ?? rawRow.amount, 0)
        );
        if (totalTalangan <= 0) continue;

        const disbursementPeriod = resolveEffectivePeriod({
          periodYear: rawRow.periodYear ?? rawRow.period_year ?? defaultPeriodYear,
          periodMonth: rawRow.periodMonth ?? rawRow.period_month ?? defaultPeriodMonth,
          fallbackDate:
            rawRow.transactionDate ?? rawRow.transaction_date ?? defaultTransactionDate,
        });

        const prevState = hydrateFlexibleCreditFromRow(existingActive);
        if (isFlexibleCreditOverdue(prevState, disbursementPeriod.transactionDate)) {
          try {
            const verified = await verifyOverdueAdminOverride(env.DB, data.user, body, {
              creditType: 'DANA_TALANGAN',
              remainingBalance: prevState.remaining_balance,
              dueDate: prevState.due_date,
            });
            verifiedBatchOverdueOverride = {
              approvedBy: verified.approvedBy,
              reason: verified.reason,
            };
            break;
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
      }
    }

    const clearedMemberIds = new Set<string>();
    const preStatements: D1PreparedStatement[] = [];
    const workingStateById = new Map<string, FlexibleCreditEngineState>();
    const originalUpdatedAtById = new Map<string, string | null>();
    const insertedCycleIds = new Set<string>();
    const activeCycleIdByMember = new Map<string, string>();
    for (const [mId, row] of activeRowByMember.entries()) {
      activeCycleIdByMember.set(mId, row.id);
      originalUpdatedAtById.set(row.id, row.updated_at ?? null);
    }

    const errors: Array<{
      rowNumber: number;
      nrp: string;
      nama: string;
      reason: string;
    }> = [];
    let clearedExistingRecords = false;
    let minBatchDate: string | null = null;
    let maxOutDate: string | null = null;
    let maxInDate: string | null = null;
    let totalDisbursedOut = 0;
    let totalPaidIn = 0;
    let successCount = 0;
    let failedCount = 0;

    for (let i = 0; i < body.rows.length; i++) {
      const rawRow = body.rows[i] as Record<string, unknown>;
      const rowNumber = toIntRupiah(rawRow?.rowNumber, i + 1);
      const rawNrp = String(rawRow?.nrp ?? '').trim();
      const rawNama = String(rawRow?.nama ?? '').trim();
      const rawMemberId = String(rawRow?.memberId ?? rawRow?.member_id ?? '').trim();

      const member =
        (rawMemberId ? memberById.get(rawMemberId) : undefined) ??
        (rawNrp ? memberByNrp.get(rawNrp.toUpperCase()) : undefined);

      if (!member) {
        failedCount += 1;
        errors.push({
          rowNumber,
          nrp: rawNrp || '-',
          nama: rawNama || 'Anggota',
          reason: 'Anggota tidak ditemukan di database D1.',
        });
        continue;
      }

      const nrp = rawNrp || member.nrp;
      const nama = rawNama || member.nama;

      const rawDue = rawRow?.due_date ?? rawRow?.dueDate ?? defaultDueDate;
      if (!isValidYmd(rawDue)) {
        failedCount += 1;
        errors.push({
          rowNumber,
          nrp,
          nama,
          reason: 'Batas waktu pelunasan (due_date) wajib berformat YYYY-MM-DD.',
        });
        continue;
      }
      const dueDate = String(rawDue).trim();

      const totalTalangan = Math.max(
        0,
        toIntRupiah(rawRow?.totalTalangan ?? rawRow?.total_principal ?? rawRow?.amount, 0)
      );
      const sudahDibayar = Math.max(
        0,
        toIntRupiah(rawRow?.sudahDibayar ?? rawRow?.total_paid, 0)
      );

      if (totalTalangan <= 0 && sudahDibayar <= 0) {
        failedCount += 1;
        errors.push({
          rowNumber,
          nrp,
          nama,
          reason: 'Nominal talangan atau pembayaran harus lebih besar dari Rp 0.',
        });
        continue;
      }

      const catatan =
        String(rawRow?.catatan ?? rawRow?.notes ?? '').trim() ||
        'Import Data Gagal Debet (Dana Talangan)';

      const disbursementPeriod = resolveEffectivePeriod({
        periodYear: rawRow?.periodYear ?? rawRow?.period_year ?? defaultPeriodYear,
        periodMonth: rawRow?.periodMonth ?? rawRow?.period_month ?? defaultPeriodMonth,
        fallbackDate:
          rawRow?.transactionDate ?? rawRow?.transaction_date ?? defaultTransactionDate,
      });

      const paymentPeriod = resolveEffectivePeriod({
        periodYear:
          rawRow?.paymentPeriodYear ??
          rawRow?.payment_period_year ??
          (rawRow?.paymentTransactionDate ? null : disbursementPeriod.periodYear),
        periodMonth:
          rawRow?.paymentPeriodMonth ??
          rawRow?.payment_period_month ??
          (rawRow?.paymentTransactionDate ? null : disbursementPeriod.periodMonth),
        fallbackDate:
          rawRow?.paymentTransactionDate ??
          rawRow?.payment_transaction_date ??
          disbursementPeriod.transactionDate,
      });

      if (importMode === 'overwrite' && !clearedMemberIds.has(member.id)) {
        const oldRows = existingRowsByMember.get(member.id) ?? [];
        if (oldRows.length > 0) {
          clearedExistingRecords = true;
          const refSet = new Set<string>();
          for (const oldRow of oldRows) {
            refSet.add(oldRow.id);
            const oldState = hydrateFlexibleCreditFromRow(oldRow);
            for (const add of oldState.additions) {
              if (add.ref) refSet.add(add.ref);
            }
            for (const inst of oldState.installments) {
              if (inst.ref) refSet.add(inst.ref);
            }
            workingStateById.delete(oldRow.id);
          }
          const refs = Array.from(refSet);
          for (let r = 0; r < refs.length; r += 40) {
            const slice = refs.slice(r, r + 40);
            const placeholders = slice.map(() => '?').join(', ');
            preStatements.push(
              env.DB.prepare(
                `DELETE FROM cash_flow
                 WHERE reference_id IN (${placeholders})
                   AND category IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')`
              ).bind(...slice)
            );
          }
          preStatements.push(
            env.DB.prepare(
              "DELETE FROM flexible_credits WHERE member_id = ? AND credit_type = 'DANA_TALANGAN'"
            ).bind(member.id)
          );
        }
        clearedMemberIds.add(member.id);
        activeRowByMember.delete(member.id);
        activeCycleIdByMember.delete(member.id);
      }

      const activeId = activeCycleIdByMember.get(member.id);
      let workingState: FlexibleCreditEngineState | undefined = activeId
        ? workingStateById.get(activeId) ??
          (activeRowByMember.has(member.id)
            ? hydrateFlexibleCreditFromRow(activeRowByMember.get(member.id)!)
            : undefined)
        : undefined;

      if (!workingState) {
        if (totalTalangan <= 0) {
          failedCount += 1;
          errors.push({
            rowNumber,
            nrp,
            nama,
            reason:
              'Nominal talangan baru harus > 0 karena anggota belum memiliki siklus DANA_TALANGAN aktif.',
          });
          continue;
        }
        const newId = crypto.randomUUID();
        workingState = createFlexibleCreditCycle({
          id: newId,
          member_id: member.id,
          credit_type: 'DANA_TALANGAN',
          opened_date: disbursementPeriod.transactionDate,
          due_date: dueDate,
          initial_amount: totalTalangan,
          ref: recordCashFlow ? batchOutRef : undefined,
          notes: catatan,
        });
        insertedCycleIds.add(newId);
        totalDisbursedOut += totalTalangan;
        minBatchDate = pickEarliestDate(minBatchDate, disbursementPeriod.transactionDate);
        if (!maxOutDate || disbursementPeriod.transactionDate > maxOutDate) {
          maxOutDate = disbursementPeriod.transactionDate;
        }
      } else if (totalTalangan > 0) {
        const isOverdue = isFlexibleCreditOverdue(
          workingState,
          disbursementPeriod.transactionDate
        );
        if (isOverdue && !verifiedBatchOverdueOverride) {
          try {
            const verified = await verifyOverdueAdminOverride(env.DB, data.user, body, {
              creditType: 'DANA_TALANGAN',
              remainingBalance: workingState.remaining_balance,
              dueDate: workingState.due_date,
            });
            verifiedBatchOverdueOverride = {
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

        workingState = addFlexibleCreditAmount(workingState, {
          transactionDate: disbursementPeriod.transactionDate,
          amount: totalTalangan,
          dueDate,
          ref: recordCashFlow ? batchOutRef : undefined,
          notes: catatan,
          overdueOverride: isOverdue ? verifiedBatchOverdueOverride : undefined,
        });
        totalDisbursedOut += totalTalangan;
        minBatchDate = pickEarliestDate(minBatchDate, disbursementPeriod.transactionDate);
        if (!maxOutDate || disbursementPeriod.transactionDate > maxOutDate) {
          maxOutDate = disbursementPeriod.transactionDate;
        }
      }

      if (sudahDibayar > 0) {
        const cappedPaid = Math.min(sudahDibayar, workingState.remaining_balance);
        if (cappedPaid > 0) {
          workingState = applyFlexibleCreditInstallment(workingState, {
            transactionDate: paymentPeriod.transactionDate,
            amount: cappedPaid,
            method: 'import',
            ref: recordCashFlow ? batchInRef : undefined,
            notes: 'Pembayaran Terakumulasi (Import)',
          }).nextState;
          totalPaidIn += cappedPaid;
          minBatchDate = pickEarliestDate(minBatchDate, paymentPeriod.transactionDate);
          if (!maxInDate || paymentPeriod.transactionDate > maxInDate) {
            maxInDate = paymentPeriod.transactionDate;
          }
        }
      }

      workingStateById.set(workingState.id, workingState);
      if (workingState.status === 'ACTIVE') {
        activeCycleIdByMember.set(member.id, workingState.id);
      } else {
        activeCycleIdByMember.delete(member.id);
        activeRowByMember.delete(member.id);
      }
      successCount += 1;
    }

    const statements: D1PreparedStatement[] = [...preStatements];

    for (const [cycleId, nextState] of workingStateById.entries()) {
      if (insertedCycleIds.has(cycleId)) {
        statements.push(buildInsertFlexibleCreditStmt(env.DB, nextState, nowIso));
      } else {
        statements.push(
          buildUpdateFlexibleCreditEngineStmt(
            env.DB,
            originalUpdatedAtById.get(cycleId) ?? null,
            nextState,
            nowIso
          )
        );
      }
    }

    if (recordCashFlow && totalDisbursedOut > 0) {
      const outTxDate = maxOutDate || getTodayJakartaIso();
      const buildOutDesc = (amt: number) =>
        `Dana Talangan Gagal Debet (Import Batch [${batchOutRef}]) — Rp ${Math.round(amt).toLocaleString('id-ID')}`;
      const outCf = await prepareUpsertFlexibleCreditBatchCashFlowStmt(env.DB, {
        creditType: 'DANA_TALANGAN',
        direction: 'out',
        referenceId: batchOutRef,
        amount: totalDisbursedOut,
        category: 'TALANGAN_GAGAL_DEBET',
        description: buildOutDesc(totalDisbursedOut),
        transactionDate: outTxDate,
        createdBy: data.user.id,
        nowIso,
        mergeDescription: (_prevDesc, nextAmt) => buildOutDesc(nextAmt),
      });
      if (outCf.stmt) {
        statements.push(outCf.stmt);
      }
    }

    if (recordCashFlow && totalPaidIn > 0) {
      const inTxDate = maxInDate || getTodayJakartaIso();
      const buildInDesc = (amt: number) =>
        `Pelunasan Gagal Debet (Import Batch [${batchInRef}]) — Rp ${Math.round(amt).toLocaleString('id-ID')}`;
      const inCf = await prepareUpsertFlexibleCreditBatchCashFlowStmt(env.DB, {
        creditType: 'DANA_TALANGAN',
        direction: 'in',
        referenceId: batchInRef,
        amount: totalPaidIn,
        category: 'PELUNASAN_GAGAL_DEBET',
        description: buildInDesc(totalPaidIn),
        transactionDate: inTxDate,
        createdBy: data.user.id,
        nowIso,
        mergeDescription: (_prevDesc, nextAmt) => buildInDesc(nextAmt),
      });
      if (inCf.stmt) {
        statements.push(inCf.stmt);
      }
    }

    if (statements.length > 0) {
      if (clearedExistingRecords) {
        statements.push(buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso));
      } else {
        const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minBatchDate, nowIso);
        if (dirtyStmt) {
          statements.push(dirtyStmt);
        }
      }
      statements.push(buildBumpFlexibleCreditsSyncStmt(env.DB));
      await executeChunkedBatch(env.DB, statements, 50);
    }

    return jsonResponse({
      successCount,
      failedCount,
      errors,
      batchOutRef: totalDisbursedOut > 0 ? batchOutRef : null,
      batchInRef: totalPaidIn > 0 ? batchInRef : null,
    });
  }

  // ---------------------------------------------------------------------------
  // MODE B: CREATE NEW DANA_TALANGAN / ACCUMULATE TOPUP / NOTE ADJUSTMENT
  // ---------------------------------------------------------------------------
  const memberId = String(body.memberId ?? body.member_id ?? '').trim();
  if (!memberId) {
    return jsonResponse({ error: 'Anggota wajib dipilih terlebih dahulu.' }, 400);
  }

  const cleanDesc = String(body.description ?? body.notes ?? '').trim();
  if (!cleanDesc) {
    return jsonResponse(
      { error: 'Keterangan / catatan gagal debet wajib diisi.' },
      400
    );
  }

  const rawNum = Number(body.amount ?? body.nominal);
  if (!Number.isFinite(rawNum) || rawNum < 0) {
    return jsonResponse(
      { error: 'Nominal talangan gagal debet tidak boleh negatif.' },
      400
    );
  }
  const cleanAmount = toIntRupiah(rawNum, 0);

  const effectivePeriod = resolveEffectivePeriod({
    periodYear: body.periodYear ?? body.period_year,
    periodMonth: body.periodMonth ?? body.period_month,
    fallbackDate:
      body.transactionDate ?? body.transaction_date ?? body.txDate ?? body.tx_date,
  });

  const [memberRow, existingActive] = await Promise.all([
    env.DB.prepare(
      'SELECT id, nrp, nama, satker, tanggal_lahir FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<FailedDebitMemberRow>(),
    findActiveFlexibleCredit(env.DB, memberId, 'DANA_TALANGAN'),
  ]);

  if (!memberRow) {
    return jsonResponse({ error: 'Data anggota tidak ditemukan.' }, 404);
  }

  const memberLabel = formatMemberLabel(memberRow, memberId);
  const nowIso = new Date().toISOString();
  const rawDueDate = body.due_date ?? body.dueDate;

  // Kasus amount === 0 (note_adjustment): hanya diizinkan bila siklus ACTIVE sudah ada
  if (cleanAmount === 0) {
    if (!existingActive) {
      return jsonResponse(
        { error: 'Nominal talangan baru harus lebih besar dari Rp 0.' },
        400
      );
    }

    const prevState = hydrateFlexibleCreditFromRow(existingActive);
    const updatedAdditions = prevState.additions.map((entry, idx) =>
      idx === prevState.additions.length - 1
        ? {
            ...entry,
            notes: cleanDesc,
          }
        : entry
    );
    const nextDue = isValidYmd(rawDueDate) ? String(rawDueDate).trim() : prevState.due_date;
    const nextState: FlexibleCreditEngineState = {
      ...prevState,
      due_date: nextDue,
      additions: updatedAdditions,
    };

    await env.DB.batch([
      buildUpdateFlexibleCreditEngineStmt(
        env.DB,
        existingActive.updated_at ?? null,
        nextState,
        nowIso
      ),
      buildBumpFlexibleCreditsSyncStmt(env.DB),
    ]);

    const serialized = serializeFlexibleCreditResponse(nextState, {
      member_nrp: memberRow.nrp,
      member_nama: memberRow.nama,
      member_satker: memberRow.satker,
      member_tanggal_lahir: memberRow.tanggal_lahir,
      updated_at: nowIso,
      asOfDate: getTodayJakartaIso(),
    });
    const mapped = mapSerializedCycleToLegacy(serialized, {
      created_at: existingActive.created_at ?? nowIso,
      updated_at: nowIso,
    });

    const noteTx = {
      id: `fc-note-${existingActive.id}-${Date.now()}`,
      failed_debit_id: existingActive.id,
      member_id: memberId,
      tx_type: 'note_adjustment' as const,
      amount: 0,
      balance_after: nextState.remaining_balance,
      payment_method: null,
      receipt_number: null,
      tx_date: effectivePeriod.transactionDate,
      transaction_date: effectivePeriod.transactionDate,
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      description: cleanDesc,
      created_by: data.user.id,
      created_at: nowIso,
    };

    return jsonResponse(
      {
        record: mapped.record,
        transaction: noteTx,
        mode: 'note_adjustment',
        cashFlowRecorded: false,
        flexible_credit: serialized,
      },
      200
    );
  }

  // Untuk penambahan pokok (amount > 0), due_date manual wajib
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
  const dueDate = String(rawDueDate).trim();

  const recordCashFlow = !(
    body.recordCashFlow === false ||
    body.record_cash_flow === false ||
    body.recordCashOut === false ||
    body.record_cash_out === false
  );
  const explicitRef =
    typeof body.ref === 'string' && body.ref.trim()
      ? body.ref.trim()
      : typeof body.reference_id === 'string' && body.reference_id.trim()
      ? body.reference_id.trim()
      : undefined;
  const additionRef = explicitRef ?? makeTalanganRef(effectivePeriod.transactionDate);

  let nextState: FlexibleCreditEngineState;
  let mode: 'created' | 'topup';
  let writeCycleStmt: D1PreparedStatement;

  if (!existingActive) {
    mode = 'created';
    nextState = createFlexibleCreditCycle({
      id: crypto.randomUUID(),
      member_id: memberId,
      credit_type: 'DANA_TALANGAN',
      opened_date: effectivePeriod.transactionDate,
      due_date: dueDate,
      initial_amount: cleanAmount,
      ref: additionRef,
      notes: cleanDesc,
    });
    writeCycleStmt = buildInsertFlexibleCreditStmt(env.DB, nextState, nowIso);
  } else {
    mode = 'topup';
    const prevState = hydrateFlexibleCreditFromRow(existingActive);
    let overdueOverride: { approvedBy: string; reason: string } | undefined;

    if (isFlexibleCreditOverdue(prevState, effectivePeriod.transactionDate)) {
      try {
        const verified = await verifyOverdueAdminOverride(env.DB, data.user, body, {
          creditType: 'DANA_TALANGAN',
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
      transactionDate: effectivePeriod.transactionDate,
      amount: cleanAmount,
      dueDate,
      ref: additionRef,
      notes: cleanDesc,
      overdueOverride,
    });
    writeCycleStmt = buildUpdateFlexibleCreditEngineStmt(
      env.DB,
      existingActive.updated_at ?? null,
      nextState,
      nowIso
    );
  }

  const statements: D1PreparedStatement[] = [writeCycleStmt];
  if (recordCashFlow) {
    statements.push(
      buildInsertUnitFlexibleCreditCashFlowStmt(env.DB, {
        direction: 'out',
        amount: cleanAmount,
        category: 'TALANGAN_GAGAL_DEBET',
        referenceId: additionRef,
        description: `Gagal Debet (Dana Talangan) — ${memberLabel} (${cleanDesc}) [${additionRef}]`,
        transactionDate: effectivePeriod.transactionDate,
        createdBy: data.user.id,
        nowIso,
      })
    );
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
      env.DB,
      effectivePeriod.transactionDate,
      nowIso
    );
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
  }
  statements.push(buildBumpFlexibleCreditsSyncStmt(env.DB));

  try {
    await env.DB.batch(statements);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (
      msg.includes('uq_flexible_credits_active') ||
      msg.includes('unique constraint')
    ) {
      return jsonResponse(
        {
          error:
            'Konflik siklus aktif DANA_TALANGAN untuk anggota ini. Silakan muat ulang.',
          code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT',
        },
        409
      );
    }
    throw err;
  }

  const serialized = serializeFlexibleCreditResponse(nextState, {
    member_nrp: memberRow.nrp,
    member_nama: memberRow.nama,
    member_satker: memberRow.satker,
    member_tanggal_lahir: memberRow.tanggal_lahir,
    updated_at: nowIso,
    asOfDate: getTodayJakartaIso(),
  });
  const mapped = mapSerializedCycleToLegacy(serialized, {
    created_at: existingActive?.created_at ?? nowIso,
    updated_at: nowIso,
  });
  const txRow =
    mapped.transactions
      .filter((t) => t.tx_type === 'disbursement' || t.tx_type === 'topup')
      .slice(-1)[0] ?? mapped.record.latest_transaction;

  return jsonResponse(
    {
      record: mapped.record,
      transaction: txRow,
      mode,
      cashFlowRecorded: recordCashFlow,
      flexible_credit: serialized,
    },
    mode === 'created' ? 201 : 200
  );
};

/**
 * Compatibility DELETE endpoint untuk mereset seluruh data DANA_TALANGAN pada `flexible_credits`
 * beserta arus kas terkait (tanpa menulis log audit atau tabel legacy).
 */
export const onRequestDelete: AppPagesFunction = async (context) => {
  const { env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }
  if (data.user.role !== 'admin') {
    return jsonResponse(
      { error: 'Forbidden: Hanya Admin yang dapat mereset data Gagal Debet.' },
      403
    );
  }

  const nowIso = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM cash_flow WHERE category IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')"
    ),
    env.DB.prepare("DELETE FROM flexible_credits WHERE credit_type = 'DANA_TALANGAN'"),
    buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso),
    buildBumpFlexibleCreditsSyncStmt(env.DB),
  ]);

  return jsonResponse({ success: true });
};
