import { apiFetch } from '../lib/apiClient';
import { extractYearMonthFromDate } from '../utils/depositCashFlowFormat';

export const ACTIVE_LOAN_STATUSES_EXTENDED = ['active', 'approved', 'berjalan', 'disbursed'];
export const ACTIVE_LOAN_STATUSES_ENUM_SAFE = ['active', 'approved'];

export function isActiveLoanStatus(status?: string | null): boolean {
  return ACTIVE_LOAN_STATUSES_EXTENDED.includes(String(status || '').trim().toLowerCase());
}

export function isCompletedLoanStatus(status?: string | null): boolean {
  return ['completed', 'paid_off', 'lunas', 'paid'].includes(
    String(status || '').trim().toLowerCase()
  );
}

function buildFallbackMonthlyDueDate(baseDateStr: string, periodNumber: number): string {
  const parts = baseDateStr.split('-').map((p) => parseInt(p, 10));
  const baseYear = parts[0];
  const baseMonth = parts[1] - 1;
  const baseDay = parts[2];

  const targetMonthOffset = baseMonth + periodNumber;
  const targetYear = baseYear + Math.floor(targetMonthOffset / 12);
  const targetMonth = ((targetMonthOffset % 12) + 12) % 12;
  const maxDayInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(baseDay, maxDayInMonth);

  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function buildFallbackSchedulesForLoan(loan: any): any[] {
  const tenor = Math.max(1, Math.floor(Number(loan?.agreed_tenor_months || loan?.tenor || 1)));
  const principal = Number(loan?.principal_amount || loan?.amount || 0);
  const rawTarget = Number(loan?.monthly_target || loan?.planned_installment_amount || 0);
  const monthlyTarget = rawTarget > 0 ? Math.round(rawTarget) : Math.round(principal / tenor);

  const baseDateRaw = loan?.disbursed_at || loan?.approved_at || loan?.created_at;
  let baseDateStr = '';
  if (baseDateRaw) {
    const trimmed = String(baseDateRaw).trim();
    const ymdMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (ymdMatch) {
      baseDateStr = ymdMatch[1];
    } else {
      const parsed = new Date(trimmed);
      if (!isNaN(parsed.getTime())) {
        baseDateStr = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
      }
    }
  }
  if (!baseDateStr) {
    const now = new Date();
    baseDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  const schedules: any[] = [];
  for (let period = 1; period <= tenor; period++) {
    schedules.push({
      id: `fallback-${loan.id}-${period}`,
      loan_id: loan.id,
      period_number: period,
      due_date: buildFallbackMonthlyDueDate(baseDateStr, period),
      target_amount: monthlyTarget,
      paid_amount: 0,
      status: 'unpaid',
      loan,
    });
  }
  return schedules;
}

export const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Ags',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

function parseDueDateYearMonth(dueDateStr?: string | null): { year: number; month: number } {
  if (!dueDateStr) return { year: 0, month: 0 };
  const match = String(dueDateStr).trim().match(/^(\d{4})-(\d{1,2})/);
  if (match) {
    return {
      year: parseInt(match[1], 10),
      month: parseInt(match[2], 10),
    };
  }
  const d = new Date(dueDateStr);
  if (isNaN(d.getTime())) return { year: 0, month: 0 };
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
  };
}

export function resolveSchedulePaymentMetrics(
  sched: any,
  repaymentAmountForSchedule = 0
): {
  targetAmt: number;
  effectivePaidAmt: number;
  isInstallmentPaid: boolean;
} {
  const targetAmt = Number(
    sched?.total_amount ?? sched?.installment_amount ?? sched?.target_amount ?? sched?.amount ?? 0
  );
  const statusLower = String(sched?.status || '').trim().toLowerCase();
  const isStatusPaid =
    ['paid', 'lunas', 'completed', 'settled', 'finished'].includes(statusLower) ||
    sched?.is_paid === true;
  const rawSchedulePaid = Number(sched?.paid_amount ?? sched?.amount_paid ?? 0);
  const effectivePaidAmt = Math.max(
    rawSchedulePaid,
    Number(repaymentAmountForSchedule || 0),
    isStatusPaid && targetAmt > 0 ? targetAmt : 0
  );
  const isInstallmentPaid =
    isStatusPaid ||
    (targetAmt > 0 &&
      (effectivePaidAmt >= targetAmt || Math.abs(targetAmt - effectivePaidAmt) <= 5));

  return {
    targetAmt,
    effectivePaidAmt,
    isInstallmentPaid,
  };
}

export function allocateUnlinkedRepaymentsToSchedules(
  loanSchedules: any[],
  repaidByScheduleId: Record<string, number>,
  totalLoanRepaid: number
): Record<string, number> {
  const sortedSchedules = [...(loanSchedules || [])].sort((a, b) => {
    const periodDiff =
      Number(a?.period_number ?? Number.MAX_SAFE_INTEGER) -
      Number(b?.period_number ?? Number.MAX_SAFE_INTEGER);
    if (periodDiff !== 0) return periodDiff;
    return String(a?.due_date || '').localeCompare(String(b?.due_date || ''));
  });

  const allocated: Record<string, number> = {};
  let sumBasePaid = 0;

  for (const s of sortedSchedules) {
    const directPaid = s?.id ? Number(repaidByScheduleId[s.id] || 0) : 0;
    if (s?.id && directPaid > 0) {
      allocated[s.id] = directPaid;
    }
    const basePaid = resolveSchedulePaymentMetrics(s, directPaid).effectivePaidAmt;
    sumBasePaid += basePaid;
  }

  let unallocated = Math.max(0, Number(totalLoanRepaid || 0) - sumBasePaid);
  if (unallocated > 0) {
    for (const s of sortedSchedules) {
      const { targetAmt, effectivePaidAmt: basePaid } = resolveSchedulePaymentMetrics(
        s,
        s?.id ? allocated[s.id] || 0 : 0
      );
      const need = Math.max(0, targetAmt - basePaid);
      if (need <= 0 || !s?.id) continue;
      const alloc = Math.min(unallocated, need);
      allocated[s.id] = basePaid + alloc;
      unallocated -= alloc;
      if (unallocated <= 0) break;
    }
  }

  return allocated;
}

export interface LoanCutoffDateInfo {
  dateStr: string;
  year: number;
  month: number;
  day: number;
  periodIndex: number;
  formattedDate: string;
}

export function parseLoanCutoffDateInfo(
  rawDateStr?: string | Date | null
): LoanCutoffDateInfo | null {
  if (!rawDateStr) return null;

  let year = 0;
  let month = 0;
  let day = 0;
  let normalizedDateStr = '';

  if (rawDateStr instanceof Date) {
    if (isNaN(rawDateStr.getTime())) return null;
    year = rawDateStr.getFullYear();
    month = rawDateStr.getMonth() + 1;
    day = rawDateStr.getDate();
    normalizedDateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  } else {
    const trimmed = String(rawDateStr).trim();
    if (!trimmed) return null;
    const match = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (match) {
      year = parseInt(match[1], 10);
      month = parseInt(match[2], 10);
      day = parseInt(match[3], 10);
      if (
        isNaN(year) ||
        isNaN(month) ||
        isNaN(day) ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31
      ) {
        return null;
      }
      normalizedDateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    } else {
      const d = new Date(trimmed);
      if (isNaN(d.getTime())) return null;
      year = d.getFullYear();
      month = d.getMonth() + 1;
      day = d.getDate();
      normalizedDateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  return {
    dateStr: normalizedDateStr,
    year,
    month,
    day,
    periodIndex: year * 12 + month,
    formattedDate: `${day} ${MONTH_NAMES[month - 1]} ${year}`,
  };
}

export function extractLoanCutoffDateFromNotes(
  notesOrItems?: string | any[] | null
): string | null {
  if (!notesOrItems) return null;

  const extractFromText = (text: string): string | null => {
    const lower = text.toLowerCase();
    if (!lower.includes('saldo awal pinjaman') && !lower.includes('pengesahan saldo awal')) {
      return null;
    }
    const match = text.match(/(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : null;
  };

  if (typeof notesOrItems === 'string') {
    return extractFromText(notesOrItems);
  }

  if (Array.isArray(notesOrItems)) {
    let latestDate = '';
    for (const item of notesOrItems) {
      if (!item) continue;
      const candidateNotes =
        typeof item === 'string' ? item : String(item.notes || item.loan?.notes || '');
      if (!candidateNotes) continue;
      const extracted = extractFromText(candidateNotes);
      if (extracted && (!latestDate || extracted > latestDate)) {
        latestDate = extracted;
      }
    }
    return latestDate || null;
  }

  return null;
}

export function isScheduleBeforeLoanCutOff(
  dueDateOrYear: string | number | null | undefined,
  monthOrCutoff?: number | string | Date | null,
  cutOffDateArg?: string | Date | null
): boolean {
  let targetYear = 0;
  let targetMonth = 0;
  let cutOffDate: string | Date | null | undefined;

  if (typeof dueDateOrYear === 'number') {
    targetYear = dueDateOrYear;
    targetMonth = typeof monthOrCutoff === 'number' ? monthOrCutoff : 0;
    cutOffDate = cutOffDateArg;
  } else if (typeof dueDateOrYear === 'string') {
    cutOffDate = monthOrCutoff as string | Date | null | undefined;
    const match = dueDateOrYear.trim().match(/^(\d{4})-(\d{1,2})/);
    if (match) {
      targetYear = parseInt(match[1], 10);
      targetMonth = parseInt(match[2], 10);
    } else {
      const d = new Date(dueDateOrYear);
      if (isNaN(d.getTime())) return false;
      targetYear = d.getFullYear();
      targetMonth = d.getMonth() + 1;
    }
  } else {
    return false;
  }

  if (
    !cutOffDate ||
    isNaN(targetYear) ||
    isNaN(targetMonth) ||
    targetMonth < 1 ||
    targetMonth > 12
  ) {
    return false;
  }

  const cutoffInfo = parseLoanCutoffDateInfo(cutOffDate);
  if (!cutoffInfo) return false;

  const targetIndex = targetYear * 12 + targetMonth;
  return targetIndex < cutoffInfo.periodIndex;
}

export async function getInitialLoansCutOffDate(loansOrItems?: any[]): Promise<string | null> {
  return extractLoanCutoffDateFromNotes(loansOrItems);
}

export interface LoanMatrixMonth {
  month: number;
  year?: number;
  dueDate?: string;
  status:
    | 'PAID'
    | 'PARTIAL'
    | 'UNPAID'
    | 'PROJECTED'
    | 'FINISHED'
    | 'FROZEN'
    | 'NONE'
    | 'paid'
    | 'partial'
    | 'unpaid'
    | 'projection'
    | 'frozen'
    | 'not_applicable';
  targetAmount: number;
  paidAmount: number;
  cumulativePaidAmount?: number;
  remainingBalance?: number;
  loanId?: string;
  loanNumber?: string;
  tenor?: number;
  periodNumber?: number;
}

export type MonthLoanCell = LoanMatrixMonth;

export interface LoanMatrixMember {
  id?: string;
  loanId?: string;
  loanNumber?: string;
  loan_number?: string;
  status?: string;
  memberId: string;
  nrp: string;
  nama: string;
  satker?: string | null;
  nomor_referensi?: string | null;
  tanggal_lahir?: string | null;
  loanTypeName?: string;
  loanTypeCode?: string;
  agreedTenorMonths?: number;
  agreed_tenor_months?: number;
  tenor?: number;
  monthlyTarget?: number;
  principalAmount?: number;
  topupSettlementAmount?: number;
  refinancedLoanId?: string | null;
  notes?: string | null;
  disbursedAt?: string | null;
  isLoanActive: boolean;
  totalLoans: number;
  months: Record<number, LoanMatrixMonth>;
  complianceYTD: number;
  ytdCompliance?: number;
  hasDueSchedulesYTD?: boolean;
  dueInstallmentsYTD?: number;
  paidInstallmentsYTD?: number;
  firstInstallmentLabel?: string | null;
  priorYearPaid?: number;
  priorYearRemaining?: number;
  openingPaid?: number;
  openingRemaining?: number;
  totalPaidAllTime?: number;
  paidInstallmentsCount?: number;
  totalInstallmentsCount?: number;
  remainingPrincipalAllTime?: number;
  repaymentProgressPct?: number;
  cutoffDate?: string | null;
  membershipStatus?: string;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  anggota?: {
    id: string;
    nrp: string;
    nama: string;
    satker?: string | null;
    nomor_referensi?: string | null;
    tanggal_lahir?: string | null;
    status?: string;
    membership_status?: string;
    suspended_at?: string | null;
    suspension_reason?: string | null;
  };
  loan_types?: { id: string; code: string; name: string };
}

export type LoanMatrixRow = LoanMatrixMember;

export interface LoanMatrixSummary {
  year?: number;
  cutoffDate?: string | null;
  cutoffYear?: number | null;
  cutoffMonth?: number | null;
  formattedCutoffDate?: string | null;
  complianceYTD: number;
  totalCollectedYTD: number;
  projectedNextMonth: number;
  unpaidMembersCount: number;
  members: LoanMatrixMember[];
}

export interface GetLoanMatrixOptions {
  includeLoanSearch?: string;
  includePaidOff?: boolean;
}

export const getLoanMatrix = async (
  year: number,
  options?: GetLoanMatrixOptions
): Promise<LoanMatrixSummary> => {
  const rawSearch = (options?.includeLoanSearch || '').trim();
  const includeSearchNorm = rawSearch.toLowerCase();
  const includePaidOff = Boolean(options?.includePaidOff);

  const params = new URLSearchParams();
  params.set('year', String(year));
  if (rawSearch) {
    params.set('search', rawSearch);
  }
  if (includePaidOff) {
    params.set('include_paid', 'true');
  }

  const res = await apiFetch<{
    year: number;
    loans: any[];
    schedules: any[];
    repayments: any[];
    cutoffDate: string | null;
  }>(`/api/loans/matrix?${params.toString()}`, { method: 'GET' });

  const startOfYear = `${year}-01-01`;
  const rawLoans = Array.isArray(res.loans) ? res.loans : [];
  const rawSchedules = Array.isArray(res.schedules) ? res.schedules : [];
  const rawRepayments = Array.isArray(res.repayments) ? res.repayments : [];

  const loanById = new Map<string, any>();
  const explicitlyIncludedLoanIds = new Set<string>();

  for (const loan of rawLoans) {
    if (!loan?.id) continue;
    const normalizedLoan = {
      ...loan,
      member: loan.anggota || loan.member,
    };
    loanById.set(String(loan.id), normalizedLoan);
    if (includeSearchNorm) {
      explicitlyIncludedLoanIds.add(String(loan.id));
    }
  }

  const schedules = rawSchedules
    .map((s) => {
      const loan = loanById.get(String(s.loan_id));
      if (!loan) return null;
      return { ...s, loan };
    })
    .filter(Boolean) as any[];

  const repaidByScheduleId: Record<string, number> = {};
  const repaidByLoanId: Record<string, number> = {};
  for (const r of rawRepayments) {
    const amt = Number(r?.amount_paid || 0);
    if (amt <= 0) continue;
    if (r?.schedule_id) {
      repaidByScheduleId[r.schedule_id] = (repaidByScheduleId[r.schedule_id] || 0) + amt;
    }
    if (r?.loan_id) {
      repaidByLoanId[r.loan_id] = (repaidByLoanId[r.loan_id] || 0) + amt;
    }
  }

  const currentMonth = new Date().getMonth() + 1;
  const currentYear = new Date().getFullYear();

  const loansMap: Record<string, LoanMatrixMember> = {};
  let totalTargetYTD = 0;
  let totalCollectedYTD = 0;
  let projectedNextMonth = 0;
  const unpaidMembersSet = new Set<string>();

  const loanBalances: Record<string, number> = {};
  const loanCumulativePaid: Record<string, number> = {};
  const loanPriorYearPaid: Record<string, number> = {};

  const schedulesByLoan: Record<string, any[]> = {};
  schedules.forEach((sched: any) => {
    const loanId = sched?.loan?.id;
    if (!loanId) return;
    if (!schedulesByLoan[loanId]) {
      schedulesByLoan[loanId] = [];
    }
    schedulesByLoan[loanId].push(sched);
  });

  const effectiveRepaidByScheduleId: Record<string, number> = { ...repaidByScheduleId };
  Object.entries(schedulesByLoan).forEach(([loanId, loanSchedules]) => {
    Object.assign(
      effectiveRepaidByScheduleId,
      allocateUnlinkedRepaymentsToSchedules(
        loanSchedules,
        repaidByScheduleId,
        repaidByLoanId[loanId] || 0
      )
    );
  });

  const activeLoanIdsSet = new Set<string>();
  const mismarkedActiveLoanIds = new Set<string>();

  Object.entries(schedulesByLoan).forEach(([loanId, loanSchedules]) => {
    const loan = loanSchedules[0]?.loan;
    if (!loan) return;

    const statusLower = String(loan.status || '').toLowerCase();
    if (['rejected', 'draft', 'cancelled', 'pending'].includes(statusLower)) {
      return;
    }

    const tenor = Number(loan.tenor || loan.agreed_tenor_months || 0);
    const hasUnpaidOrPartialSchedule = loanSchedules.some(
      (s: any) =>
        !resolveSchedulePaymentMetrics(s, s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0)
          .isInstallmentPaid
    );
    const isAllSchedulesPaid =
      loanSchedules.length > 0 &&
      !hasUnpaidOrPartialSchedule &&
      (tenor <= 0 || loanSchedules.length >= tenor);

    const totalPaidFromSchedules = loanSchedules.reduce((sum: number, s: any) => {
      return (
        sum +
        resolveSchedulePaymentMetrics(s, s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0)
          .effectivePaidAmt
      );
    }, 0);
    const principalAmt = Number(loan.principal_amount || loan.amount || 0);
    const computedRemaining = Math.max(
      0,
      principalAmt - Math.max(totalPaidFromSchedules, repaidByLoanId[loanId] || 0)
    );
    const hasPositiveSisaColumn =
      loan.sisa_pinjaman !== null &&
      loan.sisa_pinjaman !== undefined &&
      Number(loan.sisa_pinjaman) > 0;
    const isMismarkedCompleted =
      hasUnpaidOrPartialSchedule ||
      (hasPositiveSisaColumn && (principalAmt <= 0 || computedRemaining > 5));
    const hasZeroRemaining =
      !hasUnpaidOrPartialSchedule &&
      loan.sisa_pinjaman !== null &&
      loan.sisa_pinjaman !== undefined &&
      Number(loan.sisa_pinjaman) <= 0;

    if (isCompletedLoanStatus(statusLower) && isMismarkedCompleted) {
      mismarkedActiveLoanIds.add(loanId);
      activeLoanIdsSet.add(loanId);
      return;
    }

    const isExplicitlyIncluded =
      includePaidOff ||
      (Boolean(includeSearchNorm) &&
        (explicitlyIncludedLoanIds.has(loanId) ||
          String(loan.loan_number || '').toLowerCase().includes(includeSearchNorm)));

    if (isExplicitlyIncluded) {
      activeLoanIdsSet.add(loanId);
      return;
    }

    if (isCompletedLoanStatus(statusLower)) {
      return;
    }

    if (isAllSchedulesPaid || hasZeroRemaining) {
      return;
    }

    activeLoanIdsSet.add(loanId);
  });

  // Fallback untuk pinjaman tanpa baris di loan_schedules
  const syntheticSchedulesToProcess: any[] = [];
  const missingCompletedLoans: any[] = [];

  for (const loan of loanById.values()) {
    const loanId = String(loan.id);
    if (schedulesByLoan[loanId]) continue;
    const member = loan.member || loan.anggota;
    if (!member) continue;

    const statusLower = String(loan.status || '').trim().toLowerCase();
    if (['rejected', 'draft', 'cancelled', 'pending'].includes(statusLower)) continue;

    const isExplicit =
      includePaidOff ||
      (Boolean(includeSearchNorm) &&
        (explicitlyIncludedLoanIds.has(loanId) ||
          String(loan.loan_number || '').toLowerCase().includes(includeSearchNorm)));

    const hasZeroRemaining =
      loan.sisa_pinjaman !== null &&
      loan.sisa_pinjaman !== undefined &&
      Number(loan.sisa_pinjaman) <= 0;

    if (isActiveLoanStatus(loan.status) && !hasZeroRemaining) {
      const syntheticSchedules = buildFallbackSchedulesForLoan(loan);
      schedulesByLoan[loanId] = syntheticSchedules;
      activeLoanIdsSet.add(loanId);
      syntheticSchedulesToProcess.push(...syntheticSchedules);
      Object.assign(
        effectiveRepaidByScheduleId,
        allocateUnlinkedRepaymentsToSchedules(
          syntheticSchedules,
          repaidByScheduleId,
          repaidByLoanId[loanId] || 0
        )
      );
    } else if (isExplicit) {
      missingCompletedLoans.push(loan);
    }
  }

  const activeSchedules = [
    ...schedules.filter((sched: any) => sched?.loan?.id && activeLoanIdsSet.has(sched.loan.id)),
    ...syntheticSchedulesToProcess,
  ];

  activeSchedules.forEach((sched: any) => {
    const loan = sched.loan;
    if (!loan) return;
    const member = loan.member || loan.anggota;
    if (!member) return;

    const schedRepaidAmt = sched.id ? effectiveRepaidByScheduleId[sched.id] || 0 : 0;
    const { targetAmt, effectivePaidAmt, isInstallmentPaid } = resolveSchedulePaymentMetrics(
      sched,
      schedRepaidAmt
    );

    const { year: scheduleYear, month } = parseDueDateYearMonth(sched.due_date);

    const isBeforeYear =
      (scheduleYear > 0 && scheduleYear < year) ||
      Boolean(sched.due_date && sched.due_date < startOfYear);

    if (loanPriorYearPaid[loan.id] === undefined) {
      loanPriorYearPaid[loan.id] = 0;
    }
    if (isBeforeYear) {
      loanPriorYearPaid[loan.id] += effectivePaidAmt;
    }

    if (loanBalances[loan.id] === undefined) {
      const expectedTotal =
        (Number(loan.tenor) || 0) *
        (Number(loan.monthly_target || loan.planned_installment_amount) || 0);
      loanBalances[loan.id] =
        expectedTotal > 0 ? expectedTotal : Number(loan.principal_amount || loan.amount || 0);
    }

    loanBalances[loan.id] -= effectivePaidAmt;

    if (loanCumulativePaid[loan.id] === undefined) {
      loanCumulativePaid[loan.id] = 0;
    }
    loanCumulativePaid[loan.id] += effectivePaidAmt;

    const loanType = loan.loan_types || loan.loanType || loan.loan_type;
    const isMismarkedActive = mismarkedActiveLoanIds.has(loan.id);
    const effectiveLoanStatus = isMismarkedActive ? 'active' : loan.status;

    if (!loansMap[loan.id]) {
      const isLoanActive = isMismarkedActive || isActiveLoanStatus(effectiveLoanStatus);
      loansMap[loan.id] = {
        id: loan.id,
        loanId: loan.id,
        loanNumber: loan.loan_number || '',
        status: effectiveLoanStatus,
        memberId: member.id,
        nrp: member.nrp,
        nama: member.nama,
        satker: member.satker ?? null,
        nomor_referensi: member.nomor_referensi ?? null,
        tanggal_lahir: member.tanggal_lahir ?? loan.tanggal_lahir ?? null,
        loanTypeName: loanType?.name || loan.loanTypeName || 'Pinjaman Reguler',
        loanTypeCode: loanType?.code || loan.loanTypeCode || 'REGULER',
        agreedTenorMonths: Number(loan.agreed_tenor_months || loan.tenor || 0),
        tenor: Number(loan.tenor || 0),
        monthlyTarget: Number(loan.monthly_target || loan.planned_installment_amount || 0),
        principalAmount: Number(loan.principal_amount || loan.amount || 0),
        topupSettlementAmount: Number(loan.topup_settlement_amount || 0),
        refinancedLoanId: loan.refinanced_loan_id || null,
        notes: loan.notes || null,
        disbursedAt: loan.disbursed_at || null,
        isLoanActive,
        totalLoans: 1,
        months: {},
        complianceYTD: 0,
        ytdCompliance: 0,
        hasDueSchedulesYTD: false,
        dueInstallmentsYTD: 0,
        paidInstallmentsYTD: 0,
        firstInstallmentLabel: null,
        priorYearPaid: 0,
        priorYearRemaining: 0,
        openingPaid: 0,
        openingRemaining: 0,
        cutoffDate: null,
        membershipStatus: member.membership_status,
        suspendedAt: member.suspended_at ?? null,
        suspensionReason: member.suspension_reason ?? null,
        anggota: member,
        loan_types: loanType,
      };

      for (let i = 1; i <= 12; i++) {
        loansMap[loan.id].months[i] = {
          month: i,
          year,
          status: 'NONE',
          targetAmount: 0,
          paidAmount: 0,
          loanId: loan.id,
          loanNumber: loan.loan_number,
          tenor: loan.tenor,
        };
      }
    } else {
      if (isMismarkedActive || isActiveLoanStatus(effectiveLoanStatus)) {
        loansMap[loan.id].isLoanActive = true;
      }
      if (effectiveLoanStatus) {
        loansMap[loan.id].status = effectiveLoanStatus;
      }
    }

    const isLoanCompleted = !isMismarkedActive && isCompletedLoanStatus(effectiveLoanStatus);
    const isMemberSuspended = (member.membership_status || '').toUpperCase() === 'SUSPENDED';

    if (scheduleYear === year) {
      let cellStatus: LoanMatrixMonth['status'] = 'NONE';

      if (scheduleYear > currentYear || (scheduleYear === currentYear && month > currentMonth)) {
        if (isInstallmentPaid) {
          cellStatus = isLoanCompleted ? 'FINISHED' : 'PAID';
          totalTargetYTD += targetAmt;
          totalCollectedYTD += effectivePaidAmt;
        } else if (effectivePaidAmt > 0) {
          cellStatus = isLoanCompleted ? 'FINISHED' : 'PARTIAL';
          totalTargetYTD += targetAmt;
          totalCollectedYTD += effectivePaidAmt;
        } else if (!isLoanCompleted && isMemberSuspended) {
          cellStatus = 'FROZEN';
        } else {
          cellStatus = isLoanCompleted ? 'FINISHED' : 'PROJECTED';
          if (!isLoanCompleted && month === currentMonth + 1 && scheduleYear === currentYear) {
            projectedNextMonth += targetAmt;
          }
        }
      } else {
        if (isInstallmentPaid) {
          totalTargetYTD += targetAmt;
          totalCollectedYTD += effectivePaidAmt;
          cellStatus = isLoanCompleted ? 'FINISHED' : 'PAID';
        } else if (effectivePaidAmt > 0) {
          totalTargetYTD += targetAmt;
          totalCollectedYTD += effectivePaidAmt;
          cellStatus = isLoanCompleted ? 'FINISHED' : 'PARTIAL';
        } else if (!isLoanCompleted && isMemberSuspended) {
          cellStatus = 'FROZEN';
        } else {
          totalTargetYTD += targetAmt;
          totalCollectedYTD += effectivePaidAmt;
          cellStatus = isLoanCompleted ? 'FINISHED' : 'UNPAID';
          if (!isLoanCompleted && month === currentMonth && scheduleYear === currentYear) {
            unpaidMembersSet.add(member.id);
          }
        }
      }

      if (isLoanCompleted && cellStatus !== 'PAID') {
        cellStatus = 'FINISHED';
      }

      loansMap[loan.id].months[month] = {
        month,
        year: scheduleYear,
        dueDate: sched.due_date,
        status: cellStatus,
        targetAmount: targetAmt,
        paidAmount: effectivePaidAmt,
        cumulativePaidAmount: loanCumulativePaid[loan.id],
        remainingBalance: isLoanCompleted ? 0 : Math.max(0, loanBalances[loan.id]),
        loanId: loan.id,
        loanNumber: loan.loan_number,
        tenor: loan.tenor,
        periodNumber: sched.period_number,
      };
    }
  });

  const memberLoanCounts: Record<string, number> = {};
  Object.values(loansMap).forEach((row) => {
    memberLoanCounts[row.memberId] = (memberLoanCounts[row.memberId] || 0) + 1;
  });
  Object.values(loansMap).forEach((row) => {
    row.totalLoans = memberLoanCounts[row.memberId] || 1;
  });

  Object.values(loansMap).forEach((row) => {
    let dueInstallmentsYTD = 0;
    let paidInstallmentsYTD = 0;
    let firstProjectedMonth = 0;
    let lastActiveMonth = 0;

    for (let i = 1; i <= 12; i++) {
      const m = row.months[i];
      const normStatus = (m.status || '').toUpperCase();
      if (
        normStatus === 'PAID' ||
        normStatus === 'PARTIAL' ||
        normStatus === 'UNPAID' ||
        normStatus === 'FINISHED'
      ) {
        dueInstallmentsYTD += 1;
        if (m.targetAmount > 0) {
          paidInstallmentsYTD += Math.min(1, m.paidAmount / m.targetAmount);
        } else if (normStatus === 'PAID' || normStatus === 'FINISHED') {
          paidInstallmentsYTD += 1;
        }
        lastActiveMonth = i;
      } else if (
        (normStatus === 'PROJECTED' || normStatus === 'PROJECTION') &&
        firstProjectedMonth === 0
      ) {
        firstProjectedMonth = i;
      }
    }

    const isRowCompleted = !row.isLoanActive || isCompletedLoanStatus(row.status);

    if (isRowCompleted) {
      row.complianceYTD = 100;
      row.ytdCompliance = 100;
      row.hasDueSchedulesYTD = true;
      row.dueInstallmentsYTD = dueInstallmentsYTD;
      row.paidInstallmentsYTD = paidInstallmentsYTD;
      row.firstInstallmentLabel = null;
      for (let i = 1; i <= 12; i++) {
        const normStatus = (row.months[i].status || '').toUpperCase();
        if (normStatus !== 'NONE' && normStatus !== 'NOT_APPLICABLE') {
          if (normStatus !== 'PAID') {
            row.months[i].status = 'FINISHED';
          }
          row.months[i].remainingBalance = 0;
        }
      }
    } else {
      const ytdCompliance =
        dueInstallmentsYTD <= 0
          ? 0
          : Math.min(100, Math.round((paidInstallmentsYTD / dueInstallmentsYTD) * 100));

      row.complianceYTD = ytdCompliance;
      row.ytdCompliance = ytdCompliance;
      row.hasDueSchedulesYTD = dueInstallmentsYTD > 0;
      row.dueInstallmentsYTD = dueInstallmentsYTD;
      row.paidInstallmentsYTD = paidInstallmentsYTD;
      row.firstInstallmentLabel =
        firstProjectedMonth > 0 ? `${MONTH_NAMES[firstProjectedMonth - 1]} ${year}` : null;

      if (!row.isLoanActive && lastActiveMonth > 0) {
        for (let i = lastActiveMonth + 1; i <= 12; i++) {
          row.months[i].status = 'FINISHED';
          row.months[i].remainingBalance = 0;
        }
      }
    }

    const rowId = row.id || row.loanId || '';
    const priorYearPaid = loanPriorYearPaid[rowId] || 0;
    const priorYearRemaining = isRowCompleted
      ? 0
      : Math.max(0, Number(row.principalAmount || 0) - priorYearPaid);

    const allSchedules = schedulesByLoan[rowId] || [];
    const totalTenor = Number(
      row.agreedTenorMonths || row.agreed_tenor_months || row.tenor || allSchedules.length || 0
    );
    const principalAmount = Number(row.principalAmount || 0);

    const totalPaidFromSchedules = allSchedules.reduce((sum: number, s: any) => {
      const { effectivePaidAmt } = resolveSchedulePaymentMetrics(
        s,
        s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0
      );
      return sum + effectivePaidAmt;
    }, 0);
    const totalPaidAllTime = Math.max(totalPaidFromSchedules, repaidByLoanId[rowId] || 0);

    const paidInstallmentsCount = allSchedules.filter(
      (s: any) =>
        resolveSchedulePaymentMetrics(s, s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0)
          .isInstallmentPaid
    ).length;

    const remainingPrincipalAllTime = Math.max(0, principalAmount - totalPaidAllTime);
    const repaymentProgressPct =
      principalAmount > 0
        ? Math.min(100, Math.round((totalPaidAllTime / principalAmount) * 100))
        : 0;

    row.openingPaid = priorYearPaid;
    row.openingRemaining = priorYearRemaining;
    row.priorYearPaid = priorYearPaid;
    row.priorYearRemaining = priorYearRemaining;
    row.totalPaidAllTime = totalPaidAllTime;
    row.paidInstallmentsCount = paidInstallmentsCount;
    row.totalInstallmentsCount = totalTenor;
    row.remainingPrincipalAllTime = remainingPrincipalAllTime;
    row.repaymentProgressPct = repaymentProgressPct;
    row.cutoffDate = null;
  });

  if (missingCompletedLoans.length > 0) {
    let addedMissingLoan = false;
    missingCompletedLoans.forEach((loan: any) => {
      const member = loan.member || loan.anggota;
      if (!loan?.id || !member || loansMap[loan.id]) return;
      addedMissingLoan = true;
      const loanType = loan.loan_types || loan.loanType || loan.loan_type;
      const principalAmt = Number(loan.principal_amount || loan.amount || 0);
      const tenorVal = Number(loan.agreed_tenor_months || loan.tenor || 0);
      const isLoanActive = isActiveLoanStatus(loan.status);
      const emptyMonths: Record<number, LoanMatrixMonth> = {};
      for (let i = 1; i <= 12; i++) {
        emptyMonths[i] = {
          month: i,
          year,
          status: 'NONE',
          targetAmount: 0,
          paidAmount: 0,
          loanId: loan.id,
          loanNumber: loan.loan_number,
          tenor: loan.tenor,
        };
      }
      loansMap[loan.id] = {
        id: loan.id,
        loanId: loan.id,
        loanNumber: loan.loan_number || '',
        status: loan.status || 'completed',
        memberId: member.id,
        nrp: member.nrp,
        nama: member.nama,
        satker: member.satker ?? null,
        nomor_referensi: member.nomor_referensi ?? null,
        tanggal_lahir: member.tanggal_lahir ?? loan.tanggal_lahir ?? null,
        loanTypeName: loanType?.name || 'Pinjaman Reguler',
        loanTypeCode: loanType?.code || 'REGULER',
        agreedTenorMonths: tenorVal,
        tenor: Number(loan.tenor || tenorVal || 0),
        monthlyTarget: Number(loan.monthly_target || loan.planned_installment_amount || 0),
        principalAmount: principalAmt,
        topupSettlementAmount: Number(loan.topup_settlement_amount || 0),
        refinancedLoanId: loan.refinanced_loan_id || null,
        notes: loan.notes || null,
        disbursedAt: loan.disbursed_at || null,
        isLoanActive,
        totalLoans: 1,
        months: emptyMonths,
        complianceYTD: isLoanActive ? 0 : 100,
        ytdCompliance: isLoanActive ? 0 : 100,
        hasDueSchedulesYTD: !isLoanActive,
        dueInstallmentsYTD: tenorVal,
        paidInstallmentsYTD: isLoanActive ? 0 : tenorVal,
        firstInstallmentLabel: null,
        priorYearPaid: isLoanActive ? 0 : principalAmt,
        priorYearRemaining: isLoanActive ? principalAmt : 0,
        openingPaid: isLoanActive ? 0 : principalAmt,
        openingRemaining: isLoanActive ? principalAmt : 0,
        totalPaidAllTime: isLoanActive ? 0 : principalAmt,
        paidInstallmentsCount: isLoanActive ? 0 : tenorVal,
        totalInstallmentsCount: tenorVal,
        remainingPrincipalAllTime: isLoanActive ? principalAmt : 0,
        repaymentProgressPct: isLoanActive ? 0 : 100,
        cutoffDate: null,
        membershipStatus: member.membership_status,
        suspendedAt: member.suspended_at ?? null,
        suspensionReason: member.suspension_reason ?? null,
        anggota: member,
        loan_types: loanType,
      };
    });

    if (addedMissingLoan) {
      const updatedCounts: Record<string, number> = {};
      Object.values(loansMap).forEach((r) => {
        updatedCounts[r.memberId] = (updatedCounts[r.memberId] || 0) + 1;
      });
      Object.values(loansMap).forEach((r) => {
        r.totalLoans = updatedCounts[r.memberId] || 1;
      });
    }
  }

  const overallComplianceYTD = totalTargetYTD > 0 ? (totalCollectedYTD / totalTargetYTD) * 100 : 0;

  return {
    year,
    cutoffDate: null,
    cutoffYear: null,
    cutoffMonth: null,
    formattedCutoffDate: null,
    complianceYTD: overallComplianceYTD,
    totalCollectedYTD,
    projectedNextMonth,
    unpaidMembersCount: unpaidMembersSet.size,
    members: Object.values(loansMap),
  };
};

export const getCumulativePaidUpToMonth = (
  member: LoanMatrixMember,
  targetMonth: number,
  _targetYear?: number
): number => {
  if (!member || !member.months) return 0;
  const targetCell = member.months[targetMonth];
  if (targetCell?.cumulativePaidAmount !== undefined) {
    return targetCell.cumulativePaidAmount;
  }
  let total = 0;
  const targetLoanId = targetCell?.loanId;
  for (let m = 1; m <= targetMonth; m++) {
    const cell = member.months[m];
    if (cell && (!targetLoanId || cell.loanId === targetLoanId)) {
      total += Number(cell.paidAmount || 0);
    }
  }
  return total;
};

export const getLoanMatrixAvailableYears = async (): Promise<number[]> => {
  const currentYear = new Date().getFullYear();
  try {
    const res = await apiFetch<{ loans?: any[]; schedules?: any[] }>(
      '/api/loans/matrix?include_paid=true',
      { method: 'GET' }
    );
    const loans = Array.isArray(res?.loans) ? res.loans : [];
    const schedules = Array.isArray(res?.schedules) ? res.schedules : [];

    let startYear = currentYear;
    let endYear = currentYear;

    for (const loan of loans) {
      if (!isActiveLoanStatus(loan?.status)) continue;
      const loanDateStr = loan.disbursed_at || loan.transaction_date || loan.created_at;
      if (loanDateStr) {
        const parsedYear = new Date(loanDateStr).getFullYear();
        if (!isNaN(parsedYear) && parsedYear < startYear) {
          startYear = parsedYear;
        }
      }
    }

    for (const sched of schedules) {
      if (sched?.due_date) {
        const parsedYear = parseDueDateYearMonth(sched.due_date).year;
        if (parsedYear > endYear) {
          endYear = parsedYear;
        }
      }
    }

    const years: number[] = [];
    for (let y = endYear; y >= startYear; y--) {
      years.push(y);
    }

    return years.length > 0 ? years : [currentYear];
  } catch (err) {
    console.error('Error fetching available loan matrix years:', err);
    return [currentYear];
  }
};

export interface LoanGridPeriod {
  id: string;
  loanId: string;
  periodNumber: number;
  dueDate: string;
  targetAmount: number;
  principalPortion?: number;
  marginPortion?: number;
  paidAmount: number;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'PROJECTED';
  label: string;
  isCurrentMonth: boolean;
  repayments: Array<{
    id: string;
    amountPaid: number;
    principalPortion?: number;
    marginPortion?: number;
    paymentDate: string;
    paymentMethod: string;
    notes: string | null;
    receiptNumber?: string | null;
  }>;
}

export interface LoanInteractiveGridSummary {
  loanId: string;
  loanNumber: string;
  memberId: string;
  memberName: string;
  memberNrp: string;
  principalAmount: number;
  itemDescription?: string | null;
  costPrice?: number;
  markupAmount?: number;
  tenor: number;
  monthlyTarget: number;
  disbursedAt: string | null;
  totalPaid: number;
  sisaPinjaman: number;
  isBalanced: boolean;
  periods: LoanGridPeriod[];
  notes?: string | null;
  sisa_pinjaman?: number;
  jumlah_terangsur?: number;
  cutoffDate?: string | null;
  formattedCutoffDate?: string | null;
  openingPaidBalance?: number;
  openingRemainingBalance?: number;
  openingPaidPeriodsCount?: number;
  forwardPaidTotal?: number;
}

export const getLoanInteractiveGrid = async (
  loanId: string
): Promise<LoanInteractiveGridSummary> => {
  const res = await apiFetch<{
    loan: any;
    schedules: any[];
    repayments: any[];
  }>(`/api/loans/${encodeURIComponent(loanId)}`, { method: 'GET' });

  const loan = res?.loan;
  if (!loan) {
    throw new Error(`Pinjaman dengan ID ${loanId} tidak ditemukan`);
  }

  const schedules = Array.isArray(res?.schedules)
    ? res.schedules
    : Array.isArray(loan.loan_schedules)
      ? loan.loan_schedules
      : [];
  const repayments = Array.isArray(res?.repayments)
    ? res.repayments
    : Array.isArray(loan.loan_repayments)
      ? loan.loan_repayments
      : [];

  const principalAmount = Number(loan.principal_amount || loan.amount || 0);
  const tenor = Number(loan.tenor || 0);
  const monthlyTarget = Number(loan.monthly_target || 0);

  const openingPaidBalance = 0;
  const openingRemainingBalance = principalAmount;
  const openingPaidPeriodsCount = 0;
  const targetSchedulesForGrid = schedules;

  const gridDirectRepaidByScheduleId: Record<string, number> = {};
  repayments.forEach((r: any) => {
    const amt = Number(r?.amount_paid || 0);
    if (amt > 0 && r?.schedule_id) {
      gridDirectRepaidByScheduleId[r.schedule_id] =
        (gridDirectRepaidByScheduleId[r.schedule_id] || 0) + amt;
    }
  });
  const totalPaidFromRepayments = repayments.reduce(
    (sum: number, r: any) => sum + Number(r.amount_paid || 0),
    0
  );
  const gridEffectiveRepaidByScheduleId = allocateUnlinkedRepaymentsToSchedules(
    targetSchedulesForGrid,
    gridDirectRepaidByScheduleId,
    totalPaidFromRepayments
  );
  const totalPaidFromSchedules = targetSchedulesForGrid.reduce((sum: number, s: any) => {
    const { effectivePaidAmt } = resolveSchedulePaymentMetrics(
      s,
      s?.id ? gridEffectiveRepaidByScheduleId[s.id] || 0 : 0
    );
    return sum + effectivePaidAmt;
  }, 0);
  const totalPaid = Math.max(totalPaidFromRepayments, totalPaidFromSchedules);
  const forwardPaidTotal = totalPaid;

  const isLoanMarkedCompleted = isCompletedLoanStatus(loan.status);
  const sisaPinjaman = isLoanMarkedCompleted ? 0 : Math.max(0, principalAmount - totalPaid);
  const isBalanced = isLoanMarkedCompleted || totalPaid >= principalAmount;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const todayStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const periods: LoanGridPeriod[] = targetSchedulesForGrid.map((sched: any) => {
    const { year: sYear, month: sMonth } = parseDueDateYearMonth(sched.due_date);
    const isCurrentMonth = sYear === currentYear && sMonth === currentMonth;

    const schedRepayments = repayments
      .filter((r: any) => r.schedule_id === sched.id)
      .map((r: any) => ({
        id: r.id,
        amountPaid: Number(r.amount_paid || 0),
        principalPortion:
          r.principal_portion !== undefined ? Number(r.principal_portion) : undefined,
        marginPortion: r.margin_portion !== undefined ? Number(r.margin_portion) : undefined,
        paymentDate: r.payment_date || r.transaction_date,
        paymentMethod: r.payment_method || 'transfer',
        notes: r.notes || null,
        receiptNumber: r.receipt_number || null,
      }));

    const {
      targetAmt: rawTargetAmt,
      effectivePaidAmt: rawEffectivePaidAmt,
      isInstallmentPaid: isSettled,
    } = resolveSchedulePaymentMetrics(
      sched,
      sched?.id ? gridEffectiveRepaidByScheduleId[sched.id] || 0 : 0
    );

    const targetAmount = Math.round(rawTargetAmt);
    const paidAmount = Math.round(rawEffectivePaidAmt);

    let status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'PROJECTED';
    if (isSettled) {
      status = 'PAID';
    } else if (paidAmount > 0) {
      status = 'PARTIAL';
    } else if (sched.due_date > todayStr) {
      status = 'PROJECTED';
    } else {
      status = 'UNPAID';
    }

    const monthName = MONTH_NAMES[sMonth - 1] || 'Bln';
    const yearShort = String(sYear).slice(-2);
    const label = `Bulan ${sched.period_number} [${monthName}-${yearShort}]`;

    return {
      id: sched.id,
      loanId: sched.loan_id,
      periodNumber: Number(sched.period_number),
      dueDate: sched.due_date,
      targetAmount,
      principalPortion:
        sched.principal_portion !== undefined ? Number(sched.principal_portion) : undefined,
      marginPortion:
        sched.margin_portion !== undefined ? Number(sched.margin_portion) : undefined,
      paidAmount,
      status,
      label,
      isCurrentMonth,
      repayments: schedRepayments,
    };
  });

  const member = loan.anggota || loan.member;

  return {
    loanId: loan.id,
    loanNumber: loan.loan_number || '',
    memberId: member?.id || loan.member_id || '',
    memberName: member?.nama || '',
    memberNrp: member?.nrp || '',
    principalAmount,
    itemDescription: loan.item_description ?? null,
    costPrice: loan.cost_price !== undefined ? Number(loan.cost_price) : undefined,
    markupAmount: loan.markup_amount !== undefined ? Number(loan.markup_amount) : undefined,
    tenor,
    monthlyTarget,
    disbursedAt: loan.disbursed_at || null,
    totalPaid,
    sisaPinjaman,
    isBalanced,
    periods,
    notes: loan.notes || null,
    cutoffDate: null,
    formattedCutoffDate: null,
    openingPaidBalance,
    openingRemainingBalance,
    openingPaidPeriodsCount,
    forwardPaidTotal,
  };
};

export const calculateRemainingInstallmentDeficit = (
  targetAmount: number,
  paidAmount: number
): number => {
  const target = Number(targetAmount || 0);
  const paid = Number(paidAmount || 0);
  return Math.max(0, Math.round(target - paid));
};

export const toggleLoanSchedulePaid = async (
  scheduleId: string,
  paid: boolean,
  payload?: {
    amount?: number;
    receiptNo?: string;
    notes?: string;
    paymentMethod?: string;
  }
): Promise<void> => {
  if (paid) {
    const notesDetail =
      [payload?.receiptNo ? `Kwitansi: ${payload.receiptNo}` : '', payload?.notes || '']
        .filter(Boolean)
        .join(' - ') || 'Pelunasan Angsuran Pinjaman';

    await apiFetch<{ success?: boolean }>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'pay',
        schedule_id: scheduleId,
        amount_paid:
          payload?.amount !== undefined ? Math.round(Number(payload.amount)) : undefined,
        payment_method: payload?.paymentMethod || 'CASH',
        receipt_number: payload?.receiptNo?.trim() || undefined,
        notes: notesDetail,
      }),
    });
    return;
  }

  await apiFetch<{ success?: boolean }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'cancel_payment',
      schedule_id: scheduleId,
    }),
  });
};

