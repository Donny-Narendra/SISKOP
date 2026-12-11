import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildMarkFiscalMonthDirtyStmt,
  extractValidYmd,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface CashFlowRow {
  id: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  reference_id: string | null;
  description: string | null;
  transaction_date: string;
  created_by: string | null;
  created_at: string;
}

interface DepositTxOpeningRow {
  id: string;
  member_deposit_id: string;
  transaction_type: string;
  amount: number;
  for_year: number | null;
  for_month: number | null;
  description: string | null;
  created_at: string;
}

interface MemberDepositRow {
  id: string;
  balance: number;
}

const DEFAULT_CUTOFF_DATE = '2026-03-01';
const CUTOFF_CASH_FLOW_DESCRIPTION =
  'Saldo Awal Simpanan Anggota (Pokok, Wajib, Belanja & Lebaran - Cut-Off)';
const SHORT_MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Ags',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function normalizeYmdInput(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 10);
  return isValidYmd(trimmed) ? trimmed : null;
}

function parseOptionalPeriod(
  rawYear: unknown,
  rawMonth: unknown
): { year: number; month: number } | null {
  if (
    rawYear === null ||
    rawYear === undefined ||
    rawYear === '' ||
    rawMonth === null ||
    rawMonth === undefined ||
    rawMonth === ''
  ) {
    return null;
  }
  const year = Math.trunc(Number(rawYear));
  const month = Math.trunc(Number(rawMonth));
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2100 ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return null;
  }
  return { year, month };
}

function isSaldoAwalCategory(category?: string | null): boolean {
  const normalized = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/[-\s]+/g, '_');
  return normalized.startsWith('SALDO_AWAL');
}

function buildOpeningPeriodMeta(cutOffDateStr: string): {
  cutOffIso: string;
  openingForYear: number;
  openingForMonth: number;
  openingDescription: string;
} {
  const cutOffYear = Number(cutOffDateStr.slice(0, 4));
  const cutOffMonth = Number(cutOffDateStr.slice(5, 7));
  const openingForYear = cutOffMonth > 1 ? cutOffYear : cutOffYear - 1;
  const openingForMonth = cutOffMonth > 1 ? cutOffMonth - 1 : 12;
  const monthLabel = SHORT_MONTH_LABELS[openingForMonth - 1] || 'Feb';
  return {
    cutOffIso: `${cutOffDateStr}T00:00:00.000Z`,
    openingForYear,
    openingForMonth,
    openingDescription: `Saldo Awal Cut-Off (s/d ${monthLabel} ${openingForYear})`,
  };
}

