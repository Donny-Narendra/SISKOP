import { supabase } from '../lib/supabaseClient';
import { fetchAllPaginatedSafe } from '../utils/supabasePagination';
import {
  extractYearMonthFromDate,
  getEffectivePeriodDateIso,
} from '../utils/depositCashFlowFormat';

export type FailedDebitStatus = 'active' | 'paid_off';

export type FailedDebitTxType =
  | 'disbursement'
  | 'topup'
  | 'note_adjustment'
  | 'payment';

export interface FailedDebitMember {
  id: string;
  nrp: string;
  nama: string;
  pangkat?: string | null;
  tanggal_lahir?: string | null;
}

export interface FailedDebitTransaction {
  id: string;
  failed_debit_id: string;
  member_id: string;
  tx_type: FailedDebitTxType;
  amount: number;
  balance_after: number;
  payment_method?: string | null;
  receipt_number?: string | null;
  tx_date: string;
  transaction_date?: string;
  period_year?: number | null;
  period_month?: number | null;
  description: string;
  created_by?: string | null;
  created_at: string;
}

export interface FailedDebitRecord {
  id: string;
  member_id: string;
  total_principal: number;
  total_paid: number;
  remaining_balance: number;
  status: FailedDebitStatus;
  notes?: string | null;
  transaction_date?: string;
  period_year?: number | null;
  period_month?: number | null;
  created_by?: string | null;
  created_at: string;
  updated_at: string;
  anggota?: FailedDebitMember | null;
  transactions?: FailedDebitTransaction[];
  latest_transaction?: FailedDebitTransaction | null;
  transaction_count?: number;
}

export interface FailedDebitSummary {
  totalActiveBalance: number;
  activeMemberCount: number;
  totalPaidAmount: number;
  paidOffCount: number;
}

export interface RecordOrTopupFailedDebitPayload {
  memberId: string;
  amount: number;
  txDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  description: string;
  recordCashOut?: boolean;
  userId?: string;
}

export interface RecordOrTopupFailedDebitResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  mode: 'created' | 'topup' | 'note_adjustment';
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
}

export interface FailedDebitPaymentPeriodAllocation {
  periodYear: number;
  periodMonth: number;
  amount: number;
}

export interface RecordFailedDebitPaymentPayload {
  failedDebitId: string;
  amount: number;
  paymentDate?: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  periodAllocations?: FailedDebitPaymentPeriodAllocation[];
  paymentMethod: string;
  notes?: string;
  recordCashIn?: boolean;
  userId?: string;
}

export interface RecordFailedDebitPaymentResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
  transactions?: FailedDebitTransaction[];
  receiptNumber: string;
  isPaidOff: boolean;
  cashFlowRecorded: boolean;
  cashFlowWarning?: string;
}

function isPostgrestColumnError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('column') ||
    msg.includes('schema cache')
  );
}

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function normalizeYmdDate(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return match[1];
  }
  return getTodayYmd();
}

export function resolveFailedDebitEffectivePeriod(params: {
  periodYear?: number | null;
  periodMonth?: number | null;
  fallbackDate?: string | null;
}): {
  periodYear: number;
  periodMonth: number;
  transactionDate: string;
} {
  const py = Number(params.periodYear);
  const pm = Number(params.periodMonth);
  if (
    Number.isInteger(py) &&
    py >= 1900 &&
    py <= 2100 &&
    Number.isInteger(pm) &&
    pm >= 1 &&
    pm <= 12
  ) {
    return {
      periodYear: py,
      periodMonth: pm,
      transactionDate: getEffectivePeriodDateIso(py, pm),
    };
  }

  const normalizedFallback = normalizeYmdDate(params.fallbackDate);
  const ym = extractYearMonthFromDate(normalizedFallback);
  if (ym) {
    return {
      periodYear: ym.year,
      periodMonth: ym.month,
      transactionDate: normalizedFallback,
    };
  }

  const today = getTodayYmd();
  const todayYm = extractYearMonthFromDate(today)!;
  return {
    periodYear: todayYm.year,
    periodMonth: todayYm.month,
    transactionDate: today,
  };
}

function normalizeMemberRelation(raw: any): FailedDebitMember | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || !row.id) return null;
  return {
    id: String(row.id),
    nrp: String(row.nrp || ''),
    nama: String(row.nama || ''),
    pangkat: row.pangkat ?? null,
    tanggal_lahir: row.tanggal_lahir ?? null,
  };
}

function formatMemberLabel(member?: FailedDebitMember | null, fallbackMemberId?: string): string {
  if (member) {
    const nrp = member.nrp?.trim();
    const nama = member.nama?.trim();
    if (nrp && nama) return `${nrp} - ${nama}`;
    if (nama) return nama;
    if (nrp) return nrp;
  }
  return fallbackMemberId ? `Anggota (${fallbackMemberId.slice(0, 8)})` : 'Anggota';
}

function normalizeTransactionRow(raw: any): FailedDebitTransaction {
  const txDate = String(raw.tx_date || raw.transaction_date || getTodayYmd());
  const effDate = String(raw.transaction_date || raw.tx_date || getTodayYmd());
  const ym = extractYearMonthFromDate(effDate);
  const py =
    raw.period_year !== undefined && raw.period_year !== null
      ? Number(raw.period_year)
      : ym?.year ?? null;
  const pm =
    raw.period_month !== undefined && raw.period_month !== null
      ? Number(raw.period_month)
      : ym?.month ?? null;

  return {
    id: String(raw.id),
    failed_debit_id: String(raw.failed_debit_id),
    member_id: String(raw.member_id),
    tx_type: raw.tx_type as FailedDebitTxType,
    amount: Math.round(Number(raw.amount) || 0),
    balance_after: Math.round(Number(raw.balance_after) || 0),
    payment_method: raw.payment_method ?? null,
    receipt_number: raw.receipt_number ?? null,
    tx_date: txDate,
    transaction_date: effDate,
    period_year: py,
    period_month: pm,
    description: String(raw.description || ''),
    created_by: raw.created_by ?? null,
    created_at: String(raw.created_at || new Date().toISOString()),
  };
}

