import {
  hydrateFlexibleCreditStateFromRow,
  isFlexibleCreditOverdue,
  normalizeFlexibleCreditType,
  type FlexibleCreditAdditionEntry,
  type FlexibleCreditEngineState,
  type FlexibleCreditInstallmentEntry,
  type FlexibleCreditMonthlySummaryBucket,
  type FlexibleCreditType,
  type FlexibleCreditYearlySummaryBucket,
} from '../../src/shared/engines/flexibleCreditEngine';
import { verifyPassword } from './auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  toIntRupiah,
} from './d1Helpers';
import {
  prepareDecrementOrDeleteConsolidatedCashFlowStmt,
  prepareUpsertConsolidatedCashFlowStmt,
  type DecrementConsolidatedCashFlowResult,
  type UpsertConsolidatedCashFlowResult,
} from './depositEngineD1';
import { bumpSyncVersionStmt } from './syncVersion';
import type { AuthUser } from './types';

export const FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES = {
  BON_TOKO: {
    in: 'Pelunasan Bon Toko',
    out: null,
  },
  DANA_TALANGAN: {
    in: 'PELUNASAN_GAGAL_DEBET',
    out: 'TALANGAN_GAGAL_DEBET',
  },
  BAYAR_SENDIRI: {
    in: 'ANGSURAN_BAYAR_SENDIRI',
    out: 'PENCAIRAN_BAYAR_SENDIRI',
  },
  SISA_KLIRING: {
    in: 'PELUNASAN_SISA_KLIRING',
    out: null,
  },
} as const;

const FLEXIBLE_CREDIT_CASH_FLOW_CATEGORY_KEYS: ReadonlySet<string> = new Set([
  'PELUNASAN_BON_TOKO',
  'TALANGAN_GAGAL_DEBET',
  'PELUNASAN_GAGAL_DEBET',
  'PENCAIRAN_BAYAR_SENDIRI',
  'ANGSURAN_BAYAR_SENDIRI',
  'PELUNASAN_SISA_KLIRING',
]);

/**
 * Mengembalikan kategori `cash_flow` terharmonisasi untuk Mesin 3 berdasarkan `creditType` dan arah arus kas.
 * Mengembalikan `null` bila jenis tersebut memang tidak mencatat arus kas (mis. penambahan BON_TOKO POS).
 */
export function resolveFlexibleCreditCashFlowCategory(
  creditType: FlexibleCreditType,
  direction: 'in' | 'out'
): string | null {
  return FLEXIBLE_CREDIT_CASH_FLOW_CATEGORIES[creditType][direction];
}

/**
 * Memeriksa apakah sebuah kategori `cash_flow` termasuk kategori resmi Mesin 3 (`flexible_credits`).
 */
export function isFlexibleCreditCashFlowCategory(category?: string | null): boolean {
  const normalized = String(category || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_');
  return FLEXIBLE_CREDIT_CASH_FLOW_CATEGORY_KEYS.has(normalized);
}

/**
 * Error HTTP terstruktur untuk aturan bisnis Mesin 3 (overdue override 409/403, validasi 400, tidak ditemukan 404).
 */
export class FlexibleCreditHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'FlexibleCreditHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface FlexibleCreditD1Row {
  id: string;
  member_id: string;
  credit_type: string;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number | string | null;
  total_paid: number | string | null;
  remaining_balance: number | string | null;
  addition_count: number | string | null;
  installment_count: number | string | null;
  status: string;
  closed_at?: string | null;
  additions_json?: string | null;
  installments_json?: string | null;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  // Kolom join opsional dari anggota
  member_nrp?: string | null;
  member_nama?: string | null;
  member_satker?: string | null;
  member_tanggal_lahir?: string | null;
}

export interface FlexibleCreditMemberMeta {
  member_nrp?: string | null;
  member_nama?: string | null;
  member_satker?: string | null;
  member_tanggal_lahir?: string | null;
  updated_at?: string | null;
  asOfDate?: string;
}

