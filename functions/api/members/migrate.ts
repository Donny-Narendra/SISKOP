import { requireAdmin } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { safeRecalculateDashboardMetrics } from '../../lib/dashboardMetrics';
import { buildUpdateMemberDepositEngineStmt } from '../../lib/depositEngineD1';
import {
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import { toLoanD1Status } from '../../lib/loanEngineD1';
import { bumpSyncVersion } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';
import {
  applyDepositIn,
  createDepositEngineState,
  inferDepositUsageMode,
} from '../../../src/shared/engines/depositSummaryEngine';
import {
  addMonthsToPeriod,
  computeLoanInstallmentAmounts,
  getTermTargetAmount,
  rebuildLoanSummaries,
  type LoanEngineState,
  type LoanPaymentHistoryEntry,
} from '../../../src/shared/engines/loanScheduleEngine';

interface MigrationRowInput {
  nomor_referensi?: unknown;
  nrp?: unknown;
  nama?: unknown;
  satker?: unknown;
  tanggal_lahir?: unknown;
  bank_account_number?: unknown;
  membership_status?: unknown;
  tgl_awal_anggota?: unknown;
  jumlah_simpanan_pokok?: unknown;
  jumlah_simpanan_wajib?: unknown;
  jumlah_simpanan_belanja?: unknown;
  jumlah_simpanan_lebaran?: unknown;
  jumlah_pinjaman?: unknown;
  tgl_awal_pinjaman?: unknown;
  tenor?: unknown;
  sisa_pinjaman?: unknown;
  loan_type_id?: unknown;
}

interface ExistingMemberRow {
  id: string;
  nrp: string;
}

interface DepositTypeRow {
  id: string;
  code: string;
  name: string;
}

interface MemberDepositRow {
  id: string;
  member_id: string;
  deposit_type_id: string;
  deposit_type_code?: string | null;
}

interface ExistingLoanRow {
  id: string;
  member_id: string;
  loan_number: string | null;
  notes: string | null;
}

const VALID_MEMBERSHIP_STATUSES = new Set([
  'ACTIVE',
  'SUSPENDED',
  'PENDING_RESIGNED',
  'READY_TO_RESIGN',
  'RESIGNED',
  'BLOCKED',
]);

function normalizeOptionalString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  if (
    !trimmed ||
    trimmed === '-' ||
    trimmed.toLowerCase() === 'null' ||
    trimmed.toLowerCase() === 'undefined'
  ) {
    return null;
  }
  return trimmed;
}

function isValidYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    !Number.isNaN(dt.getTime()) &&
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function parseDateSafe(val: unknown): { isValid: boolean; date: Date; ymd: string; iso: string } | null {
  if (val === null || val === undefined) return null;
  const raw = String(val).trim();
  if (!raw || /^\d+$/.test(raw)) return null;

  const ymdMatch = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (ymdMatch) {
    const y = Number(ymdMatch[1]);
    const m = Number(ymdMatch[2]);
    const d = Number(ymdMatch[3]);
    const candidateYmd = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (isValidYmd(candidateYmd)) {
      const dt = new Date(Date.UTC(y, m - 1, d));
      return {
        isValid: true,
        date: dt,
        ymd: candidateYmd,
        iso: `${candidateYmd}T00:00:00.000Z`,
      };
    }
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const ymd = getTodayJakartaIso(parsed);
    return {
      isValid: true,
      date: parsed,
      ymd,
      iso: parsed.toISOString(),
    };
  }

  return null;
}

function resolveCanonicalAliases(codeOrKeyword: string): string[] {
  const upper = codeOrKeyword.trim().toUpperCase();
  if (upper === 'POKOK' || upper === 'SP') return ['POKOK', 'SP'];
  if (upper === 'WAJIB' || upper === 'SW') return ['WAJIB', 'SW'];
  if (upper === 'BELANJA' || upper === 'SB') return ['BELANJA', 'SB'];
  if (upper === 'LEBARAN' || upper === 'SL' || upper === 'SHR') {
    return ['LEBARAN', 'SL', 'SHR'];
  }
  return upper ? [upper] : [];
}

