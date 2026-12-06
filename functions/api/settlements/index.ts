import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

interface ClearanceLogJoinRow {
  id: string;
  anggota_id: string;
  settlement_type: 'INSTANT_PAYOFF' | 'TRANSFERRED_TO_DEBTOR' | 'SURPLUS_PAYOUT';
  total_savings: number;
  total_loans: number;
  net_amount: number;
  payment_method: string | null;
  notes: string | null;
  processed_by: string | null;
  created_at: string;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_status: string | null;
  member_membership_status: string | null;
  member_tgl_keluar_anggota: string | null;
}

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const memberId = (url.searchParams.get('member_id') || url.searchParams.get('memberId') || '').trim();
  const settlementType = (url.searchParams.get('settlement_type') || '').trim().toUpperCase();

  if (
    settlementType &&
    settlementType !== 'INSTANT_PAYOFF' &&
    settlementType !== 'TRANSFERRED_TO_DEBTOR' &&
    settlementType !== 'SURPLUS_PAYOUT'
  ) {
    return jsonResponse({ error: 'Parameter settlement_type tidak valid.' }, 400);
  }

  const whereClauses: string[] = [];
  const params: unknown[] = [];

  if (memberId) {
    whereClauses.push('mcl.anggota_id = ?');
    params.push(memberId);
  }
  if (settlementType) {
    whereClauses.push('mcl.settlement_type = ?');
    params.push(settlementType);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sql = `SELECT
      mcl.id, mcl.anggota_id, mcl.settlement_type, mcl.total_savings, mcl.total_loans,
      mcl.net_amount, mcl.payment_method, mcl.notes, mcl.processed_by, mcl.created_at,
      a.nrp AS member_nrp, a.nama AS member_nama, a.satker AS member_satker,
      a.status AS member_status, a.membership_status AS member_membership_status,
      a.tgl_keluar_anggota AS member_tgl_keluar_anggota
    FROM member_clearance_logs mcl
    LEFT JOIN anggota a ON a.id = mcl.anggota_id
    ${whereSql}
    ORDER BY mcl.created_at DESC`;

  const res = await env.DB.prepare(sql)
    .bind(...params)
    .all<ClearanceLogJoinRow>();

  const logs = (res.results ?? []).map((row) => ({
    id: row.id,
    anggota_id: row.anggota_id,
    settlement_type: row.settlement_type,
    total_savings: toIntRupiah(row.total_savings, 0),
    total_loans: toIntRupiah(row.total_loans, 0),
    net_amount: toIntRupiah(row.net_amount, 0),
    payment_method: row.payment_method ?? null,
    notes: row.notes ?? null,
    processed_by: row.processed_by ?? null,
    created_at: row.created_at,
    anggota: row.member_nama
      ? {
          id: row.anggota_id,
          nrp: row.member_nrp ?? '',
          nama: row.member_nama,
          satker: row.member_satker ?? null,
          status: row.member_status ?? null,
          membership_status: row.member_membership_status ?? null,
          tgl_keluar_anggota: row.member_tgl_keluar_anggota ?? null,
        }
      : null,
  }));

  return jsonResponse({ logs });
};
