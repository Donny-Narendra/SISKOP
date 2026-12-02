import { supabase } from '../lib/supabaseClient';
import { calculateRepaymentPortions } from './loanService';
import {
  generateNextCompactRegister,
  incrementCompactRegister,
} from '../utils/receiptGenerator';
import { fetchAllPaginatedSafe } from '../utils/supabasePagination';
import {
  extractYearMonthFromDate,
  getEffectivePeriodDateIso,
} from '../utils/depositCashFlowFormat';

function chunkMatrixArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function isMissingMatrixColumnError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('column') ||
    msg.includes('schema cache') ||
    msg.includes('financing_scheme') ||
    msg.includes('item_description') ||
    msg.includes('cost_price') ||
    msg.includes('markup_amount') ||
    msg.includes('principal_portion') ||
    msg.includes('margin_portion') ||
    msg.includes('description') ||
    msg.includes('tanggal_lahir') ||
    msg.includes('approved_at') ||
    msg.includes('sisa_pinjaman') ||
    msg.includes('refinanced_loan_id') ||
    msg.includes('topup_settlement_amount') ||
    msg.includes('transaction_date') ||
    msg.includes('period_year') ||
    msg.includes('period_month')
  );
}

export const ACTIVE_LOAN_STATUSES_EXTENDED = ['active', 'approved', 'berjalan', 'disbursed'];
export const ACTIVE_LOAN_STATUSES_ENUM_SAFE = ['active', 'approved'];

export function isActiveLoanStatus(status?: string | null): boolean {
  return ACTIVE_LOAN_STATUSES_EXTENDED.includes(String(status || '').trim().toLowerCase());
}

export function isCompletedLoanStatus(status?: string | null): boolean {
  return ['completed', 'paid_off', 'lunas', 'paid'].includes(String(status || '').trim().toLowerCase());
}

function isInvalidEnumError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return code === '22P02' || msg.includes('invalid input value for enum');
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

async function executeEnumSafeStatusQuery(
  runWithStatuses: (statuses: string[]) => Promise<any>
): Promise<any> {
  const primaryRes = await runWithStatuses(ACTIVE_LOAN_STATUSES_EXTENDED);
  if (primaryRes?.error && isInvalidEnumError(primaryRes.error)) {
    return await runWithStatuses(ACTIVE_LOAN_STATUSES_ENUM_SAFE);
  }
  return primaryRes;
}

function formatMatrixRp(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString('id-ID');
}

export const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des'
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
      if (isNaN(year) || isNaN(month) || isNaN(day) || month < 1 || month > 12 || day < 1 || day > 31) {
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
        typeof item === 'string'
          ? item
          : String(item.notes || item.loan?.notes || '');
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

  if (!cutOffDate || isNaN(targetYear) || isNaN(targetMonth) || targetMonth < 1 || targetMonth > 12) {
    return false;
  }

  const cutoffInfo = parseLoanCutoffDateInfo(cutOffDate);
  if (!cutoffInfo) return false;

  const targetIndex = targetYear * 12 + targetMonth;
  return targetIndex < cutoffInfo.periodIndex;
}

export async function getInitialLoansCutOffDate(loansOrItems?: any[]): Promise<string | null> {
  try {
    const query: any = supabase.from('system_settings')?.select?.('key, value');
    if (query) {
      if (typeof query.eq === 'function') {
        const eqQ = query.eq('key', 'initial_loans_effective_date');
        const res = typeof eqQ?.maybeSingle === 'function'
          ? await eqQ.maybeSingle()
          : (typeof eqQ?.single === 'function' ? await eqQ.single() : await eqQ);
        const rowData = Array.isArray(res?.data) ? res.data[0] : res?.data;
        const rawVal = rowData?.value ?? rowData?.setting_value;
        if (rawVal) {
          return String(rawVal).slice(0, 10);
        }
      } else if (typeof query.then === 'function') {
        const res = await query;
        const rows = Array.isArray(res?.data) ? res.data : (res?.data ? [res.data] : []);
        const found = rows.find((r: any) => (r?.key ?? r?.setting_key) === 'initial_loans_effective_date');
        const foundVal = found?.value ?? found?.setting_value;
        if (foundVal) {
          return String(foundVal).slice(0, 10);
        }
      }
    }
  } catch {
    // Fallback ke catatan loans.notes
  }

  return extractLoanCutoffDateFromNotes(loansOrItems);
}

export interface LoanMatrixMonth {
  month: number;
  year?: number;
  dueDate?: string;
  status: 'PAID' | 'PARTIAL' | 'UNPAID' | 'PROJECTED' | 'FINISHED' | 'FROZEN' | 'NONE' | 'paid' | 'partial' | 'unpaid' | 'projection' | 'frozen' | 'not_applicable';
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
  id?: string; // loan.id (untuk key unik baris matriks)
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
  const explicitlyIncludedLoanIds = new Set<string>();

  // First, get all schedules for the given year (paginated to avoid 1,000-row PostgREST truncation)
  const startOfYear = `${year}-01-01`;
  const endOfYear = `${year}-12-31`;

  const { data: yearSchedules, error: yearError } = await fetchAllPaginatedSafe(() => {
    let q: any = supabase
      .from('loan_schedules')
      .select('loan_id')
      .gte('due_date', startOfYear)
      .lte('due_date', endOfYear);
    if (q && typeof q.range === 'function' && typeof q.order === 'function') {
      q = q.order('id', { ascending: true });
    }
    return q;
  });

  if (yearError) {
    console.error('Error fetching loan matrix schedules:', yearError);
    throw yearError;
  }

  const scheduleLoanIds = (yearSchedules || []).map((s: any) => s.loan_id).filter(Boolean);
  let loanIds = Array.from(new Set(scheduleLoanIds));

  // Ambil juga pinjaman aktif/disetujui atau yang masih memiliki sisa_pinjaman > 0
  const activeLoanIdsFromDb = new Set<string>();
  try {
    const loanTableCheck: any = supabase.from('loans');
    if (loanTableCheck && typeof loanTableCheck.select === 'function') {
      const activeRes = await executeEnumSafeStatusQuery(async (statuses) => {
        return await fetchAllPaginatedSafe(() => {
          let q: any = supabase.from('loans')?.select('id');
          if (q && typeof q.in === 'function') {
            q = q.in('status', statuses);
            if (typeof q.range === 'function' && typeof q.order === 'function') {
              q = q.order('id', { ascending: true });
            }
            return q;
          }
          return null;
        });
      });
      const activeLoans = Array.isArray(activeRes?.data) ? activeRes.data : [];
      if (activeLoans.length > 0) {
        activeLoans.forEach((l: any) => {
          if (l?.id) activeLoanIdsFromDb.add(l.id);
        });
        loanIds = Array.from(new Set([...loanIds, ...activeLoanIdsFromDb]));
      }

      // Sertakan kontrak yang masih memiliki sisa_pinjaman > 0 (kecuali draft/rejected/cancelled/pending)
      const sisaProbe: any = supabase.from('loans')?.select('id, status');
      if (sisaProbe && typeof sisaProbe.gt === 'function') {
        const { data: positiveSisaLoans, error: positiveSisaErr } = await fetchAllPaginatedSafe(() => {
          let q: any = supabase.from('loans')?.select('id, status').gt('sisa_pinjaman', 0);
          if (q && typeof q.range === 'function' && typeof q.order === 'function') {
            q = q.order('id', { ascending: true });
          }
          return q;
        });
        if (!positiveSisaErr && Array.isArray(positiveSisaLoans)) {
          const extraIds: string[] = [];
          positiveSisaLoans.forEach((l: any) => {
            const st = String(l?.status || '').trim().toLowerCase();
            if (['rejected', 'draft', 'cancelled', 'pending'].includes(st)) return;
            if (l?.id) {
              activeLoanIdsFromDb.add(l.id);
              extraIds.push(l.id);
            }
          });
          if (extraIds.length > 0) {
            loanIds = Array.from(new Set([...loanIds, ...extraIds]));
          }
        }
      }
    }
  } catch {
    // Graceful fallback jika tabel loans tidak distub pada lingkungan test
  }

