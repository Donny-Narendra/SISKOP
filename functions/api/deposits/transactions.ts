import {
  applyDepositIn,
  applyDepositWithdrawal,
  cancelDepositPayment,
  createDepositEngineState,
  inferDepositUsageMode,
  parseDepositSummaryJson,
  parseDepositYearlySummaryJson,
  rebuildDepositSummaries,
  type DepositEngineState,
} from '../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import {
  buildSavingsMetricDeltaUpdate,
  classifyDepositMetricBucket,
  computeSavingsMetricDelta,
  getCurrentPeriodWib,
  hasNonZeroSavingsDelta,
  type SavingsMetricDeltaInput,
} from '../../lib/dashboardMetrics';
import {
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
  buildWithdrawalBlockedMessage,
  hydrateDepositEngineState,
  prepareDecrementOrDeleteConsolidatedCashFlowStmt,
  prepareUpsertConsolidatedCashFlowStmt,
} from '../../lib/depositEngineD1';
import {
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface AccountLookupRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  md_deposit_type_code: string | null;
  balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string | null;
  is_terminated: number;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  deposit_type_code: string;
  deposit_type_name: string;
  dt_usage_mode: string | null;
  member_nrp: string;
  member_nama: string;
  member_status?: string | null;
  member_membership_status?: string | null;
}

interface DepositTypeLookupRow {
  id: string;
  code: string;
  name: string;
  usage_mode: string | null;
}

interface MemberLookupRow {
  id: string;
  nrp: string;
  nama: string;
  status?: string | null;
  membership_status?: string | null;
}

interface DepositEntryInput {
  member_deposit_id?: unknown;
  member_id?: unknown;
  deposit_type_id?: unknown;
  deposit_type_code?: unknown;
  amount?: unknown;
  transaction_type?: unknown;
  period_year?: unknown;
  period_month?: unknown;
  for_year?: unknown;
  for_month?: unknown;
  transaction_date?: unknown;
  payment_method?: unknown;
  reference_no?: unknown;
  reference_id?: unknown;
  batch_ref?: unknown;
  batchRef?: unknown;
  description?: unknown;
  notes?: unknown;
  category?: unknown;
  record_cash_flow?: unknown;
  replace_period?: unknown;
  cash_flow_description?: unknown;
  created_at?: unknown;
}

interface AccountStateBundle {
  accountId: string;
  memberId: string;
  depositTypeId: string;
  depositTypeCode: string;
  depositTypeName: string;
  memberNrp: string;
  memberNama: string;
  isNew: boolean;
  isMetricActive: boolean;
  initialBalance: number;
  initialWajibPaidInPeriod: boolean;
  state: DepositEngineState;
}

const ACCOUNT_SELECT_SQL = `SELECT
  md.id,
  md.member_id,
  md.deposit_type_id,
  md.deposit_type_code AS md_deposit_type_code,
  md.balance,
  md.total_in_all_time,
  md.total_out_all_time,
  md.last_paid_period,
  md.custom_monthly_rate,
  md.status,
  md.is_terminated,
  md.monthly_summary_json,
  md.yearly_summary_json,
  dt.code AS deposit_type_code,
  dt.name AS deposit_type_name,
  dt.usage_mode AS dt_usage_mode,
  a.nrp AS member_nrp,
  a.nama AS member_nama,
  a.status AS member_status,
  a.membership_status AS member_membership_status
FROM member_deposits md
JOIN deposit_types dt ON dt.id = md.deposit_type_id
JOIN anggota a ON a.id = md.member_id`;

function isDepositAccountMetricActive(params: {
  accountStatus?: string | null;
  isTerminated?: number | null;
  memberStatus?: string | null;
  memberMembershipStatus?: string | null;
}): boolean {
  const accStatus = String(params.accountStatus ?? 'ACTIVE').trim().toUpperCase();
  const isTerm = Number(params.isTerminated ?? 0) === 1;
  const memStatus = String(params.memberStatus ?? 'aktif').trim().toLowerCase();
  const memShip = String(params.memberMembershipStatus ?? 'ACTIVE').trim().toUpperCase();
  return accStatus === 'ACTIVE' && !isTerm && memStatus === 'aktif' && memShip === 'ACTIVE';
}

function isWajibPaidInPeriodFromState(state: DepositEngineState, periodWib: string): boolean {
  const periodBucket = state.monthly_summary[periodWib];
  if (Boolean(periodBucket?.paid) || toIntRupiah(periodBucket?.in, 0) > 0) {
    return true;
  }
  return String(state.last_paid_period || '').trim() === periodWib;
}

function accumulateSavingsDelta(
  target: Required<Pick<SavingsMetricDeltaInput, 'pokokDelta' | 'wajibDelta' | 'belanjaDelta' | 'lebaranDelta' | 'wajibPaidDelta' | 'wajibUnpaidDelta'>>,
  delta: SavingsMetricDeltaInput
): void {
  target.pokokDelta += delta.pokokDelta ?? 0;
  target.wajibDelta += delta.wajibDelta ?? 0;
  target.belanjaDelta += delta.belanjaDelta ?? 0;
  target.lebaranDelta += delta.lebaranDelta ?? 0;
  target.wajibPaidDelta += delta.wajibPaidDelta ?? 0;
  target.wajibUnpaidDelta += delta.wajibUnpaidDelta ?? 0;
}

function isOpeningOrProtectedDescription(description?: string | null): boolean {
  const desc = String(description || '').toLowerCase();
  return (
    desc.includes('saldo awal') ||
    desc.includes('cut-off') ||
    desc.includes('cutoff') ||
    desc.includes('migra') ||
    desc.includes('historical') ||
    desc.includes('one-time') ||
    desc.includes('belum teralokasi')
  );
}

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
}

function resolveTransactionDate(
  explicitDate: unknown,
  periodYear: number | null,
  periodMonth: number | null
): string {
  if (
    periodYear !== null &&
    periodMonth !== null &&
    periodMonth >= 1 &&
    periodMonth <= 12
  ) {
    return getEffectivePeriodDateIso(periodYear, periodMonth);
  }
  if (typeof explicitDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(explicitDate.trim())) {
    return explicitDate.trim().slice(0, 10);
  }
  return getTodayJakartaIso();
}

function resolvePeriodKey(
  periodYear: number | null,
  periodMonth: number | null,
  transactionDate: string
): string {
  if (
    periodYear !== null &&
    periodMonth !== null &&
    periodYear >= 1900 &&
    periodYear <= 2100 &&
    periodMonth >= 1 &&
    periodMonth <= 12
  ) {
    return `${periodYear}-${String(periodMonth).padStart(2, '0')}`;
  }
  const candidate = transactionDate.slice(0, 7);
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(candidate)) {
    return candidate;
  }
  return getTodayJakartaIso().slice(0, 7);
}

function resolveCanonicalCodeAliases(codeOrName: string): string[] {
  const upper = codeOrName.trim().toUpperCase();
  if (upper === 'POKOK' || upper === 'SP') return ['POKOK', 'SP'];
  if (upper === 'WAJIB' || upper === 'SW') return ['WAJIB', 'SW'];
  if (upper === 'BELANJA' || upper === 'SB') return ['BELANJA', 'SB'];
  if (upper === 'LEBARAN' || upper === 'SL' || upper === 'SHR') {
    return ['LEBARAN', 'SL', 'SHR'];
  }
  return upper ? [upper] : [];
}

function findDepositTypeByHints(
  types: DepositTypeLookupRow[],
  idHint: string,
  codeHint: string
): DepositTypeLookupRow | undefined {
  if (idHint) {
    const byId = types.find((t) => t.id === idHint);
    if (byId) return byId;
  }
  if (!codeHint) return undefined;
  const aliases = resolveCanonicalCodeAliases(codeHint);
  for (const alias of aliases) {
    const byCode = types.find((t) => t.code.trim().toUpperCase() === alias);
    if (byCode) return byCode;
  }
  const keyword = aliases[0]?.toLowerCase() || '';
  if (!keyword) return undefined;
  return types.find((t) => {
    const name = t.name.toLowerCase();
    if (keyword === 'lebaran') return name.includes('lebaran') || name.includes('hari raya');
    return name.includes(keyword);
  });
}

function buildAccountBundleFromRow(row: AccountLookupRow, currentPeriodWib: string): AccountStateBundle {
  const state = hydrateDepositEngineState(row);
  return {
    accountId: row.id,
    memberId: row.member_id,
    depositTypeId: row.deposit_type_id,
    depositTypeCode: row.deposit_type_code,
    depositTypeName: row.deposit_type_name,
    memberNrp: row.member_nrp,
    memberNama: row.member_nama,
    isNew: false,
    isMetricActive: isDepositAccountMetricActive({
      accountStatus: row.status,
      isTerminated: row.is_terminated,
      memberStatus: row.member_status,
      memberMembershipStatus: row.member_membership_status,
    }),
    initialBalance: state.balance,
    initialWajibPaidInPeriod: isWajibPaidInPeriodFromState(state, currentPeriodWib),
    state,
  };
}

