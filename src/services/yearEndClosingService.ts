import { apiFetch } from '../lib/apiClient';
import {
  getCachedRatPreview,
  hydrateRatPreviewWithCachedMembers,
  invalidateRatPreviewCache,
  invalidateYearEndArchiveCache,
  isRatPreviewWithinCooldown,
  markRatPreviewChecked,
  setCachedRatPreview,
} from '../utils/closingArchiveCache';
import { peekDataOrigin, type DataOrigin } from '../utils/dataOrigin';
import { invalidateMasterCache, type SyncVersionsResponse } from '../utils/masterSyncCache';
import { getSyncedMembers } from './memberService';

export type ShuPayoutMethod = 'CASH_PAYOUT' | 'CREDIT_SAVINGS';
export type ShuDistributionBasis = 'ACCRUAL' | 'REALIZED_CASH';
export type ExMemberUnclaimedShuMode = 'CASH_PAYOUT' | 'ACCRUED_PAYABLE';
export type ExMemberShuPayoutMode = 'CASH_PAYOUT' | 'ACCRUED_PAYABLE' | 'OFFSET_TO_DEBT';
export type ShuMemberStatus = 'ACTIVE' | 'RESIGNED' | 'RESIGNED_DEBT';

export interface AnnualShuLiquidityBreakdown {
  fiscalYear: number;
  unpaidStoreCreditBalance: number;
  deferredStoreCreditMargin: number;
  activeStoreCreditCount: number;
  activeDebtorCount: number;
}

export interface RatShuSettings {
  id?: string;
  fiscal_year: number;
  reserve_fund_pct: number;
  member_borrower_pct: number;
  member_depositor_pct: number;
  management_fund_pct: number;
  employee_fund_pct: number;
  social_fund_pct: number;
  education_fund_pct: number;
  member_shu_pct: number;
  other_fund_pct: number;
  member_business_pct: number;
  member_capital_pct: number;
  payout_method: ShuPayoutMethod;
  target_deposit_type_code: string;
  shu_distribution_basis?: ShuDistributionBasis;
  updated_at?: string;
}

export interface RatSettingsValidationResult {
  valid: boolean;
  errors: string[];
  mainTotal: number;
  memberSubTotal: number;
}

export interface ShuAllocationBreakdown {
  distributableShu: number;
  reserveFundAmount: number;
  memberBorrowerPool: number;
  memberDepositorPool: number;
  managementFundAmount: number;
  employeeFundAmount: number;
  socialFundAmount: number;
  educationFundAmount: number;
  otherFundAmount: number;
  memberShuTotal: number;
  jasaUsahaPool: number;
  jasaModalPool: number;
}

export interface MemberContributionInput {
  memberId: string;
  nrp: string;
  nama: string;
  nomor_referensi?: string | null;
  satker?: string | null;
  tanggal_lahir?: string | null;
  totalSavingsContribution: number;
  totalTransactionContribution: number;
}

export interface MemberShuPreviewRow extends MemberContributionInput {
  memberStatus?: ShuMemberStatus;
  isExMember?: boolean;
  settlementId?: string | null;
  settlementDate?: string | null;
  jasaModalAmount: number;
  jasaUsahaAmount: number;
  totalShuReceived: number;
  payoutStatus?: string;
  remainingStoreCredit?: number;
  bonDeduction?: number;
  activeSisaKliring?: number;
  sisaKliringDeduction?: number;
  remainingSisaKliringAfterShu?: number;
  netShuPayable?: number;
  remainingBonAfterShu?: number;
  exMemberPayoutMode?: ExMemberShuPayoutMode;
  memberProfileOrigin?: DataOrigin;
  contributionOrigin?: DataOrigin;
}

export interface FiscalYearClosingRecord {
  id: string;
  fiscal_year: number;
  closing_date: string;
  opening_next_year_date: string;
  closing_cash_balance: number;
  closing_loan_receivable: number;
  closing_store_receivable: number;
  closing_member_savings: number;
  net_shu_amount: number;
  reserve_fund_amount: number;
  member_shu_total: number;
  other_fund_amount: number;
  payout_method: ShuPayoutMethod;
  status: 'CLOSED';
  notes?: string | null;
  executed_at: string;
  gross_sales?: number;
  cogs_amount?: number;
  gross_profit_amount?: number;
  goods_financing_margin?: number;
  opex_amount?: number;
  post_shu_cash_balance?: number;
  post_shu_member_savings?: number;
  reserve_fund_pct?: number;
  member_borrower_pct?: number;
  member_depositor_pct?: number;
  management_fund_pct?: number;
  employee_fund_pct?: number;
  social_fund_pct?: number;
  education_fund_pct?: number;
  member_borrower_amount?: number;
  member_depositor_amount?: number;
  management_fund_amount?: number;
  employee_fund_amount?: number;
  social_fund_amount?: number;
  education_fund_amount?: number;
  member_shu_pct?: number;
  other_fund_pct?: number;
  member_business_pct?: number;
  member_capital_pct?: number;
  target_deposit_type_code?: string | null;
  shu_distribution_basis?: ShuDistributionBasis;
  shu_accrued_payable?: number;
}

export interface YearEndClosingPreview {
  fiscalYear: number;
  closingDate: string;
  openingNextYearDate: string;
  isClosed: boolean;
  closingRecord: FiscalYearClosingRecord | null;
  closingCashBalance: number;
  postShuCashBalance: number;
  closingLoanReceivable: number;
  closingStoreReceivable: number;
  closingMemberSavings: number;
  postShuMemberSavings: number;
  grossSales: number;
  cogs: number;
  grossProfit: number;
  goodsFinancingMargin: number;
  opex: number;
  netShuAmount: number;
  reserveFundAmount: number;
  memberBorrowerPool: number;
  memberDepositorPool: number;
  managementFundAmount: number;
  employeeFundAmount: number;
  socialFundAmount: number;
  educationFundAmount: number;
  otherFundAmount: number;
  memberShuTotal: number;
  jasaUsahaPool: number;
  jasaModalPool: number;
  totalDistributedToMembers: number;
  totalAllMembersSavings: number;
  totalAllMembersTransactions: number;
  memberRows: MemberShuPreviewRow[];
  unpaidStoreCreditBalance?: number;
  deferredStoreCreditMargin?: number;
  activeStoreCreditCount?: number;
  activeDebtorCount?: number;
  liquidity?: AnnualShuLiquidityBreakdown;
  realizedCashShu?: number;
  shuDistributionBasis?: ShuDistributionBasis;
  distributableShuBase?: number;
  shuAccruedPayable?: number;
  totalSisaKliringOffset?: number;
  exMemberCount?: number;
  exMemberShuTotal?: number;
  prunedLoansCandidateCount?: number;
  prunedLoansCount?: number;
  memberSnapshotSource?: {
    source: 'monthly_member_summaries' | 'live_recalculation';
    fiscalYear?: number;
    periodMonth?: number;
    cutoffDate?: string;
  };
  previewStamp?: string;
  memberProfilesSkipped?: boolean;
  activeStoreCreditByMember?: Record<string, number>;
}

