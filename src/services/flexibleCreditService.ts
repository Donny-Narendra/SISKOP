import { apiFetch, ApiError } from '../lib/apiClient';
import { markDataOrigin } from '../utils/dataOrigin';
import {
  isFlexibleCreditOverdue,
  isValidFlexibleCreditType,
  normalizeFlexibleCreditStatus,
  normalizeFlexibleCreditType,
  parseFlexibleCreditAdditionsJson,
  parseFlexibleCreditInstallmentsJson,
  parseFlexibleCreditMonthlySummaryJson,
  parseFlexibleCreditYearlySummaryJson,
  VALID_FLEXIBLE_CREDIT_TYPES,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditEngineState,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditType,
  type FlexibleCreditYearlySummaryBucket,
} from '../shared/engines/flexibleCreditEngine';
import {
  ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT,
  extractFlexibleCreditsPayload,
  invalidateMasterCache,
  loadSyncedMasterData,
  patchCachedMasterData,
  type SyncedMasterLoadResult,
  type SyncMetadata,
  type SyncVersionsResponse,
} from '../utils/masterSyncCache';

export {
  isFlexibleCreditOverdue,
  isValidFlexibleCreditType,
  normalizeFlexibleCreditStatus,
  normalizeFlexibleCreditType,
  VALID_FLEXIBLE_CREDIT_TYPES,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditEngineState,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditType,
  type FlexibleCreditYearlySummaryBucket,
};

export const OVERDUE_ADMIN_APPROVAL_REQUIRED_CODE = 'OVERDUE_ADMIN_APPROVAL_REQUIRED';
export const INVALID_ADMIN_OVERRIDE_CREDENTIALS_CODE = 'INVALID_ADMIN_OVERRIDE_CREDENTIALS';

export interface FlexibleCreditRecord extends FlexibleCreditEngineState {
  is_overdue?: boolean;
  member_nrp?: string | null;
  member_nama?: string | null;
  member_satker?: string | null;
  member_tanggal_lahir?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FlexibleCreditAdminOverrideAuth {
  email: string;
  password: string;
  reason: string;
}

export interface FlexibleCreditOverdueOverride {
  approved: true;
  reason: string;
}

export interface GetSyncedFlexibleCreditsOptions {
  creditType?: FlexibleCreditType;
  forceRefresh?: boolean;
  prefetchedVersions?: SyncVersionsResponse | null;
  onSyncMeta?: (meta: SyncMetadata) => void;
}

export interface GetFlexibleCreditsListParams {
  creditType?: FlexibleCreditType;
  status?: 'ACTIVE' | 'PAID' | 'ALL';
  memberId?: string;
}

export interface AddFlexibleCreditPayload {
  memberId: string;
  creditType: Exclude<FlexibleCreditType, 'SISA_KLIRING'>;
  amount: number;
  dueDate: string;
  transactionDate?: string;
  ref?: string;
  notes?: string;
  recordCashFlow?: boolean;
  overdueOverride?: FlexibleCreditOverdueOverride;
  adminOverrideAuth?: FlexibleCreditAdminOverrideAuth;
}

export interface AddFlexibleCreditResult {
  credit: FlexibleCreditRecord;
  mode: 'create' | 'accumulate' | string;
  cashFlowRecorded: boolean;
  syncVersion?: number;
}

export interface PayFlexibleCreditInstallmentPayload {
  amount: number;
  transactionDate?: string;
  method?: string;
  ref?: string;
  notes?: string;
  recordCashFlow?: boolean;
}

export interface PayFlexibleCreditInstallmentResult {
  credit: FlexibleCreditRecord;
  installmentNumber: number;
  isCycleClosed: boolean;
  cashFlowRecorded: boolean;
  syncVersion?: number;
  updatedMember?: Record<string, unknown> | null;
  anggotaSyncVersion?: number;
}

export interface CancelFlexibleCreditInstallmentPayload {
  installmentNumber?: number;
  ref?: string;
}

export interface CancelFlexibleCreditInstallmentResult {
  credit: FlexibleCreditRecord;
  cancelledInstallment: FlexibleCreditInstallmentEntry | null;
  cashFlowAction?: string | null;
  syncVersion?: number;
}

export class FlexibleCreditOverdueError extends Error {
  readonly status: number;
  readonly code: string;
  readonly remainingBalance: number;
  readonly dueDate: string;
  readonly creditType?: FlexibleCreditType;