export const uncheckAllLoanSchedules = async (loanId: string): Promise<void> => {
  const detail = await apiFetch<{ schedules?: any[]; loan?: { loan_schedules?: any[] } }>(
    `/api/loans/${encodeURIComponent(loanId)}`,
    { method: 'GET' }
  );
  const schedules = detail?.schedules ?? detail?.loan?.loan_schedules ?? [];
  const paidSchedules = schedules.filter(
    (s: any) =>
      Number(s?.paid_amount || 0) > 0 || String(s?.status || '').trim().toLowerCase() !== 'unpaid'
  );

  for (const sched of paidSchedules) {
    await apiFetch<{ success?: boolean }>('/api/loans/repayments', {
      method: 'POST',
      body: JSON.stringify({
        action: 'cancel_payment',
        schedule_id: sched.id,
      }),
    });
  }
};

export const autoReconcileLoanInstallments = async (
  loanId: string,
  totalPaidAvailable: number
): Promise<{
  success: boolean;
  message: string;
  reconciledCount: number;
  remainingAmount: number;
}> => {
  await uncheckAllLoanSchedules(loanId);

  const amount = Math.round(Math.max(0, Number(totalPaidAvailable) || 0));
  if (amount <= 0) {
    return {
      success: true,
      message: 'Jadwal angsuran berhasil direset.',
      reconciledCount: 0,
      remainingAmount: 0,
    };
  }

  const res = await apiFetch<{
    success?: boolean;
    excess_amount?: number;
    repayments?: any[];
  }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'pay',
      loan_id: loanId,
      amount_paid: amount,
      payment_method: 'POTONG_GAJI',
      record_cash_flow: false,
      notes: 'Rekonsiliasi Otomatis Saldo Terangsur',
    }),
  });

  const reconciledCount = Array.isArray(res?.repayments) ? res.repayments.length : 0;
  const remainingAmount = Number(res?.excess_amount ?? 0);

  return {
    success: true,
    message: `Berhasil merekonsiliasi ${reconciledCount} termin angsuran.`,
    reconciledCount,
    remainingAmount,
  };
};