function formatUpdatedAccountResponse(state: DepositEngineState, depositTypeId: string, updatedAt: string) {
  return {
    id: state.id,
    member_id: state.member_id,
    deposit_type_id: depositTypeId,
    deposit_type_code: state.deposit_type_code,
    usage_mode: state.usage_mode,
    balance: state.balance,
    total_in_all_time: state.total_in_all_time,
    total_out_all_time: state.total_out_all_time,
    last_paid_period: state.last_paid_period,
    status: state.status,
    updated_at: updatedAt,
  };
}

async function fetchUpdatedDepositsAndSyncVersion(
  db: D1Database,
  accountIds: string[]
): Promise<{ updated_deposits?: Record<string, unknown>[]; sync_version?: number }> {
  const uniqueIds = Array.from(new Set(accountIds.filter(Boolean)));
  if (uniqueIds.length === 0 || uniqueIds.length > 10) {
    return {};
  }

  try {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const [accRes, verRow] = await Promise.all([
      db
        .prepare(
          `SELECT
             md.id,
             md.member_id,
             md.deposit_type_id,
             md.deposit_type_code AS md_deposit_type_code,
             md.balance,
             md.total_in_all_time,
             md.total_out_all_time,
             md.last_paid_period,
             md.custom_monthly_rate,
             md.status,
             md.monthly_summary_json,
             md.yearly_summary_json,
             md.is_terminated,
             md.created_at,
             md.updated_at,
             dt.code AS deposit_type_code,
             dt.name AS deposit_type_name,
             dt.frequency_type,
             dt.default_amount,
             dt.can_be_withdrawn,
             dt.usage_mode,
             a.nrp AS member_nrp,
             a.nama AS member_nama,
             a.satker AS member_satker,
             a.membership_status AS member_status
           FROM member_deposits md
           JOIN deposit_types dt ON dt.id = md.deposit_type_id
           JOIN anggota a ON a.id = md.member_id
           WHERE md.id IN (${placeholders})`
        )
        .bind(...uniqueIds)
        .all<Record<string, unknown>>(),
      db
        .prepare("SELECT version FROM sync_versions WHERE table_name = 'member_deposits' LIMIT 1")
        .first<{ version?: number | null }>(),
    ]);

    const updatedDeposits = (accRes.results ?? []).map((row) => {
      const resolvedTypeCode = String(row.md_deposit_type_code || row.deposit_type_code || '')
        .trim()
        .toUpperCase();
      const resolvedUsageMode = inferDepositUsageMode(
        resolvedTypeCode,
        typeof row.usage_mode === 'string' ? row.usage_mode : null
      );
      const rawMonthlyJson =
        typeof row.monthly_summary_json === 'string' && row.monthly_summary_json.trim()
          ? row.monthly_summary_json
          : '{}';
      const rawYearlyJson =
        typeof row.yearly_summary_json === 'string' && row.yearly_summary_json.trim()
          ? row.yearly_summary_json
          : '{}';
      const isClosed =
        Number(row.is_terminated) === 1 ||
        String(row.status ?? '').trim().toUpperCase() === 'CLOSED';

      return {
        id: row.id,
        member_id: row.member_id,
        deposit_type_id: row.deposit_type_id,
        deposit_type_code: resolvedTypeCode,
        usage_mode: resolvedUsageMode,
        balance: toIntRupiah(row.balance, 0),
        total_in_all_time: toIntRupiah(row.total_in_all_time, 0),
        total_out_all_time: toIntRupiah(row.total_out_all_time, 0),
        last_paid_period: row.last_paid_period ?? null,
        custom_monthly_rate:
          row.custom_monthly_rate === null || row.custom_monthly_rate === undefined
            ? null
            : toIntRupiah(row.custom_monthly_rate, 0),
        status: isClosed ? 'CLOSED' : 'ACTIVE',
        monthly_summary_json: rawMonthlyJson,
        yearly_summary_json: rawYearlyJson,
        monthly_summary: parseDepositSummaryJson(row.monthly_summary_json),
        yearly_summary: parseDepositYearlySummaryJson(row.yearly_summary_json),
        is_terminated: Number(row.is_terminated) === 1,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deposit_types: {
          id: row.deposit_type_id,
          code: row.deposit_type_code,
          name: row.deposit_type_name,
          frequency_type: row.frequency_type,
          default_amount: Number(row.default_amount ?? 0),
          can_be_withdrawn: Number(row.can_be_withdrawn) === 1,
          usage_mode: resolvedUsageMode,
        },
        anggota: {
          id: row.member_id,
          nrp: row.member_nrp,
          nama: row.member_nama,
          satker: row.member_satker,
          membership_status: row.member_status,
        },
      };
    });

    const parsedVersion = Number(verRow?.version);
    const syncVersion =
      Number.isFinite(parsedVersion) && parsedVersion > 0 ? parsedVersion : undefined;

    return {
      ...(updatedDeposits.length > 0 ? { updated_deposits: updatedDeposits } : {}),
      ...(syncVersion !== undefined ? { sync_version: syncVersion } : {}),
    };
  } catch {
    return {};
  }
}

