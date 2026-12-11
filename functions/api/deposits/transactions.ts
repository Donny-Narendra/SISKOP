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
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface AccountLookupRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  balance: number;
  deposit_type_code: string;
  deposit_type_name: string;
  member_nama: string;
}

interface DepositEntryInput {
  member_deposit_id?: unknown;
  member_id?: unknown;
  deposit_type_id?: unknown;
  deposit_type_code?: unknown;
  amount?: unknown;
  transaction_type?: unknown;
  period_year?: unknown;
  period_month?: unknown;
  for_year?: unknown;
  for_month?: unknown;
  transaction_date?: unknown;
  payment_method?: unknown;
  reference_no?: unknown;
  reference_id?: unknown;
  description?: unknown;
  notes?: unknown;
  category?: unknown;
  record_cash_flow?: unknown;
  replace_period?: unknown;
  cash_flow_description?: unknown;
  created_at?: unknown;
}

function isProtectedMatrixDescription(description?: string | null): boolean {
  const desc = String(description || '').toLowerCase();
  return (
    desc.includes('saldo awal') ||
    desc.includes('cut-off') ||
    desc.includes('cutoff') ||
    desc.includes('migra') ||
    desc.includes('historical') ||
    desc.includes('one-time') ||
    desc.includes('belum teralokasi')
  );
}

function isProtectedTransactionRow(row: {
  transaction_type?: string | null;
  description?: string | null;
}): boolean {
  const txType = String(row.transaction_type || '').trim().toLowerCase();
  if (txType && txType !== 'deposit') return true;
  return isProtectedMatrixDescription(row.description);
}

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
}

function resolveTransactionDate(
  explicitDate: unknown,
  periodYear: number | null,
  periodMonth: number | null
): string {
  if (
    periodYear !== null &&
    periodMonth !== null &&
    periodMonth >= 1 &&
    periodMonth <= 12
  ) {
    return getEffectivePeriodDateIso(periodYear, periodMonth);
  }
  if (typeof explicitDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(explicitDate.trim())) {
    return explicitDate.trim().slice(0, 10);
  }
  return getTodayJakartaIso();
}