export const checkAllLoanUpToCurrentMonth = async (
  loanId: string
): Promise<{ checkedCount: number }> => {
  const detail = await apiFetch<{ schedules?: any[]; loan?: { loan_schedules?: any[] } }>(
    `/api/loans/${encodeURIComponent(loanId)}`,
    { method: 'GET' }
  );
  const schedules = detail?.schedules ?? detail?.loan?.loan_schedules ?? [];

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const lastDay = new Date(currentYear, currentMonth, 0).getDate();
  const endOfMonthStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const targetIds = schedules
    .filter((s: any) => {
      const st = String(s?.status || '').trim().toLowerCase();
      if (st === 'paid') return false;
      const due = String(s?.due_date || '').slice(0, 10);
      return Boolean(due && due <= endOfMonthStr);
    })
    .map((s: any) => String(s.id));

  if (targetIds.length === 0) {
    return { checkedCount: 0 };
  }

  const res = await apiFetch<{ settledCount?: number }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'bulk_settle',
      loan_id: loanId,
      schedule_ids: targetIds,
      payment_method: 'CASH',
      record_cash_flow: true,
      notes: 'Pelunasan otomatis s/d bulan berjalan',
    }),
  });

  return { checkedCount: Number(res?.settledCount ?? targetIds.length) };
};

