import { ApiError, apiFetch } from '../lib/apiClient';
import { invalidateMasterCache } from '../utils/masterSyncCache';

export type DisbursementCycleStatus = 'DRAFT' | 'APPROVED' | 'COMPLETED' | 'REJECTED';
export type DisbursementCycleSource = 'HISTORICAL_INPUT' | 'MASSAL' | 'MANUAL';

export interface LebaranDisbursementCycle {
  id: string;
  cycle_name: string;
  disbursement_date?: string;
  cut_off_date: string;
  source_type?: DisbursementCycleSource;
  total_members: number;
  total_amount: number;
  status: DisbursementCycleStatus;
  notes?: string | null;
  created_by?: string | null;
  approved_by?: string | null;
  approved_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LebaranDisbursementItem {
  id: string;
  cycle_id: string;
  member_id: string;
  nrp?: string | null;
  member_name?: string | null;
  bank_account?: string | null;
  amount_disbursed: number;
  created_at: string;
}

export interface DepositHistorySegment {
  count: number;
  amount: number;
  label: string;
}

export interface LebaranSimulationMember {
  memberId: string;
  memberDepositId?: string;
  nomor_referensi?: string | null;
  nrp: string;
  nama: string;
  satker?: string | null;
  tanggal_lahir: string | null;
  bankAccount: string;
  bankName: string;
  saldoLebaran: number;
  currentTotalBalance: number;
  eligibleAmount: number;
  remainingAfterDisbursement: number;
  breakdownSummary: string;
  hasActiveLoan: boolean;
  activeLoanRemaining: number;
  depositHistorySummary: string;
  depositHistorySegments: DepositHistorySegment[];
}

export interface LebaranSimulationSummary {
  totalMembers: number;
  totalAmount: number;
  averageAmount: number;
  cutOffDate?: string | null;
  totalCurrentBalance?: number;
  totalRemainingAfterDisbursement?: number;
  members: LebaranSimulationMember[];
}

export interface CreateDisbursementDraftPayload {
  cycleName: string;
  cutOffDate: string;
  notes?: string;
  createdBy?: string;
}

export interface ExecuteDisbursementResult {
  success: boolean;
  cycleId: string;
  totalMembers: number;
  totalAmount: number;
  executionMode: 'rpc' | 'client_fallback';
}

export interface RecordManualLebaranPayload {
  memberId: string;
  memberName: string;
  nrp?: string;
  bankAccount?: string;
  amount: number;
  transactionDate?: string;
  cycleName?: string;
  notes?: string;
}

export interface ReplayExecutionResult {
  success: boolean;
  totalCycles: number;
  totalRecipients: number;
  totalAmount: number;
  mode: 'rpc' | 'client_fallback';
}

export interface ExecuteLebaranMassPayoutParams {
  cycleId?: string;
  cycleName?: string;
  cutOffDate?: string;
  payoutDate?: string;
  satker?: string;
  memberIds?: string[];
  notes?: string;
  approverId?: string;
}

export interface ExecuteLebaranMassPayoutResult {
  success: boolean;
  cycleId: string;
  payoutDate?: string;
  payoutRef?: string;
  satker?: string | null;
  totalMembers: number;
  totalAmount: number;
  executionMode: 'rpc' | 'client_fallback';
}

export interface CancelLebaranPayoutParams {
  cycleId: string;
  memberId?: string;
  reason?: string;
}

export interface CancelLebaranPayoutResult {
  success: boolean;
  cycleId: string;
  cancelledCount: number;
  reversedAmount: number;
  cycleStatus?: string;
}

/**
 * Memeriksa apakah deposit_type merupakan simpanan Lebaran / Hari Raya
 */
export function isLebaranDepositType(code?: string | null, name?: string | null): boolean {
  const c = (code || '').toUpperCase().trim();
  const n = (name || '').toLowerCase().trim();
  return (
    c.includes('LEBARAN') ||
    c === 'SL' ||
    c === 'THR' ||
    n.includes('lebaran') ||
    n.includes('hari raya')
  );
}

/**
 * Menormalkan string tanggal atau timestamp ISO menjadi format YYYY-MM-DD
 */
export function normalizeCutOffDateOnly(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Membentuk timestamp efektif pencairan (12:00 WIB) agar tanggal UTC dan WIB tetap sama
 */
export function buildEffectiveDisbursementTimestamp(dateOnly: string): string {
  const cleanDate = normalizeCutOffDateOnly(dateOnly) || new Date().toISOString().slice(0, 10);
  return `${cleanDate}T12:00:00+07:00`;
}

/**
 * Mengambil tanggal pencairan efektif siklus dengan memprioritaskan cut_off_date
 */
export function resolveCycleEffectiveDate(
  cycle?: Partial<LebaranDisbursementCycle> | null
): string | null {
  if (!cycle) return null;
  return (
    normalizeCutOffDateOnly(cycle.cut_off_date) ||
    normalizeCutOffDateOnly(cycle.disbursement_date) ||
    normalizeCutOffDateOnly(cycle.approved_at) ||
    normalizeCutOffDateOnly(cycle.created_at) ||
    null
  );
}

/**
 * Memformat tanggal efektif siklus ke format Indonesia tanpa pergeseran zona waktu
 */
export function formatCycleDisplayDate(
  cycle?: Partial<LebaranDisbursementCycle> | null
): string {
  const dateOnly = resolveCycleEffectiveDate(cycle);
  if (!dateOnly) return '-';
  const [y, m, d] = dateOnly.split('-').map(Number);
  if (!y || !m || !d) return '-';
  const localDate = new Date(y, m - 1, d);
  if (isNaN(localDate.getTime())) return '-';
  return localDate.toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/**
 * Memformat nominal rupiah ke format ringkas ribuan (`k`), misal 200000 -> "200k"
 */
export function formatCompactK(amount: number): string {
  const val = Math.round(Number(amount || 0));
  if (val >= 1000 && val % 1000 === 0) {
    return `${val / 1000}k`;
  }
  if (val >= 1000) {
    return `${(val / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return `${val}`;
}

/**
 * Mengelompokkan nominal setoran berurutan (run-length encoding) menjadi ringkasan pecahan setoran
 */
export function buildDepositBreakdownSummary(
  depositAmounts: number[],
  fallbackTotalBalance: number
): { summaryText: string; segments: DepositHistorySegment[] } {
  const cleanAmounts = depositAmounts.filter((a) => Number(a) > 0);
  if (cleanAmounts.length === 0) {
    if (fallbackTotalBalance > 0) {
      const roundedFallback = Math.round(Number(fallbackTotalBalance));
      const singleLabel = `1x${formatCompactK(roundedFallback)}`;
      return {
        summaryText: `(${singleLabel})`,
        segments: [{ count: 1, amount: roundedFallback, label: singleLabel }],
      };
    }
    return { summaryText: '-', segments: [] };
  }

  // Kelompokkan nominal yang sama secara berurutan (run-length encoding)
  const segments: DepositHistorySegment[] = [];
  for (const amt of cleanAmounts) {
    const rounded = Math.round(Number(amt));
    const last = segments[segments.length - 1];
    if (last && last.amount === rounded) {
      last.count += 1;
      last.label = `${last.count}x${formatCompactK(rounded)}`;
    } else {
      segments.push({
        count: 1,
        amount: rounded,
        label: `1x${formatCompactK(rounded)}`,
      });
    }
  }

  return {
    summaryText: `(${segments.map((s) => s.label).join(', ')})`,
    segments,
  };
}

const SHORT_MONTH_LABELS_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Ags', 'Sep', 'Okt', 'Nov', 'Des',
];

function formatCompactKWithSep(amount: number): string {
  const val = Math.round(Number(amount || 0));
  if (val >= 1000) {
    const thousands = val / 1000;
    if (val % 1000 === 0) {
      return `${Math.round(thousands).toLocaleString('id-ID')}k`;
    }
    return `${thousands.toLocaleString('id-ID', { maximumFractionDigits: 1 })}k`;
  }
  return val.toLocaleString('id-ID');
}

function resolveTxDateOnly(tx: {
  transaction_date?: string | null;
  created_at?: string | null;
}): string | null {
  return (
    normalizeCutOffDateOnly(tx?.transaction_date) ||
    normalizeCutOffDateOnly(tx?.created_at) ||
    null
  );
}

/**
 * Memeriksa apakah transaksi setoran merupakan Saldo Awal Cut-Off
 */
export function isOpeningBalanceDeposit(tx: {
  description?: string | null;
  notes?: string | null;
}): boolean {
  const desc = String(tx?.description || '').toLowerCase();
  const notes = String(tx?.notes || '').toLowerCase();
  const combined = `${desc} ${notes}`;
  return (
    combined.includes('saldo awal') ||
    combined.includes('cut-off') ||
    combined.includes('cutoff')
  );
}

/**
 * Memeriksa apakah mutasi Simpanan Lebaran termasuk dalam hak cair s/d tanggal cut-off
 */
export function isTransactionEligibleForCutOff(tx: any, cutOffDate: string): boolean {
  const normalizedCutOff = normalizeCutOffDateOnly(cutOffDate);
  if (!normalizedCutOff) return true;

  const cutOffYM = normalizedCutOff.slice(0, 7);
  const forYear = Number(tx?.for_year || 0);
  const forMonth = Number(tx?.for_month || 0);
  const hasPeriod = forYear > 0 && forMonth > 0;
  const periodYM = hasPeriod
    ? `${String(forYear).padStart(4, '0')}-${String(forMonth).padStart(2, '0')}`
    : null;
  const txDate = resolveTxDateOnly(tx);

  if (tx?.transaction_type === 'deposit') {
    if (isOpeningBalanceDeposit(tx)) {
      if (periodYM !== null && periodYM < cutOffYM) return true;
      if (txDate !== null) return txDate <= normalizedCutOff;
      return periodYM === null;
    }

    if (periodYM !== null) {
      return periodYM < cutOffYM;
    }

    return txDate === null || txDate <= normalizedCutOff;
  }

  if (tx?.transaction_type === 'withdrawal') {
    return txDate === null || txDate <= normalizedCutOff;
  }

  return false;
}

/**
 * Membentuk ringkasan komponen hak cair (Saldo Awal + setoran bulanan/lainnya)
 */
export function buildCutOffBreakdownSummary(
  eligibleDeposits: any[],
  fallbackAmount: number
): string {
  const positiveDeposits = (eligibleDeposits || []).filter(
    (tx) => Number(tx?.amount || 0) > 0
  );

  if (positiveDeposits.length === 0) {
    return buildDepositBreakdownSummary([], fallbackAmount).summaryText;
  }

  const openingDeposits = positiveDeposits.filter((tx) => isOpeningBalanceDeposit(tx));
  const regularDeposits = positiveDeposits.filter((tx) => !isOpeningBalanceDeposit(tx));
  const monthlyRegular = regularDeposits.filter(
    (tx) => Number(tx?.for_year || 0) > 0 && Number(tx?.for_month || 0) > 0
  );
  const otherRegular = regularDeposits.filter(
    (tx) => !(Number(tx?.for_year || 0) > 0 && Number(tx?.for_month || 0) > 0)
  );

  if (openingDeposits.length === 0 && monthlyRegular.length === 0) {
    return buildDepositBreakdownSummary(
      regularDeposits.map((tx) => Number(tx.amount || 0)),
      fallbackAmount
    ).summaryText;
  }

  const parts: string[] = [];

  if (openingDeposits.length > 0) {
    const openingSum = openingDeposits.reduce(
      (sum, tx) => sum + Number(tx.amount || 0),
      0
    );
    parts.push(`Saldo Awal (Rp ${formatCompactKWithSep(openingSum)})`);
  }

  if (monthlyRegular.length > 0) {
    const sortedMonthly = [...monthlyRegular].sort((a, b) => {
      const yearDiff = Number(a.for_year || 0) - Number(b.for_year || 0);
      if (yearDiff !== 0) return yearDiff;
      return Number(a.for_month || 0) - Number(b.for_month || 0);
    });

    const first = sortedMonthly[0];
    const last = sortedMonthly[sortedMonthly.length - 1];
    const m1 = SHORT_MONTH_LABELS_ID[Number(first.for_month) - 1] || String(first.for_month);
    const m2 = SHORT_MONTH_LABELS_ID[Number(last.for_month) - 1] || String(last.for_month);
    const y1 = Number(first.for_year);
    const y2 = Number(last.for_year);

    const periodLabel =
      sortedMonthly.length === 1
        ? `${m1} ${y1}`
        : y1 === y2
        ? `${m1}–${m2} ${y1}`
        : `${m1} ${y1}–${m2} ${y2}`;

    const firstAmt = Math.round(Number(sortedMonthly[0].amount || 0));
    const allEqual = sortedMonthly.every(
      (tx) => Math.round(Number(tx.amount || 0)) === firstAmt
    );

    if (allEqual) {
      parts.push(
        `${sortedMonthly.length} bln (${periodLabel} @ Rp ${formatCompactKWithSep(firstAmt)})`
      );
    } else {
      const segText = buildDepositBreakdownSummary(
        sortedMonthly.map((tx) => Number(tx.amount || 0)),
        0
      ).summaryText;
      parts.push(`${sortedMonthly.length} bln (${periodLabel} ${segText})`);
    }
  }

  if (otherRegular.length > 0) {
    const otherSum = otherRegular.reduce(
      (sum, tx) => sum + Number(tx.amount || 0),
      0
    );
    parts.push(
      `${otherRegular.length}x setoran lain (Rp ${formatCompactKWithSep(otherSum)})`
    );
  }

  return parts.join(' + ');
}

/**
 * 2. simulateLebaranDisbursement()
 * Menghitung simulasi daftar nominatif anggota aktif yang berhak menerima pencairan simpanan lebaran
 * melalui endpoint Cloudflare D1 (`/api/deposits/lebaran-cycles?action=simulation`).
 */
export async function simulateLebaranDisbursement(
  cutOffDate?: string,
  satker?: string
): Promise<LebaranSimulationSummary> {
  const targetCutOffDate = cutOffDate ? normalizeCutOffDateOnly(cutOffDate) : null;
  const params = new URLSearchParams({ action: 'simulation' });
  if (targetCutOffDate) {
    params.set('cut_off_date', targetCutOffDate);
  }
  if (satker && satker.trim()) {
    params.set('satker', satker.trim());
  }

  const res = await apiFetch<
    { simulation?: LebaranSimulationSummary } & Partial<LebaranSimulationSummary>
  >(`/api/deposits/lebaran-cycles?${params.toString()}`, { method: 'GET' });

  const sim = res?.simulation ?? res;
  const members = Array.isArray(sim?.members) ? sim.members : [];
  const totalMembers = Number(sim?.totalMembers ?? members.length ?? 0);
  const totalAmount = Number(sim?.totalAmount ?? 0);
  const averageAmount =
    sim?.averageAmount !== undefined
      ? Number(sim.averageAmount)
      : totalMembers > 0
        ? Math.round(totalAmount / totalMembers)
        : 0;

  return {
    totalMembers,
    totalAmount,
    averageAmount,
    cutOffDate: sim?.cutOffDate ?? targetCutOffDate,
    totalCurrentBalance: Number(sim?.totalCurrentBalance ?? 0),
    totalRemainingAfterDisbursement: Number(sim?.totalRemainingAfterDisbursement ?? 0),
    members,
  };
}

export const getLebaranMassDisbursementPreview = simulateLebaranDisbursement;

/**
 * 3. createDisbursementDraft()
 */
export async function createDisbursementDraft(
  payload: CreateDisbursementDraftPayload
): Promise<LebaranDisbursementCycle> {
  if (!payload.cycleName || !payload.cycleName.trim()) {
    throw new Error('Nama siklus pencairan wajib diisi.');
  }

  if (!payload.cutOffDate) {
    throw new Error('Tanggal cut-off wajib diisi.');
  }

  const res = await apiFetch<{ cycle?: LebaranDisbursementCycle }>('/api/deposits/lebaran-cycles', {
    method: 'POST',
    body: JSON.stringify({
      action: 'create_draft',
      cycle_name: payload.cycleName.trim(),
      cut_off_date: payload.cutOffDate,
      notes: payload.notes?.trim() || undefined,
      created_by: payload.createdBy || undefined,
    }),
  });

  if (!res?.cycle) {
    throw new Error('Gagal membuat draf siklus pencairan lebaran.');
  }

  return res.cycle;
}

/**
 * 4. approveAndExecuteDisbursement()
 * Eksekusi pencairan massal atomik melalui endpoint Cloudflare D1 (`/api/deposits/lebaran-cycles/execute`).
 */
export async function approveAndExecuteDisbursement(
  cycleId: string,
  approverId?: string,
  cutOffDate?: string
): Promise<ExecuteDisbursementResult> {
  if (!cycleId) {
    throw new Error('ID siklus pencairan wajib diisi.');
  }

  const normalizedCutOff = cutOffDate ? normalizeCutOffDateOnly(cutOffDate) || cutOffDate : undefined;

  const res = await apiFetch<{
    success?: boolean;
    cycleId?: string;
    cycle_id?: string;
    totalMembers?: number;
    total_members?: number;
    totalAmount?: number;
    total_amount?: number;
    executionMode?: 'rpc' | 'client_fallback';
  }>('/api/deposits/lebaran-cycles/execute', {
    method: 'POST',
    body: JSON.stringify({
      cycle_id: cycleId,
      approver_id: approverId || undefined,
      cut_off_date: normalizedCutOff,
    }),
  });

  await invalidateMasterCache('member_deposits');

  return {
    success: Boolean(res?.success ?? true),
    cycleId: res?.cycleId || res?.cycle_id || cycleId,
    totalMembers: Number(res?.totalMembers ?? res?.total_members ?? 0),
    totalAmount: Number(res?.totalAmount ?? res?.total_amount ?? 0),
    executionMode: res?.executionMode || 'rpc',
  };
}

/**
 * 4b. executeLebaranMassPayout()
 * Menjalankan pencairan massal 100% Simpanan Lebaran melalui `/api/deposits/lebaran-payout`
 * (mendukung siklus baru/opsional filter satker) dan menginvalidasi cache `member_deposits`.
 */
export async function executeLebaranMassPayout(
  params: ExecuteLebaranMassPayoutParams = {}
): Promise<ExecuteLebaranMassPayoutResult> {
  const rawDate = params.payoutDate || params.cutOffDate;
  const normalizedDate = rawDate ? normalizeCutOffDateOnly(rawDate) || rawDate : undefined;

  const normalizedMemberIds = Array.isArray(params.memberIds)
    ? Array.from(new Set(params.memberIds.map((id) => String(id || '').trim()).filter(Boolean)))
    : undefined;

  const res = await apiFetch<{
    success?: boolean;
    cycleId?: string;
    cycle_id?: string;
    payoutDate?: string;
    payout_date?: string;
    payoutRef?: string;
    payout_ref?: string;
    satker?: string | null;
    totalMembers?: number;
    total_members?: number;
    totalAmount?: number;
    total_amount?: number;
    executionMode?: 'rpc' | 'client_fallback';
  }>('/api/deposits/lebaran-payout', {
    method: 'POST',
    body: JSON.stringify({
      action: 'execute',
      cycle_id: params.cycleId?.trim() || undefined,
      cycle_name: params.cycleName?.trim() || undefined,
      payout_date: normalizedDate,
      satker: params.satker?.trim() || undefined,
      ...(normalizedMemberIds && normalizedMemberIds.length > 0
        ? { member_ids: normalizedMemberIds }
        : {}),
      notes: params.notes?.trim() || undefined,
      approver_id: params.approverId?.trim() || undefined,
    }),
  });

  await invalidateMasterCache('member_deposits');

  return {
    success: Boolean(res?.success ?? true),
    cycleId: res?.cycleId || res?.cycle_id || params.cycleId || '',
    payoutDate: res?.payoutDate || res?.payout_date,
    payoutRef: res?.payoutRef || res?.payout_ref,
    satker: res?.satker ?? null,
    totalMembers: Number(res?.totalMembers ?? res?.total_members ?? 0),
    totalAmount: Number(res?.totalAmount ?? res?.total_amount ?? 0),
    executionMode: res?.executionMode || 'rpc',
  };
}

/**
 * 4c. cancelLebaranPayoutCycle() / cancelCompletedDisbursement()
 * Membatalkan pencairan Lebaran yang telah selesai (per siklus atau per anggota)
 * melalui `POST /api/deposits/lebaran-payout` (`action: 'cancel_pencairan'`) dan
 * menginvalidasi cache lokal `member_deposits`.
 */
export async function cancelLebaranPayoutCycle(
  params: CancelLebaranPayoutParams
): Promise<CancelLebaranPayoutResult> {
  const cycleId = String(params?.cycleId || '').trim();
  if (!cycleId) {
    throw new Error('ID siklus pencairan wajib diisi.');
  }

  const memberId = typeof params.memberId === 'string' ? params.memberId.trim() : '';
  const reason =
    typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim() : undefined;

  const res = await apiFetch<{
    success?: boolean;
    cycleId?: string;
    cycle_id?: string;
    cancelledCount?: number;
    cancelled_count?: number;
    cancelledMembers?: number;
    cancelled_members?: number;
    reversedAmount?: number;
    reversed_amount?: number;
    restoredAmount?: number;
    restored_amount?: number;
    cycleStatus?: string;
    cycle_status?: string;
  }>('/api/deposits/lebaran-payout', {
    method: 'POST',
    body: JSON.stringify({
      action: 'cancel_pencairan',
      cycle_id: cycleId,
      ...(memberId ? { member_id: memberId } : {}),
      reason,
    }),
  });

  await invalidateMasterCache('member_deposits');

  return {
    success: Boolean(res?.success ?? true),
    cycleId: res?.cycleId || res?.cycle_id || cycleId,
    cancelledCount: Number(
      res?.cancelledCount ??
        res?.cancelled_count ??
        res?.cancelledMembers ??
        res?.cancelled_members ??
        0
    ),
    reversedAmount: Number(
      res?.reversedAmount ??
        res?.reversed_amount ??
        res?.restoredAmount ??
        res?.restored_amount ??
        0
    ),
    cycleStatus: res?.cycleStatus || res?.cycle_status,
  };
}

export async function cancelCompletedDisbursement(
  cycleIdOrParams: string | CancelLebaranPayoutParams,
  reason?: string
): Promise<CancelLebaranPayoutResult> {
  const params: CancelLebaranPayoutParams =
    typeof cycleIdOrParams === 'string'
      ? { cycleId: cycleIdOrParams, reason }
      : cycleIdOrParams;
  return cancelLebaranPayoutCycle(params);
}

export const cancelCompletedLebaranPayout = cancelCompletedDisbursement;

export async function cancelMemberLebaranPayout(params: {
  cycleId: string;
  memberId: string;
  reason?: string;
}): Promise<CancelLebaranPayoutResult> {
  if (!params?.memberId || !params.memberId.trim()) {
    throw new Error('ID anggota wajib diisi.');
  }
  return cancelLebaranPayoutCycle(params);
}

/**
 * 5. rejectDisbursementDraft()
 */
export async function rejectDisbursementDraft(
  cycleId: string,
  notes?: string
): Promise<LebaranDisbursementCycle> {
  if (!cycleId) {
    throw new Error('ID siklus pencairan wajib diisi.');
  }

  const res = await apiFetch<{ cycle?: LebaranDisbursementCycle }>('/api/deposits/lebaran-cycles', {
    method: 'PATCH',
    body: JSON.stringify({
      id: cycleId,
      status: 'REJECTED',
      notes: notes?.trim() || undefined,
    }),
  });

  if (!res?.cycle) {
    throw new Error('Gagal menolak draf siklus pencairan.');
  }

  return res.cycle;
}

/**
 * 6. getLebaranDisbursementCycles() / getLebaranCycleHistory()
 * Mengambil seluruh riwayat siklus pencairan dari endpoint D1 `/api/deposits/lebaran-cycles`.
 */
export async function getLebaranDisbursementCycles(): Promise<LebaranDisbursementCycle[]> {
  try {
    const res = await apiFetch<{ cycles?: LebaranDisbursementCycle[] }>(
      '/api/deposits/lebaran-cycles?action=list',
      { method: 'GET' }
    );
    const rows = Array.isArray(res?.cycles) ? res.cycles : [];
    return [...rows].sort((a, b) =>
      (resolveCycleEffectiveDate(b) || '').localeCompare(resolveCycleEffectiveDate(a) || '')
    );
  } catch (err: any) {
    console.error('Error fetching lebaran cycles:', err);
    throw new Error(`Gagal memuat daftar siklus pencairan simpanan lebaran: ${err.message}`);
  }
}

export const getLebaranCycleHistory = getLebaranDisbursementCycles;

/**
 * 7. getLastCompletedLebaranCycle()
 * Mengambil record siklus pencairan terakhir yang berstatus 'COMPLETED'
 */
export async function getLastCompletedLebaranCycle(): Promise<LebaranDisbursementCycle | null> {
  try {
    const res = await apiFetch<{ cycle?: LebaranDisbursementCycle | null }>(
      '/api/deposits/lebaran-cycles?action=last_completed',
      { method: 'GET' }
    );
    return res?.cycle || null;
  } catch (err) {
    console.warn('Exception saat mengambil siklus lebaran terakhir yang selesai:', err);
    return null;
  }
}

/**
 * 8. getCycleRecipients(cycleId: string)
 * Mengambil daftar detail anggota penerima dari `lebaran_disbursement_items`
 */
export async function getCycleRecipients(cycleId: string): Promise<LebaranDisbursementItem[]> {
  if (!cycleId) return [];
  try {
    const res = await apiFetch<{ recipients?: LebaranDisbursementItem[] }>(
      `/api/deposits/lebaran-cycles?action=recipients&cycle_id=${encodeURIComponent(cycleId)}`,
      { method: 'GET' }
    );
    return Array.isArray(res?.recipients) ? res.recipients : [];
  } catch (err) {
    console.warn('Exception memuat detail penerima siklus:', err);
    return [];
  }
}

/**
 * 9. addHistoricalDisbursementDate()
 * Menyisipkan tanggal pencairan historis ke `lebaran_disbursement_cycles`
 */
export async function addHistoricalDisbursementDate(
  date: string,
  cycleName?: string,
  notes?: string
): Promise<LebaranDisbursementCycle> {
  if (!date || !date.trim()) {
    throw new Error('Tanggal pencairan wajib diisi.');
  }

  const res = await apiFetch<{ cycle?: LebaranDisbursementCycle }>('/api/deposits/lebaran-cycles', {
    method: 'POST',
    body: JSON.stringify({
      action: 'add_historical',
      date: date.trim(),
      cycle_name: cycleName?.trim() || undefined,
      notes: notes?.trim() || undefined,
    }),
  });

  if (!res?.cycle) {
    throw new Error('Gagal menambahkan tanggal pencairan historis.');
  }

  return res.cycle;
}

/**
 * 10. addHistoricalDisbursementDates()
 * Menyisipkan beberapa tanggal pencairan historis sekaligus (bulk input)
 */
export async function addHistoricalDisbursementDates(
  dates: string[],
  defaultPrefix?: string
): Promise<{ added: number; errors: string[] }> {
  const uniqueDates = Array.from(new Set(dates.map((d) => d.trim()).filter(Boolean)));
  if (uniqueDates.length === 0) {
    return { added: 0, errors: [] };
  }

  try {
    const res = await apiFetch<{ added?: number; errors?: string[] }>(
      '/api/deposits/lebaran-cycles',
      {
        method: 'POST',
        body: JSON.stringify({
          action: 'add_historical',
          dates: uniqueDates,
          default_prefix: defaultPrefix?.trim() || undefined,
        }),
      }
    );

    return {
      added: Number(res?.added ?? 0),
      errors: Array.isArray(res?.errors) ? res.errors : [],
    };
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.data && typeof err.data === 'object') {
      const data = err.data as { added?: number; errors?: string[] };
      return {
        added: Number(data.added ?? 0),
        errors: Array.isArray(data.errors) ? data.errors : [err.message],
      };
    }
    throw err;
  }
}

/**
 * 11. deleteHistoricalDisbursementDate()
 * Menghapus tanggal siklus dari `lebaran_disbursement_cycles`
 */
export async function deleteHistoricalDisbursementDate(cycleId: string): Promise<boolean> {
  if (!cycleId) throw new Error('ID siklus pencairan wajib diisi.');

  await apiFetch<{ success?: boolean }>(
    `/api/deposits/lebaran-cycles?id=${encodeURIComponent(cycleId)}`,
    { method: 'DELETE' }
  );

  return true;
}

/**
 * 12. recordManualLebaranWithdrawal()
 * Auto-sync ketika ada penarikan perorangan/manual simpanan lebaran
 */
export async function recordManualLebaranWithdrawal(
  payload: RecordManualLebaranPayload
): Promise<void> {
  try {
    await apiFetch('/api/deposits/lebaran-cycles', {
      method: 'POST',
      body: JSON.stringify({
        action: 'record_manual',
        member_id: payload.memberId,
        member_name: payload.memberName,
        nrp: payload.nrp,
        bank_account: payload.bankAccount,
        amount: payload.amount,
        transaction_date: payload.transactionDate,
        cycle_name: payload.cycleName,
        notes: payload.notes,
      }),
    });
  } catch (err) {
    console.warn('Gagal mencatat siklus historis pencairan manual simpanan lebaran:', err);
  }
}

/**
 * 13. executeReplayAllCycles()
 * Menjalankan simulasi pengosongan ulang berantai (Replay) dari tanggal tertua s/d terbaru
 */
export async function executeReplayAllCycles(): Promise<ReplayExecutionResult> {
  const res = await apiFetch<{
    success?: boolean;
    totalCycles?: number;
    total_cycles?: number;
    totalRecipients?: number;
    total_recipients?: number;
    totalAmount?: number;
    total_amount?: number;
    mode?: 'rpc' | 'client_fallback';
  }>('/api/deposits/lebaran-cycles/replay', {
    method: 'POST',
  });

  await invalidateMasterCache('member_deposits');

  return {
    success: Boolean(res?.success ?? true),
    totalCycles: Number(res?.totalCycles ?? res?.total_cycles ?? 0),
    totalRecipients: Number(res?.totalRecipients ?? res?.total_recipients ?? 0),
    totalAmount: Number(res?.totalAmount ?? res?.total_amount ?? 0),
    mode: res?.mode || 'rpc',
  };
}

export const bulkWithdrawalService = {
  isLebaranDepositType,
  normalizeCutOffDateOnly,
  buildEffectiveDisbursementTimestamp,
  resolveCycleEffectiveDate,
  formatCycleDisplayDate,
  isOpeningBalanceDeposit,
  isTransactionEligibleForCutOff,
  buildCutOffBreakdownSummary,
  simulateLebaranDisbursement,
  getLebaranMassDisbursementPreview: simulateLebaranDisbursement,
  createDisbursementDraft,
  approveAndExecuteDisbursement,
  executeLebaranMassPayout,
  cancelLebaranPayoutCycle,
  cancelCompletedDisbursement,
  cancelCompletedLebaranPayout,
  cancelMemberLebaranPayout,
  rejectDisbursementDraft,
  getLebaranDisbursementCycles,
  getLastCompletedLebaranCycle,
  getLebaranCycleHistory,
  getCycleRecipients,
  addHistoricalDisbursementDate,
  addHistoricalDisbursementDates,
  deleteHistoricalDisbursementDate,
  executeReplayAllCycles,
  recordManualLebaranWithdrawal,
};