  constructor(params: {
    message: string;
    status?: number;
    code?: string;
    remainingBalance: number;
    dueDate: string;
    creditType?: FlexibleCreditType;
  }) {
    super(params.message);
    this.name = 'FlexibleCreditOverdueError';
    this.status = params.status ?? 409;
    this.code = params.code ?? OVERDUE_ADMIN_APPROVAL_REQUIRED_CODE;
    this.remainingBalance = toIntAmount(params.remainingBalance, 0);
    this.dueDate = params.dueDate;
    this.creditType = params.creditType;
  }
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toIntAmount(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : fallback;
}

function pickNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isIsoDateYmd(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value);
}

function pickIsoDate(candidates: unknown[], fallback: string): string {
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const sliced = candidate.trim().slice(0, 10);
      if (isIsoDateYmd(sliced)) {
        return sliced;
      }
    }
  }
  return fallback;
}

function getTodayJakartaYmd(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    if (isIsoDateYmd(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback ke tanggal lokal bila Intl timezone tidak tersedia
  }
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Mengekstrak `ApiError` (HTTP 409 atau 403 dengan kode `OVERDUE_ADMIN_APPROVAL_REQUIRED`)
 * menjadi `FlexibleCreditOverdueError` yang terstruktur untuk dialog approval Admin.
 */
export function parseFlexibleCreditOverdueError(
  err: unknown
): FlexibleCreditOverdueError | null {
  if (err instanceof FlexibleCreditOverdueError) {
    return err;
  }

  const record = asPlainObject(err);
  const statusRaw = err instanceof ApiError ? err.status : Number(record?.status ?? 0);
  if (statusRaw !== 409 && statusRaw !== 403) {
    return null;
  }

  const data = asPlainObject(err instanceof ApiError ? err.data : record?.data);
  const details = asPlainObject(data?.details) ?? data;

  const rawCode =
    (typeof data?.code === 'string' && data.code.trim()) ||
    (err instanceof ApiError && typeof err.code === 'string' && err.code.trim()) ||
    (typeof record?.code === 'string' && record.code.trim()) ||
    '';

  if (rawCode !== OVERDUE_ADMIN_APPROVAL_REQUIRED_CODE) {
    return null;
  }

  const remainingBalance = toIntAmount(
    details?.remaining_balance ??
      details?.remainingBalance ??
      data?.remaining_balance ??
      data?.remainingBalance,
    0
  );

  const dueDateRaw =
    details?.due_date ?? details?.dueDate ?? data?.due_date ?? data?.dueDate ?? '';
  const dueDate =
    typeof dueDateRaw === 'string' ? dueDateRaw.trim().slice(0, 10) : '';

  const rawCreditType =
    details?.credit_type ??
    details?.creditType ??
    data?.credit_type ??
    data?.creditType;
  const creditType = isValidFlexibleCreditType(rawCreditType)
    ? normalizeFlexibleCreditType(rawCreditType)
    : undefined;

  const message =
    (err instanceof Error && err.message) ||
    (typeof data?.error === 'string' && data.error.trim()) ||
    (typeof data?.message === 'string' && data.message.trim()) ||
    'Piutang bergulir telah melewati jatuh tempo. Diperlukan persetujuan Admin.';

  return new FlexibleCreditOverdueError({
    message,
    status: statusRaw,
    code: OVERDUE_ADMIN_APPROVAL_REQUIRED_CODE,
    remainingBalance,
    dueDate,
    creditType,
  });
}

/**
 * Menormalkan 1 baris `flexible_credits` (baik bentuk ter-serialize dari API maupun baris mentah D1)
 * menjadi `FlexibleCreditRecord` dengan nominal Rupiah integer, array additions/installments,
 * summary bulanan/tahunan, dan status overdue yang konsisten.
 */
export function normalizeFlexibleCreditRecord(raw: unknown): FlexibleCreditRecord {
  const row = asPlainObject(raw) ?? {};

  const creditType = normalizeFlexibleCreditType(
    typeof row.credit_type === 'string' ? row.credit_type : null,
    'BON_TOKO'
  );
  const status = normalizeFlexibleCreditStatus(
    typeof row.status === 'string' ? row.status : null
  );

  const additions = Array.isArray(row.additions)
    ? parseFlexibleCreditAdditionsJson(row.additions)
    : parseFlexibleCreditAdditionsJson(row.additions_json);

  const installments = Array.isArray(row.installments)
    ? parseFlexibleCreditInstallmentsJson(row.installments)
    : parseFlexibleCreditInstallmentsJson(row.installments_json);

  const monthlySummary =
    row.monthly_summary && typeof row.monthly_summary === 'object' && !Array.isArray(row.monthly_summary)
      ? parseFlexibleCreditMonthlySummaryJson(row.monthly_summary)
      : parseFlexibleCreditMonthlySummaryJson(row.monthly_summary_json);

  const yearlySummary =
    row.yearly_summary && typeof row.yearly_summary === 'object' && !Array.isArray(row.yearly_summary)
      ? parseFlexibleCreditYearlySummaryJson(row.yearly_summary)
      : parseFlexibleCreditYearlySummaryJson(row.yearly_summary_json);

  const derivedPrincipal = additions.reduce((sum, entry) => sum + entry.amount, 0);
  const derivedPaid = installments.reduce((sum, entry) => sum + entry.amount, 0);

  const totalPrincipal =
    row.total_principal_accumulated !== undefined && row.total_principal_accumulated !== null
      ? toIntAmount(row.total_principal_accumulated, derivedPrincipal)
      : derivedPrincipal;

  const totalPaid =
    row.total_paid !== undefined && row.total_paid !== null
      ? toIntAmount(row.total_paid, derivedPaid)
      : derivedPaid;

  const remainingBalance =
    row.remaining_balance !== undefined && row.remaining_balance !== null
      ? toIntAmount(row.remaining_balance, Math.max(0, totalPrincipal - totalPaid))
      : Math.max(0, totalPrincipal - totalPaid);

  const additionCount =
    row.addition_count !== undefined && row.addition_count !== null
      ? toIntAmount(row.addition_count, additions.length)
      : additions.length;

  const installmentCount =
    row.installment_count !== undefined && row.installment_count !== null
      ? toIntAmount(row.installment_count, installments.length)
      : installments.length;

  const openedDate = pickIsoDate(
    [row.opened_date, additions[0]?.date, row.created_at],
    getTodayJakartaYmd()
  );
  const lastAdditionDate = pickIsoDate(
    [row.last_addition_date, additions[additions.length - 1]?.date, openedDate],
    openedDate
  );
  const dueDate = pickIsoDate(
    [row.due_date, additions[additions.length - 1]?.due_date, lastAdditionDate],
    lastAdditionDate
  );
  const closedAt =
    status === 'PAID'
      ? pickIsoDate(
          [row.closed_at, installments[installments.length - 1]?.date],
          ''
        ) || null
      : null;

  const isOverdue =
    typeof row.is_overdue === 'boolean'
      ? row.is_overdue
      : row.is_overdue === 1 || row.is_overdue === 0
        ? row.is_overdue === 1
        : isFlexibleCreditOverdue(
            {
              due_date: dueDate,
              remaining_balance: remainingBalance,
              status,
            },
            getTodayJakartaYmd()
          );

  return {
    id: String(row.id ?? ''),
    member_id: String(row.member_id ?? ''),
    credit_type: creditType,
    opened_date: openedDate,
    last_addition_date: lastAdditionDate,
    due_date: dueDate,
    total_principal_accumulated: totalPrincipal,
    total_paid: totalPaid,
    remaining_balance: remainingBalance,
    addition_count: additionCount,
    installment_count: installmentCount,
    status,
    closed_at: closedAt,
    additions,
    installments,
    monthly_summary: monthlySummary,
    yearly_summary: yearlySummary,
    is_overdue: isOverdue,
    member_nrp: pickNullableString(row.member_nrp),
    member_nama: pickNullableString(row.member_nama),
    member_satker: pickNullableString(row.member_satker),
    member_tanggal_lahir: pickNullableString(row.member_tanggal_lahir),
    created_at: pickNullableString(row.created_at),
    updated_at: pickNullableString(row.updated_at),
  };
}

/**
 * Mengambil seluruh siklus `ACTIVE` Mesin 3 melalui cache lokal IndexedDB `'flexible_credits'`
 * (`GET /api/flexible-credits?scope=active`) yang tersinkron via `sync_versions('flexible_credits')`,
 * lalu menyaring menurut `creditType` di memori (0 query ekstra ke D1).
 */
export async function getSyncedActiveFlexibleCredits(
  options?: GetSyncedFlexibleCreditsOptions
): Promise<FlexibleCreditRecord[]> {
  const syncRes = await loadSyncedMasterData<FlexibleCreditRecord[]>({
    tableName: 'flexible_credits',
    forceRefresh: options?.forceRefresh,
    prefetchedVersions: options?.prefetchedVersions,
    fetcher: async () => {
      const res = await apiFetch<unknown>(ACTIVE_FLEXIBLE_CREDITS_SYNC_ENDPOINT, {
        method: 'GET',
      });
      return extractFlexibleCreditsPayload<Record<string, unknown>>(res).map((item) =>
        normalizeFlexibleCreditRecord(item)
      );
    },
  });

  options?.onSyncMeta?.({
    version: syncRes.version,
    source: syncRes.source,
    syncedAt: syncRes.syncedAt,
  });

  const normalized = Array.isArray(syncRes.data)
    ? syncRes.data
        .map((item) => normalizeFlexibleCreditRecord(item))
        .filter((item) => item.status === 'ACTIVE')
    : [];

  if (options?.creditType) {
    const targetType = normalizeFlexibleCreditType(options.creditType);
    return normalized.filter((item) => item.credit_type === targetType);
  }

  return normalized;
}

/**
 * Membaca seluruh piutang bergulir milik 1 anggota secara real-time langsung dari D1
 * (`GET /api/flexible-credits?member_id=...&realtime=1`, `cache: 'no-store'`).
 * Digunakan di POS Kasir, Terima Setoran, Gagal Debet, dan Pengajuan Bayar Sendiri.
 */
export async function getRealtimeMemberFlexibleCredits(
  memberId: string,
  creditType?: FlexibleCreditType,
  options?: { status?: string }
): Promise<FlexibleCreditRecord[]> {
  const cleanMemberId = String(memberId ?? '').trim();
  if (!cleanMemberId) {
    return [];
  }

  const params = new URLSearchParams({
    member_id: cleanMemberId,
    realtime: '1',
  });
  if (creditType) {
    params.set('credit_type', normalizeFlexibleCreditType(creditType));
  }
  if (options?.status) {
    params.set('status', String(options.status).trim().toUpperCase());
  }

  const res = await apiFetch<unknown>(`/api/flexible-credits?${params.toString()}`, {
    method: 'GET',
    cache: 'no-store',
  });

  return extractFlexibleCreditsPayload<Record<string, unknown>>(res).map((item) =>
    normalizeFlexibleCreditRecord(item)
  );
}

/**
 * Mengambil daftar piutang bergulir langsung dari server termasuk arsip `PAID` (`status=PAID|ALL`).
 */
export async function getFlexibleCreditsList(
  params?: GetFlexibleCreditsListParams
): Promise<FlexibleCreditRecord[]> {
  const search = new URLSearchParams();
  if (params?.creditType) {
    search.set('credit_type', normalizeFlexibleCreditType(params.creditType));
  }
  if (params?.status) {
    search.set('status', params.status);
  }
  if (params?.memberId && params.memberId.trim()) {
    search.set('member_id', params.memberId.trim());
  }

  const query = search.toString();
  const url = query ? `/api/flexible-credits?${query}` : '/api/flexible-credits';
  const res = await apiFetch<unknown>(url, {
    method: 'GET',
    cache: 'no-store',
  });

  return extractFlexibleCreditsPayload<Record<string, unknown>>(res).map((item) =>
    normalizeFlexibleCreditRecord(item)
  );
}

/**
 * Mengambil detail lengkap 1 siklus piutang bergulir beserta riwayat `additions` & `installments`.
 */
export async function getFlexibleCreditDetail(id: string): Promise<FlexibleCreditRecord> {
  const cleanId = String(id ?? '').trim();
  if (!cleanId) {
    throw new Error('ID piutang bergulir wajib diisi.');
  }

  const res = await apiFetch<Record<string, unknown>>(
    `/api/flexible-credits/${encodeURIComponent(cleanId)}`,
    {
      method: 'GET',
      cache: 'no-store',
    }
  );

  const target =
    asPlainObject(res?.credit) ??
    asPlainObject(res?.flexible_credit) ??
    asPlainObject(res?.data) ??
    res;

  return normalizeFlexibleCreditRecord(target);
}

/**
 * Membuka siklus baru atau mengakumulasi saldo piutang bergulir (`BON_TOKO`, `DANA_TALANGAN`, `BAYAR_SENDIRI`).
 * Menolak keras `SISA_KLIRING` dan melempar `FlexibleCreditOverdueError` bila penambahan
 * melewati `due_date` tanpa persetujuan Admin (`OVERDUE_ADMIN_APPROVAL_REQUIRED`).
 */
export async function addFlexibleCredit(
  payload: AddFlexibleCreditPayload
): Promise<AddFlexibleCreditResult> {
  const cleanMemberId = String(payload.memberId ?? '').trim();
  if (!cleanMemberId) {
    throw new Error('Anggota wajib dipilih.');
  }

  const normalizedType = normalizeFlexibleCreditType(payload.creditType);
  if (normalizedType === 'SISA_KLIRING') {
    throw new Error('Penambahan utang baru dilarang untuk jenis SISA_KLIRING.');
  }

  const roundedAmount = Math.round(Number(payload.amount));
  if (!Number.isInteger(roundedAmount) || roundedAmount <= 0) {
    throw new Error('Nominal penambahan piutang harus lebih besar dari Rp 0.');
  }

  const cleanDueDate = String(payload.dueDate ?? '').trim().slice(0, 10);
  if (!isIsoDateYmd(cleanDueDate)) {
    throw new Error('Batas waktu pelunasan (due_date) wajib berformat YYYY-MM-DD.');
  }

  const body: Record<string, unknown> = {
    member_id: cleanMemberId,
    credit_type: normalizedType,
    amount: roundedAmount,
    due_date: cleanDueDate,
  };

  if (payload.transactionDate && payload.transactionDate.trim()) {
    body.transaction_date = payload.transactionDate.trim().slice(0, 10);
  }
  if (payload.ref && payload.ref.trim()) {
    body.ref = payload.ref.trim();
  }
  if (payload.notes && payload.notes.trim()) {
    body.notes = payload.notes.trim();
  }
  if (payload.recordCashFlow !== undefined) {
    body.record_cash_flow = payload.recordCashFlow;
    body.recordCashFlow = payload.recordCashFlow;
  }
  if (payload.overdueOverride) {
    body.overdue_override = {
      approved: payload.overdueOverride.approved,
      reason: String(payload.overdueOverride.reason ?? '').trim(),
    };
  }
  if (payload.adminOverrideAuth) {
    body.admin_override_auth = {
      email: String(payload.adminOverrideAuth.email ?? '').trim(),
      password: String(payload.adminOverrideAuth.password ?? ''),
      reason: String(payload.adminOverrideAuth.reason ?? '').trim(),
    };
  }

  let res: Record<string, unknown>;
  try {
    res = await apiFetch<Record<string, unknown>>('/api/flexible-credits', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  } catch (err) {
    const overdueErr = parseFlexibleCreditOverdueError(err);
    if (overdueErr) {
      throw overdueErr;
    }
    throw err;
  }

  await invalidateMasterCache('flexible_credits');

  const rawCredit =
    asPlainObject(res?.credit) ??
    asPlainObject(res?.flexible_credit) ??
    asPlainObject(res?.data) ??
    res;
  const credit = normalizeFlexibleCreditRecord(rawCredit);
  const syncVersionRaw = res?.syncVersion ?? res?.sync_version;

  return {
    credit,
    mode: typeof res?.mode === 'string' ? res.mode : credit.addition_count > 1 ? 'accumulate' : 'create',
    cashFlowRecorded: Boolean(res?.cashFlowRecorded ?? res?.cash_flow_recorded ?? false),
    syncVersion:
      typeof syncVersionRaw === 'number' && Number.isFinite(syncVersionRaw)
        ? syncVersionRaw
        : undefined,
  };
}

/**
 * Mencatat pembayaran angsuran nominal bebas ("Angsuran ke-n") pada siklus piutang bergulir.
 */
export async function payFlexibleCreditInstallment(
  creditId: string,
  payload: PayFlexibleCreditInstallmentPayload
): Promise<PayFlexibleCreditInstallmentResult> {
  const cleanCreditId = String(creditId ?? '').trim();
  if (!cleanCreditId) {
    throw new Error('ID siklus piutang bergulir wajib diisi.');
  }

  const roundedAmount = Math.round(Number(payload.amount));
  if (!Number.isInteger(roundedAmount) || roundedAmount <= 0) {
    throw new Error('Nominal angsuran harus lebih besar dari Rp 0.');
  }

  const body: Record<string, unknown> = {
    credit_id: cleanCreditId,
    amount: roundedAmount,
  };

  if (payload.transactionDate && payload.transactionDate.trim()) {
    body.transaction_date = payload.transactionDate.trim().slice(0, 10);
  }
  if (payload.method && payload.method.trim()) {
    body.method = payload.method.trim();
  }
  if (payload.ref && payload.ref.trim()) {
    body.ref = payload.ref.trim();
  }
  if (payload.notes && payload.notes.trim()) {
    body.notes = payload.notes.trim();
  }
  if (payload.recordCashFlow !== undefined) {
    body.record_cash_flow = payload.recordCashFlow;
    body.recordCashFlow = payload.recordCashFlow;
  }

  const res = await apiFetch<Record<string, unknown>>(
    `/api/flexible-credits/${encodeURIComponent(cleanCreditId)}/installments`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    }
  );

  const rawCredit =
    asPlainObject(res?.updated_credit) ??
    asPlainObject(res?.credit) ??
    asPlainObject(res?.flexible_credit) ??
    asPlainObject(res?.data) ??
    res;
  const credit = normalizeFlexibleCreditRecord(rawCredit);
  const installmentNumber = toIntAmount(
    res?.installmentNumber ?? res?.installment_number,
    credit.installment_count
  );
  const isCycleClosed = Boolean(
    res?.isCycleClosed ?? res?.is_cycle_closed ?? credit.status === 'PAID'
  );
  const syncVersionRaw = res?.syncVersion ?? res?.sync_version;
  const syncVersion =
    typeof syncVersionRaw === 'number' && Number.isFinite(syncVersionRaw)
      ? syncVersionRaw
      : undefined;
  const updatedMember = asPlainObject(res?.updated_member) ?? null;
  const anggotaSyncVersionRaw = res?.anggota_sync_version ?? res?.anggotaSyncVersion;
  const anggotaSyncVersion =
    typeof anggotaSyncVersionRaw === 'number' && Number.isFinite(anggotaSyncVersionRaw)
      ? anggotaSyncVersionRaw
      : undefined;

  let patchedFlexCache = false;
  if (credit.id) {
    const liveCredit = markDataOrigin({ ...credit }, 'D1_LIVE');
    const patched = await patchCachedMasterData<FlexibleCreditRecord[]>(
      'flexible_credits',
      (currentData) => {
        const list = Array.isArray(currentData) ? currentData : [];
        if (liveCredit.status === 'PAID') {
          return list.filter((item) => item && item.id !== liveCredit.id);
        }
        let replaced = false;
        const next = list.map((item) => {
          if (item && item.id === liveCredit.id) {
            replaced = true;
            return liveCredit;
          }
          return item;
        });
        if (!replaced) {
          next.push(liveCredit);
        }
        return next;
      },
      syncVersion
    );
    if (patched) {
      patchedFlexCache = true;
      for (const item of patched.data) {
        if (item && item.id === liveCredit.id) {
          markDataOrigin(item, 'D1_LIVE');
        }
      }
    }
  }

  if (!patchedFlexCache) {
    await invalidateMasterCache('flexible_credits');
  }

  return {
    credit,
    installmentNumber,
    isCycleClosed,
    cashFlowRecorded: Boolean(res?.cashFlowRecorded ?? res?.cash_flow_recorded ?? false),
    syncVersion,
    updatedMember,
    anggotaSyncVersion,
  };
}

/**
 * Membatalkan angsuran pada siklus piutang bergulir berdasarkan nomor urut atau referensi `ref`,
 * mengembalikan saldo dan merekonsiliasi summary serta arus kas terkait.
 */
export async function cancelFlexibleCreditInstallment(
  creditId: string,
  payload: CancelFlexibleCreditInstallmentPayload
): Promise<CancelFlexibleCreditInstallmentResult> {
  const cleanCreditId = String(creditId ?? '').trim();
  if (!cleanCreditId) {
    throw new Error('ID siklus piutang bergulir wajib diisi.');
  }

  const hasValidNumber =
    payload.installmentNumber !== undefined &&
    payload.installmentNumber !== null &&
    Number.isInteger(payload.installmentNumber) &&
    payload.installmentNumber >= 1;
  const cleanRef = typeof payload.ref === 'string' ? payload.ref.trim() : '';

  if (!hasValidNumber && !cleanRef) {
    throw new Error(
      'Nomor angsuran (installmentNumber) atau referensi (ref) wajib diisi untuk pembatalan angsuran.'
    );
  }

  const body: Record<string, unknown> = {
    action: 'cancel_installment',
    credit_id: cleanCreditId,
  };
  if (hasValidNumber) {
    body.installment_number = payload.installmentNumber;
  }
  if (cleanRef) {
    body.ref = cleanRef;
  }

  const res = await apiFetch<Record<string, unknown>>('/api/flexible-credits/installments', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  await invalidateMasterCache('flexible_credits');

  const rawCredit =
    asPlainObject(res?.credit) ??
    asPlainObject(res?.flexible_credit) ??
    asPlainObject(res?.data) ??
    res;
  const credit = normalizeFlexibleCreditRecord(rawCredit);

  const rawCancelled =
    res?.cancelledInstallment ?? res?.cancelled_installment ?? null;
  const parsedCancelled = rawCancelled
    ? parseFlexibleCreditInstallmentsJson([rawCancelled])[0] ?? null
    : null;
  const syncVersionRaw = res?.syncVersion ?? res?.sync_version;

  return {
    credit,
    cancelledInstallment: parsedCancelled,
    cashFlowAction: pickNullableString(res?.cashFlowAction ?? res?.cash_flow_action),
    syncVersion:
      typeof syncVersionRaw === 'number' && Number.isFinite(syncVersionRaw)
        ? syncVersionRaw
        : undefined,
  };
}

/**
 * Menambal cache lokal `'flexible_credits'` secara in-place dari snapshot respons POS checkout
 * tanpa memanggil `/api/sync/versions` ataupun GET `/api/flexible-credits` (non-throwing).
 * Bila siklus berstatus `'PAID'`, entri tersebut dikeluarkan dari cache siklus aktif.
 */
export async function patchFlexibleCreditCacheAfterPosCheckout(
  snapshot: FlexibleCreditRecord | Record<string, unknown> | null | undefined
): Promise<SyncedMasterLoadResult<FlexibleCreditRecord[]> | null> {
  const rawObj = asPlainObject(snapshot);
  if (!rawObj) {
    return null;
  }

  const normalized = normalizeFlexibleCreditRecord(rawObj);
  if (!normalized.id || !normalized.member_id) {
    return null;
  }

  try {
    return await patchCachedMasterData<FlexibleCreditRecord[]>(
      'flexible_credits',
      (currentData) => {
        const list = Array.isArray(currentData) ? currentData : [];
        if (normalized.status === 'PAID') {
          return list.filter((item) => item && item.id !== normalized.id);
        }

        let replacedById = false;
        const updatedList: FlexibleCreditRecord[] = [];
        for (const item of list) {
          if (!item) continue;
          if (item.id === normalized.id) {
            if (!replacedById) {
              updatedList.push(normalized);
              replacedById = true;
            }
            continue;
          }
          // Pastikan tetap 1 siklus ACTIVE per (member_id, credit_type) di cache lokal
          if (
            item.member_id === normalized.member_id &&
            item.credit_type === normalized.credit_type
          ) {
            continue;
          }
          updatedList.push(item);
        }

        if (!replacedById) {
          updatedList.push(normalized);
        }

        return updatedList;
      }
    );
  } catch {
    return null;
  }
}