const TX_TYPE_SORT_PRIORITY: Record<FailedDebitTxType, number> = {
  disbursement: 0,
  topup: 1,
  note_adjustment: 2,
  payment: 3,
};

function sortTransactionsChronologically(
  txs: FailedDebitTransaction[]
): FailedDebitTransaction[] {
  return [...txs].sort((a, b) => {
    const aDate = String(a.transaction_date || a.tx_date || '');
    const bDate = String(b.transaction_date || b.tx_date || '');
    const dateCmp = aDate.localeCompare(bDate);
    if (dateCmp !== 0) return dateCmp;
    const createdCmp = String(a.created_at || '').localeCompare(String(b.created_at || ''));
    if (createdCmp !== 0) return createdCmp;
    const prioA = TX_TYPE_SORT_PRIORITY[a.tx_type] ?? 99;
    const prioB = TX_TYPE_SORT_PRIORITY[b.tx_type] ?? 99;
    return prioA - prioB;
  });
}

function normalizeFailedDebitRow(raw: any): FailedDebitRecord {
  const rawTxs = Array.isArray(raw.transactions) ? raw.transactions : [];
  const sortedTxs = sortTransactionsChronologically(rawTxs.map(normalizeTransactionRow));
  const fallbackEffDate =
    String(
      raw.transaction_date ||
        sortedTxs[0]?.transaction_date ||
        sortedTxs[0]?.tx_date ||
        String(raw.created_at || '').slice(0, 10) ||
        getTodayYmd()
    ).slice(0, 10);
  const ym = extractYearMonthFromDate(fallbackEffDate);
  const py =
    raw.period_year !== undefined && raw.period_year !== null
      ? Number(raw.period_year)
      : ym?.year ?? null;
  const pm =
    raw.period_month !== undefined && raw.period_month !== null
      ? Number(raw.period_month)
      : ym?.month ?? null;

  return {
    id: String(raw.id),
    member_id: String(raw.member_id),
    total_principal: Math.round(Number(raw.total_principal) || 0),
    total_paid: Math.round(Number(raw.total_paid) || 0),
    remaining_balance: Math.round(Number(raw.remaining_balance) || 0),
    status: (raw.status === 'paid_off' ? 'paid_off' : 'active') as FailedDebitStatus,
    notes: raw.notes ?? null,
    transaction_date: fallbackEffDate,
    period_year: py,
    period_month: pm,
    created_by: raw.created_by ?? null,
    created_at: String(raw.created_at || ''),
    updated_at: String(raw.updated_at || ''),
    anggota: normalizeMemberRelation(raw.anggota),
    transactions: sortedTxs,
    latest_transaction: sortedTxs.length > 0 ? sortedTxs[sortedTxs.length - 1] : null,
    transaction_count: sortedTxs.length,
  };
}

async function insertCashFlowEntrySafe(entry: {
  direction: 'in' | 'out';
  category: string;
  amount: number;
  reference_id: string;
  description: string;
  transaction_date: string;
  created_at: string;
}): Promise<{ recorded: boolean; warning?: string }> {
  try {
    const cfTable: any = supabase.from('cash_flow');
    if (!cfTable || typeof cfTable.insert !== 'function') {
      return { recorded: false, warning: 'Tabel arus kas tidak tersedia.' };
    }

    let res = await cfTable.insert([entry]);
    if (res?.error && isPostgrestColumnError(res.error)) {
      const { transaction_date: _txDateOmitted, ...withoutTxDate } = entry;
      res = await cfTable.insert([withoutTxDate]);
      if (res?.error && isPostgrestColumnError(res.error)) {
        const { description: _descOmitted, ...fallbackEntry } = withoutTxDate;
        res = await cfTable.insert([fallbackEntry]);
      }
    }

    if (res?.error) {
      console.warn('Gagal mencatat mutasi Gagal Debet ke cash_flow:', res.error);
      return {
        recorded: false,
        warning: `Data Gagal Debet tersimpan, namun sinkronisasi ke Arus Kas gagal: ${res.error.message || 'Kesalahan database'}`,
      };
    }

    return { recorded: true };
  } catch (err: any) {
    console.warn('Exception saat sinkronisasi Gagal Debet ke cash_flow:', err);
    return {
      recorded: false,
      warning: `Data Gagal Debet tersimpan, namun sinkronisasi ke Arus Kas gagal: ${err?.message || 'Kesalahan jaringan'}`,
    };
  }
}

export async function getAllFailedDebits(
  statusFilter: 'active' | 'paid_off' | 'all' = 'all'
): Promise<FailedDebitRecord[]> {
  const selectColumnsWithPeriod =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, transaction_date, period_year, period_month, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir), transactions:failed_debit_transactions(id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, transaction_date, period_year, period_month, description, created_by, created_at)';
  const selectColumnsLegacy =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir), transactions:failed_debit_transactions(id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at)';

  const runQuery = (cols: string) =>
    fetchAllPaginatedSafe<any>(() => {
      let q: any = supabase.from('failed_debits').select(cols);
      if (statusFilter !== 'all' && typeof q.eq === 'function') {
        q = q.eq('status', statusFilter);
      }
      if (typeof q.order === 'function') {
        q = q.order('updated_at', { ascending: false });
      }
      return q;
    });

  let { data, error } = await runQuery(selectColumnsWithPeriod);
  if (error && isPostgrestColumnError(error)) {
    ({ data, error } = await runQuery(selectColumnsLegacy));
  }

  if (error) {
    throw new Error(error.message || 'Gagal memuat daftar Gagal Debet.');
  }

  return (data || []).map(normalizeFailedDebitRow);
}