async function resolveSingleAccountForWithdrawal(
  db: D1Database,
  item: DepositEntryInput
): Promise<{ account: AccountLookupRow | null; error?: string }> {
  const memberDepositId =
    typeof item.member_deposit_id === 'string' ? item.member_deposit_id.trim() : '';

  if (memberDepositId) {
    const existing = await db
      .prepare(`${ACCOUNT_SELECT_SQL} WHERE md.id = ? LIMIT 1`)
      .bind(memberDepositId)
      .first<AccountLookupRow>();
    if (!existing) {
      return { account: null, error: 'Rekening simpanan tidak ditemukan.' };
    }
    return { account: existing };
  }

  const memberId = typeof item.member_id === 'string' ? item.member_id.trim() : '';
  let depositTypeId = typeof item.deposit_type_id === 'string' ? item.deposit_type_id.trim() : '';
  const depositTypeCode =
    typeof item.deposit_type_code === 'string' ? item.deposit_type_code.trim().toUpperCase() : '';

  if (!memberId) {
    return { account: null, error: 'member_deposit_id atau member_id wajib diisi.' };
  }

  if (!depositTypeId && depositTypeCode) {
    const typesRes = await db
      .prepare('SELECT id, code, name, usage_mode FROM deposit_types')
      .all<DepositTypeLookupRow>();
    const dtRow = findDepositTypeByHints(typesRes.results ?? [], '', depositTypeCode);
    if (dtRow) {
      depositTypeId = dtRow.id;
    }
  }

  if (!depositTypeId) {
    return { account: null, error: 'deposit_type_id atau deposit_type_code wajib diisi.' };
  }

  const existing = await db
    .prepare(`${ACCOUNT_SELECT_SQL} WHERE md.member_id = ? AND md.deposit_type_id = ? LIMIT 1`)
    .bind(memberId, depositTypeId)
    .first<AccountLookupRow>();

  if (!existing) {
    return { account: null, error: 'Rekening simpanan tidak ditemukan.' };
  }

  return { account: existing };
}

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawTxType =
    typeof body.transaction_type === 'string'
      ? body.transaction_type.trim().toLowerCase()
      : 'deposit';
  const nowIso = new Date().toISOString();

  // ==========================================================================
  // WITHDRAWAL (ENGINE 2 + USAGE_MODE BLOCK + ATOMIC BALANCE GUARD)
  // ==========================================================================
  if (rawTxType === 'withdrawal') {
    const amount = toIntRupiah(body.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal penarikan harus lebih besar dari 0.' }, 400);
    }

    const resolved = await resolveSingleAccountForWithdrawal(env.DB, body as DepositEntryInput);
    if (resolved.error || !resolved.account) {
      return jsonResponse(
        { error: resolved.error || 'Rekening simpanan tidak ditemukan.' },
        404
      );
    }

    const account = resolved.account;
    const state = hydrateDepositEngineState(account);

    if (state.usage_mode === 'KHUSUS_BELANJA_POS' || state.usage_mode === 'TIDAK_DITARIK') {
      return jsonResponse(
        {
          error: buildWithdrawalBlockedMessage(state.usage_mode, account.deposit_type_name),
        },
        400
      );
    }

    const periodYear = parseOptionalInt(body.period_year ?? body.for_year);
    const periodMonth = parseOptionalInt(body.period_month ?? body.for_month);
    const transactionDate = resolveTransactionDate(body.transaction_date, periodYear, periodMonth);
    const periodKey = resolvePeriodKey(periodYear, periodMonth, transactionDate);
    const paymentMethod =
      typeof body.payment_method === 'string' && body.payment_method.trim()
        ? body.payment_method.trim()
        : 'tunai';
    const referenceNo =
      typeof body.reference_no === 'string' && body.reference_no.trim()
        ? body.reference_no.trim()
        : null;
    const txId = crypto.randomUUID();
    const withdrawalRef = referenceNo || txId;
    const description =
      typeof body.description === 'string' && body.description.trim()
        ? body.description.trim()
        : `Penarikan ${account.deposit_type_name} - ${account.member_nama}`;
    const cashFlowCategory =
      typeof body.category === 'string' && body.category.trim()
        ? body.category.trim()
        : 'PENARIKAN_SIMPANAN';

    let nextState: DepositEngineState;
    try {
      nextState = applyDepositWithdrawal(state, amount, periodKey, withdrawalRef);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Penarikan simpanan tidak dapat diproses.';
      if (amount > state.balance) {
        return jsonResponse(
          {
            error: `Saldo tidak mencukupi. Saldo tersedia: Rp ${Number(state.balance ?? 0).toLocaleString('id-ID')}.`,
          },
          400
        );
      }
      return jsonResponse({ error: msg }, 400);
    }

    const monthlySummaryJson = JSON.stringify(nextState.monthly_summary);
    const yearlySummaryJson = JSON.stringify(nextState.yearly_summary);

    // Atomic optimistic balance guard: prevents negative balance under concurrency
    const guardRes = await env.DB.prepare(
      `UPDATE member_deposits
       SET balance = balance - ?,
           total_out_all_time = ?,
           monthly_summary_json = ?,
           yearly_summary_json = ?,
           updated_at = ?
       WHERE id = ? AND balance >= ?`
    )
      .bind(
        amount,
        nextState.total_out_all_time,
        monthlySummaryJson,
        yearlySummaryJson,
        nowIso,
        account.id,
        amount
      )
      .run();

    if (Number(guardRes.meta?.changes ?? 0) === 0) {
      return jsonResponse(
        {
          error: `Saldo tidak mencukupi. Saldo tersedia: Rp ${Number(account.balance ?? 0).toLocaleString('id-ID')}.`,
        },
        400
      );
    }

    const cashFlowId = crypto.randomUUID();
    const withdrawalBatch: D1PreparedStatement[] = [
      env.DB.prepare(
        `INSERT INTO cash_flow (
           id, direction, amount, category, reference_id, description,
           transaction_date, created_by, created_at
         ) VALUES (?, 'out', ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        cashFlowId,
        amount,
        cashFlowCategory,
        withdrawalRef,
        description,
        transactionDate,
        data.user.id,
        nowIso
      ),
    ];
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, transactionDate, nowIso);
    if (dirtyStmt) {
      withdrawalBatch.push(dirtyStmt);
    }
    withdrawalBatch.push(buildBumpMemberDepositsSyncStmt(env.DB));

    const withdrawalPeriodWib = getCurrentPeriodWib();
    const withdrawalMetricDelta = computeSavingsMetricDelta({
      bucket: classifyDepositMetricBucket(
        account.md_deposit_type_code,
        account.deposit_type_code,
        account.deposit_type_name
      ),
      prevBalance: state.balance,
      nextBalance: nextState.balance,
      prevWajibPaidInPeriod: isWajibPaidInPeriodFromState(state, withdrawalPeriodWib),
      nextWajibPaidInPeriod: isWajibPaidInPeriodFromState(nextState, withdrawalPeriodWib),
      isMemberActive: isDepositAccountMetricActive({
        accountStatus: account.status,
        isTerminated: account.is_terminated,
        memberStatus: account.member_status,
        memberMembershipStatus: account.member_membership_status,
      }),
      periodWib: withdrawalPeriodWib,
      nowIso,
    });
    if (hasNonZeroSavingsDelta(withdrawalMetricDelta)) {
      withdrawalBatch.push(buildSavingsMetricDeltaUpdate(env.DB, withdrawalMetricDelta));
    }

    await executeChunkedBatch(env.DB, withdrawalBatch, 40);

    const withdrawalPatchMeta = await fetchUpdatedDepositsAndSyncVersion(env.DB, [account.id]);

    return jsonResponse(
      {
        success: true,
        transaction: {
          id: txId,
          member_deposit_id: account.id,
          amount,
          transaction_type: 'withdrawal',
          period_year: periodYear,
          period_month: periodMonth,
          transaction_date: transactionDate,
          payment_method: paymentMethod,
          reference_no: referenceNo,
          description,
        },
        account: formatUpdatedAccountResponse(nextState, account.deposit_type_id, nowIso),
        ...withdrawalPatchMeta,
      },
      200
    );
  }

  // ==========================================================================
  // DEPOSIT (ENGINE 2: SINGLE OR MULTI-PERIOD ATOMIC BATCH, 0 deposit_transactions)
  // ==========================================================================
  const rawEntries: DepositEntryInput[] = Array.isArray(body.items)
    ? (body.items as DepositEntryInput[])
    : Array.isArray(body.periods)
      ? (body.periods as DepositEntryInput[]).map((p) => ({
          ...body,
          ...p,
        }))
      : [body as DepositEntryInput];

  if (rawEntries.length === 0) {
    return jsonResponse({ error: 'Tidak ada entri setoran yang dikirim.' }, 400);
  }

  // Validate nominal upfront before DB reads/writes
  for (const entry of rawEntries) {
    const amount = toIntRupiah(entry.amount, 0);
    if (amount <= 0) {
      return jsonResponse({ error: 'Nominal setoran harus lebih besar dari 0.' }, 400);
    }
  }

  // Prefetch accounts, members, and deposit_types in bulk (Zero N+1 loops)
  const requestedAccountIds = Array.from(
    new Set(
      rawEntries
        .map((e) => (typeof e.member_deposit_id === 'string' ? e.member_deposit_id.trim() : ''))
        .filter(Boolean)
    )
  );
  const requestedMemberIds = Array.from(
    new Set(
      rawEntries
        .map((e) => (typeof e.member_id === 'string' ? e.member_id.trim() : ''))
        .filter(Boolean)
    )
  );

  const bundlesById = new Map<string, AccountStateBundle>();
  const accountIdByPair = new Map<string, string>();
  const memberById = new Map<string, MemberLookupRow>();
  let depositTypesList: DepositTypeLookupRow[] = [];

  for (let i = 0; i < requestedAccountIds.length; i += 80) {
    const slice = requestedAccountIds.slice(i, i + 80);
    const placeholders = slice.map(() => '?').join(', ');
    const currentPeriodWib = getCurrentPeriodWib();
    const res = await env.DB.prepare(`${ACCOUNT_SELECT_SQL} WHERE md.id IN (${placeholders})`)
      .bind(...slice)
      .all<AccountLookupRow>();
    for (const row of res.results ?? []) {
      const bundle = buildAccountBundleFromRow(row, currentPeriodWib);
      bundlesById.set(bundle.accountId, bundle);
      accountIdByPair.set(`${bundle.memberId}:${bundle.depositTypeId}`, bundle.accountId);
    }
  }

  const depositCurrentPeriodWib = getCurrentPeriodWib();
  if (requestedMemberIds.length > 0) {
    const typesRes = await env.DB.prepare(
      'SELECT id, code, name, usage_mode FROM deposit_types'
    ).all<DepositTypeLookupRow>();
    depositTypesList = typesRes.results ?? [];

    for (let i = 0; i < requestedMemberIds.length; i += 80) {
      const slice = requestedMemberIds.slice(i, i + 80);
      const placeholders = slice.map(() => '?').join(', ');
      const [mRes, existingRes] = await Promise.all([
        env.DB.prepare(
          `SELECT id, nrp, nama, status, membership_status FROM anggota WHERE id IN (${placeholders})`
        )
          .bind(...slice)
          .all<MemberLookupRow>(),
        env.DB.prepare(`${ACCOUNT_SELECT_SQL} WHERE md.member_id IN (${placeholders})`)
          .bind(...slice)
          .all<AccountLookupRow>(),
      ]);

      for (const m of mRes.results ?? []) {
        memberById.set(m.id, m);
      }
      for (const row of existingRes.results ?? []) {
        if (!bundlesById.has(row.id)) {
          const bundle = buildAccountBundleFromRow(row, depositCurrentPeriodWib);
          bundlesById.set(bundle.accountId, bundle);
          accountIdByPair.set(`${bundle.memberId}:${bundle.depositTypeId}`, bundle.accountId);
        }
      }
    }
  }

  const topLevelBatchRef =
    typeof body.batch_ref === 'string' && body.batch_ref.trim()
      ? body.batch_ref.trim()
      : typeof body.batchRef === 'string' && body.batchRef.trim()
        ? body.batchRef.trim()
        : '';
  const topLevelRefNo =
    typeof body.reference_no === 'string' && body.reference_no.trim()
      ? body.reference_no.trim()
      : '';
  const topLevelCashFlowDesc =
    typeof body.cash_flow_description === 'string' && body.cash_flow_description.trim()
      ? body.cash_flow_description.trim()
      : '';
  const topLevelReplacePeriod = body.replace_period === true;
  const topLevelRecordCashFlow = body.record_cash_flow !== false;
  const syntheticBatchRef = `BATCH-DEP-${crypto.randomUUID().slice(0, 8)}`;

  interface PlannedDepositEntry {
    txId: string;
    bundle: AccountStateBundle;
    amount: number;
    periodYear: number | null;
    periodMonth: number | null;
    periodKey: string;
    transactionDate: string;
    paymentMethod: string;
    referenceNo: string | null;
    baseCashFlowRef: string;
    description: string;
    notes: string | null;
    cashFlowCategory: string;
    cashFlowDescription: string;
    entryCreatedAt: string;
    shouldReplacePeriod: boolean;
    shouldRecordCashFlow: boolean;
  }

  const createAccountStmts: D1PreparedStatement[] = [];
  const createdPairKeys = new Set<string>();
  const plannedEntries: PlannedDepositEntry[] = [];
  let minAffectedDate: string | null = null;

  for (const entry of rawEntries) {
    const amount = toIntRupiah(entry.amount, 0);
    const explicitAccountId =
      typeof entry.member_deposit_id === 'string' ? entry.member_deposit_id.trim() : '';

    let bundle: AccountStateBundle | undefined;

    if (explicitAccountId) {
      bundle = bundlesById.get(explicitAccountId);
      if (!bundle) {
        return jsonResponse({ error: 'Rekening simpanan tidak ditemukan.' }, 400);
      }
    } else {
      const memberId = typeof entry.member_id === 'string' ? entry.member_id.trim() : '';
      const dtId = typeof entry.deposit_type_id === 'string' ? entry.deposit_type_id.trim() : '';
      const dtCode =
        typeof entry.deposit_type_code === 'string'
          ? entry.deposit_type_code.trim().toUpperCase()
          : '';

      if (!memberId) {
        return jsonResponse({ error: 'member_deposit_id atau member_id wajib diisi.' }, 400);
      }
      if (!dtId && !dtCode) {
        return jsonResponse(
          { error: 'deposit_type_id atau deposit_type_code wajib diisi.' },
          400
        );
      }

      const member = memberById.get(memberId);
      if (!member) {
        return jsonResponse({ error: 'Anggota tidak ditemukan.' }, 400);
      }

      const depositType = findDepositTypeByHints(depositTypesList, dtId, dtCode);
      if (!depositType) {
        return jsonResponse({ error: 'Jenis simpanan tidak ditemukan.' }, 400);
      }

      const pairKey = `${member.id}:${depositType.id}`;
      const existingAccId = accountIdByPair.get(pairKey);
      if (existingAccId) {
        bundle = bundlesById.get(existingAccId);
      }

      if (!bundle) {
        const newAccountId = crypto.randomUUID();
        const typeCode = depositType.code.trim().toUpperCase();
        const usageMode = inferDepositUsageMode(typeCode, depositType.usage_mode);
        bundle = {
          accountId: newAccountId,
          memberId: member.id,
          depositTypeId: depositType.id,
          depositTypeCode: depositType.code,
          depositTypeName: depositType.name,
          memberNrp: member.nrp,
          memberNama: member.nama,
          isNew: true,
          isMetricActive: isDepositAccountMetricActive({
            accountStatus: 'ACTIVE',
            isTerminated: 0,
            memberStatus: member.status,
            memberMembershipStatus: member.membership_status,
          }),
          initialBalance: 0,
          initialWajibPaidInPeriod: false,
          state: createDepositEngineState({
            id: newAccountId,
            member_id: member.id,
            deposit_type_code: typeCode,
            usage_mode: usageMode,
          }),
        };
        bundlesById.set(newAccountId, bundle);
        accountIdByPair.set(pairKey, newAccountId);

        if (!createdPairKeys.has(pairKey)) {
          createdPairKeys.add(pairKey);
          createAccountStmts.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO member_deposits (
                 id, member_id, deposit_type_id, deposit_type_code, balance,
                 total_in_all_time, total_out_all_time, last_paid_period, custom_monthly_rate,
                 status, monthly_summary_json, yearly_summary_json, is_terminated,
                 created_at, updated_at
               ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, NULL, 'ACTIVE', '{}', '{}', 0, ?, ?)`
            ).bind(newAccountId, member.id, depositType.id, typeCode, nowIso, nowIso)
          );
        }
      }
    }

    const periodYear = parseOptionalInt(entry.period_year ?? entry.for_year);
    const periodMonth = parseOptionalInt(entry.period_month ?? entry.for_month);
    const transactionDate = resolveTransactionDate(
      entry.transaction_date,
      periodYear,
      periodMonth
    );
    const periodKey = resolvePeriodKey(periodYear, periodMonth, transactionDate);

    minAffectedDate = pickEarliestDate(minAffectedDate, transactionDate);
    if (periodYear !== null && periodMonth !== null && periodMonth >= 1 && periodMonth <= 12) {
      minAffectedDate = pickEarliestDate(
        minAffectedDate,
        `${periodYear}-${String(periodMonth).padStart(2, '0')}-01`
      );
    }

    const paymentMethod =
      typeof entry.payment_method === 'string' && entry.payment_method.trim()
        ? entry.payment_method.trim()
        : 'tunai';
    const referenceNo =
      typeof entry.reference_no === 'string' && entry.reference_no.trim()
        ? entry.reference_no.trim()
        : topLevelRefNo || null;
    const entryReferenceId =
      typeof entry.reference_id === 'string' && entry.reference_id.trim()
        ? entry.reference_id.trim()
        : null;
    const entryBatchRef =
      typeof entry.batch_ref === 'string' && entry.batch_ref.trim()
        ? entry.batch_ref.trim()
        : typeof entry.batchRef === 'string' && entry.batchRef.trim()
          ? entry.batchRef.trim()
          : '';
    const periodSuffix =
      periodYear && periodMonth
        ? ` (${String(periodMonth).padStart(2, '0')}/${periodYear})`
        : '';
    const description =
      typeof entry.description === 'string' && entry.description.trim()
        ? entry.description.trim()
        : `Setoran ${bundle.depositTypeName} - ${bundle.memberNama}${periodSuffix}`;
    const notes =
      typeof entry.notes === 'string' && entry.notes.trim() ? entry.notes.trim() : null;
    const cashFlowCategory =
      typeof entry.category === 'string' && entry.category.trim()
        ? entry.category.trim()
        : 'SIMPANAN';
    const cashFlowDescription =
      typeof entry.cash_flow_description === 'string' && entry.cash_flow_description.trim()
        ? entry.cash_flow_description.trim()
        : topLevelCashFlowDesc || description;
    const entryCreatedAt =
      typeof entry.created_at === 'string' && entry.created_at.trim()
        ? entry.created_at.trim()
        : nowIso;
    const shouldReplacePeriod =
      (entry.replace_period === true ||
        (entry.replace_period === undefined && topLevelReplacePeriod)) &&
      periodYear !== null &&
      periodMonth !== null &&
      periodMonth >= 1 &&
      periodMonth <= 12 &&
      !bundle.isNew;
    const shouldRecordCashFlow = topLevelRecordCashFlow && entry.record_cash_flow !== false;

    const txId = crypto.randomUUID();
    const baseCashFlowRef =
      entryBatchRef ||
      topLevelBatchRef ||
      referenceNo ||
      entryReferenceId ||
      (rawEntries.length > 1 ? syntheticBatchRef : txId);

    plannedEntries.push({
      txId,
      bundle,
      amount,
      periodYear,
      periodMonth,
      periodKey,
      transactionDate,
      paymentMethod,
      referenceNo,
      baseCashFlowRef,
      description,
      notes,
      cashFlowCategory,
      cashFlowDescription,
      entryCreatedAt,
      shouldReplacePeriod,
      shouldRecordCashFlow,
    });
  }

  // Track which baseCashFlowRefs span multiple distinct periods so each (ref, period) gets 1 consolidated row
  const periodsByBaseRef = new Map<string, Set<string>>();
  for (const item of plannedEntries) {
    if (!item.shouldRecordCashFlow) continue;
    const set = periodsByBaseRef.get(item.baseCashFlowRef) ?? new Set<string>();
    set.add(item.periodKey);
    periodsByBaseRef.set(item.baseCashFlowRef, set);
  }

  const touchedBundles = new Set<AccountStateBundle>();
  const replacedPeriods = new Set<string>();
  const replaceCashFlowReversals: Array<{ referenceId: string; amount: number }> = [];
  const legacyReplaceAccountPeriods: Array<{
    accountId: string;
    periodYear: number;
    periodMonth: number;
  }> = [];

  interface ConsolidatedCashFlowGroup {
    referenceId: string;
    direction: 'in';
    amount: number;
    category: string;
    description: string;
    periodYear: number | null;
    periodMonth: number | null;
    transactionDate: string;
    count: number;
  }

  const cashFlowGroups = new Map<string, ConsolidatedCashFlowGroup>();
  const createdTransactions: Array<Record<string, unknown>> = [];

  for (const item of plannedEntries) {
    const bundle = item.bundle;
    touchedBundles.add(bundle);

    const refPeriods = periodsByBaseRef.get(item.baseCashFlowRef);
    const cashFlowRef =
      refPeriods && refPeriods.size > 1
        ? `${item.baseCashFlowRef}-${item.periodKey}`
        : item.baseCashFlowRef;

    const replaceKey = `${bundle.accountId}:${item.periodKey}`;
    if (item.shouldReplacePeriod && !replacedPeriods.has(replaceKey)) {
      replacedPeriods.add(replaceKey);
      const prevBucket = bundle.state.monthly_summary[item.periodKey];
      if (prevBucket) {
        if (prevBucket.in > 0) {
          if (prevBucket.refs && prevBucket.refs.length > 0) {
            for (const oldRef of prevBucket.refs) {
              replaceCashFlowReversals.push({ referenceId: oldRef, amount: prevBucket.in });
            }
          } else if (item.periodYear !== null && item.periodMonth !== null) {
            legacyReplaceAccountPeriods.push({
              accountId: bundle.accountId,
              periodYear: item.periodYear,
              periodMonth: item.periodMonth,
            });
          }
        }

        // Safely replace only `in` for the period while preserving any POS/Lebaran `out`
        const nextMonthly = { ...bundle.state.monthly_summary };
        if (prevBucket.out > 0) {
          nextMonthly[item.periodKey] = {
            in: 0,
            out: prevBucket.out,
            end_bal: prevBucket.end_bal,
            paid: false,
          };
        } else {
          delete nextMonthly[item.periodKey];
        }
        bundle.state = rebuildDepositSummaries({
          ...bundle.state,
          monthly_summary: nextMonthly,
        });
      }
    }

    try {
      bundle.state = applyDepositIn(bundle.state, {
        amount: item.amount,
        periodKey: item.periodKey,
        ref: cashFlowRef,
        marksCompliancePaid: !isOpeningOrProtectedDescription(item.description),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memperbarui ringkasan simpanan.';
      return jsonResponse({ error: msg }, 400);
    }

    if (item.shouldRecordCashFlow) {
      const groupKey = `${cashFlowRef}::${item.periodKey}`;
      const existingGroup = cashFlowGroups.get(groupKey);
      if (existingGroup) {
        existingGroup.amount += item.amount;
        existingGroup.count += 1;
        if (!topLevelCashFlowDesc) {
          existingGroup.description = `Setoran Simpanan Konsolidasi (${existingGroup.count} entri • Periode ${item.periodKey})`;
        }
      } else {
        cashFlowGroups.set(groupKey, {
          referenceId: cashFlowRef,
          direction: 'in',
          amount: item.amount,
          category: item.cashFlowCategory,
          description: item.cashFlowDescription,
          periodYear: item.periodYear,
          periodMonth: item.periodMonth,
          transactionDate: item.transactionDate,
          count: 1,
        });
      }
    }

    createdTransactions.push({
      id: item.txId,
      member_deposit_id: bundle.accountId,
      amount: item.amount,
      transaction_type: 'deposit',
      for_month: item.periodMonth,
      for_year: item.periodYear,
      period_month: item.periodMonth,
      period_year: item.periodYear,
      transaction_date: item.transactionDate,
      payment_method: item.paymentMethod,
      reference_no: item.referenceNo ?? cashFlowRef,
      description: item.description,
      notes: item.notes,
      created_by: data.user.id,
      created_at: item.entryCreatedAt,
    });
  }

  // Execute account auto-provisioning first if any new accounts were created
  if (createAccountStmts.length > 0) {
    await executeChunkedBatch(env.DB, createAccountStmts, 40);
  }

  const mutationStatements: D1PreparedStatement[] = [];

  // Handle replace_period cash_flow reversals (Engine 2 refs + read-only legacy fallback)
  for (const rev of replaceCashFlowReversals) {
    const prepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
      referenceId: rev.referenceId,
      direction: 'in',
      reverseAmount: rev.amount,
    });
    if (prepared.stmt) {
      mutationStatements.push(prepared.stmt);
    }
  }
  for (const leg of legacyReplaceAccountPeriods) {
    const legacyTxRes = await env.DB.prepare(
      `SELECT id, transaction_type, description
       FROM deposit_transactions
       WHERE member_deposit_id = ?
         AND COALESCE(period_year, for_year) = ?
         AND COALESCE(period_month, for_month) = ?`
    )
      .bind(leg.accountId, leg.periodYear, leg.periodMonth)
      .all<{ id: string; transaction_type: string | null; description: string | null }>();
    for (const row of legacyTxRes.results ?? []) {
      const txType = String(row.transaction_type || '').trim().toLowerCase();
      if (txType !== 'deposit' || isOpeningOrProtectedDescription(row.description)) continue;
      mutationStatements.push(
        env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ? AND direction = ?').bind(
          row.id,
          'in'
        )
      );
    }
  }

  // Update member_deposits with dirty-check WHERE
  for (const bundle of touchedBundles) {
    mutationStatements.push(buildUpdateMemberDepositEngineStmt(env.DB, bundle.state, nowIso));
  }

  // Insert/accumulate 1 consolidated cash_flow row per (batchRef/receiptNo, period)
  for (const group of cashFlowGroups.values()) {
    const prepared = await prepareUpsertConsolidatedCashFlowStmt(env.DB, {
      referenceId: group.referenceId,
      direction: 'in',
      amount: group.amount,
      category: group.category,
      description: group.description,
      periodYear: group.periodYear,
      periodMonth: group.periodMonth,
      transactionDate: group.transactionDate,
      createdBy: data.user.id,
      nowIso,
    });
    if (prepared.stmt) {
      mutationStatements.push(prepared.stmt);
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    mutationStatements.push(dirtyStmt);
  }
  mutationStatements.push(buildBumpMemberDepositsSyncStmt(env.DB));

  const depositAccDelta = {
    pokokDelta: 0,
    wajibDelta: 0,
    belanjaDelta: 0,
    lebaranDelta: 0,
    wajibPaidDelta: 0,
    wajibUnpaidDelta: 0,
  };
  for (const bundle of touchedBundles) {
    const itemDelta = computeSavingsMetricDelta({
      bucket: classifyDepositMetricBucket(
        bundle.state.deposit_type_code,
        bundle.depositTypeCode,
        bundle.depositTypeName
      ),
      prevBalance: bundle.initialBalance,
      nextBalance: bundle.state.balance,
      prevWajibPaidInPeriod: bundle.initialWajibPaidInPeriod,
      nextWajibPaidInPeriod: isWajibPaidInPeriodFromState(bundle.state, depositCurrentPeriodWib),
      isMemberActive: bundle.isMetricActive,
      periodWib: depositCurrentPeriodWib,
      nowIso,
    });
    accumulateSavingsDelta(depositAccDelta, itemDelta);
  }
  if (hasNonZeroSavingsDelta(depositAccDelta)) {
    mutationStatements.push(
      buildSavingsMetricDeltaUpdate(env.DB, {
        ...depositAccDelta,
        periodWib: depositCurrentPeriodWib,
        nowIso,
      })
    );
  }

  await executeChunkedBatch(env.DB, mutationStatements, 40);

  const touchedBundlesList = Array.from(touchedBundles);
  const firstBundle = touchedBundlesList[0] ?? null;
  const updatedAccount = firstBundle
    ? formatUpdatedAccountResponse(firstBundle.state, firstBundle.depositTypeId, nowIso)
    : null;
  const patchMeta = await fetchUpdatedDepositsAndSyncVersion(
    env.DB,
    touchedBundlesList.map((b) => b.accountId)
  );

  return jsonResponse(
    {
      success: true,
      transaction: createdTransactions[0] ?? null,
      transactions: createdTransactions,
      account: updatedAccount,
      ...patchMeta,
    },
    201
  );
};