export interface YearEndPreviewStampsResponse {
  year: number;
  previewStamp: string;
  hasDirtyFiscalMonth: boolean;
  settingsUpdatedAt: string | null;
  closingStatus: string | null;
  closingUpdatedAt: string | null;
  monthlyArchiveCount: number;
  monthlyMaxPeriodMonth: number;
  monthlyMaxUpdatedAt: string | null;
  pendingSettlementCount: number;
  pendingSettlementMaxUpdatedAt: string | null;
  settings: RatShuSettings;
  closing: FiscalYearClosingRecord | null;
  syncVersions: SyncVersionsResponse;
}

export interface LoadSyncedRatPreviewOptions {
  settingsInput?: RatShuSettings;
  exMemberUnclaimedShuMode?: ExMemberUnclaimedShuMode;
  forceRefresh?: boolean;
  nowMs?: number;
}

export interface LoadSyncedRatPreviewResult {
  preview: YearEndClosingPreview;
  origin: DataOrigin;
  previewOrigin: DataOrigin;
  membersOrigin: DataOrigin;
  fromCache: boolean;
  stampsChecked: boolean;
  stamps?: YearEndPreviewStampsResponse;
  syncedAt: string;
}

export interface ExecuteYearEndClosingOptions {
  offsetUnpaidStoreCredit?: boolean;
  activeStoreCreditByMember?: Record<string, number>;
  exMemberUnclaimedShuMode?: ExMemberUnclaimedShuMode;
}

export interface ExecuteYearEndClosingResult {
  closingRecord: FiscalYearClosingRecord;
  distributionsCount: number;
  cashFlowInserted: boolean;
  creditedSavingsCount: number;
  openingMarkerLogged: boolean;
  totalBonOffset?: number;
  netCashShuOut?: number;
  settledBonMembersCount?: number;
  totalSisaKliringOffset?: number;
  settledSisaKliringCount?: number;
  upgradedToResignedCount?: number;
  shuAccruedPayable?: number;
  prunedLoansCount?: number;
  preview: YearEndClosingPreview;
}

export interface ClaimAccruedExMemberShuPayload {
  fiscalYear: number;
  memberId: string;
  claimDate?: string;
}

export interface ClaimAccruedExMemberShuResult {
  fiscal_year: number;
  closing_id: string;
  member_id: string;
  member_nrp: string;
  member_nama: string;
  settlement_id: string | null;
  amount_paid: number;
  claim_date: string;
  cash_flow_id: string;
  payout_status: 'PAID';
  shu_status: 'DISTRIBUTED';
}

const DEFAULT_DEPOSIT_CODE = 'BELANJA';

export function createDefaultRatSettings(fiscalYear: number): RatShuSettings {
  return {
    fiscal_year: fiscalYear,
    reserve_fund_pct: 20,
    member_borrower_pct: 30,
    member_depositor_pct: 25,
    management_fund_pct: 10,
    employee_fund_pct: 5,
    social_fund_pct: 5,
    education_fund_pct: 5,
    member_shu_pct: 55,
    other_fund_pct: 25,
    member_business_pct: 54.55,
    member_capital_pct: 45.45,
    payout_method: 'CASH_PAYOUT',
    target_deposit_type_code: DEFAULT_DEPOSIT_CODE,
  };
}

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function normalizePayoutMethod(raw?: string | null): ShuPayoutMethod {
  return String(raw || '').toUpperCase() === 'CREDIT_SAVINGS'
    ? 'CREDIT_SAVINGS'
    : 'CASH_PAYOUT';
}

function normalizeShuDistributionBasis(raw?: string | null): ShuDistributionBasis {
  return String(raw || '').toUpperCase() === 'REALIZED_CASH'
    ? 'REALIZED_CASH'
    : 'ACCRUAL';
}

function normalizeRatSettings(raw: Partial<RatShuSettings>, fiscalYear: number): RatShuSettings {
  const defaults = createDefaultRatSettings(fiscalYear);
  const reserve_fund_pct =
    raw.reserve_fund_pct !== undefined && raw.reserve_fund_pct !== null
      ? Number(raw.reserve_fund_pct)
      : defaults.reserve_fund_pct;
  const member_borrower_pct =
    raw.member_borrower_pct !== undefined && raw.member_borrower_pct !== null
      ? Number(raw.member_borrower_pct)
      : defaults.member_borrower_pct;
  const member_depositor_pct =
    raw.member_depositor_pct !== undefined && raw.member_depositor_pct !== null
      ? Number(raw.member_depositor_pct)
      : defaults.member_depositor_pct;
  const management_fund_pct =
    raw.management_fund_pct !== undefined && raw.management_fund_pct !== null
      ? Number(raw.management_fund_pct)
      : defaults.management_fund_pct;
  const employee_fund_pct =
    raw.employee_fund_pct !== undefined && raw.employee_fund_pct !== null
      ? Number(raw.employee_fund_pct)
      : defaults.employee_fund_pct;
  const social_fund_pct =
    raw.social_fund_pct !== undefined && raw.social_fund_pct !== null
      ? Number(raw.social_fund_pct)
      : defaults.social_fund_pct;
  const education_fund_pct =
    raw.education_fund_pct !== undefined && raw.education_fund_pct !== null
      ? Number(raw.education_fund_pct)
      : defaults.education_fund_pct;

  const member_shu_pct = round2(member_borrower_pct + member_depositor_pct);
  const other_fund_pct = round2(
    management_fund_pct + employee_fund_pct + social_fund_pct + education_fund_pct
  );
  const member_business_pct =
    member_shu_pct > 0 ? round2((member_borrower_pct / member_shu_pct) * 100) : 0;
  const member_capital_pct =
    member_shu_pct > 0 ? round2(100 - member_business_pct) : 0;

  return {
    id: raw.id,
    fiscal_year: Number(raw.fiscal_year || fiscalYear),
    reserve_fund_pct,
    member_borrower_pct,
    member_depositor_pct,
    management_fund_pct,
    employee_fund_pct,
    social_fund_pct,
    education_fund_pct,
    member_shu_pct,
    other_fund_pct,
    member_business_pct,
    member_capital_pct,
    payout_method: normalizePayoutMethod(raw.payout_method),
    target_deposit_type_code:
      String(raw.target_deposit_type_code || defaults.target_deposit_type_code).trim() ||
      defaults.target_deposit_type_code,
    shu_distribution_basis: normalizeShuDistributionBasis(raw.shu_distribution_basis),
    updated_at: raw.updated_at,
  };
}

/**
 * Validasi rasio konfigurasi RAT sesuai 7 pos AD/ART (total wajib 100%) sebelum disimpan atau dieksekusi.
 */