export function computeFailedDebitSummary(records: FailedDebitRecord[]): FailedDebitSummary {
  let totalActiveBalance = 0;
  let activeMemberCount = 0;
  let totalPaidAmount = 0;
  let paidOffCount = 0;

  for (const rec of records) {
    totalPaidAmount += Math.round(Number(rec.total_paid) || 0);
    if (rec.status === 'active') {
      activeMemberCount += 1;
      totalActiveBalance += Math.round(Number(rec.remaining_balance) || 0);
    } else if (rec.status === 'paid_off') {
      paidOffCount += 1;
    }
  }

  return {
    totalActiveBalance,
    activeMemberCount,
    totalPaidAmount,
    paidOffCount,
  };
}

async function insertFailedDebitHeaderSafe(row: Record<string, any>): Promise<any> {
  let res = await supabase
    .from('failed_debits')
    .insert(row)
    .select(
      'id, member_id, total_principal, total_paid, remaining_balance, status, notes, transaction_date, period_year, period_month, created_by, created_at, updated_at'
    )
    .single();

  if (res.error && isPostgrestColumnError(res.error)) {
    const {
      transaction_date: _td,
      period_year: _py,
      period_month: _pm,
      ...legacyRow
    } = row;
    res = await supabase
      .from('failed_debits')
      .insert(legacyRow)
      .select(
        'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at'
      )
      .single();
  }

  if (res.error || !res.data) {
    throw new Error(res.error?.message || 'Gagal menyimpan rekening Gagal Debet.');
  }
  return res.data;
}

async function insertFailedDebitTxSafe(row: Record<string, any>): Promise<any> {
  let res = await supabase
    .from('failed_debit_transactions')
    .insert(row)
    .select('*')
    .single();

  if (res.error && isPostgrestColumnError(res.error)) {
    const {
      transaction_date: _td,
      period_year: _py,
      period_month: _pm,
      ...legacyRow
    } = row;
    res = await supabase
      .from('failed_debit_transactions')
      .insert(legacyRow)
      .select('*')
      .single();
  }

  if (res.error || !res.data) {
    throw new Error(res.error?.message || 'Gagal mencatat mutasi Gagal Debet.');
  }
  return res.data;
}

export async function recordOrTopupFailedDebit(
  payload: RecordOrTopupFailedDebitPayload
): Promise<RecordOrTopupFailedDebitResult> {
  const memberId = String(payload.memberId || '').trim();
  if (!memberId) {
    throw new Error('Anggota wajib dipilih terlebih dahulu.');
  }

  const cleanDesc = String(payload.description || '').trim();
  if (!cleanDesc) {
    throw new Error('Keterangan / catatan gagal debet wajib diisi.');
  }

  const rawAmount = Number(payload.amount);
  if (!Number.isFinite(rawAmount) || rawAmount < 0) {
    throw new Error('Nominal talangan gagal debet tidak boleh negatif.');
  }
  const cleanAmount = Math.round(rawAmount);

  const effectivePeriod = resolveFailedDebitEffectivePeriod({
    periodYear: payload.periodYear,
    periodMonth: payload.periodMonth,
    fallbackDate: payload.transactionDate ?? payload.txDate,
  });

  // Cek apakah anggota sudah memiliki rekening gagal debet aktif
  const { data: existingActive, error: findErr } = await supabase
    .from('failed_debits')
    .select('id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at')
    .eq('member_id', memberId)
    .eq('status', 'active')
    .maybeSingle();

  if (findErr) {
    throw new Error(findErr.message || 'Gagal memeriksa rekening Gagal Debet aktif anggota.');
  }

  // Ambil identitas anggota untuk deskripsi cash_flow
  const { data: memberRow } = await supabase
    .from('anggota')
    .select('id, nrp, nama, tanggal_lahir')
    .eq('id', memberId)
    .maybeSingle();

  const memberInfo = normalizeMemberRelation(memberRow);
  const memberLabel = formatMemberLabel(memberInfo, memberId);
  const nowIso = new Date().toISOString();

  let savedRecord: FailedDebitRecord;
  let savedTx: FailedDebitTransaction;
  let mode: 'created' | 'topup' | 'note_adjustment';

  if (existingActive) {
    const newTotalPrincipal = Math.round(Number(existingActive.total_principal || 0)) + cleanAmount;
    const newRemaining = Math.round(Number(existingActive.remaining_balance || 0)) + cleanAmount;
    const txType: FailedDebitTxType = cleanAmount > 0 ? 'topup' : 'note_adjustment';
    mode = cleanAmount > 0 ? 'topup' : 'note_adjustment';

    const { data: updatedRow, error: updErr } = await supabase
      .from('failed_debits')
      .update({
        total_principal: newTotalPrincipal,
        remaining_balance: newRemaining,
        notes: cleanDesc,
        updated_at: nowIso,
      })
      .eq('id', existingActive.id)
      .select('id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at')
      .single();

    if (updErr || !updatedRow) {
      throw new Error(updErr?.message || 'Gagal memperbarui saldo Gagal Debet anggota.');
    }

    const txRow = await insertFailedDebitTxSafe({
      failed_debit_id: existingActive.id,
      member_id: memberId,
      tx_type: txType,
      amount: cleanAmount,
      balance_after: newRemaining,
      tx_date: effectivePeriod.transactionDate,
      transaction_date: effectivePeriod.transactionDate,
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      description: cleanDesc,
      created_by: payload.userId || null,
    });

    savedTx = normalizeTransactionRow(txRow);
    savedRecord = normalizeFailedDebitRow({
      ...updatedRow,
      anggota: memberInfo,
      transactions: [savedTx],
    });
  } else {
    if (cleanAmount <= 0) {
      throw new Error('Nominal talangan baru harus lebih besar dari Rp 0.');
    }
    mode = 'created';

    const insertedRow = await insertFailedDebitHeaderSafe({
      member_id: memberId,
      total_principal: cleanAmount,
      total_paid: 0,
      remaining_balance: cleanAmount,
      status: 'active',
      notes: cleanDesc,
      transaction_date: effectivePeriod.transactionDate,
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      created_by: payload.userId || null,
    });

    const txRow = await insertFailedDebitTxSafe({
      failed_debit_id: insertedRow.id,
      member_id: memberId,
      tx_type: 'disbursement',
      amount: cleanAmount,
      balance_after: cleanAmount,
      tx_date: effectivePeriod.transactionDate,
      transaction_date: effectivePeriod.transactionDate,
      period_year: effectivePeriod.periodYear,
      period_month: effectivePeriod.periodMonth,
      description: cleanDesc,
      created_by: payload.userId || null,
    });

    savedTx = normalizeTransactionRow(txRow);
    savedRecord = normalizeFailedDebitRow({
      ...insertedRow,
      anggota: memberInfo,
      transactions: [savedTx],
    });
  }

  let cashFlowRecorded = false;
  let cashFlowWarning: string | undefined;

  if (cleanAmount > 0) {
    const cfRes = await insertCashFlowEntrySafe({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: cleanAmount,
      reference_id: savedRecord.id,
      description: `Dana Talangan Gagal Debet — ${memberLabel} (${cleanDesc})`,
      transaction_date: effectivePeriod.transactionDate,
      created_at: nowIso,
    });
    if (!cfRes.recorded) {
      throw new Error(
        cfRes.warning ||
          'Gagal mencatat pengeluaran kas Gagal Debet ke Laporan Keuangan.'
      );
    }
    cashFlowRecorded = cfRes.recorded;
    cashFlowWarning = cfRes.warning;
  }

  return {
    record: savedRecord,
    transaction: savedTx,
    mode,
    cashFlowRecorded,
    cashFlowWarning,
  };
}

