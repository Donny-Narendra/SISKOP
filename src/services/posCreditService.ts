import { apiFetch } from '../lib/apiClient';
import {
  normalizeFlexibleCreditRecord,
  type FlexibleCreditRecord,
} from './flexibleCreditService';

export interface MemberFinancials {
  belanjaBalance: number;
  remainingCreditLimit: number;
  thpSafetyThreshold: number;
  bonBerjalan?: number;
  bonDueDate?: string | null;
  isBonOverdue?: boolean;
  activeFlexibleCredit?: FlexibleCreditRecord | null;
  cicilanBulanIni?: number;
  simpananRutin?: number;
}

export const getMemberFinancials = async (memberId: string): Promise<MemberFinancials> => {
  if (!memberId) {
    return {
      belanjaBalance: 0,
      remainingCreditLimit: 0,
      thpSafetyThreshold: 1500000,
      bonBerjalan: 0,
      bonDueDate: null,
      isBonOverdue: false,
      activeFlexibleCredit: null,
    };
  }

  const data = await apiFetch<Record<string, unknown>>(
    `/api/store-credit?mode=member-financials&member_id=${encodeURIComponent(memberId)}`,
    { method: 'GET' }
  );

  const result: MemberFinancials = {
    belanjaBalance: Number(data?.belanjaBalance ?? 0),
    remainingCreditLimit: Number(data?.remainingCreditLimit ?? 0),
    thpSafetyThreshold: Number(data?.thpSafetyThreshold ?? 1500000),
  };

  if (data && typeof data === 'object') {
    if (data.cicilanBulanIni !== undefined) {
      result.cicilanBulanIni = Number(data.cicilanBulanIni ?? 0);
    }
    if (data.simpananRutin !== undefined) {
      result.simpananRutin = Number(data.simpananRutin ?? 0);
    }

    const rawActiveCredit = data.activeFlexibleCredit ?? data.active_flexible_credit;
    const hasMesin3Fields =
      'bonBerjalan' in data ||
      'bon_berjalan' in data ||
      'bonDueDate' in data ||
      'bon_due_date' in data ||
      'isBonOverdue' in data ||
      'is_bon_overdue' in data ||
      'activeFlexibleCredit' in data ||
      'active_flexible_credit' in data;

    if (hasMesin3Fields) {
      const normalizedCredit =
        rawActiveCredit && typeof rawActiveCredit === 'object'
          ? normalizeFlexibleCreditRecord(rawActiveCredit)
          : null;
      const rawBonDue = data.bonDueDate ?? data.bon_due_date;
      const rawBonBerjalan = data.bonBerjalan ?? data.bon_berjalan;
      const rawIsOverdue = data.isBonOverdue ?? data.is_bon_overdue;

      result.activeFlexibleCredit = normalizedCredit;
      result.bonBerjalan = Math.max(
        0,
        Math.round(Number(rawBonBerjalan ?? normalizedCredit?.remaining_balance ?? 0) || 0)
      );
      result.bonDueDate =
        typeof rawBonDue === 'string' && rawBonDue.trim()
          ? rawBonDue.trim().slice(0, 10)
          : (normalizedCredit?.due_date ?? null);
      result.isBonOverdue =
        rawIsOverdue !== undefined
          ? Boolean(rawIsOverdue)
          : Boolean(normalizedCredit?.is_overdue ?? false);
    }
  }

  return result;
};
