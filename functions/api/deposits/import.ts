import {
  applyDepositIn,
  createDepositEngineState,
  inferDepositUsageMode,
  rebuildDepositSummaries,
  type DepositEngineState,
  type DepositMonthlySummaryBucket,
  type DepositUsageMode,
} from '../../../src/shared/engines/depositSummaryEngine';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import {
  buildBumpMemberDepositsSyncStmt,
  buildUpdateMemberDepositEngineStmt,
  hydrateDepositEngineState,
  prepareUpsertConsolidatedCashFlowStmt,
} from '../../lib/depositEngineD1';
import {
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

interface ImportRowInput {
  member_id?: unknown;
  nrp?: unknown;
  nama?: unknown;
  satker?: unknown;
  member_deposit_id?: unknown;
  deposit_type_id?: unknown;
  deposit_type_code?: unknown;
  amount?: unknown;
  period_year?: unknown;
  period_month?: unknown;
  for_year?: unknown;
  for_month?: unknown;
  transaction_date?: unknown;
  payment_method?: unknown;
  reference_no?: unknown;
  description?: unknown;
  notes?: unknown;
  created_at?: unknown;
  category?: unknown;
  jumlah_simpanan_pokok?: unknown;
  jumlah_simpanan_wajib?: unknown;
  jumlah_simpanan_belanja?: unknown;
  jumlah_simpanan_lebaran?: unknown;
  isValid?: unknown;
  errorMessage?: unknown;
}

interface MemberLookupRow {
  id: string;
  nrp: string;
  nama: string;
  satker?: string | null;
}

interface DepositTypeLookupRow {
  id: string;
  code: string;
  name: string;
  usage_mode?: string | null;
}

interface ExistingAccountRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code?: string | null;
  balance: number;
  total_in_all_time?: number;
  total_out_all_time?: number;
  last_paid_period?: string | null;
  custom_monthly_rate?: number | null;
  status?: string | null;
  is_terminated?: number;
  monthly_summary_json?: string | null;
  yearly_summary_json?: string | null;
}