export function validateRatSettings(settings: RatShuSettings): RatSettingsValidationResult {
  const errors: string[] = [];
  const fields: Array<{ label: string; value: number }> = [
    { label: 'Cadangan Modal', value: Number(settings.reserve_fund_pct) },
    { label: 'Anggota Peminjam', value: Number(settings.member_borrower_pct) },
    { label: 'Anggota Penyimpan', value: Number(settings.member_depositor_pct) },
    { label: 'Dana Pengurus', value: Number(settings.management_fund_pct) },
    { label: 'Dana Karyawan', value: Number(settings.employee_fund_pct) },
    { label: 'Dana Sosial', value: Number(settings.social_fund_pct) },
    { label: 'Dana Pendidikan', value: Number(settings.education_fund_pct) },
  ];

  for (const field of fields) {
    if (!Number.isFinite(field.value) || field.value < 0 || field.value > 100) {
      errors.push(`${field.label} harus bernilai antara 0% sampai 100%.`);
    }
  }

  const mainTotal = round2(
    Number(settings.reserve_fund_pct || 0) +
      Number(settings.member_borrower_pct || 0) +
      Number(settings.member_depositor_pct || 0) +
      Number(settings.management_fund_pct || 0) +
      Number(settings.employee_fund_pct || 0) +
      Number(settings.social_fund_pct || 0) +
      Number(settings.education_fund_pct || 0)
  );
  const memberSubTotal = round2(
    Number(settings.member_borrower_pct || 0) + Number(settings.member_depositor_pct || 0)
  );

  if (Math.abs(mainTotal - 100) > 0.01) {
    errors.push(
      `Total alokasi SHU sesuai AD/ART harus tepat 100% (saat ini ${mainTotal}%).`
    );
  }
  if (settings.payout_method !== 'CASH_PAYOUT' && settings.payout_method !== 'CREDIT_SAVINGS') {
    errors.push('Metode penyaluran SHU anggota tidak valid.');
  }

  return {
    valid: errors.length === 0,
    errors,
    mainTotal,
    memberSubTotal,
  };
}

/**
 * Memecah SHU Bersih menjadi 7 pos alokasi sesuai AD/ART Koperasi.
 */
export function calculateShuAllocation(
  netShuAmount: number,
  settings: RatShuSettings
): ShuAllocationBreakdown {
  const distributableShu = Math.max(0, Math.round(Number(netShuAmount) || 0));
  const reserveFundAmount = Math.round(
    distributableShu * (Number(settings.reserve_fund_pct || 0) / 100)
  );
  const memberBorrowerPool = Math.round(
    distributableShu * (Number(settings.member_borrower_pct || 0) / 100)
  );
  const memberDepositorPool = Math.round(
    distributableShu * (Number(settings.member_depositor_pct || 0) / 100)
  );
  const managementFundAmount = Math.round(
    distributableShu * (Number(settings.management_fund_pct || 0) / 100)
  );
  const employeeFundAmount = Math.round(
    distributableShu * (Number(settings.employee_fund_pct || 0) / 100)
  );
  const socialFundAmount = Math.round(
    distributableShu * (Number(settings.social_fund_pct || 0) / 100)
  );
  const educationFundAmount = Math.max(
    0,
    distributableShu -
      reserveFundAmount -
      memberBorrowerPool -
      memberDepositorPool -
      managementFundAmount -
      employeeFundAmount -
      socialFundAmount
  );

  const memberShuTotal = memberBorrowerPool + memberDepositorPool;
  const otherFundAmount =
    managementFundAmount + employeeFundAmount + socialFundAmount + educationFundAmount;

  return {
    distributableShu,
    reserveFundAmount,
    memberBorrowerPool,
    memberDepositorPool,
    managementFundAmount,
    employeeFundAmount,
    socialFundAmount,
    educationFundAmount,
    otherFundAmount,
    memberShuTotal,
    jasaUsahaPool: memberBorrowerPool,
    jasaModalPool: memberDepositorPool,
  };
}

/**
 * Menghitung hak SHU tiap anggota berdasarkan proporsi Jasa Modal (simpanan)
 * dan Jasa Usaha (belanja POS + realisasi margin pembiayaan barang).
 */
export function distributeMemberShuRows(
  members: MemberContributionInput[],
  jasaModalPool: number,
  jasaUsahaPool: number
): {
  memberRows: MemberShuPreviewRow[];
  totalAllMembersSavings: number;
  totalAllMembersTransactions: number;
  totalDistributedToMembers: number;
} {
  const cleanMembers = members.map((m) => ({
    ...m,
    totalSavingsContribution: Math.max(0, Math.round(Number(m.totalSavingsContribution) || 0)),
    totalTransactionContribution: Math.max(
      0,
      Math.round(Number(m.totalTransactionContribution) || 0)
    ),
  }));

  const totalAllMembersSavings = cleanMembers.reduce(
    (sum, m) => sum + m.totalSavingsContribution,
    0
  );
  const totalAllMembersTransactions = cleanMembers.reduce(
    (sum, m) => sum + m.totalTransactionContribution,
    0
  );

  const memberRows: MemberShuPreviewRow[] = cleanMembers.map((m) => {
    const jasaModalAmount =
      totalAllMembersSavings > 0
        ? Math.round((m.totalSavingsContribution / totalAllMembersSavings) * jasaModalPool)
        : 0;
    const jasaUsahaAmount =
      totalAllMembersTransactions > 0
        ? Math.round(
            (m.totalTransactionContribution / totalAllMembersTransactions) * jasaUsahaPool
          )
        : 0;
    const totalShuReceived = jasaModalAmount + jasaUsahaAmount;
    return {
      ...m,
      jasaModalAmount,
      jasaUsahaAmount,
      totalShuReceived,
    };
  });

  memberRows.sort((a, b) => {
    if (b.totalShuReceived !== a.totalShuReceived) {
      return b.totalShuReceived - a.totalShuReceived;
    }
    return String(a.nama || '').localeCompare(String(b.nama || ''), 'id');
  });

  const totalDistributedToMembers = memberRows.reduce((sum, r) => sum + r.totalShuReceived, 0);

  return {
    memberRows,
    totalAllMembersSavings,
    totalAllMembersTransactions,
    totalDistributedToMembers,
  };
}

/**
 * Menghitung ulang pratinjau pembagian SHU & saldo bawaan tahun baru secara real-time di memori
 * saat pengurus mengubah persentase RAT, metode penyaluran, atau mode Titipan SHU eks-anggota di layar.
 */