export async function recordFailedDebitPayment(
  payload: RecordFailedDebitPaymentPayload
): Promise<RecordFailedDebitPaymentResult> {
  const failedDebitId = String(payload.failedDebitId || '').trim();
  if (!failedDebitId) {
    throw new Error('Rekening Gagal Debet tidak valid.');
  }

  const rawAmount = Number(payload.amount);
  if (!Number.isFinite(rawAmount) || Math.round(rawAmount) <= 0) {
    throw new Error('Nominal pembayaran harus lebih besar dari Rp 0.');
  }
  const cleanAmount = Math.round(rawAmount);
  const cleanMethod = String(payload.paymentMethod || 'tunai').trim() || 'tunai';
  const cleanNotes = String(payload.notes || '').trim();

  const rawAllocations = Array.isArray(payload.periodAllocations)
    ? payload.periodAllocations
    : [];
  let normalizedAllocations: Array<{
    periodYear: number;
    periodMonth: number;
    transactionDate: string;
    amount: number;
  }> = [];

  if (rawAllocations.length > 0) {
    let allocSum = 0;
    normalizedAllocations = rawAllocations.map((alloc) => {
      const allocAmt = Math.round(Number(alloc.amount) || 0);
      if (allocAmt <= 0) {
        throw new Error('Nominal alokasi pembayaran per periode harus lebih besar dari Rp 0.');
      }
      const eff = resolveFailedDebitEffectivePeriod({
        periodYear: alloc.periodYear,
        periodMonth: alloc.periodMonth,
      });
      allocSum += allocAmt;
      return {
        periodYear: eff.periodYear,
        periodMonth: eff.periodMonth,
        transactionDate: eff.transactionDate,
        amount: allocAmt,
      };
    });
    if (allocSum !== cleanAmount) {
      throw new Error(
        `Total alokasi periode (Rp ${allocSum.toLocaleString('id-ID')}) harus sama dengan nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}).`
      );
    }
  } else {
    const eff = resolveFailedDebitEffectivePeriod({
      periodYear: payload.periodYear,
      periodMonth: payload.periodMonth,
      fallbackDate: payload.transactionDate ?? payload.paymentDate,
    });
    normalizedAllocations = [
      {
        periodYear: eff.periodYear,
        periodMonth: eff.periodMonth,
        transactionDate: eff.transactionDate,
        amount: cleanAmount,
      },
    ];
  }

  const { data: current, error: fetchErr } = await supabase
    .from('failed_debits')
    .select(
      'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir)'
    )
    .eq('id', failedDebitId)
    .single();

  if (fetchErr || !current) {
    throw new Error(fetchErr?.message || 'Data rekening Gagal Debet tidak ditemukan.');
  }

  if (current.status !== 'active') {
    throw new Error('Rekening Gagal Debet ini sudah berstatus lunas.');
  }

  const currentRemaining = Math.round(Number(current.remaining_balance || 0));
  if (currentRemaining <= 0) {
    throw new Error('Sisa hutang talangan sudah Rp 0.');
  }
  if (cleanAmount > currentRemaining) {
    throw new Error(
      `Nominal pembayaran (Rp ${cleanAmount.toLocaleString('id-ID')}) melebihi sisa hutang talangan (Rp ${currentRemaining.toLocaleString('id-ID')}).`
    );
  }

  const newTotalPaid = Math.round(Number(current.total_paid || 0)) + cleanAmount;
  const newRemaining = Math.max(0, currentRemaining - cleanAmount);
  const newStatus: FailedDebitStatus = newRemaining === 0 ? 'paid_off' : 'active';
  const receiptNumber = `KW-GD-${Date.now().toString().slice(-6)}`;
  const nowIso = new Date().toISOString();
  const txDescription = cleanNotes || 'Pembayaran Angsuran Gagal Debet';

  const { data: updatedRow, error: updErr } = await supabase
    .from('failed_debits')
    .update({
      total_paid: newTotalPaid,
      remaining_balance: newRemaining,
      status: newStatus,
      updated_at: nowIso,
    })
    .eq('id', failedDebitId)
    .select('id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at')
    .single();

  if (updErr || !updatedRow) {
    throw new Error(updErr?.message || 'Gagal memperbarui status pelunasan Gagal Debet.');
  }

  const memberInfo = normalizeMemberRelation((current as any).anggota);
  const memberLabel = formatMemberLabel(memberInfo, String(current.member_id));

  let runningBalance = currentRemaining;
  const savedTxs: FailedDebitTransaction[] = [];
  let cashFlowRecorded = false;
  let cashFlowWarning: string | undefined;

  for (const alloc of normalizedAllocations) {
    runningBalance = Math.max(0, runningBalance - alloc.amount);

    const txRow = await insertFailedDebitTxSafe({
      failed_debit_id: failedDebitId,
      member_id: current.member_id,
      tx_type: 'payment',
      amount: alloc.amount,
      balance_after: runningBalance,
      payment_method: cleanMethod,
      receipt_number: receiptNumber,
      tx_date: alloc.transactionDate,
      transaction_date: alloc.transactionDate,
      period_year: alloc.periodYear,
      period_month: alloc.periodMonth,
      description: txDescription,
      created_by: payload.userId || null,
    });
    savedTxs.push(normalizeTransactionRow(txRow));

    if (alloc.amount > 0) {
      const cfRes = await insertCashFlowEntrySafe({
        direction: 'in',
        category: 'PELUNASAN_GAGAL_DEBET',
        amount: alloc.amount,
        reference_id: failedDebitId,
        description: `Pelunasan Gagal Debet (${receiptNumber}) — ${memberLabel} (Sisa: Rp ${runningBalance.toLocaleString('id-ID')})`,
        transaction_date: alloc.transactionDate,
        created_at: nowIso,
      });
      if (!cfRes.recorded) {
        throw new Error(
          cfRes.warning ||
            'Gagal mencatat pemasukan kas pelunasan Gagal Debet ke Laporan Keuangan.'
        );
      }
      cashFlowRecorded = cfRes.recorded;
      cashFlowWarning = cfRes.warning;
    }
  }

  const lastSavedTx = savedTxs[savedTxs.length - 1];
  const savedRecord = normalizeFailedDebitRow({
    ...updatedRow,
    anggota: memberInfo,
    transactions: savedTxs,
  });

  return {
    record: savedRecord,
    transaction: lastSavedTx,
    transactions: savedTxs,
    receiptNumber,
    isPaidOff: newStatus === 'paid_off',
    cashFlowRecorded,
    cashFlowWarning,
  };
}

