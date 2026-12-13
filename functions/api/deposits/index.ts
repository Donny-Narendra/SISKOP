import {
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
} from '../../../src/shared/engines/depositSummaryEngine';
import { jsonResponse } from '../../lib/auth';
import { toIntRupiah } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestGet: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const view = (url.searchParams.get('view') || 'all').trim().toLowerCase();
  const scope = (url.searchParams.get('scope') || '').trim().toLowerCase();
  const isRealtime = (url.searchParams.get('realtime') || '').trim() === '1';
  const memberId = (url.searchParams.get('member_id') || '').trim();
  const depositTypeId = (url.searchParams.get('deposit_type_id') || '').trim();
  const yearParam = url.searchParams.get('period_year') || url.searchParams.get('year');
  const monthParam = url.searchParams.get('period_month') || url.searchParams.get('month');
  const startDate = (url.searchParams.get('start_date') || '').trim();
  const endDate = (url.searchParams.get('end_date') || '').trim();

  const periodYear = yearParam ? Number.parseInt(yearParam, 10) : null;
  const periodMonth = monthParam ? Number.parseInt(monthParam, 10) : null;

  const needAccounts = view === 'all' || view === 'accounts' || view === 'matrix';
  const needTransactions = view === 'all' || view === 'transactions' || view === 'matrix';
  const needTypes = view === 'all' || view === 'matrix';

  let accounts: unknown[] = [];
  let transactions: unknown[] = [];
  let types: unknown[] = [];

  if (needAccounts) {
    const accWhere: string[] = [];
    const accBind: unknown[] = [];

    if (memberId) {
      accWhere.push('md.member_id = ?');
      accBind.push(memberId);
    }
    if (depositTypeId) {
      accWhere.push('md.deposit_type_id = ?');
      accBind.push(depositTypeId);
    }
    if (scope === 'active') {
      accWhere.push(
        "COALESCE(md.status, 'ACTIVE') = 'ACTIVE' AND COALESCE(md.is_terminated, 0) = 0"
      );
    }

    const whereSql = accWhere.length > 0 ? `WHERE ${accWhere.join(' AND ')}` : '';
    const accRes = await env.DB.prepare(
      `SELECT
         md.id,
         md.member_id,
         md.deposit_type_id,
         md.deposit_type_code AS md_deposit_type_code,
         md.balance,
         md.total_in_all_time,
         md.total_out_all_time,
         md.last_paid_period,
         md.custom_monthly_rate,
         md.status,
         md.monthly_summary_json,
         md.yearly_summary_json,
         md.is_terminated,
         md.created_at,
         md.updated_at,
         dt.code AS deposit_type_code,
         dt.name AS deposit_type_name,
         dt.frequency_type,
         dt.default_amount,
         dt.can_be_withdrawn,
         dt.usage_mode,
         a.nrp AS member_nrp,
         a.nama AS member_nama,
         a.satker AS member_satker,
         a.membership_status AS member_status
       FROM member_deposits md
       JOIN deposit_types dt ON dt.id = md.deposit_type_id
       JOIN anggota a ON a.id = md.member_id
       ${whereSql}
       ORDER BY a.nama ASC, dt.name ASC`
    )
      .bind(...accBind)
      .all<Record<string, unknown>>();

    accounts = (accRes.results ?? []).map((row) => {
      const resolvedTypeCode = String(
        row.md_deposit_type_code || row.deposit_type_code || ''
      )
        .trim()
        .toUpperCase();
      const resolvedUsageMode = inferDepositUsageMode(
        resolvedTypeCode,
        typeof row.usage_mode === 'string' ? row.usage_mode : null
      );
      const rawMonthlyJson =
        typeof row.monthly_summary_json === 'string' && row.monthly_summary_json.trim()
          ? row.monthly_summary_json
          : '{}';
      const rawYearlyJson =
        typeof row.yearly_summary_json === 'string' && row.yearly_summary_json.trim()
          ? row.yearly_summary_json
          : '{}';
      const monthlySummary = parseDepositSummaryJson(row.monthly_summary_json);
      const yearlySummary = parseDepositYearlySummaryJson(row.yearly_summary_json);
      const isClosed =
        Number(row.is_terminated) === 1 ||
        String(row.status ?? '').trim().toUpperCase() === 'CLOSED';

      return {
        id: row.id,
        member_id: row.member_id,
        deposit_type_id: row.deposit_type_id,
        deposit_type_code: resolvedTypeCode,
        usage_mode: resolvedUsageMode,
        balance: toIntRupiah(row.balance, 0),
        total_in_all_time: toIntRupiah(row.total_in_all_time, 0),
        total_out_all_time: toIntRupiah(row.total_out_all_time, 0),
        last_paid_period: row.last_paid_period ?? null,
        custom_monthly_rate:
          row.custom_monthly_rate === null || row.custom_monthly_rate === undefined
            ? null
            : toIntRupiah(row.custom_monthly_rate, 0),
        status: isClosed ? 'CLOSED' : 'ACTIVE',
        monthly_summary_json: rawMonthlyJson,
        yearly_summary_json: rawYearlyJson,
        monthly_summary: monthlySummary,
        yearly_summary: yearlySummary,
        is_terminated: Number(row.is_terminated) === 1,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deposit_types: {
          id: row.deposit_type_id,
          code: row.deposit_type_code,
          name: row.deposit_type_name,
          frequency_type: row.frequency_type,
          default_amount: Number(row.default_amount ?? 0),
          can_be_withdrawn: Number(row.can_be_withdrawn) === 1,
          usage_mode: resolvedUsageMode,
        },
        anggota: {
          id: row.member_id,
          nrp: row.member_nrp,
          nama: row.member_nama,
          satker: row.member_satker,
          membership_status: row.member_status,
        },
      };
    });
  }

  if (needTransactions) {
    const txWhere: string[] = [];
    const txBind: unknown[] = [];

    if (memberId) {
      txWhere.push('md.member_id = ?');
      txBind.push(memberId);
    }
    if (depositTypeId) {
      txWhere.push('md.deposit_type_id = ?');
      txBind.push(depositTypeId);
    }
    if (periodYear && Number.isFinite(periodYear)) {
      txWhere.push('COALESCE(dt_tx.period_year, dt_tx.for_year) = ?');
      txBind.push(periodYear);
    }
    if (periodMonth && Number.isFinite(periodMonth)) {
      txWhere.push('COALESCE(dt_tx.period_month, dt_tx.for_month) = ?');
      txBind.push(periodMonth);
    }
    if (startDate) {
      txWhere.push('dt_tx.transaction_date >= ?');
      txBind.push(startDate);
    }
    if (endDate) {
      txWhere.push('dt_tx.transaction_date <= ?');
      txBind.push(endDate);
    }

    const whereSql = txWhere.length > 0 ? `WHERE ${txWhere.join(' AND ')}` : '';
    const txRes = await env.DB.prepare(
      `SELECT
         dt_tx.id,
         dt_tx.member_deposit_id,
         dt_tx.amount,
         dt_tx.transaction_type,
         dt_tx.for_month,
         dt_tx.for_year,
         dt_tx.period_month,
         dt_tx.period_year,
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
         a.nrp AS member_nrp,
         a.nama AS member_nama
       FROM deposit_transactions dt_tx
       JOIN member_deposits md ON md.id = dt_tx.member_deposit_id
       JOIN deposit_types dty ON dty.id = md.deposit_type_id
       JOIN anggota a ON a.id = md.member_id
       ${whereSql}
       ORDER BY dt_tx.transaction_date DESC, dt_tx.created_at DESC`
    )
      .bind(...txBind)
      .all<Record<string, unknown>>();

    transactions = (txRes.results ?? []).map((row) => ({
      ...row,
      amount: Number(row.amount ?? 0),
    }));
  }

  if (needTypes) {
    const typesRes = await env.DB.prepare(
      `SELECT id, code, name, frequency_type, default_amount, can_be_withdrawn, usage_mode, is_active, created_at, updated_at
       FROM deposit_types
       ORDER BY name ASC`
    ).all<Record<string, unknown>>();

    types = (typesRes.results ?? []).map((row) => ({
      ...row,
      default_amount: Number(row.default_amount ?? 0),
      can_be_withdrawn: Number(row.can_be_withdrawn) === 1,
      usage_mode: inferDepositUsageMode(
        typeof row.code === 'string' ? row.code : null,
        typeof row.usage_mode === 'string' ? row.usage_mode : null
      ),
      is_active: Number(row.is_active) === 1,
    }));
  }

  const responseHeaders = isRealtime ? { 'Cache-Control': 'no-store' } : undefined;

  if (view === 'accounts') {
    return jsonResponse({ accounts }, 200, responseHeaders);
  }
  if (view === 'transactions') {
    return jsonResponse({ transactions }, 200, responseHeaders);
  }

  return jsonResponse({ accounts, transactions, types }, 200, responseHeaders);
};