export function recalculatePreviewWithSettings(
  preview: YearEndClosingPreview,
  settings: RatShuSettings,
  options?: { exMemberUnclaimedShuMode?: ExMemberUnclaimedShuMode }
): YearEndClosingPreview {
  if (preview.isClosed) {
    return preview;
  }

  const exMemberUnclaimedMode: ExMemberUnclaimedShuMode =
    options?.exMemberUnclaimedShuMode === 'ACCRUED_PAYABLE'
      ? 'ACCRUED_PAYABLE'
      : 'CASH_PAYOUT';

  const deferredMargin = Math.max(0, Math.round(Number(preview.deferredStoreCreditMargin ?? 0)));
  const realizedCashShu = Math.max(
    0,
    Math.round(Number(preview.netShuAmount || 0)) - deferredMargin
  );
  const basis: ShuDistributionBasis =
    settings.shu_distribution_basis === 'REALIZED_CASH' ? 'REALIZED_CASH' : 'ACCRUAL';
  const distributableShuBase =
    basis === 'REALIZED_CASH' ? realizedCashShu : preview.netShuAmount;

  const origByMemberId = new Map<string, MemberShuPreviewRow>();
  for (const r of preview.memberRows) {
    origByMemberId.set(r.memberId, r);
  }

  const allocation = calculateShuAllocation(distributableShuBase, settings);
  const distributed = distributeMemberShuRows(
    preview.memberRows.map((r) => ({
      memberId: r.memberId,
      nrp: r.nrp,
      nama: r.nama,
      nomor_referensi: r.nomor_referensi ?? null,
      satker: r.satker ?? null,
      tanggal_lahir: r.tanggal_lahir,
      totalSavingsContribution: r.totalSavingsContribution,
      totalTransactionContribution: r.totalTransactionContribution,
    })),
    allocation.jasaModalPool,
    allocation.jasaUsahaPool
  );

  const memberRows: MemberShuPreviewRow[] = distributed.memberRows.map((row) => {
    const orig = origByMemberId.get(row.memberId);
    const isExMember = Boolean(
      orig?.isExMember ||
        orig?.settlementId ||
        orig?.memberStatus === 'RESIGNED' ||
        orig?.memberStatus === 'RESIGNED_DEBT'
    );

    if (!isExMember) {
      if (orig && (orig.memberStatus !== undefined || orig.isExMember !== undefined)) {
        return {
          ...row,
          memberStatus: orig.memberStatus ?? 'ACTIVE',
          isExMember: false,
          settlementId: null,
          settlementDate: null,
          activeSisaKliring: 0,
          sisaKliringDeduction: 0,
          remainingSisaKliringAfterShu: 0,
          netShuPayable: row.totalShuReceived,
          ...(orig.memberProfileOrigin !== undefined
            ? { memberProfileOrigin: orig.memberProfileOrigin }
            : {}),
          ...(orig.contributionOrigin !== undefined
            ? { contributionOrigin: orig.contributionOrigin }
            : {}),
        };
      }
      return {
        ...row,
        ...(orig?.memberProfileOrigin !== undefined
          ? { memberProfileOrigin: orig.memberProfileOrigin }
          : {}),
        ...(orig?.contributionOrigin !== undefined
          ? { contributionOrigin: orig.contributionOrigin }
          : {}),
      };
    }

    const activeSisaKliring = Math.max(0, Math.round(Number(orig?.activeSisaKliring ?? 0)));
    const sisaKliringDeduction =
      activeSisaKliring > 0 ? Math.min(row.totalShuReceived, activeSisaKliring) : 0;
    const remainingSisaKliringAfterShu = Math.max(0, activeSisaKliring - sisaKliringDeduction);
    const netShuPayable = Math.max(0, row.totalShuReceived - sisaKliringDeduction);
    const memberStatus: ShuMemberStatus =
      orig?.memberStatus ?? (activeSisaKliring > 0 ? 'RESIGNED_DEBT' : 'RESIGNED');
    const exMemberPayoutMode: ExMemberShuPayoutMode =
      sisaKliringDeduction > 0 && netShuPayable === 0
        ? 'OFFSET_TO_DEBT'
        : exMemberUnclaimedMode === 'ACCRUED_PAYABLE'
          ? 'ACCRUED_PAYABLE'
          : 'CASH_PAYOUT';

    return {
      ...row,
      memberStatus,
      isExMember: true,
      settlementId: orig?.settlementId ?? null,
      settlementDate: orig?.settlementDate ?? null,
      activeSisaKliring,
      sisaKliringDeduction,
      remainingSisaKliringAfterShu,
      netShuPayable,
      exMemberPayoutMode,
      ...(orig?.memberProfileOrigin !== undefined
        ? { memberProfileOrigin: orig.memberProfileOrigin }
        : {}),
      ...(orig?.contributionOrigin !== undefined
        ? { contributionOrigin: orig.contributionOrigin }
        : {}),
    };
  });

  const exMemberRows = memberRows.filter((r) => r.isExMember);
  const activeMemberRows = memberRows.filter((r) => !r.isExMember);
  const exMemberCount = exMemberRows.length;
  const exMemberShuTotal = exMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);
  const totalSisaKliringOffset = exMemberRows.reduce(
    (s, r) => s + Math.max(0, Math.round(Number(r.sisaKliringDeduction ?? 0))),
    0
  );
  const exMemberNetTotal = exMemberRows.reduce(
    (s, r) => s + Math.max(0, Math.round(Number(r.netShuPayable ?? r.totalShuReceived))),
    0
  );
  const exMemberCashOut =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE' ? 0 : exMemberNetTotal;
  const shuAccruedPayable =
    exMemberUnclaimedMode === 'ACCRUED_PAYABLE' ? exMemberNetTotal : 0;
  const activeMembersTotalShu = activeMemberRows.reduce((s, r) => s + r.totalShuReceived, 0);

  const postShuCashBalance =
    settings.payout_method === 'CASH_PAYOUT'
      ? preview.closingCashBalance -
        (exMemberCount === 0
          ? allocation.memberShuTotal
          : activeMembersTotalShu + exMemberCashOut)
      : preview.closingCashBalance - exMemberCashOut;
  const postShuMemberSavings =
    settings.payout_method === 'CREDIT_SAVINGS'
      ? preview.closingMemberSavings +
        (exMemberCount === 0
          ? distributed.totalDistributedToMembers
          : activeMembersTotalShu)
      : preview.closingMemberSavings;

  return {
    ...preview,
    postShuCashBalance,
    postShuMemberSavings,
    reserveFundAmount: allocation.reserveFundAmount,
    memberBorrowerPool: allocation.memberBorrowerPool,
    memberDepositorPool: allocation.memberDepositorPool,
    managementFundAmount: allocation.managementFundAmount,
    employeeFundAmount: allocation.employeeFundAmount,
    socialFundAmount: allocation.socialFundAmount,
    educationFundAmount: allocation.educationFundAmount,
    otherFundAmount: allocation.otherFundAmount,
    memberShuTotal: allocation.memberShuTotal,
    jasaUsahaPool: allocation.jasaUsahaPool,
    jasaModalPool: allocation.jasaModalPool,
    totalDistributedToMembers: distributed.totalDistributedToMembers,
    totalAllMembersSavings: distributed.totalAllMembersSavings,
    totalAllMembersTransactions: distributed.totalAllMembersTransactions,
    memberRows,
    realizedCashShu,
    shuDistributionBasis: basis,
    distributableShuBase: allocation.distributableShu,
    ...(exMemberCount > 0 || preview.shuAccruedPayable !== undefined
      ? { shuAccruedPayable }
      : {}),
    ...(exMemberCount > 0 || preview.totalSisaKliringOffset !== undefined
      ? { totalSisaKliringOffset }
      : {}),
    ...(exMemberCount > 0 || preview.exMemberCount !== undefined
      ? { exMemberCount, exMemberShuTotal }
      : {}),
  };
}

function extractIsoYmd(raw?: string | null): string {
  if (!raw) return '';
  const m = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : '';
}