async function resolveOrPrepareAccount(
  db: D1Database,
  item: DepositEntryInput
): Promise<{
  account: AccountLookupRow | null;
  needsCreate: boolean;
  newAccountId?: string;
  memberId?: string;
  depositTypeId?: string;
  depositTypeName?: string;
  depositTypeCode?: string;
  memberNama?: string;
  error?: string;
}> {
  const memberDepositId =
    typeof item.member_deposit_id === 'string' ? item.member_deposit_id.trim() : '';

  if (memberDepositId) {
    const existing = await db
      .prepare(
        `SELECT
           md.id, md.member_id, md.deposit_type_id, md.balance,
           dt.code AS deposit_type_code, dt.name AS deposit_type_name,
           a.nama AS member_nama
         FROM member_deposits md
         JOIN deposit_types dt ON dt.id = md.deposit_type_id
         JOIN anggota a ON a.id = md.member_id
         WHERE md.id = ?
         LIMIT 1`
      )
      .bind(memberDepositId)
      .first<AccountLookupRow>();

    if (!existing) {
      return { account: null, needsCreate: false, error: 'Rekening simpanan tidak ditemukan.' };
    }
    return { account: existing, needsCreate: false };
  }

  const memberId = typeof item.member_id === 'string' ? item.member_id.trim() : '';
  let depositTypeId = typeof item.deposit_type_id === 'string' ? item.deposit_type_id.trim() : '';
  const depositTypeCode =
    typeof item.deposit_type_code === 'string' ? item.deposit_type_code.trim().toUpperCase() : '';

  if (!memberId) {
    return {
      account: null,
      needsCreate: false,
      error: 'member_deposit_id atau member_id wajib diisi.',
    };
  }

  if (!depositTypeId && depositTypeCode) {
    const dtRow = await db
      .prepare('SELECT id FROM deposit_types WHERE UPPER(code) = ? LIMIT 1')
      .bind(depositTypeCode)
      .first<{ id: string }>();
    if (dtRow) {
      depositTypeId = dtRow.id;
    }
  }

  if (!depositTypeId) {
    return {
      account: null,
      needsCreate: false,
      error: 'deposit_type_id atau deposit_type_code wajib diisi.',
    };
  }

  const existing = await db
    .prepare(
      `SELECT
         md.id, md.member_id, md.deposit_type_id, md.balance,
         dt.code AS deposit_type_code, dt.name AS deposit_type_name,
         a.nama AS member_nama
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       JOIN anggota a ON a.id = md.member_id
       WHERE md.member_id = ? AND md.deposit_type_id = ?
       LIMIT 1`
    )
    .bind(memberId, depositTypeId)
    .first<AccountLookupRow>();

  if (existing) {
    return { account: existing, needsCreate: false };
  }

  const [memberRow, dtRow] = await Promise.all([
    db.prepare('SELECT id, nama FROM anggota WHERE id = ? LIMIT 1').bind(memberId).first<{
      id: string;
      nama: string;
    }>(),
    db
      .prepare('SELECT id, code, name FROM deposit_types WHERE id = ? LIMIT 1')
      .bind(depositTypeId)
      .first<{ id: string; code: string; name: string }>(),
  ]);

  if (!memberRow) {
    return { account: null, needsCreate: false, error: 'Anggota tidak ditemukan.' };
  }
  if (!dtRow) {
    return { account: null, needsCreate: false, error: 'Jenis simpanan tidak ditemukan.' };
  }

  return {
    account: null,
    needsCreate: true,
    newAccountId: crypto.randomUUID(),
    memberId: memberRow.id,
    depositTypeId: dtRow.id,
    depositTypeCode: dtRow.code,
    depositTypeName: dtRow.name,
    memberNama: memberRow.nama,
  };
}

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawTxType =
    typeof body.transaction_type === 'string'
      ? body.transaction_type.trim().toLowerCase()
      : 'deposit';
  const nowIso = new Date().toISOString();

  // ==========================================================================
  // WITHDRAWAL (OPTIMISTIC BALANCE GUARD)
  // ==========================================================================
  if (rawTxType === 'withdrawal') {
    const amount = toIntRupiah(body.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal penarikan harus lebih besar dari 0.' }, 400);
    }

    const resolved = await resolveOrPrepareAccount(env.DB, body as DepositEntryInput);
    if (resolved.error || !resolved.account) {
      return jsonResponse(
        { error: resolved.error || 'Rekening simpanan tidak ditemukan.' },
        404
      );
    }

    const account = resolved.account;
    const periodYear = parseOptionalInt(body.period_year ?? body.for_year);
    const periodMonth = parseOptionalInt(body.period_month ?? body.for_month);
    const transactionDate = resolveTransactionDate(body.transaction_date, periodYear, periodMonth);
    const paymentMethod =
      typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim()
        : 'tunai';
    const referenceNo =
      typeof body.reference_no === 'string' && body.reference_no.trim()
        ? body.reference_no.trim()
        : null;
    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : `Penarikan ${account.deposit_type_name} - ${account.member_nama}`;
    const notes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const cashFlowCategory =
      typeof body.category === 'string' && body.category.trim()
        ? body.category.trim()
        : 'PENARIKAN_SIMPANAN';

    // Atomic optimistic balance guard: prevents negative balance under concurrency
    const guardRes = await env.DB.prepare(
      'UPDATE member_deposits SET balance = balance - ?, updated_at = ? WHERE id = ? AND balance >= ?'
    )
      .bind(amount, nowIso, account.id, amount)
      .run();

    if (Number(guardRes.meta?.changes ?? 0) === 0) {
      return jsonResponse(
        {
          error: `Saldo tidak mencukupi. Saldo tersedia: Rp ${Number(account.balance ?? 0).toLocaleString('id-ID')}.`,
        },
        400
      );
    }

    const txId = crypto.randomUUID();
    const cashFlowId = crypto.randomUUID();
    const withdrawalBatch: D1PreparedStatement[] = [
      env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           for_month, for_year, period_month, period_year,
           transaction_date, payment_method, reference_no, reference_id,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'withdrawal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        account.id,
        amount,
        periodMonth,
        periodYear,
        periodMonth,
        periodYear,
        transactionDate,
        paymentMethod,
        referenceNo,
        typeof body.reference_id === 'string' ? body.reference_id.trim() || null : null,
        description,
        notes,
        data.user.id,
        nowIso
      ),
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'out', ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        cashFlowId,
        amount,
        cashFlowCategory,
        txId,
        description,
        transactionDate,
        data.user.id,
        nowIso
      ),
    ];
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, transactionDate, nowIso);
    if (dirtyStmt) {
      withdrawalBatch.push(dirtyStmt);
    }

    await env.DB.batch(withdrawalBatch);

    await safeRecalculateDashboardMetrics(env.DB);

    const updatedAccount = await env.DB.prepare(
      'SELECT id, member_id, deposit_type_id, balance, updated_at FROM member_deposits WHERE id = ? LIMIT 1'
    )
      .bind(account.id)
      .first();

    await writeAuditLog(env.DB, {
      userId: data.user.id,
      userEmail: data.user.email,
      performerName: data.user.full_name,
      tableName: 'deposit_transactions',
      recordId: txId,
      action: 'WITHDRAWAL',
      newData: {
        txId,
        member_deposit_id: account.id,
        amount,
        transaction_date: transactionDate,
        balance_after: (updatedAccount as { balance?: number } | null)?.balance ?? null,
      },
      notes: description,
    });

    return jsonResponse(
      {
        success: true,
        transaction: {
          id: txId,
          member_deposit_id: account.id,
          amount,
          transaction_type: 'withdrawal',
          period_year: periodYear,
          period_month: periodMonth,
          transaction_date: transactionDate,
          payment_method: paymentMethod,
          reference_no: referenceNo,
          description,
        },
        account: updatedAccount,
      },
      200
    );
  }

  // ==========================================================================
  // DEPOSIT (SINGLE OR MULTI-PERIOD ATOMIC BATCH)
  // ==========================================================================
  const rawEntries: DepositEntryInput[] = Array.isArray(body.items)
    ? (body.items as DepositEntryInput[])
    : Array.isArray(body.periods)
      ? (body.periods as DepositEntryInput[]).map((p) => ({
          ...body,
          ...p,
        }))
      : [body as DepositEntryInput];

  if (rawEntries.length === 0) {
    return jsonResponse({ error: 'Tidak ada entri setoran yang dikirim.' }, 400);
  }

  const statements: D1PreparedStatement[] = [];
  const createdAccounts = new Set<string>();
  const createdTransactions: Array<Record<string, unknown>> = [];
  const touchedAccountIds = new Set<string>();
  const rebalanceAccountIds = new Set<string>();
  const topLevelReplacePeriod = body.replace_period === true;
  const topLevelRecordCashFlow = body.record_cash_flow !== false;
  let minAffectedDate: string | null = null;

  for (const entry of rawEntries) {
    const amount = toIntRupiah(entry.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal setoran harus lebih besar dari 0.' }, 400);
    }

    const resolved = await resolveOrPrepareAccount(env.DB, entry);
    if (resolved.error) {
      return jsonResponse({ error: resolved.error }, 400);
    }

    let accountId: string;
    let depositTypeName: string;
    let memberNama: string;

    if (resolved.account) {
      accountId = resolved.account.id;
      depositTypeName = resolved.account.deposit_type_name;
      memberNama = resolved.account.member_nama;
    } else {
      accountId = resolved.newAccountId!;
      depositTypeName = resolved.depositTypeName!;
      memberNama = resolved.memberNama!;

      const pairKey = `${resolved.memberId}:${resolved.depositTypeId}`;
      if (!createdAccounts.has(pairKey)) {
        createdAccounts.add(pairKey);
        statements.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO member_deposits (
               id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
             ) VALUES (?, ?, ?, 0, 0, ?, ?)`
          ).bind(accountId, resolved.memberId!, resolved.depositTypeId!, nowIso, nowIso)
        );
      }
    }

    touchedAccountIds.add(accountId);

    const periodYear = parseOptionalInt(entry.period_year ?? entry.for_year);
    const periodMonth = parseOptionalInt(entry.period_month ?? entry.for_month);
    const transactionDate = resolveTransactionDate(
      entry.transaction_date,
      periodYear,
      periodMonth
    );
    minAffectedDate = pickEarliestDate(minAffectedDate, transactionDate);
    if (periodYear !== null && periodMonth !== null && periodMonth >= 1 && periodMonth <= 12) {
      minAffectedDate = pickEarliestDate(
        minAffectedDate,
        `${periodYear}-${String(periodMonth).padStart(2, '0')}-01`
      );
    }
    const paymentMethod =
      typeof entry.payment_method === 'string' && entry.payment_method.trim()
        ? entry.payment_method.trim()
        : 'tunai';
    const referenceNo =
      typeof entry.reference_no === 'string' && entry.reference_no.trim()
        ? entry.reference_no.trim()
        : null;
    const referenceId =
      typeof entry.reference_id === 'string' && entry.reference_id.trim()
        ? entry.reference_id.trim()
        : null;
    const periodSuffix =
      periodYear && periodMonth
        ? ` (${String(periodMonth).padStart(2, '0')}/${periodYear})`
        : '';
    const description =
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : `Setoran ${depositTypeName} - ${memberNama}${periodSuffix}`;
    const notes =
      typeof entry.notes === 'string' && entry.notes.trim() ? entry.notes.trim() : null;
    const cashFlowCategory =
      typeof entry.category === 'string' && entry.category.trim()
        ? entry.category.trim()
        : 'SIMPANAN';
    const cashFlowDescription =
      typeof entry.cash_flow_description === 'string' && entry.cash_flow_description.trim()
        ? entry.cash_flow_description.trim()
        : description;
    const entryCreatedAt =
      typeof entry.created_at === 'string' && entry.created_at.trim()
        ? entry.created_at.trim()
        : nowIso;
    const shouldReplacePeriod =
      (entry.replace_period === true || (entry.replace_period === undefined && topLevelReplacePeriod)) &&
      periodYear !== null &&
      periodMonth !== null &&
      periodMonth >= 1 &&
      periodMonth <= 12 &&
      Boolean(resolved.account);
    const shouldRecordCashFlow =
      topLevelRecordCashFlow && entry.record_cash_flow !== false;

    if (shouldReplacePeriod) {
      const existingPeriodRes = await env.DB.prepare(
        `SELECT id, transaction_type, description, transaction_date, created_at
         FROM deposit_transactions
         WHERE member_deposit_id = ?
           AND COALESCE(period_year, for_year) = ?
           AND COALESCE(period_month, for_month) = ?`
      )
        .bind(accountId, periodYear, periodMonth)
        .all<{
          id: string;
          transaction_type: string | null;
          description: string | null;
          transaction_date: string | null;
          created_at: string | null;
        }>();

      const deletableOldRows = (existingPeriodRes.results ?? []).filter(
        (r) => !isProtectedTransactionRow(r) && Boolean(r.id)
      );

      if (deletableOldRows.length > 0) {
        rebalanceAccountIds.add(accountId);
        for (const oldRow of deletableOldRows) {
          minAffectedDate = pickEarliestDate(
            minAffectedDate,
            oldRow.transaction_date,
            oldRow.created_at
          );
          statements.push(
            env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(oldRow.id),
            env.DB.prepare('DELETE FROM deposit_transactions WHERE id = ?').bind(oldRow.id)
          );
        }
      }
    }

    const txId = crypto.randomUUID();
    const cashFlowId = crypto.randomUUID();

    if (!rebalanceAccountIds.has(accountId)) {
      statements.push(
        env.DB.prepare(
          'UPDATE member_deposits SET balance = balance + ?, updated_at = ? WHERE id = ?'
        ).bind(amount, nowIso, accountId)
      );
    }

    statements.push(
      env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           for_month, for_year, period_month, period_year,
           transaction_date, payment_method, reference_no, reference_id,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        accountId,
        amount,
        periodMonth,
        periodYear,
        periodMonth,
        periodYear,
        transactionDate,
        paymentMethod,
        referenceNo,
        referenceId,
        description,
        notes,
        data.user.id,
        entryCreatedAt
      )
    );

    if (shouldRecordCashFlow) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          cashFlowId,
          amount,
          cashFlowCategory,
          txId,
          cashFlowDescription,
          transactionDate,
          data.user.id,
          entryCreatedAt
        )
      );
    }

    createdTransactions.push({
      id: txId,
      member_deposit_id: accountId,
      amount,
      transaction_type: 'deposit',
      for_month: periodMonth,
      for_year: periodYear,
      period_month: periodMonth,
      period_year: periodYear,
      transaction_date: transactionDate,
      payment_method: paymentMethod,
      reference_no: referenceNo,
      description,
      notes,
      created_by: data.user.id,
      created_at: entryCreatedAt,
    });
  }

  for (const accId of rebalanceAccountIds) {
    statements.push(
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
         updated_at = ?
         WHERE id = ?`
      ).bind(nowIso, accId)
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  await executeChunkedBatch(env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(env.DB);

  const firstAccountId = Array.from(touchedAccountIds)[0];
  const updatedAccount = firstAccountId
    ? await env.DB.prepare(
        'SELECT id, member_id, deposit_type_id, balance, updated_at FROM member_deposits WHERE id = ? LIMIT 1'
      )
        .bind(firstAccountId)
        .first()
    : null;

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'deposit_transactions',
    recordId: String(createdTransactions[0]?.id ?? 'batch-deposit'),
    action: 'DEPOSIT',
    newData: { count: createdTransactions.length, transactions: createdTransactions },
    notes: `Pencatatan ${createdTransactions.length} transaksi setoran simpanan`,
  });

  return jsonResponse(
    {
      success: true,
      transaction: createdTransactions[0] ?? null,
      transactions: createdTransactions,
      account: updatedAccount,
    },
    201
  );
};