function isOpeningDepositTransaction(
  tx: Pick<DepositTxOpeningRow, 'transaction_type' | 'description' | 'for_year' | 'for_month'>,
  cutOffDateStr?: string | null
): boolean {
  if (String(tx.transaction_type || '').toLowerCase() !== 'deposit') {
    return false;
  }
  const desc = String(tx.description || '').toLowerCase();
  if (
    desc.includes('saldo awal') ||
    desc.includes('cut-off') ||
    desc.includes('migra') ||
    desc.includes('historical') ||
    desc.includes('one-time')
  ) {
    return true;
  }
  if (
    desc.includes('setoran') ||
    desc.includes('pelunasan') ||
    desc.includes('mandiri') ||
    desc.includes('angsuran')
  ) {
    return false;
  }

  const normalizedCutOff = normalizeYmdInput(cutOffDateStr) || DEFAULT_CUTOFF_DATE;
  const cutOffYear = Number(normalizedCutOff.slice(0, 4));
  const cutOffMonth = Number(normalizedCutOff.slice(5, 7));

  const fy =
    tx.for_year !== null && tx.for_year !== undefined ? Number(tx.for_year) : Number.NaN;
  const fm =
    tx.for_month !== null && tx.for_month !== undefined ? Number(tx.for_month) : Number.NaN;

  if (
    !Number.isNaN(fy) &&
    (fy < cutOffYear || (fy === cutOffYear && !Number.isNaN(fm) && fm < cutOffMonth))
  ) {
    return true;
  }

  if (Number.isNaN(fy) && Number.isNaN(fm)) {
    return true;
  }

  return false;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const rawStartDate = url.searchParams.get('start_date');
  const rawEndDate = url.searchParams.get('end_date');
  const rawPeriodYear = url.searchParams.get('period_year');
  const rawPeriodMonth = url.searchParams.get('period_month');
  const rawDirection = url.searchParams.get('direction');
  const rawCategory = url.searchParams.get('category');
  const rawReferenceId = url.searchParams.get('reference_id');
  const rawSearch = url.searchParams.get('search');
  const rawSort = (url.searchParams.get('sort') || 'asc').trim().toLowerCase();

  if (rawStartDate && !normalizeYmdInput(rawStartDate)) {
    return jsonResponse({ error: 'Format start_date wajib YYYY-MM-DD.' }, 400);
  }
  if (rawEndDate && !normalizeYmdInput(rawEndDate)) {
    return jsonResponse({ error: 'Format end_date wajib YYYY-MM-DD.' }, 400);
  }

  let startDate = normalizeYmdInput(rawStartDate);
  let endDate = normalizeYmdInput(rawEndDate);

  if (!startDate && !endDate && rawPeriodYear && rawPeriodMonth) {
    const period = parseOptionalPeriod(rawPeriodYear, rawPeriodMonth);
    if (!period) {
      return jsonResponse({ error: 'Parameter period_year / period_month tidak valid.' }, 400);
    }
    startDate = `${period.year}-${String(period.month).padStart(2, '0')}-01`;
    endDate = getEffectivePeriodDateIso(period.year, period.month);
  } else if (!startDate && !endDate && rawPeriodYear) {
    const yearNum = Math.trunc(Number(rawPeriodYear));
    if (!Number.isInteger(yearNum) || yearNum < 1900 || yearNum > 2100) {
      return jsonResponse({ error: 'Parameter period_year tidak valid.' }, 400);
    }
    startDate = `${yearNum}-01-01`;
    endDate = `${yearNum}-12-31`;
  }

  const directionFilter = rawDirection ? rawDirection.trim().toLowerCase() : '';
  if (directionFilter && directionFilter !== 'all' && directionFilter !== 'in' && directionFilter !== 'out') {
    return jsonResponse({ error: 'Filter direction harus bernilai "in", "out", atau "all".' }, 400);
  }

  const sortOrder = rawSort === 'desc' ? 'DESC' : 'ASC';

  const whereClauses: string[] = [];
  const params: unknown[] = [];

  if (startDate) {
    whereClauses.push('transaction_date >= ?');
    params.push(startDate);
  }
  if (endDate) {
    whereClauses.push('transaction_date <= ?');
    params.push(endDate);
  }
  if (directionFilter === 'in' || directionFilter === 'out') {
    whereClauses.push('direction = ?');
    params.push(directionFilter);
  }
  if (rawCategory && rawCategory.trim()) {
    whereClauses.push('LOWER(TRIM(category)) = LOWER(TRIM(?))');
    params.push(rawCategory.trim());
  }
  if (rawReferenceId && rawReferenceId.trim()) {
    whereClauses.push('TRIM(reference_id) = TRIM(?)');
    params.push(rawReferenceId.trim());
  }
  if (rawSearch && rawSearch.trim()) {
    const pattern = `%${rawSearch.trim().toLowerCase()}%`;
    whereClauses.push(
      "(LOWER(COALESCE(description, '')) LIKE ? OR LOWER(category) LIKE ? OR LOWER(COALESCE(reference_id, '')) LIKE ?)"
    );
    params.push(pattern, pattern, pattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const listSql = `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
    FROM cash_flow
    ${whereSql}
    ORDER BY transaction_date ${sortOrder}, created_at ${sortOrder}, id ${sortOrder}`;

  const [listRes, allForSummaryRes] = await Promise.all([
    env.DB.prepare(listSql)
      .bind(...params)
      .all<CashFlowRow>(),
    env.DB.prepare(
      'SELECT direction, amount, category, transaction_date FROM cash_flow'
    ).all<Pick<CashFlowRow, 'direction' | 'amount' | 'category' | 'transaction_date'>>(),
  ]);

  let saldoAwalTotal = 0;
  let priorOperationalNet = 0;
  let operationalInflow = 0;
  let operationalOutflow = 0;

  for (const row of allForSummaryRes.results ?? []) {
    const amt = toIntRupiah(row.amount, 0);
    const signed = row.direction === 'in' ? amt : -amt;
    const txDate = String(row.transaction_date || '');

    if (isSaldoAwalCategory(row.category)) {
      if (!endDate || txDate <= endDate) {
        saldoAwalTotal += signed;
      }
      continue;
    }

    if (startDate && txDate < startDate) {
      priorOperationalNet += signed;
      continue;
    }

    if ((!startDate || txDate >= startDate) && (!endDate || txDate <= endDate)) {
      if (row.direction === 'in') {
        operationalInflow += amt;
      } else {
        operationalOutflow += amt;
      }
    }
  }

  const openingBalance = saldoAwalTotal + priorOperationalNet;
  const netCashflow = operationalInflow - operationalOutflow;
  const closingBalance = openingBalance + netCashflow;

  const transactions = (listRes.results ?? []).map((row) => ({
    ...row,
    amount: toIntRupiah(row.amount, 0),
  }));

  const summary = {
    openingBalance,
    saldoAwalTotal,
    priorOperationalNet,
    inflowTotal: operationalInflow,
    outflowTotal: operationalOutflow,
    netCashflow,
    closingBalance,
  };

  return jsonResponse({
    transactions,
    ...summary,
    summary,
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
      : 'create';

  // ---------------------------------------------------------------------------
  // ACTION 1: CREATE MANUAL CASH FLOW ENTRY
  // ---------------------------------------------------------------------------
  if (action === 'create') {
    const denied = requireAdmin(context);
    if (denied) return denied;

    const direction =
      typeof body.direction === 'string' ? body.direction.trim().toLowerCase() : '';
    if (direction !== 'in' && direction !== 'out') {
      return jsonResponse(
        { error: 'Arah arus kas (direction) wajib bernilai "in" atau "out".' },
        400
      );
    }

    const amount = toIntRupiah(body.amount, 0);
    if (amount <= 0) {
      return jsonResponse(
        { error: 'Nominal arus kas harus lebih besar dari Rp 0.' },
        400
      );
    }

    const category = typeof body.category === 'string' ? body.category.trim() : '';
    if (!category) {
      return jsonResponse({ error: 'Kategori arus kas wajib diisi.' }, 400);
    }

    if (isSaldoAwalCategory(category) && body.internal_allow_opening !== true) {
      return jsonResponse(
        {
          error:
            'Kategori SALDO_AWAL_* tidak dapat dibuat melalui entri kas manual. Gunakan aksi sinkronisasi saldo awal.',
        },
        400
      );
    }

    const rawTxDate = body.transaction_date ?? body.transactionDate;
    let transactionDate: string;
    if (rawTxDate !== undefined && rawTxDate !== null && String(rawTxDate).trim() !== '') {
      const normalized = normalizeYmdInput(String(rawTxDate));
      if (!normalized) {
        return jsonResponse(
          { error: 'Format transaction_date wajib YYYY-MM-DD.' },
          400
        );
      }
      transactionDate = normalized;
    } else {
      const period = parseOptionalPeriod(
        body.period_year ?? body.periodYear,
        body.period_month ?? body.periodMonth
      );
      transactionDate = period
        ? getEffectivePeriodDateIso(period.year, period.month)
        : getTodayJakartaIso();
    }

    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : null;
    const rawRefId = body.reference_id ?? body.referenceId;
    const referenceId =
      typeof rawRefId === 'string' && rawRefId.trim() ? rawRefId.trim() : null;

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO cash_flow (
         id, direction, amount, category, reference_id, description,
         transaction_date, created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        direction,
        amount,
        category,
        referenceId,
        description,
        transactionDate,
        data.user.id,
        createdAt
      )
      .run();

    await markFiscalMonthDirtySafe(env.DB, transactionDate);

    const entry: CashFlowRow = {
      id,
      direction,
      amount,
      category,
      reference_id: referenceId,
      description,
      transaction_date: transactionDate,
      created_by: data.user.id,
      created_at: createdAt,
    };

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'cash_flow',
      recordId: id,
      action: 'CREATE_MANUAL_CASH_FLOW',
      newData: entry,
      notes: `Entri arus kas manual (${direction}): ${category} Rp ${amount.toLocaleString('id-ID')}`,
    });

    return jsonResponse({ success: true, entry }, 201);
  }

  // ---------------------------------------------------------------------------
  // ACTION 2: SYNC OPENING SAVINGS BALANCE TO CASH FLOW
  // ---------------------------------------------------------------------------
  if (action === 'sync_opening_savings') {
    const denied = requireAdmin(context);
    if (denied) return denied;

    const rawCutOff =
      body.cutOffDateStr ??
      body.cut_off_date ??
      body.effectiveDateStr ??
      body.effective_date ??
      null;
    const normalizedCutOffDate = rawCutOff ? normalizeYmdInput(String(rawCutOff)) : null;
    if (rawCutOff && !normalizedCutOffDate) {
      return jsonResponse({ error: 'Format cutOffDateStr wajib YYYY-MM-DD.' }, 400);
    }

    const effectiveCutOffDate = normalizedCutOffDate || DEFAULT_CUTOFF_DATE;
    const recoveryMeta = buildOpeningPeriodMeta(effectiveCutOffDate);

    const [txRes, mdRes, existingCfRes] = await Promise.all([
      env.DB.prepare(
        `SELECT id, member_deposit_id, transaction_type, amount, for_year, for_month, description, created_at
         FROM deposit_transactions`
      ).all<DepositTxOpeningRow>(),
      env.DB.prepare('SELECT id, balance FROM member_deposits').all<MemberDepositRow>(),
      env.DB.prepare(
        `SELECT id, direction, amount, category, reference_id, description, transaction_date, created_by, created_at
         FROM cash_flow
         WHERE category = 'SALDO_AWAL_SIMPANAN'
         ORDER BY created_at ASC, id ASC`
      ).all<CashFlowRow>(),
    ]);

    const allTxs: Array<
      Pick<DepositTxOpeningRow, 'member_deposit_id' | 'transaction_type' | 'amount' | 'for_year' | 'for_month' | 'description'>
    > = [...(txRes.results ?? [])];

    const mdIdsWithTx = new Set(allTxs.map((t) => t.member_deposit_id).filter(Boolean));
    const recoveryDate = getEffectivePeriodDateIso(
      recoveryMeta.openingForYear,
      recoveryMeta.openingForMonth
    );
    const recoveryStatements: D1PreparedStatement[] = [];

    for (const md of mdRes.results ?? []) {
      const bal = toIntRupiah(md.balance, 0);
      if (md.id && bal > 0 && !mdIdsWithTx.has(md.id)) {
        const recId = crypto.randomUUID();
        recoveryStatements.push(
          env.DB.prepare(
            `INSERT INTO deposit_transactions (
               id, member_deposit_id, amount, transaction_type,
               for_month, for_year, period_month, period_year,
               transaction_date, payment_method, description, created_by, created_at
             ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, 'saldo_awal', ?, ?, ?)`
          ).bind(
            recId,
            md.id,
            bal,
            recoveryMeta.openingForMonth,
            recoveryMeta.openingForYear,
            recoveryMeta.openingForMonth,
            recoveryMeta.openingForYear,
            recoveryDate,
            recoveryMeta.openingDescription,
            data.user.id,
            recoveryMeta.cutOffIso
          )
        );
        allTxs.push({
          member_deposit_id: md.id,
          transaction_type: 'deposit',
          amount: bal,
          for_year: recoveryMeta.openingForYear,
          for_month: recoveryMeta.openingForMonth,
          description: recoveryMeta.openingDescription,
        });
      }
    }

    let earliestAffectedDate: string | null = null;
    if (recoveryStatements.length > 0) {
      await executeChunkedBatch(env.DB, recoveryStatements, 40);
      earliestAffectedDate = pickEarliestDate(recoveryDate);
    }

    const queriedOpeningTotal = allTxs.reduce((sum, tx) => {
      if (!isOpeningDepositTransaction(tx, effectiveCutOffDate)) return sum;
      return sum + toIntRupiah(tx.amount, 0);
    }, 0);

    const rawOverride = body.overrideTotalOpening ?? body.override_total_opening;
    const parsedOverride =
      rawOverride !== undefined && rawOverride !== null && rawOverride !== ''
        ? toIntRupiah(rawOverride, 0)
        : 0;

    const totalOpening =
      allTxs.length > 0 ? Math.max(0, queriedOpeningTotal) : Math.max(0, parsedOverride);

    const existingRows = existingCfRes.results ?? [];

    if (totalOpening <= 0) {
      if (existingRows.length === 0) {
        if (earliestAffectedDate) {
          await markFiscalMonthDirtySafe(env.DB, earliestAffectedDate);
        }
        return jsonResponse({ synced: false, totalOpening: 0, diff: 0 });
      }

      const previousTotal = existingRows.reduce(
        (sum, row) => sum + toIntRupiah(row.amount, 0),
        0
      );
      for (const row of existingRows) {
        earliestAffectedDate = pickEarliestDate(
          earliestAffectedDate,
          extractValidYmd(row.transaction_date) || extractValidYmd(row.created_at)
        );
      }
      const deleteStmts = existingRows.map((row) =>
        env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(row.id)
      );
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
        env.DB,
        earliestAffectedDate || effectiveCutOffDate
      );
      if (dirtyStmt) {
        deleteStmts.push(dirtyStmt);
      }
      await executeChunkedBatch(env.DB, deleteStmts, 40);

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'cash_flow',
        recordId: existingRows[0].id,
        action: 'SYNC_OPENING_SAVINGS_CASH_FLOW',
        oldData: { totalOpening: previousTotal },
        newData: { totalOpening: 0 },
        notes: 'Menghapus entri SALDO_AWAL_SIMPANAN karena total saldo awal simpanan bernilai Rp 0.',
      });

      return jsonResponse({
        synced: true,
        totalOpening: 0,
        diff: -previousTotal,
      });
    }

    const openingTimestamp = normalizedCutOffDate
      ? `${normalizedCutOffDate}T00:00:00.000Z`
      : existingRows[0]?.created_at || `${effectiveCutOffDate}T00:00:00.000Z`;
    const openingTxDate = openingTimestamp.slice(0, 10);

    if (existingRows.length === 0) {
      const newCfId = crypto.randomUUID();
      await env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'in', ?, 'SALDO_AWAL_SIMPANAN', NULL, ?, ?, ?, ?)`
      )
        .bind(
          newCfId,
          totalOpening,
          CUTOFF_CASH_FLOW_DESCRIPTION,
          openingTxDate,
          data.user.id,
          openingTimestamp
        )
        .run();

      await markFiscalMonthDirtySafe(
        env.DB,
        pickEarliestDate(earliestAffectedDate, openingTxDate)
      );

      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'cash_flow',
        recordId: newCfId,
        action: 'SYNC_OPENING_SAVINGS_CASH_FLOW',
        newData: {
          totalOpening,
          transaction_date: openingTxDate,
        },
        notes: `Sinkronisasi saldo awal simpanan ke arus kas: Rp ${totalOpening.toLocaleString('id-ID')}`,
      });

      return jsonResponse({
        synced: true,
        totalOpening,
        diff: totalOpening,
      });
    }

    const primaryRow = existingRows[0];
    const duplicateRows = existingRows.slice(1);
    const previousAmount = toIntRupiah(primaryRow.amount, 0);
    const diff = totalOpening - previousAmount;
    const needsTimestampUpdate =
      normalizedCutOffDate !== null &&
      (primaryRow.created_at !== openingTimestamp ||
        primaryRow.transaction_date !== openingTxDate);
    const needsDescriptionUpdate =
      primaryRow.description !== CUTOFF_CASH_FLOW_DESCRIPTION ||
      primaryRow.direction !== 'in';

    const syncStmts: D1PreparedStatement[] = [];
    for (const dup of duplicateRows) {
      earliestAffectedDate = pickEarliestDate(
        earliestAffectedDate,
        extractValidYmd(dup.transaction_date) || extractValidYmd(dup.created_at)
      );
      syncStmts.push(env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(dup.id));
    }

    const willUpdatePrimary = diff !== 0 || needsTimestampUpdate || needsDescriptionUpdate;
    if (willUpdatePrimary) {
      earliestAffectedDate = pickEarliestDate(
        earliestAffectedDate,
        extractValidYmd(primaryRow.transaction_date) || extractValidYmd(primaryRow.created_at),
        openingTxDate
      );
      syncStmts.push(
        env.DB.prepare(
          `UPDATE cash_flow
           SET direction = 'in',
               amount = ?,
               description = ?,
               transaction_date = ?,
               created_at = ?
           WHERE id = ?`
        ).bind(
          totalOpening,
          CUTOFF_CASH_FLOW_DESCRIPTION,
          openingTxDate,
          openingTimestamp,
          primaryRow.id
        )
      );
    }

    if (syncStmts.length > 0) {
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, earliestAffectedDate);
      if (dirtyStmt) {
        syncStmts.push(dirtyStmt);
      }
      await executeChunkedBatch(env.DB, syncStmts, 40);
      await writeAuditLog(env.DB, {
        userId: data.user.id,
        userEmail: data.user.email,
        performerName: data.user.full_name,
        tableName: 'cash_flow',
        recordId: primaryRow.id,
        action: 'SYNC_OPENING_SAVINGS_CASH_FLOW',
        oldData: { totalOpening: previousAmount, duplicatesRemoved: duplicateRows.length },
        newData: { totalOpening, transaction_date: openingTxDate },
        notes: `Sinkronisasi ulang SALDO_AWAL_SIMPANAN: Rp ${totalOpening.toLocaleString('id-ID')}`,
      });
    } else if (earliestAffectedDate) {
      await markFiscalMonthDirtySafe(env.DB, earliestAffectedDate);
    }

    return jsonResponse({
      synced: willUpdatePrimary || duplicateRows.length > 0,
      totalOpening,
      diff: willUpdatePrimary ? diff : 0,
    });
  }

  // ---------------------------------------------------------------------------
  // ACTION 3: RESET FINANCIAL TRANSACTIONS (Atomic D1 Replacement of RPC 040)
  // ---------------------------------------------------------------------------
  if (action === 'reset_financial_transactions') {
    const denied = requireAdmin(context);
    if (denied) return denied;

    const withdrawalPredicate = `
      transaction_type IN ('withdrawal', 'termination')
      OR LOWER(COALESCE(description, '')) LIKE '%penarikan%'
      OR LOWER(COALESCE(description, '')) LIKE '%pencairan%'
      OR LOWER(COALESCE(description, '')) LIKE '%belanja kasir%'
      OR payment_method = 'potong_simpanan_belanja'
    `;

    const [salesCountRow, shiftsCountRow, cashFlowCountRow, withdrawalsCountRow] =
      await Promise.all([
        env.DB.prepare('SELECT COUNT(*) AS cnt FROM sales').first<{ cnt: number }>(),
        env.DB.prepare('SELECT COUNT(*) AS cnt FROM cashier_shifts').first<{ cnt: number }>(),
        env.DB.prepare('SELECT COUNT(*) AS cnt FROM cash_flow').first<{ cnt: number }>(),
        env.DB.prepare(
          `SELECT COUNT(*) AS cnt FROM deposit_transactions WHERE ${withdrawalPredicate}`
        ).first<{ cnt: number }>(),
      ]);

    const salesDeleted = toIntRupiah(salesCountRow?.cnt, 0);
    const shiftsDeleted = toIntRupiah(shiftsCountRow?.cnt, 0);
    const cashFlowDeleted = toIntRupiah(cashFlowCountRow?.cnt, 0);
    const withdrawalsDeleted = toIntRupiah(withdrawalsCountRow?.cnt, 0);
    const nowIso = new Date().toISOString();

    await env.DB.batch([
      env.DB.prepare('DELETE FROM store_credit_payments'),
      env.DB.prepare('DELETE FROM store_credit_schedules'),
      env.DB.prepare('DELETE FROM store_credit_installment_plans'),
      env.DB.prepare('DELETE FROM sale_items'),
      env.DB.prepare('DELETE FROM sales'),
      env.DB.prepare('DELETE FROM cashier_shifts'),
      env.DB.prepare(`DELETE FROM deposit_transactions WHERE ${withdrawalPredicate}`),
      env.DB.prepare('DELETE FROM cash_flow'),
      env.DB.prepare('DELETE FROM fiscal_monthly_summaries'),
      env.DB.prepare(
        `UPDATE member_deposits
         SET balance = MAX(
           0,
           COALESCE(
             (SELECT SUM(
                CASE WHEN LOWER(dt.transaction_type) = 'deposit' THEN dt.amount ELSE -dt.amount END
              )
              FROM deposit_transactions dt
              WHERE dt.member_deposit_id = member_deposits.id),
             0
           )
         ),
         updated_at = ?`
      ).bind(nowIso),
    ]);

    await safeRecalculateDashboardMetrics(env.DB);

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'financial_transactions',
      recordId: 'SYSTEM_WIDE',
      entityName: 'financial_transactions',
      action: 'RESET_ALL',
      newData: {
        deleted_sales: salesDeleted,
        deleted_shifts: shiftsDeleted,
        deleted_withdrawals: withdrawalsDeleted,
        deleted_cash_flows: cashFlowDeleted,
      },
      notes:
        'Admin melakukan reset seluruh transaksi kas keuangan, penjualan kasir retail POS, dan penarikan simpanan anggota.',
    });

    return jsonResponse({
      success: true,
      message:
        'Seluruh transaksi kas keuangan, penjualan kasir, dan penarikan simpanan berhasil direset.',
      sales_deleted: salesDeleted,
      withdrawals_deleted: withdrawalsDeleted,
      cash_flow_deleted: cashFlowDeleted,
      shifts_deleted: shiftsDeleted,
      deleted_sales: salesDeleted,
      deleted_withdrawals: withdrawalsDeleted,
      deleted_cash_flows: cashFlowDeleted,
    });
  }

  return jsonResponse({ error: `Aksi cash_flow '${action}' tidak dikenali.` }, 400);
};