function findDepositType(types: DepositTypeRow[], keyword: string): DepositTypeRow | undefined {
  const aliases = resolveCanonicalAliases(keyword);
  for (const alias of aliases) {
    const byCode = types.find((t) => String(t.code || '').trim().toUpperCase() === alias);
    if (byCode) return byCode;
  }
  const lowerKw = keyword.trim().toLowerCase();
  return types.find((t) => {
    const name = String(t.name || '').toLowerCase();
    if (lowerKw === 'lebaran') return name.includes('lebaran') || name.includes('hari raya');
    return name.includes(lowerKw);
  });
}

function buildMigrationLoanEngineState(params: {
  id: string;
  memberId: string;
  loanTypeCode: string;
  nrp: string;
  principal: number;
  tenor: number;
  sisaPinjaman: number;
  loanTxYmd: string;
}): LoanEngineState {
  const { monthlyInstallment, lastInstallmentAmount } = computeLoanInstallmentAmounts(
    params.principal,
    params.tenor
  );
  const approvalPeriod = params.loanTxYmd.slice(0, 7);
  const firstDuePeriod = addMonthsToPeriod(approvalPeriod, 1);
  const alreadyPaid = Math.max(0, params.principal - params.sisaPinjaman);

  const paymentHistory: LoanPaymentHistoryEntry[] = [];
  if (alreadyPaid > 0) {
    let remainingToAllocate = alreadyPaid;
    let paidTerms = 0;
    for (let t = 1; t <= params.tenor; t += 1) {
      const termTarget = getTermTargetAmount(
        {
          principal_amount: params.principal,
          tenor_months: params.tenor,
          monthly_installment: monthlyInstallment,
          last_installment_amount: lastInstallmentAmount,
        },
        t
      );
      if (remainingToAllocate >= termTarget) {
        paidTerms = t;
        remainingToAllocate -= termTarget;
      } else {
        break;
      }
    }
    const toTerm = Math.max(1, Math.min(params.tenor, paidTerms > 0 ? paidTerms : 1));
    paymentHistory.push({
      ref: `MIG-${params.nrp}`,
      date: params.loanTxYmd,
      period: approvalPeriod,
      kind: 'REGULAR',
      from_term: 1,
      to_term: toTerm,
      amount: alreadyPaid,
      method: 'migration',
      notes: 'Migrasi Angsuran Lampau',
    });
  }

  const baseState: LoanEngineState = {
    id: params.id,
    member_id: params.memberId,
    loan_type_code: params.loanTypeCode,
    principal_amount: params.principal,
    tenor_months: params.tenor,
    approval_date: params.loanTxYmd,
    first_due_period: firstDuePeriod,
    monthly_installment: monthlyInstallment,
    last_installment_amount: lastInstallmentAmount,
    paid_terms_count: 0,
    paid_principal: 0,
    remaining_principal: params.principal,
    next_unpaid_period: firstDuePeriod,
    status: 'ACTIVE',
    closed_at: null,
    closed_reason: null,
    payment_history: paymentHistory,
    monthly_summary: {},
    yearly_summary: {},
  };

  return rebuildLoanSummaries(baseState, approvalPeriod);
}

