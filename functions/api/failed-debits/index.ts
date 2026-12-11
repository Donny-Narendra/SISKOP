import { requireAdmin, writeAuditLog } from '../../lib/audit';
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
import type { AppPagesFunction } from '../../lib/types';

type FailedDebitStatus = 'active' | 'paid_off';
type FailedDebitTxType = 'disbursement' | 'topup' | 'note_adjustment' | 'payment';

interface FailedDebitMemberRow {
  id: string;
  nrp: string;
  nama: string;
  tanggal_lahir: string | null;
}

interface FailedDebitRow {
  id: string;
  member_id: string;
  total_principal: number;
  total_paid: number;
  remaining_balance: number;
  status: FailedDebitStatus;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  member_nrp?: string | null;
  member_nama?: string | null;
  member_tanggal_lahir?: string | null;
}

interface FailedDebitTxRow {
  id: string;
  failed_debit_id: string;
  member_id: string;
  tx_type: FailedDebitTxType;
  amount: number;
  balance_after: number;
  payment_method: string | null;
  receipt_number: string | null;
  tx_date: string;
  period_year: number | null;
  period_month: number | null;
  transaction_date: string;
  description: string;
  created_by: string | null;
  created_at: string;
}

const TX_TYPE_SORT_PRIORITY: Record<FailedDebitTxType, number> = {
  disbursement: 0,
  topup: 1,
  note_adjustment: 2,
  payment: 3,
};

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

function normalizeTransactionRow(raw: FailedDebitTxRow) {
  const effDate = String(raw.transaction_date || raw.tx_date || getTodayJakartaIso()).slice(0, 10);
  const txDate = String(raw.tx_date || effDate).slice(0, 10);
  const ym = extractYearMonthFromDate(effDate);
  const py =
    raw.period_year !== null && raw.period_year !== undefined
      ? Number(raw.period_year)
      : ym?.year ?? null;
  const pm =
    raw.period_month !== null && raw.period_month !== undefined
      ? Number(raw.period_month)
      : ym?.month ?? null;

  return {
    id: String(raw.id),
    failed_debit_id: String(raw.failed_debit_id),
    member_id: String(raw.member_id),
    tx_type: raw.tx_type,
    amount: toIntRupiah(raw.amount, 0),
    balance_after: toIntRupiah(raw.balance_after, 0),
    payment_method: raw.payment_method ?? null,
    receipt_number: raw.receipt_number ?? null,
    tx_date: txDate,
    transaction_date: effDate,
    period_year: py,
    period_month: pm,
    description: String(raw.description || ''),
    created_by: raw.created_by ?? null,
    created_at: String(raw.created_at || ''),
  };
}

function sortTransactionsChronologically<
  T extends {
    transaction_date?: string;
    tx_date?: string;
    created_at?: string;
    tx_type: FailedDebitTxType;
  }
>(txs: T[]): T[] {
  return [...txs].sort((a, b) => {
    const aDate = String(a.transaction_date || a.tx_date || '');
    const bDate = String(b.transaction_date || b.tx_date || '');
    const dateCmp = aDate.localeCompare(bDate);
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    return prioA - prioB;
  });
}