function resolveRowEffectiveYmd(row: any, dateField?: string): string {
  const tx = extractIsoYmd(row?.transaction_date);
  if (tx) return tx;
  const py = Number(row?.period_year);
  const pm = Number(row?.period_month);
  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    const lastDay = new Date(py, pm, 0).getDate();
    return `${py}-${String(pm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  }
  if (dateField) {
    const df = extractIsoYmd(row?.[dateField]);
    if (df) return df;
  }
  return extractIsoYmd(row?.created_at);
}

/**
 * Menghitung porsi margin laba kotor yang masih tertahan pada piutang Bon Toko
 * (sales.paid_credit > 0) yang belum lunas pada tahun buku tertentu.
 */
export function computeAnnualShuLiquidityFromRows(params: {
  fiscalYear: number;
  sales: any[];
  saleItems: any[];
  products: any[];
  storeCreditPayments: any[];
}): AnnualShuLiquidityBreakdown {
  const { fiscalYear, sales, saleItems, products, storeCreditPayments } = params;
  const yearStartDate = `${fiscalYear}-01-01`;
  const yearEndDate = `${fiscalYear}-12-31`;

  const creditSales = (sales || []).filter((s: any) => {
    if (s?.sale_status && String(s.sale_status).toLowerCase() !== 'completed') {
      return false;
    }
    const paidCredit = Number(s?.paid_credit ?? 0);
    if (!Number.isFinite(paidCredit) || paidCredit <= 0) return false;
    const effDate = resolveRowEffectiveYmd(s);
    if (!effDate) return true;
    return effDate >= yearStartDate && effDate <= yearEndDate;
  });

  if (creditSales.length === 0) {
    return {
      fiscalYear,
      unpaidStoreCreditBalance: 0,
      deferredStoreCreditMargin: 0,
      activeStoreCreditCount: 0,
      activeDebtorCount: 0,
    };
  }

  const buyPriceMap = new Map<string, number>();
  for (const p of products || []) {
    if (p?.id) buyPriceMap.set(String(p.id), Math.max(0, Number(p.buy_price ?? 0)));
  }

  const costBySaleId = new Map<string, number>();
  for (const si of saleItems || []) {
    const sId = si?.sale_id ? String(si.sale_id) : '';
    if (!sId) continue;
    const qty = Math.max(0, Number(si?.quantity ?? si?.qty ?? 0));
    const directBuyPrice = Number(si?.buy_price ?? 0);
    const buyPrice =
      directBuyPrice > 0
        ? directBuyPrice
        : si?.product_id
        ? buyPriceMap.get(String(si.product_id)) ?? 0
        : 0;
    costBySaleId.set(sId, (costBySaleId.get(sId) || 0) + qty * Math.max(0, buyPrice));
  }

  const creditSaleIdSet = new Set(
    creditSales.map((s: any) => String(s?.id || '')).filter(Boolean)
  );
  const paidBySaleId = new Map<string, number>();
  const unlinkedPaidByMember = new Map<string, number>();

  for (const p of storeCreditPayments || []) {
    const pDate = resolveRowEffectiveYmd(p, 'payment_date');
    if (pDate && pDate > yearEndDate) continue;
    const amt = Math.max(0, Number(p?.amount ?? 0));
    if (!Number.isFinite(amt) || amt <= 0) continue;

    const sId = p?.sale_id ? String(p.sale_id) : '';
    if (sId && creditSaleIdSet.has(sId)) {
      paidBySaleId.set(sId, (paidBySaleId.get(sId) || 0) + amt);
    } else if (!sId && p?.member_id) {
      const mId = String(p.member_id);
      unlinkedPaidByMember.set(mId, (unlinkedPaidByMember.get(mId) || 0) + amt);
    }
  }

  // Sort sales FIFO for deterministic allocation of any unlinked member payments
  const sortedSales = [...creditSales].sort((a, b) => {
    const da = resolveRowEffectiveYmd(a) || String(a?.created_at || '');
    const db = resolveRowEffectiveYmd(b) || String(b?.created_at || '');
    return da.localeCompare(db);
  });

  let unpaidStoreCreditBalance = 0;
  let deferredStoreCreditMargin = 0;
  let activeStoreCreditCount = 0;
  const activeDebtorIds = new Set<string>();

  for (const s of sortedSales) {
    const sId = s?.id ? String(s.id) : '';
    const mId = s?.member_id ? String(s.member_id) : '';
    const paidCredit = Math.max(0, Number(s?.paid_credit ?? 0));
    const totalAmount = Math.max(paidCredit, Number(s?.total_amount ?? 0));

    let appliedPaid = sId ? paidBySaleId.get(sId) || 0 : 0;
    const remainingAfterDirect = Math.max(0, paidCredit - appliedPaid);
    if (remainingAfterDirect > 0 && mId) {
      const unlinkedPool = unlinkedPaidByMember.get(mId) || 0;
      if (unlinkedPool > 0) {
        const take = Math.min(remainingAfterDirect, unlinkedPool);
        appliedPaid += take;
        unlinkedPaidByMember.set(mId, unlinkedPool - take);
      }
    }

    const unpaidBalance = Math.max(0, Math.min(paidCredit, paidCredit - appliedPaid));
    if (unpaidBalance <= 0) continue;

    unpaidStoreCreditBalance += unpaidBalance;
    activeStoreCreditCount += 1;
    if (mId) activeDebtorIds.add(mId);

    const totalCost = sId ? costBySaleId.get(sId) || 0 : 0;
    const grossMargin = Math.max(0, totalAmount - totalCost);
    const unpaidRatio = totalAmount > 0 ? Math.min(1, unpaidBalance / totalAmount) : 0;
    deferredStoreCreditMargin += Math.round(grossMargin * unpaidRatio);
  }

  return {
    fiscalYear,
    unpaidStoreCreditBalance: Math.round(unpaidStoreCreditBalance),
    deferredStoreCreditMargin: Math.round(deferredStoreCreditMargin),
    activeStoreCreditCount,
    activeDebtorCount: activeDebtorIds.size,
  };
}

function mapClosingRecord(row: any): FiscalYearClosingRecord {
  const fiscalYear = Number(row.fiscal_year);
  return {
    id: String(row.id),
    fiscal_year: fiscalYear,
    closing_date: String(row.closing_date || `${fiscalYear}-12-31`),
    opening_next_year_date: String(row.opening_next_year_date || `${fiscalYear + 1}-01-01`),
    closing_cash_balance: Number(row.closing_cash_balance ?? 0),
    closing_loan_receivable: Number(row.closing_loan_receivable ?? 0),
    closing_store_receivable: Number(row.closing_store_receivable ?? 0),
    closing_member_savings: Number(row.closing_member_savings ?? 0),
    net_shu_amount: Number(row.net_shu_amount ?? 0),
    reserve_fund_amount: Number(row.reserve_fund_amount ?? 0),
    member_shu_total: Number(row.member_shu_total ?? 0),
    other_fund_amount: Number(row.other_fund_amount ?? 0),
    payout_method: normalizePayoutMethod(row.payout_method),
    status: 'CLOSED',
    notes: row.notes ?? null,
    executed_at: String(row.executed_at || new Date().toISOString()),
    gross_sales: row.gross_sales !== undefined ? Number(row.gross_sales) : undefined,
    cogs_amount: row.cogs_amount !== undefined ? Number(row.cogs_amount) : undefined,
    gross_profit_amount:
      row.gross_profit_amount !== undefined ? Number(row.gross_profit_amount) : undefined,
    goods_financing_margin:
      row.goods_financing_margin !== undefined ? Number(row.goods_financing_margin) : undefined,
    opex_amount: row.opex_amount !== undefined ? Number(row.opex_amount) : undefined,
    post_shu_cash_balance:
      row.post_shu_cash_balance !== undefined ? Number(row.post_shu_cash_balance) : undefined,
    post_shu_member_savings:
      row.post_shu_member_savings !== undefined ? Number(row.post_shu_member_savings) : undefined,
    reserve_fund_pct:
      row.reserve_fund_pct !== undefined ? Number(row.reserve_fund_pct) : undefined,
    member_borrower_pct:
      row.member_borrower_pct !== undefined ? Number(row.member_borrower_pct) : undefined,
    member_depositor_pct:
      row.member_depositor_pct !== undefined ? Number(row.member_depositor_pct) : undefined,
    management_fund_pct:
      row.management_fund_pct !== undefined ? Number(row.management_fund_pct) : undefined,
    employee_fund_pct:
      row.employee_fund_pct !== undefined ? Number(row.employee_fund_pct) : undefined,
    social_fund_pct:
      row.social_fund_pct !== undefined ? Number(row.social_fund_pct) : undefined,
    education_fund_pct:
      row.education_fund_pct !== undefined ? Number(row.education_fund_pct) : undefined,
    member_borrower_amount:
      row.member_borrower_amount !== undefined ? Number(row.member_borrower_amount) : undefined,
    member_depositor_amount:
      row.member_depositor_amount !== undefined ? Number(row.member_depositor_amount) : undefined,
    management_fund_amount:
      row.management_fund_amount !== undefined ? Number(row.management_fund_amount) : undefined,
    employee_fund_amount:
      row.employee_fund_amount !== undefined ? Number(row.employee_fund_amount) : undefined,
    social_fund_amount:
      row.social_fund_amount !== undefined ? Number(row.social_fund_amount) : undefined,
    education_fund_amount:
      row.education_fund_amount !== undefined ? Number(row.education_fund_amount) : undefined,
    member_shu_pct: row.member_shu_pct !== undefined ? Number(row.member_shu_pct) : undefined,
    other_fund_pct: row.other_fund_pct !== undefined ? Number(row.other_fund_pct) : undefined,
    member_business_pct:
      row.member_business_pct !== undefined ? Number(row.member_business_pct) : undefined,
    member_capital_pct:
      row.member_capital_pct !== undefined ? Number(row.member_capital_pct) : undefined,
    target_deposit_type_code: row.target_deposit_type_code ?? null,
    shu_distribution_basis: row.shu_distribution_basis
      ? normalizeShuDistributionBasis(row.shu_distribution_basis)
      : undefined,
    shu_accrued_payable:
      row.shu_accrued_payable !== undefined && row.shu_accrued_payable !== null
        ? Number(row.shu_accrued_payable)
        : undefined,
  };
}

/**
 * Mengambil data transaksi Bon Toko dan pelunasannya dari Cloudflare D1 (/api/year-end)
 * untuk menghitung SHU Tertahan di Piutang Bon Toko pada tahun buku terpilih.
 */
export async function getAnnualShuLiquidityBreakdown(
  fiscalYear: number
): Promise<AnnualShuLiquidityBreakdown> {
  const res = await apiFetch<{ liquidity: AnnualShuLiquidityBreakdown }>(
    `/api/year-end?action=liquidity&year=${encodeURIComponent(String(fiscalYear))}`
  );
  return res.liquidity;
}

export async function getOrInitYearEndSettings(fiscalYear: number): Promise<RatShuSettings> {
  const defaults = createDefaultRatSettings(fiscalYear);
  try {
    const res = await apiFetch<{ settings?: RatShuSettings }>(
      `/api/year-end?action=settings&year=${encodeURIComponent(String(fiscalYear))}`
    );
    if (!res?.settings) return defaults;
    return normalizeRatSettings(res.settings, fiscalYear);
  } catch {
    return defaults;
  }
}

export async function saveYearEndSettings(settings: RatShuSettings): Promise<RatShuSettings> {
  const validation = validateRatSettings(settings);
  if (!validation.valid) {
    throw new Error(validation.errors[0]);
  }

  const normalized = normalizeRatSettings(settings, settings.fiscal_year);
  const res = await apiFetch<{ settings?: RatShuSettings }>('/api/year-end', {
    method: 'POST',
    body: JSON.stringify({
      action: 'save_settings',
      settings: normalized,
    }),
  });

  await invalidateRatPreviewCache(normalized.fiscal_year).catch(() => {});

  return res?.settings
    ? normalizeRatSettings(res.settings, normalized.fiscal_year)
    : normalized;
}

export async function getFiscalYearClosing(
  fiscalYear: number
): Promise<FiscalYearClosingRecord | null> {
  try {
    const res = await apiFetch<{ closing?: FiscalYearClosingRecord | null }>(
      `/api/year-end?action=closing&year=${encodeURIComponent(String(fiscalYear))}`
    );
    return res?.closing ? mapClosingRecord(res.closing) : null;
  } catch {
    return null;
  }
}

export async function getFiscalYearClosingsHistory(): Promise<FiscalYearClosingRecord[]> {
  try {
    const res = await apiFetch<{ closings?: FiscalYearClosingRecord[] }>(
      '/api/year-end?action=history'
    );
    return (res?.closings ?? []).map(mapClosingRecord);
  } catch {
    return [];
  }
}

function appendSettingsQueryParams(
  params: URLSearchParams,
  settingsInput?: RatShuSettings
): void {
  if (!settingsInput) return;
  if (settingsInput.shu_distribution_basis) {
    params.set('shu_distribution_basis', settingsInput.shu_distribution_basis);
  }
  if (settingsInput.payout_method) {
    params.set('payout_method', settingsInput.payout_method);
  }
  if (settingsInput.target_deposit_type_code) {
    params.set('target_deposit_type_code', settingsInput.target_deposit_type_code);
  }
  params.set('reserve_fund_pct', String(settingsInput.reserve_fund_pct));
  params.set('member_borrower_pct', String(settingsInput.member_borrower_pct));
  params.set('member_depositor_pct', String(settingsInput.member_depositor_pct));
  params.set('management_fund_pct', String(settingsInput.management_fund_pct));
  params.set('employee_fund_pct', String(settingsInput.employee_fund_pct));
  params.set('social_fund_pct', String(settingsInput.social_fund_pct));
  params.set('education_fund_pct', String(settingsInput.education_fund_pct));
}

async function fetchYearEndPreviewStampsWithMeta(fiscalYear: number): Promise<{
  stamps: YearEndPreviewStampsResponse;
  hasSettings: boolean;
}> {
  const res = await apiFetch<YearEndPreviewStampsResponse>(
    `/api/year-end?action=preview-stamps&year=${encodeURIComponent(String(fiscalYear))}`
  );
  return {
    hasSettings: Boolean(res?.settings),
    stamps: {
      ...res,
      settings: res?.settings
        ? normalizeRatSettings(res.settings, fiscalYear)
        : createDefaultRatSettings(fiscalYear),
      closing: res?.closing ? mapClosingRecord(res.closing) : null,
    },
  };
}

export async function getYearEndPreviewStamps(
  fiscalYear: number
): Promise<YearEndPreviewStampsResponse> {
  const { stamps } = await fetchYearEndPreviewStampsWithMeta(fiscalYear);
  return stamps;
}

export async function computeYearEndPreview(
  fiscalYear: number,
  settingsInput?: RatShuSettings
): Promise<YearEndClosingPreview> {
  const params = new URLSearchParams({ year: String(fiscalYear) });
  appendSettingsQueryParams(params, settingsInput);

  const res = await apiFetch<{ preview: YearEndClosingPreview }>(
    `/api/year-end/preview?${params.toString()}`
  );

  if (settingsInput && !res.preview.isClosed) {
    return recalculatePreviewWithSettings(res.preview, settingsInput);
  }
  return res.preview;
}

/**
 * 3-stage RAT-1 loader:
 * Stage 1: <15s in-memory cooldown -> 0 D1 calls, INDEXEDDB_CACHE.
 * Stage 2: ?action=preview-stamps -> <=25 rows_read, 0 sales/sale_items/anggota when stamp matches and !hasDirtyFiscalMonth.
 * Stage 3: ?skip_member_profiles=1 + getSyncedMembers('anggota') -> hydrate 894 members & cache as D1_LIVE.
 */
export async function loadSyncedRatPreview(
  fiscalYear: number,
  options?: LoadSyncedRatPreviewOptions
): Promise<LoadSyncedRatPreviewResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const forceRefresh = Boolean(options?.forceRefresh);
  const cached = await getCachedRatPreview<YearEndClosingPreview>(fiscalYear);

  if (!forceRefresh && cached && isRatPreviewWithinCooldown(fiscalYear, nowMs)) {
    let trackedMembersOrigin: DataOrigin = 'INDEXEDDB_CACHE';
    const cachedMembers = await getSyncedMembers({
      onSyncMeta: (meta) => {
        trackedMembersOrigin = meta.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE';
      },
    });
    const membersOrigin: DataOrigin = peekDataOrigin(cachedMembers) ?? trackedMembersOrigin;
    const preview = hydrateRatPreviewWithCachedMembers(cached.payload, cachedMembers, {
      previewOrigin: 'INDEXEDDB_CACHE',
      membersOrigin,
      settings: options?.settingsInput,
      exMemberUnclaimedShuMode: options?.exMemberUnclaimedShuMode,
    });
    return {
      preview,
      origin: 'INDEXEDDB_CACHE',
      previewOrigin: 'INDEXEDDB_CACHE',
      membersOrigin,
      fromCache: true,
      stampsChecked: false,
      syncedAt: cached.syncedAt,
    };
  }

  let stamps: YearEndPreviewStampsResponse | undefined;
  let hasServerStampSettings = false;
  let stampsChecked = false;

  if (!forceRefresh && cached) {
    const stampMeta = await fetchYearEndPreviewStampsWithMeta(fiscalYear);
    stamps = stampMeta.stamps;
    hasServerStampSettings = stampMeta.hasSettings;
    stampsChecked = true;

    const stampMatches =
      Boolean(stamps.previewStamp) &&
      cached.previewStamp === stamps.previewStamp &&
      !stamps.hasDirtyFiscalMonth;

    if (stampMatches) {
      markRatPreviewChecked(fiscalYear, nowMs);
      let trackedMembersOrigin: DataOrigin = 'INDEXEDDB_CACHE';
      const cachedMembers = await getSyncedMembers({
        prefetchedVersions: stamps.syncVersions,
        onSyncMeta: (meta) => {
          trackedMembersOrigin = meta.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE';
        },
      });
      const membersOrigin: DataOrigin = peekDataOrigin(cachedMembers) ?? trackedMembersOrigin;
      const preview = hydrateRatPreviewWithCachedMembers(cached.payload, cachedMembers, {
        previewOrigin: 'INDEXEDDB_CACHE',
        membersOrigin,
        settings: options?.settingsInput ?? (hasServerStampSettings ? stamps.settings : undefined),
        exMemberUnclaimedShuMode: options?.exMemberUnclaimedShuMode,
      });
      return {
        preview,
        origin: 'INDEXEDDB_CACHE',
        previewOrigin: 'INDEXEDDB_CACHE',
        membersOrigin,
        fromCache: true,
        stampsChecked: true,
        stamps,
        syncedAt: cached.syncedAt,
      };
    }
  }

  const params = new URLSearchParams({
    year: String(fiscalYear),
    skip_member_profiles: '1',
  });
  appendSettingsQueryParams(params, options?.settingsInput);

  let trackedMembersOrigin: DataOrigin = 'INDEXEDDB_CACHE';
  const [res, cachedMembers] = await Promise.all([
    apiFetch<{ preview: YearEndClosingPreview }>(
      `/api/year-end/preview?${params.toString()}`
    ),
    getSyncedMembers({
      forceRefresh,
      prefetchedVersions: !forceRefresh ? stamps?.syncVersions : undefined,
      onSyncMeta: (meta) => {
        trackedMembersOrigin = meta.source === 'cache' ? 'INDEXEDDB_CACHE' : 'D1_LIVE';
      },
    }),
  ]);

  const syncedAt = new Date(nowMs).toISOString();
  const compactPreview = res.preview;
  const membersOrigin: DataOrigin = peekDataOrigin(cachedMembers) ?? trackedMembersOrigin;

  if (!compactPreview.isClosed) {
    const resolvedStamp = compactPreview.previewStamp || stamps?.previewStamp || '';
    await setCachedRatPreview(fiscalYear, {
      payload: compactPreview,
      previewStamp: resolvedStamp,
      syncedAt,
      lastCheckedAt: nowMs,
    });
  }

  const preview = hydrateRatPreviewWithCachedMembers(compactPreview, cachedMembers, {
    previewOrigin: 'D1_LIVE',
    membersOrigin,
    settings: !compactPreview.isClosed
      ? (options?.settingsInput ?? (hasServerStampSettings ? stamps?.settings : undefined))
      : undefined,
    exMemberUnclaimedShuMode: options?.exMemberUnclaimedShuMode,
  });

  return {
    preview,
    origin: 'D1_LIVE',
    previewOrigin: 'D1_LIVE',
    membersOrigin,
    fromCache: false,
    stampsChecked,
    ...(stamps ? { stamps } : {}),
    syncedAt,
  };
}

export async function executeYearEndClosing(
  fiscalYear: number,
  settingsInput: RatShuSettings,
  notes?: string,
  options?: ExecuteYearEndClosingOptions
): Promise<ExecuteYearEndClosingResult> {
  const validation = validateRatSettings(settingsInput);
  if (!validation.valid) {
    throw new Error(validation.errors[0]);
  }

  const res = await apiFetch<{ result: ExecuteYearEndClosingResult }>('/api/year-end/close', {
    method: 'POST',
    body: JSON.stringify({
      fiscalYear,
      settings: normalizeRatSettings(settingsInput, fiscalYear),
      notes,
      options,
    }),
  });

  const invalidations: Promise<void>[] = [
    invalidateYearEndArchiveCache(fiscalYear),
    invalidateRatPreviewCache(fiscalYear),
  ];
  if (
    (res.result.upgradedToResignedCount ?? 0) > 0 ||
    (res.result.settledSisaKliringCount ?? 0) > 0
  ) {
    invalidations.push(invalidateMasterCache('anggota'));
    invalidations.push(invalidateMasterCache('flexible_credits'));
  }
  if ((res.result.settledBonMembersCount ?? 0) > 0) {
    invalidations.push(invalidateMasterCache('flexible_credits'));
  }
  if ((res.result.creditedSavingsCount ?? 0) > 0) {
    invalidations.push(invalidateMasterCache('member_deposits'));
  }
  if (invalidations.length > 0) {
    await Promise.allSettled(invalidations);
  }

  return {
    ...res.result,
    closingRecord: mapClosingRecord(res.result.closingRecord),
  };
}

/**
 * Mencatat penyerahan tunai atas Titipan SHU Belum Diambil (ACCRUED_PAYABLE)
 * milik eks-anggota pada tahun buku yang sudah CLOSED melalui /api/year-end.
 */
export async function claimAccruedExMemberShu(
  payload: ClaimAccruedExMemberShuPayload
): Promise<ClaimAccruedExMemberShuResult> {
  const fiscalYear = Math.trunc(Number(payload.fiscalYear));
  if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) {
    throw new Error('Tahun buku tidak valid (wajib 2000–2100).');
  }
  const memberId = String(payload.memberId || '').trim();
  if (!memberId) {
    throw new Error('ID anggota wajib diisi untuk klaim Titipan SHU.');
  }

  const body: Record<string, unknown> = {
    action: 'claim_accrued_shu',
    fiscal_year: fiscalYear,
    member_id: memberId,
  };
  if (payload.claimDate && payload.claimDate.trim()) {
    body.claim_date = payload.claimDate.trim();
  }

  const res = await apiFetch<{ success: boolean; claim: ClaimAccruedExMemberShuResult }>(
    '/api/year-end',
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );

  await Promise.all([
    invalidateMasterCache('anggota').catch(() => {}),
    invalidateYearEndArchiveCache(payload.fiscalYear).catch(() => {}),
    invalidateRatPreviewCache(fiscalYear).catch(() => {}),
  ]);

  return res.claim;
}

export type PriorYearAdjustmentTarget = 'CASH_VAULT' | 'MEMBER_SAVINGS' | 'RESERVE_EQUITY';
export type PriorYearAdjustmentDirection = 'INCREASE' | 'DECREASE';

export interface PriorYearAdjustmentRecord {
  id: string;
  closed_fiscal_year: number;
  effective_year: number;
  effective_date: string;
  adjustment_target: PriorYearAdjustmentTarget;
  direction: PriorYearAdjustmentDirection;
  amount: number;
  member_id?: string | null;
  member_nrp?: string | null;
  member_nama?: string | null;
  deposit_type_code?: string | null;
  reference_no: string;
  reason: string;
  cash_flow_id?: string | null;
  deposit_transaction_id?: string | null;
  created_by?: string | null;
  created_at: string;
}

export interface RecordPriorYearAdjustmentParams {
  closedFiscalYear: number;
  adjustmentTarget: PriorYearAdjustmentTarget;
  direction: PriorYearAdjustmentDirection;
  amount: number;
  referenceNo: string;
  reason: string;
  memberId?: string;
  depositTypeCode?: string;
}

/**
 * Mengambil seluruh riwayat Jurnal Penyesuaian Awal Tahun Buku Baru (Koreksi Pasca-RAT)
 * untuk tahun buku yang sudah berstatus CLOSED melalui /api/year-end.
 */
export async function getPriorYearAdjustments(
  closedFiscalYear: number
): Promise<PriorYearAdjustmentRecord[]> {
  const res = await apiFetch<{ adjustments?: PriorYearAdjustmentRecord[] }>(
    `/api/year-end?action=adjustments&year=${encodeURIComponent(String(closedFiscalYear))}`
  );
  return (res?.adjustments ?? []).map((row) => ({
    ...row,
    amount: Number(row.amount || 0),
  }));
}

/**
 * Mencatat Jurnal Penyesuaian Awal Tahun Buku Baru (per 1 Januari {closedFiscalYear + 1})
 * untuk koreksi pasca-RAT tanpa mengubah atau membuka kunci laporan tahun buku lama (CLOSED).
 */
export async function recordPriorYearAdjustment(
  params: RecordPriorYearAdjustmentParams
): Promise<PriorYearAdjustmentRecord> {
  const closedFiscalYear = Number(params.closedFiscalYear);
  if (!Number.isFinite(closedFiscalYear) || closedFiscalYear < 2000) {
    throw new Error('Tahun buku tertutup tidak valid.');
  }

  const cleanAmount = Math.round(Number(params.amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Nominal koreksi harus lebih besar dari Rp 0.');
  }

  const cleanRef = String(params.referenceNo || '').trim();
  if (!cleanRef) {
    throw new Error('Nomor Dokumen / Berita Acara Koreksi wajib diisi.');
  }

  const cleanReason = String(params.reason || '').trim();
  if (!cleanReason) {
    throw new Error('Uraian alasan penyesuaian wajib diisi.');
  }

  const { adjustmentTarget, direction } = params;
  if (
    adjustmentTarget !== 'CASH_VAULT' &&
    adjustmentTarget !== 'MEMBER_SAVINGS' &&
    adjustmentTarget !== 'RESERVE_EQUITY'
  ) {
    throw new Error('Objek penyesuaian tidak valid.');
  }
  if (direction !== 'INCREASE' && direction !== 'DECREASE') {
    throw new Error('Arah koreksi harus INCREASE atau DECREASE.');
  }

  if (adjustmentTarget === 'MEMBER_SAVINGS') {
    if (!params.memberId) {
      throw new Error('Anggota wajib dipilih untuk koreksi saldo simpanan.');
    }
    if (!params.depositTypeCode) {
      throw new Error('Jenis simpanan wajib dipilih untuk koreksi saldo simpanan.');
    }
  }

  const res = await apiFetch<{ adjustment: PriorYearAdjustmentRecord }>('/api/year-end', {
    method: 'POST',
    body: JSON.stringify({
      action: 'prior_adjustment',
      ...params,
      closedFiscalYear,
      amount: cleanAmount,
      referenceNo: cleanRef,
      reason: cleanReason,
    }),
  });

  await Promise.all([
    invalidateYearEndArchiveCache(closedFiscalYear).catch(() => {}),
    invalidateRatPreviewCache(closedFiscalYear).catch(() => {}),
  ]);

  return {
    ...res.adjustment,
    amount: Number(res.adjustment.amount || cleanAmount),
  };
}