export interface SerializedFlexibleCreditResponse {
  id: string;
  member_id: string;
  credit_type: FlexibleCreditType;
  opened_date: string;
  last_addition_date: string;
  due_date: string;
  total_principal_accumulated: number;
  total_paid: number;
  remaining_balance: number;
  addition_count: number;
  installment_count: number;
  status: 'ACTIVE' | 'PAID';
  closed_at: string | null;
  additions: FlexibleCreditAdditionEntry[];
  installments: FlexibleCreditInstallmentEntry[];
  monthly_summary: Record<string, FlexibleCreditMonthlySummaryBucket>;
  yearly_summary: Record<string, FlexibleCreditYearlySummaryBucket>;
  is_overdue: boolean;
  member_nrp: string | null;
  member_nama: string | null;
  member_satker: string | null;
  member_tanggal_lahir: string | null;
  updated_at: string | null;
}

export interface VerifiedOverdueAdminOverride {
  approvedBy: string;
  adminId: string;
  reason: string;
}

export interface InsertUnitFlexibleCreditCashFlowParams {
  id?: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  referenceId: string;
  description: string;
  transactionDate?: string | null;
  createdBy?: string | null;
  nowIso?: string;
}

export interface UpsertFlexibleCreditBatchCashFlowParams {
  creditType: FlexibleCreditType;
  direction: 'in' | 'out';
  referenceId: string;
  amount: number;
  category?: string;
  description: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  createdBy?: string | null;
  nowIso?: string;
  mergeDescription?: (existingDescription: string | null, nextAmount: number) => string;
}

interface AdminOverrideUserRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
  role: string;
  is_active: number;
}

/**
 * Mengonversi baris D1 `flexible_credits` menjadi `FlexibleCreditEngineState`.
 */
export function hydrateFlexibleCreditFromRow(
  row: FlexibleCreditD1Row
): FlexibleCreditEngineState {
  return hydrateFlexibleCreditStateFromRow(row);
}

/**
 * Mencari 1 siklus `ACTIVE` per `(member_id, credit_type)` sesuai indeks unik `uq_flexible_credits_active`.
 */
export async function findActiveFlexibleCredit(
  db: D1Database,
  memberId: string,
  creditType: FlexibleCreditType
): Promise<FlexibleCreditD1Row | null> {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) return null;
  const normalizedType = normalizeFlexibleCreditType(creditType);

  const row = await db
    .prepare(
      `SELECT fc.*,
              a.nrp AS member_nrp,
              a.nama AS member_nama,
              a.satker AS member_satker,
              a.tanggal_lahir AS member_tanggal_lahir
       FROM flexible_credits fc
       LEFT JOIN anggota a ON a.id = fc.member_id
       WHERE fc.member_id = ?
         AND fc.credit_type = ?
         AND fc.status = 'ACTIVE'
       LIMIT 1`
    )
    .bind(cleanMemberId, normalizedType)
    .first<FlexibleCreditD1Row>();

  return row ?? null;
}

/**
 * Mengambil 1 baris `flexible_credits` berdasarkan ID siklus.
 */
export async function findFlexibleCreditById(
  db: D1Database,
  id: string
): Promise<FlexibleCreditD1Row | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;

  const row = await db
    .prepare(
      `SELECT fc.*,
              a.nrp AS member_nrp,
              a.nama AS member_nama,
              a.satker AS member_satker,
              a.tanggal_lahir AS member_tanggal_lahir
       FROM flexible_credits fc
       LEFT JOIN anggota a ON a.id = fc.member_id
       WHERE fc.id = ?
       LIMIT 1`
    )
    .bind(cleanId)
    .first<FlexibleCreditD1Row>();

  return row ?? null;
}

/**
 * Mengambil seluruh siklus `ACTIVE` milik seorang anggota (lintas jenis piutang).
 */
export async function listMemberActiveFlexibleCredits(
  db: D1Database,
  memberId: string
): Promise<FlexibleCreditD1Row[]> {
  const cleanMemberId = String(memberId || '').trim();
  if (!cleanMemberId) return [];

  const res = await db
    .prepare(
      `SELECT fc.*,
              a.nrp AS member_nrp,
              a.nama AS member_nama,
              a.satker AS member_satker,
              a.tanggal_lahir AS member_tanggal_lahir
       FROM flexible_credits fc
       LEFT JOIN anggota a ON a.id = fc.member_id
       WHERE fc.member_id = ?
         AND fc.status = 'ACTIVE'
       ORDER BY fc.due_date ASC, fc.opened_date ASC, fc.id ASC`
    )
    .bind(cleanMemberId)
    .all<FlexibleCreditD1Row>();

  return res.results ?? [];
}