function normalizeRecord(
  row: FailedDebitRow,
  member: FailedDebitMemberRow | null,
  transactions: ReturnType<typeof normalizeTransactionRow>[]
) {
  const sortedTxs = sortTransactionsChronologically(transactions);
  const fallbackEffDate = String(
    row.transaction_date ||
      sortedTxs[0]?.transaction_date ||
      sortedTxs[0]?.tx_date ||
      String(row.created_at || '').slice(0, 10) ||
      getTodayJakartaIso()
  ).slice(0, 10);
  const ym = extractYearMonthFromDate(fallbackEffDate);
  const py =
    row.period_year !== null && row.period_year !== undefined
      ? Number(row.period_year)
      : ym?.year ?? null;
  const pm =
    row.period_month !== null && row.period_month !== undefined
      ? Number(row.period_month)
      : ym?.month ?? null;

  return {
    id: String(row.id),
    member_id: String(row.member_id),
    total_principal: toIntRupiah(row.total_principal, 0),
    total_paid: toIntRupiah(row.total_paid, 0),
    remaining_balance: toIntRupiah(row.remaining_balance, 0),
    status: (row.status === 'paid_off' ? 'paid_off' : 'active') as FailedDebitStatus,
    notes: row.notes ?? null,
    transaction_date: fallbackEffDate,
    period_year: py,
    period_month: pm,
    created_by: row.created_by ?? null,
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
    anggota: member,
    transactions: sortedTxs,
    latest_transaction: sortedTxs.length > 0 ? sortedTxs[sortedTxs.length - 1] : null,
    transaction_count: sortedTxs.length,
  };
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get('status') || 'all').trim().toLowerCase();
  if (rawStatus !== 'all' && rawStatus !== 'active' && rawStatus !== 'paid_off') {
    return jsonResponse(
      { error: 'Parameter status harus bernilai "active", "paid_off", atau "all".' },
      400
    );
  }

  const failedDebitIdParam = (url.searchParams.get('failed_debit_id') || '').trim();
  const memberIdParam = (url.searchParams.get('member_id') || '').trim();

  const whereClauses: string[] = [];
  const params: unknown[] = [];

  if (rawStatus === 'active' || rawStatus === 'paid_off') {
    whereClauses.push('fd.status = ?');
    params.push(rawStatus);
  }
  if (failedDebitIdParam) {
    whereClauses.push('fd.id = ?');
    params.push(failedDebitIdParam);
  }
  if (memberIdParam) {
    whereClauses.push('fd.member_id = ?');
    params.push(memberIdParam);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const recordsSql = `SELECT
      fd.id, fd.member_id, fd.total_principal, fd.total_paid, fd.remaining_balance,
      fd.status, fd.period_year, fd.period_month, fd.transaction_date, fd.notes,
      fd.created_by, fd.created_at, fd.updated_at,
      a.nrp AS member_nrp, a.nama AS member_nama, a.tanggal_lahir AS member_tanggal_lahir
    FROM failed_debits fd
    LEFT JOIN anggota a ON a.id = fd.member_id
    ${whereSql}
    ORDER BY fd.updated_at DESC, fd.created_at DESC`;

  const txWhereClauses: string[] = [];
  const txParams: unknown[] = [];
  if (failedDebitIdParam) {
    txWhereClauses.push('failed_debit_id = ?');
    txParams.push(failedDebitIdParam);
  }
  if (memberIdParam) {
    txWhereClauses.push('member_id = ?');
    txParams.push(memberIdParam);
  }
  const txWhereSql = txWhereClauses.length > 0 ? `WHERE ${txWhereClauses.join(' AND ')}` : '';

  const [recordsRes, txRes] = await Promise.all([
    env.DB.prepare(recordsSql)
      .bind(...params)
      .all<FailedDebitRow>(),
    env.DB.prepare(
      `SELECT id, failed_debit_id, member_id, tx_type, amount, balance_after,
              payment_method, receipt_number, tx_date, period_year, period_month,
              transaction_date, description, created_by, created_at
       FROM failed_debit_transactions
       ${txWhereSql}
       ORDER BY transaction_date ASC, created_at ASC`
    )
      .bind(...txParams)
      .all<FailedDebitTxRow>(),
  ]);

  const rawRecords = recordsRes.results ?? [];
  const recordIdSet = new Set(rawRecords.map((r) => r.id));

  const txsByRecordId = new Map<string, ReturnType<typeof normalizeTransactionRow>[]>();
  const allNormalizedTxs = sortTransactionsChronologically(
    (txRes.results ?? [])
      .filter((t) => recordIdSet.size === 0 || recordIdSet.has(t.failed_debit_id))
      .map(normalizeTransactionRow)
  );

  for (const tx of allNormalizedTxs) {
    const list = txsByRecordId.get(tx.failed_debit_id) ?? [];
    list.push(tx);
    txsByRecordId.set(tx.failed_debit_id, list);
  }

  const records = rawRecords.map((row) => {
    const member: FailedDebitMemberRow | null = row.member_id
      ? {
          id: row.member_id,
          nrp: String(row.member_nrp || ''),
          nama: String(row.member_nama || ''),
          tanggal_lahir: row.member_tanggal_lahir ?? null,
        }
      : null;
    return normalizeRecord(row, member, txsByRecordId.get(row.id) ?? []);
  });

  let totalActiveBalance = 0;
  let activeMemberCount = 0;
  let totalPaidAmount = 0;
  let paidOffCount = 0;

  for (const rec of records) {
    totalPaidAmount += rec.total_paid;
    if (rec.status === 'active') {
      activeMemberCount += 1;
      totalActiveBalance += rec.remaining_balance;
    } else if (rec.status === 'paid_off') {
      paidOffCount += 1;
    }
  }

  const history = failedDebitIdParam
    ? sortTransactionsChronologically((txRes.results ?? []).map(normalizeTransactionRow))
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
  // MODE A: BATCH IMPORT FAILED DEBITS (Overwrite / Append)
  // ---------------------------------------------------------------------------
  if (action === 'batch_import') {
    const denied = requireAdmin(context);
    if (denied) return denied;

    if (!Array.isArray(body.rows) || body.rows.length === 0) {
      return jsonResponse({ error: 'Data rows impor Gagal Debet wajib diisi.' }, 400);
    }

    const importMode =
      body.importMode === 'append' || body.import_mode === 'append'
        ? 'append'
        : 'overwrite';
    const defaultPeriodYear = body.periodYear ?? body.period_year ?? null;
    const defaultPeriodMonth = body.periodMonth ?? body.period_month ?? null;
    const defaultTransactionDate = body.transactionDate ?? body.transaction_date ?? null;

    const [membersRes, existingFdRes] = await Promise.all([
      env.DB.prepare('SELECT id, nrp, nama, tanggal_lahir FROM anggota').all<FailedDebitMemberRow>(),
      env.DB.prepare(
        'SELECT id, member_id, total_principal, total_paid, remaining_balance, status FROM failed_debits'
      ).all<
        Pick<
          FailedDebitRow,
          'id' | 'member_id' | 'total_principal' | 'total_paid' | 'remaining_balance' | 'status'
        >
      >(),
    ]);

    const memberById = new Map<string, FailedDebitMemberRow>();
    const memberByNrp = new Map<string, FailedDebitMemberRow>();
    for (const m of membersRes.results ?? []) {
      memberById.set(m.id, m);
      if (m.nrp) memberByNrp.set(m.nrp.trim(), m);
    }

    const existingFdIdsByMember = new Map<string, string[]>();
    const activeFdByMember = new Map<
      string,
      {
        id: string;
        total_principal: number;
        total_paid: number;
        remaining_balance: number;
        status: FailedDebitStatus;
      }
    >();

    for (const fd of existingFdRes.results ?? []) {
      const idList = existingFdIdsByMember.get(fd.member_id) ?? [];
      idList.push(fd.id);
      existingFdIdsByMember.set(fd.member_id, idList);

      if (fd.status === 'active') {
        activeFdByMember.set(fd.member_id, {
          id: fd.id,
          total_principal: toIntRupiah(fd.total_principal, 0),
          total_paid: toIntRupiah(fd.total_paid, 0),
          remaining_balance: toIntRupiah(fd.remaining_balance, 0),
          status: 'active',
        });
      }
    }

    const clearedMemberIds = new Set<string>();
    const statements: D1PreparedStatement[] = [];
    const errors: Array<{ rowNumber: number; nrp: string; nama: string; reason: string }> = [];
    let clearedExistingRecords = false;
    let minBatchDate: string | null = null;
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
        (rawNrp ? memberByNrp.get(rawNrp) : undefined);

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

      const memberId = member.id;
      const nrp = rawNrp || member.nrp;
      const nama = rawNama || member.nama;
      const memberLabel = formatMemberLabel(member, memberId);

      const totalTalangan = Math.max(0, toIntRupiah(rawRow?.totalTalangan ?? rawRow?.total_principal, 0));
      const sudahDibayar = Math.max(0, toIntRupiah(rawRow?.sudahDibayar ?? rawRow?.total_paid, 0));
      const sisaHutangRaw = rawRow?.sisaHutang ?? rawRow?.remaining_balance;
      const sisaHutang =
        sisaHutangRaw !== undefined && sisaHutangRaw !== null && sisaHutangRaw !== ''
          ? Math.max(0, toIntRupiah(sisaHutangRaw, 0))
          : Math.max(0, totalTalangan - sudahDibayar);
      const rowStatus: FailedDebitStatus =
        rawRow?.status === 'paid_off' || sisaHutang === 0 ? 'paid_off' : 'active';
      const catatan =
        String(rawRow?.catatan ?? rawRow?.notes ?? '').trim() || 'Import Data Gagal Debet';
      const nowIso = new Date().toISOString();

      const disbursementPeriod = resolveEffectivePeriod({
        periodYear: rawRow?.periodYear ?? rawRow?.period_year ?? defaultPeriodYear,
        periodMonth: rawRow?.periodMonth ?? rawRow?.period_month ?? defaultPeriodMonth,
        fallbackDate: rawRow?.transactionDate ?? rawRow?.transaction_date ?? defaultTransactionDate,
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

      minBatchDate = pickEarliestDate(
        minBatchDate,
        disbursementPeriod.transactionDate,
        sudahDibayar > 0 ? paymentPeriod.transactionDate : null
      );

      if (importMode === 'overwrite' && !clearedMemberIds.has(memberId)) {
        const oldIds = existingFdIdsByMember.get(memberId) ?? [];
        if (oldIds.length > 0) {
          clearedExistingRecords = true;
        }
        for (const oldId of oldIds) {
          statements.push(
            env.DB.prepare(
              `DELETE FROM cash_flow
               WHERE reference_id = ?
                 AND category IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')`
            ).bind(oldId)
          );
        }
        statements.push(
          env.DB.prepare('DELETE FROM failed_debit_transactions WHERE member_id = ?').bind(memberId),
          env.DB.prepare('DELETE FROM failed_debits WHERE member_id = ?').bind(memberId)
        );
        clearedMemberIds.add(memberId);
        activeFdByMember.delete(memberId);
      }

      const existingActive = activeFdByMember.get(memberId);

      if (existingActive) {
        const newPrincipal = existingActive.total_principal + totalTalangan;
        const newPaid = existingActive.total_paid + sudahDibayar;
        const newRemaining = Math.max(0, newPrincipal - newPaid);
        const balanceAfterTopup = existingActive.remaining_balance + totalTalangan;
        const newStatus: FailedDebitStatus = newRemaining === 0 ? 'paid_off' : 'active';

        statements.push(
          env.DB.prepare(
            `UPDATE failed_debits
             SET total_principal = ?,
                 total_paid = ?,
                 remaining_balance = ?,
                 status = ?,
                 notes = ?,
                 updated_at = ?
             WHERE id = ?`
          ).bind(
            newPrincipal,
            newPaid,
            newRemaining,
            newStatus,
            catatan,
            nowIso,
            existingActive.id
          )
        );

        if (totalTalangan > 0 || sudahDibayar === 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO failed_debit_transactions (
                 id, failed_debit_id, member_id, tx_type, amount, balance_after,
                 tx_date, period_year, period_month, transaction_date, description,
                 created_by, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              existingActive.id,
              memberId,
              totalTalangan > 0 ? 'topup' : 'note_adjustment',
              totalTalangan,
              balanceAfterTopup,
              disbursementPeriod.transactionDate,
              disbursementPeriod.periodYear,
              disbursementPeriod.periodMonth,
              disbursementPeriod.transactionDate,
              catatan,
              data.user.id,
              nowIso
            )
          );
        }

        if (sudahDibayar > 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO failed_debit_transactions (
                 id, failed_debit_id, member_id, tx_type, amount, balance_after,
                 tx_date, period_year, period_month, transaction_date, description,
                 created_by, created_at
               ) VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              existingActive.id,
              memberId,
              sudahDibayar,
              newRemaining,
              paymentPeriod.transactionDate,
              paymentPeriod.periodYear,
              paymentPeriod.periodMonth,
              paymentPeriod.transactionDate,
              'Pembayaran Terakumulasi (Import)',
              data.user.id,
              nowIso
            )
          );
        }

        if (totalTalangan > 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO cash_flow (
                 id, direction, amount, category, reference_id, description,
                 transaction_date, created_by, created_at
               ) VALUES (?, 'out', ?, 'TALANGAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              totalTalangan,
              existingActive.id,
              `Dana Talangan Gagal Debet (Import) — ${memberLabel} (${catatan})`,
              disbursementPeriod.transactionDate,
              data.user.id,
              nowIso
            )
          );
        }

        if (sudahDibayar > 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO cash_flow (
                 id, direction, amount, category, reference_id, description,
                 transaction_date, created_by, created_at
               ) VALUES (?, 'in', ?, 'PELUNASAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              sudahDibayar,
              existingActive.id,
              `Pelunasan Gagal Debet (Import) — ${memberLabel} (Sisa: Rp ${newRemaining.toLocaleString('id-ID')})`,
              paymentPeriod.transactionDate,
              data.user.id,
              nowIso
            )
          );
        }

        if (newStatus === 'active') {
          activeFdByMember.set(memberId, {
            id: existingActive.id,
            total_principal: newPrincipal,
            total_paid: newPaid,
            remaining_balance: newRemaining,
            status: 'active',
          });
        } else {
          activeFdByMember.delete(memberId);
        }

        successCount += 1;
      } else {
        const newFdId = crypto.randomUUID();

        statements.push(
          env.DB.prepare(
            `INSERT INTO failed_debits (
               id, member_id, total_principal, total_paid, remaining_balance, status,
               period_year, period_month, transaction_date, notes, created_by, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            newFdId,
            memberId,
            totalTalangan,
            sudahDibayar,
            sisaHutang,
            rowStatus,
            disbursementPeriod.periodYear,
            disbursementPeriod.periodMonth,
            disbursementPeriod.transactionDate,
            catatan,
            data.user.id,
            nowIso,
            nowIso
          ),
          env.DB.prepare(
            `INSERT INTO failed_debit_transactions (
               id, failed_debit_id, member_id, tx_type, amount, balance_after,
               tx_date, period_year, period_month, transaction_date, description,
               created_by, created_at
             ) VALUES (?, ?, ?, 'disbursement', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            newFdId,
            memberId,
            totalTalangan,
            totalTalangan,
            disbursementPeriod.transactionDate,
            disbursementPeriod.periodYear,
            disbursementPeriod.periodMonth,
            disbursementPeriod.transactionDate,
            catatan,
            data.user.id,
            nowIso
          )
        );

        if (sudahDibayar > 0) {
          const balanceAfterPayment = Math.max(0, totalTalangan - sudahDibayar);
          statements.push(
            env.DB.prepare(
              `INSERT INTO failed_debit_transactions (
                 id, failed_debit_id, member_id, tx_type, amount, balance_after,
                 tx_date, period_year, period_month, transaction_date, description,
                 created_by, created_at
               ) VALUES (?, ?, ?, 'payment', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              newFdId,
              memberId,
              sudahDibayar,
              balanceAfterPayment,
              paymentPeriod.transactionDate,
              paymentPeriod.periodYear,
              paymentPeriod.periodMonth,
              paymentPeriod.transactionDate,
              'Pembayaran Terakumulasi (Import)',
              data.user.id,
              nowIso
            )
          );
        }

        if (totalTalangan > 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO cash_flow (
                 id, direction, amount, category, reference_id, description,
                 transaction_date, created_by, created_at
               ) VALUES (?, 'out', ?, 'TALANGAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              totalTalangan,
              newFdId,
              `Dana Talangan Gagal Debet (Import) — ${memberLabel} (${catatan})`,
              disbursementPeriod.transactionDate,
              data.user.id,
              nowIso
            )
          );
        }

        if (sudahDibayar > 0) {
          statements.push(
            env.DB.prepare(
              `INSERT INTO cash_flow (
                 id, direction, amount, category, reference_id, description,
                 transaction_date, created_by, created_at
               ) VALUES (?, 'in', ?, 'PELUNASAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
            ).bind(
              crypto.randomUUID(),
              sudahDibayar,
              newFdId,
              `Pelunasan Gagal Debet (Import) — ${memberLabel} (Sisa: Rp ${sisaHutang.toLocaleString('id-ID')})`,
              paymentPeriod.transactionDate,
              data.user.id,
              nowIso
            )
          );
        }

        if (rowStatus === 'active') {
          activeFdByMember.set(memberId, {
            id: newFdId,
            total_principal: totalTalangan,
            total_paid: sudahDibayar,
            remaining_balance: sisaHutang,
            status: 'active',
          });
        }

        successCount += 1;
      }
    }

    if (statements.length > 0) {
      if (clearedExistingRecords) {
        statements.push(buildMarkAllFiscalMonthsDirtyStmt(env.DB));
      } else {
        const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minBatchDate);
        if (dirtyStmt) {
          statements.push(dirtyStmt);
        }
      }
      await executeChunkedBatch(env.DB, statements, 60);
    }

    return jsonResponse({
      successCount,
      failedCount,
      errors,
    });
  }

  // ---------------------------------------------------------------------------
  // MODE B: CREATE NEW FAILED DEBIT / TOPUP / NOTE ADJUSTMENT
  // ---------------------------------------------------------------------------
  const memberId = String(body.memberId ?? body.member_id ?? '').trim();
  if (!memberId) {
    return jsonResponse({ error: 'Anggota wajib dipilih terlebih dahulu.' }, 400);
  }

  const cleanDesc = String(body.description ?? '').trim();
  if (!cleanDesc) {
    return jsonResponse({ error: 'Keterangan / catatan gagal debet wajib diisi.' }, 400);
  }

  const rawNum = Number(body.amount);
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
    fallbackDate: body.transactionDate ?? body.transaction_date ?? body.txDate ?? body.tx_date,
  });

  const [memberRow, existingActive] = await Promise.all([
    env.DB.prepare(
      'SELECT id, nrp, nama, tanggal_lahir FROM anggota WHERE id = ? LIMIT 1'
    )
      .bind(memberId)
      .first<FailedDebitMemberRow>(),
    env.DB.prepare(
      `SELECT id, member_id, total_principal, total_paid, remaining_balance, status,
              period_year, period_month, transaction_date, notes, created_by, created_at, updated_at
       FROM failed_debits
       WHERE member_id = ? AND status = 'active'
       LIMIT 1`
    )
      .bind(memberId)
      .first<FailedDebitRow>(),
  ]);

  if (!memberRow) {
    return jsonResponse({ error: 'Data anggota tidak ditemukan.' }, 404);
  }

  const memberLabel = formatMemberLabel(memberRow, memberId);
  const nowIso = new Date().toISOString();

  if (existingActive) {
    const newTotalPrincipal = toIntRupiah(existingActive.total_principal, 0) + cleanAmount;
    const newRemaining = toIntRupiah(existingActive.remaining_balance, 0) + cleanAmount;
    const txType: FailedDebitTxType = cleanAmount > 0 ? 'topup' : 'note_adjustment';
    const mode: 'topup' | 'note_adjustment' =
      cleanAmount > 0 ? 'topup' : 'note_adjustment';
    const txId = crypto.randomUUID();

    const statements: D1PreparedStatement[] = [
      env.DB.prepare(
        `UPDATE failed_debits
         SET total_principal = ?,
             remaining_balance = ?,
             notes = ?,
             updated_at = ?
         WHERE id = ? AND status = 'active'`
      ).bind(newTotalPrincipal, newRemaining, cleanDesc, nowIso, existingActive.id),
      env.DB.prepare(
        `INSERT INTO failed_debit_transactions (
           id, failed_debit_id, member_id, tx_type, amount, balance_after,
           tx_date, period_year, period_month, transaction_date, description,
           created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        existingActive.id,
        memberId,
        txType,
        cleanAmount,
        newRemaining,
        effectivePeriod.transactionDate,
        effectivePeriod.periodYear,
        effectivePeriod.periodMonth,
        effectivePeriod.transactionDate,
        cleanDesc,
        data.user.id,
        nowIso
      ),
    ];

    if (cleanAmount > 0) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'out', ?, 'TALANGAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          cleanAmount,
          existingActive.id,
          `Dana Talangan Gagal Debet — ${memberLabel} (${cleanDesc})`,
          effectivePeriod.transactionDate,
          data.user.id,
          nowIso
        )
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

    const batchRes = await env.DB.batch(statements);
    if (Number(batchRes[0]?.meta?.changes ?? 0) === 0) {
      return jsonResponse(
        { error: 'Konflik status rekening Gagal Debet aktif. Silakan muat ulang.' },
        409
      );
    }

    const txRow = normalizeTransactionRow({
      id: txId,
      failed_debit_id: existingActive.id,
      member_id: memberId,
      tx_type: txType,
      amount: cleanAmount,
      balance_after: newRemaining,
      payment_method: null,
      receipt_number: null,
      tx_date: effectivePeriod.transactionDate,
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      transaction_date: effectivePeriod.transactionDate,
      description: cleanDesc,
      created_by: data.user.id,
      created_at: nowIso,
    });

    const record = normalizeRecord(
      {
        ...existingActive,
        total_principal: newTotalPrincipal,
        remaining_balance: newRemaining,
        notes: cleanDesc,
        updated_at: nowIso,
      },
      memberRow,
      [txRow]
    );

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'failed_debits',
      recordId: existingActive.id,
      action: cleanAmount > 0 ? 'TOPUP_FAILED_DEBIT' : 'ADJUST_FAILED_DEBIT_NOTE',
      oldData: {
        total_principal: existingActive.total_principal,
        remaining_balance: existingActive.remaining_balance,
        notes: existingActive.notes,
      },
      newData: {
        total_principal: newTotalPrincipal,
        remaining_balance: newRemaining,
        notes: cleanDesc,
        transaction_date: effectivePeriod.transactionDate,
      },
      notes: `${mode === 'topup' ? 'Topup' : 'Catatan'} Gagal Debet ${memberLabel}: Rp ${cleanAmount.toLocaleString('id-ID')}`,
    });

    return jsonResponse(
      {
        record,
        transaction: txRow,
        mode,
        cashFlowRecorded: cleanAmount > 0,
      },
      200
    );
  }

  if (cleanAmount <= 0) {
    return jsonResponse(
      { error: 'Nominal talangan baru harus lebih besar dari Rp 0.' },
      400
    );
  }

  const newFdId = crypto.randomUUID();
  const txId = crypto.randomUUID();
  const cfId = crypto.randomUUID();

  const createStatements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO failed_debits (
         id, member_id, total_principal, total_paid, remaining_balance, status,
         period_year, period_month, transaction_date, notes, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, 0, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      newFdId,
      memberId,
      cleanAmount,
      cleanAmount,
      effectivePeriod.periodYear,
      effectivePeriod.periodMonth,
      effectivePeriod.transactionDate,
      cleanDesc,
      data.user.id,
      nowIso,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO failed_debit_transactions (
         id, failed_debit_id, member_id, tx_type, amount, balance_after,
         tx_date, period_year, period_month, transaction_date, description,
         created_by, created_at
       ) VALUES (?, ?, ?, 'disbursement', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      txId,
      newFdId,
      memberId,
      cleanAmount,
      cleanAmount,
      effectivePeriod.transactionDate,
      effectivePeriod.periodYear,
      effectivePeriod.periodMonth,
      effectivePeriod.transactionDate,
      cleanDesc,
      data.user.id,
      nowIso
    ),
    env.DB.prepare(
      `INSERT INTO cash_flow (
         id, direction, amount, category, reference_id, description,
         transaction_date, created_by, created_at
       ) VALUES (?, 'out', ?, 'TALANGAN_GAGAL_DEBET', ?, ?, ?, ?, ?)`
    ).bind(
      cfId,
      cleanAmount,
      newFdId,
      `Dana Talangan Gagal Debet — ${memberLabel} (${cleanDesc})`,
      effectivePeriod.transactionDate,
      data.user.id,
      nowIso
    ),
  ];

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
    env.DB,
    effectivePeriod.transactionDate,
    nowIso
  );
  if (dirtyStmt) {
    createStatements.push(dirtyStmt);
  }

  await env.DB.batch(createStatements);

  const txRow = normalizeTransactionRow({
    id: txId,
    failed_debit_id: newFdId,
    member_id: memberId,
    tx_type: 'disbursement',
    amount: cleanAmount,
    balance_after: cleanAmount,
    payment_method: null,
    receipt_number: null,
    tx_date: effectivePeriod.transactionDate,
    period_year: effectivePeriod.periodYear,
    period_month: effectivePeriod.periodMonth,
    transaction_date: effectivePeriod.transactionDate,
    description: cleanDesc,
    created_by: data.user.id,
    created_at: nowIso,
  });

  const record = normalizeRecord(
    {
      id: newFdId,
      member_id: memberId,
      total_principal: cleanAmount,
      total_paid: 0,
      remaining_balance: cleanAmount,
      status: 'active',
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      transaction_date: effectivePeriod.transactionDate,
      notes: cleanDesc,
      created_by: data.user.id,
      created_at: nowIso,
      updated_at: nowIso,
    },
    memberRow,
    [txRow]
  );

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'failed_debits',
    recordId: newFdId,
    action: 'CREATE_FAILED_DEBIT',
    newData: {
      member_id: memberId,
      amount: cleanAmount,
      transaction_date: effectivePeriod.transactionDate,
      notes: cleanDesc,
    },
    notes: `Catat Dana Talangan Gagal Debet ${memberLabel}: Rp ${cleanAmount.toLocaleString('id-ID')}`,
  });

  return jsonResponse(
    {
      record,
      transaction: txRow,
      mode: 'created',
      cashFlowRecorded: true,
    },
    201
  );
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, data } = context;

  const [fdCountRow, txCountRow] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS cnt FROM failed_debits').first<{ cnt: number }>(),
    env.DB.prepare('SELECT COUNT(*) AS cnt FROM failed_debit_transactions').first<{ cnt: number }>(),
  ]);

  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM cash_flow WHERE category IN ('TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET')"
    ),
    env.DB.prepare('DELETE FROM failed_debit_transactions'),
    env.DB.prepare('DELETE FROM failed_debits'),
    buildMarkAllFiscalMonthsDirtyStmt(env.DB),
  ]);

  await writeAuditLog(env.DB, {
    userId: data.user!.id,
    userEmail: data.user!.email,
    performerName: data.user!.full_name,
    tableName: 'failed_debits',
    recordId: 'RESET_ALL',
    action: 'RESET_ALL_FAILED_DEBITS',
    oldData: {
      failed_debits_count: toIntRupiah(fdCountRow?.cnt, 0),
      transactions_count: toIntRupiah(txCountRow?.cnt, 0),
    },
    notes: 'Admin mereset seluruh data Gagal Debet dan mutasi kas terkait.',
  });

  return jsonResponse({ success: true });
};
