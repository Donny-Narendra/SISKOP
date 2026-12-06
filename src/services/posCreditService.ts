import { apiFetch } from '../lib/apiClient';

export interface MemberFinancials {
  belanjaBalance: number;
  remainingCreditLimit: number;
  thpSafetyThreshold: number;
}

export const getMemberFinancials = async (memberId: string): Promise<MemberFinancials> => {
  if (!memberId) {
    return {
      belanjaBalance: 0,
      remainingCreditLimit: 0,
      thpSafetyThreshold: 1500000,
    };
  }

  const data = await apiFetch<Partial<MemberFinancials>>(
    `/api/store-credit?mode=member-financials&member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );

  return {
    belanjaBalance: Number(data.belanjaBalance ?? 0),
    remainingCreditLimit: Number(data.remainingCreditLimit ?? 0),
    thpSafetyThreshold: Number(data.thpSafetyThreshold ?? 1500000),
  };
};
