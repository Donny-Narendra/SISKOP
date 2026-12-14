import type { ClearanceDeficitMode } from '../../../src/shared/engines/clearanceEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  ClearanceHttpError,
  executeMemberAtomicClearance,
} from '../../lib/clearanceEngineD1';
import { parseJsonBody } from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

function resolveDeficitMode(body: Record<string, unknown>): {
  deficitMode: ClearanceDeficitMode | null;
  error?: string;
} {
  const rawDeficitMode = body.deficit_mode ?? body.deficitMode;
  if (
    rawDeficitMode !== undefined &&
    rawDeficitMode !== null &&
    String(rawDeficitMode).trim() !== ''
  ) {
    const upper = String(rawDeficitMode).trim().toUpperCase();
    if (upper === 'PAY_NOW' || upper === 'INSTALLMENT') {
      return { deficitMode: upper };
    }
    return {
      deficitMode: null,
      error: 'Parameter deficit_mode harus bernilai "PAY_NOW" atau "INSTALLMENT".',
    };
  }

  const rawLegacyMode = body.mode;
  if (
    rawLegacyMode !== undefined &&
    rawLegacyMode !== null &&
    String(rawLegacyMode).trim() !== ''
  ) {
    const lower = String(rawLegacyMode).trim().toLowerCase();
    if (lower === 'instant_payoff' || lower === 'pay_now') {
      return { deficitMode: 'PAY_NOW' };
    }
    if (lower === 'debtor_transition' || lower === 'installment') {
      return { deficitMode: 'INSTALLMENT' };
    }
    return {
      deficitMode: null,
      error:
        'Mode kliring harus bernilai "PAY_NOW"/"INSTALLMENT" atau "instant_payoff"/"debtor_transition".',
    };
  }

  return { deficitMode: null };
}

export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { request, env, data } = context;
  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const memberId = String(body.member_id ?? body.memberId ?? '').trim();
  if (!memberId) {
    return jsonResponse(
      { error: 'Parameter member_id wajib diisi.', code: 'MEMBER_ID_REQUIRED' },
      400
    );
  }

  const { deficitMode, error: deficitModeError } = resolveDeficitMode(body);
  if (deficitModeError) {
    return jsonResponse(
      { error: deficitModeError, code: 'INVALID_DEFICIT_MODE' },
      400
    );
  }

  const rawSettlementDate = body.settlement_date ?? body.settlementDate;
  if (
    rawSettlementDate !== undefined &&
    rawSettlementDate !== null &&
    typeof rawSettlementDate !== 'string'
  ) {
    return jsonResponse(
      {
        error: 'Tanggal kliring (settlement_date) harus berupa teks YYYY-MM-DD.',
        code: 'INVALID_SETTLEMENT_DATE',
      },
      400
    );
  }
  const settlementDate =
    typeof rawSettlementDate === 'string' && rawSettlementDate.trim()
      ? rawSettlementDate.trim()
      : null;

  const rawDueDate = body.due_date ?? body.dueDate;
  if (
    rawDueDate !== undefined &&
    rawDueDate !== null &&
    typeof rawDueDate !== 'string'
  ) {
    return jsonResponse(
      {
        error: 'Tanggal jatuh tempo (due_date) harus berupa teks YYYY-MM-DD.',
        code: 'DUE_DATE_REQUIRED',
      },
      400
    );
  }
  const dueDate =
    typeof rawDueDate === 'string' && rawDueDate.trim() ? rawDueDate.trim() : null;

  const rawPaymentMethod = body.payment_method ?? body.paymentMethod;
  const paymentMethod =
    typeof rawPaymentMethod === 'string' && rawPaymentMethod.trim()
      ? rawPaymentMethod.trim()
      : null;

  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;

  const rawSettlementRef = body.settlement_ref ?? body.settlementRef;
  const settlementRef =
    typeof rawSettlementRef === 'string' && rawSettlementRef.trim()
      ? rawSettlementRef.trim()
      : null;

  try {
    const result = await executeMemberAtomicClearance(env.DB, {
      memberId,
      settlementDate,
      deficitMode,
      dueDate,
      paymentMethod,
      notes,
      processedBy: data.user?.id ?? null,
      settlementRef,
    });

    return jsonResponse({
      success: true,
      settlement: result.settlement,
      settlement_type: result.settlement_type,
      membership_status: result.membership_status,
      residual_credit_id: result.residual_credit_id,
      shu_frozen: result.shu_frozen,
      sisa_kliring_cycle: result.sisa_kliring_cycle,
      cash_flow_recorded: result.cash_flow_recorded,
      cash_flow_direction: result.cash_flow_direction,
      cash_flow_amount: result.cash_flow_amount,
      cash_flow_category: result.cash_flow_category,
      waterfall: result.waterfall,
      closed_deposits_count: result.closed_deposits_count,
      closed_loans_count: result.closed_loans_count,
      closed_flexible_credits_count: result.closed_flexible_credits_count,
      total_hak: result.settlement.total_savings,
      total_kewajiban: result.settlement.total_obligations,
      net_settlement: result.settlement.net_amount,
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