export async function getFailedDebitHistory(
  failedDebitId: string
): Promise<FailedDebitTransaction[]> {
  if (!failedDebitId) return [];

  const selectWithPeriod =
    'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, transaction_date, period_year, period_month, description, created_by, created_at';
  const selectLegacy =
    'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at';

  let res: any = await supabase
    .from('failed_debit_transactions')
    .select(selectWithPeriod)
    .eq('failed_debit_id', failedDebitId)
    .order('tx_date', { ascending: true })
    .order('created_at', { ascending: true });

  if (res.error && isPostgrestColumnError(res.error)) {
    res = await supabase
      .from('failed_debit_transactions')
      .select(selectLegacy)
      .eq('failed_debit_id', failedDebitId)
      .order('tx_date', { ascending: true })
      .order('created_at', { ascending: true });
  }

  if (res.error) {
    throw new Error(res.error.message || 'Gagal memuat riwayat mutasi Gagal Debet.');
  }

  return sortTransactionsChronologically((res.data || []).map(normalizeTransactionRow));
}

export interface FailedDebitExportTransaction extends FailedDebitTransaction {
  nrp: string;
  nama: string;
}

export interface FailedDebitExportDataResult {
  records: FailedDebitRecord[];
  transactions: FailedDebitExportTransaction[];
}

