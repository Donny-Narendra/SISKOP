import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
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

    await env.DB.batch([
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
    ]);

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

    const txId = crypto.randomUUID();
    const cashFlowId = crypto.randomUUID();

    statements.push(
      env.DB.prepare(
        'UPDATE member_deposits SET balance = balance + ?, updated_at = ? WHERE id = ?'
      ).bind(amount, nowIso, accountId),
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
        nowIso
      ),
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
        description,
        transactionDate,
        data.user.id,
        nowIso
      )
    );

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
    });
  }

  await env.DB.batch(statements);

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
