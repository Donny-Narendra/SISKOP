import { apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

export type ClearanceDeficitMode = 'PAY_NOW' | 'INSTALLMENT';

export type ClearanceSettlementType =
  | 'SURPLUS'
  | 'IMPAS'
  | 'DEFICIT_PAID'
  | 'DEFICIT_INSTALLMENT'
  | 'INSTANT_PAYOFF'
  | 'TRANSFERRED_TO_DEBTOR'
  | 'SURPLUS_PAYOUT';

export interface DepositSettlementDetail {
  id?: string;
  deposit_type_id?: string;
  deposit_code?: string;
  usage_mode?: string;
  deposit_name: string;
  can_be_withdrawn: boolean;
  status?: string;
  total_amount: number;
}

export interface LoanSettlementDetail {
  loan_id: string;
  loan_number: string | null;
  loan_type_code?: string;
  loan_type_name?: string | null;
  approval_date?: string;
  purpose: string;
  principal_amount: number;
  tenor: number;
  total_paid: number;
  remaining_balance: number;
  paid_terms_count?: number;
  next_unpaid_period?: string | null;
}

export interface FlexibleCreditSettlementDetail {
  credit_id: string;
  id?: string;
  credit_type: 'BON_TOKO' | 'DANA_TALANGAN' | 'BAYAR_SENDIRI' | 'SISA_KLIRING' | string;
  opened_date: string;
  due_date: string;
  is_overdue: boolean;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count?: number;
  installment_count?: number;
}

export interface SettlementShuBasisSavings {
  pokok: number;
  wajib: number;
  belanja: number;
  lebaran: number;
  other: number;
  total: number;
  by_code: Record<string, number>;
}

export interface SettlementShuBasisUsaha {
  ytd_shopping: number;
  ytd_loan_margin: number;
  ytd_loan_principal_paid: number;
}

export interface SettlementShuPreview {
  shu_eligible_year: number;
  shu_status: string;
  basis_savings: SettlementShuBasisSavings;
  basis_usaha: SettlementShuBasisUsaha;
  estimated_shu_note?: string;
}

export interface WaterfallAllocationItem {
  item_id: string;
  category: string;
  label: string;
  original_remaining: number;
  allocated_offset: number;
  residual_uncovered: number;
  source?: string;
  credit_type?: string | null;
  loan_type_code?: string | null;
  approval_date?: string | null;
  priority_rank?: number;
}

export interface SettlementWaterfallPreview {
  total_savings_pool: number;
  total_obligations: number;
  total_allocated: number;
  total_residual: number;
  unallocated_savings: number;
  allocations: WaterfallAllocationItem[];
}

export interface SettlementSummary {
  member_id: string;
  total_hak: number;
  total_kewajiban: number;
  net_settlement: number;
  total_savings: number;
  total_loans: number;
  total_flexible_credits: number;
  deposit_details: DepositSettlementDetail[];
  loan_details: LoanSettlementDetail[];
  flexible_credit_details: FlexibleCreditSettlementDetail[];
  shu_preview: SettlementShuPreview | null;
  waterfall_preview: SettlementWaterfallPreview | null;
  as_of_date?: string;
  clearance_year?: number;
  already_cleared?: boolean;
  position?: 'SURPLUS' | 'IMPAS' | 'DEFICIT';
  member?: {
    id: string;
    nrp: string;
    nama: string;
    satker?: string | null;
    status?: string | null;
    membership_status?: string | null;
    tgl_awal_anggota?: string | null;
    tgl_keluar_anggota?: string | null;
  };
}

export interface ProcessClearanceCashFlowOptions {
  member?: { id?: string; nrp?: string | null; nama?: string | null } | null;
  summary?: SettlementSummary | null;
  clearanceTimestamp?: string;
}

export interface ProcessClearanceSettlementPayload {
  member_id: string;
  deficit_mode?: ClearanceDeficitMode;
  due_date?: string;
  payment_method?: string;
  notes?: string;
  settlement_date?: string;
  settlement_ref?: string;
  mode?: 'instant_payoff' | 'debtor_transition';
}

export interface ProcessClearanceSettlementResult {
  success: boolean;
  settlement?: Record<string, unknown>;
  settlement_type?: ClearanceSettlementType;
  membership_status?: 'RESIGNED' | 'RESIGNED_DEBT' | string;
  residual_credit_id?: string | null;
  shu_frozen?: Record<string, unknown> | null;
  sisa_kliring_cycle?: Record<string, unknown> | null;
  cash_flow_recorded?: boolean;
  cash_flow_direction?: 'in' | 'out' | null;
  cash_flow_amount?: number;
  cash_flow_category?: string | null;
  waterfall?: SettlementWaterfallPreview | null;
  closed_deposits_count?: number;
  closed_loans_count?: number;
  closed_flexible_credits_count?: number;
  total_hak?: number;
  total_kewajiban?: number;
  net_settlement?: number;
}

export interface ResidualDebtInstallmentItem {
  installment_number: number;
  date: string;
  amount: number;
  method: string;
  ref?: string;
  notes?: string;
}

export interface ResidualDebtAdditionItem {
  date: string;
  amount: number;
  ref?: string;
  notes?: string;
}

export interface ResidualDebtItem {
  credit_id: string;
  member_id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  membership_status: string | null;
  credit_type: 'SISA_KLIRING' | string;
  credit_status: 'ACTIVE' | 'PAID';
  opened_date: string;
  due_date: string;
  is_overdue: boolean;
  remaining_balance: number;
  total_principal_accumulated: number;
  total_paid: number;
  addition_count: number;
  installment_count: number;
  closed_at: string | null;
  installments_json: string;
  additions_json: string;
  installments: ResidualDebtInstallmentItem[];
  additions: ResidualDebtAdditionItem[];
  settlement_id: string | null;
  settlement_date: string | null;
  settlement_type: string | null;
  shu_eligible_year: number | null;
  shu_status: string | null;
  settlement_ref: string | null;
  admin_notes: string | null;
  waterfall: SettlementWaterfallPreview | null;
  waterfall_notes: string | null;
  surat_lunas_unlocked: boolean;
}

export interface MemberSettlementHistoryItem {
  id: string;
  member_id?: string;
  anggota_id: string;
  settlement_date?: string;
  settlement_type: ClearanceSettlementType;
  total_savings: number;
  total_loans: number;
  total_flexible_credits?: number;
  total_obligations?: number;
  net_amount: number;
  residual_credit_id?: string | null;
  shu_eligible_year?: number | null;
  shu_status?: string;
  shu_basis_savings_json?: string;
  shu_basis_usaha_json?: string;
  shu_basis_savings?: SettlementShuBasisSavings;
  shu_basis_usaha?: SettlementShuBasisUsaha;
  shu_closing_id?: string | null;
  shu_distributed_amount?: number;
  shu_compensated_amount?: number;
  shu_payout_mode?: string | null;
  payment_method: string | null;
  notes: string | null;
  settlement_ref?: string | null;
  admin_notes?: string | null;
  waterfall?: SettlementWaterfallPreview | null;
  waterfall_notes?: string | null;
  processed_by: string | null;
  created_at: string;
  updated_at?: string | null;
  surat_lunas_unlocked?: boolean;
  nrp?: string | null;
  nama?: string | null;
  satker?: string | null;
  membership_status?: string | null;
  residual_credit?: {
    id: string;
    due_date: string | null;
    remaining_balance: number;
    total_principal_accumulated: number;
    total_paid: number;
    installment_count: number;
    status: string | null;
  } | null;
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

export type ClearanceLogItem = MemberSettlementHistoryItem;

export interface PaySisaKliringInstallmentPayload {
  credit_id: string;
  amount: number;
  transaction_date: string;
  method: string;
  notes?: string;
  ref?: string;
}

export interface PaySisaKliringInstallmentResult {
  success: boolean;
  credit: Record<string, unknown>;
  installment_number: number;
  is_cycle_closed: boolean;
  cash_flow_recorded: boolean;
  receiptNumber?: string | null;
  membershipStatusUpdated?: 'RESIGNED';
}

export interface CancelSisaKliringInstallmentPayload {
  credit_id: string;
  installment_number?: number;
  ref?: string;
}

export interface CancelSisaKliringInstallmentResult {
  success: boolean;
  credit: Record<string, unknown>;
  cancelledInstallment?: ResidualDebtInstallmentItem | null;
  cashFlowReversalAction?: string;
  membershipStatusUpdated?: 'RESIGNED_DEBT';
}

function toNonNegInt(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

function normalizeShuBasisSavings(raw: any): SettlementShuBasisSavings {
  const byCodeRaw =
    raw?.by_code && typeof raw.by_code === 'object' && !Array.isArray(raw.by_code)
      ? raw.by_code
      : {};
  const by_code: Record<string, number> = {};
  for (const [k, v] of Object.entries(byCodeRaw)) {
    by_code[k] = toNonNegInt(v);
  }
  return {
    pokok: toNonNegInt(raw?.pokok),
    wajib: toNonNegInt(raw?.wajib),
    belanja: toNonNegInt(raw?.belanja),
    lebaran: toNonNegInt(raw?.lebaran),
    other: toNonNegInt(raw?.other),
    total: toNonNegInt(raw?.total),
    by_code,
  };
}

function normalizeShuBasisUsaha(raw: any): SettlementShuBasisUsaha {
  return {
    ytd_shopping: toNonNegInt(raw?.ytd_shopping),
    ytd_loan_margin: toNonNegInt(raw?.ytd_loan_margin),
    ytd_loan_principal_paid: toNonNegInt(raw?.ytd_loan_principal_paid),
  };
}

function normalizeWaterfallPreview(raw: any): SettlementWaterfallPreview | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawAllocs = Array.isArray(raw.allocations) ? raw.allocations : [];
  const allocations: WaterfallAllocationItem[] = rawAllocs.map((a: any) => ({
    item_id: String(a?.item_id || a?.id || ''),
    category: String(a?.category || a?.credit_type || a?.loan_type_code || a?.source || '-'),
    label: String(a?.label || a?.credit_type || a?.loan_type_code || '-'),
    original_remaining: toNonNegInt(a?.original_remaining ?? a?.obligation_amount),
    allocated_offset: toNonNegInt(a?.allocated_offset),
    residual_uncovered: toNonNegInt(a?.residual_uncovered),
    ...(a?.source !== undefined ? { source: String(a.source) } : {}),
    ...(a?.credit_type !== undefined ? { credit_type: a.credit_type ?? null } : {}),
    ...(a?.loan_type_code !== undefined ? { loan_type_code: a.loan_type_code ?? null } : {}),
    ...(a?.approval_date !== undefined ? { approval_date: a.approval_date ?? null } : {}),
    ...(a?.priority_rank !== undefined ? { priority_rank: Number(a.priority_rank) } : {}),
  }));

  return {
    total_savings_pool: toNonNegInt(raw.total_savings_pool),
    total_obligations: toNonNegInt(raw.total_obligations),
    total_allocated: toNonNegInt(raw.total_allocated),
    total_residual: toNonNegInt(raw.total_residual),
    unallocated_savings: toNonNegInt(raw.unallocated_savings),
    allocations,
  };
}

async function invalidateClearanceCaches(): Promise<void> {
  await Promise.all([
    invalidateMasterCache('anggota'),
    invalidateMasterCache('member_deposits'),
    invalidateMasterCache('active_loans'),
    invalidateMasterCache('flexible_credits'),
  ]);
}

export const settlementService = {
  /**
   * Mengambil data preview settlement hak (Simpanan) & kewajiban 3 Mesin
   * (Pinjaman Berjadwal + Piutang Bergulir) serta basis SHU dibekukan dari D1 (`/api/settlements/preview`).
   */
  async getSettlementByMember(memberId: string): Promise<SettlementSummary> {
    const data = await apiFetch<any>(
      '/api/settlements/preview?member_id=' + encodeURIComponent(memberId),
      { method: 'GET' }
    );

    const normalizedDeposits: DepositSettlementDetail[] = (data?.deposit_details ?? []).map(
      (d: any) => ({
        ...(d?.id !== undefined ? { id: String(d.id) } : {}),
        ...(d?.deposit_type_id !== undefined ? { deposit_type_id: String(d.deposit_type_id) } : {}),
        ...(d?.deposit_code !== undefined ? { deposit_code: String(d.deposit_code) } : {}),
        ...(d?.usage_mode !== undefined ? { usage_mode: String(d.usage_mode) } : {}),
        ...(d?.status !== undefined ? { status: String(d.status) } : {}),
        deposit_name: d?.deposit_name || 'Unknown',
        can_be_withdrawn: Boolean(d?.can_be_withdrawn),
        total_amount: Math.max(0, Math.round(Number(d?.total_amount || 0))),
      })
    );

    // Normalisasi nilai pinjaman menjadi nilai positif mutlak (mencegah bug double negation)
    const normalizedLoans: LoanSettlementDetail[] = (data?.loan_details ?? []).map((l: any) => ({
      loan_id: String(l?.loan_id || l?.id || ''),
      loan_number: l?.loan_number ?? null,
      ...(l?.loan_type_code !== undefined ? { loan_type_code: String(l.loan_type_code) } : {}),
      ...(l?.loan_type_name !== undefined ? { loan_type_name: l.loan_type_name ?? null } : {}),
      ...(l?.approval_date !== undefined ? { approval_date: String(l.approval_date) } : {}),
      ...(l?.paid_terms_count !== undefined ? { paid_terms_count: Number(l.paid_terms_count || 0) } : {}),
      ...(l?.next_unpaid_period !== undefined ? { next_unpaid_period: l.next_unpaid_period ?? null } : {}),
      purpose: l?.purpose || l?.notes || '-',
      principal_amount: Math.max(0, Math.abs(Math.round(Number(l?.principal_amount ?? l?.amount ?? 0)))),
      tenor: Math.round(Number(l?.tenor || 0)),
      total_paid: Math.max(0, Math.abs(Math.round(Number(l?.total_paid || 0)))),
      remaining_balance: Math.max(0, Math.abs(Math.round(Number(l?.remaining_balance || 0)))),
    }));

    const normalizedFlexibleCredits: FlexibleCreditSettlementDetail[] = (
      data?.flexible_credit_details ?? []
    ).map((fc: any) => ({
      credit_id: String(fc?.credit_id || fc?.id || ''),
      ...(fc?.id !== undefined ? { id: String(fc.id) } : {}),
      credit_type: String(fc?.credit_type || 'BON_TOKO'),
      opened_date: String(fc?.opened_date || ''),
      due_date: String(fc?.due_date || ''),
      is_overdue: Boolean(fc?.is_overdue),
      total_principal_accumulated: toNonNegInt(fc?.total_principal_accumulated),
      total_paid: toNonNegInt(fc?.total_paid),
      remaining_balance: Math.max(0, Math.abs(Math.round(Number(fc?.remaining_balance || 0)))),
      ...(fc?.addition_count !== undefined ? { addition_count: Number(fc.addition_count || 0) } : {}),
      ...(fc?.installment_count !== undefined ? { installment_count: Number(fc.installment_count || 0) } : {}),
    }));

    const computedHak = normalizedDeposits.reduce((sum, d) => sum + d.total_amount, 0);
    const computedLoans = normalizedLoans.reduce(
      (sum, l) => sum + Math.max(0, Math.abs(l.remaining_balance)),
      0
    );
    const computedFlexibleCredits = normalizedFlexibleCredits.reduce(
      (sum, fc) => sum + Math.max(0, Math.abs(fc.remaining_balance)),
      0
    );

    const total_savings =
      normalizedDeposits.length > 0
        ? computedHak
        : toNonNegInt(data?.total_savings ?? data?.total_hak);
    const total_loans =
      normalizedLoans.length > 0
        ? computedLoans
        : toNonNegInt(data?.total_loans ?? (normalizedFlexibleCredits.length === 0 ? data?.total_kewajiban : 0));
    const total_flexible_credits =
      normalizedFlexibleCredits.length > 0
        ? computedFlexibleCredits
        : toNonNegInt(data?.total_flexible_credits);

    const hasAnyObligationDetail = normalizedLoans.length > 0 || normalizedFlexibleCredits.length > 0;
    const total_hak = total_savings;
    const total_kewajiban = hasAnyObligationDetail
      ? total_loans + total_flexible_credits
      : Math.max(0, Math.abs(Math.round(Number(data?.total_kewajiban ?? data?.total_obligations ?? 0))));
    const net_settlement = total_hak - total_kewajiban;

    const shu_preview: SettlementShuPreview | null = data?.shu_preview
      ? {
          shu_eligible_year: Number(data.shu_preview.shu_eligible_year || new Date().getFullYear()),
          shu_status: String(data.shu_preview.shu_status || 'PENDING_RAT'),
          basis_savings: normalizeShuBasisSavings(data.shu_preview.basis_savings),
          basis_usaha: normalizeShuBasisUsaha(data.shu_preview.basis_usaha),
          ...(data.shu_preview.estimated_shu_note
            ? { estimated_shu_note: String(data.shu_preview.estimated_shu_note) }
            : {}),
        }
      : null;

    const waterfall_preview = normalizeWaterfallPreview(data?.waterfall_preview);

    return {
      member_id: String(data?.member_id || memberId),
      total_hak,
      total_kewajiban,
      net_settlement,
      total_savings,
      total_loans,
      total_flexible_credits,
      deposit_details: normalizedDeposits,
      loan_details: normalizedLoans,
      flexible_credit_details: normalizedFlexibleCredits,
      shu_preview,
      waterfall_preview,
      ...(data?.as_of_date !== undefined ? { as_of_date: String(data.as_of_date) } : {}),
      ...(data?.clearance_year !== undefined ? { clearance_year: Number(data.clearance_year) } : {}),
      ...(data?.already_cleared !== undefined ? { already_cleared: Boolean(data.already_cleared) } : {}),
      ...(data?.position !== undefined ? { position: data.position } : {}),
      ...(data?.member !== undefined ? { member: data.member } : {}),
    };
  },

  /**
   * Memproses kliring pengunduran diri atomik 3 Mesin pada D1 (`POST /api/settlements/process`)
   * dan menginvalidasi cache `anggota`, `member_deposits`, `active_loans`, dan `flexible_credits`.
   */
  async processClearanceSettlement(
    payload: ProcessClearanceSettlementPayload
  ): Promise<ProcessClearanceSettlementResult> {
    const requestBody: Record<string, unknown> = {
      member_id: payload.member_id,
    };
    if (payload.mode !== undefined) {
      requestBody.mode = payload.mode;
    }
    if (payload.deficit_mode !== undefined) {
      requestBody.deficit_mode = payload.deficit_mode;
    }
    if (payload.due_date !== undefined) {
      requestBody.due_date = payload.due_date;
    }
    if (payload.payment_method !== undefined) {
      requestBody.payment_method = payload.payment_method;
    }
    if (payload.notes !== undefined) {
      requestBody.notes = payload.notes;
    }
    if (payload.settlement_date !== undefined) {
      requestBody.settlement_date = payload.settlement_date;
    }
    if (payload.settlement_ref !== undefined) {
      requestBody.settlement_ref = payload.settlement_ref;
    }

    const res = await apiFetch<ProcessClearanceSettlementResult>('/api/settlements/process', {
      method: 'POST',
      body: JSON.stringify(requestBody),
    });

    await invalidateClearanceCaches();
    return res ?? { success: true };
  },

  /**
   * Wrapper backward-compatible untuk Pelunasan Seketika (`SURPLUS` / `IMPAS` / `DEFICIT_PAID`).
   */
  async processInstantPayoff(
    memberId: string,
    paymentMethod: string,
    notes: string,
    _options?: ProcessClearanceCashFlowOptions
  ): Promise<boolean> {
    await this.processClearanceSettlement({
      member_id: memberId,
      mode: 'instant_payoff',
      payment_method: paymentMethod,
      notes,
    });
    return true;
  },

  /**
   * Wrapper backward-compatible untuk Transisi Piutang Sisa Kliring (`RESIGNED_DEBT`).
   */
  async processDebtorTransition(
    memberId: string,
    notes: string,
    dueDate?: string
  ): Promise<boolean> {
    await this.processClearanceSettlement({
      member_id: memberId,
      ...(dueDate
        ? { deficit_mode: 'INSTALLMENT', due_date: dueDate }
        : { mode: 'debtor_transition' }),
      notes,
    });
    return true;
  },

  /**
   * Wrapper kliring pengunduran diri langsung menuju endpoint atomik `/api/settlements/process`.
   */
  async processClearance(
    memberId: string,
    _options?: ProcessClearanceCashFlowOptions
  ): Promise<boolean> {
    await this.processClearanceSettlement({
      member_id: memberId,
      mode: 'instant_payoff',
      payment_method: 'POTONG_SIMPANAN_KLIRING',
      notes: 'Pelunasan otomatis melalui kliring anggota keluar',
    });
    return true;
  },

  /**
   * Mengambil daftar piutang eks-anggota (`SISA_KLIRING` / `RESIGNED_DEBT`)
   * dari `GET /api/settlements?view=residual_debts&status=...`.
   */
  async getResidualDebts(status: 'ACTIVE' | 'PAID' | 'ALL' = 'ACTIVE'): Promise<ResidualDebtItem[]> {
    const res = await apiFetch<{ residual_debts?: any[] }>(
      `/api/settlements?view=residual_debts&status=${encodeURIComponent(status)}`,
      { method: 'GET' }
    );
    return (res?.residual_debts ?? []).map((row: any) => ({
      credit_id: String(row?.credit_id || ''),
      member_id: String(row?.member_id || ''),
      nrp: String(row?.nrp || ''),
      nama: String(row?.nama || ''),
      satker: row?.satker ?? null,
      membership_status: row?.membership_status ?? null,
      credit_type: String(row?.credit_type || 'SISA_KLIRING'),
      credit_status: String(row?.credit_status || '').toUpperCase() === 'PAID' ? 'PAID' : 'ACTIVE',
      opened_date: String(row?.opened_date || ''),
      due_date: String(row?.due_date || ''),
      is_overdue: Boolean(row?.is_overdue),
      remaining_balance: toNonNegInt(row?.remaining_balance),
      total_principal_accumulated: toNonNegInt(row?.total_principal_accumulated),
      total_paid: toNonNegInt(row?.total_paid),
      addition_count: Math.trunc(Number(row?.addition_count || 0)),
      installment_count: Math.trunc(Number(row?.installment_count || 0)),
      closed_at: row?.closed_at ?? null,
      installments_json: String(row?.installments_json || '[]'),
      additions_json: String(row?.additions_json || '[]'),
      installments: Array.isArray(row?.installments) ? row.installments : [],
      additions: Array.isArray(row?.additions) ? row.additions : [],
      settlement_id: row?.settlement_id ?? null,
      settlement_date: row?.settlement_date ?? null,
      settlement_type: row?.settlement_type ?? null,
      shu_eligible_year:
        row?.shu_eligible_year !== null && row?.shu_eligible_year !== undefined
          ? Number(row.shu_eligible_year)
          : null,
      shu_status: row?.shu_status ?? null,
      settlement_ref: row?.settlement_ref ?? null,
      admin_notes: row?.admin_notes ?? null,
      waterfall: normalizeWaterfallPreview(row?.waterfall),
      waterfall_notes: row?.waterfall_notes ?? null,
      surat_lunas_unlocked: Boolean(row?.surat_lunas_unlocked),
    }));
  },

  /**
   * Mengambil riwayat kliring anggota keluar dari `member_settlements` (`GET /api/settlements`).
   */
  async getSettlementHistory(memberId?: string): Promise<MemberSettlementHistoryItem[]> {
    const url = memberId
      ? '/api/settlements?member_id=' + encodeURIComponent(memberId)
      : '/api/settlements';
    const res = await apiFetch<{
      settlements?: MemberSettlementHistoryItem[];
      logs?: MemberSettlementHistoryItem[];
    }>(url, { method: 'GET' });
    return res?.settlements ?? res?.logs ?? [];
  },

  /**
   * Alias backward-compatible untuk `getSettlementHistory`.
   */
  async getClearanceLogs(memberId?: string): Promise<ClearanceLogItem[]> {
    return this.getSettlementHistory(memberId);
  },

  /**
   * Mencatat `Angsuran ke-n` pelunasan `SISA_KLIRING` via `/api/flexible-credits/installments`
   * dan otomatis menginvalidasi cache `flexible_credits` & `anggota` (termasuk auto-upgrade `RESIGNED_DEBT -> RESIGNED`).
   */
  async paySisaKliringInstallment(
    payload: PaySisaKliringInstallmentPayload
  ): Promise<PaySisaKliringInstallmentResult> {
    const res = await apiFetch<PaySisaKliringInstallmentResult>(
      '/api/flexible-credits/installments',
      {
        method: 'POST',
        body: JSON.stringify({
          credit_id: payload.credit_id,
          amount: Math.round(Number(payload.amount || 0)),
          transaction_date: payload.transaction_date,
          method: payload.method,
          ...(payload.notes ? { notes: payload.notes } : {}),
          ...(payload.ref ? { ref: payload.ref } : {}),
        }),
      }
    );

    await Promise.all([
      invalidateMasterCache('flexible_credits'),
      invalidateMasterCache('anggota'),
    ]);

    return res;
  },

  /**
   * Membatalkan 1 entri angsuran `SISA_KLIRING` via `/api/flexible-credits/installments`
   * dan otomatis menginvalidasi cache `flexible_credits` & `anggota` (termasuk auto-revert `RESIGNED -> RESIGNED_DEBT`).
   */
  async cancelSisaKliringInstallment(
    payload: CancelSisaKliringInstallmentPayload
  ): Promise<CancelSisaKliringInstallmentResult> {
    const res = await apiFetch<CancelSisaKliringInstallmentResult>(
      '/api/flexible-credits/installments',
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'cancel_installment',
          credit_id: payload.credit_id,
          ...(payload.installment_number !== undefined
            ? { installment_number: payload.installment_number }
            : {}),
          ...(payload.ref ? { ref: payload.ref } : {}),
        }),
      }
    );

    await Promise.all([
      invalidateMasterCache('flexible_credits'),
      invalidateMasterCache('anggota'),
    ]);

    return res;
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
