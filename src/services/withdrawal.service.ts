import { apiFetch } from '../lib/apiClient';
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
}

interface DepositAccountApiItem {
  id: string;
  member_id: string;
  deposit_type_id: string;
  balance: number;
  deposit_types?: {
    id: string;
    code: string;
    name: string;
    can_be_withdrawn: boolean;
    is_active?: boolean;
  };
}

interface DepositTypeApiItem {
  id: string;
  code: string;
  name: string;
  can_be_withdrawn: boolean;
  is_active: boolean;
}

export async function getWithdrawableSavings(memberId: string): Promise<WithdrawableDeposit[]> {
  const res = await apiFetch<{ accounts?: DepositAccountApiItem[] }>(
    `/api/deposits?view=accounts&member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );

  const accounts = res?.accounts || [];
  return accounts
    .filter((acc) => acc.deposit_types?.can_be_withdrawn && Number(acc.balance ?? 0) > 0)
    .map((acc) => ({
      member_deposit_id: acc.id,
      deposit_type_id: acc.deposit_type_id,
      deposit_name: acc.deposit_types?.name || '',
      deposit_code: acc.deposit_types?.code || '',
      saldo: Number(acc.balance ?? 0),
    }));
}

export async function getLockedSavings(memberId: string): Promise<LockedDeposit[]> {
  const res = await apiFetch<{
    accounts?: DepositAccountApiItem[];
    types?: DepositTypeApiItem[];
  }>(`/api/deposits?view=all&member_id=${encodeURIComponent(memberId)}`, {
    method: 'GET',
  });

  const types = (res?.types || []).filter((t) => !t.can_be_withdrawn && t.is_active !== false);
  const accounts = res?.accounts || [];

  return types.map((dt) => {
    const acc = accounts.find((a) => a.deposit_type_id === dt.id);
    return {
      deposit_type_id: dt.id,
      deposit_name: dt.name,
      deposit_code: dt.code,
      saldo: Number(acc?.balance ?? 0),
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

  return {
    ...(res.transaction || {}),
    id: res.transaction?.id,
    reference_no: res.transaction?.reference_no || receiptNumber,
  };
}