interface LegacyTxLookupRow {
  id: string;
  member_deposit_id: string;
  amount: number;
  transaction_type: string;
  for_month: number | null;
  for_year: number | null;
  period_month: number | null;
  period_year: number | null;
  transaction_date: string;
  payment_method: string | null;
  reference_no: string | null;
  reference_id: string | null;
  description: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  member_id: string;
  deposit_type_id: string;
  md_deposit_type_code: string | null;
  account_balance: number;
  total_in_all_time: number;
  total_out_all_time: number;
  last_paid_period: string | null;
  custom_monthly_rate: number | null;
  status: string | null;
  is_terminated: number;
  monthly_summary_json: string | null;
  yearly_summary_json: string | null;
  deposit_type_code: string;
  deposit_type_name: string;
  dt_usage_mode: string | null;
  member_nrp: string;
  member_nama: string;
  member_status?: string | null;
  member_membership_status?: string | null;
}

export const onRequestDelete: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, request } = context;
  const url = new URL(request.url);
  const body = await parseJsonBody(request);

  const txId =
    (url.searchParams.get('id') || '').trim() ||
    (typeof body?.id === 'string' ? body.id.trim() : '');
  const rawIds = Array.isArray(body?.ids)
    ? (body.ids as unknown[])
        .map((val) => (typeof val === 'string' ? val.trim() : ''))
        .filter(Boolean)
    : [];
  const memberDepositId =
    (url.searchParams.get('member_deposit_id') || '').trim() ||
    (typeof body?.member_deposit_id === 'string' ? body.member_deposit_id.trim() : '');
  const forYear = parseOptionalInt(
    url.searchParams.get('for_year') ??
      url.searchParams.get('period_year') ??
      body?.for_year ??
      body?.period_year
  );
  const forMonth = parseOptionalInt(
    url.searchParams.get('for_month') ??
      url.searchParams.get('period_month') ??
      body?.for_month ??
      body?.period_month
  );
  const explicitAmount = parseOptionalInt(url.searchParams.get('amount') ?? body?.amount);
  const explicitRef =
    (url.searchParams.get('ref') ||
      url.searchParams.get('reference_no') ||
      (typeof body?.ref === 'string' ? body.ref : '') ||
      (typeof body?.reference_no === 'string' ? body.reference_no : '') ||
      '').trim();
  const batchRef =
    (url.searchParams.get('batch_ref') ||
      (typeof body?.batch_ref === 'string' ? body.batch_ref : '') ||
      (typeof body?.batchRef === 'string' ? body.batchRef : '') ||
      '').trim();
  const memberIds = Array.isArray(body?.member_ids)
    ? Array.from(
        new Set(
          (body.member_ids as unknown[])
            .map((val) => (typeof val === 'string' ? val.trim() : ''))
            .filter(Boolean)
        )
      )
    : [];
  const depositTypeId =
    typeof body?.deposit_type_id === 'string' ? body.deposit_type_id.trim() : '';
  const depositTypeCode =
    typeof body?.deposit_type_code === 'string'
      ? body.deposit_type_code.trim().toUpperCase()
      : '';
  const rawNotes =
    url.searchParams.get('notes') ??
    url.searchParams.get('reason') ??
    (typeof body?.notes === 'string' ? body.notes : undefined) ??
    (typeof body?.reason === 'string' ? body.reason : undefined);
  const cancelNotes =
    typeof rawNotes === 'string' && rawNotes.trim()
      ? rawNotes.trim()
      : 'Cancel pembayaran simpanan';

  const isPeriodMode =
    Boolean(memberDepositId) &&
    forYear !== null &&
    forMonth !== null &&
    forMonth >= 1 &&
    forMonth <= 12;
  const isBatchMode = Boolean(batchRef) && !isPeriodMode && !txId && rawIds.length === 0;
  const isExplicitIdMode = Boolean(txId) || rawIds.length > 0;

  if (!isPeriodMode && !isBatchMode && !isExplicitIdMode) {
    return jsonResponse(
      {
        error:
          'Parameter (member_deposit_id, period_year, period_month), batch_ref (+ member_ids), atau id/ids wajib diisi untuk cancel pembayaran.',
      },
      400
    );
  }

  const nowIso = new Date().toISOString();

  // ==========================================================================
  // CANCEL MODE A: (member_deposit_id, for_year/period_year, for_month/period_month, amount?, ref?)
  // ==========================================================================
  if (isPeriodMode && forYear !== null && forMonth !== null) {
    const accountRow = await env.DB.prepare(`${ACCOUNT_SELECT_SQL} WHERE md.id = ? LIMIT 1`)
      .bind(memberDepositId)
      .first<AccountLookupRow>();

    if (!accountRow) {
      return jsonResponse({ error: 'Rekening simpanan tidak ditemukan.' }, 404);
    }

    const periodKey = `${forYear}-${String(forMonth).padStart(2, '0')}`;
    const state = hydrateDepositEngineState(accountRow);
    const bucket = state.monthly_summary[periodKey];

    if (!bucket || bucket.in <= 0) {
      return jsonResponse(
        { error: `Setoran simpanan pada periode ${periodKey} tidak ditemukan.` },
        404
      );
    }

    const cancelAmount =
      explicitAmount !== null && explicitAmount > 0 ? explicitAmount : bucket.in;
    const refToRemove =
      explicitRef ||
      (bucket.refs && bucket.refs.length === 1 ? bucket.refs[0] : undefined);

    let nextState: DepositEngineState;
    try {
      nextState = cancelDepositPayment(state, {
        periodKey,
        amount: cancelAmount,
        ref: refToRemove,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel pembayaran gagal diproses.';
      return jsonResponse({ error: msg }, 400);
    }

    const statements: D1PreparedStatement[] = [
      buildUpdateMemberDepositEngineStmt(env.DB, nextState, nowIso),
    ];

    // Decrement or delete consolidated/single cash_flow
    const candidateRefs = explicitRef
      ? [explicitRef]
      : bucket.refs && bucket.refs.length > 0
        ? Array.from(new Set([...bucket.refs].reverse()))
        : [];

    let remainingCashFlowToReverse = cancelAmount;
    if (candidateRefs.length > 0) {
      const cfPlaceholders = candidateRefs.map(() => '?').join(', ');
      const cfRowsRes = await env.DB.prepare(
        `SELECT id, reference_id, amount
         FROM cash_flow
         WHERE direction = 'in' AND reference_id IN (${cfPlaceholders})
         ORDER BY created_at ASC`
      )
        .bind(...candidateRefs)
        .all<{ id: string; reference_id: string; amount: number }>();

      const cfByRef = new Map<string, { id: string; amount: number }>();
      for (const row of cfRowsRes.results ?? []) {
        if (!cfByRef.has(row.reference_id)) {
          cfByRef.set(row.reference_id, {
            id: row.id,
            amount: toIntRupiah(row.amount, 0),
          });
        }
      }

      for (const refCandidate of candidateRefs) {
        if (remainingCashFlowToReverse <= 0) break;
        const matchedCf = cfByRef.get(refCandidate);
        if (!matchedCf) continue;
        const absorb = Math.min(remainingCashFlowToReverse, matchedCf.amount);
        const remainingCf = matchedCf.amount - absorb;
        if (remainingCf <= 0) {
          statements.push(env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(matchedCf.id));
        } else {
          statements.push(
            env.DB.prepare('UPDATE cash_flow SET amount = ? WHERE id = ?').bind(
              remainingCf,
              matchedCf.id
            )
          );
        }
        remainingCashFlowToReverse -= absorb;
      }
    }

    // Read-only fallback lookup on deposit_transactions ONLY for legacy pre-cutover cash_flow IDs
    if (remainingCashFlowToReverse > 0 && candidateRefs.length === 0) {
      const legacyTxs = await env.DB.prepare(
        `SELECT id, amount, reference_no
         FROM deposit_transactions
         WHERE member_deposit_id = ?
           AND COALESCE(period_year, for_year) = ?
           AND COALESCE(period_month, for_month) = ?
           AND LOWER(transaction_type) = 'deposit'`
      )
        .bind(memberDepositId, forYear, forMonth)
        .all<{ id: string; amount: number; reference_no: string | null }>();

      for (const ltx of legacyTxs.results ?? []) {
        if (remainingCashFlowToReverse <= 0) break;
        const revAmt = Math.min(remainingCashFlowToReverse, toIntRupiah(ltx.amount, 0));
        if (revAmt <= 0) continue;
        const preparedById = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
          referenceId: ltx.id,
          direction: 'in',
          reverseAmount: revAmt,
        });
        if (preparedById.stmt) {
          statements.push(preparedById.stmt);
          remainingCashFlowToReverse -= revAmt;
        } else if (ltx.reference_no) {
          const preparedByRef = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
            referenceId: ltx.reference_no,
            direction: 'in',
            reverseAmount: revAmt,
          });
          if (preparedByRef.stmt) {
            statements.push(preparedByRef.stmt);
            remainingCashFlowToReverse -= revAmt;
          }
        }
      }
    }

    const periodDate = getEffectivePeriodDateIso(forYear, forMonth);
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, `${forYear}-${String(forMonth).padStart(2, '0')}-01`, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    statements.push(buildBumpMemberDepositsSyncStmt(env.DB));

    const cancelAPeriodWib = getCurrentPeriodWib();
    const cancelAMetricDelta = computeSavingsMetricDelta({
      bucket: classifyDepositMetricBucket(
        accountRow.md_deposit_type_code,
        accountRow.deposit_type_code,
        accountRow.deposit_type_name
      ),
      prevBalance: state.balance,
      nextBalance: nextState.balance,
      prevWajibPaidInPeriod: isWajibPaidInPeriodFromState(state, cancelAPeriodWib),
      nextWajibPaidInPeriod: isWajibPaidInPeriodFromState(nextState, cancelAPeriodWib),
      isMemberActive: isDepositAccountMetricActive({
        accountStatus: accountRow.status,
        isTerminated: accountRow.is_terminated,
        memberStatus: accountRow.member_status,
        memberMembershipStatus: accountRow.member_membership_status,
      }),
      periodWib: cancelAPeriodWib,
      nowIso,
    });
    if (hasNonZeroSavingsDelta(cancelAMetricDelta)) {
      statements.push(buildSavingsMetricDeltaUpdate(env.DB, cancelAMetricDelta));
    }

    await executeChunkedBatch(env.DB, statements, 40);

    const cancelAPatchMeta = await fetchUpdatedDepositsAndSyncVersion(env.DB, [memberDepositId]);

    return jsonResponse(
      {
        success: true,
        action: 'cancel_pembayaran',
        notes: cancelNotes,
        deletedCount: 1,
        cancelledCount: 1,
        reversedAmount: cancelAmount,
        deletedIds: [],
        transactions: [
          {
            member_deposit_id: memberDepositId,
            period_year: forYear,
            period_month: forMonth,
            transaction_date: periodDate,
            amount: cancelAmount,
          },
        ],
        account: formatUpdatedAccountResponse(nextState, accountRow.deposit_type_id, nowIso),
        ...cancelAPatchMeta,
      },
      200
    );
  }

  // ==========================================================================
  // CANCEL MODE B: batch_ref (+ optional member_ids / period_year / period_month)
  // ==========================================================================
  if (isBatchMode) {
    const accountRows: AccountLookupRow[] = [];

    if (memberIds.length > 0) {
      for (let i = 0; i < memberIds.length; i += 80) {
        const slice = memberIds.slice(i, i + 80);
        const placeholders = slice.map(() => '?').join(', ');
        const extraWhere: string[] = [];
        const extraBinds: unknown[] = [];
        if (depositTypeId) {
          extraWhere.push('md.deposit_type_id = ?');
          extraBinds.push(depositTypeId);
        } else if (depositTypeCode) {
          extraWhere.push('UPPER(dt.code) = ?');
          extraBinds.push(depositTypeCode);
        }
        const extraSql = extraWhere.length > 0 ? `AND ${extraWhere.join(' AND ')}` : '';
        const res = await env.DB.prepare(
          `${ACCOUNT_SELECT_SQL} WHERE md.member_id IN (${placeholders}) ${extraSql}`
        )
          .bind(...slice, ...extraBinds)
          .all<AccountLookupRow>();
        accountRows.push(...(res.results ?? []));
      }
    } else {
      const escapedBatch = batchRef.replace(/[%_\\]/g, '\\$&');
      const res = await env.DB.prepare(
        `${ACCOUNT_SELECT_SQL} WHERE md.monthly_summary_json LIKE ? ESCAPE '\\'`
      )
        .bind(`%${escapedBatch}%`)
        .all<AccountLookupRow>();
      accountRows.push(...(res.results ?? []));
    }

    if (accountRows.length === 0) {
      return jsonResponse(
        { error: 'Rekening simpanan untuk cancel pembayaran batch tidak ditemukan.' },
        404
      );
    }

    const updatedStates: Array<{
      row: AccountLookupRow;
      prevState: DepositEngineState;
      state: DepositEngineState;
    }> = [];
    const reversedByCashFlowRef = new Map<string, number>();
    let cancelledCount = 0;
    let totalReversedAmount = 0;
    let minAffectedDate: string | null = null;

    const targetPeriodKey =
      forYear !== null && forMonth !== null && forMonth >= 1 && forMonth <= 12
        ? `${forYear}-${String(forMonth).padStart(2, '0')}`
        : null;

    for (const row of accountRows) {
      const prevState = hydrateDepositEngineState(row);
      let state = prevState;
      const periodsToCancel: string[] = [];

      if (targetPeriodKey) {
        const b = state.monthly_summary[targetPeriodKey];
        if (
          b &&
          b.in > 0 &&
          (!b.refs ||
            b.refs.some(
              (r) => r === batchRef || r.startsWith(`${batchRef}-`)
            ))
        ) {
          periodsToCancel.push(targetPeriodKey);
        }
      } else {
        for (const [pKey, b] of Object.entries(state.monthly_summary)) {
          if (
            b.in > 0 &&
            b.refs?.some((r) => r === batchRef || r.startsWith(`${batchRef}-`))
          ) {
            periodsToCancel.push(pKey);
          }
        }
      }

      if (periodsToCancel.length === 0) continue;

      for (const pKey of periodsToCancel) {
        const bucket = state.monthly_summary[pKey]!;
        const matchedRef =
          bucket.refs?.find((r) => r === batchRef || r.startsWith(`${batchRef}-`)) || batchRef;
        const cancelAmount =
          explicitAmount !== null && explicitAmount > 0 ? explicitAmount : bucket.in;

        try {
          state = cancelDepositPayment(state, {
            periodKey: pKey,
            amount: cancelAmount,
            ref: matchedRef,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Cancel pembayaran gagal diproses.';
          return jsonResponse({ error: msg }, 400);
        }

        cancelledCount += 1;
        totalReversedAmount += cancelAmount;
        minAffectedDate = pickEarliestDate(minAffectedDate, `${pKey}-01`);
        reversedByCashFlowRef.set(
          matchedRef,
          (reversedByCashFlowRef.get(matchedRef) ?? 0) + cancelAmount
        );
      }

      updatedStates.push({ row, prevState, state });
    }

    if (cancelledCount === 0) {
      return jsonResponse(
        { error: 'Tidak ditemukan setoran batch yang cocok untuk cancel pembayaran.' },
        404
      );
    }

    const statements: D1PreparedStatement[] = [];
    for (const item of updatedStates) {
      statements.push(buildUpdateMemberDepositEngineStmt(env.DB, item.state, nowIso));
    }

    for (const [cfRef, revAmt] of reversedByCashFlowRef.entries()) {
      const prepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
        referenceId: cfRef,
        direction: 'in',
        reverseAmount: revAmt,
      });
      if (prepared.stmt) {
        statements.push(prepared.stmt);
      } else if (cfRef !== batchRef) {
        const fallback = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
          referenceId: batchRef,
          direction: 'in',
          reverseAmount: revAmt,
        });
        if (fallback.stmt) {
          statements.push(fallback.stmt);
        }
      }
    }

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    statements.push(buildBumpMemberDepositsSyncStmt(env.DB));

    const cancelBPeriodWib = getCurrentPeriodWib();
    const cancelBAccDelta = {
      pokokDelta: 0,
      wajibDelta: 0,
      belanjaDelta: 0,
      lebaranDelta: 0,
      wajibPaidDelta: 0,
      wajibUnpaidDelta: 0,
    };
    for (const item of updatedStates) {
      const itemDelta = computeSavingsMetricDelta({
        bucket: classifyDepositMetricBucket(
          item.row.md_deposit_type_code,
          item.row.deposit_type_code,
          item.row.deposit_type_name
        ),
        prevBalance: item.prevState.balance,
        nextBalance: item.state.balance,
        prevWajibPaidInPeriod: isWajibPaidInPeriodFromState(item.prevState, cancelBPeriodWib),
        nextWajibPaidInPeriod: isWajibPaidInPeriodFromState(item.state, cancelBPeriodWib),
        isMemberActive: isDepositAccountMetricActive({
          accountStatus: item.row.status,
          isTerminated: item.row.is_terminated,
          memberStatus: item.row.member_status,
          memberMembershipStatus: item.row.member_membership_status,
        }),
        periodWib: cancelBPeriodWib,
        nowIso,
      });
      accumulateSavingsDelta(cancelBAccDelta, itemDelta);
    }
    if (hasNonZeroSavingsDelta(cancelBAccDelta)) {
      statements.push(
        buildSavingsMetricDeltaUpdate(env.DB, {
          ...cancelBAccDelta,
          periodWib: cancelBPeriodWib,
          nowIso,
        })
      );
    }

    await executeChunkedBatch(env.DB, statements, 40);

    const firstItem = updatedStates[0];
    return jsonResponse(
      {
        success: true,
        action: 'cancel_pembayaran',
        batchRef,
        notes: cancelNotes,
        deletedCount: cancelledCount,
        cancelledCount,
        reversedAmount: totalReversedAmount,
        deletedIds: [],
        account: firstItem
          ? formatUpdatedAccountResponse(firstItem.state, firstItem.row.deposit_type_id, nowIso)
          : null,
      },
      200
    );
  }

  // ==========================================================================
  // CANCEL MODE C: Legacy archive id / ids (READ-ONLY lookup on deposit_transactions)
  // ==========================================================================
  const legacySelectSql = `SELECT
     dt.id,
     dt.member_deposit_id,
     dt.amount,
     dt.transaction_type,
     dt.for_month,
     dt.for_year,
     dt.period_month,
     dt.period_year,
     dt.transaction_date,
     dt.payment_method,
     dt.reference_no,
     dt.reference_id,
     dt.description,
     dt.notes,
     dt.created_by,
     dt.created_at,
     md.member_id,
     md.deposit_type_id,
     md.deposit_type_code AS md_deposit_type_code,
     md.balance AS account_balance,
     md.total_in_all_time,
     md.total_out_all_time,
     md.last_paid_period,
     md.custom_monthly_rate,
     md.status,
     md.is_terminated,
     md.monthly_summary_json,
     md.yearly_summary_json,
     dty.code AS deposit_type_code,
     dty.name AS deposit_type_name,
     dty.usage_mode AS dt_usage_mode,
     a.nrp AS member_nrp,
     a.nama AS member_nama,
     a.status AS member_status,
     a.membership_status AS member_membership_status
   FROM deposit_transactions dt
   JOIN member_deposits md ON md.id = dt.member_deposit_id
   JOIN deposit_types dty ON dty.id = md.deposit_type_id
   JOIN anggota a ON a.id = md.member_id`;

  const matchedRows: LegacyTxLookupRow[] = [];
  if (txId) {
    const singleRow = await env.DB.prepare(`${legacySelectSql} WHERE dt.id = ? LIMIT 1`)
      .bind(txId)
      .first<LegacyTxLookupRow>();
    if (singleRow) {
      matchedRows.push(singleRow);
    }
  } else if (rawIds.length > 0) {
    const uniqueIds = Array.from(new Set(rawIds));
    for (let i = 0; i < uniqueIds.length; i += 80) {
      const slice = uniqueIds.slice(i, i + 80);
      const placeholders = slice.map(() => '?').join(', ');
      const res = await env.DB.prepare(`${legacySelectSql} WHERE dt.id IN (${placeholders})`)
        .bind(...slice)
        .all<LegacyTxLookupRow>();
      matchedRows.push(...(res.results ?? []));
    }
  }

  if (matchedRows.length === 0) {
    return jsonResponse({ error: 'Transaksi simpanan tidak ditemukan.' }, 404);
  }

  const stateByAccount = new Map<
    string,
    {
      prevState: DepositEngineState;
      state: DepositEngineState;
      depositTypeId: string;
      mdDepositTypeCode: string | null;
      depositTypeCode: string;
      depositTypeName: string;
      isMetricActive: boolean;
    }
  >();
  let totalReversedAmount = 0;
  let minAffectedDate: string | null = null;
  const cfReversals: Array<{
    ref: string;
    fallbackRef: string | null;
    direction: 'in' | 'out';
    amount: number;
  }> = [];

  for (const tx of matchedRows) {
    const amount = toIntRupiah(tx.amount, 0);
    if (amount <= 0) continue;

    let entry = stateByAccount.get(tx.member_deposit_id);
    if (!entry) {
      const initialState = hydrateDepositEngineState({
        id: tx.member_deposit_id,
        member_id: tx.member_id,
        deposit_type_id: tx.deposit_type_id,
        md_deposit_type_code: tx.md_deposit_type_code,
        deposit_type_code: tx.deposit_type_code,
        usage_mode: tx.dt_usage_mode,
        balance: tx.account_balance,
        total_in_all_time: tx.total_in_all_time,
        total_out_all_time: tx.total_out_all_time,
        last_paid_period: tx.last_paid_period,
        custom_monthly_rate: tx.custom_monthly_rate,
        status: tx.status,
        is_terminated: tx.is_terminated,
        monthly_summary_json: tx.monthly_summary_json,
        yearly_summary_json: tx.yearly_summary_json,
      });
      entry = {
        prevState: initialState,
        state: initialState,
        depositTypeId: tx.deposit_type_id,
        mdDepositTypeCode: tx.md_deposit_type_code,
        depositTypeCode: tx.deposit_type_code,
        depositTypeName: tx.deposit_type_name,
        isMetricActive: isDepositAccountMetricActive({
          accountStatus: tx.status,
          isTerminated: tx.is_terminated,
          memberStatus: tx.member_status,
          memberMembershipStatus: tx.member_membership_status,
        }),
      };
      stateByAccount.set(tx.member_deposit_id, entry);
    }

    const pYear = tx.for_year ?? tx.period_year;
    const pMonth = tx.for_month ?? tx.period_month;
    const periodKey = resolvePeriodKey(
      pYear,
      pMonth,
      String(tx.transaction_date || tx.created_at || getTodayJakartaIso()).slice(0, 10)
    );
    const periodDate =
      pYear !== null && pMonth !== null && pMonth >= 1 && pMonth <= 12
        ? `${pYear}-${String(pMonth).padStart(2, '0')}-01`
        : null;
    minAffectedDate = pickEarliestDate(
      minAffectedDate,
      tx.transaction_date,
      tx.created_at,
      periodDate
    );

    const txType = String(tx.transaction_type || 'deposit').trim().toLowerCase();
    if (txType === 'withdrawal') {
      const existingBucket = entry.state.monthly_summary[periodKey];
      if (!existingBucket || existingBucket.out < amount) {
        return jsonResponse(
          {
            error: `Cancel penarikan pada periode ${periodKey} melebihi total penarikan yang tercatat.`,
          },
          400
        );
      }
      const nextOut = Math.max(0, existingBucket.out - amount);
      const refToStrip = tx.reference_no || tx.id;
      const nextRefs = existingBucket.refs
        ? existingBucket.refs.filter((r) => r !== refToStrip)
        : [];
      entry.state = rebuildDepositSummaries({
        ...entry.state,
        monthly_summary: {
          ...entry.state.monthly_summary,
          [periodKey]: {
            in: existingBucket.in,
            out: nextOut,
            end_bal: existingBucket.end_bal,
            paid: existingBucket.paid,
            ...(nextRefs.length > 0 ? { refs: nextRefs } : {}),
          },
        },
      });
      cfReversals.push({
        ref: tx.id,
        fallbackRef: tx.reference_no ? tx.reference_no : null,
        direction: 'out',
        amount,
      });
    } else {
      try {
        entry.state = cancelDepositPayment(entry.state, {
          periodKey,
          amount,
          ref: tx.reference_no || tx.id,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Cancel pembayaran gagal diproses.';
        return jsonResponse({ error: msg }, 400);
      }
      cfReversals.push({
        ref: tx.id,
        fallbackRef: tx.reference_no ? tx.reference_no : null,
        direction: 'in',
        amount,
      });
    }

    totalReversedAmount += amount;
  }

  const statements: D1PreparedStatement[] = [];
  for (const item of stateByAccount.values()) {
    statements.push(buildUpdateMemberDepositEngineStmt(env.DB, item.state, nowIso));
  }

  // Batch lookup existing cash_flow rows by reference_id to avoid N+1 queries
  const cfRefs = Array.from(
    new Set(
      cfReversals
        .flatMap((r) => [r.ref, r.fallbackRef])
        .filter((v): v is string => Boolean(v))
    )
  );
  const existingCfByRefDir = new Map<string, { id: string; amount: number }>();
  for (let i = 0; i < cfRefs.length; i += 80) {
    const slice = cfRefs.slice(i, i + 80);
    const placeholders = slice.map(() => '?').join(', ');
    const cfRes = await env.DB.prepare(
      `SELECT id, reference_id, direction, amount FROM cash_flow WHERE reference_id IN (${placeholders})`
    )
      .bind(...slice)
      .all<{ id: string; reference_id: string; direction: string; amount: number }>();
    for (const row of cfRes.results ?? []) {
      existingCfByRefDir.set(`${row.reference_id}::${row.direction}`, {
        id: row.id,
        amount: toIntRupiah(row.amount, 0),
      });
    }
  }

  const cfDeltaById = new Map<string, { currentAmount: number; reverseAmount: number }>();
  for (const rev of cfReversals) {
    const found =
      existingCfByRefDir.get(`${rev.ref}::${rev.direction}`) ??
      (rev.fallbackRef ? existingCfByRefDir.get(`${rev.fallbackRef}::${rev.direction}`) : undefined);
    if (!found) continue;
    const prev = cfDeltaById.get(found.id) ?? { currentAmount: found.amount, reverseAmount: 0 };
    prev.reverseAmount += rev.amount;
    cfDeltaById.set(found.id, prev);
  }
  for (const [cfId, info] of cfDeltaById.entries()) {
    const remaining = info.currentAmount - info.reverseAmount;
    if (remaining <= 0) {
      statements.push(env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(cfId));
    } else {
      statements.push(
        env.DB.prepare('UPDATE cash_flow SET amount = ? WHERE id = ?').bind(remaining, cfId)
      );
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }
  statements.push(buildBumpMemberDepositsSyncStmt(env.DB));

  const cancelCPeriodWib = getCurrentPeriodWib();
  const cancelCAccDelta = {
    pokokDelta: 0,
    wajibDelta: 0,
    belanjaDelta: 0,
    lebaranDelta: 0,
    wajibPaidDelta: 0,
    wajibUnpaidDelta: 0,
  };
  for (const item of stateByAccount.values()) {
    const itemDelta = computeSavingsMetricDelta({
      bucket: classifyDepositMetricBucket(
        item.mdDepositTypeCode,
        item.depositTypeCode,
        item.depositTypeName
      ),
      prevBalance: item.prevState.balance,
      nextBalance: item.state.balance,
      prevWajibPaidInPeriod: isWajibPaidInPeriodFromState(item.prevState, cancelCPeriodWib),
      nextWajibPaidInPeriod: isWajibPaidInPeriodFromState(item.state, cancelCPeriodWib),
      isMemberActive: item.isMetricActive,
      periodWib: cancelCPeriodWib,
      nowIso,
    });
    accumulateSavingsDelta(cancelCAccDelta, itemDelta);
  }
  if (hasNonZeroSavingsDelta(cancelCAccDelta)) {
    statements.push(
      buildSavingsMetricDeltaUpdate(env.DB, {
        ...cancelCAccDelta,
        periodWib: cancelCPeriodWib,
        nowIso,
      })
    );
  }

  await executeChunkedBatch(env.DB, statements, 40);

  const firstEntry = Array.from(stateByAccount.values())[0];
  const updatedAccount = firstEntry
    ? formatUpdatedAccountResponse(firstEntry.state, firstEntry.depositTypeId, nowIso)
    : null;

  return jsonResponse(
    {
      success: true,
      action: 'cancel_pembayaran',
      notes: cancelNotes,
      deletedCount: matchedRows.length,
      cancelledCount: matchedRows.length,
      reversedAmount: totalReversedAmount,
      deletedIds: matchedRows.map((t) => t.id),
      transactions: matchedRows,
      account: updatedAccount,
    },
    200
  );
};
