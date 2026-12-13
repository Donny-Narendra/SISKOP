import { apiFetch } from '../lib/apiClient';
import {
  inferDepositUsageMode,
  type DepositUsageMode,
} from '../shared/engines/depositSummaryEngine';
import { invalidateMasterCache } from '../utils/masterSyncCache';
import { formatIndividualWithdrawalCashFlowDescription } from '../utils/withdrawalCashFlowFormat';

export interface WithdrawableDeposit {
  member_deposit_id: string;
  deposit_type_id: string;
  deposit_name: string;
  deposit_code: string;
  saldo: number;
}

export interface LockedDeposit {
  deposit_type_id: string;
  deposit_name: string;
  deposit_code: string;
  saldo: number;
  usage_mode?: DepositUsageMode;
  lock_reason?: string;
}

interface DepositAccountApiItem {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code?: string | null;
  usage_mode?: DepositUsageMode;
  balance: number;
  status?: string | null;
  is_terminated?: boolean;
  deposit_types?: {
    id: string;
    code: string;
    name: string;
    can_be_withdrawn: boolean;
    usage_mode?: DepositUsageMode;
    is_active?: boolean;
  };
}

interface DepositTypeApiItem {
  id: string;
  code: string;
  name: string;
  can_be_withdrawn: boolean;
  usage_mode?: DepositUsageMode;
  is_active: boolean;
}

export function resolveEffectiveUsageMode(
  dt?: {
    code?: string | null;
    usage_mode?: DepositUsageMode | string | null;
    can_be_withdrawn?: boolean | null;
  } | null
): DepositUsageMode {
  const inferred = inferDepositUsageMode(dt?.code, dt?.usage_mode);
  if (inferred === 'KHUSUS_BELANJA_POS') {
    return 'KHUSUS_BELANJA_POS';
  }
  if (dt && dt.can_be_withdrawn === false) {
    return 'TIDAK_DITARIK';
  }
  return inferred;
}

export async function getWithdrawableSavings(memberId: string): Promise<WithdrawableDeposit[]> {
  const res = await apiFetch<{ accounts?: DepositAccountApiItem[] }>(
    `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}&realtime=1`,
    { method: 'GET' }
  );

  const accounts = res?.accounts || [];
  return accounts
    .filter((acc) => {
      if (acc.is_terminated || String(acc.status || '').toUpperCase() === 'CLOSED') {
        return false;
      }
      if (!acc.deposit_types?.can_be_withdrawn) {
        return false;
      }
      if (Number(acc.balance ?? 0) <= 0) {
        return false;
      }
      const usageMode = resolveEffectiveUsageMode({
        code: acc.deposit_types?.code ?? acc.deposit_type_code,
        usage_mode: acc.deposit_types?.usage_mode ?? acc.usage_mode,
        can_be_withdrawn: acc.deposit_types?.can_be_withdrawn,
      });
      return usageMode !== 'KHUSUS_BELANJA_POS' && usageMode !== 'TIDAK_DITARIK';
    })
    .map((acc) => ({
      member_deposit_id: acc.id,
      deposit_type_id: acc.deposit_type_id,
      deposit_name: acc.deposit_types?.name || '',
      deposit_code: acc.deposit_types?.code || acc.deposit_type_code || '',
      saldo: Number(acc.balance ?? 0),
    }));
}

export async function getLockedSavings(memberId: string): Promise<LockedDeposit[]> {
  const res = await apiFetch<{
    accounts?: DepositAccountApiItem[];
    types?: DepositTypeApiItem[];
  }>(`/api/deposits?view=all&member_id=${encodeURIComponent(memberId)}&realtime=1`, {
    method: 'GET',
  });

  const accounts = res?.accounts || [];
  const rawTypes: DepositTypeApiItem[] = Array.isArray(res?.types)
    ? res.types
    : Array.from(
        new Map(
          accounts
            .map((acc) => acc.deposit_types)
            .filter((dt): dt is NonNullable<DepositAccountApiItem['deposit_types']> =>
              Boolean(dt?.id)
            )
            .map((dt) => [
              dt.id,
              {
                id: dt.id,
                code: dt.code,
                name: dt.name,
                can_be_withdrawn: dt.can_be_withdrawn,
                usage_mode: dt.usage_mode,
                is_active: dt.is_active ?? true,
              },
            ])
        ).values()
      );

  const types = rawTypes.filter((t) => {
    if (t.is_active === false) return false;
    const usageMode = resolveEffectiveUsageMode(t);
    return (
      !t.can_be_withdrawn ||
      usageMode === 'KHUSUS_BELANJA_POS' ||
      usageMode === 'TIDAK_DITARIK'
    );
  });

  return types.map((dt) => {
    const acc = accounts.find((a) => a.deposit_type_id === dt.id);
    const usageMode = resolveEffectiveUsageMode({
      code: dt.code ?? acc?.deposit_type_code,
      usage_mode: dt.usage_mode ?? acc?.usage_mode,
      can_be_withdrawn: dt.can_be_withdrawn,
    });
    const lockReason =
      usageMode === 'KHUSUS_BELANJA_POS'
        ? 'Khusus Belanja di Kasir POS (tidak dapat ditarik tunai reguler, kecuali saat kliring pengunduran diri).'
        : 'Tidak dapat ditarik tunai secara reguler (hanya dapat dicairkan saat kliring pengunduran diri).';

    return {
      deposit_type_id: dt.id,
      deposit_name: dt.name,
      deposit_code: dt.code,
      saldo: Number(acc?.balance ?? 0),
      usage_mode: usageMode,
      lock_reason: lockReason,
    };
  });
}

export interface WithdrawalPayload {
  member_deposit_id: string;
  amount: number;
  payment_method: 'transfer' | 'tunai' | string;
  description?: string;
  reference_no?: string;
  notes?: string;
  created_by?: string | null;
  jenisSimpananLabel?: string;
  depositTypeCode?: string;
  namaAnggota?: string;
  nrpAnggota?: string;
}

export async function withdrawSavings(payload: WithdrawalPayload) {
  const receiptNumber =
    payload.reference_no?.trim() ||
    `KS-${Date.now().toString().slice(-8)}`;
  const notes = payload.notes || payload.description || 'Pencairan simpanan anggota';
  const desc =
    payload.description ||
    formatIndividualWithdrawalCashFlowDescription({
      depositTypeName: payload.jenisSimpananLabel,
      depositTypeCode: payload.depositTypeCode,
      memberNrp: payload.nrpAnggota,
      memberName: payload.namaAnggota,
      amount: payload.amount,
    });

  const res = await apiFetch<{
    success?: boolean;
    transaction?: { id: string; reference_no?: string | null };
  }>('/api/deposits/transactions', {
    method: 'POST',
    body: JSON.stringify({
      member_deposit_id: payload.member_deposit_id,
      amount: Number(payload.amount),
      transaction_type: 'withdrawal',
      payment_method: payload.payment_method || 'tunai',
      reference_no: receiptNumber,
      description: desc,
      notes,
    }),
  });

  await invalidateMasterCache('member_deposits');

  return {
    ...(res.transaction || {}),
    id: res.transaction?.id,
    reference_no: res.transaction?.reference_no || receiptNumber,
  };
}