export async function getAllFailedDebitDataForExport(
  statusFilter: 'active' | 'paid_off' | 'all' = 'all'
): Promise<FailedDebitExportDataResult> {
  const selectRecordColsWithPeriod =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, transaction_date, period_year, period_month, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir)';
  const selectRecordColsLegacy =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir)';

  const runRecordQuery = (cols: string) =>
    fetchAllPaginatedSafe<any>(() => {
      let q: any = supabase.from('failed_debits').select(cols);
      if (statusFilter !== 'all' && typeof q.eq === 'function') {
        q = q.eq('status', statusFilter);
      }
      if (typeof q.order === 'function') {
        q = q.order('updated_at', { ascending: false });
      }
      return q;
    });

  let { data: rawRecords, error: recErr } = await runRecordQuery(selectRecordColsWithPeriod);
  if (recErr && isPostgrestColumnError(recErr)) {
    ({ data: rawRecords, error: recErr } = await runRecordQuery(selectRecordColsLegacy));
  }

  if (recErr) {
    throw new Error(recErr.message || 'Gagal memuat data Gagal Debet untuk ekspor.');
  }

  const selectTxColsWithPeriod =
    'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, transaction_date, period_year, period_month, description, created_by, created_at';
  const selectTxColsLegacy =
    'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at';

  const runTxQuery = (cols: string) =>
    fetchAllPaginatedSafe<any>(() => {
      let q: any = supabase.from('failed_debit_transactions').select(cols);
      if (typeof q.order === 'function') {
        q = q.order('tx_date', { ascending: true });
        if (typeof q.order === 'function') {
          q = q.order('created_at', { ascending: true });
        }
      }
      return q;
    });

  let { data: rawTxs, error: txErr } = await runTxQuery(selectTxColsWithPeriod);
  if (txErr && isPostgrestColumnError(txErr)) {
    ({ data: rawTxs, error: txErr } = await runTxQuery(selectTxColsLegacy));
  }

  if (txErr) {
    throw new Error(txErr.message || 'Gagal memuat riwayat mutasi Gagal Debet untuk ekspor.');
  }

  const recordIdsSet = new Set<string>((rawRecords || []).map((r: any) => String(r.id)));
  const txsByRecordId = new Map<string, FailedDebitTransaction[]>();
  const memberByRecordId = new Map<string, { nrp: string; nama: string }>();

  for (const r of rawRecords || []) {
    const member = normalizeMemberRelation(r.anggota);
    memberByRecordId.set(String(r.id), {
      nrp: member?.nrp || '-',
      nama: member?.nama || 'Anggota',
    });
  }

  const normalizedTxs: FailedDebitExportTransaction[] = [];
  const allNormalized = sortTransactionsChronologically(
    (rawTxs || [])
      .filter((t: any) => recordIdsSet.has(String(t.failed_debit_id)))
      .map(normalizeTransactionRow)
  );

  for (const tx of allNormalized) {
    const list = txsByRecordId.get(tx.failed_debit_id) || [];
    list.push(tx);
    txsByRecordId.set(tx.failed_debit_id, list);

    const memberInfo = memberByRecordId.get(tx.failed_debit_id);
    normalizedTxs.push({
      ...tx,
      nrp: memberInfo?.nrp || '-',
      nama: memberInfo?.nama || 'Anggota',
    });
  }

  const records = (rawRecords || []).map((r: any) =>
    normalizeFailedDebitRow({
      ...r,
      transactions: txsByRecordId.get(String(r.id)) || [],
    })
  );

  return {
    records,
    transactions: normalizedTxs,
  };
}

export type FailedDebitImportMode = 'overwrite' | 'append';

export interface FailedDebitImportBatchRow {
  rowNumber: number;
  memberId: string;
  nrp: string;
  nama: string;
  pangkat?: string;
  totalTalangan: number;
  sudahDibayar: number;
  sisaHutang: number;
  status: FailedDebitStatus;
  catatan: string;
  periodYear?: number | null;
  periodMonth?: number | null;
  transactionDate?: string | null;
  paymentPeriodYear?: number | null;
  paymentPeriodMonth?: number | null;
  paymentTransactionDate?: string | null;
}

export interface FailedDebitImportBatchError {
  rowNumber: number;
  nrp: string;
  nama: string;
  reason: string;
}

export interface FailedDebitImportBatchResult {
  successCount: number;
  failedCount: number;
  errors: FailedDebitImportBatchError[];
}

async function recordImportCashFlowEntries(params: {
  referenceId: string;
  nrp: string;
  nama: string;
  totalTalangan: number;
  sudahDibayar: number;
  remainingAfter: number;
  catatan: string;
  disbursementDate: string;
  paymentDate: string;
  nowIso: string;
}): Promise<void> {
  const memberLabel = `${params.nrp} - ${params.nama}`;

  if (params.totalTalangan > 0) {
    const cfOut = await insertCashFlowEntrySafe({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: Math.round(params.totalTalangan),
      reference_id: params.referenceId,
      description: `Dana Talangan Gagal Debet (Import) — ${memberLabel} (${params.catatan})`,
      transaction_date: params.disbursementDate,
      created_at: params.nowIso,
    });
    if (!cfOut.recorded) {
      throw new Error(
        cfOut.warning ||
          'Gagal mencatat pengeluaran kas Gagal Debet (Import) ke Laporan Keuangan.'
      );
    }
  }

  if (params.sudahDibayar > 0) {
    const cfIn = await insertCashFlowEntrySafe({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: Math.round(params.sudahDibayar),
      reference_id: params.referenceId,
      description: `Pelunasan Gagal Debet (Import) — ${memberLabel} (Sisa: Rp ${Math.round(params.remainingAfter).toLocaleString('id-ID')})`,
      transaction_date: params.paymentDate,
      created_at: params.nowIso,
    });
    if (!cfIn.recorded) {
      throw new Error(
        cfIn.warning ||
          'Gagal mencatat pemasukan kas pelunasan Gagal Debet (Import) ke Laporan Keuangan.'
      );
    }
  }
}