/**
 * Membangun statement INSERT siklus baru ke tabel `flexible_credits`.
 */
export function buildInsertFlexibleCreditStmt(
  db: D1Database,
  state: FlexibleCreditEngineState,
  nowIso: string = new Date().toISOString()
): D1PreparedStatement {
  const totalPrincipal = Math.max(0, toIntRupiah(state.total_principal_accumulated, 0));
  const totalPaid = Math.max(0, toIntRupiah(state.total_paid, 0));
  const remainingBalance = Math.max(0, toIntRupiah(state.remaining_balance, 0));
  const additionCount = Math.max(1, Math.trunc(Number(state.addition_count) || 1));
  const installmentCount = Math.max(0, Math.trunc(Number(state.installment_count) || 0));
  const status: 'ACTIVE' | 'PAID' = state.status === 'PAID' ? 'PAID' : 'ACTIVE';
  const closedAt = status === 'PAID' ? state.closed_at ?? null : null;
  const additionsJson = JSON.stringify(state.additions ?? []);
  const installmentsJson = JSON.stringify(state.installments ?? []);
  const monthlySummaryJson = JSON.stringify(state.monthly_summary ?? {});
  const yearlySummaryJson = JSON.stringify(state.yearly_summary ?? {});

  return db
    .prepare(
      `INSERT INTO flexible_credits (
         id, member_id, credit_type, opened_date, last_addition_date, due_date,
         total_principal_accumulated, total_paid, remaining_balance,
         addition_count, installment_count, status, closed_at,
         additions_json, installments_json, monthly_summary_json, yearly_summary_json,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      state.id,
      state.member_id,
      state.credit_type,
      state.opened_date,
      state.last_addition_date,
      state.due_date,
      totalPrincipal,
      totalPaid,
      remainingBalance,
      additionCount,
      installmentCount,
      status,
      closedAt,
      additionsJson,
      installmentsJson,
      monthlySummaryJson,
      yearlySummaryJson,
      nowIso,
      nowIso
    );
}

/**
 * Membangun statement UPDATE `flexible_credits` dengan optimistic lock `updated_at`
 * serta dirty-check WHERE agar mutasi identik menghasilkan 0 D1 row writes.
 */
export function buildUpdateFlexibleCreditEngineStmt(
  db: D1Database,
  prevUpdatedAt: string | null | undefined,
  nextState: FlexibleCreditEngineState,
  nowIso: string = new Date().toISOString()
): D1PreparedStatement {
  const totalPrincipal = Math.max(0, toIntRupiah(nextState.total_principal_accumulated, 0));
  const totalPaid = Math.max(0, toIntRupiah(nextState.total_paid, 0));
  const remainingBalance = Math.max(0, toIntRupiah(nextState.remaining_balance, 0));
  const additionCount = Math.max(0, Math.trunc(Number(nextState.addition_count) || 0));
  const installmentCount = Math.max(0, Math.trunc(Number(nextState.installment_count) || 0));
  const status: 'ACTIVE' | 'PAID' = nextState.status === 'PAID' ? 'PAID' : 'ACTIVE';
  const closedAt = status === 'PAID' ? nextState.closed_at ?? null : null;
  const additionsJson = JSON.stringify(nextState.additions ?? []);
  const installmentsJson = JSON.stringify(nextState.installments ?? []);
  const monthlySummaryJson = JSON.stringify(nextState.monthly_summary ?? {});
  const yearlySummaryJson = JSON.stringify(nextState.yearly_summary ?? {});

  return db
    .prepare(
      `UPDATE flexible_credits
       SET
         opened_date = ?,
         last_addition_date = ?,
         due_date = ?,
         total_principal_accumulated = ?,
         total_paid = ?,
         remaining_balance = ?,
         addition_count = ?,
         installment_count = ?,
         status = ?,
         closed_at = ?,
         additions_json = ?,
         installments_json = ?,
         monthly_summary_json = ?,
         yearly_summary_json = ?,
         updated_at = ?
       WHERE id = ?
         AND COALESCE(updated_at, '') = COALESCE(?, '')
         AND (
           opened_date != ?
           OR last_addition_date != ?
           OR due_date != ?
           OR total_principal_accumulated != ?
           OR total_paid != ?
           OR remaining_balance != ?
           OR addition_count != ?
           OR installment_count != ?
           OR status != ?
           OR COALESCE(closed_at, '') != COALESCE(?, '')
           OR COALESCE(additions_json, '[]') != ?
           OR COALESCE(installments_json, '[]') != ?
           OR COALESCE(monthly_summary_json, '{}') != ?
           OR COALESCE(yearly_summary_json, '{}') != ?
         )`
    )
    .bind(
      nextState.opened_date,
      nextState.last_addition_date,
      nextState.due_date,
      totalPrincipal,
      totalPaid,
      remainingBalance,
      additionCount,
      installmentCount,
      status,
      closedAt,
      additionsJson,
      installmentsJson,
      monthlySummaryJson,
      yearlySummaryJson,
      nowIso,
      nextState.id,
      prevUpdatedAt ?? null,
      nextState.opened_date,
      nextState.last_addition_date,
      nextState.due_date,
      totalPrincipal,
      totalPaid,
      remainingBalance,
      additionCount,
      installmentCount,
      status,
      closedAt,
      additionsJson,
      installmentsJson,
      monthlySummaryJson,
      yearlySummaryJson
    );
}

/**
 * Mengembalikan prepared statement bump `sync_versions` untuk `flexible_credits`.
 */
export function buildBumpFlexibleCreditsSyncStmt(db: D1Database): D1PreparedStatement {
  return bumpSyncVersionStmt(db, 'flexible_credits');
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function pickNonEmptyText(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return '';
}

/**
 * Memverifikasi persetujuan Admin saat penambahan piutang bergulir melewati jatuh tempo (`due_date`).
 * - Admin aktif: cukup mengirim `overdue_override: { approved: true, reason }`.
 * - Operator/Kasir: wajib mengirim `admin_override_auth: { email, password, reason }` yang diverifikasi
 *   terhadap `users` (`LOWER(email)` + `role = 'admin'` + `is_active = 1`) via `verifyPassword`
 *   tanpa mengganti sesi maupun mengubah `active_session_id`.
 */
export async function verifyOverdueAdminOverride(
  db: D1Database,
  callerUser: Pick<AuthUser, 'id' | 'email' | 'full_name' | 'role'> | null | undefined,
  body: Record<string, unknown> | null | undefined,
  overdueContext: {
    creditType: FlexibleCreditType;
    remainingBalance: number;
    dueDate: string;
  }
): Promise<VerifiedOverdueAdminOverride> {
  const contextDetails = {
    credit_type: overdueContext.creditType,
    remaining_balance: Math.max(0, toIntRupiah(overdueContext.remainingBalance, 0)),
    due_date: overdueContext.dueDate,
  };
  const overdueRequiredMessage =
    `Piutang ${overdueContext.creditType} melewati jatuh tempo (${overdueContext.dueDate}) dengan sisa Rp ${contextDetails.remaining_balance.toLocaleString('id-ID')}. Diperlukan persetujuan eksplisit Admin beserta alasan.`;

  if (callerUser?.role === 'admin') {
    const directOverride = asPlainObject(body?.overdue_override);
    if (directOverride) {
      const approved = directOverride.approved === true;
      const reason = pickNonEmptyText(directOverride.reason);
      if (approved && reason) {
        return {
          approvedBy: callerUser.full_name?.trim() || callerUser.email,
          adminId: callerUser.id,
          reason,
        };
      }
      throw new FlexibleCreditHttpError(
        409,
        'OVERDUE_ADMIN_APPROVAL_REQUIRED',
        overdueRequiredMessage,
        contextDetails
      );
    }

    if (!asPlainObject(body?.admin_override_auth)) {
      throw new FlexibleCreditHttpError(
        409,
        'OVERDUE_ADMIN_APPROVAL_REQUIRED',
        overdueRequiredMessage,
        contextDetails
      );
    }
  }

  const overrideAuth = asPlainObject(body?.admin_override_auth);
  if (!overrideAuth) {
    throw new FlexibleCreditHttpError(
      409,
      'OVERDUE_ADMIN_APPROVAL_REQUIRED',
      overdueRequiredMessage,
      contextDetails
    );
  }

  // Tabel `users` hanya memiliki kolom `email` & `full_name`; alias `identifier`/`username` dipetakan ke `email`.
  const email = pickNonEmptyText(
    overrideAuth.email,
    overrideAuth.identifier,
    overrideAuth.username
  );
  const password = typeof overrideAuth.password === 'string' ? overrideAuth.password : '';
  const reason = pickNonEmptyText(overrideAuth.reason);

  if (!email || !password || !reason) {
    throw new FlexibleCreditHttpError(
      409,
      'OVERDUE_ADMIN_APPROVAL_REQUIRED',
      overdueRequiredMessage,
      contextDetails
    );
  }

  const adminRow = await db
    .prepare(
      `SELECT id, email, full_name, password_hash, role, is_active
       FROM users
       WHERE LOWER(email) = LOWER(?)
         AND is_active = 1
       LIMIT 1`
    )
    .bind(email)
    .first<AdminOverrideUserRow>();

  if (!adminRow || adminRow.role !== 'admin') {
    throw new FlexibleCreditHttpError(
      403,
      'INVALID_ADMIN_OVERRIDE_CREDENTIALS',
      'Kredensial Admin tidak valid atau akun bukan Admin aktif.'
    );
  }

  const passwordValid = await verifyPassword(password, adminRow.password_hash);
  if (!passwordValid) {
    throw new FlexibleCreditHttpError(
      403,
      'INVALID_ADMIN_OVERRIDE_CREDENTIALS',
      'Kredensial Admin tidak valid atau akun bukan Admin aktif.'
    );
  }

  return {
    approvedBy: adminRow.full_name?.trim() || adminRow.email,
    adminId: adminRow.id,
    reason,
  };
}

/**
 * Membangun statement INSERT 1 baris `cash_flow` unit untuk peristiwa pencairan/penambahan/angsuran satuan.
 */
export function buildInsertUnitFlexibleCreditCashFlowStmt(
  db: D1Database,
  params: InsertUnitFlexibleCreditCashFlowParams
): D1PreparedStatement {
  const amount = toIntRupiah(params.amount, 0);
  if (amount <= 0) {
    throw new Error('Nominal cash_flow piutang bergulir harus > 0.');
  }
  const referenceId = String(params.referenceId || '').trim();
  if (!referenceId) {
    throw new Error('referenceId cash_flow piutang bergulir wajib diisi.');
  }
  const txDate =
    typeof params.transactionDate === 'string' &&
    /^\d{4}-\d{2}-\d{2}/.test(params.transactionDate.trim())
      ? params.transactionDate.trim().slice(0, 10)
      : getTodayJakartaIso();
  const cashFlowId = params.id?.trim() || crypto.randomUUID();
  const nowIso = params.nowIso || new Date().toISOString();

  return db
    .prepare(
      `INSERT INTO cash_flow (
         id, direction, amount, category, reference_id, description,
         transaction_date, created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      cashFlowId,
      params.direction,
      amount,
      params.category,
      referenceId,
      params.description,
      txDate,
      params.createdBy ?? null,
      nowIso
    );
}

/**
 * Menyiapkan statement `cash_flow` konsolidasi untuk impor batch (DANA_TALANGAN / angsuran massal).
 */
export async function prepareUpsertFlexibleCreditBatchCashFlowStmt(
  db: D1Database,
  params: UpsertFlexibleCreditBatchCashFlowParams
): Promise<UpsertConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }> {
  const category =
    params.category?.trim() ||
    resolveFlexibleCreditCashFlowCategory(params.creditType, params.direction);

  const hasValidPeriod =
    typeof params.periodYear === 'number' &&
    Number.isFinite(params.periodYear) &&
    typeof params.periodMonth === 'number' &&
    Number.isFinite(params.periodMonth) &&
    params.periodMonth >= 1 &&
    params.periodMonth <= 12;

  const effectiveDate = hasValidPeriod
    ? getEffectivePeriodDateIso(params.periodYear!, params.periodMonth!)
    : params.transactionDate ?? getTodayJakartaIso();

  if (!category) {
    return {
      action: 'skipped',
      cashFlowId: null,
      amount: 0,
      transactionDate: effectiveDate,
      stmt: null,
    };
  }

  return prepareUpsertConsolidatedCashFlowStmt(db, {
    referenceId: params.referenceId,
    direction: params.direction,
    amount: toIntRupiah(params.amount, 0),
    category,
    description: params.description,
    periodYear: hasValidPeriod ? params.periodYear : null,
    periodMonth: hasValidPeriod ? params.periodMonth : null,
    transactionDate: effectiveDate,
    createdBy: params.createdBy ?? null,
    nowIso: params.nowIso,
    mergeDescription: params.mergeDescription,
  });
}

