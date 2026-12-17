import {
  applyFlexibleCreditInstallment,
  cancelFlexibleCreditInstallmentByRefOrNumber,
  isValidFlexibleCreditType,
  normalizeFlexibleCreditStatus,
  normalizeFlexibleCreditType,
  type FlexibleCreditEngineState,
  type FlexibleCreditType,
} from '../../../src/shared/engines/flexibleCreditEngine';
import { jsonResponse } from '../../lib/auth';
import {
  executeChunkedBatch,
  getTodayJakartaIso,
  parseJsonBody,
  toIntRupiah,
} from '../../lib/d1Helpers';
import { buildMarkFiscalMonthDirtyStmt, pickEarliestDate } from '../../lib/fiscalMonthlySummary';
import {
  buildBumpFlexibleCreditsSyncStmt,
  buildInsertUnitFlexibleCreditCashFlowStmt,
  buildUpdateFlexibleCreditEngineStmt,
  findActiveFlexibleCredit,
  findFlexibleCreditById,
  hydrateFlexibleCreditFromRow,
  prepareReverseFlexibleCreditInstallmentCashFlowStmt,
  prepareUpsertFlexibleCreditBatchCashFlowStmt,
  resolveFlexibleCreditCashFlowCategory,
  serializeFlexibleCreditResponse,
  type FlexibleCreditD1Row,
} from '../../lib/flexibleCreditEngineD1';
import { bumpSyncVersionStmt } from '../../lib/syncVersion';
import type { AppPagesFunction } from '../../lib/types';

const SHU_COMPENSATION_METHODS: ReadonlySet<string> = new Set([
  'KOMPENSASI_SHU',
  'KOMPENSASI_SHU_RAT',
  'KOMPENSASI_POTONG_SHU',
]);

const CREDIT_SELECT_SQL = `SELECT fc.*,
  a.nrp AS member_nrp,
  a.nama AS member_nama,
  a.satker AS member_satker,
  a.tanggal_lahir AS member_tanggal_lahir
FROM flexible_credits fc
LEFT JOIN anggota a ON a.id = fc.member_id`;

interface BatchInstallmentItemInput {
  credit_id?: unknown;
  flexible_credit_id?: unknown;
  creditId?: unknown;
  flexibleCreditId?: unknown;
  id?: unknown;
  member_id?: unknown;
  memberId?: unknown;
  credit_type?: unknown;
  creditType?: unknown;
  amount?: unknown;
  nominal?: unknown;
  settle_full?: unknown;
  settleFull?: unknown;
  transaction_date?: unknown;
  transactionDate?: unknown;
  payment_date?: unknown;
  paymentDate?: unknown;
  method?: unknown;
  payment_method?: unknown;
  paymentMethod?: unknown;
  ref?: unknown;
  receipt_number?: unknown;
  receiptNumber?: unknown;
  notes?: unknown;
}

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

function parsePositiveIntAmount(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0) return null;
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = toIntRupiah(trimmed, 0);
    return parsed > 0 ? parsed : null;
  }
  return null;
}

function parseOptionalPositiveInt(raw: unknown): { value: number | null; valid: boolean } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { value: null, valid: true };
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
    return { value: null, valid: false };
  }
  return { value: num, valid: true };
}

function isShuCompensationMethod(method: string): boolean {
  const normalized = method
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return SHU_COMPENSATION_METHODS.has(normalized);
}

function resolveInstallmentLabel(creditType: FlexibleCreditType): string {
  switch (creditType) {
    case 'BON_TOKO':
      return 'Angsuran Bon Toko';
    case 'DANA_TALANGAN':
      return 'Angsuran Gagal Debet (Dana Talangan)';
    case 'BAYAR_SENDIRI':
      return 'Angsuran Pinjaman Bayar Sendiri';
    case 'SISA_KLIRING':
      return 'Angsuran Sisa Kliring';
  }
}

function makeInstallmentRef(creditType: FlexibleCreditType, txDate: string): string {
  const prefixMap: Record<FlexibleCreditType, string> = {
    BON_TOKO: 'ANG-BON',
    DANA_TALANGAN: 'ANG-TAL',
    BAYAR_SENDIRI: 'ANG-BS',
    SISA_KLIRING: 'ANG-SK',
  };
  const ymdCompact = txDate.replace(/-/g, '').slice(2);
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `${prefixMap[creditType]}-${ymdCompact}-${rand}`;
}

function makeBatchInstallmentRef(txDate: string): string {
  const ymdCompact = txDate.replace(/-/g, '').slice(2);
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `ANG-BATCH-${ymdCompact}-${rand}`;
}

function buildSingleInstallmentCashFlowDescription(
  creditType: FlexibleCreditType,
  row: FlexibleCreditD1Row,
  installmentNumber: number,
  method: string,
  ref: string
): string {
  const label = resolveInstallmentLabel(creditType);
  const memberLabel = row.member_nama
    ? `${row.member_nama}${row.member_nrp ? ` (${row.member_nrp})` : ''}`
    : row.member_id;
  return `${label} ke-${installmentNumber} - ${memberLabel} (${method}) [${ref}]`;
}