async function createImportedFailedDebitRecord(params: {
  memberId: string;
  nrp: string;
  nama: string;
  totalTalangan: number;
  sudahDibayar: number;
  sisaHutang: number;
  status: FailedDebitStatus;
  catatan: string;
  disbursementPeriod: { periodYear: number; periodMonth: number; transactionDate: string };
  paymentPeriod: { periodYear: number; periodMonth: number; transactionDate: string };
  nowIso: string;
  recordCashFlow?: boolean;
  userId?: string;
}): Promise<void> {
  const insertedRow = await insertFailedDebitHeaderSafe({
    member_id: params.memberId,
    total_principal: params.totalTalangan,
    total_paid: params.sudahDibayar,
    remaining_balance: params.sisaHutang,
    status: params.status,
    notes: params.catatan,
    transaction_date: params.disbursementPeriod.transactionDate,
    period_year: params.disbursementPeriod.periodYear,
    period_month: params.disbursementPeriod.periodMonth,
    created_by: params.userId || null,
    created_at: params.nowIso,
    updated_at: params.nowIso,
  });

  await insertFailedDebitTxSafe({
    failed_debit_id: insertedRow.id,
    member_id: params.memberId,
    tx_type: 'disbursement',
    amount: params.totalTalangan,
    balance_after: params.totalTalangan,
    tx_date: params.disbursementPeriod.transactionDate,
    transaction_date: params.disbursementPeriod.transactionDate,
    period_year: params.disbursementPeriod.periodYear,
    period_month: params.disbursementPeriod.periodMonth,
    description: params.catatan,
    created_by: params.userId || null,
  });

  if (params.sudahDibayar > 0) {
    const balanceAfterPayment = Math.max(0, params.totalTalangan - params.sudahDibayar);
    await insertFailedDebitTxSafe({
      failed_debit_id: insertedRow.id,
      member_id: params.memberId,
      tx_type: 'payment',
      amount: params.sudahDibayar,
      balance_after: balanceAfterPayment,
      tx_date: params.paymentPeriod.transactionDate,
      transaction_date: params.paymentPeriod.transactionDate,
      period_year: params.paymentPeriod.periodYear,
      period_month: params.paymentPeriod.periodMonth,
      description: 'Pembayaran Terakumulasi (Import)',
      created_by: params.userId || null,
    });
  }

  await recordImportCashFlowEntries({
    referenceId: String(insertedRow.id),
    nrp: params.nrp,
    nama: params.nama,
    totalTalangan: params.totalTalangan,
    sudahDibayar: params.sudahDibayar,
    remainingAfter: params.sisaHutang,
    catatan: params.catatan,
    disbursementDate: params.disbursementPeriod.transactionDate,
    paymentDate: params.paymentPeriod.transactionDate,
    nowIso: params.nowIso,
  });
}