/**
 * Menyiapkan statement reversal `cash_flow` (direction='in') saat pembatalan angsuran Mesin 3.
 * Mencoba pencocokan ke `cancelledInstallment.ref` terlebih dahulu; bila tidak ditemukan, fallback ke `creditId`.
 */
export async function prepareReverseFlexibleCreditInstallmentCashFlowStmt(
  db: D1Database,
  creditId: string,
  cancelledInstallment: Pick<FlexibleCreditInstallmentEntry, 'amount' | 'ref'>,
  options?: {
    mergeDescription?: (existingDescription: string | null, remainingAmount: number) => string;
  }
): Promise<DecrementConsolidatedCashFlowResult & { stmt: D1PreparedStatement | null }> {
  const reverseAmount = Math.max(0, toIntRupiah(cancelledInstallment.amount, 0));
  if (reverseAmount <= 0) {
    return {
      action: 'noop',
      cashFlowId: null,
      remainingAmount: 0,
      stmt: null,
    };
  }

  const installmentRef =
    typeof cancelledInstallment.ref === 'string' ? cancelledInstallment.ref.trim() : '';
  if (installmentRef) {
    const byRef = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(db, {
      referenceId: installmentRef,
      direction: 'in',
      reverseAmount,
      mergeDescription: options?.mergeDescription,
    });
    if (byRef.action !== 'not_found') {
      return byRef;
    }
  }

  const cleanCreditId = String(creditId || '').trim();
  if (cleanCreditId && cleanCreditId !== installmentRef) {
    return prepareDecrementOrDeleteConsolidatedCashFlowStmt(db, {
      referenceId: cleanCreditId,
      direction: 'in',
      reverseAmount,
      mergeDescription: options?.mergeDescription,
    });
  }

  return {
    action: 'not_found',
    cashFlowId: null,
    remainingAmount: 0,
    stmt: null,
  };
}

