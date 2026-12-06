import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  status: string;
  membership_status: string;
  tgl_keluar_anggota: string | null;
}

interface MemberDepositJoinRow {
  member_deposit_id: string;
  cached_balance: number;
  deposit_type_id: string;
  deposit_code: string;
  deposit_name: string;
  can_be_withdrawn: number;
  is_active: number;
}

interface DepositTxMiniRow {
  member_deposit_id: string;
  transaction_type: string;
  amount: number;
}

interface ActiveLoanAggregateRow {
  id: string;
  loan_number: string | null;
  purpose: string | null;
  notes: string | null;
  amount: number;
  principal_amount: number;
  tenor: number;
  status: string;
  total_paid: number;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const memberId = (url.searchParams.get('member_id') || url.searchParams.get('memberId') || '').trim();
  if (!memberId) {
    return jsonResponse({ error: 'Parameter member_id wajib diisi.' }, 400);
  }

  const [member, depositsRes, depositTxRes, loansRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, nrp, nama, satker, status, membership_status, tgl_keluar_anggota
       FROM anggota
       WHERE id = ?
       LIMIT 1`
    )
      .bind(memberId)
      .first<MemberRow>(),
    env.DB.prepare(
      `SELECT
         md.id AS member_deposit_id,
         md.balance AS cached_balance,
         dt.id AS deposit_type_id,
         dt.code AS deposit_code,
         dt.name AS deposit_name,
         dt.can_be_withdrawn,
         dt.is_active
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       WHERE md.member_id = ?
       ORDER BY dt.name ASC`
    )
      .bind(memberId)
      .all<MemberDepositJoinRow>(),
    env.DB.prepare(
      `SELECT dt.member_deposit_id, dt.transaction_type, dt.amount
       FROM deposit_transactions dt
       JOIN member_deposits md ON md.id = dt.member_deposit_id
       WHERE md.member_id = ?`
    )
      .bind(memberId)
      .all<DepositTxMiniRow>(),
    env.DB.prepare(
      `SELECT
         l.id,
         l.loan_number,
         l.purpose,
         l.notes,
         l.amount,
         l.principal_amount,
         l.tenor,
         l.status,
         COALESCE(SUM(CASE WHEN lr.amount_paid > 0 THEN lr.amount_paid ELSE 0 END), 0) AS total_paid
       FROM loans l
       LEFT JOIN loan_repayments lr ON lr.loan_id = l.id
       WHERE l.member_id = ?
         AND LOWER(l.status) IN ('approved', 'active', 'berjalan', 'disbursed')
       GROUP BY l.id, l.loan_number, l.purpose, l.notes, l.amount, l.principal_amount, l.tenor, l.status
       ORDER BY l.created_at ASC`
    )
      .bind(memberId)
      .all<ActiveLoanAggregateRow>(),
  ]);

  if (!member) {
    return jsonResponse({ error: 'Data anggota tidak ditemukan.' }, 404);
  }

  const txStatsByDepositId = new Map<string, { count: number; net: number }>();
  for (const tx of depositTxRes.results ?? []) {
    const stat = txStatsByDepositId.get(tx.member_deposit_id) ?? { count: 0, net: 0 };
    const amt = toIntRupiah(tx.amount, 0);
    stat.count += 1;
    if (String(tx.transaction_type || '').toLowerCase() === 'deposit') {
      stat.net += amt;
    } else {
      stat.net -= amt;
    }
    txStatsByDepositId.set(tx.member_deposit_id, stat);
  }

  const deposit_details: Array<{
    deposit_name: string;
    can_be_withdrawn: boolean;
    total_amount: number;
  }> = [];

  for (const md of depositsRes.results ?? []) {
    const stat = txStatsByDepositId.get(md.member_deposit_id);
    const realBalance =
      stat && stat.count > 0
        ? Math.max(0, stat.net)
        : Math.max(0, toIntRupiah(md.cached_balance, 0));

    const codeUpper = String(md.deposit_code || '').trim().toUpperCase();
    const nameLower = String(md.deposit_name || '').trim().toLowerCase();
    const isCorePokok = codeUpper === 'POKOK' || nameLower.includes('pokok');
    const isActiveType = Number(md.is_active ?? 1) !== 0;

    if (realBalance > 0 || isCorePokok || isActiveType) {
      deposit_details.push({
        deposit_name: md.deposit_name || 'Unknown',
        can_be_withdrawn: Number(md.can_be_withdrawn) === 1,
        total_amount: realBalance,
      });
    }
  }

  const loan_details = (loansRes.results ?? []).map((l) => {
    const rawPrincipal =
      toIntRupiah(l.principal_amount, 0) > 0
        ? toIntRupiah(l.principal_amount, 0)
        : toIntRupiah(l.amount, 0);
    const principal_amount = Math.max(0, Math.abs(rawPrincipal));
    const total_paid = Math.max(0, Math.abs(toIntRupiah(l.total_paid, 0)));
    const remaining_balance = Math.max(0, principal_amount - total_paid);

    return {
      loan_id: l.id,
      loan_number: l.loan_number ?? null,
      purpose: l.purpose || l.notes || '-',
      principal_amount,
      tenor: toIntRupiah(l.tenor, 0),
      total_paid,
      remaining_balance,
    };
  });

  const total_hak = deposit_details.reduce((sum, d) => sum + d.total_amount, 0);
  const total_kewajiban = Math.max(
    0,
    loan_details.reduce((sum, l) => sum + Math.abs(l.remaining_balance), 0)
  );
  const net_settlement = total_hak - total_kewajiban;

  return jsonResponse({
    member_id: memberId,
    total_hak,
    total_kewajiban,
    net_settlement,
    deposit_details,
    loan_details,
    member,
  });
};
