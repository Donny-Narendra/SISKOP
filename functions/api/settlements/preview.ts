import { jsonResponse } from '../../lib/auth';
import {
  ClearanceHttpError,
  loadMember3EngineClearancePreview,
} from '../../lib/clearanceEngineD1';
import type { AppPagesFunction } from '../../lib/types';

export const onRequestGet: AppPagesFunction = async (context) => {
  const { request, env, data } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const url = new URL(request.url);
  const memberId = (
    url.searchParams.get('member_id') ||
    url.searchParams.get('memberId') ||
    ''
  ).trim();

  if (!memberId) {
    return jsonResponse(
      { error: 'Parameter member_id wajib diisi.', code: 'MEMBER_ID_REQUIRED' },
      400
    );
  }

  const asOfDateRaw =
    url.searchParams.get('as_of_date') ||
    url.searchParams.get('asOfDate') ||
    url.searchParams.get('settlement_date') ||
    null;

  try {
    const preview = await loadMember3EngineClearancePreview(
      env.DB,
      memberId,
      asOfDateRaw
    );

    const deposit_details = preview.deposits.map((d) => ({
      id: d.id,
      deposit_type_id: d.deposit_type_id,
      deposit_code: d.deposit_type_code,
      usage_mode: d.usage_mode,
      deposit_name: d.deposit_type_name,
      can_be_withdrawn: d.can_be_withdrawn,
      status: d.status,
      total_amount: d.balance,
    }));

    const loan_details = preview.loans.map((l) => ({
      loan_id: l.id,
      loan_number: l.loan_number,
      loan_type_code: l.loan_type_code,
      loan_type_name: l.loan_type_name,
      approval_date: l.approval_date,
      purpose: l.purpose || '-',
      principal_amount: l.principal_amount,
      tenor: l.tenor_months,
      total_paid: l.paid_principal,
      remaining_balance: l.remaining_principal,
      paid_terms_count: l.paid_terms_count,
      next_unpaid_period: l.next_unpaid_period,
    }));

    const flexible_credit_details = preview.flexible_credits.map((fc) => ({
      id: fc.id,
      credit_type: fc.credit_type,
      opened_date: fc.opened_date,
      due_date: fc.due_date,
      total_principal_accumulated: fc.total_principal_accumulated,
      total_paid: fc.total_paid,
      remaining_balance: fc.remaining_balance,
      addition_count: fc.addition_count,
      installment_count: fc.installment_count,
      is_overdue: fc.is_overdue,
    }));

    const shu_preview = {
      shu_eligible_year: preview.shu_eligible_year,
      shu_status: 'PENDING_RAT' as const,
      basis_savings: preview.shu_basis_savings,
      basis_usaha: preview.shu_basis_usaha,
      estimated_shu_note: preview.estimated_shu_note,
    };

    return jsonResponse({
      member_id: preview.member.id,
      total_hak: preview.total_savings,
      total_kewajiban: preview.total_obligations,
      net_settlement: preview.selisih,
      deposit_details,
      loan_details,
      member: preview.member,
      as_of_date: preview.as_of_date,
      clearance_year: preview.clearance_year,
      already_cleared: preview.already_cleared,
      position: preview.position,
      total_savings: preview.total_savings,
      total_loans: preview.total_loans,
      total_flexible_credits: preview.total_flexible_credits,
      total_obligations: preview.total_obligations,
      selisih: preview.selisih,
      abs_selisih: preview.abs_selisih,
      flexible_credit_details,
      shu_preview,
      waterfall_preview: preview.waterfall_preview,
    });
  } catch (err) {
    if (err instanceof ClearanceHttpError) {
      return jsonResponse(
        {
          error: err.message,
          code: err.code,
          ...(err.details ? { details: err.details } : {}),
        },
        err.status
      );
    }
    throw err;
  }
};