function buildBatchInstallmentCashFlowDescription(
  creditType: FlexibleCreditType,
  batchRef: string,
  itemCount: number,
  cycleCount: number,
  amount: number
): string {
  const label = resolveInstallmentLabel(creditType);
  const formattedAmt = Math.round(Number(amount) || 0).toLocaleString('id-ID');
  return `${label} Batch [${batchRef}] (${cycleCount} siklus, ${itemCount} angsuran — Rp ${formattedAmt})`;
}

async function fetchFlexibleCreditsByIdsChunked(
  db: D1Database,
  ids: string[]
): Promise<Map<string, FlexibleCreditD1Row>> {
  const result = new Map<string, FlexibleCreditD1Row>();
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return result;

  const CHUNK = 40;
  for (let i = 0; i < uniqueIds.length; i += CHUNK) {
    const slice = uniqueIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(`${CREDIT_SELECT_SQL} WHERE fc.id IN (${placeholders})`)
      .bind(...slice)
      .all<FlexibleCreditD1Row>();
    for (const row of res.results ?? []) {
      result.set(row.id, row);
    }
  }
  return result;
}

async function fetchActiveFlexibleCreditsByMemberIdsChunked(
  db: D1Database,
  memberIds: string[]
): Promise<Map<string, FlexibleCreditD1Row>> {
  const result = new Map<string, FlexibleCreditD1Row>();
  const uniqueMemberIds = Array.from(new Set(memberIds.map((id) => id.trim()).filter(Boolean)));
  if (uniqueMemberIds.length === 0) return result;

  const CHUNK = 40;
  for (let i = 0; i < uniqueMemberIds.length; i += CHUNK) {
    const slice = uniqueMemberIds.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const res = await db
      .prepare(
        `${CREDIT_SELECT_SQL} WHERE fc.member_id IN (${placeholders}) AND fc.status = 'ACTIVE'`
      )
      .bind(...slice)
      .all<FlexibleCreditD1Row>();
    for (const row of res.results ?? []) {
      result.set(`${row.member_id}::${normalizeFlexibleCreditType(row.credit_type)}`, row);
    }
  }
  return result;
}

async function fetchSyncVersionSafe(
  db: D1Database,
  tableName: string
): Promise<number | undefined> {
  try {
    const row = await db
      .prepare('SELECT version FROM sync_versions WHERE table_name = ? LIMIT 1')
      .bind(tableName)
      .first<{ version?: number | string | null }>();
    const parsed = Number(row?.version);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : undefined;
  } catch {
    return undefined;
  }
}

async function fetchMemberRowSafe(
  db: D1Database,
  memberId: string
): Promise<Record<string, unknown> | null> {
  try {
    const row = await db
      .prepare('SELECT * FROM anggota WHERE id = ? LIMIT 1')
      .bind(memberId)
      .first<Record<string, unknown>>();
    return row ?? null;
  } catch {
    return null;
  }
}

function buildUpgradeResignedDebtToResignedStmt(
  db: D1Database,
  memberId: string,
  settledDateYmd: string,
  nowIso: string
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE anggota
       SET membership_status = 'RESIGNED',
           status = 'nonaktif',
           tgl_keluar_anggota = COALESCE(tgl_keluar_anggota, ?),
           updated_at = ?
       WHERE id = ?
         AND UPPER(COALESCE(membership_status, '')) = 'RESIGNED_DEBT'`
    )
    .bind(settledDateYmd, nowIso, memberId);
}

function buildRevertResignedToResignedDebtStmt(
  db: D1Database,
  memberId: string,
  nowIso: string
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE anggota
       SET membership_status = 'RESIGNED_DEBT',
           status = 'nonaktif',
           updated_at = ?
       WHERE id = ?
         AND UPPER(COALESCE(membership_status, '')) = 'RESIGNED'`
    )
    .bind(nowIso, memberId);
}

function normalizeUrlRouteCreditId(
  params: Record<string, string | string[] | undefined> | undefined,
  explicitRouteId?: string
): string {
  if (typeof explicitRouteId === 'string' && explicitRouteId.trim()) {
    return explicitRouteId.trim();
  }
  const paramId = params?.id;
  if (typeof paramId === 'string' && paramId.trim()) {
    return paramId.trim();
  }
  return '';
}