interface DeleteTargetTxRow {
  id: string;
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  for_month: number | null;
  for_year: number | null;
  period_month: number | null;
  period_year: number | null;
  transaction_date: string;
  payment_method: string | null;
  reference_no: string | null;
  reference_id: string | null;
  description: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  member_id: string;
  deposit_type_id: string;
  account_balance: number;
  deposit_type_code: string;
  deposit_type_name: string;
  member_nrp: string;
  member_nama: string;
}

export const onRequestDelete: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const denied = requireAdmin(context);
  if (denied) return denied;

  const actor = context.data.user;
  const { env, request } = context;
  const url = new URL(request.url);
  const body = await parseJsonBody(request);

  const txId =
    (url.searchParams.get('id') || '').trim() ||
    (typeof body?.id === 'string' ? body.id.trim() : '');
  const rawIds = Array.isArray(body?.ids)
    ? (body.ids as unknown[])
        .map((val) => (typeof val === 'string' ? val.trim() : ''))
        .filter(Boolean)
    : [];
  const memberDepositId =
    (url.searchParams.get('member_deposit_id') || '').trim() ||
    (typeof body?.member_deposit_id === 'string' ? body.member_deposit_id.trim() : '');
  const forYear = parseOptionalInt(
    url.searchParams.get('for_year') ??
      url.searchParams.get('period_year') ??
      body?.for_year ??
      body?.period_year
  );
  const forMonth = parseOptionalInt(
    url.searchParams.get('for_month') ??
      url.searchParams.get('period_month') ??
      body?.for_month ??
      body?.period_month
  );
  const rawNotes =
    url.searchParams.get('notes') ??
    url.searchParams.get('reason') ??
    (typeof body?.notes === 'string' ? body.notes : undefined) ??
    (typeof body?.reason === 'string' ? body.reason : undefined);
  const cancelNotes =
    typeof rawNotes === 'string' && rawNotes.trim() ? rawNotes.trim() : null;

  const isExplicitIdMode = Boolean(txId) || rawIds.length > 0;
  const isPeriodMode =
    Boolean(memberDepositId) &&
    forYear !== null &&
    forMonth !== null &&
    forMonth >= 1 &&
    forMonth <= 12;

  if (!isExplicitIdMode && !isPeriodMode) {
    return jsonResponse(
      {
        error:
          'Parameter id (atau ids) maupun (member_deposit_id, for_year, for_month) wajib diisi.',
      },
      400
    );
  }

  const baseSelect = `SELECT
     dt.id,
     dt.member_deposit_id,
     dt.amount,
     dt.transaction_type,
     dt.for_month,
     dt.for_year,
     dt.period_month,
     dt.period_year,
     dt.transaction_date,
     dt.payment_method,
     dt.reference_no,
     dt.reference_id,
     dt.description,
     dt.notes,
     dt.created_by,
     dt.created_at,
     md.member_id,
     md.deposit_type_id,
     md.balance AS account_balance,
     dty.code AS deposit_type_code,
     dty.name AS deposit_type_name,
     a.nrp AS member_nrp,
     a.nama AS member_nama
   FROM deposit_transactions dt
   JOIN member_deposits md ON md.id = dt.member_deposit_id
   JOIN deposit_types dty ON dty.id = md.deposit_type_id
   JOIN anggota a ON a.id = md.member_id`;

  let matchedRows: DeleteTargetTxRow[] = [];

  if (txId) {
    const singleRow = await env.DB.prepare(`${baseSelect} WHERE dt.id = ? LIMIT 1`)
      .bind(txId)
      .first<DeleteTargetTxRow>();
    if (singleRow) {
      matchedRows = [singleRow];
    }
  } else if (rawIds.length > 0) {
    const uniqueIds = Array.from(new Set(rawIds));
    for (let i = 0; i < uniqueIds.length; i += 80) {
      const slice = uniqueIds.slice(i, i + 80);
      const placeholders = slice.map(() => '?').join(', ');
      const res = await env.DB.prepare(`${baseSelect} WHERE dt.id IN (${placeholders})`)
        .bind(...slice)
        .all<DeleteTargetTxRow>();
      matchedRows.push(...(res.results ?? []));
    }
  } else {
    const res = await env.DB.prepare(
      `${baseSelect}
       WHERE dt.member_deposit_id = ?
         AND COALESCE(dt.period_year, dt.for_year) = ?
         AND COALESCE(dt.period_month, dt.for_month) = ?`
    )
      .bind(memberDepositId, forYear, forMonth)
      .all<DeleteTargetTxRow>();
    matchedRows = res.results ?? [];
  }

  if (matchedRows.length === 0) {
    return jsonResponse({ error: 'Transaksi simpanan tidak ditemukan.' }, 404);
  }

  const targets = isExplicitIdMode
    ? matchedRows
    : matchedRows.filter((row) => !isProtectedTransactionRow(row));

  if (targets.length === 0) {
    return jsonResponse(
      {
        success: true,
        deletedCount: 0,
        cancelledCount: 0,
        reversedAmount: 0,
        skippedProtected: true,
      },
      200
    );
  }

  const nowIso = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  const deltaByAccount = new Map<string, number>();
  let totalReversedAmount = 0;
  let minAffectedDate: string | null = null;

  for (const tx of targets) {
    const amount = toIntRupiah(tx.amount, 0);
    const txType = String(tx.transaction_type || 'deposit').trim().toLowerCase();
    const signedDelta = txType === 'withdrawal' ? -amount : amount;
    const pYear = tx.for_year ?? tx.period_year;
    const pMonth = tx.for_month ?? tx.period_month;
    const periodDate =
      pYear !== null && pMonth !== null && pMonth >= 1 && pMonth <= 12
        ? `${pYear}-${String(pMonth).padStart(2, '0')}-01`
        : null;
    minAffectedDate = pickEarliestDate(
      minAffectedDate,
      tx.transaction_date,
      tx.created_at,
      periodDate
    );

    deltaByAccount.set(
      tx.member_deposit_id,
      (deltaByAccount.get(tx.member_deposit_id) ?? 0) + signedDelta
    );
    totalReversedAmount += amount;

    statements.push(
      env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(tx.id),
      env.DB.prepare('DELETE FROM deposit_transactions WHERE id = ?').bind(tx.id)
    );
  }

  for (const [accId, netDelta] of deltaByAccount.entries()) {
    statements.push(
      env.DB.prepare(
        'UPDATE member_deposits SET balance = MAX(0, balance - ?), updated_at = ? WHERE id = ?'
      ).bind(netDelta, nowIso, accId)
    );
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }

  await executeChunkedBatch(env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(env.DB);

  for (const tx of targets) {
    await writeAuditLog(env.DB, {
      userId: actor.id,
      userEmail: actor.email,
      performerName: actor.full_name,
      tableName: 'deposit_transactions',
      recordId: tx.id,
      entityName: 'deposit_transactions',
      entityId: tx.member_deposit_id,
      action: 'DELETE',
      oldData: tx,
      notes: cancelNotes || tx.notes || tx.description || 'Pembatalan transaksi simpanan',
    });
  }

  const firstAccountId = Array.from(deltaByAccount.keys())[0];
  const updatedAccount = firstAccountId
    ? await env.DB.prepare(
        'SELECT id, member_id, deposit_type_id, balance, updated_at FROM member_deposits WHERE id = ? LIMIT 1'
      )
        .bind(firstAccountId)
        .first()
    : null;

  return jsonResponse(
    {
      success: true,
      deletedCount: targets.length,
      cancelledCount: targets.length,
      reversedAmount: totalReversedAmount,
      deletedIds: targets.map((t) => t.id),
      transactions: targets,
      account: updatedAccount,
    },
    200
  );
};
