import {
  addMonthsToPeriod,
  applyFifoLoanPayment,
  createLoanEngineState,
  getTermTargetAmount,
  isValidPeriodKey,
  parseLoanPaymentHistoryJson,
  type LoanEngineState,
} from '../../../src/shared/engines/loanScheduleEngine';
import { requireAdmin } from '../../lib/audit';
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
  buildMarkAllFiscalMonthsDirtyStmt,
  buildMarkFiscalMonthDirtyStmt,
  markAllFiscalMonthsDirtySafe,
  markFiscalMonthDirtySafe,
  pickEarliestDate,
} from '../../lib/fiscalMonthlySummary';
import {
  buildBumpActiveLoansSyncStmt,
  buildLoanRefPrefixSafeBatchRef,
  prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt,
  prepareUpsertLoanConsolidatedCashFlowStmt,
  toLoanD1Status,
} from '../../lib/loanEngineD1';
import type { AppPagesFunction } from '../../lib/types';

interface InitialLoanInputRow {
  member_id?: unknown;
  nrp?: unknown;
  nama?: unknown;
  loan_number?: unknown;
  loan_type_id?: unknown;
  jenis_pinjaman?: unknown;
  loan_type_code?: unknown;
  loan_type_name?: unknown;
  jumlah_pinjaman?: unknown;
  principal_amount?: unknown;
  amount?: unknown;
  tenor?: unknown;
  agreed_tenor_months?: unknown;
  nilai_angsuran?: unknown;
  monthly_target?: unknown;
  planned_installment_amount?: unknown;
  total_terangsur?: unknown;
  paid_amount?: unknown;
  paid_principal?: unknown;
  initial_paid_terms?: unknown;
  initialPaidTerms?: unknown;
  paid_terms_count?: unknown;
  tgl_awal_pinjaman?: unknown;
  disbursed_at?: unknown;
  transaction_date?: unknown;
  approval_date?: unknown;
  first_due_period?: unknown;
  payment_method?: unknown;
  method?: unknown;
  notes?: unknown;
  isValid?: unknown;
  errorMessage?: unknown;
}

interface MemberRow {
  id: string;
  nrp: string;
  nama: string;
  satker: string | null;
}

interface LoanTypeRow {
  id: string;
  code: string;
  name: string;
  financing_scheme: string;
}

interface ExistingLoanRow {
  id: string;
  loan_number: string | null;
  member_id: string;
  loan_type_id: string | null;
  loan_type_code: string | null;
  lt_code: string | null;
  status: string | null;
  notes: string | null;
  transaction_date: string | null;
  disbursed_at: string | null;
  start_date: string | null;
  created_at: string | null;
  payment_history_json: string | null;
}

const CHUNK_SIZE = 40;

