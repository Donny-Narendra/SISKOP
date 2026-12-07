import { requireAdmin, writeAuditLog } from '../../lib/audit';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getEffectivePeriodDateIso,
  getTodayJakartaIso,
  normalizeSatker,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import type { AppPagesFunction } from '../../lib/types';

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

function extractYearMonthFromDueDate(dueDate: string): { year: number; month: number } | null {
  const match = dueDate.trim().match(/^(\d{4})-(\d{1,2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

interface GeneratedSchedule {
  period_number: number;
  due_date: string;
  target_amount: number;
  paid_amount: number;
  status: 'paid' | 'partial' | 'unpaid';
}

function buildMigrationSchedules(
  principal: number,
  tenor: number,
  remainingBalance: number,
  startDate: Date
): GeneratedSchedule[] {
  if (principal <= 0 || tenor <= 0) return [];

  const safeRemaining = Math.max(0, Math.min(principal, remainingBalance));
  const monthlyInstallment = Math.round(principal / tenor);
  let alreadyPaid = Math.max(0, principal - safeRemaining);

  const schedules: GeneratedSchedule[] = [];
  const baseYear = startDate.getUTCFullYear();
  const baseMonth = startDate.getUTCMonth();
  const baseDay = startDate.getUTCDate();

  for (let i = 0; i < tenor; i++) {
    const targetAmount =
      i === tenor - 1
        ? principal - monthlyInstallment * (tenor - 1)
        : monthlyInstallment;

    const targetMonthOffset = baseMonth + (i + 1);
    const targetYear = baseYear + Math.floor(targetMonthOffset / 12);
    const targetMonth = ((targetMonthOffset % 12) + 12) % 12;
    const maxDayInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const targetDay = Math.min(baseDay, maxDayInMonth);

    const dueDate = `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;

    let paidAmount = 0;
    let status: 'paid' | 'partial' | 'unpaid' = 'unpaid';
    if (alreadyPaid >= targetAmount) {
      paidAmount = targetAmount;
      status = 'paid';
      alreadyPaid -= targetAmount;
    } else if (alreadyPaid > 0) {
      paidAmount = alreadyPaid;
      status = 'partial';
      alreadyPaid = 0;
    }

    schedules.push({
      period_number: i + 1,
      due_date: dueDate,
      target_amount: targetAmount,
      paid_amount: paidAmount,
      status,
    });
  }

  return schedules;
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

  const [membersRes, depositTypesRes, memberDepositsRes, loanTypesRes, loansRes] =
    await Promise.all([
      context.env.DB.prepare('SELECT id, nrp FROM anggota').all<ExistingMemberRow>(),
      context.env.DB.prepare('SELECT id, code, name FROM deposit_types').all<DepositTypeRow>(),
      context.env.DB.prepare(
        'SELECT id, member_id, deposit_type_id FROM member_deposits'
      ).all<MemberDepositRow>(),
      context.env.DB.prepare(
        'SELECT id, code, name, is_active FROM loan_types ORDER BY is_active DESC, code ASC'
      ).all<{ id: string; code: string; name: string; is_active: number }>(),
      context.env.DB.prepare(
        'SELECT id, member_id, loan_number, notes FROM loans'
      ).all<ExistingLoanRow>(),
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
  for (const spec of standardDepositSpecs) {
    if (!findDepositType(depositTypesList, spec.keyword)) {
      const newTypeId = crypto.randomUUID();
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

  let defaultLoanTypeId =
    (loanTypesRes.results ?? []).find((lt) => Number(lt.is_active) === 1)?.id ??
    loanTypesRes.results?.[0]?.id ??
    null;

  const hasAnyLoanInPayload = rawRows.some((r) => toIntRupiah(r?.jumlah_pinjaman, 0) > 0);
  if (!defaultLoanTypeId && hasAnyLoanInPayload) {
    defaultLoanTypeId = crypto.randomUUID();
    seedStatements.push(
      context.env.DB.prepare(
        `INSERT OR IGNORE INTO loan_types (
           id, code, name, max_duration_months, financing_scheme, default_markup_percent, is_active, created_at, updated_at
         ) VALUES (?, 'REGULER', 'Pinjaman Reguler', 24, 'CASH_ZERO_INTEREST', 0, 1, ?, ?)`
      ).bind(defaultLoanTypeId, nowIso, nowIso)
    );
  }

  if (seedStatements.length > 0) {
    await executeChunkedBatch(context.env.DB, seedStatements, 40);
  }

  const typePokok = findDepositType(depositTypesList, 'POKOK');
  const typeWajib = findDepositType(depositTypesList, 'WAJIB');
  const typeBelanja = findDepositType(depositTypesList, 'BELANJA');
  const typeLebaran = findDepositType(depositTypesList, 'LEBARAN');

  const memberIdByNrp = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberIdByNrp.set(m.nrp.trim(), m.id);
  }

  const accountByPair = new Map<string, string>();
  const accountsByMember = new Map<string, string[]>();
  for (const acc of memberDepositsRes.results ?? []) {
    accountByPair.set(`${acc.member_id}:${acc.deposit_type_id}`, acc.id);
    const list = accountsByMember.get(acc.member_id) ?? [];
    list.push(acc.id);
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
  const errors: string[] = [];
  let processedCount = 0;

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

    let memberId = memberIdByNrp.get(nrp);
    if (memberId) {
      const setClauses: string[] = [
        'nama = ?',
        'membership_status = ?',
        'status = ?',
        'updated_at = ?',
      ];
      const bindings: unknown[] = [nama, membershipStatus, legacyStatus, nowIso];
      const dirtyConditions: string[] = [
        "COALESCE(nama, '') != ?",
        "COALESCE(membership_status, '') != ?",
        "COALESCE(status, '') != ?",
      ];
      const dirtyBindings: unknown[] = [nama, membershipStatus, legacyStatus];

      if (nomorReferensi !== null) {
        setClauses.push('nomor_referensi = ?');
        bindings.push(nomorReferensi);
        dirtyConditions.push("COALESCE(nomor_referensi, '') != ?");
        dirtyBindings.push(nomorReferensi);
      }
      if (satker !== null) {
        setClauses.push('satker = ?');
        bindings.push(satker);
        dirtyConditions.push("COALESCE(satker, '') != ?");
        dirtyBindings.push(satker);
      }
      if (tanggalLahir !== null) {
        setClauses.push('tanggal_lahir = ?');
        bindings.push(tanggalLahir);
        dirtyConditions.push("COALESCE(tanggal_lahir, '') != ?");
        dirtyBindings.push(tanggalLahir);
      }
      if (bankAccountNumber !== null) {
        setClauses.push('bank_account_number = ?');
        bindings.push(bankAccountNumber);
        dirtyConditions.push("COALESCE(bank_account_number, '') != ?");
        dirtyBindings.push(bankAccountNumber);
      }
      if (tglAwalAnggota !== null) {
        setClauses.push('tgl_awal_anggota = ?');
        bindings.push(tglAwalAnggota);
        dirtyConditions.push("COALESCE(tgl_awal_anggota, '') != ?");
        dirtyBindings.push(tglAwalAnggota);
      }
      if (parsedTglAwal) {
        setClauses.push('created_at = ?');
        bindings.push(parsedTglAwal.iso);
        dirtyConditions.push("COALESCE(created_at, '') != ?");
        dirtyBindings.push(parsedTglAwal.iso);
      }

      bindings.push(memberId, ...dirtyBindings);
      statements.push(
        context.env.DB.prepare(
          `UPDATE anggota SET ${setClauses.join(', ')} WHERE id = ? AND (${dirtyConditions.join(' OR ')})`
        ).bind(...bindings)
      );
    } else {
      memberId = crypto.randomUUID();
      memberIdByNrp.set(nrp, memberId);

      statements.push(
        context.env.DB.prepare(
          `INSERT INTO anggota (
             id, nomor_referensi, nrp, nama, satker, tanggal_lahir,
             status, membership_status, tgl_awal_anggota, joined_at,
             bank_account_number, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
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
          nowIso
        )
      );
    }

    // -------------------------------------------------------------------------
    // B. Setup Member Deposits & Clean-Overwrite Transactions (As-Is)
    // -------------------------------------------------------------------------
    const pokokAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_pokok, 0));
    const wajibAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_wajib, 0));
    const belanjaAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_belanja, 0));
    const lebaranAmt = Math.max(0, toIntRupiah(row.jumlah_simpanan_lebaran, 0));
    const hasPositiveSavings =
      pokokAmt > 0 || wajibAmt > 0 || belanjaAmt > 0 || lebaranAmt > 0;

    const existingMemberAccIds = [...(accountsByMember.get(memberId) ?? [])];
    if (hasPositiveSavings && existingMemberAccIds.length > 0) {
      for (const accId of existingMemberAccIds) {
        statements.push(
          context.env.DB.prepare(
            `DELETE FROM cash_flow
             WHERE reference_id IN (
               SELECT id FROM deposit_transactions WHERE member_deposit_id = ?
             )`
          ).bind(accId),
          context.env.DB.prepare(
            'DELETE FROM deposit_transactions WHERE member_deposit_id = ?'
          ).bind(accId)
        );
      }
    }

    const depositTypesNeeded = [
      { type: typePokok, amount: pokokAmt, isRoutine: false },
      { type: typeWajib, amount: wajibAmt, isRoutine: true },
      { type: typeBelanja, amount: belanjaAmt, isRoutine: true },
      { type: typeLebaran, amount: lebaranAmt, isRoutine: true },
    ];

    const memberRecalcAccountIds = new Set<string>(
      hasPositiveSavings ? existingMemberAccIds : []
    );

    for (const item of depositTypesNeeded) {
      if (!item.type?.id) continue;

      const pairKey = `${memberId}:${item.type.id}`;
      let accountId = accountByPair.get(pairKey);

      if (!accountId) {
        accountId = crypto.randomUUID();
        accountByPair.set(pairKey, accountId);
        const list = accountsByMember.get(memberId) ?? [];
        list.push(accountId);
        accountsByMember.set(memberId, list);

        statements.push(
          context.env.DB.prepare(
            `INSERT OR IGNORE INTO member_deposits (
               id, member_id, deposit_type_id, balance, is_terminated, created_at, updated_at
             ) VALUES (?, ?, ?, 0, 0, ?, ?)`
          ).bind(accountId, memberId, item.type.id, nowIso, nowIso)
        );
      }

      if (item.amount <= 0) continue;

      memberRecalcAccountIds.add(accountId);
      const description = item.isRoutine
        ? 'Migrasi Saldo Awal (As-Is)'
        : 'One-Time Principal Deposit Migration';

      statements.push(
        context.env.DB.prepare(
          `INSERT INTO deposit_transactions (
             id, member_deposit_id, amount, transaction_type,
             for_month, for_year, period_month, period_year,
             transaction_date, payment_method, description, created_by, created_at
           ) VALUES (?, ?, ?, 'deposit', NULL, NULL, NULL, NULL, ?, 'migration', ?, ?, ?)`
        ).bind(
          crypto.randomUUID(),
          accountId,
          item.amount,
          txDateYmd,
          description,
          actor.id,
          createdAtIso
        )
      );
    }

    for (const accId of memberRecalcAccountIds) {
      statements.push(
        context.env.DB.prepare(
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
           WHERE id = ?`
        ).bind(nowIso, accId)
      );
    }

    // -------------------------------------------------------------------------
    // C. Setup Migration Loans, Schedules & Repayments (Clean Overwrite)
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

      for (const oldLoanId of migLoanIds) {
        statements.push(
          context.env.DB.prepare(
            `DELETE FROM cash_flow
             WHERE reference_id IN (SELECT id FROM loan_repayments WHERE loan_id = ?)
                OR reference_id = ?`
          ).bind(oldLoanId, oldLoanId),
          context.env.DB.prepare('DELETE FROM loan_repayments WHERE loan_id = ?').bind(oldLoanId),
          context.env.DB.prepare('DELETE FROM loan_schedules WHERE loan_id = ?').bind(oldLoanId),
          context.env.DB.prepare('DELETE FROM loans WHERE id = ?').bind(oldLoanId)
        );
      }

      const rawTglPinj = row.tgl_awal_pinjaman;
      const parsedTglPinj = parseDateSafe(rawTglPinj);
      const validDisbursedDate = parsedTglPinj ? parsedTglPinj.date : new Date();
      const disbursedIso = validDisbursedDate.toISOString();
      const loanTxYmd = parsedTglPinj ? parsedTglPinj.ymd : todayYmd;

      const tenor = Math.max(1, Math.trunc(Number(row.tenor || 1)));
      const sisaPinjaman = Math.max(
        0,
        Math.min(jumlahPinjaman, toIntRupiah(row.sisa_pinjaman, 0))
      );
      const monthlyInstallment = Math.round(jumlahPinjaman / tenor);
      const loanStatus = sisaPinjaman <= 0 ? 'completed' : 'active';
      const rawTglLabel =
        rawTglPinj !== null && rawTglPinj !== undefined && String(rawTglPinj).trim()
          ? String(rawTglPinj).trim()
          : '-';
      const loanNotes = parsedTglPinj
        ? `Migrasi Pinjaman Awal (Sisa: Rp ${sisaPinjaman})`
        : `Migrasi Pinjaman Awal (Sisa: Rp ${sisaPinjaman}) (Nilai asli tgl/siklus Excel: "${rawTglLabel}")`;

      const newLoanId = crypto.randomUUID();
      loanIdByNumber.set(targetLoanNumber.toUpperCase(), newLoanId);
      loansByMember.set(memberId, [
        ...existingLoans.filter((l) => !migLoanIds.has(l.id)),
        { id: newLoanId, member_id: memberId, loan_number: targetLoanNumber, notes: loanNotes },
      ]);

      statements.push(
        context.env.DB.prepare(
          `INSERT INTO loans (
             id, loan_number, member_id, loan_type_id,
             purpose, amount, principal_amount, cost_price, markup_amount,
             tenor, agreed_tenor_months, monthly_target, planned_installment_amount,
             sisa_pinjaman, status, start_date, transaction_date, disbursed_at,
             applied_at, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          newLoanId,
          targetLoanNumber,
          memberId,
          resolvedLoanTypeId,
          loanNotes,
          jumlahPinjaman,
          jumlahPinjaman,
          jumlahPinjaman,
          tenor,
          tenor,
          monthlyInstallment,
          monthlyInstallment,
          sisaPinjaman,
          loanStatus,
          loanTxYmd,
          loanTxYmd,
          disbursedIso,
          disbursedIso,
          loanNotes,
          nowIso,
          nowIso
        )
      );

      const schedules = buildMigrationSchedules(
        jumlahPinjaman,
        tenor,
        sisaPinjaman,
        validDisbursedDate
      );

      for (const sched of schedules) {
        const schedId = crypto.randomUUID();
        statements.push(
          context.env.DB.prepare(
            `INSERT INTO loan_schedules (
               id, loan_id, period_number, due_date,
               target_amount, principal_portion, margin_portion,
               paid_amount, status, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
          ).bind(
            schedId,
            newLoanId,
            sched.period_number,
            sched.due_date,
            sched.target_amount,
            sched.target_amount,
            sched.paid_amount,
            sched.status,
            nowIso,
            nowIso
          )
        );

        if (sched.paid_amount > 0) {
          const ym = extractYearMonthFromDueDate(sched.due_date);
          const effTxDate = ym
            ? getEffectivePeriodDateIso(ym.year, ym.month)
            : sched.due_date.slice(0, 10);

          statements.push(
            context.env.DB.prepare(
              `INSERT INTO loan_repayments (
                 id, loan_id, schedule_id, amount_paid, principal_portion, margin_portion,
                 period_year, period_month, transaction_date, payment_date,
                 payment_method, notes, created_by, created_at
               ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'migration', 'Migrasi Angsuran Lampau', ?, ?)`
            ).bind(
              crypto.randomUUID(),
              newLoanId,
              schedId,
              sched.paid_amount,
              sched.paid_amount,
              ym?.year ?? null,
              ym?.month ?? null,
              effTxDate,
              sched.due_date,
              actor.id,
              nowIso
            )
          );
        }
      }
    }

    processedCount += 1;
  }

  if (statements.length > 0) {
    await executeChunkedBatch(context.env.DB, statements, 40);
  }

  await writeAuditLog(context.env.DB, {
    userId: actor.id,
    userEmail: actor.email,
    performerName: actor.full_name,
    tableName: 'anggota',
    recordId: 'batch-migrate',
    action: 'MIGRATE_MEMBERS',
    newData: {
      totalRows: rawRows.length,
      processedCount,
      errorCount: errors.length,
    },
    notes: `Migrasi historis ${processedCount} anggota ke Cloudflare D1`,
  });

  return jsonResponse(
    {
      success: true,
      processedCount,
      errors,
    },
    200
  );
};