export const onRequestPost: AppPagesFunction = async (context) => {
  if (!context.data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawRows = Array.isArray(body.rows)
    ? (body.rows as MigrationRowInput[])
    : Array.isArray(body.items)
      ? (body.items as MigrationRowInput[])
      : null;

  if (!rawRows) {
    return jsonResponse({ error: 'Field rows wajib berupa array.' }, 400);
  }

  if (rawRows.length === 0) {
    return jsonResponse({ success: true, processedCount: 0, errors: [] }, 200);
  }

  const actor = context.data.user;
  const nowIso = new Date().toISOString();
  const todayYmd = getTodayJakartaIso();

  // Deduplicate incoming rows by NRP (last-row wins) while collecting validation errors
  const dedupedRowsMap = new Map<string, MigrationRowInput>();
  const errors: string[] = [];
  for (let idx = 0; idx < rawRows.length; idx++) {
    const row = rawRows[idx];
    if (!row || typeof row !== 'object') {
      errors.push(`Baris #${idx + 1}: Format baris migrasi tidak valid.`);
      continue;
    }
    const nrp = typeof row.nrp === 'string' ? row.nrp.trim() : String(row.nrp ?? '').trim();
    const nama = typeof row.nama === 'string' ? row.nama.trim() : String(row.nama ?? '').trim();
    if (!nrp || !nama) {
      errors.push(`Baris #${idx + 1}: NRP dan Nama wajib diisi.`);
      continue;
    }
    dedupedRowsMap.set(nrp, row);
  }

  const uniqueRows = Array.from(dedupedRowsMap.values());
  if (uniqueRows.length === 0) {
    return jsonResponse({ success: true, processedCount: 0, errors }, 200);
  }

  const hasAnySavings = uniqueRows.some(
    (r) =>
      Math.max(0, toIntRupiah(r?.jumlah_simpanan_pokok, 0)) > 0 ||
      Math.max(0, toIntRupiah(r?.jumlah_simpanan_wajib, 0)) > 0 ||
      Math.max(0, toIntRupiah(r?.jumlah_simpanan_belanja, 0)) > 0 ||
      Math.max(0, toIntRupiah(r?.jumlah_simpanan_lebaran, 0)) > 0
  );
  const hasAnyLoans = uniqueRows.some((r) => toIntRupiah(r?.jumlah_pinjaman, 0) > 0);

  const memberUpsertSql = `INSERT INTO anggota (
       id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
       status, membership_status, tgl_awal_anggota, joined_at,
       bank_account_number, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(nrp) DO UPDATE SET
       nama = excluded.nama,
       membership_status = excluded.membership_status,
       status = excluded.status,
       nomor_referensi = COALESCE(excluded.nomor_referensi, anggota.nomor_referensi),
       satker = COALESCE(excluded.satker, anggota.satker),
       tanggal_lahir = COALESCE(excluded.tanggal_lahir, anggota.tanggal_lahir),
       bank_account_number = COALESCE(excluded.bank_account_number, anggota.bank_account_number),
       tgl_awal_anggota = COALESCE(excluded.tgl_awal_anggota, anggota.tgl_awal_anggota),
       created_at = CASE WHEN ? = 1 THEN excluded.created_at ELSE anggota.created_at END,
       updated_at = excluded.updated_at
     WHERE COALESCE(anggota.nama, '') != excluded.nama
       OR COALESCE(anggota.membership_status, '') != excluded.membership_status
       OR COALESCE(anggota.status, '') != excluded.status
       OR COALESCE(anggota.nomor_referensi, '') != COALESCE(excluded.nomor_referensi, anggota.nomor_referensi, '')
       OR COALESCE(anggota.satker, '') != COALESCE(excluded.satker, anggota.satker, '')
       OR COALESCE(anggota.tanggal_lahir, '') != COALESCE(excluded.tanggal_lahir, anggota.tanggal_lahir, '')
       OR COALESCE(anggota.bank_account_number, '') != COALESCE(excluded.bank_account_number, anggota.bank_account_number, '')
       OR COALESCE(anggota.tgl_awal_anggota, '') != COALESCE(excluded.tgl_awal_anggota, anggota.tgl_awal_anggota, '')
       OR (? = 1 AND COALESCE(anggota.created_at, '') != excluded.created_at)`;

  // FAST PATH: Pure master member import (0 savings & 0 loans) — 0 SELECTs, True Upsert + dirty-check, 0 audit_logs
  if (!hasAnySavings && !hasAnyLoans) {
    const fastStatements: D1PreparedStatement[] = [];
    for (const row of uniqueRows) {
      const nrp = typeof row.nrp === 'string' ? row.nrp.trim() : String(row.nrp ?? '').trim();
      const nama = typeof row.nama === 'string' ? row.nama.trim() : String(row.nama ?? '').trim();
      const rawStatus =
        typeof row.membership_status === 'string'
          ? row.membership_status.trim().toUpperCase()
          : 'ACTIVE';
      const membershipStatus = VALID_MEMBERSHIP_STATUSES.has(rawStatus) ? rawStatus : 'ACTIVE';
      const legacyStatus = membershipStatus === 'ACTIVE' ? 'aktif' : 'nonaktif';
      const nomorReferensi = normalizeOptionalString(row.nomor_referensi);
      const satker = normalizeSatker(row.satker);
      const tanggalLahir = normalizeOptionalString(row.tanggal_lahir);
      const bankAccountNumber = normalizeOptionalString(row.bank_account_number);
      const parsedTglAwal = parseDateSafe(row.tgl_awal_anggota);
      const tglAwalAnggota = parsedTglAwal
        ? parsedTglAwal.ymd
        : normalizeOptionalString(row.tgl_awal_anggota);
      const createdAtIso = parsedTglAwal ? parsedTglAwal.iso : nowIso;
      const hasParsedTglAwal = parsedTglAwal ? 1 : 0;

      fastStatements.push(
        context.env.DB.prepare(memberUpsertSql).bind(
          crypto.randomUUID(),
          nomorReferensi,
          nrp,
          nama,
          satker,
          tanggalLahir,
          legacyStatus,
          membershipStatus,
          tglAwalAnggota,
          createdAtIso,
          bankAccountNumber,
          createdAtIso,
          nowIso,
          hasParsedTglAwal,
          hasParsedTglAwal
        )
      );
    }

    if (fastStatements.length > 0) {
      const fastResults = await executeChunkedBatch(context.env.DB, fastStatements, 60);
      const memberChanges = fastResults.reduce(
        (sum, r) => sum + Number(r.meta?.changes ?? 0),
        0
      );
      if (memberChanges > 0) {
        await bumpSyncVersion(context.env.DB, 'anggota');
      }
      await safeRecalculateDashboardMetrics(context.env.DB);
    }

    return jsonResponse(
      {
        success: true,
        processedCount: uniqueRows.length,
        errors,
      },
      200
    );
  }

  // FULL MIGRATION PATH: Only query tables required by this chunk
  const [membersRes, depositTypesRes, memberDepositsRes, loanTypesRes, loansRes] =
    await Promise.all([
      context.env.DB.prepare('SELECT id, nrp FROM anggota').all<ExistingMemberRow>(),
      hasAnySavings
        ? context.env.DB.prepare('SELECT id, code, name FROM deposit_types').all<DepositTypeRow>()
        : Promise.resolve({ results: [] as DepositTypeRow[] }),
      hasAnySavings
        ? context.env.DB.prepare(
            'SELECT id, member_id, deposit_type_id, deposit_type_code FROM member_deposits'
          ).all<MemberDepositRow>()
        : Promise.resolve({ results: [] as MemberDepositRow[] }),
      hasAnyLoans
        ? context.env.DB.prepare(
            'SELECT id, code, name, is_active FROM loan_types ORDER BY is_active DESC, code ASC'
          ).all<{ id: string; code: string; name: string; is_active: number }>()
        : Promise.resolve({ results: [] as { id: string; code: string; name: string; is_active: number }[] }),
      hasAnyLoans
        ? context.env.DB.prepare(
            'SELECT id, member_id, loan_number, notes FROM loans'
          ).all<ExistingLoanRow>()
        : Promise.resolve({ results: [] as ExistingLoanRow[] }),
    ]);

  const depositTypesList = [...(depositTypesRes.results ?? [])];

  // Ensure standard 4 deposit types exist in D1 so fresh environments never silently drop savings
  const standardDepositSpecs = [
    {
      code: 'SP',
      keyword: 'POKOK',
      name: 'Simpanan Pokok',
      frequencyType: 'one_time',
      defaultAmount: 100000,
      canBeWithdrawn: 0,
    },
    {
      code: 'SW',
      keyword: 'WAJIB',
      name: 'Simpanan Wajib',
      frequencyType: 'monthly',
      defaultAmount: 50000,
      canBeWithdrawn: 0,
    },
    {
      code: 'SB',
      keyword: 'BELANJA',
      name: 'Simpanan Belanja',
      frequencyType: 'monthly',
      defaultAmount: 25000,
      canBeWithdrawn: 1,
    },
    {
      code: 'SL',
      keyword: 'LEBARAN',
      name: 'Simpanan Lebaran',
      frequencyType: 'monthly',
      defaultAmount: 30000,
      canBeWithdrawn: 1,
    },
  ];

  const seedStatements: D1PreparedStatement[] = [];
  const depositSeedIndices: number[] = [];
  let loanSeedIndex: number | null = null;
  if (hasAnySavings) {
    for (const spec of standardDepositSpecs) {
      if (!findDepositType(depositTypesList, spec.keyword)) {
        const newTypeId = crypto.randomUUID();
        depositSeedIndices.push(seedStatements.length);
        seedStatements.push(
          context.env.DB.prepare(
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
  }

  let defaultLoanTypeId =
    (loanTypesRes.results ?? []).find((lt) => Number(lt.is_active) === 1)?.id ??
    loanTypesRes.results?.[0]?.id ??
    null;

  if (!defaultLoanTypeId && hasAnyLoans) {
    defaultLoanTypeId = crypto.randomUUID();
    loanSeedIndex = seedStatements.length;
    seedStatements.push(
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO loan_types (
           id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
         ) VALUES (?, 'REGULER', 'Pinjaman Reguler', 24, 'CASH_ZERO_INTEREST', 0, 1, ?, ?)`
      ).bind(defaultLoanTypeId, nowIso, nowIso)
    );
  }

  if (seedStatements.length > 0) {
    const seedResults = await executeChunkedBatch(context.env.DB, seedStatements, 60);
    if (depositSeedIndices.some((idx) => Number(seedResults[idx]?.meta?.changes ?? 0) > 0)) {
      await bumpSyncVersion(context.env.DB, 'deposit_types');
    }
    if (loanSeedIndex !== null && Number(seedResults[loanSeedIndex]?.meta?.changes ?? 0) > 0) {
      await bumpSyncVersion(context.env.DB, 'loan_types');
    }
  }

  const typePokok = findDepositType(depositTypesList, 'POKOK');
  const typeWajib = findDepositType(depositTypesList, 'WAJIB');
  const typeBelanja = findDepositType(depositTypesList, 'BELANJA');
  const typeLebaran = findDepositType(depositTypesList, 'LEBARAN');

  const memberIdByNrp = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberIdByNrp.set(m.nrp.trim(), m.id);
  }

  const depositTypeCodeById = new Map<string, string>();
  for (const dt of depositTypesList) {
    depositTypeCodeById.set(dt.id, String(dt.code || '').trim().toUpperCase());
  }

  const loanTypeCodeById = new Map<string, string>();
  for (const lt of loanTypesRes.results ?? []) {
    loanTypeCodeById.set(lt.id, String(lt.code || '').trim().toUpperCase());
  }
  if (defaultLoanTypeId && !loanTypeCodeById.has(defaultLoanTypeId)) {
    loanTypeCodeById.set(defaultLoanTypeId, 'REGULER');
  }

  const accountByPair = new Map<string, string>();
  const accountsByMember = new Map<string, { id: string; depositTypeId: string; code: string }[]>();
  for (const acc of memberDepositsRes.results ?? []) {
    accountByPair.set(`${acc.member_id}:${acc.deposit_type_id}`, acc.id);
    const list = accountsByMember.get(acc.member_id) ?? [];
    list.push({
      id: acc.id,
      depositTypeId: acc.deposit_type_id,
      code:
        String(acc.deposit_type_code || '').trim().toUpperCase() ||
        depositTypeCodeById.get(acc.deposit_type_id) ||
        '',
    });
    accountsByMember.set(acc.member_id, list);
  }

  const loansByMember = new Map<string, ExistingLoanRow[]>();
  const loanIdByNumber = new Map<string, string>();
  for (const loan of loansRes.results ?? []) {
    const list = loansByMember.get(loan.member_id) ?? [];
    list.push(loan);
    loansByMember.set(loan.member_id, list);
    if (loan.loan_number) {
      loanIdByNumber.set(loan.loan_number.trim().toUpperCase(), loan.id);
    }
  }

  const statements: D1PreparedStatement[] = [];
  const memberStmtIndices: number[] = [];
  const depositStmtIndices: number[] = [];
  const loanStmtIndices: number[] = [];
  let processedCount = 0;
  let minAffectedDate: string | null = null;
  let hasHistoricalOverwrite = false;

  for (const row of uniqueRows) {
    const nrp = typeof row.nrp === 'string' ? row.nrp.trim() : String(row.nrp ?? '').trim();
    const nama = typeof row.nama === 'string' ? row.nama.trim() : String(row.nama ?? '').trim();

    const rawStatus =
      typeof row.membership_status === 'string'
        ? row.membership_status.trim().toUpperCase()
        : 'ACTIVE';
    const membershipStatus = VALID_MEMBERSHIP_STATUSES.has(rawStatus) ? rawStatus : 'ACTIVE';
    const legacyStatus = membershipStatus === 'ACTIVE' ? 'aktif' : 'nonaktif';

    const nomorReferensi = normalizeOptionalString(row.nomor_referensi);
    const satker = normalizeSatker(row.satker);
    const tanggalLahir = normalizeOptionalString(row.tanggal_lahir);
    const bankAccountNumber = normalizeOptionalString(row.bank_account_number);
    const parsedTglAwal = parseDateSafe(row.tgl_awal_anggota);
    const tglAwalAnggota = parsedTglAwal ? parsedTglAwal.ymd : normalizeOptionalString(row.tgl_awal_anggota);
    const createdAtIso = parsedTglAwal ? parsedTglAwal.iso : nowIso;
    const txDateYmd = parsedTglAwal ? parsedTglAwal.ymd : todayYmd;
    const hasParsedTglAwal = parsedTglAwal ? 1 : 0;

    let memberId = memberIdByNrp.get(nrp);
    if (!memberId) {
      memberId = crypto.randomUUID();
      memberIdByNrp.set(nrp, memberId);
    }

    memberStmtIndices.push(statements.length);
    statements.push(
      context.env.DB.prepare(memberUpsertSql).bind(
        memberId,
        nomorReferensi,
        nrp,
        nama,
        satker,
        tanggalLahir,
        legacyStatus,
        membershipStatus,
        tglAwalAnggota,
        createdAtIso,
        bankAccountNumber,
        createdAtIso,
        nowIso,
        hasParsedTglAwal,
        hasParsedTglAwal
      )
    );

    // -------------------------------------------------------------------------
    // B. Setup Member Deposits via Engine 2 ("1 Baris + JSON", 0 legacy tables)
    // -------------------------------------------------------------------------
    const pokokAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_pokok, 0));
    const wajibAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_wajib, 0));
    const belanjaAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_belanja, 0));
    const lebaranAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_lebaran, 0));
    const hasPositiveSavings =
      pokokAmt > 0 || wajibAmt > 0 || belanjaAmt > 0 || lebaranAmt > 0;

    const existingMemberAccounts = [...(accountsByMember.get(memberId) ?? [])];
    if (hasPositiveSavings && existingMemberAccounts.length > 0) {
      hasHistoricalOverwrite = true;
    }

    const depositTypesNeeded = [
      { type: typePokok, amount: pokokAmt, isRoutine: false },
      { type: typeWajib, amount: wajibAmt, isRoutine: true },
      { type: typeBelanja, amount: belanjaAmt, isRoutine: true },
      { type: typeLebaran, amount: lebaranAmt, isRoutine: true },
    ];

    const migrationPeriodKey = txDateYmd.slice(0, 7);
    const updatedDepositAccountIds = new Set<string>();

    for (const item of depositTypesNeeded) {
      if (!item.type?.id) continue;

      const typeCode = String(item.type.code || '').trim().toUpperCase();
      const usageMode = inferDepositUsageMode(typeCode);
      const pairKey = `${memberId}:${item.type.id}`;
      let accountId = accountByPair.get(pairKey);
      const isNewAccount = !accountId;

      if (!accountId) {
        accountId = crypto.randomUUID();
        accountByPair.set(pairKey, accountId);
        const list = accountsByMember.get(memberId) ?? [];
        list.push({ id: accountId, depositTypeId: item.type.id, code: typeCode });
        accountsByMember.set(memberId, list);
      }

      if (item.amount > 0) {
        minAffectedDate = pickEarliestDate(minAffectedDate, txDateYmd);
      }

      let nextState = createDepositEngineState({
        id: accountId,
        member_id: memberId,
        deposit_type_code: typeCode,
        usage_mode: usageMode,
      });

      if (item.amount > 0) {
        nextState = applyDepositIn(nextState, {
          amount: item.amount,
          periodKey: migrationPeriodKey,
          ref: `MIG-${nrp}-${typeCode}`,
          marksCompliancePaid: item.isRoutine,
        });
      }

      if (isNewAccount) {
        depositStmtIndices.push(statements.length);
        statements.push(
          context.env.DB.prepare(
            `INSERT OR IGNORE INTO member_deposits (
               id, member_id, deposit_type_id, deposit_type_code,
               balance, total_in_all_time, total_out_all_time, last_paid_period,
               status, is_terminated, monthly_summary_json, yearly_summary_json,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?, ?, ?, ?)`
          ).bind(
            accountId,
            memberId,
            item.type.id,
            typeCode,
            nextState.balance,
            nextState.total_in_all_time,
            nextState.total_out_all_time,
            nextState.last_paid_period,
            JSON.stringify(nextState.monthly_summary),
            JSON.stringify(nextState.yearly_summary),
            nowIso,
            nowIso
          )
        );
        updatedDepositAccountIds.add(accountId);
      } else if (hasPositiveSavings) {
        depositStmtIndices.push(statements.length);
        statements.push(buildUpdateMemberDepositEngineStmt(context.env.DB, nextState, nowIso));
        updatedDepositAccountIds.add(accountId);
      }
    }

    if (hasPositiveSavings && existingMemberAccounts.length > 0) {
      for (const existingAcc of existingMemberAccounts) {
        if (updatedDepositAccountIds.has(existingAcc.id)) continue;
        const emptyState = createDepositEngineState({
          id: existingAcc.id,
          member_id: memberId,
          deposit_type_code: existingAcc.code,
          usage_mode: inferDepositUsageMode(existingAcc.code),
        });
        depositStmtIndices.push(statements.length);
        statements.push(buildUpdateMemberDepositEngineStmt(context.env.DB, emptyState, nowIso));
      }
    }

    // -------------------------------------------------------------------------
    // C. Setup Migration Loans via Engine 1 ("1 Baris + JSON", 0 legacy tables)
    // -------------------------------------------------------------------------
    const jumlahPinjaman = Math.max(0, toIntRupiah(row.jumlah_pinjaman, 0));
    const resolvedLoanTypeId =
      typeof row.loan_type_id === 'string' && row.loan_type_id.trim()
        ? row.loan_type_id.trim()
        : defaultLoanTypeId;

    if (jumlahPinjaman > 0 && resolvedLoanTypeId) {
      const targetLoanNumber = `PINJ-MIGRASI-${nrp}`;
      const existingLoans = loansByMember.get(memberId) ?? [];
      const migLoanIds = new Set<string>();

      for (const l of existingLoans) {
        const ln = String(l.loan_number || '').toUpperCase();
        const notes = String(l.notes || '').toUpperCase();
        if (
          ln.startsWith('PINJ-MIGRASI-') ||
          ln.startsWith('LOAN-MIG-') ||
          notes.includes('MIGRASI')
        ) {
          migLoanIds.add(l.id);
        }
      }

      const conflictingByNumber = loanIdByNumber.get(targetLoanNumber.toUpperCase());
      if (conflictingByNumber) {
        migLoanIds.add(conflictingByNumber);
      }

      if (migLoanIds.size > 0) {
        hasHistoricalOverwrite = true;
      }
      for (const oldLoanId of migLoanIds) {
        statements.push(
          context.env.DB.prepare('DELETE FROM cash_flow WHERE reference_id = ?').bind(oldLoanId)
        );
        loanStmtIndices.push(statements.length);
        statements.push(
          context.env.DB.prepare('DELETE FROM loans WHERE id = ?').bind(oldLoanId)
        );
      }

      const rawTglPinj = row.tgl_awal_pinjaman;
      const parsedTglPinj = parseDateSafe(rawTglPinj);
      const validDisbursedDate = parsedTglPinj ? parsedTglPinj.date : new Date();
      const disbursedIso = validDisbursedDate.toISOString();
      const loanTxYmd = parsedTglPinj ? parsedTglPinj.ymd : todayYmd;
      minAffectedDate = pickEarliestDate(minAffectedDate, loanTxYmd);

      const tenor = Math.max(1, Math.trunc(Number(row.tenor || 1)));
      const sisaPinjaman = Math.max(
        0,
        Math.min(jumlahPinjaman, toIntRupiah(row.sisa_pinjaman, 0))
      );
      const rawTglLabel =
        rawTglPinj !== null && rawTglPinj !== undefined && String(rawTglPinj).trim()
          ? String(rawTglPinj).trim()
          : '-';
      const loanNotes = parsedTglPinj
        ? `Migrasi Pinjaman Awal (Sisa: Rp ${sisaPinjaman})`
        : `Migrasi Pinjaman Awal (Sisa: Rp ${sisaPinjaman}) (Nilai asli tgl/siklus Excel: "${rawTglLabel}")`;

      const newLoanId = crypto.randomUUID();
      const resolvedLoanTypeCode = loanTypeCodeById.get(resolvedLoanTypeId) || 'REGULER';
      const engineState = buildMigrationLoanEngineState({
        id: newLoanId,
        memberId,
        loanTypeCode: resolvedLoanTypeCode,
        nrp,
        principal: jumlahPinjaman,
        tenor,
        sisaPinjaman,
        loanTxYmd,
      });
      const d1LoanStatus = toLoanD1Status(engineState.status);

      loanIdByNumber.set(targetLoanNumber.toUpperCase(), newLoanId);
      loansByMember.set(memberId, [
        ...existingLoans.filter((l) => !migLoanIds.has(l.id)),
        { id: newLoanId, member_id: memberId, loan_number: targetLoanNumber, notes: loanNotes },
      ]);

      loanStmtIndices.push(statements.length);
      statements.push(
        context.env.DB.prepare(
          `INSERT INTO loans (
             id, loan_number, member_id, loan_type_id, loan_type_code,
             purpose, amount, principal_amount, cost_price, markup_amount,
             tenor, agreed_tenor_months, monthly_target, planned_installment_amount,
             first_due_period, monthly_installment, last_installment_amount,
             paid_terms_count, paid_principal, remaining_principal, next_unpaid_period,
             sisa_pinjaman, status, closed_at, closed_reason,
             payment_history_json, monthly_summary_json, yearly_summary_json,
             start_date, transaction_date, disbursed_at, applied_at,
             notes, created_at, updated_at
           ) VALUES (
             ?, ?, ?, ?, ?,
             ?, ?, ?, ?, 0,
             ?, ?, ?, ?,
             ?, ?, ?,
             ?, ?, ?, ?,
             ?, ?, ?, ?,
             ?, ?, ?,
             ?, ?, ?, ?,
             ?, ?, ?
           )`
        ).bind(
          newLoanId,
          targetLoanNumber,
          memberId,
          resolvedLoanTypeId,
          resolvedLoanTypeCode,
          loanNotes,
          jumlahPinjaman,
          jumlahPinjaman,
          jumlahPinjaman,
          tenor,
          tenor,
          engineState.monthly_installment,
          engineState.monthly_installment,
          engineState.first_due_period,
          engineState.monthly_installment,
          engineState.last_installment_amount,
          engineState.paid_terms_count,
          engineState.paid_principal,
          engineState.remaining_principal,
          engineState.next_unpaid_period,
          engineState.remaining_principal,
          d1LoanStatus,
          engineState.closed_at,
          engineState.closed_reason,
          JSON.stringify(engineState.payment_history),
          JSON.stringify(engineState.monthly_summary),
          JSON.stringify(engineState.yearly_summary),
          loanTxYmd,
          loanTxYmd,
          disbursedIso,
          disbursedIso,
          loanNotes,
          nowIso,
          nowIso
        )
      );
    }

    processedCount += 1;
  }

  if (statements.length > 0) {
    const dirtyStmt = hasHistoricalOverwrite
      ? buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso)
      : buildMarkFiscalMonthDirtyStmt(context.env.DB, minAffectedDate, nowIso);
    if (dirtyStmt) {
      statements.push(dirtyStmt);
    }
    const fullResults = await executeChunkedBatch(context.env.DB, statements, 60);
    if (memberStmtIndices.some((idx) => Number(fullResults[idx]?.meta?.changes ?? 0) > 0)) {
      await bumpSyncVersion(context.env.DB, 'anggota');
    }
    if (depositStmtIndices.some((idx) => Number(fullResults[idx]?.meta?.changes ?? 0) > 0)) {
      await bumpSyncVersion(context.env.DB, 'member_deposits');
    }
    if (loanStmtIndices.some((idx) => Number(fullResults[idx]?.meta?.changes ?? 0) > 0)) {
      await bumpSyncVersion(context.env.DB, 'active_loans');
    }
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  return jsonResponse(
    {
      success: true,
      processedCount,
      errors,
    },
    200
  );
};