/**
 * Dapatkan saldo terangsur awal / baseline dari data pinjaman (impor Excel / riil)
 */
export const getImportedRepaidBalance = (loan: any): number => {
  if (!loan) return 0;
  if (loan.jumlah_terangsur && Number(loan.jumlah_terangsur) > 0) {
    return Number(loan.jumlah_terangsur);
  }
  const principal = Number(loan.principal_amount || loan.amount || loan.principalAmount || 0);
  const sisa = Number(loan.sisa_pinjaman ?? loan.sisaPinjaman ?? 0);
  if (principal > 0 && sisa >= 0 && sisa <= principal) {
    const paidFromSisa = principal - sisa;
    if (paidFromSisa > 0) return paidFromSisa;
  }
  if (loan.totalPaid && Number(loan.totalPaid) > 0) {
    return Number(loan.totalPaid);
  }
  return 0;
};

export interface BulkLoanProgress {
  processed: number;
  total: number;
  currentMemberName?: string;
  currentLoanNumber?: string;
}

export interface BulkLoanResult {
  totalLoans: number;
  totalSuccess: number;
  totalFailed: number;
  successCount: number;
  failCount: number;
  totalInstallmentsPaid?: number;
  totalAmountCollected?: number;
  errors?: Array<{ loanId: string; error: string }>;
  errorMessages?: string[];
}

