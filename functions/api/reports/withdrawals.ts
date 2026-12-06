import { jsonResponse } from '../../lib/auth';
import type { AppPagesFunction } from '../../lib/types';

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
  can_be_withdrawn: number;
}

interface WithdrawalTxRow {
  id: string;
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  transaction_date: string | null;
  payment_method: string | null;
  reference_no: string | null;
  reference_id: string | null;
  description: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  member_id: string | null;
  deposit_type_id: string | null;
  deposit_type_code: string | null;
  deposit_type_name: string | null;
  member_nama: string | null;
  member_nrp: string | null;
  member_tanggal_lahir: string | null;
  member_bank_name: string | null;
  member_bank_account_number: string | null;
  member_status: string | null;
}

interface ActiveLoanAggRow {
  member_id: string;
  active_count: number;
  total_balance: number;
}

const ACTIVE_LOAN_STATUSES_SQL = "('active', 'approved', 'berjalan', 'disbursed')";

function normalizeDateFilter(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('T')) {
    return trimmed.slice(0, 10);
  }
  return trimmed.slice(0, 10);
}

/**
 * GET /api/reports/withdrawals
 * Mengembalikan jenis simpanan, daftar transaksi penarikan/terminasi (JOIN rekening, jenis simpanan, dan anggota),
 * serta ringkasan kewajiban pinjaman aktif per anggota dari Cloudflare D1.
 */
export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const view = (url.searchParams.get('view') || '').trim().toLowerCase();
  const startDate = normalizeDateFilter(url.searchParams.get('start_date') || '');
  const endDate = normalizeDateFilter(url.searchParams.get('end_date') || '');
  const depositTypeId = (url.searchParams.get('deposit_type_id') || '').trim();
  const transactionTypeParam = (url.searchParams.get('transaction_type') || '').trim().toLowerCase();

  const depositTypesQuery = env.DB.prepare(
    `SELECT id, code, name, can_be_withdrawn
     FROM deposit_types
     ORDER BY name ASC`
  ).all<DepositTypeRow>();

  if (view === 'types') {
    const typesRes = await depositTypesQuery;
    const depositTypes = (typesRes.results ?? []).map((dt) => ({
      id: dt.id,
      code: dt.code,
      name: dt.name,
      can_be_withdrawn: Number(dt.can_be_withdrawn) === 1,
    }));

    return jsonResponse(
      {
        depositTypes,
        transactions: [],
        activeLoansByMember: {},
      },
      200
    );
  }

  const whereClauses: string[] = [];
  const bindings: unknown[] = [];

  if (transactionTypeParam === 'termination') {
    whereClauses.push("LOWER(dt_tx.transaction_type) = 'termination'");
  } else if (transactionTypeParam === 'withdrawal') {
    whereClauses.push("LOWER(dt_tx.transaction_type) = 'withdrawal'");
  } else {
    whereClauses.push("LOWER(dt_tx.transaction_type) IN ('withdrawal', 'termination')");
  }

  const effectiveDateExpr =
    "substr(COALESCE(NULLIF(TRIM(dt_tx.transaction_date), ''), dt_tx.created_at), 1, 10)";

  if (startDate) {
    whereClauses.push(`${effectiveDateExpr} >= ?`);
    bindings.push(startDate);
  }
  if (endDate) {
    whereClauses.push(`${effectiveDateExpr} <= ?`);
    bindings.push(endDate);
  }
  if (depositTypeId && depositTypeId.toLowerCase() !== 'all') {
    whereClauses.push('md.deposit_type_id = ?');
    bindings.push(depositTypeId);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  const transactionsQuery = env.DB.prepare(
    `SELECT
       dt_tx.id,
       dt_tx.member_deposit_id,
       dt_tx.amount,
       dt_tx.transaction_type,
       dt_tx.transaction_date,
       dt_tx.payment_method,
       dt_tx.reference_no,
       dt_tx.reference_id,
       dt_tx.description,
       dt_tx.notes,
       dt_tx.created_by,
       dt_tx.created_at,
       md.member_id,
       md.deposit_type_id,
       dty.code AS deposit_type_code,
       dty.name AS deposit_type_name,
       a.nama AS member_nama,
       a.nrp AS member_nrp,
       a.tanggal_lahir AS member_tanggal_lahir,
       a.bank_name AS member_bank_name,
       a.bank_account_number AS member_bank_account_number,
       a.status AS member_status
     FROM deposit_transactions dt_tx
     LEFT JOIN member_deposits md ON md.id = dt_tx.member_deposit_id
     LEFT JOIN deposit_types dty ON dty.id = md.deposit_type_id
     LEFT JOIN anggota a ON a.id = md.member_id
     ${whereSql}
     ORDER BY ${effectiveDateExpr} DESC, dt_tx.created_at DESC`
  )
    .bind(...bindings)
    .all<WithdrawalTxRow>();

  const activeLoansQuery = env.DB.prepare(
    `SELECT
       member_id,
       COUNT(*) AS active_count,
       COALESCE(SUM(sisa_pinjaman), 0) AS total_balance
     FROM loans
     WHERE LOWER(status) IN ${ACTIVE_LOAN_STATUSES_SQL}
       AND sisa_pinjaman > 0
     GROUP BY member_id`
  ).all<ActiveLoanAggRow>();

  const [typesRes, txRes, loansRes] = await Promise.all([
    depositTypesQuery,
    transactionsQuery,
    activeLoansQuery,
  ]);

  const depositTypes = (typesRes.results ?? []).map((dt) => ({
    id: dt.id,
    code: dt.code,
    name: dt.name,
    can_be_withdrawn: Number(dt.can_be_withdrawn) === 1,
  }));

  const transactions = (txRes.results ?? []).map((row) => ({
    id: row.id,
    member_deposit_id: row.member_deposit_id,
    amount: Number(row.amount ?? 0),
    transaction_type: row.transaction_type,
    transaction_date: row.transaction_date,
    payment_method: row.payment_method,
    reference_no: row.reference_no,
    reference_id: row.reference_id,
    description: row.description,
    notes: row.notes,
    created_by: row.created_by,
    created_at: row.created_at,
    member_id: row.member_id ?? '',
    deposit_type_id: row.deposit_type_id ?? '',
    deposit_type_code: row.deposit_type_code ?? null,
    deposit_type_name: row.deposit_type_name ?? null,
    member_name: row.member_nama ?? null,
    member_nrp: row.member_nrp ?? null,
    tanggal_lahir: row.member_tanggal_lahir ?? null,
    bank_name: row.member_bank_name ?? null,
    bank_account_number: row.member_bank_account_number ?? null,
    member_status: row.member_status ?? null,
  }));

  const activeLoansByMember: Record<string, { count: number; totalBalance: number }> = {};
  for (const row of loansRes.results ?? []) {
    const memberId = String(row.member_id || '').trim();
    if (!memberId) continue;
    const count = Number(row.active_count ?? 0);
    const totalBalance = Number(row.total_balance ?? 0);
    if (count > 0 && totalBalance > 0) {
      activeLoansByMember[memberId] = { count, totalBalance };
    }
  }

  return jsonResponse(
    {
      depositTypes,
      transactions,
      activeLoansByMember,
    },
    200
  );
};