function normalizeName(val: unknown): string {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isValidYmd(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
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

function clampToMaxYmd(candidate: string, maxDate: string): string {
  return candidate > maxDate ? maxDate : candidate;
}

function extractYearMonth(dueDate: string): { year: number; month: number } | null {
  const m = dueDate.trim().match(/^(\d{4})-(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) return null;
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  return { year, month };
}

function formatRupiahPlain(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString('id-ID');
}

function isInitialImportLoanRow(row: ExistingLoanRow): boolean {
  const ln = String(row.loan_number || '').trim();
  const notes = String(row.notes || '').trim();
  return ln.startsWith('SALDO-AWAL-') || notes.includes('Saldo Awal Pinjaman');
}

/**
 * POST /api/loans/import
 * Cutover Mesin 1: Impor massal saldo awal & histori pinjaman langsung ke 1 baris `loans`
 * menggunakan pre-load lookup Map (0 N+1), validasi partial-unique `(member_id, loan_type_code)`,
 * `executeChunkedBatch`, optional 1 baris `cash_flow` konsolidasi, dan 1x bump `sync_versions('active_loans')`.
 * 0 writes ke `audit_logs`, `loan_schedules`, `loan_repayments`, maupun `loan_installments`.
 */
export const onRequestPost: AppPagesFunction = async (context) => {
  const denied = requireAdmin(context);
  if (denied) return denied;

  const body = await parseJsonBody(context.request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const rawEffective = body.effective_date ?? body.effectiveDate;
  if (
    rawEffective !== undefined &&
    rawEffective !== null &&
    rawEffective !== '' &&
    !isValidYmd(rawEffective)
  ) {
    return jsonResponse(
      {
        error:
          'Tanggal aktif saldo awal pinjaman wajib diisi dengan format YYYY-MM-DD yang valid.',
      },
      400
    );
  }

  const todayDate = getTodayJakartaIso();
  const trimmedEffectiveDate = isValidYmd(rawEffective) ? rawEffective.trim() : todayDate;
  const importMode = String(body.mode ?? '').trim().toLowerCase();
  const isFullReplaceMode = importMode === 'replace' || importMode === 'full';
  const isNoCashMode =
    importMode === 'saldo_awal_tanpa_kas' ||
    importMode === 'audit' ||
    importMode === 'initial_only' ||
    body.is_audit_only === true ||
    body.audit === true;
  const recordCashFlow =
    !isNoCashMode && body.record_cash_flow !== false && body.recordCashFlow !== false;
  const allowOverwriteInitial =
    body.overwrite !== false && importMode !== 'strict' && importMode !== 'append';
  const skipNameCheck = body.skip_name_check === true;
  const explicitBatchRef = String(
    body.batch_ref ?? body.batchRef ?? body.reference_no ?? ''
  ).trim();

  const rawRows = Array.isArray(body.rows)
    ? (body.rows as InitialLoanInputRow[])
    : Array.isArray(body.items)
      ? (body.items as InitialLoanInputRow[])
      : null;

  if (!rawRows || rawRows.length === 0) {
    return jsonResponse(
      { error: 'Tidak ada data baris saldo awal pinjaman untuk disimpan.' },
      400
    );
  }

  const [membersRes, loanTypesRes, existingLoansRes] = await Promise.all([
    context.env.DB.prepare('SELECT id, nrp, nama, satker FROM anggota').all<MemberRow>(),
    context.env.DB.prepare(
      'SELECT id, code, name, financing_scheme FROM loan_types'
    ).all<LoanTypeRow>(),
    context.env.DB.prepare(
      `SELECT l.id, l.loan_number, l.member_id, l.loan_type_id, l.loan_type_code,
              l.status, l.notes, l.transaction_date, l.disbursed_at, l.start_date,
              l.created_at, l.payment_history_json, lt.code AS lt_code
       FROM loans l
       LEFT JOIN loan_types lt ON lt.id = l.loan_type_id
       WHERE LOWER(l.status) = 'active'
          OR l.loan_number LIKE 'SALDO-AWAL-%'
          OR l.notes LIKE '%Saldo Awal Pinjaman%'`
    ).all<ExistingLoanRow>(),
  ]);

  const memberById = new Map<string, MemberRow>();
  const memberByNrp = new Map<string, MemberRow>();
  for (const m of membersRes.results ?? []) {
    memberById.set(m.id, m);
    memberByNrp.set(String(m.nrp || '').trim(), m);
  }

  const loanTypeById = new Map<string, LoanTypeRow>();
  const loanTypeByKey = new Map<string, LoanTypeRow>();
  for (const lt of loanTypesRes.results ?? []) {
    loanTypeById.set(lt.id, lt);
    if (lt.code) loanTypeByKey.set(lt.code.trim().toLowerCase(), lt);
    if (lt.name) loanTypeByKey.set(lt.name.trim().toLowerCase(), lt);
  }

  const existingActiveByMemberType = new Map<string, ExistingLoanRow>();
  const existingByLoanNumber = new Map<string, ExistingLoanRow>();
  const existingInitialByMember = new Map<string, ExistingLoanRow[]>();

  for (const row of existingLoansRes.results ?? []) {
    if (row.loan_number) {
      existingByLoanNumber.set(row.loan_number.trim(), row);
    }
    const resolvedType = String(row.loan_type_code || row.lt_code || 'REGULER')
      .trim()
      .toUpperCase();
    if (String(row.status || '').trim().toLowerCase() === 'active') {
      existingActiveByMemberType.set(`${row.member_id}::${resolvedType}`, row);
    }
    if (isInitialImportLoanRow(row)) {
      const arr = existingInitialByMember.get(row.member_id) ?? [];
      arr.push(row);
      existingInitialByMember.set(row.member_id, arr);
    }
  }

  interface PreparedImportLoan {
    loanId: string;
    loanNumber: string;
    member: MemberRow;
    loanType: LoanTypeRow;
    loanTypeCode: string;
    principalAmount: number;
    tenor: number;
    disbursedDateStr: string;
    notes: string;
    state: LoanEngineState;
    monthlyTarget: number;
  }

  const skippedNrps: string[] = [];
  let skippedCount = 0;
  const preparedItems: PreparedImportLoan[] = [];
  const seenActivePairsInFile = new Map<string, string>();
  const seenLoanNumbersInFile = new Set<string>();
  const oldLoansToDelete = new Map<string, ExistingLoanRow>();
  const cashFlowAgg = new Map<
    string,
    {
      cfRef: string;
      year: number;
      month: number;
      satkerKey: string;
      amount: number;
      loanCount: number;
    }
  >();

  let minDate: string | null = null;
  let totalPaidImported = 0;
  const nowIso = new Date().toISOString();

  for (const row of rawRows) {
    const nrpKey = String(row.nrp || '').trim();
    const memberIdInput = typeof row.member_id === 'string' ? row.member_id.trim() : '';
    const principalAmount = toIntRupiah(
      row.jumlah_pinjaman ?? row.principal_amount ?? row.amount,
      0
    );

    if (principalAmount <= 0) {
      skippedCount += 1;
      if (nrpKey) skippedNrps.push(nrpKey);
      continue;
    }

    if (row.isValid === false) {
      return jsonResponse(
        {
          error:
            typeof row.errorMessage === 'string' && row.errorMessage.trim()
              ? row.errorMessage.trim()
              : `Data saldo awal pinjaman untuk NRP ${nrpKey || '-'} tidak valid.`,
        },
        400
      );
    }

    const member =
      (memberIdInput ? memberById.get(memberIdInput) : undefined) ??
      (nrpKey ? memberByNrp.get(nrpKey) : undefined);

    if (!member) {
      return jsonResponse(
        {
          error: `NRP ${nrpKey || memberIdInput || '-'} (${String(row.nama || '-')}) belum terdaftar di sistem. Silakan isi/impor data anggotanya terlebih dahulu!`,
        },
        400
      );
    }

    const inputNama = typeof row.nama === 'string' ? row.nama.trim() : '';
    if (
      !skipNameCheck &&
      inputNama &&
      member.nama &&
      normalizeName(inputNama) !== normalizeName(member.nama)
    ) {
      return jsonResponse(
        {
          error: `Nama tidak cocok! Di berkas tertulis '${inputNama}', sedangkan di sistem untuk NRP ${member.nrp} terdaftar atas nama '${member.nama}'.`,
        },
        400
      );
    }

    const ltIdInput =
      typeof row.loan_type_id === 'string' ? row.loan_type_id.trim() : '';
    const ltKeyInput = String(
      row.jenis_pinjaman ?? row.loan_type_code ?? row.loan_type_name ?? ''
    )
      .trim()
      .toLowerCase();
    const loanType =
      (ltIdInput ? loanTypeById.get(ltIdInput) : undefined) ??
      (ltKeyInput ? loanTypeByKey.get(ltKeyInput) : undefined);

    if (!loanType) {
      return jsonResponse(
        {
          error: `Jenis pinjaman '${String(row.jenis_pinjaman ?? row.loan_type_code ?? ltIdInput ?? '-')}' untuk NRP ${member.nrp} tidak ditemukan di Master Produk.`,
        },
        400
      );
    }

    const loanTypeCode =
      String(loanType.code || row.loan_type_code || row.jenis_pinjaman || 'REGULER')
        .trim()
        .toUpperCase() || 'REGULER';

    const tenor = Math.max(
      1,
      Math.trunc(Number(row.tenor ?? row.agreed_tenor_months ?? 1) || 1)
    );
    const rawDisbursed =
      row.tgl_awal_pinjaman ?? row.disbursed_at ?? row.transaction_date ?? row.approval_date;
    const disbursedDateStr = isValidYmd(rawDisbursed)
      ? rawDisbursed.trim()
      : trimmedEffectiveDate;
    minDate = pickEarliestDate(minDate, disbursedDateStr);

    const rawFirstDue =
      typeof row.first_due_period === 'string' ? row.first_due_period.trim() : '';
    const firstDuePeriod = isValidPeriodKey(rawFirstDue)
      ? rawFirstDue
      : addMonthsToPeriod(disbursedDateStr.slice(0, 7), 1);

    const explicitLoanNumber =
      typeof row.loan_number === 'string' && row.loan_number.trim()
        ? row.loan_number.trim()
        : '';
    const cleanTypeSlug = String(
      row.jenis_pinjaman || row.loan_type_code || loanType.code || loanType.name || 'PINJ'
    )
      .toUpperCase()
      .replace(/\s+/g, '');
    const loanNumber = explicitLoanNumber || `SALDO-AWAL-${member.nrp.trim()}-${cleanTypeSlug}`;
    const notes =
      typeof row.notes === 'string' && row.notes.trim()
        ? row.notes.trim()
        : 'Saldo Awal Pinjaman';

    const loanId = crypto.randomUUID();
    let state = createLoanEngineState({
      id: loanId,
      member_id: member.id,
      loan_type_code: loanTypeCode,
      principal_amount: principalAmount,
      tenor_months: tenor,
      approval_date: disbursedDateStr,
      first_due_period: firstDuePeriod,
    });

    const rawMonthlyTarget = toIntRupiah(
      row.nilai_angsuran ?? row.monthly_target ?? row.planned_installment_amount,
      0
    );
    const monthlyTarget = rawMonthlyTarget > 0 ? rawMonthlyTarget : state.monthly_installment;

    const initialPaidTerms = Math.max(
      0,
      Math.trunc(
        Number(row.initial_paid_terms ?? row.initialPaidTerms ?? row.paid_terms_count ?? 0) || 0
      )
    );
    const totalTerangsur = Math.max(
      0,
      toIntRupiah(row.total_terangsur ?? row.paid_amount ?? row.paid_principal, 0)
    );
    const paymentMethod =
      String(row.payment_method ?? row.method ?? 'IMPORT_AWAL').trim() || 'IMPORT_AWAL';
    const satkerKey = normalizeSatker(member.satker) ?? 'ALL';

    const applyPaidTerm = () => {
      const nextTermNo = state.paid_terms_count + 1;
      if (nextTermNo > state.tenor_months) return false;
      const duePeriod = addMonthsToPeriod(state.first_due_period, nextTermNo - 1);
      const dueYm = extractYearMonth(`${duePeriod}-01`) ?? {
        year: Number(trimmedEffectiveDate.slice(0, 4)),
        month: Number(trimmedEffectiveDate.slice(5, 7)),
      };
      const dueEndDate = getEffectivePeriodDateIso(dueYm.year, dueYm.month);
      const safePaymentDate = clampToMaxYmd(dueEndDate, todayDate);
      const effYm = extractYearMonth(safePaymentDate) ?? dueYm;
      const effPeriod = `${String(effYm.year).padStart(4, '0')}-${String(effYm.month).padStart(2, '0')}`;
      minDate = pickEarliestDate(minDate, safePaymentDate);

      const cfRef =
        explicitBatchRef && !explicitBatchRef.toUpperCase().startsWith('LOAN-')
          ? explicitBatchRef
          : buildLoanRefPrefixSafeBatchRef(
              effYm.year,
              effYm.month,
              `${satkerKey}-IMPORT`,
              'BATCH_REPAY'
            );

      const applied = applyFifoLoanPayment(state, {
        ref: cfRef,
        paymentDate: safePaymentDate,
        accountingPeriod: effPeriod,
        method: paymentMethod,
        notes: `Angsuran Saldo Awal (${loanNumber}) Bln ke-${nextTermNo}`,
      });
      state = applied.nextState;
      totalPaidImported += applied.paidAmount;

      if (recordCashFlow && applied.paidAmount > 0) {
        const aggKey = `${cfRef}::${effPeriod}::${satkerKey}`;
        const existingAgg = cashFlowAgg.get(aggKey) ?? {
          cfRef,
          year: effYm.year,
          month: effYm.month,
          satkerKey,
          amount: 0,
          loanCount: 0,
        };
        existingAgg.amount += applied.paidAmount;
        existingAgg.loanCount += 1;
        cashFlowAgg.set(aggKey, existingAgg);
      }
      return true;
    };

    if (initialPaidTerms > 0) {
      const limitTerms = Math.min(tenor, initialPaidTerms);
      for (let t = 0; t < limitTerms; t++) {
        if (!applyPaidTerm()) break;
      }
    } else if (totalTerangsur > 0) {
      let remainingPaid = totalTerangsur;
      while (state.status === 'ACTIVE' && remainingPaid > 0 && state.paid_terms_count < tenor) {
        const nextTermNo = state.paid_terms_count + 1;
        const nextTarget = getTermTargetAmount(state, nextTermNo);
        if (remainingPaid < nextTarget) break;
        if (!applyPaidTerm()) break;
        remainingPaid -= nextTarget;
      }
    }

    // Validasi aturan partial-unique `(member_id, loan_type_code)` untuk pinjaman ACTIVE
    const pairKey = `${member.id}::${loanTypeCode}`;
    const willBeActive = state.status === 'ACTIVE';

    if (seenLoanNumbersInFile.has(loanNumber)) {
      return jsonResponse(
        {
          error: `Duplikat nomor pinjaman '${loanNumber}' dalam berkas impor.`,
          code: 'DUPLICATE_LOAN_NUMBER_IN_FILE',
        },
        409
      );
    }
    seenLoanNumbersInFile.add(loanNumber);

    if (willBeActive) {
      if (seenActivePairsInFile.has(pairKey)) {
        return jsonResponse(
          {
            error: `Konflik dalam file impor: anggota ${member.nrp} (${member.nama}) memiliki lebih dari satu pinjaman aktif pada jenis yang sama (${loanTypeCode}).`,
            code: 'ACTIVE_LOAN_TYPE_CONFLICT_IN_FILE',
          },
          409
        );
      }
      seenActivePairsInFile.set(pairKey, loanNumber);

      const existingActive = existingActiveByMemberType.get(pairKey);
      if (existingActive) {
        const canOverwrite =
          allowOverwriteInitial &&
          isInitialImportLoanRow(existingActive) &&
          (!explicitLoanNumber || existingActive.loan_number === explicitLoanNumber);

        if (!canOverwrite) {
          return jsonResponse(
            {
              error: `Konflik pinjaman aktif sejenis: anggota ${member.nrp} (${member.nama}) sudah memiliki pinjaman aktif jenis ${loanTypeCode} (${existingActive.loan_number || existingActive.id}).`,
              code: 'ACTIVE_LOAN_TYPE_CONFLICT',
            },
            409
          );
        }
        oldLoansToDelete.set(existingActive.id, existingActive);
      }
    }

    // Tangkap overwrite saldo awal lama dengan loan_number atau jenis saldo awal yang sama
    const existingByNo = existingByLoanNumber.get(loanNumber);
    if (existingByNo && isInitialImportLoanRow(existingByNo) && allowOverwriteInitial) {
      oldLoansToDelete.set(existingByNo.id, existingByNo);
    }
    if (allowOverwriteInitial && !explicitLoanNumber) {
      for (const old of existingInitialByMember.get(member.id) ?? []) {
        const oldType = String(old.loan_type_code || old.lt_code || '').trim().toUpperCase();
        if (old.loan_number === loanNumber || old.loan_type_id === loanType.id || oldType === loanTypeCode) {
          oldLoansToDelete.set(old.id, old);
        }
      }
    }

    preparedItems.push({
      loanId,
      loanNumber,
      member,
      loanType,
      loanTypeCode,
      principalAmount,
      tenor,
      disbursedDateStr,
      notes,
      state,
      monthlyTarget,
    });
  }

  // Clean Overwrite pinjaman saldo awal lama via chunked batch (0 writes ke loan_schedules / loan_repayments)
  if (oldLoansToDelete.size > 0) {
    const deleteStatements: D1PreparedStatement[] = [];
    const oldIds = Array.from(oldLoansToDelete.keys());
    const reverseRefs = new Map<string, number>();

    for (const old of oldLoansToDelete.values()) {
      minDate = pickEarliestDate(
        minDate,
        old.transaction_date,
        old.disbursed_at,
        old.start_date,
        old.created_at
      );
      const oldHistory = parseLoanPaymentHistoryJson(old.payment_history_json);
      for (const entry of oldHistory) {
        if (entry.ref && entry.amount > 0) {
          reverseRefs.set(entry.ref, (reverseRefs.get(entry.ref) ?? 0) + entry.amount);
        }
      }
    }

    for (const [cfRef, reverseAmt] of reverseRefs.entries()) {
      const decStmt = await prepareDecrementOrDeleteLoanConsolidatedCashFlowStmt(context.env.DB, {
        referenceId: cfRef,
        direction: 'in',
        reverseAmount: reverseAmt,
      });
      if (decStmt.stmt) {
        deleteStatements.push(decStmt.stmt);
      }
    }

    for (let i = 0; i < oldIds.length; i += CHUNK_SIZE) {
      const slice = oldIds.slice(i, i + CHUNK_SIZE);
      const placeholders = slice.map(() => '?').join(', ');
      deleteStatements.push(
        context.env.DB.prepare(
          `DELETE FROM cash_flow WHERE reference_id IN (${placeholders})`
        ).bind(...slice),
        context.env.DB.prepare(
          `DELETE FROM loans WHERE id IN (${placeholders})`
        ).bind(...slice)
      );
    }

    await executeChunkedBatch(context.env.DB, deleteStatements, CHUNK_SIZE);
  }

  const insertStatements: D1PreparedStatement[] = [];
  let insertedCount = 0;

  for (const item of preparedItems) {
    const {
      loanId,
      loanNumber,
      member,
      loanType,
      loanTypeCode,
      principalAmount,
      tenor,
      disbursedDateStr,
      notes,
      state,
      monthlyTarget,
    } = item;

    const d1Status = toLoanD1Status(state.status);
    const paymentHistoryJson = JSON.stringify(state.payment_history);
    const monthlySummaryJson = JSON.stringify(state.monthly_summary);
    const yearlySummaryJson = JSON.stringify(state.yearly_summary);

    insertStatements.push(
      context.env.DB.prepare(
        `INSERT INTO loans (
           id, loan_number, member_id, loan_type_id, loan_type_code, refinanced_loan_id, topup_settlement_amount,
           purpose, item_description, amount, principal_amount, cost_price, markup_amount,
           tenor, agreed_tenor_months, monthly_target, planned_installment_amount, sisa_pinjaman,
           first_due_period, monthly_installment, last_installment_amount,
           paid_terms_count, paid_principal, remaining_principal, next_unpaid_period,
           closed_at, closed_reason, payment_history_json, monthly_summary_json, yearly_summary_json,
           status, start_date, transaction_date, disbursed_at, approved_by, approved_at, applied_at,
           notes, created_at, updated_at
         ) VALUES (
           ?, ?, ?, ?, ?, NULL, 0,
           NULL, NULL, ?, ?, ?, 0,
           ?, ?, ?, ?, ?,
           ?, ?, ?,
           ?, ?, ?, ?,
           ?, ?, ?, ?, ?,
           ?, ?, ?, ?, ?, ?, ?,
           ?, ?, ?
         )`
      ).bind(
        loanId,
        loanNumber,
        member.id,
        loanType.id,
        loanTypeCode,
        principalAmount,
        principalAmount,
        principalAmount,
        tenor,
        tenor,
        monthlyTarget,
        monthlyTarget,
        state.remaining_principal,
        state.first_due_period,
        state.monthly_installment,
        state.last_installment_amount,
        state.paid_terms_count,
        state.paid_principal,
        state.remaining_principal,
        state.next_unpaid_period,
        state.closed_at,
        state.closed_reason,
        paymentHistoryJson,
        monthlySummaryJson,
        yearlySummaryJson,
        d1Status,
        disbursedDateStr,
        disbursedDateStr,
        `${disbursedDateStr}T08:00:00.000Z`,
        context.data.user!.id,
        nowIso,
        nowIso,
        notes,
        nowIso,
        nowIso
      )
    );
    insertedCount += 1;
  }

  if (recordCashFlow && cashFlowAgg.size > 0) {
    for (const agg of cashFlowAgg.values()) {
      if (agg.amount <= 0) continue;
      const ym = `${String(agg.year).padStart(4, '0')}-${String(agg.month).padStart(2, '0')}`;
      const satkerLabel = agg.satkerKey !== 'ALL' ? ` Satker ${agg.satkerKey}` : '';
      const desc = `Angsuran Saldo Awal Pinjaman ${ym}${satkerLabel} [${agg.cfRef}] (${agg.loanCount} akad — Rp ${formatRupiahPlain(agg.amount)})`;
      const preparedCf = await prepareUpsertLoanConsolidatedCashFlowStmt(context.env.DB, {
        referenceId: agg.cfRef,
        direction: 'in',
        amount: agg.amount,
        category: 'loan_repayment',
        description: desc,
        year: agg.year,
        month: agg.month,
        createdBy: context.data.user!.id,
        nowIso,
      });
      if (preparedCf.stmt) {
        insertStatements.push(preparedCf.stmt);
      }
    }
  }

  if (insertStatements.length > 0) {
    const dirtyStmt = isFullReplaceMode
      ? buildMarkAllFiscalMonthsDirtyStmt(context.env.DB, nowIso)
      : buildMarkFiscalMonthDirtyStmt(context.env.DB, minDate, nowIso);
    if (dirtyStmt) {
      insertStatements.push(dirtyStmt);
    }
    insertStatements.push(buildBumpActiveLoansSyncStmt(context.env.DB));

    try {
      await executeChunkedBatch(context.env.DB, insertStatements, CHUNK_SIZE);
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (msg.includes('uq_loans_active_member_type') || msg.includes('unique constraint')) {
        return jsonResponse(
          {
            error:
              'Konflik impor pinjaman: anggota sudah memiliki pinjaman aktif pada jenis pinjaman yang sama atau nomor pinjaman duplikat.',
            code: 'ACTIVE_LOAN_TYPE_CONFLICT',
          },
          409
        );
      }
      throw err;
    }
  } else if (oldLoansToDelete.size > 0) {
    if (isFullReplaceMode) {
      await markAllFiscalMonthsDirtySafe(context.env.DB, nowIso);
    } else {
      await markFiscalMonthDirtySafe(context.env.DB, minDate, nowIso);
    }
    await context.env.DB.batch([buildBumpActiveLoansSyncStmt(context.env.DB)]);
  }

  if (oldLoansToDelete.size > 0 || insertStatements.length > 0) {
    await safeRecalculateDashboardMetrics(context.env.DB);
  }

  return jsonResponse(
    {
      success: true,
      insertedCount,
      skippedCount,
      skippedNrps,
      totalPaidImported,
      effectiveDate: trimmedEffectiveDate,
    },
    200
  );
};