export interface BulkCheckLoansOptions {
  targetYear?: number;
  targetMonth?: number;
  paymentDate?: string;
  loanIds?: string[];
  restrictToTargetYear?: boolean;
  useEffectivePeriodDate?: boolean;
  recordCashFlow?: boolean;
}

/**
 * Menjalankan centang lunas massal s/d bulan tertentu (atau bulan berjalan) untuk pinjaman aktif
 * melalui `POST /api/loans/repayments` (`action: 'matrix_bulk_settle'`).
 */
export const bulkCheckAllLoansUpToMonth = async (
  options: BulkCheckLoansOptions = {},
  onProgress?: (progress: BulkLoanProgress) => void
): Promise<BulkLoanResult> => {
  const now = new Date();
  const targetYear = options.targetYear ?? now.getFullYear();
  const targetMonth = Math.min(12, Math.max(1, options.targetMonth ?? now.getMonth() + 1));

  const res = await apiFetch<BulkLoanResult & { success?: boolean }>('/api/loans/repayments', {
    method: 'POST',
    body: JSON.stringify({
      action: 'matrix_bulk_settle',
      cutoff_year: targetYear,
      cutoff_month: targetMonth,
      loan_ids: options.loanIds,
      restrict_to_target_year: Boolean(options.restrictToTargetYear),
      record_cash_flow: options.recordCashFlow !== false,
      payment_method: 'POTONG_GAJI',
    }),
  });

  if (onProgress) {
    onProgress({
      processed: Number(res.totalLoans ?? 0),
      total: Number(res.totalLoans ?? 0),
    });
  }

  return {
    totalLoans: Number(res.totalLoans ?? 0),
    totalSuccess: Number(res.totalSuccess ?? res.successCount ?? 0),
    totalFailed: Number(res.totalFailed ?? res.failCount ?? 0),
    successCount: Number(res.successCount ?? res.totalSuccess ?? 0),
    failCount: Number(res.failCount ?? res.totalFailed ?? 0),
    totalInstallmentsPaid: Number(res.totalInstallmentsPaid ?? 0),
    totalAmountCollected: Number(res.totalAmountCollected ?? 0),
    errors: Array.isArray(res.errors) ? res.errors : [],
    errorMessages: Array.isArray(res.errorMessages) ? res.errorMessages : [],
  };
};

