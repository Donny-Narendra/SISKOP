import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

export interface DepositSettlementDetail {
  deposit_name: string;
  can_be_withdrawn: boolean;
  total_amount: number;
}

export interface LoanSettlementDetail {
  loan_id: string;
  loan_number: string | null;
  purpose: string;
  principal_amount: number;
  tenor: number;
  total_paid: number;
  remaining_balance: number;
}

export interface SettlementSummary {
  member_id: string;
  total_hak: number;
  total_kewajiban: number;
  net_settlement: number;
  deposit_details: DepositSettlementDetail[];
  loan_details: LoanSettlementDetail[];
}

export interface ProcessClearanceCashFlowOptions {
  member?: { id?: string; nrp?: string | null; nama?: string | null } | null;
  summary?: SettlementSummary | null;
  clearanceTimestamp?: string;
}

export interface ClearanceLogItem {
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
  anggota?: {
    id: string;
    nrp: string;
    nama: string;
    satker?: string | null;
    status?: string | null;
    membership_status?: string | null;
    tgl_keluar_anggota?: string | null;
  } | null;
}

export const settlementService = {
  /**
   * Mengambil data preview settlement hak dan kewajiban anggota dari D1 (`/api/settlements/preview`).
   */
  async getSettlementByMember(memberId: string): Promise<SettlementSummary> {
    const data = await apiFetch<SettlementSummary>(
      '/api/settlements/preview?member_id=' + encodeURIComponent(memberId),
      { method: 'GET' }
    );

    const normalizedDeposits: DepositSettlementDetail[] = (data?.deposit_details ?? []).map(
      (d: any) => ({
        deposit_name: d?.deposit_name || 'Unknown',
        can_be_withdrawn: Boolean(d?.can_be_withdrawn),
        total_amount: Math.max(0, Math.round(Number(d?.total_amount || 0))),
      })
    );

    // Normalisasi nilai pinjaman menjadi nilai positif mutlak (mencegah bug double negation)
    const normalizedLoans: LoanSettlementDetail[] = (data?.loan_details ?? []).map((l: any) => ({
      loan_id: String(l?.loan_id || l?.id || ''),
      loan_number: l?.loan_number ?? null,
      purpose: l?.purpose || l?.notes || '-',
      principal_amount: Math.max(0, Math.abs(Math.round(Number(l?.principal_amount ?? l?.amount ?? 0)))),
      tenor: Math.round(Number(l?.tenor || 0)),
      total_paid: Math.max(0, Math.abs(Math.round(Number(l?.total_paid || 0)))),
      remaining_balance: Math.max(0, Math.abs(Math.round(Number(l?.remaining_balance || 0)))),
    }));

    const computedHak = normalizedDeposits.reduce((sum, d) => sum + d.total_amount, 0);
    const computedKewajiban = normalizedLoans.reduce(
      (sum, l) => sum + Math.max(0, Math.abs(l.remaining_balance)),
      0
    );

    const total_hak =
      normalizedDeposits.length > 0
        ? computedHak
        : Math.max(0, Math.round(Number(data?.total_hak ?? 0)));
    const total_kewajiban =
      normalizedLoans.length > 0
        ? computedKewajiban
        : Math.max(0, Math.abs(Math.round(Number(data?.total_kewajiban ?? 0))));
    const net_settlement = total_hak - total_kewajiban;

    return {
      member_id: String(data?.member_id || memberId),
      total_hak,
      total_kewajiban,
      net_settlement,
      deposit_details: normalizedDeposits,
      loan_details: normalizedLoans,
    };
  },

  /**
   * Memproses pengunduran diri dengan metode Pelunasan Seketika (Instant Payoff / Surplus)
   * secara atomik pada D1 (`/api/settlements/process`).
   */
  async processInstantPayoff(
    memberId: string,
    paymentMethod: string,
    notes: string,
    _options?: ProcessClearanceCashFlowOptions
  ): Promise<boolean> {
    await apiFetch<{ success?: boolean }>('/api/settlements/process', {
      method: 'POST',
      body: JSON.stringify({
        member_id: memberId,
        mode: 'instant_payoff',
        payment_method: paymentMethod,
        notes,
      }),
    });
    await invalidateMasterCache('anggota');
    return true;
  },

  /**
   * Memproses pengunduran diri dengan metode Transisi Piutang Eks-Anggota
   * secara atomik pada D1 (`/api/settlements/process`).
   */
  async processDebtorTransition(memberId: string, notes: string): Promise<boolean> {
    await apiFetch<{ success?: boolean }>('/api/settlements/process', {
      method: 'POST',
      body: JSON.stringify({
        member_id: memberId,
        mode: 'debtor_transition',
        notes,
      }),
    });
    await invalidateMasterCache('anggota');
    return true;
  },

  /**
   * Wrapper kliring pengunduran diri langsung menuju endpoint atomik `/api/settlements/process`.
   */
  async processClearance(
    memberId: string,
    _options?: ProcessClearanceCashFlowOptions
  ): Promise<boolean> {
    await apiFetch<{ success?: boolean }>('/api/settlements/process', {
      method: 'POST',
      body: JSON.stringify({
        member_id: memberId,
        mode: 'instant_payoff',
        payment_method: 'POTONG_SIMPANAN_KLIRING',
        notes: 'Pelunasan otomatis melalui kliring anggota keluar',
      }),
    });
    await invalidateMasterCache('anggota');
    return true;
  },

  /**
   * Mengambil riwayat log kliring pengunduran diri anggota dari `/api/settlements`.
   */
  async getClearanceLogs(memberId?: string): Promise<ClearanceLogItem[]> {
    const url = memberId
      ? '/api/settlements?member_id=' + encodeURIComponent(memberId)
      : '/api/settlements';
    const res = await apiFetch<{ logs?: ClearanceLogItem[] }>(url, { method: 'GET' });
    return res?.logs ?? [];
  },

  // --- Backward-compatibility helper wrappers (delegated to D1 /api/settlements) ---

  async _getManualDepositSettlement(memberId: string): Promise<DepositSettlementDetail[]> {
    const summary = await this.getSettlementByMember(memberId);
    return summary.deposit_details;
  },

  async _getManualLoanSettlement(memberId: string): Promise<LoanSettlementDetail[]> {
    const summary = await this.getSettlementByMember(memberId);
    return summary.loan_details;
  },

  async settleRemainingLoanSchedules(
    _memberId: string,
    _paymentMethod: string = 'POTONG_SIMPANAN_KLIRING',
    _notes: string = 'Pelunasan otomatis melalui kliring anggota keluar (net settlement)'
  ): Promise<void> {
    // Diselesaikan secara atomik di server pada POST /api/settlements/process
  },

  async recordClearanceCashFlow(_params: {
    memberId: string;
    memberNrp?: string | null;
    memberName?: string | null;
    totalSavings: number;
    totalDebtOffset: number;
    netSettlement: number;
    clearanceTimestamp?: string;
  }): Promise<boolean> {
    // Diselesaikan secara atomik dan idempoten di server pada POST /api/settlements/process
    return false;
  },
};