async function executeCancelInstallment(
  db: D1Database,
  body: Record<string, unknown>,
  url: URL,
  routeCreditId: string
): Promise<Response> {
  const bodyCreditId = String(
    body.credit_id ??
      body.flexible_credit_id ??
      body.creditId ??
      body.flexibleCreditId ??
      url.searchParams.get('credit_id') ??
      url.searchParams.get('flexible_credit_id') ??
      ''
  ).trim();

  if (routeCreditId && bodyCreditId && routeCreditId !== bodyCreditId) {
    return jsonResponse(
      { error: 'credit_id pada URL dan payload tidak cocok.' },
      400
    );
  }

  const creditId = routeCreditId || bodyCreditId;
  if (!creditId) {
    return jsonResponse(
      { error: 'credit_id wajib diisi untuk pembatalan angsuran.' },
      400
    );
  }

  const parsedNumber = parseOptionalPositiveInt(
    body.installment_number ??
      body.installmentNumber ??
      url.searchParams.get('installment_number') ??
      url.searchParams.get('installmentNumber')
  );
  if (!parsedNumber.valid) {
    return jsonResponse(
      { error: 'installment_number harus berupa bilangan bulat >= 1.' },
      400
    );
  }

  const rawRef =
    body.ref ??
    body.receipt_number ??
    body.receiptNumber ??
    url.searchParams.get('ref') ??
    url.searchParams.get('receipt_number');
  const cleanRef =
    typeof rawRef === 'string' && rawRef.trim() ? rawRef.trim() : undefined;

  if (parsedNumber.value === null && !cleanRef) {
    return jsonResponse(
      {
        error:
          'installment_number atau ref wajib diisi untuk pembatalan angsuran.',
      },
      400
    );
  }

  const targetRow = await findFlexibleCreditById(db, creditId);
  if (!targetRow) {
    return jsonResponse(
      { error: 'Siklus piutang bergulir tidak ditemukan.' },
      404
    );
  }

  const creditType = normalizeFlexibleCreditType(targetRow.credit_type);
  const currentStatus = normalizeFlexibleCreditStatus(targetRow.status);

  // Guard 409 Conflict wajib sebelum membuka kembali siklus PAID -> ACTIVE
  if (currentStatus === 'PAID') {
    const newerActive = await findActiveFlexibleCredit(
      db,
      targetRow.member_id,
      creditType
    );
    if (newerActive && newerActive.id !== targetRow.id) {
      return jsonResponse(
        {
          error: `Pembatalan angsuran ditolak: siklus lunas tidak dapat dibuka kembali karena sudah terdapat siklus aktif baru (${newerActive.id}) untuk anggota dan jenis piutang ${creditType}.`,
          code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT',
          conflictCreditId: newerActive.id,
          credit_type: creditType,
        },
        409
      );
    }
  }

  const prevState = hydrateFlexibleCreditFromRow(targetRow);
  let cancelResult;
  try {
    cancelResult = cancelFlexibleCreditInstallmentByRefOrNumber(prevState, {
      installmentNumber: parsedNumber.value,
      ref: cleanRef,
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Angsuran yang dibatalkan tidak ditemukan.';
    return jsonResponse({ error: msg }, 404);
  }

  const { nextState, cancelledInstallment } = cancelResult;
  const nowIso = new Date().toISOString();
  const recordCashFlow = !(
    body.record_cash_flow === false ||
    body.recordCashFlow === false ||
    url.searchParams.get('record_cash_flow') === 'false' ||
    url.searchParams.get('audit') === 'true'
  );
  const shouldReverseCashFlow =
    recordCashFlow &&
    !isShuCompensationMethod(cancelledInstallment.method || '');

  const stmts: D1PreparedStatement[] = [
    buildUpdateFlexibleCreditEngineStmt(
      db,
      targetRow.updated_at ?? null,
      nextState,
      nowIso
    ),
  ];

  let cashFlowReversalAction: string = 'skipped';
  if (shouldReverseCashFlow) {
    const reverseCf = await prepareReverseFlexibleCreditInstallmentCashFlowStmt(
      db,
      targetRow.id,
      cancelledInstallment
    );
    cashFlowReversalAction = reverseCf.action;
    if (reverseCf.stmt) {
      stmts.push(reverseCf.stmt);
    }
  }

  const dirtyStmt = buildMarkFiscalMonthDirtyStmt(
    db,
    cancelledInstallment.date,
    nowIso
  );
  if (dirtyStmt) {
    stmts.push(dirtyStmt);
  }

  stmts.push(buildBumpFlexibleCreditsSyncStmt(db));

  let membershipStatusUpdated: 'RESIGNED_DEBT' | undefined;
  if (
    creditType === 'SISA_KLIRING' &&
    currentStatus === 'PAID' &&
    nextState.status === 'ACTIVE'
  ) {
    stmts.push(
      buildRevertResignedToResignedDebtStmt(db, targetRow.member_id, nowIso),
      bumpSyncVersionStmt(db, 'anggota')
    );
    membershipStatusUpdated = 'RESIGNED_DEBT';
  }

  try {
    await db.batch(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    if (msg.includes('uq_flexible_credits_active') || msg.includes('unique constraint')) {
      return jsonResponse(
        {
          error:
            'Pembatalan angsuran ditolak: sudah terdapat siklus aktif lain untuk anggota dan jenis piutang ini.',
          code: 'ACTIVE_FLEXIBLE_CREDIT_CYCLE_CONFLICT',
        },
        409
      );
    }
    throw err;
  }

  const serialized = serializeFlexibleCreditResponse(nextState, {
    member_nrp: targetRow.member_nrp,
    member_nama: targetRow.member_nama,
    member_satker: targetRow.member_satker,
    member_tanggal_lahir: targetRow.member_tanggal_lahir,
    updated_at: nowIso,
    asOfDate: getTodayJakartaIso(),
  });

  return jsonResponse(
    {
      success: true,
      action: 'cancel_installment',
      credit: serialized,
      flexible_credit: serialized,
      cancelledInstallment,
      cancelled_installment: cancelledInstallment,
      cashFlowReversalAction,
      cashFlowAction: cashFlowReversalAction,
      cash_flow_action: cashFlowReversalAction,
      ...(membershipStatusUpdated ? { membershipStatusUpdated } : {}),
    },
    200
  );
}

async function executeBatchInstallments(
  db: D1Database,
  userId: string,
  body: Record<string, unknown>
): Promise<Response> {
  const rawItems = body.items as BatchInstallmentItemInput[];
  if (rawItems.length === 0) {
    return jsonResponse({ error: 'Daftar items angsuran tidak boleh kosong.' }, 400);
  }

  const rawTopTxDate =
    body.transaction_date ??
    body.transactionDate ??
    body.payment_date ??
    body.paymentDate;
  let topTxDate: string;
  if (rawTopTxDate !== undefined && rawTopTxDate !== null && rawTopTxDate !== '') {
    if (!isValidYmd(rawTopTxDate)) {
      return jsonResponse(
        { error: 'Format transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
        400
      );
    }
    topTxDate = rawTopTxDate.trim();
  } else {
    topTxDate = getTodayJakartaIso();
  }

  const topMethod =
    String(body.method ?? body.payment_method ?? body.paymentMethod ?? 'Potong Gaji').trim() ||
    'Potong Gaji';
  const topNotes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
  const recordCashFlow = !(
    body.record_cash_flow === false ||
    body.recordCashFlow === false ||
    body.audit === true ||
    body.audit_mode === true ||
    body.auditMode === true
  );

  const periodYearRaw = body.period_year ?? body.year;
  const periodMonthRaw = body.period_month ?? body.month;
  const parsedPeriodYear =
    periodYearRaw !== undefined && periodYearRaw !== null && String(periodYearRaw).trim() !== ''
      ? Math.trunc(Number(periodYearRaw))
      : null;
  const parsedPeriodMonth =
    periodMonthRaw !== undefined && periodMonthRaw !== null && String(periodMonthRaw).trim() !== ''
      ? Math.trunc(Number(periodMonthRaw))
      : null;
  const hasValidPeriod =
    parsedPeriodYear !== null &&
    Number.isInteger(parsedPeriodYear) &&
    parsedPeriodYear >= 1900 &&
    parsedPeriodYear <= 2100 &&
    parsedPeriodMonth !== null &&
    Number.isInteger(parsedPeriodMonth) &&
    parsedPeriodMonth >= 1 &&
    parsedPeriodMonth <= 12;

  const baseBatchRef =
    String(body.batch_ref ?? body.batchRef ?? body.ref ?? '').trim() ||
    makeBatchInstallmentRef(topTxDate);

  // Zero N+1: kumpulkan semua target credit_id & member_id terlebih dahulu
  const requestedCreditIds: string[] = [];
  const requestedMemberIds: string[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') {
      return jsonResponse({ error: 'Setiap item batch harus berupa objek.' }, 400);
    }
    const cid = String(
      item.credit_id ??
        item.flexible_credit_id ??
        item.creditId ??
        item.flexibleCreditId ??
        item.id ??
        ''
    ).trim();
    if (cid) {
      requestedCreditIds.push(cid);
    } else {
      const mid = String(item.member_id ?? item.memberId ?? '').trim();
      if (mid) requestedMemberIds.push(mid);
    }
  }

  const [rowsById, activeRowsByMemberType] = await Promise.all([
    fetchFlexibleCreditsByIdsChunked(db, requestedCreditIds),
    fetchActiveFlexibleCreditsByMemberIdsChunked(db, requestedMemberIds),
  ]);

  interface PlannedBatchStep {
    creditId: string;
    row: FlexibleCreditD1Row;
    amount: number;
    txDate: string;
    method: string;
    notes?: string;
    explicitRef?: string;
    writeCashFlow: boolean;
  }

  const workingStates = new Map<string, FlexibleCreditEngineState>();
  const rowMetaById = new Map<string, FlexibleCreditD1Row>();
  const plannedSteps: PlannedBatchStep[] = [];

  for (let idx = 0; idx < rawItems.length; idx++) {
    const item = rawItems[idx]!;
    const cid = String(
      item.credit_id ??
        item.flexible_credit_id ??
        item.creditId ??
        item.flexibleCreditId ??
        item.id ??
        ''
    ).trim();

    let targetRow: FlexibleCreditD1Row | undefined;
    if (cid) {
      targetRow = rowsById.get(cid);
    } else {
      const mid = String(item.member_id ?? item.memberId ?? '').trim();
      const rawType = String(item.credit_type ?? item.creditType ?? '')
        .trim()
        .toUpperCase();
      if (!mid || !rawType) {
        return jsonResponse(
          {
            error: `Item batch #${idx + 1}: credit_id atau pasangan (member_id, credit_type) wajib diisi.`,
          },
          400
        );
      }
      if (!isValidFlexibleCreditType(rawType)) {
        return jsonResponse(
          { error: `Item batch #${idx + 1}: credit_type tidak valid (${rawType}).` },
          400
        );
      }
      targetRow = activeRowsByMemberType.get(
        `${mid}::${normalizeFlexibleCreditType(rawType)}`
      );
    }

    if (!targetRow) {
      return jsonResponse(
        { error: `Item batch #${idx + 1}: siklus piutang bergulir tidak ditemukan.` },
        404
      );
    }

    const currentState =
      workingStates.get(targetRow.id) ?? hydrateFlexibleCreditFromRow(targetRow);
    rowMetaById.set(targetRow.id, targetRow);

    if (currentState.status !== 'ACTIVE' || currentState.remaining_balance <= 0) {
      return jsonResponse(
        {
          error: `Item batch #${idx + 1}: siklus ${targetRow.id} sudah lunas atau tidak aktif.`,
        },
        409
      );
    }

    const settleFull = item.settle_full === true || item.settleFull === true;
    const rawItemAmt = item.amount ?? item.nominal;
    const amount =
      settleFull && (rawItemAmt === undefined || rawItemAmt === null || rawItemAmt === '')
        ? currentState.remaining_balance
        : parsePositiveIntAmount(rawItemAmt);

    if (amount === null) {
      return jsonResponse(
        {
          error: `Item batch #${idx + 1}: nominal angsuran harus berupa bilangan bulat > 0.`,
        },
        400
      );
    }
    if (amount > currentState.remaining_balance) {
      return jsonResponse(
        {
          error: `Item batch #${idx + 1}: nominal angsuran (${amount}) melebihi sisa piutang (${currentState.remaining_balance}).`,
        },
        400
      );
    }

    const rawItemTxDate =
      item.transaction_date ??
      item.transactionDate ??
      item.payment_date ??
      item.paymentDate;
    let txDate = topTxDate;
    if (rawItemTxDate !== undefined && rawItemTxDate !== null && rawItemTxDate !== '') {
      if (!isValidYmd(rawItemTxDate)) {
        return jsonResponse(
          {
            error: `Item batch #${idx + 1}: format transaction_date tidak valid. Gunakan YYYY-MM-DD.`,
          },
          400
        );
      }
      txDate = rawItemTxDate.trim();
    }

    const method =
      String(item.method ?? item.payment_method ?? item.paymentMethod ?? topMethod).trim() ||
      topMethod;
    const notes =
      typeof item.notes === 'string' && item.notes.trim() ? item.notes.trim() : topNotes;
    const explicitRef =
      typeof item.ref === 'string' && item.ref.trim()
        ? item.ref.trim()
        : typeof item.receipt_number === 'string' && item.receipt_number.trim()
          ? item.receipt_number.trim()
          : typeof item.receiptNumber === 'string' && item.receiptNumber.trim()
            ? item.receiptNumber.trim()
            : undefined;
    const writeCashFlow = recordCashFlow && !isShuCompensationMethod(method);

    // Simulasi sementara pada workingStates agar multiple items untuk siklus yang sama tervalidasi saldo
    const simulated = applyFlexibleCreditInstallment(currentState, {
      transactionDate: txDate,
      amount,
      method,
      ref: explicitRef,
      notes,
    });
    workingStates.set(targetRow.id, simulated.nextState);

    plannedSteps.push({
      creditId: targetRow.id,
      row: targetRow,
      amount,
      txDate,
      method,
      notes,
      explicitRef,
      writeCashFlow,
    });
  }

  // Reset workingStates untuk pass aplikasi final dengan ref bucket konsolidasi yang tepat
  workingStates.clear();
  const baseRefTypesMap = new Map<string, Set<FlexibleCreditType>>();
  for (const step of plannedSteps) {
    if (!step.writeCashFlow) continue;
    const baseRef = step.explicitRef || baseBatchRef;
    const set = baseRefTypesMap.get(baseRef) ?? new Set<FlexibleCreditType>();
    set.add(normalizeFlexibleCreditType(step.row.credit_type));
    baseRefTypesMap.set(baseRef, set);
  }

  const cashFlowAgg = new Map<
    string,
    {
      batchRef: string;
      creditType: FlexibleCreditType;
      amount: number;
      itemCount: number;
      creditIds: Set<string>;
      latestTxDate: string;
    }
  >();

  let minTxDate: string | null = null;
  let totalAmount = 0;
  const itemSummaries: Array<Record<string, unknown>> = [];

  for (const step of plannedSteps) {
    const prevState =
      workingStates.get(step.creditId) ?? hydrateFlexibleCreditFromRow(step.row);
    const baseRef = step.explicitRef || baseBatchRef;
    const sharesBaseRefAcrossTypes = (baseRefTypesMap.get(baseRef)?.size ?? 0) > 1;
    const bucketRef = sharesBaseRefAcrossTypes
      ? `${baseRef}-${prevState.credit_type}`
      : baseRef;

    const applied = applyFlexibleCreditInstallment(prevState, {
      transactionDate: step.txDate,
      amount: step.amount,
      method: step.method,
      ref: step.writeCashFlow ? bucketRef : step.explicitRef,
      notes: step.notes,
    });

    workingStates.set(step.creditId, applied.nextState);
    totalAmount += step.amount;
    minTxDate = pickEarliestDate(minTxDate, step.txDate);

    if (step.writeCashFlow) {
      const aggKey = `${bucketRef}::${prevState.credit_type}`;
      const existingAgg = cashFlowAgg.get(aggKey) ?? {
        batchRef: bucketRef,
        creditType: prevState.credit_type,
        amount: 0,
        itemCount: 0,
        creditIds: new Set<string>(),
        latestTxDate: step.txDate,
      };
      existingAgg.amount += step.amount;
      existingAgg.itemCount += 1;
      existingAgg.creditIds.add(step.creditId);
      if (step.txDate > existingAgg.latestTxDate) {
        existingAgg.latestTxDate = step.txDate;
      }
      cashFlowAgg.set(aggKey, existingAgg);
    }

    itemSummaries.push({
      credit_id: step.creditId,
      member_id: step.row.member_id,
      credit_type: prevState.credit_type,
      amount: step.amount,
      installmentNumber: applied.installmentNumber,
      isCycleClosed: applied.isCycleClosed,
      remaining_balance: applied.nextState.remaining_balance,
      status: applied.nextState.status,
      ref: step.writeCashFlow ? bucketRef : step.explicitRef ?? null,
    });
  }

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  const serializedCredits = [];
  let closedCount = 0;
  const closedSisaKliringMembers = new Map<string, string>();

  for (const [creditId, nextState] of workingStates.entries()) {
    const metaRow = rowMetaById.get(creditId)!;
    stmts.push(
      buildUpdateFlexibleCreditEngineStmt(
        db,
        metaRow.updated_at ?? null,
        nextState,
        nowIso
      )
    );
    if (nextState.status === 'PAID') {
      closedCount += 1;
      if (
        nextState.credit_type === 'SISA_KLIRING' &&
        nextState.remaining_balance === 0
      ) {
        closedSisaKliringMembers.set(
          nextState.member_id,
          nextState.closed_at || topTxDate
        );
      }
    }
    serializedCredits.push(
      serializeFlexibleCreditResponse(nextState, {
        member_nrp: metaRow.member_nrp,
        member_nama: metaRow.member_nama,
        member_satker: metaRow.member_satker,
        member_tanggal_lahir: metaRow.member_tanggal_lahir,
        updated_at: nowIso,
        asOfDate: getTodayJakartaIso(),
      })
    );
  }

  let cashFlowRecorded = false;
  const cashFlowRefs: string[] = [];

  if (recordCashFlow) {
    for (const agg of cashFlowAgg.values()) {
      if (agg.amount <= 0) continue;
      const desc = buildBatchInstallmentCashFlowDescription(
        agg.creditType,
        agg.batchRef,
        agg.itemCount,
        agg.creditIds.size,
        agg.amount
      );
      const prepared = await prepareUpsertFlexibleCreditBatchCashFlowStmt(db, {
        creditType: agg.creditType,
        direction: 'in',
        referenceId: agg.batchRef,
        amount: agg.amount,
        description: desc,
        periodYear: hasValidPeriod ? parsedPeriodYear : null,
        periodMonth: hasValidPeriod ? parsedPeriodMonth : null,
        transactionDate: agg.latestTxDate,
        createdBy: userId,
        nowIso,
        mergeDescription: (_existingDesc, nextAmt) =>
          buildBatchInstallmentCashFlowDescription(
            agg.creditType,
            agg.batchRef,
            agg.itemCount,
            agg.creditIds.size,
            nextAmt
          ),
      });
      if (prepared.stmt) {
        stmts.push(prepared.stmt);
        cashFlowRecorded = true;
        cashFlowRefs.push(agg.batchRef);
        minTxDate = pickEarliestDate(minTxDate, prepared.transactionDate);
      }
    }
  }

  if (minTxDate) {
    const dirtyStmt = buildMarkFiscalMonthDirtyStmt(db, minTxDate, nowIso);
    if (dirtyStmt) {
      stmts.push(dirtyStmt);
    }
  }

  stmts.push(buildBumpFlexibleCreditsSyncStmt(db));

  let membershipStatusUpdated: 'RESIGNED' | undefined;
  if (closedSisaKliringMembers.size > 0) {
    for (const [memberId, settledDate] of closedSisaKliringMembers.entries()) {
      stmts.push(
        buildUpgradeResignedDebtToResignedStmt(db, memberId, settledDate, nowIso)
      );
    }
    stmts.push(bumpSyncVersionStmt(db, 'anggota'));
    membershipStatusUpdated = 'RESIGNED';
  }

  await executeChunkedBatch(db, stmts, 40);

  return jsonResponse(
    {
      success: true,
      mode: 'batch',
      processedCount: plannedSteps.length,
      updatedCount: workingStates.size,
      closedCount,
      totalAmount,
      batchRef: baseBatchRef,
      cashFlowRecorded,
      cash_flow_recorded: cashFlowRecorded,
      cashFlowRefs,
      credits: serializedCredits,
      items: itemSummaries,
      ...(membershipStatusUpdated ? { membershipStatusUpdated } : {}),
    },
    200
  );
}

/**
 * Handler `POST` untuk `/api/flexible-credits/installments` dan `/api/flexible-credits/:id/installments`.
 * Mendukung pembayaran tunggal Angsuran ke-n, batch konsolidasi (`items`), dan pembatalan (`action='cancel_installment'`).
 */
export async function handleFlexibleCreditInstallmentPost(
  context: Parameters<AppPagesFunction>[0],
  explicitRouteId?: string
): Promise<Response> {
  const { request, env, data, params } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  const body = await parseJsonBody(request);
  if (!body) {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const routeCreditId = normalizeUrlRouteCreditId(params, explicitRouteId);
  const action = String(body.action || '').trim().toLowerCase();

  if (action === 'cancel_installment') {
    return executeCancelInstallment(env.DB, body, new URL(request.url), routeCreditId);
  }

  if (Array.isArray(body.items)) {
    return executeBatchInstallments(env.DB, data.user.id, body);
  }

  // Jalur pembayaran tunggal Angsuran ke-n
  const bodyCreditId = String(
    body.credit_id ??
      body.flexible_credit_id ??
      body.creditId ??
      body.flexibleCreditId ??
      ''
  ).trim();

  if (routeCreditId && bodyCreditId && routeCreditId !== bodyCreditId) {
    return jsonResponse(
      { error: 'credit_id pada URL dan body tidak cocok.' },
      400
    );
  }

  const effectiveCreditId = routeCreditId || bodyCreditId;
  let targetRow: FlexibleCreditD1Row | null = null;

  if (effectiveCreditId) {
    targetRow = await findFlexibleCreditById(env.DB, effectiveCreditId);
  } else {
    const memberId = String(body.member_id ?? body.memberId ?? '').trim();
    const rawCreditType = String(body.credit_type ?? body.creditType ?? '')
      .trim()
      .toUpperCase();
    if (!memberId || !rawCreditType) {
      return jsonResponse(
        { error: 'credit_id atau pasangan (member_id, credit_type) wajib diisi.' },
        400
      );
    }
    if (!isValidFlexibleCreditType(rawCreditType)) {
      return jsonResponse(
        { error: `Jenis piutang bergulir tidak valid: ${rawCreditType}.` },
        400
      );
    }
    targetRow = await findActiveFlexibleCredit(
      env.DB,
      memberId,
      normalizeFlexibleCreditType(rawCreditType)
    );
  }

  if (!targetRow) {
    return jsonResponse(
      { error: 'Siklus piutang bergulir tidak ditemukan.' },
      404
    );
  }

  const prevState = hydrateFlexibleCreditFromRow(targetRow);
  if (prevState.status !== 'ACTIVE' || prevState.remaining_balance <= 0) {
    return jsonResponse(
      { error: 'Siklus piutang ini sudah lunas (PAID).' },
      409
    );
  }

  const amount = parsePositiveIntAmount(body.amount ?? body.nominal);
  if (amount === null) {
    return jsonResponse(
      { error: 'Nominal angsuran (amount) harus berupa bilangan bulat > 0.' },
      400
    );
  }

  if (amount > prevState.remaining_balance) {
    return jsonResponse(
      {
        error: `Nominal angsuran (${amount}) melebihi sisa piutang (${prevState.remaining_balance}).`,
      },
      400
    );
  }

  const rawTxDate =
    body.transaction_date ??
    body.transactionDate ??
    body.payment_date ??
    body.paymentDate;
  let transactionDate: string;
  if (rawTxDate !== undefined && rawTxDate !== null && rawTxDate !== '') {
    if (!isValidYmd(rawTxDate)) {
      return jsonResponse(
        { error: 'Format transaction_date tidak valid. Gunakan YYYY-MM-DD.' },
        400
      );
    }
    transactionDate = rawTxDate.trim();
  } else {
    transactionDate = getTodayJakartaIso();
  }

  const method =
    String(body.method ?? body.payment_method ?? body.paymentMethod ?? 'tunai').trim() ||
    'tunai';
  const notes =
    typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : undefined;
  const recordCashFlow = !(
    body.record_cash_flow === false ||
    body.recordCashFlow === false ||
    body.audit === true ||
    body.audit_mode === true ||
    body.auditMode === true
  );
  const shouldWriteCashFlow = recordCashFlow && !isShuCompensationMethod(method);

  const explicitRef = String(
    body.ref ?? body.receipt_number ?? body.receiptNumber ?? ''
  ).trim();
  const installmentRef =
    explicitRef ||
    (shouldWriteCashFlow
      ? makeInstallmentRef(prevState.credit_type, transactionDate)
      : undefined);

  const { nextState, installmentNumber, isCycleClosed } =
    applyFlexibleCreditInstallment(prevState, {
      transactionDate,
      amount,
      method,
      ref: installmentRef,
      notes,
    });

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [
    buildUpdateFlexibleCreditEngineStmt(
      env.DB,
      targetRow.updated_at ?? null,
      nextState,
      nowIso
    ),
  ];

  let cashFlowRecorded = false;
  if (shouldWriteCashFlow) {
    const category = resolveFlexibleCreditCashFlowCategory(prevState.credit_type, 'in');
    if (category) {
      const cfRef = installmentRef || nextState.id;
      const desc = buildSingleInstallmentCashFlowDescription(
        prevState.credit_type,
        targetRow,
        installmentNumber,
        method,
        cfRef
      );
      stmts.push(
        buildInsertUnitFlexibleCreditCashFlowStmt(env.DB, {
          direction: 'in',
          amount,
          category,
          referenceId: cfRef,
          description: desc,
          transactionDate,
          createdBy: data.user.id,
          nowIso,
        })
      );
      const dirtyStmt = buildMarkFiscalMonthDirtyStmt(env.DB, transactionDate, nowIso);
      if (dirtyStmt) {
        stmts.push(dirtyStmt);
      }
      cashFlowRecorded = true;
    }
  }

  stmts.push(buildBumpFlexibleCreditsSyncStmt(env.DB));

  let membershipStatusUpdated: 'RESIGNED' | undefined;
  if (
    nextState.credit_type === 'SISA_KLIRING' &&
    isCycleClosed &&
    nextState.status === 'PAID' &&
    nextState.remaining_balance === 0
  ) {
    stmts.push(
      buildUpgradeResignedDebtToResignedStmt(
        env.DB,
        nextState.member_id,
        nextState.closed_at || transactionDate,
        nowIso
      ),
      bumpSyncVersionStmt(env.DB, 'anggota')
    );
    membershipStatusUpdated = 'RESIGNED';
  }

  await env.DB.batch(stmts);

  const serialized = serializeFlexibleCreditResponse(nextState, {
    member_nrp: targetRow.member_nrp,
    member_nama: targetRow.member_nama,
    member_satker: targetRow.member_satker,
    member_tanggal_lahir: targetRow.member_tanggal_lahir,
    updated_at: nowIso,
    asOfDate: getTodayJakartaIso(),
  });

  const [syncVersion, updatedMember, anggotaSyncVersion] = await Promise.all([
    fetchSyncVersionSafe(env.DB, 'flexible_credits'),
    membershipStatusUpdated
      ? fetchMemberRowSafe(env.DB, nextState.member_id)
      : Promise.resolve(null),
    membershipStatusUpdated
      ? fetchSyncVersionSafe(env.DB, 'anggota')
      : Promise.resolve(undefined),
  ]);

  return jsonResponse(
    {
      success: true,
      credit: serialized,
      flexible_credit: serialized,
      updated_credit: serialized,
      ...(syncVersion !== undefined ? { sync_version: syncVersion } : {}),
      installmentNumber,
      installment_number: installmentNumber,
      isCycleClosed,
      is_cycle_closed: isCycleClosed,
      cashFlowRecorded,
      cash_flow_recorded: cashFlowRecorded,
      receiptNumber: installmentRef ?? null,
      ...(membershipStatusUpdated ? { membershipStatusUpdated } : {}),
      ...(updatedMember ? { updated_member: updatedMember } : {}),
      ...(anggotaSyncVersion !== undefined ? { anggota_sync_version: anggotaSyncVersion } : {}),
    },
    200
  );
}

/**
 * Handler `DELETE` (atau pembatalan eksplisit) untuk `/api/flexible-credits/installments`
 * dan `/api/flexible-credits/:id/installments`.
 */
export async function handleFlexibleCreditInstallmentCancel(
  context: Parameters<AppPagesFunction>[0],
  explicitRouteId?: string
): Promise<Response> {
  const { request, env, data, params } = context;
  if (!data.user) {
    return jsonResponse({ error: 'Unauthorized: Sesi tidak ditemukan.' }, 401);
  }

  let body: Record<string, unknown> = {};
  try {
    const rawText = await request.text();
    if (rawText.trim()) {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return jsonResponse({ error: 'Format body JSON tidak valid.' }, 400);
  }

  const routeCreditId = normalizeUrlRouteCreditId(params, explicitRouteId);
  return executeCancelInstallment(env.DB, body, new URL(request.url), routeCreditId);
}

export const onRequestPost: AppPagesFunction = (context) =>
  handleFlexibleCreditInstallmentPost(context);

export const onRequestDelete: AppPagesFunction = (context) =>
  handleFlexibleCreditInstallmentCancel(context);
