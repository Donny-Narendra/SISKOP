import {
  applyDepositIn,
  cancelDepositPayment,
  createDepositEngineState,
  inferDepositUsageMode,
  type DepositEngineState,
} from '../../../src/shared/engines/depositSummaryEngine';
import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
  hydrateDepositEngineState,
  prepareDecrementOrDeleteConsolidatedCashFlowStmt,
  prepareUpsertConsolidatedCashFlowStmt,
} from '../../lib/depositEngineD1';
import { buildMarkFiscalMonthDirtyStmt } from '../../lib/fiscalMonthlySummary';
import type { AppPagesFunction } from '../../lib/types';

interface BatchItemInput {
  member_id?: unknown;
  member_deposit_id?: unknown;
  deposit_type_id?: unknown;
  deposit_type_code?: unknown;
  amount?: unknown;
  satker?: unknown;
}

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
  member_satker: string | null;
  member_status?: string | null;
  member_membership_status?: string | null;
}

interface MemberLookupRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
  status?: string | null;
  membership_status?: string | null;
}

interface DepositTypeLookupRow {
  id: string;
  code: string;
  name: string;
  usage_mode: string | null;
}

interface AccountStateBundle {
  accountId: string;
  memberId: string;
  depositTypeId: string;
  depositTypeCode: string;
  depositTypeName: string;
  memberNama?: string;
  memberSatker: string | null;
  memberStatus?: string | null;
  memberMembershipStatus?: string | null;
  isNew: boolean;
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
  a.satker AS member_satker,
  a.status AS member_status,
  a.membership_status AS member_membership_status
FROM member_deposits md
JOIN deposit_types dt ON dt.id = md.deposit_type_id
JOIN anggota a ON a.id = md.member_id`;

function parseOptionalInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Math.trunc(Number(value));
  return Number.isFinite(num) ? num : null;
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

function toSatkerSlug(satker: string): string {
  const slug = satker
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'umum';
}

function buildAccountBundleFromRow(row: AccountLookupRow): AccountStateBundle {
  return {
    accountId: row.id,
    memberId: row.member_id,
    depositTypeId: row.deposit_type_id,
    depositTypeCode: row.deposit_type_code,
    depositTypeName: row.deposit_type_name,
    memberNama: row.member_nama,
    memberSatker: normalizeSatker(row.member_satker),
    memberStatus: row.member_status ?? null,
    memberMembershipStatus: row.member_membership_status ?? null,
    isNew: false,
    state: hydrateDepositEngineState(row),
  };
}

function assertDepositMemberIsActive(params: {
  memberId: string;
  memberName?: string | null;
  status?: string | null;
  membershipStatus?: string | null;
}): Response | null {
  const memStatus = String(params.membershipStatus || 'ACTIVE')
    .trim()
    .toUpperCase();
  const legStatus = String(params.status || 'aktif')
    .trim()
    .toLowerCase();
  if (memStatus !== 'ACTIVE' || legStatus !== 'aktif') {
    const effectiveStatus = memStatus !== 'ACTIVE' ? memStatus : legStatus;
    return jsonResponse(
      {
        error: `Anggota ${params.memberName || params.memberId} berstatus ${effectiveStatus} dan tidak diizinkan menerima setoran simpanan baru.`,
        code: 'MEMBER_NOT_ACTIVE',
      },
      403
    );
  }
  return null;
}

async function prefetchAccountsForItems(
  db: D1Database,
  items: BatchItemInput[]
): Promise<{
  bundlesById: Map<string, AccountStateBundle>;
  accountIdByPair: Map<string, string>;
  memberById: Map<string, MemberLookupRow>;
  depositTypesList: DepositTypeLookupRow[];
}> {
  const requestedAccountIds = Array.from(
    new Set(
      items
        .map((item) =>
          typeof item.member_deposit_id === 'string' ? item.member_deposit_id.trim() : ''
        )
        .filter(Boolean)
    )
  );
  const requestedMemberIds = Array.from(
    new Set(
      items
        .map((item) => (typeof item.member_id === 'string' ? item.member_id.trim() : ''))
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
    const res = await db
      .prepare(`${ACCOUNT_SELECT_SQL} WHERE md.id IN (${placeholders})`)
      .bind(...slice)
      .all<AccountLookupRow>();
    for (const row of res.results ?? []) {
      const bundle = buildAccountBundleFromRow(row);
      bundlesById.set(bundle.accountId, bundle);
      accountIdByPair.set(`${bundle.memberId}:${bundle.depositTypeId}`, bundle.accountId);
    }
  }

  if (requestedMemberIds.length > 0) {
    const typesRes = await db
      .prepare('SELECT id, code, name, usage_mode FROM deposit_types')
      .all<DepositTypeLookupRow>();
    depositTypesList = typesRes.results ?? [];

    for (let i = 0; i < requestedMemberIds.length; i += 80) {
      const slice = requestedMemberIds.slice(i, i + 80);
      const placeholders = slice.map(() => '?').join(', ');
      const [mRes, accRes] = await Promise.all([
        db
          .prepare(
            `SELECT id, nrp, nama, satker, status, membership_status FROM anggota WHERE id IN (${placeholders})`
          )
          .bind(...slice)
          .all<MemberLookupRow>(),
        db
          .prepare(`${ACCOUNT_SELECT_SQL} WHERE md.member_id IN (${placeholders})`)
          .bind(...slice)
          .all<AccountLookupRow>(),
      ]);

      for (const m of mRes.results ?? []) {
        memberById.set(m.id, m);
      }
      for (const row of accRes.results ?? []) {
        if (!bundlesById.has(row.id)) {
          const bundle = buildAccountBundleFromRow(row);
          bundlesById.set(bundle.accountId, bundle);
          accountIdByPair.set(`${bundle.memberId}:${bundle.depositTypeId}`, bundle.accountId);
        }
      }
    }
  }

  return { bundlesById, accountIdByPair, memberById, depositTypesList };
}

async function handleBatchCancelPembayaran(
  context: Parameters<AppPagesFunction>[0],
  body: Record<string, unknown>
): Promise<Response> {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const { env, request } = context;
  const url = new URL(request.url);

  const periodYear = parseOptionalInt(
    body.period_year ?? body.for_year ?? url.searchParams.get('period_year')
  );
  const periodMonth = parseOptionalInt(
    body.period_month ?? body.for_month ?? url.searchParams.get('period_month')
  );
  if (
    periodYear === null ||
    periodMonth === null ||
    periodYear < 1900 ||
    periodYear > 2100 ||
    periodMonth < 1 ||
    periodMonth > 12
  ) {
    return jsonResponse(
      { error: 'period_year dan period_month yang valid wajib diisi untuk cancel pembayaran.' },
      400
    );
  }

  const periodKey = `${periodYear}-${String(periodMonth).padStart(2, '0')}`;
  const effectiveDate = getEffectivePeriodDateIso(periodYear, periodMonth);
  const nowIso = new Date().toISOString();

  const rawBatchRef =
    (typeof body.batch_ref === 'string' && body.batch_ref.trim()) ||
    (typeof body.batchRef === 'string' && body.batchRef.trim()) ||
    (typeof body.reference_no === 'string' && body.reference_no.trim()) ||
    (url.searchParams.get('batch_ref') || '').trim();
  const batchRef = rawBatchRef || '';
  const topLevelSatker = normalizeSatker(body.satker);
  const reason =
    typeof body.reason === 'string' && body.reason.trim()
      ? body.reason.trim()
      : typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : 'Cancel pembayaran batch simpanan';
  const recordCashFlow = body.record_cash_flow !== false;

  let items: BatchItemInput[] = Array.isArray(body.items)
    ? (body.items as BatchItemInput[])
    : [];

  if (items.length === 0 && !batchRef) {
    return jsonResponse(
      { error: 'items atau batch_ref wajib diisi untuk cancel pembayaran batch.' },
      400
    );
  }

  const bundlesById = new Map<string, AccountStateBundle>();
  const accountIdByPair = new Map<string, string>();
  let depositTypesList: DepositTypeLookupRow[] = [];

  if (items.length > 0) {
    const prefetched = await prefetchAccountsForItems(env.DB, items);
    for (const [k, v] of prefetched.bundlesById.entries()) bundlesById.set(k, v);
    for (const [k, v] of prefetched.accountIdByPair.entries()) accountIdByPair.set(k, v);
    depositTypesList = prefetched.depositTypesList;
  } else {
    // Full-batch cancel lookup by batchRef in monthly_summary_json
    const escaped = batchRef.replace(/[%_\\]/g, '\\$&');
    const res = await env.DB.prepare(
      `${ACCOUNT_SELECT_SQL} WHERE md.monthly_summary_json LIKE ? ESCAPE '\\'`
    )
      .bind(`%${escaped}%`)
      .all<AccountLookupRow>();

    for (const row of res.results ?? []) {
      const bundle = buildAccountBundleFromRow(row);
      const bucket = bundle.state.monthly_summary[periodKey];
      if (bucket && bucket.in > 0 && bucket.refs?.includes(batchRef)) {
        bundlesById.set(bundle.accountId, bundle);
        accountIdByPair.set(`${bundle.memberId}:${bundle.depositTypeId}`, bundle.accountId);
        items.push({
          member_deposit_id: bundle.accountId,
          member_id: bundle.memberId,
          deposit_type_id: bundle.depositTypeId,
          amount: bucket.in,
          satker: bundle.memberSatker,
        });
      }
    }

    if (items.length === 0) {
      return jsonResponse(
        { error: `Tidak ada setoran batch '${batchRef}' pada periode ${periodKey}.` },
        404
      );
    }
  }

  interface PlannedCancel {
    bundle: AccountStateBundle;
    amount: number;
    satker: string | null;
  }

  const plannedCancels: PlannedCancel[] = [];

  for (const item of items) {
    const explicitAccountId =
      typeof item.member_deposit_id === 'string' ? item.member_deposit_id.trim() : '';
    let bundle: AccountStateBundle | undefined;

    if (explicitAccountId) {
      bundle = bundlesById.get(explicitAccountId);
    } else {
      const memberId = typeof item.member_id === 'string' ? item.member_id.trim() : '';
      const dtId = typeof item.deposit_type_id === 'string' ? item.deposit_type_id.trim() : '';
      const dtCode =
        typeof item.deposit_type_code === 'string'
          ? item.deposit_type_code.trim().toUpperCase()
          : '';
      const depositType = findDepositTypeByHints(depositTypesList, dtId, dtCode);
      if (memberId && depositType) {
        const accId = accountIdByPair.get(`${memberId}:${depositType.id}`);
        if (accId) bundle = bundlesById.get(accId);
      }
    }

    if (!bundle) {
      return jsonResponse({ error: 'Rekening simpanan untuk cancel pembayaran tidak ditemukan.' }, 404);
    }

    const bucket = bundle.state.monthly_summary[periodKey];
    if (!bucket || bucket.in <= 0) {
      return jsonResponse(
        { error: `Setoran simpanan pada periode ${periodKey} tidak ditemukan.` },
        404
      );
    }

    const explicitAmt = toIntRupiah(item.amount, 0);
    const cancelAmount = explicitAmt > 0 ? explicitAmt : bucket.in;
    const itemSatker = normalizeSatker(item.satker) ?? bundle.memberSatker ?? topLevelSatker;

    try {
      bundle.state = cancelDepositPayment(bundle.state, {
        periodKey,
        amount: cancelAmount,
        ref: batchRef || undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cancel pembayaran gagal diproses.';
      return jsonResponse({ error: msg }, 400);
    }

    plannedCancels.push({ bundle, amount: cancelAmount, satker: itemSatker });
  }

  const distinctSatkers = new Set(
    plannedCancels.map((p) => p.satker).filter((s): s is string => Boolean(s))
  );
  const isMultiSatker = distinctSatkers.size > 1;

  const reversedByCashFlowRef = new Map<string, number>();
  const touchedBundles = new Set<AccountStateBundle>();
  let totalReversedAmount = 0;

  for (const c of plannedCancels) {
    touchedBundles.add(c.bundle);
    totalReversedAmount += c.amount;

    if (recordCashFlow && batchRef) {
      const cfRef =
        isMultiSatker && c.satker ? `${batchRef}-${toSatkerSlug(c.satker)}` : batchRef;
      reversedByCashFlowRef.set(cfRef, (reversedByCashFlowRef.get(cfRef) ?? 0) + c.amount);
    }
  }

  const statements: D1PreparedStatement[] = [];
  for (const bundle of touchedBundles) {
    statements.push(buildUpdateMemberDepositEngineStmt(env.DB, bundle.state, nowIso));
  }

  if (recordCashFlow && batchRef) {
    for (const [cfRef, reverseAmount] of reversedByCashFlowRef.entries()) {
      const prepared = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
        referenceId: cfRef,
        direction: 'in',
        reverseAmount,
      });
      if (prepared.stmt) {
        statements.push(prepared.stmt);
      } else if (cfRef !== batchRef) {
        const fallback = await prepareDecrementOrDeleteConsolidatedCashFlowStmt(env.DB, {
          referenceId: batchRef,
          direction: 'in',
          reverseAmount,
        });
        if (fallback.stmt) {
          statements.push(fallback.stmt);
        }
      }
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }
  statements.push(buildBumpMemberDepositsSyncStmt(env.DB));

  await executeChunkedBatch(env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(env.DB);

  return jsonResponse(
    {
      success: true,
      action: 'cancel_pembayaran',
      batchRef: batchRef || null,
      periodYear,
      periodMonth,
      cancelledCount: plannedCancels.length,
      reversedAmount: totalReversedAmount,
      reason,
    },
    200
  );
}

export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawAction =
    typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'deposit';

  if (rawAction === 'cancel_pembayaran') {
    return handleBatchCancelPembayaran(context, body);
  }

  if (rawAction !== 'deposit') {
    return jsonResponse(
      { error: "Action tidak valid. Gunakan 'deposit' atau 'cancel_pembayaran'." },
      400
    );
  }

  const periodYear = parseOptionalInt(body.period_year ?? body.for_year);
  const periodMonth = parseOptionalInt(body.period_month ?? body.for_month);
  if (
    periodYear === null ||
    periodMonth === null ||
    periodYear < 1900 ||
    periodYear > 2100 ||
    periodMonth < 1 ||
    periodMonth > 12
  ) {
    return jsonResponse(
      { error: 'period_year dan period_month yang valid wajib diisi.' },
      400
    );
  }

  const items = Array.isArray(body.items) ? (body.items as BatchItemInput[]) : [];
  if (items.length === 0) {
    return jsonResponse({ error: 'Field items wajib berupa array tidak kosong.' }, 400);
  }

  for (const item of items) {
    if (toIntRupiah(item.amount, 0) <= 0) {
      return jsonResponse({ error: 'Nominal setoran setiap item harus lebih besar dari 0.' }, 400);
    }
  }

  const { env, data } = context;
  const nowIso = new Date().toISOString();
  const periodKey = `${periodYear}-${String(periodMonth).padStart(2, '0')}`;
  const effectiveDate = getEffectivePeriodDateIso(periodYear, periodMonth);
  const batchRef =
    (typeof body.batch_ref === 'string' && body.batch_ref.trim()) ||
    (typeof body.batchRef === 'string' && body.batchRef.trim()) ||
    (typeof body.reference_no === 'string' && body.reference_no.trim()) ||
    `BATCH-SIMP-${periodYear}${String(periodMonth).padStart(2, '0')}-${crypto.randomUUID().slice(0, 8)}`;
  const topLevelSatker = normalizeSatker(body.satker);
  const recordCashFlow = body.record_cash_flow !== false;
  const cashFlowCategory =
    typeof body.category === 'string' && body.category.trim()
      ? body.category.trim()
      : 'SIMPANAN';

  const { bundlesById, accountIdByPair, memberById, depositTypesList } =
    await prefetchAccountsForItems(env.DB, items);

  const createAccountStmts: D1PreparedStatement[] = [];
  const createdPairKeys = new Set<string>();
  const resolvedItems: Array<{
    bundle: AccountStateBundle;
    amount: number;
    satker: string | null;
  }> = [];

  for (const item of items) {
    const amount = toIntRupiah(item.amount, 0);
    const explicitAccountId =
      typeof item.member_deposit_id === 'string' ? item.member_deposit_id.trim() : '';

    let bundle: AccountStateBundle | undefined;
    let itemSatker = normalizeSatker(item.satker);

    if (explicitAccountId) {
      bundle = bundlesById.get(explicitAccountId);
      if (!bundle) {
        return jsonResponse({ error: 'Rekening simpanan tidak ditemukan.' }, 400);
      }
      const memberErr = assertDepositMemberIsActive({
        memberId: bundle.memberId,
        memberName: bundle.memberNama,
        status: bundle.memberStatus,
        membershipStatus: bundle.memberMembershipStatus,
      });
      if (memberErr) {
        return memberErr;
      }
      if (!itemSatker) {
        itemSatker = bundle.memberSatker ?? topLevelSatker;
      }
    } else {
      const memberId = typeof item.member_id === 'string' ? item.member_id.trim() : '';
      const dtId = typeof item.deposit_type_id === 'string' ? item.deposit_type_id.trim() : '';
      const dtCode =
        typeof item.deposit_type_code === 'string'
          ? item.deposit_type_code.trim().toUpperCase()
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
      const memberErr = assertDepositMemberIsActive({
        memberId: member.id,
        memberName: member.nama,
        status: member.status,
        membershipStatus: member.membership_status,
      });
      if (memberErr) {
        return memberErr;
      }
      const depositType = findDepositTypeByHints(depositTypesList, dtId, dtCode);
      if (!depositType) {
        return jsonResponse({ error: 'Jenis simpanan tidak ditemukan.' }, 400);
      }

      if (!itemSatker) {
        itemSatker = normalizeSatker(member.satker) ?? topLevelSatker;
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
          memberSatker: normalizeSatker(member.satker),
          isNew: true,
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

    resolvedItems.push({ bundle, amount, satker: itemSatker });
  }

  const distinctSatkers = new Set(
    resolvedItems.map((r) => r.satker).filter((s): s is string => Boolean(s))
  );
  const isMultiSatker = distinctSatkers.size > 1;

  interface CashFlowBatchGroup {
    referenceId: string;
    satkerLabel: string | null;
    amount: number;
    count: number;
  }

  const touchedBundles = new Set<AccountStateBundle>();
  const cashFlowGroups = new Map<string, CashFlowBatchGroup>();
  let totalAmount = 0;

  for (const entry of resolvedItems) {
    touchedBundles.add(entry.bundle);
    totalAmount += entry.amount;

    try {
      entry.bundle.state = applyDepositIn(entry.bundle.state, {
        amount: entry.amount,
        periodKey,
        ref: batchRef,
        marksCompliancePaid: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memperbarui simpanan batch.';
      return jsonResponse({ error: msg }, 400);
    }

    if (recordCashFlow) {
      const cfRef =
        isMultiSatker && entry.satker
          ? `${batchRef}-${toSatkerSlug(entry.satker)}`
          : batchRef;
      const existing = cashFlowGroups.get(cfRef);
      if (existing) {
        existing.amount += entry.amount;
        existing.count += 1;
      } else {
        cashFlowGroups.set(cfRef, {
          referenceId: cfRef,
          satkerLabel: entry.satker ?? topLevelSatker,
          amount: entry.amount,
          count: 1,
        });
      }
    }
  }

  if (createAccountStmts.length > 0) {
    await executeChunkedBatch(env.DB, createAccountStmts, 40);
  }

  const statements: D1PreparedStatement[] = [];
  for (const bundle of touchedBundles) {
    statements.push(buildUpdateMemberDepositEngineStmt(env.DB, bundle.state, nowIso));
  }

  const cashFlowRefs: string[] = [];
  for (const group of cashFlowGroups.values()) {
    const satkerSuffix = group.satkerLabel ? ` Satker ${group.satkerLabel}` : '';
    const description = `Setoran Batch Simpanan${satkerSuffix} (${group.count} item • Periode ${periodKey} • Ref ${batchRef})`;
    const prepared = await prepareUpsertConsolidatedCashFlowStmt(env.DB, {
      referenceId: group.referenceId,
      direction: 'in',
      amount: group.amount,
      category: cashFlowCategory,
      description,
      periodYear,
      periodMonth,
      transactionDate: effectiveDate,
      createdBy: data.user?.id ?? null,
      nowIso,
    });
    if (prepared.stmt) {
      statements.push(prepared.stmt);
      cashFlowRefs.push(group.referenceId);
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, effectiveDate, nowIso);
  if (dirtyStmt) {
    statements.push(dirtyStmt);
  }
  statements.push(buildBumpMemberDepositsSyncStmt(env.DB));

  await executeChunkedBatch(env.DB, statements, 40);
  await safeRecalculateDashboardMetrics(env.DB);

  return jsonResponse(
    {
      success: true,
      action: 'deposit',
      batchRef,
      periodYear,
      periodMonth,
      processedCount: resolvedItems.length,
      updatedAccountsCount: touchedBundles.size,
      totalAmount,
      cashFlowRefs,
    },
    201
  );
};

export const onRequestDelete: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = (await parseJsonBody(context.request)) ?? {};
  return handleBatchCancelPembayaran(context, body);
};