function isEngineState(
  input: FlexibleCreditD1Row | FlexibleCreditEngineState
): input is FlexibleCreditEngineState {
  return 'additions' in input && Array.isArray(input.additions);
}

/**
 * Menghasilkan snapshot JSON terstruktur lengkap untuk respons API `/api/flexible-credits/*`
 * maupun payload POS checkout (`flexible_credit`).
 */
export function serializeFlexibleCreditResponse(
  rowOrState: FlexibleCreditD1Row | FlexibleCreditEngineState,
  memberMeta?: FlexibleCreditMemberMeta
): SerializedFlexibleCreditResponse {
  const state = isEngineState(rowOrState)
    ? rowOrState
    : hydrateFlexibleCreditFromRow(rowOrState);

  const rawRow = isEngineState(rowOrState) ? null : rowOrState;
  const referenceDate =
    memberMeta?.asOfDate && /^\d{4}-\d{2}-\d{2}/.test(memberMeta.asOfDate.trim())
      ? memberMeta.asOfDate.trim().slice(0, 10)
      : getTodayJakartaIso();

  return {
    id: state.id,
    member_id: state.member_id,
    credit_type: state.credit_type,
    opened_date: state.opened_date,
    last_addition_date: state.last_addition_date,
    due_date: state.due_date,
    total_principal_accumulated: state.total_principal_accumulated,
    total_paid: state.total_paid,
    remaining_balance: state.remaining_balance,
    addition_count: state.addition_count,
    installment_count: state.installment_count,
    status: state.status,
    closed_at: state.closed_at,
    additions: state.additions,
    installments: state.installments,
    monthly_summary: state.monthly_summary,
    yearly_summary: state.yearly_summary,
    is_overdue: isFlexibleCreditOverdue(state, referenceDate),
    member_nrp: memberMeta?.member_nrp ?? rawRow?.member_nrp ?? null,
    member_nama: memberMeta?.member_nama ?? rawRow?.member_nama ?? null,
    member_satker: memberMeta?.member_satker ?? rawRow?.member_satker ?? null,
    member_tanggal_lahir:
      memberMeta?.member_tanggal_lahir ?? rawRow?.member_tanggal_lahir ?? null,
    updated_at: memberMeta?.updated_at ?? rawRow?.updated_at ?? null,
  };
}

export { executeChunkedBatch };