const SHORT_MONTHS = [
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

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function normalizeName(name?: unknown): string {
  return String(name ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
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

function isOpeningSummaryBucket(
  periodKey: string,
  bucket: DepositMonthlySummaryBucket,
  cutOffPeriodKey: string | null
): boolean {
  if (cutOffPeriodKey && periodKey < cutOffPeriodKey) return true;
  if (bucket.paid === false && bucket.in > 0) return true;
  if (bucket.refs?.some((r) => r.toUpperCase().startsWith('SALDO-AWAL'))) return true;
  return false;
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

function resolvePeriodKeyFromInputs(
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

function toSatkerSlug(satker: string): string {
  const slug = satker
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return slug || 'umum';
}

export const onRequestPost: AppPagesFunction = async ({ request, env, data }) => {
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const mode =
    typeof body.mode === 'string' ? body.mode.trim().toLowerCase() : 'salary_deduction';
  const rawRows = Array.isArray(body.rows)
    ? (body.rows as ImportRowInput[])
    : Array.isArray(body.items)
      ? (body.items as ImportRowInput[])
      : null;

  const hasMatrixOverwriteTargets =
    mode === 'matrix_overwrite' &&
    ((Array.isArray(body.overwrite_account_ids) && body.overwrite_account_ids.length > 0) ||
      (Array.isArray(body.overwrite_member_ids) && body.overwrite_member_ids.length > 0) ||
      (Array.isArray(body.delete_tx_ids) && body.delete_tx_ids.length > 0));

  if ((!rawRows || rawRows.length === 0) && !hasMatrixOverwriteTargets) {
    return jsonResponse({ error: 'Field rows/items wajib berupa array tidak kosong.' }, 400);
  }

  const rowsList = rawRows ?? [];

  const [membersRes, typesRes, existingAccountsRes] = await Promise.all([
    env.DB.prepare('SELECT id, nrp, nama, satker FROM anggota').all<MemberLookupRow>(),
    env.DB.prepare('SELECT id, code, name, usage_mode FROM deposit_types').all<DepositTypeLookupRow>(),
    env.DB.prepare(
      `SELECT
         id, member_id, deposit_type_id, deposit_type_code, balance,
         total_in_all_time, total_out_all_time, last_paid_period,
         custom_monthly_rate, status, is_terminated,
         monthly_summary_json, yearly_summary_json
       FROM member_deposits`
    ).all<ExistingAccountRow>(),
  ]);

  const memberById = new Map<string, MemberLookupRow>();
  const memberByNrp = new Map<string, MemberLookupRow>();
  const memberByNrpUpper = new Map<string, MemberLookupRow>();
  for (const m of membersRes.results ?? []) {
    memberById.set(m.id, m);
    memberByNrp.set(m.nrp.trim(), m);
    memberByNrpUpper.set(m.nrp.trim().toUpperCase(), m);
  }

  const depositTypesList = [...(typesRes.results ?? [])];
  const depositTypeById = new Map<string, DepositTypeLookupRow>();
  for (const dt of depositTypesList) {
    depositTypeById.set(dt.id, dt);
  }

  const accountByPair = new Map<string, string>();
  const existingAccountById = new Map<string, ExistingAccountRow>();
  for (const acc of existingAccountsRes.results ?? []) {
    accountByPair.set(`${acc.member_id}:${acc.deposit_type_id}`, acc.id);
    existingAccountById.set(acc.id, acc);
  }

  const stateByAccountId = new Map<string, DepositEngineState>();
  const isNewAccountId = new Set<string>();

  const getOrHydrateAccountState = (
    accountId: string,
    fallbackDepositType?: DepositTypeLookupRow
  ): DepositEngineState | undefined => {
    const cached = stateByAccountId.get(accountId);
    if (cached) return cached;
    const raw = existingAccountById.get(accountId);
    if (!raw) return undefined;
    const dt = fallbackDepositType ?? depositTypeById.get(raw.deposit_type_id);
    const state = hydrateDepositEngineState({
      ...raw,
      md_deposit_type_code: raw.deposit_type_code,
      dt_code: dt?.code ?? null,
      dt_usage_mode: dt?.usage_mode ?? null,
    });
    stateByAccountId.set(accountId, state);
    return state;
  };

  const ensureAccountState = (
    memberId: string,
    depositType: DepositTypeLookupRow,
    createAccountStmts: D1PreparedStatement[],
    nowIso: string
  ): { accountId: string; state: DepositEngineState; isNew: boolean } => {
    const pairKey = `${memberId}:${depositType.id}`;
    const existingId = accountByPair.get(pairKey);
    if (existingId) {
      const hydrated = getOrHydrateAccountState(existingId, depositType);
      if (hydrated) {
        return {
          accountId: existingId,
          state: hydrated,
          isNew: isNewAccountId.has(existingId),
        };
      }
    }

    const newAccountId = crypto.randomUUID();
    const typeCode = depositType.code.trim().toUpperCase();
    const usageMode = inferDepositUsageMode(typeCode, depositType.usage_mode);
    const state = createDepositEngineState({
      id: newAccountId,
      member_id: memberId,
      deposit_type_code: typeCode,
      usage_mode: usageMode,
    });

    accountByPair.set(pairKey, newAccountId);
    stateByAccountId.set(newAccountId, state);
    isNewAccountId.add(newAccountId);

    createAccountStmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO member_deposits (
           id, member_id, deposit_type_id, deposit_type_code, balance,
           total_in_all_time, total_out_all_time, last_paid_period, custom_monthly_rate,
           status, monthly_summary_json, yearly_summary_json, is_terminated,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, 0, 0, 0, NULL, NULL, 'ACTIVE', '{}', '{}', 0, ?, ?)`
      ).bind(newAccountId, memberId, depositType.id, typeCode, nowIso, nowIso)
    );

    return { accountId: newAccountId, state, isNew: true };
  };

  const nowIso = new Date().toISOString();

  // ============================================================================
  // MODE: opening_balance_sync (Upload Saldo Awal Simpanan + Cut-Off, Engine 2)
  // ============================================================================
  if (mode === 'opening_balance_sync') {
    const rawEffectiveDate =
      typeof body.effective_date === 'string'
        ? body.effective_date.trim()
        : typeof body.effectiveDate === 'string'
          ? body.effectiveDate.trim()
          : '';

    if (!isValidYmd(rawEffectiveDate)) {
      return jsonResponse(
        {
          error:
            'Tanggal aktif saldo awal wajib diisi dengan format YYYY-MM-DD yang valid.',
        },
        400
      );
    }

    const cutOffYear = Number(rawEffectiveDate.slice(0, 4));
    const cutOffMonth = Number(rawEffectiveDate.slice(5, 7));
    const cutOffPeriodKey = `${cutOffYear}-${String(cutOffMonth).padStart(2, '0')}`;
    const openingForYear = cutOffMonth > 1 ? cutOffYear : cutOffYear - 1;
    const openingForMonth = cutOffMonth > 1 ? cutOffMonth - 1 : 12;
    const openingPeriodKey = `${openingForYear}-${String(openingForMonth).padStart(2, '0')}`;
    const openingRef = `SALDO-AWAL-${openingPeriodKey}`;

    // Seed missing standard deposit types if needed
    const standardSpecs: Array<{
      code: string;
      aliases: string[];
      name: string;
      frequencyType: string;
      defaultAmount: number;
      canBeWithdrawn: 0 | 1;
      usageMode: DepositUsageMode;
    }> = [
      {
        code: 'SP',
        aliases: ['POKOK', 'SP'],
        name: 'Simpanan Pokok',
        frequencyType: 'one_time',
        defaultAmount: 100000,
        canBeWithdrawn: 0,
        usageMode: 'TIDAK_DITARIK',
      },
      {
        code: 'SW',
        aliases: ['WAJIB', 'SW'],
        name: 'Simpanan Wajib',
        frequencyType: 'monthly',
        defaultAmount: 50000,
        canBeWithdrawn: 0,
        usageMode: 'TIDAK_DITARIK',
      },
      {
        code: 'SB',
        aliases: ['BELANJA', 'SB'],
        name: 'Simpanan Belanja',
        frequencyType: 'monthly',
        defaultAmount: 25000,
        canBeWithdrawn: 0,
        usageMode: 'KHUSUS_BELANJA_POS',
      },
      {
        code: 'SL',
        aliases: ['LEBARAN', 'SL'],
        name: 'Simpanan Lebaran',
        frequencyType: 'monthly',
        defaultAmount: 30000,
        canBeWithdrawn: 1,
        usageMode: 'PENCAIRAN_MASSAL',
      },
    ];

    const seedTypeStatements: D1PreparedStatement[] = [];
    for (const spec of standardSpecs) {
      const existingType = findDepositTypeByHints(depositTypesList, '', spec.aliases[0]);
      if (!existingType) {
        const newTypeId = crypto.randomUUID();
        seedTypeStatements.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO deposit_types (
               id, code, name, frequency_type, default_amount, can_be_withdrawn, usage_mode, is_active, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
          ).bind(
            newTypeId,
            spec.code,
            spec.name,
            spec.frequencyType,
            spec.defaultAmount,
            spec.canBeWithdrawn,
            spec.usageMode,
            nowIso,
            nowIso
          )
        );
        const createdType: DepositTypeLookupRow = {
          id: newTypeId,
          code: spec.code,
          name: spec.name,
          usage_mode: spec.usageMode,
        };
        depositTypesList.push(createdType);
        depositTypeById.set(newTypeId, createdType);
      }
    }
    if (seedTypeStatements.length > 0) {
      const seedResults = await executeChunkedBatch(env.DB, seedTypeStatements, 40);
      const seededCount = seedResults.reduce((sum, r) => sum + Number(r.meta?.changes ?? 0), 0);
      if (seededCount > 0) {
        await bumpSyncVersion(env.DB, 'deposit_types');
      }
    }

    const typePokok = findDepositTypeByHints(depositTypesList, '', 'POKOK');
    const typeWajib = findDepositTypeByHints(depositTypesList, '', 'WAJIB');
    const typeBelanja = findDepositTypeByHints(depositTypesList, '', 'BELANJA');
    const typeLebaran = findDepositTypeByHints(depositTypesList, '', 'LEBARAN');

    // Validate all rows first before mutating D1
    for (const row of rowsList) {
      if (row.isValid === false) {
        return jsonResponse(
          {
            error:
              typeof row.errorMessage === 'string' && row.errorMessage.trim()
                ? row.errorMessage
                : `Data saldo awal untuk NRP ${String(row.nrp || '-')} tidak valid.`,
          },
          400
        );
      }

      const nrpKey = typeof row.nrp === 'string' ? row.nrp.trim() : '';
      const pokokAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_pokok, 0));
      const wajibAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_wajib, 0));
      const belanjaAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_belanja, 0));
      const lebaranAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_lebaran, 0));
      const rowTotal = pokokAmt + wajibAmt + belanjaAmt + lebaranAmt;

      if (rowTotal > 0) {
        const dbMember =
          memberByNrp.get(nrpKey) ?? memberByNrpUpper.get(nrpKey.toUpperCase());
        if (!dbMember) {
          return jsonResponse(
            {
              error: `NRP ${nrpKey} (${String(row.nama || '-')}) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!`,
            },
            400
          );
        }

        const excelName = typeof row.nama === 'string' ? row.nama.trim() : '';
        if (
          excelName &&
          dbMember.nama &&
          dbMember.nama.trim() !== '' &&
          normalizeName(excelName) !== normalizeName(dbMember.nama)
        ) {
          return jsonResponse(
            {
              error: `Nama tidak cocok! Di Excel tertulis '${excelName}', sedangkan di sistem untuk NRP ${nrpKey} terdaftar atas nama '${dbMember.nama}'.`,
            },
            400
          );
        }
      }
    }

    // Deduplicate validated rows by NRP (last-row wins)
    const dedupedOpeningMap = new Map<string, ImportRowInput>();
    const nonNrpRows: ImportRowInput[] = [];
    for (const row of rowsList) {
      const nrpKey = typeof row.nrp === 'string' ? row.nrp.trim() : '';
      if (nrpKey) {
        dedupedOpeningMap.set(nrpKey.toUpperCase(), row);
      } else {
        nonNrpRows.push(row);
      }
    }
    const effectiveOpeningRows = [...dedupedOpeningMap.values(), ...nonNrpRows];

    const createAccountStmts: D1PreparedStatement[] = [];
    const touchedAccountIds = new Set<string>();
    const skippedNrps: string[] = [];
    let updatedCount = 0;
    let totalAmount = 0;
    let importedCount = 0;

    for (const row of effectiveOpeningRows) {
      const nrpKey = typeof row.nrp === 'string' ? row.nrp.trim() : '';
      const member =
        memberByNrp.get(nrpKey) ?? memberByNrpUpper.get(nrpKey.toUpperCase());

      if (!member) {
        if (nrpKey) skippedNrps.push(nrpKey);
        continue;
      }

      const entries: Array<{ type: DepositTypeLookupRow | undefined; amount: number }> = [
        { type: typePokok, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_pokok, 0)) },
        { type: typeWajib, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_wajib, 0)) },
        { type: typeBelanja, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_belanja, 0)) },
        { type: typeLebaran, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_lebaran, 0)) },
      ];

      for (const entry of entries) {
        if (!entry.type) continue;

        const ensured = ensureAccountState(member.id, entry.type, createAccountStmts, nowIso);
        let state = ensured.state;

        // Reset pre-cutoff opening summary while preserving post-cutoff months (>= cutOffPeriodKey)
        const preservedMonthly: Record<string, DepositMonthlySummaryBucket> = {};
        for (const [pKey, bucket] of Object.entries(state.monthly_summary)) {
          if (pKey >= cutOffPeriodKey) {
            preservedMonthly[pKey] = {
              in: bucket.in,
              out: bucket.out,
              end_bal: bucket.end_bal,
              paid: bucket.paid,
              ...(bucket.refs ? { refs: [...bucket.refs] } : {}),
            };
          }
        }

        state = rebuildDepositSummaries({
          ...state,
          monthly_summary: preservedMonthly,
        });

        if (entry.amount > 0) {
          state = applyDepositIn(state, {
            amount: entry.amount,
            periodKey: openingPeriodKey,
            ref: openingRef,
            marksCompliancePaid: false,
          });
          totalAmount += entry.amount;
          importedCount += 1;
        }

        stateByAccountId.set(ensured.accountId, state);
        if (!ensured.isNew || entry.amount > 0) {
          touchedAccountIds.add(ensured.accountId);
        }
      }

      updatedCount += 1;
    }

    let memberDepositsChanged = 0;

    if (createAccountStmts.length > 0) {
      const createResults = await executeChunkedBatch(env.DB, createAccountStmts, 40);
      memberDepositsChanged += createResults.reduce(
        (sum, r) => sum + Number(r.meta?.changes ?? 0),
        0
      );
    }

    const updateStmts: D1PreparedStatement[] = [];
    for (const accId of touchedAccountIds) {
      const state = stateByAccountId.get(accId);
      if (state) {
        updateStmts.push(buildUpdateMemberDepositEngineStmt(env.DB, state, nowIso));
      }
    }
    const updateCountOnly = updateStmts.length;

    if (updateCountOnly > 0 || createAccountStmts.length > 0) {
      updateStmts.push(buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso));
    }

    if (updateStmts.length > 0) {
      const updateResults = await executeChunkedBatch(env.DB, updateStmts, 40);
      for (let i = 0; i < updateCountOnly; i += 1) {
        memberDepositsChanged += Number(updateResults[i]?.meta?.changes ?? 0);
      }
    }

    if (memberDepositsChanged > 0) {
      await bumpSyncVersion(env.DB, 'member_deposits');
    }

    await env.DB.prepare(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('initial_savings_effective_date', ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = excluded.updated_at
       WHERE system_settings.value IS NOT excluded.value`
    )
      .bind(rawEffectiveDate, nowIso)
      .run();

    await safeRecalculateDashboardMetrics(env.DB);

    return jsonResponse(
      {
        success: true,
        mode,
        updatedCount,
        skippedNrps,
        effectiveDate: rawEffectiveDate,
        importedCount,
        totalAmount,
      },
      200
    );
  }

  // ============================================================================
  // MODE: matrix_overwrite (Engine 2: Monthly Summary Overwrite without deposit_transactions)
  // ============================================================================
  if (mode === 'matrix_overwrite') {
    const defaultDtIdInput =
      typeof body.deposit_type_id === 'string' ? body.deposit_type_id.trim() : '';
    const defaultDtCodeInput =
      typeof body.deposit_type_code === 'string'
        ? body.deposit_type_code.trim().toUpperCase()
        : '';
    const defaultDepositType = findDepositTypeByHints(
      depositTypesList,
      defaultDtIdInput,
      defaultDtCodeInput
    );
    const defaultMemberIdInput =
      typeof body.member_id === 'string' ? body.member_id.trim() : '';
    const shouldRecordCashFlow = body.record_cash_flow === true;
    const preserveOpeningCutoff = body.preserve_opening_cutoff === true;
    const cashFlowCategory =
      typeof body.category === 'string' && body.category.trim()
        ? body.category.trim()
        : 'Setoran Simpanan';
    const topLevelBatchRef =
      (typeof body.batch_ref === 'string' && body.batch_ref.trim()) ||
      (typeof body.batchRef === 'string' && body.batchRef.trim()) ||
      (typeof body.reference_no === 'string' && body.reference_no.trim()) ||
      `MATRIX-${crypto.randomUUID().slice(0, 8)}`;

    let cutOffPeriodKey: string | null = null;
    if (preserveOpeningCutoff) {
      const settingRow = await env.DB.prepare(
        "SELECT value FROM system_settings WHERE key = 'initial_savings_effective_date' LIMIT 1"
      ).first<{ value?: string | null }>();
      if (settingRow?.value && /^\d{4}-\d{2}-\d{2}/.test(settingRow.value.trim())) {
        cutOffPeriodKey = settingRow.value.trim().slice(0, 7);
      }
    }

    const createAccountStmts: D1PreparedStatement[] = [];
    const accountsToOverwrite = new Set<string>();
    const touchedAccountIds = new Set<string>();
    const errors: string[] = [];
    let importedCount = 0;
    let totalAmount = 0;

    if (Array.isArray(body.overwrite_account_ids)) {
      for (const rawAccId of body.overwrite_account_ids) {
        if (typeof rawAccId === 'string' && rawAccId.trim()) {
          const accId = rawAccId.trim();
          if (existingAccountById.has(accId)) {
            accountsToOverwrite.add(accId);
            touchedAccountIds.add(accId);
            getOrHydrateAccountState(accId);
          }
        }
      }
    }

    if (Array.isArray(body.overwrite_member_ids) && defaultDepositType) {
      for (const rawMemId of body.overwrite_member_ids) {
        if (typeof rawMemId !== 'string' || !rawMemId.trim()) continue;
        const mId = rawMemId.trim();
        if (!memberById.has(mId)) continue;
        const ensured = ensureAccountState(mId, defaultDepositType, createAccountStmts, nowIso);
        accountsToOverwrite.add(ensured.accountId);
        touchedAccountIds.add(ensured.accountId);
      }
    }

    interface PreparedMatrixInsert {
      accountId: string;
      amount: number;
      periodMonth: number | null;
      periodYear: number | null;
      periodKey: string;
      transactionDate: string;
      referenceNo: string | null;
      description: string;
      category: string;
      isOpeningRow: boolean;
    }

    const preparedInserts: PreparedMatrixInsert[] = [];
    let minAffectedDate: string | null = null;

    for (let i = 0; i < rowsList.length; i++) {
      const row = rowsList[i];
      const amount = toIntRupiah(row.amount, 0);
      if (amount <= 0) continue;

      const explicitAccountId =
        typeof row.member_deposit_id === 'string' ? row.member_deposit_id.trim() : '';

      let accountId: string | undefined;
      let resolvedMember: MemberLookupRow | undefined;
      let resolvedDepositType: DepositTypeLookupRow | undefined;

      if (explicitAccountId && existingAccountById.has(explicitAccountId)) {
        const existingAcc = existingAccountById.get(explicitAccountId)!;
        accountId = existingAcc.id;
        resolvedMember = memberById.get(existingAcc.member_id);
        resolvedDepositType = findDepositTypeByHints(
          depositTypesList,
          existingAcc.deposit_type_id,
          ''
        );
        getOrHydrateAccountState(accountId, resolvedDepositType);
      } else {
        const memberIdInput =
          typeof row.member_id === 'string' && row.member_id.trim()
            ? row.member_id.trim()
            : defaultMemberIdInput;
        const nrpInput = typeof row.nrp === 'string' ? row.nrp.trim() : '';
        resolvedMember =
          (memberIdInput ? memberById.get(memberIdInput) : undefined) ??
          (nrpInput
            ? memberByNrp.get(nrpInput) ?? memberByNrpUpper.get(nrpInput.toUpperCase())
            : undefined);

        if (!resolvedMember) {
          errors.push(
            `Baris #${i + 1}: Anggota tidak ditemukan (${nrpInput || memberIdInput || '-'}).`
          );
          continue;
        }

        const dtIdInput =
          typeof row.deposit_type_id === 'string' ? row.deposit_type_id.trim() : '';
        const dtCodeInput =
          typeof row.deposit_type_code === 'string'
            ? row.deposit_type_code.trim().toUpperCase()
            : '';
        resolvedDepositType =
          findDepositTypeByHints(depositTypesList, dtIdInput, dtCodeInput) ??
          defaultDepositType;

        if (!resolvedDepositType) {
          errors.push(
            `Baris #${i + 1}: Jenis simpanan tidak ditemukan (${dtCodeInput || dtIdInput || '-'}).`
          );
          continue;
        }

        const ensured = ensureAccountState(
          resolvedMember.id,
          resolvedDepositType,
          createAccountStmts,
          nowIso
        );
        accountId = ensured.accountId;
      }

      touchedAccountIds.add(accountId);

      const rawYear = row.period_year ?? row.for_year;
      const rawMonth = row.period_month ?? row.for_month;
      const periodYear =
        rawYear !== undefined && rawYear !== null && rawYear !== ''
          ? Math.trunc(Number(rawYear))
          : null;
      const periodMonth =
        rawMonth !== undefined && rawMonth !== null && rawMonth !== ''
          ? Math.trunc(Number(rawMonth))
          : null;

      let transactionDate: string;
      if (periodYear && periodMonth && periodMonth >= 1 && periodMonth <= 12) {
        transactionDate = getEffectivePeriodDateIso(periodYear, periodMonth);
      } else if (
        typeof row.transaction_date === 'string' &&
        /^\d{4}-\d{2}-\d{2}/.test(row.transaction_date.trim())
      ) {
        transactionDate = row.transaction_date.trim().slice(0, 10);
      } else {
        transactionDate = getTodayJakartaIso();
      }

      const periodKey = resolvePeriodKeyFromInputs(periodYear, periodMonth, transactionDate);
      const periodDate =
        periodYear && periodMonth && periodMonth >= 1 && periodMonth <= 12
          ? `${periodYear}-${String(periodMonth).padStart(2, '0')}-01`
          : null;
      minAffectedDate = pickEarliestDate(
        minAffectedDate,
        transactionDate,
        typeof row.created_at === 'string' ? row.created_at : null,
        periodDate
      );

      const referenceNo =
        typeof row.reference_no === 'string' && row.reference_no.trim()
          ? row.reference_no.trim()
          : null;
      const description =
        typeof row.description === 'string' && row.description.trim()
          ? row.description.trim()
          : 'Import Matriks Buku Besar Excel';
      const rowCategory =
        typeof row.category === 'string' && row.category.trim()
          ? row.category.trim()
          : cashFlowCategory;

      preparedInserts.push({
        accountId,
        amount,
        periodMonth,
        periodYear,
        periodKey,
        transactionDate,
        referenceNo,
        description,
        category: rowCategory,
        isOpeningRow: isOpeningOrProtectedDescription(description),
      });
    }

    const cashFlowCleanupStmts: D1PreparedStatement[] = [];
    const explicitDeleteIds = Array.isArray(body.delete_tx_ids)
      ? Array.from(
          new Set(
            body.delete_tx_ids
              .map((id) => (typeof id === 'string' ? id.trim() : ''))
              .filter(Boolean)
          )
        )
      : [];

    // Handle read-only legacy delete_tx_ids subtraction without touching deposit_transactions
    if (explicitDeleteIds.length > 0) {
      for (let i = 0; i < explicitDeleteIds.length; i += 80) {
        const slice = explicitDeleteIds.slice(i, i + 80);
        const placeholders = slice.map(() => '?').join(', ');
        const [mdRes, cfRes] = await Promise.all([
          env.DB.prepare(
            `SELECT id, member_deposit_id, amount, transaction_type,
                    transaction_date, created_at, reference_no,
                    for_year, for_month, period_year, period_month
             FROM deposit_transactions
             WHERE id IN (${placeholders})`
          )
            .bind(...slice)
            .all<{
              id: string;
              member_deposit_id: string;
              amount: number;
              transaction_type: string | null;
              transaction_date: string | null;
              created_at: string | null;
              reference_no: string | null;
              for_year: number | null;
              for_month: number | null;
              period_year: number | null;
              period_month: number | null;
            }>(),
          env.DB.prepare(
            `SELECT id, reference_id, amount
             FROM cash_flow
             WHERE direction = 'in' AND reference_id IN (${placeholders})`
          )
            .bind(...slice)
            .all<{ id: string; reference_id: string; amount: number }>(),
        ]);

        for (const row of mdRes.results ?? []) {
          if (!row.member_deposit_id) continue;
          touchedAccountIds.add(row.member_deposit_id);
          const state = getOrHydrateAccountState(row.member_deposit_id);
          if (!state) continue;

          const pY = row.for_year ?? row.period_year;
          const pM = row.for_month ?? row.period_month;
          const periodKey = resolvePeriodKeyFromInputs(
            pY,
            pM,
            String(row.transaction_date || row.created_at || getTodayJakartaIso()).slice(0, 10)
          );
          const periodDate =
            pY !== null && pM !== null && pM >= 1 && pM <= 12
              ? `${pY}-${String(pM).padStart(2, '0')}-01`
              : null;
          minAffectedDate = pickEarliestDate(
            minAffectedDate,
            row.transaction_date,
            row.created_at,
            periodDate
          );

          const txType = String(row.transaction_type || 'deposit').trim().toLowerCase();
          const delAmount = toIntRupiah(row.amount, 0);
          if (txType === 'deposit' && delAmount > 0) {
            const bucket = state.monthly_summary[periodKey];
            if (bucket) {
              const nextIn = Math.max(0, bucket.in - delAmount);
              const nextMonthly = { ...state.monthly_summary };
              if (nextIn === 0 && bucket.out === 0) {
                delete nextMonthly[periodKey];
              } else {
                const stripRefs = new Set([row.id, row.reference_no].filter(Boolean));
                const nextRefs = bucket.refs
                  ? bucket.refs.filter((r) => !stripRefs.has(r))
                  : [];
                nextMonthly[periodKey] = {
                  in: nextIn,
                  out: bucket.out,
                  end_bal: bucket.end_bal,
                  paid: nextIn > 0 ? bucket.paid : false,
                  ...(nextRefs.length > 0 ? { refs: nextRefs } : {}),
                };
              }
              stateByAccountId.set(row.member_deposit_id, {
                ...state,
                monthly_summary: nextMonthly,
              });
            }
          }
        }

        for (const cf of cfRes.results ?? []) {
          cashFlowCleanupStmts.push(
            env.DB.prepare('DELETE FROM cash_flow WHERE id = ?').bind(cf.id)
          );
        }
      }
    }

    // Whole-account reset for explicit overwrite_account_ids / overwrite_member_ids
    for (const accId of accountsToOverwrite) {
      const state = stateByAccountId.get(accId);
      if (!state) continue;

      const nextMonthly: Record<string, DepositMonthlySummaryBucket> = {};
      for (const [pKey, bucket] of Object.entries(state.monthly_summary)) {
        minAffectedDate = pickEarliestDate(minAffectedDate, `${pKey}-01`);
        if (preserveOpeningCutoff && isOpeningSummaryBucket(pKey, bucket, cutOffPeriodKey)) {
          nextMonthly[pKey] = {
            in: bucket.in,
            out: bucket.out,
            end_bal: bucket.end_bal,
            paid: bucket.paid,
            ...(bucket.refs ? { refs: [...bucket.refs] } : {}),
          };
        } else if (bucket.out > 0) {
          nextMonthly[pKey] = {
            in: 0,
            out: bucket.out,
            end_bal: bucket.end_bal,
            paid: false,
          };
        }
      }
      stateByAccountId.set(accId, { ...state, monthly_summary: nextMonthly });
    }

    // Per-period reset when neither whole-account overwrite nor explicit delete_tx_ids was provided
    const clearedPerPeriodKeys = new Set<string>();
    const shouldClearTargetPeriods =
      explicitDeleteIds.length === 0 && accountsToOverwrite.size === 0;

    // Determine consolidated cash_flow refs per (batchRef, period)
    const distinctInsertPeriods = new Set<string>();
    for (const item of preparedInserts) {
      if (shouldRecordCashFlow && !item.isOpeningRow) {
        distinctInsertPeriods.add(item.periodKey);
      }
    }

    interface MatrixCashFlowGroup {
      referenceId: string;
      amount: number;
      category: string;
      periodYear: number | null;
      periodMonth: number | null;
      transactionDate: string;
      count: number;
    }

    const cashFlowGroups = new Map<string, MatrixCashFlowGroup>();

    for (const item of preparedInserts) {
      let state = stateByAccountId.get(item.accountId);
      if (!state) continue;

      if (shouldClearTargetPeriods) {
        const clearKey = `${item.accountId}:${item.periodKey}`;
        if (!clearedPerPeriodKeys.has(clearKey)) {
          clearedPerPeriodKeys.add(clearKey);
          const existingBucket = state.monthly_summary[item.periodKey];
          if (
            existingBucket &&
            !(
              preserveOpeningCutoff &&
              isOpeningSummaryBucket(item.periodKey, existingBucket, cutOffPeriodKey)
            )
          ) {
            const nextMonthly = { ...state.monthly_summary };
            if (existingBucket.out > 0) {
              nextMonthly[item.periodKey] = {
                in: 0,
                out: existingBucket.out,
                end_bal: existingBucket.end_bal,
                paid: false,
              };
            } else {
              delete nextMonthly[item.periodKey];
            }
            state = { ...state, monthly_summary: nextMonthly };
          }
        }
      }

      const cashFlowRef =
        distinctInsertPeriods.size > 1
          ? `${topLevelBatchRef}-${item.periodKey}`
          : topLevelBatchRef;

      state = applyDepositIn(state, {
        amount: item.amount,
        periodKey: item.periodKey,
        ref: item.referenceNo ?? cashFlowRef,
        marksCompliancePaid: !item.isOpeningRow,
      });
      stateByAccountId.set(item.accountId, state);

      if (shouldRecordCashFlow && !item.isOpeningRow) {
        const existingCf = cashFlowGroups.get(cashFlowRef);
        if (existingCf) {
          existingCf.amount += item.amount;
          existingCf.count += 1;
        } else {
          cashFlowGroups.set(cashFlowRef, {
            referenceId: cashFlowRef,
            amount: item.amount,
            category: item.category,
            periodYear: item.periodYear,
            periodMonth: item.periodMonth,
            transactionDate: item.transactionDate,
            count: 1,
          });
        }
      }

      importedCount += 1;
      totalAmount += item.amount;
    }

    // Recompute summaries for all touched accounts (ensures deletions-only also rebuild cleanly)
    for (const accId of touchedAccountIds) {
      const state = stateByAccountId.get(accId);
      if (state) {
        stateByAccountId.set(accId, rebuildDepositSummaries(state));
      }
    }

    let memberDepositsChanged = 0;

    if (createAccountStmts.length > 0) {
      const createResults = await executeChunkedBatch(env.DB, createAccountStmts, 40);
      memberDepositsChanged += createResults.reduce(
        (sum, r) => sum + Number(r.meta?.changes ?? 0),
        0
      );
    }

    const writeStmts: D1PreparedStatement[] = [];
    for (const accId of touchedAccountIds) {
      const state = stateByAccountId.get(accId);
      if (state) {
        writeStmts.push(buildUpdateMemberDepositEngineStmt(env.DB, state, nowIso));
      }
    }
    const accountUpdateCount = writeStmts.length;

    for (const cfGroup of cashFlowGroups.values()) {
      const prepared = await prepareUpsertConsolidatedCashFlowStmt(env.DB, {
        referenceId: cfGroup.referenceId,
        direction: 'in',
        amount: cfGroup.amount,
        category: cfGroup.category,
        description: `Impor Matriks Simpanan (${cfGroup.count} entri • Ref ${cfGroup.referenceId})`,
        periodYear: cfGroup.periodYear,
        periodMonth: cfGroup.periodMonth,
        transactionDate: cfGroup.transactionDate,
        createdBy: data.user.id,
        nowIso,
      });
      if (prepared.stmt) {
        writeStmts.push(prepared.stmt);
      }
    }

    writeStmts.push(...cashFlowCleanupStmts);

    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      writeStmts.push(dirtyStmt);
    }

    if (writeStmts.length > 0) {
      const writeResults = await executeChunkedBatch(env.DB, writeStmts, 40);
      for (let i = 0; i < accountUpdateCount; i += 1) {
        memberDepositsChanged += Number(writeResults[i]?.meta?.changes ?? 0);
      }
    }

    if (memberDepositsChanged > 0) {
      await bumpSyncVersion(env.DB, 'member_deposits');
    }

    await safeRecalculateDashboardMetrics(env.DB);

    return jsonResponse(
      {
        success: true,
        mode,
        importedCount,
        totalAmount,
        touchedAccountsCount: touchedAccountIds.size,
        failedCount: errors.length,
        errors,
      },
      200
    );
  }

  // ============================================================================
  // DEFAULT MODES: salary_deduction / opening_balance (Engine 2)
  // ============================================================================
  const recordCashFlow = body.record_cash_flow !== false;
  const cashFlowCategory =
    mode === 'opening_balance' ? 'SALDO_AWAL_SIMPANAN' : 'SIMPANAN';
  const topLevelBatchRef =
    (typeof body.batch_ref === 'string' && body.batch_ref.trim()) ||
    (typeof body.batchRef === 'string' && body.batchRef.trim()) ||
    (typeof body.reference_no === 'string' && body.reference_no.trim()) ||
    `BATCH-IMP-${crypto.randomUUID().slice(0, 8)}`;
  const topLevelSatker = normalizeSatker(body.satker);

  interface PreparedDefaultRow {
    accountId: string;
    amount: number;
    periodYear: number | null;
    periodMonth: number | null;
    periodKey: string;
    transactionDate: string;
    baseRef: string;
    satker: string | null;
    description: string;
    marksCompliancePaid: boolean;
  }

  const createAccountStmts: D1PreparedStatement[] = [];
  const preparedRows: PreparedDefaultRow[] = [];
  const errors: string[] = [];
  let minAffectedDate: string | null = null;

  for (let i = 0; i < rowsList.length; i++) {
    const row = rowsList[i];
    const amount = toIntRupiah(row.amount, 0);
    if (amount <= 0) continue;

    const memberIdInput = typeof row.member_id === 'string' ? row.member_id.trim() : '';
    const nrpInput = typeof row.nrp === 'string' ? row.nrp.trim() : '';
    const member =
      (memberIdInput ? memberById.get(memberIdInput) : undefined) ??
      (nrpInput
        ? memberByNrp.get(nrpInput) ?? memberByNrpUpper.get(nrpInput.toUpperCase())
        : undefined);

    if (!member) {
      errors.push(`Baris #${i + 1}: Anggota tidak ditemukan (${nrpInput || memberIdInput || '-'}).`);
      continue;
    }

    const dtIdInput = typeof row.deposit_type_id === 'string' ? row.deposit_type_id.trim() : '';
    const dtCodeInput =
      typeof row.deposit_type_code === 'string' ? row.deposit_type_code.trim().toUpperCase() : '';
    const depositType = findDepositTypeByHints(depositTypesList, dtIdInput, dtCodeInput);

    if (!depositType) {
      errors.push(
        `Baris #${i + 1}: Jenis simpanan tidak ditemukan (${dtCodeInput || dtIdInput || '-'}).`
      );
      continue;
    }

    const ensured = ensureAccountState(member.id, depositType, createAccountStmts, nowIso);

    const rawYear = row.period_year ?? row.for_year;
    const rawMonth = row.period_month ?? row.for_month;
    const periodYear =
      rawYear !== undefined && rawYear !== null && rawYear !== ''
        ? Math.trunc(Number(rawYear))
        : null;
    const periodMonth =
      rawMonth !== undefined && rawMonth !== null && rawMonth !== ''
        ? Math.trunc(Number(rawMonth))
        : null;

    let transactionDate: string;
    if (periodYear && periodMonth && periodMonth >= 1 && periodMonth <= 12) {
      transactionDate = getEffectivePeriodDateIso(periodYear, periodMonth);
    } else if (
      typeof row.transaction_date === 'string' &&
      /^\d{4}-\d{2}-\d{2}/.test(row.transaction_date.trim())
    ) {
      transactionDate = row.transaction_date.trim().slice(0, 10);
    } else {
      transactionDate = getTodayJakartaIso();
    }

    const periodKey = resolvePeriodKeyFromInputs(periodYear, periodMonth, transactionDate);
    const resolvedPeriodYear = periodYear ?? Number(periodKey.slice(0, 4));
    const resolvedPeriodMonth = periodMonth ?? Number(periodKey.slice(5, 7));

    const periodDate = `${resolvedPeriodYear}-${String(resolvedPeriodMonth).padStart(2, '0')}-01`;
    minAffectedDate = pickEarliestDate(minAffectedDate, transactionDate, periodDate);

    const referenceNo =
      typeof row.reference_no === 'string' && row.reference_no.trim()
        ? row.reference_no.trim()
        : null;
    const description =
      typeof row.description === 'string' && row.description.trim()
        ? row.description.trim()
        : mode === 'opening_balance'
          ? `Saldo Awal ${depositType.name} - ${member.nama}`
          : `Impor Potong Gaji ${depositType.name} - ${member.nama}`;
    const satker = normalizeSatker(row.satker ?? member.satker ?? topLevelSatker);
    const marksCompliancePaid =
      mode !== 'opening_balance' && !isOpeningOrProtectedDescription(description);

    preparedRows.push({
      accountId: ensured.accountId,
      amount,
      periodYear: resolvedPeriodYear,
      periodMonth: resolvedPeriodMonth,
      periodKey,
      transactionDate,
      baseRef: referenceNo ?? topLevelBatchRef,
      satker,
      description,
      marksCompliancePaid,
    });
  }

  // Group consolidated cash_flow keys by (baseRef, satker, periodKey)
  const satkersByBaseRef = new Map<string, Set<string>>();
  const periodsByBaseRef = new Map<string, Set<string>>();
  for (const r of preparedRows) {
    if (!recordCashFlow) continue;
    if (r.satker) {
      const sSet = satkersByBaseRef.get(r.baseRef) ?? new Set<string>();
      sSet.add(r.satker);
      satkersByBaseRef.set(r.baseRef, sSet);
    }
    const pSet = periodsByBaseRef.get(r.baseRef) ?? new Set<string>();
    pSet.add(r.periodKey);
    periodsByBaseRef.set(r.baseRef, pSet);
  }

  interface DefaultCashFlowGroup {
    referenceId: string;
    satkerLabel: string | null;
    periodYear: number;
    periodMonth: number;
    periodKey: string;
    amount: number;
    count: number;
  }

  const touchedAccountIds = new Set<string>();
  const cashFlowGroups = new Map<string, DefaultCashFlowGroup>();
  let importedCount = 0;
  let totalAmount = 0;

  for (const r of preparedRows) {
    let state = stateByAccountId.get(r.accountId);
    if (!state) continue;

    const satkerSet = satkersByBaseRef.get(r.baseRef);
    const periodSet = periodsByBaseRef.get(r.baseRef);
    const isMultiSatker = (satkerSet?.size ?? 0) > 1;
    const isMultiPeriod = (periodSet?.size ?? 0) > 1;

    let cfRef = r.baseRef;
    if (isMultiSatker && r.satker) {
      cfRef = `${cfRef}-${toSatkerSlug(r.satker)}`;
    }
    if (isMultiPeriod) {
      cfRef = `${cfRef}-${r.periodKey}`;
    }

    state = applyDepositIn(state, {
      amount: r.amount,
      periodKey: r.periodKey,
      ref: cfRef,
      marksCompliancePaid: r.marksCompliancePaid,
    });
    stateByAccountId.set(r.accountId, state);
    touchedAccountIds.add(r.accountId);

    if (recordCashFlow) {
      const existingCf = cashFlowGroups.get(cfRef);
      if (existingCf) {
        existingCf.amount += r.amount;
        existingCf.count += 1;
      } else {
        cashFlowGroups.set(cfRef, {
          referenceId: cfRef,
          satkerLabel: r.satker,
          periodYear: r.periodYear!,
          periodMonth: r.periodMonth!,
          periodKey: r.periodKey,
          amount: r.amount,
          count: 1,
        });
      }
    }

    importedCount += 1;
    totalAmount += r.amount;
  }

  if (createAccountStmts.length > 0) {
    await executeChunkedBatch(env.DB, createAccountStmts, 40);
  }

  const writeStmts: D1PreparedStatement[] = [];
  for (const accId of touchedAccountIds) {
    const state = stateByAccountId.get(accId);
    if (state) {
      writeStmts.push(buildUpdateMemberDepositEngineStmt(env.DB, state, nowIso));
    }
  }

  for (const cfGroup of cashFlowGroups.values()) {
    const satkerSuffix = cfGroup.satkerLabel ? ` Satker ${cfGroup.satkerLabel}` : '';
    const prefix = mode === 'opening_balance' ? 'Impor Saldo Awal' : 'Impor Potong Gaji';
    const prepared = await prepareUpsertConsolidatedCashFlowStmt(env.DB, {
      referenceId: cfGroup.referenceId,
      direction: 'in',
      amount: cfGroup.amount,
      category: cashFlowCategory,
      description: `${prefix}${satkerSuffix} (${cfGroup.count} baris • Periode ${cfGroup.periodKey} • Ref ${cfGroup.referenceId})`,
      periodYear: cfGroup.periodYear,
      periodMonth: cfGroup.periodMonth,
      transactionDate: getEffectivePeriodDateIso(cfGroup.periodYear, cfGroup.periodMonth),
      createdBy: data.user.id,
      nowIso,
    });
    if (prepared.stmt) {
      writeStmts.push(prepared.stmt);
    }
  }

  if (writeStmts.length > 0) {
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      writeStmts.push(dirtyStmt);
    }
    if (importedCount > 0) {
      writeStmts.push(buildBumpMemberDepositsSyncStmt(env.DB));
    }
    await executeChunkedBatch(env.DB, writeStmts, 40);
  } else if (importedCount > 0) {
    await bumpSyncVersion(env.DB, 'member_deposits');
  }

  await safeRecalculateDashboardMetrics(env.DB);

  return jsonResponse(
    {
      success: true,
      mode,
      importedCount,
      totalAmount,
      failedCount: errors.length,
      errors,
    },
    200
  );
};