  // Sertakan pinjaman lunas/selesai bila diminta lewat pencarian URL (?search=LOAN-...) atau filter Status Lunas
  if (includeSearchNorm) {
    try {
      const searchQuery: any = supabase.from('loans')?.select('id, loan_number, status');
      if (searchQuery) {
        let matchedRes: any = null;
        if (typeof searchQuery.ilike === 'function') {
          matchedRes = await searchQuery.ilike('loan_number', `%${rawSearch}%`);
        } else if (typeof searchQuery.in === 'function') {
          matchedRes = await searchQuery.in('status', ['completed', 'paid_off', 'active', 'approved']);
        } else if (typeof searchQuery.then === 'function') {
          matchedRes = await searchQuery;
        }
        const matchedRows = Array.isArray(matchedRes?.data) ? matchedRes.data : [];
        matchedRows.forEach((l: any) => {
          const st = String(l?.status || '').toLowerCase();
          if (['rejected', 'draft', 'cancelled'].includes(st)) return;
          if (String(l?.loan_number || '').toLowerCase().includes(includeSearchNorm) && l?.id) {
            explicitlyIncludedLoanIds.add(l.id);
          }
        });
      }

      if (explicitlyIncludedLoanIds.size === 0) {
        const anggotaQ: any = supabase.from('anggota')?.select('id, nrp');
        if (anggotaQ) {
          let memberRes: any = null;
          if (typeof anggotaQ.ilike === 'function') {
            memberRes = await anggotaQ.ilike('nrp', `%${rawSearch}%`);
          } else if (typeof anggotaQ.eq === 'function') {
            memberRes = await anggotaQ.eq('nrp', rawSearch);
          }
          const matchedMembers = Array.isArray(memberRes?.data) ? memberRes.data : [];
          const matchedMemberIds = matchedMembers
            .filter((m: any) => m?.id && String(m?.nrp || '').toLowerCase().includes(includeSearchNorm))
            .map((m: any) => m.id);
          if (matchedMemberIds.length > 0) {
            const memberLoansQ: any = supabase.from('loans')?.select('id, status');
            let memberLoansRes: any = null;
            if (memberLoansQ && typeof memberLoansQ.in === 'function') {
              memberLoansRes = await memberLoansQ.in('member_id', matchedMemberIds);
            } else if (memberLoansQ && typeof memberLoansQ.eq === 'function' && matchedMemberIds.length === 1) {
              memberLoansRes = await memberLoansQ.eq('member_id', matchedMemberIds[0]);
            }
            const mLoans = Array.isArray(memberLoansRes?.data) ? memberLoansRes.data : [];
            mLoans.forEach((l: any) => {
              const st = String(l?.status || '').toLowerCase();
              if (['rejected', 'draft', 'cancelled'].includes(st)) return;
              if (l?.id) explicitlyIncludedLoanIds.add(l.id);
            });
          }
        }
      }

      if (explicitlyIncludedLoanIds.size > 0) {
        loanIds = Array.from(new Set([...loanIds, ...explicitlyIncludedLoanIds]));
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (includePaidOff) {
    try {
      const paidQuery: any = supabase.from('loans')?.select('id');
      if (paidQuery && typeof paidQuery.in === 'function') {
        const { data: paidLoans } = await paidQuery.in('status', ['completed', 'paid_off']);
        if (paidLoans && paidLoans.length > 0) {
          const paidIds = paidLoans.map((l: any) => l.id).filter(Boolean);
          paidIds.forEach((id: string) => explicitlyIncludedLoanIds.add(id));
          loanIds = Array.from(new Set([...loanIds, ...paidIds]));
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (loanIds.length === 0) {
    return {
      year,
      cutoffDate: null,
      cutoffYear: null,
      cutoffMonth: null,
      formattedCutoffDate: null,
      complianceYTD: 100,
      totalCollectedYTD: 0,
      projectedNextMonth: 0,
      unpaidMembersCount: 0,
      members: []
    };
  }

  // Fetch ALL schedules for those loans (chunked + paginated to prevent 1,000-row truncation)
  const loanIdChunks = chunkMatrixArray(loanIds, 80);

  const runSchedulesQuery = async (withGoodsCols: boolean) => {
    const loanCols = withGoodsCols
      ? `
        id,
        loan_number,
        member_id,
        principal_amount,
        amount,
        item_description,
        cost_price,
        markup_amount,
        tenor,
        agreed_tenor_months,
        monthly_target,
        planned_installment_amount,
        disbursed_at,
        status,
        sisa_pinjaman,
        refinanced_loan_id,
        topup_settlement_amount,
        notes,
        loan_types ( id, code, name, financing_scheme ),
      `
      : `
        id,
        loan_number,
        member_id,
        principal_amount,
        tenor,
        agreed_tenor_months,
        monthly_target,
        planned_installment_amount,
        disbursed_at,
        status,
        notes,
        loan_types ( id, code, name ),
      `;
    const memberCols = withGoodsCols
      ? `
          id,
          nrp,
          nama,
          satker,
          nomor_referensi,
          tanggal_lahir,
          status,
          membership_status,
          suspended_at,
          suspension_reason
        `
      : `
          id,
          nrp,
          nama,
          status,
          membership_status,
          suspended_at,
          suspension_reason
        `;

    const allSchedules: any[] = [];
    const seenSchedIds = new Set<string>();

    for (const idChunk of loanIdChunks) {
      const { data: chunkData, error: chunkErr } = await fetchAllPaginatedSafe(() => {
        let q: any = supabase
          .from('loan_schedules')
          .select(`
          id,
          period_number,
          due_date,
          target_amount,
          paid_amount,
          status,
          loan:loans (
            ${loanCols}
            member:anggota (
              ${memberCols}
            )
          )
        `)
          .in('loan_id', idChunk)
          .order('due_date', { ascending: true });
        if (q && typeof q.range === 'function' && typeof q.order === 'function') {
          q = q.order('id', { ascending: true });
        }
        return q;
      });

      if (chunkErr) {
        return { data: null, error: chunkErr };
      }
      for (const s of chunkData || []) {
        if (s?.id) {
          if (seenSchedIds.has(s.id)) continue;
          seenSchedIds.add(s.id);
        }
        allSchedules.push(s);
      }
    }

    return { data: allSchedules, error: null };
  };

  let { data: schedules, error: scheduleError } = await runSchedulesQuery(true);
  if (scheduleError && isMissingMatrixColumnError(scheduleError)) {
    const fallbackRes = await runSchedulesQuery(false);
    schedules = fallbackRes.data;
    scheduleError = fallbackRes.error;
  }

  if (scheduleError) {
    console.error('Error fetching full loan matrix schedules:', scheduleError);
    throw scheduleError;
  }

  const repaidByScheduleId: Record<string, number> = {};
  const repaidByLoanId: Record<string, number> = {};
  try {
    const seenRepayIds = new Set<string>();
    for (const idChunk of loanIdChunks) {
      const repayProbe: any = supabase.from('loan_repayments')?.select?.('id, loan_id, schedule_id, amount_paid');
      if (repayProbe && typeof repayProbe.in === 'function') {
        const { data: repaymentRows } = await fetchAllPaginatedSafe(() => {
          let q: any = supabase
            .from('loan_repayments')
            ?.select?.('id, loan_id, schedule_id, amount_paid')
            ?.in('loan_id', idChunk);
          if (q && typeof q.range === 'function' && typeof q.order === 'function') {
            q = q.order('id', { ascending: true });
          }
          return q;
        });
        (repaymentRows || []).forEach((r: any) => {
          if (r?.id) {
            if (seenRepayIds.has(r.id)) return;
            seenRepayIds.add(r.id);
          }
          const amt = Number(r?.amount_paid || 0);
          if (amt <= 0) return;
          if (r?.schedule_id) {
            repaidByScheduleId[r.schedule_id] = (repaidByScheduleId[r.schedule_id] || 0) + amt;
          }
          if (r?.loan_id) {
            repaidByLoanId[r.loan_id] = (repaidByLoanId[r.loan_id] || 0) + amt;
          }
        });
      }
    }
  } catch {
    // Non-fatal fallback bila tabel loan_repayments tidak distub pada test
  }

  const currentMonth = new Date().getMonth() + 1; // 1-12
  const currentYear = new Date().getFullYear();

  // Model baris matriks berbasis loan.id (1 Baris = 1 Pinjaman Aktif/Berjalan)
  const loansMap: Record<string, LoanMatrixMember> = {};

  let totalTargetYTD = 0;
  let totalCollectedYTD = 0;
  let projectedNextMonth = 0;
  const unpaidMembersSet = new Set<string>();
  
  // To track running balance per loan
  const loanBalances: Record<string, number> = {};
  const loanCumulativePaid: Record<string, number> = {};
  const loanPriorYearPaid: Record<string, number> = {};

  // Filter out completed / paid-off / rejected / draft loans and loans whose schedules are all paid or remaining <= 0
  const schedulesByLoan: Record<string, any[]> = {};
  (schedules || []).forEach((sched: any) => {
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
  const mismarkedActiveLoanUpdates: Array<{ id: string; sisaPinjaman: number }> = [];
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
      mismarkedActiveLoanUpdates.push({
        id: loanId,
        sisaPinjaman: hasPositiveSisaColumn ? Number(loan.sisa_pinjaman) : Math.round(computedRemaining),
      });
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

    // Jika seluruh jadwal sudah lunas atau sisa pinjaman <= 0, sembunyikan dari matriks berjalan
    if (isAllSchedulesPaid || hasZeroRemaining) {
      return;
    }

    activeLoanIdsSet.add(loanId);
  });

  if (mismarkedActiveLoanUpdates.length > 0) {
    try {
      const loansTable: any = supabase.from('loans');
      if (loansTable && typeof loansTable.update === 'function') {
        for (const updateChunk of chunkMatrixArray(mismarkedActiveLoanUpdates, 10)) {
          await Promise.all(
            updateChunk.map((item) =>
              loansTable
                .update({ status: 'active', sisa_pinjaman: item.sisaPinjaman })
                .eq('id', item.id)
            )
          );
        }
      }
    } catch {
      // Non-blocking auto-repair fallback
    }
  }

  // Fallback untuk pinjaman aktif/berjalan (atau pinjaman lunas yang dicari) yang belum memiliki baris di loan_schedules
  const syntheticSchedulesToProcess: any[] = [];
  const missingCompletedLoans: any[] = [];
  const missingScheduleLoanIds = Array.from(
    new Set([...activeLoanIdsFromDb, ...explicitlyIncludedLoanIds])
  ).filter((id) => !schedulesByLoan[id]);

  if (missingScheduleLoanIds.length > 0) {
    try {
      const fetchMissingLoans = async (withExtendedCols: boolean) => {
        const selectStr = withExtendedCols
          ? `
            id,
            loan_number,
            member_id,
            principal_amount,
            amount,
            item_description,
            cost_price,
            markup_amount,
            tenor,
            agreed_tenor_months,
            monthly_target,
            planned_installment_amount,
            disbursed_at,
            created_at,
            status,
            sisa_pinjaman,
            refinanced_loan_id,
            topup_settlement_amount,
            notes,
            loan_types ( id, code, name, financing_scheme ),
            member:anggota ( id, nrp, nama, satker, nomor_referensi, tanggal_lahir, status, membership_status, suspended_at, suspension_reason )
          `
          : `
            id,
            loan_number,
            member_id,
            principal_amount,
            amount,
            tenor,
            agreed_tenor_months,
            monthly_target,
            planned_installment_amount,
            disbursed_at,
            created_at,
            status,
            notes,
            loan_types ( id, code, name ),
            member:anggota ( id, nrp, nama, status, membership_status, suspended_at, suspension_reason )
          `;
        const missingQ: any = (supabase.from('loans') as any)?.select(selectStr);
        if (missingQ && typeof missingQ.in === 'function') {
          return await missingQ.in('id', missingScheduleLoanIds);
        }
        return { data: [], error: null };
      };

      let missingRes = await fetchMissingLoans(true);
      if (missingRes?.error && isMissingMatrixColumnError(missingRes.error)) {
        missingRes = await fetchMissingLoans(false);
      }

      const missingLoans = Array.isArray(missingRes?.data) ? missingRes.data : [];
      missingLoans.forEach((loan: any) => {
        const member = loan?.member || loan?.anggota;
        if (!loan?.id || !member) return;

        const statusLower = String(loan.status || '').trim().toLowerCase();
        if (['rejected', 'draft', 'cancelled'].includes(statusLower)) return;

        const isExplicit =
          includePaidOff ||
          (Boolean(includeSearchNorm) &&
            (explicitlyIncludedLoanIds.has(loan.id) ||
              String(loan.loan_number || '').toLowerCase().includes(includeSearchNorm)));

        const hasZeroRemaining =
          loan.sisa_pinjaman !== null &&
          loan.sisa_pinjaman !== undefined &&
          Number(loan.sisa_pinjaman) <= 0;

        if (isActiveLoanStatus(loan.status) && !hasZeroRemaining) {
          const syntheticSchedules = buildFallbackSchedulesForLoan(loan);
          schedulesByLoan[loan.id] = syntheticSchedules;
          activeLoanIdsSet.add(loan.id);
          syntheticSchedulesToProcess.push(...syntheticSchedules);
          Object.assign(
            effectiveRepaidByScheduleId,
            allocateUnlinkedRepaymentsToSchedules(
              syntheticSchedules,
              repaidByScheduleId,
              repaidByLoanId[loan.id] || 0
            )
          );
        } else if (isExplicit) {
          missingCompletedLoans.push(loan);
        }
      });
    } catch {
      // Non-fatal fallback for schedule-less loans
    }
  }

  const activeSchedules = [
    ...(schedules || []).filter(
      (sched: any) => sched?.loan?.id && activeLoanIdsSet.has(sched.loan.id)
    ),
    ...syntheticSchedulesToProcess,
  ];

  activeSchedules.forEach((sched: any) => {
    const loan = sched.loan;
    if (!loan) return;
    const member = loan.member || loan.anggota;
    if (!member) return;

    const schedRepaidAmt = sched.id ? (effectiveRepaidByScheduleId[sched.id] || 0) : 0;
    const {
      targetAmt,
      effectivePaidAmt,
      isInstallmentPaid,
    } = resolveSchedulePaymentMetrics(sched, schedRepaidAmt);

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

    // Initialize running balance for this loan if not exists
    // Expected total is tenor * monthly_target (or fallback to principal_amount)
    if (loanBalances[loan.id] === undefined) {
      const expectedTotal = (Number(loan.tenor) || 0) * (Number(loan.monthly_target || loan.planned_installment_amount) || 0);
      loanBalances[loan.id] = expectedTotal > 0 ? expectedTotal : Number(loan.principal_amount || loan.amount || 0);
    }
    
    // Decrease the remaining balance by what has been paid in this schedule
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
      
      // Initialize all 12 months with NONE
      for (let i = 1; i <= 12; i++) {
        loansMap[loan.id].months[i] = {
          month: i,
          year: year,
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

    // Populate matrix cell and YTD stats whenever the schedule falls in the requested year
    if (scheduleYear === year) {
      // Determine cell status
      let cellStatus: LoanMatrixMonth['status'] = 'NONE';
      
      if (scheduleYear > currentYear || (scheduleYear === currentYear && month > currentMonth)) {
        // Future month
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
        // Past or current month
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

      // If the loan is completed/finished, the status can reflect it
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
        remainingBalance: isLoanCompleted ? 0 : Math.max(0, loanBalances[loan.id]), // Ensure it doesn't go below 0 visually
        loanId: loan.id,
        loanNumber: loan.loan_number,
        tenor: loan.tenor,
        periodNumber: sched.period_number
      };
    }
  });

  // Hitung jumlah pinjaman per anggota
  const memberLoanCounts: Record<string, number> = {};
  Object.values(loansMap).forEach(row => {
    memberLoanCounts[row.memberId] = (memberLoanCounts[row.memberId] || 0) + 1;
  });
  Object.values(loansMap).forEach(row => {
    row.totalLoans = memberLoanCounts[row.memberId] || 1;
  });

  // Calculate compliance per loan and handle FINISHED logic
  Object.values(loansMap).forEach(row => {
    let dueInstallmentsYTD = 0;
    let paidInstallmentsYTD = 0;
    let firstProjectedMonth = 0;
    let lastActiveMonth = 0;

    for (let i = 1; i <= 12; i++) {
      const m = row.months[i];
      const normStatus = (m.status || '').toUpperCase();
      if (normStatus === 'PAID' || normStatus === 'PARTIAL' || normStatus === 'UNPAID' || normStatus === 'FINISHED') {
        dueInstallmentsYTD += 1;
        if (m.targetAmount > 0) {
          paidInstallmentsYTD += Math.min(1, m.paidAmount / m.targetAmount);
        } else if (normStatus === 'PAID' || normStatus === 'FINISHED') {
          paidInstallmentsYTD += 1;
        }
        lastActiveMonth = i;
      } else if ((normStatus === 'PROJECTED' || normStatus === 'PROJECTION') && firstProjectedMonth === 0) {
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
      // Jika belum ada jadwal yang jatuh tempo dan belum ada pembayaran sama sekali -> 0% (bukan 100%)
      const ytdCompliance =
        dueInstallmentsYTD <= 0
          ? 0
          : Math.min(100, Math.round((paidInstallmentsYTD / dueInstallmentsYTD) * 100));

      row.complianceYTD = ytdCompliance;
      row.ytdCompliance = ytdCompliance;
      row.hasDueSchedulesYTD = dueInstallmentsYTD > 0;
      row.dueInstallmentsYTD = dueInstallmentsYTD;
      row.paidInstallmentsYTD = paidInstallmentsYTD;
      row.firstInstallmentLabel = firstProjectedMonth > 0 ? `${MONTH_NAMES[firstProjectedMonth - 1]} ${year}` : null;

      // Apply finished status for months after the last active month if loan is fully paid
      if (!row.isLoanActive && lastActiveMonth > 0) {
        for(let i = lastActiveMonth + 1; i <= 12; i++) {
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
    const totalTenor = Number(row.agreedTenorMonths || row.agreed_tenor_months || row.tenor || allSchedules.length || 0);
    const principalAmount = Number(row.principalAmount || 0);

    const totalPaidFromSchedules = allSchedules.reduce((sum: number, s: any) => {
      const { effectivePaidAmt } = resolveSchedulePaymentMetrics(
        s,
        s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0
      );
      return sum + effectivePaidAmt;
    }, 0);
    const totalPaidAllTime = Math.max(totalPaidFromSchedules, repaidByLoanId[rowId] || 0);

    const paidInstallmentsCount = allSchedules.filter((s: any) =>
      resolveSchedulePaymentMetrics(s, s?.id ? effectiveRepaidByScheduleId[s.id] || 0 : 0).isInstallmentPaid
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

  // Fallback untuk pinjaman lunas yang dicari via URL namun belum memiliki baris di loan_schedules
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
    members: Object.values(loansMap)
  };
};

export const getCumulativePaidUpToMonth = (
  member: LoanMatrixMember,
  targetMonth: number,
  targetYear?: number
): number => {
  if (!member || !member.months) return 0;
  const targetCell = member.months[targetMonth];
  if (targetCell?.cumulativePaidAmount !== undefined) {
    return targetCell.cumulativePaidAmount;
  }
  // Fallback: jumlahkan paidAmount dari bulan 1 sampai targetMonth untuk loanId yang sama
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
    let startYear = currentYear;
    let endYear = currentYear;

    const oldestRes = await executeEnumSafeStatusQuery(async (statuses) =>
      await supabase
        .from('loans')
        .select('disbursed_at, created_at, notes')
        .in('status', statuses)
        .order('disbursed_at', { ascending: true, nullsFirst: false })
        .limit(1)
        .maybeSingle()
    );
    const { data: oldestActiveLoan, error: oldestError } = oldestRes || { data: null, error: null };

    if (oldestError) {
      console.error('Error fetching oldest active loan:', oldestError);
      return [currentYear];
    }

    if (oldestActiveLoan) {
      const loanDateStr = oldestActiveLoan.disbursed_at || oldestActiveLoan.created_at;
      if (loanDateStr) {
        const parsedYear = new Date(loanDateStr).getFullYear();
        if (!isNaN(parsedYear) && parsedYear <= currentYear) {
          startYear = parsedYear;
        }
      }
    }

    const { data: latestSchedule, error: scheduleError } = await supabase
      .from('loan_schedules')
      .select('due_date')
      .order('due_date', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (scheduleError) {
      console.error('Error fetching latest loan schedule:', scheduleError);
      return [currentYear];
    }

    if (latestSchedule?.due_date) {
      const scheduleYear = new Date(latestSchedule.due_date).getFullYear();
      if (!isNaN(scheduleYear) && scheduleYear > currentYear) {
        endYear = scheduleYear;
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
  label: string; // e.g. "Bulan 1 [Jul-26]"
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

export const getLoanInteractiveGrid = async (loanId: string): Promise<LoanInteractiveGridSummary> => {
  const runLoanFetch = async (withGoodsCols: boolean) => {
    const selectStr = withGoodsCols
      ? `
      id,
      loan_number,
      principal_amount,
      amount,
      item_description,
      cost_price,
      markup_amount,
      tenor,
      monthly_target,
      disbursed_at,
      status,
      notes,
      loan_types ( id, code, name, financing_scheme ),
      member:anggota (
        id,
        nama,
        nrp
      )
    `
      : `
      id,
      loan_number,
      principal_amount,
      amount,
      tenor,
      monthly_target,
      disbursed_at,
      status,
      notes,
      member:anggota (
        id,
        nama,
        nrp
      )
    `;
    return await (supabase.from('loans') as any)
      .select(selectStr)
      .eq('id', loanId)
      .single();
  };

  let { data: loan, error: loanErr }: { data: any; error: any } = await runLoanFetch(true);
  if (loanErr && isMissingMatrixColumnError(loanErr)) {
    const fb = await runLoanFetch(false);
    loan = fb.data;
    loanErr = fb.error;
  }

  if (loanErr || !loan) {
    console.error('Error fetching loan for interactive grid:', loanErr);
    throw loanErr || new Error(`Pinjaman dengan ID ${loanId} tidak ditemukan`);
  }

  const { data: schedules, error: schedErr } = await supabase
    .from('loan_schedules')
    .select('*')
    .eq('loan_id', loanId)
    .order('period_number', { ascending: true });

  if (schedErr) {
    console.error('Error fetching schedules for interactive grid:', schedErr);
    throw schedErr;
  }

  const { data: repayments, error: repayErr } = await supabase
    .from('loan_repayments')
    .select('*')
    .eq('loan_id', loanId)
    .order('payment_date', { ascending: true });

  if (repayErr) {
    console.error('Error fetching repayments for interactive grid:', repayErr);
    throw repayErr;
  }

  const principalAmount = Number(loan.principal_amount || loan.amount || 0);
  const tenor = Number(loan.tenor || 0);
  const monthlyTarget = Number(loan.monthly_target || 0);

  const openingPaidBalance = 0;
  const openingRemainingBalance = principalAmount;
  const openingPaidPeriodsCount = 0;
  const targetSchedulesForGrid = schedules || [];

  const gridDirectRepaidByScheduleId: Record<string, number> = {};
  (repayments || []).forEach((r: any) => {
    const amt = Number(r?.amount_paid || 0);
    if (amt > 0 && r?.schedule_id) {
      gridDirectRepaidByScheduleId[r.schedule_id] =
        (gridDirectRepaidByScheduleId[r.schedule_id] || 0) + amt;
    }
  });
  const totalPaidFromRepayments = (repayments || []).reduce(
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

  const isLoanMarkedCompleted = loan.status === 'completed' || loan.status === 'paid_off';
  const sisaPinjaman = isLoanMarkedCompleted ? 0 : Math.max(0, principalAmount - totalPaid);
  const isBalanced = isLoanMarkedCompleted || totalPaid >= principalAmount;

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const todayStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const periods: LoanGridPeriod[] = targetSchedulesForGrid.map((sched: any) => {
    const { year: sYear, month: sMonth } = parseDueDateYearMonth(sched.due_date);
    const isCurrentMonth = sYear === currentYear && sMonth === currentMonth;

    const schedRepayments = (repayments || [])
      .filter((r: any) => r.schedule_id === sched.id)
      .map((r: any) => ({
        id: r.id,
        amountPaid: Number(r.amount_paid || 0),
        principalPortion: r.principal_portion !== undefined ? Number(r.principal_portion) : undefined,
        marginPortion: r.margin_portion !== undefined ? Number(r.margin_portion) : undefined,
        paymentDate: r.payment_date,
        paymentMethod: r.payment_method || 'transfer',
        notes: r.notes || null,
        receiptNumber: r.receipt_number || null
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
      principalPortion: sched.principal_portion !== undefined ? Number(sched.principal_portion) : undefined,
      marginPortion: sched.margin_portion !== undefined ? Number(sched.margin_portion) : undefined,
      paidAmount,
      status,
      label,
      isCurrentMonth,
      repayments: schedRepayments
    };
  });

  const member = loan.member as any;

  return {
    loanId: loan.id,
    loanNumber: loan.loan_number || '',
    memberId: member?.id || '',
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
  const runScheduleSelect = async (withGoodsCols: boolean) => {
    const selectStr = withGoodsCols
      ? '*, loan:loans(id, loan_number, status, principal_amount, amount, cost_price, markup_amount, item_description, member:anggota(nrp, nama))'
      : '*, loan:loans(id, status, principal_amount, amount)';
    return await supabase
      .from('loan_schedules')
      .select(selectStr)
      .eq('id', scheduleId)
      .single();
  };

  let { data: schedule, error: schedErr } = await runScheduleSelect(true);
  if (schedErr && isMissingMatrixColumnError(schedErr)) {
    const fb = await runScheduleSelect(false);
    schedule = fb.data;
    schedErr = fb.error;
  }

  if (schedErr || !schedule) {
    console.error('Error fetching schedule to toggle:', schedErr);
    throw schedErr || new Error(`Jadwal pinjaman ${scheduleId} tidak ditemukan`);
  }

  const loanId = schedule.loan_id;

  if (paid) {
    const rawPayAmount = payload?.amount !== undefined ? payload.amount : Number(schedule.target_amount || 0);
    const payAmount = Math.round(Number(rawPayAmount));
    const notesDetail = [
      payload?.receiptNo ? `Kwitansi: ${payload.receiptNo}` : '',
      payload?.notes || ''
    ].filter(Boolean).join(' - ') || 'Pelunasan Angsuran Pinjaman';

    const loanObj: any = Array.isArray(schedule.loan) ? schedule.loan[0] : schedule.loan;
    const targetAmount = Math.round(Number(schedule.target_amount || 0));
    const portions = calculateRepaymentPortions({
      amountPaid: payAmount,
      targetAmount,
      schedulePrincipalPortion: schedule.principal_portion,
      scheduleMarginPortion: schedule.margin_portion,
      loanCostPrice: loanObj?.cost_price,
      loanMarkupAmount: loanObj?.markup_amount,
      loanTotalAmount: loanObj?.principal_amount ?? loanObj?.amount,
    });
    const hasMarginSplit =
      portions.marginPortion > 0 ||
      Number(schedule.margin_portion || 0) > 0 ||
      Number(loanObj?.markup_amount || 0) > 0;

    const schedYm = extractYearMonthFromDate(schedule?.due_date);
    const effectiveTxDate = schedYm
      ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
      : getEffectivePeriodDateIso(null, null, new Date());

    const repayPayload: Record<string, any> = {
      loan_id: loanId,
      schedule_id: scheduleId,
      amount_paid: payAmount,
      payment_date: new Date().toISOString(),
      payment_method: payload?.paymentMethod || 'transfer',
      notes: notesDetail,
      receipt_number: payload?.receiptNo?.trim() || undefined
    };
    if (schedYm) {
      repayPayload.period_year = schedYm.year;
      repayPayload.period_month = schedYm.month;
      repayPayload.transaction_date = effectiveTxDate;
    }
    if (hasMarginSplit) {
      repayPayload.principal_portion = portions.principalPortion;
      repayPayload.margin_portion = portions.marginPortion;
    }

    let { error: repayErr } = await supabase.from('loan_repayments').insert(repayPayload);
    if (repayErr && isMissingMatrixColumnError(repayErr)) {
      const {
        period_year: _py,
        period_month: _pm,
        transaction_date: _td,
        ...withoutPeriodPayload
      } = repayPayload;
      const retryNoPeriod = await supabase.from('loan_repayments').insert(withoutPeriodPayload);
      repayErr = retryNoPeriod.error;

      if (repayErr && hasMarginSplit && isMissingMatrixColumnError(repayErr)) {
        const {
          principal_portion: _pp,
          margin_portion: _mp,
          ...legacyRepayPayload
        } = withoutPeriodPayload;
        const retryRepay = await supabase.from('loan_repayments').insert(legacyRepayPayload);
        repayErr = retryRepay.error;
      }
    }

    if (repayErr) {
      console.error('Error inserting loan repayment:', repayErr);
      throw repayErr;
    }

    const currentPaid = Math.round(Number(schedule.paid_amount || 0));
    const newPaid = currentPaid + payAmount;
    const target = targetAmount;
    // Beri toleransi pembulatan +/- 5 Rupiah untuk pelunasan akhir
    const isFullyPaid = (newPaid >= target) || (Math.abs(target - newPaid) <= 5);
    const newPaidAmount = isFullyPaid ? target : newPaid;
    const newStatus = isFullyPaid ? 'paid' : (newPaidAmount > 0 ? 'partial' : 'unpaid');

    const { error: updateSchedErr } = await supabase
      .from('loan_schedules')
      .update({
        paid_amount: newPaidAmount,
        status: newStatus
      })
      .eq('id', scheduleId);

    if (updateSchedErr) {
      console.error('Error updating loan schedule:', updateSchedErr);
      throw updateSchedErr;
    }

    // Check if all schedules for this loan are now paid
    const { data: allSchedules } = await supabase
      .from('loan_schedules')
      .select('id, status, paid_amount, target_amount')
      .eq('loan_id', loanId);

    const allPaid = (allSchedules || []).length > 0 && (allSchedules || []).every((s: any) =>
      s.id === scheduleId
        ? (newStatus === 'paid')
        : (s.status === 'paid' || Math.round(Number(s.paid_amount)) >= Math.round(Number(s.target_amount)) || Math.abs(Math.round(Number(s.target_amount || 0)) - Math.round(Number(s.paid_amount || 0))) <= 5)
    );

    if (allPaid) {
      await supabase.from('loans').update({ status: 'completed' }).eq('id', loanId);
    }

    // Catat kas masuk ke cash_flow secara sinkron
    if (payAmount > 0) {
      try {
        const cfTable: any = supabase.from('cash_flow');
        if (cfTable && typeof cfTable.insert === 'function') {
          const memberObj = Array.isArray(loanObj?.member) ? loanObj.member[0] : loanObj?.member;
          const memberSeg = [memberObj?.nrp, memberObj?.nama].filter(Boolean).join(' - ');
          const periodNum = schedule.period_number ?? '-';
          const cfDescription =
            portions.marginPortion > 0
              ? `Angsuran Pembiayaan Barang (${loanObj?.item_description || loanObj?.loan_number || 'Barang'}) Bln ke-${periodNum}${memberSeg ? ` — ${memberSeg}` : ''} | Pokok: Rp ${formatMatrixRp(portions.principalPortion)} | Margin: Rp ${formatMatrixRp(portions.marginPortion)}`
              : `Angsuran Pinjaman (${loanObj?.loan_number || loanId}) Bln ke-${periodNum}${memberSeg ? ` — ${memberSeg}` : ''}`;

          const cfRes = await cfTable.insert([{
            direction: 'in',
            amount: payAmount,
            category: 'angsuran_pinjaman',
            reference_id: scheduleId,
            description: cfDescription,
            transaction_date: effectiveTxDate,
            created_at: new Date().toISOString(),
          }]);
          if (cfRes?.error && isMissingMatrixColumnError(cfRes.error)) {
            const noTxRes = await cfTable.insert([{
              direction: 'in',
              amount: payAmount,
              category: 'angsuran_pinjaman',
              reference_id: scheduleId,
              description: cfDescription,
              created_at: new Date().toISOString(),
            }]);
            if (noTxRes?.error && isMissingMatrixColumnError(noTxRes.error)) {
              await cfTable.insert([{
                direction: 'in',
                amount: payAmount,
                category: 'angsuran_pinjaman',
                reference_id: scheduleId,
                created_at: new Date().toISOString(),
              }]);
            }
          }
        }
      } catch (cfErr) {
        console.warn('Gagal mencatat angsuran matriks ke cash_flow:', cfErr);
      }
    }
  } else {
    // Uncheck / cancel payment
    const { error: deleteRepayErr } = await supabase
      .from('loan_repayments')
      .delete()
      .eq('schedule_id', scheduleId);

    if (deleteRepayErr) {
      console.error('Error deleting loan repayment:', deleteRepayErr);
      throw deleteRepayErr;
    }

    const { error: resetSchedErr } = await supabase
      .from('loan_schedules')
      .update({
        paid_amount: 0,
        status: 'unpaid'
      })
      .eq('id', scheduleId);

    if (resetSchedErr) {
      console.error('Error resetting loan schedule:', resetSchedErr);
      throw resetSchedErr;
    }

    // Check loan status to revert if completed
    let isCompleted = schedule.loan?.status === 'completed';
    if (!schedule.loan) {
      const { data: currentLoan } = await supabase.from('loans').select('status').eq('id', loanId).single();
      isCompleted = currentLoan?.status === 'completed';
    }

    if (isCompleted) {
      await supabase.from('loans').update({ status: 'active' }).eq('id', loanId);
    }

    // Hapus entri arus kas terkait jadwal yang dibatalkan
    try {
      const cfTable: any = supabase.from('cash_flow');
      if (cfTable && typeof cfTable.delete === 'function') {
        const delQ = cfTable.delete();
        if (delQ && typeof delQ.eq === 'function') {
          const eqCat = delQ.eq('category', 'angsuran_pinjaman');
          if (eqCat && typeof eqCat.eq === 'function') {
            await eqCat.eq('reference_id', scheduleId);
          }
        }
      }
    } catch {
      // Non-blocking cash_flow cleanup
    }
  }
};

export const autoReconcileLoanInstallments = async (
  loanId: string,
  totalPaidAvailable: number
): Promise<{ success: boolean; message: string; reconciledCount: number; remainingAmount: number }> => {
  const { data: schedules, error: schedErr } = await supabase
    .from('loan_schedules')
    .select('*')
    .eq('loan_id', loanId)
    .order('period_number', { ascending: true });

  if (schedErr || !schedules) {
    console.error('Error fetching schedules for reconcile:', schedErr);
    throw schedErr || new Error('Gagal memuat jadwal angsuran');
  }

  // Delete existing repayments for this loan
  const { error: delErr } = await supabase
    .from('loan_repayments')
    .delete()
    .eq('loan_id', loanId);

  if (delErr) {
    console.error('Error deleting existing loan repayments for reconcile:', delErr);
    throw delErr;
  }

  let remaining = Math.round(Math.max(0, Number(totalPaidAvailable) || 0));
  const repaymentsToInsert: any[] = [];
  const scheduleUpdates: Array<{ id: string; paid_amount: number; status: string }> = [];

  for (const sched of (schedules || [])) {
    const target = Math.round(Number(sched.target_amount || 0));
    const schedYm = extractYearMonthFromDate(sched?.due_date);
    const schedTxDate = schedYm
      ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
      : getEffectivePeriodDateIso(null, null, new Date());
    if (remaining <= 0) {
      scheduleUpdates.push({ id: sched.id, paid_amount: 0, status: 'unpaid' });
    } else if (remaining >= target) {
      remaining -= target;
      scheduleUpdates.push({ id: sched.id, paid_amount: target, status: 'paid' });
      repaymentsToInsert.push({
        loan_id: loanId,
        schedule_id: sched.id,
        amount_paid: target,
        payment_date: new Date().toISOString(),
        ...(schedYm
          ? {
              period_year: schedYm.year,
              period_month: schedYm.month,
              transaction_date: schedTxDate,
            }
          : {}),
        payment_method: 'REKONSILIASI_IMPOR',
        notes: `Pelunasan Otomatis Angsuran Bulan ke-${sched.period_number}`
      });
    } else {
      const partialAmount = remaining;
      remaining = 0;
      scheduleUpdates.push({ id: sched.id, paid_amount: partialAmount, status: 'partial' });
      repaymentsToInsert.push({
        loan_id: loanId,
        schedule_id: sched.id,
        amount_paid: partialAmount,
        payment_date: new Date().toISOString(),
        ...(schedYm
          ? {
              period_year: schedYm.year,
              period_month: schedYm.month,
              transaction_date: schedTxDate,
            }
          : {}),
        payment_method: 'REKONSILIASI_IMPOR',
        notes: `Pelunasan Parsial Angsuran Bulan ke-${sched.period_number}`
      });
    }
  }

  for (const update of scheduleUpdates) {
    await supabase
      .from('loan_schedules')
      .update({ paid_amount: update.paid_amount, status: update.status })
      .eq('id', update.id);
  }

  if (repaymentsToInsert.length > 0) {
    let { error: insErr } = await supabase.from('loan_repayments').insert(repaymentsToInsert);
    if (insErr && isMissingMatrixColumnError(insErr)) {
      const legacyRepayments = repaymentsToInsert.map(
        ({ period_year: _py, period_month: _pm, transaction_date: _td, ...rest }) => rest
      );
      const retryRes = await supabase.from('loan_repayments').insert(legacyRepayments);
      insErr = retryRes.error;
    }
    if (insErr) {
      console.error('Error inserting repayments for reconcile:', insErr);
      throw insErr;
    }
  }

  const allPaid = scheduleUpdates.length > 0 && scheduleUpdates.every(s => s.status === 'paid');
  await supabase.from('loans').update({ status: allPaid ? 'completed' : 'active' }).eq('id', loanId);

  return {
    success: true,
    message: 'Alokasi angsuran berhasil dicocokkan otomatis.',
    reconciledCount: scheduleUpdates.filter(s => s.status === 'paid').length,
    remainingAmount: remaining
  };
};

export const checkAllLoanUpToCurrentMonth = async (
  loanId: string
): Promise<{ checkedCount: number }> => {
  const now = new Date();
  const endOfCurrentMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  const endOfCurrentMonthStr = `${endOfCurrentMonth.getFullYear()}-${String(endOfCurrentMonth.getMonth() + 1).padStart(2, '0')}-${String(endOfCurrentMonth.getDate()).padStart(2, '0')}`;

  const { data: schedules, error: schedErr } = await supabase
    .from('loan_schedules')
    .select('*')
    .eq('loan_id', loanId)
    .order('period_number', { ascending: true });

  if (schedErr) {
    console.error('Error fetching schedules for checkAllLoanUpToCurrentMonth:', schedErr);
    throw schedErr;
  }

  let checkedCount = 0;
  const targetSchedules = (schedules || []).filter((s: any) => s.due_date <= endOfCurrentMonthStr);

  for (const sched of targetSchedules) {
    const targetAmount = Number(sched.target_amount || 0);
    const paidAmount = Number(sched.paid_amount || 0);

    if (sched.status !== 'paid' || paidAmount < targetAmount) {
      await supabase.from('loan_repayments').delete().eq('schedule_id', sched.id);

      const schedMargin = Number(sched.margin_portion || 0);
      const portions = calculateRepaymentPortions({
        amountPaid: targetAmount,
        targetAmount,
        schedulePrincipalPortion: sched.principal_portion,
        scheduleMarginPortion: schedMargin,
      });
      const hasMargin = portions.marginPortion > 0 || schedMargin > 0;
      const schedYm = extractYearMonthFromDate(sched?.due_date);
      const schedTxDate = schedYm
        ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
        : getEffectivePeriodDateIso(null, null, new Date());
      const repayRow: Record<string, any> = {
        loan_id: loanId,
        schedule_id: sched.id,
        amount_paid: targetAmount,
        payment_date: new Date().toISOString(),
        payment_method: 'POTONG_GAJI',
        notes: `Pelunasan Otomatis Angsuran Periode ${sched.period_number} (s/d Bulan Berjalan)`
      };
      if (schedYm) {
        repayRow.period_year = schedYm.year;
        repayRow.period_month = schedYm.month;
        repayRow.transaction_date = schedTxDate;
      }
      if (hasMargin) {
        repayRow.principal_portion = portions.principalPortion;
        repayRow.margin_portion = portions.marginPortion;
      }

      let repayRes: any = await supabase.from('loan_repayments').insert(repayRow);
      if (repayRes?.error && isMissingMatrixColumnError(repayRes.error)) {
        const {
          period_year: _py,
          period_month: _pm,
          transaction_date: _td,
          ...noPeriodRow
        } = repayRow;
        repayRes = await supabase.from('loan_repayments').insert(noPeriodRow);
        if (repayRes?.error && hasMargin && isMissingMatrixColumnError(repayRes.error)) {
          const { principal_portion: _pp, margin_portion: _mp, ...legacyRepayRow } = noPeriodRow;
          await supabase.from('loan_repayments').insert(legacyRepayRow);
        }
      }

      await supabase
        .from('loan_schedules')
        .update({
          paid_amount: targetAmount,
          status: 'paid'
        })
        .eq('id', sched.id);

      if (targetAmount > 0) {
        try {
          const cfTable: any = supabase.from('cash_flow');
          if (cfTable && typeof cfTable.insert === 'function') {
            const cfDesc =
              portions.marginPortion > 0
                ? `Angsuran Pembiayaan Barang Bln ke-${sched.period_number} (Potong Gaji) | Pokok: Rp ${formatMatrixRp(portions.principalPortion)} | Margin: Rp ${formatMatrixRp(portions.marginPortion)}`
                : `Angsuran Pinjaman Bln ke-${sched.period_number} (Potong Gaji)`;
            const cfRes = await cfTable.insert([{
              direction: 'in',
              amount: targetAmount,
              category: 'angsuran_pinjaman',
              reference_id: sched.id,
              description: cfDesc,
              transaction_date: schedTxDate,
              created_at: new Date().toISOString(),
            }]);
            if (cfRes?.error && isMissingMatrixColumnError(cfRes.error)) {
              const noTxRes = await cfTable.insert([{
                direction: 'in',
                amount: targetAmount,
                category: 'angsuran_pinjaman',
                reference_id: sched.id,
                description: cfDesc,
                created_at: new Date().toISOString(),
              }]);
              if (noTxRes?.error && isMissingMatrixColumnError(noTxRes.error)) {
                await cfTable.insert([{
                  direction: 'in',
                  amount: targetAmount,
                  category: 'angsuran_pinjaman',
                  reference_id: sched.id,
                  created_at: new Date().toISOString(),
                }]);
              }
            }
          }
        } catch {
          // Non-blocking cash_flow insert
        }
      }

      checkedCount++;
    }
  }

  // Check if all schedules for this loan are now paid
  const { data: allSchedules } = await supabase
    .from('loan_schedules')
    .select('status, paid_amount, target_amount')
    .eq('loan_id', loanId);

  const allPaid = (allSchedules || []).length > 0 && (allSchedules || []).every(
    (s: any) => s.status === 'paid' || Number(s.paid_amount) >= Number(s.target_amount)
  );

  if (allPaid) {
    await supabase.from('loans').update({ status: 'completed' }).eq('id', loanId);
  }

  return { checkedCount };
};

export const uncheckAllLoanSchedules = async (loanId: string): Promise<void> => {
  const { error: delErr } = await supabase
    .from('loan_repayments')
    .delete()
    .eq('loan_id', loanId);

  if (delErr) {
    console.error('Error deleting loan repayments:', delErr);
    throw delErr;
  }

  const { error: updErr } = await supabase
    .from('loan_schedules')
    .update({
      paid_amount: 0,
      status: 'unpaid'
    })
    .eq('loan_id', loanId);

  if (updErr) {
    console.error('Error resetting loan schedules:', updErr);
    throw updErr;
  }

  const { error: loanErr } = await supabase
    .from('loans')
    .update({ status: 'active' })
    .eq('id', loanId);

  if (loanErr) {
    console.error('Error resetting loan status:', loanErr);
    throw loanErr;
  }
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
  let sisa: number | null = null;
  if (loan.sisa_pinjaman !== undefined && loan.sisa_pinjaman !== null) {
    sisa = Number(loan.sisa_pinjaman);
  } else if (loan.sisaPinjaman !== undefined && loan.sisaPinjaman !== null) {
    sisa = Number(loan.sisaPinjaman);
  } else if (loan.notes && typeof loan.notes === 'string') {
    const match = loan.notes.match(/Sisa:\s*Rp\s*([\d\.,]+)/i);
    if (match && match[1]) {
      const parsed = Number(match[1].replace(/\./g, '').replace(',', '.'));
      if (!isNaN(parsed)) {
        sisa = parsed;
      }
    }
  }

  if (sisa !== null && !isNaN(sisa)) {
    return Math.max(0, principal - sisa);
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
  targetMonth?: number; // 1..12
  paymentDate?: string; // 'YYYY-MM-DD'
  loanIds?: string[];
  restrictToTargetYear?: boolean;
  useEffectivePeriodDate?: boolean;
  recordCashFlow?: boolean;
}

/**
 * Menjalankan centang lunas massal s/d bulan tertentu (atau bulan berjalan) untuk pinjaman aktif
 */
export const bulkCheckAllLoansUpToMonth = async (
  options: BulkCheckLoansOptions = {},
  onProgress?: (progress: BulkLoanProgress) => void
): Promise<BulkLoanResult> => {
  // 1. Tentukan tanggal acuan jatuh tempo & rentang target
  const now = new Date();
  const targetYear = options.targetYear ?? now.getFullYear();
  const targetMonth = Math.min(12, Math.max(1, options.targetMonth ?? (now.getMonth() + 1)));
  const startDateStr = `${targetYear}-01-01`;
  const lastDay = new Date(targetYear, targetMonth, 0).getDate();
  const cutoffDate = new Date(targetYear, targetMonth, 0, 23, 59, 59, 999);
  const cutoffDateIso = cutoffDate.toISOString();
  const cutoffDateStr = `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

  const useEffectivePeriodDate = options.useEffectivePeriodDate === true;
  const shouldRecordCashFlow = options.recordCashFlow !== false;
  const customDateYmd = options.paymentDate?.trim().match(/^(\d{4}-\d{2}-\d{2})$/)?.[1] || null;

  // Tentukan base timestamp untuk pencatatan kas berurutan (+10ms per baris)
  let baseTime = Date.now();
  if (customDateYmd) {
    const [y, m, d] = customDateYmd.split('-').map((p) => parseInt(p, 10));
    baseTime = new Date(y, m - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), 0).getTime();
  }

  // 2. Ambil seluruh data pinjaman aktif yang masih berjalan (termasuk status pinjaman impor)
  const runActiveLoansQuery = async (withGoodsCols: boolean) => {
    const selectStr = withGoodsCols
      ? `
      id,
      member_id,
      loan_number,
      principal_amount,
      amount,
      sisa_pinjaman,
      item_description,
      cost_price,
      markup_amount,
      monthly_target,
      status,
      notes,
      member:anggota (
        id,
        nrp,
        nama,
        status,
        membership_status
      )
    `
      : `
      id,
      member_id,
      loan_number,
      principal_amount,
      monthly_target,
      status,
      notes,
      member:anggota (
        id,
        nrp,
        nama,
        status,
        membership_status
      )
    `;
    return await executeEnumSafeStatusQuery(async (statuses) => {
      return await fetchAllPaginatedSafe(() => {
        let q: any = supabase.from('loans').select(selectStr);
        if (q && typeof q.in === 'function') {
          q = q.in('status', statuses);
          if (typeof q.range === 'function' && typeof q.order === 'function') {
            q = q.order('id', { ascending: true });
          }
        }
        return q;
      });
    });
  };

  let { data: activeLoans, error: loanErr } = await runActiveLoansQuery(true);
  if (loanErr && isMissingMatrixColumnError(loanErr)) {
    const fb = await runActiveLoansQuery(false);
    activeLoans = fb.data;
    loanErr = fb.error;
  }

  if (loanErr || !activeLoans) {
    console.error('Error fetching loans for bulkCheckAllLoansUpToMonth:', loanErr);
    throw loanErr || new Error('Gagal memuat pinjaman aktif');
  }

  // 3. Ambil user ID admin aktif dari supabase.auth.getUser() untuk mengisi kolom created_by
  let currentUserId: string | null = null;
  try {
    if (supabase?.auth && typeof supabase.auth.getUser === 'function') {
      const { data: userData } = await supabase.auth.getUser();
      currentUserId = userData?.user?.id || null;
    }
  } catch (authErr) {
    console.warn('Could not retrieve current user for bulk loan check:', authErr);
  }

  // 4. Filter anggota aktif (termasuk status 'active' maupun 'aktif'), terapkan filter loanIds jika ada, dan urutkan berdasar NRP ASC
  let loanList = (activeLoans || []).filter((loan: any) => {
    const m = loan.member as any;
    if (!m) return true;
    const st = m.status ? String(m.status).trim().toLowerCase() : 'aktif';
    const mst = m.membership_status ? String(m.membership_status).trim().toUpperCase() : 'ACTIVE';
    return (st === 'aktif' || st === 'active') && mst === 'ACTIVE';
  });

  if (options.loanIds && options.loanIds.length > 0) {
    const allowedIds = new Set(options.loanIds);
    loanList = loanList.filter((loan: any) => allowedIds.has(loan.id));
  }

  loanList = [...loanList].sort((a: any, b: any) =>
    String((a.member as any)?.nrp || '').localeCompare(String((b.member as any)?.nrp || ''))
  );

  const total = loanList.length;
  let successCount = 0;
  let failCount = 0;
  let totalInstallmentsPaid = 0;
  let totalAmountCollected = 0;
  let seqIdx = 0;
  const errors: Array<{ loanId: string; error: string }> = [];
  const errorMessages: string[] = [];
  let nextBulkReceipt = await generateNextCompactRegister(supabase, {
    table: 'loan_repayments',
    column: 'receipt_number',
    prefix: 'KW',
  });

  for (let i = 0; i < total; i++) {
    const loan = loanList[i];
    const memberName = (loan.member as any)?.nama || `Pinjaman ${loan.loan_number || loan.id}`;

    if (onProgress) {
      onProgress({
        processed: i + 1,
        total,
        currentMemberName: memberName,
        currentLoanNumber: loan.loan_number || undefined,
      });
    }

    try {
      let schedQuery: any = supabase
        .from('loan_schedules')
        .select('*')
        .eq('loan_id', loan.id);

      if (typeof schedQuery.order === 'function') {
        schedQuery = schedQuery.order('period_number', { ascending: true });
      }

      const { data: schedules, error: schedErr } = await schedQuery;
      if (schedErr) throw schedErr;

      const targetSchedules = (schedules || []).filter((s: any) => {
        if (!s.due_date) return false;
        const dueDateYmd = String(s.due_date).slice(0, 10);
        const isDue = options.restrictToTargetYear
          ? dueDateYmd >= startDateStr && dueDateYmd <= cutoffDateStr
          : (s.due_date <= cutoffDateStr || s.due_date <= cutoffDateIso);
        const target = Number(s.target_amount || 0);
        const paid = Number(s.paid_amount || 0);
        const isUnpaid = s.status !== 'paid' || paid < target;
        return isDue && isUnpaid;
      });

      const repaymentsToInsert: any[] = [];
      const cashFlowsToInsert: any[] = [];

      for (const sched of targetSchedules) {
        const targetAmount = Number(sched.target_amount || 0);
        const paidAmount = Number(sched.paid_amount || 0);
        const remainingAmount = targetAmount - paidAmount;

        const { error: updErr } = await supabase
          .from('loan_schedules')
          .update({
            paid_amount: targetAmount,
            status: 'paid',
          })
          .eq('id', sched.id);

        if (updErr) throw updErr;

        if (remainingAmount > 0) {
          const schedMargin = Number(sched.margin_portion || 0);
          const portions = calculateRepaymentPortions({
            amountPaid: remainingAmount,
            targetAmount,
            schedulePrincipalPortion: sched.principal_portion,
            scheduleMarginPortion: schedMargin,
            loanCostPrice: loan.cost_price,
            loanMarkupAmount: loan.markup_amount,
            loanTotalAmount: loan.principal_amount ?? loan.amount,
          });
          const hasMargin =
            portions.marginPortion > 0 ||
            schedMargin > 0 ||
            Number(loan.markup_amount || 0) > 0;

          const schedYm = extractYearMonthFromDate(sched?.due_date);
          const schedEffectiveDate = schedYm
            ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
            : getEffectivePeriodDateIso(targetYear, targetMonth);

          let txDate: string;
          let entryIso: string;
          if (useEffectivePeriodDate) {
            txDate = schedEffectiveDate;
            const effMs = Date.parse(`${txDate}T08:00:00.000Z`);
            entryIso = new Date((Number.isNaN(effMs) ? baseTime : effMs) + seqIdx * 10).toISOString();
          } else {
            entryIso = new Date(baseTime + seqIdx * 10).toISOString();
            txDate = customDateYmd || schedEffectiveDate;
          }
          seqIdx++;

          const bulkReceiptNo = nextBulkReceipt;
          nextBulkReceipt = incrementCompactRegister(nextBulkReceipt, 1);

          const repayNotes = shouldRecordCashFlow
            ? `Centang Massal Angsuran s/d Bulan ${targetMonth}/${targetYear}`
            : `Centang Massal Angsuran s/d Bulan ${targetMonth}/${targetYear} (Mode Histori / Audit)`;

          const repayRow: Record<string, any> = {
            loan_id: loan.id,
            schedule_id: sched.id,
            amount_paid: remainingAmount,
            payment_method: 'POTONG_GAJI',
            payment_date: entryIso,
            ...(schedYm
              ? {
                  period_year: schedYm.year,
                  period_month: schedYm.month,
                  transaction_date: txDate,
                }
              : {
                  period_year: targetYear,
                  period_month: targetMonth,
                  transaction_date: txDate,
                }),
            receipt_number: bulkReceiptNo,
            notes: repayNotes,
            created_by: currentUserId || null,
            created_at: entryIso,
          };
          if (hasMargin) {
            repayRow.principal_portion = portions.principalPortion;
            repayRow.margin_portion = portions.marginPortion;
          }
          repaymentsToInsert.push(repayRow);

          if (shouldRecordCashFlow) {
            const memberSeg = [(loan.member as any)?.nrp, (loan.member as any)?.nama]
              .filter(Boolean)
              .join(' - ');
            cashFlowsToInsert.push({
              direction: 'in',
              amount: remainingAmount,
              category: 'angsuran_pinjaman',
              reference_id: sched.id,
              description:
                portions.marginPortion > 0
                  ? `Angsuran Pembiayaan Barang (${loan.item_description || loan.loan_number || 'Barang'}) Bln ke-${sched.period_number}${memberSeg ? ` — ${memberSeg}` : ''} | Pokok: Rp ${formatMatrixRp(portions.principalPortion)} | Margin: Rp ${formatMatrixRp(portions.marginPortion)}`
                  : `Angsuran Pinjaman (${loan.loan_number || loan.id}) Bln ke-${sched.period_number}${memberSeg ? ` — ${memberSeg}` : ''}`,
              transaction_date: txDate,
              created_at: entryIso,
            });
          }

          totalInstallmentsPaid++;
          totalAmountCollected += remainingAmount;
        }
      }

      // Simpan mutasi loan_repayments dalam chunk maksimal 50 baris per panggilan HTTP
      if (repaymentsToInsert.length > 0) {
        const CHUNK_SIZE = 50;
        for (let c = 0; c < repaymentsToInsert.length; c += CHUNK_SIZE) {
          const chunk = repaymentsToInsert.slice(c, c + CHUNK_SIZE);
          let { error: insErr } = await supabase.from('loan_repayments').insert(chunk);
          if (insErr) {
            // Fallback if schema lacks extended fields (receipt_number, created_by, created_at, principal_portion, margin_portion)
            const fallbackChunk = chunk.map((r: any) => ({
              loan_id: r.loan_id,
              schedule_id: r.schedule_id,
              amount_paid: r.amount_paid,
              payment_method: r.payment_method,
              payment_date: r.payment_date,
              notes: r.notes,
            }));
            const { error: retryErr } = await supabase.from('loan_repayments').insert(fallbackChunk);
            if (retryErr) throw retryErr;
          }
        }
      }

      if (shouldRecordCashFlow && cashFlowsToInsert.length > 0) {
        try {
          const cfTable: any = supabase.from('cash_flow');
          if (cfTable && typeof cfTable.insert === 'function') {
            let cfRes = await cfTable.insert(cashFlowsToInsert);
            if (cfRes?.error && isMissingMatrixColumnError(cfRes.error)) {
              const noTxCf = cashFlowsToInsert.map(({ transaction_date: _td, ...rest }) => rest);
              cfRes = await cfTable.insert(noTxCf);
              if (cfRes?.error && isMissingMatrixColumnError(cfRes.error)) {
                const legacyCf = noTxCf.map(({ description: _desc, ...rest }) => rest);
                await cfTable.insert(legacyCf);
              }
            }
          }
        } catch {
          // Non-blocking cash_flow insert
        }
      }

      // Check if all schedules for this loan are now paid
      let allSchedQuery: any = supabase
        .from('loan_schedules')
        .select('status, paid_amount, target_amount')
        .eq('loan_id', loan.id);

      if (typeof allSchedQuery?.order === 'function') {
        allSchedQuery = allSchedQuery.order('period_number', { ascending: true });
      }

      const { data: allSchedules } = await allSchedQuery;
      const allPaid = (allSchedules || []).length > 0 && (allSchedules || []).every(
        (s: any) => s.status === 'paid' || Number(s.paid_amount) >= Number(s.target_amount)
      );

      const hasSisaColumn = loan.sisa_pinjaman !== undefined && loan.sisa_pinjaman !== null;

      if (allPaid) {
        if (hasSisaColumn) {
          const { error: loanUpdErr } = await supabase
            .from('loans')
            .update({ status: 'completed', sisa_pinjaman: 0 })
            .eq('id', loan.id);
          if (loanUpdErr && isMissingMatrixColumnError(loanUpdErr)) {
            await supabase.from('loans').update({ status: 'completed' }).eq('id', loan.id);
          }
        } else {
          await supabase.from('loans').update({ status: 'completed' }).eq('id', loan.id);
        }
      } else if (hasSisaColumn && targetSchedules.length > 0) {
        const totalPaidAll = (allSchedules || []).reduce((sum: number, s: any) => {
          const target = Math.round(Number(s.target_amount || 0));
          const paid = Math.round(Number(s.paid_amount || 0));
          return sum + (s.status === 'paid' ? Math.max(paid, target) : paid);
        }, 0);
        const totalTargetAll = (allSchedules || []).reduce(
          (sum: number, s: any) => sum + Math.round(Number(s.target_amount || 0)),
          0
        );
        const effectivePrincipal =
          Math.round(Number(loan.principal_amount || loan.amount || 0)) || totalTargetAll;
        const nextSisa = Math.max(0, effectivePrincipal - totalPaidAll);
        try {
          await supabase.from('loans').update({ sisa_pinjaman: nextSisa }).eq('id', loan.id);
        } catch {
          // Non-blocking sisa_pinjaman sync
        }
      }

      successCount++;
    } catch (err: any) {
      const errorMsg = err?.message || String(err);
      console.error(`Error checking loan ${loan.id}:`, err);
      failCount++;
      errors.push({ loanId: loan.id, error: errorMsg });
      errorMessages.push(`Pinjaman ${loan.loan_number || loan.id} (${memberName}): ${errorMsg}`);
    }
  }

  return {
    totalLoans: total,
    totalSuccess: successCount,
    totalFailed: failCount,
    successCount,
    failCount,
    totalInstallmentsPaid,
    totalAmountCollected,
    errors,
    errorMessages,
  };
};

/**
 * Menjalankan centang lunas massal s/d bulan ini untuk seluruh pinjaman aktif
 */
export const bulkCheckAllLoansUpToCurrentMonth = async (
  onProgress?: (progress: BulkLoanProgress) => void
): Promise<BulkLoanResult> => {
  return bulkCheckAllLoansUpToMonth({}, onProgress);
};

/**
 * Menjalankan rekonsiliasi otomatis saldo terangsur (FIFO) massal untuk seluruh pinjaman aktif
 */
export async function bulkAutoReconcileLoans(
  onProgress?: ((current: number, total: number, loanNumber: string, progressObj?: BulkLoanProgress) => void) | ((progress: BulkLoanProgress) => void)
): Promise<{
  totalLoans: number;
  totalSuccess: number;
  totalFailed: number;
  successCount: number;
  failCount: number;
  errors: string[];
  errorMessages: string[];
}> {
  // 1. Ambil seluruh data pinjaman aktif
  let loanQuery: any = supabase
    .from('loans')
    .select(`
      id,
      loan_number,
      principal_amount,
      amount,
      notes,
      status,
      member:anggota (
        id,
        nrp,
        nama,
        status,
        membership_status
      )
    `);

  if (typeof loanQuery.in === 'function') {
    loanQuery = loanQuery.in('status', ['active', 'approved']);
  }

  const { data: loans, error: loanErr } = await loanQuery;

  if (loanErr || !loans) {
    throw new Error(loanErr?.message || 'Gagal mengambil data pinjaman aktif');
  }

  let totalSuccess = 0;
  let totalFailed = 0;
  const errors: string[] = [];
  let nextReconReceipt = await generateNextCompactRegister(supabase, {
    table: 'loan_repayments',
    column: 'receipt_number',
    prefix: 'KW',
  });

  // 2. Iterasi per pinjaman secara sekuensial (aman dari lock & payload overflow)
  for (let i = 0; i < loans.length; i++) {
    const loan = loans[i];
    const memberName = (loan.member as any)?.nama || `Pinjaman ${loan.loan_number || loan.id}`;
    const loanNumber = loan.loan_number || loan.id;

    if (onProgress) {
      const progressObj: BulkLoanProgress = {
        processed: i + 1,
        total: loans.length,
        currentMemberName: memberName,
        currentLoanNumber: loan.loan_number || undefined,
      };

      try {
        if (typeof onProgress === 'function') {
          if (onProgress.length === 1) {
            (onProgress as any)(progressObj);
          } else {
            (onProgress as any)(i + 1, loans.length, loanNumber, progressObj);
          }
        }
      } catch (progErr) {
        console.warn('Progress callback error:', progErr);
      }
    }

    try {
      // Hitung saldo acuan terangsur hasil migrasi/impor
      let repaidAvailable = getImportedRepaidBalance(loan);

      // Ambil jadwal angsuran pinjaman terurut berdasarkan periode
      let schQuery: any = supabase
        .from('loan_schedules')
        .select('*');
      if (typeof schQuery.eq === 'function') {
        schQuery = schQuery.eq('loan_id', loan.id);
      }
      if (schQuery && typeof schQuery.order === 'function') {
        schQuery = schQuery.order('period_number', { ascending: true });
      }

      const { data: schedules, error: schErr } = await schQuery;

      if (schErr || !schedules) {
        throw new Error(`Gagal memuat jadwal untuk ${loan.loan_number || loan.id}: ${schErr?.message}`);
      }

      // Jika saldo dari catatan impor 0, gunakan akumulasi paid_amount dari jadwal jika ada
      if (repaidAvailable === 0 && schedules.length > 0) {
        const schedulePaid = schedules.reduce((acc: number, s: any) => acc + Number(s.paid_amount || 0), 0);
        if (schedulePaid > 0) {
          repaidAvailable = schedulePaid;
        }
      }

      // Bersihkan repayment lama bertipe rekonsiliasi
      let delQuery: any = supabase
        .from('loan_repayments')
        .delete();
      if (typeof delQuery.eq === 'function') {
        delQuery = delQuery.eq('loan_id', loan.id);
      }
      if (delQuery && typeof delQuery.or === 'function') {
        await delQuery.or('payment_method.eq.REKONSILIASI_IMPOR,notes.ilike.%otomatis%');
      } else {
        await delQuery;
      }

      let remainingBalance = repaidAvailable;
      const repaymentsToInsert: any[] = [];
      const updatedStatuses: string[] = [];

      // Alokasi FIFO ke masing-masing jadwal
      for (const schedule of schedules) {
        const target = Math.round(Number(schedule.target_amount || 0));
        let paidForThisPeriod = 0;
        let scheduleStatus: 'paid' | 'partial' | 'unpaid' = 'unpaid';

        if (remainingBalance >= target && target > 0) {
          paidForThisPeriod = target;
          scheduleStatus = 'paid';
          remainingBalance -= target;
        } else if (remainingBalance > 0 && target > 0) {
          paidForThisPeriod = remainingBalance;
          scheduleStatus = 'partial';
          remainingBalance = 0;
        }

        updatedStatuses.push(scheduleStatus);

        // Update baris loan_schedules
        let updQuery: any = supabase
          .from('loan_schedules')
          .update({
            paid_amount: paidForThisPeriod,
            status: scheduleStatus,
          });
        if (typeof updQuery.eq === 'function') {
          await updQuery.eq('id', schedule.id);
        }

        if (paidForThisPeriod > 0) {
          const reconReceiptNo = nextReconReceipt;
          nextReconReceipt = incrementCompactRegister(nextReconReceipt, 1);
          const schedYm = extractYearMonthFromDate(schedule?.due_date);
          const schedTxDate = schedYm
            ? getEffectivePeriodDateIso(schedYm.year, schedYm.month)
            : getEffectivePeriodDateIso(null, null, new Date());

          repaymentsToInsert.push({
            loan_id: loan.id,
            schedule_id: schedule.id,
            amount_paid: paidForThisPeriod,
            payment_date: new Date().toISOString(),
            ...(schedYm
              ? {
                  period_year: schedYm.year,
                  period_month: schedYm.month,
                  transaction_date: schedTxDate,
                }
              : {}),
            payment_method: 'REKONSILIASI_IMPOR',
            receipt_number: reconReceiptNo,
            notes: `Rekonsiliasi Otomatis Saldo Terangsur Bulan ke-${schedule.period_number}`,
            created_at: new Date().toISOString(),
          });
        }
      }

      // Chunk insert repayments jika ada
      if (repaymentsToInsert.length > 0) {
        const CHUNK = 50;
        for (let c = 0; c < repaymentsToInsert.length; c += CHUNK) {
          const chunk = repaymentsToInsert.slice(c, c + CHUNK);
          let { error: insErr } = await supabase.from('loan_repayments').insert(chunk);
          if (insErr) {
            // Fallback jika skema database tidak mendukung kolom tambahan
            const fallbackChunk = chunk.map((r: any) => ({
              loan_id: r.loan_id,
              schedule_id: r.schedule_id,
              amount_paid: r.amount_paid,
              payment_method: r.payment_method,
              payment_date: r.payment_date,
              notes: r.notes,
            }));
            const { error: retryErr } = await supabase.from('loan_repayments').insert(fallbackChunk);
            if (retryErr) throw retryErr;
          }
        }
      }

      // Update status pinjaman jika seluruh jadwal lunas
      const isAllPaid = schedules.length > 0 && updatedStatuses.every((st) => st === 'paid');
      let loanUpd: any = supabase
        .from('loans')
        .update({ status: isAllPaid ? 'completed' : 'active' });
      if (typeof loanUpd.eq === 'function') {
        await loanUpd.eq('id', loan.id);
      }

      totalSuccess++;
    } catch (err: any) {
      console.error(`Gagal mencocokkan pinjaman ${loan.loan_number || loan.id}:`, err);
      totalFailed++;
      errors.push(`${loan.loan_number || loan.id}: ${err?.message || 'Error tidak diketahui'}`);
    }
  }

  return {
    totalLoans: loans.length,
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
      return { loanId: parts[0]?.trim() || '', error: parts.slice(1).join(':').trim() || err };
    }),
    errorMessages: res.errors,
  };
};


