import { supabase } from '../lib/supabaseClient';
import { fetchAllPaginatedSafe } from '../utils/supabasePagination';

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
  txDate: string;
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

export interface RecordFailedDebitPaymentPayload {
  failedDebitId: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  notes?: string;
  recordCashIn?: boolean;
  userId?: string;
}

export interface RecordFailedDebitPaymentResult {
  record: FailedDebitRecord;
  transaction: FailedDebitTransaction;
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  return getTodayYmd();
}

function resolveCashFlowTimestamp(ymdDate: string): string {
  const today = getTodayYmd();
  if (ymdDate === today) {
    return new Date().toISOString();
  }
  return `${ymdDate}T12:00:00.000Z`;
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
  return {
    id: String(raw.id),
    failed_debit_id: String(raw.failed_debit_id),
    member_id: String(raw.member_id),
    tx_type: raw.tx_type as FailedDebitTxType,
    amount: Math.round(Number(raw.amount) || 0),
    balance_after: Math.round(Number(raw.balance_after) || 0),
    payment_method: raw.payment_method ?? null,
    receipt_number: raw.receipt_number ?? null,
    tx_date: String(raw.tx_date || getTodayYmd()),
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
    const dateCmp = String(a.tx_date || '').localeCompare(String(b.tx_date || ''));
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
  return {
    id: String(raw.id),
    member_id: String(raw.member_id),
    total_principal: Math.round(Number(raw.total_principal) || 0),
    total_paid: Math.round(Number(raw.total_paid) || 0),
    remaining_balance: Math.round(Number(raw.remaining_balance) || 0),
    status: (raw.status === 'paid_off' ? 'paid_off' : 'active') as FailedDebitStatus,
    notes: raw.notes ?? null,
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
  created_at: string;
}): Promise<{ recorded: boolean; warning?: string }> {
  try {
    const cfTable: any = supabase.from('cash_flow');
    if (!cfTable || typeof cfTable.insert !== 'function') {
      return { recorded: false, warning: 'Tabel arus kas tidak tersedia.' };
    }

    let res = await cfTable.insert([entry]);
    if (res?.error && isPostgrestColumnError(res.error)) {
      const { description: _omitted, ...fallbackEntry } = entry;
      res = await cfTable.insert([fallbackEntry]);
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
  const selectColumns =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir), transactions:failed_debit_transactions(id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at)';

  const { data, error } = await fetchAllPaginatedSafe<any>(() => {
    let q: any = supabase.from('failed_debits').select(selectColumns);
    if (statusFilter !== 'all' && typeof q.eq === 'function') {
      q = q.eq('status', statusFilter);
    }
    if (typeof q.order === 'function') {
      q = q.order('updated_at', { ascending: false });
    }
    return q;
  });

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
  const normalizedTxDate = normalizeYmdDate(payload.txDate);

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

    const { data: txRow, error: txErr } = await supabase
      .from('failed_debit_transactions')
      .insert({
        failed_debit_id: existingActive.id,
        member_id: memberId,
        tx_type: txType,
        amount: cleanAmount,
        balance_after: newRemaining,
        tx_date: normalizedTxDate,
        description: cleanDesc,
        created_by: payload.userId || null,
      })
      .select('*')
      .single();

    if (txErr || !txRow) {
      throw new Error(txErr?.message || 'Gagal mencatat riwayat mutasi Gagal Debet.');
    }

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

    const { data: insertedRow, error: insErr } = await supabase
      .from('failed_debits')
      .insert({
        member_id: memberId,
        total_principal: cleanAmount,
        total_paid: 0,
        remaining_balance: cleanAmount,
        status: 'active',
        notes: cleanDesc,
        created_by: payload.userId || null,
      })
      .select('id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at')
      .single();

    if (insErr || !insertedRow) {
      throw new Error(insErr?.message || 'Gagal menyimpan rekening Gagal Debet baru.');
    }

    const { data: txRow, error: txErr } = await supabase
      .from('failed_debit_transactions')
      .insert({
        failed_debit_id: insertedRow.id,
        member_id: memberId,
        tx_type: 'disbursement',
        amount: cleanAmount,
        balance_after: cleanAmount,
        tx_date: normalizedTxDate,
        description: cleanDesc,
        created_by: payload.userId || null,
      })
      .select('*')
      .single();

    if (txErr || !txRow) {
      throw new Error(txErr?.message || 'Gagal mencatat mutasi awal Gagal Debet.');
    }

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
      created_at: resolveCashFlowTimestamp(normalizedTxDate),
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
  const normalizedPaymentDate = normalizeYmdDate(payload.paymentDate);
  const cleanMethod = String(payload.paymentMethod || 'tunai').trim() || 'tunai';
  const cleanNotes = String(payload.notes || '').trim();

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

  const { data: txRow, error: txErr } = await supabase
    .from('failed_debit_transactions')
    .insert({
      failed_debit_id: failedDebitId,
      member_id: current.member_id,
      tx_type: 'payment',
      amount: cleanAmount,
      balance_after: newRemaining,
      payment_method: cleanMethod,
      receipt_number: receiptNumber,
      tx_date: normalizedPaymentDate,
      description: txDescription,
      created_by: payload.userId || null,
    })
    .select('*')
    .single();

  if (txErr || !txRow) {
    throw new Error(txErr?.message || 'Gagal mencatat mutasi pembayaran Gagal Debet.');
  }

  const memberInfo = normalizeMemberRelation((current as any).anggota);
  const memberLabel = formatMemberLabel(memberInfo, String(current.member_id));

  let cashFlowRecorded = false;
  let cashFlowWarning: string | undefined;

  if (cleanAmount > 0) {
    const cfRes = await insertCashFlowEntrySafe({
      direction: 'in',
      category: 'PELUNASAN_GAGAL_DEBET',
      amount: cleanAmount,
      reference_id: failedDebitId,
      description: `Pelunasan Gagal Debet (${receiptNumber}) — ${memberLabel} (Sisa: Rp ${newRemaining.toLocaleString('id-ID')})`,
      created_at: resolveCashFlowTimestamp(normalizedPaymentDate),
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

  const savedTx = normalizeTransactionRow(txRow);
  const savedRecord = normalizeFailedDebitRow({
    ...updatedRow,
    anggota: memberInfo,
    transactions: [savedTx],
  });

  return {
    record: savedRecord,
    transaction: savedTx,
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

  const { data, error } = await supabase
    .from('failed_debit_transactions')
    .select(
      'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at'
    )
    .eq('failed_debit_id', failedDebitId)
    .order('tx_date', { ascending: true })
    .order('created_at', { ascending: true });

  if (error) {
    throw new Error(error.message || 'Gagal memuat riwayat mutasi Gagal Debet.');
  }

  return sortTransactionsChronologically((data || []).map(normalizeTransactionRow));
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
  const selectRecordCols =
    'id, member_id, total_principal, total_paid, remaining_balance, status, notes, created_by, created_at, updated_at, anggota:member_id(id, nrp, nama, tanggal_lahir)';

  const { data: rawRecords, error: recErr } = await fetchAllPaginatedSafe<any>(() => {
    let q: any = supabase.from('failed_debits').select(selectRecordCols);
    if (statusFilter !== 'all' && typeof q.eq === 'function') {
      q = q.eq('status', statusFilter);
    }
    if (typeof q.order === 'function') {
      q = q.order('updated_at', { ascending: false });
    }
    return q;
  });

  if (recErr) {
    throw new Error(recErr.message || 'Gagal memuat data Gagal Debet untuk ekspor.');
  }

  const selectTxCols =
    'id, failed_debit_id, member_id, tx_type, amount, balance_after, payment_method, receipt_number, tx_date, description, created_by, created_at';

  const { data: rawTxs, error: txErr } = await fetchAllPaginatedSafe<any>(() => {
    let q: any = supabase.from('failed_debit_transactions').select(selectTxCols);
    if (typeof q.order === 'function') {
      q = q.order('tx_date', { ascending: true });
      if (typeof q.order === 'function') {
        q = q.order('created_at', { ascending: true });
      }
    }
    return q;
  });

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
  todayYmd: string;
}): Promise<void> {
  const memberLabel = `${params.nrp} - ${params.nama}`;
  const cfTimestamp = resolveCashFlowTimestamp(params.todayYmd);

  if (params.totalTalangan > 0) {
    const cfOut = await insertCashFlowEntrySafe({
      direction: 'out',
      category: 'TALANGAN_GAGAL_DEBET',
      amount: Math.round(params.totalTalangan),
      reference_id: params.referenceId,
      description: `Dana Talangan Gagal Debet (Import) — ${memberLabel} (${params.catatan})`,
      created_at: cfTimestamp,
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
      created_at: cfTimestamp,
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
  todayYmd: string;
  nowIso: string;
  recordCashFlow?: boolean;
  userId?: string;
}): Promise<void> {
  const { data: insertedRow, error: insErr } = await supabase
    .from('failed_debits')
    .insert({
      member_id: params.memberId,
      total_principal: params.totalTalangan,
      total_paid: params.sudahDibayar,
      remaining_balance: params.sisaHutang,
      status: params.status,
      notes: params.catatan,
      created_by: params.userId || null,
      created_at: params.nowIso,
      updated_at: params.nowIso,
    })
    .select('id')
    .single();

  if (insErr || !insertedRow) {
    throw new Error(insErr?.message || 'Gagal menyimpan data Gagal Debet hasil import.');
  }

  const { error: txDisbErr } = await supabase
    .from('failed_debit_transactions')
    .insert({
      failed_debit_id: insertedRow.id,
      member_id: params.memberId,
      tx_type: 'disbursement',
      amount: params.totalTalangan,
      balance_after: params.totalTalangan,
      tx_date: params.todayYmd,
      description: params.catatan,
      created_by: params.userId || null,
    });

  if (txDisbErr) {
    throw new Error(txDisbErr.message || 'Gagal mencatat log awal Gagal Debet hasil import.');
  }

  if (params.sudahDibayar > 0) {
    const balanceAfterPayment = Math.max(0, params.totalTalangan - params.sudahDibayar);
    const { error: txPayErr } = await supabase
      .from('failed_debit_transactions')
      .insert({
        failed_debit_id: insertedRow.id,
        member_id: params.memberId,
        tx_type: 'payment',
        amount: params.sudahDibayar,
        balance_after: balanceAfterPayment,
        tx_date: params.todayYmd,
        description: 'Pembayaran Terakumulasi (Import)',
        created_by: params.userId || null,
      });

    if (txPayErr) {
      throw new Error(txPayErr.message || 'Gagal mencatat log pembayaran terakumulasi hasil import.');
    }
  }

  await recordImportCashFlowEntries({
    referenceId: String(insertedRow.id),
    nrp: params.nrp,
    nama: params.nama,
    totalTalangan: params.totalTalangan,
    sudahDibayar: params.sudahDibayar,
    remainingAfter: params.sisaHutang,
    catatan: params.catatan,
    todayYmd: params.todayYmd,
  });
}

export async function importFailedDebitsBatch(
  validRows: FailedDebitImportBatchRow[],
  options: { importMode?: FailedDebitImportMode; recordCashFlow?: boolean; userId?: string },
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
      const todayYmd = getTodayYmd();
      const nowIso = new Date().toISOString();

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
          todayYmd,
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
            const { error: txErr } = await supabase
              .from('failed_debit_transactions')
              .insert({
                failed_debit_id: existingActive.id,
                member_id: row.memberId,
                tx_type: totalTalangan > 0 ? 'topup' : 'note_adjustment',
                amount: totalTalangan,
                balance_after: balanceAfterTopup,
                tx_date: todayYmd,
                description: catatan,
                created_by: options.userId || null,
              });

            if (txErr) {
              throw new Error(txErr.message || 'Gagal mencatat mutasi penambahan Gagal Debet.');
            }
          }

          if (sudahDibayar > 0) {
            const { error: txPayErr } = await supabase
              .from('failed_debit_transactions')
              .insert({
                failed_debit_id: existingActive.id,
                member_id: row.memberId,
                tx_type: 'payment',
                amount: sudahDibayar,
                balance_after: newRemaining,
                tx_date: todayYmd,
                description: 'Pembayaran Terakumulasi (Import)',
                created_by: options.userId || null,
              });

            if (txPayErr) {
              throw new Error(txPayErr.message || 'Gagal mencatat mutasi pembayaran Gagal Debet.');
            }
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
              todayYmd,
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
            todayYmd,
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