export const bulkCheckAllLoansUpToCurrentMonth = async (
  onProgress?: (progress: BulkLoanProgress) => void
): Promise<BulkLoanResult> => {
  return bulkCheckAllLoansUpToMonth({}, onProgress);
};

export async function bulkAutoReconcileLoans(
  onProgress?: (
    current: number,
    total: number,
    loanNumber: string,
    progressObj?: BulkLoanProgress
  ) => void
): Promise<{
  totalLoans: number;
  totalSuccess: number;
  totalFailed: number;
  successCount: number;
  failCount: number;
  errors: string[];
  errorMessages: string[];
}> {
  const res = await apiFetch<{ loans?: any[] }>('/api/loans/matrix?include_paid=false', {
    method: 'GET',
  });
  const loans = (res?.loans ?? []).filter((l) => isActiveLoanStatus(l?.status));
  const total = loans.length;
  let totalSuccess = 0;
  let totalFailed = 0;
  const errors: string[] = [];

  for (let i = 0; i < loans.length; i++) {
    const loan = loans[i];
    const memberName = loan.anggota?.nama || `Pinjaman ${loan.loan_number || loan.id}`;
    const loanNumber = loan.loan_number || loan.id;

    if (onProgress) {
      const progressObj: BulkLoanProgress = {
        processed: i + 1,
        total,
        currentMemberName: memberName,
        currentLoanNumber: loanNumber,
      };
      onProgress(i + 1, total, loanNumber, progressObj);
    }

    try {
      const targetPaid = getImportedRepaidBalance(loan);
      if (targetPaid > 0) {
        await autoReconcileLoanInstallments(loan.id, targetPaid);
      }
      totalSuccess += 1;
    } catch (err: any) {
      totalFailed += 1;
      errors.push(`${loanNumber}: ${err?.message || String(err)}`);
    }
  }

  return {
    totalLoans: total,
    totalSuccess,
    totalFailed,
    successCount: totalSuccess,
    failCount: totalFailed,
    errors,
    errorMessages: errors,
  };
}

export const bulkAutoReconcileLoansUpToImportedBalance = bulkAutoReconcileLoans;

export const bulkAutoReconcileAllLoans = async (
  onProgress?: (progress: BulkLoanProgress) => void
): Promise<BulkLoanResult> => {
  const res = await bulkAutoReconcileLoans(
    onProgress
      ? (current: number, total: number, loanNumber: string, progressObj?: BulkLoanProgress) => {
          onProgress(
            progressObj || {
              processed: current,
              total,
              currentLoanNumber: loanNumber,
            }
          );
        }
      : undefined
  );

  return {
    totalLoans: res.totalLoans,
    totalSuccess: res.totalSuccess,
    totalFailed: res.totalFailed,
    successCount: res.successCount,
    failCount: res.failCount,
    errors: res.errors.map((err) => {
      const parts = err.split(':');
      return {
        loanId: parts[0]?.trim() || '',
        error: parts.slice(1).join(':').trim() || err,
      };
    }),
    errorMessages: res.errors,
  };
};
