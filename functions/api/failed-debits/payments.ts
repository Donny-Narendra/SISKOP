import { writeAuditLog } from '../../lib/audit';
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
import type { AppPagesFunction } from '../../lib/types';

interface FailedDebitJoinRow {
  id: string;
  member_id: string;
  total_principal: number;
  total_paid: number;
  remaining_balance: number;
  status: 'active' | 'paid_off';
  period_year: number | null;
  period_month: number | null;
  transaction_date: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  member_nrp: string | null;
  member_nama: string | null;
  member_tanggal_lahir: string | null;
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function extractYearMonthFromDate(raw?: string | null): { year: number; month: number } | null {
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
    params.periodYear !== null && params.periodYear !== undefined && params.periodYear !== ''
      ? Math.trunc(Number(params.periodYear))
      : Number.NaN;
  const pm =
    params.periodMonth !== null && params.periodMonth !== undefined && params.periodMonth !== ''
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

export const onRequestPost: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const failedDebitId = String(body.failedDebitId ?? body.failed_debit_id ?? '').trim();
  if (!failedDebitId) {
    return jsonResponse({ error: 'Rekening Gagal Debet tidak valid.' }, 400);
  }

  const cleanAmount = toIntRupiah(body.amount, 0);
  if (cleanAmount <= 0) {
    return jsonResponse(
      { error: 'Nominal pembayaran harus lebih besar dari Rp 0.' },
      400
    );
  }

  const cleanMethod =
    String(body.paymentMethod ?? body.payment_method ?? 'tunai').trim() || 'tunai';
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
          { error: 'Nominal alokasi pembayaran per periode harus lebih besar dari Rp 0.' },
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
          { error: 'Setiap alokasi periode wajib memiliki periodYear dan periodMonth yang valid.' },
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

  const current = await env.DB.prepare(
    `SELECT fd.id, fd.member_id, fd.total_principal, fd.total_paid, fd.remaining_balance,
            fd.status, fd.period_year, fd.period_month, fd.transaction_date, fd.notes,
            fd.created_by, fd.created_at, fd.updated_at,
            a.nrp AS member_nrp, a.nama AS member_nama, a.tanggal_lahir AS member_tanggal_lahir
     FROM failed_debits fd
     LEFT JOIN anggota a ON a.id = fd.member_id
     WHERE fd.id = ?
     LIMIT 1`
  )
    .bind(failedDebitId)
    .first<FailedDebitJoinRow>();

  if (!current) {
    return jsonResponse({ error: 'Data rekening Gagal Debet tidak ditemukan.' }, 404);
  }

  const currentRemaining = toIntRupiah(current.remaining_balance, 0);
  if (current.status !== 'active' || currentRemaining <= 0) {
    return jsonResponse(
      { error: 'Rekening Gagal Debet ini sudah berstatus lunas.' },
      409
    );
  }

  if (cleanAmount > currentRemaining) {
    return jsonResponse(
      {
        error: `Nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}) melebihi sisa hutang talangan (Rp ${currentRemaining.toLocaleString('id-ID')}).`,
      },
      400
    );
  }

  const newTotalPaid = toIntRupiah(current.total_paid, 0) + cleanAmount;
  const newRemaining = Math.max(0, currentRemaining - cleanAmount);
  const newStatus: 'active' | 'paid_off' = newRemaining === 0 ? 'paid_off' : 'active';
  const rawReceipt = String(body.receiptNumber ?? body.receipt_number ?? '').trim();
  const receiptNumber = rawReceipt || `KW-GD-${Date.now().toString().slice(-6)}`;
  const nowIso = new Date().toISOString();
  const txDescription = cleanNotes || 'Pembayaran Angsuran Gagal Debet';
  const memberLabel = formatMemberLabel(
    current.member_nrp,
    current.member_nama,
    current.member_id
  );

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `UPDATE failed_debits
       SET total_paid = ?,
           remaining_balance = ?,
           status = ?,
           updated_at = ?
       WHERE id = ? AND status = 'active' AND remaining_balance >= ?`
    ).bind(
      newTotalPaid,
      newRemaining,
      newStatus,
      nowIso,
      failedDebitId,
      cleanAmount
    ),
  ];

  let runningBalance = currentRemaining;
  const savedTxs: Array<{
    id: string;
    failed_debit_id: string;
    member_id: string;
    tx_type: 'payment';
    amount: number;
    balance_after: number;
    payment_method: string;
    receipt_number: string;
    tx_date: string;
    transaction_date: string;
    period_year: number;
    period_month: number;
    description: string;
    created_by: string;
    created_at: string;
  }> = [];

  for (const alloc of normalizedAllocations) {
    runningBalance = Math.max(0, runningBalance - alloc.amount);
    const txId = crypto.randomUUID();
    const cfId = crypto.randomUUID();

    statements.push(
      env.DB.prepare(
        `INSERT INTO failed_debit_transactions (
           id, failed_debit_id, member_id, tx_type, amount, balance_after,
           payment_method, receipt_number, tx_date, period_year, period_month,
           transaction_date, description, created_by, created_at
         ) VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        failedDebitId,
        current.member_id,
        alloc.amount,
        runningBalance,
        cleanMethod,
        receiptNumber,
        alloc.transactionDate,
        alloc.periodYear,
        alloc.periodMonth,
        alloc.transactionDate,
        txDescription,
        data.user.id,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'in', ?, 'PELUNASAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
      ).bind(
        cfId,
        alloc.amount,
        failedDebitId,
        `Pelunasan Gagal Debet (${receiptNumber}) — ${memberLabel} (Sisa: Rp ${runningBalance.toLocaleString('id-ID')})`,
        alloc.transactionDate,
        data.user.id,
        nowIso
      )
    );

    savedTxs.push({
      id: txId,
      failed_debit_id: failedDebitId,
      member_id: current.member_id,
      tx_type: 'payment',
      amount: alloc.amount,
      balance_after: runningBalance,
      payment_method: cleanMethod,
      receipt_number: receiptNumber,
      tx_date: alloc.transactionDate,
      transaction_date: alloc.transactionDate,
      period_year: alloc.periodYear,
      period_month: alloc.periodMonth,
      description: txDescription,
      created_by: data.user.id,
      created_at: nowIso,
    });
  }

  const minTxDate = pickEarliestDate(
    ...normalizedAllocations.map((a) => a.transactionDate)
  );
  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minTxDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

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

  const memberObj = current.member_id
    ? {
        id: current.member_id,
        nrp: String(current.member_nrp || ''),
        nama: String(current.member_nama || ''),
        tanggal_lahir: current.member_tanggal_lahir ?? null,
      }
    : null;

  const lastSavedTx = savedTxs[savedTxs.length - 1];
  const record = {
    id: current.id,
    member_id: current.member_id,
    total_principal: toIntRupiah(current.total_principal, 0),
    total_paid: newTotalPaid,
    remaining_balance: newRemaining,
    status: newStatus,
    notes: current.notes ?? null,
    transaction_date: current.transaction_date,
    period_year: current.period_year,
    period_month: current.period_month,
    created_by: current.created_by,
    created_at: current.created_at,
    updated_at: nowIso,
    anggota: memberObj,
    transactions: savedTxs,
    latest_transaction: lastSavedTx,
    transaction_count: savedTxs.length,
  };

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'failed_debits',
    recordId: failedDebitId,
    action: 'PAY_FAILED_DEBIT',
    oldData: {
      total_paid: current.total_paid,
      remaining_balance: currentRemaining,
      status: current.status,
    },
    newData: {
      total_paid: newTotalPaid,
      remaining_balance: newRemaining,
      status: newStatus,
      receiptNumber,
      allocations: normalizedAllocations,
    },
    notes: `Pelunasan Gagal Debet (${receiptNumber}) ${memberLabel}: Rp ${cleanAmount.toLocaleString('id-ID')}`,
  });

  return jsonResponse({
    record,
    transaction: lastSavedTx,
    transactions: savedTxs,
    receiptNumber,
    isPaidOff: newStatus === 'paid_off',
    cashFlowRecorded: true,
  });
};
