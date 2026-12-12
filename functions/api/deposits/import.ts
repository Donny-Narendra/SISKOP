import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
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
}

interface DepositTypeLookupRow {
  id: string;
  code: string;
  name: string;
}

interface ExistingAccountRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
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

function buildRecalculateBalanceStatements(
  db: D1Database,
  accountIds: Iterable<string>,
  nowIso: string
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const accId of accountIds) {
    if (!accId) continue;
    statements.push(
      db
        .prepare(
          `UPDATE member_deposits
           SET balance = MAX(
             0,
             COALESCE(
               (SELECT SUM(
                  CASE WHEN LOWER(dt.transaction_type) = 'deposit' THEN dt.amount ELSE -dt.amount END
                )
                FROM deposit_transactions dt
                WHERE dt.member_deposit_id = member_deposits.id),
               0
             )
           ),
           updated_at = ?
           WHERE id = ?
             AND COALESCE(balance, 0) != MAX(
               0,
               COALESCE(
                 (SELECT SUM(
                    CASE WHEN LOWER(dt.transaction_type) = 'deposit' THEN dt.amount ELSE -dt.amount END
                  )
                  FROM deposit_transactions dt
                  WHERE dt.member_deposit_id = member_deposits.id),
                 0
               )
             )`
        )
        .bind(nowIso, accId)
    );
  }
  return statements;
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
    env.DB.prepare('SELECT id, nrp, nama FROM anggota').all<MemberLookupRow>(),
    env.DB.prepare('SELECT id, code, name FROM deposit_types').all<DepositTypeLookupRow>(),
    env.DB.prepare('SELECT id, member_id, deposit_type_id FROM member_deposits').all<ExistingAccountRow>(),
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

  const accountByPair = new Map<string, string>();
  const accountById = new Map<string, ExistingAccountRow>();
  for (const acc of existingAccountsRes.results ?? []) {
    accountByPair.set(`${acc.member_id}:${acc.deposit_type_id}`, acc.id);
    accountById.set(acc.id, acc);
  }

  const nowIso = new Date().toISOString();

  // ============================================================================
  // MODE: opening_balance_sync (Upload Saldo Awal Simpanan + Cut-Off)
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
    const openingForYear = cutOffMonth > 1 ? cutOffYear : cutOffYear - 1;
    const openingForMonth = cutOffMonth > 1 ? cutOffMonth - 1 : 12;
    const openingDescription = `Saldo Awal Cut-Off (s/d ${SHORT_MONTHS[openingForMonth - 1]} ${openingForYear})`;
    const openingTxDate = getEffectivePeriodDateIso(openingForYear, openingForMonth);
    const cutOffIso = `${rawEffectiveDate}T00:00:00.000Z`;

    // Seed missing standard deposit types if needed
    const standardSpecs = [
      {
        code: 'SP',
        aliases: ['POKOK', 'SP'],
        name: 'Simpanan Pokok',
        frequencyType: 'one_time',
        defaultAmount: 100000,
        canBeWithdrawn: 0,
      },
      {
        code: 'SW',
        aliases: ['WAJIB', 'SW'],
        name: 'Simpanan Wajib',
        frequencyType: 'monthly',
        defaultAmount: 50000,
        canBeWithdrawn: 0,
      },
      {
        code: 'SB',
        aliases: ['BELANJA', 'SB'],
        name: 'Simpanan Belanja',
        frequencyType: 'monthly',
        defaultAmount: 25000,
        canBeWithdrawn: 1,
      },
      {
        code: 'SL',
        aliases: ['LEBARAN', 'SL'],
        name: 'Simpanan Lebaran',
        frequencyType: 'monthly',
        defaultAmount: 30000,
        canBeWithdrawn: 1,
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
               id, code, name, frequency_type, default_amount, can_be_withdrawn, is_active, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
          ).bind(
            newTypeId,
            spec.code,
            spec.name,
            spec.frequencyType,
            spec.defaultAmount,
            spec.canBeWithdrawn,
            nowIso,
            nowIso
          )
        );
        depositTypesList.push({ id: newTypeId, code: spec.code, name: spec.name });
      }
    }
    if (seedTypeStatements.length > 0) {
      const seedResults = await executeChunkedBatch(env.DB, seedTypeStatements, 60);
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

    // Deduplicate validated rows by NRP (last-row wins) to avoid duplicate D1 writes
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
    const deleteStmts: D1PreparedStatement[] = [];
    const insertStmts: D1PreparedStatement[] = [];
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

      const entries = [
        { typeId: typePokok?.id, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_pokok, 0)) },
        { typeId: typeWajib?.id, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_wajib, 0)) },
        { typeId: typeBelanja?.id, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_belanja, 0)) },
        { typeId: typeLebaran?.id, amount: Math.max(0, toIntRupiah(row.jumlah_simpanan_lebaran, 0)) },
      ];

      for (const entry of entries) {
        if (!entry.typeId) continue;

        const pairKey = `${member.id}:${entry.typeId}`;
        let accountId = accountByPair.get(pairKey);
        if (!accountId) {
          accountId = crypto.randomUUID();
          accountByPair.set(pairKey, accountId);
          createAccountStmts.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO member_deposits (
                 id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
               ) VALUES (?, ?, ?, 0, 0, ?, ?)`
            ).bind(accountId, member.id, entry.typeId, nowIso, nowIso)
          );
        }

        touchedAccountIds.add(accountId);

        // Clean overwrite: remove previous opening/cut-off/migration/pre-cutoff entries
        deleteStmts.push(
          env.DB.prepare(
            `DELETE FROM cash_flow
             WHERE reference_id IN (
               SELECT id FROM deposit_transactions
               WHERE member_deposit_id = ?
                 AND (
                   LOWER(COALESCE(description, '')) LIKE '%saldo awal%'
                   OR LOWER(COALESCE(description, '')) LIKE '%migrasi%'
                   OR LOWER(COALESCE(description, '')) LIKE '%cut-off%'
                   OR (
                     COALESCE(period_year, for_year) IS NOT NULL
                     AND (
                       COALESCE(period_year, for_year) < ?
                       OR (
                         COALESCE(period_year, for_year) = ?
                         AND COALESCE(period_month, for_month) IS NOT NULL
                         AND COALESCE(period_month, for_month) < ?
                       )
                     )
                   )
                 )
             )`
          ).bind(accountId, cutOffYear, cutOffYear, cutOffMonth),
          env.DB.prepare(
            `DELETE FROM deposit_transactions
             WHERE member_deposit_id = ?
               AND (
                 LOWER(COALESCE(description, '')) LIKE '%saldo awal%'
                 OR LOWER(COALESCE(description, '')) LIKE '%migrasi%'
                 OR LOWER(COALESCE(description, '')) LIKE '%cut-off%'
                 OR (
                   COALESCE(period_year, for_year) IS NOT NULL
                   AND (
                     COALESCE(period_year, for_year) < ?
                     OR (
                       COALESCE(period_year, for_year) = ?
                       AND COALESCE(period_month, for_month) IS NOT NULL
                       AND COALESCE(period_month, for_month) < ?
                     )
                   )
                 )
               )`
          ).bind(accountId, cutOffYear, cutOffYear, cutOffMonth)
        );

        if (entry.amount > 0) {
          const txId = crypto.randomUUID();
          insertStmts.push(
            env.DB.prepare(
              `INSERT INTO deposit_transactions (
                 id, member_deposit_id, amount, transaction_type,
                 for_month, for_year, period_month, period_year,
                 transaction_date, payment_method, description, created_by, created_at
               ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, 'saldo_awal', ?, ?, ?)`
            ).bind(
              txId,
              accountId,
              entry.amount,
              openingForMonth,
              openingForYear,
              openingForMonth,
              openingForYear,
              openingTxDate,
              openingDescription,
              data.user.id,
              cutOffIso
            )
          );
          totalAmount += entry.amount;
          importedCount += 1;
        }
      }

      updatedCount += 1;
    }

    if (createAccountStmts.length > 0) {
      await executeChunkedBatch(env.DB, createAccountStmts, 60);
    }
    if (deleteStmts.length > 0) {
      await executeChunkedBatch(env.DB, deleteStmts, 60);
    }
    if (insertStmts.length > 0) {
      await executeChunkedBatch(env.DB, insertStmts, 60);
    }

    const recalcStmts = buildRecalculateBalanceStatements(env.DB, touchedAccountIds, nowIso);
    const dirtyAllStmt = buildMarkAllFiscalMonthsDirtyStmt(env.DB, nowIso);
    if (recalcStmts.length > 0) {
      recalcStmts.push(dirtyAllStmt);
      await executeChunkedBatch(env.DB, recalcStmts, 60);
    } else if (deleteStmts.length > 0 || insertStmts.length > 0) {
      await dirtyAllStmt.run();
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
  // MODE: matrix_overwrite (Strict Clean Overwrite per Account or Explicit IDs)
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

    const createAccountStatements: D1PreparedStatement[] = [];
    const deleteStatements: D1PreparedStatement[] = [];
    const insertStatements: D1PreparedStatement[] = [];
    const accountsToOverwrite = new Set<string>();
    const touchedAccountIds = new Set<string>();
    const errors: string[] = [];
    let importedCount = 0;
    let totalAmount = 0;

    // Register explicit overwrite targets
    if (Array.isArray(body.overwrite_account_ids)) {
      for (const rawAccId of body.overwrite_account_ids) {
        if (typeof rawAccId === 'string' && rawAccId.trim()) {
          const accId = rawAccId.trim();
          accountsToOverwrite.add(accId);
          touchedAccountIds.add(accId);
        }
      }
    }

    if (Array.isArray(body.overwrite_member_ids) && defaultDepositType) {
      for (const rawMemId of body.overwrite_member_ids) {
        if (typeof rawMemId !== 'string' || !rawMemId.trim()) continue;
        const mId = rawMemId.trim();
        if (!memberById.has(mId)) continue;
        const pairKey = `${mId}:${defaultDepositType.id}`;
        let accId = accountByPair.get(pairKey);
        if (!accId) {
          accId = crypto.randomUUID();
          accountByPair.set(pairKey, accId);
          createAccountStatements.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO member_deposits (
                 id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
               ) VALUES (?, ?, ?, 0, 0, ?, ?)`
            ).bind(accId, mId, defaultDepositType.id, nowIso, nowIso)
          );
        }
        accountsToOverwrite.add(accId);
        touchedAccountIds.add(accId);
      }
    }

    interface PreparedMatrixInsert {
      accountId: string;
      amount: number;
      periodMonth: number | null;
      periodYear: number | null;
      transactionDate: string;
      paymentMethod: string;
      referenceNo: string | null;
      description: string;
      notes: string | null;
      createdAt: string;
      category: string;
    }

    const preparedInserts: PreparedMatrixInsert[] = [];
    let minAffectedDate: string | null = null;

    for (let i = 0; i < rowsList.length; i++) {
      const row = rowsList[i];
      const amount = toIntRupiah(row.amount, 0);
      if (amount <= 0) {
        continue;
      }

      const explicitAccountId =
        typeof row.member_deposit_id === 'string' ? row.member_deposit_id.trim() : '';

      let accountId: string | undefined;
      let resolvedMember: MemberLookupRow | undefined;
      let resolvedDepositType: DepositTypeLookupRow | undefined;

      if (explicitAccountId && accountById.has(explicitAccountId)) {
        const existingAcc = accountById.get(explicitAccountId)!;
        accountId = existingAcc.id;
        resolvedMember = memberById.get(existingAcc.member_id);
        resolvedDepositType = findDepositTypeByHints(
          depositTypesList,
          existingAcc.deposit_type_id,
          ''
        );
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

        const pairKey = `${resolvedMember.id}:${resolvedDepositType.id}`;
        accountId = accountByPair.get(pairKey);
        if (!accountId) {
          accountId = crypto.randomUUID();
          accountByPair.set(pairKey, accountId);
          createAccountStatements.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO member_deposits (
                 id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
               ) VALUES (?, ?, ?, 0, 0, ?, ?)`
            ).bind(accountId, resolvedMember.id, resolvedDepositType.id, nowIso, nowIso)
          );
        }
      }

      accountsToOverwrite.add(accountId);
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

      const paymentMethod =
        typeof row.payment_method === 'string' && row.payment_method.trim()
          ? row.payment_method.trim()
          : 'tunai';
      const referenceNo =
        typeof row.reference_no === 'string' && row.reference_no.trim()
          ? row.reference_no.trim()
          : null;
      const description =
        typeof row.description === 'string' && row.description.trim()
          ? row.description.trim()
          : 'Import Matriks Buku Besar Excel';
      const notes =
        typeof row.notes === 'string' && row.notes.trim() ? row.notes.trim() : null;
      const createdAt =
        typeof row.created_at === 'string' && row.created_at.trim()
          ? row.created_at.trim()
          : nowIso;
      const rowCategory =
        typeof row.category === 'string' && row.category.trim()
          ? row.category.trim()
          : cashFlowCategory;

      preparedInserts.push({
        accountId,
        amount,
        periodMonth,
        periodYear,
        transactionDate,
        paymentMethod,
        referenceNo,
        description,
        notes,
        createdAt,
        category: rowCategory,
      });
    }

    // Determine deletions: explicit delete_tx_ids takes precedence so caller can protect cut-off/settled history
    if (Array.isArray(body.delete_tx_ids)) {
      const explicitDeleteIds = Array.from(
        new Set(
          body.delete_tx_ids
            .map((id) => (typeof id === 'string' ? id.trim() : ''))
            .filter(Boolean)
        )
      );
      if (explicitDeleteIds.length > 0) {
        for (let i = 0; i < explicitDeleteIds.length; i += 80) {
          const slice = explicitDeleteIds.slice(i, i + 80);
          const placeholders = slice.map(() => '?').join(', ');
          const mdRes = await env.DB.prepare(
            `SELECT member_deposit_id, transaction_date, created_at,
                    for_year, for_month, period_year, period_month
             FROM deposit_transactions
             WHERE id IN (${placeholders})`
          )
            .bind(...slice)
            .all<{
              member_deposit_id: string;
              transaction_date: string | null;
              created_at: string | null;
              for_year: number | null;
              for_month: number | null;
              period_year: number | null;
              period_month: number | null;
            }>();
          for (const row of mdRes.results ?? []) {
            if (row.member_deposit_id) {
              touchedAccountIds.add(row.member_deposit_id);
            }
            const pY = row.for_year ?? row.period_year;
            const pM = row.for_month ?? row.period_month;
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
          }
        }
        for (const delId of explicitDeleteIds) {
          deleteStatements.push(
            env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(delId),
            env.DB.prepare('DELETE FROM deposit_transactions WHERE id = ?').bind(delId)
          );
        }
      }
    } else if (preserveOpeningCutoff) {
      const accIdsArr = Array.from(accountsToOverwrite);
      for (let i = 0; i < accIdsArr.length; i += 80) {
        const slice = accIdsArr.slice(i, i + 80);
        const placeholders = slice.map(() => '?').join(', ');
        const existingTxRes = await env.DB.prepare(
          `SELECT id, transaction_type, description, transaction_date, created_at,
                  for_year, for_month, period_year, period_month
           FROM deposit_transactions
           WHERE member_deposit_id IN (${placeholders})`
        )
          .bind(...slice)
          .all<{
            id: string;
            transaction_type: string | null;
            description: string | null;
            transaction_date: string | null;
            created_at: string | null;
            for_year: number | null;
            for_month: number | null;
            period_year: number | null;
            period_month: number | null;
          }>();

        for (const tx of existingTxRes.results ?? []) {
          const txType = String(tx.transaction_type || '').trim().toLowerCase();
          if (txType !== 'deposit') continue;
          if (isOpeningOrProtectedDescription(tx.description)) continue;
          const pY = tx.for_year ?? tx.period_year;
          const pM = tx.for_month ?? tx.period_month;
          const periodDate =
            pY !== null && pM !== null && pM >= 1 && pM <= 12
              ? `${pY}-${String(pM).padStart(2, '0')}-01`
              : null;
          minAffectedDate = pickEarliestDate(
            minAffectedDate,
            tx.transaction_date,
            tx.created_at,
            periodDate
          );
          deleteStatements.push(
            env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(tx.id),
            env.DB.prepare('DELETE FROM deposit_transactions WHERE id = ?').bind(tx.id)
          );
        }
      }
    } else {
      const accIdsArr = Array.from(accountsToOverwrite);
      for (let i = 0; i < accIdsArr.length; i += 80) {
        const slice = accIdsArr.slice(i, i + 80);
        const placeholders = slice.map(() => '?').join(', ');
        const minRes = await env.DB.prepare(
          `SELECT
             MIN(COALESCE(NULLIF(substr(transaction_date, 1, 10), ''), substr(created_at, 1, 10))) AS min_tx_date,
             MIN(
               CASE
                 WHEN COALESCE(for_year, period_year) IS NOT NULL
                   AND COALESCE(for_month, period_month) BETWEEN 1 AND 12
                 THEN printf('%04d-%02d-01', CAST(COALESCE(for_year, period_year) AS INTEGER), CAST(COALESCE(for_month, period_month) AS INTEGER))
               END
             ) AS min_period_date
           FROM deposit_transactions
           WHERE member_deposit_id IN (${placeholders})`
        )
          .bind(...slice)
          .first<{ min_tx_date: string | null; min_period_date: string | null }>();
        minAffectedDate = pickEarliestDate(
          minAffectedDate,
          minRes?.min_tx_date,
          minRes?.min_period_date
        );
      }
      for (const accId of accountsToOverwrite) {
        deleteStatements.push(
          env.DB.prepare(
            `DELETE FROM cash_flow
             WHERE reference_id IN (
               SELECT id FROM deposit_transactions WHERE member_deposit_id = ?
             )`
          ).bind(accId),
          env.DB.prepare('DELETE FROM deposit_transactions WHERE member_deposit_id = ?').bind(
            accId
          )
        );
      }
    }

    for (const item of preparedInserts) {
      const periodDate =
        item.periodYear && item.periodMonth && item.periodMonth >= 1 && item.periodMonth <= 12
          ? `${item.periodYear}-${String(item.periodMonth).padStart(2, '0')}-01`
          : null;
      minAffectedDate = pickEarliestDate(
        minAffectedDate,
        item.transactionDate,
        item.createdAt,
        periodDate
      );
      const txId = crypto.randomUUID();
      insertStatements.push(
        env.DB.prepare(
          `INSERT INTO deposit_transactions (
             id, member_deposit_id, amount, transaction_type,
             for_month, for_year, period_month, period_year,
             transaction_date, payment_method, reference_no,
             description, notes, created_by, created_at
           ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          txId,
          item.accountId,
          item.amount,
          item.periodMonth,
          item.periodYear,
          item.periodMonth,
          item.periodYear,
          item.transactionDate,
          item.paymentMethod,
          item.referenceNo,
          item.description,
          item.notes,
          data.user.id,
          item.createdAt
        )
      );

      if (shouldRecordCashFlow && !isOpeningOrProtectedDescription(item.description)) {
        insertStatements.push(
          env.DB.prepare(
            `INSERT INTO cash_flow (
               id, direction, amount, category, reference_id, description,
               transaction_date, created_by, created_at
             ) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            crypto.randomUUID(),
            item.amount,
            item.category,
            txId,
            item.description,
            item.transactionDate,
            data.user.id,
            item.createdAt
          )
        );
      }

      importedCount += 1;
      totalAmount += item.amount;
    }

    if (createAccountStatements.length > 0) {
      await executeChunkedBatch(env.DB, createAccountStatements, 60);
    }
    if (deleteStatements.length > 0) {
      await executeChunkedBatch(env.DB, deleteStatements, 60);
    }
    if (insertStatements.length > 0) {
      await executeChunkedBatch(env.DB, insertStatements, 60);
    }

    const recalcStmts = buildRecalculateBalanceStatements(env.DB, touchedAccountIds, nowIso);
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      recalcStmts.push(dirtyStmt);
    }
    if (recalcStmts.length > 0) {
      await executeChunkedBatch(env.DB, recalcStmts, 60);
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
  // DEFAULT MODES: salary_deduction / opening_balance
  // ============================================================================
  const recordCashFlow = body.record_cash_flow !== false;
  const cashFlowCategory =
    mode === 'opening_balance' ? 'SALDO_AWAL_SIMPANAN' : 'SIMPANAN';
  const defaultPaymentMethod =
    mode === 'opening_balance' ? 'saldo_awal' : 'potong_gaji';

  const createAccountStatements: D1PreparedStatement[] = [];
  const txStatements: D1PreparedStatement[] = [];
  const errors: string[] = [];
  let importedCount = 0;
  let totalAmount = 0;
  let minAffectedDate: string | null = null;

  for (let i = 0; i < rowsList.length; i++) {
    const row = rowsList[i];
    const amount = toIntRupiah(row.amount, 0);
    if (amount <= 0) {
      continue;
    }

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

    const pairKey = `${member.id}:${depositType.id}`;
    let accountId = accountByPair.get(pairKey);
    if (!accountId) {
      accountId = crypto.randomUUID();
      accountByPair.set(pairKey, accountId);
      createAccountStatements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO member_deposits (
             id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
           ) VALUES (?, ?, ?, 0, 0, ?, ?)`
        ).bind(accountId, member.id, depositType.id, nowIso, nowIso)
      );
    }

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

    const periodDate =
      periodYear && periodMonth && periodMonth >= 1 && periodMonth <= 12
        ? `${periodYear}-${String(periodMonth).padStart(2, '0')}-01`
        : null;
    minAffectedDate = pickEarliestDate(minAffectedDate, transactionDate, periodDate);

    const paymentMethod =
      typeof row.payment_method === 'string' && row.payment_method.trim()
        ? row.payment_method.trim()
        : defaultPaymentMethod;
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
    const notes =
      typeof row.notes === 'string' && row.notes.trim() ? row.notes.trim() : null;

    const txId = crypto.randomUUID();

    txStatements.push(
      env.DB.prepare(
        'UPDATE member_deposits SET balance = balance + ?, updated_at = ? WHERE id = ?'
      ).bind(amount, nowIso, accountId),
      env.DB.prepare(
        `INSERT INTO deposit_transactions (
           id, member_deposit_id, amount, transaction_type,
           for_month, for_year, period_month, period_year,
           transaction_date, payment_method, reference_no,
           description, notes, created_by, created_at
         ) VALUES (?, ?, ?, 'deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        txId,
        accountId,
        amount,
        periodMonth,
        periodYear,
        periodMonth,
        periodYear,
        transactionDate,
        paymentMethod,
        referenceNo,
        description,
        notes,
        data.user.id,
        nowIso
      )
    );

    if (recordCashFlow) {
      txStatements.push(
        env.DB.prepare(
          `INSERT INTO cash_flow (
             id, direction, amount, category, reference_id, description,
             transaction_date, created_by, created_at
           ) VALUES (?, 'in', ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          amount,
          cashFlowCategory,
          txId,
          description,
          transactionDate,
          data.user.id,
          nowIso
        )
      );
    }

    importedCount += 1;
    totalAmount += amount;
  }

  if (createAccountStatements.length > 0) {
    await executeChunkedBatch(env.DB, createAccountStatements, 60);
  }
  if (txStatements.length > 0) {
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      txStatements.push(dirtyStmt);
    }
    await executeChunkedBatch(env.DB, txStatements, 60);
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
