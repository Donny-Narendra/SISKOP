import { writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface ImportRowInput {
  member_id?: unknown;
  nrp?: unknown;
  deposit_type_id?: unknown;
  deposit_type_code?: unknown;
  amount?: unknown;
  period_year?: unknown;
  period_month?: unknown;
  for_year?: unknown;
  for_month?: unknown;
  transaction_date?: unknown;
  payment_method?: unknown;
  reference_no?: unknown;
  description?: unknown;
  notes?: unknown;
}

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const mode =
    typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'salary_deduction';
  const recordCashFlow = body.record_cash_flow !== false;
  const rawRows = Array.isArray(body.rows)
    ? (body.rows as ImportRowInput[])
    : Array.isArray(body.items)
      ? (body.items as ImportRowInput[])
      : null;

  if (!rawRows || rawRows.length === 0) {
    return jsonResponse({ error: 'Field rows/items wajib berupa array tidak kosong.' }, 400);
  }

  const [membersRes, typesRes, existingAccountsRes] = await Promise.all([
    env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<{
      id: string;
      nrp: string;
      nama: string;
    }>(),
    env.DB.prepare('SELECT id, code, name FROM deposit_types').all<{
      id: string;
      code: string;
      name: string;
    }>(),
    env.DB.prepare('SELECT id, member_id, deposit_type_id FROM member_deposits').all<{
      id: string;
      member_id: string;
      deposit_type_id: string;
    }>(),
  ]);

  const memberById = new Map<string, { id: string; nrp: string; nama: string }>();
  const memberByNrp = new Map<string, { id: string; nrp: string; nama: string }>();
  for (const m of membersRes.results ?? []) {
    memberById.set(m.id, m);
    memberByNrp.set(m.nrp.trim(), m);
  }

  const typeById = new Map<string, { id: string; code: string; name: string }>();
  const typeByCode = new Map<string, { id: string; code: string; name: string }>();
  for (const t of typesRes.results ?? []) {
    typeById.set(t.id, t);
    typeByCode.set(t.code.trim().toUpperCase(), t);
  }

  const accountByPair = new Map<string, string>();
  for (const acc of existingAccountsRes.results ?? []) {
    accountByPair.set(`${acc.member_id}:${acc.deposit_type_id}`, acc.id);
  }

  const nowIso = new Date().toISOString();
  const cashFlowCategory =
    mode === 'opening_balance' ? 'SALDO_AWAL_SIMPANAN' : 'SIMPANAN';
  const defaultPaymentMethod =
    mode === 'opening_balance' ? 'saldo_awal' : 'potong_gaji';

  const createAccountStatements: D1PreparedStatement[] = [];
  const txStatements: D1PreparedStatement[] = [];
  const errors: string[] = [];
  let importedCount = 0;
  let totalAmount = 0;

  for (let i = 0; i < rawRows.length; i++) {
    const row = rawRows[i];
    const amount = toIntRupiah(row.amount, 0);
    if (amount <= 0) {
      continue;
    }

    const memberIdInput = typeof row.member_id === 'string' ? row.member_id.trim() : '';
    const nrpInput = typeof row.nrp === 'string' ? row.nrp.trim() : '';
    const member =
      (memberIdInput ? memberById.get(memberIdInput) : undefined) ??
      (nrpInput ? memberByNrp.get(nrpInput) : undefined);

    if (!member) {
      errors.push(`Baris #${i + 1}: Anggota tidak ditemukan (${nrpInput || memberIdInput || '-'}).`);
      continue;
    }

    const dtIdInput = typeof row.deposit_type_id === 'string' ? row.deposit_type_id.trim() : '';
    const dtCodeInput =
      typeof row.deposit_type_code === 'string' ? row.deposit_type_code.trim().toUpperCase() : '';
    const depositType =
      (dtIdInput ? typeById.get(dtIdInput) : undefined) ??
      (dtCodeInput ? typeByCode.get(dtCodeInput) : undefined);

    if (!depositType) {
      errors.push(
        `Baris #${i + 1}: Jenis simpanan tidak ditemukan (${dtCodeInput || dtIdInput || '-'}).`
      );
      continue;
    }

    const pairKey = `${member.id}:${depositType.id}`;
    let accountId = accountByPair.get(pairKey);
    if (!accountId) {
      accountId = crypto.randomUUID();
      accountByPair.set(pairKey, accountId);
      createAccountStatements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO member_deposits (
             id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 0, ?, ?)`
        ).bind(accountId, member.id, depositType.id, nowIso, nowIso)
      );
    }

    const rawYear = row.period_year ?? row.for_year;
    const rawMonth = row.period_month ?? row.for_month;
    const periodYear = rawYear !== undefined && rawYear !== null && rawYear !== '' ? Math.trunc(Number(rawYear)) : null;
    const periodMonth = rawMonth !== undefined && rawMonth !== null && rawMonth !== '' ? Math.trunc(Number(rawMonth)) : null;

    let transactionDate: string;
    if (periodYear && periodMonth && periodMonth >= 1 && periodMonth <= 12) {
      transactionDate = getEffectivePeriodDateIso(periodYear, periodMonth);
    } else if (
      typeof row.transaction_date === 'string' &&
      /^\d{4}-\d{2}-\d{2}/.test(row.transaction_date.trim())
    ) {
      transactionDate = row.transaction_date.trim().slice(0, 10);
    } else {
      transactionDate = getTodayJakartaIso();
    }

    const paymentMethod =
      typeof row.payment_method === 'string' && row.payment_method.trim()
        ? row.payment_method.trim()
        : defaultPaymentMethod;
    const referenceNo =
      typeof row.reference_no === 'string' && row.reference_no.trim()
        ? row.reference_no.trim()
        : null;
    const description =
      typeof row.description === 'string' && row.description.trim()
        ? row.description.trim()
        : mode === 'opening_balance'
          ? `Saldo Awal ${depositType.name} - ${member.nama}`
          : `Impor Potong Gaji ${depositType.name} - ${member.nama}`;
    const notes =
      typeof row.notes === 'string' && row.notes.trim() ? row.notes.trim() : null;

    const txId = crypto.randomUUID();

    txStatements.push(
      env.DB.prepare(
        'UPDATE member_deposits SET balance = balance + ?, updated_at = ? WHERE id = ?'
      ).bind(amount, nowIso, accountId),
      env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           for_month, for_year, period_month, period_year,
           transaction_date, payment_method, reference_no,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        description,
        notes,
        data.user.id,
        nowIso
      )
    );

    if (recordCashFlow) {
      txStatements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          amount,
          cashFlowCategory,
          txId,
          description,
          transactionDate,
          data.user.id,
          nowIso
        )
      );
    }

    importedCount += 1;
    totalAmount += amount;
  }

  if (createAccountStatements.length > 0) {
    await executeChunkedBatch(env.DB, createAccountStatements, 40);
  }
  if (txStatements.length > 0) {
    await executeChunkedBatch(env.DB, txStatements, 40);
  }

  await writeAuditLog(env.DB, {
    userId: data.user.id,
    userEmail: data.user.email,
    performerName: data.user.full_name,
    tableName: 'deposit_transactions',
    recordId: `import-${mode}`,
    action: 'BATCH_IMPORT_DEPOSITS',
    newData: { mode, importedCount, totalAmount, failedCount: errors.length },
    notes: `Impor massal simpanan (${mode}): ${importedCount} transaksi, total Rp ${totalAmount.toLocaleString('id-ID')}`,
  });

  return jsonResponse(
    {
      success: true,
      mode,
      importedCount,
      totalAmount,
      failedCount: errors.length,
      errors,
    },
    200
  );
};