export async function importFailedDebitsBatch(
  validRows: FailedDebitImportBatchRow[],
  options: {
    importMode?: FailedDebitImportMode;
    recordCashFlow?: boolean;
    userId?: string;
    periodYear?: number | null;
    periodMonth?: number | null;
    transactionDate?: string | null;
  },
  onProgress?: (current: number, total: number, label: string) => void
): Promise<FailedDebitImportBatchResult> {
  const importMode: FailedDebitImportMode = options.importMode ?? 'overwrite';
  const shouldRecordCash = true;
  const clearedMemberIds = new Set<string>();
  let successCount = 0;
  let failedCount = 0;
  const errors: FailedDebitImportBatchError[] = [];

  for (let i = 0; i < validRows.length; i++) {
    const row = validRows[i];
    onProgress?.(i + 1, validRows.length, `${row.nrp} - ${row.nama}`);

    try {
      const totalTalangan = Math.max(0, Math.round(Number(row.totalTalangan) || 0));
      const sudahDibayar = Math.max(0, Math.round(Number(row.sudahDibayar) || 0));
      const sisaHutang = Math.max(0, Math.round(Number(row.sisaHutang) || 0));
      const rowStatus: FailedDebitStatus = row.status === 'paid_off' ? 'paid_off' : 'active';
      const catatan = String(row.catatan || '').trim() || 'Import Data Gagal Debet';
      const nowIso = new Date().toISOString();

      const disbursementPeriod = resolveFailedDebitEffectivePeriod({
        periodYear: row.periodYear ?? options.periodYear,
        periodMonth: row.periodMonth ?? options.periodMonth,
        fallbackDate: row.transactionDate ?? options.transactionDate,
      });

      const paymentPeriod = resolveFailedDebitEffectivePeriod({
        periodYear:
          row.paymentPeriodYear ??
          (row.paymentTransactionDate ? null : disbursementPeriod.periodYear),
        periodMonth:
          row.paymentPeriodMonth ??
          (row.paymentTransactionDate ? null : disbursementPeriod.periodMonth),
        fallbackDate: row.paymentTransactionDate ?? disbursementPeriod.transactionDate,
      });

      if (importMode === 'overwrite') {
        if (!clearedMemberIds.has(row.memberId)) {
          const { data: oldRecords, error: fetchOldErr } = await supabase
            .from('failed_debits')
            .select('id')
            .eq('member_id', row.memberId);

          if (fetchOldErr) {
            throw new Error(fetchOldErr.message || 'Gagal mengambil daftar rekening Gagal Debet lama.');
          }

          const oldRecordIds = (oldRecords || []).map((r: any) => String(r.id)).filter(Boolean);
          if (oldRecordIds.length > 0) {
            const { error: delCfErr } = await supabase
              .from('cash_flow')
              .delete()
              .in('reference_id', oldRecordIds)
              .in('category', ['TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET']);

            if (delCfErr) {
              throw new Error(delCfErr.message || 'Gagal membersihkan mutasi arus kas Gagal Debet lama.');
            }
          }

          const { error: delTxErr } = await supabase
            .from('failed_debit_transactions')
            .delete()
            .eq('member_id', row.memberId);

          if (delTxErr) {
            throw new Error(delTxErr.message || 'Gagal membersihkan riwayat mutasi Gagal Debet lama.');
          }

          const { error: delRecErr } = await supabase
            .from('failed_debits')
            .delete()
            .eq('member_id', row.memberId);

          if (delRecErr) {
            throw new Error(delRecErr.message || 'Gagal membersihkan saldo Gagal Debet lama.');
          }

          clearedMemberIds.add(row.memberId);
        }

        await createImportedFailedDebitRecord({
          memberId: row.memberId,
          nrp: row.nrp,
          nama: row.nama,
          totalTalangan,
          sudahDibayar,
          sisaHutang,
          status: rowStatus,
          catatan,
          disbursementPeriod,
          paymentPeriod,
          nowIso,
          recordCashFlow: shouldRecordCash,
          userId: options.userId,
        });
        successCount += 1;
      } else {
        const { data: existingActive, error: findErr } = await supabase
          .from('failed_debits')
          .select('id, total_principal, total_paid, remaining_balance, status')
          .eq('member_id', row.memberId)
          .eq('status', 'active')
          .maybeSingle();

        if (findErr) {
          throw new Error(findErr.message || 'Gagal memeriksa rekening Gagal Debet aktif anggota.');
        }

        if (existingActive) {
          const newPrincipal =
            Math.round(Number(existingActive.total_principal || 0)) + totalTalangan;
          const newPaid = Math.round(Number(existingActive.total_paid || 0)) + sudahDibayar;
          const newRemaining = Math.max(0, newPrincipal - newPaid);
          const balanceAfterTopup =
            Math.round(Number(existingActive.remaining_balance || 0)) + totalTalangan;
          const newStatus: FailedDebitStatus = newRemaining === 0 ? 'paid_off' : 'active';

          const { error: updErr } = await supabase
            .from('failed_debits')
            .update({
              total_principal: newPrincipal,
              total_paid: newPaid,
              remaining_balance: newRemaining,
              status: newStatus,
              notes: catatan,
              updated_at: nowIso,
            })
            .eq('id', existingActive.id)
            .select('id')
            .single();

          if (updErr) {
            throw new Error(updErr.message || 'Gagal memperbarui saldo Gagal Debet anggota.');
          }

          if (totalTalangan > 0 || sudahDibayar === 0) {
            await insertFailedDebitTxSafe({
              failed_debit_id: existingActive.id,
              member_id: row.memberId,
              tx_type: totalTalangan > 0 ? 'topup' : 'note_adjustment',
              amount: totalTalangan,
              balance_after: balanceAfterTopup,
              tx_date: disbursementPeriod.transactionDate,
              transaction_date: disbursementPeriod.transactionDate,
              period_year: disbursementPeriod.periodYear,
              period_month: disbursementPeriod.periodMonth,
              description: catatan,
              created_by: options.userId || null,
            });
          }

          if (sudahDibayar > 0) {
            await insertFailedDebitTxSafe({
              failed_debit_id: existingActive.id,
              member_id: row.memberId,
              tx_type: 'payment',
              amount: sudahDibayar,
              balance_after: newRemaining,
              tx_date: paymentPeriod.transactionDate,
              transaction_date: paymentPeriod.transactionDate,
              period_year: paymentPeriod.periodYear,
              period_month: paymentPeriod.periodMonth,
              description: 'Pembayaran Terakumulasi (Import)',
              created_by: options.userId || null,
            });
          }

          if (shouldRecordCash) {
            await recordImportCashFlowEntries({
              referenceId: String(existingActive.id),
              nrp: row.nrp,
              nama: row.nama,
              totalTalangan,
              sudahDibayar,
              remainingAfter: newRemaining,
              catatan,
              disbursementDate: disbursementPeriod.transactionDate,
              paymentDate: paymentPeriod.transactionDate,
              nowIso,
            });
          }

          successCount += 1;
        } else {
          await createImportedFailedDebitRecord({
            memberId: row.memberId,
            nrp: row.nrp,
            nama: row.nama,
            totalTalangan,
            sudahDibayar,
            sisaHutang,
            status: rowStatus,
            catatan,
            disbursementPeriod,
            paymentPeriod,
            nowIso,
            recordCashFlow: shouldRecordCash,
            userId: options.userId,
          });
          successCount += 1;
        }
      }
    } catch (err: any) {
      failedCount += 1;
      errors.push({
        rowNumber: row.rowNumber,
        nrp: row.nrp,
        nama: row.nama,
        reason: err?.message || 'Gagal memproses baris impor.',
      });
    }
  }

  return {
    successCount,
    failedCount,
    errors,
  };
}

export async function resetAllFailedDebitsData(): Promise<{ success: true }> {
  const DUMMY_UUID = '00000000-0000-0000-0000-000000000000';

  // 1. Hapus seluruh mutasi riwayat gagal debet
  const { error: txErr } = await supabase
    .from('failed_debit_transactions')
    .delete()
    .neq('id', DUMMY_UUID);
  if (txErr) throw txErr;

  // 2. Hapus seluruh rekening induk gagal debet
  const { error: fdErr } = await supabase
    .from('failed_debits')
    .delete()
    .neq('id', DUMMY_UUID);
  if (fdErr) throw fdErr;

  // 3. Bersihkan jurnal arus kas khusus Gagal Debet di laporan keuangan agar tetap sinkron
  const { error: cfErr } = await supabase
    .from('cash_flow')
    .delete()
    .in('category', ['TALANGAN_GAGAL_DEBET', 'PELUNASAN_GAGAL_DEBET']);
  if (cfErr) throw cfErr;

  return { success: true };
}
